# Mixantir for Mac

This folder holds the Mac app for Mixantir, version 0.1.0. This page says how to open it, build it, find its files and remove it.

Mixantir is based on God's Eye View by Bilawal Sidhu (MIT licence, https://github.com/bilawalsidhu/gods-eye-view). The project folder, its package name `gods-eye-view` and the app's identifier `local.godseyeview.desktop` keep the original name.

## What this is

The app is a window onto the same Mixantir that you open in Chrome at `http://localhost:4173`. It has no copy of the web app inside it. When you open it, it starts the project's own server from the project folder (the folder that holds this `desktop` folder), the same way `npm run dev` does in Terminal. Then it shows the page in its own window.

The app is "linked" to the project folder. So it always shows the same version as `npm run dev`. A change to the web app appears in the app without building the app again.

Your keys, the cache and the project's own logs stay in the project folder, as before. The app adds only a logs folder and a settings folder of its own (see "Where things are").

The app needs the project folder to stay where it is, with `npm install` done in it. If `npm install` was never run there, the app says so and shows the command to type.

## Open it

The app is in your Applications folder: `/Applications/Mixantir.app`. Open Finder, choose Applications, and double-click Mixantir. You can also find it in Launchpad.

The app was called God's Eye View before. An earlier copy, `/Applications/God's Eye View.app`, stays where it is until you remove it; quit it before you open Mixantir for the first time, so that your settings come along (see "After the rename").

The first time you open it, macOS asks whether Mixantir may access files in your Desktop folder. Choose Allow. macOS asks because the project lives on the Desktop, and macOS protects that folder. While the question is waiting, the app's start screen says so and shows a Quit button. You answer once. After the app has been built again, macOS may ask again. Choose Allow again.

If you chose Don't Allow by mistake, the app shows "macOS has not allowed access to the folder". Click Open Privacy Settings, choose Files and Folders, and switch on the folder for Mixantir. Then click Try Again.

The first time you use voice, macOS asks for the microphone. Choose Allow. macOS may also ask once about devices on your local network. The app uses your local network only for voice calls and for radio receivers you have set up.

Only one copy of the app runs at a time. Opening it again brings its window to the front. Closing the window quits the app and stops the server it started.

## The opening

Since 29 November 2026 the app opens with the splash: the Mixantir lettering on black with the song, the red at the window's edges and round the name growing stronger while the server and the page start behind it. When the app is ready the red light draws back to the edges and goes out, the name stays alone on black, and the black dissolves into the app while the name glides to the title MIXANTIR at the top left of the app's header and becomes it (no white flash any more; `"finaleLight": true` in the settings file brings the white back). The film comes first only when Mixantir > Opening Video is on (it is off by default, and a first start writes `"openingVideo": false` into the settings file). When the app appears the song plays on to its own end; the opening itself is over then (`intro end reason=ready`). The song after the opening:

- Whenever the app's page starts to load again (View > Reload, Help > Restart Server's new window, the app coming back after an error) and Opening Sound is on: a song that plays goes on; if none plays, the song starts again from where the last one left it, fading in over 0.6 s, and plays to its end. It plays in a page of the opening that is never shown, apart from the app's page. Never two songs at once.
- Mixantir > Stop Music (below Skip Opening; it can be chosen while a song sounds, no key) fades it out in a quarter of a second; it is over until the next load.
- The app's page may sound without a click, as the opening's page may: Jarvis greets by voice at every start. The start window, the server log window and the text sheet keep Chrome's rule and may not. When the app's page itself plays a sound (its music, Jarvis, the radio, a voice session, a video with sound), the song fades out over a second and is over. While no window of the app can be seen (hidden, minimised) it pauses with a short fade and goes on when one is seen again. Closing the window or quitting ends it at once.
- `desktop.log`: `song start way=opening at=41.3` (the opening's song, at that second of the song) or `way=load` (started by a load), and `song end reason=ended ms=40330` (or `stopped`, `own-sound`, `closed`, `quit`, `limit`, `failed`; `ms` is how long it played, pauses left out). A song that never ends is let go after its length plus 10 s. `song seen=off windows=1` and `song seen=on windows=1` say when the app's windows stopped being seen and were seen again (the song pauses and goes on then). `song page-gone page=2 why=destroyed` (or `why=render-process-gone reason=…`, `why=did-fail-load code=…`) comes just before a `song end reason=failed` whose page went by itself. A song-only page that goes before its song began logs `song not-started reason=…` (same reasons) instead of `song end`. A reload while Stop Music still fades the song out brings the song back once the fade is over.
- The start's first seconds: `server boot ms=…` says when the server's own process ran, and `start probe-slow port=… ms=…` names a port whose question took 250 ms or more (the start asks the ports from 4173 up whether this app's server is already there, each with a limit of 1.5 s; another program that takes the question and never answers costs that limit). Together with `intro wait-end name=folder ms=…` they show where the time before the loading goes.

With the film on, the window shows your opening video at once, with its sound, while the server starts behind it. After the video the Mixantir lettering stays, and the loading page begins: the song comes in and the light around the lettering grows as the app really loads. When the app is ready, the light draws back and the name goes home to the header's title as described above (or, with `"finaleLight": true`, the light fills the window with white for an instant and the white fades away over the running app); the song plays on. The keyboard is then in the app; if you have moved to another app in the meantime, Mixantir stays behind it and the keyboard goes to the app when you come back to its window. The web app itself starts only after the video, so that it cannot make the video stutter.

- Escape during the video skips it; Mixantir > Skip Opening does the same (it can be chosen only while the video plays). While the video plays, Esc is that menu item's key, so it works wherever the keyboard is in the window; after the video the item has no key, and Escape goes to the app as before. Escape during the loading page silences the song. Holding Escape down counts as one press: the keyboard's repeats are ignored, so a long press skips the video and leaves the song on.
- While the opening covers the window, Cmd+R, Shift+Cmd+R and the zoom keys (Cmd with plus, minus or 0) do nothing, and View > Reload, Force Reload, Toggle Developer Tools and the zoom items are grey, so the opening is never reloaded or zoomed by accident, by key or by mouse.
- Mixantir > Opening Video (below Settings…) switches the video on or off; it is off by default. It counts from the next time you open the app. Off, the app opens straight on the loading page, with the song.
- Mixantir > Opening Sound switches the video's sound and the song off or on. It takes effect at once, also while the opening plays.
- The full opening plays once each time you open the app. A reload, Help > Restart Server, Try Again and new windows show the web app's short loading page instead (the lettering and the light, no video, no white); the song comes back with them as said above. Help > Restart Server works during the opening from the loading page on (while the video plays it is grey: the app page is not loaded yet); the opening then fades out with its song in a quarter of a second instead of stopping dead.
- Help > Open in Browser, and Open in Browser in the start window, now always open the browser on the web app's short loading page (`/?intro=loading`), also when the opening is switched off, so that the browser never plays the video a second time. So does Open Link in Browser in the right-click menu for a link of the app itself (it adds `intro=loading` and keeps the rest of the link; a link that already says `intro=` goes out as it is).
- After a new build, when macOS asks whether Mixantir may open the Desktop folder, the video waits on its first picture, silent, until you have answered. After 2 seconds the small start window with the question's explanation and a Quit button comes up above it, as before.
- If the opening's own page fails, the app starts the way it did before the opening existed, with its small start window, which closes as soon as the app's page shows in the window. An opening page that never starts its script is never shown as an empty window: the window stays unseen until the script speaks, or the start window takes over. If the server cannot start or the page fails to load, the opening ends at once and the app's error screen shows.

The two menu switches are kept in `intro-settings.json` in the settings folder (see "Where things are"): `{"version": 1, "openingVideo": false, "openingSound": true, "finaleLight": false, "songEffects": true, "songContinues": true}`. A click on either item writes the file, and keeps what the other fields say. `finaleLight` has no menu item: it is off by default (the dark ending, where the name glides home); set it to `true` and the opening ends in the white flash instead. A first start writes it as `false`; a file written before 29 November 2026 that says `true` keeps the white ending until you change it. The two song switches have no menu item either: `songEffects` set to `false` turns off the song seen in the light (the letters' own lights, the swell on the kick, the sparks), the filter through which the song clears as the loading goes on, and the timing of the white to the beat (the finale never waits for the song: its first part, about 1.1 s, is played a little faster or slower so that full white falls on the nearest beat); `songContinues` set to `false` begins the song at its top every time instead of going on from where the last opening left it. Both count from the next time you open the app. The first start writes the file with every switch in it, so that you find them there (`desktop.log`: `intro-settings created`); it does so only when there is no file at all. You may leave out `"version": 1` and any switch: a missing switch takes its default, and a field the app does not know is ignored, so `{"songEffects": false}` alone does what it says. A file that is not JSON gives the defaults, `desktop.log` says why (`intro-settings-error …`), and the file is left as it is. A file that is there but cannot be read (the app may not read it, or a folder or a link to a missing file stands in its place) is never written over: that start uses the defaults, `desktop.log` says why in one line, and a click on either menu item then changes the switch for that run only (`intro-settings not-saved reason=unreadable-at-start`). The setting `GEV_DESKTOP_INTRO=0` (see "For tests only") switches the opening off altogether: the app then starts as it did before.

The opening's files come from the project when the app is built (and on `npm start`): `scripts/intro-bundle.mjs` bundles the project's `src/intro/hosts/shell.js` with the project's own esbuild, and copies `src/intro/intro.css`, the pictures in `public/intro/`, `public/brand/wordmark.svg` and the two media files `public/intro/media/intro.mp4` and `loading.mp3` into `desktop/generated/intro/`. A missing script, style or picture stops the build with a message that names it; that includes every picture the look table `src/intro/data/look.json` names (the plate, the poster, the lettering and the light textures). The media files are not in git: without them the build only warns, and the app still opens, with the opening starting at the logo, silent. In the built app the video and the song sit beside the app's archive (`app.asar.unpacked`), because they are too large for it; the app looks for the video there, and when it is missing `desktop.log` says `intro media-missing file=intro.mp4` and the opening starts at the logo.

Each start leaves its measurements in `desktop.log`, in lines that begin with `intro ` (`ms=` counts from the moment the app started). The main ones:

- `intro start mode=video sound=on ms=137`: the window and the opening were made 137 ms after the app started (` song-effects=off` and ` song-continues=off` appear when the file switches those off).
- `intro song audio=webaudio heard=26 latency=24 ms=24480`: the opening's song plays through Web Audio (its filter and its fades on the audio clock), and its own analyser heard it 26 ms after it began to play (it looks every 25 ms; more than 300 ms would be a finding). `latency` is the audio output's latency in milliseconds, read from the overlay's audio graph when the song starts: the song's light (the letters' lights, the swell, the sparks) and the white's beat go by the song as it is heard, that much behind the song's own clock (a few tens of milliseconds on the Mac's own speakers, more on wireless headphones; a value that is missing or above 300 ms counts as 0). `intro song audio=element why=silent` means the analyser heard nothing of the playing song for half a second, so a second, plain audio element took the song on at the same place (no filter; the song is never lost); `why=unsupported` or `why=failed` mean Web Audio was not there or could not be set up.
- `intro shown ms=336 reason=first-frame`: the first picture was painted 336 ms after the app started, and the window was shown with it (`reason=show-limit` means the window was shown after 1.2 s without a painted picture; that happens when macOS gives the window no frames, for example when it opens on a desktop that is not on the screen). `intro show-held reason=no-hello` means the opening's page had not started its script by then: the window stays unseen until it does, or until the opening counts as broken (`intro broken reason=no-hello`) and the small start window takes over.
- `intro video-done reason=ended dropped=0 total=718 waits=0 gap=34 ms=24219`: how the video part ended (`ended`, `skipped`, `error`, `stalled`, `unseen`, or `limit`), how many video frames were dropped of how many, how often the video had to wait for data, and the longest wait in milliseconds between two frames on the screen in the video's first second.
- `intro page-first stage=boot ms=24400` and `intro settled ms=25300`: the page's first sign of life after its load began, and the moment it was ready and drawn.
- `intro end reason=ready ms=30223 veil=9`: the opening is over (`ready` is the normal end), and how many milliseconds the page took to show its own cover under the opening's (black with the same name for the dark ending, white for the white one).
- `intro focus-page now` or `intro focus-page deferred=window-not-focused`: whether the app page got the keyboard at once at the handoff, or waits for you to come back to the window.
- `intro dropped reason=total-limit wait=folder`: the opening was dropped after 200 s because it was still waiting (here for the answer to macOS's folder question); the app then starts as it did before the opening existed.
- `intro restart ms=… phase=logo`, then `intro end reason=restart`: Help > Restart Server during the opening; the opening faded out with its song, and its page closed when the song had stopped (at most half a second later).
- `intro console-cut left-out=5`: the opening's page wrote more than 20 warnings; the first 20 are in the log (each on one line, control characters removed), this many more were left out.

Checks that need a person at the Mac. Open Mixantir from Finder or the Dock and read `~/Library/Logs/Mixantir/desktop.log` afterwards:

1. The first picture comes at once: `intro shown` and `intro playing` are close together (within about 100 ms).
2. Escape without clicking first skips the video: `intro skip ms=`.
3. Switch to another app during the video: at the reveal Mixantir stays behind it (`intro focus-page deferred=window-not-focused`), and the keys work in the app once you come back to its window.
4. Stay in the app: `intro focus-page now`, and the keys reach the globe without a click.
5. A window that was maximised, and one that was in full screen, when you quit: the opening plays in that shape from its first frame.
6. The first launch of a new build: macOS asks about the Desktop folder; the video waits on its first picture, the small start window with the explanation comes after 2 s, and after Allow the video plays from the start.
7. The first real launch of a new build plays the video smoothly: `dropped=0` in its `intro video-done` line (one test launch of a fresh build dropped 4 of 722 frames while other programs kept the Mac busy; its next launch dropped none).

To check the opening, build the app and type `env -u HOST npm run e2e -- --only intro` in this folder. It opens the built app 24 times, muted, with a stand-in keychain and without taking the keyboard, on a test project and once on the real one, and runs 44 checks. The film is off by default, so every start whose checks are about the film gets a settings file with only `"openingVideo": true` in it first; the default start (no file) is the one that checks the splash and the file a first start writes. The dark ending (the name goes home) is the default too; the one start whose check is about the white ending (`intro.handoff-light`, in the start with the held Escape) gets `"finaleLight": true` in its settings file. The checks: the video and its frames, the settings file a first start writes (the film and the white ending off in it), a settings file that is there but cannot be read (`intro.prefs-unreadable`: never written over), the page held back until the video is over, the handoff (the black cover, then "go"), the dark appearance, the View items that are grey while the opening covers the window, Escape (also held down), reload and restart, failures, the switch off, the menu's check marks, both menu settings, a broken settings file, a crash of the opening's page before the server is ready, Help > Restart Server during the video and during the loading page (the opening fades out and says `restart`, and the new window's load starts the song) and while the song plays on after the opening (it goes on, with no pause), a build without its media and one whose opening script is broken (clones of the built app, which take no disk room on this Mac; the broken one must never show an empty window), and the song's way (`intro.song-webaudio`: the log line, and the song audible to an analyser after its filter and gain; `intro.song-element`: with the opening's analysers made deaf, the plain element takes the song on at the same place and is audible too), where the song is entered (`intro.song-continues`: two starts in one profile; the first enters at the song's first strong entry point, the second at the strong one before the place the first kept), and, on the real project page, the new ending (`intro.name-home`: the page's black cover holds the lettering, still, until "go"; then the black dissolves while the name glides to the header's title, the title is hidden while the name is on its way, and at the latest 1.6 s after "go" the cover is gone and the title is shown where the name arrived), no first-run card after the opening (`intro.real-no-card`: nothing of it is there after the reveal, the focus is not held by it or by the opening, and a key reaches the app) and a window the page opens itself (`intro.second-window`: it keeps the launch window's `data-mx-shell="overlay"`, because Electron runs it in the same page process, and shows only the short loading page). The song after the opening has a start of its own: before it, a bare Electron with no window writes the song's kept place (65 s) into the fresh profile, so that the song is entered near its end; then the song plays on after the app appears (`intro.song-plays-on`), its end is logged (`intro.song-ends`), a reload after the end starts it again in a page that is never shown (`intro.song-reload-ended`), Stop Music ends it (`intro.stop-music`), and Restart Server after that starts it again (`intro.song-restart-ended`). A reload and Restart Server while the song plays are checked in the first start (`intro.reload`, `intro.restart`: it goes on). `intro.song-own-sound` (the song gives way when the page plays a sound) is reported as not verified: Chromium reports no audible state at all under `--mute-audio`, and every start here is muted; that rule and the one for a hidden or minimised window are checked in the unit tests (`test/songSession.test.js`), since minimising and restoring a window would take the screen and the keyboard. It should end with `e2e: 43 passed, 0 failed, 1 not verified`. The browser's caches of each start (about 100 MB) are deleted as soon as that start is over. `--debug-ports 5890-5899` takes the debugging ports from that range instead of any free one. To run only some of them, name them: `npm run e2e -- --only intro --checks intro.name-home,intro.escape-held` runs the launches those checks need (a group of checks shares its launches, so the whole group runs) and reports the others as not verified.

## Build it

You need this only after a change inside the `desktop` folder. A change to the web app itself needs no new build.

Open Terminal and type these commands, one at a time (put the path of your project folder in place of `/path/to/gods-eye-view`):

```sh
cd /path/to/gods-eye-view/desktop
env -u HOST npm install
env -u HOST node node_modules/electron/install.js
env -u HOST npm test
env -u HOST npm run build
env -u HOST npm run verify
env -u HOST npm run e2e
env -u HOST npm run install-app
env -u HOST npm run e2e:finder
env -u HOST npm run scan-secrets
```

`env -u HOST` runs a command without a setting called `HOST` that some shells set (conda adds it). The project's tests and servers expect it to be absent.

What each step does, and what it should print at the end:

- `npm install` fetches the two build tools, Electron and electron-builder. A notice about electron-winstaller's install script is expected and harmless.
- `node node_modules/electron/install.js` downloads Electron's own program, which `npm install` does not fetch. It prints nothing when the program is already there.
- `npm test` runs the quick tests. The summary should say `fail 0`.
- `npm run build` builds the app into the folder `release/mac-arm64`. It should end without an error. It makes the app's icon from the project's `public/brand/mark.svg` (the mark on a black tile, about four fifths of its width; `public/logo.svg` when the mark is missing) when the icon is missing or a file it is made from has changed since (`build/icon.source.json` records what the icon was made from); it then prints `icon made`.
- `npm run verify` checks the built app. It should end with `verify: OK (10 checks)`. It fails when another app (an older build under another name) lies beside Mixantir.app in `release/mac-arm64`: delete the `release` folder and build again. A line that starts with `note` says that the opening's video or song is not in this build (the build still passes; copy the files into `public/intro/media/` and build again).
- `npm run e2e` opens the built app many times by itself and checks it. It uses a separate test profile, a stand-in keychain (so no entry is written into your login keychain) and its own ports (4341 and up), so your settings are not touched; every start is muted. Leave the Mac alone, keep the screen unlocked, and do not edit files in the project while it runs. It should end with `e2e: 50 passed, 0 failed`. One of those checks, `caps.fullscreen`, puts the app into full screen for about a second, which takes the screen and the keyboard from whoever is working at the Mac; when somebody is, type `env -u HOST npm run e2e -- --keep-screen` instead: that check is then reported as not verified ("takes the screen; left out by --keep-screen") and everything else runs, so it ends with `e2e: 49 passed, 0 failed, 1 not verified`. The opening is off in these runs; `npm run e2e -- --only intro` checks it (see "The opening").
- `npm run install-app` copies the new build to `/Applications`. Quit the app first: if it is open, the step refuses and changes nothing. It replaces only its own earlier copy (the one with the identifier `local.godseyeview.desktop`). It should end with `installed: /Applications/Mixantir.app`.
- `npm run e2e:finder` starts the installed copy the way Finder does, on test folders, and checks it. It should end with `e2e: 22 passed, 0 failed`.
- `npm run scan-secrets` checks that no key value from `.env` ended up in the build or in the app's logs. It prints only counts, never a key. It should end with `secrets: 0 hits in` and a number of files.

`release` is only the build folder. The next build empties it. Always open the copy in Applications, which `npm run install-app` puts there.

The app is signed only for the Mac it was built on, and it records that Mac's project path. It cannot be copied to another Mac.

To try a change without building, quit the installed app and type `env -u HOST npm start` in this folder. It opens the app straight from its source code.

## Updating Electron

Electron is the browser engine (Chromium) and the Node.js built into the app. Chrome updates its engine by itself; the app does not. It keeps the Electron it was built with until you build it again with a newer one. That matters because the app's window shows pictures, video and pages from many outside sites, and browser fixes reach the app only this way. Check for a newer Electron now and then, for example every month or two.

The version is pinned exactly, on purpose, in `desktop/package.json`, line 25:

```json
    "electron": "45.4.1",
