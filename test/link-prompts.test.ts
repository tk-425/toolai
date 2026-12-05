import {afterEach, describe, expect, it, vi} from 'vitest'

afterEach(() => {
  vi.restoreAllMocks()
  vi.resetModules()
})

describe('link prompts', () => {
  it('offers only the real scope and operation choices', async () => {
    const select = vi.fn().mockResolvedValueOnce('project').mockResolvedValueOnce('add')
    vi.doMock('@inquirer/prompts', () => ({select}))
    const {promptForScope, promptForOperation} = await import('../src/lib/link/prompts.js')

    await expect(promptForScope()).resolves.toBe('project')
    await expect(promptForOperation()).resolves.toBe('add')

    expect(select.mock.calls.map(([config]) => config.choices)).toEqual([
      [{name: 'Project', value: 'project'}, {name: 'Global', value: 'global'}],
      [{name: 'Add', value: 'add'}, {name: 'Remove', value: 'remove'}]
    ])
  })

  it('requires a checked choice and adds count and guidance to checkbox prompts', async () => {
    const checkbox = vi.fn().mockResolvedValue([])

    vi.doMock('@inquirer/prompts', () => ({
      checkbox,
      select: vi.fn()
    }))

    const {promptForMultiSelect} = await import('../src/lib/link/prompts.js')

    await promptForMultiSelect(
      'Select targets',
      Array.from({length: 11}, (_, index) => ({name: `Item ${index}`, value: `item-${index}`}))
    )

    expect(checkbox).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Select targets (11 available, use arrow keys to see more if needed) (Esc: go back)',
      pageSize: 10,
      required: true
    }), {signal: expect.any(AbortSignal)})
  })

  it('adds count and guidance to short checkbox prompts too', async () => {
    const checkbox = vi.fn().mockResolvedValue([])

    vi.doMock('@inquirer/prompts', () => ({
      checkbox,
      select: vi.fn()
    }))

    const {promptForMultiSelect} = await import('../src/lib/link/prompts.js')

    await promptForMultiSelect('Select items', [
      {name: 'One', value: 'one'},
      {name: 'Two', value: 'two'}
    ])

    expect(checkbox).toHaveBeenCalledWith(expect.objectContaining({
      message: 'Select items (2 available, use arrow keys to see more if needed) (Esc: go back)',
      pageSize: 10
    }), {signal: expect.any(AbortSignal)})
  })

  it('prechecks saved answers without adding a selectable Back item', async () => {
    const checkbox = vi.fn().mockResolvedValue(['two'])
    vi.doMock('@inquirer/prompts', () => ({checkbox}))
    const {promptForMultiSelect} = await import('../src/lib/link/prompts.js')

    await promptForMultiSelect('Select items', [
      {name: 'One', value: 'one'},
      {name: 'Two', value: 'two'}
    ], ['two'])

    expect(checkbox).toHaveBeenCalledWith(expect.objectContaining({choices: [
      {name: 'One', value: 'one', checked: false},
      {name: 'Two', value: 'two', checked: true}
    ]}), {signal: expect.any(AbortSignal)})
  })

  it('treats Esc as Back, not Ctrl+C, and removes the key listener after either', async () => {
    const select = vi.fn((_config: unknown, {signal}: {signal: AbortSignal}) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(new Error('Aborted')), {once: true})
    }))
    vi.doMock('@inquirer/prompts', () => ({select}))
    const {LINK_BACK, PromptCancelled, promptForOperation} = await import('../src/lib/link/prompts.js')
    const listeners = process.stdin.listenerCount('keypress')

    const answer = promptForOperation('remove')
    expect(select).toHaveBeenCalledWith(expect.objectContaining({
      default: 'remove',
      choices: [{name: 'Add', value: 'add'}, {name: 'Remove', value: 'remove'}]
    }), {signal: expect.any(AbortSignal)})
    process.stdin.emit('keypress', undefined, {name: 'escape', meta: true})
    await expect(answer).rejects.toBe(LINK_BACK)
    expect(process.stdin.listenerCount('keypress')).toBe(listeners)

    select.mockRejectedValueOnce(new Error('User force closed the prompt with SIGINT'))
    await expect(promptForOperation()).rejects.toBeInstanceOf(PromptCancelled)
    expect(process.stdin.listenerCount('keypress')).toBe(listeners)
  })
})
