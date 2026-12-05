/**
 * @file Unit tests for ChELL boot, token/saved-token connections, and chell_start modes.
 *
 * @module
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { SingleContext, SavedSessionResult, TokenSessionResult } from '@fnndsc/brasa';
import type { ChellCLIConfig } from '../src/core/cli.js';

let mockCliConfig: ChellCLIConfig = { mode: 'interactive' };
let mockStdinLine: string | null = 'tok-123';
let mockTokenResult: TokenSessionResult = { status: 'connected', context: { user: 'chris', URL: 'https://cube.example.org/api/v1/', folder: '/home/chris/feeds' } as SingleContext };
let mockSavedResult: SavedSessionResult = { status: 'restored', context: { user: 'chris', URL: 'https://cube.example.org/api/v1/', folder: '/home/chris/feeds' } as SingleContext };
let mockSessionContext: SingleContext = { user: 'chris', URL: 'https://cube.example.org/api/v1/', folder: '' } as SingleContext;
let mockAuthExit: number = 0;
let mockRemoteCalled: number = 0;
let mockDaemonCalled: number = 0;
let mockReplStarted: number = 0;
let mockLogoPrinted: boolean[] = [];
let mockLogoRevived: number = 0;
let mockSurfaceLines: string[] = [];
let mockScriptFiles: string[] = [];

const brasaActual = await import('@fnndsc/brasa');

jest.unstable_mockModule('@fnndsc/brasa', () => ({
  ...brasaActual,
  session: { offline: false, physicalMode_set: (): void => undefined },
  homePath_derive: (u?: string): string => `/home/${u ?? 'chris'}/feeds`,
  spinner: { start: (): void => undefined, stop: (): void => undefined },
  engine_create: async (): Promise<unknown> => ({ execute: async () => [] }),
  stopOnError_set: (): void => undefined,
  surface_set: (): void => undefined,
  sessionContext_get: async (): Promise<SingleContext> => mockSessionContext,
  sessionWithToken_connect: async (): Promise<TokenSessionResult> => mockTokenResult,
  sessionFromSaved_connect: async (): Promise<SavedSessionResult> => mockSavedResult,
  sessionWithPassword_connect: async (): Promise<void> => undefined,
  versionReport_build: (): string => '5.20.13',
  infoReport_build: (): string => 'stack info',
  stackInfo_get: () => [{ pkg: '@fnndsc/chell', name: 'chell', version: '5.20.13' }],
  welcomeLine_build: (): string => 'welcome to chell',
  queryCheckpoint_prime: async (): Promise<void> => undefined,
  queryCheckpoint_flush: async (): Promise<void> => undefined,
  startupWarmup_run: async () => ({ plugins: 1, pipelines: 1, feeds: 1, public: 1 }),
}));

jest.unstable_mockModule('../src/core/cliSurface.js', () => ({
  cliSurface_create: () => ({}),
  oneShotPrompt_ask: async (): Promise<string> => 'pw',
}));

jest.unstable_mockModule('../src/core/cli.js', () => ({
  cli_parse: async (): Promise<ChellCLIConfig> => mockCliConfig,
}));

jest.unstable_mockModule('../src/lib/stdinLine.js', () => ({
  stdinLine_read: async (): Promise<string | null> => mockStdinLine,
}));

jest.unstable_mockModule('../src/lib/logo.js', () => ({
  logo_print: (color: boolean): void => { mockLogoPrinted.push(color); },
  logo_animatePulse: (): void => undefined,
  logo_animateStop: (): void => undefined,
  logo_reviveOnScreen: (): void => { mockLogoRevived += 1; },
}));

jest.unstable_mockModule('../src/config/settings.js', () => ({
  settings_load: async (): Promise<void> => undefined,
}));

jest.unstable_mockModule('../src/remote/auth.js', () => ({
  auth_run: async (): Promise<number> => mockAuthExit,
}));

jest.unstable_mockModule('../src/remote/client.js', () => ({
  remote_run: async (): Promise<void> => { mockRemoteCalled += 1; },
}));

jest.unstable_mockModule('../src/core/startupWarmup.js', () => ({
  daemonSession_run: async (): Promise<void> => { mockDaemonCalled += 1; },
}));

jest.unstable_mockModule('../src/core/repl.js', () => ({
  REPL: class {
    async start(): Promise<void> {
      mockReplStarted += 1;
    }
  },
}));

jest.unstable_mockModule('../src/core/greeting.js', () => ({
  greeting_print: async (): Promise<void> => undefined,
}));

jest.unstable_mockModule('../src/core/surfaceDispatch.js', () => ({
  surfaceLine_execute: async (_engine: unknown, line: string, opts?: { ended?: (code: number) => void }) => {
    mockSurfaceLines.push(line);
    opts?.ended?.(0);
    return [];
  },
}));

jest.unstable_mockModule('../src/core/scriptRun.js', () => ({
  script_execute: async (_engine: unknown, file: string): Promise<number> => {
    mockScriptFiles.push(file);
    return 0;
  },
}));

const { chell_start } = await import('../src/core/boot.js');

describe('boot and connection flows', () => {
  beforeEach(() => {
    mockCliConfig = { mode: 'interactive' };
    mockStdinLine = 'tok-123';
    mockTokenResult = { status: 'connected', context: { user: 'chris', URL: 'https://cube.example.org/api/v1/', folder: '/home/chris/feeds' } as SingleContext };
    mockSavedResult = { status: 'restored', context: { user: 'chris', URL: 'https://cube.example.org/api/v1/', folder: '/home/chris/feeds' } as SingleContext };
    mockSessionContext = { user: 'chris', URL: 'https://cube.example.org/api/v1/', folder: '' } as SingleContext;
    mockAuthExit = 0;
    mockRemoteCalled = 0;
    mockDaemonCalled = 0;
    mockReplStarted = 0;
    mockLogoPrinted = [];
    mockLogoRevived = 0;
    mockSurfaceLines = [];
    mockScriptFiles = [];
  });

  async function runBoot(config: ChellCLIConfig, isTTY: boolean = false): Promise<{ logs: string[]; errs: string[]; exitCode: number | null }> {
    mockCliConfig = config;
    const prevTTY = process.stdout.isTTY;
    Object.defineProperty(process.stdout, 'isTTY', { value: isTTY, configurable: true });
    const logs: string[] = [];
    const errs: string[] = [];
    let exitCode: number | null = null;
    const logSpy = jest.spyOn(console, 'log').mockImplementation((...a: unknown[]): void => { logs.push(a.map(String).join(' ')); });
    const errSpy = jest.spyOn(console, 'error').mockImplementation((...a: unknown[]): void => { errs.push(a.map(String).join(' ')); });
    const exitSpy = jest.spyOn(process, 'exit').mockImplementation(((code?: string | number | null): never => {
      exitCode = typeof code === 'number' ? code : 0;
      throw new Error(`__BOOT_EXIT_${String(exitCode)}__`);
    }) as typeof process.exit);
    try {
      await chell_start(['node', 'chell']);
    } catch (error: unknown) {
      if (!(error instanceof Error && error.message.startsWith('__BOOT_EXIT_'))) throw error;
    } finally {
      Object.defineProperty(process.stdout, 'isTTY', { value: prevTTY, configurable: true });
      logSpy.mockRestore();
      errSpy.mockRestore();
      exitSpy.mockRestore();
    }
    return { logs, errs, exitCode };
  }

  it('dispatches auth, help/version/info, remote, daemon, execute, script, and interactive modes in chell_start', async () => {
    const authRes = await runBoot({ mode: 'auth', auth: { verb: 'status' } });
    expect(authRes.exitCode).toBe(0);

    const helpWithOut = await runBoot({ mode: 'help', output: 'HELP TEXT' });
    expect(helpWithOut.logs.join('\n')).toContain('HELP TEXT');

    const versionNoOut = await runBoot({ mode: 'version' });
    expect(versionNoOut.logs).toEqual([]);

    const infoOut = await runBoot({ mode: 'info', output: 'INFO TEXT' });
    expect(infoOut.logs.join('\n')).toContain('INFO TEXT');

    await runBoot({ mode: 'remote' }, true);
    expect(mockRemoteCalled).toBe(1);
    expect(mockLogoPrinted).toEqual([]);

    await runBoot({ mode: 'daemon', savedToken: true, connectConfig: { user: 'chris', url: 'https://cube.example.org/api/v1/' } }, true);
    expect(mockDaemonCalled).toBe(1);
    expect(mockLogoPrinted).toEqual([true]);
    expect(mockLogoRevived).toBe(1);

    const execRes = await runBoot({ mode: 'execute', commandToExecute: 'pwd', stopOnError: true, authTokenStdin: true, connectConfig: { user: 'chris', url: 'https://cube.example.org/api/v1/' } }, false);
    expect(execRes.exitCode).toBe(0);
    expect(mockSurfaceLines).toEqual(['pwd']);

    const scriptRes = await runBoot({ mode: 'script', scriptFile: 'test.chell', authTokenStdin: true, connectConfig: { user: 'chris', url: 'https://cube.example.org/api/v1/' } }, false);
    expect(scriptRes.exitCode).toBe(0);
    expect(mockScriptFiles).toEqual(['test.chell']);

    mockSavedResult = { status: 'restored', context: { user: 'chris', URL: 'https://cube.example.org/api/v1/', folder: '' } as SingleContext };
    await runBoot({ mode: 'interactive', asciiBoot: true }, true);
    expect(mockReplStarted).toBe(1);
    expect(mockLogoPrinted).toContain(false);
  });

  it('validates connectionFromToken_open refusal and success branches', async () => {
    const noTarget = await runBoot({ mode: 'interactive', authTokenStdin: true, connectConfig: {} }, true);
    expect(noTarget.exitCode).toBe(1);
    expect(noTarget.errs.join('\n')).toContain('--auth-token-stdin needs a <user>@<url> target');

    const withPass = await runBoot({
      mode: 'interactive',
      authTokenStdin: true,
      connectConfig: { user: 'chris', url: 'https://cube.example.org/api/v1/', password: 'pw' },
    }, true);
    expect(withPass.exitCode).toBe(1);
    expect(withPass.errs.join('\n')).toContain('two logins; give one');

    mockStdinLine = '';
    const emptyLine = await runBoot({
      mode: 'interactive',
      authTokenStdin: true,
      connectConfig: { user: 'chris', url: 'https://cube.example.org/api/v1/' },
    }, true);
    expect(emptyLine.exitCode).toBe(1);
    expect(emptyLine.errs.join('\n')).toContain('stdin ended before a line arrived');

    mockStdinLine = 'bad-tok';
    mockTokenResult = { status: 'refused', error: 'expired' };
    const refusedNamed = await runBoot({
      mode: 'interactive',
      authTokenStdin: true,
      connectConfig: { user: 'chris', url: 'https://cube.example.org/api/v1/' },
    }, true);
    expect(refusedNamed.exitCode).toBe(1);
    expect(refusedNamed.errs.join('\n')).toContain('expired');

    mockTokenResult = { status: 'refused' };
    const refusedDefault = await runBoot({
      mode: 'interactive',
      authTokenStdin: true,
      connectConfig: { user: 'chris', url: 'https://cube.example.org/api/v1/' },
    }, false);
    expect(refusedDefault.exitCode).toBe(1);
    expect(refusedDefault.errs.join('\n')).toContain('the server did not accept the token');

    mockTokenResult = { status: 'connected', context: { user: 'chris', URL: 'https://cube.example.org/api/v1/', folder: '/home/chris/feeds' } as SingleContext };
    const okInteractive = await runBoot({
      mode: 'interactive',
      authTokenStdin: true,
      connectConfig: { user: 'chris', url: 'https://cube.example.org/api/v1/' },
    }, true);
    expect(okInteractive.exitCode).toBeNull();
    expect(okInteractive.logs.join('\n')).toContain('Connection established');
  });

  it('validates connectionFromSavedToken_open refusal and success branches', async () => {
    const noTarget = await runBoot({ mode: 'interactive', savedToken: true, connectConfig: {} }, true);
    expect(noTarget.exitCode).toBe(1);
    expect(noTarget.errs.join('\n')).toContain('--saved-token needs a <user>@<url> target');

    const withPass = await runBoot({
      mode: 'interactive',
      savedToken: true,
      connectConfig: { user: 'chris', url: 'https://cube.example.org/api/v1/', password: 'pw' },
    }, true);
    expect(withPass.exitCode).toBe(1);
    expect(withPass.errs.join('\n')).toContain('--saved-token is a login of its own');

    mockSavedResult = { status: 'restored', context: { user: 'other', URL: 'https://cube.example.org/api/v1/' } as SingleContext };
    const wrongOwner = await runBoot({
      mode: 'interactive',
      savedToken: true,
      connectConfig: { user: 'chris', url: 'https://cube.example.org/api/v1/' },
    }, true);
    expect(wrongOwner.exitCode).toBe(1);
    expect(wrongOwner.errs.join('\n')).toContain("other@https://cube.example.org/api/v1/'s, not chris@https://cube.example.org/api/v1/'s");

    mockSavedResult = { status: 'invalid-token', error: '401 Unauthorized', context: {} as SingleContext };
    const invalidWithErr = await runBoot({
      mode: 'interactive',
      savedToken: true,
      connectConfig: { user: 'chris', url: 'https://cube.example.org/api/v1/' },
    }, true);
    expect(invalidWithErr.exitCode).toBe(1);
    expect(invalidWithErr.errs.join('\n')).toContain('the server refused the saved token (401 Unauthorized)');

    mockSavedResult = { status: 'invalid-token', context: {} as SingleContext };
    const invalidBare = await runBoot({
      mode: 'interactive',
      savedToken: true,
      connectConfig: { user: 'chris', url: 'https://cube.example.org/api/v1/' },
    }, false);
    expect(invalidBare.exitCode).toBe(1);
    expect(invalidBare.errs.join('\n')).toContain('the server refused the saved token');

    mockSavedResult = { status: 'unreachable', error: 'ECONNREFUSED', context: {} as SingleContext };
    const unreachableErr = await runBoot({
      mode: 'interactive',
      savedToken: true,
      connectConfig: { user: 'chris', url: 'https://cube.example.org/api/v1/' },
    }, true);
    expect(unreachableErr.exitCode).toBe(1);
    expect(unreachableErr.errs.join('\n')).toContain('CUBE did not answer (ECONNREFUSED)');

    mockSavedResult = { status: 'unreachable', context: {} as SingleContext };
    const unreachableBare = await runBoot({
      mode: 'interactive',
      savedToken: true,
      connectConfig: { user: 'chris', url: 'https://cube.example.org/api/v1/' },
    }, false);
    expect(unreachableBare.exitCode).toBe(1);
    expect(unreachableBare.errs.join('\n')).toContain('CUBE did not answer; the saved token was not checked');

    mockSavedResult = { status: 'no-token', context: { user: 'chris' } as SingleContext };
    const noToken = await runBoot({
      mode: 'interactive',
      savedToken: true,
      connectConfig: { user: 'chris', url: 'https://cube.example.org/api/v1/' },
    }, false);
    expect(noToken.exitCode).toBe(1);
    expect(noToken.errs.join('\n')).toContain('no token is saved for this identity');
  });
});
