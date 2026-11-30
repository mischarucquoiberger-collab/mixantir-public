- Jarvis's server takes the owner's listening route from his JARVIS
  project as it is: `POST /api/jarvis/listen` turns one held take (raw
  audio, at most 2 MB and 30 s) into words through OpenAI's transcription
  (`OPENAI_TRANSCRIBE_MODEL`, default gpt-4o-mini-transcribe, then
  whisper-1), behind the same doors as the voice (the same-site gate, POST
  only), and `/api/jarvis/status` says whether a take would be heard. The
  audio is never saved; `JARVIS_LISTEN_DAILY_SECONDS` (default 1200) caps the
  day's seconds and twelve takes a minute pass. From the JARVIS session's
  review of the voice's server files: the day's count is written whole or
  not at all, and a count file that cannot be read closes the day (the file
  is kept beside it) instead of opening it at zero; no request that carries
  a key follows a redirect; a request that never left this Mac (no
  connection) is given back to the day, one that may have reached the vendor
  is not; a request refused by the day's ceiling does not use one of the
  minute's twenty. While Jarvis is on, the live voice conversation speaks as
  Jarvis, in his manner and briefly, and no longer introduces itself as
  Mixantir; its voice and model are unchanged (local build, #1891).