```

To update:

1. Change `45.4.1` on that line to the new version.
2. Change the same version in `desktop/test/scaffold.test.js` (line 43, `pkg.devDependencies.electron`). That test checks the pin, so `npm test` fails until both say the same.
3. Run all the commands of "Build it", in the same order. `npm install` fetches the new Electron, `node node_modules/electron/install.js` downloads its program, the tests check it, and `npm run install-app` (with the app quit) puts the new build in Applications. `npm run e2e:finder` then checks the installed copy.

A new Electron can bring a new built-in Node.js. About Mixantir shows which one the server uses.

## Where things are

**Logs.** The app's logs are in `~/Library/Logs/Mixantir/`. Help > Open Logs Folder opens it. There are two files:

- `desktop.log` says what the app did: the port, which Node.js runs the server, and any problem.
- `server.log` holds everything the server printed, as Terminal shows it for `npm run dev`.

When a file gets big, its older part moves to `desktop.1.log` or `server.1.log`, and so on. Key values are hidden (written as `***`) before anything goes into these files.

**When something does not load**, two items in the Help menu help:

- Help > Show Server Log opens a small window with the last 200 lines the server printed. It keeps up with new lines. It works only when the app started the server itself.
- Help > Copy Diagnostics puts a short description of the app on the clipboard: versions, the port, whether the app started the server itself, which Node.js, the project folder, the logs folder and the last problem. It contains no key values, because it holds only those items and none of them is a key. Each line also passes through a mask before it is copied, but that mask hides only a value written next to a key-like name (such as `API_KEY=…`) or after `Bearer`; it does not know the values in `.env`, which the app itself never reads. It does contain the folder path, which includes your Mac user name. Paste it into a message to whoever helps you.

**Settings.** The app's settings folder is `~/Library/Application Support/Mixantir/`. It holds the window's size and place, the radio receivers you allowed, the opening's settings (`intro-settings.json`, see "The opening"), and the app's own browser storage (the settings, scenes and calibrations you saved in the app).

It can also hold a file called `config.json`. Normally there is none, and the app uses what was recorded when it was built. The app writes this file when you choose a new project folder. You can also write it yourself. It knows four fields:

- `projectRoot`: the full path of the project folder.
- `port`: the port to try first. The default is 4173.
- `runtime`: `system` (the default) or `builtin`. See "Which Node.js runs the server".
- `nodePath`: the full path of a Node.js program to use instead of the recorded one.

An example:

```json
{
  "projectRoot": "/path/to/gods-eye-view",
  "port": 4173,
  "runtime": "system",
  "nodePath": "/opt/homebrew/bin/node"
}
```

A field that is unknown or not valid is ignored. Quit and reopen the app after you edit the file.

**After the rename.** The settings folder and the logs folder are named after the app, so Mixantir has its own: `~/Library/Application Support/Mixantir/` and `~/Library/Logs/Mixantir/`. The first time Mixantir opens, before anything else, it copies these items from the old app's folder `~/Library/Application Support/God's Eye View/` into its own, if they are there: `Local Storage`, `Session Storage` and `IndexedDB` (the settings, scenes and calibrations you saved in the app), `Preferences`, `window-state.json`, `config.json` and `usb-grants.json`. Caches and cookies are not copied (the cookies are locked to the old app's keychain entry). The old folder is only read and stays as it was. `desktop.log` gets one line that starts with `settings-copy` and says what was copied.

