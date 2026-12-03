/**
 * @file Where a question stands. A transient question belongs where the
 * hand is: a verb pressed on a pane asks on that pane; a `path` ask borrows
 * a browser beside the pane that asked, as an errand with a bar of its own;
 * only a question with no pane to stand on goes to the console, which
 * exposes itself to ask it. The console records every exchange either way,
 * so the scrollback stays the whole story of the session.
 *
 * A module of the host: the host hands in its spawn, its births, the
 * replay place, the rooted listing and the console drawer as hooks.
 */
import type { ReplayPlace } from './desktop.js';
import type { HostContext } from './hostContext.js';
import type { LayoutNode } from './layout.js';
import { paneInstance_dispose, type PaneInstance, type PaneKind } from './panes.js';
import type { SurfaceAsk } from '../calypso/client.js';
import type { ArgusTerminal } from '../console/terminal.js';
import { paneAsk_open, type PaneAskRequest } from '../features/ask/paneAsk.js';
import type { FilesPanel } from '../features/files/panel.js';
import { raiseBar_make } from '../features/takeover/raise.js';

/**
 * Stands a question on a pane AND on the console's input line (#826): an
 * operator answers where their hand is. Typed at the prompt, an answer
 * used to run as a command while the pane waited forever. Whichever place
 * answers first wins and the other closes; the console's transcript
 * records the answer either way (a secret masked). When the console is
 * already asking something of its own, the pane alone asks and the
 * console notes it. Withdrawn by its asker, it closes its own bar and frees
 * the console's line when it holds it; no other question is touched.
 *
 * @param terminal - The console.
 * @param mount - Where the question stands.
 * @param request - The question.
 * @param withdrawn - Aborted when its asker no longer wants the answer.
 * @returns The answer, or null when abandoned or withdrawn.
 */
export async function question_stand(terminal: ArgusTerminal, mount: HTMLElement, request: PaneAskRequest, withdrawn?: AbortSignal): Promise<string | null> {
  const bar: AbortController = new AbortController();
  withdrawn?.addEventListener('abort', (): void => { bar.abort(); }, { once: true });
  if (terminal.ask_isOpen()) {
    const noted: (answer: string | null) => void = terminal.ask_note(request.message);
    const answer: string | null = await paneAsk_open(mount, request, bar.signal);
    noted(request.kind === 'secret' && answer !== null ? '••••••' : answer);
    return answer;
  }
  let consoleHeld: boolean = true;
  const console_free = (answer: string | null): void => {
    if (!consoleHeld) return;
    consoleHeld = false;
    terminal.ask_settle(answer);
  };
  withdrawn?.addEventListener('abort', (): void => { console_free(null); }, { once: true });
  const onPane: Promise<{ from: 'pane'; answer: string | null }> = paneAsk_open(mount, request, bar.signal).then((answer: string | null) => ({ from: 'pane' as const, answer }));
  const onConsole: Promise<{ from: 'console'; answer: string | null }> = terminal.ask_open({
    message: request.message,
    // The console has no pills: a choice is typed there, by name.
    kind: request.kind === 'choose' ? 'text' : request.kind,
    focus: false,
    ...(request.suggest === undefined ? {} : { suggest: request.suggest }),
  }).then((answer: string | null) => { consoleHeld = false; return { from: 'console' as const, answer }; });
  const first = await Promise.race([onPane, onConsole]);
  // The other place closes: this question's own bar goes, or the console
  // records the pane's answer and frees its line. The loser's own resolution is ignored.
  if (first.from === 'console') bar.abort();
  else console_free(first.answer);
  return first.answer;
}

/** What the asks need of the host. */
export interface AskHooks {
  instance_spawn: (kind: PaneKind, inheritFrom?: string) => PaneInstance;
  birth_record: (childId: string, parent: string, dir: 'row' | 'col', before: boolean) => void;
  replayPlace_get: () => ReplayPlace | null;
  rootedListing_show: (id: string, panel: FilesPanel, path: string) => void;
  /** Opens the console drawer: a closed console is a question nobody can see. */
  console_expose: () => void;
  /**
   * A question with no pane to stand on, when the console is a terminal: a
   * sheet over the stage (the terminal's chell did not ask it). Null when the
   * transcript is the console, which asks it as before.
   */
  questionSheet_ask?: (request: PaneAskRequest) => Promise<string | null> | null;
}

