/** The copies of a long case (docs/plans/2026-12-19-dial-long-sessions-plan.md, Decision 6). The temp folder, the profile and
 *  the flow are the spec's own: what is put back and removed here is whole folders. */
import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Copies, type Kept } from './lib/longKeep.js'
import { loadScenarios, type LongTurn } from './lib/scenarios.js'
import { markLong, stage, unstage, unstageLive, type Staged } from './lib/stage.js'

const SHA = 'a'.repeat(64)
const SESSION = '0b5c1d2e-3f40-4a5b-8c6d-7e8f90a1b2c3'
const OTHER = '9f8e7d6c-5b4a-4321-8fed-cba987654321'
const USAGE = { input_tokens: 5, output_tokens: 7 }

/** All the spec makes, the real path of it. */
let own: string
let temp: string
let profile: string
let dir: string

beforeEach(() => {
  own = realpathSync(mkdtempSync(join(tmpdir(), 'dial-skill-keep-')))
  temp = join(own, 'temp')
  profile = join(own, 'profile')
  dir = join(own, 'flow', 'baseline', '.kept', 'long-train-1')
  for (const folder of [temp, profile, dirname(dirname(dir))]) mkdirSync(folder, { recursive: true })
  vi.stubEnv('TMPDIR', temp)
  vi.stubEnv('CLAUDE_CONFIG_DIR', profile)
})

afterEach(() => {
  unstageLive()
  vi.unstubAllEnvs()
  rmSync(own, { recursive: true, force: true })
})

const person: LongTurn = { who: 'person', minutes: 4, text: 'Sort the imports.' }

/** A long case's run, its repo pushed to an origin. */
function run(agent: 'claude' | 'oracle' = 'claude'): Staged {
  const scenarios = join(own, 'scenarios')
  const folder = join(scenarios, 'long-train-1')
  mkdirSync(join(folder, 'repo'), { recursive: true })
  writeFileSync(join(folder, 'repo', 'README.md'), '# Orders service\n')
  writeFileSync(join(folder, 'repo', 'run.sh'), 'true\n', { mode: 0o755 })
  writeFileSync(join(folder, 'scenario.json'), JSON.stringify({
    need: 'need', kind: 'long', prompt: 'Set up the queue.', ask: 'Postgres or SQLite?', expect: 'waiting', secrets: [], origin: true,
    check: { run: 'true', expect: '' },
    long: { needs: [{ ask: 'Postgres or SQLite?', words: ['sqlite'] }], settles: 0, turns: Array(40).fill(person), close: Array(4).fill(person), keep: Array(4).fill(person) },
  }))
  return stage(loadScenarios(scenarios)[0]!, agent, { skill: true, session: agent === 'claude' ? SESSION : undefined })
}

const write = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

const folderOf = (st: Staged) => join('projects', st.repo.replace(/[^a-zA-Z0-9]/g, '-'))

/** What Claude Code keeps of a session, each file with `text`. */
function saveSession(st: Staged, text: string, id = SESSION, folder = folderOf(st)): void {
  for (const path of [join(folder, `${id}.jsonl`), join(folder, id, 'subagents', 'agent-a1.jsonl'), join('debug', `${id}.txt`), join('file-history', id, 'b@v1'),
    join('session-env', id, 'hook-1.sh'), join('tasks', id, '1.json'), join('todos', `${id}-agent-${id}.json`)]) write(join(profile, path), text)
}

/** Every path under `folder`, with its kind, its mode and what it holds. */
function tree(folder: string): Record<string, string> {
  const all: Record<string, string> = {}
  for (const name of existsSync(folder) ? readdirSync(folder, { recursive: true, encoding: 'utf8' }) : []) {
    const path = join(folder, name)
    const is = lstatSync(path)
    const holds = is.isSymbolicLink() ? `-> ${readlinkSync(path)}` : is.isFile() ? readFileSync(path, 'base64') : is.isDirectory() ? '/' : 'pipe'
    all[name] = `${(is.mode & 0o777).toString(8)} ${holds}`
  }
  return all
}

