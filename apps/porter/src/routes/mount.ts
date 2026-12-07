/**
 * @file `/s/<key>/…`: the session itself, proxied to its daemon on loopback, and the session's wire.
 *
 * The argus page and its assets, the `/vfs` byte route, and the WebSocket wire, proxied to the daemon. The attach
 * token is put on the proxied `/vfs` query and the proxied upgrade URL by the porter; the browser never holds it. A
 * body goes on as it arrives, never parsed, held or refused by size (the daemon's own limit on `POST /vfs` is the
 * only one), and an answer that stops part way is a line in the porter's log (relay.ts). The cookie gates it all: a
 * browser reaches only the session its cookie names, and a request with none is sent to the door.
 *
 * Key components:
 * - mountRoutes_register: registers `/s/<key>/*` (in a scope of its own, whose bodies go on as streams) and `/s/<key>`.
 * - wireUpgrade_relay: relays a WebSocket upgrade under `/s/<key>/` byte for byte to the daemon, held under its grant.
 * - mountUrl_split, upstreamPath_build, berthHttp_derive: where a request under the mount goes upstream.
 * - soundOverride_read: the deployment's own copy of a sound the page asks for.
 *
 * Typical usage:
 * ```ts
 * await mountRoutes_register(app, door);
 * app.server.on('upgrade', (request, socket, head) => { wireUpgrade_relay(door, request, socket, head); });
 * ```
 *
 * Dependencies: `@fastify/reply-from` (registered on the application); node:net for the wire; node:fs/promises for
 * the sounds folder; relay.ts for streamed bodies and what a broken answer is said as.
 *
 * @module
 */

import { readdir, readFile } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { connect as net_connect, type Socket } from 'node:net';
import { basename, join } from 'node:path';
import type { Duplex, Readable } from 'node:stream';

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { FrameCloser, type GrantNamed } from '../grants.js';
import type { Berth } from '../host/sessionHost.js';
import { origin_isDoors, originRefusal_say } from '../origin.js';
import type { SessionEntry } from '../registry.js';
import { answer_watch, bodyStream_pass, relayBreak_format, relayFailure_describe, relayTarget_name, relayTimeout_derive } from '../relay.js';
import type { DoorContext, EntryRecovery } from './context.js';

/** What the door says when a session's daemon is gone. */
const SESSION_ENDED: string = 'your session ended; log in to start it again';

/** How long a wire whose grant ended may take to finish its frame and close, before both sockets are destroyed. */
const WIRE_CLOSE_BOUND_MS: number = 2000;

