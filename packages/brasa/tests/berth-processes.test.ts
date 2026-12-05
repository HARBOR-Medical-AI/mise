/**
 * @file The person's processes in a berth, read from a fake `/proc`: the
 * session's own left out (this process, its parents, its console terminals,
 * the chells attached to it, what only holds those chells, and the shells those start), everything else listed with the files it holds
 * open under the outgoing folder.
 */
import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { processesOwn_list, surface_is } = await import('../src/builtins/berth/berthProcesses.js');
const { pathBytes_show } = await import('../src/builtins/berth/berthClosed.js');

/** This test's user, who owns every fake process. */
const UID: number = process.getuid?.() ?? 0;
/** The session's own process in the fake tree. */
const SELF: number = 10;
const OUTGOING: string = '/outgoing';

let procRoot: string;

/**
 * Puts one process in the fake `/proc`.
 *
 * @param pid - Its id.
 * @param ppid - Its parent's.
 * @param comm - Its command name.
 * @param argv - Its command line; none for a kernel thread.
 * @param env - Its environment.
 * @param fds - Its open descriptors: number to target.
 */
function process_put(pid: number, ppid: number, comm: string, argv: string[], env: string[] = [], fds: Record<string, string> = {}): void {
  const folder: string = join(procRoot, String(pid));
  mkdirSync(join(folder, 'fd'), { recursive: true });
  writeFileSync(join(folder, 'stat'), `${pid} (${comm}) S ${ppid} ${pid} ${pid} 0 -1 4194560 0 0 0 0`);
  writeFileSync(join(folder, 'cmdline'), argv.length === 0 ? '' : `${argv.join('\0')}\0`);
  writeFileSync(join(folder, 'environ'), env.length === 0 ? '' : `${env.join('\0')}\0`);
  for (const [fd, target] of Object.entries(fds)) symlinkSync(target, join(folder, 'fd', fd));
}

beforeEach(() => {
  procRoot = mkdtempSync(join(tmpdir(), 'berth-proc-'));
  process_put(1, 0, 'tini', ['tini', '--', 'launch']);
  process_put(5, 1, 'sh', ['sh', '-c', 'calypso']);
  process_put(SELF, 5, 'node', ['node', 'calypso'], ['HOME=/home/alice']);
  process_put(20, SELF, 'node', ['node', 'chell', '--remote', 'alice'], ['CHELL_TERMINAL=abc', 'HOME=/home/alice']);
  process_put(21, 20, 'bash', ['bash', '-i'], ['CHELL_TERMINAL=abc']);
  process_put(22, 21, 'python3', ['python3', 'train.py', '--epochs', '3'], ['CHELL_TERMINAL=abc'], {
    0: '/dev/pts/0', 3: `${OUTGOING}/model.pt`, 4: '/etc/hosts', 5: `${OUTGOING}/logs/run.txt (deleted)`, 6: `${OUTGOING}/model.pt`, 7: '/outgoingness/x',
  });
  process_put(23, 22, 'sh', ['sh', '-c', 'nvidia-smi']);
  process_put(30, 1, 'vim', ['vim', 'notes.md']);
  process_put(40, SELF, 'node', ['node', 'worker.js']);
  process_put(50, 2, 'kworker/0:1', []);
  process_put(60, 1, '(sd pam)', ['(sd-pam)']);
  mkdirSync(join(procRoot, 'self'));
  writeFileSync(join(procRoot, 'uptime'), '1 1');
});

afterEach(() => {
  rmSync(procRoot, { recursive: true, force: true });
});

