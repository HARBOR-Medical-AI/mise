/**
 * @file The daemon's plain HTTP side: the file route, the session's facts, and the web surface it serves.
 *
 * One loopback port carries both the wire (WebSocket upgrades) and plain requests. The plain requests are routed
 * here: `/vfs` serves one ChRIS file's bytes, streamed, and takes an upload; `/instance` proves which daemon
 * answers; `/backend` and `/joblets` say what the session runs over and what runs in it; anything else is the web
 * root's, or not found. Every route but `/instance` and the web root is gated by the attach token, compared in
 * constant time, and a wrong one is not found. The downloads being served (for their progress and stop) and the
 * bytes held for uploads in flight are this module's.
 *
 * Key components:
 * - DaemonHttp: the routes, the download ledger and the upload hold.
 * - VFS_POST_LIMIT: the largest file `POST /vfs` takes.
 *
 * Typical usage:
 * ```ts
 * const http: DaemonHttp = new DaemonHttp(engine, token, { webRoot, backend, uploadHeld }, log);
 * createServer((request, response): void => { http.request_route(request, response); });
 * ```
 *
 * Dependencies: the engine's file seams (engine.ts), downloads.ts, uploadHold.ts, vfsHeaders.ts, vfsBreak.ts,
 * static.ts, instance.ts, token.ts.
 *
 * @module
 */

import type { IncomingMessage, ServerResponse } from 'node:http';

import { DownloadLedger, downloadId_valid, type DownloadReport, type OpenedFile } from './downloads.js';
import type { HostedEngine } from './engine.js';
import { instanceRequest_serve, type InstanceFacts } from './instance.js';
import { staticRequest_handle } from './static.js';
import { token_matches } from './token.js';
import { UploadHold, upload_take, type UploadRefusal, type UploadTaken } from './uploadHold.js';
import { byteStream_normalise, errorFacts_read, vfsBreak_format } from './vfsBreak.js';
import { vfsHeaders_build } from './vfsHeaders.js';

/**
 * The largest file `POST /vfs` will take, in bytes.
 *
 * A cap rather than a stream to the store: the route exists so an operator
 * can put a document, a manifest or an image into the folder they are
 * looking at, and a surface able to post unbounded bytes to a loopback port
 * is a surface able to fill the machine.
 */
export const VFS_POST_LIMIT: number = 256 * 1024 * 1024;

/**
 * What the HTTP side serves beyond the engine and the token.
 *
 * @example
 * ```ts
 * const options: DaemonHttpOptions = { webRoot: '/opt/argus/dist', backend: 'chris', uploadHeld: 512 * 1024 * 1024 };
 * ```
 */
export interface DaemonHttpOptions {
  /** The built web surface, served for any other path; undefined, other paths are not found. */
  webRoot: string | undefined;
  /** The session's backend id, for `/backend`. */
  backend: string | undefined;
  /** The most bytes of uploads held at once. */
  uploadHeld: number;
}

/**
 * The daemon's plain HTTP routes.
 *
 * @example
 * ```ts
 * const http: DaemonHttp = new DaemonHttp(engine, token, { webRoot, backend: undefined, uploadHeld }, console.error);
 * http.instance_set({ probeKey, identity, pid: process.pid, booted });
 * ```
 */
export class DaemonHttp {
  /** The downloads this daemon is serving, for their progress (downloads.ts). */
  private readonly downloads: DownloadLedger = new DownloadLedger();
  /** The bytes this daemon holds for uploads in flight, under its ceiling (uploadHold.ts). */
  private readonly uploads: UploadHold;
  /** The facts this daemon proves itself by at `/instance`; null until its record is written. */
  private instance: InstanceFacts | null = null;
  /** The built web surface, when one is served. */
  private readonly webRoot: string | undefined;
  /** The session's backend id. */
  private readonly backend: string | undefined;

  /**
   * @param engine - The engine whose files the routes read and write.
   * @param token - The attach token every gated route asks for.
   * @param options - The web root, the backend id and the upload ceiling.
   * @param log - Writes a line of the daemon's own log.
   */
  constructor(
    private readonly engine: HostedEngine,
    private readonly token: string,
    options: DaemonHttpOptions,
    private readonly log: (line: string) => void,
  ) {
    this.webRoot = options.webRoot;
    this.backend = options.backend;
    this.uploads = new UploadHold(options.uploadHeld);
  }

