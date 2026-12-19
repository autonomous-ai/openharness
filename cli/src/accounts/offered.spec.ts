import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { harnessRoot } from '../config/harnessHome.js'
import { LINKED_FILE as CLAUDE_LINKED, listClaudeProfiles } from '../lib/claudeHomes.js'
import { linkClaudeProfile } from '../lib/claudeProfiles.js'
import { LINKED_FILE as CODEX_LINKED } from '../lib/codexHomes.js'
import { linkCodexProfile, listCodexProfiles } from '../lib/codexProfiles.js'
import { canLinkFiles } from '../testing/canLinkFiles.js'
import { answers, silentDisk, VOLUME } from '../testing/silentDisk.js'
import { offeredFolders } from './offered.js'
import type { Account, AccountEngine } from './types.js'

vi.mock('node:fs/promises', async (real) => (await import('../testing/silentDisk.js')).withSilentDisk(await real()))

let root = '', home = ''
let environment: Record<string, string> = {}
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'accounts-offered-')))
  home = join(root, 'home')
  mkdirSync(home)
  environment = { PATH: join(root, 'bin') }
})
afterEach(async () => {
  await answers()
  rmSync(root, { recursive: true, force: true })
  for (const file of [CLAUDE_LINKED, CODEX_LINKED]) rmSync(file, { recursive: true, force: true })
})

/** A folder of the person's, in which an engine ran when it holds [file]. */
function folder(path: string, file?: string): string {
  const at = join(home, path)
  mkdirSync(at, { recursive: true })
  if (file) writeFileSync(join(at, file), '{}')
  return at
}
/** A name by which Codex's search takes a file on PATH for a command. */
const command = (name: string): string => process.platform === 'win32' ? `${name}.cmd` : name
const added = (path: string): Account =>
  ({ id: path, engine: 'claude', home: path, name: null, made: false, key: null, number: 1 })
const offered = (engine: AccountEngine, ...accounts: Account[]) => offeredFolders(engine, accounts, { home, environment })
const shown = (list: readonly { path: string; label: string }[]) => list.map(({ path, label }) => ({ path, label }))

it("offers Claude Code's folders that today's list finds, and the linked ones that are no account any more", async () => {
  folder('.claude', 'settings.json')
  folder('.claude-work', '.claude.json')
  folder('.claude-empty')
  const made = join(harnessRoot('data', home), 'claude-profiles', '1')
  mkdirSync(made, { recursive: true })
  writeFileSync(join(made, '.claude.json'), '{}')
  linkClaudeProfile(folder('removed'), 'machine-1')
  const list = await offered('claude')
  expect(list).toEqual(shown(listClaudeProfiles([], { home, environment, machineId: 'machine-1' }).filter((each) => !each.default)))
  expect(list.map((each) => each.label)).toEqual(['.claude-work', 'Claude 1', 'removed'])
})

it("offers Codex's folders that today's list finds, but System default's", async () => {
  folder('.codex', 'config.toml')
  const work = folder('.codex-work', 'config.toml')
  writeFileSync(join(home, '.zshrc'), `alias work='CODEX_HOME=${work} codex'\n`)
  linkCodexProfile(folder('removed'))
  const all = await listCodexProfiles([], { home, environment })
  expect(await offered('codex')).toEqual(shown(all.profiles.filter((each) => each.label !== '.codex')))
  expect((await offered('codex')).map((each) => each.label)).toEqual(['.codex-work', 'removed'])
})

it('offers those found by name while the linked list cannot be read', async () => {
  folder('.claude-work', '.claude.json')
  const work = folder('.codex-work', 'config.toml')
  writeFileSync(join(home, '.zshrc'), `alias work='CODEX_HOME=${work} codex'\n`)
  for (const list of [CLAUDE_LINKED, CODEX_LINKED]) mkdirSync(list)
  expect((await offered('claude')).map((each) => each.label)).toEqual(['.claude-work'])
  expect((await offered('codex')).map((each) => each.label)).toEqual(['.codex-work'])
})

it('offers none that is an account, by whatever path, nor the folder that is System default', async () => {
  folder('.claude-default', 'settings.json')
  folder('.claude-added', 'settings.json')
  symlinkSync(join(home, '.claude-added'), join(home, '.claude-link'), 'junction')
  environment.CLAUDE_CONFIG_DIR = join(home, '.claude-default')
  expect(await offered('claude', added(join(home, '.claude-added')))).toEqual([])
})

it('offers one folder found by two paths once', async () => {
  folder('.claude-a', 'settings.json')
  symlinkSync(join(home, '.claude-a'), join(home, '.claude-b'), 'junction')
  expect((await offered('claude')).map((each) => each.label)).toEqual(['.claude-a'])
})

it('offers the others when a file in one is on a disk that does not answer', async () => {
  for (const name of ['.claude-a', '.claude-b']) folder(name, 'settings.json')
  silentDisk.path = join(home, '.claude-a', '.claude.json')
  expect((await offered('claude')).map((each) => each.label)).toContain('.claude-b')
})

it.skipIf(!canLinkFiles)("offers Codex's others when commands lead to one volume that does not answer, which holds one file thread", async () => {
  const work = folder('.codex-work', 'config.toml')
  mkdirSync(environment.PATH)
  for (const name of ['a', 'b', 'c']) symlinkSync(join(VOLUME, name), join(environment.PATH, command(name)), 'file')
  silentDisk.path = VOLUME
  expect((await offered('codex')).map((each) => each.path)).toEqual([work])
  expect((await offered('codex')).map((each) => each.path)).toEqual([work])
  expect(silentDisk.most).toBe(1)
}, 10_000)

it.skipIf(!canLinkFiles)("holds two file threads at most, also when Codex's commands and folders lead to several disks that do not answer", async () => {
  const dead = join(root, 'dead')
  mkdirSync(environment.PATH)
  for (const name of ['a', 'b', 'c']) {
    mkdirSync(join(dead, name), { recursive: true })
    linkCodexProfile(join(dead, name))
    symlinkSync(join(dead, `${name}.sh`), join(environment.PATH, command(name)), 'file')
  }
  // Each is there by its name, and is asked for what it is.
  Object.assign(silentDisk, { path: dead, asks: ['stat'] })
  await offered('codex')
  expect(silentDisk.most).toBe(2)
  await answers()
  // The last questions may take a moment more.
  await vi.waitFor(async () => expect(await offered('codex')).toHaveLength(3))
}, 10_000)

it('offers 32 at most', async () => {
  for (let i = 10; i < 50; i++) folder(`.claude-${i}`, 'settings.json')
  const list = await offered('claude')
  expect([list.length, list[0].label, list.at(-1)!.label]).toEqual([32, '.claude-10', '.claude-41'])
})

it('offers none in a home that is not there', async () => {
  rmSync(home, { recursive: true })
  for (const engine of ['claude', 'codex'] as const) expect(await offered(engine)).toEqual([])
})
