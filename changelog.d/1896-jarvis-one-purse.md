- One purse per key for Jarvis: `createJarvisService` takes a `countsDir`
  (default: the cache folder, so no file moves) for the voice and listening
  ledgers and a `serverName` (default `app`) for this server's part, so the
  owner's JARVIS server can count in the app's ledgers. Each server process
  keeps its own part file of the day under `parts/` and every server adds
  them up before each count; an unreadable file closes the day, and
  `/api/jarvis/status` says who spent what (`budget.by`). While Jarvis is on,
  calls to the model have a ceiling a day, `JARVIS_CHAT_DAILY_REQUESTS`
  (default 500, 0 for none), shared by the OpenAI and Gemini routes and his
  page in `chat/parts/` and refused as his page refuses (429
  `RATE_LIMITED`); a question that uses tools is several calls, and a call
  the vendor refused, or one whose page left before it was sent, is given
  back. While Jarvis is on, one log line after each answer gives the
  provider, the model, the input, cached and output tokens, the tool rounds
  and the milliseconds, never a word of the conversation; with Jarvis off
  nothing is counted or logged (local build, #1896).
