import { expect, test as base, type Page } from '@playwright/test';

export type Scenario = 'setup' | 'load' | 'filling' | 'failed' | 'limit' | 'empty' | 'full' | 'prices';

/** Starts a scenario of the server for this browser and opens a page of it. */
export async function play(page: Page, scenario: Scenario, open = '/'): Promise<void> {
  // the page that is open is left first: what it still asks would meet a server whose scene is changing
  await page.goto('about:blank');
  await page.goto(`/__play?scenario=${scenario}&open=${encodeURIComponent(open)}`);
  await settled(page);
}

/** Waits until nothing on the page is still being fetched. */
export async function settled(page: Page): Promise<void> {
  await expect(page.locator('h1').first()).toBeVisible();
  await expect(page.locator('.slds-spinner')).toHaveCount(0);
}

/** How many pixels the page is wider than the window. */
export const tooWide = (page: Page): Promise<number> => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** What a server answers, asked with the cookie of this browser. */
export const ask = async <T>(page: Page, address: string): Promise<T> => (await page.request.get(address)).json() as Promise<T>;

/** What may go wrong in a test: refusals that must happen, by status and address, and faults the test makes itself. */
export interface Expected { refusals: Array<readonly [number, string]>; faults: RegExp[] }

/** Every test fails when the page writes an error to the console, throws, gets an answer it did not expect, or when a refusal it expects does not come. */
export const test = base.extend<{ expected: Expected; watch: void }>({
  // eslint-disable-next-line no-empty-pattern
  expected: async ({}, use) => { await use({ refusals: [], faults: [] }); },
  watch: [async ({ page, expected }, use) => {
    const problems: Array<{ status: number; path: string; text: string }> = [];
    const pathOf = (url: string): string => { try { return new URL(url).pathname; } catch { return ''; } };
    page.on('pageerror', (e) => problems.push({ status: 0, path: '', text: `Error: ${e.message}` }));
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push({ status: Number(/status of (\d+)/.exec(m.text())?.[1] ?? 0), path: pathOf(m.location().url), text: `Console: ${m.text()} ${m.location().url}` }); });
    page.on('response', (r) => { if (r.status() >= 400) problems.push({ status: r.status(), path: pathOf(r.url()), text: `Answer ${r.status()}: ${r.url()}` }); });
    await use();
    const known = (p: (typeof problems)[number]): boolean => expected.refusals.some(([status, path]) => p.status === status && p.path === path) || expected.faults.some((x) => x.test(p.text));
    expect(problems.filter((p) => !known(p)).map((p) => p.text)).toEqual([]);
    for (const [status, path] of expected.refusals) expect(problems.some((p) => p.status === status && p.path === path), `${path} answers ${status}`).toBe(true);
  }, { auto: true }],
});
export { expect };
