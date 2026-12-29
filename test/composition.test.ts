import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { assignPeerGroup, factsForPlacement, groupListed, PEER_GROUPS, type AssetMix, type FundFacts } from '../src/engine/classify.js';
import { compositionOf } from '../src/engine/score.js';
import { mapLending } from '../src/ingest/nport.js';
import { addToMix, finishMix, newMix } from '../src/ingest/style-history.js';
import { lendingCollateralSql, mixWindow, usIndexDirectSql, US_INDEX_LINKS_SQL } from '../src/ingest/universe.js';
import { US_INDEX_FUNDS, collateralLeftOut, compositionRulesOf, compositionWithRules, equityShare3yXcOf, lendingCollateralOf, sharesWithRules, usIndexSetStatus, usIndexThrough, type CompositionReadings, type LendingCollateral, type ProfileShares } from '../src/engine/composition-rules.js';

const p = defaultSettings().peers;
const OFF = { lendingCollateralLeftOut: false, usByIndexFunds: false };
const noLending: LendingCollateral = { read: true, v: 0, cashV: 0, fundV: 0, tV: 0, tEqV: 0, tBdV: 0, tCashV: 0, tUsV: 0, tFgnV: 0, tEmV: 0, tUsEqV: 0, tFgnEqV: 0, tFgnBdV: 0, keptMarked: 0, noAmount: 0 };
const lend = (o: Partial<LendingCollateral>): LendingCollateral => ({ ...noLending, ...o });
const usFund: ProfileShares = { longValue: 1000, equityPct: 80, bondPct: 0, cashPct: 20, otherPct: 0, fundOfFundsPct: 0, usPct: 93.75, foreignPct: 6.25, emergingPct: 0, usEquityPct: 75, foreignEquityPct: 5, foreignBondPct: 0 };
const readings = (o: Partial<CompositionReadings>): CompositionReadings => ({ lending: null, usIndexEquityPct: null, usIndexEmergingPct: null, ...o });

describe('the holdings load keeps the filing\'s mark (Item C.12.a), the profile reads it', () => {
  it('mapLending: "Y" with its amount; "N"; anything else unknown', () => {
    expect(mapLending({ HOLDING_ID: '1', IS_CASH_COLLATERAL: 'Y', CASH_COLLATERAL_AMOUNT: '1234.5' })).toEqual({ is_cash_collateral: true, cash_collateral_usd: 1234.5 });
    expect(mapLending({ HOLDING_ID: '1', IS_CASH_COLLATERAL: 'N', CASH_COLLATERAL_AMOUNT: '' })).toEqual({ is_cash_collateral: false, cash_collateral_usd: null });
    expect(mapLending({ HOLDING_ID: '1', IS_CASH_COLLATERAL: 'y', CASH_COLLATERAL_AMOUNT: '7' })).toEqual({ is_cash_collateral: true, cash_collateral_usd: 7 });
    expect(mapLending({ HOLDING_ID: '1', IS_CASH_COLLATERAL: '', CASH_COLLATERAL_AMOUNT: '7' })).toEqual({ is_cash_collateral: null, cash_collateral_usd: null });
  });
  it('collateralLeftOut: only a holding in the cash or fund bucket, by the amount marked, never more than its value', () => {
    expect(collateralLeftOut(100, 100, 'STIV', 'RF')).toBe(100);
    expect(collateralLeftOut(100, 60, 'STIV', 'CORP')).toBe(60);
    expect(collateralLeftOut(100, 140, 'RA', 'CORP')).toBe(100);
    expect(collateralLeftOut(100, 100, 'EC', 'RF')).toBe(100);
    expect(collateralLeftOut.length).toBe(4);
    expect(collateralLeftOut(100, 100, 'EC', 'OTHER')).toBe(0);
    expect(collateralLeftOut(100, 100, 'EC', 'CORP')).toBe(0);
    expect(collateralLeftOut(100, 100, 'DBT', 'CORP')).toBe(0);
    expect(collateralLeftOut(100, null, 'STIV', 'RF')).toBe(0);
    expect(collateralLeftOut(100, 50, 'DFE', null)).toBe(0);
  });
  it('the profile\'s statement: the latest report, the profile\'s own buckets, the amount capped at the value, whether the marks were read', () => {
    const sql = lendingCollateralSql();
    expect(sql).toContain('LEAST(h.cash_collateral_usd, h.value_usd)');
    expect(sql).toContain("h.asset_cat IN ('STIV','RA')");
    expect(sql).toContain("WHEN h.asset_cat = 'RF' OR h.issuer_cat = 'RF' THEN 'fund'");
    expect(sql).not.toContain('hf.holding_id IS NOT NULL OR');
    expect(sql).toContain('bool_and(h.is_cash_collateral IS NOT NULL) AS read');
    expect(sql).not.toMatch(/issuer_name|issuer_title/);
    expect(lendingCollateralSql({ series: true })).toContain('WHERE series_id = ANY($1::text[])');
  });
  it('lendingCollateralOf reads the stored reading, and nothing that is not one', () => {
    expect(lendingCollateralOf(null)).toBeNull();
    expect(lendingCollateralOf('x')).toBeNull();
    expect(lendingCollateralOf({ read: false })).toEqual({ ...noLending, read: false });
    expect(lendingCollateralOf({ read: true, v: '150', cashV: 150 })).toEqual(lend({ v: 150, cashV: 150 }));
  });
});

