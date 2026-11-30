// Every sentence a person reads on the page, in one table a host can replace
// (Mixantir passes its catalog's words to mountConversation). Plain sentence
// case, no technical terms. Nothing here acts at import time.

import { greetingFor } from "../js/chat.js";

/** @type {Readonly<Record<string, string>>} */
export const WORDS = Object.freeze({
  // the line
  placeholder: "Ask Jarvis anything",
  lineLabel: "Ask Jarvis",
  send: "Send",
  stop: "Stop",
  listening: "Listening…",
  oneMoment: "One moment…",
  thinking: "Thinking…",
  tryAgain: "Try again",
  lineHint: "Hold the space bar or the orb to talk",
  lineHintTouch: "Hold the orb to talk",
  exchangeLabel: "Conversation with Jarvis",
  talkLabel: "Talk to Jarvis",
  settingsLabel: "Settings",

  // the line's first words when the arrival did not say the owner's sentence (as greetingFor in js/chat.js)
  greetMorning: "Good morning. What can I do for you?",
  greetAfternoon: "Good afternoon. What can I do for you?",
  greetEvening: "Good evening. What can I do for you?",
  greetLate: "You're up late. What do you need?",

  // the orb and the page
  orbLabel: "Talk to Jarvis",
  orbLabelOpen: "Close the conversation",
  voiceOn: "Voice on",
  voiceOff: "Voice off",
  replay: "Replay intro",
  credit: "Orb, flight and lens flare made in Blender",
  soundNote: "Click anywhere to hear Jarvis",
  hintListen: "Hold the space bar to talk, or start typing",
  hintTouchListen: "Hold the orb to talk, or tap it to type",
  hintType: "Start typing to ask Jarvis",
  hintTouchType: "Tap the orb to ask Jarvis",

  // answers that did not come
  failed: "I couldn't answer that just now.",
  unreachable: "I cannot reach the server.",
  needsKey: "Jarvis needs the OpenAI key.",
  busy: "Too many questions at once. Give me a moment.",
  spent: "Today's questions are used up. Ask me again tomorrow.",
  slow: "That took too long.",

  // listening (the listener's codes)
  "nothing-heard": "I heard nothing.",
  "not-allowed": "The microphone is not allowed. Allow it in System Settings, Privacy & Security, Microphone.",
  "no-microphone": "No microphone was found.",
  "too-long": "That was too long. Thirty seconds at most.",
  limit: "Today's listening limit is reached.",
  rate: "Too many takes at once. Give me a moment.",
  "key-not-set": "Listening needs the OpenAI key.",
  failed_listen: "I could not hear that. Try again.",
});

const GREETING_KEYS = ["greetMorning", "greetAfternoon", "greetEvening", "greetLate"];
const DEFAULT_GREETINGS = GREETING_KEYS.map((key) => WORDS[key]);

/**
 * The greeting by the time of day, from the table: js/chat.js greetingFor decides
 * which of the four the hour is, the table says it.
 * @param {number} hour 0..23
 * @param {Record<string, string>} words
 */
export function greetingSentence(hour, words = WORDS) {
  const index = DEFAULT_GREETINGS.indexOf(greetingFor(hour));
  return words[GREETING_KEYS[index < 0 ? 0 : index]] ?? greetingFor(hour);
}

/**
 * The hint under the docked orb: holding to talk only when listening is ready (a microphone, a
 * recorder that can make a container the server measures, the key); otherwise typing.
 * @param {boolean} listenReady
 * @param {boolean} touch
 * @param {Record<string, string>} words
 */
export function hintSentence(listenReady, touch, words = WORDS) {
  if (listenReady) return touch ? words.hintTouchListen : words.hintListen;
  return touch ? words.hintTouchType : words.hintType;
}

/** The brain's code for the daily ceiling: the day's questions are used up. */
export const DAILY_LIMIT = "DAILY_LIMIT";

/**
 * Asking the same again can help: false for the daily ceiling (DAILY_LIMIT), where no
 * "Try again" is offered.
 * @param {string} code
 */
export function canRetry(code) {
  return code !== DAILY_LIMIT;
}

/**
 * The sentence for a failed answer, from the brain's code. The server's own
 * text is never shown: it may be technical.
 * @param {string} code
 * @param {Record<string, string>} words
 */
export function failureSentence(code, words = WORDS) {
  if (code === DAILY_LIMIT) return words.spent ?? WORDS.spent;
  switch (code) {
    case "API_KEY_MISSING":
    case "API_KEY_REJECTED":
    case "ACCESS_DENIED":
    case "CODEX_OAUTH_REQUIRED":
    case "KEY_NOT_SET":
      return words.needsKey;
    case "RATE_LIMITED":
    case "QUOTA_EXCEEDED":
      return words.busy;
    case "NETWORK":
    case "HTTP":
      return words.unreachable;
    case "TIMEOUT":
      return words.slow;
    default:
      return words.failed;
  }
}

/**
 * The sentence for a listener's error code.
 * @param {string} code
 * @param {Record<string, string>} words
 */
export function listenSentence(code, words = WORDS) {
  if (!LISTEN_CODES.includes(code)) return words.failed_listen;
  return words[code] ?? WORDS[code];
}

/** The listener's error codes that have a sentence of their own; any other code is "failed". */
export const LISTEN_CODES = Object.freeze(["nothing-heard", "not-allowed", "no-microphone", "too-long", "limit", "rate", "key-not-set"]);
