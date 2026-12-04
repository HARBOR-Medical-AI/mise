/**
 * @file The WebGL contexts an image engine draws with are found while it
 * stands and lost once it closes: Cornerstone's pool and a vtk window's view.
 */
import { describe, it, expect } from '@jest/globals';
import { cornerstoneContexts_find, glContext_find, glContexts_lose } from '../../src/features/image/glContexts.js';

/** A context that counts how often it was lost. */
const gl_make = (): { getExtension: (name: string) => { loseContext: () => void } | null; lost: number } => {
  const gl = { lost: 0, getExtension: (name: string): { loseContext: () => void } | null => (name === 'WEBGL_lose_context' ? { loseContext: (): void => { gl.lost += 1; } } : null) };
  return gl;
};

describe('the image engines\' contexts', () => {
  it('finds every context of a Cornerstone engine\'s pool and loses each once', () => {
    const contexts = Array.from({ length: 7 }, gl_make);
    const engine = { contextPool: { getAllContexts: () => contexts.map((gl) => ({ getOpenGLRenderWindow: () => ({ getContext: () => gl }) })) } };
    const found = cornerstoneContexts_find(engine);
    expect(found).toHaveLength(7);
    glContexts_lose(found);
    expect(contexts.every((gl) => gl.lost === 1)).toBe(true);
  });

  it('finds the pool of the engine that renders, behind the one a caller holds', () => {
    const gl = gl_make();
    const engine = { _implementation: { contextPool: { getAllContexts: () => [{ getOpenGLRenderWindow: () => ({ getContext: () => gl }) }] } } };
    expect(cornerstoneContexts_find(engine)).toEqual([gl]);
  });

  it('finds nothing in an engine without a pool, or in nothing', () => {
    expect(cornerstoneContexts_find(null)).toEqual([]);
    expect(cornerstoneContexts_find({})).toEqual([]);
    expect(cornerstoneContexts_find({ contextPool: { getAllContexts: () => [{ getOpenGLRenderWindow: () => null }] } })).toEqual([]);
  });

  it('finds a vtk window\'s context through its first view', () => {
    const gl = gl_make();
    expect(glContext_find([{ getContext: () => gl }])).toBe(gl);
    expect(glContext_find([])).toBeNull();
    expect(glContext_find(undefined)).toBeNull();
    glContexts_lose([glContext_find([{ getContext: () => gl }]), null]);
    expect(gl.lost).toBe(1);
  });
});
