// Chat history for the AFFiNE AI panel, in the same shape AFFiNE's own server returns.
import { randomUUID } from 'node:crypto';
import { readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

import { HOME, readJson, writeJson } from './config.mjs';

const DIR = join(HOME, 'sessions');
const fileOf = id => {
  if (!/^[\w-]+$/.test(id)) throw new Error('Bad session id');
  return join(DIR, `${id}.json`);
};

const sessions = new Map();
for (const name of readdirSync(DIR)) {
  if (!name.endsWith('.json')) continue;
  try {
    const session = readJson(join(DIR, name), null);
    if (session) sessions.set(session.sessionId, session);
  } catch (error) {
    console.error(`[inkwell] skipped damaged chat ${name}: ${error.message}`);
  }
}

const now = () => new Date().toISOString();

export function save(session) {
  session.updatedAt = now();
  sessions.set(session.sessionId, session);
  writeJson(fileOf(session.sessionId), session);
  return session;
}

export const get = id => sessions.get(id) ?? null;

export function list({ workspaceId, docId, sessionId, action, pinned, fork, limit, offset = 0 }) {
  let result = [...sessions.values()]
    .filter(s => s.workspaceId === workspaceId)
    .filter(s => !sessionId || s.sessionId === sessionId)
    .filter(s => !docId || s.docId === docId)
    .filter(s => action === undefined || !!s.action === action)
    .filter(s => pinned === undefined || s.pinned === pinned)
    .filter(s => fork !== false || !s.parentSessionId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  result = result.slice(offset, limit ? offset + limit : undefined);
  return result;
}

export function create({ workspaceId, docId = null, promptName, pinned = false, reuseLatestChat }) {
  if (reuseLatestChat) {
    const latest = list({ workspaceId, docId: docId ?? undefined }).find(
      s => s.promptName === promptName && s.docId === docId
    );
    if (latest) return latest;
  }
  if (pinned) unpinOthers(workspaceId);
  return save({
    sessionId: randomUUID(),
    workspaceId,
    docId,
    parentSessionId: null,
    promptName,
    action: promptName === 'Chat With AFFiNE AI' ? null : promptName,
    pinned: !!pinned,
    title: null,
    messages: [],
    createdAt: now(),
  });
}

function unpinOthers(workspaceId) {
  for (const session of sessions.values()) {
    if (session.workspaceId === workspaceId && session.pinned) save({ ...session, pinned: false });
  }
}

export function update({ sessionId, docId, pinned, promptName }) {
  const session = get(sessionId);
  if (!session) throw new Error('Unknown session');
  if (pinned) unpinOthers(session.workspaceId);
  return save({
    ...get(sessionId),
    ...(docId !== undefined ? { docId } : {}),
    ...(pinned !== undefined ? { pinned } : {}),
    ...(promptName ? { promptName } : {}),
  });
}

export function fork({ sessionId, latestMessageId, docId }) {
  const source = get(sessionId);
  if (!source) throw new Error('Unknown session');
  const end = source.messages.findIndex(m => m.id === latestMessageId);
  return save({
    ...source,
    sessionId: randomUUID(),
    parentSessionId: sessionId,
    docId: docId ?? source.docId,
    pinned: false,
    messages: source.messages.slice(0, end < 0 ? undefined : end + 1),
    createdAt: now(),
  });
}

export function remove(ids) {
  for (const id of ids) {
    if (!sessions.delete(id)) continue;
    unlinkSync(fileOf(id));
  }
}

export function addMessage(session, message) {
  const full = {
    id: randomUUID(),
    content: '',
    attachments: [],
    scopeSnapshot: null,
    streamObjects: [],
    createdAt: now(),
    ...message,
  };
  // The caller may hold an older copy: the chat can be changed or deleted meanwhile.
  const current = sessions.get(session.sessionId);
  if (!current) return full;
  current.messages.push(full);
  if (!current.title && full.role === 'user' && full.content) {
    current.title = full.content.slice(0, 60);
  }
  save(current);
  return full;
}
