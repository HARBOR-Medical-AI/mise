/**
 * @file The LANE, BEAT and CUBE rows: the session's plumbing, on the
 * ARGUS WEB face.
 *
 * LANE is the serialized command queue as a gauge: idle, or the line
 * holding it, for how long, and how many wait behind it. The stall that
 * opened epic #495 was a minute on this lane that nothing showed. BEAT is
 * the age of the last telemetry heartbeat: the daemon's health lamp, red
 * past three seconds, since a daemon that stops beating is one whose
 * readouts all lie. CUBE is the pace CUBE serves pages at, the number
 * that turns a walk's page count into minutes.
 *
 * @module
 */

import type { LaneTelemetry, CubeTelemetry } from '@fnndsc/menu';

/** Past this age the beat is late and the row turns red. */
export const BEAT_LATE_MS: number = 3000;

/** One row of the instrument. */
interface LaneRow {
  label: string;
  value: string;
  title: string;
  degraded: boolean;
  /** A joblet's row carries its STOP: the line `kill %N`. */
  stop?: string;
}

/** The lane, beat and pace rows. */
export class LaneInstrument {
  private readonly mount: HTMLElement;
  private readonly clock: () => number;
  private readonly line_send: ((line: string) => void) | undefined;
  private lane: LaneTelemetry | undefined = undefined;
  private cube: CubeTelemetry | undefined = undefined;
  private beatAt: number | null = null;

  /**
   * @param mount - The element the rows are drawn into (`#lane-instrument`).
   * @param clock - The clock the beat's age is measured against (default `Date.now`).
   * @param line_send - Runs a line the operator could have typed (a joblet's STOP, `kill %N`).
   */
  constructor(mount: HTMLElement, clock: () => number = (): number => Date.now(), line_send?: (line: string) => void) {
    this.mount = mount;
    this.clock = clock;
    this.line_send = line_send;
    this.render();
  }

  /**
   * A telemetry heartbeat landed.
   *
   * @param extra - The lane and the pace it carried, when the daemon sends them.
   */
  public telemetry_show(extra: { lane?: LaneTelemetry; cube?: CubeTelemetry } = {}): void {
    this.beatAt = this.clock();
    if (extra.lane !== undefined) this.lane = extra.lane;
    if (extra.cube !== undefined) this.cube = extra.cube;
    this.render();
  }

  /** Repaints the beat's age; called on the surface's own tick. */
  public tick(): void {
    this.render();
  }

  /**
   * Composes the primary `LANE` status row from the current lane telemetry.
   *
   * @param lane - The lane telemetry, if any.
   * @returns The `LANE` row.
   */
  private laneRow_compose(lane: LaneTelemetry | undefined): LaneRow {
    if (lane === undefined) {
      return { label: 'LANE', value: '—', title: 'The daemon has not said what holds its lane (an older daemon).', degraded: false };
    }
    if (lane.running === null) {
      return {
        label: 'LANE',
        value: lane.waiting > 0 ? `IDLE · ${lane.waiting} WAITING` : 'IDLE',
        title: 'The serialized command lane: nothing is executing.',
        degraded: false,
      };
    }
    const seconds: string = (lane.running.sinceMs / 1000).toFixed(1);
    const waitingSuffix: string = lane.waiting > 0 ? ` · ${lane.waiting} WAITING` : '';
    const surfaceClause: string = lane.running.surface ? `, from surface ${lane.running.surface}` : '';
    return {
      label: 'LANE',
      value: `${lane.running.line} · ${seconds} S${waitingSuffix}`,
      title: `The command holding the lane${surfaceClause}; every other command waits behind it.`,
      degraded: lane.running.sinceMs >= 10_000,
    };
  }

