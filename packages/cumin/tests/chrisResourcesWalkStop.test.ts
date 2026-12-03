/**
 * @file Where resources_getAll stops on a failure that is not an Error: a
 * first page's failure is thrown as it came; a later page's is said as the
 * reason the rows are incomplete.
 */

jest.mock('../src/connect/chrisConnection', () => ({
  chrisConnection: { client_get: jest.fn() },
}));

import { ChRISResource, FilteredResourceData } from '../src/resources/chrisResources';
import { listResource_make } from './fixtures';

const rows_make = (count: number, offset: number = 0): Array<Record<string, unknown>> =>
  Array.from({ length: count }, (_v: unknown, i: number) => ({ id: offset + i + 1, name: `item-${offset + i + 1}` }));

let logSpy: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => { logSpy.mockRestore(); });

describe('resources_getAll on a failure that is not an Error', () => {
  it('throws a first page\'s failure as it came', async () => {
    const thrown: object = { why: 'teapot' };
    const fetch = jest.fn(async () => { throw thrown; });
    const resource: ChRISResource = new ChRISResource();
    resource.binding_applyGet({}, fetch as never);
    await expect(resource.resources_getAll()).rejects.toBe(thrown);
  });

  it('keeps the rows before a later page\'s failure and says it as text', async () => {
    const fetch = jest.fn(async (params: { offset?: number }) => {
      if ((params.offset ?? 0) === 0) return listResource_make(rows_make(100), 'resources', true);
      throw 'gateway timeout';
    });
    const resource: ChRISResource = new ChRISResource();
    resource.binding_applyGet({}, fetch as never, 'Items');
    const all: FilteredResourceData | null = await resource.resources_getAll();
    expect(all?.tableData).toHaveLength(100);
    expect(all?.incomplete).toEqual({ gathered: 100, reason: 'stopped after 100: gateway timeout' });
  });
});
