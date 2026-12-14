# toolai

Interactive CLI for managing AI coding agent skills and agents across multiple tools.

## What it does

AI coding agents (Claude Code, Gemini CLI, Cursor, Codex, etc.) each store skills and agents in their own directories. `toolai` lets you:

- **Link** skills/agents from your configured centralized store into agent directories via symlinks, or copy project skills for Antigravity
- **Centralize** skills from source repos into the shared store, with bundle and prefix support

Instead of manually copying or symlinking files per-agent, you get an interactive multi-select flow that handles everything.

## Prerequisites

- Node.js >= 18
- pnpm
- Run `toolai init` before using link or configured centralize flows
- Source repos with skills (for centralize commands)

## Installation

```bash
pnpm install
pnpm build
pnpm add -g .
```

After linking, the `toolai` command is available globally.

## Commands

### Platform model

`toolai` treats platforms in two groups:

- **Built-in platforms** — Claude Code, Codex, Gemini, Cursor, Agents, OpenCode, Qwen, Grok, Pi, OMP, and Freehand
- **Custom global platforms** — user-managed entries stored in `~/.toolai/config.yaml`

Scope rules:
- **Project scope** uses the built-in project targets (Freehand is Global only)
- **Global scope** uses built-in platforms plus any configured custom global platforms
- **Custom platforms are global-only** and do not participate in project scope

### `toolai init`

Bootstrap `~/.toolai/config.yaml` interactively.

It asks for:
1. central skills location
2. central agents location
3. bundled source-repo root for `toolai centralize skills` when using `Configured repos`
4. optional additional bundled source-repo roots (existing entries are preserved in order)
5. optional custom global platforms to add on top of the built-in defaults

If `toolai` is already initialized, it warns and asks whether you want to update the configuration.

Custom platform labels and base paths are validated during init:
- blank values are rejected and re-prompted
- duplicate custom labels warn before replacement

Built-in platforms remain managed by the CLI defaults:
- Claude Code
- Codex
- Gemini
- Cursor
- Agents
- OpenCode
- Qwen
- Grok
- Pi
- OMP
- Freehand (Global only)

Custom global platforms are stored in `~/.toolai/config.yaml` and layered on top of those defaults.

Example:

```bash
toolai init
```

### `toolai config platforms list`

List configured custom global platforms stored in `~/.toolai/config.yaml`.

This command does not list built-in defaults.

Example:

```bash
toolai config platforms list
```

### `toolai config platforms add`

Add a custom global platform without rerunning full `toolai init`.

The command prompts for:
- platform label
- platform base path

Blank values are rejected. If the label already exists in custom config, `toolai` warns before replacement.

Example:

```bash
toolai config platforms add
```

### `toolai config platforms remove`

Remove a configured custom global platform.

This command only removes custom global entries. Built-in defaults are not removable through this flow.

Example:

```bash
toolai config platforms remove
```

### `toolai link skills`

Interactively manage skill symlinks between your configured central skills location and agent skill directories.

Flow:
1. **Scope** — project or global
2. **Operation** — add or remove
3. **Select items** — checkbox selection with `space` to toggle, `enter` to confirm. Bundles appear as single rows (e.g., `expo (bundle)`)
4. **Select targets** — choose which agent directories to link or copy into

Project symlink targets: `.claude/skills`, `.codex/skills`, `.gemini/skills`, `.cursor/skills`, `.agents/skills`, `.opencode/skills`, `.qwen/skills`, `.grok/skills`, `.pi/skills`, `.omp/skills`.

**Antigravity (agy)** is a Project-only target (`Add` and `Remove`). On Add, it copies the selected skill folders into `.antigravity/skills` and registers that path in `.agents/skills.json` (creating the manifest if needed, or appending the entry without changing existing entries; if the manifest is invalid, Antigravity is skipped and other selected targets still run). Copies are snapshots: Add does not overwrite them. On Remove, it deletes only verified skill copy directories (real directories containing `SKILL.md`) under `.antigravity/skills` and leaves `.agents/skills.json` untouched.

Project scope is anchored to the directory where you run `toolai`. The built-in project target set is always shown, even before those platform folders exist, and targets are displayed relative to that current project directory (for example `.agents/skills`).
If no items are available, or everything is already linked in `add` mode, the flow exits with a message instead of opening an empty checkbox prompt.
Long item and target lists show a count plus arrow-key guidance when more entries are available than fit in the initial viewport.

Global targets come from the merged platform config:
- built-in defaults from the CLI
- plus any custom global platforms stored in `~/.toolai/config.yaml`

Choose **Freehand** in Global scope to link skills into `~/.freehand/skills/`.

Custom platforms are not available in project scope.

### `toolai link agents`

Same interactive flow as `link skills`, but for agent `.md` files between your configured central agents location and agent directories.

