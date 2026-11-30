# The opening

Mixantir opens with a splash: the name on black with your song, red light
growing at the window's edges and round the name while the app really loads
behind it, then into the app: in the Mac app the light draws back and the
name glides to the app's title, on the web page a flash of white. Your film
can still play first: Opening Video in the Mac app, `?intro=film` on the web. This page says
what happens, where the files are, how to change them and how to check it
all.

## The splash and the song (since 29 November 2026)

- **No film by default, everywhere.** The opening starts at the name, as it
  does after a skip: at least 2.5 s of light, the song, the finale.
  The app's start is not held back (there is no film to protect), so it
  loads from the first moment. The film plays first only when asked for:
  the Mac app's **Opening Video** (off by default; the settings file a first
  start writes says `"openingVideo": false`) or `?intro=film` on the web.
  Without it nothing of the film is asked for: no video element, no still
  of its first frame.
- **The song plays on.** When the app appears the song is not faded out: it
  plays on to its own end (no loop then), from where it was. The opening
  itself ends with its picture (in the Mac app `intro end reason=ready` comes
  at once, as before the song played on); the song is a thing of its own.
- **The music comes back when the app loads again.** A reload, Restart
  Server's new window, the app coming back from an error page: if a song is
  playing it simply goes on; if none is, it starts again (from the kept
  place, as below, without the filter, fading in over 0.6 s) and plays to its
  end. Never two songs at once. On the web the short loading page starts the
  song itself when the browser lets it sound (a key press or a click on the
  short page lets it); it does not wait for it, and the song plays on after
  the page has gone.
- **It gives way.** When the app's own page plays a sound (the radio, a
  voice session, a video with sound) the song fades out over 1 s and is over
  (on the web: when another audio or video element of the page starts to
  play with its sound on, or a playing one is unmuted; a camera or news
  video that plays muted does not count; the radio and a voice session,
  whose sound does not come from an element in the page, say so with the
  window event `gev:app-sound`). While the window cannot be seen (hidden, minimised; on the web a
  hidden tab) the song pauses with a 0.3 s fade and goes on when it is seen
  again. Closing the window or quitting the app ends it at once.
- **Stop Music** in the Mac app's menu (below Skip Opening, enabled while a
  song sounds, no key) fades it out in 0.25 s; it is over until the next
  load (also a reload while it still fades), and its place is kept. On the
  web a reload or a closed tab keeps the place of a song that still plays,
  so the next load goes on from there, as the Mac app does at a quit. Escape (on the web), a media key and Opening
  Sound switched off end it as before.
- **The ending: the name goes home** (the Mac app's default since 29
  November 2026). There is no white flash. When the app is ready (the same
  moment as before, the letters' ignition on the beat included), the red
  light draws back over 0.5 s: the side lights shrink to the window's edges
  and go out, the glow round the name goes out, and the name stays exactly
  as it is, white on black; its breathing and the drift of the fire stop
  for good (the overlay draws nothing more while the song plays on). The
  app's page then shows the same name at the
  same place and size on its own black cover, so the change from the
  opening to the page cannot be seen. At "go" the black dissolves into the
  app over 0.6 s while the name glides and shrinks (0.8 s, easing in and
  out) to the title MIXANTIR at the top left of the app's header; for its
  last 0.2 s it fades as the header's own title fades in, with a soft glow
  that dies away within 0.4 s. The header's title is hidden only while the
  name is on its way, and always shown again, at the latest after 1.5 s.
  When the glide cannot be done (no title in the header, Reduce motion, the
  page's part for it late) the name fades with the black where it is, in
  0.7 s. The numbers are in `src/intro/data/look.json` under
  `finale.home`. The white ending comes back with `"finaleLight": true` in
  the settings file (see "In the Mac app"). **On the web page the ending
  is as it was:** the white flash into the app after the splash, a plain
  0.5 s fade after the short loading page.
- **The welcome card** (the first-run card) no longer opens by itself, in
  either host: only `?welcome=1` in the address opens it.
- In the Mac app's log: `song start way=opening at=<s>` (or `way=load`; `at`
  is where in the song it starts, in seconds) and
  `song end reason=<why> ms=<how long it played>`, the reason being `ended`,
  `stopped`, `own-sound`, `closed`, `quit`, `limit` or `failed`. A song that
  never says it is over is let go after its length plus 10 s of playing
  time. A song-only page that goes before its song began (it failed, or was
  stopped while it loaded) logs `song not-started reason=<why>` instead, so
  every `song end` has its `song start`.

## What you see and hear

Times are from the first frame of the video.

1. **0 s: the video.** The window shows the video's first frame at once (a
   still of frame 0 is in place before the video can play, so there is never
   an empty window; if that still is slow to arrive, the window starts black
   and frame 0 fades up in 0.2 s, never pops) and the video plays with its
   own sound. It starts only once its download keeps ahead of it, so it
   never stutters; on a line too slow for that (below about 6 Mbit/s) it
   does not start at all and the logo comes after 2.5 s instead. It fills
   the window like a cinema screen: centred, cropped a little at the sides or
   at the top when the window has another shape. In a tall, narrow window at
   least the middle half of the picture stays in view, with black above and
   below, so the name is never cut off. The app's heavy start (the 3D engine
   and its views) is held back meanwhile, so it cannot make the video
   stutter.
