/**
 * @file `dcm` — DICOM as the kernel sees it: a folder as a series, a file or
 * folder as tags.
 *
 *   dcm series <folder>                     what this folder is as a series
 *   dcm tags <file|folder> [--all] [--filter <text>]
 *
 * One parser in salsa answers both; this command renders the text a terminal
 * reads and carries the typed model a surface draws (`dicom.series`,
 * `dicom.tags`). Identifying tags are flagged on the model and shown here in
 * full — the terminal is the operator's own screen; a shared surface redacts
 * by the flag.
 *
 * A folder's tags are read from every file up to a cap, then from an even
 * sample; the rendered text always says how many were read of how many
 * there are, and which could not be read. Long values are shortened on
 * screen and say by how much; the model carries them whole.
 *
 * Declared in one record (`dcmCommand`): two subcommands, each a path
 * operand that globs to one path.
 *
 * @module
 */
import type { Result } from '@fnndsc/fond';
import { DICOM_MODEL_KINDS, DICOM_TAG_GROUPS, type DicomSeriesModel, type DicomTagsModel, type CommandEnvelope, envelope_ok, envelope_error, bytes_format } from '@fnndsc/menu';
import {
  context_getSingle,
  dicomSeries_summarize,
  dicomFolder_list,
  dicomHeader_get,
  dicomFiles_sample,
  dicomTags_summarize,
  type DicomSeriesSummary,
  type DicomFolderListing,
  type DicomTagSet,
  type DicomTag,
  type DicomTagsSummary,
  type DicomVaryingTag,
  type DicomTagGroup,
} from '@fnndsc/salsa';
import chalk from 'chalk';

import { commandCancellation_enable, commandCancellation_signalGet } from '../../core/cancellation.js';
import { command_declare, type CommandArguments, type CommandGrammar } from '../../core/commandDeclaration.js';
import { exitCode_set } from '../../core/handlerRun.js';
import { storePath_resolve } from '../utils.js';

/** The most files a folder's tags are read from before sampling evenly. */
export const DCM_TAGS_FILE_CAP: number = 512;

/** On-screen values longer than this are shortened and say so. */
const VALUE_SCREEN_LIMIT: number = 64;

/** Groups a tag listing hides unless asked with `--all`. */
const HIDDEN_GROUPS: ReadonlySet<DicomTagGroup> = new Set<DicomTagGroup>(['meta', 'private']);

/** Rendering choices for a tag listing. */
interface TagsRenderOptions {
  all: boolean;
  filter: string | undefined;
}

/** What a `dcm` line may hold. */
const DCM_GRAMMAR = {
  subcommands: {
    series: {
      summary: 'The folder as a series (one header read, order from file names)',
      operands: [{ name: 'folder', kind: 'cfsPath', glob: true, summary: 'The series folder' }],
    },
    tags: {
      summary: 'Every tag of a file; constant versus varying across a folder',
      operands: [{ name: 'path', kind: 'cfsPath', glob: true, summary: 'A DICOM file, or a folder of them' }],
      options: {
        all: { long: 'all', summary: 'Show meta and private groups too' },
        filter: { long: 'filter', summary: 'Only tags whose tag, name, value or decoding contains <text>', value: { name: 'text', kind: 'word' } },
      },
    },
  },
} as const satisfies CommandGrammar;

/**
 * Runs `dcm series` or `dcm tags`.
 *
 * @param args - The line, parsed.
 * @returns An envelope with the rendered text and the typed model.
 */
async function dcm_run(args: CommandArguments<typeof DCM_GRAMMAR>): Promise<CommandEnvelope> {
  if (args.subcommand === 'series') return dcmSeries_handle(args.operands.folder);
  return dcmTags_handle(args.operands.path, { all: args.options.all, filter: args.options.filter });
}

/**
 * `dcm <series <folder> | tags [--all] [--filter <text>] <path>>`: the declaration.
 *
 * @example
 * ```ts
 * commands_register({ declarations: [dcmCommand] }, 'backend');
 * ```
 */
