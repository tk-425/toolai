import {Command} from '@oclif/core'
import {lstat, readFile} from 'node:fs/promises'
import path from 'node:path'
import pc from 'picocolors'
import {detectConflicts, getDefaultBundleName} from '../../lib/centralize/naming.js'
import {AmbiguousStandaloneSourceError, discoverSkills, SkillDiscoveryError} from '../../lib/centralize/discovery.js'
import type {StandaloneSourceChoice} from '../../lib/centralize/types.js'
import {buildRemovalPlan, enumerateRemovalTargets, executeRemoval, listPresentSkillNames, resolveCentralizedSourceRepo} from '../../lib/centralize/engine.js'
import {discoverConfiguredRepos, inspectRepo, resolvePath} from '../../lib/centralize/inspect.js'
import {
  diffSkills,
  formatInspectionSummary,
  formatPreviewSummary,
  formatPublishPlanSummary,
  formatPublishSummary,
  formatRemovalPreview,
  formatRemovalSummary,
  formatSyncSummary
} from '../../lib/centralize/output.js'
import {
  inspectUpstreamStatus,
  listCentralizedInstalls,
  parsePublishPreview,
  pullLatest,
  runPublish,
  runRefresh
} from '../../lib/centralize/scripts.js'
import {getConfiguredSkillsRoot} from '../../lib/config/toolai-config.js'
import {ToolaiConfigError} from '../../lib/config/toolai-config.js'
import {
  buildModeChoices,
  buildRemovalBundleChoices,
  buildRemovalInstallChoices,
  buildRepoSelectionChoices,
  promptConfirm,
  promptInput,
  promptSearchSelect,
  promptSelect,
  removalTargetValue
} from '../../lib/centralize/prompts.js'
import {verifyConfigPresence, verifyInstallContentMatchesSource} from '../../lib/centralize/verify.js'
import {getCancelMessage, PromptCancelled} from '../../lib/link/prompts.js'
import {formatExitOutput, formatFieldValue, formatPathValue, formatSectionLabel, formatSuccess, formatWarning} from '../../lib/link/theme.js'
import {withSpinner} from '../../lib/terminal/spinner.js'

async function pathExists(candidate: string): Promise<boolean> {
  try {
    await lstat(candidate)
    return true
  } catch {
    return false
  }
}

function printLines(log: Command['log'], lines: string[]): void {
  for (const line of lines) log(line)
}

async function readStoredCentralizeConfig(installRoot: string): Promise<{
  mode?: string
  installType?: string
  bundleName?: string
  prefix?: string
  discoveredSkills?: string[]
  installedSkills?: string[]
  skills?: string[]
}> {
  const contents = await readFile(path.join(installRoot, '.centralize-config.json'), 'utf8')
  return JSON.parse(contents) as {
    mode?: string
    installType?: string
    bundleName?: string
    prefix?: string
    discoveredSkills?: string[]
    installedSkills?: string[]
    skills?: string[]
  }
}

function sameStringArray(a: string[] = [], b: string[] = []): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

function normalizePrefix(prefix?: string): string {
  if (!prefix) return ''
  return prefix.endsWith('-') ? prefix : `${prefix}-`
}

type CentralizedInstall = Awaited<ReturnType<typeof listCentralizedInstalls>>[number]

function compareCentralizedInstallChoices(a: CentralizedInstall, b: CentralizedInstall): number {
  const kindOrder = (kind: CentralizedInstall['kind']) => kind === 'bundle' ? 0 : 1
  return kindOrder(a.kind) - kindOrder(b.kind) || a.name.localeCompare(b.name)
}

function resolveInstallSourceRepo(install: CentralizedInstall): Promise<string> {
  return resolveCentralizedSourceRepo(install.installedRoot).catch(() => resolvePath(install.sourceRepo))
}

function formatCentralizedInstallChoice(input: CentralizedInstall): string {
  const kindLabel = input.kind === 'bundle' ? pc.cyan('[Bundle]') : pc.yellow('[Standalone]')
  const nameLabel = pc.bold(input.name)
  const prefixLabel = `prefix: "${input.prefix || ''}"`
  const sourceRepoLabel = formatPathValue(input.sourceRepo)
  return `${kindLabel} ${nameLabel} ${pc.dim(prefixLabel)} ${sourceRepoLabel}`
}

