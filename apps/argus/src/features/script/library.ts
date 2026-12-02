/**
 * @file The library of the script screen (docs/stratus.adoc, D17): the sources and scripts `/scripts` lists, read with where each script's lines stand, OPEN on each, PULL with its receipt (what the last PULL said, with when), and whether what it holds was read since it last changed. Built and held by the screen; reached through its face.
 *
 * Key components:
 * `ScriptLibrary`: the library's reading and body, PULL's receipt.
 *
 * Typical usage:
 * ```ts
 * await this.library.library_read();
 * ```
 *
 * Dependencies: the screen's face (`ScriptFace`), `ls /scripts`, `play --status`.
 *
 * @module
 */
import { path_write } from '@fnndsc/menu';

import type { ScriptFace } from './face.js';
import { LIBRARY_VIEW } from './hooks.js';
import { counts_words, lines_build, scriptName_derive, states_count, type StateCounts } from './model.js';
import { answerListings_extract, type Listed } from '../../calypso/answerModel.js';
import { el } from '../takeover/el.js';
import { section_make, pairs_make } from '../takeover/sections.js';

/** One script the library lists. */
interface LibraryScript {
  readonly path: string;
  readonly source: string;
  readonly name: string;
  counts: StateCounts | null;
}

/** One source the library lists. */
interface LibrarySource {
  readonly name: string;
  readonly repo: string;
  readonly cloned: boolean;
  /** Where its clone stands (`<hash> <date> <subject>`), read from git; null when not said. */
  readonly head: string | null;
}

/**
 * The script screen's library: the sources and scripts `/scripts` holds, each with where its lines stand, and PULL's receipt.
 *
 * @example
 * ```ts
 * protected readonly library: ScriptLibrary = new ScriptLibrary(this.face);
 * ```
 */
export class ScriptLibrary {
  /**
   * Makes the owner over its screen.
   *
   * @param face - What it reads of the screen and does on it.
   */
  constructor(private readonly face: ScriptFace) {}

  /**
   * Notes what a PULL said, with when: its receipt stands in the library until the next PULL.
   *
   * @param at - When, ISO: taken before what it said is read, as the lane always took it.
   * @param said - Its last lines, the empty ones left out.
   *
   * @example
   * ```ts
   * if (line === 'scripts pull') this.library.pulled_note(new Date().toISOString(), this.busyOut.filter((one: string): boolean => one.trim() !== '').slice(-6));
   * ```
   */
  public pulled_note(at: string, said: string[]): void {
    this.pulled = { at, said };
  }

  /**
   * Marks what the library holds as changed since it was read (SAVE wrote into it): it is read again when it is shown; PULL's receipt stays.
   *
   * @example
   * ```ts
   * this.library.stale_mark();
   * ```
   */
  public stale_mark(): void {
    this.libraryRead = false;
  }

  public scripts: LibraryScript[] = [];

  public sources: LibrarySource[] = [];

  public libraryRead: boolean = false;

  /** The last answer of a line that changes only this host's clones (PULL), with when: its receipt stands in the library, not only in the log. */
  public pulled: { at: string; said: string[] } | null = null;

  public async library_read(): Promise<void> {
    const sources: LibrarySource[] = [];
    const scripts: LibraryScript[] = [];
    try {
      const top: Listed[] = answerListings_extract(await this.face.hooks.ask('ls /scripts'));
      const folders: string[] = [];
      for (const item of top[0]?.items ?? []) {
        if (item.type === 'source') sources.push({ name: item.name, repo: (item.title ?? '').split(' ')[0] ?? '', cloned: (item.status ?? '').startsWith('cloned'), head: /^cloned · at (.+)$/.exec(item.status ?? '')?.[1] ?? null });
        folders.push(item.name);
      }
      for (const folder of folders) {
        let listed: Listed[] = [];
        try { listed = answerListings_extract(await this.face.hooks.ask(`ls ${path_write(`/scripts/${folder}`)}`)); } catch { continue; }
        for (const item of listed[0]?.items ?? []) {
          if (item.type !== 'script' && !item.name.endsWith('.mise')) continue;
          scripts.push({ path: `/scripts/${folder}/${item.name}`, source: folder, name: scriptName_derive(item.name), counts: null });
        }
      }
    } catch (error: unknown) {
      this.face.log_add(`ls /scripts: ${error instanceof Error ? error.message : String(error)}`, 'note');
    }
    this.sources = sources;
    this.scripts = scripts;
    this.libraryRead = true;
    this.face.screen_draw();
    for (const script of scripts) {
      const standings = await this.face.status_read(script.path);
      script.counts = standings === null ? null : states_count(lines_build(standings.lines.map((line): string => line.text).join('\n'), standings.lines));
      if (this.face.view === LIBRARY_VIEW) this.face.body_draw();
    }
  }

