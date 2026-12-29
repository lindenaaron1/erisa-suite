// The fund universe (profiles from holdings, class history extension) and the peer group of every fund.
// Pure rules live in src/engine; this file reads and writes the database.
import { localDate } from '../engine/business-days.js';
import { atomically, bulkInsert, query, type Queryable } from '../db/pool.js';
import type pg from 'pg';
import type { Settings } from '../config/settings.js';
import { altOneGroupName, groupShown, assignPeerGroup, finalPlacements, intlPlacementBasis, isAltGroup, isTradingGroup,isMunicipalGroup, isNewAltGroup, isNewMunicipalGroup, isNewSectorGroup, isSectorGroup, municipalGroup, municipalMaturityOfGroup, parentGroup, PEER_GROUPS, pinnedDecision, resolveOverride, standingMunicipalGroup, targetDateGroupName, targetDateSeries, usBoxOf, FLOATING_DURATION_YEARS, MORTGAGE_POOL_DURATION_YEARS, OTHER_SECURITIZED_DURATION_YEARS, type FundFacts, type OptionReading, type PeerDecision, type PinRules, type DerivExposure } from '../engine/classify.js';
import { completeLookThrough, directFromProfile, linkOf, lookThroughLinksSql, optionReadingOf, optionReadingSql, type FullMix, type LookThroughDirect, type LookThroughLink } from './look-through.js';
import { applyPeerRunIn, settleGroupActivity } from '../peers/in-effect.js';
import { extendHistory } from '../engine/extend.js';
import { chooseSource, FIRST_NPORT_MONTH_SQL, FIRST_RETURN_MONTH_SQL } from '../data/returns.js';
import { noFigureSql, zeroCountsSql } from '../data/filed-zero.js';
import { tickerClassOrder } from '../data/ticker-class.js';
import { correctSecReturns, correctionsLine } from '../data/return-corrections.js';
import { filedReturnsLine, readFiledReturns } from '../data/filed-returns.js';
import { choicesLine, decideReturnSources, loadSourcePolicy } from '../data/return-choice.js';
import { indexProxyOfFund } from '../engine/index-proxies.js';
import { refreshFundIndexes } from './tsr.js';
import { applyIndexChoices } from '../funds/index-choice.js';
import type { Job, JobContext, JobParams } from '../jobs/types.js';
import { flag, withPartial } from '../jobs/types.js';
import { longerTermPosition } from '../engine/style-consistency.js';
import { intlPositionRuleOf, intlPositionsFrom, type IntlPoint } from '../engine/intl-history.js';
import { loadPooledTrend } from '../scoring/style-data.js';
import { measureSizeScale, withSizeScale } from '../scoring/size-scale.js';
import { measureMuniLines, withMuniLines } from '../peers/muni-lines.js';
import { measureBondLines, withBondLines } from '../peers/bond-lines.js';
import { withCalibratedLines } from '../peers/calibration.js';
import { refreshFundNames } from './fund-names.js';
import { storeDerivExposure } from './deriv-exposure.js';
import { restoreManualProfiles } from '../manual/manual-profile.js';
import { stockTickerSql } from '../engine/tickers.js';
import { US_AND_TERRITORIES } from './style-history.js';
import { equityShare3yXcOf, lendingCollateralOf, usIndexReadingsToWrite, usIndexSetStatus, usIndexThrough, US_INDEX_FUNDS } from '../engine/composition-rules.js';
import { dayWords } from '../engine/date-words.js';

const EUROPE = ['GB', 'FR', 'DE', 'CH', 'NL', 'SE', 'DK', 'ES', 'IT', 'FI', 'NO', 'BE', 'IE', 'AT', 'PT', 'LU', 'GR', 'PL', 'CZ', 'HU', 'JE', 'GG', 'IM', 'IS'];
const ASIA_PACIFIC = ['JP', 'AU', 'HK', 'SG', 'NZ', 'CN', 'IN', 'KR', 'TW', 'TH', 'MY', 'ID', 'PH', 'VN', 'MO'];
const DEBT = `('DBT','ABS-MBS','ABS-APCP','ABS-CBDO','ABS-O','LON','SN')`;
/** The emerging-market countries the profile counts. */
export const EMERGING = ['CN', 'IN', 'BR', 'TW', 'KR', 'ZA', 'MX', 'ID', 'TH', 'MY', 'PH', 'TR', 'PL', 'CL', 'CO', 'PE', 'EG', 'SA', 'AE', 'QA', 'KW', 'HU', 'CZ', 'GR', 'VN', 'PK', 'NG', 'AR', 'KZ', 'RO', 'RU', 'MA', 'KE', 'BD', 'LK', 'JO', 'OM', 'BH'];

/**
 * Many funds report a CUSIP or ISIN but no ticker. Other funds hold the same security and do report its ticker, so the
 * universe fills tickers from the securities' own identifiers: ISIN -> CUSIP for U.S. ISINs, then CUSIP -> ticker from
 * any holding that carries both.
 */
export async function fillHoldingTickers(ctx: JobContext): Promise<{ from_isin: number; from_cusip: number }> {
  const a = await ctx.db.query(`UPDATE holdings SET cusip = substr(isin, 3, 9) WHERE cusip IS NULL AND isin LIKE 'US%' AND length(isin) = 12`);
  const real = `cusip ~ '^[0-9A-Z]{9}$' AND cusip <> '000000000' AND cusip ~ '[0-9]'`;
  const realH = real.replace(/cusip/g, 'h.cusip');
  const cleaned = await ctx.db.query(
    `UPDATE holdings h SET ticker = NULL
     FROM (SELECT ticker FROM holdings WHERE NOT (${real}) AND ticker IS NOT NULL GROUP BY ticker HAVING COUNT(DISTINCT issuer_name) > 50) bad
     WHERE h.ticker = bad.ticker AND NOT (${realH}) AND h.issuer_name !~* ('\\m' || bad.ticker || '\\M')`);
  if (cleaned.rowCount) ctx.log(`cleared ${cleaned.rowCount} tickers spread onto placeholder-CUSIP holdings`);
  await query('DELETE FROM cusip_ticker_map', [], ctx.db);
  await query(
    `INSERT INTO cusip_ticker_map (cusip, ticker)
     SELECT cusip, MODE() WITHIN GROUP (ORDER BY UPPER(ticker)) AS ticker
     FROM holdings WHERE ticker IS NOT NULL AND ${real} AND asset_cat IN ('EC','EP')
     GROUP BY cusip`,
    [], ctx.db,
  );
  const b = await ctx.db.query(`UPDATE holdings h SET ticker = m.ticker FROM cusip_ticker_map m WHERE h.ticker IS NULL AND ${realH} AND h.cusip = m.cusip AND h.asset_cat IN ('EC','EP')`);
  return { from_isin: a.rowCount ?? 0, from_cusip: b.rowCount ?? 0 };
}

/** A holding without a ticker whose issuer's name is cut off after this many characters, as some filers give it, is matched to the start of a fund's name. */
const CUT_NAME_LENGTH = 30;
/**
 * Holdings filed as a stock whose own words say that they are a U.S. fund: an ETF or a mutual fund, or, without a ticker,
 * a fund or portfolio that isn't a company's or partnership's name (Nippon Building Fund Inc, Consumer Portfolio
 * Services). Where the fund can't be found, one whose words say bonds, metals, foreign markets or a strategy is taken out
 * of the U.S. stocks and left unread; the rest stay the stocks they are filed as.
 */
const FUND_WORDS = `(COALESCE(h.issuer_name, '') || ' | ' || COALESCE(h.issuer_title, ''))`;
const NAMED_AS_FUND = `(h.asset_cat IN ('EC','EP') AND COALESCE(h.issuer_country, 'US') = 'US' AND (${FUND_WORDS} ~* '\\m(etfs?|mutual fund)\\M'
         OR (h.ticker IS NULL AND ${FUND_WORDS} ~* '\\m(funds?|fd|portfolios?)\\M'
           AND ${FUND_WORDS} !~* '\\m(inc|incorporated|corp|corporation|company|co|plc|ltd|limited|llc|l\\.?p|s\\.?a|services|expense fund|escrow)\\M')))`;
const NOT_US_STOCKS = `(${FUND_WORDS} ~* '\\m(bonds?|bnd|bd|fixed income|treasury|municipal|muni|high yield|credit|loans?|floating|duration|government|govt|mortgage|inflation|real return|gold|silver|commodit(y|ies)|arbitrage|futures|alternatives?|alt|premia|offshore|multi-asset|international|intl|emerging|emrg|emg)\\M'
         OR (${FUND_WORDS} ~* '\\mincome\\M' AND ${FUND_WORDS} !~* '\\m(equity|dividend|growth)\\M'))`;

async function findFundHoldings(ctx: JobContext): Promise<void> {
  await query('DELETE FROM holding_funds', [], ctx.db);
  const r = await ctx.db.query(
    `WITH latest AS (SELECT series_id, MAX(as_of) AS as_of FROM holdings GROUP BY series_id),
     -- a ticker that a fund since closed still carries is the active fund's
     tk AS (SELECT DISTINCT ON (s.ticker) s.ticker, s.series_id FROM share_classes s LEFT JOIN funds f ON f.series_id = s.series_id WHERE s.ticker IS NOT NULL AND length(s.ticker) >= 3 ORDER BY s.ticker, (f.status = 'active') DESC NULLS LAST, s.class_id),
     nm AS (SELECT norm_issuer(name) AS norm, MIN(series_id) AS series_id FROM funds WHERE status = 'active' AND name IS NOT NULL GROUP BY 1 HAVING COUNT(*) = 1),
     names AS (
       SELECT f.series_id, f.name AS name FROM funds f WHERE f.status = 'active' AND f.name IS NOT NULL
       UNION (SELECT DISTINCT ON (n.series_id) n.series_id, n.series_name FROM nport_filings n JOIN funds f ON f.series_id = n.series_id AND f.status = 'active' WHERE n.series_name IS NOT NULL ORDER BY n.series_id, n.report_date DESC)
       UNION (SELECT DISTINCT ON (c.series_id) c.series_id, c.fund_name FROM ncen_facts c JOIN funds f ON f.series_id = c.series_id AND f.status = 'active' WHERE c.fund_name IS NOT NULL ORDER BY c.series_id, c.period_end DESC NULLS LAST)),
     na AS (SELECT norm_issuer(name) AS norm, MIN(series_id) AS series_id FROM names WHERE norm_issuer(name) IS NOT NULL GROUP BY 1 HAVING COUNT(DISTINCT series_id) = 1),
     -- an issuer's name cut off after ${CUT_NAME_LENGTH} characters, where one active fund's name starts with it
     cut AS (SELECT upper(btrim(left(name, ${CUT_NAME_LENGTH}))) AS start, MIN(series_id) AS series_id FROM names WHERE length(name) > ${CUT_NAME_LENGTH} GROUP BY 1 HAVING COUNT(DISTINCT series_id) = 1),
     lei AS (SELECT lei FROM funds WHERE status = 'active' AND lei ~ '^[A-Z0-9]{20}$' GROUP BY lei HAVING COUNT(*) = 1),
     c AS (
       SELECT h.id, h.series_id, h.ticker, h.issuer_name, h.issuer_title, (h.asset_cat = 'RF' OR h.issuer_cat = 'RF' OR (${NAMED_AS_FUND} AND (${NOT_US_STOCKS} OR upper(btrim(h.issuer_lei)) IN (SELECT lei FROM lei)))) AS tagged,
         -- the fund's name without its share class and the kind of security: "CORE FIXED INCOME-Y MUTUAL FUND", "BOND ETF CL USD INC 0.00000000"
         regexp_replace(regexp_replace(h.issuer_title, '( FUND)?(-[A-Z0-9]{1,4})? MUTUAL FUND$', ' FUND', 'i'), '( CL USD( INC)?)? 0\\.0+$', '', 'i') AS title
       FROM holdings h JOIN latest l ON l.series_id = h.series_id AND l.as_of = h.as_of
       WHERE h.value_usd > 0 AND h.asset_cat NOT IN ('STIV','RA','DFE','DIR','DCO','DCR','DE','DO','DCM','DFC','DWO','DBT','ABS-MBS','ABS-APCP','ABS-CBDO','ABS-O','LON','SN')
         AND (h.asset_cat = 'RF' OR h.issuer_cat = 'RF' OR h.issuer_name ~* 'fund|portfolio|etf|index|trust|series|shares' OR h.issuer_title ~* 'fund|portfolio|etf|series'
           OR (h.ticker IS NULL AND upper(btrim(h.issuer_name)) IN (SELECT start FROM cut)))
     ),
     m AS (
       SELECT c.id, c.series_id, c.tagged, tk.series_id AS by_ticker, CASE WHEN tk.series_id IS NULL THEN COALESCE(nm.series_id, nt.series_id, a1.series_id, a2.series_id, cut.series_id) END AS by_name
       FROM c LEFT JOIN tk ON tk.ticker = UPPER(c.ticker) AND (c.issuer_name ~* 'fund|portfolio|etf|index|trust|series|shares' OR c.issuer_title ~* '\\m(etfs?|mutual fund)\\M')
       LEFT JOIN nm ON tk.series_id IS NULL AND nm.norm = norm_issuer(c.issuer_name)
       -- a feeder fund or a fund of one family's central funds names the trust as issuer and the fund held as the title
       LEFT JOIN nm nt ON tk.series_id IS NULL AND nm.series_id IS NULL AND nt.norm = norm_issuer(c.title)
       LEFT JOIN na a1 ON tk.series_id IS NULL AND nm.series_id IS NULL AND nt.series_id IS NULL AND a1.norm = norm_issuer(c.issuer_name)
       LEFT JOIN na a2 ON tk.series_id IS NULL AND nm.series_id IS NULL AND nt.series_id IS NULL AND a1.series_id IS NULL AND a2.norm = norm_issuer(c.title)
       LEFT JOIN cut ON c.ticker IS NULL AND cut.start = upper(btrim(c.issuer_name))
     )
     INSERT INTO holding_funds (holding_id, series_id, under_series_id, matched_by)
     SELECT id, series_id, NULLIF(COALESCE(by_ticker, by_name), series_id), CASE WHEN by_ticker IS NOT NULL THEN 'ticker' WHEN by_name IS NOT NULL THEN 'name' ELSE 'tag' END
     FROM m WHERE tagged OR by_ticker IS NOT NULL OR by_name IS NOT NULL`);
  const by = await query<{ matched_by: string; n: string }>('SELECT matched_by, COUNT(*) AS n FROM holding_funds GROUP BY 1 ORDER BY 1', [], ctx.db);
  ctx.log(`holdings that are funds: ${r.rowCount} (${by.map((b) => `${b.n} by ${b.matched_by}`).join(', ')})`);
}

async function lookThrough(ctx: JobContext): Promise<void> {
  const sql = `
    WITH fh AS (
      SELECT hf.series_id, h.value_usd AS v, hf.under_series_id AS under
      FROM holding_funds hf JOIN holdings h ON h.id = hf.holding_id WHERE hf.under_series_id IS NOT NULL
    ),
    a AS (
      SELECT fh.series_id,
        SUM(fh.v) AS m_v,
        SUM(fh.v * up.equity_pct / 100) AS eq_v, SUM(fh.v * up.bond_pct / 100) AS bd_v, SUM(fh.v * up.cash_pct / 100) AS cash_v,
        SUM(fh.v * (up.equity_pct + up.bond_pct) / 100 * COALESCE(up.us_pct, 100) / 100) AS us_v,
        SUM(fh.v * (up.equity_pct + up.bond_pct) / 100 * COALESCE(up.foreign_pct, 0) / 100) AS fgn_v,
        SUM(fh.v * (up.equity_pct + up.bond_pct) / 100 * COALESCE(up.emerging_pct, 0) / 100) AS em_v
      FROM fh JOIN fund_profile up ON up.series_id = fh.under AND up.series_id <> fh.series_id AND up.equity_pct IS NOT NULL
      GROUP BY fh.series_id
    )
    UPDATE fund_profile fp SET
      look_through_pct = 100 * a.m_v / fp.long_value,
      equity_pct = 100 * ((fp.direct->>'eq_v')::numeric + a.eq_v) / fp.long_value,
      bond_pct = 100 * ((fp.direct->>'bd_v')::numeric + a.bd_v) / fp.long_value,
      cash_pct = 100 * ((fp.direct->>'cash_v')::numeric + a.cash_v) / fp.long_value,
      other_pct = 100 * ((fp.direct->>'oth_v')::numeric + GREATEST(0, a.m_v - a.eq_v - a.bd_v - a.cash_v)) / fp.long_value,
      us_pct = CASE WHEN ((fp.direct->>'us_v')::numeric + (fp.direct->>'fgn_v')::numeric + a.us_v + a.fgn_v) > 0 THEN 100 * ((fp.direct->>'us_v')::numeric + a.us_v) / ((fp.direct->>'us_v')::numeric + (fp.direct->>'fgn_v')::numeric + a.us_v + a.fgn_v) END,
      foreign_pct = CASE WHEN ((fp.direct->>'us_v')::numeric + (fp.direct->>'fgn_v')::numeric + a.us_v + a.fgn_v) > 0 THEN 100 * ((fp.direct->>'fgn_v')::numeric + a.fgn_v) / ((fp.direct->>'us_v')::numeric + (fp.direct->>'fgn_v')::numeric + a.us_v + a.fgn_v) END,
      emerging_pct = CASE WHEN ((fp.direct->>'us_v')::numeric + (fp.direct->>'fgn_v')::numeric + a.us_v + a.fgn_v) > 0 THEN 100 * ((fp.direct->>'em_v')::numeric + a.em_v) / ((fp.direct->>'us_v')::numeric + (fp.direct->>'fgn_v')::numeric + a.us_v + a.fgn_v) END
    FROM a WHERE a.series_id = fp.series_id AND fp.long_value > 0 AND a.m_v > 0`;
  for (let pass = 1; pass <= 2; pass++) {
    const r = await ctx.db.query(sql);
    ctx.log(`look-through pass ${pass}: ${r.rowCount} funds read through to the funds they hold`);
  }
  const cov = (await query<{ funds: string; half: string; read: string }>(`SELECT COUNT(*) AS funds, COUNT(*) FILTER (WHERE fund_of_funds_pct >= 50) AS half, COUNT(*) FILTER (WHERE fund_of_funds_pct >= 50 AND COALESCE(look_through_pct, 0) >= 0.8 * fund_of_funds_pct) AS read FROM fund_profile`, [], ctx.db))[0]!;
  ctx.log(`funds holding mostly other funds: ${cov.half} of ${cov.funds}; read through for at least four-fifths of those holdings: ${cov.read}`);
}

