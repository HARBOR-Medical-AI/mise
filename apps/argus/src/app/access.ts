/**
 * @file A feed's name and who it is shared with, as the host wires them.
 *
 * SHARE asks with the CUBE groups the operator belongs to (as `id`'s model
 * names them, never the group `id` projects from the user) and EVERYONE as
 * pills, the ones that already hold dimmed, and a field for a user's name;
 * it asks again after each pick until DONE. The holders of a feed — each
 * user, each group, and PUBLIC when it is — are marks on the indicated row,
 * each with a × that asks before it withdraws. RENAME asks for the name.
 * Every change is the line the operator could have typed (`setfacl`, or a
 * write to `/proc/jobs/feed_N/title`), run visibly.
 *
 * A module of the host: the host hands in the pane question, the session's
 * user and what to refresh once something changed.
 */
import type { WireEnvelope } from '@fnndsc/menu';
import { ANSWER_MODEL_KINDS, arg_quote, elements_read, fsAclBlockSchema, POSIX_IDENTITY_MODEL_KIND, posixIdentityModelSchema, type PosixGroup } from '@fnndsc/menu';

import type { ExecuteOutcome } from '../calypso/client.js';
import type { PaneAskChoice, PaneAskRequest } from '../features/ask/paneAsk.js';
import { saveLine_compose } from '../features/edit/line.js';
import type { HostContext } from './hostContext.js';
import { lineVisible_run } from './lines.js';

/** Who can read a feed besides its owner. */
export interface FeedHolders {
  users: string[];
  groups: string[];
  public: boolean;
}

/** One holder, as a mark names it. */
export type FeedHolder = { kind: 'user' | 'group'; name: string } | { kind: 'public' };

/** What the access verbs ask of the host. */
export interface AccessHooks {
  askOnPane_await: (id: string, request: PaneAskRequest) => Promise<string | null>;
  /** A feed's access or name changed: whatever shows it reads it again. */
  changed: (feedId: number) => void;
}

/** The access verbs a wired host has. */
export interface AccessVerbs {
  /** Reads a feed's holders, quietly; null when they could not be read. */
  holders_read: (feedId: number) => Promise<FeedHolders | null>;
  /** The holders as marks, each × withdrawing its grant after a question on the pane. */
  holders_build: (paneId: string, feedId: number, holders: FeedHolders) => HTMLElement;
  /** SHARE: asks with whom, until DONE. */
  share_choose: (paneId: string, feedId: number) => Promise<void>;
  /** RENAME: asks for the name, then writes the title. */
  rename: (paneId: string, feedId: number, title: string) => Promise<void>;
}

/**
 * A feed's holders, from a silent `getfacl`'s model.
 *
 * @param outcome - What the command returned.
 * @returns The holders, or null when the model carried none.
 */
export function holders_extract(outcome: ExecuteOutcome): FeedHolders | null {
  for (const envelope of outcome.envelopes as ReadonlyArray<WireEnvelope>) {
    if (envelope.model?.kind !== ANSWER_MODEL_KINDS.fsAcl) continue;
    // Read by shape: the feed's block, or none (unread, never nobody) when any block does not read.
    const read = elements_read(envelope.model.data, fsAclBlockSchema);
    const block = read.kept[0];
    if (block === undefined || read.skipped.length > 0) return null;
    return { users: block.usernames, groups: block.groups, public: block.public };
  }
  return null;
}

/**
 * The CUBE groups the session's user belongs to, from `id`'s model read by
 * its schema: its `memberships`, never the primary group `id` projects from
 * the user (CUBE has no such group to share with). A model that fails the
 * schema, or none, yields no group: printed text is never read.
 *
 * @param outcome - What `id` returned.
 * @returns The groups' names, in `id`'s order.
 *
 * @example
 * ```ts
 * memberships_extract(await client.line_execute('id', quiet)); // ['pacs', 'research']
 * ```
 */
export function memberships_extract(outcome: ExecuteOutcome): string[] {
  for (const envelope of outcome.envelopes as ReadonlyArray<WireEnvelope>) {
    if (envelope.model?.kind !== POSIX_IDENTITY_MODEL_KIND) continue;
    const read = posixIdentityModelSchema.safeParse(envelope.model.data);
    return read.success ? read.data.memberships.map((membership: PosixGroup): string => membership.group) : [];
  }
  return [];
}

/**
 * The setfacl entry an answer to SHARE names: a pill's entry as it is, or a
 * typed name as a user's (a typed entry `g:lab:r` is taken as typed).
 *
 * @param answer - The answer.
 * @returns The entry.
 */
export function shareEntry_derive(answer: string): string {
  return /^(u|user|g|group|o|other):/.test(answer) ? answer : `u:${answer}:r`;
}

/**
 * The line that withdraws a holder: `setfacl -x` for a user or a group, the
 * other entry made private for PUBLIC.
 *
 * @param feedId - The feed.
 * @param holder - The holder.
 * @returns The line.
 */
export function holderLine_format(feedId: number, holder: FeedHolder): string {
  if (holder.kind === 'public') return `setfacl -m o::- feed_${feedId}`;
  return `setfacl -x ${holder.kind === 'user' ? 'u' : 'g'}:${arg_quote(holder.name)} feed_${feedId}`;
}

