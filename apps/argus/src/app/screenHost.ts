/**
 * @file The host a script screen takes the display under, shared by the
 * script screen's wire and the VM controller's (app/scriptScreen.ts,
 * app/vmController.ts): the screen up, the line it sent and still waits on,
 * the screen's questions kept as they arrived, edits left unsaved, and how
 * the screen is made, shown, left and given back. Each wire makes one host
 * of its own: one line in flight, one keeper of questions, one draft per
 * wire, never shared between them. What differs stays the wire's: its
 * words, its opens, what it tells the language, its probe for the smoke
 * suite.
 *
 * Key components:
 * - `ScreenHost`: the screen up and what it is waiting on; its hooks, its close, its verbs.
 * - `narrowSaid_compose`, `narrowAnswer_join`, `narrowFailure_join`: a narrow display's line run as text, in each wire's own words.
 *
 * Typical usage:
 * ```ts
 * const host: ScreenHost<VmScreen> = new ScreenHost<VmScreen>(context, 'vm');
 * host.escape_install();
 * ```
 *
 * Dependencies: the client (through the host context), the voice, the line-run rules (app/lineRun.ts).
 *
 * @module
 */
import type { HostContext } from './hostContext.js';
import { askAbout_read, AskKeeper, flight_owns, runEnd_read, type HeldAsk, type LineInFlight } from './lineRun.js';
import type { ExecuteOutcome, SurfaceAsk } from '../calypso/client.js';
import type { ScriptDraft, ScriptHooks } from '../features/script/hooks.js';
import type { RunEnd } from '../features/script/model.js';
import type { ScriptScreen } from '../features/script/screen.js';
import { synthVoice } from '../lcars/synth.js';

/** How long a screen left with a line in flight keeps that line's question for itself. */
const LEFT_LINE_MS: number = 30 * 60 * 1000;

/** What of the host context a script screen's host reads. */
export type ScreenHostContext = Pick<HostContext, 'client' | 'manage_is' | 'elevation_is' | 'elevate_ask' | 'terminal'>;

/**
 * What a narrow display says before the line's text: which screen, and why it does not take the display.
 *
 * @param noun - The wire's word (`vm`, `scripts`, `cluster`).
 * @param what - The screen, as the wire names it (`the controller`, `the screen`).
 * @param surface - What is too narrow (`display`, `screen`).
 * @param min - The width it needs.
 * @param width - The width it has.
 * @returns The sentence.
 *
 * @example
 * ```ts
 * const said: string = narrowSaid_compose('vm', 'the controller', 'display', CONTROLLER_MIN_WIDTH, window.innerWidth);
 * ```
 */
export function narrowSaid_compose(noun: string, what: string, surface: string, min: number, width: number): string {
  return `${noun}: ${what} needs a ${surface} at least ${min} px wide; this one is ${width}, so the line runs as text`;
}

/**
 * The sentence, then what the line answered, every envelope's text and error trimmed.
 *
 * @param said - The sentence.
 * @param answer - The line's answer.
 * @returns The text, a line each.
 *
 * @example
 * ```ts
 * return narrowAnswer_join(said, await context.client.line_execute('vm status', { silent: true, observe: false }));
 * ```
 */
export function narrowAnswer_join(said: string, answer: ExecuteOutcome): string {
  return [said, ...answer.envelopes.map((envelope) => `${envelope.rendered ?? ''}${envelope.renderedErr ?? ''}`.trimEnd())].join('\n');
}

/**
 * The sentence, then why the line could not run.
 *
 * @param said - The sentence.
 * @param error - What was thrown.
 * @returns The text.
 *
 * @example
 * ```ts
 * return narrowFailure_join(said, error);
 * ```
 */
export function narrowFailure_join(said: string, error: unknown): string {
  return `${said}\n${error instanceof Error ? error.message : String(error)}`;
}

/**
 * Esc gives a takeover back, ahead of every other Esc listener: one layer at a time, a gutter sent away comes back
 * first, the next Esc gives the screen back.
 *
 * @param screen_get - The screen up, or null.
 * @param close - Gives the screen back.
 *
 * @example
 * ```ts
 * takeoverEscape_install((): TdController | null => this.controller, (): void => { this.controller_close(); });
 * ```
 */
