- Jarvis's orb runs on the owner's new orb core (JARVIS v2) and draws itself
  at its true size in every place: the app's host page is rebuilt on his
  native calls, without wrapping anything of his, and moves the orb by moving
  its slot on his own easing. At rest the orb's frame becomes a small column
  that holds both the dock and the new talk place above it, so the orb goes
  to the talk place and back (`talk(open, ms)`, `setTalkPlace(rect)`) without
  a swap and turns around mid-move without a jump. `scripts/sync-jarvis.mjs`
  also brings his fonts (Redaction and Doto, SIL Open Font License),
  `css/talk.css`, and his talk modules into `src/jarvis/snapshot/`, where the
  imports of his mirror of the app are generated re-exports of the app's own
  modules; `--check` compares both folders (local build, #1890).
