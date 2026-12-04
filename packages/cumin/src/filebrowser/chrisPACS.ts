/**
 * @file ChRIS PACS File Operations
 *
 * This module provides functions for retrieving PACS files (DICOM medical imaging files)
 * from the ChRIS backend. PACS files use a specialized API endpoint that differs from
 * regular file downloads.
 *
 * @module
 */

import { fileById_read, type Client, type FileBytesSource } from "../chrisapi/adapter.js";
import { chrisConnection } from "../connect/chrisConnection.js";
import { errorStack } from "../error/errorStack.js";
import { Result, Ok, Err } from "../utils/result.js";

/**
 * How long CUBE may take to begin sending a PACS file's bytes. Once they
 * flow only silence ends them, never a deadline over the whole transfer:
 * chrisapi's 30 s default over the whole file failed every X-ray over about
 * 9 MB on a CUBE that sends at 0.3 MB/s.
 */
export const PACS_FILE_FETCH_MS: number = 10 * 60 * 1000;

/**
 * Downloads a PACS file (DICOM) by file ID and returns the raw binary content.
 *
 * PACS files must be downloaded using the PACSFile API instead of regular
 * file download endpoints. This function handles binary data correctly,
 * preserving DICOM file integrity.
 *
 * @param fileId - The numeric ID of the PACS file in ChRIS.
 * @returns A Result containing the file content as a Buffer, or an error.
 *
 * @example
 * ```typescript
 * const result = await pacsFile_getBlob(12345);
 * if (result.ok) {
 *   const buffer: Buffer = result.value;
 *   // Process DICOM data
 * }
 * ```
 */
export async function pacsFile_getBlob(fileId: number): Promise<Result<Buffer>> {
  const client: Client | null = await chrisConnection.client_get();
  if (!client) {
    errorStack.stack_push("error", "Not connected to ChRIS. Cannot fetch PACS file.");
    return Err();
  }

  try {
    // Asked through cumin's guarded request at CUBE's own address, never chrisapi's lookup, which asks
    // whatever collection CUBE's root advertises; the bytes too, never chrisapi's, which follow CUBE's link anywhere.
    const pacsFile: FileBytesSource | null = await fileById_read(client, 'pacs/files', fileId);

    if (!pacsFile) {
      errorStack.stack_push("error", `Could not retrieve PACSFile resource for ID ${fileId}`);
      return Err();
    }

    const bytes: ArrayBuffer = await pacsFile.getFileBlob(PACS_FILE_FETCH_MS);
    return Ok(Buffer.from(bytes));

  } catch (error: unknown) {
    const msg: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push("error", `Failed to fetch PACS file for ID ${fileId}: ${msg}`);
    return Err();
  }
}

/**
 * Downloads a PACS file and returns it as a UTF-8 string.
 *
 * **WARNING:** This function converts binary DICOM data to a UTF-8 string,
 * which may corrupt the file if it contains non-text binary data.
 * Use `pacsFile_getBlob()` instead for DICOM files to preserve data integrity.
 *
 * This function is provided for legacy compatibility only.
 *
 * @param fileId - The numeric ID of the PACS file in ChRIS.
 * @returns A Result containing the file content as a string, or an error.
 */
export async function pacsFile_getText(fileId: number): Promise<Result<string>> {
  const result: Result<Buffer> = await pacsFile_getBlob(fileId);

  if (!result.ok) {
    return Err();
  }

  // WARNING: This may corrupt binary DICOM data
  return Ok(result.value.toString('utf-8'));
}
