/**
 * @jest-environment jsdom
 */
/**
 * @file The scene-disposal smoke lane's own judgement, against stand-ins: a
 * context the collector took is never read as one disposal lost, a kept
 * scene is never certified on a context the lane itself made, an invalid
 * round count or a scene that never opened is a red, and the heap is read
 * every round and judged by S12's bound and trend.
 */
import { beforeEach, describe, it, expect } from '@jest/globals';

/** One check the lane made. */
interface Checked { name: string; ok: boolean; detail: string }

/** What one opening and closing saw. */
interface CycleSeen {
  scene: string;
  opened: boolean;
  closed?: boolean;
  made?: number;
  standingOpen?: number;
  drew?: number;
  standingClosed?: number;
  drewShown?: boolean | null;
  kept?: { same: boolean; observed?: boolean; live: boolean; drew?: boolean } | null;
}

/** The in-page probes the lane runs through. */
interface Probes {
  install: () => Promise<{ identifier: string | null; ready: boolean }>;
  remove: () => Promise<void>;
  clear: () => Promise<void>;
  cycle: (evalIn: unknown, scene: string, label: string) => Promise<CycleSeen>;
  sibling: () => Promise<object>;
}

/** The lane module, as much of it as is judged here. */
interface Lane {
  TRACKER_INSTALL: string;
  sceneCycle_code: (scene: string, label: string, series: string, feed: string) => string;
  siblingProbe_code: (series: string, volume: string) => string;
  rounds_read: (said: string | undefined) => number | null;
  heap_judge: (readings: number[]) => { withinBound: boolean; climbing: boolean };
  sceneDisposal_run: (ports: object) => Promise<void>;
}

// The lane is the smoke suite's own JavaScript, loaded as it is.
const LANE_PATH: string = '../smoke/disposal.mjs';
const lane: Lane = (await import(LANE_PATH)) as Lane;

const MIB: number = 1024 * 1024;
const KEPT: ReadonlySet<string> = new Set(['dag', 'universe']);

/** A scene's opening as a sound one sees it. */
function cycle_sound(scene: string): CycleSeen {
  return KEPT.has(scene)
    ? { scene, opened: true, closed: true, made: 0, standingOpen: 0, drew: 0, standingClosed: 0, kept: { same: true, observed: true, live: true, drew: true } }
    : { scene, opened: true, closed: true, made: 1, standingOpen: 1, drew: 4, standingClosed: 0, drewShown: true, kept: null };
}

/** The sibling probe as a sound pair of viewers answers it. */
const SIBLING_SOUND: object = {
  opened: true, closed: true,
  stays: { made: 1, standing: 1, standingAfter: 1, drewAfter: true, standingClosed: 0 },
  goes: { made: 1, standing: 1, standingClosed: 0 },
};

/**
 * Runs the lane over stand-ins: a page whose heap reads from a list, and probes that answer as given.
 *
 * @param options - The rounds asked, each heap reading in turn, and the probes' answers.
 * @returns Every check made, and how many heap readings were asked for.
 */
async function lane_run(options: { rounds?: string; heaps?: number[]; cycle?: (scene: string, label: string) => CycleSeen; evalIn?: (body: string) => Promise<unknown> } = {}): Promise<{ checks: Checked[]; heapReads: number }> {
  const checks: Checked[] = [];
  const heaps: number[] = [...(options.heaps ?? Array.from({ length: 21 }, (): number => 100 * MIB))];
  let heapReads: number = 0;
  const page = {
    cdp: async (method: string, params: { expression?: string } = {}): Promise<object> => {
      if (method === 'Runtime.evaluate') return { result: { objectId: params.expression ?? '' } };
      if (method === 'DOMDebugger.getEventListeners') return { listeners: [] };
      if (method === 'Runtime.getHeapUsage') { heapReads += 1; return { usedSize: heaps.shift() ?? 100 * MIB }; }
      return {};
    },
  };
  const probes: Probes = {
    install: async () => ({ identifier: 'watch', ready: true }),
    remove: async () => undefined,
    clear: async () => undefined,
    cycle: async (_evalIn: unknown, scene: string, label: string) => (options.cycle ?? cycle_sound)(scene, label),
    sibling: async () => SIBLING_SOUND,
  };
  await lane.sceneDisposal_run({
    evalIn: options.evalIn ?? (async (): Promise<unknown[]> => []),
    page,
    check: (name: string, ok: boolean, detail: string = ''): void => { checks.push({ name, ok, detail }); },
    series: '/home/e2e/uploads/fixture/series',
    volume: '/home/e2e/uploads/fixture/sphere.nii.gz',
    feed: '12',
    rounds: options.rounds,
    probes,
  });
  return { checks, heapReads };
}

