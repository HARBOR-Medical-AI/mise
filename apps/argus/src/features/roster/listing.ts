/**
 * @file The listing façade: a pane declares its listing and never wires one.
 *
 * Three panes assembled the same listing by hand — `RosterOrder`, then
 * `ListingHost`, then the chrome lookups, the filter block, the strip
 * observer, the `argus:roster` parse — and then each added an action
 * track, an indication model, a readout and (in one) a selection, again
 * by hand and in two spellings. The parts were shared; the composition
 * was copied, and copied composition drifts. It cost something concrete:
 * the grid gained a track and one row kept its old cell count, and a row
 * one cell short does not leave a gap, it shifts every cell after it.
 *
 * A `Listing` is the composition, owned once. A pane gives it a
 * declaration — traits, key, what a row may do, what its chrome is called
 * — and thereafter calls `rows_set`. The grid template, the caps row and
 * every row's cell count come from that one declaration, action track
 * included, so a pane never states a column count and cannot get it
 * wrong. Two laws of `docs/aegis.adoc` are consequences of the
 * declaration rather than behaviour a pane remembers to implement:
 * `a-row-is-indicated-before-it-is-acted-on` (declared actions split
 * click from double-click on every row that is offered one; no actions,
 * one click) and `a-selection-belongs-to-the-field` (`rows_set` names the
 * field, and a selection lives exactly as long as that name holds). A
 * third, `a-row-s-verbs-live-in-the-frame`, is the row zone: declared, a
 * row's verbs leave the row for the frame, no track is minted, and the
 * frame opens as they arrive.
 *
 * Built OVER the existing parts, additively: `RosterOrder` and
 * `ListingHost` keep their signatures, and no pane is touched here. The
 * panes convert one at a time, and their own spellings die as they do.
 *
 * @module
 */
import { barState_clear, barState_set } from './bar.js';
import { columnStore_default, columns_read, column_write, floor_parse, grips_wire, length_px, track_isExpanse, type ColumnStore } from './columns.js';
import type { ListingBlock, ListingChrome, ListingStateParts, ListingActions, ListingDeclaration, ListingPainter } from './declaration.js';
import { ListingHost } from './host.js';
import { Level, type IndicationClaim } from './level.js';
import { listingPills_paint } from './numbering.js';
import { actionCell_build, type ListingAction } from './row.js';

/** The detail an `argus:roster` event carries. */
type RosterEventDetail =
  | { op: 'sort'; key: string; dir?: 'asc' | 'desc' }
  | { op: 'filter'; text: string };

/**
 * A listing a pane declares into.
 *
 * Owns the frame, the field, the grid template, the action track, the
 * indication, the selection and the state line — everything the panes
 * used to compose for themselves. A pane's listing code is a declaration
 * plus `rows_set`.
 */
export class Listing<T> {
  private readonly declaration: ListingDeclaration<T>;
  private readonly level: Level<T>;
  private readonly host: ListingHost<T>;
  private readonly gridHost: HTMLElement;
  /** The pane's state readout span, when chrome is declared. */
  private stateSpan: HTMLElement | null = null;
  /** The press in flight: its row's key and element, or null. */
  private activating: { key: string; element: HTMLElement | null } | null = null;
  /** The frame's FILTER pill, when chrome is declared. */
  private filterBlock: HTMLElement | null = null;
  /** The frame's SELECT pill, when chrome is declared. */
  private selectBlock: HTMLElement | null = null;
  /** The frame's row zone, when the verbs ride the frame. */
  private readonly zone: HTMLElement | null;
  /** The pane the zone's frame belongs to, whose `data-modes` opens it. */
  /**
   * The pane the row zone opens, resolved from the document each time it is
   * needed rather than kept from construction.
   *
   * A listing can be built before its mount is in the document — the node
   * overlay stamps its body, constructs the browser on it, and only then
   * appends the whole thing to the scene — and a pane looked up at that
   * moment is null forever after. The zone then filled with verbs that
   * nobody could see, because the attribute that opens the frame was never
   * written: one listing, two sources of truth about where it lives, and
   * the stale one won. The DOM is the truth; ask it.
   *
   * @returns The enclosing pane, or null when the listing is detached.
   */
  /** Whether the zone's pane watcher is installed; see `zone_wire`. */
  private wired: boolean = false;

