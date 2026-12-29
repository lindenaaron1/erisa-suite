import { describe, it, expect } from 'vitest';
import { dayWords, monthWords } from '../src/engine/date-words.js';
import { missingMonthsReason, scoreGroup, type ScoreInput } from '../src/engine/score.js';
import { plainSettings } from './helpers/settings.js';
import ExcelJS from 'exceljs';
import { buildWorkbook } from '../src/export/xlsx.js';

describe('dates inside the program\'s sentences are written as people write them', () => {
  it('a day and a month in words; anything that is no date comes back as given', () => {
    expect(dayWords('2026-12-27')).toBe('December 27, 2026');
    expect(dayWords('2026-09-05T10:00:00Z')).toBe('September 5, 2026');
    expect(monthWords('2026-06')).toBe('June 2026');
    expect(monthWords('2026-06-01')).toBe('June 2026');
    for (const other of ['', 'n/a', '2026', '2026-13-01', '2026-00']) { expect(dayWords(other)).toBe(other); expect(monthWords(other)).toBe(other); }
    // a month alone has no day to write
    expect(dayWords('2026-06')).toBe('2026-06');
  });
  it('the reason a class has no score names the missing months in words', () => {
    expect(missingMonthsReason(['2024-03-01'])).toBe('Monthly return missing for March 2024 within the 36 months to the scoring month (neither the SEC nor the price vendor has it)');
    expect(missingMonthsReason(['2024-03-01', '2024-04-01', '2025-01-01', '2025-02-01'])).toMatch(/^Monthly return missing for March 2024, April 2024, January 2025 and 1 more within/);
  });
  it('a class that started after the scoring month says when, in words', () => {
    const one: ScoreInput = { classId: 'C1', seriesId: 'S1', groupCode: 'US_LARGE_BLEND', isRegistered: true, historyMonths: 0, returns: [], inceptionAfterMonth: '2026-04-30' } as unknown as ScoreInput;
    const r = scoreGroup([one], plainSettings().scoring);
    expect(r[0]).toMatchObject({ scored: false, unscoredReason: 'Not yet launched in the scoring month (inception April 30, 2026)' });
  });
  it('an Excel file says the day it was made in words', async () => {
    const file = await buildWorkbook({ title: 'Made-up plan', subtitle: 'Screening results', madeOn: '2026-12-28', asOf: 'Data through May 2026' }, [{ name: 'Results', columns: [{ header: 'Ticker', key: 'ticker' }], rows: [{ ticker: 'ZALIX' }] }]);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(file as unknown as ArrayBuffer);
    expect(String(book.worksheets[0]!.getCell('A2').value)).toBe('Screening results  ·  Data through May 2026  ·  Made on December 28, 2026');
  });
});
