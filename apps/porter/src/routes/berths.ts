/**
 * @file `GET /berths`: the operator's read of every person's berth.
 *
 * Every person's berth (running, with what it uses) or kept home (stopped), read through the berth launcher, the
 * only holder of the engine. Asked with `Authorization: Token <CUBE token>` or Basic credentials, which porter hands
 * to CUBE to verify; only an administrator is answered (401 with no credentials or ones CUBE refuses, 403 for a CUBE
 * user who is not an administrator). A client may ask ten times a minute (429 with `Retry-After` past that, and CUBE
 * is not asked); CUBE's verdict on one set of credentials is kept for 30 s, under a hash of the header. A porter
 * that starts no berths says so.
 *
 * Key components:
 * - berthRoutes_register: registers the route, with its own rate limit and verdict cache.
 *
 * Typical usage:
 * ```ts
 * berthRoutes_register(app, door);
 * ```
 *
 * Dependencies: CUBE's API root (cube/auth.ts) for the verdict; the session host's `access_read` for the berths.
 *
 * @module
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { cubeAdmin_check, type AdminVerdict } from '../cube/auth.js';
import { HitLimit, VerdictCache } from '../limit.js';
import type { DoorContext } from './context.js';

/** How many times a client may ask `/berths` in a minute. */
const BERTHS_PER_MINUTE: number = 10;

/** How long CUBE's verdict on one set of credentials is kept, in ms. */
const BERTHS_VERDICT_MS: number = 30_000;

/**
 * Registers `GET /berths`.
 *
 * @param app - The application.
 * @param door - The door's context.
 *
 * @example
 * ```ts
 * berthRoutes_register(app, door);
 * ```
 */
export function berthRoutes_register(app: FastifyInstance, door: DoorContext): void {
  const { config, host, options } = door;
  // /berths asks CUBE, and a Basic header makes CUBE hash a password each time: a client is allowed a few asks a minute, and a verdict (never the credentials) is kept for a short while.
  const berthsHits: HitLimit = new HitLimit(BERTHS_PER_MINUTE, 60_000, options.now);
  const berthsVerdicts: VerdictCache<AdminVerdict> = new VerdictCache<AdminVerdict>(BERTHS_VERDICT_MS, options.now);
  const admin_check = options.adminCheck ?? ((cubeUrl: string, authorization: string): Promise<AdminVerdict> => cubeAdmin_check(cubeUrl, authorization));

  // The operator's read of every berth. CUBE verifies the caller and says whether they administer it; the launcher, the only holder of the engine, reads the berths.
  app.get('/berths', async (request: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
    const wait: number = berthsHits.hit_take(request.ip);
    if (wait > 0) return reply.code(429).header('Retry-After', String(wait)).send({ error: `too many asks for /berths; try again in ${String(wait)} s` });
    const authorization: string = request.headers.authorization ?? '';
    if (!/^(Token|Basic)\s+\S+$/i.test(authorization)) return reply.code(401).send({ error: 'send a CUBE token (Authorization: Token <token>) or the admin\'s Basic credentials' });
    let verdict: AdminVerdict | null = berthsVerdicts.verdict_get(authorization);
    if (verdict === null) {
      verdict = await admin_check(config.cubeUrl, authorization);
      if (verdict !== 'unreachable') berthsVerdicts.verdict_keep(authorization, verdict);
    }
    if (verdict === 'refused') return reply.code(401).send({ error: 'CUBE does not accept those credentials' });
    if (verdict === 'unreachable') return reply.code(502).send({ error: 'CUBE did not answer' });
    if (verdict === 'not-admin') return reply.code(403).send({ error: 'berths are read by a CUBE administrator' });
    if (host.access_read === undefined) return { berths: null, why: 'this porter starts no berths' };
    try {
      return { at: new Date().toISOString(), berths: await host.access_read(config.cubeUrl) };
    } catch (error: unknown) {
      return reply.code(502).send({ error: `the berth launcher did not answer: ${error instanceof Error ? error.message : String(error)}` });
    }
  });
}
