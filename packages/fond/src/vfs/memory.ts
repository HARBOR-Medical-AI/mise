/**
 * @file A filesystem held in memory: the smallest complete mount.
 *
 * It answers every operation the contract names, with the errno a disk
 * would give, and nothing behind it. It is the reference a backend's mount
 * is held to (`contract.ts`), and a session's whole filesystem when it has
 * no backend of its own.
 *
 * @module
 */
import * as path from 'path';
import { Result, Ok, Err } from '../result.js';
import { errorStack } from '../errorStack.js';
import type { VFSProvider, VFSItem, CpOptions, HolderProof, RenameOptions, WriteOptions } from './provider.js';
import { childPath_join, copyShortfall_say, type CopyRefusal } from './naming.js';
import { vfs_ok, vfs_fail, vfs_failHeld, errno_words, type VfsErrno, type VfsOutcome } from './outcome.js';

/** One entry: a folder, or a file and its bytes. */
interface MemoryNode {
  type: 'dir' | 'file';
  content: Buffer;
  date: string;
}

/**
 * What to put in a memory filesystem before it is used: each path with the
 * text of its file, or null for a folder. Parents are made as needed.
 */
export type MemorySeed = Readonly<Record<string, string | null>>;

/** How an entry is named at a destination: into a folder there, whether a folder is required, and the name it takes. */
interface EntryNaming {
  /** Into a folder the destination holds, the entry takes a name there. */
  readonly into: boolean;
  /** Anything but one folder at the destination is refused. */
  readonly required: boolean;
  /** The name it takes in the folder; absent, its own. */
  readonly name?: string;
}

/** One entry a copy did not write: its errno, and why in words. */
interface EntryRefusal {
  /** Why, as a kernel says it. */
  readonly errno: VfsErrno;
  /** Why, in words. */
  readonly cause: string;
}

/** A filesystem held in memory, answering every operation the contract names. */
export class MemoryVfsProvider implements VFSProvider {
  /** The prefix it claims; empty for a session's whole filesystem. */
  prefix: string;

  /** A copy or a move into a folder proves it one folder and refuses anything else. */
  readonly intoFolderOffered: boolean = true;

  /** Who owns what it holds, as a listing says. */
  private readonly owner: string;

  /** Every entry, by absolute path; the root always exists. */
  private readonly nodes: Map<string, MemoryNode> = new Map();

  /**
   * Makes an empty filesystem, or one already holding what the seed names.
   *
   * @param prefix - The prefix it claims (`''` for the whole tree).
   * @param seed - Paths to make first.
   * @param owner - The owner its listings show.
   */
  constructor(prefix: string = '', seed: MemorySeed = {}, owner: string = 'user') {
    this.prefix = prefix;
    this.owner = owner;
    this.nodes.set(this.root_get(), { type: 'dir', content: Buffer.alloc(0), date: new Date().toISOString() });
    for (const [where, text] of Object.entries(seed)) this.seed_put(where, text);
  }

  /**
   * Puts one seeded entry, making its parents.
   *
   * @param where - The path.
   * @param text - The file's text, or null for a folder.
   */
  seed_put(where: string, text: string | null): void {
    const at: string = path.posix.normalize(where);
    const parts: string[] = at.split('/').filter((part: string): boolean => part.length > 0);
    let walked: string = '';
    for (let i: number = 0; i < parts.length - 1; i++) {
      walked += `/${parts[i]}`;
      if (!this.nodes.has(walked)) this.nodes.set(walked, { type: 'dir', content: Buffer.alloc(0), date: new Date().toISOString() });
    }
    this.nodes.set(at, text === null
      ? { type: 'dir', content: Buffer.alloc(0), date: new Date().toISOString() }
      : { type: 'file', content: Buffer.from(text, 'utf-8'), date: new Date().toISOString() });
  }

  /** The root of what it holds. */
  private root_get(): string {
    return this.prefix === '' ? '/' : path.posix.normalize(this.prefix);
  }