export const dcmCommand = command_declare({
  name: 'dcm',
  grammar: DCM_GRAMMAR,
  help: {
    summary: 'DICOM as the kernel sees it: a folder as a series, a file or folder as tags',
    description: 'Read DICOM without leaving the session. `dcm series` answers what a folder is as a series: '
      + 'identity, modality, instance count, stack order, geometry, transfer syntax, bytes, and any '
      + 'annotations saved for its UID. `dcm tags` lists every element of a file, or what a folder\'s '
      + 'files share against what changes across them. Identifying tags are marked PHI and shown; '
      + 'a shared surface redacts them by that mark. A folder\'s tags are read from every file up to '
      + `${DCM_TAGS_FILE_CAP}, then from an even sample; the listing says how many were read of how many there are.`,
    category: 'Imaging',
    examples: [
      'dcm series .                                  # This folder as a series',
      'dcm series /SERVICES/PACS/PACSDCM/patient/study/00005-T1-abcdef0',
      'dcm tags 0001-1.2.840.113619.2.55.3.1.dcm      # One file, grouped by module',
      'dcm tags . --filter Position                   # Position tags across the folder',
      'dcm tags . --all                               # Meta and private groups included',
    ],
  },
  // Reading a series' listing and header, or a file's tags, changes nothing
  // of the session: `dcm` answers with a model.
  holds: [],
  handler: dcm_run,
});

/**
 * `dcm series <folder>`: the folder as a series.
 *
 * A path can name a file three times over: the logical place a listing shows
 * it (`/home/me/feeds/feed_42/pl-dircopy_1/data/...`), the projection the
 * graph gives for the same place (`/proc/jobs/feed_42/pl-dircopy_1/data/...`),
 * and the file CUBE stores. A `pl-dircopy` of a PACS pull is the case where
 * all three differ: its output folder is a LINK, and the DICOM under it is
 * stored beneath `/SERVICES/PACS`. So the folder is read where the store
 * keeps it (`storePath_resolve`), as every reader reads; a path that
 * resolves no further stands as it was and refuses by its own name.
 *
 * @param target - The folder, as the line named it.
 * @returns The series' text and model, or the refusal.
 */
async function dcmSeries_handle(target: string): Promise<CommandEnvelope> {
  // A stop is honoured between the reads; one already on its way to CUBE
  // runs to its answer, which is then dropped.
  commandCancellation_enable();
  const signal: AbortSignal | undefined = commandCancellation_signalGet();
  // Read afresh at each step: the signal changes while a read is awaited.
  const stop_isAsked = (): boolean => signal?.aborted === true;
  const stopped = (): CommandEnvelope => envelope_error('', undefined, 'dcm series: stopped\n');
  const folder: string = await storePath_resolve(target);
  if (stop_isAsked()) return stopped();
  const annotationRoot: string | undefined = await annotationRoot_get();
  const summary: Result<DicomSeriesSummary> = await dicomSeries_summarize(folder, annotationRoot !== undefined ? { annotationRoot } : {});
  if (stop_isAsked()) return stopped();
  if (!summary.ok) {
    exitCode_set(1);
    return envelope_error('', undefined, `${chalk.red(`dcm series: ${folder}: not a readable DICOM folder`)}\n`);
  }
  const model: DicomSeriesModel = summary.value;
  return envelope_ok(series_render(model), { kind: DICOM_MODEL_KINDS.series, data: model });
}

/**
 * Where the session's annotations live: `/home/<user>/annotations`.
 */
async function annotationRoot_get(): Promise<string | undefined> {
  const user: string | null = (await context_getSingle()).user;
  return user === null ? undefined : `/home/${user}/annotations`;
}

/**
 * `dcm tags <file|folder> [--all] [--filter <text>]`.
 *
 * @param target - The file or folder, as the line named it.
 * @param options - Whether hidden groups show, and the filter.
 * @returns The tags' text and model, or the refusal.
 */
async function dcmTags_handle(target: string, options: TagsRenderOptions): Promise<CommandEnvelope> {
  const resolved: string = await storePath_resolve(target);
  const model: Result<DicomTagsModel> = await tagsModel_read(resolved);
  if (!model.ok) {
    exitCode_set(1);
    return envelope_error('', undefined, `${chalk.red(`dcm tags: ${resolved}: not a readable DICOM file or folder`)}\n`);
  }
  return envelope_ok(tags_render(model.value, options), { kind: DICOM_MODEL_KINDS.tags, data: model.value });
}

