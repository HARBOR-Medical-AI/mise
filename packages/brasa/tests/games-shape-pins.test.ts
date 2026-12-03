/**
 * @file The games' longer routines pinned by what they answer: a file's
 * magic for every kind it knows, QR matrices of every version and mask
 * (by hash) with their penalties, the moon's phase names round a cycle,
 * hangman played by a scripted surface, and the stopwatch's every verb.
 */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { createHash } from 'node:crypto';
import { cuminMock_install } from './support/cuminMock.js';

cuminMock_install(() => ({
  envelope_ok: (rendered: string, model?: unknown) => ({ status: 'ok', rendered, model }),
  envelope_error: (rendered: string, _errors?: unknown, renderedErr?: string) => (renderedErr !== undefined ? { status: 'error', rendered, renderedErr } : { status: 'error', rendered }),
}));
const answers: string[] = [];
const lines: string[] = [];
jest.unstable_mockModule('../src/core/question.js', () => ({
  repl_question: async (_prompt: string): Promise<string> => {
    const next: string | undefined = answers.shift();
    if (next === undefined) throw new Error('no surface');
    return next;
  },
}));
jest.unstable_mockModule('../src/core/sink.js', () => ({ sink_dataLine: (text: string): void => { lines.push(text); } }));
jest.unstable_mockModule('@fnndsc/chili/commands/fs/cat.js', () => ({ files_catBinary: jest.fn(async () => ({ ok: false })), files_cat: jest.fn(async () => ({ ok: false })) }));
jest.unstable_mockModule('../src/builtins/utils.js', () => ({ path_resolve: async (p: string): Promise<string> => p, storePath_resolve: async (p: string): Promise<string> => p, error_stripDebugPrefix: (s: string): string => s }));

const { magic_derive } = await import('../src/builtins/games/bytes.js');
const { qr_encode, qr_render, penalty_compute } = await import('../src/builtins/games/qr.js');
const { moon_phase } = await import('../src/builtins/games/sky.js');
const { hangman_run, HANGMAN_WORDS } = await import('../src/builtins/games/play.js');
const { stopwatch_run, stopwatch_reset } = await import('../src/builtins/games/chimes.js');

