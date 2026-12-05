/**
 * Boundary-only tests for salsa files/index. Real Result/errorStack; stubbed
 * cumin objContext_create/chrisContext/chrisIO, the content helpers and the
 * vfs dispatcher. The module's own logic (resolution, dispatch, recursion) runs.
 */
const mockObjCreate = jest.fn();
const mockCtxGet = jest.fn();
const mockIO = {
  file_upload: jest.fn(),
  folder_deleteByPath: jest.fn(),
  file_download: jest.fn(),
  folder_create: jest.fn(),
  folder_moveByPath: jest.fn(),
  file_moveById: jest.fn(),
  file_deleteById: jest.fn(),
};
const mockPipeline = { fileContent_getPipeline: jest.fn(), fileContent_getPipelineBinary: jest.fn() };
const mockRegular = {
  fileContent_getRegular: jest.fn(),
  fileContent_getRegularBinary: jest.fn(),
  fileContent_getRegularStream: jest.fn(),
};
const mockPacs = { fileContent_getPACS: jest.fn(), fileContent_getPACSBinary: jest.fn() };
const mockDispatcher = { provider_get: jest.fn(), read: jest.fn(), readBinary: jest.fn(), path_isVirtual: jest.fn((): boolean => false) };

jest.mock('@fnndsc/cumin', () => ({
  ...jest.requireActual('@fnndsc/cumin'),
  objContext_create: mockObjCreate,
  chrisContext: { current_get: mockCtxGet },
  chrisIO: mockIO,
}));
jest.mock('../src/files/pipeline_content', () => mockPipeline);
jest.mock('../src/files/regular_content', () => mockRegular);
jest.mock('../src/files/pacs_content', () => mockPacs);
jest.mock('../src/vfs/dispatcher', () => ({ vfsDispatcher: mockDispatcher }));
const mockWrite = jest.fn();
jest.mock('../src/files/replace', () => ({ file_write: mockWrite }));

import { Ok, Err, errorStack } from '@fnndsc/cumin';
import {
  files_getGroup,
  files_getSingle,
  files_listRecursive,
  files_list,
  files_listAll,
  files_listOutcome,
  files_path_isDirectory,
  fileFields_get,
  files_touch,
  files_share,
  fileContent_get,
  fileContent_getBinary,
  fileContent_getBinaryStream,
} from '../src/files/index';

/** A fake embedded resource group with the asset methods the module calls. */
function group(asset: Record<string, unknown>): unknown {
  return { asset };
}

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
  jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

beforeEach(() => {
  jest.clearAllMocks();
  errorStack.stack_clear();
});

describe('files_getGroup', () => {
  it.each([
    ['files', 'ChRISFilesContext'],
    ['links', 'ChRISLinksContext'],
    ['dirs', 'ChRISDirsContext'],
  ])('creates the %s context', async (asset, ctxName) => {
    mockObjCreate.mockResolvedValue(group({}));
    await files_getGroup(asset, '/p');
    expect(mockObjCreate).toHaveBeenCalledWith(ctxName, 'folder:/p');
  });

  it('defaults the path to the current folder context', async () => {
    mockCtxGet.mockResolvedValue('/home/chris');
    mockObjCreate.mockResolvedValue(group({}));
    await files_getGroup('files');
    expect(mockObjCreate).toHaveBeenCalledWith('ChRISFilesContext', 'folder:/home/chris');
  });

  it('defaults to "/" when no context is set', async () => {
    mockCtxGet.mockResolvedValue(null);
    mockObjCreate.mockResolvedValue(group({}));
    await files_getGroup('files');
    expect(mockObjCreate).toHaveBeenCalledWith('ChRISFilesContext', 'folder:/');
  });

  it('returns null for an unsupported asset type', async () => {
    expect(await files_getGroup('bogus', '/p')).toBeNull();
  });

  it('returns null for a projection path without asking cumin to build a context', async () => {
    // /proc, /net/pacs and the like have no CUBE folder; a path walk that
    // visited every ancestor turned that into a wall of identical errors.
    mockDispatcher.path_isVirtual.mockReturnValueOnce(true);
    mockObjCreate.mockResolvedValue(group({}));
    expect(await files_getGroup('links', '/proc/jobs/feed_4461/pl-dircopy_588089')).toBeNull();
    expect(mockDispatcher.path_isVirtual).toHaveBeenCalledWith('/proc/jobs/feed_4461/pl-dircopy_588089');
    expect(mockObjCreate).not.toHaveBeenCalled();
  });

  it('still builds a context for a real folder the projection guard passes', async () => {
    mockDispatcher.path_isVirtual.mockReturnValue(false);
    mockObjCreate.mockResolvedValue(group({}));
    await files_getGroup('files', '/home/chris/feeds');
    expect(mockObjCreate).toHaveBeenCalledWith('ChRISFilesContext', 'folder:/home/chris/feeds');
  });

  it('returns null when creation throws', async () => {
    mockObjCreate.mockRejectedValue(new Error('x'));
    expect(await files_getGroup('files', '/p')).toBeNull();
  });

  it('returns null when creation yields nothing', async () => {
    mockObjCreate.mockResolvedValue(null);
    expect(await files_getGroup('files', '/p')).toBeNull();
  });
});

