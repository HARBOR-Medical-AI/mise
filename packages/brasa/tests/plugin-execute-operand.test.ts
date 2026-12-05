/**
 * @jest-environment node
 */
/**
 * @file The plugin run builtin with an input operand (#1303): a directory
 * is the place the run stands, files are staged and the feed named by their
 * subjects, an fs plugin takes the operand as its dir, a refusal runs nothing.
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import { ansi_strip } from '@fnndsc/menu';
import { cuminMock_install } from './support/cuminMock.js';

const mockExecuteInPlace = jest.fn();
const mockPluginsList = jest.fn();
const mockDescriptorRead = jest.fn();
jest.unstable_mockModule('@fnndsc/salsa', () => ({ plugin_executeInPlace: mockExecuteInPlace, plugins_list: mockPluginsList, syncSeams_cube: { cubeDescriptor_read: mockDescriptorRead } }));
/** The instance the process cache holds, by id, and what a run added to it. */
const instances: Record<number, { feedID: number }> = {};
const added: unknown[] = [];
/** The error stack, as a run that failed leaves it. */
const stack: Array<{ message: string }> = [];
cuminMock_install(() => ({
  path_isInFeed: (path: string): boolean => path.includes('/feeds/feed_'),
  path_extractPluginInstanceID: (path: string): number | null => { const found = path.match(/\/pl-[^/]+_(\d+)(\/|$)/); return found ? Number(found[1]) : null; },
  procCache_get: () => ({ instance_get: (id: number) => instances[id] ?? null, instance_add: (row: unknown) => { added.push(row); }, feed_add: () => undefined }),
  envelope_ok: (rendered: string, model?: unknown) => ({ status: 'ok', rendered, ...(model !== undefined ? { model } : {}) }),
  envelope_error: (rendered: string) => ({ status: 'error', rendered }),
  errorStack: { stack_pop: () => stack.shift(), stack_push: () => undefined, checkpoint_mark: () => 0, checkpoint_drain: () => undefined },
  // The plugin as CUBE declares it: the line is parsed against the declaration made of its parameters.
  plugin_find: async (_client: unknown, name: string, version: string) => ({ data: { name, version, type: 'ds' }, handle: {} }),
  pluginParameters_drain: async () => [
    { name: 'threads', type: 'int', optional: true, default: 1, flag: '--threads' },
    { name: 'dirFilter', type: 'str', optional: true, default: '', flag: '--dirFilter' },
    { name: 'dir', type: 'path', optional: true, flag: '--dir' },
  ],
}));
jest.unstable_mockModule('../src/session/index.js', () => ({ session: { getCWD: async () => '/home/u/uploads', connection: { client_get: async () => ({}) } } }));
const mockNewFeed = jest.fn();
const mockFollow = jest.fn();
jest.unstable_mockModule('../src/builtins/feedCreation.js', () => ({ newFeed_cacheAdd: mockNewFeed, run_follow: mockFollow }));
const mockRunsAwait = jest.fn(async () => ({ outcome: 'settled', failed: 0 }));
jest.unstable_mockModule('../src/builtins/res/runWait.js', () => ({
  runs_awaitSettled: mockRunsAwait, settlement_render: () => 'settled', settlementStatus_derive: () => 'finishedSuccessfully',
}));
const mockExecutableHandle = jest.fn(async (_name: string, flags: string[]) => (flags.includes('--raw') ? null : { status: 'ok' as const, rendered: `inspected:${flags.join(',')}` }));
jest.unstable_mockModule('../src/builtins/executable.js', () => ({ pluginExecutable_handle: mockExecutableHandle }));
const lines: string[] = [];
const errors: string[] = [];
jest.unstable_mockModule('../src/core/sink.js', () => ({ sink_dataLine: (line: string) => { lines.push(line); }, sink_errLine: (line: string) => { errors.push(line); } }));
const mockExitCodeSet = jest.fn();
jest.unstable_mockModule('../src/core/handlerRun.js', () => ({ exitCode_set: mockExitCodeSet }));
jest.unstable_mockModule('../src/core/paths.js', () => ({ path_resolve: async (input: string) => input === '~' ? '/home/u' : input }));
/** A CFS by path: what stands where, and what the run made on it. */
const world: Record<string, 'dir' | 'file'> = {};
const made: string[] = [];
const copied: Array<[string, string]> = [];
let mkdirFail: boolean = false;
let mkdirThrow: Error | null = null;
let listThrow: Error | null = null;
let listCallHook: (() => void) | null = null;
let vfsDataOk: boolean = true;
jest.unstable_mockModule('../src/lib/vfs/vfs.js', () => ({
  vfs: { data_get: async () => (vfsDataOk ? { ok: true, value: [{ name: 'pl-dircopy-v2.1.2', type: 'plugin' }] } : { ok: false }) },
}));
jest.unstable_mockModule('../src/core/filesystem.js', () => ({
  vfsDispatcher_get: () => ({
    list: async (parent: string) => {
      listCallHook?.();
      if (listThrow !== null) throw listThrow;
      return { ok: true, value: Object.entries(world).filter(([path]) => path.slice(0, path.lastIndexOf('/')) === parent).map(([path, type]) => ({ name: path.slice(path.lastIndexOf('/') + 1), type })) };
    },
    mkdir: async (path: string) => {
      if (mkdirThrow !== null) throw mkdirThrow;
      if (mkdirFail) return { ok: false };
      made.push(path); world[path] = 'dir'; return { ok: true, value: true };
    },
    cp: async (source: string, destination: string) => { copied.push([source, destination]); world[destination] = 'file'; return { ok: true, value: true }; },
    path_isVirtual: () => false,
  }),
}));

