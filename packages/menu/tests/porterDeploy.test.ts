/**
 * @file The stratus→porter deploy contract, spelled once.
 *
 * Stratus writes `porter.env` and `launcher.env` with these names, and
 * porter and its berth launcher read them back; the port and the launcher's
 * file names are the same on both sides of the VM.
 */
import { describe, it, expect } from '@jest/globals';
import { PORTER_ENV_NAMES, BERTH_LAUNCHER_ENV_NAMES, PORTER_DEFAULT_PORT, BERTH_LAUNCHER_SECRET_FILE, BERTH_POLICY_FILE } from '../src/porterDeploy';

describe('porter deploy contract', () => {
  it('names what stratus writes into porter.env among what porter reads', () => {
    for (const name of ['PORTER_CUBE_URL', 'PORTER_STATE_DIR', 'PORTER_HOST', 'PORTER_PORT', 'PORTER_PUBLIC_ORIGIN', 'PORTER_TRUSTED_PROXIES', 'PORTER_SECRET', 'PORTER_BERTHS', 'PORTER_LAUNCHER', 'PORTER_LAUNCHER_SECRET_FILE']) {
      expect(PORTER_ENV_NAMES).toContain(name);
    }
  });

  it('names the operator knobs porter reads besides', () => {
    for (const name of ['PORTER_CHELL', 'PORTER_COOKIE_HOURS', 'PORTER_IDLE_HOURS', 'PORTER_TOKEN_DAYS', 'PORTER_TOKENS_FILE', 'PORTER_SOUNDS_DIR']) {
      expect(PORTER_ENV_NAMES).toContain(name);
    }
    expect(PORTER_ENV_NAMES.every((name: string): boolean => name.startsWith('PORTER_'))).toBe(true);
  });

  it('names what stratus writes into launcher.env among what the launcher reads', () => {
    for (const name of ['BERTH_LAUNCHER_LISTEN', 'BERTH_LAUNCHER_SECRET_FILE', 'BERTH_POLICY_FILE', 'BERTH_PROFILE', 'BERTH_PORTER_CONTAINER', 'BERTH_CUBE_HOST']) {
      expect(BERTH_LAUNCHER_ENV_NAMES).toContain(name);
    }
    for (const name of ['BERTH_DOCKER_SOCKET', 'BERTH_IMAGE', 'BERTH_PREFIX', 'BERTH_CUBE_NETWORK']) {
      expect(BERTH_LAUNCHER_ENV_NAMES).toContain(name);
    }
  });

  it('keeps the port and the launcher files', () => {
    expect(PORTER_DEFAULT_PORT).toBe(4180);
    expect(BERTH_LAUNCHER_SECRET_FILE).toBe('launcher.secret');
    expect(BERTH_POLICY_FILE).toBe('policy.json');
  });

  it('names each variable once', () => {
    expect(new Set(PORTER_ENV_NAMES).size).toBe(PORTER_ENV_NAMES.length);
    expect(new Set(BERTH_LAUNCHER_ENV_NAMES).size).toBe(BERTH_LAUNCHER_ENV_NAMES.length);
  });
});
