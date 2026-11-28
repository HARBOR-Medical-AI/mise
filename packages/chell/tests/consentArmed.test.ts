/**
 * @file A one-shot consent question on real readline: keys that queue while the question is being written do not
 * answer it; an answer typed once it is on the screen does.
 */
import { describe, it, expect, jest } from '@jest/globals';
import { PassThrough } from 'node:stream';

// The surface's other collaborators are not under test here; only the prompt is.
jest.unstable_mockModule('@fnndsc/brasa', () => ({
  segment_pipeThrough: jest.fn(),
  file_read: jest.fn(),
  privateTemp_write: jest.fn(),
  suffix_safe: jest.fn(),
  wireName_place: jest.fn(),
}));
const { oneShotPrompt_ask, CONSENT_PURPOSE } = await import('../src/core/cliSurface.js');

/** Holds every stdout write's completion for `ms`, noting when the question is written. */
function stdout_hold(ms: number): { seen: { asked: boolean }; restore: () => void } {
  const seen: { asked: boolean } = { asked: false };
  const spy = jest.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown, ...rest: unknown[]): boolean => {
    if (String(chunk).includes('Allow? ')) seen.asked = true;
    const callback: unknown = rest.find((one: unknown) => typeof one === 'function');
    if (typeof callback === 'function') setTimeout(callback as () => void, ms);
    return false;
  }) as typeof process.stdout.write);
  return { seen, restore: (): void => { spy.mockRestore(); } };
}

describe('one-shot consent, armed only once the question is written', () => {
  it('keys that arrive while the question\'s write is held (across turns of the loop) are no answer; a fresh answer after is', async () => {
    const input: PassThrough = new PassThrough();
    const held = stdout_hold(60);
    const asking: Promise<string> = oneShotPrompt_ask({ message: 'Allow? ', purpose: CONSENT_PURPOSE }, input);
    while (!held.seen.asked) await new Promise((r) => setTimeout(r, 5));
    await new Promise((r) => setTimeout(r, 20));
    input.write('y\n');
    await new Promise((r) => setTimeout(r, 300));
    input.write('n\n');
    const answer: string = await asking;
    held.restore();
    expect(answer).toBe('n');
  });

  it('withdrawn between being drawn and being armed, with keys typed meanwhile, it fails and touches nothing after', async () => {
    const input: PassThrough = new PassThrough();
    // As on a terminal, where readline edits its line (and so would clear the half-typed key when it armed).
    const wasTty: boolean | undefined = process.stdout.isTTY;
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true });
    const held = stdout_hold(150);
    const gone: AbortController = new AbortController();
    const asking: Promise<string> = oneShotPrompt_ask({ message: 'Allow? ', purpose: CONSENT_PURPOSE, signal: gone.signal }, input);
    while (!held.seen.asked) await new Promise((r) => setTimeout(r, 5));
    input.write('y');
    await new Promise((r) => setTimeout(r, 20));
    gone.abort();
    await expect(asking).rejects.toThrow('withdrawn');
    // Past the moment it would have armed: nothing is written to the closed interface (that would throw).
    await new Promise((r) => setTimeout(r, 400));
    held.restore();
    Object.defineProperty(process.stdout, 'isTTY', { value: wasTty, configurable: true });
  });

  it('a question that cannot be written is refused at once, not left open', async () => {
    const input: PassThrough = new PassThrough();
    const spy = jest.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown, ...rest: unknown[]): boolean => {
      const callback: unknown = rest.find((one: unknown) => typeof one === 'function');
      if (typeof callback === 'function') setTimeout(() => { (callback as (error?: Error) => void)(String(chunk).length === 0 ? new Error('the terminal went away') : undefined); }, 5);
      return true;
    }) as typeof process.stdout.write);
    const asking: Promise<string> = oneShotPrompt_ask({ message: 'Allow? ', purpose: CONSENT_PURPOSE }, input);
    await expect(asking).rejects.toThrow('could not be shown');
    spy.mockRestore();
  });
});
