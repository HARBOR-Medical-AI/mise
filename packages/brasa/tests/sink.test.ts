/**
 * @file Unit tests for the output sink seam.
 */
import { jest, describe, it, expect, afterEach } from '@jest/globals';
import type { CommandEnvelope } from '@fnndsc/cumin';
import { ansi_strip } from '@fnndsc/menu';
import { textChunkings_list } from '@fnndsc/menu/ansi';
import {
  StdoutSink,
  BufferSink,
  CaptureSink,
  PipeCaptureSink,
  TeeSink,
  sink_get,
  sink_set,
  sink_dataLine,
  sink_errLine,
  sinkScope_run,
  envelope_deliver,
  envelopeHandler_wrap,
  type OutputSink,
} from '../src/core/sink.js';
import type { ProgressRenderer } from '../src/core/progress.js';

afterEach(() => {
  sink_set(new StdoutSink());
  jest.restoreAllMocks();
});

describe('StdoutSink', () => {
  it('writes data to process.stdout', () => {
    const writeSpy: jest.SpiedFunction<typeof process.stdout.write> = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    new StdoutSink().data_write('hello\n');
    expect(writeSpy).toHaveBeenCalledWith('hello\n');
  });

  it('writes status to process.stdout', () => {
    const writeSpy: jest.SpiedFunction<typeof process.stdout.write> = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    new StdoutSink().status_write('\rspinning');
    expect(writeSpy).toHaveBeenCalledWith('\rspinning');
  });

  it('delegates progress to its renderer', () => {
    const write = jest.fn();
    const renderer = { write } as unknown as ProgressRenderer;
    const event = { operation: 'upload', phase: 'transferring', current: 1, total: 2, unit: 'files', status: 'running' } as const;
    new StdoutSink(renderer).progress_write(event);
    expect(write).toHaveBeenCalledWith(event);
  });
});

describe('BufferSink', () => {
  it('accumulates data chunks in order', () => {
    const sink: BufferSink = new BufferSink();
    sink.data_write('one ');
    sink.data_write(Buffer.from('two'));
    expect(sink.text_get()).toBe('one two');
  });

  it('drops status writes', () => {
    const sink: BufferSink = new BufferSink();
    sink.status_write('transient');
    expect(sink.text_get()).toBe('');
  });

  it('drops progress writes', () => {
    const sink: BufferSink = new BufferSink();
    sink.progress_write({ operation: 'download', phase: 'transferring', current: 1, total: 2, unit: 'files' });
    expect(sink.text_get()).toBe('');
  });
});

describe('sink_set / sink_get', () => {
  it('defaults to a stdout sink', () => {
    expect(sink_get()).toBeInstanceOf(StdoutSink);
  });

  it('installs a sink and returns the previous one', () => {
    const buffer: BufferSink = new BufferSink();
    const previous: OutputSink = sink_set(buffer);
    expect(previous).toBeInstanceOf(StdoutSink);
    expect(sink_get()).toBe(buffer);
  });
});

describe('envelope_deliver', () => {
  it('writes rendered text to the active sink data channel', () => {
    const buffer: BufferSink = new BufferSink();
    sink_set(buffer);
    const envelope: CommandEnvelope = { status: 'ok', rendered: 'result\n' };
    envelope_deliver(envelope);
    expect(buffer.text_get()).toBe('result\n');
  });

  it('writes nothing for an empty rendered string', () => {
    const buffer: BufferSink = new BufferSink();
    sink_set(buffer);
    envelope_deliver({ status: 'ok', rendered: '' });
    expect(buffer.text_get()).toBe('');
  });

  it('writes renderedErr to the err channel, not the data channel', () => {
    const buffer: BufferSink = new BufferSink();
    sink_set(buffer);
    const errSpy: jest.SpiedFunction<typeof process.stderr.write> = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    envelope_deliver({
      status: 'error',
      rendered: '',
      renderedErr: 'cd: /nope: No such file or directory\n',
    });
    expect(buffer.text_get()).toBe('');
    expect(errSpy).toHaveBeenCalledWith('cd: /nope: No such file or directory\n');
  });

  it('does not present the structured errors field', () => {
    const errSpy: jest.SpiedFunction<typeof console.error> = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    sink_set(new BufferSink());
    envelope_deliver({
      status: 'error',
      rendered: '',
      errors: [{ type: 'error', message: 'machine detail' }],
    });
    expect(errSpy).not.toHaveBeenCalled();
  });
});

