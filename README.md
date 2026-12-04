<h1 align="center">Inkwell</h1>

<p align="center"><b>Your notes and your coding agents, in one Mac window.</b><br>
Unofficial · built on <a href="https://github.com/toeverything/AFFiNE">AFFiNE</a> and <a href="https://github.com/pingdotgg/t3code">T3 Code</a> · local first, no account</p>

<p align="center">
<a href="https://github.com/Hydrocarbon-Forge/inkwell/releases/latest"><img alt="release" src="https://img.shields.io/github/v/release/Hydrocarbon-Forge/inkwell?color=2ea44f"></a>
<a href="LICENSE"><img alt="license: MIT" src="https://img.shields.io/badge/license-MIT-blue"></a>
<img alt="platform: macOS" src="https://img.shields.io/badge/macOS-Apple%20silicon-000000?logo=apple&logoColor=white">
<img alt="build from source" src="https://img.shields.io/badge/install-build_from_source-orange">
</p>
<p align="center">
<img alt="Claude Code" src="https://img.shields.io/badge/Claude_Code-ready-D97757">
<img alt="MCP" src="https://img.shields.io/badge/MCP-server-6F42C1">
<img alt="Electron" src="https://img.shields.io/badge/Electron-app-47848F?logo=electron&logoColor=white">
<img alt="JavaScript" src="https://img.shields.io/badge/JavaScript-hub-F7DF1E?logo=javascript&logoColor=black">
</p>
<p align="center">
<a href="https://github.com/Hydrocarbon-Forge/inkwell/stargazers"><img alt="stars" src="https://img.shields.io/github/stars/Hydrocarbon-Forge/inkwell?style=social"></a>
<a href="https://github.com/Hydrocarbon-Forge/inkwell/forks"><img alt="forks" src="https://img.shields.io/github/forks/Hydrocarbon-Forge/inkwell?style=social"></a>
<a href="https://github.com/Hydrocarbon-Forge/inkwell/issues"><img alt="issues" src="https://img.shields.io/github/issues/Hydrocarbon-Forge/inkwell"></a>
<a href="https://github.com/Hydrocarbon-Forge/inkwell/commits"><img alt="last commit" src="https://img.shields.io/github/last-commit/Hydrocarbon-Forge/inkwell"></a>
</p>

<p align="center"><img alt="Inkwell: the Docs tab" src="docs/docs.jpg" width="820"></p>

---

## Why

Your plans live in a notes app. Your code lives in an agent window. Each one is blind to
the other. Inkwell puts them side by side and lets them read each other.

| | |
| --- | --- |
| **Docs** `⌘⌥1` | AFFiNE with a local workspace: no login, no sample content, no cloud prompts. |
| **Code** `⌘⌥2` | T3 Code: Claude Code and other agents, threads, diffs and git. |

## What connects them

- **`@` your notes in Code.** Type `@` and a document title to attach it to a task.
- **Agents can read and write your notes** through an MCP server: list, read, create, append.
- **Docs AI runs on your own agent.** Chat and "Ask AI" use the Claude, Codex or Cursor you
  set up in Code. No extra API bill from this app.
- **Docs AI can read your code.** Ask about a project you added in Code. It cannot change it.

## Install

Needs macOS on Apple silicon, Node 24 or newer, `git`, `brew install node@22`, and the
[Claude Code](https://claude.com/claude-code) CLI signed in.

```bash
git clone https://github.com/Hydrocarbon-Forge/inkwell.git
```

```bash
cd inkwell && ./inkwell build
```

```bash
./inkwell open
```

The first build downloads AFFiNE and T3 Code at pinned versions and takes a while.
The app is installed to `~/Applications` and runs from your clone, so keep the folder.

## How it works

```mermaid
flowchart LR
  subgraph window [Inkwell window]
    D[Docs · AFFiNE]
    C[Code · T3 Code]
  end
  H((local hub))
  A[Your agent CLI]
  D <-->|AI chat, doc mirror| H
  C <-->|MCP: notes tools| H
  H --> A
  C --> A
```

This repository holds only the glue: a small local service (`hub/`), the window
(`desktop/`) and two patches (`patches/`). AFFiNE and T3 Code are **not** copied here;
the build fetches them from their own repositories at the commits in
[`UPSTREAM.txt`](UPSTREAM.txt) and applies the patches. To try a newer upstream, change the
commit there and rebuild; if a patch no longer applies, it says so.

## Your data

- Notes are stored in the app's own storage on your Mac. There is **no sync or backup**,
  so export what you cannot lose.
- `~/.inkwell/` holds a Markdown copy of your notes (what agents read), AI chats and the
  Code tab's database.
- Services listen on `127.0.0.1` only (ports 4710 and 4711) and need a local key.
- What you send to AI goes to the provider of the agent you chose.

## Limits

- Early release, tested on one Mac.
- No AFFiNE cloud: no accounts, sync or collaboration. AFFiNE's server AI is a licensed
  feature and is neither used nor unlocked.
- Docs must be open for an agent to change a note.
- No image generation or image attachments in Docs AI.
- The Codex and Cursor adapters for Docs are untested.
- The Code tab still shows its upstream name and branding.
- Meant for your own use with your own AI accounts, within their terms.

## Tests

```bash
node --test hub/test/hub.test.mjs
```

## Credits and licence

Inkwell is an **unofficial** project. It is not affiliated with, endorsed by or maintained
by TOEVERYTHING (AFFiNE) or T3 Tools (T3 Code). Their names and trademarks belong to them.

The code in this repository is [MIT](LICENSE). The patches modify MIT-licensed parts of
[AFFiNE](https://github.com/toeverything/AFFiNE/blob/canary/LICENSE-MIT) and
[T3 Code](https://github.com/pingdotgg/t3code/blob/main/LICENSE); see [NOTICE](NOTICE).
Building downloads their full repositories, including parts under other terms (such as
AFFiNE's Enterprise Edition server), which stay under their own licences.
