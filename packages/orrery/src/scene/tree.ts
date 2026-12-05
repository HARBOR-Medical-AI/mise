/**
 * @file How a drawn graph stands: a readout the scene publishes on its
 * canvas beside the fit count, so a smoke can say a feed opened as its
 * tree, root on top, through either door.
 *
 * @module
 */
/**
 * Whether a graph stands as a tree with its roots on top: every node with
 * no parent among the given ones sits at or above every node that has one.
 * Fewer than two nodes, or no child among them, is not a tree to judge.
 *
 * @param nodes - The lit nodes, each with its parents and its height.
 * @returns True when the roots are on top.
 */
export function rootsTop_check(nodes: ReadonlyArray<{ id: string; parentIds: ReadonlyArray<string>; y: number }>): boolean {
  const ids: Set<string> = new Set(nodes.map((node) => node.id));
  const isRoot = (node: { parentIds: ReadonlyArray<string> }): boolean => !node.parentIds.some((parent: string): boolean => ids.has(parent));
  const roots = nodes.filter(isRoot);
  const children = nodes.filter((node) => !isRoot(node));
  if (roots.length === 0 || children.length === 0) return false;
  const lowestRoot: number = Math.min(...roots.map((node) => node.y));
  const highestChild: number = Math.max(...children.map((node) => node.y));
  return lowestRoot >= highestChild - 1e-6;
}

/** A graph node as edge-span measurement reads it. */
interface SpanNode {
  /** The node's id. */
  id: string;
  /** The node's parent ids. */
  parentIds: ReadonlyArray<string>;
  /** Whether the node is a ghost anchor. */
  ghost?: boolean;
  /** Whether the node is a cluster halo. */
  halo?: boolean;
}

/** A 3D point for edge-span measurement. */
interface SpanPoint {
  /** X coordinate. */
  x: number;
  /** Y coordinate. */
  y: number;
  /** Z coordinate. */
  z: number;
}

/** The longest edge found so far. */
interface LongestEdge {
  /** Euclidean length of the edge. */
  length: number;
  /** Parent node id. */
  from: string;
  /** Child node id. */
  to: string;
}

/**
 * How long the graph's edges run where the nodes stand: the median, and
 * the longest with the two nodes it joins. A surface asked for its state
 * says it, so an edge flung far from its molecule (a tendril across the
 * space) can be named rather than guessed at. Anchors and halos are left
 * out: a feed's tie to its shape is not one of its edges.
 *
 * @param nodes - The graph's nodes.
 * @param at - Where each stands.
 * @returns The median and the longest edge, or nothing for a graph without edges.
 */
export function edgeSpan_measure(
  nodes: ReadonlyArray<SpanNode>,
  at: ReadonlyMap<string, SpanPoint>,
): { edgeMedian?: string; edgeLongest?: string } {
  const skip: Set<string> = new Set(nodes.filter((node) => node.ghost === true || node.halo === true).map((node) => node.id));
  const lengths: number[] = [];
  let longest: LongestEdge | null = null;
  for (const node of nodes) {
    if (skip.has(node.id)) continue;
    const a = at.get(node.id);
    if (a !== undefined) {
      longest = nodeEdges_measure(node, a, skip, at, lengths, longest);
    }
  }
  if (lengths.length === 0 || longest === null) return {};
  lengths.sort((x: number, y: number): number => x - y);
  return {
    edgeMedian: (lengths[Math.floor(lengths.length / 2)] ?? 0).toFixed(1),
    edgeLongest: `${longest.length.toFixed(1)}(${longest.from}->${longest.to})`,
  };
}

/**
 * Measures the edges from one placed node to its non-skipped parents, updating the length list and longest edge.
 *
 * @param node - The child node.
 * @param a - The child node's position.
 * @param skip - Node ids to ignore (ghosts and halos).
 * @param at - Positions by node id.
 * @param lengths - Accumulated edge lengths.
 * @param longest - Longest edge seen so far.
 * @returns The updated longest edge.
 */
function nodeEdges_measure(
  node: SpanNode,
  a: SpanPoint,
  skip: ReadonlySet<string>,
  at: ReadonlyMap<string, SpanPoint>,
  lengths: number[],
  longest: LongestEdge | null,
): LongestEdge | null {
  let best = longest;
  for (const parent of node.parentIds) {
    if (skip.has(parent)) continue;
    const b = at.get(parent);
    if (b === undefined) continue;
    const length: number = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
    lengths.push(length);
    if (best === null || length > best.length) best = { length, from: parent, to: node.id };
  }
  return best;
}
