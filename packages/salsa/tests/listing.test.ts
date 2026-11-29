/**
 * @file The recursive listing as it walks CUBE's groups: a row counts only as one plain name directly inside the
 * folder it was listed in, and a refused folder row is never walked.
 */
jest.mock('../src/files/index', () => ({ files_getGroup: jest.fn() }));

import { files_getGroup } from '../src/files/index';
import { files_listRecursiveChecked, listedRow_name } from '../src/files/listing';

const groupMock = files_getGroup as jest.Mock;

/** A CUBE group double answering with rows. */
function group_answer(rows: Array<Record<string, unknown>>): unknown {
  return { asset: { resources_getAll: async () => ({ tableData: rows }) } };
}

describe('the listing rule', () => {
  it('a row is one plain name directly inside its folder, in either store spelling', () => {
    expect(listedRow_name('/home/me/x', 'home/me/x/a.dcm')).toBe('a.dcm');
    expect(listedRow_name('home/me/x', '/home/me/x/a.dcm')).toBe('a.dcm');
    for (const row of ['/home/me/x/../y', '/home/me/x/a/b', '/home/me/xa', '/home/me/x/', '/home/me/x/a\0b', '/etc/passwd']) {
      expect(listedRow_name('/home/me/x', row)).toBeNull();
    }
    // What a name may be where it is written is fond's to judge at placement: the listing keeps CUBE's own names.
    for (const name of ['a\\b', 'CON', '12:30:00.dcm']) expect(listedRow_name('/home/me/x', `/home/me/x/${name}`)).toBe(name);
  });
});

describe('the walk', () => {
  it('keeps valid rows, refuses each odd one once, and never walks a refused folder', async () => {
    groupMock.mockImplementation(async (asset: string, folder: string) => {
      if (folder === '/s' && asset === 'files') return group_answer([{ fname: '/s/a.dcm', fsize: 1 }, { fname: '/s/x\\..\\..\\y', fsize: 1 }]);
      if (folder === '/s' && asset === 'dirs') return group_answer([{ path: '/s/sub' }, { path: '/s/../escape' }]);
      if (folder === '/s/sub' && asset === 'files') return group_answer([{ fname: '/s/sub/b.dcm', fsize: 2 }]);
      return group_answer([]);
    });
    const listed = await files_listRecursiveChecked('/s');
    expect(listed.rows.map((row) => `${row.type}:${row.relative}`).sort()).toEqual(['dir:sub', 'file:a.dcm', 'file:sub/b.dcm', 'file:x\\..\\..\\y']);
    expect(listed.refused.map((one) => one.path)).toEqual(['/s/../escape']);
    expect(groupMock).not.toHaveBeenCalledWith(expect.anything(), '/s/../escape');
  });

  it('never walks an empty, `.` or `..` folder row, at the store root too: only the valid sibling', async () => {
    groupMock.mockReset();
    groupMock.mockImplementation(async (asset: string, folder: string) => {
      if (folder === '/' && asset === 'dirs') return group_answer([{ path: '/' }, { path: '/.' }, { path: '/..' }, { path: '/ok' }]);
      if (folder === '/ok' && asset === 'files') return group_answer([{ fname: '/ok/a.dcm', fsize: 1 }]);
      return group_answer([]);
    });
    const listed = await files_listRecursiveChecked('/');
    expect(listed.rows.map((row) => `${row.type}:${row.relative}`).sort()).toEqual(['dir:ok', 'file:ok/a.dcm']);
    expect(listed.refused.map((one) => one.path).sort()).toEqual(['/', '/.', '/..']);
    const walked: string[] = groupMock.mock.calls.map((call: unknown[]) => String(call[1]));
    expect([...new Set(walked)].sort()).toEqual(['/', '/ok']);
  });
});
