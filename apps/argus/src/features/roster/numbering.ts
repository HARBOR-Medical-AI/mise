/**
 * @file The session's numbering of rows: which listing the session's numbers count (`@N`), and the index pills every listing paints from it.
 *
 * Key components:
 * - `listingNumbering_set`, `listingNumbering_get`: the numbering, as the session last said it.
 * - `handle_render`: a numbered handle as a pill says it.
 * - `listingPills_paint`: every listing's index pills repainted from it.
 *
 * Typical usage:
 * ```ts
 * listingNumbering_set(numbering.id, numbering.source, numbering.handles);
 * ```
 *
 * Dependencies: the DOM.
 *
 * @module
 */

/**
 * One numbered row as the kernel tells it: its kind, its place, its address.
 *
 * @example
 * ```ts
 * const handle: NumberedHandle | undefined = held === undefined ? undefined : numberedHandle_find(held);
 * ```
 */
export interface NumberedHandle {
  kind: string;
  ordinal: number;
  address: string;
}

/** Which listing the session's numbers currently count. */
let numbering: { source: string; handles: ReadonlyArray<NumberedHandle> } | null = null;

/** Address to the handle that reaches it, rebuilt whenever the numbering changes. */
let handleByAddress: Map<string, NumberedHandle> = new Map();

/** How wide each kind's sequence runs, so its codes pad alike. */
let widthByKind: Map<string, number> = new Map();

/**
 * Takes the session's numbering, and repaints every pill on the surface.
 *
 * @param held - What the kernel says is numbered, or null for nothing.
 *
 * @example
 * ```ts
 * listingNumbering_set({ source: numbering.source, handles: numbering.handles });
 * ```
 */
export function listingNumbering_set(
  held: { source: string; handles: ReadonlyArray<NumberedHandle> } | null,
): void {
  numbering = held;
  handleByAddress = new Map();
  widthByKind = new Map();
  if (held !== null) {
    for (const handle of held.handles) {
      // First wins: a listing that holds the same address twice numbers the
      // first, which is the one the handle reaches.
      if (!handleByAddress.has(handle.address)) handleByAddress.set(handle.address, handle);
      widthByKind.set(handle.kind, Math.max(widthByKind.get(handle.kind) ?? 0, `${handle.ordinal}`.length));
    }
  }
  listingPills_paint();
}

/**
 * What the surface believes is numbered, for a readout that says so.
 *
 * @example
 * ```ts
 * const numbering = listingNumbering_get();
 * ```
 */
export function listingNumbering_get(): { source: string; handles: ReadonlyArray<NumberedHandle> } | null {
  return numbering;
}

/**
 * Draws a handle the way the operator types it: the kind, then the place
 * zero-padded to the width its sequence needs, never fewer than three.
 *
 * @param handle - The row's handle.
 * @returns The code, such as `SER003`.
 *
 * @example
 * ```ts
 * pill.textContent = handle_render(handle);
 * ```
 */
export function handle_render(handle: NumberedHandle): string {
  const width: number = Math.max(3, widthByKind.get(handle.kind) ?? 0);
  return `${handle.kind}${`${handle.ordinal}`.padStart(width, '0')}`;
}

/**
 * Paints every index pill on the surface.
 *
 * Two numbers can stand in this cell and they are not the same thing. A
 * row the session's last answer holds wears the number `@N` reaches, LIT:
 * what you read is what you type. Every other row wears its own place in
 * the listing, dim — a counter, useful for reading and not a promise that
 * anything answers to it. The distinction is the hue, not the digits.
 *
 * Numbers are zero-padded to the widest in their listing, so the column is
 * a column rather than a ragged edge, and a row's digits do not shift as
 * the listing grows past ten.
 *
 * @example
 * ```ts
 * listingPills_paint();
 * ```
 */
export function listingPills_paint(): void {
  // Grouped by the element each row actually sits in, not by a container
  // class: a child level mounts its rows in its own group, and a paint that
  // only knew the root's container left every nested listing unpadded.
  const groups: Map<HTMLElement, HTMLElement[]> = new Map();
  for (const pill of document.querySelectorAll<HTMLElement>('.listing-index')) {
    const row: HTMLElement | null = pill.closest<HTMLElement>('.listing-row');
    const parent: HTMLElement | null = row?.parentElement ?? null;
    if (row === null || parent === null) continue;
    if (row.classList.contains('listing-lead')) {
      // A lead row stands outside the order — `..` is the way out of the
      // listing, not the first thing in it — so it keeps the cell, empty.
      pill.textContent = '';
      pill.classList.remove('numbered');
      continue;
    }
    // The blocks of one field count as one: a roster led by a NEW block
    // counts on through it, not 1 then 001 again.
    const block: boolean = parent.classList.contains('listing-rows') && parent.parentElement?.classList.contains('listing-block') === true;
    const key: HTMLElement = block ? (parent.closest<HTMLElement>('.listing-field') ?? parent) : parent;
    const held: HTMLElement[] | undefined = groups.get(key);
    if (held === undefined) groups.set(key, [row]); else held.push(row);
  }

  for (const rows of groups.values()) {
    // A row the session reaches wears its HANDLE, lit — the code the
    // operator types. Every other row counts itself, dim, padded to the
    // group so the column stays a column: a counter, and since a bare
    // number is nothing the operator can type, plainly not a promise.
    const width: number = `${Math.max(rows.length, 1)}`.length;
    rows.forEach((row: HTMLElement, at: number): void => {
      const pill: HTMLElement | null = row.querySelector<HTMLElement>('.listing-index');
      if (pill === null) return;
      const address: string | undefined = pill.dataset['address'];
      const handle: NumberedHandle | undefined = address === undefined ? undefined : handleByAddress.get(address);
      pill.textContent = handle === undefined ? `${at + 1}`.padStart(width, '0') : handle_render(handle);
      pill.classList.toggle('numbered', handle !== undefined);
    });
  }
}

/**
 * The handle the session's numbering gives an address, when it gives one.
 *
 * @param address - The row's address.
 * @returns Its handle, or undefined.
 *
 * @example
 * ```ts
 * const handle: NumberedHandle | undefined = numberedHandle_find('/home/ada/data');
 * ```
 */
export function numberedHandle_find(address: string): NumberedHandle | undefined {
  return handleByAddress.get(address);
}