  private zonePane_get(): HTMLElement | null {
    // A listing is usually in a pane, and the pane's own `data-modes` is
    // what opens its frame. Not every listing is: the cohort rides the
    // header band, which is not a pane at all — so the frame's host is
    // whatever declares itself one, and a pane is only the common case.
    // Without this the band's zone filled with verbs behind a frame that
    // nothing ever told to open: the row lit, and the verbs stayed dark.
    return this.zone?.closest<HTMLElement>('.workspace-pane, [data-frame-host]') ?? null;
  }
  /**
   * Whether verbs arriving in the zone are what opened the frame. Only then
   * does the zone emptying retract it: a frame the operator opened, or has
   * pressed something else on since, is theirs to close.
   */
  private zoneOpened: boolean = false;
  /**
   * The one indication across every level, kept across a repaint of the
   * same field (a fold, a sort, a re-listing) and dropped by navigation —
   * the same life a selection has, for the same reason: what the operator
   * pointed at is the field's until they point elsewhere or leave.
   */
  private claim: IndicationClaim | null = null;
  /** What was last given to `rows_set`, repainted on any order change. */
  private blocks: ReadonlyArray<ListingBlock<T>> = [];
  /** The field the rows belong to; a different one is navigation. */
  private field: string | null = null;
  private painter: ListingPainter<T> | null = null;
  private selecting: boolean = false;
  /** The selected rows, by key, kept across renders of the same field. */
  private readonly selection: Map<string, T> = new Map();
  private repaintQueued: boolean = false;

  /**
   * Wires the pane's chrome controls (FILTER, REFRESH, COLUMNS, SELECT, and
   * the `argus:roster` custom event).
   *
   * @param chrome - The pane's chrome root and class prefix, if declared.
   */
  private chrome_wire(chrome: ListingChrome | undefined): void {
    this.stateSpan = chrome?.root.querySelector<HTMLElement>('.pane-state') ?? null;
    this.filterBlock = chrome?.root.querySelector<HTMLElement>(`.${chrome.prefix}-filter`) ?? null;
    this.selectBlock = chrome?.root.querySelector<HTMLElement>(`.${chrome.prefix}-select`) ?? null;
    this.filterBlock?.classList.add('rail-off');
    const heard: AddEventListenerOptions = { signal: this.released.signal };
    this.filterBlock?.addEventListener('click', (): void => { this.filter_toggle(); }, heard);
    chrome?.root.querySelector<HTMLElement>(`.${chrome.prefix}-refresh`)
      ?.addEventListener('click', (): void => { this.declaration.refresh?.(); }, heard);
    this.columns_wire(chrome);
    this.level.order.stripChange_observe((): void => { this.filterBlock_sync(); });
    this.selectBlock?.addEventListener('click', (): void => { this.select_toggle(); }, heard);
    // The language reaches ordering through a DOM event on the pane.
    chrome?.root.addEventListener('argus:roster', (event: Event): void => {
      const detail: RosterEventDetail = (event as CustomEvent<RosterEventDetail>).detail;
      if (detail.op === 'sort') this.level.sort_set(detail.key, detail.dir ?? 'asc');
      else if (detail.text === '') this.level.order.strip_toggle(false);
      else this.level.order.filter_set(detail.text);
    }, heard);
    this.filterBlock_sync();
  }

  /**
   * @param declaration - The listing's shape and chrome.
   */
  constructor(declaration: ListingDeclaration<T>) {
    this.declaration = declaration;
    this.gridHost = declaration.gridHost ?? declaration.mount;
    this.zone = declaration.rowZone ?? zone_mint(declaration.mount, declaration.chrome?.prefix);
    if (declaration.selection !== undefined && this.zone === null) {
      throw new Error('a listing that selects declares a row zone: a selection\'s verbs ride the frame');
    }
    this.level = new Level<T>(
      declaration,
      {
        repaint: (): void => this.repaint_queue(),
        framed: (): boolean => this.zone !== null,
        activating_is: (key: string): boolean => this.activating?.key === key,
        activation_begin: (key: string, element: HTMLElement | null, name: string): void => this.activation_begin(key, element, name),
        zoneVerbs_set: (capsules: ReadonlyArray<Node>): void => this.zoneVerbs_set(capsules),
        zoneReadout_set: (text: string | Node): void => this.zoneReadout_set(text),
        indication_claim: (claim: IndicationClaim): void => {
          if (this.claim !== null && this.claim.level !== claim.level) this.claim.drop();
          this.claim = claim;
        },
        indication_release: (level: object): void => {
          if (this.claim === null || this.claim.level !== level) return;
          this.claim = null;
          this.zoneVerbs_set([]);
        },
      },
      declaration.caps !== 'each',
      declaration.selection === undefined ? null : (key: string, row: T): boolean => this.selection_gather(key, row),
    );
    this.host = new ListingHost<T>(declaration.mount, this.level.order);
    // The grid is one declaration: track list, caps and cells all read it.
    this.gridHost.style.setProperty('--roster-cols', this.level.template);
    if (this.zone !== null) {
      this.zone.classList.add('listing-zone');
      this.zone.hidden = true;
      declaration.mount.classList.add('listing-framed');
      this.zone_wire();
    }
    this.chrome_wire(declaration.chrome);
  }