  /**
   * A path in the form entries are kept under.
   *
   * @param where - The path asked.
   * @returns It, normalised, without a trailing slash.
   */
  private key_derive(where: string): string {
    const at: string = path.posix.normalize(where.startsWith('/') ? where : `/${where}`);
    return at.length > 1 && at.endsWith('/') ? at.slice(0, -1) : at;
  }

  /**
   * Whether a key is a folder's own, or lies below it: the root holds every key.
   *
   * @param folder - The folder's key.
   * @param key - The key asked about.
   * @returns True when the key is the folder or inside it.
   */
  private key_isWithin(folder: string, key: string): boolean {
    return key === folder || key.startsWith(folder === '/' ? '/' : `${folder}/`);
  }

  /**
   * The entries directly in a folder.
   *
   * @param folder - The folder's key.
   * @returns Their keys.
   */
  private children_list(folder: string): string[] {
    const prefix: string = folder === '/' ? '/' : `${folder}/`;
    return [...this.nodes.keys()].filter((key: string): boolean =>
      key !== folder && key.startsWith(prefix) && !key.slice(prefix.length).includes('/'));
  }

  /**
   * Whether a new entry may be made at a path: its parent is a folder.
   *
   * @param key - The new entry's key.
   * @returns Null when it may, else why not.
   */
  private parent_check(key: string): VfsOutcome | null {
    const parent: MemoryNode | undefined = this.nodes.get(path.posix.dirname(key));
    if (parent === undefined) return vfs_fail('ENOENT');
    if (parent.type !== 'dir') return vfs_fail('ENOTDIR');
    return null;
  }

  async list(where: string): Promise<Result<VFSItem[]>> {
    const key: string = this.key_derive(where);
    const node: MemoryNode | undefined = this.nodes.get(key);
    if (node === undefined) {
      errorStack.stack_push('error', `Cannot list ${key}: No such file or directory`);
      return Err();
    }
    if (node.type !== 'dir') {
      errorStack.stack_push('error', `Cannot list ${key}: Not a directory`);
      return Err();
    }
    return Ok(this.children_list(key).sort().map((child: string): VFSItem => {
      const entry: MemoryNode = this.nodes.get(child) as MemoryNode;
      return { name: path.posix.basename(child), type: entry.type, size: entry.content.length, owner: this.owner, date: entry.date };
    }));
  }

  async read(where: string): Promise<VfsOutcome<string>> {
    const bytes: VfsOutcome<Buffer> = await this.readBinary(where);
    return bytes.ok ? vfs_ok(bytes.value.toString('utf-8')) : bytes;
  }

  async readBinary(where: string): Promise<VfsOutcome<Buffer>> {
    const node: MemoryNode | undefined = this.nodes.get(this.key_derive(where));
    if (node === undefined) return vfs_fail('ENOENT');
    if (node.type === 'dir') return vfs_fail('EISDIR');
    return vfs_ok(Buffer.from(node.content));
  }

  async write(where: string, content: string | Buffer, options: WriteOptions = {}): Promise<VfsOutcome> {
    const key: string = this.key_derive(where);
    const existing: MemoryNode | undefined = this.nodes.get(key);
    if (existing?.type === 'dir') return vfs_fail('EISDIR');
    const refused: VfsOutcome | null = this.parent_check(key);
    if (refused !== null) return refused;
    if (existing !== undefined && options.existing === 'keep') return vfs_ok(true);
    this.nodes.set(key, { type: 'file', content: Buffer.isBuffer(content) ? Buffer.from(content) : Buffer.from(content, 'utf-8'), date: new Date().toISOString() });
    return vfs_ok(true);
  }

  async mkdir(where: string): Promise<VfsOutcome> {
    const key: string = this.key_derive(where);
    if (this.nodes.has(key)) return vfs_fail('EEXIST');
    const refused: VfsOutcome | null = this.parent_check(key);
    if (refused !== null) return refused;
    this.nodes.set(key, { type: 'dir', content: Buffer.alloc(0), date: new Date().toISOString() });
    return vfs_ok(true);
  }

