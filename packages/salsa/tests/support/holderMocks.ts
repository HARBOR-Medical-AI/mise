/**
 * @file The requests a proved write makes of CUBE, as stand-ins.
 *
 * The acts on the client a write is bound to (make, upload, move, delete,
 * a folder found fresh or by its id), the bind itself, a file's bytes, and
 * the memo's context lookup. A test imports this before `@fnndsc/cumin`,
 * and mocks cumin with {@link cuminMock_make}, which hands these out;
 * nothing here loads cumin itself, so the mock can be built from it.
 *
 * Key components:
 * - mockIO, mockBind, mockDownload, mockUploadLocal, mockObjCreate: the stand-ins.
 * - cuminMock_make: cumin as the test sees it, these in place of its requests.
 *
 * @module
 */

/** The acts on the client a write is bound to. */
export const mockIO = {
  /** The client the acts are bound to: a file's bytes are read on it. */
  client: { bound: 'the copy\'s client' },
  current_is: jest.fn(),
  folder_create: jest.fn(),
  file_uploadReceipted: jest.fn(),
  file_locate: jest.fn(),
  file_moveById: jest.fn(),
  folder_moveById: jest.fn(),
  file_deleteById: jest.fn(),
  folder_deleteById: jest.fn(),
  link_deleteById: jest.fn(),
  folder_pathById: jest.fn(),
  holder_isGone: jest.fn(),
  folder_openFresh: jest.fn(),
  folder_openById: jest.fn(),
  feedFolder_refusal: jest.fn(),
};

/** The memo's context for one of a folder's listings. */
export const mockObjCreate = jest.fn();
/** The bind of the session's client. */
export const mockBind = jest.fn();
/** A file's bytes, by its id, on a client. */
export const mockDownload = jest.fn();
/** A local tree walked for an upload. */
export const mockUploadLocal = jest.fn();

/**
 * cumin as a test of proved writes sees it: its own walks and results, with
 * the stand-ins in place of the requests that reach CUBE.
 *
 * @returns The module.
 */
export function cuminMock_make(): Record<string, unknown> {
  return {
    ...jest.requireActual('@fnndsc/cumin'),
    objContext_create: mockObjCreate,
    chrisContext: { current_get: jest.fn() },
    chrisIO: { holderClient_bind: mockBind, file_download: mockDownload, uploadLocalPath: mockUploadLocal },
  };
}