describe('list / fields / delete delegate to the group asset', () => {
  it('files_list', async () => {
    mockObjCreate.mockResolvedValue(group({ resources_listAndFilterByOptions: jest.fn().mockResolvedValue('L') }));
    expect(await files_list({ limit: 1 } as never, 'files', '/p')).toBe('L');
  });
  it('files_list returns null when the group is unavailable', async () => {
    mockObjCreate.mockResolvedValue(null);
    expect(await files_list({} as never, 'files', '/p')).toBeNull();
  });
  it('files_listAll returns the walk, and null for empty or missing', async () => {
    mockObjCreate.mockResolvedValue(group({ resources_getAll: jest.fn().mockResolvedValue({ tableData: ['A'] }) }));
    expect(await files_listAll({} as never, 'files', '/p')).toEqual({ tableData: ['A'] });
    mockObjCreate.mockResolvedValue(group({ resources_getAll: jest.fn().mockResolvedValue(null), firstPage_isWhole: () => true }));
    expect(await files_listAll({} as never, 'files', '/p')).toBeNull();
    mockObjCreate.mockResolvedValue(null);
    expect(await files_listAll({} as never, 'files', '/p')).toBeNull();
  });

  it('files_listOutcome tells an empty folder from a missing one from a refusal', async () => {
    // The three answers `files_listAll` spells the same way (#462).
    mockObjCreate.mockResolvedValue(group({ resources_getAll: jest.fn().mockResolvedValue({ tableData: ['A'] }) }));
    expect(await files_listOutcome({} as never, 'files', '/p')).toEqual({ kind: 'listing', data: { tableData: ['A'] } });
    mockObjCreate.mockResolvedValue(group({ resources_getAll: jest.fn().mockResolvedValue(null), firstPage_isWhole: () => true }));
    expect(await files_listOutcome({} as never, 'files', '/p')).toEqual({ kind: 'empty' });
    // A null from a walk whose first page never came whole says nothing: it is no empty folder.
    mockObjCreate.mockResolvedValue(group({ resources_getAll: jest.fn().mockResolvedValue(null), firstPage_isWhole: () => false }));
    expect(await files_listOutcome({} as never, 'files', '/p')).toMatchObject({ kind: 'refused' });
    mockObjCreate.mockResolvedValue(null);
    expect(await files_listOutcome({} as never, 'files', '/p')).toEqual({ kind: 'missing' });
    mockObjCreate.mockResolvedValue(group({
      resources_getAll: jest.fn().mockRejectedValue(new Error('Internal server error')),
    }));
    const refused = await files_listOutcome({} as never, 'files', '/p');
    expect(refused.kind).toBe('refused');
    expect(refused.kind === 'refused' && refused.error.message).toBe('Internal server error');
  });

  it('files_listAll rethrows a refusal rather than spelling it null', async () => {
    mockObjCreate.mockResolvedValue(group({
      resources_getAll: jest.fn().mockRejectedValue(new Error('Internal server error')),
    }));
    await expect(files_listAll({} as never, 'files', '/p')).rejects.toThrow('Internal server error');
  });
  it('fileFields_get returns fields, or null', async () => {
    mockObjCreate.mockResolvedValue(group({ resourceFields_get: jest.fn().mockResolvedValue({ fields: ['a'] }) }));
    expect(await fileFields_get('files')).toEqual(['a']);
    mockObjCreate.mockResolvedValue(group({ resourceFields_get: jest.fn().mockResolvedValue(null) }));
    expect(await fileFields_get('files')).toBeNull();
  });
});

