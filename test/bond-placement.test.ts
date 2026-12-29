import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { plainSettings as defaultSettings } from './helpers/settings.js';
import { assignPeerGroup, bondGroup, factsForPlacement, holdingDurationFromFiling, parDuration, taxableBondLines, FLOATING_DURATION_YEARS, MORTGAGE_POOL_DURATION_YEARS, OTHER_SECURITIZED_DURATION_YEARS, type AssetMix, type FundFacts } from '../src/engine/classify.js';
import { mapDebtTerms } from '../src/ingest/nport.js';
import { bondReadingsSql, buildFundProfiles, CURRENCY_LOOK_THROUGH_SQL, factsOfRow, type FundRow } from '../src/ingest/universe.js';
import { bondLinesFrom, lastAnchoredBondLines, measureBondLines, withBondLines, BOND_SHORT_SHARE, BOND_LONG_SHARE, BOND_CORPORATE_LONG_SHARE } from '../src/peers/bond-lines.js';
import type { JobContext } from '../src/jobs/types.js';

const p = defaultSettings().peers;
const ON = { ...p, bondDurationFromFiling: true, securitizedByCurrency: true, bondMultisectorFirst: true, globalBondLine: true };
const base: FundFacts = { name: null, isTargetDate: null, isIndex: null, isMoneyMarket: null, isFundOfFunds: null, indexTracked: null, narrowIndex: null, broadIndex: null, mix: null, sizePercentile: null, styleScore: null, avgYearsToMaturity: null, highYieldPct: null, muniPct: null, tipsPct: null, sectorConcentration: null };
const mix = (o: Partial<AssetMix>): AssetMix => ({ equityPct: 0, bondPct: 95, cashPct: 5, otherPct: 0, usPct: 100, foreignPct: 0, emergingPct: 0, realEstatePct: 0, fundOfFundsPct: 0, ...o });
const fund = (o: Partial<FundFacts>): FundFacts => ({ ...base, mix: mix({}), ...o });

describe('the settings: every part off by default; and its lines', () => {
  it('five switches, all off, and the published global line and core anchors named', () => {
    expect(p).toMatchObject({ bondDurationFromFiling: false, securitizedByCurrency: false, bondMultisectorFirst: false, globalBondLine: false, globalBondMinForeignPct: 40, bondDurationLines: 'fixed',
      bondDurationShortMax: 3.5, bondDurationLongMin: 7, bondCorporateMinPct: 65, foreignMinPctForInternational: 60,
      bondCorporateMaxHighYieldPct: 35, bondCorporateDurationLongMin: null });
    expect(p.bondDurationAnchors).toEqual({ core: ['AGG', 'BND', 'SCHZ', 'SPAB', 'FXNAX'], short: ['BSV', 'ISTB', 'VCSH', 'IGSB', 'SPSB'], long: ['BLV', 'ILTB', 'VCLT', 'SPLB', 'TLT'] });
    expect(BOND_SHORT_SHARE).toBe(0.75); expect(BOND_LONG_SHARE).toBe(1.25); expect(BOND_CORPORATE_LONG_SHARE).toBe(1.5);
    expect(FLOATING_DURATION_YEARS).toBe(0.25); expect(MORTGAGE_POOL_DURATION_YEARS).toBe(5); expect(OTHER_SECURITIZED_DURATION_YEARS).toBe(3);
  });
});

describe('the taxable lines, read from one function', () => {
  it('off: the usual lines', () => {
    expect(taxableBondLines(p)).toEqual({ shortMax: 3.5, longMin: 7, corporateLongMin: 7, governmentMinPct: 85, corporateMinPct: 65, corporateMaxHighYieldPct: 35, corePlusMinPct: 8, multisectorMinPlusPct: 30, multisectorMinHighYieldPct: 15,
      foreignMinPct: 60, internationalMinPct: 60, durationReading: 'plain', multisectorFirst: false, securitizedByCurrency: false, rateDerivativeShortMax: null });
  });
  it('on: the global line, the reading from the filing, the order, and the anchored duration lines once set, the corporate funds\' own long line among them', () => {
    expect(taxableBondLines(withBondLines(ON, { shortMax: 4.6, longMin: 7.6, corporateLongMin: 9.1 }))).toEqual({ shortMax: 4.6, longMin: 7.6, corporateLongMin: 9.1, governmentMinPct: 85, corporateMinPct: 65, corporateMaxHighYieldPct: 35, corePlusMinPct: 8, multisectorMinPlusPct: 30, multisectorMinHighYieldPct: 15,
      foreignMinPct: 40, internationalMinPct: 60, durationReading: 'from-filing', multisectorFirst: true, securitizedByCurrency: true, rateDerivativeShortMax: 3.5 });
    expect(taxableBondLines({ ...p, bondDurationLines: 'anchored' }).rateDerivativeShortMax).toBe(3.5);
    expect(taxableBondLines({ ...p, bondDurationFromFiling: true }).rateDerivativeShortMax).toBe(3.5);
    expect(taxableBondLines(withBondLines(ON, { shortMax: 4.6, longMin: 7.6 })).corporateLongMin).toBe(7.6);
  });
});

