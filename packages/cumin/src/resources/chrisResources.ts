/**
 * @file ChRIS Resource Management
 *
 * This module defines the base class and interfaces for managing ChRIS resources.
 * It provides functionality for listing, filtering, and manipulating resource items.
 *
 * @module
 */

import type { Dictionary, FilteredResourceData, Item, ListOptions, ResourceFieldsPerItem, ResourcesByFields, SimpleRecord, WholeWalk } from "./resourceShapes.js";
import {
  resource_isList,
  collectionItems_get,
  type Client,
  type ListResource,
  type Resource,
  type ItemResource,
  shape_build,
  type Shape,
} from "../chrisapi/adapter.js";
import { chrisConnection } from "../connect/chrisConnection.js";
import { errorStack } from "../error/errorStack.js";

export type { Dictionary, FilteredResourceData, Item, ListOptions, ResourceFieldsPerItem, ResourcesByFields, SimpleRecord, WholeWalk } from "./resourceShapes.js";

/**
 * The part of a collection+json document a page walk reads.
 */
interface CollectionPage {
  /** The page's items. */
  items?: unknown;
  /** The page's link relations; one of rel `next` says more follows. */
  links?: unknown;
}

/** A field of a collection item: its name is read as text. */
const ITEM_FIELD_SHAPE: Shape<Item['data'][number]> = shape_build<Item['data'][number]>('a field of a collection item')(['name', 'string']);

/** A collection item: its fields are walked as a list, each by name, and its address is split as text. */
const ITEM_SHAPE: Shape<Item> = shape_build<Item>('a collection item')(['data', { rows: ITEM_FIELD_SHAPE }], ['href', 'string']);

/**
 * How many records a page asks for.
 *
 * One number for every walk in this class: the paging loop and the bounded
 * default read the same constant, so a page size cannot drift between the
 * thing that walks and the thing that stops.
 */
const PAGE_SIZE: number = 100;

/** What a `resources_getAll` walk saw of the pages the server sent. */
interface WalkSeen {
  /** Whether its first page came as a list carrying an array of items. */
  firstWhole: boolean;
  /** The rows the server sent, whatever was kept of them. */
  received: number;
  /** The largest count any page reported for the whole collection; -1 for none. */
  reported: number;
}

/** One page asked of a resource: what it was asked with, and whether a newer read replaced it. */
interface PageAsked {
  /** The parameters asked with; null as `resources_getList` says. */
  readonly asked: ListOptions | null;
  /** Whether a newer read of the resource was asked before this one answered. */
  readonly superseded: boolean;
}

/** The rows a `resources_getAll` walk has kept, and the fields they carry. */
interface WalkRows {
  /** The rows, in the order their pages came. */
  tableData: Record<string, unknown>[];
  /** The fields the rows carry; empty until a page names them. */
  selectedFields: string[];
}

/**
 * Keeps what was kept of one page: its rows after those before, and its
 * fields when no page before named any.
 *
 * @param gathered - What the walk has kept; added to in place.
 * @param result - What was kept of the page, or null when nothing was.
 */
function walkRows_take(gathered: WalkRows, result: FilteredResourceData | null): void {
  if (result !== null && result.tableData) {
    if (gathered.selectedFields.length === 0) gathered.selectedFields = result.selectedFields;
    gathered.tableData = gathered.tableData.concat(result.tableData);
  }
}

/**
 * What a failed page makes of a walk: a walk that never gathered a row is
 * a failed listing, the failure thrown as it came; one that did stops, and
 * the failure is why.
 *
 * @param gathered - How many rows the walk has kept.
 * @param error - What the page failed with.
 * @returns Why the walk stopped short.
 * @throws {unknown} The failure itself, as it came, when nothing was gathered.
 */
function walkFailure_bear(gathered: number, error: unknown): string {
  if (gathered === 0) throw error;
  return error instanceof Error ? error.message : String(error);
}

