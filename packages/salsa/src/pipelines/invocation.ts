/**
 * @file Pure preparation of one registered Pipeline Workflow invocation.
 *
 * This module validates sparse or complete YAML overlays, applies global/file/CLI
 * precedence, and produces the complete `nodes_info` payload CUBE expects. It
 * assumes the manifest has already been fetched from the authenticated CUBE.
 *
 * @module
 */
import { Err, Ok, Result, errorStack } from '@fnndsc/cumin';
import type {
  PipelineManifest,
  PipelineManifestNode,
  PipelineManifestParameterDefault,
} from './manifest.js';

/** Hosted plugin parameter schema used to validate one runtime binding. */
export interface PipelineParameterDefinition {
  /** Hosted parameter name. */
  name: string;
  /** CUBE parameter type. */
  type: string;
  /** Whether the hosted plugin permits omission. */
  optional: boolean;
  /** Plugin-declared default. */
  default?: unknown;
  /** Plugin-declared help text. */
  help?: string;
}

/** Surface-neutral binding of one value to one pipeline node field. */
export interface PipelineInvocationBinding {
  /** Unique node title or exact `@<piping-id>` selector. */
  node: string;
  /** Hosted parameter name or reserved execution-control name. */
  field: string;
  /** Typed runtime value. */
  value: unknown;
}

/** Complete CUBE `nodes_info` entry for one plugin piping. */
export interface PreparedWorkflowNode {
  /** CUBE plugin piping ID. */
  piping_id: number;
  /** Authored node title. */
  title: string;
  /** Effective compute placement. */
  compute_resource_name: string;
  /** Effective CPU limit. */
  cpu_limit?: unknown;
  /** Effective memory limit. */
  memory_limit?: unknown;
  /** Effective GPU limit. */
  gpu_limit?: unknown;
  /** Effective worker count. */
  number_of_workers?: unknown;
  /** Complete registered parameter values plus runtime overrides. */
  plugin_parameter_defaults: Array<{ name: string; default: unknown }>;
}

/** Fully resolved Pipeline Workflow creation input. */
export interface PreparedPipelineInvocation {
  /** Registered Pipeline ID. */
  pipelineID: number;
  /** Complete merged Workflow node override set. */
  nodeOverrides: PreparedWorkflowNode[];
}

/** Inputs accepted by pure pipeline invocation preparation. */
export interface PipelineInvocationPrepareOptions {
  /** Selected registered Pipeline manifest. */
  manifest: PipelineManifest;
  /** Baseline compute placement for every piping. */
  globalCompute?: string;
  /** Parsed CFS YAML overlay. */
  parameterFile?: unknown;
  /** Explicit node-qualified command or GUI bindings. */
  cliBindings?: PipelineInvocationBinding[];
}

interface InvocationNode extends PipelineManifestNode {
  computeResources?: string[];
  parameterDefinitions?: PipelineParameterDefinition[];
}

type UnknownRecord = Record<string, unknown>;

const EXECUTION_FIELDS: ReadonlySet<string> = new Set([
  'compute_resource_name',
  'cpu_limit',
  'memory_limit',
  'gpu_limit',
  'number_of_workers',
]);
const DOCUMENT_FIELDS: ReadonlySet<string> = new Set(['name', 'pipeline_id', 'plugin_tree']);
const PLUGIN_TREE_FIELDS: ReadonlySet<string> = new Set(['root_index', 'tree']);
const NODE_FIELDS: ReadonlySet<string> = new Set([
  'piping_id', 'title', 'plugin_name', 'plugin_version',
  'compute_resource_name', 'cpu_limit', 'memory_limit', 'gpu_limit', 'number_of_workers',
  'plugin_parameter_defaults', 'child_indices',
]);
const PARAMETER_FIELDS: ReadonlySet<string> = new Set(['name', 'default']);