const plain = (text: string): string => text.replace(/\x1b\[[0-9;]*m/g, '');

beforeEach(() => { answers.length = 0; lines.length = 0; });

/** A buffer of a length, zeros, with some bytes written at offsets. */
function bytes_make(length: number, at: Array<[number, string | number[]]>): Buffer {
  const b: Buffer = Buffer.alloc(length);
  for (const [offset, what] of at) {
    if (typeof what === 'string') b.write(what, offset, 'latin1');
    else Buffer.from(what).copy(b, offset);
  }
  return b;
}

describe('magic_derive: every kind, in the order they are tried', () => {
  it('answers each signature, the overlaps by order, and the kinds of text', () => {
    const cases: Array<[string, Buffer, string?]> = [
      ['empty', Buffer.alloc(0)],
      ['dicom', bytes_make(200, [[128, 'DICM']])],
      ['dicom that is also gzip', bytes_make(200, [[0, [0x1f, 0x8b]], [128, 'DICM']])],
      ['dicom too short', bytes_make(132, [[128, 'DICM']])],
      ['gzip nii', bytes_make(10, [[0, [0x1f, 0x8b]]]), 'brain.NII.GZ'],
      ['gzip', bytes_make(10, [[0, [0x1f, 0x8b]]]), 'x.gz'],
      ['nifti1 n+1', bytes_make(352, [[344, 'n+1\0']])],
      ['nifti1 ni1', bytes_make(352, [[344, 'ni1\0']])],
      ['nifti2', bytes_make(8, [[4, 'n+2\0']])],
      ['png', bytes_make(8, [[0, '\x89PNG']])],
      ['jpeg', bytes_make(8, [[0, [0xff, 0xd8]]])],
      ['gif', bytes_make(8, [[0, 'GIF8']])],
      ['pdf', bytes_make(8, [[0, '%PDF']])],
      ['zip', bytes_make(8, [[0, 'PK']])],
      ['midi', bytes_make(8, [[0, 'MThd']])],
      ['riff', bytes_make(8, [[0, 'RIFF']])],
      ['bmp', bytes_make(8, [[0, 'BM']])],
      ['ar', bytes_make(8, [[0, '!<arch>']])],
      ['elf', bytes_make(8, [[0, '\x7fELF']])],
      ['ustar at 0', bytes_make(8, [[0, 'ustar']])],
      ['ustar at 257', bytes_make(300, [[257, 'ustar']])],
      ['bzip2', bytes_make(8, [[0, 'BZh']])],
      ['xz', bytes_make(8, [[0, '\xfd7zXZ\0']])],
      ['json', Buffer.from('  {"a": 1}\n')],
      ['json list', Buffer.from('[1, 2]')],
      ['script', Buffer.from('#!/bin/sh\necho hi\n')],
      ['xml', Buffer.from('<?xml version="1.0"?><a/>')],
      ['html', Buffer.from('<!DOCTYPE html><html></html>')],
      ['html bare', Buffer.from('<html><body></body></html>')],
      ['csv', Buffer.from('a,b\n1,2\n3,4\n')],
      ['one line with commas', Buffer.from('a,b')],
      ['utf8', Buffer.from('café au lait\n')],
      ['ascii', Buffer.from('hello world\n')],
      ['data', Buffer.from([0, 1, 2, 3, 4, 5, 6, 7])],
      ['mostly text', Buffer.concat([Buffer.from('a'.repeat(96)), Buffer.from([0, 1, 2, 3])])],
      ['too little text', Buffer.concat([Buffer.from('a'.repeat(95)), Buffer.from([0, 1, 2, 3, 4])])],
    ];
    expect(cases.map(([what, bytes, name]) => [what, magic_derive(bytes, name)])).toMatchSnapshot();
  });
});

describe('qr_encode: every version and mask, by hash', () => {
  it('draws the same matrices, penalties and lines', () => {
    const texts: string[] = ['', 'a', 'https://titan.tch.harvard.edu', 'x'.repeat(30), 'y'.repeat(60), 'z'.repeat(100), 'ü'.repeat(70), 'w'.repeat(150), 'v'.repeat(200), 'q'.repeat(230), 'p'.repeat(271), 'o'.repeat(272)];
    const out: unknown[] = [];
    for (const text of texts) {
      const best = qr_encode(text);
      if (best === null) { out.push({ length: text.length, encoded: null }); continue; }
      const masks: string[] = [];
      for (let mask: number = 0; mask < 8; mask++) {
        const forced = qr_encode(text, mask);
        masks.push(`${forced?.mask}:${penalty_compute(forced?.dark ?? [])}:${createHash('sha256').update(JSON.stringify(forced?.dark)).digest('hex').slice(0, 16)}`);
      }
      out.push({ length: text.length, version: best.version, size: best.size, mask: best.mask, masks, render: createHash('sha256').update(qr_render(best.dark).join('\n')).digest('hex').slice(0, 16) });
    }
    expect(out).toMatchSnapshot();
  });
});

describe('moon_phase: the names round a cycle', () => {
  it('names each day of two months', () => {
    const names: string[] = [];
    for (let day: number = 0; day < 60; day++) {
      const phase = moon_phase(new Date(Date.UTC(2026, 0, 1, 6 * (day % 4)) + day * 86400000 * 1.01));
      names.push(`${day}:${phase.name}:${phase.illumination.toFixed(3)}:${phase.toFull.toFixed(2)}:${phase.toNew.toFixed(2)}`);
    }
    expect(names).toMatchSnapshot();
  });
});

describe('hangman: played by a scripted surface', () => {
  it('wins by letters, by the word, loses by letters and by wrong words, quits, and is refused without a surface', async () => {
    const random = jest.spyOn(Math, 'random');
    const results: unknown[] = [];
    const word: string = HANGMAN_WORDS[0] as string;
    const letters: string[] = [...new Set(word)];
    const missing: string[] = [...'abcdefghijklmnopqrstuvwxyz'].filter((c: string): boolean => !word.includes(c));
    const scripts: string[][] = [
      [...letters],
      ['1', 'AB', missing[0] as string, missing[0] as string, word],
      [...missing.slice(0, 8)],
      ['nope', 'nada', 'zilch', 'never', 'nothing', 'none', 'no'],
      [letters[0] as string, 'q'],
      [letters[0] as string],
    ];
    for (const script of scripts) {
      random.mockReturnValue(0);
      answers.length = 0; lines.length = 0;
      answers.push(...script);
      const end = await hangman_run();
      results.push({ script, end: { ...end, rendered: plain(end.rendered) }, lines: lines.map(plain) });
    }
    random.mockRestore();
    expect(results).toMatchSnapshot();
  });
});

describe('stopwatch: every verb, running and stopped', () => {
  it('starts, laps, stops, resumes, shows and resets', async () => {
    const now = jest.spyOn(Date, 'now');
    stopwatch_reset();
    const said: unknown[] = [];
    const steps: Array<[number, 'start' | 'stop' | 'lap' | 'reset' | 'show']> = [
      [1000, 'show'], [1000, 'lap'], [1000, 'stop'], [2000, 'start'], [2500, 'start'], [5000, 'lap'], [9000, 'lap'], [9500, 'show'],
      [12000, 'stop'], [13000, 'show'], [14000, 'start'], [20000, 'show'], [21000, 'reset'], [22000, 'show'],
    ];
    for (const [at, verb] of steps) {
      now.mockReturnValue(at);
      const answer = await stopwatch_run(verb);
      said.push({ at, verb, ...answer, rendered: plain(answer.rendered) });
    }
    now.mockRestore();
    expect(said).toMatchSnapshot();
  });
});