describe('files_getSingle', () => {
  it('creates a single-file context', async () => {
    mockObjCreate.mockResolvedValue(group({}));
    expect(await files_getSingle('/a/f.txt')).not.toBeNull();
  });
  it('returns null when creation throws', async () => {
    mockObjCreate.mockRejectedValue(new Error('x'));
    expect(await files_getSingle('/a/f.txt')).toBeNull();
  });
});

describe('files_touch with content', () => {
  // CUBE's upload does not replace, so a touch carrying content over a file
  // that already exists kept the OLD content and still reported success. A
  // write of content is handed whole to files/replace, which decides on
  // proof whether it is a first write or a rewrite and has its own tests;
  // here, only that it is handed over and nothing is done beside it.
  it('files_touch hands content to the proved write, and looks nothing up itself', async () => {
    mockWrite.mockResolvedValue(true);

    expect(await files_touch('/a/held.json', 'new')).toBe(true);
    expect(mockWrite).toHaveBeenCalledWith('/a/held.json', expect.any(Blob));
    expect(await (mockWrite.mock.calls[0][1] as Blob).text()).toBe('new');
    expect(mockObjCreate).not.toHaveBeenCalled();
    expect(mockIO.file_deleteById).not.toHaveBeenCalled();
    expect(mockIO.file_upload).not.toHaveBeenCalled();
  });

  it('files_touch answers false when the write could not be made', async () => {
    mockWrite.mockResolvedValue(false);
    expect(await files_touch('/a/held.json', 'new')).toBe(false);
    expect(mockIO.file_upload).not.toHaveBeenCalled();
  });

});

describe('share', () => {
  it('share says it cannot, shares nothing and writes nothing to the output', async () => {
    const written: string[] = [];
    const out = jest.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown): boolean => { written.push(String(chunk)); return true; });
    const answer: boolean = await files_share(1, { is_public: true });
    out.mockRestore();
    expect(answer).toBe(false);
    expect(errorStack.stack_search('nothing was shared').length).toBe(1);
    expect(written).toEqual([]);
    expect(mockObjCreate).not.toHaveBeenCalled();
  });
});

describe('fileContent_get routing', () => {
  it('routes to the dispatcher for a matched provider', async () => {
    mockDispatcher.provider_get.mockReturnValue({ prefix: '/net/pacs' });
    mockDispatcher.read.mockResolvedValue(Ok('via-dispatcher'));
    expect((await fileContent_get('/net/pacs/x')).ok).toBe(true);
    expect(mockDispatcher.read).toHaveBeenCalled();
  });

  it('routes /PIPELINES/ to the pipeline handler', async () => {
    mockDispatcher.provider_get.mockReturnValue({ prefix: '' });
    mockPipeline.fileContent_getPipeline.mockResolvedValue(Ok('pipe'));
    await fileContent_get('/PIPELINES/p');
    expect(mockPipeline.fileContent_getPipeline).toHaveBeenCalled();
  });

  it('routes /SERVICES/PACS/ to the pacs handler', async () => {
    mockDispatcher.provider_get.mockReturnValue(null);
    mockPacs.fileContent_getPACS.mockResolvedValue(Ok('pacs'));
    await fileContent_get('/SERVICES/PACS/x');
    expect(mockPacs.fileContent_getPACS).toHaveBeenCalled();
  });

  it('falls back to the regular handler', async () => {
    mockDispatcher.provider_get.mockReturnValue({ prefix: '' });
    mockRegular.fileContent_getRegular.mockResolvedValue(Ok('reg'));
    await fileContent_get('/home/chris/f.txt');
    expect(mockRegular.fileContent_getRegular).toHaveBeenCalled();
  });
});