/**
 * Reads a path's tags, whether it names one file or a folder of them.
 *
 * Shared with `expect`, which asserts on tag values: an assertion must read
 * the header exactly the way the readout does, or a manifest could pass
 * against a file the operator is shown differently.
 *
 * The path is read where the store keeps it (`storePath_resolve`); a path
 * already resolved resolves to itself.
 *
 * @param target - The file or folder, absolute or as the session means it.
 * @returns The tags model, or a refusal when the path holds no readable DICOM.
 */
export async function tagsModel_read(target: string): Promise<Result<DicomTagsModel>> {
  const resolved: string = await storePath_resolve(target);
  return /\.dcm$/i.test(resolved) ? await fileTags_model(resolved) : await folderTags_model(resolved);
}

/**
 * One file's tags as the model.
 */
async function fileTags_model(path: string): Promise<Result<DicomTagsModel>> {
  const header: Result<DicomTagSet> = await dicomHeader_get(path);
  if (!header.ok) return { ok: false };
  return {
    ok: true,
    value: { path, subject: 'file', read: 1, of: 1, refused: [], constant: header.value.tags, varying: [] },
  };
}

/**
 * A folder's tags as the model: every file up to the cap, then an even sample.
 */
async function folderTags_model(folder: string): Promise<Result<DicomTagsModel>> {
  const listed: Result<DicomFolderListing> = await dicomFolder_list(folder);
  if (!listed.ok || listed.value.files.length === 0) return { ok: false };
  const chosen: string[] = dicomFiles_sample(listed.value.files, DCM_TAGS_FILE_CAP).map((file): string => file.path);
  const read: Array<{ path: string; tags: DicomTagSet }> = [];
  const refused: string[] = [];
  for (const path of chosen) {
    const header: Result<DicomTagSet> = await dicomHeader_get(path);
    if (header.ok) read.push({ path, tags: header.value });
    else refused.push(path);
  }
  if (read.length === 0) return { ok: false };
  const summary: DicomTagsSummary = dicomTags_summarize(read);
  return {
    ok: true,
    value: {
      path: folder,
      subject: 'folder',
      read: read.length,
      of: listed.value.files.length,
      refused,
      constant: summary.constant,
      varying: summary.varying,
    },
  };
}

/**
 * Renders the series summary.
 */
export function series_render(model: DicomSeriesModel): string {
  const rows: Array<[string, string]> = [];
  rows.push(['UID', model.seriesInstanceUID ?? chalk.gray('none')]);
  if (model.studyInstanceUID !== undefined) rows.push(['STUDY', model.studyInstanceUID]);
  rows.push(['MODALITY', model.modality]);
  rows.push(['DESCRIPTION', model.seriesDescription === '' ? chalk.gray('none') : model.seriesDescription]);
  if (model.seriesNumber !== undefined) rows.push(['NUMBER', String(model.seriesNumber)]);
  const frames: string = model.frames > 1 ? `  ${model.frames} frames each` : '';
  rows.push(['INSTANCES', `${model.instances}${frames}  ${chalk.gray(`order: ${model.order}`)}`]);
  if (model.geometry !== undefined) {
    const g: DicomSeriesModel['geometry'] = model.geometry;
    const parts: string[] = [`${g.rows} x ${g.columns}`];
    if (g.pixelSpacing !== undefined) parts.push(`${g.pixelSpacing[0]} x ${g.pixelSpacing[1]} mm`);
    if (g.sliceThickness !== undefined) parts.push(`${g.sliceThickness} mm thick`);
    if (g.spacingBetweenSlices !== undefined) parts.push(`${g.spacingBetweenSlices} mm apart`);
    rows.push(['GEOMETRY', parts.join(', ')]);
  }
  if (model.transferSyntax !== undefined) {
    rows.push(['SYNTAX', model.transferSyntax.name ?? chalk.yellow(`unknown ${model.transferSyntax.uid}`)]);
  }
  rows.push(['BYTES', bytes_format(model.bytes)]);
  rows.push(['HEADER', chalk.gray(model.header)]);
  rows.push(['ANNOTATIONS', model.annotations.length === 0 ? chalk.gray('none') : model.annotations.join('\n' + ' '.repeat(16))]);
  const lines: string[] = [`${chalk.bold('SERIES')}  ${model.path}`];
  for (const [label, value] of rows) lines.push(`  ${chalk.cyan(label.padEnd(12))} ${value}`);
  return lines.join('\n') + '\n';
}

