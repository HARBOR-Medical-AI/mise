/**
 * @jest-environment jsdom
 */
/**
 * @file The transcript keeps as many lines as the terminal's scrollback,
 * the oldest let go first: notes written while the terminal is the console
 * still land there (a switch back shows them), but a long session's
 * transcript no longer grows by every note it was ever told.
 */
import { describe, it, expect } from '@jest/globals';
import { ArgusTerminal, CONSOLE_SCROLLBACK_LINES } from '../../src/console/terminal.js';

/** A console on a fresh container, its submits going nowhere. */
function console_make(): { terminal: ArgusTerminal; output: HTMLElement } {
  const container: HTMLElement = document.createElement('div');
  document.body.replaceChildren(container);
  const terminal: ArgusTerminal = new ArgusTerminal(
    container,
    async (): Promise<void> => undefined,
    async (): Promise<{ completions: string[]; prefix: string }> => ({ completions: [], prefix: '' }),
  );
  const output: HTMLElement | null = container.querySelector<HTMLElement>('.argus-output');
  if (output === null) throw new Error('the console has no transcript');
  return { terminal, output };
}

describe('the transcript\'s bound', () => {
  it('is the terminal\'s scrollback', () => {
    expect(CONSOLE_SCROLLBACK_LINES).toBe(5000);
  });

  it('written six thousand lines, keeps the newest five thousand', () => {
    const { terminal, output } = console_make();
    for (let line = 1; line <= 6000; line++) terminal.line_note(`note ${line}`);
    expect(output.childElementCount).toBe(5000);
    expect(output.firstElementChild?.textContent).toBe('note 1001');
    expect(output.lastElementChild?.textContent).toBe('note 6000');
  });

  it('a page telling it notes round after round holds a bounded transcript', () => {
    const { terminal, output } = console_make();
    const counts: number[] = [];
    // A round as the disposal lane makes one: echoes, the surface's notes, a session's rendered answer.
    for (let round = 1; round <= 1500; round++) {
      terminal.line_echo(`image /home/u/series-${round}`);
      terminal.line_note(`image: 16 slices, first on screen in ${round % 40} ms`);
      terminal.line_note('image: 16 slices on hand in 8 ms');
      terminal.session_write('a250a2ffff', { status: 'ok', rendered: `feed ${round} — finishedSuccessfully\n` } as Parameters<ArgusTerminal['session_write']>[1]);
      counts.push(output.childElementCount);
    }
    expect(Math.max(...counts)).toBe(CONSOLE_SCROLLBACK_LINES);
    expect(counts.slice(-100).every((count: number): boolean => count === CONSOLE_SCROLLBACK_LINES)).toBe(true);
  });

  it('never lets go of the block a running command streams into: five thousand notes later, its output still lands on the page', () => {
    const { terminal, output } = console_make();
    terminal.output_write('stdout', 'first line\n');
    const block: Element | null = output.querySelector('.argus-stream');
    for (let line = 1; line <= CONSOLE_SCROLLBACK_LINES; line++) terminal.line_note(`note ${line}`);
    terminal.output_write('stdout', 'second line\n');
    expect(block?.isConnected).toBe(true);
    expect(output.querySelector('.argus-stream')).toBe(block);
    expect(block?.textContent).toContain('second line');
    // The oldest go first: the stream's first line, then the first note.
    expect(block?.textContent).not.toContain('first line');
    expect(output.firstElementChild).toBe(block);
    expect(output.children[1]?.textContent).toBe('note 2');
    expect(output.lastElementChild?.textContent).toBe(`note ${CONSOLE_SCROLLBACK_LINES}`);
  });

  it('counts each line a running command completes: one write of more lines than the bound keeps the newest, the block and the notes after it', () => {
    const { terminal, output } = console_make();
    const lines: number = CONSOLE_SCROLLBACK_LINES + 2;
    terminal.output_write('stdout', Array.from({ length: lines }, (_: unknown, at: number): string => `out ${at + 1}\n`).join(''));
    const block: Element | null = output.querySelector('.argus-stream');
    expect(block?.textContent).not.toContain('out 2\n');
    expect(block?.textContent).toContain(`out ${lines}\n`);
    terminal.line_note('a newer note');
    terminal.output_write('stdout', 'still streaming');
    expect(output.lastElementChild?.textContent).toBe('a newer note');
    expect(block?.isConnected).toBe(true);
    expect(block?.textContent).not.toContain('out 3\n');
    expect(block?.textContent).toContain(`out ${lines}\n`);
    // The line still being written stays where the next output lands.
    expect(block?.lastElementChild?.className).toBe('argus-stream-pending');
    expect(block?.lastElementChild?.textContent).toBe('still streaming');
    const kept: number = (block?.textContent?.match(/\n/g) ?? []).length + (output.childElementCount - 1);
    expect(kept).toBe(CONSOLE_SCROLLBACK_LINES);
  });
});
