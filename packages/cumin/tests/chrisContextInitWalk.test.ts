/**
 * @file ChrisContext.init's walk of the configuration tree: the order it
 * asks storage in, a user with no saved URL, and a user directory that is
 * gone by the time it is read. Also chrisContextURL_parse's first plugin
 * key.
 */

jest.mock('../src/plugins/chrisPlugins', () => ({
  ChRISPlugin: jest.fn(),
  ChRISPluginGroup: jest.fn(),
  ChRISPluginInstanceGroup: jest.fn(),
  plugin_registerDirect: jest.fn(),
}));

import * as path from 'path';
import { IStorageProvider } from '../src/io/io';
import { ChrisContext, chrisContextURL_parse } from '../src/context/chrisContext';
import { config_init, connectionConfig } from '../src/config/config';

/** A storage of paths in memory that logs every ask. */
class LoggingStorage implements IStorageProvider {
  files = new Map<string, string>();
  dirs = new Set<string>();
  gone = new Set<string>();
  log: string[] = [];
  async read(p: string): Promise<string | null> {
    this.log.push(`read ${p}`);
    return this.files.has(p) ? (this.files.get(p) as string) : null;
  }
  async readBinary(): Promise<ArrayBuffer | null> {
    return null;
  }
  async write(p: string, d: string): Promise<void> {
    this.files.set(p, d);
  }
  async remove(p: string): Promise<void> {
    this.files.delete(p);
  }
  async mkdir(p: string): Promise<void> {
    this.dirs.add(p);
  }
  async exists(p: string): Promise<boolean> {
    this.log.push(`exists ${p}`);
    return !this.gone.has(p) && (this.files.has(p) || this.dirs.has(p));
  }
  async readdir(p: string): Promise<string[]> {
    this.log.push(`readdir ${p}`);
    const prefix: string = p.endsWith('/') ? p : p + '/';
    const names: Set<string> = new Set<string>();
    for (const key of [...this.files.keys(), ...this.dirs]) {
      if (key.startsWith(prefix)) names.add(key.slice(prefix.length).split('/')[0] as string);
    }
    return [...names].sort();
  }
  async isDirectory(p: string): Promise<boolean> {
    this.log.push(`isDirectory ${p}`);
    return this.dirs.has(p);
  }
  join(...parts: string[]): string {
    return path.join(...parts);
  }
  basename(p: string): string {
    return path.basename(p);
  }
}

const XDG: string = '/tmp/cumin-ctx-walk-test';
const CONFIG_DIR: string = path.join(XDG, '@fnndsc/cumin');
const URL_A: string = 'http://cube.local/api/v1/';

const store: LoggingStorage = new LoggingStorage();
beforeAll(async () => {
  process.env.XDG_CONFIG_HOME = XDG;
  await config_init(store);
});
beforeEach(() => {
  store.files.clear();
  store.dirs.clear();
  store.gone.clear();
  store.dirs.add(CONFIG_DIR);
  store.log = [];
});

describe('ChrisContext.init walk', () => {
  it('asks storage in one order: the users, then each user\'s URL, then each URL\'s files', async () => {
    const amy: string = path.join(CONFIG_DIR, 'amy');
    const bob: string = path.join(CONFIG_DIR, 'bob');
    const amyURL: string = path.join(amy, connectionConfig.uri_convertToDir(URL_A));
    store.dirs.add(amy);
    store.dirs.add(amyURL);
    store.dirs.add(bob);
    store.files.set(path.join(CONFIG_DIR, 'loose.txt'), 'x');
    store.files.set(path.join(amy, 'chrisurl.txt'), URL_A);
    store.files.set(path.join(amy, 'note.txt'), 'n');
    store.files.set(path.join(amyURL, 'cwd.txt'), '/home/amy');
    store.log = [];
    const context: ChrisContext = new ChrisContext();
    await context.init();
    const amyFiles: string[] = ['cwd.txt', 'feed.txt', 'plugin.txt', 'pacsserver.txt', '@fnndsc_cumin_token.txt'].map((file: string): string => `read ${path.join(amyURL, file)}`);
    expect(store.log).toEqual([
      `exists ${CONFIG_DIR}`,
      `readdir ${CONFIG_DIR}`,
      `isDirectory ${amy}`,
      `isDirectory ${bob}`,
      `isDirectory ${path.join(CONFIG_DIR, 'loose.txt')}`,
      `read ${path.join(CONFIG_DIR, 'lastUser.txt')}`,
      'read ',
      `exists ${path.join(amy, 'chrisurl.txt')}`,
      `read ${path.join(amy, 'chrisurl.txt')}`,
      `exists ${amy}`,
      `readdir ${amy}`,
      `isDirectory ${path.join(amy, 'chrisurl.txt')}`,
      `isDirectory ${amyURL}`,
      `isDirectory ${path.join(amy, 'note.txt')}`,
      ...amyFiles,
      `exists ${path.join(bob, 'chrisurl.txt')}`,
      `exists ${bob}`,
      `readdir ${bob}`,
    ]);
    const users = context.fullContext_get().users;
    expect(Object.keys(users)).toEqual(['amy', 'bob']);
    expect(users['amy']?.currentURL).toBe(URL_A);
    expect(users['amy']?.urls[URL_A]?.folder).toBe('/home/amy');
    expect(users['bob']).toEqual({ urls: {}, currentURL: null });
  });

  it('keeps a user whose directory is gone by the time it is read, with nothing under it', async () => {
    const cal: string = path.join(CONFIG_DIR, 'cal');
    store.dirs.add(cal);
    store.dirs.add(path.join(cal, 'http:__x'));
    store.gone.add(cal);
    const context: ChrisContext = new ChrisContext();
    await context.init();
    expect(context.fullContext_get().users['cal']).toEqual({ urls: {}, currentURL: null });
    expect(store.log).not.toContain(`readdir ${cal}`);
  });
});

describe('chrisContextURL_parse plugin key', () => {
  it('takes the first key that names a plugin and no later one', async () => {
    const parsed = await chrisContextURL_parse('chris@https://cube/api/v1/?folder=/home&pluginid=7&plugin=9');
    expect(parsed).toMatchObject({ user: 'chris', URL: 'https://cube/api/v1/', folder: '/home', plugin: '7', feed: null });
  });

  it('reads no query when there is none', async () => {
    expect(await chrisContextURL_parse('https://cube/api/v1/')).toMatchObject({ URL: 'https://cube/api/v1/', folder: null, feed: null, plugin: null, user: null });
  });
});
