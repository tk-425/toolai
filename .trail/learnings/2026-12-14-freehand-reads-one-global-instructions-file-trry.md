---
title: Freehand reads one global instructions file
author: Trry
date: 2026-12-14
branch: feature/freehand-global-targets
id: l-7282a9cf
scope: repo
status: active
src: agent
touches:
  - README.md
  - src/lib/adapters/agents.ts
  - src/lib/config/platform-targets.ts
  - src/lib/config/toolai-config.ts
  - test/agents-adapter.test.ts
  - test/platform-targets.test.ts
---

## Decided
- Treat Freehand as a normal global Skill directory, but as a single-file Agent destination. Its global loader reads only `AGENTS.md` directly under its own home, so offer the target only for that file on its own. Reusing symlink handling also preserves any real personal instructions file.

## Tried and ruled out
- Deriving `~/.freehand/agents` from the Platform base would make toolai report a successful link in a directory Freehand does not read. Confirmed against the installed readers using a disposable HOME, without starting a model session.

## Watch out
- In the code: `src/lib/config/platform-targets.ts` maps a single-file Agent target; `src/lib/adapters/agents.ts` must use the same item-to-destination rule for linked markers, target visibility, and apply. `~/.freehand/skills` uses normal directory links.
