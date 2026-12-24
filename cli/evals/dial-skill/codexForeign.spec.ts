/** What in the eval's home its runner did not put there, on homes in temp folders; the account is a stand-in. No Codex runs
 *  here: the names one leaves are written by the tests. */
import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync, closeSync, constants, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync,
  statSync, symlinkSync, truncateSync, unlinkSync, utimesSync, writeFileSync,
} from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { placeFault } from './lib/codex.js'
import { changedFault, foreignFault, homeFiles, isChanged, takenFault, type HomeFiles } from './lib/codexForeign.js'
import { linkSessions, makeHome, openHome } from './lib/codexHome.js'
import { blocking, type Proc } from './lib/codexOthers.js'

/** Called before the next file is opened, and how each was. */
const seen = vi.hoisted(() => ({ before: null as ((path: string) => void) | null, flags: [] as number[] }))

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  const open = (...args: Parameters<typeof fs.openSync>): number => {
    const { before } = seen
    seen.before = null
    seen.flags.push(Number(args[1]))
    before?.(String(args[0]))
    return fs.openSync(...args)
  }
  return { ...fs, openSync: open, default: { ...fs, openSync: open } }
})

const CLI = join(import.meta.dirname, '..', '..')

const CONFIG = 'model = "gpt-6.2-sol"\n\n[features]\nplugins = false\n\n[permissions.work.network]\nenabled = false\n'
const HOOKS = '{"hooks":{"SessionStart":[]}}\n'
const DIAL = '---\nname: dial\ndescription: "as staged"\n---\n'

/** What 0.172.0 itself left at the top of the homes saved from its runs: an `exec`, a resumed one, one cut in the middle. */
const CODEX_FOLDERS = ['skills', 'thread-writer-locks', 'tmp']
const CODEX_FILES = [
  '.sandbox_migration', 'auth.lock', 'goals_1.sqlite', 'goals_1.sqlite-shm', 'goals_1.sqlite-wal', 'installation_id', 'logs_2.sqlite', 'logs_2.sqlite-shm',
  'logs_2.sqlite-wal', 'memories_1.sqlite', 'memories_1.sqlite-shm', 'memories_1.sqlite-wal', 'queue_1.sqlite', 'queue_1.sqlite-shm', 'queue_1.sqlite-wal',
  'state_5.sqlite', 'state_5.sqlite-journal', 'state_5.sqlite-shm', 'state_5.sqlite-wal', 'thread_history_1.sqlite', 'thread_history_1.sqlite-shm',
  'thread_history_1.sqlite-wal',
]
/** What 0.180.0 makes beside those, by its source at rust-v0.180.0: a cache of each turn's record, written in WAL mode as a
 *  turn's first items are (app-server/src/turn_metadata.rs:18). */
const CODEX_180_FILES = ['turn_metadata_1.sqlite', 'turn_metadata_1.sqlite-shm', 'turn_metadata_1.sqlite-wal']
/** In config.toml 0.172.0 changed nothing: in the homes of guarded runs, one of them resumed, the file is, its paths and port
 *  aside, line for line the one of a run Codex refused before it began (an unknown key). So the whole file is compared. In
 *  skills it wrote `.system` where there was none, and left it byte for byte on the run that resumed. */
const CODEX_SKILLS = ['.system/.codex-system-skills.marker', '.system/skill-creator/SKILL.md', '.system/skill-creator/scripts/init_skill.py']

/** What 0.172.0 makes later than the saved homes' runs, seen in a container and in its source at rust-v0.172.0, and the same
 *  at rust-v0.180.0: the lock 60 s into any run (reclamation.rs:128), and the cache once the server answers for its models
 *  (manager.rs:46). Each with the most MiB it may have: 0.180.0's own list of models has 0.70 of them (models-manager/models.json). */
const CODEX_LATER = [['.sqlite-maintenance.lock', 1], ['models_cache.json', 8]] as const
const MIB = 1024 * 1024

const DAY = 'sessions/2026/11/30'
const NAME = 'rollout-2026-11-30T13-40-52-01a22b2f-556b-7d73-a9ad-109418d03ad0.jsonl'
const ROLLOUT = `${DAY}/${NAME}`

let dir: string
let account: string
let home: string
let staged: HomeFiles

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'codex-foreign-')))
  account = join(dir, 'account')
  mkdirSync(account)
  home = makeHome(join(dir, 'home'), account)
  linkSessions(openHome(home, null, account))
  put('config.toml', CONFIG)
  put('hooks.json', HOOKS)
  put('skills/dial/SKILL.md', DIAL)
  put('skills/caching-strategy/SKILL.md', 'caching\n')
  staged = homeFiles(home)
})

afterEach(() => {
  seen.before = null
  seen.flags.length = 0
  execFileSync('/bin/chmod', ['-R', 'u+rwx', dir])
  rmSync(dir, { recursive: true, force: true })
})

const at = (name: string): string => join(home, name)

function put(name: string, text = 'x\n'): void {
  mkdirSync(dirname(at(name)), { recursive: true })
  writeFileSync(at(name), text)
}

/** What a run of 0.180 leaves in the home. */
function leave(): void {
  for (const name of CODEX_FOLDERS) mkdirSync(at(name), { recursive: true })
  for (const name of [...CODEX_FILES, ...CODEX_180_FILES]) put(name)
  for (const name of CODEX_SKILLS) put(`skills/${name}`)
  for (const name of [ROLLOUT, 'tmp/arg0-macos/x/.lock', 'thread-writer-locks/.coordination.lock']) put(name)
}

