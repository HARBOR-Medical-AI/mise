/**
 * @jest-environment jsdom
 */
/**
 * @file A closed volume viewer lets its niivue go: its listeners and
 * observers (niivue's cleanup) and the WebGL context its cleanup leaves to
 * the collector, once however often it is disposed, and also when it is
 * disposed while niivue is still attaching.
 */
import { beforeEach, describe, it, expect, jest } from '@jest/globals';

/** What each niivue made was asked to do. */
const made: Array<{ cleanups: number; lost: number }> = [];
/** Set, attachToCanvas waits on this before it resolves. */
let attachGate: Promise<void> | null = null;

/** A niivue stood in: a context it holds, a cleanup that is counted. */
class FakeNiivue {
  public readonly volumes: Array<{ dims: number[] }> = [{ dims: [3, 8, 8, 4] }];
  public readonly sliceTypeMultiplanar: number = 3;
  public onLocationChange: (location: unknown) => void = (): void => undefined;
  public readonly _gl: { getExtension: (name: string) => { loseContext: () => void } | null };
  private readonly mark: { cleanups: number; lost: number } = { cleanups: 0, lost: 0 };

  public constructor() {
    made.push(this.mark);
    this._gl = { getExtension: (name: string) => (name === 'WEBGL_lose_context' ? { loseContext: (): void => { this.mark.lost += 1; } } : null) };
  }

  public async attachToCanvas(): Promise<void> { await attachGate; }
  public async loadVolumes(): Promise<void> { /* the volume came */ }
  public setSliceType(): void { /* drawn */ }
  public cleanup(): void { this.mark.cleanups += 1; }
}

jest.unstable_mockModule('@niivue/niivue', () => ({ Niivue: FakeNiivue }));

const { NiivueEngine } = await import('../../src/features/image/niivueEngine.js');
type ImageEngineHost = import('../../src/features/image/engine.js').ImageEngineHost;

const host: ImageEngineHost = {
  source: { url_resolve: (file: string): string => `/vfs?path=${encodeURIComponent(file)}` },
  readout_set: (): void => undefined,
  progress_set: (): void => undefined,
  note: (): void => undefined,
  regard: (): void => undefined,
  probe_set: (): void => undefined,
};

beforeEach((): void => {
  made.length = 0;
  attachGate = null;
  document.body.replaceChildren();
});

describe('a niivue viewer disposed', () => {
  it('cleans its niivue up and loses its context once, however often it is disposed', async () => {
    const engine = new NiivueEngine(host, '/home/u/sphere.nii.gz');
    await engine.open(document.body.appendChild(document.createElement('section')));
    expect(made).toEqual([{ cleanups: 0, lost: 0 }]);
    engine.dispose();
    engine.dispose();
    expect(made).toEqual([{ cleanups: 1, lost: 1 }]);
  });

  it('disposed while niivue attaches, lets go of what it made once the attach ends', async () => {
    let attached: () => void = (): void => undefined;
    attachGate = new Promise<void>((resolve): void => { attached = resolve; });
    const engine = new NiivueEngine(host, '/home/u/sphere.nii.gz');
    const opened: Promise<void> = engine.open(document.body.appendChild(document.createElement('section')));
    for (let i = 0; i < 50 && made.length === 0; i++) await new Promise<void>((resolve): void => { setTimeout(resolve, 0); });
    expect(made.length).toBe(1);
    engine.dispose();
    attached();
    await opened;
    expect(made).toEqual([{ cleanups: 1, lost: 1 }]);
  });
});
