/**
 * @file Tests a password login at boot: the row says what the login did,
 * and the context is read after it.
 */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';

const mockConnect = jest.fn<(user: string, url: string, password: string) => Promise<void>>();
const mockContextGet = jest.fn<() => Promise<{ user: string; URL: string }>>();
const mockSpinnerStop = jest.fn();
jest.unstable_mockModule('@fnndsc/brasa', () => ({
  sessionWithPassword_connect: mockConnect,
  sessionContext_get: mockContextGet,
  spinner: { start: jest.fn(), stop: mockSpinnerStop },
}));

const { passwordLogin_run } = await import('../src/core/passwordLogin.js');

describe('passwordLogin_run', () => {
  const rowLog = jest.fn<(status: string, label: string, message: string) => void>();
  let errors: jest.SpiedFunction<typeof console.error>;
  let logs: jest.SpiedFunction<typeof console.log>;

  beforeEach(() => {
    jest.clearAllMocks();
    errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    logs = jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  it('says Connected once the login took, then reads the context', async () => {
    mockConnect.mockResolvedValue(undefined);
    mockContextGet.mockResolvedValue({ user: 'chris', URL: 'https://cube/api/v1/' });

    const result = await passwordLogin_run('chris', 'https://cube/api/v1/', 'secret', true, { row_log: rowLog });

    expect(result).toEqual({ ok: true, value: { user: 'chris', URL: 'https://cube/api/v1/' } });
    expect(rowLog).toHaveBeenCalledWith('ok', 'Connect', 'Connected to https://cube/api/v1/');
    expect(logs).toHaveBeenCalledWith(expect.stringContaining('Connection established'));
    // The spinner stops and the row lands before the context is read.
    expect(mockSpinnerStop.mock.invocationCallOrder[0]).toBeLessThan(mockContextGet.mock.invocationCallOrder[0] as number);
    expect(rowLog.mock.invocationCallOrder[0]).toBeLessThan(mockContextGet.mock.invocationCallOrder[0] as number);
  });

  it('never says a failed context read was a failed login', async () => {
    mockConnect.mockResolvedValue(undefined);
    mockContextGet.mockRejectedValue(new Error('context unreadable'));

    await expect(passwordLogin_run('chris', 'https://cube/api/v1/', 'secret', false, { row_log: rowLog })).rejects.toThrow('context unreadable');

    expect(rowLog).toHaveBeenCalledWith('ok', 'Connect', 'Connected to https://cube/api/v1/');
    expect(rowLog).not.toHaveBeenCalledWith('fail', 'Connect', expect.anything());
    expect(errors).not.toHaveBeenCalledWith(expect.stringContaining('Connection failed'));
  });

  it('says Connection failed when the login was refused, and reads nothing', async () => {
    mockConnect.mockRejectedValue(new Error('https://cube/api/v1/ issued no token for chris'));

    const result = await passwordLogin_run('chris', 'https://cube/api/v1/', 'secret', true, { row_log: rowLog });

    expect(result.ok).toBe(false);
    expect(rowLog).toHaveBeenCalledWith('fail', 'Connect', 'https://cube/api/v1/ issued no token for chris');
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('Connection failed'));
    expect(mockContextGet).not.toHaveBeenCalled();
    expect(mockSpinnerStop).toHaveBeenCalledTimes(1);
  });
});