/** The names of the checks that failed. */
const reds = (checks: Checked[]): string[] => checks.filter((one: Checked): boolean => !one.ok).map((one: Checked): string => one.name);

describe('the lane\'s rounds and results', () => {
  it('runs twenty rounds unless more are asked, and refuses fewer, none, or a word', () => {
    expect(lane.rounds_read(undefined)).toBe(20);
    expect(lane.rounds_read('25')).toBe(25);
    for (const said of ['0', 'NaN', 'four', '10', '19', '20.5', '-20']) expect(lane.rounds_read(said)).toBeNull();
  });

  it('a lane asked for no rounds is a red, not a pass with nothing measured', async () => {
    const { checks } = await lane_run({ rounds: '0' });
    expect(checks.length).toBeGreaterThan(0);
    expect(reds(checks).length).toBeGreaterThan(0);
  });

  it('a sound run is green throughout, its heap read after every round', async () => {
    const { checks, heapReads } = await lane_run();
    expect(reds(checks)).toEqual([]);
    expect(heapReads).toBe(21);
  });

  it('scenes that never open, in the first round or after, are red', async () => {
    const { checks } = await lane_run({ cycle: (scene: string): CycleSeen => ({ scene, opened: false }) });
    expect(reds(checks).length).toBeGreaterThanOrEqual(6);
    expect(checks.filter((one: Checked): boolean => one.ok).map((one: Checked): string => one.name).filter((name: string): boolean => /^(stack|slab|bin|dag|universe):/.test(name))).toEqual([]);
  });

  it('a first round that never opened is red even when the measured rounds open', async () => {
    const { checks } = await lane_run({ cycle: (scene: string, label: string): CycleSeen => (label.endsWith('-0') ? { scene, opened: false } : cycle_sound(scene)) });
    expect(reds(checks)).toEqual(['each scene opens and closes in the first round, which sets the baseline']);
  });
});

describe('the heap', () => {
  /** Twenty rounds' readings, in MB, from a function of the round (1-based). */
  const rounds_of = (mb: (round: number) => number): number[] => Array.from({ length: 20 }, (_: unknown, at: number): number => mb(at + 1) * MIB);

  it('a steady leak of a megabyte a round is red', async () => {
    // The first reading is the warm-up round's; the twenty after it climb.
    const heaps: number[] = [200 * MIB, ...rounds_of((round: number): number => 200 + round)];
    const { checks } = await lane_run({ heaps });
    expect(reds(checks)).toEqual(['the heap is not climbing from round 9 on (under 0.1 MB a round)']);
  });

  it('a bounded step in the first rounds that then holds flat, a spike among them, is green', async () => {
    // Caches and compiled code fill over rounds 1–5, then the heap holds, noisy, with two rounds of a passing spike.
    const step = (round: number): number => (round <= 5 ? 17.5 + round * 1.2 : 23.5 + ((round * 37) % 7) / 20) + (round === 12 || round === 13 ? 25 : 0);
    const heaps: number[] = [17.5 * MIB, ...rounds_of(step)];
    const { checks } = await lane_run({ heaps });
    expect(reds(checks)).toEqual([]);
  });

  it('a heap whose last three rounds stand more than a tenth above rounds 6–8 is red', () => {
    expect(lane.heap_judge(rounds_of((round: number): number => (round >= 18 ? 111 : 100))).withinBound).toBe(false);
    expect(lane.heap_judge(rounds_of((round: number): number => (round >= 18 ? 109 : 100))).withinBound).toBe(true);
  });

  it('fewer than twenty readings are no verdict', () => {
    const judged = lane.heap_judge(Array.from({ length: 10 }, (): number => 100 * MIB));
    expect(judged.withinBound).toBe(false);
    expect(judged.climbing).toBe(true);
  });
});

