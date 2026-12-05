type PromptChoice<T extends string> = {
  name: string
  value: T
  description?: string
  disabled?: boolean | string
}

export function withExplicitChoice<T extends string>(choices: PromptChoice<T>[], previous?: T): PromptChoice<T>[] {
  const first = choices[0]
  if (previous !== undefined || !first) return choices

  // Inquirer focuses disabled rows but does not submit their values.
  return [{name: 'Choose an option', value: first.value, disabled: true}, ...choices]
}

export async function withPromptSpacing<T>(
  prompt: () => Promise<T>,
  output: {isTTY?: boolean; write: (chunk: string) => unknown} = process.stdout
): Promise<T> {
  const answer = await prompt()
  if (output.isTTY) output.write('\n')
  return answer
}
