import { describe, it, expect } from 'vitest';
import { parseInstance, extractTsr, classIdOf, decodeEntities, withoutAmount, withoutFootnote } from '../src/ingest/tsr.js';
import { chooseSource, trailingWindow } from '../src/data/returns.js';
import { monthlyReturnsFromPrices } from '../src/vendors/types.js';
import { indexMember, indexLabel } from '../src/ingest/riskreturn.js';

const INSTANCE = `<?xml version="1.0"?>
<xbrl xmlns="http://www.xbrl.org/2003/instance" xmlns:oef="http://xbrl.sec.gov/oef/2024" xmlns:dei="http://xbrl.sec.gov/dei/2024" xmlns:xbrldi="http://xbrl.org/2006/xbrldi" xmlns:us-gaap="http://fasb.org/us-gaap/2024">
  <context id="c1"><entity><identifier scheme="http://www.sec.gov/CIK">0001112996</identifier><segment><xbrldi:explicitMember dimension="oef:ClassAxis">aimcst:C000084424Member</xbrldi:explicitMember></segment></entity><period><startDate>2025-09-01</startDate><endDate>2026-08-31</endDate></period></context>
  <context id="c1i"><entity><identifier scheme="http://www.sec.gov/CIK">0001112996</identifier><segment><xbrldi:explicitMember dimension="oef:ClassAxis">aimcst:C000084424Member</xbrldi:explicitMember></segment></entity><period><instant>2026-08-31</instant></period></context>
  <context id="cb"><entity><identifier scheme="http://www.sec.gov/CIK">0001112996</identifier><segment><xbrldi:explicitMember dimension="oef:BroadBasedIndexAxis">us-gaap:StandardPoors500IndexMember</xbrldi:explicitMember></segment></entity><period><startDate>2025-09-01</startDate><endDate>2026-08-31</endDate></period></context>
  <context id="ca"><entity><identifier scheme="http://www.sec.gov/CIK">0001112996</identifier><segment><xbrldi:explicitMember dimension="oef:AdditionalIndexAxis">aimcst:Russell1000GrowthIndexMember</xbrldi:explicitMember></segment></entity><period><startDate>2025-09-01</startDate><endDate>2026-08-31</endDate></period></context>
  <oef:FundName contextRef="c1"
     id="f1">Invesco American Franchise Fund</oef:FundName>
  <oef:ClassName contextRef="c1">Class A</oef:ClassName>
  <dei:TradingSymbol contextRef="c1">vafax</dei:TradingSymbol>
  <oef:ExpenseRatioPct contextRef="c1" unitRef="pure" decimals="4">0.0093</oef:ExpenseRatioPct>
  <us-gaap:AssetsNet contextRef="c1i" unitRef="usd" decimals="0">17461828571</us-gaap:AssetsNet>
  <oef:HoldingsCount contextRef="c1i" unitRef="pure">52</oef:HoldingsCount>
  <oef:LineGraphAndTableMeasureName contextRef="c1">Invesco American Franchise Fund (Class A) &#x2014;including sales charge</oef:LineGraphAndTableMeasureName>
  <oef:LineGraphAndTableMeasureName contextRef="ca">Russell 1000&#xae; Growth Index</oef:LineGraphAndTableMeasureName>
  <oef:LineGraphAndTableMeasureName contextRef="cb">S&amp;P 500&#xae; Index</oef:LineGraphAndTableMeasureName>
  <oef:MaterialFundChngTextBlock contextRef="c1">&lt;div&gt;The Fund changed its name.&lt;/div&gt;</oef:MaterialFundChngTextBlock>
</xbrl>`;

