/**
 * @file The environment variables one mise program hands another: calypso
 * to the chell it starts, porter to a session and its berth container.
 *
 * Each name is read on one side and set on the other, often in different
 * packages; a rename here renames both, where two spellings would let the
 * reader fall back to its default without a word.
 *
 * Key components:
 * - ATTACH_TOKEN_ENV: the attach token a daemon hands the chell it starts.
 * - TERMINAL_ID_ENV, CONSOLE_ENV: which browser terminal, or the daemon's console, a chell is.
 * - HOST_CONTROL_ENV: the operator's host policy for a daemon.
 * - DOOR_HOST_ENV: the door's address a session's links are made with.
 * - BERTH_ANCHORS_ENV, BERTH_OUTGOING_ENV, BERTH_IMAGE_ENV: a berth container's folders and image.
 *
 * Typical usage:
 * ```ts
 * spawn(chell, args, { env: { ...process.env, [CONSOLE_ENV]: '1', [ATTACH_TOKEN_ENV]: token } });
 * ```
 *
 * Dependencies: none.
 *
 * @module
 */

/** The attach token a daemon hands the chell it starts (calypso sets it; chell reads and drops it). */
export const ATTACH_TOKEN_ENV: string = 'CHELL_ATTACH_TOKEN';

/** The id of the browser terminal a chell runs in (calypso sets it; chell and brasa's berth processes read it). */
export const TERMINAL_ID_ENV: string = 'CHELL_TERMINAL';

/** `1` when a chell is the daemon's own console (calypso sets it; chell and brasa's berth processes read it). */
export const CONSOLE_ENV: string = 'CHELL_CONSOLE';

/** The operator's host policy for a daemon: `all`, a tier list, or unset (calypso and chell read it; porter passes it). */
export const HOST_CONTROL_ENV: string = 'CALYPSO_HOST_CONTROL';

/** The door's address a session makes its links and door logins with (porter passes it; brasa and chell read it). */
export const DOOR_HOST_ENV: string = 'CHELL_DOOR';

/** Where a berth container downloads each anchor (porter's launcher sets it; brasa's berth reads it). */
export const BERTH_ANCHORS_ENV: string = 'MISE_BERTH_ANCHORS';

/** Where a berth container keeps the person's work to return (porter's launcher sets it; brasa's berth reads it). */
export const BERTH_OUTGOING_ENV: string = 'MISE_BERTH_OUTGOING';

/** The image a berth container runs, recorded at close (porter's launcher sets it; brasa's berth close reads it). */
export const BERTH_IMAGE_ENV: string = 'MISE_BERTH_IMAGE';
