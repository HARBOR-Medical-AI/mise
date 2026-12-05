/**
 * @file The status line of the RUNS roster (docs/aegis.adoc): the session's walk of the feed list said as it runs (CHECKING CUBE FOR THE FEED LIST…) and then what it found, for a dwell; a jump that missed, said in its place; a feed asked for by its number, and why it was not found; the count of feeds new since they were seen. Both of the line's transitions, the walk and the jump's note, share one timer, so neither clears the other. Built and held by the DAG panel; reached through its face.
 *
 * Key components:
 * `DagRoster`: the roster's status line, its timer, the feeds asked for by number.
 *
 * Typical usage:
 * ```ts
 * this.rosterLine.rosterCheck_observe(context.procWarmup?.roster, context.procWarmup?.arrived ?? []);
 * ```
 *
 * Dependencies: the panel's face (`DagFace`).
 *
 * @module
 */
import { feedListModelSchema, FEED_LIST_MODEL_KIND, type FeedListEntry, type WireEnvelope } from '@fnndsc/menu';

import type { DagFace } from './face.js';
import { refusalReason_strip } from './refusal.js';

/** How long the bar keeps the landed roster line (`FEED LIST CURRENT · n NEW`). */
const ROSTER_CHECK_DWELL_MS: number = 5_000;

/**
 * The feed id a roster filter names, when it is one: a bare id, or a
 * `feed_N` name.
 *
 * @param text - The filter's text.
 * @returns The id, or null when the text names no feed.
 *
 * @example
 * ```ts
 * const feedID: number | null = filterFeedID_parse(text);
 * ```
 */
export function filterFeedID_parse(text: string): number | null {
  const match: RegExpExecArray | null = /^(?:feed_)?(\d+)$/.exec(text.trim());
  return match === null ? null : Number(match[1]);
}

/**
 * The RUNS roster's status line: the roster walk the session makes (CHECKING, then what it found), a jump that missed, the feeds asked for by number, and the new count; one timer for what stands on it.
 *
 * @example
 * ```ts
 * private readonly rosterLine: DagRoster = new DagRoster(this.face);
 * ```
 */
export class DagRoster {
  /**
   * Makes the owner over its screen.
   *
   * @param face - What it reads of the screen and does on it.
   */
  constructor(private readonly face: DagFace) {}

  /**
   * The line's timer stopped: the pane is closed.
   *
   * @example
   * ```ts
   * this.timer_stop(name);
   * ```
   */
  public timer_stop(): void {
    if (this.rosterCheckTimer !== null) clearTimeout(this.rosterCheckTimer);
    this.rosterCheckTimer = null;
  }

  /**
   * The roster walk as the pane last saw it: `checking` while the session
   * walks the feed index (asked by REFRESH, or on its own at login and when
   * a total moved), then the landed line for a few seconds, then nothing.
   */
  private rosterCheck: 'checking' | { landed: string } | null = null;

  /** Clears the landed line after its dwell. */
  public rosterCheckTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Feeds a filter named by id that the roster lacked, each with the
   * session's answer: null while the ask is out, `listed` when CUBE listed
   * the feed and the roster took it, else CUBE's reason. Forgotten when the
   * filter's text changes.
   */
  private readonly feedAsks: Map<number, string | null> = new Map();

  /** The filter text the miss note last stood for. */
  private filterMissText: string = '';

  /** The miss note on stage, rewritten in place when the answer lands. */
  private filterMissNote: HTMLElement | null = null;

  /**
   * Says on the bar why a jump went nowhere, for as long as the landed
   * roster line stays.
   *
   * @param reason - The session's reason.
   *
   * @example
   * ```ts
   * this.face.rosterLine.jumpNote_show('no feed or node answers to 9999');
   * ```
   */
  public jumpNote_show(reason: string): void {
    if (this.rosterCheckTimer !== null) clearTimeout(this.rosterCheckTimer);
    this.rosterCheck = { landed: reason.toUpperCase() };
    if (this.face.canvas.style.display === 'block') { if (this.face.stateSpan !== null) this.face.stateSpan.textContent = reason.toUpperCase(); }
    else this.face.listing.state_refresh();
    this.rosterCheckTimer = setTimeout((): void => {
      this.rosterCheck = null;
      this.rosterCheckTimer = null;
      this.face.listing.state_refresh();
    }, ROSTER_CHECK_DWELL_MS * 2);
  }

  /**
   * Follows the session's roster walk on the bar: `CHECKING CUBE FOR THE
   * FEED LIST…` while one runs, `FEED LIST CURRENT · n NEW` (or `NOTHING
   * NEW`) for {@link ROSTER_CHECK_DWELL_MS} when it lands. userB who logs
   * in after a share, or presses REFRESH, is told what the session is
   * doing rather than left to wonder whether the feed will appear.
   *
   * @param roster - The walk the prompt context names, or none.
   * @param arrived - The feed ids the prompt context annunciates as arrivals.
   *
   * @example
   * ```ts
   * this.rosterLine.rosterCheck_observe(context.procWarmup?.roster, context.procWarmup?.arrived ?? []);
   * ```
   */
  public rosterCheck_observe(roster: 'delta' | 'full' | undefined, arrived: number[]): void {
    if (roster === 'full') {
      if (this.rosterCheck === 'checking') return;
      if (this.rosterCheckTimer !== null) { clearTimeout(this.rosterCheckTimer); this.rosterCheckTimer = null; }
      this.rosterCheck = 'checking';
      this.face.listing.state_refresh();
      return;
    }
    if (this.rosterCheck !== 'checking') return;
    const fresh: number = arrived.filter((id: number): boolean => !this.face.lastRoster.some((feed: FeedListEntry): boolean => feed.id === id)).length;
    this.rosterCheck = { landed: fresh > 0 ? `FEED LIST CURRENT · ${fresh} NEW` : 'FEED LIST CURRENT · NOTHING NEW' };
    this.face.listing.state_refresh();
    this.rosterCheckTimer = setTimeout((): void => {
      this.rosterCheck = null;
      this.rosterCheckTimer = null;
      this.face.listing.state_refresh();
    }, ROSTER_CHECK_DWELL_MS);
  }

