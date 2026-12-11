import {lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
import {
  buildBundleEntries,
  createSkillsAdapter,
  detectBundles,
  shouldHideStandaloneBundleSource
} from '../src/lib/adapters/skills.js'
import {getLinkMarker, targetVisible} from '../src/lib/adapters/helpers.js'
import * as config from '../src/lib/config/toolai-config.js'

describe('skills adapter', () => {
  it('does not exclude previously global skill names from bundle detection', () => {
    const aliases = new Map([
      ['discuss', 'team-pack/discuss'],
      ['web-fetch', 'team-pack/web-fetch']
    ])

    expect(detectBundles(aliases)).toEqual(
      new Map([
        ['team-pack', ['discuss', 'web-fetch']]
      ])
    )
  })

  it('detects bundle aliases from top-level symlink targets', () => {
    const aliases = new Map([
      ['autoplan', 'gstack/autoplan'],
      ['i-adapt', 'impeccable/i-adapt']
    ])

    expect(detectBundles(aliases)).toEqual(
      new Map([
        ['gstack', ['autoplan']],
        ['impeccable', ['i-adapt']]
      ])
    )
  })

  it('returns one bundle row instead of one row per bundle member', () => {
    const entries = buildBundleEntries(
      new Map([
        ['expo', ['expo-api-routes', 'expo-dev-client']]
      ]),
      new Map([
        ['expo-api-routes', 0],
        ['expo-dev-client', 0]
      ]),
      2,
      'add'
    )

    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      name: 'expo',
      detail: 'bundle',
      kind: 'bundle',
      members: ['expo-api-routes', 'expo-dev-client']
    })
  })

  it('hides duplicate standalone bundle source directories', () => {
    expect(
      shouldHideStandaloneBundleSource(
        'agent-skills',
        new Set(['vercel-labs-agent-skills']),
        new Map([
          ['vercel-labs-agent-skills', [
            'vercel-cli-with-tokens',
            'vercel-composition-patterns',
            'vercel-deploy-to-vercel'
          ]]
        ]),
        [
          'vercel-cli-with-tokens',
          'vercel-composition-patterns',
          'vercel-deploy-to-vercel'
        ]
      )
    ).toBe(true)
  })

  it('marks partial skill coverage with [-]', () => {
    expect(getLinkMarker(1, 3)).toBe('[-]')
  })

  it('shows only linked targets during remove flows', () => {
    expect(targetVisible('remove', 0)).toBe(false)
    expect(targetVisible('remove', 1)).toBe(true)
  })
})