describe('kept by the holdings load', () => {
  it('a DEBT_SECURITY row\'s terms, the coupon type as filed', () => {
    expect(mapDebtTerms({ HOLDING_ID: '174227140', MATURITY_DATE: '01-JUL-2044', COUPON_TYPE: 'Floating', ANNUALIZED_RATE: '5.1' })).toEqual({ maturity_date: '2044-07-01', coupon_rate: 5.1, coupon_type: 'Floating' });
    expect(mapDebtTerms({ HOLDING_ID: '1', MATURITY_DATE: '', COUPON_TYPE: ' ', ANNUALIZED_RATE: '' })).toEqual({ maturity_date: null, coupon_rate: null, coupon_type: null });
    expect(mapDebtTerms({ HOLDING_ID: '1', MATURITY_DATE: '15-MAR-2055', COUPON_TYPE: 'Fixed', ANNUALIZED_RATE: '5' })).toEqual({ maturity_date: '2055-03-15', coupon_rate: 5, coupon_type: 'Fixed' });
    expect(mapDebtTerms({ HOLDING_ID: '1', MATURITY_DATE: '', COUPON_TYPE: 'FLOATING', ANNUALIZED_RATE: '' }).coupon_type).toBe('Floating');
    expect(mapDebtTerms({ HOLDING_ID: '1', MATURITY_DATE: '', COUPON_TYPE: 'variable', ANNUALIZED_RATE: '' }).coupon_type).toBe('Variable');
    expect(mapDebtTerms({ HOLDING_ID: '1', MATURITY_DATE: '', COUPON_TYPE: 'Step', ANNUALIZED_RATE: '' }).coupon_type).toBe('Step');
  });
});

describe('a holding\'s duration from what its filing gives', () => {
  const at = (assetCat: string, couponType: string | null, couponPct: number | null, years: number | null) => holdingDurationFromFiling({ assetCat, couponType, couponPct, years });
  it('a plain bond: at par from its coupon and years, as without the rule; floating rate: a quarter year, or less to maturity', () => {
    expect(at('DBT', 'Fixed', 5, 10)).toBeCloseTo(parDuration(5, 10), 10);
    expect(at('DBT', null, 5, 10)).toBeCloseTo(parDuration(5, 10), 10);
    expect(at('DBT', 'None', 0, 10)).toBe(10);
    expect(at('DBT', 'Floating', 5.6, 10)).toBe(0.25);
    expect(at('DBT', 'Floating', 5.6, 0.1)).toBe(0.1);
    expect(at('DBT', 'Fixed', 5, null)).toBeNull();
  });
  it('a variable-rate bond counts as a fixed one; the filing gives no reset date for it, and fixed-to-floating bonds are filed so', () => {
    expect(at('DBT', 'Variable', 4, 10)).toBeCloseTo(parDuration(4, 10), 10);
    expect(at('ABS-MBS', 'Variable', 6, 30)).toBe(5);
    expect(at('ABS-APCP', 'Variable', 4, 20)).toBe(3);
    expect(at('LON', 'Variable', 9, 6)).toBe(0.25);
  });
  it('a mortgage pool: five years, no longer than its stated maturity; floating: a quarter year', () => {
    expect(at('ABS-MBS', 'Fixed', 6, 30)).toBe(5);
    expect(at('ABS-MBS', 'Fixed', 6, 2)).toBeCloseTo(parDuration(6, 2), 10);
    expect(at('ABS-MBS', null, 6, null)).toBe(5);
    expect(at('ABS-MBS', 'Floating', 6, 30)).toBe(0.25);
  });
  it('other securitized bonds and structured notes: three years, no longer than the stated maturity; floating: a quarter year', () => {
    expect(at('ABS-CBDO', 'Floating', 7, 12)).toBe(0.25);
    expect(at('ABS-O', 'Fixed', 4, 1.5)).toBeCloseTo(parDuration(4, 1.5), 10);
    expect(at('ABS-O', 'Fixed', 4, null)).toBe(3);
    expect(at('SN', 'Fixed', 5, 9)).toBe(3);
  });
  it('a loan: a quarter year unless its filing says fixed rate', () => {
    expect(at('LON', 'Floating', 9, 6)).toBe(0.25);
    expect(at('LON', null, 9, 6)).toBe(0.25);
    expect(at('LON', 'Fixed', 8, 5)).toBeCloseTo(parDuration(8, 5), 10);
  });
  it('anything else is not a bond the estimate counts', () => {
    expect(at('EC', 'Fixed', 5, 10)).toBeNull();
  });
});

