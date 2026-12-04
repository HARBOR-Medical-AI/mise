/**
 * @file A space of many molecules laid out as a hierarchy.
 *
 * The universe is thousands of feeds, and no feed links to another: each
 * molecule hangs from its shape's anchor. Settling every sphere against
 * every other (26,402 of them for one identity, 150 ticks) took two and a
 * half minutes. It does not have to: a molecule's shape is its own
 * business, and the space only needs to place molecules.
 *
 *   1. Each group (a feed) is laid out alone, around its own centre: a few
 *      to a few dozen spheres, nearly free.
 *   2. Each group becomes one body, as wide as its molecule, and the bodies
 *      and the ungrouped nodes (the anchors) are laid out together: a
 *      tenth of the nodes and none of the inner pushing.
 *   3. Every sphere stands at its body's place plus its offset in the group.
 *
 * Pure: no DOM, no three.js, so it runs in a worker and under jest alike.
 *
 * @module
 */
import { forceSimulation, forceLink, forceManyBody, forceCenter, forceCollide, forceX, forceY, forceZ } from 'd3-force-3d';
import { randomFor_key } from './seeded.js';
import type { PhysicsTerms } from './types.js';

/**
 * How molecules sit around their anchor: packed as bodies (CLUMPS), or
 * each turned so its root faces the anchor and its chain points outward —
 * the hub and its spokes, the starburst a flat settle used to make.
 */
export type HierarchyArrangement = 'clumps' | 'spokes' | 'galaxy';

/** The physics a hierarchy honours: the layout layer's own terms. */
export type HierarchyPhysics = PhysicsTerms;

/**
 * One node to place.
 *
 * @property id - Its id.
 * @property parents - Its parents' ids (joins included).
 * @property radius - Its sphere's radius.
 * @property group - The molecule it belongs to, or null for a node that
 *   stands alone at the top (an anchor).
 * @property seed - Where it stood last, if anywhere.
 * @property frozen - Holds still at its seed.
 */
export interface HierarchyNode {
  id: string;
  parents: string[];
  radius: number;
  group: string | null;
  seed?: [number, number, number];
  frozen?: boolean;
}

/** Where every node stands. */
export type HierarchyPositions = Record<string, [number, number, number]>;

/** The smallest room a body takes, so a lone sphere is not a point. */
const BODY_MIN_RADIUS: number = 0.55;
/** A molecule hugs itself: its charge reaches no further than this. */
const GROUP_REACH: number = 12;
/** Ticks for one molecule on its own. */
const GROUP_TICKS: number = 60;
/** Ticks for the bodies when they start near their anchors (unseeded), or where they stood. */
const TOP_TICKS: number = 60;

/**
 * A molecule's shape as a key: each member's parent position within the
 * group and its radius. Feeds of one pipeline share it, and a shape laid
 * out once serves them all.
 */
function moleculeSignature_derive(members: ReadonlyArray<HierarchyNode>): string {
  const index: Map<string, number> = new Map(members.map((member: HierarchyNode, i: number): [string, number] => [member.id, i]));
  return members.map((member: HierarchyNode): string => {
    const parents: string = member.parents.map((parent: string): number => index.get(parent) ?? -1).join('.');
    return `${parents}:${member.radius.toFixed(2)}`;
  }).join('|');
}

/** Turns an offset by a rotation (yaw, then pitch). */
function offset_turn(offset: [number, number, number], yaw: number, pitch: number): [number, number, number] {
  const [x, y, z] = offset;
  const x1: number = x * Math.cos(yaw) + z * Math.sin(yaw);
  const z1: number = -x * Math.sin(yaw) + z * Math.cos(yaw);
  const y2: number = y * Math.cos(pitch) - z1 * Math.sin(pitch);
  const z2: number = y * Math.sin(pitch) + z1 * Math.cos(pitch);
  return [x1, y2, z2];
}

/**
 * Turns a vector by the rotation that carries one direction onto another
 * (Rodrigues' formula); a degenerate direction leaves it as it was.
 */