/** A WebGL context stood in: it can be lost, and it draws. */
interface FakeContext { lost: boolean; isContextLost: () => boolean; getExtension: (name: string) => { loseContext: () => void } | null; drawArrays: () => void }

/** The world the in-page body runs in: a console that takes lines, and what each line does. */
interface World {
  /** Contexts made, by the canvas asked. */
  asked: Map<HTMLCanvasElement, number>;
  /** Set, every WeakRef answers as the collector would once it took what it held. */
  collected: boolean;
  /** Set, every context's own draw throws, as one lost mid-draw does. */
  drawThrows: boolean;
  /** What a typed line does. */
  line: (said: string) => void;
}

const world: World = { asked: new Map(), collected: false, drawThrows: false, line: (): void => undefined };
let focused: Element | null = null;

const contextMade = (canvas: HTMLCanvasElement): FakeContext => {
  world.asked.set(canvas, (world.asked.get(canvas) ?? 0) + 1);
  const context: FakeContext = {
    lost: false,
    isContextLost: (): boolean => context.lost,
    getExtension: (name: string) => (name === 'WEBGL_lose_context' ? { loseContext: (): void => { context.lost = true; } } : null),
    drawArrays: (): void => { if (world.drawThrows) throw new Error('context lost mid-draw'); },
  };
  return context;
};
const contexts: WeakMap<HTMLCanvasElement, FakeContext> = new WeakMap();
/** The canvas's own getContext, as the page has it before the watch is put on. */
const canvasContext_get = function (this: HTMLCanvasElement): FakeContext {
  const had: FakeContext | undefined = contexts.get(this);
  if (had !== undefined) return had;
  const made: FakeContext = contextMade(this);
  contexts.set(this, made);
  return made;
};

/** A WeakRef that the test, standing in for the collector, can empty. */
class CollectableRef<T> {
  private readonly held: T;
  public constructor(held: T) { this.held = held; }
  public deref(): T | undefined { return world.collected ? undefined : this.held; }
}

const AsyncFunction = Object.getPrototypeOf(async (): Promise<void> => undefined).constructor as new (...args: string[]) => (...values: unknown[]) => Promise<unknown>;

/**
 * Runs an in-page body with the suite's helpers stood in.
 *
 * @param body - The body.
 * @returns What it returned.
 */
async function body_run(body: string): Promise<unknown> {
  const input: HTMLInputElement = document.createElement('input');
  input.addEventListener('keydown', (): void => { world.line(input.value); });
  const quick = (): Promise<void> => new Promise((resolve): void => { setTimeout(resolve, 0); });
  return new AsyncFunction('sleep', 'console_idle', 'console_input', 'console_settled', body)(quick, quick, (): HTMLInputElement => input, quick);
}

/** A pane in a layout leaf, on the page. */
function pane_add(className: string, inner: string): HTMLElement {
  const leaf: HTMLElement = document.createElement('div');
  leaf.className = 'layout-leaf';
  const pane: HTMLElement = document.createElement('section');
  pane.className = className;
  pane.innerHTML = inner;
  leaf.append(pane);
  document.body.append(leaf);
  return pane;
}

beforeEach((): void => {
  document.body.innerHTML = '<button id="gutter-files"></button><button id="gutter-runs"></button>';
  const page = window as unknown as Record<string, unknown>;
  delete page['__glTrack'];
  delete page['__sceneKept'];
  delete page['__keptEntries'];
  HTMLCanvasElement.prototype.getContext = canvasContext_get as unknown as typeof HTMLCanvasElement.prototype.getContext;
  (globalThis as Record<string, unknown>)['WeakRef'] = CollectableRef;
  world.asked = new Map();
  world.collected = false;
  world.drawThrows = false;
  focused = null;
  document.addEventListener('mousedown', (event: Event): void => { focused = (event.target as Element).closest('.layout-leaf'); });
  Object.defineProperty(HTMLElement.prototype, 'offsetParent', { configurable: true, get(this: HTMLElement): Element | null { return this.isConnected ? document.body : null; } });
});

