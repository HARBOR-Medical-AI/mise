/**
 * @file The daemon's running lines: their turns on the session, their slots, the waits on a person, and STOP.
 *
 * Execution takes turns across the whole session (lane.ts): a line waits until nothing running holds what it
 * changes, then runs in a slot of its own, and whatever the engine raises under it (output, a question, a pipe
 * segment) goes to its own surface. A line waiting on a person gives up what it holds until the answer comes
 * (`person_await`), so other lines run meanwhile. STOP and Ctrl-C end a line: its signal is aborted, and one still
 * running after a grace is abandoned. What a finished line answers is the daemon's to send: `line_end` notes it and
 * refreshes the prompt, which the line awaits in its own turn, and `line_answer` sends the answer.
 *
 * Key components:
 * - CommandLane: the running lines, their lane and the slot the code runs inside.
 * - CommandSlot: one running line.
 * - lineExit_derive: a line's exit status, as `$?` holds it.
 * - STOP_GRACE_MS, STOP_PENDING_MS: how long a stop waits, and how long a stop of a waiting line holds.
 *
 * Typical usage:
 * ```ts
 * const commands: CommandLane = new CommandLane(engine, { stopper_resolve, surface_isAttached, line_end, line_answer });
 * void commands.line_run(surface, message);
 * const answer: string = await commands.person_await((): Promise<string> => ask());
 * ```
 *
 * Dependencies: lane.ts (the turns), the engine's line seam (engine.ts), surface.ts; Node's AsyncLocalStorage
 * carries the slot through whatever the line awaits.
 *
 * @module
 */

import { AsyncLocalStorage } from 'node:async_hooks';

import type { CommandEnvelope } from '@fnndsc/cumin';
import type { executeMessageSchema } from '@fnndsc/menu';
import type { z } from 'zod';

import type { HostedEngine } from './engine.js';
import { Lane, LOCKS_ALL, type Hold, type LockSet } from './lane.js';
import type { Surface } from './surface.js';

/** An execute request, as the contract parses it. */
export type ExecuteMessage = z.infer<typeof executeMessageSchema>;

/** How long a stopped command has to end before the session abandons it. */
export const STOP_GRACE_MS: number = 3000;

/** How long a STOP pressed while its command waits still applies when the command starts. */
export const STOP_PENDING_MS: number = 10000;

/**
 * One running line: whose it is, what it holds of the session, and how it
 * is stopped. Output, progress and questions are routed by it.
 *
 * @example
 * ```ts
 * const working: CommandSlot | undefined = commands.foreground_find();
 * if (working !== undefined) console.log(working.line);
 * ```
 */
export interface CommandSlot {
  /** The daemon's own name for the line, which the engine's STOP names. */
  key: string;
  /** The surface that sent it. */
  origin: Surface;
  /** The surface's id for it. */
  id: string;
  /**
   * Whether the line is surface-internal. A pane's silent refresh must
   * never interrupt the operator with a question it invented, so an ask
   * raised under one is refused rather than shown.
   */
  instrument: boolean;
  /** The line as typed. */
  line: string;
  /** When it started, from `performance.now()`. */
  startedAt: number;
  /** What it holds of the session while it works. */
  want: LockSet;
  /** Its hold, or null while it waits on a person. */
  hold: Hold | null;
  /** Whether it waits aside on a task, where its surface's STOP still reaches it. */
  asideStoppable: boolean;
  /** Abandons it: the session stops waiting for it. */
  abandon: (() => void) | null;
}

/**
 * What a line came to: its answers, or why it threw, and its exit status.
 *
 * @example
 * ```ts
 * const outcome: LineOutcome = { envelopes: [{ status: 'ok', rendered: '' }], failureReason: undefined, exitCode: 0 };
 * ```
 */
export interface LineOutcome {
  /** What the line answered; undefined when it threw. */
  envelopes: CommandEnvelope[] | undefined;
  /** Why it threw, when it did. */
  failureReason: string | undefined;
  /** Its exit status (lineExit_derive). */
  exitCode: number;
}

