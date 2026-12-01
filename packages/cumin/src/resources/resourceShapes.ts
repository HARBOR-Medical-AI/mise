/**
 * @file The shapes a ChRIS resource walk reads and answers with: listing
 * options, a collection's items, and the rows a walk gives a surface.
 *
 * Key components:
 * - ListOptions, SimpleRecord: what a listing is asked with.
 * - Item, ResourceFieldsPerItem, ResourcesByFields: a collection's items and their fields.
 * - FilteredResourceData, WholeWalk: the rows a walk answers with, and how a whole walk keeps them.
 * - Dictionary: one item's fields as a record.
 *
 * Typical usage:
 * ```ts
 * const asked: ListOptions = { limit: 100, offset: 0 };
 * ```
 *
 * Dependencies: the SDK's resource types, through the adapter.
 *
 * @module
 */

import type { ListResource, Resource } from "../chrisapi/adapter.js";

/**
 * A simple record with string keys and unknown values.
 */
export interface SimpleRecord {
  [key: string]: unknown;
}

/**
 * Options for listing resources, including pagination.
 */
export interface ListOptions extends SimpleRecord {
  limit?: number;
  offset?: number;
}

/**
 * Represents an item in a resource collection.
 */
export interface Item {
  data: Array<{ name: string; value: unknown }>;
  href: string;
  links: Array<unknown>;
}

/**
 * What a listing was fetched as, and with which options.
 *
 * @example
 * ```ts
 * const fetched: ResourcesFromOptions = { resources: null, options: { limit: 100 } };
 * ```
 */
export interface ResourcesFromOptions {
  resources: ListResource | Resource | null;
  options?: ListOptions | null;
}

/**
 * Contains items and the fields available for them.
 */
export interface ResourceFieldsPerItem {
  items: Item[];
  fields: string[];
}

/**
 * Contains resources, items, options, and selected fields.
 */
export interface ResourcesByFields extends ResourcesFromOptions {
  items: Item[] | null;
  fields: string[];
}

/**
 * Contains data filtered for table display and selected fields.
 */
export interface FilteredResourceData {
  tableData: Record<string, unknown>[];
  selectedFields: string[];
  /** Total count of items in the full collection (may exceed tableData.length when paginated). */
  totalCount?: number;
  /**
   * Set when the walk could not finish — a page the server refused, or a
   * bound the caller asked for and the collection exceeded. A listing that
   * is short must say so; a surface that renders `tableData` without
   * reading this is showing a page and calling it the answer.
   */
  incomplete?: {
    /** How many were gathered before it stopped. */
    gathered: number;
    /** Why it stopped, in words a surface can render. */
    reason: string;
  };
}

/**
 * How a whole walk keeps its rows (`ChRISResource.resources_getWhole`).
 *
 * @example
 * ```ts
 * const walk: WholeWalk = { hrefs: true };
 * ```
 */
export interface WholeWalk {
  /** Keep each row's own REST address, as `href`, so a caller can act on the row without finding it again. */
  hrefs?: boolean;
}

/**
 * A dictionary with string keys and primitive values.
 */
export interface Dictionary {
  [key: string]: string | number | boolean;
}
