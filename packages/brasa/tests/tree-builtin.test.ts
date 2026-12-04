import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { cuminMock_install } from './support/cuminMock.js';
import { words_run } from './support/words.js';

// Real commandArgs_process / path_resolve run; stub the load-time boundary.
jest.unstable_mockModule('@fnndsc/salsa', () => ({
  context_getSingle: jest.fn(async () => ({ user: 'chris', folder: '/home/chris' })),
}));
cuminMock_install(() => ({
  envelope_ok: (rendered: string) => ({ status: 'ok', rendered }),
  envelope_error: (rendered: string, _errors?: unknown, renderedErr?: string) => (renderedErr !== undefined ? { status: 'error', rendered, renderedErr } : { status: 'error', rendered }), errorStack: { stack_pop: jest.fn(() => undefined) } }));
jest.unstable_mockModule('@fnndsc/chili/models/listing.js', () => ({}));

const mockGetCWD = jest.fn(async () => '/home/chris');
const mockSetCWD = jest.fn();
jest.unstable_mockModule('../src/session/index.js', () => ({
  session: { getCWD: mockGetCWD, setCWD: mockSetCWD },
}));
jest.unstable_mockModule('../src/lib/spinner.js', () => ({ spinner: { start: jest.fn(), stop: jest.fn() } }));

// chili scan machinery — the figlet-heavy path modules are stubbed.
const mockScanDo = jest.fn();
const mockArchy = jest.fn(() => 'TREE_OUTPUT');
jest.unstable_mockModule('@fnndsc/chili/path/pathCommand.js', () => ({
  scan_do: mockScanDo,
  archyTree_create: mockArchy,
}));
jest.unstable_mockModule('@fnndsc/chili/commands/fs/upload.js', () => ({ bytes_format: jest.fn(() => '2 KB') }));

// Whether a named path is there: the listing's -d entry.
const mockDataGet = jest.fn(async (): Promise<{ ok: boolean; value?: unknown[] }> => ({ ok: true, value: [{ name: 'x', type: 'dir' }] }));
jest.unstable_mockModule('../src/lib/vfs/vfs.js', () => ({ vfs: { data_get: mockDataGet } }));

const { treeCommand } = await import('../src/builtins/fs/tree.js');
const tree_words = words_run(treeCommand);

let logSpy: jest.SpiedFunction<typeof console.log>;
let errSpy: jest.SpiedFunction<typeof console.error>;
beforeEach(() => {
  jest.clearAllMocks();
  mockGetCWD.mockResolvedValue('/home/chris');
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
  errSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('tree', () => {
  it('renders an ASCII tree with a size summary', async () => {
    mockScanDo.mockResolvedValue({ fileInfo: [{ chrisPath: '/a' }], totalSize: 2048 });
    const envelope = await tree_words([]);
    expect(mockArchy).toHaveBeenCalled();
    expect(envelope.rendered).toContain('TREE_OUTPUT');
    expect(envelope.rendered).toContain('2 KB');
    expect(envelope.rendered).toContain('1 items');
  });

  it('emits one chrisPath per entry in --path mode', async () => {
    mockScanDo.mockResolvedValue({ fileInfo: [{ chrisPath: '/a' }, { chrisPath: '/b' }], totalSize: 0 });
    const envelope = await tree_words(['--path']);
    expect(mockArchy).not.toHaveBeenCalled();
    expect(envelope.rendered).toContain('/a');
    expect(envelope.rendered).toContain('/b');
  });

  it('scans only directories when --dirs is selected', async () => {
    mockScanDo.mockResolvedValue({ fileInfo: [{ chrisPath: '/a/dir' }], totalSize: 0 });

    const envelope = await tree_words(['--dirs']);

    expect(mockScanDo).toHaveBeenCalledWith(expect.objectContaining({ dirsOnly: true, tree: false }));
    expect(mockArchy).toHaveBeenCalled();
    expect(envelope.rendered).toContain('TREE_OUTPUT');
  });

  it('emits only full directory paths when --dirpath is selected', async () => {
    mockScanDo.mockResolvedValue({ fileInfo: [{ chrisPath: '/data/a' }, { chrisPath: '/data/a/b' }], totalSize: 0 });

    const envelope = await tree_words(['--dirpath', '/data']);

    expect(mockScanDo).toHaveBeenCalledWith(expect.objectContaining({ dirsOnly: true, tree: false }));
    expect(mockArchy).not.toHaveBeenCalled();
    expect(envelope.rendered).toContain('/data/a');
    expect(envelope.rendered).toContain('/data/a/b');
    expect(mockScanDo).toHaveBeenCalledWith(expect.objectContaining({ folder: '/data' }));
  });

  it('refuses an option it does not have, by name, and scans nothing', async () => {
    const short = await tree_words(['-L', '1', '/data']);
    expect(short.renderedErr).toContain("tree: invalid option -- 'L'");
    const long = await tree_words(['--bogus', '/data']);
    expect(long.renderedErr).toContain("tree: unrecognized option '--bogus'");
    expect(mockScanDo).not.toHaveBeenCalled();
    process.exitCode = undefined;
  });

  it('says a path that is not there is not there, rather than drawing an empty tree', async () => {
    mockDataGet.mockResolvedValueOnce({ ok: false });
    const missing = await tree_words(['~/nowhere']);
    expect(missing.renderedErr).toContain('tree: ~/nowhere: No such file or directory');
    expect(mockScanDo).not.toHaveBeenCalled();
    process.exitCode = undefined;
  });

  it('draws an empty folder as itself', async () => {
    mockScanDo.mockResolvedValue({ fileInfo: [], totalSize: 0 });
    const empty = await tree_words(['/data/empty']);
    expect(empty.rendered).toContain('/data/empty\n');
    expect(mockArchy).not.toHaveBeenCalled();
  });

  it('scans an explicit path where it stands, never moving the shared directory (#1273)', async () => {
    mockScanDo.mockResolvedValue({ fileInfo: [], totalSize: 0 });
    await tree_words(['/data/scans']);
    expect(mockScanDo).toHaveBeenCalledWith(expect.objectContaining({ folder: '/data/scans' }));
    expect(mockSetCWD).not.toHaveBeenCalled();
  });

  it('reports a scan failure from the error stack', async () => {
    mockScanDo.mockResolvedValue(null);
    const { errorStack } = await import('@fnndsc/cumin');
    (errorStack.stack_pop as jest.Mock).mockReturnValue({ message: 'scan blew up' });
    const envelope = await tree_words([]);
    expect(envelope.renderedErr).toContain('scan blew up');
  });

  it('reports a generic failure when the stack is empty', async () => {
    mockScanDo.mockResolvedValue(null);
    const { errorStack } = await import('@fnndsc/cumin');
    (errorStack.stack_pop as jest.Mock).mockReturnValue(undefined);
    const envelope = await tree_words([]);
    expect(envelope.renderedErr).toContain('Failed to scan');
  });
});