/**
 * What a stalled page (no rows, and more said to follow) makes of a walk:
 * a failure when nothing was gathered, else the reason it stopped short.
 *
 * @param gathered - How many rows the walk has kept.
 * @param stall - The stall, said.
 * @returns The stall, as why the walk stopped short.
 * @throws {Error} The stall, when nothing was gathered.
 */
function walkStall_bear(gathered: number, stall: string): string {
  if (gathered === 0) throw new Error(stall);
  return stall;
}

/**
 * Whether a page that sent rows was the walk's last: the server says no
 * more follows, or says nothing and the page came shorter than asked.
 *
 * @param more - Whether the server says more follows; null when it says nothing.
 * @param received - The rows the page sent.
 * @param limit - The rows asked for.
 * @returns True when the walk ends with this page.
 */
function walkPage_isLast(more: boolean | null, received: number, limit: number): boolean {
  // The server's own word when it gives one; when it gives none, a page
  // shorter than was asked for is the last, as it always was.
  if (more === false) return true;
  if (more === null && received < limit) return true;
  return false;
}

/** A page of a whole walk that is a list carrying an array of items. */
interface WholePage {
  /** The page. */
  page: ListResource;
  /** Its items. */
  items: unknown[];
}

/**
 * Base class for managing ChRIS resources.
 */
export class ChRISResource {
  private _resourceName: string = "";
  private _resourceCollection: ListResource | Resource | null = null;
  private _resourceArrayItems: Item[] | null = null;
  private _resourceArray: ItemResource[] | null | undefined = null;
  /** Whether the last read was a query naming a search or a bound: then its answer (or none) is what is read. */
  private _queryAsked: boolean = false;
  /** How many reads have been asked of this resource: only the newest one's answer is kept. */
  private _readSeq: number = 0;
  private _resourceItem: ItemResource | null = null;
  private resourceMethod: ((params: ListOptions) => Promise<ListResource | Resource>) | null = null;
  private _lazyMethodName: string | null = null;
  private _lazyObjProvider: (() => Promise<unknown>) | null = null;
  /** What the last `resources_getAll` walk saw. */
  private _walkSeen: WalkSeen = { firstWhole: false, received: 0, reported: -1 };