describe('the profile build stores the readings whatever the settings say', () => {
  it('the readings statement: each fund\'s latest report, the coupon type, the securitized categories by currency', () => {
    const all = bondReadingsSql();
    expect(all).toContain("h.coupon_type = 'Floating'");
    expect(all).not.toContain("'Variable'");
    expect(all).toMatch(/MAX\(e\.as_of\)::text AS report_as_of/);
    expect(all).toMatch(/h\.asset_cat = 'DIR'/);
    expect(all).toMatch(/AS rate_deriv_count/);
    expect(all).toContain("'ABS-MBS', 'ABS-APCP', 'ABS-CBDO', 'ABS-O'");
    expect(all).toMatch(/AS duration_from_filing_years[\s\S]*AS floating_pct[\s\S]*AS foreign_pct_by_currency[\s\S]*AS fgn_v_ccy/);
    expect(all).not.toContain('$1');
    expect(bondReadingsSql({ series: true })).toContain('WHERE series_id = ANY($1::text[])');
  });
  it('runs after the profile\'s own steps, the look-through among them, and carries the reading through to funds of funds in its own step', async () => {
    const calls: string[] = [];
    const db = { query: async (sql: string) => { calls.push(sql); return /^\s*SELECT COUNT\(\*\)/.test(sql) ? { rows: [{ funds: '0', matched: '0', weighted: null, half: '0', read: '0', n: '0' }], rowCount: 1 } : { rows: [], rowCount: 0 }; } };
    const ctx = { db, settings: defaultSettings(), log: () => undefined } as unknown as JobContext;
    await buildFundProfiles(ctx);
    const ins = calls.findIndex((c) => /INSERT INTO fund_profile/.test(c));
    const upd = calls.findIndex((c) => /UPDATE fund_profile fp SET duration_from_filing_years = x\.duration_from_filing_years, floating_pct = x\.floating_pct, foreign_pct_by_currency = x\.foreign_pct_by_currency/.test(c));
    const look = calls.findIndex((c) => /look_through_pct = 100 \* a\.m_v/.test(c));
    expect(ins).toBeGreaterThanOrEqual(0); expect(look).toBeGreaterThan(ins); expect(upd).toBeGreaterThan(look);
    expect(calls[look]).not.toMatch(/foreign_pct_by_currency|fgn_c_v/);
    const carry = calls.map((c, i) => (c === CURRENCY_LOOK_THROUGH_SQL ? i : -1)).filter((i) => i >= 0);
    expect(carry).toHaveLength(2); expect(carry[0]).toBeGreaterThan(upd);
    expect(CURRENCY_LOOK_THROUGH_SQL).toMatch(/foreign_pct_by_currency = CASE WHEN [\s\S]*fgn_v_ccy[\s\S]*a\.fgn_c_v/);
  });
  it('the placement reads them as facts', () => {
    const row = { duration_years: '4.2', duration_from_filing_years: '2.6', floating_pct: '40', foreign_pct_by_currency: '4', rate_deriv_count: 6, equity_pct: '0', bond_pct: '95', cash_pct: '5', other_pct: '0', us_pct: '3', foreign_pct: '97' } as unknown as FundRow;
    expect(factsOfRow(row)).toMatchObject({ durationYears: 4.2, durationFromFilingYears: 2.6, floatingPct: 40, foreignPctByCurrency: 4, rateDerivCount: 6 });
    expect(factsOfRow({ ...row, duration_from_filing_years: null, floating_pct: null, foreign_pct_by_currency: null } as unknown as FundRow)).toMatchObject({ durationFromFilingYears: null, floatingPct: null, foreignPctByCurrency: null });
  });
});

