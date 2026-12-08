import {PassThrough, Writable} from 'node:stream'
import {setImmediate as nextTurn} from 'node:timers/promises'
import {stripVTControlCharacters} from 'node:util'
import {afterEach, describe, expect, it, vi} from 'vitest'
import type {RemovalTarget} from '../src/lib/centralize/types.js'

afterEach(() => {
  vi.restoreAllMocks()
  vi.doUnmock('@inquirer/prompts')
  vi.resetModules()
})

async function drivePicker(open: () => Promise<string>, check: (send: (keys: string) => Promise<string>) => Promise<void>): Promise<string> {
  const input = new PassThrough()
  let screen = ''
  const output = new Writable({write(chunk, _encoding, done) {
    const frame = stripVTControlCharacters(String(chunk))
    if (frame.trim()) screen = frame
    done()
  }})
  const stdin = vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as unknown as typeof process.stdin)
  const stdout = vi.spyOn(process, 'stdout', 'get').mockReturnValue(output as unknown as typeof process.stdout)
  const answer = open()
  let settled = false
  const onSettle = () => { settled = true }
  void answer.then(onSettle, onSettle)
  try {
    await check(async keys => {
      if (keys) input.write(keys)
      for (let turn = 0; turn < 3; turn += 1) await nextTurn()
      return screen
    })
    expect(settled).toBe(true)
    return await answer
  } finally {
    if (!settled) input.write('\u0003')
    await answer.catch(() => undefined)
    stdin.mockRestore()
    stdout.mockRestore()
    input.destroy()
    output.destroy()
  }
}

describe('centralize prompts', () => {
  it('only filters visible choice names when the picker opts in', async () => {
    const select = vi.fn().mockResolvedValue('install-1')
    vi.doMock('@inquirer/prompts', () => ({select}))
    const {promptSelect} = await import('../src/lib/centralize/prompts.js')

    const choices = Array.from({length: 12}, (_, index) => ({name: `Install ${index}`, value: `install-${index}`}))
    choices[1].name = '\u001b[36mInstall\u001b[39m 1'
    await expect(promptSelect('Pick a repository', choices)).resolves.toBe('install-1')
    expect(select).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Pick a repository (12 available, use arrow keys to see more if needed)',
      choices,
      pageSize: 10
    }), undefined)
    const answer = await drivePicker(() => promptSelect('Which centralized install would you like to update?', choices, {filter: true}), async send => {
      const initial = await send('')
      expect(initial.replace(/\s+/g, ' ')).toContain('12 available, type to filter,')
      expect(initial.match(/^\s*[❯ ]?\s*Install \d+$/gm)).toHaveLength(10)
      const noResults = await send('39m')
      expect(noResults).toContain('No results found')
      await send('\u0015') // Clear the readline input.
      const matches = await send('STALL 1')
      expect(matches.match(/^\s*[❯ ]?\s*Install \d+$/gm)?.map(row => row.trim().replace(/^❯ /, '')))
        .toEqual(['Install 1', 'Install 10', 'Install 11'])
      await send('\r')
    })
    expect(answer).toBe('install-1')
    expect(select).toHaveBeenCalledTimes(1)
  })

  it('adds the filter hint, paginates results and passes the typed term through', async () => {
    const {promptSearchSelect} = await import('../src/lib/centralize/prompts.js')
    const choices = Array.from({length: 40}, (_, index) => ({name: `Agent ${index}`, value: `agent-${index}`}))
    const source = vi.fn((term: string) => choices.filter(choice => choice.name.toLowerCase().includes(term)))
    const answer = await drivePicker(() => promptSearchSelect('Which centralized install would you like to refresh from local source?', choices.length, source), async send => {
      const initial = await send('')
      expect(initial.replace(/\s+/g, ' ')).toContain('Which centralized install would you like to refresh from local source? (40 available, type to filter, use arrow keys to see more if needed)')
      expect(initial.match(/^\s*[❯ ]?\s*Agent \d+$/gm)).toHaveLength(10)
      expect(source).toHaveBeenCalledWith('')
      await send('agent 39')
      expect(source).toHaveBeenCalledWith('agent 39')
      await send('\r')
    })
    expect(answer).toBe('agent-39')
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
