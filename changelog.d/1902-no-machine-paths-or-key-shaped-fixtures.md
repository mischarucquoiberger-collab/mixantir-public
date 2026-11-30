- The source tree no longer carries a machine's folder names or literals
  shaped like provider keys, ahead of its publication. `scripts/sync-jarvis.mjs`
  now records `source` in `public/jarvis/SNAPSHOT.json` relative to the
  repository root even when the folder lies outside it (with `..` parts), and
  `recordedSourceFolder()` reads a relative value back against the root while
  an absolute value from an older snapshot keeps working; the snapshot's
  `source` now reads `JARVIS/public`. The desktop's lock-target fixture uses a
  neutral host name, and the test fixtures shaped like Google, AWS, OpenAI or
  Slack keys are built from parts at run time, so secret scanners such as
  GitHub's push protection find nothing while every assertion proves what it
  proved. A new guard, `src/tooling/publishedSourceLeaks.test.mjs`, fails when
  the snapshot records an absolute path or one of those files holds a
  key-shaped literal again (local build, #1902).
