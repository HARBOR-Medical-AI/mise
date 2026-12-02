/**
 * @file The pipeline package store: durable pre-cache of registered pipelines.
 *
 * A registered pipeline is immutable, so what CUBE knows about it — identity
 * fields and the complete registered manifest — is fetched once, held in
 * memory, and checkpointed to a local file keyed by the identity connected
 * (`user@url`): CUBE lists a locked pipeline only to its owner, so what one
 * user is shown is not another's to restore. The sweep
 * runs as a warm-up tail after the topology index settles: it lists the
 * registry and fetches only pipelines the store has never seen, so the
 * steady-state cost is zero and a fresh daemon restores everything without
 * a wire call. The `/usr/share/packages/<pipeline>` VFS tree and the diagram
 * builder both read from here.
 *
 * The store follows the identity as every cache does: emptied when it
 * changes, and neither read, filled nor written by work done as another
 * user (`sudo`) or begun under an identity since replaced.
 *
 * @module
 */
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import { homedir } from 'os';
import { dirname, join, resolve } from 'path';
import {
  chrisConnection,
  listCache_get,
  NodeStorageProvider,
  identityCache_usable,
  identityChange_listen,
  identityEpoch_get,
  identityName_get,
  pipelineRegistry_read,
  pipeline_get,
  type PipelineHandle,
  type PipelineRecord,
  type PipelineRegistryRead,
  type Result,
} from '@fnndsc/cumin';
import { pipelineManifestForPipeline_get, type PipelineManifest } from './manifest.js';

/** One durably cached registered pipeline: identity plus manifest. */
export interface PipelinePackage {
  id: number;
  name: string;
  slug?: string;
  authors?: string;
  category?: string;
  description?: string;
  locked?: boolean;
  manifest: PipelineManifest;
}

/** What the store holds packages of: an identity, as of one identity epoch. */
interface StoreHolding {
  /** The identity's name (`user@url`): the key its file is kept under. */
  readonly key: string;
  /** The identity epoch it was restored under. */
  readonly epoch: number;
  /** The restore under way for it, which a second caller waits for. */
  restoring: Promise<void>;
  /** Whether the store holds the whole registry: restored from the identity's file, or read whole by a sweep. */
  whole: boolean;
  /** Whether the store differs from the identity's file, or there is no file yet. */
  dirty: boolean;
}

/** The CUBE client a sweep fetches with. */
type SweepClient = NonNullable<Awaited<ReturnType<typeof chrisConnection.client_get>>>;

/** An identity's durable file, as written. */
interface PackagesFile {
  /** The shape's version: {@link PACKAGES_SCHEMA}. */
  readonly schema: number;
  /** Whose packages these are (`user@url`). */
  readonly identity: string;
  /** When it was written. */
  readonly savedAt: string;
  /** The packages. */
  readonly packages: PipelinePackage[];
}

/** What an identity's file held when it was read. */
interface FileRead {
  /** Its rows that could be read. */
  readonly entries: PipelinePackage[];
  /** Whether every row could. */
  readonly whole: boolean;
}

/** Where the store is listed: its kept listings go when which pipelines it holds changes. */
const PACKAGES_LISTING: string = '/usr/share/packages';

/** Bumped when the persisted shape changes; older files are ignored. */
const PACKAGES_SCHEMA: number = 2;

/** The in-memory store, keyed by pipeline id. */
const packages: Map<number, PipelinePackage> = new Map();

/** Whose packages the store holds, or null when it holds nobody's. */
let held: StoreHolding | null = null;

/** Who the saved login is, before any change of identity: found once someone is found. */
let coldKey: Promise<string | null> | null = null;

// The store is one identity's: at a change of identity it is emptied, and who is connected is found again.
identityChange_listen((): void => {
  packages.clear();
  held = null;
  coldKey = null;
});

/** Returns the default directory for persistent pipeline-package files. */
function packagesRoot_get(): string {
  const cacheHome: string = process.env['XDG_CACHE_HOME'] ?? join(homedir(), '.cache');
  return join(cacheHome, 'chell', 'pipelines');
}