function vector_turnOnto(v: [number, number, number], from: [number, number, number], to: [number, number, number]): [number, number, number] {
  const norm = (a: [number, number, number]): number => Math.hypot(a[0], a[1], a[2]);
  const fn: number = norm(from);
  const tn: number = norm(to);
  if (fn < 1e-9 || tn < 1e-9) return v;
  const a: [number, number, number] = [from[0] / fn, from[1] / fn, from[2] / fn];
  const b: [number, number, number] = [to[0] / tn, to[1] / tn, to[2] / tn];
  const k: [number, number, number] = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const sin: number = norm(k);
  const cos: number = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  if (sin < 1e-9) return cos > 0 ? v : [-v[0], -v[1], -v[2]];
  const u: [number, number, number] = [k[0] / sin, k[1] / sin, k[2] / sin];
  const dot: number = u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const cross: [number, number, number] = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  return [
    v[0] * cos + cross[0] * sin + u[0] * dot * (1 - cos),
    v[1] * cos + cross[1] * sin + u[1] * dot * (1 - cos),
    v[2] * cos + cross[2] * sin + u[2] * dot * (1 - cos),
  ];
}

/**
 * How far a hub's spokes reach: enough shell for every feed hanging from
 * it, so the spokes grow with the crowd as they did when feeds pushed each
 * other outward.
 */
function spokeShell_compute(hubRadius: number, spokes: ReadonlyArray<{ id: string }>, bodyRadius: ReadonlyMap<string, number>): number {
  if (spokes.length === 0) return hubRadius;
  let mean: number = 0;
  for (const spoke of spokes) mean += bodyRadius.get(spoke.id.slice('group:'.length)) ?? BODY_MIN_RADIUS;
  mean /= spokes.length;
  return Math.max(hubRadius + 2, Math.sqrt(spokes.length) * mean * 1.6);
}

/** The k-th of n points spread evenly on a sphere of a radius. */
function shell_point(k: number, n: number, radius: number): [number, number, number] {
  const y: number = n <= 1 ? 0 : 1 - (2 * (k + 0.5)) / n;
  const ring: number = Math.sqrt(Math.max(0, 1 - y * y));
  const theta: number = k * Math.PI * (3 - Math.sqrt(5));
  return [Math.cos(theta) * ring * radius, y * radius, Math.sin(theta) * ring * radius];
}

type SimNode = { id: string; x?: number; y?: number; z?: number; fx?: number; fy?: number; fz?: number; r: number };

/** A link between two bodies (or two spheres of one molecule), by id. */
type BodyLink = {
  /** The parent's id. */
  source: string;
  /** The child's id. */
  target: string;
};

/**
 * What the first step learns of every molecule: each sphere's offset from
 * its molecule's centre, and each molecule as a body (its room, where it
 * stood, and whether it is held there).
 */
interface MoleculeShapes {
  /** Each grouped sphere's offset from its molecule's centre. */
  offsets: Map<string, [number, number, number]>;
  /** Each molecule's room, by group key. */
  bodyRadius: Map<string, number>;
  /** Where each molecule stood last (the mean of its seeds), by group key. */
  bodySeed: Map<string, [number, number, number]>;
  /** The molecules whose every sphere is held at its seed. */
  bodyFrozen: Set<string>;
}

/** The bodies the second step settles: the molecules and the anchors. */
interface BodySpace {
  /** Every body, the molecules (`group:<key>`) first, then the anchors. */
  bodies: SimNode[];
  /** Each body's room, by body id. */
  radii: Map<string, number>;
  /** Whether any body is held still. */
  anyFrozen: boolean;
}

/** Which anchor each molecule hangs from, and the molecules round each anchor. */
interface BodyFamily {
  /** The anchor a molecule's body hangs from, by body id. */
  anchorOf: Map<string, string>;
  /** The bodies hanging from each anchor, by anchor id. */
  children: Map<string, SimNode[]>;
}

/**
 * The body a node stands in: its molecule's, or its own for an anchor.
 *
 * @param byId - Every node by id.
 * @param id - The node.
 * @returns The body's id.
 */
function bodyID_derive(byId: ReadonlyMap<string, HierarchyNode>, id: string): string {
  const node: HierarchyNode | undefined = byId.get(id);
  return node !== undefined && node.group !== null ? `group:${node.group}` : id;
}

/**
 * A molecule's root: its first member with a parent outside it, else its first member.
 *
 * @param members - The molecule's spheres.
 * @returns The root, or undefined for an empty molecule.
 */
function moleculeRoot_find(members: ReadonlyArray<HierarchyNode>): HierarchyNode | undefined {
  const inGroup: Set<string> = new Set(members.map((member: HierarchyNode): string => member.id));
  return members.find((member: HierarchyNode): boolean => member.parents.some((parent: string): boolean => !inGroup.has(parent))) ?? members[0];
}

