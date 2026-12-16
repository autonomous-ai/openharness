/**
 * Claude Code's marketplace as the CLI builds carry it inside cli.js (scripts/lib/claudePluginBundle.mjs): the
 * repository's marketplace and the files Claude Code installs of its two plugins, each `plugin.json` at 0.0.0 and the
 * hash of its plugin's files but the README and, in the device plugin, the Codex-only files Claude Code never loads.
 * The repository's own `plugin.json` carries the same version, as a GitHub marketplace installs it as it is (#5562).
 */
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { ensurePluginFolder } from './pluginFolder.js'

// @ts-expect-error — plain ESM with no declaration file
const { readClaudePluginBundle, pluginVersions, writePluginVersions } = await import('../../scripts/lib/claudePluginBundle.mjs') as {
  readClaudePluginBundle: (root?: string) => string
  pluginVersions: (root?: string) => Record<string, string>
  writePluginVersions: (root?: string) => Record<string, string>
}

const REPO = fileURLToPath(new URL('../../../', import.meta.url))
const PLUGINS = ['plugins/harness-device', 'plugins/harness']
const MANIFESTS = PLUGINS.map((plugin) => `${plugin}/.claude-plugin/plugin.json`)

type Bundle = { files: Record<string, string>, executable: string[] }
const bundle = (root?: string): Bundle => JSON.parse(readClaudePluginBundle(root)) as Bundle
const manifest = (files: Record<string, string>, key: string): Record<string, unknown> =>
  JSON.parse(files[key]!) as Record<string, unknown>

/** Every file under [folder] of the repository [root], by its posix path from the root. */
const listing = (root: string, folder: string): string[] =>
  readdirSync(join(root, folder), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))

const temps: string[] = []
afterEach(() => {
  for (const temp of temps.splice(0)) rmSync(temp, { recursive: true, force: true })
})
const aTemp = (): string => {
  const temp = mkdtempSync(join(tmpdir(), 'claude-plugin-bundle-'))
  temps.push(temp)
  return temp
}

/** A repository root of its own: copies of the marketplace and the two plugins' folders. */
function aRoot(): string {
  const root = aTemp()
  for (const path of ['.claude-plugin/marketplace.json', 'plugins/harness-device', 'plugins/harness']) {
    cpSync(join(REPO, path), join(root, path), { recursive: true })
  }
  return root
}

/** [text] written at [path] in [root], its folders made. */
function put(root: string, path: string, text: string | Buffer): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}