2. **23.55 to 23.95 s: the takeover.** While the title MIXANTIR stands still,
   a still of that exact picture (the "plate") fades in over the video in
   0.4 s. You cannot see it happen. The fade is set up when the video starts
   and runs on its own, so a page that is busy at that moment cannot make it
   late. Then the sharp vector lettering fades in
   on top of it (0.7 s). The video plays on unseen until its sound has ended
   (24.87 s). Its own fade to black (from 24.17 s) is never shown.
3. **The loading page.** From the takeover on, the app loads (its heavy 3D
   start was held back until now). Only the name is on the page. Your song
   fades in over 1.4 s, under the video's last sound. **The sound opens with
   the light:** the song begins as if behind a wall (a low-pass filter at
   about 420 Hz) and clears as the loading goes on, at the light's own
   pace, until it is fully open at 90 % (it rises by the same ratio for the
   same step of progress, with a gentle peak at its edge). It stays fully
   open in the finale and under the app. **The song is entered only where it
   has a beat, and goes on from start to start:** your song's first 32
   seconds are held chords without a beat (with a second of silence at about
   4 s), and a fast start hears only about ten seconds, so a start there
   would give the name nothing to play. `song.json` marks the entry points
   (a bar start every four bars) where at least 60 % of the beats in the
   next 8 s carry a clear kick, and the very first start enters at the first
   of them (32.05 s for this song, where the kick comes in). When the song
   fades out, the place it will have reached at the end of that fade is
   kept, and the next opening enters at the strong bar start just before it,
   with the usual fade-in; so each start goes on with a later phrase (32,
   40, 48, 56, 64 s, then 32 s again). The beatless opening of the song is
   therefore not heard in the opening any more: that was chosen for you, and
   `songContinues: false` in the Mac app (or `?song=plain` on the web)
   plays the song from its top again. A song with no strong entry point at
   all is entered at every entry point and begins at the top. While the lettering
   still fades in (0.3 s after the takeover), light and red glow begin to
   grow around the name: an ember haze, two
   drifting clouds of red gas and their hot core, the streak wings that grow
   out of the name, a bloom, a fine grain. The light follows the app's real
   loading stages and rises evenly; it breathes with the song while the song
   can be heard. When a stage arrives, a short glint runs along the streak.
   If the app's start hangs, the light still builds slowly (to about three
   quarters of the way) and never stands still. If the page is too busy to
   draw the light's first moment (a cold start, the app's own start taking
   the page), the light starts from nothing and catches up over 0.6 s; it
   never jumps to where it should be.
   **The name plays the song.** While the song can be heard, each letter
   has a light of its own behind it, its own shape blurred into fire (gold
   and white-hot close to the letter, red further out) that follows one
   band of the song: M the deepest bass, then I, X, A, N, T, I, and R the
   highest sounds. A letter heats up white when its band peaks and cools to
   a dim red when it rests; it also stretches a little up and down with it.
   The sharp white letters themselves never change. These lights come in
   with the loading (none at the start, full from 25 %), so the page
   begins as a calm title card and the music takes hold of the name early in
   the light's rise. On every kick drum the red glow around the name flares
   up and falls back within about 0.3 s (the light around the name brightens
   by about a fifth), and the light swells by about one percent and settles,
   on top of the breathing; the bloom that hugs the letters does not swell,
   so no glow slides against them. The sparks that ran out along the
   streak on the clearest attacks of the highest sounds are off since 29
   November 2026 (`song.sparks.peak` is 0 in `look.json`; a value above 0
   brings them back). These lights of the
   song (the letters, the kick light, the swell, the sparks) are one number
   in `look.json`, `song.strength`: 1 as it is, 0 switches them off (the
   song, its filter and the white on the beat stay), up to 1.5 for more. It
   does not touch the glow's own breathing with the song, which stays at any
   strength and alone makes the light around the name 11 to 22 % brighter
   on a kick; each layer's `pulse` in `look.json` is the knob for that. On
   the strongest beats the glow rises by about 29 % at strength 1, and 0.85
   brings that only to about 27 %: a calmer pulse needs smaller `pulse`
   values too. The song's light is made, and drawn once where nobody can
   see it (the video's black cut at 20.4 s, or the start of the loading
   page), before it is needed, so its first appearance does not stall the
   picture; after a pause it comes back only once the song's clock moves
   again. At its start and after a pause its animations are started from
   the song's time on the page's own clock, so they are in step from their
   first frame (no frames held while the browser takes them).