  async mkdirTree(where: string): Promise<VfsOutcome> {
    const key: string = this.key_derive(where);
    const there: MemoryNode | undefined = this.nodes.get(key);
    if (there !== undefined) return vfs_failHeld({ kind: 'held', holder: there.type });
    const parts: string[] = key.split('/').filter((part: string): boolean => part.length > 0);
    let walked: string = '';
    for (const part of parts) {
      walked += `/${part}`;
      const node: MemoryNode | undefined = this.nodes.get(walked);
      if (node === undefined) this.nodes.set(walked, { type: 'dir', content: Buffer.alloc(0), date: new Date().toISOString() });
      else if (node.type !== 'dir') return vfs_fail('ENOTDIR');
    }
    return vfs_ok(true);
  }

  async rmdir(where: string): Promise<VfsOutcome> {
    const key: string = this.key_derive(where);
    const node: MemoryNode | undefined = this.nodes.get(key);
    if (node === undefined) return vfs_fail('ENOENT');
    if (node.type !== 'dir') return vfs_fail('ENOTDIR');
    if (key === this.root_get()) return vfs_fail('EPERM');
    if (this.children_list(key).length > 0) return vfs_fail('ENOTEMPTY');
    this.nodes.delete(key);
    return vfs_ok(true);
  }

  /**
   * What holds a path, from the map: the entry there, or, when there is
   * none, nothing, unless a file stands where a folder is needed on the way.
   *
   * @param where - The path.
   * @returns The entry's kind, absence, or `ENOTDIR`.
   *
   * @example
   * ```ts
   * const proof: VfsOutcome<HolderProof> = await new MemoryVfsProvider('', { '/a.txt': 'a' }).holder_prove('/a.txt');
   * ```
   */
  holder_prove(where: string): Promise<VfsOutcome<HolderProof>> {
    const key: string = this.key_derive(where);
    const node: MemoryNode | undefined = this.nodes.get(key);
    if (node !== undefined) return Promise.resolve(vfs_ok({ kind: 'held', holder: node.type }));
    for (let at: string = path.posix.dirname(key); ; at = path.posix.dirname(at)) {
      const above: MemoryNode | undefined = this.nodes.get(at);
      if (above !== undefined) return Promise.resolve(above.type === 'dir' ? vfs_ok({ kind: 'absent' }) : vfs_fail('ENOTDIR'));
      if (at === '/') return Promise.resolve(vfs_ok({ kind: 'absent' }));
    }
  }

  /**
   * The path an entry takes at a destination, chosen here alone for a
   * rename and a copy alike: into a folder the destination holds, under
   * the name asked (one component, directly inside it) or its own; a
   * destination that must be a folder and is not, refused.
   *
   * @param from - The entry's key.
   * @param named - The destination's key.
   * @param naming - Whether it goes into a folder there, whether one is required, and its name.
   * @returns The entry's new key, or why not (`ENOENT`, `ENOTDIR`, `EINVAL`).
   */
  private entryTarget_derive(from: string, named: string, naming: EntryNaming): VfsOutcome<string> {
    const there: MemoryNode | undefined = this.nodes.get(named);
    if (naming.into && there?.type === 'dir') return childPath_join(named, naming.name ?? path.posix.basename(from));
    if (naming.required) return vfs_fail(there === undefined ? 'ENOENT' : 'ENOTDIR');
    return vfs_ok(named);
  }

