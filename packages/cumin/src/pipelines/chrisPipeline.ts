/**
 * @file ChRIS Pipeline and Workflow operations.
 *
 * Provides functions to list registered pipelines, resolve them by name or ID,
 * and create workflow instances (the runtime execution of a pipeline on a feed node).
 *
 * Terminology:
 *   Pipeline  — the registered DAG template in CUBE
 *   Workflow  — a pipeline instantiated on a specific plugin instance node
 *
 * @module
 */

import { chrisConnection } from "../connect/chrisConnection.js";
import { DATA_CARRIER_SHAPE, ShapeError, itemData_get, items_get, listData_get, resource_call, type Client, type DataCarrier, shape_nullable, shape_object, shape_build, type Shape } from "../chrisapi/adapter.js";
import { pipelineRecord_keep, pipelineRecord_recall, pipelineResource_keep } from "./pipelineMemo.js";
import { listPages_drain, type ListPage } from "../chrisapi/contract.js";
import { ChRISResourceGroup } from "../resources/chrisResourceGroup.js";
import { errorStack } from "../error/errorStack.js";
import { Result, Ok, Err } from "../utils/result.js";

/** Optional name filter for pipeline list queries. */
interface PipelineSearchParams {
  name?: string;
  [key: string]: unknown;
}

/** Slice of a pipeline source file item as returned by the API. */
interface PipelineSourceFileItem {
  data: { fname: string; pipeline_name?: string };
}

/** Slice of a list resource that only exposes its items. */
interface ItemListSlice {
  getItems: () => unknown[];
  hasNextPage?: boolean;
}

/** Record slice carrying just a numeric id. */
interface IdRecord {
  id: number;
}

/** A record whose id is used as a number. */
const ID_SHAPE: Shape<IdRecord> = shape_build<IdRecord>('a record')(['id', 'number']);

/** A list item that carries a record with an id. */
interface IdItem {
  /** The record. */
  data: IdRecord;
}

/** A list item whose data's id is used as a number. */
const ID_ITEM_SHAPE: Shape<IdItem> = shape_build<IdItem>('a list item')(['data', ID_SHAPE]);

/** A list resource read for its items: they are fetched by calling it; whether there is a next page is read when it says. */
const ITEM_LIST_SLICE_SHAPE: Shape<ItemListSlice> = shape_build<ItemListSlice>('a list')(['getItems', 'function'], ['hasNextPage', 'boolean?']);

/** A pipeline source file in a list: its file name is split as text, and its pipeline's name read as text when there. */
const SOURCE_FILE_ITEM_SHAPE: Shape<PipelineSourceFileItem> = shape_build<PipelineSourceFileItem>('a pipeline source file')(
  ['data', shape_build<PipelineSourceFileItem['data']>('a pipeline source file')(['fname', 'string'], ['pipeline_name', 'string?'])],
);

/** A page of pipelines: its items are fetched by calling it, and its rows read from its data. */
interface PipelinePage {
  /** Fetches the page's items. */
  getItems: () => unknown;
  /** The page's rows; read through a shape of their own. */
  data?: unknown;
}

/** A page of pipelines as searched by name. */
const PIPELINE_PAGE_SHAPE: Shape<PipelinePage> = shape_build<PipelinePage>('a page of pipelines')(['getItems', 'function']);

/** A workflow just made: a resource whose data and instances are read through checks of their own. */
const WORKFLOW_SHAPE: Shape<DataCarrier> = shape_object<DataCarrier>('a workflow');

/** How many pipelines a name search reads: exact names seldom collide. */
const PIPELINE_SEARCH_LIMIT: number = 100;


/**
 * Group handler for ChRIS pipelines.
 */
export class ChRISPipelineGroup extends ChRISResourceGroup {
  constructor() {
    super('Pipelines', 'getPipelines');
  }
}

/**
 * Minimal shape of a pipeline record as returned by the ChRIS API.
 */
