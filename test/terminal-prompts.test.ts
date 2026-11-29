import {describe, expect, it, vi} from 'vitest'
import {withPromptSpacing} from '../src/lib/terminal/prompts.js'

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