async function countryShares(ctx: JobContext): Promise<void> {
  await query(
    `WITH latest AS (SELECT series_id, MAX(as_of) AS as_of FROM holdings GROUP BY series_id),
     eq AS (SELECT h.series_id, COALESCE(h.issuer_country, 'US') AS c, SUM(h.value_usd) AS v FROM holdings h JOIN latest l ON l.series_id = h.series_id AND l.as_of = h.as_of
            WHERE h.asset_cat IN ('EC','EP') AND h.value_usd > 0 AND NOT EXISTS (SELECT 1 FROM holding_funds hf WHERE hf.holding_id = h.id) GROUP BY 1, 2),
     tot AS (SELECT series_id, SUM(v) AS tot, SUM(v) FILTER (WHERE c = ANY($1)) AS eu, SUM(v) FILTER (WHERE c = ANY($2)) AS ap FROM eq GROUP BY 1),
     top AS (SELECT DISTINCT ON (series_id) series_id, c, v FROM eq ORDER BY series_id, v DESC)
     UPDATE fund_profile fp SET top_country = top.c, top_country_pct = 100 * top.v / tot.tot, europe_pct = 100 * COALESCE(tot.eu, 0) / tot.tot, asia_pacific_pct = 100 * COALESCE(tot.ap, 0) / tot.tot
     FROM tot JOIN top ON top.series_id = tot.series_id WHERE fp.series_id = tot.series_id AND tot.tot > 0`, [EUROPE, ASIA_PACIFIC], ctx.db);
}

async function internationalMeasures(ctx: JobContext): Promise<void> {
  const p = ctx.settings.peers;
  const refs = p.intlReferenceFunds;
  const ser = await query<{ ticker: string; series_id: string }>(
    `SELECT DISTINCT ON (sc.ticker) sc.ticker, sc.series_id FROM share_classes sc JOIN funds f ON f.series_id = sc.series_id WHERE sc.ticker = ANY($1) ORDER BY sc.ticker, ${tickerClassOrder()}`,
    [[...refs.standard, ...refs.small, ...refs.value, ...refs.growth]], ctx.db);
  const ids = (tickers: string[]) => tickers.map((t) => ser.find((r) => r.ticker === t)?.series_id).filter((x): x is string => !!x);
  const std = ids(refs.standard), small = ids(refs.small), value = ids(refs.value), growth = ids(refs.growth);
  if (!std.length || !value.length || !growth.length) { ctx.log(`international measures skipped: a reference index fund is not in the universe (standard ${std.length}, small ${small.length}, value ${value.length}, growth ${growth.length})`); return; }
  const res = await ctx.db.query(
    `WITH latest AS (SELECT series_id, MAX(as_of) AS as_of FROM holdings GROUP BY series_id),
     ref_h AS (SELECT h.series_id, h.isin, SUM(h.value_usd) AS v FROM holdings h JOIN latest l ON l.series_id = h.series_id AND l.as_of = h.as_of
               WHERE h.series_id = ANY($1) AND h.asset_cat IN ('EC','EP') AND h.value_usd > 0 AND h.isin ~ '^[A-Z]{2}[A-Z0-9]{10}$' GROUP BY 1, 2),
     stdh AS (SELECT isin, SUM(v) AS v FROM ref_h WHERE series_id = ANY($2) GROUP BY 1),
     s1 AS (SELECT isin, $6::numeric * (SUM(v) OVER (ORDER BY v DESC, isin) - v / 2) / SUM(v) OVER () AS pct FROM stdh),
     sm AS (SELECT r.series_id, r.isin, r.v FROM ref_h r WHERE r.series_id = ANY($3) AND NOT EXISTS (SELECT 1 FROM stdh WHERE stdh.isin = r.isin)),
     s2 AS (SELECT isin, AVG(pct) AS pct FROM (SELECT isin, $6::numeric + $7::numeric * (SUM(v) OVER (PARTITION BY series_id ORDER BY v DESC, isin) - v / 2) / SUM(v) OVER (PARTITION BY series_id) AS pct FROM sm) x GROUP BY 1),
     ref_size AS (SELECT * FROM s1 UNION ALL SELECT * FROM s2),
     vw AS (SELECT isin, SUM(v) / (SELECT SUM(v) FROM ref_h WHERE series_id = ANY($4)) AS w FROM ref_h WHERE series_id = ANY($4) GROUP BY 1),
     gw AS (SELECT isin, SUM(v) / (SELECT SUM(v) FROM ref_h WHERE series_id = ANY($5)) AS w FROM ref_h WHERE series_id = ANY($5) GROUP BY 1),
     ref_style AS (SELECT COALESCE(vw.isin, gw.isin) AS isin, (COALESCE(gw.w, 0) - COALESCE(vw.w, 0)) / (COALESCE(gw.w, 0) + COALESCE(vw.w, 0)) AS tilt FROM vw FULL JOIN gw ON gw.isin = vw.isin),
     cand AS (SELECT series_id FROM fund_profile WHERE COALESCE((direct->>'eq_v')::numeric, 0) > 0 AND foreign_pct >= 40),
     eq AS (SELECT h.series_id, h.isin, h.value_usd AS v FROM holdings h JOIN latest l ON l.series_id = h.series_id AND l.as_of = h.as_of JOIN cand ON cand.series_id = h.series_id
            WHERE h.asset_cat IN ('EC','EP') AND h.value_usd > 0 AND NOT EXISTS (SELECT 1 FROM holding_funds hf WHERE hf.holding_id = h.id) AND COALESCE(h.issuer_country, 'US') <> 'US'),
     j AS (SELECT eq.series_id, eq.v, s.pct, t.tilt FROM eq LEFT JOIN ref_size s ON s.isin = eq.isin LEFT JOIN ref_style t ON t.isin = eq.isin),
     ranked AS (SELECT series_id, pct, SUM(v) OVER (PARTITION BY series_id ORDER BY pct ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cum, SUM(v) OVER (PARTITION BY series_id) AS tot FROM j WHERE pct IS NOT NULL),
     med AS (SELECT DISTINCT ON (series_id) series_id, pct FROM ranked WHERE cum >= tot / 2 ORDER BY series_id, cum),
     agg AS (SELECT series_id, 100 * COALESCE(SUM(v) FILTER (WHERE pct IS NOT NULL), 0) / SUM(v) AS size_cov, 100 * COALESCE(SUM(v) FILTER (WHERE tilt IS NOT NULL), 0) / SUM(v) AS style_cov,
                    SUM(v * tilt) FILTER (WHERE tilt IS NOT NULL) / NULLIF(SUM(v) FILTER (WHERE tilt IS NOT NULL), 0) AS tilt FROM j GROUP BY 1)
     UPDATE fund_profile fp SET intl_size_percentile = med.pct, intl_size_coverage_pct = agg.size_cov, intl_style_tilt = agg.tilt, intl_style_coverage_pct = agg.style_cov
     FROM agg LEFT JOIN med ON med.series_id = agg.series_id WHERE fp.series_id = agg.series_id`,
    [[...std, ...small, ...value, ...growth], std, small, value, growth, p.intlStandardSharePct, p.intlSmallSharePct]);
  ctx.log(`international measures: ${res.rowCount} funds placed by size and style against ${ser.map((r) => r.ticker).join(', ')}`);
}

async function originShares(ctx: JobContext): Promise<void> {
  await query(
    `WITH latest AS (SELECT series_id, MAX(as_of) AS as_of FROM holdings GROUP BY series_id),
     h AS (SELECT h.series_id, h.value_usd AS v, h.asset_cat, COALESCE(h.issuer_country, 'US') AS c
           FROM holdings h JOIN latest l ON l.series_id = h.series_id AND l.as_of = h.as_of
           WHERE h.value_usd > 0 AND NOT EXISTS (SELECT 1 FROM holding_funds hf WHERE hf.holding_id = h.id) AND h.asset_cat <> 'RF' AND COALESCE(h.issuer_cat, '') <> 'RF'),
     a AS (SELECT series_id,
             COALESCE(SUM(v) FILTER (WHERE asset_cat IN ('EC','EP') AND c = ANY($1)), 0) AS us_eq,
             COALESCE(SUM(v) FILTER (WHERE asset_cat IN ('EC','EP') AND NOT (c = ANY($1))), 0) AS fgn_eq,
             COALESCE(SUM(v) FILTER (WHERE asset_cat IN ${DEBT} AND NOT (c = ANY($1))), 0) AS fgn_bd
           FROM h GROUP BY series_id)
     UPDATE fund_profile fp SET direct = fp.direct || jsonb_build_object('us_eq_v', a.us_eq, 'fgn_eq_v', a.fgn_eq, 'fgn_bd_v', a.fgn_bd),
       us_equity_pct = 100 * a.us_eq / fp.long_value, foreign_equity_pct = 100 * a.fgn_eq / fp.long_value, foreign_bond_pct = 100 * a.fgn_bd / fp.long_value
     FROM a WHERE a.series_id = fp.series_id AND fp.long_value > 0`, [US_AND_TERRITORIES], ctx.db);
  // funds with no stocks or bonds of their own: zero, not unknown
  await query(`UPDATE fund_profile SET us_equity_pct = COALESCE(us_equity_pct, 0), foreign_equity_pct = COALESCE(foreign_equity_pct, 0), foreign_bond_pct = COALESCE(foreign_bond_pct, 0) WHERE long_value > 0 AND equity_pct IS NOT NULL`, [], ctx.db);
  const sql = `
    WITH fh AS (SELECT hf.series_id, h.value_usd AS v, hf.under_series_id AS under FROM holding_funds hf JOIN holdings h ON h.id = hf.holding_id WHERE hf.under_series_id IS NOT NULL),
    a AS (
      SELECT fh.series_id, SUM(fh.v) AS m_v,
        SUM(fh.v * COALESCE(up.us_equity_pct, up.equity_pct * COALESCE(up.us_pct, 100) / 100) / 100) AS us_eq,
        SUM(fh.v * COALESCE(up.foreign_equity_pct, up.equity_pct * COALESCE(up.foreign_pct, 0) / 100) / 100) AS fgn_eq,
        SUM(fh.v * COALESCE(up.foreign_bond_pct, up.bond_pct * COALESCE(up.foreign_pct, 0) / 100) / 100) AS fgn_bd
      FROM fh JOIN fund_profile up ON up.series_id = fh.under AND up.series_id <> fh.series_id AND up.equity_pct IS NOT NULL
      GROUP BY fh.series_id)
    UPDATE fund_profile fp SET
      us_equity_pct = 100 * (COALESCE((fp.direct->>'us_eq_v')::numeric, 0) + a.us_eq) / fp.long_value,
      foreign_equity_pct = 100 * (COALESCE((fp.direct->>'fgn_eq_v')::numeric, 0) + a.fgn_eq) / fp.long_value,
      foreign_bond_pct = 100 * (COALESCE((fp.direct->>'fgn_bd_v')::numeric, 0) + a.fgn_bd) / fp.long_value
    FROM a WHERE a.series_id = fp.series_id AND fp.long_value > 0 AND a.m_v > 0`;
  for (let pass = 1; pass <= 2; pass++) await ctx.db.query(sql);
  const c = (await query<{ n: string }>(`SELECT COUNT(*) AS n FROM fund_profile WHERE us_equity_pct IS NOT NULL`, [], ctx.db))[0]!;
  ctx.log(`U.S. stock, foreign stock and foreign bond shares: ${c.n} funds`);
}

/**
 * Pure: a fund's holdings reports of the three-year asset mix: those with long holdings and stocks or bonds, in the 36
 * months to the latest of them, oldest first; `direct` when there are at least `minReports` of them and the fund holds
 * under 20% in other funds on average over them (a fund of funds is read through only in its latest report).
 */
export function mixWindow<T extends { as_of: string; long_value: number | null; equity_pct: number | null; bond_pct: number | null; fund_pct: number | null }>(list: readonly T[], minReports: number): { win: T[]; direct: boolean } {
  const mixed = list.filter((r) => (r.long_value ?? 0) > 0 && r.equity_pct !== null && r.bond_pct !== null && (r.equity_pct + r.bond_pct) > 0).sort((a, b) => a.as_of.localeCompare(b.as_of));
  const lastMix = mixed[mixed.length - 1];
  const win = lastMix ? mixed.filter((r) => (Number(lastMix.as_of.slice(0, 4)) - Number(r.as_of.slice(0, 4))) * 12 + (Number(lastMix.as_of.slice(5, 7)) - Number(r.as_of.slice(5, 7))) < 36) : [];
  const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  const direct = win.length >= minReports && avg(win.map((r) => r.fund_pct ?? 0)) < 20;
  return { win, direct };
}

export type PositionUnder = (seriesId: string, groupCode: string) => { size: number; style: number | null; reports: number } | null;

async function longerTermPositions(ctx: JobContext, given: Map<string, string | null> | null = null, quiet = false): Promise<PositionUnder | null> {
  const sc = ctx.settings.scoring;
  const rule = { lookbackMonths: 36, minReports: Math.max(4, sc.styleMinReports), minCoveragePct: sc.styleMinCoveragePct };
  const rows = await query<{ series_id: string; as_of: string; size_percentile: number | null; style_score: number | null; cap_coverage_pct: number | null; equity_pct: number | null; bond_pct: number | null; cash_pct: number | null; fund_pct: number | null; foreign_pct: number | null; long_value: number | null; mix_ex_collateral: unknown }>(
    `SELECT h.series_id, h.as_of::text AS as_of, h.size_percentile::float AS size_percentile, h.style_score::float AS style_score, h.cap_coverage_pct::float AS cap_coverage_pct,
            h.equity_pct::float AS equity_pct, h.bond_pct::float AS bond_pct, h.cash_pct::float AS cash_pct, h.fund_pct::float AS fund_pct, h.foreign_pct::float AS foreign_pct, h.long_value::float AS long_value,
            h.mix_ex_collateral
     FROM fund_style_history h
     WHERE h.as_of >= (SELECT MAX(as_of) FROM fund_style_history) - interval '42 months'`, [], ctx.db);
  // the middle of U.S. stock funds in each calendar quarter (the one the score job uses to read a report in today's
  // terms)
  const { pooled, nowKey, byGroup } = await loadPooledTrend(ctx.db, rule.minCoveragePct, given);
  // each fund is ranked among the funds of its peer group as last assigned (all U.S. stock funds for any other group).
  const groupOf = given ?? new Map((await query<{ series_id: string; g: string | null }>('SELECT series_id, peer_group_code AS g FROM funds', [], ctx.db)).map((r) => [r.series_id, r.g]));
  if (!nowKey) { ctx.log('longer-term positions: no quarter with enough U.S. stock fund reports; skipped'); return null; }
  if (!quiet) ctx.log(`longer-term positions: U.S. stock funds ranked in ${pooled.size} quarters, carried to ${nowKey}: ${[...pooled].sort((a, b) => a[0].localeCompare(b[0])).map(([k, m]) => `${k} ${m.size.length} reports, median ${m.size[m.size.length >> 1]!.toFixed(1)}/${m.style.length ? m.style[m.style.length >> 1]!.toFixed(3) : '-'}`).join(', ')}`);
  const bySeries = new Map<string, typeof rows>();
  for (const r of rows) { let l = bySeries.get(r.series_id); if (!l) { l = []; bySeries.set(r.series_id, l); } l.push(r); }
  const ids: string[] = []; const sz: (number | null)[] = []; const st: (number | null)[] = []; const nr: (number | null)[] = []; const eq: (number | null)[] = []; const fg: (number | null)[] = []; const nm: (number | null)[] = []; const xc: (number | null)[] = [];
  for (const [sid, list] of bySeries) {
    const pos = longerTermPosition(list.map((r) => ({ as_of: r.as_of, size_percentile: r.size_percentile, style_score: r.style_score, cap_coverage_pct: r.cap_coverage_pct })), byGroup.get(groupOf.get(sid) ?? '') ?? pooled, nowKey, rule);
    // the asset mix: reports in the 36 months to the latest, of funds that hold stocks and bonds directly (a fund of
    // funds is read through only in its latest report)
    const { win, direct } = mixWindow(list, rule.minReports);
    const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
    if (!pos && !direct) continue;
    ids.push(sid); sz.push(pos ? pos.size : null); st.push(pos ? pos.style : null); nr.push(pos ? pos.reports : null);
    // the stock share on the basis the allocation bands use
    const cashIn = ctx.settings.peers.allocationShareBasis === 'stocks-bonds' ? 0 : 1;
    eq.push(direct ? avg(win.map((r) => (100 * r.equity_pct!) / (r.equity_pct! + r.bond_pct! + cashIn * (r.cash_pct ?? 0)))) : null);
    fg.push(direct && win.every((r) => r.foreign_pct !== null) ? avg(win.map((r) => r.foreign_pct!)) : null);
    nm.push(direct ? win.length : null);
    xc.push(direct ? equityShare3yXcOf(win, cashIn ? 1 : 0) : null);
  }
  await query('UPDATE fund_profile SET size_percentile_3y = NULL, style_score_3y = NULL, style_reports_3y = NULL, equity_share_3y = NULL, foreign_pct_3y = NULL, mix_reports_3y = NULL, equity_share_3y_xc = NULL', [], ctx.db);
  // an earlier report that calls the funds held stocks says so of a fund of funds too: its latest report, read through, says
  // what it is
  const own = (v: string) => `CASE WHEN COALESCE(p.fund_of_funds_pct, 0) < 20 THEN x.${v} END`;
  const res = await ctx.db.query(
    `UPDATE fund_profile p SET size_percentile_3y = x.s, style_score_3y = x.t, style_reports_3y = x.n, equity_share_3y = ${own('e')}, foreign_pct_3y = ${own('f')}, mix_reports_3y = ${own('m')}, equity_share_3y_xc = ${own('x')}
     FROM unnest($1::text[], $2::numeric[], $3::numeric[], $4::int[], $5::numeric[], $6::numeric[], $7::int[], $8::numeric[]) AS x(series_id, s, t, n, e, f, m, x) WHERE p.series_id = x.series_id`,
    [ids, sz, st, nr, eq, fg, nm, xc]);
  if (!quiet) ctx.log(`longer-term positions: ${res.rowCount} funds (size and style for ${sz.filter((v) => v !== null).length}, asset mix for ${eq.filter((v) => v !== null).length})`);
  return (sid: string, groupCode: string) => {
    const list = bySeries.get(sid); const dist = byGroup.get(groupCode);
    if (!list || !dist) return null;
    const pos = longerTermPosition(list.map((r) => ({ as_of: r.as_of, size_percentile: r.size_percentile, style_score: r.style_score, cap_coverage_pct: r.cap_coverage_pct })), dist, nowKey, rule);
    return pos ? { size: pos.size, style: pos.style, reports: pos.reports } : null;
  };
}