describe('the collateral rule and the index-fund rule: the shares with each rule (pure)', () => {
  it('both rules off: the shares exactly as stored, and composition exactly compositionOf', () => {
    const r = sharesWithRules(usFund, readings({ lending: lend({ v: 150, cashV: 150 }), usIndexEquityPct: 4, usIndexEmergingPct: 0 }), OFF);
    expect(r.shares).toEqual(usFund);
    expect(r.lendingPct).toBeNull(); expect(r.usIndexPct).toBeNull();
    for (const [ac, code] of [['equity', 'US_LARGE_BLEND'], ['equity', 'INTL_LARGE_BLEND'], ['equity', 'EMERGING'], ['fixed_income', 'BOND_CORE'], ['allocation', 'ALLOC_BALANCED'], ['equity', 'SECTOR_TECHNOLOGY']] as const) {
      const facts = { equityPct: usFund.equityPct, bondPct: usFund.bondPct, cashPct: usFund.cashPct, foreignPct: usFund.foreignPct, emergingPct: usFund.emergingPct, usEquityPct: usFund.usEquityPct, foreignEquityPct: usFund.foreignEquityPct, foreignBondPct: usFund.foreignBondPct };
      expect(compositionWithRules(ac, code, usFund, readings({ lending: lend({ v: 150, cashV: 150 }), usIndexEquityPct: 4 }), OFF)).toEqual(compositionOf(ac, code, facts));
    }
  });
  it('the marked cash collateral leaves the cash and the whole, and the note names it', () => {
    const r = sharesWithRules(usFund, readings({ lending: lend({ v: 150, cashV: 150 }) }), { ...OFF, lendingCollateralLeftOut: true });
    expect(r.lendingPct).toBe(15);
    expect(r.shares.longValue).toBe(850);
    expect(r.shares.equityPct).toBeCloseTo(94.118, 3);
    expect(r.shares.cashPct).toBeCloseTo(5.882, 3);
    expect(r.shares.usEquityPct).toBeCloseTo(88.235, 3);
    expect(r.shares.usPct).toBeCloseTo(93.75, 6);
    const c = compositionWithRules('equity', 'US_LARGE_BLEND', usFund, readings({ lending: lend({ v: 150, cashV: 150 }) }), { ...OFF, lendingCollateralLeftOut: true })!;
    expect(c.pct).toBeCloseTo(11.765, 3);
    expect(c.note).toBe('12% outside U.S. stocks: cash 6%, bonds 0%, foreign stocks 6%, other holdings 0%; securities-lending collateral, 15%, left out as its filing marks it');
  });
  it('collateral held in another fund leaves that fund\'s share; a fund the look-through read leaves its parts', () => {
    const f: ProfileShares = { ...usFund, equityPct: 78, cashPct: 2, fundOfFundsPct: 20, otherPct: 0, usEquityPct: 73, foreignEquityPct: 5 };
    const r = sharesWithRules(f, readings({ lending: lend({ v: 200, fundV: 200 }) }), { ...OFF, lendingCollateralLeftOut: true });
    expect(r.shares.fundOfFundsPct).toBeCloseTo(0, 6);
    expect(r.shares.equityPct).toBeCloseTo(97.5, 6);
    const g: ProfileShares = { ...usFund, equityPct: 90, cashPct: 10, fundOfFundsPct: 10, usEquityPct: 85, usPct: 850 / 900 * 100, foreignPct: 50 / 900 * 100 };
    const t = sharesWithRules(g, readings({ lending: lend({ v: 100, fundV: 100, tV: 100, tEqV: 10, tCashV: 90, tUsV: 10, tUsEqV: 10 }) }), { ...OFF, lendingCollateralLeftOut: true });
    expect(t.shares.equityPct).toBeCloseTo(890 / 900 * 100, 6);
    expect(t.shares.cashPct).toBeCloseTo(10 / 900 * 100, 6);
    expect(t.shares.usEquityPct).toBeCloseTo(840 / 900 * 100, 6);
    expect(t.shares.usPct).toBeCloseTo(840 / 890 * 100, 6);
  });
  it('a report whose marks were not read is left as it is (never moved on half-read data), and a zero leaves no note', () => {
    const r = sharesWithRules(usFund, readings({ lending: lend({ read: false, v: 150, cashV: 150 }) }), { ...OFF, lendingCollateralLeftOut: true });
    expect(r.shares).toEqual(usFund); expect(r.lendingPct).toBeNull();
    expect(sharesWithRules(usFund, readings({ lending: null }), { ...OFF, lendingCollateralLeftOut: true }).lendingPct).toBeNull();
    const z = compositionWithRules('equity', 'US_LARGE_BLEND', usFund, readings({ lending: lend({}) }), { ...OFF, lendingCollateralLeftOut: true })!;
    expect(z.note).toBe('25% outside U.S. stocks: cash 20%, bonds 0%, foreign stocks 5%, other holdings 0%');
  });
  it('a foreign-incorporated company the index funds hold counts as a U.S. stock, and the note says so', () => {
    const r = sharesWithRules(usFund, readings({ usIndexEquityPct: 4, usIndexEmergingPct: 0 }), { ...OFF, usByIndexFunds: true });
    expect(r.usIndexPct).toBe(4);
    expect(r.shares.usEquityPct).toBeCloseTo(79, 6);
    expect(r.shares.foreignEquityPct).toBeCloseTo(1, 6);
    expect(r.shares.usPct).toBeCloseTo(98.75, 6);
    expect(r.shares.foreignPct).toBeCloseTo(1.25, 6);
    const c = compositionWithRules('equity', 'US_LARGE_BLEND', usFund, readings({ usIndexEquityPct: 4, usIndexEmergingPct: 0 }), { ...OFF, usByIndexFunds: true })!;
    expect(c.pct).toBeCloseTo(21, 6);
    expect(c.note).toBe('21% outside U.S. stocks: cash 20%, bonds 0%, foreign stocks 1%, other holdings 0%; companies the broad U.S. index funds hold that its report files under another country, 4%, counted as U.S. stocks');
    expect(compositionWithRules('equity', 'US_LARGE_BLEND', usFund, readings({ usIndexEquityPct: 0.03, usIndexEmergingPct: 0 }), { ...OFF, usByIndexFunds: true })!.note)
      .toMatch(/; companies the broad U\.S\. index funds hold that its report files under another country, under 0\.1%, counted as U\.S\. stocks$/);
  });
  it('a company filed under a U.S. territory that the index funds hold moves in the U.S. share of stocks and bonds too, not in the stock shares (which count it U.S. already)', () => {
    const r = sharesWithRules(usFund, readings({ usIndexEquityPct: 0, usIndexEmergingPct: 0, usIndexTerritoryPct: 2 }), { ...OFF, usByIndexFunds: true });
    expect(r.shares.usPct).toBeCloseTo((750 + 20) / 800 * 100, 6);
    expect(r.shares.foreignPct).toBeCloseTo((50 - 20) / 800 * 100, 6);
    expect(r.shares.usEquityPct).toBeCloseTo(75, 6);
    expect(r.shares.foreignEquityPct).toBeCloseTo(5, 6);
  });
  it('one rule both ways: in an international fund such a company counts as U.S. too, so more is outside', () => {
    const intl: ProfileShares = { longValue: 1000, equityPct: 95, bondPct: 0, cashPct: 5, otherPct: 0, fundOfFundsPct: 0, usPct: 10 / 95 * 100, foreignPct: 85 / 95 * 100, emergingPct: 20, usEquityPct: 10, foreignEquityPct: 85, foreignBondPct: 0 };
    const before = compositionWithRules('equity', 'INTL_LARGE_BLEND', intl, readings({ usIndexEquityPct: 8, usIndexEmergingPct: 1 }), OFF)!;
    const after = compositionWithRules('equity', 'INTL_LARGE_BLEND', intl, readings({ usIndexEquityPct: 8, usIndexEmergingPct: 1 }), { ...OFF, usByIndexFunds: true })!;
    expect(before.pct).toBeCloseTo(15, 6);
    expect(after.pct).toBeCloseTo(23, 6);
    expect(after.note).toBe('23% outside foreign stocks: cash 5%, bonds 0%, U.S. stocks 18%, other holdings 0%; companies the broad U.S. index funds hold that its report files under another country, 8%, counted as U.S. stocks');
    const r = sharesWithRules(intl, readings({ usIndexEquityPct: 8, usIndexEmergingPct: 1 }), { ...OFF, usByIndexFunds: true });
    expect(r.shares.emergingPct).toBeCloseTo((0.2 * 950 - 10) / 950 * 100, 6);
  });
  it('bonds unchanged: a bond fund\'s foreign bonds count as without the rule', () => {
    const bond: ProfileShares = { longValue: 1000, equityPct: 2, bondPct: 90, cashPct: 8, otherPct: 0, fundOfFundsPct: 0, usPct: 80, foreignPct: 20, emergingPct: 0, usEquityPct: 0, foreignEquityPct: 2, foreignBondPct: 16.4 };
    const r = sharesWithRules(bond, readings({ usIndexEquityPct: 2, usIndexEmergingPct: 0 }), { ...OFF, usByIndexFunds: true });
    expect(r.shares.foreignBondPct).toBe(16.4);
    expect(compositionWithRules('fixed_income', 'BOND_CORE', bond, readings({ usIndexEquityPct: 2 }), { ...OFF, usByIndexFunds: true })!.pct).toBeCloseTo(compositionOf('fixed_income', 'BOND_CORE', { ...bond })!.pct, 6);
  });
  it('both rules together: collateral out of the whole, the index companies counted as U.S.', () => {
    const r = sharesWithRules(usFund, readings({ lending: lend({ v: 150, cashV: 150 }), usIndexEquityPct: 4, usIndexEmergingPct: 0 }), { lendingCollateralLeftOut: true, usByIndexFunds: true });
    expect(r.shares.usEquityPct).toBeCloseTo(790 / 850 * 100, 6);
    expect(r.shares.foreignEquityPct).toBeCloseTo(10 / 850 * 100, 6);
  });
  it('the index-fund rule with its reading not on file (the index funds were not read at that run): left as it is', () => {
    const r = sharesWithRules(usFund, readings({ usIndexEquityPct: null }), { ...OFF, usByIndexFunds: true });
    expect(r.shares).toEqual(usFund); expect(r.usIndexPct).toBeNull();
  });
});

