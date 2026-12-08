import {readdir} from 'node:fs/promises'
import path, {join, relative} from 'node:path'
import {getIgnoredPrefixes, isIgnored} from './gitignore.js'
import {readSkillMetadata} from './skill-metadata.js'
import type {DiscoveredSkill} from './types.js'

const EXCLUDED_SEGMENTS = new Set(['.git', 'node_modules', '.venv', 'dist', 'build', '.next', '.turbo', 'coverage'])

function hasExcludedSegment(repoPath: string, targetPath: string): boolean {
  return relative(repoPath, targetPath)
    .split(path.sep)
    .some(segment => EXCLUDED_SEGMENTS.has(segment))
}

async function collectSkills(
  repoPath: string,
  currentPath: string,
  skills: DiscoveredSkill[],
  ignoredPrefixes: Set<string>
): Promise<void> {
  const entries = await readdir(currentPath, {withFileTypes: true})

  for (const entry of entries) {
    if (!entry.isDirectory()) continue

    const fullPath = join(currentPath, entry.name)
    if (hasExcludedSegment(repoPath, fullPath)) continue
    if (isIgnored(repoPath, fullPath, ignoredPrefixes)) continue

    const skill = await readSkillMetadata(fullPath, false)
    if (skill) {
      skills.push(skill)
      continue
    }

    await collectSkills(repoPath, fullPath, skills, ignoredPrefixes)
  }
}

export class SkillDiscoveryError extends Error {}

export class AmbiguousStandaloneSourceError extends SkillDiscoveryError {
  constructor(name: string, readonly sourceRepo: string, readonly relativePaths: string[]) {
    super(`multiple source skills match registered name: ${name}`)
  }
}

async function scanSkills(sourceRepo: string) {
  const ignoredPrefixes = await getIgnoredPrefixes(sourceRepo)
  const rootSkill = await readSkillMetadata(sourceRepo, true)
  const nestedSkills: DiscoveredSkill[] = []
  await collectSkills(sourceRepo, sourceRepo, nestedSkills, ignoredPrefixes)
  return {rootSkill, nestedSkills}
}

export async function discoverRegisteredStandaloneSkill(
  sourceRepo: string,
  registeredNames: string[] | undefined,
  sourceSkillPath?: string
): Promise<DiscoveredSkill> {
  if (!Array.isArray(registeredNames) || registeredNames.length !== 1 || !registeredNames[0]) {
    throw new SkillDiscoveryError('standalone install must register exactly one source skill name')
  }

  const [name] = registeredNames
  const {rootSkill, nestedSkills} = await scanSkills(sourceRepo)
  const matches = nestedSkills.filter(skill => skill.name === name)
  if (rootSkill?.name === name) matches.push(rootSkill)
  const relativeSkillPath = (skill: DiscoveredSkill) => relative(sourceRepo, skill.path).split(path.sep).join('/') || '.'
  if (sourceSkillPath !== undefined) {
    const selected = matches.find(skill => relativeSkillPath(skill) === sourceSkillPath)
    if (!selected) throw new SkillDiscoveryError(`registered source skill not found at ${sourceSkillPath}: ${name}`)
    return selected
  }

  if (matches.length === 0) throw new SkillDiscoveryError(`registered source skill not found: ${name}`)
  if (matches.length > 1) throw new AmbiguousStandaloneSourceError(name, sourceRepo, matches.map(relativeSkillPath).sort())
  return matches[0]
}

export async function discoverSkills(sourceRepo: string): Promise<DiscoveredSkill[]> {
  const {rootSkill, nestedSkills} = await scanSkills(sourceRepo)
  let skills = rootSkill ? [rootSkill] : nestedSkills
  const preferredRoot = join(sourceRepo, 'skills')
  const preferred = skills.filter(skill => skill.path.startsWith(`${preferredRoot}${path.sep}`))
  if (preferred.length > 0) skills = preferred

  const topLevelCount = skills.filter(skill => !relative(sourceRepo, skill.path).includes(path.sep)).length
  const nestedCount = skills.length - topLevelCount
  if (topLevelCount > 0 && nestedCount > 0) {
    throw new SkillDiscoveryError('ambiguous discovery: found both top-level and nested skill directories')
  }

  const deduped = [...new Map(skills.map(skill => [skill.path, skill])).values()]
    .sort((a, b) => a.path.localeCompare(b.path))
  if (deduped.length === 0) throw new SkillDiscoveryError('no valid skills discovered')
  return deduped
}