export function bondReadingsSql(opts: { series?: boolean } = {}): string {
  const fl = "COALESCE(h.coupon_type = 'Floating', false)";
  return `
    WITH latest AS (SELECT series_id, MAX(as_of) AS as_of FROM holdings ${opts.series ? 'WHERE series_id = ANY($1::text[]) ' : ''}GROUP BY series_id),
    h AS (
      SELECT h.series_id, h.as_of, h.value_usd AS v, h.asset_cat, h.issuer_country, h.currency, h.maturity_date, h.coupon_rate, h.coupon_type,
        (hf.holding_id IS NOT NULL OR h.asset_cat = 'RF' OR h.issuer_cat = 'RF') AS is_fund
      FROM holdings h JOIN latest l ON l.series_id = h.series_id AND l.as_of = h.as_of
      LEFT JOIN holding_funds hf ON hf.holding_id = h.id
      WHERE h.value_usd > 0
    ),
    cs AS (
      SELECT series_id, CASE WHEN COUNT(*) FILTER (WHERE coupon_rate > 0) >= 10 AND MAX(coupon_rate) <= 0.3 THEN 100.0 ELSE 1.0 END AS k
      FROM h WHERE asset_cat IN ${DEBT} GROUP BY series_id
    ),
    b AS (
      SELECT h.series_id, h.as_of, h.v, h.asset_cat, h.issuer_country, h.currency, h.coupon_type,
        (NOT h.is_fund AND h.asset_cat IN ${DEBT}) AS bond, (NOT h.is_fund AND h.asset_cat IN ('EC','EP')) AS equity,
        (h.asset_cat IN ('ABS-MBS', 'ABS-APCP', 'ABS-CBDO', 'ABS-O')) AS securitized,
        ${fl} AS fl,
        h.coupon_rate * COALESCE(cs.k, 1) AS c,
        CASE WHEN h.maturity_date IS NOT NULL THEN LEAST(30, GREATEST(0, (h.maturity_date - h.as_of)::numeric / 365.25)) END AS y
      FROM h LEFT JOIN cs ON cs.series_id = h.series_id
    ),
    d AS (
      SELECT b.*,
        CASE WHEN b.y IS NULL THEN NULL WHEN COALESCE(b.c, 0) > 0 THEN (1 - power(1 + b.c / 100.0, -b.y)) / (b.c / 100.0) ELSE b.y END AS pd,
        LEAST(${FLOATING_DURATION_YEARS}, COALESCE(b.y, ${FLOATING_DURATION_YEARS})) AS reset
      FROM b
    ),
    e AS (
      SELECT d.*,
        CASE WHEN NOT d.bond THEN NULL
             WHEN d.asset_cat = 'DBT' THEN CASE WHEN d.y IS NULL THEN NULL WHEN d.fl THEN d.reset ELSE d.pd END
             WHEN d.asset_cat = 'ABS-MBS' THEN CASE WHEN d.fl THEN d.reset ELSE LEAST(${MORTGAGE_POOL_DURATION_YEARS}, COALESCE(d.pd, ${MORTGAGE_POOL_DURATION_YEARS})) END
             WHEN d.asset_cat IN ('ABS-APCP', 'ABS-CBDO', 'ABS-O', 'SN') THEN CASE WHEN d.fl THEN d.reset ELSE LEAST(${OTHER_SECURITIZED_DURATION_YEARS}, COALESCE(d.pd, ${OTHER_SECURITIZED_DURATION_YEARS})) END
             WHEN d.asset_cat = 'LON' THEN CASE WHEN d.coupon_type = 'Fixed' AND d.pd IS NOT NULL THEN d.pd ELSE d.reset END
        END AS dur,
        CASE WHEN d.bond AND d.securitized AND d.currency IS NOT NULL THEN d.currency <> 'USD' ELSE (d.issuer_country IS NOT NULL AND d.issuer_country <> 'US') END AS fgn_c
      FROM d
    ),
    agg AS (
      SELECT series_id,
        CASE WHEN SUM(v) FILTER (WHERE dur IS NOT NULL) > 0 THEN SUM(v * dur) FILTER (WHERE dur IS NOT NULL) / SUM(v) FILTER (WHERE dur IS NOT NULL) END AS duration_from_filing_years,
        CASE WHEN SUM(v) FILTER (WHERE bond) > 0 THEN 100 * COALESCE(SUM(v) FILTER (WHERE bond AND fl), 0) / SUM(v) FILTER (WHERE bond) END AS floating_pct,
        CASE WHEN SUM(v) FILTER (WHERE bond OR equity) > 0 THEN 100 * COALESCE(SUM(v) FILTER (WHERE (bond OR equity) AND fgn_c), 0) / SUM(v) FILTER (WHERE bond OR equity) END AS foreign_pct_by_currency,
        COALESCE(SUM(v) FILTER (WHERE (bond OR equity) AND fgn_c), 0) AS fgn_v_ccy,
        MAX(e.as_of)::text AS report_as_of
      FROM e GROUP BY series_id
    ),
    rd AS (
      SELECT h.series_id, COUNT(*) AS n FROM holdings h JOIN latest l ON l.series_id = h.series_id AND l.as_of = h.as_of
      WHERE h.asset_cat = 'DIR' GROUP BY h.series_id
    )
    SELECT agg.*, COALESCE(rd.n, 0)::int AS rate_deriv_count FROM agg LEFT JOIN rd ON rd.series_id = agg.series_id`;
}

export const CURRENCY_LOOK_THROUGH_SQL = `
    WITH fh AS (
      SELECT hf.series_id, h.value_usd AS v, hf.under_series_id AS under
      FROM holding_funds hf JOIN holdings h ON h.id = hf.holding_id WHERE hf.under_series_id IS NOT NULL
    ),
    a AS (
      SELECT fh.series_id,
        SUM(fh.v) AS m_v,
        SUM(fh.v * (up.equity_pct + up.bond_pct) / 100 * COALESCE(up.us_pct, 100) / 100) AS us_v,
        SUM(fh.v * (up.equity_pct + up.bond_pct) / 100 * COALESCE(up.foreign_pct, 0) / 100) AS fgn_v,
        SUM(fh.v * (up.equity_pct + up.bond_pct) / 100 * COALESCE(up.foreign_pct_by_currency, up.foreign_pct, 0) / 100) AS fgn_c_v
      FROM fh JOIN fund_profile up ON up.series_id = fh.under AND up.series_id <> fh.series_id AND up.equity_pct IS NOT NULL
      GROUP BY fh.series_id
    )
    UPDATE fund_profile fp SET
      foreign_pct_by_currency = CASE WHEN ((fp.direct->>'us_v')::numeric + (fp.direct->>'fgn_v')::numeric + a.us_v + a.fgn_v) > 0 THEN 100 * (COALESCE((fp.direct->>'fgn_v_ccy')::numeric, (fp.direct->>'fgn_v')::numeric) + a.fgn_c_v) / ((fp.direct->>'us_v')::numeric + (fp.direct->>'fgn_v')::numeric + a.us_v + a.fgn_v) END
    FROM a WHERE a.series_id = fp.series_id AND fp.long_value > 0 AND a.m_v > 0`;

export async function storeBondReadings(ctx: JobContext): Promise<void> {
  await ctx.db.query(`UPDATE fund_profile fp SET duration_from_filing_years = x.duration_from_filing_years, floating_pct = x.floating_pct, foreign_pct_by_currency = x.foreign_pct_by_currency, rate_deriv_count = x.rate_deriv_count, direct = fp.direct || jsonb_build_object('fgn_v_ccy', x.fgn_v_ccy)
    FROM (${bondReadingsSql()}) x WHERE fp.series_id = x.series_id`);
  for (let pass = 1; pass <= 2; pass++) await ctx.db.query(CURRENCY_LOOK_THROUGH_SQL);
}

export async function storeFullLookThrough(ctx: JobContext): Promise<void> {
  const rows = await query<{ series_id: string; long_value: number | null; direct: Record<string, unknown> | null }>(`SELECT series_id, long_value::float AS long_value, direct FROM fund_profile WHERE long_value > 0`, [], ctx.db);
  const profiles = new Map<string, LookThroughDirect>(rows.map((r) => [r.series_id, directFromProfile(r)]));
  const links: LookThroughLink[] = (await query<Record<string, unknown>>(lookThroughLinksSql(), [], ctx.db)).map((l) => linkOf(l as Parameters<typeof linkOf>[0]));
  const { mixes, passes, settled, unsettled, leiDropped } = completeLookThrough(profiles, links);
  const ids: string[] = []; const json: string[] = [];
  for (const [sid, m] of mixes) { ids.push(sid); json.push(JSON.stringify(m)); }
  await query(`UPDATE fund_profile p SET full_mix = x.m::jsonb FROM unnest($1::text[], $2::text[]) AS x(series_id, m) WHERE p.series_id = x.series_id`, [ids, json], ctx.db);
  const read = [...mixes.values()].filter((m: FullMix) => m.lookThroughPct > 0);
  const how = settled ? `settled after ${passes} pass${passes === 1 ? '' : 'es'}`
    : `not settled after ${passes} passes, the limit (a chain of funds holding funds deeper than that, or a ring of funds holding each other): ${unsettled.length} funds whose shares were still moving, or that hold such a fund (${unsettled.slice(0, 12).join(', ')}${unsettled.length > 12 ? ', ...' : ''}), keep the shares the last pass left them, and the placement does not move them by these shares`;
  ctx.log(`complete look-through (a reading, stored whatever the setting says): ${read.length} funds read through other funds, ${how}; ${read.filter((m) => m.leiPct > 0).length} of them through a fund found by its issuer LEI, ${read.filter((m) => m.mmfPct > 0).length} holding money market funds counted as cash, ${read.filter((m) => (m.altKinds ?? []).length > 0).length} holding alternative funds of the strategies the multistrategy definition counts; ${links.filter((l) => l.how === null).length} holdings in other funds still not found; ${leiDropped} found by LEI left out (leiDropped: the held fund's name does not agree with the holding's own words, or its holdings contradict them)`);
}

export async function storeOptionReadings(ctx: JobContext): Promise<void> {
  const rows = await query<{ series_id: string; long_value: number | null; written_calls: number; purchased_puts: number; written_puts: number; purchased_calls: number; wc_notional: number; pp_notional: number; unplain: number; expirations: number | null; strikes: number | null; wc_min_px: number | null; pp_max_px: number | null; net_assets: number | null }>(
    `SELECT x.*, fp.long_value::float AS long_value FROM (${optionReadingSql()}) x JOIN fund_profile fp ON fp.series_id = x.series_id`, [], ctx.db);
  const ids = rows.map((r) => r.series_id);
  const readings = rows.map((r) => optionReadingOf(r, r.long_value === null ? null : Number(r.long_value)));
  const json = readings.map((o) => JSON.stringify(o));
  await query(`UPDATE fund_profile p SET option_reading = x.m::jsonb FROM unnest($1::text[], $2::text[]) AS x(series_id, m) WHERE p.series_id = x.series_id`, [ids, json], ctx.db);
  ctx.log(`option readings (stored whatever the setting says): ${rows.length} funds whose latest report holds equity options with their terms on file; ${readings.filter((o) => o.unplainOptions > 0).length} of them with an option whose terms are not plain (another currency, a sign the wrong way, no price or size), so no cover is read`);
}

export function lendingCollateralSql(opts: { series?: boolean } = {}): string {
  return `
    WITH latest AS (SELECT series_id, MAX(as_of) AS as_of FROM holdings ${opts.series ? 'WHERE series_id = ANY($1::text[]) ' : ''}GROUP BY series_id),
    h AS (
      SELECT h.series_id, h.value_usd AS v, h.is_cash_collateral, hf.under_series_id AS under,
        CASE WHEN h.is_cash_collateral AND h.cash_collateral_usd > 0 THEN LEAST(h.cash_collateral_usd, h.value_usd) ELSE 0 END AS c,
        CASE WHEN h.asset_cat IN ('STIV','RA') THEN 'cash'
             WHEN h.asset_cat = 'RF' OR h.issuer_cat = 'RF' THEN 'fund'
             ELSE 'kept' END AS bucket,
        COALESCE(h.is_cash_collateral AND h.cash_collateral_usd IS NULL, false) AS no_amount
      FROM holdings h JOIN latest l ON l.series_id = h.series_id AND l.as_of = h.as_of
      LEFT JOIN holding_funds hf ON hf.holding_id = h.id
      WHERE h.value_usd > 0 AND COALESCE(h.asset_cat, '') NOT IN ('DFE','DIR','DCO','DCR','DE','DO','DCM','DFC','DWO')
    ),
    t AS (
      SELECT h.*, up.series_id AS read_through,
        h.c * up.equity_pct / 100 AS t_eq, h.c * up.bond_pct / 100 AS t_bd, h.c * up.cash_pct / 100 AS t_cash,
        h.c * (up.equity_pct + up.bond_pct) / 100 * COALESCE(up.us_pct, 100) / 100 AS t_us,
        h.c * (up.equity_pct + up.bond_pct) / 100 * COALESCE(up.foreign_pct, 0) / 100 AS t_fgn,
        h.c * (up.equity_pct + up.bond_pct) / 100 * COALESCE(up.emerging_pct, 0) / 100 AS t_em,
        h.c * COALESCE(up.us_equity_pct, up.equity_pct * COALESCE(up.us_pct, 100) / 100) / 100 AS t_us_eq,
        h.c * COALESCE(up.foreign_equity_pct, up.equity_pct * COALESCE(up.foreign_pct, 0) / 100) / 100 AS t_fgn_eq,
        h.c * COALESCE(up.foreign_bond_pct, up.bond_pct * COALESCE(up.foreign_pct, 0) / 100) / 100 AS t_fgn_bd
      FROM h LEFT JOIN fund_profile up ON h.bucket = 'fund' AND up.series_id = h.under AND up.series_id <> h.series_id AND up.equity_pct IS NOT NULL
    )
    SELECT series_id,
      bool_and(h.is_cash_collateral IS NOT NULL) AS read,
      COALESCE(SUM(c) FILTER (WHERE bucket IN ('cash', 'fund')), 0)::float AS v,
      COALESCE(SUM(c) FILTER (WHERE bucket = 'cash'), 0)::float AS cash_v,
      COALESCE(SUM(c) FILTER (WHERE bucket = 'fund'), 0)::float AS fund_v,
      COALESCE(SUM(c) FILTER (WHERE read_through IS NOT NULL), 0)::float AS t_v,
      COALESCE(SUM(t_eq), 0)::float AS t_eq_v, COALESCE(SUM(t_bd), 0)::float AS t_bd_v, COALESCE(SUM(t_cash), 0)::float AS t_cash_v,
      COALESCE(SUM(t_us), 0)::float AS t_us_v, COALESCE(SUM(t_fgn), 0)::float AS t_fgn_v, COALESCE(SUM(t_em), 0)::float AS t_em_v,
      COALESCE(SUM(t_us_eq), 0)::float AS t_us_eq_v, COALESCE(SUM(t_fgn_eq), 0)::float AS t_fgn_eq_v, COALESCE(SUM(t_fgn_bd), 0)::float AS t_fgn_bd_v,
      COUNT(*) FILTER (WHERE h.is_cash_collateral AND bucket = 'kept')::int AS kept_marked,
      COUNT(*) FILTER (WHERE no_amount)::int AS no_amount
    FROM t AS h GROUP BY series_id`;
}
export const LENDING_JSON_SQL = `jsonb_build_object('read', x.read, 'v', x.v, 'cashV', x.cash_v, 'fundV', x.fund_v, 'tV', x.t_v, 'tEqV', x.t_eq_v, 'tBdV', x.t_bd_v, 'tCashV', x.t_cash_v, 'tUsV', x.t_us_v, 'tFgnV', x.t_fgn_v, 'tEmV', x.t_em_v, 'tUsEqV', x.t_us_eq_v, 'tFgnEqV', x.t_fgn_eq_v, 'tFgnBdV', x.t_fgn_bd_v, 'keptMarked', x.kept_marked, 'noAmount', x.no_amount)`;

export async function storeLendingCollateral(ctx: JobContext): Promise<void> {
  await ctx.db.query(`UPDATE fund_profile fp SET lending_collateral = ${LENDING_JSON_SQL} FROM (${lendingCollateralSql()}) x WHERE fp.series_id = x.series_id AND fp.long_value > 0`);
  const c = (await query<{ n: string; read: string; held: string; kept: string; no_amount: string }>(
    `SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE (lending_collateral->>'read')::boolean) AS read,
            COUNT(*) FILTER (WHERE (lending_collateral->>'read')::boolean AND (lending_collateral->>'v')::numeric > 0) AS held,
            COALESCE(SUM((lending_collateral->>'keptMarked')::int), 0) AS kept, COALESCE(SUM((lending_collateral->>'noAmount')::int), 0) AS no_amount
     FROM fund_profile WHERE long_value > 0`, [], ctx.db))[0]!;
  const unread = (await query<{ unread: string; none: string }>(`SELECT COUNT(*) FILTER (WHERE lending_collateral IS NOT NULL AND NOT (lending_collateral->>'read')::boolean) AS unread, COUNT(*) FILTER (WHERE lending_collateral IS NULL) AS none FROM fund_profile WHERE long_value > 0`, [], ctx.db))[0]!;
  ctx.log(`securities-lending collateral (stored whatever the settings say): the latest reports of ${c.read} of ${c.n} funds carry the filings' lending marks (${unread.unread} were loaded before the marks were kept, and are read only once their quarter's holdings are loaded again; ${unread.none} have no reading); ${c.held} of them hold marked collateral; ${c.kept} marked stocks or bonds kept, as reinvested cash collateral sits in cash and funds; ${c.no_amount} marks with no amount, nothing left out for them`);
}

export const US_INDEX_SERIES_SQL = `SELECT DISTINCT ON (sc.ticker) sc.ticker, sc.series_id, (SELECT MAX(h.as_of)::text FROM holdings h WHERE h.series_id = sc.series_id) AS as_of
     FROM share_classes sc JOIN funds f ON f.series_id = sc.series_id WHERE sc.ticker = ANY($1::text[]) ORDER BY sc.ticker, ${tickerClassOrder()}`;

export function usIndexDirectSql(opts: { series?: boolean } = {}): string {
  return `
    WITH rl AS (SELECT series_id, MAX(as_of) AS as_of FROM holdings WHERE series_id = ANY($1::text[]) GROUP BY series_id),
    ref AS (
      SELECT x.cusip, x.isin, x.real_cusip FROM (
        SELECT series_id, as_of, cusip, isin, COALESCE(cusip ~ '^[0-9A-Z]{9}$' AND cusip <> '000000000' AND cusip ~ '[0-9]', false) AS real_cusip
        FROM holdings WHERE series_id = ANY($1::text[]) AND asset_cat IN ('EC','EP') AND value_usd > 0) x
      JOIN rl ON rl.series_id = x.series_id AND rl.as_of = x.as_of
    ),
    ref_c AS (SELECT DISTINCT cusip AS c FROM ref WHERE real_cusip),
    ref_i AS (SELECT DISTINCT isin AS i FROM ref WHERE isin IS NOT NULL),
    latest AS (SELECT series_id, MAX(as_of) AS as_of FROM holdings ${opts.series ? 'WHERE series_id = ANY($4::text[]) ' : ''}GROUP BY series_id),
    h AS (
      SELECT h.series_id, h.value_usd AS v, h.cusip, h.isin, COALESCE(h.issuer_country, 'US') AS c,
        COALESCE(h.cusip ~ '^[0-9A-Z]{9}$' AND h.cusip <> '000000000' AND h.cusip ~ '[0-9]', false) AS real_cusip
      FROM holdings h JOIN latest l ON l.series_id = h.series_id AND l.as_of = h.as_of
      WHERE h.asset_cat IN ('EC','EP') AND h.value_usd > 0 AND NOT EXISTS (SELECT 1 FROM holding_funds hf WHERE hf.holding_id = h.id)
        AND COALESCE(h.issuer_cat, '') <> 'RF' AND COALESCE(h.issuer_country, 'US') <> 'US'
    )
    SELECT h.series_id, COALESCE(SUM(h.v) FILTER (WHERE NOT (h.c = ANY($2::text[]))), 0)::float AS ix_v, COALESCE(SUM(h.v) FILTER (WHERE h.c = ANY($3::text[])), 0)::float AS em_v,
      COALESCE(SUM(h.v) FILTER (WHERE h.c = ANY($2::text[])), 0)::float AS terr_v
    FROM h WHERE CASE WHEN h.real_cusip THEN h.cusip IN (SELECT c FROM ref_c) ELSE h.isin IN (SELECT i FROM ref_i) END
    GROUP BY h.series_id`;
}
export const US_INDEX_LINKS_SQL = `SELECT hf.series_id, hf.under_series_id AS under, h.value_usd::float AS v FROM holding_funds hf JOIN holdings h ON h.id = hf.holding_id WHERE hf.under_series_id IS NOT NULL AND h.value_usd IS NOT NULL`;

