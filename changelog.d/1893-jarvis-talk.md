- Jarvis's talk takes the command bar's place: while Jarvis is on, the search
  field, its microphone and chat buttons and the bar's heading are gone (in a
  window wider than 720 px; the phone layout keeps the old bar). A press on
  the orb, `⌘K` or `/` raises the orb over the owner's own conversation (his
  JARVIS v2 modules, mounted as they are): his line "Ask Jarvis anything" with
  the app's instant rows above it, his exchange in his serif with each word
  shown as his voice says it, and under the line "History" (the chat panel)
  and "Voice on / Voice off". A row runs on Enter only when the line names it
  outright (a known place, a layer, a command, a chosen row), and a `>` line's
  first Enter chooses its row, the second runs it; anything else is a
  question. Questions go to the same chat turn, tools and limits without
  opening the chat panel and are answered by one voice; it folds by itself six
  seconds after the last word. A failed or late status keeps Jarvis;
  `JARVIS_ENABLED` in `src/jarvis/enabled.js` or the server's
  `JARVIS_ENABLED=0` brings the old bar back whole (local build, #1893).
