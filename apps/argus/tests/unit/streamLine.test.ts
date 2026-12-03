/**
 * @file The console's live output: completed lines plus a pending one, read
 * through menu's grammar, the same however the chunks cut the text, with
 * colour carried from line to line as a terminal carries it.
 *
 * @module
 */
import { describe, it, expect } from '@jest/globals';
import { textChunkings_list } from '@fnndsc/menu/ansi';
import { StreamLine } from '../../src/console/streamLine.js';

/**
 * A stream line over a host that records what it is given.
 *
 * @returns The line, its committed lines, and its last paint.
 */
function line_make(): { line: StreamLine; committed: string[]; painted: () => string } {
  const committed: string[] = [];
  let paint: string = '';
  const line: StreamLine = new StreamLine({
    line_commit: (html: string): void => { committed.push(html); },
    pending_paint: (html: string): void => { paint = html; },
  });
  return { line, committed, painted: (): string => paint };
}

const GREEN: string = '<span style="color:#33cc66">';

describe('the console\'s stream line', () => {
  it('commits at a newline and a CRLF, rewinds at a lone CR, and keeps the rest pending', () => {
    const { line, committed, painted } = line_make();
    line.chunk_write('data', 'one\r\ntwo\n[|] warm\r[/] warm\rthree');
    expect(committed).toEqual(['one', 'two']);
    expect(painted()).toBe('three');
    line.stream_close();
    expect(committed).toEqual(['one', 'two', 'three']);
  });

  it('carries a colour across a newline, as a terminal does, until it is reset', () => {
    const { line, committed } = line_make();
    line.chunk_write('data', '\x1b[32mgreen\nstill\x1b[0m\nplain\n');
    expect(committed).toEqual([`${GREEN}green</span>`, `${GREEN}still</span>`, 'plain']);
  });

  it('draws the same however the chunks cut the text: an escape, a link, a CRLF cut in two', () => {
    const text: string = '\x1b[32mok😀\x1b[0m \x1b]8;;https://x\x07link👩‍💻\x1b]8;;\x07\r\n\x1b[1mbold\x1b[22m\r[-]\rdone\nlast';
    const whole = line_make();
    whole.line.chunk_write('data', text);
    whole.line.stream_close();
    expect(whole.committed).toEqual([`${GREEN}ok😀</span> link👩‍💻`, 'done', 'last']);
    for (const chunks of textChunkings_list(text, 31)) {
      const cut = line_make();
      for (const chunk of chunks) cut.line.chunk_write('data', chunk);
      cut.line.stream_close();
      expect(cut.committed).toEqual(whole.committed);
    }
  });

  it('dims a status line, and a line a CR erased last is not kept at the close', () => {
    const { line, committed, painted } = line_make();
    line.chunk_write('status', '[|] warming');
    expect(painted()).toBe('<span class="dim">[|] warming</span>');
    line.chunk_write('status', '\r');
    line.stream_close();
    expect(committed).toEqual([]);
  });
});