export interface PipelineRecord {
  id: number;
  name: string;
  description?: string | null;
  authors?: string | null;
  category?: string | null;
  locked?: boolean | null;
  /** Filesystem-safe slug derived from the pipeline source filename (e.g. "Varus_valgus_full_4crg2N7"). */
  slug?: string | null;
  [key: string]: unknown;
}

/** A pipeline as CUBE answers: its id is used as a number (a key, an argument) and its name as text. */
const PIPELINE_RECORD_SHAPE: Shape<PipelineRecord> = shape_build<PipelineRecord>('a pipeline')(['id', 'number'], ['name', 'string']);

/**
 * A pipeline as a row of a listing table. Such a row holds the fields that
 * were asked for, as the table made them (its id is text cut from an
 * address unless the id field was asked for), so nothing in it is held to
 * a kind here; those who read it check what they read.
 */
const PIPELINE_TABLE_ROW_SHAPE: Shape<PipelineRecord> = shape_build<PipelineRecord>('a pipeline row')(
  ['id', 'number'], ['name', 'string'], ['description', 'string?|null'], ['authors', 'string?|null'], ['category', 'string?|null'], ['locked', 'boolean?|null'], ['slug', 'string?|null'],
);

/**
 * Per-node override for a workflow execution.
 * All fields are optional — omitted fields use the pipeline's defaults.
 */
export interface WorkflowNodeOverride {
  piping_id: number;
  compute_resource_name?: string;
  title?: string;
  cpu_limit?: unknown;
  memory_limit?: unknown;
  gpu_limit?: unknown;
  number_of_workers?: unknown;
  plugin_parameter_defaults?: Array<{ name: string; default: unknown }>;
}

/**
 * Options for creating a workflow.
 */
export interface WorkflowCreateOptions {
  /** Numeric ID of the previous plugin instance to attach the workflow root to. */
  previousPluginInstId: number;
  /** Per-node overrides. If omitted, all nodes run with pipeline defaults. */
  nodeOverrides?: WorkflowNodeOverride[];
}

/**
 * Result of a successful workflow creation.
 */
export interface WorkflowResult {
  workflowId: number;
  /** Plugin instance IDs created by this workflow, in DAG order. */
  pluginInstanceIds: number[];
}

/**
 * The registry as one walk read it.
 *
 * @example
 * const read: PipelineRegistryRead = { records: [], whole: true };
 */
export interface PipelineRegistryRead {
  /** The pipelines read. */
  records: PipelineRecord[];
  /** Whether they are the whole registry: false when the walk stopped short, or its first page said nothing. */
  whole: boolean;
}

/**
 * Reads the registered pipelines, optionally filtered by name substring,
 * and says whether what was read is all of them.
 *
 * @param search - Optional name substring filter.
 * @returns The records and whether they are whole; Err when the first page could not be fetched.
 *
 * @example
 * const read: Result<PipelineRegistryRead> = await pipelineRegistry_read();
 */
export async function pipelineRegistry_read(search?: string): Promise<Result<PipelineRegistryRead>> {
  try {
    const group: ChRISPipelineGroup = new ChRISPipelineGroup();
    const params: PipelineSearchParams = search ? { name: search } : {};
    const result = await group.asset.resources_getAll(params);
    // No rows are "no pipelines" only when the first page came whole; a walk that stopped short says so.
    const whole: boolean = result?.incomplete === undefined && group.asset.firstPage_isWhole();
    const records: PipelineRecord[] = result?.tableData ? listData_get({ data: result.tableData }, PIPELINE_TABLE_ROW_SHAPE) : [];
    return Ok({ records, whole });
  } catch (error: unknown) {
    const msg: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push('error', `pipelines_list: ${msg}`);
    return Err();
  }
}

/**
 * Lists all registered pipelines, optionally filtered by name substring.
 *
 * @param search - Optional name substring filter.
 * @returns Result containing array of PipelineRecord on success.
 */
export async function pipelines_list(
  search?: string
): Promise<Result<PipelineRecord[]>> {
  const read: Result<PipelineRegistryRead> = await pipelineRegistry_read(search);
  return read.ok ? Ok(read.value.records) : Err();
}

