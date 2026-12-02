/**
 * @file Where the page lands: whether the dashboard is the page's landing, kept for the next visit, and how often the dashboard's tiles refresh.
 *
 * Key components:
 * - `landing_isLauncher`, `landing_set`: whether the page lands on the dashboard.
 * - `DASHBOARD_TICK_MS`: how often the dashboard's tiles refresh.
 *
 * Typical usage:
 * ```ts
 * if (landing_isLauncher()) consoleZoom_toggle();
 * ```
 *
 * Dependencies: the page's local storage.
 *
 * @module
 */

/** The localStorage key remembering where a session begins. */
export const LANDING_STORAGE_KEY: string = 'argus-landing';

/** How often the dashboard re-reads what each domain holds, while it is on stage. */
export const DASHBOARD_TICK_MS: number = 15_000;

/**
 * Whether this browser begins at the launcher.
 *
 * A browser that has never said starts there once: the launcher is the
 * answer to "where am I, what can I do, what next", and the resting
 * workspace answers none of them at once. Having seen it, the operator's
 * own choice stands — the capsule on the launcher itself sets this.
 *
 * @returns True when a session should open on the launcher.
 *
 * @example
 * ```ts
 * startHere_get: landing_isLauncher,
 * ```
 */
export function landing_isLauncher(): boolean {
  try {
    return (window.localStorage.getItem(LANDING_STORAGE_KEY) ?? 'launcher') === 'launcher';
  } catch {
    return true;
  }
}

/**
 * Remembers where a session begins.
 *
 * @param on - True to begin at the launcher, false to begin as last left.
 *
 * @example
 * ```ts
 * startHere_set: landing_set,
 * ```
 */
export function landing_set(on: boolean): void {
  try {
    window.localStorage.setItem(LANDING_STORAGE_KEY, on ? 'launcher' : 'last');
  } catch {
    // A browser without storage still gets the session-long choice.
  }
}