describe('a made scene is judged on the contexts it held, not on what the collector took', () => {
  /** A viewer opened by `image`: a canvas whose context draws; `pane close` closes it, its disposal as given. */
  function viewer_world(disposes: boolean): void {
    world.line = (said: string): void => {
      if (said.startsWith('image ')) {
        const pane: HTMLElement = pane_add('pane-image', '<span class="pane-state">SLICE 1 OF 3</span><canvas></canvas>');
        const canvas: HTMLCanvasElement = pane.querySelector('canvas') as HTMLCanvasElement;
        (canvas.getContext('webgl2') as unknown as FakeContext).drawArrays();
      }
      if (said === 'pane close' && focused !== null) {
        const canvas: HTMLCanvasElement | null = focused.querySelector('canvas');
        if (disposes && canvas !== null) contexts.get(canvas)?.getExtension('WEBGL_lose_context')?.loseContext();
        focused.remove();
        // The pane dropped its last reference: the collector takes the context while the lane waits.
        world.collected = true;
      }
    };
  }

  it('a viewer that never loses its context is red, though the collector took it before the check', async () => {
    viewer_world(false);
    const seen = await body_run(lane.sceneCycle_code('stack', 'stack-1', '/series', '12')) as CycleSeen;
    expect(seen.opened && seen.closed).toBe(true);
    expect(seen.standingOpen).toBe(1);
    expect(seen.standingClosed).toBe(1);
  });

  it('a viewer that loses its context on close is green, and drew while it stood', async () => {
    viewer_world(true);
    const seen = await body_run(lane.sceneCycle_code('stack', 'stack-1', '/series', '12')) as CycleSeen;
    expect(seen).toMatchObject({ opened: true, closed: true, made: 1, standingOpen: 1, standingClosed: 0 });
    expect(seen.drew).toBeGreaterThan(0);
  });
});

describe('a kept scene is certified on what was already there', () => {
  /** The primary DAG's pane, its canvas retained; `feed diagram` draws on it when it has a context. */
  function dag_world(): HTMLCanvasElement {
    const pane: HTMLElement = pane_add('pane-dag', '<div class="dag-canvas"><canvas></canvas></div>');
    const canvas: HTMLCanvasElement = pane.querySelector('canvas') as HTMLCanvasElement;
    world.line = (said: string): void => {
      if (said.startsWith('feed diagram')) contexts.get(canvas)?.drawArrays();
      if (said === 'pane close') { /* a kept pane is dismissed, never disposed */ }
    };
    return canvas;
  }

  it('a blank canvas that never rendered is not certified, and the probe makes no context for it', async () => {
    const canvas: HTMLCanvasElement = dag_world();
    const seen = await body_run(lane.sceneCycle_code('dag', 'dag-1', '/series', '12')) as CycleSeen;
    expect(world.asked.get(canvas) ?? 0).toBe(0);
    expect(seen.kept?.observed).toBe(false);
    expect(seen.kept?.drew).toBe(false);
  });

  it('a canvas whose context the watch saw made, drawing again when shown, is certified', async () => {
    const canvas: HTMLCanvasElement = dag_world();
    // The page boots under the watch: the DAG's context is made then.
    await body_run(`${lane.TRACKER_INSTALL}; return true;`);
    canvas.getContext('webgl2');
    const seen = await body_run(lane.sceneCycle_code('dag', 'dag-1', '/series', '12')) as CycleSeen;
    expect(world.asked.get(canvas)).toBe(1);
    expect(seen).toMatchObject({ opened: true, made: 0, kept: { same: true, observed: true, live: true, drew: true } });
  });

  it('a kept scene whose close makes a context it leaves standing is counted, and red', async () => {
    const canvas: HTMLCanvasElement = dag_world();
    await body_run(`${lane.TRACKER_INSTALL}; return true;`);
    canvas.getContext('webgl2');
    const dismissed = world.line;
    // The dismissal makes a context of its own, once, and never lets it go.
    let farewell: HTMLCanvasElement | null = null;
    world.line = (said: string): void => {
      dismissed(said);
      if (said === 'pane close' && farewell === null) { farewell = document.createElement('canvas'); farewell.getContext('webgl2'); }
    };
    const seen = await body_run(lane.sceneCycle_code('dag', 'dag-1', '/series', '12')) as CycleSeen;
    expect(seen).toMatchObject({ opened: true, made: 0, standingClosed: 1, kept: { same: true, observed: true, live: true, drew: true } });
    const { checks } = await lane_run({ cycle: (scene: string): CycleSeen => (scene === 'dag' ? { ...cycle_sound(scene), standingClosed: 1 } : cycle_sound(scene)) });
    expect(reds(checks)).toEqual(['dag: closed, any context its close made is lost while still held, before any collection']);
  });

  it('the last scan spares only the kept scene\'s first context: another under its label is still standing', async () => {
    const canvas: HTMLCanvasElement = dag_world();
    await body_run(`${lane.TRACKER_INSTALL}; return true;`);
    await body_run("window.__glTrack.label = 'dag-0'; return true;");
    canvas.getContext('webgl2');
    await body_run(lane.sceneCycle_code('dag', 'dag-1', '/series', '12'));
    await body_run("window.__glTrack.label = 'dag-3:closing'; return true;");
    document.createElement('canvas').getContext('webgl2');
    const { checks } = await lane_run({ evalIn: body_run });
    const last: Checked | undefined = checks.find((one: Checked): boolean => one.name === 'no context a closed scene made still stands');
    expect(last?.ok).toBe(false);
    expect(last?.detail).toContain('dag-3:closing');
    expect(last?.detail).not.toContain('"dag-0"');
  });
});

