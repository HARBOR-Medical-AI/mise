/**
 * @file ChRIS Context Management
 *
 * This module manages the context of the ChRIS session, including the current user,
 * URL, feed, folder, and plugin. It interacts with the session configuration to
 * persist and retrieve context information.
 *
 * @module
 */

import { sessionConfig, config_init, ConnectionConfig } from "../config/config.js";
import * as path from "path";
import type { IStorageProvider } from "../io/io.js";
import { QueryHits } from "../utils/keypair.js";
import { Searchable } from "../utils/searchable.js";
import { ChRISPlugin } from "../plugins/chrisPlugins.js";
import { listCache_get } from "../cache/index.js";
import { errorStack } from "../error/errorStack.js";

/**
 * Enum defining the types of context available in ChRIS.
 */
export enum Context {
  ChRISURL = "URL",
  ChRISuser = "user",
  ChRISfolder = "folder",
  ChRISfeed = "feed",
  ChRISplugin = "plugin",
  PACSserver = "pacsserver",
}

/**
 * Interface representing the context associated with a specific URL.
 */
export interface URLContext {
  folder: string | null;
  feed: string | null;
  plugin: string | null;
  pacsserver: string | null;
  token: string | null;
}

/**
 * Interface representing a single context, extending URLContext with URL and user.
 */
export interface SingleContext extends URLContext {
  URL: string | null;
  user: string | null;
}

/**
 * Interface representing the context for a user, including multiple URLs.
 */
export interface UserContext {
  urls: {
    [url: string]: URLContext;
  };
  currentURL: string | null;
}

/**
 * Interface representing the full context of the application, including multiple users.
 */
export interface FullContext {
  users: {
    [user: string]: UserContext;
  };
  currentUser: string | null;
  currentURL: string | null;
}

/**
 * Parses a ChRIS context URL string into a SingleContext object.
 *
 * @param url - The context URL string to parse.
 * @returns A Promise resolving to a SingleContext object.
 */
export async function chrisContextURL_parse(
  url: string
): Promise<SingleContext> {
  const result: SingleContext = {
    URL: null,
    user: null,
    folder: null,
    feed: null,
    plugin: null,
    pacsserver: null,
    token: null,
  };

  // Split the URL at the @ symbol
  const parts: string[] = url.split("@");
  if (parts.length > 1) {
    result.user = parts[0];
    url = parts[1];
  }

  const urlMatch: RegExpMatchArray | null = url.match(/(https?:\/\/[^?]+)/);
  if (urlMatch) {
    result.URL = urlMatch[1];
  }

  const queryString: string = url.split("?")[1];
  // Note: token is not present in the URL, so it remains null
  if (!queryString) return result;
  const queryParams: URLSearchParams = new URLSearchParams(queryString);

  result.folder = queryParams.get("folder");
  result.feed = queryParams.get("feed");

  // Handle 'plugin' matches with an "includes" vs "equals"
  for (const [key, value] of queryParams.entries()) {
    if (!key.includes("plugin")) continue;
    if (value.includes(":")) {
      result.plugin = await searchable_resolveID(value);
    } else {
      result.plugin = value;
    }
    break; // Stop after finding the first match
  }
  return result;
}

/**
 * The names of the directories directly under a directory, in the order
 * storage lists them.
 *
 * @param storage - The storage to ask.
 * @param dir - The directory.
 * @returns The subdirectories' names.
 */
async function subdirectories_list(storage: IStorageProvider, dir: string): Promise<string[]> {
  const files: string[] = await storage.readdir(dir);
  const subdirectories: string[] = [];
  for (const file of files) {
    if (await storage.isDirectory(path.join(dir, file))) {
      subdirectories.push(file);
    }
  }
  return subdirectories;
}

/**
 * Helper to get plugin ID from a searchable string.
 *
 * @param searchable - The searchable string or object to search for.
 * @returns A Promise resolving to the plugin ID or null.
 */
async function searchable_resolveID(searchable: string | Searchable): Promise<string | null> {
  const searchableObj: Searchable = typeof searchable === 'string'
    ? Searchable.from(searchable)
    : searchable;

  const plugin: ChRISPlugin = new ChRISPlugin();
  const ids: QueryHits | null = await plugin.pluginIDs_getFromSearchable(
    searchableObj
  );
  if (ids && ids.hits.length > 0) {
    const id: number = ids.hits[0] as number;
    const ID: string = id.toString();
    return ID;
  }
  errorStack.stack_push('error', `Could not resolve searchable "${searchable}" to a plugin ID.`);
  return null;
}

