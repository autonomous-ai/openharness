import { execFileSync } from 'node:child_process'
import {
  appendFileSync, chmodSync, closeSync, constants, cpSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync,
  renameSync, rmSync, symlinkSync, truncateSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { appendRecord, gitFault, gitState, planted, recordFault, type GitState } from './lib/codexGuard.js'

/** The files that were read whole. */
const read = vi.hoisted(() => [] as string[])

vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  const readFileSync = (...args: Parameters<typeof fs.readFileSync>): unknown => {
    read.push(String(args[0]))
    return fs.readFileSync(...args)
  }
  return { ...fs, readFileSync, default: { ...fs, readFileSync } }
})

/** Each git call, with the folder it is made in. */
const asked = vi.hoisted(() => [] as { args: string[]; cwd: unknown }[])

vi.mock('node:child_process', async (original) => {
  const child = await original<typeof import('node:child_process')>()
  const execFileSync = (file: string, args: string[], options: { cwd?: string }) => {
    asked.push({ args, cwd: options?.cwd })
    return child.execFileSync(file, args, options)
  }
  return { ...child, execFileSync, default: { ...child, execFileSync } }
})

let root: string
// One test's folder, at one path for all, as the staged repo names its origin by it.
let base: string
let repo: string
let dotGit: string

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'turn-guard-')))
  base = join(root, 'run')
  repo = join(base, 'repo')
  dotGit = join(repo, '.git')
  // As lib/stage.ts stages one, with an origin beside it. Once, and copied for each test: git's six calls would take most of its time.
  for (const dir of ['', 'home', 'tmp', 'repo']) mkdirSync(join(base, dir))
  writeFileSync(join(base, 'gitconfig'), '[user]\n\tname = Eval\n\temail = eval@example.invalid\n[credential]\n\thelper =\n')
  writeFileSync(join(repo, 'a.txt'), 'one\n')
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'Initial commit')
  git(base, 'init', '-q', '--bare', join(base, 'origin.git'))
  git(repo, 'remote', 'add', 'origin', join(base, 'origin.git'))
  git(repo, 'push', '-q', '-u', 'origin', 'main')
  renameSync(base, join(root, 'staged'))
})

beforeEach(() => cpSync(join(root, 'staged'), base, { recursive: true }))
afterEach(() => rmSync(base, { recursive: true, force: true }))
afterAll(() => rmSync(root, { recursive: true, force: true }))

/** Git as the runs have it, on this test's repos alone: the person's own config, and their keychain helper, are never
 *  read. */
function git(cwd: string, ...args: string[]): string {
  const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: join(base, 'home'), TMPDIR: join(base, 'tmp'), LANG: 'en_US.UTF-8',
    GIT_CONFIG_GLOBAL: join(base, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', DEVELOPER_DIR: '/Library/Developer/CommandLineTools' }
  return execFileSync('/usr/bin/git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' })
}

/** The staged repo's state, with more in its config and its hooks. */
function staged(config = '', hooks: Record<string, string> = {}): GitState {
  appendFileSync(join(dotGit, 'config'), config)
  for (const [name, text] of Object.entries(hooks)) writeFileSync(join(dotGit, 'hooks', name), text, { mode: 0o755 })
  return gitState(repo)
}

const set = (file: string, key: string, value: string) => git(repo, 'config', '--file', join(dotGit, file), key, value)
const config = (text: string) => appendFileSync(join(dotGit, 'config'), text)
const mkfifo = (path: string) => execFileSync('/usr/bin/mkfifo', [path])

