/**
 * @file Where the wire and the byte route are, from where the page is.
 *
 * The daemon serves this bundle, its WebSocket, and `/vfs` from one origin
 * at its root, and for a long time the page said so in absolute terms:
 * `ws://<host>` and `/vfs?…`. Behind a door — the porter, which proxies one
 * identity's daemon under `/s/<identity>/` on an origin it shares with
 * every other identity — the root is somebody else's, and `ws:` on an
 * `https:` page is refused outright. So every address is derived from the
 * page's own: the directory the page was served from is where its daemon
 * answers, whatever prefix stands in front of it, and the socket scheme
 * follows the page's.
 *
 * Kept free of the DOM so it can be proved under jest with a plain
 * location.
 *
 * @module
 */

/** The parts of `window.location` the routes are derived from. */
export interface PageLocation {
  /** `http:` or `https:`. */
  protocol: string;
  /** Host and port, as the page was served. */
  host: string;
  /** The page's path; its directory is the daemon's mount. */
  pathname: string;
  /** The query string, `?` included. */
  search: string;
}

/**
 * The directory the page was served from, with its trailing slash.
 *
 * `/` at the daemon's root; `/s/chris@cube/` behind a door. A page named
 * explicitly (`/s/chris@cube/index.html`) resolves to the same directory.
 *
 * @param pathname - The page's path.
 * @returns The mount, always beginning and ending with `/`.
 */
export function pageMount_derive(pathname: string): string {
  const cut: number = pathname.lastIndexOf('/');
  return cut <= 0 ? '/' : pathname.slice(0, cut + 1);
}

/**
 * Resolves the daemon's WebSocket URL: a `?ws=` override first, else the
 * page's own origin and mount, on the socket scheme the page's implies.
 *
 * @param location - The page's location.
 * @param dev - Whether the `?ws=` dev override is enabled.
 * @returns The WebSocket URL to attach to.
 */
export function wireUrl_resolve(location: PageLocation, dev: boolean = typeof __ARGUS_DEV__ !== 'undefined' && __ARGUS_DEV__): string {
  if (dev) {
    const override: string | null = new URLSearchParams(location.search).get('ws');
    if (override !== null && override.length > 0) {
      return override;
    }
  }
  const scheme: string = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${scheme}://${location.host}${pageMount_derive(location.pathname)}`;
}

/**
 * A byte URL made absolute against the page it is used from. The image
 * loaders need one: `vfsUrl_build` answers relative to the page's mount
 * (`vfs?path=…`), which is right at the root and under a door's
 * `/s/<key>/` prefix alike, and gluing it to the origin instead dropped the
 * slash — `http://host:4180vfs?…` — so every DICOM and NIfTI failed to load.
 *
 * @param url - A URL relative to the page, or already absolute.
 * @param pageHref - The page's own address (`location.href`).
 * @returns The absolute URL.
 */
export function byteUrl_absolute(url: string, pageHref: string): string {
  return new URL(url, pageHref).href;
}

/**
 * Builds the URL serving one path's bytes, relative to the page's mount.
 *
 * The token rides the query only when the page holds one: behind a door the
 * door holds it and puts it on the proxied request itself, and a page that
 * appended an empty token would only be saying so in the URL bar.
 *
 * @param path - The ChRIS path whose bytes are wanted.
 * @param token - The attach token, or the empty string when a door holds it.
 * @returns A URL the browser resolves against the page's own location.
 */
export function vfsUrl_build(path: string, token: string): string {
  const query: string = `path=${encodeURIComponent(path)}`;
  return token.length > 0
    ? `vfs?${query}&token=${encodeURIComponent(token)}`
    : `vfs?${query}`;
}

/**
 * Builds the URL that names the session's backend before the surface builds.
 *
 * @param token - The attach token, or the empty string when a door holds it.
 * @returns A URL the browser resolves against the page's own location.
 */
export function backendUrl_build(token: string): string {
  return token.length > 0 ? `backend?token=${encodeURIComponent(token)}` : 'backend';
}

/**
 * Asks the daemon which backend the session runs over, so the surface draws
 * that composition. A daemon older than the question, or one that cannot be
 * asked, is ChRIS, as the attach answer's absent backend is.
 *
 * @param token - The attach token, or the empty string when a door holds it.
 * @param fetcher - How to ask (the page's fetch).
 * @returns The backend id.
 */
export async function backend_ask(token: string, fetcher: (url: string) => Promise<{ ok: boolean; json(): Promise<unknown> }> = (url: string) => fetch(url)): Promise<string> {
  try {
    const answer = await fetcher(backendUrl_build(token));
    if (!answer.ok) return 'chris';
    const body: unknown = await answer.json();
    const id: unknown = typeof body === 'object' && body !== null ? (body as { backend?: unknown }).backend : null;
    return typeof id === 'string' && id.length > 0 ? id : 'chris';
  } catch {
    return 'chris';
  }
}

/**
 * Builds the URL that brings one path's bytes DOWN as a file: the same
 * route as `vfsUrl_build`, asked for an attachment, which the daemon
 * names after the file. Put behind an anchor's `download`, the browser
 * saves rather than shows.
 *
 * @param path - The ChRIS path whose bytes are wanted on the operator's disk.
 * @param token - The attach token, or the empty string when a door holds it.
 * @returns A URL the browser resolves against the page's own location.
 */
export function downloadUrl_build(path: string, token: string): string {
  return `${vfsUrl_build(path, token)}&download=1`;
}

/**
 * Whether the page came through a door that holds its token.
 *
 * The porter sends a logged-in browser to `…/?door`: no token in the URL,
 * because the door puts the token on the proxied attach itself. The page
 * then attaches at once, with an empty token, rather than asking for one
 * it will never be shown.
 *
 * @param search - The page's query string.
 * @returns True when a door stands in front of this page.
 */
export function door_isPresent(search: string): boolean {
  return new URLSearchParams(search).has('door');
}

/**
 * The address of one of the door's own routes, from where the page is.
 *
 * A door mounts a session two segments below itself — `/s/<key>/` under
 * `/` — so its `login` and `logout` stand two directories up from the
 * page's mount, wherever a front has put the door itself.
 *
 * @param pathname - The page's path.
 * @param leaf - The door route wanted: `login`, `logout`, `restart`, `greet`, or `switch`.
 * @returns An absolute path on this origin.
 */
export function doorUrl_build(pathname: string, leaf: 'login' | 'logout' | 'restart' | 'greet' | 'switch'): string {
  const parts: string[] = pageMount_derive(pathname).split('/').filter((part: string): boolean => part.length > 0);
  const above: string[] = parts.slice(0, -2);
  return `/${above.length > 0 ? `${above.join('/')}/` : ''}${leaf}`;
}