/**
 * Settles one molecule on its own, around the origin, from where its spheres stood.
 *
 * @param members - The molecule's spheres.
 * @param mean - The mean of its seeded spheres (the origin when none was seeded).
 * @param physics - The terms.
 * @returns Each sphere's offset from the molecule's centre.
 */
function molecule_settle(members: ReadonlyArray<HierarchyNode>, mean: [number, number, number], physics: HierarchyPhysics): Map<string, [number, number, number]> {
  const local: Map<string, [number, number, number]> = new Map();
  const sim: SimNode[] = members.map((member: HierarchyNode): SimNode => {
    const at: SimNode = { id: member.id, r: member.radius };
    if (member.seed !== undefined) {
      at.x = member.seed[0] - mean[0]; at.y = member.seed[1] - mean[1]; at.z = member.seed[2] - mean[2];
      if (member.frozen === true) { at.fx = at.x; at.fy = at.y; at.fz = at.z; }
    }
    return at;
  });
  const inGroup: Set<string> = new Set(members.map((member: HierarchyNode): string => member.id));
  const links: BodyLink[] = [];
  for (const member of members) {
    for (const parent of member.parents) if (inGroup.has(parent)) links.push({ source: parent, target: member.id });
  }
  const radiusOf: Map<string, number> = new Map(members.map((member: HierarchyNode): [string, number] => [member.id, member.radius]));
  const simulation = forceSimulation(sim, 3)
    .force('link', forceLink(links).id((d: { id: string }) => d.id).distance(
      physics.link
        ? (link: { source: { id: string }; target: { id: string } }): number => (radiusOf.get(link.source.id) ?? BODY_MIN_RADIUS) + (radiusOf.get(link.target.id) ?? BODY_MIN_RADIUS) + 1.4
        : 2.2,
    ))
    .force('charge', forceManyBody().strength((d: { id: string }): number => (physics.charge ? -6 * ((d as SimNode).r / BODY_MIN_RADIUS) ** 2 : -6)).distanceMax(GROUP_REACH))
    .force('center', forceCenter(0, 0, 0))
    .stop();
  if (physics.collide) simulation.force('collide', forceCollide().radius((d: { id: string }): number => (d as SimNode).r * 1.2));
  for (let tick: number = 0; tick < GROUP_TICKS; tick++) simulation.tick();
  const centre: [number, number, number] = [0, 0, 0];
  for (const at of sim) { centre[0] += at.x ?? 0; centre[1] += at.y ?? 0; centre[2] += at.z ?? 0; }
  centre[0] /= sim.length; centre[1] /= sim.length; centre[2] /= sim.length;
  for (const at of sim) local.set(at.id, [(at.x ?? 0) - centre[0], (at.y ?? 0) - centre[1], (at.z ?? 0) - centre[2]]);
  return local;
}

/**
 * Places one molecule's spheres around its own centre: where they stood
 * when every one did, a known shape turned at random, or a fresh settle
 * (whose shape is then known). Notes the molecule's seed and hold.
 *
 * @param key - The molecule's group key.
 * @param members - Its spheres.
 * @param physics - The terms.
 * @param randomFor - Where a reused shape's turn comes from, by key.
 * @param known - The shapes already worked out, by signature; a fresh settle adds to it.
 * @param shapes - Where the molecule's seed and hold are noted.
 * @returns Each sphere's offset from the molecule's centre.
 */
