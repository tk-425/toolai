import {PassThrough, Writable} from 'node:stream'
import {setImmediate as nextTurn} from 'node:timers/promises'
import {stripVTControlCharacters} from 'node:util'
import {beforeEach, describe, expect, it, vi} from 'vitest'
import {promptSearchSelect, promptSelect} from '../src/lib/centralize/prompts.js'
import {filterCheckbox} from '../src/lib/terminal/filter-checkbox.js'
import {selectList, withPromptSpacing} from '../src/lib/terminal/prompts.js'

vi.mock('@inquirer/prompts', async importOriginal => {
  const prompts = await importOriginal<typeof import('@inquirer/prompts')>()
  return {
    ...prompts,
    select: <T>(config: Parameters<typeof prompts.select<T>>[0], context?: Parameters<typeof prompts.select<T>>[1]) =>
      prompts.select(config, {
        ...context,
        input: context?.input ?? process.stdin,
        output: new Writable({write(_chunk, _encoding, done) { done() }})
      })
  }
})

describe('promptSelect keyboard input', () => {
  const one = {name: 'One', value: 'one'}
  const two = {name: 'Two', value: 'two'}

  it.each([
    {scenario: 'fresh menu', choices: [one, two], key: '', expected: 'one'},
    {scenario: 'single option', choices: [one], key: '', expected: 'one'},
    {scenario: 'arrow navigation', choices: [one, two], key: '\u001b[B', expected: 'two'},
    {scenario: 'no substring filter', choices: [one, two], key: 'WO', expected: 'one'}
  ])('submits the highlighted row with Enter ($scenario)', async ({choices, key, expected}) => {
    const input = new PassThrough()
    // A non-TTY stream is sufficient for readline; the prompt does not need terminal methods here.
    const stdin = vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as unknown as typeof process.stdin)
    const answer = promptSelect('Pick a value', choices)
    const settled = vi.fn()
    void answer.then(settled, settled)
    try {
      for (let turn = 0; turn < 3; turn += 1) await nextTurn()
      if (key) {
        input.write(key)
        for (let turn = 0; turn < 3; turn += 1) await nextTurn()
        expect(settled).not.toHaveBeenCalled()
      }
      input.write('\r')
      for (let turn = 0; turn < 3; turn += 1) await nextTurn()
      expect(settled).toHaveBeenCalledExactlyOnceWith(expected)
    } finally {
      if (!settled.mock.calls.length) input.write('\u0003')
      await answer.catch(() => undefined)
      stdin.mockRestore()
      input.destroy()
    }
  })
})

it('keeps the previous answer highlighted when reopening a plain list', async () => {
  const input = new PassThrough()
  const stdin = vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as unknown as typeof process.stdin)
  const answer = selectList('Pick a value', [{name: 'One', value: 'one'}, {name: 'Two', value: 'two'}], {default: 'two'})
  const settled = vi.fn()
  void answer.then(settled, settled)
  try {
    for (let turn = 0; turn < 3; turn += 1) await nextTurn()
    input.write('\r')
    for (let turn = 0; turn < 3; turn += 1) await nextTurn()
    expect(settled).toHaveBeenCalledExactlyOnceWith('two')
  } finally {
    if (!settled.mock.calls.length) input.write('\u0003')
    await answer.catch(() => undefined)
    stdin.mockRestore()
    input.destroy()
  }
})

