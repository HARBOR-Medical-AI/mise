/**
 * @file A chell script file exits with the status its play ended with, heard
 * as the play ends: a joblet that settles afterwards (while the run's
 * checkpoint is flushed) never changes it.
 *
 * @module
 */
import { describe, it, expect, jest } from '@jest/globals';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { hostFiles_take, type BrasaEngine, type CompletionResult, type LineOptions } from '@fnndsc/brasa';
import type { CommandEnvelope } from '@fnndsc/menu';

jest.unstable_mockModule('../src/builtins/sys/prompt.js', () => ({
  builtin_prompt: jest.fn(async (): Promise<void> => undefined),
}));

const { script_execute } = await import('../src/core/scriptRun.js');

/**
 * An engine whose play ends with the status given, and after which a joblet's line ends failing.
 *
 * @param code - The status the play ends with.
 * @param lines - Collects the lines asked of it.
 * @returns The engine.
 */
function engine_make(code: number, lines: string[], file?: string, proved?: boolean[]): BrasaEngine {
  return {
    line_execute: async (line: string, options?: LineOptions): Promise<CommandEnvelope[]> => {
      lines.push(line);
      if (file !== undefined && proved !== undefined) proved.push(hostFiles_take(file));
      options?.ended?.(code);
      // A joblet that settles now leaves its own status as the process's.
      process.exitCode = 1;
      return [{ status: code === 0 ? 'ok' : 'error', rendered: '' }];
    },
    line_complete: async (prefix: string): Promise<CompletionResult> => ({ candidates: [], prefix }),
    sink_install: (): void => undefined,
    surface_install: (): void => undefined,
  };
}

describe('script_execute', () => {
  it('answers the status the script\'s play ended with, whatever settles after it', async () => {
    // A folder whose name a shell must quote: the play is given the file as it is named.
    const folder: string = mkdtempSync(path.join(tmpdir(), "chell-script-it's a\nline "));
    const before: typeof process.exitCode = process.exitCode;
    try {
      const file: string = path.join(folder, 'flow.chell');
      writeFileSync(file, 'pwd\n');
      const lines: string[] = [];
      const proved: boolean[] = [];
      expect(await script_execute(engine_make(0, lines, file, proved), file)).toBe(0);
      expect(proved).toEqual([true]);
      expect(hostFiles_take(file)).toBe(false);
      expect(lines).toHaveLength(1);
      expect((lines[0] as string).startsWith('play ')).toBe(true);
      // The operands, read back as a POSIX shell reads them, are exactly one: the file's own path.
      const operands: string = (lines[0] as string).slice('play '.length);
      // Each read back NUL-ended, so a newline in the path stays inside its operand.
      const read: string = execFileSync('sh', ['-c', `set -- ${operands}; printf '%s\\0' "$@"`], { encoding: 'utf8' });
      expect(read.split('\0').slice(0, -1)).toEqual([file]);
      expect(await script_execute(engine_make(2, lines), file)).toBe(2);
    } finally {
      process.exitCode = before;
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('answers 1 for a file that is not there, and asks the engine nothing', async () => {
    const lines: string[] = [];
    const quiet = jest.spyOn(console, 'error').mockImplementation((): void => undefined);
    try {
      expect(await script_execute(engine_make(0, lines), '/nowhere/flow.chell')).toBe(1);
    } finally {
      quiet.mockRestore();
    }
    expect(lines).toEqual([]);
  });

  it('resolves a symlink followed by .. to the physical script file opened on disk', async () => {
    const folder: string = mkdtempSync(path.join(tmpdir(), 'chell-script-link-'));
    const before: typeof process.exitCode = process.exitCode;
    try {
      mkdirSync(path.join(folder, 'a'), { recursive: true });
      mkdirSync(path.join(folder, 'b', 'sub'), { recursive: true });
      symlinkSync(path.join(folder, 'b', 'sub'), path.join(folder, 'a', 'jump'));
      const decoy: string = path.join(folder, 'a', 'flow.chell');
      writeFileSync(decoy, 'echo FROM_A\n');
      writeFileSync(path.join(folder, 'b', 'flow.chell'), 'echo FROM_B\n');
      const target: string = realpathSync(path.join(folder, 'b', 'flow.chell'));
      const lines: string[] = [];
      const proved: boolean[] = [];
      const operand: string = `${folder}/a/jump/../flow.chell`;
      expect(await script_execute(engine_make(0, lines, target, proved), operand)).toBe(0);
      expect(proved).toEqual([true]);
      expect(lines).toEqual([`play '${target}'`]);
    } finally {
      process.exitCode = before;
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
