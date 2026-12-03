/**
 * @jest-environment jsdom
 */
/**
 * @file The question sheet has one owner: a new question settles the one it
 * displaces as cancelled (null), whichever kind each is, and every caller
 * settles exactly once; the console's line is freed with it.
 */
import { describe, it, expect } from '@jest/globals';
import { raiseSheet_ask, sessionSheet_ask } from '../../src/app/asks.js';
import type { ArgusTerminal } from '../../src/console/terminal.js';

/** A transcript whose question stands until it is settled; it counts what was open. */
function terminal_make(): { terminal: ArgusTerminal; open: () => boolean } {
  let pending: ((answer: string | null) => void) | null = null;
  const terminal = {
    ask_isOpen: (): boolean => pending !== null,
    ask_open: (): Promise<string | null> => new Promise((resolve) => { pending = resolve; }),
    ask_settle: (answer: string | null): boolean => { const one = pending; pending = null; one?.(answer); return one !== null; },
    ask_note: (): ((answer: string | null) => void) => (): void => undefined,
  } as unknown as ArgusTerminal;
  return { terminal, open: (): boolean => pending !== null };
}

/** Records each settlement of a caller's promise. */
function settlements_track(asked: Promise<string | null>, into: Array<string | null>): void {
  void asked.then((value: string | null): void => { into.push(value); });
}

const flush = async (): Promise<void> => { for (let i: number = 0; i < 4; i++) await Promise.resolve(); };

/** Presses the door's CONTINUE with a password. */
function door_answer(value: string): void {
  const door: HTMLElement = document.querySelector('.raise-sheet .vm-raise') as HTMLElement;
  (door.querySelector('#ss-errand-input') as HTMLInputElement).value = value;
  ([...door.querySelectorAll('button')].find((button) => button.textContent === 'CONTINUE') as HTMLButtonElement).click();
}

describe('the question sheet', () => {
  it('a door displaced by a door is settled as cancelled; the new one answers; one sheet stands', async () => {
    const first: Array<string | null> = [];
    const second: Array<string | null> = [];
    settlements_track(raiseSheet_ask('vm build store'), first);
    settlements_track(raiseSheet_ask('vm teardown store'), second);
    await flush();
    expect(first).toEqual([null]);
    expect(document.querySelectorAll('.question-sheet')).toHaveLength(1);
    door_answer('pw');
    await flush();
    expect(second).toEqual(['pw']);
    expect(first).toEqual([null]);
    expect(document.querySelectorAll('.question-sheet')).toHaveLength(0);
  });

  it('a door displaced by the session\'s question is settled; the session\'s answers once', async () => {
    const { terminal, open } = terminal_make();
    const door: Array<string | null> = [];
    const session: Array<string | null> = [];
    settlements_track(raiseSheet_ask('vm build store'), door);
    settlements_track(sessionSheet_ask(terminal, { kind: 'text', message: 'Name?' }), session);
    await flush();
    expect(door).toEqual([null]);
    expect(open()).toBe(true);
    terminal.ask_settle('store');
    await flush();
    expect(session).toEqual(['store']);
    expect(door).toEqual([null]);
    expect(document.querySelectorAll('.question-sheet')).toHaveLength(0);
  });

  it('the session\'s question displaced by a door is settled, its console line freed; the door answers once', async () => {
    const { terminal, open } = terminal_make();
    const session: Array<string | null> = [];
    const door: Array<string | null> = [];
    settlements_track(sessionSheet_ask(terminal, { kind: 'text', message: 'Name?' }), session);
    await flush();
    expect(open()).toBe(true);
    settlements_track(raiseSheet_ask('vm build store'), door);
    await flush();
    expect(session).toEqual([null]);
    expect(open()).toBe(false);
    door_answer('pw');
    await flush();
    expect(door).toEqual(['pw']);
    expect(session).toEqual([null]);
  });
});
