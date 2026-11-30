/**
 * The brain (SPEC 27.4.4): ask(messages, { signal }) for the owner's
 * conversation. The last user message first meets the attached line's Enter
 * rule (the omnibar store's resolveLine): when a row ran, the answer is one short
 * sentence for that row ("Flying to Paris."). Otherwise the app's chat turn
 * runs, in the chat's own session, record, tools and limits, without opening
 * the chat panel; its reply is the answer.
 *
 * A line typed and sent by Enter skips the rule: the attached line's Enter
 * rule already ran under his line and decided that no row runs (createTypedMark).
 * The rule is for words that were heard and for questions sent from
 * elsewhere (mixantir:jarvis-ask).
 *
 * The chat turn is followed by the window events src/voice/chatControl.js
 * sends once per turn: mixantir:chat-pending as it goes out, then
 * mixantir:chat-reply { text } or mixantir:chat-idle { code }, and
 * mixantir:chat-progress each time something of the answer arrived. It is
 * started through the voice controls' 'chat-ask' and stopped through
 * 'chat-stop'. One turn at a time: a new question stops the one before.
 * A turn the day's ceiling refused (idle { code, limit: 'day' }) is his
 * DAILY_LIMIT: his conversation then says the day's questions are used up
 * and offers no "Try again".
 */

import { DAILY_LIMIT } from '../snapshot/shell/words.js';

export const CHAT_EVENTS = Object.freeze({
  pending: 'mixantir:chat-pending',
  progress: 'mixantir:chat-progress',
  reply: 'mixantir:chat-reply',
  idle: 'mixantir:chat-idle',
});
/** A turn with no word back for this long is given up (the chat's own limit is 30 s a step). */
export const TURN_LIMIT_MS = 120000;
/**
 * Nothing of the answer for this long, from the question or from the last
 * thing that arrived: the turn is given up as slow (his transport's
 * IDLE_STREAM_TIMEOUT_MS in js/chat.js, 45 s; the chat's own is 90 s).
 */
export const SILENCE_MS = 45000;
/** His codes for an answer that did not come. */
export const BRAIN_CODES = Object.freeze([
  'API_KEY_MISSING',
  'RATE_LIMITED',
  'NETWORK',
  'TIMEOUT',
  'STOPPED',
  DAILY_LIMIT,
]);

const stopped = () => ({ ok: false, stopped: true, code: 'STOPPED' });
const isAbort = (error) => error?.name === 'AbortError';

/** The last user message's words. */
export function lastQuestion(messages) {
  for (let i = (messages?.length ?? 0) - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role === 'user' && typeof m.content === 'string')
      return m.content.trim();
  }
  return '';
}

/**
 * The fact that a question was typed and sent by Enter, carried from the
 * line's Enter (src/jarvis/talk/mount.js) to the brain: one mark for one
 * question. The brain's next ask takes it in the same task (his Enter asks
 * at once); taken or not, it is gone after that ask, and a mark no ask took
 * is gone at the next turn of the event loop. So it never reaches a later
 * question, heard or sent.
 * @param {{ setTimeout?: (fn: () => void, ms: number) => unknown }} [timers]
 */
export function createTypedMark(timers = globalThis) {
  let mark = null;
  return {
    /** @param {string} text The line's words as Enter sent them. */
    set(text) {
      const token = { text: String(text ?? '').trim() };
      mark = token;
      timers?.setTimeout?.(() => {
        if (mark === token) mark = null;
      }, 0);
    },
    /** True once, for the question that was typed; the mark goes either way. */
    take(text) {
      const was = mark;
      mark = null;
      return Boolean(was) && was.text !== '' && was.text === text;
    },
  };
}

/**
 * The app's chat turn as a promise.
 * @param {{ window: Window, controls: () => ({ emit: Function } | null),
 *   limitMs?: number, silenceMs?: number,
 *   reachable?: () => Promise<boolean> }} options
 *   reachable: whether the app's server answers now. A turn that failed as
 *   NETWORK (the chat says "Could not connect" for a refused connection and
 *   for a server's error alike) is told as unreachable only when it does
 *   not; else it failed (ANSWER).
 */
