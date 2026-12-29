import { ask, expect, play, settled, test, tooWide } from './help';

/** Address, and the heading that must stand on the page. */
const PAGES: ReadonlyArray<readonly [string, string | RegExp]> = [
  ['/', 'Example Company 401(k) Plan'], ['/plan', /Example Company 401\(k\) Plan/], ['/plan?tab=screen', /Example Company 401\(k\) Plan/], ['/funds', 'All funds'], ['/funds/C9100001', /Alder Creek Large 500 Index Fund/], ['/funds/MC000001', /Copper Lantern Stable Value Account/],
  ['/compare', 'Compare'], ['/compare?classes=C9100001,C9100009,C9100011', 'Compare'], ['/lists', 'Lists'], ['/lists?tab=best', 'Lists'], ['/lists?tab=popular', 'Lists'], ['/lists/3', /Funds to look at/],
  ['/peer-groups', 'Peer groups'], ['/peer-groups?group=US_LARGE_BLEND', 'Peer groups'], ['/manual-funds', 'Manual funds'], ['/manual-funds/new', 'Type in a fund'], ['/manual-funds/1', /Copper Lantern Stable Value Account/],
  ['/watchlist', 'Watchlist'], ['/alerts', 'Alerts'], ['/reports', 'Reports'], ['/jobs', 'Jobs and data'], ['/settings', 'Settings'], ['/settings?tab=rules', 'Settings'], ['/settings?tab=backup', 'Settings'], ['/settings?tab=about', 'Settings'],
];

for (const [address, heading] of PAGES) {
  test(`${address} opens and fits every width`, async ({ page }) => {
    await play(page, 'full', address);
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    for (const width of [390, 1024, 1280, 1920]) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForTimeout(150);
      expect(await tooWide(page), `the page at ${width}`).toBeLessThanOrEqual(0);
      const inside = await page.locator('#sf-main').evaluate((m) => m.scrollWidth - m.clientWidth);
      expect(inside, `the content at ${width}`).toBeLessThanOrEqual(0);
      // in a narrow window a table scrolls in its own box
      if (width === 390) continue;
      const tables = await page.locator('.sf-table-box').evaluateAll((all) => all.map((t) => t.scrollWidth - t.clientWidth));
      expect(Math.max(0, ...tables), `the tables at ${width}`).toBeLessThanOrEqual(0);
    }
  });
}

/** The letters differ from system to system, and some are much wider than those of Windows. */
test('in a narrow window every page also fits with wide letters', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 800 });
  await play(page, 'full');
  for (const [address, heading] of PAGES) {
    await page.goto(address);
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    await settled(page);
    // a constructed sheet: the program's own pages allow no style written into them
    await page.evaluate(() => { const wide = new CSSStyleSheet(); wide.replaceSync('* { font-family: Verdana, "DejaVu Sans", sans-serif !important; }'); document.adoptedStyleSheets = [...document.adoptedStyleSheets, wide]; });
    await page.waitForTimeout(150);
    expect(await tooWide(page), `the page ${address}`).toBeLessThanOrEqual(0);
    expect(await page.locator('#sf-main').evaluate((m) => m.scrollWidth - m.clientWidth), `the content of ${address}`).toBeLessThanOrEqual(0);
  }
});

