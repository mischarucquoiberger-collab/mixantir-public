// Web contents that stay on their own page (the launch overlay, SPEC 6): the
// shared handlers in session.js ask here first, so that such a page can
// neither leave nor hand an address to the default browser (the shared
// navigation guard opens every outside http, https and mailto address it
// denies). A WeakSet, so a closed contents is forgotten by itself. No
// Electron import: src/shell/intro.js fills it and is tested without
// Electron.

const pinned = new WeakSet();

/** Marks `contents` as pinned to its page. */
export function pinContents(contents) {
  if (contents && typeof contents === 'object') pinned.add(contents);
}

/** True when `contents` was pinned (the launch overlay). */
export function isPinnedContents(contents) {
  return Boolean(
    contents && typeof contents === 'object' && pinned.has(contents),
  );
}
