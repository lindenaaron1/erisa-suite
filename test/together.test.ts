// Several requests to the SEC at the same time: a fixed number of items under way, and fetching ahead in order.
import { describe, expect, it } from 'vitest';
import { fetchedAhead, forEachTogether } from '../src/ingest/together.js';

const wait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });

describe('a fixed number of items under way at the same time', () => {
  it('every item once, begun in the order of the list, never more than the number given at once', async () => {
    const items = Array.from({ length: 23 }, (_, i) => i);
    const begun: number[] = []; const ended: number[] = [];
    let open = 0; let most = 0;
    await forEachTogether(items, 6, async (item, index) => {
      expect(index).toBe(item);
      begun.push(item);
      open += 1; most = Math.max(most, open);
      // the later an item, the sooner it is over
      await wait(30 - item);
      open -= 1;
      ended.push(item);
    });
    expect(begun).toEqual(items);
    expect([...ended].sort((a, b) => a - b)).toEqual(items);
    expect(most).toBe(6);
  });

  it('one at a time is the plain loop', async () => {
    const order: string[] = [];
    await forEachTogether(['a', 'b', 'c'], 1, async (x) => { order.push(`begin ${x}`); await wait(3); order.push(`end ${x}`); });
    expect(order).toEqual(['begin a', 'end a', 'begin b', 'end b', 'begin c', 'end c']);
  });

  it('an empty list, and fewer items than may be under way', async () => {
    await forEachTogether([], 6, async () => { throw new Error('nothing to do'); });
    const seen: number[] = [];
    await forEachTogether([1, 2], 6, async (x) => { seen.push(x); });
    expect(seen).toEqual([1, 2]);
  });

  it('after a failure no further item is begun, the ones under way are waited for, and the first error is thrown', async () => {
    const begun: number[] = []; const ended: number[] = [];
    const run = forEachTogether(Array.from({ length: 20 }, (_, i) => i), 4, async (item) => {
      begun.push(item);
      await wait(item === 2 ? 5 : 25);
      if (item === 2) throw new Error('item 2 failed');
      if (item === 3) throw new Error('item 3 failed later');
      ended.push(item);
    });
    await expect(run).rejects.toThrow('item 2 failed');
    expect(begun).toEqual([0, 1, 2, 3]);
    // the two that did not fail were waited for
    expect(ended.sort()).toEqual([0, 1]);
  });
});

describe('fetching ahead', () => {
  it('gives every item in the order of the list, whichever answer comes first, with at most the number given under way', async () => {
    const items = Array.from({ length: 15 }, (_, i) => i);
    let open = 0; let most = 0;
    const asked: number[] = []; const given: number[] = [];
    for await (const r of fetchedAhead(items, 4, async (item, index) => {
      expect(index).toBe(item);
      asked.push(item);
      open += 1; most = Math.max(most, open);
      await wait(20 - item);
      open -= 1;
      return item * 10;
    })) {
      expect(r.error).toBeNull();
      expect(r.got).toBe(r.item * 10);
      expect(r.index).toBe(r.item);
      given.push(r.item);
      // the work on an item takes its time, and the answers for the next ones come in meanwhile
      await wait(2);
    }
    expect(given).toEqual(items);
    expect(asked).toEqual(items);
    expect(most).toBe(4);
  });

  it('a fetch that failed is given as its error when its turn comes, and the ones after it go on', async () => {
    const got: string[] = [];
    for await (const r of fetchedAhead(['a', 'b', 'c', 'd'], 3, async (item) => { if (item === 'b') throw new Error('b cannot be read'); return item.toUpperCase(); })) {
      got.push(r.got === null ? `${r.item}: ${(r.error as Error).message}` : `${r.item}: ${r.got}`);
    }
    expect(got).toEqual(['a: A', 'b: b cannot be read', 'c: C', 'd: D']);
  });

  it('nothing is fetched further ahead than the number given, so a loop that ends early leaves the rest unasked', async () => {
    const asked: number[] = [];
    for await (const r of fetchedAhead(Array.from({ length: 50 }, (_, i) => i), 4, async (item) => { asked.push(item); return item; })) {
      if (r.item === 2) break;
    }
    // items 0, 1 and 2 were given; at most four fetches were ahead of the one being worked on
    expect(Math.max(...asked)).toBeLessThanOrEqual(2 + 4);
    expect(asked).toEqual(Array.from({ length: asked.length }, (_, i) => i));
  });

  it('one ahead is the plain loop: an item is asked for only when the one before it was given', async () => {
    const order: string[] = [];
    for await (const r of fetchedAhead([1, 2, 3], 1, async (item) => { order.push(`ask ${item}`); return item; })) order.push(`work ${r.item}`);
    expect(order).toEqual(['ask 1', 'work 1', 'ask 2', 'work 2', 'ask 3', 'work 3']);
  });
});
