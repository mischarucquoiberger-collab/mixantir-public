- Jarvis's day counts stay open through a passing read error. A part file or
  `budget.json` that cannot be read (EMFILE, EBUSY, EIO, EAGAIN, EACCES) is
  read three times, about 5 ms and then 25 ms apart; if it still fails, that
  one request is refused and nothing is written, so one blip no longer closes
  the voice, the listening or the chat for both servers until midnight. Only
  wrong content read three times in a row, or more than 1024 parts for one
  day, closes the day; `status()` answers with its last numbers and `stale`
  while a file cannot be read. A unit is given back only for a 4xx, 500 or
  503: a 502, 504 or 52x (a gateway may answer so after the vendor billed)
  stays counted, for the voice, the listening and the chat alike. Each server
  removes only its own part files, seven days after their day, and never the
  other server's (local build, #1899).
