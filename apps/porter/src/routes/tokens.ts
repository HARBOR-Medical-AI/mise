/**
 * @file The door-token routes `chell auth` speaks to: device codes, and a token's own listing and end.
 *
 * - `POST /auth/device` — chell asks for a one-time code to show its human (`GET /login?code=…` is the login page
 *   saying what it is for, and a form login carrying the code authorises it).
 * - `GET /auth/device/<code>` — chell's poll: pending, then the token once, then unknown.
 * - `GET /auth/tokens` — the identity's tokens, listed by one of them.
 * - `DELETE /auth/token` — revokes the token in hand.
 *
 * Key components:
 * - tokenRoutes_register: registers the routes, with the device-code rate limit they own.
 * - DEVICE_CODES_PER_MINUTE: device codes one address may ask for in a minute.
 *
 * Typical usage:
 * ```ts
 * tokenRoutes_register(app, door);
 * ```
 *
 * Dependencies: the door's token store and device codes (tokens.ts); zod for the device ask's body.
 *
 * @module
 */

import { identity_normalise } from '@fnndsc/calypso/berth';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { HitLimit } from '../limit.js';
import { token_looksLike, type DoorToken, type RenewalOutcome, type TokenCheck } from '../tokens.js';
import type { DoorContext } from './context.js';
import { bearer_extract } from './doorRequest.js';

/** Device codes one address may ask for in a minute. */
export const DEVICE_CODES_PER_MINUTE: number = 10;

/** What chell sends when it asks for a device code. */
const deviceSchema = z.object({
  /** Where the chell asking for the code runs, for the page and the token's name. */
  host: z.string().min(1).max(120),
});

/**
 * The token a self-service route is called with, checked; or the refusal sent.
 *
 * @param door - The door's context.
 * @param request - The request.
 * @param reply - Its answer, where a refusal is sent.
 * @returns The token's record, or null when the refusal was sent.
 */
async function bearer_check(door: DoorContext, request: FastifyRequest, reply: FastifyReply): Promise<DoorToken | null> {
  const bearer: string | null = bearer_extract(request);
  if (bearer === null || !token_looksLike(bearer)) {
    await reply.code(401).send({ error: 'a door token is required (Authorization: Bearer …)' });
    return null;
  }
  const checked: TokenCheck = await door.tokens.check(bearer);
  // A token minted for another CUBE's identity is not this door's to answer for.
  if (checked.ok && identity_normalise(checked.record.user, door.config.cubeUrl) !== checked.record.identity) {
    await reply.code(401).send({ error: `the door token "${checked.record.name}" was minted for another CUBE than this door's` });
    return null;
  }
  if (!checked.ok) {
    await reply.code(401).send({ error: checked.why === 'expired' ? `the door token "${checked.record.name}" expired on ${checked.record.expires.slice(0, 10)}` : 'the door does not know that token' });
    return null;
  }
  return checked.record;
}

/**
 * Sends a 429 rate-limit refusal for `/auth/device` routes.
 *
 * @param wait - Seconds until the client may ask again.
 * @param reply - Fastify reply.
 * @returns The sent 429 reply.
 */
function deviceHit_refuse(wait: number, reply: FastifyReply): FastifyReply {
  return reply.code(429).header('retry-after', String(wait)).send({ error: `too many codes asked for from here; ask again in ${String(wait)} s` });
}

/**
 * Answers chell's poll for a device code: pending, then the token once, then unknown.
 *
 * @param door - The door's context.
 * @param deviceHits - Per-client rate limiter for unknown code guesses.
 * @param request - The request, its code in the path.
 * @param reply - Its answer.
 * @returns The poll's answer.
 */
async function devicePoll_answer(door: DoorContext, deviceHits: HitLimit, request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
  const { codes, tokens, options } = door;
  const locked: number = deviceHits.hit_wait(request.ip);
  if (locked > 0) return deviceHit_refuse(locked, reply);
  const code: string = (request.params as { code: string }).code;
  const step = codes.handoff_begin(code);
  if (step.state === 'unknown') {
    const wait: number = deviceHits.hit_take(request.ip);
    return wait > 0 ? deviceHit_refuse(wait, reply) : reply.code(404).send({ state: 'unknown' });
  }
  if (step.state === 'pending') return { state: 'pending' };
  // The hand-over is where the renewal takes effect: settled in the store first, the grant handed only after,
  // and the code kept for the next poll when the store could not say.
  let outcome: RenewalOutcome | null = null;
  try {
    outcome = step.renewal === null ? null : await tokens.renewal_settle(step.renewal, true);
  } catch (error: unknown) {
    codes.handoff_end(code, false);
    options.log?.(`a device login's token could not be settled: ${error instanceof Error ? error.message : String(error)}`);
    // Pending, as every chell already reads it: it polls again, and the code waits for that poll.
    return { state: 'pending' };
  }
  codes.handoff_end(code, true);
  if (outcome?.state === 'superseded') return reply.code(410).send({ state: 'superseded', error: 'a newer login for this host replaced this one; run chell auth login again' });
  if (outcome?.state === 'expired') return reply.code(410).send({ state: 'expired', error: 'the token this login made expired before chell collected it; run chell auth login again' });
  return { state: 'authorised', ...step.grant };
}

/**
 * Registers the door-token routes.
 *
 * @param app - The application.
 * @param door - The door's context.
 *
 * @example
 * ```ts
 * tokenRoutes_register(app, door);
 * ```
 */
export function tokenRoutes_register(app: FastifyInstance, door: DoorContext): void {
  const { codes, tokens, options } = door;
  const deviceHits: HitLimit = new HitLimit(DEVICE_CODES_PER_MINUTE, 60_000, options.now, options.countCap);

  app.post('/auth/device', async (request: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
    const wait: number = deviceHits.hit_take(request.ip);
    if (wait > 0) return reply.code(429).header('retry-after', String(wait)).send({ error: `too many codes asked for from here; ask again in ${String(wait)} s` });
    const parsed = deviceSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'the host chell runs on is required' });
    const issued: { code: string; expires: string } = codes.issue(parsed.data.host);
    return { code: issued.code, expires: issued.expires, url: '/device' };
  });

  // This identity's tokens, by a token of its own: `chell auth tokens`.
  app.get('/auth/tokens', async (request: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
    const holder: DoorToken | null = await bearer_check(door, request, reply);
    if (holder === null) return reply;
    return {
      user: holder.user,
      tokens: (await tokens.list()).filter((token: DoorToken): boolean => token.identity === holder.identity).map((token: DoorToken) => ({ name: token.name, created: token.created, expires: token.expires, lastUsed: token.lastUsed })),
    };
  });

  // The token in hand ends itself: `chell auth logout`.
  app.delete('/auth/token', async (request: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
    const holder: DoorToken | null = await bearer_check(door, request, reply);
    if (holder === null) return reply;
    // The token in hand and only it, found again by its hash in the same change: a replacement of the same name stays.
    const gone: DoorToken | null = await tokens.revoke_presented(bearer_extract(request) ?? '');
    if (gone === null) return reply.code(401).send({ error: 'the door does not know that token (revoked, or minted elsewhere)' });
    options.log?.(`${gone.user} revoked their door token "${gone.name}"`);
    return { revoked: true, name: gone.name };
  });

  app.get('/auth/device/:code', async (request: FastifyRequest, reply: FastifyReply): Promise<unknown> =>
    devicePoll_answer(door, deviceHits, request, reply));
}
