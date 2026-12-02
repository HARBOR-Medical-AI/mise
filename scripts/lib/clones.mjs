/**
 * @file Duplicated code, found by tokens: what the clone check
 * (`scripts/clone-check.mjs`) counts and lists.
 *
 * A file is read into tokens by TypeScript's parser, so comments, blank
 * lines and formatting never take part. Every identifier is one symbol,
 * so a copy whose names were changed is still a copy; keywords,
 * punctuation and literals keep their kind and text, so a copy with a
 * changed string or number is not.
 *
 * Two spans of tokens, in one file or in two, are a clone when they are
 * the same and reach `MIN_TOKENS` tokens or `MIN_LINES` code lines (lines
 * holding a token) in the smaller of the two. Each such span is as long
 * as it can be: found from windows of `SEED` tokens that hash alike,
 * checked token by token, and grown forward while both sides agree. Two
 * spans in one file never overlap: a run that repeats itself is a clone
 * of itself only as far as the next repetition starts. A span that is
 * mostly one pattern of `MAX_PERIOD` tokens or fewer repeated (an export
 * list, the members of a union: each `name,` alike once names are, with
 * at most a few other tokens among them) is a list, not a clone, however
 * long: when `LIST_SHARE` of its tokens or more repeat the one that short
 * a period before. Identical spans of one length make one clone class.
 *
 * What a workspace has duplicated is the number of its tokens inside any
 * span of any class, each token once however many classes it is in.
 *
 * @module
 */

import ts from 'typescript';

/** The fewest tokens that make a clone. */
export const MIN_TOKENS = 150;
/** The fewest code lines that make a clone, whatever its tokens. */
export const MIN_LINES = 30;
/** The longest pattern whose repeating is not a clone: a list of names (`id ,` again and again) is a list. */
export const MAX_PERIOD = 4;
/**
 * The share of a span's tokens that, repeating the one a short period before, makes it a list, not a clone.
 * Measured over the sources: the copies of code repeat 13 to 23 in a hundred; export lists and union members,
 * a few other tokens among them, 76 to 97.
 */
export const LIST_SHARE = 0.5;
/** The window that seeds a match: no more than the tokens of the smallest clone (at least one per code line). */
export const SEED = 30;

/** What every identifier is read as. */
const IDENTIFIER = 'id';
/** Tokens whose text is part of what they are. */
const LITERALS = new Set([
  ts.SyntaxKind.StringLiteral, ts.SyntaxKind.NumericLiteral, ts.SyntaxKind.BigIntLiteral, ts.SyntaxKind.RegularExpressionLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral, ts.SyntaxKind.TemplateHead, ts.SyntaxKind.TemplateMiddle, ts.SyntaxKind.TemplateTail,
]);

/**
 * Reads a file's tokens.
 *
 * @param {string} text - The file's text.
 * @param {string} file - Its name.
 * @param {Map<string, number>} symbols - Each token's key to its number, shared by every file read, added to here.
 * @returns {{ ids: number[], lines: number[] }} Each token's number, and the line it starts on.
 */
export function tokens_read(text, file, symbols) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const ids = [];
  const lines = [];
  const visit = (node) => {
    // A JSDoc comment is a node of the tree; it is a comment all the same.
    if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode) return;
    const children = node.getChildren(source);
    if (children.length > 0) {
      for (const child of children) visit(child);
      return;
    }
    if (node.kind === ts.SyntaxKind.EndOfFileToken || node.kind === ts.SyntaxKind.SyntaxList || node.getWidth(source) === 0) return;
    const key = node.kind === ts.SyntaxKind.Identifier || node.kind === ts.SyntaxKind.PrivateIdentifier ? IDENTIFIER
      : LITERALS.has(node.kind) ? `${node.kind}:${node.getText(source)}` : String(node.kind);
    let id = symbols.get(key);
    if (id === undefined) {
      id = symbols.size;
      symbols.set(key, id);
    }
    ids.push(id);
    lines.push(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1);
  };
  visit(source);
  return { ids, lines };
}

/** Two hashes of a window, each modulo a prime, put together in one safe integer. */
const P1 = 2147483647;
const B1 = 1048573;
const P2 = 4194301;
const B2 = 65521;

/**
 * Every window of `SEED` tokens, by its hash.
 *
 * @param {Array<{ ids: number[] }>} files - The files' tokens.
 * @returns {Map<number, number[]>} Each hash to where it starts: the file's index times 2^24, plus the token's.
 */
function windows_hash(files) {
  let pow1 = 1;
  let pow2 = 1;
  for (let at = 1; at < SEED; at++) { pow1 = (pow1 * B1) % P1; pow2 = (pow2 * B2) % P2; }
  const buckets = new Map();
  files.forEach(({ ids }, index) => {
    let h1 = 0;
    let h2 = 0;
    for (let at = 0; at < ids.length; at++) {
      if (at >= SEED) {
        h1 = (h1 - ((ids[at - SEED] + 1) * pow1) % P1 + P1) % P1;
        h2 = (h2 - ((ids[at - SEED] + 1) * pow2) % P2 + P2) % P2;
      }
      h1 = (h1 * B1 + ids[at] + 1) % P1;
      h2 = (h2 * B2 + ids[at] + 1) % P2;
      if (at < SEED - 1) continue;
      const key = h1 * 4194304 + h2;
      const where = index * 16777216 + (at - SEED + 1);
      const bucket = buckets.get(key);
      if (bucket === undefined) buckets.set(key, [where]); else bucket.push(where);
    }
  });
  return buckets;
}

