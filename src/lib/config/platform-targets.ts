import path from 'node:path'
import type {Operation, Scope} from '../link/types.js'
import {getConfiguredPlatforms, type ToolaiPlatformConfig} from './toolai-config.js'

export interface PlatformTargetEntry {
  label: string
  path: string
  resolvedPath: string
  agentFile?: string
  delivery?: 'antigravity-copy'
}

export const ANTIGRAVITY_SKILLS_PATH = '.antigravity/skills'

const PROJECT_PLATFORM_ROOTS = new Map([
  ['Claude Code', '.claude'],
  ['Codex', '.codex'],
  ['Gemini', '.gemini'],
  ['Cursor', '.cursor'],
  ['Agents', '.agents'],
  ['OpenCode', '.opencode'],
  ['Qwen', '.qwen'],
  ['Grok', '.grok'],
  ['Pi', '.pi'],
  ['OMP', '.omp']
])

export async function buildPlatformTargets(
  scope: Scope,
  kind: 'skills' | 'agents',
  platforms: ToolaiPlatformConfig[],
  _projectRootExists?: (path: string) => Promise<boolean>,
  cwd = process.cwd(),
  operation: Operation = 'add'
): Promise<PlatformTargetEntry[]> {
  const suffix = kind === 'skills' ? 'skills' : 'agents'

  if (scope === 'project') {
    const projectRoot = path.resolve(cwd)
    const targets: PlatformTargetEntry[] = [...PROJECT_PLATFORM_ROOTS.entries()].map(([label, root]) => ({
      label,
      path: `${root}/${suffix}`,
      resolvedPath: path.join(projectRoot, root, suffix)
    }))
    if (kind === 'skills') {
      targets.push({
        label: 'Antigravity (agy)',
        path: ANTIGRAVITY_SKILLS_PATH,
        resolvedPath: path.join(projectRoot, ANTIGRAVITY_SKILLS_PATH),
        delivery: 'antigravity-copy'
      })
    }
    return targets
  }

  return platforms.map(platform => {
    const agentFile = kind === 'agents' ? platform.agentFile : undefined
    const targetPath = `${platform.base}/${agentFile ?? suffix}`
    return {
      label: platform.label,
      path: targetPath,
      resolvedPath: targetPath,
      ...(agentFile ? {agentFile} : {})
    }
  })
}

export async function getSkillTargets(scope: Scope, operation: Operation): Promise<PlatformTargetEntry[]> {
  return buildPlatformTargets(scope, 'skills', await getConfiguredPlatforms(), undefined, process.cwd(), operation)
}

export async function getAgentTargets(scope: Scope): Promise<PlatformTargetEntry[]> {
  return buildPlatformTargets(scope, 'agents', await getConfiguredPlatforms())
}
