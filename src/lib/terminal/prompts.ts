export async function withPromptSpacing<T>(
  prompt: () => Promise<T>,
  output: {isTTY?: boolean; write: (chunk: string) => unknown} = process.stdout
): Promise<T> {
  const answer = await prompt()
  if (output.isTTY) output.write('\n')
  return answer
}
