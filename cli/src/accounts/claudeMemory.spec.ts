import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { joinMemory, MEMORY_LIMITS } from './claudeMemory.js'

const PROJECT = '-Users-person-work-app'
let root = '', source = '', home = '', other = ''
let logged: string[] = []
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'claude-memory-'))
  source = join(root, 'person', '.claude')
  home = join(root, 'claude-profiles', '1')
  other = join(root, 'claude-profiles', '2')
  for (const folder of [source, home, other]) mkdirSync(folder, { recursive: true })
  logged = []
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...line) => { logged.push(line.map(String).join(' ')) })
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

const memoryOf = (folder: string, project = PROJECT): string => join(folder, 'projects', project, 'memory')
const put = (folder: string, name: string, text: string, project = PROJECT): void => {
  mkdirSync(memoryOf(folder, project), { recursive: true })
  writeFileSync(join(memoryOf(folder, project), name), text)
}
const read = (folder: string, name: string, project = PROJECT): string => readFileSync(join(memoryOf(folder, project), name), 'utf8')
const names = (folder: string, project = PROJECT): string[] => readdirSync(memoryOf(folder, project)).sort()
/** Every file of System default's memory as it is, to show that a join only adds. */
const snapshot = (): Record<string, string> => Object.fromEntries(names(source).map((name) => [name, read(source, name)]))
const isLink = (path: string): boolean => lstatSync(path).isSymbolicLink()
const leadsToSource = (project = PROJECT): boolean => realpathSync(memoryOf(home, project)) === realpathSync(memoryOf(source, project))

describe("an added account's memory", () => {
  it('is System default\'s, by a link, for each project that has one there', async () => {
    put(source, 'MEMORY.md', '- [User](user.md) — who they are\n')
    put(source, 'user.md', 'the person\n')
    put(source, 'notes.md', 'other project\n', '-Users-person-other')
    expect(await joinMemory({ home, source, number: 1 })).toEqual({ linked: 2, joined: 0, left: 0 })
    expect(isLink(memoryOf(home))).toBe(true)
    expect(leadsToSource()).toBe(true)
    expect(read(home, 'user.md')).toBe('the person\n')
    expect(read(home, 'notes.md', '-Users-person-other')).toBe('other project\n')
    // What an agent on the account learns is System default's at once, and so the next account's and System default's own.
    writeFileSync(join(memoryOf(home), 'learned.md'), 'learned on the account\n')
    expect(read(source, 'learned.md')).toBe('learned on the account\n')
  })

  it('changes nothing the next time, and says nothing', async () => {
    put(source, 'user.md', 'the person\n')
    await joinMemory({ home, source, number: 1 })
    logged = []
    expect(await joinMemory({ home, source, number: 1 })).toEqual({ linked: 0, joined: 0, left: 0 })
    expect(logged).toEqual([])
  })

  it('stays System default\'s for every account at once, and after a switch back', async () => {
    put(source, 'user.md', 'the person\n')
    await joinMemory({ home, source, number: 1 })
    await joinMemory({ home: other, source, number: 2 })
    writeFileSync(join(memoryOf(other), 'from-two.md'), 'two\n')
    expect(read(home, 'from-two.md')).toBe('two\n')
    expect(read(source, 'from-two.md')).toBe('two\n')
  })

  it('is no folder Harness makes for a project that has no memory anywhere', async () => {
    mkdirSync(join(source, 'projects', PROJECT), { recursive: true })
    expect(await joinMemory({ home, source, number: 1 })).toEqual({ linked: 0, joined: 0, left: 0 })
    expect(existsSync(memoryOf(source))).toBe(false)
    expect(existsSync(memoryOf(home))).toBe(false)
  })

  it('is nothing for a person with no projects at all', async () => {
    rmSync(source, { recursive: true })
    expect(await joinMemory({ home, source, number: 1 })).toEqual({ linked: 0, joined: 0, left: 0 })
  })
})

