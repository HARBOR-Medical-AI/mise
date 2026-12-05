/**
 * @file The porter entry's command line: the words it takes, and a refusal
 * by name for any other — a stray word once started a second door.
 */
import * as fsActual from 'node:fs';
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, jest } from '@jest/globals';
import { porterArgs_parse, PORTER_USAGE } from '../../src/porter.js';

const PORTER_SRC: string = fileURLToPath(new URL('../../src/porter.ts', import.meta.url));
const PORTER_DIST: string = fileURLToPath(new URL('../../dist/porter.js', import.meta.url));

describe('porterArgs_parse', () => {
  it('serves with no words, and answers the ones it knows', () => {
    expect(porterArgs_parse([])).toEqual({ mode: 'serve' });
    expect(porterArgs_parse(['--status'])).toEqual({ mode: 'status' });
    expect(porterArgs_parse(['--sessions'])).toEqual({ mode: 'status' });
    expect(porterArgs_parse(['--end', 'chris'])).toEqual({ mode: 'end', who: 'chris' });
    expect(porterArgs_parse(['--help'])).toEqual({ mode: 'help' });
    expect(porterArgs_parse(['--version'])).toEqual({ mode: 'version' });
    expect(porterArgs_parse(['-V'])).toEqual({ mode: 'version' });
    expect(porterArgs_parse(['--version', 'extra'])).toEqual({ refusal: "--version takes no argument ('extra')" });
    expect(porterArgs_parse(['-V', 'extra'])).toEqual({ refusal: "-V takes no argument ('extra')" });
    expect(porterArgs_parse(['-h'])).toEqual({ mode: 'help' });
    expect(porterArgs_parse(['--tokens'])).toEqual({ mode: 'tokens' });
    expect(porterArgs_parse(['--revoke', 'chris'])).toEqual({ mode: 'revoke', user: 'chris' });
    expect(porterArgs_parse(['--revoke', 'chris', 'cron@titan'])).toEqual({ mode: 'revoke', user: 'chris', name: 'cron@titan' });
    expect(porterArgs_parse(['--mint', 'mise-e2e', '--name', 'nightly'])).toEqual({ mode: 'mint', user: 'mise-e2e', name: 'nightly' });
    expect(porterArgs_parse(['--creds', 'rudolph', '--oci', '~/.oci/config'])).toEqual({ mode: 'creds', user: 'rudolph', config: '~/.oci/config' });
    expect(porterArgs_parse(['--creds', 'rudolph', '--oci', '~/.oci/config', '--profile', 'BCH'])).toEqual({ mode: 'creds', user: 'rudolph', config: '~/.oci/config', profile: 'BCH' });
    expect(porterArgs_parse(['--creds', 'rudolph'])).toMatchObject({ refusal: expect.stringContaining('--oci <config>') });
    expect(porterArgs_parse(['--creds', 'rudolph', '--oci', 'c', 'x'])).toMatchObject({ refusal: expect.stringContaining('--profile') });
  });

  it('refuses an unknown word, a missing name and an extra one, by name', () => {
    expect(porterArgs_parse(['sessions'])).toEqual({ refusal: "unknown word 'sessions'" });
    expect(porterArgs_parse(['constructor'])).toEqual({ refusal: "unknown word 'constructor'" });
    expect(porterArgs_parse(['__proto__'])).toEqual({ refusal: "unknown word '__proto__'" });
    expect(porterArgs_parse(['--end'])).toMatchObject({ refusal: expect.stringContaining('--end wants') });
    expect(porterArgs_parse(['--end', '--status'])).toMatchObject({ refusal: expect.stringContaining('--end wants') });
    expect(porterArgs_parse(['--end', 'a', 'b'])).toMatchObject({ refusal: expect.stringContaining("'b' is extra") });
    expect(porterArgs_parse(['--tokens', 'x'])).toMatchObject({ refusal: expect.stringContaining('--tokens takes no argument') });
    expect(porterArgs_parse(['--revoke'])).toMatchObject({ refusal: expect.stringContaining('--revoke wants') });
    expect(porterArgs_parse(['--revoke', '--all'])).toMatchObject({ refusal: expect.stringContaining('--revoke wants') });
    expect(porterArgs_parse(['--revoke', 'a', 'b', 'c'])).toMatchObject({ refusal: expect.stringContaining("'c' is extra") });
    expect(porterArgs_parse(['--mint'])).toMatchObject({ refusal: expect.stringContaining('--mint wants <user>') });
    expect(porterArgs_parse(['--mint', '--name'])).toMatchObject({ refusal: expect.stringContaining('--mint wants <user>') });
    expect(porterArgs_parse(['--mint', 'chris'])).toMatchObject({ refusal: expect.stringContaining('--name <name>') });
    expect(porterArgs_parse(['--mint', 'chris', 'nightly'])).toMatchObject({ refusal: expect.stringContaining('--name <name>') });
    expect(porterArgs_parse(['--mint', 'chris', '--name'])).toMatchObject({ refusal: expect.stringContaining('--name <name>') });
    expect(porterArgs_parse(['--mint', 'chris', '--name', '--bad'])).toMatchObject({ refusal: expect.stringContaining('--name <name>') });
    expect(porterArgs_parse(['--mint', 'chris', '--name', 'nightly', 'extra'])).toMatchObject({ refusal: expect.stringContaining("'extra' is extra") });
    expect(porterArgs_parse(['--creds'])).toMatchObject({ refusal: expect.stringContaining('--creds wants <user>') });
    expect(porterArgs_parse(['--creds', '--oci'])).toMatchObject({ refusal: expect.stringContaining('--creds wants <user>') });
    expect(porterArgs_parse(['--creds', 'rudolph', '--oci'])).toMatchObject({ refusal: expect.stringContaining('--oci <config>') });
    expect(porterArgs_parse(['--creds', 'rudolph', '--oci', '--profile'])).toMatchObject({ refusal: expect.stringContaining('--oci <config>') });
    expect(porterArgs_parse(['--creds', 'rudolph', '--oci', 'c', '--profile'])).toMatchObject({ refusal: expect.stringContaining('--profile') });
    expect(porterArgs_parse(['--creds', 'rudolph', '--oci', 'c', '--profile', 'p', 'extra'])).toMatchObject({ refusal: expect.stringContaining('--profile') });
    expect(porterArgs_parse(['--status', 'x'])).toMatchObject({ refusal: expect.stringContaining('takes no argument') });
    expect(porterArgs_parse(['--sessions', 'x'])).toMatchObject({ refusal: expect.stringContaining('takes no argument') });
    expect(PORTER_USAGE).toContain('--sessions');
  });
});

