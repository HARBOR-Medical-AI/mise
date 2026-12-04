/**
 * @file The scene-disposal lane: what a closed scene lets go of, measured in a
 * real browser rather than inferred.
 *
 * The page is loaded again first, with every WebGL context it makes watched
 * from its first script on: each context is kept by the watch (strongly,
 * until a scene's judgement is made, so the collector can never pass for
 * disposal), and each draw it makes is counted.
 *
 * Each round opens the image viewer on this run's own synthesized series (its
 * stack, then its SLAB scene), a /bin diagram, the DAG of the feed this run
 * rooted on that series, and the universe, and closes each. While a scene
 * stands, its WebGL context must stand with it and draw; once its pane
 * closes, every context it made must already be lost: that is disposal, not
 * the collector, letting it go. A scene its pane keeps (the primary DAG, the
 * universe) must show again on the context the watch already saw, one that
 * has drawn, none made anew; the lane never asks a canvas for its context,
 * which would make the very thing it certifies. After each round the
 * console's scrollback is cleared (the lines the lane typed are not a scene's),
 * the page's garbage is collected and its heap read. Twenty rounds are
 * measured: the baseline is the median heap of rounds 6–8, once caches and
 * compiled code are warm; the median of the last three stands within a tenth
 * of it; the robust (Theil–Sen) climb from round 9 on is under a tenth of a
 * megabyte a round, so one spike cannot swing it; and the
 * window and the document hold the listeners they held. Last, a viewer stays
 * open while a second one beside it closes, and must go on standing and
 * drawing.
 *
 * Synthetic data only: the series, the volume and the feed are the ones this
 * run put on the e2e identity and removes at its end. A series or a feed
 * named in the environment is not used here, and a run without its own
 * fixtures fails the lane rather than skipping it.
 *
 * Key components:
 * - sceneDisposal_run: the lane, its checks made through the suite's `check`.
 * - sceneCycle_code: the in-page body of one scene opened and closed.
 * - rounds_read, heap_judge: how many rounds, and what the heap's readings say.
 *
 * Typical usage:
 * ```js
 * await sceneDisposal_run({ evalIn, page, check, series, volume, feed: fixtureFeed });
 * ```
 *
 * Dependencies: the suite's page and its in-page helpers (`console_input`, `console_settled`, `console_idle`).
 *
 * @module
 */

/** The rounds measured: the least the lane runs, and how many it runs unless more are asked. */
const ROUNDS_LEAST = 20;
/** The rounds (1-based, inclusive) whose median heap is the baseline: the page's caches and compiled code are warm by then. */
const BASELINE_ROUNDS = [6, 8];
/** The last this many rounds' median heap is the final reading. */
const FINAL_ROUNDS = 3;
/** The first round of the trend; it runs to the last. */
const TREND_FROM = 9;
/** How far the final reading may stand above the baseline, as a share of it. */
const HEAP_SLACK = 0.10;
/** The robust (Theil–Sen) climb per round over the trend's rounds from which the heap is called rising. */
const TREND_LIMIT_BYTES = 0.1 * 1024 * 1024;
/** One mebibyte, for the words. */
const MIB = 1024 * 1024;

/**
 * The watch, as a script of its own: put on the page before its first script
 * runs, and again (where it is absent) at the head of every in-page body.
 * Every WebGL context made is listed with the label of the scene opening when
 * it was made, its canvas, and a count of its draws, each counted once the
 * draw has returned (a draw that throws is not one); the list holds each
 * context strongly until `release()` lets the collector have it.
 */
export const TRACKER_INSTALL = `
  if (!window.__glTrack) {
    const live = [];
    const DRAWS = ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements'];
    const track = {
      live,
      label: 'before',
      context: (one) => one.held ?? one.ref.deref(),
      release: () => { for (const one of live) one.held = null; },
    };
    window.__glTrack = track;
    const seen = (context, canvas, type) => {
      if (live.some((one) => track.context(one) === context)) return;
      const by = (new Error().stack ?? '').split('\\n').slice(3, 8).map((l) => l.trim().replace(/^at /, '').replace(/https?:[^ )]*\\//g, '')).join(' < ');
      const entry = { ref: new WeakRef(context), held: context, label: track.label, canvas: new WeakRef(canvas), size: (canvas.width ?? 0) + 'x' + (canvas.height ?? 0), type: String(type), by, draws: 0 };
      for (const name of DRAWS) {
        const draw = context[name];
        if (typeof draw !== 'function') continue;
        context[name] = function (...args) { const drawn = draw.apply(this, args); entry.draws += 1; return drawn; };
      }
      live.push(entry);
    };
    const kinds = [window.HTMLCanvasElement, window.OffscreenCanvas].filter(Boolean);
    for (const kind of kinds) {
      const made = kind.prototype.getContext;
      kind.prototype.getContext = function (type, ...rest) {
        const context = made.call(this, type, ...rest);
        if (context && /webgl/.test(String(type))) seen(context, this, type);
        return context;
      };
    }
  }
`;

