import {PassThrough, Writable} from 'node:stream'
import {setImmediate as nextTurn} from 'node:timers/promises'
import {describe, expect, it, vi} from 'vitest'
import {promptSearchSelect, promptSelect} from '../src/lib/centralize/prompts.js'
import {withPromptSpacing} from '../src/lib/terminal/prompts.js'

vi.mock('@inquirer/prompts', async importOriginal => {
  const prompts = await importOriginal<typeof import('@inquirer/prompts')>()
  return {
    ...prompts,
    select: <T>(config: Parameters<typeof prompts.select<T>>[0], context?: Parameters<typeof prompts.select<T>>[1]) =>
      prompts.select(config, {
        ...context,
        input: context?.input ?? process.stdin,
        output: new Writable({write(_chunk, _encoding, done) { done() }})
      }),
    search: <T>(config: Parameters<typeof prompts.search<T>>[0], context?: Parameters<typeof prompts.search<T>>[1]) =>
      prompts.search(config, {
        ...context,
        input: context?.input ?? process.stdin,
        output: new Writable({write(_chunk, _encoding, done) { done() }})
      })
  }
})

describe('promptSelect keyboard input', () => {
  const one = {name: 'One', value: 'one'}
  const two = {name: 'Two', value: 'two'}

  it.each([
    {scenario: 'fresh menu', choices: [one, two], key: '', expected: 'one'},
    {scenario: 'single option', choices: [one], key: '', expected: 'one'},
    {scenario: 'arrow navigation', choices: [one, two], key: '\u001b[B', expected: 'two'},
    {scenario: 'numeric selection', choices: [one, two], key: '2', expected: 'two'},
    {scenario: 'typeahead', choices: [one, two], key: 't', expected: 'two'}
  ])('submits the highlighted row with Enter ($scenario)', async ({choices, key, expected}) => {
    const input = new PassThrough()
    // A non-TTY stream is sufficient for readline; the prompt does not need terminal methods here.
    const stdin = vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as unknown as typeof process.stdin)
    const answer = promptSelect('Pick a value', choices)
    const settled = vi.fn()
    void answer.then(settled, settled)
    try {
      await nextTurn()
      if (key) {
        input.write(key)
        await nextTurn()
        expect(settled).not.toHaveBeenCalled()
      }
      input.write('\r')
      await nextTurn()
      expect(settled).toHaveBeenCalledExactlyOnceWith(expected)
    } finally {
      if (!settled.mock.calls.length) input.write('\u0003')
      await answer.catch(() => undefined)
      stdin.mockRestore()
      input.destroy()
    }
  })
})

describe('promptSearchSelect typing filter', () => {
  const one = {name: 'One', value: 'one'}
  const two = {name: 'Two', value: 'two'}

  // The search prompt resolves choices through an async effect after each keystroke;
  // Enter before the results land rewrites the readline line instead of submitting.
  async function waitForSearchTerm(source: ReturnType<typeof vi.fn>, term: string): Promise<void> {
    for (let turn = 0; turn < 50; turn += 1) {
      if (source.mock.calls.some(call => call[0] === term)) break
      await nextTurn()
    }
    for (let turn = 0; turn < 3; turn += 1) await nextTurn()
  }

  it('filters as keys arrive and submits the highlighted filtered row with Enter', async () => {
    const input = new PassThrough()
    // A non-TTY stream is sufficient for readline; the prompt does not need terminal methods here.
    const stdin = vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as unknown as typeof process.stdin)
    const source = vi.fn((term: string) => [one, two].filter(choice => choice.name.toLowerCase().includes(term)))
    const answer = promptSearchSelect('Pick a value', 2, source)
    const settled = vi.fn()
    void answer.then(settled, settled)
    try {
      // Inquirer defers the first render by one tick and discards keystrokes that arrive
      // before its keypress listener attaches; type only after the prompt is listening.
      await waitForSearchTerm(source, '')
      input.write('tw')
      await waitForSearchTerm(source, 'tw')
      input.write('o')
      await waitForSearchTerm(source, 'two')
      expect(source).toHaveBeenCalledWith('tw')
      expect(source).toHaveBeenCalledWith('two')
      input.write('\r')
      await nextTurn()
      await nextTurn()
      await nextTurn()
      expect(settled).toHaveBeenCalledExactlyOnceWith('two')
    } finally {
      if (!settled.mock.calls.length) input.write('\u0003')
      await answer.catch(() => undefined)
      stdin.mockRestore()
      input.destroy()
    }
  })

  it('keeps the full list for an empty term and submits the first row with Enter', async () => {
    const input = new PassThrough()
    const stdin = vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as unknown as typeof process.stdin)
    const source = vi.fn((term: string) => [one, two].filter(choice => term === '' || choice.name.toLowerCase().includes(term)))
    const answer = promptSearchSelect('Pick a value', 2, source)
    const settled = vi.fn()
    void answer.then(settled, settled)
    try {
      await waitForSearchTerm(source, '')
      expect(source).toHaveBeenCalledWith('')
      input.write('\r')
      await nextTurn()
      await nextTurn()
      await nextTurn()
      expect(settled).toHaveBeenCalledExactlyOnceWith('one')
    } finally {
      if (!settled.mock.calls.length) input.write('\u0003')
      await answer.catch(() => undefined)
      stdin.mockRestore()
      input.destroy()
    }
  })
})

describe('withPromptSpacing', () => {
  it('writes one newline only after the TTY prompt is answered', async () => {
    const output = {isTTY: true, write: vi.fn()}
    const result = withPromptSpacing(async () => {
      expect(output.write).not.toHaveBeenCalled()
      return false
    }, output)
    expect(output.write).not.toHaveBeenCalled()
    await expect(result).resolves.toBe(false)
    expect(output.write).toHaveBeenCalledExactlyOnceWith('\n')
  })

  it('preserves prompt errors without adding spacing', async () => {
    const output = {isTTY: true, write: vi.fn()}
    const error = new Error('cancelled')
    await expect(withPromptSpacing(() => Promise.reject(error), output)).rejects.toBe(error)
    expect(output.write).not.toHaveBeenCalled()
  })

  it('does not add spacing to non-TTY output', async () => {
    const output = {write: vi.fn()}
    await expect(withPromptSpacing(async () => 'answer', output)).resolves.toBe('answer')
    expect(output.write).not.toHaveBeenCalled()
  })
})