function previewMatchesStoredConfig(
  preview: ReturnType<typeof parsePublishPreview>,
  storedConfig: Awaited<ReturnType<typeof readStoredCentralizeConfig>>
): boolean {
  if (!preview) return false

  const storedMode = storedConfig.mode ?? storedConfig.installType
  const storedDiscoveredSkills = storedConfig.discoveredSkills ?? storedConfig.skills ?? []
  const storedInstalledSkills = storedConfig.installedSkills ?? storedConfig.skills ?? []
  return (
    storedMode === preview.mode &&
    (storedConfig.bundleName ?? '') === preview.bundleName &&
    normalizePrefix(storedConfig.prefix) === normalizePrefix(preview.prefix) &&
    sameStringArray(storedDiscoveredSkills, preview.discoveredSkills) &&
    sameStringArray(storedInstalledSkills, preview.installedSkills)
  )
}

function getContentChangedSkills(preview: NonNullable<ReturnType<typeof parsePublishPreview>>, diff: ReturnType<typeof diffSkills>): string[] {
  return (preview.contentChangedSkills ?? []).filter(skill => !diff.added.includes(skill) && !diff.removed.includes(skill))
}

async function buildCentralizedPreview(input: {
  selected: NonNullable<Awaited<ReturnType<typeof listCentralizedInstalls>>[number]>
  storedConfig: NonNullable<Awaited<ReturnType<typeof readStoredCentralizeConfig>>>
  usesLegacyRefreshCompat: boolean
  standaloneSource?: StandaloneSourceChoice
}): Promise<NonNullable<ReturnType<typeof parsePublishPreview>> | null> {
  const preview = input.usesLegacyRefreshCompat
    ? await runPublish(
        input.selected.sourceRepo,
        input.storedConfig.bundleName ?? input.selected.name,
        input.storedConfig.prefix,
        true
      )
    : input.standaloneSource
      ? await runRefresh(input.selected.installedRoot, true, input.standaloneSource)
      : await runRefresh(input.selected.installedRoot, true)

  return parsePublishPreview(preview)
}

async function selectPrefix(command: Command, suggestedPrefix: string): Promise<string | undefined> {
  const choice = await promptSelect('What would you like to use for the prefix?', [
    {name: `Use suggested prefix: ${suggestedPrefix}`, value: 'suggested', description: 'recommended default'},
    {name: 'Enter a custom prefix', value: 'custom'},
    {name: 'No prefix', value: 'none'}
  ])

  if (choice === 'suggested') return suggestedPrefix
  if (choice === 'custom') {
    const custom = (await promptInput('Enter the custom prefix')).trim()
    return custom || undefined
  }

  return undefined
}

type FlowOutcome = 'no-chooser' | 'after-output' | 'after-prompt'

async function runUpdateFlow(command: Command): Promise<void> {
  const installs = await withSpinner('Discovering centralized installs', () => listCentralizedInstalls())
  if (installs.length === 0) {
    command.log(formatWarning('No centralized installs were found.'))
    return
  }

  const sources = await withSpinner('Resolving installed sources', () => Promise.all(installs.map(async install => ({
    ...install,
    sourceRepo: await resolveInstallSourceRepo(install)
  }))))
  const sourceRepos = [...new Set(sources.map(install => install.sourceRepo))]
  // Cached tracking refs can match HEAD while the remotes have new commits.
  const statuses = await withSpinner('Checking upstream for installed sources', () => Promise.all(sourceRepos.map(async repo =>
    [repo, await inspectUpstreamStatus(repo)] as const
  )))
  const statusByRepo = new Map(statuses)
  for (const [repo, status] of statuses) {
    if (status.state === 'check_failed') command.log(formatWarning(`Could not check upstream for ${formatPathValue(repo)}.`))
  }

  const candidates = sources
    .filter(install => statusByRepo.get(install.sourceRepo)?.state === 'behind')
    .sort(compareCentralizedInstallChoices)
  if (candidates.length === 0) {
    command.log(formatWarning('No upstream updates were confirmed.'))
    return
  }

  const pending = new Map(candidates.map(install => [install.installedRoot, install]))
  await runFlowLoop(command, async () => {
    if (pending.size === 0) {
      command.log(formatSuccess('No pending updates remain.'))
      return 'no-chooser'
    }
    return updatePendingInstall(command, pending, statusByRepo)
  })
}

