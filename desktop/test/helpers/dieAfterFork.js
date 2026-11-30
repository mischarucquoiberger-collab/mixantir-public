// A parent that starts the server child through the supervisor, waits for
// `ready`, prints the child's pid, then kills itself with SIGKILL (T06: the
// server must not outlive the app). Usage:
//   node dieAfterFork.js <childScript> <root> <port>
import os from 'node:os';

import { createServerSupervisor } from '../../src/core/supervisor.js';

const [childScript, root, portText] = process.argv.slice(2);

const supervisor = createServerSupervisor({
  childScript,
  env: { ...process.env },
  cwd: os.homedir(),
});

try {
  const started = await supervisor.start({
    projectRoot: root,
    port: Number(portText),
  });
  process.stdout.write(`${started.pid}\n`, () => {
    process.kill(process.pid, 'SIGKILL');
  });
} catch (error) {
  process.stderr.write(
    `start failed: ${error?.code ?? ''} ${error?.message}\n`,
  );
  process.exit(2);
}
