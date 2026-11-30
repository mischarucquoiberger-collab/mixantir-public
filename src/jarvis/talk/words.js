import { msg } from '../../i18n/index.js';

/**
 * The words of the owner's talk (SPEC 27.4.5): every key of his WORDS
 * (src/jarvis/snapshot/shell/words.js) in the app's catalogs, so his
 * conversation speaks the page's language. lineHint and lineHintTouch are
 * the app's own (the line also takes places, layers and > commands).
 */
export const TALK_WORDS = Object.freeze({
  placeholder: msg('Ask Jarvis anything'),
  lineLabel: msg('Ask Jarvis'),
  send: msg('Send'),
  stop: msg('Stop'),
  listening: msg('Listening…'),
  oneMoment: msg('One moment…'),
  thinking: msg('Thinking…'),
  tryAgain: msg('Try again'),
  lineHint: msg(
    'Places, layers, > commands. Hold the space bar or the orb to talk.',
  ),
  lineHintTouch: msg('Places, layers, > commands. Hold the orb to talk.'),
  exchangeLabel: msg('Conversation with Jarvis'),
  talkLabel: msg('Talk to Jarvis'),
  settingsLabel: msg('Settings'),
  greetMorning: msg('Good morning. What can I do for you?'),
  greetAfternoon: msg('Good afternoon. What can I do for you?'),
  greetEvening: msg('Good evening. What can I do for you?'),
  greetLate: msg("You're up late. What do you need?"),
  orbLabel: msg('Talk to Jarvis'),
  orbLabelOpen: msg('Close the conversation'),
  voiceOn: msg('Voice on'),
  voiceOff: msg('Voice off'),
  replay: msg('Replay intro'),
  credit: msg('Orb, flight and lens flare made in Blender'),
  soundNote: msg('Click anywhere to hear Jarvis'),
  hintListen: msg('Hold the space bar to talk, or start typing'),
  hintTouchListen: msg('Hold the orb to talk, or tap it to type'),
  hintType: msg('Start typing to ask Jarvis'),
  hintTouchType: msg('Tap the orb to ask Jarvis'),
  failed: msg("I couldn't answer that just now."),
  unreachable: msg('I cannot reach the server.'),
  needsKey: msg('Jarvis needs the OpenAI key.'),
  busy: msg('Too many questions at once. Give me a moment.'),
  spent: msg("Today's questions are used up. Ask me again tomorrow."),
  slow: msg('That took too long.'),
  'nothing-heard': msg('I heard nothing.'),
  'not-allowed': msg(
    'The microphone is not allowed. Allow it in System Settings, Privacy & Security, Microphone.',
  ),
  'no-microphone': msg('No microphone was found.'),
  'too-long': msg('That was too long. Thirty seconds at most.'),
  limit: msg("Today's listening limit is reached."),
  rate: msg('Too many takes at once. Give me a moment.'),
  'key-not-set': msg('Listening needs the OpenAI key.'),
  failed_listen: msg('I could not hear that. Try again.'),
});

/** The host's own words around his talk (SPEC 27.6.2 and 26.5.8). */
export const HOST_WORDS = Object.freeze({
  history: msg('History'),
  live: msg('Live conversation. Escape ends it.'),
  // The last resort (src/jarvis/start.js): his talk could not be mounted.
  talkFailed: msg(
    'Jarvis could not start his conversation. The old bar is here instead.',
  ),
});

/** What the line says after a row ran (SPEC 27.4.4), by the row's kind. */
export const ROW_SENTENCES = Object.freeze({
  place: msg('Flying to {label}.'),
  'sel-fly': msg('Flying to {label}.'),
  layer: msg('Done: {label}.'),
  plan: msg('Done: {label}.'),
  'count-show': msg('Done: {label}.'),
  mic: msg('Live conversation. Escape ends it.'),
  guide: msg('Here is {label}.'),
  entity: msg('Here is {label}.'),
  'sel-follow': msg('Following {label}.'),
  'sel-cockpit': msg('Cockpit: {label}.'),
  'sel-close': msg('Done: {label}.'),
  'open-draw': msg('Done: {label}.'),
});

/**
 * Every key of his WORDS, in the page's language.
 * @param {(text: string, values?: object) => string} t The app's translator.
 * @returns {Record<string, string>}
 */
export function wordsFor(t) {
  return Object.fromEntries(
    Object.entries(TALK_WORDS).map(([key, text]) => [key, t(text)]),
  );
}

/**
 * The one short sentence after a row ran: "Flying to Paris."
 * @param {(text: string, values?: object) => string} t
 * @param {{ kind?: string, label?: string }} row
 */
export function rowSentence(t, { kind, label } = {}) {
  const text = String(label ?? '')
    .trim()
    .replace(/[.!?…。]+$/u, '');
  const pattern = ROW_SENTENCES[kind] || ROW_SENTENCES.layer;
  return t(pattern, { label: text || '…' });
}