The copy happens only once and only when it is safe: when Mixantir's own folder does not exist yet (or is empty; a `.DS_Store` that Finder left counts as empty), when the old app is not running at that moment, only into the usual folder (never into one given with Electron's `--user-data-dir` switch), and never in a test run (`GEV_DESKTOP_USER_DATA` or `GEV_DESKTOP_E2E=1`). An item in the old folder that is a link to somewhere else is not copied (the new app would write through it); the `settings-copy` line names it. If anything goes wrong while copying, nothing half-copied is kept: the app starts with an empty folder, and the `settings-copy` line in `desktop.log` says why. If Mixantir started without your settings, for example because God's Eye View was still open, quit both apps, move `~/Library/Application Support/Mixantir` to the Trash, and open Mixantir again: it copies them then.

**Keys.** Your keys stay in the project's `.env` file, as for `npm run dev`. Change them in the app's POWER UP panel, as always: choose Mixantir > Settings… (Cmd+,). The panel writes `.env` exactly as it does in the browser.

After you change a key, in `.env` or in the POWER UP panel, a camera source may still show its old state. Then quit the app and open it again.

## Which Node.js runs the server

The server needs a Node.js program to run. Normally the app uses the same one as `npm run dev`: for example `/opt/homebrew/bin/node`. The app checks it every time it starts. If it is missing, or its version is one the project does not support (the project needs 24.14.0 or later in the 24 line, or any 26), the app uses the Node.js built into it instead. In this build that is 24.22.3. The window is the same either way; only the program that runs the server differs.

