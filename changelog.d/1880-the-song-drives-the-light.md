- The name plays the song on the loading page: each letter has a fire-coloured
  light of its own behind it that follows one band of the song (M the deepest
  bass, R the highest sounds), the light swells a little on every kick and
  sparks run out along the streak on the high attacks, all coming in with the
  loading and only while the song can be heard; the finale ignites the
  letters from M to R and arrives at full white on the nearest beat without
  waiting for it: its first part is played a little faster or slower (by at
  most a quarter of a second). The light follows the song as it is heard,
  behind the song's own clock by the audio output's latency. The song's data
  is made by `scripts/make-intro-song-data.mjs` (#1880).
- The sound opens with the light: the loading page's song begins as if behind
  a wall (a low-pass filter at about 420 Hz) and clears at the light's own
  pace as the app loads, fully open from 90 % and in the finale and under the
  app. The song is entered only where it has a beat: `song.json` marks the
  entry points where most beats carry a kick, the very first start enters at
  the first of them (32.05 s for this song, where the kick comes in, instead
  of its beatless top), and each opening after it enters at the strong bar
  start just before the place where the last one left the song (32, 40, 48,
  56, 64 s, then 32 s again). With storage refused it always enters at that
  first strong point. `?song=plain` (and `songContinues: false` in the Mac
  app) plays the song from its top for one load (no filter, no light of the
  song, the finale's own length). See `docs/INTRO.md` (#1880).
- The song's pulse is plainly seen: the letters' lights are stronger and come
  in earlier (full from 25 % of the loading), the red glow flares on every
  kick and falls back within about 0.3 s, the bloom that hugs the letters no
  longer slides with the swell, sparks are rarer (the strongest third of the
  high attacks, never two in one beat), and a held low note no longer makes
  two letters tremble. One number, `song.strength` in `look.json`, turns the
  song's own lights up (to 1.5) or off (0); the glow's breathing with the
  song stays. The song's light is made and drawn once before it is needed,
  so its first appearance no longer stalls the picture, and at its start and
  after a pause it runs in step with what is heard from its first frame
  (#1880).
- The Mac app's opening plays its song through Web Audio too, so the filter
  opens with the light there and the fades run on the audio clock; if it ever
  hears nothing of its own playing song for half a second, a plain audio
  element takes the song on at the same place, so the song is never lost.
  `desktop.log` says which way was taken (`intro song audio=webaudio`, with
  the output latency the light goes by, or `audio=element`). `intro-settings.json` has two more switches without menu
  items, `songEffects` and `songContinues`, both on (local build, #1880).
