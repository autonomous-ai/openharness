import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { basename, join, sep, win32 } from 'path'
import { harnessPath } from '../config/harnessHome.js'
import type * as ClaudeHomesModule from './claudeHomes.js'
import type * as ClaudeProfilesModule from './claudeProfiles.js'

let dataDir = ''
let home = ''
const machineId = 'machine-1'
// A read of this path fails, as EMFILE (too many open files) does for a moment.
const failing = vi.hoisted(() => ({ read: '' }))
/** Each path looked at. */
const looked = vi.hoisted(() => ({ at: [] as string[] }))
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual,
    readFileSync: ((...args: Parameters<typeof actual.readFileSync>) => {
      if (failing.read && args[0] === failing.read) throw Object.assign(new Error('EMFILE: fixture'), { code: 'EMFILE' })
      return actual.readFileSync(...args)
    }) as typeof actual.readFileSync,
    statSync: ((...args: Parameters<typeof actual.statSync>) => { looked.at.push(String(args[0])); return actual.statSync(...args) }) as typeof actual.statSync,
    realpathSync: Object.assign((...args: Parameters<typeof actual.realpathSync>) => { looked.at.push(String(args[0])); return actual.realpathSync(...args) },
      { native: actual.realpathSync.native }),
  }
})

const host = vi.hoisted(() => ({ win32: false }))
vi.mock('../engines/kit/windowsFiles.js', async original => {
  const actual = await original<typeof import('../engines/kit/windowsFiles.js')>()
  return { ...actual, hostPlatform: () => host.win32 ? 'win32' : actual.hostPlatform() }
})

/** The core's check (claudeHomes.ts) and the list, the links and the rest (claudeProfiles.ts), loaded fresh for this test's
 *  data folder. */
async function loadModule(): Promise<typeof ClaudeHomesModule & typeof ClaudeProfilesModule> {
  vi.resetModules()
  process.env.ADAPTER_DATA_DIR = dataDir
  return { ...await import('./claudeHomes.js'), ...await import('./claudeProfiles.js') }
}

function account(folder: string, oauthAccount: Record<string, string>): void {
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, '.claude.json'), JSON.stringify({ oauthAccount }))
}

