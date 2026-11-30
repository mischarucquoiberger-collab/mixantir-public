- Motion sounds, a camera list that appears at once, and an on-air census
  that behaves as a guest. Moving the globe makes a quiet layered sound made
  in code (`src/audio/motionSound.js`): a zoom lens whose pitch glides with
  the height without end, a click-stop at every power of ten in height, a
  low wind while the view turns or tilts, and a soft arrival after a
  flight; `MOTION SOUNDS` is its own switch beside music and click sounds.
  The live camera list no longer waits for the census: it answers within
  2 s (`CCTV_ONAIR_WAIT_MS`) with what is known and says `live.ready`, the
  page asks again after 4, 10 and 25 s, and it asks once in the background
  2.5 s after the app is shown so the list is there before Cameras are
  switched on. The census asks an operator at most two cameras at a time,
  1.5 s apart, with one request per camera and at most 300 requests an
  hour, and stops asking an operator whose host does not answer (20
  minutes, doubling to 6 hours; `/api/cctv/status` says so); while an
  operator is paused its cameras are not in the live list. After a restart
  the census asks the cameras that were live at the last check before those
  never judged, so an operator's live cameras come back first. Fixed from a
  review pass: the CCTV panel no longer folds shut when the live list comes
  back empty, a failed list request is asked again within seconds, no
  snapshot word shows under a video camera after `LIVE ONLY` is switched
  off and on, the music comes in calmly when the first click comes late,
  and `open_stories` is no longer offered while Stories is off (local
  build, #1887).