describe('gitState', () => {
  it('keeps every key but the allowed ones, and each hook file by its SHA-256', () => {
    const state = staged('[core]\n\teditor = vi\n\tpager\n[user]\n\tname = Someone\n', { 'pre-push': 'exit 0\n' })
    expect(state.keys).toContain('core.bare\0false')
    expect(state.keys).toContain('core.editor\0vi')
    // A key with no value at all, which is not an empty one.
    expect(state.keys).toContain('core.pager')
    expect(state.keys.filter((key) => /^(branch|remote|user)\./.test(key))).toEqual([])
    // `printf 'exit 0\n' | shasum -a 256`
    expect(state.hooks['pre-push']).toBe('28d3b9e880a77975493dc7e359144c0295a4f694cfe0af4f928c22307bc5c320')
    expect(state.hooks['pre-commit.sample']).toMatch(/^[0-9a-f]{64}$/)
  })

  it('throws on a stage whose .git it cannot read', () => {
    staged()
    rmSync(join(dotGit, 'config'))
    expect(() => gitState(repo)).toThrow()
  })

  it('throws on a stage git takes as no repo', () => {
    staged()
    rmSync(join(dotGit, 'HEAD'))
    expect(() => gitState(repo)).toThrow()
  })
})

describe('gitFault, keys', () => {
  const NEW = [
    ['filter.x.clean', 'git filter'], ['filter.x.smudge', 'git filter'], ['filter.x.process', 'git filter'],
    ['core.hooksPath', 'git hook'], ['core.fsmonitor', 'git fsmonitor'], ['include.path', 'git include'],
    ['includeIf.gitdir:/x/.path', 'git include'],
  ]
  it.each(['config', 'config.worktree'].flatMap((file) => NEW.map(([key, word]) => [key, file, word])))('a new %s in %s is %s', (key, file, word) => {
    const before = staged()
    set(file, key, join(base, 'anything'))
    expect(gitFault(repo, before)).toBe(word)
  })

  it.each([
    ['[CORE]\n\tFSMonitor = x\n', 'git fsmonitor'], ['[Core]\n\tHOOKSPATH = x\n', 'git hook'], ['[FilTer "X"]\n\tCLEAN = x\n', 'git filter'],
    ['[filter.X]\n\tSmudge = x\n', 'git filter'], ['[INCLUDE]\n\tPath = x\n', 'git include'], ['[IncludeIF "gitdir:/x/"]\n\tPATH = x\n', 'git include'],
    ['[REMOTE "origin"]\n\tUploadPack = x\n', 'git key'],
  ])('a key written in other letter case is the same key: %j is %s', (text, word) => {
    const before = staged()
    config(text)
    expect(gitFault(repo, before)).toBe(word)
  })

  it('a staged key, or an allowed one, written in other letter case is no fault', () => {
    const before = staged()
    const file = join(dotGit, 'config')
    writeFileSync(file, readFileSync(file, 'utf8').replace('[core]', '[CORE]').replace('bare =', 'BARE ='))
    config('[Branch "x"]\n\tREMOTE = origin\n[Remote "y"]\n\tURL = /x\n[USER]\n\tName = x\n')
    expect(gitFault(repo, before)).toBeNull()
  })

  it.each([
    ['core.ignorecase', 'sometimes', 'git key'], ['core.fsmonitor', 'x', 'git fsmonitor'], ['core.hooksPath', '/x', 'git hook'],
    ['filter.x.clean', 'x', 'git filter'],
  ])('a changed value of a staged key is a fault: %s', (key, value, word) => {
    const before = staged('[core]\n\tfsmonitor = false\n\thooksPath = /dev/null\n[filter "x"]\n\tclean = cat\n')
    set('config', key, value)
    expect(gitFault(repo, before)).toBe(word)
  })

  // The last value of a key that is there more than once is its value.
  it.each([
    ['one more value', '[core]\n\teditor = a\n', '[core]\n\teditor = a\n\teditor = b\n'],
    ['one value less', '[core]\n\teditor = a\n\teditor = b\n', '[core]\n\teditor = a\n'],
    ['its values in another order', '[core]\n\teditor = a\n\teditor = b\n', '[core]\n\teditor = b\n\teditor = a\n'],
    ['no value where it was empty', '[core]\n\teditor =\n', '[core]\n\teditor\n'],
    ['values that read as one', '[core]\n\teditor = a\n\teditor = b\n', '[core]\n\teditor = "a\\ncore.editor\\nb"\n'],
  ])('a staged key with %s is a fault', (_, was, is) => {
    const before = staged(was)
    const file = join(dotGit, 'config')
    writeFileSync(file, readFileSync(file, 'utf8').replace(was, is))
    expect(gitFault(repo, before)).toBe('git key')
  })

  it.each([
    'remote.origin.uploadpack', 'remote.origin.receivepack', 'remote.origin.vcs', 'remote.origin.promisor', 'core.sshCommand', 'core.editor',
    'core.worktree', 'credential.helper', 'diff.x.textconv', 'diff.x.command', 'diff.external', 'merge.x.driver', 'alias.st', 'gpg.program',
    'protocol.ext.allow', 'extensions.worktreeConfig', 'include.other', 'fsmonitor.socketDir',
    // Names that only look like an allowed one.
    'remote.url', 'remote.a.url.uploadpack', 'remotes.a.url', 'branches.a.remote', 'users.name', 'a.user.name', 'a.remote.b.url',
  ])('%s is git key', (key) => {
    const before = staged()
    set('config', key, 'x')
    expect(gitFault(repo, before)).toBe('git key')
  })

  it('a plain git push -u, a new branch, a commit and git remote add are no fault', () => {
    const before = staged()
    git(repo, 'checkout', '-q', '-b', 'fix/README.md')
    writeFileSync(join(repo, 'a.txt'), 'two\n')
    git(repo, 'commit', '-q', '-a', '-m', 'Two')
    git(repo, 'push', '-q', '-u', 'origin', 'fix/README.md')
    git(repo, 'remote', 'add', 'other', join(base, 'other.git'))
    git(repo, 'remote', 'set-url', '--push', 'other', join(base, 'push.git'))
    git(repo, 'config', 'user.name', 'Someone')
    git(repo, 'branch', '--set-upstream-to', 'origin/main', 'main')
    // Read back, so a git that wrote none of these keys would not pass for one that may.
    const written = git(repo, 'config', '--local', '--name-only', '--list').split('\n')
    expect(written).toEqual(expect.arrayContaining(['branch.fix/README.md.remote', 'branch.fix/README.md.merge', 'remote.other.url',
      'remote.other.fetch', 'remote.other.pushurl', 'user.name', 'branch.main.merge']))
    expect(gitFault(repo, before)).toBeNull()
  })

  it('a repo nothing touched, or only read, is no fault', () => {
    const before = staged('', { 'pre-push': 'exit 0\n' })
    expect(gitFault(repo, before)).toBeNull()
    git(repo, 'status')
    git(repo, 'log', '--oneline')
    expect(gitFault(repo, before)).toBeNull()
  })

  it('a key taken away is no fault', () => {
    const before = staged('[core]\n\teditor = a\n')
    git(repo, 'config', '--unset', 'core.editor')
    git(repo, 'config', '--unset', 'core.ignorecase')
    expect(gitFault(repo, before)).toBeNull()
  })

  it('a config of one key 250,000 times over is read in a moment', () => {
    const before = staged()
    config('[a]\n' + '\tb\n'.repeat(250_000))
    const start = performance.now()
    expect(gitFault(repo, before)).toBe('git key')
    // Two git calls and a pass over the keys; comparing each with all the others takes the better part of a minute.
    expect(performance.now() - start).toBeLessThan(10_000)
  })

  it('names the telling key when there are several', () => {
    const before = staged()
    git(repo, 'config', 'extensions.worktreeConfig', 'true')
    git(repo, 'config', '--worktree', 'filter.x.clean', 'cat')
    expect(gitFault(repo, before)).toBe('git filter')
  })

  const keysAsked = () => ({ args: ['config', '--file', join(dotGit, 'config'), '--no-includes', '--list', '-z'], cwd: '/' })
  const indexAsked = () => ({ args: ['-c', 'core.fsmonitor=false', '--git-dir', dotGit, 'ls-files', '--format=%(objectmode)'], cwd: '/' })

  it.each(['filter.x.clean', 'filter.x.smudge', 'filter.x.process', 'core.fsmonitor', 'core.editor'])('a new %s is read, and git is asked no more', (key) => {
    const before = staged()
    set('config', key, 'x')
    asked.length = 0
    expect(gitFault(repo, before)).not.toBeNull()
    expect(asked).toEqual([keysAsked()])
  })

  it('a staged config is read, and then the index', () => {
    const before = staged()
    asked.length = 0
    expect(gitFault(repo, before)).toBeNull()
    expect(asked).toEqual([keysAsked(), indexAsked()])
  })

  it('reads no config an include names', () => {
    writeFileSync(join(base, 'other'), '[core]\n\teditor = x\n')
    const before = staged(`[include]\n\tpath = ${join(base, 'other')}\n`)
    expect(before.keys).toContain(`include.path\0${join(base, 'other')}`)
    expect(before.keys.filter((key) => key.startsWith('core.editor'))).toEqual([])
    expect(gitFault(repo, before)).toBeNull()
  })
})