describe('tailored shareholder report parsing', () => {
  it('parses contexts and facts in document order', () => {
    const { contexts, facts } = parseInstance(INSTANCE);
    expect(contexts.get('c1')!.dims['oef:ClassAxis']).toBe('aimcst:C000084424Member');
    expect(contexts.get('c1i')!.instant).toBe('2026-08-31');
    expect(facts.map((f) => f.name).slice(0, 3)).toEqual(['oef:FundName', 'oef:ClassName', 'dei:TradingSymbol']);
    expect(classIdOf('aimcst:C000084424Member')).toBe('C000084424');
    expect(decodeEntities('S&amp;P 500&#xae; Index')).toBe('S&P 500 Index');
  });
  it('links index names to the class that precedes them and reads the statistics', () => {
    const classes = extractTsr(INSTANCE);
    expect(classes).toHaveLength(1);
    const c = classes[0]!;
    expect(c.classId).toBe('C000084424');
    expect(c.ticker).toBe('VAFAX');
    expect(c.expenseRatio).toBe(0.0093);
    expect(c.netAssets).toBe(17461828571);
    expect(c.holdingsCount).toBe(52);
    expect(c.periodEnd).toBe('2026-08-31');
    expect(c.broadIndexes).toEqual(['S&P 500 Index']);
    expect(c.additionalIndexes).toEqual(['Russell 1000 Growth Index']);
    expect(c.materialChanges).toBe(true);
    expect(c.materialChangeText).toContain('changed its name');
  });
  it('takes the period of the expense ratio, not the first date of the file: some reports begin with the points of the growth chart', () => {
    const chart = (year: number) => `<context id="p${year}"><entity><segment><xbrldi:explicitMember dimension="oef:ClassAxis">aimcst:C000084424Member</xbrldi:explicitMember></segment></entity><period><startDate>2016-08-31</startDate><endDate>${year}-08-31</endDate></period></context>`;
    const points = [2016, 2017, 2027].map((y) => `<oef:AccmVal contextRef="p${y}">10000</oef:AccmVal>`).join('');
    const withChart = INSTANCE.replace('  <oef:FundName', () => `${[2016, 2017, 2027].map(chart).join('')}${points}<oef:FundName`);
    expect(extractTsr(withChart)[0]!.periodEnd).toBe('2026-08-31');
    // no expense ratio and no assets: the last of all dates
    const bare = withChart.replace(/<oef:ExpenseRatioPct[\s\S]*?<\/oef:ExpenseRatioPct>/, '').replace(/<us-gaap:AssetsNet[\s\S]*?<\/us-gaap:AssetsNet>/, '').replace(/2027/g, '2018');
    expect(extractTsr(bare)[0]!.periodEnd).toBe('2026-08-31');
  });
  it("leaves out the fund's own name tagged as an index, and reads a doubly coded ampersand", () => {
    const own = INSTANCE.replace('Russell 1000&#xae; Growth Index', 'Invesco American Franchise Fund').replace('S&amp;P 500&#xae; Index', 'S&amp;amp;P 500 Index');
    const c = extractTsr(own)[0]!;
    expect(c.additionalIndexes).toEqual([]);
    expect(c.broadIndexes).toEqual(['S&P 500 Index']);
  });
  it('cuts the amount of the growth chart from an index name, and no dollar sign that belongs to the name', () => {
    expect(withoutAmount('Made-up 2000 Index ($27,269)')).toBe('Made-up 2000 Index');
    expect(withoutAmount('Made-up 2000 Index $27,269')).toBe('Made-up 2000 Index');
    expect(withoutAmount('Made-up 1000 Index $3,295,200')).toBe('Made-up 1000 Index');
    expect(withoutAmount('Made-up World Index (Net) ($18,193)')).toBe('Made-up World Index (Net)');
    expect(withoutAmount('$40,742 Made-up 500 Index')).toBe('Made-up 500 Index');
    expect(withoutAmount('50% Made-up 500 Index, 50% Made-up Bond Index ($19,465)')).toBe('50% Made-up 500 Index, 50% Made-up Bond Index');
    expect(withoutAmount('$10,000')).toBe('');
    for (const kept of ['Made-up $ Liquid High Yield Index', 'Made-up World Index (in U.S.$)', 'Made-up Global ex-USD >$1B: Corporate Bond Index', 'Made-up Technology (excluding >$100B Market Cap) Index', 'Made-up 2000 Index', 'Made-up 100% Hedged to U.S.$ Index', 'Made-up 1-3 Year Bond Index'])
      expect(withoutAmount(kept)).toBe(kept);
    const withAmounts = INSTANCE.replace('Russell 1000&#xae; Growth Index', 'Russell 1000&#xae; Growth Index ($47,382)').replace('S&amp;P 500&#xae; Index', '$40,742 S&amp;P 500&#xae; Index');
    const c = extractTsr(withAmounts)[0]!;
    expect(c.additionalIndexes).toEqual(['Russell 1000 Growth Index']);
    expect(c.broadIndexes).toEqual(['S&P 500 Index']);
  });
});

