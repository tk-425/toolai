import {createPrompt, isDownKey, isEnterKey, isTabKey, isUpKey, makeTheme, useKeypress, usePagination, usePrefix, useState} from '@inquirer/core'
import {filterChoices, formatListMessage, LIST_PAGE_SIZE, type ListChoice} from './prompts.js'

type CheckboxChoice = ListChoice<string> & {checked?: boolean}

export const filterCheckbox = createPrompt<string[], {message: string; choices: readonly CheckboxChoice[]; filter?: boolean}>((config, done) => {
  const {choices, filter = false} = config
  const selectable = choices.filter(choice => !choice.disabled)
  const theme = makeTheme()
  const [status, setStatus] = useState<'idle' | 'done'>('idle')
  const [term, setTerm] = useState('')
  const [checked, setChecked] = useState(() => new Set(selectable.filter(choice => choice.checked).map(choice => choice.value)))
  const [position, setPosition] = useState(0)
  const [requiredError, setRequiredError] = useState(false)
  const visible = filter ? filterChoices(choices, term) : choices
  const navigable = visible.flatMap((choice, index) => choice.disabled ? [] : [index])
  const active = navigable[position]
  const focused = active === undefined ? undefined : visible[active]
  const prefix = usePrefix({status, theme})

  useKeypress((key, rl) => {
    if (status === 'done') return

    const bulk = 'meta' in key && key.meta === true && (key.name === 'a' || key.name === 'i')
    if (isEnterKey(key) || isTabKey(key) || isUpKey(key) || isDownKey(key) || bulk) {
      // Readline may clear the line on Enter or insert a tab. These keys act on the list.
      if (rl.line !== term) {
        rl.clearLine(0)
        rl.write(term)
      }
      if (isEnterKey(key)) {
        if (!checked.size) {
          setRequiredError(true)
        } else {
          setStatus('done')
          done(selectable.filter(choice => checked.has(choice.value)).map(choice => choice.value))
        }
      } else if (isTabKey(key) && focused) {
        const next = new Set(checked)
        if (!next.delete(focused.value)) next.add(focused.value)
        setChecked(next)
        setRequiredError(false)
      } else if (bulk) {
        const next = key.name === 'i'
          ? selectable.filter(choice => !checked.has(choice.value))
          : checked.size === selectable.length ? [] : selectable
        setChecked(new Set(next.map(choice => choice.value)))
        setRequiredError(false)
      } else if (navigable.length && (isUpKey(key) || isDownKey(key))) {
        const offset = isUpKey(key) ? -1 : 1
        setPosition((position + offset + navigable.length) % navigable.length)
        setRequiredError(false)
      }
    } else if (!filter) {
      if (rl.line) rl.clearLine(0)
    } else if (rl.line !== term) {
      setTerm(rl.line)
      setPosition(0)
      setRequiredError(false)
    }
  })

  const message = `${prefix} ${theme.style.message(formatListMessage(config.message, choices.length, filter), status)}`
  const page = usePagination({
    items: visible,
    active: active ?? 0,
    pageSize: LIST_PAGE_SIZE,
    renderItem: ({item, index}) => {
      const selected = checked.has(item.value) ? '◉' : '◯'
      if (item.disabled) {
        const reason = typeof item.disabled === 'string' ? item.disabled : '(disabled)'
        return theme.style.help(`  ${selected} ${item.name} ${reason}`)
      }
      const label = `${selected} ${item.name}`
      return index === active ? theme.style.highlight(`❯ ${label}`) : `  ${label}`
    }
  })

  if (status === 'done') {
    const answer = selectable.filter(choice => checked.has(choice.value)).map(choice => choice.name).join(', ')
    return `${message} ${theme.style.answer(answer)}`
  }

  const body = [
    page || theme.style.error('No results found'),
    focused?.description,
    requiredError ? theme.style.error('At least one choice must be selected') : undefined,
    theme.style.help(`${checked.size} checked • ↑↓ navigate • Tab toggle • Alt+A all/none • Alt+I invert all • ⏎ submit`)
  ].filter(Boolean).join('\n')
  return [filter ? `${message}\n> ${term}` : message, body]
})
