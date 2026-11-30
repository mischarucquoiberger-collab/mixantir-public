- The listening day in `/api/jarvis/status` (`listen.budget`) now says when
  its numbers are not fresh: `stale` while a ledger file cannot be read for a
  moment (the last numbers are shown) and `closed` when an unreadable ledger
  has closed the day; each field is present only then. The listening module's
  own notes describe how the app mounts it, and its tests use neutral dates
  and no key-shaped literal (local build, #1903).