4. **The peak.** The brightest light comes at the very end (progress 0.9 to
   1), only once the app has really finished (drawn and settled: the page
   waits at most 2.5 s after the app's own loading screen went for its
   globe to stop drawing). While it waits in the last tenth the light
   creeps on, from 0.9 towards 0.97, and never stands still. The page
   lasts at least 4 s after the takeover (2.5 s after Escape), so the light
   always has time to build, and at most 45 s. Once the app has settled the
   page never waits longer than that minimum or a short ramp: how long the
   last start took only shapes how fast the light rises before.
5. **The finale.** It starts at the peak and never waits for the song. While
   the song is heard, its first part (from its start to full white, about
   1.1 s) is played a little faster or slower as a whole, so that the moment
   of full white falls on the nearest beat: at most a quarter of a second
   either way (the times multiplied by 0.75 to 1.3), so on average it costs
   nothing. The hold and the opening onto the app keep their own times. The
   beat is counted from what is heard: through Web Audio the song's clock
   less the audio output's latency (a few tens of milliseconds on the Mac's
   own speakers, more on wireless headphones), which the page reads when the
   song starts and after every resume; the letters' lights, the swell and
   the sparks follow that same clock. Whether the white lands on the beat
   the listener hears has been measured against the song's clock, not heard.
   The letters stop following the song and ignite one after the other from
   M to R, a last chord running up the name; the light swells, the name
   flares, white light opens from
   the whole name (wide first, then tall, added to the light so it only ever
   brightens) until the whole window is white, then the white opens from the
   centre onto the running app and fades (about 2.3 s in all). This is the
   web page's ending and the Mac app's with `"finaleLight": true`; the Mac
   app's own default ends with the name going home (see "The ending"
   above). The song is not faded: it plays on under the app to its own end
   (see "The song plays on" above). A song that was never heard (the browser
   refused it and no key was pressed, or the file is missing) has nothing to
   fade: the opening then ends with its picture. The keyboard and the mouse
   then belong to the app. The first-run card no longer opens by itself;
   when the address asks for it with `?welcome=1` it waits until the
   opening is gone and then fades in, with the keyboard on its main button (Enter moves it
   on), as it has without the opening; a part of the app that holds the
   keyboard keeps it.

The full opening plays **once per browser tab** (once per launch in the Mac
app). A reload, a new window or Restart Server shows the **short loading
page**: the lettering and the light following the real progress, no video,
and a plain 0.5 s fade instead of the white; the song comes back with it (see
"The splash and the song" above). A link that carries a view
(a shared view with `#…`, a share link `/share/<code>`, or `?story=`,
`?stories` (the Stories landing), `?q=`, `?v=`, `?l=`, `?lo=`, `?sl=`) and a
browser set to save data get the short loading page too. A story link's short
page fades out the moment the app starts the story (it does not wait for the
globe to settle under it). The
app's own start notices (a share link that cannot be opened, say) wait for
the start to be uncovered as they do without the opening, up to the app's
own limit of a second.

### Keys

- **Escape** during the video skips it (the video and its sound fade out in
  0.25 s); holding it down counts once, and a press while the name fades in
  right after the video does nothing. Escape on the loading page turns the
  song off for good, from a second after the name stood (a second press
  right after a skip is part of the same gesture). No other key, click or
  scroll does anything while the opening is shown: the app beneath is
  inert (Tab, Enter and Space cannot reach its buttons), and the app's own
  shortcuts wait until it is gone. Escape is also
  caught right after the page starts, so it never stops the page from
  loading.
- **Media keys** (and the Now Playing panel) belong to the opening while it
  runs and has a song (not on the short loading page): pause or stop
  silences it (the picture goes on); the others do nothing.
- **Sound in a browser.** Browsers usually refuse sound until you press a key
  or click. Then the video plays muted and the song waits; your first key
  press (not Escape) or click turns the sound on over 0.3 s. The Mac app may
  play sound at once.

### Addresses (web)

| Address           | What happens                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------- |
| `/`               | the splash (the full opening without the film) on the first load of a tab, the short loading page afterwards        |
| `/?intro=full`    | the splash, always (to watch it again)                                                                              |
| `/?intro=film`    | the film first, then the splash, always: the only address that asks for anything of the film                        |
| `/?intro=loading` | the short loading page, always                                                                                      |
| `/?intro=0`       | no opening at all: the app starts exactly as before, with its old loading screen                                    |
| `/?intro=1`       | the opening under automation too (see below)                                                                        |
| `/?song=plain`    | the plain song for this load: from the top, no filter, no light of the song, no stretch for the beat, no place kept |