/**
 * Builds the identity-keyed store path without exposing the identity.
 *
 * @param identity - The identity the store is kept for (`user@url`).
 * @param root - Store directory override (tests).
 * @returns Versioned store file path.
 */
export function pipelinePackagesPath_get(identity: string, root: string = packagesRoot_get()): string {
  const key: string = createHash('sha256').update(identity).digest('hex').slice(0, 16);
  return join(root, `packages-${key}-v${PACKAGES_SCHEMA}.json`);
}

/**
 * The saved login the connection was initialised with, or null when it
 * cannot be told (none, no usable token, or a connection that cannot say).
 *
 * @returns `user@url`, or null.
 */
async function savedLogin_lookup(): Promise<string | null> {
  try {
    return await chrisConnection.savedLogin_name();
  } catch {
    return null;
  }
}

/**
 * Who the connection is authenticated as: what the store is keyed by.
 * After a change of identity it is the name that change was published
 * with, and null at once after a logout. Before any, it is the saved login
 * the connection was initialised with, while a usable token of its own is
 * held: found once, and kept only when someone was found, so a lookup that
 * found nobody is made again by the next read. Never the selected context,
 * which outlives a logout, may name a user whose login was held for the
 * session only, and may be moved by another process.
 *
 * @returns `user@url`, or null when nobody is authenticated.
 */
function storeKey_get(): Promise<string | null> {
  if (identityEpoch_get() > 0) return Promise.resolve(identityName_get());
  if (coldKey !== null) return coldKey;
  const lookup: Promise<string | null> = savedLogin_lookup();
  coldKey = lookup;
  void lookup.then((key: string | null): void => {
    if (key === null && coldKey === lookup) coldKey = null;
  });
  return lookup;
}

/**
 * Whether work begun under an epoch may still read or change the store:
 * the identity has not changed since, and the work is not another user's.
 *
 * @param began - The identity epoch the work was begun under.
 * @returns True while the work is the session's current identity's.
 */
function work_current(began: number): boolean {
  return began === identityEpoch_get() && identityCache_usable();
}

/**
 * Whether the store holds an identity's packages for work begun under an epoch.
 *
 * @param key - The identity.
 * @param began - The identity epoch the work was begun under.
 * @returns True when the store is that identity's and the work is still current.
 */
function store_holds(key: string, began: number): boolean {
  return work_current(began) && held !== null && held.key === key && held.epoch === began;
}

/** Structurally validates one persisted package entry. */
function package_check(value: unknown): value is PipelinePackage {
  if (!value || typeof value !== 'object') return false;
  const entry: Partial<PipelinePackage> = value as Partial<PipelinePackage>;
  return typeof entry.id === 'number' &&
    typeof entry.name === 'string' &&
    typeof entry.manifest === 'object' && entry.manifest !== null &&
    Array.isArray((entry.manifest as PipelineManifest).nodes) &&
    Array.isArray((entry.manifest as PipelineManifest).rootIDs);
}

/**
 * Reads an identity's durable file.
 *
 * @param key - The identity.
 * @param root - Store directory.
 * @returns Its valid entries, and whether every row was one; null when there is no file of this identity's to restore.
 */
async function packagesFile_read(key: string, root: string): Promise<FileRead | null> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(pipelinePackagesPath_get(key, root), 'utf8'));
    const file: Partial<Record<keyof PackagesFile, unknown>> = parsed as Partial<Record<keyof PackagesFile, unknown>>;
    if (file.identity !== key || !Array.isArray(file.packages)) return null;
    const entries: PipelinePackage[] = file.packages.filter(package_check);
    return { entries, whole: entries.length === file.packages.length };
  } catch {
    return null;
  }
}

/**
 * Restores the store for the identity connected, once per identity, and
 * waits for a restore of it already under way.
 *
 * @param root - Store directory.
 * @returns The holding the store is now, or null when the work may not have one.
 */
