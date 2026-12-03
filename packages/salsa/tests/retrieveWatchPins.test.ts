/**
 * Branch pins for the LONK watch and the confirm loop: frames that name no
 * series, no message, a series not watched, or nothing the watch reads; a
 * confirm loop called without events; and refires that end unconfirmed
 * round after round. The LONK WebSocket and cumin's PACS calls are stubbed;
 * timers are faked to drive the watch checker.
 */
import { EventEmitter } from 'events';

const wsInstances: MockWebSocket[] = [];
class MockWebSocket extends EventEmitter {
  public sent: Record<string, unknown>[] = [];
  constructor(public readonly url: string) {
    super();
    wsInstances.push(this);
  }
  public override once(event: string | symbol, listener: (...args: unknown[]) => void): this {
    if (event === 'open') { listener(); return this; }
    return super.once(event, listener);
  }
  public send(payload: string): void {
    this.sent.push(JSON.parse(payload) as Record<string, unknown>);
  }
  public close(): void {
    this.emit('close');
  }
}
jest.mock('ws', () => ({ __esModule: true, default: MockWebSocket }));

const mockQueriesCreate = jest.fn();
const mockRetrieveCreate = jest.fn();
const mockStorageResolve = jest.fn();
jest.mock('@fnndsc/cumin', () => {
  const actual = jest.requireActual('@fnndsc/cumin');
  return {
    ...actual,
    pacsQueries_create: (...args: unknown[]) => mockQueriesCreate(...args),
    pacsRetrieve_create: (...args: unknown[]) => mockRetrieveCreate(...args),
    seriesStorage_resolve: (...args: unknown[]) => mockStorageResolve(...args),
  };
});

import { retrieveTask_make, retrieve_fireAndWatch, retrieve_confirmLoop, type RetrieveTask } from '../src/retrieve/watch';

const ok = <T>(value: T) => ({ ok: true as const, value });

const fakeClient = {
  createDownloadToken: async () => ({
    data: { token: 'TOK' },
    url: 'https://cube.example/api/v1/downloadtokens/5/',
  }),
} as never;

const task = (uid: string = '1.2.3', expected: number = 2): RetrieveTask =>
  retrieveTask_make({ label: `series-${uid}`, seriesUID: uid, studyUID: '1.2', pacsName: 'AET', expectedFiles: expected });

const frame = (outer: Record<string, unknown>): Buffer => Buffer.from(JSON.stringify(outer));

const flush = async (): Promise<void> => {
  for (let i = 0; i < 50; i++) await Promise.resolve();
};

beforeEach(() => {
  jest.clearAllMocks();
  wsInstances.length = 0;
  mockQueriesCreate.mockResolvedValue(ok({ id: 100 }));
  mockRetrieveCreate.mockResolvedValue(ok({ id: 200 }));
  mockStorageResolve.mockResolvedValue(ok({ fileCount: 0, folderPath: null }));
});
afterEach(() => {
  jest.useRealTimers();
});

describe('frame_apply pins', () => {
  it('passes over a frame with no series, no message, or a series not watched: none of them is life on the watch', async () => {
    jest.useFakeTimers();
    const t = task();
    const statuses: string[] = [];
    const run = retrieve_fireAndWatch([t], 'PACSDCM', fakeClient, { task: (_t, status) => statuses.push(status) });
    await flush();
    await jest.advanceTimersByTimeAsync(50_000);
    const ws = wsInstances[0] as MockWebSocket;
    ws.emit('message', frame({ message: { ndicom: 1 } }));
    ws.emit('message', frame({ SeriesInstanceUID: '1.2.3' }));
    ws.emit('message', frame({ SeriesInstanceUID: '9.9.9', message: { ndicom: 1 } }));
    ws.emit('message', Buffer.from('not json'));
    await jest.advanceTimersByTimeAsync(20_000);
    await run;
    expect(statuses).toEqual(['running', 'unconfirmed']);
    expect(t.status).toBe('pulled');
    expect(t.lonkConfirmed).toBe(false);
    expect(t.actualFiles).toBe(0);
  });

  it('takes a frame of a watched series that says nothing it reads as life, and changes nothing else', async () => {
    jest.useFakeTimers();
    const t = task();
    const statuses: string[] = [];
    const run = retrieve_fireAndWatch([t], 'PACSDCM', fakeClient, { task: (_t, status) => statuses.push(status) });
    await flush();
    await jest.advanceTimersByTimeAsync(50_000);
    const ws = wsInstances[0] as MockWebSocket;
    ws.emit('message', frame({ SeriesInstanceUID: '1.2.3', message: { info: 'queued', ndicom: 'x', done: 'yes', error: 3 } }));
    await jest.advanceTimersByTimeAsync(20_000);
    expect(t.status).toBe('pending');
    expect(statuses).toEqual(['running']);
    ws.emit('message', frame({ SeriesInstanceUID: '1.2.3', message: { ndicom: 0 } }));
    expect(t.status).toBe('pulling');
    expect(t.firstFileTime).toBe(0);
    ws.emit('message', frame({ SeriesInstanceUID: '1.2.3', message: { ndicom: 3 } }));
    ws.emit('message', frame({ SeriesInstanceUID: '1.2.3', message: { done: true } }));
    await jest.advanceTimersByTimeAsync(2_000);
    await run;
    expect(t.status).toBe('pulled');
    expect(t.actualFiles).toBe(3);
    expect(statuses).toEqual(['running', 'running', 'running', 'done']);
  });
});

describe('retrieve_confirmLoop pins', () => {
  it('runs without events', async () => {
    const t = task();
    t.status = 'unconfirmed';
    expect(await retrieve_confirmLoop([t], 0, 'PACSDCM', fakeClient)).toBe(0);
    expect(t.status).toBe('unconfirmed');
    expect(t.endCause).toBe('watchLost');
  });

  it('refires a series that ends unconfirmed each round, then calls it an error after every try', async () => {
    jest.useFakeTimers();
    const t = task();
    t.status = 'unconfirmed';
    const rounds: number[] = [];
    const seen: string[] = [];
    const run = retrieve_confirmLoop([t], 2, 'PACSDCM', fakeClient, {
      retryRound: (attempt: number) => { rounds.push(attempt); },
      stillWaiting: async () => false,
      task: (_t, status, phase) => { seen.push(`${status} ${phase}`); },
    });
    await flush();
    await jest.advanceTimersByTimeAsync(200_000);
    expect(await run).toBe(0);
    expect(rounds).toEqual([1, 2]);
    expect(t.status).toBe('error');
    expect(t.reason).toBe('nothing reached CUBE after 2 more tries');
    expect(seen.filter((word: string): boolean => word === 'unconfirmed retrying')).toHaveLength(2);
    expect(seen.at(-1)).toBe('error retrying');
    expect(mockStorageResolve).toHaveBeenCalledTimes(5);
  });
});
