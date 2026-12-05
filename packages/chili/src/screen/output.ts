/**
 * @file chili's output seam.
 *
 * chili historically printed straight to `console.log`/`console.error`, which
 * fused its command layer to a terminal and forced any in-process host (the
 * brasa engine, which drives chili headless) to capture output with a console
 * monkeypatch. This seam inverts that: command output is written to whatever
 * writer in effect, and outside a capture that writer simply delegates to the
 * process console — so chili's standalone CLI behaves exactly as it always has.
 *
 * A host captures a run's output with {@link chili_capture}, which swaps in a
 * buffering writer for the duration of a call and returns the collected text.
 * This is explicit dependency injection through a module seam, not a runtime
 * override of the global `console`: the default writer calls `console.log`
 * normally, and capture bypasses the console entirely.
 *
 * @module
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { format } from "util";

/**
 * Destination for chili's command output.
 */
export interface ChiliWriter {
  /**
   * Writes to the output channel with `console.log` semantics.
   *
   * @param args - The values to format, exactly as passed to `console.log`.
   */
  log(...args: unknown[]): void;

  /**
   * Writes to the error channel with `console.error` semantics.
   *
   * @param args - The values to format, exactly as passed to `console.error`.
   */
  errLog(...args: unknown[]): void;
}

/**
 * The default writer: delegates to the process console. Used outside a capture, so
 * the standalone CLI prints exactly as before.
 */
const consoleWriter: ChiliWriter = {
  log: (...args: unknown[]): void => { console.log(...args); },
  errLog: (...args: unknown[]): void => { console.error(...args); },
};

/**
 * The writer of a captured run, held for that run's own asynchronous work
 * and for nothing else: two captured runs under way at once each write to
 * their own, and neither's end puts the other's output on the console.
 */
const capturing: AsyncLocalStorage<ChiliWriter> = new AsyncLocalStorage<ChiliWriter>();

/**
 * The writer a write goes to: the captured run's when the write is made
 * inside one, the console writer otherwise.
 *
 * @returns The writer.
 */
function writer_current(): ChiliWriter {
  return capturing.getStore() ?? consoleWriter;
}

/**
 * Writes to the output channel with `console.log` semantics.
 *
 * @param args - The values to format, exactly as passed to `console.log`.
 */
export function chiliLog(...args: unknown[]): void {
  writer_current().log(...args);
}

/**
 * Writes to the error channel with `console.error` semantics.
 *
 * @param args - The values to format, exactly as passed to `console.error`.
 */
export function chiliErrLog(...args: unknown[]): void {
  writer_current().errLog(...args);
}

/**
 * Records a command's nonzero exit code on the process only when running as a
 * standalone CLI outside {@link chili_capture}. Inside a capture, the host
 * caller owns `process.exitCode` and reads the returned {@link ChiliCaptured}.
 *
 * @param code - Nonzero exit status to record on the standalone process.
 *
 * @example
 * ```ts
 * chiliExitCode_note(1);
 * ```
 */
export function chiliExitCode_note(code: number): void {
  if (capturing.getStore() === undefined && code !== 0) {
    process.exitCode = code;
  }
}

/**
 * The text captured from a run, one string per channel.
 */
export interface ChiliCaptured {
  /** Everything written to the output channel. */
  out: string;
  /** Everything written to the error channel. */
  err: string;
}

/**
 * Runs `fn` with both channels captured into memory and returns the collected
 * text. The capture belongs to `fn`'s own asynchronous work: the console
 * writer is not touched, so it needs no restoring, whether `fn` returns or
 * throws, and captures under way at the same time do not see each other.
 *
 * Formatting matches `console.log`: arguments are rendered with `util.format`
 * and each `log`/`errLog` call contributes a trailing newline, exactly as the
 * console would have written.
 *
 * @param fn - The work whose output should be captured.
 * @returns The captured output and error text.
 */
export async function chili_capture(fn: () => Promise<void>): Promise<ChiliCaptured> {
  const outChunks: string[] = [];
  const errChunks: string[] = [];
  const writer: ChiliWriter = {
    log: (...args: unknown[]): void => { outChunks.push(`${format(...args)}\n`); },
    errLog: (...args: unknown[]): void => { errChunks.push(`${format(...args)}\n`); },
  };
  // Held for this run's own work, not installed for the process: what another run writes meanwhile is not
  // taken, and this run's end changes nothing for any other.
  await capturing.run(writer, fn);
  return { out: outChunks.join(""), err: errChunks.join("") };
}
