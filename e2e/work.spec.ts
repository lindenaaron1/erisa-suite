import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, play, settled, test } from './help';

const SENTENCE = 'This is a research tool, not investment advice. The employer who chooses the funds stays responsible as a fiduciary.';
const TWELVE = ['ZALIX', 'ZARUX', 'ZAWQX', 'ZAYUX', 'ZBEEX', 'ZBKCX', 'ZBUWX', 'ZCAGX', 'ZCHGX', 'ZCMCX', 'ZCQKX', 'ZBTGX'];

/** Presses something that downloads a file, and gives its name and first letters. */
async function downloaded(page: Page, press: () => Promise<void>): Promise<{ name: string; start: string; bytes: Buffer }> {
  const [file] = await Promise.all([page.waitForEvent('download'), press()]);
  const bytes = readFileSync(await file.path());
  return { name: file.suggestedFilename(), start: bytes.subarray(0, 5).toString('latin1'), bytes };
}
/** Answers "Discard what you typed?". */
const discard = (page: Page) => page.getByRole('dialog', { name: 'Discard what you typed?' }).getByRole('button', { name: 'Discard' }).click();

test('first start: each result of the Test button, then save', async ({ page }) => {
  await play(page, 'setup', '/plan');
  await expect(page.getByRole('heading', { level: 1, name: 'Welcome to ERISA Suite' })).toBeVisible();
  await expect(page.locator('#sf-navigation')).toHaveCount(0);
  await expect(page.getByText('The program does not lower that responsibility.')).toBeVisible();
  await expect(page.getByText(/data can be late or wrong/)).toBeVisible();
  await expect(page.getByRole('link', { name: /tiingo\.com/ })).toHaveAttribute('href', 'https://www.tiingo.com');
  const key = page.getByLabel('Tiingo API key');
  for (const [typed, answer] of [['made-up-key-that-is-wrong', 'Tiingo does not accept this key.'], ['made-up-key-at-its-limit', 'The key is right, but its limit is used up for now.'], ['made-up-key-while-offline', 'Tiingo could not be reached.'], ['made-up-key-that-works', 'The key works.']] as const) {
    await key.fill(typed);
    await page.getByRole('button', { name: 'Test' }).click();
    await expect(page.getByText(answer)).toBeVisible();
  }
  await page.getByRole('button', { name: 'Save and start' }).click();
  await expect(page.getByText('Tick the box to go on.')).toBeVisible();
  await page.getByLabel('Contact name').fill('Pat Example');
  await page.getByLabel('Contact e-mail').fill('pat@example.com');
  await page.getByText(SENTENCE).click();
  await expect(page.getByRole('checkbox', { name: SENTENCE })).toBeChecked();
  await page.getByRole('button', { name: 'Save and start' }).click();
  await expect(page.locator('#sf-navigation')).toBeVisible();
  await expect(page.getByText('The first load is running.')).toBeVisible();
  await page.locator('#sf-navigation').getByText('Home', { exact: true }).click();
  await expect(page.getByText('Part 1 of 2')).toBeVisible();
  await expect(page.getByText('Part 2 of 2: older history')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Part 2 of 2: older history')).toBeHidden({ timeout: 30_000 });
});

test('first start without a key', async ({ page }) => {
  await play(page, 'setup');
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await expect(page.getByText('Skipped for now.')).toBeVisible();
  await page.getByLabel('Contact name').fill('Pat Example');
  await page.getByLabel('Contact e-mail').fill('pat@example.com');
  await page.getByText(SENTENCE).click();
  await expect(page.getByRole('checkbox', { name: SENTENCE })).toBeChecked();
  await page.getByRole('button', { name: 'Save and start' }).click();
  await expect(page.locator('#sf-navigation')).toBeVisible();
  await page.goto('/settings');
  await expect(page.getByText('Saved key ends in')).toHaveCount(0);
});

test('a plan with 12 funds: add, screen, better funds, compare, report, Excel', async ({ page, expected }) => {
  test.slow();
  expected.refusals.push([404, '/api/plan/funds']);
  await play(page, 'empty', '/plan');
  await page.getByRole('button', { name: 'Add funds' }).first().click();
  const search = page.getByRole('combobox', { name: 'Find funds' });
  await search.fill('ember valley growth');
  await page.getByRole('option', { name: /ZARUX/ }).click();
  await page.getByLabel('Or paste tickers').fill(`${TWELVE.filter((t) => t !== 'ZARUX').join('\n')}, NOFUND`);
  await page.getByRole('button', { name: 'Add 13 funds' }).click();
  await expect(page.getByText('1 fund could not be added.')).toBeVisible();
  await expect(page.getByText('NOFUND: No fund with the ticker NOFUND was found.')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await discard(page);
  const table = page.getByRole('grid', { name: 'Funds of your plan' });
  for (const t of TWELVE) await expect(table.getByText(t, { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByLabel('Name of the plan').fill('Sample Works 401(k) Plan');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: /Sample Works 401\(k\) Plan/ })).toBeVisible();

  await page.getByRole('tab', { name: 'Screen' }).click();
  await page.getByRole('button', { name: 'Screen now' }).click();
  await expect(page.getByText('The screen is done.')).toBeVisible();
  const screen = page.getByRole('grid', { name: 'Screen of your plan' });
  await expect(screen.getByText('Fail', { exact: true }).first()).toBeVisible();
  await expect(screen.getByText(/Not met: Net expense ratio at or below the peer median/).first()).toBeVisible();
  await screen.getByRole('button', { name: 'Details of ZARUX' }).click();
  const why = page.getByRole('dialog');
  await expect(why.getByRole('grid', { name: 'Points behind the Fund Score' })).toBeVisible();
  await expect(why.getByRole('grid', { name: 'Better-scoring funds' })).toBeVisible();
  expect(await why.locator('.sf-table-box').evaluateAll((all) => Math.max(...all.map((t) => t.getBoundingClientRect().right)))).toBeLessThan(await why.evaluate((d) => d.getBoundingClientRect().right));
  await why.getByRole('button', { name: 'Compare with better-scoring funds' }).click();
  await expect(page.getByRole('table', { name: 'Funds side by side' })).toBeVisible();
  await expect(page.getByText('Tests of the screen')).toBeVisible();

  await page.goto('/reports');
  await page.getByLabel('Notes for the report').fill('The committee talked about the growth fund.');
  expect(await downloaded(page, () => page.getByRole('button', { name: 'Download the report' }).click())).toMatchObject({ name: expect.stringMatching(/\.pdf$/), start: '%PDF-' });
  expect((await downloaded(page, () => page.getByRole('button', { name: 'Download Excel' }).click())).start.slice(0, 2)).toBe('PK');
});

test('dates and notes of a fund, and taking one out', async ({ page }) => {
  await play(page, 'full', '/plan');
  const row = page.getByRole('row').filter({ hasText: 'ZALIX' });
  await row.getByRole('button').last().click();
  await page.getByRole('menuitem', { name: 'Dates and note' }).click();
  await page.getByLabel('Left the plan on').fill('12/1/2021');
  await page.getByRole('textbox', { name: 'Note' }).click();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await page.getByLabel('Left the plan on').fill('6/30/2026');
  await page.getByRole('textbox', { name: 'Note' }).fill('Replaced by a cheaper fund.');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(row.getByText('No longer in the plan')).toBeVisible();
  await expect(row.getByText('Jun 30, 2026')).toBeVisible();
  await row.getByRole('button').last().click();
  await page.getByRole('menuitem', { name: 'Remove' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'ZALIX' })).toHaveCount(0);
});

test('funds: filter, sort, save the filters, tests, tick and compare', async ({ page }) => {
  await play(page, 'full', '/funds');
  const table = page.getByRole('grid', { name: /funds/i }).first();
  await table.getByRole('columnheader', { name: /Expense ratio/ }).getByRole('button', { name: /Expense ratio/ }).first().click();
  await expect(page).toHaveURL(/sort=net_expense_ratio&dir=asc/);
  await expect(async () => {
    const costs = (await table.locator('tbody tr').evaluateAll((rows) => rows.map((r) => /(\d+\.\d\d)%/.exec(r.textContent ?? '')?.[1]))).filter(Boolean).map(Number);
    expect(costs.length).toBeGreaterThan(10);
    expect(costs).toEqual([...costs].sort((a, b) => a - b));
  }).toPass();
  await page.getByLabel('Name, company or ticker').fill('ember');
  await page.getByRole('button', { name: 'Show funds' }).click();
  await expect(page).toHaveURL(/text=ember/);
  await expect(table.getByRole('link', { name: /^Ember Valley/ }).first()).toBeVisible();
  await expect(table.getByRole('link', { name: /^Alder Creek/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Save filters' }).click();
  await page.getByRole('dialog').getByRole('textbox').first().fill('Ember funds');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('button', { name: 'Ember funds', exact: true })).toBeVisible();
  await table.getByRole('button', { name: /^Tests of/ }).first().click();
  await expect(page.getByRole('dialog').getByRole('grid')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const ticks = table.locator('tbody .slds-checkbox_faux');
  await ticks.nth(0).click();
  await ticks.nth(1).click();
  await expect(table.locator('tbody input[type=checkbox]:checked')).toHaveCount(2);
  await page.getByRole('button', { name: /Compare/ }).last().click();
  await expect(page.getByRole('table', { name: 'Funds side by side' })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/text=ember/);
  expect((await downloaded(page, () => page.getByRole('button', { name: 'Excel' }).click())).start.slice(0, 2)).toBe('PK');
});

test('a list: make it, add, screen, test as another kind, download, delete', async ({ page }) => {
  await play(page, 'full', '/lists');
  await page.getByRole('button', { name: 'New list' }).click();
  await page.getByLabel('Name').fill('Bond ideas');
  await page.getByLabel('Tickers').fill('zbuwx ZCAGX nofund');
  await page.getByRole('button', { name: 'Make the list' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /Bond ideas/ })).toBeVisible();
  await expect(page.getByText('Not found: NOFUND.', { exact: false })).toBeVisible();
  for (const t of ['ZBUWX', 'ZCAGX']) await expect(page.getByRole('row').filter({ hasText: t })).toBeVisible();
  await page.getByRole('button', { name: 'Add funds' }).click();
  await page.getByRole('dialog').getByRole('combobox').first().fill('ZALIX');
  await page.getByRole('option', { name: /ZALIX/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: /^Add/ }).last().click();
  await expect(page.getByRole('row').filter({ hasText: 'ZALIX' })).toBeVisible();
  await page.getByRole('button', { name: 'Screen now' }).click();
  await expect(page.getByText('The screen is done.')).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: 'ZALIX' });
  await expect(row.getByText('Index fund', { exact: true })).toBeVisible();
  await row.getByRole('button').last().click();
  await page.getByRole('menuitem', { name: 'Test it as another kind' }).click();
  await page.getByRole('dialog').getByRole('combobox', { name: 'Kind of fund' }).click();
  await page.getByRole('option', { name: 'Active fund' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(row.getByText('Active fund', { exact: true })).toBeVisible();
  // The page says "done" only when the new rows are on it: while the list is still on its way, it still screens.
  let hold = true;
  const isList = (url: URL): boolean => /^\/api\/lists\/[^/]+$/.test(url.pathname);
  await page.route(isList, async (r) => { for (let i = 0; hold && r.request().method() === 'GET' && i < 200; i += 1) await new Promise((x) => { setTimeout(x, 50); }); await r.continue(); });
  const asked = page.waitForRequest((r) => r.method() === 'GET' && isList(new URL(r.url())));
  await page.getByRole('button', { name: 'Screen now' }).click();
  await asked;
  await expect(page.getByRole('button', { name: 'Screening...' })).toBeDisabled();
  hold = false;
  await expect(page.getByRole('button', { name: 'Screen now' })).toBeEnabled();
  await page.unroute(isList);
  await row.getByRole('button', { name: 'Tests of ZALIX' }).click();
  await expect(page.getByRole('dialog').getByRole('grid')).toBeVisible();
  await expect(page.getByRole('dialog').getByText(/tracking/i)).toHaveCount(0);
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click();
  expect((await downloaded(page, () => page.getByRole('button', { name: 'Excel' }).click())).name).toMatch(/\.xlsx$/);
  await page.locator('.es-actions').first().getByRole('button').last().click();
  await page.getByRole('menuitem', { name: /Delete/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: /Delete/ }).click();
  await expect(page).toHaveURL(/\/lists$/);
  await expect(page.getByText('Bond ideas', { exact: true })).toHaveCount(0);
});

test('the lists the program makes can be made again', async ({ page }) => {
  await play(page, 'full', '/lists?tab=best');
  await expect(page.getByText(/ \d+ groups with a fund, \d+ without, \d+ changes?\./)).toBeVisible();
  await page.getByRole('button', { name: 'Make it again' }).click();
  await expect(page.getByText('The list is made again.')).toBeVisible();
});

test('one fund: score with its points, returns, alerts and index', async ({ page }) => {
  await play(page, 'full', '/funds/C9100025');
  await page.getByRole('tab', { name: 'Fund Score' }).click();
  await expect(page.getByRole('grid', { name: 'Points behind the Fund Score' }).getByText('Weak spot').first()).toBeVisible();
  await page.getByRole('tab', { name: 'Returns' }).click();
  await expect(page.getByText('What $10,000 became')).toBeVisible();
  await page.getByRole('tab', { name: 'Alerts and index' }).click();
  await page.getByRole('button', { name: 'Change', exact: true }).click();
  await page.getByRole('dialog').getByRole('textbox', { name: /Index$/ }).fill('Example Growth Index');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText(/typed in/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'In your plan' })).toBeVisible();
});

test('one fund: which recordkeepers offer it', async ({ page }) => {
  await play(page, 'full', '/funds/C9100025');
  await page.getByRole('tab', { name: 'Alerts and index' }).click();
  await expect(page.getByText('Nothing written down yet.')).toBeVisible();
  await page.getByRole('button', { name: 'Add', exact: true }).last().click();
  await page.getByRole('dialog').getByRole('combobox', { name: /Recordkeeper/ }).fill('Example Recordkeeping');
  await page.getByRole('dialog').getByRole('textbox', { name: 'Note' }).fill('Asked in March.');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  await page.reload();
  await page.getByRole('tab', { name: 'Alerts and index' }).click();
  await expect(page.getByRole('cell', { name: 'Asked in March.' }).or(page.getByRole('gridcell', { name: 'Asked in March.' }))).toBeVisible();
  await page.getByRole('button', { name: 'Change Example Recordkeeping' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText('Nothing written down yet.')).toBeVisible();
});

test('a fund that is not in the plan can be added from its page', async ({ page }) => {
  await play(page, 'full', '/funds/C9100009');
  await page.getByRole('button', { name: 'Add to my plan' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('link', { name: 'In your plan' })).toBeVisible();
});

test('a manual fund: type it in, see it, change it, delete it', async ({ page }) => {
  await play(page, 'empty', '/manual-funds/new');
  await page.getByRole('button', { name: 'Save the fund' }).click();
  await expect(page.getByText(/Enter|Choose|missing/).first()).toBeVisible();
  await page.getByRole('textbox', { name: /^\W*Name$/ }).fill('Granite Harbor Bond Trust');
  await page.getByLabel('Bonds').fill('95');
  await page.getByLabel('Cash').fill('5');
  await page.getByRole('button', { name: 'Suggest a group' }).click();
  await expect(page.getByText(/: 95% bonds/)).toBeVisible();
  await page.getByLabel('Expense ratio (%)').fill('0.35');
  await page.getByLabel('Calendar years').fill('2024 2.5\n2025 3.1');
  await page.getByRole('button', { name: 'Save the fund' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /Granite Harbor Bond Trust/ })).toBeVisible();
  await expect(page.getByText('0.35%').first()).toBeVisible();
  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByLabel('Expense ratio (%)').fill('0.31');
  await page.getByRole('button', { name: 'Save the fund' }).click();
  await expect(page.getByText('0.31%').first()).toBeVisible();
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page).toHaveURL(/\/manual-funds$/);
  await expect(page.getByText('No manual funds yet')).toBeVisible();
});

test('peer groups: open one, move a fund with a reason, move it back', async ({ page }) => {
  await play(page, 'full', '/peer-groups');
  await page.getByRole('button', { name: 'Real estate securities' }).click();
  // the group of a fund typed in by hand was chosen, not moved
  await expect(page.getByRole('grid', { name: 'Funds you moved' })).toHaveCount(0);
  const row = page.getByRole('row').filter({ hasText: 'Hollow Pine Real Estate Fund' });
  await row.getByRole('button').last().click();
  await page.getByRole('menuitem').first().click();
  const box = page.getByRole('dialog');
  await box.getByRole('combobox').first().click();
  await page.getByRole('option', { name: 'U.S. small company, blend' }).click();
  await box.getByRole('textbox').last().fill('It holds mostly small companies.');
  await box.getByRole('button', { name: /Move/ }).last().click();
  const moved = page.getByRole('grid', { name: 'Funds you moved' });
  await expect(moved.locator('tbody tr')).toHaveCount(1);
  await expect(moved.getByText('U.S. small company, blend')).toBeVisible();
  await moved.getByRole('button').last().click();
  await page.getByRole('menuitem', { name: 'Move it back' }).click();
  await expect(moved).toHaveCount(0);
});

test('watchlist: a decision needs a reason and is kept', async ({ page }) => {
  await play(page, 'full', '/watchlist');
  await page.getByRole('button', { name: 'Decide about ZAWQX' }).click();
  const box = page.getByRole('dialog');
  await box.getByText('Keep the fund').click();
  await box.getByRole('button', { name: 'Save the decision' }).click();
  await expect(box).toBeVisible();
  await box.getByLabel('Reason').fill('The cost goes down in January.');
  await box.getByRole('button', { name: 'Save the decision' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'ZAWQX' })).toHaveCount(0);
  await page.getByText('All', { exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: 'ZAWQX' })).toBeVisible();
});