describe('factsForPlacement: the settings swap the readings, and nothing else', () => {
  const f = fund({ name: 'Acme Income Fund', durationYears: 4.2, durationFromFilingYears: 2.6, floatingPct: 40, foreignPctByCurrency: 4, mix: mix({ usPct: 3, foreignPct: 97 }) });
  it('off: the facts as they are', () => { expect(factsForPlacement(f, p)).toEqual(f); });
  it('on: the duration from the filing, and the mix by currency', () => {
    expect(factsForPlacement(f, { ...p, bondDurationFromFiling: true })).toMatchObject({ durationYears: 2.6, mix: { foreignPct: 97, usPct: 3 } });
    expect(factsForPlacement(f, { ...p, securitizedByCurrency: true })).toMatchObject({ durationYears: 4.2, mix: { foreignPct: 4, usPct: 96 } });
  });
  it('on, with no reading on file (a profile built before): the facts as they are', () => {
    const g = { ...f, durationFromFilingYears: null, foreignPctByCurrency: null };
    expect(factsForPlacement(g, ON)).toEqual(g);
  });
});

describe('the parts through the placement (assignPeerGroup), each off and on', () => {
  it('a fund that reads intermediate without the rule reads short from its filing, and says why', () => {
    const f = fund({ name: 'Acme Income Fund', durationYears: 4.2, durationFromFilingYears: 2.6, floatingPct: 40, govtPct: 30, corpPct: 50, plusSectorPct: 5 });
    expect(assignPeerGroup(f, p)).toMatchObject({ code: 'BOND_CORE', reason: '95% bonds: a mix of government, corporate and securitized bonds, 5% in the "plus" sectors; estimated duration 4.2 years' });
    expect(assignPeerGroup(f, { ...p, bondDurationFromFiling: true })).toMatchObject({ code: 'BOND_SHORT', reason: '95% bonds: estimated duration 2.6 years, counting its floating-rate bonds (40% of its bonds) at a quarter year, the time to their next rate reset' });
    expect(assignPeerGroup({ ...f, floatingPct: 0 }, { ...p, bondDurationFromFiling: true }).reason).toBe('95% bonds: estimated duration 2.6 years');
  });
  it('an offshore vehicle\'s dollar securitizations are not foreign bonds', () => {
    const f = fund({ name: 'Acme Securitized Income Fund', durationYears: 3.0, mix: mix({ usPct: 3, foreignPct: 97 }), foreignPctByCurrency: 4 });
    expect(assignPeerGroup(f, p)).toMatchObject({ code: 'BOND_INTL', reason: '97% foreign issuers' });
    expect(assignPeerGroup(f, { ...p, securitizedByCurrency: true })).toMatchObject({ code: 'BOND_SHORT', reason: '95% bonds: estimated duration 3.0 years' });
    expect(assignPeerGroup({ ...f, foreignPctByCurrency: 80 }, { ...p, securitizedByCurrency: true })).toMatchObject({ code: 'BOND_INTL', reason: '80% foreign issuers (securitized bonds counted by their currency)' });
    expect(assignPeerGroup({ ...f, foreignPctByCurrency: null, mix: mix({ usPct: 20, foreignPct: 80 }) }, { ...p, securitizedByCurrency: true })).toMatchObject({ code: 'BOND_INTL', reason: '80% foreign issuers' });
  });
  it('a corporate fund goes multisector first only by its own name or its high-yield share over the published corporate funds\' 35%', () => {
    const f = fund({ name: 'Acme Income Fund', durationYears: 6.0, govtPct: 10, corpPct: 75, plusSectorPct: 38, highYieldPct: 20 });
    expect(assignPeerGroup(f, p)).toMatchObject({ code: 'BOND_CORPORATE', reason: '95% bonds: 75% of bonds are corporate bonds; estimated duration 6.0 years' });
    expect(assignPeerGroup(f, { ...p, bondMultisectorFirst: true })).toEqual(assignPeerGroup(f, p));
    const hy = { ...f, highYieldPct: 40 };
    expect(assignPeerGroup(hy, p).code).toBe('BOND_CORPORATE');
    expect(assignPeerGroup(hy, { ...p, bondMultisectorFirst: true })).toMatchObject({ code: 'BOND_MULTISECTOR', reason: '95% bonds: 38% of bonds in the "plus" sectors and 40% in bank loans or high-coupon corporates (multisector at 30% or 15%); estimated duration 6.0 years; 75% of its bonds are corporate bonds, but 40% are bank loans or high-coupon corporates (used here as a stand-in for below-investment-grade bonds), and a corporate bond fund holds less than 35% of those' });
    expect(assignPeerGroup({ ...hy, highYieldPct: 35 }, { ...p, bondMultisectorFirst: true }).code).toBe('BOND_MULTISECTOR');
    expect(assignPeerGroup({ ...hy, name: 'Acme Core Plus Bond Fund' }, { ...p, bondMultisectorFirst: true }).code).toBe('BOND_CORPORATE');
    const named = fund({ name: 'Acme Strategic Income Fund', durationYears: 6.0, govtPct: 10, corpPct: 70, plusSectorPct: 10, highYieldPct: 5 });
    expect(assignPeerGroup(named, p).code).toBe('BOND_CORPORATE');
    expect(assignPeerGroup(named, { ...p, bondMultisectorFirst: true })).toMatchObject({ code: 'BOND_MULTISECTOR', reason: '95% bonds: multisector by its own name, 10% of bonds in the "plus" sectors; estimated duration 6.0 years; 70% of its bonds are corporate bonds, but its own name says it ranges across bond sectors' });
    const plain = fund({ name: 'Acme Income Fund', durationYears: 6.0, govtPct: 10, corpPct: 40, plusSectorPct: 38, highYieldPct: 20 });
    expect(assignPeerGroup(plain, { ...p, bondMultisectorFirst: true })).toEqual(assignPeerGroup(plain, p));
  });
  it('whatever its estimated duration, a fund multisector by its own name or by the published 35% line; the program\'s own 30% and 15% lines keep the range', () => {
    const short = fund({ name: 'Acme Income Fund', durationYears: 2.5, govtPct: 10, corpPct: 40, plusSectorPct: 40, highYieldPct: 40 });
    expect(assignPeerGroup(short, p)).toMatchObject({ code: 'BOND_SHORT', reason: '95% bonds: estimated duration 2.5 years' });
    expect(assignPeerGroup(short, { ...p, bondMultisectorFirst: true })).toMatchObject({ code: 'BOND_MULTISECTOR', reason: '95% bonds: 40% of bonds in the "plus" sectors and 40% in bank loans or high-coupon corporates (multisector at 30% or 15%); estimated duration 2.5 years; 40% of its bonds are bank loans or high-coupon corporates (used here as a stand-in for below-investment-grade bonds), at or over the 35% where a multi-sector fund begins, so it is ranked with the multisector funds whatever its duration' });
    expect(assignPeerGroup({ ...short, durationYears: 8 }, { ...p, bondMultisectorFirst: true }).code).toBe('BOND_MULTISECTOR');
    expect(assignPeerGroup({ ...short, name: 'Acme Short-Term Income Fund' }, { ...p, bondMultisectorFirst: true }).code).toBe('BOND_SHORT');
    const named = { ...short, name: 'Acme Multi-Sector Income Fund', plusSectorPct: 20, highYieldPct: 10 };
    expect(assignPeerGroup(named, { ...p, bondMultisectorFirst: true })).toMatchObject({ code: 'BOND_MULTISECTOR', reason: '95% bonds: multisector by its own name, 20% of bonds in the "plus" sectors; estimated duration 2.5 years; its own name says it ranges across bond sectors, so it is ranked with the multisector funds whatever its duration' });
    expect(assignPeerGroup({ ...short, highYieldPct: 20 }, { ...p, bondMultisectorFirst: true }).code).toBe('BOND_SHORT');
    const tips = fund({ name: 'Inflation Protected Fund', durationYears: 8, govtPct: 40, corpPct: 3, plusSectorPct: 54, highYieldPct: 0 });
    expect(assignPeerGroup(tips, { ...p, bondMultisectorFirst: true }).code).toBe('BOND_LONG');
    expect(assignPeerGroup({ ...short, corpPct: 80, plusSectorPct: 40, highYieldPct: 10 }, { ...p, bondMultisectorFirst: true }).code).toBe('BOND_SHORT');
    expect(assignPeerGroup({ ...short, corpPct: 80 }, { ...p, bondMultisectorFirst: true }).reason).toBe('95% bonds: 40% of bonds in the "plus" sectors and 40% in bank loans or high-coupon corporates (multisector at 30% or 15%); estimated duration 2.5 years; 80% of its bonds are corporate bonds, but 40% are bank loans or high-coupon corporates (used here as a stand-in for below-investment-grade bonds), and a corporate bond fund holds less than 35% of those, so it is ranked with the multisector funds whatever its duration');
  });
  it('a fund whose report holds interest-rate derivatives is short-term by the estimate only where its plain estimate is 3.5 years or less, with those parts on', () => {
    const f = fund({ name: 'Acme Securitized Bond Fund', durationYears: 4.6, durationFromFilingYears: 3.4, floatingPct: 16, rateDerivCount: 6, govtPct: 30, corpPct: 21, plusSectorPct: 5, highYieldPct: 2 });
    expect(assignPeerGroup(f, p).code).toBe('BOND_CORE');
    expect(assignPeerGroup({ ...f, rateDerivCount: 0 }, { ...p, bondDurationFromFiling: true }).code).toBe('BOND_SHORT');
    expect(assignPeerGroup(f, { ...p, bondDurationFromFiling: true })).toMatchObject({ code: 'BOND_CORE', reason: '95% bonds: a mix of government, corporate and securitized bonds, 5% in the "plus" sectors; estimated duration 3.4 years, counting its floating-rate bonds (16% of its bonds) at a quarter year, the time to their next rate reset, but its report holds interest-rate futures or swaps, which the estimate cannot see: short-term only at 3.5 years or less on the plain estimate (4.6 years)' });
    const anchored = withBondLines({ ...p, bondDurationLines: 'anchored' }, { shortMax: 4.4, longMin: 7.4, corporateLongMin: 8.9 });
    const g = { ...f, durationYears: 4.0, durationFromFilingYears: 3.7 };
    expect(assignPeerGroup({ ...g, rateDerivCount: 0 }, anchored).code).toBe('BOND_SHORT');
    expect(assignPeerGroup(g, anchored).code).toBe('BOND_CORE');
    expect(assignPeerGroup({ ...g, durationYears: 3.0, durationFromFilingYears: 3.0 }, anchored).code).toBe('BOND_SHORT');
    expect(assignPeerGroup({ ...g, name: 'Acme Short-Term Bond Fund' }, anchored).code).toBe('BOND_SHORT');
    expect(assignPeerGroup({ ...f, durationYears: 3.2 }, p)).toEqual(assignPeerGroup({ ...f, durationYears: 3.2, rateDerivCount: 0 }, p));
  });
  it('the 40% line takes a fund under the stock funds\' 60% only when its own name or index says it invests abroad', () => {
    const f = fund({ name: 'Acme Income Fund', durationYears: 6.0, govtPct: 20, corpPct: 30, plusSectorPct: 35, highYieldPct: 5, mix: mix({ usPct: 54, foreignPct: 46 }) });
    expect(assignPeerGroup(f, p).code).toBe('BOND_MULTISECTOR');
    expect(assignPeerGroup(f, { ...p, globalBondLine: true }).code).toBe('BOND_MULTISECTOR');
    const g = { ...f, name: 'Acme Global Income Fund' };
    expect(assignPeerGroup(g, p).code).toBe('BOND_MULTISECTOR');
    expect(assignPeerGroup(g, { ...p, globalBondLine: true })).toMatchObject({ code: 'BOND_INTL', reason: '46% foreign issuers and its name or index says it invests abroad: international and global bonds at 40% or more, the line for global bond funds' });
    expect(assignPeerGroup({ ...g, mix: mix({ usPct: 60.1, foreignPct: 39.9 }) }, { ...p, globalBondLine: true }).code).toBe('BOND_MULTISECTOR');
    expect(assignPeerGroup({ ...f, mix: mix({ usPct: 35, foreignPct: 65 }) }, { ...p, globalBondLine: true })).toMatchObject({ code: 'BOND_INTL', reason: '65% foreign issuers' });
    expect(assignPeerGroup({ ...f, name: 'Global X Intermediate Bond ETF' }, { ...p, globalBondLine: true }).code).toBe('BOND_MULTISECTOR');
    expect(assignPeerGroup({ ...f, name: 'Global X Global Bond ETF' }, { ...p, globalBondLine: true }).code).toBe('BOND_INTL');
    const idx = fund({ name: 'Acme Global Aggregate Bond Index Fund', isIndex: true, indexTracked: 'Bloomberg U.S. Aggregate Bond Index', durationYears: 6.5, mix: mix({ usPct: 55, foreignPct: 45 }) });
    expect(assignPeerGroup(idx, p)).toMatchObject({ code: 'BOND_CORE', rule: 'index' });
    expect(assignPeerGroup(idx, { ...p, globalBondLine: true })).toMatchObject({ code: 'BOND_INTL', reason: 'Index fund tracking "Bloomberg U.S. Aggregate Bond Index", which reads as intermediate core bonds, but 45% of its holdings are foreign issuers: international and global bonds; the global bond line is 40% foreign issuers' });
  });
  it('with anchored lines, a corporate fund is long-term only from its own line, 150% of the core funds', () => {
    const anchored = withBondLines({ ...p, bondDurationLines: 'anchored' }, { shortMax: 4.4, longMin: 7.4, corporateLongMin: 8.9 });
    const corp = fund({ name: 'Acme Corporate Income Fund', durationYears: 8.0, govtPct: 2, corpPct: 90, plusSectorPct: 3, highYieldPct: 2 });
    expect(assignPeerGroup(corp, anchored)).toMatchObject({ code: 'BOND_CORPORATE', reason: '95% bonds: 90% of bonds are corporate bonds; estimated duration 8.0 years, under the corporate bond funds\' own long-term line of 8.9 years' });
    expect(assignPeerGroup({ ...corp, durationYears: 9.2 }, anchored).code).toBe('BOND_LONG');
    expect(assignPeerGroup({ ...corp, corpPct: 40 }, anchored).code).toBe('BOND_LONG');
    expect(assignPeerGroup({ ...corp, name: 'Acme Long-Term Corporate Fund' }, anchored).code).toBe('BOND_LONG');
    expect(assignPeerGroup(corp, p)).toMatchObject({ code: 'BOND_LONG', reason: '95% bonds: estimated duration 8.0 years' });
  });
  it('all off: the new readings change no fund', () => {
    const funds: Array<Partial<FundFacts>> = [
      { name: 'Acme Income Fund', durationYears: 4.2, durationFromFilingYears: 2.6, floatingPct: 40, govtPct: 30, corpPct: 50, plusSectorPct: 5 },
      { name: 'Acme Securitized Income Fund', durationYears: 3.0, mix: mix({ usPct: 3, foreignPct: 97 }), foreignPctByCurrency: 4 },
      { name: 'Acme Long Corporate Fund', durationYears: 7.3, durationFromFilingYears: 6.9, corpPct: 92 },
    ];
    for (const o of funds) {
      const bare = { ...fund(o), durationFromFilingYears: undefined, floatingPct: undefined, foreignPctByCurrency: undefined };
      expect(assignPeerGroup(fund(o), p), String(o.name)).toEqual(assignPeerGroup(bare, p));
      expect(bondGroup(fund(o), p), String(o.name)).toEqual(bondGroup(bare, p));
    }
  });
});

