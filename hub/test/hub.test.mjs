import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const home = mkdtempSync(join(tmpdir(), 'inkwell-test-'));
const port = 4700 + (process.pid % 200);
const origin = `http://127.0.0.1:${port}`;
let hub;
let token;

const api = (route, body, headers = {}) =>
  fetch(`${origin}/inkwell/api/${route}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const mcp = async (method, params) => {
  const response = await fetch(`${origin}/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  return (await response.json()).result;
};

// A stand-in `claude` that answers with the arguments it was given.
const bin = join(home, 'bin');
mkdirSync(bin);
writeFileSync(
  join(bin, 'claude'),
  `#!/usr/bin/env node
const model = process.argv[process.argv.indexOf('--model') + 1];
console.log(JSON.stringify({ type: 'result', result: 'hello from ' + model }));
`,
  { mode: 0o755 }
);

before(async () => {
  hub = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url))], {
    env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, INKWELL_HOME: home, INKWELL_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise(resolve => hub.stdout.once('data', resolve));
  token = readFileSync(join(home, 'token'), 'utf8');
});

after(() => {
  hub.kill();
  rmSync(home, { recursive: true, force: true });
});

test('the API needs the token', async () => {
  assert.equal((await fetch(`${origin}/inkwell/api/docs`)).status, 401);
  assert.equal((await fetch(`${origin}/mcp`, { method: 'POST' })).status, 401);
});

test('cross-origin and rebound hosts are refused', async () => {
  assert.equal((await api('docs', undefined, { origin: 'http://127.0.0.1:1' })).status, 403);
  const status = await new Promise(resolve =>
    request({ port, host: '127.0.0.1', path: '/inkwell/health', headers: { host: 'evil.test' } }, res =>
      resolve(res.statusCode)
    ).end()
  );
  assert.equal(status, 403);
});

test('the cookie is only given for the right key', async () => {
  const page = await fetch(`${origin}/`);
  assert.equal(page.headers.get('set-cookie'), null);
  assert.equal((await fetch(`${origin}/?key=nope`)).status, 401);
  const signed = await fetch(`${origin}/?key=${token}`, { redirect: 'manual' });
  assert.equal(signed.status, 303);
  assert.equal(signed.headers.get('location'), '/');
  assert.match(signed.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
});

test('mirrored docs are readable over MCP and prunable', async () => {
  await api('docs/sync', { docs: [{ workspaceId: 'w', docId: 'd1', title: 'Plan', markdown: 'ship it' }] });
  const found = await mcp('tools/call', { name: 'list_documents', arguments: { query: 'ship' } });
  assert.match(found.content[0].text, /"docId": "d1"/);
  const read = await mcp('tools/call', { name: 'read_document', arguments: { docId: 'd1' } });
  assert.equal(read.content[0].text, '# Plan\n\nship it');
  await api('docs/prune', { workspaceId: 'w', docIds: ['other'] });
  assert.deepEqual(await (await api('docs')).json(), []);
});

test('edits fail clearly when AFFiNE is not open', async () => {
  const result = await mcp('tools/call', { name: 'create_document', arguments: { title: 'x', markdown: 'y' } });
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /not open/);
});

test('Docs chat runs on the model chosen in Code', async () => {
  mkdirSync(join(home, 't3/userdata'), { recursive: true });
  writeFileSync(
    join(home, 't3/userdata/settings.json'),
    JSON.stringify({ defaultModelSelection: { instanceId: 'claudeAgent', model: 'some-model' } })
  );
  const session = await (await api('sessions/create', { workspaceId: 'w', promptName: 'Chat With AFFiNE AI' })).json();
  await api('sessions/message', { sessionId: session.sessionId, content: 'hi' });
  const stream = await (await api(`chat/${session.sessionId}`)).text();
  assert.match(stream, /hello from some-model/);

  const saved = await (await api('sessions/get', { sessionId: session.sessionId })).json();
  assert.deepEqual(saved.messages.map(m => m.role), ['user', 'assistant']);
});

test('stray output from the AI tool is skipped', async () => {
  const original = readFileSync(join(bin, 'claude'), 'utf8');
  writeFileSync(join(bin, 'claude'), original.replace('console.log(JSON', "console.log('{not json');\nconsole.log(JSON"));
  const session = await (await api('sessions/create', { workspaceId: 'w2', promptName: 'Chat With AFFiNE AI' })).json();
  await api('sessions/message', { sessionId: session.sessionId, content: 'hi' });
  const stream = await (await api(`chat/${session.sessionId}`)).text();
  writeFileSync(join(bin, 'claude'), original);
  assert.match(stream, /hello from/);
  assert.doesNotMatch(stream, /AI error/);
});

test('a bad request body is a 400', async () => {
  const response = await fetch(`${origin}/inkwell/api/docs/sync`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: '{nope',
  });
  assert.equal(response.status, 400);
});

test('a damaged key or chat file neither opens the door nor stops the start', async () => {
  const broken = mkdtempSync(join(tmpdir(), 'inkwell-broken-'));
  mkdirSync(join(broken, 'sessions'));
  writeFileSync(join(broken, 'token'), '');
  writeFileSync(join(broken, 'sessions/bad.json'), '{half');
  writeFileSync(join(broken, 'docs-index.json'), '{half');
  const other = spawn(process.execPath, [fileURLToPath(new URL('../server.mjs', import.meta.url))], {
    env: { ...process.env, INKWELL_HOME: broken, INKWELL_PORT: String(port + 200) },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  try {
    await new Promise((resolve, reject) => {
      other.stdout.once('data', resolve);
      other.once('exit', () => reject(new Error('did not start')));
    });
    const url = `http://127.0.0.1:${port + 200}/inkwell/api/docs`;
    assert.equal((await fetch(url)).status, 401);
    assert.match(readFileSync(join(broken, 'token'), 'utf8'), /^[0-9a-f]{64}$/);
  } finally {
    other.kill();
    rmSync(broken, { recursive: true, force: true });
  }
});

test('provider choice follows what is enabled in Code', async () => {
  process.env.INKWELL_HOME = home;
  const { pickProvider } = await import('../providers.mjs');
  assert.equal(pickProvider({}).driver, 'claudeAgent');
  assert.equal(pickProvider({ providerInstances: { claudeAgent: { enabled: false } } }).driver, 'codex');
  assert.deepEqual(
    pickProvider({
      providerInstances: { work: { driver: 'codex' } },
      defaultModelSelection: { instanceId: 'work', model: 'm' },
    }),
    { driver: 'codex', model: 'm' }
  );
  assert.throws(() => pickProvider({ defaultModelSelection: { instanceId: 'opencode', model: 'x' } }), /cannot use opencode/);
});
