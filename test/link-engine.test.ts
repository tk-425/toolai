import {describe, expect, it, vi} from 'vitest'
import {runLinkFlow} from '../src/lib/link/engine.js'
import {LINK_BACK} from '../src/lib/link/prompts.js'
import type {DiscoveredItem, Operation, Scope} from '../src/lib/link/types.js'

describe('runLinkFlow', () => {
  it('backs through bundle pickers and invalidates later answers when the selection changes', async () => {
    const promptForMultiSelect = vi.fn()
      .mockResolvedValueOnce(['bundle-1', 'bundle-2'])
      .mockResolvedValueOnce(['one'])
      .mockResolvedValueOnce(['two'])
      .mockRejectedValueOnce(LINK_BACK)
      .mockRejectedValueOnce(LINK_BACK)
      .mockResolvedValueOnce(['three'])
      .mockResolvedValueOnce(['two'])
      .mockResolvedValueOnce(['Codex'])
    const discoverItems = vi.fn(async (): Promise<DiscoveredItem[]> => [
      {name: 'bundle-1', marker: '[ ]', kind: 'bundle', members: ['one', 'three']},
      {name: 'bundle-2', marker: '[ ]', kind: 'bundle', members: ['two']}
    ])
    const discoverTargets = vi.fn(async () => [{name: 'Codex', marker: '[ ]' as const, path: '.codex/skills'}])
    const apply = vi.fn(async () => [])

    await runLinkFlow({
      adapter: {
        discoverItems,
        discoverTargets,
        apply
      },
      promptForScope: async () => 'project',
      promptForOperation: async () => 'add',
      promptForMultiSelect,
      render: vi.fn()
    })

    expect(promptForMultiSelect.mock.calls.map(([message, , previous]) => [message, previous])).toEqual([
      ['Select items', undefined],
      ['Select members from bundle-1', undefined],
      ['Select members from bundle-2', undefined],
      ['Select targets', undefined],
      ['Select members from bundle-2', ['two']],
      ['Select members from bundle-1', ['one']],
      ['Select members from bundle-2', undefined],
      ['Select targets', undefined]
    ])
    expect(discoverItems).toHaveBeenCalledTimes(1)
    expect(discoverTargets.mock.calls).toEqual([
      ['project', 'add', ['one', 'two']],
      ['project', 'add', ['three', 'two']]
    ])
    expect(apply.mock.calls).toEqual([['project', 'add', ['three', 'two'], ['Codex']]])
  })

  it('restores scope and invalidates its downstream discovery when scope changes', async () => {
    const promptForScope = vi.fn<(previous?: Scope) => Promise<Scope>>()
      .mockResolvedValueOnce('project')
      .mockResolvedValueOnce('global')
    const promptForOperation = vi.fn<(previous?: Operation) => Promise<Operation>>()
      .mockResolvedValueOnce('add')
      .mockRejectedValueOnce(LINK_BACK)
      .mockResolvedValueOnce('remove')
    const promptForMultiSelect = vi.fn()
      .mockRejectedValueOnce(LINK_BACK)
      .mockResolvedValueOnce(['global-item'])
      .mockResolvedValueOnce(['Codex'])
    const discoverItems = vi.fn(async (scope: string) => [{name: `${scope}-item`, marker: '[ ]' as const}])
    const apply = vi.fn(async () => [])

    await runLinkFlow({
      adapter: {
        discoverItems,
        discoverTargets: async () => [{name: 'Codex', path: '.codex/agents', marker: '[ ]'}],
        apply
      },
      promptForScope,
      promptForOperation,
      promptForMultiSelect,
      render: vi.fn()
    })

    expect(promptForScope.mock.calls).toEqual([[], ['project']])
    expect(promptForOperation.mock.calls).toEqual([[], ['add'], []])
    expect(discoverItems.mock.calls).toEqual([['project', 'add'], ['global', 'remove']])
    expect(apply.mock.calls).toEqual([['global', 'remove', ['global-item'], ['Codex']]])
  })
  it('uses the Skill picker for items and members but the plain picker for targets', async () => {
    const events: string[] = []
    const promptForSkillMultiSelect = vi.fn()
      .mockResolvedValueOnce(['expo'])
      .mockResolvedValueOnce(['__all__'])
    const promptForMultiSelect = vi.fn().mockResolvedValueOnce(['Codex'])

    await runLinkFlow({
      adapter: {
        async discoverItems() {
          events.push('discover')
          return [{name: 'expo', marker: '[ ]', detail: 'bundle', kind: 'bundle', members: ['expo-api-routes']}]
        },
        async discoverTargets() {
          events.push('targets')
          return [{name: 'Codex', path: '.codex/skills', marker: '[ ]'}]
        },
        async apply() {
          events.push('apply')
          return []
        }
      },
      promptForScope: async () => 'project',
      promptForOperation: async () => 'add',
      promptForMultiSelect,
      promptForSkillMultiSelect,
      render: () => {
        events.push('render')
      }
    })

    expect(promptForSkillMultiSelect).toHaveBeenNthCalledWith(
      1,
      'Select items',
      expect.arrayContaining([
        expect.objectContaining({name: '[ ] [Bundle] expo', value: 'expo'})
      ])
    )
    expect(promptForSkillMultiSelect).toHaveBeenNthCalledWith(
      2,
      'Select members from expo',
      expect.arrayContaining([
        expect.objectContaining({value: '__all__'}),
        expect.objectContaining({value: 'expo-api-routes'})
      ])
    )
    expect(promptForMultiSelect).toHaveBeenCalledExactlyOnceWith(
      'Select targets',
      expect.arrayContaining([
        expect.objectContaining({name: '[ ] Codex (.codex/skills)', value: 'Codex'})
      ])
    )
    expect(events).toEqual(['discover', 'targets', 'apply', 'render'])
  })

  it.each([
    ['project', 'add'],
    ['project', 'remove'],
    ['global', 'add'],
    ['global', 'remove']
  ] as const)('offers another %s %s after applying and rendering each selection', async (scope, operation) => {
    const events: string[] = []
    const first = ['alpha']
    const second = ['beta']
    const promptForScope = vi.fn(async () => scope)
    const promptForOperation = vi.fn(async () => operation)
    const promptForAnother = vi.fn(async () => {
      events.push('follow-up')
      return events.filter(event => event === 'follow-up').length === 1
    })
    const promptForMultiSelect = vi.fn()
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(['Codex'])
      .mockResolvedValueOnce(second)
      .mockResolvedValueOnce(['Claude'])
    const discoverItems = vi.fn()
      .mockResolvedValueOnce([{name: 'alpha', marker: '[ ]', kind: 'item'}])
      .mockResolvedValueOnce([{name: 'beta', marker: '[ ]', kind: 'item'}])
    const apply = vi.fn(async (_scope: typeof scope, _operation: typeof operation, items: string[], targets: string[]) => {
      events.push(`apply ${items[0]} to ${targets[0]}`)
      return [`${items[0]} applied`]
    })

    const render = vi.fn((lines: string[]) => events.push(lines.length === 1 && lines[0] === '' ? 'blank line' : 'render'))
    const results = await runLinkFlow({
      adapter: {
        discoverItems,
        async discoverTargets() {
          return [
            {name: 'Codex', path: '.codex/skills', marker: '[ ]'},
            {name: 'Claude', path: '.claude/skills', marker: '[ ]'}
          ]
        },
        apply
      },
      promptForScope,
      promptForOperation,
      promptForAnother,
      promptForMultiSelect,
      render
    })

    expect(promptForScope).toHaveBeenCalledTimes(1)
    expect(promptForOperation).toHaveBeenCalledTimes(1)
    expect(discoverItems.mock.calls).toEqual([[scope, operation], [scope, operation]])
    expect(promptForMultiSelect.mock.calls.map(([message]) => message)).toEqual([
      'Select items', 'Select targets', 'Select items', 'Select targets'
    ])
    expect(apply.mock.calls).toEqual([[scope, operation, first, ['Codex']], [scope, operation, second, ['Claude']]])
    expect(promptForAnother.mock.calls).toEqual([[scope, operation], [scope, operation]])
    expect(events).toEqual([
      'apply alpha to Codex', 'render', 'blank line', 'follow-up',
      'apply beta to Claude', 'render', 'blank line', 'follow-up', 'render'
    ])
    expect(render).toHaveBeenLastCalledWith(['\nGoodbye.'])
    expect(render.mock.calls.filter(([lines]) => lines.some(line => line.trim() === 'Goodbye.'))).toHaveLength(1)
    expect(results).toEqual(['alpha applied', 'beta applied'])
  })

  it('disables fully linked items only in add mode', async () => {
    const addPrompt = vi.fn()
      .mockResolvedValueOnce(['expo'])
      .mockResolvedValueOnce(['Codex'])
    const removePrompt = vi.fn()
      .mockResolvedValueOnce(['expo'])
      .mockResolvedValueOnce(['__all__'])
      .mockResolvedValueOnce(['Codex'])

    const adapter = {
      async discoverItems() {
        return [{name: 'expo', marker: '[✓]' as const, detail: 'bundle', kind: 'bundle' as const, members: ['expo-api-routes']}]
      },
      async discoverTargets() {
        return [{name: 'Codex', path: '.codex/skills', marker: '[ ]' as const}]
      },
      async apply() {
        return []
      }
    }

    await runLinkFlow({
      adapter,
      promptForScope: async () => 'project',
      promptForOperation: async () => 'add',
      promptForMultiSelect: addPrompt,
      render: () => undefined
    })

    await runLinkFlow({
      adapter,
      promptForScope: async () => 'project',
      promptForOperation: async () => 'remove',
      promptForMultiSelect: removePrompt,
      render: () => undefined
    })

    expect(addPrompt).not.toHaveBeenCalled()
    expect(removePrompt).toHaveBeenNthCalledWith(
      1,
      'Select items',
      expect.arrayContaining([
        expect.objectContaining({value: 'expo', disabled: undefined})
      ])
    )
  })

  it('renders a message without applying or offering a follow-up when no targets are available', async () => {
    const promptForMultiSelect = vi.fn()
      .mockResolvedValueOnce(['expo'])
    const promptForAnother = vi.fn()
    const render = vi.fn()

    const result = await runLinkFlow({
      adapter: {
        async discoverItems() {
          return [{name: 'expo', marker: '[ ]' as const, kind: 'item' as const}]
        },
        async discoverTargets() {
          return []
        },
        async apply() {
          throw new Error('apply should not be called')
        }
      },
      promptForScope: async () => 'project',
      promptForOperation: async () => 'add',
      promptForMultiSelect,
      promptForAnother,
      render
    })

    expect(result).toEqual([])
    expect(promptForAnother).not.toHaveBeenCalled()
    expect(promptForMultiSelect).toHaveBeenCalledTimes(1)
    expect(render).toHaveBeenCalledWith([
      'No targets available for the selected scope. If you chose project scope, run this command from the project root or choose global.'
    ])
  })

  it('renders a message and skips target selection when no items are available', async () => {
    const promptForMultiSelect = vi.fn()
    const render = vi.fn()

    const result = await runLinkFlow({
      adapter: {
        async discoverItems() {
          return []
        },
        async discoverTargets() {
          throw new Error('discoverTargets should not be called')
        },
        async apply() {
          throw new Error('apply should not be called')
        }
      },
      promptForScope: async () => 'project',
      promptForOperation: async () => 'add',
      promptForMultiSelect,
      render
    })

    expect(result).toEqual([])
    expect(promptForMultiSelect).not.toHaveBeenCalled()
    expect(render).toHaveBeenCalledWith([
      'No items are available for the selected scope and operation.'
    ])
  })

  it('renders a message when add mode has no selectable items', async () => {
    const promptForMultiSelect = vi.fn()
    const render = vi.fn()

    const result = await runLinkFlow({
      adapter: {
        async discoverItems() {
          return [
            {name: 'expo', marker: '[✓]' as const, kind: 'item' as const},
            {name: 'codex', marker: '[✓]' as const, kind: 'item' as const}
          ]
        },
        async discoverTargets() {
          throw new Error('discoverTargets should not be called')
        },
        async apply() {
          throw new Error('apply should not be called')
        }
      },
      promptForScope: async () => 'project',
      promptForOperation: async () => 'add',
      promptForMultiSelect,
      render
    })

    expect(result).toEqual([])
    expect(promptForMultiSelect).not.toHaveBeenCalled()
    expect(render).toHaveBeenCalledWith([
      'All discovered items are already linked for the selected scope.'
    ])
  })

  it('skips member picker when only standalone items are selected', async () => {
    const promptForMultiSelect = vi.fn()
      .mockResolvedValueOnce(['standalone-a'])
      .mockResolvedValueOnce(['Codex'])

    const applyArgs: string[][] = []
    await runLinkFlow({
      adapter: {
        async discoverItems() {
          return [{name: 'standalone-a', marker: '[ ]' as const, kind: 'item' as const}]
        },
        async discoverTargets() {
          return [{name: 'Codex', path: '.codex/skills', marker: '[ ]' as const}]
        },
        async apply(_scope, _operation, items, _targets) {
          applyArgs.push([...items])
          return []
        }
      },
      promptForScope: async () => 'project',
      promptForOperation: async () => 'add',
      promptForMultiSelect,
      render: () => undefined
    })

    expect(promptForMultiSelect).toHaveBeenCalledTimes(2)
    expect(promptForMultiSelect).toHaveBeenNthCalledWith(1, 'Select items', expect.any(Array))
    expect(promptForMultiSelect).toHaveBeenNthCalledWith(2, 'Select targets', expect.any(Array))
    expect(applyArgs[0]).toEqual(['standalone-a'])
  })

  it('expands bundle into selected members only', async () => {
    const promptForMultiSelect = vi.fn()
      .mockResolvedValueOnce(['my-bundle'])
      .mockResolvedValueOnce(['skill-a', 'skill-c'])
      .mockResolvedValueOnce(['Codex'])

    const applyArgs: string[][] = []
    await runLinkFlow({
      adapter: {
        async discoverItems() {
          return [{name: 'my-bundle', marker: '[ ]' as const, kind: 'bundle' as const, members: ['skill-a', 'skill-b', 'skill-c']}]
        },
        async discoverTargets() {
          return [{name: 'Codex', path: '.codex/skills', marker: '[ ]' as const}]
        },
        async apply(_scope, _operation, items, _targets) {
          applyArgs.push([...items])
          return []
        }
      },
      promptForScope: async () => 'project',
      promptForOperation: async () => 'add',
      promptForMultiSelect,
      render: () => undefined
    })

    expect(promptForMultiSelect).toHaveBeenNthCalledWith(
      2,
      'Select members from my-bundle',
      expect.arrayContaining([
        expect.objectContaining({value: '__all__'}),
        expect.objectContaining({value: 'skill-a'}),
        expect.objectContaining({value: 'skill-b'}),
        expect.objectContaining({value: 'skill-c'})
      ])
    )
    expect(applyArgs[0]).toEqual(['skill-a', 'skill-c'])
  })

  it('shows one member picker per bundle in order', async () => {
    const promptForMultiSelect = vi.fn()
      .mockResolvedValueOnce(['bundle-1', 'standalone-x', 'bundle-2'])
      .mockResolvedValueOnce(['b1-skill-a'])
      .mockResolvedValueOnce(['__all__'])
      .mockResolvedValueOnce(['Codex'])

    const applyArgs: string[][] = []
    await runLinkFlow({
      adapter: {
        async discoverItems() {
          return [
            {name: 'bundle-1', marker: '[ ]' as const, kind: 'bundle' as const, members: ['b1-skill-a', 'b1-skill-b']},
            {name: 'bundle-2', marker: '[ ]' as const, kind: 'bundle' as const, members: ['b2-skill-a', 'b2-skill-b']},
            {name: 'standalone-x', marker: '[ ]' as const, kind: 'item' as const}
          ]
        },
        async discoverTargets() {
          return [{name: 'Codex', path: '.codex/skills', marker: '[ ]' as const}]
        },
        async apply(_scope, _operation, items, _targets) {
          applyArgs.push([...items])
          return []
        }
      },
      promptForScope: async () => 'project',
      promptForOperation: async () => 'add',
      promptForMultiSelect,
      render: () => undefined
    })

    expect(promptForMultiSelect).toHaveBeenNthCalledWith(2, 'Select members from bundle-1', expect.any(Array))
    expect(promptForMultiSelect).toHaveBeenNthCalledWith(3, 'Select members from bundle-2', expect.any(Array))
    expect(applyArgs[0]).toEqual(['b1-skill-a', 'standalone-x', 'b2-skill-a', 'b2-skill-b'])
  })
})
