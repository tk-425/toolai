import {stripVTControlCharacters} from 'node:util'
import {createPrompt, isDownKey, isEnterKey, isTabKey, isUpKey, makeTheme, useKeypress, useMemo, usePagination, usePrefix, useState} from '@inquirer/core'
import {select} from '@inquirer/prompts'
import pc from 'picocolors'

export const LIST_PAGE_SIZE = 10

export interface ListChoice<T extends string> {
  name: string
  value: T
  description?: string
  disabled?: boolean | string
}

export function filterChoices<T extends {name: string}>(choices: readonly T[], term: string): readonly T[] {
  if (!term) return choices
  const needle = term.toLowerCase()
  return choices.filter(choice => stripVTControlCharacters(choice.name).toLowerCase().includes(needle))
}

export function formatListMessage(message: string, total: number, filter: boolean): string {
  return `${message} (${total} available, ${filter ? 'type to filter, ' : ''}use arrow keys to see more if needed)`
}

export function selectList<T extends string>(
  message: string,
  choices: readonly ListChoice<T>[],
  options?: {default?: T; signal?: AbortSignal}
): Promise<T> {
  return select<T>({
    message: formatListMessage(message, choices.length, false),
    choices,
    pageSize: LIST_PAGE_SIZE,
    default: options?.default
  }, options?.signal ? {signal: options.signal} : undefined)
}

export function searchList<T extends string>(
  message: string,
  choices: readonly ListChoice<T>[],
  options?: {default?: T; signal?: AbortSignal}
): Promise<T> {
  return searchListFrom(message, choices.length, term => filterChoices(choices, term), options)
}

export function searchListFrom<T extends string>(
  message: string,
  total: number,
  source: (term: string) => readonly ListChoice<T>[],
  options?: {default?: T; signal?: AbortSignal}
): Promise<T> {
  // Inquirer Search has no loop option. Use the same navigation strategy as the Skill checklist.
  const prompt = createPrompt<T, {message: string}>((config, done) => {
    const theme = makeTheme()
    const [status, setStatus] = useState<'idle' | 'done'>('idle')
    const [term, setTerm] = useState('')
    const choices = useMemo(() => source(term), [term])
    const navigable = choices.flatMap((choice, index) => choice.disabled ? [] : [index])
    const [position, setPosition] = useState(() => Math.max(0, navigable.findIndex(index => choices[index].value === options?.default)))
    const active = navigable[position]
    const focused = active === undefined ? undefined : choices[active]
    const prefix = usePrefix({status, theme})

    useKeypress((key, rl) => {
      if (status === 'done') return

      if (isEnterKey(key) && focused) {
        setStatus('done')
        done(focused.value)
      } else if (isTabKey(key) && focused) {
        rl.clearLine(0)
        rl.write(focused.name)
        if (term !== focused.name) {
          setTerm(focused.name)
          setPosition(0)
        }
      } else if (isEnterKey(key) || isTabKey(key) || isUpKey(key) || isDownKey(key)) {
        // These keys act on the list, not the readline buffer.
        if (rl.line !== term) {
          rl.clearLine(0)
          rl.write(term)
        }
        if (navigable.length && (isUpKey(key) || isDownKey(key))) {
          const offset = isUpKey(key) ? -1 : 1
          setPosition((position + offset + navigable.length) % navigable.length)
        }
      } else if (rl.line !== term) {
        setTerm(rl.line)
        setPosition(0)
      }
    })

    const header = `${prefix} ${pc.bold(config.message)}`
    const page = usePagination({
      items: choices,
      active: active ?? 0,
      pageSize: LIST_PAGE_SIZE,
      renderItem: ({item, isActive}) => {
        if (item.disabled) {
          const reason = typeof item.disabled === 'string' ? item.disabled : '(disabled)'
          return theme.style.help(`- ${item.name} ${reason}`)
        }
        return isActive ? theme.style.highlight(`❯ ${item.name}`) : `  ${item.name}`
      }
    })

    if (status === 'done' && focused) return `${header} ${theme.style.answer(focused.name)}`

    const body = [
      page || (term ? theme.style.error('No results found') : ''),
      focused?.description && pc.cyan(focused.description),
      theme.style.help('↑↓ navigate • ⏎ select')
    ].filter(Boolean).join('\n')
    return [`${header}\n> ${pc.cyan(term)}`, body]
  })
  return prompt({message: formatListMessage(message, total, true)}, options?.signal ? {signal: options.signal} : undefined)
}

export async function withPromptSpacing<T>(
  prompt: () => Promise<T>,
  output: {isTTY?: boolean; write: (chunk: string) => unknown} = process.stdout
): Promise<T> {
  const answer = await prompt()
  if (output.isTTY) output.write('\n')
  return answer
}