export async function storeUsIndexShares(ctx: JobContext, tickers: readonly string[] = US_INDEX_FUNDS, previous: Map<string, UsIndexReading> = new Map()): Promise<void | ReadingKeptInstead> {
  const read = await query<{ ticker: string; series_id: string; as_of: string | null }>(US_INDEX_SERIES_SQL, [[...tickers]], ctx.db);
  const newest = (await query<{ d: string | null }>('SELECT MAX(as_of)::text AS d FROM fund_profile', [], ctx.db))[0]?.d ?? null;
  const st = usIndexSetStatus(read, tickers, newest);
  if (!st.ok) {
    const keep = usIndexReadingsToWrite(st, null, previous);
    const kept = await writeUsIndexReadings(ctx, keep.rows);
    ctx.log(`U.S. companies by the broad U.S. index funds (stored whatever the settings say): ${keep.why}`);
    return { keptInstead: st.why, keptFunds: kept };
  }
  const direct = new Map((await query<{ series_id: string; ix_v: number; em_v: number; terr_v: number }>(usIndexDirectSql(), [[...new Set(st.used.map((u) => u.series_id))], US_AND_TERRITORIES, EMERGING], ctx.db))
    .map((r) => [r.series_id, { ixV: Number(r.ix_v), emV: Number(r.em_v), terrV: Number(r.terr_v) }]));
  const prof = await query<{ series_id: string; long_value: number; has_mix: boolean }>('SELECT series_id, long_value::float AS long_value, (equity_pct IS NOT NULL) AS has_mix FROM fund_profile WHERE long_value > 0', [], ctx.db);
  const links = await query<{ series_id: string; under: string; v: number }>(US_INDEX_LINKS_SQL, [], ctx.db);
  const out = usIndexThrough(direct, links.map((l) => ({ series_id: l.series_id, under: l.under, v: Number(l.v) })), new Map(prof.map((p) => [p.series_id, Number(p.long_value)])), new Set(prof.filter((p) => p.has_mix).map((p) => p.series_id)));
  await writeUsIndexReadings(ctx, out);
  const vals = [...out.values()];
  ctx.log(`U.S. companies by the broad U.S. index funds (stored whatever the settings say): the set of ${st.why}; ${direct.size} funds hold stocks counted foreign by their country that those index funds hold (their own holdings; ${vals.filter((v) => v.pct > 0).length} with the funds they hold read through)`);
}

export type UsIndexReading = { pct: number; emPct: number; terrPct: number };
export async function loadUsIndexReadings(db: Queryable): Promise<Map<string, UsIndexReading>> {
  const rows = await query<{ series_id: string; a: number; b: number | null; t: number | null }>(`SELECT series_id, us_index_equity_pct::float AS a, us_index_emerging_pct::float AS b, us_index_territory_pct::float AS t FROM fund_profile WHERE us_index_equity_pct IS NOT NULL`, [], db);
  return new Map(rows.map((r) => [r.series_id, { pct: Number(r.a), emPct: Number(r.b ?? 0), terrPct: Number(r.t ?? 0) }]));
}
async function writeUsIndexReadings(ctx: JobContext, rows: Map<string, UsIndexReading>): Promise<number> {
  const ids = [...rows.keys()]; const vals = [...rows.values()];
  const r = await ctx.db.query(`UPDATE fund_profile p SET us_index_equity_pct = x.a, us_index_emerging_pct = x.b, us_index_territory_pct = x.t FROM unnest($1::text[], $2::numeric[], $3::numeric[], $4::numeric[]) AS x(series_id, a, b, t) WHERE p.series_id = x.series_id`,
    [ids, vals.map((v) => v.pct), vals.map((v) => v.emPct), vals.map((v) => v.terrPct)]);
  return r.rowCount ?? 0;
}

export interface ReadingKeptInstead { keptInstead: string; keptFunds: number }
const keptInsteadOf = (v: unknown): ReadingKeptInstead | null =>
  v && typeof v === 'object' && typeof (v as ReadingKeptInstead).keptInstead === 'string' ? (v as ReadingKeptInstead) : null;

export const PROFILE_READING_STATEMENT_LIMIT = '10min';
export const PROFILE_READING_STATEMENT_LIMIT_MS = 10 * 60_000;
export const PROFILE_READINGS_BUDGET_MS = 40 * 60_000;
export const PROFILE_KEPT_WRITE_LIMIT = '2min';

/**
 * One of the profile build's new readings. `run` writes it; `ifNotStored`, where given, puts back what must not be lost
 * when it fails or is not started; `limitMs` is a statement time limit under the 10 minutes (for the tests).
 */
export interface ProfileReading { name: string; run: (ctx: JobContext) => Promise<unknown>; ifNotStored?: (ctx: JobContext) => Promise<unknown>; limitMs?: number; ruleOn?: string | null; kept?: number; key?: ReadingKey }

export type ReadingKey = 'bond' | 'lending' | 'usIndex' | 'fullMix' | 'options' | 'intl3y' | 'deriv' | 'strategy';
export const READING_KEYS: readonly ReadingKey[] = ['bond', 'lending', 'usIndex', 'fullMix', 'options', 'intl3y', 'deriv', 'strategy'];

const READING_RULES: Record<ReadingKey, { peers: Array<[string, unknown]>; scoring: string[] }> = {
  bond: { peers: [['bondDurationFromFiling', true], ['securitizedByCurrency', true], ['bondDurationLines', 'anchored']], scoring: [] },
  lending: { peers: [['lendingCollateralLeftOut', true]], scoring: [] },
  usIndex: { peers: [['usByIndexFunds', true]], scoring: [] },
  fullMix: { peers: [['lookThroughComplete', true], ['alternativesBoundary', true]], scoring: [] },
  options: { peers: [['optionFundsByHoldings', true], ['strategyWordsYieldToHoldings', true], ['optionOverlaysByHoldings', true], ['optionIncomeNameWords', true]], scoring: [] },
  intl3y: { peers: [['intlLongerTermPlacement', true]], scoring: ['internationalStyleScored', 'intlStyleOnThreeYearReading'] },
  deriv: { peers: [['derivExposurePlacement', true], ['multiAssetOverlayGroup', true], ['derivStockFundToAlternatives', true]], scoring: [] },
  strategy: { peers: [['strategyTextAllocation', true]], scoring: [] },
};

export function readingRuleOn(key: ReadingKey, s: Settings, run: Record<string, unknown> | null): string | null {
  const r = READING_RULES[key];
  const peers = s.peers as unknown as Record<string, unknown>; const scoring = s.scoring as unknown as Record<string, unknown>;
  for (const [name, v] of r.peers) if (peers[name] === v) return `peers.${name}`;
  for (const name of r.scoring) if (scoring[name] === true) return `scoring.${name}`;
  for (const [name, v] of r.peers) if (run && run[name] === v) return `peers.${name} (the peer run in effect)`;
  return null;
}

/** The groups switched on in peer_groups. */
export const ACTIVE_GROUP_CODES_SQL = 'SELECT code FROM peer_groups WHERE active';

export const RUN_IN_EFFECT_SETTINGS_SQL = 'SELECT settings FROM peer_runs WHERE id = (SELECT MAX(id) FROM peer_runs WHERE finished_at IS NOT NULL)';

const KEPT_COLUMNS: Partial<Record<ReadingKey, { columns: Array<[string, 'numeric' | 'integer' | 'jsonb']>; fgnVCcy?: boolean; perLongValue?: boolean }>> = {
  bond: { columns: [['duration_from_filing_years', 'numeric'], ['floating_pct', 'numeric'], ['foreign_pct_by_currency', 'numeric'], ['rate_deriv_count', 'integer']], fgnVCcy: true },
  lending: { columns: [['lending_collateral', 'jsonb']], perLongValue: true },
  fullMix: { columns: [['full_mix', 'jsonb']] },
  options: { columns: [['option_reading', 'jsonb']] },
  intl3y: { columns: [['intl_size_percentile_3y', 'numeric'], ['intl_style_tilt_3y', 'numeric'], ['intl_reports_3y', 'integer'], ['intl_style_reports_3y', 'integer']] },
  deriv: { columns: [['deriv_exposure', 'jsonb']] },
};
const LENDING_DOLLAR_KEYS = ['v', 'cashV', 'fundV', 'tV', 'tEqV', 'tBdV', 'tCashV', 'tUsV', 'tFgnV', 'tEmV', 'tUsEqV', 'tFgnEqV', 'tFgnBdV'] as const;
const STOCKS_AND_BONDS_SQL = "((direct->>'us_v')::numeric + (direct->>'fgn_v')::numeric)::float";
export const KEPT_TOTALS_SQL = `SELECT series_id, long_value::float AS long_value, ${STOCKS_AND_BONDS_SQL} AS sb_v FROM fund_profile WHERE series_id = ANY($1::text[])`;

export async function loadKeptReadings(db: Queryable, key: ReadingKey): Promise<Array<Record<string, unknown>>> {
  const spec = KEPT_COLUMNS[key]; if (!spec) return [];
  const cols = spec.columns.map(([c]) => c);
  const extra = [...(spec.fgnVCcy ? ["direct->'fgn_v_ccy' AS fgn_v_ccy", `${STOCKS_AND_BONDS_SQL} AS kept_sb_v`] : []), ...(spec.perLongValue ? ['long_value::float AS kept_long_value'] : [])];
  return query<Record<string, unknown>>(`SELECT series_id, ${[...cols, ...extra].join(', ')} FROM fund_profile WHERE ${cols.map((c) => `${c} IS NOT NULL`).join(' OR ')}`, [], db);
}

export function keptAtNewTotals(key: ReadingKey, rows: ReadonlyArray<Record<string, unknown>>, now: ReadonlyMap<string, { longValue: number | null; sbV: number | null }>): Array<Record<string, unknown>> {
  const spec = KEPT_COLUMNS[key];
  const pos = (v: unknown): number | null => { const x = v === null || v === undefined ? NaN : Number(v); return Number.isFinite(x) && x > 0 ? x : null; };
  const ratio = (a: unknown, b: unknown): number | null => { const x = pos(a); const y = pos(b); return x !== null && y !== null ? x / y : null; };
  const out: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    const cur = now.get(String(row.series_id)); if (!cur) continue;
    const { kept_long_value: oldLong, kept_sb_v: oldSb, ...r } = row;
    if (spec?.perLongValue && r.lending_collateral && typeof r.lending_collateral === 'object' && !Array.isArray(r.lending_collateral)) {
      const k = ratio(cur.longValue, oldLong); if (k === null) continue;
      const lc = { ...(r.lending_collateral as Record<string, unknown>) };
      for (const f of LENDING_DOLLAR_KEYS) { const x = Number(lc[f]); if (lc[f] !== null && lc[f] !== undefined && Number.isFinite(x)) lc[f] = x * k; }
      r.lending_collateral = lc;
    }
    if (spec?.fgnVCcy && r.fgn_v_ccy !== null && r.fgn_v_ccy !== undefined) {
      const k = ratio(cur.sbV, oldSb); const x = Number(r.fgn_v_ccy);
      r.fgn_v_ccy = x === 0 ? 0 : k === null || !Number.isFinite(x) ? null : x * k;   // (none is none at any total)
    }
    out.push(r);
  }
  return out;
}

async function writeKeptReadings(db: Queryable, key: ReadingKey, rows: ReadonlyArray<Record<string, unknown>>): Promise<number> {
  const spec = KEPT_COLUMNS[key]; if (!spec || !rows.length) return 0;
  const totals = await query<{ series_id: string; long_value: number | null; sb_v: number | null }>(KEPT_TOTALS_SQL, [rows.map((r) => String(r.series_id))], db);
  const put = keptAtNewTotals(key, rows, new Map(totals.map((t) => [t.series_id, { longValue: t.long_value === null ? null : Number(t.long_value), sbV: t.sb_v === null ? null : Number(t.sb_v) }])));
  if (!put.length) return 0;
  const sets = [...spec.columns.map(([c]) => `${c} = x.${c}`), ...(spec.fgnVCcy ? ["direct = CASE WHEN x.fgn_v_ccy IS NULL THEN p.direct ELSE p.direct || jsonb_build_object('fgn_v_ccy', x.fgn_v_ccy) END"] : [])];
  const types = ['series_id text', ...spec.columns.map(([c, t]) => `${c} ${t}`), ...(spec.fgnVCcy ? ['fgn_v_ccy jsonb'] : [])];
  await query(`UPDATE fund_profile p SET ${sets.join(', ')} FROM jsonb_to_recordset($1::jsonb) AS x(${types.join(', ')}) WHERE p.series_id = x.series_id`, [JSON.stringify(put)], db);
  return put.length;
}

export function profileReadings(previousUsIndex: Map<string, UsIndexReading>, o: { rules?: Partial<Record<ReadingKey, string | null>>; kept?: Partial<Record<ReadingKey, Array<Record<string, unknown>>>> } = {}): ProfileReading[] {
  const keptOf = (key: ReadingKey): Pick<ProfileReading, 'ifNotStored' | 'kept' | 'ruleOn' | 'key'> => {
    const rows = o.kept?.[key];
    return { key, ruleOn: o.rules?.[key] ?? null, ...(rows ? { kept: rows.length, ifNotStored: (c: JobContext) => writeKeptReadings(c.db, key, rows) } : {}) };
  };
  return [
    { name: 'the bond readings (duration from the filing, floating-rate share, foreign share by currency)', run: storeBondReadings, ...keptOf('bond') },
    { name: 'the securities-lending collateral', run: storeLendingCollateral, ...keptOf('lending') },
    { name: 'the U.S. companies by the broad U.S. index funds', run: (c) => storeUsIndexShares(c, US_INDEX_FUNDS, previousUsIndex), ifNotStored: (c) => writeUsIndexReadings(c, previousUsIndex), ruleOn: o.rules?.usIndex ?? null, kept: previousUsIndex.size, key: 'usIndex' },
    { name: 'the completed look-through', run: storeFullLookThrough, ...keptOf('fullMix') },
    { name: 'the option readings', run: storeOptionReadings, ...keptOf('options') },
    { name: 'the international three-year positions', run: intlLongerTermPositions, ...keptOf('intl3y') },
    { name: 'the exposure through derivatives and short sales', run: storeDerivExposure, ...keptOf('deriv') },
  ];
}

export interface ReadingNotStored { reading: ProfileReading; why: string; keptBack: boolean; keptFunds?: number }

/**
 * Pure: the plain message of a universe run that ends partial: a reading not stored that a switched-on rule reads, and
 * what the build used instead. Null when no such reading was missed.
 */
export function partialMessageOf(notStored: readonly ReadingNotStored[]): string | null {
  const parts = notStored.filter((n) => n.reading.ruleOn).map((n) => {
    const k = n.keptBack && n.keptFunds !== undefined ? n.keptFunds : n.reading.kept ?? 0;
    const used = !n.keptBack && k > 0 ? 'its readings from the build before could not be put back either, so the rule reads none this time'
      : k === 0 ? 'no fund in this build had a reading of it from the build before, so the rule reads none this time'
      : k === 1 ? '1 fund keeps its reading from the build before, and the placement and the scores use it'
      : `${k.toLocaleString('en-US')} funds keep their readings from the build before, and the placement and the scores use them`;
    return `${n.reading.name} (${n.why}), which a rule that is switched on reads (${n.reading.ruleOn}): ${used}`;
  });
  return parts.length ? `The profile build did not store ${parts.join('; and ')}. The rest of the run went on. Its log says what went wrong. When that is solved, run the universe job again, ${MAKE_AGAIN}.` : null;
}
const MAKE_AGAIN = 'then run the scores, the screening and the replacement searches again';

export async function storeProfileReadings(ctx: JobContext, readings: readonly ProfileReading[], now: () => number = Date.now): Promise<{ stored: string[]; failed: string[]; skipped: string[]; notStored: ReadingNotStored[] }> {
  const out = { stored: [] as string[], failed: [] as string[], skipped: [] as string[], notStored: [] as ReadingNotStored[] };
  const minutes = PROFILE_READINGS_BUDGET_MS / 60_000;
  const keep = async (r: ProfileReading): Promise<{ keptBack: boolean; keptFunds?: number }> => {
    if (!r.ifNotStored) return { keptBack: false };
    try {
      const n = await atomically(ctx.db, (db) => r.ifNotStored!({ ...ctx, db: db as pg.Pool }), { statementTimeout: PROFILE_KEPT_WRITE_LIMIT });
      return typeof n === 'number' ? { keptBack: true, keptFunds: n } : { keptBack: true };
    } catch (e) { ctx.log(`WARNING: ${r.name}: what it keeps from the build before could not be put back either (${(e as Error).message.slice(0, 200)})`); return { keptBack: false }; }
  };
  const started = now(); const deadline = started + PROFILE_READINGS_BUDGET_MS;
  // each statement's limit set just before it is sent: the smaller of the reading's limit and the time left
  const capped = (db: Queryable, limitMs: number): Queryable => ({
    query: async (text: string, params?: unknown[]) => {
      const left = deadline - now();
      if (left <= 0) throw new Error(`the new readings had used their ${minutes} minutes`);
      await db.query("SELECT set_config('statement_timeout', $1, true)", [`${Math.max(1, Math.ceil(Math.min(limitMs, left)))}ms`]);
      return db.query(text, params);
    },
  }) as unknown as Queryable;
  for (const r of readings) {
    const limitMs = Math.min(r.limitMs ?? PROFILE_READING_STATEMENT_LIMIT_MS, PROFILE_READING_STATEMENT_LIMIT_MS);
    const left = deadline - now();
    if (left <= 0) {
      out.skipped.push(r.name);
      ctx.log(`WARNING: not started by this profile build: ${r.name}; the new readings had used their ${minutes} minutes; the profile's own columns are complete${r.ifNotStored ? ', and the readings of the build before are kept' : ''}`);
      out.notStored.push({ reading: r, why: `not started: the new readings had used their ${minutes} minutes`, ...(await keep(r)) });
      continue;
    }
    try {
      const res = await atomically(ctx.db, (db) => r.run({ ...ctx, db: capped(db, limitMs) as pg.Pool }), { statementTimeout: `${Math.max(1, Math.ceil(Math.min(limitMs, left)))}ms` });
      out.stored.push(r.name);
      const instead = keptInsteadOf(res);
      if (instead) out.notStored.push({ reading: r, why: instead.keptInstead, keptBack: true, keptFunds: instead.keptFunds });
    } catch (e) {
      out.failed.push(r.name);
      const why = (e as Error).message.slice(0, 200);
      ctx.log(`WARNING: not stored by this profile build: ${r.name} (${why}); its step was rolled back, and the profile's own columns are complete${r.ifNotStored ? ', and the readings of the build before are kept' : ''}`);
      out.notStored.push({ reading: r, why, ...(await keep(r)) });
    }
  }
  return out;
}