/**
 * Renders the top header and any refused-file summary line for a DICOM tags model.
 *
 * @param model - The DICOM tags model.
 * @returns The header lines.
 */
function tagsHeader_render(model: DicomTagsModel): string[] {
  const lines: string[] = [];
  const count: string = model.subject === 'file' ? '' : model.read === model.of ? `  ${model.read} files` : `  ${chalk.yellow(`${model.read} of ${model.of} files, sampled evenly`)}`;
  lines.push(`${chalk.bold('TAGS')}  ${model.path}${count}`);
  if (model.refused.length > 0) {
    lines.push(`  ${chalk.red(`REFUSED ${model.refused.length}`)}  ${model.refused.slice(0, 3).join(', ')}${model.refused.length > 3 ? ', …' : ''}`);
  }
  return lines;
}

/**
 * Renders the constant tag groups section.
 *
 * @param constant - Filtered constant tags.
 * @param hasVarying - Whether the folder also has varying tags.
 * @param subject - Whether the model is for a single file or a folder.
 * @param nameWidth - Column width for tag names.
 * @returns The rendered constant tag lines.
 */
function constantGroups_render(
  constant: ReadonlyArray<DicomTag>,
  hasVarying: boolean,
  subject: DicomTagsModel['subject'],
  nameWidth: number,
): string[] {
  const lines: string[] = [];
  if (subject === 'folder' && hasVarying) lines.push(`  ${chalk.bold('CONSTANT')}`);
  for (const group of DICOM_TAG_GROUPS) {
    const inGroup: DicomTag[] = constant.filter((tag: DicomTag): boolean => tag.group === group);
    if (inGroup.length === 0) continue;
    lines.push(`  ${chalk.magenta(group.toUpperCase())}`);
    for (const tag of inGroup) lines.push(...tag_lines(tag, nameWidth, 4));
  }
  return lines;
}

/**
 * Renders the varying tags section for a folder model.
 *
 * @param varying - Filtered varying tags.
 * @param nameWidth - Column width for tag names.
 * @returns The rendered varying tag lines.
 */
function varyingTags_render(varying: ReadonlyArray<DicomVaryingTag>, nameWidth: number): string[] {
  if (varying.length === 0) return [];
  const lines: string[] = [`  ${chalk.bold('VARYING')}  ${varying.length} tag${varying.length === 1 ? '' : 's'}`];
  for (const tag of varying) {
    const range: string = tag.distinct === 1 ? screen_value(tag.first) : `${screen_value(tag.first)} ${chalk.gray('..')} ${screen_value(tag.last)}`;
    const missing: number = tag.values.filter((entry): boolean => entry.value === null).length;
    const note: string = chalk.gray(`(${tag.distinct} distinct${missing > 0 ? `, ${missing} without` : ''})`);
    lines.push(`    ${chalk.gray(tag.tag)}  ${tag.name.padEnd(nameWidth)}  ${tag.vr}  ${range}  ${note}`);
  }
  return lines;
}

/**
 * Renders the trailing empty-match and hidden-tag notice lines.
 *
 * @param shownCount - Total constant and varying tags shown.
 * @param hidden - Count of meta/private tags hidden because `--all` was not passed.
 * @param options - Tag rendering options (`options.filter` is read lazily only when `shownCount === 0`).
 * @returns The footer lines.
 */
function tagsFooter_render(shownCount: number, hidden: number, options: TagsRenderOptions): string[] {
  const lines: string[] = [];
  if (shownCount === 0) {
    lines.push(`  ${chalk.yellow(options.filter !== undefined ? `no tags match '${options.filter}'` : 'no tags')}`);
  }
  if (hidden > 0) lines.push(`  ${chalk.gray(`${String(hidden)} meta/private tag${hidden === 1 ? '' : 's'} hidden; --all shows them`)}`);
  return lines;
}

