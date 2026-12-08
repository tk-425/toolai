import {cp, lstat, mkdir, readFile, readdir, readlink, rename, rm, symlink, writeFile} from 'node:fs/promises'
import path, {basename, join, relative} from 'node:path'
import {getConfiguredSkillsRoot} from '../config/toolai-config.js'
import {resolvePath, safeReaddir} from '../fs/path-helpers.js'
import {removeSymlinkOnly} from '../fs/symlinks.js'
import {SkillManifest, getSkillManifestPath} from '../security/index.js'
import type {CentralizedInstall, RemovalPlan, RemovalSummary, RemovalTarget, StandaloneSourceChoice} from './types.js'
import {discoverRegisteredStandaloneSkill, discoverSkills, SkillDiscoveryError} from './discovery.js'
import {inspectRepo} from './inspect.js'
import {readSkillMetadata} from './skill-metadata.js'
import {directoriesDiffer} from './verify.js'

export interface PublishPreview {
  mode: 'multi-skill-bundle-with-symlinks' | 'single-skill-direct-install'
  dryRun: boolean
  bundleName: string
  prefix: string
  discoveredSkills: string[]
  installedSkills: string[]
  contentChangedSkills: string[]
  publishedTo: string
}

interface EngineOptions {
  centralRoot?: string
}

interface PublishRuntimeOptions extends EngineOptions {
  modeHint?: PublishPreview['mode']
  standaloneRefresh?: {registeredNames: string[] | undefined; installedName: string; sourceSkillPath?: string; rememberChoice?: boolean}
}

interface StoredInstallConfig {
  version?: number
  mode?: PublishPreview['mode']
  installType?: PublishPreview['mode']
  sourceRepo: string
  bundleName: string
  prefix: string
  discoveredSkills?: string[]
  installedSkills?: string[]
  sourceSkillPath?: string
}

function getStoredSourceSkillNames(config: StoredInstallConfig): string[] {
  if (config.discoveredSkills?.length) return config.discoveredSkills
  const prefix = normalizePrefix(config.prefix)
  return (config.installedSkills ?? []).map(skill => prefix && skill.startsWith(prefix) ? skill.slice(prefix.length) : skill)
}

function candidateMatchesStoredInstallIdentity(candidateDiscoveredSkills: string[], config: StoredInstallConfig): boolean {
  const expectedDiscoveredSkills = getStoredSourceSkillNames(config)

  if (
    expectedDiscoveredSkills.length > 0
    && !(expectedDiscoveredSkills.length === candidateDiscoveredSkills.length
      && expectedDiscoveredSkills.every((value, index) => value === candidateDiscoveredSkills[index]))
  ) {
    return false
  }

  const expectedInstalledSkills = config.installedSkills ?? []
  if (expectedInstalledSkills.length === 0) return true

  const normalizedPrefix = normalizePrefix(config.prefix)
  const candidateInstalledSkills = candidateDiscoveredSkills.map(skill => prefixedName(normalizedPrefix, skill))
  return expectedInstalledSkills.length === candidateInstalledSkills.length
    && expectedInstalledSkills.every((value, index) => value === candidateInstalledSkills[index])
}

async function listAncestorCandidates(startPath: string): Promise<string[]> {
  const candidates: string[] = []
  let current = resolvePath(startPath)

  while (true) {
    const info = await pathInfo(current)
    if (info?.isDirectory()) candidates.push(current)

    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }

  return candidates
}

async function listNestedRecoveryCandidates(candidateRoot: string): Promise<string[]> {
  const inspection = await inspectRepo(candidateRoot).catch(() => null)
  if (!inspection) return []

  const nestedCandidates = inspection.nestedSkills
    .map(skill => skill.path)
    .sort((a, b) => {
      const depthA = path.relative(candidateRoot, a).split(path.sep).length
      const depthB = path.relative(candidateRoot, b).split(path.sep).length
      return depthA - depthB || a.localeCompare(b)
    })

  return [...new Set(nestedCandidates)]
}

async function getCentralRoot(options?: EngineOptions): Promise<string> {
  return resolvePath(options?.centralRoot ?? await getConfiguredSkillsRoot())
}

