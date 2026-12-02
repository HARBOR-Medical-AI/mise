/**
 * @file The console's drawer: its height dragged and kept, its zoom over the whole stage and back, and the zoom the language reaches.
 *
 * Key components:
 * - `drawer_wire`, `zoom_wire`: the drawer's height and its zoom.
 * - `consoleZoom_toggle`, `consoleZoomSet_install`: the zoom the language reaches.
 *
 * Typical usage:
 * ```ts
 * consoleZoomSet_install(zoom_wire(terminal));
 * ```
 *
 * Dependencies: the console terminal (`console/terminal.ts`), the header's resting height (`headerChrome.ts`).
 *
 * @module
 */
import { headerHeight_track, headerRestHeight } from './headerChrome.js';
import { paneInstance_get } from './panes.js';
import { sound_play } from './sounds.js';
import { ArgusTerminal } from '../console/terminal.js';
import { element_require } from '../frame/dom.js';

/** Console zoom, exposed for the language (the bar carries no control). */
export let consoleZoom_set: (pane: string | null) => void = () => undefined;

/**
 * Installs the console's zoom, once the terminal it zooms is built.
 *
 * @param zoom - Zooms a pane (or the console, or the dashboard) over the stage; null restores.
 *
 * @example
 * ```ts
 * consoleZoomSet_install(zoom_wire(terminal));
 * ```
 */
export function consoleZoomSet_install(zoom: (pane: string | null) => void): void {
  consoleZoom_set = zoom;
}

export function consoleZoom_toggle(): void {
  consoleZoom_set(document.body.dataset['zoom'] === 'console' ? null : 'console');
}

/** Shortest the console may be dragged, so its strip stays grabbable. */
export const DRAWER_MIN_HEIGHT_PX: number = 120;

/**
 * Space kept above a dragged console.
 *
 * Enough for the page header and the drawer's own bar, so a console pulled
 * to its limit still shows the controls that shrink it again.
 */
export const DRAWER_HEADROOM_PX: number = 96;

/**
 * Wires the tactical drawer: the lid's bar-10 segment toggles the console,
 * the mars pill retracts it, and the access strip drag-resizes it. The
 * bar-10 segment beckons while the drawer is closed, and stops the moment
 * attention belongs to the open console, per the prototype's design.
 *
 * @param drawer - The drawer element containing the terminal.
 * @param strip - The access strip below the terminal (drag to resize).
 * @param toggle - The lid's bar-10 segment (click to toggle).
 * @param close - The mars close pill in the drawer header.
 * @param terminal - The terminal to refit after size changes.
 *
 * @example
 * ```ts
 * s.consoleClosed_set = drawer_wire(
 * ```
 */