describe('Antigravity project skills', () => {
  const label = 'Antigravity (agy)'
  let fixture: string
  let project: string
  let store: string
  let manifest: string
  let copies: string
  const adapter = createSkillsAdapter(() => undefined)

  beforeEach(async () => {
    fixture = await mkdtemp(path.join(tmpdir(), 'toolai-agy-test-'))
    project = path.join(fixture, 'workspace')
    store = path.join(fixture, 'store')
    manifest = path.join(project, '.agents/skills.json')
    copies = path.join(project, '.antigravity/skills')
    await mkdir(project)
    for (const skill of ['solo', 'pack/alpha', 'pack/beta']) {
      const dir = path.join(store, skill)
      await mkdir(dir, {recursive: true})
      await writeFile(path.join(dir, 'SKILL.md'), `Skill ${skill}`)
      await writeFile(path.join(dir, 'example.txt'), 'asset')
    }
    await symlink('pack/alpha', path.join(store, 'alpha'), 'dir')
    await symlink('pack/beta', path.join(store, 'beta'), 'dir')
    vi.spyOn(process, 'cwd').mockReturnValue(project)
    vi.spyOn(config, 'getConfiguredPlatforms').mockResolvedValue(config.DEFAULT_PLATFORM_CONFIG)
    vi.spyOn(config, 'getConfiguredSkillsRoot').mockResolvedValue(store)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await rm(fixture, {recursive: true, force: true})
  })

  async function seedManifest(content: string) {
    await mkdir(path.dirname(manifest), {recursive: true})
    await writeFile(manifest, content)
  }

  it('creates the manifest and copies a standalone skill and only the selected bundle member', async () => {
    expect(await adapter.discoverTargets('project', 'add', ['solo', 'alpha'])).toContainEqual({
      name: label, path: '.antigravity/skills', marker: '[ ]', detail: 'linked 0/2'
    })
    await expect(adapter.apply('project', 'add', ['solo', 'alpha'], [label])).resolves.toEqual([
      `[${label}] solo: created`, `[${label}] alpha: created`
    ])
    expect(JSON.parse(await readFile(manifest, 'utf8'))).toEqual({entries: [{path: '.antigravity/skills'}]})
    for (const skill of ['solo', 'alpha']) {
      const dir = path.join(copies, skill)
      expect((await lstat(dir)).isDirectory()).toBe(true)
      expect(await readFile(path.join(dir, 'example.txt'), 'utf8')).toBe('asset')
    }
    await expect(lstat(path.join(copies, 'beta'))).rejects.toMatchObject({code: 'ENOENT'})
    expect(await adapter.discoverTargets('project', 'add', ['solo', 'alpha'])).toContainEqual({
      name: label, path: '.antigravity/skills', marker: '[✓]', detail: 'linked 2/2'
    })
    await writeFile(path.join(copies, 'solo/SKILL.md'), 'project edit')
    await expect(adapter.apply('project', 'add', ['solo'], [label])).resolves.toEqual([`[${label}] solo: skipped`])
    expect(await readFile(path.join(copies, 'solo/SKILL.md'), 'utf8')).toBe('project edit')
  })

  it('appends an exact entry, preserving existing fields, and does not rewrite on repeat Add', async () => {
    const existing = {
      entries: [{path: 'other/.antigravity/skills', exclude: ['old']}],
      inherits: [{path: '../other.json'}],
      custom: {enabled: true}
    }
    await seedManifest(JSON.stringify(existing))
    await adapter.apply('project', 'add', ['solo'], [label])
    const registered = await readFile(manifest, 'utf8')
    expect(JSON.parse(registered)).toEqual({...existing, entries: [...existing.entries, {path: '.antigravity/skills'}]})
    await adapter.apply('project', 'add', ['solo'], [label])
    expect(await readFile(manifest, 'utf8')).toBe(registered)
  })

  it('recognizes an existing equivalent path and preserves the manifest verbatim', async () => {
    const existing = '{ "entries" : [{ "path": "./.antigravity/skills/", "exclude": ["beta"] }] }'
    await seedManifest(existing)
    await expect(adapter.apply('project', 'add', ['solo'], [label])).resolves.toEqual([`[${label}] solo: created`])
    expect(await readFile(manifest, 'utf8')).toBe(existing)
  })

  it.each(['{broken', '{"entries":{}}'])('leaves an invalid manifest unchanged and skips only Antigravity (%s)', async invalid => {
    await seedManifest(invalid)
    const result = await adapter.apply('project', 'add', ['solo'], [label, 'Agents'])
    expect(result).toEqual([expect.stringMatching(/^\[Antigravity \(agy\)\] Invalid /), '[Agents] solo: created'])
    expect(await readFile(manifest, 'utf8')).toBe(invalid)
    await expect(lstat(copies)).rejects.toMatchObject({code: 'ENOENT'})
    const agentsLink = path.join(project, '.agents/skills/solo')
    expect((await lstat(agentsLink)).isSymbolicLink()).toBe(true)
    expect(await realpath(agentsLink)).toBe(await realpath(path.join(store, 'solo')))
  })

  it('does not take over existing files, symlinks, or non-skill directories', async () => {
    await mkdir(path.join(copies, 'beta'), {recursive: true})
    await writeFile(path.join(copies, 'solo'), 'user file')
    await symlink(path.join(store, 'alpha'), path.join(copies, 'alpha'), 'dir')
    const result = await adapter.apply('project', 'add', ['solo', 'alpha', 'beta'], [label])
    expect(result).toHaveLength(3)
    expect(result.every(line => line.includes('Refusing to overwrite'))).toBe(true)
    expect(await readFile(path.join(copies, 'solo'), 'utf8')).toBe('user file')
    expect((await lstat(path.join(copies, 'alpha'))).isSymbolicLink()).toBe(true)
    await expect(lstat(path.join(copies, 'beta/SKILL.md'))).rejects.toMatchObject({code: 'ENOENT'})
  })

  it('does not write through a symlinked manifest directory', async () => {
    await symlink(store, path.dirname(manifest), 'dir')
    const result = await adapter.apply('project', 'add', ['solo'], [label])
    expect(result[0]).toContain('Expected a real directory')
    await expect(lstat(path.join(store, 'skills.json'))).rejects.toMatchObject({code: 'ENOENT'})
    await expect(lstat(copies)).rejects.toMatchObject({code: 'ENOENT'})
  })

  it('keeps discovery usable if the Antigravity directory path is occupied by a file', async () => {
    await seedManifest('{"entries":[{"path":".antigravity/skills"}]}')
    await writeFile(path.dirname(copies), 'user file')
    expect(await adapter.discoverItems('project', 'add')).toEqual(expect.arrayContaining([
      expect.objectContaining({name: 'solo', marker: '[ ]'})
    ]))
    const result = await adapter.apply('project', 'add', ['solo'], [label, 'Gemini'])
    expect(result).toEqual([expect.stringContaining('Expected a real directory'), '[Gemini] solo: created'])
    expect(await readFile(path.dirname(copies), 'utf8')).toBe('user file')
  })

  it('does not write a manifest for an existing target and removes Antigravity skill copies while preserving the manifest', async () => {
    await adapter.apply('project', 'add', ['solo'], ['Gemini'])
    const gemini = path.join(project, '.gemini/skills/solo')
    expect((await lstat(gemini)).isSymbolicLink()).toBe(true)
    await expect(lstat(manifest)).rejects.toMatchObject({code: 'ENOENT'})

    await adapter.apply('project', 'add', ['solo', 'alpha'], [label])
    const manifestBefore = await readFile(manifest, 'utf8')
    expect((await adapter.discoverTargets('project', 'remove', ['solo'])).map(target => target.name)).toEqual(['Gemini', label])

    await expect(adapter.apply('project', 'remove', ['solo'], [label])).resolves.toEqual([`[${label}] solo: removed`])
    await expect(lstat(path.join(copies, 'solo'))).rejects.toMatchObject({code: 'ENOENT'})
    expect((await lstat(path.join(copies, 'alpha'))).isDirectory()).toBe(true)
    expect((await lstat(gemini)).isSymbolicLink()).toBe(true)
    expect(await readFile(manifest, 'utf8')).toBe(manifestBefore)
  })

  it('discovers and removes Antigravity skill copies even when the manifest is absent', async () => {
    await adapter.apply('project', 'add', ['alpha'], [label])
    await rm(manifest)
    expect(await adapter.discoverItems('project', 'remove')).toContainEqual(
      expect.objectContaining({name: 'pack', kind: 'bundle'})
    )
    expect((await adapter.discoverTargets('project', 'remove', ['alpha'])).map(target => target.name)).toEqual([label])
    await expect(adapter.apply('project', 'remove', ['alpha'], [label])).resolves.toEqual([`[${label}] alpha: removed`])
    await expect(lstat(path.join(copies, 'alpha'))).rejects.toMatchObject({code: 'ENOENT'})
    await expect(lstat(manifest)).rejects.toMatchObject({code: 'ENOENT'})
  })

  it('refuses to remove symlinks, files, non-skill directories, or entries under symlinked parents', async () => {
    await mkdir(path.join(copies, 'beta'), {recursive: true})
    await writeFile(path.join(copies, 'solo'), 'user file')
    await symlink(path.join(store, 'alpha'), path.join(copies, 'alpha'), 'dir')

    await expect(adapter.apply('project', 'remove', ['solo', 'alpha', 'beta'], [label])).resolves.toEqual([
      `[${label}] solo: not found or not an Antigravity skill copy`,
      `[${label}] alpha: not found or not an Antigravity skill copy`,
      `[${label}] beta: not found or not an Antigravity skill copy`
    ])
    expect(await readFile(path.join(copies, 'solo'), 'utf8')).toBe('user file')
    expect((await lstat(path.join(copies, 'alpha'))).isSymbolicLink()).toBe(true)
    expect((await lstat(path.join(copies, 'beta'))).isDirectory()).toBe(true)

    await rm(path.dirname(copies), {recursive: true})
    await symlink(store, path.dirname(copies), 'dir')
    const symlinkParentResult = await adapter.apply('project', 'remove', ['solo'], [label])
    expect(symlinkParentResult[0]).toContain('Expected a real directory')
    expect((await lstat(path.join(store, 'solo'))).isDirectory()).toBe(true)
  })
})