describe('fileContent_getBinary + stream routing', () => {
  it('binary via dispatcher', async () => {
    mockDispatcher.provider_get.mockReturnValue({ prefix: '/net/pacs' });
    mockDispatcher.readBinary.mockResolvedValue(Ok(Buffer.from('b')));
    expect((await fileContent_getBinary('/net/pacs/x')).ok).toBe(true);
  });
  it('binary falls back to regular', async () => {
    mockDispatcher.provider_get.mockReturnValue({ prefix: '' });
    mockRegular.fileContent_getRegularBinary.mockResolvedValue(Ok(Buffer.from('b')));
    await fileContent_getBinary('/home/f');
    expect(mockRegular.fileContent_getRegularBinary).toHaveBeenCalled();
  });
  it('stream via dispatcher wraps buffer with size', async () => {
    mockDispatcher.provider_get.mockReturnValue({ prefix: '/net/pacs' });
    mockDispatcher.readBinary.mockResolvedValue(Ok(Buffer.from('abc')));
    const r = await fileContent_getBinaryStream('/net/pacs/x');
    expect(r.ok && r.value.size).toBe(3);
  });
  it('stream falls back to the regular stream handler', async () => {
    mockDispatcher.provider_get.mockReturnValue({ prefix: '' });
    mockRegular.fileContent_getRegularStream.mockResolvedValue(Ok({ stream: 's' }));
    await fileContent_getBinaryStream('/home/f');
    expect(mockRegular.fileContent_getRegularStream).toHaveBeenCalled();
  });

  it('binary routes /PIPELINES/ and /SERVICES/PACS/', async () => {
    mockDispatcher.provider_get.mockReturnValue({ prefix: '' });
    mockPipeline.fileContent_getPipelineBinary.mockResolvedValue(Ok(Buffer.from('p')));
    await fileContent_getBinary('/PIPELINES/x');
    expect(mockPipeline.fileContent_getPipelineBinary).toHaveBeenCalled();

    mockPacs.fileContent_getPACSBinary.mockResolvedValue(Ok(Buffer.from('p')));
    await fileContent_getBinary('/SERVICES/PACS/x');
    expect(mockPacs.fileContent_getPACSBinary).toHaveBeenCalled();
  });

  it('stream routes /PIPELINES/ and /SERVICES/PACS/', async () => {
    mockDispatcher.provider_get.mockReturnValue({ prefix: '' });
    mockPipeline.fileContent_getPipelineBinary.mockResolvedValue(Ok(Buffer.from('pp')));
    const rp = await fileContent_getBinaryStream('/PIPELINES/x');
    expect(rp.ok && rp.value.size).toBe(2);

    mockPacs.fileContent_getPACSBinary.mockResolvedValue(Ok(Buffer.from('qqq')));
    const rq = await fileContent_getBinaryStream('/SERVICES/PACS/x');
    expect(rq.ok && rq.value.size).toBe(3);
  });
});

describe('files_listRecursive', () => {
  it('walks files and subdirectories depth-first', async () => {
    mockObjCreate.mockImplementation(async (ctx: string, value: string) => {
      const isRoot = value === 'folder:/root';
      if (ctx === 'ChRISFilesContext') {
        return group({ resources_getAll: jest.fn().mockResolvedValue({ tableData: isRoot ? [{ fname: '/root/a.txt', fsize: 10 }] : [] }) });
      }
      // dirs
      return group({ resources_getAll: jest.fn().mockResolvedValue({ tableData: isRoot ? [{ path: '/root/sub' }] : [] }) });
    });

    const items = await files_listRecursive('/root');
    expect(items).toEqual([
      { path: '/root/a.txt', type: 'file', size: 10 },
      { path: '/root/sub', type: 'dir' },
    ]);
  });
});

describe('files_path_isDirectory', () => {
  it('uses files_listWhole on the parent dirs and throws on refused or incomplete listings', async () => {
    mockObjCreate.mockResolvedValue(group({
      resources_getWhole: jest.fn().mockResolvedValue({ tableData: [{ path: '/home/chris/study' }] }),
    }));
    expect(await files_path_isDirectory('/home/chris/study')).toBe(true);
    expect(await files_path_isDirectory('/home/chris/other')).toBe(false);

    mockObjCreate.mockResolvedValue(group({
      resources_getWhole: jest.fn().mockResolvedValue({
        tableData: [],
        incomplete: { gathered: 0, reason: 'server count mismatch' },
      }),
    }));
    await expect(files_path_isDirectory('/home/chris/study')).rejects.toThrow('were not all read');

    mockObjCreate.mockResolvedValue(group({
      resources_getWhole: jest.fn().mockRejectedValue(new Error('502 Bad Gateway')),
    }));
    await expect(files_path_isDirectory('/home/chris/study')).rejects.toThrow('502 Bad Gateway');
  });
});