describe('Claude Code\'s marketplace inside cli.js', () => {
  it('carries the marketplace and each plugin\'s files, and nothing else', () => {
    const expected = [
      '.claude-plugin/marketplace.json',
      'plugins/harness-device/.claude-plugin/plugin.json',
      'plugins/harness-device/.codex-plugin/plugin.json',
      ...listing(REPO, 'plugins/harness-device/hooks'),
      'plugins/harness-device/README.md',
      'plugins/harness/.claude-plugin/plugin.json',
      'plugins/harness/.mcp.json',
      ...listing(REPO, 'plugins/harness/skills'),
      ...listing(REPO, 'plugins/harness/assets'),
      'plugins/harness/README.md',
    ].sort()
    const keys = Object.keys(bundle().files)
    expect(keys).toEqual(expected)
    for (const key of keys) {
      expect(key.startsWith('plugins/harness-device/test/')).toBe(false)
      expect(key).not.toMatch(/\/\.cursor-plugin\//)
    }
  })

  it('the marketplace is the repository\'s own', () => {
    const text = bundle().files['.claude-plugin/marketplace.json']!
    expect(text).toBe(readFileSync(join(REPO, '.claude-plugin/marketplace.json'), 'utf8'))
    const marketplace = JSON.parse(text) as { name: string, plugins: object[] }
    expect(marketplace.name).toBe('openharness')
    expect(marketplace.plugins).toContainEqual(expect.objectContaining({ name: 'harness', source: './plugins/harness' }))
    expect(marketplace.plugins).toContainEqual(expect.objectContaining({ name: 'harness-device', source: './plugins/harness-device' }))
  })

  it('each file but a plugin.json is the checkout\'s own text', () => {
    for (const [key, text] of Object.entries(bundle().files)) {
      if (!MANIFESTS.includes(key)) expect(text, key).toBe(readFileSync(join(REPO, key), 'utf8'))
    }
  })

  it('each plugin.json carries 0.0.0 and the hash of its own files, no CLI version', () => {
    const { files } = bundle()
    for (const key of MANIFESTS) {
      const own = JSON.parse(readFileSync(join(REPO, key), 'utf8')) as Record<string, unknown>
      const carried = manifest(files, key)
      expect(carried.version, key).toMatch(/^0\.0\.0\+[0-9a-f]{8}$/)
      expect(carried).toEqual({ ...own, version: carried.version })
      expect(files[key]).toBe(`${JSON.stringify(carried, null, 2)}\n`)
    }
    expect(bundle()).toEqual(bundle())

    const root = aRoot()
    const before = bundle(root).files
    const device = join(root, 'plugins/harness-device/hooks/device.js')
    writeFileSync(device, `${readFileSync(device, 'utf8')} `)
    const after = bundle(root).files
    expect(manifest(after, MANIFESTS[0]!).version).not.toBe(manifest(before, MANIFESTS[0]!).version)
    expect(manifest(after, MANIFESTS[1]!).version).toBe(manifest(before, MANIFESTS[1]!).version)
  })

  // #5562: Claude Code shows a plugin update at each new version, and a README is docs no agent loads.
  it('a README-only change keeps each plugin\'s version, and the new README is carried', () => {
    for (const [index, plugin] of ['plugins/harness-device', 'plugins/harness'].entries()) {
      const root = aRoot()
      const before = bundle(root).files
      const readme = `${plugin}/README.md`
      put(root, readme, `${readFileSync(join(root, readme), 'utf8')}\nMore words.\n`)
      const after = bundle(root).files
      expect(manifest(after, MANIFESTS[index]!).version, plugin).toBe(manifest(before, MANIFESTS[index]!).version)
      expect(after[readme], plugin).toBe(readFileSync(join(root, readme), 'utf8'))
    }
  })

  // #5562: Claude Code never loads the device plugin's Codex-only files, and Codex installs from the folder with no
  // version, so a change to one alone must show Claude Code users no update.
  it('a change to a Codex-only file keeps the device plugin\'s version, and its new text is carried', () => {
    for (const path of ['.codex-plugin/plugin.json', 'hooks/codex.json', 'hooks/codex-asked', 'hooks/codex-start', 'hooks/codex-stop']) {
      const root = aRoot()
      const before = bundle(root).files
      const key = `plugins/harness-device/${path}`
      put(root, key, `${readFileSync(join(root, key), 'utf8')}\n`)
      const after = bundle(root).files
      expect(manifest(after, MANIFESTS[0]!).version, path).toBe(manifest(before, MANIFESTS[0]!).version)
      expect(after[key], path).toBe(readFileSync(join(root, key), 'utf8'))
    }
  })

  it('a change to a file an agent loads gives its plugin a new version', () => {
    const cases: Array<[string, string]> = [
      ['plugins/harness-device/hooks/hooks.json', MANIFESTS[0]!],
      ['plugins/harness-device/hooks/device.js', MANIFESTS[0]!],
      ['plugins/harness-device/hooks/asked', MANIFESTS[0]!],
      ['plugins/harness-device/hooks/start', MANIFESTS[0]!],
      ['plugins/harness-device/hooks/stop', MANIFESTS[0]!],
      ['plugins/harness/.mcp.json', MANIFESTS[1]!],
      ['plugins/harness/skills/harness/SKILL.md', MANIFESTS[1]!],
    ]
    for (const [path, key] of cases) {
      const root = aRoot()
      const before = bundle(root).files
      put(root, path, `${readFileSync(join(root, path), 'utf8')}\n`)
      expect(manifest(bundle(root).files, key).version, path).not.toBe(manifest(before, key).version)
    }
    // The manifest by its content: a version key or a line break of its own moves nothing (see the fixed point below).
    for (const key of MANIFESTS) {
      const root = aRoot()
      const before = bundle(root).files
      const own = JSON.parse(readFileSync(join(root, key), 'utf8')) as Record<string, unknown>
      put(root, key, JSON.stringify({ ...own, description: `${String(own.description)} More.` }))
      expect(manifest(bundle(root).files, key).version, key).not.toBe(manifest(before, key).version)
    }
  })

  // #5562: a GitHub marketplace (Claude Code's known_marketplaces.json: github, autonomous-ai/openharness) installs the
  // repository's plugin.json as it is: with no version, Claude Code takes the commit's and shows an update at each
  // commit to main.
  it('the repository\'s plugin.json carries the version the build stamps, in the build\'s own text', () => {
    const versions = pluginVersions()
    const { files } = bundle()
    expect(Object.keys(versions).sort()).toEqual([...PLUGINS].sort())
    for (const [index, plugin] of PLUGINS.entries()) {
      const fix = `${plugin}: its plugin.json is not at the version of its files; run \`npm run plugin-versions\` in cli/ and commit it`
      const own = JSON.parse(readFileSync(join(REPO, MANIFESTS[index]!), 'utf8')) as Record<string, unknown>
      expect(own.version, fix).toBe(versions[plugin])
      expect(manifest(files, MANIFESTS[index]!).version, plugin).toBe(versions[plugin])
      // Parsed and written again, so a Windows checkout's CRLF reads the same.
      expect(`${JSON.stringify(own, null, 2)}\n`, fix).toBe(files[MANIFESTS[index]!])
    }
  })

  it('writing the versions is a fixed point: a second write, and the version key itself, change nothing', () => {
    const root = aRoot()
    for (const key of MANIFESTS) {
      const own = JSON.parse(readFileSync(join(root, key), 'utf8')) as Record<string, unknown>
      put(root, key, JSON.stringify({ ...own, version: '9.9.9' }))
    }
    const versions = pluginVersions(root)
    expect(writePluginVersions(root)).toEqual(versions)
    const written = MANIFESTS.map((key) => readFileSync(join(root, key), 'utf8'))
    expect(pluginVersions(root)).toEqual(versions)
    expect(writePluginVersions(root)).toEqual(versions)
    expect(MANIFESTS.map((key) => readFileSync(join(root, key), 'utf8'))).toEqual(written)
    const { files } = bundle(root)
    for (const [index, key] of MANIFESTS.entries()) {
      expect(written[index], key).toBe(files[key])
      expect(manifest(files, key).version, key).toBe(versions[PLUGINS[index]!])
    }
  })

  // #5562: a Windows checkout with core.autocrlf=true has CRLF in every file .gitattributes leaves alone, and must
  // compute the committed versions, or the check above fails there and a write there fails Linux CI.
  it('a checkout with CRLF line ends gives the same versions', () => {
    const root = aRoot()
    const versions = pluginVersions(root)
    for (const path of ['plugins/harness-device/hooks/hooks.json', 'plugins/harness/skills/harness/SKILL.md']) {
      put(root, path, readFileSync(join(root, path), 'utf8').replaceAll('\n', '\r\n'))
    }
    expect(pluginVersions(root)).toEqual(versions)
  })

  // The committed version and the bundle's stamp are one function, so a README-only or Codex-only change keeps both.
  it('a README-only or Codex-only change keeps the written version, and a hook change moves it', () => {
    const root = aRoot()
    const before = writePluginVersions(root)
    put(root, 'plugins/harness/README.md', `${readFileSync(join(root, 'plugins/harness/README.md'), 'utf8')}\nMore.\n`)
    put(root, 'plugins/harness-device/README.md', `${readFileSync(join(root, 'plugins/harness-device/README.md'), 'utf8')}\nMore.\n`)
    put(root, 'plugins/harness-device/hooks/codex.json', `${readFileSync(join(root, 'plugins/harness-device/hooks/codex.json'), 'utf8')}\n`)
    expect(writePluginVersions(root)).toEqual(before)
    put(root, 'plugins/harness-device/hooks/hooks.json', `${readFileSync(join(root, 'plugins/harness-device/hooks/hooks.json'), 'utf8')}\n`)
    const after = writePluginVersions(root)
    expect(after['plugins/harness-device']).not.toBe(before['plugins/harness-device'])
    expect(after['plugins/harness']).toBe(before['plugins/harness'])
    expect(manifest(bundle(root).files, MANIFESTS[0]!).version).toBe(after['plugins/harness-device'])
  })

  it('the harness plugin carries Claude Code\'s .mcp.json, not Cursor\'s mcp.json', () => {
    const { files } = bundle()
    expect(files['plugins/harness/.mcp.json']).toBe(readFileSync(join(REPO, 'plugins/harness/.mcp.json'), 'utf8'))
    expect(Object.keys(files)).not.toContain('plugins/harness/mcp.json')
  })

  // The device plugin's folder serves Codex too: Claude Code ignores `.codex-plugin/` and `hooks/codex.json`.
  it('the device plugin carries Codex\'s manifest unchanged', () => {
    const root = aRoot()
    const own = `${JSON.stringify({ name: 'harness-device', hooks: './hooks/codex.json', note: 'own text' }, null, 4)}\n`
    put(root, 'plugins/harness-device/.codex-plugin/plugin.json', own)
    const { files } = bundle(root)
    // Unstamped: Codex installs it as `local`.
    expect(files['plugins/harness-device/.codex-plugin/plugin.json']).toBe(own)
    expect(files['plugins/harness-device/hooks/codex.json']).toBe(readFileSync(join(root, 'plugins/harness-device/hooks/codex.json'), 'utf8'))
  })

  it("the device plugin's hook scripts alone are executable, as in the checkout", () => {
    const { files, executable } = bundle()
    expect(executable).toEqual(['plugins/harness-device/hooks/asked', 'plugins/harness-device/hooks/codex-asked', 'plugins/harness-device/hooks/start',
      'plugins/harness-device/hooks/codex-start', 'plugins/harness-device/hooks/stop', 'plugins/harness-device/hooks/codex-stop'])
    if (process.platform === 'win32') return
    for (const key of Object.keys(files).filter((key) => key !== '.claude-plugin/marketplace.json')) {
      expect((statSync(join(REPO, key)).mode & 0o100) !== 0, key).toBe(executable.includes(key))
    }
  })

  // sh runs each by its path, and a CRLF breaks its lines (`/bin/sh^M: bad interpreter`). cli.js carries their bytes from
  // the checkout it is built in, a Windows one too, where core.autocrlf (GitHub's Windows images set it) would decide.
  it("the device plugin's hook scripts are checked out with LF line ends on every platform", () => {
    const { executable } = bundle()
    const attributes = execFileSync('git', ['check-attr', 'eol', '--', ...executable], { cwd: REPO, encoding: 'utf8' })
    expect(attributes.trim().split('\n')).toEqual(executable.map((path) => `${path}: eol: lf`))
  })

  it('the folder writer takes every key the build carries', () => {
    const { files, executable } = bundle()
    expect(ensurePluginFolder(join(aTemp(), 'claude-marketplace'), files, executable)).toBe('written')
  })

  it('a name the folder would not take, or a file that is not text, fails the build', () => {
    const spaced = aRoot()
    put(spaced, 'plugins/harness-device/hooks/my hook', '#!/bin/sh\n')
    expect(() => readClaudePluginBundle(spaced)).toThrow(/takes/)
    const binary = aRoot()
    put(binary, 'plugins/harness/assets/logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff]))
    expect(() => readClaudePluginBundle(binary)).toThrow(/text/)
  })

  // Claude Code installs each plugin from where the marketplace says: one from anywhere but a folder the build carries
  // would not be in Harness's folder.
  it('a marketplace that lists a plugin the build does not carry fails the build', () => {
    for (const source of ['./plugins/other', '../plugins/harness', { source: 'github', repo: 'autonomous-ai/openharness' }]) {
      const root = aRoot()
      const path = join(root, '.claude-plugin/marketplace.json')
      const marketplace = JSON.parse(readFileSync(path, 'utf8')) as { plugins: object[] }
      marketplace.plugins.push({ name: 'other', source })
      writeFileSync(path, JSON.stringify(marketplace))
      expect(() => readClaudePluginBundle(root), JSON.stringify(source)).toThrow(/carries/)
    }
  })

  it('a build run from another folder is the same bytes', () => {
    const script = `const { readClaudePluginBundle } = await import(${JSON.stringify(new URL('../../scripts/lib/claudePluginBundle.mjs', import.meta.url).href)})
process.stdout.write(readClaudePluginBundle())`
    const elsewhere = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: tmpdir(), encoding: 'utf8' })
    expect(elsewhere).toBe(readClaudePluginBundle())
  })

  // A CLI release that changes no plugin file must change none of the plugins' bytes: Codex fingerprints the folder,
  // and a new fingerprint makes it set its hooks untrusted until a swap.
  it('two builds from the same plugin files are the same bytes, whatever the CLI\'s version', () => {
    const script = `const { readClaudePluginBundle } = await import(${JSON.stringify(new URL('../../scripts/lib/claudePluginBundle.mjs', import.meta.url).href)})
process.stdout.write(readClaudePluginBundle())`
    const built = (version: string): string => execFileSync(process.execPath, ['--input-type=module', '-e', script],
      { cwd: tmpdir(), encoding: 'utf8', env: { ...process.env, ADAPTER_VERSION: version } })
    expect(built('0.7.90')).toBe(built('0.7.91'))
  })

  it('both builds inline it', () => {
    for (const build of ['build.mjs', 'build-bundle.mjs']) {
      expect(readFileSync(new URL(`../../${build}`, import.meta.url), 'utf8'))
        .toMatch(/__CLAUDE_PLUGIN__: JSON\.stringify\(readClaudePluginBundle\(\)\)/)
    }
  })
})
