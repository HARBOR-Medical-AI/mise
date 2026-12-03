/**
 * @file ChRISJob.logs_stream's poll: it waits two seconds between polls
 * while the job runs, stops on each terminal state, and says why when a
 * poll fails.
 */

jest.mock('../src/connect/chrisConnection', () => ({
  chrisConnection: { client_get: jest.fn() },
}));

import { chrisConnection } from '../src/connect/chrisConnection';
import { ChRISJob } from '../src/jobs/chrisJob';
import { errorStack } from '../src/error/errorStack';

const mockClientGet: jest.Mock = chrisConnection.client_get as unknown as jest.Mock;

/** A plugin instance record in a state. */
const instance = (status: string): object => ({ data: { plugin_name: 'pl-dircopy', status, start_date: '2026-07-01T10:00:00' } });

/** Drains a stream, advancing the fake clock between polls until it ends. */
async function stream_drain(stream: AsyncGenerator<string>): Promise<string[]> {
  const chunks: string[] = [];
  const drained: Promise<void> = (async (): Promise<void> => {
    for await (const chunk of stream) chunks.push(chunk);
  })();
  let done: boolean = false;
  void drained.then((): void => { done = true; });
  for (let tick: number = 0; tick < 20 && !done; tick++) await jest.advanceTimersByTimeAsync(2000);
  await drained;
  return chunks;
}

let pushSpy: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  pushSpy = jest.spyOn(errorStack, 'stack_push').mockImplementation(() => undefined);
});
afterEach(() => {
  pushSpy.mockRestore();
  jest.useRealTimers();
});

describe('ChRISJob.logs_stream polling', () => {
  it.each(['completed', 'error', 'cancelled'])('polls a running job until it is %s, two seconds apart', async (end: string) => {
    const getPluginInstance: jest.Mock = jest.fn()
      .mockResolvedValueOnce(instance('scheduled'))
      .mockResolvedValueOnce(instance('started'))
      .mockResolvedValueOnce(instance(end));
    mockClientGet.mockResolvedValue({ getPluginInstance });
    expect(await stream_drain(new ChRISJob('42').logs_stream())).toEqual([]);
    expect(getPluginInstance.mock.calls).toEqual([[42], [42], [42]]);
    expect(pushSpy).not.toHaveBeenCalled();
  });

  it('a poll that fails ends the stream and says why, an Error or not', async () => {
    const getPluginInstance: jest.Mock = jest.fn()
      .mockResolvedValueOnce(instance('started'))
      .mockRejectedValueOnce(new Error('503'));
    mockClientGet.mockResolvedValue({ getPluginInstance });
    await stream_drain(new ChRISJob('42').logs_stream());
    getPluginInstance.mockRejectedValueOnce('gone');
    await stream_drain(new ChRISJob('42').logs_stream());
    expect(pushSpy.mock.calls).toEqual([
      ['warning', 'Log stream ended early: status poll failed: 503'],
      ['warning', 'Log stream ended early: status poll failed: gone'],
    ]);
    expect(getPluginInstance).toHaveBeenCalledTimes(3);
  });
});