/** The in-page helpers every body shares: counting a label's contexts, typing a line, closing a pane. */
const HELPERS = `
  const glCount = (label) => window.__glTrack.live.filter((one) => one.label === label).reduce((n, one) => {
    const context = window.__glTrack.context(one);
    return { made: n.made + 1, standing: n.standing + (context && !context.isContextLost() ? 1 : 0), drew: n.drew + one.draws };
  }, { made: 0, standing: 0, drew: 0 });
  const say = async (line, ms = 400) => {
    const input = console_input(); input.value = line;
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await sleep(ms); await console_settled();
  };
  const paneClose = async (pane) => {
    // Focused, then closed; asked once more when the first close met a pane not yet focused.
    for (let attempt = 0; attempt < 2 && pane?.isConnected; attempt++) {
      const leaf = pane.closest('.layout-leaf');
      if (!leaf) return false;
      leaf.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      await sleep(200);
      await say('pane close', 600);
    }
    const closed = pane !== null && pane !== undefined && !pane.isConnected;
    // A close that did not take says what the page stood as: which leaf was asked, which held the focus, what
    // the console answered, and the stage's zoom.
    window.__paneCloseSaid = closed ? null : { leaf: pane?.closest('.layout-leaf')?.dataset.leaf ?? null, ...page_said() };
    return closed;
  };
  // What the page stood as when an open or a close did not take: the panes on stage, the focus, the zoom and
  // what the console last said, so a red says why.
  const page_said = () => ({
    leaves: [...document.querySelectorAll('.layout-leaf')].map((l) => (l.dataset.leaf ?? '') + (l.classList.contains('pane-focused') ? '*' : '') + ':' + (l.querySelector('.pane-state')?.textContent ?? '').trim().slice(0, 60)),
    zoom: document.body.dataset.zoom ?? null,
    console: (typeof console_text === 'function' ? console_text() : '').slice(-400),
  });
  const shown = (selector) => [...document.querySelectorAll(selector)].filter((p) => p.offsetParent !== null);
  // Every context made under any of the labels, counted together.
  const glCounts = (labels) => labels.map(glCount).reduce((n, one) => ({ made: n.made + one.made, standing: n.standing + one.standing, drew: n.drew + one.drew }), { made: 0, standing: 0, drew: 0 });
  const lostAwait = async (...labels) => {
    let after = glCounts(labels);
    for (let i = 0; i < 20 && after.standing > 0; i++) { await sleep(100); after = glCounts(labels); }
    return after;
  };
  // A draw completed on a live context of the label whose canvas is on the page, inside the element shown:
  // a helper canvas drawing off the page is not the scene drawing.
  const glShownDrew = (label, root) => window.__glTrack.live.some((one) => {
    if (one.label !== label || one.draws === 0) return false;
    const canvas = one.canvas.deref();
    const context = window.__glTrack.context(one);
    return canvas?.isConnected === true && root.contains(canvas) && context !== null && context !== undefined && !context.isContextLost();
  });
`;

/** The in-page wait for an image pane on a path, its slices counted. */
const IMAGE_OPEN = (path) => `
    document.getElementById('gutter-files').click(); await sleep(600);
    let pane = null;
    // Asked once more when the first line met a console still settling: a viewer that never came is then a red.
    for (let attempt = 0; attempt < 2 && pane === null; attempt++) {
      await say('image ${path}', 600);
      for (let i = 0; i < 120 && pane === null; i++) { await sleep(250); pane = shown('.pane-image').find((p) => /SLICE \\d+ OF \\d+/.test(p.querySelector('.pane-state')?.textContent ?? '')) ?? null; }
    }`;

