/**
 * @file What a count ratchet does around its judging: writes its baseline
 * whole, claims it for one writer at a time, and reads which lines a
 * change added or changed.
 *
 * Shared by the lint ratchet (`scripts/eslint-ratchet.mjs`, both its
 * baselines) and the clone check (`scripts/clone-check.mjs`).
 *
 * @module
 */

import { execFileSync } from 'node:child_process';
import { linkSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';

/**
 * Writes a baseline whole or not at all: to a file beside it, then moved into its place.
 *
 * @param {string} baselinePath - The baseline's path.
 * @param {string} text - What to write.
 */
export function baseline_put(baselinePath, text) {
  // A scratch file of this process's own: no other writer's is ever moved into place by this one.
  const beside = `${baselinePath}.writing.${process.pid}`;
  writeFileSync(beside, text);
  renameSync(beside, baselinePath);
}

/**
 * Claims a baseline for writing, for the rest of this process: one writer at a time reads it, works out
 * what to write and writes it, so two runs lowering different workspaces cannot each write over the other's
 * change.
 *
 * The claim is a file beside the baseline that holds the claimant's process id. It is made whole or not at
 * all: written under a name of this process's own, then linked to the claim's name, which fails if the
 * claim is there. So a claim is never seen empty or half-written, and there is no moment in which two runs
 * each believe they made it. A claim that is there is never taken over, by anyone: a run that finds one
 * writes nothing. If its holder is still running, it says to run again; if not (a run that was killed), it
 * says so and names the file to remove, which is a person's to do after looking. The claim is let go when
 * this process ends, and only if it is still this process's.
 *
 * @param {string} baselinePath - The baseline's path.
 * @param {string} baselineName - The baseline as the words name it (from the repository's root).
 * @returns {string | null} Null when the claim is this process's; otherwise why not.
 */
export function writer_claim(baselinePath, baselineName) {
  const claim = `${baselinePath}.lock`;
  const mine = `${claim}.${process.pid}`;
  try {
    writeFileSync(mine, String(process.pid));
    try {
      linkSync(mine, claim);
    } finally {
      unlinkSync(mine);
    }
  } catch (error) {
    if (error.code !== 'EEXIST') return `the baseline could not be claimed for writing: ${error.message}`;
    let said = '';
    try { said = readFileSync(claim, 'utf8').trim(); } catch { /* gone again already: the next run will find it free */ }
    const holder = /^[0-9]+$/.test(said) ? Number(said) : null;
    let running = false;
    if (holder !== null) { try { process.kill(holder, 0); running = true; } catch (probe) { running = probe.code === 'EPERM'; } }
    if (running) return `another run is writing ${baselineName} (process ${holder}): nothing was written by this one; run it again`;
    return `${baselineName}.lock is there and nothing was written: it was left by a run that is no longer running${holder === null ? '' : ` (process ${holder})`}. Look that no ratchet is running, remove that file, and run again`;
  }
  process.on('exit', () => {
    // Let go only of a claim that is still this process's.
    try { if (readFileSync(claim, 'utf8').trim() === String(process.pid)) unlinkSync(claim); } catch { /* already gone */ }
  });
  return null;
}

/**
 * The lines this change added or changed in the files it touched, so that findings can be shown with the
 * likeliest new ones first. Each file is asked about by itself, so no path is ever read out of git's
 * printing of one.
 *
 * @param {{ sha: string } | null} base - The base commit; null when it is not known.
 * @param {string} root - The repository.
 * @returns {Map<string, { all: boolean, lines: Set<number> }> | null} For each file that differs from the base, its added and changed lines (`all` for a file git does not track yet); null when the base is not known.
 */
export function changed_read(base, root) {
  if (base === null) return null;
  const run = (gitArgs) => execFileSync('git', gitArgs, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024 });
  const changed = new Map();
  try {
    for (const path of run(['ls-files', '--others', '--exclude-standard', '-z']).split('\0')) if (path !== '') changed.set(path, { all: true, lines: new Set() });
    for (const path of run(['diff', '--name-only', '-z', '--diff-filter=d', base.sha, '--']).split('\0')) {
      if (path === '' || changed.has(path)) continue;
      const lines = new Set();
      // No context lines: each hunk's header names exactly the lines that are new in this tree.
      for (const line of run(['diff', '--unified=0', '--no-color', '--no-ext-diff', base.sha, '--', path]).split('\n')) {
        const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
        if (hunk === null) continue;
        const first = Number(hunk[1]);
        const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
        for (let at = first; at < first + count; at++) lines.add(at);
      }
      changed.set(path, { all: false, lines });
    }
  } catch {
    return null;
  }
  return changed;
}

/**
 * Whether a change added or changed any line of a span of a file.
 *
 * @param {Map<string, { all: boolean, lines: Set<number> }> | null} changed - What `changed_read` gave.
 * @param {string} file - The file, from the repository's root.
 * @param {number} first - The span's first line.
 * @param {number} last - The span's last line.
 * @returns {boolean} True when the file is new or a changed line falls in the span.
 */
export function span_touched(changed, file, first, last) {
  const lines = changed?.get(file);
  if (lines === undefined) return false;
  if (lines.all) return true;
  for (const line of lines.lines) if (line >= first && line <= last) return true;
  return false;
}
