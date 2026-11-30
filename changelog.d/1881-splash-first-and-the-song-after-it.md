- The opening starts with the splash instead of the film: the name on black
  with the song, red light at the window's left and right edges that grows
  stronger as the app loads behind it (the fire round the name is calmer),
  and then the app. The film plays first only when asked for: the
  Mac app's Opening Video (now off by default) or `?intro=film` on the web,
  which is the only address that asks for anything of the film
  (`?intro=full` is the splash, always). The lettering MIXANTIR in the
  header is the "Back to live at the starting view" button; the drawn mark
  has left the header (#1881).
- The song plays on after the app appears, to its own end, and comes back
  whenever the app's page loads again (a reload, Restart Server, the app
  coming back after an error), from where the last one left it, unless a
  song is still playing: then it simply goes on. It fades out when the
  app's own page plays a sound, pauses while no window can be seen, ends
  with the window or the quit, and the Mac app's new Mixantir → Stop Music
  ends it until the next load. On the web the short loading page starts the
  song when the browser lets it sound. The Mac app's opening now ends with
  its picture (`intro end reason=ready`), and its log says
  `song start way=opening|load at=…` and `song end reason=… ms=…`; it also
  says when the app's windows stop being seen and are seen again
  (`song seen=off|on`; Restart Server's new window does not count before it
  is shown, so the song plays through the restart without a dip), when the
  server's process ran (`server boot ms=…`), and names a port
  whose question took long at the start (`start probe-slow port=…`). The
  song is loaded and placed at its entry before it is due, and the song's
  light is made after the song has begun to sound, so the song starts
  sooner. On the web page a muted video no longer ends the song, the radio
  and a voice session now do, and a reload keeps the song's place; in the
  Mac app a reload during Stop Music's fade brings the song back, and a
  song-only page that never began its song logs `song not-started` (local
  build, #1881).
