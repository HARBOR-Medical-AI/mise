/**
 * @file Pins the two duration grammars, which stay apart on purpose: the
 * language's (`lib/duration.ts`, read by `expect --within` and `play --pace`,
 * a bare number is seconds) and the chimes' (`games/chimes.ts`, read by
 * `timer`, a bare number is minutes and a clock `m:ss` is a span). Each
 * test fixes what one grammar accepts and refuses, so neither drifts toward
 * the other unnoticed; the last fixes where they differ.
 *
 * @module
 */

import { describe, it, expect } from '@jest/globals';
import { cuminMock_install } from './support/cuminMock.js';

cuminMock_install(() => ({}));

const { duration_parse: languageDuration_parse } = await import('../src/lib/duration.js');
const { duration_parse: chimeDuration_parse } = await import('../src/builtins/games/chimes.js');

describe('the language duration (lib/duration.ts): one unit, a bare number is seconds', () => {
  it('accepts one number with an optional unit of ms, s, m or h', () => {
    expect(languageDuration_parse('250ms')).toBe(250);
    expect(languageDuration_parse('30s')).toBe(30_000);
    expect(languageDuration_parse('20m')).toBe(1_200_000);
    expect(languageDuration_parse('2h')).toBe(7_200_000);
    expect(languageDuration_parse('45')).toBe(45_000);
    expect(languageDuration_parse('1.5m')).toBe(90_000);
    expect(languageDuration_parse('  30s ')).toBe(30_000);
    expect(languageDuration_parse('0')).toBe(0);
  });

  it('refuses compounds, clocks, capitals, signs and words', () => {
    for (const text of ['', '1h30m', '2:30', '5M', '-5', '+5', '5 m', '5d', '.5s', 'soon']) {
      expect(languageDuration_parse(text)).toBeNull();
    }
  });
});

describe('the chime duration (games/chimes.ts): compounds and clocks, a bare number is minutes', () => {
  it('accepts h/m/s compounds, m:ss and h:mm:ss clocks, bare minutes, any case', () => {
    expect(chimeDuration_parse('90s')).toBe(90_000);
    expect(chimeDuration_parse('5m')).toBe(300_000);
    expect(chimeDuration_parse('5M')).toBe(300_000);
    expect(chimeDuration_parse('1h30m')).toBe(5_400_000);
    expect(chimeDuration_parse('1h30m15s')).toBe(5_415_000);
    expect(chimeDuration_parse('1.5m')).toBe(90_000);
    expect(chimeDuration_parse('2:30')).toBe(150_000);
    expect(chimeDuration_parse('1:00:00')).toBe(3_600_000);
    expect(chimeDuration_parse('7')).toBe(420_000);
    expect(chimeDuration_parse(' 7 ')).toBe(420_000);
  });

  it('refuses milliseconds, units out of order, signs and words', () => {
    for (const text of ['', '250ms', '30m1h', '-5', '5 m', '5d', '1:2:3:4', 'soon']) {
      expect(chimeDuration_parse(text)).toBeNull();
    }
  });
});

describe('where the two grammars differ (SD10: not folded)', () => {
  it('reads the same words as different spans, or as no span', () => {
    expect(languageDuration_parse('7')).toBe(7_000);
    expect(chimeDuration_parse('7')).toBe(420_000);
    expect(languageDuration_parse('1h30m')).toBeNull();
    expect(chimeDuration_parse('1h30m')).toBe(5_400_000);
    expect(languageDuration_parse('250ms')).toBe(250);
    expect(chimeDuration_parse('250ms')).toBeNull();
  });
});
