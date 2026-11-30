- Cameras show only what is live. With the new `LIVE ONLY` switch on (the
  default) the camera list holds only cameras whose real video is on air
  now, and nothing in that mode shows a still: the viewer says `CONNECTING`,
  plays, or says `LIVE VIDEO UNAVAILABLE`, and the map shows no snapshot
  cards. Switched off, every camera is back as before, stills included. A
  listed stream is not enough to count: the server keeps an on-air census
  (`/api/cctv/onair`, and `/api/cctv/sources?live=1` for the list). It
  checks Caltrans's listed streams, about a third of which answer "not
  found" at any moment, with one small playlist request per camera about
  once an hour while the app shows cameras, serves a verdict only while it
  is fresh, and takes what the relay learns from real sessions for every
  operator (`CCTV_ONAIR_CENSUS=0` switches it off). The page asks for the
  list again every four minutes and loads a changed one when that disturbs
  nobody. The camera wall plays real video in that mode, at most two
  cameras per operator and eight in all, replaces a tile whose stream fails
  by another camera of the same operator, and releases every stream when it
  closes or the window is hidden; with the switch off it is the still wall,
  now titled `WORLD CAMERAS`. The relay serves six sessions by default
  (`CCTV_HLS_SESSIONS`, still two per operator) and tells a full relay
  (`X-CCTV-Video: busy`) from a stream that is off the air (local build,
  #1884).
