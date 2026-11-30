// The owner's talk modules in the app (src/jarvis/snapshot/, written by
// scripts/sync-jarvis.mjs, SPEC 27.2.2): the five entries load under node
// through the generated files, and every name his files import from his
// mirror of the app is exported by the app's own module, so a renamed export
// fails here and not on the page.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseAst } from 'vite';

const SHELL = fileURLToPath(new URL('./snapshot/', import.meta.url));
const REPO = fileURLToPath(new URL('../../', import.meta.url));
const recorded = () =>
  JSON.parse(
    readFileSync(path.join(REPO, 'public', 'jarvis', 'SNAPSHOT.json'), 'utf8'),
  ).files.filter((f) => f.root === 'src/jarvis/snapshot');

test('the five entries resolve through the generated files and give the host its five makers', async () => {
  const entries = {
    'shell/conversation.js': 'mountConversation',
    'shell/gestures.js': 'attachGestures',
    'shell/caption.js': 'mountCaption',
    'shell/presenter.js': 'createPresenter',
    'shell/listen.js': 'createListener',
  };
  for (const [rel, name] of Object.entries(entries)) {
    assert.ok(existsSync(path.join(SHELL, rel)), `${rel} is in the snapshot`);
    const module = await import(pathToFileURL(path.join(SHELL, rel)).href);
    assert.equal(typeof module[name], 'function', `${rel} exports ${name}`);
  }
  // The app runs one copy of its modules: his mirror path is the app's module.
  const mirror = await import(
    pathToFileURL(path.join(SHELL, 'mixantir/src/jarvis/voicePlayer.js')).href
  );
  const own = await import('./voicePlayer.js');
  assert.equal(mirror.createVoicePlayer, own.createVoicePlayer);
});

/** The names a module imports, by the path each import resolves to. */
function importedNames(file) {
  const found = [];
  const ast = parseAst(readFileSync(file, 'utf8'));
  for (const node of ast.body) {
    if (
      node.type !== 'ImportDeclaration' &&
      node.type !== 'ExportNamedDeclaration'
    )
      continue;
    const spec = node.source?.value;
    if (typeof spec !== 'string' || !spec.startsWith('.')) continue;
    const target = path.resolve(path.dirname(file), spec);
    const names = [];
    for (const s of node.specifiers ?? []) {
      if (s.type === 'ImportSpecifier')
        names.push(s.imported.name ?? s.imported.value);
      else if (s.type === 'ImportDefaultSpecifier') names.push('default');
      else if (s.type === 'ExportSpecifier')
        names.push(s.local.name ?? s.local.value);
    }
    found.push({ target, names });
  }
  return found;
}

test("every name his files import from his mirror is exported by the app's own module", async () => {
  const files = recorded();
  assert.ok(files.length > 0, 'the snapshot has its second root');
  const generated = files.filter((f) => f.kind === 'reexport');
  assert.ok(generated.length >= 3, `${generated.length} mirror imports`);
  let checked = 0;
  for (const f of files.filter((x) => x.kind !== 'reexport')) {
    const file = path.join(SHELL, ...f.path.split('/'));
    for (const { target, names } of importedNames(file)) {
      const rel = path.relative(SHELL, target).split(path.sep).join('/');
      const stand = generated.find((g) => g.path === rel);
      if (!stand) continue;
      // The app's own module, not the generated line: the names must be its.
      const app = await import(
        pathToFileURL(path.join(REPO, ...stand.target.split('/'))).href
      );
      for (const name of names) {
        assert.ok(
          name in app,
          `${f.path} imports ${name} from ${rel}, which ${stand.target} does not export`,
        );
        checked += 1;
      }
    }
  }
  assert.ok(checked >= 8, `${checked} names checked`);
});
