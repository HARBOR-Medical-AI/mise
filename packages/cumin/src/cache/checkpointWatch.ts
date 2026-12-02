/**
 * @file The throttled writer a cache checkpoint keeps while the cache changes.
 *
 * A cache that is checkpointed to disk is written a while after it changes,
 * never more often than a floor, and the last change is never dropped. The
 * writer is bound to the identity connected when it starts: once another has
 * connected, the cache holds the other's work and nothing more is written
 * under the first's name, and at a change of identity the writer retires.
 *
 * Key components:
 * - CheckpointSource: the cache being watched, as far as the writer needs it.
 * - checkpointWatch_start: starts the writer; returns its stop.
 *
 * Typical usage:
 * ```ts
 * const watch_stop: () => void = checkpointWatch_start(listCache_get, (): Promise<void> => listCheckpoint_save(identity, root), 2000, 10_000);
 * ```
 *
 * Dependencies: the identity epoch (`connect/identityEpoch`). The save it is
 * given does the writing; this module touches no file itself.
 *
 * @module
 */
import { identityCache_usable, identityChange_listen, identityEpoch_get } from '../connect/identityEpoch';

/**
 * The cache a checkpoint writer watches: it says when it changes.
 *
 * @example
 * ```ts
 * const source: CheckpointSource = listCache_get();
 * ```
 */
export interface CheckpointSource {
  /** Adds a listener told of every change; returns its removal. */
  changeListener_add(listener: () => void): () => void;
}

/**
 * Starts a throttled checkpoint writer for a cache's changes: a write at
 * least `delayMs` after the first pending change, and no more often than
 * once per `floorMs`, the last change never dropped. A save that fails is
 * left for the next change to retry.
 *
 * Installed only by the session's own identity's work: a warm-up that
 * outlived a change of identity (its restore came back after someone else
 * connected) watches nothing, and writes nothing under its name.
 *
 * @param cacheRead - Reads the cache whose changes are written; read only once the work may write it, so
 *   work that may not (elevated, or begun under another identity) makes no cache and no listener.
 * @param save - Writes the checkpoint.
 * @param delayMs - Debounce interval in milliseconds.
 * @param floorMs - Minimum spacing between two writes.
 * @returns Stops watching and cancels a pending save.
 *
 * @example
 * ```ts
 * const watch_stop: () => void = checkpointWatch_start(queryIndex_get, (): Promise<void> => queryIndexCheckpoint_save(identity, root), 2000, 10_000);
 * watch_stop();
 * ```
 */
export function checkpointWatch_start(cacheRead: () => CheckpointSource, save: () => Promise<void>, delayMs: number, floorMs: number): () => void {
  if (!identityCache_usable()) return (): void => undefined;
  let timer: NodeJS.Timeout | null = null;
  let lastWrite: number = 0;
  // The identity this watcher writes for is the one connected when it was started. Once another has
  // connected, what the cache holds is the other's: nothing more is written under this name.
  const began: number = identityEpoch_get();
  const listener_remove: () => void = cacheRead().changeListener_add((): void => {
    if (timer || identityEpoch_get() !== began) return;
    const wait: number = Math.max(delayMs, lastWrite + floorMs - Date.now());
    timer = setTimeout((): void => {
      timer = null;
      lastWrite = Date.now();
      if (identityEpoch_get() !== began) return;
      void save().catch((): void => { /* next mutation retries */ });
    }, wait);
    timer.unref();
  });
  const watch_stop = (): void => {
    listener_remove();
    if (timer) clearTimeout(timer);
    timer = null;
    retire_remove();
  };
  // Retired at a change of identity: the cache it watched is no longer the one it writes for.
  const retire_remove: () => void = identityChange_listen(watch_stop);
  return watch_stop;
}
