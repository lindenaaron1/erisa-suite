// Industry codes for the companies that funds hold. EDGAR assigns a Standard Industrial Classification (SIC) code to
// every registrant; the SEC's quarterly Financial Statement Data Sets carry it for every filer of financial statements
// (sub.txt: cik, name, sic, filed).
import { RemoteZip } from './remote-zip.js';
import { SEC_PAGES, listDatasetZips } from './sec-datasets.js';
import { streamEntry } from './nport.js';
import { bulkInsert, query } from '../db/pool.js';
import type { Job, JobContext, JobParams } from '../jobs/types.js';
import { intParam } from '../jobs/types.js';
import { sectorForSic } from '../engine/sectors.js';

const SOURCE = 'sec-fsds';

/** Pure: a periodic report's form as the kind of filer; null for other forms (8-K and the like say nothing). */
export function filerTypeOfForm(form: string | null | undefined): 'domestic' | 'foreign' | null {
  const f = (form ?? '').trim().toUpperCase();
  if (/^10-(K|Q|KT|QT)(\/A)?$/.test(f)) return 'domestic';
  if (/^(20-F|40-F|6-K)(\/A)?$/.test(f)) return 'foreign';
  return null;
}

export const issuersJob: Job = {
  name: 'issuers',
  description: 'Issuer industry codes (SIC) from the SEC financial statement data sets, mapped to broad sectors, plus the issuer-name match table. Params: quarters=4 (how many recent quarters to read)',
  async run(ctx: JobContext, params: JobParams) {
    const n = intParam(params, 'quarters', 4);
    const all = await listDatasetZips(ctx.sec, SEC_PAGES.fsds, /^\d{4}q[1-4]$/i);
    const selected = all.slice(0, n).reverse();   // oldest first, so the newest filing wins
    const issuers = new Map<string, { name: string; sic: number; filed: string }>();
    const filers = new Map<string, { type: 'domestic' | 'foreign'; form: string; filed: string; countryBa: string | null; countryInc: string | null }>();
    let rows = 0;
    for (const [i, ds] of selected.entries()) {
      ctx.signal?.throwIfAborted();
      ctx.progress?.(i, selected.length, 'files');
      const zip = new RemoteZip(ctx.sec, ds.url);
      await zip.list();
      ctx.log(`${ds.label}: reading sub.txt`);
      rows += await streamEntry(ctx, zip, ds, 'sub.txt', (row) => {
        const cik = String(Number(row.cik ?? ''));
        if (!row.cik || !Number.isFinite(Number(row.cik))) return;
        const filed = row.filed && /^\d{8}$/.test(row.filed) ? `${row.filed.slice(0, 4)}-${row.filed.slice(4, 6)}-${row.filed.slice(6, 8)}` : '1900-01-01';
        const type = filerTypeOfForm(row.form);
        if (type) { const f = filers.get(cik); if (!f || filed >= f.filed) filers.set(cik, { type, form: String(row.form).trim(), filed, countryBa: (row.countryba ?? '').trim() || null, countryInc: (row.countryinc ?? '').trim() || null }); }
        const sic = Number(row.sic ?? '');
        if (!Number.isFinite(sic) || sic <= 0) return;
        const prev = issuers.get(cik);
        if (!prev || filed >= prev.filed) issuers.set(cik, { name: (row.name ?? '').trim(), sic, filed });
      }, SOURCE);
    }
    const filerRows = [...filers.entries()].map(([cik, f]) => ({ cik, filer_type: f.type, last_form: f.form, filed: f.filed === '1900-01-01' ? null : f.filed, country_ba: f.countryBa, country_inc: f.countryInc }));
    const filerN = await bulkInsert('filer_types', { cik: 'text', filer_type: 'text', last_form: 'text', filed: 'date', country_ba: 'text', country_inc: 'text' }, filerRows,
      '(cik) DO UPDATE SET filer_type = EXCLUDED.filer_type, last_form = EXCLUDED.last_form, filed = EXCLUDED.filed, country_ba = EXCLUDED.country_ba, country_inc = EXCLUDED.country_inc, updated_at = now()', ctx.db);
    ctx.log(`filer types: ${filerN} companies (${filerRows.filter((r) => r.filer_type === 'domestic').length} domestic, ${filerRows.filter((r) => r.filer_type === 'foreign').length} foreign)`);
    const out = [...issuers.entries()].map(([cik, v]) => ({ cik, name: v.name || null, sic: v.sic, sector: sectorForSic(v.sic), source: 'fsds', filed: v.filed === '1900-01-01' ? null : v.filed }));
    const written = await bulkInsert('issuer_sic', { cik: 'text', name: 'text', sic: 'int', sector: 'text', source: 'text', filed: 'date' }, out,
      '(cik) DO UPDATE SET name = EXCLUDED.name, sic = EXCLUDED.sic, sector = EXCLUDED.sector, source = EXCLUDED.source, filed = EXCLUDED.filed, updated_at = now()', ctx.db);
    // names: registrants from the data sets and from the ticker file; a normalized name that points at more than one CIK
    // is dropped
    await query('TRUNCATE issuer_names', [], ctx.db);
    const names = await query<{ n: string }>(
      `WITH src AS (
         SELECT norm_issuer(name) AS norm, cik FROM issuer_sic WHERE name IS NOT NULL
         UNION
         SELECT norm_issuer(name) AS norm, cik FROM company_tickers WHERE name IS NOT NULL
       ), uniq AS (
         SELECT norm, MIN(cik) AS cik FROM src WHERE norm IS NOT NULL AND length(norm) >= 3 GROUP BY norm HAVING COUNT(DISTINCT cik) = 1
       )
       INSERT INTO issuer_names (norm, cik) SELECT norm, cik FROM uniq RETURNING 1 AS n`, [], ctx.db);
    const withSector = out.filter((r) => r.sector).length;
    ctx.log(`issuers: ${rows} submissions read in ${selected.length} quarters, ${written} issuers kept (${withSector} with a sector), ${names.length} names for matching`);
    return { quarters: selected.length, submissions: rows, issuers: written, with_sector: withSector, names: names.length };
  },
};
