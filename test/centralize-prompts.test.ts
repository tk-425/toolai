import {afterEach, describe, expect, it, vi} from 'vitest'
import type {RemovalTarget} from '../src/lib/centralize/types.js'

afterEach(() => {
  vi.restoreAllMocks()
  vi.resetModules()
})

describe('centralize prompts', () => {
  it('only filters visible choice names when the picker opts in', async () => {
    const search = vi.fn().mockResolvedValue('install-1')
    const select = vi.fn().mockResolvedValue('install-1')
    vi.doMock('@inquirer/prompts', () => ({search, select}))
    const {promptSelect} = await import('../src/lib/centralize/prompts.js')

    const choices = Array.from({length: 12}, (_, index) => ({name: `Install ${index}`, value: `install-${index}`}))
    choices[1].name = '\u001b[36mInstall\u001b[39m 1'
    await expect(promptSelect('Pick a repository', choices)).resolves.toBe('install-1')
    expect(select).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Pick a repository (12 available, use arrow keys to see more if needed)',
      choices,
      pageSize: 10
    }), undefined)
    expect(search).not.toHaveBeenCalled()

    await expect(promptSelect('Which centralized install would you like to update?', choices, {filter: true})).resolves.toBe('install-1')
    const [config] = search.mock.calls[0]
    expect(config.message).toBe('Which centralized install would you like to update? (12 available, type to filter, use arrow keys to see more if needed)')
    expect(config.pageSize).toBe(10)
    expect(config.source(undefined)).toEqual(choices)
    expect(config.source('STALL 1')).toEqual([choices[1], choices[10], choices[11]])
    expect(config.source('39m')).toEqual([])
  })

  it('adds filter hint and page size to search prompts and passes the typed term through', async () => {
    const search = vi.fn().mockResolvedValue('one')

    vi.doMock('@inquirer/prompts', () => ({search}))

    const {promptSearchSelect} = await import('../src/lib/centralize/prompts.js')

    const source = vi.fn().mockReturnValue([{name: 'One', value: 'one'}])
    const answer = await promptSearchSelect('Which centralized install would you like to refresh from local source?', 40, source)

    expect(answer).toBe('one')
    expect(search).toHaveBeenCalledTimes(1)
    const config = search.mock.calls[0][0] as {
      message: string
      pageSize: number
      source: (term: string | undefined) => Promise<Array<{name: string; value: string}>>
    }
    expect(config.message).toBe('Which centralized install would you like to refresh from local source? (40 available, type to filter, use arrow keys to see more if needed)')
    expect(config.pageSize).toBe(10)
    await config.source(undefined)
    expect(source).toHaveBeenCalledWith('')
    await config.source('agent')
    expect(source).toHaveBeenCalledWith('agent')
  })

  it('builds mode choices including local refresh and two-level removal choices', async () => {
    const {buildModeChoices, buildRemovalBundleChoices, buildRemovalInstallChoices, removalTargetValue} = await import('../src/lib/centralize/prompts.js')

    const modes = buildModeChoices()
    expect(modes.map(mode => mode.value)).toEqual(['add', 'update', 'refresh', 'remove'])
    expect(modes.find(mode => mode.value === 'refresh')?.name).toBe('Refresh from local source')
    expect(modes.find(mode => mode.value === 'remove')?.name).toBe('Remove existing')

    const installs: RemovalTarget[] = [
      {kind: 'standalone', name: 'agent-flow'},
      {kind: 'bundle', name: 'superpowers'},
      {kind: 'standalone', name: 'archify'},
      {kind: 'bundle', name: 'task-run'}
    ]
    const installChoices = buildRemovalInstallChoices(installs)
    expect(installChoices.map(choice => choice.value)).toEqual([
      'bundle:superpowers',
      'bundle:task-run',
      'standalone:agent-flow',
      'standalone:archify'
    ])
    expect(installChoices.map(choice => choice.name)).toEqual([
      '[Bundle] superpowers',
      '[Bundle] task-run',
      '[Standalone] agent-flow',
      '[Standalone] archify'
    ])

    const bundle: RemovalTarget = {kind: 'bundle', name: 'bundle-pack'}
    const members: RemovalTarget[] = [
      {kind: 'skill-in-bundle', name: 'pref-alpha', bundleName: 'bundle-pack'},
      {kind: 'skill-in-bundle', name: 'pref-beta', bundleName: 'bundle-pack'}
    ]
    const bundleChoices = buildRemovalBundleChoices(bundle, members)
    expect(bundleChoices.map(choice => choice.value)).toEqual([
      'bundle:bundle-pack',
      'skill-in-bundle:bundle-pack:pref-alpha',
      'skill-in-bundle:bundle-pack:pref-beta'
    ])
    expect(bundleChoices[0].name).toBe('Remove entire bundle')
    expect(removalTargetValue(members[0])).toBe('skill-in-bundle:bundle-pack:pref-alpha')
  })
})
