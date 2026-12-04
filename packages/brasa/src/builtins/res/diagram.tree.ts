/**
 * @file Shared shallow-tree and diagram node model for feed and pipeline DAGs.
 *
 * Feed and pipeline adapters supply the labels and topology; this module owns
 * connector walking, join annotation, argument formatting, and node limits.
 * The same node model also feeds the SignalFlow emitter.
 *
 * @module
 */
import { word_write } from '@fnndsc/menu';
import chalk from 'chalk';

/** One command argument displayed by a shallow pipeline diagram. */
export interface DiagramArgument {
  name: string;
  value: unknown;
}

/** One nested node consumed by every diagram renderer. */
export interface DiagramNode {
  memberIDs: number[];
  pluginName: string;
  functionName: string;
  signalName: string;
  label: string;
  multiplicity: number;
  hasJoin: boolean;
  joinParentIDs: number[];
  arguments: DiagramArgument[];
  children: DiagramNode[];
}

/** Minimal flat-node topology consumed by the shared nesting pass. */
export interface DiagramTopologyNode {
  id: number;
  parentID: number | null;
}

/** Result of a bounded shallow-tree walk. */
export interface DiagramTreeWalk {
  rendered: string;
  shown: number;
  truncated: boolean;
}

/**
 * Converts a flat parent-linked graph into nested renderer nodes.
 *
 * @param nodes - Flat domain nodes carrying IDs and anchor-parent IDs.
 * @param rootIDs - IDs that begin the rendered forest, in display order.
 * @param node_project - Domain adapter that supplies labels and renderer data.
 * @returns Nested shared diagram nodes in the requested root/child order.
 */
export function diagramTopology_nest<T extends DiagramTopologyNode>(
  nodes: T[],
  rootIDs: number[],
  node_project: (node: T, children: DiagramNode[]) => DiagramNode,
): DiagramNode[] {
  const byID: Map<number, T> = new Map<number, T>(
    nodes.map((node: T): [number, T] => [node.id, node]),
  );
  const childrenByID: Map<number, number[]> = new Map<number, number[]>();
  for (const node of nodes) {
    if (node.parentID === null) continue;
    const children: number[] = childrenByID.get(node.parentID) ?? [];
    children.push(node.id);
    childrenByID.set(node.parentID, children);
  }

  const node_nest = (id: number): DiagramNode | null => {
    const node: T | undefined = byID.get(id);
    if (!node) return null;
    const children: DiagramNode[] = (childrenByID.get(id) ?? [])
      .map((childID: number): DiagramNode | null => node_nest(childID))
      .filter((child: DiagramNode | null): child is DiagramNode => child !== null);
    return node_project(node, children);
  };

  return rootIDs
    .map((rootID: number): DiagramNode | null => node_nest(rootID))
    .filter((root: DiagramNode | null): root is DiagramNode => root !== null);
}

/**
 * Formats a pipeline default as a shell-safe display token.
 *
 * @param value - Stored CUBE default value.
 * @returns A deterministic shell-like token.
 */
function argumentValue_render(value: unknown): string {
  const raw: string = typeof value === 'object' && value !== null
    ? JSON.stringify(value)
    : String(value);
  return word_write(raw);
}

/** Renders concrete non-null arguments in their stored order. */
function arguments_render(argumentsList: DiagramArgument[]): string {
  return argumentsList
    .filter((argument: DiagramArgument): boolean => argument.value !== null)
    .map((argument: DiagramArgument): string => `--${argument.name} ${argumentValue_render(argument.value)}`)
    .join(' ');
}

/**
 * Selects the box-drawing connector prefix for a diagram tree node.
 *
 * @param isRoot - Whether the node is a single tree root.
 * @param grouped - Whether the node represents a collapsed sibling group (`×N`).
 * @param isLast - Whether the node is the last child of its parent.
 * @returns The connector string.
 */
function nodeConnector_format(isRoot: boolean, grouped: boolean, isLast: boolean): string {
  if (isRoot) return '';
  if (grouped) return isLast ? '╘═ ' : '╞═ ';
  return isLast ? '└─ ' : '├─ ';
}

/**
 * Formats one diagram node line with its connector, optional arguments, and join annotation.
 *
 * @param node - The diagram node.
 * @param prefix - Gutter prefix from ancestor levels.
 * @param isLast - Whether the node is the last child of its parent.
 * @param isRoot - Whether the node is a single tree root.
 * @param withArguments - Whether stored pipeline defaults are appended inline.
 * @returns The rendered line.
 */
function nodeLine_render(
  node: DiagramNode,
  prefix: string,
  isLast: boolean,
  isRoot: boolean,
  withArguments: boolean,
): string {
  const connector: string = nodeConnector_format(isRoot, node.multiplicity > 1, isLast);
  const argumentText: string = withArguments ? arguments_render(node.arguments) : '';
  const joinText: string = node.joinParentIDs.length > 0
    ? chalk.magenta(`  ⋈ joins ${node.joinParentIDs.join(',')}`)
    : node.hasJoin ? chalk.magenta('  ⋈') : '';
  return `${prefix}${connector}${node.label}${argumentText ? ` ${argumentText}` : ''}${joinText}`;
}

/**
 * Walks nested diagram nodes using the shared shallow box-drawing layout.
 *
 * @param roots - Diagram roots.
 * @param maxNodes - Node cap; zero means unlimited.
 * @param withArguments - Whether stored pipeline defaults are appended inline.
 * @returns Rendered tree body plus count and truncation metadata.
 */
export function diagramTree_walk(
  roots: DiagramNode[],
  maxNodes: number,
  withArguments: boolean = false,
): DiagramTreeWalk {
  const lines: string[] = [];
  const cap: number = maxNodes > 0 ? maxNodes : Number.MAX_SAFE_INTEGER;
  let shown: number = 0;
  let truncated: boolean = false;

  const emit = (node: DiagramNode, prefix: string, isLast: boolean, isRoot: boolean): void => {
    if (shown >= cap) {
      truncated = true;
      return;
    }
    lines.push(nodeLine_render(node, prefix, isLast, isRoot, withArguments));
    shown++;
    const childPrefix: string = isRoot ? '' : prefix + (isLast ? '   ' : '│  ');
    node.children.forEach((child: DiagramNode, index: number): void => {
      emit(child, childPrefix, index === node.children.length - 1, false);
    });
  };

  roots.forEach((root: DiagramNode, index: number): void => {
    emit(root, '', index === roots.length - 1, roots.length === 1);
  });
  return { rendered: lines.join('\n'), shown, truncated };
}
