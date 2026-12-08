import {mkdtemp, mkdir, readFile, readdir, rename, rm, symlink, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {afterEach, describe, expect, it} from 'vitest'

const tempRoots: string[] = []

afterEach(async () => {
  await Promise.all(tempRoots.map(root => rm(root, {recursive: true, force: true})))
  tempRoots.length = 0
})

async function createSkill(root: string, relativeDir: string, frontmatterName: string) {
  const skillDir = join(root, relativeDir)
  await mkdir(skillDir, {recursive: true})
  await writeFile(join(skillDir, 'SKILL.md'), `---\nname: ${frontmatterName}\n---\n`)
}

describe('centralize engine', () => {
  it('publishes canonical Skill identities from SKILL frontmatter instead of generic directory basenames', async () => {
    const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-canonical-publish-'))
    tempRoots.push(root)
    const sourceRepo = join(root, 'repo')
    const centralRoot = join(root, 'central')

    await createSkill(sourceRepo, 'skill', 'impeccable')
    await mkdir(centralRoot, {recursive: true})

    const {publishSkills} = await import('../src/lib/centralize/engine.js')
    const preview = await publishSkills(sourceRepo, undefined, 'i', false, {centralRoot})

    expect(preview.mode).toBe('single-skill-direct-install')
    expect(preview.discoveredSkills).toEqual(['impeccable'])
    expect(preview.installedSkills).toEqual(['i-impeccable'])

    const config = JSON.parse(await readFile(join(centralRoot, 'i-impeccable', '.centralize-config.json'), 'utf8'))
    expect(config.discoveredSkills).toEqual(['impeccable'])
    expect(config.installedSkills).toEqual(['i-impeccable'])
  })

  it('previews, refreshes and verifies only the registered standalone Skill as its repo grows', async () => {
    const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-standalone-refresh-'))
    tempRoots.push(root)
    const sourceRepo = join(root, 'repo')
    const centralRoot = join(root, 'central')
    const {publishSkills, refreshSkills} = await import('../src/lib/centralize/engine.js')
    const {verifyInstallContentMatchesSource} = await import('../src/lib/centralize/verify.js')

    await createSkill(sourceRepo, 'primary', 'archify')
    const {publishedTo: installRoot} = await publishSkills(sourceRepo, undefined, 'tool', false, {centralRoot})
    expect(installRoot).toBe(join(centralRoot, 'tool-archify'))
    const configPath = join(installRoot, '.centralize-config.json')
    const initialConfig = await readFile(configPath, 'utf8')
    await writeFile(join(sourceRepo, 'primary', 'notes.md'), 'updated locally')
    await createSkill(sourceRepo, 'examples/extra', 'extra')
    await expect(publishSkills(sourceRepo, undefined, undefined, true, {centralRoot})).rejects.toThrow('ambiguous discovery')

    const expectedPreview = {
      mode: 'single-skill-direct-install',
      prefix: 'tool-',
      discoveredSkills: ['archify'],
      installedSkills: ['tool-archify'],
      contentChangedSkills: ['tool-archify'],
      publishedTo: installRoot
    }
    await expect(refreshSkills(installRoot, true, {centralRoot})).resolves.toMatchObject(expectedPreview)
    await expect(readFile(join(installRoot, 'notes.md'), 'utf8')).rejects.toMatchObject({code: 'ENOENT'})
    expect(await readFile(configPath, 'utf8')).toBe(initialConfig)

    await expect(refreshSkills(installRoot, false, {centralRoot})).resolves.toMatchObject(expectedPreview)
    expect(await readFile(join(installRoot, 'notes.md'), 'utf8')).toBe('updated locally')
    expect(await readFile(join(installRoot, 'SKILL.md'), 'utf8')).toContain('name: tool-archify')
    expect(await readdir(centralRoot)).toEqual(['tool-archify'])
    expect(JSON.parse(await readFile(configPath, 'utf8'))).toMatchObject({
      sourceRepo,
      prefix: 'tool-',
      discoveredSkills: ['archify'],
      installedSkills: ['tool-archify']
    })
    await expect(verifyInstallContentMatchesSource(installRoot)).resolves.toEqual({
      ok: true, checkedPaths: [installRoot], failures: []
    })

    await rename(join(sourceRepo, 'examples', 'extra'), join(sourceRepo, 'extra'))
    await expect(refreshSkills(installRoot, true, {centralRoot})).resolves.toMatchObject({
      ...expectedPreview, contentChangedSkills: []
    })
  })

  it.each([
    {primaryName: 'replacement', extraName: 'extra', error: 'registered source skill not found: archify'},
    {primaryName: 'archify', extraName: 'archify', error: 'multiple source skills match registered name: archify'}
  ])('leaves the standalone install untouched on $error', async ({primaryName, extraName, error}) => {
    const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-standalone-refusal-'))
    tempRoots.push(root)
    const sourceRepo = join(root, 'repo')
    const centralRoot = join(root, 'central')
    const {publishSkills, refreshSkills} = await import('../src/lib/centralize/engine.js')
    const {verifyInstallContentMatchesSource} = await import('../src/lib/centralize/verify.js')

    await createSkill(sourceRepo, 'primary', 'archify')
    const {publishedTo: installRoot} = await publishSkills(sourceRepo, undefined, '', false, {centralRoot})
    const configPath = join(installRoot, '.centralize-config.json')
    const skillPath = join(installRoot, 'SKILL.md')
    const config = await readFile(configPath, 'utf8')
    const skill = await readFile(skillPath, 'utf8')

    await createSkill(sourceRepo, 'primary', primaryName)
    // General discovery prefers skills/, but name matching must not hide a duplicate outside it.
    await createSkill(sourceRepo, 'skills/extra', extraName)
    await writeFile(join(sourceRepo, 'primary', 'notes.md'), 'should not be copied')

    await expect(refreshSkills(installRoot, true, {centralRoot})).rejects.toThrow(error)
    await expect(refreshSkills(installRoot, false, {centralRoot})).rejects.toThrow(error)
    await expect(verifyInstallContentMatchesSource(installRoot)).rejects.toThrow(error)
    expect(await readFile(configPath, 'utf8')).toBe(config)
    expect(await readFile(skillPath, 'utf8')).toBe(skill)
    expect(await readdir(centralRoot)).toEqual(['archify'])
    await expect(readFile(join(installRoot, 'notes.md'), 'utf8')).rejects.toMatchObject({code: 'ENOENT'})
  })

  it('only records an explicit standalone source on apply and never falls back to a duplicate', async () => {
    const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-source-choice-'))
    tempRoots.push(root)
    const sourceRepo = join(root, 'repo')
    const centralRoot = join(root, 'central')
    const relativePath = 'skills/ego-browser'
    const pluginPath = 'plugins/ego/skills/ego-browser'
    const {publishSkills, refreshSkills} = await import('../src/lib/centralize/engine.js')
    const {verifyInstallContentMatchesSource} = await import('../src/lib/centralize/verify.js')
    await createSkill(sourceRepo, relativePath, 'ego-browser')
    const {publishedTo: installRoot} = await publishSkills(sourceRepo, undefined, '', false, {centralRoot})
    const configPath = join(installRoot, '.centralize-config.json')
    const initialConfig = await readFile(configPath, 'utf8')
    await createSkill(sourceRepo, pluginPath, 'ego-browser')
    await writeFile(join(sourceRepo, pluginPath, 'plugin-only.md'), 'not the standalone skill')
    const options = {centralRoot, standaloneSource: {sourceRepo, relativePath}}

    await expect(refreshSkills(installRoot, true, {centralRoot})).rejects.toMatchObject({
      message: 'multiple source skills match registered name: ego-browser',
      relativePaths: [pluginPath, relativePath]
    })
    await expect(refreshSkills(installRoot, true, {
      centralRoot, standaloneSource: {sourceRepo: centralRoot, relativePath}
    })).rejects.toThrow('source selection no longer matches')
    await expect(refreshSkills(installRoot, true, options)).resolves.toMatchObject({contentChangedSkills: []})
    expect(await readFile(configPath, 'utf8')).toBe(initialConfig)
    await expect(refreshSkills(installRoot, false, options)).resolves.toMatchObject({contentChangedSkills: []})
    expect(JSON.parse(await readFile(configPath, 'utf8'))).toMatchObject({sourceRepo, sourceSkillPath: relativePath})
    await expect(verifyInstallContentMatchesSource(installRoot)).resolves.toMatchObject({ok: true})

    await writeFile(join(sourceRepo, relativePath, 'entry-only.md'), 'canonical skill update')
    await expect(refreshSkills(installRoot, false, {centralRoot})).resolves.toMatchObject({contentChangedSkills: ['ego-browser']})
    expect(await readFile(join(installRoot, 'entry-only.md'), 'utf8')).toBe('canonical skill update')
    await expect(readFile(join(installRoot, 'plugin-only.md'), 'utf8')).rejects.toMatchObject({code: 'ENOENT'})
    const savedConfig = await readFile(configPath, 'utf8')
    await createSkill(sourceRepo, relativePath, 'renamed-skill')
    await expect(refreshSkills(installRoot, false, {centralRoot})).rejects.toThrow('skills/ego-browser')
    await expect(verifyInstallContentMatchesSource(installRoot)).rejects.toThrow('skills/ego-browser')
    await rename(join(sourceRepo, relativePath), join(sourceRepo, 'old-entry'))
    await expect(refreshSkills(installRoot, false, {centralRoot})).rejects.toThrow('skills/ego-browser')
    expect(await readFile(configPath, 'utf8')).toBe(savedConfig)
  })

  it('publishes bundle installs and lists them without shell scripts', async () => {
    const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-engine-'))
    tempRoots.push(root)
    const sourceRepo = join(root, 'repo')
    const centralRoot = join(root, 'central')

    await createSkill(sourceRepo, 'skills/alpha', 'alpha')
    await createSkill(sourceRepo, 'skills/beta', 'beta')
    await mkdir(centralRoot, {recursive: true})

    const {listCentralizedInstalls, publishSkills} = await import('../src/lib/centralize/engine.js')
    const preview = await publishSkills(sourceRepo, 'bundle-pack', 'pref', false, {centralRoot})
    const installs = await listCentralizedInstalls({centralRoot})

    expect(preview.mode).toBe('multi-skill-bundle-with-symlinks')
    expect(preview.installedSkills).toEqual(['pref-alpha', 'pref-beta'])
    expect(installs).toEqual([
      expect.objectContaining({
        kind: 'bundle',
        name: 'bundle-pack',
        sourceRepo
      })
    ])

    const config = JSON.parse(await readFile(join(centralRoot, 'bundle-pack', '.centralize-config.json'), 'utf8'))
    expect(config.installedSkills).toEqual(['pref-alpha', 'pref-beta'])
  })

  it('refreshes bundles by pruning removed members owned by the install only', async () => {
    const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-prune-'))
    tempRoots.push(root)
    const sourceRepo = join(root, 'repo')
    const centralRoot = join(root, 'central')

    await createSkill(sourceRepo, 'skills/alpha', 'alpha')
    await createSkill(sourceRepo, 'skills/beta', 'beta')
    await mkdir(centralRoot, {recursive: true})

    const {publishSkills, refreshSkills} = await import('../src/lib/centralize/engine.js')
    await publishSkills(sourceRepo, 'bundle-pack', 'pref', false, {centralRoot})

    await rm(join(sourceRepo, 'skills', 'beta'), {recursive: true, force: true})
    await mkdir(join(centralRoot, 'unrelated'), {recursive: true})
    await createSkill(centralRoot, 'unrelated/pref-beta', 'pref-beta')
    await symlink('unrelated/pref-beta', join(centralRoot, 'pref-beta-unrelated'))

    const preview = await refreshSkills(join(centralRoot, 'bundle-pack'), false, {centralRoot})
    const bundleEntries = await readdir(join(centralRoot, 'bundle-pack'))
    const topLevelEntries = await readdir(centralRoot)

expect(preview.installedSkills).toEqual(['pref-alpha'])
    expect(bundleEntries).toContain('pref-alpha')
    expect(bundleEntries).not.toContain('pref-beta')
    expect(topLevelEntries).not.toContain('pref-beta')
    expect(topLevelEntries).toContain('pref-beta-unrelated')
  })

  it('rebuilds bundle installs fresh so stale files are removed on refresh', async () => {
    const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-rebuild-'))
    tempRoots.push(root)
    const sourceRepo = join(root, 'repo')
    const centralRoot = join(root, 'central')

    await createSkill(sourceRepo, 'skills/alpha', 'alpha')
    await createSkill(sourceRepo, 'skills/beta', 'beta')
    await mkdir(centralRoot, {recursive: true})

    const {publishSkills, refreshSkills} = await import('../src/lib/centralize/engine.js')
    await publishSkills(sourceRepo, 'bundle-pack', 'pref', false, {centralRoot})

    await writeFile(join(centralRoot, 'bundle-pack', 'pref-alpha', 'stale.txt'), 'remove me')
    await refreshSkills(join(centralRoot, 'bundle-pack'), false, {centralRoot})

    await expect(readFile(join(centralRoot, 'bundle-pack', 'pref-alpha', 'stale.txt'), 'utf8')).rejects.toThrow()
  })

  it('refreshes successfully when stored sourceRepo points to a removed nested path', async () => {
    const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-stale-source-'))
    tempRoots.push(root)
    const sourceRepo = join(root, 'repo')
    const centralRoot = join(root, 'central')

    await createSkill(sourceRepo, 'skills/alpha', 'alpha')
    await createSkill(sourceRepo, 'skills/beta', 'beta')
    await mkdir(centralRoot, {recursive: true})

    const {publishSkills, refreshSkills} = await import('../src/lib/centralize/engine.js')
    await publishSkills(sourceRepo, 'bundle-pack', 'pref', false, {centralRoot})

    const configPath = join(centralRoot, 'bundle-pack', '.centralize-config.json')
    const config = JSON.parse(await readFile(configPath, 'utf8'))
    config.sourceRepo = join(sourceRepo, 'source')
    await writeFile(configPath, JSON.stringify(config, null, 2))

    const preview = await refreshSkills(join(centralRoot, 'bundle-pack'), false, {centralRoot})
    const refreshedConfig = JSON.parse(await readFile(configPath, 'utf8'))

    expect(preview.publishedTo).toBe(join(centralRoot, 'bundle-pack'))
    expect(refreshedConfig.sourceRepo).toBe(sourceRepo)
    expect(refreshedConfig.installedSkills).toEqual(['pref-alpha', 'pref-beta'])
  })

  it('rejects stale source healing that would overshoot to a broad ancestor with unrelated Skills', async () => {
    const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-stale-overshoot-'))
    tempRoots.push(root)
    const sourceRepo = join(root, 'repo')
    const centralRoot = join(root, 'central')

    await createSkill(sourceRepo, 'skills/alpha', 'alpha')
    await createSkill(sourceRepo, 'skills/beta', 'beta')
    await mkdir(centralRoot, {recursive: true})
    await createSkill(root, 'skills/alpha', 'alpha')
    await createSkill(root, 'skills/beta', 'beta')
    await createSkill(root, 'skills/unrelated', 'unrelated')

    const {publishSkills, refreshSkills} = await import('../src/lib/centralize/engine.js')
    await publishSkills(sourceRepo, 'bundle-pack', 'pref', false, {centralRoot})

    const configPath = join(centralRoot, 'bundle-pack', '.centralize-config.json')
    const config = JSON.parse(await readFile(configPath, 'utf8'))
    config.sourceRepo = join(sourceRepo, 'source')
    await writeFile(configPath, JSON.stringify(config, null, 2))
    await rm(sourceRepo, {recursive: true, force: true})

    await expect(refreshSkills(join(centralRoot, 'bundle-pack'), false, {centralRoot})).rejects.toThrow(
      'could not resolve centralized source repo from stored install identity'
    )
  })

  it('refreshes successfully when stale sourceRepo heals to a nested canonical Skill dir in a mixed repo', async () => {
    const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-stale-nested-heal-'))
    tempRoots.push(root)
    const sourceRepo = join(root, 'repo')
    const centralRoot = join(root, 'central')
    const installRoot = join(centralRoot, 'impeccable')

    await createSkill(sourceRepo, 'skill', 'impeccable')
    await createSkill(sourceRepo, '.claude/skills/impeccable', 'impeccable')
    await mkdir(installRoot, {recursive: true})
    await writeFile(
      join(installRoot, '.centralize-config.json'),
      JSON.stringify({
        version: 1,
        mode: 'multi-skill-bundle-with-symlinks',
        sourceRepo: join(sourceRepo, 'source'),
        bundleName: 'impeccable',
        prefix: 'i-',
        discoveredSkills: ['impeccable'],
        installedSkills: ['i-impeccable']
      }, null, 2)
    )

    const {refreshSkills} = await import('../src/lib/centralize/engine.js')
    const preview = await refreshSkills(installRoot, false, {centralRoot})
    const refreshedConfig = JSON.parse(await readFile(join(installRoot, '.centralize-config.json'), 'utf8'))

    expect(preview.publishedTo).toBe(installRoot)
    expect(preview.discoveredSkills).toEqual(['impeccable'])
    expect(refreshedConfig.sourceRepo).toBe(join(sourceRepo, 'skill'))
    expect(refreshedConfig.installedSkills).toEqual(['i-impeccable'])
  })

  it('continues past mirrored repo-root discovery mismatches and heals to a matching nested skill dir', async () => {
    const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-stale-mirrored-heal-'))
    tempRoots.push(root)
    const sourceRepo = join(root, 'repo')
    const centralRoot = join(root, 'central')
    const installRoot = join(centralRoot, 'impeccable')

    await createSkill(sourceRepo, '.agents/skills/impeccable', 'impeccable')
    await createSkill(sourceRepo, '.claude/skills/impeccable', 'impeccable')
    await createSkill(sourceRepo, 'plugin/skills/impeccable', 'impeccable')
    await mkdir(installRoot, {recursive: true})
    await writeFile(
      join(installRoot, '.centralize-config.json'),
      JSON.stringify({
        version: 1,
        mode: 'multi-skill-bundle-with-symlinks',
        sourceRepo: join(sourceRepo, 'source'),
        bundleName: 'impeccable',
        prefix: 'i-',
        discoveredSkills: ['impeccable'],
        installedSkills: ['i-impeccable']
      }, null, 2)
    )

    const {refreshSkills} = await import('../src/lib/centralize/engine.js')
    const preview = await refreshSkills(installRoot, false, {centralRoot})
    const refreshedConfig = JSON.parse(await readFile(join(installRoot, '.centralize-config.json'), 'utf8'))

    expect(preview.publishedTo).toBe(installRoot)
    expect(preview.discoveredSkills).toEqual(['impeccable'])
    expect(refreshedConfig.sourceRepo).toBe(join(sourceRepo, '.agents/skills/impeccable'))
    expect(refreshedConfig.installedSkills).toEqual(['i-impeccable'])
  })
})