  /**
   * Renames an entry, and for a folder all it holds; never onto anything
   * held (`EEXIST`, as CUBE refuses it), and never into itself or below
   * itself (`EINVAL`).
   *
   * @param src - The path now.
   * @param dest - The path it takes, or with `mvNaming` a folder it goes into.
   * @param options - The naming asked for.
   * @returns Done, or why not.
   *
   * @example
   * ```ts
   * await mount.rename('/home/a.txt', '/home/docs', { mvNaming: true }); // /home/docs/a.txt
   * ```
   */
  async rename(src: string, dest: string, options: RenameOptions = {}): Promise<VfsOutcome> {
    const from: string = this.key_derive(src);
    const named: string = this.key_derive(dest);
    const node: MemoryNode | undefined = this.nodes.get(from);
    if (node === undefined) return vfs_fail('ENOENT');
    if (from === this.root_get()) return vfs_fail('EPERM');
    if (named === from || named.startsWith(`${from}/`)) return vfs_fail('EINVAL', `cannot move ${from} to ${named}: a destination inside what is moved`);
    const target: VfsOutcome<string> = this.entryTarget_derive(from, named, { into: options.intoFolder === true || options.mvNaming === true, required: options.intoFolder === true });
    if (!target.ok) return target;
    const to: string = target.value;
    const refused: VfsOutcome | null = this.parent_check(to) ?? this.finalPath_refuse(options, to);
    if (refused !== null) return refused;
    if (this.nodes.has(to)) return vfs_fail('EEXIST', `Destination exists: ${to}`);
    // The entry and, for a folder, everything under it take the new name.
    for (const key of [...this.nodes.keys()]) {
      if (key === from || key.startsWith(`${from}/`)) {
        const moved: MemoryNode = this.nodes.get(key) as MemoryNode;
        this.nodes.delete(key);
        this.nodes.set(to + key.slice(from.length), moved);
      }
    }
    return vfs_ok(true);
  }

  async rm(where: string): Promise<VfsOutcome> {
    const key: string = this.key_derive(where);
    const node: MemoryNode | undefined = this.nodes.get(key);
    if (node === undefined) return vfs_fail('ENOENT');
    if (node.type === 'dir') return vfs_fail('EISDIR');
    this.nodes.delete(key);
    return vfs_ok(true);
  }

  async rmTree(where: string): Promise<VfsOutcome> {
    const key: string = this.key_derive(where);
    const node: MemoryNode | undefined = this.nodes.get(key);
    if (node === undefined) return vfs_fail('ENOENT');
    if (node.type !== 'dir') return vfs_fail('ENOTDIR');
    if (key === this.root_get()) return vfs_fail('EPERM');
    for (const child of [...this.nodes.keys()]) {
      if (child === key || child.startsWith(`${key}/`)) this.nodes.delete(child);
    }
    return vfs_ok(true);
  }

  /**
   * The refusal the caller's check of a path to be written gives, if any.
   *
   * @param options - The act's options, holding the check when one was given.
   * @param final - The path about to be written.
   * @returns The refusal, or null when the path may be written.
   */
  private finalPath_refuse(options: Pick<CpOptions, 'finalPath_check'>, final: string): VfsOutcome | null {
    const allowed: VfsOutcome | undefined = options.finalPath_check?.(final);
    return allowed === undefined || allowed.ok ? null : allowed;
  }

  /**
   * Copies an entry, and for a folder all it holds, create-only: into a
   * folder the destination holds it takes the name asked (or its own); a
   * file never replaces anything, and a folder already there takes in only
   * the children it does not hold. Each child held there is refused, and
   * what is below it with it; the refusal says the first and how many.
   *
   * @param src - The path copied.
   * @param dest - Its new path, or a folder it goes into.
   * @param options - Whether a folder may be copied, whether the destination
   *   must be a folder, the name, and the check of each path written.
   * @returns Done, or why not.
   *
   * @example
   * ```ts
   * await mount.cp('/home/docs', '/home/backup', { recursive: true }); // /home/backup/docs when backup is a folder
   * ```
   */
  async cp(src: string, dest: string, options: CpOptions): Promise<VfsOutcome> {
    const from: string = this.key_derive(src);
    const node: MemoryNode | undefined = this.nodes.get(from);
    if (node === undefined) return vfs_fail('ENOENT');
    if (node.type === 'dir' && options.recursive !== true) return vfs_fail('EISDIR');
    const target: VfsOutcome<string> = this.entryTarget_derive(from, this.key_derive(dest), { into: true, required: options.intoFolder === true, ...(options.name === undefined ? {} : { name: options.name }) });
    if (!target.ok) return target;
    const to: string = target.value;
    if (to === from || (node.type === 'dir' && this.key_isWithin(from, to))) return vfs_fail('EINVAL', `cannot copy ${from} to ${to}: a destination inside what is copied`);
    const refused: VfsOutcome | null = this.parent_check(to) ?? this.copyRoot_refuse(node, to) ?? this.finalPath_refuse(options, to);
    if (refused !== null) return refused;
    if (!this.nodes.has(to)) this.nodes.set(to, { ...node, content: Buffer.from(node.content) });
    return node.type === 'dir' ? this.copyChildren_write(from, to, options) : vfs_ok(true);
  }

