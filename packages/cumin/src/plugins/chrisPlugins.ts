/**
 * @file ChRIS Plugin Management
 *
 * This module provides classes for managing ChRIS plugins.
 * It includes the `ChRISPluginGroup` for collection operations and `ChRISPlugin` for individual plugin operations,
 * such as searching for plugins and creating plugin instances.
 *
 * @module
 */

import {
  client_create,
  client_adminUrlEnsure,
  client_adminPluginUpload,
  type PluginAdminSource,
  listData_get,
  itemData_get,
  resource_call,
  DATA_CARRIER_SHAPE,
  type Client,
  type PluginInstance,
  type PluginList,
  shape_nullable,
  shape_object,
  shape_build,
  type Shape,
} from "../chrisapi/adapter.js";
import { chrisConnection } from "../connect/chrisConnection.js";
import { chrisContext, Context } from "../context/chrisContext.js";
import {
  ChRISResource,
  ListOptions,
  FilteredResourceData,
  Item,
  Dictionary,
} from "../resources/chrisResources.js";
import { ChRISResourceGroup } from "../resources/chrisResourceGroup.js";
import {
  ChRISElementsGet,
  QueryHits,
  listParams_buildFromOptions,
  record_extract,
  ChRISObjectParams,
  dictionary_parseFromCLI,
} from "../utils/keypair.js";
import { Searchable } from "../utils/searchable.js";
import { errorStack } from "../error/errorStack.js";
import { Result, Ok, Err } from "../utils/result.js";

/** Upper bound on pages fetched from a peer store's link-following walk. */
const PEER_STORE_MAX_PAGES: number = 500;

/** Plugin descriptor uploaded as a JSON blob under the `fname` field. */
interface PluginUploadFile {
  fname: Blob;
}


/**
 * Group handler for ChRIS plugins.
 */
export class ChRISPluginGroup extends ChRISResourceGroup {
  constructor() {
    super("Plugins", "getPlugins");
  }
}

/**
 * Group handler for ChRIS plugin instances.
 */
export class ChRISPluginInstanceGroup extends ChRISResourceGroup {
  constructor() {
    super("PluginInstances", "getPluginInstances");
  }
}

interface PreviousIDParam {
  previous_id: number;
}

/**
 * Plugin data from peer store results.
 */
interface PluginResultData {
  id: number;
  url?: string;
  name: string;
  version?: string;
  [key: string]: unknown;
}

/**
 * Simple results array response (non-Collection+JSON).
 */
interface ResultsResponse {
  results: PluginResultData[];
}

/**
 * Compute resource data.
 */
interface ComputeResourceData {
  name: string;
  [key: string]: unknown;
}

/** A compute resource a plugin is registered to: its name is read as text. */
const PLUGIN_COMPUTE_SHAPE: Shape<ComputeResourceData> = shape_build<ComputeResourceData>('a compute resource')(['name', 'string']);

/** A plugin's record as it is handed on whole: an object, its fields read by those it is handed to. */
const PLUGIN_RECORD_SHAPE: Shape<Record<string, unknown>> = shape_object('a plugin');

/**
 * Interface for Collection+JSON data item.
 */
interface CollectionData {
  name: string;
  value: unknown;
  prompt?: string;
}

/**
 * Interface for Collection+JSON item.
 */
interface CollectionItem {
  href: string;
  data?: CollectionData[];
  links?: Array<{ rel: string; href: string }>;
}

/**
 * Interface for Collection+JSON response.
 */
interface CollectionJson {
  collection: {
    version: string;
    href: string;
    items?: CollectionItem[];
    links?: Array<{ rel: string; href: string }>;
    error?: { message: string };
  };
}

/**
 * Type guard for CollectionJson.
 */
function collectionJson_is(data: unknown): data is CollectionJson {
  return (
    typeof data === 'object' &&
    data !== null &&
    'collection' in data &&
    typeof (data as Record<string, unknown>).collection === 'object'
  );
}

