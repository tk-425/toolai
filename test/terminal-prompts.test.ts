import {PassThrough, Writable} from 'node:stream'
import {setImmediate as nextTurn} from 'node:timers/promises'
import {describe, expect, it, vi} from 'vitest'
import {selectExplicitly, withPromptSpacing} from '../src/lib/terminal/prompts.js'

describe('selectExplicitly', () => {
  const one = {name: 'One', value: 'one'}
  const two = {name: 'Two', value: 'two'}

  async function open(choices = [one, two], previous?: string) {
    const input = new PassThrough()
    const output = new Writable({write(_chunk, _encoding, done) { done() }})
    const controller = new AbortController()
    const answer = selectExplicitly({message: 'Pick a value', choices, default: previous}, {
      input, output, signal: controller.signal
    })
    const settled = vi.fn()
    void answer.then(settled, settled)
    await nextTurn()
    return {input, answer, settled, cancel: () => controller.abort()}
  }

  it.each(['\u001b[B', '2', 't'])('requires a real action before Enter (%j)', async navigation => {
    const {input, answer, settled, cancel} = await open()
    try {
      input.write('\r\nz\r9\r')
      await nextTurn()
      expect(settled).not.toHaveBeenCalled()

      input.write(navigation)
      await nextTurn()
      expect(settled).not.toHaveBeenCalled()
      input.write('\r')
      await expect(answer).resolves.toBe('two')
    } finally {
      cancel()
    }
  })

  it('requires a deliberate choice even if there is only one option', async () => {
    const {input, answer, settled, cancel} = await open([one])
    try {
      input.write('\r')
      await nextTurn()
      expect(settled).not.toHaveBeenCalled()
      input.write('\u001b[B\r')
      await expect(answer).resolves.toBe('one')
    } finally {
      cancel()
    }
  })

  it('accepts the choice restored by Back without requiring navigation again', async () => {
    const {input, answer, cancel} = await open([one, two], 'two')
    try {
      input.write('\r')
      await expect(answer).resolves.toBe('two')
    } finally {
      cancel()
    }
  })

  it('cancels an unanswered menu on Ctrl+C and releases its input listener', async () => {
    const {input, answer, cancel} = await open()
    try {
      input.write('\u0003')
      await expect(answer).rejects.toThrow('SIGINT')
      expect(input.listenerCount('keypress')).toBe(0)
    } finally {
      cancel()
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