  /**
   * The refusal of a copy's root that something holds: a file never
   * replaces a file or a folder, and a folder never a file. A folder there
   * for a folder is taken in, child by child.
   *
   * @param node - What is copied.
   * @param to - Where it goes.
   * @returns The refusal, or null.
   */
  private copyRoot_refuse(node: MemoryNode, to: string): VfsOutcome | null {
    const held: MemoryNode | undefined = this.nodes.get(to);
    if (held === undefined || (held.type === 'dir' && node.type === 'dir')) return null;
    if (node.type === 'dir') return vfs_fail('ENOTDIR');
    return held.type === 'dir' ? vfs_fail('EISDIR') : vfs_fail('EEXIST', `Destination exists: ${to}`);
  }

  /**
   * Writes everything below a copied folder, parents first, create-only.
   *
   * @param from - The source folder's key.
   * @param to - The folder it became.
   * @param options - The check of each path written.
   * @returns Done, or the first refusal's errno with the tally in words.
   */
  private copyChildren_write(from: string, to: string, options: CpOptions): VfsOutcome {
    const below: string[] = [...this.nodes.keys()].filter((key: string): boolean => key !== from && this.key_isWithin(from, key)).sort();
    const refusedFolders: string[] = [];
    let failed: number = 0;
    let untried: number = 0;
    let first: CopyRefusal | null = null;
    let firstErrno: VfsErrno = 'EIO';
    for (const key of below) {
      const relative: string = key.slice(from === '/' ? 1 : from.length + 1);
      if (refusedFolders.some((folder: string): boolean => relative.startsWith(`${folder}/`))) {
        untried++;
        continue;
      }
      const refusal: EntryRefusal | null = this.copyEntry_write(key, `${to}/${relative}`, options);
      if (refusal === null) continue;
      failed++;
      if (first === null) {
        first = { relative, cause: refusal.cause };
        firstErrno = refusal.errno;
      }
      if (this.nodes.get(key)?.type === 'dir') refusedFolders.push(relative);
    }
    if (first === null) return vfs_ok(true);
    return vfs_fail(firstErrno, copyShortfall_say(to, { total: below.length, failed, untried, first }));
  }

  /**
   * Writes one entry below a copied folder, unless its path is refused or held.
   *
   * @param key - The entry's key.
   * @param target - Its place in the copy.
   * @param options - The check of each path written.
   * @returns Null when written, else why not.
   */
  private copyEntry_write(key: string, target: string, options: CpOptions): EntryRefusal | null {
    const refused: VfsOutcome | null = this.finalPath_refuse(options, target);
    if (refused !== null && !refused.ok) return { errno: refused.errno, cause: refused.reason ?? errno_words(refused.errno) };
    if (this.nodes.has(target)) return { errno: 'EEXIST', cause: 'already held: nothing is copied onto it' };
    const node: MemoryNode = this.nodes.get(key) as MemoryNode;
    this.nodes.set(target, { ...node, content: Buffer.from(node.content) });
    return null;
  }
}