/**
 * What the lane asks of the daemon that hosts it.
 *
 * @example
 * ```ts
 * const hooks: CommandLaneHooks = { stopper_resolve: (surface) => surface, surface_isAttached: () => true, line_end: () => Promise.resolve(), line_answer: () => undefined };
 * ```
 */
export interface CommandLaneHooks {
  /** Who may stop a surface's command: the surface, or the browser owning its terminal. */
  stopper_resolve: (surface: Surface) => Surface;
  /** Whether a surface is still attached. */
  surface_isAttached: (surface: Surface) => boolean;
  /**
   * Notes a line that ended (its time and status) and refreshes the prompt; the line awaits what it returns, inside
   * its slot and while it still holds its turn, before it is answered.
   */
  line_end: (slot: CommandSlot, exitCode: number) => Promise<void>;
  /** Answers a line that ended, at once after `line_end` settles, still inside its slot. */
  line_answer: (slot: CommandSlot, message: ExecuteMessage, outcome: LineOutcome) => void;
}

/**
 * A line's exit status, as `$?` holds it and a remote `chell -c` exits with.
 * The status the engine left when the line ended is the line's: `false ||
 * pwd` answered an error and ended 0. A line that threw fails with its own
 * status when it set one and 1 otherwise. Only a line the engine never
 * ended (stopped before it ran, abandoned) is judged by its answers.
 *
 * @param envelopes - What the line answered; undefined when it threw.
 * @param failureReason - Why it threw, when it did.
 * @param lineExit - The status the engine left when the line ended.
 * @returns The status.
 *
 * @example
 * ```ts
 * lineExit_derive([{ status: 'ok', rendered: 'nothing closed\n' }], undefined, 1); // 1
 * lineExit_derive([{ status: 'error', rendered: '' }, { status: 'ok', rendered: '' }], undefined, 0); // 0
 * ```
 */
export function lineExit_derive(envelopes: CommandEnvelope[] | undefined, failureReason: string | undefined, lineExit: number | undefined): number {
  if (failureReason !== undefined) return lineExit !== undefined && lineExit !== 0 ? lineExit : 1;
  if (lineExit !== undefined) return lineExit;
  return envelopes?.some((envelope: CommandEnvelope): boolean => envelope.status === 'error') === true ? 1 : 0;
}

/**
 * The session's running lines. Execution takes turns across the whole session (lane.ts): one command works at a
 * time on what it changes, so a prompt raised mid-command has one unambiguous surface to ask, the one holding the
 * lane. A command waiting on a person gives the lane up until the answer comes (`person_await`).
 *
 * @example
 * ```ts
 * const commands: CommandLane = new CommandLane(engine, hooks);
 * void commands.line_run(surface, { type: 'execute', id: '1', line: 'pwd' });
 * ```
 */
export class CommandLane {
  /** The turns every line and joblet takes. */
  private readonly lane: Lane = new Lane();
  /**
   * The line the code runs inside: several may run at once, so each keeps
   * its own slot, and whatever it raises (output, a question, a pipe
   * segment) goes to its own surface.
   */
  private readonly slotScope: AsyncLocalStorage<CommandSlot> = new AsyncLocalStorage<CommandSlot>();
  /** The lines running now, waiting aside or not, in the order they started. */
  private readonly running: Set<CommandSlot> = new Set();
  /** Names each line for the engine. */
  private lineCount: number = 0;
  /** Surfaces whose STOP found their command still waiting its turn, and when. */
  private readonly stopPending: Map<Surface, number> = new Map();

  /**
   * @param engine - The engine the lines run in.
   * @param hooks - What the lane asks of the daemon.
   */
  constructor(
    private readonly engine: HostedEngine,
    private readonly hooks: CommandLaneHooks,
  ) {}