async function updatePendingInstall(
  command: Command,
  pending: Map<string, CentralizedInstall>,
  statusByRepo: Map<string, Awaited<ReturnType<typeof inspectUpstreamStatus>>>
): Promise<FlowOutcome> {
  const selectedRoot = await promptSelect(
    'Which centralized install would you like to update?',
    [...pending.values()].map(install => ({
      name: formatCentralizedInstallChoice(install),
      value: install.installedRoot
    })),
    {filter: true}
  )

  const selectedInstall = pending.get(selectedRoot)
  if (!selectedInstall) return 'after-prompt'

  const sourceInspection = await withSpinner('Inspecting source repo', () => inspectRepo(selectedInstall.sourceRepo)).catch(() => undefined)
  if (sourceInspection?.isGitRepo && sourceInspection.hasWorkingTreeChanges) {
    command.log(formatWarning('Source repo has local changes. Clean the repo before updating centralized skills.'))
    return 'after-output'
  }

  const storedConfig = await readStoredCentralizeConfig(selectedInstall.installedRoot).catch(() => null)
  if (!storedConfig) {
    command.log(formatWarning('Could not load the stored centralized install config.'))
    return 'after-output'
  }

  const status = statusByRepo.get(selectedInstall.sourceRepo)
  if (sourceInspection?.isGitRepo && status) {
    const behindCount = status.behindCount
    command.log(formatSectionLabel('Source status'))
    command.log(formatFieldValue(behindCount === undefined
      ? 'Remote updates are available.'
      : `Remote updates are available (${behindCount} commit${behindCount === 1 ? '' : 's'} behind).`))

    const shouldPull = await promptConfirm('Pull latest changes from the source repo before previewing centralized changes?')
    if (!shouldPull) return 'after-prompt'

    const pullOutput = await withSpinner('Pulling latest source changes', () => pullLatest(selectedInstall.sourceRepo))
    // Other pending installs from this source can now preview the pulled content.
    statusByRepo.delete(selectedInstall.sourceRepo)
    if (pullOutput) command.log(pullOutput)
  }

  return previewAndSyncInstall(command, selectedInstall, storedConfig, 'update', () => pending.delete(selectedRoot))
}

async function runLocalRefreshFlow(command: Command): Promise<FlowOutcome> {
  const installs = await withSpinner('Discovering centralized installs', () => listCentralizedInstalls())
  if (installs.length === 0) {
    command.log(formatWarning('No centralized installs were found.'))
    return 'no-chooser'
  }

  const ordered = installs.sort(compareCentralizedInstallChoices)
  const selectedRoot = await promptSearchSelect(
    'Which centralized install would you like to refresh from local source?',
    ordered.length,
    term => {
      const needle = term.toLowerCase()
      return ordered
        .filter(install => install.name.toLowerCase().includes(needle))
        .map(install => ({
          name: formatCentralizedInstallChoice(install),
          value: install.installedRoot
        }))
    }
  )
  const selected = installs.find(install => install.installedRoot === selectedRoot)
  if (!selected) return 'after-prompt'

  const storedConfig = await readStoredCentralizeConfig(selected.installedRoot).catch(() => null)
  if (!storedConfig) {
    command.log(formatWarning('Could not load the stored centralized install config.'))
    return 'after-output'
  }

  const sourceRepo = await withSpinner('Resolving local source repo', () => resolveCentralizedSourceRepo(selected.installedRoot)).catch(() => null)
  if (!sourceRepo) {
    command.log(formatWarning(`Could not resolve the local source repo for ${selected.name}: ${formatPathValue(selected.sourceRepo)}`))
    return 'after-output'
  }

  return previewAndSyncInstall(command, {...selected, sourceRepo}, storedConfig, 'refresh')
}

