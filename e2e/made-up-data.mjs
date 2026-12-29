// Invented fund companies, funds and figures, for the made-up server and for the real one with made-up rows. No fund here
// is a real one. The peer groups and their benchmarks are the program's own.

/** The same numbers on every run. */
function dice(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const round = (n, places) => Number(n.toFixed(places));

const COMPANIES = ['Alder Creek', 'Bramble Hill', 'Copper Lantern', 'Dunmore Quay', 'Ember Valley', 'Foxglove Row', 'Granite Harbor', 'Hollow Pine'];
/** code, name, kind, benchmark (code, name, ticker), typical yearly return, typical cost, words in a fund's name, index fund's index, asset class */
const GROUPS = [
  ['US_LARGE_BLEND', 'U.S. large company, blend', 'U.S. stocks', ['US_LARGE_BLEND', 'U.S. large company stocks', 'IVV'], 0.112, 0.0062, 'Large Company', 'Example Large 500 Index', 'equity'],
  ['US_LARGE_GROWTH', 'U.S. large company, growth', 'U.S. stocks', ['US_LARGE_GROWTH', 'U.S. large company growth stocks', 'IVW'], 0.128, 0.0071, 'Growth', 'Example Large Growth Index', 'equity'],
  ['US_LARGE_VALUE', 'U.S. large company, value', 'U.S. stocks', ['US_LARGE_VALUE', 'U.S. large company value stocks', 'IVE'], 0.094, 0.0068, 'Equity Income', 'Example Large Value Index', 'equity'],
  ['US_MID_BLEND', 'U.S. mid-size company, blend', 'U.S. stocks', ['US_MID_BLEND', 'U.S. mid-size company stocks', 'IJH'], 0.096, 0.0079, 'Mid Company', 'Example Mid 400 Index', 'equity'],
  ['US_SMALL_BLEND', 'U.S. small company, blend', 'U.S. stocks', ['US_SMALL_BLEND', 'U.S. small company stocks', 'IJR'], 0.083, 0.0088, 'Small Company', 'Example Small 600 Index', 'equity'],
  ['INTL_LARGE_BLEND', 'International large company, blend', 'Foreign stocks', ['INTL_DEVELOPED', 'Developed-market stocks outside the U.S.', 'EFA'], 0.071, 0.0083, 'International', 'Example World ex-U.S. Index', 'equity'],
  ['EMERGING', 'Emerging-market stocks', 'Foreign stocks', ['EMERGING', 'Emerging-market stocks', 'EEM'], 0.058, 0.0102, 'Emerging Markets', 'Example Emerging Index', 'equity'],
  ['REAL_ESTATE', 'Real estate securities', 'Sector stocks', ['REAL_ESTATE', 'U.S. real estate securities', 'IYR'], 0.049, 0.0091, 'Real Estate', 'Example Realty Index', 'real_assets'],
  ['BOND_CORE', 'Intermediate core bonds', 'Bonds', ['US_AGG_BOND', 'U.S. investment-grade bonds', 'AGG'], 0.031, 0.0048, 'Core Bond', 'Example U.S. Bond Index', 'fixed_income'],
  ['BOND_TIPS', 'Inflation-protected bonds', 'Bonds', ['US_TIPS', 'Inflation-protected U.S. bonds', 'TIP'], 0.028, 0.0046, 'Inflation Bond', 'Example Inflation Bond Index', 'fixed_income'],
  ['BOND_HIGH_YIELD', 'High-yield bonds', 'Bonds', ['US_HIGH_YIELD', 'U.S. high-yield bonds', 'HYG'], 0.052, 0.0074, 'High Income', 'Example High Yield Index', 'fixed_income'],
  ['MONEY_MARKET', 'Money market funds', 'Cash', ['CASH', 'Cash and Treasury bills', 'BIL'], 0.043, 0.0031, 'Government Money Market', '', 'cash'],
  ['TDF_2035', 'Target-date 2035', 'Target-date', ['BALANCED_60_40', 'Balanced 60/40 stocks and bonds', 'AOR'], 0.079, 0.0057, 'Retirement 2035', '', 'target_date'],
  ['TDF_2050', 'Target-date 2050', 'Target-date', ['BALANCED_80_20', 'Growth 80/20 stocks and bonds', 'AOA'], 0.092, 0.0059, 'Retirement 2050', '', 'target_date'],
];
const PEOPLE = ['Pat Example', 'Robin Sample', 'Sam Placeholder', 'Jordan Specimen', 'Casey Mockup', 'Alex Trial', 'Morgan Dummy', 'Riley Testcase'];

const letters = (n) => { let s = ''; for (let i = 0; i < 3; i += 1) { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26); } return s; };

