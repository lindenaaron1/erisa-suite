import { describe, it, expect } from 'vitest';
import { peerGroupForIndexName } from '../src/engine/classify.js';

describe('index names written out in words are not read as the fund\'s own index', () => {
  it('gives no peer group for them', () => {
    for (const name of ['S P Five Hundred Index', 'Russell Two Thousand Index', 'Russell Three Thousand Index', 'Russell One Thousand Index', 'Nasdaq One Hundred Index', 'N A S D A Q One Hundred Index', 'S P Composite One Thousand Five Hundred Index']) {
      expect(peerGroupForIndexName(name), name).toBeNull();
    }
  });
  it('still reads the same indexes written with figures', () => {
    expect(peerGroupForIndexName('S&P 500 Index')).toBe('US_LARGE_BLEND');
    expect(peerGroupForIndexName('Russell 2000 Index')).toBe('US_SMALL_BLEND');
    expect(peerGroupForIndexName('S&P MidCap 400 Index')).toBe('US_MID_BLEND');
  });
});
