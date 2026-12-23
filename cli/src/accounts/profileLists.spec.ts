import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import typescript from 'typescript'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Asker } from '../core/api.js'
import { LINKED_FILE as CLAUDE_LINKED, profileId } from '../lib/claudeHomes.js'
import { linkClaudeProfile } from '../lib/claudeProfiles.js'
import { LINKED_FILE as CODEX_LINKED, MAX_LINKED } from '../lib/codexHomes.js'
import { sourceFiles } from '../testing/sourceFiles.js'
import { createProfileLists, type ProfileListFunctions, type ProfileLists } from './profileLists.js'
import { linkedFolders } from './store.js'
import type { AccountEngine } from './types.js'

// Read through the alias, the package's proxy runs once rather than at every read (architecture.failureLogs.spec.ts).
import ts = typescript

const OWNER: Asker = { local: true, owner: true }
const GUEST: Asker = { local: false, owner: false, guest: 'kim@example.invalid' }
/** Another account this computer is shared with: an owner here, but not this computer's person. */
const SHARE: Asker = { local: false, owner: true }
/** The accounts service's gate for what changes the person's accounts (services/accounts.ts `ownAccount`). */
const OWN = (asker: Asker): boolean => asker.owner && (asker.local || asker.accountOwner === true)
const ENGINES = ['claude', 'codex'] as const

let root = ''
beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), 'profile-lists-'))) })
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
  for (const file of [CLAUDE_LINKED, CODEX_LINKED]) rmSync(file, { force: true })
})

const folder = (name: string): string => { const path = join(root, name); mkdirSync(path, { recursive: true }); return path }
/** [homes]: the paths the account records hold, by engine. */
const lists = (lib: Partial<ProfileListFunctions> = {}, homes: Partial<Record<AccountEngine, string[]>> = {}): ProfileLists =>
  createProfileLists({ lib, own: OWN, accountHomes: (engine) => new Set(homes[engine] ?? []), linkByHand: (_, write) => write() })
const ask = async (on: ProfileLists, type: string, payload: Record<string, unknown> = {}, asker = OWNER) =>
  await on.requests[type]!(payload, asker)

describe('one writer of the lists', () => {
  it('an unlink asked while a link of the same path looks leaves it off the list', async () => {
    const work = folder('work')
    let looked!: () => void
    const looks = new Promise<void>((resolve) => { looked = resolve })
    const service = lists({ linkClaude: async (path) => { await looks; return linkClaudeProfile(path) } })
    const linking = service.link('claude', work)
    const unlinking = service.unlink('claude', work)
    looked()
    expect(await linking).toEqual({ path: work })
    await unlinking
    expect(linkedFolders('claude').has(work)).toBe(false)
  })

  it.each(ENGINES)('%s: a link answers the path as it is listed, or why not', async (engine) => {
    const work = folder('work')
    const service = lists()
    expect(await service.link(engine, work)).toEqual({ path: work })
    expect(linkedFolders(engine).has(work)).toBe(true)
    expect(await service.link(engine, join(root, 'gone'))).toEqual({ error: 'NOT_FOUND' })
    expect(await service.link(engine, 'work')).toEqual({ error: 'INVALID_PATH' })
  })

  it('only profileLists.ts writes the list files', () => {
    // The data folder's move rewrites both too (homeMove/rewriteInside.ts), and runs with the daemon stopped.
    const writers = ['linkClaudeProfile', 'unlinkClaudeProfile', 'linkCodexProfile', 'unlinkCodexProfile']
    const src = join(__dirname, '..')
    const naming = sourceFiles(src).filter((file) => file.endsWith('.ts') && !/\.(spec|test)\.ts$/.test(file)).filter((file) => {
      const code = readFileSync(join(src, file), 'utf8')
      if (!writers.some((name) => code.includes(name))) return false
      let named = false
      const visit = (node: ts.Node): void => {
        // Its own declaration is no call of it.
        if (ts.isIdentifier(node) && writers.includes(node.text) && !(ts.isFunctionDeclaration(node.parent) && node.parent.name === node)) named = true
        ts.forEachChild(node, visit)
      }
      visit(ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true))
      return named
    })
    expect(naming).toEqual(['accounts/profileLists.ts'])
  })
})

