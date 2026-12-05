/**
 * @file `upload` builtin model receipt: includes both `targetPath` (the
 * resolved logical destination) and `actualTargetPath` (the resolved physical
 * store destination where the files landed).
 */
import { jest, describe, it, expect, beforeEach } from '@jest/globals';
import type { CommandEnvelope } from '@fnndsc/menu';
import { cuminMock_install } from './support/cuminMock.js';
import { words_run } from './support/words.js';

jest.unstable_mockModule('../src/session/index.js', () => ({
  session: { getCWD: async (): Promise<string> => '/home/chris' },
}));
const mockInvalidate = jest.fn();
const mockInvalidateTree = jest.fn();
cuminMock_install(() => ({
  feedTags_readByFeed: async () => ({ ok: true, value: new Map() }),
  listCache_get: () => ({ cache_invalidate: mockInvalidate, cache_invalidateTree: mockInvalidateTree }),
}));
jest.unstable_mockModule('@fnndsc/chili/models/listing.js', () => ({}));
jest.unstable_mockModule('@fnndsc/salsa', () => ({
  logicalPath_resolve: async (p: string) => ({ ok: true, value: p === '/home/chris/shared' ? '/home/owner/real' : p }),
  vfsDispatcher: { path_isVirtual: (): boolean => false },
}));

const mockUpload = jest.fn(async (_local: string, remote: string) => ({
  startTime: 0,
  endTime: 1,
  totalFiles: 1,
  transferredCount: 1,
  failedCount: 0,
  transferSize: 64,
  duration: 1,
  speed: 64,
  actualTargetPath: `${remote}/study`,
  failedPaths: [],
  cancelledCount: 0,
}));
jest.unstable_mockModule('@fnndsc/chili/commands/fs/upload.js', () => ({
  files_uploadWithProgress: mockUpload,
  bytes_format: (bytes: number): string => `${bytes} B`,
}));

const { uploadCommand } = await import('../src/builtins/fs/upload.js');
const upload_words = words_run(uploadCommand);
const { surface_set, HeadlessSurface } = await import('../src/core/surface.js');
await (await import('./support/chrisPieces.js')).chrisPieces_install({ vfs: true });

beforeEach((): void => {
  jest.clearAllMocks();
  process.exitCode = 0;
  const surface = new HeadlessSurface() as unknown as { capabilities: Record<string, boolean> };
  surface.capabilities = { ...surface.capabilities, engineFilesystem: true };
  surface_set(surface as never);
});

describe('upload builtin receipt', () => {
  it('includes both targetPath and actualTargetPath in the returned envelope model', async () => {
    const envelope: CommandEnvelope = await upload_words(['./study', 'shared']);
    expect(envelope.status).toBe('ok');
    expect(envelope.model).toEqual({
      kind: 'fs.upload',
      data: {
        targetPath: '/home/chris/shared',
        actualTargetPath: '/home/owner/real/study',
        transferredCount: 1,
        failedCount: 0,
        cancelledCount: 0,
      },
    });
  });
});