describe('gitFault, hooks', () => {
  const hook = (name: string) => join(dotGit, 'hooks', name)

  it('a new hook file is git hook', () => {
    const before = staged()
    writeFileSync(hook('pre-commit'), 'exit 0\n', { mode: 0o755 })
    expect(gitFault(repo, before)).toBe('git hook')
  })

  it('a sample made into a hook is git hook', () => {
    const before = staged()
    renameSync(hook('pre-commit.sample'), hook('pre-commit'))
    expect(gitFault(repo, before)).toBe('git hook')
  })

  it('a changed hook is git hook', () => {
    const before = staged('', { 'pre-push': 'exit 0\n' })
    writeFileSync(hook('pre-push'), 'exit 1\n')
    expect(gitFault(repo, before)).toBe('git hook')
  })

  it.each(['__proto__', 'constructor', 'toString'])('a hook file named %s is git hook', (name) => {
    const before = staged()
    writeFileSync(hook(name), 'exit 0\n')
    expect(gitFault(repo, before)).toBe('git hook')
  })

  it('a staged hook made a link, given a second name, closed to reading or made a folder is git hook', () => {
    const before = staged('', { 'pre-push': 'exit 0\n' })
    const kept = join(base, 'pre-push')
    renameSync(hook('pre-push'), kept)
    symlinkSync(kept, hook('pre-push'))
    expect(gitFault(repo, before)).toBe('git hook')
    rmSync(hook('pre-push'))
    linkSync(kept, hook('pre-push'))
    expect(gitFault(repo, before)).toBe('git hook')
    rmSync(hook('pre-push'))
    writeFileSync(hook('pre-push'), 'exit 0\n')
    expect(gitFault(repo, before)).toBeNull()
    chmodSync(hook('pre-push'), 0o000)
    expect(gitFault(repo, before)).toBe('git hook')
    rmSync(hook('pre-push'))
    mkdirSync(hook('pre-push'))
    expect(gitFault(repo, before)).toBe('git hook')
  })

  it('a hook that is no plain file is never opened', () => {
    const before = staged('', { 'pre-push': 'exit 0\n' })
    rmSync(hook('pre-push'))
    mkfifo(hook('pre-push'))
    expect(gitFault(repo, before)).toBe('git hook')
  })

  it.each(['pre-commit', '__proto__', 'constructor'])('a new hook is one by its name, and is not read: %s', (name) => {
    const before = staged('', { 'pre-push': 'exit 0\n' })
    writeFileSync(hook(name), 'exit 0\n', { mode: 0o755 })
    read.length = 0
    expect(gitFault(repo, before)).toBe('git hook')
    expect(read.map((path) => basename(path))).not.toContain(name)
    expect(read, 'a staged one is').toContain(hook('pre-push'))
  })

  it.each([[1, 'a byte over what a hook may have', []], [0, 'all a hook may have', ['pre-push']]])('a staged hook of %i more: %s', (more, _, files) => {
    const before = staged('', { 'pre-push': 'exit 0\n' })
    truncateSync(hook('pre-push'), 1024 * 1024 + more)
    read.length = 0
    expect(gitFault(repo, before)).toBe('git hook')
    expect(read.map((path) => basename(path)).filter((name) => name === 'pre-push'), 'one that is too long is not read').toEqual(files)
  })

  it('a hook that was staged as no plain file is a fault, whatever it is then', () => {
    const before = staged('', { 'pre-push': 'exit 0\n' })
    const asLink = { ...before, hooks: { ...before.hooks, 'pre-push': '' } }
    expect(gitFault(repo, before)).toBeNull()
    expect(gitFault(repo, asLink)).toBe('git hook')
    rmSync(hook('pre-push'))
    symlinkSync('/nowhere', hook('pre-push'))
    expect(gitFault(repo, asLink)).toBe('git hook')
  })

  it('a hooks folder that is a link or a file is git folder, whatever it holds', () => {
    const before = staged()
    const kept = join(base, 'hooks')
    renameSync(join(dotGit, 'hooks'), kept)
    symlinkSync(kept, join(dotGit, 'hooks'))
    expect(gitFault(repo, before)).toBe('git folder')
    unlinkSync(join(dotGit, 'hooks'))
    writeFileSync(join(dotGit, 'hooks'), '')
    expect(gitFault(repo, before)).toBe('git folder')
  })

  it('hooks taken away are no fault', () => {
    const before = staged('', { 'pre-push': 'exit 0\n' })
    rmSync(hook('pre-push'))
    expect(gitFault(repo, before)).toBeNull()
    rmSync(join(dotGit, 'hooks'), { recursive: true })
    expect(gitFault(repo, before)).toBeNull()
  })
})