/**
 * Renders a tags model: one file grouped, or a folder's constant groups
 * then its varying tags with first..last and distinct counts.
 */
export function tags_render(model: DicomTagsModel, options: TagsRenderOptions): string {
  const constant: DicomTag[] = model.constant.filter((tag: DicomTag): boolean => tag_shown(tag, options));
  const varying: DicomVaryingTag[] = model.varying.filter((tag: DicomVaryingTag): boolean => tag_shown(tag, options));
  // Hidden means "would have shown but for --all": a tag the filter drops
  // is not hidden, it is filtered, and the count must not claim otherwise.
  const unhidden: TagsRenderOptions = { all: true, filter: options.filter };
  const hidden: number = options.all
    ? 0
    : model.constant.filter((tag: DicomTag): boolean => HIDDEN_GROUPS.has(tag.group) && tag_shown(tag, unhidden)).length +
      model.varying.filter((tag: DicomVaryingTag): boolean => HIDDEN_GROUPS.has(tag.group) && tag_shown(tag, unhidden)).length;
  const nameWidth: number = Math.min(32, Math.max(8, ...[...constant, ...varying].map((tag): number => tag.name.length)));

  const lines: string[] = [
    ...tagsHeader_render(model),
    ...constantGroups_render(constant, varying.length > 0, model.subject, nameWidth),
    ...varyingTags_render(varying, nameWidth),
    ...tagsFooter_render(constant.length + varying.length, hidden, options),
  ];
  return lines.join('\n') + '\n';
}

/**
 * Whether a tag passes the group and filter choices.
 */
function tag_shown(tag: { group: DicomTagGroup; tag: string; name: string; decoded?: string } & ({ value: string } | { first: string; last: string }), options: TagsRenderOptions): boolean {
  if (!options.all && HIDDEN_GROUPS.has(tag.group)) return false;
  if (options.filter === undefined) return true;
  const needle: string = options.filter.toLowerCase();
  return tag_matches(tag, needle);
}

/**
 * Whether a tag, or any item inside a sequence it carries, mentions the
 * needle. A filter that stopped at the top level hid the referenced-image
 * sequences an SR is made of.
 */
function tag_matches(tag: { tag: string; name: string; decoded?: string; items?: DicomTag[][] } & ({ value: string } | { first: string; last: string }), needle: string): boolean {
  const haystack: string[] = [tag.tag, tag.name, tag.decoded ?? ''];
  if ('value' in tag) haystack.push(tag.value);
  else haystack.push(tag.first, tag.last);
  if (haystack.some((text: string): boolean => text.toLowerCase().includes(needle))) return true;
  return (tag.items ?? []).some((item: DicomTag[]): boolean => item.some((inner: DicomTag): boolean => tag_matches(inner, needle)));
}

/**
 * One tag's line, and its sequence items indented beneath it.
 */
function tag_lines(tag: DicomTag, nameWidth: number, indent: number): string[] {
  const pad: string = ' '.repeat(indent);
  const phi: string = tag.phi ? chalk.yellow(' PHI') : '';
  const decoded: string = tag.decoded !== undefined ? `  ${chalk.gray(tag.decoded)}` : '';
  const lines: string[] = [`${pad}${chalk.gray(tag.tag)}  ${tag.name.padEnd(nameWidth)}  ${tag.vr}  ${screen_value(tag.value)}${decoded}${phi}`];
  if (tag.items !== undefined) {
    tag.items.forEach((item: DicomTag[], index: number): void => {
      lines.push(`${pad}  ${chalk.gray(`item ${index + 1}`)}`);
      for (const inner of item) lines.push(...tag_lines(inner, nameWidth, indent + 4));
    });
  }
  return lines;
}

/**
 * A value as it fits on screen: whole when short, else shortened and
 * saying by how much.
 */
function screen_value(value: string): string {
  if (value.length <= VALUE_SCREEN_LIMIT) return value;
  return `${value.slice(0, VALUE_SCREEN_LIMIT)}${chalk.gray(`… (+${value.length - VALUE_SCREEN_LIMIT})`)}`;
}
