/**
 * @file The `!` commands a daemon runs on host ptys of its own, relayed to the terminal surface that typed them.
 *
 * Under host control, a surface that is a terminal (it declared `tty`) has its `!` run on a pseudo-terminal of the
 * daemon's, sized and typed as that terminal; the output goes raw to that surface alone (`hostPtyStart`,
 * `hostPtyData`, `hostPtyExit`) and its keys and sizes come back (`hostPtyInput`, `hostPtyResize`). This module owns
 * the programs running so, by id, and the spawn that starts them; it stops them when their surface goes and when
 * the daemon stops.
 *
 * Key components:
 * - HostPtyRelay: the running host ptys, their start, input, size, refusal and hang-up.
 *
 * Typical usage:
 * ```ts
 * const relay: HostPtyRelay = new HostPtyRelay(send, log);
 * relay.spawn_set(await ptySpawn_load());
 * const code: number | null = await relay.pty_run(origin, lineId, 'nvim notes.txt', signal);
 * ```
 *
 * Dependencies: hostPty.ts (the program on its pty), node-pty's spawn as terminals.ts loads it, surface.ts.
 *
 * @module
 */

import { randomBytes } from 'node:crypto';

import type { ClientMessage, ServerMessage } from '@fnndsc/menu';
import { WebSocket } from 'ws';

import { hostPty_start, type HostPtyRun } from './hostPty.js';
import type { Surface } from './surface.js';
import type { PtySpawn } from './terminals.js';

/** One program running on a host pty, and the surface it draws on. */
interface HeldPty {
  /** The surface whose terminal it draws on. */
  surface: Surface;
  /** The program. */
  run: HostPtyRun;
}

/**
 * The `!` commands running on the daemon's host ptys, by id.
 *
 * @example
 * ```ts
 * const relay: HostPtyRelay = new HostPtyRelay((socket, message) => { socket.send(JSON.stringify(message)); }, console.error);
 * ```
 */
export class HostPtyRelay {
  /** The `!` commands running on host ptys, by id, with the surface they draw on. */
  private readonly ptys: Map<string, HeldPty> = new Map();
  /** Starts host ptys for a terminal surface's `!` under host control; null when node-pty is not built here. */
  private ptySpawn: PtySpawn | null = null;

  /**
   * @param send - Sends a message down a surface's socket, when it is open.
   * @param log - Writes a line of the daemon's own log.
   */
  constructor(
    private readonly send: (socket: WebSocket, message: ServerMessage) => void,
    private readonly log: (line: string) => void,
  ) {}

  /**
   * Lets a terminal surface's `!` run on a pty of the daemon's own.
   *
   * @param spawn - node-pty's spawn, or null to run every `!` on pipes.
   *
   * @example
   * ```ts
   * relay.spawn_set(await ptySpawn_load());
   * ```
   */
  public spawn_set(spawn: PtySpawn | null): void {
    this.ptySpawn = spawn;
  }

  /**
   * Runs a host-shell command on a pty for the surface running the line, when it is a terminal. The caller has
   * already decided the host runs `!` (the `shell` tier).
   *
   * @param origin - The surface of the running line, or null outside any.
   * @param lineId - The surface's id for the running line, or null.
   * @param command - The shell command without the leading `!`.
   * @param signal - Stops the program when the line is cancelled.
   * @returns The exit status, or null when the surface is not a terminal or
   *   this daemon has no ptys (the command then runs on pipes).
   *
   * @example
   * ```ts
   * const code: number | null = await relay.pty_run(origin, lineId, 'nvim notes.txt', signal);
   * ```
   */
  public pty_run(origin: Surface | null, lineId: string | null, command: string, signal?: AbortSignal): Promise<number> | null {
    if (origin === null || origin.capabilities.tty === undefined || this.ptySpawn === null) return null;
    if (origin.socket.readyState !== WebSocket.OPEN) return null;
    const ptyId: string = randomBytes(8).toString('hex');
    // The surface takes its terminal over to the program before any byte arrives, for its own line's `!` only.
    this.send(origin.socket, { type: 'hostPtyStart', ptyId, command, ...(lineId === null ? {} : { lineId }) });
    let run: HostPtyRun;
    try {
      run = hostPty_start(this.ptySpawn, command, {
        terminal: origin.capabilities.tty,
        cwd: process.cwd(),
        env: process.env,
        data: (data: string): void => { this.send(origin.socket, { type: 'hostPtyData', ptyId, data }); },
        ...(signal !== undefined ? { signal } : {}),
      });
    } catch (error: unknown) {
      this.send(origin.socket, { type: 'hostPtyExit', ptyId, code: 1 });
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
    this.ptys.set(ptyId, { surface: origin, run });
    return run.done.then((code: number): number => {
      this.ptys.delete(ptyId);
      this.send(origin.socket, { type: 'hostPtyExit', ptyId, code });
      return code;
    });
  }

  /**
   * Returns the held PTY for `ptyId` if it belongs to `attached`.
   *
   * @param attached - Surface that sent the message.
   * @param ptyId - PTY correlation id.
   * @returns The held PTY, or undefined when absent or owned by another surface.
   */
  private ownedPty_get(attached: Surface, ptyId: string | undefined): HeldPty | undefined {
    if (ptyId === undefined) return undefined;
    const held: HeldPty | undefined = this.ptys.get(ptyId);
    return held !== undefined && held.surface === attached ? held : undefined;
  }

  /**
   * Takes a surface's `hostPty*` message: its keys, its refusal, its size. A message about a pty that is not the
   * surface's own does nothing.
   *
   * @param attached - The surface that sent it.
   * @param message - The message.
   * @returns False when the message is not a `hostPty*` one.
   *
   * @example
   * ```ts
   * if (relay.message_take(attached, value)) return;
   * ```
   */
  public message_take(attached: Surface, message: ClientMessage): boolean {
    if (message.type === 'hostPtyInput') {
      this.ownedPty_get(attached, message.ptyId)?.run.write(message.data);
      return true;
    }
    if (message.type === 'hostPtyRefuse') {
      // The surface would not hand its terminal over: its line did not ask for this program. It is stopped, and
      // the line settles on its exit.
      const held: HeldPty | undefined = this.ownedPty_get(attached, message.ptyId);
      if (held !== undefined) {
        this.log(`[!] host pty refused by its surface: ${message.reason}`);
        held.run.stop();
      }
      return true;
    }
    if (message.type === 'hostPtyResize') {
      // The size a later `!` starts at, and the running one's, when it is this surface's.
      if (attached.capabilities.tty !== undefined) attached.capabilities.tty = { ...attached.capabilities.tty, cols: message.cols, rows: message.rows };
      this.ownedPty_get(attached, message.ptyId)?.run.resize(message.cols, message.rows);
      return true;
    }
    return false;
  }

  /**
   * A program drawing on a terminal that went away hears the hang-up.
   *
   * @param surface - The surface that went away, or null when it never attached.
   *
   * @example
   * ```ts
   * relay.surface_hangup(surface);
   * ```
   */
  public surface_hangup(surface: Surface | null): void {
    for (const held of this.ptys.values()) if (held.surface === surface) held.run.stop();
  }

  /**
   * Stops every program on a host pty: they go with the daemon.
   *
   * @example
   * ```ts
   * relay.ptys_stop();
   * ```
   */
  public ptys_stop(): void {
    for (const held of this.ptys.values()) held.run.stop();
  }
}
