import { describe, it, expect } from 'vitest';
import { leveragedOrInverseNamed, leverageMarks, leverageDirection } from '../src/engine/classify.js';

describe('the written multiples, "Daily Target" and "Daily Inverse" in a name', () => {
  it('"2X", "3X" and "-2X", as the leveraged families write them', () => {
    for (const [n, w] of [
      ['T-REX 2X Long NVIDIA Daily Target ETF', '2X'],
      ['Tradr 2X Long TSLA Daily ETF', '2X'],
      ['Leverage Shares 3x Long Palantir ETF', '3x'],
      ['Direxion Daily Small Cap Bull 3X Shares', '3X'],
      ['REX Shares -2X Bitcoin ETF', '-2X'],
    ] as Array<[string, string]>) {
      expect(leveragedOrInverseNamed(n, null), n).toBe(w);
      expect(leverageMarks([n]).strong, n).toBe(w);
    }
  });

  it('"Daily Target" alone in a name, with no multiple beside it', () => {
    for (const n of ['REX Bitcoin Daily Target ETF', 'Defiance Daily Target MSTR ETF', 'Acme Daily-Target Ether Fund', 'Acme Daily‑Target Ether Fund', 'ACME DAILY TARGET COIN ETF']) {
      expect(leveragedOrInverseNamed(n, null), n).toMatch(/^daily[- ]target$/i);
      expect(leverageMarks([n]).strong, n).toMatch(/^daily[- ]target$/i);
      expect(leverageMarks([n, null, null]).weak, n).toBeNull();
    }
  });

  it('a multiple beside "Daily Target" is still the word printed (it comes first)', () => {
    expect(leveragedOrInverseNamed('Defiance Daily Target 1.75X Long MSTR ETF', null)).toBe('1.75X');
    expect(leveragedOrInverseNamed('T-REX 2X Inverse Tesla Daily Target ETF', null)).toBe('2X Inverse');
  });

  it('a mark in the index still prints before "Daily Target" in the name (every other mark of both texts comes first)', () => {
    expect(leveragedOrInverseNamed('Acme Bitcoin Daily Target ETF', 'Bitcoin 2x Daily Index')).toBe('2x');
    expect(leveragedOrInverseNamed('Acme Bitcoin Daily Target ETF', 'Bitcoin Inverse Daily Index')).toBe('Inverse');
    expect(leverageMarks(['Acme Bitcoin Daily Target ETF', 'Bitcoin 2x Daily Index']).strong).toBe('2x');
    expect(leveragedOrInverseNamed('Acme Bitcoin Daily Target ETF', null, 'Bitcoin 2x Daily Index')).toBe('2x');
    expect(leveragedOrInverseNamed('Acme Bitcoin Daily Target ETF', 'Bitcoin Index', null)).toMatch(/^daily target$/i);
    expect(leverageMarks(['Acme Bitcoin Daily Target ETF', null, 'Bitcoin 2x Daily Index']).strong).toBe('2x');
  });


  it('"Daily Inverse", in a name and in an index', () => {
    expect(leveragedOrInverseNamed('Acme Daily Inverse Gold ETF', null)).toBe('Daily Inverse');
    expect(leveragedOrInverseNamed('Acme Fund', 'Acme Daily Inverse Gold Index')).toBe('Daily Inverse');
    expect(leverageMarks(['Acme Daily Inverse Gold ETF']).strong).toBe('Daily Inverse');
  });

  it('the direction: "Daily Target" with "Long" or nothing reads leveraged; with "Inverse" or "-2X" inverse', () => {
    expect(leverageDirection(['REX Bitcoin Daily Target ETF'])).toBe('LEVERAGED');
    expect(leverageDirection(['T-REX 2X Long NVIDIA Daily Target ETF'])).toBe('LEVERAGED');
    expect(leverageDirection(['T-REX 2X Inverse Tesla Daily Target ETF'])).toBe('INVERSE');
    expect(leverageDirection(['REX Shares -2X Bitcoin ETF'])).toBe('INVERSE');
  });
});

describe('what it must not catch', () => {
  it('"target" in its ordinary senses: target date, retirement, maturity, income, volatility, risk, return, distribution', () => {
    for (const n of [
      'Vanguard Target Retirement 2050 Fund',
      'Acme Daily Target Date 2045 Fund',
      'Acme Daily Target-Date 2045 Fund',
      'Acme Daily Target  Date 2045 Fund',
      'Acme Daily Target - Date 2045 Fund',
      'Acme Daily Target–Date 2045 Fund',
      'Acme Daily Target Managed Volatility Fund',
      'Acme Daily Target Volatility Weighted Fund',
      'Acme Daily Target Retirement Income Fund',
      'Acme Daily Target Maturity 2030 Bond ETF',
      'Acme Daily Target Income Fund',
      'Acme Daily Target Volatility Fund',
      'Acme Daily Target Risk Fund',
      'Acme Daily Target Return Fund',
      'Acme Daily Target Distribution ETF',
      'Target Date 2030 Daily Fund',
      'Daily Income Target Fund',
      'Acme Daily Targeted Volatility Fund',
    ]) {
      expect(leveragedOrInverseNamed(n, null), n).toBeNull();
      expect(leverageMarks([n]).strong, n).toBeNull();
    }
  });

  it('"Daily Target" in an index alone marks nothing (an index named for a daily volatility target is no leveraged fund)', () => {
    expect(leveragedOrInverseNamed('Acme Growth Fund', 'Acme Daily Target Index')).toBeNull();
    expect(leverageMarks(['Acme Growth Fund', 'Acme Daily Target Index', null]).strong).toBeNull();
  });

  it('the eleven REX funds carry none of these words: the name test does not mark them', () => {
    for (const n of ['REX Drone ETF', 'REX COIN Growth & Income ETF', 'REX CRWV Growth & Income ETF', 'REX HOOD Growth & Income ETF', 'REX IncomeMax Option Strategy ETF', 'REX LLY Growth & Income ETF', 'REX MSTR Growth & Income ETF', 'REX NVDA Growth & Income ETF', 'REX PLTR Growth & Income ETF', 'REX TSLA Growth & Income ETF', 'REX WMT Growth & Income ETF']) {
      expect(leveragedOrInverseNamed(n, null), n).toBeNull();
      expect(leverageMarks([n]).strong, n).toBeNull();
    }
  });
});
