import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {afterEach, describe, expect, it, vi} from 'vitest'
import type {StandaloneSourceChoice} from '../src/lib/centralize/types.js'

const MODE_PROMPT = 'What would you like to do?'
const PICKER_PROMPT = 'Which centralized install would you like to update?'
const PROCEED_PROMPT = 'Proceed with update?'
const LOCAL_PICKER_PROMPT = 'Which centralized install would you like to refresh from local source?'
const LOCAL_PROCEED_PROMPT = 'Proceed with refresh from local source?'
const BACK_PROMPT = 'Would you like to go back to the list again?'

type BackAnswer = boolean | Error

afterEach(() => {
  vi.restoreAllMocks()
  vi.doUnmock('../src/lib/centralize/prompts.js')
  vi.doUnmock('../src/lib/centralize/scripts.js')
  vi.doUnmock('../src/lib/centralize/inspect.js')
  vi.doUnmock('../src/lib/centralize/verify.js')
  vi.doUnmock('../src/lib/centralize/engine.js')
  vi.doUnmock('../src/lib/terminal/spinner.js')
  vi.resetModules()
})

async function runInstallScenario(input: {
  mode?: 'update' | 'refresh'
  installedSkills?: string[]
  previewSkills?: string[]
  contentChangedSkills?: string[]
  differentTarget?: boolean
  missingSource?: boolean
  proceed?: boolean
  dirtySource?: boolean
  noInstalls?: boolean
  remoteUpdate?: boolean
  secondInstall?: 'shared-source' | 'distinct-source'
  runAgain?: boolean
  ambiguousSource?: boolean
  backAnswers: BackAnswer[]
}) {
  const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-loop-'))
  const name = input.mode === 'refresh' ? 'pipeline' : 'agent-skills'
  const installRoot = join(root, name)
  const sourceRepo = '/repo/vercel-labs/agent-skills'
  const secondRoot = join(root, 'second-install')
  const secondRepo = input.secondInstall === 'shared-source' ? sourceRepo : '/repo/second'
  const mode = input.ambiguousSource ? 'single-skill-direct-install' : 'multi-skill-bundle-with-symlinks'
  const installedSkills = input.installedSkills ?? ['vercel-a']
  const previewSkills = input.previewSkills ?? (input.ambiguousSource ? installedSkills : ['vercel-a', 'vercel-b'])
  const backAnswers = [...input.backAnswers]

  const installs = [{
    kind: input.ambiguousSource ? 'standalone' : 'bundle',
    mode, name, prefix: 'vercel-', sourceRepo, installedRoot: installRoot
  }]
  if (input.secondInstall) {
    installs.push({...installs[0], name: 'second-install', sourceRepo: secondRepo, installedRoot: secondRoot})
  }
  for (const install of installs) {
    await mkdir(install.installedRoot, {recursive: true})
    await writeFile(
      join(install.installedRoot, '.centralize-config.json'),
      JSON.stringify({
        mode,
        sourceRepo: install.sourceRepo,
        bundleName: install.name,
        prefix: 'vercel-',
        installedSkills
      })
    )
  }

  const logs: string[] = []
  const logsAtBack: string[][] = []
  let previewAtConfirmation: string[] = []
  const promptSelect = vi.fn(async (message: string, choices?: Array<{name: string; value: string}>) => {
    if (message === MODE_PROMPT) return input.mode ?? 'update'
    return input.ambiguousSource ? 'skills/vercel-a' : choices?.[0]?.value ?? installRoot
  })
  const promptSearchSelect = vi.fn(async (message: string, _total?: number, _source?: (term: string) => Array<{name: string; value: string}>) =>
    message === LOCAL_PICKER_PROMPT ? installRoot : installRoot)
  const promptConfirm = vi.fn(async (message: string) => {
    if (message === BACK_PROMPT) {
      logsAtBack.push([...logs])
      const answer = backAnswers.shift()
      if (answer instanceof Error) throw answer
      return answer ?? false
    }
    if (message === PROCEED_PROMPT || message === LOCAL_PROCEED_PROMPT) {
      previewAtConfirmation = [...logs]
      return input.proceed ?? true
    }
    return true
  })
  const runRefresh = vi.fn(async (target: string, dryRun: boolean, source?: StandaloneSourceChoice) => {
    if (!dryRun) return ''
    if (input.ambiguousSource && !source) {
      const {AmbiguousStandaloneSourceError} = await import('../src/lib/centralize/discovery.js')
      throw new AmbiguousStandaloneSourceError('vercel-a', sourceRepo, ['plugin/vercel-a', 'skills/vercel-a'])
    }
    return JSON.stringify({
      mode,
      dryRun: true,
      bundleName: name,
      prefix: 'vercel-',
      discoveredSkills: previewSkills,
      installedSkills: previewSkills,
      contentChangedSkills: input.contentChangedSkills ?? [],
      publishedTo: input.differentTarget ? join(root, 'other') : target
    })
  })

  let pulled = false
  const inspectUpstreamStatus = vi.fn(async (_repo: string, options?: {fetch?: boolean}) =>
    (input.remoteUpdate ? options?.fetch !== false && !pulled : true)
      ? {state: 'behind', behindCount: 1, upstreamRef: 'origin/main'}
      : {state: 'up_to_date', behindCount: 0, upstreamRef: 'origin/main'})
  const pullLatest = vi.fn(async () => { pulled = true })
  const verifyInstallContentMatchesSource = vi.fn().mockResolvedValue({ok: true, checkedPaths: [installRoot], failures: []})
  vi.doMock('../src/lib/centralize/prompts.js', () => ({
    promptSelect,
    promptSearchSelect,
    promptConfirm,
    promptInput: vi.fn(),
    buildModeChoices: vi.fn(),
    buildRepoSelectionChoices: vi.fn()
  }))
  vi.doMock('../src/lib/terminal/spinner.js', () => ({
    withSpinner: vi.fn(async (_message: string, operation: () => Promise<unknown>) => operation())
  }))
  vi.doMock('../src/lib/centralize/engine.js', async () => {
    const actual = await vi.importActual<typeof import('../src/lib/centralize/engine.js')>('../src/lib/centralize/engine.js')
    return {
      ...actual,
      resolveCentralizedSourceRepo: input.missingSource
        ? vi.fn().mockRejectedValue(new Error('source repo is missing'))
        : vi.fn(async (target: string) => target === secondRoot ? secondRepo : sourceRepo)
    }
  })
  vi.doMock('../src/lib/centralize/scripts.js', () => ({
    listCentralizedInstalls: vi.fn().mockResolvedValue(input.noInstalls ? [] : installs),
    inspectUpstreamStatus,
    parsePublishPreview: (output: string) => JSON.parse(output),
    pullLatest,
    runPublish: vi.fn(),
    runRefresh
  }))
  vi.doMock('../src/lib/centralize/inspect.js', async () => {
    const actual = await vi.importActual<typeof import('../src/lib/centralize/inspect.js')>('../src/lib/centralize/inspect.js')
    return {
      ...actual,
      inspectRepo: vi.fn().mockResolvedValue({isGitRepo: true, hasWorkingTreeChanges: input.dirtySource ?? false})
    }
  })
  vi.doMock('../src/lib/centralize/verify.js', async () => {
    const actual = await vi.importActual<typeof import('../src/lib/centralize/verify.js')>('../src/lib/centralize/verify.js')
    return {
      ...actual,
      verifyInstallContentMatchesSource
    }
  })

  try {
    const commandModule = await import('../src/commands/centralize/skills.js')
    const command = new commandModule.default([], {} as never)
    vi.spyOn(command, 'log').mockImplementation((message?: string) => {
      logs.push(message ?? '')
    })

    await command.run()
    if (input.runAgain) await command.run()

    return {logs, logsAtBack, previewAtConfirmation, installRoot, secondRoot, promptSelect, promptSearchSelect, promptConfirm, runRefresh, inspectUpstreamStatus, pullLatest, verifyInstallContentMatchesSource}
  } finally {
    await rm(root, {recursive: true, force: true})
  }
}