/**
 * Each scene: how it opens (an in-page body ending in the element that holds
 * it, or null), how it closes, and whether it is made anew at each opening or
 * kept by its pane for the page's life and shown again (and then, the canvas
 * it draws on).
 *
 * A viewer, a SLAB scene and a /bin diagram are made at each opening and
 * disposed at each close. The primary DAG and the universe are panes the
 * surface keeps: closing them dismisses them, and opening them again shows the
 * same scene, its one context reused, never a new one made.
 */
const SCENES = {
  stack: {
    kept: false,
    open: (series) => `${IMAGE_OPEN(series)}
    return pane;`,
    close: 'return paneClose(held);',
  },
  slab: {
    kept: false,
    // The SLAB draws on a canvas in its pane: it is judged on a draw completed there, on a live context.
    drawsShown: true,
    // The stack the SLAB is switched from is watched under a label of its own: the SLAB is judged on the
    // contexts made after the switch, and on a draw the one it shows completed, not on the stack's.
    open: (series, _feed, label) => `
    track.label = ${JSON.stringify(`${label}:stack`)};
    ${IMAGE_OPEN(series)}
    track.label = ${JSON.stringify(label)};
    if (pane === null) return null;
    await say('image layout slab', 800);
    for (let i = 0; i < 120; i++) { await sleep(250); if (pane.querySelector('.pane-mode')?.textContent === 'SLAB') break; }
    if (pane.querySelector('.pane-mode')?.textContent !== 'SLAB') return null;
    for (let i = 0; i < 40 && !glShownDrew(${JSON.stringify(label)}, pane); i++) await sleep(250);
    return pane;`,
    close: 'return paneClose(held);',
  },
  bin: {
    kept: false,
    open: () => `
    document.getElementById('gutter-files').click(); await sleep(600);
    await say('cd /bin', 600);
    const files = shown('.pane-files')[0] ?? null;
    if (files === null) return null;
    for (let i = 0; i < 80 && files.querySelectorAll('.files-row.files-type-pipeline').length === 0; i++) await sleep(250);
    files.querySelector('.files-row.files-type-pipeline')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    for (let i = 0; i < 200 && files.querySelector('.files-diagram canvas') === null; i++) await sleep(250);
    if (files.querySelector('.files-diagram canvas') === null) return null;
    await sleep(1200);
    return files.querySelector('.files-diagram');`,
    close: `
    held.closest('.files-content-view')?.querySelector('.files-close-pill')?.click();
    for (let i = 0; i < 40 && held.isConnected; i++) await sleep(250);
    // The session goes back where the lane found it.
    await say('cd ~', 600);
    return !held.isConnected;`,
  },
  dag: {
    kept: true,
    canvas: '.dag-canvas canvas',
    open: (_series, feed) => `
    document.getElementById('gutter-runs').click(); await sleep(1200);
    await say('feed diagram ${feed}', 600);
    let pane = null;
    for (let i = 0; i < 160 && pane === null; i++) { await sleep(250); pane = shown('.pane-dag').find((p) => p.querySelector('.dag-canvas canvas') !== null) ?? null; }
    if (pane !== null) await sleep(1500);
    return pane;`,
    close: 'return paneClose(held);',
  },
  universe: {
    kept: true,
    canvas: '.universe-canvas canvas',
    open: () => `
    document.getElementById('gutter-dashboard')?.click();
    const tiles = () => [...document.querySelectorAll('.launcher-tile')];
    for (let i = 0; i < 60; i++) { await sleep(250); if (tiles().length > 0) break; }
    tiles().find((t) => t.querySelector('.launcher-name')?.textContent === 'UNIVERSE')?.querySelector('.launcher-verb')?.click();
    let pane = null;
    for (let i = 0; i < 160 && pane === null; i++) { await sleep(250); pane = shown('.pane-universe').find((p) => p.querySelector('.universe-canvas canvas') !== null) ?? null; }
    if (pane !== null) await sleep(1500);
    return pane;`,
    close: 'return paneClose(held);',
  },
};

/**
 * How many rounds the lane measures: twenty unless more are asked.
 *
 * @param {string | undefined} said - SMOKE_DISPOSAL_ROUNDS, as the environment has it.
 * @returns {number | null} The rounds, or null when what was asked is not a whole number of at least twenty.
 */
export function rounds_read(said) {
  if (said === undefined || said === '') return ROUNDS_LEAST;
  const rounds = Number(said);
  return Number.isInteger(rounds) && rounds >= ROUNDS_LEAST ? rounds : null;
}