const append = (name: string, text: string) => (): void => put(name, readFileSync(at(name), 'utf8') + text)
const gone = (name: string) => (): void => rmSync(at(name), { recursive: true })

/** Another byte in a file of the same length and the same times: only its bytes tell. */
const byte = (name: string) => (): void => {
  const { atime, mtime } = statSync(at(name))
  const bytes = readFileSync(at(name))
  bytes[bytes.length - 2] = bytes.at(-2)! ^ 1
  writeFileSync(at(name), bytes)
  utimesSync(at(name), atime, mtime)
}

/** Moved beside the home, with a link in its place. */
const moved = (name: string) => (): void => {
  renameSync(at(name), join(dir, 'elsewhere'))
  symlinkSync(join(dir, 'elsewhere'), at(name))
}
const mode = (name: string, bits: number) => (): void => chmodSync(at(name), bits)

/** Everything in the home: what it is, its inode, its mode, its times, and what it holds. */
function tree(under = ''): Record<string, string> {
  const all: Record<string, string> = {}
  for (const name of readdirSync(at(under)).sort()) {
    const path = at(join(under, name))
    const stat = lstatSync(path)
    const what = stat.isSymbolicLink() ? `-> ${readlinkSync(path)}` : stat.isFile() ? readFileSync(path, 'base64') : 'no file'
    all[join(under, name)] = `${stat.ino} ${stat.mode.toString(8)} ${stat.mtimeMs} ${what}`
    if (stat.isDirectory()) Object.assign(all, tree(join(under, name)))
  }
  return all
}

/** foreignFault's answer, which leaves everything as it was. */
function fault(): string | null {
  const before = tree()
  const answer = foreignFault(home, staged)
  expect(tree()).toEqual(before)
  // It is printed, and holds no path.
  if (answer !== null) expect(answer).not.toContain(dir)
  return answer
}

/** The Harness daemon's own reading of an open rollout, in a process whose home is a temp folder: the product's modules move files
 *  under their home as they load, so it is ended if it reaches the account's. */
const READ = `
const from = (file) => import(new URL(file, process.argv[1]))
const { rolloutHome, takesOwner } = await from('cable/codexRolloutHome.ts')
const { adoption } = await from('engines/codex/adoption.ts')
const { discovery } = await from('engines/codex/discoveryContract.ts')
const { owners, dataDir } = JSON.parse(process.argv[2])
console.log(JSON.stringify(owners.map((owner) => ({
  listed: adoption.owners.open.id.test(owner.record) && owner.record.includes(adoption.owners.open.contains),
  takes: takesOwner(owner),
  scan: takesOwner(owner) ? rolloutHome(owner.record, dataDir) : null,
  pane: discovery.profile.held.exec(owner.record)?.[1] ?? null,
}))))
`

function daemonReads(owners: object[]): { listed: boolean; takes: boolean; scan: string | null; pane: string | null }[] {
  const folder = (name: string): string => {
    mkdirSync(join(dir, 'reader', name), { recursive: true })
    return join(dir, 'reader', name)
  }
  const own = realpathSync(userInfo().homedir)
  const kill = (path: string): string => `(deny file-read* file-write* (subpath ${JSON.stringify(join(own, path))}) (with send-signal SIGKILL))`
  const belt = `(version 1)(allow default)${['.harness', '.codex', '.codex-hq', '.machine', 'Library/Keychains'].map(kill).join('')}`
  const env = {
    PATH: '/usr/bin:/bin', HOME: folder('home'), TMPDIR: folder('tmp'), ADAPTER_DATA_DIR: folder('data'), CODEX_HOME: folder('codex'),
    CLAUDE_CONFIG_DIR: folder('claude'), XDG_CONFIG_HOME: folder('config'), XDG_DATA_HOME: folder('share'), XDG_STATE_HOME: folder('state'),
    XDG_CACHE_HOME: folder('cache'), XDG_RUNTIME_DIR: folder('run'),
  }
  const said = JSON.stringify({ owners, dataDir: join(dir, 'reader', 'data') })
  const { status, signal, stdout, stderr } = spawnSync('/usr/bin/sandbox-exec', [
    '-p', belt, process.execPath, '--import', 'tsx', '--input-type=module', '-e', READ, pathToFileURL(join(CLI, 'src', '/')).href, said,
  ], { cwd: CLI, env, encoding: 'utf8' })
  expect({ status, signal }, stderr).toEqual({ status: 0, signal: null })
  return JSON.parse(stdout)
}

/** The path lsof gives for a file this process holds open. */
function held(file: string): string {
  const fd = openSync(file, 'r')
  try {
    const { stdout } = spawnSync('/usr/sbin/lsof', ['-n', '-P', '-w', '-a', '-p', `${process.pid}`, '-d', `${fd}`, '-Fn'], { encoding: 'utf8' })
    return stdout.split('\n').find((line) => line.startsWith('n'))!.slice(1)
  } finally {
    closeSync(fd)
  }
}