To see which one is in use, choose Mixantir > About Mixantir. It says, for example, `server on Node 26.12.1 (system)`, or `(built-in)` for the app's own. Help > Copy Diagnostics says it too.

The project's main README advises Node.js 26.12.1 or later (or 24.22.1 or later) for the October 2026 security fixes. If the Node.js on your PATH is older than that, the server in the app has the same gap as `npm run dev`, and no more. If you update Node.js with Homebrew to a newer 26, the app uses it at its next start, with no new build. If an update brings a version the project does not support, such as 27, the app switches to its built-in Node.js by itself.

## If the folder moves

The app remembers where the project folder was when the app was built. If you move or rename the folder, the app shows "The Mixantir folder was not found". Click Choose Folder… and pick the folder in its new place. The app starts from it, and then remembers it in `config.json`.

If you pick a folder that is not the project, the app says "That folder is not Mixantir" and lets you choose again. If the new place is in Documents or Downloads, macOS may ask once for that folder too. Choose Allow.

## If port 4173 is busy

The app uses the address `http://localhost:4173`, like `npm run dev`. If another program already uses port 4173, the app takes the first free port from 4174 to 4193, always in that order. A notice then says why. The window title ends with the port number, and Help > Why Port 4174? (with the number in use) shows the notice again. That menu item appears only while the app is on another port.