describe('a SLAB is judged on its own contexts, the stack it was switched from on its own', () => {
  /**
   * A viewer opened by `image`, its stack drawing; `image layout slab` switches it to a SLAB on a context
   * of its own, which draws as given (and a helper canvas off the page, if asked, draws); `pane close` loses
   * every context in the pane, or all but the stack's.
   */
  function slab_world(slabDraws: boolean, stackLost: boolean = true, helperDraws: boolean = false): void {
    world.line = (said: string): void => {
      if (said.startsWith('image /')) {
        const pane: HTMLElement = pane_add('pane-image', '<span class="pane-state">SLICE 1 OF 3</span><span class="pane-mode">STACK</span><canvas class="stack"></canvas>');
        (pane.querySelector('canvas')?.getContext('webgl2') as unknown as FakeContext).drawArrays();
      }
      if (said === 'image layout slab') {
        const pane: Element | null = document.querySelector('.pane-image');
        const canvas: HTMLCanvasElement = document.createElement('canvas');
        pane?.append(canvas);
        const context: FakeContext = canvas.getContext('webgl2') as unknown as FakeContext;
        if (slabDraws) context.drawArrays();
        if (helperDraws) (document.createElement('canvas').getContext('webgl2') as unknown as FakeContext).drawArrays();
        const mode: Element | null | undefined = pane?.querySelector('.pane-mode');
        if (mode) mode.textContent = 'SLAB';
      }
      if (said === 'pane close' && focused !== null) {
        for (const canvas of focused.querySelectorAll('canvas')) {
          if (stackLost || !canvas.classList.contains('stack')) contexts.get(canvas)?.getExtension('WEBGL_lose_context')?.loseContext();
        }
        focused.remove();
      }
    };
  }

  it('a SLAB whose own context never completes a draw is red, though the stack beneath it drew', async () => {
    slab_world(false);
    const seen = await body_run(lane.sceneCycle_code('slab', 'slab-1', '/series', '12')) as CycleSeen;
    expect(seen).toMatchObject({ opened: true, closed: true, made: 1, standingOpen: 1, drew: 0, standingClosed: 0 });
  });

  it('a SLAB that draws on its own context is green', async () => {
    slab_world(true);
    const seen = await body_run(lane.sceneCycle_code('slab', 'slab-1', '/series', '12')) as CycleSeen;
    expect(seen).toMatchObject({ opened: true, closed: true, made: 1, standingOpen: 1, drew: 1, standingClosed: 0, drewShown: true });
  });

  it('a SLAB judged on the canvas it shows: a helper canvas off the page drawing is not the SLAB drawing', async () => {
    slab_world(false, true, true);
    const seen = await body_run(lane.sceneCycle_code('slab', 'slab-1', '/series', '12')) as CycleSeen;
    expect(seen).toMatchObject({ opened: true, closed: true, drew: 1, drewShown: false });
    const { checks } = await lane_run({ cycle: (scene: string): CycleSeen => (scene === 'slab' ? { ...cycle_sound(scene), drewShown: false } : cycle_sound(scene)) });
    expect(reds(checks)).toEqual(['slab: its WebGL context stands and draws while it does']);
  });

  it('a stack left standing under a closed SLAB is counted standing', async () => {
    slab_world(true, false);
    const seen = await body_run(lane.sceneCycle_code('slab', 'slab-1', '/series', '12')) as CycleSeen;
    expect(seen.standingClosed).toBe(1);
  });
});