describe('the duration lines anchored on public core bond index funds (75% and 125%, the published rule)', () => {
  const A = { core: ['AGG', 'BND'], short: ['BSV'], long: ['BLV'] };
  const FB = { shortMax: 3.5, longMin: 7, corporateLongMin: null, source: "the settings' lines (no run has anchored lines yet)" };
  const r = (ticker: string, years: number, as_of = '2026-09-30') => ({ ticker, years, as_of });
  it('the lines from the core funds\' average; each anchor reads its own range; halfway between the sets told beside them', () => {
    const l = bondLinesFrom([r('AGG', 6.0), r('BND', 6.2), r('BSV', 2.7), r('BLV', 13.5)], A, { asOf: '2026-11-30', fallback: FB, reading: 'plain' });
    expect(l).toMatchObject({ shortMax: 4.6, longMin: 7.6, corporateLongMin: 9.1, anchored: true, reading: 'plain', means: { core: 6.1, short: 2.7, long: 13.5 }, halfway: { shortMax: 4.4, longMin: 9.8 } });
    expect(l.why).toBe('anchored on index funds of the Bloomberg U.S. Aggregate, read from each fund\'s latest report: their estimated duration averages 6.1 years; short-term at or under 4.6 and long-term at or over 7.6 years, 75% and 125% of it, and corporate bond funds long-term at or over 9.1 years, 150% of it; the short-term funds average 2.7 and the long-term funds 13.5, each in its own range; halfway between the sets would give 4.4 and 9.8 (not used) (AGG 6.0 (report of 2026-09-30), BND 6.2 (report of 2026-09-30), BSV 2.7 (report of 2026-09-30), BLV 13.5 (report of 2026-09-30)); the short-term set rests on one fund (BSV); the long-term set rests on one fund (BLV)');
  });
  it('no line moves when an anchor would not read its own range, a set is not read, or the readings are out of order', () => {
    expect(bondLinesFrom([r('AGG', 6.0), r('BND', 6.2), r('BSV', 4.8), r('BLV', 13.5)], A, { asOf: '2026-11-30', fallback: FB, reading: 'plain' })).toMatchObject({ shortMax: 3.5, longMin: 7, anchored: false });
    expect(bondLinesFrom([r('AGG', 6.0), r('BND', 6.2), r('BSV', 2.7)], A, { asOf: '2026-11-30', fallback: FB, reading: 'plain' }).why).toMatch(/^not moved: no reading for the long-term set \(BLV\); kept the settings' lines/);
    expect(bondLinesFrom([r('AGG', 6.0), r('BND', 6.2), r('BSV', 7.0), r('BLV', 13.5)], A, { asOf: '2026-11-30', fallback: FB, reading: 'plain' }).why).toMatch(/^not moved: the anchor readings are out of order/);
  });
  it('a reading more than twelve months old is not read', () => {
    const l = bondLinesFrom([r('AGG', 6.0, '2025-09-30'), r('BND', 6.2), r('BSV', 2.7), r('BLV', 13.5)], A, { asOf: '2026-11-30', fallback: FB, reading: 'plain' });
    expect(l).toMatchObject({ shortMax: 4.7, longMin: 7.8, anchored: true });
    expect(l.notes).toContain('AGG not read (its report of 2025-09-30 is older than twelve months)');
  });
  it('the lines last recorded by a run in effect on the same reading stay when the anchors set none', () => {
    const rows = [{ run_id: 52, lines: { short_max: 4.4, long_min: 7.2, anchored: true, reading: 'from-filing' } }, { run_id: 51, lines: { short_max: 4.6, long_min: 7.6, corporate_long_min: 9.1, anchored: true, reading: 'plain' } }];
    expect(lastAnchoredBondLines(rows, p, 'plain')).toEqual({ shortMax: 4.6, longMin: 7.6, corporateLongMin: 9.1, source: 'the lines of peer run 51, the last run whose taxable duration lines were anchored on this reading' });
    expect(lastAnchoredBondLines(rows, p, 'from-filing')).toEqual({ shortMax: 4.4, longMin: 7.2, corporateLongMin: null, source: 'the lines of peer run 52, the last run whose taxable duration lines were anchored on this reading' });
    expect(lastAnchoredBondLines([], p, 'plain')).toEqual({ shortMax: 3.5, longMin: 7, corporateLongMin: null, source: "the settings' lines (no run has anchored lines on this reading yet)" });
  });
  it('withBondLines sets the lines the placement reads, the corporate funds\' own one too (none: the long line)', () => {
    expect(withBondLines(p, { shortMax: 4.6, longMin: 7.6, corporateLongMin: 9.1 })).toMatchObject({ bondDurationShortMax: 4.6, bondDurationLongMin: 7.6, bondCorporateDurationLongMin: 9.1 });
    expect(withBondLines(p, { shortMax: 4.6, longMin: 7.6 })).toMatchObject({ bondDurationShortMax: 4.6, bondDurationLongMin: 7.6, bondCorporateDurationLongMin: null });
  });
  it('fixed (the default): nothing is read; anchored: the anchors\' duration on the reading in use, tickers only', async () => {
    const calls: Array<{ sql: string; params: unknown[] }> = [];
    const db = { query: async (sql: string, params: unknown[] = []) => { calls.push({ sql, params }); return { rows: /AS years/.test(sql) ? [r('AGG', 6.0), r('BND', 6.2), r('BSV', 2.7), r('BLV', 13.5)] : [], rowCount: 0 }; } };
    const fixed = await measureBondLines(db as never, p, '2026-11-30');
    expect(calls).toHaveLength(0);
    expect(fixed).toMatchObject({ shortMax: 3.5, longMin: 7, anchored: false, why: 'fixed by the setting peers.bondDurationLines: short-term at or under 3.5, long-term at or over 7 years of estimated duration' });
    const a = await measureBondLines(db as never, { ...p, bondDurationLines: 'anchored', bondDurationAnchors: A }, '2026-11-30');
    expect(a).toMatchObject({ shortMax: 4.6, longMin: 7.6, anchored: true, reading: 'plain' });
    expect(calls[0]!.sql).toContain('p.duration_years AS years');
    expect(calls[0]!.params).toEqual([['AGG', 'BND', 'BSV', 'BLV']]);
    calls.length = 0;
    await measureBondLines(db as never, { ...p, bondDurationLines: 'anchored', bondDurationAnchors: A, bondDurationFromFiling: true }, '2026-11-30');
    expect(calls[0]!.sql).toContain('COALESCE(p.duration_from_filing_years, p.duration_years) AS years');
  });
});