const { builtin_executePlugin, pluginParsed_run } = await import('../src/builtins/pluginExecute.js');
// The ChRIS kinds a line's run fields name (compute, cpu, memory), as the session installs them.
(await import('../src/core/backend.js')).backend_install({ id: 'chris', session: {} as never, argumentKinds: (await import('../src/chris/kinds.js')).chrisArgumentKinds });

beforeEach(() => {
  jest.clearAllMocks();
  lines.length = 0;
  errors.length = 0;
  made.length = 0;
  copied.length = 0;
  for (const key of Object.keys(world)) delete world[key];
  for (const key of Object.keys(instances)) delete instances[Number(key)];
  added.length = 0;
  stack.length = 0;
  mkdirFail = false;
  listThrow = null;
  vfsDataOk = true;
  Object.assign(world, { '/home/u/uploads/subjects': 'dir', '/home/u/uploads/t1.nii': 'file', '/home/u/uploads/t2.nii': 'file' });
  mockPluginsList.mockResolvedValue({ tableData: [{ id: 1, name: 'pl-freesurfer', version: '1.0.4', type: 'ds' }] });
  mockDescriptorRead.mockResolvedValue({ name: 'pl-freesurfer', parameters: [{ name: 'threads', default: 1 }, { name: 'dirFilter', default: '' }] });
  mockExecuteInPlace.mockResolvedValue({ pluginInstanceID: 77, pluginName: 'pl-freesurfer', outputPath: '/home/u/feeds/feed_9/pl-dircopy_40/pl-freesurfer_77/data/', feedID: 9, dircopyInstanceID: 40, parentID: 40 });
});

