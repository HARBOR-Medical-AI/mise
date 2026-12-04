/**
 * @file A graph's view, as the lines that put it back; and the beat the roster re-asks at.
 */
import { describe, it, expect } from '@jest/globals';
import { dagView_lines, rosterTick_ms } from '../../src/features/dag/panel.js';

describe('dagView_lines', () => {
  it('says every mode in the form that sets it, then the selected job', () => {
    expect(dagView_lines({ layout: 'molecule', projection: '2d', scale: 'size', hue: 'compute', census: 'census', draw: 'stars', pulse: 'pulse on', gravity: 'gravity off', place: 'pl-dicom_repack_620500' }))
      .toEqual(['dag layout molecule', 'dag projection 2d', 'dag draw stars', 'dag pulse on', 'dag scale size', 'dag census on', 'dag gravity off', 'dag hue compute', 'dag select pl-dicom_repack_620500']);
    expect(dagView_lines({ layout: 'ranked', projection: '3d', scale: 'time', hue: 'status', census: 'shape' }))
      .toEqual(['dag layout ranked', 'dag projection 3d', 'dag scale time', 'dag census off', 'dag hue status']);
  });

  it('says nothing for a block that is absent', () => {
    expect(dagView_lines({ layout: '', projection: '', scale: '', hue: '', census: '', place: null })).toEqual([]);
  });
});

describe('rosterTick_ms', () => {
  it('re-asks at the live beat while a listed feed is running (a feed\'s status, not a node\'s), and slowly once every feed is done', () => {
    expect(rosterTick_ms([{ status: 'finishedSuccessfully' }, { status: 'running' }])).toBe(10_000);
    expect(rosterTick_ms([{ status: 'finishedSuccessfully' }, { status: 'finishedWithError' }, { status: 'cancelled' }, { status: 'empty' }])).toBe(60_000);
  });
});
