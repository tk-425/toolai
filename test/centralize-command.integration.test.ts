import {mkdtemp, mkdir, readFile, writeFile, rm, symlink} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {afterEach, describe, expect, it, vi} from 'vitest'

const CACHED_BEHIND = {state: 'behind', behindCount: 1, upstreamRef: 'origin/main'} as const
const BACK_PROMPT = 'Would you like to go back to the list again?'

afterEach(() => {
  vi.restoreAllMocks()
  vi.doUnmock('../src/lib/centralize/engine.js')
  vi.resetModules()
})

async function seedStandaloneRemovalStore(centralRoot: string, manifestPath: string, name: string): Promise<void> {
  const skillDir = join(centralRoot, name)
  await mkdir(skillDir, {recursive: true})
  await writeFile(join(skillDir, 'SKILL.md'), `---\nname: ${name}\n---\n`)
  await writeFile(
    join(skillDir, '.centralize-config.json'),
    JSON.stringify({
      mode: 'single-skill-direct-install',
      sourceRepo: '/repo/example',
      bundleName: name,
      prefix: '',
      installedSkills: [name]
    })
  )
  await writeFile(
    manifestPath,
    JSON.stringify({
      last_updated: '',
      skills: {[name]: {name, hash: 'h', status: 'pending', updatedAt: '', scannedAt: null}}
    })
  )
}

