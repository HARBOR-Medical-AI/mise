/**
 * @file Each run of a job writes its own log, named by its record: a restart
 * saves its record first (the one commit) and removes the run it replaced's
 * log only by that exact name, once the commit is confirmed on disk; a save
 * that fails starts nothing and changes nothing; nothing is ever swept.
 */
import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { JobRefusal, JobRunner, runner_install, type JobContext, type JobRecord, type JobSource } from '../src/core/runner.js';

const STEPS: JobSource = { id: 'steps', label: 'build steps' };

/** A job that logs a line and ends. */
const job_saying = (line: string) => async (context: JobContext): Promise<void> => { context.log_write(line); };

/** A log's lines without their time stamps. */
const lines_of = (log: string | null): string[] => (log ?? '').split('\n').filter((line: string): boolean => line !== '').map((line: string): string => line.replace(/^\S+ /, ''));

describe('a job\'s runs', () => {
  let root: string;

  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-runs-')); });
  afterEach(() => {
    jest.restoreAllMocks();
    fs.chmodSync(path.join(root), 0o700);
    if (fs.existsSync(path.join(root, 'steps'))) fs.chmodSync(path.join(root, 'steps'), 0o700);
    fs.rmSync(root, { recursive: true, force: true });
    runner_install(null);
  });

  /** The record on disk. */
  const record_read = (id: string): JobRecord => JSON.parse(fs.readFileSync(path.join(root, 'steps', `${id}.json`), 'utf-8')) as JobRecord;

  it('logs each run apart, named by its record; a restart retires the old run\'s log once its record is saved', async () => {
    const runner: JobRunner = new JobRunner(root, [STEPS], () => true);
    await runner.job_start('steps', 'build', 'Build', job_saying('first')).finished;
    const first: JobRecord = record_read('build');
    expect(first.log).toMatch(/^[0-9a-f]{16}$/);
    const firstLog: string = path.join(root, 'steps', 'logs', `${first.log as string}.log`);
    expect(fs.existsSync(firstLog)).toBe(true);
    await runner.job_start('steps', 'build', 'Build', job_saying('second')).finished;
    const second: JobRecord = record_read('build');
    expect(second.log).not.toBe(first.log);
    expect(fs.existsSync(firstLog)).toBe(false);
    expect(lines_of(runner.log_read('steps', 'build'))).toEqual(['second']);
  });

  it('starts nothing and changes nothing when the new record cannot be saved', async () => {
    const runner: JobRunner = new JobRunner(root, [STEPS], () => true);
    await runner.job_start('steps', 'build', 'Build', job_saying('first')).finished;
    const before: string = fs.readFileSync(path.join(root, 'steps', 'build.json'), 'utf-8');
    const log: string | null = runner.log_read('steps', 'build');
    fs.chmodSync(path.join(root, 'steps'), 0o500);
    let ran: number = 0;
    expect(() => runner.job_start('steps', 'build', 'Build', async () => { ran += 1; })).toThrow(JobRefusal);
    fs.chmodSync(path.join(root, 'steps'), 0o700);
    expect(ran).toBe(0);
    expect(fs.readFileSync(path.join(root, 'steps', 'build.json'), 'utf-8')).toBe(before);
    expect(runner.log_read('steps', 'build')).toBe(log);
    expect(runner.job_get('steps', 'build')?.state).toBe('done');
    expect(new JobRunner(root, [STEPS], () => true).job_get('steps', 'build')?.state).toBe('done');
  });

  it('keeps the old run\'s log when the new record\'s commit is not confirmed on disk', async () => {
    const runner: JobRunner = new JobRunner(root, [STEPS], () => true);
    await runner.job_start('steps', 'build', 'Build', job_saying('first')).finished;
    const firstLog: string = path.join(root, 'steps', 'logs', `${record_read('build').log as string}.log`);
    const folder: string = path.join(root, 'steps');
    const open = fs.openSync;
    jest.spyOn(fs, 'openSync').mockImplementation(((file: fs.PathLike, flags?: fs.OpenMode, mode?: fs.Mode): number => {
      if (file === folder) throw Object.assign(new Error('EIO'), { code: 'EIO' });
      return open(file, flags, mode);
    }) as typeof fs.openSync);
    await runner.job_start('steps', 'build', 'Build', job_saying('second')).finished;
    expect(fs.existsSync(firstLog)).toBe(true);
  });

  it('starts though the old run\'s log cannot be removed: it stays, and nothing else is touched', async () => {
    const runner: JobRunner = new JobRunner(root, [STEPS], () => true);
    await runner.job_start('steps', 'build', 'Build', job_saying('first')).finished;
    const firstLog: string = path.join(root, 'steps', 'logs', `${record_read('build').log as string}.log`);
    jest.spyOn(fs, 'rmSync').mockImplementation((): void => { throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); });
    let ran: number = 0;
    await runner.job_start('steps', 'build', 'Build', async () => { ran += 1; }).finished;
    expect(ran).toBe(1);
    expect(fs.existsSync(firstLog)).toBe(true);
    expect(record_read('build').state).toBe('done');
  });

  it('reads a record written before runs were named at <id>.log, and its next run retires that log', async () => {
    const folder: string = path.join(root, 'steps');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'old.json'), JSON.stringify({ id: 'old', source: 'steps', label: 'Old', state: 'done', started: '2026-11-01T00:00:00.000Z', data: {} }));
    fs.writeFileSync(path.join(folder, 'old.log'), '10:00:00 kept from before\n');
    const runner: JobRunner = new JobRunner(root, [STEPS], () => true);
    expect(lines_of(runner.log_read('steps', 'old'))).toEqual(['kept from before']);
    await runner.job_start('steps', 'old', 'Old', job_saying('again')).finished;
    expect(fs.existsSync(path.join(folder, 'old.log'))).toBe(false);
    expect(lines_of(runner.log_read('steps', 'old'))).toEqual(['again']);
  });

  it('sweeps nothing: a torn record and a log no record names are left as they are', async () => {
    const folder: string = path.join(root, 'steps');
    fs.mkdirSync(path.join(folder, 'logs'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'torn.json'), '{"id": "tor');
    fs.writeFileSync(path.join(folder, 'torn.log'), 'what it said\n');
    fs.writeFileSync(path.join(folder, 'logs', '0123456789abcdef.log'), 'a run no record names\n');
    const runner: JobRunner = new JobRunner(root, [STEPS], () => true);
    await runner.job_start('steps', 'other', 'Other', job_saying('x')).finished;
    expect(fs.readFileSync(path.join(folder, 'torn.log'), 'utf-8')).toBe('what it said\n');
    expect(fs.existsSync(path.join(folder, 'logs', '0123456789abcdef.log'))).toBe(true);
    expect(fs.readFileSync(path.join(folder, 'torn.json'), 'utf-8')).toBe('{"id": "tor');
  });

  it('starts and logs a job whose name is as long as a name may be', async () => {
    const runner: JobRunner = new JobRunner(root, [STEPS], () => true);
    const id: string = 'j'.repeat(240);
    await runner.job_start('steps', id, 'Long', job_saying('long')).finished;
    expect(lines_of(runner.log_read('steps', id))).toEqual(['long']);
  });
  it('says a log that does not read, never an empty one, and keeps it at the next run', async () => {
    const runner: JobRunner = new JobRunner(root, [STEPS], () => true);
    await runner.job_start('steps', 'build', 'Build', job_saying('first')).finished;
    const firstLog: string = path.join(root, 'steps', 'logs', `${record_read('build').log as string}.log`);
    fs.chmodSync(firstLog, 0o000);
    const again: JobRunner = new JobRunner(root, [STEPS], () => true);
    expect(again.log_read('steps', 'build')).toBe('(its log did not read: EACCES)\n');
    await again.job_start('steps', 'build', 'Build', job_saying('second')).finished;
    expect(fs.existsSync(firstLog)).toBe(true);
    fs.chmodSync(firstLog, 0o600);
  });

  it('loads only a record that is its file\'s job: another source or id, or a name that is no run, removes nothing', async () => {
    const outside: string = path.join(root, 'outside');
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'foo.log'), 'DO_NOT_DELETE\n');
    const jobs: string = path.join(root, 'jobs');
    const folder: string = path.join(jobs, 'steps');
    fs.mkdirSync(folder, { recursive: true });
    const made = (file: string, record: object): void => fs.writeFileSync(path.join(folder, file), JSON.stringify({ label: 'L', state: 'done', started: '2026-01-01T00:00:00Z', data: {}, ...record }));
    made('foo.json', { id: 'foo', source: '../outside' });
    made('bar.json', { id: 'other', source: 'steps' });
    made('baz.json', { id: 'baz', source: 'steps', log: '../../outside/foo' });
    fs.writeFileSync(path.join(folder, 'baz.log'), 'not this record\'s\n');
    const runner: JobRunner = new JobRunner(jobs, [STEPS], () => true);
    expect(runner.job_get('steps', 'foo')).toBeUndefined();
    expect(runner.job_get('steps', 'other')).toBeUndefined();
    expect(runner.log_read('steps', 'baz')).toBe('(its log did not read: its record names no run log)\n');
    for (const id of ['foo', 'baz']) await runner.job_start('steps', id, 'Real', job_saying('x')).finished;
    expect(fs.readFileSync(path.join(outside, 'foo.log'), 'utf-8')).toBe('DO_NOT_DELETE\n');
    expect(fs.readFileSync(path.join(folder, 'baz.log'), 'utf-8')).toBe('not this record\'s\n');
    expect(fs.existsSync(path.join(folder, 'bar.json'))).toBe(true);
  });

  it('refuses a start whose log has nowhere to go, before anything is committed', async () => {
    const runner: JobRunner = new JobRunner(root, [STEPS], () => true);
    await runner.job_start('steps', 'build', 'Build', job_saying('first')).finished;
    const before: string = fs.readFileSync(path.join(root, 'steps', 'build.json'), 'utf-8');
    fs.rmSync(path.join(root, 'steps', 'logs'), { recursive: true });
    fs.writeFileSync(path.join(root, 'steps', 'logs'), 'a file where the logs folder goes');
    let ran: number = 0;
    expect(() => runner.job_start('steps', 'build', 'Build', async () => { ran += 1; })).toThrow(JobRefusal);
    expect(ran).toBe(0);
    expect(fs.readFileSync(path.join(root, 'steps', 'build.json'), 'utf-8')).toBe(before);
  });

  it('refuses a restart whose logs folder cannot be written, the record and log it would replace untouched', async () => {
    const runner: JobRunner = new JobRunner(root, [STEPS], () => true);
    await runner.job_start('steps', 'build', 'Build', job_saying('first')).finished;
    const before: string = fs.readFileSync(path.join(root, 'steps', 'build.json'), 'utf-8');
    const logs: string = path.join(root, 'steps', 'logs');
    const firstLog: string = path.join(logs, `${record_read('build').log as string}.log`);
    fs.chmodSync(logs, 0o500);
    let ran: number = 0;
    try {
      expect(() => runner.job_start('steps', 'build', 'Build', async () => { ran += 1; })).toThrow(JobRefusal);
    } finally {
      fs.chmodSync(logs, 0o700);
    }
    expect(ran).toBe(0);
    expect(fs.readFileSync(path.join(root, 'steps', 'build.json'), 'utf-8')).toBe(before);
    expect(lines_of(fs.readFileSync(firstLog, 'utf-8'))).toEqual(['first']);
    expect(fs.readdirSync(logs)).toEqual([path.basename(firstLog)]);
  });

  it('keeps the lines of a run picked up again whose logs folder is gone', async () => {
    const run: string = '0123456789abcdef';
    fs.mkdirSync(path.join(root, 'steps'), { recursive: true });
    fs.writeFileSync(path.join(root, 'steps', 'build.json'), JSON.stringify({ id: 'build', source: 'steps', label: 'Build', state: 'running', started: '2026-01-01T00:00:00.000Z', data: {}, log: run }));
    const resuming: JobSource = { ...STEPS, resume: () => job_saying('went on') };
    const runner: JobRunner = new JobRunner(root, [resuming], () => true);
    expect(runner.jobs_resume()).toBe(1);
    for (let tries = 0; record_read('build').state === 'running' && tries < 200; tries++) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(record_read('build').state).toBe('done');
    expect(lines_of(fs.readFileSync(path.join(root, 'steps', 'logs', `${run}.log`), 'utf-8'))).toEqual(['picked up again after a restart', 'went on']);
  });

  it('writes a restarted run\'s lines to disk under a umask that takes the owner\'s write, its log made 0600', async () => {
    const runner: JobRunner = new JobRunner(root, [STEPS], () => true);
    await runner.job_start('steps', 'build', 'Build', job_saying('first')).finished;
    const previous: number = process.umask(0o200);
    try {
      await runner.job_start('steps', 'build', 'Build', job_saying('under the umask')).finished;
    } finally {
      process.umask(previous);
    }
    const log: string = path.join(root, 'steps', 'logs', `${record_read('build').log as string}.log`);
    expect(fs.statSync(log).mode & 0o777).toBe(0o600);
    expect(lines_of(new JobRunner(root, [STEPS], () => true).log_read('steps', 'build'))).toEqual(['under the umask']);
  });

  it('records how a job ended though its log cannot be written', async () => {
    const runner: JobRunner = new JobRunner(root, [STEPS], () => true);
    const logs: string = path.join(root, 'steps', 'logs');
    const ended: JobRecord = await runner.job_start('steps', 'build', 'Build', async (context: JobContext): Promise<void> => {
      fs.rmSync(logs, { recursive: true });
      fs.writeFileSync(logs, 'a file where the logs folder goes');
      context.log_write('lost to disk, kept in the tail');
      throw new Error('boom');
    }).finished;
    expect(ended.state).toBe('failed');
    expect(record_read('build')).toMatchObject({ state: 'failed', outcome: 'boom', ended: expect.any(String) });
  });
});
