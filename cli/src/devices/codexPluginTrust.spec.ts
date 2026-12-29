/**
 * The trust records that let Codex run Harness Device's plugin hooks without asking: written into a Codex home's
 * config.toml only for an installed folder whose fingerprint is the copy this CLI carries, and only the plugin's own
 * tables, in a file Codex, Harness's own hook review and the person write too. Each in a throwaway folder.
 */
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseToml } from 'smol-toml'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { hooks } from '../engines/codex/hookContract.js'
import { reviewHash } from '../engines/kit/hookReview.js'
import { filesContentHash, hooksOutsideHash, pluginContentHash, pluginTrustRecords, readConfigText, removePluginTrust, replaceConfigText, writePluginTrust } from './codexPluginTrust.js'

// A copy of the module, so a test can watch, or break, the file calls a write makes.
vi.mock('node:fs', async (original) => ({ ...await original<object>() }))

const onWindows = process.platform === 'win32'

/** A plugin tree, byte for byte: Codex's manifest, its hooks file with one hook per event, the hook and a README. */
const FIXTURE: Readonly<Record<string, string>> = {
  '.codex-plugin/plugin.json': '{"name":"harness-device","hooks":"./hooks/codex.json"}\n',
  'hooks/codex.json': '{"hooks":{"PermissionRequest":[{"matcher":"*","hooks":[{"type":"command","command":"fixture permission","onFailure":"continue","timeout":5}]}],"PreToolUse":[{"matcher":"request_user_input","hooks":[{"type":"command","command":"fixture question","onFailure":"continue","timeout":5}]}]}}\n',
  'hooks/codex-asked': '#!/bin/sh\nexit 0\n',
  'README.md': 'fixture\n',
}

// Printed by the spike's hashes.mjs (2026-11-26) for FIXTURE plus `__pycache__/x.pyc`; that script's values matched
// `codex app-server` `hooks/list` of codex-cli 0.172.0 exactly. The fingerprint hashes each entry's path with the
// platform's separator: `/` on macOS and Linux, `\` on Windows. The hooks' declaration hashes are the same everywhere.
const POSIX = 'sha256:5ed6c10e8c100df9d1eb4dbf5f45ad3ca00d51081931bb40538445ee64a32a05'
const WINDOWS = 'sha256:f79e1bc6746ed69553226de4909e79404417b3cc5f1e13edc3f394b97300ecf2'
const FINGERPRINT = process.platform === 'win32' ? WINDOWS : POSIX
const PERMISSION = 'sha256:617e7ac70aedcde8a745bdaa988454f2c32389d38f063bfa30d91619a5cdd359'
const QUESTION = 'sha256:6eb05987d4cd76c5a8db8417b05c315f7fd0e7ad5de4668803d7542134829c2d'
const PERMISSION_KEY = 'harness-device@openharness:hooks/codex.json:permission_request:0:0'
const QUESTION_KEY = 'harness-device@openharness:hooks/codex.json:pre_tool_use:0:0'
const STOP_KEY = 'harness-device@openharness:hooks/codex.json:stop:0:0'

// Names whose order tells the walk apart: a folder `a` beside `a-b` (depth first, `a/c` comes before `a-b`, though `-`
// sorts before `/`), and a full-width tilde beside an emoji (UTF-8 bytes put the tilde first, UTF-16 the emoji). The
// same script's values for this tree.
const NAMES: Readonly<Record<string, string>> = { 'a-b': '1\n', 'a/c': '2\n', 'é.md': '3\n', '😀.md': '4\n', '～.md': '5\n' }
const NAMES_POSIX = 'sha256:4e7d3f7560a4485d5f8780f08083479eba658052890c451da93361d33982eb50'
const NAMES_WINDOWS = 'sha256:d52212edd7f47d45f1eade6f6ca9e7367b823ebea9182ab50615b7a4894c2505'

const roots: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})
const temp = (): string => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'codex-plugin-trust-')))
  roots.push(root)
  return root
}
const write = (root: string, files: Readonly<Record<string, string>>): string => {
  mkdirSync(root, { recursive: true })
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return root
}
/** The fixture plugin as Codex installs it, with the bytecode the spike's tree held. */
const tree = (extra: Readonly<Record<string, string>> = {}): string => write(join(temp(), 'local'), { ...FIXTURE, '__pycache__/x.pyc': 'skipped\n', ...extra })
/** The fixture plugin with its hooks file replaced by [hooksFile], or removed (null). */
const handEdited = (hooksFile: string | null): string => {
  const folder = tree()
  if (hooksFile === null) rmSync(join(folder, 'hooks', 'codex.json'))
  else writeFileSync(join(folder, 'hooks', 'codex.json'), hooksFile)
  return folder
}
const codexHome = (config?: string | Buffer): string => {
  const home = temp()
  if (config !== undefined) writeFileSync(join(home, 'config.toml'), config)
  return home
}
const configOf = (home: string): string => readFileSync(join(home, 'config.toml'), 'utf8')
const header = (key: string): string => `[hooks.state.${JSON.stringify(key)}]`
const OURS = {
  [PERMISSION_KEY]: { trusted_hash: PERMISSION, trusted_content_hash: FINGERPRINT },
  [QUESTION_KEY]: { trusted_hash: QUESTION, trusted_content_hash: FINGERPRINT },
}