  /** The surface of the line the code runs inside, or null outside any. */
  public get currentOrigin(): Surface | null {
    return this.slotScope.getStore()?.origin ?? null;
  }

  /** The surface's id for the line the code runs inside, or null outside any. */
  public get currentId(): string | null {
    return this.slotScope.getStore()?.id ?? null;
  }

  /** Whether the line the code runs inside is surface-internal. */
  public get currentInstrument(): boolean {
    return this.slotScope.getStore()?.instrument === true;
  }

  /** How many wait their turn. */
  public get waiting(): number {
    return this.lane.waiting;
  }

  /**
   * Whether a foreground command is executing right now.
   *
   * @returns True while a line holds its turn.
   *
   * @example
   * ```ts
   * if (commands.busy_get()) void promptline_push();
   * ```
   */
  public busy_get(): boolean {
    return [...this.running].some((slot: CommandSlot): boolean => slot.hold !== null);
  }

  /**
   * The operator's line working now: the first holding its turn that is not a surface's own housekeeping.
   *
   * @returns The slot, or undefined when none works.
   *
   * @example
   * ```ts
   * const working: CommandSlot | undefined = commands.foreground_find();
   * ```
   */
  public foreground_find(): CommandSlot | undefined {
    return [...this.running].find((slot: CommandSlot): boolean => slot.hold !== null && !slot.instrument);
  }

  /**
   * What a line holds while it runs, as the engine reads it off the line: a
   * read runs beside anything, and lines changing the same piece of the
   * session take turns (#1273).
   *
   * @param line - The line.
   * @returns What it holds.
   */
  private lineWant_get(line: string): LockSet {
    let held: string[] | 'all' = 'all';
    try {
      held = this.engine.line_holds?.(line) ?? 'all';
    } catch {
      // A line the engine cannot read runs alone, as every line once did.
    }
    return held === 'all' ? LOCKS_ALL : new Set(held);
  }

  /**
   * Runs one line in its turn: it waits until nothing running holds what it
   * changes, then runs in a slot of its own.
   *
   * @param origin - The surface that submitted the request.
   * @param message - The execute request.
   *
   * @example
   * ```ts
   * void commands.line_run(surface, { type: 'execute', id: '1', line: 'pwd' });
   * ```
   */
  public async line_run(origin: Surface, message: ExecuteMessage): Promise<void> {
    this.lineCount += 1;
    const slot: CommandSlot = {
      key: `line-${this.lineCount}`,
      origin,
      id: message.id,
      instrument: message.instrument === true,
      line: message.line,
      startedAt: performance.now(),
      want: this.lineWant_get(message.line),
      hold: null,
      asideStoppable: false,
      abandon: null,
    };
    slot.hold = await this.lane.acquire(slot.want);
    slot.startedAt = performance.now();
    this.running.add(slot);
    try {
      // The command runs inside its own slot, so whatever the engine raises
      // (a prompt, output, a pipe segment) reaches the surface that
      // submitted it, whatever else runs meanwhile.
      await this.slotScope.run(slot, (): Promise<void> => this.execute_run(slot, message));
    } finally {
      this.running.delete(slot);
      if (slot.hold !== null) this.lane.release(slot.hold);
      slot.hold = null;
    }
  }

