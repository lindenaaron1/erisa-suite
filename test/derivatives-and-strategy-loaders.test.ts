import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { type Settings } from '../src/config/settings.js';
import * as U from '../src/ingest/universe.js';
import * as D from '../src/ingest/deriv-exposure.js';
import * as RR from '../src/ingest/riskreturn.js';

const s0 = defaultSettings();
const withPeers = (o: Record<string, unknown>): Settings => ({ ...s0, peers: { ...s0.peers, ...o } }) as Settings;

describe('the notional tables of the N-PORT data sets, row by row', () => {
  it('reads the four tables of futures, forwards and swaps, never the option table', () => {
    expect([...D.DERIV_NOTIONAL_TABLES].sort()).toEqual(['FUT_FWD_NONFOREIGNCUR_CONTRACT.tsv', 'FWD_FOREIGNCUR_CONTRACT_SWAP.tsv', 'NONFOREIGN_EXCHANGE_SWAP.tsv', 'OTHER_DERIV_NOTIONAL_AMOUNT.tsv']);
    expect(D.DERIV_NOTIONAL_TABLES).not.toContain('SWAPTION_OPTION_WARNT_DERIV.tsv');
  });
  it('a future: its side from its own payoff profile (long +, short -), its amount and currency as filed', () => {
    const fut = (pay: string, amt = '1000000', cur = 'USD') => D.mapNotionalRow('FUT_FWD_NONFOREIGNCUR_CONTRACT.tsv', { HOLDING_ID: 'H1', PAYOFF_PROFILE: pay, NOTIONAL_AMOUNT: amt, CURRENCY_CODE: cur });
    expect(fut('Long')).toEqual({ holdingId: 'H1', part: { notional: 1000000, currency: 'USD', side: 1 } });
    expect(fut('Short')).toEqual({ holdingId: 'H1', part: { notional: 1000000, currency: 'USD', side: -1 } });
    expect(fut('short', '-250', 'eur')!.part).toEqual({ notional: -250, currency: 'EUR', side: -1 });
    expect(fut('')!.part.side).toBeNull();
  });
  it('a swap: long when the fund receives the reference return, short when it pays it, else no side of its own', () => {
    const swap = (rec: string, pay: string) => D.mapNotionalRow('NONFOREIGN_EXCHANGE_SWAP.tsv', { HOLDING_ID: 'H2', NOTIONAL_AMOUNT: '500', CURRENCY_CODE: 'USD', FIXED_OR_FLOATING_RECEIPT: rec, FIXED_OR_FLOATING_PAYMENT: pay })!.part.side;
    expect(swap('Other', 'Floating')).toBe(1);
    expect(swap('Fixed', 'Other')).toBe(-1);
    expect(swap('Other', 'Other')).toBeNull();
    expect(swap('Fixed', 'Floating')).toBeNull();
  });
  it('a currency forward: the dollar leg where there is one, else the currency bought', () => {
    expect(D.mapNotionalRow('FWD_FOREIGNCUR_CONTRACT_SWAP.tsv', { HOLDING_ID: 'H3', DESC_CURRENCY_PURCHASED: 'EUR', CURRENCY_PURCHASED_AMOUNT: '900', DESC_CURRENCY_SOLD: 'USD', CURRENCY_SOLD_AMOUNT: '1000' })!.part).toEqual({ notional: 1000, currency: 'USD', side: 1 });
    expect(D.mapNotionalRow('FWD_FOREIGNCUR_CONTRACT_SWAP.tsv', { HOLDING_ID: 'H3', DESC_CURRENCY_PURCHASED: 'USD', CURRENCY_PURCHASED_AMOUNT: '1000', DESC_CURRENCY_SOLD: 'JPY', CURRENCY_SOLD_AMOUNT: '150000' })!.part).toEqual({ notional: 1000, currency: 'USD', side: 1 });
    expect(D.mapNotionalRow('FWD_FOREIGNCUR_CONTRACT_SWAP.tsv', { HOLDING_ID: 'H3', DESC_CURRENCY_PURCHASED: 'EUR', CURRENCY_PURCHASED_AMOUNT: '900', DESC_CURRENCY_SOLD: 'JPY', CURRENCY_SOLD_AMOUNT: '150000' })!.part).toEqual({ notional: 900, currency: 'EUR', side: 1 });
  });
  it('another derivative: its amount, no side of its own', () => {
    expect(D.mapNotionalRow('OTHER_DERIV_NOTIONAL_AMOUNT.tsv', { HOLDING_ID: 'H4', NOTIONAL_AMOUNT: '-75', CURRENCY_CODE: 'USD' })!.part).toEqual({ notional: -75, currency: 'USD', side: null });
  });
  it('a malformed or missing amount, or no holding id, is left out; another table is not read', () => {
    for (const amt of ['', 'N/A', 'abc', 'Infinity']) expect(D.mapNotionalRow('FUT_FWD_NONFOREIGNCUR_CONTRACT.tsv', { HOLDING_ID: 'H1', PAYOFF_PROFILE: 'Long', NOTIONAL_AMOUNT: amt, CURRENCY_CODE: 'USD' }), amt).toBeNull();
    expect(D.mapNotionalRow('FUT_FWD_NONFOREIGNCUR_CONTRACT.tsv', { HOLDING_ID: '', PAYOFF_PROFILE: 'Long', NOTIONAL_AMOUNT: '5', CURRENCY_CODE: 'USD' })).toBeNull();
    expect(D.mapNotionalRow('SWAPTION_OPTION_WARNT_DERIV.tsv', { HOLDING_ID: 'H1', NOTIONAL_AMOUNT: '5' })).toBeNull();
  });
});