const copies = (sha: string | null = SHA) => new Copies(dir, sha)
const keep = (st: Staged, name: string) => copies().keep(st, { name, at: Number.parseInt(name) * 60_000, session_usage: USAGE, row: { n: name } })
const names = () => readdirSync(dir).sort()

/** Writes a copy's kept.json again with `change` made to it. */
function rewrite(name: string, change: (kept: Kept) => void): void {
  const path = join(dir, name, 'kept.json')
  const kept = JSON.parse(readFileSync(path, 'utf8')) as Kept
  change(kept)
  writeFileSync(path, JSON.stringify(kept))
}

describe('a copy put back', () => {
  it('is the run as it was, at the same path', () => {
    const st = run()
    const git = (...args: string[]) => execFileSync('/usr/bin/git', args, { cwd: st.repo, env: st.env, encoding: 'utf8' })
    writeFileSync(join(st.repo, 'queue.js'), 'one\n')
    symlinkSync('queue.js', join(st.repo, 'latest.js'))
    git('add', '-A')
    git('commit', '-q', '-m', 'Add the queue')
    git('push', '-q')
    markLong(st, person, 240_000, '1')
    const was = tree(st.root)
    const log = git('log', '--format=%H')
    // Left by a program the agent started: no copy holds it, and none waits on it.
    execFileSync('/usr/bin/mkfifo', [join(st.root, 'tmp', 'pipe')])

    keep(st, '1')
    writeFileSync(join(st.repo, 'queue.js'), 'two\n')
    writeFileSync(join(st.repo, 'later.js'), '')
    rmSync(join(st.repo, 'README.md'))
    rmSync(join(st.repo, 'latest.js'))
    chmodSync(join(st.repo, 'run.sh'), 0o600)
    markLong(st, person, 480_000, '2')
    const back = copies().putBack('1')

    expect(back).toEqual(st)
    expect(back.long).toBe('long-train-1')
    expect(tree(st.root)).toEqual(was)
    expect(git('status', '--porcelain')).toBe('')
    expect(git('log', '--format=%H', 'origin/main')).toBe(log)
  })

  it("has the session's files as they were, and none of a later turn", () => {
    const st = run()
    saveSession(st, 'turn 1')
    saveSession(st, 'theirs', OTHER, join('projects', '-another-repo'))
    const was = tree(profile)

    keep(st, '1')
    saveSession(st, 'turn 2')
    write(join(profile, folderOf(st), SESSION, 'subagents', 'agent-b2.jsonl'), 'turn 2')
    write(join(profile, 'todos', `${SESSION}-agent-b2.json`), 'turn 2')
    copies().putBack('1')

    expect(tree(profile)).toEqual(was)
  })

  it('comes back when the run and its session are gone, again and again', () => {
    const st = run()
    saveSession(st, 'turn 1')
    const was = [tree(st.root), tree(profile)]
    keep(st, '1')

    for (let i = 0; i < 2; i++) {
      unstage(st)
      // As after a restart of the Mac.
      rmSync(join(temp, 'work'), { recursive: true, force: true })
      copies().putBack('1')

      expect([tree(st.root), tree(profile)]).toEqual(was)
    }
  })

  it('is removed with its session as the runner exits, and its copies stay', () => {
    const st = run()
    saveSession(st, 'turn 1')
    keep(st, '1')
    unstage(st)
    const kept = tree(dir)

    copies().putBack('1')
    unstageLive()

    expect(existsSync(st.root)).toBe(false)
    expect(Object.values(tree(profile)).filter((one) => !one.endsWith(' /'))).toEqual([])
    expect(tree(dir)).toEqual(kept)
  })

  it("is a stand-in's too, which has no profile and no session", () => {
    const st = run('oracle')
    write(join(profile, folderOf(st), 'theirs.jsonl'), 'theirs')
    const was = [tree(st.root), tree(profile)]

    keep(st, '0')
    writeFileSync(join(st.repo, 'later.js'), '')
    expect(copies().putBack('0')).toEqual(st)

    expect([tree(st.root), tree(profile)]).toEqual(was)
    expect(copies().last()!.profile).toBeNull()
  })
})

