/**
 * @file The frame's marks: the art above the first prompt for each kind of session, the favicons, and the surface's name.
 *
 * Key components:
 * - `SPLASH_BRAIN`, `SPLASH_TD`: the art above the first prompt.
 * - `favicon_set`, `TD_FAVICON`, `FRAME_FAVICON`, `SURFACE_NAME`, `aboutFace_fill`: the favicons, the name, the about face.
 *
 * Typical usage:
 * ```ts
 * terminal.splash_write(SPLASH_BRAIN);
 * ```
 *
 * Dependencies: the brand marks (`assets/brand/`), the attach facts (`calypso/client.ts`).
 *
 * @module
 */
import { logo_linesRender } from '@fnndsc/menu/logo';
import { tdMark_linesRender } from '@fnndsc/menu/logo/td';

import { type AttachInfo, attachBackend_get } from '../calypso/client.js';

/**
 * What the console shows above the first prompt: the ChRIS brain at rest,
 * the same art a TTY boot and the porter's greeter draw, with the
 * session's own greeting beside it from the kernel's `motd` — who you
 * are, what you hold, what is running, a fortune. Nothing written here
 * about projections: the brain says ChRIS, the pane's title says ARGUS.
 */
export const SPLASH_BRAIN: string[] = logo_linesRender(true);

/** The stratus composition's splash: the Trusted Domain mark in the driver's ring. */
export const SPLASH_TD: string[] = tdMark_linesRender(true);

/** The stratus composition's tab mark: the same TD mark (docs/stratus.adoc, D11). */
export const TD_FAVICON: string = new URL('../assets/brand/td-oci.svg', import.meta.url).href;

/** The frame's own tab mark: a rounded LCARS block in the frame's blue, no backend's logo. */
export const FRAME_FAVICON: string = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#000"/><rect x="6" y="14" width="52" height="36" rx="18" fill="#20bdef"/><rect x="34" y="14" width="24" height="36" fill="#20bdef"/></svg>')}`;

/**
 * Points the tab's mark somewhere else (the page's own is ChRIS's).
 *
 * @param href - The mark's URL.
 *
 * @example
 * ```ts
 * if (s.stratus) favicon_set(TD_FAVICON);
 * ```
 */
export function favicon_set(href: string): void {
  for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="icon"], link[rel="apple-touch-icon"]')) link.href = href;
}

/** What this surface calls itself in the greeting. */
export const SURFACE_NAME: string = 'ARGUS';

/**
 * Fills the about face: the mise stack and its versions, this bundle's
 * git hash and build time, the wire contract, and the page's credits.
 *
 * @param attach - The attach ack, carrying the daemon's stack report.
 *
 * @example
 * ```ts
 * aboutFace_fill(s.attached.attach);
 * ```
 */
export function aboutFace_fill(attach: AttachInfo): void {
  // The rows container only: the face's static footer (the attribution,
  // moved up from the page bottom) stays untouched.
  const face: HTMLElement | null = document.getElementById('about-rows');
  if (face === null) {
    return;
  }
  face.replaceChildren();
  // The packages the session runs: ChRIS's own (cumin, salsa, chili) only
  // under the ChRIS composition, where they are what the session is made of.
  const chrisStack: boolean = attachBackend_get(attach) === 'chris';
  const stack: Record<string, string | undefined> = {
    ...(chrisStack ? { cumin: attach.stack?.cumin, salsa: attach.stack?.salsa, chili: attach.stack?.chili } : {}),
    brasa: attach.stack?.brasa,
    calypso: attach.stack?.calypso,
    chell: attach.stack?.chell,
  };
  const rows: Array<[string, string]> = [];
  for (const [name, version] of Object.entries(stack)) {
    if (version !== undefined) {
      rows.push([name.toUpperCase(), version]);
    }
  }
  rows.push(
    ['MENU', __ARGUS_MENU__],
    ['ARGUS', `${__ARGUS_GIT__} · ${__ARGUS_BUILT__}Z`],
    ['WIRE', `V${attach.protocolVersion}`],
  );
  if (attach.stack?.build !== undefined) {
    rows.push(['BUILD', attach.stack.build]);
  }
  for (const [label, value] of rows) {
    const row: HTMLDivElement = document.createElement('div');
    row.className = 'telemetry-row';
    const name: HTMLSpanElement = document.createElement('span');
    name.className = 'telemetry-label';
    name.textContent = label;
    const figure: HTMLSpanElement = document.createElement('span');
    figure.className = 'telemetry-value';
    figure.textContent = value;
    // A narrow header elides a long value rather than wrapping it; the
    // whole fact stays reachable on hover.
    figure.title = value;
    row.append(name, figure);
    face.appendChild(row);
  }
}