describe('a holding\'s notional amount in dollars, signed', () => {
  const part = (notional: number, currency: string | null = 'USD', side: 1 | -1 | null = 1): D.NotionalPart => ({ notional, currency, side });
  it('a dollar amount as it is; another currency converted with the holding\'s own exchange rate (units per dollar) where the notional is in the holding\'s currency', () => {
    expect(D.derivNotionalOfHolding([part(1_000_000)], { exchangeRate: null, payoff: 'Long' })).toBe(1_000_000);
    expect(D.derivNotionalOfHolding([part(900_000, 'EUR')], { currency: 'EUR', exchangeRate: '0.9', payoff: 'Long' })).toBeCloseTo(1_000_000, 4);
    expect(D.derivNotionalOfHolding([part(150_000_000, 'JPY', -1)], { currency: 'jpy', exchangeRate: 150, payoff: 'Short' })).toBeCloseTo(-1_000_000, 4);
  });
  it('another currency with no usable exchange rate is left out (never counted as dollars), and with it the whole holding', () => {
    for (const r of [null, '', '0', '-1', 'x']) expect(D.derivNotionalOfHolding([part(900_000, 'EUR')], { currency: 'EUR', exchangeRate: r, payoff: 'Long' }), String(r)).toBeNull();
    const t = D.newRateTally();
    expect(D.derivNotionalOfHolding([part(900_000, 'EUR'), part(10)], { currency: 'EUR', exchangeRate: null, payoff: 'Long' }, undefined, t)).toBeNull();
    expect(t).toEqual({ holdingRate: 0, inverted: 0, byMedian: 0, unusable: 1 });
  });
  it('the holding\'s rate checked against the quarter\'s median for its currency: the inverse where the rate was filed upside down, none where neither fits; counted', () => {
    const med = D.medianRates(new Map([['JPY', [150, 151, 149, 0.00667, 152]], ['EUR', [0.92, 0.91, 0.93]], ['CHF', []]]));
    expect(med.get('JPY')).toBe(150); expect(med.get('EUR')).toBe(0.92); expect(med.has('CHF')).toBe(false);
    const t = D.newRateTally();
    expect(D.derivNotionalOfHolding([part(150_000_000, 'JPY')], { currency: 'JPY', exchangeRate: 150, payoff: 'Long' }, med, t)).toBeCloseTo(1_000_000, 4);
    expect(D.derivNotionalOfHolding([part(150_000_000, 'JPY')], { currency: 'JPY', exchangeRate: 1 / 150, payoff: 'Long' }, med, t)).toBeCloseTo(1_000_000, 4);
    expect(D.derivNotionalOfHolding([part(920_000, 'EUR')], { currency: 'EUR', exchangeRate: 1 / 0.92, payoff: 'Long' }, med, t)).toBeCloseTo(1_000_000, 4);
    expect(D.derivNotionalOfHolding([part(150_000_000, 'JPY')], { currency: 'JPY', exchangeRate: 3, payoff: 'Long' }, med, t)).toBeNull();
    expect(t).toEqual({ holdingRate: 1, inverted: 2, byMedian: 0, unusable: 1 });
  });
  it('a notional in another currency than the holding\'s: the quarter\'s median rate for it, never the holding\'s own; none without a median', () => {
    const med = D.medianRates(new Map([['EUR', [0.9]]]));
    const t = D.newRateTally();
    expect(D.derivNotionalOfHolding([part(900_000, 'EUR')], { currency: 'USD', exchangeRate: null, payoff: 'Long' }, med, t)).toBeCloseTo(1_000_000, 4);
    expect(D.derivNotionalOfHolding([part(900_000, 'EUR')], { currency: 'GBP', exchangeRate: 0.8, payoff: 'Long' }, med, t)).toBeCloseTo(1_000_000, 4);
    expect(D.derivNotionalOfHolding([part(900_000, 'SEK')], { currency: 'GBP', exchangeRate: 0.8, payoff: 'Long' }, med, t)).toBeNull();
    expect(t).toEqual({ holdingRate: 0, inverted: 0, byMedian: 2, unusable: 1 });
    expect(D.derivNotionalOfHolding([part(500)], { currency: 'EUR', exchangeRate: 0.9, payoff: 'Long' }, med)).toBe(500);
  });
  it('the pass after the holdings stream: the dollar notional of each derivative holding kept, by filing and holding id', () => {
    const med = D.medianRates(new Map([['JPY', [150, 150, 150]]]));
    const pending: D.PendingNotional[] = [
      { accession: 'A1', holdingId: 'H1', parts: [part(150_000_000, 'JPY', 1)], holding: { currency: 'JPY', exchangeRate: '0.0066666667', payoff: 'Long' } },
      { accession: 'A1', holdingId: 'H2', parts: [part(150_000_000, 'JPY', 1)], holding: { currency: 'JPY', exchangeRate: '7', payoff: 'Long' } },
      { accession: 'A1', holdingId: 'H3', parts: [part(100, 'USD', -1)], holding: { currency: 'USD', exchangeRate: null, payoff: 'Short', derivativeCat: 'FUT' } },
      { accession: 'A1', holdingId: 'H4', parts: [part(100)], holding: { payoff: 'Long', isOption: true } },
    ];
    const t = D.newRateTally();
    const u = D.notionalUpdates(pending, med, t);
    expect(u.holdingIds).toEqual(['H1', 'H3']);
    expect(u.accessions).toEqual(['A1', 'A1']);
    expect(u.notionals[0]).toBeCloseTo(1_000_000, 1); expect(u.notionals[1]).toBe(-100);
    expect(t).toMatchObject({ inverted: 1, unusable: 1 });
    expect(D.NOTIONAL_UPDATE_SQL).toMatch(/UPDATE holdings h SET deriv_notional_usd = x\.n FROM unnest\(\$1::text\[\], \$2::text\[\], \$3::numeric\[\]\) AS x\(acc, hid, n\) WHERE h\.holding_id = x\.hid AND h\.accession = x\.acc/);
  });
  it('the side: the part\'s own, else the amount\'s sign or the holding\'s payoff profile', () => {
    expect(D.derivNotionalOfHolding([part(-500, 'USD', 1)], { payoff: 'Short' })).toBe(500);
    expect(D.derivNotionalOfHolding([part(500, 'USD', -1)], { payoff: 'Long' })).toBe(-500);
    expect(D.derivNotionalOfHolding([part(500, 'USD', null)], { payoff: 'Short' })).toBe(-500);
    expect(D.derivNotionalOfHolding([part(-500, 'USD', null)], { payoff: 'Long' })).toBe(-500);
    expect(D.derivNotionalOfHolding([part(500, 'USD', null)], { payoff: 'N/A' })).toBe(500);
  });
  it('several parts of one holding are added', () => {
    expect(D.derivNotionalOfHolding([part(100), part(50, 'USD', -1)], { payoff: null })).toBe(50);
  });
  it('an option, swaption or warrant is never counted, whatever its parts', () => {
    expect(D.derivNotionalOfHolding([part(1000)], { payoff: 'Long', isOption: true })).toBeNull();
    for (const c of ['OPT', 'SWO', 'WAR', 'opt']) expect(D.derivNotionalOfHolding([part(1000)], { payoff: 'Long', derivativeCat: c }), c).toBeNull();
    expect(D.derivNotionalOfHolding([part(1000)], { payoff: 'Long', derivativeCat: 'FUT' })).toBe(1000);
  });
  it('no parts, or none usable: none', () => {
    expect(D.derivNotionalOfHolding(undefined, { payoff: 'Long' })).toBeNull();
    expect(D.derivNotionalOfHolding([], { payoff: 'Long' })).toBeNull();
    expect(D.derivNotionalOfHolding([part(Number.NaN)], { payoff: 'Long' })).toBeNull();
  });
});

