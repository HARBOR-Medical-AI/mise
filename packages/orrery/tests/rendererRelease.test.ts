/**
 * @file A closed scene lets its renderer go: what it holds on the card while
 * the context still answers, then the context, then its canvas.
 */
import { describe, it, expect } from '@jest/globals';
import { renderer_release } from '../src/draw/release.js';

describe('renderer_release', () => {
  it('disposes, then loses the context, then takes the canvas away, each once', () => {
    const said: string[] = [];
    const renderer = {
      dispose: (): void => { said.push('dispose'); },
      forceContextLoss: (): void => { said.push('forceContextLoss'); },
      domElement: { remove: (): void => { said.push('remove'); } } as unknown as HTMLCanvasElement,
    };
    renderer_release(renderer);
    expect(said).toEqual(['dispose', 'forceContextLoss', 'remove']);
  });
});
