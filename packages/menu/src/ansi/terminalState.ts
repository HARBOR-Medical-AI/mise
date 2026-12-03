/**
 * @file The mark a browser's chell writes to say what it is doing, and the
 * page reads: an operating-system command (OSC 6677) the terminal emulator
 * hands to the page and never draws. Written by chell's line discipline,
 * read by the ARGUS console; this is the one statement of its number, its
 * states and its payload.
 *
 * Key components:
 * - TERMINAL_STATE_OSC: the OSC number.
 * - TerminalState: idle, busy, asking, playing.
 * - terminalState_isRunning: whether a state is one during which something runs.
 * - terminalState_render: the mark, as written.
 * - terminalState_parse: a mark's payload, as read.
 *
 * Typical usage:
 * ```ts
 * process.stdout.write(terminalState_render('busy'));
 * term.parser.registerOscHandler(TERMINAL_STATE_OSC, (payload: string): boolean => terminalState_parse(payload) !== null);
 * ```
 *
 * Dependencies: none.
 *
 * @module
 */

/** The operating-system command chell marks its state with. */
export const TERMINAL_STATE_OSC: number = 6677;

/** Every state a mark can say. */
export const TERMINAL_STATES = ['idle', 'busy', 'asking', 'playing'] as const;

/**
 * What a browser's chell is doing: at its prompt, running a command, waiting on a question, running a game.
 *
 * @example
 * ```ts
 * const state: TerminalState = 'asking';
 * ```
 */
export type TerminalState = typeof TERMINAL_STATES[number];

/** The states during which something runs (a STOP means something). */
const TERMINAL_STATES_RUNNING: ReadonlySet<string> = new Set<TerminalState>(['busy', 'asking', 'playing']);

/**
 * Whether a state, as a page keeps it (a data attribute's text), is one during which something runs.
 *
 * @param state - The state's word, or anything a page holds.
 * @returns True for busy, asking and playing.
 *
 * @example
 * ```ts
 * terminalState_isRunning('asking'); // true
 * terminalState_isRunning('idle');   // false
 * ```
 */
export function terminalState_isRunning(state: string): boolean {
  return TERMINAL_STATES_RUNNING.has(state);
}

/**
 * The mark for a state, as chell writes it.
 *
 * @param state - The state.
 * @returns The OSC sequence, BEL-terminated.
 *
 * @example
 * ```ts
 * terminalState_render('idle'); // '\u001b]6677;state=idle\u0007'
 * ```
 */
export function terminalState_render(state: TerminalState): string {
  return `\u001b]${String(TERMINAL_STATE_OSC)};state=${state}\u0007`;
}

/**
 * Reads a mark's payload, what followed the OSC number.
 *
 * @param payload - The payload (`state=idle`).
 * @returns The state, or null when the mark says nothing known.
 *
 * @example
 * ```ts
 * terminalState_parse(' state=busy '); // 'busy'
 * terminalState_parse('idle');         // null
 * ```
 */
export function terminalState_parse(payload: string): TerminalState | null {
  const said: string = payload.trim();
  if (!said.startsWith('state=')) return null;
  const state: string = said.slice('state='.length);
  return (TERMINAL_STATES as ReadonlyArray<string>).includes(state) ? state as TerminalState : null;
}