describe('a fund\'s exposure from its latest report, % of net assets', () => {
  const g = (cat: string, kind: D.DerivGroup['kind'], o: Partial<D.DerivGroup> = {}): D.DerivGroup => ({ cat, kind, net: 0, gross: 0, short_v: 0, n: 1, ...o });
  it('by asset category: equity, rates, credit, commodities, currencies; long less short and long plus short', () => {
    const e = D.derivExposureOf([
      g('DE', 'deriv', { net: 1_500_000, gross: 2_500_000, n: 3 }), g('DIR', 'deriv', { net: -400_000, gross: 600_000, n: 2 }), g('DCR', 'deriv', { net: 100_000, gross: 300_000 }),
      g('DCO', 'deriv', { net: -50_000, gross: 250_000 }), g('DFE', 'deriv', { net: 10_000, gross: 700_000, n: 4 }), g('DO', 'deriv', { net: 999, gross: 999 }),
    ], 1_000_000)!;
    expect(e).toEqual({ eqNet: 150, eqGross: 250, commNet: -5, commGross: 25, rateNet: -40, creditNet: 10, fxGross: 70, shortEq: 0, shortDebt: 0, rows: 12, unreadEq: 0 });
  });
  it('short sales: stocks and debt apart, as positive shares', () => {
    const e = D.derivExposureOf([g('EC', 'short', { short_v: 300_000 }), g('EP', 'short', { short_v: 20_000 }), g('DBT', 'short', { short_v: 50_000 }), g('ABS-MBS', 'short', { short_v: 5_000 }), g('LON', 'short', { short_v: 1_000 }), g('RF', 'short', { short_v: 77_000 })], 1_000_000)!;
    expect(e.shortEq).toBe(32);
    expect(e.shortDebt).toBe(5.6);
    expect(e.rows).toBe(0);
  });
  it('rounded to a tenth of a percent', () => {
    expect(D.derivExposureOf([g('DE', 'deriv', { net: 1234, gross: 1234 })], 10_000)!.eqNet).toBe(12.3);
    expect(D.derivExposureOf([g('DE', 'deriv', { net: -1236, gross: 1236 })], 10_000)!.eqNet).toBe(-12.4);
  });
  it('a report with no derivative and no short sale: zeros', () => {
    expect(D.derivExposureOf([], 5_000_000)).toEqual({ eqNet: 0, eqGross: 0, commNet: 0, commGross: 0, rateNet: 0, creditNet: 0, fxGross: 0, shortEq: 0, shortDebt: 0, rows: 0, unreadEq: 0 });
  });
  it('options alone (no notional, terms on file) are no derivative exposure: zeros', () => {
    expect(D.derivExposureOf([g('DE', 'option', { n: 5 })], 5_000_000)).toMatchObject({ eqNet: 0, eqGross: 0, rows: 0 });
  });
  it('a report whose futures and swaps carry no notional (loaded before the holdings load kept them): none, never zeros', () => {
    expect(D.derivExposureOf([g('DE', 'unread', { n: 4 })], 5_000_000)).toBeNull();
    expect(D.derivExposureOf([g('DE', 'unread', { n: 1 }), g('DE', 'deriv', { net: 100, gross: 100 })], 1000)).toMatchObject({ eqNet: 10 });
  });
  it('an equity future or swap of the report left unread (no notional, or no usable rate; not an option): counted, and the rule stands aside on it', async () => {
    const e = D.derivExposureOf([g('DE', 'unread', { n: 2 }), g('DIR', 'unread', { n: 5 }), g('DE', 'deriv', { net: 3000, gross: 3000 })], 1000)!;
    expect(e).toMatchObject({ eqNet: 300, unreadEq: 2 });
    const { derivExposurePlacement } = await import('../src/engine/classify.js');
    const facts = { name: 'Acme 2X Fund', isTargetDate: false, isIndex: false, isMoneyMarket: false, isFundOfFunds: false, indexTracked: null, narrowIndex: null, broadIndex: null, sizePercentile: null, styleScore: null, avgYearsToMaturity: null, highYieldPct: null, muniPct: null, tipsPct: null, sectorConcentration: null,
      mix: { equityPct: 90, bondPct: 0, cashPct: 10, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0 } };
    const peers = { ...s0.peers, derivExposurePlacement: true, alternativesSplit: true };
    const placed = { code: 'US_LARGE_BLEND', rule: 'holdings', reason: '' } as never;
    expect(derivExposurePlacement({ ...facts, derivExposure: { ...e, unreadEq: 0 } } as never, peers, placed)?.code).toBe('ALT_LEVERAGED_EQUITY');
    expect(derivExposurePlacement({ ...facts, derivExposure: e } as never, peers, placed)).toBeNull();
  });
  it('no net assets: none', () => {
    for (const nav of [0, -5, null, undefined, 'x', Number.NaN]) expect(D.derivExposureOf([g('DE', 'deriv', { net: 1, gross: 1 })], nav), String(nav)).toBeNull();
  });
  it('malformed numbers are ignored (counted as nothing), numbers given as text are read', () => {
    const e = D.derivExposureOf([g('DE', 'deriv', { net: 'abc', gross: null, n: 'x' }), g('DE', 'deriv', { net: '200', gross: '300', n: '2' }), g('EC', 'short', { short_v: 'NaN' })], '1000')!;
    expect(e).toMatchObject({ eqNet: 20, eqGross: 30, shortEq: 0, rows: 2 });
  });
  it('net assets: the filing\'s own, else the one its holdings\' percentages give', () => {
    expect(D.navOf({ filed_nav: '2000000', pct_nav: 1_900_000 })).toBe(2_000_000);
    expect(D.navOf({ filed_nav: null, pct_nav: '1900000' })).toBe(1_900_000);
    expect(D.navOf({ filed_nav: 0, pct_nav: null })).toBeNull();
  });
  it('the statements: one filing of each fund\'s latest report date (an amendment beside its original is never added twice), the four kinds, that filing\'s net assets', () => {
    expect(D.DERIV_GROUPS_SQL).toMatch(/MAX\(as_of\) AS as_of FROM holdings GROUP BY series_id/);
    for (const sql of [D.DERIV_GROUPS_SQL, D.DERIV_NAV_SQL]) {
      expect(sql).toContain(D.DERIV_PICK_SQL);
      expect(sql).toMatch(/JOIN pick p ON p\.series_id = h\.series_id AND p\.accession = h\.accession AND p\.as_of = h\.as_of/);
    }
    expect(D.DERIV_PICK_SQL).toMatch(/DISTINCT ON \(a\.series_id\)/);
    expect(D.DERIV_PICK_SQL).toMatch(/ORDER BY a\.series_id, \(sna\.accession = a\.accession\) DESC NULLS LAST, nf\.filing_date DESC NULLS LAST, a\.accession DESC/);
    expect(D.DERIV_NAV_SQL).toMatch(/CASE WHEN sna\.accession = p\.accession THEN sna\.net_assets END/);
    expect(D.DERIV_GROUPS_SQL).toContain('deriv_notional_usd');
    for (const k of ["'deriv'", "'short'", "'unread'", "'option'"]) expect(D.DERIV_GROUPS_SQL).toContain(k);
  });
});

