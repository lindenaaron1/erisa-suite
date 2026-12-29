import { describe, it, expect } from 'vitest';
process.env.DATABASE_URL = 'postgres://nobody@127.0.0.1:1/no_such_database';
import { manualGroupKept } from '../src/manual/manual-funds.js';
import { pinMovedWhy } from '../src/ingest/universe.js';

describe('a save that keeps its stored group leaves the fund where the rules placed it, in every case', () => {
  it('a stored new group that merged away: the fund stays where its group went', () => {
    expect(manualGroupKept('SECTOR_ENERGY_LP', 'SECTOR_ENERGY_LP', 'SECTOR')).toBe('SECTOR');
    expect(manualGroupKept('ALT_MACRO', 'ALT_MACRO', 'ALTERNATIVES')).toBe('ALTERNATIVES');
    expect(manualGroupKept('ALT_LEVERAGED_COMMODITY', 'ALT_LEVERAGED_COMMODITY', 'ALT_LEVERAGED_OTHER')).toBe('ALT_LEVERAGED_OTHER');
    expect(manualGroupKept('SECTOR_ENERGY_LP', 'SECTOR_ENERGY_LP', 'US_LARGE_BLEND')).toBe('SECTOR_ENERGY_LP');
  });
  it('an earlier sector pin the rules sent to a trading group stays there', () => {
    expect(manualGroupKept('SECTOR', 'SECTOR', 'ALT_LEVERAGED_EQUITY')).toBe('ALT_LEVERAGED_EQUITY');
    expect(manualGroupKept('SECTOR', 'SECTOR', 'ALT_DEFINED_OUTCOME')).toBe('SECTOR');
  });
});

describe('an earlier sector pin a leveraged fund\'s rules send to a trading group names the leveraged rule, not the sector rules', () => {
  it('the reason', () => {
    expect(pinMovedWhy('SECTOR', 'ALT_LEVERAGED_EQUITY', 5, 36, true)).toBe('; the override names "Sector and specialty stocks" and was set before the sector groups; as a leveraged or inverse fund it is ranked with the other such trading funds, in "Alternatives, leveraged stock funds"');
    expect(pinMovedWhy('SECTOR', 'SECTOR_TECHNOLOGY', 5, 36)).toBe('; the override names "Sector and specialty stocks" and was set before the sector groups, so the sector rules place the fund: "Sector stocks, technology"');
  });
});