describe('claudeProfiles', () => {
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'claude-profiles-data-'))
    // Real path: macOS's tmpdir sits behind a /var -> /private/var link. Always inside tmpdir, never the real home.
    home = realpathSync(mkdtempSync(join(tmpdir(), 'claude-profiles-home-')))
  })

  afterEach(() => {
    failing.read = ''
    vi.restoreAllMocks()
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
    delete process.env.ADAPTER_DATA_DIR
  })

  it('names the default account by its hex id, marked default, and pins the id vector', async () => {
    const { listClaudeProfiles, profileId } = await loadModule()
    expect(profileId('m', 'claude', 'default')).toBe('71dc90339553114c')
    account(home, { displayName: 'Me' })
    account(join(home, '.claude-work'), { displayName: 'Work' })
    const profiles = await listClaudeProfiles([], { home, environment: {}, machineId })
    expect(profiles.map((p) => p.id)).toEqual([profileId(machineId, 'claude', 'default'), expect.stringMatching(/^[0-9a-f]{16}$/)])
    expect(profiles[0]).toMatchObject({ path: home, label: basename(home), default: true })
    expect(profiles[1]).not.toHaveProperty('default')
    expect(profiles[1]).toMatchObject({ path: join(home, '.claude-work'), label: '.claude-work' })
  })

  it('lists the default account even with no .claude.json, and folders without Claude files are not listed', async () => {
    const { listClaudeProfiles, profileId } = await loadModule()
    mkdirSync(join(home, '.claude-empty'))
    const profiles = await listClaudeProfiles([], { home, environment: {}, machineId })
    expect(profiles).toEqual([{ id: profileId(machineId, 'claude', 'default'), default: true, path: home, label: expect.any(String) }])
  })

  it('finds the inherited CLAUDE_CONFIG_DIR and a folder holding only settings.json', async () => {
    const { listClaudeProfiles } = await loadModule()
    const inherited = join(home, 'elsewhere')
    mkdirSync(inherited)
    writeFileSync(join(inherited, 'settings.json'), '{}')
    const profiles = await listClaudeProfiles([], { home, environment: { CLAUDE_CONFIG_DIR: inherited }, machineId })
    expect(profiles.map((p) => p.path)).toEqual([home, inherited])
  })

  it('finds Orca profiles', async () => {
    const { listClaudeProfiles } = await loadModule()
    const folder = join(home, 'Library/Application Support/orca/claude-profiles/ab12cd34-0000-4000-8000-000000000000/home')
    account(folder, { emailAddress: 'a@b.c' })
    const orca = (await listClaudeProfiles([], { home, environment: {}, machineId }))[1]
    expect(orca).toMatchObject({ label: 'Orca ab12' })
  })

  it('names a profile by its folder, never by the account signed in to it', async () => {
    const { listClaudeProfiles } = await loadModule()
    account(join(home, '.claude-w'), { displayName: 'Work', emailAddress: 'w@x.y' })
    expect((await listClaudeProfiles([], { home, environment: {}, machineId }))[1]).toMatchObject({ label: '.claude-w' })
  })

  it('never names a person: the label is the folder, Orca by its id, Harness-made as Claude <n>', async () => {
    const { linkClaudeProfile, listClaudeProfiles } = await loadModule()
    account(join(home, '.claude-w'), { displayName: 'Jane Doe', emailAddress: 'jane@x.y' })
    // Linked, as a made one is before anything launches there (#5896).
    const made = join(harnessPath('claude-profiles', home), 'acct1')
    account(made, { displayName: 'Jane Doe' })
    await linkClaudeProfile(made, machineId)
    const rows = await listClaudeProfiles([], { home, environment: {}, machineId })
    expect(rows.map((p) => p.label)).toEqual(expect.arrayContaining(['.claude-w', 'Claude acct1']))
    expect(JSON.stringify(rows.map((p) => p.label))).not.toContain('Jane')
  })

  it('ignores a malformed or oversized account file', async () => {
    const { listClaudeProfiles } = await loadModule()
    mkdirSync(join(home, '.claude-bad'))
    writeFileSync(join(home, '.claude-bad', '.claude.json'), 'not json')
    expect((await listClaudeProfiles([], { home, environment: {}, machineId }))[1]).toMatchObject({ label: '.claude-bad' })
  })

  it('links a folder and keeps it across reads', async () => {
    const { linkClaudeProfile, listClaudeProfiles } = await loadModule()
    const folder = join(home, 'custom')
    mkdirSync(folder)
    const linked = await linkClaudeProfile(folder, machineId)
    expect(linked).toEqual({ profile: expect.objectContaining({ path: folder, label: 'custom' }) })
    const again = await loadModule()
    expect((await again.listClaudeProfiles([], { home, environment: {}, machineId })).map((p) => p.path)).toEqual([home, folder])
    expect(await listClaudeProfiles([folder, join(home, 'gone'), 'relative'], { home, environment: {}, machineId })).toHaveLength(2)
  })

  // The asker names the folders it saw this computer's agents in. One the core does not take (claudeHomeListed), as one an
  // agent ran in before its account was removed, is offered no more: picked, it would start on System default (#5896).
  it('lists an observed folder only as the core takes it: on the list, or found by its name', async () => {
    const { claudeHomeListed, linkClaudeProfile, listClaudeProfiles } = await loadModule()
    const [unlinked, made, linked, found] = [join(home, 'unlinked'), join(harnessPath('claude-profiles', home), '1'), join(home, 'linked'),
      join(home, '.claude-found')]
    for (const folder of [unlinked, made, linked, found]) account(folder, {})
    await linkClaudeProfile(linked, machineId)
    const options = { home, environment: {} }
    const observed = [unlinked, made, linked, found]
    expect(observed.map((folder) => claudeHomeListed(folder, options))).toEqual([false, false, true, true])
    expect((await listClaudeProfiles(observed, { ...options, machineId })).map((p) => p.path)).toEqual([home, found, linked])
  })

  it('a torn profile list is set aside, not written over', async () => {
    const { linkClaudeProfile } = await loadModule()
    const file = join(dataDir, 'claude-profiles.json')
    // What a reader saw while another process was writing it.
    writeFileSync(file, '["/a', { mode: 0o600 })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const folder = join(home, 'custom')
    mkdirSync(folder)

    expect(await linkClaudeProfile(folder, machineId)).toEqual({ profile: expect.objectContaining({ path: folder }) })

    expect(readFileSync(`${file}.unreadable`, 'utf8')).toBe('["/a')
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([folder])
    expect(warn).toHaveBeenCalledWith(
      '[state] claude-profiles.json could not be read (not valid JSON); kept as claude-profiles.json.unreadable, starting empty.')
  })

  it('throws the error that stopped the list\'s write, not the one of its temporary\'s removal', async () => {
    const { linkClaudeProfile } = await loadModule()
    // The module as the one just loaded imports it ('fs' and 'node:fs' are one module here).
    const fs = await import('node:fs')
    const folder = join(home, 'custom')
    mkdirSync(folder)
    const denied = Object.assign(new Error('EACCES: fixture'), { code: 'EACCES' })
    vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw denied })
    // What Windows answers to the removal of a file another program still holds.
    const busy = () => { throw Object.assign(new Error('EBUSY: fixture'), { code: 'EBUSY' }) }
    vi.spyOn(fs, 'rmSync').mockImplementation(busy)
    vi.spyOn(fs, 'unlinkSync').mockImplementation(busy)
    await expect(linkClaudeProfile(folder, machineId)).rejects.toThrow(denied)
  })

  it('a profile list that cannot be read for a moment is not written over', async () => {
    const { linkClaudeProfile } = await loadModule()
    const file = join(dataDir, 'claude-profiles.json')
    const kept = join(home, 'kept')
    const folder = join(home, 'custom')
    mkdirSync(kept)
    mkdirSync(folder)
    writeFileSync(file, JSON.stringify([kept]), { mode: 0o600 })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    failing.read = file
    await expect(linkClaudeProfile(folder, machineId)).rejects.toThrow('claude-profiles.json could not be read (EMFILE)')
    failing.read = ''
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([kept])
    expect(existsSync(`${file}.unreadable`)).toBe(false)
  })

  // Windows has no mode bits to refuse.
  it.skipIf(process.platform === 'win32')('a list another account could write is not set aside', async () => {
    const { linkClaudeProfile, readLinkedPaths } = await loadModule()
    const file = join(dataDir, 'claude-profiles.json')
    const folder = join(home, 'custom')
    mkdirSync(folder)
    writeFileSync(file, JSON.stringify([folder]))
    chmodSync(file, 0o664)
    expect(readLinkedPaths()).toEqual(new Set())

    writeFileSync(file, '["/a')
    expect(readLinkedPaths()).toEqual(new Set())
    expect(existsSync(`${file}.unreadable`)).toBe(false)
    await expect(linkClaudeProfile(folder, machineId)).rejects.toThrow('state file is group/world writable')
    expect(readFileSync(file, 'utf8')).toBe('["/a')
  })

  it('refuses a relative path with INVALID_PATH, a missing folder or file with NOT_FOUND', async () => {
    const { linkClaudeProfile } = await loadModule()
    expect(await linkClaudeProfile('relative/x', machineId)).toEqual({ error: 'INVALID_PATH' })
    expect(await linkClaudeProfile('/tmp/a\nb', machineId)).toEqual({ error: 'INVALID_PATH' })
    expect(await linkClaudeProfile(join(home, 'nope'), machineId)).toEqual({ error: 'NOT_FOUND' })
    writeFileSync(join(home, 'file'), '')
    expect(await linkClaudeProfile(join(home, 'file'), machineId)).toEqual({ error: 'NOT_FOUND' })
  })

  // #4183: on Windows a profile folder is `C:\\…`, and the check that wanted a leading '/' refused every one.
  it('on Windows takes a drive-letter folder and refuses a POSIX one', async () => {
    host.win32 = true
    try {
      const { linkClaudeProfile } = await loadModule()
      expect(await linkClaudeProfile('Z:\\no\\such\\.claude-work', machineId)).toEqual({ error: 'NOT_FOUND' })
      expect(await linkClaudeProfile('/Users/u/.claude-work', machineId)).toEqual({ error: 'INVALID_PATH' })
    } finally {
      host.win32 = false
    }
  })

  it('unlinkClaudeProfile drops the path as given, and writes nothing when it is not listed', async () => {
    const { linkClaudeProfile, readLinkedPaths, unlinkClaudeProfile } = await loadModule()
    const file = join(dataDir, 'claude-profiles.json')
    const [a, b] = [join(home, 'a'), join(home, 'b')]
    for (const folder of [a, b]) { mkdirSync(folder); await linkClaudeProfile(folder, machineId) }

    expect(await unlinkClaudeProfile(a)).toEqual({ unlinked: true })
    expect(readLinkedPaths()).toEqual(new Set([b]))

    const before = statSync(file)
    expect(await unlinkClaudeProfile(join(home, 'c'))).toEqual({ unlinked: false })
    const after = statSync(file)
    expect([after.ino, after.mtimeMs]).toEqual([before.ino, before.mtimeMs])
  })

  // A folder on a volume that is gone would hold the accounts service for as long as the system waits for it.
  it('linkClaudeProfile looks through answered: a folder that doesn\'t answer is NOT_FOUND, and nothing is written', async () => {
    const dead = join(home, 'dead')
    mkdirSync(dead)
    vi.doMock('../accounts/answered.js', async original => {
      const actual = await original<typeof import('../accounts/answered.js')>()
      return { ...actual, answered: <T>(path: string, ask: () => Promise<T>): Promise<T> =>
        path === dead ? Promise.reject(actual.noAnswer()) : actual.answered(path, ask) }
    })
    try {
      const { linkClaudeProfile } = await loadModule()
      expect(await linkClaudeProfile(dead, machineId)).toEqual({ error: 'NOT_FOUND' })
      expect(existsSync(join(dataDir, 'claude-profiles.json'))).toBe(false)
    } finally {
      vi.doUnmock('../accounts/answered.js')
    }
  })

  // One on a volume that is gone would hold the accounts service, and every list after it, for as long as the system waits.
  it('listClaudeProfiles leaves out a linked folder that doesn\'t answer, and lists the rest', async () => {
    const [live, dead] = [join(home, 'live'), join(home, 'dead')]
    for (const folder of [live, dead]) mkdirSync(folder)
    writeFileSync(join(dataDir, 'claude-profiles.json'), JSON.stringify([live, dead]), { mode: 0o600 })
    vi.doMock('../accounts/answered.js', async original => {
      const actual = await original<typeof import('../accounts/answered.js')>()
      return { ...actual, answered: <T>(path: string, ask: () => Promise<T>): Promise<T> =>
        path === dead ? Promise.reject(actual.noAnswer()) : actual.answered(path, ask) }
    })
    try {
      const { listClaudeProfiles } = await loadModule()
      const began = performance.now()
      expect((await listClaudeProfiles([], { home, environment: {}, machineId })).map((p) => p.path)).toEqual([home, live])
      expect(performance.now() - began).toBeLessThan(2_000)
    } finally {
      vi.doUnmock('../accounts/answered.js')
    }
  })

  it('profileId is stable, 16 hex and depends on machine, engine and path', async () => {
    const { profileId } = await loadModule()
    const id = profileId('m', 'claude', '/a')
    expect(id).toMatch(/^[0-9a-f]{16}$/)
    expect(profileId('m', 'claude', '/a')).toBe(id)
    expect(new Set([id, profileId('n', 'claude', '/a'), profileId('m', 'codex', '/a'), profileId('m', 'claude', '/b')]).size).toBe(4)
  })
})