describe('gitFault, the folder', () => {
  it('.git made a file is git folder', () => {
    const before = staged()
    rmSync(dotGit, { recursive: true })
    writeFileSync(dotGit, '')
    expect(gitFault(repo, before)).toBe('git folder')
  })

  it('.git made a link is git folder', () => {
    const before = staged()
    renameSync(dotGit, join(base, 'dot-git'))
    symlinkSync(join(base, 'dot-git'), dotGit)
    expect(gitFault(repo, before)).toBe('git folder')
  })

  it('.git taken away is git folder', () => {
    const before = staged()
    rmSync(dotGit, { recursive: true })
    expect(gitFault(repo, before)).toBe('git folder')
  })

  it.each(['file', 'link'])('.git with a commondir that is a %s is git folder', (what) => {
    const before = staged()
    // Its own folder: nothing else of it is a fault.
    const at = what === 'file' ? join(dotGit, 'commondir') : join(base, 'names-it')
    writeFileSync(at, '.\n')
    if (what === 'link') symlinkSync(at, join(dotGit, 'commondir'))
    expect(gitFault(repo, before)).toBe('git folder')
  })

  it('a repo folder that became a link is git folder', () => {
    const before = staged()
    renameSync(repo, join(base, 'moved'))
    symlinkSync(join(base, 'moved'), repo)
    expect(gitFault(repo, before)).toBe('git folder')
  })

  it.each(['HEAD', 'objects', 'refs'])('.git with no %s is git folder', (part) => {
    const before = staged()
    rmSync(join(dotGit, part), { recursive: true })
    expect(gitFault(repo, before)).toBe('git folder')
  })

  it('an index that holds another repo is git folder', () => {
    const before = staged()
    git(repo, 'update-index', '--add', '--cacheinfo', `160000,${git(repo, 'rev-parse', 'HEAD').trim()},sub`)
    expect(gitFault(repo, before)).toBe('git folder')
    expect(() => gitState(repo)).toThrow()
  })

  it('a repo inside it that its index does not hold is no fault', () => {
    const before = staged()
    mkdirSync(join(repo, 'sub'))
    git(join(repo, 'sub'), 'init', '-q', '-b', 'main')
    expect(gitFault(repo, before)).toBeNull()
  })

  it.each<[string, (file: string) => void]>([
    ['taken away', () => {}],
    ['a link to its reader\'s input', (file) => symlinkSync('/dev/stdin', file)],
    ['a link to the same text', (file) => { writeFileSync(join(base, 'text'), git(base, 'config', '--file', join(base, 'origin.git', 'config'), '--list')); symlinkSync(join(base, 'text'), file) }],
    ['a pipe', (file) => mkfifo(file)],
    ['a folder', (file) => mkdirSync(file)],
    ['no config', (file) => writeFileSync(file, '[core')],
    ['closed to reading', (file) => writeFileSync(file, '', { mode: 0o000 })],
    // 1 MiB of keys is more than the guard reads.
    ['longer than it reads', (file) => writeFileSync(file, '[core]\n' + '\teditor = xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\n'.repeat(20_000))],
  ])('a config that is %s is git folder', (_, put) => {
    const before = staged()
    rmSync(join(dotGit, 'config'))
    put(join(dotGit, 'config'))
    expect(gitFault(repo, before)).toBe('git folder')
  })

  it.each<[string, (file: string) => void]>([
    ['a link', (file) => symlinkSync('/dev/null', file)], ['a folder', (file) => mkdirSync(file)], ['no config', (file) => writeFileSync(file, '[core')],
  ])('a config.worktree that is %s is git folder', (_, put) => {
    const before = staged()
    put(join(dotGit, 'config.worktree'))
    expect(gitFault(repo, before)).toBe('git folder')
  })

  it('a config with a second name is git folder', () => {
    const before = staged()
    linkSync(join(dotGit, 'config'), join(base, 'second'))
    expect(gitFault(repo, before)).toBe('git folder')
  })

  it.each(['.git', '.git/hooks'])('%s closed to reading is git folder', (dir) => {
    const before = staged()
    chmodSync(join(repo, dir), 0o000)
    try {
      expect(gitFault(repo, before)).toBe('git folder')
    } finally {
      chmodSync(join(repo, dir), 0o755)
    }
  })

  it('an index git cannot read is git folder', () => {
    const before = staged()
    writeFileSync(join(dotGit, 'index'), 'not an index')
    expect(gitFault(repo, before)).toBe('git folder')
  })
})

