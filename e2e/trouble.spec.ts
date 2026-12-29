import type { Page } from '@playwright/test';
import { ask, expect, play, settled, test } from './help';

/** Changes one answer on its way to the page. */
async function changed(page: Page, address: string, change: (answer: never) => unknown): Promise<void> {
  await page.route(address, async (r) => { const real = await r.fetch(); await r.fulfill({ response: real, json: change(await real.json() as never) }); });
}
const question = (page: Page) => page.getByRole('dialog', { name: 'Discard what you typed?' });

test('a slow answer shows that the page waits, and no fault', async ({ page }) => {
  await play(page, 'full');
  await page.route('**/api/universe?*', async (r) => { await new Promise((x) => { setTimeout(x, 2_500); }); await r.continue(); });
  await page.goto('/funds');
  await expect(page.locator('.slds-spinner')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(0);
  // the answer is held for 2.5 s, and a busy computer adds to that
  await expect(page.getByRole('grid', { name: 'Funds' })).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.slds-spinner')).toHaveCount(0);
});

test('a double click saves once', async ({ page }) => {
  await play(page, 'full', '/lists?new=1');
  let asked = 0;
  await page.route('**/api/lists', async (r) => { if (r.request().method() === 'POST') { asked += 1; await new Promise((x) => { setTimeout(x, 400); }); } await r.continue(); });
  await page.getByLabel('Name').fill('Asked twice');
  await page.getByRole('button', { name: 'Make the list' }).dblclick();
  await expect(page.getByRole('heading', { level: 1, name: /Asked twice/ })).toBeVisible();
  expect(asked).toBe(1);
  expect((await ask<Array<{ name: string }>>(page, '/api/lists')).filter((l) => l.name === 'Asked twice')).toHaveLength(1);
});

test('a fund without a name, a score or figures still has its row and its page', async ({ page }) => {
  await play(page, 'full');
  await changed(page, '**/api/universe?*', (a: { rows: Array<Record<string, unknown>> }) => ({ ...a, rows: a.rows.map((r, i) => (i ? r : { ...r, name: null, class_name: null, score: null, scored: false, net_expense_ratio: null, latest_net_assets: null, years: null, group_name: null, ips_tests: null, ips_passed: null })) }));
  await page.goto('/funds');
  await expect(page.getByRole('grid', { name: 'Funds' }).locator('tbody').getByRole('link').first()).toHaveText(/\S/);
  await changed(page, '**/api/funds/C9100025', (a: Record<string, unknown>) => ({ ...a, fund_name: null, class_name: null, is_index: null, fee_12b1: null, net_assets: null, net_assets_date: null, net_expense_ratio: null, score: null, rollups: null, peer: null, profile: null, managers: [], returns: [], classes: [] }));
  await page.goto('/funds/C9100025');
  await settled(page);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/\S/);
  await expect(page.getByText('Not known').first()).toBeVisible();
  await expect(page.getByText('Active fund', { exact: true })).toHaveCount(0);
  for (const tab of ['Fund Score', 'Returns', 'Alerts and index']) { await page.getByRole('tab', { name: tab }).click(); await expect(page.getByText('Something went wrong')).toHaveCount(0); }
});

