import { createHash } from 'node:crypto';
import { bulkInsert, query } from '../db/pool.js';
import type { Job, JobContext, JobParams } from '../jobs/types.js';
import { flag, intParam, listParam, withPartial } from '../jobs/types.js';
import { tookTooLong, withinTime } from '../jobs/time-limit.js';
import { str } from './tsv.js';
import { recordContradicts } from '../engine/universe-filters.js';
import { fetchedAhead } from './together.js';

/** Prospectus filings whose list of documents and largest document are asked for ahead of the one being read. */
export const FILINGS_AHEAD = 4;

export interface ManagerFact {
  name: string;
  startYear: number | null;
  startMonth: number | null;
  title: string | null;
  confidence: number;
  evidence: string;
  sinceInception?: boolean;
  /** What a year stated in the same place would have scored: the ceiling for a date taken from the fund's inception. */
  inceptionConfidence?: number;
}

export const INCEPTION_CONFIDENCE = 0.75;

export const MONTHS: Record<string, number> = { january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12 };

/** Pure: the text without everything from `<tag` to `</tag>`, in one pass. An opening without an end stays. */
function without(html: string, tag: string): string {
  const low = html.replace(/[A-Z]+/g, (c) => c.toLowerCase());
  let out = '', at = 0;
  for (;;) {
    const from = low.indexOf(`<${tag}`, at), end = from < 0 ? -1 : low.indexOf(`</${tag}>`, from);
    if (end < 0) return out + html.slice(at);
    out += `${html.slice(at, from)} `;
    at = end + tag.length + 3;
  }
}

