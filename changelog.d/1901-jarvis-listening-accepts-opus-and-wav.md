- Jarvis's listening takes only Opus in WebM or Ogg and PCM WAV, the audio
  whose length it measures from the take itself. A take sent as `audio/mp4`,
  `audio/m4a` or `audio/x-m4a` is answered `415` "not audio" before anything
  is measured, counted or sent, and a take whose length cannot be measured
  is refused (`400`, "audio cannot be measured") instead of being counted at
  a worst case. A day's listening count that cannot be read or saved for a
  moment answers `BUSY` (`503`, `Retry-After: 1`); `LIMIT` is only for a day
  used up. The app now hands its server name to the listening count, so its
  part files in `.gev-cache/jarvis/listen/parts/` carry "app" and
  `/api/jarvis/status` gives the listening day as `listen.budget` with each
  server's seconds in `by`. A browser that records only MP4 is no longer
  offered a hold while the OpenAI key is missing (local build, #1901).