describe('the number of a footnote stuck to an index name', () => {
  it('is cut; a number that belongs to the name stays', () => {
    for (const [found, name] of [['Linked Index1', 'Linked Index'], ['S&P 500 Index2', 'S&P 500 Index'], ['MSCI World Index - net2', 'MSCI World Index - net'], ['Blended Benchmark1', 'Blended Benchmark'], ['Russell 2000', 'Russell 2000'], ['Made-up Bond Index 5', 'Made-up Bond Index 5'], ['Made-up BBB1', 'Made-up BBB1']] as const) expect(withoutFootnote(found)).toBe(name);
    expect(extractTsr(INSTANCE.replace('S&amp;P 500&#xae; Index', 'S&amp;P 500&#xae; Index2'))[0]!.broadIndexes).toEqual(['S&P 500 Index']);
  });
});

describe('prospectus index members', () => {
  it('recognizes index members and ignores after-tax lines', () => {
    expect(indexMember('Class=C1;PerformanceMeasure=SP500Index;')).toBe('SP500Index');
    expect(indexMember('Class=C1;PerformanceMeasure=AfterTaxesOnDistributions;')).toBeNull();
    expect(indexMember('Class=C1;PerformanceMeasure=ReturnBeforeTaxes;')).toBeNull();
    expect(indexMember('Class=C1;')).toBeNull();
    expect(indexLabel('BloombergUSAggregateBondIndex', null)).toBe('Bloomberg US Aggregate Bond Index');
    expect(indexLabel('SP500Index', 'S&P 500 Index [Member]')).toBe('S&P 500 Index');
    expect(indexLabel('Russell1000GrowthIndexMember', null)).toBe('Russell 1000 Growth Index');
    expect(indexLabel('Russell3000Index', 'Russell 3000&#174;&#160;Index [Member]')).toBe('Russell 3000 Index');
    expect(indexLabel('AcmeIndex', 'Acme&#8482; Index&#160;[Member]')).toBe('Acme Index');
  });
});

describe('return series selection', () => {
  it('uses the SEC figure where there is one and the vendor figure where there is none', () => {
    const rows = [
      { month: '2026-01-01', ret: 0.01, source: 'nport' },
      { month: '2026-01-01', ret: 0.011, source: 'tiingo' },
      { month: '2026-02-01', ret: -0.02, source: 'nport' },
      { month: '2025-12-01', ret: 0.005, source: 'extended' },
    ];
    const pref = chooseSource(rows, { preferVendor: true });
    expect(pref.map((p) => [p.month, p.ret, p.source])).toEqual([['2025-12-01', 0.005, 'extended'], ['2026-01-01', 0.01, 'nport'], ['2026-02-01', -0.02, 'nport']]);
    expect(chooseSource([...rows, { month: '2026-03-01', ret: 0.004, source: 'tiingo' }], { preferVendor: true }).at(-1)).toEqual({ month: '2026-03-01', ret: 0.004, source: 'tiingo' });
    const np = chooseSource(rows, { preferVendor: false });
    expect(np.find((p) => p.month === '2026-01-01')!.source).toBe('nport');
  });
  it('returns a trailing window only when every month is present', () => {
    const s = [
      { month: '2026-01-01', ret: 0.01, source: 'nport' },
      { month: '2026-02-01', ret: 0.01, source: 'nport' },
      { month: '2026-04-01', ret: 0.01, source: 'nport' },
      { month: '2026-05-01', ret: 0.01, source: 'nport' },
    ];
    expect(trailingWindow(s, '2026-05-01', 2)!.length).toBe(2);
    expect(trailingWindow(s, '2026-05-01', 3)).toBeNull();
    expect(trailingWindow(s, '2026-03-01', 1)).toBeNull();
  });
  it('builds month-end returns from adjusted closes', () => {
    const prices = [
      { date: '2026-01-15', close: 100, adjClose: 100, volume: null },
      { date: '2026-01-30', close: 102, adjClose: 102, volume: null },
      { date: '2026-02-27', close: 104.04, adjClose: 104.04, volume: null },
      { date: '2026-04-30', close: 110, adjClose: 110, volume: null },
    ];
    const m = monthlyReturnsFromPrices(prices);
    expect(m).toEqual([{ month: '2026-02-01', ret: 0.02 }]);
  });
});
