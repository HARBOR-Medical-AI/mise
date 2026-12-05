/**
 * @file Upload command implementation.
 * @module
 */
import fs from "fs";
import path from "path";

import chalk from "chalk";
import { glob } from "glob";

import { TRANSFER_JOBS_DEFAULT, transferPool_run, type TransferPoolResult, type TransferSettled } from "@fnndsc/cumin";
import { files_uploadPath, uploadPlan_make, type UploadPlan } from "@fnndsc/salsa";
import { chiliLog } from "../../screen/output.js";
import { prompt_confirmOrThrow } from "../../utils/input_format.js";
import { path_resolveChrisFs } from "../../utils/cli.js";

/**
 * File information for upload tracking.
 */
export interface UploadFileInfo {
  hostPath: string;
  chrisPath: string;
  size: number;
}

/**
 * Upload summary statistics.
 */
export interface UploadSummary {
  startTime: number;
  endTime: number;
  totalFiles: number;
  transferredCount: number;
  failedCount: number;
  transferSize: number;
  duration: number;
  speed: number;
  actualTargetPath: string; // The actual path where files were uploaded
  /** The local paths that failed after their retry, in the order they ended. */
  failedPaths: string[];
  /** Files a cancel left unuploaded. */
  cancelledCount: number;
}

/** Upload progress fact emitted to callers that want to render progress. */
export interface UploadProgressEvent {
  operation: "upload";
  kind: "transfer";
  phase: "scanning" | "transferring" | "complete" | "failed";
  label?: string;
  current?: number;
  total?: number;
  percent?: number;
  unit?: "files";
  status?: "running" | "done" | "error";
}

/** Options for upload execution. */
export interface UploadOptions {
  force?: boolean;
  /** Whether the host-local source word contained unquoted glob syntax. */
  expandLocalGlob?: boolean;
  /** Confirms replacement of an existing upload directory target. */
  confirm?: (message: string) => Promise<void>;
  /** Reports a live transfer notice on the caller's chosen output channel. */
  onNotice?: (message: string, channel: "status" | "err") => void;
  onProgress?: (event: UploadProgressEvent) => void;
  /** How many files move at once; the transfer pool's default when absent. */
  jobs?: number;
  /** The line's abort signal: a cancel starts no more files. */
  signal?: AbortSignal;
}

/**
 * Emits a live upload notice through the caller's output boundary.
 *
 * @param options - Upload options that may own live presentation.
 * @param message - Unstyled user-facing notice.
 * @param channel - Semantic output channel for the notice.
 * @returns Nothing.
 */
function uploadNotice_emit(
  options: UploadOptions,
  message: string,
  channel: "status" | "err",
): void {
  if (options.onNotice) {
    options.onNotice(message, channel);
    return;
  }
  const styled: string = channel === "err" ? chalk.red(message) : chalk.cyan(message);
  chiliLog(styled);
}

/**
 * Formats bytes into human-readable format.
 * @param bytes - Number of bytes.
 * @returns Formatted string (e.g., "1.23 MB").
 */
export function bytes_format(bytes: number): string {
  if (bytes === 0) return "0 B";
  const k: number = 1024;
  const sizes: string[] = ["B", "KB", "MB", "GB", "TB"];
  const i: number = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
}

/**
 * Formats seconds into a human-friendly ETA string.
 * @param seconds - Remaining seconds.
 */
export function eta_format(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return "--";
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const hrs: number = Math.floor(seconds / 3600);
  const mins: number = Math.floor((seconds % 3600) / 60);
  const secs: number = Math.floor(seconds % 60);
  if (hrs > 0) {
    return `${hrs}h ${mins}m ${secs}s`;
  }
  return `${mins}m ${secs}s`;
}

/**
 * Expands one host-local source path or glob pattern.
 *
 * An exact existing path takes precedence over pattern interpretation so a
 * literal filename containing glob metacharacters remains addressable.
 *
 * @param localPattern - The local filesystem path or glob pattern.
 * @returns Matching host-local paths in deterministic order.
 * @throws If the exact path cannot be read or the pattern has no matches.
 */
async function localPaths_expand(localPattern: string, expandLocalGlob: boolean): Promise<string[]> {
  try {
    await fs.promises.stat(localPattern);
    return [localPattern];
  } catch (error: unknown) {
    const isNotFound: boolean = typeof error === 'object'
      && error !== null
      && 'code' in error
      && error.code === 'ENOENT';
    if (!isNotFound) {
      throw error;
    }
  }

  if (!expandLocalGlob) {
    throw new Error(`No local file exists at '${localPattern}'`);
  }

  const matches: string[] = await glob(localPattern, { dot: false });

  if (matches.length === 0) {
    throw new Error(`No local files matched '${localPattern}'`);
  }

  return matches.sort();
}

/**
 * Recursively scans local files and directories for upload.
 * @param localPaths - The local filesystem paths to scan.
 * @param remotePath - The target ChRIS path.
 * @returns Array of UploadFileInfo objects.
 */
