/**
 * @file The trek bridge, as the host wires it: a program that takes the
 * screen and gives it back.
 *
 * `trek` typed at the transcript console, or on the command line of either
 * console (the ARGUS language's `trek` subject), opens the bridge over ARGUS
 * and runs the session's `trek` as the operator's own command. While it runs, the command's questions, output and typed
 * events come here instead of the console; when it ends, ARGUS is given back.
 * Esc asks whether to leave; leaving abandons the engine's open question,
 * which the engine reads as end of input and ends the game as the C does.
 *
 * A module of the host, shaped as the GAMES pane's: the host hands in its
 * context and reads the bridge's verbs.
 */
import { gamesTrekSchema } from '@fnndsc/menu';

import type { SurfaceAsk } from '../calypso/client.js';
import { TrekBridge } from '../features/trek/bridge.js';
import type { BridgeVoice, CueName } from '../features/trek/cues.js';
import { synthVoice } from '../lcars/synth.js';
import type { HostContext } from './hostContext.js';

/** The bridge verbs a wired host has. */
export interface TrekBridgeModule {
  /** Opens the bridge over ARGUS and runs the session's `trek` with the line's words; resolves when the game ends. */
  open: (line: string) => Promise<void>;
  /** Whether a bridge is on the screen. */
  active_is: () => boolean;
  /** A question the session put to this surface, while the bridge is up: the bridge answers it. */
  ask: (request: SurfaceAsk) => Promise<string | null>;
  /** A live output chunk, while the bridge is up: the ship's log. */
  output_take: (chunk: string) => void;
  /** A typed event from the running command, while the bridge is up. */
  event_take: (kind: string, data: unknown) => void;
}

/**
 * Reads the seed a `trek` line names, for the bridge's block.
 *
 * @param line - The line.
 * @returns The seed, or null when the galaxy is random.
 */
function seed_parse(line: string): number | null {
  const words: string[] = line.trim().split(/\s+/);
  const at: number = words.indexOf('--seed');
  if (at < 0) return null;
  const seed: number = Number(words[at + 1]);
  return Number.isFinite(seed) ? seed : null;
}

/**
 * Wires the trek bridge to a host.
 *
 * @param context - The client, read when needed.
 * @returns The bridge verbs.
 */
export function trekBridge_wire(context: Pick<HostContext, 'client'>): TrekBridgeModule {
  let bridge: TrekBridge | null = null;
  // the bridge is heard through the page's voice: a beep per pill, a cue per event, the audio pill the one mute
  const voice: BridgeVoice = { pill: (label: string): void => synthVoice.pill_play(label), cue: (name: CueName): void => synthVoice.cue_play(name) };
  // What the bridge has heard: for the smoke suite, argus's only executable verification, and for a diagnosis.
  const heard: { events: number; states: number; lastError: string | null } = { events: 0, states: 0, lastError: null };
  (window as unknown as { __argusTrek?: unknown }).__argusTrek = {
    question: (): string | null => bridge?.harness_get().question_get()?.question ?? null,
    prompt: (): string | null => bridge?.harness_get().question_get()?.prompt ?? null,
    readout: (): unknown => bridge?.readout_get() ?? null,
    view: (): string | null => bridge?.view_get() ?? null,
    heard: (): typeof heard & { voice: ReturnType<typeof synthVoice.tally_get> } => ({ ...heard, voice: synthVoice.tally_get() }),
    frames: (): ReturnType<TrekBridge['frames_get']> | null => bridge?.frames_get() ?? null,
  };

  const close = (): void => {
    if (bridge === null) return;
    bridge.root.remove();
    bridge = null;
    delete document.body.dataset['takeover'];
  };

  const leave = (): void => {
    if (bridge === null) return;
    bridge.leaveAsk_close();
    // Abandoning the open question is the one way out: the engine reads end of input and ends.
    if (!bridge.harness_get().abandon()) close();
  };

  // Esc, ahead of every other Esc listener (zoom, the gutter, the header): the bridge owns the screen.
  window.addEventListener('keydown', (event: KeyboardEvent): void => {
    if (bridge === null || event.key !== 'Escape') return;
    event.stopImmediatePropagation();
    event.preventDefault();
    if (bridge.leaveAsk_isOpen()) bridge.leaveAsk_close();
    else bridge.leave_ask();
  }, true);

  const open = async (line: string): Promise<void> => {
    if (bridge !== null) return;
    const opened: TrekBridge = new TrekBridge({ voice, leave }, seed_parse(line));
    bridge = opened;
    document.body.append(opened.root);
    document.body.dataset['takeover'] = 'trek';
    synthVoice.preload();
    synthVoice.cue_play('open');
    try {
      // The operator's own command, never instrument traffic: the daemon lets it ask its questions.
      const outcome = await context.client.line_execute(line, { operator: true });
      const ended = outcome.envelopes.find((envelope) => envelope.model?.kind === 'games.trek');
      // How the game ended, read by shape; an end that does not read is a clean one, as before.
      opened.harness_get().end(gamesTrekSchema.safeParse(ended?.model?.data).data?.exit ?? 0);
    } catch {
      opened.harness_get().end(1);
    } finally {
      if (bridge === opened) close();
    }
  };

  return {
    open,
    active_is: (): boolean => bridge !== null,
    ask: (request: SurfaceAsk): Promise<string | null> => bridge === null ? Promise.resolve(null) : bridge.harness_get().ask(request.message),
    output_take: (chunk: string): void => { bridge?.harness_get().text_take(chunk); },
    event_take: (kind: string, data: unknown): void => {
      heard.events++;
      if (kind === 'games.trek.state') heard.states++;
      try {
        bridge?.harness_get().event_take(kind, data);
      } catch (error: unknown) {
        // A state the bridge cannot draw must not take the game down with it: the engine plays on, the log says why.
        heard.lastError = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error);
        console.error('trek bridge: could not draw the state', error);
      }
    },
  };
}
