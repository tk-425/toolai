import {checkbox, confirm, select} from '@inquirer/prompts'
import {withExplicitChoice, withPromptSpacing} from '../terminal/prompts.js'
import type {Operation, Scope} from './types.js'
import {formatExitMessage, formatExitOutput} from './theme.js'

const SCROLL_HINT_PAGE_SIZE = 10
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

function formatScrollableMessage(message: string, choiceCount: number): string {
  return `${message} (${choiceCount} available, use arrow keys to see more if needed)`
}

export async function promptForScope(previous?: Scope): Promise<Scope> {
  try {
    return await withPromptSpacing(() => select<Scope>({
      message: 'Where would you like to manage links?',
      default: previous,
      choices: withExplicitChoice([
        {name: 'Project', value: 'project'},
        {name: 'Global', value: 'global'}
      ], previous)
    }))
  } catch (error) {
    if (isPromptCancel(error)) throw new PromptCancelled()
    throw error
  }
}

export function promptForOperation(previous?: Operation): Promise<Operation> {
  return withLinkBack(signal => select<Operation>({
    message: `What would you like to do?${BACK_HINT}`,
    default: previous,
    choices: withExplicitChoice([
      {name: 'Add', value: 'add'},
      {name: 'Remove', value: 'remove'}
    ], previous)
  }, {signal}))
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
  choices: Array<{name: string; value: string; description?: string; disabled?: boolean | string}>,
  previous?: string[]
): Promise<string[]> {
  return withLinkBack(signal => checkbox({
    message: `${formatScrollableMessage(message, choices.length)}${BACK_HINT}`,
    choices: previous ? choices.map(choice => ({...choice, checked: previous.includes(choice.value)})) : choices,
    pageSize: SCROLL_HINT_PAGE_SIZE,
    required: true
  }, {signal}))
}
