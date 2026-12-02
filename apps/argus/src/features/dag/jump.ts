/**
 * @file JUMP TO on the RUNS pane (a-share-is-seen-on-the-next-look): a feed or node asked for by number or name with `proc jump`, the one answer entered (the node selected once its graph is drawn), several offered as a choice, a miss said on the roster's line. Built and held by the DAG panel; reached through its face.
 *
 * Key components:
 * `DagJump`: JUMP TO, its answer and its choice.
 *
 * Typical usage:
 * ```ts
 * this.jump.target_jumpTo(target, enter);
 * ```
 *
 * Dependencies: the panel's face (`DagFace`).
 *
 * @module
 */
import { PROC_JUMP_MODEL_KIND, procJumpModelSchema, type ProcJumpModel, type WireEnvelope, arg_quote } from '@fnndsc/menu';

import type { DagFace } from './face.js';
import { refusalReason_strip } from './refusal.js';
import { paneAsk_open, type PaneAskChoice } from '../ask/paneAsk.js';

/**
 * JUMP TO on the RUNS pane: a feed or a node by its number or name, asked of the session, entered when one answers, chosen among several.
 *
 * @example
 * ```ts
 * private readonly jump: DagJump = new DagJump(this.face);
 * ```
 */
export class DagJump {
  /**
   * Makes the owner over its screen.
   *
   * @param face - What it reads of the screen and does on it.
   */
  constructor(private readonly face: DagFace) {}

  /**
   * The node a jump named is selected: the jump is done with it; ENTER is owed when `dag enter` asked for it.
   *
   * @returns Whether ENTER NODE is to be pressed now.
   *
   * @example
   * ```ts
   * if (this.jump.node_land()) this.enter_queue();
   * ```
   */
  public node_land(): boolean {
    this.jumpNode = null;
    if (this.jumpEnter) {
      this.jumpEnter = false;
      return true;
    }
    return false;
  }

  /** A JUMP TO asked of the session and not yet answered. */
  private jumpPending: boolean = false;

  /** The node a jump landed on, selected once its feed's graph is drawn. */
  public jumpNode: number | null = null;

  /** Whether the node a jump lands on is then entered (`dag enter`). */
  public jumpEnter: boolean = false;

  /**
   * Lands the pane on a feed or node a link or a word names, as JUMP TO
   * does once it has the answer.
   *
   * @param target - A feed or node id, or its `/proc` name.
   * @param enter - Enter the node once it is selected (ENTER NODE).
   *
   * @example
   * ```ts
   * this.jump.target_jumpTo(...args);
   * ```
   */
  public target_jumpTo(target: string, enter: boolean = false): void {
    this.jumpEnter = enter;
    void this.jump_ask(target);
  }

  /**
   * JUMP TO: asks for a feed or node, by number or name, on the pane, then
   * asks the session where that is (`proc jump --where`, which moves
   * nothing). The answer lands the pane; a number that is both a feed and
   * a node is asked again as a choice.
   *
   * @param target - What to jump to, when already known (a choice made).
   *
   * @example
   * ```ts
   * void this.jump_ask(target);
   * ```
   */
  public async jump_ask(target?: string): Promise<void> {
    if (this.face.paneRoot === null) return;
    const asked: string = (target ?? (await paneAsk_open(this.face.paneRoot, {
      kind: 'text',
      message: 'Jump to a feed or node (4389, feed_4389, pl-dircopy_639204): ',
      commit: 'JUMP',
    })) ?? '').trim();
    if (asked === '' || /\s/.test(asked)) return;
    this.jumpPending = true;
    this.face.handlers.command_run(`proc jump --where ${arg_quote(asked)}`);
  }

  /**
   * Takes the session's answer to a jump: one place lands the pane on it
   * (the feed entered, the node selected when the graph is drawn); several
   * are offered as a choice; none says why on the bar.
   *
   * @param envelope - An envelope the pane observes.
   * @returns Whether it was a jump's answer.
   *
   * @example
   * ```ts
   * if (this.jump.jump_take(envelope)) return;
   * ```
   */
  public jump_take(envelope: WireEnvelope): boolean {
    if (!this.jumpPending) return false;
    if (envelope.model?.kind === PROC_JUMP_MODEL_KIND) {
      this.jumpPending = false;
      const parsed = procJumpModelSchema.safeParse(envelope.model.data);
      if (!parsed.success) return true;
      const model: ProcJumpModel = parsed.data;
      if (model.choices.length === 1) {
        const place: ProcJumpModel['choices'][number] = model.choices[0] as ProcJumpModel['choices'][number];
        this.jumpNode = place.nodeId ?? null;
        this.face.feed_enter(place.feedId);
        return true;
      }
      void this.jump_choose(model);
      return true;
    }
    if (envelope.status === 'error' && envelope.model === undefined) {
      this.jumpPending = false;
      this.face.rosterLine.jumpNote_show(refusalReason_strip(envelope.renderedErr || envelope.rendered || '').replace(/^proc jump:\s*/, ''));
      return true;
    }
    return false;
  }

  /**
   * Asks which place a bare number meant, when it is both a feed and a node.
   *
   * @param model - The places the session found.
   */
  private async jump_choose(model: ProcJumpModel): Promise<void> {
    if (this.face.paneRoot === null) return;
    const choices: PaneAskChoice[] = model.choices.map((place: ProcJumpModel['choices'][number]): PaneAskChoice => ({
      value: place.name,
      label: place.kind === 'feed'
        ? `FEED ${place.feedId} · ${place.title}`
        : `NODE ${place.nodeId ?? ''} · ${place.name.replace(/_\d+$/, '')} IN FEED ${place.feedId}`,
    }));
    const picked: string | null = await paneAsk_open(this.face.paneRoot, {
      kind: 'choose',
      message: `${model.target} is both a feed and a node: `,
      choices,
      commit: 'JUMP',
    });
    if (picked !== null && picked.trim() !== '') await this.jump_ask(picked.trim());
  }
}
