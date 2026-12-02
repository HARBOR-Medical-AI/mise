/**
 * @file The script screen, as the host wires it: the takeover `scripts`
 * opens in a stratus session over the library, or over one script, given
 * back on LEAVE (docs/stratus.adoc, D17).
 *
 * `scripts` typed at either console, or the SCRIPTS tile, opens the library;
 * `scripts open <path>` and a row on the tile open a script on the rail. The
 * screen asks `play <script> --status`, `vm limits`, `vm cost` and `ls`
 * quietly, for their models, and runs the lines its forms send as the
 * operator's own; while one runs, its output prints to the screen's log and
 * the session's questions stand on its strip. Under about 1250 px the screen
 * does not take over and says so; the line runs as text.
 *
 * A module of the host, shaped as the TD controller's.
 */
import { path_write } from '@fnndsc/menu';

import { narrowAnswer_join, narrowFailure_join, narrowSaid_compose, ScreenHost, type ScreenHostContext } from './screenHost.js';
import { CONTROLLER_MIN_WIDTH } from './tdController.js';
import type { ExecuteOutcome, SurfaceAsk } from '../calypso/client.js';
import { ScriptScreen } from '../features/script/screen.js';

/** The script screen's verbs a wired host has. */
export interface ScriptScreenModule {
  /** Opens the screen on the library (`''`) or a script; answers what happened, for the console. */
  open: (path: string) => Promise<string>;
  /** Whether the screen is up. */
  active_is: () => boolean;
  /** Whether the line of this id is one this screen sent and still waits on. */
  line_owns: (id: string) => boolean;
  /** Whether a line of the screen's own is running (its output and questions are the screen's). */
  running_is: () => boolean;
  /** A question the session put to this surface, while one of the screen's lines runs. */
  ask: (request: SurfaceAsk) => Promise<string | null>;
  /** A live output chunk, while one of the screen's lines runs. */
  output_take: (chunk: string) => void;
  /** A task of the session ended: the screen, when up, reads its script's standing again. */
  task_ended: () => void;
  /** The door's answer changed (the session was raised): the screen, when up, draws it. */
  mode_refresh: () => void;
}

/**
 * Wires the screen to a host: one host of its own (app/screenHost.ts), its
 * Esc, and the verbs the page calls.
 *
 * @param context - The client, read when needed.
 * @returns The screen's verbs.
 *
 * @example
 * ```ts
 * const scriptScreen: ScriptScreenModule = scriptScreen_wire(context);
 * ```
 */
export function scriptScreen_wire(context: ScreenHostContext): ScriptScreenModule {
  const host: ScreenHost<ScriptScreen> = new ScreenHost<ScriptScreen>(context, 'scripts');
  (window as unknown as { __argusScript?: unknown }).__argusScript = {
    view: (): string | null => host.screen?.view_get() ?? null,
    path: (): string | null => host.screen?.path_get() ?? null,
    steps: (): unknown => host.screen?.steps_get() ?? null,
    asking: (): boolean => host.screen?.asking_is() ?? false,
  };

  // Esc gives the screen back, ahead of every other Esc listener; a question on the strip is declined first.
  host.escape_install();

  const open = async (path: string): Promise<string> => {
    if (window.innerWidth < CONTROLLER_MIN_WIDTH) {
      const said: string = narrowSaid_compose('scripts', 'the screen', 'display', CONTROLLER_MIN_WIDTH, window.innerWidth);
      try {
        const answer: ExecuteOutcome = await context.client.line_execute(path === '' ? 'scripts' : `play ${path_write(path)} --status`, { silent: true, observe: false });
        return narrowAnswer_join(said, answer);
      } catch (error: unknown) {
        return narrowFailure_join(said, error);
      }
    }
    if (host.screen !== null) {
      void host.screen.open(path);
      return `scripts: the screen is up${path === '' ? '' : `, on ${path}`}`;
    }
    host.titleBefore = document.title;
    const opened: ScriptScreen = new ScriptScreen(host.hooks_make());
    host.screen_mount(opened, 'script');
    void opened.open(path).then((): void => {
      // A question the screen's line asked while the screen was away stands on the strip again, over its seat (a-change-is-a-loop, clauses 4 and 6).
      host.heldAsk_restore(opened);
    });
    return `scripts: the script screen takes the display${path === '' ? ', on the library' : ` on ${path}`} (Esc or LEAVE gives it back)`;
  };

  return {
    open,
    active_is: (): boolean => host.screen !== null,
    // A line this screen sent and still waits on is its own, whether the screen is showing or was left.
    line_owns: (id: string): boolean => host.line_owns(id),
    // The screen's line runs on after the screen is left: its question is the screen's still, held until it opens again.
    running_is: (): boolean => host.running_is(),
    ask: (request: SurfaceAsk): Promise<string | null> => host.ask_route(request),
    output_take: (chunk: string): void => { host.screen?.output_take(chunk); },
    task_ended: (): void => { host.screen?.taskEnded_take(); },
    mode_refresh: (): void => { host.screen?.mode_refresh(); },
  };
}