function moleculeLocal_place(
  key: string,
  members: ReadonlyArray<HierarchyNode>,
  physics: HierarchyPhysics,
  randomFor: (key: string) => () => number,
  known: Map<string, Array<[number, number, number]>>,
  shapes: MoleculeShapes,
): Map<string, [number, number, number]> {
  const seeded: HierarchyNode[] = members.filter((member: HierarchyNode): boolean => member.seed !== undefined);
  const mean: [number, number, number] = [0, 0, 0];
  for (const member of seeded) {
    mean[0] += member.seed![0]; mean[1] += member.seed![1]; mean[2] += member.seed![2];
  }
  if (seeded.length > 0) {
    mean[0] /= seeded.length; mean[1] /= seeded.length; mean[2] /= seeded.length;
    shapes.bodySeed.set(key, mean);
  }
  if (members.every((member: HierarchyNode): boolean => member.frozen === true && member.seed !== undefined)) shapes.bodyFrozen.add(key);
  const signature: string | null = seeded.length === 0 ? moleculeSignature_derive(members) : null;
  const shape: Array<[number, number, number]> | undefined = signature === null ? undefined : known.get(signature);
  if (seeded.length === members.length) {
    // Every sphere stood somewhere: the molecule keeps its shape.
    return new Map(members.map((member: HierarchyNode): [string, [number, number, number]] => [member.id, [member.seed![0] - mean[0], member.seed![1] - mean[1], member.seed![2] - mean[2]]]));
  }
  if (shape !== undefined) {
    const random: () => number = randomFor(key);
    const yaw: number = random() * Math.PI * 2;
    const pitch: number = (random() - 0.5) * Math.PI;
    return new Map(members.map((member: HierarchyNode, i: number): [string, [number, number, number]] => [member.id, offset_turn(shape[i] ?? [0, 0, 0], yaw, pitch)]));
  }
  const local: Map<string, [number, number, number]> = molecule_settle(members, mean, physics);
  if (signature !== null) known.set(signature, members.map((member: HierarchyNode): [number, number, number] => local.get(member.id) ?? [0, 0, 0]));
  return local;
}

/**
 * Lays out each molecule on its own, around its own centre. Molecules of
 * one shape are laid out once; each copy is turned at random so a galaxy of
 * one pipeline does not show a thousand identical orientations.
 *
 * @param groups - The molecules, by group key.
 * @param physics - The terms.
 * @param randomFor - Where a reused shape's turn comes from, by key.
 * @param onProgress - Told how far it has come (this step is the first 0.3).
 * @returns Every sphere's offset and every molecule as a body.
 */
function molecules_layout(
  groups: ReadonlyMap<string, HierarchyNode[]>,
  physics: HierarchyPhysics,
  randomFor: (key: string) => () => number,
  onProgress: (fraction: number) => void,
): MoleculeShapes {
  const shapes: MoleculeShapes = { offsets: new Map(), bodyRadius: new Map(), bodySeed: new Map(), bodyFrozen: new Set() };
  const known: Map<string, Array<[number, number, number]>> = new Map();
  let done: number = 0;
  const groupCount: number = Math.max(1, groups.size);
  for (const [key, members] of groups) {
    const local: Map<string, [number, number, number]> = moleculeLocal_place(key, members, physics, randomFor, known, shapes);
    let radius: number = BODY_MIN_RADIUS;
    for (const member of members) {
      const offset: [number, number, number] = local.get(member.id) ?? [0, 0, 0];
      shapes.offsets.set(member.id, offset);
      radius = Math.max(radius, Math.hypot(offset[0], offset[1], offset[2]) + member.radius);
    }
    shapes.bodyRadius.set(key, radius);
    done += 1;
    if (done % 50 === 0) onProgress(0.3 * (done / groupCount));
  }
  onProgress(0.3);
  return shapes;
}

/**
 * Makes the bodies the second step settles: one per molecule, as wide as
 * it, then one per anchor, each where it stood and held there when asked.
 *
 * @param groups - The molecules, by group key.
 * @param top - The anchors.
 * @param shapes - What the first step learnt of the molecules.
 * @returns The bodies, their rooms, and whether any is held.
 */
function bodies_gather(groups: ReadonlyMap<string, HierarchyNode[]>, top: ReadonlyArray<HierarchyNode>, shapes: MoleculeShapes): BodySpace {
  const space: BodySpace = { bodies: [], radii: new Map(), anyFrozen: false };
  for (const [key] of groups) {
    const id: string = `group:${key}`;
    const radius: number = shapes.bodyRadius.get(key) ?? BODY_MIN_RADIUS;
    const body: SimNode = { id, r: radius };
    const seed: [number, number, number] | undefined = shapes.bodySeed.get(key);
    if (seed !== undefined) {
      body.x = seed[0]; body.y = seed[1]; body.z = seed[2];
      if (shapes.bodyFrozen.has(key)) { body.fx = seed[0]; body.fy = seed[1]; body.fz = seed[2]; space.anyFrozen = true; }
    }
    space.radii.set(id, radius);
    space.bodies.push(body);
  }
  for (const node of top) {
    const body: SimNode = { id: node.id, r: node.radius };
    if (node.seed !== undefined) {
      body.x = node.seed[0]; body.y = node.seed[1]; body.z = node.seed[2];
      if (node.frozen === true) { body.fx = node.seed[0]; body.fy = node.seed[1]; body.fz = node.seed[2]; space.anyFrozen = true; }
    }
    space.radii.set(node.id, node.radius);
    space.bodies.push(body);
  }
  return space;
}

