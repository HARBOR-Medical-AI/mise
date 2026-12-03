/**
 * @file Output sink: the seam through which command output leaves the engine.
 *
 * Builtins historically printed straight to process stdout, which fuses the
 * engine to a terminal. The sink inverts that: output is written to whatever
 * sink the host installed, and only the host knows where bytes finally go
 * (a terminal for the CLI REPL, a capture buffer for pipes, a connection for
 * a remote surface).
 *
 * Three channels are distinguished. Data is the command's actual output: it
 * is accumulated into the command's result envelope and is what capture,
 * piping and redirection consume. Err is the error stream: presented to the
 * user, never piped, never captured. Status is ephemeral (spinners,
 * progress, transient messages): displayed live, never accumulated, never
 * piped.
 *
 * This module also provides delivery helpers that bridge envelope-returning
 * builtins into the existing dispatch table, so conversion can proceed one
 * builtin at a time while unconverted builtins keep printing.
 *
 * @see docs/calypso.adoc for the governing design.
 * @module
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { type ProgressEvent, type ProgressRenderer, NullProgressRenderer } from './progress.js';
// The sink interface is menu's (`@fnndsc/menu/surface`); the sinks themselves
// and the installed instance stay here.
import type { OutputSink } from '@fnndsc/menu/surface';
import { AnsiPlainStream, type CommandEnvelope } from '@fnndsc/menu';
export type { OutputSink } from '@fnndsc/menu/surface';


/**
 * Sink that writes both channels to the process's standard output.
 *
 * This is the CLI host's sink and the default, preserving the shell's
 * historical behavior exactly.
 */
export class StdoutSink implements OutputSink {
  private readonly progressRenderer: ProgressRenderer;

  constructor(progressRenderer: ProgressRenderer = new NullProgressRenderer()) {
    this.progressRenderer = progressRenderer;
  }

  /** @inheritdoc */
  public data_write(chunk: string | Buffer): void {
    process.stdout.write(chunk);
  }

  /** @inheritdoc */
  public err_write(chunk: string | Buffer): void {
    process.stderr.write(chunk);
  }

  /** @inheritdoc */
  public status_write(text: string): void {
    process.stdout.write(text);
  }

  public progress_write(event: ProgressEvent): void {
    this.progressRenderer.write(event);
  }

  /** @inheritdoc */
  public event_write(_kind: string, _data: unknown): void {
    // A terminal has no surface to show a typed event; it is dropped.
  }
}

/**
 * Sink that accumulates the data channel in memory and drops status.
 *
 * Used by capture paths and tests; will carry the pipe and redirect
 * machinery once those consume envelopes.
 */
export class BufferSink implements OutputSink {
  private chunks: Buffer[] = [];

  /** @inheritdoc */
  public data_write(chunk: string | Buffer): void {
    this.chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf-8') : chunk);
  }

  /** @inheritdoc */
  public err_write(chunk: string | Buffer): void {
    // The err channel is never captured: today's pipe and redirect paths
    // inherit stderr, so error output must keep reaching the terminal even
    // while data is being buffered.
    process.stderr.write(chunk);
  }

  /** @inheritdoc */
  public status_write(_text: string): void {
    // Status is ephemeral by contract: never accumulated.
  }

  public progress_write(_event: ProgressEvent): void {
    // Progress is ephemeral by contract: never accumulated.
  }

  /** @inheritdoc */
  public event_write(_kind: string, _data: unknown): void {
    // An event is live by contract: never accumulated.
  }

  /**
   * Returns everything written to the data channel so far.
   *
   * @returns The accumulated bytes.
   */
  public buffer_get(): Buffer {
    return Buffer.concat(this.chunks);
  }

  /**
   * Returns the accumulated data channel as UTF-8 text.
   *
   * @returns The accumulated text.
   */
  public text_get(): string {
    return this.buffer_get().toString('utf-8');
  }
}

/**
 * Sink that captures the data and err channels while passing status through
 * to a live sink, so transients (spinners, progress) remain visible while a
 * legacy printing command's output is being gathered into an envelope.
 */
export class CaptureSink implements OutputSink {
  private dataChunks: Buffer[] = [];
  private errChunks: Buffer[] = [];
  private live: OutputSink;
  private readonly forwardEnvelopeOutput: boolean;

  /**
   * Initializes the capture around a live sink for status passthrough.
   *
   * @param live - The sink that continues to receive status writes.
   */
  constructor(live: OutputSink, options: { forwardEnvelopeOutput?: boolean } = {}) {
    this.live = live;
    this.forwardEnvelopeOutput = options.forwardEnvelopeOutput ?? false;
  }

  /** @inheritdoc */
  public data_write(chunk: string | Buffer): void {
    this.dataChunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf-8') : chunk);
    if (this.forwardEnvelopeOutput) {
      this.live.data_write(chunk);
    }
  }

  /** @inheritdoc */
  public err_write(chunk: string | Buffer): void {
    this.errChunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf-8') : chunk);
    if (this.forwardEnvelopeOutput) {
      this.live.err_write(chunk);
    }
  }

