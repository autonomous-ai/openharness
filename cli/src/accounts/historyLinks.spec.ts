import {
  appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { appendFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { answers } from '../testing/silentDisk.js'
import { asideOf } from './files.js'
import { straightenLinks } from './historyLinks.js'

/** The process's end: from its step [left] on, nothing it does to the disk is done. */
const end = vi.hoisted(() => ({ left: Infinity, steps: [] as string[] }))
vi.mock('node:fs/promises', async (real) => {
  const fs = await (await import('../testing/silentDisk.js')).withSilentDisk(await real<typeof import('node:fs/promises')>())
  const step = (name: 'rename' | 'symlink' | 'unlink') => async (...args: unknown[]) => {
    if (end.steps.length >= end.left) throw Object.assign(new Error('the process is gone'), { code: 'EGONE' })
    end.steps.push(name)
    return (fs[name] as (...args: unknown[]) => Promise<unknown>)(...args)
  }
  return { ...fs, rename: step('rename'), symlink: step('symlink'), unlink: step('unlink') }
})

let root = '', logged: string[] = []
const at = (...names: string[]) => join(root, ...names)
const text = (path: string) => readlinkSync(path)
const WINDOWS = process.platform === 'win32'

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'history-links-')))
  logged = []; end.left = Infinity; end.steps = []
  vi.spyOn(console, 'log').mockImplementation((line) => { logged.push(String(line)) })
})
afterEach(async () => { await answers(); vi.restoreAllMocks(); rmSync(root, { recursive: true, force: true }) })

