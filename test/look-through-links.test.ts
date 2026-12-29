import { describe, expect, it } from 'vitest';
import { directFromProfile, leiLinkAgrees, optionReadingOf } from '../src/ingest/look-through.js';

// Every fund, family and trust name here is made up.
describe('a link from a holding to the fund it is, found by the issuer\'s LEI', () => {
  const stock = { equityPct: 99, bondPct: 0 };
  const bond = { equityPct: 0, bondPct: 98 };

  it('is not used where only the family name agrees: a trust\'s LEI filed as one series\' own', () => {
    expect(leiLinkAgrees('Northfield WMC Value Fund', 'Northfield Harbor U.S. Infrastructure Bd Cl A | NORTHFIELD FDS', stock)).toBe(false);
    expect(leiLinkAgrees('Northfield WMC Value Fund', 'Northfield Harbor High Yield Corporate Bd Cl A | NORTHFIELD FDS', stock)).toBe(false);
    expect(leiLinkAgrees('Eastgate Top 100 ETF', 'Eastgate Core US Aggregate Bond ETF | EASTGATE TR', stock)).toBe(false);
    expect(leiLinkAgrees('Eastgate Top 100 ETF', 'Eastgate Broad 2000 ETF | EASTGATE TR', stock)).toBe(false);
    expect(leiLinkAgrees('Millbrook Small Cap Fund', 'Millbrook High Income Investor | MILLBROOK PARTNERS FDS INC', stock)).toBe(false);
    expect(leiLinkAgrees('LAKEVIEW LONG-TERM INVESTMENT-GRADE FUND', 'Lakeview High-Yield Corporate Adm | LAKEVIEW FIXED INCOME SECS FD', bond)).toBe(false);
    expect(leiLinkAgrees('THE STONEBRIDGE SMALL COMPANY FUND', 'Stonebridge Total Return Bond I | STONEBRIDGE MUT FDS INC', stock)).toBe(false);
  });

  it('is used where the holding names the same fund in its filer\'s own words: capitals, short forms, marks, the share class', () => {
    expect(leiLinkAgrees('Oakhurst SAI Merger Arbitrage Fund', 'OAKHURST SAI MERGER ARBITRAGE FUND | Oakhurst Greenwood Street Trust', null)).toBe(true);
    expect(leiLinkAgrees('LAKEVIEW TOTAL INTERNATIONAL STOCK INDEX FUND', 'LAKE-TO INT-INV | Lakeview Total International Stock Index', stock)).toBe(true);
    expect(leiLinkAgrees('RIVERTON HIGH YIELD FUND', 'Riverton High Yield Fund, Class S | RIVERTON MUTUAL FUNDS', bond)).toBe(true);
    expect(leiLinkAgrees('Harbor Street(R) Technology Select Sector(R) ETF', 'HARBOR STREET TECHNOLOGY SELECT SECTOR ETF MUTUAL F | THE SELECT SECTOR TRUST', stock)).toBe(true);
    expect(leiLinkAgrees('Northfield Glbl Bd Fund', 'Northfield Global Bond | NORTHFIELD FDS', bond)).toBe(true);
  });

  it('a name with no family in front is judged by its own words, and half of them are enough', () => {
    expect(leiLinkAgrees('High Yield Fund', 'High Yield Fund | High Yield Fund', bond)).toBe(true);
    // two words of four beyond the family name
    expect(leiLinkAgrees('Acme Global Growth Opportunities Select Fund', 'Acme Global Growth | Acme Funds Trust', stock)).toBe(true);
    // one word of four
    expect(leiLinkAgrees('Acme Global Growth Opportunities Select Fund', 'Acme Global Income | Acme Funds Trust', null)).toBe(false);
  });

  it('a name that is its family\'s name and nothing more agrees only with a holding that carries that name', () => {
    expect(leiLinkAgrees('Acme Fund', 'Acme Fund Class I | Acme Trust', null)).toBe(true);
    expect(leiLinkAgrees('Acme Fund', 'Another Fund Class I | Another Trust', null)).toBe(false);
  });

  it('is not used where the names agree but the holding\'s title names another kind of fund than the held fund holds', () => {
    expect(leiLinkAgrees('Acme Global Fund', 'Acme Global Bond Fund | Acme Funds Trust', stock)).toBe(false);
    expect(leiLinkAgrees('Acme Global Fund', 'Acme Global Equity Fund | Acme Funds Trust', bond)).toBe(false);
    // 60% is the line
    expect(leiLinkAgrees('Acme Global Fund', 'Acme Global Bond Fund | Acme Funds Trust', { equityPct: 60, bondPct: 40 })).toBe(false);
    expect(leiLinkAgrees('Acme Global Fund', 'Acme Global Bond Fund | Acme Funds Trust', { equityPct: 59.9, bondPct: 40.1 })).toBe(true);
    // a title with words of both kinds says nothing, and without the held fund's holdings the title is not judged
    expect(leiLinkAgrees('Acme Global Fund', 'Acme Global Equity and Bond Fund | Acme Funds Trust', stock)).toBe(true);
    expect(leiLinkAgrees('Acme Global Fund', 'Acme Global Bond Fund | Acme Funds Trust', null)).toBe(true);
  });

  it('is not used for a held fund without a name, or a holding without words', () => {
    expect(leiLinkAgrees(null, 'Acme Bond Fund', bond)).toBe(false);
    expect(leiLinkAgrees(undefined, 'Acme Bond Fund', bond)).toBe(false);
    expect(leiLinkAgrees('', 'Acme Bond Fund', bond)).toBe(false);
    expect(leiLinkAgrees('Acme Bond Fund', null, bond)).toBe(false);
  });
});

