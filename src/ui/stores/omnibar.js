import { defineStore } from 'pinia';
import { markRaw, ref, shallowRef } from 'vue';

/**
 * The window events between Jarvis's conversation and the app, named once.
 * A name typed again as text in a second file would break without a sound on
 * a rename, so every file of the app takes its names from here
 * (omnibar.test.mjs reads the files and fails on a typed copy). They live in
 * this store because it is the seam between his line and the bar, and every
 * package boundary that sends or hears them already owns it
 * (scripts/package-boundaries.json): a module of their own would be owned by
 * none of them.
 *
 * - heard: a held take's words. The name is his (LISTEN_EVENTS.heard in his
 *   conversation module, which these boundaries may not import);
 *   omnibar.test.mjs holds the two equal.
 * - ask: a question from the app for his exchange ("Ask Jarvis" on a card
 *   or the view, the History panel's own input); detail { text }.
 * - rowRan: a row of the bar ran for his line; detail { kind, label,
 *   subject }. The talk folds after it.
 * - talkAction: one of the two text buttons under his line (JarvisDock.vue);
 *   detail { action: 'history' | 'voice' }.
 */
export const JARVIS_EVENTS = Object.freeze({
  heard: 'mixantir:jarvis-heard',
  ask: 'mixantir:jarvis-ask',
  rowRan: 'mixantir:jarvis-row-ran',
  talkAction: 'mixantir:jarvis-talk-action',
});

/** The answer of a resolveLine whose signal was aborted, as fetch rejects. */
function aborted() {
  return new DOMException('The line was not resolved.', 'AbortError');
}

/**
 * The top-bar omnibar's link to the shell. The shell connects the actions
 * the omnibar offers: `layers()` lists the data layers as `{id, name,
 * enabled}`, and `setLayer(id, enabled)` turns one on or off as a user click
 * would. `creditPlaces()`, optional, credits the bundled Wikidata place
 * packs once a name from them is shown, and `creditSuggestions(shown)`,
 * optional, shows the OpenStreetMap credit while Photon's suggestions are. Place search runs through the
 * location controls and Ask GEV through the voice controls, so neither is
 * repeated here.
 *
 * The bar's engine can also serve a line that is not its own (SPEC 27.5):
 * `attachLine({ line, rows, root })` lends it a text field (Jarvis's
 * conversation line), an empty element above it for the rows, and an
 * ancestor of both whose keys it reads; `detachLine()` gives them back.
 * `fieldless` set true makes the bar render nothing while no line is
 * attached. `resolveLine(text)` applies the attached line's Enter rule to
 * words that were heard or sent.
 */
export const useOmnibarStore = defineStore('gev-omnibar', () => {
  /** `{layers(), setLayer(id, enabled), creditPlaces?()}`, or null while disconnected. */
  const controls = shallowRef(null);

  /** @param {?object} next The shell's omnibar actions, or null. */
  function connect(next) {
    controls.value = next && markRaw(next);
  }

  /**
   * The voice action runner, `(name, args) → Promise<result>`: the same
   * actions voice and chat call, run directly without a model. Null while no
   * voice runtime is up.
   */
  const runner = shallowRef(null);

  /** @param {?Function} next The runner, or null to disconnect. */
  function connectRunner(next) {
    runner.value = next ? markRaw(next) : null;
  }

  /**
   * Whether the bar renders nothing (no field, no list, no global keys)
   * while no line is attached. False, the default: the bar as it always was.
   */
  const fieldless = ref(false);

  /** @param {boolean} next */
  function setFieldless(next) {
    fieldless.value = Boolean(next);
  }

  /** The attached line, `{ line, rows, root }` (raw elements), or null. */
  const line = shallowRef(null);

  /**
   * Lend the bar's engine a line that is not its own. Its rows, strip and
   * feedback render inside `rows`; its text is `line.value`; Enter and the
   * arrow keys are read on `root` in the capture phase, and taken only when
   * a row runs or the choice moves. A second attach replaces the first.
   * @param {{ line: HTMLTextAreaElement|HTMLInputElement, rows: HTMLElement, root: HTMLElement }} attached
   */
  function attachLine({ line: field, rows, root } = {}) {
    const element = (value) =>
      Boolean(value) && value.nodeType === 1 && 'ownerDocument' in value;
    if (!element(field) || typeof field.value !== 'string')
      throw new TypeError('attachLine needs a text field as `line`.');
    if (!element(rows) || !element(root))
      throw new TypeError('attachLine needs elements as `rows` and `root`.');
    if (rows === field || rows.contains(field))
      throw new TypeError('`rows` must not hold the line.');
    if (!root.contains(field) || !root.contains(rows))
      throw new TypeError('`root` must hold both the line and the rows.');
    line.value = markRaw({ line: field, rows, root });
  }

  /** Give the line back: listeners off, its list out of `rows`, lookups stopped. */
  function detachLine() {
    line.value = null;
  }

  /**
   * The mounted bar's resolver for heard words,
   * `(text, { signal, waitMs }) → Promise<answer>`, or null while no bar is
   * mounted.
   */
  const resolver = shallowRef(null);

  /** @param {?Function} next The resolver, or null to disconnect. */
  function connectResolver(next) {
    resolver.value = next ? markRaw(next) : null;
  }

  /**
   * Words that were heard or sent to Jarvis, under the attached line's
   * Enter rule (omnibarEnter.js lineEnterDefault): the rows are built for
   * the text as for a typed line (waiting for the place lookup at most
   * `waitMs`), and the row Enter would run under the line, runs. Neither
   * the line nor the list changes. Answers `{ ran: false }` when no row
   * would run (a question, a request in words, a name that is no known
   * place, keywords alone, sound or the microphone without their exact
   * words), else `{ ran: true, kind, label, subject, done }`: `label` the
   * row's title ("Go to Paris"), `subject` what it acts on without its verb
   * ("Paris"), `done` settling to whether the row finished without
   * failing. Rejects with an AbortError, running nothing, once `signal` is
   * aborted.
   * @param {string} text
   * @param {{ signal?: AbortSignal, waitMs?: number }} [options]
   */
  async function resolveLine(text, { signal, waitMs = 1500 } = {}) {
    if (signal?.aborted) throw aborted();
    if (!resolver.value) return { ran: false };
    return resolver.value(String(text ?? ''), { signal, waitMs });
  }

  return {
    controls,
    connect,
    runner,
    connectRunner,
    fieldless,
    setFieldless,
    line,
    attachLine,
    detachLine,
    resolver,
    connectResolver,
    resolveLine,
  };
});