  /**
   * Sets the facts this daemon proves itself by at `/instance`, the ones its berth record holds.
   *
   * @param facts - The launch's probe key, identity, pid and boot time.
   *
   * @example
   * ```ts
   * http.instance_set({ probeKey, identity, pid: process.pid, booted });
   * ```
   */
  public instance_set(facts: InstanceFacts): void {
    this.instance = facts;
  }

  /**
   * Answers one plain request by its path.
   *
   * @param request - The incoming HTTP request.
   * @param response - The response to write.
   *
   * @example
   * ```ts
   * createServer((request, response): void => { http.request_route(request, response); });
   * ```
   */
  public request_route(request: IncomingMessage, response: ServerResponse): void {
    const requestPath: string = (request.url ?? '/').split('?')[0] ?? '/';
    if (requestPath === '/vfs') {
      // A file route that throws is answered and said, never left to end the session.
      this.vfs_serve(request, response).catch((error: unknown): void => {
        this.log(`[!] vfs: ${request.url?.split('?')[0] ?? '/vfs'}: ${errorFacts_read(error).message}`);
        if (!response.headersSent) {
          response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
          response.end(`the session could not serve that file: ${errorFacts_read(error).message}`);
        } else {
          response.destroy();
        }
      });
      return;
    }
    if (requestPath === '/instance') {
      instanceRequest_serve(request, response, this.instance);
      return;
    }
    if (requestPath === '/backend') {
      this.backend_serve(request, response);
      return;
    }
    if (requestPath === '/joblets') {
      this.joblets_serve(request, response);
      return;
    }
    if (this.webRoot !== undefined) {
      staticRequest_handle(this.webRoot, request, response);
      return;
    }
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('not found');
  }

  /**
   * Says which backend the session runs over, before a surface builds:
   * `{"backend": "chris"}`. A surface chooses its composition from it, and
   * the attach answer says the same once it attaches. The attach token gates
   * it as it gates `/vfs` (a wrong one is not found).
   *
   * @param request - The incoming HTTP request.
   * @param response - The response to write.
   */
  private backend_serve(request: IncomingMessage, response: ServerResponse): void {
    const query: URLSearchParams = new URL(request.url ?? '/', 'http://localhost').searchParams;
    if (!token_matches(this.token, query.get('token') ?? '')) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('not found');
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    response.end(JSON.stringify({ backend: this.backend ?? null }));
  }