  /**
   * Appends the `BEAT` and `CUBE` rows from heartbeat timestamp and CUBE pace telemetry.
   *
   * @param rows - Target row array to append to.
   */
  private beatAndCubeRows_append(rows: LaneRow[]): void {
    const beatRow: LaneRow = this.beatAt === null
      ? { label: 'BEAT', value: 'NONE YET', title: 'No telemetry heartbeat has landed.', degraded: false }
      : ((): LaneRow => {
        const age: number = Math.max(0, this.clock() - this.beatAt);
        return {
          label: 'BEAT',
          value: `${(age / 1000).toFixed(1)} S AGO`,
          title: 'The age of the last telemetry heartbeat; the daemon beats once a second while a surface is attached.',
          degraded: age >= BEAT_LATE_MS,
        };
      })();
    rows.push(beatRow);
    const cube = this.cube;
    const cubeRow: LaneRow = cube === undefined
      ? { label: 'CUBE', value: 'NO PAGE TIMED', title: 'CUBE\'s pace is known once a page of a list has been fetched.', degraded: false }
      : {
        label: 'CUBE',
        value: `${(cube.msPerPage / 1000).toFixed(1)} S/PAGE · ${cube.msPerPage > 0 ? Math.round(60_000 / cube.msPerPage) : 0} PAGES/MIN`,
        title: `The median of the last ${cube.samples} page fetches (100 rows each).`,
        degraded: false,
      };
    rows.push(cubeRow);
  }

  /**
   * The rows the current facts call for.
   *
   * @returns LANE, ASKING (when a question is open), one row per joblet, BEAT, CUBE, in that order.
   *
   * @example
   * ```ts
   * const rows: LaneRow[] = this.rows_compose();
   * ```
   */
  public rows_compose(): LaneRow[] {
    const lane = this.lane;
    const rows: LaneRow[] = [this.laneRow_compose(lane)];

    const questions = lane?.questions ?? [];
    if (questions.length > 0) {
      const oldest = questions.reduce((a, b) => (a.sinceMs >= b.sinceMs ? a : b));
      rows.push({
        label: 'ASKING',
        value: `${questions.length} · ${oldest.message.trim()} · ${(oldest.sinceMs / 1000).toFixed(0)} S`,
        title: 'Questions open in the session. A command waiting on one has stepped out of the lane; it resumes when answered on the surface that asked.',
        degraded: false,
      });
    }

    for (const joblet of lane?.joblets ?? []) {
      rows.push({
        label: `%${joblet.number}`,
        value: `${joblet.line} · ${joblet.waiting ? `WAITING · FG %${joblet.number} TO ANSWER` : 'RUNNING'}`,
        title: `Joblet %${joblet.number}, run in the background: its log is /proc/joblets/${joblet.number}/log.`,
        degraded: joblet.waiting,
        stop: `kill %${joblet.number}`,
      });
    }

    this.beatAndCubeRows_append(rows);
    return rows;
  }

  /** Draws the rows. */
  private render(): void {
    const rows: LaneRow[] = this.rows_compose();
    this.mount.replaceChildren();
    for (const row of rows) {
      const line: HTMLDivElement = document.createElement('div');
      line.className = 'lane-row telemetry-row';
      line.classList.toggle('status-degraded', row.degraded);
      line.title = row.title;
      const label: HTMLSpanElement = document.createElement('span');
      label.className = 'telemetry-label';
      label.textContent = row.label;
      const value: HTMLSpanElement = document.createElement('span');
      value.className = 'telemetry-value';
      value.textContent = row.value;
      line.append(label, value);
      if (row.stop !== undefined && this.line_send !== undefined) {
        const stop: HTMLButtonElement = document.createElement('button');
        stop.type = 'button';
        stop.className = 'lane-stop';
        stop.textContent = 'STOP';
        stop.title = row.stop;
        const send: (line: string) => void = this.line_send;
        const words: string = row.stop;
        stop.addEventListener('click', (): void => send(words));
        line.appendChild(stop);
      }
      this.mount.appendChild(line);
    }
  }
}
