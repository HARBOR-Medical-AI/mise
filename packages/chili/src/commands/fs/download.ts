/**
 * @file Download command: chili's CLI shape over salsa's download.
 *
 * Planning, placing and writing live in salsa (every local place from fond, every byte through fond's owner-only
 * writer). chili keeps its exported functions and types for its callers, resolves its own CLI paths, and supplies
 * its default question and notices.
 *
 * @module
 */
import chalk from "chalk";

import { download_many, download_one, type DownloadOptions, type DownloadProgressEvent, type DownloadSummary } from "@fnndsc/salsa";
import { chiliLog } from "../../screen/output.js";
import { prompt_confirmOrThrow } from "../../utils/input_format.js";
import { path_resolveChrisFs } from "../../utils/cli.js";
import { bytes_format } from "./upload.js";

export { bytes_format };
export type { DownloadOptions, DownloadProgressEvent, DownloadSummary };

/**
 * The options with chili's defaults where the caller gave none: the terminal's own question, and notices on
 * chili's log.
 *
 * @param options - The caller's options.
 * @returns The options to run with.
 */
function options_complete(options: DownloadOptions): DownloadOptions {
  return {
    ...options,
    confirm: options.confirm ?? ((message: string): Promise<void> => prompt_confirmOrThrow(message)),
    onNotice: options.onNotice ?? ((message: string, channel: "status" | "err"): void => {
      chiliLog(channel === "err" ? chalk.red(message) : chalk.cyan(message));
    }),
  };
}

/**
 * Downloads a ChRIS file or folder (a trailing `/` merges a folder's contents) to a local path.
 *
 * @param chrisPath - Remote ChRIS path (file or directory), as the CLI takes it.
 * @param localPath - Local filesystem path.
 * @param options - Download options.
 * @returns The download summary.
 */
export async function files_downloadWithProgress(
  chrisPath: string,
  localPath: string,
  options: DownloadOptions = {}
): Promise<DownloadSummary> {
  const resolvedChris: string = await path_resolveChrisFs(chrisPath, {});
  return download_one(resolvedChris, localPath, options_complete(options));
}

/**
 * Downloads multiple exact CFS paths into one host-local directory.
 *
 * @param sources - Exact CFS files or directories selected by the shell.
 * @param localDirectory - Host-local directory receiving all matched sources.
 * @param options - Download options and an optional aggregate progress callback.
 * @returns Aggregate transfer statistics for all supplied sources.
 * @throws If no sources are provided or the local target is not a directory.
 */
export async function files_downloadManyWithProgress(
  sources: readonly string[],
  localDirectory: string,
  options: DownloadOptions = {},
): Promise<DownloadSummary> {
  const resolved: string[] = [];
  for (const source of sources) resolved.push(await path_resolveChrisFs(source, {}));
  return download_many(resolved, localDirectory, options_complete(options));
}
