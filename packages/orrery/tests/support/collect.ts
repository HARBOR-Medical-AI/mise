/**
 * @file Whether something is still held: the collector run on demand, so a
 * test can say a closed scene's graphics context is no longer reachable.
 */
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

setFlagsFromString('--expose-gc');
/** The collector, as a fresh context exposes it once the flag is set. */
const collect: () => void = runInNewContext('gc') as () => void;

/** How many times the collector is run before what is still held is called held. */
const PASSES: number = 5;

/**
 * Says which of the watched things are still held once the collector has run.
 * One run need not take everything unreachable: what only a weak table or a
 * weak reference led to can wait for the next, so the collector runs again,
 * a turn of the event loop between, until nothing watched is held or
 * PASSES runs have been made. Something truly held stays held through all.
 *
 * @param watched - Weak references to the things.
 * @returns For each, whether it is still held.
 */
export async function held_still(watched: ReadonlyArray<WeakRef<object>>): Promise<boolean[]> {
  let held: boolean[] = watched.map((): boolean => true);
  for (let pass: number = 0; pass < PASSES && held.includes(true); pass += 1) {
    // A weak reference keeps its target to the end of the job that made it.
    await new Promise<void>((done: () => void): void => { setTimeout(done, 0); });
    collect();
    held = watched.map((one: WeakRef<object>): boolean => one.deref() !== undefined);
  }
  return held;
}
