/**
 * @file Tests the daemon's boot around the kernel's startup warm-up: what
 * gates the daemon, what settles after it listens, and the login it ends at.
 * The warm-up's own steps and rows are brasa's (brasa/tests/chris-warmup.test.ts).
 *
 * @module
 */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { BrasaEngine, PrefetchResult, StartupWarmupCache, StartupWarmupFlags, StartupWarmupReporter } from '@fnndsc/brasa';

const mockDaemonListen = jest.fn();
const mockLaunchInfo = {
  identity: 'me@https://cube.example.org/api/v1/',
  url: 'ws://pangea:42479',
  token: 'tok',
  berthPath: '/run/user/1/calypso/berth.json',
  argusUrl: 'http://pangea:42479/?token=tok',
  daemon: { surfaces_count: (): number => 0, busy_get: (): boolean => false },
  hostControl: { tiers: new Set<string>(), exposed: false },
  bindHost: '127.0.0.1',
};
const mockDaemonLaunch = jest.fn(
  async (_engine: BrasaEngine, beforeListen?: () => Promise<void>): Promise<typeof mockLaunchInfo> => {
    await beforeListen?.();
    mockDaemonListen();
    return mockLaunchInfo;
  },
);
/** The console put on the daemon's terminal once it is up; inert here. */
const mockConsole = jest.fn(async (_target: { identity: string; url: string; token: string }): Promise<void> => undefined);

/** What the kernel's warm-up returns, steered per test. */
let mockCache: StartupWarmupCache = { failures: [], deferred: [] };
/** The kernel's warm-up: rows a test names, then the steered cache. */
const mockWarmupRun = jest.fn(
  async (
    _flags: StartupWarmupFlags,
    _user: string | undefined,
    _interactive: boolean,
    reporter: StartupWarmupReporter | null,
    _settle?: boolean,
    _width?: number,
  ): Promise<StartupWarmupCache> => {
    for (const step of mockCache.deferred) reporter?.row_log('pending', step.label, 'behind the prompt');
    return mockCache;
  },
);

// The daemon console would spawn a real surface on this terminal; every
// daemon test runs against this inert stand-in instead.
jest.unstable_mockModule('../src/core/daemonConsole.js', () => ({
  daemonConsole_run: mockConsole,
  CHELL_LAUNCH: { exec: 'node', prefixArgs: ['chell.js'] },
}));
jest.unstable_mockModule('@fnndsc/brasa', () => ({
  startupWarmup_run: mockWarmupRun,
  count_noun: (count: number, singular: string, plural: string = `${singular}s`): string =>
    `${count} ${count === 1 ? singular : plural}`,
  repl_question: jest.fn(async (): Promise<string> => ''),
  // Daemon warm-up installs a real progress renderer so its spinners reach
  // the terminal it is booting in; the sink itself is inert here.
  sink_set: jest.fn(),
  StdoutSink: class MockStdoutSink {},
  // The boot logo module rides along with startupWarmup's import graph.
  logo_frameRender: (): string[] => [],
  logo_linesRender: (): string[] => [],
  logoRows_count: (): number => 0,
  logoColumns_count: (): number => 0,
}));
jest.unstable_mockModule('@fnndsc/calypso', () => ({
  daemon_launch: mockDaemonLaunch,
  consoleCage_start: jest.fn(),
  consoleCage_stop: jest.fn((): string[] => []),
  hostControl_build: (): { policy: { tiers: Set<string>; exposed: boolean } } => ({ policy: { tiers: new Set<string>(), exposed: false } }),
  hostControl_describe: (): string => '',
  packageWebRoot_find: (name: string): string => `/installed/${name}/dist`,
}));

const { daemonSession_run } = await import('../src/core/startupWarmup.js');
const { BOOT_TAG_WIDTH } = await import('../src/lib/bootsequence.js');

/** An engine that runs nothing: the daemon only hosts it. */
const engine: BrasaEngine = {
  line_execute: jest.fn(async () => []),
  line_complete: jest.fn(async (prefix: string) => ({ candidates: [], prefix })),
  sink_install: jest.fn(),
  surface_install: jest.fn(),
};