function collectionItem_convertToData(item: CollectionItem): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  item.data?.forEach((datum: CollectionData) => { data[datum.name] = datum.value; });
  return data;
}

function collectionItem_selectBest(
  items: CollectionItem[],
  pluginName: string,
  version: string | undefined
): CollectionItem {
  const exactNameMatches: CollectionItem[] = [];
  let targetItem: CollectionItem | null = null;

  for (const item of items) {
    const itemData: Record<string, unknown> = collectionItem_convertToData(item);
    if (itemData['name'] === pluginName) {
      exactNameMatches.push(item);
      if (version && itemData['version'] === version) {
        targetItem = item;
        break;
      }
    }
  }

  if (targetItem) return targetItem;
  if (exactNameMatches.length > 0 && !version) return exactNameMatches[0];

  const fallback: CollectionItem = items[0];
  const fallbackData: Record<string, unknown> = collectionItem_convertToData(fallback);
  if (fallbackData['name'] !== pluginName) {
    errorStack.stack_push('warning', `Peer store search for exact plugin name '${pluginName}' returned '${fallbackData['name']}'. Exact name not found, using first result.`);
  }
  return fallback;
}

function collectionItem_convertToPluginData(item: CollectionItem): Record<string, unknown> {
  const pluginData: Record<string, unknown> = collectionItem_convertToData(item);
  if (item.href) pluginData['url'] = item.href;
  if (item.links) pluginData['links'] = item.links;
  return pluginData;
}

/** A plugin found in a peer store, with where the store keeps it. */
interface PeerStoreMatch {
  /** The plugin's data. */
  plugin: Record<string, unknown>;
  /** The plugin's URL in the store. */
  storeUrl: string;
}

/**
 * Reads a peer store's answer to a plugin search: a Collection+JSON body
 * with items (the best match of name and version taken), or a body of
 * `results` (the first taken). Anything else, or nothing in either, is none.
 *
 * @param data - The parsed answer body.
 * @param pluginName - The name searched for.
 * @param version - The version searched for, if any.
 * @param peerStoreUrl - The store's API root, for a result with no URL of its own.
 * @returns The plugin found and its store URL, or null.
 */
function peerSearchAnswer_read(data: unknown, pluginName: string, version: string | undefined, peerStoreUrl: string): PeerStoreMatch | null {
  if (collectionJson_is(data) && data.collection?.items) {
    const items: CollectionItem[] = data.collection.items;
    if (items.length === 0) return null;
    const targetItem: CollectionItem = collectionItem_selectBest(items, pluginName, version);
    const pluginData: Record<string, unknown> = collectionItem_convertToPluginData(targetItem);
    return { plugin: pluginData, storeUrl: targetItem.href };
  }

  if (typeof data === 'object' && data !== null && 'results' in data) {
    const results: PluginResultData[] = (data as ResultsResponse).results || [];
    if (results.length === 0) return null;
    const plugin: PluginResultData = results[0];
    return { plugin, storeUrl: plugin.url || `${peerStoreUrl}plugins/${plugin.id}/` };
  }

  return null;
}

/**
 * The first page's URL of a peer store listing: the search endpoint when
 * there are search parameters, the plain listing otherwise, asking 100 at a
 * time with the parameters after.
 *
 * @param peerStoreUrl - The store's API root.
 * @param searchParams - Search parameters, if any.
 * @returns The URL.
 */
function peerStoreListUrl_build(peerStoreUrl: string, searchParams: Record<string, string> | undefined): string {
  let url: string;

  if (searchParams && Object.keys(searchParams).length > 0) {
    url = `${peerStoreUrl}plugins/search/`;
  } else {
    url = `${peerStoreUrl}plugins/`;
  }

  const params: URLSearchParams = new URLSearchParams();
  params.append('limit', '100'); // Efficient pagination

  if (searchParams) {
    for (const [key, value] of Object.entries(searchParams)) {
      params.append(key, value);
    }
  }

  url += `?${params.toString()}`;
  return url;
}