Automated browsers (the check scripts, anything with `navigator.webdriver`)
and `?welcome=0` get no opening unless `?intro=1`, `?intro=full` or
`?intro=film` asks for it. Embedded views (`?embed=1`, the MCP panel) and an Electron page that the
Mac app did not mark never get one. Without the opening the page is exactly
what it was before the opening existed: no extra element, no media request.

### Accessibility

With "Reduce motion" switched on in the system, nothing drifts or breathes and
there is no white flash: the light still follows the progress, and the end is
a plain cross-fade (in the Mac app it goes through black). The letters' own
lights, the swell on the kick and the sparks are left out, and the finale
keeps its own length (no stretch for the beat). The filter that opens with the light and the
song going on from start to start stay: they are sound, not motion.

## Where things live

| What                       | Where                                                                                         | In git? |
| -------------------------- | --------------------------------------------------------------------------------------------- | ------- |
| the video                  | `public/intro/media/intro.mp4` (a byte copy of `VIDS/Mixantir splash.mp4`)                    | **no**  |
| the song                   | `public/intro/media/loading.mp3` (a byte copy of `VIDS/Aloboi - Want To Love (Just Raw).mp3`) | **no**  |
| the artwork's generator    | `scripts/intro-artwork/` (its `README.md`; `preview.html` draws the look table)               | yes     |
| frame 0, the plate         | `public/intro/poster.webp`, `public/intro/plate.png`                                          | yes     |
| the light's pictures       | `public/intro/*.webp`, `public/intro/grain.png`                                               | yes     |
| the lettering, the mark    | `public/brand/wordmark.svg`, `public/brand/mark.svg`                                          | yes     |
| the look table             | `src/intro/data/look.json`                                                                    | yes     |
| the song's loudness curve  | `src/intro/data/envelope.json`                                                                | yes     |
| the song's data            | `src/intro/data/song.json` (made by `scripts/make-intro-song-data.mjs` from the song)         | yes     |
| the code                   | `src/intro/` (see its file comments), `public/intro/flags.js`                                 | yes     |
| the Mac app's overlay page | `desktop/src/ui/intro.html`, which loads a bundle of `src/intro/hosts/shell.js`               | yes     |

The two media files are not in git on purpose (the song is a commercial
recording; the video is large). After a fresh clone, copy them by hand to the
names above: the app expects exactly those two names (the look table and
`public/intro/flags.js` name them). The originals stay outside git in the
project's `VIDS/` folder. The opening works without them: with no video it
goes straight to the logo, with no song the loading page is silent. The
Docker image leaves them out too, wherever a copy lies (`.dockerignore`: the
Mac app's build keeps its own copies under `desktop/generated` and in the
built app under `desktop/release`, which stay out as well). The folder
`public/intro/media/` is served to every visitor, so its `README.md` there
says only what the folder is for. A production build copies the two files
into `dist/intro/media/`: a web server that serves `dist` gives the song to
anyone who can reach it.

The **look table** (`look.json`) is the whole picture as numbers: where each
layer sits (boxes in pixels of the 1276 x 720 video frame), how bright and how
large it is at each progress value, its blend, mask and drift, the finale's
timing and shapes, the song's level (`audio.gain`, 0.6, because the song is
louder than the video) and the moment of the takeover (`takeoverAt`). Its
`notes` explain every field. The code takes the file as it is: a key it does
not find gets a sensible default.

In a production build (`npm run build`) the 3D engine's script
(`/cesium/Cesium.js`, 5.7 MB) is loaded with `defer` right after `flags.js`
(`deferCesiumPlugin` in `build/vite.js`): the first picture no longer waits
for it (at 10 Mbit/s: frame 0 after 1.5 s instead of 4 s). It still runs
before the app's module. On such a slow line the film then shares the line
with the app's scripts and is not started (the logo comes instead, as the
rule above says); from about 20 Mbit/s it plays at once.

The page remembers three things in the browser: that the opening was played
in this tab (`gev:intro-played:v1`, session storage), how long each loading
stage took last time (`gev:intro-timings:v1`, local storage), so the next
start spreads the light evenly over the expected time, and where the song
got to (`gev:intro-song-at:v1`, local storage: the place and the length of
its song), so the next opening goes on from there. With storage refused the
song simply enters at its first strong entry point every time.

## Putting in another video or song

**Another song**: copy it to `public/intro/media/loading.mp3`. A new song
means running

