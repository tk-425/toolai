import {describe, expect, it, vi} from 'vitest'
import {formatExitMessage} from '../src/lib/link/theme.js'

describe('handleCliError', () => {
  it('prints a friendly message for prompt cancellation', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const {handleCliError} = await import('../src/index.js')
    log.mockClear()

    await handleCliError(new Error('User force closed the prompt with SIGINT'))

    expect(log).toHaveBeenCalledExactlyOnceWith(`\n${formatExitMessage()}`)
    log.mockRestore()
  })
})