describe('the principal investment strategy text of the risk/return data sets', () => {
  it('the tag, read as plain text: escapes and markup out, whitespace collapsed, cut at 6,000 characters', () => {
    expect(RR.STRATEGY_TAG).toBe('StrategyNarrativeTextBlock');
    expect(RR.strategyTextOf('  The Fund invests\\nin   equity\tand\r\nfixed income ETFs.  ')).toBe('The Fund invests in equity and fixed income ETFs.');
    expect(RR.strategyTextOf('<p>The Fund&nbsp;invests in <b>bonds</b>.</p>')).toBe('The Fund invests in bonds .');
    const long = RR.strategyTextOf('word '.repeat(3000))!;
    expect(long.length).toBe(6000);
    for (const v of [undefined, '', '   ', '<p> </p>']) expect(RR.strategyTextOf(v), String(v)).toBeNull();
  });
  it('character references decoded, whatever their number; only markup taken out (a tag starts with a letter or a slash), never a comparison', () => {
    expect(RR.strategyTextOf('The Fund&#8217;s assets &#x2014; at least 80% &lt;b&gt;')).toBe('The Fund’s assets — at least 80% <b>');
    expect(RR.strategyTextOf('returns < 5% and > 2%; <br/>bonds</P>')).toBe('returns < 5% and > 2%; bonds');
    expect(RR.strategyTextOf('a &#0; b &#99999999; c')).toBe('a b c');
  });
  it('a txt.tsv row of the tag, with its series, is a strategy fact; without a series, none', () => {
    expect(RR.classifyTxtRow({ tag: 'StrategyNarrativeTextBlock', adsh: 'A1', series: 'S1', class: '', value: 'Invests  in stocks.' })).toEqual({ kind: 'strategy', adsh: 'A1', series: 'S1', text: 'Invests in stocks.' });
    expect(RR.classifyTxtRow({ tag: 'StrategyNarrativeTextBlock', adsh: 'A1', series: '', value: 'Invests in stocks.' })).toBeNull();
    expect(RR.classifyTxtRow({ tag: 'StrategyNarrativeTextBlock', adsh: 'A1', series: 'S1', value: '  ' })).toBeNull();
  });
  it('newest filing wins, one text per series; of two filed the same day, the first read stays', () => {
    const m = new Map<string, RR.StrategyText>();
    const put = (series: string, adsh: string, text: string, filed: string | null) => RR.keepNewestStrategy(m, { kind: 'strategy', adsh, series, text }, filed);
    put('S1', 'A_OLD', 'old', '2025-03-01');
    put('S1', 'A_NEW', 'new', '2026-03-01');
    put('S1', 'A_OLDER', 'older', '2024-03-01');
    put('S1', 'A_SAME', 'same day', '2026-03-01');
    put('S2', 'A_X', 'undated', null);
    put('S2', 'A_Y', 'dated', '2020-01-01');
    put('S2', 'A_Z', 'undated again', null);
    expect([...m.keys()].sort()).toEqual(['S1', 'S2']);
    expect(m.get('S1')).toEqual({ series_id: 'S1', adsh: 'A_NEW', filed: '2026-03-01', text: 'new' });
    expect(m.get('S2')!.text).toBe('dated');
  });
  it('the statement: one row per series (its key), an older filing never replaces a newer one, only funds on file', () => {
    const sql = RR.STRATEGY_TEXT_SQL;
    expect(sql).toMatch(/INSERT INTO fund_strategy_text \(series_id, text, filed, adsh, source\)/);
    expect(sql).toMatch(/ON CONFLICT \(series_id\) DO UPDATE/);
    expect(sql).toMatch(/WHERE fund_strategy_text\.filed IS NULL OR \(EXCLUDED\.filed IS NOT NULL AND EXCLUDED\.filed >= fund_strategy_text\.filed\)/);
    expect(sql).toMatch(/EXISTS \(SELECT 1 FROM funds fu WHERE fu\.series_id = u\.s\)/);
  });
});

