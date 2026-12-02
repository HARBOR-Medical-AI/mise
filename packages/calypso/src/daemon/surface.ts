/**
 * @file An attached surface: its socket, its bus id, and what it declared it can do at attach.
 *
 * A surface is one connection to the daemon (a chell, a browser, a terminal's chell). The daemon keeps one record per
 * connection, made from the attach message once the token is accepted; every part of the daemon that answers a
 * surface (the command lane, the replies, the host pty relay) reads the same record.
 *
 * Key components:
 * - Surface: one attached surface.
 * - surface_isBrowser: whether a surface is a browser (speaks a language of its own, runs no shell).
 * - surfaceFromAttach_build: the record for a connection whose attach was accepted.
 *
 * Typical usage:
 * ```ts
 * const surface: Surface = surfaceFromAttach_build(socket, attach.value);
 * if (surface_isBrowser(surface)) browserActive = surface;
 * ```
 *
 * Dependencies: ws (the socket), the attach message of `@fnndsc/menu`, claims.ts and hostPty.ts for the types of
 * what a surface declares.
 *
 * @module
 */

import { randomBytes } from 'node:crypto';

import type { attachMessageSchema } from '@fnndsc/menu';
import type { WebSocket } from 'ws';
import type { z } from 'zod';

import type { SurfaceClaim } from './claims.js';
import type { HostPtyTerminal } from './hostPty.js';

/** An accepted attach message, as the contract parses it. */
type AttachMessage = z.infer<typeof attachMessageSchema>;

/**
 * What an attached surface can do on its own machine, as it declared at attach.
 *
 * @example
 * ```ts
 * const capabilities: SurfaceCapabilities = { shellCommands: true, hiddenInput: true, fileDelivery: true, localFilesystem: true, color: true, claims: [], tasksGranted: false };
 * ```
 */
export interface SurfaceCapabilities {
  /** Runs host shell commands (a chell). */
  shellCommands: boolean;
  /** Collects no-echo answers (a password). */
  hiddenInput: boolean;
  /** Receives a delivered file. */
  fileDelivery: boolean;
  /** Has a filesystem of its own (a chell). */
  localFilesystem: boolean;
  /** Renders colour. */
  color: boolean;
  /** The subjects its own language answers for (claims.ts). */
  claims: SurfaceClaim[];
  /** The terminal it draws, when it is a terminal's chell. */
  terminal?: string;
  /** Its own terminal's type and size, when the surface is one (a chell in a real terminal). */
  tty?: HostPtyTerminal;
  /** Raised to MANAGE with the person's password (`elevate`): its lines may start tasks, as the daemon's own `tasks` tier would let them. */
  tasksGranted: boolean;
}

/**
 * An attached surface: its socket, bus id, and locally executable capabilities.
 *
 * @example
 * ```ts
 * const surface: Surface = surfaceFromAttach_build(socket, attach.value);
 * surface.socket.send(JSON.stringify({ type: 'stale', stale: false }));
 * ```
 */
export interface Surface {
  /** The connection the surface speaks on. */
  socket: WebSocket;
  /** Its tag on the session bus. */
  id: string;
  /** What it declared it can do. */
  capabilities: SurfaceCapabilities;
}

/**
 * Whether a surface is a browser: it speaks a language of its own (claims)
 * and runs no shell.
 *
 * @param surface - The surface.
 * @returns True for a browser.
 *
 * @example
 * ```ts
 * if (surface_isBrowser(attached)) browserActive = attached;
 * ```
 */
export function surface_isBrowser(surface: Surface): boolean {
  return !surface.capabilities.shellCommands && surface.capabilities.claims.length > 0;
}

/**
 * The record for a connection whose attach was accepted. Each connection is a distinct surface, with a bus tag of
 * its own; a capability it did not declare is one it does not have.
 *
 * @param socket - The connection.
 * @param attach - Its accepted attach message.
 * @returns The surface, not yet raised to MANAGE.
 *
 * @example
 * ```ts
 * const surface: Surface = surfaceFromAttach_build(socket, { type: 'attach', protocolVersion: 1, token, capabilities: { shellCommands: true } });
 * ```
 */
export function surfaceFromAttach_build(socket: WebSocket, attach: AttachMessage): Surface {
  const declared: Partial<NonNullable<AttachMessage['capabilities']>> = attach.capabilities ?? {};
  return {
    socket,
    id: randomBytes(8).toString('hex'),
    capabilities: {
      shellCommands: declared.shellCommands ?? false,
      hiddenInput: declared.hiddenInput ?? false,
      fileDelivery: declared.fileDelivery ?? false,
      localFilesystem: declared.localFilesystem ?? false,
      color: declared.color ?? false,
      claims: declared.claims ?? [],
      ...(declared.terminal !== undefined ? { terminal: declared.terminal } : {}),
      ...(declared.tty !== undefined ? { tty: { ...declared.tty } } : {}),
      tasksGranted: false,
    },
  };
}
