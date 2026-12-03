/**
 * @file ChRISConnection.context_set when a context names only a URL or only a
 * user: what is written, what is told, and the name each change of identity
 * says. The context and config modules are mocked at their seams; a fake
 * storage provider holds the token.
 */

jest.mock('../src/chrisapi/adapter', () => ({
  ...jest.requireActual('../src/chrisapi/adapter'),
  authToken_get: jest.fn(),
  client_create: jest.fn(),
  token_verify: jest.fn(),
}));
jest.mock('../src/config/config', () => ({
  config_init: jest.fn(),
  connectionConfig: {
    tokenFilepath: '/cfg/token',
    context_set: jest.fn(async () => undefined),
    chrisURL_load: jest.fn(async () => 'https://cube/api/v1/'),
  },
}));
jest.mock('../src/context/chrisContext', () => ({
  chrisContextURL_parse: jest.fn(),
  chrisContext: { current_set: jest.fn() },
  Context: {
    ChRISuser: 'user', ChRISURL: 'url', ChRISfolder: 'folder',
    ChRISfeed: 'feed', ChRISplugin: 'plugin',
  },
}));
jest.mock('../src/io/chrisIO', () => ({
  chrisIO: { storageProvider_set: jest.fn() },
}));

import { client_create } from '../src/chrisapi/adapter';
import { chrisContextURL_parse, chrisContext } from '../src/context/chrisContext';
import { ChRISConnection } from '../src/connect/chrisConnection';
import { identityChange_listen } from '../src/connect/identityEpoch';
import { errorStack } from '../src/error/errorStack';
import { ConnectionConfig } from '../src/config/config';
import { IStorageProvider } from '../src/io/io';

process.env['XDG_CACHE_HOME'] = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'connection-move-')) as string;

const mockClientCreate: jest.Mock = client_create as unknown as jest.Mock;
const mockParse: jest.Mock = chrisContextURL_parse as unknown as jest.Mock;
const mockContextSet: jest.Mock = chrisContext.current_set as unknown as jest.Mock;

/** A connection over a fake store, with its config's mocks in reach. */
interface Rig {
  conn: ChRISConnection;
  files: Record<string, string>;
  configSet: jest.Mock;
}