describe.each([
  { engine: 'claude' as const, folders: ['projects', 'todos'], file: join('projects', 'p', 'one.jsonl') },
  { engine: 'codex' as const, folders: ['sessions', 'archived_sessions', 'thread-writer-locks'], file: join('sessions', '2026', 'one.jsonl') },
])('$engine: an account whose history leads through another account\'s folder (#6416)', ({ engine, folders, file }) => {
  let standard = '', first = '', second = ''
  const run = (over: Partial<Parameters<typeof straightenLinks>[0]> = {}) =>
    straightenLinks({ engine, home: second, others: [first], source: async () => standard, inUse: async () => false, ...over })
  const straight = (count: number) => `[accounts] ${engine} history links · made straight ${count}`
  const links = (home: string) => folders.map((name) => text(join(home, name)))

  beforeEach(() => {
    standard = at('standard'); first = at('accounts', '1'); second = at('accounts', '2')
    for (const home of [standard, first, second]) mkdirSync(home, { recursive: true })
    for (const name of folders) {
      mkdirSync(join(standard, name))
      symlinkSync(join(standard, name), join(first, name), 'junction')
      symlinkSync(join(first, name), join(second, name), 'junction')
    }
    mkdirSync(join(standard, file, '..'), { recursive: true })
    writeFileSync(join(standard, file), 'before\n')
  })

  it('keeps every conversation, and takes a new one, once the other account is gone', async () => {
    await run()
    rmSync(first, { recursive: true })
    expect(readFileSync(join(second, file), 'utf8')).toBe('before\n')
    writeFileSync(join(second, `${file}.new`), 'new')
    expect(readFileSync(join(standard, `${file}.new`), 'utf8')).toBe('new')
    expect(links(second)).toEqual(folders.map((name) => join(standard, name)))
    expect(logged).toEqual([straight(folders.length)])
  })

  it('a second start changes nothing and says nothing', async () => {
    await run()
    end.steps = []; logged = []
    const source = vi.fn(async () => standard)
    await run({ source })
    expect([end.steps, logged, source.mock.calls]).toEqual([[], [], []])
    expect(readdirSync(second).sort()).toEqual([...folders].sort())
  })

  it('leaves a real folder, a link that ends elsewhere and one that ends nowhere, with one line', async () => {
    const [real] = folders, other = folders[1]!
    mkdirSync(at('elsewhere')); mkdirSync(join(first, 'own'))
    for (const name of folders) rmSync(join(second, name))
    mkdirSync(join(second, real!)); writeFileSync(join(second, real!, 'mine'), '')
    symlinkSync(join(first, 'own'), join(second, other), 'junction')
    if (folders[2]) symlinkSync(join(first, 'gone'), join(second, folders[2]), 'junction')
    const before = folders.slice(1).map((name) => text(join(second, name)))
    end.steps = []
    await run()
    expect(end.steps).toEqual([])
    expect([readdirSync(join(second, real!)), folders.slice(1).map((name) => text(join(second, name)))]).toEqual([['mine'], before])
    expect(logged).toEqual([`[accounts] ${engine} history links · made straight 0 · left ${folders.length - 1} · another place${folders.length > 2 ? ' ×2' : ''}`])
  })

  it('leaves a link of the person\'s own that leads through no account', async () => {
    rmSync(join(second, folders[0]!)); mkdirSync(at('drive'))
    symlinkSync(at('drive'), join(second, folders[0]!), 'junction')
    await run()
    expect(text(join(second, folders[0]!))).toBe(at('drive'))
    expect(logged).toEqual([straight(folders.length - 1)])
  })

  // System default in an account's folder whose own link leads back through this one: straight to it, both would be a circle.
  it('leaves a link where System default itself leads through an account, by its folder or by a link on its way', async () => {
    const third = at('accounts', '3')
    mkdirSync(third)
    for (const name of folders) symlinkSync(join(second, name), join(third, name), 'junction')
    await run({ others: [first, third], source: async () => third })
    symlinkSync(third, at('as-default'), 'junction')
    await run({ others: [first, third], source: async () => at('as-default') })
    expect(links(second)).toEqual(folders.map((name) => join(first, name)))
    expect(readFileSync(join(third, file), 'utf8')).toBe('before\n')
    expect(new Set(logged)).toEqual(new Set([`[accounts] ${engine} history links · made straight 0 · left ${folders.length} · another place ×${folders.length}`]))
  })

  describe('before the folder it leads through goes', () => {
    const leads = (over: Partial<Parameters<typeof straightenLinks>[0]> = {}) => run({ goes: 'deleted', ...over })

    it('is led to where it ends, also where System default is another folder by now', async () => {
      const now = at('now')
      for (const name of folders) mkdirSync(join(now, name), { recursive: true })
      expect(await leads({ source: async () => now })).toBe(true)
      rmSync(first, { recursive: true })
      expect(links(second)).toEqual(folders.map((name) => join(standard, name)))
      expect(readFileSync(join(second, file), 'utf8')).toBe('before\n')
    })

    it('says no while its history is kept in that folder, which a delete would take, and yes where only the links in it go', async () => {
      const [own] = folders
      rmSync(join(first, own!)); mkdirSync(join(first, own!))
      expect(await leads()).toBe(false)
      expect(logged).toEqual([`${straight(folders.length - 1)} · left 1 · kept there`])
      expect(await leads({ goes: 'unlinked' })).toBe(true)
      expect(text(join(second, own!))).toBe(join(first, own!))
    })

    it('has nothing to lose where it ends nowhere, and says no where that can\'t be told', async () => {
      for (const name of folders) rmSync(join(first, name))
      expect(await leads()).toBe(true)
      expect(await leads({ source: async () => { throw Object.assign(new Error('no'), { code: 'SHELL_NOT_READ' }) } })).toBe(false)
    })
  })

  // A start makes them straight, and a Remove at that moment: both make their link under one private name.
  it('is made straight by one at a time', async () => {
    let answer: (inUse: boolean) => void = () => {}
    const third = at('accounts', '3'), source = vi.fn(async () => standard)
    mkdirSync(third)
    for (const name of folders) symlinkSync(join(first, name), join(third, name), 'junction')
    const one = run({ inUse: () => new Promise((resolve) => { answer = resolve }) }), other = run({ source })
    await run({ home: third })
    expect(source).not.toHaveBeenCalled()
    answer(false)
    await Promise.all([one, other])
    expect(links(second)).toEqual(folders.map((name) => join(standard, name)))
    expect(logged).toEqual([straight(folders.length), straight(folders.length)])
  })

  it('leaves the old link where the new one would end elsewhere by then, and nothing beside it', async () => {
    // System default's folder is another one from the moment the new link is made.
    await run({ ends: async (path) => path.endsWith('.harness-part') ? at('another') : realpathSync(path) })
    expect(links(second)).toEqual(folders.map((each) => join(first, each)))
    expect(readdirSync(second).sort()).toEqual([...folders].sort())
    expect(logged).toEqual([`[accounts] ${engine} history links · made straight 0 · left ${folders.length} · another place ×${folders.length}`])
  })

  it.each([['here', process.platform], ['Windows, which renames nothing over a folder\'s link', 'win32' as const]])(
    'a stop between any two steps (%s): the next start finds a link that works, or finishes', async (_, platform) => {
      await run({ platform })
      const all = end.steps.length
      expect(all).toBeGreaterThanOrEqual(folders.length * 2)
      for (let left = 0; left < all; left++) {
        for (const name of readdirSync(second)) rmSync(join(second, name))
        for (const name of folders) symlinkSync(join(first, name), join(second, name), 'junction')
        end.steps = []; end.left = left
        await run({ platform })
        end.steps = []; end.left = Infinity
        await run({ platform })
        expect(links(second), `stopped after ${left}`).toEqual(folders.map((name) => join(standard, name)))
        expect(readdirSync(second).sort(), `stopped after ${left}`).toEqual([...folders].sort())
        expect(readFileSync(join(second, file), 'utf8')).toBe('before\n')
      }
    })

  // An engine opens its conversation by its path at each line, and one opened as the link is replaced can fail.
  it('waits while an agent runs there, which goes on writing, and finishes at the first start with none', async () => {
    let done = false
    const lines: string[] = []
    const writes = (async () => {
      while (!done || lines.length < 50) {
        await appendFile(join(second, file), `line ${lines.length}\n`)
        lines.push(`line ${lines.length}`)
      }
    })()
    for (let i = 0; i < 20; i++) await run({ inUse: async () => true })
    done = true
    await writes
    expect(links(second)).toEqual(folders.map((name) => join(first, name)))
    expect(new Set(logged)).toEqual(new Set([`[accounts] ${engine} history links · made straight 0 · left ${folders.length} · in use ×${folders.length}`]))
    expect(end.steps).toEqual([])
    await run()
    expect(links(second)).toEqual(folders.map((name) => join(standard, name)))
    expect(readFileSync(join(second, file), 'utf8')).toBe(['before', ...lines, ''].join('\n'))
  })

  it('leaves a folder of that name with what is in it', async () => {
    const aside = asideOf(join(second, folders[0]!))
    mkdirSync(aside); writeFileSync(join(aside, 'mine'), '')
    await run()
    expect(readdirSync(aside)).toEqual(['mine'])
  })

  it('leaves everything as it is where System default can\'t be told, or nobody can say who runs there', async () => {
    await run({ source: async () => { throw Object.assign(new Error('no'), { code: 'SHELL_NOT_READ' }) } })
    expect(links(second)).toEqual(folders.map((name) => join(first, name)))
    await run({ inUse: async () => { throw Object.assign(new Error('no'), { code: 'DISCONNECTED' }) } })
    expect(links(second)).toEqual(folders.map((name) => join(first, name)))
    expect(logged).toEqual(['SHELL_NOT_READ', 'DISCONNECTED'].map((code) => `[accounts] ${engine} history links not looked at · ${code}`))
  })
})

it.skipIf(WINDOWS)('claude: the file of the prompts typed is made straight too', async () => {
  const [standard, first, second] = [at('standard'), at('1'), at('2')]
  for (const home of [standard, first, second]) mkdirSync(home)
  writeFileSync(join(standard, 'history.jsonl'), 'one\n')
  symlinkSync(join(standard, 'history.jsonl'), join(first, 'history.jsonl'))
  symlinkSync(join(first, 'history.jsonl'), join(second, 'history.jsonl'))
  await straightenLinks({ engine: 'claude', home: second, others: [first], source: async () => standard, inUse: async () => false })
  expect(text(join(second, 'history.jsonl'))).toBe(join(standard, 'history.jsonl'))
  appendFileSync(join(second, 'history.jsonl'), 'two\n')
  expect(readFileSync(join(standard, 'history.jsonl'), 'utf8')).toBe('one\ntwo\n')
})
