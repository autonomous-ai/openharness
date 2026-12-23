/**
 * The core takes a home by its engine's list alone (#5896), so a folder Harness makes is on that list before make answers:
 * the first launch in it is then taken. Made as the accounts service makes one, through the lists' one writer in process.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { claudeHomeListed, LINKED_FILE as CLAUDE_LINKED, listedHomeOr } from '../lib/claudeHomes.js'
import { LINKED_FILE as CODEX_LINKED } from '../lib/codexHomes.js'
import { createFolders } from './folders.js'
import { createProfileLists } from './profileLists.js'
import { createAccountStore } from './store.js'

const MACHINE = 'machine-1'

let root = '', home = '', data = ''

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'account-folders-listed-')))
  home = join(root, 'home'); data = join(root, 'data')
  mkdirSync(join(home, '.claude'), { recursive: true }); mkdirSync(data, { mode: 0o700 })
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
  for (const file of [CLAUDE_LINKED, CODEX_LINKED]) rmSync(file, { force: true })
})

it.each(['claude', 'codex'] as const)('%s: a made folder is on the list before make answers', async (engine) => {
  const store = createAccountStore(data, { machineId: MACHINE, now: Date.now, home, env: async () => ({}) })
  const launch = { HOME: home, CODEX_HOME: join(home, '.codex') }
  const folders = createFolders({
    store, dataDir: data, home, env: async () => launch, shellAnswers: async () => true, rows: async () => [],
    lists: createProfileLists({ machineId: () => MACHINE, own: () => true, accountHomes: store.homes }),
    // A make signs nobody in or out, and reads no identity.
    door: { endSignIn: () => Promise.reject(new Error('not asked')), signInStands: () => Promise.reject(new Error('not asked')) },
    identities: { read: () => Promise.reject(new Error('not asked')) },
  })

  const made = await folders.make(engine, 'made-1')

  if ('error' in made) throw new Error(made.error)
  const folder = made.account.home!
  expect(listedHomeOr(engine, folder, { home })).toBe(folder)
  if (engine === 'claude') expect(claudeHomeListed(folder, { home })).toBe(true)
})