function record_is(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fields_validate(record: UnknownRecord, allowed: ReadonlySet<string>, location: string): boolean {
  const unknown: string | undefined = Object.keys(record).find((field: string): boolean => !allowed.has(field));
  if (unknown === undefined) return true;
  errorStack.stack_push('error', `Unknown ${location} field '${unknown}'.`);
  return false;
}

function node_resolve(nodes: InvocationNode[], selector: string): InvocationNode | null {
  if (selector.startsWith('@') && /^@\d+$/.test(selector)) {
    const pipingID: number = Number(selector.slice(1));
    return nodes.find((node: InvocationNode): boolean => node.pipingID === pipingID) ?? null;
  }
  const matches: InvocationNode[] = nodes.filter((node: InvocationNode): boolean => node.title === selector);
  return matches.length === 1 ? matches[0] : null;
}

function executionField_set(node: PreparedWorkflowNode, field: string, value: unknown): void {
  if (field === 'compute_resource_name') node.compute_resource_name = String(value);
  else if (field === 'cpu_limit') node.cpu_limit = value;
  else if (field === 'memory_limit') node.memory_limit = value;
  else if (field === 'gpu_limit') node.gpu_limit = value;
  else if (field === 'number_of_workers') node.number_of_workers = value;
}

function executionValue_isValid(field: string, value: unknown): boolean {
  if (field === 'compute_resource_name') return typeof value === 'string' && value.trim().length > 0;
  if (field === 'gpu_limit' || field === 'number_of_workers') {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0;
  }
  return (typeof value === 'number' && Number.isFinite(value) && value >= 0) ||
    (typeof value === 'string' && value.trim().length > 0);
}

function parameter_set(node: PreparedWorkflowNode, name: string, value: unknown): void {
  const current: { name: string; default: unknown } | undefined = node.plugin_parameter_defaults
    .find((parameter: { name: string; default: unknown }): boolean => parameter.name === name);
  if (current) current.default = value;
  else node.plugin_parameter_defaults.push({ name, default: value });
}

function parameter_known(node: InvocationNode, name: string): boolean {
  if (node.parameterDefinitions !== undefined) {
    return node.parameterDefinitions.some((parameter: PipelineParameterDefinition): boolean => parameter.name === name);
  }
  return node.parameterDefaults.some((parameter): boolean => parameter.name === name);
}

function parameter_valueValid(node: InvocationNode, name: string, value: unknown): boolean {
  const definition: PipelineParameterDefinition | undefined = node.parameterDefinitions
    ?.find((parameter: PipelineParameterDefinition): boolean => parameter.name === name);
  if (!definition || value === null || value === undefined) return true;
  const type: string = definition.type.toLowerCase();
  const check: ((value: unknown) => boolean) | undefined = PARAMETER_TYPE_CHECKS.get(type);
  if (check === undefined) return false;
  return check(value);
}

/**
 * Whether a value is a whole number.
 *
 * @param value - The value.
 * @returns True for an integer.
 */
function value_isInteger(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value);
}

/**
 * Whether a value is a finite number.
 *
 * @param value - The value.
 * @returns True for a finite number.
 */