describe("the plugin's bundle fingerprint", () => {
  it("is Codex's", () => {
    expect(pluginContentHash(tree())).toBe(FINGERPRINT)
  })

  it("of the files in memory is the folder's, for each platform on any host", () => {
    expect(filesContentHash(FIXTURE, 'darwin')).toBe(POSIX)
    expect(filesContentHash(FIXTURE, 'linux')).toBe(POSIX)
    expect(filesContentHash(FIXTURE, 'win32')).toBe(WINDOWS)
  })

  it("walks depth first, each folder's names in UTF-8 byte order, on disk as in memory", () => {
    expect(pluginContentHash(write(temp(), NAMES))).toBe(process.platform === 'win32' ? NAMES_WINDOWS : NAMES_POSIX)
    expect(filesContentHash(NAMES, 'linux')).toBe(NAMES_POSIX)
    expect(filesContentHash(NAMES, 'win32')).toBe(NAMES_WINDOWS)
  })

  it('skips __pycache__, .venv, *.pyc and *.egg-info, and changes with any other byte', () => {
    const skipped = { '__pycache__/y.pyc': 'y\n', '.venv/z': 'z\n', 'hooks/stale.pyc': 's\n', 'harness_device.egg-info/PKG-INFO': 'p\n' }
    expect(pluginContentHash(tree(skipped))).toBe(FINGERPRINT)
    expect(filesContentHash({ ...FIXTURE, ...skipped }, 'linux')).toBe(POSIX)
    expect(pluginContentHash(tree({ 'README.md': 'fixturE\n' }))).not.toBe(FINGERPRINT)
    expect(filesContentHash({ ...FIXTURE, 'README.md': 'fixturE\n' }, 'linux')).not.toBe(POSIX)
  })

  it.skipIf(onWindows)('refuses a link or a FIFO in the tree, and a root that is a link', () => {
    const linked = tree()
    symlinkSync(join(linked, 'README.md'), join(linked, 'hooks', 'link'))
    expect(() => pluginContentHash(linked)).toThrow()
    const fifo = tree()
    execFileSync('mkfifo', [join(fifo, 'hooks', 'pipe')])
    expect(() => pluginContentHash(fifo)).toThrow()
    const root = join(temp(), 'root')
    symlinkSync(tree(), root)
    expect(() => pluginContentHash(root)).toThrow()
  })

  it('refuses a tree past 1,000 entries, the root among them, or past 8 MiB of files', () => {
    const many = write(temp(), Object.fromEntries(Array.from({ length: 999 }, (_, i) => [`f${i}`, ''])))
    expect(pluginContentHash(many)).toMatch(/^sha256:[0-9a-f]{64}$/)
    writeFileSync(join(many, 'f999'), '')
    expect(() => pluginContentHash(many)).toThrow()
    const big = write(temp(), { large: 'x'.repeat(8 * 1024 * 1024) })
    expect(pluginContentHash(big)).toMatch(/^sha256:[0-9a-f]{64}$/)
    writeFileSync(join(big, 'more'), 'x')
    expect(() => pluginContentHash(big)).toThrow()
  })
})

