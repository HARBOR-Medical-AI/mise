/**
 * @file A byte count in the nearest binary unit, as the engine's DICOM
 * readout and ARGUS's image bar both say it.
 *
 * Key components:
 * - bytes_format: `512 B`, `2.0 KB`, `2.4 MB`.
 *
 * Typical usage:
 * ```ts
 * rows.push(['BYTES', bytes_format(model.bytes)]);
 * ```
 *
 * Dependencies: none.
 *
 * @module
 */

/**
 * Bytes in the nearest binary unit, one decimal above a kilobyte.
 *
 * @param bytes - The count.
 * @returns `512 B`, `2.0 KB`, `2.4 MB`, up to terabytes.
 *
 * @example
 * ```ts
 * bytes_format(2_500_000); // '2.4 MB'
 * ```
 */
export function bytes_format(bytes: number): string {
  const units: string[] = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value: number = bytes;
  let unit: number = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return unit === 0 ? `${String(bytes)} B` : `${value.toFixed(1)} ${units[unit]}`;
}
