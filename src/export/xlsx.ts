// Excel workbooks: a title, a line that says what is in the sheet, a header row that stays in view, and a number format
// for every column.
import ExcelJS from 'exceljs';
import { PROGRAM_NAME } from '../config/names.js';
import { dayWords } from '../engine/date-words.js';

export type CellFormat = 'text' | 'int' | 'num' | 'pct' | 'pct4' | 'money' | 'date' | 'bool';

export interface SheetColumn { header: string; key: string; width?: number; fmt?: CellFormat }
export interface SheetSpec { name: string; columns: SheetColumn[]; rows: Array<Record<string, unknown>>; note?: string }
export interface WorkbookMeta { title: string; subtitle?: string; madeOn: string; asOf?: string }

const FONT = 'Calibri';
const INK = 'FF1F2937';
const QUIET = 'FF6B7280';
const LINE = 'FFD1D5DB';
const HEAD = 'FFF3F4F6';
/** The last line above the table in every workbook. */
export const WORKBOOK_NOTE = 'Research, not investment advice. Figures come from SEC filings and, with a Tiingo key, from Tiingo.';

const NUMBER_FORMATS: Record<CellFormat, string> = {
  text: '@', int: '#,##0', num: '#,##0.00', pct: '0.00%', pct4: '0.0000%', money: '"$"#,##0', date: 'yyyy-mm-dd', bool: '@',
};

/** Pure-ish: convert a raw value for its column format (dates become Date objects, booleans become Yes/No). */
export function cellValue(v: unknown, fmt: CellFormat | undefined): unknown {
  if (v === null || v === undefined) return null;
  if (fmt === 'bool') return v === true ? 'Yes' : v === false ? 'No' : String(v);
  if (fmt === 'date') { const s = String(v).slice(0, 10); const d = new Date(`${s}T00:00:00Z`); return Number.isNaN(d.getTime()) ? s : d; }
  if (fmt === 'int' || fmt === 'num' || fmt === 'pct' || fmt === 'pct4' || fmt === 'money') { const n = Number(v); return Number.isFinite(n) ? n : null; }
  if (Array.isArray(v)) return v.join('; ');
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/** Safe sheet name: Excel allows 31 characters and no []:*?/\ */
export function sheetName(s: string): string {
  const clean = s.replace(/[[\]:*?/\\]/g, ' ').replace(/\s+/g, ' ').trim();
  return (clean || 'Sheet').slice(0, 31);
}

export async function buildWorkbook(meta: WorkbookMeta, sheets: SheetSpec[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = PROGRAM_NAME;
  wb.created = new Date();
  const used = new Set<string>();
  for (const spec of sheets) {
    let name = sheetName(spec.name);
    let i = 2;
    while (used.has(name.toLowerCase())) name = sheetName(`${spec.name.slice(0, 27)} ${i++}`);
    used.add(name.toLowerCase());
    const ws = wb.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 4 }] });
    const ncols = Math.max(1, spec.columns.length);
    const above: Array<[string, Partial<ExcelJS.Font>]> = [
      [meta.title, { size: 14, bold: true, color: { argb: INK } }],
      [[meta.subtitle, meta.asOf, `Made on ${dayWords(meta.madeOn)}`, spec.note].filter(Boolean).join('  ·  '), { size: 10, color: { argb: QUIET } }],
      [WORKBOOK_NOTE, { size: 9, color: { argb: QUIET } }],
    ];
    above.forEach(([text, font], r) => {
      ws.mergeCells(r + 1, 1, r + 1, ncols);
      const cell = ws.getCell(r + 1, 1);
      cell.value = text;
      cell.font = { name: FONT, ...font };
      cell.alignment = { vertical: 'middle' };
    });
    ws.getRow(1).height = 24;
    const right = (c: SheetColumn) => !!c.fmt && !['text', 'bool', 'date'].includes(c.fmt);
    const headerRow = ws.getRow(4);
    spec.columns.forEach((c, idx) => {
      const cell = headerRow.getCell(idx + 1);
      cell.value = c.header;
      cell.font = { name: FONT, size: 10, bold: true, color: { argb: INK } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEAD } };
      cell.border = { bottom: { style: 'thin', color: { argb: LINE } } };
      cell.alignment = { vertical: 'middle', wrapText: true, horizontal: right(c) ? 'right' : 'left' };
      ws.getColumn(idx + 1).width = c.width ?? (c.fmt === 'text' || !c.fmt ? 28 : 14);
    });
    headerRow.height = 30;
    spec.rows.forEach((r, ri) => {
      const row = ws.getRow(5 + ri);
      spec.columns.forEach((c, ci) => {
        const cell = row.getCell(ci + 1);
        cell.value = cellValue(r[c.key], c.fmt) as ExcelJS.CellValue;
        cell.numFmt = NUMBER_FORMATS[c.fmt ?? 'text'];
        cell.font = { name: FONT, size: 10, color: { argb: INK } };
        cell.alignment = { vertical: 'top', ...(right(c) ? { horizontal: 'right' as const } : {}), ...((c.width ?? 0) >= 40 ? { wrapText: true } : {}) };
      });
    });
    ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4 + Math.max(1, spec.rows.length), column: ncols } };
  }
  return Buffer.from(await wb.xlsx.writeBuffer() as ArrayBuffer);
}
