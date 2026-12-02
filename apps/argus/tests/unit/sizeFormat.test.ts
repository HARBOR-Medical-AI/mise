/**
 * @file The one compact size form: the roster and a feed's facts say `B`
 * under a kibibyte, the files pane's grid and cards stand bare.
 */
import { describe, it, expect } from '@jest/globals';
import { size_format } from '../../src/features/dag/roster.js';

describe('size_format', () => {
  it('says B under a kibibyte for the roster and the facts', () => {
    expect(size_format(0)).toBe('0B');
    expect(size_format(512)).toBe('512B');
  });

  it('stands bare under a kibibyte for the files pane, as its column says what it counts', () => {
    expect(size_format(512, false)).toBe('512');
  });

  it('is the same for both above a kibibyte', () => {
    for (const unitBelowKi of [true, false]) {
      expect(size_format(2_500, unitBelowKi)).toBe('2.4K');
      expect(size_format(13 * 1024 * 1024, unitBelowKi)).toBe('13M');
      expect(size_format(3 * 1024 ** 4, unitBelowKi)).toBe('3.0T');
      expect(size_format(2048 * 1024 ** 4, unitBelowKi)).toBe('2048T');
    }
  });
});
