/**
 * @file The one guarded request's limits (#1562): CUBE's answer must begin
 * within a bounded wait, which is cleared once it does; a body that flows,
 * however slowly, is never cut off by a deadline over the whole transfer;
 * a body that falls silent abandons its request; a reader that stops
 * abandons it too; and a refused answer's body is released, not left open.
 * No network: fetch is a stand-in that honours the request's signal.
 */

import { Readable } from 'node:stream';
import { cube_send, cube_sendOk, cubeBody_bytes, cubeBody_readable, cubeBody_text, type CubeAnswer } from '../src/chrisapi/cubeRequest';

const ROOT: URL = new URL('https://cube/api/v1/');
const fetchReal: typeof fetch = global.fetch;

/** What a stand-in body was told. */
interface BodyWatch {
  cancelled: boolean;
  signal: AbortSignal | null;
}

/**
 * A fetch whose answer begins after `beginMs` and whose body sends `chunks`
 * pieces `everyMs` apart, then falls silent unless `ends`; aborting the
 * request errors the body, as fetch does.
 *
 * @param plan - When the answer begins, the body's pace, and its status.
 * @param watch - Filled with what the body was told.
 * @returns The stand-in.
 */
function fetch_paced(plan: { beginMs: number; everyMs: number; chunks: number; ends: boolean; status?: number }, watch: BodyWatch): typeof fetch {
  return (async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const signal: AbortSignal | null = init?.signal ?? null;
    watch.signal = signal;
    await new Promise<void>((resolve: () => void, reject: (reason: unknown) => void): void => {
      const timer: ReturnType<typeof setTimeout> = setTimeout(resolve, plan.beginMs);
      signal?.addEventListener('abort', (): void => { clearTimeout(timer); reject(signal.reason); });
    });
    let sent: number = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const body: ReadableStream<Uint8Array> = new ReadableStream<Uint8Array>({
      start: (controller: ReadableStreamDefaultController<Uint8Array>): void => {
        signal?.addEventListener('abort', (): void => {
          if (timer !== null) clearTimeout(timer);
          controller.error(signal.reason);
        });
      },
      pull: (controller: ReadableStreamDefaultController<Uint8Array>): Promise<void> => new Promise<void>((resolve: () => void): void => {
        if (sent >= plan.chunks && !plan.ends) return; // silent from here
        timer = setTimeout((): void => {
          if (sent >= plan.chunks) controller.close();
          else { sent++; controller.enqueue(new Uint8Array([65])); }
          resolve();
        }, plan.everyMs);
      }),
      cancel: (): void => {
        // A piece still due is never handed to a body already cancelled.
        if (timer !== null) clearTimeout(timer);
        watch.cancelled = true;
      },
    });
    return new Response(body, { status: plan.status ?? 200, headers: plan.status === 302 ? { Location: 'https://elsewhere/' } : {} });
  }) as typeof fetch;
}

let watch: BodyWatch;
beforeEach(() => {
  watch = { cancelled: false, signal: null };
});
afterEach(() => {
  global.fetch = fetchReal;
});

describe('the wait for CUBE\'s answer', () => {
  it('ends a request whose answer does not begin in time', async () => {
    global.fetch = fetch_paced({ beginMs: 1000, everyMs: 1, chunks: 1, ends: true }, watch);
    await expect(cube_send({ root: ROOT, address: 'x/', token: 'T', what: 'the probe', headerWaitMs: 30 })).rejects.toThrow('did not begin to answer the probe');
  });

  it('is cleared once the answer begins: a body slower in whole than the wait still arrives', async () => {
    global.fetch = fetch_paced({ beginMs: 5, everyMs: 20, chunks: 6, ends: true }, watch);
    const answer: CubeAnswer = await cube_send({ root: ROOT, address: 'x/', token: 'T', what: 'the file', headerWaitMs: 40 });
    expect((await cubeBody_bytes(answer, 'the file', 60)).byteLength).toBe(6);
    expect(watch.signal?.aborted).toBe(false);
  });
});

