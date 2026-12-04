/**
 * @file The CUBE job status sets: live and settled are disjoint and, with
 * `unknown`, are every status the wire carries; and each surface that once
 * kept its own copy reads them the same way — `waiting` and
 * `registeringFiles` are live (the case the RUNS panel's copy missed).
 *
 * @module
 */

import { describe, it, expect } from '@jest/globals';
import {
  DAG_LIVE_STATUSES, DAG_NODE_STATUSES, DAG_SETTLED_STATUSES, dagStatus_isLive, dagStatus_isSettled,
} from '../src/dag';

describe('the DAG status sets', () => {
  it('are disjoint', () => {
    const live: Set<string> = new Set(DAG_LIVE_STATUSES);
    expect(DAG_SETTLED_STATUSES.filter((status: string): boolean => live.has(status))).toEqual([]);
  });

  it('with unknown, are exactly the statuses a node may carry', () => {
    const union: string[] = [...DAG_LIVE_STATUSES, ...DAG_SETTLED_STATUSES, 'unknown'].sort();
    expect(union).toEqual([...DAG_NODE_STATUSES].sort());
  });

  it('read every live status as live, waiting and registeringFiles included', () => {
    for (const status of ['created', 'waiting', 'scheduled', 'started', 'registeringFiles']) {
      expect(dagStatus_isLive(status)).toBe(true);
      expect(dagStatus_isSettled(status)).toBe(false);
    }
  });

  it('read every settled status as settled', () => {
    for (const status of ['finishedSuccessfully', 'finishedWithError', 'cancelled']) {
      expect(dagStatus_isSettled(status)).toBe(true);
      expect(dagStatus_isLive(status)).toBe(false);
    }
  });

  it('read unknown, absent and words CUBE never sends (running, copying) as neither', () => {
    for (const status of ['unknown', 'running', 'copying', '', null, undefined]) {
      expect(dagStatus_isLive(status)).toBe(false);
      expect(dagStatus_isSettled(status)).toBe(false);
    }
  });
});