async function previewAndSyncInstall(
  command: Command,
  selectedInstall: CentralizedInstall,
  storedConfig: Awaited<ReturnType<typeof readStoredCentralizeConfig>>,
  action: 'update' | 'refresh',
  markComplete?: () => void
): Promise<Exclude<FlowOutcome, 'no-chooser'>> {
  const usesLegacyRefreshCompat = action === 'update' && Boolean(!storedConfig.mode && storedConfig.installType)
  let standaloneSource: StandaloneSourceChoice | undefined
  const preview = () => withSpinner('Previewing centralized changes', () => buildCentralizedPreview({
    selected: selectedInstall, storedConfig, usesLegacyRefreshCompat, standaloneSource
  }))
  let finalPreview: Awaited<ReturnType<typeof preview>>
  try {
    finalPreview = await preview()
  } catch (error) {
    if (action !== 'refresh' || !(error instanceof AmbiguousStandaloneSourceError)) throw error
    const relativePath = await promptSelect('Multiple source skills match. Which directory should this install use?',
      error.relativePaths.map(value => ({name: value, value})))
    standaloneSource = {sourceRepo: error.sourceRepo, relativePath}
    finalPreview = await preview()
  }
  if (!finalPreview) {
    command.log(formatWarning('Could not summarize the centralized preview.'))
    return 'after-output'
  }
  if (action === 'refresh' && resolvePath(finalPreview.publishedTo) !== resolvePath(selectedInstall.installedRoot)) {
    command.log(formatWarning(`Local source would publish to a different install: ${formatPathValue(finalPreview.publishedTo)}`))
    return 'after-output'
  }

  const storedInstalledSkills = storedConfig.installedSkills ?? storedConfig.skills ?? []
  const diff = diffSkills(storedInstalledSkills, finalPreview.installedSkills)
  const contentChangedSkills = getContentChangedSkills(finalPreview, diff)
  printLines(command.log.bind(command), formatPreviewSummary(selectedInstall, finalPreview, diff))

  if (standaloneSource) {
    command.log(formatFieldValue(`Source directory to remember: ${formatPathValue(standaloneSource.relativePath)}`))
  } else if (diff.added.length === 0 && diff.removed.length === 0 && contentChangedSkills.length === 0) {
    command.log(formatSuccess(action === 'refresh'
      ? 'Centralized install matches local source. No upstream check was performed.'
      : 'Source repo checked. Centralized install unchanged.'))
    markComplete?.()
    return 'after-output'
  }

  const proceed = await promptConfirm(action === 'update' ? 'Proceed with update?' : 'Proceed with refresh from local source?')
  if (!proceed) return 'after-prompt'

  if (usesLegacyRefreshCompat) {
    await withSpinner('Publishing centralized changes', () => runPublish(
      selectedInstall.sourceRepo,
      storedConfig.bundleName ?? selectedInstall.name,
      storedConfig.prefix,
      false
    ))
  } else {
    const installRoot = selectedInstall.installedRoot
    await withSpinner('Refreshing centralized changes', () => standaloneSource
      ? runRefresh(installRoot, false, standaloneSource)
      : runRefresh(installRoot, false))
  }
  printLines(command.log.bind(command), formatSyncSummary(selectedInstall, finalPreview, diff))

  const verification = await withSpinner('Verifying centralized install', () => verifyInstallContentMatchesSource(selectedInstall.installedRoot))
  if (verification.ok) markComplete?.()
  command.log(
    verification.ok
      ? formatSuccess('Centralized copy matches local source repo.')
      : formatWarning(`Centralized copy does not match local source repo: ${verification.failures.join(', ')}`)
  )
  return 'after-output'
}

async function runFlowLoop(command: Command, attempt: (command: Command) => Promise<FlowOutcome>): Promise<void> {
  while (true) {
    const outcome = await attempt(command)
    if (outcome === 'no-chooser') return
    // Answered prompts already leave a blank line.
    if (outcome === 'after-output') command.log('')
    const again = await promptConfirm('Would you like to go back to the list again?', false)
    if (!again) {
      command.log(formatExitOutput({afterAnsweredPrompt: true}))
      return
    }
  }
}

