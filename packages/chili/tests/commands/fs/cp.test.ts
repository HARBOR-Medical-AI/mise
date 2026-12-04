import { files_cp } from '../../../src/commands/fs/cp';
import * as salsa from '@fnndsc/salsa';
import * as cumin from '@fnndsc/cumin';
import * as cliUtils from '../../../src/utils/cli';

jest.mock('@fnndsc/salsa');
jest.mock('@fnndsc/cumin', () => {
  const actual = jest.requireActual('@fnndsc/cumin');
  return {
    ...actual,
    errorStack: {
      stack_push: jest.fn(),
    },
  };
});

describe('files_cp', () => {
  const fileCopy_stub = jest.fn();
  const treeCopy_stub = jest.fn();
  const files_listAll = salsa.files_listAll as jest.Mock;
  const path_resolveChrisFs = jest.spyOn(cliUtils, 'path_resolveChrisFs');

  beforeEach(() => {
    jest.clearAllMocks();
    path_resolveChrisFs.mockImplementation(async (p: string | undefined) => p ?? '/');

    const path_checkIsDir_test = async (targetPath: string): Promise<boolean> => {
      const parent = targetPath.split('/').slice(0, -1).join('/') || '/';
      const name = targetPath.split('/').pop() || '';
      try {
        const results = await files_listAll({ limit: 1000, offset: 0 }, 'dirs', parent);
        if (!results || !results.tableData) return false;
        return results.tableData.some((entry: any) => {
          const candidate = entry.path || entry.fname || '';
          return candidate === targetPath || candidate.split('/').pop() === name;
        });
      } catch {
        return false;
      }
    };

    (salsa.vfsDispatcher.cp as jest.Mock).mockImplementation(async (src: string, dest: string, options: any) => {
      const srcIsDir = await path_checkIsDir_test(src);
      if (srcIsDir && !options.recursive) {
        (cumin.errorStack.stack_push as jest.Mock)('error', `Source is a directory. Re-run with --recursive to copy: ${src}`);
        return { ok: false, errno: 'EISDIR' };
      }
      const destIsDir = await path_checkIsDir_test(dest);
      const destLooksDir = dest.endsWith('/');
      const finalDest = (destIsDir || destLooksDir)
        ? dest + '/' + src.split('/').pop()
        : dest;
      const copied: boolean = options.recursive
        ? await treeCopy_stub(src, finalDest)
        : await fileCopy_stub(src, finalDest);
      return copied ? { ok: true, value: true } : { ok: false, errno: 'EIO' };
    });
  });

  it('appends basename when destination is an existing directory', async () => {
    files_listAll.mockImplementation(async (_opts: any, asset: string, dir: string) => {
      if (asset === 'dirs' && dir === '/home/rudolphpienaar') {
        return { tableData: [{ path: '/home/rudolphpienaar/up2' }] };
      }
      return { tableData: [] };
    });
    fileCopy_stub.mockResolvedValue(true);

    const success = await files_cp('/home/rudolphpienaar/uploads/file.txt', '/home/rudolphpienaar/up2', {});

    expect(success).toBe(true);
    expect(fileCopy_stub).toHaveBeenCalledWith(
      '/home/rudolphpienaar/uploads/file.txt',
      '/home/rudolphpienaar/up2/file.txt'
    );
  });

  it('refuses to copy a directory without --recursive', async () => {
    files_listAll.mockImplementation(async (_opts: any, asset: string, dir: string) => {
      if (asset === 'dirs' && dir === '/home') {
        return { tableData: [{ path: '/home/uploads' }] };
      }
      return { tableData: [] };
    });

    const success = await files_cp('/home/uploads', '/home/target', {});

    expect(success).toBe(false);
    expect(treeCopy_stub).not.toHaveBeenCalled();
    expect((cumin as any).errorStack.stack_push).toHaveBeenCalled();
  });

  it('copies a directory recursively to a directory destination', async () => {
    files_listAll.mockImplementation(async (_opts: any, asset: string, dir: string) => {
      if (asset === 'dirs' && dir === '/home') {
        return { tableData: [{ path: '/home/uploads' }] };
      }
      if (asset === 'dirs' && dir === '/home/rudolphpienaar') {
        return { tableData: [{ path: '/home/rudolphpienaar/up2' }] };
      }
      return { tableData: [] };
    });
    treeCopy_stub.mockResolvedValue(true);

    const success = await files_cp('/home/uploads', '/home/rudolphpienaar/up2', { recursive: true });

    expect(success).toBe(true);
    expect(treeCopy_stub).toHaveBeenCalledWith(
      '/home/uploads',
      '/home/rudolphpienaar/up2/uploads'
    );
  });
});