describe('memory an account already holds (switched before this, or a project first used there)', () => {
  it('joins System default\'s, which only gains: nothing there is changed, renamed or deleted', async () => {
    put(source, 'MEMORY.md', '- [User](user.md) — who they are\n- [Style](style.md) — how they like it\n')
    put(source, 'user.md', 'the person\n')
    put(source, 'style.md', 'short\n')
    const before = snapshot()
    put(home, 'MEMORY.md', '- [User](user.md) — who they are\n- [Release](release.md) — the window\n')
    put(home, 'user.md', 'the person\n')
    put(home, 'style.md', 'long\n')
    put(home, 'release.md', '07:00-16:00\n')

    expect(await joinMemory({ home, source, number: 3 })).toEqual({ linked: 1, joined: 1, left: 0 })
    const after = snapshot()
    // Each file System default had is there, byte for byte, but its index, which only gained lines at its end.
    for (const [name, text] of Object.entries(before)) {
      if (name === 'MEMORY.md') expect(after[name].startsWith(text)).toBe(true)
      else expect(after[name]).toBe(text)
    }
    expect(after['MEMORY.md']).toBe('- [User](user.md) — who they are\n- [Style](style.md) — how they like it\n- [Release](release.md) — the window\n- [style.3.md](style.3.md) — from Account 3\n')
    expect(after['release.md']).toBe('07:00-16:00\n')
    // The same name with other words: beside it, never over it.
    expect(after['style.3.md']).toBe('long\n')
    expect(Object.keys(after).sort()).toEqual(['MEMORY.md', 'release.md', 'style.3.md', 'style.md', 'user.md'])
    expect(leadsToSource()).toBe(true)
    // The account's own folder is kept aside, whole.
    const aside = readdirSync(join(home, 'projects', PROJECT)).filter((name) => name.startsWith('memory.harness-before-link'))
    expect(aside).toHaveLength(1)
    expect(readdirSync(join(home, 'projects', PROJECT, aside[0])).sort()).toEqual(['MEMORY.md', 'release.md', 'style.md', 'user.md'])
  })

  it('makes System default\'s for a project that had none there', async () => {
    put(home, 'found.md', 'first seen on the account\n')
    expect(await joinMemory({ home, source, number: 1 })).toEqual({ linked: 1, joined: 1, left: 0 })
    expect(read(source, 'found.md')).toBe('first seen on the account\n')
    expect(leadsToSource()).toBe(true)
  })

  it('that is empty, as Claude Code leaves it at a start, is replaced by the link and keeps nothing aside', async () => {
    put(source, 'user.md', 'the person\n')
    mkdirSync(memoryOf(home), { recursive: true })
    expect(await joinMemory({ home, source, number: 1 })).toEqual({ linked: 1, joined: 0, left: 0 })
    expect(leadsToSource()).toBe(true)
    expect(readdirSync(join(home, 'projects', PROJECT))).toEqual(['memory'])
  })

  it('that comes in beside one of the same name is in the index, so it is remembered too', async () => {
    put(source, 'MEMORY.md', '- [Style](style.md) — how they like it\n')
    put(source, 'style.md', 'short\n')
    put(home, 'MEMORY.md', '- [Style](style.md) — how they like it\n')
    put(home, 'style.md', 'long\n')
    await joinMemory({ home, source, number: 3 })
    expect(read(source, 'MEMORY.md')).toBe('- [Style](style.md) — how they like it\n- [style.3.md](style.3.md) — from Account 3\n')
    // Joined again, nothing is added twice.
    await joinMemory({ home: other, source, number: 3 })
    expect(read(source, 'MEMORY.md').match(/style\.3\.md/g)).toHaveLength(2)
  })

  it('that comes in beside with no index anywhere starts one', async () => {
    put(source, 'user.md', 'default\n')
    put(home, 'user.md', 'mine\n')
    await joinMemory({ home, source, number: 1 })
    expect(read(source, 'MEMORY.md')).toBe('- [user.1.md](user.1.md) — from Account 1\n')
  })

  it('of two accounts for one project: neither is written over', async () => {
    put(source, 'user.md', 'default\n')
    put(home, 'user.md', 'one\n')
    put(other, 'user.md', 'two\n')
    await joinMemory({ home, source, number: 1 })
    await joinMemory({ home: other, source, number: 2 })
    expect(snapshot()).toEqual({
      'user.md': 'default\n', 'user.1.md': 'one\n', 'user.2.md': 'two\n',
      'MEMORY.md': '- [user.1.md](user.1.md) — from Account 1\n- [user.2.md](user.2.md) — from Account 2\n',
    })
  })

  it('cut short and joined again adds nothing twice', async () => {
    put(source, 'MEMORY.md', '- a\n')
    put(home, 'MEMORY.md', '- a\n- b\n')
    put(home, 'note.md', 'x\n')
    // As a join that ended before the link: what it added is there, the account's folder still in its place.
    put(source, 'note.md', 'x\n')
    writeFileSync(join(memoryOf(source), 'MEMORY.md'), '- a\n- b\n')
    await joinMemory({ home, source, number: 1 })
    expect(snapshot()).toEqual({ 'MEMORY.md': '- a\n- b\n', 'note.md': 'x\n' })
  })

  it('stays where it is when it holds a folder, and is told', async () => {
    put(source, 'user.md', 'the person\n')
    mkdirSync(join(memoryOf(home), 'deeper'), { recursive: true })
    put(home, 'mine.md', 'kept\n')
    expect(await joinMemory({ home, source, number: 1 })).toEqual({ linked: 0, joined: 0, left: 1 })
    expect(isLink(memoryOf(home))).toBe(false)
    expect(read(home, 'mine.md')).toBe('kept\n')
    expect(existsSync(join(memoryOf(source), 'mine.md'))).toBe(false)
    expect(logged.join('\n')).toContain('[accounts] claude memory · linked 0 · joined 0 · left 1 · holds a folder')
    expect(logged.join('\n')).not.toContain(PROJECT)
  })

  it('that is the account\'s own link elsewhere stays as it is', async () => {
    put(source, 'user.md', 'the person\n')
    const elsewhere = join(root, 'elsewhere')
    mkdirSync(elsewhere)
    mkdirSync(join(home, 'projects', PROJECT), { recursive: true })
    symlinkSync(elsewhere, memoryOf(home), process.platform === 'win32' ? 'junction' : 'dir')
    expect(await joinMemory({ home, source, number: 1 })).toEqual({ linked: 0, joined: 0, left: 1 })
    expect(realpathSync(memoryOf(home))).toBe(realpathSync(elsewhere))
  })

  it('of a file larger than a memory is left where it is, with all the rest', async () => {
    put(source, 'user.md', 'the person\n')
    put(home, 'big.md', 'x'.repeat(MEMORY_LIMITS.bytes + 1))
    expect(await joinMemory({ home, source, number: 1 })).toEqual({ linked: 0, joined: 0, left: 1 })
    expect(existsSync(join(memoryOf(source), 'big.md'))).toBe(false)
    expect(statSync(join(memoryOf(home), 'big.md')).size).toBe(MEMORY_LIMITS.bytes + 1)
  })
})