const HOLDINGS_RELOAD = 'read with the holdings of the next quarter, or by the job nport with holdings=true force=true';
const LOAD_NEEDED: Partial<Record<ReadingKey, { settings: Array<[string, unknown]>; sql: string; empty: string; load: string }>> = {
  bond: { settings: [['bondDurationFromFiling', true]], sql: 'SELECT COUNT(*) FILTER (WHERE floating_pct IS NOT NULL) AS applies, COUNT(*) FILTER (WHERE floating_pct > 0) AS loaded FROM fund_profile',
    empty: "no fund's latest report has a bond at a floating rate", load: `the coupon types, ${HOLDINGS_RELOAD}` },
  lending: { settings: [['lendingCollateralLeftOut', true]], sql: "SELECT COUNT(*) FILTER (WHERE lending_collateral IS NOT NULL) AS applies, COUNT(*) FILTER (WHERE (lending_collateral->>'read')::boolean) AS loaded FROM fund_profile WHERE long_value > 0",
    empty: "no fund's latest report carries the filings' lending marks", load: `the lending marks, ${HOLDINGS_RELOAD}` },
  options: { settings: [['optionFundsByHoldings', true], ['strategyWordsYieldToHoldings', true], ['optionOverlaysByHoldings', true], ['optionIncomeNameWords', true]], sql: 'SELECT COUNT(*) AS applies, COUNT(*) FILTER (WHERE option_reading IS NOT NULL) AS loaded FROM fund_profile WHERE long_value > 0',
    empty: "no fund's latest report holds equity options with their terms on file", load: `the option terms, ${HOLDINGS_RELOAD}` },
  intl3y: { settings: [['intlLongerTermPlacement', true]], sql: 'SELECT COUNT(*) FILTER (WHERE intl_size_coverage_pct IS NOT NULL) AS applies, COUNT(*) FILTER (WHERE intl_size_percentile_3y IS NOT NULL) AS loaded FROM fund_profile',
    empty: 'no fund has a three-year position', load: 'the international history, read by the second part of the first load, or by the job intl-style-history with latest=13' },
  deriv: { settings: [['derivExposurePlacement', true], ['multiAssetOverlayGroup', true], ['derivStockFundToAlternatives', true]], sql: "SELECT COUNT(*) AS applies, COUNT(*) FILTER (WHERE (deriv_exposure->>'rows')::int > 0) AS loaded FROM fund_profile WHERE long_value > 0",
    empty: "no fund's latest report carries the notional amounts of its futures, forwards and swaps", load: `the notional amounts, ${HOLDINGS_RELOAD}` },
  strategy: { settings: [['strategyTextAllocation', true]], sql: 'SELECT (SELECT COUNT(*) FROM fund_profile WHERE long_value > 0) AS applies, (SELECT COUNT(*) FROM fund_strategy_text) AS loaded',
    empty: 'no fund has a prospectus strategy text on file', load: 'the strategy texts, read with the prospectuses, or by the job riskreturn with strategyOnly=true' },
};
export const STRATEGY_READING_NAME = 'the prospectus strategy texts';

/**
 * Pure: the switched-on setting that reads a reading and needs its load (today's settings, else the peer run in
 * effect's), or null.
 */
export function loadRuleOn(key: ReadingKey, s: Settings, run: Record<string, unknown> | null): string | null {
  const need = LOAD_NEEDED[key]; if (!need) return null;
  const peers = s.peers as unknown as Record<string, unknown>;
  for (const [name, v] of need.settings) if (peers[name] === v) return `peers.${name}`;
  for (const [name, v] of need.settings) if (run && run[name] === v) return `peers.${name} (the peer run in effect)`;
  return null;
}

export interface ReadingNotLoaded { reading: string; ruleOn: string; applies: number; empty: string; load: string }

export async function readingsNotLoaded(ctx: JobContext, stored: ReadonlyArray<Pick<ProfileReading, 'name' | 'key'>>, run: Record<string, unknown> | null): Promise<ReadingNotLoaded[]> {
  const out: ReadingNotLoaded[] = [];
  for (const r of stored) {
    const need = r.key ? LOAD_NEEDED[r.key] : undefined; const ruleOn = r.key ? loadRuleOn(r.key, ctx.settings, run) : null;
    if (!need || !ruleOn) continue;
    try {
      const c = (await atomically(ctx.db, (db) => query<{ applies: string | number; loaded: string | number }>(need.sql, [], db), { statementTimeout: '1min' }))[0];
      const applies = Number(c?.applies); const loaded = Number(c?.loaded);
      if (Number.isFinite(applies) && applies > 0 && loaded === 0) out.push({ reading: r.name, ruleOn, applies, empty: need.empty, load: need.load });
    } catch (e) { ctx.log(`WARNING: could not check whether the data of ${r.name} was loaded (${(e as Error).message.slice(0, 200)})`); }
  }
  return out;
}

/** Pure: the plain message for readings stored empty for want of their load. */
export function notLoadedMessageOf(notLoaded: readonly ReadingNotLoaded[], afterNotStored = false): string | null {
  if (!notLoaded.length) return null;
  const parts = notLoaded.map((n) => `${n.reading} empty for every fund: ${n.empty} (0 of ${n.applies.toLocaleString('en-US')} funds). The rule that uses it (${n.ruleOn}) starts to count with this data: ${n.load}`);
  return `The profile build stored ${parts.join('; and ')}. When the data is there, run the universe job again${afterNotStored ? '' : `, ${MAKE_AGAIN}`}.`;
}

export interface ProfileReadingsReport { partial: string | null; notStored: number; notLoaded?: number }

/**
 * Build fund_profile for every series with holdings (latest reported quarter). `opts.readings` is for the tests (a
 * reading that fails on purpose); the job passes nothing. `opts.report` is told what became of the new readings.
 */
export async function buildFundProfiles(ctx: JobContext, opts: { readings?: (previousUsIndex: Map<string, UsIndexReading>, o?: Parameters<typeof profileReadings>[1]) => ProfileReading[]; report?: (r: ProfileReadingsReport) => void } = {}): Promise<number> {
  await findFundHoldings(ctx);
  const previousUsIndex = await loadUsIndexReadings(ctx.db);
  const runInEffect = (await query<{ settings: Record<string, unknown> | null }>(RUN_IN_EFFECT_SETTINGS_SQL, [], ctx.db))[0]?.settings ?? null;
  const rules = Object.fromEntries(READING_KEYS.map((k) => [k, readingRuleOn(k, ctx.settings, runInEffect)])) as Record<ReadingKey, string | null>;
  const kept: Partial<Record<ReadingKey, Array<Record<string, unknown>>>> = {};
  for (const k of READING_KEYS) if (rules[k] && KEPT_COLUMNS[k]) kept[k] = await loadKeptReadings(ctx.db, k);
  await query('DELETE FROM fund_profile', [], ctx.db);
  const sql = `
    WITH latest AS (
      SELECT series_id, MAX(as_of) AS as_of FROM holdings GROUP BY series_id
    ),
    h AS (
      SELECT h.*, (hf.holding_id IS NOT NULL) AS is_fund FROM holdings h JOIN latest l ON l.series_id = h.series_id AND l.as_of = h.as_of
      LEFT JOIN holding_funds hf ON hf.holding_id = h.id
      WHERE h.value_usd IS NOT NULL
    ),
    -- a Treasury bond that two or more reports name as inflation-protected is one where a report shortens its name
    tips AS (
      SELECT cusip FROM h
      WHERE issuer_cat = 'UST' AND cusip ~ '^[0-9A-Z]{9}$' AND (issuer_title ~* 'TIPS|Inflation' OR issuer_name ~* 'Inflation')
      GROUP BY cusip HAVING COUNT(DISTINCT series_id) >= 2
    ),
    cs AS (
      SELECT series_id, CASE WHEN COUNT(*) FILTER (WHERE coupon_rate > 0) >= 10 AND MAX(coupon_rate) <= 0.3 THEN 100.0 ELSE 1.0 END AS k
      FROM h WHERE value_usd > 0 AND asset_cat IN ${DEBT} GROUP BY series_id
    ),
    cls AS (
      SELECT h.series_id, as_of, accession, value_usd, asset_cat, coupon_rate * COALESCE(cs.k, 1) AS coupon_rate, COALESCE(cs.k, 1) AS coupon_scale, payoff_profile,
        CASE
          WHEN asset_cat IN ('DFE','DIR','DCO','DCR','DE','DO','DCM','DFC','DWO') THEN 'deriv'
          WHEN asset_cat IN ('STIV','RA') THEN 'cash'
          WHEN is_fund OR asset_cat = 'RF' OR issuer_cat = 'RF' THEN 'fof'
          WHEN asset_cat IN ('EC','EP') THEN 'equity'
          WHEN asset_cat IN ${DEBT} THEN 'bond'
          ELSE 'other' END AS bucket,
        issuer_country, issuer_cat, issuer_name, issuer_title, maturity_date, ticker, currency,
        (issuer_cat = 'UST' AND (issuer_title ~* 'TIPS|Inflation|\\mTII\\M|TSY INFL|INFL IX' OR issuer_name ~* 'Inflation' OR cusip IN (SELECT cusip FROM tips))) AS is_tips
      FROM h LEFT JOIN cs ON cs.series_id = h.series_id WHERE value_usd > 0
    ),
    tot AS (
      SELECT series_id, MAX(as_of) AS as_of, MAX(accession) AS accession, COUNT(*) AS n,
        SUM(CASE WHEN bucket <> 'deriv' THEN value_usd ELSE 0 END) AS long_value,
        SUM(CASE WHEN bucket = 'equity' THEN value_usd ELSE 0 END) AS eq_v,
        SUM(CASE WHEN bucket = 'bond' THEN value_usd ELSE 0 END) AS bd_v,
        SUM(CASE WHEN bucket = 'cash' THEN value_usd ELSE 0 END) AS cash_v,
        SUM(CASE WHEN bucket = 'other' THEN value_usd ELSE 0 END) AS oth_v,
        SUM(CASE WHEN bucket = 'fof' THEN value_usd ELSE 0 END) AS fof_v,
        SUM(CASE WHEN bucket IN ('equity','bond') AND (issuer_country = 'US' OR issuer_country IS NULL) THEN value_usd ELSE 0 END) AS us_v,
        SUM(CASE WHEN bucket IN ('equity','bond') AND issuer_country IS NOT NULL AND issuer_country <> 'US' THEN value_usd ELSE 0 END) AS fgn_v,
        SUM(CASE WHEN bucket IN ('equity','bond') AND issuer_country = ANY($1) THEN value_usd ELSE 0 END) AS em_v,
        SUM(CASE WHEN bucket = 'equity' AND (issuer_name ~* '\\mREIT\\M|Realty|Real Estate|Properties\\M|Property Trust|Apartment|Storage' OR issuer_title ~* '\\mREIT\\M|Real Estate') THEN value_usd ELSE 0 END) AS re_v,
        SUM(CASE WHEN bucket = 'bond' AND issuer_cat IN ('UST','USGA','USGSE') THEN value_usd ELSE 0 END) AS govt_v,
        SUM(CASE WHEN bucket = 'bond' AND issuer_cat = 'MUN' THEN value_usd ELSE 0 END) AS muni_v,
        SUM(CASE WHEN bucket = 'bond' AND asset_cat = 'DBT' AND issuer_cat = 'CORP' THEN value_usd ELSE 0 END) AS corp_v,
        SUM(CASE WHEN bucket = 'bond' AND issuer_country = ANY($1) THEN value_usd ELSE 0 END) AS embd_v,
        SUM(CASE WHEN bucket = 'bond' AND currency IS NOT NULL AND currency <> 'USD' THEN value_usd ELSE 0 END) AS nonusd_v,
        MAX(coupon_scale) AS coupon_scale,
        SUM(CASE WHEN bucket = 'bond' AND is_tips THEN value_usd ELSE 0 END) AS tips_v,
        -- maturity from plain debt only: mortgage and asset-backed pools carry 20-30 year stated
        -- maturities but pay down much sooner, so they are left out of the average
        SUM(CASE WHEN bucket = 'bond' AND asset_cat = 'DBT' AND maturity_date IS NOT NULL THEN value_usd ELSE 0 END) AS mat_v,
        SUM(CASE WHEN bucket = 'bond' AND asset_cat = 'DBT' AND maturity_date IS NOT NULL THEN value_usd * LEAST(30, GREATEST(0, (maturity_date - as_of)::numeric / 365.25)) ELSE 0 END) AS mat_wy,
        -- duration: plain bonds at par from coupon and years to maturity; mortgage pools about five years; other asset-backed about three; loans float
        SUM(CASE WHEN bucket = 'bond' AND (asset_cat <> 'DBT' OR maturity_date IS NOT NULL) THEN value_usd ELSE 0 END) AS dur_v,
        SUM(CASE WHEN bucket = 'bond' AND asset_cat = 'DBT' AND maturity_date IS NOT NULL THEN value_usd * (CASE WHEN COALESCE(coupon_rate, 0) > 0 THEN (1 - power(1 + coupon_rate / 100.0, -LEAST(30, GREATEST(0, (maturity_date - as_of)::numeric / 365.25)))) / (coupon_rate / 100.0) ELSE LEAST(30, GREATEST(0, (maturity_date - as_of)::numeric / 365.25)) END)
                 WHEN bucket = 'bond' AND asset_cat = 'ABS-MBS' THEN value_usd * 5.0
                 WHEN bucket = 'bond' AND asset_cat IN ('ABS-APCP','ABS-CBDO','ABS-O','SN') THEN value_usd * 3.0
                 WHEN bucket = 'bond' AND asset_cat = 'LON' THEN value_usd * 0.25 ELSE 0 END) AS dur_wy,
        SUM(CASE WHEN bucket = 'bond' AND asset_cat = 'LON' THEN value_usd ELSE 0 END) AS loan_v,
        SUM(CASE WHEN bucket = 'bond' AND (asset_cat = 'LON' OR (asset_cat = 'DBT' AND issuer_cat = 'CORP' AND coupon_rate >= 6.5)) THEN value_usd ELSE 0 END) AS hy_v,
        COUNT(*) FILTER (WHERE bucket = 'deriv') AS deriv_n,
        COUNT(*) FILTER (WHERE asset_cat = 'DE') AS eq_deriv_n,
        COUNT(*) FILTER (WHERE asset_cat = 'DCO') AS com_deriv_n,
        COUNT(*) FILTER (WHERE bucket = 'deriv' AND payoff_profile = 'Short') AS short_deriv_n
      FROM cls GROUP BY series_id
    )
    INSERT INTO fund_profile (series_id, as_of, accession, holdings_count, long_value, corp_pct, nonusd_pct, plus_sector_pct, coupon_scale, direct, equity_pct, bond_pct, cash_pct, other_pct, fund_of_funds_pct, us_pct, foreign_pct, emerging_pct, real_estate_pct, govt_pct, muni_pct, tips_pct, avg_years_to_maturity, duration_years, loan_pct, hy_proxy_pct, deriv_count, equity_deriv_count, commodity_deriv_count, short_deriv_count)
    SELECT series_id, as_of, accession, n, long_value,
      CASE WHEN bd_v > 0 THEN 100 * corp_v / bd_v END,
      CASE WHEN bd_v > 0 THEN 100 * nonusd_v / bd_v END,
      -- the "plus" sectors of a core-plus bond fund: the below-investment-grade proxy, emerging-market issuers, bonds not in dollars
      CASE WHEN bd_v > 0 THEN LEAST(100, 100 * (hy_v + embd_v + nonusd_v) / bd_v) END,
      coupon_scale,
      jsonb_build_object('eq_v', eq_v, 'bd_v', bd_v, 'cash_v', cash_v, 'oth_v', oth_v, 'fof_v', fof_v, 'us_v', us_v, 'fgn_v', fgn_v, 'em_v', em_v),
      CASE WHEN long_value > 0 THEN 100 * eq_v / long_value END,
      CASE WHEN long_value > 0 THEN 100 * bd_v / long_value END,
      CASE WHEN long_value > 0 THEN 100 * cash_v / long_value END,
      CASE WHEN long_value > 0 THEN 100 * oth_v / long_value END,
      CASE WHEN long_value > 0 THEN 100 * fof_v / long_value END,
      CASE WHEN (us_v + fgn_v) > 0 THEN 100 * us_v / (us_v + fgn_v) END,
      CASE WHEN (us_v + fgn_v) > 0 THEN 100 * fgn_v / (us_v + fgn_v) END,
      CASE WHEN (us_v + fgn_v) > 0 THEN 100 * em_v / (us_v + fgn_v) END,
      CASE WHEN eq_v > 0 THEN 100 * re_v / eq_v END,
      CASE WHEN bd_v > 0 THEN 100 * govt_v / bd_v END,
      CASE WHEN bd_v > 0 THEN 100 * muni_v / bd_v END,
      CASE WHEN bd_v > 0 THEN 100 * tips_v / bd_v END,
      CASE WHEN mat_v > 0 THEN mat_wy / mat_v END,
      CASE WHEN dur_v > 0 THEN dur_wy / dur_v END,
      CASE WHEN bd_v > 0 THEN 100 * loan_v / bd_v END,
      CASE WHEN bd_v > 0 THEN 100 * hy_v / bd_v END,
      deriv_n, eq_deriv_n, com_deriv_n, short_deriv_n
    FROM tot`;
  const res = await ctx.db.query(sql, [EMERGING]);
  await lookThrough(ctx);
  await originShares(ctx);
  await countryShares(ctx);
  await internationalMeasures(ctx);
  // sector shares from issuer SIC codes: each stock holding is matched to a registrant by ticker, else by the first six
  // characters of its CUSIP, else by normalized name; the largest sector's share is taken over all stock value, matched
  // or not, so thin coverage cannot make a fund look concentrated
  await query(
    `WITH latest AS (SELECT series_id, MAX(as_of) AS as_of FROM holdings GROUP BY series_id),
     eq AS (
       SELECT h.series_id, h.value_usd, UPPER(h.ticker) AS ticker, h.cusip, h.issuer_name
       FROM holdings h JOIN latest l ON l.series_id = h.series_id AND l.as_of = h.as_of
       WHERE h.asset_cat IN ('EC', 'EP') AND h.value_usd > 0 AND NOT EXISTS (SELECT 1 FROM holding_funds hf WHERE hf.holding_id = h.id)
     ),
     byticker AS (SELECT DISTINCT ON (ticker) ticker, cik FROM company_tickers WHERE ticker !~ '[-.^]' ORDER BY ticker, cik),
     m1 AS (SELECT eq.*, bt.cik AS cik1 FROM eq LEFT JOIN byticker bt ON bt.ticker = eq.ticker),
     c6 AS (SELECT substr(cusip, 1, 6) AS c6, MIN(cik1) AS cik FROM m1 WHERE cik1 IS NOT NULL AND cusip ~ '^[0-9A-Z]{9}$' GROUP BY 1 HAVING COUNT(DISTINCT cik1) = 1),
     m2 AS (SELECT m1.*, COALESCE(m1.cik1, c6.cik) AS cik2 FROM m1 LEFT JOIN c6 ON m1.cik1 IS NULL AND m1.cusip ~ '^[0-9A-Z]{9}$' AND c6.c6 = substr(m1.cusip, 1, 6)),
     m3 AS (SELECT m2.series_id, m2.value_usd, COALESCE(m2.cik2, nm.cik) AS cik FROM m2 LEFT JOIN issuer_names nm ON m2.cik2 IS NULL AND nm.norm = norm_issuer(m2.issuer_name)),
     sec AS (SELECT m3.series_id, s.sector, SUM(m3.value_usd) AS v FROM m3 LEFT JOIN issuer_sic s ON s.cik = m3.cik GROUP BY 1, 2),
     agg AS (SELECT series_id, SUM(v) AS tot, COALESCE(SUM(v) FILTER (WHERE sector IS NOT NULL), 0) AS matched FROM sec GROUP BY 1),
     top AS (SELECT DISTINCT ON (series_id) series_id, sector, v FROM sec WHERE sector IS NOT NULL ORDER BY series_id, v DESC)
     UPDATE fund_profile fp SET sector_top = top.sector, sector_top_pct = CASE WHEN top.v IS NULL THEN 0 ELSE 100 * top.v / agg.tot END, sector_matched_pct = 100 * agg.matched / agg.tot
     FROM agg LEFT JOIN top ON top.series_id = agg.series_id WHERE fp.series_id = agg.series_id AND agg.tot > 0`, [], ctx.db);
  const cov = (await query<{ funds: string; matched: string; weighted: string }>(
    `SELECT COUNT(*) AS funds, COUNT(*) FILTER (WHERE sector_matched_pct >= 50) AS matched, ROUND(AVG(sector_matched_pct), 1) AS weighted FROM fund_profile WHERE equity_pct >= 50 AND sector_matched_pct IS NOT NULL`, [], ctx.db))[0]!;
  ctx.log(`sector match: ${cov.weighted}% of stock holdings value carries a sector on average over ${cov.funds} stock funds; ${cov.matched} of them have half or more matched`);
  // size and style from company profiles via ticker
  await query(
    `WITH latest AS (SELECT series_id, MAX(as_of) AS as_of FROM holdings GROUP BY series_id),
     eq AS (
       SELECT h.series_id, h.value_usd, cp.cap_percentile, cp.style_score
       FROM holdings h JOIN latest l ON l.series_id = h.series_id AND l.as_of = h.as_of
       LEFT JOIN company_tickers ct ON ct.ticker = ${stockTickerSql('h.ticker')}
       LEFT JOIN company_profile cp ON cp.cik = ct.cik
       WHERE h.asset_cat IN ('EC','EP') AND h.value_usd > 0 AND NOT EXISTS (SELECT 1 FROM holding_funds hf WHERE hf.holding_id = h.id)
     ),
     ranked AS (
       SELECT series_id, value_usd, cap_percentile, style_score,
         SUM(value_usd) OVER (PARTITION BY series_id ORDER BY cap_percentile ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS cum,
         SUM(value_usd) OVER (PARTITION BY series_id) AS tot
       FROM eq WHERE cap_percentile IS NOT NULL
     ),
     med AS (
       SELECT DISTINCT ON (series_id) series_id, cap_percentile AS size_percentile FROM ranked WHERE cum >= tot / 2 ORDER BY series_id, cum
     ),
     sty AS (
       SELECT series_id, SUM(value_usd * style_score) / NULLIF(SUM(value_usd), 0) AS style_score FROM eq WHERE style_score IS NOT NULL GROUP BY series_id
     ),
     cov AS (
       SELECT series_id, 100 * SUM(CASE WHEN cap_percentile IS NOT NULL THEN value_usd ELSE 0 END) / NULLIF(SUM(value_usd), 0) AS cap_coverage_pct FROM eq GROUP BY series_id
     )
     UPDATE fund_profile fp SET size_percentile = med.size_percentile, style_score = sty.style_score, cap_coverage_pct = cov.cap_coverage_pct
     FROM cov LEFT JOIN med ON med.series_id = cov.series_id LEFT JOIN sty ON sty.series_id = cov.series_id
     WHERE cov.series_id = fp.series_id`,
    [], ctx.db,
  );
  await query(`UPDATE fund_profile fp SET high_yield_hint = (f.name ~* 'High Yield|High Income|Floating Rate|Bank Loan|Leveraged Loan|Senior Loan') FROM funds f WHERE f.series_id = fp.series_id`, [], ctx.db);
  await longerTermPositions(ctx);
  const readings = (opts.readings ?? profileReadings)(previousUsIndex, { rules, kept });
  const outcome = await storeProfileReadings(ctx, readings);
  const notLoaded = await readingsNotLoaded(ctx, [...readings.filter((r) => outcome.stored.includes(r.name) && !outcome.notStored.some((n) => n.reading === r)), { name: STRATEGY_READING_NAME, key: 'strategy' as const }], runInEffect);
  for (const n of notLoaded) ctx.log(`WARNING: ${n.reading}: empty for every fund (${n.empty}), while ${n.ruleOn} is on; it needs ${n.load}`);
  ctx.log(`fund profiles of funds entered by hand, from their fact-sheet mix: ${await restoreManualProfiles(ctx.db)}`);
  const notStoredMessage = partialMessageOf(outcome.notStored);
  const partial = [notStoredMessage, notLoadedMessageOf(notLoaded, notStoredMessage !== null)].filter((m): m is string => m !== null).join(' ') || null;
  opts.report?.({ partial, notStored: outcome.notStored.length, notLoaded: notLoaded.length });
  return res.rowCount ?? 0;
}

