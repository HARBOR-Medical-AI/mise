/**
 * @file The porter's application: the door, the boot, and the session behind it, built over one context.
 *
 * `porterApp_build` loads the door's stores (routes/context.ts), registers the cookie, form and proxy plugins, asks
 * every request that changes something on the strength of the door's cookie where it came from, and registers the
 * routes, each module the one owner of its own:
 *
 * - routes/pages.ts — `/healthz`, `/`, `GET /login`, `/device`, `/greet/<key>`, `/greeter/<name>`.
 * - routes/berths.ts — `GET /berths`, the operator's read of every berth, rate-limited, CUBE's verdict cached.
 * - routes/tokens.ts — `POST /auth/device`, `GET /auth/device/<code>`, `GET /auth/tokens`, `DELETE /auth/token`.
 * - routes/login.ts — `POST /login`: by password, by door token, or to authorise a device code.
 * - routes/session.ts — `POST /restart`, `POST /switch`, `POST /logout`.
 * - routes/boot.ts — `GET /boot/<key>`, the session's boot as it happens, server-sent.
 * - routes/mount.ts — `/s/<key>/…`, the session itself proxied to its daemon, and the WebSocket wire.
 *
 * Once ready it relays the wire's upgrades and runs the idle sweep (lapsed renewals dropped, grants past their hour
 * forgotten, idle sessions ended) until it closes.
 *
 * The cookie gates everything under `/s/` and `/boot/`: a browser reaches
 * only the session its cookie names, and a request with none is sent to the
 * door. TLS is somebody else's — a caddy, an ingress — and `trustProxy`
 * lets the porter learn from them that the page came over it.
 *
 * Key components:
 * - porterApp_build: builds the application over a config and a session host.
 * - PorterAppOptions: what it is built over, and the seams a test replaces.
 * - PorterApp: the application, its registry, token store and grants, and its adoption of sessions already up.
 *
 * Typical usage:
 * ```ts
 * const door: PorterApp = await porterApp_build({ config, host, log: console.log });
 * await door.app.listen({ host: config.host, port: config.port });
 * await door.adopt();
 * ```
 *
 * Dependencies: fastify with `@fastify/cookie`, `@fastify/formbody` and `@fastify/reply-from`; the route modules under
 * routes/; the idle sweep (sweep.ts).
 *
 * @module
 */

import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';

import fastifyCookie from '@fastify/cookie';
import fastifyFormbody from '@fastify/formbody';
import replyFrom from '@fastify/reply-from';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';

import type { PorterConfig } from './config.js';
import type { AdminVerdict, TokenMint } from './cube/auth.js';
import type { GrantStore } from './grants.js';
import { user_extract, type SessionHost } from './host/sessionHost.js';
import { method_isSafe } from './origin.js';
import type { SessionRegistry } from './registry.js';
import { berthRoutes_register } from './routes/berths.js';
import { bootRoute_register } from './routes/boot.js';
import { doorContext_build, type DoorContext } from './routes/context.js';
import { cookie_carried } from './routes/doorRequest.js';
import { loginRoute_register } from './routes/login.js';
import { mountRoutes_register, wireUpgrade_relay } from './routes/mount.js';
import { pageRoutes_register } from './routes/pages.js';
import { sessionRoutes_register } from './routes/session.js';
import { tokenRoutes_register } from './routes/tokens.js';
import { idleSweep_run } from './sweep.js';
import type { DeviceCodes, TokenStore } from './tokens.js';

/**
 * What the routes are built over.
 *
 * @example
 * ```ts
 * const options: PorterAppOptions = { config, host, log: console.log };
 * ```
 */
export interface PorterAppOptions {
  /** What this porter ships (brasa, calypso, chell versions); a test names its own. */
  installed?: Record<string, string>;
  /** The porter's config. */
  config: PorterConfig;
  /** The session host: where sessions are found, booted, restarted and stopped. */
  host: SessionHost;
  /** How a password becomes a token; CUBE's `auth-token/` by default. */
  mint?: (cubeUrl: string, username: string, password: string) => Promise<TokenMint>;
  /** Fastify's logger switch. */
  logger?: boolean;
  /** One line per thing the door does, for the porter's own terminal. */
  log?: (line: string) => void;
  /** How often the idle sweep runs, in ms; a minute by default. */
  sweepMs?: number;
  /** The door's token store; built from the config's file when not given (a test gives its own). */
  tokens?: TokenStore;
  /** The door's grants; a store over porter's state by default. */
  grants?: GrantStore;
  /** The device codes out; fresh when not given. */
  codes?: DeviceCodes;
  /** How the credentials of a `GET /berths` are checked against CUBE; CUBE's API root by default. */
  adminCheck?: (cubeUrl: string, authorization: string) => Promise<AdminVerdict>;
  /** The clock, in ms, for the `/berths` rate limit and verdict cache; the system's by default (a test steps its own). */
  now?: () => number;
  /** The most addresses or names a login count holds at once; the counts' own default otherwise (a test gives a small one). */
  countCap?: number;
  /** Whether a logout ends the person's session (a berth stops; its volumes stay); otherwise it lives on. */
  logoutEnds?: boolean;
}

