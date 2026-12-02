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
import { basename, dirname, join } from 'path';
import {
  chrisConnection,
  identityCache_usable,
  identityChange_listen,
  identityEpoch_get,
  identityName_get,
  identityName_spell,
  pipelines_list,
  pipeline_get,
  type PipelineHandle,
  type PipelineRecord,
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
  readonly restoring: Promise<void>;
}

/** Who is connected, as found for one identity epoch. */
interface FixedKey {
  /** The identity epoch it was found for. */
  readonly epoch: number;
  /** The identity's name, or null when nobody is authenticated. */
  readonly key: Promise<string | null>;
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

/** Bumped when the persisted shape changes; older files are ignored. */
const PACKAGES_SCHEMA: number = 2;

/** The in-memory store, keyed by pipeline id. */
const packages: Map<number, PipelinePackage> = new Map();

/** Whose packages the store holds, or null when it holds nobody's. */
let held: StoreHolding | null = null;

/** Who is connected, found once per identity epoch: what the store is keyed by for that epoch. */
let fixedKey: FixedKey | null = null;

// The store is one identity's: at a change of identity it is emptied, and who is connected is found again.
identityChange_listen((): void => {
  packages.clear();
  held = null;
  fixedKey = null;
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
 * Who the connection is authenticated as. After a change of identity it
 * is the name that change was made with; before any, it is the saved login
 * the connection read at startup: the user whose folder the configuration
 * opened and the CUBE saved there, and only when a token was found. Never
 * the selected context, which outlives a logout and may name a user whose
 * login was held for the session only, or been moved by another process.
 *
 * @returns `user@url`, or null when nobody is authenticated.
 */
async function storeKey_resolve(): Promise<string | null> {
  if (identityEpoch_get() > 0) return identityName_get();
  try {
    const token: string | null = await chrisConnection.authToken_get();
    const url: string | null = await chrisConnection.chrisURL_get();
    const folder: string = chrisConnection.config?.userContextDir ?? '';
    return token !== null && url !== null && folder !== '' ? identityName_spell(basename(folder), url) : null;
  } catch {
    return null;
  }
}

/**
 * The store key for the current identity epoch, found once per epoch.
 *
 * @returns The identity's name, or null when nobody is authenticated.
 */
function storeKey_get(): Promise<string | null> {
  const epoch: number = identityEpoch_get();
  if (fixedKey === null || fixedKey.epoch !== epoch) fixedKey = { epoch, key: storeKey_resolve() };
  return fixedKey.key;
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
 * @returns Its valid entries, or null when there is no file of this identity's to restore.
 */
async function packagesFile_read(key: string, root: string): Promise<PipelinePackage[] | null> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(pipelinePackagesPath_get(key, root), 'utf8'));
    const file: Partial<Record<keyof PackagesFile, unknown>> = parsed as Partial<Record<keyof PackagesFile, unknown>>;
    if (file.identity !== key || !Array.isArray(file.packages)) return null;
    return file.packages.filter(package_check);
  } catch {
    return null;
  }
}

/**
 * Restores the store from its durable file for the identity connected,
 * once per identity. An identity with no file of its own (a first run, or
 * one whose store was kept under the CUBE alone before) is swept once in
 * its place, so a listing shows the registry rather than nothing.
 *
 * @param root - Store directory override (tests).
 */
export async function pipelinePackages_restore(root: string = packagesRoot_get()): Promise<void> {
  const began: number = identityEpoch_get();
  if (!work_current(began)) return;
  const key: string | null = await storeKey_get();
  // The identity changed while who is connected was being found: nothing of this is taken.
  if (!work_current(began) || key === null) return;
  if (held !== null && held.key === key && held.epoch === began) {
    await held.restoring;
    return;
  }
  packages.clear();
  const restoring: Promise<void> = packagesStore_fill(key, root, began);
  held = { key, epoch: began, restoring };
  await restoring;
}

/**
 * Fills the store for an identity from its file, or by one sweep when it has none.
 *
 * @param key - The identity.
 * @param root - Store directory.
 * @param began - The identity epoch the restore was begun under.
 */
async function packagesStore_fill(key: string, root: string, began: number): Promise<void> {
  const entries: PipelinePackage[] | null = await packagesFile_read(key, root);
  if (!store_holds(key, began)) return;
  if (entries === null) {
    await packages_sweep(key, root, began).catch((): void => { /* the next sweep tries again */ });
    return;
  }
  for (const entry of entries) packages.set(entry.id, entry);
}

/**
 * Writes the store durably, atomically, keyed by its identity.
 *
 * @param key - The identity.
 * @param root - Store directory override (tests).
 */
async function packages_save(key: string, root: string = packagesRoot_get()): Promise<void> {
  const path: string = pipelinePackagesPath_get(key, root);
  const temporaryPath: string = `${path}.${process.pid}.tmp`;
  const file: PackagesFile = {
    schema: PACKAGES_SCHEMA,
    identity: key,
    savedAt: new Date().toISOString(),
    packages: Array.from(packages.values()),
  };
  await fs.mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await fs.writeFile(temporaryPath, `${JSON.stringify(file)}\n`, { encoding: 'utf8', mode: 0o600 });
  await fs.rename(temporaryPath, path);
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
 * then saves. Nothing is added or written once the identity has changed.
 *
 * @param key - The identity the store holds.
 * @param root - Store directory.
 * @param began - The identity epoch the sweep was begun under.
 */
async function packages_sweep(key: string, root: string, began: number): Promise<void> {
  const listed: Result<PipelineRecord[]> = await pipelines_list();
  if (!listed.ok || !store_holds(key, began)) return;
  const client: SweepClient | null = await chrisConnection.client_get();
  if (!client) return;

  let added: boolean = false;
  for (const record of listed.value) {
    if (packages.has(record.id)) continue;
    const entry: PipelinePackage | null = await package_fetch(client, record);
    if (!store_holds(key, began)) return;
    if (entry === null) continue;
    packages.set(record.id, entry);
    added = true;
  }
  if (added && store_holds(key, began)) await packages_save(key, root);
}

/**
 * The warm-up tail: lists the registry and fetches manifests only for
 * pipelines the store has never seen, then saves. Sequential awaits are the
 * throttle; per-pipeline failures are skipped and retried next sweep.
 *
 * @param root - Store directory override (tests).
 */
export async function pipelinePackages_sweep(root: string = packagesRoot_get()): Promise<void> {
  const began: number = identityEpoch_get();
  await pipelinePackages_restore(root);
  const key: string | null = held?.key ?? null;
  if (key === null || !store_holds(key, began)) return;
  await packages_sweep(key, root, began);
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