  /**
   * Puts rows on stage.
   *
   * The field names what the rows belong to: the listed path for a
   * browser, a constant for a roster, a query's id. The same field is the
   * same field, so the selection survives a filter and a re-listing; a
   * different field is navigation, so it clears.
   *
   * @param blocks - The rows, in blocks.
   * @param context - The field the rows belong to.
   */
  public rows_set(blocks: ReadonlyArray<ListingBlock<T>>, context: { field: string }): void {
    // Let go is let go: rows handed to a listing after that are not drawn, and nothing is taken again.
    if (this.released.signal.aborted) return;
    if (this.field !== null && context.field !== this.field) {
      this.selection.clear();
      // Navigation: what was pointed at is not here any more.
      this.claim?.drop();
      this.claim = null;
    }
    this.field = context.field;
    this.blocks = blocks;
    // The listing that answers a press settles it, wherever it landed.
    this.activation_settle();
    this.render();
    this.grips_ensure();
  }

  /**
   * Acknowledges a press before anything answers (aegis.adoc:
   * a-press-is-acknowledged): the row lights `activating`, the rest dims,
   * its capsule works, and the bar reads OPENING <name> until the listing
   * lands (`rows_set`) or the kernel refuses (`activation_refuse`). A
   * press on another row while one is in flight replaces the intent.
   *
   * @param key - The row's key.
   * @param element - The row's element, when it is on stage.
   * @param name - What the bar names.
   */
  private activation_begin(key: string, element: HTMLElement | null, name: string): void {
    this.activating?.element?.classList.remove('listing-activating');
    this.activating = { key, element };
    element?.classList.add('listing-activating');
    barState_set(this.stateSpan, 'wait', `OPENING ${name}`);
  }

  /** Stands the press down: the answer landed (rows here, or a pane's own answer — a graph). */
  public activation_settle(): void {
    if (this.activating === null) return;
    this.activating.element?.classList.remove('listing-activating');
    this.activating = null;
    barState_clear(this.stateSpan, 'wait');
  }

  /**
   * Stands the press down with the kernel's refusal on the bar: the row
   * returns to the listing it was pressed in, which stayed on stage.
   *
   * @param reason - The kernel's own words.
   */
  public activation_refuse(reason: string): void {
    if (this.activating === null) return;
    this.activation_settle();
    barState_set(this.stateSpan, 'refused', reason.toUpperCase());
  }

  /** The row a press is waiting on, or null. */
  public activating_get(): string | null {
    return this.activating?.key ?? null;
  }

  /** Coalesces order changes across every level into one repaint. */
  private repaint_queue(): void {
    if (this.repaintQueued) return;
    this.repaintQueued = true;
    window.requestAnimationFrame((): void => {
      this.repaintQueued = false;
      this.render();
    });
  }

