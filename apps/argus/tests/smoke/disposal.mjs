/**
 * @file The scene-disposal lane: what a closed scene lets go of, measured in a
 * real browser rather than inferred.
 *
 * Each round opens the image viewer on this run's own synthesized series (its
 * stack, then its SLAB scene), the DAG of the feed this run rooted on that
 * series, and the universe, and closes each. While a scene stands, its WebGL
 * context must stand with it; once its pane closes, and before any garbage is
 * collected, every context it made must already be lost: that is disposal,
 * not the collector, letting it go. After the rounds the page's garbage is
 * collected and its heap and its window and document listeners must be back
 * near where the first round left them.
 *
 * Synthetic data only: the series and the feed are the ones this run put on
 * the e2e identity and removes at its end. A series or a feed named in the
 * environment is not used here, and a run without its own fixtures fails
 * the lane rather than skipping it.
 *
 * Key components:
 * - sceneDisposal_run: the lane, its checks made through the suite's `check`.
 *
 * Typical usage:
 * ```js
 * await sceneDisposal_run({ evalIn, page, check, series: `${fixtureFolder}/${SERIES_FOLDER}`, feed: fixtureFeed });
 * ```
 *
 * Dependencies: the suite's page and its in-page helpers (`console_input`, `console_settled`).
 *
 * @module
 */

/** How many rounds after the first, which only sets the baseline. */
const ROUNDS = Number(process.env.SMOKE_DISPOSAL_ROUNDS ?? '4');
/** How much the heap may stand above the baseline after the rounds, as a share of it. */
const HEAP_SLACK = 0.25;
/** A floor for that allowance: a small heap's noise is not a leak. */
const HEAP_SLACK_MIN_BYTES = 12 * 1024 * 1024;

/**
 * The in-page tracker: every WebGL context made from here on, by the label of
 * the scene that was opening when it was made. Installed once per page.
 */
const TRACKER = `
  if (!window.__glTrack) {
    const live = [];
    const track = { live, label: 'before' };
    window.__glTrack = track;
    const kinds = [window.HTMLCanvasElement, window.OffscreenCanvas].filter(Boolean);
    for (const kind of kinds) {
      const made = kind.prototype.getContext;
      kind.prototype.getContext = function (type, ...rest) {
        const context = made.call(this, type, ...rest);
        if (context && /webgl/.test(String(type)) && !live.some((one) => one.ref.deref() === context)) {
          const by = (new Error().stack ?? '').split('\\n').slice(2, 7).map((l) => l.trim().replace(/^at /, '').replace(/https?:[^ )]*\\//g, '')).join(' < ');
          live.push({ ref: new WeakRef(context), label: track.label, canvas: new WeakRef(this), size: (this.width ?? 0) + 'x' + (this.height ?? 0), type: String(type), by });
        }
        return context;
      };
    }
  }
  const glCount = (label) => window.__glTrack.live.filter((one) => one.label === label).reduce((n, one) => {
    const context = one.ref.deref();
    return { made: n.made + 1, standing: n.standing + (context && !context.isContextLost() ? 1 : 0), reachable: n.reachable + (context ? 1 : 0) };
  }, { made: 0, standing: 0, reachable: 0 });
  const say = async (line, ms = 400) => {
    const input = console_input(); input.value = line;
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await sleep(ms); await console_settled();
  };
  const paneClose = async (pane) => {
    const leaf = pane?.closest('.layout-leaf');
    if (!leaf) return false;
    leaf.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await sleep(200);
    await say('pane close', 600);
    return !pane.isConnected;
  };
  const shown = (selector) => [...document.querySelectorAll(selector)].filter((p) => p.offsetParent !== null);
`;

