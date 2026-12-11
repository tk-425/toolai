---
title: Keep Antigravity skill copies separate from symlink targets
author: Trry
date: 2026-12-11
branch: feature/agy-skill-target
id: l-4611a03b
scope: repo
status: active
src: agent
touches:
  - src/lib/adapters/skills.ts
  - src/lib/config/platform-targets.ts
---

## Decided
- Copy project skills for Antigravity to a distinct, explicitly registered directory. The agy 1.5.27 `/skills` probe listed physical native and manifest-registered skills but did not list a workspace directory symlink, so the shared symlink target is not sufficient for that build.

## Tried and ruled out
- Using the existing shared or Gemini paths would put copies and the existing symlinks at the same destination. The legacy native path worked, but does not need the manifest registration the user requested.

## Watch out
- In the code: `src/lib/adapters/antigravity-skills.ts` registers `.antigravity/skills` in project `.agents/skills.json`. An equivalent path is already registered, but a string that merely contains the path is not. Do not replace existing entries and filters.
