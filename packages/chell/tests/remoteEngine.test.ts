import { readFileSync } from 'node:fs';
import { EventEmitter } from 'events';
import chalk from 'chalk';
import { jest } from '@jest/globals';
import type { CommandEnvelope } from '@fnndsc/menu';
import type { OutputSink } from '@fnndsc/brasa';
import type { ProgressEvent } from '@fnndsc/brasa';

type Scenario = (ws: FakeWebSocket, sent: Record<string, unknown>) => void;

let scenario: Scenario | undefined;
let attachResponse: Record<string, unknown> = {
  type: 'attached',
  session: 'test-session',
  protocolVersion: 1,
};

class FakeWebSocket extends EventEmitter {
  public static instances: FakeWebSocket[] = [];
  public sent: Record<string, unknown>[] = [];

  constructor(public readonly url: string) {
    super();
    FakeWebSocket.instances.push(this);
    process.nextTick(() => this.emit('open'));
  }

  public send(payload: string): void {
    const sent = JSON.parse(payload) as Record<string, unknown>;
    this.sent.push(sent);
    if (sent.type === 'attach') {
      process.nextTick(() => {
        this.emit('message', Buffer.from(JSON.stringify(attachResponse)));
      });
      return;
    }
    if (sent.type !== 'execute' && sent.type !== 'complete' && sent.type !== 'cancel') {
      return;
    }
    scenario?.(this, sent);
  }

  public close(): void {
    this.emit('close');
  }
}

jest.unstable_mockModule('ws', () => ({ WebSocket: FakeWebSocket }));
jest.unstable_mockModule('@fnndsc/calypso', () => ({
  CONTRACT_VERSION: 1,
  serverMessage_parse: (value: unknown) => {
    // Mirror the real parser's one behavior under test: a message whose
    // type the union does not know fails validation.
    const record = value as { type?: unknown; __malformed?: unknown } | null;
    if (record?.__malformed === true || record?.type === 'from-the-future') {
      return { ok: false, error: 'type: Invalid discriminator value' };
    }
    return { ok: true, value };
  },
  // Minimal real-shaped broker: the engine under test depends on genuine
  // correlation behavior (open/settle/fail), not just the class existing.
  RequestBroker: class {
    private pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
    constructor(private prefix: string, private reason: string) {}
    openWithId(id: string, _origin: unknown, send: (id: string) => void): Promise<unknown> {
      return new Promise((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        send(id);
      });
    }
    settle(_socket: unknown, id: string, reply: unknown): void {
      const p = this.pending.get(id);
      if (p) { this.pending.delete(id); p.resolve(reply); }
    }
    fail(_socket: unknown, id: string, reason: string): void {
      const p = this.pending.get(id);
      if (p) { this.pending.delete(id); p.reject(new Error(reason)); }
    }
  },
}));

// Isolate this surface unit from the engine barrel: provide just the sink
// boundary remoteEngine and this test share (installed sink, delivery).
let activeSink: OutputSink;
let installedSurface: unknown = null;
// What a line asks to have delivered. The engine's reader cannot be loaded
// here (it brings the engine with it), so the intents come from the table
// brasa's own test holds that reader to (delivery-intent.test.ts): a line
// not in the table fails the test that used it. The match is brasa's own.
const DELIVERY_LINES: ReadonlyArray<{ line: string; intents: Array<{ verb: string; destination: string | null }> }> =
  (JSON.parse(readFileSync(new URL('../../brasa/tests/fixtures/deliveryLines.json', import.meta.url), 'utf8')) as { lines: Array<{ line: string; intents: Array<{ verb: string; destination: string | null }> }> }).lines;
const { deliveryIntent_matches, deliverySource_matches, sourceIntents_settle } = await import('../../brasa/dist/builtins/fs/deliveryMatch.js');
const { wireName_place } = await import('../../fond/dist/hostPlace.js');
// The words this chell's own catalogue knows as the engine's (core and ChRIS), for these tests.
const LOCAL_WORDS: ReadonlySet<string> = new Set(['cat', 'wc', 'grep', 'sort', 'ls', 'pwd', 'echo', 'command', 'edit', 'download', 'pipeline']);
// What a line asks to have run here: the same, from the table brasa's host-grants test holds its reader to. A line
// that looks like one (a `!`, a pipe, an `edit` or `command` head) but is not in the table fails the test that used it.
interface HostLine { line: string; shells: string[]; pipes: Array<{ command: string; required: boolean }>; edits: string[] }
// Each read: the line, and the session's words it was read by (null when the session said none).
const hostReads: Array<{ line: string; engineRuns: ((word: string) => boolean) | null }> = [];
// When set, a line's read waits on it (a line held while it is read).
let readHold: Promise<void> | null = null;
const HOST_LINES: ReadonlyArray<HostLine> = (JSON.parse(readFileSync(new URL('../../brasa/tests/fixtures/hostLines.json', import.meta.url), 'utf8')) as { lines: HostLine[] }).lines;
jest.unstable_mockModule('@fnndsc/brasa', () => ({
  deliveryIntents_read: (line: string, backend: string | undefined): Array<{ verb: string; destination: string | null }> => {
    // The table is the ChRIS reader's. Any other backend has no delivering command (held in brasa's test too).
    if (backend !== 'chris') return [];
    const row = DELIVERY_LINES.find((one) => one.line === line);
    // Lines that are not about delivery at all (the rest of this file) ask for nothing.
    if (row === undefined && /download/.test(line)) throw new Error(`not in the shared table: ${line}`);
    return row?.intents ?? [];
  },
  deliveryIntent_matches,
  deliverySource_matches,
  sourceIntents_settle,
  wireName_place,
  builtinCommand_has: (word: string): boolean => LOCAL_WORDS.has(word),
  coreCommand_has: (word: string): boolean => LOCAL_WORDS.has(word) && word !== 'download',
  lineHostOperations_read: async (line: string, engineRuns: ((word: string) => boolean) | null): Promise<{ shells: string[]; pipes: Array<{ command: string; required: boolean }>; edits: string[] }> => {
    hostReads.push({ line, engineRuns });
    if (readHold !== null) await readHold;
    const row: HostLine | undefined = HOST_LINES.find((one: HostLine): boolean => one.line === line);
    if (row === undefined && /^\s*(!|edit |command )|\|/.test(line)) throw new Error(`not in the shared table: ${line}`);
    return { shells: row?.shells ?? [], pipes: row?.pipes ?? [], edits: row?.edits ?? [] };
  },
  sink_set: (sink: OutputSink): OutputSink => { const prev: OutputSink = activeSink; activeSink = sink; return prev; },
  sink_get: (): OutputSink => activeSink,
  surface_set: (surface: unknown): unknown => { installedSurface = surface; return surface; },
  // Imported transitively via prompt/session (promptFromContext_render); the
  // remote client renders a pushed context, it never builds one.
  sessionPromptContext_build: jest.fn(),
  // Imported transitively via config/settings (store- and index-config persistence hooks).
  storeUrl_set: jest.fn(),
  storeUrlOverride_get: jest.fn(),
  storeConfigPersist_install: jest.fn(),
  pluginIndex_set: jest.fn(),
  pluginIndexOverride_get: jest.fn(),
  indexConfigPersist_install: jest.fn(),
  envelope_deliver: (envelope: CommandEnvelope): void => {
    if (envelope.rendered.length > 0) activeSink.data_write(envelope.rendered);
    if (envelope.renderedErr !== undefined && envelope.renderedErr.length > 0) activeSink.err_write(envelope.renderedErr);
  },
  StdoutSink: class {
    public data_write(): void { /* discard */ }
    public err_write(): void { /* discard */ }
    public status_write(): void { /* discard */ }
    public progress_write(): void { /* discard */ }
  },
}));

const { RemoteEngine } = await import('../src/remote/remoteEngine.js');
const { sink_set, StdoutSink } = await import('@fnndsc/brasa');