/** The in-page wait for an image pane on the series, its slices counted. */
const IMAGE_OPEN = (series) => `
    document.getElementById('gutter-files').click(); await sleep(600);
    await say('image ${series}', 600);
    let pane = null;
    for (let i = 0; i < 160 && pane === null; i++) { await sleep(250); pane = shown('.pane-image').find((p) => /SLICE \\d+ OF \\d+/.test(p.querySelector('.pane-state')?.textContent ?? '')) ?? null; }`;

/**
 * Each scene: how it opens (an in-page body ending in the element that holds
 * it, or null), how it closes, and whether it is made anew at each opening or
 * kept by its pane for the page's life and shown again.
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
    open: (series) => `${IMAGE_OPEN(series)}
    if (pane === null) return null;
    await say('image layout slab', 800);
    for (let i = 0; i < 120; i++) { await sleep(250); if (pane.querySelector('.pane-mode')?.textContent === 'SLAB') break; }
    return pane.querySelector('.pane-mode')?.textContent === 'SLAB' ? pane : null;`,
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
 * Opens one scene and closes it, saying what its contexts did: for a scene
 * made at each opening, whether its contexts stood while it did and were all
 * lost on its close, before anything was collected; for a kept one, whether
 * it was shown again on the same canvas and context, none made anew.
 *
 * @param {(body: string) => Promise<unknown>} evalIn - Runs a body in the page.
 * @param {string} scene - Which scene.
 * @param {string} label - This opening's label.
 * @param {string} series - The series' folder.
 * @param {string} feed - The feed's id.
 * @returns {Promise<object>} What was seen.
 */
async function scene_cycle(evalIn, scene, label, series, feed) {
  return evalIn(sceneCycle_code(scene, label, series, feed));
}

/**
 * The in-page body of one opening and closing.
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
  return `try {
    ${TRACKER}
    await console_idle();
    window.__glTrack.label = ${labelled};
    const held = await (async () => { ${SCENES[scene].open(series, feed)} })();
    if (held === null) { window.__glTrack.label = 'between'; return { scene: ${named}, opened: false }; }
    const open = glCount(${labelled});
    // A kept scene's canvas, the first time it is seen; its context is the one already made (getContext answers
    // it). Asked of a kept scene only: on a canvas with no context, the question would make one.
    let kept = null;
    if (${SCENES[scene].kept}) {
      const canvas = held.querySelector('canvas');
      window.__sceneKept = window.__sceneKept ?? {};
      const firstCanvas = window.__sceneKept[${named}] ?? canvas;
      window.__sceneKept[${named}] = firstCanvas;
      const keptContext = canvas?.getContext('webgl2') ?? null;
      kept = { same: canvas === firstCanvas, live: keptContext !== null && !keptContext.isContextLost() };
    }
    // From here a context made is no scene's opening: a kept scene's own, asked of above, carries the scene's label.
    window.__glTrack.label = 'between';
    const by = window.__glTrack.live.filter((one) => one.label === ${labelled}).map((one) => one.by);
    window.__glTrack.label = ${JSON.stringify(`${label}:closing`)};
    const closed = await (async () => { ${SCENES[scene].close} })();
    window.__glTrack.label = 'between';
    // Disposal, not collection: a made scene's contexts are judged before anything is collected.
    let after = glCount(${labelled});
    for (let i = 0; i < 20 && after.standing > 0; i++) { await sleep(100); after = glCount(${labelled}); }
    return { scene: ${named}, opened: true, closed, made: open.made, standingOpen: open.standing, standingClosed: after.standing, kept, by };
  } catch (error) {
    return { scene: ${named}, opened: false, error: String(error), stack: String(error?.stack ?? '').slice(0, 600) };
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
 *
 * @param {{ cdp: (method: string, params?: object) => Promise<any> }} page - The suite's page.
 * @returns {Promise<{ heap: number, listeners: { window: number, document: number } }>} The reading.
 */
async function page_measure(page) {
  await page.cdp('HeapProfiler.enable');
  await page.cdp('HeapProfiler.collectGarbage');
  await page.cdp('HeapProfiler.collectGarbage');
  const { usedSize } = await page.cdp('Runtime.getHeapUsage');
  return { heap: usedSize, listeners: await page_listeners(page) };
}