function callsWith(mock: {mock: {calls: unknown[][]}}, message: string): number {
  return mock.mock.calls.filter(call => call[0] === message).length
}

describe('centralize refresh from local source', () => {
  it('previews the registered install and applies only after confirmation, without upstream operations', async () => {
    const scenario = await runInstallScenario({
      mode: 'refresh',
      installedSkills: ['vercel-old', 'vercel-a'],
      previewSkills: ['vercel-a', 'vercel-new'],
      contentChangedSkills: ['vercel-a', 'vercel-new'],
      dirtySource: true,
      backAnswers: []
    })
    const {installRoot, promptSearchSelect, promptConfirm, runRefresh, logs} = scenario

    expect(promptSearchSelect).toHaveBeenCalledTimes(1)
    expect(promptSearchSelect.mock.calls[0][0]).toBe(LOCAL_PICKER_PROMPT)
    expect(promptSearchSelect.mock.calls[0][1]).toBe(1)
    const refreshSource = promptSearchSelect.mock.calls[0][2] as (term: string) => Array<{name: string; value: string}>
    expect(refreshSource('')).toEqual([expect.objectContaining({
      name: expect.stringContaining('pipeline'), value: installRoot
    })])
    expect(scenario.inspectUpstreamStatus).not.toHaveBeenCalled()
    expect(scenario.pullLatest).not.toHaveBeenCalled()
    expect(scenario.previewAtConfirmation).toEqual(expect.arrayContaining([
      'Added skills', '- vercel-new', 'Removed skills', '- vercel-old', 'Updated skills', '- vercel-a'
    ]))
    expect(promptConfirm.mock.calls).toEqual([[LOCAL_PROCEED_PROMPT], [BACK_PROMPT, false]])
    expect(runRefresh.mock.calls).toEqual([[installRoot, true], [installRoot, false]])
    expect(runRefresh.mock.invocationCallOrder[0]).toBeLessThan(promptConfirm.mock.invocationCallOrder[0])
    expect(runRefresh.mock.invocationCallOrder[1]).toBeGreaterThan(promptConfirm.mock.invocationCallOrder[0])
    expect(scenario.verifyInstallContentMatchesSource).toHaveBeenCalledExactlyOnceWith(installRoot)
    expect(logs).toContain('Centralized copy matches local source repo.')
  })

  it('returns to the refresh picker after a declined refresh without applying or verifying', async () => {
    const {installRoot, logsAtBack, promptSelect, promptSearchSelect, promptConfirm, runRefresh, verifyInstallContentMatchesSource} = await runInstallScenario({
      mode: 'refresh', proceed: false, backAnswers: [true, false]
    })

    expect(callsWith(promptSelect, MODE_PROMPT)).toBe(1)
    expect(callsWith(promptSearchSelect, LOCAL_PICKER_PROMPT)).toBe(2)
    expect(promptConfirm.mock.calls).toEqual([
      [LOCAL_PROCEED_PROMPT], [BACK_PROMPT, false],
      [LOCAL_PROCEED_PROMPT], [BACK_PROMPT, false]
    ])
    expect(runRefresh.mock.calls).toEqual([[installRoot, true], [installRoot, true]])
    expect(verifyInstallContentMatchesSource).not.toHaveBeenCalled()
    expect(logsAtBack.map(logs => logs.at(-1))).toEqual(['- vercel-b', '- vercel-b'])
  })

  it.each([false, true])('applies an explicit source with unchanged content only when confirmed (%s)', async proceed => {
    const {installRoot, promptSelect, promptConfirm, runRefresh, previewAtConfirmation, verifyInstallContentMatchesSource} =
      await runInstallScenario({mode: 'refresh', ambiguousSource: true, proceed, backAnswers: [false]})
    const choice = {sourceRepo: '/repo/vercel-labs/agent-skills', relativePath: 'skills/vercel-a'}

    expect(promptSelect.mock.calls[1]?.[1]).toEqual([
      {name: 'plugin/vercel-a', value: 'plugin/vercel-a'}, {name: 'skills/vercel-a', value: 'skills/vercel-a'}
    ])
    expect(previewAtConfirmation).toContainEqual(expect.stringContaining('Source directory to remember: skills/vercel-a'))
    expect(promptConfirm).toHaveBeenNthCalledWith(1, LOCAL_PROCEED_PROMPT)
    expect(runRefresh.mock.calls).toEqual([[installRoot, true], [installRoot, true, choice],
      ...(proceed ? [[installRoot, false, choice]] : [])])
    expect(verifyInstallContentMatchesSource).toHaveBeenCalledTimes(proceed ? 1 : 0)
  })

  it('does not offer to return to a refresh picker that was not shown', async () => {
    const {promptSearchSelect, promptConfirm} = await runInstallScenario({mode: 'refresh', noInstalls: true, backAnswers: []})

    expect(callsWith(promptSearchSelect, LOCAL_PICKER_PROMPT)).toBe(0)
    expect(promptConfirm).not.toHaveBeenCalled()
  })

  it('reports an unchanged install and says goodbye when the back prompt is declined', async () => {
    const {logs, logsAtBack, installRoot, promptConfirm, runRefresh} = await runInstallScenario({
      mode: 'refresh', previewSkills: ['vercel-a'], backAnswers: [false]
    })

    expect(logsAtBack[0]?.slice(-2)).toEqual(['Centralized install matches local source. No upstream check was performed.', ''])
    expect(promptConfirm).toHaveBeenCalledExactlyOnceWith(BACK_PROMPT, false)
    expect(runRefresh).toHaveBeenCalledExactlyOnceWith(installRoot, true)
    expect(logs.slice(logsAtBack[0].length)).toEqual(['\nGoodbye.'])
  })

  it('does not ask to apply a preview targeting a different install', async () => {
    const {logs, installRoot, promptConfirm, runRefresh} = await runInstallScenario({
      mode: 'refresh', differentTarget: true, backAnswers: []
    })

    expect(logs).toEqual(expect.arrayContaining([expect.stringContaining('Local source would publish to a different install:')]))
    expect(promptConfirm).toHaveBeenCalledExactlyOnceWith(BACK_PROMPT, false)
    expect(runRefresh).toHaveBeenCalledExactlyOnceWith(installRoot, true)
  })

  it('reports an unresolved local source without previewing or asking to apply', async () => {
    const {logs, promptConfirm, runRefresh} = await runInstallScenario({
      mode: 'refresh', missingSource: true, backAnswers: []
    })

    expect(logs).toEqual(expect.arrayContaining([expect.stringContaining('Could not resolve the local source repo for pipeline:')]))
    expect(promptConfirm).toHaveBeenCalledExactlyOnceWith(BACK_PROMPT, false)
    expect(runRefresh).not.toHaveBeenCalled()
  })
})