async function store_restore(root: string): Promise<StoreHolding | null> {
  const began: number = identityEpoch_get();
  if (!work_current(began)) return null;
  const key: string | null = await storeKey_get();
  // The identity changed while who is connected was being found: nothing of this is taken.
  if (!work_current(began) || key === null) return null;
  let holding: StoreHolding | null = held;
  if (holding === null || holding.key !== key || holding.epoch !== began) {
    packages.clear();
    const made: StoreHolding = { key, epoch: began, restoring: Promise.resolve(), whole: false, dirty: true };
    held = made;
    made.restoring = packagesStore_fill(made, root);
    holding = made;
  }
  await holding.restoring;
  return held === holding ? holding : null;
}

/**
 * Restores the store from its durable file for the identity connected,
 * once per identity. An identity with no file of its own (a first run, or
 * one whose store was kept under the CUBE alone before) holds nothing
 * whole until a sweep reads the registry whole: the warm-up runs one.
 *
 * @param root - Store directory override (tests).
 * @returns Whether the store holds the whole registry, so a reader can say when it shows only part.
 */
export async function pipelinePackages_restore(root: string = packagesRoot_get()): Promise<boolean> {
  const holding: StoreHolding | null = await store_restore(root);
  return holding !== null && holding.whole;
}

/**
 * Fills the store for an identity from its file, when it has one. A file
 * with a row that could not be read is shown for what it holds, and is not
 * whole: the warm-up sweeps again.
 *
 * @param holding - Whose store, as of which epoch.
 * @param root - Store directory.
 */
async function packagesStore_fill(holding: StoreHolding, root: string): Promise<void> {
  const file: FileRead | null = await packagesFile_read(holding.key, root);
  if (file === null || !store_holds(holding.key, holding.epoch)) return;
  for (const entry of file.entries) packages.set(entry.id, entry);
  holding.whole = file.whole;
  holding.dirty = !file.whole;
}

/** Counts saves in this process, so two saves at once never share a temporary file. */
let savesStarted: number = 0;

/**
 * Writes the store durably, atomically, keyed by its identity.
 *
 * @param key - The identity.
 * @param root - Store directory override (tests).
 */
async function packages_save(key: string, root: string = packagesRoot_get()): Promise<void> {
  // One absolute path for the write, the rename and the cleanup alike, whatever the working directory does meanwhile.
  const path: string = resolve(pipelinePackagesPath_get(key, root));
  savesStarted += 1;
  const temporaryPath: string = `${path}.${process.pid}.${String(savesStarted)}.tmp`;
  const file: PackagesFile = {
    schema: PACKAGES_SCHEMA,
    identity: key,
    savedAt: new Date().toISOString(),
    packages: Array.from(packages.values()),
  };
  await fs.mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    await fs.writeFile(temporaryPath, `${JSON.stringify(file)}\n`, { encoding: 'utf8', mode: 0o600 });
    await fs.rename(temporaryPath, path);
  } catch (error: unknown) {
    // Nothing of a failed write is left behind (through the connection's own store, which removes its files); what failed is what is said.
    await new NodeStorageProvider().remove(temporaryPath).catch((): void => undefined);
    throw error;
  }
}

/**
 * Fetches one registered pipeline's package: its identity and manifest.
 *
 * @param client - The CUBE client.
 * @param record - The registry's record of it.
 * @returns The package, or null when it could not be fetched.
 */
async function package_fetch(client: SweepClient, record: PipelineRecord): Promise<PipelinePackage | null> {
  const handle: PipelineHandle | null = await pipeline_get(client, record.id);
  if (!handle) return null;
  const manifest: Result<PipelineManifest> = await pipelineManifestForPipeline_get(
    record, handle, { detail: 'registered' },
  );
  if (!manifest.ok) return null;
  return {
    id: record.id,
    name: record.name,
    ...(typeof record.slug === 'string' ? { slug: record.slug } : {}),
    ...(typeof record.authors === 'string' ? { authors: record.authors } : {}),
    ...(typeof record.category === 'string' ? { category: record.category } : {}),
    ...(typeof record.description === 'string' ? { description: record.description } : {}),
    ...(typeof record.locked === 'boolean' ? { locked: record.locked } : {}),
    manifest: manifest.value,
  };
}

