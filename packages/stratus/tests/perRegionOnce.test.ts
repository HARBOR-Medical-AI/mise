/**
 * @file A region's SDK calls are made once and kept: a daemon that made them
 * anew per command left every client's circuit-breaker timer running.
 */
import { describe, it, expect } from '@jest/globals';
import { perRegion_once } from '../src/cloud/oci/clients.js';

describe('perRegion_once', () => {
  it('makes a region\'s calls on the first ask and hands the same calls back after', () => {
    const asked: string[] = [];
    const calls: (region: string) => { region: string } = perRegion_once((region: string) => {
      asked.push(region);
      return { region };
    });
    const first: { region: string } = calls('us-ashburn-1');
    expect(calls('us-ashburn-1')).toBe(first);
    expect(calls('us-phoenix-1')).not.toBe(first);
    expect(calls('us-phoenix-1').region).toBe('us-phoenix-1');
    expect(asked).toEqual(['us-ashburn-1', 'us-phoenix-1']);
  });
});