describe('the rules count only from the peer run in effect (its stored settings)', () => {
  it('compositionRulesOf reads the run\'s own stored keys, strictly; no run in effect, or a run made before them: off', () => {
    expect(compositionRulesOf(null)).toEqual(OFF);
    expect(compositionRulesOf({})).toEqual(OFF);
    expect(compositionRulesOf({ lendingCollateralLeftOut: 'true', usByIndexFunds: 1 })).toEqual(OFF);
    expect(compositionRulesOf({ lendingCollateralLeftOut: true, usByIndexFunds: true })).toEqual({ lendingCollateralLeftOut: true, usByIndexFunds: true });
  });
});

describe('the three-year stock share without the collateral (the allocation bands)', () => {
  it('a report\'s mix without its collateral: the history\'s own buckets, the amount marked', () => {
    const m = newMix(); const x = newMix();
    for (const [v, cat, it, amt] of [[700, 'EC', 'CORP', 0], [200, 'DBT', 'CORP', 0], [100, 'STIV', 'RF', 80]] as const) { addToMix(m, v, cat, it, 'US'); addToMix(x, v - collateralLeftOut(v, amt || null, cat, it), cat, it, 'US'); }
    expect(finishMix(m).cash_pct).toBeCloseTo(10, 6);
    expect(finishMix(x).cash_pct).toBeCloseTo(20 / 920 * 100, 6);
    expect(finishMix(x).equity_pct).toBeCloseTo(700 / 920 * 100, 6);
  });
  it('equityShare3yXcOf: the average only where every report of the window carries its reading', () => {
    const r = (eq: number, bd: number, cash: number, xc: { equity_pct: number; bond_pct: number; cash_pct: number } | null) => ({ equity_pct: eq, bond_pct: bd, cash_pct: cash, mix_ex_collateral: xc });
    const win = [r(50, 40, 10, { equity_pct: 55, bond_pct: 44, cash_pct: 1 }), r(50, 40, 10, { equity_pct: 50, bond_pct: 40, cash_pct: 10 })];
    expect(equityShare3yXcOf(win, 1)).toBeCloseTo((55 + 50) / 2, 6);
    expect(equityShare3yXcOf(win, 0)).toBeCloseTo((100 * 55 / 99 + 100 * 50 / 90) / 2, 6);
    expect(equityShare3yXcOf([...win, r(50, 40, 10, null)], 1)).toBeNull();
    expect(equityShare3yXcOf([], 1)).toBeNull();
  });
  it('mixWindow: the three-year window as longerTermPositions reads it', () => {
    const r = (as_of: string, fund = 0, eq: number | null = 60) => ({ as_of, long_value: 100, equity_pct: eq, bond_pct: 40, fund_pct: fund });
    const list = [r('2022-03-31'), r('2023-12-31'), r('2024-06-30'), r('2025-06-30'), r('2026-06-30'), r('2026-03-31', 0, null)];
    const w = mixWindow(list, 4);
    expect(w.win.map((x) => x.as_of)).toEqual(['2023-12-31', '2024-06-30', '2025-06-30', '2026-06-30']);
    expect(w.direct).toBe(true);
    expect(mixWindow(list, 5).direct).toBe(false);
    expect(mixWindow(list.map((x) => ({ ...x, fund_pct: 25 })), 4).direct).toBe(false);
  });
});

