- Jarvis's server tells the model the truth about the microphone: a typed
  question's instructions now say that the person may type, or hold the orb
  or the space bar and speak, and that their speech arrives as text (the old
  "no microphone is used here" is gone; the texts with Jarvis off are
  unchanged). `npm test` runs with `MIXANTIR_NO_SPEND=1` and a guard that
  makes a fetch to OpenAI, ElevenLabs or the Gemini API throw.
  `scripts/sync-jarvis.mjs` refuses an `out` without its `shellOut`, records
  its source relative to the repository, and `--check` exits 3 ("behind his
  folder: N files") when only his folder moved on and 1 only when the app's
  copy was touched; new tests hold the names, words and orb sizes the app
  types again from his side (local build, #1895).