/** The ask verbs a wired host has. */
export interface Asks {
  /** A pane on stage where an errand or the band's work lands: the focused one if it is on stage, else the first leaf. */
  errandHost_find: () => string | null;
  /** The question a `path` ask puts on stage, as an errand beside the host pane. */
  errand_open: (request: SurfaceAsk) => Promise<string | null>;
  /**
   * Abandons the errand on stage, when there is one.
   *
   * @returns Whether one stood.
   */
  errand_abandon: () => boolean;
  /** Runs a row's or a field's verb as the visible command it is, and remembers which pane pressed it. */
  verbLine_run: (id: string, line: string) => void;
  /** The pane whose pressed verb is running a line, taken once: a later question never inherits a stale pane. */
  askingPane_take: () => string | null;
  /** Puts a question on the pane that provoked it, or on the console when the pane is not on stage. */
  askOnPane_await: (id: string, request: PaneAskRequest) => Promise<string | null>;
}

/**
 * The pane an errand opens beside: the focused pane when it is on stage, else the first on stage.
 *
 * @param context - The layout.
 * @returns The pane's id, or null when nothing is on stage.
 */
function errandHost_locate(context: Pick<HostContext, 'layout'>): string | null {
  const { layout } = context;
  const tree: LayoutNode | null = layout.tree_get();
  if (tree === null) return null;
  const leaves: string[] = [];
  const walk = (node: LayoutNode): void => {
    if ('pane' in node) { leaves.push(node.pane); return; }
    walk(node.first);
    walk(node.second);
  };
  walk(tree);
  const focused: string | null = layout.focused_get();
  if (focused !== null && leaves.includes(focused)) return focused;
  return leaves[0] ?? null;
}

/** An errand bar's two working parts. */
interface ErrandBar {
  /** The composed path, editable. */
  field: HTMLInputElement;
  /** The one verb that commits. */
  commit: HTMLButtonElement;
}

/**
 * An errand's bar across the top of its browser: the question as a caption, the composed path as an editable field,
 * and the one verb that commits.
 *
 * @param body - The browser's body, the bar put first in it.
 * @param request - The question.
 * @returns The field and the commit.
 */
function errandBar_make(body: HTMLElement, request: SurfaceAsk): ErrandBar {
  const bar: HTMLElement = document.createElement('div');
  bar.className = 'errand-bar';
  body.insertBefore(bar, body.firstChild);
  const caption: HTMLElement = document.createElement('span');
  caption.className = 'errand-caption';
  caption.textContent = request.message.trim();
  const field: HTMLInputElement = document.createElement('input');
  field.className = 'errand-path';
  field.spellcheck = false;
  const commit: HTMLButtonElement = document.createElement('button');
  commit.className = 'pacs-capsule errand-commit';
  commit.textContent = request.commit ?? 'USE THIS';
  // The path typed IS the answer, whole: the command that asked makes the
  // holding folder itself and says so, or refuses by name, as a terminal
  // does; a browser's own frame still carries MKDIR.
  bar.append(caption, field, commit);

  return { field, commit };
}

/**
 * A question on a pane: on the pane when it is on stage; on the question sheet, or the console exposed, when it is not.
 *
 * @param context - The pane registry and the console.
 * @param hooks - The sheet and how the console is exposed.
 * @param id - The pane.
 * @param request - The question.
 * @returns The answer; null when it was abandoned.
 */
async function paneQuestion_ask(context: Pick<HostContext, 'paneInstance_get' | 'terminal'>, hooks: AskHooks, id: string, request: PaneAskRequest): Promise<string | null> {
  const { terminal } = context;
  const paneInstance_get: HostContext['paneInstance_get'] = context.paneInstance_get;
  const mount: HTMLElement | undefined = paneInstance_get(id)?.mount;
  // A pane that is not on stage cannot carry a question; the console can,
  // and it exposes itself to do it.
  if (mount === undefined) {
    const sheeted: Promise<string | null> | null = hooks.questionSheet_ask?.(request) ?? null;
    if (sheeted !== null) return sheeted;
    hooks.console_expose();
    return terminal.ask_open({
      message: request.message,
      kind: request.kind === 'choose' ? 'text' : request.kind,
      ...(request.suggest === undefined ? {} : { suggest: request.suggest }),
    });
  }
  return question_stand(terminal, mount, request);
}