describe('the companies the fourteen index funds hold (each one\'s latest holdings report at each universe run)', () => {
  it('matched by CUSIP, or by ISIN where there is no CUSIP; stocks only; never by name', () => {
    const sql = usIndexDirectSql();
    expect(sql).toContain("h.asset_cat IN ('EC','EP')");
    expect(sql).toContain("cusip ~ '^[0-9A-Z]{9}$' AND cusip <> '000000000' AND cusip ~ '[0-9]'");
    expect(sql).toMatch(/CASE WHEN [^]*real_cusip[^]*THEN h\.cusip IN \(SELECT c FROM ref_c\) ELSE h\.isin IN \(SELECT i FROM ref_i\) END/);
    expect(sql).toContain('COALESCE(h.issuer_country, \'US\') <> \'US\'');
    expect(sql).toContain('COALESCE(SUM(h.v) FILTER (WHERE NOT (h.c = ANY($2::text[]))), 0)::float AS ix_v');
    expect(sql).toContain('COALESCE(SUM(h.v) FILTER (WHERE h.c = ANY($2::text[])), 0)::float AS terr_v');
    expect(sql).not.toMatch(/issuer_name|issuer_title|norm_issuer/);
    expect(sql).not.toContain('$4::text[]');
    expect(usIndexDirectSql({ series: true })).toContain('WHERE series_id = ANY($4::text[])');
    expect(US_INDEX_LINKS_SQL).toContain('hf.under_series_id IS NOT NULL');
  });
  it('with VTI\'s reports missing the rule runs with the thirteen and says so; with another missing it does not run', () => {
    const fund = (t: string, as_of = '2026-06-30') => ({ ticker: t, series_id: `S_${t}`, as_of });
    const all = US_INDEX_FUNDS.map((t) => fund(t));
    const ok = usIndexSetStatus(all, US_INDEX_FUNDS, '2026-08-31');
    expect(ok.ok).toBe(true); expect(ok.missing).toEqual([]); expect(ok.why).toMatch(/all fourteen/);
    const noVti = usIndexSetStatus(all.filter((f) => f.ticker !== 'VTI'), US_INDEX_FUNDS, '2026-08-31');
    expect(noVti.ok).toBe(true); expect(noVti.missing).toEqual(['VTI']);
    expect(noVti.why).toBe('the thirteen index funds other than VTI, whose holdings report was not found');
    const noIvv = usIndexSetStatus(all.filter((f) => f.ticker !== 'IVV'), US_INDEX_FUNDS, '2026-08-31');
    expect(noIvv.ok).toBe(false); expect(noIvv.why).toMatch(/IVV/);
    const old = usIndexSetStatus(all.map((f) => (f.ticker === 'SCHB' ? fund('SCHB', '2025-05-31') : f)), US_INDEX_FUNDS, '2026-08-31');
    expect(old.ok).toBe(false); expect(old.missing).toEqual(['SCHB']);
  });
  it('usIndexThrough: a fund\'s own share plus what it holds through funds in the universe, two passes, as the composition shares are read', () => {
    const direct = new Map([['A', { ixV: 50, emV: 5, terrV: 10 }], ['B', { ixV: 0, emV: 0, terrV: 0 }]]);
    const longValue = new Map([['A', 1000], ['B', 2000], ['C', 1000]]);
    const links = [{ series_id: 'B', under: 'A', v: 1000 }, { series_id: 'C', under: 'B', v: 500 }];
    const out = usIndexThrough(direct, links, longValue, new Set(['A', 'B', 'C']));
    expect(out.get('A')).toEqual({ pct: 5, emPct: 0.5, terrPct: 1 });
    expect(out.get('B')!.terrPct).toBeCloseTo(0.5, 9);
    expect(out.get('B')!.pct).toBeCloseTo(2.5, 9);
    expect(out.get('C')!.pct).toBeCloseTo(1.25, 9);
    expect(usIndexThrough(direct, links, longValue, new Set(['B', 'C'])).get('B')!.pct).toBe(0);
  });
});