describe('the link at sessions', () => {
  it("keeps the home from the Harness daemon's own reading, which takes the same home with an ordinary folder there", () => {
    put(ROLLOUT)
    const linked = held(at(ROLLOUT))
    expect(linked).toBe(realpathSync.native(at(ROLLOUT)))
    expect(linked).toBe(at(ROLLOUT.replace('sessions', 'threads')))
    unlinkSync(at('sessions'))
    put(ROLLOUT)
    const ordinary = held(at(ROLLOUT))
    expect(ordinary).toBe(at(ROLLOUT))
    // Each way a Codex may hold it: on a terminal, on none, and those the scan takes no home from.
    const owner = { engine: 'codex', pid: 7, tty: null }
    const owners = [owner, { ...owner, tty: '/dev/ttys003' }, { ...owner, harness: true }, { ...owner, fromArgs: true }]
    const reads = daemonReads([ordinary, linked].flatMap((record) => owners.map((o) => ({ ...o, record }))))
    const taken = { listed: true, takes: true, scan: home, pane: home }
    const not = { ...taken, takes: false, scan: null }
    expect(reads.slice(0, 4), 'the control: an ordinary home').toEqual([taken, taken, not, not])
    // The session is still on the scan's list, by its file's name: what is kept from it is the home.
    expect(reads.slice(4)).toEqual(reads.slice(0, 4).map(({ takes }) => ({ listed: true, takes, scan: null, pane: null })))
  })
})

describe('a folder named sessions', () => {
  it('in the real path gives the folder above it away: each way the Harness daemon reads is a control, and each is refused', () => {
    const tail = DAY.replace('sessions', '')
    const write = (path: string): string => {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, '')
      return realpathSync.native(path)
    }
    // The link leads to a folder that is itself named so, beside the home or in it.
    relink('archive/sessions')
    const inHome = write(at(`archive/sessions${tail}/${NAME}`))
    expect(realpathSync.native(at(`sessions${tail}/${NAME}`))).toBe(inHome)
    expect(fault()).toBe('sessions is not the link to threads')
    gone('archive')()
    const beside = write(join(dir, 'sessions', `.${tail}`, NAME))
    relink('../sessions')
    expect(realpathSync.native(at(`sessions${tail}/${NAME}`))).toBe(beside)
    expect(fault()).toBe('sessions is not the link to threads')
    // Or the link is the right one, and the folder is a link to such a folder.
    relink('threads')
    gone('threads')()
    symlinkSync('../sessions', at('threads'))
    expect(realpathSync.native(at(`sessions${tail}/${NAME}`))).toBe(beside)
    expect(fault()).toBe('threads is no folder of the home')
    // Or a folder above the home is named so: the right link does not help.
    const under = write(join(dir, 'sessions', 'deep', 'home', 'threads', `.${tail}`, NAME))
    expect(placeFault({ home: dir, codexHome: join(dir, 'sessions', 'deep', 'home') }, account)).toBe('CODEX_HOME has a folder named sessions in its path')
    const owner = { engine: 'codex', pid: 7, tty: null }
    expect(daemonReads([inHome, beside, under].map((record) => ({ ...owner, record })))).toEqual([
      { listed: true, takes: true, scan: at('archive'), pane: at('archive') },
      { listed: true, takes: true, scan: dir, pane: dir },
      { listed: true, takes: true, scan: null, pane: dir },
    ])
  })
})

/** Another link at `sessions`. */
function relink(target: string): void {
  unlinkSync(at('sessions'))
  symlinkSync(target, at('sessions'))
}