/**
 * The lane: a baseline round, then the rounds that are judged.
 *
 * @param {object} ports - What the lane runs through.
 * @param {(body: string) => Promise<unknown>} ports.evalIn - Runs a body in the page.
 * @param {{ cdp: Function }} ports.page - The suite's page.
 * @param {(name: string, ok: boolean, detail?: string) => void} ports.check - Records one check.
 * @param {string | null} ports.series - This run's own series folder, or null when it made none.
 * @param {string | null} ports.feed - This run's own feed, or null when it rooted none.
 */
export async function sceneDisposal_run({ evalIn, page, check, series, feed }) {
  if (series === null || feed === null) {
    check('the disposal lane runs on this run\'s own synthesized series and feed', false, JSON.stringify({ series, feed }));
    return;
  }
  const scenes = Object.keys(SCENES);
  for (const scene of scenes) await scene_cycle(evalIn, scene, `${scene}-0`, series, feed);
  const before = await page_measure(page);
  const seen = [];
  for (let round = 1; round <= ROUNDS; round++) {
    for (const scene of scenes) {
      const listenersBefore = (await page_listeners(page));
      const one = await scene_cycle(evalIn, scene, `${scene}-${round}`, series, feed);
      const listenersAfter = (await page_listeners(page));
      seen.push({ ...one, listeners: { window: listenersAfter.window - listenersBefore.window, document: listenersAfter.document - listenersBefore.document } });
    }
  }
  if (process.env.SMOKE_DISPOSAL_DETAIL === '1') console.log(`  disposal detail: ${JSON.stringify(seen)}`);
  const after = await page_measure(page);
  for (const scene of scenes) {
    const rounds = seen.filter((one) => one.scene === scene);
    const said = JSON.stringify(rounds.map(({ by, ...rest }) => rest));
    check(`${scene}: opens and closes ${ROUNDS} times`, rounds.every((one) => one.opened && one.closed), said);
    if (SCENES[scene].kept) {
      check(`${scene}: kept by its pane, shown again on the same canvas and context, none made anew`,
        rounds.every((one) => one.kept.same && one.kept.live && one.made === 0), said);
      continue;
    }
    check(`${scene}: its WebGL context stands while it does`, rounds.every((one) => one.made >= 1 && one.standingOpen >= 1), said);
    check(`${scene}: closed, every context it made is lost before any collection`, rounds.every((one) => one.standingClosed === 0), said);
  }
  const allowed = Math.max(before.heap * HEAP_SLACK, HEAP_SLACK_MIN_BYTES);
  check(`the heap after ${ROUNDS} rounds stands within ${Math.round(allowed / 1048576)} MB of the first round's`, after.heap - before.heap <= allowed,
    JSON.stringify({ before: before.heap, after: after.heap }));
  check('the window and the document hold the listeners they held after the first round', after.listeners.window <= before.listeners.window && after.listeners.document <= before.listeners.document,
    JSON.stringify({ before: before.listeners, after: after.listeners }));
  // A kept scene's one context stands for the page's life; every other context the rounds made is lost.
  const keptPrefixes = JSON.stringify(scenes.filter((scene) => SCENES[scene].kept).map((scene) => `${scene}-`));
  const stillStanding = await evalIn(`const kept = ${keptPrefixes};
    return window.__glTrack.live.filter((one) => one.label !== 'before' && !kept.some((prefix) => one.label.startsWith(prefix)) && one.ref.deref() !== undefined && !one.ref.deref().isContextLost()).map((one) => ({ label: one.label, size: one.size, by: one.by.slice(0, 400) }));`);
  check('no context a closed scene made still stands', Array.isArray(stillStanding) && stillStanding.length === 0, JSON.stringify(stillStanding));
}