/**
 * The next page of a Collection+JSON listing: its `next` link, unless it
 * has none or the link points back at the page just read.
 *
 * @param collection - The page's collection.
 * @param currentUrl - The URL the page was read from.
 * @returns The next page's URL, or null when the walk ends here.
 */
function collectionNext_find(collection: CollectionJson['collection'], currentUrl: string): string | null {
  let nextUrl: string | null = null;
  if (collection.links) {
    const nextLink = collection.links.find(l => l.rel === 'next');
    if (nextLink && nextLink.href !== currentUrl) {
      nextUrl = nextLink.href;
    }
  }
  return nextUrl;
}

/**
 * Class for managing individual ChRIS plugins.
 */
export class ChRISPlugin {
  constructor() {
    // Client is fetched lazily
  }

  /**
   * Retrieves the ChRIS client instance asynchronously.
   * @returns A Promise resolving to the Client instance or null.
   */
  async client_get(): Promise<Client | null> {
    // Asked of the connection each time, never kept: the connection knows who is connected now, and whose
    // client a `sudo` scope is running under.
    return chrisConnection.client_get();
  }

  /**
   * Converts a plain string to a searchable format.
   * @deprecated Use Searchable.from() instead.
   */
  pluginString_makeSearchable(plugin: string): string {
    const searchable: Searchable = Searchable.from(plugin);
    return searchable.toNormalizedString();
  }

  /**
   * Resolves a searchable string or object to plugin IDs.
   * @param pluginSearchable - A searchable string or Searchable object.
   * @returns A Promise resolving to QueryHits containing matching plugin IDs.
   */
  async pluginIDs_resolve(pluginSearchable: string | Searchable): Promise<QueryHits | null> {
    const searchable: Searchable = typeof pluginSearchable === 'string'
      ? Searchable.from(pluginSearchable)
      : pluginSearchable;

    if (!searchable.validate()) {
      errorStack.stack_push("error", "Invalid searchable format");
      return null;
    }

    const pluginList: QueryHits | null = await this.pluginIDs_getFromSearchable(
      searchable
    );
    if (!pluginList || pluginList.hits.length === 0) {
      errorStack.stack_push("error", "No matching plugins found");
      return null;
    }
    return pluginList;
  }

  async previousID_get(): Promise<number | null> {
    const previousIDstring: string | null = await chrisContext.ChRISplugin_get();
    if (!previousIDstring) {
      errorStack.stack_push(
        "error",
        "Could not resolve a previous plugin ID context"
      );
      return null;
    }
    return Number(previousIDstring);
  }

  async plugin_runOnCUBE(
    pluginID: number,
    previousID: number,
    options: ChRISObjectParams
  ): Promise<PluginInstance | undefined | null> {
    const client: Client | null = await this.client_get();
    if (!client) {
      console.error("Could not access ChRIS. Client is not initialized.");
      return null;
    }
    const combinedParams: ChRISObjectParams & PreviousIDParam = {
      ...options,
      previous_id: previousID,
    };
    const pluginInstance: PluginInstance | undefined | null =
      await client.createPluginInstance(pluginID, combinedParams);

    if (!pluginInstance) {
      errorStack.stack_push("error", "Failed to create plugin instance");
      return null;
    }
    return pluginInstance;
  }

  pluginInstance_convertToDict(
    pluginInstance: PluginInstance | undefined | null
  ): Dictionary | null {
    if (!pluginInstance) {
      return null;
    }
    const chrisResource: ChRISResource = new ChRISResource();
    chrisResource.resourceCollection = pluginInstance;
    const items: Item[] | null =
      chrisResource.resourceItems_buildFromCollection(pluginInstance);
    if (!items) {
      errorStack.stack_push(
        "error",
        "Could not convert pluginInstance resource into dictionary"
      );
      return null;
    }
    const dict: Dictionary = chrisResource.resourceItems_mapToDicts(items)[0];
    return dict;
  }

