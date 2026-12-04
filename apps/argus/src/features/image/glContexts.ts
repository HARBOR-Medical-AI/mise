/**
 * @file The WebGL contexts an image engine draws with, found and let go when
 * it closes.
 *
 * A browser keeps only so many WebGL contexts (Chromium, sixteen) and drops
 * the oldest when another is made. vtk's delete and Cornerstone's destroy
 * free what they drew but leave each context to the collector, so a closed
 * viewer's contexts counted against every viewer opened after it until
 * garbage was collected: Cornerstone alone keeps a pool of seven per engine.
 * They are found while the engine stands and lost once it is gone.
 *
 * Key components:
 * - glContext_find: the context a vtk render window's first view draws with.
 * - cornerstoneContexts_find: every context of a Cornerstone engine's pool.
 * - glContexts_lose: lets each go.
 *
 * Typical usage:
 * ```ts
 * const contexts: GlContext[] = cornerstoneContexts_find(engine);
 * engine.destroy();
 * glContexts_lose(contexts);
 * ```
 *
 * Dependencies: none; each reader takes what it is given as unknown and
 * checks its shape, since neither library publishes these parts' types.
 *
 * @module
 */

/** A WebGL context, as much of it as letting it go needs. */
export type GlContext = Pick<WebGLRenderingContext, 'getExtension'>;

/**
 * Calls a method a value has, by name, or answers undefined.
 *
 * @param value - The value.
 * @param method - The method's name.
 * @returns What it answered.
 */
function method_call(value: unknown, method: string): unknown {
  if (typeof value !== 'object' || value === null || !(method in value)) return undefined;
  const called: unknown = Reflect.get(value, method);
  return typeof called === 'function' ? Reflect.apply(called, value, []) : undefined;
}

/**
 * Whether a value is a WebGL context that can be let go.
 *
 * @param value - The value.
 * @returns True for one.
 */
function glContext_is(value: unknown): value is GlContext {
  return typeof value === 'object' && value !== null && 'getExtension' in value && typeof value.getExtension === 'function';
}

/**
 * The context a vtk render window's first view draws with.
 *
 * @param views - The render window's views (`renderWindow.getViews()`).
 * @returns The context, or null when it has none.
 *
 * @example
 * ```ts
 * const gl: GlContext | null = glContext_find(renderWindow.getViews());
 * ```
 */
export function glContext_find(views: unknown): GlContext | null {
  if (!Array.isArray(views)) return null;
  const gl: unknown = method_call(views[0], 'getContext');
  return glContext_is(gl) ? gl : null;
}

/**
 * Every context in a Cornerstone engine's pool: each offscreen window's
 * OpenGL window and its context. The engine a caller holds stands in front
 * of the one that renders (its `_implementation`); either is read.
 *
 * @param engine - The rendering engine, or null.
 * @returns The contexts; none for an engine with no pool.
 *
 * @example
 * ```ts
 * const contexts: GlContext[] = cornerstoneContexts_find(this.renderingEngine);
 * ```
 */
export function cornerstoneContexts_find(engine: unknown): GlContext[] {
  if (typeof engine !== 'object' || engine === null) return [];
  if (!('contextPool' in engine)) return '_implementation' in engine && engine._implementation !== engine ? cornerstoneContexts_find(engine._implementation) : [];
  const windows: unknown = method_call(engine.contextPool, 'getAllContexts');
  if (!Array.isArray(windows)) return [];
  const contexts: GlContext[] = [];
  for (const window of windows) {
    const gl: unknown = method_call(method_call(window, 'getOpenGLRenderWindow'), 'getContext');
    if (glContext_is(gl)) contexts.push(gl);
  }
  return contexts;
}

/**
 * Lets each context go: lost at once, never left for the collector.
 *
 * @param contexts - The contexts.
 *
 * @example
 * ```ts
 * glContexts_lose(contexts);
 * ```
 */
export function glContexts_lose(contexts: ReadonlyArray<GlContext | null>): void {
  for (const gl of contexts) gl?.getExtension('WEBGL_lose_context')?.loseContext();
}
