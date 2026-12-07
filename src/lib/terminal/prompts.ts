import {stripVTControlCharacters} from 'node:util'
import type {Status} from '@inquirer/core'
import {search, select} from '@inquirer/prompts'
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
  return search<T>({
    message: formatListMessage(message, total, true),
    pageSize: LIST_PAGE_SIZE,
    default: options?.default,
    source: term => source(term ?? ''),
    theme: {
      style: {
        message: (text: string, status: Status) => status === 'done' ? pc.bold(text) : `${pc.bold(text)}\n>`,
        // Search trims trailing whitespace; keep the cursor after the empty marker's space.
        searchTerm: (text: string) => text ? pc.cyan(text) : '\u001b[0m'
      }
    }
  }, options?.signal ? {signal: options.signal} : undefined)
}

export async function withPromptSpacing<T>(
  prompt: () => Promise<T>,
  output: {isTTY?: boolean; write: (chunk: string) => unknown} = process.stdout
): Promise<T> {
  const answer = await prompt()
  if (output.isTTY) output.write('\n')
  return answer
}