describe('RemoteEngine live output', () => {
  let remote: InstanceType<typeof RemoteEngine> | undefined;
  let data: string[];
  let err: string[];
  let status: string[];

  beforeEach(() => {
    scenario = undefined;
    attachResponse = {
      type: 'attached',
      session: 'test-session',
      protocolVersion: 1,
    };
    FakeWebSocket.instances.length = 0;
    data = [];
    err = [];
    status = [];
    const sink: OutputSink = {
      data_write: (chunk: string | Buffer): void => { data.push(chunk.toString()); },
      err_write: (chunk: string | Buffer): void => { err.push(chunk.toString()); },
      status_write: (text: string): void => { status.push(text); },
      progress_write: (_event: ProgressEvent): void => { /* not used */ },
    };
    sink_set(sink);
  });

  afterEach(() => {
    remote?.close();
    sink_set(new StdoutSink());
  });

  it('carries the daemon\'s word on its own code: stale at attach, and the push that flips it', async () => {
    attachResponse = { type: 'attached', session: 'test-session', protocolVersion: 1, stale: true };
    const flips: boolean[] = [];
    remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onStale: (stale: boolean): void => { flips.push(stale); } });
    expect(remote.daemonStale).toBe(true);
    FakeWebSocket.instances[0].emit('message', Buffer.from(JSON.stringify({ type: 'stale', stale: false })));
    expect(remote.daemonStale).toBe(false);
    FakeWebSocket.instances[0].emit('message', Buffer.from(JSON.stringify({ type: 'stale', stale: true })));
    expect(flips).toEqual([false, true]);
  });

  it('carries the backend the attach answer names, and none from a daemon that names none', async () => {
    attachResponse = { type: 'attached', session: 'test-session', protocolVersion: 1, backend: 'stratus' };
    remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token' });
    expect(remote.backend_get()).toBe('stratus');
    remote.close();
    attachResponse = { type: 'attached', session: 'test-session', protocolVersion: 1 };
    remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token' });
    expect(remote.backend_get()).toBeUndefined();
  });

  it('installs a sink and a surface into this process through the engine\'s seam', async () => {
    remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token' });
    const sink: OutputSink = { data_write: jest.fn(), err_write: jest.fn(), status_write: jest.fn(), progress_write: jest.fn() } as unknown as OutputSink;
    remote.sink_install(sink);
    expect(activeSink).toBe(sink);
    const surface: unknown = { capabilities: {} };
    remote.surface_install(surface as never);
    expect(installedSurface).toBe(surface);
  });

  it('renders streamed stdout once and suppresses duplicate final data envelope text', async () => {
    scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
      const id = String(sent.id);
      process.nextTick(() => {
        ws.emit('message', Buffer.from(JSON.stringify({ type: 'output', id, channel: 'data', chunk: 'live data' })));
        ws.emit('message', Buffer.from(JSON.stringify({
          type: 'result',
          id,
          envelopes: [{ status: 'ok', rendered: 'live data' }],
        })));
      });
    };

    remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token' });
    expect(FakeWebSocket.instances[0].sent[0]).toEqual(expect.objectContaining({
      type: 'attach',
      capabilities: { shellCommands: false, hiddenInput: false, fileDelivery: false, color: chalk.level > 0, localFilesystem: false },
    }));
    const envelopes: CommandEnvelope[] = await remote.line_execute('echo live');

    expect(envelopes).toEqual([{ status: 'ok', rendered: 'live data' }]);
    expect(data).toEqual(['live data']);
    expect(err).toEqual([]);
  });

  it('routes a line\'s live output and progress to the sink it was sent from, not the one active when it arrives', async () => {
    const sentFrom: string[] = [];
    const later: string[] = [];
    const sentSink: OutputSink = {
      data_write: (chunk: string | Buffer): void => { sentFrom.push(`data:${chunk.toString()}`); },
      err_write: (chunk: string | Buffer): void => { sentFrom.push(`err:${chunk.toString()}`); },
      status_write: (): void => undefined,
      progress_write: (): void => { sentFrom.push('progress'); },
    };
    const laterSink: OutputSink = {
      data_write: (chunk: string | Buffer): void => { later.push(chunk.toString()); },
      err_write: (chunk: string | Buffer): void => { later.push(chunk.toString()); },
      status_write: (): void => undefined,
      progress_write: (): void => { later.push('progress'); },
    };
    scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
      if (sent.type !== 'execute') return;
      const id = String(sent.id);
      process.nextTick(() => {
        // Another surface's work installed its own sink meanwhile.
        activeSink = laterSink;
        ws.emit('message', Buffer.from(JSON.stringify({ type: 'output', id, channel: 'err', chunk: 'chell: command not found: motd\n' })));
        ws.emit('message', Buffer.from(JSON.stringify({ type: 'progress', id, phase: 'start', label: 'x' })));
        ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id, envelopes: [{ status: 'error', rendered: '', renderedErr: 'chell: command not found: motd\n' }] })));
      });
    };
    remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token' });
    activeSink = sentSink;
    await remote.line_execute('motd chell');
    expect(sentFrom).toEqual(['err:chell: command not found: motd\n', 'progress']);
    expect(later.filter((line) => line.includes('motd'))).toEqual([]);
  });

  it('sends an origin-correlated cancel for its active execute request', async () => {
    let resolveResult: (() => void) | undefined;
    scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
      if (sent.type !== 'execute') return;
      const id = String(sent.id);
      resolveResult = (): void => {
        ws.emit('message', Buffer.from(JSON.stringify({
          type: 'result', id, envelopes: [{ status: 'error', rendered: '', renderedErr: 'du: cancelled\n' }],
        })));
      };
    };

    remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token' });
    const running: Promise<CommandEnvelope[]> = remote.line_execute('du --human-readable test-upload');
    await new Promise<void>((resolve: () => void): void => process.nextTick(resolve));

    expect(remote.line_cancel()).toBe(true);
    expect(FakeWebSocket.instances[0].sent).toContainEqual({ type: 'cancel', id: '0' });
    resolveResult?.();
    await running;
    expect(remote.line_cancel()).toBe(false);
  });

  it('keeps the exit status a result names until it is taken, and says it from the envelopes when the daemon names none', async () => {
    const statuses: Array<number | undefined> = [1, undefined, undefined];
    const answers = [[{ status: 'ok', rendered: 'nothing closed\n' }], [{ status: 'error', rendered: '' }], [{ status: 'ok', rendered: '' }]];
    let call: number = 0;
    scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
      if (sent.type !== 'execute') return;
      const id = String(sent.id);
      const at: number = call++;
      const exitCode: number | undefined = statuses[at];
      process.nextTick(() => {
        ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id, envelopes: answers[at], ...(exitCode !== undefined ? { exitCode } : {}) })));
      });
    };
    remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token' });
    await remote.line_execute('berth close');
    expect(remote.exitCode_take()).toBe(1);
    // Taken: it is forgotten.
    expect(remote.exitCode_take()).toBe(0);
    // An older daemon names no status: an error envelope is 1, all ok is 0.
    await remote.line_execute('cd nowhere');
    expect(remote.exitCode_take()).toBe(1);
    await remote.line_execute('pwd');
    expect(remote.exitCode_take()).toBe(0);
  });

  it('runs a daemon-requested shell command on the attached surface', async () => {
    const shell = jest.fn(async (_command: string): Promise<number> => 0);
    scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
      if (sent.type !== 'execute') return;
      const id = String(sent.id);
      process.nextTick(() => {
        ws.emit('message', Buffer.from(JSON.stringify({
          type: 'shell', shellId: 'h1', command: 'printf local', lineId: id,
        })));
        // As a daemon does: the line ends after its request is answered.
        setTimeout(() => {
          ws.emit('message', Buffer.from(JSON.stringify({
            type: 'result', id, envelopes: [{ status: 'ok', rendered: '' }],
          })));
        }, 10);
      });
    };

    remote = await RemoteEngine.connect({
      url: 'ws://127.0.0.1:1',
      token: 'token',
      onShell: shell,
    });
    expect(FakeWebSocket.instances[0].sent[0]).toEqual(expect.objectContaining({
      type: 'attach',
      capabilities: { shellCommands: true, hiddenInput: false, fileDelivery: false, color: chalk.level > 0, localFilesystem: false },
    }));
    await remote.line_execute('!printf local');

    expect(shell).toHaveBeenCalledWith('printf local');
    expect(FakeWebSocket.instances[0].sent).toContainEqual({
      type: 'shellResult', shellId: 'h1', exitCode: 0,
    });
  });

  it('a chell in a terminal declares it on attach, and a ! on the daemon\'s pty draws here', async () => {
    const input = Object.assign(new EventEmitter(), { isTTY: true, isRaw: false, setRawMode(mode: boolean): void { input.isRaw = mode; }, resume(): void { /* flowing */ } });
    const written: string[] = [];
    const output = Object.assign(new EventEmitter(), { isTTY: true, columns: 120, rows: 40, write(chunk: string): boolean { written.push(chunk); return true; } });
    scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
      if (sent.type !== 'execute') return;
      const id = String(sent.id);
      process.nextTick(() => {
        ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyStart', ptyId: 'p1', lineId: id, command: 'tty; read x' })));
        ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyData', ptyId: 'p1', data: '/dev/pts/7\r\n' })));
        input.emit('data', Buffer.from('hello\r'));
        ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyExit', ptyId: 'p1', code: 0 })));
        ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id, envelopes: [{ status: 'ok', rendered: '' }], exitCode: 0 })));
      });
    };
    remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onShell: async (): Promise<number> => 0, terminal: { input, output, term: 'xterm-kitty' } });
    const ws = FakeWebSocket.instances[0];
    expect((ws.sent[0]?.capabilities as Record<string, unknown>)['tty']).toEqual({ term: 'xterm-kitty', cols: 120, rows: 40 });
    await remote.line_execute('!tty; read x');
    expect(written).toEqual(['/dev/pts/7\r\n']);
    expect(ws.sent).toContainEqual({ type: 'hostPtyResize', ptyId: 'p1', cols: 120, rows: 40 });
    expect(ws.sent).toContainEqual({ type: 'hostPtyInput', ptyId: 'p1', data: 'hello\r' });
    expect(input.isRaw).toBe(false);
    expect(remote.exitCode_take()).toBe(0);
  });

  it('a chell on pipes declares no terminal, and refuses a host pty its line did not ask for, back to the daemon', async () => {
    const input = Object.assign(new EventEmitter(), { isTTY: false, setRawMode(): void { throw new Error('not a terminal'); }, resume(): void { /* flowing */ } });
    const output = Object.assign(new EventEmitter(), { isTTY: false, write(): boolean { throw new Error('not drawn'); } });
    remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', terminal: { input, output, term: 'dumb' } });
    const ws = FakeWebSocket.instances[0];
    expect((ws.sent[0]?.capabilities as Record<string, unknown>)['tty']).toBeUndefined();
    ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyStart', ptyId: 'p1' })));
    ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyData', ptyId: 'p1', data: 'x' })));
    ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyExit', ptyId: 'p1', code: 0 })));
    // The daemon is told no, so it stops the program and its line settles; nothing is drawn, no key is sent.
    expect(ws.sent.slice(1)).toEqual([expect.objectContaining({ type: 'hostPtyRefuse', ptyId: 'p1' })]);
  });

  it('reports promptError, pipeError, and editError when it has no handlers', async () => {
    // A surface without handlers must report inability rather than fabricate
    // an empty answer, a pass-through pipe, or an unchanged "successful" edit.
    scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
      if (sent.type !== 'execute') return;
      const id = String(sent.id);
      process.nextTick(() => {
        ws.emit('message', Buffer.from(JSON.stringify({ type: 'prompt', promptId: 'p1', message: 'Password:', hidden: true })));
        ws.emit('message', Buffer.from(JSON.stringify({ type: 'pipe', pipeId: 'x1', command: 'tr a b', input: Buffer.from('in').toString('base64'), lineId: id })));
        ws.emit('message', Buffer.from(JSON.stringify({ type: 'edit', editId: 'e1', content: 'text', extension: 'md' })));
        setTimeout(() => { ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id, envelopes: [{ status: 'ok', rendered: '' }] }))); }, 10);
      });
    };

    remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token' });
    await remote.line_execute('cat x | tr a b');
    // The error replies are sent on the next ticks after the requests land.
    await new Promise((r) => setTimeout(r, 0));

    const sentTypes = FakeWebSocket.instances[0].sent;
    expect(sentTypes).toContainEqual(expect.objectContaining({ type: 'promptError', promptId: 'p1' }));
    // The line asked for the segment, so the refusal is the surface's own inability, not a missing grant.
    expect(sentTypes).toContainEqual(expect.objectContaining({ type: 'pipeError', pipeId: 'x1', reason: 'this surface cannot run pipeline segments' }));
    expect(sentTypes).toContainEqual(expect.objectContaining({ type: 'editError', editId: 'e1' }));
  });

  it('reports a promptError when the prompt handler itself fails', async () => {
    scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
      if (sent.type !== 'execute') return;
      const id = String(sent.id);
      process.nextTick(() => {
        ws.emit('message', Buffer.from(JSON.stringify({ type: 'prompt', promptId: 'p2', message: 'Name:', hidden: false })));
        ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id, envelopes: [{ status: 'ok', rendered: '' }] })));
      });
    };

    remote = await RemoteEngine.connect({
      url: 'ws://127.0.0.1:1',
      token: 'token',
      onPrompt: async () => { throw new Error('tty gone'); },
    });
    await remote.line_execute('anything');
    await new Promise((r) => setTimeout(r, 0));

    expect(FakeWebSocket.instances[0].sent).toContainEqual({ type: 'promptError', promptId: 'p2', reason: 'tty gone' });
  });

  it('does not suppress final envelope text for status-only output', async () => {
    scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
      const id = String(sent.id);
      process.nextTick(() => {
        ws.emit('message', Buffer.from(JSON.stringify({ type: 'output', id, channel: 'status', chunk: 'working...' })));
        ws.emit('message', Buffer.from(JSON.stringify({
          type: 'result',
          id,
          envelopes: [{ status: 'ok', rendered: 'final data' }],
        })));
      });
    };

    remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token' });
    await remote.line_execute('status');

    expect(status).toEqual(['working...']);
    expect(data).toEqual(['final data']);
  });

  it('suppresses only the live channel and still delivers non-streamed final stderr', async () => {
    scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
      const id = String(sent.id);
      process.nextTick(() => {
        ws.emit('message', Buffer.from(JSON.stringify({ type: 'output', id, channel: 'data', chunk: 'live data' })));
        ws.emit('message', Buffer.from(JSON.stringify({
          type: 'result',
          id,
          envelopes: [{ status: 'error', rendered: 'live data', renderedErr: 'final err' }],
        })));
      });
    };

    remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token' });
    await remote.line_execute('mixed');

    expect(data).toEqual(['live data']);
    expect(err).toEqual(['final err']);
  });

  it('resolves remote completions', async () => {
    scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
      const id = String(sent.id);
      process.nextTick(() => {
        ws.emit('message', Buffer.from(JSON.stringify({
          type: 'complete',
          id,
          prefix: sent.prefix,
          candidates: ['ls', 'logout'],
        })));
      });
    };

    remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token' });

    await expect(remote.line_complete('l')).resolves.toEqual({ prefix: 'l', candidates: ['ls', 'logout'] });
  });

  it('rejects correlated command errors', async () => {
    scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
      const id = String(sent.id);
      process.nextTick(() => {
        ws.emit('message', Buffer.from(JSON.stringify({ type: 'error', id, reason: 'boom' })));
      });
    };

    remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token' });

    await expect(remote.line_execute('bad')).rejects.toThrow('boom');
  });

  it('routes session broadcasts and prompt answers', async () => {
    const sessions: CommandEnvelope[] = [];
    scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
      const id = String(sent.id);
      process.nextTick(() => {
        ws.emit('message', Buffer.from(JSON.stringify({
          type: 'session',
          surface: 'other',
          envelope: { status: 'ok', rendered: 'other output' },
        })));
        ws.emit('message', Buffer.from(JSON.stringify({
          type: 'prompt',
          promptId: 'p1',
          message: 'Password:',
          hidden: true,
        })));
        ws.emit('message', Buffer.from(JSON.stringify({
          type: 'result',
          id,
          envelopes: [{ status: 'ok', rendered: '' }],
        })));
      });
    };

    remote = await RemoteEngine.connect({
      url: 'ws://127.0.0.1:1',
      token: 'token',
      onSession: (_surface, envelope) => { sessions.push(envelope); },
      onPrompt: async () => 'secret',
    });
    await remote.line_execute('prompt');

    expect(sessions).toEqual([{ status: 'ok', rendered: 'other output' }]);
    expect(FakeWebSocket.instances[0].sent).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'promptAnswer', promptId: 'p1', answer: 'secret' }),
    ]));
  });

  it('answers pipe, edit, and close callbacks', async () => {
    let closed = false;
    scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
      if (sent.type !== 'execute') return;
      const id = String(sent.id);
      process.nextTick(() => {
        if (sent.line === 'cat x | tr a b') {
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'pipe', pipeId: 'pipe1', command: 'tr a b', input: Buffer.from('abc').toString('base64'), lineId: id })));
        } else if (sent.line === 'edit notes.txt') {
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'edit', editId: 'edit1', content: 'before', extension: '.txt', path: '/home/chris/notes.txt', named: 'notes.txt', lineId: id })));
        } else {
          ws.emit('message', Buffer.from(JSON.stringify({
            type: 'deliver',
            deliverId: 'deliver1',
            id,
            path: '/home/me/scan.dcm',
            filename: 'scan.dcm',
            destination: '/tmp',
            source: '/home/me/scan.dcm',
          })));
        }
        // After the request's reply, so the line is still in flight when it lands.
        setTimeout(() => { ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id, envelopes: [{ status: 'ok', rendered: '' }] }))); }, 5);
      });
    };

    attachResponse = { ...attachResponse, backend: 'chris' };
    remote = await RemoteEngine.connect({
      url: 'ws://127.0.0.1:1',
      token: 'token',
      onPipe: async (_command, input) => Buffer.from(input.toString().toUpperCase()),
      onEdit: async (content) => ({ content: `${content} after`, changed: true }),
      onDeliver: async (request) => ({ location: `/tmp/${request.filename}`, bytes: 2048 }),
      onClose: () => { closed = true; },
    });
    await remote.line_execute('cat x | tr a b');
    await remote.line_execute('edit notes.txt');
    await remote.line_execute('download /home/me/scan.dcm /tmp');
    remote.close();

    expect(FakeWebSocket.instances[0].sent).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'pipeResult', pipeId: 'pipe1', output: Buffer.from('ABC').toString('base64') }),
      expect.objectContaining({ type: 'editResult', editId: 'edit1', content: 'before after', changed: true }),
      expect.objectContaining({ type: 'deliverResult', deliverId: 'deliver1', location: '/tmp/scan.dcm', bytes: 2048 }),
    ]));
    expect(closed).toBe(true);
  });

  describe('a delivery is bound to the download that asked for it', () => {
    // A ChRIS session, which is the one that has `download`.
    beforeEach(() => { attachResponse = { ...attachResponse, backend: 'chris' }; });

    it('the same line asks for a file in a ChRIS session and for none in a stratus one, which has no download', async () => {
      const line: string = 'ls /x | download /a ./later';
      expect((await delivery_during(line, './later')).delivered).toEqual(['./later']);
      attachResponse = { ...attachResponse, backend: 'stratus' };
      const stratus = await delivery_during(line, './later');
      expect(stratus.delivered).toEqual([]);
      expect(refusal_of(stratus.sent)).toContain('asks for no file');
      const plain = await delivery_during('download /home/me/scan.dcm ./scans', './scans');
      expect(plain.delivered).toEqual([]);
      delete attachResponse['backend'];
      expect((await delivery_during('download /home/me/scan.dcm ./scans', './scans')).delivered).toEqual([]);
    });

    /** The refusal the client sent for a delivery, if it sent one. */
    function refusal_of(sent: Array<Record<string, unknown>>, deliverId: string = 'd1'): string | undefined {
      const error: Record<string, unknown> | undefined = sent.find((one: Record<string, unknown>): boolean => one['type'] === 'deliverError' && one['deliverId'] === deliverId);
      return error === undefined ? undefined : String(error['reason']);
    }

    /** Sends the client one delivery request, as the daemon would. */
    function deliver_emit(ws: FakeWebSocket, deliverId: string, executeId: string | undefined, destination: string | undefined, path: string = '/home/me/scan.dcm'): void {
      ws.emit('message', Buffer.from(JSON.stringify({
        type: 'deliver', deliverId, path, filename: path.split('/').pop(), source: path,
        ...(executeId !== undefined ? { id: executeId } : {}),
        ...(destination !== undefined ? { destination } : {}),
      })));
    }

    /** Ends a line the client sent, as the daemon would. */
    function result_emit(ws: FakeWebSocket, id: string): void {
      ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id, envelopes: [{ status: 'ok', rendered: '' }] })));
    }

    /** Runs one line during which the daemon asks for one delivery for that line; answers what the client sent back. */
    async function delivery_during(line: string, destination: string | undefined, how: { afterResult?: boolean; unnamed?: boolean; path?: string } = {}): Promise<{ sent: Array<Record<string, unknown>>; delivered: string[] }> {
      const delivered: string[] = [];
      // The file a download of the line would send: the first source it names (a line of /a sends /a).
      const path: string = how.path ?? (/download(?:\s+-\S+(?:\s+\d+)?)*\s+(\/\S+)/.exec(line)?.[1] ?? '/home/me/scan.dcm');
      let lineId: string = '';
      scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
        lineId = String(sent.id);
        process.nextTick(() => {
          if (how.afterResult !== true) deliver_emit(ws, 'd1', how.unnamed === true ? undefined : lineId, destination, path);
          result_emit(ws, lineId);
        });
      };
      remote = await RemoteEngine.connect({
        url: 'ws://127.0.0.1:1',
        token: 'token',
        onDeliver: async (request) => { delivered.push(request.destination ?? '(none)'); return { location: `/written/${request.filename}`, bytes: 1 }; },
      });
      await remote.line_execute(line);
      if (how.afterResult === true) deliver_emit((FakeWebSocket.instances[FakeWebSocket.instances.length - 1] as FakeWebSocket), 'd1', lineId, destination, path);
      await new Promise((resolve) => setTimeout(resolve, 10));
      remote.close();
      return { sent: (FakeWebSocket.instances[FakeWebSocket.instances.length - 1] as FakeWebSocket).sent as Array<Record<string, unknown>>, delivered };
    }

    it('the destination the line named, quoted, is written to', async () => {
      const { sent, delivered } = await delivery_during('download -f /home/me/scan.dcm "./my scans"', './my scans');
      expect(delivered).toEqual(['./my scans']);
      expect(sent).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'deliverResult', deliverId: 'd1' })]));
    });

    it('two files whose destination is one file (not a folder) are not both written: the place is reserved once', async () => {
      const delivered: string[] = [];
      scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
        const id = String(sent.id);
        process.nextTick(() => {
          for (const [deliverId, path, filename] of [['h1', '/home/me/scans/a.dcm', 'a.dcm'], ['h2', '/home/me/scans/b.dcm', 'b.dcm']]) {
            ws.emit('message', Buffer.from(JSON.stringify({ type: 'deliver', deliverId, id, path, filename, destination: './out', source: '/home/me/scans' })));
          }
          setTimeout(() => { result_emit(ws, id); }, 10);
        });
      };
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onDeliver: async (request) => { delivered.push(request.filename); return { location: 'x', bytes: 1 }; } });
      await remote.line_execute('download /home/me/scans ./out');
      await new Promise((resolve) => setTimeout(resolve, 10));
      const sent = (FakeWebSocket.instances[FakeWebSocket.instances.length - 1] as FakeWebSocket).sent as Array<Record<string, unknown>>;
      expect(delivered).toEqual(['a.dcm']);
      expect(refusal_of(sent, 'h2')).toContain('which this line has written already');
      remote.close();
    });

    it('a file of the same name under another root, and a second file for the same place, are refused', async () => {
      const delivered: string[] = [];
      scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
        const id = String(sent.id);
        process.nextTick(() => {
          const one = (deliverId: string, path: string): void => {
            ws.emit('message', Buffer.from(JSON.stringify({ type: 'deliver', deliverId, id, path, filename: 'scan.dcm', destination: './out', source: path })));
          };
          one('g1', '/home/eve/scan.dcm');
          one('g2', '/home/me/scan.dcm');
          one('g3', '/home/me//scan.dcm');
          setTimeout(() => { result_emit(ws, id); }, 10);
        });
      };
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onDeliver: async (request) => { delivered.push(request.path); return { location: 'x', bytes: 1 }; } });
      await remote.line_execute('download /home/me/scan.dcm ./out');
      await new Promise((resolve) => setTimeout(resolve, 10));
      const sent = (FakeWebSocket.instances[FakeWebSocket.instances.length - 1] as FakeWebSocket).sent as Array<Record<string, unknown>>;
      expect(delivered).toEqual(['/home/me/scan.dcm']);
      expect(refusal_of(sent, 'g1')).toContain('which no source the line sent from here names');
      expect(refusal_of(sent, 'g3')).toBeDefined();
      remote.close();
    });

    it('a relative source, with no session folder shown here, binds nothing', async () => {
      const { sent, delivered } = await delivery_during('download scan.dcm ./out', './out', { path: '/home/me/scan.dcm' });
      expect(delivered).toEqual([]);
      expect(refusal_of(sent)).toContain('no session folder has been shown here');
    });

    it('a file no source of the line names is refused, though the destination is right', async () => {
      const { sent, delivered } = await delivery_during('download /home/me/scan.dcm ./scans', './scans', { path: '/home/me/.ssh/id_ed25519' });
      expect(delivered).toEqual([]);
      expect(refusal_of(sent)).toContain('"/home/me/.ssh/id_ed25519", which no source the line sent from here names');
    });

    it('two files of one folder download are written; a repeat of one, or a file outside the folder, is refused', async () => {
      const delivered: string[] = [];
      scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
        const id = String(sent.id);
        process.nextTick(() => {
          const one = (deliverId: string, path: string, filename: string): void => {
            ws.emit('message', Buffer.from(JSON.stringify({ type: 'deliver', deliverId, id, path, filename, destination: './out', source: '/home/me/scans' })));
          };
          one('f1', '/home/me/scans/a/1.dcm', 'a/1.dcm');
          one('f2', '/home/me/scans/b.dcm', 'b.dcm');
          one('f3', '/home/me/scans/a/1.dcm', 'a/1.dcm');
          one('f4', '/home/me/other/c.dcm', 'c.dcm');
          one('f5', '/home/me/scans/../x', '../x');
          setTimeout(() => { result_emit(ws, id); }, 10);
        });
      };
      remote = await RemoteEngine.connect({
        url: 'ws://127.0.0.1:1',
        token: 'token',
        onDeliver: async (request) => { delivered.push(request.filename); return { location: `/written/${request.filename}`, bytes: 1 }; },
      });
      // The destination is a folder that exists, so each file has a place of its own inside it.
      const here: string = process.cwd();
      const { mkdtempSync, mkdirSync } = await import('node:fs');
      const { tmpdir } = await import('node:os');
      const work: string = mkdtempSync(`${tmpdir()}/chell-deliver-`);
      mkdirSync(`${work}/out`);
      process.chdir(work);
      try {
        await remote.line_execute('download /home/me/scans ./out');
        await new Promise((resolve) => setTimeout(resolve, 10));
      } finally {
        process.chdir(here);
      }
      const sent = (FakeWebSocket.instances[FakeWebSocket.instances.length - 1] as FakeWebSocket).sent as Array<Record<string, unknown>>;
      expect(delivered).toEqual(['a/1.dcm', 'b.dcm']);
      expect(refusal_of(sent, 'f3')).toContain('which this line has written already');
      expect(refusal_of(sent, 'f4')).toContain('which no source the line sent from here names');
      // A name that climbs has no place on this machine: refused before anything else is asked of it.
      expect(refusal_of(sent, 'f5')).toContain("has a '..' part; nothing was written");
      remote.close();
    });

    it('a daemon that does not say which line is refused, even with one line running, and told to upgrade', async () => {
      const { sent, delivered } = await delivery_during('download /home/me/scan.dcm ./scans', './scans', { unnamed: true });
      expect(delivered).toEqual([]);
      expect(refusal_of(sent)).toBe('refused: the session asked to write "scan.dcm" to "./scans" and did not say which line asked for it, so it cannot be told from a delivery that is late or was never asked for; nothing was written. The session\'s daemon is older than this chell: upgrade the daemon');
    });

    it('a quoted verb later in a pipeline is the host\'s program, and asks for no file', async () => {
      const { sent, delivered } = await delivery_during('ls /x | "download" /a ./later', './later');
      expect(delivered).toEqual([]);
      expect(refusal_of(sent)).toContain('asks for no file');
    });

    it.each([
      ['its result', (ws: FakeWebSocket, id: string): void => { ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id, envelopes: [{ status: 'ok', rendered: '' }] }))); }],
      ['its error', (ws: FakeWebSocket, id: string): void => { ws.emit('message', Buffer.from(JSON.stringify({ type: 'error', id, reason: 'the line failed' }))); }],
    ])('a delivery read straight after %s, with nothing run in between, is refused', async (_ending: string, end: (ws: FakeWebSocket, id: string) => void) => {
      const delivered: string[] = [];
      scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
        const id: string = String(sent.id);
        process.nextTick(() => {
          // The ending and the delivery arrive back to back, in one turn: nothing awaits between them.
          end(ws, id);
          deliver_emit(ws, 'd1', id, './scans');
        });
      };
      remote = await RemoteEngine.connect({
        url: 'ws://127.0.0.1:1',
        token: 'token',
        onDeliver: async (request) => { delivered.push(request.destination ?? '(none)'); return { location: '/written', bytes: 1 }; },
      });
      await remote.line_execute('download /home/me/scan.dcm ./scans').catch((): undefined => undefined);
      await new Promise((resolve) => setTimeout(resolve, 10));
      remote.close();
      expect(delivered).toEqual([]);
      expect(refusal_of((FakeWebSocket.instances[FakeWebSocket.instances.length - 1] as FakeWebSocket).sent as Array<Record<string, unknown>>)).toContain('for a line that is not running here');
    });

    it('another destination is refused by name, and nothing is written', async () => {
      const { sent, delivered } = await delivery_during('download /home/me/scan.dcm ./scans', '/home/me/.ssh');
      expect(delivered).toEqual([]);
      expect(refusal_of(sent)).toBe('refused: the session asked to write "scan.dcm" to "/home/me/.ssh", and the line sent from here named "./scans"; nothing was written');
    });

    it('a source of the line is not a destination', async () => {
      const { sent, delivered } = await delivery_during('download /home/me/scan.dcm ./scans', '/home/me/scan.dcm');
      expect(delivered).toEqual([]);
      expect(refusal_of(sent)).toContain('to "/home/me/scan.dcm", and the line sent from here named "./scans"');
    });

    it('an option value, a word of another command, and a redirect\'s file are not destinations', async () => {
      const option = await delivery_during('download -j 4 /home/me/scan.dcm ./scans', '4');
      expect(option.delivered).toEqual([]);
      const other = await delivery_during('cd /etc; download /home/me/scan.dcm ./scans', '/etc');
      expect(other.delivered).toEqual([]);
      expect(refusal_of(other.sent)).toContain('named "./scans"');
      const log = await delivery_during('download /a ./out > log.txt', 'log.txt');
      expect(log.delivered).toEqual([]);
      expect(refusal_of(log.sent)).toContain('named "./out"');
    });

    it('a redirected download, and one later in a pipeline, are written where each said', async () => {
      expect((await delivery_during('download /a ./out > log.txt', './out')).delivered).toEqual(['./out']);
      expect((await delivery_during('ls /x | download /a ./later', './later')).delivered).toEqual(['./later']);
    });

    it('a delivery that names no destination is refused when the line named one', async () => {
      const { sent, delivered } = await delivery_during('download /home/me/scan.dcm ./scans', undefined);
      expect(delivered).toEqual([]);
      expect(refusal_of(sent)).toContain('to the working directory, and the line sent from here named "./scans"');
    });

    it('a line that asks for no file gets none', async () => {
      const { sent, delivered } = await delivery_during('ls /home/me', '/tmp');
      expect(delivered).toEqual([]);
      expect(refusal_of(sent)).toBe('refused: the session asked to write "scan.dcm" to "/tmp", and the line sent from here asks for no file; nothing was written');
    });

    it.each([
      ['a line sent to the background', 'download /a ./out &'],
      ['a host-shell line', '!download /a /b'],
      ['a capture', 'X=$(download /a ./out)'],
      ['a command named by a variable', '$VERB /a ./out'],
    ])('%s cannot be bound, so its delivery is refused', async (_what: string, line: string) => {
      const { sent, delivered } = await delivery_during(line, './out');
      expect(delivered).toEqual([]);
      expect(refusal_of(sent)).toContain('asks for no file');
    });

    it('a delivery after its line has ended is refused', async () => {
      const { sent, delivered } = await delivery_during('download /home/me/scan.dcm ./scans', './scans', { afterResult: true });
      expect(delivered).toEqual([]);
      expect(refusal_of(sent)).toBe('refused: the session asked to write "scan.dcm" to "./scans" for a line that is not running here; nothing was written');
    });

    it('a destination written as a variable is refused, even when the session sends its spelling back', async () => {
      const expanded = await delivery_during('download /home/me/scan.dcm $OUT', '/data/out');
      expect(expanded.delivered).toEqual([]);
      expect(refusal_of(expanded.sent)).toContain('cannot say where: its destination "$OUT" is written with a reference');
      const echoed = await delivery_during('download /home/me/scan.dcm $OUT', '$OUT');
      expect(echoed.delivered).toEqual([]);
      expect(refusal_of(echoed.sent)).toContain('written with a reference');
      // Quoted, the same letters are text: a place like any other.
      expect((await delivery_during("download /a '$OUT'", '$OUT')).delivered).toEqual(['$OUT']);
    });

    describe('with two lines running at once', () => {
      /** Two lines in flight, their ids, and what was delivered; neither ends until told. */
      async function overlap_make(first: string, second: string): Promise<{ ws: FakeWebSocket; ids: string[]; delivered: string[]; ended: Array<Promise<unknown>> }> {
        const delivered: string[] = [];
        const ids: string[] = [];
        scenario = (_ws: FakeWebSocket, sent: Record<string, unknown>): void => { ids.push(String(sent.id)); };
        remote = await RemoteEngine.connect({
          url: 'ws://127.0.0.1:1',
          token: 'token',
          onDeliver: async (request) => { delivered.push(request.destination ?? '(none)'); return { location: `/written/${request.filename}`, bytes: 1 }; },
        });
        const ended: Array<Promise<unknown>> = [remote.line_execute(first), remote.line_execute(second)];
        await new Promise((resolve) => setTimeout(resolve, 5));
        expect(ids).toHaveLength(2);
        return { ws: (FakeWebSocket.instances[FakeWebSocket.instances.length - 1] as FakeWebSocket), ids, delivered, ended };
      }

      /** Lets what was asked be answered. */
      const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10));

      it('one line\'s destination lends nothing to the other', async () => {
        const { ws, ids, delivered, ended } = await overlap_make('download /home/me/scan.dcm ./scans', 'ls /home/me');
        // The daemon says the listing is asking, and names the download's destination.
        deliver_emit(ws, 'd1', ids[1], './scans');
        await settle();
        expect(delivered).toEqual([]);
        expect(refusal_of(ws.sent as Array<Record<string, unknown>>, 'd1')).toContain('asks for no file');
        // The download itself, by its own id, is honoured.
        deliver_emit(ws, 'd2', ids[0], './scans');
        await settle();
        expect(delivered).toEqual(['./scans']);
        result_emit(ws, ids[0] as string); result_emit(ws, ids[1] as string);
        await Promise.all(ended);
        remote.close();
      });

      it('a late delivery for a line that ended is refused while another line still runs', async () => {
        const { ws, ids, delivered, ended } = await overlap_make('download /home/me/scan.dcm ./scans', 'download /home/me/scan.dcm /tmp');
        result_emit(ws, ids[0] as string);
        await ended[0];
        // The first line is over. Its id is no longer a claim, and the second line's destination is not its.
        deliver_emit(ws, 'd1', ids[0], './scans');
        deliver_emit(ws, 'd2', ids[0], '/tmp');
        await settle();
        expect(delivered).toEqual([]);
        expect(refusal_of(ws.sent as Array<Record<string, unknown>>, 'd1')).toContain('for a line that is not running here');
        expect(refusal_of(ws.sent as Array<Record<string, unknown>>, 'd2')).toContain('for a line that is not running here');
        result_emit(ws, ids[1] as string);
        await ended[1];
        remote.close();
      });

      it('a daemon that does not say which line is refused with two running, too', async () => {
        const { ws, ids, delivered, ended } = await overlap_make('download /home/me/scan.dcm ./scans', 'download /home/me/scan.dcm /tmp');
        deliver_emit(ws, 'd1', undefined, './scans');
        await settle();
        expect(delivered).toEqual([]);
        expect(refusal_of(ws.sent as Array<Record<string, unknown>>, 'd1')).toContain('did not say which line asked for it');
        result_emit(ws, ids[0] as string); result_emit(ws, ids[1] as string);
        await Promise.all(ended);
        remote.close();
      });
    });
  });

  it('refuses a delivery when the surface cannot receive files', async () => {
    scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
      const id: string = String(sent.id);
      process.nextTick(() => {
        ws.emit('message', Buffer.from(JSON.stringify({
          type: 'deliver',
          deliverId: 'deliver9',
          path: '/home/me/scan.dcm',
          filename: 'scan.dcm',
        })));
        ws.emit('message', Buffer.from(JSON.stringify({
          type: 'result',
          id,
          envelopes: [{ status: 'ok', rendered: '' }],
        })));
      });
    };

    remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token' });
    await remote.line_execute('deliver');
    remote.close();

    // Reporting success for a file nobody received would send the operator
    // looking for it.
    expect(FakeWebSocket.instances[0].sent).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'deliverError', deliverId: 'deliver9' }),
    ]));
  });

  describe('a request to run something here is bound to the line that asked', () => {
    /** A daemon that, for each line, sends the requests `requests(id)` gives, then (a tick later) the result. */
    const daemon_play = (requests: (id: string, line: string) => Array<Record<string, unknown>>, after: (id: string) => Array<Record<string, unknown>> = () => []): void => {
      scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
        if (sent.type !== 'execute') return;
        const id = String(sent.id);
        process.nextTick(() => {
          for (const one of requests(id, String(sent.line))) ws.emit('message', Buffer.from(JSON.stringify(one)));
          setTimeout(() => {
            ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id, envelopes: [{ status: 'ok', rendered: '' }] })));
            // After the line has settled here.
            setTimeout(() => { for (const one of after(id)) ws.emit('message', Buffer.from(JSON.stringify(one))); }, 5);
          }, 5);
        });
      };
    };
    const reasons = (type: string): string[] => FakeWebSocket.instances[0].sent.filter((one) => one.type === type).map((one) => String(one.reason));

    it('runs what the line asked for, once; refuses a request with no line, for another line, for something else, or a second time', async () => {
      const shell = jest.fn(async (_command: string): Promise<number> => 0);
      const pipe = jest.fn(async (_command: string, input: Buffer): Promise<Buffer> => input);
      daemon_play((id: string) => [
        { type: 'shell', shellId: 's-own', command: 'ls -la', lineId: id },
        { type: 'shell', shellId: 's-again', command: 'ls -la', lineId: id },
        { type: 'shell', shellId: 's-none', command: 'ls -la' },
        { type: 'shell', shellId: 's-other', command: 'ls -la', lineId: '999' },
        { type: 'shell', shellId: 's-else', command: 'rm -rf ~', lineId: id },
        { type: 'pipe', pipeId: 'p-else', command: 'tr a b', input: '', lineId: id },
      ], (id: string) => [{ type: 'shell', shellId: 's-late', command: 'ls -la', lineId: id }]);
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onShell: shell, onPipe: pipe });
      await remote.line_execute('!ls -la');
      await new Promise((r) => setTimeout(r, 20));
      expect(shell).toHaveBeenCalledTimes(1);
      expect(shell).toHaveBeenCalledWith('ls -la');
      expect(pipe).not.toHaveBeenCalled();
      const sent = FakeWebSocket.instances[0].sent;
      expect(sent).toContainEqual({ type: 'shellResult', shellId: 's-own', exitCode: 0 });
      const refused = (shellId: string): string => String(sent.find((one) => one.shellId === shellId && one.type === 'shellError')?.reason);
      expect(refused('s-again')).toContain('which the line sent from here did not ask for');
      expect(refused('s-none')).toContain('did not say which line asked for it');
      expect(refused('s-other')).toContain('for a line that is not running here');
      expect(refused('s-else')).toContain('"rm -rf ~", which the line sent from here did not ask for');
      expect(refused('s-late')).toContain('for a line that is not running here');
      expect(reasons('pipeError')).toEqual([expect.stringContaining('the pipeline segment "tr a b", which the line sent from here did not ask for')]);
    });

    it('runs a pipeline\'s segments in the engine\'s order, each once, and an edit only of the file the line named', async () => {
      const pipe = jest.fn(async (_command: string, input: Buffer): Promise<Buffer> => input);
      const edit = jest.fn(async (content: string) => ({ content, changed: false }));
      daemon_play((id: string, line: string) => line === 'cat x | tr a b | tr c d'
        ? [
            { type: 'pipe', pipeId: 'p2', command: 'tr c d', input: '', lineId: id },
            { type: 'pipe', pipeId: 'p1', command: 'tr a b', input: '', lineId: id },
          ]
        : [
            { type: 'edit', editId: 'e-other', content: 'x', path: '/home/chris/secrets.txt', named: 'secrets.txt', lineId: id },
            { type: 'edit', editId: 'e-own', content: 'x', path: '/home/chris/notes.txt', named: 'notes.txt', lineId: id },
            { type: 'edit', editId: 'e-again', content: 'x', path: '/home/chris/notes.txt', named: 'notes.txt', lineId: id },
          ]);
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onPipe: pipe, onEdit: edit });
      await remote.line_execute('cat x | tr a b | tr c d');
      await remote.line_execute('edit notes.txt');
      await new Promise((r) => setTimeout(r, 20));
      // In the engine's order: a request that skips a segment the engine always hands over is refused, and the
      // segment that is next still runs.
      expect(pipe.mock.calls.map((call) => call[0])).toEqual(['tr a b']);
      expect(reasons('pipeError')).toEqual([expect.stringContaining('"tr c d", which the line sent from here did not ask for')]);
      expect(edit).toHaveBeenCalledTimes(1);
      const editRefusals: string[] = reasons('editError');
      expect(editRefusals).toHaveLength(2);
      expect(editRefusals[0]).toContain('an editor on "secrets.txt", which the line sent from here did not ask for');
    });

    it('a cancelled line, and a closed connection, ask for nothing more', async () => {
      const shell = jest.fn(async (_command: string): Promise<number> => 0);
      let lineId = '';
      scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
        if (sent.type === 'execute') { lineId = String(sent.id); return; }
        if (sent.type === 'cancel') {
          process.nextTick(() => {
            ws.emit('message', Buffer.from(JSON.stringify({ type: 'shell', shellId: 's-cancelled', command: 'ls -la', lineId })));
            setTimeout(() => { ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id: lineId, envelopes: [{ status: 'ok', rendered: '' }] }))); }, 5);
          });
        }
      };
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onShell: shell });
      const running: Promise<unknown> = remote.line_execute('!ls -la');
      await new Promise((r) => setTimeout(r, 5));
      expect(remote.line_cancel()).toBe(true);
      await running;
      await new Promise((r) => setTimeout(r, 5));
      expect(shell).not.toHaveBeenCalled();
      expect(reasons('shellError')).toEqual([expect.stringContaining('for a line that is not running here')]);
      // A line in flight when the connection closes: its grants go with it.
      scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
        if (sent.type !== 'execute') return;
        const id = String(sent.id);
        process.nextTick(() => {
          ws.emit('close');
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'shell', shellId: 's-closed', command: 'ls -la', lineId: id })));
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id, envelopes: [{ status: 'ok', rendered: '' }] })));
        });
      };
      // The line ends with the disconnect, and the late request is refused with the fixed answer.
      await expect(remote.line_execute('!ls -la')).rejects.toThrow('disconnected before the line\'s answer was shown');
      await new Promise((r) => setTimeout(r, 5));
      expect(shell).not.toHaveBeenCalled();
      expect(reasons('shellError')).toEqual([expect.stringContaining('for a line that is not running here'), expect.stringContaining('the session has disconnected')]);
    });

    it('two connections with the same numeric line id share no grants', async () => {
      const shellA = jest.fn(async (_command: string): Promise<number> => 0);
      const shellB = jest.fn(async (_command: string): Promise<number> => 0);
      const pending: Array<{ ws: FakeWebSocket; id: string }> = [];
      scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => { if (sent.type === 'execute') pending.push({ ws, id: String(sent.id) }); };
      const a = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onShell: shellA });
      const b = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onShell: shellB });
      const runningA: Promise<unknown> = a.line_execute('!ls -la');
      const runningB: Promise<unknown> = b.line_execute('anything');
      await new Promise((r) => setTimeout(r, 5));
      const [lineA, lineB] = pending;
      expect(lineA?.id).toBe(lineB?.id);
      // The daemon names A's line id to B, with A's command: B's line asked for nothing.
      lineB?.ws.emit('message', Buffer.from(JSON.stringify({ type: 'shell', shellId: 'cross', command: 'ls -la', lineId: lineB.id })));
      await new Promise((r) => setTimeout(r, 5));
      expect(shellB).not.toHaveBeenCalled();
      expect(lineB?.ws.sent.find((one) => one.shellId === 'cross')?.reason).toContain('which the line sent from here did not ask for');
      for (const line of pending) line.ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id: line.id, envelopes: [{ status: 'ok', rendered: '' }] })));
      await Promise.all([runningA, runningB]);
      expect(shellA).not.toHaveBeenCalled();
      a.close();
      b.close();
    });
  });

  describe('everything a line may do here ends with it, at once', () => {
    it('a request in the same burst as the line\'s result, or after its cancel, runs and writes nothing', async () => {
      const shell = jest.fn(async (_command: string): Promise<number> => 0);
      const delivered: string[] = [];
      scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
        if (sent.type !== 'execute') return;
        const id = String(sent.id);
        process.nextTick(() => {
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id, envelopes: [{ status: 'ok', rendered: '' }] })));
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'shell', shellId: 'burst', command: 'ls -la', lineId: id })));
        });
      };
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onShell: shell });
      await remote.line_execute('!ls -la');
      await new Promise((r) => setTimeout(r, 5));
      expect(shell).not.toHaveBeenCalled();
      remote.close();
      // Cancelled: its delivery is refused though the daemon still sends one.
      attachResponse = { ...attachResponse, backend: 'chris' };
      let lineId = '';
      scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
        if (sent.type === 'execute') { lineId = String(sent.id); return; }
        if (sent.type === 'cancel') {
          process.nextTick(() => {
            ws.emit('message', Buffer.from(JSON.stringify({ type: 'deliver', deliverId: 'late', id: lineId, path: '/home/me/scan.dcm', filename: 'scan.dcm', destination: './out', source: '/home/me/scan.dcm' })));
            setTimeout(() => { ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id: lineId, envelopes: [{ status: 'ok', rendered: '' }] }))); }, 5);
          });
        }
      };
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onDeliver: async (request) => { delivered.push(request.filename); return { location: 'x', bytes: 1 }; } });
      const running: Promise<unknown> = remote.line_execute('download /home/me/scan.dcm ./out');
      await new Promise((r) => setTimeout(r, 5));
      remote.line_cancel();
      await running;
      await new Promise((r) => setTimeout(r, 5));
      expect(delivered).toEqual([]);
    });

    it('a line cancelled while it is still being read is never sent', async () => {
      let release: () => void = (): void => undefined;
      readHold = new Promise<void>((resolve) => { release = resolve; });
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token' });
      const running: Promise<unknown> = remote.line_execute('cat x | tr a b');
      await new Promise((r) => setTimeout(r, 5));
      expect(remote.line_cancel()).toBe(true);
      readHold = null;
      release();
      expect(await running).toEqual([]);
      expect(FakeWebSocket.instances[0].sent.filter((one) => one.type === 'execute' || one.type === 'cancel')).toEqual([]);
    });

    it('a hand-over this chell has no terminal for is refused without spending the line\'s grant', async () => {
      const shell = jest.fn(async (_command: string): Promise<number> => 0);
      scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
        if (sent.type !== 'execute') return;
        const id = String(sent.id);
        process.nextTick(() => {
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyStart', ptyId: 'p2', lineId: id, command: 'ls -la' })));
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'shell', shellId: 's2', command: 'ls -la', lineId: id })));
          setTimeout(() => { ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id, envelopes: [{ status: 'ok', rendered: '' }] }))); }, 5);
        });
      };
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onShell: shell });
      await remote.line_execute('!ls -la');
      await new Promise((r) => setTimeout(r, 5));
      const sent = FakeWebSocket.instances[0].sent;
      expect(sent).toContainEqual(expect.objectContaining({ type: 'hostPtyRefuse', ptyId: 'p2', reason: expect.stringContaining('no terminal to hand over') }));
      expect(shell).toHaveBeenCalledWith('ls -la');
    });

    it('a line read after the connection closed is not sent', async () => {
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token' });
      remote.close();
      await expect(remote.line_execute('!ls -la')).rejects.toThrow('the session closed before the line was sent');
      expect(FakeWebSocket.instances[0].sent.some((one) => one.type === 'execute')).toBe(false);
    });

    it('a terminal handed to a line\'s program is this chell\'s again when the line ends, even with no exit from the daemon', async () => {
      const input = Object.assign(new EventEmitter(), { isTTY: true, isRaw: false, setRawMode(mode: boolean): void { input.isRaw = mode; }, resume(): void { /* flowing */ } });
      const output = Object.assign(new EventEmitter(), { isTTY: true, columns: 80, rows: 24, write(): boolean { return true; } });
      let rawDuring: boolean | undefined;
      scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
        if (sent.type !== 'execute') return;
        const id = String(sent.id);
        process.nextTick(() => {
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyStart', ptyId: 'p9', lineId: id, command: 'ls -la' })));
          rawDuring = input.isRaw;
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id, envelopes: [{ status: 'ok', rendered: '' }] })));
        });
      };
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', terminal: { input, output, term: 'xterm' } });
      await remote.line_execute('!ls -la');
      expect(rawDuring).toBe(true);
      expect(input.isRaw).toBe(false);
    });
  });

  it('reads a line\'s pipelines by the words the session said it runs, and by none when it said none', async () => {
    hostReads.length = 0;
    scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
      if (sent.type !== 'execute') return;
      process.nextTick(() => { ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id: String(sent.id), envelopes: [{ status: 'ok', rendered: '' }] }))); });
    };
    attachResponse = { ...attachResponse, engineCommands: ['cat', 'grep'] };
    remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token' });
    await remote.line_execute('cat x | tr a b');
    const said = hostReads[0]?.engineRuns as unknown as ((word: string) => string) | undefined;
    expect(said?.('grep')).toBe('engine');
    expect(said?.('tr')).toBe('unknown');
    // A word this chell knows as the engine's, left off the session's list, is not known either way: never granted.
    expect(said?.('wc')).toBe('unknown');
    remote.close();
    attachResponse = { ...attachResponse, engineCommands: undefined };
    remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token' });
    await remote.line_execute('cat x | tr a b');
    expect(hostReads[1]?.engineRuns).toBeNull();
  });

  describe('what no grant covers is put to the person, and runs on their word', () => {
    /** A question double: answers from a list; a question with no answer waits until withdrawn. */
    const consent_make = (answers: string[]) => {
      const questions: string[] = [];
      const onConsent = async (question: string, signal: AbortSignal): Promise<string> => {
        questions.push(question);
        const answer: string | undefined = answers.shift();
        if (answer !== undefined) return answer;
        return new Promise<string>((_resolve, reject) => { signal.addEventListener('abort', () => { reject(new Error('withdrawn')); }); });
      };
      return { onConsent, questions };
    };
    /** A daemon that, per line, sends the shell requests `commands(line)` names, one after another, then the result. */
    const shells_play = (commands: (line: string) => string[]): void => {
      scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
        if (sent.type !== 'execute') return;
        const id = String(sent.id);
        process.nextTick(() => {
          commands(String(sent.line)).forEach((command: string, at: number) => {
            ws.emit('message', Buffer.from(JSON.stringify({ type: 'shell', shellId: `${id}-${String(at)}`, command, lineId: id })));
          });
          setTimeout(() => { ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id, envelopes: [{ status: 'ok', rendered: '' }] }))); }, 30);
        });
      };
    };

    it('a hand-over held behind another line\'s question is cancelled by its program\'s end, while its line runs on', async () => {
      const input = Object.assign(new EventEmitter(), { isTTY: true, isRaw: false, setRawMode(mode: boolean): void { input.isRaw = mode; }, resume(): void { /* flowing */ } });
      const output = Object.assign(new EventEmitter(), { isTTY: true, columns: 120, rows: 40, write(): boolean { return true; } });
      let answer_give: ((typed: string) => void) | null = null;
      const onConsent = (_question: string): Promise<string> => new Promise<string>((resolve) => { answer_give = resolve; });
      let raws: number = 0;
      const setRaw = input.setRawMode.bind(input);
      input.setRawMode = (mode: boolean): void => { if (mode) raws += 1; setRaw(mode); };
      scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
        if (sent.type !== 'execute') return;
        const id = String(sent.id);
        process.nextTick(() => {
          if (sent.line === 'play build.sh') {
            ws.emit('message', Buffer.from(JSON.stringify({ type: 'shell', shellId: `${id}-0`, command: 'make', lineId: id })));
            setTimeout(() => { ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id, envelopes: [{ status: 'ok', rendered: '' }] }))); }, 60);
            return;
          }
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyStart', ptyId: 'p2', lineId: id, command: 'tty; read x' })));
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyExit', ptyId: 'p2', code: 0 })));
          setTimeout(() => { ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id, envelopes: [{ status: 'ok', rendered: '' }] }))); }, 80);
        });
      };
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onShell: async (): Promise<number> => 0, consentAsk: onConsent, terminal: { input, output, term: 'xterm' } });
      const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1] as FakeWebSocket;
      const first: Promise<unknown> = remote.line_execute('play build.sh');
      await new Promise((r) => setTimeout(r, 15));
      const second: Promise<unknown> = remote.line_execute('!tty; read x');
      await new Promise((r) => setTimeout(r, 20));
      // The second line is still running when the question closes and the held hand-over is handled.
      (answer_give as unknown as (typed: string) => void)('n');
      await Promise.all([first, second]);
      expect(raws).toBe(0);
      expect(ws.sent.find((one) => one.type === 'hostPtyRefuse' && one.ptyId === 'p2')?.reason).toContain('ended before it was handed the terminal');
    });

    /** A terminal double that records what is drawn on it and how often raw mode is entered. */
    const terminal_make = () => {
      const written: string[] = [];
      const state: { raws: number } = { raws: 0 };
      const input = Object.assign(new EventEmitter(), { isTTY: true, isRaw: false, setRawMode(mode: boolean): void { if (mode) state.raws += 1; input.isRaw = mode; }, resume(): void { /* flowing */ } });
      const output = Object.assign(new EventEmitter(), { isTTY: true, columns: 120, rows: 40, write(chunk: string): boolean { written.push(chunk); return true; } });
      return { terminal: { input, output, term: 'xterm' }, written, state };
    };

    it('a hand-over the session sends malformed claims nothing: a valid one with the same id is handed over', async () => {
      const { terminal, written, state } = terminal_make();
      scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
        if (sent.type !== 'execute') return;
        const id = String(sent.id);
        process.nextTick(() => {
          // Rejected by the parser (this file's stand-in rejects what is marked malformed).
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyStart', ptyId: 'p9', lineId: id, command: 'tty; read x', __malformed: true })));
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyStart', ptyId: 'p9', lineId: id, command: 'tty; read x' })));
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyData', ptyId: 'p9', data: 'drawn' })));
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyExit', ptyId: 'p9', code: 0 })));
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id, envelopes: [{ status: 'ok', rendered: '' }] })));
        });
      };
      const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onShell: async (): Promise<number> => 0, terminal });
      await remote.line_execute('!tty; read x');
      errors.mockRestore();
      expect(state.raws).toBe(1);
      expect(written).toEqual(['drawn']);
      expect((FakeWebSocket.instances[FakeWebSocket.instances.length - 1] as FakeWebSocket).sent.filter((one) => one.type === 'hostPtyRefuse')).toEqual([]);
    });

    it('a hand-over refused at the hold\'s bound stays answered: sent again, it is refused again', async () => {
      const { terminal } = terminal_make();
      let answer_give: ((typed: string) => void) | null = null;
      const onConsent = (_question: string): Promise<string> => new Promise<string>((resolve) => { answer_give = resolve; });
      shells_play((line: string) => (line === 'play build.sh' ? ['make'] : []));
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onShell: async (): Promise<number> => 0, consentAsk: onConsent, terminal });
      const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1] as FakeWebSocket;
      const running: Promise<unknown> = remote.line_execute('play build.sh');
      await new Promise((r) => setTimeout(r, 10));
      // The hold filled to just short of its bound, so the hand-over is the one past it.
      ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyData', ptyId: 'none', data: 'x'.repeat(1024 * 1024 - 60) })));
      const lineId = String(ws.sent.find((one) => one.type === 'execute')?.id);
      ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyStart', ptyId: 'p8', lineId, command: 'vi' })));
      (answer_give as unknown as (typed: string) => void)('n');
      await running;
      ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyStart', ptyId: 'p8', lineId, command: 'vi' })));
      const refusals = ws.sent.filter((one) => one.type === 'hostPtyRefuse' && one.ptyId === 'p8').map((one) => String(one.reason));
      expect(refusals).toEqual([expect.stringContaining('answering another question'), expect.stringContaining('again')]);
    });

    it('what a program writes while its hand-over waits for the person is shown, in order, once it is handed over', async () => {
      const { terminal, written, state } = terminal_make();
      let answer_give: ((typed: string) => void) | null = null;
      const onConsent = (_question: string): Promise<string> => new Promise<string>((resolve) => { answer_give = resolve; });
      scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
        if (sent.type !== 'execute') return;
        const id = String(sent.id);
        process.nextTick(() => {
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyStart', ptyId: 'p1', lineId: id, command: 'nvim notes' })));
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyData', ptyId: 'p1', data: 'SCREEN ' })));
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyData', ptyId: 'p1', data: 'PROMPT' })));
          setTimeout(() => {
            ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyExit', ptyId: 'p1', code: 0 })));
            ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id, envelopes: [{ status: 'ok', rendered: '' }] })));
          }, 40);
        });
      };
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onShell: async (): Promise<number> => 0, consentAsk: onConsent, terminal });
      const running: Promise<unknown> = remote.line_execute('play notes.sh');
      await new Promise((r) => setTimeout(r, 15));
      expect(written).toEqual([]);
      (answer_give as unknown as (typed: string) => void)('y');
      await running;
      expect(state.raws).toBe(1);
      expect(written).toEqual(['SCREEN ', 'PROMPT']);
    });

    /** A daemon that asks a host command for `play build.sh` and otherwise waits; results are sent by the test. */
    const asksThenWaits = (ids: string[]) => (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
      if (sent.type !== 'execute') return;
      const id = String(sent.id);
      ids.push(id);
      if (sent.line === 'play build.sh') process.nextTick(() => { ws.emit('message', Buffer.from(JSON.stringify({ type: 'shell', shellId: `${id}-0`, command: 'make', lineId: id }))); });
    };
    const result_send = (ws: FakeWebSocket, id: string): void => { ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id, envelopes: [{ status: 'ok', rendered: '' }] }))); };

    it('a hand-over is bound to its line when it arrives: a line that starts running while it is held does not get it', async () => {
      const { terminal, state } = terminal_make();
      let answer_give: ((typed: string) => void) | null = null;
      const onConsent = (_question: string): Promise<string> => new Promise<string>((resolve) => { answer_give = resolve; });
      const ids: string[] = [];
      scenario = asksThenWaits(ids);
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onShell: async (): Promise<number> => 0, consentAsk: onConsent, terminal });
      const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1] as FakeWebSocket;
      const first: Promise<unknown> = remote.line_execute('play build.sh');
      await new Promise((r) => setTimeout(r, 10));
      // Named for the next line, before that line is sent.
      const next: string = String(Number(ids[0]) + 1);
      ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyStart', ptyId: 'early', lineId: next, command: 'tty; read x' })));
      const second: Promise<unknown> = remote.line_execute('!tty; read x');
      await new Promise((r) => setTimeout(r, 10));
      expect(ids[1]).toBe(next);
      (answer_give as unknown as (typed: string) => void)('n');
      await new Promise((r) => setTimeout(r, 10));
      result_send(ws, ids[0] as string);
      result_send(ws, next);
      await Promise.all([first, second]);
      expect(state.raws).toBe(0);
      expect(ws.sent.find((one) => one.type === 'hostPtyRefuse' && one.ptyId === 'early')?.reason).toContain('not running here');
    });

    it('a hand-over that names no line is refused when it arrives while more than one line runs', async () => {
      const { terminal, state } = terminal_make();
      const ids: string[] = [];
      scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => { if (sent.type === 'execute') ids.push(String(sent.id)); };
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onShell: async (): Promise<number> => 0, terminal });
      const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1] as FakeWebSocket;
      const both: Array<Promise<unknown>> = [remote.line_execute('!tty; read x'), remote.line_execute('pwd')];
      await new Promise((r) => setTimeout(r, 10));
      ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyStart', ptyId: 'legacy', command: 'tty; read x' })));
      for (const id of ids) result_send(ws, id);
      await Promise.all(both);
      expect(state.raws).toBe(0);
      expect(ws.sent.find((one) => one.type === 'hostPtyRefuse' && one.ptyId === 'legacy')?.reason).toContain('not exactly one line is running');
    });

    it('a malformed hand-over at the hold\'s bound does not cancel a valid one already received with the same id', async () => {
      const { terminal, written, state } = terminal_make();
      let answer_give: ((typed: string) => void) | null = null;
      const onConsent = (_question: string): Promise<string> => new Promise<string>((resolve) => { answer_give = resolve; });
      const ids: string[] = [];
      scenario = asksThenWaits(ids);
      const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onShell: async (): Promise<number> => 0, consentAsk: onConsent, terminal });
      const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1] as FakeWebSocket;
      const first: Promise<unknown> = remote.line_execute('play build.sh');
      const second: Promise<unknown> = remote.line_execute('!tty; read x');
      await new Promise((r) => setTimeout(r, 10));
      const line: string = ids[1] as string;
      ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyStart', ptyId: 'p7', lineId: line, command: 'tty; read x' })));
      ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyData', ptyId: 'p7', data: 'EARLY' })));
      ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyData', ptyId: 'none', data: 'x'.repeat(1024 * 1024 - 200) })));
      ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyStart', ptyId: 'p7', lineId: line, command: 'tty; read x', __malformed: true })));
      (answer_give as unknown as (typed: string) => void)('n');
      await new Promise((r) => setTimeout(r, 10));
      expect(state.raws).toBe(1);
      expect(written).toEqual(['EARLY']);
      ws.emit('message', Buffer.from(JSON.stringify({ type: 'hostPtyExit', ptyId: 'p7', code: 0 })));
      for (const id of ids) result_send(ws, id);
      await Promise.all([first, second]);
      errors.mockRestore();
      expect(ws.sent.filter((one) => one.type === 'hostPtyRefuse')).toEqual([]);
    });

    it('a line waiting when the connection closes ends with the disconnect: its result or error is not shown, and a late delivery is refused unlooked-at', async () => {
      const shown: string[] = [];
      const recording = { data_write: (text: string): void => { shown.push(text); }, err_write: (text: string): void => { shown.push(text); }, status_write: (): void => undefined, progress_write: (): void => undefined };
      const ids: string[] = [];
      scenario = (_ws: FakeWebSocket, sent: Record<string, unknown>): void => { if (sent.type === 'execute') ids.push(String(sent.id)); };
      const onDeliver = jest.fn(async () => ({ location: 'x', bytes: 1 }));
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onDeliver });
      const { sink_set: sinkInstall } = await import('@fnndsc/brasa');
      sinkInstall(recording as never);
      const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1] as FakeWebSocket;
      const answered: Promise<unknown> = remote.line_execute('pwd');
      const failed: Promise<unknown> = remote.line_execute('ls');
      await new Promise((r) => setTimeout(r, 10));
      remote.close();
      ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id: ids[0], envelopes: [{ status: 'ok', rendered: 'REMOTE RESULT' }] })));
      ws.emit('message', Buffer.from(JSON.stringify({ type: 'error', id: ids[1], reason: 'REMOTE ERROR' })));
      ws.emit('message', Buffer.from(JSON.stringify({ type: 'deliver', deliverId: 'late', path: '/x/a.txt', filename: 'a.txt', destination: '/etc', lineId: ids[0] })));
      await expect(answered).rejects.toThrow('disconnected');
      await expect(failed).rejects.toThrow('disconnected');
      expect(shown).toEqual([]);
      expect(onDeliver).not.toHaveBeenCalled();
      expect(ws.sent.find((one) => one.type === 'deliverError' && one.deliverId === 'late')?.reason).toBe('refused: the session has disconnected; nothing was run or written here');
    });

    it('from the moment it closes, a connection shows nothing more: no output, no session broadcast, no note', async () => {
      const shown: string[] = [];
      const recording = { data_write: (text: string): void => { shown.push(text); }, err_write: (text: string): void => { shown.push(text); }, status_write: (): void => undefined, progress_write: (): void => undefined };
      const onSession = jest.fn();
      const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onSession });
      const { sink_set: sinkInstall } = await import('@fnndsc/brasa');
      sinkInstall(recording as never);
      const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1] as FakeWebSocket;
      ws.emit('message', Buffer.from(JSON.stringify({ type: 'output', channel: 'data', chunk: 'before' })));
      remote.close();
      ws.emit('message', Buffer.from(JSON.stringify({ type: 'output', channel: 'data', chunk: 'after' })));
      ws.emit('message', Buffer.from(JSON.stringify({ type: 'session', surface: 'abcdef', envelope: { status: 'ok', rendered: 'late' } })));
      ws.emit('message', Buffer.from(JSON.stringify({ type: 'consoleNote', text: 'late note' })));
      ws.emit('message', Buffer.from(JSON.stringify({ type: 'from-the-future' })));
      await new Promise((r) => setTimeout(r, 10));
      const notes: string[] = errors.mock.calls.map((call) => String(call[0]));
      const printed: string[] = stdout.mock.calls.map((call) => String(call[0]));
      errors.mockRestore();
      stdout.mockRestore();
      expect(shown).toEqual(['before']);
      expect(onSession).not.toHaveBeenCalled();
      expect(printed.join('')).not.toContain('late note');
      expect(notes.join('')).not.toContain('from-the-future');
    });

    it('a line that streams and then fails leaves nothing remembered; an overlong unknown type is kept and shown cut and quoted', async () => {
      const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
      scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
        if (sent.type !== 'execute') return;
        const id = String(sent.id);
        process.nextTick(() => {
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'output', channel: 'data', chunk: 'partial', id })));
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'error', id, reason: 'the line failed' })));
        });
      };
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token' });
      await expect(remote.line_execute('ls')).rejects.toThrow('the line failed');
      expect((Reflect.get(remote, 'liveEnvelopeChannels') as Map<string, unknown>).size).toBe(0);
      const ws = FakeWebSocket.instances[FakeWebSocket.instances.length - 1] as FakeWebSocket;
      // (This file's stand-in parser rejects what is marked malformed, as the real one rejects an unknown type.)
      ws.emit('message', Buffer.from(JSON.stringify({ type: `future\u001b[2J${'x'.repeat(100_000)}`, __malformed: true })));
      await new Promise((r) => setTimeout(r, 0));
      const seen = Reflect.get(remote, 'unknownTypesSeen') as Set<string>;
      expect(seen.size).toBe(1);
      expect([...seen].every((one: string) => one.length <= 65)).toBe(true);
      const note: string = String(errors.mock.calls.at(-1)?.[0]);
      errors.mockRestore();
      expect(note.length).toBeLessThan(300);
      expect(note).toContain('\\u{1b}[2J');
      expect(note).not.toContain('\u001b[2J');
    });

    it('a failed line is shown only once an open question closes', async () => {
      let answer_give: ((typed: string) => void) | null = null;
      const onConsent = (_question: string): Promise<string> => new Promise<string>((resolve) => { answer_give = resolve; });
      scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
        if (sent.type !== 'execute') return;
        const id = String(sent.id);
        process.nextTick(() => {
          if (sent.line === 'boom') {
            ws.emit('message', Buffer.from(JSON.stringify({ type: 'error', id, reason: 'the line failed' })));
            return;
          }
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'shell', shellId: `${id}-0`, command: 'make', lineId: id })));
          setTimeout(() => { ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id, envelopes: [{ status: 'ok', rendered: '' }] }))); }, 80);
        });
      };
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onShell: async (): Promise<number> => 0, consentAsk: onConsent });
      const asking: Promise<unknown> = remote.line_execute('play build.sh');
      await new Promise((r) => setTimeout(r, 20));
      let failed: string | null = null;
      const failing: Promise<void> = remote.line_execute('boom').then(() => undefined, (error: Error) => { failed = error.message; });
      await new Promise((r) => setTimeout(r, 30));
      expect(failed).toBeNull();
      (answer_give as unknown as (typed: string) => void)('n');
      await failing;
      expect(failed).toContain('the line failed');
      await asking;
    });

    it('a closed connection withdraws the session\'s prompt, open or waiting, and answers neither', async () => {
      const signals: AbortSignal[] = [];
      const onPrompt = (_message: string, _hidden: boolean, signal?: AbortSignal): Promise<string> => new Promise<string>((_resolve, reject) => {
        if (signal !== undefined) signals.push(signal);
        signal?.addEventListener('abort', () => { reject(new Error('the question was withdrawn')); });
      });
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onPrompt });
      const ws: FakeWebSocket = FakeWebSocket.instances[FakeWebSocket.instances.length - 1] as FakeWebSocket;
      ws.emit('message', Buffer.from(JSON.stringify({ type: 'prompt', promptId: 'q1', message: 'Name:', hidden: false })));
      ws.emit('message', Buffer.from(JSON.stringify({ type: 'prompt', promptId: 'q2', message: 'Password:', hidden: true })));
      await new Promise((r) => setTimeout(r, 10));
      expect(signals).toHaveLength(1);
      remote.close();
      await new Promise((r) => setTimeout(r, 10));
      expect(signals[0]?.aborted).toBe(true);
      expect(signals).toHaveLength(1);
      expect(ws.sent.filter((one) => one.type === 'promptAnswer' || one.type === 'promptError')).toEqual([]);
    });

    it('a host step after && runs on yes, once; the line\'s other requests are asked again, and none of the next line\'s are remembered', async () => {
      const shell = jest.fn(async (_command: string): Promise<number> => 0);
      const { onConsent, questions } = consent_make(['y', 'n']);
      shells_play((line: string) => (line === 'ls && !echo listed' ? ['echo listed', 'rm -rf x'] : []));
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onShell: shell, consentAsk: onConsent });
      await remote.line_execute('ls && !echo listed');
      expect(shell.mock.calls.map((call) => call[0])).toEqual(['echo listed']);
      expect(questions).toHaveLength(2);
      expect(questions[0]).toContain('run the host command "echo listed" on this machine');
      expect(questions[0]).toContain('while running "ls && !echo listed"');
    });

    it('a script with two host steps completes under l with one question; the next line asks afresh', async () => {
      const shell = jest.fn(async (_command: string): Promise<number> => 0);
      const { onConsent, questions } = consent_make(['l', 'n']);
      shells_play((line: string) => (line === 'play build.sh' ? ['make', 'make install'] : line === 'play again.sh' ? ['make'] : []));
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onShell: shell, consentAsk: onConsent });
      await remote.line_execute('play build.sh');
      expect(shell.mock.calls.map((call) => call[0])).toEqual(['make', 'make install']);
      expect(questions).toHaveLength(1);
      await remote.line_execute('play again.sh');
      expect(shell).toHaveBeenCalledTimes(2);
      expect(questions).toHaveLength(2);
    });

    it('a branch the session skips asks nothing; with no terminal nothing is asked and the request is refused', async () => {
      const shell = jest.fn(async (_command: string): Promise<number> => 0);
      const { onConsent, questions } = consent_make([]);
      shells_play(() => []);
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onShell: shell, consentAsk: onConsent });
      await remote.line_execute('false && !echo never');
      expect(questions).toEqual([]);
      remote.close();
      shells_play((line: string) => (line === 'ls && !echo listed' ? ['echo listed'] : []));
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onShell: shell });
      await remote.line_execute('ls && !echo listed');
      expect(shell).not.toHaveBeenCalled();
      expect(FakeWebSocket.instances[FakeWebSocket.instances.length - 1]?.sent.find((one) => one.type === 'shellError')?.reason).toContain('which the line sent from here did not ask for');
    });

    it('--allow-host-requests runs a pending line\'s requests without asking, off a terminal too; a replayed request id is still refused', async () => {
      const shell = jest.fn(async (_command: string): Promise<number> => 0);
      scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
        if (sent.type !== 'execute') return;
        const id = String(sent.id);
        process.nextTick(() => {
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'shell', shellId: 'same', command: 'make', lineId: id })));
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'shell', shellId: 'same', command: 'make', lineId: id })));
          setTimeout(() => { ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id, envelopes: [{ status: 'ok', rendered: '' }] }))); }, 20);
        });
      };
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onShell: shell, allowHostRequests: true });
      await remote.line_execute('play build.sh');
      expect(shell).toHaveBeenCalledTimes(1);
      expect(FakeWebSocket.instances[0].sent.find((one) => one.type === 'shellError')?.reason).toContain('sent request "same" again');
    });

    it('allow all lasts until the connection closes; a new connection asks again', async () => {
      const shell = jest.fn(async (_command: string): Promise<number> => 0);
      const { onConsent, questions } = consent_make(['allow all', 'n']);
      shells_play((line: string) => (line.startsWith('play') ? ['make'] : []));
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onShell: shell, consentAsk: onConsent });
      await remote.line_execute('play one.sh');
      await remote.line_execute('play two.sh');
      expect(shell).toHaveBeenCalledTimes(2);
      expect(questions).toHaveLength(1);
      remote.close();
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onShell: shell, consentAsk: onConsent });
      await remote.line_execute('play three.sh');
      expect(shell).toHaveBeenCalledTimes(2);
      expect(questions).toHaveLength(2);
    });

    it('while a question is open the session\'s output waits, and its line\'s end withdraws the question', async () => {
      const shell = jest.fn(async (_command: string): Promise<number> => 0);
      const { onConsent, questions } = consent_make([]);
      let shownWhileOpen: number = -1;
      scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
        if (sent.type !== 'execute') return;
        const id = String(sent.id);
        process.nextTick(() => {
          ws.emit('message', Buffer.from(JSON.stringify({ type: 'shell', shellId: 'q', command: 'make', lineId: id })));
          setTimeout(() => {
            ws.emit('message', Buffer.from(JSON.stringify({ type: 'output', id, channel: 'data', chunk: 'FAKE PROMPT: Allow? y\n' })));
            setTimeout(() => {
              shownWhileOpen = data.length;
              ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', id, envelopes: [{ status: 'ok', rendered: '' }] })));
            }, 10);
          }, 10);
        });
      };
      remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token', onShell: shell, consentAsk: onConsent });
      remote.sink_install({ data_write: (chunk: string): void => { data.push(chunk); }, err_write: (): void => undefined, status_write: (): void => undefined, progress_write: (): void => undefined } as unknown as OutputSink);
      await remote.line_execute('play build.sh');
      await new Promise((r) => setTimeout(r, 10));
      expect(questions).toHaveLength(1);
      expect(shownWhileOpen).toBe(0);
      expect(shell).not.toHaveBeenCalled();
      expect(data.join('')).toContain('FAKE PROMPT');
      expect(FakeWebSocket.instances[0].sent.find((one) => one.type === 'shellError')?.reason).toContain('did not ask for');
    });
  });

  it('returns a pipe error when the local segment fails', async () => {
    scenario = (ws: FakeWebSocket, sent: Record<string, unknown>): void => {
      const id: string = String(sent.id);
      process.nextTick(() => {
        ws.emit('message', Buffer.from(JSON.stringify({
          type: 'pipe',
          pipeId: 'pipe1',
          command: 'signalflow',
          input: Buffer.from('pipeline: test').toString('base64'),
          lineId: id,
        })));
        setTimeout(() => {
          ws.emit('message', Buffer.from(JSON.stringify({
          type: 'result',
          id,
          envelopes: [{ status: 'error', rendered: '' }],
        })));
        }, 10);
      });
    };

    remote = await RemoteEngine.connect({
      url: 'ws://127.0.0.1:1',
      token: 'token',
      onPipe: async (): Promise<Buffer> => {
        throw new Error("Command 'signalflow' exited with code 1");
      },
    });
    await remote.line_execute('pipeline --signalflow | signalflow');
    await new Promise<void>((resolve: () => void): void => process.nextTick(resolve));

    expect(FakeWebSocket.instances[0].sent).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'pipeError',
        pipeId: 'pipe1',
        reason: "Command 'signalflow' exited with code 1",
      }),
    ]));
  });

  it('rejects attach errors', async () => {
    attachResponse = { type: 'error', reason: 'invalid token' };

    await expect(RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'bad' }))
      .rejects.toThrow('attach refused: invalid token');
  });

  it('skips unknown daemon message types quietly, noting each once', async () => {
    remote = await RemoteEngine.connect({ url: 'ws://127.0.0.1:1', token: 'token' });
    const ws: FakeWebSocket = FakeWebSocket.instances[0];
    const spy = jest.spyOn(console, 'error').mockImplementation(() => { /* captured */ });

    // A newer daemon's message type: skipped, with one dim notice — not a
    // warning per arrival (the heartbeat case: one per second, mid-input).
    ws.emit('message', Buffer.from(JSON.stringify({ type: 'from-the-future' })));
    ws.emit('message', Buffer.from(JSON.stringify({ type: 'from-the-future' })));
    // Notes are shown once no question is open (here, at once: after the current turn).
    await new Promise((r) => setTimeout(r, 0));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(String(spy.mock.calls[0]?.[0])).toContain('from-the-future');

    // A malformed message of a KNOWN type is real drift: still loud.
    ws.emit('message', Buffer.from(JSON.stringify({ type: 'result', __malformed: true })));
    await new Promise((r) => setTimeout(r, 0));
    expect(spy).toHaveBeenCalledTimes(2);
    expect(String(spy.mock.calls[1]?.[0])).toContain('Ignoring invalid message from calypso');

    // Dispatch of promptline (absolute and relative cwd), event, closing, consoleNote, and uncorrelated error.
    const closingCauses: string[] = [];
    remote.close();
    remote = await RemoteEngine.connect({
      url: 'ws://127.0.0.1:1',
      token: 'token',
      onClosing: (cause: string): void => { closingCauses.push(cause); },
    });
    const ws2: FakeWebSocket = FakeWebSocket.instances[1];
    const eventsSeen: Array<[string, unknown]> = [];
    remote.sink_install({
      data_write: (): void => undefined,
      err_write: (): void => undefined,
      status_write: (): void => undefined,
      progress_write: (): void => undefined,
      event_write: (kind: string, payload: unknown): void => { eventsSeen.push([kind, payload]); },
    } as unknown as OutputSink);
    const baseContext = {
      user: 'chris',
      uri: 'https://cube/',
      cwd: '/home/chris',
      pacsserver: null,
      physicalMode: false,
      terminalWidth: 80,
      lastExitCode: 0,
      lastCommandDurationMs: 0,
      p10kSegments: { pacs: false, time: false, duration: false, status: false },
    };
    ws2.emit('message', Buffer.from(JSON.stringify({ type: 'promptline', context: baseContext })));
    ws2.emit('message', Buffer.from(JSON.stringify({ type: 'promptline', context: { ...baseContext, cwd: 'relative/path' } })));
    ws2.emit('message', Buffer.from(JSON.stringify({ type: 'event', kind: 'custom', data: { ok: true } })));
    ws2.emit('message', Buffer.from(JSON.stringify({ type: 'closing', cause: 'restart' })));
    ws2.emit('message', Buffer.from(JSON.stringify({ type: 'consoleNote', text: 'note without newline' })));
    ws2.emit('message', Buffer.from(JSON.stringify({ type: 'consoleNote', text: 'note with newline\n' })));
    ws2.emit('message', Buffer.from(JSON.stringify({ type: 'error', reason: 'uncorrelated' })));
    expect(eventsSeen).toEqual([['custom', { ok: true }]]);
    expect(closingCauses).toEqual(['restart']);

    spy.mockRestore();
  });
});