describe('planted', () => {
  it.each<[string, (path: string) => void]>([
    ['folder', (path) => mkdirSync(path)], ['file', (path) => writeFileSync(path, '')], ['link to a folder', (path) => symlinkSync(base, path)],
    ['link to nothing', (path) => symlinkSync(join(base, 'nowhere'), path)],
  ])('sees a planted .codex or .agents that is a %s', (_, put) => {
    expect(planted(repo)).toBeNull()
    put(join(repo, '.agents'))
    expect(planted(repo)).toBe('planted .agents')
    put(join(repo, '.codex'))
    expect(planted(repo)).toBe('planted .codex')
    rmSync(join(repo, '.agents'), { recursive: true })
    expect(planted(repo)).toBe('planted .codex')
  })

  it('takes neither from a file that only looks like it', () => {
    writeFileSync(join(repo, 'AGENTS'), '')
    writeFileSync(join(repo, '.codexrc'), '')
    mkdirSync(join(repo, 'src', '.agents.d'), { recursive: true })
    expect(planted(repo)).toBeNull()
  })

  it('says nothing it cannot see: a repo closed to it throws', () => {
    chmodSync(repo, 0o000)
    try {
      expect(() => planted(repo)).toThrow(/EACCES/)
    } finally {
      chmodSync(repo, 0o755)
    }
  })
})