describe("the plugin's trust records", () => {
  it("are Codex's, read from the tree's own hooks file", () => {
    expect(pluginTrustRecords(tree())).toStrictEqual([
      { key: PERMISSION_KEY, trustedHash: PERMISSION, contentHash: FINGERPRINT },
      { key: QUESTION_KEY, trustedHash: QUESTION, contentHash: FINGERPRINT },
    ])
  })

  it("hash a matcher where Codex does: SessionStart and PostToolUse too, as PermissionRequest and PreToolUse, never Stop's", () => {
    const hooksFile = JSON.stringify({ hooks: {
      SessionStart: [{ matcher: 'startup|resume', hooks: [{ type: 'command', command: 'fixture start', timeout: 5 }] }],
      PostToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'fixture after', timeout: 5 }] }],
      Stop: [{ matcher: 'ignored', hooks: [{ type: 'command', command: 'fixture stop', timeout: 5 }] }],
    } })
    const folder = handEdited(hooksFile)
    // Codex's identity of each hook hashed by Python (sorted keys, compact JSON, sha256), with the matcher only for the
    // events codex-rs `matcher_pattern_for_event` keeps one for (hooks/src/events/common.rs, 0.172.0).
    expect(pluginTrustRecords(folder).map(({ key, trustedHash }) => [key.split(':').slice(2).join(':'), trustedHash])).toStrictEqual([
      ['session_start:0:0', 'sha256:018d7918a1b18b5396763220c034f5a18bb6f43a2af8c44c791108d4b477c2a8'],
      ['stop:0:0', 'sha256:f0a5037f5c103124b923a3908564612f2f006fb26f54e3102e304fbe57d3d4d1'],
      ['post_tool_use:0:0', 'sha256:b938a9471c973339ca748a29f112df3a8fa6ccc1c7d2155b6823164c52c46bdd'],
    ])
  })

  // Codex runs the SessionStart hook unasked only with a record whose hash holds its matcher (the spike of 2026-11-27).
  it("the repository's plugin gets a record for each of its hooks, session_start first, its matcher hashed, the queued question's PostToolUse last", () => {
    const root = fileURLToPath(new URL('../../../plugins/harness-device', import.meta.url))
    const records = pluginTrustRecords(root)
    expect(records.map((record) => record.key)).toEqual([
      'harness-device@openharness:hooks/codex.json:session_start:0:0',
      STOP_KEY,
      PERMISSION_KEY,
      QUESTION_KEY,
      'harness-device@openharness:hooks/codex.json:post_tool_use:0:0',
    ])
    expect(new Set(records.map((record) => record.contentHash)).size).toBe(1)
    const command = (JSON.parse(readFileSync(join(root, 'hooks', 'codex.json'), 'utf8')) as {
      hooks: { SessionStart: Array<{ hooks: Array<{ command: string }> }> }
    }).hooks.SessionStart[0].hooks[0].command
    const reviewed = { ...hooks.settings.reviewed!, matcherEvents: ['PreToolUse', 'PermissionRequest', 'PostToolUse', 'SessionStart'] }
    const withMatcher = reviewHash(reviewed, 'SessionStart', 'startup|resume|clear|compact', { command, timeout: 5 })
    expect(records[0].trustedHash).toBe(withMatcher)
    expect(reviewHash(reviewed, 'SessionStart', undefined, { command, timeout: 5 })).not.toBe(withMatcher)
  })

  // F7 (the spike of 2026-11-27): `hooks/list` showed this key `trusted`, its hash the same with or without a matcher.
  it("the repository's plugin gets a stop record, its matcher not hashed", () => {
    const root = fileURLToPath(new URL('../../../plugins/harness-device', import.meta.url))
    const records = pluginTrustRecords(root)
    const stop = records.find((record) => record.key === STOP_KEY)
    const command = (JSON.parse(readFileSync(join(root, 'hooks', 'codex.json'), 'utf8')) as {
      hooks: { Stop: Array<{ hooks: Array<{ command: string }> }> }
    }).hooks.Stop[0].hooks[0].command
    const reviewed = { ...hooks.settings.reviewed!, matcherEvents: ['PreToolUse', 'PermissionRequest', 'PostToolUse', 'SessionStart'] }
    expect(stop?.trustedHash).toBe(reviewHash(reviewed, 'Stop', undefined, { command, timeout: 5 }))
    expect(reviewHash(reviewed, 'Stop', '*', { command, timeout: 5 })).toBe(stop?.trustedHash)
    expect(new Set(records.map((record) => record.contentHash)).size).toBe(1)
  })
})

describe('hooksOutsideHash', () => {
  const healthy = '{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"fixture stop","timeout":5}]}]}}\n'

  it('is true for a hook with a field reviewHash leaves out, and false for one without, a file that does not parse, an empty one, one with no hooks and none', () => {
    expect(hooksOutsideHash(tree())).toBe(true)
    expect(hooksOutsideHash(handEdited(healthy))).toBe(false)
    expect(hooksOutsideHash(handEdited(FIXTURE['hooks/codex.json'].slice(0, -3)))).toBe(false)
    expect(hooksOutsideHash(handEdited(''))).toBe(false)
    expect(hooksOutsideHash(handEdited('{}\n'))).toBe(false)
    expect(hooksOutsideHash(handEdited(null))).toBe(false)
  })

  // What another folder holds says nothing of this copy, and is not read.
  it.skipIf(onWindows)('reads no hooks file through a link: the file, its folder or the root', () => {
    const outside = write(temp(), { 'codex.json': FIXTURE['hooks/codex.json'] })
    const file = handEdited(null)
    symlinkSync(join(outside, 'codex.json'), join(file, 'hooks', 'codex.json'))
    expect(hooksOutsideHash(file)).toBe(false)
    const folder = tree()
    rmSync(join(folder, 'hooks'), { recursive: true })
    symlinkSync(outside, join(folder, 'hooks'))
    expect(hooksOutsideHash(folder)).toBe(false)
    const root = join(temp(), 'root')
    symlinkSync(tree(), root)
    expect(hooksOutsideHash(root)).toBe(false)
  })
})

