- Jarvis lives in the app. At every start, three seconds after the app
  appears, the music sinks to a quiet bed, the owner's orb plays its entrance
  in front of the dimmed app and says "Hi, I'm Jarvis, your personal
  assistant. You can ask me anything." with the words under it, then shrinks
  into the place of the bottom command bar; a press on the orb, ⌘K or "/"
  opens his conversation (#1893). Typed questions are answered by the same
  chat and map tools and spoken in his voice, made on the local server:
  ElevenLabs (`ELEVENLABS_API_KEY`), else OpenAI speech, else his words only.
  Every clip is saved in `.gev-cache/jarvis/voice/`, so the greeting is made
  once; `JARVIS_VOICE_DAILY_CHARS` caps the day's characters. A restricted
  ElevenLabs key is told plainly when it lacks the Text to Speech or the
  Voices right, a key pasted with a line end or in quotes works, and an
  account without the default voices gets a voice from its own list (British
  and male first). While Jarvis is on, the History panel and the ask buttons
  name him. `JARVIS_ENABLED` in `src/jarvis/enabled.js` (page) and
  `JARVIS_ENABLED=0` (server) turn him off; JARVIS VOICE in the sound button
  keeps his words and drops the voice. From a check of the same day: the old
  command bar is never seen before the orb has taken its place (not in the
  three seconds before the entrance, not under its veil), and a search field
  already in use when the entrance is due gets no show; Jarvis falls silent
  when his voice is switched off, during the greeting too, and when the
  microphone's live conversation starts; a clip that cannot be played no
  longer counts as spoken, a web address is spoken as its host name, and the
  page gives a clip 45 seconds; a late word from the server still dims the
  music; the sound button's fourth switch is no longer covered by the left
  panel; and the orb lands in one movement: it is never gone for a frame on
  the way to its place, and its disc and ring fade in as it arrives (local
  build, #1888).