/**
 * Manages the ChRIS session context.
 */
export class ChrisContext {
  private fullContext: FullContext = {
    users: {},
    currentUser: null,
    currentURL: null,
  };

  private _singleContext: SingleContext = {
    URL: null,
    user: null,
    folder: null,
    feed: null,
    plugin: null,
    pacsserver: null,
    token: null,
  };

  get singleContext(): SingleContext {
    return this._singleContext;
  }

  constructor() {
    // Initialize is async, so we can't await it in constructor.
    // Consumers should rely on the state being eventually consistent or call methods that ensure initialization.
    // this.init(); // Removed to avoid accessing uninitialized sessionConfig
  }

  /**
   * Initializes the context by loading data from the configuration directory.
   */
  async init(): Promise<void> {
    const configDir: string = sessionConfig.connection.configDir;
    const storage = sessionConfig.connection.storage;

    if (!(await storage.exists(configDir))) {
      return;
    }

    const users: string[] = await subdirectories_list(storage, configDir);

    this.fullContext.currentUser = await sessionConfig.connection.lastUser_load();
    const currentURL: string | null = await sessionConfig.connection.chrisURL_load();
    this.fullContext.currentURL = currentURL;

    for (const user of users) {
      this.fullContext.users[user] = { urls: {}, currentURL: null };
      const userDir: string = path.join(configDir, user);
      const chrisURLFile = path.join(
        userDir,
        sessionConfig.connection.chrisURLfile
      );
      if (await storage.exists(chrisURLFile)) {
        this.fullContext.users[user].currentURL = await storage.read(chrisURLFile);
      }
      
      if (!(await storage.exists(userDir))) continue;

      const urlDirs: string[] = await subdirectories_list(storage, userDir);

      for (const urlDir of urlDirs) {
        let url: string = (
          sessionConfig.connection as ConnectionConfig
        ).dir_convertToUri(urlDir);
        
        this.fullContext.users[user].urls[url] = {
          folder: await storage.read(path.join(userDir, urlDir, sessionConfig.cwdFile)),
          feed: await storage.read(path.join(userDir, urlDir, sessionConfig.feedFile)),
          plugin: await storage.read(
            path.join(userDir, urlDir, sessionConfig.pluginFile)
          ),
          pacsserver: await storage.read(
            path.join(userDir, urlDir, sessionConfig.pacsserverFile)
          ),
          token: await storage.read(
            path.join(userDir, urlDir, sessionConfig.connection.tokenFile)
          ),
        };
      }
    }
  }

  /**
   * Get the full context object.
   * @returns The full context.
   */
  fullContext_get(): FullContext {
    return this.fullContext;
  }

  async ChRISURL_get(): Promise<string | null> {
    return sessionConfig.connection.chrisURL_load();
  }

  async ChRISuser_get(): Promise<string | null> {
    return sessionConfig.connection.lastUser_load();
  }

  async ChRISfolder_get(): Promise<string | null> {
    return sessionConfig.pathContext_get();
  }

  async ChRISfeed_get(): Promise<string | null> {
    return sessionConfig.feedContext_get();
  }

  async ChRISfolder_set(path: string): Promise<boolean> {
    this._singleContext.folder = path;
    return sessionConfig.pathContext_set(path);
  }

  async ChRISfeed_set(feedID: string): Promise<boolean> {
    this._singleContext.feed = feedID;
    return sessionConfig.feedContext_set(feedID);
  }

  async ChRISplugin_set(pluginID: string): Promise<boolean> {
    this._singleContext.plugin = pluginID;
    return sessionConfig.pluginContext_set(pluginID);
  }

  async ChRISplugin_get(): Promise<string | null> {
    return sessionConfig.pluginContext_get();
  }

  async PACSserver_set(server: string): Promise<boolean> {
    this._singleContext.pacsserver = server;
    return sessionConfig.pacsserverContext_set(server);
  }

  async PACSserver_get(): Promise<string | null> {
    return sessionConfig.pacsserverContext_get();
  }