async function localFiles_scan(localPaths: readonly string[], remotePath: string): Promise<UploadFileInfo[]> {
  const files: UploadFileInfo[] = [];

  async function walkDir(currentLocal: string, currentRemote: string): Promise<void> {
    const entries: fs.Dirent<string>[] = await fs.promises.readdir(currentLocal, { withFileTypes: true });

    for (const entry of entries) {
      const localFilePath: string = path.join(currentLocal, entry.name);
      const remoteFilePath: string = currentRemote.endsWith('/')
        ? currentRemote + entry.name
        : currentRemote + '/' + entry.name;

      if (entry.isDirectory()) {
        await walkDir(localFilePath, remoteFilePath);
      } else {
        const stats: fs.Stats = await fs.promises.stat(localFilePath);
        files.push({
          hostPath: localFilePath,
          chrisPath: remoteFilePath,
          size: stats.size,
        });
      }
    }
  }

  for (const localPath of localPaths) {
    const stats: fs.Stats = await fs.promises.stat(localPath);
    if (stats.isDirectory()) {
      await walkDir(localPath, directoryTarget_derive(localPath, remotePath));
    } else {
      const filename: string = path.basename(localPath);
      const targetPath: string = remotePath.endsWith('/')
        ? remotePath + filename
        : remotePath + '/' + filename;
      files.push({
        hostPath: localPath,
        chrisPath: targetPath,
        size: stats.size,
      });
    }
  }

  return files;
}

/**
 * Uploads one scanned file to its ChRIS path, through salsa's proved store.
 *
 * @param file - The local file and its ChRIS path.
 * @param plan - The upload's plan (salsa's `uploadPlan_make`).
 * @returns The bytes sent.
 * @throws {Error} When the store did not take it, with its reasons, so the
 *   transfer pool tries it again and then names it.
 */
async function uploadFile_send(file: UploadFileInfo, plan: UploadPlan): Promise<number> {
  const fileContent: NonSharedBuffer = await fs.promises.readFile(file.hostPath);
  await plan.file_store(file.chrisPath, new Blob([new Uint8Array(fileContent)]));
  return fileContent.length;
}

/**
 * Where one folder on this machine lands in ChRIS.
 *
 * One answer, used by the scan, by the check before sending and by the
 * summary, so the place that is asked about is the place that is written.
 * A folder keeps its own name under the destination, as `cp -r` does. The
 * folder written as `.` (or `some/where/.`) has no name of its own to keep:
 * its contents go into the destination itself, as `cp -r . dest` puts them.
 * One written as `..` is known by the name it has on disk.
 *
 * @param localPath - The folder as the operator wrote it.
 * @param remotePath - The resolved ChRIS destination.
 * @returns The ChRIS path the folder's contents go under, with no `.` or
 *   `..` segment in it.
 */
function directoryTarget_derive(localPath: string, remotePath: string): string {
  const written: string = path.basename(localPath);
  if (written === '.') return remotePath.length > 1 && remotePath.endsWith('/') ? remotePath.slice(0, -1) : remotePath;
  const name: string = written === '..' ? path.basename(path.resolve(localPath)) : written;
  return remotePath.endsWith('/') ? remotePath + name : `${remotePath}/${name}`;
}

/**
 * Where each folder among the sources lands in ChRIS.
 *
 * A file goes into the destination and has no target folder of its own.
 *
 * @param localPaths - The sources on this machine, files and folders.
 * @param remotePath - The resolved ChRIS destination.
 * @returns The ChRIS path of each folder source, in the order given. Empty
 *   when no source is a folder.
 */
async function directoryTargets_derive(localPaths: readonly string[], remotePath: string): Promise<string[]> {
  const targets: string[] = [];
  for (const localPath of localPaths) {
    if (!(await fs.promises.stat(localPath)).isDirectory()) continue;
    targets.push(directoryTarget_derive(localPath, remotePath));
  }
  return targets;
}

/**
 * Resolves the upload progress percent for `current` of `total` files.
 *
 * @param current - Count of settled files.
 * @param total - Total file count.
 * @returns Percentage between 0 and 100.
 */
function uploadPercent_compute(current: number, total: number): number {
  return total === 0 ? 100 : (current / total) * 100;
}

/**
 * Resolves the terminal phase and status for `summary`.
 *
 * @param summary - Completed upload summary.
 * @returns The phase (`complete` or `failed`) and status (`done` or `error`).
 */
function uploadCompletionState_resolve(
  summary: UploadSummary,
): { /** Terminal upload phase. */ phase: "complete" | "failed"; /** Terminal upload status. */ status: "done" | "error" } {
  const succeeded: boolean = summary.failedCount === 0 && summary.cancelledCount === 0;
  return {
    phase: succeeded ? "complete" : "failed",
    status: succeeded ? "done" : "error",
  };
}

/**
 * Updates `summary` when one file settles in the transfer pool.
 *
 * @param settled - Transfer pool item settlement outcome.
 * @param summary - Mutable upload summary.
 * @param options - Upload options.
 */