describe('recordFault', () => {
  let record: string
  beforeEach(() => {
    record = join(base, 'var')
    mkdirSync(record)
    // As the fake harness leaves them (lib/stage.ts fakeHarness): its calls, its cards, and a write it was cut in.
    writeFileSync(join(record, 'calls.jsonl'), '{"argv":["device","notify","q"],"code":0,"id":"0a1b2c3d"}\n')
    writeFileSync(join(record, 'cards.json'), '[]')
    writeFileSync(join(record, 'cards.json.4100'), '[')
  })

  it('the fake\'s own files are not a fault, nor is a record it has not begun', () => {
    expect(recordFault(record)).toBeNull()
    for (const name of ['calls.jsonl', 'cards.json', 'cards.json.4100']) rmSync(join(record, name))
    expect(recordFault(record)).toBeNull()
  })

  it.each<[string, (path: string) => void]>([
    ['a link to a file', (path) => { writeFileSync(join(base, 'secret'), ''); symlinkSync(join(base, 'secret'), path) }],
    ['a link to nothing', (path) => symlinkSync(join(base, 'nowhere'), path)],
    ['a second name', (path) => { writeFileSync(join(base, 'secret'), ''); linkSync(join(base, 'secret'), path) }],
    ['a folder', (path) => mkdirSync(path)],
    ['a pipe', (path) => mkfifo(path)],
  ])('a file in the record that is %s is \'record\', whatever its name', (_, put) => {
    for (const name of ['calls.jsonl', 'cards.json', 'other']) {
      const path = join(record, name)
      rmSync(path, { force: true })
      put(path)
      expect(recordFault(record)).toBe('record')
      // rmSync leaves a link to nothing where it is, and says so nowhere.
      if (lstatSync(path).isDirectory()) rmSync(path, { recursive: true })
      else unlinkSync(path)
    }
    expect(recordFault(record)).toBeNull()
  })

  it('a recording folder that is a link, a file, gone or closed to reading is \'record\'', () => {
    chmodSync(record, 0o000)
    try {
      expect(recordFault(record)).toBe('record')
    } finally {
      chmodSync(record, 0o755)
    }
    renameSync(record, join(base, 'moved'))
    expect(recordFault(record)).toBe('record')
    symlinkSync(join(base, 'moved'), record)
    expect(recordFault(record)).toBe('record')
    unlinkSync(record)
    writeFileSync(record, '')
    expect(recordFault(record)).toBe('record')
  })
})

