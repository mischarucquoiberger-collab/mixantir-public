- The app always opens the same way, and Stories is switched off. Every
  start of the page (a first start, a later one, a reload) opens on the
  whole planet centred on 19.85°N 30.48°E from 22,995 km in the CRT style,
  with the Utilities panel open on the left and the CCTV panel open on the
  right (Cameras off), whatever the last session left; a share link that
  carries a view still opens that view. The start is one module,
  `src/startState.js`, and `OWNER_START_ON = false` there brings the old
  start back. Stories is off behind `STORIES_ENABLED` in
  `src/stories/enabled.js`: no Stories button, card, scene controls or
  story address, and nothing of Stories is loaded; `true` brings it all
  back (local build, #1886).
