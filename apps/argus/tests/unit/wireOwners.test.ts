/**
 * @jest-environment jsdom
 */
/**
 * @file What three of the host's wires do, end to end: a question the
 * session puts to the surface is asked and answered (or refused) over the
 * wire; a pane's drawer opens, splits, moves and closes, and a browser's
 * and a graph's children act; a node overlay opens over a graph, walks,
 * shows a file, steps back and leaves.
 */
import { describe, it, expect, beforeEach } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { CONTRACT_VERSION } from '@fnndsc/menu';

globalThis.ResizeObserver = class {
  observe(): void { /* nothing is laid out here */ }
  unobserve(): void { /* nothing is laid out here */ }
  disconnect(): void { /* nothing is laid out here */ }
} as unknown as typeof ResizeObserver;

const { ArgusClient } = await import('../../src/calypso/client.js');
const { paneChrome_wire } = await import('../../src/app/paneChrome.js');
const { nodeOverlay_wire } = await import('../../src/app/nodeOverlay.js');

/** A socket the test drives: it records what the client sends. */
class FakeSocket {
  public static last: FakeSocket | null = null;
  public sent: Array<Record<string, unknown>> = [];
  public onopen: (() => void) | null = null;
  public onmessage: ((event: { data: string }) => void) | null = null;
  public onerror: (() => void) | null = null;
  public onclose: (() => void) | null = null;

  constructor(_url: string) {
    FakeSocket.last = this;
    queueMicrotask((): void => this.onopen?.());
  }

  public send(text: string): void {
    this.sent.push(JSON.parse(text) as Record<string, unknown>);
  }

  public close(): void { /* nothing to release */ }