describe('the watch counts what completed and what the close made', () => {
  it('a draw that throws is not counted as one', async () => {
    // The context's own draw throws, beneath the watch's count.
    world.drawThrows = true;
    world.line = (said: string): void => {
      if (!said.startsWith('image ')) return;
      const pane: HTMLElement = pane_add('pane-image', '<span class="pane-state">SLICE 1 OF 3</span><canvas></canvas>');
      pane.querySelector('canvas')?.getContext('webgl2');
    };
    await body_run(`${lane.TRACKER_INSTALL}; return true;`);
    const seen = await body_run(`${lane.TRACKER_INSTALL}
      window.__glTrack.label = 'probe';
      console_input().value = 'image /series';
      console_input().dispatchEvent(new KeyboardEvent('keydown'));
      const one = window.__glTrack.live.find((entry) => entry.label === 'probe');
      try { window.__glTrack.context(one).drawArrays(); } catch { /* the draw failed */ }
      return one.draws;`);
    expect(seen).toBe(0);
  });

  it('a context the close itself makes and leaves standing is counted standing, judged while the watch holds it', async () => {
    world.line = (said: string): void => {
      if (said.startsWith('image ')) {
        const pane: HTMLElement = pane_add('pane-image', '<span class="pane-state">SLICE 1 OF 3</span><canvas></canvas>');
        (pane.querySelector('canvas')?.getContext('webgl2') as unknown as FakeContext).drawArrays();
      }
      if (said === 'pane close' && focused !== null) {
        contexts.get(focused.querySelector('canvas') as HTMLCanvasElement)?.getExtension('WEBGL_lose_context')?.loseContext();
        focused.remove();
        // The close draws a farewell on a canvas of its own, never let go; the collector takes it while the lane waits.
        document.createElement('canvas').getContext('webgl2');
        world.collected = true;
      }
    };
    const seen = await body_run(lane.sceneCycle_code('stack', 'stack-1', '/series', '12')) as CycleSeen;
    expect(seen).toMatchObject({ opened: true, closed: true, made: 1, standingClosed: 1 });
  });

  it('a sibling\'s close is watched under its own label: a context it makes and leaves standing is counted', async () => {
    world.line = (said: string): void => {
      if (said.startsWith('image ')) {
        const pane: HTMLElement = pane_add('pane-image', '<span class="pane-state">SLICE 1 OF 3</span><canvas></canvas>');
        (pane.querySelector('canvas')?.getContext('webgl2') as unknown as FakeContext).drawArrays();
      }
      if (said === 'pane close' && focused !== null) {
        contexts.get(focused.querySelector('canvas') as HTMLCanvasElement)?.getExtension('WEBGL_lose_context')?.loseContext();
        focused.remove();
        // Each close draws a farewell on a canvas of its own, never let go.
        document.createElement('canvas').getContext('webgl2');
      }
    };
    const probe = await body_run(lane.siblingProbe_code('/series', '/volume')) as { opened: boolean; stays: { standingClosed: number }; goes: { standingClosed: number } };
    expect(probe.opened).toBe(true);
    expect(probe.goes.standingClosed).toBe(1);
    expect(probe.stays.standingClosed).toBe(1);
  });
});