function value_isFinite(value: unknown): boolean {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Whether a value is a boolean.
 *
 * @param value - The value.
 * @returns True for true or false.
 */
function value_isBoolean(value: unknown): boolean {
  return typeof value === 'boolean';
}

/**
 * Whether a value is text.
 *
 * @param value - The value.
 * @returns True for a string.
 */
function value_isText(value: unknown): boolean {
  return typeof value === 'string';
}

/**
 * The check of a hosted parameter type, by its lowercased word. A Map, so
 * a word that is an object's own property name (`constructor`) is no type,
 * as any word the table does not hold: such a type takes no value.
 */
const PARAMETER_TYPE_CHECKS: ReadonlyMap<string, (value: unknown) => boolean> = new Map<string, (value: unknown) => boolean>([
  ['integer', value_isInteger],
  ['int', value_isInteger],
  ['float', value_isFinite],
  ['number', value_isFinite],
  ['boolean', value_isBoolean],
  ['bool', value_isBoolean],
  ['str', value_isText],
  ['string', value_isText],
  ['path', value_isText],
  ['unextpath', value_isText],
]);

/** The prepared nodes of one invocation, by piping id. */
type PreparedNodes = Map<number, PreparedWorkflowNode>;

/**
 * Says why an invocation is refused, on the error stack.
 *
 * @param message - The reason.
 * @returns False, for the caller to return.
 */
function refusal_say(message: string): false {
  errorStack.stack_push('error', message);
  return false;
}

/**
 * Every node of the manifest as CUBE would run it unchanged: its registered
 * values, the global compute placement over its own.
 *
 * @param nodes - The manifest's nodes.
 * @param globalCompute - The baseline compute placement, when given.
 * @returns The prepared nodes, by piping id.
 */
function preparedNodes_seed(nodes: ReadonlyArray<InvocationNode>, globalCompute: string | undefined): PreparedNodes {
  const preparedByID: PreparedNodes = new Map();
  for (const node of nodes) {
    preparedByID.set(node.pipingID, {
      piping_id: node.pipingID,
      title: node.title,
      compute_resource_name: globalCompute ?? node.computeResourceName,
      cpu_limit: node.cpuLimit,
      memory_limit: node.memoryLimit,
      gpu_limit: node.gpuLimit,
      number_of_workers: node.numberOfWorkers,
      plugin_parameter_defaults: node.parameterDefaults.map((parameter) => ({
        name: parameter.name,
        default: parameter.value,
      })),
    });
  }
  return preparedByID;
}

/**
 * Checks a parameter file's own fields against the registered pipeline: its
 * fields, the name and id it asserts, and its tree's root.
 *
 * @param document - The parameter file.
 * @param manifest - The registered pipeline.
 * @returns True when they hold; false with the reason on the error stack.
 */
function fileHeader_check(document: UnknownRecord, manifest: PipelineManifest): boolean {
  if (!fields_validate(document, DOCUMENT_FIELDS, 'parameter-file')) return false;
  if (document.name !== undefined && document.name !== manifest.name) {
    return refusal_say(`Parameter file names pipeline '${String(document.name)}', not '${manifest.name}'.`);
  }
  if (document.pipeline_id !== undefined && document.pipeline_id !== manifest.pipelineID) {
    return refusal_say(`Parameter file pipeline_id ${String(document.pipeline_id)} does not match ${manifest.pipelineID}.`);
  }
  const pluginTree: unknown = document.plugin_tree;
  if (record_is(pluginTree) && !fields_validate(pluginTree, PLUGIN_TREE_FIELDS, 'plugin_tree')) return false;
  if (record_is(pluginTree) && pluginTree.root_index !== undefined) {
    const expectedRootIndex: number = manifest.nodes.findIndex(
      (node: PipelineManifestNode): boolean => node.pipingID === manifest.rootIDs[0],
    );
    if (pluginTree.root_index !== expectedRootIndex) {
      return refusal_say('Parameter-file root_index does not match the registered pipeline.');
    }
  }
  return true;
}

/**
 * Checks what a parameter-file node asserts of the node it names: its
 * title, plugin, plugin version and children.
 *
 * @param rawNode - The parameter-file node.
 * @param source - The registered node it names.
 * @param manifest - The registered pipeline.
 * @returns True when they hold; false (with the reason on the error stack, but for a malformed child list).
 */
function fileNodeAssertions_check(rawNode: UnknownRecord, source: InvocationNode, manifest: PipelineManifest): boolean {
  if (rawNode.title !== undefined && rawNode.title !== source.title) {
    return refusal_say(`Node title assertion does not match piping ${source.pipingID}.`);
  }
  if (rawNode.plugin_name !== undefined && rawNode.plugin_name !== source.pluginName) {
    return refusal_say(`Plugin assertion does not match node '${source.title}'.`);
  }
  if (rawNode.plugin_version !== undefined && rawNode.plugin_version !== source.pluginVersion) {
    return refusal_say(`Plugin version assertion does not match node '${source.title}'.`);
  }
  if (rawNode.child_indices === undefined) return true;
  if (!Array.isArray(rawNode.child_indices)) return false;
  const expectedChildren: number[] = manifest.nodes
    .map((candidate: PipelineManifestNode, index: number): [PipelineManifestNode, number] => [candidate, index])
    .filter(([candidate]: [PipelineManifestNode, number]): boolean => candidate.parentID === source.pipingID)
    .map(([, index]: [PipelineManifestNode, number]): number => index);
  const supplied: unknown[] = rawNode.child_indices;
  if (supplied.length !== expectedChildren.length || supplied.some(
    (value: unknown, index: number): boolean => value !== expectedChildren[index],
  )) {
    return refusal_say(`child_indices assertion does not match node '${source.title}'.`);
  }
  return true;
}

/**
 * Notes a parameter-file binding, refusing one the file already made.
 *
 * @param seen - The bindings the file made so far, as `<piping>.<field>`.
 * @param source - The node bound.
 * @param field - The field bound.
 * @returns True when it is the first; false with the reason on the error stack.
 */
function fileBinding_note(seen: Set<string>, source: InvocationNode, field: string): boolean {
  const bindingKey: string = `${source.pipingID}.${field}`;
  if (seen.has(bindingKey)) return refusal_say(`Duplicate parameter-file binding '${source.title}.${field}'.`);
  seen.add(bindingKey);
  return true;
}

/**
 * Applies a parameter-file node's execution controls (compute, limits, workers).
 *
 * @param rawNode - The parameter-file node.
 * @param source - The registered node it names.
 * @param prepared - The node as it will run; changed in place.
 * @param seen - The bindings the file made so far.
 * @returns True when every one applied; false with the reason on the error stack.
 */
function fileExecution_apply(rawNode: UnknownRecord, source: InvocationNode, prepared: PreparedWorkflowNode, seen: Set<string>): boolean {
  for (const field of EXECUTION_FIELDS) {
    if (rawNode[field] === undefined) continue;
    if (!executionValue_isValid(field, rawNode[field])) return refusal_say(`Invalid ${field} value on node '${source.title}'.`);
    if (!fileBinding_note(seen, source, field)) return false;
    executionField_set(prepared, field, rawNode[field]);
  }
  return true;
}

/**
 * Applies one parameter-file parameter. `plugininstances` encodes the
 * pipeline's topology: it may only restate its registered value.
 *
 * @param rawParameter - The parameter as the file gave it.
 * @param source - The registered node it names.
 * @param prepared - The node as it will run; changed in place.
 * @param seen - The bindings the file made so far.
 * @returns True when it applied; false (with the reason on the error stack, but for a malformed entry).
 */
function fileParameter_apply(rawParameter: unknown, source: InvocationNode, prepared: PreparedWorkflowNode, seen: Set<string>): boolean {
  if (!record_is(rawParameter) || typeof rawParameter.name !== 'string') return false;
  if (!fields_validate(rawParameter, PARAMETER_FIELDS, 'parameter')) return false;
  if (rawParameter.name === 'plugininstances') {
    const registered: PipelineManifestParameterDefault | undefined = source.parameterDefaults.find(
      (parameter: PipelineManifestParameterDefault): boolean => parameter.name === 'plugininstances',
    );
    if (!registered || rawParameter.default !== registered.value) {
      return refusal_say('plugininstances encodes pipeline topology and cannot be overridden.');
    }
    return true;
  }
  if (!parameter_known(source, rawParameter.name)) return refusal_say(`Unknown parameter '${rawParameter.name}' on node '${source.title}'.`);
  if (!parameter_valueValid(source, rawParameter.name, rawParameter.default)) {
    return refusal_say(`Invalid ${rawParameter.name} value on node '${source.title}'.`);
  }
  if (!fileBinding_note(seen, source, rawParameter.name)) return false;
  parameter_set(prepared, rawParameter.name, rawParameter.default);
  return true;
}

/**
 * Applies one parameter-file node: names its registered node, checks what
 * it asserts, then applies its execution controls and its parameters.
 *
 * @param rawNode - The parameter-file node.
 * @param manifest - The registered pipeline.
 * @param preparedByID - The prepared nodes; changed in place.
 * @param seen - The bindings the file made so far.
 * @returns True when it applied; false (with the reason on the error stack, but for a malformed entry).
 */
function fileNode_apply(rawNode: unknown, manifest: PipelineManifest, preparedByID: PreparedNodes, seen: Set<string>): boolean {
  if (!record_is(rawNode)) return refusal_say('Each parameter-file node must be a mapping.');
  if (!fields_validate(rawNode, NODE_FIELDS, 'pipeline node')) return false;
  const selector: string = rawNode.piping_id !== undefined
    ? `@${String(rawNode.piping_id)}`
    : String(rawNode.title ?? '');
  const source: InvocationNode | null = node_resolve(manifest.nodes, selector);
  if (!source) return refusal_say(`Unknown or ambiguous pipeline node '${selector}'.`);
  if (!fileNodeAssertions_check(rawNode, source, manifest)) return false;
  const prepared: PreparedWorkflowNode = preparedByID.get(source.pipingID) as PreparedWorkflowNode;
  if (!fileExecution_apply(rawNode, source, prepared, seen)) return false;
  const defaults: unknown = rawNode.plugin_parameter_defaults;
  if (defaults === undefined) return true;
  if (!Array.isArray(defaults)) return false;
  // Every entry, holes included: a hole is no parameter, and is refused.
  for (const rawParameter of defaults) {
    if (!fileParameter_apply(rawParameter, source, prepared, seen)) return false;
  }
  return true;
}

/**
 * Applies a parameter file: a YAML mapping naming the pipeline, whose
 * `plugin_tree.tree` binds values to its nodes, each binding made once.
 *
 * @param parameterFile - The parsed file.
 * @param manifest - The registered pipeline.
 * @param preparedByID - The prepared nodes; changed in place.
 * @returns True when it applied; false (with the reason on the error stack, but for a malformed entry).
 */
function parameterFile_apply(parameterFile: unknown, manifest: PipelineManifest, preparedByID: PreparedNodes): boolean {
  if (!record_is(parameterFile)) return refusal_say('Parameter file must contain a YAML mapping.');
  const document: UnknownRecord = parameterFile;
  if (!fileHeader_check(document, manifest)) return false;
  const pluginTree: unknown = document.plugin_tree;
  const tree: unknown = record_is(pluginTree) ? pluginTree.tree : undefined;
  if (!Array.isArray(tree)) return refusal_say('Parameter file must contain plugin_tree.tree.');
  const fileBindingsSeen: Set<string> = new Set();
  // Every node, holes included: a hole is no mapping, and is refused.
  for (const rawNode of tree) {
    if (!fileNode_apply(rawNode, manifest, preparedByID, fileBindingsSeen)) return false;
  }
  return true;
}

/**
 * Applies one command-line (or GUI) binding: an execution control, or a parameter.
 *
 * @param binding - The binding.
 * @param nodes - The manifest's nodes.
 * @param preparedByID - The prepared nodes; changed in place.
 * @returns True when it applied; false with the reason on the error stack.
 */
function cliBinding_apply(binding: PipelineInvocationBinding, nodes: InvocationNode[], preparedByID: PreparedNodes): boolean {
  const source: InvocationNode | null = node_resolve(nodes, binding.node);
  if (!source) return refusal_say(`Unknown or ambiguous pipeline node '${binding.node}'.`);
  const prepared: PreparedWorkflowNode = preparedByID.get(source.pipingID) as PreparedWorkflowNode;
  if (EXECUTION_FIELDS.has(binding.field)) {
    if (!executionValue_isValid(binding.field, binding.value)) return refusal_say(`Invalid ${binding.field} value on node '${source.title}'.`);
    executionField_set(prepared, binding.field, binding.value);
    return true;
  }
  if (binding.field === 'plugininstances') return refusal_say('plugininstances encodes pipeline topology and cannot be overridden.');
  if (!parameter_known(source, binding.field)) return refusal_say(`Unknown parameter '${binding.field}' on node '${source.title}'.`);
  if (!parameter_valueValid(source, binding.field, binding.value)) return refusal_say(`Invalid ${binding.field} value on node '${source.title}'.`);
  parameter_set(prepared, binding.field, binding.value);
  return true;
}

/**
 * Checks every node's effective compute placement against where its plugin
 * is registered, naming each that is not.
 *
 * @param nodes - The manifest's nodes.
 * @param preparedByID - The prepared nodes.
 * @returns True when every node may run where it is placed.
 */
function computeRegistration_check(nodes: ReadonlyArray<InvocationNode>, preparedByID: PreparedNodes): boolean {
  let computeInvalid: boolean = false;
  for (const source of nodes) {
    const effective: string = (preparedByID.get(source.pipingID) as PreparedWorkflowNode).compute_resource_name;
    if (source.computeResources !== undefined && !source.computeResources.includes(effective)) {
      errorStack.stack_push(
        'error',
        `Node '${source.title}' (${source.pluginName} v${source.pluginVersion}) is not registered on compute '${effective}'.`,
      );
      computeInvalid = true;
    }
  }
  return !computeInvalid;
}

/**
 * Build the complete `nodes_info` override set for one Workflow invocation.
 *
 * @param options - Registered manifest and optional global, file, and CLI overlays.
 * @returns Prepared invocation, or an error after strict validation fails.
 */
export function pipelineInvocation_prepare(
  options: PipelineInvocationPrepareOptions,
): Result<PreparedPipelineInvocation> {
  const manifest: PipelineManifest = options.manifest;
  const nodes: InvocationNode[] = manifest.nodes as InvocationNode[];
  const preparedByID: PreparedNodes = preparedNodes_seed(nodes, options.globalCompute);
  if (options.parameterFile !== undefined && !parameterFile_apply(options.parameterFile, manifest, preparedByID)) return Err();
  for (const binding of options.cliBindings ?? []) {
    if (!cliBinding_apply(binding, nodes, preparedByID)) return Err();
  }
  if (!computeRegistration_check(nodes, preparedByID)) return Err();
  return Ok({ pipelineID: manifest.pipelineID, nodeOverrides: [...preparedByID.values()] });
}