/**
 * Resolves a pipeline by name (exact match first, then substring) or numeric ID string.
 *
 * One resolution per specifier per session: the answer is kept on the
 * connection's client (see pipelineMemo), so a diagram asked again — the
 * browser asks one per pipeline card on every visit to /bin — costs no
 * search. A miss is never kept.
 *
 * @param nameOrId - Pipeline name or numeric ID.
 * @returns Result containing the matched PipelineRecord.
 */
export async function pipeline_resolve(
  nameOrId: string
): Promise<Result<PipelineRecord>> {
  const client = await chrisConnection.client_get();
  if (!client) {
    errorStack.stack_push('error', 'Not connected to ChRIS');
    return Err();
  }
  // What was typed may itself name an id (a number, or a slug ending `_idN`). That id is the answer's, or
  // there is no answer: a pipeline remembered under the same words for another reason (its name happens
  // to be those words) does not stand in for it, and neither does one a search by name turns up.
  const wantedID: number | null = specifierID_read(nameOrId);
  const kept: PipelineRecord | null = pipelineRecord_recall(client, nameOrId);
  if (kept !== null && (wantedID === null || kept.id === wantedID)) return Ok(kept);
  const resolved: Result<PipelineRecord> = await pipelineResolve_fetch(client, nameOrId);
  if (resolved.ok && wantedID !== null && resolved.value.id !== wantedID) {
    errorStack.stack_push('error', `No pipeline matching '${nameOrId}'`);
    return Err();
  }
  if (resolved.ok) pipelineRecord_keep(client, nameOrId, resolved.value);
  return resolved;
}

/** A pipeline's item as a listing served it, with the id it is kept under. */
interface KeptItem {
  /** The pipeline's id. */
  id: number;
  /** The chrisapi item. */
  item: DataCarrier;
}

/**
 * Reads the chrisapi items a pipeline listing served, each with its id,
 * so that they can be kept and the pipings read off them without listing
 * the pipeline again. Nothing is kept here: the whole page is read, and
 * may be refused, before any of it goes into the memo.
 *
 * @param page - The list response.
 * @returns The items, each with its pipeline's id.
 * @throws {ShapeError} When the page's items are not a list of resources, or one carries no data or data that is not a pipeline's.
 */
function pipelineItems_read(page: PipelinePage): KeptItem[] {
  const items: DataCarrier[] = items_get(page, DATA_CARRIER_SHAPE);
  const kept: KeptItem[] = [];
  for (let at: number = 0; at < items.length; at++) {
    const item: DataCarrier = items[at];
    // Held to what a pipeline is, as a later read of the kept item will hold it: an item that is not one,
    // or that carries nothing, fails the page here at its place, and is never kept or passed over.
    const carried: unknown = item.data;
    if (carried === undefined || carried === null) throw new ShapeError('a list of a pipeline', `items[${String(at)}].data`, carried === null ? 'null' : 'missing', 'an object');
    const data: PipelineRecord = PIPELINE_RECORD_SHAPE.value_check(carried, `items[${String(at)}].data`, 'a list of a pipeline');
    kept.push({ id: data.id, item });
  }
  return kept;
}

/**
 * Resolves a pipeline against CUBE: the wire half of pipeline_resolve.
 *
 * @param client - The connection's client.
 * @param nameOrId - Pipeline name or numeric ID.
 * @returns Result containing the matched PipelineRecord.
 */
/**
 * The id that what was typed names by itself, if it names one: all digits
 * are an id, and a `/bin` slug ends in the id it was minted from.
 *
 * @param specifier - What was typed.
 * @returns The id, or null when the words name none.
 */
function specifierID_read(specifier: string): number | null {
  if (/^\d+$/.test(specifier)) return parseInt(specifier, 10);
  const slug: RegExpMatchArray | null = specifier.match(/_id(\d+)$/);
  return slug === null ? null : parseInt(slug[1], 10);
}

