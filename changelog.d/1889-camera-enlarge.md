- The camera theater: the CCTV panel's picture can be seen large. A button
  at the top corner of the picture, a double click on it, or the same button
  on any tile of the camera wall opens a modal view in the wall's look with
  the camera as large as the window allows, in its own proportions. It shows
  the panel's own picture, moved, never a second stream: no operator is asked
  for more, live video does not restart, the canvas is drawn at the size it
  is shown (up to the source's own width), and the badge and note are the
  panel's words (`LIVE VIDEO` and "shown n s behind", or `SNAPSHOT` with its
  age). `PREV`, `NEXT`, a digital zoom up to 5x (the wheel or a pinch at the
  pointer, a drag to pan, a double click for 1x or 2.5x, `+` `-` `0`), the
  browser's full screen (`F`) and `CLOSE` (`Esc`, the backdrop); keys and
  the wheel stay in it, the motion sounds are quiet while it is open, and a
  new camera puts the zoom back to 1x. It replaces the still-only bigger
  view; `CCTV_THEATER_ENABLED` in `src/ui/cctvTheater.js` switches it off
  (local build, #1889).