describe('the requests the models service answered, here (#5896)', () => {
  it.each(ENGINES)('%s_profile_unlink drops the path, is idempotent, and refuses a guest', async (engine) => {
    const work = folder('work'), type = `${engine}_profile_unlink`
    const service = lists()
    await service.link(engine, work)
    expect(await ask(service, type, { path: work }, GUEST)).toEqual({ error: 'OWNER_REQUIRED' })
    expect(linkedFolders(engine).has(work)).toBe(true)
    expect(await ask(service, type, { path: work })).toEqual({ ok: true })
    expect(linkedFolders(engine).has(work)).toBe(false)
    expect(await ask(service, type, { path: work })).toEqual({ ok: true })
    expect(await ask(service, type, { path: 42 })).toEqual({ error: 'INVALID_PATH' })
  })

  // An unlink changes the person's accounts, as a Remove does: it is gated as accounts_remove is.
  it.each(ENGINES)('%s_profile_unlink is refused to another account this computer is shared with, and the path stays', async (engine) => {
    const work = folder('work'), type = `${engine}_profile_unlink`
    const service = lists()
    await service.link(engine, work)
    expect(await ask(service, type, { path: work }, SHARE)).toEqual({ error: 'OWNER_REQUIRED' })
    expect(linkedFolders(engine).has(work)).toBe(true)
    expect(await ask(service, type, { path: work }, { ...SHARE, accountOwner: true })).toEqual({ ok: true })
    expect(linkedFolders(engine).has(work)).toBe(false)
  })

  // An account's folder leaves its list only by Remove or the start's walk, which sign it out or take Harness's links out
  // first: an unlink is for a folder linked by hand that is no account.
  it.each(ENGINES)("%s_profile_unlink refuses a path an account's record holds, ACCOUNT_FOLDER, and Remove's own unlink takes it", async (engine) => {
    const work = folder('work'), type = `${engine}_profile_unlink`
    const service = lists({}, { [engine]: [work] })
    await service.link(engine, work)
    expect(await ask(service, type, { path: work })).toEqual({ error: 'ACCOUNT_FOLDER' })
    expect(linkedFolders(engine).has(work)).toBe(true)
    await service.unlink(engine, work)
    expect(linkedFolders(engine).has(work)).toBe(false)
  })

  it('claude_profile_link and claude_profiles_list answer as the models service did', async () => {
    const work = folder('work')
    const service = lists()
    const profile = { id: profileId('claude', work), path: work, label: 'work' }
    expect(await ask(service, 'claude_profile_link', { path: work })).toEqual({ profile })
    expect(await ask(service, 'claude_profile_link', { path: 42 })).toEqual({ error: 'INVALID_PATH' })
    const { profiles } = await ask(service, 'claude_profiles_list', { observedPaths: [7] }) as { profiles: unknown[] }
    expect(profiles[0]).toMatchObject({ id: profileId('claude', 'default'), default: true })
    expect(profiles).toContainEqual(profile)
  })

  it('codex_profile_link and codex_profiles_list answer as the models service did, the default marked by its real path', async () => {
    const work = folder('work'), standard = folder('codex-default')
    // Named by a link: a listed folder is named by its real path (lib/codexProfiles.ts), and the default is marked by its own.
    symlinkSync(standard, join(root, 'codex'), 'junction')
    vi.stubEnv('CODEX_HOME', join(root, 'codex'))
    const listed = vi.fn(async (observed: readonly string[] = []) => ({ profiles: [...observed, standard].map((path) => ({ path, label: 'Codex' })), complete: true }))
    const service = lists({ listCodex: listed })
    expect(await ask(service, 'codex_profile_link', { path: work })).toEqual({ profile: { path: work, label: 'work' } })
    expect(await ask(service, 'codex_profile_link', { path: 42 })).toEqual({ error: 'INVALID_PATH' })
    expect(await ask(service, 'codex_profiles_list', { observedPaths: [work, 7] })).toEqual({ profiles: [
      { path: work, label: 'Codex', id: profileId('codex', work) },
      { path: standard, label: 'Codex', id: profileId('codex', 'default'), default: true },
    ] })
    expect(listed).toHaveBeenLastCalledWith([work], undefined, expect.any(Number))
  })

  // What an app sends is bounded before anything is looked at: a Codex list looks at each folder it names, one at a time.
  it('each list takes no more observed folders than a list holds, and a Codex list ends in its time', async () => {
    const observed = Array.from({ length: MAX_LINKED + 1 }, (_, n) => join(root, `observed-${n}`))
    const listClaude = vi.fn(async () => [])
    const listCodex = vi.fn(async () => ({ profiles: [], complete: true }))
    const service = lists({ listClaude, listCodex })
    const asked = Date.now()
    await ask(service, 'claude_profiles_list', { observedPaths: observed })
    await ask(service, 'codex_profiles_list', { observedPaths: observed })
    const [claudePaths] = listClaude.mock.calls[0] as unknown as [string[]]
    expect(claudePaths).toEqual(observed.slice(0, MAX_LINKED))
    const [paths, discovery, by] = listCodex.mock.calls[0] as unknown as [string[], unknown, number]
    expect([paths, discovery]).toEqual([observed.slice(0, MAX_LINKED), undefined])
    // Within the core's wait for a service's answer (core/serviceLinks.ts).
    expect(by).toBeGreaterThan(asked)
    expect(by).toBeLessThanOrEqual(Date.now() + 20_000)
  })

  it.each<[string, Partial<ProfileListFunctions>, string]>([
    ['claude_profiles_list', { listClaude: async () => { throw new Error('unreadable') } }, 'CLAUDE_PROFILES_FAILED'],
    ['codex_profiles_list', { listCodex: async () => { throw new Error('unreadable') } }, 'CODEX_PROFILES_FAILED'],
  ])('%s says a list that failed', async (type, lib, error) => {
    expect(await ask(lists(lib), type)).toEqual({ error })
  })

  it('a link that fails to save answers INTERNAL, as the socket did', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const service = lists({ linkCodex: async () => { throw new Error('disk full') } })
    expect(await ask(service, 'codex_profile_link', { path: folder('work') })).toEqual({ error: 'INTERNAL' })
    expect(log).toHaveBeenCalledWith('[backend] dispatch codex_profile_link failed:', 'Error')
    log.mockRestore()
  })

  // The lists name the person's folders, and a link adds one: theirs alone, as accounts_list is, at this computer or at
  // another of theirs (their Desktop, their phone).
  it.each(['claude_profiles_list', 'claude_profile_link', 'codex_profiles_list', 'codex_profile_link'])(
    '%s is refused to another account this computer is shared with, and answered to the person anywhere', async (type) => {
      const work = folder('work')
      const service = lists({ listClaude: async () => [], listCodex: async () => ({ profiles: [], complete: true }) })
      expect(await ask(service, type, { path: work }, SHARE)).toEqual({ error: 'OWNER_REQUIRED' })
      expect([linkedFolders('claude').size, linkedFolders('codex').size]).toEqual([0, 0])
      for (const asker of [OWNER, { ...SHARE, accountOwner: true }]) expect(await ask(service, type, { path: work }, asker)).not.toHaveProperty('error')
    })

  it('a guest gets none of them', async () => {
    const service = lists()
    expect(Object.keys(service.requests)).toEqual(['claude_profiles_list', 'claude_profile_link', 'claude_profile_unlink',
      'codex_profiles_list', 'codex_profile_link', 'codex_profile_unlink'])
    for (const type of Object.keys(service.requests)) expect(await ask(service, type, { path: folder('work') }, GUEST), type).toEqual({ error: 'OWNER_REQUIRED' })
    expect([linkedFolders('claude').size, linkedFolders('codex').size]).toEqual([0, 0])
  })
})