describe('err channel', () => {
  it('StdoutSink routes err_write to process.stderr', () => {
    const errSpy: jest.SpiedFunction<typeof process.stderr.write> = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    new StdoutSink().err_write('boom\n');
    expect(errSpy).toHaveBeenCalledWith('boom\n');
  });

  it('BufferSink passes err_write through to process.stderr without capturing', () => {
    const errSpy: jest.SpiedFunction<typeof process.stderr.write> = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    const sink: BufferSink = new BufferSink();
    sink.err_write('warn\n');
    expect(errSpy).toHaveBeenCalledWith('warn\n');
    expect(sink.text_get()).toBe('');
  });
});

describe('envelopeHandler_wrap', () => {
  it('delivers the handler envelope through the active sink', async () => {
    const buffer: BufferSink = new BufferSink();
    sink_set(buffer);
    const handler: (args: string[]) => Promise<CommandEnvelope> = async (_args: string[]): Promise<CommandEnvelope> => ({
      status: 'ok',
      rendered: 'wrapped\n',
    });
    await envelopeHandler_wrap(handler)([]);
    expect(buffer.text_get()).toBe('wrapped\n');
  });

  it('passes arguments through to the handler', async () => {
    sink_set(new BufferSink());
    const seen: string[][] = [];
    const handler: (args: string[]) => Promise<CommandEnvelope> = async (args: string[]): Promise<CommandEnvelope> => {
      seen.push(args);
      return { status: 'ok', rendered: '' };
    };
    await envelopeHandler_wrap(handler)(['--title', 'x']);
    expect(seen).toEqual([['--title', 'x']]);
  });

  it('tolerates a handler that resolves without an envelope', async () => {
    const buffer: BufferSink = new BufferSink();
    sink_set(buffer);
    const stub: (args: string[]) => Promise<CommandEnvelope> = (async () => undefined) as unknown as (args: string[]) => Promise<CommandEnvelope>;
    await expect(envelopeHandler_wrap(stub)([])).resolves.toBeUndefined();
    expect(buffer.text_get()).toBe('');
  });
});

describe('CaptureSink', () => {
  it('buffers data and err channels separately', () => {
    const capture: CaptureSink = new CaptureSink(new BufferSink());
    capture.data_write('out ');
    capture.data_write(Buffer.from('bytes'));
    capture.err_write('bad\n');
    expect(capture.dataText_get()).toBe('out bytes');
    expect(capture.errText_get()).toBe('bad\n');
  });

  it('passes status through to the live sink', () => {
    const live: BufferSink = new BufferSink();
    const statusSeen: string[] = [];
    const liveSpy: OutputSink = {
      data_write: (chunk: string | Buffer): void => live.data_write(chunk),
      err_write: (chunk: string | Buffer): void => live.err_write(chunk),
      status_write: (text: string): void => { statusSeen.push(text); },
      progress_write: (): void => { /* not used */ },
    };
    const capture: CaptureSink = new CaptureSink(liveSpy);
    capture.status_write('\rspinning');
    expect(statusSeen).toEqual(['\rspinning']);
    expect(capture.dataText_get()).toBe('');
  });

  it('passes progress through to the live sink', () => {
    const progressSeen: string[] = [];
    const liveSpy: OutputSink = {
      data_write: (): void => { /* not used */ },
      err_write: (): void => { /* not used */ },
      status_write: (): void => { /* not used */ },
      progress_write: (event): void => { progressSeen.push(event.operation); },
    };
    const capture: CaptureSink = new CaptureSink(liveSpy);
    capture.progress_write({ operation: 'pull', phase: 'watching', status: 'running' });
    expect(progressSeen).toEqual(['pull']);
    expect(capture.dataText_get()).toBe('');
  });

  it('optionally forwards captured data and err to the live sink', () => {
    const liveData: string[] = [];
    const liveErr: string[] = [];
    const liveSpy: OutputSink = {
      data_write: (chunk: string | Buffer): void => { liveData.push(chunk.toString()); },
      err_write: (chunk: string | Buffer): void => { liveErr.push(chunk.toString()); },
      status_write: (): void => { /* not used */ },
      progress_write: (): void => { /* not used */ },
    };
    const capture: CaptureSink = new CaptureSink(liveSpy, { forwardEnvelopeOutput: true });
    capture.data_write('out');
    capture.err_write('err');
    expect(capture.dataText_get()).toBe('out');
    expect(capture.errText_get()).toBe('err');
    expect(liveData).toEqual(['out']);
    expect(liveErr).toEqual(['err']);
  });
});