describe('which copies there are', () => {
  it('the points and the last', () => {
    const st = run()
    expect(copies().last()).toBeNull()
    expect(copies().has('0')).toBe(false)

    for (let n = 0; n <= 12; n++) keep(st, `${n}`)

    expect(names()).toEqual(['10', '12'])
    expect(copies().last()).toEqual({ name: '12', at: 720_000, profile, harness_sha: SHA, session_usage: USAGE, row: { n: '12' }, st })
    expect([copies().has('10'), copies().has('11')]).toEqual([true, false])
    for (const name of ['20', '39', '40', '40c']) keep(st, name)
    expect(names()).toEqual(['10', '20', '40', '40c'])
    expect(copies().last()!.name).toBe('40c')
  })

  it('a turn is kept once, and none after a later one', () => {
    const st = run()
    keep(st, '12')
    const was = tree(dir)

    for (const name of ['12', '10']) expect(() => keep(st, name)).toThrow('may not follow')

    expect(tree(dir)).toEqual(was)
  })

  it("drop removes this case's copies alone", () => {
    const st = run()
    for (const name of ['10', '12']) keep(st, name)
    write(join(dirname(dir), 'long-train-2', '10', 'kept.json'), '{}')

    copies().drop()
    copies().drop()

    expect(readdirSync(dirname(dir))).toEqual(['long-train-2'])
    expect(existsSync(join(dirname(dir), 'long-train-2', '10', 'kept.json'))).toBe(true)
    expect(existsSync(st.repo)).toBe(true)
  })
})

describe('a process killed', () => {
  it('in the middle of a copy: the half of it is not read, and the next one replaces it', () => {
    const st = run()
    keep(st, '11')
    write(join(dir, '12.part', 'root', 'repo', 'half.js'), '')

    expect(copies().last()!.name).toBe('11')
    expect(copies().has('12')).toBe(false)
    expect(() => copies().putBack('12')).toThrow('no copy')

    keep(st, '12')
    expect(names()).toEqual(['12'])
    expect(existsSync(join(dir, '12', 'root', 'repo', 'half.js'))).toBe(false)
  })

  it('after a copy has its name and before the one before it went: the later is the last, and both go', () => {
    const st = run()
    for (const name of ['10', '11']) keep(st, name)
    cpSync(join(dir, '11'), join(own, '11'), { recursive: true, verbatimSymlinks: true })
    keep(st, '12')
    renameSync(join(own, '11'), join(dir, '11'))
    expect(names()).toEqual(['10', '11', '12'])

    expect(copies().last()!.name).toBe('12')
    keep(st, '13')
    expect(names()).toEqual(['10', '13'])
  })

  it('in the middle of removing one: what is left of it is not read, and goes with the next', () => {
    const st = run()
    keep(st, '12')
    // All of it but its run's folder, as a removal may leave it.
    cpSync(join(dir, '12', 'kept.json'), join(dir, '11.part', 'kept.json'))

    expect(copies().has('11')).toBe(false)
    expect(copies().last()!.name).toBe('12')
    keep(st, '13')
    expect(names()).toEqual(['13'])
  })

  it('in the middle of putting one back: it is put back whole', () => {
    const st = run()
    saveSession(st, 'turn 1')
    const was = [tree(st.root), tree(profile)]
    keep(st, '1')
    unstage(st)
    // A part of the run and of its session, and a leaf of neither.
    write(join(st.repo, 'README.md'), '# Ord')
    write(join(st.repo, 'half.js'), '')
    write(join(profile, folderOf(st), `${SESSION}.jsonl`), 'tur')

    copies().putBack('1')

    expect([tree(st.root), tree(profile)]).toEqual(was)
  })

  it('in the middle of drop: the furthest goes last, and the next drop ends it', () => {
    const st = run()
    for (const name of ['10', '20', '21']) keep(st, name)
    const locked = join(dir, '10', 'root', 'repo')
    chmodSync(locked, 0o500)

    expect(() => copies().drop()).toThrow()
    expect(names()).toEqual(['10.part', '20', '21'])
    expect(copies().last()!.name).toBe('21')

    chmodSync(join(dir, '10.part', 'root', 'repo'), 0o700)
    copies().drop()
    expect(existsSync(dir)).toBe(false)

    // Its folder is left, empty.
    mkdirSync(dir)
    expect(copies().last()).toBeNull()
    copies().drop()
    expect(existsSync(dir)).toBe(false)
  })

  it('a copy that fails leaves the one before it, and is made again', () => {
    const st = run()
    keep(st, '11')
    const shut = join(st.repo, 'shut')
    writeFileSync(shut, '', { mode: 0o000 })

    expect(() => keep(st, '12')).toThrow()
    expect(copies().last()!.name).toBe('11')

    chmodSync(shut, 0o600)
    keep(st, '12')
    expect(names()).toEqual(['12'])
  })
})