/**
 * Lists the registry and fetches the pipelines the store has never seen,
 * building the pass apart from the store. Only a whole pass (the listing
 * came whole, and every manifest listed was read) is published: the store
 * becomes exactly that pass and is written if it differs from the file. A
 * pass that is not whole leaves the store as it was, and the next sweep
 * tries again. Nothing is published once the identity has changed.
 *
 * @param holding - Whose store, as of which epoch.
 * @param root - Store directory.
 * @throws {Error} When the file could not be written: the store stays dirty, and the next sweep writes it.
 */
async function packages_sweep(holding: StoreHolding, root: string): Promise<void> {
  const listed: Result<PipelineRegistryRead> = await pipelineRegistry_read();
  if (!listed.ok || !listed.value.whole) return;
  const client: SweepClient | null = await chrisConnection.client_get();
  if (!client || !store_holds(holding.key, holding.epoch)) return;

  const pass: Map<number, PipelinePackage> = new Map<number, PipelinePackage>();
  for (const record of listed.value.records) {
    const known: PipelinePackage | undefined = packages.get(record.id);
    const entry: PipelinePackage | null = known ?? await package_fetch(client, record);
    if (!store_holds(holding.key, holding.epoch) || entry === null) return;
    pass.set(record.id, entry);
  }
  await store_publish(holding, pass, root);
}

/**
 * Makes the store exactly a whole pass over the registry, and writes it
 * when it differs from the file. When which pipelines it holds changes, the
 * kept listings of `/usr/share/packages` and beneath it are dropped.
 *
 * @param holding - Whose store, as of which epoch.
 * @param pass - Every pipeline the whole pass listed, with its package.
 * @param root - Store directory.
 */
async function store_publish(holding: StoreHolding, pass: Map<number, PipelinePackage>, root: string): Promise<void> {
  const changed: boolean = pass.size !== packages.size || [...pass.keys()].some((id: number): boolean => !packages.has(id));
  if (changed) {
    packages.clear();
    for (const [id, entry] of pass) packages.set(id, entry);
    holding.dirty = true;
    listCache_get().cache_invalidateTree(PACKAGES_LISTING);
  }
  holding.whole = true;
  if (!holding.dirty) return;
  await packages_save(holding.key, root);
  holding.dirty = false;
}

/**
 * The warm-up tail: lists the registry and fetches manifests only for
 * pipelines the store has never seen, then saves. Sequential awaits are the
 * throttle; per-pipeline failures are skipped and retried next sweep.
 *
 * @param root - Store directory override (tests).
 */
export async function pipelinePackages_sweep(root: string = packagesRoot_get()): Promise<void> {
  const holding: StoreHolding | null = await store_restore(root);
  if (holding !== null) await packages_sweep(holding, root);
}

/**
 * Whether the work now running may read the store: it is the session's
 * current identity's, and the store holds that identity's packages.
 *
 * @returns True when a read may be answered from the store.
 */
function store_readable(): boolean {
  return identityCache_usable() && held !== null && held.epoch === identityEpoch_get();
}

/** @returns Every cached package, sorted by name; none for work that may not read the store. */
export function pipelinePackages_all(): PipelinePackage[] {
  if (!store_readable()) return [];
  return Array.from(packages.values()).sort(
    (a: PipelinePackage, b: PipelinePackage) => a.name.localeCompare(b.name),
  );
}

/**
 * Finds one cached package by id, exact name, or slug.
 *
 * @param specifier - Pipeline id (digits), name, or slug.
 * @returns The package, or null when the store holds no match or the work may not read it.
 */
export function pipelinePackage_find(specifier: string): PipelinePackage | null {
  if (!store_readable()) return null;
  const trimmed: string = specifier.trim();
  if (/^\d+$/.test(trimmed)) {
    return packages.get(parseInt(trimmed, 10)) ?? null;
  }
  for (const entry of packages.values()) {
    if (entry.name === trimmed || entry.slug === trimmed) return entry;
  }
  return null;
}