describe('a body that falls silent', () => {
  it('abandons its request, the connection with it', async () => {
    global.fetch = fetch_paced({ beginMs: 1, everyMs: 5, chunks: 2, ends: false }, watch);
    const answer: CubeAnswer = await cube_send({ root: ROOT, address: 'x/', token: 'T', what: 'the file', headerWaitMs: 0 });
    await expect(cubeBody_bytes(answer, 'the file', 40)).rejects.toThrow('CUBE sent nothing of the file');
    expect(watch.signal?.aborted).toBe(true);
  });
});

describe('a reader that stops', () => {
  it('abandons the request when the stream is destroyed', async () => {
    global.fetch = fetch_paced({ beginMs: 1, everyMs: 5, chunks: 100, ends: false }, watch);
    const answer: CubeAnswer = await cube_send({ root: ROOT, address: 'x/', token: 'T', what: 'the file', headerWaitMs: 0 });
    const stream: Readable = cubeBody_readable(answer);
    await new Promise<void>((resolve: () => void): void => { stream.once('data', (): void => resolve()); });
    stream.destroy();
    await new Promise<void>((resolve: () => void): void => { setTimeout(resolve, 20); });
    expect(watch.signal?.aborted).toBe(true);
  });

  it('abandons the request and cancels the body when destroyed while a read waits on a body gone silent', async () => {
    global.fetch = fetch_paced({ beginMs: 1, everyMs: 1, chunks: 1, ends: false }, watch);
    const answer: CubeAnswer = await cube_send({ root: ROOT, address: 'x/', token: 'T', what: 'the file', headerWaitMs: 0 });
    const stream: Readable = cubeBody_readable(answer);
    await new Promise<void>((resolve: () => void): void => { stream.once('data', (): void => resolve()); });
    // The next read is pending now, and nothing more will come.
    await new Promise<void>((resolve: () => void): void => { setTimeout(resolve, 10); });
    stream.destroy();
    await new Promise<void>((resolve: () => void): void => { setTimeout(resolve, 20); });
    expect(watch.signal?.aborted).toBe(true);
    expect(watch.cancelled).toBe(true);
  });

  it('leaves the request alone when the body was read to its end', async () => {
    global.fetch = fetch_paced({ beginMs: 1, everyMs: 1, chunks: 3, ends: true }, watch);
    const answer: CubeAnswer = await cube_send({ root: ROOT, address: 'x/', token: 'T', what: 'the file', headerWaitMs: 0 });
    const chunks: Buffer[] = [];
    for await (const chunk of cubeBody_readable(answer)) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe('AAA');
    expect(watch.signal?.aborted).toBe(false);
  });
});

describe('a body read as text', () => {
  it('is decoded whole, under the same watch for silence', async () => {
    global.fetch = fetch_paced({ beginMs: 1, everyMs: 1, chunks: 2, ends: true }, watch);
    const answer: CubeAnswer = await cube_send({ root: ROOT, address: 'x/', token: 'T', what: 'the login', headerWaitMs: 0 });
    expect(await cubeBody_text(answer, 'the login')).toBe('AA');
  });
});

describe('a refused answer', () => {
  it('has its body released when it is a redirect', async () => {
    global.fetch = fetch_paced({ beginMs: 1, everyMs: 1000, chunks: 1, ends: false, status: 302 }, watch);
    await expect(cube_send({ root: ROOT, address: 'x/', token: 'T', what: 'the file' })).rejects.toThrow('redirect (HTTP 302)');
    expect(watch.cancelled).toBe(true);
  });

  it('has its body released when CUBE refuses', async () => {
    global.fetch = fetch_paced({ beginMs: 1, everyMs: 1000, chunks: 1, ends: false, status: 403 }, watch);
    await expect(cube_sendOk({ root: ROOT, address: 'x/', token: 'T', what: 'the file' })).rejects.toMatchObject({ status: 403 });
    expect(watch.cancelled).toBe(true);
  });
});
