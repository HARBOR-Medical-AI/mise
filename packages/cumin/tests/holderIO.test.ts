/**
 * @file Acting on a proved holder by its id or its address: a folder by id,
 * a link by href, a file by id, and whether each is gone, each asked of the
 * thing itself in one request. The connection is mocked at the client; the
 * adapter's request by address is mocked at its seam.
 */

jest.mock('../src/connect/chrisConnection', () => ({
  chrisConnection: { client_get: jest.fn() },
}));
const mockDeleteByHref = jest.fn();
const mockStatusByHref = jest.fn();
jest.mock('../src/chrisapi/adapter', () => ({
  ...jest.requireActual('../src/chrisapi/adapter'),
  resource_deleteByHref: mockDeleteByHref,
  resource_statusByHref: mockStatusByHref,
}));

import { chrisConnection } from '../src/connect/chrisConnection';
import { ChrisIO } from '../src/io/chrisIO';
import { errorStack } from '../src/error/errorStack';

const mockClientGet: jest.Mock = chrisConnection.client_get as unknown as jest.Mock;
const io: ChrisIO = new ChrisIO();

/** A client whose folder getter answers by id. */
function client_make(folders: Record<number, unknown>, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    auth: { token: 'TOKEN' },
    getFileBrowserFolder: jest.fn(async (id: number) => folders[id] ?? null),
    ...extra,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  errorStack.stack_clear();
});

describe('a folder, by its id', () => {
  it('is deleted by id: the folder getter by id, then its delete, and no listing of the parent', async () => {
    const folder = { delete: jest.fn(async () => undefined), put: jest.fn() };
    const client = client_make({ 7: folder });
    mockClientGet.mockResolvedValue(client);
    expect(await io.folder_deleteById(7)).toEqual({ ok: true, value: true });
    expect(client.getFileBrowserFolder).toHaveBeenCalledWith(7);
    expect(folder.delete).toHaveBeenCalledTimes(1);
  });

  it('asks for nothing when no folder has the id', async () => {
    mockClientGet.mockResolvedValue(client_make({}));
    expect(await io.folder_deleteById(7)).toEqual({ ok: true, value: false });
  });

  it('says why when CUBE refuses the delete', async () => {
    const folder = { delete: jest.fn(async () => { throw new Error('403 Forbidden'); }) };
    mockClientGet.mockResolvedValue(client_make({ 7: folder }));
    expect((await io.folder_deleteById(7)).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('Failed to delete folder ID 7: 403 Forbidden');
  });

  it('is moved by id with the path CUBE reads for a rename', async () => {
    const folder = { put: jest.fn(async () => ({})) };
    mockClientGet.mockResolvedValue(client_make({ 7: folder }));
    expect(await io.folder_moveById(7, '/home/ada/archive')).toEqual({ ok: true, value: true });
    expect(folder.put).toHaveBeenCalledWith({ path: '/home/ada/archive' });
    mockClientGet.mockResolvedValue(client_make({}));
    expect(await io.folder_moveById(7, '/home/ada/archive')).toEqual({ ok: true, value: false });
  });

  it('says why when CUBE refuses the move', async () => {
    const folder = { put: jest.fn(async () => { throw new Error('400 Bad Request'); }) };
    mockClientGet.mockResolvedValue(client_make({ 7: folder }));
    expect((await io.folder_moveById(7, '/x')).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain('Failed to move folder ID 7 to /x: 400 Bad Request');
  });

  it('is gone when the getter by id answers none, there when it answers one, and unknown when it fails', async () => {
    const client = client_make({ 7: {} });
    mockClientGet.mockResolvedValue(client);
    expect(await io.holder_isGone({ kind: 'dir', id: 7, href: null })).toEqual({ ok: true, value: false });
    expect(await io.holder_isGone({ kind: 'dir', id: 8, href: null })).toEqual({ ok: true, value: true });
    (client.getFileBrowserFolder as jest.Mock).mockRejectedValueOnce(new Error('503'));
    expect((await io.holder_isGone({ kind: 'dir', id: 7, href: null })).ok).toBe(false);
    expect(client.getFileBrowserFolder).toHaveBeenCalledTimes(3);
  });
});

describe('a link, by its own address', () => {
  const href: string = 'https://cube/api/v1/filebrowser/linkfiles/5/';

  it('is deleted by href', async () => {
    mockClientGet.mockResolvedValue(client_make({}));
    mockDeleteByHref.mockResolvedValue(undefined);
    expect(await io.link_deleteByHref(href)).toEqual({ ok: true, value: true });
    expect(mockDeleteByHref).toHaveBeenCalledWith(href, { token: 'TOKEN' });
  });

  it('says why when the delete is refused', async () => {
    mockClientGet.mockResolvedValue(client_make({}));
    mockDeleteByHref.mockRejectedValue(new Error('403 Forbidden'));
    expect((await io.link_deleteByHref(href)).ok).toBe(false);
    expect(errorStack.stack_pop()?.message).toContain(`Failed to delete the link at ${href}: 403 Forbidden`);
  });

  it('is gone on 404, there on 200, and unknown on anything else or with no address', async () => {
    mockClientGet.mockResolvedValue(client_make({}));
    mockStatusByHref.mockResolvedValueOnce(404).mockResolvedValueOnce(200).mockResolvedValueOnce(500);
    expect(await io.holder_isGone({ kind: 'link', id: 5, href })).toEqual({ ok: true, value: true });
    expect(await io.holder_isGone({ kind: 'link', id: 5, href })).toEqual({ ok: true, value: false });
    expect((await io.holder_isGone({ kind: 'link', id: 5, href })).ok).toBe(false);
    expect((await io.holder_isGone({ kind: 'link', id: 5, href: null })).ok).toBe(false);
    expect(mockStatusByHref).toHaveBeenCalledTimes(3);
  });
});

describe('a file, by its id', () => {
  it('is gone only on CUBE\'s 404', async () => {
    const getUserFile = jest.fn()
      .mockRejectedValueOnce(Object.assign(new Error('Not found'), { response: { status: 404 } }))
      .mockResolvedValueOnce({ data: { fname: 'home/ada/a.txt' } })
      .mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { response: { status: 403 } }))
      .mockResolvedValueOnce(null);
    mockClientGet.mockResolvedValue(client_make({}, { getUserFile }));
    expect(await io.holder_isGone({ kind: 'file', id: 41, href: null })).toEqual({ ok: true, value: true });
    expect(await io.holder_isGone({ kind: 'file', id: 41, href: null })).toEqual({ ok: true, value: false });
    expect((await io.holder_isGone({ kind: 'file', id: 41, href: null })).ok).toBe(false);
    expect((await io.holder_isGone({ kind: 'file', id: 41, href: null })).ok).toBe(false);
  });
});

describe('with no connection', () => {
  it('acts on nothing and answers nothing', async () => {
    mockClientGet.mockResolvedValue(null);
    expect((await io.folder_deleteById(7)).ok).toBe(false);
    expect((await io.folder_moveById(7, '/x')).ok).toBe(false);
    expect((await io.link_deleteByHref('https://cube/x/')).ok).toBe(false);
    expect((await io.holder_isGone({ kind: 'dir', id: 7, href: null })).ok).toBe(false);
    expect(mockDeleteByHref).not.toHaveBeenCalled();
  });
});
