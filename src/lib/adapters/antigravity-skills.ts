import {randomUUID} from 'node:crypto'
import {cp, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, writeFile} from 'node:fs/promises'
import path from 'node:path'
import {ANTIGRAVITY_SKILLS_PATH} from '../config/platform-targets.js'

function errno(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException).code === code
}

async function pathInfo(candidate: string) {
  try {
    return await lstat(candidate)
  } catch (error) {
    if (errno(error, 'ENOENT') || errno(error, 'ENOTDIR')) return undefined
    throw error
  }
}

async function realDirectory(candidate: string, create = false): Promise<void> {
  if (create) {
    try {
      await mkdir(candidate)
    } catch (error) {
      if (!errno(error, 'EEXIST')) throw error
    }
  }
  const info = await pathInfo(candidate)
  if (info && !info.isDirectory()) throw new Error(`Expected a real directory: ${candidate}`)
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasPath(value: unknown): value is {path: string} {
  return isObject(value) && typeof value.path === 'string' && value.path.length > 0
}

async function readRegistration(project: string) {
  const directory = path.join(project, '.agents')
  const manifest = path.join(directory, 'skills.json')
  await realDirectory(directory)
  const info = await pathInfo(manifest)
  if (!info) return {directory, manifest, entries: [], config: {}, registered: false}
  if (!info.isFile()) throw new Error(`Expected a regular file: ${manifest}`)

  const original = await readFile(manifest, 'utf8')
  let config: unknown
  try {
    config = JSON.parse(original)
  } catch {
    throw new Error(`Invalid JSON: ${manifest}`)
  }
  if (!isObject(config) || (config.entries !== undefined &&
    (!Array.isArray(config.entries) || !config.entries.every(hasPath)))) {
    throw new Error(`Invalid skill entries: ${manifest}`)
  }
  const entries = config.entries ?? []
  const target = path.resolve(project, ANTIGRAVITY_SKILLS_PATH)
  const registered = entries.some(entry => path.resolve(project, entry.path) === target)
  return {directory, manifest, entries, config, registered, original, mode: info.mode & 0o777}
}

export async function hasAntigravityRegistration(project: string): Promise<boolean> {
  return readRegistration(project).then(result => result.registered, () => false)
}

export async function registerAntigravitySkills(project: string): Promise<void> {
  const state = await readRegistration(project)
  if (state.registered) return
  const updated = `${JSON.stringify({
    ...state.config,
    entries: [...state.entries, {path: ANTIGRAVITY_SKILLS_PATH}]
  }, null, 2)}\n`
  if (state.original === undefined) {
    await realDirectory(state.directory, true)
    await writeFile(state.manifest, updated, {flag: 'wx'})
    return
  }

  const stage = path.join(state.directory, `.skills-${randomUUID()}.json`)
  await writeFile(stage, updated, {flag: 'wx', mode: state.mode})
  try {
    if (await readFile(state.manifest, 'utf8') !== state.original) {
      throw new Error(`Manifest changed while registering Antigravity: ${state.manifest}`)
    }
    await rename(stage, state.manifest)
  } catch (error) {
    await rm(stage)
    throw error
  }
}

export async function isAntigravitySkillCopy(target: string): Promise<boolean> {
  return Boolean((await pathInfo(target))?.isDirectory() &&
    (await pathInfo(path.join(target, 'SKILL.md')))?.isFile())
}

export async function copyAntigravitySkill(source: string, target: string): Promise<'created' | 'skipped'> {
  const root = path.dirname(target)
  await realDirectory(path.dirname(root))
  await realDirectory(root)
  if (await isAntigravitySkillCopy(target)) return 'skipped'
  if (await pathInfo(target)) throw new Error(`Refusing to overwrite: ${target}`)
  const sourceDirectory = await realpath(source)
  if (!await isAntigravitySkillCopy(sourceDirectory)) throw new Error(`Expected a skill directory with SKILL.md: ${source}`)

  await realDirectory(path.dirname(root), true)
  await realDirectory(root, true)
  const stage = await mkdtemp(path.join(root, '.toolai-copy-'))
  let reserved = false
  try {
    await cp(sourceDirectory, stage, {recursive: true, verbatimSymlinks: true})
    await mkdir(target)
    reserved = true
    await rename(stage, target)
    return 'created'
  } catch (error) {
    await rm(stage, {recursive: true})
    if (reserved) await rmdir(target)
    throw error
  }
}

export async function removeAntigravitySkill(target: string): Promise<boolean> {
  const root = path.dirname(target)
  await realDirectory(path.dirname(root))
  await realDirectory(root)
  if (!await isAntigravitySkillCopy(target)) return false
  await rm(target, {recursive: true})
  return true
}