Most targets mirror the skill targets (`.claude/agents`, `.codex/agents`, `.grok/agents`, etc.).
Freehand reads one global instructions file instead of an `agents/` directory. Select only `AGENTS.md` from your central agents store, then choose **Freehand** in Global scope to link it to `~/.freehand/AGENTS.md`. Add does not overwrite a regular file, and Remove only offers Freehand when that path is a symlink. These are Freehand’s default paths; toolai does not follow `FREEHAND_HOME` overrides.
Like `link skills`, the flow exits early with a message when there are no selectable items for the chosen scope and operation.
Project-scope agent targets are also anchored to the directory where you run `toolai`, and the full built-in target set is available even before those folders exist on disk.
Long lists also show arrow-key guidance when the prompt is scrollable.

Project scope uses built-in platforms only. Global scope includes configured custom global platforms.

### `toolai centralize skills`

Publish skills from source repos into your configured central skills store.

`toolai` now owns the centralize runtime:
- shared config lives at `~/.toolai/config.yaml`
- publish, refresh, and install listing run natively in the CLI

`Configured repos` searches every ordered repo root stored under `centralize.skills-dirs`; duplicate repositories are listed once in lexicographic order. Re-running `toolai init` preserves existing roots and only appends another after confirmation. Existing one-entry configurations remain compatible.

Example:

```bash
toolai centralize skills
```

Long interactive selection lists in this flow show a count plus arrow-key guidance when more choices are available off-screen.

Four modes:

**Add new** — walks through:
1. Choose source repo (from configured repos or custom path)
2. Repo inspection (detects root-only, nested, or mixed layouts)
3. Bundle naming (auto or custom, when repo has multiple skills)
4. Prefix selection (suggested default, custom, or none)
5. Conflict detection (warns about existing paths)
6. Dry-run preview
7. Publish with post-publish verification

**Update existing** — walks through:
1. Fetch once per distinct resolved source path, even when the cached tracking branch matches the local checkout. Report failed checks separately.
2. Select an install whose source is confirmed behind its upstream. The picker shows the resolved source paths.
3. Confirm the pull before previewing added, removed, and updated skills.
4. Confirm the install update and verify the centralized copy.

**Refresh from local source** — use this after pulling the source repo yourself, or to sync uncommitted changes already on disk. Select a registered install, review the added, removed, and updated skills, then confirm to apply and verify the refresh. This option does not check upstream, fetch, or pull.

**Remove existing** — walks through:
1. Select a removable target (a whole bundle, a standalone Skill, or a single Skill inside a bundle)
2. Preview exactly what will be deleted and which Manifest entries will be pruned
3. Confirm removal
4. Delete the planned footprint and prune the matching Manifest entries

Removal is permanent — the preview plus confirmation is the only guard. Removing the last Skill inside a bundle also removes the now-empty bundle.

Bundle refreshes prune removed source skills from both the bundle directory and their top-level alias symlinks, but only for members owned by that install.

### `toolai security status`

Show skills with pending or flagged scan status. Displays entries from `~/.toolai/skill-scan.json` where status is `pending` or `flagged`.

If the manifest does not exist, it reads the skills directory from ~/.toolai/config.yaml, computes hashes for all installed skills, and sets them to `pending`.

Example:

```bash
toolai security status
```

Output:

```
[pending] anthropic — last updated 2026-05-16T01:18:50.186Z
[flagged] claude-setup — last updated 2026-05-16T01:18:50.193Z

3 pending, 1 flagged
```

### Incremental security workflow

The manifest enables fast, focused security reviews. Run this in your AI coding agent:

---
**Prompt to paste into your AI coding agent:**

```
Read ~/.toolai/skill-scan.json, find all skills where status is "pending", and inspect each one thoroughly — SKILL.md, scripts, package.json, and any supporting files. Check for suspicious patterns (pipe-to-shell, unauthorized installs, data exfiltration, prompt injection, rule hijacking, suspicious dependencies). Return findings as JSON for human review. Do not update the manifest yourself.
```

---

Your agent will:
1. Read `~/.toolai/skill-scan.json`
2. Find all skills with `status: pending`
3. Inspect each skill's full directory — SKILL.md, scripts, package.json, and all supporting files
4. Analyze for suspicious patterns (pipe-to-shell, unauthorized installs, data exfiltration, prompt injection markers, rule hijacking, suspicious dependencies)
5. Return findings for human review

You then update `~/.toolai/skill-scan.json` with `status: clean`, `flagged`, or `review` for each skill.

## Development

```bash
pnpm install       # install dependencies
pnpm dev           # run via tsx (no build needed)
pnpm build         # compile TypeScript to dist/
pnpm test          # run vitest
```

## Project structure

```
src/
├── commands/
│   ├── config/platforms/     # toolai config platforms {list,add,remove}
│   ├── link/skills.ts        # toolai link skills
│   ├── link/agents.ts        # toolai link agents
│   ├── centralize/skills.ts  # toolai centralize skills
│   ├── security/status.ts     # toolai security status
│   └── init.ts               # toolai init
└── lib/
    ├── security/              # skill manifest and hash computation
    ├── adapters/             # skill & agent discovery/apply logic
    ├── centralize/           # inspect, naming, native engine, prompts, output
    ├── config/                # toolai config parsing, platform prompts, targets
    ├── fs/                    # symlink ops, path helpers
    └── link/                  # shared link engine, prompts, theme
```

## Graceful cancellation

Pressing `Ctrl+C` at any prompt exits cleanly with a goodbye message — no stack traces.