describe('builtin_executePlugin with an operand', () => {
  it('runs on the directory operand instead of cwd, the plugin keeping its own flags', async () => {
    await builtin_executePlugin('pl-freesurfer-v1.0.4', ['/home/u/uploads/subjects', '--threads', '2']);
    expect(mockExecuteInPlace).toHaveBeenCalledWith('name_exact:pl-freesurfer,version:1.0.4', { threads: 2 }, { feed_title: 'subjects' }, '/home/u/uploads/subjects', ['pl-dircopy-v2.1.2']);
  });

  it('stages file operands, names the feed by the subjects, and says what CUBE made', async () => {
    await builtin_executePlugin('pl-freesurfer-v1.0.4', ['/home/u/uploads/t1.nii', 'as', 'sub-01']);
    const stage: string = made[0] as string;
    expect(stage).toMatch(/^\/home\/u\/\.mise\/stage\/\d{8}-\d{6}-[0-9a-f]{4}$/);
    expect(made).toEqual([stage, `${stage}/sub-01`]);
    expect(copied).toEqual([['/home/u/uploads/t1.nii', `${stage}/sub-01/t1.nii`]]);
    expect(mockExecuteInPlace).toHaveBeenCalledWith('name_exact:pl-freesurfer,version:1.0.4', {}, { feed_title: 'sub-01' }, stage, ['pl-dircopy-v2.1.2']);
    const said: string[] = lines.map(ansi_strip);
    expect(said).toContain('subject sub-01 from /home/u/uploads/t1.nii');
    expect(said).toContain(`made /home/u/feeds/feed_9/pl-dircopy_40/data/${stage.slice(1).replace(/\//g, '_')}/sub-01/t1.nii`);
  });

  it('hands an fs plugin its operands as dir, untranslated, and refuses as there', async () => {
    mockPluginsList.mockResolvedValue({ tableData: [{ id: 2, name: 'pl-dircopy', version: '2.1.2', type: 'fs' }] });
    await builtin_executePlugin('pl-dircopy-v2.1.2', ['/home/u/uploads/t1.nii']);
    expect(made).toEqual([]);
    expect(mockExecuteInPlace).toHaveBeenCalledWith('name_exact:pl-dircopy,version:2.1.2', { dir: '/home/u/uploads/t1.nii' }, { feed_title: 'uploads' }, '/home/u/uploads', ['pl-dircopy-v2.1.2']);
    const refused = await builtin_executePlugin('pl-dircopy-v2.1.2', ['/home/u/uploads/t1.nii', 'as', 'x']);
    expect(refused.status).toBe('error');
    expect(errors.map(ansi_strip).join('\n')).toContain('an fs plugin takes paths as its dir, not subjects');
  });

  it('runs once per directory when the line names several, and nothing when one of them is refused (#1449)', async () => {
    world['/home/u/uploads/sub-02'] = 'dir';
    const ran = await builtin_executePlugin('pl-freesurfer-v1.0.4', ['/home/u/uploads/subjects', '/home/u/uploads/sub-02', '--threads', '2']);
    expect(ran.status).toBe('ok');
    expect(mockExecuteInPlace).toHaveBeenCalledTimes(2);
    expect(mockExecuteInPlace).toHaveBeenNthCalledWith(1, 'name_exact:pl-freesurfer,version:1.0.4', { threads: 2 }, { feed_title: 'subjects' }, '/home/u/uploads/subjects', ['pl-dircopy-v2.1.2']);
    expect(mockExecuteInPlace).toHaveBeenNthCalledWith(2, 'name_exact:pl-freesurfer,version:1.0.4', { threads: 2 }, { feed_title: 'sub-02' }, '/home/u/uploads/sub-02', ['pl-dircopy-v2.1.2']);
    expect(lines.map(ansi_strip)).toEqual(expect.arrayContaining(['pl-freesurfer-v1.0.4 /home/u/uploads/subjects:', 'pl-freesurfer-v1.0.4 /home/u/uploads/sub-02:']));
    mockExecuteInPlace.mockClear();
    const refused = await builtin_executePlugin('pl-freesurfer-v1.0.4', ['/home/u/uploads/subjects', '/home/u/uploads/none']);
    expect(refused.status).toBe('error');
    expect(mockExecuteInPlace).not.toHaveBeenCalled();
  });

  it('refuses files of two nodes and stages nothing; an fs plugin takes them as its dir (#1440)', async () => {
    Object.assign(world, { '/home/u/feeds/feed_3/pl-dircopy_12/data/a.nii': 'file', '/home/u/feeds/feed_3/pl-x_13/data/b.nii': 'file' });
    const two: string[] = ['/home/u/feeds/feed_3/pl-dircopy_12/data/a.nii', '/home/u/feeds/feed_3/pl-x_13/data/b.nii'];
    const refused = await builtin_executePlugin('pl-freesurfer-v1.0.4', two);
    expect(refused.status).toBe('error');
    expect(errors.map(ansi_strip).join('\n')).toContain('pl-freesurfer-v1.0.4: the operands are in two nodes, pl-dircopy_12 and pl-x_13; a run attaches at one');
    expect(made).toEqual([]);
    expect(mockExecuteInPlace).not.toHaveBeenCalled();
    mockPluginsList.mockResolvedValue({ tableData: [{ id: 2, name: 'pl-dircopy', version: '2.1.2', type: 'fs' }] });
    await builtin_executePlugin('pl-dircopy-v2.1.2', two);
    expect(mockExecuteInPlace).toHaveBeenCalledTimes(1);
  });

  it('hands an fs plugin several directories as its one dir, in one run', async () => {
    world['/home/u/uploads/sub-02'] = 'dir';
    mockPluginsList.mockResolvedValue({ tableData: [{ id: 2, name: 'pl-dircopy', version: '2.1.2', type: 'fs' }] });
    await builtin_executePlugin('pl-dircopy-v2.1.2', ['/home/u/uploads/subjects', '/home/u/uploads/sub-02']);
    expect(mockExecuteInPlace).toHaveBeenCalledTimes(1);
    expect(mockExecuteInPlace).toHaveBeenCalledWith('name_exact:pl-dircopy,version:2.1.2', { dir: '/home/u/uploads/subjects,/home/u/uploads/sub-02' }, { feed_title: 'uploads' }, '/home/u/uploads', ['pl-dircopy-v2.1.2']);
  });

  it('echoes the resolved call before dispatch: the node or the new feed, the parameters, defaults marked (#1443)', async () => {
    await builtin_executePlugin('pl-freesurfer-v1.0.4', ['/home/u/uploads/subjects', '--threads', '2']);
    expect(lines.map(ansi_strip)).toEqual(expect.arrayContaining([
      '  on   a new feed, rooted by pl-dircopy of /home/u/uploads/subjects, titled "subjects"',
      "  with --threads 2  --dirFilter '' (default)",
    ]));
    lines.length = 0;
    world['/home/u/feeds/feed_3/pl-dircopy_12/data'] = 'dir';
    await builtin_executePlugin('pl-freesurfer-v1.0.4', ['/home/u/feeds/feed_3/pl-dircopy_12/data']);
    expect(lines.map(ansi_strip)).toEqual(expect.arrayContaining(['  on   feed_3 / pl-dircopy_12', "  with --threads 1 (default)  --dirFilter '' (default)"]));
    // CUBE not saying the plugin's parameters costs the defaults, never the run.
    lines.length = 0;
    mockDescriptorRead.mockRejectedValue(new Error('down'));
    await builtin_executePlugin('pl-freesurfer-v1.0.4', ['/home/u/uploads/subjects', '--threads', '2']);
    expect(lines.map(ansi_strip)).toContain('  with --threads 2  (defaults not read)');
    expect(mockExecuteInPlace).toHaveBeenCalledTimes(3);
  });

  it('resolves and prints under whatif, writing nothing and running nothing: a directory, files, a node, several runs, a refusal (#1442)', async () => {
    world['/home/u/feeds/feed_3/pl-dircopy_12/data'] = 'dir';
    world['/home/u/uploads/sub-02'] = 'dir';
    const dry = (words: string[]) => builtin_executePlugin('pl-freesurfer-v1.0.4', words, undefined, true);
    expect((await dry(['/home/u/uploads/subjects'])).status).toBe('ok');
    expect((await dry(['/home/u/feeds/feed_3/pl-dircopy_12/data'])).status).toBe('ok');
    expect((await dry(['/home/u/uploads/t1.nii', 'as', 'sub-01'])).status).toBe('ok');
    expect((await dry(['/home/u/uploads/subjects', '/home/u/uploads/sub-02'])).status).toBe('ok');
    const said: string[] = lines.map(ansi_strip);
    expect(said).toEqual(expect.arrayContaining([
      '  on   a new feed, rooted by pl-dircopy of /home/u/uploads/subjects, titled "subjects"',
      '  on   feed_3 / pl-dircopy_12',
      'subject sub-01 from /home/u/uploads/t1.nii',
      'pl-freesurfer-v1.0.4 /home/u/uploads/sub-02:',
      'whatif: pl-freesurfer-v1.0.4 was not run; nothing was created',
    ]));
    expect(said.some((line) => line.startsWith('would stage under /home/u/.mise/stage/'))).toBe(true);
    const refused = await dry(['/home/u/uploads/none']);
    expect(refused.status).toBe('error');
    expect(errors.map(ansi_strip).join('\n')).toContain('/home/u/uploads/none: no such file or directory');
    expect(made).toEqual([]);
    expect(copied).toEqual([]);
    expect(mockExecuteInPlace).not.toHaveBeenCalled();
  });

  it('runs nothing when the operand is refused, or the plugin kind cannot be read', async () => {
    const refused = await builtin_executePlugin('pl-freesurfer-v1.0.4', ['/home/u/uploads/none.nii']);
    expect(refused.status).toBe('error');
    expect(errors.map(ansi_strip).join('\n')).toContain('pl-freesurfer-v1.0.4: /home/u/uploads/none.nii: no such file or directory');
    expect(mockExecuteInPlace).not.toHaveBeenCalled();
    mockPluginsList.mockResolvedValue(null);
    const unknown = await builtin_executePlugin('pl-freesurfer-v1.0.4', ['/home/u/uploads/subjects']);
    expect(unknown.status).toBe('error');
    expect(mockExecuteInPlace).not.toHaveBeenCalled();
  });

  it('posts the run\'s own fields beside the parameters, by the names CUBE takes: pl-x --dir a --title "t", --compute name', async () => {
    await builtin_executePlugin('pl-dircopy-v2.1.2', ['--dir', '/home/u/uploads', '--title', 't']);
    expect(errors).toEqual([]);
    expect(mockExecuteInPlace).toHaveBeenCalledWith('name_exact:pl-dircopy,version:2.1.2', { title: 't', dir: '/home/u/uploads' }, { feed_title: 'uploads' }, '/home/u/uploads', ['pl-dircopy-v2.1.2']);
    await builtin_executePlugin('pl-dircopy-v2.1.2', ['--dir', '/home/u/uploads', '--compute', 'moc', '--cpu_limit', '2000m', '--memory_limit', '8Gi', '--number_of_workers', '2', '--gpu_limit', '1']);
    expect(mockExecuteInPlace).toHaveBeenLastCalledWith(
      'name_exact:pl-dircopy,version:2.1.2',
      { compute_resource_name: 'moc', cpu_limit: '2000m', memory_limit: '8Gi', number_of_workers: 2, gpu_limit: 1, dir: '/home/u/uploads' },
      { feed_title: 'uploads' }, '/home/u/uploads', ['pl-dircopy-v2.1.2'],
    );
  });

  it('shows the run\'s fields under whatif and posts nothing; a bad limit is refused before anything runs', async () => {
    await builtin_executePlugin('pl-dircopy-v2.1.2', ['--dir', '/home/u/uploads', '--title', 't', '--compute', 'moc'], undefined, true);
    expect(lines.map(ansi_strip)).toEqual(expect.arrayContaining([expect.stringMatching(/^ {2}with --title t {2}--compute_resource_name moc {2}--dir \/home\/u\/uploads/)]));
    const refused = await builtin_executePlugin('pl-dircopy-v2.1.2', ['--dir', '/home/u/uploads', '--cpu_limit', 'x']);
    expect(refused.status).toBe('error');
    expect(errors.map(ansi_strip).join('\n')).toContain("pl-dircopy-v2.1.2: invalid argument 'x' for '--cpu_limit' (millicores: 2000m, or 2000)");
    expect(mockExecuteInPlace).not.toHaveBeenCalled();
  });

  it('leaves a line with no operand as it was: cwd, the title from cwd', async () => {
    await builtin_executePlugin('pl-freesurfer-v1.0.4', ['--threads', '2']);
    expect(mockPluginsList).not.toHaveBeenCalled();
    expect(mockExecuteInPlace).toHaveBeenCalledWith('name_exact:pl-freesurfer,version:1.0.4', { threads: 2 }, { feed_title: 'uploads' }, '/home/u/uploads', ['pl-dircopy-v2.1.2']);
  });

  it('notes a new feed in the cache, follows it, and answers the run as a model', async () => {
    const answered = await builtin_executePlugin('pl-freesurfer-v1.0.4', ['--threads', '2']);
    expect(mockNewFeed).toHaveBeenCalledWith({ feedID: 9, title: 'uploads', ownerUsername: 'u', rootInstanceID: 40, child: { id: 77, pluginName: 'pl-freesurfer' } });
    expect(mockFollow).toHaveBeenCalledWith(9);
    expect(lines.map(ansi_strip)).toEqual(expect.arrayContaining(['Feed created: 9', 'Job scheduled: pl-freesurfer-v1.0.4 (ID: 77)', 'Output will be in: /home/u/feeds/feed_9/pl-dircopy_40/pl-freesurfer_77/data/', 'settled']));
    expect(answered.model).toEqual({ kind: 'run.scheduled', data: { pluginName: 'pl-freesurfer-v1.0.4', instanceId: 77, feedId: 9, newFeed: true, outputPath: '/home/u/feeds/feed_9/pl-dircopy_40/pl-freesurfer_77/data/', status: 'finishedSuccessfully' } });
  });

  it('adds a run that continues a feed to the cache under that feed, follows it, and answers it detached', async () => {
    instances[12] = { feedID: 3 };
    mockExecuteInPlace.mockResolvedValue({ pluginInstanceID: 88, pluginName: 'pl-freesurfer', outputPath: '/home/u/feeds/feed_3/pl-dircopy_12/pl-freesurfer_88/data/', parentID: 12 });
    const answered = await builtin_executePlugin('pl-freesurfer-v1.0.4', ['--detach'], '/home/u/feeds/feed_3/pl-dircopy_12/data');
    expect(mockNewFeed).not.toHaveBeenCalled();
    expect(added).toEqual([{ id: 88, feedID: 3, parentID: 12, pluginName: 'pl-freesurfer', params: null, status: 'scheduled' }]);
    expect(mockFollow).toHaveBeenCalledWith(3);
    expect(lines.map(ansi_strip)).not.toContain('settled');
    expect(answered.model).toEqual({ kind: 'run.scheduled', data: { pluginName: 'pl-freesurfer-v1.0.4', instanceId: 88, feedId: 3, newFeed: false, outputPath: '/home/u/feeds/feed_3/pl-dircopy_12/pl-freesurfer_88/data/', status: 'detached' } });
  });

  it('says every reason on the stack, in order, when the run could not be made', async () => {
    mockExecuteInPlace.mockImplementation(async () => {
      stack.push({ message: 'first' }, { message: 'second' });
      return null;
    });
    const refused = await builtin_executePlugin('pl-freesurfer-v1.0.4', ['--threads', '2']);
    expect(refused.status).toBe('error');
    expect(errors.map(ansi_strip)).toEqual(['Plugin execution failed:', '  - first', '  - second']);
    expect(mockNewFeed).not.toHaveBeenCalled();
  });

  it('refuses a context word that is not an assignment, before anything runs', async () => {
    const refused = await builtin_executePlugin('pl-freesurfer-v1.0.4', ['--threads', '2', '--', 'oops']);
    expect(refused.status).toBe('error');
    expect(errors.map(ansi_strip).join('\n')).toContain('Error parsing context parameters: Unexpected value without an option: oops');
    expect(mockExecuteInPlace).not.toHaveBeenCalled();
  });

  it('handles inspect flags, settled multi-run failures, stage failures, place+operand refusals, /bin failures, and thrown errors', async () => {
    const lineBase = { operands: [] as string[], parameters: {}, run: {}, context: [] as string[], detach: false, inspect: null as 'parameters' | 'readme' | 'readmeRaw' | null };
    expect((await pluginParsed_run('pl-freesurfer-v1.0.4', { ...lineBase, inspect: 'parameters' })).rendered).toBe('inspected:--parameters');
    expect((await pluginParsed_run('pl-freesurfer-v1.0.4', { ...lineBase, inspect: 'readme' })).rendered).toBe('inspected:--readme');
    expect((await pluginParsed_run('pl-freesurfer-v1.0.4', { ...lineBase, inspect: 'readmeRaw' })).rendered).toBe('');

    // Multi-run where one run fails and settlement reports failed > 0
    world['/home/u/uploads/sub-02'] = 'dir';
    mockExecuteInPlace.mockResolvedValueOnce(null);
    mockRunsAwait.mockResolvedValueOnce({ outcome: 'settled', failed: 1 });
    const multiFailed = await pluginParsed_run('pl-freesurfer-v1.0.4', { ...lineBase, operands: ['/home/u/uploads/subjects', '/home/u/uploads/sub-02'] });
    expect(multiFailed.status).toBe('error');
    expect(mockExitCodeSet).toHaveBeenCalledWith(1);

    // Non-OperandRefusal thrown in operands_read (in pluginParsed_run, and on the 3rd list call inside runOperand_place)
    listThrow = new Error('unexpected fs failure');
    await expect(pluginParsed_run('pl-freesurfer-v1.0.4', { ...lineBase, operands: ['/home/u/uploads/subjects'] })).rejects.toThrow('unexpected fs failure');
    listThrow = null;

    let listCalls: number = 0;
    listCallHook = () => {
      listCalls += 1;
      if (listCalls === 3) delete world['/home/u/uploads/subjects'];
    };
    const refusedInRunOperand = await pluginParsed_run('pl-freesurfer-v1.0.4', { ...lineBase, operands: ['/home/u/uploads/subjects'] });
    expect(refusedInRunOperand.status).toBe('error');
    expect(errors.map(ansi_strip).join('\n')).toContain('pl-freesurfer-v1.0.4: /home/u/uploads/subjects: no such file or directory');
    world['/home/u/uploads/subjects'] = 'dir';

    listCalls = 0;
    listCallHook = () => {
      listCalls += 1;
      if (listCalls === 3) throw new Error('third list boom');
    };
    const rethrownInRunOperand = await pluginParsed_run('pl-freesurfer-v1.0.4', { ...lineBase, operands: ['/home/u/uploads/subjects'] });
    expect(rethrownInRunOperand.status).toBe('error');
    expect(errors.map(ansi_strip).join('\n')).toContain('Error executing plugin: third list boom');
    listCallHook = null;

    // Stage failure (OperandRefusal from stage_make when mkdir fails) and non-OperandRefusal rethrow from stage_make
    mkdirFail = true;
    const stageFailed = await builtin_executePlugin('pl-freesurfer-v1.0.4', ['/home/u/uploads/t1.nii', 'as', 'sub-01']);
    expect(stageFailed.status).toBe('error');
    expect(errors.map(ansi_strip).join('\n')).toContain('could not make');
    mkdirFail = false;
    mkdirThrow = new Error('mkdir exploded');
    const stageThrown = await builtin_executePlugin('pl-freesurfer-v1.0.4', ['/home/u/uploads/t1.nii', 'as', 'sub-01']);
    expect(stageThrown.status).toBe('error');
    expect(errors.map(ansi_strip).join('\n')).toContain('Error executing plugin: mkdir exploded');
    mkdirThrow = null;

    // Place + operand refusal, and "/" default title
    const placeAndOp = await builtin_executePlugin('pl-freesurfer-v1.0.4', ['/home/u/uploads/subjects'], '/home/u/uploads');
    expect(placeAndOp.status).toBe('error');
    expect(errors.map(ansi_strip).join('\n')).toContain('an operand is not taken here');
    await builtin_executePlugin('pl-freesurfer-v1.0.4', [], '/');
    expect(mockExecuteInPlace).toHaveBeenLastCalledWith('name_exact:pl-freesurfer,version:1.0.4', {}, { feed_title: 'Untitled' }, '/', ['pl-dircopy-v2.1.2']);

    // /bin listing failure
    vfsDataOk = false;
    const noBin = await builtin_executePlugin('pl-freesurfer-v1.0.4', []);
    expect(noBin.status).toBe('error');
    expect(errors.map(ansi_strip).join('\n')).toContain('Failed to access /bin directory');
    vfsDataOk = true;

    // Thrown Error and non-Error inside pluginRun_execute
    mockExecuteInPlace.mockRejectedValueOnce(new Error('cube exploded'));
    expect((await builtin_executePlugin('pl-freesurfer-v1.0.4', [])).status).toBe('error');
    mockExecuteInPlace.mockRejectedValueOnce('string boom');
    expect((await builtin_executePlugin('pl-freesurfer-v1.0.4', [])).status).toBe('error');
    expect(errors.map(ansi_strip).join('\n')).toContain('Error executing plugin: string boom');
  });
});
