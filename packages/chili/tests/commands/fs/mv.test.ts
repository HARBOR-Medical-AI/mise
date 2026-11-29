/**
 * @file Tests for the mv command core: both paths go to salsa's `files_move`
 * as written, the destination's trailing slash kept, with no listing, no
 * join and no decision about kind made here.
 */
import { files_mv } from '../../../src/commands/fs/mv';
import * as salsa from '@fnndsc/salsa';

jest.mock('@fnndsc/salsa');
jest.mock('../../../src/utils/cli', () => ({
  ...jest.requireActual('../../../src/utils/cli'),
  path_resolveChrisFs: jest.fn(async (p: string) => (p.startsWith('/') ? p : `/home/alice/${p}`).replace(/(.)\/$/, '$1')),
}));

const mockMove: jest.Mock = salsa.files_move as unknown as jest.Mock;

describe('files_mv', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockMove.mockResolvedValue(true);
  });

  it('hands both resolved paths over, unjoined', async () => {
    expect(await files_mv('a.txt', 'archive')).toBe(true);
    expect(mockMove).toHaveBeenCalledWith('/home/alice/a.txt', '/home/alice/archive');
    expect(salsa.files_listAll).not.toHaveBeenCalled();
  });

  it('keeps a trailing slash, which says "into this folder"', async () => {
    await files_mv('a.txt', 'archive/');
    expect(mockMove).toHaveBeenCalledWith('/home/alice/a.txt', '/home/alice/archive/');
  });

  it('answers salsa\'s refusal', async () => {
    mockMove.mockResolvedValue(false);
    expect(await files_mv('a.txt', 'b.txt')).toBe(false);
  });
});