describe('the two readings registered', () => {
  it('readingRuleOn: none with the settings off; each switch named when on, in the settings or in the peer run in effect', () => {
    expect(U.readingRuleOn('deriv', s0, null)).toBeNull();
    expect(U.readingRuleOn('strategy', s0, null)).toBeNull();
    expect(U.readingRuleOn('deriv', withPeers({ derivExposurePlacement: true }), null)).toBe('peers.derivExposurePlacement');
    expect(U.readingRuleOn('strategy', withPeers({ strategyTextAllocation: true }), null)).toBe('peers.strategyTextAllocation');
    expect(U.readingRuleOn('deriv', s0, { derivExposurePlacement: true })).toBe('peers.derivExposurePlacement (the peer run in effect)');
    expect(U.readingRuleOn('strategy', s0, { strategyTextAllocation: true })).toBe('peers.strategyTextAllocation (the peer run in effect)');
    expect(U.READING_KEYS).toEqual(expect.arrayContaining(['deriv', 'strategy']));
  });
  it('loadRuleOn and the load checks: a switched-on rule with nothing loaded ends the universe job partial', () => {
    expect(U.loadRuleOn('deriv', withPeers({ derivExposurePlacement: true }), null)).toBe('peers.derivExposurePlacement');
    expect(U.loadRuleOn('strategy', withPeers({ strategyTextAllocation: true }), null)).toBe('peers.strategyTextAllocation');
    expect(U.loadRuleOn('deriv', s0, null)).toBeNull();
    expect(U.readingRuleOn('deriv', withPeers({ multiAssetOverlayGroup: true }), null)).toBe('peers.multiAssetOverlayGroup');
    expect(U.loadRuleOn('deriv', withPeers({ multiAssetOverlayGroup: true }), null)).toBe('peers.multiAssetOverlayGroup');
    expect(U.readingRuleOn('deriv', s0, { multiAssetOverlayGroup: true })).toBe('peers.multiAssetOverlayGroup (the peer run in effect)');
    const msg = U.notLoadedMessageOf([{ reading: U.STRATEGY_READING_NAME, ruleOn: 'peers.strategyTextAllocation', applies: 10, empty: 'x', load: 'y' }])!;
    expect(msg).toMatch(/strategy/);
  });
  it('the profile build stores the exposure among its readings, and keeps the build before\'s while its rule is on', async () => {
    const r = U.profileReadings(new Map()).find((x) => x.key === 'deriv')!;
    expect(r.name).toMatch(/derivatives/);
    expect(r.run).toBe(D.storeDerivExposure);
    let sent = '';
    await U.loadKeptReadings({ query: async (sql: string) => { sent = sql; return { rows: [], rowCount: 0 }; } } as never, 'deriv');
    expect(sent).toBe('SELECT series_id, deriv_exposure FROM fund_profile WHERE deriv_exposure IS NOT NULL');
    expect(U.profileReadings(new Map()).some((x) => x.key === 'strategy')).toBe(false);
  });
});