  async folderpath_get(): Promise<string | null> {
    return sessionConfig.pathContext_get();
  }

  /**
   * Reloads every context from storage: the explicit re-read, for a fresh
   * identity (after a connect) or a deliberate resync. The session-state
   * contexts (folder, feed, plugin, PACS server) are otherwise OWNED BY THIS
   * PROCESS once loaded: their files are written for the next process to
   * restore from, never re-read mid-session — two daemons of one identity
   * once shared a working directory through that file, and a `cd` in one
   * moved the other.
   *
   * @returns The refreshed context snapshot.
   */
  async currentContext_update(): Promise<SingleContext> {
    this._singleContext.URL = await this.ChRISURL_get();
    this._singleContext.user = await this.ChRISuser_get();
    this._singleContext.folder = await this.ChRISfolder_get();
    this._singleContext.feed = await this.ChRISfeed_get();
    this._singleContext.plugin = await this.ChRISplugin_get();
    this._singleContext.pacsserver = await this.PACSserver_get();
    this.sessionLoaded = true;
    return this._singleContext;
  }

  /** Whether this process has loaded its session-state contexts. */
  private sessionLoaded: boolean = false;

  /**
   * Loads the context from storage once; afterwards the process's own
   * values stand.
   *
   * @returns The context snapshot.
   */
  async context_ensure(): Promise<SingleContext> {
    if (!this.sessionLoaded) await this.currentContext_update();
    return this._singleContext;
  }

  /**
   * Get the current value for a specific context type. Identity (user,
   * URL) is read from storage each time; session state is this process's
   * own once loaded.
   * @param context - The context type to retrieve.
   * @returns The current context value or null.
   */
  async current_get(context: Context): Promise<string | null> {
    switch (context) {
      case Context.ChRISURL:
        this._singleContext.URL = await this.ChRISURL_get();
        return this._singleContext.URL;
      case Context.ChRISuser:
        this._singleContext.user = await this.ChRISuser_get();
        return this._singleContext.user;
      case Context.ChRISfolder:
        await this.context_ensure();
        return this._singleContext.folder;
      case Context.ChRISfeed:
        await this.context_ensure();
        return this._singleContext.feed;
      case Context.ChRISplugin:
        await this.context_ensure();
        return this._singleContext.plugin;
      case Context.PACSserver:
        await this.context_ensure();
        return this._singleContext.pacsserver;
    }
    return null;
  }

  /**
   * Set the value for a specific context type.
   * @param context - The context type to set.
   * @param value - The value to set.
   * @returns True on success, false on failure.
   */
  async current_set(context: Context, value: string): Promise<boolean> {
    // Resolve the session-scoped filenames BEFORE writing: a fresh process's
    // first context write otherwise lands at the unresolved location while
    // every later read uses the resolved one (first-command `cd` lost its
    // value this way). The same init runs again after the write because
    // saving the user or URL changes which directory the filenames live in.
    await sessionConfig.connection.init();
    await sessionConfig.init();
    let status: boolean = false;
    switch (context) {
      case Context.ChRISuser:
        this._singleContext.user = value;
        status = await sessionConfig.connection.lastUser_save(value);
        // A new identity has its own session files: load them.
        this.sessionLoaded = false;
        break;
      case Context.ChRISURL:
        this._singleContext.URL = value;
        status = await sessionConfig.connection.chrisURL_save(value);
        this.sessionLoaded = false;
        break;
      case Context.ChRISfolder:
        this._singleContext.folder = value;
        status = await this.ChRISfolder_set(value);
        // Invalidate listing cache on CWD change
        const listCache = listCache_get();
        listCache.cwd_update(value);
        break;
      case Context.ChRISfeed:
        this._singleContext.feed = value;
        status = await this.ChRISfeed_set(value);
        break;
      case Context.ChRISplugin:
        this._singleContext.plugin = value;
        status = await this.ChRISplugin_set(value);
        break;
      case Context.PACSserver:
        this._singleContext.pacsserver = value;
        status = await this.PACSserver_set(value);
        break;
    }
    await sessionConfig.connection.init();
    await sessionConfig.init();
    return status;
  }
}

/**
 * Global ChRIS context instance.
 */
export const chrisContext: ChrisContext = new ChrisContext();