// An account's folder is listed by the list alone, as the core takes it (#5896): one an old Desktop's "Add Claude account"
// made and never linked, or one Remove left, is no profile however much it holds.
describe('Desktop-added accounts', () => {
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'claude-profiles-data-'))
    home = realpathSync(mkdtempSync(join(tmpdir(), 'claude-profiles-home-')))
  })
  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
    delete process.env.ADAPTER_DATA_DIR
  })

  it('listClaudeProfiles lists a claude-profiles folder only when it is linked', async () => {
    const { linkClaudeProfile, listClaudeProfiles } = await loadModule()
    const made = join(harnessPath('claude-profiles', home), '2')
    account(made, { displayName: 'Desk' })
    const labels = async () => (await listClaudeProfiles([], { home, environment: {}, machineId })).filter((p) => p.path === made).map((p) => p.label)
    expect(await labels()).toEqual([])
    await linkClaudeProfile(made, machineId)
    expect(await labels()).toEqual(['Claude 2'])
  })
})

describe('profileHome', () => {
  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'claude-profiles-data-'))
    home = realpathSync(mkdtempSync(join(tmpdir(), 'claude-profiles-home-')))
  })
  afterEach(() => {
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
    delete process.env.ADAPTER_DATA_DIR
  })

  it('maps a reported id back to its folder, the default account to default, and an unknown id to null', async () => {
    const { listClaudeProfiles, profileHome, profileId } = await loadModule()
    account(join(home, '.claude-work'), { displayName: 'Work' })
    const options = { home, environment: {} }
    const work = (await listClaudeProfiles([], { ...options, machineId }))[1]
    expect(await profileHome('claude', work.id, machineId, options)).toBe(work.path)
    expect(await profileHome('claude', 'default', machineId, options)).toBe('default')
    expect(await profileHome('claude', profileId(machineId, 'claude', 'default'), machineId, options)).toBe('default')
    expect(await profileHome('codex', profileId(machineId, 'codex', 'default'), machineId, options)).toBe('default')
    expect(await profileHome('claude', 'f'.repeat(16), machineId, options)).toBeNull()
    expect(await profileHome('codex', 'f'.repeat(16), machineId, options)).toBeNull()
    expect(await profileHome('gemini', 'default', machineId, options)).toBeNull()
  })

  it('finds a Codex folder by its id', async () => {
    const { profileHome, profileId } = await loadModule()
    const codex = join(home, '.codex-two')
    mkdirSync(codex)
    writeFileSync(join(codex, 'config.toml'), '')
    const found = await profileHome('codex', profileId(machineId, 'codex', codex), machineId, { home, environment: {} })
    expect(found).toBe(codex)
  })

  it('keeps a symlinked folder as it was given (Claude Code hashes that path), with the id of its real path', async () => {
    const { linkClaudeProfile, listClaudeProfiles, profileHome, profileId } = await loadModule()
    const real = join(home, 'real-claude')
    mkdirSync(real)
    const given = join(home, '.claude-link')
    symlinkSync(real, given)
    const linked = await linkClaudeProfile(given, machineId)
    expect(linked).toMatchObject({ profile: { path: given, id: profileId(machineId, 'claude', real) } })
    const listed = await listClaudeProfiles([], { home, environment: {}, machineId })
    expect(listed.filter((p) => p.path === given)).toHaveLength(1)
    expect(await profileHome('claude', profileId(machineId, 'claude', real), machineId, { home, environment: {} })).toBe(given)
  })

  it('the default Codex home answers as the default account, by the id of its path too', async () => {
    const { profileHome, profileId } = await loadModule()
    const codex = join(home, '.codex')
    mkdirSync(codex)
    writeFileSync(join(codex, 'config.toml'), '')
    expect(await profileHome('codex', profileId(machineId, 'codex', codex), machineId, { home, environment: {} })).toBe('default')
  })

  // Harness's claude-profiles folder is ~/.harness's on macOS and the XDG data root's on a fresh Linux home like this one.
  // Its folders are listed by the list alone (#5896): one an old Desktop made and never linked, or one Remove left, is none.
  it('takes a claudeHome that is a listed profile, and refuses a folder under Harness\'s claude-profiles that is not on the list, the default or any other path', async () => {
    const { claudeHomeListed, linkClaudeProfile } = await loadModule()
    const work = join(home, '.claude-work')
    account(work, { displayName: 'Work' })
    const options = { home, environment: {} }
    const own = harnessPath('claude-profiles', home)
    expect(claudeHomeListed(work, options)).toBe(true)
    const made = join(own, 'new-one')
    account(made, {})
    expect(claudeHomeListed(made, options)).toBe(false)
    await linkClaudeProfile(made, machineId)
    expect(claudeHomeListed(made, options)).toBe(true)
    expect(claudeHomeListed(join(`${own}x`, 'new-one'), options)).toBe(false)
    expect(claudeHomeListed(join(own, '..', '..', 'elsewhere'), options)).toBe(false)
    expect(claudeHomeListed(home, options)).toBe(false)
    expect(claudeHomeListed(join(home, 'not-listed'), options)).toBe(false)
    // As the core asks it: of its own home and environment.
    const before = process.env.CLAUDE_CONFIG_DIR
    process.env.CLAUDE_CONFIG_DIR = work
    try { expect([claudeHomeListed(work), claudeHomeListed(join(home, 'not-listed'))]).toEqual([true, false]) } finally {
      if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR
      else process.env.CLAUDE_CONFIG_DIR = before
    }
  })

  // One on a volume that is gone would hold the core for as long as the system waits for it, whichever home was asked for.
  it('looks at the home asked about alone, never at another linked or found one', async () => {
    const { claudeHomeListed, linkClaudeProfile } = await loadModule()
    const linked = join(home, 'linked'), other = join(home, 'other'), found = join(home, '.claude-found'), inherited = join(home, 'inherited')
    for (const folder of [linked, other, found, inherited]) account(folder, {})
    for (const folder of [linked, other]) await linkClaudeProfile(folder, machineId)
    const options = { home, environment: { CLAUDE_CONFIG_DIR: inherited } }
    for (const [asked, listed] of [[linked, true], [found, true], [inherited, true], [join(home, 'not-listed'), false]] as const) {
      looked.at = []
      expect(claudeHomeListed(asked, options), asked).toBe(listed)
      expect([linked, other, found, inherited].filter((folder) => folder !== asked && looked.at.some((path) => path.startsWith(folder))), asked).toEqual([])
    }
  })

  it('takes no linked or found claudeHome that is gone, holds no Claude files or is the machine\'s own home, nor a link to a listed one', async () => {
    const { claudeHomeListed, linkClaudeProfile } = await loadModule()
    const work = join(home, 'work'), gone = join(home, 'gone'), bare = join(home, '.claude-bare'), self = join(home, 'self'), alias = join(home, 'alias')
    for (const folder of [work, gone]) { account(folder, {}); await linkClaudeProfile(folder, machineId) }
    rmSync(gone, { recursive: true, force: true })
    mkdirSync(bare)
    symlinkSync(home, self, 'junction'); await linkClaudeProfile(self, machineId)
    symlinkSync(work, alias, 'junction')
    for (const refused of [gone, bare, self, alias]) expect(claudeHomeListed(refused, { home, environment: {} }), refused).toBe(false)
    expect(claudeHomeListed(work, { home, environment: {} })).toBe(true)
  })

  // An old Desktop's "Add Claude account" names one, then asks an agent there to `/login`, and Claude Code makes the folder at
  // that `/login`: on System default it would replace System default's sign-in, so a create into one is refused, there or
  // not (#5896). Asked only of a home the list refused, by its text, with no look.
  it('underHarnessProfiles is true for a folder under Harness\'s claude-profiles, there or not', async () => {
    const { underHarnessProfiles } = await loadModule()
    const own = harnessPath('claude-profiles', home), options = { home, environment: {} }
    const [empty, signed, gone, elsewhere, beside] = [join(own, '1'), join(own, '2'), join(own, '4'), join(home, '.claude-x'),
      join(`${own}x`, '1')]
    for (const folder of [empty, elsewhere, beside]) mkdirSync(folder, { recursive: true })
    account(signed, {})
    // Its text starts as one of Harness's folders, and names one beside them.
    const climbing = `${own}${sep}..${sep}x`
    mkdirSync(join(own, '..', 'x'))
    looked.at = []
    for (const unlisted of [empty, signed, gone, `${own}${sep}${sep}5${sep}`]) expect(underHarnessProfiles(unlisted, options), unlisted).toBe(true)
    expect(existsSync(gone)).toBe(false)
    for (const not of [own, elsewhere, beside, climbing]) expect(underHarnessProfiles(not, options), not).toBe(false)
    // Linux's rule may look for Harness's own marker beside it: never at a folder asked about.
    expect(looked.at.filter((path) => path.startsWith(own) || path === elsewhere || path.startsWith(join(own, '..', 'x')))).toEqual([])
  })

  // A Desktop on Windows writes the folder its own way: `/` beside `\`, in other letters (#5896).
  it('on Windows underHarnessProfiles takes Harness\'s folder in any letters and with either separator, and none beside it', async () => {
    host.win32 = true
    try {
      const { underHarnessProfiles } = await loadModule()
      const winHome = 'C:\\Users\\u', options = { home: winHome, environment: {} }
      const own = win32.resolve(harnessPath('claude-profiles', winHome)), below = own.slice(winHome.length + 1)
      expect(underHarnessProfiles(`${winHome.toLowerCase()}/${below.toUpperCase()}/1`, options)).toBe(true)
      expect(underHarnessProfiles(`${winHome}\\${below}\\2`, options)).toBe(true)
      for (const not of [`${winHome}/${below}x/1`, `${winHome}\\.claude-x`, `${winHome}/${below}/../x`]) {
        expect(underHarnessProfiles(not, options), not).toBe(false)
      }
    } finally {
      host.win32 = false
    }
  })

  // A list an older release or a hand wrote may hold what no link takes now.
  it('takes no linked claudeHome that is a file or no absolute path', async () => {
    const { claudeHomeListed } = await loadModule()
    const file = join(home, 'file')
    writeFileSync(file, '')
    writeFileSync(join(dataDir, 'claude-profiles.json'), JSON.stringify([file, 'relative/x']), { mode: 0o600 })
    for (const refused of [file, 'relative/x']) expect(claudeHomeListed(refused, { home, environment: {} }), refused).toBe(false)
  })
})