function rig_make(files: Record<string, string>, loadedURL: string | null): Rig {
  const configSet: jest.Mock = jest.fn(async () => undefined);
  const config: ConnectionConfig = {
    tokenFilepath: '/cfg/token',
    context_set: configSet,
    chrisURL_load: jest.fn(async () => loadedURL),
  } as unknown as ConnectionConfig;
  const storage: IStorageProvider = {
    read: jest.fn(async (path: string) => {
      if (!(path in files)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return files[path];
    }),
    write: jest.fn(async (path: string, data: string) => { files[path] = data; }),
    remove: jest.fn(async (path: string) => { delete files[path]; }),
  } as unknown as IStorageProvider;
  return { conn: new ChRISConnection(config, storage), files, configSet };
}

let heard: Array<string | null> = [];
let stop: () => void = (): void => undefined;
beforeEach(() => {
  jest.clearAllMocks();
  errorStack.type_clear('error');
  heard = [];
  stop = identityChange_listen((now: string | null): void => { heard.push(now); });
  mockClientCreate.mockReturnValue({});
  mockContextSet.mockResolvedValue(true);
});
afterEach(() => { stop(); });

describe('context_set naming only a URL', () => {
  it('writes the URL alone, with no user, and says who is connected by the URL', async () => {
    const { conn, configSet }: Rig = rig_make({ '/cfg/token': 'T' }, 'https://unused/api/v1/');
    mockParse.mockResolvedValue({ user: null, URL: 'https://cube/api/v1/', folder: null, feed: null, plugin: null });
    expect(await conn.context_set('https://cube/api/v1/')).toBe(true);
    expect(mockContextSet.mock.calls).toEqual([['url', 'https://cube/api/v1/']]);
    expect(configSet.mock.calls).toEqual([['', 'https://cube/api/v1/']]);
    expect(heard).toEqual(['@https://cube/api/v1/']);
  });

  it('named again after its token was lost and came back, says who is connected again', async () => {
    const { conn, files }: Rig = rig_make({ '/cfg/token': 'T' }, null);
    mockParse.mockResolvedValue({ user: null, URL: 'https://cube/api/v1/', folder: null, feed: null, plugin: null });
    await conn.context_set('https://cube/api/v1/');
    delete files['/cfg/token'];
    expect(await conn.authToken_get(true)).toBeNull();
    files['/cfg/token'] = 'T2';
    heard = [];
    expect(await conn.context_set('https://cube/api/v1/')).toBe(true);
    expect(heard).toEqual(['@https://cube/api/v1/']);
  });
});

describe('context_set naming only a user', () => {
  it('writes the user with an empty URL, and with no CUBE known says the user alone', async () => {
    const { conn, configSet }: Rig = rig_make({ '/cfg/token': 'T' }, null);
    mockParse.mockResolvedValue({ user: 'chris', URL: null, folder: null, feed: null, plugin: null });
    expect(await conn.context_set('chris@')).toBe(true);
    expect(mockContextSet.mock.calls).toEqual([['user', 'chris']]);
    expect(configSet.mock.calls).toEqual([['chris', '']]);
    expect(heard).toEqual(['chris@']);
  });

  it('named again after its token was lost and came back, says the user alone again', async () => {
    const { conn, files }: Rig = rig_make({ '/cfg/token': 'T' }, null);
    mockParse.mockResolvedValue({ user: 'chris', URL: null, folder: null, feed: null, plugin: null });
    await conn.context_set('chris@');
    delete files['/cfg/token'];
    expect(await conn.authToken_get(true)).toBeNull();
    files['/cfg/token'] = 'T2';
    heard = [];
    expect(await conn.context_set('chris@')).toBe(true);
    expect(heard).toEqual(['chris@']);
  });

  it('with no token saved, the change says nobody is connected', async () => {
    const { conn }: Rig = rig_make({}, 'https://cube/api/v1/');
    mockParse.mockResolvedValue({ user: 'chris', URL: 'https://cube/api/v1/', folder: null, feed: null, plugin: null });
    expect(await conn.context_set('chris@https://cube/api/v1/')).toBe(true);
    expect(heard).toEqual([null]);
  });
});

describe('context_set when the context refuses the user', () => {
  it('does not ask for the URL once the user was refused, but writes both to the config, and answers false', async () => {
    const { conn, configSet }: Rig = rig_make({ '/cfg/token': 'T' }, null);
    mockContextSet.mockResolvedValueOnce(false);
    mockParse.mockResolvedValue({ user: 'chris', URL: 'https://cube/api/v1/', folder: '/home/chris', feed: null, plugin: null });
    expect(await conn.context_set('chris@https://cube/api/v1/?folder=/home/chris')).toBe(false);
    expect(mockContextSet.mock.calls).toEqual([['user', 'chris']]);
    expect(configSet.mock.calls).toEqual([['chris', 'https://cube/api/v1/'], ['chris', 'https://cube/api/v1/']]);
  });

  it('a failed write that names the same identity again keeps who is connected and says no change', async () => {
    const { conn }: Rig = rig_make({ '/cfg/token': 'T' }, null);
    mockClientCreate.mockReturnValue({ of: 'chris' });
    mockParse.mockResolvedValue({ user: 'chris', URL: 'https://cube/api/v1/', folder: null, feed: null, plugin: null });
    await conn.context_set('chris@https://cube/api/v1/');
    heard = [];
    mockContextSet.mockRejectedValueOnce(new Error('the disk is full'));
    await expect(conn.context_set('chris@https://cube/api/v1/')).rejects.toThrow('the disk is full');
    expect(heard).toEqual([]);
    expect(conn.connection_isConnected()).toBe(true);
    expect(await conn.client_get()).toEqual({ of: 'chris' });
  });

  it('keeps a user the connection already has when the context names only the URL', async () => {
    const { conn, configSet }: Rig = rig_make({ '/cfg/token': 'T' }, null);
    mockParse.mockResolvedValue({ user: 'chris', URL: 'https://cube/api/v1/', folder: null, feed: null, plugin: null });
    await conn.context_set('chris@https://cube/api/v1/');
    configSet.mockClear();
    heard = [];
    mockParse.mockResolvedValue({ user: null, URL: 'https://other/api/v1/', folder: null, feed: null, plugin: null });
    expect(await conn.context_set('https://other/api/v1/')).toBe(true);
    expect(configSet.mock.calls).toEqual([['chris', 'https://other/api/v1/']]);
    expect(heard).toEqual(['chris@https://other/api/v1/']);
  });
});