/**
 * The links between bodies: every parent edge that crosses from one body to another, once.
 *
 * @param nodes - Every node.
 * @param byId - Every node by id.
 * @returns The body links, in the order the edges were met.
 */
function bodyLinks_derive(nodes: ReadonlyArray<HierarchyNode>, byId: ReadonlyMap<string, HierarchyNode>): BodyLink[] {
  const linkSeen: Set<string> = new Set();
  const links: BodyLink[] = [];
  for (const node of nodes) {
    for (const parent of node.parents) {
      if (!byId.has(parent)) continue;
      const a: string = bodyID_derive(byId, parent);
      const b: string = bodyID_derive(byId, node.id);
      if (a === b) continue;
      const key: string = `${a}\u0000${b}`;
      if (linkSeen.has(key)) continue;
      linkSeen.add(key);
      links.push({ source: a, target: b });
    }
  }
  return links;
}

/**
 * Maps each molecule body (`group:<key>`) to the first anchor body it links with, and groups bodies by anchor.
 *
 * @param bodies - Every body.
 * @param links - The body links.
 * @returns Which anchor each molecule hangs from, and each anchor's molecules.
 */
function bodyFamily_derive(bodies: ReadonlyArray<SimNode>, links: ReadonlyArray<BodyLink>): BodyFamily {
  const anchorOf: Map<string, string> = new Map();
  for (const link of links) {
    const sourceGroup: boolean = link.source.startsWith('group:');
    if (sourceGroup !== link.target.startsWith('group:')) {
      const group: string = sourceGroup ? link.source : link.target;
      const anchor: string = sourceGroup ? link.target : link.source;
      if (!anchorOf.has(group)) anchorOf.set(group, anchor);
    }
  }
  const children: Map<string, SimNode[]> = new Map();
  for (const body of bodies) {
    const anchor: string | undefined = anchorOf.get(body.id);
    if (anchor !== undefined) children.set(anchor, [...(children.get(anchor) ?? []), body]);
  }
  return { anchorOf, children };
}

/**
 * Starts the bodies near the answer: the anchors spread on a wide shell,
 * each unplaced body on a shell around the anchor it hangs from. A settle
 * that starts there needs a fraction of the ticks one from a heap does.
 *
 * @param bodies - Every body; unplaced ones are given a place.
 * @param links - The body links.
 * @returns Which anchor each molecule hangs from, and each anchor's molecules.
 */
function bodies_preplace(bodies: SimNode[], links: ReadonlyArray<BodyLink>): BodyFamily {
  const family: BodyFamily = bodyFamily_derive(bodies, links);
  const area: number = bodies.reduce((sum: number, body: SimNode): number => sum + body.r * body.r, 0);
  const anchors: SimNode[] = bodies.filter((body: SimNode): boolean => !body.id.startsWith('group:'));
  anchors.forEach((anchor: SimNode, k: number): void => {
    if (anchor.x !== undefined) return;
    const [x, y, z] = shell_point(k, anchors.length, Math.sqrt(area) * 1.2 + 10);
    anchor.x = x; anchor.y = y; anchor.z = z;
  });
  for (const [anchorId, around] of family.children) {
    const anchor: SimNode | undefined = bodies.find((body: SimNode): boolean => body.id === anchorId);
    const room: number = Math.sqrt(around.reduce((sum: number, body: SimNode): number => sum + body.r * body.r, 0)) * 1.4 + 2;
    around.forEach((body: SimNode, k: number): void => {
      if (body.x !== undefined) return;
      const [x, y, z] = shell_point(k, around.length, room);
      body.x = (anchor?.x ?? 0) + x; body.y = (anchor?.y ?? 0) + y; body.z = (anchor?.z ?? 0) + z;
    });
  }
  return family;
}

/**
 * The offset of a molecule's root from its centre.
 *
 * @param groups - The molecules, by group key.
 * @param offsets - Every grouped sphere's offset.
 * @param key - The molecule's group key.
 * @returns The root's offset; the origin for a molecule with none.
 */
function rootOffset_read(groups: ReadonlyMap<string, HierarchyNode[]>, offsets: ReadonlyMap<string, [number, number, number]>, key: string): [number, number, number] {
  const root: HierarchyNode | undefined = moleculeRoot_find(groups.get(key) ?? []);
  return root === undefined ? [0, 0, 0] : (offsets.get(root.id) ?? [0, 0, 0]);
}

