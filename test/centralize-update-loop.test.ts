import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {afterEach, describe, expect, it, vi} from 'vitest'

const MODE_PROMPT = 'What would you like to do?'
const PICKER_PROMPT = 'Which centralized install would you like to update?'
const PROCEED_PROMPT = 'Proceed with update?'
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

async function runUpdateScenario(input: {
  installedSkills?: string[]
  previewSkills?: string[]
  proceed?: boolean
  dirtySource?: boolean
  noInstalls?: boolean
  noUpdates?: boolean
  backAnswers: BackAnswer[]
}) {
  const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-loop-'))
  const installRoot = join(root, 'agent-skills')
  const installedSkills = input.installedSkills ?? ['vercel-a']
  const previewSkills = input.previewSkills ?? ['vercel-a', 'vercel-b']
  const backAnswers = [...input.backAnswers]

  await mkdir(installRoot, {recursive: true})
  await writeFile(
    join(installRoot, '.centralize-config.json'),
    JSON.stringify({
      mode: 'multi-skill-bundle-with-symlinks',
      sourceRepo: '/repo/vercel-labs/agent-skills',
      bundleName: 'agent-skills',
      prefix: 'vercel-',
      installedSkills
    })
  )

  const promptSelect = vi.fn(async (message: string) => message === MODE_PROMPT ? 'update' : installRoot)
  const promptConfirm = vi.fn(async (message: string) => {
    if (message === BACK_PROMPT) {
      const answer = backAnswers.shift()
      if (answer instanceof Error) throw answer
      return answer ?? false
    }
    if (message === PROCEED_PROMPT) return input.proceed ?? true
    return true
  })
  const runRefresh = vi.fn(async (_installRoot: string, dryRun: boolean) => dryRun
    ? JSON.stringify({
        mode: 'multi-skill-bundle-with-symlinks',
        dryRun: true,
        bundleName: 'agent-skills',
        prefix: 'vercel-',
        discoveredSkills: previewSkills,
        installedSkills: previewSkills,
        contentChangedSkills: [],
        publishedTo: installRoot
      })
    : '')

  vi.doMock('../src/lib/centralize/prompts.js', () => ({
    promptSelect,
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
      resolveCentralizedSourceRepo: vi.fn().mockResolvedValue('/repo/vercel-labs/agent-skills')
    }
  })
  vi.doMock('../src/lib/centralize/scripts.js', () => ({
    listCentralizedInstalls: vi.fn().mockResolvedValue(input.noInstalls ? [] : [{
      kind: 'bundle',
      mode: 'multi-skill-bundle-with-symlinks',
      name: 'agent-skills',
      prefix: 'vercel-',
      sourceRepo: '/repo/vercel-labs/agent-skills',
      installedRoot: installRoot
    }]),
    inspectUpstreamStatus: vi.fn(async (_repo: string, options?: {fetch?: boolean}) =>
      options?.fetch === false && !input.noUpdates
        ? {state: 'behind', behindCount: 1, upstreamRef: 'origin/main'}
        : {state: 'up_to_date', behindCount: 0, upstreamRef: 'origin/main'}),
    parsePublishPreview: (output: string) => JSON.parse(output),
    pullLatest: vi.fn(),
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
      verifyInstallContentMatchesSource: vi.fn().mockResolvedValue({ok: true, checkedPaths: [installRoot], failures: []})
    }
  })

  try {
    const commandModule = await import('../src/commands/centralize/skills.js')
    const command = new commandModule.default([], {} as never)
    const logs: string[] = []
    vi.spyOn(command, 'log').mockImplementation((message?: string) => {
      logs.push(message ?? '')
    })

    await command.run()

    return {logs, promptSelect, promptConfirm, runRefresh}
  } finally {
    await rm(root, {recursive: true, force: true})
  }
}

function callsWith(mock: {mock: {calls: unknown[][]}}, message: string): number {
  return mock.mock.calls.filter(call => call[0] === message).length
}

describe('centralize update loop', () => {
  it('returns to the install picker after a sync when yes is answered', async () => {
    const {logs, promptSelect, promptConfirm, runRefresh} = await runUpdateScenario({backAnswers: [true, false]})

    expect(callsWith(promptSelect, PICKER_PROMPT)).toBe(2)
    expect(callsWith(promptSelect, MODE_PROMPT)).toBe(1)
    expect(callsWith(promptConfirm, BACK_PROMPT)).toBe(2)
    expect(runRefresh).toHaveBeenCalledWith(expect.any(String), false)
    expect(logs.filter(line => line.includes('Sync complete'))).toHaveLength(2)
  })

  it('exits without returning to the picker when no is answered', async () => {
    const {logs, promptSelect, promptConfirm, runRefresh} = await runUpdateScenario({backAnswers: [false]})

    expect(callsWith(promptSelect, PICKER_PROMPT)).toBe(1)
    expect(callsWith(promptConfirm, BACK_PROMPT)).toBe(1)
    expect(runRefresh).toHaveBeenCalledTimes(2)
    expect(logs.filter(line => line.includes('Sync complete'))).toHaveLength(1)
  })

  it('offers the prompt after a declined update', async () => {
    const {promptSelect, promptConfirm, runRefresh} = await runUpdateScenario({proceed: false, backAnswers: [false]})

    expect(callsWith(promptConfirm, BACK_PROMPT)).toBe(1)
    expect(callsWith(promptSelect, PICKER_PROMPT)).toBe(1)
    expect(runRefresh).toHaveBeenCalledTimes(1)
  })

  it('offers the prompt after an unchanged check', async () => {
    const {logs, promptConfirm} = await runUpdateScenario({
      installedSkills: ['vercel-a'],
      previewSkills: ['vercel-a'],
      backAnswers: [false]
    })

    expect(logs).toContain('Source repo checked. Centralized install unchanged.')
    expect(callsWith(promptConfirm, BACK_PROMPT)).toBe(1)
  })

  it('offers the prompt after a blocked source repo', async () => {
    const {promptSelect, promptConfirm, runRefresh} = await runUpdateScenario({dirtySource: true, backAnswers: [false]})

    expect(callsWith(promptConfirm, BACK_PROMPT)).toBe(1)
    expect(callsWith(promptSelect, PICKER_PROMPT)).toBe(1)
    expect(runRefresh).not.toHaveBeenCalled()
  })

  it('exits through the cancel message when cancelled at the back prompt', async () => {
    const {PromptCancelled, getCancelMessage} = await import('../src/lib/link/prompts.js')
    const {logs, promptSelect} = await runUpdateScenario({backAnswers: [new PromptCancelled()]})

    expect(callsWith(promptSelect, PICKER_PROMPT)).toBe(1)
    expect(logs).toContain(getCancelMessage())
  })

  it('reports no available updates without opening the picker', async () => {
    const {logs, promptSelect, promptConfirm, runRefresh} = await runUpdateScenario({noUpdates: true, backAnswers: []})

    expect(logs).toContain('No updates were found in local tracking branches.')
    expect(callsWith(promptSelect, PICKER_PROMPT)).toBe(0)
    expect(promptConfirm).not.toHaveBeenCalled()
    expect(runRefresh).not.toHaveBeenCalled()
  })

  it('does not ask when there are no installs to list', async () => {
    const {logs, promptConfirm} = await runUpdateScenario({noInstalls: true, backAnswers: []})

    expect(logs).toContain('No centralized installs were found.')
    expect(callsWith(promptConfirm, BACK_PROMPT)).toBe(0)
  })
})
