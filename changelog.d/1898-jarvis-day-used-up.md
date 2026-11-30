- Jarvis says when the day's questions are used up. While Jarvis is on, the
  OpenAI and Gemini chat routes refuse a call over the day's ceiling
  (`JARVIS_CHAT_DAILY_REQUESTS`) as his own server does: `429` with
  `{ "error", "code": "RATE_LIMITED", "limit": "day" }` and the `Retry-After`
  as before; the per-minute guard and a provider's own `429` carry no
  `limit`. The app's brain then answers his conversation with his code
  `DAILY_LIMIT`, so it says "Today's questions are used up. Ask me again tomorrow."
  and offers no "Try again", and the History panel's status line says the
  same sentence instead of a wait in seconds. The sentence is in all 13
  catalogs (zh-Hant generated from zh-CN). With Jarvis off there is no
  ceiling and nothing changes (local build, #1898).
