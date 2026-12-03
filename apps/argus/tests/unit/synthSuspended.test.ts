/**
 * @jest-environment jsdom
 */
/**
 * @file A voice whose audio context the browser holds suspended schedules
 * nothing: its clock stands still, so a voice scheduled on it would wait for
 * its stop time forever, and the page would keep every oscillator, gain and
 * filter of every cue asked. A running context plays the cue.
 */
import { beforeEach, describe, it, expect } from '@jest/globals';
import { SynthVoice, type SynthModel } from '../../src/lcars/synth.js';

/** What the stand-in context was asked to make. */
let made: number = 0;
/** The state the stand-in context reports, and keeps through a resume. */
let state: AudioContextState = 'suspended';

/** An audio node stood in: every param and method answers, connections go nowhere. */
function node_make(): Record<string, unknown> {
  made += 1;
  const param = { value: 0, setValueAtTime: (): void => undefined, setValueCurveAtTime: (): void => undefined, setTargetAtTime: (): void => undefined };
  return { gain: param, frequency: param, Q: param, threshold: param, ratio: param, connect: (): void => undefined, start: (): void => undefined, stop: (): void => undefined };
}

/** An audio context stood in, whose state is the test's. */
class FakeAudioContext {
  public readonly currentTime: number = 0;
  public readonly sampleRate: number = 8000;
  public readonly destination: object = {};
  public get state(): AudioContextState { return state; }
  public async resume(): Promise<void> { /* the browser keeps it as it is */ }
  public createGain(): Record<string, unknown> { return node_make(); }
  public createDynamicsCompressor(): Record<string, unknown> { return node_make(); }
  public createOscillator(): Record<string, unknown> { return node_make(); }
  public createBiquadFilter(): Record<string, unknown> { return node_make(); }
  public createBufferSource(): Record<string, unknown> { return node_make(); }
  public createBuffer(_channels: number, length: number): { getChannelData: () => Float32Array } { return { getChannelData: (): Float32Array => new Float32Array(length) }; }
}

const MODEL: SynthModel = { name: 'beep', source: 'beep.wav', sr: 8000, frame: 0.01, frames: 4, peak: 1, tracks: [[0, [440, 440, 440, 440], [0.5, 0.5, 0.5, 0.5]]], noise: { centres: [], q: 1, frames: [] } };

beforeEach((): void => {
  made = 0;
  (window as unknown as Record<string, unknown>)['AudioContext'] = FakeAudioContext;
  globalThis.fetch = (async (url: string): Promise<{ ok: boolean; json: () => Promise<unknown> }> => ({
    ok: true,
    json: async (): Promise<unknown> => (url.endsWith('bank.json') ? { cues: { ready: 'beep.json' }, pills: {} } : MODEL),
  })) as unknown as typeof fetch;
});

/** Plays a cue and lets its loads land. */
async function cue_played(voice: SynthVoice): Promise<void> {
  voice.cue_play('ready');
  for (let i = 0; i < 10; i++) await new Promise<void>((resolve): void => { setTimeout(resolve, 0); });
}

describe('a voice on a suspended context', () => {
  it('schedules no voice: nothing is made beyond the voice\'s own output', async () => {
    state = 'suspended';
    const voice: SynthVoice = new SynthVoice();
    await cue_played(voice);
    await cue_played(voice);
    expect(voice.tally_get()).toMatchObject({ played: 0, voices: 0 });
    // The output gain and its compressor, made once with the context.
    expect(made).toBe(2);
  });

  it('on a running context, plays the cue', async () => {
    state = 'running';
    const voice: SynthVoice = new SynthVoice();
    await cue_played(voice);
    expect(voice.tally_get()).toMatchObject({ played: 1, voices: 1 });
  });
});