/**
 * Reads one pipeline by its id, and keeps its item for the pipings to be
 * read off. What is kept and answered is the pipeline that was asked for:
 * an answer with no data is no pipeline (nothing is kept), and an answer
 * that is another pipeline's is refused.
 *
 * @param client - The connection's client.
 * @param pipelineID - The id asked for.
 * @returns The pipeline's record, or null when CUBE answers none.
 * @throws {ShapeError} When the answer is not a pipeline, or is not the one asked for.
 */
async function pipelineByID_read(client: Client, pipelineID: number): Promise<PipelineRecord | null> {
  const pipeline: DataCarrier | null = await resource_call(client, shape_nullable(DATA_CARRIER_SHAPE), 'getPipeline', pipelineID);
  if (pipeline === null) return null;
  const data: PipelineRecord | null = itemData_get(pipeline, PIPELINE_RECORD_SHAPE);
  if (data === null) return null;
  if (data.id !== pipelineID) throw new ShapeError('a pipeline', 'data.id', "another pipeline's", `pipeline ${String(pipelineID)}'s`);
  pipelineResource_keep(client, data.id, pipeline);
  return data;
}

/**
 * Reads the pipeline a slug's id names, as one way among several of
 * finding it. An answer that is not a pipeline, or is another's, is said
 * and is a failure: it is not a miss to be searched around. Anything else
 * (CUBE has no such id, CUBE cannot be reached) is a miss, and leaves the
 * other ways to be tried.
 *
 * @param client - The connection's client.
 * @param pipelineID - The id the slug names.
 * @returns The record; null on a miss; a failure, with the reason on the error stack, on a malformed answer.
 */
async function pipelineBySlugID_read(client: Client, pipelineID: number): Promise<Result<PipelineRecord | null>> {
  try {
    return Ok(await pipelineByID_read(client, pipelineID));
  } catch (error: unknown) {
    if (!(error instanceof ShapeError)) return Ok(null);
    errorStack.stack_push('error', `pipeline_resolve: ${error.message}`);
    return Err();
  }
}

/**
 * Reads the pipeline a number names.
 *
 * @param client - The connection's client.
 * @param numericId - The number typed.
 * @returns The record, or a failure with the reason on the error stack.
 */
async function pipelineByNumber_resolve(client: Client, numericId: number): Promise<Result<PipelineRecord>> {
  try {
    const data: PipelineRecord | null = await pipelineByID_read(client, numericId);
    if (!data) {
      errorStack.stack_push('error', `Pipeline with ID ${numericId} not found`);
      return Err();
    }
    return Ok(data);
  } catch (error: unknown) {
    const msg: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push('error', `pipeline_resolve: ${msg}`);
    return Err();
  }
}

/**
 * Searches the pipelines by name, keeping the items the search served (a
 * pipeline's pipings hang off its item). The search is read as a page, not
 * through pipelines_list, so those items can be kept; the whole answer is
 * read, and held to what is read of it, before any of it is kept: a page
 * whose items or rows are not what they should be is an error on the stack,
 * and leaves the memo as it was. A slug's id is the pipeline it means: one
 * that the search turns up under another id is left out.
 *
 * @param client - The connection's client.
 * @param nameOrId - What was typed.
 * @returns The pipelines found, or a failure with the reason on the error stack.
 */
async function pipelinesByName_search(client: Client, nameOrId: string): Promise<Result<PipelineRecord[]>> {
  let found: PipelineRecord[];
  let served: KeptItem[];
  try {
    const page: PipelinePage = await resource_call(client, PIPELINE_PAGE_SHAPE, 'getPipelines', { name: nameOrId, limit: PIPELINE_SEARCH_LIMIT });
    found = listData_get(page, PIPELINE_RECORD_SHAPE);
    served = pipelineItems_read(page);
  } catch (error: unknown) {
    const msg: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push('error', `pipelines_list: ${msg}`);
    return Err();
  }
  for (const one of served) pipelineResource_keep(client, one.id, one.item);
  const slugWanted: number | null = specifierID_read(nameOrId);
  if (slugWanted !== null) found = found.filter((p: PipelineRecord): boolean => p.id === slugWanted);
  return Ok(found);
}