  /** @inheritdoc */
  public status_write(text: string): void {
    this.live.status_write(text);
  }

  public progress_write(event: ProgressEvent): void {
    this.live.progress_write(event);
  }

  /** @inheritdoc */
  public event_write(kind: string, data: unknown): void {
    this.live.event_write?.(kind, data);
  }

  /**
   * Returns the captured data channel as UTF-8 text.
   *
   * @returns The captured data text.
   */
  public dataText_get(): string {
    return Buffer.concat(this.dataChunks).toString('utf-8');
  }

  /**
   * Returns the captured err channel as UTF-8 text.
   *
   * @returns The captured error-stream text.
   */
  public errText_get(): string {
    return Buffer.concat(this.errChunks).toString('utf-8');
  }
}

/**
 * What a data channel carried, kept plain: its text writes read as one
 * stream by the escape grammar (a sequence cut across two writes is read
 * whole), its binary writes byte for byte, in write order. A binary write
 * ends the text stream before it: a sequence left open there is control and
 * dropped, never words.
 */
class DataCapture {
  private readonly chunks: Buffer[] = [];
  private readonly plain: AnsiPlainStream = new AnsiPlainStream();

  /**
   * Keeps one write.
   *
   * @param chunk - Text, kept as its words; or binary, kept as it is.
   */
  public chunk_add(chunk: string | Buffer): void {
    if (typeof chunk === 'string') {
      this.text_add(this.plain.chunk_push(chunk));
      return;
    }
    this.text_add(this.plain.stream_end());
    this.chunks.push(chunk);
  }

  /**
   * Everything kept so far, as a snapshot: reading it changes nothing, so a
   * sequence or a character the writes are in the middle of is still read
   * whole when they go on. A sequence open now is control and shows nothing;
   * a high surrogate held for its other half shows as it would end.
   *
   * @returns The bytes.
   */
  public buffer_get(): Buffer {
    const held: string = this.plain.heldText_peek();
    return Buffer.concat(held === '' ? this.chunks : [...this.chunks, Buffer.from(held, 'utf-8')]);
  }

  /**
   * Keeps words.
   *
   * @param text - The words.
   */
  private text_add(text: string): void {
    if (text !== '') this.chunks.push(Buffer.from(text, 'utf-8'));
  }
}

/**
 * Sink that captures the data channel for a pipe or redirect.
 *
 * Text writes (a command's rendered envelope output) are ANSI-stripped, the
 * documented plain-pipe deviation, as programs behind a real shell pipe see
 * no colour; binary writes (a raw `cat` of a DICOM file) are kept
 * byte-for-byte. The err channel passes through to stderr live, since a
 * pipe never carries the error stream. Status and progress are ephemeral.
 */
export class PipeCaptureSink implements OutputSink {
  private readonly captured: DataCapture = new DataCapture();

  /**
   * Initializes a pipe capture sink.
   *
   * @param live - The surrounding sink that receives stderr. Data remains
   * captured for the next pipe segment, while stderr retains its ordinary
   * unpiped destination.
   */
  constructor(private readonly live: OutputSink = new StdoutSink()) {}

  /** @inheritdoc */
  public data_write(chunk: string | Buffer): void {
    this.captured.chunk_add(chunk);
  }

  /** @inheritdoc */
  public err_write(chunk: string | Buffer): void {
    // The err channel is never piped, but it must still use the surrounding
    // host sink. In a CALYPSO daemon that is the issuing surface, not the
    // daemon's own stderr.
    this.live.err_write(chunk);
  }

  /** @inheritdoc */
  public status_write(_text: string): void {
    // Status is ephemeral by contract.
  }

  public progress_write(_event: ProgressEvent): void {
    // Progress is ephemeral by contract.
  }

  /** @inheritdoc */
  public event_write(_kind: string, _data: unknown): void {
    // An event is live by contract; a pipe carries data only.
  }

  /**
   * Returns everything captured on the data channel so far.
   *
   * @returns The captured bytes (stripped text and raw binary, in write order).
   */
  public buffer_get(): Buffer {
    return this.captured.buffer_get();
  }
}

/**
 * Sink that passes everything through to the sink around it and keeps a copy
 * of the data channel: what `NAME=$(command)` holds when the command answers
 * no model. The command still prints as it would have, so a captured run's
 * progress and readout reach the operator; text is kept ANSI-stripped, as a
 * pipe keeps it.
 */
export class TeeSink implements OutputSink {
  private readonly captured: DataCapture = new DataCapture();

  /**
   * Initializes a tee sink.
   *
   * @param live - The surrounding sink, which receives every channel.
   */
  constructor(private readonly live: OutputSink) {}

  /** @inheritdoc */
  public data_write(chunk: string | Buffer): void {
    this.captured.chunk_add(chunk);
    this.live.data_write(chunk);
  }

  /** @inheritdoc */
  public err_write(chunk: string | Buffer): void {
    this.live.err_write(chunk);
  }

