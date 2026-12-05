// Projects known to the code side, read straight from its database (read-only).
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { T3_HOME } from './config.mjs';

let DatabaseSync;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  DatabaseSync = null;
}

const CANDIDATES = ['userdata/statev2.sqlite', 'userdata/state.sqlite', 'dev/state.sqlite'];

export function listProjects() {
  if (!DatabaseSync) return [];
  for (const relative of CANDIDATES) {
    const file = join(T3_HOME, relative);
    if (!existsSync(file)) continue;
    let db;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%project%'")
        .all()
        .map(row => row.name);
      for (const table of tables) {
        const columns = db.prepare(`PRAGMA table_info("${table}")`).all().map(c => c.name);
        const root = columns.find(c => c === 'workspace_root');
        if (!root || !columns.includes('title')) continue;
        const live = columns.includes('deleted_at') ? 'WHERE deleted_at IS NULL' : '';
        const rows = db.prepare(`SELECT title, ${root} AS path FROM "${table}" ${live}`).all();
        return rows.filter(row => row.path && existsSync(row.path));
      }
    } catch (error) {
      console.error(`[inkwell] could not read code projects: ${error.message}`);
    } finally {
      db?.close();
    }
  }
  return [];
}