  public deliver(message: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

/** Attaches a client over the fake socket with the given handlers. */
async function client_attach(handlers: Record<string, unknown>): Promise<{ socket: FakeSocket; client: InstanceType<typeof ArgusClient> }> {
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeSocket;
  const attaching = ArgusClient.session_attach('ws://test', 'token', handlers as never);
  await Promise.resolve();
  const socket: FakeSocket = FakeSocket.last as FakeSocket;
  socket.deliver({ type: 'attached', session: 's', protocolVersion: CONTRACT_VERSION });
  const { client } = await attaching;
  socket.sent = [];
  return { socket, client };
}

/** Lets every pending promise settle. */
async function settled(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe('what the session sends the surface', () => {
  beforeEach((): void => { FakeSocket.last = null; document.body.replaceChildren(); });

  it('a question is refused with no way to ask, answered, abandoned, or failed, each in its own words', async () => {
    const bare = await client_attach({});
    bare.socket.deliver({ type: 'prompt', promptId: 'p0', message: 'Name? ', hidden: false });
    expect(bare.socket.sent).toEqual([{ type: 'promptError', promptId: 'p0', reason: 'this surface has no way to ask' }]);

    const answers: Array<string | null | Error> = ['ada', null, new Error('the pane went away')];
    const asked: unknown[] = [];
    const { socket } = await client_attach({
      ask_receive: (request: unknown): Promise<string | null> => {
        asked.push(request);
        const next = answers.shift();
        return next instanceof Error ? Promise.reject(next) : Promise.resolve(next ?? null);
      },
    });
    for (const id of ['p1', 'p2', 'p3']) {
      socket.deliver({ type: 'prompt', promptId: id, message: 'Name? ', hidden: false });
      await settled();
    }
    expect(asked.length).toBe(3);
    expect(socket.sent).toEqual([
      { type: 'promptAnswer', promptId: 'p1', answer: 'ada' },
      { type: 'promptError', promptId: 'p2', reason: 'the operator abandoned the question' },
      { type: 'promptError', promptId: 'p3', reason: 'the pane went away' },
    ]);
  });

  it('a line\'s result, output, completion, refusal and session envelopes each reach their own handler', async () => {
    const heard: string[] = [];
    const { socket, client } = await client_attach({
      envelope_observe: (envelope: { rendered: string }): void => { heard.push(`observe ${envelope.rendered}`); },
      output_receive: (channel: string, chunk: string): void => { heard.push(`output ${channel} ${chunk}`); },
      ambient_receive: (envelope: { rendered: string }): void => { heard.push(`ambient ${envelope.rendered}`); },
      session_receive: (surface: string, envelope: { rendered: string }): void => { heard.push(`session ${surface} ${envelope.rendered}`); },
      numbered_receive: (...args: unknown[]): void => { heard.push(`numbered ${JSON.stringify(args)}`); },
    });
    const running = client.line_execute('ls', { silent: false });
    const sentLine = socket.sent.find((m) => m['type'] === 'execute') as { id: string };
    socket.deliver({ type: 'output', id: sentLine.id, channel: 'data', chunk: 'a\n' });
    socket.deliver({ type: 'result', id: sentLine.id, envelopes: [{ status: 'ok', rendered: 'a' }] });
    const outcome = await running;
    expect(outcome.liveChannels.has('data')).toBe(true);

    const quiet = client.line_execute('pwd', { silent: true, observe: false });
    const quietLine = socket.sent.filter((m) => m['type'] === 'execute')[1] as { id: string };
    socket.deliver({ type: 'output', id: quietLine.id, channel: 'data', chunk: 'q\n' });
    socket.deliver({ type: 'result', id: quietLine.id, envelopes: [{ status: 'ok', rendered: 'q' }] });
    await quiet;

    const refused = client.line_execute('bad', {});
    const badLine = socket.sent.filter((m) => m['type'] === 'execute')[2] as { id: string };
    socket.deliver({ type: 'error', id: badLine.id, reason: 'no such verb' });
    await expect(refused).rejects.toThrow('no such verb');

    socket.deliver({ type: 'session', surface: 'daemon', envelope: { status: 'ok', rendered: 'tick' } });
    socket.deliver({ type: 'session', surface: 'other', envelope: { status: 'ok', rendered: 'there' } });
    expect(heard).toEqual(['output data a\n', 'observe a', 'ambient tick', 'session other there', 'observe there']);
  });
});

/** A pane's mount as the template stamps it: a handle, a drawer with its controls, a browser's frame verbs. */
function chromeMount_make(): HTMLElement {
  const mount: HTMLElement = document.createElement('section');
  mount.innerHTML = [
    '<div class="pane-handle">HANDLE</div>',
    '<div class="pane-drawer" hidden>',
    '<div class="drawer-binding"></div>',
    '<button class="drawer-bind drawer-bind-selected" data-bind="unlinked">UNLINKED</button>',
    '<button class="drawer-bind" data-bind="fs">FS</button>',
    '<button class="drawer-bind" data-bind="viewer">VIEWER</button>',
    '<button class="drawer-mode drawer-mode-selected" data-mode="split">SPLIT</button>',
    '<button class="drawer-mode" data-mode="move">MOVE</button>',
    '<button data-split="col" data-place="after" title="right">R</button>',
    '<button data-split="row" data-place="before" title="above">A</button>',
    '<button class="drawer-zoom" title="zoom">ZOOM</button>',
    '<button class="drawer-close" title="close">CLOSE</button>',
    '<div class="drawer-children"></div>',
    '</div>',
    '<button class="files-home">HOME</button><button class="files-back">BACK</button>',
    '<button class="files-mkdir">MKDIR</button><button class="files-refresh">REFRESH</button>',
  ].join('');
  document.body.append(mount);
  return mount;
}

describe('a pane\'s chrome', () => {
  beforeEach((): void => { document.body.replaceChildren(); });

  it('opens its drawer, splits by the binding chosen, moves, closes, and a browser\'s and a graph\'s children act', () => {
    const did: string[] = [];
    let following: boolean = true;
    let synced: (() => void) | null = null;
    const context = {
      layout: {
        move_possible: (_id: string, side: string): boolean => side !== 'above',
        leaf_close: (id: string): boolean => { did.push(`leaf_close ${id}`); return true; },
      },
      panels: {
        get: (kind: string, _id: string): unknown => (kind === 'files'
          ? { path_current: (): string => '/home/ada/here' }
          : { feed_get: (): number => 7, detail_clear: (): void => { did.push('detail_clear'); }, refresh: (): void => { did.push('refresh'); } }),
      },
      subjects: { regard_get: (): unknown => ({ address: '/proc/jobs/feed_7/pl-dircopy_12/data/a.txt', modelKind: 'fs.file' }) },
      terminal: { line_run: (line: string): void => { did.push(`line ${line}`); } },
      sound: (name: string): void => { did.push(`sound ${name}`); },
    };
    const hooks = {
      verbs: { move: (id: string, side: string): void => { did.push(`move ${id} ${side}`); }, chordKeys_format: (selector: string, move: boolean): string => ` [keys ${selector.length}${move ? 'M' : ''}]` },
      browser: {
        follows: (): boolean => following,
        follow_set: (id: string, on: boolean): void => { following = on; did.push(`follow_set ${id} ${on}`); synced?.(); },
        cwdBind_sync_register: (_id: string, sync: () => void): void => { synced = sync; },
        cwdBind_sync: (): void => { synced?.(); },
        rooted_walk: (id: string, _panel: unknown, path: string): void => { did.push(`rooted_walk ${id} ${path}`); },
        rooted_back: (id: string): void => { did.push(`rooted_back ${id}`); },
        directory_make: (id: string, place: string): void => { did.push(`mkdir ${id} ${place}`); },
        listing_refresh: (id: string, place: string): void => { did.push(`refresh ${id} ${place}`); },
        files_deliver: async (): Promise<void> => undefined,
      },
      pillPane_spawn: (parent: string, binding: string, dir: string, before: boolean): string => { did.push(`spawn ${parent} ${binding} ${dir} ${before}`); return 'new'; },
      process_open: (from: string, binding: unknown): void => { did.push(`process ${from} ${JSON.stringify(binding)}`); },
      overlay_back: (id: string): void => { did.push(`overlay_back ${id}`); },
      home_apply: (): void => { did.push('home'); },
      orphans_dispose: (): void => { did.push('orphans'); },
      dag_dismiss: (): void => { did.push('dag_dismiss'); },
    };
    const wire = paneChrome_wire(context as never, hooks as never);

    const files: HTMLElement = chromeMount_make();
    wire('f1', 'files', files);
    const drawer: HTMLElement = files.querySelector('.pane-drawer') as HTMLElement;
    (files.querySelector('.pane-handle') as HTMLElement).click();
    expect(drawer.hidden).toBe(false);
    (drawer.querySelector('[data-bind="fs"]') as HTMLElement).click();
    (drawer.querySelector('[data-split="col"]') as HTMLElement).click();
    expect(drawer.hidden).toBe(true);
    (drawer.querySelector('[data-mode="move"]') as HTMLElement).click();
    const splitters = [...drawer.querySelectorAll<HTMLButtonElement>('[data-split]')].map((b) => `${b.disabled} ${b.title}`);
    (drawer.querySelector('[data-split="col"]') as HTMLElement).click();
    const cwd = [...drawer.querySelectorAll<HTMLElement>('.drawer-cwdbind')];
    cwd[1]?.click();
    (files.querySelector('.files-home') as HTMLElement).click();
    (files.querySelector('.files-back') as HTMLElement).click();
    (files.querySelector('.files-mkdir') as HTMLElement).click();
    (files.querySelector('.files-refresh') as HTMLElement).click();
    (drawer.querySelector('.drawer-close') as HTMLElement).click();

    const dag: HTMLElement = chromeMount_make();
    wire('d2', 'dag', dag);
    const children = [...dag.querySelectorAll<HTMLElement>('.drawer-child')];
    for (const child of children) child.click();

    expect({
      did,
      splitters,
      titles: [...drawer.querySelectorAll<HTMLElement>('button')].map((b) => b.title),
      cwd: cwd.map((c) => `${c.textContent} ${c.className}`),
      labels: [...files.querySelectorAll('.drawer-label')].map((l) => l.textContent),
      children: children.map((c) => `${c.textContent} | ${c.title}`),
      mode: drawer.dataset['mode'],
    }).toEqual(expected_read('chrome'));
  });
});

/** A files body as the template stamps it: a frame, and the panel's mount. */
function filesBody_make(): HTMLElement {
  const body: HTMLElement = document.createElement('div');
  body.className = 'files-body';
  body.innerHTML = '<div class="mode-frame"><button class="files-back">BACK</button></div><div class="files-panel"></div>';
  return body;
}

describe('a node overlay', () => {
  beforeEach((): void => { document.body.replaceChildren(); });

  it('opens over the graph, walks inside the node, shows a file, steps back, and leaves by EXIT NODE and by Esc', async () => {
    const did: string[] = [];
    const mount: HTMLElement = document.createElement('section');
    mount.innerHTML = '<div class="dag-canvas"></div>';
    document.body.append(mount);
    const flier = {
      flight_back: (done: () => void): void => { did.push('flight_back'); done(); },
      node_flyTo: (id: number): boolean => { did.push(`fly ${id}`); return id === 13; },
    };
    const context = {
      panels: { get: (kind: string): unknown => (kind === 'dag' ? flier : undefined) },
      paneInstance_get: (id: string): unknown => (id === 'd1' ? { mount } : undefined),
      subjects: {
        regard_write: (id: string, regard: { address: string }): void => { did.push(`regard ${id} ${regard.address}`); },
        groupHasViewer: (): boolean => false,
      },
      sound: (name: string): void => { did.push(`sound ${name}`); },
      terminal: { line_note: (line: string): void => { did.push(`note ${line}`); } },
    };
    const hooks = {
      filesBody_stamp: filesBody_make,
      rootedListing_show: (id: string, panel: { envelope_observe: (e: unknown) => void }, path: string): void => {
        did.push(`list ${id} ${path}`);
        panel.envelope_observe({ status: 'ok', rendered: '', model: { kind: 'fs.listing', data: [{ path, fresh: true, items: LISTING.map((name: string) => ({ name, type: name.includes('.') ? 'file' : 'dir', size: 1, owner: 'ada', date: '2026-11-30' })) }] } });
      },
      rowVerbs_build: (): never[] => [],
      image_open: async (id: string, path: string): Promise<string> => { did.push(`image ${id} ${path}`); return 'image: opened'; },
      imagery_is: (path: string): boolean => path.endsWith('.nii'),
      tableFile_is: (path: string): boolean => path.endsWith('.csv'),
      vfsUrl_build: (path: string): string => `vfs?path=${path}`,
      fileText_fetch: async (path: string): Promise<{ ok: boolean; text: string }> => (path.endsWith('.bad') ? { ok: false, text: 'refused' } : { ok: true, text: 'a,b\n1,2\n' }),
      previewProvider: { imageUrl: (p: string): string => p, download: (): void => undefined, textHead: async (): Promise<string> => '', pipelineGlimpse: async (): Promise<null> => null },
    };
    const overlay = nodeOverlay_wire(context as never, hooks as never);
    const node: string = '/proc/jobs/feed_7/pl-dircopy_12/data';
    overlay.open('d1', node);
    overlay.open('d1', node);
    const element: HTMLElement = mount.querySelector('.node-overlay') as HTMLElement;
    const markup: string = element.outerHTML;
    // Rows activated inside the node, as a double click sends them: a folder walked, files shown.
    const row = (name: string): HTMLElement | undefined => [...element.querySelectorAll<HTMLElement>('.listing-row')].find((r) => r.textContent?.includes(name));
    const shown: string[] = [];
    for (const name of ['a.csv', 'b.bad', 'v.nii', 'sub']) {
      row(name)?.querySelector<HTMLElement>('.listing-control')?.click();
      await settled();
      shown.push(element.querySelector('.files-content-view, .files-content, .csv-view, table')?.className ?? '-');
      element.querySelector<HTMLElement>('.csv-close, .files-close-pill')?.click();
    }
    did.push(`shown ${shown.join(' ')}`);
    did.push(`escape ${overlay.escape()} ${mount.querySelector('.node-overlay') !== null}`);
    did.push(`escape ${overlay.escape()} ${mount.querySelector('.node-overlay') !== null}`);
    overlay.open('d1', node);
    overlay.back('d1');
    (mount.querySelector('.node-overlay-exit') as HTMLElement).click();
    did.push(`escape ${overlay.escape()} ${mount.querySelector('.node-overlay') !== null}`);
    overlay.open('d1', node);
    overlay.dispose('d1');
    await settled();
    expect({ did, markup }).toEqual(expected_read('overlay'));
  });
});

/** The rows a node's folder lists. */
const LISTING: string[] = ['sub', 'a.csv', 'b.bad', 'v.nii'];

/**
 * What the unsplit wires did, as recorded beside this file.
 *
 * @param name - Which record.
 * @returns The record.
 */
function expected_read(name: string): unknown {
  return (JSON.parse(readFileSync(new URL('./wireOwners.expected.json', import.meta.url), 'utf8')) as Record<string, unknown>)[name];
}