export function createChatTurn({
  window: win,
  controls,
  limitMs = TURN_LIMIT_MS,
  silenceMs = SILENCE_MS,
  reachable = null,
}) {
  let running = null;
  function ask(text, { signal } = {}) {
    running?.end(stopped(), true);
    return new Promise((resolve) => {
      const ui = controls?.();
      if (!ui?.emit) return resolve({ ok: false, code: 'NETWORK' });
      if (signal?.aborted) return resolve(stopped());
      let started = false;
      let done = false;
      const offs = [];
      const on = (type, fn) => {
        win.addEventListener(type, fn);
        offs.push(() => win.removeEventListener(type, fn));
      };
      const slow = () => end({ ok: false, code: 'TIMEOUT' }, true);
      const timer = win.setTimeout(slow, limitMs);
      let silence = win.setTimeout(slow, silenceMs);
      const heardFrom = () => {
        win.clearTimeout(silence);
        silence = win.setTimeout(slow, silenceMs);
      };
      const turn = {
        end(result, stop = false) {
          if (done) return;
          done = true;
          win.clearTimeout(timer);
          win.clearTimeout(silence);
          for (const off of offs) off();
          signal?.removeEventListener?.('abort', onAbort);
          if (running === turn) running = null;
          if (stop && started) {
            try {
              ui.emit('chat-stop');
            } catch {
              // The chat is gone; nothing to stop.
            }
          }
          if (typeof result?.then !== 'function') return resolve(result);
          // The code is still being decided: a stop meanwhile is a stop.
          if (signal?.aborted) return resolve(stopped());
          const aborted = new Promise((settle) =>
            signal?.addEventListener?.('abort', () => settle(stopped()), {
              once: true,
            }),
          );
          resolve(Promise.race([result, aborted]));
        },
      };
      const end = (result, stop) => turn.end(result, stop);
      const onAbort = () => end(stopped(), true);
      running = turn;
      on(CHAT_EVENTS.pending, () => {
        started = true;
        heardFrom();
      });
      on(CHAT_EVENTS.progress, () => {
        if (started) heardFrom();
      });
      on(CHAT_EVENTS.reply, (event) => {
        if (!started) return;
        const reply = String(event?.detail?.text ?? '').trim();
        end(reply ? { ok: true, text: reply } : { ok: false, code: 'ANSWER' });
      });
      on(CHAT_EVENTS.idle, (event) => {
        if (!started) return;
        if (event?.detail?.limit === 'day')
          return end({ ok: false, code: DAILY_LIMIT });
        const given = event?.detail?.code;
        const code = typeof given === 'string' && given ? given : 'ANSWER';
        if (code !== 'NETWORK' || typeof reachable !== 'function')
          return end({ ok: false, code });
        end(
          Promise.resolve()
            .then(reachable)
            .then(
              (ok) => ({ ok: false, code: ok ? 'ANSWER' : 'NETWORK' }),
              () => ({ ok: false, code: 'NETWORK' }),
            ),
        );
      });
      signal?.addEventListener?.('abort', onAbort, { once: true });
      try {
        ui.emit('chat-ask', text);
      } catch {
        return end({ ok: false, code: 'ANSWER' });
      }
      // The chat did not take it (a turn of its own still running, or no session).
      if (!started && !done) end({ ok: false, code: 'RATE_LIMITED' });
    });
  }
  return {
    ask,
    busy: () => Boolean(running),
    stop: () => running?.end(stopped(), true),
  };
}

/**
 * @param {{
 *   resolveLine: (text: string, options: { signal?: AbortSignal }) => Promise<{ ran: boolean, kind?: string, label?: string, subject?: string }>,
 *   chat: { ask: (text: string, options: { signal?: AbortSignal }) => Promise<object> },
 *   sentence: (row: { kind: string, label: string }) => string,
 *   typed?: (text: string) => boolean,
 * }} options
 *   typed: true when this question was typed and sent by Enter (a
 *   createTypedMark's take): it goes straight to the chat turn.
 */
export function createBrain({ resolveLine, chat, sentence, typed = null }) {
  let last = 'none';
  return {
    kind: () => last,
    async ask(messages, { signal } = {}) {
      const text = lastQuestion(messages);
      // Taken first, so no mark outlives this question.
      const wasTyped = Boolean(typed?.(text));
      if (!text) return { ok: false, code: 'ANSWER' };
      if (signal?.aborted) return stopped();
      try {
        const row =
          resolveLine && !wasTyped
            ? await resolveLine(text, { signal })
            : { ran: false };
        if (signal?.aborted) return stopped();
        if (row?.ran) {
          last = 'row';
          // The row's subject (the place's, the layer's, the command's own
          // name): its label may hold its own verb ("Go to Paris").
          const subject = String(row.subject ?? '').trim();
          return {
            ok: true,
            text: sentence({ kind: row.kind, label: subject || row.label }),
          };
        }
      } catch (error) {
        if (isAbort(error) || signal?.aborted) return stopped();
        // The rule failed: the question still goes to the chat.
      }
      last = 'chat';
      try {
        return await chat.ask(text, { signal });
      } catch (error) {
        return isAbort(error) || signal?.aborted
          ? stopped()
          : { ok: false, code: 'ANSWER' };
      }
    },
  };
}
