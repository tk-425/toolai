import {formatSummaryLine} from './output.js'
import {LINK_BACK} from './prompts.js'
import {formatBundleChoiceLabel, formatChoiceLabel, formatExitOutput, formatTargetChoiceLabel} from './theme.js'
import type {LinkFlowAdapter, Operation, Scope} from './types.js'

interface RunLinkFlowOptions {
  adapter: LinkFlowAdapter
  promptForScope: (previous?: Scope) => Promise<Scope>
  promptForOperation: (previous?: Operation) => Promise<Operation>
  promptForAnother?: (scope: Scope, operation: Operation) => Promise<boolean>
  promptForMultiSelect: (
    message: string,
    choices: Array<{name: string; value: string; description?: string; disabled?: boolean | string}>,
    previous?: string[]
  ) => Promise<string[]>
  promptForSkillMultiSelect?: RunLinkFlowOptions['promptForMultiSelect']
  render: (items: string[]) => void
}

class LinkPromptHistory {
  private steps: Array<{answer: unknown; interactive: boolean}> = []
  private next = 0
  private resumeAt = 0

  get position(): number {
    return this.next
  }

  back(): boolean {
    // The pending prompt consumed an index but has not saved an answer.
    for (let index = this.next - 2; index >= 0; index--) {
      if (this.steps[index]?.interactive) {
        this.resume(index)
        return true
      }
    }
    return false
  }

  restartFrom(index: number): void {
    this.steps.length = index
    this.resume(index)
  }

  private resume(index: number): void {
    this.resumeAt = index
    this.next = 0
  }

  async read<T>(read: (previous?: T) => Promise<T>, interactive = true): Promise<T> {
    const index = this.next++
    // An unchanged prefix takes the same typed steps on replay. A changed answer drops its suffix.
    const saved = this.steps[index]
    const previous = saved?.answer as T | undefined
    if (saved && (!interactive || index < this.resumeAt)) return saved.answer as T
    const answer = previous === undefined ? await read() : await read(previous)
    const unchanged = Array.isArray(previous) && Array.isArray(answer)
      ? previous.length === answer.length && previous.every((value, offset) => value === answer[offset])
      : previous === answer
    if (!unchanged) this.steps.length = index
    this.steps[index] = {answer, interactive}
    return answer
  }
}

export async function runLinkFlow(options: RunLinkFlowOptions): Promise<string[]> {
  const history = new LinkPromptHistory()
  const results: string[] = []

  while (true) {
    try {
      const scope = await history.read(options.promptForScope)
      const operation = await history.read(options.promptForOperation)
      const selectionStart = history.position
      const summary = await applyLinkSelection(options, history, scope, operation)
      results.push(...summary)
      if (summary.length === 0 || !options.promptForAnother) return results
      options.render([''])
      if (!await options.promptForAnother(scope, operation)) {
        options.render([formatExitOutput({afterAnsweredPrompt: true})])
        return results
      }
      history.restartFrom(selectionStart)
    } catch (error) {
      if (error !== LINK_BACK || !history.back()) throw error
    }
  }
}

async function applyLinkSelection(
  options: RunLinkFlowOptions,
  history: LinkPromptHistory,
  scope: Scope,
  operation: Operation
): Promise<string[]> {
  const choose = (
    message: string,
    choices: Parameters<RunLinkFlowOptions['promptForMultiSelect']>[1],
    prompt = options.promptForMultiSelect
  ) => history.read<string[]>(previous => previous === undefined ? prompt(message, choices) : prompt(message, choices, previous))
  const items = await history.read(() => options.adapter.discoverItems(scope, operation), false)
  if (items.length === 0) {
    options.render([
      'No items are available for the selected scope and operation.'
    ])
    return []
  }

  const itemChoices = items.map(item => ({
    name: formatChoiceLabel(
      item.marker,
      item.kind === 'bundle' ? formatBundleChoiceLabel(item.name) : item.name
    ),
    value: item.name,
    disabled: operation === 'add' && item.marker === '[✓]' ? 'Already linked' : undefined,
    description: item.marker === '[-]' ? 'Partially linked' : undefined
  }))

  if (itemChoices.every(choice => choice.disabled)) {
    options.render([
      'All discovered items are already linked for the selected scope.'
    ])
    return []
  }

  const selectedItems = await choose('Select items', itemChoices, options.promptForSkillMultiSelect)

  const expandedItems: string[] = []
  const itemsByName = new Map(items.map(item => [item.name, item]))

  for (const itemName of selectedItems) {
    const item = itemsByName.get(itemName)
    if (item?.kind === 'bundle' && item.members) {
      const memberChoices = [
        {name: 'All', value: '__all__'},
        ...item.members.map(member => ({
          name: member,
          value: member
        }))
      ]
      const selectedMembers = await choose(`Select members from ${itemName}`, memberChoices, options.promptForSkillMultiSelect)
      if (selectedMembers.includes('__all__')) {
        expandedItems.push(...item.members)
      } else {
        expandedItems.push(...selectedMembers)
      }
    } else {
      expandedItems.push(itemName)
    }
  }

  const targets = await history.read(() => options.adapter.discoverTargets(scope, operation, expandedItems), false)
  if (targets.length === 0) {
    options.render([
      'No targets available for the selected scope. If you chose project scope, run this command from the project root or choose global.'
    ])
    return []
  }
  const targetChoices = [
    ...(targets.length > 1 ? [{name: 'All', value: '__all__'}] : []),
    ...targets.map(target => ({
      name: formatTargetChoiceLabel(target.marker, target.name, target.path),
      value: target.name
    }))
  ]
  const selectedTargetValues = await choose('Select targets', targetChoices)
  const selectedTargets = selectedTargetValues.includes('__all__')
    ? targets.map(target => target.name)
    : selectedTargetValues

  const summary = await options.adapter.apply(scope, operation, expandedItems, selectedTargets)
  options.render(summary.map(formatSummaryLine))
  return summary
}