describe('PipeCaptureSink', () => {
  it('ANSI-strips text writes and keeps binary writes raw, in order', () => {
    const pipe: PipeCaptureSink = new PipeCaptureSink();
    pipe.data_write('\x1b[32mgreen\x1b[0m ');
    pipe.data_write(Buffer.from([0x00, 0x01, 0xff]));
    const buffer: Buffer = pipe.buffer_get();
    expect(buffer.subarray(0, 6).toString('utf-8')).toBe('green ');
    expect(Array.from(buffer.subarray(6))).toEqual([0x00, 0x01, 0xff]);
  });

  it('passes the err channel to the surrounding sink and drops status/progress', () => {
    const errors: string[] = [];
    const live: OutputSink = {
      data_write: (): void => { /* not used */ },
      err_write: (chunk: string | Buffer): void => { errors.push(chunk.toString()); },
      status_write: (): void => { /* not used */ },
      progress_write: (): void => { /* not used */ },
    };
    const pipe: PipeCaptureSink = new PipeCaptureSink(live);
    pipe.err_write('oops\n');
    pipe.status_write('spinner');
    pipe.progress_write({} as never);
    expect(errors).toEqual(['oops\n']);
    expect(pipe.buffer_get().length).toBe(0);
  });
});

describe('sink line writers', () => {
  it('sink_dataLine writes a line to the active data channel', () => {
    const buffer: BufferSink = new BufferSink();
    sink_set(buffer);
    sink_dataLine('hello');
    expect(buffer.text_get()).toBe('hello\n');
  });

  it('sink_errLine writes a line to the active err channel', () => {
    const errSpy: jest.SpiedFunction<typeof process.stderr.write> = jest
      .spyOn(process.stderr, 'write')
      .mockImplementation(() => true);
    sink_set(new BufferSink());
    sink_errLine('bad');
    expect(errSpy).toHaveBeenCalledWith('bad\n');
  });
});

describe('sinkScope_run', () => {
  it('scopes the sink for the callback and restores it afterwards', async () => {
    const host: BufferSink = new BufferSink();
    sink_set(host);
    const scoped: BufferSink = new BufferSink();
    const seen: OutputSink = await sinkScope_run(scoped, async (): Promise<OutputSink> => {
      sink_get().data_write('inside');
      return sink_get();
    });
    expect(seen).toBe(scoped);
    expect(scoped.text_get()).toBe('inside');
    expect(host.text_get()).toBe('');
    expect(sink_get()).toBe(host);
  });
});