```
node scripts/make-intro-song-data.mjs
```

It needs `ffmpeg` (looked for on the PATH and in the Homebrew folders, or
set `FFMPEG`) and writes `src/intro/data/song.json`: 30 values per second
for the kick and for each of the eight bands (30-60, 60-120, 120-250,
250-500, 500-1000, 1000-2500, 2500-6000 and 6000-16000 Hz; the five below
1 kHz measured over 93 ms and steadied over three values, so a held low note
gives a steady light), the tempo and the first beat, the sparks (the
strongest third of the clear attacks of the highest band, never two in one
beat), the bar starts where the song can be entered, and which of them are
strong (`strongStarts`: at least 60 % of the beats in the next 8 s carry a
clear kick) with the first of them (`firstStart`, where the very first start
enters). It prints what it found: the tempo, how much of the time each band
is above half its scale (in the first 20 s and in the whole song; a band
that is almost always on or almost always off gives its letter nothing to
do), how far the kick lies from the beat it found, and for each entry point
how many beats of the next 8 s carry a kick and which it chose. Look at that
before you keep it. Until it has run, a song whose length
differs from the data's by more than a second plays plain (no song light, no
stretch for the beat). Then make the loudness curve again (`envelope.json`, with
`scripts/intro-artwork/09_envelope.py`, see its `README.md`), so the
light breathes with the new song, and check its level: `audio.gain` in
`look.json` (0.6 now) should bring it to about the video's loudness. How the
song is seen is in `look.json` too (`song`, explained in its `notes`): the
letters' lights, the swell, the kick light, the sparks, the strength of the
whole pulse (`song.strength`), how far the finale may be stretched
for the beat (`song.beat`: 0.75 to 1.3), the
filter (`song.opens`: the corner at progress 0, where it is fully open, its
peak, how fast it opens at the end) and the continuing song
(`song.continues`: how near the end a place goes back to the first strong
entry point, or to the top for a song without one). A
kept place of an earlier song (its length differs by more than a second) is
not used: the new song enters at its own first strong entry point (at the
top when it has none).

**Another video**: copy it to `public/intro/media/intro.mp4`. Everything that
was cut to this video must then be made again from it with the generator
scripts in `scripts/intro-artwork/` (`run_all.sh` runs them in order; its
`README.md` says what each step makes, what must be installed and how long
a run takes; `preview.html` there is the reference drawing of the look
table). The look table is where the look's tuned numbers live: by default
the step that writes it refreshes only what is measured from the video and
the artwork and keeps every other number; for a new video it has a switch
that writes the artwork's full defaults (see the README). What it makes:

- `poster.webp`: its first frame, exactly as Chrome draws it;
- `plate.png` and `takeoverAt` (and `video.fadeStartsAt`, `takeoverFrame`):
  a still of a moment where the title stands still, and the time of it; the
  cross-fade runs from 0.25 s before to 0.15 s after `takeoverAt` and must
  end before the video's own fade;
- the lettering: `public/brand/wordmark.svg` traced from that still, its box
  and letter columns in `look.json` (`wordmark`), and its path data
  (`wordmark.viewBox`, `wordmark.paths`), which the page draws;
- the layers' boxes, if the title sits elsewhere in the frame.

Then run the checks below: `takeover`, `crossfade` and `shapes` tell you at
once whether the plate and the lettering still sit on the video.

## In the Mac app

The Mac app plays the opening in its own overlay above the app's window, at
launch only, while its server starts: the video can begin before the app page
exists. That overlay may play sound without a click, and since the shell's
Jarvis change (SPEC 24.3, decision 6) so may the app's own windows; the
launcher, the log window and the sheet still wait for a click. An installed
app built before that change lets only the overlay sound without a click.
The app page
loads when the video is done; under the overlay it waits quietly (the plate
and the name, no light, no sound) while the overlay shows the loading page
and follows the page's real progress. At the end both show the same picture
(by default the name on black, both laid out by the same rules; with
`"finaleLight": true` the same white) and the overlay steps aside, so there
is no frame of anything else. The overlay's page keeps its last picture as
it is until the shell closes the page: it cannot tell when its view is
taken away (it says "visible" to the end, because the shell switches its
background throttling off). Later windows
and reloads get the short loading page. The window is made at opacity 0 and
becomes visible only when the overlay reports that its first picture, the
video's first frame, is really on the screen: its first contentful paint has
been presented (never a timer; the shell's own limit shows the window after
1.2 s without it). A window that macOS does not put on the screen (it opened
on another desktop) gets no frames for about a second, so its first picture
comes only then; in a normal launch such a window counts as hidden and the
video is skipped.