/**
 * Finds a pipeline by a source file's name: the file whose base name, less
 * its YAML extension, is what was typed, and the pipeline of that file's name.
 *
 * @param client - The connection's client.
 * @param nameOrId - What was typed.
 * @returns The record; null when no source file leads to one; a failure, with
 *   the reason on the error stack, when an answer was malformed or the listing failed.
 */
async function pipelineBySourceFile_find(client: Client, nameOrId: string): Promise<Result<PipelineRecord | null>> {
  try {
    const sfList: ItemListSlice = await resource_call(
      client, ITEM_LIST_SLICE_SHAPE, 'getPipelineSourceFiles', { fname: nameOrId, limit: 1 }
    );
    const sfItems: PipelineSourceFileItem[] = items_get(sfList, SOURCE_FILE_ITEM_SHAPE).filter(
      (item: PipelineSourceFileItem) => {
        const base: string = item.data.fname.split('/').pop() ?? '';
        return base.replace(/\.(ya?ml)$/i, '') === nameOrId;
      }
    );
    if (sfItems.length > 0 && sfItems[0].data.pipeline_name) {
      const byName: Result<PipelineRecord[]> = await pipelines_list(sfItems[0].data.pipeline_name);
      // A listing that failed has said why; that is the answer, not "no such pipeline".
      if (!byName.ok) return Err();
      const exactByName: PipelineRecord | undefined = byName.value.find(
        (p: PipelineRecord) => p.name === sfItems[0].data.pipeline_name
      );
      if (exactByName) return Ok(exactByName);
    }
  } catch (error: unknown) {
    // A source-file answer that is not what is read is said, with its place: it is not a miss. Anything
    // else (CUBE would not answer) leaves this way of finding the pipeline untried, as before.
    if (error instanceof ShapeError) {
      errorStack.stack_push('error', `pipeline_resolve: ${error.message}`);
      return Err();
    }
  }
  return Ok(null);
}

/**
 * The ways tried when a search by name found nothing: the id a slug names,
 * then a source file's name.
 *
 * @param client - The connection's client.
 * @param nameOrId - What was typed.
 * @returns The record, or a failure with the reason on the error stack.
 */
async function pipelineFallback_find(client: Client, nameOrId: string): Promise<Result<PipelineRecord>> {
  // ID-suffix fallback: slug of form "{name}_id{N}" generated for pipelines without source files
  const idSuffixMatch: RegExpMatchArray | null = nameOrId.match(/_id(\d+)$/);
  if (idSuffixMatch) {
    const directId: number = parseInt(idSuffixMatch[1], 10);
    const direct: Result<PipelineRecord | null> = await pipelineBySlugID_read(client, directId);
    if (!direct.ok) return Err();
    if (direct.value) return Ok(direct.value);
  }
  // Slug fallback: treat nameOrId as a source file fname fragment
  const bySource: Result<PipelineRecord | null> = await pipelineBySourceFile_find(client, nameOrId);
  if (!bySource.ok) return Err();
  if (bySource.value) return Ok(bySource.value);
  errorStack.stack_push('error', `No pipeline matching '${nameOrId}'`);
  return Err();
}

/**
 * Finds one pipeline by what a person typed: its id, a `/bin` slug that
 * names its id, its exact name, or a source file's name.
 *
 * @param client - The connection's client.
 * @param nameOrId - What was typed.
 * @returns The pipeline's record, or a failure with the reason on the error stack.
 */