  /**
   * The bar's word on the roster walk, or empty.
   *
   * @example
   * ```ts
   * const said: string = this.rosterLine.rosterCheck_line() || this.rosterLine.newCount_line();
   * ```
   */
  public rosterCheck_line(): string {
    if (this.rosterCheck === null) return '';
    return this.rosterCheck === 'checking' ? 'CHECKING CUBE FOR THE FEED LIST…' : this.rosterCheck.landed;
  }

  /**
   * The bar's count of what is NEW since the last visit, or empty.
   *
   * @example
   * ```ts
   * const said: string = this.rosterLine.rosterCheck_line() || this.rosterLine.newCount_line();
   * ```
   */
  public newCount_line(): string {
    const count: number = this.face.lastRoster.filter((feed: FeedListEntry): boolean => feed.new === true).length;
    return count === 0 ? '' : `${count} NEW SINCE YOUR LAST VISIT`;
  }

  /**
   * The field's word when the filter keeps every row off stage. A filter
   * that is a feed's id or `feed_N` name, for a feed the roster lacks, is
   * asked of the session (`proc feeds N`): a feed shared to this identity
   * since the roster was walked arrives through that ask, and one CUBE
   * does not list is answered with why — so a colleague's share is seen,
   * or its absence explained, on the look that went for it.
   *
   * @param text - The filter's text.
   * @returns The note the field shows.
   *
   * @example
   * ```ts
   * filteredEmpty: (text: string): HTMLElement => face.rosterLine.filterMiss_note(text),
   * ```
   */
  public filterMiss_note(text: string): HTMLElement {
    if (text !== this.filterMissText) {
      this.filterMissText = text;
      this.feedAsks.clear();
    }
    const note: HTMLDivElement = document.createElement('div');
    note.className = 'feedlist-refusal feedlist-miss';
    const feedID: number | null = filterFeedID_parse(text);
    if (feedID === null) {
      note.textContent = `no feed matches "${text}"`;
    } else if (!this.feedAsks.has(feedID)) {
      this.feedAsks.set(feedID, null);
      note.textContent = `feed_${feedID} is not in the roster; asking CUBE…`;
      this.face.handlers.command_run(`proc feeds ${feedID}`);
    } else {
      note.textContent = this.feedAsks.get(feedID) ?? `feed_${feedID} is not in the roster; asking CUBE…`;
    }
    this.filterMissNote = note;
    return note;
  }

  /**
   * Takes a one-feed `feed.list` answer for an asked feed: marks the ask
   * listed, records the arrival, and joins the feed into the roster.
   *
   * @param data - The `feed.list` model payload.
   * @returns Whether the listing answered an open ask.
   */
  private feedAsk_takeListing(data: unknown): boolean {
    const roster = feedListModelSchema.safeParse(data);
    const only: FeedListEntry | undefined = roster.success && roster.data.feeds.length === 1 ? roster.data.feeds[0] : undefined;
    if (only === undefined || this.feedAsks.get(only.id) !== null) return false;
    this.feedAsks.set(only.id, 'listed');
    this.face.arrivals.add(only.id);
    this.face.chooser_show([...this.face.lastRoster.filter((feed: FeedListEntry): boolean => feed.id !== only.id), only]);
    return true;
  }

  /**
   * Takes a refused `proc feeds N` answer naming an asked feed and writes
   * the stripped reason into the connected miss note.
   *
   * @param envelope - An error envelope without a model.
   * @returns Whether the refusal answered an open ask.
   */
  private feedAsk_takeRefusal(envelope: WireEnvelope): boolean {
    const reason: string = refusalReason_strip(envelope.renderedErr || envelope.rendered || '');
    const named: number | null = filterFeedID_parse(/feed_(\d+)/.exec(reason)?.[0] ?? '');
    if (named === null || this.feedAsks.get(named) !== null) return false;
    this.feedAsks.set(named, reason);
    if (this.filterMissNote !== null && this.filterMissNote.isConnected) this.filterMissNote.textContent = reason;
    return true;
  }

  /**
   * Takes the answer to a filter's ask, if the envelope is one: a listing
   * of exactly the asked feed joins the roster (the filter then shows it,
   * marked as an arrival); a refusal naming the feed is written into the
   * miss note where the ask was made.
   *
   * @param envelope - An envelope the pane observes.
   * @returns Whether the envelope was an ask's answer.
   *
   * @example
   * ```ts
   * if (this.rosterLine.feedAsk_take(envelope)) return;
   * ```
   */
  public feedAsk_take(envelope: WireEnvelope): boolean {
    if (this.feedAsks.size === 0) return false;
    if (envelope.model?.kind === FEED_LIST_MODEL_KIND) {
      return this.feedAsk_takeListing(envelope.model.data);
    }
    if (envelope.status !== 'error' || envelope.model !== undefined) return false;
    return this.feedAsk_takeRefusal(envelope);
  }
}
