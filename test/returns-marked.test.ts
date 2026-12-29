import { describe, it, expect } from 'vitest';

describe('borrowed and corrected returns are marked figure by figure', () => {
  it('counts the borrowed or corrected months of each window', async () => {
    const { constructedMonths } = await import('../src/scoring/score-job.js');
    const tail = [...Array.from({ length: 30 }, () => ({ source: 'extended' })), ...Array.from({ length: 30 }, () => ({ source: 'nport' }))];
    expect(constructedMonths(tail)).toEqual({ ret1y: 0, ret3y: 6, ret5y: 30 });
    expect(constructedMonths(Array.from({ length: 60 }, () => ({ source: 'nport' })))).toBeNull();
    expect(constructedMonths([...Array.from({ length: 59 }, () => ({ source: 'nport' })), { source: 'corrected' }])).toEqual({ ret1y: 1, ret3y: 1, ret5y: 1 });
  });
});

describe('an index fund is measured against a fund on its own index; a stand-in never decides', () => {
  it('dashes, the 1-3 year Treasury and the Treasury bill indexes', async () => {
    const { indexProxyFor, normalizeDashes } = await import('../src/engine/index-proxies.js');
    expect(normalizeDashes('1–3 Year — 0‒5')).toBe('1-3 Year - 0-5');
    expect(indexProxyFor('Spliced Bloomberg U.S. Treasury 1–3 Year Index')).toMatchObject({ ticker: 'SHY', standIn: false });
    expect(indexProxyFor('Bloomberg US Treasury Bill 1-3 Month Index')).toMatchObject({ ticker: 'BIL', standIn: false });
    expect(indexProxyFor('ICE BofA US Treasury Bill Index')).toMatchObject({ ticker: 'BIL', standIn: true });
    expect(indexProxyFor('Bloomberg U.S. Treasury Index')).toMatchObject({ ticker: 'GOVT', standIn: true });
    expect(indexProxyFor('Bloomberg U.S. Treasury 3–10 Year Index')).toBeNull();
    expect(indexProxyFor('S&P 500 Index')).toMatchObject({ ticker: 'IVV', standIn: false });
  });
});

