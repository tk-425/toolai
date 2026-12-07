import {afterEach, describe, expect, it, vi} from 'vitest'

afterEach(() => {
  vi.restoreAllMocks()
  vi.resetModules()
})

describe('link prompts', () => {
  it('offers plain scope and operation choices with their previous defaults', async () => {
    const select = vi.fn().mockResolvedValueOnce('global').mockResolvedValueOnce('remove')
    vi.doMock('@inquirer/prompts', () => ({select}))
    const {promptForScope, promptForOperation} = await import('../src/lib/link/prompts.js')

    await expect(promptForScope('global')).resolves.toBe('global')
    await expect(promptForOperation('remove')).resolves.toBe('remove')

    const [[scope], [operation]] = select.mock.calls
    expect(scope.default).toBe('global')
    expect(scope.choices).toEqual([{name: 'Project', value: 'project'}, {name: 'Global', value: 'global'}])
    expect(operation.default).toBe('remove')
    expect(operation.choices).toEqual([{name: 'Add', value: 'add'}, {name: 'Remove', value: 'remove'}])
    expect(scope.message).not.toContain('type to filter')
    expect(operation.message).not.toContain('type to filter')
  })

  it('prechecks saved answers without adding a selectable Back item', async () => {
    const filterCheckbox = vi.fn().mockResolvedValue(['two'])
    vi.doMock('../src/lib/terminal/filter-checkbox.js', () => ({filterCheckbox}))
    const {promptForMultiSelect} = await import('../src/lib/link/prompts.js')

    await promptForMultiSelect('Select items', [
      {name: 'One', value: 'one'},
      {name: 'Two', value: 'two'}
    ], ['two'], {filter: true})

    expect(filterCheckbox).toHaveBeenCalledWith({
      message: 'Select items (Esc: go back)',
      filter: true,
      choices: [
        {name: 'One', value: 'one', checked: false},
        {name: 'Two', value: 'two', checked: true}
      ]
    }, {signal: expect.any(AbortSignal)})
  })

  it('treats Esc as Back, not Ctrl+C, and removes the key listener after either', async () => {
    const abortable = vi.fn((_config: unknown, {signal}: {signal: AbortSignal}) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(new Error('Aborted')), {once: true})
    }))
    vi.doMock('@inquirer/prompts', () => ({select: abortable}))
    vi.doMock('../src/lib/terminal/filter-checkbox.js', () => ({filterCheckbox: abortable}))
    const {LINK_BACK, PromptCancelled, promptForMultiSelect, promptForOperation} = await import('../src/lib/link/prompts.js')
    const listeners = process.stdin.listenerCount('keypress')

    for (const prompt of [() => promptForOperation('remove'), () => promptForMultiSelect('Select items', [{name: 'One', value: 'one'}])]) {
      const answer = prompt()
      process.stdin.emit('keypress', undefined, {name: 'escape', meta: true})
      await expect(answer).rejects.toBe(LINK_BACK)
      expect(process.stdin.listenerCount('keypress')).toBe(listeners)
    }

    abortable.mockRejectedValueOnce(new Error('User force closed the prompt with SIGINT'))
    await expect(promptForOperation()).rejects.toBeInstanceOf(PromptCancelled)
    expect(process.stdin.listenerCount('keypress')).toBe(listeners)
  })
})
