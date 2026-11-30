- Jarvis's orb comes back after its picture is lost. His core cannot restore
  a lost WebGL context, so an orb that was ready and is lost while he is
  docked is now made anew: 1.5 s later a fresh frame stands in the dock, or at
  the talk's place when the talk is open, with no second entrance and no
  second greeting, and his moods and level reach it. A frame that is not
  ready or is lost again within a minute is tried after 5 s and then 15 s;
  after three failures in a row he stays lost as before. An orb that was
  never ready (no WebGL2, missing files), the phone layout and the entrance
  get no remake; `__mixantirJarvis.state()` adds `orbRemakes` and `orbLost`.
  When his conversation cannot be mounted (it throws, or its place is not on
  the page) the old bar comes back whole with nothing of Jarvis over it, as
  in the phone layout: no dock button, the orb hidden and not driven and
  never made anew, his voice still answering. The page says so once, when
  the old bar can be seen (docked on the desktop layout, not during the
  entrance, never in the phone layout): "Jarvis could not start his
  conversation. The old bar is here instead." The History panel's status
  line says "Jarvis speaks his answers · hold the orb to talk" while his talk
  has the bar's place instead of "Silent chat · microphone off". The talk's
  orb takes his smaller sizes at exactly 480 and 300 px of height too, as his
  max-height queries do (local build, #1897).
