// Two ways to ask the SEC for several things at the same time. The SEC holds each connection to about a megabyte a
// second, and the client's own limit of requests a second holds for all of them together.

/**
 * Runs `work` for every item, at most `n` at the same time, each begun in the order of the list. When one fails, no
 * further item is begun, the ones under way are waited for, and the first error is thrown.
 */
export async function forEachTogether<T>(items: readonly T[], n: number, work: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  let failed = false;
  let first: unknown;
  const worker = async (): Promise<void> => {
    while (!failed && next < items.length) {
      const i = next;
      next += 1;
      try { await work(items[i]!, i); } catch (e) { if (!failed) { failed = true; first = e; } }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, worker));
  if (failed) throw first;
}

/**
 * Gives every item with what `fetch` got for it, in the order of the list, while up to `n` fetches of the items ahead
 * are already under way. A fetch that failed is given as its error, when its turn comes.
 */
export async function* fetchedAhead<T, R>(items: readonly T[], n: number, fetch: (item: T, index: number) => Promise<R>): AsyncGenerator<{ item: T; index: number; got: R | null; error: unknown }> {
  const coming: Array<Promise<{ got: R | null; error: unknown }>> = [];
  let next = 0;
  const askMore = () => {
    while (coming.length < Math.max(1, n) && next < items.length) {
      const i = next;
      next += 1;
      coming.push(fetch(items[i]!, i).then((got) => ({ got, error: null }), (error: unknown) => ({ got: null, error: error ?? new Error('failed') })));
    }
  };
  for (let index = 0; index < items.length; index++) {
    askMore();
    const r = await coming.shift()!;
    yield { item: items[index]!, index, ...r };
  }
}