/**
 * What a holder's mark and its question say.
 *
 * @param holder - The holder.
 * @returns The words.
 */
function holder_said(holder: FeedHolder): string {
  return holder.kind === 'public' ? 'PUBLIC' : holder.kind === 'group' ? `group ${holder.name}` : holder.name;
}

/**
 * A feed's holders as marks: one per user, group, or everyone, each with its × that asks before it stops sharing.
 *
 * @param holders - Who holds the feed.
 * @param removePress - Called with a holder whose × is pressed.
 * @returns The marks.
 */
function holderMarks_build(holders: FeedHolders, removePress: (holder: FeedHolder) => void): HTMLElement {
  const marks: HTMLSpanElement = document.createElement('span');
  marks.className = 'holder-marks';
  const all: FeedHolder[] = [
    ...holders.users.map((name: string): FeedHolder => ({ kind: 'user', name })),
    ...holders.groups.map((name: string): FeedHolder => ({ kind: 'group', name })),
    ...(holders.public ? [{ kind: 'public' } as FeedHolder] : []),
  ];
  if (all.length === 0) {
    marks.textContent = 'SHARED WITH NOBODY';
    return marks;
  }
  marks.append('SHARED WITH ');
  for (const holder of all) {
    const mark: HTMLSpanElement = document.createElement('span');
    mark.className = `holder-mark holder-${holder.kind}`;
    mark.title = holder_said(holder);
    const name: HTMLSpanElement = document.createElement('span');
    name.className = 'holder-mark-name';
    name.textContent = holder_said(holder);
    mark.append(name);
    const remove: HTMLSpanElement = document.createElement('span');
    remove.className = 'holder-mark-x';
    remove.title = `stop sharing with ${holder_said(holder)} (asks first)`;
    remove.textContent = '×';
    remove.addEventListener('click', (event: MouseEvent): void => {
      event.stopPropagation();
      removePress(holder);
    });
    mark.append(remove);
    marks.append(mark);
  }
  return marks;
}

/**
 * Wires the access verbs to a host.
 *
 * @param context - The console and the wire.
 * @param hooks - The pane question, the refresh.
 * @returns The access verbs.
 */
export function access_wire(context: Pick<HostContext, 'terminal' | 'client'>, hooks: AccessHooks): AccessVerbs {
  const quiet = { silent: true, observe: false };

  const holders_read = async (feedId: number): Promise<FeedHolders | null> => {
    try {
      return holders_extract(await context.client.line_execute(`getfacl feed_${feedId}`, quiet));
    } catch {
      return null;
    }
  };

  /** The CUBE groups the session's user belongs to, from `id`'s model. */
  const groups_read = async (): Promise<string[]> => {
    try {
      return memberships_extract(await context.client.line_execute('id', quiet));
    } catch {
      return [];
    }
  };

  const holder_remove = async (paneId: string, feedId: number, holder: FeedHolder): Promise<void> => {
    const answer: string | null = await hooks.askOnPane_await(paneId, { kind: 'confirm', message: `Stop sharing feed_${feedId} with ${holder_said(holder)}? ` });
    if (answer !== 'y') return;
    if (await lineVisible_run(context, holderLine_format(feedId, holder))) hooks.changed(feedId);
  };

  const holders_build = (paneId: string, feedId: number, holders: FeedHolders): HTMLElement => holderMarks_build(holders, (holder: FeedHolder): void => { void holder_remove(paneId, feedId, holder); });

  const share_choose = async (paneId: string, feedId: number): Promise<void> => {
    for (;;) {
      const [holders, groups] = await Promise.all([holders_read(feedId), groups_read()]);
      const held: FeedHolders = holders ?? { users: [], groups: [], public: false };
      const choices: PaneAskChoice[] = [
        { value: 'o::r', label: 'EVERYONE', held: held.public },
        ...groups.map((group: string): PaneAskChoice => ({ value: `g:${group}:r`, label: group, held: held.groups.includes(group) })),
      ];
      const answer: string = ((await hooks.askOnPane_await(paneId, {
        kind: 'choose',
        message: `Share feed_${feedId} with a group, everyone, or a user: `,
        choices,
        commit: 'SHARE',
        close: 'DONE',
      })) ?? '').trim();
      if (answer === '') return;
      if (!(await lineVisible_run(context, `setfacl -m ${arg_quote(shareEntry_derive(answer))} feed_${feedId}`))) return;
      hooks.changed(feedId);
    }
  };

  const rename = async (paneId: string, feedId: number, title: string): Promise<void> => {
    const answer: string = ((await hooks.askOnPane_await(paneId, { kind: 'text', message: `Rename feed_${feedId} to: `, suggest: title, commit: 'RENAME' })) ?? '').trim();
    if (answer === '' || answer === title) return;
    if (await lineVisible_run(context, saveLine_compose(`/proc/jobs/feed_${feedId}/title`, answer))) hooks.changed(feedId);
  };

  return { holders_read, holders_build, share_choose, rename };
}