/** The sound types the page asks for, and what each is served as. */
const SOUND_TYPES: Readonly<Record<string, string>> = { mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg' };

/**
 * A sound the deployment keeps, as served.
 *
 * @example
 * ```ts
 * const sound: SoundServed = { bytes: Buffer.from(''), type: 'audio/mpeg' };
 * ```
 */
export interface SoundServed {
  /** The file's bytes. */
  bytes: Buffer;
  /** Its content type. */
  type: string;
}

/**
 * A request URL under `/s/`, split.
 *
 * @example
 * ```ts
 * const split: MountSplit = { key: '0123456789abcdef', rest: '/vfs?path=/home' };
 * ```
 */
export interface MountSplit {
  /** The session key. */
  key: string;
  /** The rest, beginning with `/`, query included. */
  rest: string;
}

/**
 * The upstream base for a berth: its `ws://host:port` as `http://`.
 *
 * @param berth - The berth.
 * @returns The daemon's HTTP origin.
 *
 * @example
 * ```ts
 * berthHttp_derive({ identity, url: 'ws://127.0.0.1:4444', token }); // 'http://127.0.0.1:4444'
 * ```
 */
export function berthHttp_derive(berth: Berth): string {
  return berth.url.replace(/^ws/, 'http');
}

/**
 * The path to hand the daemon for a request under a session's mount, the
 * token added where the daemon wants it.
 *
 * @param rest - The path after `/s/<key>/`, query included.
 * @param token - The session's attach token.
 * @returns The upstream path, always beginning with `/`.
 *
 * @example
 * ```ts
 * upstreamPath_build('/vfs?path=/home', 'T'); // '/vfs?path=%2Fhome&token=T'
 * ```
 */
export function upstreamPath_build(rest: string, token: string): string {
  const path: string = rest.startsWith('/') ? rest : `/${rest}`;
  const cut: number = path.indexOf('?');
  const pathname: string = cut === -1 ? path : path.slice(0, cut);
  const query: URLSearchParams = new URLSearchParams(cut === -1 ? '' : path.slice(cut + 1));
  if (pathname === '/vfs' || pathname === '/backend' || pathname === '/') {
    // The byte route and the backend's name are token-gated; the wire's upgrade lands on `/`.
    query.set('token', token);
  }
  const text: string = query.toString();
  return text.length > 0 ? `${pathname}?${text}` : pathname;
}

/**
 * The deployment's own copy of a sound the page asks for, when it has one:
 * `sounds/<name>.<mp3|wav|ogg>` under the session, read from the sounds
 * folder. A name is taken as a bare file name only, so no path climbs out.
 * `sounds/index.json` names the files the folder has, so the page knows
 * which of its sounds the deployment keeps and synthesizes the rest.
 *
 * @param soundsDir - The deployment's sounds folder, or null for none.
 * @param rest - The path after `/s/<key>/`, query included.
 * @returns The bytes and their type, or null when the page's own is served.
 *
 * @example
 * ```ts
 * await soundOverride_read('/srv/sounds', '/sounds/press.mp3'); // { bytes, type: 'audio/mpeg' }
 * ```
 */
export async function soundOverride_read(soundsDir: string | null, rest: string): Promise<SoundServed | null> {
  if (soundsDir === null) return null;
  // The rest as the mount splits it begins with a slash (`/sounds/press.mp3`).
  const path: string = (rest.split('?')[0] ?? '').replace(/^\/+/, '');
  // The page asks which sounds the deployment keeps: it plays those recordings and synthesizes the rest itself.
  if (path === 'sounds/index.json') {
    try {
      const names: string[] = (await readdir(soundsDir)).filter((name: string): boolean => /^[A-Za-z0-9_-]+\.(mp3|wav|ogg)$/.test(name)).sort();
      return { bytes: Buffer.from(`${JSON.stringify({ files: names })}\n`), type: 'application/json; charset=utf-8' };
    } catch {
      return null;
    }
  }
  const match: RegExpMatchArray | null = path.match(/^sounds\/([A-Za-z0-9_-]+)\.(mp3|wav|ogg)$/);
  if (match === null) return null;
  const name: string = `${match[1]}.${match[2]}`;
  if (basename(name) !== name) return null;
  try {
    return { bytes: await readFile(join(soundsDir, name)), type: SOUND_TYPES[match[2] as string] as string };
  } catch {
    // Not in the folder: the page's own sound is served.
    return null;
  }
}

/**
 * Splits a request URL under `/s/` into its key and the rest.
 *
 * @param url - The request URL, query included.
 * @returns The key and the rest (beginning with `/`), or null when the URL
 *   is not under `/s/<key>/`.
 *
 * @example
 * ```ts
 * mountUrl_split('/s/0123456789abcdef/vfs'); // { key: '0123456789abcdef', rest: '/vfs' }
 * ```
 */
export function mountUrl_split(url: string): MountSplit | null {
  const match: RegExpMatchArray | null = /^\/s\/([0-9a-f]{16})(\/.*)?$/.exec(url) as RegExpMatchArray | null;
  if (match === null) return null;
  return { key: match[1] ?? '', rest: match[2] ?? '/' };
}

/**
 * Relays one request under a session's mount to its daemon, or answers it from the deployment's sounds.
 *
 * @param door - The door's context.
 * @param request - The request.
 * @param reply - Its answer.
 * @returns The answer.
 */
async function mount_relay(door: DoorContext, request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
  const { registry, config, options } = door;
  const split: MountSplit | null = mountUrl_split(request.url);
  if (split === null || door.requestKey_read(request) !== split.key) {
    return reply.redirect('/login', 302);
  }
  const entry: SessionEntry | null = registry.get(split.key);
  if (entry === null) {
    return reply.code(404).send({ error: 'no session behind that key' });
  }
  registry.activity_note(entry.key);
  // The deployment's own beeps, when it keeps them, in place of the page's.
  const sound: SoundServed | null = await soundOverride_read(config.soundsDir, split.rest);
  if (sound !== null) return reply.type(sound.type).header('cache-control', 'private, max-age=3600').send(sound.bytes);
  const target: string = relayTarget_name(split.rest);
  const timeout: number | undefined = relayTimeout_derive(request.method);
  return reply.from(upstreamPath_build(split.rest, entry.berth.token), {
    getUpstream: (): string => berthHttp_derive(entry.berth),
    ...(timeout === undefined ? {} : { timeout }),
    // The status is sent once the answer begins; a stop after that can
    // only be counted and said here, in the porter's own log.
    onResponse: (_request: unknown, _reply: unknown, res: { stream: Readable }): void => {
      const stated: number = Number(reply.getHeader('content-length'));
      void reply.send(answer_watch(res.stream, (sentBytes: number, cause: string): void => {
        options.log?.(`${entry.user}'s session: ${relayBreak_format({ target, sentBytes, statedBytes: Number.isFinite(stated) ? stated : undefined, cause })}`);
      }));
    },
    // The daemon behind the entry did not answer: ask the host who is up
    // now instead of handing the browser a bare 500 for a dead port.
    onError: (_failed: unknown, error: { error: Error }): void => {
      void door.entry_recover(entry).then((outcome: EntryRecovery): void => {
        if (outcome === 'moved') {
          void reply.redirect(request.url, 307);
        } else if (outcome === 'gone') {
          void reply.redirect(`/login?reason=${encodeURIComponent(SESSION_ENDED)}`, 303);
        } else {
          const said: string = relayFailure_describe(error.error);
          options.log?.(`${entry.user}'s session: ${said}: ${request.method} ${target}`);
          void reply.code(502).send({ error: said });
        }
      }).catch((): void => {
        const said: string = relayFailure_describe(error.error);
        options.log?.(`${entry.user}'s session: ${said}: ${request.method} ${target}`);
        void reply.code(502).send({ error: said });
      });
    },
  });
}

/**
 * Registers the session's mount: `/s/<key>/*` in a scope of its own, whose bodies go on as streams (relay.ts), so
 * a file posted to `/vfs` is never parsed, held or refused by size here; and `/s/<key>`, sent to its directory.
 *
 * @param app - The application.
 * @param door - The door's context.
 * @returns When the scope is registered.
 *
 * @example
 * ```ts
 * await mountRoutes_register(app, door);
 * ```
 */
export async function mountRoutes_register(app: FastifyInstance, door: DoorContext): Promise<void> {
  // The session itself, over HTTP: the page, its assets, and /vfs. Its own
  // scope, whose bodies go on as streams (relay.ts): a file posted to /vfs
  // is never parsed, held or refused by size here.
  await app.register(async (scope: FastifyInstance): Promise<void> => {
    bodyStream_pass(scope);
    scope.all('/s/:key/*', (request: FastifyRequest, reply: FastifyReply): Promise<unknown> => mount_relay(door, request, reply));
  });
  app.all('/s/:key', async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    // The mount without its slash: the page's relative addresses need the
    // directory, so send the browser to it.
    const key: string = (request.params as { key: string }).key;
    await reply.redirect(`/s/${key}/`, 302);
  });
}