  /** Paints the blocks: frame seated, field opened, rows drawn, state written. */
  private render(): void {
    this.level.forget();
    const field: HTMLElement = this.host.field_open();
    const whole: boolean = this.level.filter_isEmpty();
    let shown: number = 0;
    let total: number = 0;
    const governed: number = this.blocks.reduce((sum: number, block: ListingBlock<T>): number => sum + block.rows.length, 0);
    if (this.blocks.length > 0 && governed === 0 && this.declaration.empty !== undefined) {
      field.appendChild(this.declaration.empty());
    }
    for (const block of this.blocks) {
      const section: HTMLElement = document.createElement('section');
      section.className = 'listing-block';
      section.dataset['key'] = block.key;
      if (block.header !== undefined) section.appendChild(block.header);
      if (this.declaration.caps === 'each') section.appendChild(this.level.order.caps_mint());
      total += block.rows.length;
      if (this.painter !== null) {
        const kept: T[] = this.level.rows_keep(block.rows, whole);
        shown += kept.length;
        this.painter({ ...block, rows: kept }, section);
      } else {
        const rows: HTMLElement = document.createElement('div');
        rows.className = 'listing-rows';
        shown += this.level.rows_draw(block.rows, block.lead ?? [], rows, whole);
        section.appendChild(rows);
      }
      field.appendChild(section);
    }
    if (!whole && governed > 0 && shown === 0 && this.declaration.filteredEmpty !== undefined) {
      field.appendChild(this.declaration.filteredEmpty(this.level.order.filterText_get()));
    }
    this.level.order.counts_set(shown, total);
    // The numbers are painted after the rows are placed, so a fold, a sort
    // or a re-listing renumbers what is actually on stage.
    listingPills_paint();
    // The rows were rebuilt; the indication is restored onto the new row
    // if it is still on stage, and stood down if the repaint dropped it.
    if (this.claim !== null && !this.claim.restore()) {
      this.claim = null;
      this.zoneVerbs_set([]);
    }
    this.selection_render();
    this.state_render();
    this.shed_fit();
  }

  /** Watches the pane's width, so columns give way and come back as it moves. */
  private shedObserver: ResizeObserver | null = null;
  /** Watches the pane's row zone closing; kept so it can be let go. */
  private modesObserver: MutationObserver | null = null;
  /** Aborted when the listing is let go: every listener it put up hears nothing more. */
  private readonly released: AbortController = new AbortController();

  /**
   * Lets go of everything the listing took: its listeners on the pane's
   * chrome and frame, its two observers, a column drag in hand (whose
   * listeners are on the window), and the field on stage's own observers
   * and listeners. The panel that owns the listing calls it
   * when its pane closes.
   *
   * @example
   * listing.hold_release();
   */
  public hold_release(): void {
    this.released.abort();
    // The field on stage was wired with observers and listeners of its own; the next render would let them go,
    // and a listing let go has no next render.
    this.host.field_release();
    this.shedObserver?.disconnect();
    this.shedObserver = null;
    this.modesObserver?.disconnect();
    this.modesObserver = null;
  }
  /** The width the columns were last fitted to. */
  private shedWidth: number = -1;

  /**
   * Hides every `.roster-cap` element in `caps` whose key is currently in the
   * root level's shed set.
   *
   * @param caps - The caps row element.
   */
  private shedCaps_hide(caps: HTMLElement): void {
    for (const cap of caps.querySelectorAll<HTMLElement>('.roster-cap')) {
      cap.hidden = this.level.shed.has(cap.dataset['key'] ?? '');
    }
  }

  /**
   * Applies a candidate set of shed column keys to the level, updates the
   * grid template and cap visibility, and reports whether the caps row now
   * fits within its client width.
   *
   * @param caps - The caps element being measured.
   * @param keys - The column keys to shed.
   * @returns True when the caps row fits without horizontal overflow.
   */
  private shedKeys_apply(caps: HTMLElement, keys: string[]): boolean {
    this.level.shed_set(keys);
    this.gridHost.style.setProperty('--roster-cols', this.level.template);
    this.shedCaps_hide(caps);
    return caps.scrollWidth <= caps.clientWidth + 1;
  }

  /**
   * Fits the columns to the pane: from every column, the ones with a rank
   * give way lowest first until the caps row no longer runs past the
   * field. A row never runs under the frame's rail, where it was clipped
   * without a word (the operator's black square, 2026-10-14); what stood
   * aside is said on the bar and the COLUMNS block.
   *
   * @param force - Fit again even at the same width.
   */
  private shed_fit(force: boolean = false): void {
    const order: string[] = this.level.shedOrder();
    if (order.length === 0) return;
    if (this.shedObserver === null && typeof ResizeObserver !== 'undefined' && !this.released.signal.aborted) {
      this.shedObserver = new ResizeObserver((): void => this.shed_fit());
      this.shedObserver.observe(this.gridHost);
    }
    const caps: HTMLElement | null = this.declaration.mount.querySelector<HTMLElement>('.roster-order .roster-caps')
      ?? this.declaration.mount.querySelector<HTMLElement>('.roster-caps');
    if (caps === null || caps.clientWidth === 0) return;
    const width: number = caps.clientWidth;
    if (!force && width === this.shedWidth) {
      // Same width: only the caps a repaint may have minted afresh are hidden again.
      this.shedCaps_hide(caps);
      return;
    }
    this.shedWidth = width;
    const before: string = [...this.level.shed].join(',');
    let shed: string[] = [];
    let fits: boolean = this.shedKeys_apply(caps, shed);
    for (const key of order) {
      if (fits) break;
      shed = [...shed, key];
      fits = this.shedKeys_apply(caps, shed);
    }
    if (shed.join(',') !== before) {
      this.columnsBlock_paint();
      if (this.field !== null) this.render();
    }
  }

