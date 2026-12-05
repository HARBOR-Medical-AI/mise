/**
 * @file One draw's bodies and edges: captions, nebulae, stars gathered for
 * a batch, halos and spheres; then the lines between solid nodes and the
 * threads touching a star.
 *
 * Pure over the placed nodes and the fields they are drawn into; the scene
 * (`Orrery.draw`) calls the two passes in order and batches what they
 * return.
 */
import * as THREE from 'three';
import {
  PULSE_TRIP_MS,
  REPLAY_REST_MS,
  WAVE_STEP_MS,
  haloRadius_compute,
  paint_resolve,
  tubeMode_derive,
  type HandoffField,
  type LabelField,
  type Palette,
  type SphereField,
  type StarEntry,
  type StarField,
} from '../draw/index.js';
import type { SpaceNode } from './node.js';
import type { PlacedNode } from './settle.js';

/** The fields a draw paints into, and what it reads of the scene. */
export interface DrawPorts {
  spheres: SphereField;
  labels: LabelField;
  stars: StarField;
  handoff: HandoffField;
  /** The selected node, lit as drawn. */
  selected: string | null;
  /** 2D is drawn flat: discs, not lit spheres. */
  flat: boolean;
  /** Stars: every node but a solid one is a point of light, a halo a nebula. */
  starring: boolean;
  /** The feed a node belongs to, when the hand-off is on; undefined when off. */
  handoffKey: ((node: SpaceNode) => string | null) | undefined;
}

/** The bodies one draw placed: its stars, and its nodes by id. */
export interface DrawnBodies {
  starred: StarEntry[];
  byId: Map<string, PlacedNode>;
}

/**
 * Draws the bodies: captions, nebulae, stars (gathered for one batch),
 * halos and spheres.
 *
 * @returns The stars to batch, and the placed nodes by id.
 */
export function bodies_draw(placed: ReadonlyArray<PlacedNode>, palette: Palette, ports: DrawPorts): DrawnBodies {
  const byId: Map<string, PlacedNode> = new Map(placed.map((p: PlacedNode) => [p.node.id, p]));
  const childrenOf: Map<string, PlacedNode[]> = childrenByParent_index(placed);
  const starred: StarEntry[] = [];
  for (const { node, position, radius } of placed) {
    if (node.caption !== undefined) {
      nodeCaption_draw(node, position, radius, node.caption, childrenOf, palette, ports);
    }
    if (node.ghost === true && node.halo !== true) continue;
    body_draw(node, position, radius, starred, palette, ports);
  }
  return { starred, byId };
}

/**
 * Indexes placed nodes by each parent id they hang from.
 *
 * @param placed - The placed nodes.
 * @returns Children grouped by parent id.
 */
function childrenByParent_index(placed: ReadonlyArray<PlacedNode>): Map<string, PlacedNode[]> {
  const childrenOf: Map<string, PlacedNode[]> = new Map();
  for (const item of placed) {
    for (const parentId of item.node.parentIds) childrenOf.set(parentId, [...(childrenOf.get(parentId) ?? []), item]);
  }
  return childrenOf;
}

/**
 * Computes the mean position of the children hanging from a ghost anchor, or null when none.
 *
 * @param children - The anchor's children.
 * @returns Their mean position, or null.
 */
function heldCentre_compute(children: ReadonlyArray<PlacedNode>): THREE.Vector3 | null {
  if (children.length === 0) return null;
  const centre: THREE.Vector3 = new THREE.Vector3();
  for (const child of children) centre.add(child.position);
  return centre.divideScalar(children.length);
}

/**
 * Draws a placed node's caption above its sphere, halo, or held children's centre.
 *
 * @param node - The placed node with a caption.
 * @param position - Where the node stands.
 * @param radius - The node's sphere radius.
 * @param caption - The caption text.
 * @param childrenOf - Children indexed by parent id.
 * @param palette - The colours.
 * @param ports - The draw ports.
 */
