import {execute} from '@oclif/core'
import {getCancelMessage, isPromptCancel} from './lib/link/prompts.js'
import {formatExitMessage} from './lib/link/theme.js'

export async function run(): Promise<void> {
  await execute({dir: import.meta.url})
}

export async function handleCliError(error: unknown): Promise<void> {
  if (isPromptCancel(error) || (error instanceof Error && error.message === formatExitMessage())) {
    console.log(getCancelMessage())
    process.exitCode = 130
    return
  }

  throw error
}

await run().catch(handleCliError)