  /**
   * Indicates one row of the root level, or nothing.
   *
   * @param key - The row's key, or null.
   */
  public row_indicate(key: string | null): void {
    if (key === null) {
      // Whichever level holds it.
      this.claim?.drop();
      const claim: IndicationClaim | null = this.claim;
      this.claim = null;
      if (claim !== null) this.zoneVerbs_set([]);
      return;
    }
    this.level.row_indicate(key);
  }

  /** The indicated row's key at whichever level holds it, or null. */
  public indicated_get(): string | null {
    return this.claim?.key ?? null;
  }

  /**
   * Redraws the indicated row's verbs from their live predicates — a verb
   * whose result is on stage lights, one whose result left goes dark —
   * without re-rendering the listing or telling the pane again.
   */
  public indication_refresh(): void {
    if (this.claim === null) return;
    if (!this.claim.restore()) {
      this.claim = null;
      this.zoneVerbs_set([]);
    }
  }

  /**
   * Shows a readout beside an indicated row's verbs.
   *
   * @param key - The row the readout belongs to.
   * @param text - What to say.
   */
  public readout_show(key: string, text: string | Node): void {
    this.level.readout_show(key, text);
  }

  /**
   * A row's element while it is on stage, for a pane that marks rows
   * between renders (an arrival pulse).
   *
   * @param key - The row's key.
   * @returns The element, or null when the row is not on stage.
   */
  public row_element(key: string): HTMLElement | null {
    return this.level.row_element(key);
  }

  /**
   * The grid template a level's traits declare, for a form that stands on it.
   *
   * @param depth - Which level: 0 for the root, 1 for its child, and so on.
   * @returns The template.
   */
  public template_get(depth: number = 0): string {
    return this.level.template_select(depth);
  }

  /** The field on stage, or null before the first render — for a pane that seats a wait in it. */
  public field_get(): HTMLElement | null {
    return this.host.field_get();
  }

  /**
   * Holds open exactly these rows at a depth, and repaints when rows are
   * on stage. A level with one row opens itself this way; a cohort still
   * arrives folded.
   *
   * @param depth - Which level: 0 for the root, 1 for its child, and so on.
   * @param keys - The keys to hold open there.
   */
  public open_set(depth: number, keys: ReadonlyArray<string>): void {
    this.level.open_set(depth, keys);
    if (this.field !== null) this.render();
  }

  /** Closes every row at every level. Takes effect at the next render. */
  public open_clear(): void {
    this.level.open_clear();
  }

  /**
   * Draws blocks another way, or `null` to return to the grid. A painted
   * block has no grid, so its rows carry no track, no indication and no
   * select-click; the painter owns what a click means. Takes effect at the
   * next `rows_set`: the pane decides when the field is repainted, since
   * something else may be standing on it.
   *
   * @param paint - The painter, or null.
   */
  public painter_set(paint: ListingPainter<T> | null): void {
    this.painter = paint;
  }

  /**
   * Declares, or withdraws, the row verbs after construction: the track
   * is minted or dropped, the template rewritten, and the rows on stage
   * repainted to match.
   *
   * @param actions - The verbs and their track, or null for none.
   */
  public actions_declare(actions: ListingActions<T> | null): void {
    this.level.actions_set(actions);
    this.gridHost.style.setProperty('--roster-cols', this.level.template);
    if (this.field !== null) this.render();
  }

  /** The frame's COLUMNS block, when the pane has one: reads SIZED, resets all. */
  private columnsBlock: HTMLElement | null = null;
  /** Where sized columns are remembered, keyed by the chrome prefix. */
  private columnsPrefix: string | null = null;