/**
 * Wires the asks to a host.
 *
 * @param context - The layout, the panels, the pane mounts and the console.
 * @param hooks - The host's spawn, births, replay place, listing and drawer.
 * @returns The ask verbs.
 */
export function asks_wire(context: Pick<HostContext, 'layout' | 'panels' | 'paneInstance_get' | 'terminal'>, hooks: AskHooks): Asks {
  const { panels } = context;
  let errandClose: (() => void) | null = null;
  /**
   * The pane whose pressed verb is running a line. A verb lowers to a
   * command, and the command may have a question of its own — `rm -i`
   * asks before it removes. That question belongs where the press was.
   */
  let askingPane: string | null = null;

  const errandHost_find = (): string | null => errandHost_locate(context);

  /**
   * An ask is never a box: it borrows the instrument that already shows the
   * space being asked about. A location wants a browser, so one opens
   * beside the pane that asked — a NEW one, since hijacking the operator's
   * own browser would lose their place — anchored where the ask said, and
   * it closes when the errand ends either way. The errand's controls ride a
   * bar of their own across the top of the pane: the question as a caption,
   * the composed path as an editable field, and one verb that commits.
   */
  const errand_open = async (request: SurfaceAsk): Promise<string | null> => {
    const { layout, terminal } = context;
    // Beside a pane that is actually on stage: focus outlives a preset
    // change, and splitting beside a pane not in the tree fails silently —
    // an errand that never opens and a question nobody is asked.
    const host: string | null = errandHost_find();
    if (host === null) return null;
    const spawned: PaneInstance = hooks.instance_spawn('files');
    const place: ReplayPlace | null = hooks.replayPlace_get();
    if (!layout.leaf_split(host, place?.dir ?? 'col', spawned.id, place?.before ?? false)) {
      paneInstance_dispose(spawned.id);
      layout.mount_remove(spawned.id);
      return null;
    }
    hooks.birth_record(spawned.id, host, place?.dir ?? 'col', place?.before ?? false);
    const panel: FilesPanel | undefined = panels.get('files', spawned.id);
    const anchor: string = request.path?.anchor ?? '~';
    if (panel !== undefined) hooks.rootedListing_show(spawned.id, panel, anchor);

    const body: HTMLElement | null = spawned.mount.querySelector<HTMLElement>('.files-body');
    if (body === null) {
      paneInstance_dispose(spawned.id);
      layout.mount_remove(spawned.id);
      return null;
    }
    const { field, commit } = errandBar_make(body, request);

    /** Composes the answer from where the browser stands. */
    const path_compose = (): void => {
      const here: string = panel?.path_current() ?? anchor;
      const suggest: string | undefined = request.path?.suggest;
      field.value = request.path?.wantsDirectory === true || suggest === undefined
        ? here
        : `${here.replace(/\/$/, '')}/${suggest}`;
    };
    path_compose();
    // Walking the browser re-composes, so the field always names where the
    // operator is standing — until they edit it, which is their last word.
    let edited: boolean = false;
    field.addEventListener('input', (): void => { edited = true; });
    const walked = (): void => { if (!edited) path_compose(); };
    spawned.mount.addEventListener('click', walked);

    terminal.question_set(true);
    return new Promise((resolve: (answer: string | null) => void): void => {
      const settle = (answer: string | null): void => {
        spawned.mount.removeEventListener('click', walked);
        terminal.question_set(false);
        errandClose = null;
        layout.leaf_close(spawned.id);
        paneInstance_dispose(spawned.id);
        layout.mount_remove(spawned.id);
        resolve(answer);
      };
      errandClose = (): void => settle(null);
      commit.addEventListener('click', (): void => settle(field.value.trim() === '' ? null : field.value.trim()));
      field.addEventListener('keydown', (event: KeyboardEvent): void => {
        if (event.key === 'Enter') settle(field.value.trim() === '' ? null : field.value.trim());
      });
    });
  };

  const errand_abandon = (): boolean => {
    if (errandClose === null) return false;
    errandClose();
    return true;
  };

  const verbLine_run = (id: string, line: string): void => {
    askingPane = id;
    context.terminal.line_run(line);
  };

  const askingPane_take = (): string | null => {
    const provoker: string | null = askingPane;
    askingPane = null;
    return provoker;
  };

  const askOnPane_await = (id: string, request: PaneAskRequest): Promise<string | null> => paneQuestion_ask(context, hooks, id, request);

  return { errandHost_find, errand_open, errand_abandon, verbLine_run, askingPane_take, askOnPane_await };
}