describe('promptSearchSelect typing filter', () => {
  const one = {name: 'One', value: 'one'}
  const two = {name: 'Two', value: 'two'}

  beforeEach(() => {
    const output = new Writable({write(_chunk, _encoding, done) { done() }})
    const stdout = vi.spyOn(process, 'stdout', 'get').mockReturnValue(output as unknown as typeof process.stdout)
    return () => {
      stdout.mockRestore()
      output.destroy()
    }
  })

  async function waitForSearchTerm(source: ReturnType<typeof vi.fn>, term: string): Promise<void> {
    for (let turn = 0; turn < 50; turn += 1) {
      if (source.mock.calls.some(call => call[0] === term)) break
      await nextTurn()
    }
    for (let turn = 0; turn < 3; turn += 1) await nextTurn()
  }

  const boundaryCases = [
    {scenario: 'Up from the first result', keys: ['\u001b[A'], expected: 'last'},
    {scenario: 'Down from the last result', keys: ['\u001b[B', '\u001b[B'], expected: 'first'}
  ]

  describe.each(['display labels', 'custom source'] as const)('%s', matcher => {
    it.each(boundaryCases)('wraps $scenario within filtered, enabled results', async ({keys, expected}) => {
      const input = new PassThrough()
      const stdin = vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as unknown as typeof process.stdin)
      const choices = [
        {name: 'Outside filter', value: 'outside'},
        {name: 'Skill one', value: 'first'},
        {name: 'Skill disabled', value: 'disabled', disabled: true},
        {name: 'Skill two', value: 'last'}
      ]
      const source = vi.fn((term: string) => choices.filter(choice => choice.name.toLowerCase().includes(term)))
      const answer = matcher === 'display labels'
        ? promptSelect('Pick a skill', choices, {filter: true})
        : promptSearchSelect('Pick a skill', choices.length, source)
      const settled = vi.fn()
      void answer.then(settled, settled)
      async function send(key: string): Promise<void> {
        input.write(key)
        for (let turn = 0; turn < 3; turn += 1) await nextTurn()
      }
      try {
        for (let turn = 0; turn < 3; turn += 1) await nextTurn()
        await send('missing')
        await send('\r')
        expect(settled).not.toHaveBeenCalled()
        for (const _ of 'missing') await send('\u007f')
        await send('skill')
        for (const key of keys) await send(key)
        await send('\r')
        expect(settled).toHaveBeenCalledExactlyOnceWith(expected)
      } finally {
        if (!settled.mock.calls.length) input.write('\u0003')
        await answer.catch(() => undefined)
        stdin.mockRestore()
        input.destroy()
      }
    })
  })

  it('filters as keys arrive and submits the highlighted filtered row with Enter', async () => {
    const input = new PassThrough()
    // A non-TTY stream is sufficient for readline; the prompt does not need terminal methods here.
    const stdin = vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as unknown as typeof process.stdin)
    const source = vi.fn((term: string) => [one, two].filter(choice => choice.name.toLowerCase().includes(term)))
    const answer = promptSearchSelect('Pick a value', 2, source)
    const settled = vi.fn()
    void answer.then(settled, settled)
    try {
      // Inquirer defers the first render by one tick and discards keystrokes that arrive
      // before its keypress listener attaches; type only after the prompt is listening.
      await waitForSearchTerm(source, '')
      input.write('tw')
      await waitForSearchTerm(source, 'tw')
      input.write('o')
      await waitForSearchTerm(source, 'two')
      expect(source).toHaveBeenCalledWith('tw')
      expect(source).toHaveBeenCalledWith('two')
      input.write('\r')
      await nextTurn()
      await nextTurn()
      await nextTurn()
      expect(settled).toHaveBeenCalledExactlyOnceWith('two')
    } finally {
      if (!settled.mock.calls.length) input.write('\u0003')
      await answer.catch(() => undefined)
      stdin.mockRestore()
      input.destroy()
    }
  })

  it('keeps the full list for an empty term and submits the first row with Enter', async () => {
    const input = new PassThrough()
    const stdin = vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as unknown as typeof process.stdin)
    const source = vi.fn((term: string) => [one, two].filter(choice => term === '' || choice.name.toLowerCase().includes(term)))
    const answer = promptSearchSelect('Pick a value', 2, source)
    const settled = vi.fn()
    void answer.then(settled, settled)
    try {
      await waitForSearchTerm(source, '')
      expect(source).toHaveBeenCalledWith('')
      input.write('\r')
      await nextTurn()
      await nextTurn()
      await nextTurn()
      expect(settled).toHaveBeenCalledExactlyOnceWith('one')
    } finally {
      if (!settled.mock.calls.length) input.write('\u0003')
      await answer.catch(() => undefined)
      stdin.mockRestore()
      input.destroy()
    }
  })
})

