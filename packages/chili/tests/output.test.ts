/**
 * Tests for chili's output seam. The default writer delegates to the process
 * console; chili_capture swaps in a buffering writer and returns the collected
 * text.
 */
import {
  chiliLog,
  chiliErrLog,
  chili_capture,
} from '../src/screen/output';

describe('chili output seam', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('the default writer delegates to the process console', () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    const errSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    chiliLog('hello', 42);
    chiliErrLog('oops');

    expect(logSpy).toHaveBeenCalledWith('hello', 42);
    expect(errSpy).toHaveBeenCalledWith('oops');
  });

  it('chili_capture collects both channels with console.log formatting', async () => {
    const captured = await chili_capture(async (): Promise<void> => {
      chiliLog('count:', 3);
      chiliErrLog('bad');
    });
    expect(captured.out).toBe('count: 3\n');
    expect(captured.err).toBe('bad\n');
  });

  it('chili_capture restores the previous writer even when the work throws', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    await expect(
      chili_capture(async (): Promise<void> => { throw new Error('boom'); }),
    ).rejects.toThrow('boom');
    // The default (console) writer is back in effect.
    chiliLog('after');
    expect(logSpy).toHaveBeenCalledWith('after');
  });

  it('two captures under way at once each hold their own lines, and neither puts the other on the console', async () => {
    const logSpy = jest.spyOn(console, 'log').mockImplementation((): void => undefined);
    try {
      let firstGo: () => void = (): void => undefined;
      let secondGo: () => void = (): void => undefined;
      const firstHeld: Promise<void> = new Promise((resolve: () => void): void => { firstGo = resolve; });
      const secondHeld: Promise<void> = new Promise((resolve: () => void): void => { secondGo = resolve; });
      const first = chili_capture(async (): Promise<void> => { chiliLog('first, before'); await firstHeld; chiliLog('first, after'); });
      const second = chili_capture(async (): Promise<void> => { chiliLog('second, before'); await secondHeld; chiliLog('second, after'); });
      // The first ends while the second is still running: the second's later line is still the second's.
      firstGo();
      const firstOut = await first;
      secondGo();
      const secondOut = await second;
      expect(firstOut.out).toBe('first, before\nfirst, after\n');
      expect(secondOut.out).toBe('second, before\nsecond, after\n');
      expect(logSpy).not.toHaveBeenCalled();
      // Outside any capture a write goes to the console as it always did.
      chiliLog('outside');
      expect(logSpy).toHaveBeenCalledWith('outside');
    } finally {
      logSpy.mockRestore();
    }
  });
});