// What a person links by hand they want: folders.ts writes it once nothing is left of a removal of that folder (#5896).
describe.each(ENGINES)("%s: a link by hand and the folder's removal", (engine) => {
  const by = (linkByHand: Parameters<typeof createProfileLists>[0]['linkByHand']): ProfileLists =>
    createProfileLists({ own: OWN, accountHomes: () => new Set(), linkByHand })
  const type = `${engine}_profile_link`

  it('the list is written when that says so', async () => {
    const work = folder('work'), seen: unknown[] = []
    const service = by(async (path, write) => { seen.push(path, linkedFolders(engine).has(work)); return write() })
    expect(await ask(service, type, { path: work })).toMatchObject({ profile: { path: work } })
    expect([seen, linkedFolders(engine).has(work)]).toEqual([[work, false], true])
  })

  it.each<[string, () => Promise<{ error: 'NOT_FOUND' }>, string]>([
    ['refused', async () => ({ error: 'NOT_FOUND' }), 'NOT_FOUND'],
    ['not saved', async () => { throw new Error('full') }, 'INTERNAL'],
  ])('%s: the link says so, and the list is not written', async (_, refuse, error) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const work = folder('work')
    expect(await ask(by(refuse), type, { path: work })).toEqual({ error })
    expect(linkedFolders(engine).has(work)).toBe(false)
  })

  it("Harness's own link, of a folder it makes, and a link no person of this computer asks are none by hand", async () => {
    const work = folder('work'), asked = vi.fn(async () => ({ error: 'NOT_FOUND' as const }))
    expect(await by(asked).link(engine, work)).toEqual({ path: work })
    expect(await ask(by(asked), type, { path: work }, GUEST)).toEqual({ error: 'OWNER_REQUIRED' })
    expect(asked).not.toHaveBeenCalled()
  })
})
