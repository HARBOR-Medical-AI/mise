/**
 * @jest-environment jsdom
 */
/**
 * @file A field that holds more than it shows says so: the chip's words,
 * its counts in rows and in lines, and its standing at the field's foot.
 */
import { describe, it, expect, jest } from '@jest/globals';
import { more_wire, moreLabel_default, linesBelow_count, rowsBelow_count } from '../../src/features/roster/more.js';
import { ListingHost } from '../../src/features/roster/host.js';
import type { RosterOrder } from '../../src/features/roster/order.js';

/** jsdom lays nothing out: a field is given its geometry by hand. */
const field_make = (scrollHeight: number, clientHeight: number, scrollTop: number = 0): HTMLElement => {
  const field: HTMLElement = document.createElement('div');
  Object.defineProperty(field, 'scrollHeight', { get: (): number => scrollHeight, configurable: true });
  Object.defineProperty(field, 'clientHeight', { get: (): number => clientHeight, configurable: true });
  Object.defineProperty(field, 'scrollTop', { get: (): number => scrollTop, set: (): void => undefined, configurable: true });
  field.style.lineHeight = '20px';
  return field;
};

describe('a field says it holds more', () => {
  it('reads ▼ N MORE below the view and ▲ TOP at the foot', () => {
    expect(moreLabel_default(7, false)).toBe('▼ 7 MORE');
    expect(moreLabel_default(0, true)).toBe('▲ TOP');
  });

  it('counts the lines of text that lie below the view', () => {
    expect(linesBelow_count(field_make(1000, 200, 0))).toBe(40);
    expect(linesBelow_count(field_make(1000, 200, 790))).toBe(1);
    expect(linesBelow_count(field_make(100, 200, 0))).toBe(0);
  });

  it('counts the rows that start at or below the foot', () => {
    const field: HTMLElement = field_make(1000, 200);
    field.getBoundingClientRect = (): DOMRect => ({ bottom: 200, top: 0, left: 0, right: 100, width: 100, height: 200, x: 0, y: 0, toJSON: (): unknown => ({}) });
    for (const top of [10, 150, 199, 210, 400]) {
      const row: HTMLElement = document.createElement('div');
      row.className = 'listing-row';
      row.getBoundingClientRect = (): DOMRect => ({ top, bottom: top + 20, height: 20, left: 0, right: 100, width: 100, x: 0, y: top, toJSON: (): unknown => ({}) });
      field.appendChild(row);
    }
    expect(rowsBelow_count(field, '.listing-row')).toBe(3);
  });

  it('mints the chip at the field\'s foot, hidden while everything is in view, wearing the names given', () => {
    const field: HTMLElement = field_make(100, 200);
    document.body.appendChild(field);
    const chip: HTMLButtonElement = more_wire(field, { className: 'frame-more' });
    expect(field.classList.contains('holds-more')).toBe(true);
    expect(field.dataset['more']).toBe('wired');
    expect(chip.className).toBe('more-chip frame-more');
    expect(chip.hidden).toBe(true);
    expect(field.lastElementChild).toBe(chip);
  });

  it('shows the chip with the field\'s own words when content lies below, and a press does what it was given', () => {
    const field: HTMLElement = field_make(1000, 200, 0);
    document.body.appendChild(field);
    let pressed: number = 0;
    const chip: HTMLButtonElement = more_wire(field, { label: (below: number): string => `+${below} MORE · ON STAGE`, press: (): void => { pressed += 1; } });
    expect(chip.hidden).toBe(false);
    expect(chip.textContent).toBe('+40 MORE · ON STAGE');
    chip.click();
    expect(pressed).toBe(1);
  });
});

