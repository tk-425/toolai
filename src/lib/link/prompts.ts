import {confirm} from '@inquirer/prompts'
import {filterCheckbox} from '../terminal/filter-checkbox.js'
import {selectList, withPromptSpacing, type ListChoice} from '../terminal/prompts.js'
import type {Operation, Scope} from './types.js'
import {formatExitMessage, formatExitOutput} from './theme.js'

const BACK_HINT = ' (Esc: go back)'

export const LINK_BACK = Symbol('link back')

async function withLinkBack<T>(prompt: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  const onKeypress = (_input: string | undefined, key?: {name?: string}) => {
    if (key?.name === 'escape') controller.abort(LINK_BACK)
  }
  const input = process.stdin
  input.on('keypress', onKeypress)
  try {
    return await withPromptSpacing(() => prompt(controller.signal))
  } catch (error) {
    if (controller.signal.reason === LINK_BACK) throw LINK_BACK
    if (isPromptCancel(error)) throw new PromptCancelled()
    throw error
  } finally {
    input.off('keypress', onKeypress)
  }
}

export class PromptCancelled extends Error {
  constructor() {
    super(formatExitMessage())
    this.name = 'PromptCancelled'
  }
}

export function isPromptCancel(error: unknown): boolean {
  return error instanceof PromptCancelled || (error instanceof Error && error.message.includes('SIGINT'))
}

export function getCancelMessage(): string {
  return formatExitOutput()
}

export async function promptForScope(previous?: Scope): Promise<Scope> {
  try {
    return await withPromptSpacing(() => selectList<Scope>('Where would you like to manage links?', [
      {name: 'Project', value: 'project'},
      {name: 'Global', value: 'global'}
    ], {default: previous}))
  } catch (error) {
    if (isPromptCancel(error)) throw new PromptCancelled()
    throw error
  }
}

export function promptForOperation(previous?: Operation): Promise<Operation> {
  return withLinkBack(signal => selectList<Operation>(`What would you like to do?${BACK_HINT}`, [
    {name: 'Add', value: 'add'},
    {name: 'Remove', value: 'remove'}
  ], {default: previous, signal}))
}

export function promptForAnotherSkill(scope: Scope, operation: Operation): Promise<boolean> {
  return promptForAnother(`Do you want to ${operation} another skill from toolai link skills option (${scope})?`)
}

export function promptForAnotherAgent(scope: Scope, operation: Operation): Promise<boolean> {
  return promptForAnother(`Do you want to ${operation} another agent from toolai link agents option (${scope})?`)
}

async function promptForAnother(message: string): Promise<boolean> {
  try {
    return await withPromptSpacing(() => confirm({
      message,
      default: false
    }))
  } catch (error) {
    if (isPromptCancel(error)) throw new PromptCancelled()
    throw error
  }
}

export function promptForMultiSelect(
  message: string,
  choices: Array<ListChoice<string>>,
  previous?: string[],
  options?: {filter?: boolean}
): Promise<string[]> {
  return withLinkBack(signal => filterCheckbox({
    message: `${message}${BACK_HINT}`,
    choices: previous ? choices.map(choice => ({...choice, checked: previous.includes(choice.value)})) : choices,
    filter: options?.filter ?? false
  }, {signal}))
}
