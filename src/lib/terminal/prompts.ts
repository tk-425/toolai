import {select} from '@inquirer/prompts'
import {emitKeypressEvents, type Key} from 'node:readline'
import {PassThrough, type Readable, type Writable} from 'node:stream'
import type {ReadStream} from 'node:tty'

type Choice<T extends string> = {
  name: string
  value: T
  description?: string
  disabled?: boolean | string
}

type SelectionInput = Readable & Partial<Pick<ReadStream, 'isTTY' | 'isRaw' | 'setRawMode'>>

type SelectionContext = {
  input?: SelectionInput
  output?: Writable
  signal?: AbortSignal
}

export async function selectExplicitly<T extends string>(
  config: {message: string; choices: readonly Choice<T>[]; default?: T; pageSize?: number},
  context?: SelectionContext
): Promise<T> {
  if (config.default !== undefined && config.choices.some(choice => choice.value === config.default && !choice.disabled)) {
    return select(config, context)
  }

  const source = context?.input ?? process.stdin
  const input = new PassThrough()
  let readyToSubmit = false
  const onKeypress = (text: string | undefined, key: Key) => {
    if (!readyToSubmit) {
      if (key.name === 'enter' || key.name === 'return') return
      if (key.name === 'up' || key.name === 'down') {
        readyToSubmit = true
      } else if (text && !key.ctrl && !key.meta && text === key.sequence) {
        if (/^\d$/.test(text)) {
          const choice = config.choices[Number(text) - 1]
          readyToSubmit = Boolean(choice && !choice.disabled)
        } else if (text.trim()) {
          const prefix = text.toLowerCase()
          readyToSubmit = config.choices.some(choice => !choice.disabled && choice.name.toLowerCase().startsWith(prefix))
        }
        // Don't feed unmatched text into Inquirer's typeahead buffer before the first choice.
        if (!readyToSubmit) return
      }
    }
    if (key.sequence) input.write(key.sequence)
  }

  const wasRaw = source.isRaw ?? false
  const wasFlowing = source.readableFlowing
  emitKeypressEvents(source)
  source.on('keypress', onKeypress)
  let resume: ReturnType<typeof setImmediate> | undefined
  try {
    if (source.isTTY) source.setRawMode?.(true)
    const answer = select(config, {...context, input})
    // Let Inquirer install its key handler before forwarding any buffered input.
    resume = setImmediate(() => source.resume())
    return await answer
  } finally {
    if (resume) clearImmediate(resume)
    source.off('keypress', onKeypress)
    if (!wasFlowing) source.pause()
    if (source.isTTY) source.setRawMode?.(wasRaw)
    input.destroy()
  }
}

export async function withPromptSpacing<T>(
  prompt: () => Promise<T>,
  output: {isTTY?: boolean; write: (chunk: string) => unknown} = process.stdout
): Promise<T> {
  const answer = await prompt()
  if (output.isTTY) output.write('\n')
  return answer
}