export function takeoverEscape_install(screen_get: () => { frame_restore: () => boolean } | null, close: () => void): void {
  window.addEventListener('keydown', (event: KeyboardEvent): void => {
    const screen: { frame_restore: () => boolean } | null = screen_get();
    if (screen === null || event.key !== 'Escape') return;
    event.stopImmediatePropagation();
    event.preventDefault();
    // One layer at a time: a gutter sent away comes back first; the next Esc gives the screen back.
    if (screen.frame_restore()) return;
    close();
  }, true);
}

/**
 * A takeover given back: the body's mark taken off, the tab's title as it was, the close cue.
 *
 * @param titleBefore - The tab's title before the takeover took it.
 *
 * @example
 * ```ts
 * takeover_release(this.titleBefore);
 * ```
 */
export function takeover_release(titleBefore: string): void {
  delete document.body.dataset['takeover'];
  document.title = titleBefore;
  synthVoice.cue_play('close');
}

/**
 * The screen up under a wire, the line it sent and still waits on, its questions and its unsaved edits.
 *
 * @example
 * ```ts
 * const host: ScreenHost<VmScreen> = new ScreenHost<VmScreen>(context, 'vm');
 * ```
 */
export class ScreenHost<S extends ScriptScreen> {
  /** The screen up, or null. */
  public screen: S | null = null;
  /** Whether a line of the screen's own runs. */
  public lineRunning: boolean = false;
  /** The tab's title before the screen took it. */
  public titleBefore: string = document.title;
  /** The line the screen sent and is waiting on, with the id the client gave it; null when none runs. */
  public flight: LineInFlight | null = null;
  /** Until when a question is the left screen's: it was left with a line in flight, whose question waits for it to open again (a bound, so a forgotten screen never holds the console's questions). */
  public leftWithLine: number = 0;
  /** The screen's questions, kept as they arrived: the one standing, and the one held while the screen is away (abandoned past a bound, so a forgotten screen never holds the session). */
  public readonly asks: AskKeeper = new AskKeeper(LEFT_LINE_MS);
  /** Edits not saved when the screen was left, offered to it when it opens again. */
  public draft: ScriptDraft | null = null;

  /**
   * Makes the host of one wire.
   *
   * @param context - The client, the door's answer and the console, read when needed.
   * @param noun - The wire's word, which its console notes begin with (`vm`, `scripts`).
   */
  constructor(private readonly context: ScreenHostContext, private readonly noun: string) {}

  /**
   * Gives the display back: a line in flight keeps its question for the screen, a question standing is carried, edits not saved are kept and said.
   *
   * @example
   * ```ts
   * leave: (): void => { host.screen_close(); },
   * ```
   */
  public screen_close(): void {
    const screen: S | null = this.screen;
    if (screen === null) return;
    // Left with a line in flight: its question, if it asks one before the line ends, is this screen's to show when it opens again.
    this.leftWithLine = this.lineRunning || screen.following_is() ? Date.now() + LEFT_LINE_MS : 0;
    // A step that runs as a task goes on without the screen: leaving stops following it, never the task.
    if (screen.following_is()) this.context.client.stop_send();
    // A question standing on the strip is carried, not answered: it stands again when the screen opens (a-change-is-a-loop, clause 6).
    const standing = screen.ask_detach();
    // Kept as it arrived (its line's id, what it is for and about): whose it is, is judged again when the screen opens.
    if (standing !== null) this.asks.standing_keep({ message: standing.message, kind: standing.kind }, standing.resolve);
    // Edits not saved are kept, never dropped silently: they stand again when the script opens (a-change-is-a-loop, clause 6d).
    this.draft = screen.draft_detach();
    if (this.draft !== null) this.context.terminal.line_note(`${this.noun}: ${this.draft.path}: ${this.draft.edits === 1 ? 'an edit' : `${this.draft.edits} edits`} not saved, kept: they stand again when it opens, until SAVE`);
    screen.dispose();
    screen.root.remove();
    this.screen = null;
    takeover_release(this.titleBefore);
  }

  /**
   * Esc gives the screen back, ahead of every other Esc listener: one layer at a time, a gutter sent away first.
   *
   * @example
   * ```ts
   * host.escape_install();
   * ```
   */
  public escape_install(): void {
    takeoverEscape_install((): S | null => this.screen, (): void => { this.screen_close(); });
  }

