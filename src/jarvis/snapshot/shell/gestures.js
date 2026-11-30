// What the person's hands do: the press and the hold on the orb, the space
// bar's hold, the keys that open the talk, Escape, and every key or press
// during the arrival (which ends it, or first unlocks the sound).
// attachGestures wires it all and answers dispose(); nothing acts at import time.

import { LISTEN_EVENTS } from "./conversation.js";

/** A press held this long is a hold (hold to talk). */
export const HOLD_MS = 300;
/** A hold is cancelled when the pointer is released this far outside the orb. */
export const CANCEL_PX = 60;

const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn", "AltGraph", "OS"]);

/**
 * @param {{
 *   window: Window,
 *   slot: HTMLElement,
 *   conversation: ReturnType<import("./conversation.js").mountConversation>,
 *   entranceRunning: () => boolean,
 *   skipEntrance: () => void,
 *   soundLocked: () => boolean,
 *   unlockSound: () => void,
 *   listenReady: () => boolean,
 *   keepTalkOpen?: (target: Element) => boolean,
 *   onOrbAttention?: (on: boolean) => void,
 *   yields?: (event: Event) => boolean,
 * }} options
 *   yields: true when a key or the press outside is the host's (default: never).
 */
export function attachGestures({
  window: win,
  slot,
  conversation,
  entranceRunning,
  skipEntrance,
  soundLocked,
  unlockSound,
  listenReady,
  keepTalkOpen = () => false,
  onOrbAttention = () => {},
  yields = () => false,
}) {
  // The host's own: a dialog that owns the keyboard, a field or a shortcut of the host's. Asked
  // first for every key outside the arrival and for the press that would close the talk; true
  // leaves the event alone entirely. A guard that throws counts as false.
  const hostOwns = (event) => {
    try {
      return Boolean(yields(event));
    } catch {
      return false;
    }
  };
  const doc = win.document;
  const offs = [];
  const on = (target, type, fn, opts) => {
    target.addEventListener(type, fn, opts);
    offs.push(() => target.removeEventListener(type, fn, opts));
  };

  // A hold in progress: { source, pointerId?, cancel }
  let hold = null;
  let holdTimer = 0;
  let pressStart = null; // { id, x, y }
  let suppressClick = false;
  let spaceDown = false;
  let spaceWasOnOrb = false;
  let suppressTimer = 0;
  const clearTimeout = (id) => { if (id) win.clearTimeout(id); };

  const clearHoldTimer = () => {
    if (holdTimer) win.clearTimeout(holdTimer);
    holdTimer = 0;
  };
  const tell = (type, detail) => win.dispatchEvent(new win.CustomEvent(type, { detail }));

  function startHold(source) {
    // A take still being turned into words: the listener would ignore a new hold, so none is sent.
    if (hold || conversation.sending?.()) return;
    hold = { source, cancel: false };
    tell(LISTEN_EVENTS.holdStart, { source });
  }
  function endHold(cancel) {
    clearHoldTimer();
    if (!hold) return;
    const was = hold;
    hold = null;
    tell(LISTEN_EVENTS.holdEnd, { cancel: Boolean(cancel || was.cancel) });
  }

  /** A short press on the orb: the talk opens (the line takes the focus) or closes. */
  function press() {
    if (conversation.isOpen()) conversation.close();
    else conversation.open({ focus: true });
  }

  const hostField = (n) =>
    n instanceof win.Element &&
    (n.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(n.tagName)) &&
    !conversation.root.contains(n) &&
    !slot.contains(n);
  const isTextField = (n) => n && (n.tagName === "TEXTAREA" || n.tagName === "INPUT" || n.isContentEditable);
  const printable = (e) => e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;

  // ---- keys ----
  on(win, "keydown", (e) => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;

    // The arrival. A key with Ctrl, Meta or Alt, a function key or a lone modifier passes
    // untouched (Cmd+R reloads). Printable keys, the space bar, Enter and Escape are taken and end
    // it (a printable key opens the line with that character); every other key (Tab, the arrows)
    // ends it and keeps its own work.
    if (entranceRunning()) {
      if (MODIFIERS.has(e.key) || e.ctrlKey || e.metaKey || e.altKey || /^F\d{1,2}$/.test(e.key)) return;
      // A key typed into a field of the host's own (outside our roots) is the host's when it says so:
      // not prevented, the arrival goes on, nothing opens.
      if (hostField(e.target) && hostOwns(e)) return;
      const taken = printable(e) || e.key === "Enter" || e.key === "Escape";
      if (taken) e.preventDefault();
      unlockSound();
      skipEntrance();
      if (printable(e) && e.key !== " ") conversation.open({ focus: true, char: e.key });
      return;
    }

    if (hostOwns(e)) return;
    const active = doc.activeElement;
    const inLine = active === conversation.line;

    if (e.key === "Escape") {
      if (hold) {
        e.preventDefault();
        hold.cancel = true;
        endHold(true);
        return;
      }
      if (conversation.escape(slot)) e.preventDefault();
      return;
    }

    if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === "k" || e.key === "K")) {
      e.preventDefault();
      if (conversation.isOpen()) conversation.close({ focusOrb: false });
      else conversation.open({ focus: true });
      return;
    }

    if (e.key === " ") {
      const onOrb = active === slot;
      const otherButton = active && active !== slot && (active.tagName === "BUTTON" || active.tagName === "A");
      const lineHasText = inLine && conversation.line.value !== "";
      if (otherButton || lineHasText || (isTextField(active) && !inLine)) return; // the space bar does its usual work
      e.preventDefault();
      if (e.repeat || spaceDown) return;
      if (conversation.sending?.()) return;
      spaceDown = true;
      spaceWasOnOrb = onOrb;
      clearHoldTimer();
      if (listenReady()) holdTimer = win.setTimeout(() => { holdTimer = 0; if (spaceDown) startHold("space"); }, HOLD_MS);
      return;
    }

    if (e.key === "/" && !inLine && !isTextField(active)) {
      e.preventDefault();
      if (conversation.isOpen()) conversation.open({ focus: true, char: "/" });
      else conversation.open({ focus: true });
      return;
    }

    if (printable(e) && !inLine && !isTextField(active)) {
      e.preventDefault();
      conversation.typeChar(e.key);
    }
  }, { capture: true });

  on(win, "keyup", (e) => {
    if (e.key !== " " || !spaceDown) return;
    spaceDown = false;
    // A hold in progress always ends here, whoever owns the key now: a hold can never stick.
    if (hold && hold.source === "space") {
      e.preventDefault();
      endHold(false);
      return;
    }
    clearHoldTimer();
    if (hostOwns(e)) return;
    e.preventDefault();
    // A short tap: types nothing. On the orb it is a press; with the talk closed it opens it.
    if (spaceWasOnOrb) press();
    else if (!conversation.isOpen()) conversation.open({ focus: true });
  }, { capture: true });

  // ---- the orb ----
  // Measured against where the orb was when it was pressed: the talk rises while the person holds.
  const outside = (e) => {
    const r = pressStart?.rect ?? slot.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const radius = Math.min(r.width, r.height) / 2;
    return Math.hypot(e.clientX - cx, e.clientY - cy) - radius > CANCEL_PX;
  };

  on(slot, "pointerdown", (e) => {
    if (entranceRunning() || e.button !== 0 || !e.isPrimary) return;
    pressStart = { id: e.pointerId, rect: slot.getBoundingClientRect() };
    try { slot.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
    clearHoldTimer();
    if (listenReady()) {
      holdTimer = win.setTimeout(() => {
        holdTimer = 0;
        if (pressStart) startHold("orb");
      }, HOLD_MS);
    }
  });
  on(slot, "pointermove", (e) => {
    if (!hold || hold.source !== "orb" || !pressStart || e.pointerId !== pressStart.id) return;
    hold.cancel = outside(e);
  });
  const release = (e, cancelled) => {
    if (!pressStart || e.pointerId !== pressStart.id) return;
    const away = outside(e);
    pressStart = null;
    clearHoldTimer();
    if (hold && hold.source === "orb") {
      // The click that follows a hold's release is not a press; one that never comes is not waited for.
      if (!cancelled) {
        suppressClick = true;
        clearTimeout(suppressTimer);
        suppressTimer = win.setTimeout(() => { suppressClick = false; suppressTimer = 0; }, 400);
      }
      endHold(cancelled || away);
    }
  };
  on(slot, "pointerup", (e) => release(e, false));
  on(slot, "pointercancel", (e) => release(e, true));
  on(slot, "lostpointercapture", (e) => release(e, false));
  on(slot, "contextmenu", (e) => e.preventDefault());
  on(slot, "click", (e) => {
    if (suppressClick) {
      suppressClick = false;
      e.preventDefault();
      return;
    }
    if (entranceRunning()) return;
    press();
  });
  on(slot, "pointerenter", () => onOrbAttention(true));
  on(slot, "pointerleave", () => onOrbAttention(doc.activeElement === slot));
  on(slot, "focus", () => onOrbAttention(true));
  on(slot, "blur", () => onOrbAttention(false));

  // ---- presses anywhere ----
  on(win, "pointerdown", (e) => {
    if (!entranceRunning()) return;
    // During the arrival: the first press unlocks the sound and does not skip; later ones skip.
    if (soundLocked()) {
      unlockSound();
      return;
    }
    skipEntrance();
  }, { capture: true });

  on(win, "pointerdown", (e) => {
    if (entranceRunning() || !conversation.isOpen() || hostOwns(e)) return;
    const target = e.target instanceof win.Element ? e.target : null;
    if (!target || conversation.root.contains(target) || slot.contains(target) || keepTalkOpen(target)) return;
    if (conversation.lineEmpty() && !conversation.busy()) conversation.close();
  });

  // The window left (Cmd+Tab), the page hidden or going away: a hold in progress ends cancelled,
  // and the key and pointer state is cleared so the next press works.
  const letGo = () => {
    if (hold) endHold(true);
    clearHoldTimer();
    spaceDown = false;
    spaceWasOnOrb = false;
    pressStart = null;
    suppressClick = false;
    clearTimeout(suppressTimer);
    suppressTimer = 0;
  };
  on(win, "blur", letGo);
  on(win, "pagehide", letGo);
  on(doc, "visibilitychange", () => { if (doc.hidden) letGo(); });

  return {
    holding: () => (hold ? hold.source : null),
    dispose() {
      if (hold) endHold(true);
      clearHoldTimer();
      clearTimeout(suppressTimer);
      for (const off of offs) off();
      offs.length = 0;
    },
  };
}