function normalizePrefix(prefix?: string): string {
  if (!prefix) return ''
  return prefix.endsWith('-') ? prefix : `${prefix}-`
}

function prefixedName(prefix: string, name: string): string {
  if (!prefix) return name
  return name.startsWith(prefix) ? name : `${prefix}${name}`
}

let _manifest: SkillManifest | null = null

function getManifest(): SkillManifest {
  if (!_manifest) {
    _manifest = new SkillManifest(resolvePath(getSkillManifestPath()))
  }
  return _manifest
}

async function pathInfo(candidate: string) {
  try {
    return await lstat(candidate)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

async function copyDirAtomic(src: string, dest: string): Promise<void> {
  const destDir = path.dirname(dest)
  const stage = join(destDir, `.tmp-${basename(dest)}-${process.pid}-${Date.now()}`)
  await mkdir(destDir, {recursive: true})
  await rm(stage, {recursive: true, force: true})
  await cp(src, stage, {recursive: true})
  await rm(dest, {recursive: true, force: true})
  await rename(stage, dest)
}

async function rewriteFrontmatterName(skillMdPath: string, newName: string): Promise<void> {
  const contents = await readFile(skillMdPath, 'utf8')
  const lines = contents.split('\n')
  let inFrontmatter = false
  let replaced = false
  const nextLines = lines.map(line => {
    if (line === '---') {
      inFrontmatter = !inFrontmatter
      return line
    }
    if (inFrontmatter && line.startsWith('name:')) {
      replaced = true
      return `name: ${newName}`
    }
    return line
  })

  if (replaced) {
    await writeFile(skillMdPath, nextLines.join('\n'), 'utf8')
  }
}

function buildConfigPayload(input: {
  mode: PublishPreview['mode']
  sourceRepo: string
  bundleName: string
  prefix: string
  discoveredSkills: string[]
  installedSkills: string[]
  sourceSkillPath?: string
}): StoredInstallConfig & {publishedAt: string} {
  return {
    version: 1,
    mode: input.mode,
    sourceRepo: input.sourceRepo,
    bundleName: input.bundleName,
    prefix: input.prefix,
    publishedAt: new Date().toISOString(),
    discoveredSkills: input.discoveredSkills,
    installedSkills: input.installedSkills,
    sourceSkillPath: input.sourceSkillPath
  }
}

async function writeInstallConfig(configPath: string, payload: ReturnType<typeof buildConfigPayload>) {
  await mkdir(path.dirname(configPath), {recursive: true})
  await writeFile(configPath, JSON.stringify(payload, null, 2), 'utf8')
}

async function readStoredInstallConfig(installRoot: string): Promise<StoredInstallConfig> {
  const contents = await readFile(join(installRoot, '.centralize-config.json'), 'utf8')
  return JSON.parse(contents) as StoredInstallConfig
}

export async function resolveCentralizedSourceRepo(installedRoot: string): Promise<string> {
  const resolvedInstallRoot = resolvePath(installedRoot)
  const config = await readStoredInstallConfig(resolvedInstallRoot)
  const directSourceRepo = resolvePath(config.sourceRepo)
  const directInfo = await pathInfo(directSourceRepo)

  if (directInfo?.isDirectory()) {
    return directSourceRepo
  }
  if ((config.mode ?? config.installType) === 'single-skill-direct-install' && config.sourceSkillPath !== undefined) {
    throw new SkillDiscoveryError(`registered source repo not found: ${directSourceRepo}`)
  }

  const ancestorCandidates = await listAncestorCandidates(directSourceRepo)
  for (const candidate of ancestorCandidates) {
    if (candidate === directSourceRepo) continue

    let sawRecoverableCandidate = false

    const discovered = await discoverSkills(candidate).catch(() => null)
    if (discovered) {
      sawRecoverableCandidate = true
      const candidateDiscoveredSkills = discovered.map(skill => skill.name)

      if (candidateMatchesStoredInstallIdentity(candidateDiscoveredSkills, config)) {
        return candidate
      }
    }

    const nestedCandidates = await listNestedRecoveryCandidates(candidate)
    for (const nestedCandidate of nestedCandidates) {
      const nestedDiscovered = await discoverSkills(nestedCandidate).catch(() => null)
      if (!nestedDiscovered) continue

      sawRecoverableCandidate = true
      const nestedDiscoveredSkills = nestedDiscovered.map(skill => skill.name)
      if (candidateMatchesStoredInstallIdentity(nestedDiscoveredSkills, config)) {
        return nestedCandidate
      }
    }

    if (sawRecoverableCandidate) {
      throw new Error('could not resolve centralized source repo from stored install identity')
    }
  }

  throw new Error('could not resolve centralized source repo from stored install identity')
}

async function removeOwnedBundleAliases(input: {
  centralRoot: string
  bundleDir: string
  bundleName: string
  previousInstalledSkills: string[]
  nextInstalledSkills: string[]
}) {
  const removed = input.previousInstalledSkills.filter(skill => !input.nextInstalledSkills.includes(skill))

  for (const installedName of removed) {
    await rm(join(input.bundleDir, installedName), {recursive: true, force: true})

    const aliasPath = join(input.centralRoot, installedName)
    const info = await pathInfo(aliasPath)
    if (!info?.isSymbolicLink()) {
      await getManifest().removeSkill(installedName)
      continue
    }

    const linkTarget = await readlink(aliasPath)
    const isOwnedAlias = linkTarget === `${input.bundleName}/${installedName}`
    if (isOwnedAlias) {
      await rm(aliasPath, {force: true})
    }
    await getManifest().removeSkill(installedName)
  }
}

export async function listPresentSkillNames(centralRoot: string): Promise<Set<string>> {
  const entries = (await safeReaddir(centralRoot)).filter(entry =>
    !entry.name.startsWith('.') && (entry.isDirectory() || entry.isSymbolicLink())
  )
  const names = new Set<string>()
  const presentEntries = new Map<string, string | null>()

  for (const entry of entries) {
    const entryPath = join(centralRoot, entry.name)
    const skill = await readSkillMetadata(entryPath, false)
    if (!skill) continue
    names.add(skill.name)
    presentEntries.set(entry.name, entry.isSymbolicLink() ? await readlink(entryPath) : null)
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const installRoot = join(centralRoot, entry.name)
    if (!(await pathInfo(join(installRoot, '.centralize-config.json')))?.isFile()) continue

    const config = await readStoredInstallConfig(installRoot).catch(error => {
      if (error instanceof SyntaxError) return null
      throw error
    })
    if (!config || !Array.isArray(config.installedSkills) || config.installedSkills.some(name => typeof name !== 'string')) continue
    if (config.discoveredSkills != null && !Array.isArray(config.discoveredSkills)) continue
    if (config.prefix != null && typeof config.prefix !== 'string') continue
    const mode = config.mode ?? config.installType
    if (mode !== 'single-skill-direct-install' && mode !== 'multi-skill-bundle-with-symlinks') continue
    const sourceNames = getStoredSourceSkillNames(config)

    for (const [index, installedName] of config.installedSkills.entries()) {
      const sourceName = sourceNames[index]
      if (typeof sourceName !== 'string' || !sourceName || !presentEntries.has(installedName)) continue
      const owned = mode === 'single-skill-direct-install'
        ? installedName === entry.name
        : presentEntries.get(installedName) === `${entry.name}/${installedName}`
      if (owned) names.add(sourceName)
    }
  }

  return names
}

export async function listCentralizedInstalls(options?: EngineOptions): Promise<CentralizedInstall[]> {
  const centralRoot = await getCentralRoot(options)
  const entries = await readdir(centralRoot, {withFileTypes: true}).catch(() => [])
  const installs: CentralizedInstall[] = []

  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const installRoot = join(centralRoot, entry.name)
    const configPath = join(installRoot, '.centralize-config.json')
    const info = await pathInfo(configPath)
    if (!info?.isFile()) continue

    const parsed = await readStoredInstallConfig(installRoot)
    const mode = parsed.mode ?? parsed.installType
    if (!mode) continue

    installs.push({
      kind: mode === 'multi-skill-bundle-with-symlinks' ? 'bundle' : 'standalone',
      mode,
      name: basename(installRoot),
      prefix: parsed.prefix ?? '',
      sourceRepo: parsed.sourceRepo,
      installedRoot: installRoot
    })
  }

  return installs.sort((a, b) => a.name.localeCompare(b.name))
}

export async function publishSkills(
  sourceRepo: string,
  bundleName?: string,
  prefix?: string,
  dryRun = false,
  options?: PublishRuntimeOptions
): Promise<PublishPreview> {
  const resolvedRepo = resolvePath(sourceRepo)
  const centralRoot = await getCentralRoot(options)
  const normalizedPrefix = normalizePrefix(prefix)
  const standaloneRefresh = options?.standaloneRefresh
  const discovered = standaloneRefresh
    ? [await discoverRegisteredStandaloneSkill(resolvedRepo, standaloneRefresh.registeredNames, standaloneRefresh.sourceSkillPath)]
    : await discoverSkills(resolvedRepo)
  const discoveredDirs = discovered.map(skill => skill.path)
  const discoveredSkills = discovered.map(skill => skill.name)
  const installedSkills = standaloneRefresh
    ? [standaloneRefresh.installedName]
    : discoveredSkills.map(skill => prefixedName(normalizedPrefix, skill))
  const resolvedBundleName = bundleName || basename(resolvedRepo)

  const shouldUseSingleSkillMode = discoveredSkills.length === 1 && options?.modeHint !== 'multi-skill-bundle-with-symlinks'

  if (shouldUseSingleSkillMode) {
    const targetDir = join(centralRoot, installedSkills[0])
    const targetInfo = await pathInfo(targetDir)
    if (targetInfo?.isSymbolicLink()) throw new Error(`conflicting target paths exist: ${targetDir}`)
    if (targetInfo && !targetInfo.isDirectory()) throw new Error(`conflicting target paths exist: ${targetDir}`)
    const contentChangedSkills = await directoriesDiffer(discoveredDirs[0], targetDir) ? [installedSkills[0]] : []

    if (!dryRun) {
      const bindingOnly = standaloneRefresh?.rememberChoice && contentChangedSkills.length === 0
      if (!bindingOnly) {
        await copyDirAtomic(discoveredDirs[0], targetDir)
        if (normalizedPrefix) await rewriteFrontmatterName(join(targetDir, 'SKILL.md'), installedSkills[0])
      }
      await writeInstallConfig(join(targetDir, '.centralize-config.json'), buildConfigPayload({
        mode: 'single-skill-direct-install',
        sourceRepo: resolvedRepo,
        bundleName: resolvedBundleName,
        prefix: normalizedPrefix,
        discoveredSkills,
        installedSkills,
        sourceSkillPath: standaloneRefresh?.sourceSkillPath
      }))
      if (!bindingOnly) {
        const manifest = getManifest()
        for (const installedName of installedSkills) {
          const hash = await manifest.computeHash(targetDir)
          await manifest.addOrUpdateSkill(installedName, hash, new Date().toISOString(), targetDir)
        }
      }
    }

    return {
      mode: 'single-skill-direct-install',
      dryRun,
      bundleName: resolvedBundleName,
      prefix: normalizedPrefix,
      discoveredSkills,
      installedSkills,
      contentChangedSkills,
      publishedTo: targetDir
    }
  }

  const bundleDir = join(centralRoot, resolvedBundleName)
  const previousConfig = await pathInfo(join(bundleDir, '.centralize-config.json'))
    ? await readStoredInstallConfig(bundleDir)
    : undefined

  for (const installedName of installedSkills) {
    const aliasPath = join(centralRoot, installedName)
    const info = await pathInfo(aliasPath)
    if (info && !info.isSymbolicLink()) throw new Error(`conflicting target paths exist: ${aliasPath}`)
  }

  const changedFlags = await Promise.all(
    discoveredDirs.map(async (discoveredDir, index) =>
      directoriesDiffer(discoveredDir, join(bundleDir, installedSkills[index]))
    )
  )
  const contentChangedSkills = installedSkills.filter((_, index) => changedFlags[index])

  if (!dryRun) {
    if (previousConfig?.installedSkills) {
      await removeOwnedBundleAliases({
        centralRoot,
        bundleDir,
        bundleName: resolvedBundleName,
        previousInstalledSkills: previousConfig.installedSkills,
        nextInstalledSkills: []
      })
    }
    await rm(bundleDir, {recursive: true, force: true})
    await mkdir(bundleDir, {recursive: true})
  }

  for (let index = 0; index < discoveredDirs.length; index++) {
    const discoveredDir = discoveredDirs[index]
    const installedName = installedSkills[index]
    const bundledTarget = join(bundleDir, installedName)
    const aliasPath = join(centralRoot, installedName)
    const relTarget = `${resolvedBundleName}/${installedName}`

    if (!dryRun) {
      await copyDirAtomic(discoveredDir, bundledTarget)
      if (normalizedPrefix) await rewriteFrontmatterName(join(bundledTarget, 'SKILL.md'), installedName)
      await rm(aliasPath, {force: true})
      await symlink(relTarget, aliasPath)
    }
  }

  if (!dryRun) {
    await writeInstallConfig(join(bundleDir, '.centralize-config.json'), buildConfigPayload({
      mode: 'multi-skill-bundle-with-symlinks',
      sourceRepo: resolvedRepo,
      bundleName: resolvedBundleName,
      prefix: normalizedPrefix,
      discoveredSkills,
      installedSkills
    }))
    const manifest = getManifest()
    for (const installedName of installedSkills) {
      const hash = await manifest.computeHash(join(bundleDir, installedName))
      await manifest.addOrUpdateSkill(installedName, hash, new Date().toISOString())
    }
  }

  return {
    mode: 'multi-skill-bundle-with-symlinks',
    dryRun,
    bundleName: resolvedBundleName,
    prefix: normalizedPrefix,
    discoveredSkills,
    installedSkills,
    contentChangedSkills,
    publishedTo: bundleDir
  }
}

export async function refreshSkills(
  installedRoot: string,
  dryRun = false,
  options?: EngineOptions & {standaloneSource?: StandaloneSourceChoice}
): Promise<PublishPreview> {
  const resolvedInstallRoot = resolvePath(installedRoot)
  const config = await readStoredInstallConfig(resolvedInstallRoot)
  const mode = config.mode ?? config.installType
  if (!mode) throw new Error(`centralized config is missing mode/installType: ${join(resolvedInstallRoot, '.centralize-config.json')}`)

  const resolvedSourceRepo = await resolveCentralizedSourceRepo(resolvedInstallRoot)
  const chosenSource = options?.standaloneSource
  if (chosenSource && (
    mode !== 'single-skill-direct-install' ||
    chosenSource.sourceRepo !== resolvedSourceRepo ||
    (config.sourceSkillPath !== undefined && config.sourceSkillPath !== chosenSource.relativePath)
  )) {
    throw new SkillDiscoveryError('standalone source selection no longer matches this install; preview again')
  }

  return publishSkills(
    resolvedSourceRepo,
    config.bundleName,
    config.prefix,
    dryRun,
    {
      ...options,
      modeHint: mode,
      standaloneRefresh: mode === 'single-skill-direct-install'
        ? {
            registeredNames: config.discoveredSkills,
            installedName: basename(resolvedInstallRoot),
            sourceSkillPath: config.sourceSkillPath !== undefined ? config.sourceSkillPath : chosenSource?.relativePath,
            rememberChoice: chosenSource !== undefined
          }
        : undefined
    }
  )
}

export async function enumerateRemovalTargets(options?: EngineOptions): Promise<RemovalTarget[]> {
  const installs = await listCentralizedInstalls(options)
  const targets: RemovalTarget[] = []

  for (const install of installs) {
    if (install.kind === 'standalone') {
      targets.push({kind: 'standalone', name: install.name})
      continue
    }

    targets.push({kind: 'bundle', name: install.name})

    const config = await readStoredInstallConfig(install.installedRoot)
    for (const skillName of config.installedSkills ?? []) {
      targets.push({kind: 'skill-in-bundle', name: skillName, bundleName: install.name})
    }
  }

  return targets
}

export async function buildRemovalPlan(target: RemovalTarget, options?: EngineOptions): Promise<RemovalPlan> {
  const centralRoot = await getCentralRoot(options)

  if (target.kind === 'standalone') {
    return {
      target,
      paths: [join(centralRoot, target.name)],
      manifestEntries: [target.name]
    }
  }

  if (target.kind === 'bundle') {
    const bundleDir = join(centralRoot, target.name)
    const config = await readStoredInstallConfig(bundleDir)
    const installedSkills = config.installedSkills ?? []
    const ownedAliases: string[] = []

    for (const skillName of installedSkills) {
      const aliasPath = join(centralRoot, skillName)
      const info = await pathInfo(aliasPath)
      if (info?.isSymbolicLink()) {
        const linkTarget = await readlink(aliasPath)
        if (linkTarget === `${target.name}/${skillName}`) {
          ownedAliases.push(aliasPath)
        }
      }
    }

    return {
      target,
      paths: [bundleDir, ...ownedAliases],
      manifestEntries: installedSkills
    }
  }

  const bundleName = target.bundleName
  if (!bundleName) {
    throw new Error(`skill-in-bundle removal target is missing its bundle: ${target.name}`)
  }

  const bundleDir = join(centralRoot, bundleName)
  const config = await readStoredInstallConfig(bundleDir)
  const installedSkills = config.installedSkills ?? []
  const discoveredSkills = config.discoveredSkills ?? []
  const removedIndex = installedSkills.indexOf(target.name)
  const remainingInstalled = installedSkills.filter((_, index) => index !== removedIndex)
  const remainingDiscovered = discoveredSkills.filter((_, index) => index !== removedIndex)

  const paths: string[] = [join(bundleDir, target.name)]
  const aliasPath = join(centralRoot, target.name)
  const aliasInfo = await pathInfo(aliasPath)
  if (aliasInfo?.isSymbolicLink()) {
    const linkTarget = await readlink(aliasPath)
    if (linkTarget === `${bundleName}/${target.name}`) {
      paths.push(aliasPath)
    }
  }

  return {
    target,
    paths,
    manifestEntries: [target.name],
    configRewrite: {
      configPath: join(bundleDir, '.centralize-config.json'),
      installedSkills: remainingInstalled,
      discoveredSkills: remainingDiscovered
    },
    removesBundle: remainingInstalled.length === 0
  }
}

export async function executeRemoval(plan: RemovalPlan, options?: EngineOptions): Promise<RemovalSummary> {
  const removedPaths: string[] = []
  const skippedPaths: string[] = []

  for (const candidate of plan.paths) {
    const info = await pathInfo(candidate)
    if (!info) {
      skippedPaths.push(candidate)
      continue
    }

    if (info.isSymbolicLink()) {
      await removeSymlinkOnly(candidate)
    } else {
      await rm(candidate, {recursive: true, force: true})
    }
    removedPaths.push(candidate)
  }

  const manifest = getManifest()
  const currentSkills = (await manifest.read()).skills
  const removedManifestEntries: string[] = []
  for (const entry of plan.manifestEntries) {
    if (!currentSkills[entry]) continue
    await manifest.removeSkill(entry)
    removedManifestEntries.push(entry)
  }

  if (plan.target.kind === 'skill-in-bundle' && plan.configRewrite) {
    if (plan.removesBundle) {
      const bundleDir = path.dirname(plan.configRewrite.configPath)
      const info = await pathInfo(bundleDir)
      if (info) {
        await rm(bundleDir, {recursive: true, force: true})
        removedPaths.push(bundleDir)
      } else {
        skippedPaths.push(bundleDir)
      }
    } else {
      const configInfo = await pathInfo(plan.configRewrite.configPath)
      if (configInfo) {
        const current = await readStoredInstallConfig(path.dirname(plan.configRewrite.configPath))
        await writeFile(
          plan.configRewrite.configPath,
          JSON.stringify({
            ...current,
            installedSkills: plan.configRewrite.installedSkills,
            discoveredSkills: plan.configRewrite.discoveredSkills
          }, null, 2),
          'utf8'
        )
      }
    }
  }

  const alreadyAbsent = removedPaths.length === 0 && removedManifestEntries.length === 0

  return {
    target: plan.target,
    removedPaths,
    removedManifestEntries,
    skippedPaths,
    ...(alreadyAbsent ? {message: 'Target was already removed.'} : {})
  }
}