Settings saved in the app are kept separately for each port. On another port the app looks fresh, as if your settings were gone. They come back when the app gets port 4173 again.

If `npm run dev` is already running for this folder when you open the app, the app uses that server and starts none of its own. Keep that Terminal window open while you use the app. If that server stops, the app shows "The Mixantir server was stopped" with a Try Again button, which starts the app's own server.

While the app is open, do not also run `npm run dev`. It would quietly start a second copy on port 4174, and both copies would call the same providers. To see the globe in Chrome while the app is open, use Help > Open in Browser.

## What is different from Chrome

There is no address bar. Three menu items stand in for it:

- File > Open Link… (Cmd+L) opens a Mixantir link you paste, for example one copied with the Share button. Links from Chrome and from the app both work, whatever port each one uses. If the clipboard already holds such a link, it is filled in for you.
- History > Home (Shift+Cmd+H) goes to the start address. That is the same as clearing the address in Chrome.
- Mixantir > Settings… (Cmd+,) opens the POWER UP key panel.

Other differences:

- Layers and the view start clean every time the app opens, as in a browser opened on the plain address. The window's size and place are kept.
- The app has its own storage. Settings, scenes and calibrations saved in Chrome do not appear in the app, and the reverse. The web app's welcome panel no longer opens by itself (only with `?welcome=1` in the address, which the app's window does not use).
- Location for the radio receiver may not work. The first time the page asks for your location, a note says: "Location in this app needs a Google location key (GOOGLE_API_KEY), which is not set. If no position arrives, use Help → Open in Browser for this button." The request still goes to macOS. If no position arrives, the receiver panel says "Receiver location was not granted". The receiver itself still works. To place it with your location, use Help > Open in Browser.
- The app asks macOS for its dark appearance, whatever your Mac is set to: its title bar, menus, small windows and sheets are dark, as the app itself is (the web app's own colours do not change). To follow the Mac's setting again, remove the line `nativeTheme.themeSource = 'dark';` from `src/main.js` and build again.
- Downloads ask where to save, starting in your Downloads folder.
- There is no two-finger swipe for Back. Use History > Back (Cmd+[) and History > Forward (Cmd+]).
- There are no browser extensions.
- Sharing the globe with other devices on your network stays a Terminal feature (see "Sharing an instance" in the project's README). The app can be reached only from this Mac.

## For tests only

These settings exist for the automatic tests. They are all off unless a test sets them. Do not use them for normal work. Each one is an environment variable: a setting that a test hands to the app when it starts it. The server never sees them.

- `GEV_DESKTOP_USER_DATA`: a separate settings folder (a full path). The logs then go into its `logs` folder.
- `GEV_DESKTOP_PROJECT_ROOT`: another project folder (a full path).
- `GEV_DESKTOP_PORT`: another port to try first.
- `GEV_DESKTOP_RUNTIME`: `system` or `builtin`, to choose the Node.js for the server.
- `GEV_DESKTOP_VITE_CACHE_DIR`: a separate cache folder for Vite, the tool that serves the web app (a full path).
- `GEV_DESKTOP_DOWNLOAD_DIR`: downloads go into this folder without asking (a full path).
- `GEV_DESKTOP_INTRO`: `0` switches the opening off. In a test run (`GEV_DESKTOP_E2E=1`) it is off unless this is `1`.
- `GEV_DESKTOP_E2E=1`: no boxes or dialogs, no browser, no clipboard. The app's windows appear without taking the keyboard focus or coming to the front (only a page that asks for full screen still comes to the front: macOS gives it a Space of its own). The app writes into its log what it would have done. A test can also choose menu items from outside. Copy Diagnostics then writes `diagnostics.txt` into the settings folder instead.
- `GEV_DESKTOP_SCAN_ENV_FILE`: used only by `npm run scan-secrets`. It points the scan at another `.env`, so the tests never read the real one.

Every run of the app with nobody at the Mac must set `GEV_DESKTOP_E2E=1`. Otherwise a download opens a box asking where to save, and an outside link opens your real browser, with nobody there to answer.

## Uninstall

1. Quit the app (Cmd+Q).
2. Move `/Applications/Mixantir.app` to the Trash.
3. Move the app's two folders to the Trash. In Finder, choose Go > Go to Folder… (Shift+Cmd+G), paste one path, and press Return. Then do the same for the other.

```text
~/Library/Logs/Mixantir
```

```text
~/Library/Application Support/Mixantir
```

The second folder also holds the settings, scenes and calibrations you saved inside the app.

The app's earlier copy left the same two folders under its old name, `~/Library/Logs/God's Eye View` and `~/Library/Application Support/God's Eye View`, and maybe `/Applications/God's Eye View.app`. Remove them the same way once you no longer need them.

If you like, also remove `~/Library/Preferences/local.godseyeview.desktop.plist`, a small file macOS keeps for the app. If you will not build the app again, the build tools' downloads in `~/Library/Caches/electron` and `~/Library/Caches/electron-builder` can go too.

The project folder is untouched: your keys, the cache and the web app stay as they are. The `desktop` folder inside it holds the app's source code; keep it if you may build the app again. macOS may still list Mixantir (or God's Eye View) under Privacy & Security. That entry does nothing once the app is gone.

## Licences

- The app's own code in this folder follows the project's MIT licence (see `LICENSE` in the project folder).
- Electron and electron-builder are MIT licensed.
- Chromium's licence notices ship inside the app as `LICENSES.chromium.html`, next to Electron's `LICENSE.electron.txt`, in `/Applications/Mixantir.app/Contents/Resources/`.
