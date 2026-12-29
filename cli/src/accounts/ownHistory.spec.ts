import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { HISTORY_FOLDERS } from './claudeHistory.js'
import { CODEX_HISTORY_FOLDERS } from './codexHistory.js'
import { keepsOwnHistory, switchable } from './ownHistory.js'

let root: string, home: string
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'own-history-')))
  home = join(root, 'home')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

const ENGINES = [
  { engine: 'claude', own: '.claude', parts: HISTORY_FOLDERS, first: 'projects', variable: 'CLAUDE_CONFIG_DIR' },
  { engine: 'codex', own: '.codex', parts: CODEX_HISTORY_FOLDERS, first: 'sessions', variable: 'CODEX_HOME' },
] as const

const env = async () => ({})

it.each(ENGINES)('$engine: a switch goes to System default, an account Harness made and a linked folder whose conversations are System default\'s; never to a linked one with its own', async ({ engine, own, parts, first, variable }) => {
  const place = (name: string, made: boolean) => ({ account: { engine, home: join(root, name), made } })
  const folder = (name: string, has: 'links' | 'own' | 'nothing' | 'link elsewhere', from = join(home, own)) => {
    mkdirSync(join(root, name), { recursive: true })
    if (has === 'links') for (const part of parts) {
      mkdirSync(join(from, part), { recursive: true })
      symlinkSync(join(from, part), join(root, name, part), 'junction')
    }
    if (has === 'own') mkdirSync(join(root, name, first))
    if (has === 'link elsewhere') {
      mkdirSync(join(root, 'elsewhere'), { recursive: true })
      symlinkSync(join(root, 'elsewhere'), join(root, name, first), 'junction')
    }
  }
  folder('made', 'links'); folder('made-now', 'nothing'); folder('linked', 'links')
  folder('mine', 'own'); folder('mine-empty', 'nothing'); folder('mine-elsewhere', 'link elsewhere')
  const standard = { account: { engine, home: null, made: false } }
  const goes = [standard, place('made', true), place('made-now', true), place('linked', false)]
  const stays = [place('mine', false), place('mine-empty', false), place('mine-elsewhere', false)]
  expect(await switchable([...goes, ...stays, place('gone', false)], { home, env })).toEqual(goes)
  expect(await Promise.all([...goes, ...stays].map(({ account }) => keepsOwnHistory(account, join(home, own))))).toEqual([false, false, false, false, true, true, true])

  // System default is where the shell says.
  const moved = join(root, 'moved')
  folder('to-moved', 'links', moved)
  expect(await switchable([place('linked', false), place('to-moved', false)], { home, env: async () => ({ [variable]: moved }) })).toEqual([place('to-moved', false)])
  // Which can't be told now: none is offered, but System default is no other's.
  expect(await switchable([standard, place('linked', false)], { home, env: async () => { throw new Error('no shell') } })).toEqual([standard])
})

it('codex: archived conversations of its own are its own history too', async () => {
  mkdirSync(join(home, '.codex', 'sessions'), { recursive: true })
  mkdirSync(join(root, 'linked', 'archived_sessions'), { recursive: true })
  symlinkSync(join(home, '.codex', 'sessions'), join(root, 'linked', 'sessions'), 'junction')
  expect(await keepsOwnHistory({ engine: 'codex', home: join(root, 'linked'), made: false }, join(home, '.codex'))).toBe(true)
})

it('codex: none that Harness made whose conversations still wait to move, nor one not there', async () => {
  const account = (name: string) => ({ account: { engine: 'codex' as const, home: join(root, name), made: true } })
  mkdirSync(join(root, 'unmoved', 'sessions'), { recursive: true })
  mkdirSync(join(root, 'fresh'))
  expect(await switchable([account('unmoved'), account('gone'), account('fresh')], { home, env })).toEqual([account('fresh')])
})

// What the switch's own setup mends before it copies is no reason to refuse it (setup.ts).
it('claude, a folder Harness made: only its conversations count, and only where no setup can bring them together', async () => {
  const shared = join(home, '.claude'), made = join(root, 'made'), its = { engine: 'claude' as const, home: made, made: true }
  const apart = () => keepsOwnHistory(its, shared)
  mkdirSync(shared, { recursive: true }); mkdirSync(made)
  symlinkSync(join(shared, 'projects'), join(made, 'projects'), 'junction')
  symlinkSync(join(shared, 'todos'), join(made, 'todos'), 'junction')
  mkdirSync(join(root, 'elsewhere'))
  symlinkSync(join(root, 'elsewhere'), join(made, 'plans'), 'junction')
  // System default has neither folder now: both links lead to where it is made again.
  expect(await apart()).toBe(false)
  mkdirSync(join(shared, 'projects'))
  expect(await apart()).toBe(false)
  unlinkSync(join(made, 'projects'))
  mkdirSync(join(made, 'projects'))
  expect(await apart()).toBe(false)
  rmSync(join(made, 'projects'), { recursive: true })
  symlinkSync(join(root, 'elsewhere'), join(made, 'projects'), 'junction')
  expect(await apart()).toBe(true)
  unlinkSync(join(made, 'projects'))
  writeFileSync(join(made, 'projects'), '')
  expect(await apart()).toBe(true)
})

it('asks no shell with no account added', async () => {
  const standard = { account: { engine: 'claude' as const, home: null, made: false } }
  expect(await switchable([standard], { home, env: async () => { throw new Error('asked') } })).toEqual([standard])
})