/**
 * The code lines of a span: the lines that hold one of its tokens.
 *
 * @param {number[]} lines - The file's tokens' lines.
 * @param {number} start - The span's first token.
 * @param {number} length - Its tokens.
 * @returns {number} How many lines.
 */
function codeLines_count(lines, start, length) {
  let count = 0;
  for (let at = start; at < start + length; at++) if (at === start || lines[at] !== lines[at - 1]) count++;
  return count;
}

/**
 * How much of a span is one short pattern repeated: the most, over every period of `MAX_PERIOD` or fewer, of
 * its tokens that are the same as the one `period` before them.
 *
 * @param {number[]} ids - The file's tokens.
 * @param {number} start - The span's first token.
 * @param {number} length - Its tokens.
 * @returns {number} That share, from 0 to 1.
 */
export function span_repetition(ids, start, length) {
  let most = 0;
  for (let period = 1; period <= MAX_PERIOD && period < length; period++) {
    let same = 0;
    for (let at = start + period; at < start + length; at++) if (ids[at] === ids[at - period]) same++;
    most = Math.max(most, same / length);
  }
  return most;
}

/**
 * How far two spans agree, starting where they start; zero when they are not where a match starts.
 *
 * @param {{ ids: number[] }} one - The first span's file.
 * @param {number} a - The first span's start.
 * @param {{ ids: number[] }} other - The second span's file.
 * @param {number} b - The second span's start.
 * @param {boolean} sameFile - Whether the two are one file (then `a < b`, and the first stops where the second starts).
 * @returns {number} The tokens they share.
 */
function match_extend(one, a, other, b, sameFile) {
  // Only where a match starts: a pair that agrees on the token before it is inside a longer one.
  if (a > 0 && b > 0 && one.ids[a - 1] === other.ids[b - 1]) return 0;
  const limit = sameFile ? b - a : Infinity;
  let length = 0;
  while (a + length < one.ids.length && b + length < other.ids.length && length < limit && one.ids[a + length] === other.ids[b + length]) length++;
  return length;
}

/**
 * Finds the clones among files.
 *
 * @param {Array<{ file: string, ids: number[], lines: number[] }>} files - The files and their tokens.
 * @returns {Array<{ tokens: number, lines: number, occurrences: Array<{ file: string, start: number, first: number, last: number }> }>} Each class: its tokens, its code lines (the fewest of any occurrence), and where it is (its first token, first and last line), largest first.
 */
export function clones_find(files) {
  /** Each occurrence (`file:start:length`) to the occurrence that stands for its class. */
  const parent = new Map();
  const root_find = (key) => { while (parent.get(key) !== key) key = parent.get(key); return key; };
  const occurrence_add = (index, start, length) => { const key = `${index}:${start}:${length}`; if (!parent.has(key)) parent.set(key, key); return key; };
  for (const bucket of windows_hash(files).values()) {
    if (bucket.length < 2) continue;
    for (let i = 0; i < bucket.length; i++) {
      for (let j = i + 1; j < bucket.length; j++) {
        const fa = Math.floor(bucket[i] / 16777216);
        const fb = Math.floor(bucket[j] / 16777216);
        const a = bucket[i] % 16777216;
        const b = bucket[j] % 16777216;
        const length = match_extend(files[fa], a, files[fb], b, fa === fb);
        if (length < SEED || span_repetition(files[fa].ids, a, length) >= LIST_SHARE) continue;
        const lines = Math.min(codeLines_count(files[fa].lines, a, length), codeLines_count(files[fb].lines, b, length));
        if (length < MIN_TOKENS && lines < MIN_LINES) continue;
        const one = root_find(occurrence_add(fa, a, length));
        const other = root_find(occurrence_add(fb, b, length));
        if (one !== other) parent.set(other, one);
      }
    }
  }
  const classes = new Map();
  for (const key of parent.keys()) {
    const [index, start, length] = key.split(':').map(Number);
    const { file, lines } = files[index];
    const found = classes.get(root_find(key)) ?? { tokens: length, lines: Infinity, occurrences: [] };
    found.lines = Math.min(found.lines, codeLines_count(lines, start, length));
    found.occurrences.push({ file, start, first: lines[start], last: lines[start + length - 1] });
    classes.set(root_find(key), found);
  }
  const list = [...classes.values()];
  for (const one of list) one.occurrences.sort((x, y) => x.file.localeCompare(y.file) || x.start - y.start);
  return list.sort((x, y) => y.tokens - x.tokens || x.occurrences[0].file.localeCompare(y.occurrences[0].file) || x.occurrences[0].start - y.occurrences[0].start);
}

/**
 * The tokens each workspace has inside a clone, each token once.
 *
 * @param {Array<{ tokens: number, occurrences: Array<{ file: string, start: number }> }>} classes - What `clones_find` gave.
 * @param {(file: string) => string} workspace_of - A file's workspace.
 * @returns {Record<string, number>} Per workspace, its duplicated tokens; a workspace with none is left out.
 */
export function duplicated_count(classes, workspace_of) {
  const covered = new Map();
  for (const one of classes) {
    for (const { file, start } of one.occurrences) {
      const marks = covered.get(file) ?? new Set();
      for (let at = start; at < start + one.tokens; at++) marks.add(at);
      covered.set(file, marks);
    }
  }
  const counts = {};
  for (const [file, marks] of covered) {
    const workspace = workspace_of(file);
    counts[workspace] = (counts[workspace] ?? 0) + marks.size;
  }
  return counts;
}