function makeFunds() {
  const roll = dice(20260930);
  const all = [];
  let n = 40, indexFunds = 0;
  for (const g of GROUPS) {
    for (const [ci, company] of COMPANIES.entries()) {
      const isIndex = g[7] !== '' && ci < 3;
      const cash = g[2] === 'Cash';
      const target = g[2] === 'Target-date';
      const skill = (roll() - 0.5) * (cash ? 0.004 : 0.05);
      const series = `S9${String(100000 + all.length).slice(-6)}`;
      const name = isIndex ? `${company} ${g[7].replace('Example ', '')} Fund` : `${company} ${g[6]} Fund`;
      const months = ci === 7 ? 28 : 72 + Math.floor(roll() * 48);
      const monthly = Array.from({ length: months }, (_, i) => round((g[4] + (isIndex ? 0 : skill)) / 12 + (roll() - 0.5) * (cash ? 0.0004 : g[2] === 'Bonds' ? 0.018 : 0.062), 5));
      // an index fund's yearly distance from its index before costs, in percentage points
      const trails = round(0.02 - (indexFunds % 4) * 0.02, 2);
      if (isIndex) indexFunds += 1;
      const assets = Math.round(10 ** (7.4 + roll() * 3.3));
      for (const [k, cls] of [['Investor', 0.0025], ['Institutional', 0]].entries()) {
        n += 1;
        const cost = round(Math.max(0.0002, isIndex ? 0.0003 + roll() * 0.0012 + cls[1] * 0.4 : g[5] * (0.6 + roll() * 0.7) + cls[1]), 4);
        all.push({
          class_id: `C9${String(100000 + all.length).slice(-6)}`, series_id: series, name, class_name: `${cls[0]} Shares`, ticker: `Z${letters(n * 7)}X`, family: `${company} Funds`,
          is_index: isIndex, peer_group_code: g[0], group_name: g[1], group: g, net_expense_ratio: cost, gross_expense_ratio: round(cost * (roll() > 0.7 ? 1.25 : 1), 4), fee_12b1: k === 0 && !isIndex ? 0.0025 : null, is_lowest_cost: k === 1,
          inception_date: `${2026 - Math.ceil(months / 12) - 1}-0${1 + Math.floor(roll() * 8)}-15`, latest_net_assets: Math.round(assets * (k ? 0.7 : 0.3)), months, monthly,
          fund_type: isIndex ? 'index' : cash ? 'cash' : target ? 'target_date' : 'active', index_tracked: isIndex ? g[7] : null, trails: isIndex ? trails : null,
          manager: [PEOPLE[(all.length + ci) % 8], 2026 - Math.floor(roll() * 14)],
        });
      }
    }
  }
  // what a filing leaves out: a fund without a name yet, and one without its cost, its size and its kind
  const gap = (code, change) => { for (const f of all) if (f.peer_group_code === code && f.family === 'Hollow Pine Funds') Object.assign(f, change(f)); };
  gap('EMERGING', (f) => ({ name: `Unnamed fund (${f.ticker})`, unnamed: true, inception_date: null }));
  gap('BOND_HIGH_YIELD', () => ({ net_expense_ratio: null, gross_expense_ratio: null, latest_net_assets: null, is_index: null }));
  return all;
}

/** The swings of a stand-in for a benchmark, month by month: the newest first. */
export const wave = (i, seed, size) => Math.sin(i * 0.9 + seed) * size + Math.cos(i * 0.37 + seed * 2) * size * 0.5;

export const makeWorld = () => ({ funds: makeFunds(), groups: GROUPS });