With the white ending the white is held more briefly in the Mac app than on the web page
(about 35 ms against about 170 ms), on purpose: the shorter flash is kinder
and the handoff is tighter. Under the overlay's cover the page's keys and
presses stay held back from the app until the app says go, and when its
cover goes the first-run card, when it was asked for, fades in with the keyboard, as on the web.

The app menu has **Opening Video** (off by default: the splash first) and
**Opening Sound** (on), **Skip Opening** (Escape) while the video plays, and
**Stop Music** while a song sounds. **Help > Open in
Browser** opens the browser on the short loading page (`/?intro=loading`), so
the video never plays a second time there. With Opening Video off (the
default) the app starts at the logo with the loading page and the song; with Opening Sound
off everything is silent. The switches are kept in `intro-settings.json` in
the app's settings folder (`openingVideo`, `openingSound`, and `finaleLight`,
off by default: the dark ending where the name goes home; `true` brings back
the white finale). The file a first start writes says `"openingVideo":
false` and `"finaleLight": false`. Two more have no menu item and are on
unless the file says `false`: `songEffects` (the song seen in the light,
the filter that opens with it and the white on the beat) and
`songContinues` (the song goes on from start to start; its place is kept in
the overlay's own storage, apart from the web page's, and the first launch
enters the song at its first strong entry point, 32.05 s, as on the web). Each launch writes its measurements to the
app's log (`intro shown`, `intro video-done`, `intro end`), and which way
the overlay's song is heard: `intro song audio=webaudio heard=<ms>
latency=<ms>` (through Web Audio, as on the web: the filter and the fades on
the audio clock; `heard` is how soon the overlay's own analyser heard it
after it began to play, which must stay within 300 ms; the built app heard it
after 26 ms, at the guard's first look; `latency` is the audio output's
latency the song's light and the finale's beat are shifted by, 0 to 300 ms)
or `intro song audio=element why=<reason>` (no latency: the plain element
has none, and the light goes by the song's own clock). The overlay listens to
its own song: if the graph hears nothing of a playing song for 500 ms (it
cannot read the file), a second, plain audio element takes the song on at
the same place, without the filter, so the song is never lost. The setting
`GEV_DESKTOP_INTRO=0` switches the opening off altogether; in a test run
(`GEV_DESKTOP_E2E=1`) it is off unless `GEV_DESKTOP_INTRO=1` asks for it.
Inside the app the page plays neither video nor song itself: the app tells
it what it is (`data-mx-shell` on `<html>`, set before any page script), and
address switches such as `?intro=full` are ignored there. More in
`desktop/README.md` ("The opening").

## When something is missing or fails

- **No video file** (or it cannot play, shows no frame within 2.5 s, or
  stands still for 3 s): straight to the logo and the loading page.
- **No song file** (or the browser refuses it): the loading page is silent;
  the light then rests instead of breathing, the letters' own lights stay
  dark, nothing swells or sparks, and the finale keeps its own length.
  The same when Escape or a media key silences the song. A song never heard
  leaves nothing to fade: the opening ends with its picture.
- **No song data** (`song.json` missing or broken, or made from another
  song): the song plays plain, as above but with its sound, and from the
  top (no entry points to go on from); the filter still opens with the
  light. An older `song.json` without strong entry points: every entry
  point is used and the first start begins at the top.
- **No Web Audio** (or the song cannot be read through it): the song plays
  from a plain element, without the filter; the rest is as it is.
- **The window cannot be seen** (minimised, covered, another desktop): the
  video pauses at once; after 1.5 s unseen it is skipped and the app loads in
  the background. The song plays only while the page can be seen.
- **The app fails to start**: the opening ends at once (0.25 s) and the error
  shows as before.
- **The opening's own code fails to load**: after 4 s at most (longer while
  the page's stylesheets still load) the page goes on without it, exactly as
  with `?intro=0`. If only its stylesheet (`src/intro/intro.css`) is missing,
  it gives way at once.
- **The app's start hangs**: the light keeps building slowly; after 45 s the
  page fades onto the app's old loading screen, which carries on from there.

## Checks

```
npm test                                   # includes src/intro/*.test.mjs
env -u HOST npx vite --port 5311 --strictPort --host 127.0.0.1
node scripts/qa-intro.mjs --url http://127.0.0.1:5311
node scripts/qa-intro.mjs --url http://127.0.0.1:5311 --only takeover,shapes
node scripts/qa-intro.mjs --url http://127.0.0.1:5311 --only timings
```

`scripts/qa-intro.mjs` drives headless Chrome, always muted, through the
whole opening and its edge cases (the list of checks is at the top of the
file; the look check draws the table with `scripts/intro-artwork/preview.html`
by default, `--reference` names another, and asked for by name it fails when
that page is missing; the page draws the red side lights with the stage's own
`sideBackground` and curves imported from `src/intro/look.js`, and the check
fails when it had to fall back to its copy of them): the first frame, every video frame presented, the invisible takeover,
the lettering on the video's letters at six window shapes, the app held until
the takeover, the light against the progress, the reveal, Escape, reloads,
the page with the opening off, missing media, refused sound, a hidden window,
a failing app, reduced motion, media keys, the sound levels, the Mac overlay
page, the look against the artwork's reference renderer, and the side lights
(`sides`: at 1920x1080, 1440x900, 1111x777, 2560x1080 and 390x844, at
progress 1 on the web page, each side's brightest red column lies within 2 px
of the window's own edge and its light reaches inwards by `sides.width` of
the window's width, within a tenth of it; at progress 0, set by the real
stage's own `progress()`, the picture with them is the picture without them;
stepped by 0.05 their strength never falls and no step is over twice the
mean step; on a kick of the song the red they add rises by 12 to 40 %). It writes
pictures to `qa-shots/intro/` and picture strips to `qa-shots/intro/strips/`.
`--only timings` measures five starts and prints the stage timings in the
form the code keeps as its first-start defaults (`DEFAULT_TIMINGS` in
`src/intro/progress.js`). The stored timings of a start are capped (a stage
at most three times its default, at least 1 s; all of them at most 15 s).

A second group of checks keeps the faults found in the first review fixed
(`under-light`, `veil-light`, `pointer`, `keys-under`, `stale-timings`,
`slow-start`, `slow-video`, `busy-takeover`, `escape-held`, `links`,
`welcome`, `cover-limit`, `intro-css`, `tail`, `fade-up`, and from the
merged product's review `narrow-settle`; each is described at the top of
the script). `slow-start` waits for the 45 s limit, so it takes about a
minute.

A third group checks the song seen in the light (`song-data`, `song-letters`,
`song-sync`, `song-beat`, `song-refused`, `song-reduced`, `song-overlay`):
the data against the song, the right letters lit at moments where one band
is high and another low (read from `song.json`), no letter light at progress
0, the sharp letters unchanged, the lights (the letters', the swell, the
kick light and the side lights' flare; no sparks, as `song.sparks.peak` is 0)
only while the song is heard and
within 60 ms of the clock of what is heard (the song's clock less the
latency in `data-mx-latency`; also after a hidden page and after a loop),
full white within 50 ms of a beat, the finale beginning at the light's peak
without a wait and stretched as `data-mx-beat` (the signed change of its
first part, in ms) says, and the finale's own length without the song.
`song-latency` patches the AudioContext's output timestamp to say 150 ms and
sees the lights run 150 ms behind the song's clock and full white land on
the heard beat (400 ms, above the limit, counts as 0). `song-data` also
checks the entry a first start uses and every entry the walk from start to
start can take: while a fast start has the letters lit there are at least
two kicks on the beat and a moment where the left and the right half of the
name differ by more than 0.3. `song-sync` samples every 30 ms right after a
hidden page is seen again: the light rests or runs within 60 ms of what is
heard; and on every frame, from 150 ms after the light first runs and from
120 ms after a really hidden tab (another tab in front) is seen again, it
rests or runs within 30 ms. `song-pulse` measures the pulse on the frozen
page: on a kick the glow's box brightens by 15 to 25 % and is back within
0.3 s at progress 0.5 and 1 (measured with the side lights off, as the box
reaches into them; with them on it is kept for the record), a lit letter's halo rises by at least 20 levels
at 0.5 and 14 at 1, no step between two pictures at 60 a second is larger
than a quarter of the song light's range, at 2x the sharp letters keep their
edge, and at 2x on a full hit the letters' light is brightest close below
their feet (within 7.5 frame px of the edge, the median of the name's feet:
no dark strip under the lit letters). `song-strips`
writes the pictures for a design review of it (`song-*.png` in the strips
folder): the name at every beat of two bars from the entry a first start
uses, one bar at eighth notes, the loading page at progress 0.2, 0.5, 0.8
and 1 at a strong and a quiet moment, the peak with and without the song's
light, the finale with its beat marked, and a kick at 60 pictures a second.

A fourth group checks what is heard of the song (`song-filter`,
`song-continues`, `song-guard`, `song-way`): the filter's corner at about
420 Hz before the light, rising with it and fully open at its end; an
analyser after the filter hearing far more of the high sounds at progress
1, and on the way there, than at 0.1 for the same stretch of the song (analysers work in a
muted run); a first full run entering at the first strong entry point and
keeping a place, a second entering at the strong bar start before it,
refused storage entering at the first strong entry point too, and
`?song=plain` beginning at the top (unfiltered, without the song's light,
keeping no place); deaf
analysers making the page hand the song to a plain element at the same
place; and the Mac overlay page saying which way it took. In the Mac app,
`npm run e2e -- --only intro` has `intro.song-webaudio` and
`intro.song-element` (the second with the overlay's analysers made deaf):
the log line, and the song audible to an analyser both ways.

`http://127.0.0.1:5311/dev/intro-shell/` runs the Mac app's overlay page in a
browser with a stand-in for the app (its address switches are listed in
`dev/intro-shell/shell-stand-in.js`).