export function drawer_wire(
  drawer: HTMLElement,
  strip: HTMLElement,
  toggle: HTMLElement,
  terminal: ArgusTerminal,
): (closed: boolean) => void {
  // A drag leaves an inline height on the drawer, which would defeat the
  // closed class; stash it while closed and restore it on reopen.
  let openHeight: string = '';
  const closed_set = (closed: boolean): void => {
    if (closed) {
      openHeight = drawer.style.height;
      drawer.style.height = '';
    } else if (openHeight !== '') {
      drawer.style.height = openHeight;
    }
    // The closed-state beckon is pure CSS on the lid's end block
    // (#drawer.drawer-closed ~ .bar-panel .bar-10). Stamping a filter class
    // on the whole bar here made every segment pulse against the static
    // elbow arm it joins.
    drawer.classList.toggle('drawer-closed', closed);
    sound_play('audio3');
    if (!closed) {
      terminal.size_fit();
      terminal.focus_take();
    }
  };

  toggle.addEventListener('click', (): void =>
    closed_set(!drawer.classList.contains('drawer-closed')),
  );

  let dragStartY: number = 0;
  let dragStartHeight: number = 0;
  let dragging: boolean = false;
  // Pointer events, captured: a finger drags the strip as a mouse does (a
  // phone sent no mouse events, and the console's foot would not move).
  strip.addEventListener('pointerdown', (event: PointerEvent): void => {
    dragging = true;
    dragStartY = event.clientY;
    dragStartHeight = drawer.getBoundingClientRect().height;
    // Dragging steers the height directly; the zoom transition would lag it.
    drawer.classList.add('drawer-dragging');
    strip.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  strip.addEventListener('pointermove', (event: PointerEvent): void => {
    if (!dragging) {
      return;
    }
    // The strip floats above the lid, so pulling it down grows the console.
    // The only bounds are the ones the screen imposes: a floor so the strip
    // stays grabbable, and a ceiling so the console cannot push its own
    // header off the top. Everything between is the operator's to choose.
    const ceiling: number = Math.max(DRAWER_MIN_HEIGHT_PX, window.innerHeight - DRAWER_HEADROOM_PX);
    const wanted: number = dragStartHeight + (event.clientY - dragStartY);
    const height: number = Math.min(Math.max(DRAWER_MIN_HEIGHT_PX, wanted), ceiling);
    drawer.style.height = `${height}px`;
    terminal.size_fit();
  });
  const drag_end = (): void => {
    dragging = false;
    drawer.classList.remove('drawer-dragging');
  };
  strip.addEventListener('pointerup', drag_end);
  strip.addEventListener('pointercancel', drag_end);

  return closed_set;
}

/**
 * Wires pane zoom: any control carrying data-pane names a pane, and
 * activating it zooms that pane to the full viewport — the gutter glides
 * off stage left, the header off stage top. Esc (or the same control
 * again) restores the composition, which zoom never touches: zoom is a
 * modifier over the layout, not a layout of its own.
 *
 * @param terminal - The terminal to refit once the glide settles.
 *
 * @example
 * ```ts
 * consoleZoomSet_install(zoom_wire(s.terminal));
 * ```
 */
export function zoom_wire(terminal: ArgusTerminal): (pane: string | null) => void {
  const body: HTMLElement = document.body;
  const header: HTMLElement | null = document.querySelector<HTMLElement>('.wrap:not(#gap)');
  // The header state set aside for the duration of a zoom (see below).
  let headerBeforeZoom: string | undefined;

  const zoom_set = (pane: string | null): void => {
    for (const marked of document.querySelectorAll('.pane-zoomed, .pane-zoomed-path')) {
      marked.classList.remove('pane-zoomed', 'pane-zoomed-path');
    }
    if (pane === null) {
      delete body.dataset['zoom'];
      // Give the header back the state zoom set aside.
      if (headerBeforeZoom !== undefined) {
        body.dataset['header'] = headerBeforeZoom;
        headerBeforeZoom = undefined;
      }
    } else {
      // A scrolled page would carry its offset into the clamped zoom view,
      // hiding the pane's top edge; zoom always starts from the origin.
      window.scrollTo(0, 0);
      // Zoom presents from the header-present geometry: its own slide is the
      // one that reclaims the header's space. If the header is already away it
      // has slid the wrap up once already, so leaving that state on with zoom
      // slides the pane up twice — its top frame, and its controls, off the
      // page. Set the away state aside for the duration; restore it on unzoom.
      // Synchronous with the data-zoom set below, so no header flash paints.
      if (body.dataset['header'] === 'away') {
        headerBeforeZoom = 'away';
        delete body.dataset['header'];
        // The header is mid-slide as its away state clears, so it cannot be
        // measured now; use its last rested extent for the slide distance.
        if (headerRestHeight > 0) body.style.setProperty('--zoom-header-height', `${headerRestHeight}px`);
      } else if (header !== null) {
        // The header's height is content-driven; measure its viewport bottom
        // (not offsetHeight — the first bar's top margin collapses OUT of the
        // wrap, and an offsetHeight slide left that margin's worth of header
        // crushed on stage).
        headerHeight_track(header, body);
      }
      body.dataset['zoom'] = pane;
      // A tree pane's zoom marks its leaf AND the split path above it:
      // hiding siblings alone left the leaf imprisoned in its old cell
      // (half a pane of graph, half a pane of nothing) — every ancestor
      // box on the path must also yield its full region.
      const mount: HTMLElement | undefined = paneInstance_get(pane)?.mount;
      const leaf: HTMLElement | null = mount?.parentElement ?? null;
      leaf?.classList.add('pane-zoomed');
      let ancestor: HTMLElement | null = leaf?.parentElement ?? null;
      while (ancestor !== null && ancestor.id !== 'layout-root') {
        ancestor.classList.add('pane-zoomed-path');
        ancestor = ancestor.parentElement;
      }
    }
    // The capsule is a toggle and must read as its next action.
    for (const capsule of document.querySelectorAll<HTMLElement>('.drawer-zoom')) {
      capsule.textContent = pane !== null && capsule.dataset['pane'] === pane ? 'RESTORE' : 'ZOOM';
    }
    sound_play('audio3');
  };
  // While zoomed, the thin top strip is the restore control (the
  // header-away listener yields to the zoom state).
  element_require('header-restore').addEventListener('click', (): void => {
    if (body.dataset['zoom'] !== undefined) {
      zoom_set(null);
    }
  });

  // Delegated: pane instances (and their zoom capsules) arrive live.
  document.addEventListener('click', (event: Event): void => {
    const target: EventTarget | null = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const control: HTMLElement | null = target.closest<HTMLElement>('[data-pane]');
    if (control === null) {
      return;
    }
    const pane: string = control.dataset['pane'] ?? '';
    if (pane === '') {
      return;
    }
    zoom_set(body.dataset['zoom'] === pane ? null : pane);
  });

  window.addEventListener('keydown', (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && body.dataset['zoom'] !== undefined) {
      zoom_set(null);
      // One press, one level: the header-restore listener must not also
      // consume this Esc.
      event.stopImmediatePropagation();
    }
  });

  element_require('drawer').addEventListener('transitionend', (event: Event): void => {
    if ((event as TransitionEvent).propertyName === 'height') {
      terminal.size_fit();
    }
  });
  return zoom_set;
}
