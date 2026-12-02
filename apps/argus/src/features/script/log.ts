/**
 * @file The log of the script screen (docs/stratus.adoc, D17): every line sent, printed, asked and answered, kept to its last lines, and what a line printed laid under the seat it was sent from, or under the seat whose task the screen follows. Built and held by the screen; reached through its face.
 *
 * Key components:
 * `ScriptLog`: the log's lines, and each seat's own.
 *
 * Typical usage:
 * ```ts
 * this.log.log_write('stratus> vm build store', 'sent');
 * ```
 *
 * Dependencies: the screen's face (`ScriptFace`).
 *
 * @module
 */
import type { ScriptFace } from './face.js';
import type { ScriptStep } from './model.js';
import { el } from '../takeover/el.js';
import { section_make } from '../takeover/sections.js';

/** How many log lines are kept. */
const LOG_LIMIT: number = 400;

/**
 * The script screen's log, and what each line printed under its seat.
 *
 * @example
 * ```ts
 * protected readonly log: ScriptLog = new ScriptLog(this.face);
 * ```
 */
export class ScriptLog {
  /**
   * Makes the owner over its screen.
   *
   * @param face - What it reads of the screen and does on it.
   */
  constructor(private readonly face: ScriptFace) {}

  /**
   * The log's own write: the line in the log, and what it printed under its seat.
   *
   * @param text - The line.
   * @param kind - What it is.
   *
   * @example
   * ```ts
   * this.log.log_write(text, kind);
   * ```
   */
  public log_write(text: string, kind: 'sent' | 'out' | 'ask' | 'answer' | 'note'): void {
    const row: HTMLElement = el('span', `tdc-log-line tdc-log-${kind}`, text);
    this.face.parts.log.append(row);
    while (this.face.parts.log.childElementCount > LOG_LIMIT) this.face.parts.log.firstElementChild?.remove();
    this.face.parts.log.scrollTop = this.face.parts.log.scrollHeight;
    if (kind === 'out' && this.face.busy !== null) this.face.busyOut.push(text);
    // A task followed with no line in this lane (its question answered here): what it prints lands under its seat.
    if (kind === 'out' && this.face.busy === null && this.face.followStep !== null) this.face.stepLogs.set(this.face.followStep, [...(this.face.stepLogs.get(this.face.followStep) ?? []), text].slice(-200));
    if (kind === 'out' && this.face.busy !== null && this.face.busy.step !== null) {
      const lines: string[] = this.face.stepLogs.get(this.face.busy.step) ?? [];
      lines.push(text);
      this.face.stepLogs.set(this.face.busy.step, lines);
      if (this.face.view === this.face.busy.step) {
        const box: HTMLElement | null = this.face.parts.body.querySelector('.tdc-steplog');
        if (box !== null) {
          box.querySelector('.tdc-quiet')?.remove();
          box.append(el('span', 'tdc-steplog-line', text));
          while (box.childElementCount > 80) box.firstElementChild?.remove();
          box.scrollTop = box.scrollHeight;
        }
      }
    }
  }

  public stepLog_make(step: ScriptStep): HTMLElement {
    // What printed is dated with the line that printed it: an old answer never reads as what stands now.
    const from = this.face.stepLogFrom.get(step.key);
    const subtitle: string | undefined = this.face.busy?.step === step.key ? this.face.busy.line : from !== undefined ? `${from.line} · AT ${from.at.slice(11, 16)}` : undefined;
    const box: HTMLElement = section_make('THE STEP\'S OUTPUT', 'tdc-col-steplog', subtitle);
    const lines: HTMLElement = el('div', 'tdc-steplog');
    const shown: string[] = (this.face.stepLogs.get(step.key) ?? []).slice(-80);
    if (shown.length === 0) lines.append(el('span', 'tdc-quiet', step.running !== null ? `its task runs (${step.running}): what it prints lands here as FOLLOW in the header follows it` : 'what the line prints lands here when RUN sends it'));
    for (const one of shown) lines.append(el('span', 'tdc-steplog-line', one));
    box.append(lines);
    return box;
  }
}