describe('the readings of a fund\'s own holdings and of its options', () => {
  it('a stored profile row gives the values of each kind as numbers; what is missing counts as nothing', () => {
    expect(directFromProfile({ long_value: 200, direct: { eq_v: 100, bd_v: '50', cash_v: 10, oth_v: 0, fof_v: 40, us_v: 120, fgn_v: 30, em_v: 5, us_eq_v: 80, fgn_eq_v: 20 } }))
      .toEqual({ longValue: 200, eq: 100, bd: 50, cash: 10, oth: 0, fof: 40, us: 120, fgn: 30, em: 5, fgnCcy: null, usEq: 80, fgnEq: 20 });
    expect(directFromProfile({ long_value: 10, direct: { fgn_v: 4, fgn_v_ccy: 1 } }).fgnCcy).toBe(1);
    expect(directFromProfile({ long_value: null, direct: null })).toEqual({ longValue: 0, eq: 0, bd: 0, cash: 0, oth: 0, fof: 0, us: 0, fgn: 0, em: 0, fgnCcy: null, usEq: 0, fgnEq: 0 });
    expect(directFromProfile({ long_value: 'not a number', direct: { eq_v: 'x' } })).toMatchObject({ longValue: 0, eq: 0 });
  });

  const o = { written_calls: '2', purchased_puts: '1', written_puts: '0', purchased_calls: '0', wc_notional: '900', pp_notional: '950', net_assets: '1000', unplain: '0', expirations: '1', strikes: '3', wc_min_px: '110', pp_max_px: '100' };

  it('an option row gives the counts and the cover in percent of net assets, to a tenth', () => {
    expect(optionReadingOf(o, 900)).toEqual({ writtenCalls: 2, purchasedPuts: 1, writtenPuts: 0, purchasedCalls: 0, writtenCallCoverPct: 90, unplainOptions: 0, purchasedPutCoverPct: 95, expirations: 1, strikes: 3, lowestWrittenCallStrike: 110, highestPurchasedPutStrike: 100 });
    expect(optionReadingOf({ ...o, wc_notional: '333.3' }, null).writtenCallCoverPct).toBe(33.3);
  });

  it('without net assets the cover is in percent of the long holdings, and there is none when neither is above zero', () => {
    expect(optionReadingOf({ ...o, net_assets: null, wc_notional: 50 }, 200).writtenCallCoverPct).toBe(25);
    expect(optionReadingOf({ ...o, net_assets: 0, wc_notional: 50 }, 200).writtenCallCoverPct).toBe(25);
    expect(optionReadingOf({ ...o, net_assets: null, wc_notional: 50 }, 0).writtenCallCoverPct).toBeNull();
    expect(optionReadingOf({ ...o, net_assets: null, wc_notional: 50 }, null)).toMatchObject({ writtenCallCoverPct: null, purchasedPutCoverPct: null });
  });

  it('gives no cover at all when any option\'s terms are not plain, so no rule reads one', () => {
    expect(optionReadingOf({ ...o, unplain: '3' }, 900)).toMatchObject({ unplainOptions: 3, writtenCallCoverPct: null, purchasedPutCoverPct: null, writtenCalls: 2 });
  });

  it('keeps what was not read as unknown, not as zero', () => {
    expect(optionReadingOf({ ...o, expirations: null, wc_min_px: null, pp_max_px: null }, 900)).toMatchObject({ expirations: null, lowestWrittenCallStrike: null, highestPurchasedPutStrike: null });
    expect(optionReadingOf({ written_calls: 1, purchased_puts: 0, written_puts: 0, purchased_calls: 0, wc_notional: 10, net_assets: 100 }, null)).toMatchObject({ writtenCallCoverPct: 10, purchasedPutCoverPct: 0, expirations: null, strikes: null });
    expect(optionReadingOf({ ...o, strikes: '' }, 900).strikes).toBeNull();
  });
});