async function runAddFlow(command: Command): Promise<FlowOutcome> {
  const centralSkillsRoot = resolvePath(await getConfiguredSkillsRoot())
  const repoMode = await promptSelect('How would you like to choose the source repo?', buildRepoSelectionChoices())
  let repoPath = ''

  if (repoMode === 'configured') {
    let repos: string[] = []
    try {
      repos = await withSpinner('Discovering configured repos', () => discoverConfiguredRepos())
    } catch (error) {
      if (error instanceof ToolaiConfigError) {
        command.log(formatWarning(error.message))
        return 'after-output'
      }
      throw error
    }
    if (repos.length === 0) {
      command.log(formatWarning('No configured repos were discovered.'))
      return 'after-output'
    }

    const availableRepos = await withSpinner('Checking for new skills', async () => {
      const presentNames = await listPresentSkillNames(centralSkillsRoot)
      if (presentNames.size === 0) return repos

      const available: string[] = []
      for (const repo of repos) {
        const skills = await discoverSkills(repo).catch(error => {
          if (error instanceof SkillDiscoveryError) return null
          throw error
        })
        // Keep unclassifiable repos selectable so the existing inspection can diagnose them.
        if (!skills || skills.some(skill => !presentNames.has(skill.name))) available.push(repo)
      }
      return available
    })
    if (availableRepos.length === 0) {
      command.log(formatWarning('All skills from configured repos are already present in the skills root.'))
      return 'after-output'
    }

    repoPath = await promptSelect(
      'What is the source repo path you would like to centralize skills from?',
      availableRepos.map(repo => ({name: repo, value: repo}))
    )
  } else {
    repoPath = resolvePath(await promptInput('Enter the source repo path'))
  }

  const inspection = await withSpinner('Inspecting source repo', () => inspectRepo(repoPath))
  if (inspection.layout === 'none') {
    command.log(formatWarning('No valid skills were discovered in that repo.'))
    return 'after-output'
  }

  printLines(command.log.bind(command), [
    ...formatInspectionSummary({
      repo: inspection.repoPath,
      layout: inspection.layout,
      rootSkillName: inspection.rootSkill?.name ?? 'none',
      nestedSkillCount: inspection.nestedSkills.length
    })
  ])

  if (inspection.layout === 'mixed-layout') {
    command.log(formatWarning('Mixed-layout publishing is not implemented in the CLI yet. Use the existing centralize-skills workflow for this repo shape today.'))
    return 'after-output'
  }

  const discoveredSkills = inspection.layout === 'root-only'
    ? [inspection.rootSkill].filter(Boolean).map(skill => skill!.name)
    : inspection.nestedSkills.map(skill => skill.name)

  const bundleNeeded = discoveredSkills.length > 1
  let bundleName: string | undefined
  if (bundleNeeded) {
    const defaultBundleName = getDefaultBundleName(repoPath)
    const namingChoice = await promptSelect('How would you like to name the bundle install?', [
      {name: `Use default bundle name: ${defaultBundleName}`, value: 'default'},
      {name: 'Enter a custom bundle name', value: 'custom'}
    ])

    bundleName = namingChoice === 'custom'
      ? (await promptInput('Enter the bundle name', defaultBundleName)).trim()
      : defaultBundleName
  }

  const suggestedPrefix = getDefaultBundleName(repoPath)
  let prefix = await selectPrefix(command, suggestedPrefix)

  while (true) {
    const installRoots = bundleNeeded
      ? [path.join(centralSkillsRoot, bundleName!)]
      : [path.join(centralSkillsRoot, prefix ? `${prefix}-${discoveredSkills[0]}` : discoveredSkills[0])]
    const topLevelAliases = bundleNeeded
      ? discoveredSkills.map(skill => path.join(centralSkillsRoot, prefix ? `${prefix}-${skill}` : skill))
      : []

    const conflicts = await detectConflicts({
      centralRoot: centralSkillsRoot,
      installRoots,
      topLevelAliases,
      pathExists
    })

    if (conflicts.length === 0) {
      printLines(command.log.bind(command), formatPublishPlanSummary({
        repo: repoPath,
        layout: inspection.layout,
        bundle: bundleName ?? 'standalone',
        prefix: prefix ?? '(none)',
        skillCount: discoveredSkills.length
      }))
      break
    }

    printLines(command.log.bind(command), [
      formatWarning('Conflicts detected for the current naming plan.'),
      ...conflicts.map(conflict => `- ${conflict.type}: ${conflict.path}`)
    ])

    const recovery = await promptSelect('How would you like to recover?', [
      {name: 'Change bundle name', value: 'bundle'},
      {name: 'Change prefix', value: 'prefix'},
      {name: 'Choose a different source repo', value: 'repo'},
      {name: 'Cancel', value: 'cancel'}
    ])

    if (recovery === 'bundle' && bundleNeeded) {
      bundleName = (await promptInput('Enter the bundle name', bundleName)).trim()
      continue
    }

    if (recovery === 'prefix') {
      prefix = await selectPrefix(command, suggestedPrefix)
      continue
    }

    if (recovery === 'repo') return runAddFlow(command)

    return 'after-prompt'
  }

  const proceed = await promptConfirm('Proceed with publish?')
  if (!proceed) return 'after-prompt'

  const output = await withSpinner('Publishing centralized skills', () => runPublish(repoPath, bundleName, prefix, false))
  const parsedOutput = parsePublishPreview(output)
  const selectedForSummary = {
    kind: bundleNeeded ? 'bundle' as const : 'standalone' as const,
    mode: bundleNeeded ? 'multi-skill-bundle-with-symlinks' as const : 'single-skill-direct-install' as const,
    name: bundleName ?? (prefix ? `${prefix}-${discoveredSkills[0]}` : discoveredSkills[0]),
    prefix: prefix ?? '',
    sourceRepo: repoPath,
    installedRoot: bundleNeeded
      ? path.join(centralSkillsRoot, bundleName!)
      : path.join(centralSkillsRoot, prefix ? `${prefix}-${discoveredSkills[0]}` : discoveredSkills[0])
  }

  if (parsedOutput) {
    printLines(command.log.bind(command), formatPublishSummary(selectedForSummary, parsedOutput))
  } else if (output) {
    command.log(output)
  }

  const verificationRoots = bundleNeeded
    ? [path.join(centralSkillsRoot, bundleName!)]
    : [path.join(centralSkillsRoot, prefix ? `${prefix}-${discoveredSkills[0]}` : discoveredSkills[0])]
  const verification = await withSpinner('Verifying published skills', () => verifyConfigPresence(verificationRoots, pathExists))
  command.log(verification.ok ? formatSuccess('Publish verified.') : formatWarning(`Missing configs: ${verification.failures.join(', ')}`))
  return 'after-output'
}