describe('what is no memory folder, or more than one', () => {
  it('stays as it is, each counted once by its kind', async () => {
    put(source, 'user.md', 'the person\n')
    put(source, 'user.md', 'the person\n', 'second')
    put(source, 'user.md', 'the person\n', 'third')
    // A file where the memory folder would be; two with a folder in them.
    mkdirSync(join(home, 'projects', PROJECT), { recursive: true })
    writeFileSync(memoryOf(home), 'not a folder')
    for (const project of ['second', 'third']) mkdirSync(join(memoryOf(home, project), 'deeper'), { recursive: true })
    // A file among the projects is no project.
    writeFileSync(join(source, 'projects', 'stray'), '')
    expect(await joinMemory({ home, source, number: 1 })).toEqual({ linked: 0, joined: 0, left: 3 })
    expect(logged).toEqual(['[accounts] claude memory · linked 0 · joined 0 · left 3 · not a folder · holds a folder ×2'])
  })

  it('of more files than a memory has stays as it is', async () => {
    vi.spyOn(MEMORY_LIMITS, 'files', 'get').mockReturnValue(1)
    put(home, 'a.md', 'a\n')
    put(home, 'b.md', 'b\n')
    expect(await joinMemory({ home, source, number: 1 })).toEqual({ linked: 0, joined: 0, left: 1 })
    expect(existsSync(memoryOf(source))).toBe(false)
  })

  it('that can\'t be read is left, and the rest goes on', async () => {
    if (process.platform === 'win32') return
    put(home, 'a.md', 'a\n')
    put(home, 'b.md', 'b\n', 'readable')
    const locked = join(home, 'projects', PROJECT)
    chmodSync(memoryOf(home), 0o000)
    try {
      expect(await joinMemory({ home, source, number: 1 })).toMatchObject({ linked: 1, left: 1 })
      expect(read(source, 'b.md', 'readable')).toBe('b\n')
    } finally { chmodSync(memoryOf(home), 0o700); expect(existsSync(locked)).toBe(true) }
    chmodSync(join(source), 0o000)
    try { expect(await joinMemory({ home, source, number: 1 })).toMatchObject({ left: 1 }) } finally { chmodSync(source, 0o700) }
  })

  it('of a name taken beside it as many times as it may be: that project stays as it is', async () => {
    put(source, 'user.md', 'default\n')
    for (const end of ['', '.2', '.3', '.4', '.5', '.6', '.7', '.8', '.9']) put(source, `user.1${end}.md`, `other${end}\n`)
    put(home, 'user.md', 'one\n')
    expect(await joinMemory({ home, source, number: 1 })).toEqual({ linked: 0, joined: 0, left: 1 })
    expect(read(home, 'user.md')).toBe('one\n')
  })

  it('of an account with no number names what comes beside one of its own', async () => {
    put(source, 'user.md', 'default\n')
    put(home, 'user.md', 'mine\n')
    await joinMemory({ home, source, number: null })
    expect(read(source, 'user.account.md')).toBe('mine\n')
    expect(read(source, 'MEMORY.md')).toBe('- [user.account.md](user.account.md) — from an added account\n')
  })

  it('kept aside before keeps that one too', async () => {
    put(home, 'a.md', 'a\n')
    mkdirSync(join(home, 'projects', PROJECT, 'memory.harness-before-link'))
    await joinMemory({ home, source, number: 1 })
    expect(readdirSync(join(home, 'projects', PROJECT)).sort()).toEqual(['memory', 'memory.harness-before-link', 'memory.harness-before-link.2'])
  })

  it('with an index System default has none of: it comes whole, and one whose last line has no break gets one first', async () => {
    put(home, 'MEMORY.md', '- one\n')
    await joinMemory({ home, source, number: 1 })
    expect(read(source, 'MEMORY.md')).toBe('- one\n')
    put(other, 'MEMORY.md', '- two')
    writeFileSync(join(memoryOf(source), 'MEMORY.md'), '- one')
    await joinMemory({ home: other, source, number: 2 })
    expect(read(source, 'MEMORY.md')).toBe('- one\n- two\n')
  })
})

describe('removing the account', () => {
  it('removes the link, never the memory it leads to', async () => {
    put(source, 'user.md', 'the person\n')
    await joinMemory({ home, source, number: 1 })
    rmSync(home, { recursive: true, force: true, maxRetries: 5 })
    expect(snapshot()).toEqual({ 'user.md': 'the person\n' })
  })
})