test('watchlist: replacing a fund needs the new fund and changes the plan', async ({ page }) => {
  await play(page, 'full', '/watchlist');
  await page.getByRole('button', { name: 'Decide about ZAWQX' }).click();
  const box = page.getByRole('dialog');
  await box.getByText('Replace the fund').click();
  await expect(box.getByText('this fund leaves it today, and the new fund joins today')).toBeVisible();
  await box.getByLabel('Reason').fill('It costs too much for what it does.');
  await box.getByRole('button', { name: 'Save the decision' }).click();
  await expect(box.getByText('Choose the fund that takes its place.')).toBeVisible();
  await box.getByRole('button', { name: 'Search now' }).click();
  await expect(box.getByRole('button', { name: /^Choose / }).first().or(box.getByText('No fund of the group passes every test.'))).toBeVisible();
  const ticker = 'ZASWX';
  await box.getByRole('combobox', { name: 'Replaced by' }).fill(ticker);
  await page.getByRole('option', { name: new RegExp(ticker) }).click();
  await box.getByRole('button', { name: 'Save the decision' }).click();
  await expect(box).toHaveCount(0);
  await page.goto('/plan');
  const plan = page.getByRole('grid', { name: 'Funds of your plan' }).getByRole('row');
  await expect(plan.filter({ hasText: ticker }).getByText('In the plan', { exact: true })).toBeVisible();
  await expect(plan.filter({ hasText: 'ZAWQX' }).getByText('No longer in the plan')).toBeVisible();
  await plan.filter({ hasText: 'ZAWQX' }).getByRole('link').first().click();
  await expect(page.getByRole('button', { name: 'Add to my plan' })).toBeVisible();
});