/**
 * A porter application: the Fastify instance and the registry behind it.
 *
 * @example
 * ```ts
 * const door: PorterApp = await porterApp_build(options);
 * await door.app.listen({ host: config.host, port: config.port });
 * await door.adopt();
 * ```
 */
export interface PorterApp {
  /** The Fastify instance, routes registered, not yet listening. */
  app: FastifyInstance;
  /** The sessions the door knows. */
  registry: SessionRegistry;
  /** The door's token store, for the porter's own CLI (`--tokens`, `--revoke`, `--mint`). */
  tokens: TokenStore;
  /** The door's grants: what its cookies are worth. */
  grants: GrantStore;
  /** Adopts the sessions the state directory holds that still answer; called once the door is bound. */
  adopt: () => Promise<void>;
}

/**
 * Starts the idle sweep, once a minute (or as often as the options say) for as long as the porter listens, and
 * stops it, with the grants' timers, when the application closes.
 *
 * @param app - The application.
 * @param door - The door's context.
 */
function doorSweep_start(app: FastifyInstance, door: DoorContext): void {
  const { config, registry, host, grants, options } = door;
  const idleMs: number = config.idleHours * 3_600_000;
  const sweep: NodeJS.Timeout = setInterval((): void => {
    // Renewals approved and never taken by a poll before their code lapsed: dropped, so nobody's token stands unreceived.
    void door.drops.lapsed_drop();
    // Grants past their hour with nothing open are forgotten here; those with connections close at their hour on their own timer.
    void grants.grants_sweep();
    // A sweep that fails is said, and the next tick sweeps again: it is never left as a rejection nobody hears.
    void idleSweep_run(registry, host, idleMs, options.log ?? ((): void => undefined)).catch((error: unknown): void => {
      options.log?.(`the idle sweep failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  }, options.sweepMs ?? 60_000);
  sweep.unref();
  app.addHook('onClose', async (): Promise<void> => { clearInterval(sweep); grants.timers_stop(); });
}

/**
 * Builds the porter's routes over a host and a config.
 *
 * @param options - The config, the session host, and the seams a test replaces.
 * @returns The application, not yet listening.
 *
 * @example
 * ```ts
 * const door: PorterApp = await porterApp_build({ config, host });
 * ```
 */
export async function porterApp_build(options: PorterAppOptions): Promise<PorterApp> {
  const door: DoorContext = await doorContext_build(options);
  const { config, host, registry, tokens, grants } = door;
  // Who a request is from, and whether it came by https, is the socket's word unless the peer is a proxy
  // the operator named (`PORTER_TRUSTED_PROXIES`): only such a peer's forwarded headers are believed. A
  // peer nobody named that writes `X-Forwarded-For` is counted by its own address.
  const trusted: ReadonlyArray<string> = config.trustedProxies ?? [];
  const app: FastifyInstance = Fastify({ logger: options.logger ?? false, trustProxy: trusted.length === 0 ? false : [...trusted] });

  // A porter restarted adopts the sessions its predecessor started: their
  // berths are in the state directory, and a cookie that names one still
  // opens it, because the key is the identity's and not this process's.
  // Not at build: the entry adopts after the door is bound, so a second
  // porter that cannot hold the port claims nothing.
  const sessions_adopt = async (): Promise<void> => {
    for (const sighting of await host.sessions_adopt()) {
      if (!sighting.alive) continue;
      const user: string = user_extract(sighting.identity);
      registry.note(sighting.identity, user, sighting.berth);
      options.log?.(`adopted ${user}'s session at ${sighting.berth.url}`);
    }
  };
  await app.register(fastifyCookie, { secret: config.secret });
  await app.register(fastifyFormbody);
  await app.register(replyFrom);

  // Where a request on the cookie came from. A browser sends the door's cookie with any request to the door,
  // whoever wrote the page that made it; so one that changes something on the strength of that cookie must
  // say it came from the door itself. A login by password, which is what sets the cookie, is asked the same
  // in its own route (the password branch of POST /login), where the router has already said what it is.
  // A program carrying a bearer token and no cookie is not a browser being steered, and is not asked.
  app.addHook('onRequest', async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (method_isSafe(request.method)) return;
    if (!cookie_carried(request.headers.cookie)) return;
    await door.elsewhere_refuse(request, reply);
  });

  pageRoutes_register(app, door);
  berthRoutes_register(app, door);
  tokenRoutes_register(app, door);
  loginRoute_register(app, door);
  sessionRoutes_register(app, door);
  bootRoute_register(app, door);
  await mountRoutes_register(app, door);

  app.addHook('onReady', async (): Promise<void> => {
    // The session's wire: the upgrade is relayed byte for byte to the daemon,
    // with the token on the upgrade URL, which the daemon reads.
    app.server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer): void => { wireUpgrade_relay(door, request, socket, head); });
    doorSweep_start(app, door);
  });

  return { app, registry, adopt: sessions_adopt, tokens, grants };
}