  /**
   * Run one plugin with typed parameters or a legacy CLI parameter string.
   *
   * @param plugin - Plugin search selector.
   * @param params - Typed plugin parameters, or a legacy CLI string.
   * @returns Created plugin-instance dictionary, or null on failure.
   */
  async plugin_run(plugin: string, params: string | ChRISObjectParams): Promise<Dictionary | null> {
    let pluginList: QueryHits | null;
    if ((pluginList = await this.pluginIDs_resolve(plugin)) === null) {
      return null;
    }
    const pluginID: number = pluginList.hits[0] as number;

    // Parse params first to check for explicit previous_id
    const pluginParams: ChRISObjectParams = typeof params === 'string' ? dictionary_parseFromCLI(params) : params;

    // Prioritize explicit previous_id from params, fall back to context
    let previousID: number;
    if (pluginParams.previous_id !== undefined) {
      // Explicit value provided in params - use it!
      previousID = Number(pluginParams.previous_id);
    } else {
      // Fall back to context
      const contextPreviousID: number | null = await this.previousID_get();
      if (contextPreviousID === null) {
        return null;
      }
      previousID = contextPreviousID;
    }

    try {
      const dict: Dictionary | null = this.pluginInstance_convertToDict(
        await this.plugin_runOnCUBE(pluginID, previousID, pluginParams)
      );
      return dict;
    } catch (error: unknown) {
      if (error instanceof Error) {
        errorStack.stack_push(
          "error",
          `Error running plugin instance | ${error.message}`
        );
      } else {
        errorStack.stack_push(
          "error",
          "An unknown error occurred while running plugin instance"
        );
      }
      return null;
    }
  }

  async pluginData_getFromSearch(
    searchOptions: ChRISElementsGet,
    dataField: string | string[]
  ): Promise<QueryHits | null> {
    const chrisPluginGroup: ChRISPluginGroup = new ChRISPluginGroup();
    // We rely on lazy initialization of ChRISResourceGroup
    const searchParams: ListOptions = listParams_buildFromOptions(searchOptions);
    const searchResults: FilteredResourceData | null =
      await chrisPluginGroup.asset.resources_listAndFilterByOptions(
        searchParams
      );
    if (!searchResults) {
      return null;
    }
    const queryHits: QueryHits = record_extract(
      searchResults.tableData,
      dataField
    );
    return queryHits;
  }

  /**
   * Gets plugin IDs from a searchable.
   * @param searchable - A searchable string or Searchable object.
   * @returns A Promise resolving to QueryHits containing matching plugin IDs.
   */
  async pluginIDs_getFromSearchable(
    searchable: string | Searchable
  ): Promise<QueryHits | null> {
    const searchableObj: Searchable = typeof searchable === 'string'
      ? Searchable.from(searchable)
      : searchable;

    const seachParams: ChRISElementsGet = {
      search: searchableObj.toNormalizedString(),
    };
    const pluginList: QueryHits | null = await this.pluginData_getFromSearch(
      seachParams,
      "id"
    );
    if (!pluginList) {
      errorStack.stack_push(
        "error",
        `A plugin conforming to "${searchableObj.raw}" was not found.`
      );
      return null;
    }
    if (pluginList.hits.length > 1) {
      errorStack.stack_push(
        "warning",
        `Multiple plugins conformed to "${searchableObj.raw}".`
      );
    }
    return pluginList;
  }

  async pluginIDs_get(name_exact: string): Promise<QueryHits | null> {
    return await this.pluginData_getFromSearch(
      { search: "name_exact: " + name_exact },
      "id"
    );
  }

