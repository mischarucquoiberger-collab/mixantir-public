// Fakes for the talk's host tests (SPEC 26.5.15: the builder's own file).

/** A window with events and timers that only run when told. */
export function fakeTalkWindow() {
  const target = new EventTarget();
  let seq = 0;
  const timers = new Map();
  return {
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    CustomEvent,
    setTimeout(fn, ms) {
      const id = ++seq;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    timers,
    fire(id) {
      const t = timers.get(id);
      timers.delete(id);
      t?.fn();
    },
  };
}

/** Voice controls that record what they are told and answer like the chat. */
export function fakeChatControls(
  win,
  { answer = null, code = null, limit = null, take = true } = {},
) {
  const told = [];
  return {
    told,
    emit(name, ...args) {
      told.push([name, ...args]);
      if (name !== 'chat-ask' || !take) return;
      win.dispatchEvent(new CustomEvent('mixantir:chat-pending'));
      if (answer !== null)
        queueMicrotask(() =>
          win.dispatchEvent(
            new CustomEvent('mixantir:chat-reply', {
              detail: { text: answer },
            }),
          ),
        );
      else if (code !== null)
        queueMicrotask(() =>
          win.dispatchEvent(
            new CustomEvent('mixantir:chat-idle', {
              detail: limit ? { code, limit } : { code },
            }),
          ),
        );
    },
  };
}
