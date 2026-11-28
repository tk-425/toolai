import {describe, expect, it} from 'vitest'

describe('centralize scripts', () => {
  it('parses preview JSON when braces appear inside string literals', async () => {
    const {parsePublishPreview} = await import('../src/lib/centralize/scripts.js')
    const preview = parsePublishPreview([
      'noise before preview',
      '{"mode":"single-skill-direct-install","dryRun":true,"bundleName":"bundle","prefix":"","discoveredSkills":["alpha"],"installedSkills":["alpha"],"publishedTo":"/central/skill-{1}"}',
      'noise after preview'
    ].join('\n'))

    expect(preview).toEqual(expect.objectContaining({
      mode: 'single-skill-direct-install',
      publishedTo: '/central/skill-{1}'
    }))
  })

  it('returns native publish previews without shell wrapper output', async () => {
    const {runPublish} = await import('../src/lib/centralize/scripts.js')
    const {mkdtemp, mkdir, writeFile, rm} = await import('node:fs/promises')
    const {join} = await import('node:path')
    const {tmpdir} = await import('node:os')
    const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-native-'))

    try {
      const repo = join(root, 'repo')
      await mkdir(join(repo, 'skills', 'alpha'), {recursive: true})
      await writeFile(join(repo, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\n---\n')

      const output = await runPublish(repo, undefined, undefined, true)

      expect(output).toContain('"mode": "single-skill-direct-install"')
      expect(output).not.toContain('Running: bash')
    } finally {
      await rm(root, {recursive: true, force: true})
    }
  })

  it('completes a fast-forward whose diffstat exceeds the stdout buffer', async () => {
    const {execFileSync} = await import('node:child_process')
    const {mkdtemp, rm} = await import('node:fs/promises')
    const {join} = await import('node:path')
    const {tmpdir} = await import('node:os')
    const {pullLatest} = await import('../src/lib/centralize/scripts.js')
    const root = await mkdtemp(join(tmpdir(), 'toolai-large-pull-'))
    const upstream = join(root, 'upstream')
    const git = (args: string[], input?: string) => execFileSync('git', args, {
      input,
      stdio: 'pipe',
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
      env: {...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ALLOW_PROTOCOL: 'file'}
    })
    const identity = 'committer Toolai Test <test@example.invalid> 1700000000 +0000\n'

    try {
      git(['init', '--bare', '--initial-branch=main', '--template=', upstream])
      git(['-C', upstream, 'fast-import'], `commit refs/heads/main\n${identity}data 7\ninitial\n\ndone\n`)
      const local = join(root, 'local')
      git(['clone', '--quiet', '--template=', upstream, local])
      git(['-C', local, 'config', 'merge.stat', 'true'])
      git(['-C', local, 'config', 'pull.rebase', 'false'])

      const entries = Array.from({length: 7_500}, (_, index) => `M 100644 :1 ${'x'.repeat(170)}-${index}\n`).join('')
      git(['-C', upstream, 'fast-import'], `blob\nmark :1\ndata 1\nx\ncommit refs/heads/main\n${identity}data 4\nbulk\nfrom refs/heads/main^0\n${entries}\ndone\n`)
      const diffstat = git(['-C', upstream, 'diff', '--stat', '--summary', 'HEAD^', 'HEAD'])
      expect(Buffer.byteLength(diffstat)).toBeGreaterThan(1024 * 1024)

      await expect(pullLatest(local)).resolves.toContain('Fast-forward')
      expect(git(['-C', local, 'rev-parse', 'HEAD'])).toBe(git(['-C', upstream, 'rev-parse', 'HEAD']))
    } finally {
      await rm(root, {recursive: true, force: true})
    }
  }, 30_000)

  it('builds the dry-run refresh command', async () => {
    const {buildRefreshArgs} = await import('../src/lib/centralize/scripts.js')

    expect(buildRefreshArgs('/central/agent-skills', true)).toEqual(['--dry-run', '/central/agent-skills'])
  })

  it('parses installed items from the list script output', async () => {
    const {parseInstalledItems} = await import('../src/lib/centralize/scripts.js')
    const text = [
      'bundle\tagent-skills\tvercel\t/repo/vercel-labs/agent-skills\t/central/agent-skills\tagent-skills',
      'standalone\tbootstrap-web\t\t/repo/bootstrap-web\t/central/bootstrap-web\tbootstrap-web'
    ].join('\n')

    expect(parseInstalledItems(text)).toEqual([
      expect.objectContaining({kind: 'bundle', name: 'agent-skills'}),
      expect.objectContaining({kind: 'standalone', name: 'bootstrap-web'})
    ])
  })

  it('supports legacy unknown entries by deferring to the installed config', async () => {
    const {mkdtemp, mkdir, writeFile, rm} = await import('node:fs/promises')
    const {join} = await import('node:path')
    const {tmpdir} = await import('node:os')
    const root = await mkdtemp(join(tmpdir(), 'toolai-centralize-list-'))

    try {
      const installRoot = join(root, 'expo')
      await mkdir(installRoot, {recursive: true})
      await writeFile(
        join(installRoot, '.centralize-config.json'),
        JSON.stringify({
          sourceRepo: '/repo/expo',
          bundleName: 'expo',
          prefix: 'expo',
          installType: 'multi-skill-bundle-with-symlinks'
        })
      )

      const {readCentralizedConfig} = await import('../src/lib/centralize/inspect.js')
      const hydrated = await readCentralizedConfig(installRoot)

      expect(hydrated.kind).toBe('bundle')
      expect(hydrated.mode).toBe('multi-skill-bundle-with-symlinks')
    } finally {
      await rm(root, {recursive: true, force: true})
    }
  })
})