describe('the placement: each rule only with its own setting, on the latest report\'s shares', () => {
  const base: FundFacts = { name: 'Acme Fund', isTargetDate: null, isIndex: null, isMoneyMarket: null, isFundOfFunds: null, indexTracked: null, narrowIndex: null, broadIndex: null, mix: null, sizePercentile: 30, styleScore: 0, avgYearsToMaturity: null, highYieldPct: null, muniPct: null, tipsPct: null, sectorConcentration: null };
  const mix = (o: Partial<AssetMix>): AssetMix => ({ equityPct: 95, bondPct: 0, cashPct: 5, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0, ...o });
  it('every setting off: the facts as they are (the same object)', () => {
    const f: FundFacts = { ...base, mix: mix({}), composition: { longValue: 1000, lending: lend({ v: 100, cashV: 100 }), usIndexEquityPct: 5, usIndexEmergingPct: 0, equityShare3yXc: 50 } };
    expect(factsForPlacement(f, p)).toBe(f);
  });
  it('an allocation fund banded without its collateral, the three-year share too, and the reason says so', () => {
    const f: FundFacts = { ...base, name: 'Acme Allocation Fund', mix: mix({ equityPct: 45, bondPct: 40, cashPct: 15, usPct: 100 }), usEquityPct: 45, foreignEquityPct: 0,
      composition: { longValue: 1000, lending: lend({ v: 100, cashV: 100 }), usIndexEquityPct: 0, usIndexEmergingPct: 0, equityShare3yXc: null } };
    expect(assignPeerGroup(f, p).code).toBe('ALLOC_MODERATE');
    const on = assignPeerGroup(f, { ...p, lendingCollateralLeftOut: true });
    expect(on.code).toBe('ALLOC_BALANCED');
    expect(on.reason).toMatch(/; securities-lending collateral, 10% of its latest holdings, left out as its filing marks it$/);
    const lt = { sizePercentile: null, styleScore: null, styleReports: null, equityShare: 45, foreignPct: 0, mixReports: 12 };
    const g: FundFacts = { ...f, longerTerm: lt, composition: { ...f.composition!, equityShare3yXc: 51 } };
    expect(assignPeerGroup(g, { ...p, lendingCollateralLeftOut: true }).code).toBe('ALLOC_BALANCED');
    expect(assignPeerGroup({ ...g, composition: { ...g.composition!, equityShare3yXc: null } }, { ...p, lendingCollateralLeftOut: true }).code).toBe('ALLOC_MODERATE');
    expect(assignPeerGroup(g, p).code).toBe('ALLOC_MODERATE');
  });
  it('the 70% line: a stock fund under it only through foreign-incorporated U.S. index companies reads U.S.', () => {
    const f: FundFacts = { ...base, mix: mix({ equityPct: 98, cashPct: 2, usPct: 66, foreignPct: 34 }), usEquityPct: 64.68, foreignEquityPct: 33.32,
      composition: { longValue: 1000, lending: null, usIndexEquityPct: 6, usIndexEmergingPct: 0, equityShare3yXc: null } };
    expect(assignPeerGroup(f, p).code).toBe('GLOBAL');
    const on = assignPeerGroup(f, { ...p, usByIndexFunds: true });
    expect(on.code).toMatch(/^US_/);
    expect(factsForPlacement(f, { ...p, usByIndexFunds: true }).mix!.usPct).toBeCloseTo((66 * 98 / 100 + 6) / 98 * 100, 6);
  });
  it('the reason names a rule only where the rule changed the group or the figures the reason prints', () => {
    const sector: FundFacts = { ...base, mix: mix({ equityPct: 98, cashPct: 2 }), usEquityPct: 97.5, foreignEquityPct: 0.5, sectorTop: 'Technology', sectorConcentration: 90,
      composition: { longValue: 1000, lending: null, usIndexEquityPct: 0.5, usIndexEmergingPct: 0, usIndexTerritoryPct: 0, equityShare3yXc: null } };
    const off = assignPeerGroup(sector, p); const on = assignPeerGroup(sector, { ...p, usByIndexFunds: true });
    expect(on.code).toBe(off.code);
    expect(on.reason).toBe(off.reason);
    const f: FundFacts = { ...base, name: 'Acme Allocation Fund', mix: mix({ equityPct: 45, bondPct: 40, cashPct: 15, usPct: 100 }), usEquityPct: 45, foreignEquityPct: 0,
      composition: { longValue: 1000, lending: lend({ v: 100, cashV: 100 }), usIndexEquityPct: 0.5, usIndexEmergingPct: 0, usIndexTerritoryPct: 0, equityShare3yXc: null } };
    const both = assignPeerGroup(f, { ...p, lendingCollateralLeftOut: true, usByIndexFunds: true });
    expect(both.reason).toMatch(/; securities-lending collateral, 10% of its latest holdings, left out as its filing marks it$/);
  });
});