test('a fault on one page leaves the rest of the program there', async ({ page, expected }) => {
  expected.faults.push(/TypeError|not iterable|error boundary|error occurred|undefined|null/i);
  await play(page, 'full');
  await changed(page, '**/api/alerts?status=open&limit=300', () => ({ broken: true }));
  await page.locator('#sf-navigation').getByText('Alerts', { exact: true }).click();
  await expect(page.getByText('Something went wrong on this page')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Go to Home' })).toBeVisible();
  await page.locator('#sf-navigation').getByText('Reports', { exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Reports' })).toBeVisible();
});

test('a fault notice goes when the data is right again: by the same entry of the strip, and by "Try again"', async ({ page, expected }) => {
  expected.faults.push(/TypeError|not iterable|error boundary|error occurred|undefined|null/i);
  await play(page, 'full');
  let broken = true;
  await page.route('**/api/alerts?status=open&limit=300', async (r) => { const real = await r.fetch(); await r.fulfill(broken ? { response: real, json: { broken: true } } : { response: real }); });
  const entry = page.locator('#sf-navigation').getByText('Alerts', { exact: true });
  const notice = page.getByText('Something went wrong on this page');
  const heading = page.getByRole('heading', { level: 1, name: 'Alerts' });
  await entry.click();
  await expect(notice).toBeVisible();
  broken = false;
  await entry.click();
  await expect(heading).toBeVisible();
  await expect(notice).toHaveCount(0);
  broken = true;
  await page.locator('#sf-navigation').getByText('Reports', { exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Reports' })).toBeVisible();
  await entry.click();
  await expect(notice).toBeVisible();
  broken = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(heading).toBeVisible();
  await expect(notice).toHaveCount(0);
  // the bell asks the same address; a question still on its way is no fault of the test
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('a link to an alert that is closed opens it, and one to an alert that is gone says so', async ({ page }) => {
  await play(page, 'full', '/alerts');
  const closed = (await ask<Array<{ id: number }>>(page, '/api/alerts?status=closed&limit=300'))[0]!;
  await page.goto(`/alerts?open=${closed.id}`);
  const box = page.getByRole('dialog').first();
  await expect(box).toBeVisible();
  await expect(box.getByRole('button', { name: 'Close the alert' })).toHaveCount(0);
  await box.getByRole('button', { name: 'Close', exact: true }).last().click();
  await expect(page).toHaveURL(/\/alerts$/);
  await page.goto('/alerts?open=987654321');
  await expect(page.getByText('This alert is no longer open.')).toBeVisible();
  await expect(page).toHaveURL(/\/alerts$/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a reason with a date in it reads as people write dates, on the fund page and in Compare', async ({ page }) => {
  await play(page, 'full');
  const reason = 'Monthly return missing for 2025-01 (1 of the last 36)';
  const noScore = (f: { score: Record<string, unknown> | null }) => ({ ...f, score: { ...(f.score ?? {}), scored: false, score: null, unscored_reason: reason } });
  await changed(page, '**/api/funds/C9100025', noScore);
  await page.goto('/funds/C9100025');
  await settled(page);
  await page.getByRole('tab', { name: 'Fund Score' }).click();
  await expect(page.getByText(/Monthly return missing for Jan 2025 \(1 of the last 36\)/)).toBeVisible();
  await changed(page, '**/api/compare?*', (a: { funds: Array<{ score: Record<string, unknown> | null }> }) => ({ ...a, funds: a.funds.map((f, i) => (i ? f : noScore(f))) }));
  await page.goto('/compare?classes=C9100025,C9100009');
  await settled(page);
  await expect(page.getByText(/Monthly return missing for Jan 2025/)).toBeVisible();
  await expect(page.getByText('Average Fund Score over 1, 3 and 5 years')).toBeVisible();
});

test('a setting that is a list of peer groups shows and takes their names', async ({ page }) => {
  await play(page, 'full', '/settings?tab=rules');
  await page.getByRole('searchbox', { name: 'Find a setting' }).or(page.getByLabel('Find a setting')).first().fill('alpha not evaluated');
  const row = page.getByRole('grid', { name: 'Other settings' }).getByRole('row').filter({ hasText: 'Alpha not evaluated groups' });
  await expect(row.getByText('Money market funds').first()).toBeVisible();
  await expect(row.getByText('MONEY_MARKET')).toHaveCount(0);
  await row.getByRole('button', { name: /^Change / }).click();
  const box = page.getByRole('dialog').first();
  await box.getByRole('combobox', { name: 'Peer groups' }).fill('large company, value');
  await page.getByRole('option', { name: 'U.S. large company, value' }).click();
  await box.getByLabel('Why you change it').fill('Tried in a test');
  await box.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(row.getByText(/Money market funds, U\.S\. large company, value/).first()).toBeVisible();
  const changes = page.getByRole('grid', { name: 'Changes' });
  await expect(changes.getByText(/Money market funds, U\.S\. large company, value/)).toBeVisible();
  await expect(page.getByText(/MONEY_MARKET|US_LARGE_VALUE/)).toHaveCount(0);
});

test('a narrow window leaves the long column out, so that rows stay low', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await play(page, 'full');
  const table = page.getByRole('grid', { name: 'Funds of your plan' });
  await expect(table).toBeVisible();
  await expect(table.getByRole('columnheader', { name: 'Why' })).toHaveCount(0);
  await expect(page.getByText(/In a wider window you also see: .*Why/).first()).toBeVisible();
  const heights = await table.locator('tbody tr').evaluateAll((rows) => rows.map((r) => r.getBoundingClientRect().height));
  expect(Math.max(...heights)).toBeLessThan(110);
  // the strip is longer than the window: its cut edge is drawn lighter
  expect(await page.locator('#sf-navigation nav').evaluate((n) => getComputedStyle(n).backgroundImage)).toContain('linear-gradient');
});

test('a narrow window shows the result of each test whole', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await play(page, 'full', '/funds');
  await page.getByRole('button', { name: /^Tests of/ }).first().click();
  const box = page.getByRole('dialog').first();
  await expect(box.getByRole('grid')).toBeVisible();
  // how far each result reaches past the right edge of the window's content
  const over = await box.evaluate((d) => {
    const edge = d.querySelector('.slds-modal__content')!.getBoundingClientRect().right;
    return [...d.querySelectorAll('tbody tr .slds-badge')].map((badge) => badge.getBoundingClientRect().right - edge);
  });
  expect(over.length).toBeGreaterThan(2);
  expect(Math.max(...over)).toBeLessThanOrEqual(0);
});

test('the plan page counts by the server\'s day, not by the browser\'s', async ({ page }) => {
  await play(page, 'full');
  // a server whose day is long past: every fund with a first day joins later
  await changed(page, '**/api/plan', (p: Record<string, unknown>) => ({ ...p, today: '2001-01-01' }));
  await page.goto('/plan');
  await settled(page);
  const { funds, today } = await ask<{ today: string; funds: Array<{ from: string | null; to: string | null }> }>(page, '/api/plan');
  const later = (day: string): number => funds.filter((f) => !(f.to !== null && f.to <= day) && f.from !== null && f.from > day).length;
  expect(later('2001-01-01')).toBeGreaterThan(later(today));
  await expect(page.getByText('Starts later', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Starts later', { exact: true })).toHaveCount(later('2001-01-01'));
});

test('typed text is not thrown away without a question', async ({ page }) => {
  await play(page, 'full', '/watchlist');
  await page.getByRole('button', { name: /^Decide about/ }).first().click();
  const box = page.getByRole('dialog').first();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByRole('button', { name: /^Decide about/ }).first().click();
  await box.getByLabel('Reason').fill('The cost goes down in January.');
  await page.keyboard.press('Escape');
  await expect(question(page)).toBeVisible();
  await question(page).getByRole('button', { name: 'Keep typing' }).click();
  await expect(box.getByLabel('Reason')).toHaveValue('The cost goes down in January.');
  await page.keyboard.press('Escape');
  await question(page).getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // the long form: the strip and the back button ask too
  await page.goto('/manual-funds');
  await page.goto('/manual-funds/new');
  await page.getByRole('textbox', { name: /^\W*Name$/ }).fill('Granite Harbor Bond Trust');
  await page.locator('#sf-navigation').getByText('Funds', { exact: true }).click();
  await question(page).getByRole('button', { name: 'Keep typing' }).click();
  await expect(page).toHaveURL(/\/manual-funds\/new$/);
  await expect(page.getByRole('textbox', { name: /^\W*Name$/ })).toHaveValue('Granite Harbor Bond Trust');
  await page.locator('#sf-navigation').getByText('Funds', { exact: true }).click();
  await question(page).getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'All funds' })).toBeVisible();
});

test('every setting of the program can be found and changed', async ({ page }) => {
  await play(page, 'full', '/settings?tab=rules');
  await page.getByRole('searchbox', { name: 'Find a setting' }).or(page.getByLabel('Find a setting')).first().fill('reports.');
  const others = page.getByRole('grid', { name: 'Other settings' });
  await others.getByRole('button', { name: /^Change / }).first().click();
  const box = page.getByRole('dialog').first();
  await box.locator('.slds-checkbox_faux_container, .slds-checkbox_toggle').first().click();
  await box.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(others.getByText('Changed').first()).toBeVisible();
});

test('an alert on Home opens on the Alerts page', async ({ page }) => {
  await play(page, 'full');
  await page.getByRole('link', { name: /ZARUX · New filing by Ember Valley Funds/ }).click();
  await expect(page.getByRole('dialog', { name: 'New filing by Ember Valley Funds (form 497), likely about a merger' })).toBeVisible();
  await expect(page).toHaveURL(/\/alerts\?open=\d+$/);
});

test('filters that are at work are in sight, and "My plan" means the funds in it today', async ({ page }) => {
  // the address holds what the server takes: a share of 1 and dollars
  await play(page, 'full', '/funds?expenseMax=0.005&assetsMin=250000000');
  await expect(page.getByLabel('Expense ratio to (%)')).toBeVisible();
  // a percentage with two decimals, a number of millions without
  await expect(page.getByLabel('Expense ratio to (%)')).toHaveValue('0.50');
  await expect(page.getByLabel('Net assets from ($ million)')).toHaveValue('250');
  await page.getByRole('button', { name: 'Clear', exact: true }).click();
  await expect(page.getByLabel('Expense ratio to (%)')).toHaveCount(0);
  await page.getByRole('button', { name: 'More filters' }).click();
  await page.getByRole('combobox', { name: 'Look in' }).click();
  await page.getByRole('option', { name: 'My plan' }).click();
  await page.getByRole('button', { name: 'Show funds' }).click();
  await expect(page).toHaveURL(/inPlan=true/);
  await expect(page.getByText('Shown: in your plan.')).toBeVisible();
  // today is the server's day: it decides who is in the plan
  const { funds, today: day } = await ask<{ today: string; funds: Array<{ ticker: string; to: string | null }> }>(page, '/api/plan');
  expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  const inside = funds.filter((f) => !f.to || f.to > day);
  expect(inside.length).toBeLessThan(funds.length);
  await expect(page.getByRole('grid', { name: 'Funds' }).locator('tbody tr')).toHaveCount(inside.length);
});
