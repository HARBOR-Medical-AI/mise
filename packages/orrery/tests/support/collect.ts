/**
 * @file Whether something is still held: the collector run on demand, so a
 * test can say a closed scene's graphics context is no longer reachable.
 */
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

setFlagsFromString('--expose-gc');
/** The collector, as a fresh context exposes it once the flag is set. */
const collect: () => void = runInNewContext('gc') as () => void;

/**
 * Says which of the watched things are still held once the collector has run.
 *
 * @param watched - Weak references to the things.
 * @returns For each, whether it is still held.
 */
export async function held_still(watched: ReadonlyArray<WeakRef<object>>): Promise<boolean[]> {
  // A weak reference keeps its target to the end of the job that made it.
  await new Promise<void>((done: () => void): void => { setTimeout(done, 0); });
  collect();
  return watched.map((one: WeakRef<object>): boolean => one.deref() !== undefined);
}
