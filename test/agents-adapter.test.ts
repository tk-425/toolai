import {lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {afterEach, describe, expect, it, vi} from 'vitest'
import {toAgentName} from '../src/lib/adapters/agents.js'
import {targetVisible} from '../src/lib/adapters/helpers.js'

afterEach(() => {
  vi.restoreAllMocks()
  vi.resetModules()
})

describe('agents adapter', () => {
  it('strips the md suffix for display names', () => {
    expect(toAgentName('explorer.md')).toBe('explorer')
  })

  it('uses config-backed platform targets for global agent links', async () => {
    vi.doMock('../src/lib/config/platform-targets.js', () => ({
      getAgentTargets: vi.fn().mockResolvedValue([
        {label: 'Claude Code', path: '~/.claude/agents', resolvedPath: '~/.claude/agents'},
        {label: 'Code', path: '~/.code/agents', resolvedPath: '~/.code/agents'}
      ])
    }))

    const {createAgentsAdapter} = await import('../src/lib/adapters/agents.js')
    const adapter = createAgentsAdapter(() => undefined)
    const targets = await adapter.discoverTargets('global', 'add', [])

    expect(targets.map(target => target.path)).toEqual(['~/.claude/agents', '~/.code/agents'])
  })

  it('uses project-root-anchored display paths with separate resolved paths', async () => {
    vi.doMock('../src/lib/config/platform-targets.js', () => ({
      getAgentTargets: vi.fn().mockResolvedValue([
        {label: 'Claude Code', path: '.claude/agents', resolvedPath: '/repo/.claude/agents'}
      ])
    }))

    const {createAgentsAdapter} = await import('../src/lib/adapters/agents.js')
    const adapter = createAgentsAdapter(() => undefined)
    const targets = await adapter.discoverTargets('project', 'add', [])

    expect(targets.map(target => target.path)).toEqual(['.claude/agents'])
  })

  it('links only a standalone AGENTS.md selection to Freehand and preserves a regular file', async () => {
    vi.doUnmock('../src/lib/config/platform-targets.js')
    const home = await mkdtemp(path.join(tmpdir(), 'toolai-freehand-agents-'))
    vi.stubEnv('HOME', home)
    try {
      const configDir = path.join(home, '.toolai')
      const agentsDir = path.join(home, 'agents')
      const freehandDir = path.join(home, '.freehand')
      const source = path.join(agentsDir, 'AGENTS.md')
      const destination = path.join(freehandDir, 'AGENTS.md')
      await mkdir(configDir)
      await mkdir(agentsDir)
      await writeFile(path.join(configDir, 'config.yaml'), 'paths:\n  agents-root: ~/agents\n')
      await writeFile(source, 'Shared instructions')
      await writeFile(path.join(agentsDir, 'explorer.md'), 'Unrelated agent')

      const {createAgentsAdapter} = await import('../src/lib/adapters/agents.js')
      const adapter = createAgentsAdapter(() => undefined)
      const freehand = async (operation: 'add' | 'remove', items: string[]) =>
        (await adapter.discoverTargets('global', operation, items)).find(target => target.name === 'Freehand')

      expect(await freehand('add', ['AGENTS'])).toMatchObject({path: '~/.freehand/AGENTS.md', marker: '[ ]'})
      expect(await freehand('add', ['explorer'])).toBeUndefined()
      expect(await freehand('add', ['AGENTS', 'explorer'])).toBeUndefined()
      expect(await adapter.apply('global', 'add', ['AGENTS', 'explorer'], ['Freehand'])).toEqual([])
      await expect(lstat(freehandDir)).rejects.toMatchObject({code: 'ENOENT'})

      // An existing directory target still counts as fully linked for an unrelated agent.
      for (const target of await adapter.discoverTargets('global', 'add', ['explorer'])) {
        const directory = path.join(home, target.path.slice(2))
        await mkdir(directory, {recursive: true})
        await symlink(path.join(agentsDir, 'explorer.md'), path.join(directory, 'explorer.md'))
      }
      expect(await adapter.discoverItems('global', 'add')).toContainEqual({name: 'explorer', marker: '[✓]'})

      await mkdir(freehandDir)
      await writeFile(destination, 'Personal instructions')
      expect(await freehand('remove', ['AGENTS'])).toBeUndefined()
      expect(await adapter.apply('global', 'add', ['AGENTS'], ['Freehand'])).toEqual([
        expect.stringContaining('Refusing to overwrite non-symlink')
      ])
      expect(await readFile(destination, 'utf8')).toBe('Personal instructions')
      await rm(destination)

      expect(await adapter.apply('global', 'add', ['AGENTS'], ['Freehand'])).toEqual(['[Freehand] AGENTS: created'])
      expect(await readlink(destination)).toBe(source)
      expect(await freehand('remove', ['AGENTS'])).toMatchObject({path: '~/.freehand/AGENTS.md', marker: '[✓]'})
      expect(await adapter.apply('global', 'remove', ['AGENTS'], ['Freehand'])).toEqual(['[Freehand] AGENTS: removed'])
      await expect(lstat(destination)).rejects.toMatchObject({code: 'ENOENT'})
      expect(await readFile(source, 'utf8')).toBe('Shared instructions')
    } finally {
      vi.unstubAllEnvs()
      await rm(home, {recursive: true, force: true})
    }
  })

  it('shows only linked targets during remove flows', () => {
    expect(targetVisible('remove', 0)).toBe(false)
    expect(targetVisible('remove', 1)).toBe(true)
  })
})
