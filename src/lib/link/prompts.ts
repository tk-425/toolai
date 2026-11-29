import {checkbox, confirm, select} from '@inquirer/prompts'
import {withPromptSpacing} from '../terminal/prompts.js'
import type {Operation, Scope} from './types.js'
import {formatExitMessage} from './theme.js'

const SCROLL_HINT_PAGE_SIZE = 10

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
  return formatExitMessage()
}

function formatScrollableMessage(message: string, choiceCount: number): string {
  return `${message} (${choiceCount} available, use arrow keys to see more if needed)`
}

export async function promptForScope(): Promise<Scope> {
  try {
    return await withPromptSpacing(() => select<Scope>({
      message: 'Where would you like to manage links?',
      choices: [
        {name: 'Project', value: 'project'},
        {name: 'Global', value: 'global'}
      ]
    }))
  } catch (error) {
    if (isPromptCancel(error)) throw new PromptCancelled()
    throw error
  }
}

export async function promptForOperation(): Promise<Operation> {
  try {
    return await withPromptSpacing(() => select<Operation>({
      message: 'What would you like to do?',
      choices: [
        {name: 'Add', value: 'add'},
        {name: 'Remove', value: 'remove'}
      ]
    }))
  } catch (error) {
    if (isPromptCancel(error)) throw new PromptCancelled()
    throw error
  }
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

export async function promptForMultiSelect(
  message: string,
  choices: Array<{name: string; value: string; description?: string; disabled?: boolean | string}>
): Promise<string[]> {
  try {
    return await withPromptSpacing(() => checkbox({
      message: formatScrollableMessage(message, choices.length),
      choices,
      pageSize: SCROLL_HINT_PAGE_SIZE
    }))
  } catch (error) {
    if (isPromptCancel(error)) throw new PromptCancelled()
    throw error
  }
}
