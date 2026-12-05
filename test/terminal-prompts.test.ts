import {PassThrough, Writable} from 'node:stream'
import {setImmediate as nextTurn} from 'node:timers/promises'
import {describe, expect, it, vi} from 'vitest'
import {promptSelect} from '../src/lib/centralize/prompts.js'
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