/** Every cache asked for. */
const ALL: StartupWarmupFlags = { plugins: true, feeds: true, publicFeeds: true, jobs: true };

/**
 * A step warming behind the prompt that settles when the test says, landing its row as the kernel does.
 *
 * @param label - The step's label.
 * @param report - The reporter its outcome lands on.
 * @returns The step, and its release.
 */
function deferred_make(label: string, report: StartupWarmupReporter['row_log']): { step: { label: string; settled: Promise<PrefetchResult> }; settle: () => void } {
  let settle: () => void = (): void => undefined;
  const settled: Promise<PrefetchResult> = new Promise<PrefetchResult>((resolve) => {
    settle = (): void => { report('ok', label, 'settled'); resolve({ ok: true, count: 1 }); };
  });
  return { step: { label, settled }, settle };
}

/** The call order of the first row with this status and label. */
function rowOrder_find(report: jest.Mock<StartupWarmupReporter['row_log']>, status: string, label: string): number {
  const index: number = report.mock.calls.findIndex((call: unknown[]) => call[0] === status && call[1] === label);
  return report.mock.invocationCallOrder[index] as number;
}

describe('daemonSession_run', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCache = { failures: [], deferred: [] };
    process.exitCode = undefined;
  });

  it('ends an interactive boot at a login: the console attaches to the daemon just published', async () => {
    const flags: StartupWarmupFlags = { plugins: false, feeds: false, publicFeeds: false, jobs: false };
    const report = jest.fn<StartupWarmupReporter['row_log']>();

    await daemonSession_run(engine, 'rudolph', flags, true, { row_log: report });
    // The console is given the launch's own address and token, verbatim.
    expect(mockConsole).toHaveBeenCalledTimes(1);
    expect(mockConsole).toHaveBeenCalledWith({
      identity: 'me@https://cube.example.org/api/v1/',
      url: 'ws://pangea:42479',
      token: 'tok',
    });
    // And only once the daemon is listening: the login comes after boot.
    expect(mockDaemonListen.mock.invocationCallOrder[0]).toBeGreaterThan(rowOrder_find(report, 'ok', 'Engine'));
    expect(mockConsole.mock.invocationCallOrder[0]).toBeGreaterThan(mockDaemonListen.mock.invocationCallOrder[0] as number);

    // A non-interactive host (systemd) never takes the terminal over.
    mockConsole.mockClear();
    await daemonSession_run(engine, 'rudolph', flags, false, { row_log: jest.fn() });
    expect(mockConsole).not.toHaveBeenCalled();
  });

  it('warms through the kernel before it advertises the daemon, and says Ready once every step behind the prompt settled', async () => {
    const report = jest.fn<StartupWarmupReporter['row_log']>();
    const steps = ['Groups', 'Feeds', 'Public', 'Shared', 'Queries'].map((label: string) => deferred_make(label, report));
    mockCache = { failures: [], deferred: steps.map((one) => one.step), plugins: 2, pipelines: 1 };
    // The steps settle once the daemon listens, as a slow listing would.
    mockDaemonListen.mockImplementationOnce((): void => { for (const one of steps) one.settle(); });
    const reporter: StartupWarmupReporter = { row_log: report };

    await daemonSession_run(engine, 'rudolph', ALL, true, reporter);

    // The daemon's warm-up reports as it settles, at the boot readout's status column.
    expect(mockWarmupRun).toHaveBeenCalledWith(ALL, 'rudolph', true, reporter, true, BOOT_TAG_WIDTH);
    // chell passes ARGUS's installed bundle: calypso depends on no surface.
    expect(mockDaemonLaunch).toHaveBeenCalledWith(engine, expect.any(Function), {
      hostControl: { tiers: new Set<string>(), exposed: false },
      webRoot: '/installed/@fnndsc/argus/dist',
      // A browser's terminal runs this chell.
      surfaceLaunch: { exec: 'node', prefixArgs: ['chell.js'] },
    });
    expect(report).toHaveBeenCalledWith('pending', 'Engine', '5 steps warming behind the prompt; the daemon answers meanwhile');
    // The gate says the engine listens with steps still warming, before it
    // listens; Engine Ready comes once they settle, after it.
    const readyOrder: number = rowOrder_find(report, 'ok', 'Engine');
    expect(rowOrder_find(report, 'pending', 'Engine')).toBeLessThan(mockDaemonListen.mock.invocationCallOrder[0] as number);
    expect(readyOrder).toBeGreaterThan(mockDaemonListen.mock.invocationCallOrder[0] as number);
    // Every deferred step settled before Engine Ready, and before the
    // login: the console sees no open pending row.
    for (const label of ['Groups', 'Feeds', 'Public', 'Shared', 'Queries']) expect(rowOrder_find(report, 'ok', label)).toBeLessThan(readyOrder);
    expect(mockConsole.mock.invocationCallOrder[0]).toBeGreaterThan(readyOrder);
  });

  it('listens before a slow step behind the prompt ends, and says Ready only when it settles', async () => {
    const report = jest.fn<StartupWarmupReporter['row_log']>();
    const slow = deferred_make('Public', report);
    mockCache = { failures: [], deferred: [slow.step] };

    const booted: Promise<void> = daemonSession_run(engine, 'rudolph', ALL, false, { row_log: report });
    for (let turn: number = 0; turn < 50 && mockDaemonListen.mock.calls.length === 0; turn++) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }

    // Listening, with /PUBLIC still out: the berth file is not held by it.
    expect(mockDaemonListen).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith('pending', 'Engine', '1 step warming behind the prompt; the daemon answers meanwhile');
    expect(report).not.toHaveBeenCalledWith('ok', 'Engine', 'Ready');

    slow.settle();
    await booted;
    expect(report).toHaveBeenCalledWith('ok', 'Engine', 'Ready');
    expect(mockDaemonListen).toHaveBeenCalledTimes(1);
  });

  it('reports incomplete readiness while still publishing a lazily loadable daemon', async () => {
    mockCache = { failures: ['Plugins'], deferred: [] };
    const report = jest.fn<StartupWarmupReporter['row_log']>();

    // Off a terminal no one can be asked: the daemon starts degraded.
    await daemonSession_run(engine, 'rudolph', ALL, false, { row_log: report });

    expect(report).toHaveBeenCalledWith('fail', 'Engine', 'Starting with incomplete warm-up: Plugins');
    expect(report).not.toHaveBeenCalledWith('ok', 'Engine', 'Ready');
    expect(mockDaemonListen).toHaveBeenCalledTimes(1);
  });

  it('asks nothing when no blocking step failed', async () => {
    const recovery = jest.fn(async () => 'exit' as const);

    await daemonSession_run(engine, 'rudolph', ALL, false, { row_log: jest.fn() }, recovery);

    expect(recovery).not.toHaveBeenCalled();
    expect(mockDaemonListen).toHaveBeenCalledTimes(1);
  });

  it('starts only after the operator elects to continue an exhausted warm-up', async () => {
    mockCache = { failures: ['Plugins'], deferred: [] };
    const recovery = jest.fn(async () => 'continue' as const);
    const report = jest.fn<StartupWarmupReporter['row_log']>();

    await daemonSession_run(engine, 'rudolph', ALL, false, { row_log: report }, recovery);

    expect(recovery).toHaveBeenCalledWith(['Plugins']);
    expect(recovery.mock.invocationCallOrder[0]).toBeLessThan(mockDaemonListen.mock.invocationCallOrder[0] as number);
    expect(report).toHaveBeenCalledWith('fail', 'Engine', 'Starting with incomplete warm-up: Plugins');
  });

  it('does not bind a daemon when the operator exits after exhausted warm-up', async () => {
    mockCache = { failures: ['Plugins'], deferred: [] };
    const recovery = jest.fn(async () => 'exit' as const);
    const report = jest.fn<StartupWarmupReporter['row_log']>();

    await daemonSession_run(engine, 'rudolph', ALL, false, { row_log: report }, recovery);

    expect(recovery).toHaveBeenCalledWith(['Plugins']);
    expect(report).toHaveBeenCalledWith('fail', 'Engine', 'Startup aborted after incomplete warm-up: Plugins');
    expect(mockDaemonListen).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });
});
