/**
 * @file listPages_walkWindowed at its edges: defaults, a window of zero, a
 * first page that ends the walk, and the steps yielded around a failure.
 */

import { listPages_walkWindowed, type ListPage, type PageWalkStep } from '../src/chrisapi/contract';

/** A fetcher over fixed rows, recording each (offset, limit) asked. */
function fetch_make(rows: number[], totalCount: number | null, calls: Array<[number, number]>, extra: Partial<ListPage<number>> = {}) {
  return async (offset: number, limit: number): Promise<ListPage<number>> => {
    calls.push([offset, limit]);
    return { data: rows.slice(offset, offset + limit), totalCount, ...extra };
  };
}

/** Every step a walk yields, and what it threw at the end, if anything. */
async function steps_collect(walk: AsyncGenerator<PageWalkStep<number>, void, void>): Promise<{ steps: Array<[number, number, number | null]>; thrown: unknown }> {
  const steps: Array<[number, number, number | null]> = [];
  try {
    for await (const step of walk) steps.push([step.offset, step.items.length, step.total]);
  } catch (error: unknown) {
    return { steps, thrown: error };
  }
  return { steps, thrown: null };
}

describe('listPages_walkWindowed defaults', () => {
  test('with no options asks 100 rows a page', async () => {
    const rows: number[] = Array.from({ length: 250 }, (_, i) => i);
    const calls: Array<[number, number]> = [];
    const { steps } = await steps_collect(listPages_walkWindowed(fetch_make(rows, 250, calls)));
    expect(calls).toEqual([[0, 100], [100, 100], [200, 100]]);
    expect(steps.map((step) => step[1]).reduce((a, b) => a + b, 0)).toBe(250);
  });

  test('a window of zero is a window of one', async () => {
    const rows: number[] = Array.from({ length: 30 }, (_, i) => i);
    let flying: number = 0;
    let peak: number = 0;
    const fetch = async (offset: number, limit: number): Promise<ListPage<number>> => {
      flying += 1;
      peak = Math.max(peak, flying);
      await new Promise((resolve) => setImmediate(resolve));
      flying -= 1;
      return { data: rows.slice(offset, offset + limit), totalCount: 30 };
    };
    const { steps } = await steps_collect(listPages_walkWindowed(fetch, { pageSize: 10, inFlight: 0 }));
    expect(steps).toEqual([[0, 10, 30], [10, 10, 30], [20, 10, 30]]);
    expect(peak).toBe(1);
  });
});

describe('listPages_walkWindowed ends at the first page', () => {
  test('when it is empty', async () => {
    const calls: Array<[number, number]> = [];
    const { steps } = await steps_collect(listPages_walkWindowed(fetch_make([], 40, calls), { pageSize: 10 }));
    expect(steps).toEqual([[0, 0, 40]]);
    expect(calls).toEqual([[0, 10]]);
  });

  test('when the server says there is no more', async () => {
    const calls: Array<[number, number]> = [];
    const rows: number[] = Array.from({ length: 40 }, (_, i) => i);
    const { steps } = await steps_collect(listPages_walkWindowed(fetch_make(rows, 40, calls, { hasMore: false }), { pageSize: 10 }));
    expect(steps).toEqual([[0, 10, 40]]);
    expect(calls).toEqual([[0, 10]]);
  });

  test('when it already holds the total', async () => {
    const calls: Array<[number, number]> = [];
    const rows: number[] = Array.from({ length: 8 }, (_, i) => i);
    const { steps } = await steps_collect(listPages_walkWindowed(fetch_make(rows, 8, calls), { pageSize: 10 }));
    expect(steps).toEqual([[0, 8, 8]]);
    expect(calls).toEqual([[0, 10]]);
  });

  test('counts the rows served, not the rows kept, toward the total', async () => {
    const calls: Array<[number, number]> = [];
    const { steps } = await steps_collect(listPages_walkWindowed(fetch_make([], 10, calls, { fetchedCount: 10 }), { pageSize: 10 }));
    expect(steps).toEqual([[0, 0, 10]]);
    expect(calls).toEqual([[0, 10]]);
  });
});

describe('listPages_walkWindowed around a failure', () => {
  test('yields what landed before, then what the settling window held, then throws the first failure', async () => {
    const rows: number[] = Array.from({ length: 50 }, (_, i) => i);
    const calls: Array<[number, number]> = [];
    const fetch = async (offset: number, limit: number): Promise<ListPage<number>> => {
      calls.push([offset, limit]);
      if (offset === 20) throw new Error('CUBE 502');
      if (offset === 30) throw new Error('CUBE 503');
      return { data: rows.slice(offset, offset + limit), totalCount: 50 };
    };
    const { steps, thrown } = await steps_collect(listPages_walkWindowed(fetch, { pageSize: 10, inFlight: 4 }));
    expect(steps).toEqual([[0, 10, 50], [10, 10, 50], [40, 10, 50]]);
    expect((thrown as Error).message).toBe('CUBE 502');
    expect(calls.map((call) => call[0])).toEqual([0, 10, 20, 30, 40]);
  });
});