/**
 * The hubs spokes settle: each anchor as wide as its longest spoke, each
 * free molecule as itself; molecules hanging from an anchor are left out
 * (and named in `anchored`), since they are placed round it afterwards.
 *
 * @param groups - The molecules, by group key.
 * @param shapes - What the first step learnt of the molecules.
 * @param space - The bodies.
 * @param family - Which anchor each molecule hangs from.
 * @returns The hubs to settle.
 */
function hubs_build(groups: ReadonlyMap<string, HierarchyNode[]>, shapes: MoleculeShapes, space: BodySpace, family: BodyFamily): SimNode[] {
  const hubs: SimNode[] = [];
  for (const body of space.bodies) {
    if (body.id.startsWith('group:') && family.anchorOf.has(body.id)) continue;
    if (!body.id.startsWith('group:')) {
      const spokes: SimNode[] = family.children.get(body.id) ?? [];
      let reach: number = body.r;
      const shell: number = spokeShell_compute(body.r, spokes, shapes.bodyRadius);
      for (const spoke of spokes) {
        const key: string = spoke.id.slice('group:'.length);
        const root: [number, number, number] = rootOffset_read(groups, shapes.offsets, key);
        reach = Math.max(reach, shell + Math.hypot(root[0], root[1], root[2]) + 2 * (shapes.bodyRadius.get(key) ?? BODY_MIN_RADIUS));
      }
      hubs.push({ id: body.id, r: reach, x: body.x, y: body.y, z: body.z, ...(body.fx !== undefined ? { fx: body.fx, fy: body.fy, fz: body.fz } : {}) });
    } else {
      hubs.push(body);
    }
  }
  return hubs;
}

/**
 * Spokes: only the hubs are settled — each as wide as its longest spoke —
 * and every feed hanging from a hub is placed round it, its root just
 * outside the hub and its chain pointing out, the directions spread over a
 * sphere. The feeds may cross near the hub, as spokes do.
 *
 * @param groups - The molecules, by group key.
 * @param shapes - What the first step learnt of the molecules.
 * @param space - The bodies; each is given its place.
 * @param family - Which anchor each molecule hangs from.
 * @param onProgress - Told how far it has come (this step is the last 0.7).
 */
function spokes_settle(groups: ReadonlyMap<string, HierarchyNode[]>, shapes: MoleculeShapes, space: BodySpace, family: BodyFamily, onProgress: (fraction: number) => void): void {
  const hubs: SimNode[] = hubs_build(groups, shapes, space, family);
  if (!hubs.every((hub: SimNode): boolean => hub.fx !== undefined)) {
    const simulation = forceSimulation(hubs, 3)
      .force('charge', forceManyBody().strength((d: { id: string }): number => -1.5 * (d as SimNode).r))
      .force('collide', forceCollide().radius((d: { id: string }): number => (d as SimNode).r * 0.9))
      .stop();
    if (!space.anyFrozen) simulation.force('center', forceCenter(0, 0, 0));
    for (let tick: number = 0; tick < TOP_TICKS; tick++) {
      simulation.tick();
      if (tick % 5 === 0) onProgress(0.3 + 0.7 * (tick / TOP_TICKS));
    }
  }
  for (const hub of hubs) {
    const body: SimNode | undefined = space.bodies.find((b: SimNode): boolean => b.id === hub.id);
    if (body !== undefined && body !== hub) { body.x = hub.x; body.y = hub.y; body.z = hub.z; }
  }
  for (const body of space.bodies) {
    if (body.id.startsWith('group:') || !family.children.has(body.id)) continue;
    const spokes: SimNode[] = family.children.get(body.id) ?? [];
    const shell: number = spokeShell_compute(body.r, spokes, shapes.bodyRadius);
    spokes.forEach((spoke: SimNode, k: number): void => {
      if (spoke.fx !== undefined || shapes.bodySeed.has(spoke.id.slice('group:'.length))) return;
      const root: [number, number, number] = rootOffset_read(groups, shapes.offsets, spoke.id.slice('group:'.length));
      const out: [number, number, number] = shell_point(k, spokes.length, 1);
      // Staggered along the spoke by the golden ratio, so a crowded hub
      // fans out in depth instead of forming one hollow shell.
      const stagger: number = 0.35 + 0.65 * ((k * 0.6180339887) % 1);
      const distance: number = body.r + 1.4 + shell * stagger + Math.hypot(root[0], root[1], root[2]);
      spoke.x = (body.x ?? 0) + out[0] * distance;
      spoke.y = (body.y ?? 0) + out[1] * distance;
      spoke.z = (body.z ?? 0) + out[2] * distance;
    });
  }
}

