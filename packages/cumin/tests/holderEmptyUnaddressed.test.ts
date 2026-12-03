/**
 * @file folder_isEmptyById for a folder with no address: CUBE is not asked,
 * and the question stays open with the reason said.
 */

jest.mock('../src/connect/chrisConnection', () => ({
  chrisConnection: { client_get: jest.fn() },
}));

import Client from '@fnndsc/chrisapi';

import { errorStack } from '../src/error/errorStack';
import { folder_isEmptyById } from '../src/io/holderIO';

let fetchSpy: jest.SpyInstance;
beforeEach(() => {
  while (errorStack.stack_pop() !== undefined) { /* drain */ }
  fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(async (): Promise<Response> => { throw new Error('nothing is to be asked'); });
});
afterEach(() => { fetchSpy.mockRestore(); });

describe('folder_isEmptyById without an address', () => {
  it.each([0, -3, 1.5])('asks nothing of CUBE for folder ID %s, and leaves the question open', async (id: number) => {
    expect(await folder_isEmptyById(new Client('https://cube/api/v1/', { token: 'T' }), id)).toEqual({ ok: false });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(errorStack.stack_pop()?.message).toContain(`Cannot tell whether folder ID ${String(id)} is empty: its folders could not be read (CUBE could not be asked, or did not answer in time)`);
  });
});
