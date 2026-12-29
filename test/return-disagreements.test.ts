import { describe, it, expect } from 'vitest';
import { chooseSource } from '../src/data/returns.js';

const rows = [
  { month: '2026-07-01', ret: 0.011, source: 'tiingo' }, { month: '2026-07-01', ret: 0.012, source: 'nport' },
  { month: '2026-08-01', ret: 0.0, source: 'tiingo' }, { month: '2026-08-01', ret: 0.0223, source: 'nport' },
  { month: '2026-09-01', ret: -0.025, source: 'tiingo' },
];

describe('the SEC-reported figure is used for a fund-month on the record', () => {
  it('ranks the SEC figure ahead of the vendor in the flagged months', () => {
    const plain = chooseSource(rows, { preferVendor: true });
    expect(plain.map((p) => p.source)).toEqual(['nport', 'nport', 'tiingo']);
    const flagged = chooseSource(rows, { preferVendor: true }, new Set(['2026-08-01', '2026-09-01']));
    expect(flagged.map((p) => [p.month, p.source, p.ret])).toEqual([['2026-07-01', 'nport', 0.012], ['2026-08-01', 'nport', 0.0223], ['2026-09-01', 'tiingo', -0.025]]);
  });
  it('does not hold the month out: with no SEC figure yet, the vendor figure stands', () => {
    const flagged = chooseSource(rows, { preferVendor: true }, new Set(['2026-09-01']));
    expect(flagged).toHaveLength(3);
    expect(flagged[2]).toEqual({ month: '2026-09-01', ret: -0.025, source: 'tiingo' });
  });
  it('leaves the other sources as they rank: a manual or money market figure still comes first, and the SEC figure wins anyway when the vendor is not preferred', () => {
    const mm = chooseSource([{ month: '2026-08-01', ret: 0.004, source: 'nmfp' }, ...rows], { preferVendor: true }, new Set(['2026-08-01']));
    expect(mm.find((p) => p.month === '2026-08-01')!.source).toBe('nmfp');
    expect(chooseSource(rows, { preferVendor: false }).map((p) => p.source)).toEqual(['nport', 'nport', 'tiingo']);
  });
});