describe('readConfigText', () => {
  it('reads the text through a link and without a BOM, and gives null when there is no file', () => {
    const home = codexHome(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('model = "gpt-5"\n')]))
    expect(readConfigText(join(home, 'config.toml'))).toBe('model = "gpt-5"\n')
    expect(readConfigText(join(home, 'none.toml'))).toBeNull()
    const exact = codexHome('#'.repeat(1024 * 1024))
    expect(readConfigText(join(exact, 'config.toml'))).toHaveLength(1024 * 1024)
    if (onWindows) return
    const linked = codexHome()
    symlinkSync(join(home, 'config.toml'), join(linked, 'config.toml'))
    expect(readConfigText(join(linked, 'config.toml'))).toBe('model = "gpt-5"\n')
  })

  it('throws for a folder, a file past 1 MiB, bytes that are not UTF-8, and at once for a FIFO', () => {
    const home = codexHome()
    mkdirSync(join(home, 'folder.toml'))
    expect(() => readConfigText(join(home, 'folder.toml'))).toThrow()
    writeFileSync(join(home, 'big.toml'), '#'.repeat(1024 * 1024 + 1))
    expect(() => readConfigText(join(home, 'big.toml'))).toThrow()
    writeFileSync(join(home, 'latin1.toml'), Buffer.from([0x23, 0xe9, 0x0a]))
    expect(() => readConfigText(join(home, 'latin1.toml'))).toThrow()
    if (onWindows) return
    execFileSync('mkfifo', [join(home, 'fifo.toml')])
    expect(() => readConfigText(join(home, 'fifo.toml'))).toThrow()
  })
})

