- The app has music of its own and a click sound. After the splash song the
  app's page plays `public/intro/media/ambient.m4a` (not in git) for ever:
  it comes in with an equal-power crossfade, loops by fading its last 6 s
  into its start, keeps its place across page loads, gives way with a fade
  to the radio, a voice session or any sounding video and comes back, and
  pauses while the page cannot be seen. On the web it takes over across the
  splash song's own last 4 s, which now fade out; in the Mac app, where the
  shell owns the splash song, it takes over 2.5 s after the app appears or
  at the app's first own sound. Every click that is not a drag or a long
  press plays a short click made in code with Web Audio (about 50 ms, no
  file). A round sound button beside the title switches music and click
  sounds, both remembered (local build, #1885).