/**
 * The middle of a list of numbers.
 *
 * @param {number[]} values - The numbers.
 * @returns {number} Their median; NaN for none.
 */
function median_of(values) {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * The climb per round of a run of readings, by Theil–Sen: the median of
 * every pair's slope, so one spike cannot swing it.
 *
 * @param {number[]} readings - One reading a round.
 * @returns {number} Bytes per round.
 */
function climb_fit(readings) {
  const slopes = [];
  for (let i = 0; i < readings.length; i++) {
    for (let j = i + 1; j < readings.length; j++) slopes.push((readings[j] - readings[i]) / (j - i));
  }
  return slopes.length === 0 ? 0 : median_of(slopes);
}

/**
 * What the heap's readings say: the baseline is the median of rounds 6–8,
 * once the page's caches and compiled code are warm; the final reading, the
 * median of the last three rounds, stands within a tenth of it; and the
 * robust climb from round 9 to the last is under a tenth of a megabyte a
 * round.
 *
 * @param {number[]} readings - The heap after each measured round, collected first.
 * @returns {{ complete: boolean, baseline: number, final: number, bound: number, withinBound: boolean, climb: number, climbing: boolean }} The verdicts.
 */
export function heap_judge(readings) {
  const complete = readings.length >= ROUNDS_LEAST && readings.every((one) => Number.isFinite(one));
  const baseline = median_of(readings.slice(BASELINE_ROUNDS[0] - 1, BASELINE_ROUNDS[1]));
  const final = median_of(readings.slice(-FINAL_ROUNDS));
  const bound = baseline * (1 + HEAP_SLACK);
  const climb = complete ? climb_fit(readings.slice(TREND_FROM - 1)) : Number.NaN;
  return { complete, baseline, final, bound, withinBound: complete && final <= bound, climb, climbing: !complete || climb >= TREND_LIMIT_BYTES };
}

/**
 * The in-page body of one opening and closing: for a scene made at each
 * opening, whether its contexts stood and drew while it did and were all lost
 * on its close, judged while the watch still holds them; for a kept one,
 * whether it was shown again on the canvas and the context the watch already
 * saw, drawing, none made anew.
 *
 * @param {string} scene - Which scene.
 * @param {string} label - This opening's label.
 * @param {string} series - The series' folder.
 * @param {string} feed - The feed's id.
 * @returns {string} The body.
 */
export function sceneCycle_code(scene, label, series, feed) {
  const named = JSON.stringify(scene);
  const labelled = JSON.stringify(label);
  const spec = SCENES[scene];
  return `try {
    ${TRACKER_INSTALL}
    ${HELPERS}
    await console_idle();
    const track = window.__glTrack;
    const drawsAt = new Map(track.live.map((one) => [one, one.draws]));
    track.label = ${labelled};
    const held = await (async () => { ${spec.open(series, feed, label)} })();
    if (held === null) { track.label = 'between'; track.release(); return { scene: ${named}, opened: false, openSaid: page_said() }; }
    const open = glCount(${labelled});
    const drewShown = ${spec.drawsShown === true} ? glShownDrew(${labelled}, held) : null;
    // A kept scene's canvas, and the context the watch saw made for it: never asked of the canvas, whose
    // getContext would make one where there was none.
    let kept = null;
    if (${spec.kept === true}) {
      const canvas = held.querySelector(${JSON.stringify(spec.canvas ?? 'canvas')});
      window.__sceneKept = window.__sceneKept ?? {};
      const firstCanvas = window.__sceneKept[${named}] ?? canvas;
      window.__sceneKept[${named}] = firstCanvas;
      const seen = canvas === null ? undefined : track.live.find((one) => one.canvas.deref() === canvas);
      const context = seen === undefined ? null : track.context(seen);
      // The one context the scene keeps for the page's life, as first seen: the only one the last scan spares.
      window.__keptEntries = window.__keptEntries ?? {};
      if (canvas !== null && canvas === firstCanvas && seen !== undefined) window.__keptEntries[${named}] = window.__keptEntries[${named}] ?? seen;
      kept = {
        same: canvas !== null && canvas === firstCanvas,
        observed: seen !== undefined && seen.label !== ${labelled},
        live: context !== null && context !== undefined && !context.isContextLost(),
        // A completed render on that context, seen by the watch: the scene draws on demand, so a scene shown
        // again unchanged need not draw again, but a canvas that never rendered has drawn nothing.
        drew: seen !== undefined && seen.draws > 0,
        drewNow: seen !== undefined && seen.draws > (drawsAt.get(seen) ?? 0),
      };
    }
    track.label = 'between';
    const by = track.live.filter((one) => one.label === ${labelled}).map((one) => one.by);
    track.label = ${JSON.stringify(`${label}:closing`)};
    const closed = await (async () => { ${spec.close} })();
    track.label = 'between';
    // Disposal, not collection: the watch still holds every context this opening made, the stack a SLAB
    // was switched from, and any the close itself made; each must be lost.
    const groups = [${labelled}, ${JSON.stringify(`${label}:stack`)}, ${JSON.stringify(`${label}:closing`)}];
    const after = await lostAwait(...groups);
    const standingBy = Object.fromEntries(groups.map((group) => [group, glCount(group).standing]));
    track.release();
    return { scene: ${named}, opened: true, closed, closeSaid: closed ? undefined : window.__paneCloseSaid, made: open.made, standingOpen: open.standing, drew: open.drew, standingClosed: after.standing, standingBy, drewShown, kept, by };
  } catch (error) {
    window.__glTrack?.release();
    return { scene: ${named}, opened: false, error: String(error), stack: String(error?.stack ?? '').slice(0, 600) };
  }`;
}

/**
 * The in-page body of the sibling probe: a viewer opened on the series, a
 * second opened on the volume in a pane split beside it, the second closed;
 * the first must still stand on every context it made, and draw.
 *
 * @param {string} series - The series' folder.
 * @param {string} volume - The volume's path.
 * @returns {string} The body.
 */
export function siblingProbe_code(series, volume) {
  return `try {
    ${TRACKER_INSTALL}
    ${HELPERS}
    await console_idle();
    const track = window.__glTrack;
    track.label = 'sibling-stays';
    const stays = await (async () => { ${IMAGE_OPEN(series)} return pane; })();
    if (stays === null) { track.label = 'between'; track.release(); return { opened: false, which: 'the series' }; }
    const leaves = () => new Set([...document.querySelectorAll('.layout-leaf')]);
    const leavesBefore = leaves();
    stays.closest('.layout-leaf')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); await sleep(200);
    track.label = 'sibling-goes';
    await say('pane split right', 600);
    await say('image ${volume}', 600);
    let goes = null;
    for (let i = 0; i < 160 && goes === null; i++) { await sleep(250); goes = shown('.pane-image').find((p) => p !== stays && p.querySelector('canvas') !== null && /SLICE \\d+ OF \\d+|\\d+ SLICES/.test(p.textContent ?? '')) ?? null; }
    track.label = 'between';
    if (goes === null) {
      const said = shown('.pane-image').filter((p) => p !== stays).map((p) => (p.textContent ?? '').trim().slice(0, 120));
      for (const p of shown('.pane-image')) await paneClose(p);
      track.release();
      return { opened: false, which: 'the volume beside it', said };
    }
    await sleep(800);
    const staysBefore = glCount('sibling-stays');
    const goesOpen = glCount('sibling-goes');
    // Each close is watched under a label of its own, and what it made judged while the watch still holds it.
    track.label = 'sibling-goes:closing';
    const goesClosed = await paneClose(goes);
    // A pane the split left empty goes too.
    for (const leaf of leaves()) { if (!leavesBefore.has(leaf) && leaf.isConnected && leaf.querySelector('.pane-image') === null) await paneClose(leaf.firstElementChild); }
    track.label = 'between';
    const goesAfter = await lostAwait('sibling-goes', 'sibling-goes:closing');
    // The one that stays redraws as its pane takes the room the other left; a wheel turns its slice if not.
    await sleep(1500);
    if (glCount('sibling-stays').drew === staysBefore.drew) {
      stays.querySelector('.image-viewport')?.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, bubbles: true, cancelable: true }));
      await sleep(1000);
    }
    const staysAfter = glCount('sibling-stays');
    track.label = 'sibling-stays:closing';
    const staysClosed = await paneClose(stays);
    track.label = 'between';
    const staysGone = await lostAwait('sibling-stays', 'sibling-stays:closing');
    track.release();
    return { opened: true, closed: goesClosed && staysClosed, stays: { made: staysBefore.made, standing: staysBefore.standing, standingAfter: staysAfter.standing, drewAfter: staysAfter.drew > staysBefore.drew, standingClosed: staysGone.standing }, goes: { made: goesOpen.made, standing: goesOpen.standing, standingClosed: goesAfter.standing } };
  } catch (error) {
    window.__glTrack?.release();
    return { opened: false, error: String(error), stack: String(error?.stack ?? '').slice(0, 600) };
  }`;
}

/**
 * The window's and the document's listeners, counted.
 *
 * @param {{ cdp: (method: string, params?: object) => Promise<any> }} page - The suite's page.
 * @returns {Promise<{ window: number, document: number }>} The counts.
 */
async function page_listeners(page) {
  const counted = {};
  for (const target of ['window', 'document']) {
    const { result } = await page.cdp('Runtime.evaluate', { expression: target });
    const { listeners: held } = await page.cdp('DOMDebugger.getEventListeners', { objectId: result.objectId });
    counted[target] = held.length;
  }
  return counted;
}

/**
 * The page's heap after a collection, and its window and document listeners.
 * The watch lets the contexts it holds go first: the heap is read as the page
 * alone would leave it.
 *
 * @param {{ cdp: (method: string, params?: object) => Promise<any> }} page - The suite's page.
 * @returns {Promise<{ heap: number, listeners: { window: number, document: number } }>} The reading.
 */
async function page_measure(page) {
  await page.cdp('Runtime.evaluate', { expression: 'window.__glTrack?.release()' });
  await page.cdp('HeapProfiler.enable');
  await page.cdp('HeapProfiler.collectGarbage');
  await page.cdp('HeapProfiler.collectGarbage');
  const { usedSize } = await page.cdp('Runtime.getHeapUsage');
  return { heap: usedSize, listeners: await page_listeners(page) };
}

/**
 * Puts the watch on the page before its first script, and loads the page
 * again so that every context it makes, from its first, is seen.
 *
 * @param {{ cdp: Function }} page - The suite's page.
 * @param {(body: string) => Promise<unknown>} evalIn - Runs a body in the page.
 * @returns {Promise<{ identifier: string | null, ready: boolean }>} The script's handle, and whether the page came back READY and watched.
 */
async function tracker_install(page, evalIn) {
  const { identifier } = await page.cdp('Page.addScriptToEvaluateOnNewDocument', { source: TRACKER_INSTALL });
  await page.cdp('Page.reload', { ignoreCache: false });
  await new Promise((resolve) => { setTimeout(resolve, 1500); });
  const ready = await evalIn(`
    let ready = false;
    for (let i = 0; i < 120 && !ready; i++) { await sleep(500); ready = document.getElementById('drawer-status')?.textContent.includes('READY') === true; }
    if (document.body.dataset.zoom === 'launcher') { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await sleep(400); }
    return ready && window.__glTrack !== undefined;`);
  return { identifier: identifier ?? null, ready: ready === true };
}

/**
 * Takes the watch off the pages loaded after this.
 *
 * @param {{ cdp: Function }} page - The suite's page.
 * @param {string | null} identifier - The script's handle.
 */
async function tracker_remove(page, identifier) {
  if (identifier !== null) await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier });
}

