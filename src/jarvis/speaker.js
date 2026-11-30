// src/jarvis/speaker.js — Jarvis answers out loud (SPEC 24.3 decision 8).
// The typed chat announces its turns by window events (src/voice/chatControl.js);
// the final answer is made speakable, cut to the server's 700 characters, and
// asked of /api/jarvis/speak as two clips at once: the first sentence, so he
// starts soon, and the rest. They play in order through the voice player while
// the orb follows the voice and the music dips under it. He falls silent when
// the microphone's live conversation starts (src/voice/sessionCommands.js) and
// when JARVIS VOICE is turned off.
import { SETTINGS_EVENT } from '../audio/soundSettings.js';

export const CHAT_EVENTS = Object.freeze({
  pending: 'mixantir:chat-pending',
  reply: 'mixantir:chat-reply',
  idle: 'mixantir:chat-idle',
  voice: 'mixantir:voice-start',
});
export const SPEAK_LIMIT = 700;
/** A clip not answered in this long is given up (the server tries two voices, 20 s each). */
export const SPEAK_TIMEOUT_MS = 45_000;
export const CODE_WORDS = 'see the code in the chat';
export const BUDGET_NOTE = 'voice ceiling reached today';
const SPEAK_ENDPOINT = '/api/jarvis/speak';
const VOICE_FADE_MS = 150;
const DUCK_IN_MS = 250;
const DUCK_OUT_MS = 600;
// Voices that never speak: no server key, the switch off, sound not allowed.
const QUIET_VOICES = new Set(['none', 'off', 'locked']);

const EMOJI =
  /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}︎️‍⃣]/gu;
