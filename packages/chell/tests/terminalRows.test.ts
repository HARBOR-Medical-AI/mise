/**
 * @file Rows are not newlines: the counter reads what the terminal does.
 *
 * @module
 */
import { Writable } from 'node:stream';
import { describe, expect, it } from '@jest/globals';
import { byteChunkings_list, textChunkings_list } from '@fnndsc/menu/ansi';
import { RowCounter, streamRows_track, type RowStream } from '../src/lib/terminalRows.js';

describe('RowCounter', () => {
  it('counts a wrapped line as the rows it occupies, and an exactly-full line as one', () => {
    const counter = new RowCounter({ columns: 40 });
    expect(counter.count(`${'x'.repeat(100)}\n`)).toBe(3);
    expect(counter.count(`${'x'.repeat(40)}\n`)).toBe(1);
    expect(counter.rows_get()).toBe(4);
  });

  it('keeps the column of an unterminated write and carries it into the next', () => {
    const counter = new RowCounter({ columns: 40 });
    expect(counter.count('x'.repeat(30))).toBe(0);
    expect(counter.column_get()).toBe(30);
    expect(counter.count(`${'y'.repeat(20)}\n`)).toBe(2);
  });

  it('treats a carriage return as a redraw: a spinner\'s frames never wrap', () => {
    const counter = new RowCounter({ columns: 40 });
    for (let frame: number = 0; frame < 50; frame++) counter.count(`\r${'-'.repeat(30)} ${frame}`);
    expect(counter.rows_get()).toBe(0);
    expect(counter.column_get()).toBe(33);
  });

  it('nets a save-move-paint-restore to nothing, as the screen does', () => {
    const counter = new RowCounter({ columns: 80 });
    counter.count('one\ntwo\n');
    counter.count('\x1b[s');
    counter.count('\x1b[2A\r');
    counter.count(`\r${'art'.repeat(10)}\x1b[1B`);
    counter.count('\x1b[u');
    expect(counter.rows_get()).toBe(2);
    expect(counter.column_get()).toBe(0);
  });

  it('ignores escapes, which occupy no columns', () => {
    const counter = new RowCounter({ columns: 80 });
    expect(counter.count(`\x1b[32m${'x'.repeat(70)}\x1b[0m\n`)).toBe(1);
  });

  it('reads the same however the writes cut the text: escapes, wraps, returns, save and restore', () => {
    const text: string = `ab\x1b[32mcdef\x1b[0mgh\rxy\x1b7\x1b[1A${'z'.repeat(9)}\x1b8\nq\x1b]0;title\x07rs${'w'.repeat(8)}\n\x1b[sv\x1b[u`;
    const whole = new RowCounter({ columns: 4 });
    whole.count(text);
    // abcd wraps to efgh; \r goes back to column 0 of that row; the 9 z's are undone by the restore; the last save and restore net to nothing.
    expect([whole.rows_get(), whole.column_get()]).toEqual([5, 0]);
    for (const chunks of textChunkings_list(text, 11)) {
      const counter = new RowCounter({ columns: 4 });
      for (const chunk of chunks) counter.count(chunk);
      expect([counter.rows_get(), counter.column_get()]).toEqual([5, 0]);
    }
    const accented: string = `😀${text}é👩‍💻`;
    const wholeAccented = new RowCounter({ columns: 4 });
    wholeAccented.count(accented);
    for (const chunks of byteChunkings_list(new TextEncoder().encode(accented), 12)) {
      const counter = new RowCounter({ columns: 4 });
      for (const chunk of chunks) counter.count(chunk);
      expect([counter.rows_get(), counter.column_get()]).toEqual([wholeAccented.rows_get(), wholeAccented.column_get()]);
    }
  });

  it('a save and a restore cut across writes still net to nothing (Codex r2 #7)', () => {
    const counter = new RowCounter({ columns: 80 });
    counter.count('a');
    counter.count('\x1b[');
    counter.count('sxyz\x1b');
    counter.count('[u');
    expect(counter.column_get()).toBe(1);
  });

  it('an astral character takes one column however a write cuts it, row and column alike', () => {
    const text: string = '😀👍🏽ab😀\n😀😀😀😀😀';
    for (const chunks of textChunkings_list(text, 13)) {
      const counter = new RowCounter({ columns: 4 });
      for (const chunk of chunks) counter.count(chunk);
      // 😀 👍 🏽 a | b 😀, then 😀😀😀😀 | 😀: the modifier is a code point of its own, as the counter counts them.
      expect([counter.rows_get(), counter.column_get()]).toEqual([3, 1]);
    }
  });

  it('a second restore with no new save returns to the saved place again, as a terminal does', () => {
    const counter = new RowCounter({ columns: 80 });
    counter.count('ab\x1b7');
    counter.count('cd\x1b8');
    expect(counter.column_get()).toBe(2);
    counter.count('efgh\x1b8');
    expect(counter.column_get()).toBe(2);
    counter.count('\x1b[s\nxy\x1b[u');
    counter.count('\x1b[u');
    expect([counter.rows_get(), counter.column_get()]).toEqual([0, 2]);
  });

  it('a reset forgets a sequence a write left open', () => {
    const counter = new RowCounter({ columns: 80 });
    counter.count('\x1b[');
    counter.reset();
    counter.count('READY');
    expect(counter.column_get()).toBe(5);
  });
});

describe('streamRows_track', () => {
  function stream_make(): RowStream & { out: string[] } {
    const stream: RowStream & { out: string[] } = {
      out: [],
      columns: 80,
      write(chunk: string | Uint8Array): boolean {
        stream.out.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
        return true;
      },
    };
    return stream;
  }

  it('counts every write that passes, lets a raw write past, and unhooks cleanly', () => {
    const stream = stream_make();
    const tracked = streamRows_track(stream);
    stream.write('a\n');
    stream.write('b\n');
    tracked.write_raw('\x1b[s\x1b[1A\rB\x1b[u');
    expect(tracked.counter.rows_get()).toBe(2);
    expect(stream.out).toHaveLength(3);
    tracked.stop();
    stream.write('c\n');
    expect(tracked.counter.rows_get()).toBe(2);
  });

  it('counts what a real stream receives: surrogate halves written apart reach it as two U+FFFD', () => {
    const received: Buffer[] = [];
    const sink = new Writable({ write(chunk: Buffer, _encoding: BufferEncoding, done: () => void): void { received.push(chunk); done(); } });
    const stream = Object.assign(sink, { columns: 1 }) as unknown as RowStream;
    const tracked = streamRows_track(stream);
    stream.write('\ud83d');
    stream.write('\ude00');
    stream.write('x');
    stream.write('41', 'hex');
    const what = new RowCounter({ columns: 1 });
    what.count(Buffer.concat(received));
    expect(Buffer.concat(received).toString('utf8')).toBe('\ufffd\ufffdxA');
    expect([tracked.counter.rows_get(), tracked.counter.column_get()]).toEqual([what.rows_get(), what.column_get()]);
    expect([tracked.counter.rows_get(), tracked.counter.column_get()]).toEqual([3, 1]);
  });

  it('lets two streams on one screen share a counter', () => {
    const out = stream_make();
    const err = stream_make();
    const tracked = streamRows_track(out);
    streamRows_track(err, tracked.counter);
    out.write('a\n');
    err.write('warning\n');
    expect(tracked.counter.rows_get()).toBe(2);
  });
});
