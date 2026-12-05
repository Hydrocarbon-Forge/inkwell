// Runs Docs AI on whatever is set up in the Code tab. Each adapter yields AFFiNE
// "stream objects": text-delta, reasoning, tool-call and tool-result.
import { spawn } from 'node:child_process';
import { accessSync, constants, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { createInterface } from 'node:readline';

import { HOME, ORIGIN, readJson, T3_HOME, TOKEN, writeJson } from './config.mjs';

const CODE_SETTINGS = join(T3_HOME, 'userdata/settings.json');
const SANDBOX = join(HOME, 'sandbox');
const MCP_CONFIG = join(HOME, 'claude-mcp.json');
mkdirSync(SANDBOX, { recursive: true });
writeJson(MCP_CONFIG, {
  mcpServers: {
    inkwell: {
      type: 'http',
      url: `${ORIGIN}/mcp`,
      headers: { Authorization: `Bearer ${TOKEN}` },
    },
  },
});

// Apps opened from Finder get a minimal PATH.
export const PATH = [
  ...(process.env.PATH ?? '').split(delimiter),
  join(homedir(), '.local/bin'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
].join(delimiter);

function which(name) {
  for (const dir of PATH.split(delimiter)) {
    const file = join(dir, name);
    try {
      accessSync(file, constants.X_OK);
      return file;
    } catch {
      // not here
    }
  }
  return null;
}

// Code's driver names that Docs can run, in the order tried when no default is set.
const SUPPORTED = { claudeAgent: 'Claude', codex: 'Codex', cursor: 'Cursor' };

// Follows Code's default model, else the first of those providers left enabled.
export function pickProvider(settings) {
  const instances = settings.providerInstances ?? {};
  const driverOf = id => instances[id]?.driver ?? id;
  const enabled = id => instances[id]?.enabled !== false;

  const chosen = settings.defaultModelSelection;
  if (chosen && enabled(chosen.instanceId)) {
    const driver = driverOf(chosen.instanceId);
    if (!SUPPORTED[driver]) {
      throw new Error(
        `Docs cannot use ${driver} yet. In the Code tab, set the default model to Claude, Codex or Cursor.`
      );
    }
    // Cursor's command line names models differently, so it keeps its own default.
    return { driver, model: driver === 'cursor' ? '' : chosen.model };
  }
  const driver = Object.keys(SUPPORTED).find(enabled);
  if (!driver) throw new Error('Turn on a provider in the Code tab: Settings, then Providers.');
  return { driver, model: '' };
}

// ---- adapters ----

async function* jsonLines(bin, args, { input, cwd, signal }) {
  const path = which(bin);
  if (!path) throw new Error(`${bin} is not installed. Set up a provider in the Code tab.`);
  const env = { ...process.env, PATH };
  // A hub started from inside an agent session must not hand that session down.
  for (const name of Object.keys(env)) {
    if (name === 'CLAUDECODE' || name.startsWith('CLAUDE_CODE_')) delete env[name];
  }
  const child = spawn(path, args, { cwd, env, signal, stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  let failure;
  child.stderr.on('data', chunk => (stderr = (stderr + chunk).slice(-2000)));
  child.on('error', error => (failure = error));
  child.stdin.on('error', () => {});
  const closed = new Promise(resolve => child.on('close', resolve));
  child.stdin.end(input ?? '');
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      if (!line.startsWith('{')) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue; // a log line that only looks like JSON
      }
      yield event;
    }
    const code = await closed;
    if (failure) throw failure;
    if (code !== 0) throw new Error(stderr.trim() || `${bin} exited with code ${code}`);
  } finally {
    if (child.exitCode === null) child.kill('SIGTERM');
  }
}

async function* claudeCode(connection, { system, prompt, agentic, projectDirs, signal }) {
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--no-session-persistence',
    // No user hooks, plugins or permission rules: this run gets only what is listed here.
    '--setting-sources', '',
    '--strict-mcp-config',
    '--system-prompt', system,
    // Read tools reach only the --add-dir folders; writes go through the inkwell tools.
    '--tools', agentic ? 'Read,Grep,Glob' : '',
  ];
  if (agentic) {
    args.push('--mcp-config', MCP_CONFIG, '--allowedTools', 'mcp__inkwell');
    if (projectDirs.length) args.push('--add-dir', ...projectDirs);
  }
  if (connection.model) args.push('--model', connection.model);

  let streamed = false;
  const calls = new Map();
  for await (const event of jsonLines('claude', args, { input: prompt, cwd: SANDBOX, signal })) {
    if (event.type === 'stream_event') {
      const delta = event.event?.delta;
      if (delta?.type === 'text_delta') {
        streamed = true;
        yield { type: 'text-delta', textDelta: delta.text };
      } else if (delta?.type === 'thinking_delta' && delta.thinking) {
        yield { type: 'reasoning', textDelta: delta.thinking };
      }
    } else if (event.type === 'assistant' || event.type === 'user') {
      for (const block of [event.message?.content ?? []].flat()) {
        if (block.type === 'tool_use') {
          const call = { toolCallId: block.id, toolName: block.name.replace(/^mcp__inkwell__/, ''), args: block.input ?? {} };
          calls.set(block.id, call);
          yield { type: 'tool-call', ...call };
        } else if (block.type === 'tool_result' && calls.has(block.tool_use_id)) {
          yield { type: 'tool-result', ...calls.get(block.tool_use_id), result: block.content };
        }
      }
    } else if (event.type === 'result') {
      if (event.is_error) throw new Error(event.result || event.subtype || 'Claude Code failed');
      if (!streamed && event.result) yield { type: 'text-delta', textDelta: event.result };
    }
  }
}

async function* codex(connection, { system, prompt, signal }) {
  const args = ['exec', '--json', '--skip-git-repo-check', '--sandbox', 'read-only'];
  if (connection.model) args.push('--model', connection.model);
  args.push('-');
  const input = `${system}\n\n${prompt}`;
  for await (const event of jsonLines('codex', args, { input, cwd: SANDBOX, signal })) {
    if (event.type === 'item.completed' && event.item?.type === 'agent_message') {
      yield { type: 'text-delta', textDelta: event.item.text };
    } else if (event.type === 'turn.failed') {
      throw new Error(event.error?.message ?? 'Codex failed');
    }
  }
}

async function* cursor(connection, { system, prompt, signal }) {
  const args = ['-p', '--output-format', 'stream-json', '--mode', 'ask'];
  if (connection.model) args.push('--model', connection.model);
  const input = `${system}\n\n${prompt}`;
  let seen = false;
  for await (const event of jsonLines('cursor-agent', args, { input, cwd: SANDBOX, signal })) {
    if (event.type === 'assistant') {
      for (const block of event.message?.content ?? []) {
        if (block.type === 'text') {
          seen = true;
          yield { type: 'text-delta', textDelta: block.text };
        }
      }
    } else if (event.type === 'result') {
      if (event.is_error) throw new Error(event.result || 'Cursor failed');
      if (!seen && event.result) yield { type: 'text-delta', textDelta: event.result };
    }
  }
}

const ADAPTERS = { claudeAgent: claudeCode, codex, cursor };

export function generate(request) {
  const provider = pickProvider(readJson(CODE_SETTINGS, {}));
  return ADAPTERS[provider.driver](provider, request);
}