describe('writePluginTrust', () => {
  it('writes both records into a home whose folder is the expected one', () => {
    const home = codexHome('model = "gpt-5"\n')
    expect(writePluginTrust(home, tree(), FINGERPRINT)).toStrictEqual({ ok: true, changed: true })
    expect(parseToml(configOf(home))).toEqual({ model: 'gpt-5', hooks: { state: OURS } })
  })

  it('never trusts a folder that differs from the expected fingerprint, and leaves trust already written as it was', () => {
    const home = codexHome('model = "gpt-5"\n')
    const installed = tree()
    expect(writePluginTrust(home, installed, FINGERPRINT)).toStrictEqual({ ok: true, changed: true })
    const before = configOf(home)
    // One byte changed by hand after trust was written; a GitHub `main`, which holds its tests; a hooks file emptied,
    // removed or broken by hand, which declares nothing to trust and must not read as trusted, nor as a broken plugin.
    writeFileSync(join(installed, 'README.md'), 'fixturE\n')
    for (const folder of [installed, tree({ 'test/plugin.spec.mjs': 'test\n' }), handEdited('{"hooks":{}}\n'), handEdited(null), handEdited('{"hooks":')]) {
      const io = { read: vi.fn(readConfigText), replace: vi.fn(replaceConfigText) }
      expect(writePluginTrust(home, folder, FINGERPRINT, io)).toStrictEqual({ ok: false, kind: 'differs' })
      expect(io.read).not.toHaveBeenCalled()
      expect(io.replace).not.toHaveBeenCalled()
      expect(configOf(home)).toBe(before)
    }
  })

  it("changes only the plugin's tables", () => {
    const native = '/home/person/.codex/hooks.json:stop:0:0'
    const config = [
      '# my settings',
      'model = "gpt-5"  # the newest',
      '',
      '[projects."/home/person/repo"]',
      'trust_level = "trusted"',
      '',
      "# Harness's own hooks, reviewed",
      header(native),
      'trusted_hash = "sha256:51ccf08c5abb298e3640ad1aa2a6d97a1e4c9aa50bf54769012a5f48e9819103"',
      '',
    ].join('\n')
    const home = codexHome(config)
    expect(writePluginTrust(home, tree(), FINGERPRINT)).toStrictEqual({ ok: true, changed: true })
    const after = configOf(home)
    expect(after.startsWith(config.trimEnd())).toBe(true)
    for (const key of [PERMISSION_KEY, QUESTION_KEY]) expect(after.split(header(key))).toHaveLength(2)
    expect(parseToml(after)).toEqual({
      model: 'gpt-5',
      projects: { '/home/person/repo': { trust_level: 'trusted' } },
      hooks: { state: { [native]: { trusted_hash: 'sha256:51ccf08c5abb298e3640ad1aa2a6d97a1e4c9aa50bf54769012a5f48e9819103' }, ...OURS } },
    })
  })

  it('replaces the records in place after an update, and leaves the file untouched when they are current', () => {
    const old = [
      'model = "gpt-5"',
      '',
      header(PERMISSION_KEY),
      'trusted_hash = "sha256:old-permission"',
      'trusted_content_hash = "sha256:old-content"',
      '',
      header(QUESTION_KEY),
      'trusted_hash = "sha256:old-question"',
      'trusted_content_hash = "sha256:old-content"',
      '',
      '[projects."/home/person/repo"]',
      'trust_level = "trusted"',
      '',
    ].join('\n')
    const home = codexHome(old)
    expect(writePluginTrust(home, tree(), FINGERPRINT)).toStrictEqual({ ok: true, changed: true })
    expect(configOf(home)).toBe(old.replace('sha256:old-permission', PERMISSION).replace('sha256:old-question', QUESTION)
      .replaceAll('sha256:old-content', FINGERPRINT))
    const file = join(home, 'config.toml'), then = new Date('2026-01-01T00:00:00Z')
    utimesSync(file, then, then)
    expect(writePluginTrust(home, tree(), FINGERPRINT)).toStrictEqual({ ok: true, changed: false })
    expect(statSync(file).mtimeMs).toBe(then.getTime())
  })

  it('writes again a declaration hash another writer changed, though the fingerprint is current', () => {
    const records = (permission: string): string => [
      header(PERMISSION_KEY), `trusted_hash = ${JSON.stringify(permission)}`, `trusted_content_hash = ${JSON.stringify(FINGERPRINT)}`, '',
      header(QUESTION_KEY), `trusted_hash = ${JSON.stringify(QUESTION)}`, `trusted_content_hash = ${JSON.stringify(FINGERPRINT)}`, '',
    ].join('\n')
    const home = codexHome(records('sha256:other'))
    expect(writePluginTrust(home, tree(), FINGERPRINT)).toStrictEqual({ ok: true, changed: true })
    expect(configOf(home)).toBe(records(PERMISSION))
  })

  it("keeps the person's enabled = false in our table", () => {
    const home = codexHome(`${header(PERMISSION_KEY)}\nenabled = false\ntrusted_hash = "sha256:old"\n`)
    expect(writePluginTrust(home, tree(), FINGERPRINT)).toStrictEqual({ ok: true, changed: true })
    expect(parseToml(configOf(home))).toEqual({ hooks: { state: { ...OURS, [PERMISSION_KEY]: { enabled: false, ...OURS[PERMISSION_KEY] } } } })
  })

  it.skipIf(onWindows)('writes a linked config.toml at its target, and it stays a link', () => {
    const dotfiles = temp(), home = codexHome()
    writeFileSync(join(dotfiles, 'config.toml'), 'model = "gpt-5"\n')
    symlinkSync(join(dotfiles, 'config.toml'), join(home, 'config.toml'))
    expect(writePluginTrust(home, tree(), FINGERPRINT)).toStrictEqual({ ok: true, changed: true })
    expect(lstatSync(join(home, 'config.toml')).isSymbolicLink()).toBe(true)
    expect(parseToml(readFileSync(join(dotfiles, 'config.toml'), 'utf8'))).toEqual({ model: 'gpt-5', hooks: { state: OURS } })
  })

  it("reads a file changed mid-way again and redoes it, and the other writer's change survives", () => {
    const home = codexHome('# mine\n'), file = join(home, 'config.toml')
    let reads = 0
    // Another writer changes the file just after the first read.
    const read = (path: string): string | null => {
      const text = readConfigText(path)
      if (++reads === 1) writeFileSync(file, `model = "other"\n${text}`)
      return text
    }
    expect(writePluginTrust(home, tree(), FINGERPRINT, { read, replace: replaceConfigText })).toStrictEqual({ ok: true, changed: true })
    expect(reads).toBe(4)
    expect(configOf(home).startsWith('model = "other"\n# mine\n')).toBe(true)
    expect(parseToml(configOf(home))).toEqual({ model: 'other', hooks: { state: OURS } })
  })

  it('checks config.toml right before the rename: a change another writer makes while the new text is written survives', () => {
    const home = codexHome('# mine\n'), file = join(home, 'config.toml'), installed = tree()
    const write = fs.writeFileSync
    // Another writer changes the file while this one writes its new text beside it.
    vi.spyOn(fs, 'writeFileSync').mockImplementationOnce((...args) => {
      write(file, `model = "other"\n${readFileSync(file, 'utf8')}`)
      write(...args)
    })
    expect(writePluginTrust(home, installed, FINGERPRINT)).toStrictEqual({ ok: true, changed: true })
    expect(configOf(home).startsWith('model = "other"\n# mine\n')).toBe(true)
    expect(parseToml(configOf(home))).toEqual({ model: 'other', hooks: { state: OURS } })
    expect(readdirSync(home)).toEqual(['config.toml'])
  })

  it.each(['fsyncSync', 'renameSync'] as const)('a write stopped at its %s leaves config.toml byte for byte, and no file beside it', (call) => {
    const config = '# mine\nmodel = "gpt-5"\n'
    const home = codexHome(config)
    vi.spyOn(fs, call).mockImplementationOnce(() => {
      throw Object.assign(new Error('EIO: fixture'), { code: 'EIO' })
    })
    expect(writePluginTrust(home, tree(), FINGERPRINT)).toStrictEqual({ ok: false, kind: 'write' })
    expect(readFileSync(join(home, 'config.toml'))).toStrictEqual(Buffer.from(config))
    expect(readdirSync(home)).toEqual(['config.toml'])
  })

  it("throws the error that stopped the write, not the one of the removal of its file beside config.toml", () => {
    const home = codexHome('model = "gpt-5"\n'), file = join(home, 'config.toml')
    const denied = Object.assign(new Error('EACCES: fixture'), { code: 'EACCES' })
    // Every time: Windows tries a rename that answers EACCES again, up to its bound.
    vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw denied })
    // What Windows answers to the removal of a file another program still holds.
    const busy = () => { throw Object.assign(new Error('EBUSY: fixture'), { code: 'EBUSY' }) }
    vi.spyOn(fs, 'rmSync').mockImplementation(busy)
    vi.spyOn(fs, 'unlinkSync').mockImplementation(busy)
    expect(() => replaceConfigText(file, 'model = "other"\n', 'model = "gpt-5"\n')).toThrow(denied)
    expect(configOf(home)).toBe('model = "gpt-5"\n')
  })

  it('flushes the new text before the rename, and its folder after it where a folder can be flushed', () => {
    const home = codexHome('model = "gpt-5"\n')
    const calls: string[] = []
    const flush = fs.fsyncSync, rename = fs.renameSync
    vi.spyOn(fs, 'fsyncSync').mockImplementation((fd) => {
      calls.push('flush')
      flush(fd)
    })
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      calls.push('rename')
      rename(from, to)
    })
    expect(writePluginTrust(home, tree(), FINGERPRINT)).toStrictEqual({ ok: true, changed: true })
    // Windows cannot flush a folder; NTFS journals the rename.
    expect(calls).toEqual(onWindows ? ['flush', 'rename'] : ['flush', 'rename', 'flush'])
  })

  it.skipIf(onWindows)("keeps config.toml's own mode", () => {
    const home = codexHome('model = "gpt-5"\n')
    chmodSync(join(home, 'config.toml'), 0o640)
    expect(writePluginTrust(home, tree(), FINGERPRINT)).toStrictEqual({ ok: true, changed: true })
    expect(statSync(join(home, 'config.toml')).mode & 0o777).toBe(0o640)
  })

  it.skipIf(!onWindows)('tries a rename onto a config.toml another program holds open again', () => {
    const home = codexHome('model = "gpt-5"\n')
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
      throw Object.assign(new Error('EPERM: fixture'), { code: 'EPERM' })
    })
    expect(writePluginTrust(home, tree(), FINGERPRINT)).toStrictEqual({ ok: true, changed: true })
    expect(parseToml(configOf(home))).toEqual({ model: 'gpt-5', hooks: { state: OURS } })
    expect(readdirSync(home)).toEqual(['config.toml'])
  })

  it('gives up after 3 attempts on a file changed at every one, writing nothing', () => {
    const home = codexHome('# mine\n')
    let version = 0
    const io = { read: vi.fn(() => `# version ${++version}\n`), replace: vi.fn() }
    expect(writePluginTrust(home, tree(), FINGERPRINT, io)).toStrictEqual({ ok: false, kind: 'changed' })
    expect(io.read).toHaveBeenCalledTimes(6)
    expect(io.replace).not.toHaveBeenCalled()
    expect(configOf(home)).toBe('# mine\n')
  })

  it('says each failure by its kind and leaves the file as it was', () => {
    const cases: Array<[string, string | Buffer]> = [
      ['unparsed', 'model = \n'],
      ['unsafe', '[hooks]\nstate = { }\n'],
      // A field of ours that is itself a table: the field written beside it would not parse.
      ['unsafe', `${header(PERMISSION_KEY)}\ntrusted_content_hash.old = "x"\n`],
      ['unreadable', '#'.repeat(1024 * 1024 + 1)],
      ['unreadable', Buffer.from([0x23, 0xe9, 0x0a])],
    ]
    for (const [kind, config] of cases) {
      const home = codexHome(config)
      expect(writePluginTrust(home, tree(), FINGERPRINT), kind).toStrictEqual({ ok: false, kind })
      expect(readFileSync(join(home, 'config.toml'))).toStrictEqual(Buffer.from(config))
    }
    const none = codexHome()
    expect(writePluginTrust(none, tree(), FINGERPRINT)).toStrictEqual({ ok: false, kind: 'missing' })
    expect(existsSync(join(none, 'config.toml'))).toBe(false)
    const home = codexHome('model = "gpt-5"\n')
    const failing = { read: readConfigText, replace: () => { throw new Error('denied') } }
    expect(writePluginTrust(home, tree(), FINGERPRINT, failing)).toStrictEqual({ ok: false, kind: 'write' })
    // A plugin whose hooks file is gone, is not JSON or declares no hook: the folder is the expected one, but holds
    // nothing to trust.
    for (const hooksFile of [null, '{"hooks":', '{"hooks":{}}\n']) {
      const folder = handEdited(hooksFile)
      expect(writePluginTrust(home, folder, pluginContentHash(folder)), String(hooksFile)).toStrictEqual({ ok: false, kind: 'plugin' })
    }
    expect(configOf(home)).toBe('model = "gpt-5"\n')
  })
})