describe('the groups composition applies to', () => {
  const list = defaultSettings().scoring.compositionGroups;
  const applies = (code: string) => groupListed(list, code);
  it('the literal list', () => {
    expect(list).toEqual(['US_LARGE_VALUE', 'US_LARGE_BLEND', 'US_LARGE_GROWTH', 'US_MID_VALUE', 'US_MID_BLEND', 'US_MID_GROWTH', 'US_SMALL_VALUE', 'US_SMALL_BLEND', 'US_SMALL_GROWTH',
      'INTL_LARGE_VALUE', 'INTL_LARGE_BLEND', 'INTL_LARGE_GROWTH', 'INTL_SMALL_MID_VALUE', 'INTL_SMALL_MID_GROWTH', 'INTL_REGION', 'EMERGING',
      'BOND_LONG', 'BOND_GOVERNMENT', 'BOND_CORE', 'BOND_CORE_PLUS', 'BOND_TIPS', 'BOND_MUNI']);
  });
  it('every group has its kind, and composition applies exactly to the listed ones and every municipal group', () => {
    const kind = (code: string): string => {
      if (/^BOND_MUNI_/.test(code)) return 'municipal: in, as built';
      if (/^SECTOR/.test(code)) return 'sector: out';
      if (/^ALT/.test(code)) return 'alternatives: out';
      if (code === 'BOND_INTL') return 'international and world bonds: out, as world bonds';
      if (list.includes(code)) return 'on the list: in';
      return 'not on the list: out';
    };
    for (const g of PEER_GROUPS) {
      const k = kind(g.code);
      expect(applies(g.code), `${g.code} (${k})`).toBe(k.includes(': in'));
    }
    for (const c of PEER_GROUPS.filter((g) => /^BOND_MUNI_/.test(g.code)).map((g) => g.code)) expect(applies(c)).toBe(true);
    expect(PEER_GROUPS.filter((g) => /^BOND_MUNI_/.test(g.code))).toHaveLength(16);
    for (const c of ['SECTOR_TECHNOLOGY', 'SECTOR_DIGITAL_ASSETS', 'ALT_LEVERAGED_EQUITY', 'ALT_DERIVATIVE_INCOME', 'BOND_INTL', 'GLOBAL', 'INTL_SMALL_MID_BLEND', 'BOND_SHORT', 'BOND_HIGH_YIELD', 'BOND_CORPORATE', 'BOND_MULTISECTOR']) expect(applies(c)).toBe(false);
    expect(PEER_GROUPS.some((g) => /GLOBAL_BOND|BOND_GLOBAL/.test(g.code))).toBe(false);
  });
});