  /**
   * The screen's hooks: its lines run as the operator's, the id the client gives each kept while it runs; its quiet asks; the door; the voice.
   *
   * @returns The hooks.
   *
   * @example
   * ```ts
   * const opened: VmScreen = new VmScreen(host.hooks_make());
   * ```
   */
  public hooks_make(): ScriptHooks {
    const context: ScreenHostContext = this.context;
    const screen_leave = (): void => { this.screen_close(); };
    return {
      run: async (line: string): Promise<RunEnd> => {
        this.lineRunning = true;
        let mine: LineInFlight | null = null;
        try {
          // The operator's own line, never instrument traffic: the session may ask its questions; the id the client gives the line is kept while it runs.
          const outcome: ExecuteOutcome = await context.client.line_execute(line, { operator: true, line_sent: (id: string): void => { mine = { id, line }; this.flight = mine; } });
          // An answer the session refused stops what was to follow it (BUILD after its DECLARE).
          return runEnd_read(outcome);
        } finally {
          this.lineRunning = false;
          // Ended: nothing that arrives for it afterwards is this screen's to act on.
          if (this.flight === mine) this.flight = null;
        }
      },
      ask: (line: string): Promise<ExecuteOutcome> => context.client.line_execute(line, { silent: true, observe: false }),
      stop: (): void => context.client.stop_send(),
      leave: screen_leave,
      manage_is: (): boolean | null => context.manage_is(),
      elevate_ask: context.elevation_is() ? (line: string): Promise<boolean> => context.elevate_ask(line) : null,
      voice: { pill: (label: string): void => synthVoice.pill_play(label), cue: (cue: string): void => synthVoice.cue_play(cue) },
    };
  }

  /**
   * Puts a screen just made up: edits kept from before offered to it, made, then shown, so it is whole before anything of it is drawn.
   *
   * @param opened - The screen.
   * @param takeover - The body's takeover mark (`script`, `vm`).
   *
   * @example
   * ```ts
   * host.screen_mount(opened, 'vm');
   * ```
   */
  public screen_mount(opened: S, takeover: string): void {
    if (this.draft !== null) { opened.draft_offer(this.draft); this.draft = null; }
    this.screen = opened;
    document.body.append(opened.root);
    // Made, then shown: the screen is whole before anything of it is drawn.
    opened.screen_show();
    document.body.dataset['takeover'] = takeover;
    synthVoice.preload();
    synthVoice.cue_play('open');
  }

  /**
   * Once a screen's first open ends: a question its line asked while it was away stands on the strip again, judged against the line in flight now (a-change-is-a-loop, clauses 4 and 6).
   *
   * @param opened - The screen that opened.
   *
   * @example
   * ```ts
   * void opened.open(path).then((): void => { host.heldAsk_restore(opened); });
   * ```
   */
  public heldAsk_restore(opened: S): void {
    const waiting: HeldAsk | null = this.screen === opened ? this.asks.held_take() : null;
    this.leftWithLine = 0;
    // Read against the line in flight now: a question whose line has ended, or runs again under a new id, is not the screen's own.
    if (waiting !== null) void opened.ask_take(waiting.request.message, waiting.request.kind, askAbout_read(waiting.request, this.flight)).finally((): void => { this.asks.standing_clear(waiting.request); }).then(waiting.answer_take);
  }

  /**
   * Whether the line of this id is one this screen sent and still waits on, whether the screen is showing or was left.
   *
   * @param id - The line's id.
   * @returns Whether it is the screen's.
   *
   * @example
   * ```ts
   * if (host.line_owns(id)) screen.step_take(step);
   * ```
   */
  public line_owns(id: string): boolean {
    return flight_owns(this.flight, id);
  }

  /**
   * Whether the screen's line runs: it runs on after the screen is left, its question still the screen's, held until it opens again.
   *
   * @returns Whether it runs.
   *
   * @example
   * ```ts
   * running_is: (): boolean => host.running_is(),
   * ```
   */
  public running_is(): boolean {
    return this.lineRunning || Date.now() < this.leftWithLine;
  }

  /**
   * A question the session put to this surface: standing on the screen when it is up, held for it while it is away.
   *
   * @param request - The question.
   * @returns The answer.
   *
   * @example
   * ```ts
   * ask: (request: SurfaceAsk): Promise<string | null> => host.ask_route(request),
   * ```
   */
  public ask_route(request: SurfaceAsk): Promise<string | null> {
    const screen: S | null = this.screen;
    if (screen !== null) {
      this.asks.standing_note(request);
      return screen.ask_take(request.message, request.kind, askAbout_read(request, this.flight)).finally((): void => { this.asks.standing_clear(request); });
    }
    return new Promise((resolve: (value: string | null) => void): void => { this.asks.held_keep({ request, answer_take: (value: string | null): void => { resolve(value); } }); });
  }
}