/** A sheet standing, and how it is settled as cancelled when another takes its place. */
interface StandingSheet {
  /** The sheet. */
  readonly sheet: HTMLElement;
  /** Settles it as cancelled, its own clean-up run first. */
  readonly sheet_cancel: () => void;
}

/** A sheet stood over the stage: the element, and how it was settled. */
export interface StageSheet {
  /** The sheet, filled and on the page. */
  readonly sheet: HTMLElement;
  /** The answer it settled with; null when it was closed or displaced. */
  readonly answer: Promise<string | null>;
}

/** The one sheet standing over the stage, if one is. */
let standing: StandingSheet | null = null;

/**
 * Stands a sheet over the stage (a question, the share sheet, a received
 * view). One standing before it is settled as cancelled (its own clean-up
 * run) and removed; this one settles once, whichever comes first: its answer
 * or its displacement.
 *
 * @param className - The sheet's own classes beside `share-sheet`.
 * @param fill - Fills the sheet and answers through `settle`; returns what to undo if it is displaced.
 * @returns The sheet, and its answer (null when it was closed or displaced).
 *
 * @example
 * ```ts
 * const { answer } = stageSheet_stand('question-sheet raise-sheet', (sheet, settle) => { sheet.append(bar); return (): void => undefined; });
 * ```
 */
export function stageSheet_stand(className: string, fill: (sheet: HTMLElement, settle: (value: string | null) => void) => () => void): StageSheet {
  standing?.sheet_cancel();
  const sheet: HTMLElement = document.createElement('div');
  sheet.className = `share-sheet ${className}`.trim();
  sheet.setAttribute('role', 'dialog');
  document.body.appendChild(sheet);
  const answer: Promise<string | null> = new Promise((resolve: (value: string | null) => void): void => {
    let settled: boolean = false;
    let displaced_undo: () => void = (): void => undefined;
    const sheet_settle = (value: string | null): void => {
      if (settled) return;
      settled = true;
      if (standing?.sheet === sheet) standing = null;
      sheet.remove();
      resolve(value);
    };
    standing = { sheet, sheet_cancel: (): void => { displaced_undo(); sheet_settle(null); } };
    displaced_undo = fill(sheet, sheet_settle);
  });
  return { sheet, answer };
}

/**
 * The session's question on a sheet, for the terminal console (whose
 * transcript is hidden): answered on the sheet, or at the console.
 *
 * @param terminal - The transcript, which records the exchange.
 * @param request - The question.
 * @returns The answer; null when abandoned or displaced.
 *
 * @example
 * ```ts
 * const answer: string | null = await sessionSheet_ask(terminal, { kind: 'confirm', message: 'Go on?' });
 * ```
 */
export function sessionSheet_ask(terminal: ArgusTerminal, request: PaneAskRequest): Promise<string | null> {
  return stageSheet_stand('question-sheet', (sheet: HTMLElement, settle: (value: string | null) => void): () => void => {
    const head: HTMLElement = document.createElement('div');
    head.className = 'share-head';
    head.textContent = 'THE SESSION ASKS';
    sheet.appendChild(head);
    const withdrawn: AbortController = new AbortController();
    void question_stand(terminal, sheet, request, withdrawn.signal).then(settle);
    // Displaced: its own question is withdrawn (its bar, and the console's line when it holds it); no other is touched.
    return (): void => { withdrawn.abort(); };
  }).answer;
}

/**
 * The page's door on a sheet: its own words and field.
 *
 * @param line - The line the session is raised for.
 * @returns The password; `''` for CANCEL; null when displaced.
 *
 * @example
 * ```ts
 * const password: string | null = await raiseSheet_ask('vm build store');
 * ```
 */
export function raiseSheet_ask(line: string): Promise<string | null> {
  return stageSheet_stand('question-sheet raise-sheet', (sheet: HTMLElement, settle: (value: string | null) => void): () => void => {
    sheet.appendChild(raiseBar_make(line, settle, (): void => undefined, (): void => undefined));
    return (): void => undefined;
  }).answer;
}