describe('filterCheckbox', () => {
  it('requires a check and preserves selections across filters without checking disabled rows', async () => {
    const input = new PassThrough()
    let screen = ''
    const output = new Writable({write(chunk, _encoding, done) {
      screen = stripVTControlCharacters(String(chunk))
      done()
    }})
    const choices = [
      {name: 'Alpha one', value: 'alpha'},
      {name: 'Beta two', value: 'disabled', disabled: 'Already linked'},
      {name: 'Beta three', value: 'beta'},
      {name: 'Betamax', value: 'betamax'}
    ]
    const answer = filterCheckbox({message: 'Select items', choices, filter: true}, {input, output})
    const settled = vi.fn()
    void answer.then(settled, settled)
    async function send(key: string): Promise<void> {
      input.write(key)
      for (let turn = 0; turn < 3; turn += 1) await nextTurn()
    }
    try {
      await nextTurn()
      expect(screen).toContain('type to filter')
      expect(screen).toContain('\n>\n')
      await send('\r')
      expect(settled).not.toHaveBeenCalled()
      expect(screen).toContain('At least one choice must be selected')
      await send('\t')
      await send('BETA ')
      expect(screen).toContain('\n> BETA\n')
      expect(screen).not.toContain('Alpha one')
      expect(screen).not.toContain('Betamax')
      expect(screen).toContain('Already linked')
      expect(screen).toContain('1 checked')
      await send('\t')
      expect(screen).toContain('\n> BETA\n')
      expect(screen).toContain('2 checked')
      await send('\r')
      expect(settled).toHaveBeenCalledExactlyOnceWith(['alpha', 'beta'])
    } finally {
      if (!settled.mock.calls.length) input.write('\u0003')
      await answer.catch(() => undefined)
      input.destroy()
      output.destroy()
    }
  })

  it('submits a prechecked answer even when there are no matching rows', async () => {
    const input = new PassThrough()
    const output = new Writable({write(_chunk, _encoding, done) { done() }})
    const answer = filterCheckbox({message: 'Select items', choices: [{name: 'One', value: 'one', checked: true}], filter: true}, {input, output})
    const settled = vi.fn()
    void answer.then(settled, settled)
    try {
      await nextTurn()
      input.write('no results')
      await nextTurn()
      input.write('\r')
      for (let turn = 0; turn < 3; turn += 1) await nextTurn()
      expect(settled).toHaveBeenCalledExactlyOnceWith(['one'])
    } finally {
      if (!settled.mock.calls.length) input.write('\u0003')
      await answer.catch(() => undefined)
      input.destroy()
      output.destroy()
    }
  })
})

it('keeps every plain checklist row visible while ignoring typed filter text', async () => {
  const input = new PassThrough()
  let screen = ''
  const output = new Writable({write(chunk, _encoding, done) {
    const frame = stripVTControlCharacters(String(chunk))
    if (frame.trim()) screen = frame
    done()
  }})
  const answer = filterCheckbox({
    message: 'Select targets',
    choices: [{name: 'Alpha', value: 'alpha'}, {name: 'Beta', value: 'beta'}]
  }, {input, output})
  const settled = vi.fn()
  void answer.then(settled, settled)
  try {
    await nextTurn()
    input.write('BETA')
    await nextTurn()
    expect(screen).toContain('Alpha')
    expect(screen).toContain('Beta')
    expect(screen).not.toContain('type to filter')
    expect(screen).not.toMatch(/^>/m)
    input.write('\u001b[B\t\r')
    for (let turn = 0; turn < 3; turn += 1) await nextTurn()
    expect(settled).toHaveBeenCalledExactlyOnceWith(['beta'])
  } finally {
    if (!settled.mock.calls.length) input.write('\u0003')
    await answer.catch(() => undefined)
    input.destroy()
    output.destroy()
  }
})

describe('withPromptSpacing', () => {
  it('writes one newline only after the TTY prompt is answered', async () => {
    const output = {isTTY: true, write: vi.fn()}
    const result = withPromptSpacing(async () => {
      expect(output.write).not.toHaveBeenCalled()
      return false
    }, output)
    expect(output.write).not.toHaveBeenCalled()
    await expect(result).resolves.toBe(false)
    expect(output.write).toHaveBeenCalledExactlyOnceWith('\n')
  })

  it('preserves prompt errors without adding spacing', async () => {
    const output = {isTTY: true, write: vi.fn()}
    const error = new Error('cancelled')
    await expect(withPromptSpacing(() => Promise.reject(error), output)).rejects.toBe(error)
    expect(output.write).not.toHaveBeenCalled()
  })

  it('does not add spacing to non-TTY output', async () => {
    const output = {write: vi.fn()}
    await expect(withPromptSpacing(async () => 'answer', output)).resolves.toBe('answer')
    expect(output.write).not.toHaveBeenCalled()
  })
})