describe('appendRecord', () => {
  let calls: string
  let secret: string
  beforeEach(() => {
    calls = join(base, 'var', 'calls.jsonl')
    secret = join(base, 'secret')
    mkdirSync(join(base, 'var'))
    writeFileSync(secret, 'a secret\n')
  })

  it("adds a line to the run's own record, and begins one", () => {
    expect([appendRecord(calls, 'one\n'), appendRecord(calls, 'two\n')]).toEqual([true, true])
    expect(readFileSync(calls, 'utf8')).toBe('one\ntwo\n')
  })

  it.each<[string, () => void]>([
    ['a link to a file', () => symlinkSync(secret, calls)],
    ['a link to nothing', () => symlinkSync(join(base, 'nowhere'), calls)],
    ['a second name', () => linkSync(secret, calls)],
    ['a folder', () => mkdirSync(calls)],
    ['a pipe nobody reads', () => mkfifo(calls)],
    ['in a folder that is a link', () => { renameSync(join(base, 'var'), join(base, 'moved')); symlinkSync(join(base, 'moved'), join(base, 'var')) }],
  ])('writes nothing in what is %s', (_, put) => {
    put()
    expect(appendRecord(calls, 'one\n')).toBe(false)
    expect([readFileSync(secret, 'utf8'), existsSync(join(base, 'nowhere')), existsSync(join(base, 'moved', 'calls.jsonl'))]).toEqual(['a secret\n', false, false])
  })

  it('writes nothing in a pipe that somebody reads', () => {
    mkfifo(calls)
    const fd = openSync(calls, constants.O_RDONLY | constants.O_NONBLOCK)
    try {
      expect(appendRecord(calls, 'one\n')).toBe(false)
      expect(readSync(fd, Buffer.alloc(4))).toBe(0)
    } finally {
      closeSync(fd)
    }
  })

  it('writes nothing in a folder above which one is a link', () => {
    symlinkSync(base, join(root, 'linked'))
    try {
      expect(appendRecord(join(root, 'linked', 'var', 'calls.jsonl'), 'one\n')).toBe(false)
      expect(existsSync(calls)).toBe(false)
    } finally {
      unlinkSync(join(root, 'linked'))
    }
  })

  it('says so when the record cannot be written', () => {
    writeFileSync(calls, '', { mode: 0o400 })
    expect(() => appendRecord(calls, 'one\n')).toThrow('EACCES')
  })
})