function nodeCaption_draw(
  node: SpaceNode,
  position: THREE.Vector3,
  radius: number,
  caption: string,
  childrenOf: ReadonlyMap<string, PlacedNode[]>,
  palette: Palette,
  ports: DrawPorts,
): void {
  // A ghost's words stand over what it holds: the layout parks the
  // anchor itself wherever its pulls cancel, often between clouds.
  const held: THREE.Vector3 | null = node.ghost === true ? heldCentre_compute(childrenOf.get(node.id) ?? []) : null;
  const reach: number = held !== null ? 0 : node.halo === true ? haloRadius_compute(node.count ?? 1) : radius;
  ports.labels.caption_add(node.id, caption, held ?? position, reach, palette.done, node.dim === true, node.count ?? 1);
}

/**
 * Draws one non-ghost body as a nebula, star, halo, or sphere/disc.
 *
 * @param node - The placed node.
 * @param position - Where the node stands.
 * @param radius - The node's sphere radius.
 * @param starred - Star batch accumulator.
 * @param palette - The colours.
 * @param ports - The draw ports.
 */
function body_draw(
  node: SpaceNode,
  position: THREE.Vector3,
  radius: number,
  starred: StarEntry[],
  palette: Palette,
  ports: DrawPorts,
): void {
  if (ports.starring && node.solid !== true) {
    if (node.halo === true) {
      // A cluster's handle while the scene draws stars: a soft glow at its
      // anchor, facing the camera, sized as its halo would be.
      ports.stars.nebula_add(node.id, position, haloRadius_compute(node.count ?? 1), palette.edge, node.dim === true);
      return;
    }
    starred.push({
      id: node.id,
      position: position.clone(),
      radius,
      color: paint_resolve(node.look.paint, palette).clone(),
      dim: node.dim === true,
      ember: node.look.ember,
      ...(node.ring === true ? { ring: true } : {}),
    });
    return;
  }
  if (node.halo === true) {
    ports.spheres.halo_add(node.id, position, haloRadius_compute(node.count ?? 1), palette.edge, node.dim === true);
    return;
  }
  // 2D is drawn flat: discs, not lit spheres — the schematic reading
  // all the way down; status colour, selection and flare carry over.
  ports.spheres.sphere_add(node.id, position, radius, {
    color: paint_resolve(node.look.paint, palette),
    dim: node.dim === true,
    selected: node.id === ports.selected,
    flat: ports.flat,
  });
}

/** Batch state accumulated while collecting star threads. */
interface ThreadBatch {
  /** Thread endpoint coordinates (6 floats per segment). */
  threads: number[];
  /** Thread endpoint RGB colours (6 floats per segment). */
  colors: number[];
  /** Thread endpoint node ids (2 strings per segment). */
  ends: string[];
  /** Wave shader mode per segment. */
  modes: number[];
  /** Wave start offset in ms per segment. */
  starts: number[];
  /** Deepest parent stage depth seen across active threads. */
  deepest: number;
  /** Memoised stage depth reader. */
  depthOf: (id: string) => number;
}

/**
 * Memoised non-ghost stage depth reader over placed nodes.
 *
 * @param byId - Placed nodes by id.
 * @returns Depth of a node by id.
 */
function placedDepth_reader(byId: ReadonlyMap<string, PlacedNode>): (id: string, seen?: Set<string>) => number {
  const depth: Map<string, number> = new Map();
  const depth_compute = (id: string, seen: Set<string> = new Set()): number => {
    const known: number | undefined = depth.get(id);
    if (known !== undefined) return known;
    if (seen.has(id)) return 0;
    seen.add(id);
    const node: SpaceNode | undefined = byId.get(id)?.node;
    const parents: string[] = node === undefined ? [] : [...node.parentIds, ...node.joinParentIds].filter((p: string): boolean => byId.get(p)?.node.ghost !== true && byId.has(p));
    const d: number = parents.length === 0 ? 0 : 1 + Math.max(...parents.map((p: string): number => depth_compute(p, seen)));
    depth.set(id, d);
    return d;
  };
  return depth_compute;
}

/**
 * Adds one thread segment and its wave attributes to the batch.
 *
 * @param batch - The thread batch.
 * @param from - Start position.
 * @param to - End position.
 * @param color - Thread hue.
 * @param dim - Whether the thread is dimmed scenery.
 * @param owner - Child node owning the edge.
 * @param fromId - Parent node id.
 * @param ports - The draw ports.
 */
