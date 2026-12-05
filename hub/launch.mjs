// Starts the two local services: the hub (Docs + AI) and the code server.
import { execFile, spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { DOCS_DIR, HOME, ORIGIN, readJson, ROOT, T3_HOME, T3_PORT, TOKEN, writeJson } from './config.mjs';
import { PATH } from './providers.mjs';

const run = promisify(execFile);
const T3_BIN = join(ROOT, 't3code/apps/server/dist/bin.mjs');
export const T3_ORIGIN = `http://127.0.0.1:${T3_PORT}`;

const answers = url =>
  fetch(url, { signal: AbortSignal.timeout(1500) }).then(
    response => response.ok,
    () => false
  );

async function until(url, child, name) {
  for (let i = 0; i < 240; i++) {
    if (await answers(url)) return;
    if (child.exitCode !== null || child.signalCode !== null) break;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`${name} did not start. See ${join(HOME, `${name}.log`)}`);
}

// Gives every coding agent the AFFiNE document tools.
function connectDocsToCodeAgents() {
  const dir = join(T3_HOME, 'userdata');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'settings.json');
  const settings = readJson(file, {});
  const current = settings.mcpServers?.affine;
  settings.mcpServers = {
    ...settings.mcpServers,
    affine: {
      enabled: current?.enabled ?? true,
      transport: {
        type: 'http',
        url: `${ORIGIN}/mcp`,
        headers: [{ name: 'Authorization', value: `Bearer ${TOKEN}`, sensitive: false }],
      },
    },
  };
  writeJson(file, settings);
}

function start(name, args, env) {
  const log = openSync(join(HOME, `${name}.log`), 'a', 0o600);
  const child = spawn(process.execPath, args, {
    cwd: ROOT,
    env: { ...process.env, PATH, ...env },
    stdio: ['ignore', log, log],
  });
  closeSync(log);
  return child;
}

export async function startServices() {
  if (!existsSync(T3_BIN)) throw new Error('The code server is not built yet. Run: ./inkwell build');
  const children = [];
  const stop = () => children.forEach(child => child.kill('SIGTERM'));
  try {
    if (!(await answers(`${ORIGIN}/inkwell/health`))) {
      const hub = start('hub', [join(ROOT, 'hub/server.mjs')], {});
      children.push(hub);
      await until(`${ORIGIN}/inkwell/health`, hub, 'hub');
    }
    if (!(await answers(T3_ORIGIN))) {
      connectDocsToCodeAgents();
      const code = start(
        'code',
        [T3_BIN, 'serve', '--host', '127.0.0.1', '--port', String(T3_PORT), '--base-dir', T3_HOME, '--no-browser'],
        {
          INKWELL_DOCS_DIR: DOCS_DIR,
          T3CODE_HOME: T3_HOME,
          // This unofficial build should not report usage to upstream.
          T3CODE_TELEMETRY_ENABLED: 'false',
        }
      );
      children.push(code);
      await until(T3_ORIGIN, code, 'code');
    }
  } catch (error) {
    stop();
    throw error;
  }
  return { stop, children };
}

// A one-time link that signs this machine's window into the code server.
export async function pairingUrl() {
  const { stdout } = await run(process.execPath, [
    T3_BIN, 'auth', 'pairing', 'create',
    '--base-dir', T3_HOME,
    '--base-url', T3_ORIGIN,
    '--label', 'Inkwell',
    '--ttl', '10m',
    '--json',
  ]);
  let result;
  try {
    result = JSON.parse(stdout.slice(stdout.indexOf('{')));
  } catch {
    throw new Error('The code server did not return a pairing link.');
  }
  return result.pairUrl ?? result.pairingUrl ?? `${T3_ORIGIN}/pair#token=${result.credential ?? result.token}`;
}
