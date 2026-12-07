/**
 * @file `GET /boot/<key>`: a session's boot as it happens, server-sent.
 *
 * One event per line the daemon wrote, ending with `ready` or `failed`. The stream is held under the grant of the
 * cookie that asked for it, from the first byte to the last: when the grant ends the boot is let go of and the
 * stream ends, and nothing is written for a grant that no longer stands.
 *
 * Key components:
 * - bootRoute_register: registers the stream.
 *
 * Typical usage:
 * ```ts
 * bootRoute_register(app, door);
 * ```
 *
 * Dependencies: the session host's boot record (`boot_follow`); the door's grants and registry.
 *
 * @module
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import type { GrantNamed } from '../grants.js';
import type { DoorContext } from './context.js';
import type { BootLine, BootReport, SessionHost } from '../host/sessionHost.js';

/**
 * Streams a session's boot to the browser its cookie names.
 *
 * @param door - The door's context.
 * @param request - The request, the session key in its path.
 * @param reply - Its answer, written as an event stream.
 * @returns When the boot's report is settled and said (or the request refused).
 */
async function bootStream_answer(door: DoorContext, request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const { registry, host, grants } = door;
  const key: string = (request.params as { key: string }).key;
  const held: GrantNamed | null = door.requestGrant_read(request.headers);
  if (held?.key !== key) {
    await reply.code(401).send({ error: 'this browser was not let in to that session' });
    return;
  }
  const identity: string | null = registry.identity_find(key);
  if (identity === null) {
    await reply.code(404).send({ error: 'no session behind that key' });
    return;
  }
  reply.raw.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  // Held under its grant from the first byte to the last, the waits for the settled report included: when the
  // grant ends the boot is let go of and the stream ends, and nothing is written for a grant that no longer stands.
  let streaming: boolean = true;
  let followed: ReturnType<SessionHost['boot_follow']> = null;
  const stream_end = (): void => {
    if (!streaming) return;
    streaming = false;
    followed?.release();
    reply.raw.end();
  };
  const grant_letGo: () => void = grants.connection_hold(held.id, { connection_close: (): void => { stream_end(); } });
  request.raw.once('close', (): void => { streaming = false; grant_letGo(); followed?.release(); });
  const event_send = (name: string, data: unknown): void => {
    if (streaming && grants.grant_admits(held.id, key)) reply.raw.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const stream_finish = (state: string, reason: string | null): void => {
    event_send(state, { reason });
    stream_end();
    grant_letGo();
  };
  followed = host.boot_follow(identity, {
    line: (line: BootLine): void => { event_send('line', line); },
    done: (state: 'ready' | 'failed', reason?: string): void => {
      void registry.settle(identity, host)
        .catch((): void => undefined)
        .then((): void => { stream_finish(state, reason ?? null); });
    },
  });
  if (followed === null) {
    // A session this porter found rather than started has no boot to
    // show: it is up, which is the only thing a greeter needs to hear.
    stream_finish('ready', null);
    return;
  }
  for (const line of followed.report.lines) event_send('line', line);
  if (followed.report.state !== 'booting') {
    const report: BootReport = followed.report;
    await registry.settle(identity, host);
    stream_finish(report.state, report.reason ?? null);
  }
}

/**
 * Registers `GET /boot/<key>`.
 *
 * @param app - The application.
 * @param door - The door's context.
 *
 * @example
 * ```ts
 * bootRoute_register(app, door);
 * ```
 */
export function bootRoute_register(app: FastifyInstance, door: DoorContext): void {
  app.get('/boot/:key', (request: FastifyRequest, reply: FastifyReply): Promise<void> => bootStream_answer(door, request, reply));
}
