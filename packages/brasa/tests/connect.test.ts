/**
 * @file Tests for the two headless ways into a session: the saved-session
 * restore, and the token hand-over from a door that already logged in.
 */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { cuminMock_install } from './support/cuminMock.js';

const mockContextSet = jest.fn(async () => true);
cuminMock_install(() => ({
  chrisContext: { current_set: mockContextSet },
  Context: { ChRISuser: 'user', ChRISURL: 'url', ChRISfeed: 'feed', ChRISplugin: 'plugin' },
}));
const mockGetSingle = jest.fn(async () => ({ user: 'chris', URL: 'https://cube/api/v1/', folder: '/home/chris' }));
jest.unstable_mockModule('@fnndsc/salsa', () => ({ context_getSingle: mockGetSingle }));

const mockConnectWithToken = jest.fn();
const mockConnectWithPassword = jest.fn<(given: { user: string; password: string; url: string }) => Promise<string | null>>();
const mockAuthTokenGet = jest.fn();
const mockClientGet = jest.fn();
const mockTokenCheck = jest.fn<(url: string, token: string) => Promise<void>>();
const sessionState: { offline: boolean } = { offline: true };
jest.unstable_mockModule('../src/session/index.js', () => ({
  session: {
    connection: {
      connection_connectWithToken: mockConnectWithToken,
      connection_connect: mockConnectWithPassword,
      authToken_get: mockAuthTokenGet,
      client_get: mockClientGet,
      token_check: mockTokenCheck,
    },
    get offline(): boolean { return sessionState.offline; },
    set offline(value: boolean) { sessionState.offline = value; },
  },
}));

const { sessionFromSaved_connect,
  SAVED_TOKEN_RETRY_MS, sessionWithToken_connect, sessionWithPassword_connect, sessionContext_get } = await import('../src/chris/connect.js');

beforeEach(() => {
  jest.clearAllMocks();
  sessionState.offline = false;
  mockGetSingle.mockResolvedValue({ user: 'chris', URL: 'https://cube/api/v1/', folder: '/home/chris' });
});

describe('sessionFromSaved_connect', () => {
  it('restores when the saved token is accepted by the server', async () => {
    mockAuthTokenGet.mockResolvedValue('SAVED');
    mockClientGet.mockResolvedValue({});
    mockTokenCheck.mockResolvedValue(undefined);
    const result = await sessionFromSaved_connect();
    expect(result.status).toBe('restored');
    expect(sessionState.offline).toBe(false);
    expect(mockAuthTokenGet).toHaveBeenCalledWith(true);
    // users/, never the root: the root is the feed list (#1280).
    expect(mockTokenCheck).toHaveBeenCalledWith('https://cube/api/v1/', 'SAVED');
  });

  it('reports no context when nothing was saved', async () => {
    mockGetSingle.mockResolvedValue({ user: '', URL: '', folder: '' });
    await expect(sessionFromSaved_connect()).resolves.toMatchObject({ status: 'no-context' });
    expect(mockAuthTokenGet).not.toHaveBeenCalled();
  });

  it('goes offline when the context has no token', async () => {
    mockAuthTokenGet.mockResolvedValue(null);
    await expect(sessionFromSaved_connect()).resolves.toMatchObject({ status: 'no-token' });
    expect(sessionState.offline).toBe(true);
  });

  it('goes offline when no client can be made', async () => {
    mockAuthTokenGet.mockResolvedValue('SAVED');
    mockClientGet.mockResolvedValue(null);
    await expect(sessionFromSaved_connect()).resolves.toMatchObject({ status: 'no-client' });
    expect(sessionState.offline).toBe(true);
  });

  it('goes offline with the server\'s reason when the token is rejected', async () => {
    mockAuthTokenGet.mockResolvedValue('STALE');
    mockClientGet.mockResolvedValue({});
    mockTokenCheck.mockRejectedValue(new Error('401'));
    const result = await sessionFromSaved_connect();
    expect(result.status).toBe('invalid-token');
    expect(result.error).toBe('401');
    expect(sessionState.offline).toBe(true);
  });

  it('asks a silent CUBE once more before giving up, and a second answer restores', async () => {
    jest.useFakeTimers();
    mockAuthTokenGet.mockResolvedValue('SAVED');
    mockTokenCheck
      .mockRejectedValueOnce(new Error('No server response!'))
      .mockResolvedValueOnce(undefined);
    mockClientGet.mockResolvedValue({});
    const pending = sessionFromSaved_connect();
    await jest.advanceTimersByTimeAsync(SAVED_TOKEN_RETRY_MS);
    await expect(pending).resolves.toMatchObject({ status: 'restored' });
    expect(mockTokenCheck).toHaveBeenCalledTimes(2);
    jest.useRealTimers();
  });

  it('a CUBE that never answers is unreachable, not a refused token', async () => {
    jest.useFakeTimers();
    mockAuthTokenGet.mockResolvedValue('SAVED');
    mockClientGet.mockResolvedValue({});
    mockTokenCheck.mockRejectedValue(new Error('No server response!'));
    const pending = sessionFromSaved_connect();
    await jest.advanceTimersByTimeAsync(SAVED_TOKEN_RETRY_MS);
    const result = await pending;
    expect(result.status).toBe('unreachable');
    expect(result.error).toBe('No server response!');
    jest.useRealTimers();
  });
});