/**
 * Clears the console's scrollback (chell's `clear`), so the heap read next is
 * the scenes' and not the lines the lane typed: the terminal keeps five
 * thousand, and fills them over the first rounds. The transcript behind it is
 * emptied too, as its own `clear` does: it keeps a copy of every answer the
 * terminal gave (an image's answer is a preview of near a thousand cells),
 * five thousand lines of them, which twenty rounds never reach. The terminal
 * is then reset: `clear` drops its scrollback from view, but each line it
 * dropped stays in the terminal's ring of lines until five thousand more have
 * passed, a slow climb over twenty rounds; a reset lets them all go.
 *
 * @param {(body: string) => Promise<unknown>} evalIn - Runs a body in the page.
 * @returns {Promise<unknown>} When it is done.
 */
function console_clear(evalIn) {
  return evalIn(`${HELPERS}
    await console_idle();
    await say('clear', 600);
    document.querySelector('.argus-output')?.replaceChildren();
    window.__argusConsole?.buffer_reset?.();
    return true;`);
}

/** The in-page probes, run through `evalIn`; a test stands in for them. */
const PROBES = {
  install: tracker_install,
  remove: tracker_remove,
  clear: console_clear,
  cycle: (evalIn, scene, label, series, feed) => evalIn(sceneCycle_code(scene, label, series, feed)),
  sibling: (evalIn, series, volume) => evalIn(siblingProbe_code(series, volume)),
};

