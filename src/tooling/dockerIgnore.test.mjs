// The Docker image is built from the project folder (Dockerfile: COPY . .).
// The opening's media (a commercial song, a large video) must stay out of
// it wherever a copy lies: the Mac app's build keeps its own copies in
// desktop/generated and in the built app under desktop/release, which an
// image built from the folder took along before these lines. Docker's
// patterns without **/ match only at the top of the build folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const lines = readFileSync(
  new URL('../../.dockerignore', import.meta.url),
  'utf8',
)
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith('#'));

test('.dockerignore keeps the Mac app build and its media copies out of the image', () => {
  for (const pattern of [
    'desktop/generated',
    'desktop/release',
    'desktop/node_modules',
    '**/intro/media/*.mp4',
    '**/intro/media/*.mp3',
    'VIDS',
  ])
    assert.ok(lines.includes(pattern), pattern);
});

test('.dockerignore still keeps keys, local state and the owner-only folders out', () => {
  for (const pattern of [
    '.env',
    '.env.*',
    '!.env.example',
    'node_modules',
    '.git',
    'output',
  ])
    assert.ok(lines.includes(pattern), pattern);
});