async function pipelineResolve_fetch(
  client: Client,
  nameOrId: string
): Promise<Result<PipelineRecord>> {
  if (/^\d+$/.test(nameOrId)) return pipelineByNumber_resolve(client, parseInt(nameOrId, 10));

  // A /bin slug names its pipeline's id (`<base>_id<N>`, minted by the
  // listing from the record), so the id is the identity: one list by id
  // answers, where a name search for the slug is a certain miss and the
  // id only its fallback — two requests. A pipeline CUBE itself named
  // `..._idN` is listed in /bin under its own id, so a bare slug never
  // means it.
  const slugID: RegExpMatchArray | null = nameOrId.match(/_id(\d+)$/);
  if (slugID) {
    const bySlug: Result<PipelineRecord | null> = await pipelineBySlugID_read(client, parseInt(slugID[1], 10));
    if (!bySlug.ok) return Err();
    if (bySlug.value) return Ok(bySlug.value);
  }

  const searched: Result<PipelineRecord[]> = await pipelinesByName_search(client, nameOrId);
  if (!searched.ok) return Err();
  const found: PipelineRecord[] = searched.value;
  const exact: PipelineRecord | undefined = found.find(
    (p: PipelineRecord) => p.name === nameOrId
  );
  if (exact) return Ok(exact);
  if (found.length === 1) return Ok(found[0]);
  if (found.length === 0) return pipelineFallback_find(client, nameOrId);

  errorStack.stack_push(
    'error',
    `Ambiguous: ${found.length} pipelines match '${nameOrId}'. Use ID or full name.`
  );
  return Err();
}

/**
 * Creates a workflow — instantiates a pipeline on a specific plugin instance node.
 *
 * @param pipelineId - Numeric ID of the registered pipeline.
 * @param options - Execution options including the previous node and optional overrides.
 * @returns Result containing workflow ID and created plugin instance IDs.
 */
export async function pipeline_createWorkflow(
  pipelineId: number,
  options: WorkflowCreateOptions
): Promise<Result<WorkflowResult>> {
  const client = await chrisConnection.client_get();
  if (!client) {
    errorStack.stack_push('error', 'Not connected to ChRIS');
    return Err();
  }

  try {
    let nodes_info: WorkflowNodeOverride[];

    if (options.nodeOverrides && options.nodeOverrides.length > 0) {
      nodes_info = options.nodeOverrides;
    } else {
      const pipeline = await client.getPipeline(pipelineId);
      if (!pipeline) {
        errorStack.stack_push('error', `Pipeline ${pipelineId} not found`);
        return Err();
      }

      const pipings: Array<{ data: IdRecord }> = await listPages_drain(
        async (offset: number, limit: number): Promise<ListPage<{ data: IdRecord }>> => {
          const response: ItemListSlice = await resource_call(
            pipeline, ITEM_LIST_SLICE_SHAPE, 'getPluginPipings', { limit, offset }
          );
          return { data: items_get(response, ID_ITEM_SHAPE), totalCount: null, hasMore: response.hasNextPage };
        },
      );
      nodes_info = pipings.map((p: { data: IdRecord }) => ({ piping_id: p.data.id }));
    }

    const workflow: object | null = await resource_call(client, shape_nullable(WORKFLOW_SHAPE), 'createWorkflow', pipelineId, {
      previous_plugin_inst_id: options.previousPluginInstId,
      nodes_info: JSON.stringify(nodes_info),
    });

    if (!workflow) {
      errorStack.stack_push('error', 'createWorkflow returned empty response');
      return Err();
    }

    const workflowRecord: IdRecord | null = itemData_get(workflow, ID_SHAPE);
    if (!workflowRecord) {
      errorStack.stack_push('error', 'createWorkflow response carried no data');
      return Err();
    }
    const workflowId: number = workflowRecord.id;

    const instances: Array<{ data: IdRecord }> = await listPages_drain(
      async (offset: number, limit: number): Promise<ListPage<{ data: IdRecord }>> => {
        const response: ItemListSlice = await resource_call(
          workflow, ITEM_LIST_SLICE_SHAPE, 'getPluginInstances', { limit, offset }
        );
        return { data: items_get(response, ID_ITEM_SHAPE), totalCount: null, hasMore: response.hasNextPage };
      },
    );
    const pluginInstanceIds: number[] = instances.map(
      (inst: { data: IdRecord }) => inst.data.id
    );

    return Ok({ workflowId, pluginInstanceIds });
  } catch (error: unknown) {
    const msg: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push('error', `pipeline_createWorkflow: ${msg}`);
    return Err();
  }
}
