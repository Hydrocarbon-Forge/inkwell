import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const HOME = process.env.INKWELL_HOME ?? join(homedir(), '.inkwell');
export const PORT = Number(process.env.INKWELL_PORT ?? 4710);
export const T3_PORT = Number(process.env.INKWELL_T3_PORT ?? 4711);
export const ORIGIN = `http://127.0.0.1:${PORT}`;
export const DOCS_DIR = join(HOME, 'docs');
export const T3_HOME = join(HOME, 't3');
export const WEB_DIST =
  process.env.INKWELL_WEB_DIST ??
  join(ROOT, 'affine/packages/frontend/apps/web/dist');

for (const dir of [HOME, DOCS_DIR, T3_HOME, join(HOME, 'sessions')]) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

export function writeJson(file, value) {
  const temp = `${file}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
  renameSync(temp, file);
}

function loadToken() {
  const file = join(HOME, 'token');
  try {
    const saved = readFileSync(file, 'utf8').trim();
    if (/^[0-9a-f]{64}$/.test(saved)) return saved;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const token = randomBytes(32).toString('hex');
  writeFileSync(file, token, { mode: 0o600 });
  return token;
}

export const TOKEN = loadToken();
