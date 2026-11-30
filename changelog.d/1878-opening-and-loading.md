- Open with the owner's film: the opening video plays first (Escape skips
  it), its title card becomes the logo through an invisible cross-fade, and a
  loading page lights the logo in white and red as the app really loads,
  rising evenly to a peak when the app is ready, with the song, until the app
  appears through a flash of white light opening from the name; the
  first-run card then fades in with the keyboard on its main button. The
  app's heavy start waits for the end of the video, and the video starts only
  when it can play without stutter. Reloads and links that carry a view
  (share links, stories and the Stories landing too) show a short loading
  page; media keys and Escape silence the song; nothing under the opening
  can be pressed; narrow windows keep the whole name; automated checks and
  embedded views start as before (`?intro=0` turns the opening off,
  `?intro=full` plays it again).
  The built page loads the 3D engine's script deferred, so its first picture
  no longer waits for it. See `docs/INTRO.md` (#1878).
- In a window up to 720 px wide the side panels no longer rewrite their own
  classes on every frame, so the globe stops redrawing once it has loaded
  (it used to draw at the display's rate for as long as the page was open)
  (#1878).
