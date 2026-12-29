import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { play, settled, test, type Scenario } from './help';

// Pictures of every page, for people to look at. They are only taken when SHOTS names a folder.
const FOLDER = process.env.SHOTS ?? '';
const WIDTHS = (process.env.WIDTHS ?? '390,1024,1440').split(',').map(Number);
type Before = (page: Page) => Promise<void>;
const press = (name: string | RegExp, role: 'button' | 'tab' | 'link' = 'button'): Before => async (page) => { await page.getByRole(role, { name }).first().click(); };
const testKey = (key: string): Before => async (page) => { await page.getByLabel('Tiingo API key').fill(key); await page.getByRole('button', { name: 'Test' }).click(); };
const PAGES: Array<[string, Scenario, string, Before?]> = [
  ['home', 'full', '/'], ['home-empty', 'empty', '/'], ['home-loading', 'load', '/'], ['home-filling', 'filling', '/'], ['home-failed', 'failed', '/'], ['home-limit', 'limit', '/'], ['setup', 'setup', '/'],
  ['plan', 'full', '/plan'], ['plan-screen', 'full', '/plan?tab=screen'], ['plan-add', 'full', '/plan?add=1'], ['plan-empty', 'empty', '/plan'], ['plan-screen-empty', 'empty', '/plan?tab=screen'],
  ['funds', 'full', '/funds'], ['funds-loading', 'load', '/funds'], ['fund-index', 'full', '/funds/C9100001'], ['fund-active', 'full', '/funds/C9100025'], ['fund-young', 'full', '/funds/C9100030'], ['fund-manual', 'full', '/funds/MC000001'],
  ['compare', 'full', '/compare?classes=C9100001,C9100009,C9100011'], ['compare-empty', 'full', '/compare'],
  ['lists', 'full', '/lists'], ['lists-best', 'full', '/lists?tab=best'], ['lists-popular', 'full', '/lists?tab=popular'], ['lists-empty', 'empty', '/lists'], ['lists-new', 'full', '/lists?new=1'], ['list', 'full', '/lists/3'],
  ['groups', 'full', '/peer-groups'], ['group', 'full', '/peer-groups?group=US_LARGE_BLEND'], ['groups-loading', 'load', '/peer-groups'],
  ['manual', 'full', '/manual-funds'], ['manual-empty', 'empty', '/manual-funds'], ['manual-new', 'full', '/manual-funds/new'], ['manual-one', 'full', '/manual-funds/1'],
  ['watchlist', 'full', '/watchlist'], ['watchlist-empty', 'empty', '/watchlist'], ['alerts', 'full', '/alerts'], ['alerts-empty', 'empty', '/alerts'], ['reports', 'full', '/reports'], ['reports-empty', 'empty', '/reports'],
  ['jobs', 'full', '/jobs'], ['jobs-loading', 'load', '/jobs'], ['jobs-failed', 'failed', '/jobs'], ['settings', 'full', '/settings'], ['settings-rules', 'full', '/settings?tab=rules'], ['settings-backup', 'full', '/settings?tab=backup'], ['settings-about', 'full', '/settings?tab=about'], ['not-found', 'full', '/nowhere'],
  ['setup-works', 'setup', '/', testKey('made-up-key-that-works')], ['setup-bad', 'setup', '/', testKey('made-up-key-that-is-wrong')], ['setup-limit', 'setup', '/', testKey('made-up-key-at-its-limit')], ['setup-offline', 'setup', '/', testKey('made-up-key-while-offline')], ['setup-missing', 'setup', '/', press('Save and start')], ['setup-skip', 'setup', '/', press('Skip for now')],
  ['fund-score', 'full', '/funds/C9100025', press('Fund Score', 'tab')], ['fund-returns', 'full', '/funds/C9100025', press('Returns', 'tab')], ['fund-watch', 'full', '/funds/C9100025', press('Alerts and index', 'tab')], ['fund-index-watch', 'full', '/funds/C9100001', press('Alerts and index', 'tab')], ['fund-young-score', 'full', '/funds/C9100030', press('Fund Score', 'tab')],
  ['plan-why', 'full', '/plan?tab=screen', press(/^Details of/)], ['plan-edit', 'full', '/plan', press('Edit')], ['funds-more', 'full', '/funds', press('More filters')], ['funds-tests', 'full', '/funds', press(/^Tests of/)], ['funds-none', 'full', '/funds?text=nothing+like+this'],
  ['watch-decide', 'full', '/watchlist', press(/^Decide about/)], ['watch-replace', 'full', '/watchlist', async (p) => { await p.getByRole('button', { name: /^Decide about/ }).first().click(); await p.getByText('Replace the fund').click(); await p.getByRole('button', { name: /^Choose / }).first().click(); }], ['alert-open', 'full', '/alerts', press(/^New filing by Ember Valley Funds/)], ['alerts-closed', 'full', '/alerts', async (p) => { await p.getByText('Closed', { exact: true }).click(); }], ['setting-change', 'full', '/settings?tab=rules', press('Change Highest Fund Score')],
  ['search', 'full', '/', async (p) => { await p.getByPlaceholder('Search funds by name or ticker').fill('ember'); await p.waitForTimeout(700); }], ['toast', 'full', '/reports', press('Download the report')],
];

test.skip(FOLDER === '', 'Set SHOTS to a folder to take the pictures.');
for (const [name, scenario, open, before] of PAGES.filter(([n]) => !process.env.ONLY || process.env.ONLY.split(',').includes(n))) {
  for (const width of WIDTHS) {
    test(`${name} ${width}`, async ({ page }) => {
      mkdirSync(FOLDER, { recursive: true });
      await page.setViewportSize({ width, height: 900 });
      await play(page, scenario, open);
      await settled(page);
      if (before) await before(page);
      await page.waitForTimeout(500);
      // The page scrolls inside its frame, so the window has to be as high as everything in it.
      // A window of the program is looked at as a person sees it: 900 high, with its own scrolling.
      if (!(await page.getByRole('dialog').count())) {
        const height = await page.evaluate(() => { const m = document.querySelector('.sf-frame-main'); return m ? m.getBoundingClientRect().top + m.scrollHeight : document.documentElement.scrollHeight; });
        await page.setViewportSize({ width, height: Math.min(4000, Math.max(900, Math.ceil(height))) });
        await page.waitForTimeout(150);
      }
      await page.screenshot({ path: path.join(FOLDER, `${name}-${width}.png`) });
    });
  }
}