/**
 * One scene's rounds judged: every round seen, opened and closed, and its
 * contexts as a made or a kept scene's must be.
 *
 * @param {(name: string, ok: boolean, detail?: string) => void} check - Records one check.
 * @param {string} scene - Which scene.
 * @param {object[]} rounds - What each round saw of it.
 * @param {number} expected - How many rounds there were.
 */
function scene_judge(check, scene, rounds, expected) {
  const said = JSON.stringify(rounds.map(({ by, ...rest }) => rest));
  // Nothing is judged on rounds that were not all seen: an empty list would pass every check below.
  const complete = rounds.length === expected;
  const every = (test) => complete && rounds.every(test);
  check(`${scene}: opens and closes ${expected} times`, every((one) => one.opened && one.closed), said);
  if (SCENES[scene].kept) {
    check(`${scene}: kept by its pane, shown again on the canvas and the context already seen, drawing, none made anew`,
      every((one) => one.opened && one.kept?.same === true && one.kept.observed && one.kept.live && one.kept.drew && one.made === 0), said);
    check(`${scene}: closed, any context its close made is lost while still held, before any collection`, every((one) => one.opened && one.standingClosed === 0), said);
    return;
  }
  check(`${scene}: its WebGL context stands and draws while it does`,
    every((one) => one.made >= 1 && one.standingOpen >= 1 && one.drew > 0 && (SCENES[scene].drawsShown !== true || one.drewShown === true)), said);
  check(`${scene}: closed, every context it made is lost while still held, before any collection`, every((one) => one.opened && one.standingClosed === 0), said);
}