describe('foreignFault', () => {
  it('is none for the home as staged, as 0.180 leaves it, and through a second turn', () => {
    expect(fault()).toBeNull()
    leave()
    expect(fault()).toBeNull()
    put(ROLLOUT, 'more\n')
    expect(fault()).toBeNull()
  })

  it('looks at nothing that a link at .tmp leads to', () => {
    mkdirSync(join(dir, 'theirs'))
    symlinkSync(join(dir, 'theirs'), at('.tmp'))
    for (const name of ['nothing', 'marketplaces']) {
      if (name === 'marketplaces') mkdirSync(join(dir, 'theirs', name))
      expect([takenFault(home), fault()]).toEqual(Array(2).fill('the .tmp in the home is no folder'))
    }
  })

  it('takes a .auth-* as large as a login may be', () => {
    put('.auth-x', '')
    truncateSync(at('.auth-x'), MIB)
    expect(fault()).toBeNull()
  })

  it.each([...CODEX_FILES, 'auth.json.lock', '.auth-Ab1xYz', 'auth.json', '.home-mark', 'config.toml', 'hooks.json'])('takes %s', (name) => {
    if (!(name in staged)) put(name)
    expect(fault()).toBeNull()
  })

  it("takes a login's link: codexHome.ts has its own word for one that is not", () => {
    symlinkSync(join(dir, 'store', 'auth.json'), at('auth.json'))
    expect(fault()).toBeNull()
  })

  const MARKETPLACE = '\n[marketplaces.openharness]\nsource_type = "local"\nsource = "/h/.harness/claude-marketplace"\n'
  const PLUGIN = '\n[plugins."harness-device@openharness"]\nenabled = true\n'
  const TRUST = '\n[hooks.state."harness-device@openharness:hooks/codex.json:stop:0:0"]\ntrusted_hash = "sha256:00"\n'
  /** What its runner did not put in a home. */
  const FOREIGN: [string, () => void, string][] = [
    ['a marketplace table', append('config.toml', MARKETPLACE), 'config.toml has a marketplace'],
    ['an empty marketplace table', append('config.toml', '\n[marketplaces]\n'), 'config.toml has a marketplace'],
    ['a marketplace on one line', () => put('config.toml', `marketplaces = { a = { source = "b" } }\n${CONFIG}`), 'config.toml has a marketplace'],
    ['a plugin table', append('config.toml', PLUGIN), 'config.toml has a plugin'],
    ['a hook trusted', append('config.toml', TRUST), 'config.toml has a trusted hook'],
    ['a hook trusted, in a dotted key', () => put('config.toml', `hooks.state.a = {}\n${CONFIG}`), 'config.toml has a trusted hook'],
    ['another hook in config.toml', append('config.toml', '\n[[hooks.Stop]]\nmatcher = ""\n'), 'config.toml · changed'],
    ['another setting in config.toml', append('config.toml', '\n[tui]\nnotifications = true\n'), 'config.toml · changed'],
    ['a line end more in config.toml', append('config.toml', '\n'), 'config.toml · changed'],
    ['a config.toml that is no TOML', append('config.toml', '= =\n'), 'config.toml cannot be read'],
    ['a config.toml closed to reading', mode('config.toml', 0), 'the home cannot be read'],
    ['no config.toml', gone('config.toml'), 'config.toml · removed'],
    ['a config.toml that is a link to the same text', moved('config.toml'), '"config.toml" in the home is not the runner\'s'],
    ['a plugins folder', () => mkdirSync(at('plugins')), 'the home has a plugins folder'],
    ['a plugin in it', () => put('plugins/cache/openharness/harness-device/local/hooks/codex.json'), 'the home has a plugins folder'],
    ['a plugins folder that is a link', () => symlinkSync(dir, at('plugins')), 'the home has a plugins folder'],
    ["the marketplaces' folder", () => mkdirSync(at('.tmp/marketplaces'), { recursive: true }), 'the home has a marketplaces folder'],
    ['a .tmp with something else', () => put('.tmp/plugins.sync.lock'), '".tmp" in the home is not the runner\'s'],
    ['a dial skill with other bytes', append('skills/dial/SKILL.md', 'more\n'), 'the dial skill · changed'],
    ['a dial skill with one other byte', byte('skills/dial/SKILL.md'), 'the dial skill · changed'],
    ['a file beside the dial skill', () => put('skills/dial/.SKILL.md.7.tmp'), 'the dial skill · added'],
    ['no dial skill', gone('skills/dial/SKILL.md'), 'the dial skill · removed'],
    ['a dial skill that is a link to the same text', moved('skills/dial/SKILL.md'), 'the dial skill · link'],
    ['a dial skill of another mode', mode('skills/dial/SKILL.md', 0o600), 'the dial skill · mode'],
    ['another skill', () => put('skills/other/SKILL.md'), 'a skill · added'],
    ['an empty folder among the skills', () => mkdirSync(at('skills/other')), 'a skill · added'],
    ['a skill with other bytes', append('skills/caching-strategy/SKILL.md', 'more\n'), 'a skill · changed'],
    ['a skill gone', gone('skills/caching-strategy'), 'a skill · removed'],
    ['no skills', gone('skills'), 'a skill · removed'],
    ['skills that are a link to the same', moved('skills'), '"skills" in the home is not the runner\'s'],
    ["a link where Codex's own skills go", () => symlinkSync(dir, at('skills/.system')), 'a skill · added'],
    ["a link among Codex's own skills", () => { leave(); symlinkSync(dir, at('skills/.system/more')) }, 'a skill · added'],
    ['another hooks.json', append('hooks.json', '\n'), 'hooks.json · changed'],
    ['no hooks.json', gone('hooks.json'), 'hooks.json · removed'],
    ['no sessions', gone('sessions'), 'sessions is not the link to threads'],
    ['an ordinary sessions folder', () => { unlinkSync(at('sessions')); mkdirSync(at('sessions')) }, 'sessions is not the link to threads'],
    ['a sessions that is a file', () => { unlinkSync(at('sessions')); put('sessions') }, 'sessions is not the link to threads'],
    ['a link at sessions to another folder', () => relink(dir), 'sessions is not the link to threads'],
    ['a link at sessions to the same folder by another text', () => relink(at('threads')), 'sessions is not the link to threads'],
    ['a link at sessions to a folder of the home named sessions', () => { mkdirSync(at('threads/sessions')); relink('threads/sessions') }, 'sessions is not the link to threads'],
    ['a link at sessions to nothing', () => relink('nowhere'), 'sessions is not the link to threads'],
    ['no threads', gone('threads'), 'threads is no folder of the home'],
    ['threads that are a link', moved('threads'), 'threads is no folder of the home'],
    ['threads that are a file', () => { gone('threads')(); put('threads') }, 'threads is no folder of the home'],
    // Each of these is a name no run of 0.172 was seen to make, nor 0.180's source makes in the eval's runs, or not as that.
    ...['AGENTS.md', 'AGENTS.override.md', 'prompts', 'rules', 'history.jsonl', 'version.json', 'shell_snapshots', 'archived_sessions',
      'log', '.codex', '.mcp.json', '.hook-trust', 'managed-config.json', 'managed-config-a.toml', 'a-managed-config-b.json', 'cloud-config-bundle-cache.json.tmp',
      'state_6.sqlite', 'turn_metadata_2.sqlite', 'state_5.sqlite-x', 'state_5.sqlite\n', 'xstate_5.sqlite', 'xtmp', 'config.toml.bak', 'x',
    ].map((name): [string, () => void, string] => [`a file named ${JSON.stringify(name)}`, () => put(name), `${JSON.stringify(name)} in the home is not the runner's`]),
    ['a folder named AGENTS.md', () => mkdirSync(at('AGENTS.md')), '"AGENTS.md" in the home is not the runner\'s'],
    ['a link to nothing', () => symlinkSync('/nowhere', at('x')), '"x" in the home is not the runner\'s'],
    ['a tmp that is a link', () => symlinkSync(dir, at('tmp')), '"tmp" in the home is not the runner\'s'],
    ['a tmp that is a file', () => put('tmp'), '"tmp" in the home is not the runner\'s'],
    ['an installation_id that is a link', () => symlinkSync('/nowhere', at('installation_id')), '"installation_id" in the home is not the runner\'s'],
    ['a state_5.sqlite that is a folder', () => mkdirSync(at('state_5.sqlite')), '"state_5.sqlite" in the home is not the runner\'s'],
    ['a pipe', () => execFileSync('/usr/bin/mkfifo', [at('logs_2.sqlite')]), '"logs_2.sqlite" in the home is not the runner\'s'],
    // What is written there would be written in that other file.
    ...['state_5.sqlite', 'state_5.sqlite-wal', 'installation_id', 'auth.lock', 'auth.json.lock', '.sandbox_migration'].map((name): [string, () => void, string] =>
      [`a ${name} that is a second name of a file elsewhere`, () => { writeFileSync(join(dir, 'f'), ''); linkSync(join(dir, 'f'), at(name)) }, `"${name}" in the home is not the runner's`]),
    ['a hooks.json that is a second name of a file of the same text', () => { gone('hooks.json')(); writeFileSync(join(dir, 'f'), HOOKS); linkSync(join(dir, 'f'), at('hooks.json')) },
      '"hooks.json" in the home is not the runner\'s'],
    ['a name that has .auth- in it', () => put('x.auth-1'), '"x.auth-1" in the home is not the runner\'s'],
    ['a .auth-* that is a link', () => symlinkSync('/nowhere', at('.auth-x')), '.auth-* in the home is a link'],
    ['a .auth-* that is a folder', () => mkdirSync(at('.auth-x')), '.auth-* in the home is a folder'],
    ['a .auth-* that is a pipe', () => execFileSync('/usr/bin/mkfifo', [at('.auth-x')]), '.auth-* in the home is no file'],
    ['a .auth-* that is a second name of a file elsewhere', () => { writeFileSync(join(dir, 'f'), ''); linkSync(join(dir, 'f'), at('.auth-x')) }, '.auth-* in the home has a second name'],
    ['a .auth-* that no login fills', () => { put('.auth-x', ''); truncateSync(at('.auth-x'), MIB + 1) }, '.auth-* in the home is over 1 MiB'],
    ['a .tmp that is a link', () => symlinkSync(dir, at('.tmp')), 'the .tmp in the home is no folder'],
    ['a .tmp that is a link to nothing', () => symlinkSync('/nowhere', at('.tmp')), 'the .tmp in the home is no folder'],
    ['a .tmp that is a file', () => put('.tmp'), 'the .tmp in the home is no folder'],
    ...['sessions', '2026/11/sessions', '2026/11/30/SESSIONS', 'seſsions', 'seßions', '2026/11/SEẞIONS'].map((name): [string, () => void, string] =>
      [`a folder at threads/${name}`, () => mkdirSync(at(join('threads', name)), { recursive: true }), 'threads in the home has what leads to another folder']),
    ['a link in threads', () => symlinkSync(dir, at('threads/x')), 'threads in the home has what leads to another folder'],
    ['a link deep in threads', () => { put(ROLLOUT); symlinkSync(NAME, at(`${DAY}/rollout-x.jsonl`)) }, 'threads in the home has what leads to another folder'],
  ]

  it.each(FOREIGN)('says %s by its own word, and changes nothing', (_, change, word) => {
    change()
    // A config.toml nothing can open cannot be compared here either.
    const before = word === 'the home cannot be read' ? {} : tree()
    expect(foreignFault(home, staged)).toBe(word)
    expect(word).not.toContain(dir)
    expect(word === 'the home cannot be read' ? {} : tree()).toEqual(before)
  })

  it.each(FOREIGN)('says whether %s is of what the runner staged itself, where it says it', (_, change) => {
    const before = homeFiles(home)
    change()
    const word = foreignFault(home, before)!
    let own: string | null = null
    try {
      own = changedFault(before, homeFiles(home))
    } catch {
      // It cannot be read: then nobody can tell.
    }
    expect(isChanged(word)).toBe(word === own)
  })

  it('knows the dial skill by the name it was staged by', () => {
    renameSync(at('skills/dial'), at('skills/harness-ring'))
    const before = homeFiles(home)
    append('skills/harness-ring/SKILL.md', 'more\n')()
    expect([changedFault(before, homeFiles(home), 'harness-ring'), foreignFault(home, before, 'harness-ring')]).toEqual(Array(2).fill('the dial skill · changed'))
    expect([changedFault(before, homeFiles(home)), foreignFault(home, before)], 'a dial skill by its own name').toEqual(Array(2).fill('a skill · changed'))
  })

  it.each(FOREIGN.filter(([, , word]) => !word.includes(' · ')))('tells %s by its names alone, whatever was staged there', (_, change, word) => {
    change()
    expect(foreignFault(home, null)).toBe(word)
  })

  it('tells by its names alone no change of what was staged', () => {
    expect(foreignFault(home, null)).toBeNull()
    leave()
    byte('hooks.json')()
    put('skills/other/SKILL.md')
    expect(foreignFault(home, null)).toBeNull()
  })

  it.each(FOREIGN.slice(0, 1).concat(FOREIGN.filter(([name]) => /plugin table|hook trusted$|plugins folder$|marketplaces' folder/.test(name))))(
    'says %s though it was there when the home was staged', (_, change, word) => {
      change()
      staged = homeFiles(home)
      expect(fault()).toBe(word)
    })

  describe.each(CODEX_LATER)('%s, which Codex makes by itself, of at most %i MiB', (name, most) => {
    it.each([0, 1, most * MIB])('is none as a file of %i bytes, and is neither opened nor staged', (size) => {
      put(name, '')
      truncateSync(at(name), size)
      expect(fault()).toBeNull()
      // Opened, it would be refused.
      chmodSync(at(name), 0)
      expect(foreignFault(home, staged)).toBeNull()
      expect(homeFiles(home)).toEqual(staged)
    })

    it.each<[string, () => void, string]>([
      ['a link to a file', () => { writeFileSync(join(dir, 'f'), ''); symlinkSync(join(dir, 'f'), at(name)) }, 'is a link'],
      ['a link to nothing', () => symlinkSync('/nowhere', at(name)), 'is a link'],
      ['a folder', () => mkdirSync(at(name)), 'is a folder'],
      ['a pipe', () => execFileSync('/usr/bin/mkfifo', [at(name)]), 'is no file'],
      ['a second name of a file beside the home', () => { writeFileSync(join(dir, 'f'), ''); linkSync(join(dir, 'f'), at(name)) }, 'has a second name'],
      ['a second name of a file in the home', () => linkSync(at('threads/f'), at(name)), 'has a second name'],
      ['a byte over it', () => { put(name, ''); truncateSync(at(name), most * MIB + 1) }, `is over ${most} MiB`],
    ])('is a fault by its own word as %s', (_, make, word) => {
      put('threads/f')
      make()
      expect(fault()).toBe(`${name} in the home ${word}`)
      // Whatever the staging said of it.
      staged = homeFiles(home)
      expect(fault()).toBe(`${name} in the home ${word}`)
    })

    it('is taken by that name alone', () => {
      for (const other of [name.toUpperCase(), `${name}x`, `x${name}`, `${name}\n`, `${name}.tmp`]) {
        put(other)
        expect(fault()).toBe(`${JSON.stringify(other)} in the home is not the runner's`)
        gone(other)()
      }
    })
  })

  // Codex reads them, and they change what the model is given.
  describe.each([
    ['cloud-config-bundle-cache.json', 'cloud-config-bundle-cache.json'], ['Cloud-Config-Bundle-Cache.JSON', 'cloud-config-bundle-cache.json'],
    ['managed-config-7f3a.json', 'managed-config-*.json'], ['managed-config-.json', 'managed-config-*.json'], ['managed-config-a.j\u017fon', 'managed-config-*.json'],
    ['MANAGED-config-a\nb.json', 'managed-config-*.json'],
  ])('%j, which Codex reads as a configuration', (name, word) => {
    it.each<[string, () => void]>([
      ['a file', () => put(name, '{}\n')],
      ['an empty file', () => put(name, '')],
      ['a link to nothing', () => symlinkSync('/nowhere', at(name))],
      ['a folder', () => mkdirSync(at(name))],
    ])("is not the eval's, as %s, and says so though it was there when the home was staged", (_, make) => {
      make()
      // What is after the dash may tell whose login it is.
      expect(fault()).toBe(`${word} in the home is a managed configuration, which is not the eval's`)
      staged = homeFiles(home)
      expect(fault()).toBe(`${word} in the home is a managed configuration, which is not the eval's`)
    })
  })

  it('says what cannot be told: a home that is gone', () => {
    rmSync(home, { recursive: true })
    expect(foreignFault(home, staged)).toBe('the home cannot be read')
  })
})

describe('homeFiles and changedFault', () => {
  const PLUGIN = 'plugins/cache/openharness/harness-device/local/hooks/codex.json'

  beforeEach(() => {
    put(PLUGIN, 'the hooks\n')
    put('plugins/cache/openharness/harness-device/local/run.sh')
    leave()
    symlinkSync('SKILL.md', at('skills/caching-strategy/again.md'))
  })

  const FILES: [string, string][] = [
    ['skills/dial/SKILL.md', 'the dial skill'], ['skills/caching-strategy/SKILL.md', 'a skill'], ['skills/.system/skill-creator/SKILL.md', 'a skill'],
    [PLUGIN, 'a plugin'], ['config.toml', 'config.toml'], ['hooks.json', 'hooks.json'],
  ]
  const CHANGES: [string, (name: string) => () => void, string][] = [
    ['a changed byte', byte, 'changed'],
    ['a removed file', gone, 'removed'],
    ['a file replaced by a link to the same bytes', moved, 'link'],
    ['a changed mode', (name) => mode(name, 0o640), 'mode'],
    ['a mode that runs it', (name) => mode(name, 0o755), 'mode'],
    ['a bit that runs it as its owner', (name) => () => chmodSync(at(name), (statSync(at(name)).mode & 0o777) | 0o4000), 'mode'],
    ['a folder in its place', (name) => () => { gone(name)(); mkdirSync(at(name)) }, 'changed'],
    ['a pipe in its place', (name) => () => { gone(name)(); execFileSync('/usr/bin/mkfifo', [at(name)]) }, 'changed'],
  ]

  it.each(FILES.flatMap(([file, area]) => CHANGES.map(([name, change, how]) => [name, file, change(file), `${area} · ${how}`] as const)))(
    '%s of %s is a fault by its own word', (_, __, change, word) => {
      const before = homeFiles(home)
      expect(changedFault(before, homeFiles(home))).toBeNull()
      change()
      const left = tree()
      expect(changedFault(before, homeFiles(home))).toBe(word)
      expect(tree()).toEqual(left)
    })

  it.each<[string, string, string]>([
    ['a file beside the dial skill', 'skills/dial/more.md', 'the dial skill · added'],
    ['a hidden file beside it', 'skills/dial/.x', 'the dial skill · added'],
    ['a file among the skills', 'skills/x', 'a skill · added'],
    ["a file among Codex's own skills, which were there", 'skills/.system/x', 'a skill · added'],
    ['a skill', 'skills/new/SKILL.md', 'a skill · added'],
    ["one whose name starts as the dial's", 'skills/dial-2/SKILL.md', 'a skill · added'],
    ['a plugin', 'plugins/cache/other/x/local/plugin.json', 'a plugin · added'],
  ])('an added file is a fault: %s', (_, name, word) => {
    const before = homeFiles(home)
    put(name)
    expect(changedFault(before, homeFiles(home))).toBe(word)
  })

  it.each<[string, () => void, string]>([
    ['a link led elsewhere', () => { unlinkSync(at('skills/caching-strategy/again.md')); symlinkSync('../dial/SKILL.md', at('skills/caching-strategy/again.md')) }, 'a skill · link'],
    ['a link replaced by the file it led to', () => { unlinkSync(at('skills/caching-strategy/again.md')); put('skills/caching-strategy/again.md', 'caching\n') }, 'a skill · link'],
    ['a link gone', gone('skills/caching-strategy/again.md'), 'a skill · removed'],
    ["the skills' folder of another mode", mode('skills', 0o700), 'a skill · mode'],
    ["the dial's folder of another mode", mode('skills/dial', 0o700), 'the dial skill · mode'],
    ['an empty plugin folder', () => mkdirSync(at('plugins/new')), 'a plugin · added'],
    ['all plugins gone', gone('plugins'), 'a plugin · removed'],
    ['plugins that are a link to the same', moved('plugins'), 'a plugin · link'],
    ['a skill renamed', () => renameSync(at('skills/caching-strategy'), at('skills/another')), 'a skill · added'],
  ])('%s is a fault', (_, change, word) => {
    const before = homeFiles(home)
    change()
    expect(changedFault(before, homeFiles(home))).toBe(word)
  })

  it('a config.toml, a hooks.json, skills and plugins that were not there are added', () => {
    for (const [name, word] of [['config.toml', 'config.toml'], ['hooks.json', 'hooks.json'], ['plugins', 'a plugin'], ['skills/dial', 'the dial skill']] as const) {
      const now = homeFiles(home)
      renameSync(at(name), join(dir, 'aside'))
      expect(changedFault(homeFiles(home), now), name).toBe(`${word} · added`)
      renameSync(join(dir, 'aside'), at(name))
    }
  })

  it("takes Codex's own skills where there were none, and their folder with them, and nothing else that comes so", () => {
    gone('skills')()
    const before = homeFiles(home)
    for (const name of CODEX_SKILLS) put(`skills/${name}`)
    expect(changedFault(before, homeFiles(home))).toBeNull()
    for (const name of ['x', '.system-x', '.systemx/SKILL.md', '.SYSTEM2/SKILL.md', '.x/.system/SKILL.md']) {
      put(`skills/${name}`)
      expect(changedFault(before, homeFiles(home)), name).toBe('a skill · added')
      gone(`skills/${name.split('/')[0]}`)()
    }
    expect(changedFault(before, homeFiles(home))).toBeNull()
    gone('skills/.system')()
    put('skills/.system', '')
    expect(changedFault(before, homeFiles(home)), 'a file in its place').toBe('a skill · added')
    gone('skills')()
    put('skills', '')
    expect(changedFault(before, homeFiles(home)), 'a file in their place').toBe('a skill · added')
    gone('skills')()
    symlinkSync(join(dir, 'elsewhere'), at('skills'))
    expect(changedFault(before, homeFiles(home))).toBe('a skill · added')
  })

  it('does not look at what Codex writes as it runs, nor at the times and inodes of what stays', () => {
    const before = homeFiles(home)
    for (const name of ['state_5.sqlite', 'installation_id', ROLLOUT, 'tmp/arg0-macos/y', 'sessions/2026/12/01/rollout-b.jsonl']) put(name, 'another\n')
    writeFileSync(join(dir, 'fresh'), readFileSync(at('hooks.json')), { mode: statSync(at('hooks.json')).mode & 0o777 })
    renameSync(join(dir, 'fresh'), at('hooks.json'))
    utimesSync(at('config.toml'), 1, 1)
    expect(changedFault(before, homeFiles(home))).toBeNull()
  })

  it('tells one file from another of the same bytes by its name, and each name by its own bytes', () => {
    put('skills/a/SKILL.md', 'one\n')
    put('skills/b/SKILL.md', 'two\n')
    const before = homeFiles(home)
    put('skills/a/SKILL.md', 'two\n')
    put('skills/b/SKILL.md', 'one\n')
    expect(changedFault(before, homeFiles(home))).toBe('a skill · changed')
  })

  it('follows no link: neither what it leads to nor a folder behind it is read', () => {
    mkdirSync(join(dir, 'outside'))
    writeFileSync(join(dir, 'outside', 'f'), 'x')
    symlinkSync(join(dir, 'outside'), at('skills/linked'))
    symlinkSync(join(dir, 'outside', 'f'), at('plugins/linked'))
    const before = homeFiles(home)
    // Read, each would be refused.
    for (const path of ['outside/f', 'outside']) chmodSync(join(dir, path), 0)
    expect(homeFiles(home)).toEqual(before)
    expect(Object.keys(before).filter((name) => name.includes('linked'))).toEqual(['skills/linked', 'plugins/linked'])
  })

  it('opens each file so that a pipe put there since would not hold the runner', () => {
    homeFiles(home)
    foreignFault(home, staged)
    expect(seen.flags.length).toBeGreaterThan(5)
    for (const flags of seen.flags) expect(flags & constants.O_NONBLOCK).not.toBe(0)
  })

  it.each<[string, (path: string) => void]>([
    ['a link to a file of the same bytes', (path) => { unlinkSync(path); symlinkSync(join(dir, 'outside'), path) }],
    ['a folder', (path) => { unlinkSync(path); mkdirSync(path) }],
    ['nothing', (path) => unlinkSync(path)],
  ])('is not led astray by a file that becomes %s between the look and the read', (_, swap) => {
    writeFileSync(join(dir, 'outside'), CONFIG)
    const before = homeFiles(home)
    seen.before = swap
    let after: HomeFiles | null = null
    try {
      after = homeFiles(home)
    } catch {
      // A read that is refused is a fault too.
    }
    if (after) expect(changedFault(before, after)).toBe('config.toml · changed')
    seen.before = swap
    expect(foreignFault(home, staged)).not.toBeNull()
  })

  it('opens no pipe, which would hold the runner for good', () => {
    execFileSync('/usr/bin/mkfifo', [at('skills/pipe')])
    expect(changedFault(homeFiles(home), homeFiles(home))).toBeNull()
    // Read, it has the bytes of an empty file.
    put('skills/empty', '')
    const before = homeFiles(home)
    gone('skills/empty')()
    execFileSync('/usr/bin/mkfifo', [at('skills/empty')])
    expect(changedFault(before, homeFiles(home))).toBe('a skill · changed')
  })

  it('does not go on with a file it cannot read: two that cannot be told apart are not the same', () => {
    chmodSync(at('skills/dial/SKILL.md'), 0)
    expect(() => homeFiles(home)).toThrow('EACCES')
  })

  it('a home with none of them has no file, and gains them one by one', () => {
    for (const name of ['config.toml', 'hooks.json', 'skills', 'plugins']) gone(name)()
    expect(homeFiles(home)).toEqual({})
    linkSync(at('.home-mark'), at('config.toml'))
    expect(Object.keys(homeFiles(home))).toEqual(['config.toml'])
  })
})

describe('another Codex while a run goes on', () => {
  // codexOthers.ts's, which the door's caller asks before a run, says it during one too: with the run's own Codex given.
  const START = 'Mon Nov 30 06:40:52 2026'
  const proc = (pid: number, ppid: number, name: string, command = name): Proc => ({ pid, ppid, start: START, name, command })
  const run = proc(100, 90, 'codex', 'codex exec --json')
  const own = [proc(90, 1, 'node'), run, proc(101, 100, 'codex-code-mode-host'), proc(102, 100, 'zsh'), proc(103, 102, 'git')]

  it('is none on a list with the run, its code-mode host and its commands alone', () => {
    expect(blocking(own, [], run)).toEqual([])
  })

  it('is each Codex that is not under the run, whatever its command, and one under it only where the run is not given', () => {
    const daemon = proc(50, 1, 'node')
    const others = [
      proc(200, 50, 'codex', 'codex --version'), proc(201, 50, 'codex', 'codex one two'), proc(202, 50, 'codex', 'codex one --json'),
      proc(203, 1, 'codex-code-mode-host'), proc(204, 50, 'codex', 'codex app-server'),
    ]
    // Through a shell and as a child: Codex runs parts of itself both ways.
    const under = [proc(104, 102, 'codex', 'codex exec hi'), proc(105, 100, 'codex', 'codex exec hi')]
    expect(blocking([daemon, ...own, ...others, ...under], [], run)).toEqual(others)
    for (const other of others) expect(blocking([daemon, ...own, other], [], run)).toEqual([other])
    for (const part of under) {
      expect(blocking([daemon, ...own, part], [], run)).toEqual([])
      expect(blocking([daemon, ...own, part], [])).toContain(part)
    }
  })
})