describe('the pipe and tee boundary reads text as one stream', () => {
  const text: string = '\x1b[32mgreen\x1b[0m plain😀 \x1b]8;;https://x\x07link\x1b]8;;\x07 \x1b[K\x1b[2Jtext\x1b[1;31mred\x1bPq#0~\x1b\\é👩‍💻\n';
  /** The words a reader sees: the oracle, written out, not the grammar's reading. */
  const words: string = 'green plain😀 link textredé👩‍💻\n';

  it('a pipe keeps the words whole however the writes cut the text', () => {
    for (const chunks of textChunkings_list(text, 3)) {
      const pipe: PipeCaptureSink = new PipeCaptureSink();
      for (const chunk of chunks) pipe.data_write(chunk);
      // Bytes, not decoded text: a pair cut between its halves would encode as two U+FFFD and still decode to a string.
      expect(pipe.buffer_get()).toEqual(Buffer.from(words, 'utf-8'));
      expect(ansi_strip(text)).toBe(words);
    }
  });

  it('a tee keeps the same words and hands the live sink every write as it came', () => {
    for (const chunks of textChunkings_list(text, 4)) {
      const live: BufferSink = new BufferSink();
      const handed: Array<string | Buffer> = [];
      const write = live.data_write.bind(live);
      live.data_write = (chunk: string | Buffer): void => { handed.push(chunk); write(chunk); };
      const tee: TeeSink = new TeeSink(live);
      for (const chunk of chunks) tee.data_write(chunk);
      expect(tee.text_get()).toBe(words);
      expect(handed).toEqual(chunks);
    }
  });

  it('a binary write ends the text before it: an open sequence is dropped, the bytes kept exactly', () => {
    const pipe: PipeCaptureSink = new PipeCaptureSink();
    const binary: Buffer = Buffer.from([0x1b, 0x5b, 0x33, 0x32, 0x6d, 0x00, 0xff]);
    pipe.data_write('ok\x1b[3');
    pipe.data_write(binary);
    pipe.data_write('2mafter');
    expect([...pipe.buffer_get()]).toEqual([...Buffer.from('ok'), ...binary, ...Buffer.from('2mafter')]);
  });

  it('a pair a sequence stands between is kept whole, the same bytes whatever the cut, across a snapshot too', () => {
    const text: string = 'a\ud83d\x1b[31m\ude00b\ud83d\x1b]0;t\x07\ude00';
    const words: Buffer = Buffer.from('a😀b😀', 'utf-8');
    for (const chunks of textChunkings_list(text, 8)) {
      const pipe: PipeCaptureSink = new PipeCaptureSink();
      const tee: TeeSink = new TeeSink(new BufferSink());
      for (const chunk of chunks) {
        pipe.data_write(chunk);
        tee.data_write(chunk);
        pipe.buffer_get();
      }
      expect(pipe.buffer_get()).toEqual(words);
      expect(tee.text_get()).toBe('a😀b😀');
    }
  });

  it('a binary write ends the text as whole text would: a lone half before it is U+FFFD either way', () => {
    const binary: Buffer = Buffer.from([0xff]);
    for (const chunks of [['a\ud83d\x1b[31m'], ['a\ud83d', '\x1b[31m'], ['a', '\ud83d\x1b[', '31m']]) {
      const pipe: PipeCaptureSink = new PipeCaptureSink();
      for (const chunk of chunks) pipe.data_write(chunk);
      pipe.data_write(binary);
      expect(pipe.buffer_get()).toEqual(Buffer.concat([Buffer.from('a\ufffd', 'utf-8'), binary]));
    }
  });

  it('reading what was kept is a snapshot: it neither ends nor resets a sequence or a character the writes are in', () => {
    const pipe: PipeCaptureSink = new PipeCaptureSink();
    pipe.data_write('a\x1b[');
    expect(pipe.buffer_get()).toEqual(Buffer.from('a'));
    pipe.data_write('31mb\ud83d');
    expect(pipe.buffer_get()).toEqual(Buffer.from('ab\ud83d', 'utf-8'));
    pipe.data_write('\ude00');
    expect(pipe.buffer_get()).toEqual(Buffer.from('ab😀', 'utf-8'));
    const tee: TeeSink = new TeeSink(new BufferSink());
    tee.data_write('x\x1b]8;;u');
    expect(tee.text_get()).toBe('x');
    tee.data_write('rl\x07y');
    expect(tee.text_get()).toBe('xy');
  });
});
