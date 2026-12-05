import {describe, expect, it, vi} from 'vitest'
import {withExplicitChoice, withPromptSpacing} from '../src/lib/terminal/prompts.js'

describe('withExplicitChoice', () => {
  const choices = [{name: 'One', value: 'one'}, {name: 'Two', value: 'two'}]

  it('prepends a disabled hint without changing the actual choices', () => {
    const result = withExplicitChoice(choices)
    expect(result[0]).toMatchObject({name: 'Choose an option', disabled: true})
    expect(result.slice(1)).toEqual(choices)
  })

  it('preserves a restored choice and does not turn an empty list into a picker', () => {
    expect(withExplicitChoice(choices, 'two')).toEqual(choices)
    expect(withExplicitChoice([])).toEqual([])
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