## The app's music

After the splash song the app plays your second song (`public/intro/media/ambient.m4a`,
not in git) under the app, looping for ever. The code is `src/audio/ambience.js`;
the switches are `src/audio/soundSettings.js` and the sound button under the title
(`src/ui/views/panels/SoundControl.vue`).

- **The takeover is a cross-fade at equal power** (the music rises as sin, the
  splash song falls as cos). On the web the splash song fades itself out over its
  own last 4 s and the music comes in over the same seconds; a splash song
  that is stopped earlier (Escape, a media key) hands over at that moment, the
  music rising against the stop's own fade. In the Mac app the page cannot hear
  the shell's song: the music comes in 2.5 s after the app is shown or at the
  first click, and the shell fades the splash song out in a straight line over
  its own 1 s at that moment, so within the first minute the music rises over
  1 s on the curve that complements a straight fall (the square root of
  2x - x²); later, or with no opening, it fades in from silence over 2.5 s. A
  muted start cannot show the shell's fade, so that half is unproven until it
  is heard. A browser that wants a gesture first starts the music at the first
  click or key press.
- **With Jarvis on** (`startMusic({ jarvis: { on, markMs, bed } })`, SPEC 24.3
  point 5) the music takes over at the mark, 3 s after the app is shown, and
  comes in at the bed. In the Mac app that replaces the 2.5 s: the page becomes
  audible at the mark and the shell fades the splash song out over its 1 s as
  before, with the same rise against it, so the splash song fades and the music
  goes on quietly. A click before the mark still starts the music at once, at
  the full level, and it goes to the bed at the mark (over 1.5 s). On the web a
  splash song still playing at the mark is stopped by the opening itself with
  its 1 s fade for another sound of the page (the music sends one
  `gev:app-sound` of kind `music-mark`, which it does not give way to), and the
  music rises against that stop at the bed; with no splash song it comes in
  from silence at the mark. Jarvis off: everything above is as it was.