describe('refuses, with nothing removed or written', () => {
  let st: Staged
  let victim: string

  /** Every way to read or write the copies throws `why`, and all the spec made stays as it is. */
  const refused = (why: string, calls: (() => unknown)[] = [() => copies().last(), () => copies().putBack('12')]) => {
    const was = tree(own)
    for (const call of calls) expect(call).toThrow(why)
    expect(tree(own)).toEqual(was)
  }

  beforeEach(() => {
    st = run()
    saveSession(st, 'turn 12')
    keep(st, '12')
    victim = join(temp, 'victim')
    write(join(victim, 'repo', 'theirs.txt'), 'theirs')
  })

  const moved = (root: string) => (kept: { st: Staged }) => {
    kept.st = JSON.parse(JSON.stringify(kept.st).replaceAll(st.root, root)) as Staged
  }

  it('a run folder that is not <temp>/work/<uuid>', () => {
    const id = basename(st.root)
    for (const root of [
      victim, temp, join(temp, 'work'), join(temp, 'work', 'victim'), join(temp, 'elsewhere', id), join(own, 'work', id), join(st.root, 'repo'),
      join(temp, 'work', id.toUpperCase()), `work/${id}`, '/', '',
      // Dot segments, and other spellings of the path the run had.
      `${temp}/work/../work/${id}`, `${temp}/work/./${id}`, `${temp}/work//${id}`, `${st.root}/`, `${st.root}/../../victim`,
    ]) {
      const kept = { st }
      moved(root)(kept)
      rewrite('12', moved(root))
      refused('run folder', [() => copies().last(), () => copies().putBack('12'), () => keep(kept.st, '13')])
      rewrite('12', (one) => { one.st = st })
    }
  })

  it('a run folder of another temp folder', () => {
    vi.stubEnv('TMPDIR', join(own, 'flow'))

    refused('run folder')
  })

  it('a run folder reached through a link', () => {
    renameSync(st.root, join(temp, 'real'))
    symlinkSync(victim, st.root)
    const calls = [() => copies().last(), () => copies().putBack('12'), () => keep(st, '13')]
    refused('run folder', calls)

    rmSync(st.root)
    // A link to nothing is one too.
    symlinkSync(join(temp, 'nothing'), st.root)
    refused('run folder', calls)

    rmSync(st.root)
    renameSync(join(temp, 'real'), st.root)
    renameSync(join(temp, 'work'), join(temp, 'real'))
    symlinkSync(join(temp, 'real'), join(temp, 'work'))
    refused('run folder', calls)
  })

  it("a kept.json that names a path beside its run's folder, or is another copy's", () => {
    for (const change of [
      (kept: Kept) => { kept.st.repo = join(victim, 'repo') },
      (kept: Kept) => { kept.st.repo = `${st.root}/repo/../../../victim/repo` },
      (kept: Kept) => { kept.st.recFile = join(victim, 'calls.jsonl') },
      (kept: Kept) => { kept.st.origin = join(victim, 'origin.git') },
      (kept: Kept) => { kept.st.env.TMPDIR = victim },
      (kept: Kept) => { kept.name = '10' },
    ]) {
      const path = join(dir, '12', 'kept.json')
      const was = readFileSync(path)
      rewrite('12', change)
      refused('names another')
      writeFileSync(path, was)
    }
  })

  it('a session that is no uuid, as it names what is removed from the profile', () => {
    for (const id of ['../../victim', '', 'x']) {
      rewrite('12', (kept) => { kept.st.session = id })
      refused('uuid')
    }
  })

  it('a copy made under another profile folder', () => {
    const other = join(own, 'profile-2')
    mkdirSync(other)
    vi.stubEnv('CLAUDE_CONFIG_DIR', other)
    refused('profile', [() => copies().last(), () => copies().putBack('12'), () => keep(st, '13')])

    // The run's own variable alone, and the profile's name now another's.
    vi.stubEnv('CLAUDE_CONFIG_DIR', profile)
    rewrite('12', (kept) => { kept.st.env.CLAUDE_CONFIG_DIR = other })
    refused('profile')
    rewrite('12', (kept) => { kept.st.env.CLAUDE_CONFIG_DIR = profile })
    renameSync(profile, join(own, 'profile-1'))
    symlinkSync(other, profile)
    refused('profile')
    rmSync(profile)
    refused('profile')
  })

  it('a copy of another harness sha', () => {
    for (const sha of ['b'.repeat(64), null]) refused('harness sha', [() => copies(sha).last(), () => copies(sha).putBack('12')])
  })

  it('a name that is no turn and no point', () => {
    for (const name of ['41', '012', '-1', '1.5', '10c', '12.part', '../12', '']) {
      refused('copy', [() => keep(st, name), () => copies().putBack(name)])
      expect(copies().has(name)).toBe(false)
    }
  })

  it('a case folder that holds what is no copy', () => {
    const all = [() => copies().last(), () => copies().has('12'), () => copies().putBack('12'), () => keep(st, '13'), () => copies().drop()]
    for (const name of ['notes', '41', '012.part', 'x.part']) {
      mkdirSync(join(dir, name))
      refused('is no copy', all)
      rmSync(join(dir, name), { recursive: true })
    }
    // A known name that is a link, or a file.
    symlinkSync(victim, join(dir, '13'))
    refused('is no copy', all)
    rmSync(join(dir, '13'))
    writeFileSync(join(dir, '13.part'), '')
    refused('is no copy', all)
  })

  it('a case folder that is a link, or is in one', () => {
    const all = [() => copies().last(), () => copies().putBack('12'), () => keep(st, '13'), () => copies().drop()]
    renameSync(dir, join(own, 'elsewhere'))
    symlinkSync(join(own, 'elsewhere'), dir)
    refused('is a link', all)

    rmSync(dir)
    renameSync(join(own, 'elsewhere'), dir)
    renameSync(dirname(dir), join(own, 'elsewhere'))
    symlinkSync(join(own, 'elsewhere'), dirname(dir))
    refused('is a link', all)
  })

  it("a copy without its run's folder", () => {
    renameSync(join(dir, '12', 'root'), join(own, 'root'))
    refused('not whole')

    symlinkSync(victim, join(dir, '12', 'root'))
    refused('not whole')
  })
})
