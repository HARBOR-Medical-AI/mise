/**
 * @file The one byte format the DICOM readout and the image bar share.
 */
import { describe, it, expect } from '@jest/globals';
import { bytes_format } from '../src/bytes';

describe('bytes_format', () => {
  it('names the nearest unit', () => {
    expect(bytes_format(512)).toBe('512 B');
    expect(bytes_format(2048)).toBe('2.0 KB');
    expect(bytes_format(2_500_000)).toBe('2.4 MB');
    expect(bytes_format(3 * 1024 ** 4)).toBe('3.0 TB');
  });

  it('stops at terabytes', () => {
    expect(bytes_format(2048 * 1024 ** 4)).toBe('2048.0 TB');
  });
});