  public library_make(): HTMLElement[] {
    const scripts: HTMLElement = section_make('SCRIPTS', 'ss-col-wide', `${this.scripts.length} IN THE LIBRARY`);
    if (!this.libraryRead) {
      scripts.append(el('p', 'tdc-prose tdc-quiet', 'reading the library: ls /scripts'));
    } else if (this.scripts.length === 0) {
      scripts.append(el('p', 'tdc-prose', 'No scripts yet. A source is a git repository: scripts add <name> <repo> [--folder <folder>] names one and clones it; /scripts/mine/ is this host\'s own folder.'));
    } else {
      const rows: HTMLElement = el('div', 'ss-scripts');
      for (const script of this.scripts) {
        const row: HTMLElement = el('div', `ss-script${script.path === this.face.path ? ' ss-script-open' : ''}`);
        row.append(el('span', 'ss-script-name', script.name), el('span', 'ss-script-source', script.source.toUpperCase()), el('span', 'ss-script-standing', script.counts === null ? 'READING' : counts_words(script.counts)));
        const open: HTMLButtonElement = el('button', 'tdc-pill tdc-pill-plain', script.path === this.face.path ? 'OPEN · SHOWN' : 'OPEN');
        open.type = 'button';
        open.title = `opens ${script.path} on the rail`;
        open.disabled = this.face.busy !== null;
        open.addEventListener('click', (): void => { this.face.hooks.voice.pill('OPEN'); void this.face.script_open(script.path); });
        row.append(open);
        rows.append(row);
      }
      scripts.append(rows);
    }
    scripts.append(el('p', 'tdc-prose tdc-quiet', 'A script states what should exist. Opening one makes its lines the rail; each wears what play --status read for it, from the host\'s records and never the cloud. A step\'s edits land in a working copy under /scripts/mine/; the way back into a repository is git.'));

    const sources: HTMLElement = section_make('SOURCES', 'ss-col-side', 'GIT REPOSITORIES');
    if (this.sources.length === 0) {
      sources.append(el('p', 'tdc-prose tdc-quiet', this.libraryRead ? 'no sources named (scripts add)' : '…'));
    } else {
      const rows: Array<[string, string]> = this.sources.map((source: LibrarySource): [string, string] => [source.name.toUpperCase(), `${source.repo}${!source.cloned ? ' · NOT CLONED' : source.head !== null ? ` · AT ${source.head}` : ''}`]);
      sources.append(pairs_make(rows));
    }
    const commands: HTMLElement = el('div', 'tdc-commands');
    // loop: ss-pull
    commands.append(this.face.rows.linePill_make('PULL', 'scripts pull', null, 'quiet'), el('span', 'tdc-commands-label', 'FAST-FORWARD EVERY CLONE · THIS HOST\'S CLONES ONLY; NOTHING IN THE CLOUD CHANGES'));
    // What the last PULL did, with when: its receipt, here beside PULL (a-change-is-a-loop, clause 5).
    if (this.pulled !== null) sources.append(pairs_make([[`PULLED · ${this.pulled.at.slice(11, 16)}`, this.pulled.said.length === 0 ? 'nothing said' : this.pulled.said.join(' · ')]]));
    sources.append(commands);
    sources.append(el('p', 'tdc-prose tdc-quiet', 'MINE holds this host\'s working copies, written by SAVE on a step.'));
    return [scripts, sources];
  }
}
