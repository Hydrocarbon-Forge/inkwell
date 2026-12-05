// Inkwell hub: serves the AFFiNE web app, answers its AI requests with your
// chosen AI, and exposes the documents to coding agents over MCP.
import { timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { pipeline } from 'node:stream';

import { ORIGIN, PORT, TOKEN, WEB_DIST } from './config.mjs';
import { completeOp, listDocs, pruneDocs, subscribeOps, syncDoc } from './docs.mjs';
import { handleMcp } from './mcp.mjs';
import { listProjects } from './projects.mjs';
import { buildRequest } from './prompts.mjs';
import { generate } from './providers.mjs';
import * as sessions from './sessions.mjs';

const MAX_BODY = 8 * 1024 * 1024;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
};

const sameSecret = value => {
  const a = Buffer.from(value ?? '');
  const b = Buffer.from(TOKEN);
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
};

const cookieOk = req =>
  sameSecret(/(?:^|;\s*)inkwell=([^;]+)/.exec(req.headers.cookie ?? '')?.[1]);
const bearerOk = req => sameSecret(req.headers.authorization?.replace(/^Bearer /, ''));

function json(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value ?? null));
}

async function body(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) {
    throw Object.assign(new Error('Expected JSON'), { status: 415 });
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error('Request too large'), { status: 413 });
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function openStream(res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-store',
    connection: 'keep-alive',
  });
  return (event, data) => {
    if (res.writableEnded) return;
    res.write(`event: ${event}\n${String(data).split('\n').map(l => `data: ${l}`).join('\n')}\n\n`);
  };
}

async function streamAnswer(req, res, sessionId, params) {
  const session = sessions.get(sessionId);
  const send = openStream(res);
  // Mind maps and slides use AFFiNE's "action" endpoint, which expects bare text.
  const plain = params.get('endpoint') === 'action';
  const abort = new AbortController();
  res.on('close', () => abort.abort());
  try {
    if (!session) throw new Error('Unknown chat session');
    const messageId = params.get('messageId');
    let message = session.messages.find(m => m.id === messageId);
    if (params.get('retry') === 'true' || !message) {
      if (session.messages.at(-1)?.role === 'assistant') session.messages.pop();
      message = session.messages.findLast(m => m.role === 'user');
    }
    if (!message) throw new Error('Nothing to answer yet');
    if (/^(Generate image|image\.filter|Upscale|Remove background|Convert to sticker)/.test(session.promptName)) {
      throw new Error('Image generation is not supported by the connected AI.');
    }

    const parts = [];
    let answer = '';
    for await (const part of generate({ ...buildRequest(session, message), signal: abort.signal })) {
      parts.push(part);
      if (part.type === 'text-delta') answer += part.textDelta;
      if (!plain) send('message', JSON.stringify(part));
      else if (part.type === 'text-delta') send('message', part.textDelta);
    }
    sessions.addMessage(session, { role: 'assistant', content: answer, streamObjects: parts });
    // The editor treats an error event without data as a normal end of stream.
    res.end();
  } catch (error) {
    if (abort.signal.aborted) return;
    console.error('[inkwell] generation failed:', error.message);
    // Shown inside the answer so the reason is visible wherever the action ran.
    const textDelta = `\n\n**AI error:** ${error.message}`;
    send('message', plain ? textDelta : JSON.stringify({ type: 'text-delta', textDelta }));
    res.end();
  }
}

const API = {
  'POST sessions/create': input => sessions.create(input),
  'POST sessions/get': ({ sessionId }) => sessions.get(sessionId),
  'POST sessions/list': input => sessions.list(input),
  'POST sessions/update': input => sessions.update(input).sessionId,
  'POST sessions/fork': input => sessions.fork(input).sessionId,
  'POST sessions/cleanup': ({ sessionIds }) => (sessions.remove(sessionIds), sessionIds),
  'POST sessions/message': ({ sessionId, content, params, attachments }) => {
    const session = sessions.get(sessionId);
    if (!session) throw new Error('Unknown chat session');
    return sessions.addMessage(session, {
      role: 'user',
      content: content ?? '',
      params,
      attachments: attachments ?? [],
    }).id;
  },
  'POST docs/sync': ({ docs }) => (docs.forEach(syncDoc), true),
  'POST docs/prune': ({ workspaceId, docIds }) => (pruneDocs(workspaceId, docIds), true),
  'POST docs/ack': input => (completeOp(input), true),
  'GET docs': (_, query) => listDocs(query.get('query') ?? '', 30),
  'GET projects': () => listProjects(),
};

