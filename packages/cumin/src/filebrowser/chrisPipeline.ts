/**
 * @file ChRIS Pipeline Source File Operations
 *
 * This module provides functions for retrieving pipeline source files (YAML configuration files)
 * from the ChRIS backend. Pipeline files are stored under /PIPELINES/<owner>/<filename>.
 *
 * @module
 */

import {
  items_get,
  itemData_get,
  sdkFile_guard,
  type Client,
  type PipelineSourceFile,
  type PipelineSourceFileList,
  shape_build,
  shape_object,
  type Shape,
} from "../chrisapi/adapter.js";
import { chrisConnection } from "../connect/chrisConnection.js";
import { errorStack } from "../error/errorStack.js";
import { Result, Ok, Err } from "../utils/result.js";

/** Payload slice of a pipeline source file item. */
interface PipelineSourceFileData {
  fname: string;
}

/** A pipeline source file resource: its bytes are read through the guarded request, never its own `getFileBlob`. */
const SOURCE_FILE_SHAPE: Shape<PipelineSourceFile> = shape_object<PipelineSourceFile>('a pipeline source file');

/** Its data: the name is only compared, so nothing in it is read without a check. */
const SOURCE_FILE_DATA_SHAPE: Shape<PipelineSourceFileData> = shape_build<PipelineSourceFileData>('a pipeline source file')(
  ['fname', 'string'],
);

/**
 * Downloads a pipeline source file by path and returns the raw binary content.
 *
 * Pipeline source files are typically YAML configuration files stored under /PIPELINES/<owner>/<filename>.
 * The API returns fname as the full path like "PIPELINES/user/file.yml" (without leading slash).
 *
 * @param filePath - The full path to the pipeline file, e.g., /PIPELINES/user/pipeline.yml
 * @returns A Result containing the file content as a Buffer, or an error.
 *
 * @example
 * ```typescript
 * const result = await pipelineFile_getByPath('/PIPELINES/user/config.yml');
 * if (result.ok) {
 *   const buffer: Buffer = result.value;
 *   const yamlContent = buffer.toString('utf-8');
 * }
 * ```
 */
export async function pipelineFile_getByPath(filePath: string): Promise<Result<Buffer>> {
  const client: Client | null = await chrisConnection.client_get();
  if (!client) {
    errorStack.stack_push("error", "Not connected to ChRIS. Cannot fetch pipeline file.");
    return Err();
  }

  // The API returns fname as the full path like "PIPELINES/sandip.samal/PHI_detection.yml"
  // So we need to match against the full path minus the leading slash
  const expectedFname: string = filePath.startsWith('/') ? filePath.substring(1) : filePath;

  try {
    // Filter server-side by fname; fall back to client-side filter on the returned items
    // in case the backend does not support fname as a query param.
    // listing-bound: a filter on the exact fname, so this asks for the one
    // file at a path rather than for a collection; the window only has to be
    // wider than a server that ignores the filter would answer with.
    const pipelineSourceFileListResult: PipelineSourceFileList | null =
      // listing-bound: filtered to one exact fname, so this asks for the file
      // at a path rather than for a collection; the window only has to exceed
      // what a server ignoring the filter would answer with.
      await client.getPipelineSourceFiles({ fname: expectedFname, limit: 1000 });

    if (pipelineSourceFileListResult === null) {
      errorStack.stack_push("error", `Failed to retrieve pipeline source file list.`);
      return Err();
    }

    const allItems: PipelineSourceFile[] = items_get(pipelineSourceFileListResult, SOURCE_FILE_SHAPE);

    // Filter by full fname path (API returns full path like "PIPELINES/user/file.yml")
    const matchingPipelineFiles: PipelineSourceFile[] = allItems.filter((item: PipelineSourceFile) => {
        const itemData: PipelineSourceFileData | null = itemData_get(item, SOURCE_FILE_DATA_SHAPE);
        return itemData?.fname === expectedFname;
    });

    if (matchingPipelineFiles.length === 0) {
      errorStack.stack_push("error", `Pipeline source file not found: ${filePath}`);
      return Err();
    }

    const pipelineSourceFile: PipelineSourceFile = matchingPipelineFiles[0]!;
    // Read through cumin's guarded request, never chrisapi's, which sends the token wherever CUBE's link points.
    const bytes: ArrayBuffer = await sdkFile_guard(client, pipelineSourceFile).getFileBlob();
    return Ok(Buffer.from(bytes));

  } catch (error: unknown) {
    const msg: string = error instanceof Error ? error.message : String(error);
    errorStack.stack_push("error", `Failed to fetch pipeline file for ${filePath}: ${msg}`);
    return Err();
  }
}

/**
 * Downloads a pipeline source file and returns it as a UTF-8 string.
 *
 * This is a convenience wrapper around `pipelineFile_getByPath()` that converts
 * the Buffer to a string. Suitable for YAML/text files.
 *
 * @param filePath - The full path to the pipeline file, e.g., /PIPELINES/user/pipeline.yml
 * @returns A Result containing the file content as a string, or an error.
 *
 * @example
 * ```typescript
 * const result = await pipelineFile_getTextByPath('/PIPELINES/user/config.yml');
 * if (result.ok) {
 *   const yamlContent: string = result.value;
 *   // Parse YAML content
 * }
 * ```
 */
export async function pipelineFile_getTextByPath(filePath: string): Promise<Result<string>> {
  const result: Result<Buffer> = await pipelineFile_getByPath(filePath);

  if (!result.ok) {
    return Err();
  }

  return Ok(result.value.toString('utf-8'));
}
