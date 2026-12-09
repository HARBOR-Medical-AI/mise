/**
 * @file A CUBE for tests of proved writes: its listings as real SDK pages, the bound client's acts answered from it.
 *
 * Imported after `@fnndsc/cumin` is mocked with `cuminMock_make`
 * (`./holderMocks`). {@link stage_reset} serves an empty CUBE over /home and
 * /home/ada and answers each act: a folder is made (and is there after), an upload lands at the
 * name asked and is given the next id, a move moves it, a delete is
 * accepted and seen gone, and a file's bytes say its id.
 *
 * Key components:
 * - cube, cube_serve: what the case's CUBE holds, served to every lookup.
 * - places: where each file is, by id.
 * - HUNDRED_FILES, HUNDRED_DIRS: a full first page.
 * - stage_reset, output_silence: the stage before each case, and quiet output.
 * - nothingWritten, stack_says, uploads_list: what a case asserts.
 *
 * @module
 */
import { errorStack, Ok } from '@fnndsc/cumin';

import { CubePages, type Paged, type Rows } from './cubePages';
import { mockBind, mockDownload, mockIO, mockObjCreate } from './holderMocks';

/** What the case's CUBE holds, served to the memo's lookup and to a fresh one alike. */
export const cube: CubePages = new CubePages();

/** Where each file is, by id: an upload puts one, a move moves one. */
export const places: Map<number, string> = new Map();

/** The id the next upload is given. */
let nextId: number = 500;

/** A hundred files, a full first page. */
export const HUNDRED_FILES: Rows = Array.from({ length: 100 }, (_unused: unknown, index: number) => ({ id: 2000 + index, fname: `home/ada/f${index}` }));

/** A hundred folders, a full first page. */
export const HUNDRED_DIRS: Rows = Array.from({ length: 100 }, (_unused: unknown, index: number) => ({ id: 1000 + index, path: `home/ada/d${index}` }));

/**
 * Serves a case's listings, over /home and /home/ada.
 *
 * @param named - Each listing, keyed `<asset> <folder>`.
 * @param missing - The folders CUBE has none for.
 */
export function cube_serve(named: Record<string, Paged>, missing: string[] = []): void {
  cube.serve(named, missing);
  mockObjCreate.mockImplementation(cube.context_create);
}

/** Nothing was made, uploaded, moved or deleted. */
export function nothingWritten(): void {
  for (const act of [mockIO.folder_create, mockIO.file_uploadReceipted, mockIO.file_moveById, mockIO.folder_moveById, mockIO.file_deleteById, mockIO.folder_deleteById, mockIO.link_deleteById]) {
    expect(act).not.toHaveBeenCalled();
  }
}

/**
 * Whether the error stack says something.
 *
 * @param words - The words.
 * @returns True when a message holds them.
 */
export function stack_says(words: string): boolean {
  return errorStack.stack_getAll().some((message: { message: string }): boolean => message.message.includes(words));
}

/**
 * Every upload asked, as the path it was asked at.
 *
 * @returns The paths, in order.
 */
export function uploads_list(): string[] {
  return mockIO.file_uploadReceipted.mock.calls.map((call: unknown[]) => `${String(call[1])}/${String(call[2])}`);
}

/** Keeps what the code under test writes to the terminal off the test's output. */
export function output_silence(): void {
  jest.spyOn(process.stdout, 'write').mockImplementation((): boolean => true);
  jest.spyOn(process.stderr, 'write').mockImplementation((): boolean => true);
}

/** The stage before each case: an empty CUBE, a clean stack, and every act answered. */
export function stage_reset(): void {
  jest.clearAllMocks();
  errorStack.stack_clear();
  places.clear();
  nextId = 500;
  cube_serve({});
  mockBind.mockResolvedValue(Ok(mockIO));
  mockIO.current_is.mockResolvedValue(true);
  mockIO.folder_openFresh.mockImplementation(cube.fresh_open);
  mockIO.folder_openById.mockImplementation(cube.byId_open);
  mockIO.feedFolder_refusal.mockResolvedValue(null);
  // A folder made is there after: CUBE has a context for it from then on.
  mockIO.folder_create.mockImplementation(async (where: string) => {
    cube.missing = cube.missing.filter((folder: string): boolean => folder !== where);
    return Ok('made');
  });
  mockIO.file_uploadReceipted.mockImplementation(async (_content: Blob, dir: string, name: string) => {
    const id: number = nextId++;
    places.set(id, `${dir}/${name}`);
    return Ok({ id, path: `${dir}/${name}` });
  });
  mockIO.file_locate.mockImplementation(async (id: number) => Ok(places.get(id) ?? null));
  mockIO.file_moveById.mockImplementation(async (id: number, dest: string) => { places.set(id, dest); return Ok(true); });
  mockIO.file_deleteById.mockResolvedValue(Ok('accepted'));
  mockIO.folder_deleteById.mockResolvedValue(Ok('accepted'));
  mockIO.link_deleteById.mockResolvedValue(Ok('accepted'));
  mockIO.holder_isGone.mockResolvedValue(Ok(true));
  mockDownload.mockImplementation(async (id: number) => Buffer.from(`bytes of ${String(id)}`));
}