/**
 * The measured rounds: every scene opened and closed in each, the page's heap
 * read after each.
 *
 * @param {object} ports - What the rounds run through.
 * @param {number} rounds - How many.
 * @returns {Promise<{ seen: object[], readings: Array<{ heap: number, listeners: { window: number, document: number } }> }>} What each round saw, and each round's reading.
 */
async function rounds_run({ evalIn, page, probes, series, feed }, rounds) {
  const seen = [];
  const readings = [];
  for (let round = 1; round <= rounds; round++) {
    for (const scene of Object.keys(SCENES)) {
      const listenersBefore = await page_listeners(page);
      const one = await probes.cycle(evalIn, scene, `${scene}-${round}`, series, feed);
      const listenersAfter = await page_listeners(page);
      seen.push({ ...one, round, listeners: { window: listenersAfter.window - listenersBefore.window, document: listenersAfter.document - listenersBefore.document } });
    }
    await probes.clear(evalIn);
    readings.push(await page_measure(page));
  }
  return { seen, readings };
}

/**
 * The heap and the listeners judged after the rounds.
 *
 * @param {(name: string, ok: boolean, detail?: string) => void} check - Records one check.
 * @param {{ heap: number, listeners: { window: number, document: number } }} before - The first round's reading, whose listeners the last must not exceed.
 * @param {Array<{ heap: number, listeners: { window: number, document: number } }>} readings - Each measured round's.
 * @param {number} rounds - How many rounds there were.
 */
function page_judge(check, before, readings, rounds) {
  const heaps = readings.map((one) => one.heap);
  const judged = heap_judge(heaps);
  const said = JSON.stringify({ baseline: judged.baseline, final: judged.final, heaps, climbPerRound: Math.round(judged.climb) });
  check('the heap is read after every round', readings.length === rounds && judged.complete, said);
  check(`the heap of the last ${FINAL_ROUNDS} rounds stands within ${Math.round(HEAP_SLACK * 100)}% of rounds ${BASELINE_ROUNDS[0]}–${BASELINE_ROUNDS[1]}'s`, readings.length === rounds && judged.withinBound, said);
  check(`the heap is not climbing from round ${TREND_FROM} on (under ${TREND_LIMIT_BYTES / MIB} MB a round)`, readings.length === rounds && !judged.climbing, said);
  const last = readings[readings.length - 1];
  check('the window and the document hold the listeners they held after the first round',
    last !== undefined && last.listeners.window <= before.listeners.window && last.listeners.document <= before.listeners.document,
    JSON.stringify({ before: before.listeners, after: last?.listeners ?? null }));
}

