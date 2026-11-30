// The greeting's words under the big orb, as the store's caption says:
// the whole sentence is laid out (balanced, unseen) the moment it is set, and
// each word resolves when the store says it is spoken, so nothing moves.
// The caption fades with the phase (CSS); its words are cleared after.

import { layoutAnswer } from "../js/typeset.js";

const CLEAR_AFTER_MS = 900;

/**
 * @param {{ element: HTMLElement, store: object, window: Window, reducedMotion: boolean, heard?: () => number | null }} options
 *   heard answers the voice's own clock (seconds of the clip heard), for the read-out.
 */
export function mountCaption({ element, store, window: win, reducedMotion, heard = () => null }) {
  const doc = element.ownerDocument;
  // .jarvis-ui carries the tokens and the type of talk.css; a host needs no markup of its own.
  const addedUi = !element.classList.contains("jarvis-ui");
  element.classList.add("jarvis-ui");
  const said = doc.createElement("span");
  said.className = "visually-hidden";
  const wordsEl = doc.createElement("span");
  wordsEl.className = "caption__words";
  wordsEl.setAttribute("aria-hidden", "true");
  element.replaceChildren(said, wordsEl);

  let text = "";
  let ctl = null;
  let clearTimer = 0;
  let log = []; // [{ word, at (ms, performance clock), heard (s) }]

  function render() {
    const next = store.caption;
    if (!next) {
      if (text && !clearTimer) {
        clearTimer = win.setTimeout(() => {
          clearTimer = 0;
          if (store.caption) return;
          text = "";
          ctl = null;
          said.textContent = "";
          wordsEl.replaceChildren();
        }, CLEAR_AFTER_MS);
      }
      return;
    }
    if (clearTimer) {
      win.clearTimeout(clearTimer);
      clearTimer = 0;
    }
    if (next !== text) {
      text = next;
      said.textContent = next;
      ctl = layoutAnswer(wordsEl, next, { reducedMotion });
      log = [];
    }
    const before = ctl.shown();
    ctl.revealWords(store.captionWords);
    const t = win.performance.now();
    for (let i = before; i < ctl.shown(); i += 1) log.push({ word: i, at: t, heard: heard() });
  }

  const off = store.subscribe((_s, change) => { if (change === "caption") render(); });
  render();

  return {
    log: () => log.slice(),
    dispose() {
      off();
      if (clearTimer) win.clearTimeout(clearTimer);
      element.replaceChildren();
      if (addedUi) element.classList.remove("jarvis-ui");
    },
  };
}