describe('centralize update loop', () => {
  it.each(['distinct-source', 'shared-source'] as const)('returns to the remaining install without rechecking (%s)', async secondInstall => {
    const {logs, installRoot, secondRoot, promptSelect, promptConfirm, runRefresh, inspectUpstreamStatus, pullLatest} =
      await runInstallScenario({secondInstall, backAnswers: [true, false]})

    expect(promptSelect.mock.calls.filter(([message]) => message === PICKER_PROMPT)
      .map(([, choices]) => choices?.map(choice => choice.value))).toEqual([[installRoot, secondRoot], [secondRoot]])
    expect(inspectUpstreamStatus.mock.calls).toEqual(secondInstall === 'shared-source'
      ? [['/repo/vercel-labs/agent-skills']]
      : [['/repo/vercel-labs/agent-skills'], ['/repo/second']])
    expect(pullLatest).toHaveBeenCalledTimes(secondInstall === 'shared-source' ? 1 : 2)
    expect(callsWith(promptSelect, MODE_PROMPT)).toBe(1)
    expect(callsWith(promptConfirm, BACK_PROMPT)).toBe(2)
    expect(runRefresh).toHaveBeenCalledWith(secondRoot, false)
    expect(logs.filter(line => line.includes('Sync complete'))).toHaveLength(2)
    expect(logs.filter(line => line.trim() === 'Goodbye.')).toHaveLength(1)
    expect(logs.at(-1)).toBe('\nGoodbye.')
  })

  it('exits without returning to the picker when no is answered', async () => {
    const {logs, promptSelect, promptConfirm, runRefresh} = await runInstallScenario({backAnswers: [false]})

    expect(callsWith(promptSelect, PICKER_PROMPT)).toBe(1)
    expect(callsWith(promptConfirm, BACK_PROMPT)).toBe(1)
    expect(runRefresh).toHaveBeenCalledTimes(2)
    expect(logs.filter(line => line.includes('Sync complete'))).toHaveLength(1)
  })

  it('keeps a declined update available without checking or pulling again', async () => {
    const {installRoot, promptSelect, promptConfirm, runRefresh, inspectUpstreamStatus, pullLatest} =
      await runInstallScenario({proceed: false, backAnswers: [true, false]})

    expect(callsWith(promptConfirm, BACK_PROMPT)).toBe(2)
    expect(callsWith(promptSelect, PICKER_PROMPT)).toBe(2)
    expect(runRefresh.mock.calls).toEqual([[installRoot, true], [installRoot, true]])
    expect(inspectUpstreamStatus).toHaveBeenCalledTimes(1)
    expect(pullLatest).toHaveBeenCalledTimes(1)
  })

  it('offers the prompt after an unchanged check', async () => {
    const {logs, promptConfirm} = await runInstallScenario({
      installedSkills: ['vercel-a'],
      previewSkills: ['vercel-a'],
      backAnswers: [false]
    })

    expect(logs).toContain('Source repo checked. Centralized install unchanged.')
    expect(callsWith(promptConfirm, BACK_PROMPT)).toBe(1)
  })

  it('offers the prompt after a blocked source repo', async () => {
    const {promptSelect, promptConfirm, runRefresh} = await runInstallScenario({dirtySource: true, backAnswers: [false]})

    expect(callsWith(promptConfirm, BACK_PROMPT)).toBe(1)
    expect(callsWith(promptSelect, PICKER_PROMPT)).toBe(1)
    expect(runRefresh).not.toHaveBeenCalled()
  })

  it('exits through the cancel message when cancelled at the back prompt', async () => {
    const {PromptCancelled} = await import('../src/lib/link/prompts.js')
    const {logs, promptSelect} = await runInstallScenario({backAnswers: [new PromptCancelled()]})

    expect(callsWith(promptSelect, PICKER_PROMPT)).toBe(1)
    expect(logs.at(-1)).toBe('\nGoodbye.')
  })

  it('finds updates despite a stale tracking ref, then hides the synced install', async () => {
    const {logs, installRoot, promptSelect, promptConfirm, runRefresh, inspectUpstreamStatus, pullLatest} =
      await runInstallScenario({remoteUpdate: true, backAnswers: [true, false]})

    expect(callsWith(promptSelect, PICKER_PROMPT)).toBe(1)
    expect(inspectUpstreamStatus.mock.calls).toEqual([['/repo/vercel-labs/agent-skills']])
    expect(inspectUpstreamStatus.mock.invocationCallOrder[0]).toBeLessThan(promptSelect.mock.invocationCallOrder[1])
    expect(logs).toContain('Remote updates are available (1 commit behind).')
    expect(logs).toContain('No pending updates remain.')
    expect(promptConfirm.mock.calls).toEqual([
      ['Pull latest changes from the source repo before previewing centralized changes?'],
      [PROCEED_PROMPT],
      [BACK_PROMPT, false]
    ])
    expect(pullLatest).toHaveBeenCalledExactlyOnceWith('/repo/vercel-labs/agent-skills')
    expect(promptConfirm.mock.invocationCallOrder[0]).toBeLessThan(pullLatest.mock.invocationCallOrder[0])
    expect(pullLatest.mock.invocationCallOrder[0]).toBeLessThan(runRefresh.mock.invocationCallOrder[0])
    expect(runRefresh.mock.calls).toEqual([[installRoot, true], [installRoot, false]])
  })

  it('checks upstream again when starting a fresh update flow', async () => {
    const {logs, inspectUpstreamStatus, promptSelect} =
      await runInstallScenario({remoteUpdate: true, runAgain: true, backAnswers: [false]})

    expect(inspectUpstreamStatus).toHaveBeenCalledTimes(2)
    expect(callsWith(promptSelect, MODE_PROMPT)).toBe(2)
    expect(callsWith(promptSelect, PICKER_PROMPT)).toBe(1)
    expect(logs).toContain('No upstream updates were confirmed.')
  })

  it('does not ask when there are no installs to list', async () => {
    const {logs, promptConfirm} = await runInstallScenario({noInstalls: true, backAnswers: []})

    expect(logs).toContain('No centralized installs were found.')
    expect(callsWith(promptConfirm, BACK_PROMPT)).toBe(0)
  })
})