describe('loadFundRows reads the two only when they are wanted', () => {
  it('without them: nulls in their place, no join, the statement as the run tests know it', () => {
    const sql = U.fundRowsSql(false, false);
    expect(sql.trim()).toMatch(/^SELECT f\.series_id, f\.peer_group_code AS current_group/);
    expect(sql).toContain('p.deriv_exposure');
    expect(sql).toContain('NULL::text AS strategy_text');
    expect(sql).not.toContain('fund_strategy_text');
  });
  it('with them: the column, and the one text per fund (the table\'s key is the series)', () => {
    const sql = U.fundRowsSql(true, true);
    expect(sql).toContain('p.deriv_exposure');
    expect(sql).toContain('st.text AS strategy_text');
    expect(sql).toContain('LEFT JOIN fund_strategy_text st ON st.series_id = f.series_id');
    expect(sql).toContain('AND f.series_id = ANY($1)');
  });
  it('whether the placement reads the text: its switch, in the settings or in the peer run in effect', () => {
    expect(U.strategyTextWanted(s0, null)).toBe(false);
    expect(U.strategyTextWanted(withPeers({ strategyTextAllocation: true }), null)).toBe(true);
    expect(U.strategyTextWanted(s0, { strategyTextAllocation: true })).toBe(true);
  });
});