test('alerts: closing one lowers the number on the bell', async ({ page }) => {
  await play(page, 'full', '/alerts');
  await expect(page.locator('.sf-header-count')).toHaveText('4');
  await page.getByRole('button', { name: 'New filing by Ember Valley Funds (form 497), likely about a merger' }).click();
  await page.getByRole('dialog').getByLabel('Note').fill('A second manager joined.');
  await page.getByRole('dialog').getByRole('button', { name: 'Close the alert' }).click();
  await expect(page.locator('.sf-header-count')).toHaveText('3');
  await page.getByText('Closed', { exact: true }).click();
  await expect(page.getByText('A second manager joined.')).toBeVisible();
});

test('settings: plan, contact, key, a limit and back, backup and restore', async ({ page, expected }) => {
  expected.refusals.push([400, '/api/restore']);
  await play(page, 'full', '/settings');
  await page.getByText(/^Business/).first().click();
  await expect(page.getByRole('radio', { name: /Business/ })).toBeChecked();
  await page.getByLabel('Contact name').fill('Robin Sample');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved.').first()).toBeVisible();
  await page.getByLabel('Tiingo API key').fill('another-made-up-key-9z8y');
  await page.getByRole('button', { name: 'Save the new key' }).click();
  await expect(page.getByText('9z8y', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Contact name')).toHaveValue('Robin Sample');

  await page.getByRole('tab', { name: 'Screen and score' }).click();
  await page.getByRole('button', { name: 'Change Highest tracking error' }).click();
  await page.getByRole('dialog').getByLabel('Value').fill('6');
  await page.getByRole('dialog').getByRole('button', { name: 'Save' }).click();
  const row = page.getByRole('row').filter({ hasText: 'How much the fund\'s returns may swing' });
  await expect(row.getByText('6%')).toBeVisible();
  await row.getByRole('button', { name: /Change/ }).click();
  await page.getByRole('button', { name: 'Use the standard' }).click();
  await expect(row.getByText('Changed')).toHaveCount(0);

  await page.getByRole('tab', { name: 'Back up' }).click();
  const copy = await downloaded(page, () => page.getByRole('button', { name: 'Download a backup' }).click());
  expect(copy.start.slice(0, 2)).toBe('PK');
  await page.getByLabel('Backup file').setInputFiles({ name: 'holiday.zip', mimeType: 'application/zip', buffer: Buffer.from('not a backup') });
  await page.getByRole('dialog').getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByText('This file is not a backup of ERISA Suite.')).toBeVisible();
  await page.getByLabel('Backup file').setInputFiles({ name: 'backup.zip', mimeType: 'application/zip', buffer: copy.bytes });
  await page.getByRole('dialog').getByRole('button', { name: 'Restore' }).click();
  await expect(page.getByText('The backup is restored.')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('heading', { level: 1, name: 'Example Company 401(k) Plan' })).toBeVisible();
});

test('with the keyboard: search, open a fund, tabs, a window and back', async ({ page }) => {
  await play(page, 'full');
  const search = page.getByPlaceholder('Search funds by name or ticker');
  await search.focus();
  await page.keyboard.type('granite harbor growth');
  await expect(page.getByRole('option', { name: /ZASWX/ })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: /Granite Harbor Growth Fund/ })).toBeVisible();
  await page.getByRole('tab', { name: 'Overview' }).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('tab', { name: 'Fund Score' })).toHaveAttribute('aria-selected', 'true');
  const add = page.getByRole('button', { name: 'Add to my plan' });
  await add.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
  for (let i = 0; i < 12; i += 1) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.closest('[role=dialog]') !== null)).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(add).toBeFocused();
});

test('with the keyboard: the strip and the first start', async ({ page }) => {
  await play(page, 'full');
  await page.locator('#sf-navigation').getByText('Watchlist').focus().catch(() => undefined);
  await page.keyboard.press('Tab');
  for (let i = 0; i < 40 && !(await page.evaluate(() => /Alerts/.test(document.activeElement?.textContent ?? '') && document.activeElement?.closest('#sf-navigation') !== null)); i += 1) await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Alerts' })).toBeVisible();

  await play(page, 'setup');
  await page.getByRole('button', { name: 'Skip for now' }).focus();
  await page.keyboard.press('Enter');
  await page.getByLabel('Contact name').focus();
  await page.keyboard.type('Pat Example');
  await page.keyboard.press('Tab');
  await page.keyboard.type('pat@example.com');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Space');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(page.locator('#sf-navigation')).toBeVisible();
  await settled(page);
});
