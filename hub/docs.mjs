// Markdown mirror of AFFiNE docs, plus the queue of edits waiting for AFFiNE to apply.
// AFFiNE stays the source of truth: the mirror is what agents read, and every
// write goes back through the running AFFiNE window.
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { DOCS_DIR, HOME, readJson, writeJson } from './config.mjs';

const INDEX = join(HOME, 'docs-index.json');
// Only a mirror of AFFiNE: if damaged, start empty and let the window fill it again.
let index = {};
try {
  index = readJson(INDEX, {});
} catch (error) {
  console.error(`[inkwell] rebuilding the document index: ${error.message}`);
}

const key = (workspaceId, docId) => `${workspaceId}:${docId}`;

const slug = text =>
  (text || 'Untitled')
    .normalize('NFKD')
    .replace(/[^\w\- ]+/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .slice(0, 60) || 'Untitled';

const safeId = id => String(id).replace(/[^\w-]/g, '_').slice(0, 64);

function removeFile(entry) {
  if (entry?.path && existsSync(entry.path)) unlinkSync(entry.path);
}

export function syncDoc({ workspaceId, docId, title, markdown, tags, deleted }) {
  if (!workspaceId || !docId) throw new Error('workspaceId and docId are required');
  const id = key(workspaceId, docId);
  const previous = index[id];
  if (deleted) {
    removeFile(previous);
    delete index[id];
    writeJson(INDEX, index);
    return null;
  }
  const path = join(DOCS_DIR, `${slug(title)}--${safeId(docId)}.md`);
  if (previous && previous.path !== path) removeFile(previous);
  writeFileSync(path, `# ${title || 'Untitled'}\n\n${markdown ?? ''}`, { mode: 0o600 });
  index[id] = {
    workspaceId,
    docId,
    title: title || 'Untitled',
    tags: tags ?? [],
    path,
    updatedAt: new Date().toISOString(),
  };
  writeJson(INDEX, index);
  return index[id];
}

// Drops mirrored docs that were deleted while the window was closed.
export function pruneDocs(workspaceId, docIds) {
  const live = new Set(docIds);
  for (const doc of Object.values(index)) {
    if (doc.workspaceId === workspaceId && !live.has(doc.docId)) {
      syncDoc({ workspaceId, docId: doc.docId, deleted: true });
    }
  }
}

export function listDocs(query = '', limit = 50) {
  const needle = query.trim().toLowerCase();
  const all = Object.values(index).sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt)
  );
  if (!needle) return all.slice(0, limit);
  return all
    .filter(
      doc =>
        doc.title.toLowerCase().includes(needle) ||
        readDocFile(doc).toLowerCase().includes(needle)
    )
    .slice(0, limit);
}

function readDocFile(doc) {
  try {
    return readFileSync(doc.path, 'utf8');
  } catch {
    return '';
  }
}

export function findDoc(docId) {
  return Object.values(index).find(doc => doc.docId === docId) ?? null;
}

export function readDoc(docId) {
  const doc = findDoc(docId);
  return doc ? { ...doc, markdown: readDocFile(doc) } : null;
}

// ---- edit queue ----
const listeners = new Set();
const pending = new Map();

export function subscribeOps(send) {
  // Edits are never re-sent: a second window or a reconnect must not apply one twice.
  listeners.add(send);
  return () => listeners.delete(send);
}

export function queueOp(op, timeoutMs = 20_000) {
  if (listeners.size === 0) {
    return Promise.reject(
      new Error('AFFiNE is not open, so the document cannot be changed right now.')
    );
  }
  const id = randomUUID();
  const full = { ...op, id };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('AFFiNE did not confirm the change in time.'));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    // One window applies the change; sending to every window would duplicate it.
    [...listeners].at(-1)(full);
  });
}

export function completeOp({ id, docId, error }) {
  const entry = pending.get(id);
  if (!entry) return;
  pending.delete(id);
  clearTimeout(entry.timer);
  if (error) entry.reject(new Error(error));
  else entry.resolve({ docId });
}