export const INTL_LATEST_READINGS_SQL = `SELECT series_id, as_of::text AS as_of, intl_size_percentile::float AS size_percentile, intl_size_coverage_pct::float AS size_coverage_pct, intl_style_tilt::float AS style_tilt, intl_style_coverage_pct::float AS style_coverage_pct
     FROM fund_profile WHERE as_of IS NOT NULL AND intl_size_coverage_pct IS NOT NULL`;

export async function intlLongerTermPositions(ctx: JobContext): Promise<number> {
  const rule = intlPositionRuleOf(ctx.settings.peers, ctx.settings.scoring);
  type P = IntlPoint & { series_id: string };
  const latest = await query<P>(INTL_LATEST_READINGS_SQL, [], ctx.db);
  const history = await query<P>(
    `SELECT h.series_id, h.as_of::text AS as_of, h.size_percentile::float AS size_percentile, h.size_coverage_pct::float AS size_coverage_pct, h.style_tilt::float AS style_tilt, h.style_coverage_pct::float AS style_coverage_pct
     FROM fund_intl_style_history h JOIN fund_profile p ON p.series_id = h.series_id
     WHERE p.intl_size_coverage_pct IS NOT NULL AND h.as_of < p.as_of AND h.as_of >= p.as_of - interval '42 months'`, [], ctx.db);
  const pos = intlPositionsFrom(history, latest, rule);
  await query('UPDATE fund_profile SET intl_size_percentile_3y = NULL, intl_style_tilt_3y = NULL, intl_reports_3y = NULL, intl_style_reports_3y = NULL', [], ctx.db);
  const ids = [...pos.keys()]; const ps = [...pos.values()];
  const res = await ctx.db.query(
    `UPDATE fund_profile p SET intl_size_percentile_3y = x.s, intl_style_tilt_3y = x.t, intl_reports_3y = x.n, intl_style_reports_3y = x.m
     FROM unnest($1::text[], $2::numeric[], $3::numeric[], $4::int[], $5::int[]) AS x(series_id, s, t, n, m) WHERE p.series_id = x.series_id`,
    [ids, ps.map((p) => p.size), ps.map((p) => p.tilt), ps.map((p) => p.reports), ps.map((p) => p.styleReports)]);
  const n = res.rowCount ?? 0;
  ctx.log(`international three-year positions: ${n} funds of ${latest.length} read on the reference index funds have one (${history.length} earlier holdings reports on file for them in the international history; the placement reads the positions only with peers.intlLongerTermPlacement on)`);
  const newest = (await query<{ newest: string | null }>('SELECT MAX(as_of)::text AS newest FROM fund_intl_style_history', [], ctx.db))[0]?.newest ?? null;
  const newestLatest = latest.reduce<string | null>((m, l) => (l.as_of && (!m || l.as_of > m) ? l.as_of : m), null);
  if (!newest) ctx.log('the international history (table fund_intl_style_history) is empty: no fund has a three-year position until the job intl-style-history has read the earlier quarters (by hand, latest=13; the quarterly run adds the newest quarters as its last step)');
  else {
    const behind = newestLatest ? (Number(newestLatest.slice(0, 4)) - Number(newest.slice(0, 4))) * 12 + (Number(newestLatest.slice(5, 7)) - Number(newest.slice(5, 7))) : 0;
    ctx.log(behind > 3
      ? `WARNING: the international history's newest report is of ${newest}, ${behind} months before the newest report the profile reads (${newestLatest}): a quarter may be missing from it (the quarterly run adds the newest data sets as its last step, after this one; see the job intl-style-history's last runs on the Jobs page, and run it by hand for a data set it did not read); until then the positions rest on fewer and older reports`
      : `the international history's newest report is of ${newest}; the newest report the profile reads is of ${newestLatest ?? 'none'}`);
  }
  return n;
}

export const SETTLE_PASSES = 6;

/**
 * Extend young classes from the oldest sibling; mark months as 'extended'. Only the months before a class's own first
 * return are filled. A class with no return of its own (a reported zero that stands for "no figure" is not one) gets
 * nothing: it is not scored on a copy of another class's whole history.
 */
export async function extendYoungClasses(ctx: JobContext): Promise<{ classes: number; months: number }> {
  await query(`DELETE FROM class_monthly_returns WHERE source = 'extended'`, [], ctx.db);
  await query(FIRST_RETURN_MONTH_SQL, [], ctx.db);
  await query(FIRST_NPORT_MONTH_SQL, [], ctx.db);
  const classes = await query<{ series_id: string; class_id: string; first_month: string | null; months: number; er: number | null }>(
    `SELECT sc.series_id, sc.class_id, MIN(r.month)::text AS first_month, COUNT(DISTINCT r.month)::int AS months, sc.net_expense_ratio AS er
     FROM share_classes sc LEFT JOIN class_monthly_returns r ON r.class_id = sc.class_id AND r.source IN ('nport','corrected','tiingo','manual','nmfp') AND NOT ${noFigureSql('r')}
     GROUP BY sc.series_id, sc.class_id, sc.net_expense_ratio`,
    [], ctx.db,
  );
  const bySeries = new Map<string, typeof classes>();
  for (const c of classes) { if (!bySeries.has(c.series_id)) bySeries.set(c.series_id, []); bySeries.get(c.series_id)!.push(c); }
  const policy = await loadSourcePolicy(ctx.db, ctx.settings, null, false);
  let n = 0;
  let months = 0;
  const batch: Record<string, unknown>[] = [];
  const oldestRows: Record<string, unknown>[] = [];
  for (const [sid, list] of bySeries) {
    const withHistory = list.filter((c) => c.first_month);
    if (withHistory.length === 0) continue;
    // Often several classes begin in the month in which the records begin: the one with the most months, because a class that
    // has closed since, or is empty, would leave a hole in the record of a young one.
    withHistory.sort((a, b) => a.first_month!.localeCompare(b.first_month!) || b.months - a.months || a.class_id.localeCompare(b.class_id));
    const oldest = withHistory[0]!;
    oldestRows.push({ series_id: sid, oldest_class_id: oldest.class_id });
    // a class with no return of its own is left out: extendHistory would copy every sibling month to it
    const young = list.filter((c) => c.class_id !== oldest.class_id && c.first_month !== null && c.first_month > oldest.first_month!);
    if (young.length === 0) continue;
    // one figure a month, by the same order of sources every reader of returns uses: entered by hand, money market
    // filing, vendor, the corrected SEC figure, the SEC figure as reported. So a young class never inherits an old
    // class's out-of-line SEC figure where a better one is on file.
    const sib = await query<{ month: string; ret: number; source: string; zeroCounts: boolean }>(
      `SELECT r.month::text AS month, r.ret, r.source, ${zeroCountsSql('r')} AS "zeroCounts" FROM class_monthly_returns r WHERE r.class_id = $1 AND r.source IN ('nport','corrected','tiingo','manual','nmfp')`, [oldest.class_id], ctx.db);
    const sibRet = chooseSource(sib.map((r) => ({ month: r.month, ret: Number(r.ret), source: r.source, zeroCounts: r.zeroCounts })), policy, policy.secFirst?.get(oldest.class_id), policy.vendorFirst?.get(oldest.class_id)).map((r) => ({ month: r.month, ret: r.ret }));
    for (const y of young) {
      const ext = extendHistory({ youngFirstMonth: y.first_month, youngExpenseRatio: y.er === null ? null : Number(y.er), oldExpenseRatio: oldest.er === null ? null : Number(oldest.er), siblingReturns: sibRet });
      if (ext.length === 0) continue;
      n += 1;
      for (const e of ext) batch.push({ class_id: y.class_id, month: e.month, source: 'extended', ret: e.ret, extended_from: oldest.class_id });
    }
    if (batch.length >= 20000) { months += await bulkInsert('class_monthly_returns', { class_id: 'text', month: 'date', source: 'text', ret: 'numeric', extended_from: 'text' }, batch.splice(0), '(class_id, month, source) DO NOTHING', ctx.db); }
  }
  months += await bulkInsert('class_monthly_returns', { class_id: 'text', month: 'date', source: 'text', ret: 'numeric', extended_from: 'text' }, batch, '(class_id, month, source) DO NOTHING', ctx.db);
  await bulkInsert('funds', { series_id: 'text', oldest_class_id: 'text' }, oldestRows, '(series_id) DO UPDATE SET oldest_class_id = EXCLUDED.oldest_class_id', ctx.db);
  await query(
    `UPDATE funds f SET history_months = x.n, lowest_cost_class_id = lc.class_id FROM (
       SELECT sc.series_id, MAX(cnt) AS n FROM share_classes sc JOIN (SELECT class_id, COUNT(DISTINCT month) AS cnt FROM class_monthly_returns GROUP BY class_id) c ON c.class_id = sc.class_id GROUP BY sc.series_id
     ) x LEFT JOIN (SELECT series_id, class_id FROM share_classes WHERE is_lowest_cost) lc ON lc.series_id = x.series_id
     WHERE x.series_id = f.series_id`,
    [], ctx.db,
  );
  return { classes: n, months };
}

/** Assign every fund to a peer group, apply the minimum-size rule and overrides, record history. */
/**
 * A fund is active when it has filed an N-PORT report in the last nine months (manual funds are always active);
 * otherwise it is kept for history but not grouped or scored.
 */
export async function markFundStatus(ctx: JobContext): Promise<{ active: number; inactive: number }> {
  // Money market funds report on Form N-MFP rather than N-PORT, so a recent N-MFP month or N-CEN filing keeps them
  // active. N-CEN alone is not enough: it is yearly, and reaches the SEC's data set months after the year's end.
  await query(`UPDATE funds f SET status = CASE WHEN f.is_manual THEN (CASE WHEN EXISTS (SELECT 1 FROM manual_funds m WHERE m.series_id = f.series_id AND m.archived_at IS NOT NULL) THEN 'inactive' ELSE 'active' END)
    WHEN EXISTS (SELECT 1 FROM nport_filings n WHERE n.series_id = f.series_id AND n.report_date >= CURRENT_DATE - interval '9 months') THEN 'active'
    WHEN f.is_money_market IS TRUE AND (EXISTS (SELECT 1 FROM nmfp_class_months m WHERE m.series_id = f.series_id AND m.month >= CURRENT_DATE - interval '6 months')
      OR EXISTS (SELECT 1 FROM ncen_facts c WHERE c.series_id = f.series_id AND c.period_end >= CURRENT_DATE - interval '15 months')) THEN 'active'
    ELSE 'inactive' END`, [], ctx.db);
  const r = await query<{ status: string; n: number }>('SELECT status, COUNT(*)::int n FROM funds GROUP BY status', [], ctx.db);
  return { active: r.find((x) => x.status === 'active')?.n ?? 0, inactive: r.find((x) => x.status === 'inactive')?.n ?? 0 };
}

/** A fund as the placement reads it: its own facts, its profile from holdings, and its group in effect. */
export interface FundRow {
  series_id: string; name: string | null; is_target_date: boolean | null; is_index: boolean | null; is_money_market: boolean | null; is_fund_of_funds: boolean | null;
  index_tracked: string | null; narrow_index: string | null; broad_index: string | null; history_months: number | null;
  equity_pct: number | null; bond_pct: number | null; cash_pct: number | null; other_pct: number | null; fund_of_funds_pct: number | null; us_pct: number | null; foreign_pct: number | null; emerging_pct: number | null; real_estate_pct: number | null;
  muni_pct: number | null; tips_pct: number | null; high_yield_hint: boolean | null; avg_years_to_maturity: number | null; size_percentile: number | null; style_score: number | null;
  size_percentile_3y: number | null; style_score_3y: number | null; style_reports_3y: number | null; equity_share_3y: number | null; foreign_pct_3y: number | null; mix_reports_3y: number | null;
  duration_years: number | null; hy_proxy_pct: number | null; deriv_count: number | null; equity_deriv_count: number | null; commodity_deriv_count: number | null; short_deriv_count: number | null; holdings_count: number | null;
  sector_top: string | null; sector_top_pct: number | null; current_group: string | null;
  intl_size_percentile: number | null; intl_size_coverage_pct: number | null; intl_style_tilt: number | null; intl_style_coverage_pct: number | null; top_country: string | null; top_country_pct: number | null; europe_pct: number | null; asia_pacific_pct: number | null; govt_pct: number | null; corp_pct: number | null; plus_sector_pct: number | null;
  duration_from_filing_years?: number | null; floating_pct?: number | null; foreign_pct_by_currency?: number | null; rate_deriv_count?: number | null;
  us_equity_pct?: number | null; foreign_equity_pct?: number | null; full_mix?: FullMix | null; option_reading?: OptionReading | null;
  target_date_series?: { vintage: number; series: string; marked?: number } | null;
  intl_size_percentile_3y?: number | null; intl_style_tilt_3y?: number | null; intl_reports_3y?: number | null; intl_style_reports_3y?: number | null;
  long_value?: number | null; lending_collateral?: unknown; us_index_equity_pct?: number | null; us_index_emerging_pct?: number | null; us_index_territory_pct?: number | null; equity_share_3y_xc?: number | null;
  deriv_exposure?: DerivExposure | null; strategy_text?: string | null;
}