  /**
   * Uploads a plugin representation file to create a new plugin admin resource.
   *
   * Requires admin credentials. Will push error to errorStack if authentication fails.
   *
   * @param pluginData - Plugin descriptor JSON data.
   * @param computeResources - Array of compute resource names to assign plugin to.
   * @param adminToken - Optional admin authentication token (if different from current user).
   * @returns Promise resolving to the created plugin data or null on failure.
   */
  async plugin_registerWithAdmin(
    pluginData: Record<string, unknown>,
    computeResources: string[] = ['host'],
    adminToken?: string
  ): Promise<Record<string, unknown> | null> {
    try {
      let client: Client | null;

      if (adminToken) {
        const url: string | null = await chrisConnection.chrisURL_get();
        if (!url) {
           errorStack.stack_push('error', 'ChRIS URL not found. Cannot create admin client.');
           return null;
        }
        client = client_create(url, adminToken);
      } else {
        client = await this.client_get();
      }

      if (!client) {
        errorStack.stack_push('error', 'Not connected to ChRIS. Please log in.');
        return null;
      }

      // Verify admin URL is available — non-admin users won't have this link
      const adminUrl: string | null = await client_adminUrlEnsure(client);
      if (!adminUrl) {
        errorStack.stack_push('error', 'Admin credentials required to register plugins. Authentication failed.');
        return null;
      }

      // Create plugin representation as JSON string (ChRIS expects a file upload)
      const pluginJson: string = JSON.stringify(pluginData, null, 2);
      const pluginBlob: Blob = new Blob([pluginJson], { type: 'application/json' });

      const computeNames: string = computeResources.join(',');
      const pluginFileObj: PluginUploadFile = { fname: pluginBlob };

      const pluginAdmin = await client.adminUploadPlugin(
        { compute_names: computeNames },
        pluginFileObj
      );

      const pluginAdminData: Record<string, unknown> | null =
        itemData_get(pluginAdmin, PLUGIN_RECORD_SHAPE);
      if (pluginAdminData) {
        return pluginAdminData;
      }

      errorStack.stack_push('error', 'Failed to register plugin. No data in response.');
      return null;
    } catch (error: unknown) {
      const errorMessage: string = error instanceof Error ? error.message : String(error);
      const errorString: string = errorMessage.toLowerCase();

      if (errorString.includes('403') || errorString.includes('forbidden') ||
          errorString.includes('401') || errorString.includes('unauthorized') ||
          errorString.includes('permission denied')) {
        errorStack.stack_push(
          'error',
          'Admin credentials required to register plugins. Authentication failed.'
        );
      } else {
        errorStack.stack_push('error', `Failed to register plugin: ${errorMessage}`);
      }
      return null;
    }
  }

    /**
     * Searches for a plugin in a peer ChRIS store (public plugin repository).
     * 
     * Uses anonymous client to query public plugin stores without authentication.
     * 
     * @param pluginName - Name of the plugin to search for.
     * @param version - Optional version of the plugin to search for.
     * @param peerStoreUrl - URL of the peer ChRIS store (default: cube.chrisproject.org).
     * @returns Promise resolving to plugin data and store URL, or null if not found.
     */
    async plugin_searchPeerStore(
      pluginName: string,
      version?: string,
      peerStoreUrl: string = 'https://cube.chrisproject.org/api/v1/'
    ): Promise<PeerStoreMatch | null> {
      try {
        let searchUrl: string = `${peerStoreUrl}plugins/search/?name_exact=${encodeURIComponent(pluginName)}`;
        if (version) searchUrl += `&version=${encodeURIComponent(version)}`;

        const response: Response = await fetch(searchUrl, {
          headers: { 'Accept': 'application/vnd.collection+json' },
        });

        if (!response.ok) {
          errorStack.stack_push('error', `Failed to search peer store: ${response.status} ${response.statusText}`);
          return null;
        }

        const data: unknown = await response.json();

        return peerSearchAnswer_read(data, pluginName, version, peerStoreUrl);
      } catch (error: unknown) {
        const errorMessage: string = error instanceof Error ? error.message : String(error);
        errorStack.stack_push('error', `Failed to search peer store: ${errorMessage}`);
        return null;
      }
    }