  /**
   * Runs one execute request in the engine, then hands what it came to to the daemon to answer.
   *
   * @param slot - The line's slot, holding its turn.
   * @param message - The execute request.
   */
  private async execute_run(slot: CommandSlot, message: ExecuteMessage): Promise<void> {
    const origin: Surface = slot.origin;
    let envelopes: CommandEnvelope[] | undefined;
    let failureReason: string | undefined;
    // The line's own exit status, as the engine leaves it when the line ends.
    let lineExit: number | undefined;
    // A STOP pressed while this command waited its turn ends it unrun.
    const stopper: Surface = this.hooks.stopper_resolve(origin);
    const pendingAt: number | undefined = message.instrument === true ? undefined : this.stopPending.get(stopper);
    if (pendingAt !== undefined) this.stopPending.delete(stopper);
    if (pendingAt !== undefined && Date.now() - pendingAt < STOP_PENDING_MS) {
      envelopes = [{ status: 'error', rendered: '', renderedErr: `stopped: \`${message.line}\` was stopped before it ran\n` }];
    } else try {
      // A stopped command that does not end is abandoned: the session
      // stops waiting, and whatever it does later is no one's.
      const abandoned: Promise<CommandEnvelope[]> = new Promise((resolve: (value: CommandEnvelope[]) => void): void => {
        slot.abandon = (): void => resolve([{ status: 'error', rendered: '', renderedErr: `stopped: \`${message.line}\` did not end when asked and was abandoned\n` }]);
      });
      // The line counts against its surface's own last answer: a terminal
      // a surface shows is that surface (#1273).
      envelopes = await Promise.race([this.engine.line_execute(message.line, { origin: stopper.id, id: slot.key, ended: (code: number): void => { lineExit = code; } }), abandoned]);
    } catch (err: unknown) {
      failureReason = err instanceof Error ? err.message : String(err);
    } finally {
      slot.abandon = null;
    }
    const exitCode: number = lineExit_derive(envelopes, failureReason, lineExit);
    await this.hooks.line_end(slot, exitCode);
    this.hooks.line_answer(slot, message, { envelopes, failureReason, exitCode });
  }

  /**
   * Takes a hold for work no line of a surface runs (a joblet): it waits in
   * the same lane as every line, and runs beside the lines it shares
   * nothing with (#1273).
   *
   * @param holds - What the work changes, or 'all'.
   * @returns Gives the hold back; a second call does nothing.
   *
   * @example
   * ```ts
   * const release: () => void = await commands.hold_take(['cwd']);
   * release();
   * ```
   */
  public async hold_take(holds: string[] | 'all'): Promise<() => void> {
    const hold: Hold = await this.lane.acquire(holds === 'all' ? LOCKS_ALL : new Set(holds));
    let given: boolean = false;
    return (): void => {
      if (given) return;
      given = true;
      this.lane.release(hold);
    };
  }

  /**
   * Waits on a person without holding the session: the request is sent and
   * what the line holds given up, so other lines run; when the person
   * answers, the line queues for its turn again.
   *
   * @param ask - Sends the request (under the asking command's slot) and
   *   resolves with the person's answer.
   * @param stoppable - Whether the line waits aside on a task, where its surface's STOP still reaches it.
   * @returns The answer.
   *
   * @example
   * ```ts
   * const answer: string = await commands.person_await((): Promise<string> => prompts.open(socket, send));
   * ```
   */
  public async person_await<T>(ask: () => Promise<T>, stoppable: boolean = false): Promise<T> {
    const answered: Promise<T> = ask();
    const mine: CommandSlot | undefined = this.slotScope.getStore();
    if (mine === undefined || mine.hold === null) return await answered;
    // What the line holds is given up while it waits, and its slot stays
    // its own: the engine keeps its per-line state (its exit code, a pipe's
    // untaken input, its cancellation) per line, so nothing is handed over.
    // A line waiting aside on a task stays the operator's to stop, and
    // stays so while it waits for its turn again behind another's line: a
    // STOP in that moment would otherwise find nothing of theirs running.
    mine.asideStoppable = stoppable && !mine.instrument;
    this.lane.release(mine.hold);
    mine.hold = null;
    try {
      return await answered;
    } finally {
      mine.hold = await this.lane.acquire(mine.want);
      mine.asideStoppable = false;
    }
  }