/** HTML -> plain text with line breaks at block boundaries. Exported for tests. */
export function htmlToText(html: string): string {
  return without(without(html, 'script'), 'style')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|table|td|th)>/gi, '\n')
    .replace(/<[^<>]+>/g, ' ')
    .replace(/&nbsp;|&#160;|&#xa0;/gi, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#8217;|&rsquo;|&#x2019;/gi, "'")
    .replace(/&#8220;|&#8221;|&ldquo;|&rdquo;|&#x201c;|&#x201d;/gi, '"')
    .replace(/&#8212;|&mdash;|&#x2014;/gi, ' - ')
    .replace(/&#\d+;|&#x[0-9a-f]+;|&[a-z]+;/gi, ' ')
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    // a nickname in quotation marks ('Dana "Kim" Kimball') is no part of the name
    .replace(/\b([A-Z][a-zA-Z'\-]+(?: [A-Z]\.)?) ?["\u201c\u201d][A-Z][a-zA-Z'\-]+[.,]?["\u201c\u201d] ?(?=[A-Z][a-z])/g, '$1 ');
}

// A person's name: 2-4 capitalized tokens, allowing initials, hyphens, apostrophes and suffixes.
export const NAME = String.raw`(?:(?:Mr\.|Ms\.|Mrs\.|Dr\.)\s+)?((?!(?:II|III|IV|CFA|CPA)\b)[A-Z][a-zA-Z'\-]+(?:\s+(?:[A-Z]\.|(?!(?:II|III|IV|CFA|CPA)\b)[A-Z][a-zA-Z'\-]+)){1,3}(?:,?\s+(?:Jr\.|Sr\.|(?:II|III|IV|CFA|CPA)\b|Ph\.D\.))*)`;
const NOT_NAMES = /^(The|Each|Portfolio|Fund|Trust|Adviser|Investment|Senior|Vice|President|Managing|Director|Executive|Chief|Capital|Management|Asset|Company|Inc|LLC|Group|Advisors|Advisers|Index|Class|Summary|Prospectus|Since|Team|Committee|Mr|Ms|Mrs|Dr)\b/;

const STOP_TOKENS = /^(Fund|Funds|Index|Trust|Portfolio|Portfolios|Manager|Managers|Advisor|Advisors|Adviser|Advisers|Sub-?Advis[eo]rs?|Sleeve|Overlay|Portion|Company|Inc\.?|LLC|LP|Team|Committee|Strategy|Strategies|ETF|Summary|Prospectus|Section|Management)$/i;
/**
 * A person's title, written straight after the name with no comma ("Dana Kimball Portfolio Manager"): never part of the
 * name.
 */
const TITLE_TAIL = /^(Portfolio|Co-Portfolio|Manager|Managers|Senior|Vice|President|Managing|Director|Chief|Deputy|CIO|Principal|Partner|Lead|Executive|Officer|Analyst|Head)$/;

/** The person's work in front of the name, from the line before it ("... Investment Officer Dana Kimball"). */
const ROLE = /^(Director|Officer|Partner|Analyst|Strategist|Chairman|Member|Trader|Co-Manager|Co-Founder|Founder|CFA|CPA|CAIA|FRM)$/;
/** Months that are nobody's last name. */
const MONTH_AT_END = /^(January|February|July|September|October|November|December)$/;

// Words that appear in fund names but almost never in a person's name.
const FUND_WORDS = new Set(['Sustainable', 'Core', 'Plus', 'Growth', 'Value', 'Income', 'Equity', 'Bond', 'Capital', 'Global', 'International', 'Opportunities', 'Opportunity', 'Select', 'Total', 'Return', 'Strategic', 'Balanced', 'Dividend', 'Small', 'Mid', 'Large', 'Cap', 'Market', 'Markets', 'Emerging', 'Treasury', 'Municipal', 'Government', 'Corporate', 'High', 'Yield', 'Short', 'Long', 'Term', 'Duration', 'Real', 'Estate', 'Technology', 'Health', 'Energy', 'Target', 'Retirement', 'Allocation', 'Moderate', 'Conservative', 'Aggressive', 'Blend', 'Investor', 'Institutional', 'Admiral', 'Class', 'Series', 'Trust', 'Fund', 'Funds', 'Index', 'Portfolio', 'Advantage', 'Premier', 'Enhanced', 'Focused', 'Multi', 'Sector', 'Asset', 'Fixed', 'Inflation', 'Protected', 'Securities', 'Stock', 'Stocks', 'Quality', 'Low', 'Volatility', 'Tax', 'Exempt', 'Free', 'Floating', 'Rate', 'Credit', 'Mortgage', 'Preferred', 'Convertible', 'Infrastructure', 'Commodity', 'Natural', 'Resources', 'Gold', 'Precious', 'Metals', 'Disciplined', 'Dynamic', 'Diversified', 'Managed', 'Lifecycle', 'Freedom', 'Pathway', 'Smart', 'Ultra']);

/** A candidate name with heading words stripped off the front; null if nothing person-like remains. */
export function cleanName(n: string): string | null {
  let tokens = n.replace(/\s+/g, ' ').replace(/^(Mr|Ms|Mrs|Dr)\.\s+/, '').trim().split(' ');
  // the credentials of the person named just before ("..., CFA David Kobalski") are not this person's first name
  while (tokens.length > 2 && ROLE.test(tokens[0]!.replace(/,$/, ''))) tokens = tokens.slice(1);
  // title words after the name are dropped, as long as a name of two words or more is left ("Jonas Head" stays whole)
  let end = tokens.length;
  while (end > 0 && TITLE_TAIL.test(tokens[end - 1]!.replace(/,$/, ''))) end -= 1;
  if (end < tokens.length && end >= 2) { tokens = tokens.slice(0, end); tokens[end - 1] = tokens[end - 1]!.replace(/,$/, ''); }
  else if (tokens.length - end >= 2) return null;               // one word and a title of two or more ("Lindqvist Deputy CIO"): the tail of a name, not a name
  let last = -1;
  tokens.forEach((t, i) => { if (STOP_TOKENS.test(t.replace(/,$/, ''))) last = i; });
  const rest = tokens.slice(last + 1);
  // a name with several credentials is still that name
  while (rest.length > 4 && /^(II|III|IV|CFA|CPA|Ph\.D\.),?$/.test(rest.at(-1)!)) rest.pop();
  if (rest.filter((t) => !ROLE.test(t.replace(/,$/, ''))).length < 2 || MONTH_AT_END.test(rest.at(-1)!)) return null;
  if (rest.length < 2 || rest.length > 4) return null;
  rest.push(rest.pop()!.replace(/,$/, ''));
  if (rest.some((t) => FUND_WORDS.has(t.replace(/[,.]$/, '')) || HEADING_WORDS.has(t.replace(/[,.]$/, '')))) return null;
  const t = rest.join(' ');
  if (NOT_NAMES.test(t) || /^Rowe Price\b/.test(t)) return null;   // "T. Rowe Price" read from its second word
  if (!/^[A-Z]/.test(rest[rest.length - 1]!)) return null;
  return t;
}

// Sentence boundaries: a period or semicolon followed by a capital, but not after an initial ("Jane Q. Doe") or a common
// abbreviation.
export const SENTENCE_SPLIT = /(?<![A-Z]\.|\bMr\.|\bMs\.|\bMrs\.|\bDr\.|\bJr\.|\bSr\.|\bInc\.|\bCo\.|\bSt\.|\bNo\.)(?<=[.;])\s+(?=[A-Z])/;

export const MONTH_NAMES = 'January|February|March|April|May|June|July|August|September|October|November|December';
const DATE = `(?:(${MONTH_NAMES}),?\\s+)?(?:\\d{1,2},?\\s+)?((?:19|20)\\d{2})\\b`;
// the same with nothing captured, for the patterns that only need to find the place
const DATE_NC = `(?:(?:${MONTH_NAMES}),?\\s+)?(?:\\d{1,2},?\\s+)?(?:19|20)\\d{2}\\b`;
// "[the Fund's | its] inception", for a pattern that is otherwise case-sensitive (a name starts with a capital)
const INCEPTION_OF_CS = String.raw`(?:(?:[Tt]he\s+)?(?:[Ff]und|[Pp]ortfolio)(?:'s|s')?\s+|[Ii]ts\s+|[Tt]he\s+)?(?:[Ii]nception|[Cc]ommencement|[Ll]aunch)\b`;

/** What a dated phrase is tied to: the fund itself, the person's firm or career, or nothing that says which. */
type Bound = 'fund' | 'firm' | 'plain';
interface DateItem { year: number | null; month: number | null; bound: Bound; at: number }

// "... of the Fund since", "... manages the fund since", "... the Fund's portfolio since", "Managed the fund since"
const FUND_LEFT = /(?:\b(?:the|this|each|such|its|that|both)\s+(?:predecessor\s+)?(?:funds?|portfolios?|series|etfs?)(?:'s?\s+(?:portfolio|assets|investments))?|\b(?:manag(?:ed?|es|ing)|of|for|with|to)\s+(?:the\s+)?(?:fund|portfolio)(?:'s\s+(?:portfolio|assets|investments))?|\b(?:fund|portfolio)(?:'s|s')\s+(?:[a-z-]+\s+){0,3}(?:managers?|team))[\s,:)]*$/i;
const FIRM_WITH = /\b(?:with|at|joined|joining|employed\s+by)\s+(?:[^;,(]|,\s*(?:LLC|Inc\.?|L\.?P\.?|LLP|Ltd\.?|L\.L\.C\.?))*$/i;
const FIRM_WORD = /\b(?:advis[eo]rs?|sub-?advis[eo]rs?|firm|company|industry|business|experience|career|profession)[\s,]*$/i;
// "Vice President of T. Rowe Price since": a title at a named firm
const FIRM_OF = /\b(?:of|for)\s+(?!(?:the|each|this)\s)[A-Z][^;,(]*$/;

function boundOf(left: string): Bound {
  if (FUND_LEFT.test(left)) return 'fund';
  if (/\b(?:fund|portfolio|etf)[\s,:)]*$/i.test(left)) return 'plain';   // "... of Alpha Growth Fund since": a fund named outright
  if (FIRM_WITH.test(left) || FIRM_WORD.test(left) || FIRM_OF.test(left)) return 'firm';
  return 'plain';
}

/**
 * Pure: every dated "since" in a piece of text, each with what it is tied to; "since inception" with no year has year
 * null.
 */
function dateItems(text: string): DateItem[] {
  const items: DateItem[] = [];
  // the words that lead up to a "since": back to the start of the sentence, the last semicolon, or the dated phrase
  // before it
  const leftOf = (k: number): string => {
    const parts = text.slice(Math.max(0, k - 140), k).split(SENTENCE_SPLIT);
    let l = parts[parts.length - 1]!;
    l = l.slice(l.lastIndexOf(';') + 1);
    return l.replace(/^[\s\S]*\b(?:since|from)\b[^;]*?(?:19|20)\d{2}/i, '');
  };
  const sinceRe = new RegExp(`\\b(?:since|from|beginning|starting)\\s+${DATE}(?!\\s*(?:to|through|until|[-\\u2013])\\s*(?:(?:19|20)\\d{2}|present))`, 'gi');
  for (const m of text.matchAll(sinceRe)) items.push({ year: Number(m[2]), month: m[1] ? MONTHS[m[1].toLowerCase()] ?? null : null, bound: boundOf(leftOf(m.index!)), at: m.index! });
  const incYear = new RegExp(`^(?:inception|commencement|launch)(?:\\s+date(?:\\s+of)?)?(?:\\s+of\\s+(?:investment\\s+)?operations)?(?:\\s+of\\s+(?:the\\s+)?(?:fund|portfolio))?\\s*(?:,\\s*|\\(\\s*|\\b(?:in|on)\\s+)?${DATE}`, 'i');
  for (const m of text.matchAll(/\b(?:inception|commencement|launch)\b/gi)) {
    const i = m.index!;
    const pre = text.slice(Math.max(0, i - 60), i);
    const since = /\b(?:since|from)\s+((?:the\s+)?(?:fund|portfolio)(?:'s|s')?\s+|its\s+|the\s+)?$/i.exec(pre);
    const y = incYear.exec(text.slice(i, i + 90));
    if (!since && !y) continue;                                   // the word alone says nothing about a manager
    // "Since Inception in" at the end of a table cell: the date stands in the next cell, and this one says nothing yet
    if (!y && /^(?:inception|commencement|launch)\s*(?:in|on|,|\()\s*$/i.test(text.slice(i))) continue;
    // whose inception: the fund's when the text says so ("the Fund's inception", "... of the Fund since inception"); the
    // firm's, the team's or the strategy's when it says that
    const left = since ? leftOf(i - (pre.length - since.index)) : '';
    let bound: Bound = 'plain';
    if (/\b(?:advis[eo]r|sub-?advis[eo]r|firm|company|strategy|team|group)(?:'s|s')\s+$/i.test(pre)) bound = 'firm';
    else if (/\b(?:fund|portfolio)(?:'s|s')?\s+$/i.test(pre) || (since && boundOf(left) === 'fund')) bound = 'fund';
    else if (since && (boundOf(left) === 'firm' || /\b(?:team|group|strategy|strategies|composite|product|approach|process|program)[\s,]*$/i.test(left))) bound = 'firm';
    items.push({ year: y ? Number(y[2]) : null, month: y?.[1] ? MONTHS[y[1].toLowerCase()] ?? null : null, bound, at: i });
  }
  return items;
}

export interface StartRead {
  /** The year the text gives for the fund: the fund-tied one, or the only one that is tied to nothing else. */
  year: number | null; month: number | null;
  inception: boolean;
  fundYear: number | null; fundMonth: number | null; fundInception: boolean;
  /** How many different years the text gives that are not the firm's. */
  years: number;
}

/**
 * What a piece of text about ONE person says of that person's start. "Since the Fund's inception" with no year is the
 * start even when a later year stands beside it: the year is then left empty and the fact flagged. Otherwise the year;
 * otherwise a plainer "since inception".
 */
function personStart(r: StartRead): { year: number | null; month: number | null; inception: boolean } {
  if (r.fundInception) return { year: null, month: null, inception: true };
  if (r.year !== null) return { year: r.year, month: r.month, inception: false };
  return { year: null, month: null, inception: r.inception };
}

/**
 * The year a piece of text says the person began managing the fund. A year tied to the fund counts; when the fund is
 * given more than one ("... since its inception in 2009") the earliest does, because the criterion asks how long the
 * person has run the fund. A year tied to the firm or the career is never read. A single year tied to neither ("Name")
 * is taken; two of those cannot be told apart, and no year is given.
 */
export function fundStart(text: string, order: 'earliest' | 'first' = 'earliest', from = 0, to = text.length): StartRead {
  // `from`..`to`: the part of the text that is about this person; the words before it still say what a "since" is tied
  // to
  const items = dateItems(text).filter((x) => x.bound !== 'firm' && x.at >= from && x.at < to).sort((a, b) => a.at - b.at);
  const earliest = (xs: DateItem[]) => xs.slice().sort((a, b) => a.year! - b.year! || (a.month ?? 6) - (b.month ?? 6))[0] ?? null;
  const dated = items.filter((x) => x.year !== null);
  const tied = items.filter((x) => x.bound === 'fund');
  const fund = order === 'first' ? (tied[0]?.year != null ? tied[0] : null) : earliest(tied.filter((x) => x.year !== null));
  const fundInception = order === 'first' ? tied[0]?.year === null : tied.some((x) => x.year === null);
  const years = new Set(dated.map((x) => x.year)).size;
  const only = years === 1 ? earliest(dated) : null;
  const chosen = fund ?? only;
  return {
    year: chosen?.year ?? null, month: chosen?.month ?? null, inception: items.some((x) => x.year === null),
    fundYear: fund?.year ?? null, fundMonth: fund?.month ?? null, fundInception, years,
  };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The people a follow-up sentence speaks of. "Mr. */
function spokenOf(sentence: string, names: string[]): string[] {
  const head = sentence.split(/\b(?:since|from)\b/i)[0] ?? sentence;
  if (!/\b(?:Mr|Ms|Mrs|Dr|Messrs|Mses|Mmes)\b\.?\s/.test(head)) return names;
  return names.filter((n) => new RegExp(`(?<![A-Za-z'-])${escapeRe(plainName(n).split(' ').pop()!)}(?![A-Za-z'-])`).test(head));
}

/**
 * What follows the first words of a firm's name, where a person's name would be followed by a comma, a title or a verb.
 */
const FIRM_NEXT = /^\s+(?:Investment\s+(?:Management|Advis[eo]rs|Counsel|Partners|Services)|Investments\b|(?:Asset|Fund|Capital|Wealth|Global|Portfolio)\s+(?:Management|Advis[eo]rs)|Management\b|Advis[eo]rs\b|Associates\b|Partners\b|Capital\b|Securities\b|Company\b|Corporation\b|Trust\b|Group\b|LLC\b|L\.P\.|LP\b|Inc\b)/;

/** The flag and its ceiling, for a fact read from a "since inception" with no year. */
const EACH_NAME = new RegExp(NAME, 'g');
const inceptionFlag = (on: boolean, ceiling: number): Partial<ManagerFact> => (on ? { sinceInception: true, inceptionConfidence: ceiling } : {});
/**
 * A fact that loses to a better one for the same person still hands on that the person has managed the fund since
 * inception.
 */
function keepFlag(into: ManagerFact, a: ManagerFact | undefined, b: ManagerFact): ManagerFact {
  const out = unflagged(into);
  if (out.startYear !== null || (!a?.sinceInception && !b.sinceInception)) return out;
  return { ...out, sinceInception: true, inceptionConfidence: Math.max(a?.inceptionConfidence ?? 0, b.inceptionConfidence ?? 0) };
}
function unflagged(f: ManagerFact): ManagerFact {
  const out: ManagerFact = { ...f };
  delete out.sinceInception; delete out.inceptionConfidence;
  return out;
}

export function extractManagers(text: string): ManagerFact[] {
  const facts = new Map<string, ManagerFact>();
  const add = (f: ManagerFact) => {
    const key = f.name.toLowerCase();
    const prev = facts.get(key);
    if (!prev || f.confidence > prev.confidence || (f.startYear && !prev.startYear)) facts.set(key, keepFlag({ ...prev, ...f, startYear: f.startYear ?? prev?.startYear ?? null, startMonth: f.startMonth ?? prev?.startMonth ?? null }, prev, f));
    else facts.set(key, keepFlag(prev, prev, f));
  };
  const re1 = new RegExp(`(?<![A-Za-z'\\-])${NAME}\\s*(?:,|\\()?\\s*(?:[A-Za-z ,.&'/()*\\u2020\\u2021\\-]{0,170}?)\\b(?:[Ss]ince|from)\\s+(?:${INCEPTION_OF_CS}(?:\\s*(?:in\\s+|on\\s+|,\\s*|\\(\\s*)?${DATE_NC})?|${DATE_NC})`, 'g');
  const sentences = text.replace(/\n/g, ' ').split(SENTENCE_SPLIT);
  let lastNames: string[] = [];
  for (const s of sentences) {
    if (!/portfolio manager|manag(?:ed|es|ing) the (?:fund|portfolio)|responsible for (?:the )?day-to-day|(?:jointly|primarily|portfolio is) managed by/i.test(s)) continue;
    const ev = s.trim().slice(0, 400);
    // A sentence that gives several start years belongs to no single manager: its first year must not be handed to
    // everyone named. Such a sentence is paired name by name elsewhere, or left undated.
    const distinctYears = new Set([...s.matchAll(/\b((?:19|20)\d{2})\b/g)].map((x) => x[1]));
    const respectively = /\brespectively\b/i.test(s);
    const severalYears = respectively || distinctYears.size > 1;
    const whole = fundStart(s);
    const { year, month } = severalYears ? { year: null, month: null } : whole;
    // "since inception" for everyone the sentence names: only when the sentence gives no year of its own beside it
    const inception = !respectively && whole.inception && whole.years === 0;
    const namesBefore = new Set(facts.keys());
    // The name the "since" belongs to. A capitalised phrase that is no person must not swallow the name behind it: the
    // search goes on one character further in. The first real name takes the match.
    const found: Array<{ name: string; start: number; nameEnd: number }> = [];
    let m: RegExpExecArray | null;
    re1.lastIndex = 0;
    while ((m = re1.exec(s))) {
      const name = cleanName(m[1]!);
      const nameEnd = m.index + m[0].indexOf(m[1]!) + m[1]!.length;
      const firm = FIRM_NEXT.test(s.slice(nameEnd, nameEnd + 40)) || /\b(?:employed (?:by|with)|joined|joining|with|at)\s+$/i.test(s.slice(Math.max(0, m.index - 20), m.index));
      if (!name || firm) { re1.lastIndex = m.index + 1; continue; }
      const lead = m[1]!.indexOf(name.split(' ')[0]!);
      if (lead > 0) { re1.lastIndex = m.index + m[0].indexOf(m[1]!) + lead; continue; }
      found.push({ name, start: m.index, nameEnd });
    }
    if (!respectively) {                                         // "respectively" is paired name by name in extractManagersFromWindow
      found.forEach((c, i) => {
        let end = found[i + 1]?.start ?? s.length;
        const other = s.slice(c.nameEnd, end).search(/\b(?:Mr|Ms|Mrs|Dr|Messrs|Mses)\.?\s+[A-Z]/);
        if (other >= 0) end = c.nameEnd + other;
        const r = personStart(fundStart(s, 'first', c.nameEnd, end));
        add({ name: c.name, startYear: r.year, startMonth: r.month, title: null, confidence: r.year ? 0.9 : 0.5, evidence: ev, ...inceptionFlag(r.inception, 0.9) });
      });
    }
    // "Name has managed / has served as portfolio manager"
    const re2 = new RegExp(`${NAME}\\s+(?:has|have|is|are|was|were|became|joined|serves?|served)\\b`, 'g');
    while ((m = re2.exec(s))) {
      const name = cleanName(m[1]!);
      if (!name) continue;
      add({ name, startYear: year, startMonth: month, title: null, confidence: year ? 0.85 : 0.5, evidence: ev, ...inceptionFlag(inception, 0.85) });
    }
    // "Name and Name are the fund's primary portfolio managers"
    const re3 = new RegExp(`${NAME}(?:,\\s*${NAME})*\\s*(?:,|\\s)?\\s*(?:and|&)\\s+${NAME}`, 'g');
    while ((m = re3.exec(s))) {
      // a group that repeats keeps only its last name, so the names are read from the whole list
      for (const g of m[0].matchAll(EACH_NAME)) {
        const name = cleanName(g[1]!);
        if (name) add({ name, startYear: year, startMonth: month, title: null, confidence: year ? 0.85 : 0.5, evidence: ev, ...inceptionFlag(inception, 0.85) });
      }
    }
    // "The Fund's portfolio is managed by Jasper Dunwoody": one person, with no verb after the name
    const re4 = new RegExp(`\\b(?:jointly|primarily|portfolio is) managed by\\s+${NAME}`, 'g');
    while ((m = re4.exec(s))) {
      const name = cleanName(m[1]!);
      if (name) add({ name, startYear: year, startMonth: month, title: null, confidence: year ? 0.85 : 0.5, evidence: ev, ...inceptionFlag(inception, 0.85) });
    }
    const newNames = [...facts.keys()].filter((k) => !namesBefore.has(k));
    if (newNames.length > 0) {
      lastNames = newNames;
    } else if ((year || inception) && lastNames.length > 0) {
      const spoken = new Set(spokenOf(s, lastNames.map((k) => facts.get(k)!.name)));
      for (const k of lastNames) {
        const f = facts.get(k)!;
        if (!spoken.has(f.name)) continue;
        if (year && !f.startYear) facts.set(k, { ...unflagged(f), startYear: year, startMonth: month, confidence: Math.max(f.confidence, 0.75), evidence: `${f.evidence} ${ev}`.slice(0, 400) });
        else if (inception && !f.startYear && !f.sinceInception) facts.set(k, { ...f, sinceInception: true, inceptionConfidence: 0.75, evidence: `${f.evidence} ${ev}`.slice(0, 400) });
      }
    }
  }
  return [...facts.values()];
}

/**
 * What follows a fund's name on a heading line and makes it the name of another fund: a share-class or series code or a
 * roman numeral ("PIMCO Total Return Fund II", "IV", "V"). A ticker, "Fund Summary", a class name or a page number does
 * not ("Fidelity Contrafund FCNTX", "... ETF SHYG NYSE Arca").
 */
const NAME_EXTENSION = /^(?:[ivx]{1,4}|[a-z]+\d[a-z0-9]*|\d+[a-z][a-z0-9]*)$/;

// registered-mark signs are written out in the SEC's fund names ("SPDR(R)") and as symbols in the document
const normFundName = (s: string) => s.toLowerCase().replace(/\((r|tm|sm)\)|[®™℠]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Pure: a reader of fund headings. `(lines, i)` is the series whose name line `i` is (or starts with a short line of,
 * when the name is broken over two or three lines), or null. An exact name wins, then the longest name the line starts
 * with and does not run on from into another fund's name.
 */
function fundHeadings(seriesNames: Array<{ series_id: string; name: string }>): (lines: string[], i: number) => string | null {
  const heads = seriesNames.map((s) => ({ id: s.series_id, n: normFundName(s.name) })).filter((s) => s.n.length > 6);
  const exact = new Map<string, string>();
  for (const h of heads) if (!exact.has(h.n)) exact.set(h.n, h.id);
  const headOf = (nt: string): string | null => {
    const e = exact.get(nt);
    if (e) return e;
    let best: { id: string; n: string } | null = null;
    for (const h of heads) {
      if (!(nt.startsWith(`${h.n} `) && nt.length <= h.n.length + 25)) continue;
      if (NAME_EXTENSION.test(nt.slice(h.n.length + 1).split(' ')[0]!)) continue;
      if (!best || h.n.length > best.n.length) best = h;
    }
    return best?.id ?? null;
  };
  return (lines, i) => {
    const t = lines[i]!.trim();
    if (t.length >= 120) return null;
    const nt = normFundName(t);
    if (!nt) return null;
    let hit = headOf(nt);
    // a heading broken over short lines: the lines together must be exactly a fund's name, the longest join first
    if (!hit && t.length < 60) {
      const next: string[] = [];
      for (let j = i + 1; j < lines.length && next.length < 2; j++) {
        const u = lines[j]!.trim();
        if (!u) continue;
        if (u.length >= 60) break;
        next.push(normFundName(u));
      }
      for (let k = next.length; k >= 1 && !hit; k--) hit = exact.get([nt, ...next.slice(0, k)].join(' ')) ?? null;
    }
    return hit;
  };
}

/** The first heading of a fund summary, which stands just under the fund's name. */
const OBJECTIVE_HEAD = /^(?:investment objectives?|investment goals?|objectives?|goals?)\s*:?$/i;

export function ownSummary(section: string[], seriesId: string, seriesNames: Array<{ series_id: string; name: string }>): string[] | null {
  const headAt = fundHeadings(seriesNames);
  for (let i = 0; i < section.length; i++) {
    if (headAt(section, i) !== seriesId) continue;
    const obj = section.slice(i + 1, i + 5).findIndex((l) => OBJECTIVE_HEAD.test(l.trim()));
    if (obj < 0) continue;
    const from = i + 1 + obj + 1;
    let end = section.findIndex((l, k) => k >= from && OBJECTIVE_HEAD.test(l.trim()));
    if (end < 0) end = section.length;
    return section.slice(i, end);
  }
  return null;
}

export function splitByFund(text: string, seriesNames: Array<{ series_id: string; name: string }>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const lines = text.split('\n');
  const headAt = fundHeadings(seriesNames);
  let current: string | null = null;
  const preamble: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const hit = headAt(lines, i);
    if (hit) current = hit;
    if (current) {
      if (!out.has(current)) out.set(current, []);
      out.get(current)!.push(line);
    } else preamble.push(line);
  }
  if (seriesNames.length === 1 && out.size === 0) out.set(seriesNames[0]!.series_id, preamble);
  return out;
}

export const ITEM6 = /^(purchase and sale of (the )?(fund|portfolio) shares|purchase and sale of shares|purchase and redemption of (fund )?shares|purchases? and sales? of (fund )?shares|buying and selling (fund )?shares|purchasing and selling (fund )?shares|other important information regarding (fund )?shares)\b/i;
const ITEM5_EXACT = /^(portfolio management|portfolio managers?|management|fund management|management of the (fund|portfolio)|investment advis[eo]rs?|investment advis[eo]rs?(,? (and )?|\s*\/\s*)(sub-?advis[eo]rs?|portfolio managers?)( and portfolio managers?)?|investment advis[eo]r and sub-?advis[eo]rs?|investment managers?|(the )?advis[eo]r|sub-?advis[eo]rs?( and portfolio managers?)?|who manages the fund\??|managers?|investment management|adviser and portfolio managers?)\s*[:.]?$/i;
/** Words of section headings, which a person's name never contains: a heading line must not be read as a manager. */
const HEADING_WORDS = new Set(['Risk', 'Risks', 'Information', 'Additional', 'Purchase', 'Sale', 'Payments', 'Tax', 'Taxes', 'Objective', 'Objectives', 'Strategies', 'Strategy', 'Performance', 'Fees', 'Expenses', 'Shares', 'Financial', 'Intermediaries', 'Organization', 'Pricing', 'Investment', 'Investments', 'Principal', 'Summary', 'Section', 'Example', 'Turnover', 'Average', 'Annual', 'Returns', 'Table', 'Bar', 'Chart', 'Highlights', 'Distributions', 'Broker', 'Dealers', 'Other', 'About', 'General', 'Policies', 'Account', 'Services', 'Management', 'Manager', 'Managers', 'Adviser', 'Advisor', 'Sub', 'Subadviser', 'Subadvisor', 'Portfolio', 'Since', 'Title', 'Name', 'Length', 'Service', 'Experience', 'Years', 'Year', 'Inception', 'Date', 'Primary', 'Role', 'Position', 'Not', 'Applicable', 'None', 'Net', 'Assets', 'Total', 'Company', 'Partners', 'Associates', 'Limited', 'Bank', 'Securities', 'Research', 'Advisers', 'Advisors', 'Asset', 'Global', 'Capital', 'Group', 'Funds', 'Fund', 'Conflicts', 'Compensation', 'Contents', 'CONTENTS', 'TABLE', 'Custody', 'Positions', 'Accounts', 'Investors', 'America', 'Americas', 'Europe', 'Asia', 'VP']);
/**
 * Headings of the statement of additional information ("Portfolio Manager Compensation Structure", "Other Accounts
 * Managed", "Dollar Range of Shares Owned", "Potential Conflicts of Interest"), in the capitals a heading is written in.
 * What stands under them is pay, other accounts and share ownership: never when someone began managing the fund.
 */
const SAI_HEADING = /\b(?:Compensation Structure|Portfolio Managers?'? Compensation|Compensation of (?:the )?Portfolio Managers?|Other Accounts Managed|Other Managed Accounts|Accounts Managed by|Dollar Range|Potential Conflicts|Material Conflicts|Number of (?:Other )?Accounts)\b|\bOTHER ACCOUNTS MANAGED\b|\bDOLLAR RANGE\b|\bPOTENTIAL CONFLICTS\b|\bPORTFOLIO MANAGERS?'? COMPENSATION\b/;
const ITEM5_HEAD =/^(portfolio manage(r|rs|ment)\b|management\b|fund management\b|investment advis[eo]rs?\b|investment manage(r|rs|ment)\b|advis[eo]r and portfolio manage|sub-?advis[eo]rs?\b|manage(r|rs)\b|who manages)/i;

/**
 * Pure: the lines of a fund's section that name its portfolio managers. The window ends at the "Purchase and Sale of
 * Fund Shares" heading and starts at the management heading above it (at most 70 lines up). Without that heading, the
 * lines under a "Portfolio Manager(s)" heading are taken: never a heading of the statement of additional information
 * (pay, other accounts, share ownership), and from the top of the table when the line found is a cell in the middle of
 * one. `found` says whether either anchor was there.
 */
export function managerWindow(section: string): { text: string; found: boolean; anchor: 'item6' | 'heading' | 'none' } {
  const lines = section.split('\n').map((l) => l.trim());
  // the heading also stands in the table of contents, where only page numbers follow the management heading: the first
  // occurrence with real text above it is the summary's
  for (let end = 1; end < lines.length; end++) {
    if (!(lines[end]!.length < 90 && ITEM6.test(lines[end]!))) continue;
    let start = -1;
    for (let i = end - 1; i >= Math.max(0, end - 40); i--) { if (ITEM5_EXACT.test(lines[i]!)) start = i; }
    if (start < 0) start = Math.max(0, end - 20);
    const body = lines.slice(start, end).filter((l) => !/^[\divxlc.\s-]*$/i.test(l) && !ITEM5_EXACT.test(l) && !(l.length < 60 && ITEM5_HEAD.test(l)));
    // real text, not a run of short contents-page titles: a full sentence, or a year
    if (body.some((l) => l.length >= 80 || /\b(19|20)\d{2}\b/.test(l))) return { text: lines.slice(start, end).join('\n'), found: true, anchor: 'item6' };
  }
  // no "Purchase and Sale" heading: the lines under a "Portfolio Manager(s)" heading, again only where real text
  // follows. The statement of additional information has such headings too, over pay and other accounts: those are
  // passed over.
  for (let head = 0; head < lines.length; head++) {
    if (!(lines[head]!.length < 60 && /^portfolio managers?\b/i.test(lines[head]!))) continue;
    const next = lines.slice(head + 1, head + 35);
    if (SAI_HEADING.test([lines[head]!, ...next].join(' ')) || /^benchmarks?$/i.test(next[0] ?? '')) continue;
    if (!next.slice(0, 12).some((l) => l.length >= 80 || /\b(19|20)\d{2}\b/.test(l))) continue;
    const nameAbove = (i: number) => { let a = i - 1; while (a >= 0 && !lines[a]) a -= 1; return a >= 0 && isNameLine(lines[a]!); };
    let start = head;
    if (nameAbove(head) || /\bsince\b|\b(?:19|20)\d{2}\b|;$/i.test(lines[head]!) || /^portfolio managers?\s+(?:of|with|at|for)\s+(?!the\s+(?:funds?|portfolios?)\b)/i.test(lines[head]!)) {
      for (let i = head - 1; i >= Math.max(0, head - 30); i--) {
        const l = lines[i]!;
        if (l.length >= 160 || (l.length < 90 && ITEM6.test(l)) || SAI_HEADING.test(l)) break;
        start = i;
        if (ITEM5_EXACT.test(l) && !nameAbove(i)) break;         // the heading of the table (a title cell under a name is not one)
      }
    }
    return { text: lines.slice(start, head + 35).join('\n'), found: true, anchor: 'heading' };
  }
  return { text: '', found: false, anchor: 'none' };
}

const NAME_LINE = new RegExp(`^${NAME}(?:\\s*\\([^)]{0,60}\\))?$`);
/** A line that is a person's name and nothing else ("Vikram Rajgopalan", "Desmond R. Garrow, CFA"). */
function isNameLine(raw: string): boolean {
  const line = raw.replace(/\s*,\s*(CFA|CPA|CAIA|FRM|Ph\.?D\.?)\b\.?/g, '').replace(/[*†‡]+$/, '').trim();
  const m = line.length <= 70 ? NAME_LINE.exec(line) : null;
  return !!(m && cleanName(m[1]!));
}
const CELL_SINCE = String.raw`(?:(?:has\s+)?(?:co-?)?managed\s+(?:the\s+)?(?:fund|portfolio)\s+)?(?:since|from)\s+`;
const YEAR_CELL = new RegExp(`^(?:${CELL_SINCE})?(?:(?:(?:the\\s+)?(?:fund|portfolio)(?:'s)?\\s+|its\\s+)?inception\\s*(?:in|,)?\\s*\\(?\\s*)?(?:(${MONTH_NAMES}),?\\s+)?(?:\\d{1,2},?\\s+)?((?:19|20)\\d{2})\\)?[*\\u2020\\u2021]*(?:\\s*\\((?:(?:fund|portfolio)\\s+)?inception\\))?[*\\u2020\\u2021]*[.;]?$`, 'i');
const YEAR_CELL_PLAIN = new RegExp(`^(?:(?:since|from)\\s+)?(?:(?:its\\s+)?inception\\s*(?:in|,)?\\s*\\(?\\s*)?(?:(${MONTH_NAMES})\\s+)?(?:\\d{1,2},?\\s+)?((?:19|20)\\d{2})\\)?\\.?$`, 'i');
/**
 * A date cell that says "since": it can only be a start date, so it is looked for further down the row than a bare year.
 */
const SINCE_CELL = new RegExp(`^${CELL_SINCE}`, 'i');
/** "Since Inception" as the whole cell: the start is the fund's inception, and no year is given. */
const INCEPTION_CELL = /^(?:since\s+)?(?:(?:the\s+)?(?:fund|portfolio)(?:'s)?\s+|its\s+)?inception[*†‡]*\.?$/i;
const YEARS_CELL = /^(?:(less than (?:one|1)|under (?:one|1))\s+year|(\d{1,2})\s+years?)\b/i;
/**
 * How far down a row is read: a bare year within 4 lines of the name, a "since" date or a sentence about the fund within
 * 8.
 */
const ROW_NEAR = 4;
const ROW_FAR = 8;

/** Pure: managers laid out as a table, one cell to a line after the HTML is flattened: "Jane Q. */
export function extractManagerTable(text: string, filedYear: number | null): ManagerFact[] {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const out: ManagerFact[] = [];
  const TITLE_CELL = /portfolio manager|managing director|vice president|president|partner|principal|analyst|officer|\bcio\b|head of|director|strategist|founder|chairman/i;
  // a row starts at a line that is a person's name, alone or followed by a comma and the person's title
  const rowStart = (raw: string): { name: string; titled: boolean } | null => {
    if (raw.length > 130) return null;
    const line = raw.replace(/\s*,\s*(CFA|CPA|CAIA|FRM|Ph\.?D\.?)\b\.?/g, '').replace(/[*†‡]+$/, '').trim();
    const whole = line.length <= 70 ? NAME_LINE.exec(line) : null;
    // "Dana Kimball Portfolio Manager" on one line: the name, with its title beside it
    if (whole) { const n = cleanName(whole[1]!); return n ? { name: n, titled: n.split(' ').length < whole[1]!.trim().split(/\s+/).length && TITLE_TAIL.test(whole[1]!.trim().split(/\s+/).pop()!) } : null; }
    const comma = line.indexOf(',');
    if (comma > 0 && TITLE_CELL.test(line.slice(comma + 1))) { const m = NAME_LINE.exec(line.slice(0, comma).trim()); const n = m ? cleanName(m[1]!) : null; return n ? { name: n, titled: true } : null; }
    return null;
  };
  const nameOf = (line: string): string | null => rowStart(line)?.name ?? null;
  type Hit = { year: number | null; month: number | null; inception: boolean } | null;
  const dateOf = (y: RegExpExecArray): Hit => ({ year: Number(y[2]), month: y[1] ? MONTHS[y[1].toLowerCase()] ?? null : null, inception: false });
  // A row of names over a row of cells: the cells under the names belong to the names one to one, not to the last name.
  // As many "since" cells as names are paired off in order; with any other count nothing new is read for those names.
  const paired = new Map<number, { hit: Hit; cell: string }>();
  const inRun = new Set<number>();
  for (let i = 0; i < lines.length; i++) {
    if (!nameOf(lines[i]!)) continue;
    let k = 1;
    while (i + k < lines.length && nameOf(lines[i + k]!)) k += 1;
    if (k >= 2) {
      const dates: Array<{ hit: Hit; cell: string }> = [];
      for (let j = i + k; j < Math.min(lines.length, i + k + 4 * k + 2); j++) {
        const cell = lines[j]!;
        if (nameOf(cell) || (cell.length < 90 && ITEM6.test(cell))) break;
        const y = SINCE_CELL.test(cell) ? YEAR_CELL.exec(cell) : null;
        if (y) dates.push({ hit: dateOf(y), cell });
        else if (/^since/i.test(cell) && INCEPTION_CELL.test(cell)) dates.push({ hit: { year: null, month: null, inception: true }, cell });
      }
      for (let x = 0; x < k; x++) { inRun.add(i + x); if (dates.length === k) paired.set(i + x, dates[x]!); }
    }
    i += k - 1;
  }
  for (let i = 0; i < lines.length; i++) {
    const name = nameOf(lines[i]!);
    if (!name) continue;
    let year: number | null = null; let month: number | null = null; let evidence = lines[i]!; let titled = rowStart(lines[i]!)?.titled ?? false;
    let inception = false;
    const pair = paired.get(i);
    if (pair?.hit) {
      const y = pair.hit.year !== null && filedYear !== null && (pair.hit.year > filedYear || pair.hit.year < 1950) ? null : pair.hit.year;
      if (y !== null || pair.hit.inception) out.push({ name, startYear: y, startMonth: y === null ? null : pair.hit.month, title: null, confidence: y ? 0.8 : 0.4, evidence: `${lines[i]!} | ... | ${pair.cell}`.slice(0, 400), ...inceptionFlag(pair.hit.inception, 0.8) });
      continue;
    }
    const plain = inRun.has(i);                                  // one of a row of names whose cells could not be paired off
    // the row read as one piece of text, for a year it ties to the fund: "... and portfolio manager of the Fund since
    // inception."
    let row = lines[i]!;
    const tied = (text: string): Hit => {
      if (plain) return null;
      const r = fundStart(text);
      if (r.fundInception) return { year: null, month: null, inception: true };
      return r.fundYear !== null ? { year: r.fundYear, month: r.fundMonth, inception: false } : null;
    };
    // "... of the Fund since inception" / "." : the year, in brackets on the next line, of the inception just named
    const carried = (h: Hit, k: number): Hit => {
      const y = h?.inception ? new RegExp(`^\\(\\s*${DATE}\\s*\\)[.;]?$`).exec(lines[k] ?? '') : null;
      return y ? { year: Number(y[2]), month: y[1] ? MONTHS[y[1].toLowerCase()] ?? null : null, inception: false } : h;
    };
    // `hit`: a cell that is a date and nothing else, which settles the row at once.
    let hit: Hit = null;
    let said: Hit = carried(tied(row), i + 1);                   // "Name, Title, has managed the fund since its inception." on the name's own line
    for (let j = i + 1; !hit && j <= Math.min(lines.length - 1, i + (plain ? ROW_NEAR : ROW_FAR)); j++) {
      const cell = lines[j]!;
      if (said && !/\bsince$/i.test(row.trim())) break;
      if (nameOf(cell)) break;                                   // the next row begins
      if (cell.length < 90 && ITEM6.test(cell)) break;           // the next part of the summary begins
      const near = j <= i + ROW_NEAR;
      if (!near && cell.length >= 160) break;                    // a paragraph, not a cell: the table is over
      if (near) evidence += ` | ${cell}`;
      if (near && cell.length < 120 && TITLE_CELL.test(cell)) titled = true;
      const y = (plain ? YEAR_CELL_PLAIN : YEAR_CELL).exec(cell);
      const n = near ? YEARS_CELL.exec(cell) : null;
      if (said) { if (cell.length < 160) { row += ` ${cell}`; said = carried(tied(row), j + 1) ?? said; } }
      else if (y && (near || SINCE_CELL.test(cell))) hit = dateOf(y);
      else if (!plain && INCEPTION_CELL.test(cell) && (near || /^since/i.test(cell))) hit = carried({ year: null, month: null, inception: true }, j + 1);
      else if (n && filedYear) hit = { year: n[1] ? filedYear : filedYear - Number(n[2]), month: null, inception: false };
      else if (cell.length < 160) {
        row += ` ${cell}`; said = carried(tied(row), j + 1);
        if (said && !near) evidence += ` | ... | ${cell}`;
      }
      if (hit && !near) evidence += ` | ... | ${cell}`;
    }
    hit = hit ?? said;
    if (hit) { year = hit.year; month = hit.month; inception = hit.inception; }
    if (year !== null && filedYear !== null && (year > filedYear || year < 1950)) year = null;
    // a bare name-like line with neither a date nor a title beside it is not taken for a manager
    if (year === null && !titled && !inception) continue;
    out.push({ name, startYear: year, startMonth: month, title: null, confidence: year ? 0.8 : 0.4, evidence: evidence.slice(0, 400), ...inceptionFlag(inception && year === null, 0.8) });
  }
  return out;
}

const SURNAME = String.raw`[A-Z][a-zA-Z'\-]+`;
const ONE_HONORIFIC = String.raw`(?:(?:Mr|Ms|Mrs|Dr)\.?\s+${SURNAME}|(?:Messrs|Mses|Mmes)\.?\s+${SURNAME}(?:,\s*${SURNAME})*(?:,?\s+and\s+${SURNAME})?)`;
/**
 * Those people, straight before their own "has/have managed the Fund since" (or "has been a Portfolio Manager of the
 * Fund since").
 */
const CLAUSE_RE = new RegExp(String.raw`(?<![A-Za-z])(${ONE_HONORIFIC}(?:(?:,\s*|,?\s+and\s+)${ONE_HONORIFIC})*)\s+(?:has|have)\s+(?:(?:co-?)?managed|been\s+(?:a\s+|the\s+)?(?:lead\s+|senior\s+|co-?)?portfolio\s+managers?\s+(?:of|for))\s+the\s+(?:Fund|Portfolio)\s+since\s+`, 'g');
/** The date after that "since": a date, or the fund's inception (with or without a year). */
const CLAUSE_DATE = new RegExp(`^(?:${INCEPTION_OF_CS}(?:\\s*(?:in\\s+|on\\s+|,\\s*|\\(\\s*)${DATE})?|${DATE})`);
/** A list of dates: not one clause's date, and read elsewhere. */
const DATE_LIST_NEXT = new RegExp(`^\\s*(?:,|and\\b)\\s*(?:(?:${MONTH_NAMES}),?\\s+)?(?:\\d{1,2},?\\s+)?(?:19|20)\\d{2}\\b`);

/** Pure: the dates a sentence gives person by person, each to the people named straight before its own verb: "Mr. */
function clauseDates(sentence: string, known: string[]): Array<{ name: string; startYear: number | null; startMonth: number | null; sinceInception?: boolean }> {
  const out: Array<{ name: string; startYear: number | null; startMonth: number | null; sinceInception?: boolean }> = [];
  for (const m of sentence.matchAll(CLAUSE_RE)) {
    const after = sentence.slice(m.index! + m[0].length);
    const d = CLAUSE_DATE.exec(after);
    if (!d) continue;
    if (DATE_LIST_NEXT.test(after.slice(d[0].length))) continue;
    const yearText = d[2] ?? d[4];
    const monthText = d[1] ?? d[3];
    const inception = /^(?:(?:the\s+)?(?:fund|portfolio)(?:'s|s')?\s+|its\s+|the\s+)?(?:inception|commencement|launch)\b/i.test(d[0]);
    if (!yearText && !inception) continue;
    const surnames = m[1]!.replace(/\b(?:Mr|Ms|Mrs|Dr|Messrs|Mses|Mmes)\b\.?\s+/g, ' ').split(/,|\band\b/).map((x) => x.trim()).filter(Boolean);
    for (const sur of surnames) {
      const who = [...new Set(known.map(plainName))].filter((k) => k.split(' ').pop()!.toLowerCase() === sur.toLowerCase());
      if (who.length !== 1 || out.some((o) => o.name === who[0])) continue;
      out.push(yearText
        ? { name: who[0]!, startYear: Number(yearText), startMonth: monthText ? MONTHS[monthText.toLowerCase()] ?? null : null }
        : { name: who[0]!, startYear: null, startMonth: null, sinceInception: true });
    }
  }
  return out;
}

/** Pure: everything the manager window says. */
export function extractManagersFromWindow(rawWindow: string, filedYear: number | null): ManagerFact[] {
  // flattened HTML leaves a space before commas and full stops ("Wilf Enderby , Portfolio Manager")
  const windowText = rawWindow.replace(/[ \t]+([,.;])/g, '$1');
  const facts = new Map<string, ManagerFact>();
  const add = (f: ManagerFact) => {
    const key = f.name.toLowerCase();
    const prev = facts.get(key);
    if (!prev || (f.startYear && !prev.startYear) || (f.confidence > prev.confidence && (f.startYear || !prev.startYear))) facts.set(key, keepFlag({ ...prev, ...f, startYear: f.startYear ?? prev?.startYear ?? null, startMonth: f.startMonth ?? prev?.startMonth ?? null }, prev, f));
    else facts.set(key, keepFlag(prev, prev, f));
  };
  for (const f of extractManagers(windowText)) add(f);
  // "Name, Title.
  const sentences = windowText.replace(/\n/g, ' . ').split(SENTENCE_SPLIT).map((s) => s.trim()).filter(Boolean);
  const nameRe = new RegExp(NAME, 'g');
  const namesIn = (s: string): string[] => { const out: string[] = []; let m: RegExpExecArray | null; nameRe.lastIndex = 0; while ((m = nameRe.exec(s))) { const n = cleanName(m[1]!); if (n && !out.includes(n)) out.push(n); } return out; };
  const windowNames = namesIn(windowText);
  let pending: string[] = [];
  for (const s of sentences) {
    const ev = s.slice(0, 400);
    if (!/\brespectively\b/i.test(s) && /\bsince\b/.test(s)) {
      const known = [...new Set([...facts.values()].map((f) => f.name).concat(windowNames))];
      for (const c of clauseDates(s, known)) add({ ...c, title: null, confidence: c.startYear ? 0.85 : 0.5, evidence: ev, ...inceptionFlag(!!c.sinceInception, 0.85) });
    }
    if (/\brespectively\b/i.test(s) && /\bsince\b/i.test(s)) {
      // "Ms. Hsui, Mr. Mauro and Mr.
      const before = s.split(/\bsince\b/i)[0] ?? '';
      const known = [...new Set([...facts.values()].map((f) => f.name).concat(namesIn(windowText)))];
      const people: string[] = [];
      for (const m of before.matchAll(new RegExp(`(?:(?:Mr|Ms|Mrs|Dr|Messrs|Mses)\\.?\\s+([A-Z][a-zA-Z'\\-]+))|${NAME}`, 'g'))) {
        const surname = m[1];
        const full = surname ? known.find((k) => k.split(' ').pop()!.toLowerCase() === surname.toLowerCase()) ?? null : (m[2] ? cleanName(m[2]) : null);
        if (full && !people.includes(full)) people.push(full); else if (surname && !full) people.push(`?${surname}`);
      }
      const years = [...(s.split(/\bsince\b/i).slice(1).join(' since ').matchAll(/\b((?:19|20)\d{2})\b/g))].map((m) => Number(m[1]));
      const who = people.length ? people : pending;
      if (who.length && who.length === years.length && who.every((n) => !n.startsWith('?'))) who.forEach((n, i) => add({ name: n, startYear: years[i]!, startMonth: null, title: null, confidence: 0.85, evidence: ev }));
      pending = []; continue;
    }
    if (/^(?:(?:he|she|they)\b|(?:mr|ms|mrs|dr)\.\s)/i.test(s) && pending.length && /manag|portfolio|served|responsib/i.test(s)) {
      const { year, month, inception } = personStart(fundStart(s));
      if (year || inception) for (const n of spokenOf(s, pending)) add({ name: n, startYear: year, startMonth: month, title: null, confidence: year ? 0.85 : 0.5, evidence: ev, ...inceptionFlag(inception, 0.85) });
      if (!/^(he|she)\b/i.test(s) || year) pending = [];
      continue;
    }
    const first = namesIn(s.slice(0, 90));
    // a short sentence that opens with a person's name sets up "He has managed..." in the next one
    pending = first.length && s.length < 240 && new RegExp(`^(?:${NAME})`).test(s) ? first.slice(0, 1) : pending.length && s.length < 60 ? pending : [];
  }
  for (const f of extractManagerTable(windowText, filedYear)) add(f);
  return mergeSamePerson([...facts.values()]);
}

/** Pure: a name without its credentials ("Jonah Reilly, CFA" -> "Jonah Reilly"). */
export function plainName(name: string): string {
  return name.replace(/\s*,?\s+(CFA|CPA|CAIA|FRM|Ph\.?D\.?|Jr\.?|Sr\.?|II|III|IV)(?=\s*,|\s*$)/g, (m, c: string) => (/^(Jr|Sr|II|III|IV)/.test(c) ? m : '')).replace(/\s*,\s*$/, '').replace(/\s+/g, ' ').trim();
}

/**
 * Pure: one row per person. The same manager is often read twice, once with credentials and a date and once plainly with
 * none, or once cut short at an initial ("Roger A.").
 */
export function mergeSamePerson(facts: ManagerFact[]): ManagerFact[] {
  const out: ManagerFact[] = [];
  const key = (n: string) => plainName(n).toLowerCase().replace(/\./g, '');
  for (const f of facts.map((x) => ({ ...x, name: plainName(x.name) })).sort((a, b) => b.name.length - a.name.length)) {
    const k = key(f.name);
    const same = out.find((o) => { const ok = key(o.name); return ok === k || ok.startsWith(`${k} `) || k.startsWith(`${ok} `); });
    if (!same) { out.push(f); continue; }
    if (f.startYear !== null && (same.startYear === null || f.startYear < same.startYear)) { same.startYear = f.startYear; same.startMonth = f.startMonth; same.evidence = f.evidence; }
    same.confidence = Math.max(same.confidence, f.confidence);
    if (f.sinceInception) { same.inceptionConfidence = Math.max(same.inceptionConfidence ?? 0, f.inceptionConfidence ?? 0); same.sinceInception = true; }
  }
  return out.map((f) => (f.startYear !== null && f.sinceInception ? unflagged(f) : f));
}

export function resolveSinceInception(facts: ManagerFact[], inceptionDate: string | null, filedYear: number | null = null): ManagerFact[] {
  const d = /^(\d{4})-(\d{2})-\d{2}/.exec(inceptionDate ?? '');
  if (!d) return facts;
  const year = Number(d[1]); const month = Number(d[2]);
  if (year < 1924 || (filedYear !== null && year > filedYear)) return facts;
  return facts.map((f) => {
    if (!f.sinceInception || f.startYear !== null) return f;
    return {
      ...f, startYear: year, startMonth: month >= 1 && month <= 12 ? month : null,
      confidence: Math.min(INCEPTION_CONFIDENCE, f.inceptionConfidence ?? INCEPTION_CONFIDENCE),
      evidence: `Start date is the fund's inception date (${d[0]}): the prospectus says "since inception" and gives no year. ${f.evidence}`.slice(0, 400),
    };
  });
}

export type ManagerParseStatus = 'ok' | 'undated' | 'no_managers' | 'no_window' | 'no_section' | 'no_document';

export function parseSeriesManagers(text: string, seriesId: string, seriesNames: Array<{ series_id: string; name: string }>, filedYear: number | null, sections: Map<string, string[]> = splitByFund(text, seriesNames)): { status: ManagerParseStatus; facts: ManagerFact[]; anchor: string } {
  const own = sections.get(seriesId);
  const single = seriesNames.length <= 1;
  if (!(own && own.length > 20) && !single) return { status: 'no_section', facts: [], anchor: 'none' };
  const body = own && own.length > 20 ? own.join('\n') : text;
  const summary = own && own.length > 20 && !single ? ownSummary(own, seriesId, seriesNames) : null;
  const ws = summary ? managerWindow(summary.join('\n')) : null;
  const w = ws && ws.anchor === 'item6' ? ws : managerWindow(body);
  if (!w.found) return { status: 'no_window', facts: [], anchor: 'none' };
  const weight = own && own.length > 20 ? 1.0 : 0.9;
  const scaled = (c: number) => Math.round(c * weight * (w.anchor === 'item6' ? 1 : 0.9) * 100) / 100;
  const facts = extractManagersFromWindow(w.text, filedYear).map((f) => ({ ...f, confidence: scaled(f.confidence), ...(f.sinceInception ? { inceptionConfidence: scaled(f.inceptionConfidence ?? 0.8) } : {}) }));
  if (facts.length === 0) return { status: 'no_managers', facts, anchor: w.anchor };
  return { status: facts.some((f) => f.startYear !== null) ? 'ok' : 'undated', facts, anchor: w.anchor };
}

export function tenureFromManagers(rows: Array<{ start_year: number | null; start_month: number | null; confidence: number }>, asOfMonth: string, clearYears: number, minConfidence = 0.7): { years: number | null; unclear: boolean } {
  const y = Number(asOfMonth.slice(0, 4)); const m = Number(asOfMonth.slice(5, 7));
  let best: number | null = null;
  for (const r of rows) {
    if (r.start_year === null || Number(r.confidence) < minConfidence) continue;
    const t = y + m / 12 - (r.start_year + (r.start_month ?? 6) / 12);
    if (t >= 0 && (best === null || t > best)) best = t;
  }
  if (best === null) return { years: null, unclear: rows.length > 0 };
  if (best >= clearYears) return { years: Number(best.toFixed(2)), unclear: false };
  const undated = rows.some((r) => r.start_year === null || Number(r.confidence) < minConfidence);
  return undated ? { years: null, unclear: true } : { years: Number(best.toFixed(2)), unclear: false };
}

export const LATEST_MANAGERS_SQL = `
  WITH latest AS (
    SELECT DISTINCT ON (series_id) series_id, accession FROM (
      SELECT series_id, accession, filed FROM manager_parses
      UNION ALL SELECT series_id, accession, filed FROM managers) u
    ORDER BY series_id, filed DESC NULLS LAST)
  SELECT m.series_id, m.name, m.start_year, m.start_month, m.confidence::float AS confidence, m.accession, m.filed::text AS filed
  FROM managers m JOIN latest l ON l.series_id = m.series_id AND l.accession IS NOT DISTINCT FROM m.accession`;

interface FilingTarget { adsh: string; cik: string; filed: string; series: string[] }

/** Puts the names already on file through `cleanName`, so that a prospectus need not be read again for them. Names entered by hand stay. */
async function cleanStoredNames(ctx: JobContext): Promise<number> {
  const names = await query<{ name: string }>('SELECT DISTINCT m.name FROM managers m JOIN manager_parses p ON p.series_id = m.series_id AND p.accession = m.accession', [], ctx.db);
  let changed = 0;
  for (const { name } of names) {
    const clean = cleanName(name);
    if (clean === name) continue;
    const own = 'EXISTS (SELECT 1 FROM manager_parses p WHERE p.series_id = m.series_id AND p.accession = m.accession)';
    if (clean !== null) changed += (await ctx.db.query(`UPDATE managers m SET name = $2 WHERE m.name = $1 AND ${own} AND NOT EXISTS (SELECT 1 FROM managers o WHERE o.series_id = m.series_id AND o.accession = m.accession AND o.name = $2)`, [name, clean])).rowCount ?? 0;
    changed += (await ctx.db.query(`DELETE FROM managers m WHERE m.name = $1 AND ${own}`, [name])).rowCount ?? 0;
  }
  return changed;
}

export const managersJob: Job = {
  name: 'managers',
  description: 'Portfolio managers of every active fund, read from the "Management" part of the fund\'s own summary in its latest prospectus on EDGAR. Each prospectus is downloaded once and read for every fund it covers; one already read is skipped. Params: series=S000...,S000... | plan=true (only the funds of the plan) | limit=N filings | force=true',
  async run(ctx: JobContext, params: JobParams) {
    const wanted = listParam(params, 'series');
    const limit = intParam(params, 'limit', 0);
    const force = flag(params, 'force', false);
    const scope = wanted.length ? 'f.series_id = ANY($1)' : flag(params, 'plan', false) ? 'f.series_id IN (SELECT series_id FROM plan_funds)' : `f.status = 'active' AND COALESCE(f.is_manual, false) = false`;
    const rows = await query<{ series_id: string; adsh: string; cik: string; filed: string }>(
      `SELECT DISTINCT ON (rc.series_id) rc.series_id, s.adsh, s.cik, s.filed::text AS filed
       FROM rr_series_classes rc JOIN rr_submissions s ON s.adsh = rc.adsh JOIN funds f ON f.series_id = rc.series_id
       WHERE ${scope} AND s.form IN ('485BPOS','485APOS','497','N-1A','N-1A/A')
       ORDER BY rc.series_id, (s.form = '485BPOS') DESC, s.filed DESC`, wanted.length ? [wanted] : [], ctx.db);
    const done = force ? new Set<string>() : new Set((await query<{ k: string }>(`SELECT series_id || '|' || accession AS k FROM manager_parses`, [], ctx.db)).map((r) => r.k));
    const byFiling = new Map<string, FilingTarget>();
    for (const r of rows) {
      if (done.has(`${r.series_id}|${r.adsh}`)) continue;
      if (!byFiling.has(r.adsh)) byFiling.set(r.adsh, { adsh: r.adsh, cik: r.cik, filed: r.filed, series: [] });
      byFiling.get(r.adsh)!.series.push(r.series_id);
    }
    let filings = [...byFiling.values()].sort((a, b) => b.series.length - a.series.length);
    if (limit > 0) filings = filings.slice(0, limit);
    const counts: Record<string, number> = { funds: rows.length, already_read: rows.length - [...byFiling.values()].reduce((n, f) => n + f.series.length, 0), filings: filings.length, documents: 0, managers: 0, ok: 0, undated: 0, no_managers: 0, no_window: 0, no_section: 0, no_document: 0, not_read: 0, since_inception: 0, from_inception: 0 };
    ctx.log(`${rows.length} funds, ${counts.already_read} already read; ${filings.length} prospectus filings to read`);
    let n = 0;
    const folderOf = (f: FilingTarget) => `https://www.sec.gov/Archives/edgar/data/${Number(f.cik)}/${f.adsh.replace(/-/g, '')}`;
    // The list of a filing's documents and the largest of them are asked for while the filings before it are still
    // being read; everything is read and saved one filing after the other, in the same order as without it.
    // Returns the filings that could not be read.
    const readAll = async (list: FilingTarget[], again: boolean): Promise<FilingTarget[]> => {
      const left: FilingTarget[] = [];
      const ahead = fetchedAhead(list, FILINGS_AHEAD, async (f) => {
        ctx.signal?.throwIfAborted();
        const idx = await ctx.sec.getJson<{ directory: { item: Array<{ name: string; size: string }> } }>(`${folderOf(f)}/index.json`);
        const cands = idx.directory.item.filter((i) => /\.html?$/i.test(i.name) && !/-index/i.test(i.name) && Number(i.size) > 20_000).sort((a, b) => Number(b.size) - Number(a.size)).slice(0, 3);
        return { cands, first: cands[0] ? await ctx.sec.getBuffer(`${folderOf(f)}/${cands[0].name}`) : null };
      });
      for await (const { item: f, got, error } of ahead) {
        ctx.signal?.throwIfAborted();
        if (!again) { ctx.progress?.(n, filings.length, 'filings'); n += 1; }
        const folder = folderOf(f);
        const names = await query<{ series_id: string; name: string }>('SELECT DISTINCT series_id, series_name AS name FROM rr_series_classes WHERE adsh = $1 AND series_name IS NOT NULL', [f.adsh], ctx.db);
        const filedYear = Number(f.filed.slice(0, 4)) || null;
        let docs: Array<{ url: string; text: string; sha: string; sections: Map<string, string[]> }> = [];
        try {
          if (!got) throw error;
          for (const [k, c] of got.cands.entries()) {
            const buf = k === 0 && got.first ? got.first : await ctx.sec.getBuffer(`${folder}/${c.name}`);
            counts.documents! += 1;
            const { text, sections } = withinTime(() => { const t = htmlToText(buf.toString('utf8')); return { text: t, sections: splitByFund(t, names) }; });
            docs.push({ url: `${folder}/${c.name}`, text, sha: createHash('sha256').update(buf).digest('hex'), sections });
            if (text.split('\n').some((l) => l.trim().length < 90 && ITEM6.test(l.trim()))) { docs = [docs[docs.length - 1]!]; break; }
          }
        } catch (e) {
          // a stop is never recorded as a filing that could not be read
          ctx.signal?.throwIfAborted();
          // A filing the SEC no longer has (404) is recorded as one without a document. Any other failure (the connection,
          // a busy server, a block, which is a 403) leaves the filing unrecorded, so a later run reads it again. A document that
          // takes too long would do so again, so its filing is recorded too.
          const gone = tookTooLong(e) || /-> 404$/.test((e as Error).message.trim());
          ctx.log(`${f.adsh}: could not be read: ${(e as Error).message.slice(0, 160)}${gone ? '' : again ? '; it is not recorded as read, so a later run reads it again' : '; it is tried once more at the end'}`);
          if (!gone) { left.push(f); continue; }
        }
        const inceptionOf = new Map((await query<{ series_id: string; inception_date: string | null }>(`SELECT f.series_id, CASE WHEN ${recordContradicts('f.first_nport_month', 'f.inception_date')} THEN NULL ELSE f.inception_date::text END AS inception_date FROM funds f WHERE f.series_id = ANY($1)`, [f.series], ctx.db)).map((r) => [r.series_id, r.inception_date]));
        for (const sid of f.series) {
          let best: { status: ManagerParseStatus; facts: ManagerFact[]; anchor: string } = { status: 'no_document', facts: [], anchor: 'none' };
          let used: { url: string; sha: string } | null = null;
          const rank: Record<ManagerParseStatus, number> = { ok: 5, undated: 4, no_managers: 3, no_window: 2, no_section: 1, no_document: 0 };
          for (const d of docs) {
            // one text that cannot be read in time costs its own fund the managers, and the job goes on with the next
            let r = { ...best, status: 'no_managers' as ManagerParseStatus };
            try { r = withinTime(() => parseSeriesManagers(d.text, sid, names, filedYear, d.sections)); } catch (e) {
              if (!tookTooLong(e)) throw e;
              ctx.log(`${sid}: reading its managers from ${d.url} took too long and was broken off`);
            }
            if (rank[r.status] > rank[best.status]) { best = r; used = { url: d.url, sha: d.sha }; }
          }
          if (best.facts.length) {
            // "since inception" with no year: the fund's inception date, where the fund has one; the manager stays undated
            // where it has none
            const resolved = resolveSinceInception(best.facts, inceptionOf.get(sid) ?? null, filedYear);
            counts.since_inception! += best.facts.filter((m) => m.sinceInception).length;
            counts.from_inception! += resolved.filter((m, i) => m !== best.facts[i]).length;
            best = { ...best, facts: resolved, status: resolved.some((m) => m.startYear !== null) ? 'ok' : 'undated' };
          }
          counts[best.status]! += 1;
          await query('DELETE FROM managers WHERE series_id = $1 AND accession = $2', [sid, f.adsh], ctx.db);
          if (best.facts.length) {
            counts.managers! += await bulkInsert('managers',
              { series_id: 'text', name: 'text', start_year: 'int', start_month: 'int', title: 'text', accession: 'text', filed: 'date', confidence: 'numeric', evidence: 'text' },
              best.facts.map((m) => ({ series_id: sid, name: m.name, start_year: m.startYear, start_month: m.startMonth, title: m.title, accession: f.adsh, filed: f.filed, confidence: m.confidence, evidence: m.evidence })),
              '(series_id, name, accession) DO UPDATE SET start_year = EXCLUDED.start_year, start_month = EXCLUDED.start_month, confidence = EXCLUDED.confidence, evidence = EXCLUDED.evidence, extracted_at = now()', ctx.db);
          }
          await query(
            `INSERT INTO manager_parses (series_id, accession, filed, url, sha256, status, managers, dated) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT (series_id, accession) DO UPDATE SET url = EXCLUDED.url, sha256 = EXCLUDED.sha256, status = EXCLUDED.status, managers = EXCLUDED.managers, dated = EXCLUDED.dated, parsed_at = now()`,
            [sid, f.adsh, f.filed, used?.url ?? docs[0]?.url ?? null, used?.sha ?? docs[0]?.sha ?? null, best.status, best.facts.length, best.facts.filter((m) => m.startYear !== null).length], ctx.db);
        }
        if (!again && n % 100 === 0) ctx.log(`${n} of ${filings.length} filings read: ${counts.ok} funds with dated managers, ${counts.undated} with names only, ${counts.no_managers + counts.no_window + counts.no_section + counts.no_document} without`);
      }
      return left;
    };
    // a filing the SEC did not give (a busy server, a broken connection) is asked for once more when the others are read
    const cleaned = await cleanStoredNames(ctx);
    if (cleaned) ctx.log(`${cleaned} names on file held a title or a date and were corrected`);
    let left = await readAll(filings, false);
    if (left.length) {
      ctx.log(`${left.length} of ${filings.length} prospectus filings could not be read; trying them once more`);
      left = await readAll(left, true);
    }
    counts.not_read = left.length;
    if (counts.not_read) return withPartial(counts, `${counts.not_read} of ${filings.length} prospectus filings could not be read from the SEC. They are not recorded as read: the next run of this job reads them again.`);
    return counts;
  },
};

export { str as _str };
