- Jarvis no longer says the day is used up when its count could not be read
  or saved for a moment. `reserve()` in `server/providers/jarvis/budget.js`
  now answers the day when it counted, `false` when the day is closed or the
  ceiling would be passed, and `null` when a part file or `budget.json` could
  not be read just now or this server's own part could not be saved just now
  (a full disk, `EMFILE`, `EACCES`; nothing is counted and nothing is closed).
  Both refusals stay falsy, so the listening keeps working as it is. On `null`
  the chat's daily keeper answers `503` with
  `{ "error": { "code": "count_busy" } }` and `Retry-After: 1`, which the chat
  routes pass on as any provider's `503`: his conversation says "I couldn't
  answer that just now." and offers "Try again", and the next question goes
  through. The voice answers code `BUSY` (`503`, `Retry-After: 1`, note
  "voice count not readable just now"), gives the minute's slot back, and the
  page sets no "voice ceiling reached today" note. The day's own refusal
  (`429`, `limit: "day"`) now sends the keeper's seconds to local midnight
  as its `Retry-After`, no longer capped at an hour; a provider's own delay
  stays capped (local build, #1900).
