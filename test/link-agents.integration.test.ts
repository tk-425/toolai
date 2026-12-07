import {confirm, select} from '@inquirer/prompts'
import {afterEach, describe, expect, it, vi} from 'vitest'
import AgentsCommand from '../src/commands/link/agents.js'
import {createAgentsAdapter} from '../src/lib/adapters/agents.js'
import {filterCheckbox} from '../src/lib/terminal/filter-checkbox.js'

vi.mock('@inquirer/prompts')
vi.mock('../src/lib/terminal/filter-checkbox.js')
vi.mock('../src/lib/adapters/agents.js')

afterEach(() => {
  vi.resetAllMocks()
})

describe('link agents command', () => {
  it('exposes the interactive command class', () => {
    expect(AgentsCommand.description).toContain('agent symlinks')
  })

  it.each([
    ['project', 'add'],
    ['global', 'remove']
  ] as const)('offers another agent after %s %s and exits on No', async (scope, operation) => {
    vi.mocked(select).mockResolvedValueOnce(scope).mockResolvedValueOnce(operation)
    vi.mocked(filterCheckbox)
      .mockResolvedValueOnce(['alpha'])
      .mockResolvedValueOnce(['Claude Code'])
      .mockResolvedValueOnce(['beta'])
      .mockResolvedValueOnce(['Codex'])
    const answer = vi.mocked(confirm).mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    const discoverItems = vi.fn()
      .mockResolvedValueOnce([{name: 'alpha', marker: '[ ]'}])
      .mockResolvedValueOnce([{name: 'beta', marker: '[ ]'}])
    const discoverTargets = vi.fn()
      .mockResolvedValueOnce([{name: 'Claude Code', path: '.claude/agents', marker: '[ ]'}])
      .mockResolvedValueOnce([{name: 'Codex', path: '.codex/agents', marker: '[ ]'}])
    const apply = vi.fn().mockResolvedValueOnce(['alpha result']).mockResolvedValueOnce(['beta result'])
    vi.mocked(createAgentsAdapter).mockReturnValue({discoverItems, discoverTargets, apply})

    const command = new AgentsCommand([], {} as never)
    const log = vi.spyOn(command, 'log').mockImplementation(() => undefined)
    await command.run()

    expect(select).toHaveBeenCalledTimes(2)
    expect(vi.mocked(filterCheckbox).mock.calls.map(([config]) => [config.message, config.filter])).toEqual([
      ['Select items (Esc: go back)', false],
      ['Select targets (Esc: go back)', false],
      ['Select items (Esc: go back)', false],
      ['Select targets (Esc: go back)', false]
    ])
    expect(discoverItems.mock.calls).toEqual([[scope, operation], [scope, operation]])
    expect(discoverTargets.mock.calls).toEqual([[scope, operation, ['alpha']], [scope, operation, ['beta']]])
    expect(apply.mock.calls).toEqual([
      [scope, operation, ['alpha'], ['Claude Code']],
      [scope, operation, ['beta'], ['Codex']]
    ])
    const expectedPrompt = {
      message: `Do you want to ${operation} another agent from toolai link agents option (${scope})?`,
      default: false
    }
    expect(answer.mock.calls).toEqual([[expectedPrompt], [expectedPrompt]])
    expect(log).toHaveBeenCalledWith(expect.stringContaining('alpha result'))
    expect(log.mock.invocationCallOrder[0]).toBeLessThan(answer.mock.invocationCallOrder[0])
  })
})