  /**
   * Waits aside: the running command steps out of the lane while it waits
   * on something that is not the session's work (a task's next line), so
   * other lines run meanwhile, and takes its turn again before going on.
   * Its surface's STOP still reaches it.
   *
   * @param waiting - What it waits on.
   * @returns What that resolved with.
   *
   * @example
   * ```ts
   * const next: string = await commands.aside_await(task.next());
   * ```
   */
  public aside_await<T>(waiting: Promise<T>): Promise<T> {
    if (this.currentOrigin === null) return waiting;
    return this.person_await((): Promise<T> => waiting, true);
  }

  /**
   * Ctrl-C: stops the surface's own foreground command with this id.
   *
   * @param origin - The surface asking.
   * @param id - The surface's id for the command.
   * @returns False when no such command works for it.
   *
   * @example
   * ```ts
   * if (!commands.foreground_cancel(surface, message.id)) send(surface.socket, refusal);
   * ```
   */
  public foreground_cancel(origin: Surface, id: string): boolean {
    const slot: CommandSlot | undefined = [...this.running].find((each: CommandSlot): boolean => each.origin === origin && each.id === id && each.hold !== null);
    if (slot === undefined) return false;
    // Ctrl-C is a stop: the command is asked to end, and abandoned if it does not.
    this.command_stop(slot);
    return true;
  }

  /**
   * The operator's STOP: ends the command running for this surface, its own
   * or one typed in a terminal it owns, whatever the command is.
   *
   * @param origin - The surface pressing STOP.
   * @returns False when nothing of its is running or waiting.
   *
   * @example
   * ```ts
   * if (!commands.stop_press(surface)) send(surface.socket, { type: 'error', reason: 'stop: nothing of yours is running' });
   * ```
   */
  public stop_press(origin: Surface): boolean {
    // A surface's silent housekeeping is not what the operator stops. A line
    // whose surface has gone is anyone's to stop: nobody else can.
    const slot_isStoppable = (slot: CommandSlot): boolean =>
      !slot.instrument && (this.hooks.stopper_resolve(slot.origin) === origin || !this.hooks.surface_isAttached(slot.origin));
    const working: CommandSlot[] = [...this.running].filter((slot: CommandSlot): boolean => slot.hold !== null && slot_isStoppable(slot));
    if (working.length > 0) {
      for (const slot of working) this.command_stop(slot);
      return true;
    }
    // Its command may be waiting aside on a task: stopped where it waits,
    // its own surface's first, else one whose surface has gone.
    const asides: CommandSlot[] = [...this.running].filter((slot: CommandSlot): boolean => slot.hold === null && slot.asideStoppable && slot_isStoppable(slot));
    const aside: CommandSlot | undefined = asides.find((slot: CommandSlot): boolean => this.hooks.stopper_resolve(slot.origin) === origin) ?? asides[0];
    if (aside !== undefined) {
      this.engine.line_abort?.(aside.key);
      return true;
    }
    // Its command may be waiting its turn behind someone else's: it is
    // stopped the moment it starts, without running.
    if (this.lane.waiting > 0) {
      this.stopPending.set(origin, Date.now());
      return true;
    }
    return false;
  }

  /**
   * A shell that goes away hangs up on its commands: each still working is stopped.
   *
   * @param surface - The surface that went away.
   *
   * @example
   * ```ts
   * commands.surface_hangup(surface);
   * ```
   */
  public surface_hangup(surface: Surface): void {
    for (const slot of this.running) if (slot.origin === surface && slot.hold !== null) this.command_stop(slot);
  }

  /**
   * Stops the running command: its signal is aborted (a command that checks
   * it ends, a host process it started is killed), and one still running
   * after {@link STOP_GRACE_MS} is abandoned, so the session is free again
   * whatever the command was waiting on.
   *
   * @param slot - The line to stop.
   */
  private command_stop(slot: CommandSlot): void {
    this.engine.line_abort?.(slot.key) ?? this.engine.line_cancel?.(slot.key);
    const timer: ReturnType<typeof setTimeout> = setTimeout((): void => {
      if (this.running.has(slot)) slot.abandon?.();
    }, STOP_GRACE_MS);
    timer.unref?.();
  }
}