  /**
   * Says which joblets run now (`line &`): `{"joblets": [{number, line,
   * waiting}]}`. A host about to restart the session (porter, for a new
   * release) asks first, since a restart ends them (#1273). Gated by the
   * attach token, as `/backend` is.
   *
   * @param request - The incoming HTTP request.
   * @param response - The response to write.
   */
  private joblets_serve(request: IncomingMessage, response: ServerResponse): void {
    const query: URLSearchParams = new URL(request.url ?? '/', 'http://localhost').searchParams;
    if (!token_matches(this.token, query.get('token') ?? '')) {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('not found');
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    response.end(JSON.stringify({ joblets: this.engine.joblets_running?.() ?? [] }));
  }

  /**
   * Writes a plain-text `/vfs` refusal response.
   *
   * @param response - HTTP response to write.
   * @param status - HTTP status code.
   * @param message - Plain-text refusal body.
   */
  private vfs_refuse(response: ServerResponse, status: number, message: string): void {
    response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
    response.end(message);
  }

  /**
   * Answers a `/vfs?progress=...` or `/vfs?cancel=...` download status/stop request.
   *
   * @param asked - Requested download id.
   * @param stopping - True when the request cancels the download.
   * @param response - HTTP response to write.
   */
  private vfsDownloadQuery_answer(asked: string, stopping: boolean, response: ServerResponse): void {
    const id: string | null = downloadId_valid(asked) ? asked : null;
    if (id !== null && stopping) this.downloads.cancel(id);
    const report: DownloadReport | null = id === null ? null : this.downloads.report(id);
    response.writeHead(report === null ? 404 : 200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    response.end(JSON.stringify(report ?? { reason: 'no such download' }));
  }

  /**
   * Reads a file whole through `read` and writes the HTTP response or refusal.
   *
   * @param read - Engine file reader.
   * @param filePath - Path of the file to read.
   * @param request - Incoming HTTP request.
   * @param query - Parsed URL query parameters.
   * @param response - HTTP response to write.
   */
  private async vfsBuffered_serve(
    read: (path: string) => Promise<Buffer>,
    filePath: string,
    request: IncomingMessage,
    query: URLSearchParams,
    response: ServerResponse,
  ): Promise<void> {
    try {
      const bytes: Buffer = await read(filePath);
      response.writeHead(200, vfsHeaders_build(filePath, query.get('download') === '1', bytes.length));
      response.end(request.method === 'HEAD' ? undefined : bytes);
    } catch (error: unknown) {
      // The kernel says why it refused (status and a line); the route
      // passes both on. It used to answer 404 for everything, and a
      // surface could only say REFUSED.
      if (error === null || error === undefined) throw new TypeError('Cannot read properties of null or undefined');
      if (typeof error === 'object') {
        const status: unknown = Reflect.get(error, 'status');
        const reason: unknown = typeof status === 'number' ? Reflect.get(error, 'reason') : undefined;
        if (typeof status === 'number' && typeof reason === 'string') {
          this.vfs_refuse(response, status, reason);
          return;
        }
      }
      this.vfs_refuse(response, 404, 'not found');
    }
  }

  /**
   * Serves a validated `GET`/`HEAD` file request via streaming or buffered read.
   *
   * @param request - Incoming HTTP request.
   * @param query - Parsed URL query parameters.
   * @param response - HTTP response to write.
   * @param refuse - Refusal writer.
   */
  private async vfsFile_serve(
    request: IncomingMessage,
    query: URLSearchParams,
    response: ServerResponse,
    refuse: (status: number, message: string) => void,
  ): Promise<void> {
    const filePath: string | null = query.get('path');
    const read = this.engine.file_read?.bind(this.engine);
    if (filePath === null || filePath.length === 0 || read === undefined) {
      refuse(404, 'not found');
      return;
    }
    const open = this.engine.file_stream?.bind(this.engine);
    // A download's probe asks by HEAD: the file's headers, its bytes held.
    if (open !== undefined && (request.method === 'GET' || (request.method === 'HEAD' && query.get('probe') === '1'))) {
      await this.vfs_stream(open, filePath, query, response, refuse);
      return;
    }
    await this.vfsBuffered_serve(read, filePath, request, query, response);
  }

  /**
   * Serves one ChRIS file's bytes over HTTP: `GET /vfs?path=...&token=...`.
   *
   * The route exists so browser surfaces can render file content natively
   * (an image in a panel) instead of through the terminal stream. It is
   * gated by the same attach token as the wire (compared in constant time)
   * and requires the hosted engine to provide `file_read`; refusals and
   * failures answer 404 so the response does not confirm what exists.
   *
   * With `download=1` the same bytes come down as an attachment named for
   * the file, which is how a browser is told to save rather than show: a
   * surface's DOWNLOAD is this URL behind an anchor, so a file reaches the
   * operator's disk the way every other download does.
   *
   * @param request - The incoming HTTP request.
   * @param response - The response to write.
   */
  private async vfs_serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const refuse = (status: number, message: string): void => {
      this.vfs_refuse(response, status, message);
    };
    const query: URLSearchParams = new URL(request.url ?? '/', 'http://localhost').searchParams;
    if (!token_matches(this.token, query.get('token') ?? '')) { refuse(404, 'not found'); return; }
    // A download's stop changes something, and so is a POST: a GET changes nothing here, which is what
    // lets a door in front ask only a request that is not a GET where it came from.
    const stopping: boolean = query.has('cancel');
    // One ask names one download for one purpose: a stop and a progress ask together, or either twice, would
    // leave it to the order of reading which download is meant.
    if (query.getAll('cancel').length + query.getAll('progress').length > 1) {
      refuse(400, 'one of progress or cancel, once');
      return;
    }
    if (request.method === 'POST' && !stopping) { await this.vfs_receive(request, response, query, refuse); return; }
    if (stopping && request.method !== 'POST') {
      response.setHeader('allow', 'POST');
      refuse(405, 'a download is stopped by POST');
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'POST') {
      refuse(405, 'method not allowed');
      return;
    }
    // A download's progress, and its stop: the surface asks by its own id.
    const asked: string | null = query.get('progress') ?? query.get('cancel');
    if (asked !== null) { this.vfsDownloadQuery_answer(asked, stopping, response); return; }
    await this.vfsFile_serve(request, query, response, refuse);
  }

  /**
   * Serves one file's bytes as they arrive: the length in the header when
   * the store gave one (so a browser draws its own progress), the body
   * piped, nothing held whole. A 3.7 GB DICOM used to be read into one
   * buffer behind a 30 s deadline and answered 404. A failure to open the
   * file answers with the kernel's status and reason. The status waits for
   * CUBE's first byte, so a file whose bytes never start is a 502 that says
   * why. A break after bytes have gone cuts the socket, which the porter and
   * the browser see as a body that stopped rather than a short file. Either
   * break is one line in the daemon's log (vfsBreak.ts): the path, the bytes
   * sent of the size CUBE stated, the time taken and the cause.
   *
   * A download with an id (`dl`) is counted for its progress; its probe
   * (HEAD, `probe=1`) opens the file and answers the headers alone, holding the
   * stream for the save that follows (downloads.ts).
   *
   * @param open - The engine's stream seam.
   * @param filePath - The file asked for.
   * @param query - The request's query (`download=1` names an attachment).
   * @param response - The response to write.
   * @param refuse - Answers a refusal before any byte is sent.
   */
  private async vfs_stream(
    open: (filePath: string) => Promise<OpenedFile>,
    filePath: string,
    query: URLSearchParams,
    response: ServerResponse,
    refuse: (status: number, message: string) => void,
  ): Promise<void> {
    const startedAt: number = Date.now();
    const dl: string | null = downloadId_valid(query.get('dl')) ? query.get('dl') : null;
    const probe: boolean = dl !== null && query.get('probe') === '1';
    // The browser's save takes the file its probe opened, when one is held.
    // A cancelled download stays cancelled: its save is refused, not begun again.
    if (dl !== null && this.downloads.cancelled(dl)) {
      refuse(410, 'cancelled');
      return;
    }
    let opened: OpenedFile | null = dl !== null && !probe ? this.downloads.claim(dl) : null;
    if (opened === null) {
      if (dl !== null) this.downloads.begin(dl, filePath);
      try {
        opened = await open(filePath);
      } catch (error: unknown) {
        this.openFailure_answer(error, dl, refuse);
        return;
      }
    }
    const headers: Record<string, string | number> = vfsHeaders_build(filePath, query.get('download') === '1', opened.size);
    if (probe && dl !== null) {
      this.vfsProbe_answer(dl, opened, headers, response, refuse);
      return;
    }
    await this.vfsBody_pipe(opened, headers, filePath, dl, startedAt, response, refuse);
  }

  /**
   * Answers a download's probe with the file's headers alone, its stream parked for the save that follows.
   *
   * @param dl - The download's id.
   * @param opened - The opened file.
   * @param headers - The file's headers.
   * @param response - The response to write.
   * @param refuse - Answers a refusal before any byte is sent.
   */
  private vfsProbe_answer(
    dl: string,
    opened: OpenedFile,
    headers: Record<string, string | number>,
    response: ServerResponse,
    refuse: (status: number, message: string) => void,
  ): void {
    // The probe's answer is the file's headers; the bytes wait for the save.
    if (!this.downloads.park(dl, opened)) {
      refuse(410, 'cancelled');
      return;
    }
    response.writeHead(200, headers);
    response.end();
  }

  /**
   * Answers a file the store would not open: with the kernel's status and reason when it gave them, else not found;
   * a download with an id is marked failed.
   *
   * @param error - Why it would not open.
   * @param dl - The download's id, or null.
   * @param refuse - Answers a refusal before any byte is sent.
   */
  private openFailure_answer(error: unknown, dl: string | null, refuse: (status: number, message: string) => void): void {
    const named: { status?: unknown; reason?: unknown } = error as { status?: unknown; reason?: unknown };
    const known: boolean = typeof named.status === 'number' && typeof named.reason === 'string';
    if (dl !== null) this.downloads.fail(dl, known ? String(named.reason) : 'not found');
    if (known) refuse(named.status as number, named.reason as string);
    else refuse(404, 'not found');
  }

  /**
   * Pipes an opened file's bytes to the response: the status waits for the first byte, and a break is logged and
   * cuts the socket.
   *
   * @param opened - The opened file.
   * @param headers - The file's headers, sent with its first byte.
   * @param filePath - The file asked for.
   * @param dl - The download's id, or null.
   * @param startedAt - When the request was taken, from `Date.now()`.
   * @param response - The response to write.
   * @param refuse - Answers a refusal before any byte is sent.
   */
  private async vfsBody_pipe(
    opened: OpenedFile,
    headers: Record<string, string | number>,
    filePath: string,
    dl: string | null,
    startedAt: number,
    response: ServerResponse,
    refuse: (status: number, message: string) => void,
  ): Promise<void> {
    let stream: AsyncIterable<unknown> & NodeJS.ReadableStream;
    try {
      stream = await byteStream_normalise(opened.stream);
    } catch (error: unknown) {
      const { message } = errorFacts_read(error);
      this.log(`[!] vfs: ${filePath}: ${message}`);
      if (dl !== null) this.downloads.fail(dl, message);
      refuse(500, message);
      return;
    }
    const statedBytes: number | undefined = opened.size;
    let browserLeft: boolean = false;
    // The browser left (a cancelled download): stop pulling from CUBE.
    response.on('close', (): void => {
      if (response.writableFinished) return;
      browserLeft = true;
      (stream as NodeJS.ReadableStream & { destroy?: () => void }).destroy?.();
    });
    const chunks: AsyncIterator<unknown> = stream[Symbol.asyncIterator]();
    let sentBytes: number = 0;
    const break_log = (error: unknown): void => {
      if (browserLeft) return;
      this.log(vfsBreak_format({ path: filePath, sentBytes, statedBytes, elapsedMs: Date.now() - startedAt, ...errorFacts_read(error) }));
    };
    // The status waits for CUBE's first byte: a file that never starts is
    // still a refusal with its reason, not a 200 cut off before its body.
    let first: IteratorResult<unknown>;
    try {
      first = await chunks.next();
    } catch (error: unknown) {
      break_log(error);
      const { message } = errorFacts_read(error);
      if (dl !== null) this.downloads.fail(dl, `the file did not arrive from CUBE: ${message}`);
      if (!browserLeft) refuse(502, `the file did not arrive from CUBE: ${message}`);
      return;
    }
    response.writeHead(200, headers);
    const rest = async function* (): AsyncGenerator<Buffer> {
      let step: IteratorResult<unknown> = first;
      while (step.done !== true) {
        const chunk: Buffer = Buffer.isBuffer(step.value) ? step.value : Buffer.from(step.value as Uint8Array);
        sentBytes += chunk.length;
        yield chunk;
        step = await chunks.next();
      }
    };
    try {
      const { pipeline } = await import('node:stream/promises');
      if (dl !== null) await pipeline(rest, this.downloads.counter(dl, response), response);
      else await pipeline(rest, response);
    } catch (error: unknown) {
      break_log(error);
      // The status is sent and cannot change: the socket is cut, so the
      // porter and the browser see a body that stopped, never a whole short file.
      if (dl !== null) this.downloads.fail(dl, `the file stopped arriving from CUBE: ${errorFacts_read(error).message}`);
      response.destroy();
    }
  }

  /**
   * Takes one file's bytes from a surface: `POST /vfs?path=...&token=...`.
   *
   * A browser cannot reach the machine the daemon runs on, so `upload` is
   * not a verb it can speak: the bytes travel here and the ENGINE puts them
   * in the store, which keeps the write on the kernel's own path rather
   * than letting a surface talk to CUBE.
   *
   * Gated by the same attach token as the read, and capped: a surface that
   * can post unbounded bytes to a loopback port is a surface that can fill
   * the machine.
   *
   * One request is capped, and so is what all requests in flight hold
   * together (`uploadHold.ts`): the body's bytes are reserved before they
   * are read and stay reserved until the store has them or has refused.
   *
   * @param request - The incoming request, whose body is the file.
   * @param response - The response to write.
   * @param query - The parsed query string (path and token).
   * @param refuse - How this route says no.
   */
  private async vfs_receive(
    request: IncomingMessage,
    response: ServerResponse,
    query: URLSearchParams,
    refuse: (status: number, message: string) => void,
  ): Promise<void> {
    const filePath: string | null = query.get('path');
    const write = this.engine.file_write?.bind(this.engine);
    if (filePath === null || filePath.length === 0 || write === undefined) {
      refuse(404, 'not found');
      return;
    }
    const taken: UploadTaken | { refusal: UploadRefusal } = await upload_take(request, this.uploads, VFS_POST_LIMIT);
    if ('refusal' in taken) {
      // The body may not have been read to its end: the answer is sent, the
      // connection is closed with it, and nothing more is taken from it.
      response.setHeader('connection', 'close');
      if (taken.refusal.retryAfter !== undefined) response.setHeader('retry-after', String(taken.refusal.retryAfter));
      response.once('finish', (): void => { request.destroy(); });
      refuse(taken.refusal.status, taken.refusal.message);
      return;
    }
    const received: number = taken.bytes.length;
    try {
      await write(filePath, taken.bytes);
    } catch (error: unknown) {
      refuse(502, error instanceof Error ? error.message : 'the store refused the write');
      return;
    } finally {
      // Held through the write, and given back however it ended.
      taken.release();
    }
    response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify({ path: filePath, bytes: received }));
  }
}
