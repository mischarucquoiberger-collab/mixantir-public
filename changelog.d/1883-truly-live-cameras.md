- Cameras say how live they are, and more of them move. A still is labelled
  `SNAPSHOT` with the picture's own age as the operator dates it, never
  `LIVE`, and with no age when the operator gives none: the age used to count
  from the app's own request, so a Caltrans picture five minutes old read
  "4 s ago". Once the app has seen two dated pictures of a camera it adds
  "NEW PICTURE EVERY n", asks the operator only when a new picture is due
  (with conditional requests) and never shows a picture later than before; a
  rhythm it has not seen itself is not stated. Playing video is labelled
  `LIVE VIDEO` with "shown n s behind", a lower bound; the player keeps
  closer to the live edge (about 20 to 27 s behind on the agencies'
  ten-second segments, measured 2026-11-29). The relay dates every segment,
  serves four sessions at once (two per operator, `CCTV_HLS_SESSIONS`), and
  marks a stream that is off the air (90 s, growing to 30 min while it stays
  off) so the page shows the camera's still at once instead of an empty
  panel. Caltrans cameras whose catalog entry lists a stream play live video
  with the still shown first (`CCTV_CALTRANS_VIDEO=0` brings the stills
  back), and Taiwan Highway Bureau cameras play their MJPEG stream in the
  big viewer (two relays at once, closed with the viewer). That host ends
  every stream after about half a minute, so the page opens the next stream
  20 s into each one and swaps to it at its first picture. Camera wall tiles
  say `SNAPSHOT` with the age (local build, #1883).
