/**
 * @file The requests a daemon has open on its surfaces, and the replies that settle them.
 *
 * A running command asks its surface for things only the surface can do: a person's answer, a pipeline segment, a
 * host shell, an edit, a delivered file, a line in the surface's own language. Each kind is one request broker
 * (broker.ts), which owns the correlation: ids, the close guard, settles checked against the asking socket. This
 * module holds the six and routes each surface reply to its broker.
 *
 * Key components:
 * - SurfaceReplies: the six brokers and `reply_settle`.
 * - EditOutcome: the result of a surface's local edit.
 * - DeliverOutcome: where a delivered file landed.
 *
 * Typical usage:
 * ```ts
 * const replies: SurfaceReplies = new SurfaceReplies();
 * const answer: string = await replies.prompts.open(socket, (promptId: string): void => { ask(promptId); });
 * if (replies.reply_settle(socket, message)) return;
 * ```
 *
 * Dependencies: broker.ts; the client messages of `@fnndsc/menu`; ws for the socket a reply came on.
 *
 * @module
 */

import type { ClientMessage } from '@fnndsc/menu';
import type { WebSocket } from 'ws';

import { RequestBroker } from './broker.js';

/**
 * Where a delivered file landed, returned by `CalypsoDaemon.deliver_current`.
 *
 * @example
 * ```ts
 * const outcome: DeliverOutcome = { location: '~/Downloads/x.dcm', bytes: 4096 };
 * ```
 */
export interface DeliverOutcome {
  /** The surface's honest account of the destination. */
  location: string;
  /** How many bytes it delivered. */
  bytes: number;
}

/**
 * The result of a surface's local edit, returned by `CalypsoDaemon.edit_current`.
 *
 * @example
 * ```ts
 * const outcome: EditOutcome = { content: 'edited\n', changed: true };
 * ```
 */
export interface EditOutcome {
  /** The content as the editor left it. */
  content: string;
  /** Whether it changed. */
  changed: boolean;
  /** The surface opened an editor that stays open; its saves are lines of their own. */
  opened?: boolean;
}

/**
 * What a surface's own language answered for a line it claims.
 *
 * @example
 * ```ts
 * const answer: SurfaceLineAnswer = { rendered: 'opened\n', status: 'ok' };
 * ```
 */
export interface SurfaceLineAnswer {
  /** The rendered answer. */
  rendered: string;
  /** Whether it succeeded. */
  status: 'ok' | 'error';
}

/**
 * The requests open on surfaces, one broker per kind. The broker owns the
 * whole correlation lifecycle uniformly: id generation, close-guard,
 * origin-validated settles, listener cleanup. See broker.ts.
 *
 * @example
 * ```ts
 * const replies: SurfaceReplies = new SurfaceReplies();
 * replies.reply_settle(socket, { type: 'promptAnswer', promptId: 'p1', answer: 'yes' });
 * ```
 */
export class SurfaceReplies {
  /** Questions to a person. */
  public readonly prompts: RequestBroker<string> = new RequestBroker<string>('p', 'surface disconnected before answering');
  /** Pipeline segments run on a surface. */
  public readonly pipes: RequestBroker<Buffer> = new RequestBroker<Buffer>('x', 'surface disconnected before returning pipe output');
  /** Host shell commands run on a surface. */
  public readonly shells: RequestBroker<number> = new RequestBroker<number>('h', 'surface disconnected before returning the shell result');
  /** Edits in a surface's own editor. */
  public readonly edits: RequestBroker<EditOutcome> = new RequestBroker<EditOutcome>('e', 'surface disconnected before returning the edit');
  /** Lines run by a surface's own language, by the surface that claims them. */
  public readonly surfaceLines: RequestBroker<SurfaceLineAnswer> = new RequestBroker<SurfaceLineAnswer>('l', 'the surface that answers for this line went away before answering');
  /** Files delivered to a surface's machine. */
  public readonly deliveries: RequestBroker<DeliverOutcome> = new RequestBroker<DeliverOutcome>('d', 'surface disconnected before the file was delivered');

  /**
   * Settles the request a surface's reply answers, or fails it with the surface's reason.
   *
   * @param socket - The socket the reply came on; only the asked surface settles its request.
   * @param message - The surface's message.
   * @returns False when the message is not a reply.
   *
   * @example
   * ```ts
   * if (replies.reply_settle(socket, value)) return;
   * ```
   */
  public reply_settle(socket: WebSocket, message: ClientMessage): boolean {
    switch (message.type) {
      case 'promptAnswer': this.prompts.settle(socket, message.promptId, message.answer); return true;
      case 'promptError': this.prompts.fail(socket, message.promptId, message.reason); return true;
      case 'pipeResult': this.pipes.settle(socket, message.pipeId, Buffer.from(message.output, 'base64')); return true;
      case 'pipeError': this.pipes.fail(socket, message.pipeId, message.reason); return true;
      case 'shellResult': this.shells.settle(socket, message.shellId, message.exitCode); return true;
      case 'shellError': this.shells.fail(socket, message.shellId, message.reason); return true;
      case 'editResult':
        this.edits.settle(socket, message.editId, {
          content: message.content,
          changed: message.changed,
          ...(message.opened === undefined ? {} : { opened: message.opened }),
        });
        return true;
      case 'editError': this.edits.fail(socket, message.editId, message.reason); return true;
      case 'deliverResult': this.deliveries.settle(socket, message.deliverId, { location: message.location, bytes: message.bytes }); return true;
      case 'deliverError': this.deliveries.fail(socket, message.deliverId, message.reason); return true;
      case 'surfaceLineResult': this.surfaceLines.settle(socket, message.lineId, { rendered: message.rendered, status: message.status }); return true;
      case 'surfaceLineError': this.surfaceLines.fail(socket, message.lineId, message.reason); return true;
      default: return false;
    }
  }
}