/** Pure: the statement loadFundRows sends. */
export function fundRowsSql(ids: boolean, strategyText: boolean): string {
  return `SELECT f.series_id, f.peer_group_code AS current_group, f.name, f.is_target_date, f.is_index, f.is_money_market, f.is_fund_of_funds, f.index_tracked, f.narrow_index, f.broad_index, f.history_months,
            p.equity_pct, p.bond_pct, p.cash_pct, p.other_pct, p.fund_of_funds_pct, p.us_pct, p.foreign_pct, p.emerging_pct, p.real_estate_pct, p.muni_pct, p.tips_pct, p.high_yield_hint, p.avg_years_to_maturity, p.size_percentile, p.style_score,
            p.size_percentile_3y, p.style_score_3y, p.style_reports_3y, p.equity_share_3y, p.foreign_pct_3y, p.mix_reports_3y,
            p.duration_years, p.hy_proxy_pct, p.deriv_count, p.equity_deriv_count, p.commodity_deriv_count, p.short_deriv_count, p.holdings_count, p.sector_top, p.sector_top_pct,
            p.intl_size_percentile, p.intl_size_coverage_pct, p.intl_style_tilt, p.intl_style_coverage_pct, p.top_country, p.top_country_pct, p.europe_pct, p.asia_pacific_pct, p.govt_pct, p.corp_pct, p.plus_sector_pct,
            p.duration_from_filing_years, p.floating_pct, p.foreign_pct_by_currency, p.rate_deriv_count,
            p.us_equity_pct, p.foreign_equity_pct, p.full_mix, p.option_reading,
            p.intl_size_percentile_3y, p.intl_style_tilt_3y, p.intl_reports_3y, p.intl_style_reports_3y,
            p.long_value, p.lending_collateral, p.us_index_equity_pct, p.us_index_emerging_pct, p.us_index_territory_pct, p.equity_share_3y_xc,
            p.deriv_exposure, ${strategyText ? 'st.text AS strategy_text' : 'NULL::text AS strategy_text'}
     FROM funds f LEFT JOIN fund_profile p ON p.series_id = f.series_id${strategyText ? '\n     LEFT JOIN fund_strategy_text st ON st.series_id = f.series_id' : ''}
     WHERE f.status = 'active' AND EXISTS (SELECT 1 FROM share_classes sc WHERE sc.series_id = f.series_id)${ids ? ' AND f.series_id = ANY($1)' : ''}`;
}

/** The active funds with a share class, as the placement reads them; only the given ones when `ids` is not null. */
export async function loadFundRows(db: Queryable, ids: string[] | null, opts: { strategyText?: boolean } = {}): Promise<FundRow[]> {
  return query<FundRow>(fundRowsSql(ids !== null, opts.strategyText === true), ids ? [ids] : [], db);
}

/**
 * Pure: whether the placement reads the strategy texts: peers.strategyTextAllocation on today, or in the peer run in
 * effect.
 */
export function strategyTextWanted(s: Settings, run: Record<string, unknown> | null): boolean {
  return readingRuleOn('strategy', s, run) !== null;
}

const num = (v: number | string | null | undefined): number | null => (v === null || v === undefined ? null : Number(v));
/** A fund's facts for the rules, from its row; `alt` is a longer-term position measured against another group. */
export function withTargetDateSeries<T extends { series_id: string; name: string | null; is_target_date: boolean | null }>(rows: T[]): Array<T & { target_date_series: { vintage: number; series: string; marked: number } | null }> {
  const m = targetDateSeries(rows);
  return rows.map((r) => ({ ...r, target_date_series: m.get(r.series_id) ?? null }));
}
export function factsOfRow(f: FundRow, alt: { size: number; style: number | null } | null = null): FundFacts {
  return {
    name: f.name, isTargetDate: f.is_target_date, isIndex: f.is_index, isMoneyMarket: f.is_money_market, isFundOfFunds: f.is_fund_of_funds,
    indexTracked: f.index_tracked, narrowIndex: f.narrow_index, broadIndex: f.broad_index,
    mix: f.equity_pct === null ? null : { equityPct: Number(f.equity_pct), bondPct: Number(f.bond_pct), cashPct: Number(f.cash_pct), otherPct: Number(f.other_pct), usPct: Number(f.us_pct ?? 0), foreignPct: Number(f.foreign_pct ?? 0), emergingPct: Number(f.emerging_pct ?? 0), realEstatePct: Number(f.real_estate_pct ?? 0), fundOfFundsPct: Number(f.fund_of_funds_pct ?? 0) },
    sizePercentile: f.size_percentile === null ? null : Number(f.size_percentile), styleScore: f.style_score === null ? null : Number(f.style_score),
    longerTerm: { sizePercentile: alt ? alt.size : num(f.size_percentile_3y), styleScore: alt ? alt.style : num(f.style_score_3y), styleReports: num(f.style_reports_3y), equityShare: num(f.equity_share_3y), foreignPct: num(f.foreign_pct_3y), mixReports: num(f.mix_reports_3y) },
    avgYearsToMaturity: f.avg_years_to_maturity === null ? null : Number(f.avg_years_to_maturity),
    highYieldPct: f.hy_proxy_pct === null ? null : Number(f.hy_proxy_pct), highYieldHint: !!f.high_yield_hint, muniPct: f.muni_pct === null ? null : Number(f.muni_pct), tipsPct: f.tips_pct === null ? null : Number(f.tips_pct), sectorConcentration: f.sector_top_pct === null ? null : Number(f.sector_top_pct), sectorTop: f.sector_top,
    intlSizePercentile: num(f.intl_size_percentile), intlSizeCoveragePct: num(f.intl_size_coverage_pct), intlStyleTilt: num(f.intl_style_tilt), intlStyleCoveragePct: num(f.intl_style_coverage_pct),
    topCountry: f.top_country, topCountryPct: num(f.top_country_pct), europePct: num(f.europe_pct), asiaPacificPct: num(f.asia_pacific_pct), govtPct: num(f.govt_pct), corpPct: num(f.corp_pct), plusSectorPct: num(f.plus_sector_pct),
    durationYears: f.duration_years === null ? null : Number(f.duration_years), derivCount: f.deriv_count, equityDerivCount: f.equity_deriv_count, commodityDerivCount: f.commodity_deriv_count, shortDerivCount: f.short_deriv_count, holdingsCount: f.holdings_count,
    durationFromFilingYears: num(f.duration_from_filing_years), floatingPct: num(f.floating_pct), foreignPctByCurrency: num(f.foreign_pct_by_currency), rateDerivCount: num(f.rate_deriv_count),
    usEquityPct: num(f.us_equity_pct), foreignEquityPct: num(f.foreign_equity_pct), fullMix: f.full_mix ?? null, options: f.option_reading ?? null, strategyText: f.strategy_text ?? null, derivExposure: f.deriv_exposure ?? null, targetDateSeries: f.target_date_series ?? null,
    intlLongerTerm: { sizePercentile: num(f.intl_size_percentile_3y), styleTilt: num(f.intl_style_tilt_3y), reports: num(f.intl_reports_3y), styleReports: num(f.intl_style_reports_3y) },
    composition: { longValue: num(f.long_value), lending: lendingCollateralOf(f.lending_collateral), usIndexEquityPct: num(f.us_index_equity_pct), usIndexEmergingPct: num(f.us_index_emerging_pct), usIndexTerritoryPct: num(f.us_index_territory_pct), equityShare3yXc: num(f.equity_share_3y_xc) },
    currentGroup: f.current_group,
  };
}

export async function municipalPlacements(db: Queryable, s: Settings['peers'], ids: string[], standing: ReadonlySet<string>): Promise<Map<string, string>> {
  const rows = ids.length ? await loadFundRows(db, ids) : [];
  return new Map(rows.map((r) => [r.series_id, standingMunicipalGroup(municipalGroup(factsOfRow(r), s), standing)]));
}

export function mergedReason(reason: string, from: string, to: string, minFunds: number, minMonths: number, altRenamed = false): string {
  if (isNewSectorGroup(from) && to === 'SECTOR')
    return `${reason}; ranked with the sector and specialty funds because its own group, "${PEER_GROUPS.find((g) => g.code === from)?.name ?? from}", has fewer than ${minFunds} funds with ${minMonths} months of history`;
  if (isNewAltGroup(from) && (to === 'ALT_LEVERAGED_OTHER' || to === 'ALTERNATIVES'))
    return `${reason}; ranked with the other ${to === 'ALTERNATIVES' ? 'alternative' : 'leveraged and inverse'} funds because its own group, "${PEER_GROUPS.find((g) => g.code === from)?.name ?? from}", has fewer than ${minFunds} funds with ${minMonths} months of history`;
  if (isMunicipalGroup(from) || isSectorGroup(from) || isAltGroup(from) || from === 'PREFERRED' || from === 'ALLOC_TACTICAL') {
    const name = (code: string) => (code === 'ALTERNATIVES' ? altOneGroupName(altRenamed) : PEER_GROUPS.find((g) => g.code === code)?.name ?? code);
    return `${reason}; ranked with the funds of "${name(to)}" because its own group, "${name(from)}", has fewer than ${minFunds} funds with ${minMonths} months of history`;
  }
  return `${reason}; merged into ${to} (group under ${minFunds} funds)`;
}

export const PIN_DATES_SQL = `SELECT o.series_id, o.group_code, o.reason, clock_timestamp() AS read_at,
      o.created_at < COALESCE((SELECT MIN(COALESCE((r.summary->>'pins_read_at')::timestamptz, r.started_at)) FROM peer_runs r WHERE r.finished_at IS NOT NULL AND EXISTS (SELECT 1 FROM peer_assignments a WHERE a.run_id = r.id AND a.group_code ~ '^SECTOR_')), 'infinity'::timestamptz) AS before_sector,
      o.created_at < COALESCE((SELECT MIN(COALESCE((r.summary->>'pins_read_at')::timestamptz, r.started_at)) FROM peer_runs r WHERE r.finished_at IS NOT NULL AND EXISTS (SELECT 1 FROM peer_assignments a WHERE a.run_id = r.id AND a.group_code ~ '^ALT_')), 'infinity'::timestamptz) AS before_alt
    FROM peer_overrides o WHERE o.active`;

export function pinMovedWhy(pin: string, to: string, minFunds: number, minMonths: number, altRenamed = false, peers: { preferredStockGroup?: boolean; multiAssetOverlayGroup?: boolean; tacticalAllocationGroup?: boolean } = {}): string {
  const name = (code: string) => (code === 'ALTERNATIVES' ? altOneGroupName(altRenamed) : PEER_GROUPS.find((g) => g.code === code)?.name ?? code);
  if (pin === 'BOND_MUNI') return `; the override names the one municipal group "Municipal bonds", which the municipal groups by maturity and state replaced: placed in "${name(to)}" by its maturity and state (a high-yield fund by its name)`;
  if (pin === 'SECTOR' && isTradingGroup(to)) return `; the override names "${name('SECTOR')}" and was set before the sector groups; as a leveraged or inverse fund it is ranked with the other such trading funds, in "${name(to)}"`;
  if (pin === 'SECTOR') return `; the override names "${name('SECTOR')}" and was set before the sector groups, so the sector rules place the fund: "${name(to)}"`;
  if (pin === 'ALTERNATIVES') return `; the override names "${altOneGroupName(false)}" and was set before the alternatives groups, so the alternatives rules place the fund: "${name(to)}"`;
  if (pin === 'ALT_MULTI_ASSET_OVERLAY' && peers.multiAssetOverlayGroup !== true) return `; the override names "${name(pin)}", whose switch is off, so the rules place the fund: "${name(to)}"`;
  if (pin === 'PREFERRED' && peers.preferredStockGroup !== true) return `; the override names "${name(pin)}", whose switch is off, so the rules place the fund: "${name(to)}"`;
  if (pin === 'ALLOC_TACTICAL' && peers.tacticalAllocationGroup !== true) return `; the override names "${name(pin)}", whose switch is off, so the rules place the fund: "${name(to)}"`;
  const thin = `; its group "${name(pin)}" has fewer than ${minFunds} funds with ${minMonths} months of history`;
  if (pin === 'BOND_MUNI_HIGH_YIELD') return `${thin}, so the fund is placed as that group's funds are, each by its own state and maturity: "${name(to)}"`;
  if (isNewMunicipalGroup(pin) && municipalMaturityOfGroup(pin) === null) return `${thin}, so the fund is placed as that group's funds are, each by its own maturity: "${name(to)}"`;
  return `${thin}, so the fund follows it into "${name(to)}"`;
}

/**
 * Pure: the run log's line for the pins to a group of its own switch while that switch is off, each with the group the
 * rules place the fund in (by name); null when there are none.
 */
export function pinsOffLine(group: string, setting: string, l: ReadonlyArray<{ series_id: string; group: string }>): string | null {
  if (!l.length) return null;
  return `${l.length} override${l.length === 1 ? ' names' : 's name'} "${group}", whose switch (peers.${setting}) is off: the rules place ${l.length === 1 ? 'the fund' : 'each fund'}: ${l.slice(0, 50).map((x) => `${x.series_id} in "${x.group}"`).join(', ')}${l.length > 50 ? ', …' : ''}`;
}
export function preferredPinsOffLine(l: ReadonlyArray<{ series_id: string; group: string }>): string | null { return pinsOffLine('Preferred stock', 'preferredStockGroup', l); }
export function overlayPinsOffLine(l: ReadonlyArray<{ series_id: string; group: string }>): string | null { return pinsOffLine('Alternatives, multi-asset overlay funds', 'multiAssetOverlayGroup', l); }
export function tacticalPinsOffLine(l: ReadonlyArray<{ series_id: string; group: string }>): string | null { return pinsOffLine('Balanced, tactical (the mix moves by design)', 'tacticalAllocationGroup', l); }

