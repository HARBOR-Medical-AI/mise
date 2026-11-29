/**
 * @file An upload that answers what CUBE stored, on a client given to it.
 *
 * A caller that goes on to act on what it uploaded (to move it, or to
 * delete it) needs to know which file it is: its id, and the path it
 * actually landed at, which is not always the one asked. The upload is
 * made on the client it is given, so a write bound to one client uploads
 * on that client and no other.
 *
 * Key components:
 * - UploadReceipt: which file CUBE stored, and where.
 * - file_uploadReceipted: upload, and answer the receipt.
 *
 * Typical usage:
 * ```ts
 * const receipt: Result<UploadReceipt> = await file_uploadReceipted(client, new Blob(['x']), '/home/ada', 'x.txt');
 * ```
 *
 * Dependencies: the chrisapi adapter's upload, the stall watch of
 * `./streamWatch.js`, and cumin's error stack, where a failure's reason is
 * left.
 *
 * @module
 */

import { STREAM_STALL_MS, upload_watchStalls, type UploadWatch } from "./streamWatch.js";
import { client_userFileUpload, type Client } from "../chrisapi/adapter.js";
import { errorStack } from "../error/errorStack.js";
import { Err, Ok, type Result } from "../utils/result.js";

/**
 * What CUBE stored for an upload: which file, and where.
 *
 * @example
 * ```ts
 * const receipt: UploadReceipt = { id: 41, path: '/home/ada/uploads/notes.txt' };
 * ```
 */
export interface UploadReceipt {
  /** The id CUBE gave the stored file. */
  readonly id: number;
  /** The path it was stored at, with a leading slash; not always the one asked for. */
  readonly path: string;
}

/**
 * Uploads a file on the client given, and answers what CUBE stored,
 * without touching it after.
 *
 * @param client - The client to upload on.
 * @param fileBlob - The file content.
 * @param uploadDir - The ChRIS folder to upload into.
 * @param filename - The name asked for.
 * @returns The stored file's id and path, or Err with the reason stacked
 *   when the upload failed or CUBE's answer names no usable id or path.
 *
 * @example
 * ```ts
 * const receipt: Result<UploadReceipt> = await file_uploadReceipted(client, new Blob(['x']), '/home/ada', 'x.txt');
 * ```
 */
export async function file_uploadReceipted(client: Client, fileBlob: Blob, uploadDir: string, filename: string): Promise<Result<UploadReceipt>> {
  const normalizedUploadDir: string = uploadDir.startsWith('/') ? uploadDir.substring(1) : uploadDir;
  const fullPath: string = normalizedUploadDir.endsWith('/') ? normalizedUploadDir + filename : `${normalizedUploadDir}/${filename}`;
  const watch: UploadWatch = upload_watchStalls(fileBlob, filename, STREAM_STALL_MS);
  const abandon: AbortController = new AbortController();
  watch.stalled.catch((stall: unknown): void => { abandon.abort(stall); });
  let uploaded: Record<string, unknown>;
  try {
    uploaded = await client_userFileUpload(client, fullPath, watch.file, abandon.signal);
  } catch (error: unknown) {
    const errorMsg: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push("error", `Failed to upload file ${filename} to ${uploadDir}: ${errorMsg}`);
    return Err<UploadReceipt>();
  } finally {
    watch.stop();
  }
  const id: unknown = uploaded.id;
  const fname: unknown = uploaded.fname;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || typeof fname !== 'string' || fname === '') {
    errorStack.stack_push("error", `CUBE took ${filename} and did not say which file it made of it`);
    return Err<UploadReceipt>();
  }
  return Ok({ id, path: fname.startsWith('/') ? fname : `/${fname}` });
}