  /** @inheritdoc */
  public status_write(text: string): void {
    this.live.status_write(text);
  }

  /** @inheritdoc */
  public progress_write(event: ProgressEvent): void {
    this.live.progress_write(event);
  }

  /** @inheritdoc */
  public event_write(kind: string, data: unknown): void {
    this.live.event_write?.(kind, data);
  }

  /**
   * Everything the data channel carried, as text.
   *
   * @returns The kept text.
   */
  public text_get(): string {
    return this.captured.buffer_get().toString('utf-8');
  }
}

/**
 * The host sink: the process-wide default installed by whoever owns the output
 * destination (the CLI REPL, the daemon). Defaults to stdout so every entry
 * point behaves as the CLI always has.
 */
let hostSink: OutputSink = new StdoutSink();

/**
 * Per-invocation sink scope.
 *
 * A captured command runs inside {@link AsyncLocalStorage#run}, so its sink
 * follows the async call chain and is isolated from any other command running
 * concurrently in the same process. Outside a scope the store is undefined and
 * the host sink applies. This is what lets one process host several sessions
 * at once without their output stomping a shared global.
 */
const sinkScope: AsyncLocalStorage<OutputSink> = new AsyncLocalStorage<OutputSink>();

/**
 * Returns the sink in effect for the current async context.
 *
 * Inside a captured command this is that command's capture sink; otherwise it
 * is the host sink.
 *
 * @returns The active output sink.
 */
export function sink_get(): OutputSink {
  return sinkScope.getStore() ?? hostSink;
}

/**
 * Installs the host sink. Called by the host that owns the output destination.
 *
 * This sets the process-wide default, not the per-invocation scope, so a host
 * installs it once at startup. Capture scopes established during command
 * execution take precedence over it via {@link sink_get}.
 *
 * @param sink - The sink to install.
 * @returns The previously installed host sink, so callers can restore it.
 */
export function sink_set(sink: OutputSink): OutputSink {
  const previous: OutputSink = hostSink;
  hostSink = sink;
  return previous;
}

/**
 * Runs `fn` with `sink` installed as the active sink for its async context.
 *
 * Command execution inside the callback resolves {@link sink_get} to `sink`,
 * isolated from any other command running concurrently in the same process.
 * This is how the pipe and redirect paths capture a command's output without
 * touching the global console, and how a multi-tenant host would scope a
 * session's sink around one `line_execute`.
 *
 * @param sink - The sink to scope.
 * @param fn - The work to run within the scope.
 * @returns Whatever `fn` resolves to.
 */
export function sinkScope_run<T>(sink: OutputSink, fn: () => Promise<T>): Promise<T> {
  return sinkScope.run(sink, fn);
}

/**
 * Delivers a completed envelope to the active sink.
 *
 * Rendered text goes to the data channel and error-stream text to the err
 * channel. The structured errors field is machine-facing and is not
 * presented here: its terminal presentation, when any, travels in
 * renderedErr.
 *
 * @param envelope - The completed command envelope.
 */
export function envelope_deliver(envelope: CommandEnvelope): void {
  const sink: OutputSink = sink_get();
  if (envelope.rendered.length > 0) {
    sink.data_write(envelope.rendered);
  }
  if (envelope.renderedErr !== undefined && envelope.renderedErr.length > 0) {
    sink.err_write(envelope.renderedErr);
  }
}

/**
 * Writes a line to the active sink's data channel (appending a newline).
 *
 * The `console.log` replacement for streaming builtins — commands that emit
 * incremental output over their lifetime (a blocking pull with per-series
 * progress) rather than a single final envelope. In a pipe or redirect this
 * lands in the capture buffer; on a daemon it streams to the remote surface.
 *
 * @param text - The line to write (a newline is appended).
 */
export function sink_dataLine(text: string): void {
  sink_get().data_write(`${text}\n`);
}

/**
 * Writes a line to the active sink's error channel (appending a newline).
 *
 * The `console.error` replacement for streaming builtins.
 *
 * @param text - The line to write (a newline is appended).
 */
export function sink_errLine(text: string): void {
  sink_get().err_write(`${text}\n`);
}

/**
 * Adapts an envelope-returning builtin to the legacy printing handler shape.
 *
 * This is the compatibility bridge for incremental conversion: converted
 * builtins return envelopes, and this wrapper delivers them through the
 * active sink so the dispatch table, pipes and redirects need no changes.
 * A handler that resolves without an envelope (as stubbed handlers in tests
 * do) is treated as having produced no output.
 *
 * @param handler - An envelope-returning command handler.
 * @returns A handler with the legacy void-returning shape.
 */
export function envelopeHandler_wrap(
  handler: (args: string[]) => Promise<CommandEnvelope>,
): (args: string[]) => Promise<void> {
  return async (args: string[]): Promise<void> => {
    const envelope: CommandEnvelope | undefined = await handler(args);
    if (!envelope) {
      return;
    }
    envelope_deliver(envelope);
  };
}