  /**
   * Hand-sizeable columns: the grips on the root caps, the device's memory
   * of what was sized, and the COLUMNS block (columns.ts).
   */
  private columns_wire(chrome: ListingChrome | undefined): void {
    this.columnsPrefix = chrome?.prefix ?? null;
    this.columnsBlock = chrome?.root.querySelector<HTMLElement>(`.${chrome.prefix}-columns`) ?? null;
    this.columnsBlock?.addEventListener('click', (): void => this.columns_reset(), { signal: this.released.signal });
    // What this device remembers applies before any row lands.
    if (this.columnsPrefix !== null) {
      for (const [key, px] of columns_read(columnStore_default(), this.columnsPrefix, this.level.traitKeys())) {
        this.level.column_size(key, px);
      }
      this.gridHost.style.setProperty('--roster-cols', this.level.template);
    }
    this.columnsBlock_paint();
    this.grips_ensure();
  }

  /**
   * Wires the grips on the root caps. The caps row is seated when the first
   * rows land, so this runs at construction and again on every render;
   * a grip already wired is left alone.
   */
  private grips_ensure(): void {
    const caps: HTMLElement | null = this.declaration.mount.querySelector<HTMLElement>('.roster-order .roster-caps');
    if (caps === null) return;
    const store: ColumnStore | null = columnStore_default();
    grips_wire(caps, {
      signal: this.released.signal,
      key_read: (cap: HTMLElement): string | null => cap.dataset['key'] ?? null,
      expanse_is: (key: string): boolean => track_isExpanse(this.level.track_find(key) ?? ''),
      floor_measure: (key: string): number => length_px(floor_parse(this.level.track_find(key) ?? '3em'), caps),
      expanseSlack: (): number => {
        const expanse: { key: string; width: string } | null = this.level.expanse_find();
        const cap: HTMLElement | null = expanse === null ? null : caps.querySelector<HTMLElement>(`.roster-cap[data-key="${expanse.key}"]`);
        return cap === null || expanse === null ? 0 : Math.max(0, cap.getBoundingClientRect().width - length_px(floor_parse(expanse.width), caps));
      },
      size: (key: string, px: number): void => this.column_size(key, px, store),
      reset: (key: string): void => this.column_size(key, null, store),
    });
  }

  private column_size(key: string, px: number | null, store: ColumnStore | null): void {
    this.level.column_size(key, px);
    this.gridHost.style.setProperty('--roster-cols', this.level.template);
    if (this.columnsPrefix !== null) column_write(store, this.columnsPrefix, key, px);
    this.columnsBlock_paint();
  }

  /** Every column back to its declaration (the COLUMNS block). */
  public columns_reset(): void {
    const store: ColumnStore | null = columnStore_default();
    for (const key of [...this.level.sized.keys()]) this.column_size(key, null, store);
  }

  /** The trait keys sized by hand, for a readout or a test. */
  public columns_sized(): string[] {
    return [...this.level.sized.keys()];
  }

  private columnsBlock_paint(): void {
    if (this.columnsBlock === null) return;
    const sized: boolean = this.level.sized.size > 0;
    const shed: string[] = [...this.level.shed].map((key: string): string => this.level.label_find(key));
    this.columnsBlock.textContent = `COLUMNS${sized ? ' · SIZED' : ''}${shed.length > 0 ? ` · ${shed.length} HIDDEN` : ''}`;
    this.columnsBlock.classList.toggle('rail-off', !sized && shed.length === 0);
    this.columnsBlock.title = `${sized ? 'columns sized by hand; press to give them all back' : 'drag a cap\'s edge to size its column; a double-press gives one back'}${shed.length > 0 ? `. Hidden for want of room: ${shed.join(', ')} (a wider pane brings them back)` : ''}`;
  }

  /** Shows or hides the filter strip (the mode frame's FILTER, or the language). */
  public filter_toggle(open?: boolean): void {
    this.level.order.strip_toggle(open);
  }

  /**
   * Sets the filter text, as the strip's input would: a readout that acts
   * on this listing (the header's ERRORED figure) filters it by this path.
   * The text holds across the rows arriving, as the strip's does.
   *
   * @param text - The filter (`status:error`, or a plain term), or empty.
   */
  public filter_set(text: string): void {
    // The order owns the text: it syncs the strip's input, opens the strip
    // for a non-empty filter, and tells the level beneath.
    this.level.order.filter_set(text);
  }