describe('porter_start', () => {
  async function entry_run(args: string[], env: NodeJS.ProcessEnv = {}, mocks?: {
    exists?: boolean;
    appListen?: () => Promise<void>;
    appClose?: () => Promise<void>;
    adopt?: () => Promise<void>;
  }): Promise<{ logs: string[]; errs: string[]; exitCode: number | null; builtArg: Record<string, unknown> | null }> {
    const savedArgv = process.argv;
    const savedEnv = { ...process.env };
    const sigintBefore = process.listeners('SIGINT');
    const sigtermBefore = process.listeners('SIGTERM');
    const logs: string[] = [];
    const errs: string[] = [];
    let exitCode: number | null = null;
    let builtArg: Record<string, unknown> | null = null;
    let settled: () => void = (): void => undefined;
    const waitExit = new Promise<void>((resolve) => { settled = resolve; });
    const logSpy = jest.spyOn(console, 'log').mockImplementation((line?: unknown): void => { logs.push(String(line)); });
    const errSpy = jest.spyOn(console, 'error').mockImplementation((line?: unknown): void => { errs.push(String(line)); });
    const exitSpy = jest.spyOn(process, 'exit').mockImplementation(((code?: string | number | null): never => {
      exitCode = typeof code === 'number' ? code : 0;
      settled();
      return undefined as never;
    }) as typeof process.exit);

    process.argv = ['node', PORTER_SRC, ...args];
    for (const k of Object.keys(process.env)) if (k.startsWith('PORTER_') || k === 'HTTP_PROXY') delete process.env[k];
    Object.assign(process.env, env);

    try {
      jest.resetModules();
      jest.unstable_mockModule('node:fs', () => ({
        ...fsActual,
        existsSync: (p: fsActual.PathLike): boolean => (mocks?.exists === false && p === '/proc/self/fd' ? false : fsActual.existsSync(p)),
      }));
      jest.unstable_mockModule('../../src/app.js', () => ({
        porterApp_build: async (opts: Record<string, unknown>) => {
          builtArg = opts;
          (opts.log as ((l: string) => void) | undefined)?.('app ready');
          return {
            app: {
              listen: mocks?.appListen ?? (async (): Promise<void> => undefined),
              close: mocks?.appClose ?? (async (): Promise<void> => undefined),
            },
            adopt: mocks?.adopt ?? (async (): Promise<void> => undefined),
          };
        },
      }));
      await import('../../src/porter.js');
      await Promise.race([waitExit, new Promise((r) => setTimeout(r, 800))]);
    } finally {
      process.argv = savedArgv;
      for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
      Object.assign(process.env, savedEnv);
      for (const l of process.listeners('SIGINT')) if (!sigintBefore.includes(l)) process.removeListener('SIGINT', l);
      for (const l of process.listeners('SIGTERM')) if (!sigtermBefore.includes(l)) process.removeListener('SIGTERM', l);
      logSpy.mockRestore();
      errSpy.mockRestore();
      exitSpy.mockRestore();
    }
    return { logs, errs, exitCode, builtArg };
  }

  function cli_spawn(args: string[], env: NodeJS.ProcessEnv = {}): { status: number | null; stdout: string; stderr: string } {
    const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
    for (const k of Object.keys(cleanEnv)) if (k.startsWith('PORTER_') || k === 'HTTP_PROXY') delete cleanEnv[k];
    const r = spawnSync(process.execPath, [PORTER_DIST, ...args], {
      env: { ...cleanEnv, ...env },
      encoding: 'utf8',
    });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  }

  it('handles help, version, unknown flags, and missing /proc/self/fd', async () => {
    const bad = cli_spawn(['--bogus']);
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("unknown word '--bogus'");

    const help = await entry_run(['--help']);
    expect(help.exitCode).toBeNull();
    expect(help.logs.join('\n')).toContain('porter --status');

    const noProc = await entry_run(['--version'], {}, { exists: false });
    expect(noProc.exitCode).toBe(1);
    expect(noProc.errs.join('\n')).toContain('porter needs Linux');
    expect(noProc.logs).toEqual([]);

    const ver = await entry_run(['--version']);
    expect(ver.exitCode).toBeNull();
    expect(ver.logs.join('\n')).toContain('porter');
  });

  it('dispatches status, tokens, mint, revoke, end, and creds modes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'porter-cli-modes-'));
    try {
      const stateDir = join(dir, 'state');
      const tokensFile = join(dir, 'tokens.json');
      const env = { PORTER_STATE_DIR: stateDir, PORTER_TOKENS_FILE: tokensFile, PORTER_CUBE_URL: 'https://cube.example.org/api/v1/' };

      const status = await entry_run(['--status'], env);
      expect(status.logs.join('\n')).toContain('no sessions');

      const tokensEmpty = await entry_run(['--tokens'], env);
      expect(tokensEmpty.logs.join('\n')).toContain('no door tokens');

      const minted = await entry_run(['--mint', 'chris', '--name', 'ci'], env);
      expect(minted.logs.join('\n')).toContain('minted a door token "ci" for chris');

      const tokensList = await entry_run(['--tokens'], env);
      expect(tokensList.logs.join('\n')).toContain('chris');

      const revoked = await entry_run(['--revoke', 'chris', 'ci'], env);
      expect(revoked.logs.join('\n')).toContain('revoked 1 door token ("ci") of chris');

      const endedNone = cli_spawn(['--end', 'nobody'], env);
      expect(endedNone.status).toBe(1);
      expect(endedNone.stderr).toContain('no session for nobody');

      writeFileSync(join(dir, 'key.pem'), 'KEY');
      writeFileSync(join(dir, 'oci.cfg'), `[DEFAULT]\nuser=u\nfingerprint=f\ntenancy=t\nregion=r\nkey_file=${join(dir, 'key.pem')}\n`);
      const creds = await entry_run(['--creds', 'chris', '--oci', join(dir, 'oci.cfg')], env);
      expect(creds.logs.join('\n')).toContain("filed chris's OCI key");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  it('serves in local and launcher modes and reports configuration or secret refusals', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'porter-serve-'));
    try {
      const stateDir = join(dir, 'state');
      const noCube = cli_spawn([], { PORTER_STATE_DIR: stateDir });
      expect(noCube.status).toBe(1);
      expect(noCube.stderr).toContain('PORTER_CUBE_URL is required');

      const local = await entry_run([], {
        PORTER_CUBE_URL: 'https://cube.example.org/api/v1/',
        PORTER_STATE_DIR: stateDir,
        PORTER_SWEEP_SECONDS: '15',
        HTTP_PROXY: 'http://user:secret@proxy.example.org:8080',
      });
      expect(local.exitCode).toBeNull();
      expect(local.builtArg).toMatchObject({ sweepMs: 15_000 });
      expect(local.logs.join('\n')).toContain('PORTER at http://127.0.0.1:');
      expect(local.logs.join('\n')).toContain('chell:');
      expect(local.logs.join('\n')).toContain('HTTP_PROXY');
      expect(local.logs.join('\n')).toContain('secret: made up for this run');

      const badLauncherSecret = cli_spawn([], {
        PORTER_CUBE_URL: 'https://cube.example.org/api/v1/',
        PORTER_STATE_DIR: stateDir,
        PORTER_BERTHS: 'launcher',
        PORTER_LAUNCHER: '/run/launcher.sock',
        PORTER_LAUNCHER_SECRET_FILE: join(dir, 'missing-secret'),
      });
      expect(badLauncherSecret.status).toBe(1);
      expect(badLauncherSecret.stderr).toContain('missing-secret');

      const secretFile = join(dir, 'launcher.secret');
      writeFileSync(secretFile, 's'.repeat(40), { mode: 0o600 });
      chmodSync(secretFile, 0o600);
      const launcher = await entry_run([], {
        PORTER_CUBE_URL: 'https://cube.example.org/api/v1/',
        PORTER_STATE_DIR: stateDir,
        PORTER_BERTHS: 'launcher',
        PORTER_LAUNCHER: '/run/launcher.sock',
        PORTER_LAUNCHER_SECRET_FILE: secretFile,
        PORTER_SECRET: 'a-fixed-secret-over-twenty-chars',
        PORTER_PUBLIC_ORIGIN: 'https://porter.example.org',
        PORTER_TRUSTED_PROXIES: 'loopback',
      });
      expect(launcher.exitCode).toBeNull();
      expect(launcher.builtArg).toMatchObject({ installed: {}, logoutEnds: true });
      expect(launcher.logs.join('\n')).toContain('started by the launcher at /run/launcher.sock');
      expect(launcher.logs.join('\n')).toContain('forwarded headers believed from loopback');
      expect(launcher.logs.join('\n')).not.toContain('secret: made up for this run');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