async function runRemoveFlow(command: Command): Promise<FlowOutcome> {
  const targets = await withSpinner('Discovering removable targets', () => enumerateRemovalTargets())
  const installs = targets.filter(target => target.kind !== 'skill-in-bundle')
  if (installs.length === 0) {
    command.log(formatWarning('No removable centralized skills were found.'))
    return 'no-chooser'
  }

  const selectedValue = await promptSelect('Which centralized install would you like to remove?', buildRemovalInstallChoices(installs), {filter: true})
  const selectedInstall = installs.find(candidate => removalTargetValue(candidate) === selectedValue)
  if (!selectedInstall) return 'after-prompt'

  let target = selectedInstall
  if (selectedInstall.kind === 'bundle') {
    const members = targets.filter(candidate => candidate.kind === 'skill-in-bundle' && candidate.bundleName === selectedInstall.name)
    const bundleValue = await promptSelect('Remove the whole bundle or a single Skill?', buildRemovalBundleChoices(selectedInstall, members), {filter: true})
    target = [selectedInstall, ...members].find(candidate => removalTargetValue(candidate) === bundleValue) ?? selectedInstall
  }

  const plan = await withSpinner('Building removal plan', () => buildRemovalPlan(target))
  printLines(command.log.bind(command), formatRemovalPreview(plan))

  const proceed = await promptConfirm('Proceed with removal?')
  if (!proceed) return 'after-prompt'

  const summary = await withSpinner('Removing centralized skill', () => executeRemoval(plan))
  printLines(command.log.bind(command), formatRemovalSummary(summary))
  return 'after-output'
}

export default class CentralizeSkills extends Command {
  static override description = 'Interactively centralize skills from source repos'

  async run(): Promise<void> {
    try {
      const mode = await promptSelect('What would you like to do?', buildModeChoices())
      const attempt = mode === 'add' ? runAddFlow
        : mode === 'refresh' ? runLocalRefreshFlow
        : mode === 'remove' ? runRemoveFlow
        : undefined
      if (attempt) await runFlowLoop(this, attempt)
      else await runUpdateFlow(this)
    } catch (error) {
      if (error instanceof PromptCancelled) {
        this.log(getCancelMessage())
        return
      }

      throw error
    }
  }
}