// A sentence ends at . ! ? or … (closing quotes and brackets kept) before a
// space and a word that does not start in lower case ("e.g. the" goes on), or
// at a full-width 。！？ anywhere.
const SENTENCE_END = /[.!?…]+["'”’)\]]*(?=\s+[^\s\p{Ll}]|\s*$)|[。！？]+/gu;
const LINE_ENDS = /[.!?…:;,。！？]$/;

const FENCE = /^[ \t]*(`{3,}|~{3,})/;
const AUTOLINK = /<(?:https?:\/\/|mailto:)[^>\s]*>/gi;
const BARE_ADDRESS = /\b(?:https?:\/\/|www\.)[^\s<>()]*[^\s<>().,;:!?'"]/gi;
const LIST_MARK = /^\s*(?:(?:>\s*)+|[-*+•]\s+|\d{1,3}[.)]\s+)*/;
const DEFAULT_CLOCK = {
  now: () => globalThis.performance?.now?.() ?? Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (id) => globalThis.clearTimeout(id),
};

const safe = (fn) => {
  try {
    return fn();
  } catch {
    return undefined;
  }
};

// Each fenced code block, closed or not, becomes CODE_WORDS on its own line.
function replaceCodeBlocks(text) {
  const out = [];
  let fence = '';
  for (const line of text.split('\n')) {
    const match = FENCE.exec(line);
    if (fence) {
      if (
        match?.[1][0] === fence[0] &&
        match[1].length >= fence.length &&
        line.trim() === match[1]
      )
        fence = '';
      continue;
    }
    if (!match) {
      out.push(line);
      continue;
    }
    out.push(`${CODE_WORDS}.`);
    // A fence closed on its own line is inline code, not a block.
    const after = line.trim().slice(match[1].length);
    if (!after.includes(match[1].slice(0, 3))) fence = match[1];
  }
  return out.join('\n');
}

/** An address's host name, without www.: "docs.example.com". */
function hostOf(address) {
  if (/^mailto:/i.test(address)) return '';
  const match = /^(?:[a-z][\w+.-]*:\/\/)?(?:[^@/?#\s]*@)?([^/?#:\s]+)/i.exec(
    address,
  );
  return match ? match[1].replace(/^www\./i, '') : '';
}

// An address inside a sentence is said by its host name; a line that is only
// addresses goes.
function sayAddresses(line) {
  const without = line.replace(AUTOLINK, '').replace(BARE_ADDRESS, '');
  if (!/[\p{L}\p{N}]/u.test(without.replace(LIST_MARK, ''))) return without;
  return line
    .replace(AUTOLINK, (link) => hostOf(link.slice(1, -1)))
    .replace(BARE_ADDRESS, hostOf);
}

/** Markdown answer -> words to speak: no marks, code or emoji; addresses by their host. */
export function speakableText(value) {
  if (typeof value !== 'string') return '';
  let text = replaceCodeBlocks(value.replace(/\r\n?/g, '\n'));
  text = text
    .replace(/^[ \t]*\[[^\]\n]+\]:[ \t]*\S+.*$/gm, '')
    .replace(/!\[([^\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/g, '$1')
    .replace(/\[([^\]\n]+)\]\((?:[^()\n]|\([^()\n]*\))*\)/g, '$1')
    .replace(/\[([^\]\n]+)\]\[[^\]\n]*\]/g, '$1')
    .split('\n')
    .map(sayAddresses)
    .join('\n')
    .replace(/<\/?[a-z][^>\n]*>/gi, '')
    .replace(/`+([^`\n]*)`+/g, '$1')
    .replace(EMOJI, '');
  const lines = [];
  for (let line of text.split('\n')) {
    line = line
      .replace(/^\s*(?:[-*_]\s*){3,}$/, '')
      .replace(/^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/, '')
      .replace(/^\s{0,3}#{1,6}\s+/, '')
      .replace(/^\s*(?:>\s*)+/, '')
      .replace(/^\s*(?:[-*+•]|\d{1,3}[.)])\s+/, '')
      .replace(/^\[[ xX]\]\s+/, '');
    if (/\|/.test(line))
      line = line
        .split('|')
        .map((cell) => cell.trim())
        .filter(Boolean)
        .join(', ');
    line = line
      .replace(/(\*\*|__|~~)(?=\S)([\s\S]*?\S)\1/g, '$2')
      .replace(/(^|[^\w*])\*(?=\S)([^*]*?\S)\*(?![\w*])/g, '$1$2')
      .replace(/(^|[^\w])_(?=\S)([^_]*?\S)_(?!\w)/g, '$1$2')
      .replace(/\*\*|~~/g, '')
      .replace(/\(\s*\)/g, '')
      .replace(/\(\s+/g, '(')
      .replace(/\s+\)/g, ')')
      .replace(/\s+/g, ' ')
      .trim();
    if (!line || !/[\p{L}\p{N}]/u.test(line)) continue;
    lines.push(LINE_ENDS.test(line) ? line : `${line}.`);
  }
  const words = [];
  for (const line of lines)
    if (!(line === `${CODE_WORDS}.` && words.at(-1) === line)) words.push(line);
  return words
    .join(' ')
    .replace(/\s+([.,!?;:…])/g, '$1')
    .replace(/([,;:])\./g, '.')
    .trim();
}

/** End offsets of the sentences in text. */
function sentenceEnds(text) {
  const ends = [];
  for (const match of text.matchAll(SENTENCE_END))
    ends.push(match.index + match[0].length);
  return ends;
}

/** At most `limit` characters, cut at a sentence end when there is one. */
export function limitSpeech(text, limit = SPEAK_LIMIT) {
  if (text.length <= limit) return text;
  const end = sentenceEnds(text)
    .filter((offset) => offset <= limit)
    .at(-1);
  if (end) return text.slice(0, end).trim();
  const head = text.slice(0, limit - 1);
  const space = head.lastIndexOf(' ');
  return `${(space > limit / 2 ? head.slice(0, space) : head).trim()}…`;
}

/** [first sentence, the rest]; the rest is '' for a single sentence. */
export function splitFirstSentence(text) {
  const end = sentenceEnds(text).find(
    (offset) => text.slice(offset).trim() !== '',
  );
  if (!end) return [text.trim(), ''];
  return [text.slice(0, end).trim(), text.slice(end).trim()];
}

/**
 * createSpeaker({ window, fetch, voice, orb, ambience, store, settings })
 * voice: src/jarvis/voicePlayer.js; orb: src/jarvis/orbFrame.js, or a function
 * answering it when asked (null while there is none to drive); ambience: the
 * music's handle with setDuck (or a function answering it, as the music may
 * start later); store: the pinia store "jarvis"; settings(): the sound
 * settings { jarvis }. Nothing here throws, and a clip that answers after its
 * turn was interrupted is never played.
 */
export function createSpeaker({
  window: win = globalThis.window,
  fetch: fetchImpl = win?.fetch ? (...args) => win.fetch(...args) : undefined,
  voice,
  orb,
  ambience,
  store,
  settings,
  duck = 0.5,
  endpoint = SPEAK_ENDPOINT,
  clock = DEFAULT_CLOCK,
} = {}) {
  let current = null;
  let detach = null;
  const music = () => (typeof ambience === 'function' ? ambience() : ambience);
  const theOrb = () => (typeof orb === 'function' ? safe(orb) : orb);
  const now = () => safe(() => clock.now()) ?? 0;
  const mood = (name) => {
    safe(() => store?.setMood?.(name));
    safe(() => theOrb()?.setMood?.(name));
  };
  const switchOn = () => {
    if (typeof settings !== 'function') return true;
    const value = safe(settings);
    return value !== undefined && value?.jarvis !== false;
  };
  const quietReason = () => {
    if (!switchOn()) return 'switch-off';
    const kind = safe(() => store?.voice);
    if (QUIET_VOICES.has(kind)) return `voice-${kind}`;
    return '';
  };

  // Ends an utterance: its requests are dropped, the orb and music let go.
  function release(token, { fade = false, nextMood = 'idle' } = {}) {
    if (current === token) current = null;
    safe(() => token.controller.abort());
    if (fade && token.playing) safe(() => voice?.stop?.(VOICE_FADE_MS));
    token.playing = false;
    if (token.speaking) safe(() => theOrb()?.setLevel?.(null));
    if (token.ducked) safe(() => music()?.setDuck?.(1, DUCK_OUT_MS));
    token.ducked = token.speaking = false;
    if (nextMood) mood(nextMood);
  }

  function halt(nextMood) {
    if (current) release(current, { fade: true, nextMood });
  }

  // Ends as a network fault when the turn is interrupted or after
  // SPEAK_TIMEOUT_MS.
  async function requestClip(text, token) {
    const request = new AbortController();
    let timer;
    const clear = () => {
      if (timer !== undefined) safe(() => clock.clearTimeout(timer));
      timer = undefined;
    };
    const abort = () => {
      clear();
      request.abort();
    };
    const turn = token.controller.signal;
    turn.addEventListener('abort', abort, { once: true });
    timer = safe(() => clock.setTimeout(abort, SPEAK_TIMEOUT_MS));
    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
        signal: request.signal,
        cache: 'no-store',
        credentials: 'same-origin',
        redirect: 'error',
      });
      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      if (data?.ok === true && typeof data.audio === 'string' && data.audio)
        return {
          clip: {
            audio: data.audio,
            mime: typeof data.mime === 'string' ? data.mime : 'audio/mpeg',
            text: typeof data.text === 'string' ? data.text : text,
            words: Array.isArray(data.words) ? data.words : null,
          },
        };
      return {
        code:
          typeof data?.code === 'string'
            ? data.code
            : response?.ok
              ? 'ANSWER'
              : 'HTTP',
      };
    } catch {
      return { code: 'NETWORK' };
    } finally {
      clear();
      turn.removeEventListener('abort', abort);
    }
  }

  // Only a missing key and the day's ceiling say something that lasts. BUSY
  // (the server's day count could not be read just now) and the rest are a
  // moment's trouble: no note, and the next answer asks for its clip again.
  function noteFailure(code) {
    if (code === 'KEY_NOT_SET') safe(() => store?.setVoice?.('none', ''));
    else if (code === 'BUDGET')
      safe(() => store?.setVoice?.(store.voice, BUDGET_NOTE));
  }

  // The orb's speaking mood and the music's dip, once the voice sounds.
  function sounding(token) {
    if (current !== token || token.speaking) return;
    token.speaking = true;
    mood('speaking');
    token.ducked = true;
    safe(() => music()?.setDuck?.(duck, DUCK_IN_MS));
  }

  // Resolves as the clip has ended: when play() answers, true only when it
  // played. A player that answers as the clip starts still ends at onEnd or
  // after the duration it gave. The voice sounds at onStart, its first level
  // or an answer that it played; a clip that never sounds leaves the orb and
  // the music alone (the real player calls onEnd on a failure too).
  function playClip(token, clip) {
    return new Promise((resolve) => {
      let finished = false;
      let answered = false;
      let ended = false;
      let timer = null;
      const done = (played) => {
        if (finished) return;
        finished = true;
        if (timer !== null) safe(() => clock.clearTimeout(timer));
        resolve(played);
      };
      const started = now();
      let answer;
      try {
        answer = voice.play(clip, {
          onStart: () => sounding(token),
          onLevel(level, bands) {
            if (current !== token || !token.playing) return;
            sounding(token);
            safe(() => theOrb()?.setLevel?.(level, bands));
          },
          onEnd() {
            if (answered) done(true);
            else ended = true;
          },
        });
      } catch {
        return done(false);
      }
      Promise.resolve(answer).then(
        (result) => {
          answered = true;
          if (result?.played !== true) return done(false);
          sounding(token);
          if (ended) return done(true);
          const left = Number(result.durationMs) - (now() - started);
          if (!(left > 50) || finished) return done(true);
          timer = safe(() => clock.setTimeout(() => done(true), left)) ?? null;
          if (timer === null) done(true);
        },
        () => done(false),
      );
    });
  }

  async function say(text) {
    halt(null);
    const reason = quietReason();
    const spoken = reason ? '' : limitSpeech(speakableText(text));
    if (reason || !spoken || typeof fetchImpl !== 'function' || !voice?.play) {
      mood('idle');
      return {
        spoken: false,
        reason: reason || (spoken ? 'unwired' : 'empty'),
      };
    }
    const token = {
      controller: new AbortController(),
      playing: false,
      speaking: false,
      ducked: false,
    };
    current = token;
    mood('thinking');
    const requests = splitFirstSentence(spoken)
      .filter(Boolean)
      .map((piece) => requestClip(piece, token));
    let played = 0;
    let failure = '';
    for (const request of requests) {
      const answer = await request;
      if (current !== token) return { spoken: played > 0, reason: 'stopped' };
      if (!answer.clip) {
        failure = answer.code;
        noteFailure(answer.code);
        break;
      }
      if (store?.note === BUDGET_NOTE)
        safe(() => store.setVoice?.(store.voice, ''));
      token.playing = true;
      const ok = await playClip(token, answer.clip);
      if (current !== token) return { spoken: played > 0, reason: 'stopped' };
      token.playing = false;
      // A clip that did not sound: the next one is still tried.
      if (ok) played++;
      else failure = 'not-played';
    }
    release(token);
    return played
      ? { spoken: true, reason: failure || 'done' }
      : { spoken: false, reason: failure || 'not-played' };
  }

  function attach(target = win) {
    detach?.();
    if (!target?.addEventListener) return () => {};
    const onPending = () => {
      // A new question interrupts him.
      halt(null);
      mood('thinking');
    };
    const onReply = (event) => void say(event?.detail?.text);
    const onIdle = () => {
      if (!current) mood('idle');
    };
    // The microphone's live conversation has its own voice: he falls silent.
    const onVoice = () => {
      halt(null);
      mood('idle');
    };
    // JARVIS VOICE turned off while he speaks or fetches: words only.
    const onSettings = (event) => {
      if (event?.detail?.jarvis === false || !switchOn()) halt('idle');
    };
    target.addEventListener(CHAT_EVENTS.pending, onPending);
    target.addEventListener(CHAT_EVENTS.reply, onReply);
    target.addEventListener(CHAT_EVENTS.idle, onIdle);
    target.addEventListener(CHAT_EVENTS.voice, onVoice);
    target.addEventListener(SETTINGS_EVENT, onSettings);
    const off = () => {
      target.removeEventListener(CHAT_EVENTS.pending, onPending);
      target.removeEventListener(CHAT_EVENTS.reply, onReply);
      target.removeEventListener(CHAT_EVENTS.idle, onIdle);
      target.removeEventListener(CHAT_EVENTS.voice, onVoice);
      target.removeEventListener(SETTINGS_EVENT, onSettings);
      if (detach === off) detach = null;
    };
    detach = off;
    return off;
  }

  return {
    say,
    stop: () => halt('idle'),
    attach,
    speaking: () => Boolean(current?.speaking),
    dispose() {
      detach?.();
      halt('idle');
    },
  };
}