  /**
   * Checks if a plugin with given name or dock_image already exists in current CUBE.
   *
   * @param nameOrImage - Plugin name or docker image to search for.
   * @returns Promise resolving to plugin data if found, null otherwise.
   */
  async plugin_existsInCube(nameOrImage: string): Promise<Record<string, unknown> | null> {
    try {
      const client: Client | null = await this.client_get();
      if (!client) {
        return null;
      }

      // Try searching by name first
      let pluginList: PluginList = await client.getPlugins({ name_exact: nameOrImage, limit: 1 });
      const byName: Record<string, unknown>[] = listData_get(pluginList, PLUGIN_RECORD_SHAPE);
      if (byName.length > 0) {
        return byName[0];
      }

      // Try searching by dock_image
      pluginList = await client.getPlugins({ dock_image: nameOrImage, limit: 1 });
      const byImage: Record<string, unknown>[] = listData_get(pluginList, PLUGIN_RECORD_SHAPE);
      if (byImage.length > 0) {
        return byImage[0];
      }

      return null;
    } catch (error: unknown) {
      const errorMessage: string = error instanceof Error ? error.message : String(error);
      errorStack.stack_push('error', `Failed to check if plugin exists: ${errorMessage}`);
      return null;
    }
  }

  /**
   * Lists plugins from a peer ChRIS store.
   * Handles pagination to fetch all results.
   *
   * @param peerStoreUrl - URL of the peer store.
   * @param searchParams - Optional search parameters.
   * @returns Promise resolving to array of plugin data objects.
   */
  async plugin_listPeerStore(
    peerStoreUrl: string = 'https://cube.chrisproject.org/api/v1/',
    searchParams?: Record<string, string>
  ): Promise<Record<string, unknown>[] | null> {
    try {
      const url: string = peerStoreListUrl_build(peerStoreUrl, searchParams);

      const allPlugins: Record<string, unknown>[] = [];
      let nextUrl: string | null = url;
      let pagesFetched: number = 0;

      while (nextUrl) {
        // A link-following walk trusts the server for termination; a store
        // echoing its own `next` link (or an absurd page count) must not
        // spin forever. Truncation is reported, never silent.
        if (pagesFetched >= PEER_STORE_MAX_PAGES) {
          errorStack.stack_push(
            'warning',
            `Peer store listing truncated after ${PEER_STORE_MAX_PAGES} pages (${allPlugins.length} plugins); the store's pagination links may be cyclic.`,
          );
          break;
        }
        const currentUrl: string = nextUrl;
        pagesFetched += 1;
        const response: Response = await fetch(nextUrl, {
          headers: { 'Accept': 'application/vnd.collection+json' }
        });

        if (!response.ok) {
          errorStack.stack_push('error', `Failed to fetch from peer store: ${response.statusText}`);
          return null;
        }

        const data: unknown = await response.json();

        if (collectionJson_is(data) && data.collection.items) {
          const items: CollectionItem[] = data.collection.items;
          
          items.forEach(item => {
             const pluginData: Record<string, unknown> = {};
             if (item.data) {
               item.data.forEach((datum: CollectionData) => {
                 pluginData[datum.name] = datum.value;
               });
             }
             if (item.href) pluginData['url'] = item.href;
             allPlugins.push(pluginData);
          });

          nextUrl = collectionNext_find(data.collection, currentUrl);
        } else {
          break;
        }
      }

      return allPlugins;

    } catch (error: unknown) {
      const msg: string = error instanceof Error ? error.message : String(error);
      errorStack.stack_push('error', `Error listing peer store: ${msg}`);
      return null;
    }
  }