describe('the person\'s processes in a berth', () => {
  it('leaves out the session: this process, its parents, its console terminals and the shells they start', () => {
    const running = processesOwn_list(OUTGOING, procRoot, SELF, UID);
    expect(running.map((one) => one.pid)).toEqual([22, 23, 30, 40, 60]);
  });

  it('says each command and the files it holds open under the folder, once each', () => {
    const running = processesOwn_list(OUTGOING, procRoot, SELF, UID);
    expect(running[0]).toEqual({ pid: 22, command: 'python3 train.py --epochs 3', open: [`${OUTGOING}/logs/run.txt`, `${OUTGOING}/model.pt`] });
    expect(running.find((one) => one.pid === 30)).toEqual({ pid: 30, command: 'vim notes.md', open: [] });
    expect(running.find((one) => one.pid === 60)?.command).toBe('(sd-pam)');
  });

  it('a shell started by the person\'s own work is theirs, and a child of the session with no terminal mark is theirs', () => {
    const pids: number[] = processesOwn_list(OUTGOING, procRoot, SELF, UID).map((one) => one.pid);
    expect(pids).toContain(23);
    expect(pids).toContain(40);
    expect(pids).not.toContain(21);
  });

  it('leaves out a chell attached from elsewhere in the berth, as the walk on titan had it, and the shell it starts; the work under that shell is listed', () => {
    // `docker exec <berth> chell --remote … -c berth close`: no parent in the berth, the surface the close is typed at.
    process_put(523, 0, 'node', ['node', '/usr/local/bin/chell', '--remote', 'alice@http://cube:8000/api/v1/', '-c', 'berth close --title titan-walk']);
    process_put(524, 523, 'zsh', ['zsh', '-c', 'nvim notes.md']);
    process_put(525, 524, 'nvim', ['nvim', 'notes.md'], [], { 3: `${OUTGOING}/notes.md` });
    // A chell that is not attached to anything, and a word that only looks like chell, are the person's.
    process_put(526, 1, 'node', ['node', '/opt/mise/chell/dist/index.js', 'alice@http://cube:8000/api/v1/']);
    process_put(527, 1, 'less', ['less', 'chell.txt', '--remote']);
    const pids: number[] = processesOwn_list(OUTGOING, procRoot, SELF, UID).map((one) => one.pid);
    expect(pids).not.toContain(523);
    expect(pids).not.toContain(524);
    expect(pids).toContain(525);
    expect(pids).toContain(526);
    expect(pids).toContain(527);
  });

  it('leaves out the processes that only hold an attached chell, as the walk on pangea had them, and stops at one that holds work', () => {
    // `zsh -c 'timeout 60 chell --remote … -c "berth close"'` typed in a terminal of the berth.
    process_put(600, 1, 'zsh', ['zsh', '-c', 'timeout 60 chell --remote alice -c "berth close"']);
    process_put(601, 600, 'timeout', ['timeout', '60', 'chell', '--remote', 'alice', '-c', 'berth close']);
    process_put(602, 601, 'node', ['node', '/usr/local/bin/chell', '--remote', 'alice', '-c', 'berth close']);
    // A shell that runs work beside its attached chell holds work: it is listed, and so is the work.
    process_put(610, 1, 'zsh', ['zsh', '-i']);
    process_put(611, 610, 'node', ['node', '/usr/local/bin/chell', '--remote', 'alice']);
    process_put(612, 610, 'python3', ['python3', 'train.py']);
    const pids: number[] = processesOwn_list(OUTGOING, procRoot, SELF, UID).map((one) => one.pid);
    expect(pids).not.toContain(600);
    expect(pids).not.toContain(601);
    expect(pids).not.toContain(602);
    expect(pids).not.toContain(611);
    expect(pids).toContain(610);
    expect(pids).toContain(612);
    // PID 1 holds the person's vim, so the walk never reaches past the shell.
    expect(pids).toContain(30);
  });

  it('knows an attached chell by its name and --remote, under any path or script suffix', () => {
    expect(surface_is(['node', '/usr/local/bin/chell', '--remote', 'alice@http://cube/api/v1/', '-c', 'berth close'])).toBe(true);
    expect(surface_is(['/usr/bin/node', '/opt/mise/node_modules/.bin/chell.js', '--remote', 'alice', '--attach', 'ws://x'])).toBe(true);
    expect(surface_is(['chell', '--remote'])).toBe(true);
    // Run from a checkout or an npm install, by chell's package entry.
    expect(surface_is(['node', '/home/ana/src/mise/packages/chell/dist/index.js', '--remote', 'alice'])).toBe(true);
    expect(surface_is(['node', '/opt/mise/node_modules/@fnndsc/chell/dist/index.js', '--remote', 'alice'])).toBe(true);
    expect(surface_is(['node', '/opt/mise/node_modules/@fnndsc/calypso/dist/index.js', '--remote'])).toBe(false);
    expect(surface_is(['node', '/usr/local/bin/chell', 'alice@http://cube/api/v1/', '--daemon'])).toBe(false);
    expect(surface_is(['less', 'chell.txt', '--remote'])).toBe(false);
    expect(surface_is(['node', 'mychell', '--remote'])).toBe(false);
  });

  it('lists nothing of another user, and nothing where there is no /proc', () => {
    expect(processesOwn_list(OUTGOING, procRoot, SELF, UID + 1)).toEqual([]);
    expect(processesOwn_list(OUTGOING, join(procRoot, 'missing'), SELF, UID)).toEqual([]);
  });

  it('reads the running system without failing', () => {
    expect(Array.isArray(processesOwn_list(OUTGOING))).toBe(true);
  });

  it('stops walking parent pids when an ancestor is absent from both entries and /proc', () => {
    process_put(70, 999, 'node', ['node', 'calypso']);
    process_put(71, 998, 'node', ['node', 'orphan-parent'], [], {});
    // Make pid 999 belong to another user or unreadable after entry read: here 70's parent is 71, whose parent 998 does not exist in /proc.
    process_put(72, 71, 'node', ['node', 'calypso']);
    const running = processesOwn_list(OUTGOING, procRoot, 72, UID);
    expect(running.map((one) => one.pid)).not.toContain(71);
  });

  it('formats path bytes across 1-, 2-, 3-, and 4-byte UTF-8, backslashes, and non-UTF-8 bytes', () => {
    const sample = Buffer.concat([
      Buffer.from('a\\é€😀', 'utf8'),
      Buffer.from([0x80, 0xc3, 0xe2, 0x82, 0xf0, 0x9f, 0x98]),
    ]);
    expect(pathBytes_show(sample)).toBe('a\\\\é€😀\\x80\\xc3\\xe2\\x82\\xf0\\x9f\\x98');
  });
});
