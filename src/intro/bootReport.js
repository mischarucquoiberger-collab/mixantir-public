/**
 * The app's real start, written as a stage name on <html data-mx-boot>,
 * without touching the app: the opening's light follows it, and the Mac
 * app's preload forwards it to the shell. Stage names are lower-case words
 * (/^[a-z][a-z0-9-]{0,31}$/), the contract with the Mac app:
 *   boot      the application is created
 *   scene, controls, data, tools, ready, failed   from application.subscribe
 *   viewer, tiles, systems   inside the scene phase: the 1st, 2nd and 3rd
 *            change of the old loader's status text (counted, not read)
 *   uncovered  #loading-screen got the class `hidden` (SPEC 11.4 point 24)
 *   settled   after ready and uncovered (started at uncovered, never
 *            before it): the renderer has settled (limit 2.5 s: SPEC
 *            13.1 point 3; in a window narrower than 721 px the app's
 *            panel layout rewrote its own classes every frame, so the
 *            globe never stopped drawing) and the fonts are ready (limit
 *            2.5 s)
 *   failed    also when #render-failure appears
 * A stage only moves forward; `failed` ends the report. Each stage is
 * written in its own microtask, so an observer that reads the attribute
 * sees every one. When the opening is off this does nothing at all.
 */

export const BOOT_STAGES = Object.freeze([
  'boot',
  'scene',
  'viewer',
  'tiles',
  'systems',
  'controls',
  'data',
  'tools',
  'ready',
  'uncovered',
  'settled',
]);

const SCENE_TEXT_STAGES = ['viewer', 'tiles', 'systems'];
const PHASES = new Set(['scene', 'controls', 'data', 'tools']);
const SETTLE_LIMIT_MS = 2500;
const FONTS_LIMIT_MS = 2500;

/**
 * The app could not even be made (its construction threw): `failed` at
 * once when the opening is on, so it ends and the error is seen.
 * @param {Document} document
 */
export function reportFailure(document) {
  try {
    const html = document.documentElement;
    const mode = html.getAttribute('data-mx-intro');
    if (mode && mode !== 'off') html.setAttribute('data-mx-boot', 'failed');
  } catch {
    // Nothing to tell.
  }
}

/**
 * @param {{ subscribe: Function, getComponents?: Function }} application
 * @param {Document} document
 * @param {{ settleMs?: number, fontsMs?: number }} [options]
 * @returns {() => void} stops the report
 */
export function reportBoot(
  application,
  document,
  { settleMs = SETTLE_LIMIT_MS, fontsMs = FONTS_LIMIT_MS } = {},
) {
  const html = document.documentElement;
  const mode = html.getAttribute('data-mx-intro');
  if (!mode || mode === 'off') return () => {};
  const view = document.defaultView;
  const observers = [];
  let reached = -1;
  let done = false;
  let textChanges = 0;
  let readyAt = false;
  let uncoveredAt = false;
  let settling = false;
  let unsubscribe = () => {};

  // One stage per microtask: an observer that reads the attribute in its
  // callback sees every stage, even when several come in one task.
  const queue = [];
  function flush() {
    const stage = queue.shift();
    if (stage === undefined) return;
    html.setAttribute('data-mx-boot', stage);
    if (queue.length) queueMicrotask(flush);
  }

  function write(stage) {
    if (done) return;
    if (stage !== 'failed') {
      const index = BOOT_STAGES.indexOf(stage);
      if (index <= reached) return;
      reached = index;
    }
    queue.push(stage);
    if (queue.length === 1) queueMicrotask(flush);
    if (stage === 'failed' || stage === 'settled') stop();
  }

  function stop() {
    done = true;
    for (const observer of observers) observer.disconnect();
    observers.length = 0;
    for (const id of limits) view.clearTimeout(id);
    limits.clear();
    try {
      unsubscribe();
    } catch {
      // The application is gone.
    }
  }

  function watch(target, options, callback) {
    if (!target) return;
    const observer = new view.MutationObserver(callback);
    observer.observe(target, options);
    observers.push(observer);
  }

  // The races' limits are cleared once they are decided: nothing of the
  // report is left waiting after settled.
  const limits = new Set();
  const within = (promise, ms) => {
    let id = null;
    const limit = new Promise((resolve) => {
      id = view.setTimeout(resolve, ms);
      limits.add(id);
    });
    return Promise.race([
      Promise.resolve(promise).catch(() => null),
      limit,
    ]).finally(() => {
      view.clearTimeout(id);
      limits.delete(id);
    });
  };

  function settle() {
    if (settling || done || !readyAt || !uncoveredAt) return;
    settling = true;
    let renderer = null;
    try {
      renderer = application.getComponents?.()?.scene?.renderer ?? null;
    } catch {
      renderer = null;
    }
    const drawn =
      typeof renderer?.whenSettled === 'function'
        ? within(renderer.whenSettled({ timeoutMs: settleMs }), settleMs + 500)
        : null;
    const fonts = within(document.fonts?.ready, fontsMs);
    Promise.all([drawn, fonts]).then(() => write('settled'));
  }

  // The first stage at once: it says the application exists.
  reached = 0;
  html.setAttribute('data-mx-boot', 'boot');
  // The old loader's status text, counted while the scene is being built.
  const loading = document.getElementById('loading-screen');
  const status = loading?.querySelector('.loader-status');
  watch(status, { childList: true, characterData: true, subtree: true }, () => {
    const scene = BOOT_STAGES.indexOf('scene');
    const controls = BOOT_STAGES.indexOf('controls');
    if (reached < scene || reached >= controls) return;
    textChanges += 1;
    const stage = SCENE_TEXT_STAGES[textChanges - 1];
    if (stage) write(stage);
  });
  watch(loading, { attributes: true, attributeFilter: ['class'] }, () => {
    if (!uncoveredAt && loading.classList.contains('hidden')) {
      uncoveredAt = true;
      write('uncovered');
      settle();
    }
  });
  // The render-failure notice may appear anywhere in the page.
  watch(document.body, { childList: true, subtree: true }, () => {
    if (document.getElementById('render-failure')) write('failed');
  });
  try {
    unsubscribe = application.subscribe(({ status: state, phase }) => {
      if (state === 'starting' && PHASES.has(phase)) write(phase);
      else if (state === 'ready') {
        write('ready');
        readyAt = true;
        settle();
      } else if (state === 'failed') write('failed');
    });
  } catch {
    unsubscribe = () => {};
  }
  return stop;
}