/**
 * Settles the bodies and the anchors together (CLUMPS, and the start of a
 * GALAXY): linked bodies held surface to surface, pushed apart by their
 * room, kept from overlapping and drawn to the centre as the terms say.
 *
 * @param space - The bodies; each is given its place.
 * @param links - The body links.
 * @param physics - The terms.
 * @param onProgress - Told how far it has come (this step is the last 0.7).
 */
function bodies_settle(space: BodySpace, links: ReadonlyArray<BodyLink>, physics: HierarchyPhysics, onProgress: (fraction: number) => void): void {
  const simulation = forceSimulation(space.bodies, 3)
    .force('link', forceLink([...links]).id((d: { id: string }) => d.id).distance(
      physics.link
        ? (link: { source: { id: string }; target: { id: string } }): number => (space.radii.get(link.source.id) ?? BODY_MIN_RADIUS) + (space.radii.get(link.target.id) ?? BODY_MIN_RADIUS) + 1.4
        : 2.2,
    ))
    .stop();
  const charge = forceManyBody().strength((d: { id: string }): number => (physics.charge ? -6 * ((d as SimNode).r / BODY_MIN_RADIUS) ** 2 : -6));
  if (physics.reach !== undefined) charge.distanceMax(physics.reach);
  simulation.force('charge', charge);
  if (!space.anyFrozen) simulation.force('center', forceCenter(0, 0, 0));
  if (physics.collide) simulation.force('collide', forceCollide().radius((d: { id: string }): number => (d as SimNode).r * 1.05));
  if (physics.gravity) {
    const pull = (d: { id: string }): number => Math.min(1, (((d as SimNode).r / BODY_MIN_RADIUS) ** 2) * 0.08);
    simulation.force('gx', forceX(0).strength(pull)).force('gy', forceY(0).strength(pull)).force('gz', forceZ(0).strength(pull));
  }
  const ticks: number = TOP_TICKS;
  for (let tick: number = 0; tick < ticks; tick++) {
    simulation.tick();
    if (tick % 5 === 0) onProgress(0.3 + 0.7 * (tick / ticks));
  }
}

/**
 * Spokes: each molecule turned so its root faces the anchor it hangs from
 * and the rest of it points away — radial, as a hub's spokes.
 *
 * @param groups - The molecules, by group key.
 * @param at - Every body, settled, by id.
 * @param anchorOf - The anchor each molecule's body hangs from.
 * @param offsets - Every grouped sphere's offset; turned in place.
 */
function spokes_turn(
  groups: ReadonlyMap<string, HierarchyNode[]>,
  at: ReadonlyMap<string, SimNode>,
  anchorOf: ReadonlyMap<string, string>,
  offsets: Map<string, [number, number, number]>,
): void {
  for (const [key, members] of groups) {
    if (members.some((member: HierarchyNode): boolean => member.seed !== undefined)) continue;
    const bodyId: string = `group:${key}`;
    const body: SimNode | undefined = at.get(bodyId);
    const anchorId: string | undefined = anchorOf.get(bodyId);
    const anchor: SimNode | undefined = anchorId === undefined ? undefined : at.get(anchorId);
    if (body === undefined || anchor === undefined) continue;
    const out: [number, number, number] = [(body.x ?? 0) - (anchor.x ?? 0), (body.y ?? 0) - (anchor.y ?? 0), (body.z ?? 0) - (anchor.z ?? 0)];
    const root: HierarchyNode = moleculeRoot_find(members)!;
    const rootAt: [number, number, number] = offsets.get(root.id) ?? [0, 0, 0];
    // The molecule's axis: from its root to its centre.
    const axis: [number, number, number] = [-rootAt[0], -rootAt[1], -rootAt[2]];
    for (const member of members) {
      const offset: [number, number, number] = offsets.get(member.id) ?? [0, 0, 0];
      offsets.set(member.id, vector_turnOnto(offset, axis, out));
    }
  }
}