  /**
   * Gets the compute resources currently assigned to a plugin.
   *
   * @param pluginId - ID of the plugin.
   * @returns Promise resolving to array of compute resource names.
   */
  async plugin_getComputeResources(pluginId: number): Promise<string[]> {
    try {
      const client: Client | null = await this.client_get();
      if (!client) {
        return [];
      }

      const plugin = await client.getPlugin(pluginId);
      if (!plugin) {
        return [];
      }

      const computeResourceList: { data?: unknown } = await resource_call(plugin, DATA_CARRIER_SHAPE, 'getPluginComputeResources');
      const resources: ComputeResourceData[] = listData_get(computeResourceList, PLUGIN_COMPUTE_SHAPE);

      return resources.map((r: ComputeResourceData) => r.name);
    } catch (error: unknown) {
      const errorMessage: string = error instanceof Error ? error.message : String(error);
      errorStack.stack_push('error', `Failed to get plugin compute resources: ${errorMessage}`);
      return [];
    }
  }
}

/**
 * Registers a plugin using the legacy non-admin PluginList._post() method.
 *
 * **DEPRECATED:** This method uses the legacy non-admin plugin registration endpoint
 * which may not be available in modern ChRIS CUBE installations. Prefer using
 * ChRISPlugin.plugin_registerWithAdmin() instead.
 *
 * This function is provided for backward compatibility only and will be removed
 * in a future release.
 *
 * @param pluginData - Plugin descriptor data (name, dock_image, etc.).
 * @param computeResources - Optional array of compute resource names to assign.
 * @returns A Result containing the registered plugin data, or an error.
 *
 * @deprecated Use ChRISPlugin.plugin_registerWithAdmin() instead.
 */
export async function plugin_registerDirect(
  pluginData: Record<string, unknown>,
  computeResources?: string[]
): Promise<Result<Record<string, unknown>>> {
  const client: Client | null = await chrisConnection.client_get();
  if (!client) {
    errorStack.stack_push("error", "Not connected to ChRIS. Cannot register plugin.");
    return Err();
  }

  try {
    const pluginList: PluginList = await client.getPlugins();

    // Prepare data for POST request
    const data: Record<string, unknown> = {
      ...pluginData,
    };

    if (computeResources && computeResources.length > 0) {
      data.compute_resources = computeResources;
    }

    // Call the internal _post method directly (legacy API)
    const response: { data?: unknown } | null = await resource_call(pluginList, shape_nullable(DATA_CARRIER_SHAPE), '_post', data);
    const registered: Record<string, unknown> | null = itemData_get(response, PLUGIN_RECORD_SHAPE);

    if (registered !== null) {
      return Ok(registered);
    }

    errorStack.stack_push("error", "Failed to register plugin. No data in response.");
    return Err();
  } catch (error: unknown) {
    const msg: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push("error", `Failed to register plugin: ${msg}`);
    return Err();
  }
}

/**
 * Registers one plugin through CUBE's administrative upload, as the session
 * or as an administrator token.
 *
 * The descriptor form and the store-URL form share this path, and a refusal
 * carries CUBE's own reason (an existing version, an image already used, a
 * descriptor the upload rejects) rather than chrisapi's generic one.
 *
 * @param source - The descriptor text, or a plugin URL in another CUBE.
 * @param computeNames - Compute resources to register the plugin on.
 * @param adminToken - An administrator token to upload as; the session's client when absent.
 * @returns The registered plugin's fields, or an error on the error stack.
 */
export async function pluginAdmin_upload(
  source: PluginAdminSource,
  computeNames: string[],
  adminToken?: string,
): Promise<Result<Record<string, unknown>>> {
  try {
    let client: Client | null;
    if (adminToken !== undefined) {
      const url: string | null = await chrisConnection.chrisURL_get();
      if (!url) throw new Error('ChRIS URL not found. Cannot create admin client.');
      client = client_create(url, adminToken);
    } else {
      client = await chrisConnection.client_get();
    }
    if (!client) throw new Error('Not connected to ChRIS. Please log in.');
    return Ok(await client_adminPluginUpload(client, computeNames, source));
  } catch (error: unknown) {
    errorStack.stack_push('error', error instanceof Error ? error.message : String(error));
    return Err();
  }
}