function thread_append(
  batch: ThreadBatch,
  from: THREE.Vector3,
  to: THREE.Vector3,
  color: THREE.Color,
  dim: boolean,
  owner: SpaceNode,
  fromId: string,
  ports: DrawPorts,
): void {
  const k: number = dim ? 0.35 : 1;
  const segment: number = batch.threads.length / 6;
  batch.threads.push(from.x, from.y, from.z, to.x, to.y, to.z);
  batch.ends.push(fromId, owner.id);
  batch.colors.push(color.r * k, color.g * k, color.b * k, color.r * k, color.g * k, color.b * k);
  const mode: number = dim ? 0 : tubeMode_derive(owner.look.state);
  const d: number = mode === 0 ? 0 : batch.depthOf(fromId);
  batch.deepest = Math.max(batch.deepest, d);
  batch.modes.push(mode);
  batch.starts.push(d * WAVE_STEP_MS);
  const key: string | null = dim || ports.handoffKey === undefined ? null : ports.handoffKey(owner);
  if (key !== null) ports.handoff.thread_note(key, segment);
}

/**
 * Draws a single parent or join edge as either a solid dimmed sphere line or a star thread.
 *
 * @param item - The child placed node.
 * @param node - The child node captured from `item`.
 * @param position - The child position captured from `item`.
 * @param parent - The parent placed node.
 * @param parentId - The parent node's id.
 * @param palette - The colours.
 * @param join - Whether the edge is a join.
 * @param batch - The thread batch.
 * @param ports - The draw ports.
 */
function edge_route(
  item: PlacedNode,
  node: SpaceNode,
  position: THREE.Vector3,
  parent: PlacedNode,
  parentId: string,
  palette: Palette,
  join: boolean,
  batch: ThreadBatch,
  ports: DrawPorts,
): void {
  if (join && node.joinFaint === true) {
    thread_append(batch, parent.position, position, palette.join, true, node, parentId, ports);
    return;
  }
  const dim: boolean = node.dim === true || parent.node.dim === true;
  const bothSolid: boolean = (!ports.starring || item.node.solid === true) && (!ports.starring || parent.node.solid === true);
  if (bothSolid) {
    if (!ports.starring && dim) ports.spheres.edge_add(parentId, node.id, parent.position, position, join ? palette.join : palette.edge, join, dim);
    return;
  }
  thread_append(batch, parent.position, position, join ? palette.join : palette.edge, dim, node, parentId, ports);
}

/**
 * Draws the edges: an edge between two solid nodes is a line as ever; an
 * edge touching a star is a thread, all of them one batch.
 *
 * @param placed - The placed nodes.
 * @param byId - The placed nodes by id.
 * @param palette - The colours.
 * @param ports - The draw ports.
 */
export function edges_draw(placed: ReadonlyArray<PlacedNode>, byId: ReadonlyMap<string, PlacedNode>, palette: Palette, ports: DrawPorts): void {
  // Every thread carries the wave a tube would: streaming into a live
  // stage, replaying a finished run stage by stage. Faint scenery rests.
  const batch: ThreadBatch = {
    threads: [],
    colors: [],
    ends: [],
    modes: [],
    starts: [],
    deepest: 0,
    depthOf: placedDepth_reader(byId),
  };
  for (const item of placed) {
    const { node, position } = item;
    if (node.ghost === true) continue;
    for (const parentId of node.parentIds) {
      const parent: PlacedNode | undefined = byId.get(parentId);
      if (parent !== undefined && parent.node.ghost !== true) {
        edge_route(item, node, position, parent, parentId, palette, false, batch, ports);
      }
    }
    for (const joinId of node.joinParentIds) {
      const parent: PlacedNode | undefined = byId.get(joinId);
      if (parent !== undefined) {
        edge_route(item, node, position, parent, joinId, palette, true, batch, ports);
      }
    }
  }
  ports.stars.threads_draw(batch.threads, batch.colors, batch.ends, {
    modes: batch.modes,
    starts: batch.starts,
    cycle: (batch.deepest + 1) * WAVE_STEP_MS + PULSE_TRIP_MS / 2 + REPLAY_REST_MS,
  });
}