/** Hierarchy nodes partitioned into grouped molecules and top-level anchors. */
interface HierarchyPartition {
  /** Every node by id. */
  byId: Map<string, HierarchyNode>;
  /** Grouped molecules by group key. */
  groups: Map<string, HierarchyNode[]>;
  /** Ungrouped top-level anchors. */
  top: HierarchyNode[];
}

/**
 * Partitions hierarchy nodes into grouped molecules and ungrouped top-level anchors.
 *
 * @param nodes - Every node.
 * @returns Nodes by id, molecules by group key, and top-level anchors.
 */
function hierarchyNodes_partition(nodes: ReadonlyArray<HierarchyNode>): HierarchyPartition {
  const byId: Map<string, HierarchyNode> = new Map(nodes.map((node: HierarchyNode): [string, HierarchyNode] => [node.id, node]));
  const groups: Map<string, HierarchyNode[]> = new Map();
  const top: HierarchyNode[] = [];
  for (const node of nodes) {
    if (node.group === null) top.push(node);
    else groups.set(node.group, [...(groups.get(node.group) ?? []), node]);
  }
  return { byId, groups, top };
}

/**
 * Combines each node's settled body position with its offset inside its molecule.
 *
 * @param nodes - Every node.
 * @param byId - Every node by id.
 * @param at - Settled bodies by id.
 * @param offsets - Each grouped sphere's offset from its molecule's centre.
 * @returns Every node's final position.
 */
function hierarchyPositions_assemble(
  nodes: ReadonlyArray<HierarchyNode>,
  byId: ReadonlyMap<string, HierarchyNode>,
  at: ReadonlyMap<string, SimNode>,
  offsets: ReadonlyMap<string, [number, number, number]>,
): HierarchyPositions {
  const positions: HierarchyPositions = {};
  for (const node of nodes) {
    const body: SimNode | undefined = at.get(bodyID_derive(byId, node.id));
    const base: [number, number, number] = [body?.x ?? 0, body?.y ?? 0, body?.z ?? 0];
    const offset: [number, number, number] = node.group === null ? [0, 0, 0] : (offsets.get(node.id) ?? [0, 0, 0]);
    positions[node.id] = [base[0] + offset[0], base[1] + offset[1], base[2] + offset[2]];
  }
  return positions;
}

/**
 * Lays out a space as a hierarchy.
 *
 * @param nodes - Every node.
 * @param physics - The terms.
 * @param onProgress - Told how far it has come, 0..1.
 * @param arrangement - SPOKES or CLUMPS (GALAXY starts from spokes).
 * @param randomFor - Where a reused molecule's turn comes from, by the
 *   molecule's key: a molecule whose shape was already worked out takes it
 *   at a turn of its own, so like feeds do not stand as clones. Seeded by
 *   the key unless a caller asks otherwise, so the same space lands the
 *   same way on every device and a new molecule turns no other.
 * @returns Every node's position.
 */
export function hierarchy_layout(
  nodes: ReadonlyArray<HierarchyNode>,
  physics: HierarchyPhysics,
  onProgress: (fraction: number) => void = (): void => {},
  arrangement: HierarchyArrangement = 'clumps',
  randomFor: (key: string) => () => number = randomFor_key,
): HierarchyPositions {
  const { byId, groups, top } = hierarchyNodes_partition(nodes);

  // 1. Each molecule on its own.
  const shapes: MoleculeShapes = molecules_layout(groups, physics, randomFor, onProgress);

  // 2. The molecules as bodies, with the anchors.
  const space: BodySpace = bodies_gather(groups, top, shapes);
  const links: BodyLink[] = bodyLinks_derive(nodes, byId);
  const family: BodyFamily = bodies_preplace(space.bodies, links);
  if (arrangement === 'spokes') spokes_settle(groups, shapes, space, family, onProgress);
  const allFrozen: boolean = space.bodies.every((body: SimNode): boolean => body.fx !== undefined);
  if (!allFrozen && arrangement !== 'spokes') bodies_settle(space, links, physics, onProgress);
  const at: Map<string, SimNode> = new Map(space.bodies.map((body: SimNode): [string, SimNode] => [body.id, body]));
  if (arrangement === 'spokes') spokes_turn(groups, at, family.anchorOf, shapes.offsets);

  // 3. Every sphere at its body plus its offset.
  const positions: HierarchyPositions = hierarchyPositions_assemble(nodes, byId, at, shapes.offsets);
  onProgress(1);
  return positions;
}
