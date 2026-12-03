/**
 * @file What a `new` line declares, kept on the host (docs/stratus.adoc,
 * D16): one folder per name, holding `spec.yaml` (the line's record, written
 * by `new`, never by hand), `state.json` (what was built, and the cloud's
 * handles on it) and the files a build leaves (`plan.json`). Networks and
 * VMs keep theirs the same way, each under its own root.
 *
 * Key components:
 * - KeptFolders: one folder per name, its record and its own files; a cluster's store is one.
 * - SpecStore: the same, with the spec a `new` line declares.
 *
 * Typical usage:
 * ```ts
 * const nets: NetStore = new NetStore(netsRoot_derive());
 * nets.record_update('scratch', (record: NetRecord): void => { record.declared = now; });
 * ```
 *
 * Dependencies: the host's file system, and the engine's one atomic writer (`file_writeAtomic`).
 *
 * @module
 */
import * as fs from 'fs';
import * as path from 'path';

import { file_writeAtomic } from '@fnndsc/brasa/core';

/** What every kept record carries. */
export interface KeptRecord {
  name: string;
  created: string;
  /** The region it is built in: the session's when it was declared. */
  region: string;
  /** When its spec was last declared; after `built`, the build has a change to plan. */
  declared?: string;
}

/** How a spec is written and read. */
export interface SpecCodec<Spec> {
  /** What is kept, in a word (`network`), for the refusals. */
  readonly noun: string;
  render(name: string, spec: Spec): string;
  parse(text: string): { spec: Spec } | { error: string };
}

/**
 * Each store's noun for its refusals, read only when one is made. Held beside
 * the store rather than on it: a store's type is its public members alone, so
 * an object holding them is a store (`ClusterStore` is taken by its shape).
 */
const RECORD_NOUNS: WeakMap<object, () => string> = new WeakMap();

/**
 * The folders a daemon keeps one kind of thing in, on its host: one folder
 * per name, its record in `state.json` written whole and owner-only, its own
 * files beside it. A change to a record not kept is refused in the kind's noun.
 */
export abstract class KeptFolders<Record extends { name: string }> {
  /**
   * @param root - The folder they live in.
   * @param recordNoun - What is kept, in a word (`cluster`, `network`), for the refusals; read only when one is made.
   */
  constructor(readonly root: string, recordNoun: () => string) {
    RECORD_NOUNS.set(this, recordNoun);
  }

  /**
   * One's folder.
   *
   * @param name - Its name.
   * @returns Its folder.
   */
  folder_derive(name: string): string {
    return path.join(this.root, name);
  }

  /** The names kept, sorted. */
  names_list(): string[] {
    if (!fs.existsSync(this.root)) return [];
    return fs.readdirSync(this.root).filter((name: string): boolean => fs.existsSync(path.join(this.root, name, 'state.json'))).sort();
  }

  /**
   * One's state.
   *
   * @param name - Its name.
   * @returns Its record, or null when none is kept.
   */
  record_read(name: string): Record | null {
    const file: string = path.join(this.folder_derive(name), 'state.json');
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf-8')) as Record;
  }

  /**
   * Saves one's state.
   *
   * @param record - Its record.
   */
  record_write(record: Record): void {
    file_writeAtomic(path.join(this.folder_derive(record.name), 'state.json'), `${JSON.stringify(record, null, 2)}\n`);
  }

  /**
   * Changes one's state and saves it.
   *
   * @param name - Its name.
   * @param change - What to change.
   * @returns The record as saved.
   * @throws Error - When none is kept.
   */
  record_update(name: string, change: (record: Record) => void): Record {
    const record: Record | null = this.record_read(name);
    if (record === null) throw new Error(`${name}: no such ${RECORD_NOUNS.get(this)?.() ?? 'record'}`);
    change(record);
    this.record_write(record);
    return record;
  }

  /**
   * Writes one of its own files (`plan.json`), whole.
   *
   * @param name - Its name.
   * @param file - The file's name in its folder.
   * @param text - Its content.
   */
  file_write(name: string, file: string, text: string): void {
    file_writeAtomic(path.join(this.folder_derive(name), file), text);
  }

  /**
   * Reads one of its own files.
   *
   * @param name - Its name.
   * @param file - The file's name in its folder.
   * @returns Its content, or null when it is not there.
   */
  file_read(name: string, file: string): string | null {
    const where: string = path.join(this.folder_derive(name), file);
    return fs.existsSync(where) ? fs.readFileSync(where, 'utf-8') : null;
  }
}

/** The things of one kind this daemon declares and builds, on its host. */
export class SpecStore<Spec, Record extends KeptRecord> extends KeptFolders<Record> {
  /**
   * @param root - The folder they live in.
   * @param codec - How their spec is written and read.
   */
  constructor(root: string, protected readonly codec: SpecCodec<Spec>) {
    // The codec's noun, read only when a refusal says it.
    super(root, (): string => codec.noun);
  }

  /**
   * Declares one: writes its spec, and its first state when it has none.
   *
   * @param name - Its name.
   * @param spec - Its spec.
   * @param region - The region a new one is built in.
   * @returns Its record.
   * @throws {Error} When its spec or its state cannot be written; a redeclaration's spec and state are then as
   *   they were.
   */
  declare(name: string, spec: Spec, region: string): Record {
    const folder: string = this.folder_derive(name);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const now: string = new Date().toISOString();
    const kept: Record | null = this.record_read(name);
    const specFile: string = path.join(folder, 'spec.yaml');
    if (kept === null) {
      // A first declaration: its spec, then the state that makes it kept (a folder with no state is no one's).
      file_writeAtomic(specFile, this.codec.render(name, spec));
      const record = { name, created: now, region, declared: now } as Record;
      this.record_write(record);
      return record;
    }
    // A redeclaration keeps its two files a pair: the state first, so a state that cannot be written leaves
    // both as they were; then the spec, and a spec that cannot be written puts the state found back.
    const stateFound: string = fs.readFileSync(path.join(folder, 'state.json'), 'utf-8');
    const record: Record = { ...kept, declared: now };
    this.record_write(record);
    try {
      file_writeAtomic(specFile, this.codec.render(name, spec));
    } catch (error: unknown) {
      file_writeAtomic(path.join(folder, 'state.json'), stateFound);
      throw error;
    }
    return record;
  }

  /**
   * One's spec.
   *
   * @param name - Its name.
   * @returns The spec, or why it does not read, or null when there is no file.
   */
  spec_read(name: string): { spec: Spec } | { error: string } | null {
    const file: string = path.join(this.folder_derive(name), 'spec.yaml');
    if (!fs.existsSync(file)) return null;
    return this.codec.parse(fs.readFileSync(file, 'utf-8'));
  }

  /**
   * Removes one of its own files; one not there is no error.
   *
   * @param name - Its name.
   * @param file - The file's name in its folder.
   */
  file_remove(name: string, file: string): void {
    fs.rmSync(path.join(this.folder_derive(name), file), { force: true });
  }
}