export async function assignPeerGroups(ctx: JobContext, asOf: string): Promise<Record<string, number>> {
  if (ctx.settings.peers.sizeScale === 'anchored') {
    const sc = await measureSizeScale(ctx.db, ctx.settings.peers, `universe run as of ${dayWords(asOf)}`);
    ctx.log(sc ? `size scale anchored (every anchor read in ${sc.quarter}): S&P 500 funds read ${sc.large}, S&P MidCap 400 ${sc.mid}, small-company funds ${sc.small}; large to ${sc.largeMax}, mid-size to ${sc.midMax}, small beyond; blend centres ${sc.centres ? `${sc.centres.large} large, ${sc.centres.mid} mid-size, ${sc.centres.small} small` : 'not measured'} (${Object.values(sc.readings).flat().map((r) => `${r.ticker} ${r.size.toFixed(1)}${r.as_of ? ` at ${r.as_of}` : ''}`).join(', ')})` : 'size scale: an anchor fund has no reading; the last recorded scale (or the fixed lines) stays in force');
  }
  const sized = await withSizeScale(ctx.db, ctx.settings.peers, { latestRecorded: true });
  const muniLines = await measureMuniLines(ctx.db, sized, asOf);
  const sMuni = withMuniLines(sized, muniLines);
  ctx.log(`municipal maturity lines ${muniLines.why}`);
  const bondLines = sMuni.bondDurationLines === 'anchored' ? await measureBondLines(ctx.db, sMuni, asOf) : null;
  const s = withCalibratedLines(bondLines ? withBondLines(sMuni, bondLines) : sMuni);
  if (bondLines) ctx.log(`taxable bond duration lines ${bondLines.why}`);
  if (s.globalBondLine === true && s.securitizedByCurrency !== true) ctx.log('the global bond line is on (peers.globalBondLine) while securitized bonds are counted by the country of the vehicle that issued them (peers.securitizedByCurrency is off): a dollar mortgage pool or loan obligation of an offshore vehicle counts as foreign; switch the two on together');
  const st = await markFundStatus(ctx);
  ctx.log(`funds: ${st.active} active (filed within nine months), ${st.inactive} inactive`);
  await refreshFundIndexes(ctx);
  await applyIndexChoices(ctx.db);
  // index funds: the ETF that tracks the same index, for the index-fund tests
  const idx = await query<{ series_id: string; index_tracked: string | null; name: string | null }>(`SELECT series_id, index_tracked, name FROM funds WHERE is_index IS TRUE`, [], ctx.db);
  const proxyRows = idx.map((r) => ({ series_id: r.series_id, index_proxy_ticker: indexProxyOfFund({ index: r.index_tracked, name: r.name })?.ticker ?? null }));
  await bulkInsert('funds', { series_id: 'text', index_proxy_ticker: 'text' }, proxyRows, "(series_id) DO UPDATE SET index_proxy_ticker = CASE WHEN funds.index_tracked_source = 'manual' THEN funds.index_proxy_ticker ELSE EXCLUDED.index_proxy_ticker END", ctx.db);
  const activeCodes = new Set((await query<{ code: string }>(ACTIVE_GROUP_CODES_SQL, [], ctx.db)).map((r) => r.code));
  const groupRows = PEER_GROUPS.filter((g) => (s.alternativesSplit || !isNewAltGroup(g.code)) && groupShown(g.code, s, activeCodes)).map((g) => ({ code: g.code, name: g.name, asset_class: g.assetClass, benchmark_code: g.benchmark, parent_code: parentGroup(g.code), active: false }));
  await bulkInsert('peer_groups', { code: 'text', name: 'text', asset_class: 'text', benchmark_code: 'text', parent_code: 'text', active: 'boolean' }, groupRows, "(code) DO UPDATE SET name = CASE WHEN peer_groups.code = 'ALTERNATIVES' THEN peer_groups.name ELSE EXCLUDED.name END, asset_class = EXCLUDED.asset_class, benchmark_code = EXCLUDED.benchmark_code, parent_code = EXCLUDED.parent_code", ctx.db);

  const wantText = strategyTextWanted(ctx.settings, ctx.settings.peers.strategyTextAllocation === true ? null : (await query<{ settings: Record<string, unknown> | null }>(RUN_IN_EFFECT_SETTINGS_SQL, [], ctx.db))[0]?.settings ?? null);
  const loadFunds = async () => withTargetDateSeries(await loadFundRows(ctx.db, null, { strategyText: wantText }));
  let funds = await loadFunds();
  if (s.lendingCollateralLeftOut === true || s.usByIndexFunds === true) {
    const facts = funds.filter((r) => r.equity_pct !== null).map((r) => factsOfRow(r).composition);
    const lendParts = s.lendingCollateralLeftOut === true ? [`securities-lending collateral left out as each filing marks it: ${facts.filter((c) => c?.lending?.read && c.lending.v > 0).length} funds hold marked collateral; ${facts.filter((c) => c?.lending && !c.lending.read).length} funds' latest reports were loaded before the lending marks were kept, and ${facts.filter((c) => !c?.lending).length} funds have no lending reading on file (no holdings report read by the profile build): both placed as before`] : [];
    const ixParts = s.usByIndexFunds === true ? [`companies the broad U.S. index funds hold counted as U.S.: ${facts.filter((c) => (c?.usIndexEquityPct ?? 0) > 0).length} funds hold such companies; ${facts.filter((c) => c?.usIndexEquityPct === null || c?.usIndexEquityPct === undefined).length} funds have no reading (the index funds were not read at the profile build) and are placed as before`] : [];
    ctx.log(`composition rules on for this run: ${[...lendParts, ...ixParts].join('; ')}`);
  }
  const pinRows = await query<{ series_id: string; group_code: string; reason: string; before_sector?: boolean | null; before_alt?: boolean | null; read_at?: string | null }>(PIN_DATES_SQL, [], ctx.db);
  // (with no pin at all, the time is read alone, so a pin set from here on is never taken as one this run saw)
  const pinsReadAt = pinRows[0]?.read_at ?? (await query<{ t: string | null }>('SELECT clock_timestamp() AS t', [], ctx.db))[0]?.t ?? null;
  const overrides = new Map(pinRows.map((o) => [o.series_id, o]));
  const pinRules = (o: { before_sector?: boolean | null; before_alt?: boolean | null } | undefined): PinRules => ({ sectorRules: o?.before_sector === true, altRules: o?.before_alt === true, split: s.alternativesSplit === true });
  // The first load places the funds twice: from their latest reports alone, and once more when the reports of about three
  // years are read. The margin before a group changes is for a fund that settled in its group, not for that first guess:
  // after it, every fund is placed as if it had none, and the margin counts from the groups that this run chooses.
  const firstGuess = (await query<{ n: string | null }>(`SELECT summary->>'three_year_positions' AS n FROM peer_runs WHERE finished_at IS NOT NULL ORDER BY id DESC LIMIT 1`, [], ctx.db))[0]?.n === '0';
  let settled: ReadonlyMap<string, string | null> | null = firstGuess ? new Map() : null;
  if (firstGuess) ctx.log('the groups on file were chosen without any three-year position: no margin holds a fund in them');
  const groupOf = (f: FundRow) => (settled ? settled.get(f.series_id) ?? null : f.current_group);
  const factsOf = (f: FundRow, alt?: Parameters<typeof factsOfRow>[1]) => factsOfRow(settled ? { ...f, current_group: groupOf(f) } : f, alt);
  const placeAll = (rows: typeof funds, under: PositionUnder | null): Map<string, PeerDecision> => {
    const out = new Map<string, PeerDecision>();
    for (const f of rows) {
      let d = assignPeerGroup(factsOf(f), s);
      const now = groupOf(f);
      if (under && now && d.code !== now && usBoxOf(now) && usBoxOf(d.code)) {
        const alt = under(f.series_id, d.code);
        const d2 = alt ? assignPeerGroup(factsOf(f, alt), s) : null;
        if (d2 && d2.code !== d.code) d = { code: now, rule: 'holdings', reason: `U.S. stocks; kept in its group: ranked among its group's reports its three-year position reads ${d.code}, but ranked among ${d.code}'s own reports it reads ${d2.code}, so the move is not confirmed. ${d.reason}` };
      }
      out.set(f.series_id, d);
    }
    return out;
  };
  // the positions measured against the groups on file, with the means to measure them against another group
  let under = await longerTermPositions(ctx, new Map(funds.map((f) => [f.series_id, f.current_group])), true);
  funds = await loadFunds();
  let decisions = placeAll(funds, under);
  const usGroup = /^US_(LARGE|MID|SMALL)_(VALUE|BLEND|GROWTH)$/;
  let reference = new Map(funds.map((f) => [f.series_id, f.current_group]));
  for (let pass = 1; pass <= SETTLE_PASSES; pass++) {
    const chosen = new Map(funds.map((f) => [f.series_id, decisions.get(f.series_id)?.code ?? f.current_group]));
    const differ = funds.filter((f) => (usGroup.test(chosen.get(f.series_id) ?? '') || usGroup.test(reference.get(f.series_id) ?? '')) && chosen.get(f.series_id) !== reference.get(f.series_id)).length;
    if (differ === 0) { ctx.log(`placement settled after ${pass - 1} further pass${pass === 2 ? '' : 'es'}`); break; }
    under = await longerTermPositions(ctx, chosen, true);
    funds = await loadFunds();
    if (settled) settled = chosen;
    const next = placeAll(funds, under);
    const moved = funds.filter((f) => next.get(f.series_id)?.code !== decisions.get(f.series_id)?.code).length;
    ctx.log(`settling the placement, pass ${pass}: positions measured against the groups just chosen (${differ} U.S. stock funds in another group than before); ${moved} funds placed differently`);
    reference = chosen; decisions = next;
    if (pass === SETTLE_PASSES && moved) ctx.log(`placement not settled after ${SETTLE_PASSES} passes: ${moved} funds still moving; the last pass is kept`);
  }
  const minMonths = Math.round(s.minHistoryYears * 12);
  const { final, merged, flagged } = finalPlacements(funds.map((f) => {
    const d0 = decisions.get(f.series_id)!;
    const o = overrides.get(f.series_id);
    const pin = o?.group_code;
    const pd = pin ? pinnedDecision(pin, pinRules(o), d0, factsOf(f), s) : null;
    if (pd) return { id: f.series_id, code: pd.code, fallback: pd.fallback, range: pd.range, counted: (f.history_months ?? 0) >= minMonths };
    const d = pin === 'BOND_MUNI' && !isMunicipalGroup(d0.code) ? municipalGroup(factsOf(f), s) : d0;
    return { id: f.series_id, code: d.code, fallback: d.fallback, range: d.range, counted: (f.history_months ?? 0) >= minMonths };
  }), s.minFunds);
  // the placements, before anything is saved
  const placed: Array<{ series_id: string; as_of: string; group_code: string; original_code: string; rule: string; reason: string; is_override: boolean; intl_reports_3y?: number | null; intl_style_reports_3y?: number | null }> = [];
  const recordIntlBasis = s.intlLongerTermPlacement === true;
  const intlSizeStyle = /^INTL_(LARGE|SMALL_MID)_(VALUE|BLEND|GROWTH)$/;
  let overridden = 0;
  const municipalOverrides: string[] = [];
  const altRenamed = [...final.values()].some((c) => isNewAltGroup(c));
  for (const f of funds) {
    const d = decisions.get(f.series_id)!;
    const o = overrides.get(f.series_id);
    const placedCode = final.get(f.series_id)!;
    const finalCode = o ? resolveOverride(o.group_code, placedCode, () => municipalGroup(factsOf(f), s).code, pinRules(o)) : placedCode;
    if (o) overridden += 1;
    if (o && o.group_code === 'BOND_MUNI' && o.group_code !== finalCode) municipalOverrides.push(f.series_id);
    const reason = o ? `Override: ${o.reason}${o.group_code !== finalCode ? pinMovedWhy(o.group_code, finalCode, s.minFunds, minMonths, altRenamed, s) : ''}`
      : (placedCode !== d.code ? mergedReason(d.reason, d.code, placedCode, s.minFunds, minMonths, altRenamed) : d.reason);
    const p = { series_id: f.series_id, as_of: asOf, group_code: finalCode, original_code: d.code, rule: o ? 'override' : d.rule, reason, is_override: !!o };
    if (!recordIntlBasis) { placed.push(p); continue; }
    const basis = !o && placedCode === d.code && intlSizeStyle.test(d.code) ? intlPlacementBasis(factsOf(f), s) : null;
    placed.push({ ...p, intl_reports_3y: basis?.reports ?? null, intl_style_reports_3y: basis?.styleReports ?? null });
  }
  if (municipalOverrides.length) ctx.log(`${municipalOverrides.length} override${municipalOverrides.length === 1 ? '' : 's'} name the one municipal group (replaced by the municipal groups by maturity and state); each fund is placed in its municipal group by maturity and state: ${municipalOverrides.slice(0, 50).join(', ')}${municipalOverrides.length > 50 ? ', …' : ''}`);
  const nameOf = (code: string) => PEER_GROUPS.find((g) => g.code === code)?.name ?? code;
  const listed = (l: Array<{ series_id: string }>) => `${l.slice(0, 50).map((f) => `${f.series_id} in "${nameOf(final.get(f.series_id)!)}"`).join(', ')}${l.length > 50 ? ', …' : ''}`;
  const sectorPinsAll = funds.filter((f) => overrides.get(f.series_id)?.group_code === 'SECTOR');
  const sectorFollow = sectorPinsAll.filter((f) => pinRules(overrides.get(f.series_id)).sectorRules);
  const sectorPins = sectorPinsAll.filter((f) => !pinRules(overrides.get(f.series_id)).sectorRules);
  if (sectorPins.length) ctx.log(`${sectorPins.length} override${sectorPins.length === 1 ? ' names' : 's name'} "Sector and specialty stocks": each fund stays there, as the override says; after this run's merging the sector rules would place: ${listed(sectorPins)}`);
  if (sectorFollow.length) ctx.log(`${sectorFollow.length} override${sectorFollow.length === 1 ? ' names' : 's name'} "Sector and specialty stocks" and ${sectorFollow.length === 1 ? 'was' : 'were'} set before the sector groups: the sector rules place each fund: ${listed(sectorFollow)}`);
  const followed = placed.filter((p) => { const pin = overrides.get(p.series_id)?.group_code; return p.is_override && !!pin && (isNewSectorGroup(pin) || isNewAltGroup(pin) || isNewMunicipalGroup(pin) || (pin === 'PREFERRED' && s.preferredStockGroup === true) || (pin === 'ALLOC_TACTICAL' && s.tacticalAllocationGroup === true)) && !(pin === 'ALT_MULTI_ASSET_OVERLAY' && s.multiAssetOverlayGroup !== true) && p.group_code !== pin; });
  if (followed.length) ctx.log(`${followed.length} override${followed.length === 1 ? ' pins a fund' : 's pin funds'} to a group that has too few funds after this run's merging; each fund follows its group: ${followed.slice(0, 50).map((p) => `${p.series_id} from "${nameOf(overrides.get(p.series_id)!.group_code)}" into "${nameOf(p.group_code)}"`).join(', ')}${followed.length > 50 ? ', …' : ''}`);
  const preferredOff = preferredPinsOffLine(s.preferredStockGroup === true ? [] : placed.filter((p) => p.is_override && overrides.get(p.series_id)?.group_code === 'PREFERRED').map((p) => ({ series_id: p.series_id, group: nameOf(p.group_code) })));
  if (preferredOff) ctx.log(preferredOff);
  const overlayOff = overlayPinsOffLine(s.multiAssetOverlayGroup === true ? [] : placed.filter((p) => p.is_override && overrides.get(p.series_id)?.group_code === 'ALT_MULTI_ASSET_OVERLAY').map((p) => ({ series_id: p.series_id, group: nameOf(p.group_code) })));
  if (overlayOff) ctx.log(overlayOff);
  const tacticalOff = tacticalPinsOffLine(s.tacticalAllocationGroup === true ? [] : placed.filter((p) => p.is_override && overrides.get(p.series_id)?.group_code === 'ALLOC_TACTICAL').map((p) => ({ series_id: p.series_id, group: nameOf(p.group_code) })));
  if (tacticalOff) ctx.log(tacticalOff);
  const altPinsAll = s.alternativesSplit ? funds.filter((f) => overrides.get(f.series_id)?.group_code === 'ALTERNATIVES') : [];
  const altFollow = altPinsAll.filter((f) => pinRules(overrides.get(f.series_id)).altRules);
  const altPins = altPinsAll.filter((f) => !pinRules(overrides.get(f.series_id)).altRules);
  if (altPins.length) ctx.log(`${altPins.length} override${altPins.length === 1 ? ' names' : 's name'} "${nameOf('ALTERNATIVES')}": each fund stays there, as the override says; after this run's merging the rules would place: ${listed(altPins)}`);
  if (altFollow.length) ctx.log(`${altFollow.length} override${altFollow.length === 1 ? ' names' : 's name'} "${nameOf('ALTERNATIVES')}" and ${altFollow.length === 1 ? 'was' : 'were'} set before the alternatives groups: the alternatives rules place each fund: ${listed(altFollow)}`);
  const sectorGroups: Record<string, number> = {};
  for (const p of placed) if (isSectorGroup(p.group_code)) sectorGroups[p.group_code] = (sectorGroups[p.group_code] ?? 0) + 1;
  const sectorCounts = Object.fromEntries(Object.entries(sectorGroups).sort(([a], [b]) => a.localeCompare(b)));
  if (Object.keys(sectorCounts).length) ctx.log(`sector groups (funds placed): ${Object.entries(sectorCounts).map(([c, n]) => `${c} ${n}`).join(', ')}`);

  const tdfCodes = new Set([...[...decisions.values()].map((d) => d.code), ...placed.map((p) => p.group_code)].filter((c) => c.startsWith('TDF_')));
  await bulkInsert('peer_groups', { code: 'text', name: 'text', asset_class: 'text', benchmark_code: 'text', parent_code: 'text', active: 'boolean' },
    [...tdfCodes].map((c) => ({ code: c, name: targetDateGroupName(Number(c.slice(4))), asset_class: 'target_date', benchmark_code: null, parent_code: parentGroup(c), active: false })),
    '(code) DO UPDATE SET name = EXCLUDED.name, parent_code = EXCLUDED.parent_code', ctx.db);

  const activity = await settleGroupActivity(ctx.db, 'save');
  if (activity.on.length || activity.off.length) ctx.log(`peer groups switched on: ${activity.on.join(', ') || 'none'}; off: ${activity.off.join(', ') || 'none'}`);
  const run = await query<{ id: number }>('INSERT INTO peer_runs (as_of, settings) VALUES ($1, $2) RETURNING id', [asOf, JSON.stringify(s)], ctx.db);
  const runId = run[0]!.id;
  const rows: Record<string, unknown>[] = placed.map((p) => ({ run_id: runId, ...p }));
  const written = await bulkInsert('peer_assignments', { run_id: 'bigint', series_id: 'text', as_of: 'date', group_code: 'text', original_code: 'text', rule: 'text', reason: 'text', is_override: 'boolean', ...(recordIntlBasis ? { intl_reports_3y: 'int', intl_style_reports_3y: 'int' } : {}) }, rows, '(run_id, series_id) DO NOTHING', ctx.db);
  // coverage summary
  const byGroup = await query<{ group_code: string; n: number; with_history: number }>(
    `SELECT a.group_code, COUNT(*)::int n, SUM(CASE WHEN COALESCE(f.history_months,0) >= $2 THEN 1 ELSE 0 END)::int with_history FROM peer_assignments a JOIN funds f ON f.series_id = a.series_id WHERE a.run_id = $1 GROUP BY a.group_code ORDER BY n DESC`,
    [runId, minMonths], ctx.db,
  );
  const unassigned = byGroup.find((g) => g.group_code === 'OTHER')?.n ?? 0;
  const summary = { groups: byGroup.length, funds: funds.length, unassigned, overrides: overridden, merged, flagged, by_group: byGroup, sector_groups: sectorCounts, pins_read_at: pinsReadAt,
    three_year_positions: funds.filter((f) => f.size_percentile_3y !== null || (f.intl_size_percentile_3y ?? null) !== null).length,
    muni_lines: { short_max: muniLines.shortMax, long_min: muniLines.longMin, anchored: muniLines.anchored, why: muniLines.why, notes: muniLines.notes, readings: muniLines.readings },
    ...(bondLines ? { bond_lines: { short_max: bondLines.shortMax, long_min: bondLines.longMin, corporate_long_min: bondLines.corporateLongMin ?? null, anchored: bondLines.anchored, reading: bondLines.reading, why: bondLines.why, notes: bondLines.notes, readings: bondLines.readings } } : {}) };
  // the run is finished and in effect in one step: there is no run that is finished and not in effect
  const applied = await atomically(ctx.db, async (tx) => {
    await query('UPDATE peer_runs SET finished_at = now(), summary = $2 WHERE id = $1', [runId, JSON.stringify(summary)], tx);
    return applyPeerRunIn(tx, runId);
  });
  ctx.log(`peer run ${runId} is in effect: ${applied.changed} funds changed group, ${applied.cleared} inactive funds left their group, ${applied.overrides} kept on their override`);
  ctx.log(`peer run ${runId}: ${byGroup.length} groups, ${funds.length} funds, ${unassigned} unassigned, ${overridden} overrides, merged ${JSON.stringify(merged)}, flagged ${JSON.stringify(flagged)}`);
  for (const g of byGroup) ctx.log(`  ${g.group_code.padEnd(20)} ${String(g.n).padStart(6)} funds, ${String(g.with_history).padStart(6)} with ${minMonths}+ months`);
  return { run_id: runId, groups: byGroup.length, assigned: written, unassigned, overrides: overridden, merged: Object.keys(merged).length, flagged: flagged.length, changed_group: applied.changed };
}

export const universeJob: Job = {
  name: 'universe',
  description: 'Build fund profiles from holdings, extend young share classes, assign peer groups. Params: asOf=YYYY-MM-DD profiles=true extend=true peers=true',
  async run(ctx: JobContext, params: JobParams) {
    const out: Record<string, number> = {};
    const asOf = params.asOf ?? localDate();
    const part = (n: number) => { ctx.signal?.throwIfAborted(); ctx.progress?.(n, 5, 'parts'); };
    part(0);
    out.names_changed = await refreshFundNames(ctx.db);
    ctx.log(`fund names: ${out.names_changed} set from the newer of each fund's latest N-PORT report and N-CEN census`);
    if (flag(params, 'tickers', true)) { const t = await fillHoldingTickers(ctx); out.tickers_from_isin = t.from_isin; out.tickers_from_cusip = t.from_cusip; ctx.log(`holding tickers filled: ${JSON.stringify(t)}`); }
    const readingsReport: ProfileReadingsReport = { partial: null, notStored: 0 };
    part(1);
    if (flag(params, 'profiles', true)) { out.fund_profiles = await buildFundProfiles(ctx, { report: (r) => Object.assign(readingsReport, r) }); ctx.log(`fund profiles: ${out.fund_profiles}`); }
    const correct = async (): Promise<void> => {
      // SEC class returns that are out of line with the fund's other classes are corrected first, so no young class is
      // extended from one
      ctx.log(correctionsLine(await correctSecReturns('2000-01-01', asOf)));
      const line = ctx.settings.data.returnCrossCheckTolerancePct;
      ctx.log(choicesLine(await decideReturnSources(ctx.db, '2000-01-01', asOf, line), line));
    };
    const extend = async (): Promise<void> => { const e = await extendYoungClasses(ctx); out.extended_classes = e.classes; out.extended_months = e.months; ctx.log(`extended ${e.classes} classes with ${e.months} months`); };
    part(2);
    if (flag(params, 'extend', true)) { ctx.log(filedReturnsLine(await readFiledReturns())); await correct(); }
    part(3);
    if (flag(params, 'extend', true)) await extend();
    part(4);
    if (flag(params, 'peers', true)) Object.assign(out, await assignPeerGroups(ctx, asOf));
    // how a company fills in its reports shows only against the peer groups, which the first load has just made
    if (flag(params, 'peers', true) && flag(params, 'extend', true)) {
      const again = await readFiledReturns();
      if (again.written + again.removed) { ctx.log(filedReturnsLine(again)); await correct(); await extend(); }
    }
    if (readingsReport.partial) { ctx.log(`PARTIAL: ${readingsReport.partial}`); return withPartial(out, readingsReport.partial); }
    return out;
  },
};