describe('sessionWithToken_connect', () => {
  it('connects, comes online, and sets the identity without touching the working directory', async () => {
    mockConnectWithToken.mockResolvedValue({ connected: true });
    const result = await sessionWithToken_connect('chris', 'https://cube/api/v1/', 'MINTED');
    expect(result.status).toBe('connected');
    expect(result.context.user).toBe('chris');
    expect(sessionState.offline).toBe(false);
    expect(mockConnectWithToken).toHaveBeenCalledWith({ user: 'chris', url: 'https://cube/api/v1/', token: 'MINTED' });
    const set: string[] = mockContextSet.mock.calls.map((call: unknown[]): string => String(call[0]));
    expect(set).toEqual(['user', 'url', 'feed', 'plugin']);
  });

  it('stays offline on a refusal and carries the reason', async () => {
    mockConnectWithToken.mockResolvedValue({ connected: false, reason: 'the server said no' });
    const result = await sessionWithToken_connect('chris', 'https://cube/api/v1/', 'STALE');
    expect(result.status).toBe('refused');
    expect(result.error).toBe('the server said no');
    expect(sessionState.offline).toBe(true);
    expect(mockContextSet).not.toHaveBeenCalled();
  });
});

describe('sessionWithPassword_connect', () => {
  it('connects, comes online, and sets the identity without touching the working directory', async () => {
    sessionState.offline = true;
    mockConnectWithPassword.mockResolvedValue('ISSUED-TOKEN');
    await sessionWithPassword_connect('chris', 'https://cube/api/v1/', 'secret');
    expect(sessionState.offline).toBe(false);
    expect(mockConnectWithPassword).toHaveBeenCalledWith({ user: 'chris', password: 'secret', url: 'https://cube/api/v1/' });
    const set: string[] = mockContextSet.mock.calls.map((call: unknown[]): string => String(call[0]));
    expect(set).toEqual(['user', 'url', 'feed', 'plugin']);
  });

  it('takes a login that issued no token for a failure: the session and its context stay as they were', async () => {
    sessionState.offline = true;
    mockConnectWithPassword.mockResolvedValue(null);
    await expect(sessionWithPassword_connect('chris', 'https://cube/api/v1/', 'secret')).rejects.toThrow('no token');
    expect(sessionState.offline).toBe(true);
    expect(mockContextSet).not.toHaveBeenCalled();
  });

  it('throws a refusal and leaves the session and its context as they were', async () => {
    sessionState.offline = true;
    mockConnectWithPassword.mockRejectedValue(new Error('Unable to log in with provided credentials.'));
    await expect(sessionWithPassword_connect('chris', 'https://cube/api/v1/', 'wrong')).rejects.toThrow('Unable to log in');
    expect(sessionState.offline).toBe(true);
    expect(mockContextSet).not.toHaveBeenCalled();
  });
});

describe('sessionContext_get', () => {
  it('answers the session\'s context as it stands', async () => {
    await expect(sessionContext_get()).resolves.toEqual({ user: 'chris', URL: 'https://cube/api/v1/', folder: '/home/chris' });
  });
});
