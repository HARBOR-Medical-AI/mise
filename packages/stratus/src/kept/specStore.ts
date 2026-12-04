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
 * - file_writeAtomic: a file written whole or not at all, owner-only.
 *
 * Typical usage:
 * ```ts
 * const nets: NetStore = new NetStore(netsRoot_derive());
 * nets.record_update('scratch', (record: NetRecord): void => { record.declared = now; });
 * ```
 *
 * Dependencies: the host's file system.
 *
 * @module
 */
import * as fs from 'fs';
import * as path from 'path';

import { z } from 'zod';

import { json_read, ReadRefusal } from '../read.js';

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
 * Writes a file whole or not at all, readable by its owner only.
 *
 * @param file - Where.
 * @param text - What.
 */
export function file_writeAtomic(file: string, text: string): void {
  const temporary: string = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, text, { mode: 0o600 });
  fs.renameSync(temporary, file);
}

/**
 * Each store's noun for its refusals, read only when one is made. Held beside
 * the store rather than on it: a store's type is its public members alone, so
 * an object holding them is a store (`ClusterStore` is taken by its shape).
 */
const RECORD_NOUNS: WeakMap<object, () => string> = new WeakMap();

/**
 * What every kept record's `state.json` must read as: what it keeps, when it
 * was made, where, when last declared. The rest is the store's, kept.
 */
export const keptRecordSchema = z.looseObject({
  name: z.string(),
  created: z.string(),
  region: z.string(),
  declared: z.string().optional(),
});

/**
 * The folders a daemon keeps one kind of thing in, on its host: one folder
 * per name, its record in `state.json` written whole and owner-only, its own
 * files beside it. A change to a record not kept is refused in the kind's noun.
 */
export abstract class KeptFolders<Record extends { name: string }> {
  /**
   * @param root - The folder they live in.
   * @param recordNoun - What is kept, in a word (`cluster`, `network`), for the refusals; read only when one is made.
   * @param recordSchema - What its `state.json` must read as: every field the store reads, by type; the rest kept.
   */
  constructor(readonly root: string, recordNoun: () => string, readonly recordSchema: z.ZodType<Record>) {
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
   * @throws {ReadRefusal} When its `state.json` does not read as the store's record, or names another: refused by the file, never quoted.
   */
  record_read(name: string): Record | null {
    const file: string = path.join(this.folder_derive(name), 'state.json');
    if (!fs.existsSync(file)) return null;
    // Read by shape: a state that does not read is refused by its file, not failing later as `undefined`.
    const record: Record = json_read(fs.readFileSync(file, 'utf-8'), this.recordSchema, file);
    // A record naming another would be written back to that other's folder.
    if (record.name !== name) throw new ReadRefusal(file, 'name: names another');
    return record;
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
   * @param recordSchema - What a record's `state.json` must read as.
   */
  constructor(root: string, protected readonly codec: SpecCodec<Spec>, recordSchema: z.ZodType<Record>) {
    // The codec's noun, read only when a refusal says it.
    super(root, (): string => codec.noun, recordSchema);
  }

  /**
   * Declares one: writes its spec, and its first state when it has none.
   *
   * @param name - Its name.
   * @param spec - Its spec.
   * @param region - The region a new one is built in.
   * @returns Its record.
   * @throws {ReadRefusal} When its kept record does not read; its spec is then left as it was.
   */
  declare(name: string, spec: Spec, region: string): Record {
    // The kept record is read first: one that does not read refuses the declaration before its spec is replaced.
    const kept: Record | null = this.record_read(name);
    const folder: string = this.folder_derive(name);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    file_writeAtomic(path.join(folder, 'spec.yaml'), this.codec.render(name, spec));
    const now: string = new Date().toISOString();
    if (kept !== null) return this.record_update(name, (current: Record): void => { current.declared = now; });
    const record = { name, created: now, region, declared: now } as Record;
    this.record_write(record);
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