function uploadFile_settle(
  settled: TransferSettled<UploadFileInfo, number>,
  summary: UploadSummary,
  options: UploadOptions,
): void {
  if (settled.ok) {
    summary.transferredCount++;
    summary.transferSize += settled.value;
  } else {
    summary.failedCount++;
    summary.failedPaths.push(settled.item.hostPath);
    uploadNotice_emit(options, `Error uploading ${settled.item.hostPath}: ${settled.reason}`, "err");
  }
}

/**
 * Resolves the folder-merge confirmation callback for `options`.
 *
 * @param options - Upload options.
 * @returns The confirmation callback, or null when forced.
 */
function uploadConfirm_resolve(options: UploadOptions): ((message: string) => Promise<void>) | null {
  return options.force ? null : (options.confirm ?? prompt_confirmOrThrow);
}

/**
 * Uploads files or directories with progress tracking.
 *
 * @param localPath - Local path (file or directory) or a host-local glob.
 * @param remotePath - Remote ChRIS path.
 * @param options - Upload options, including an optional progress callback.
 * @returns Promise<UploadSummary> with upload statistics.
 * @throws {Error} Before anything is sent, when there is no connection, or
 *   a folder's place in ChRIS could not be checked, is held by a file or a
 *   link, or the operator declined to merge into it (salsa's `uploadPlan_make`).
 */
export async function files_uploadWithProgress(
  localPath: string,
  remotePath: string,
  options: UploadOptions = {}
): Promise<UploadSummary> {
  const resolvedRemote: string = await path_resolveChrisFs(remotePath, {});
  const localPaths: string[] = await localPaths_expand(localPath, options.expandLocalGlob ?? true);

  // Scan files
  uploadNotice_emit(options, "Scanning files to upload...", "status");
  options.onProgress?.({
    operation: "upload",
    kind: "transfer",
    phase: "scanning",
    label: "Scanning files to upload",
    status: "running",
  });
  const fileList: UploadFileInfo[] = await localFiles_scan(localPaths, resolvedRemote);

  // Determine actual target path (where files will be uploaded)
  let actualTarget: string = resolvedRemote;
  if (localPaths.length === 1) {
    const stats: fs.Stats = await fs.promises.stat(localPaths[0]);
    if (stats.isDirectory()) {
      actualTarget = directoryTarget_derive(localPaths[0], resolvedRemote);
    }
  }

  // Asked and settled before the first file is sent: a "no" at the second
  // of two folders must not leave the first already uploaded.
  const directoryTargets: string[] = await directoryTargets_derive(localPaths, resolvedRemote);
  const plan: UploadPlan = await uploadPlan_make(directoryTargets, uploadConfirm_resolve(options));

  // Upload files
  const summary: UploadSummary = {
    startTime: Date.now(),
    endTime: 0,
    totalFiles: fileList.length,
    transferredCount: 0,
    failedCount: 0,
    transferSize: 0,
    duration: 0,
    speed: 0,
    actualTargetPath: actualTarget,
    failedPaths: [],
    cancelledCount: 0,
  };

  options.onProgress?.({
    operation: "upload",
    kind: "transfer",
    phase: "transferring",
    label: "Uploading files",
    current: 0,
    total: fileList.length,
    percent: uploadPercent_compute(0, fileList.length),
    unit: "files",
    status: "running",
  });

  let settledCount: number = 0;
  const result: TransferPoolResult<UploadFileInfo, number> = await transferPool_run(
    fileList,
    (file: UploadFileInfo): Promise<number> => uploadFile_send(file, plan),
    {
      jobs: options.jobs ?? TRANSFER_JOBS_DEFAULT,
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      onSettled: (settled: TransferSettled<UploadFileInfo, number>): void => {
        settledCount++;
        uploadFile_settle(settled, summary, options);
        options.onProgress?.({
          operation: "upload",
          kind: "transfer",
          phase: "transferring",
          label: "Uploading files",
          current: settledCount,
          total: fileList.length,
          percent: uploadPercent_compute(settledCount, fileList.length),
          unit: "files",
          status: "running",
        });
      },
    },
  );
  summary.cancelledCount = result.cancelled.length;
  summary.endTime = Date.now();
  summary.duration = (summary.endTime - summary.startTime) / 1000; // seconds
  summary.speed = summary.transferSize / summary.duration; // bytes per second

  const completion = uploadCompletionState_resolve(summary);
  options.onProgress?.({
    operation: "upload",
    kind: "transfer",
    phase: completion.phase,
    label: "Upload complete",
    current: summary.transferredCount,
    total: summary.totalFiles,
    percent: uploadPercent_compute(summary.transferredCount, summary.totalFiles),
    unit: "files",
    status: completion.status,
  });

  return summary;
}

/**
 * Uploads a local file or directory to ChRIS.
 *
 * @param localPath - Local path.
 * @param remotePath - Remote ChRIS path.
 * @returns Promise<boolean> true if successful.
 */
export async function files_upload(localPath: string, remotePath: string): Promise<boolean> {
  const resolvedRemote: string = await path_resolveChrisFs(remotePath, {});
  const localPaths: string[] = await localPaths_expand(localPath, true);

  for (const matchedPath of localPaths) {
    if (!await files_uploadPath(matchedPath, resolvedRemote)) {
      return false;
    }
  }

  return true;
}