describe('centralize skills command', () => {
  it('exports the interactive command class', async () => {
    const command = await import('../src/commands/centralize/skills.js')
    expect(command.default).toBeDefined()
    expect(command.default.description).toContain('centralize')
  })

  it('parses publish preview json after a running-line prefix', async () => {
    const {parsePublishPreview} = await import('../src/lib/centralize/scripts.js')
    const preview = parsePublishPreview([
      'Running: bash /path/publish_skills.sh --dry-run /repo bundle prefix',
      '{',
      '  "mode": "multi-skill-bundle-with-symlinks",',
      '  "dryRun": true,',
      '  "bundleName": "bundle",',
      '  "prefix": "prefix-",',
      '  "discoveredSkills": ["a"],',
      '  "installedSkills": ["prefix-a"],',
      '  "publishedTo": "/central/bundle"',
      '}'
    ].join('\n'))

    expect(preview).toEqual(expect.objectContaining({
      mode: 'multi-skill-bundle-with-symlinks',
      bundleName: 'bundle',
      prefix: 'prefix-'
    }))
  })

  it('parses publish preview json with trailing noise and braces inside strings', async () => {
    const {parsePublishPreview} = await import('../src/lib/centralize/scripts.js')
    const preview = parsePublishPreview([
      'Running: publish preview',
      '{"mode":"multi-skill-bundle-with-symlinks","dryRun":true,"bundleName":"bundle","prefix":"prefix-","discoveredSkills":["a"],"installedSkills":["prefix-a"],"publishedTo":"/central/bundle-{1}"}',
      'done'
    ].join('\n'))

    expect(preview).toEqual(expect.objectContaining({
      bundleName: 'bundle',
      publishedTo: '/central/bundle-{1}'
    }))
  })

  it('re-previews after pull and prompts to update when new changes arrive', async () => {
    const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-update-'))
    const installRoot = join(root, 'agent-skills')

    await mkdir(installRoot, {recursive: true})
    await writeFile(
      join(installRoot, '.centralize-config.json'),
      JSON.stringify({
        mode: 'multi-skill-bundle-with-symlinks',
        sourceRepo: '/repo/vercel-labs/agent-skills',
        bundleName: 'agent-skills',
        prefix: 'vercel-',
        installedSkills: ['vercel-a']
      })
    )

    const promptSelect = vi.fn().mockResolvedValue(installRoot)
    const promptConfirm = vi.fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)
    const spinnerEvents: string[] = []
    const runRefresh = vi.fn()
      .mockResolvedValueOnce(JSON.stringify({
        mode: 'multi-skill-bundle-with-symlinks',
        dryRun: true,
        bundleName: 'agent-skills',
        prefix: 'vercel-',
        discoveredSkills: ['a', 'b'],
        installedSkills: ['vercel-a', 'vercel-b'],
        contentChangedSkills: [],
        publishedTo: installRoot
      }))
      .mockResolvedValueOnce('')

    vi.doMock('../src/lib/centralize/prompts.js', () => ({
      promptSelect,
      promptConfirm,
      promptInput: vi.fn(),
      buildModeChoices: vi.fn(),
      buildRepoSelectionChoices: vi.fn()
    }))
    vi.doMock('../src/lib/terminal/spinner.js', () => ({
      withSpinner: vi.fn(async (message: string, operation: () => Promise<unknown>) => {
        spinnerEvents.push(`start:${message}`)
        const result = await operation()
        spinnerEvents.push(`cleanup:${message}`)
        return result
      })
    }))
    vi.doMock('../src/lib/centralize/engine.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/centralize/engine.js')>('../src/lib/centralize/engine.js')
      return {
        ...actual,
        resolveCentralizedSourceRepo: vi.fn().mockResolvedValue('/repo/vercel-labs/agent-skills')
      }
    })
    vi.doMock('../src/lib/centralize/scripts.js', () => ({
      listCentralizedInstalls: vi.fn().mockResolvedValue([{
        kind: 'bundle',
        mode: 'multi-skill-bundle-with-symlinks',
        name: 'agent-skills',
        prefix: 'vercel-',
        sourceRepo: '/repo/vercel-labs/agent-skills',
        installedRoot: installRoot
      }]),
      inspectUpstreamStatus: vi.fn().mockResolvedValue({state: 'behind', behindCount: 1, upstreamRef: 'origin/main'}),
      parsePublishPreview: (output: string) => JSON.parse(output),
      pullLatest: vi.fn().mockResolvedValue('Updating old..new'),
      runPublish: vi.fn(),
      runRefresh
    }))
    vi.doMock('../src/lib/centralize/inspect.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/centralize/inspect.js')>('../src/lib/centralize/inspect.js')
      return {
        ...actual,
        inspectRepo: vi.fn().mockResolvedValue({isGitRepo: true})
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
      const log = vi.spyOn(command, 'log').mockImplementation(() => undefined)

      await command.run()

      expect(promptConfirm).toHaveBeenCalledTimes(3)
      expect(promptConfirm).toHaveBeenNthCalledWith(1, 'Pull latest changes from the source repo before previewing centralized changes?')
      expect(promptConfirm).toHaveBeenNthCalledWith(2, 'Proceed with update?')
      expect(promptConfirm).toHaveBeenNthCalledWith(3, 'Would you like to go back to the list again?', false)
      expect(spinnerEvents.indexOf('cleanup:Checking source repo updates')).toBeLessThan(spinnerEvents.indexOf('start:Pulling latest source changes'))
      expect(spinnerEvents.indexOf('cleanup:Pulling latest source changes')).toBeLessThan(spinnerEvents.indexOf('start:Previewing centralized changes'))
      expect(spinnerEvents.indexOf('cleanup:Previewing centralized changes')).toBeLessThan(spinnerEvents.indexOf('start:Refreshing centralized changes'))
      expect(runRefresh).toHaveBeenNthCalledWith(1, installRoot, true)
      expect(runRefresh).toHaveBeenNthCalledWith(2, installRoot, false)
      expect(log).toHaveBeenCalledWith(expect.stringContaining('Updating old..new'))
      expect(log).toHaveBeenCalledWith(expect.stringContaining('Sync complete'))
      expect(log).toHaveBeenCalledWith(expect.stringContaining('Centralized copy matches local source repo'))
      expect(log).not.toHaveBeenCalledWith(expect.stringContaining('Centralized install unchanged'))
    } finally {
      await rm(root, {recursive: true, force: true})
    }
  })

  it('does not offer an install that is already up to date after fetching', async () => {
    const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-update-noop-'))
    const installRoot = join(root, 'agent-skills')

    await mkdir(installRoot, {recursive: true})
    await writeFile(
      join(installRoot, '.centralize-config.json'),
      JSON.stringify({
        mode: 'multi-skill-bundle-with-symlinks',
        sourceRepo: '/repo/vercel-labs/agent-skills',
        bundleName: 'agent-skills',
        prefix: 'vercel-',
        installedSkills: ['vercel-a']
      })
    )

    const promptSelect = vi.fn()
      .mockResolvedValueOnce('update')
      .mockResolvedValueOnce(installRoot)
    const promptConfirm = vi.fn().mockResolvedValueOnce(false)
    const runRefresh = vi.fn().mockResolvedValueOnce(JSON.stringify({
      mode: 'multi-skill-bundle-with-symlinks',
      dryRun: true,
      bundleName: 'agent-skills',
      prefix: 'vercel-',
      discoveredSkills: ['a'],
      installedSkills: ['vercel-a'],
      contentChangedSkills: [],
      publishedTo: installRoot
    }))

    vi.doMock('../src/lib/centralize/prompts.js', () => ({
      promptSelect,
      promptConfirm,
      promptInput: vi.fn(),
      buildModeChoices: vi.fn(),
      buildRepoSelectionChoices: vi.fn()
    }))
    vi.doMock('../src/lib/centralize/scripts.js', () => ({
      listCentralizedInstalls: vi.fn().mockResolvedValue([{
        kind: 'bundle',
        mode: 'multi-skill-bundle-with-symlinks',
        name: 'agent-skills',
        prefix: 'vercel-',
        sourceRepo: '/repo/vercel-labs/agent-skills',
        installedRoot: installRoot
      }]),
      inspectUpstreamStatus: vi.fn().mockResolvedValue({state: 'up_to_date', behindCount: 0, upstreamRef: 'origin/main'}),
      parsePublishPreview: (output: string) => JSON.parse(output),
      pullLatest: vi.fn().mockResolvedValue('Already up to date.'),
      runPublish: vi.fn(),
      runRefresh
    }))
    vi.doMock('../src/lib/centralize/inspect.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/centralize/inspect.js')>('../src/lib/centralize/inspect.js')
      return {
        ...actual,
        inspectRepo: vi.fn().mockResolvedValue({isGitRepo: true})
      }
    })

    try {
      const commandModule = await import('../src/commands/centralize/skills.js')
      const command = new commandModule.default([], {} as never)
      const log = vi.spyOn(command, 'log').mockImplementation(() => undefined)

      await command.run()

      expect(promptSelect).toHaveBeenCalledTimes(1)
      expect(promptConfirm).not.toHaveBeenCalled()
      expect(runRefresh).not.toHaveBeenCalled()
      expect(log).toHaveBeenCalledWith('No upstream updates were confirmed.')
    } finally {
      await rm(root, {recursive: true, force: true})
    }
  })

  it('shows the stored source path instead of a configured default', async () => {
    const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-display-'))
    const installRoot = join(root, 'agent-skills')
    const configuredRepoRoot = '/configured/skills'
    const sourceRepo = '/ssd/skills/vercel-labs/agent-skills'

    await mkdir(installRoot, {recursive: true})
    await writeFile(
      join(installRoot, '.centralize-config.json'),
      JSON.stringify({
        mode: 'multi-skill-bundle-with-symlinks',
        sourceRepo,
        bundleName: 'agent-skills',
        prefix: 'vercel-',
        installedSkills: ['vercel-a']
      })
    )

    const promptSelect = vi.fn()
      .mockResolvedValueOnce('update')
      .mockResolvedValueOnce(installRoot)
    const promptConfirm = vi.fn().mockResolvedValueOnce(false)

    vi.doMock('../src/lib/centralize/prompts.js', () => ({
      promptSelect,
      promptConfirm,
      promptInput: vi.fn(),
      buildModeChoices: vi.fn().mockReturnValue([]),
      buildRepoSelectionChoices: vi.fn()
    }))
    vi.doMock('../src/lib/config/toolai-config.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/config/toolai-config.js')>('../src/lib/config/toolai-config.js')
      return {
        ...actual,
        getConfiguredCentralizeRepoRoots: vi.fn().mockResolvedValue([configuredRepoRoot]),
        getConfiguredSkillsRoot: vi.fn().mockResolvedValue('/central/skills')
      }
    })
    vi.doMock('../src/lib/centralize/engine.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/centralize/engine.js')>('../src/lib/centralize/engine.js')
      return {
        ...actual,
        resolveCentralizedSourceRepo: vi.fn().mockResolvedValue(sourceRepo)
      }
    })
    vi.doMock('../src/lib/centralize/scripts.js', () => ({
      listCentralizedInstalls: vi.fn().mockResolvedValue([{ 
        kind: 'bundle',
        mode: 'multi-skill-bundle-with-symlinks',
        name: 'agent-skills',
        prefix: 'vercel-',
        sourceRepo,
        installedRoot: installRoot
      }]),
      inspectUpstreamStatus: vi.fn().mockResolvedValue(CACHED_BEHIND),
      parsePublishPreview: (output: string) => JSON.parse(output),
      pullLatest: vi.fn(),
      runPublish: vi.fn(),
      runRefresh: vi.fn().mockResolvedValue(JSON.stringify({
        mode: 'multi-skill-bundle-with-symlinks',
        dryRun: true,
        bundleName: 'agent-skills',
        prefix: 'vercel-',
        discoveredSkills: ['a'],
        installedSkills: ['vercel-a'],
        contentChangedSkills: [],
        publishedTo: installRoot
      }))
    }))
    vi.doMock('../src/lib/centralize/inspect.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/centralize/inspect.js')>('../src/lib/centralize/inspect.js')
      return {
        ...actual,
        inspectRepo: vi.fn().mockResolvedValue({isGitRepo: true})
      }
    })

    try {
      const commandModule = await import('../src/commands/centralize/skills.js')
      const command = new commandModule.default([], {} as never)
      const log = vi.spyOn(command, 'log').mockImplementation(() => undefined)

      await command.run()

      expect(log).not.toHaveBeenCalledWith(expect.stringContaining(configuredRepoRoot))
      expect(log).toHaveBeenCalledWith('Remote updates are available (1 commit behind).')
      expect(promptSelect).toHaveBeenNthCalledWith(
        2,
        'Which centralized install would you like to update?',
        expect.arrayContaining([
          expect.objectContaining({
            value: installRoot,
            name: expect.stringContaining(sourceRepo)
          })
        ]),
        {filter: true}
      )
    } finally {
      await rm(root, {recursive: true, force: true})
    }
  })

  it('groups update choices by install kind and preserves the selected install root', async () => {
    const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-order-'))
    const selectedRoot = join(root, 'bundle-alpha')
    const installs = [
      {
        kind: 'standalone' as const,
        mode: 'single-skill-direct-install' as const,
        name: 'zeta',
        prefix: '',
        sourceRepo: '/repo/zeta',
        installedRoot: join(root, 'zeta')
      },
      {
        kind: 'bundle' as const,
        mode: 'multi-skill-bundle-with-symlinks' as const,
        name: 'zeta-bundle',
        prefix: '',
        sourceRepo: '/repo/zeta-bundle',
        installedRoot: join(root, 'bundle-zeta')
      },
      {
        kind: 'standalone' as const,
        mode: 'single-skill-direct-install' as const,
        name: 'alpha',
        prefix: '',
        sourceRepo: '/repo/alpha',
        installedRoot: join(root, 'alpha')
      },
      {
        kind: 'bundle' as const,
        mode: 'multi-skill-bundle-with-symlinks' as const,
        name: 'alpha-bundle',
        prefix: '',
        sourceRepo: '/repo/alpha-bundle',
        installedRoot: selectedRoot
      }
    ]

    await mkdir(selectedRoot, {recursive: true})
    await writeFile(join(selectedRoot, '.centralize-config.json'), JSON.stringify({
      mode: 'multi-skill-bundle-with-symlinks',
      bundleName: 'alpha-bundle',
      prefix: '',
      installedSkills: ['alpha']
    }))

    const promptSelect = vi.fn()
      .mockResolvedValueOnce('update')
      .mockResolvedValueOnce(selectedRoot)
    const promptConfirm = vi.fn().mockResolvedValueOnce(false)
    const runRefresh = vi.fn().mockResolvedValueOnce(JSON.stringify({
      mode: 'multi-skill-bundle-with-symlinks',
      dryRun: true,
      bundleName: 'alpha-bundle',
      prefix: '',
      discoveredSkills: ['alpha'],
      installedSkills: ['alpha'],
      contentChangedSkills: ['alpha'],
      publishedTo: selectedRoot
    }))

    vi.doMock('../src/lib/centralize/prompts.js', () => ({
      promptSelect,
      promptConfirm,
      promptInput: vi.fn(),
      buildModeChoices: vi.fn(),
      buildRepoSelectionChoices: vi.fn()
    }))
    vi.doMock('../src/lib/centralize/scripts.js', () => ({
      listCentralizedInstalls: vi.fn().mockResolvedValue(installs),
      inspectUpstreamStatus: vi.fn().mockResolvedValue(CACHED_BEHIND),
      parsePublishPreview: (output: string) => JSON.parse(output),
      pullLatest: vi.fn(),
      runPublish: vi.fn(),
      runRefresh
    }))
    vi.doMock('../src/lib/centralize/engine.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/centralize/engine.js')>('../src/lib/centralize/engine.js')
      return {...actual, resolveCentralizedSourceRepo: vi.fn(async (installedRoot: string) => installs.find(install => install.installedRoot === installedRoot)?.sourceRepo)}
    })
    vi.doMock('../src/lib/centralize/inspect.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/centralize/inspect.js')>('../src/lib/centralize/inspect.js')
      return {...actual, inspectRepo: vi.fn().mockResolvedValue({isGitRepo: false, hasWorkingTreeChanges: false})}
    })

    try {
      const commandModule = await import('../src/commands/centralize/skills.js')
      const command = new commandModule.default([], {} as never)
      vi.spyOn(command, 'log').mockImplementation(() => undefined)

      await command.run()

      const choices = promptSelect.mock.calls[1][1] as Array<{name: string; value: string}>
      expect(choices.map(choice => choice.name)).toEqual([
        '[Bundle] alpha-bundle prefix: "" /repo/alpha-bundle',
        '[Bundle] zeta-bundle prefix: "" /repo/zeta-bundle',
        '[Standalone] alpha prefix: "" /repo/alpha',
        '[Standalone] zeta prefix: "" /repo/zeta'
      ])
      expect(choices.map(choice => choice.value)).toEqual([
        selectedRoot,
        join(root, 'bundle-zeta'),
        join(root, 'alpha'),
        join(root, 'zeta')
      ])
      expect(runRefresh).toHaveBeenCalledWith(selectedRoot, true)
    } finally {
      await rm(root, {recursive: true, force: true})
    }
  })

  it('filters refresh installs by name through the searchable picker', async () => {
    const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-refresh-filter-'))
    const selectedRoot = join(root, 'devflow')
    const installs = [
      {
        kind: 'bundle' as const,
        mode: 'multi-skill-bundle-with-symlinks' as const,
        name: 'devflow',
        prefix: 'devflow-',
        sourceRepo: '/repo/devflow',
        installedRoot: selectedRoot
      },
      {
        kind: 'standalone' as const,
        mode: 'single-skill-direct-install' as const,
        name: 'archify',
        prefix: '',
        sourceRepo: '/repo/archify',
        installedRoot: join(root, 'archify')
      }
    ]

    await mkdir(selectedRoot, {recursive: true})
    await writeFile(join(selectedRoot, '.centralize-config.json'), JSON.stringify({
      mode: 'multi-skill-bundle-with-symlinks',
      sourceRepo: '/repo/devflow',
      bundleName: 'devflow',
      prefix: 'devflow-',
      installedSkills: ['devflow-a']
    }))

    const promptSelect = vi.fn().mockResolvedValueOnce('refresh')
    const promptSearchSelect = vi.fn().mockResolvedValueOnce(selectedRoot)
    const promptConfirm = vi.fn().mockResolvedValueOnce(false)
    const runRefresh = vi.fn().mockResolvedValueOnce(JSON.stringify({
      mode: 'multi-skill-bundle-with-symlinks',
      dryRun: true,
      bundleName: 'devflow',
      prefix: 'devflow-',
      discoveredSkills: ['devflow-a', 'devflow-b'],
      installedSkills: ['devflow-a'],
      contentChangedSkills: ['devflow-a'],
      publishedTo: selectedRoot
    }))

    vi.doMock('../src/lib/centralize/prompts.js', () => ({
      promptSelect,
      promptSearchSelect,
      promptConfirm,
      promptInput: vi.fn(),
      buildModeChoices: vi.fn(),
      buildRepoSelectionChoices: vi.fn()
    }))
    vi.doMock('../src/lib/centralize/scripts.js', () => ({
      listCentralizedInstalls: vi.fn().mockResolvedValue(installs),
      parsePublishPreview: (output: string) => JSON.parse(output),
      pullLatest: vi.fn(),
      runPublish: vi.fn(),
      runRefresh
    }))
    vi.doMock('../src/lib/centralize/engine.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/centralize/engine.js')>('../src/lib/centralize/engine.js')
      return {...actual, resolveCentralizedSourceRepo: vi.fn(async (installedRoot: string) => installs.find(install => install.installedRoot === installedRoot)?.sourceRepo)}
    })

    try {
      const commandModule = await import('../src/commands/centralize/skills.js')
      const command = new commandModule.default([], {} as never)
      vi.spyOn(command, 'log').mockImplementation(() => undefined)

      await command.run()

      expect(promptSearchSelect).toHaveBeenCalledTimes(1)
      expect(promptSearchSelect.mock.calls[0][0]).toBe('Which centralized install would you like to refresh from local source?')
      expect(promptSearchSelect.mock.calls[0][1]).toBe(2)
      const source = promptSearchSelect.mock.calls[0][2] as (term: string) => Array<{name: string; value: string}>
      expect(source('').map(choice => choice.value)).toEqual([selectedRoot, join(root, 'archify')])
      expect(source('ARCHIFY').map(choice => choice.value)).toEqual([join(root, 'archify')])
      expect(source('devflow').map(choice => choice.value)).toEqual([selectedRoot])
      expect(source('zzz-none')).toEqual([])
      expect(runRefresh).toHaveBeenCalledTimes(1)
      expect(runRefresh).toHaveBeenCalledWith(selectedRoot, true)
    } finally {
      await rm(root, {recursive: true, force: true})
    }
  })

  it('waits for a fresh fetch before deciding which installs to offer', async () => {
    const {promisify} = await import('node:util')
    const repo = '/repo/orca'
    const install = {
      kind: 'standalone', mode: 'single-skill-direct-install', name: 'orca', prefix: '', sourceRepo: repo, installedRoot: '/central/orca'
    }
    let reportFirst!: (event: 'picker' | 'fetch') => void
    let releaseFetch!: () => void
    let fetched = false
    const first = new Promise<'picker' | 'fetch'>(resolve => { reportFirst = resolve })
    const fetch = new Promise<void>(resolve => { releaseFetch = resolve })
    const stopAtPicker = new Error('stop after picker opens')
    const promptSelect = vi.fn().mockResolvedValueOnce('update').mockImplementationOnce(async () => {
      reportFirst('picker')
      throw stopAtPicker
    })

    vi.doMock('node:child_process', async () => ({
      ...await vi.importActual<typeof import('node:child_process')>('node:child_process'),
      execFile: Object.assign(vi.fn(), {
        [promisify.custom]: async (_file: string, args: string[]) => {
          if (args.includes('fetch')) {
            reportFirst('fetch')
            await fetch
            fetched = true
          }
          return {stdout: args.includes('rev-parse') ? 'origin/main\n' : `0\t${fetched ? 1 : 0}\n`, stderr: ''}
        }
      })
    }))
    vi.doMock('../src/lib/centralize/prompts.js', () => ({promptSelect, buildModeChoices: vi.fn()}))
    vi.doMock('../src/lib/centralize/scripts.js', async () => ({
      ...await vi.importActual<typeof import('../src/lib/centralize/scripts.js')>('../src/lib/centralize/scripts.js'),
      listCentralizedInstalls: vi.fn().mockResolvedValue([install])
    }))
    vi.doMock('../src/lib/centralize/engine.js', async () => ({
      ...await vi.importActual<typeof import('../src/lib/centralize/engine.js')>('../src/lib/centralize/engine.js'),
      resolveCentralizedSourceRepo: vi.fn().mockResolvedValue(repo)
    }))
    vi.doMock('../src/lib/config/toolai-config.js', async () => ({
      ...await vi.importActual<typeof import('../src/lib/config/toolai-config.js')>('../src/lib/config/toolai-config.js'),
      getConfiguredCentralizeRepoRoots: vi.fn().mockResolvedValue(['/repo'])
    }))

    try {
      const {default: CentralizeSkills} = await import('../src/commands/centralize/skills.js')
      const command = new CentralizeSkills([], {} as never)
      vi.spyOn(command, 'log').mockImplementation(() => undefined)
      const run = command.run().then(() => undefined, (error: unknown) => error)
      const firstEvent = await Promise.race([first, run])
      releaseFetch()
      expect(await run).toBe(stopAtPicker)
      expect(firstEvent).toBe('fetch')
    } finally {
      releaseFetch()
      vi.doUnmock('node:child_process')
      vi.doUnmock('../src/lib/centralize/prompts.js')
      vi.doUnmock('../src/lib/centralize/scripts.js')
      vi.doUnmock('../src/lib/config/toolai-config.js')
    }
  })

  it('filters by fresh upstream status, shares source checks, and reports failures', async () => {
    const installs = [
      {kind: 'bundle', mode: 'multi-skill-bundle-with-symlinks', name: 'alpha-bundle', prefix: '', sourceRepo: '/repo/alpha', installedRoot: '/central/alpha-bundle'},
      {kind: 'standalone', mode: 'single-skill-direct-install', name: 'alpha', prefix: '', sourceRepo: '/repo/alpha', installedRoot: '/central/alpha'},
      {kind: 'standalone', mode: 'single-skill-direct-install', name: 'gamma', prefix: '', sourceRepo: '/repo/gamma', installedRoot: '/central/gamma'},
      {kind: 'standalone', mode: 'single-skill-direct-install', name: 'zeta', prefix: '', sourceRepo: '/repo/zeta', installedRoot: '/central/zeta'},
      {kind: 'standalone', mode: 'single-skill-direct-install', name: 'local', prefix: '', sourceRepo: '/repo/local', installedRoot: '/central/local'}
    ]
    let listedChoices: Array<{name: string}> = []
    const promptSelect = vi.fn()
      .mockResolvedValueOnce('update')
      .mockImplementationOnce(async (_message: string, choices: Array<{name: string}>) => {
        listedChoices = choices
        throw new Error('stop after list')
      })
    const inspectUpstreamStatus = vi.fn(async (repo: string) => {
      if (repo === '/repo/alpha') return CACHED_BEHIND
      if (repo === '/repo/gamma') return {state: 'check_failed', message: 'offline'}
      if (repo === '/repo/local') return {state: 'no_upstream'}
      return {state: 'up_to_date'}
    })

    vi.doMock('../src/lib/centralize/prompts.js', () => ({
      promptSelect,
      promptConfirm: vi.fn(),
      promptInput: vi.fn(),
      buildModeChoices: vi.fn(),
      buildRepoSelectionChoices: vi.fn()
    }))
    vi.doMock('../src/lib/centralize/scripts.js', () => ({
      listCentralizedInstalls: vi.fn().mockResolvedValue(installs),
      inspectUpstreamStatus,
      parsePublishPreview: (output: string) => JSON.parse(output),
      pullLatest: vi.fn(),
      runPublish: vi.fn(),
      runRefresh: vi.fn()
    }))
    vi.doMock('../src/lib/centralize/engine.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/centralize/engine.js')>('../src/lib/centralize/engine.js')
      return {...actual, resolveCentralizedSourceRepo: vi.fn(async (installedRoot: string) => installs.find(install => install.installedRoot === installedRoot)?.sourceRepo)}
    })
    vi.doMock('../src/lib/centralize/inspect.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/centralize/inspect.js')>('../src/lib/centralize/inspect.js')
      return {...actual, inspectRepo: vi.fn().mockResolvedValue({isGitRepo: false, hasWorkingTreeChanges: false})}
    })

    const commandModule = await import('../src/commands/centralize/skills.js')
    const command = new commandModule.default([], {} as never)
    const log = vi.spyOn(command, 'log').mockImplementation(() => undefined)

    await expect(command.run()).rejects.toThrow('stop after list')

    expect(inspectUpstreamStatus.mock.calls).toEqual([
      ['/repo/alpha'], ['/repo/gamma'], ['/repo/zeta'], ['/repo/local']
    ])
    expect(log).toHaveBeenCalledWith('Could not check upstream for /repo/gamma.')
    expect(listedChoices.map(choice => choice.name)).toEqual([
      '[Bundle] alpha-bundle prefix: "" /repo/alpha',
      '[Standalone] alpha prefix: "" /repo/alpha'
    ])
  })

  it('prompts to update when skill contents changed without skill name changes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-content-change-'))
    const installRoot = join(root, 'agent-skills')

    await mkdir(installRoot, {recursive: true})
    await writeFile(
      join(installRoot, '.centralize-config.json'),
      JSON.stringify({
        mode: 'multi-skill-bundle-with-symlinks',
        sourceRepo: '/repo/vercel-labs/agent-skills',
        bundleName: 'agent-skills',
        prefix: 'vercel-',
        installedSkills: ['vercel-a']
      })
    )

    const promptSelect = vi.fn()
      .mockResolvedValueOnce('update')
      .mockResolvedValueOnce(installRoot)
    const promptConfirm = vi.fn().mockResolvedValueOnce(true)
    const runRefresh = vi.fn()
      .mockResolvedValueOnce(JSON.stringify({
        mode: 'multi-skill-bundle-with-symlinks',
        dryRun: true,
        bundleName: 'agent-skills',
        prefix: 'vercel-',
        discoveredSkills: ['a'],
        installedSkills: ['vercel-a'],
        contentChangedSkills: ['vercel-a'],
        publishedTo: installRoot
      }))
      .mockResolvedValueOnce('')

    vi.doMock('../src/lib/centralize/prompts.js', () => ({
      promptSelect,
      promptConfirm,
      promptInput: vi.fn(),
      buildModeChoices: vi.fn(),
      buildRepoSelectionChoices: vi.fn()
    }))
    vi.doMock('../src/lib/centralize/scripts.js', () => ({
      listCentralizedInstalls: vi.fn().mockResolvedValue([{
        kind: 'bundle',
        mode: 'multi-skill-bundle-with-symlinks',
        name: 'agent-skills',
        prefix: 'vercel-',
        sourceRepo: '/repo/vercel-labs/agent-skills',
        installedRoot: installRoot
      }]),
      inspectUpstreamStatus: vi.fn().mockResolvedValue(CACHED_BEHIND),
      parsePublishPreview: (output: string) => JSON.parse(output),
      pullLatest: vi.fn(),
      runPublish: vi.fn(),
      runRefresh
    }))
    vi.doMock('../src/lib/centralize/inspect.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/centralize/inspect.js')>('../src/lib/centralize/inspect.js')
      return {
        ...actual,
        inspectRepo: vi.fn().mockResolvedValue({isGitRepo: false, hasWorkingTreeChanges: false})
      }
    })
    vi.doMock('../src/lib/centralize/verify.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/centralize/verify.js')>('../src/lib/centralize/verify.js')
      return {
        ...actual,
        verifyInstallContentMatchesSource: vi.fn().mockResolvedValue({ok: false, checkedPaths: [installRoot], failures: [`${installRoot}/vercel-a`]})
      }
    })

    try {
      const commandModule = await import('../src/commands/centralize/skills.js')
      const command = new commandModule.default([], {} as never)
      const log = vi.spyOn(command, 'log').mockImplementation(() => undefined)

      await command.run()

      expect(promptConfirm).toHaveBeenCalledWith('Proceed with update?')
      expect(runRefresh).toHaveBeenNthCalledWith(1, installRoot, true)
      expect(runRefresh).toHaveBeenNthCalledWith(2, installRoot, false)
      expect(log).toHaveBeenCalledWith(expect.stringContaining('Updated skills'))
      expect(log).toHaveBeenCalledWith(expect.stringContaining('Sync complete'))
      expect(log).toHaveBeenCalledWith(expect.stringContaining('does not match local source repo'))
    } finally {
      await rm(root, {recursive: true, force: true})
    }
  })

  it('reports successful post-update verification for prefixed bundle members', async () => {
    const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-verify-success-'))
    const installRoot = join(root, 'ui-ux-pro-max-skill')

    await mkdir(installRoot, {recursive: true})
    await writeFile(
      join(installRoot, '.centralize-config.json'),
      JSON.stringify({
        mode: 'multi-skill-bundle-with-symlinks',
        sourceRepo: '/repo/ui-ux-pro-max-skill',
        bundleName: 'ui-ux-pro-max-skill',
        prefix: 'uipro-',
        discoveredSkills: ['ui-ux-pro-max'],
        installedSkills: ['uipro-ui-ux-pro-max']
      })
    )

    const promptSelect = vi.fn()
      .mockResolvedValueOnce('update')
      .mockResolvedValueOnce(installRoot)
    const promptConfirm = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(true)
    const runRefresh = vi.fn()
      .mockResolvedValueOnce(JSON.stringify({
        mode: 'multi-skill-bundle-with-symlinks',
        dryRun: true,
        bundleName: 'ui-ux-pro-max-skill',
        prefix: 'uipro-',
        discoveredSkills: ['ui-ux-pro-max'],
        installedSkills: ['uipro-ui-ux-pro-max'],
        contentChangedSkills: ['uipro-ui-ux-pro-max'],
        publishedTo: installRoot
      }))
      .mockResolvedValueOnce('')

    vi.doMock('../src/lib/centralize/prompts.js', () => ({
      promptSelect,
      promptConfirm,
      promptInput: vi.fn(),
      buildModeChoices: vi.fn(),
      buildRepoSelectionChoices: vi.fn()
    }))
    vi.doMock('../src/lib/centralize/scripts.js', () => ({
      listCentralizedInstalls: vi.fn().mockResolvedValue([{
        kind: 'bundle',
        mode: 'multi-skill-bundle-with-symlinks',
        name: 'ui-ux-pro-max-skill',
        prefix: 'uipro-',
        sourceRepo: '/repo/ui-ux-pro-max-skill',
        installedRoot: installRoot
      }]),
      inspectUpstreamStatus: vi.fn().mockResolvedValue(CACHED_BEHIND),
      parsePublishPreview: (output: string) => JSON.parse(output),
      pullLatest: vi.fn(),
      runPublish: vi.fn(),
      runRefresh
    }))
    vi.doMock('../src/lib/centralize/inspect.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/centralize/inspect.js')>('../src/lib/centralize/inspect.js')
      return {
        ...actual,
        inspectRepo: vi.fn().mockResolvedValue({isGitRepo: true, hasWorkingTreeChanges: false})
      }
    })
    vi.doMock('../src/lib/centralize/verify.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/centralize/verify.js')>('../src/lib/centralize/verify.js')
      return {
        ...actual,
        verifyInstallContentMatchesSource: vi.fn().mockResolvedValue({ok: true, checkedPaths: [`${installRoot}/uipro-ui-ux-pro-max`], failures: []})
      }
    })

    try {
      const commandModule = await import('../src/commands/centralize/skills.js')
      const command = new commandModule.default([], {} as never)
      const log = vi.spyOn(command, 'log').mockImplementation(() => undefined)

      await command.run()

      expect(promptConfirm).toHaveBeenCalledWith('Proceed with update?')
      expect(log).toHaveBeenCalledWith(expect.stringContaining('Centralized copy matches local source repo'))
      expect(log).not.toHaveBeenCalledWith(expect.stringContaining('does not match local source repo'))
    } finally {
      await rm(root, {recursive: true, force: true})
    }
  })

  it('heals stale stored sourceRepo paths before update inspection and preview', async () => {
    const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-stale-update-'))
    const sourceRepo = join(root, 'repo')
    const healedSourceRepo = join(sourceRepo, 'skill')
    const installRoot = join(root, 'impeccable')

    await mkdir(healedSourceRepo, {recursive: true})
    await writeFile(join(healedSourceRepo, 'SKILL.md'), '---\nname: impeccable\n---\n')
    await mkdir(join(sourceRepo, '.claude', 'skills', 'impeccable'), {recursive: true})
    await writeFile(join(sourceRepo, '.claude', 'skills', 'impeccable', 'SKILL.md'), '---\nname: impeccable\n---\n')
    await mkdir(installRoot, {recursive: true})
    await writeFile(
      join(installRoot, '.centralize-config.json'),
      JSON.stringify({
        mode: 'multi-skill-bundle-with-symlinks',
        sourceRepo: join(sourceRepo, 'source'),
        bundleName: 'impeccable',
        prefix: 'i-',
        discoveredSkills: ['impeccable'],
        installedSkills: ['i-impeccable']
      })
    )

    const promptSelect = vi.fn()
      .mockResolvedValueOnce('update')
      .mockResolvedValueOnce(installRoot)
    const runRefresh = vi.fn().mockResolvedValueOnce(JSON.stringify({
      mode: 'multi-skill-bundle-with-symlinks',
      dryRun: true,
      bundleName: 'impeccable',
      prefix: 'i-',
      discoveredSkills: ['impeccable'],
      installedSkills: ['i-impeccable'],
      contentChangedSkills: [],
      publishedTo: installRoot
    }))

    vi.doMock('../src/lib/centralize/prompts.js', () => ({
      promptSelect,
      promptConfirm: vi.fn(),
      promptInput: vi.fn(),
      buildModeChoices: vi.fn(),
      buildRepoSelectionChoices: vi.fn()
    }))
    vi.doMock('../src/lib/centralize/scripts.js', () => ({
      listCentralizedInstalls: vi.fn().mockResolvedValue([{
        kind: 'bundle',
        mode: 'multi-skill-bundle-with-symlinks',
        name: 'impeccable',
        prefix: 'i-',
        sourceRepo: join(sourceRepo, 'source'),
        installedRoot: installRoot
      }]),
      inspectUpstreamStatus: vi.fn().mockResolvedValue(CACHED_BEHIND),
      parsePublishPreview: (output: string) => JSON.parse(output),
      pullLatest: vi.fn(),
      runPublish: vi.fn(),
      runRefresh
    }))
    vi.doMock('../src/lib/centralize/inspect.js', async () => await vi.importActual<typeof import('../src/lib/centralize/inspect.js')>('../src/lib/centralize/inspect.js'))
    try {
      const commandModule = await import('../src/commands/centralize/skills.js')
      const command = new commandModule.default([], {} as never)
      const log = vi.spyOn(command, 'log').mockImplementation(() => undefined)

      await command.run()

      expect(runRefresh).toHaveBeenCalledWith(installRoot, true)
      expect(log).toHaveBeenCalledWith(expect.stringContaining(healedSourceRepo))
      expect(log).not.toHaveBeenCalledWith(expect.stringContaining(join(sourceRepo, 'source')))
    } finally {
      await rm(root, {recursive: true, force: true})
    }
  })

  it('blocks update when the source repo has local changes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-dirty-source-'))
    const installRoot = join(root, 'agent-skills')

    await mkdir(installRoot, {recursive: true})
    await writeFile(
      join(installRoot, '.centralize-config.json'),
      JSON.stringify({
        mode: 'multi-skill-bundle-with-symlinks',
        sourceRepo: '/repo/vercel-labs/agent-skills',
        bundleName: 'agent-skills',
        prefix: 'vercel-',
        installedSkills: ['vercel-a']
      })
    )

    const promptSelect = vi.fn()
      .mockResolvedValueOnce('update')
      .mockResolvedValueOnce(installRoot)

    const runRefresh = vi.fn()

    vi.doMock('../src/lib/centralize/prompts.js', () => ({
      promptSelect,
      promptConfirm: vi.fn(),
      promptInput: vi.fn(),
      buildModeChoices: vi.fn(),
      buildRepoSelectionChoices: vi.fn()
    }))
    vi.doMock('../src/lib/centralize/scripts.js', () => ({
      listCentralizedInstalls: vi.fn().mockResolvedValue([{
        kind: 'bundle',
        mode: 'multi-skill-bundle-with-symlinks',
        name: 'agent-skills',
        prefix: 'vercel-',
        sourceRepo: '/repo/vercel-labs/agent-skills',
        installedRoot: installRoot
      }]),
      inspectUpstreamStatus: vi.fn().mockResolvedValue(CACHED_BEHIND),
      parsePublishPreview: (output: string) => JSON.parse(output),
      pullLatest: vi.fn(),
      runPublish: vi.fn(),
      runRefresh
    }))
    vi.doMock('../src/lib/centralize/inspect.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/centralize/inspect.js')>('../src/lib/centralize/inspect.js')
      return {
        ...actual,
        inspectRepo: vi.fn().mockResolvedValue({isGitRepo: true, hasWorkingTreeChanges: true})
      }
    })

    try {
      const commandModule = await import('../src/commands/centralize/skills.js')
      const command = new commandModule.default([], {} as never)
      const log = vi.spyOn(command, 'log').mockImplementation(() => undefined)

      await command.run()

      expect(runRefresh).not.toHaveBeenCalled()
      expect(log).toHaveBeenCalledWith(expect.stringContaining('Source repo has local changes'))
    } finally {
      await rm(root, {recursive: true, force: true})
    }
  })

  it.each(['partial', 'fully covered', 'custom path'] as const)('handles configured skill coverage: %s', async scenario => {
    const root = await mkdtemp(join(tmpdir(), 'toolai-add-coverage-'))
    const centralRoot = join(root, 'central')
    const repoRoot = join(root, 'repos')
    const repoPicker = 'What is the source repo path you would like to centralize skills from?'
    const choice = (name: string) => ({name, value: name})
    const seedSkill = async (dir: string, name: string) => {
      await mkdir(dir, {recursive: true})
      await writeFile(join(dir, 'SKILL.md'), `---\nname: ${name}\n---\n`)
    }
    const seedRepo = async (dir: string, ...names: string[]) => {
      const repo = join(repoRoot, dir)
      await mkdir(join(repo, '.git'), {recursive: true})
      for (const name of names) await seedSkill(names.length === 1 ? repo : join(repo, 'skills', name), name)
      return repo
    }

    try {
      const standalone = join(centralRoot, 'team-review')
      const bundle = join(centralRoot, 'workflows')
      await seedSkill(standalone, 'team-review')
      await seedSkill(join(bundle, 'team-check'), 'team-check')
      await seedSkill(join(centralRoot, 'manual-folder'), 'manual')
      await symlink('workflows/team-check', join(centralRoot, 'team-check'))
      await symlink('workflows/team-missing', join(centralRoot, 'team-missing'))
      await writeFile(join(standalone, '.centralize-config.json'), JSON.stringify({
        mode: 'single-skill-direct-install', prefix: 'team', discoveredSkills: ['review'], installedSkills: ['team-review']
      }))
      await writeFile(join(bundle, '.centralize-config.json'), JSON.stringify({
        mode: 'multi-skill-bundle-with-symlinks', prefix: 'team',
        discoveredSkills: ['check', 'missing'], installedSkills: ['team-check', 'team-missing']
      }))

      const installed = await seedRepo('installed-standalone', 'review')
      await seedRepo('installed-bundle', 'check', 'manual')
      const available: string[] = []
      if (scenario === 'partial') {
        // Create these in reverse order; discovery should still sort the remaining choices.
        const mixed = await seedRepo('z-mixed', 'check', 'missing')
        const fresh = await seedRepo('a-fresh', 'fresh')
        available.push(fresh, mixed)
      }

      const promptSelect = vi.fn().mockResolvedValueOnce('add')
        .mockResolvedValueOnce(scenario === 'custom path' ? 'custom' : 'configured')
      if (scenario === 'partial') promptSelect.mockResolvedValueOnce(available[0])
      promptSelect.mockResolvedValueOnce('none')
      const promptConfirm = vi.fn().mockResolvedValue(false)
      const promptInput = vi.fn().mockResolvedValue(installed)
      vi.doMock('../src/lib/centralize/prompts.js', async () => ({
        ...await vi.importActual<typeof import('../src/lib/centralize/prompts.js')>('../src/lib/centralize/prompts.js'),
        promptSelect, promptConfirm, promptInput
      }))
      vi.doMock('../src/lib/config/toolai-config.js', async () => ({
        ...await vi.importActual<typeof import('../src/lib/config/toolai-config.js')>('../src/lib/config/toolai-config.js'),
        getConfiguredSkillsRoot: vi.fn().mockResolvedValue(centralRoot),
        getConfiguredCentralizeRepoRoots: vi.fn().mockResolvedValue([repoRoot])
      }))
      vi.doUnmock('../src/lib/centralize/inspect.js')

      const {default: CentralizeSkills} = await import('../src/commands/centralize/skills.js')
      const command = new CentralizeSkills([], {} as never)
      const log = vi.spyOn(command, 'log').mockImplementation(() => undefined)
      await command.run()

      if (scenario === 'partial') {
        expect(promptSelect).toHaveBeenCalledWith(repoPicker, available.map(choice))
      } else {
        expect(promptSelect.mock.calls.map(([message]) => message)).not.toContain(repoPicker)
      }
      if (scenario === 'fully covered') {
        expect(log).toHaveBeenCalledWith(expect.stringContaining('All skills from configured repos are already present'))
        expect(promptConfirm.mock.calls).toEqual([[BACK_PROMPT, false]])
      } else {
        expect(promptConfirm).toHaveBeenCalledWith('Proceed with publish?')
      }
      if (scenario === 'custom path') expect(promptInput).toHaveBeenCalledWith('Enter the source repo path')
    } finally {
      vi.doUnmock('../src/lib/centralize/prompts.js')
      vi.doUnmock('../src/lib/config/toolai-config.js')
      await rm(root, {recursive: true, force: true})
    }
  })

  it('returns to the source-repo chooser after configured repos cannot be used', async () => {
    const promptSelect = vi.fn()
      .mockResolvedValueOnce('add')
      .mockResolvedValue('configured')
    const promptConfirm = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false)

    vi.doMock('../src/lib/centralize/prompts.js', () => ({
      promptSelect,
      promptConfirm,
      promptInput: vi.fn(),
      buildModeChoices: vi.fn(),
      buildRepoSelectionChoices: vi.fn().mockReturnValue([])
    }))
    vi.doMock('../src/lib/config/toolai-config.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/config/toolai-config.js')>('../src/lib/config/toolai-config.js')
      return {
        ...actual,
        ToolaiConfigError: class ToolaiConfigError extends Error {},
        getConfiguredSkillsRoot: vi.fn().mockResolvedValue('/central/skills')
      }
    })
    vi.doMock('../src/lib/centralize/inspect.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/centralize/inspect.js')>('../src/lib/centralize/inspect.js')
      const {ToolaiConfigError} = await import('../src/lib/config/toolai-config.js')
      return {
        ...actual,
        discoverConfiguredRepos: vi.fn().mockRejectedValue(new ToolaiConfigError('toolai is not initialized. Run toolai init first.'))
      }
    })

    const commandModule = await import('../src/commands/centralize/skills.js')
    const command = new commandModule.default([], {} as never)
    const log = vi.spyOn(command, 'log').mockImplementation(() => undefined)

    await command.run()

    expect(log).toHaveBeenCalledWith(expect.stringContaining('toolai is not initialized. Run toolai init first.'))
    expect(promptSelect.mock.calls.map(([message]) => message)).toEqual([
      'What would you like to do?',
      'How would you like to choose the source repo?',
      'How would you like to choose the source repo?'
    ])
    expect(promptConfirm.mock.calls).toEqual([[BACK_PROMPT, false], [BACK_PROMPT, false]])
  })

  it('dispatches remove mode through the remove flow and summarizes', async () => {
    const promptSelect = vi.fn()
      .mockResolvedValueOnce('remove')
      .mockResolvedValueOnce('standalone:my-skill')
    const promptConfirm = vi.fn().mockResolvedValueOnce(true)

    const enumerateRemovalTargets = vi.fn().mockResolvedValue([{kind: 'standalone', name: 'my-skill'}])
    const buildRemovalPlan = vi.fn().mockResolvedValue({
      target: {kind: 'standalone', name: 'my-skill'},
      paths: ['/central/my-skill'],
      manifestEntries: ['my-skill']
    })
    const executeRemoval = vi.fn().mockResolvedValue({
      target: {kind: 'standalone', name: 'my-skill'},
      removedPaths: ['/central/my-skill'],
      removedManifestEntries: ['my-skill'],
      skippedPaths: []
    })

    vi.doMock('../src/lib/centralize/prompts.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/centralize/prompts.js')>('../src/lib/centralize/prompts.js')
      return {...actual, promptSelect, promptConfirm, promptInput: vi.fn()}
    })
    vi.doMock('../src/lib/centralize/engine.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/centralize/engine.js')>('../src/lib/centralize/engine.js')
      return {...actual, enumerateRemovalTargets, buildRemovalPlan, executeRemoval, resolveCentralizedSourceRepo: vi.fn()}
    })
    vi.doMock('../src/lib/terminal/spinner.js', () => ({
      withSpinner: vi.fn(async (_message: string, operation: () => Promise<unknown>) => operation())
    }))

    const commandModule = await import('../src/commands/centralize/skills.js')
    const command = new commandModule.default([], {} as never)
    const log = vi.spyOn(command, 'log').mockImplementation(() => undefined)

    await command.run()

    expect(promptSelect).toHaveBeenNthCalledWith(1, 'What would you like to do?', expect.any(Array))
    expect(promptSelect).toHaveBeenNthCalledWith(2, 'Which centralized install would you like to remove?', expect.any(Array), {filter: true})
    expect(promptConfirm).toHaveBeenCalledWith('Proceed with removal?')
    expect(enumerateRemovalTargets).toHaveBeenCalledTimes(1)
    expect(buildRemovalPlan).toHaveBeenCalledWith({kind: 'standalone', name: 'my-skill'})
    expect(executeRemoval).toHaveBeenCalledTimes(1)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('Removal preview'))
    expect(log).toHaveBeenCalledWith(expect.stringContaining('Removal complete'))
  })

  it('dispatches a bundle selection through the whole-bundle-or-single-skill choice', async () => {
    const promptSelect = vi.fn()
      .mockResolvedValueOnce('remove')
      .mockResolvedValueOnce('bundle:bundle-pack')
      .mockResolvedValueOnce('skill-in-bundle:bundle-pack:pref-alpha')
    const promptConfirm = vi.fn().mockResolvedValueOnce(true)

    const enumerateRemovalTargets = vi.fn().mockResolvedValue([
      {kind: 'bundle', name: 'bundle-pack'},
      {kind: 'skill-in-bundle', name: 'pref-alpha', bundleName: 'bundle-pack'},
      {kind: 'skill-in-bundle', name: 'pref-beta', bundleName: 'bundle-pack'}
    ])
    const buildRemovalPlan = vi.fn().mockResolvedValue({
      target: {kind: 'skill-in-bundle', name: 'pref-alpha', bundleName: 'bundle-pack'},
      paths: ['/central/bundle-pack/pref-alpha', '/central/pref-alpha'],
      manifestEntries: ['pref-alpha']
    })
    const executeRemoval = vi.fn().mockResolvedValue({
      target: {kind: 'skill-in-bundle', name: 'pref-alpha', bundleName: 'bundle-pack'},
      removedPaths: ['/central/bundle-pack/pref-alpha', '/central/pref-alpha'],
      removedManifestEntries: ['pref-alpha'],
      skippedPaths: []
    })

    vi.doMock('../src/lib/centralize/prompts.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/centralize/prompts.js')>('../src/lib/centralize/prompts.js')
      return {...actual, promptSelect, promptConfirm, promptInput: vi.fn()}
    })
    vi.doMock('../src/lib/centralize/engine.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/centralize/engine.js')>('../src/lib/centralize/engine.js')
      return {...actual, enumerateRemovalTargets, buildRemovalPlan, executeRemoval, resolveCentralizedSourceRepo: vi.fn()}
    })
    vi.doMock('../src/lib/terminal/spinner.js', () => ({
      withSpinner: vi.fn(async (_message: string, operation: () => Promise<unknown>) => operation())
    }))

    const commandModule = await import('../src/commands/centralize/skills.js')
    const command = new commandModule.default([], {} as never)
    const log = vi.spyOn(command, 'log').mockImplementation(() => undefined)

    await command.run()

    expect(promptSelect).toHaveBeenNthCalledWith(2, 'Which centralized install would you like to remove?', expect.any(Array), {filter: true})
    expect(promptSelect).toHaveBeenNthCalledWith(3, 'Remove the whole bundle or a single Skill?', expect.any(Array), {filter: true})
    expect(buildRemovalPlan).toHaveBeenCalledWith({kind: 'skill-in-bundle', name: 'pref-alpha', bundleName: 'bundle-pack'})
    expect(executeRemoval).toHaveBeenCalledTimes(1)
  })

  it('remove flow previews and deletes the same plan against a synthetic store', async () => {
    const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-remove-integration-'))
    const centralRoot = join(root, 'central')
    const manifestPath = join(root, 'manifest.json')
    await mkdir(centralRoot, {recursive: true})
    await seedStandaloneRemovalStore(centralRoot, manifestPath, 'my-skill')

    const promptSelect = vi.fn()
      .mockResolvedValueOnce('remove')
      .mockResolvedValueOnce('standalone:my-skill')
    const promptConfirm = vi.fn().mockResolvedValueOnce(true)

    vi.doMock('../src/lib/centralize/prompts.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/centralize/prompts.js')>('../src/lib/centralize/prompts.js')
      return {...actual, promptSelect, promptConfirm, promptInput: vi.fn()}
    })
    vi.doMock('../src/lib/config/toolai-config.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/config/toolai-config.js')>('../src/lib/config/toolai-config.js')
      return {...actual, getConfiguredSkillsRoot: vi.fn().mockResolvedValue(centralRoot)}
    })
    vi.doMock('../src/lib/security/index.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/security/index.js')>('../src/lib/security/index.js')
      return {...actual, getSkillManifestPath: () => manifestPath}
    })
    vi.doMock('../src/lib/terminal/spinner.js', () => ({
      withSpinner: vi.fn(async (_message: string, operation: () => Promise<unknown>) => operation())
    }))

    try {
      const commandModule = await import('../src/commands/centralize/skills.js')
      const command = new commandModule.default([], {} as never)
      const log = vi.spyOn(command, 'log').mockImplementation(() => undefined)

      await command.run()

      await expect(readFile(join(centralRoot, 'my-skill', 'SKILL.md'), 'utf8')).rejects.toThrow()
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
      expect(manifest.skills).toEqual({})

      const logLines = log.mock.calls.map(call => String(call[0]))
      expect(logLines.some(line => line.includes('Removal preview'))).toBe(true)
      expect(logLines.some(line => line.includes('Removal complete'))).toBe(true)
      expect(logLines.some(line => line.includes('my-skill'))).toBe(true)
    } finally {
      await rm(root, {recursive: true, force: true})
    }
  })

  it('returns to the removal picker after declining and leaves the store and manifest unchanged', async () => {
    const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-remove-cancel-'))
    const centralRoot = join(root, 'central')
    const manifestPath = join(root, 'manifest.json')
    await mkdir(centralRoot, {recursive: true})
    await seedStandaloneRemovalStore(centralRoot, manifestPath, 'my-skill')

    const promptSelect = vi.fn()
      .mockResolvedValueOnce('remove')
      .mockResolvedValue('standalone:my-skill')
    const promptConfirm = vi.fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
      .mockResolvedValue(false)

    vi.doMock('../src/lib/centralize/prompts.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/centralize/prompts.js')>('../src/lib/centralize/prompts.js')
      return {...actual, promptSelect, promptConfirm, promptInput: vi.fn()}
    })
    vi.doMock('../src/lib/config/toolai-config.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/config/toolai-config.js')>('../src/lib/config/toolai-config.js')
      return {...actual, getConfiguredSkillsRoot: vi.fn().mockResolvedValue(centralRoot)}
    })
    vi.doMock('../src/lib/security/index.js', async () => {
      const actual = await vi.importActual<typeof import('../src/lib/security/index.js')>('../src/lib/security/index.js')
      return {...actual, getSkillManifestPath: () => manifestPath}
    })
    vi.doMock('../src/lib/terminal/spinner.js', () => ({
      withSpinner: vi.fn(async (_message: string, operation: () => Promise<unknown>) => operation())
    }))

    try {
      const commandModule = await import('../src/commands/centralize/skills.js')
      const command = new commandModule.default([], {} as never)
      const log = vi.spyOn(command, 'log').mockImplementation(() => undefined)

      await command.run()

      expect(promptSelect.mock.calls.map(([message]) => message)).toEqual([
        'What would you like to do?',
        'Which centralized install would you like to remove?',
        'Which centralized install would you like to remove?'
      ])
      expect(promptConfirm.mock.calls).toEqual([
        ['Proceed with removal?'], [BACK_PROMPT, false],
        ['Proceed with removal?'], [BACK_PROMPT, false]
      ])
      await expect(readFile(join(centralRoot, 'my-skill', 'SKILL.md'), 'utf8')).resolves.toContain('name: my-skill')
      const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
      expect(manifest.skills['my-skill']).toBeDefined()
      expect(manifest.skills['my-skill'].name).toBe('my-skill')
    } finally {
      await rm(root, {recursive: true, force: true})
    }
  })
})
