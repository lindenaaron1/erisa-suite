/** Every parameter name a job reads (a property of params, or a name given to flag, intParam or listParam). */
export const KNOWN_JOB_PARAMS: ReadonlySet<string> = new Set([
  'all', 'asOf', 'bestFunds', 'ciks', 'datasets', 'date', 'days', 'derive', 'extend', 'filingsPerCik', 'force', 'from', 'groups', 'holdings', 'holdingsQuarters',
  'latest', 'limit', 'plan', 'lists', 'months', 'peers', 'popularIndex', 'priceLimit', 'prices', 'profiles', 'quarterEnd', 'quarters', 'refreshDays', 'score',
  'series', 'strategyOnly', 'supersede', 'tickers', 'to', 'watchlist', 'years',
]);

/** Pure: the edit distance between two short words (for "did you mean"). */
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length]![b.length]!;
}

/** Pure: why a job's command-line words cannot be run as written, or null. `words` are the words after the job name. */
export function paramProblems(words: string[]): string | null {
  const problems: string[] = [];
  for (const w of words) {
    if (w.trim() === '') continue;
    const m = /^(?:--?)?([^=]+)=(.*)$/.exec(w);
    const name = m ? m[1]! : w.startsWith('--') ? w.slice(2) : null;
    if (name === null) { problems.push(`"${w}" has no "=" (write ${w}=true, or name=value)`); continue; }
    if (KNOWN_JOB_PARAMS.has(name)) continue;
    const near = [...KNOWN_JOB_PARAMS].filter((k) => distance(k.toLowerCase(), name.toLowerCase()) <= 2).sort((x, y) => distance(x, name) - distance(y, name));
    problems.push(`"${name}" is not a job parameter${near.length ? ` (did you mean ${near[0]}?)` : ''}`);
  }
  return problems.length ? `Refused, nothing was run: ${problems.join('; ')}.` : null;
}