  /**
   * The filter as it stands, empty when the field is showing everything.
   *
   * A pane's own field verb needs to know: acting on "what is shown" means
   * the filtered set while a filter is on, and the WHOLE answer when none
   * is — never the subset that happens to be unfolded, since folding is a
   * way of looking rather than a way of choosing.
   *
   * @returns The filter text.
   */
  public filterText_get(): string {
    return this.level.order.filterText_get();
  }

  /** The FILTER block reads the strip's state, like every mode block. */
  private filterBlock_sync(): void {
    if (this.filterBlock === null) return;
    const on: boolean = this.level.order.strip_isOpen();
    this.filterBlock.textContent = on ? 'FILTER ON' : 'FILTER OFF';
    this.filterBlock.classList.toggle('rail-off', !on);
  }

  /**
   * Turns SELECT on or off. Turning it off clears nothing: the selection
   * is the field's until the field changes.
   *
   * @param on - Whether to select; omitted flips the mode.
   */
  public select_toggle(on?: boolean): void {
    if (this.declaration.selection === undefined) return;
    this.selecting = on ?? !this.selecting;
    // Entering or leaving the mode is the operator's hand on the frame:
    // the indication standing down must not retract it.
    this.zoneOpened = false;
    if (this.claim !== null) this.row_indicate(null);
    this.declaration.mount.classList.toggle('listing-selecting', this.selecting);
    this.selectBlock?.classList.toggle('rail-off', !this.selecting);
    if (this.selectBlock !== null) this.selectBlock.textContent = this.selecting ? 'SELECT ON' : 'SELECT OFF';
    this.selection_render();
    this.state_render();
  }

  /** Whether SELECT is on. */
  public select_isOn(): boolean {
    return this.selecting;
  }

  /** The selected keys, in selection order. */
  public selection_get(): string[] {
    return [...this.selection.keys()];
  }

  /**
   * A row was clicked: while SELECT is on, toggles its membership of the
   * selection and answers true; otherwise answers false and the click
   * means what it would have meant.
   */
  private selection_gather(key: string, row: T): boolean {
    if (!this.selecting) return false;
    if (this.selection.has(key)) this.selection.delete(key);
    else this.selection.set(key, row);
    this.selection_render();
    this.state_render();
    return true;
  }

  /** Paints the selection: the marked rows, and the zone's verbs. */
  private selection_render(): void {
    for (const key of this.level.keysOnStage_list()) {
      this.level.row_element(key)?.classList.toggle('listing-selected', this.selection.has(key));
    }
    if (this.zone === null) return;
    if (!this.selecting) {
      // While SELECT is off the zone is the indicated row's alone; with
      // nothing indicated it is empty.
      if (this.claim === null) this.zoneVerbs_set([]);
      return;
    }
    const rows: Array<[string, T]> = [...this.selection.entries()];
    const offered: ReadonlyArray<ListingAction<void>> =
      rows.length > 0 ? this.declaration.selection?.verbs(rows) ?? [] : [];
    this.zoneVerbs_set(offered.length === 0 ? [] : [...actionCell_build<void>(undefined, offered).childNodes]);
  }

  /**
   * Binds the zone to its frame: a press on any other block of the frame
   * makes the frame the operator's, so the zone emptying no longer
   * retracts it; and the frame retracting — Esc, the strip, a touch on the
   * field — un-indicates the row, since a row's verbs that nobody can see
   * are not on offer.
   */
  private zone_wire(): void {
    const zone: HTMLElement | null = this.zone;
    const pane: HTMLElement | null = this.zonePane_get();
    // A detached listing has no pane to watch yet. It is wired on the first
    // paint that finds one instead, so a listing built before it is in the
    // document still stands its row down when the frame closes.
    if (zone === null || pane === null || this.wired) return;
    this.wired = true;
    // Capture phase: the block's own handler may empty the zone (SELECT
    // stands the indication down), and the claim has to be in before it.
    zone.closest<HTMLElement>('.mode-frame')?.addEventListener('click', (event: Event): void => {
      if (event.target instanceof Node && zone.contains(event.target)) return;
      this.zoneOpened = false;
    }, { capture: true, signal: this.released.signal });
    const observer: MutationObserver = new MutationObserver((): void => {
      if (pane.dataset['modes'] === 'open') return;
      this.zoneOpened = false;
      if (this.claim !== null) this.row_indicate(null);
    });
    observer.observe(pane, { attributes: true, attributeFilter: ['data-modes'] });
    this.modesObserver = observer;
  }

