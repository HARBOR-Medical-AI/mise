/**
 * @file The edit-in-place replace: new content goes through salsa's proved
 * replace (`file_write`), never a delete before the upload, and a failure
 * comes back with salsa's own words.
 */
import { file_replaceContent } from '../../../src/commands/fs/edit';
import * as salsa from '@fnndsc/salsa';
import { errorStack } from '@fnndsc/cumin';

jest.mock('@fnndsc/salsa');

const mockWrite: jest.Mock = salsa.file_write as unknown as jest.Mock;
const mockRm: jest.Mock = salsa.path_remove as unknown as jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  errorStack.stack_clear();
});

describe('file_replaceContent', () => {
  it('hands the content to the proved replace, and removes nothing itself', async () => {
    mockWrite.mockResolvedValue(true);
    expect(await file_replaceContent('/home/ada/notes.txt', 'second draft\n')).toEqual({ success: true });
    const [target, blob] = mockWrite.mock.calls[0] as [string, Blob];
    expect(target).toBe('/home/ada/notes.txt');
    expect(await blob.text()).toBe('second draft\n');
    expect(mockRm).not.toHaveBeenCalled();
  });

  it('takes bytes as they are', async () => {
    mockWrite.mockResolvedValue(true);
    await file_replaceContent('/home/ada/a.bin', Buffer.from([0, 255, 7]));
    const blob: Blob = (mockWrite.mock.calls[0] as [string, Blob])[1];
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([0, 255, 7]);
  });

  it('says why when the replace failed, in salsa\'s words, the original kept', async () => {
    mockWrite.mockImplementation(async () => {
      errorStack.stack_push('error', 'Could not rewrite /home/ada/notes.txt: the new content could not be stored. The file is as it was.');
      return false;
    });
    expect(await file_replaceContent('/home/ada/notes.txt', 'x')).toEqual({
      success: false, error: 'Could not rewrite /home/ada/notes.txt: the new content could not be stored. The file is as it was.',
    });
    mockWrite.mockResolvedValue(false);
    expect(await file_replaceContent('/home/ada/notes.txt', 'x')).toEqual({ success: false, error: 'Could not write /home/ada/notes.txt' });
  });
});
