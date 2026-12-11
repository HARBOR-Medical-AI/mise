/**
 * @file A region's API is made once and kept: a daemon that made it anew per
 * command left every SDK client's circuit-breaker timers running.
 */
import { describe, it, expect } from '@jest/globals';
import { regionApi_memoize } from '../src/cloud/oci/clients.js';

describe('regionApi_memoize', () => {
  it('makes a region\'s API on the first ask and hands the same API back after', () => {
    const asked: string[] = [];
    const api: (region: string) => { region: string } = regionApi_memoize((region: string) => {
      asked.push(region);
      return { region };
    });
    const first: { region: string } = api('us-ashburn-1');
    expect(api('us-ashburn-1')).toBe(first);
    expect(api('us-phoenix-1')).not.toBe(first);
    expect(api('us-phoenix-1').region).toBe('us-phoenix-1');
    expect(asked).toEqual(['us-ashburn-1', 'us-phoenix-1']);
  });
});