/**
 * The sibling probe judged: the viewer that stays stands on its contexts and
 * draws on after the one beside it closed, and each loses its own when closed.
 *
 * @param {(name: string, ok: boolean, detail?: string) => void} check - Records one check.
 * @param {object} probe - What the probe saw.
 */
function sibling_judge(check, probe) {
  const { stays, goes } = probe;
  check('a viewer beside one that closes keeps every context it made and goes on drawing; each loses its own when closed',
    probe.opened === true && probe.closed === true
      && stays.made >= 1 && stays.standing >= 1 && stays.standingAfter === stays.standing && stays.drewAfter && stays.standingClosed === 0
      && goes.made >= 1 && goes.standing >= 1 && goes.standingClosed === 0,
    JSON.stringify(probe));
}

/**
 * The lane: the watch put on, a baseline round, the measured rounds, the
 * sibling probe, and the watch taken off.
 *
 * @param {object} ports - What the lane runs through.
 * @param {(body: string) => Promise<unknown>} ports.evalIn - Runs a body in the page.
 * @param {{ cdp: Function }} ports.page - The suite's page.
 * @param {(name: string, ok: boolean, detail?: string) => void} ports.check - Records one check.
 * @param {string | null} ports.series - This run's own series folder, or null when it made none.
 * @param {string | null} ports.volume - This run's own volume, or null when it made none.
 * @param {string | null} ports.feed - This run's own feed, or null when it rooted none.
 * @param {string | undefined} [ports.rounds] - How many rounds were asked (SMOKE_DISPOSAL_ROUNDS).
 * @param {typeof PROBES} [ports.probes] - The in-page probes.
 */
export async function sceneDisposal_run({ evalIn, page, check, series, volume, feed, rounds: asked = process.env.SMOKE_DISPOSAL_ROUNDS, probes = PROBES }) {
  const rounds = rounds_read(asked);
  if (rounds === null) {
    check(`SMOKE_DISPOSAL_ROUNDS is a whole number of rounds, ${ROUNDS_LEAST} or more`, false, JSON.stringify(asked));
    return;
  }
  if (series === null || volume === null || feed === null) {
    check('the disposal lane runs on this run\'s own synthesized series, volume and feed', false, JSON.stringify({ series, volume, feed }));
    return;
  }
  const installed = await probes.install(page, evalIn);
  check('the page is loaded again, every WebGL context it makes watched from its first script', installed.ready, JSON.stringify(installed));
  if (!installed.ready) return;
  try {
    const scenes = Object.keys(SCENES);
    const warm = [];
    for (const scene of scenes) warm.push(await probes.cycle(evalIn, scene, `${scene}-0`, series, feed));
    check('each scene opens and closes in the first round, which sets the baseline',
      warm.length === scenes.length && warm.every((one) => one.opened && one.closed), JSON.stringify(warm.map(({ by, ...rest }) => rest)));
    await probes.clear(evalIn);
    const before = await page_measure(page);
    const { seen, readings } = await rounds_run({ evalIn, page, probes, series, feed }, rounds);
    if (process.env.SMOKE_DISPOSAL_DETAIL === '1') console.log(`  disposal detail: ${JSON.stringify(seen)}`);
    for (const scene of scenes) scene_judge(check, scene, seen.filter((one) => one.scene === scene), rounds);
    page_judge(check, before, readings, rounds);
    sibling_judge(check, await probes.sibling(evalIn, series, volume));
    // A kept scene's one context, as first seen, stands for the page's life; every other context the lane made is lost.
    const stillStanding = await evalIn(`const kept = new Set(Object.values(window.__keptEntries ?? {}));
      const track = window.__glTrack;
      const standing = track.live.filter((one) => one.label !== 'before' && !kept.has(one)).filter((one) => {
        const context = track.context(one);
        return context !== undefined && context !== null && !context.isContextLost();
      }).map((one) => ({ label: one.label, size: one.size, by: one.by.slice(0, 400) }));
      track.release();
      return standing;`);
    check('no context a closed scene made still stands', Array.isArray(stillStanding) && stillStanding.length === 0, JSON.stringify(stillStanding));
  } finally {
    await probes.remove(page, installed.identifier);
  }
}