// The id hashes the folder's real path, so a profile moved with Harness's folder takes its new folder's id; nothing stores
// one (the move rewrites the folders), and Desktop's swarmProfileId computes the same from the folder the daemon reports.
describe('profile ids after Harness\'s folder moves', () => {
  const moved = { env: {}, exists: (path: string) => path === '/h/.local/share/harness', isFile: (path: string) => path === '/h/.local/share/harness/.harness-root' }

  it('a profile in the moved folder takes the id of its new folder', async () => {
    const { profileFor, profileId } = await loadModule()
    const folder = join(harnessPath('claude-profiles', '/h', 'linux', moved), '2')
    expect(folder).toBe('/h/.local/share/harness/claude-profiles/2')
    expect(profileFor('m', folder, folder, '/h').id).toBe(profileId('m', 'claude', folder))
    // swarmProfileId('m', 'claude', '/h/.local/share/harness/claude-profiles/2') in Desktop.
    expect(profileId('m', 'claude', folder)).toBe('872709902d494c68')
  })

  it('the default profile\'s id does not change', async () => {
    const { profileFor } = await loadModule()
    expect(profileFor('m', '/h', '/h', '/h', true).id).toBe('71dc90339553114c')
  })

  it('macOS hashes the real path as before', async () => {
    const { profileFor } = await loadModule()
    const folder = join(harnessPath('claude-profiles', '/Users/h', 'darwin', moved), '2')
    expect(folder).toBe('/Users/h/.harness/claude-profiles/2')
    expect(profileFor('m', folder, folder, '/Users/h').id).toBe('9a02c3def3094fc3')
  })
})