test('every entry of the strip opens its page', async ({ page }) => {
  await play(page, 'full');
  const strip = page.locator('#sf-navigation');
  for (const [entry, heading] of [['My Plan', /Example Company/], ['Funds', 'All funds'], ['Compare', 'Compare'], ['Lists', 'Lists'], ['Peer groups', 'Peer groups'], ['Manual funds', 'Manual funds'], ['Watchlist', 'Watchlist'], ['Alerts', 'Alerts'], ['Reports', 'Reports'], ['Jobs', 'Jobs and data'], ['Settings', 'Settings'], ['Home', /Example Company/]] as const) {
    await strip.getByText(entry, { exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible();
    await settled(page);
  }
});

test('Home says who is responsible and explains its words', async ({ page }) => {
  await play(page, 'full');
  await expect(page.getByText('Screen and monitor your own plan\'s funds.')).toBeVisible();
  await expect(page.getByText('This is a research tool, not investment advice. The employer who chooses the funds stays responsible as a fiduciary.')).toBeVisible();
  const words = page.getByLabel('What the words mean');
  for (const term of ['Fund Score', 'Peer group', 'Expense ratio', 'Percentile']) await expect(words.getByText(term, { exact: true })).toBeVisible();
});

test('an unknown address and an unknown fund say so', async ({ page, expected }) => {
  expected.refusals.push([404, '/api/funds/C0'], [404, '/api/lists/9999']);
  await play(page, 'full', '/nowhere');
  await expect(page.getByText(/does not exist|not found/i).first()).toBeVisible();
  await page.goto('/funds/C0');
  await expect(page.getByText('This fund is not in the program')).toBeVisible();
  await page.goto('/lists/9999');
  await expect(page.getByText('This list does not exist')).toBeVisible();
});

test('empty pages say what to do', async ({ page }) => {
  await play(page, 'empty');
  await expect(page.getByText('Add the funds of your plan')).toBeVisible();
  for (const [address, words] of [['/plan', 'Your plan has no funds yet'], ['/plan?tab=screen', 'No funds to screen yet'], ['/manual-funds', 'No manual funds yet'], ['/watchlist', 'No fund waits for a decision'], ['/alerts', 'No open alerts'], ['/reports', /Add the funds/]] as const) {
    await page.goto(address);
    await expect(page.getByText(words).first()).toBeVisible();
  }
});

test('the two lists of the program are there before a person makes one', async ({ page }) => {
  await play(page, 'empty', '/lists');
  await expect(page.getByRole('grid', { name: 'Lists' }).getByRole('row')).toHaveCount(3);
  await page.getByRole('link', { name: /Best Funds/ }).click();
  await expect(page.getByText('The program makes this list again after every new Fund Score.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add funds' })).toHaveCount(0);
});

test('figures stand on the page as the server means them', async ({ page }) => {
  await play(page, 'full', '/lists?tab=popular');
  const { indexes } = await ask<{ indexes: Array<{ pick: { ticker: string | null; tracking_diff: number | null; net_expense_ratio: number | null } | null }> }>(page, '/api/popular-index');
  const pick = indexes.map((x) => x.pick).find((p) => p?.ticker && p.tracking_diff !== null)!;
  const row = page.getByRole('row').filter({ hasText: pick.ticker! });
  const n = pick.tracking_diff!;
  await expect(row.getByText(`${n > 0 ? '+' : n < 0 ? '-' : ''}${Math.abs(n).toFixed(2)}%`, { exact: true })).toBeVisible();
  await expect(row.getByText(`${(pick.net_expense_ratio! * 100).toFixed(2)}%`, { exact: true }).first()).toBeVisible();
  await page.goto('/peer-groups');
  await settled(page);
  for (const code of ['US_LARGE_BLEND', 'fixed_income', 'equity']) await expect(page.getByText(code, { exact: true })).toHaveCount(0);
  await expect(page.getByText(/^Data through|^Scores through/)).toHaveCount(0);
  await page.goto('/plan?tab=screen');
  await expect(page.getByText(/^Your plan's funds on [A-Z][a-z]+ \d{1,2}, \d{4}, with data up to [A-Z][a-z]+ \d{1,2}, \d{4}\. /)).toBeVisible();
});

test('the first load: steps, progress, and words instead of empty pages', async ({ page }) => {
  await play(page, 'load');
  await expect(page.getByText('Part 1 of 2')).toBeVisible();
  await expect(page.getByRole('progressbar', { name: 'Part 1 of the first load' })).toBeVisible();
  await expect(page.getByText(/time gone/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'What already works' })).toBeVisible();
  await page.goto('/funds?text=ZALIX');
  await expect(page.getByRole('grid', { name: 'Funds' }).getByRole('link', { name: 'Alder Creek Large 500 Index Fund' })).toBeVisible();
  await expect(page.getByText('This data is still coming').or(page.getByText(/first load/i)).first()).toBeVisible();
  for (const address of ['/peer-groups', '/lists?tab=best', '/lists?tab=popular']) {
    await page.goto(address);
    await expect(page.getByText('This data is still coming')).toBeVisible();
  }
  await page.goto('/plan?add=1');
  await page.getByLabel('Or paste tickers').fill('ZALIX');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Alder Creek Large 500 Index Fund' })).toBeVisible();
  await page.goto('/jobs');
  await page.getByRole('button', { name: 'Pause' }).click();
  await expect(page.getByText('The load is paused. What is loaded so far is kept.')).toBeVisible();
  await page.getByRole('button', { name: 'Go on' }).click();
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
});

test('a load that stopped says why and goes on', async ({ page }) => {
  await play(page, 'failed');
  await expect(page.getByText('The SEC did not answer three times in a row. Check your internet connection.').first()).toBeVisible();
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('button', { name: 'Pause' })).toBeVisible();
});

test('a load that goes on by itself says when, and can be told to wait', async ({ page }) => {
  test.skip(test.info().project.name === 'real', 'Only the made-up server has this state; test/first-load.test.ts tests the real one.');
  await play(page, 'failed');
  await expect(page.getByText(/The program tries again by itself at 2:50 PM\./).first()).toBeVisible();
  await page.getByRole('button', { name: 'Pause' }).click();
  await expect(page.getByText('The load is paused. What is loaded so far is kept.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);
});

test('Home and Alerts say when the prices of the funds were not checked', async ({ page }) => {
  test.skip(test.info().project.name === 'real', 'Only the made-up server has this state; the words are tested in test/price-note-database.test.ts.');
  await play(page, 'prices');
  const note = page.getByText('Tiingo does not accept the key. Check it in Settings. Alerts about prices are missing until then.');
  await expect(note).toBeVisible();
  await page.goto('/alerts');
  await expect(note).toBeVisible();
  await play(page, 'full', '/alerts');
  await expect(page.getByRole('heading', { level: 1, name: 'Alerts' })).toBeVisible();
  await expect(note).toHaveCount(0);
});

test('at a limit of Tiingo the program says that it goes on by itself', async ({ page }) => {
  await play(page, 'limit', '/jobs');
  await expect(page.getByText("The Tiingo plan's limit for this hour is reached. 17 funds are left; the program goes on by itself at about 2:50 PM.")).toBeVisible();
  await page.goto('/funds');
  await expect(page.getByRole('link', { name: 'Alder Creek High Yield Index Fund' }).first()).toBeVisible();
});

test('a server that does not answer gives words and a way back', async ({ page, expected }) => {
  expected.faults.push(/ERR_FAILED/);
  await play(page, 'full');
  await page.route('**/api/alerts?status=open*', (r) => r.abort());
  await page.goto('/alerts');
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  await page.unroute('**/api/alerts?status=open*');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('button', { name: 'New filing by Ember Valley Funds (form 497), likely about a merger' })).toBeVisible();
});