  constructor() {
    // Client initialization is deferred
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

  get resourceName(): string {
    return this._resourceName;
  }

  set resourceName(name: string) {
    this._resourceName = name;
  }

  set resourceCollection(collection: ListResource | Resource) {
    this._resourceCollection = collection;
  }

  /**
   * Converts a resource item to a dictionary.
   * @param item - The item to convert.
   * @returns A dictionary representation of the item.
   */
  resourceItem_convertToDict(item: Item): Dictionary {
    return item.data.reduce((acc: Dictionary, { name, value }) => {
      acc[name] = value as string | number | boolean;
      return acc;
    }, {});
  }

  /**
   * Converts a list of resource items to dictionaries.
   * @param items - The list of items to convert.
   * @returns An array of dictionaries.
   */
  resourceItems_mapToDicts(items: Item[]): Dictionary[] {
    return items.map(this.resourceItem_convertToDict);
  }

  /**
   * Deletes a resource item by its ID.
   * @param id - The ID of the item to delete.
   * @returns A Promise resolving to true on success, false otherwise.
   */
  async resourceItem_delete(id: number): Promise<boolean> {
    if (!resource_isList(this._resourceCollection)) {
      errorStack.stack_push("error", `Cannot delete item ${id}: no list collection loaded.`);
      return false;
    }
    const res: ItemResource = this._resourceCollection?.getItem(id) as ItemResource;
    try {
      await res._delete();
      return true;
    } catch (e: unknown) {
      const msg: string = e instanceof Error ? e.message : String(e);
      errorStack.stack_push("error", `Failed to delete item ${id}: ${msg}`);
      return false;
    }
  }

  /**
   * Builds a list of items from a resource collection.
   * @param resources - The resource collection.
   * @returns An array of Items or null.
   */
  resourceItems_buildFromCollection(
    resources: ListResource | Resource | null
  ): Item[] | null {
    if (!resources || !resources.collection) {
      return null;
    }
    return collectionItems_get(resources, ITEM_SHAPE).map((item: Item) => ({
      data: item.data,
      href: item.href,
      links: item.links,
    }));
  }

  /**
   * Binds a resource fetching method to an object.
   * @param obj - The object context.
   * @param resourceMethod - The method to bind.
   * @param resourceName - Optional name for the resource.
   */
  binding_applyGet(
    obj: unknown,
    resourceMethod: (params: ListOptions) => Promise<ListResource | Resource>,
    resourceName?: string
  ): void {
    // this._resourceObj = obj;
    this.resourceMethod = resourceMethod.bind(obj);
    if (resourceName) this._resourceName = resourceName;
  }

  /**
   * Binds a resource fetching method lazily.
   * @param objProvider - A function returning a Promise to the object context.
   * @param methodName - The name of the method to bind.
   * @param resourceName - Optional name for the resource.
   */
  binding_applyLazy(
    objProvider: () => Promise<unknown>,
    methodName: string,
    resourceName?: string
  ): void {
    this._lazyObjProvider = objProvider;
    this._lazyMethodName = methodName;
    if (resourceName) this._resourceName = resourceName;
  }

  private async lazyBinding_resolve(): Promise<void> {
    if (!this.resourceMethod && this._lazyObjProvider && this._lazyMethodName) {
      const obj: unknown = await this._lazyObjProvider();
      if (obj) {
        const method: unknown = (obj as Record<string, unknown>)[this._lazyMethodName];
        if (typeof method === 'function') {
            this.resourceMethod = method.bind(obj);
        } else {
            console.error(`Method ${this._lazyMethodName} not found on object.`);
        }
      }
    }
  }

  /**
   * What the page last fetched says about a page after it.
   *
   * The SDK derives this from the collection's `next` link and names it
   * `hasNextPage`. It was read here as `hasNext`, which the SDK does not
   * have, so the answer was always undefined and a walk could only guess
   * from the length of a page.
   *
   * @returns True when a `next` link is there, false when the page carries
   *   links and none is `next`, and null when it carries no links at all:
   *   such a page has said nothing either way, and the SDK's getter would
   *   fail on it.
   */
  private nextPage_read(): boolean | null {
    const page: ListResource | Resource | null = this._resourceCollection;
    if (!resource_isList(page)) return null;
    if (!Array.isArray((page.collection as CollectionPage | undefined)?.links)) return null;
    return page.hasNextPage;
  }

  /** Whether the server says another page follows the one last fetched; false when it does not say. */
  get hasNextPage(): boolean {
    return this.nextPage_read() === true;
  }

  /**
   * How many rows the server sent on the page last fetched.
   *
   * @returns The count, or null when the page is not a list that says.
   */
  private rawCount_read(): number | null {
    const page: ListResource | Resource | null = this._resourceCollection;
    if (!resource_isList(page)) return null;
    const items: unknown = (page.collection as CollectionPage | undefined)?.items;
    return Array.isArray(items) ? items.length : null;
  }

  /**
   * Lists *all* resources by automatically handling pagination.
   *
   * The walk is steered by what the server sent. Its search is the
   * server's on every page: a query the server refuses fails the walk
   * (see {@link resources_getList}). Each step moves on by the number of
   * rows received, since a server may send fewer than were asked for and
   * still have more.
   *
   * @param options - Filtering options. Limit and offset will be managed internally.
   * @returns Every matching resource, or null when there is none. When the
   *   walk could not finish, the rows it has and `incomplete`.
   * @throws {Error} When the first page cannot be fetched, or the walk
   *   stalls with nothing gathered: neither is an empty collection.
   */
  async resources_getAll(
    options?: Partial<ListOptions>
  ): Promise<FilteredResourceData | null> {
    const limit: number = PAGE_SIZE;
    let offset: number = 0;
    const gathered: WalkRows = { tableData: [], selectedFields: [] };
    let stopped: string | null = null;
    this._walkSeen = { firstWhole: false, received: 0, reported: -1 };

    while (true) {
      const pageOptions: Partial<ListOptions> = { ...options, limit, offset };
      let result: FilteredResourceData | null;
      // A fetch that yields nothing leaves the last page's collection in
      // place; cleared, what is read below is this page's or nobody's.
      this._resourceCollection = null;
      try {
        const { asked, superseded } = await this.page_ask(pageOptions);
        this.pageSuperseded_refuse(superseded, offset);
        // Nothing came, or something that is not a list. For the first
        // page that is how a collection with nothing in it answers. For a
        // later page it is a page that went missing: the one before it
        // was not the last, and its rows are not the whole answer.
        const listed: boolean = resource_isList(this.collection_read());
        if (!listed && offset === 0) break;
        if (!listed) throw new Error(`${this._resourceName}: the page at offset ${offset} did not come as a list`);
        this.walkPageItems_check(offset);
        result = this.resources_filterByFields(await this.resourceFields_get(asked));
      } catch (error: unknown) {
        // A walk that never started is a FAILED listing and stays a failure:
        // callers check for one. A walk that started and then hit a page the
        // server refused keeps its rows and says where it stopped — CUBE is
        // known to fail some queries beyond a certain offset, and a short
        // answer that reads as a complete one is the defect this fixes.
        stopped = walkFailure_bear(gathered.tableData.length, error);
        break;
      }

      walkRows_take(gathered, result);

      // What the server sent, whatever was kept of it. A page that is not a
      // list says nothing of the kind, and the kept rows stand in for it.
      const received: number = this.pageReceived_note(result);
      const more: boolean | null = this.nextPage_read();

      if (received === 0) {
        if (more !== true) break;
        // No rows and "more follows": following it would ask for the same
        // offset for ever, and stopping here quietly would pass a short
        // listing off as a whole one.
        const stall: string = `${this._resourceName}: the server sent no rows at offset ${offset} and said that more follow`;
        errorStack.stack_push("warning", stall);
        stopped = walkStall_bear(gathered.tableData.length, stall);
        break;
      }

      if (walkPage_isLast(more, received, limit)) break;

      offset += received;
    }

    return this.walkAnswer_make(gathered.tableData, gathered.selectedFields, stopped);
  }

  /**
   * Refuses a page a newer read of this resource replaced: its collection
   * is the newer read's, not this walk's.
   *
   * @param superseded - Whether a newer read replaced the page.
   * @param offset - The page's offset.
   * @throws {Error} When the page was replaced.
   */
  private pageSuperseded_refuse(superseded: boolean, offset: number): void {
    if (superseded) throw new Error(`${this._resourceName}: a newer read of this resource replaced the page at offset ${String(offset)}`);
  }

  /**
   * Checks that a page of a `resources_getAll` walk, already known to be a
   * list, carries an array of items, and notes it of the first page.
   *
   * @param offset - The page's offset.
   * @throws {Error} When a later page carries no array of items.
   */
  private walkPageItems_check(offset: number): void {
    // The SDK answers a body with no collection in it as a list all the
    // same, one that holds nothing. A later page like that has not said
    // "no more rows": it has said nothing.
    if (offset > 0 && this.rawCount_read() === null) {
      throw new Error(`${this._resourceName}: the page at offset ${offset} did not come as a list of items`);
    }
    if (offset === 0) this._walkSeen.firstWhole = this.rawCount_read() !== null;
  }

  /**
   * The page last fetched by a `resources_getWhole` walk, held to what such
   * a walk needs: a list, carrying an array of items and an array of links.
   *
   * @param offset - The page's offset.
   * @returns The page and its items.
   * @throws {Error} When the page is not a list, or carries no items or no links.
   */
  private wholePage_read(offset: number): WholePage {
    const page: ListResource | Resource | null = this.collection_read();
    if (!resource_isList(page)) {
      throw new Error(`${this._resourceName}: the answer at offset ${offset} is not a list`);
    }
    const collection: CollectionPage | undefined = page.collection as CollectionPage | undefined;
    const items: unknown = collection?.items;
    if (!Array.isArray(items)) {
      throw new Error(`${this._resourceName}: the list at offset ${offset} carries no items`);
    }
    // Whether more follows is read from the page's links. A page without
    // them has not said that nothing follows.
    if (!Array.isArray(collection?.links)) {
      throw new Error(`${this._resourceName}: the list at offset ${offset} carries no links, so it does not say whether more follows`);
    }
    return { page, items };
  }

  /**
   * What a walk answers: its rows, and `incomplete` when it stopped short or
   * the server counted more rows than it sent, though every page came.
   *
   * @param tableData - The rows kept.
   * @param selectedFields - The fields they carry.
   * @param stopped - Why the walk stopped short, or null when it did not.
   * @returns The rows, or null when none were kept.
   */
  private walkAnswer_make(tableData: Record<string, unknown>[], selectedFields: string[], stopped: string | null): FilteredResourceData | null {
    if (tableData.length === 0) return null;
    const seen: WalkSeen = this._walkSeen;
    const short: string | null = stopped
      ?? (seen.reported > seen.received ? `${this._resourceName}: the server counts ${String(seen.reported)} and sent ${String(seen.received)}` : null);
    return {
      tableData,
      selectedFields,
      totalCount: tableData.length,
      ...(short === null ? {} : { incomplete: { gathered: tableData.length, reason: `stopped after ${tableData.length}: ${short}` } }),
    };
  }

  /**
   * How many rows the server sent on the page last fetched, whatever was
   * kept of them, noted with the count that page reports for the whole
   * collection.
   *
   * @param result - What was kept of the page: it stands in for a page that is not a list.
   * @returns The rows sent.
   */
  private pageReceived_note(result: FilteredResourceData | null): number {
    const received: number = this.rawCount_read() ?? result?.tableData?.length ?? 0;
    const page: ListResource | Resource | null = this.collection_read();
    this._walkSeen.received += received;
    if (resource_isList(page)) this._walkSeen.reported = Math.max(this._walkSeen.reported, this.pageCount_read(page));
    return received;
  }

  /**
   * Whether the last {@link resources_getAll} walk's first page was fetched
   * and came as a list carrying an array of items, and the walk received as
   * many rows as any page's count reports. Its null answers "nothing here"
   * only then: a resource never bound to a fetch, a first answer that is no
   * list, or a server that counts rows it did not send gives null too, and
   * says nothing.
   *
   * @returns True when the first page came whole and no count contradicts the rows.
   *
   * @example
   * ```ts
   * const empty: boolean = (await resource.resources_getAll()) === null && resource.firstPage_isWhole();
   * ```
   */
  firstPage_isWhole(): boolean {
    return this._walkSeen.firstWhole && this._walkSeen.reported <= this._walkSeen.received;
  }

  /**
   * The collection the last fetch left, read after the fetch.
   *
   * A method, so the compiler does not carry what was assigned before the
   * fetch across the `await` that replaced it.
   *
   * @returns The collection, or null when the fetch left none.
   */
  private collection_read(): ListResource | Resource | null {
    return this._resourceCollection;
  }

  /**
   * Walks the whole collection and answers only when it has all of it.
   *
   * {@link resources_getAll} is forgiving, which suits a listing meant to be
   * shown: a page it cannot read ends the walk with the rows it has, a page
   * shorter than the bound is taken as the last, and an answer that is not
   * a list reads as "nothing here". An act that destroys on the strength of
   * a listing cannot use an answer like that. Here every page must be a
   * list that carries an array of items, the walk follows the server's own
   * word on whether more follows and never infers the end from a short
   * page, and anything else is an error.
   *
   * The end of the walk is the server's `next` link alone. A count the
   * server sends is a second witness: a walk that ends having received
   * fewer rows than the largest count any page reported is `incomplete`.
   * A page with no count (the SDK's -1) says nothing about the total, and
   * so never stands in for the `next` link.
   *
   * @param options - Filtering options. Limit and offset are managed here.
   * @param walk - `hrefs`: keep each row's own address, as `href`, so a
   *   caller can act on the row without finding it again.
   * @returns Every row of the collection. `tableData` is empty, not absent,
   *   when the collection holds nothing; `incomplete` is set when a count
   *   the server reported exceeds the rows received.
   * @throws {Error} When a page could not be fetched, is not a list, carries
   *   no array of items or of links, or says that more follows and gives no
   *   rows.
   */
  async resources_getWhole(options?: Partial<ListOptions>, walk: WholeWalk = {}): Promise<FilteredResourceData> {
    const tableData: Record<string, unknown>[] = [];
    let selectedFields: string[] = [];
    let offset: number = 0;
    let reported: number = -1;
    let received: number = 0;
    for (;;) {
      // A fetch that yields nothing leaves the last page's collection in
      // place; cleared, such a fetch is seen for what it is.
      this._resourceCollection = null;
      const { asked, superseded } = await this.page_ask({ ...options, limit: PAGE_SIZE, offset });
      this.pageSuperseded_refuse(superseded, offset);
      const { page, items }: WholePage = this.wholePage_read(offset);
      const rows: FilteredResourceData | null = await this.pageRows_read(asked, walk);
      if (rows !== null && rows.tableData) {
        tableData.push(...rows.tableData);
        if (selectedFields.length === 0) selectedFields = rows.selectedFields;
      }
      received += items.length;
      reported = Math.max(reported, this.pageCount_read(page));
      if (!this.hasNextPage) break;
      if (items.length === 0) {
        throw new Error(`${this._resourceName}: more is said to follow offset ${offset}, and the page is empty`);
      }
      offset += items.length;
    }
    if (reported > received) {
      const reason: string = `${this._resourceName}: the server counts ${String(reported)} and sent ${String(received)}`;
      return { tableData, selectedFields, totalCount: reported, incomplete: { gathered: received, reason } };
    }
    return { tableData, selectedFields, totalCount: tableData.length };
  }

  /**
   * The rows of the page last fetched, each with its own address when asked.
   *
   * @param asked - The options the page was fetched with.
   * @param walk - Whether to keep each row's address.
   * @returns The rows, or null when the page gave none.
   */
  private async pageRows_read(asked: ListOptions | null, walk: WholeWalk): Promise<FilteredResourceData | null> {
    const fielded: ResourcesByFields | null = await this.resourceFields_get(asked);
    const rows: FilteredResourceData | null = this.resources_filterByFields(fielded);
    if (rows === null || walk.hrefs !== true) return rows;
    const items: Item[] = fielded?.items ?? [];
    return { ...rows, tableData: rows.tableData.map((row: Record<string, unknown>, index: number): Record<string, unknown> => ({ ...row, href: items[index]?.href })) };
  }

  /**
   * The total a page reports for its whole collection.
   *
   * @param page - The page.
   * @returns The count, or -1 when the page sends none (the SDK's own word for that).
   */
  private pageCount_read(page: ListResource): number {
    const counted: unknown = page.totalCount;
    return typeof counted === 'number' && Number.isSafeInteger(counted) ? counted : -1;
  }

  /**
   * Lists and filters resources based on options.
   * @param options - Filtering and listing options.
   * @returns A Promise resolving to filtered resource data or null.
   */
  async resources_listAndFilterByOptions(
    options?: Partial<ListOptions>
  ): Promise<FilteredResourceData | null> {
    // No limit named means the whole collection: walk it. A caller that
    // names one has asked a bounded question and gets exactly that page,
    // marked short when the collection is bigger than the bound — a listing
    // shows what is there, or says what it is not showing (#401).
    if (options?.limit === undefined) {
      return await this.resources_getAll(options);
    }
    const { asked, superseded } = await this.page_ask(options);
    if (superseded) return null;
    const results: FilteredResourceData | null = this.resources_filterByFields(await this.resourceFields_get(asked));
    if (results && resource_isList(this._resourceCollection)) {
      const total: number = this._resourceCollection.totalCount;
      if (total >= 0) results.totalCount = total;
      if (total > results.tableData.length) {
        results.incomplete = {
          gathered: results.tableData.length,
          reason: `showing ${results.tableData.length} of ${total} — the caller asked for ${options.limit}`,
        };
      }
    }
    return results;
  }

  /**
   * Filters resources by specific fields.
   * @param resourcesByFields - The resources and fields to filter.
   * @returns Filtered data suitable for table display.
   */
  resources_filterByFields(
    resourcesByFields: ResourcesByFields | null
  ): FilteredResourceData | null {
    if (!resourcesByFields) {
      return null;
    }
    const resources: Item[] | null = resourcesByFields.items;
    const selectedFields: string[] = resourcesByFields.fields;

    if (!resources) return null;

    const tableData: Record<string, unknown>[] = resources.map((resource) => {
      const rowData: Record<string, unknown> = {
        id: resource.href.split("/").slice(-2)[0],
      };
      resource.data.forEach((item) => {
        if (selectedFields.includes(item.name)) {
          rowData[item.name] = item.value;
        }
      });
      return rowData;
    });
    return { tableData, selectedFields };
  }

  resourcesByFields_enumerate(
    items: Item[] | null
  ): ResourceFieldsPerItem | null {
    if (!items || !items.length) {
      return null;
    }
    const allFields: string[] = ["id", ...items[0].data.map((item) => item.name)];
    const resourcesFieldsPerItem: ResourceFieldsPerItem = {
      items: items,
      fields: allFields,
    };
    return resourcesFieldsPerItem;
  }

  fieldSpec_resolve(
    fieldFilter?: string,
    options?: ListOptions | null
  ): string[] {
    let selectedFields: string[] = [];
    let fieldSpec: string = "";
    if (typeof options?.fields === "string") {
      fieldSpec = options.fields;
    } else if (fieldFilter) {
      fieldSpec = fieldFilter;
    }
    if (fieldSpec) {
      selectedFields = fieldSpec.split(",").map((f) => f.trim());
    }
    return selectedFields;
  }

  async resourceFields_get(
    options?: ListOptions | null,
    fields?: string
  ): Promise<ResourcesByFields | null> {
    // Only a resource nothing has been asked of yet loads its collection here. One whose query came
    // back with nothing, or was refused, has no rows: asking again without that query would answer
    // a broader question than the one asked.
    if (!this._resourceCollection && !this._queryAsked) {
      await this.resources_getList();
    }
    if (!this._resourceArrayItems) {
      return null;
    }
    let selectedFields: string[] = this.fieldSpec_resolve(fields, options);
    const resourcesFields: ResourceFieldsPerItem | null =
      this.resourcesByFields_enumerate(this._resourceArrayItems);
    if (!resourcesFields) {
      return null;
    }
    if (!selectedFields.length) {
      if (resourcesFields) {
        selectedFields = resourcesFields.fields;
      }
    }

    selectedFields = Array.from(new Set(selectedFields));

    const resourcesByFields: ResourcesByFields = {
      resources: this._resourceCollection,
      items: this._resourceArrayItems,
      options: options,
      fields: selectedFields,
    };
    return resourcesByFields;
  }

  async resources_getItems(
    options?: Partial<ListOptions>
  ): Promise<ItemResource[] | null> {
    const params: ListOptions = {
      limit: options?.limit ?? 20,
      offset: options?.offset ?? 0,
    };
    
    await this.lazyBinding_resolve();

    if (!this.resourceMethod) {
      return null;
    }
    // The collection just fetched, not the one a call before this left.
    const resources: ListResource | Resource | null = await this.resourceMethod(params);
    if (!resource_isList(resources)) {
      return null;
    }
    this._resourceArray = resources.getItems() as ItemResource[] | null;
    if (this._resourceArray) {
      // console.log(this._resourceArray);
      return this._resourceArray;
    }
    return null;
  }

  /**
   * Asks for one page as {@link resources_getList} does, and says whether it
   * is still the newest read of this resource once it has answered: what the
   * resource holds is then the newer read's, never this one's.
   *
   * @param options - The page and search.
   * @returns The parameters asked with (null as `resources_getList` says),
   *   and whether a newer read replaced this one.
   */
  private async page_ask(options: Partial<ListOptions>): Promise<PageAsked> {
    const answer: Promise<ListOptions | null> = this.resources_getList(options);
    // resources_getList numbers its read before it first waits, so this is its number.
    const mine: number = this._readSeq;
    const asked: ListOptions | null = await answer;
    return { asked, superseded: mine !== this._readSeq };
  }

  /**
   * Asks CUBE for one page of the collection, as the caller's parameters
   * name it, and keeps what came as the resource's collection and rows.
   *
   * The search is CUBE's to answer: a query it refuses is refused here
   * (thrown), never asked again without its search and redone on one page
   * by a guess at what the fields mean. Nothing of an earlier question
   * stays readable meanwhile: the collection and rows are cleared before
   * anything is asked, so a refusal leaves none, never the last query's.
   *
   * @param options - The page and search, as CUBE's query parameters; no
   *   bound named asks for a page of {@link PAGE_SIZE}.
   * @param resourceMethod - The fetch to bind, when one is given.
   * @returns The parameters asked with; null when the answer was not a list,
   *   or when a newer read of this resource was asked before it answered.
   * @throws {Error} What CUBE's answer was, when it refused or did not answer.
   *
   * @example
   * ```ts
   * await resource.resources_getList({ name: 'pl-dircopy', limit: 10 });
   * ```
   */
  async resources_getList(
    options?: Partial<ListOptions>,
    resourceMethod?: (params: ListOptions) => Promise<ListResource | Resource>
  ): Promise<ListOptions | null> {
    // A caller that named no bound is asking for the collection, not for the
    // first twenty of it. The default that used to sit here answered a
    // different question than the one asked (#401), and said nothing about
    // the difference. `resources_getAll` pages explicitly and passes its own
    // limit, so it is unaffected.
    const params: ListOptions = {
      limit: PAGE_SIZE,
      offset: 0,
      ...options,
    };
    // Remove the "fields" otherwise some list resource ops break
    const { fields, ...pureparams }: ListOptions = params;
    if (resourceMethod) {
      this.resourceMethod = resourceMethod;
    }
    this._resourceCollection = null;
    this._resourceArray = null;
    this._resourceArrayItems = null;
    // Each read is numbered as it is asked; an older read answering after a newer one was asked keeps nothing.
    const mine: number = ++this._readSeq;
    // Only a query that names a search or a bound guards the rows: an implicit read of the whole
    // collection that failed may simply be read again.
    this._queryAsked = Object.keys(options ?? {}).some((key: string): boolean => key !== 'fields');

    await this.lazyBinding_resolve();

    if (!this.resourceMethod) return params;
    const resources: ListResource | Resource | null = await this.resourceMethod(pureparams);
    // A newer read was asked meanwhile: this one's caller gets nothing, never the newer one's rows.
    if (mine !== this._readSeq) return null;
    if (resources == undefined || resources == null) {
      console.log(
        this._resourceName + " resource list returned 'undefined' or 'null'"
      );
      return params;
    }

    this._resourceCollection = resources;
    if (!resource_isList(this._resourceCollection)) {
      return null;
    }
    this._resourceArray = this._resourceCollection?.getItems() as ItemResource[] | null;
    this._resourceArrayItems =
      this.resourceItems_buildFromCollection(resources);
    return params;
  }
}

/**
 * Helper to get resource fields from a resource object.
 * @param obj - The resource object.
 * @param fields - The fields to extract.
 * @returns A SimpleRecord of fields or null.
 */
export function resourceFields_get(
  obj: Resource | ListResource,
  fields: string[]
): SimpleRecord | null {
  const chrisResource: ChRISResource = new ChRISResource();
  const item: Item[] | null =
    chrisResource.resourceItems_buildFromCollection(obj);
  const resourceData: FilteredResourceData | null =
    chrisResource.resources_filterByFields({
      resources: obj,
      items: item,
      fields: fields,
    });
  if (!resourceData) {
    return null;
  }
  return resourceData.tableData[0];
}