describe('a wired field lets go when its owner does', () => {
  /** Observers made while a field is wired, with what disconnected them. */
  function observers_watch(): { made: Array<{ kind: string; disconnected: number }>; restore: () => void } {
    const made: Array<{ kind: string; disconnected: number }> = [];
    const kinds: Array<'MutationObserver' | 'ResizeObserver'> = ['MutationObserver', 'ResizeObserver'];
    const saved: Record<string, unknown> = {};
    for (const kind of kinds) {
      saved[kind] = (globalThis as Record<string, unknown>)[kind];
      (globalThis as Record<string, unknown>)[kind] = class {
        private readonly mark: { kind: string; disconnected: number } = { kind, disconnected: 0 };
        public constructor(_callback: unknown) { made.push(this.mark); }
        public observe(): void { /* recorded by construction */ }
        public disconnect(): void { this.mark.disconnected += 1; }
      };
    }
    return { made, restore: (): void => { for (const kind of kinds) (globalThis as Record<string, unknown>)[kind] = saved[kind]; } };
  }

  it('disconnects both observers once when its signal aborts', () => {
    const watch = observers_watch();
    try {
      const field: HTMLElement = field_make(1000, 200, 0);
      document.body.appendChild(field);
      const owner: AbortController = new AbortController();
      more_wire(field, { rows: '.listing-row', signal: owner.signal });
      expect(watch.made.map((one) => one.kind).sort()).toEqual(['MutationObserver', 'ResizeObserver']);
      expect(watch.made.every((one) => one.disconnected === 0)).toBe(true);
      owner.abort();
      expect(watch.made.every((one) => one.disconnected === 1)).toBe(true);
    } finally {
      watch.restore();
    }
  });

  it('answers no scroll, wheel, finger or flare once aborted: the chip and the edges stand still', () => {
    let top: number = 0;
    const field: HTMLElement = field_make(1000, 200, 0);
    Object.defineProperty(field, 'scrollTop', { get: (): number => top, set: (): void => undefined, configurable: true });
    document.body.appendChild(field);
    const owner: AbortController = new AbortController();
    const chip: HTMLButtonElement = more_wire(field, { label: (below: number, atFoot: boolean): string => (atFoot ? 'FOOT' : `${below} MORE`), signal: owner.signal });
    expect(chip.textContent).toBe('40 MORE');
    owner.abort();
    top = 800;
    field.dispatchEvent(new Event('scroll'));
    field.dispatchEvent(new Event('scrollend'));
    field.dispatchEvent(new WheelEvent('wheel', { deltaY: 40 }));
    const touch = (type: string, y: number): Event => Object.assign(new Event(type), { touches: [{ clientY: y }] });
    field.dispatchEvent(touch('touchstart', 300));
    field.dispatchEvent(touch('touchmove', 100));
    expect(chip.textContent).toBe('40 MORE');
    expect(field.dataset['edge']).toBeUndefined();
    field.dataset['edge'] = 'bottom';
    const flareEnd: Event = Object.assign(new Event('animationend'), { animationName: 'edge-flare-bottom' });
    field.dispatchEvent(flareEnd);
    expect(field.dataset['edge']).toBe('bottom');
    const scrolled = jest.fn();
    field.scrollBy = scrolled as unknown as typeof field.scrollBy;
    chip.click();
    expect(scrolled).not.toHaveBeenCalled();
  });

  it('answers them while wired: the same events move the chip and flare the edge', () => {
    let top: number = 0;
    const field: HTMLElement = field_make(1000, 200, 0);
    Object.defineProperty(field, 'scrollTop', { get: (): number => top, set: (): void => undefined, configurable: true });
    document.body.appendChild(field);
    const chip: HTMLButtonElement = more_wire(field, { label: (below: number, atFoot: boolean): string => (atFoot ? 'FOOT' : `${below} MORE`), signal: new AbortController().signal });
    top = 800;
    field.dispatchEvent(new Event('scroll'));
    expect(chip.textContent).toBe('FOOT');
    field.dispatchEvent(new Event('scrollend'));
    expect(field.dataset['edge']).toBe('bottom');
  });
});

describe('a listing that renders again lets go of the field it replaces', () => {
  it('keeps one live pair of observers however often it renders', () => {
    const live: Set<object> = new Set();
    const saved = { m: globalThis.MutationObserver, r: (globalThis as Record<string, unknown>)['ResizeObserver'] };
    class Counted { public constructor(_callback: unknown) { live.add(this); } public observe(): void { /* counted on construction */ } public disconnect(): void { live.delete(this); } }
    (globalThis as Record<string, unknown>)['MutationObserver'] = Counted;
    (globalThis as Record<string, unknown>)['ResizeObserver'] = Counted;
    try {
      const container: HTMLElement = document.createElement('div');
      document.body.appendChild(container);
      // The frame's own part: everything after it goes, as `host_prepare` does.
      const order = { host_prepare: (mount: HTMLElement): void => { mount.replaceChildren(); } } as unknown as RosterOrder<unknown>;
      const host: ListingHost<unknown> = new ListingHost<unknown>(container, order);
      host.field_open();
      expect(live.size).toBe(2);
      host.field_open();
      host.field_open();
      expect(live.size).toBe(2);
    } finally {
      (globalThis as Record<string, unknown>)['MutationObserver'] = saved.m;
      (globalThis as Record<string, unknown>)['ResizeObserver'] = saved.r;
    }
  });
});