- **The loop:** the song's last 6 s cross-fade into its start, played by a second
  element. No gap, no cut.
- **Its level** is about 2 LU under the splash song (measured with ffmpeg; the
  numbers are in `MUSIC_GAIN`'s comment). The last node after the master carries
  `MUSIC_GAIN` x bed x duck. Until 2026-11-30 nothing carried `MUSIC_GAIN` in
  Web Audio mode, so in the real app the music played about 3 dB above this
  level; it is applied now.
- **The bed and the dip:** `setBed(level, fadeMs)` is a lasting background level
  (1 until asked; Jarvis's is 0.25) and `setDuck(level, fadeMs)` a dip while a
  voice speaks (1 when none; Jarvis asks 0.5 of the bed). Both move on an
  S-curve on the audio clock, and nothing else touches the last node, so they
  hold through giving way, hiding, the switch and the loop. `getAmbience()` in
  `src/audio/startMusic.js` gives the handle. Jarvis's voice is played through
  Web Audio (`src/jarvis/voicePlayer.js`), never an audio element, so the music
  dips under it and does not give way.
- **Its place is kept** every 5 s and when the page goes; the next load goes on
  2 s before it (`mixantir.sound.musicPlace` in localStorage).
- **It gives way** to the app's own sounds (the radio, a voice session, a video
  with sound): out over 1 s and paused, back over 2 s once they are quiet. While
  the page is hidden it pauses (0.6 s out, 1.2 s back). A click sound does not
  count.
- **The switches** (the round sound button under the title): music on/off (a
  0.6 s fade both ways), click sounds on/off, motion sounds on/off and Jarvis's
  voice on/off (off: his words are shown, nothing is spoken), kept as
  `mixantir.sound.music`, `mixantir.sound.clicks`, `mixantir.sound.motion` and
  `mixantir.sound.jarvis` ('1' or '0', on by default); every change sends the
  window event `mixantir:sound-settings` with all four.
- For checks: `window.__mixantirSound.state()` gives the phase, the levels (the
  master, and `bed`, `duck` and `out` of the last node), the elements' clocks,
  what started the takeover and `jarvis` (on, the mark, the bed, whether the
  mark has passed).
- The Mac menu's Stop Music still knows only the splash song (changing that
  needs the app shell rebuilt).
