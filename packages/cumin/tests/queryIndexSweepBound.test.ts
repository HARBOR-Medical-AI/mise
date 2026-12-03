/**
 * @file The PACS query sweep at its edges: the page bound, an empty answer,
 * unreadable rows, and what it records and drops when it stops.
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';

/** Typed loosely on purpose: the mock stands in for one CUBE call. */
type PageAnswer = { ok: boolean; value?: { tableData: Record<string, unknown>[] } | null };
const pacsQueries_listMock = jest.fn<(options?: Record<string, unknown>) => Promise<PageAnswer>>();

jest.mock('../src/pacs/chrisPACS', () => ({
  pacsQueries_list: (options?: Record<string, unknown>): Promise<PageAnswer> =>
    pacsQueries_listMock(options),
}));

import {
  queryIndex_sweep,
  QUERY_LOG_PATH,
  QUERY_SWEEP_PAGE,
  QUERY_SWEEP_PAGE_MAX,
  type QuerySweepResult,
} from '../src/pacs/queryIndexSweep.js';
import { queryIndex_get } from '../src/cache/queryIndex.js';
import { listCache_get } from '../src/cache/listCache.js';
import type { Result } from '../src/utils/result.js';

/** A row of the `pacs/queries` collection, dated by day offset from a base. */
function row_make(id: number, day: number, query: string = JSON.stringify({ PatientID: String(id) })): Record<string, unknown> {
  return {
    id,
    creation_date: new Date(Date.UTC(2026, 0, 1 + day)).toISOString(),
    query,
    pacs_identifier: 'PACSDCM',
    owner_username: 'someone',
    result: 'eJzT0yMA',
  };
}

/** A full page whose rows come from one maker. */
function pageFull_make(page: number, row_build: (id: number, day: number) => Record<string, unknown>): Record<string, unknown>[] {
  return Array.from({ length: QUERY_SWEEP_PAGE }, (_unused: unknown, i: number): Record<string, unknown> => row_build(page * QUERY_SWEEP_PAGE + i + 1, 300 - page));
}

let invalidate: jest.SpiedFunction<(path?: string) => void>;
beforeEach(() => {
  queryIndex_get().reset();
  pacsQueries_listMock.mockReset();
  invalidate = jest.spyOn(listCache_get(), 'cache_invalidate');
});
afterEach(() => { invalidate.mockRestore(); });

describe('queryIndex_sweep at the page bound', () => {
  it('stops at the bound, says so, records the floor and drops the listing', async () => {
    let page: number = 0;
    pacsQueries_listMock.mockImplementation(async (): Promise<PageAnswer> => ({ ok: true, value: { tableData: pageFull_make(page++, (id: number, day: number) => row_make(id, day)) } }));
    const swept: Result<QuerySweepResult> = await queryIndex_sweep();
    expect(pacsQueries_listMock).toHaveBeenCalledTimes(QUERY_SWEEP_PAGE_MAX);
    expect(swept).toEqual({ ok: true, value: { indexed: QUERY_SWEEP_PAGE * QUERY_SWEEP_PAGE_MAX, total: QUERY_SWEEP_PAGE * QUERY_SWEEP_PAGE_MAX, pages: QUERY_SWEEP_PAGE_MAX, bounded: true, resumed: false } });
    expect(queryIndex_get().floor_get()).toBe(new Date(Date.UTC(2026, 0, 1 + 300 - (QUERY_SWEEP_PAGE_MAX - 1))).toISOString());
    expect(invalidate.mock.calls).toEqual([[QUERY_LOG_PATH]]);
  });

  it('stopped at the bound with nothing readable, records no floor and keeps the listing', async () => {
    let page: number = 0;
    pacsQueries_listMock.mockImplementation(async (): Promise<PageAnswer> => ({ ok: true, value: { tableData: pageFull_make(page++, (id: number, day: number) => row_make(id, day, 'not json')) } }));
    const swept: Result<QuerySweepResult> = await queryIndex_sweep();
    expect(swept).toEqual({ ok: true, value: { indexed: 0, total: 0, pages: QUERY_SWEEP_PAGE_MAX, bounded: true, resumed: false } });
    expect(queryIndex_get().floor_get()).toBeNull();
    expect(invalidate).not.toHaveBeenCalled();
  });
});

describe('queryIndex_sweep at a short page', () => {
  it('an answer with no data is an empty page: the walk ends with nothing filed', async () => {
    pacsQueries_listMock.mockResolvedValueOnce({ ok: true, value: null });
    const swept: Result<QuerySweepResult> = await queryIndex_sweep();
    expect(swept).toEqual({ ok: true, value: { indexed: 0, total: 0, pages: 1, bounded: false, resumed: false } });
    expect(queryIndex_get().floor_get()).toBeNull();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('skips unreadable rows, files the rest, and takes the oldest readable date as the floor', async () => {
    pacsQueries_listMock.mockResolvedValueOnce({ ok: true, value: { tableData: [
      row_make(1, 10),
      row_make(2, 1, 'not json'),
      row_make(3, 5),
      row_make(4, 7),
    ] } });
    const swept: Result<QuerySweepResult> = await queryIndex_sweep();
    expect(swept).toEqual({ ok: true, value: { indexed: 3, total: 3, pages: 1, bounded: false, resumed: false } });
    expect(queryIndex_get().floor_get()).toBe(row_make(3, 5).creation_date);
    expect(invalidate.mock.calls).toEqual([[QUERY_LOG_PATH]]);
  });

  it('a refusal on a later page files the earlier pages but reports the refusal', async () => {
    pacsQueries_listMock
      .mockResolvedValueOnce({ ok: true, value: { tableData: pageFull_make(0, (id: number, day: number) => row_make(id, day)) } })
      .mockResolvedValueOnce({ ok: false });
    const swept: Result<QuerySweepResult> = await queryIndex_sweep();
    expect(swept.ok).toBe(false);
    expect(queryIndex_get().size_get()).toBe(QUERY_SWEEP_PAGE);
    expect(queryIndex_get().floor_get()).toBeNull();
    expect(invalidate).not.toHaveBeenCalled();
  });
});