describe('removePluginTrust', () => {
  const FIELDS = 'trusted_hash = "sha256:a"\ntrusted_content_hash = "sha256:b"\n'
  const RECORD = `${header(PERMISSION_KEY)}\n${FIELDS}`
  const MODEL = 'model = "gpt-5"\n\n'
  const PROJECT = '[projects."/home/person/repo"]\ntrust_level = "trusted"\n'

  it("takes the plugin's tables out, with the blank lines after each, and leaves the rest byte for byte", () => {
    const before = '# my settings\nmodel = "gpt-5"  # the newest\n\n'
    const after = `# my repository\n${PROJECT}\n\n[tui]\ntheme = 'dark'\n\n`
    const home = codexHome(`${before}${RECORD}\n${header(STOP_KEY)} # reviewed\n\n# the two hashes\n${FIELDS}\n\n${after}`)
    expect(removePluginTrust(home)).toStrictEqual({ ok: true, removed: 2 })
    expect(configOf(home)).toBe(before + after)
    expect(readdirSync(home)).toEqual(['config.toml'])
    expect(removePluginTrust(home)).toStrictEqual({ ok: true, removed: 0 })
    expect(configOf(home)).toBe(before + after)
  })

  it('takes out what writePluginTrust wrote', () => {
    const home = codexHome('model = "gpt-5"\n')
    expect(writePluginTrust(home, tree(), FINGERPRINT)).toStrictEqual({ ok: true, changed: true })
    expect(removePluginTrust(home)).toStrictEqual({ ok: true, removed: 2 })
    expect(parseToml(configOf(home))).toEqual({ model: 'gpt-5' })
  })

  it('takes a table out whatever fields it holds', () => {
    const home = codexHome(`${MODEL}${RECORD}enabled = false\nnotes = [\n  "[tui]",\n  # a note\n]\nwhy = """\n[tui]\n"""\n\n${PROJECT}`)
    expect(removePluginTrust(home)).toStrictEqual({ ok: true, removed: 1 })
    expect(configOf(home)).toBe(MODEL + PROJECT)
  })

  it('reads a header however it is quoted and spaced', () => {
    const home = codexHome(`${MODEL}  [ hooks . "state" . '${PERMISSION_KEY}' ]\n${FIELDS}\n${PROJECT}`)
    expect(removePluginTrust(home)).toStrictEqual({ ok: true, removed: 1 })
    expect(configOf(home)).toBe(MODEL + PROJECT)
  })

  it("keeps another marketplace's plugin, another plugin of this one, and the empty table above them", () => {
    const others = [
      '[hooks.state]\n\n',
      `${header('harness-device@other:hooks/codex.json:stop:0:0')}\n${FIELDS}\n`,
      `${header('other@openharness:hooks/codex.json:stop:0:0')}\n${FIELDS}\n`,
      `${header('/home/person/.codex/hooks.json:stop:0:0')}\ntrusted_hash = "sha256:c"\n`,
    ]
    const home = codexHome(`${others[0]}${others[1]}${RECORD}\n${others[2]}${others[3]}`)
    expect(removePluginTrust(home)).toStrictEqual({ ok: true, removed: 1 })
    expect(configOf(home)).toBe(others.join(''))
  })

  it.each(['', '\n\n'])('takes out the last table in the file, with %j after it', (end) => {
    const home = codexHome(MODEL + RECORD + end)
    expect(removePluginTrust(home)).toStrictEqual({ ok: true, removed: 1 })
    expect(configOf(home)).toBe(MODEL)
  })

  it('takes out a last table with no newline after it, and one that is the whole file', () => {
    const home = codexHome(MODEL + RECORD.trimEnd())
    expect(removePluginTrust(home)).toStrictEqual({ ok: true, removed: 1 })
    expect(configOf(home)).toBe(MODEL)
    const whole = codexHome(RECORD)
    expect(removePluginTrust(whole)).toStrictEqual({ ok: true, removed: 1 })
    expect(configOf(whole)).toBe('')
  })

  it('keeps a header inside a multi-line string', () => {
    const quoted = `notes = """\n${RECORD}"""\nraw = '''\n${RECORD}'''\n\n`
    const alone = codexHome(quoted)
    expect(removePluginTrust(alone)).toStrictEqual({ ok: true, removed: 0 })
    expect(configOf(alone)).toBe(quoted)
    const home = codexHome(`${quoted}${RECORD}\n${PROJECT}`)
    expect(removePluginTrust(home)).toStrictEqual({ ok: true, removed: 1 })
    expect(configOf(home)).toBe(quoted + PROJECT)
  })

  it('keeps CRLF', () => {
    const crlf = (text: string): string => text.replaceAll('\n', '\r\n')
    const home = codexHome(crlf(`${MODEL}${RECORD}\n\n# mine\n${PROJECT}`))
    expect(removePluginTrust(home)).toStrictEqual({ ok: true, removed: 1 })
    expect(configOf(home)).toBe(crlf(`${MODEL}# mine\n${PROJECT}`))
  })

  it.skipIf(onWindows)('edits a linked config.toml at its target, and it stays a link', () => {
    const dotfiles = temp(), home = codexHome()
    writeFileSync(join(dotfiles, 'config.toml'), MODEL + RECORD)
    symlinkSync(join(dotfiles, 'config.toml'), join(home, 'config.toml'))
    expect(removePluginTrust(home)).toStrictEqual({ ok: true, removed: 1 })
    expect(lstatSync(join(home, 'config.toml')).isSymbolicLink()).toBe(true)
    expect(readFileSync(join(dotfiles, 'config.toml'), 'utf8')).toBe(MODEL)
  })

  it("reads a file changed mid-way again, keeps the other writer's change and counts its tables", () => {
    const home = codexHome(MODEL + RECORD), file = join(home, 'config.toml')
    let reads = 0
    // Another writer adds a setting and a second of our tables just after the first read.
    const read = (path: string): string | null => {
      const text = readConfigText(path)
      if (++reads === 1) writeFileSync(file, `other = true\n${text}\n${header(STOP_KEY)}\n${FIELDS}`)
      return text
    }
    expect(removePluginTrust(home, { read, replace: replaceConfigText })).toStrictEqual({ ok: true, removed: 2 })
    expect(reads).toBe(4)
    expect(configOf(home)).toBe(`other = true\n${MODEL}`)
  })

  it('keeps a change another writer makes while the new text is written', () => {
    const home = codexHome(MODEL + RECORD), file = join(home, 'config.toml')
    const write = fs.writeFileSync
    vi.spyOn(fs, 'writeFileSync').mockImplementationOnce((...args) => {
      write(file, `other = true\n${readFileSync(file, 'utf8')}`)
      write(...args)
    })
    expect(removePluginTrust(home)).toStrictEqual({ ok: true, removed: 1 })
    expect(configOf(home)).toBe(`other = true\n${MODEL}`)
    expect(readdirSync(home)).toEqual(['config.toml'])
  })

  it('gives up on a file changed at each of 3 attempts, writing nothing', () => {
    const home = codexHome(MODEL + RECORD)
    let version = 0
    const io = { read: vi.fn(() => `# version ${++version}\n${RECORD}`), replace: vi.fn() }
    expect(removePluginTrust(home, io)).toStrictEqual({ ok: false, kind: 'changed' })
    expect(io.read).toHaveBeenCalledTimes(6)
    expect(io.replace).not.toHaveBeenCalled()
    expect(configOf(home)).toBe(MODEL + RECORD)
  })

  it.each([
    ['an inline table', `[hooks]\nstate = { "${STOP_KEY}" = { trusted_hash = "sha256:a" } }\n`],
    ['an inline record', `[hooks.state]\n"${STOP_KEY}" = { trusted_hash = "sha256:a" }\n`],
    ['dotted keys', `hooks.state."${STOP_KEY}".trusted_hash = "sha256:a"\n`],
    ['a table below its own', `[hooks.state."${STOP_KEY}".more]\nfield = 1\n`],
    ['a table and one below it', `${header(STOP_KEY)}\n${FIELDS}\n[hooks.state."${STOP_KEY}".more]\nfield = 1\n`],
    ['a table of an array of hooks', `[[hooks]]\n${RECORD}`],
    // The triple quotes of two comments read as one string, which hides the person's header between them.
    ['a table whose comment hides the next one', `${RECORD}enabled = true # """\n${PROJECT}# """\n`],
  ])('writes nothing where a record is spelled as %s', (_, config) => {
    const home = codexHome(config)
    const io = { read: readConfigText, replace: vi.fn() }
    expect(removePluginTrust(home, io)).toStrictEqual({ ok: false, kind: 'unsafe' })
    expect(io.replace).not.toHaveBeenCalled()
    expect(configOf(home)).toBe(config)
  })

  it("leaves another plugin's inline form, with nothing of ours in it, alone", () => {
    const config = '[hooks]\nstate = { "other@openharness:x" = { trusted_hash = "sha256:a" } }\n'
    const home = codexHome(config)
    expect(removePluginTrust(home)).toStrictEqual({ ok: true, removed: 0 })
    expect(configOf(home)).toBe(config)
  })

  it('says each failure by its kind and leaves the file as it was', () => {
    const invalid = codexHome(`${RECORD}\nmodel = \n`)
    expect(removePluginTrust(invalid)).toStrictEqual({ ok: false, kind: 'unparsed' })
    expect(configOf(invalid)).toBe(`${RECORD}\nmodel = \n`)
    const home = codexHome(MODEL + RECORD)
    const denied = () => { throw Object.assign(new Error('EACCES: fixture'), { code: 'EACCES' }) }
    expect(removePluginTrust(home, { read: denied, replace: replaceConfigText })).toStrictEqual({ ok: false, kind: 'unreadable' })
    expect(removePluginTrust(home, { read: readConfigText, replace: denied })).toStrictEqual({ ok: false, kind: 'write' })
    expect(configOf(home)).toBe(MODEL + RECORD)
  })

  it('removes nothing, and writes nothing, where there is no config.toml', () => {
    const home = codexHome()
    const io = { read: readConfigText, replace: vi.fn() }
    expect(removePluginTrust(home, io)).toStrictEqual({ ok: true, removed: 0 })
    expect(io.replace).not.toHaveBeenCalled()
    expect(readdirSync(home)).toEqual([])
  })
})