function serveIndex(res, file) {
  const html = readFileSync(file, 'utf8').replace(
    '<head>',
    '<head><meta name="inkwell" content="1">'
  );
  res.writeHead(200, {
    'content-type': MIME['.html'],
    'cache-control': 'no-store',
    'x-frame-options': 'DENY',
  });
  res.end(html);
}

function serveStatic(res, pathname) {
  const relative = normalize(decodeURIComponent(pathname)).replace(/^[/\\]+/, '');
  const file = join(WEB_DIST, relative);
  if (file !== WEB_DIST && !file.startsWith(WEB_DIST + sep)) return json(res, 403, null);
  if (relative && existsSync(file) && statSync(file).isFile() && extname(file) !== '.html') {
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
    return pipeline(createReadStream(file), res, () => {});
  }
  const index = join(WEB_DIST, 'index.html');
  if (!existsSync(index)) {
    res.writeHead(503, { 'content-type': 'text/plain' });
    return res.end('AFFiNE web is not built yet. Run: ./inkwell build');
  }
  return serveIndex(res, index);
}

async function handle(req, res) {
  // Reject DNS rebinding and cross-site requests before anything else.
  const { host, origin } = req.headers;
  if (host !== `127.0.0.1:${PORT}` && host !== `localhost:${PORT}`) return json(res, 403, { error: 'Bad host' });
  if (origin && origin !== `http://${host}`) return json(res, 403, { error: 'Bad origin' });
  const url = new URL(req.url, ORIGIN);
  const { pathname } = url;

  if (pathname === '/mcp') {
    if (!bearerOk(req)) return json(res, 401, { error: 'Unauthorized' });
    if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
    const input = await body(req);
    const replies = (await Promise.all([input].flat().map(handleMcp))).filter(Boolean);
    if (!replies.length) return res.writeHead(202).end();
    return json(res, 200, Array.isArray(input) ? replies : replies[0]);
  }

  if (pathname === '/inkwell/health') return json(res, 200, { ok: true });

  if (pathname.startsWith('/inkwell/api/')) {
    if (!cookieOk(req) && !bearerOk(req)) return json(res, 401, { error: 'Unauthorized' });
    const route = pathname.slice('/inkwell/api/'.length);
    const stream = /^chat\/([\w-]+)$/.exec(route);
    if (stream) return streamAnswer(req, res, stream[1], url.searchParams);
    if (route === 'ops') {
      const send = openStream(res);
      const stop = subscribeOps(op => send('op', JSON.stringify(op)));
      const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
      return res.on('close', () => {
        clearInterval(ping);
        stop();
      });
    }
    const handler = API[`${req.method} ${route}`];
    if (!handler) return json(res, 404, { error: 'Not found' });
    const input = req.method === 'POST' ? await body(req) : {};
    return json(res, 200, await handler(input, url.searchParams));
  }

  // There is no AFFiNE cloud server here; say so instead of answering with the app page.
  if (req.method !== 'GET' || pathname.startsWith('/api/') || pathname === '/graphql') {
    return json(res, 404, { error: 'Not found' });
  }
  // The sign-in cookie is handed out only to someone who already has the key, so
  // loading the page alone gives another local user or program nothing.
  if (url.searchParams.has('key')) {
    if (!sameSecret(url.searchParams.get('key'))) return json(res, 401, { error: 'Wrong key' });
    url.searchParams.delete('key');
    res.writeHead(303, {
      location: url.pathname.replace(/^\/+/, '/') + url.search,
      'set-cookie': `inkwell=${TOKEN}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`,
    });
    return res.end();
  }
  return serveStatic(res, pathname);
}

createServer((req, res) => {
  handle(req, res).catch(error => {
    console.error('[inkwell]', error.message);
    if (!res.headersSent) json(res, error.status ?? 400, { error: error.message });
    else res.end();
  });
}).listen(PORT, '127.0.0.1', () => console.log(`Inkwell hub on ${ORIGIN}`));
