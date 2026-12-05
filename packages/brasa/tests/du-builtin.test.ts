import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import { cuminMock_install } from './support/cuminMock.js';
import { words_run } from './support/words.js';

jest.unstable_mockModule('@fnndsc/salsa', () => ({
  context_getSingle: jest.fn(async () => ({ user: 'chris', folder: '/home/chris' })),
}));
cuminMock_install(() => ({
  envelope_ok: (rendered: string) => ({ status: 'ok', rendered }),
  envelope_error: (rendered: string, _errors?: unknown, renderedErr?: string) => (renderedErr !== undefined ? { status: 'error', rendered, renderedErr } : { status: 'error', rendered }),}));
jest.unstable_mockModule('@fnndsc/chili/models/listing.js', () => ({}));

const mockGetCWD = jest.fn(async () => '/home/chris');
const mockSetCWD = jest.fn();
jest.unstable_mockModule('../src/session/index.js', () => ({ session: { getCWD: mockGetCWD, setCWD: mockSetCWD } }));

const mockDataGet = jest.fn();
jest.unstable_mockModule('../src/lib/vfs/vfs.js', () => ({ vfs: { data_get: mockDataGet } }));
jest.unstable_mockModule('../src/lib/spinner.js', () => ({ spinner: { start: jest.fn(), stop: jest.fn() } }));

const mockScanDo = jest.fn();
jest.unstable_mockModule('@fnndsc/chili/path/pathCommand.js', () => ({ scan_do: mockScanDo }));
jest.unstable_mockModule('@fnndsc/chili/commands/fs/upload.js', () => ({ bytes_format: jest.fn((n: number) => `${n}B`) }));

const ok = <T>(value: T) => ({ ok: true as const, value });

const { duCommand } = await import('../src/builtins/fs/du.js');
const du_words = words_run(duCommand);
const { commandCancellation_request, commandCancellation_run } = await import('../src/core/cancellation.js');

let logSpy: jest.SpiedFunction<typeof console.log>;
let errSpy: jest.SpiedFunction<typeof console.error>;
beforeEach(() => {
  jest.clearAllMocks();
  mockGetCWD.mockResolvedValue('/home/chris');
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
  errSpy = jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('du', () => {
  it('refuses an option it does not have, by name', async () => {
    const refused = await du_words(['--bogus', '/data']);
    expect(refused.renderedErr).toContain("du: unrecognized option '--bogus'");
    process.exitCode = undefined;
  });

  it('reports the size of a single file target', async () => {
    mockDataGet.mockResolvedValue(ok([{ type: 'file', size: 2048 }]));
    const envelope = await du_words(['report.txt']);
    expect(envelope.rendered).toContain('/home/chris/report.txt');
    expect(mockScanDo).not.toHaveBeenCalled();
  });

  it('scans and renders a directory target', async () => {
    mockDataGet.mockResolvedValue(ok([{ type: 'dir' }]));
    mockScanDo.mockResolvedValue({
      totalSize: 3000,
      fileInfo: [{ chrisPath: '/home/chris/data/a', size: 3000 }],
    });
    const envelope = await du_words(['data']);
    expect(mockScanDo).toHaveBeenCalled();
    // Scanned where it stands: the shared directory never moves (#1273).
    expect(mockScanDo).toHaveBeenCalledWith(expect.objectContaining({ folder: '/home/chris/data' }));
    expect(mockSetCWD).not.toHaveBeenCalled();
    expect(envelope.rendered.length).toBeGreaterThan(0);
  });

  it('keeps a path operand after a long boolean option', async () => {
    mockDataGet.mockResolvedValue(ok([{ type: 'dir' }]));
    mockScanDo.mockResolvedValue({
      totalSize: 3000,
      fileInfo: [{ chrisPath: '/home/chris/test-upload/a', size: 3000 }],
    });

    await du_words(['--human-readable', 'test-upload']);

    expect(mockDataGet).toHaveBeenCalledWith('/home/chris/test-upload', { directory: true });
    expect(mockScanDo).toHaveBeenCalledWith(expect.objectContaining({ folder: '/home/chris/test-upload' }));
  });

  it('stops a recursive scan when its foreground command is cancelled', async () => {
    mockDataGet.mockResolvedValue(ok([{ type: 'dir' }]));
    let started: (() => void) | undefined;
    const scanning: Promise<void> = new Promise<void>((resolve: () => void): void => { started = resolve; });
    mockScanDo.mockImplementation(async (options: { signal?: AbortSignal }) => {
      started?.();
      await new Promise<void>((resolve: () => void): void => {
        options.signal?.addEventListener('abort', (): void => resolve(), { once: true });
      });
      return null;
    });

    const running: Promise<Awaited<ReturnType<typeof du_words>>> =
      commandCancellation_run(() => du_words(['test-upload']));
    await scanning;
    expect(commandCancellation_request()).toBe(true);

    await expect(running).resolves.toEqual({
      status: 'error', rendered: '', renderedErr: 'du: cancelled\n',
    });
    expect(mockSetCWD).not.toHaveBeenCalled();
  });

  it('reports a target that cannot be accessed', async () => {
    mockDataGet.mockResolvedValue(ok([]));
    const envelope = await du_words(['ghost']);
    expect(envelope.renderedErr).toContain('cannot access');
  });

  it('prints a grand total with -c', async () => {
    mockDataGet.mockResolvedValue(ok([{ type: 'file', size: 1000 }]));
    const envelope = await du_words(['-c', 'a.txt']);
    expect(envelope.rendered).toContain('total');
  });

  it('skips a directory whose scan returns nothing', async () => {
    mockDataGet.mockResolvedValue(ok([{ type: 'dir' }]));
    mockScanDo.mockResolvedValue(null);
    await du_words(['data']);
    expect(mockSetCWD).not.toHaveBeenCalled();
  });

  it('defaults to the working directory when given no paths and stops before scanning if already cancelled', async () => {
    mockDataGet.mockResolvedValue(ok([{ type: 'file', size: 512 }]));
    const defaultEnv = await du_words([]);
    expect(defaultEnv.status).toBe('ok');
    expect(defaultEnv.rendered).toContain('/home/chris');

    mockGetCWD.mockImplementationOnce(async () => {
      commandCancellation_request();
      return '/home/chris';
    });
    const cancelledEnv = await commandCancellation_run(async () => du_words(['a.txt']));
    expect(cancelledEnv).toEqual({ status: 'error', rendered: '', renderedErr: 'du: cancelled\n' });
  });
});