/**
 * Relays a WebSocket upgrade under a session's mount byte for byte to the daemon, with the token on the upgrade
 * URL, which the daemon reads. The wire is held under the grant its cookie came with: when the grant ends, the
 * browser's input stops at once, the daemon's frame under way may finish and a close frame (4401, signed out)
 * follows, and both sockets are gone within a bound.
 *
 * @param door - The door's context.
 * @param request - The upgrade request.
 * @param socket - The browser's socket.
 * @param head - The first bytes after the upgrade's head.
 *
 * @example
 * ```ts
 * app.server.on('upgrade', (request, socket, head) => { wireUpgrade_relay(door, request, socket, head); });
 * ```
 */
export function wireUpgrade_relay(door: DoorContext, request: IncomingMessage, socket: Duplex, head: Buffer): void {
  const { registry, grants, origins, options } = door;
  const split: MountSplit | null = mountUrl_split(request.url ?? '/');
  const entry: SessionEntry | null = split === null ? null : registry.get(split.key);
  const held: GrantNamed | null = door.requestGrant_read(request.headers);
  if (split === null || entry === null || held?.key !== split.key) {
    socket.destroy();
    return;
  }
  // The wire is opened on the cookie: it must be opened from the door's own page (or by a chell that
  // says it stands at this door), never from a page somewhere else that a browser was led to.
  if (!origin_isDoors(door.originLines_read(request), origins.origins)) {
    options.log?.(`refused a wire to ${entry.user}'s session: ${originRefusal_say(door.originLines_read(request), origins)}`);
    socket.write('HTTP/1.1 403 Forbidden\r\nconnection: close\r\ncontent-length: 0\r\n\r\n');
    socket.destroy();
    return;
  }
  const target: URL = new URL(entry.berth.url);
  // A wire open is a surface on the session; the idle sweep never ends
  // a session with one, however quiet it is.
  registry.wire_count(entry.key, 1);
  let counted: boolean = true;
  const wire_release = (): void => {
    if (!counted) return;
    counted = false;
    registry.wire_count(entry.key, -1);
  };
  socket.once('close', wire_release);
  // Set once the wire's grant ends: from then nothing more of the browser's reaches the berth.
  let revoked: boolean = false;
  const upstream: Socket = net_connect(Number(target.port), target.hostname, (): void => {
    // A grant that ended before the berth answered the connect opens nothing.
    if (revoked) {
      upstream.destroy();
      socket.destroy();
      return;
    }
    const path: string = upstreamPath_build(split.rest, entry.berth.token);
    const lines: string[] = [`${request.method ?? 'GET'} ${path} HTTP/1.1`];
    for (const [name, value] of Object.entries(request.headers)) {
      // Where the browser came from has been checked here, against the door's own name; the session
      // behind the door does not know that name and is not asked to.
      if (name.toLowerCase() === 'origin') continue;
      lines.push(`${name}: ${Array.isArray(value) ? value.join(', ') : value ?? ''}`);
    }
    upstream.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (head.length > 0) upstream.write(head);
    socket.pipe(upstream);
    // The daemon's frames pass through a closer: when the grant this wire was opened under ends, the
    // frame under way finishes, a close frame (4401, signed out) follows, and the wire ends.
    upstream.pipe(closer).pipe(socket);
  });
  const closer: FrameCloser = new FrameCloser();
  closer.once('end', (): void => { upstream.destroy(); });
  // The grant ends: the browser's input stops at once, the daemon's frame under way may finish and a close
  // frame (4401) follows, and whatever happens, both sockets are gone within a bound.
  const wire_revoke = (): void => {
    if (revoked) return;
    revoked = true;
    socket.unpipe(upstream);
    socket.pause();
    closer.close_request('signed out');
    const bound: NodeJS.Timeout = setTimeout((): void => { upstream.destroy(); socket.destroy(); }, WIRE_CLOSE_BOUND_MS);
    bound.unref();
  };
  const grant_letGo: () => void = grants.connection_hold(held.id, { connection_close: (): void => { wire_revoke(); } });
  socket.once('close', grant_letGo);
  upstream.on('error', (): void => {
    socket.destroy();
    // The surface reconnects on its own; let it find the live berth.
    void door.entry_recover(entry).catch((): void => undefined);
  });
  upstream.once('close', (): void => { wire_release(); socket.destroy(); });
  socket.on('error', (): void => { upstream.destroy(); });
}
