import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { readEnv } from '../src/config/settings.js';
import { refreshClassExpenses, refreshClassNames, WAIVER_END_SQL } from '../src/ingest/riskreturn.js';
import { classExpenseFigure, classExpenseFigureSql, feeTableDoubtful, feeTableDoubtfulSql } from '../src/ingest/expense-rules.js';
import type { JobContext } from '../src/jobs/types.js';
import { plainSettings } from './helpers/settings.js';

let client: pg.Client | null = null;
try {
  const c = new pg.Client({ connectionString: readEnv().databaseUrl, connectionTimeoutMillis: 3000 });
  await c.connect();
  client = c;
} catch { client = null; }

afterAll(async () => { if (client) await client.end(); });

describe.skipIf(!client)('its statements on a real database', () => {
  const db = () => client as unknown as pg.PoolClient;
  beforeAll(async () => { await db().query('BEGIN'); });
  afterAll(async () => { if (client) await client.query('ROLLBACK').catch(() => undefined); });
  const cols = async (t: string) => new Set((await db().query(`SELECT column_name FROM information_schema.columns WHERE table_name = $1`, [t])).rows.map((r) => r.column_name));

  it('the waiver end date, the ticker rule\'s memory and the third tag\'s table', async () => {
    expect((await cols('expense_facts')).has('waiver_end_date')).toBe(true);
    const sc = await cols('share_classes');
    expect(sc.has('ticker_before_sec_rule') && sc.has('sec_rule_moved_at')).toBe(true);
    const a = await cols('class_inception_annual');
    for (const c of ['class_id', 'adsh', 'inception_date', 'loaded_at']) expect(a.has(c), c).toBe(true);
  });

  it('WAIVER_END_SQL (every risk/return load, every setting off): a class\'s own date before its series\' date', async () => {
    await db().query(`INSERT INTO expense_facts (adsh, series_id, class_id, ddate, net_expense_ratio, gross_expense_ratio, waiver) VALUES
      ('A_Q_DB_1', 'S_Q_DB_1', 'C_Q_DB_1', '2026-04-30', 0.008, 0.010, -0.002), ('A_Q_DB_1', 'S_Q_DB_1', 'C_Q_DB_2', '2026-04-30', 0.009, 0.011, -0.002)`);
    const { ahead, ended } = (await db().query(`SELECT (CURRENT_DATE + 3650)::text AS ahead, (CURRENT_DATE - 30)::text AS ended`)).rows[0] as { ahead: string; ended: string };
    const r = await db().query(WAIVER_END_SQL, [['A_Q_DB_1', 'A_Q_DB_1'], ['S_Q_DB_1', 'S_Q_DB_1'], [null, 'C_Q_DB_1'], [ahead, ended]]);
    expect(r.rowCount).toBe(2);
    const got = new Map((await db().query(`SELECT class_id, waiver_end_date::text AS d FROM expense_facts WHERE adsh = 'A_Q_DB_1'`)).rows.map((x) => [x.class_id, x.d]));
    expect(got).toEqual(new Map([['C_Q_DB_1', ended], ['C_Q_DB_2', ahead]]));
    expect((await db().query(WAIVER_END_SQL, [['A_Q_DB_1', 'A_Q_DB_1'], ['S_Q_DB_1', 'S_Q_DB_1'], [null, 'C_Q_DB_1'], [ahead, ended]])).rowCount).toBe(0);
    const on = (await db().query(`SELECT x.class_id, ${classExpenseFigureSql('x', { grossLessWaiver: true, waiverEndDropped: true })}::float AS v FROM expense_facts x WHERE x.adsh = 'A_Q_DB_1' ORDER BY x.class_id`)).rows;
    expect(on.map((x) => x.v)).toEqual([0.010, 0.009]);
  });

  it('a fee table that cannot be right is passed over for the newest table before it; a class with no other keeps no figure', async () => {
    await db().query(`INSERT INTO funds (series_id, name, status) VALUES ('S_FT_1', 'Made-up fee table fund', 'active')`);
    // the figures a load before this rule left on the class, from its only table
    await db().query(`INSERT INTO share_classes (class_id, series_id, net_expense_ratio, gross_expense_ratio, fee_12b1, management_fee, expense_as_of, expense_adsh) VALUES
      ('C_FT_A', 'S_FT_1', 0, 0.0001, 0, 0.0050, '2026-11-30', 'A_FT_NEW'), ('C_FT_B', 'S_FT_1', NULL, NULL, NULL, NULL, NULL, NULL), ('C_FT_C', 'S_FT_1', NULL, NULL, NULL, NULL, NULL, NULL),
      ('C_FT_D', 'S_FT_1', NULL, NULL, NULL, NULL, NULL, NULL), ('C_FT_E', 'S_FT_1', 0.0118, 0.0001, 0, 0.0090, '2026-11-30', 'A_FT_NEW')`);
    await db().query(`INSERT INTO rr_submissions (adsh, filed, effective) VALUES ('A_FT_OLD', '2025-11-20', '2025-11-28'), ('A_FT_NEW', '2026-11-20', '2026-11-30')`);
    await db().query(`INSERT INTO expense_facts (adsh, series_id, class_id, net_expense_ratio, gross_expense_ratio, fee_12b1, management_fee, other_expenses, waiver) VALUES
      ('A_FT_OLD', 'S_FT_1', 'C_FT_A', 0.0058, 0.0058, 0, 0.0050, 0.0008, 0),
      ('A_FT_NEW', 'S_FT_1', 'C_FT_A', 0, 0.0001, 0, 0.0050, 0.0007, -0.0058),
      ('A_FT_OLD', 'S_FT_1', 'C_FT_B', 0.0118, 0.0117, 0, 0.0090, 0.0027, 0.0001),
      ('A_FT_NEW', 'S_FT_1', 'C_FT_B', 0.0118, 0.0001, 0, 0.0090, 0.0027, NULL),
      ('A_FT_OLD', 'S_FT_1', 'C_FT_C', 0, 0.0009, 0, 0.06, 0.0003, -0.0009),
      ('A_FT_NEW', 'S_FT_1', 'C_FT_C', 0, 0.0008, 0, 0.06, 0.0002, -0.0008),
      ('A_FT_OLD', 'S_FT_1', 'C_FT_D', 0.0070, 0.0075, 0.0025, 0.0040, 0.0010, -0.0005),
      ('A_FT_NEW', 'S_FT_1', 'C_FT_D', 0.0068, 0.0074, 0.0025, 0.0040, 0.0009, -0.0006),
      ('A_FT_NEW', 'S_FT_1', 'C_FT_E', 0.0118, 0.0001, 0, 0.0090, 0.0027, NULL)`);
    const counts = await refreshClassExpenses({ db: db(), settings: plainSettings(), log: () => undefined } as unknown as JobContext);
    expect(counts).toEqual({ passed: 3, without: 1 });
    const got = Object.fromEntries((await db().query(`SELECT class_id, net_expense_ratio::float AS net, gross_expense_ratio::float AS gross, expense_as_of::text AS as_of, expense_adsh AS adsh, fee_12b1::float AS b1 FROM share_classes WHERE series_id = 'S_FT_1'`)).rows.map((r) => [r.class_id.slice(-1), [r.net, r.gross, r.as_of, r.adsh, r.b1]]));
    expect(got).toEqual({
      // net 0.00% and total 0.01% over lines of 0.57%: the table before it
      A: [0.0058, 0.0058, '2025-11-28', 'A_FT_OLD', 0],
      // a total of 0.01% under a net figure of 1.18%: the table before it, whose total is right
      B: [0.0118, 0.0117, '2025-11-28', 'A_FT_OLD', 0],
      // a line under the wrong tag, total and net right: the newest table, and its net figure of zero
      C: [0, 0.0008, '2026-11-30', 'A_FT_NEW', 0],
      D: [0.0068, 0.0074, '2026-11-30', 'A_FT_NEW', 0.0025],
      // no other table: no figure
      E: [null, null, null, null, null],
    });
    // the statement and its mirror agree, table by table
    const rows = (await db().query(`SELECT ef.net_expense_ratio::float AS net, ef.gross_expense_ratio::float AS gross, ef.management_fee::float AS "managementFee", ef.other_expenses::float AS "otherExpenses", ef.waiver::float AS waiver, ${feeTableDoubtfulSql('ef')} AS doubtful FROM expense_facts ef WHERE ef.series_id = 'S_FT_1'`)).rows;
    expect(rows).toHaveLength(9);
    for (const r of rows) expect(feeTableDoubtful(r), JSON.stringify(r)).toBe(r.doubtful);
    expect(rows.filter((r) => r.doubtful)).toHaveLength(3);
  });

  it('a cost of 15% or more after the waiver is a figure in the wrong unit; a net figure of zero that its table contradicts isn\'t taken', async () => {
    await db().query(`INSERT INTO funds (series_id, name, status) VALUES ('S_FT_3', 'Made-up fund with figures in the wrong unit', 'active')`);
    await db().query(`INSERT INTO share_classes (class_id, series_id) SELECT 'C_FT_' || x, 'S_FT_3' FROM unnest(ARRAY['F','G','H','J','K','L','M','N','P','Q','R']) x`);
    await db().query(`INSERT INTO rr_submissions (adsh, filed, effective) VALUES ('A_FT_U1', '2025-11-20', '2025-11-28'), ('A_FT_U2', '2026-11-20', '2026-11-30')`);
    await db().query(`INSERT INTO expense_facts (adsh, series_id, class_id, net_expense_ratio, gross_expense_ratio, management_fee, other_expenses, waiver) VALUES
      ('A_FT_U1', 'S_FT_3', 'C_FT_F', 0.0100, 0.0100, 0.0080, 0.0020, NULL), ('A_FT_U2', 'S_FT_3', 'C_FT_F', 1.00, 1.00, 0.80, 0.20, NULL),
      ('A_FT_U2', 'S_FT_3', 'C_FT_G', NULL, 0.16, 0.10, NULL, NULL),
      ('A_FT_U2', 'S_FT_3', 'C_FT_H', 0.0095, 0.2140, 0.0075, 0.2065, -0.2045),
      ('A_FT_U2', 'S_FT_3', 'C_FT_J', NULL, 0.1800, 0.0075, 0.1725, -0.1700),
      ('A_FT_U2', 'S_FT_3', 'C_FT_K', 0.1244, 0.1244, 0.0150, 0.1094, NULL),
      ('A_FT_U2', 'S_FT_3', 'C_FT_L', 0, 0.0135, 0.0100, 0.0035, 0),
      ('A_FT_U2', 'S_FT_3', 'C_FT_M', 0, 0.0108, 0.0075, 0.0033, -0.0032),
      ('A_FT_U2', 'S_FT_3', 'C_FT_N', 0, 0.0040, 0.0035, 0.0005, -0.0040),
      ('A_FT_U2', 'S_FT_3', 'C_FT_P', 0.0110, 0.0100, 0.0090, 0.0027, 0.0010),
      ('A_FT_U2', 'S_FT_3', 'C_FT_Q', 0.0500, 0.0500, 0.0500, 0, NULL),
      ('A_FT_U2', 'S_FT_3', 'C_FT_R', 0.0610, 0.0610, 0.0125, 0.0485, NULL)`);
    await refreshClassExpenses({ db: db(), settings: plainSettings(), log: () => undefined } as unknown as JobContext);
    const got = Object.fromEntries((await db().query(`SELECT class_id, net_expense_ratio::float AS net, expense_adsh AS adsh FROM share_classes WHERE series_id = 'S_FT_3'`)).rows.map((r) => [r.class_id.slice(-1), [r.net === null ? null : Number(r.net.toFixed(4)), r.adsh]]));
    expect(got).toEqual({
      F: [0.01, 'A_FT_U1'], // 100%: the table of the year before
      G: [null, null], // 16% and no other table: no figure
      H: [0.0095, 'A_FT_U2'], // a first year's total of 21.40%, of which the adviser pays all but 0.95%
      J: [0.01, 'A_FT_U2'], // the same with no net line: 18% less the 17% the adviser pays
      K: [0.1244, 'A_FT_U2'], // high, but it can be right
      L: [0.0135, 'A_FT_U2'], // net 0.00% with a total of 1.35% and no waiver
      M: [0.0076, 'A_FT_U2'], // net 0.00% with a total of 1.08% and a waiver of 0.32%
      N: [0, 'A_FT_U2'], // the adviser pays all of it
      Q: [null, null], // 5% for the management alone: 0.05% in the wrong unit
      R: [0.061, 'A_FT_U2'], // 6.10%, most of it interest and other expenses: it can be right
      P: [0.011, 'A_FT_U2'], // the total and what the adviser takes back make the net figure
    });
    const rows = (await db().query(`SELECT ef.net_expense_ratio::float AS net, ef.gross_expense_ratio::float AS gross, ef.management_fee::float AS "managementFee", ef.other_expenses::float AS "otherExpenses", ef.waiver::float AS waiver, ${feeTableDoubtfulSql('ef')} AS doubtful, ${classExpenseFigureSql('ef', { grossLessWaiver: false, waiverEndDropped: false })}::float AS figure FROM expense_facts ef WHERE ef.series_id = 'S_FT_3'`)).rows;
    expect(rows).toHaveLength(12);
    for (const r of rows) {
      expect(feeTableDoubtful(r), JSON.stringify(r)).toBe(r.doubtful);
      expect(classExpenseFigure({ ...r, waiverEnd: null }, { grossLessWaiver: false, waiverEndDropped: false }, '2026-12-02')).toBeCloseTo(r.figure, 9);
    }
  });

  it('the name and ticker of a class are those of its newest filing, whatever stands on it; the SEC\'s list of today decides a ticker that has changed since', async () => {
    await db().query(`INSERT INTO funds (series_id, name, status) VALUES ('S_NM_1', 'Acme Fund with new names', 'active')`);
    await db().query(`INSERT INTO share_classes (class_id, series_id, class_name, ticker) VALUES ('C_NM_A', 'S_NM_1', 'Acme Old Growth Class I', 'ZQOLA'), ('C_NM_B', 'S_NM_1', 'Class B', 'ZQKEP'),
      ('C_NM_C', 'S_NM_1', 'Class C', 'ZQOLC'), ('C_NM_D', 'S_NM_1', 'Class D', 'ZQOND'), ('C_NM_E', 'S_NM_1', 'Class E', NULL), ('C_NM_F', 'S_NM_1', 'Class F', 'ZQOLF')`);
    await db().query(`INSERT INTO rr_submissions (adsh, form, filed) VALUES ('A_NM_1', '485BPOS', '2025-04-28'), ('A_NM_2', '497', '2026-04-28'), ('A_NM_3', '485BPOS', '2026-04-28'), ('A_NM_4', '485APOS', '2026-10-28')`);
    await db().query(`INSERT INTO rr_series_classes (adsh, series_id, class_id, class_name, ticker) VALUES
      ('A_NM_3', 'S_NM_1', 'C_NM_A', 'Acme New Growth Class I', 'zqnwa'), ('A_NM_2', 'S_NM_1', 'C_NM_A', 'Acme Newer Growth', 'ZQMID'), ('A_NM_1', 'S_NM_1', 'C_NM_A', 'Acme Old Growth Class I', 'ZQOLA'),
      ('A_NM_4', 'S_NM_1', 'C_NM_A', 'Acme Draft Class I', 'ZQDRF'),
      ('A_NM_3', 'S_NM_1', 'C_NM_B', 'Class B', 'ZQWRG'), ('A_NM_3', 'S_NM_1', 'C_NM_C', 'Class C', 'ZQOLC'), ('A_NM_3', 'S_NM_1', 'C_NM_D', NULL, 'ZQOND'), ('A_NM_4', 'S_NM_1', 'C_NM_F', 'Class F', 'ZQNWF')`);
    await db().query(`INSERT INTO sec_tickers (cik, series_id, class_id, ticker, loaded_at) SELECT '1', 'S_NM_1', c, t, (SELECT GREATEST(max(loaded_at), now()) FROM sec_tickers)
      FROM (VALUES ('C_NM_B', 'ZQKEP'), ('C_NM_C', 'ZQNWC'), ('C_NM_D', 'ZQNWD'), ('C_NM_E', 'ZQOND')) x(c, t)`);
    const ctx = { db: db(), settings: plainSettings(), log: () => undefined } as unknown as JobContext;
    for (let run = 0; run < 2; run++) {
      await refreshClassNames(ctx);
      const got = Object.fromEntries((await db().query(`SELECT class_id, class_name, ticker FROM share_classes WHERE series_id = 'S_NM_1'`)).rows.map((r) => [r.class_id.slice(-1), [r.class_name, r.ticker]]));
      expect(got).toEqual({
        A: ['Acme New Growth Class I', 'ZQNWA'], // two filings of one day, and a draft after them
        B: ['Class B', 'ZQKEP'],                 // the SEC's list has the ticker on file for this class
        C: ['Class C', 'ZQNWC'],                 // changed since the newest filing
        D: ['Class D', 'ZQOND'],                 // the list has it on another class: the setting for that decides
        E: ['Class E', null],
        F: ['Class F', 'ZQNWF'],                 // a draft is all there is
      });
    }
    expect((await refreshClassNames(ctx)).tickers).toBe(0);
  });

  it('a draft that is not in effect gives no fees while another filing has them', async () => {
    await db().query(`INSERT INTO funds (series_id, name, status) VALUES ('S_FT_4', 'Acme Fund with a draft', 'active')`);
    await db().query(`INSERT INTO share_classes (class_id, series_id) VALUES ('C_FT_X', 'S_FT_4'), ('C_FT_Y', 'S_FT_4')`);
    await db().query(`INSERT INTO rr_submissions (adsh, form, filed) VALUES ('A_FT_E', '485BPOS', '2026-04-17'), ('A_FT_F', '485APOS', '2026-11-04')`);
    await db().query(`INSERT INTO expense_facts (adsh, series_id, class_id, gross_expense_ratio) VALUES ('A_FT_E', 'S_FT_4', 'C_FT_X', 0.0075), ('A_FT_F', 'S_FT_4', 'C_FT_X', 0.0095), ('A_FT_F', 'S_FT_4', 'C_FT_Y', 0.0095)`);
    await refreshClassExpenses({ db: db(), settings: plainSettings(), log: () => undefined } as unknown as JobContext);
    expect((await db().query(`SELECT expense_adsh FROM share_classes WHERE series_id = 'S_FT_4' ORDER BY class_id`)).rows.map((r) => r.expense_adsh)).toEqual(['A_FT_E', 'A_FT_F']);
  });

  it('two filings of one day: the one with the later accession number, whichever was stored first', async () => {
    await db().query(`INSERT INTO funds (series_id, name, status) VALUES ('S_FT_2', 'Made-up fund with two filings of one day', 'active')`);
    await db().query(`INSERT INTO share_classes (class_id, series_id) SELECT 'C_FT_T' || n, 'S_FT_2' FROM generate_series(1, 40) n`);
    await db().query(`INSERT INTO rr_submissions (adsh, filed, effective) VALUES ('A_FT_T1', '2026-10-28', '2026-10-28'), ('A_FT_T2', '2026-10-28', '2026-10-28')`);
    // half of the classes get the earlier number stored first, half the later number
    await db().query(`INSERT INTO expense_facts (adsh, series_id, class_id, net_expense_ratio, gross_expense_ratio)
      SELECT x.adsh, 'S_FT_2', 'C_FT_T' || x.n, CASE x.adsh WHEN 'A_FT_T1' THEN 0.0050 ELSE 0.0060 END, CASE x.adsh WHEN 'A_FT_T1' THEN 0.0050 ELSE 0.0060 END
      FROM (SELECT n, k, CASE WHEN (n % 2 = 0) = (k = 1) THEN 'A_FT_T1' ELSE 'A_FT_T2' END AS adsh FROM generate_series(1, 40) n, generate_series(1, 2) k) x ORDER BY x.k, x.n`);
    const ctx = { db: db(), settings: plainSettings(), log: () => undefined } as unknown as JobContext;
    const picked = async () => (await db().query(`SELECT expense_adsh AS adsh, net_expense_ratio::float AS net, COUNT(*)::int AS classes FROM share_classes WHERE series_id = 'S_FT_2' GROUP BY 1, 2 ORDER BY 1`)).rows;
    await refreshClassExpenses(ctx);
    expect(await picked()).toEqual([{ adsh: 'A_FT_T2', net: 0.006, classes: 40 }]);
    // the other filing's rows written again, which moves them to the end of the table: the same answer
    await db().query(`UPDATE expense_facts SET fee_12b1 = 0 WHERE series_id = 'S_FT_2' AND adsh = 'A_FT_T2'`);
    await refreshClassExpenses(ctx);
    expect(await picked()).toEqual([{ adsh: 'A_FT_T2', net: 0.006, classes: 40 }]);
  });


});