  /**
   * Draws verbs in the row zone, or empties it.
   *
   * Verbs arriving open the frame; the last of them leaving retracts it
   * when their arrival is what opened it.
   *
   * @param capsules - The verbs, built by `actionCell_build`; none empties.
   */
  private zoneVerbs_set(capsules: ReadonlyArray<Node>): void {
    const zone: HTMLElement | null = this.zone;
    if (zone === null) return;
    zone.replaceChildren(...capsules);
    zone.hidden = capsules.length === 0;
    // The listing may have joined the document since it was built.
    if (!this.wired) this.zone_wire();
    const pane: HTMLElement | null = this.zonePane_get();
    if (pane === null) return;
    if (capsules.length > 0) {
      if (pane.dataset['modes'] !== 'open') {
        pane.dataset['modes'] = 'open';
        this.zoneOpened = true;
      }
      return;
    }
    if (this.zoneOpened) {
      this.zoneOpened = false;
      delete pane.dataset['modes'];
    }
  }

  /**
   * Says something beneath the zone's verbs; replaces what was said before.
   *
   * @param text - The readout.
   */
  private zoneReadout_set(text: string | Node): void {
    const zone: HTMLElement | null = this.zone;
    if (zone === null) return;
    zone.querySelector('.listing-readout')?.remove();
    const readout: HTMLSpanElement = document.createElement('span');
    readout.className = 'listing-readout';
    readout.append(text);
    zone.appendChild(readout);
    zone.hidden = false;
  }

  /** How many selected rows are on stage under the current filter. */
  private selectionShown_count(): number {
    let shown: number = 0;
    for (const key of this.selection.keys()) {
      if (this.level.row_element(key) !== null) shown += 1;
    }
    return shown;
  }

  /** Rewrites the state line from the façade's parts, through the composer. */
  public state_refresh(): void {
    this.state_render();
  }

  private state_render(): void {
    if (this.stateSpan === null) return;
    const parts: ListingStateParts = {
      filter: this.level.order.summary(),
      selecting: this.selecting,
      selected: this.selection.size,
      shown: this.selectionShown_count(),
      shed: this.level.shed.size,
    };
    const text: string | null =
      this.declaration.state !== undefined ? this.declaration.state(parts) : listingState_compose(parts);
    if (text === null) return;
    this.stateSpan.textContent = text;
  }
}

/**
 * Mints the row zone into the mode frame that frames the mount's field,
 * placed above the frame's fill so it stands beneath the field's own
 * blocks; null when the field has no frame.
 *
 * The frame is the one beside the mount, in the same field element — a
 * pane may carry two framed fields (a scene and a roster), and only the
 * roster's frame is the roster's.
 *
 * @param mount - The listing region.
 * @param prefix - The pane's block prefix, for a `<prefix>-row-zone` class
 *   a scenario can find the zone by.
 * @returns The zone, or null.
 */
function zone_mint(mount: HTMLElement, prefix: string | undefined): HTMLElement | null {
  const frame: HTMLElement | null = mount.parentElement?.querySelector<HTMLElement>(':scope > .mode-frame') ?? null;
  if (frame === null) return null;
  const zone: HTMLSpanElement = document.createElement('span');
  zone.className = prefix === undefined ? 'listing-zone' : `listing-zone ${prefix}-row-zone`;
  zone.hidden = true;
  const fill: HTMLElement | null = frame.querySelector<HTMLElement>(':scope > .mode-fill');
  if (fill !== null) frame.insertBefore(zone, fill);
  else frame.appendChild(zone);
  return zone;
}

/**
 * The default state line: SELECT while selecting, the filter's summary,
 * and how many are selected — with how many of those are on stage when a
 * filter hides some, since a verb acts on the whole selection.
 *
 * @param parts - The façade's parts.
 * @returns The line, empty when there is nothing to say.
 */

export function listingState_compose(parts: ListingStateParts): string {
  const words: string[] = [];
  if (parts.selecting) words.push('SELECT');
  if (parts.filter !== '') words.push(parts.filter);
  if ((parts.shed ?? 0) > 0) words.push(`${parts.shed} COLUMN${parts.shed === 1 ? '' : 'S'} HIDDEN`);
  if (parts.selected > 0) {
    words.push(
      parts.shown === parts.selected
        ? `${parts.selected} SELECTED`
        : `${parts.selected} SELECTED · ${parts.shown} SHOWN`,
    );
  }
  return words.join(' · ');
}
