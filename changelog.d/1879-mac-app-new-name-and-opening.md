- The Mac app is now called Mixantir (based on God's Eye View by Bilawal
  Sidhu, MIT licence): its name, menus, About panel, launcher and error
  texts, macOS permission texts and user agent token (`Mixantir/<version>`).
  Its settings and logs folders follow the new name. On its first start it
  copies the old app's saved settings, scenes, calibrations and window place
  once into its own folder (never caches or cookies) and leaves the old folder
  as it was. Test runs start the app muted and show its windows without
  taking the focus (local build, #1879).
- The Mac app opens with the opening video in its own layer above the app
  window, with no launcher window and no black before the first frame, then
  the loading page with the song while the server and the page start, and
  hands over to the app with a white flash and the keyboard in the app. The
  page is loaded only after the video. Escape or Mixantir → Skip Opening skips
  the video; Mixantir → Opening Video (from the next start; off, the app opens
  on the loading page) and Opening Sound (at once) switch them off, kept in
  `intro-settings.json`. If macOS asks for the project folder, the video
  waits on its first picture until it is answered. A failed start ends the
  opening at once in the error screen; a failed opening falls back to the
  start window, which closes when the page shows. The page gets the
  keyboard at the handoff only when Mixantir's window has it (it never
  jumps in front of another app); during the video the opening's layer
  holds it, for Escape. Help → Restart Server works from the loading page on;
  the opening then fades out with its song (`intro end reason=restart`).
  Help → Open in Browser opens the short loading page. Every
  start logs its timings (`intro shown`, `intro video-done`,
  `intro page-first`, `intro settled`, `intro end`) in `desktop.log`;
  `npm run e2e -- --only intro` checks it in 36 checks; test runs use a
  stand-in keychain. While the video plays, Esc is Skip Opening's key
  equivalent, and the reload and zoom keys do nothing while the opening
  covers the window. The first picture is reported only once it is really
  painted. The app icon is the new mark on a black tile, about four fifths
  of its width, made again whenever its sources change (local build, #1879).
- The Mac app asks macOS for its dark appearance (title bar, menus and
  sheets), since the app is dark everywhere. `intro-settings.json` is written
  with every switch at the first start, and a hand-written file may leave
  out `"version"`. While the opening covers the window, View → Reload, Force
  Reload, Toggle Developer Tools and the zoom items are grey. A held Escape
  counts as one press. A broken opening never shows an empty window: the
  window stays unseen until the opening answers or the start window takes
  over. A build without the opening's video is recognised and starts at the
  logo. Open Link in Browser on a link of the app itself opens the short
  loading page (local build, #1879).
- A settings file of the Mac app that is there but cannot be read is never
  written over: the app runs with the defaults for that start and says so in
  `desktop.log`, and only a missing file is written. After Help → Restart
  Server a failure during the fade no longer brings the start window. The
  opening's own error text is quoted in the log. With `--keep-screen` the
  end-to-end script runs the app's checks without the one that puts the app
  into full screen, for a Mac somebody is working at (local build, #1879).
