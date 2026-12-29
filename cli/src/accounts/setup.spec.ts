import { execFileSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { canLinkFiles } from '../testing/canLinkFiles.js'
import { notAFile } from '../testing/notAFile.js'
import { answers, silentDisk, VOLUME } from '../testing/silentDisk.js'
import { HISTORY_FOLDERS } from './claudeHistory.js'
import { prepareSetup, type SetupDeps } from './setup.js'
import type { Account } from './types.js'

/** Each file opened, each copy started, what a copy fails with, by the `/`-separated end of its path, what one waits for
 *  first, and what is done as a file is opened and as a link is made. */
const seen = vi.hoisted(() => ({ opened: [] as string[], copied: [] as string[], fails: {} as Record<string, string>, meanwhile: (_to: string): void | Promise<void> => {}, opening: (_path: string): void => {}, linking: (): void => {} }))
vi.mock('node:fs/promises', async (real) => (await import('../testing/silentDisk.js')).withSilentDisk(await real()))
vi.mock('../engines/kit/transcriptOpen.js', async (real) => {
  const actual = await real<typeof import('../engines/kit/transcriptOpen.js')>()
  return { ...actual, openTranscript: (path: string) => { seen.opened.push(path); seen.opening(path); return actual.openTranscript(path) } }
})
// The engine that copies, as Codex's part does: Claude Code's folders are linked whole now (claudeSetup.spec.ts).
vi.mock('./claudeSetup.js', async (real) => {
  const actual = await real<typeof import('./claudeSetup.js')>()
  const copied = ['CLAUDE.md', 'keybindings.json', 'rules', 'output-styles', 'agents', 'commands', 'skills', 'plugins']
  const stays = /(?:^|\/)\.credentials\.json$|^plugins\/data(?:\/|$)|(?:^|\/)\.git\/(?:modules\/.+\/)?config(?:\.worktree)?$/
  return { ...actual, claudeSetup: { copied, stays: (path: string) => stays.test(path), merged: actual.claudeSetup.merged } }
})
vi.mock('./files.js', async (real) => {
  const actual = await real<typeof import('./files.js')>()
  return {
    ...actual,
    copyFile: async (...[from, to, options]: Parameters<typeof actual.copyFile>) => {
      seen.copied.push(to)
      await seen.meanwhile(to)
      const code = failsAt(to)
      if (code) throw Object.assign(new Error(code), { code })
      return actual.copyFile(from, to, options)
    },
    makeLink: async (...[target, to, folder]: Parameters<typeof actual.makeLink>) => {
      seen.linking()
      const code = failsAt(to)
      if (code) throw Object.assign(new Error(code), { code })
      return actual.makeLink(target, to, folder)
    },
  }
})

const posix = process.platform !== 'win32'
const failsAt = (to: string): string | undefined => Object.entries(seen.fails).find(([end]) => to.replaceAll('\\', '/').endsWith(end))?.[1]
/** What of [home] is the setup's: its history is claudeHistory.spec's. */
// On Windows the prompts are a hard link, with its record beside it (claudeHistory.ts).
const HISTORY = new Set<string>([...HISTORY_FOLDERS, 'history.jsonl', 'history.jsonl.harness-link'])
const setupIn = (home: string): string[] => readdirSync(home).filter((name) => !HISTORY.has(name)).sort()

let root = '', person = '', source = '', home = '', dataDir = ''
let logged: string[] = []
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'accounts-setup-'))
  person = join(root, 'person')
  source = join(person, '.claude')
  home = join(root, 'accounts', '1')
  dataDir = join(root, 'data')
  for (const folder of [source, home, dataDir]) mkdirSync(folder, { recursive: true })
  Object.assign(seen, { opened: [], copied: [], fails: {}, meanwhile: () => {}, opening: () => {}, linking: () => {} })
  logged = []
  // The history step's own line is claudeHistory.spec's.
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...line) => {
    const said = line.map(String).join(' ')
    if (!said.startsWith('[accounts] claude history ·')) logged.push(said)
  })
})
afterEach(async () => {
  await answers()
  // A test that failed as a copy waited leaves its call under way, and the next test's would be answered by it.
  for (const open of held.splice(0)) open()
  await Promise.allSettled(asked.splice(0))
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

const account = (over: Partial<Account> = {}): Account =>
  ({ id: '0123456789abcdef', engine: 'claude', home, name: null, made: true, key: null, number: 1, ...over })
const asked: Promise<unknown>[] = []
const prepare = (over: Partial<SetupDeps> = {}, of = account()) => {
  const answer = prepareSetup(of, source, { dataDir, env: { HOME: person }, leaving: () => false, ...over })
  asked.push(answer)
  return answer
}
const held: (() => void)[] = []
/** What a copy waits for, until [open]. */
const hold = () => {
  let open = (): void => {}
  const until = new Promise<void>((resolve) => { open = resolve })
  held.push(open)
  return { until, open }
}
const put = (path: string, text: string, folder = source): void => {
  mkdirSync(dirname(join(folder, path)), { recursive: true })
  writeFileSync(join(folder, path), text)
}
/** A link to a folder: on Windows a junction, which anyone there may make. */
const linkFolder = (to: string, path: string): void => symlinkSync(to, path, 'junction')
const there = (path: string): string | null => existsSync(join(home, path)) ? readFileSync(join(home, path), 'utf8') : null
/** What the link at [path] says, or null for none. */
const links = (path: string): string | null => lstatSync(join(home, path)).isSymbolicLink() ? readlinkSync(join(home, path)) : null
const recordFile = () => join(dataDir, 'accounts-setup', '0123456789abcdef.json')

describe('what the person has in System default', () => {
  it('arrives: their skills, agents, commands and CLAUDE.md, and nothing else of that folder', async () => {
    put('CLAUDE.md', 'Be short.')
    put('skills/review/SKILL.md', 'Review it.')
    put('skills/review/scripts/run.sh', '#!/bin/sh\n')
    put('agents/tester.md', 'Test it.')
    put('commands/team/ship.md', 'Ship it.')
    for (const other of ['.credentials.json', 'skills/review/.credentials.json', 'history.jsonl', 'projects/-made-up/a.jsonl']) put(other, 'made-up')
    expect(await prepare()).toEqual({ changed: 5, left: 0 })
    expect([there('CLAUDE.md'), there('skills/review/SKILL.md'), there('skills/review/scripts/run.sh'), there('agents/tester.md'), there('commands/team/ship.md')])
      .toEqual(['Be short.', 'Review it.', '#!/bin/sh\n', 'Test it.', 'Ship it.'])
    expect(setupIn(home)).toEqual(['CLAUDE.md', 'agents', 'commands', 'skills'])
    expect(there('skills/review/.credentials.json')).toBeNull()
  })

  // Windows keeps no mode: what runs there is known by its name.
  it.skipIf(!posix)('a file that runs there runs here', async () => {
    put('skills/review/run.sh', '#!/bin/sh\n')
    chmodSync(join(source, 'skills/review/run.sh'), 0o755)
    put('skills/review/SKILL.md', 'Review it.')
    chmodSync(join(source, 'skills/review/SKILL.md'), 0o644)
    await prepare()
    expect([statSync(join(home, 'skills/review/run.sh')).mode & 0o777, statSync(join(home, 'skills/review/SKILL.md')).mode & 0o777]).toEqual([0o755, 0o644])
  })

  it('arrives at the next call when it changed, and so does what is new', async () => {
    put('CLAUDE.md', 'Be short.')
    put('skills/review/SKILL.md', 'Review it.')
    await prepare()
    put('CLAUDE.md', 'Be shorter.')
    put('skills/review/more.md', 'More.')
    put('skills/ship/SKILL.md', 'Ship it.')
    expect(await prepare()).toEqual({ changed: 3, left: 0 })
    expect([there('CLAUDE.md'), there('skills/review/more.md'), there('skills/ship/SKILL.md'), there('skills/review/SKILL.md')])
      .toEqual(['Be shorter.', 'More.', 'Ship it.', 'Review it.'])
  })

  it('is not opened again while nothing changed, and nothing is said', async () => {
    put('CLAUDE.md', 'Be short.')
    put('settings.json', '{"model":"opus"}')
    put('plugins/installed_plugins.json', '{"version":2,"plugins":{}}')
    put('skills/review/SKILL.md', 'Review it.')
    put('skills/mine/SKILL.md', 'Theirs.')
    put('skills/mine/SKILL.md', 'The account\'s.', home)
    writeFileSync(join(person, '.claude.json'), '{"mcpServers":{"notes":{"command":"notes"}}}')
    await prepare()
    Object.assign(seen, { opened: [], copied: [] })
    logged = []
    const record = statSync(recordFile()).mtimeMs
    expect(await prepare()).toEqual({ changed: 0, left: 0 })
    expect([seen.opened, seen.copied, logged]).toEqual([[], [], []])
    expect(statSync(recordFile()).mtimeMs).toBe(record)
  })

  it('that is gone from there stays in the account', async () => {
    put('skills/review/SKILL.md', 'Review it.')
    await prepare()
    rmSync(join(source, 'skills'), { recursive: true })
    expect(await prepare()).toEqual({ changed: 0, left: 0 })
    expect(there('skills/review/SKILL.md')).toBe('Review it.')
  })

  it('is nothing for a person who has no such folder', async () => {
    rmSync(source, { recursive: true })
    expect(await prepare()).toEqual({ changed: 0, left: 0 })
    expect(setupIn(home)).toEqual([])
  })
})

describe('their auto-memory (#5832)', () => {
  it('is there for an agent that moves to the account, and what it learns there is System default\'s', async () => {
    const memory = (folder: string): string => join(folder, 'projects', '-Users-person-app', 'memory')
    mkdirSync(memory(source), { recursive: true })
    writeFileSync(join(memory(source), 'MEMORY.md'), '- [User](user.md) — who they are\n')
    writeFileSync(join(memory(source), 'user.md'), 'the person\n')
    await prepare()
    expect(readFileSync(join(memory(home), 'user.md'), 'utf8')).toBe('the person\n')
    writeFileSync(join(memory(home), 'learned.md'), 'on the account\n')
    expect(readFileSync(join(memory(source), 'learned.md'), 'utf8')).toBe('on the account\n')
  })

  // A Codex account's own folders come as links too (codexSetup.ts), but no Claude Code history step runs for it.
  it('is no Codex account\'s', async () => {
    mkdirSync(join(source, 'projects', 'p', 'memory'), { recursive: true })
    await prepare({}, account({ engine: 'codex' }))
    expect([existsSync(join(source, 'history.jsonl')), existsSync(join(home, 'history.jsonl'))]).toEqual([false, false])
  })
})

describe('their rules, output styles and key bindings', () => {
  const all = ['rules/style.md', 'rules/team/tests.md', 'output-styles/short.md', 'keybindings.json']

  it('arrive, and again when they change, as the skills do', async () => {
    for (const path of all) put(path, 'First.')
    expect(await prepare()).toEqual({ changed: 4, left: 0 })
    expect(all.map(there)).toEqual(all.map(() => 'First.'))
    for (const path of all) put(path, 'Second, longer.')
    put('rules/new.md', 'New.')
    expect(await prepare()).toEqual({ changed: 5, left: 0 })
    expect([...all, 'rules/new.md'].map(there)).toEqual([...all.map(() => 'Second, longer.'), 'New.'])
  })

  it('are left where the account changed, deleted or had one', async () => {
    put('keybindings.json', '{"the account\'s":1}', home)
    for (const path of all) put(path, 'First.')
    expect(await prepare()).toEqual({ changed: 3, left: 0 })
    put('rules/style.md', 'The account\'s.', home)
    rmSync(join(home, 'output-styles/short.md'))
    rmSync(join(home, 'rules/team'), { recursive: true })
    for (const path of [...all, 'rules/team/more.md']) put(path, 'Second, longer.')
    expect(await prepare()).toEqual({ changed: 0, left: 0 })
    expect([...all, 'rules/team/more.md'].map(there)).toEqual(['The account\'s.', null, null, '{"the account\'s":1}', null])
  })

  it('count in what a setup may hold', async () => {
    for (const path of all) put(path, 'First.')
    expect(await prepare({ most: { files: 3, bytes: 1000 } })).toEqual({ changed: 3, left: 1 })
    expect(await prepare({ most: { files: 100, bytes: 20 } }, account({ id: 'fedcba9876543210', home: mkdtempSync(join(root, 'second-')) }))).toEqual({ changed: 3, left: 1 })
  })

  it('come from a linked folder as that link, and from one that leads to the login not at all', async () => {
    put('.credentials.json', 'made-up')
    put('style.md', 'A rule.', join(person, 'dotfiles'))
    linkFolder(join(person, 'dotfiles'), join(source, 'rules'))
    linkFolder(source, join(source, 'output-styles'))
    if (canLinkFiles) symlinkSync(join(source, '.credentials.json'), join(source, 'keybindings.json'))
    expect(await prepare()).toEqual({ changed: 1, left: 0 })
    expect(setupIn(home)).toEqual(['rules'])
    expect([links('rules'), there('rules/style.md')]).toEqual([join(person, 'dotfiles'), 'A rule.'])
  })
})

describe('a setup of many files', () => {
  it('is copied four at once, small ones, into folders that are there by then', async () => {
    for (let i = 0; i < 12; i++) put(`skills/review/deep/er/f${i}.md`, `File ${i}.`)
    let [under, most] = [0, 0]
    const four = hold()
    seen.meanwhile = async () => {
      most = Math.max(most, ++under)
      if (under === 4) four.open()
      await four.until
      under--
    }
    expect(await prepare()).toEqual({ changed: 12, left: 0 })
    expect(most).toBe(4)
    for (let i = 0; i < 12; i++) expect(there(`skills/review/deep/er/f${i}.md`)).toBe(`File ${i}.`)
  })

  it('has a folder the account deleted stay away whole, whichever of its files is looked at first', async () => {
    put('skills/review/SKILL.md', 'Review it.')
    await prepare()
    rmSync(join(home, 'skills/review'), { recursive: true })
    for (let i = 0; i < 12; i++) put(`skills/review/more/f${i}.md`, 'More.')
    expect(await prepare()).toEqual({ changed: 0, left: 0 })
    expect(readdirSync(join(home, 'skills'))).toEqual([])
  })
})

describe('links in System default', () => {
  it('a linked skill arrives as that link, with no file behind it copied; a loop, a dead link and what is no file are skipped', async () => {
    put('review/SKILL.md', 'Review it.', join(person, 'dotfiles'))
    put('token.json', 'made-up', join(person, 'dotfiles/review'))
    put('skills/ship/SKILL.md', 'Ship it.')
    linkFolder(join(person, 'dotfiles/review'), join(source, 'skills/review'))
    linkFolder('self', join(source, 'skills/self'))
    linkFolder(join(person, 'gone'), join(source, 'skills/dead'))
    // No folder of Windows holds a pipe.
    if (posix) notAFile(join(source, 'skills/ship/pipe'))
    expect(await prepare()).toEqual({ changed: 2, left: 0 })
    expect(readdirSync(join(home, 'skills')).sort()).toEqual(['review', 'ship'])
    expect([links('skills/review'), links('skills/ship')]).toEqual([join(person, 'dotfiles/review'), null])
    expect(seen.copied).toEqual([join(home, 'skills/ship/SKILL.md')])
    // It stays up to date by itself.
    put('review/SKILL.md', 'Review it twice.', join(person, 'dotfiles'))
    expect(there('skills/review/SKILL.md')).toBe('Review it twice.')
    expect(await prepare()).toEqual({ changed: 0, left: 0 })
  })

  it.skipIf(!canLinkFiles)('one written from where it stands leads to the same place, or to the account\'s own copy when it stays among what comes', async () => {
    put('team/CLAUDE.md', 'Be kind.', join(person, 'dotfiles'))
    put('plugins/cache/tool/lib/run.js', 'run()')
    mkdirSync(join(source, 'plugins/cache/tool/bin'))
    symlinkSync('../lib/run.js', join(source, 'plugins/cache/tool/bin/run'))
    symlinkSync('lib', join(source, 'plugins/cache/tool/latest'), 'dir')
    symlinkSync('../dotfiles/team/CLAUDE.md', join(source, 'CLAUDE.md'))
    expect(await prepare()).toEqual({ changed: 4, left: 0 })
    expect([links('CLAUDE.md'), there('CLAUDE.md')]).toEqual([join(realpathSync(person), 'dotfiles/team/CLAUDE.md'), 'Be kind.'])
    expect([links('plugins/cache/tool/bin/run'), there('plugins/cache/tool/bin/run')]).toEqual([join('../lib/run.js'), 'run()'])
    // A junction says the whole path.
    expect(links('plugins/cache/tool/latest')).toBe(posix ? 'lib' : join(home, 'plugins/cache/tool/lib'))
    put('plugins/cache/tool/lib2/run.js', 'run(2)')
    for (const path of ['latest', 'bin/run']) rmSync(join(source, 'plugins/cache/tool', path))
    symlinkSync('lib2', join(source, 'plugins/cache/tool/latest'), 'dir')
    symlinkSync('../lib2/run.js', join(source, 'plugins/cache/tool/bin/run'))
    expect(await prepare()).toEqual({ changed: 3, left: 0 })
    expect([there('plugins/cache/tool/latest/run.js'), there('plugins/cache/tool/bin/run')]).toEqual(['run(2)', 'run(2)'])
  })

  it('to a folder stays as it is while it leads there, and leads elsewhere once System default\'s does, with both folders untouched', async () => {
    const skill = (name: string): string => join(person, 'dotfiles', name)
    for (const name of ['one', 'two']) put('SKILL.md', name, skill(name))
    mkdirSync(join(source, 'skills'))
    linkFolder(skill('one'), join(source, 'skills/review'))
    expect([await prepare(), await prepare()]).toEqual([{ changed: 1, left: 0 }, { changed: 0, left: 0 }])
    rmSync(join(source, 'skills/review'))
    linkFolder(skill('two'), join(source, 'skills/review'))
    expect([await prepare(), await prepare()]).toEqual([{ changed: 1, left: 0 }, { changed: 0, left: 0 }])
    expect([links('skills/review'), there('skills/review/SKILL.md')]).toEqual([skill('two'), 'two'])
    for (const name of ['one', 'two']) expect([readdirSync(skill(name)), readFileSync(join(skill(name), 'SKILL.md'), 'utf8')]).toEqual([['SKILL.md'], name])
  })

  // Only Windows' own `mklink` writes one so: `symlink` resolves it.
  it.runIf(!posix)('to a folder whose name ends in a separator is known again', async () => {
    const link = (name: string): void => void execFileSync('cmd.exe', ['/d', '/c', 'mklink', '/J', join(source, 'skills', 'review'), `${join(person, 'dotfiles', name)}\\`])
    for (const name of ['one', 'two']) put('SKILL.md', name, join(person, 'dotfiles', name))
    mkdirSync(join(source, 'skills'))
    link('one')
    expect(readlinkSync(join(source, 'skills/review'))).toMatch(/one\\$/)
    expect(await prepare()).toEqual({ changed: 1, left: 0 })
    rmSync(join(source, 'skills/review'))
    link('two')
    expect(await prepare()).toEqual({ changed: 1, left: 0 })
    expect(there('skills/review/SKILL.md')).toBe('two')
  })

  it.skipIf(!canLinkFiles)('follows System default: to another place, into a file or from one, and into a folder, unless the account changed it', async () => {
    for (const name of ['one', 'two']) put(`${name}/SKILL.md`, name, join(person, 'dotfiles'))
    put('skills/linked', 'A file first.')
    for (const name of ['moved', 'folder', 'own']) linkFolder(join(person, 'dotfiles/one'), join(source, 'skills', name))
    linkFolder(join(person, 'dotfiles/one'), join(source, 'agents'))
    symlinkSync(join(person, 'dotfiles/one/SKILL.md'), join(source, 'CLAUDE.md'))
    expect(await prepare()).toEqual({ changed: 6, left: 0 })
    const again = (path: string, over: () => void, folder = source): void => { rmSync(join(folder, path)); over() }
    again('skills/own', () => linkFolder(root, join(home, 'skills/own')), home)
    for (const name of ['moved', 'own']) again(`skills/${name}`, () => linkFolder(join(person, 'dotfiles/two'), join(source, 'skills', name)))
    again('skills/folder', () => put('skills/folder/SKILL.md', 'A folder now.'))
    again('CLAUDE.md', () => put('CLAUDE.md', 'A file now.'))
    again('agents', () => put('agents', 'A file too.'))
    again('skills/linked', () => linkFolder(join(person, 'dotfiles/two'), join(source, 'skills/linked')))
    expect(await prepare()).toEqual({ changed: 5, left: 0 })
    expect([there('skills/linked/SKILL.md'), there('agents')]).toEqual(['two', 'A file too.'])
    expect([there('skills/moved/SKILL.md'), links('skills/own'), there('skills/folder/SKILL.md'), there('CLAUDE.md')]).toEqual(['two', root, 'A folder now.', 'A file now.'])
    expect([links('skills/folder'), links('CLAUDE.md')]).toEqual([null, null])
    expect(readFileSync(join(person, 'dotfiles/one/SKILL.md'), 'utf8')).toBe('one')
  })

  describe('in the place of a folder that was copied', () => {
    beforeEach(async () => {
      put('skills/a/SKILL.md', 'First.')
      put('skills/a/scripts/run.sh', 'run')
      expect(await prepare()).toEqual({ changed: 2, left: 0 })
    })
    /** The person keeps it with their dotfiles from now on. */
    const moves = () => {
      mkdirSync(join(person, 'dotfiles'))
      renameSync(join(source, 'skills/a'), join(person, 'dotfiles/a'))
      linkFolder(join(person, 'dotfiles/a'), join(source, 'skills/a'))
    }
    const own = { changed: 0, left: 1 }

    it('takes it, as it is all Harness\'s, and follows it from there, also back into a folder', async () => {
      moves()
      expect(await prepare()).toEqual({ changed: 1, left: 0 })
      expect([links('skills/a'), readdirSync(join(home, 'skills'))]).toEqual([join(person, 'dotfiles/a'), ['a']])
      put('a/SKILL.md', 'Second.', join(person, 'dotfiles'))
      expect(there('skills/a/SKILL.md')).toBe('Second.')
      expect(await prepare()).toEqual({ changed: 0, left: 0 })
      rmSync(join(source, 'skills/a'))
      put('skills/a/SKILL.md', 'Third.')
      expect(await prepare()).toEqual({ changed: 1, left: 0 })
      expect([links('skills/a'), there('skills/a/SKILL.md'), readFileSync(join(person, 'dotfiles/a/SKILL.md'), 'utf8')]).toEqual([null, 'Third.', 'Second.'])
    })

    it.each<[string, () => void]>([
      ['changed', () => put('skills/a/SKILL.md', 'The account\'s.', home)],
      ['added', () => put('skills/a/scripts/mine.sh', 'mine', home)],
      ['deleted', () => rmSync(join(home, 'skills/a/scripts/run.sh'))],
      ['added as a folder with nothing in it', () => mkdirSync(join(home, 'skills/a/drafts'))],
      ['put in its place as a link', () => { rmSync(join(home, 'skills/a/SKILL.md')); linkFolder(root, join(home, 'skills/a/SKILL.md')) }],
    ])('leaves it when the account has a file %s there, and says so each time', async (_, changes) => {
      const all = () => ['skills/a', 'skills/a/scripts'].map((folder) => readdirSync(join(home, folder)).sort())
      changes()
      const before = all()
      moves()
      for (let i = 0; i < 2; i++) expect(await prepare()).toEqual(own)
      expect([links('skills/a'), all(), readdirSync(join(home, 'skills'))]).toEqual([null, before, ['a']])
    })

    it('loses nothing that is written there while it is looked at', async () => {
      moves()
      seen.opening = (path) => {
        if (!path.startsWith(join(home, 'skills'))) return
        seen.opening = () => {}
        put('skills/a/notes.md', 'Written meanwhile.', home)
      }
      for (let i = 0; i < 3; i++) {
        await prepare()
        expect(there('skills/a/notes.md')).toBe('Written meanwhile.')
      }
    })

    it('leaves what a link in the copy leads to as it is', async () => {
      put('shared/notes.md', 'Mine.', person)
      linkFolder(join(person, 'shared'), join(source, 'skills/a/shared'))
      expect(await prepare()).toEqual({ changed: 1, left: 0 })
      moves()
      expect(await prepare()).toEqual({ changed: 1, left: 0 })
      expect([links('skills/a'), readFileSync(join(person, 'shared/notes.md'), 'utf8')]).toEqual([join(person, 'dotfiles/a'), 'Mine.'])
    })

    it('does not come back where the account deleted it', async () => {
      rmSync(join(home, 'skills/a'), { recursive: true })
      moves()
      for (let i = 0; i < 2; i++) await prepare()
      expect(readdirSync(join(home, 'skills'))).toEqual([])
    })

    it('that can not be made leaves the copy whole, and is made the next time', async () => {
      moves()
      seen.fails['skills/a'] = 'EPERM'
      expect(await prepare()).toEqual(own)
      expect([there('skills/a/SKILL.md'), there('skills/a/scripts/run.sh'), readdirSync(join(home, 'skills'))]).toEqual(['First.', 'run', ['a']])
      seen.fails = {}
      expect(await prepare()).toEqual({ changed: 1, left: 0 })
      expect(links('skills/a')).toBe(join(person, 'dotfiles/a'))
    })

    it('comes also when the process ended as the copy made way, which is not the account\'s doing', async () => {
      moves()
      const left = () => readdirSync(join(home, 'skills')).sort()
      let during: string[] = [], kept = ''
      // What is there as the link is being made is what the end of the process there leaves.
      seen.linking = () => { during = left(); kept = readFileSync(recordFile(), 'utf8'); cpSync(join(home, 'skills'), join(root, 'then'), { recursive: true }) }
      await prepare()
      seen.linking = () => {}
      rmSync(join(home, 'skills'), { recursive: true })
      renameSync(join(root, 'then'), join(home, 'skills'))
      writeFileSync(recordFile(), kept)
      expect([left(), during.includes('a')]).toEqual([during, false])
      expect(await prepare()).toEqual({ changed: 1, left: 0 })
      expect([links('skills/a'), left()]).toEqual([join(person, 'dotfiles/a'), ['a']])
    })

    describe('when the process ended with the copy aside', () => {
      const dotfiles = () => join(person, 'dotfiles/a')
      beforeEach(() => {
        moves()
        renameSync(join(home, 'skills/a'), join(home, 'skills/a.harness-aside'))
        const kept = JSON.parse(readFileSync(recordFile(), 'utf8'))
        kept.files['skills/a'] = { size: 1, time: 1, begun: true }
        writeFileSync(recordFile(), JSON.stringify(kept))
      })
      const isBack = () => expect([links('skills/a'), there('skills/a/SKILL.md'), there('skills/a/scripts/run.sh'), readdirSync(join(home, 'skills'))]).toEqual([null, 'First.', 'run', ['a']])

      it('it is back when what the link leads to is gone', async () => {
        renameSync(dotfiles(), join(person, 'away'))
        expect(await prepare()).toEqual({ changed: 0, left: 0 })
        isBack()
      })

      it('it is back when System default has a folder there again, and follows that', async () => {
        rmSync(join(source, 'skills/a'))
        renameSync(dotfiles(), join(source, 'skills/a'))
        expect(await prepare()).toEqual({ changed: 0, left: 0 })
        isBack()
        put('skills/a/SKILL.md', 'Second, longer.')
        expect(await prepare()).toEqual({ changed: 1, left: 0 })
        expect(there('skills/a/SKILL.md')).toBe('Second, longer.')
      })

      it('it is back while what the link leads to does not answer, and makes way once it has', { timeout: 10_000 }, async () => {
        silentDisk.path = dotfiles()
        expect(await prepare()).toEqual(own)
        isBack()
        await answers()
        expect(await prepare()).toEqual({ changed: 1, left: 0 })
        expect([links('skills/a'), readdirSync(join(home, 'skills'))]).toEqual([dotfiles(), ['a']])
      })

      it('and a folder is there again since: that is the account\'s, and the copy goes', async () => {
        put('skills/a/notes.md', 'Mine.', home)
        for (let i = 0; i < 2; i++) expect(await prepare()).toEqual(own)
        expect([readdirSync(join(home, 'skills')), readdirSync(join(home, 'skills/a'))]).toEqual([['a'], ['notes.md']])
      })

      it('and both hold something of the account\'s, both stay', async () => {
        put('skills/a/notes.md', 'Mine.', home)
        put('skills/a.harness-aside/more.md', 'Mine too.', home)
        for (let i = 0; i < 2; i++) expect(await prepare()).toEqual(own)
        expect([there('skills/a/notes.md'), there('skills/a.harness-aside/more.md')]).toEqual(['Mine.', 'Mine too.'])
      })
    })

    it('a link that stood aside for another comes back too', async () => {
      moves()
      await prepare()
      const kept = JSON.parse(readFileSync(recordFile(), 'utf8'))
      kept.files['skills/a'].begun = true
      writeFileSync(recordFile(), JSON.stringify(kept))
      renameSync(join(home, 'skills/a'), join(home, 'skills/a.harness-aside'))
      put('b/SKILL.md', 'Elsewhere.', join(person, 'dotfiles'))
      rmSync(join(source, 'skills/a'))
      linkFolder(join(person, 'dotfiles/b'), join(source, 'skills/a'))
      expect(await prepare()).toEqual({ changed: 1, left: 0 })
      expect([links('skills/a'), readdirSync(join(home, 'skills'))]).toEqual([join(person, 'dotfiles/b'), ['a']])
    })

    it('is done with when the process ended once the link was there, and follows System default back into a folder', async () => {
      const kept = JSON.parse(readFileSync(recordFile(), 'utf8'))
      moves()
      await prepare()
      const { size, time } = JSON.parse(readFileSync(recordFile(), 'utf8')).files['skills/a']
      kept.files['skills/a'] = { size, time, begun: true }
      writeFileSync(recordFile(), JSON.stringify(kept))
      put('skills/a.harness-aside/SKILL.md', 'First.', home)
      expect(await prepare()).toEqual({ changed: 0, left: 0 })
      expect(readdirSync(join(home, 'skills'))).toEqual(['a'])
      rmSync(join(source, 'skills/a'))
      put('skills/a/SKILL.md', 'Third.')
      await prepare()
      expect([links('skills/a'), there('skills/a/SKILL.md')]).toEqual([null, 'Third.'])
    })

    // An aside is only ever a folder the setup copied: one holding a link or conversations' folder is never removed (#5900).
    it.each<[string, () => void]>([
      ['a link', () => linkFolder(join(person, 'dotfiles'), join(home, 'skills/a.harness-aside/linked'))],
      ...['sessions', 'archived_sessions', 'thread-writer-locks'].map((name): [string, () => void] => [name, () => put(`skills/a.harness-aside/${name}/r.jsonl`, '{}', home)]),
    ])('aside, holding %s at its top, stays, counted', async (_, make) => {
      const kept = JSON.parse(readFileSync(recordFile(), 'utf8'))
      moves()
      await prepare()
      const { size, time } = JSON.parse(readFileSync(recordFile(), 'utf8')).files['skills/a']
      kept.files['skills/a'] = { size, time, begun: true }
      writeFileSync(recordFile(), JSON.stringify(kept))
      put('skills/a.harness-aside/SKILL.md', 'First.', home)
      make()
      expect(await prepare()).toEqual({ changed: 0, left: 1 })
      expect(readdirSync(join(home, 'skills')).sort()).toEqual(['a', 'a.harness-aside'])
    })
  })

  it('one that can\'t be made is counted as left out, and the rest comes', async () => {
    put('review/SKILL.md', 'Review it.', join(person, 'dotfiles'))
    put('CLAUDE.md', 'Be short.')
    mkdirSync(join(source, 'skills'))
    linkFolder(join(person, 'dotfiles/review'), join(source, 'skills/review'))
    seen.fails['skills/review'] = 'EPERM'
    expect(await prepare()).toEqual({ changed: 1, left: 1 })
    expect([there('CLAUDE.md'), readdirSync(join(home, 'skills'))]).toEqual(['Be short.', []])
    expect(logged).toEqual([expect.stringMatching(/left out 1 \(EPERM 1\)/)])
  })

  it('a link to the folder itself, or to one it is in, brings nothing: the login is in there', async () => {
    put('.credentials.json', 'made-up')
    put('settings.json', '{}')
    put('skills/ship/SKILL.md', 'Ship it.')
    linkFolder(source, join(source, 'skills/all'))
    linkFolder(person, join(source, 'skills/everything'))
    linkFolder(join(root, 'accounts'), join(source, 'skills/accounts'))
    put('history.jsonl', 'made-up', home)
    await prepare()
    expect(readdirSync(join(home, 'skills'))).toEqual(['ship'])
  })

  it('a link to another account\'s folder, or into one, brings nothing: its login is in there', async () => {
    const other = join(root, 'accounts', '2')
    put('.credentials.json', 'made-up', other)
    put('style.md', 'Theirs.', join(other, 'rules'))
    linkFolder(other, join(source, 'agents'))
    linkFolder(join(other, 'rules'), join(source, 'rules'))
    expect(await prepare({ homes: [home, other] })).toEqual({ changed: 0, left: 0 })
    expect(setupIn(home)).toEqual([])
  })

  it('a link to what stays behind there brings it under no other name', async () => {
    put('.credentials.json', 'made-up')
    put('projects/-made-up/a.jsonl', 'made-up')
    put('agents/tester.md', 'Test it.')
    mkdirSync(join(source, 'skills'))
    if (canLinkFiles) symlinkSync(join(source, '.credentials.json'), join(source, 'skills/notes.json'))
    linkFolder(join(source, 'projects'), join(source, 'skills/projects'))
    linkFolder(join(source, 'agents'), join(source, 'skills/agents'))
    expect(await prepare()).toEqual({ changed: 2, left: 0 })
    expect(readdirSync(join(home, 'skills'))).toEqual(['agents'])
    expect(there('skills/agents/tester.md')).toBe('Test it.')
  })
})

// Two homes in one folder would be one sign-in, and a move of one's conversations would take the other's (#5900).
describe('an account\'s folder that is in another, or holds one', () => {
  it('is set up never, and says so once: System default\'s, another account\'s or Harness\'s data folder', async () => {
    put('skills/ship/SKILL.md', 'Ship it.')
    const other = join(root, 'accounts', '2')
    mkdirSync(other)
    linkFolder(other, join(root, 'accounts', 'same'))
    const homes = [join(source, 'inside'), root, join(dataDir, 'accounts', '3'), join(root, 'accounts', 'same'), source]
    for (const folder of homes) mkdirSync(folder, { recursive: true })
    for (const [index, folder] of homes.entries()) {
      expect(await prepare({ homes: [folder, other] }, account({ id: `000000000000000${index}`, home: folder }))).toEqual({ changed: 0, left: 1 })
    }
    expect([existsSync(join(source, 'inside', 'skills')), existsSync(join(root, 'skills')), existsSync(join(dataDir, 'accounts', '3', 'skills'))])
      .toEqual([false, false, false])
    await prepare({ homes: [source, other] }, account({ id: '0000000000000004', home: source }))
    expect(logged.filter((line) => line.includes('refused'))).toHaveLength(homes.length)
    expect(logged.join('\n')).not.toContain(root)
  })
})

describe('what the account has of its own', () => {
  it('a file it changed or deleted is left, also when System default\'s changes, and the rest goes on', async () => {
    for (const name of ['changed', 'deleted', 'same']) put(`skills/${name}/SKILL.md`, 'First.')
    await prepare()
    put('skills/changed/SKILL.md', 'The account\'s.', home)
    rmSync(join(home, 'skills/deleted/SKILL.md'))
    expect(await prepare()).toEqual({ changed: 0, left: 0 })
    for (const next of ['Second, longer.', 'Third, longer still.']) {
      for (const name of ['changed', 'deleted', 'same']) put(`skills/${name}/SKILL.md`, next)
      expect(await prepare()).toEqual({ changed: 1, left: 0 })
      expect([there('skills/changed/SKILL.md'), there('skills/deleted/SKILL.md'), there('skills/same/SKILL.md')]).toEqual(['The account\'s.', null, next])
    }
  })

  it('a skill it deleted is not half brought back by a file that is new in it', async () => {
    put('skills/review/SKILL.md', 'Review it.')
    put('skills/review/scripts/run.sh', 'run')
    await prepare()
    rmSync(join(home, 'skills/review'), { recursive: true })
    put('skills/review/more.md', 'More.')
    put('skills/review/scripts/more.sh', 'more')
    put('skills/ship/SKILL.md', 'Ship it.')
    expect(await prepare()).toEqual({ changed: 1, left: 0 })
    expect(readdirSync(join(home, 'skills'))).toEqual(['ship'])
  })

  it('with all its skills deleted, a new one still arrives alone', async () => {
    put('skills/review/SKILL.md', 'Review it.')
    put('skills/README.md', 'Mine.')
    await prepare()
    rmSync(join(home, 'skills'), { recursive: true })
    put('skills/ship/SKILL.md', 'Ship it.')
    expect(await prepare()).toEqual({ changed: 1, left: 0 })
    expect(readdirSync(join(home, 'skills'))).toEqual(['ship'])
  })

  it('a file that was there before the first copy is left, the same one too', async () => {
    put('CLAUDE.md', 'Theirs.')
    put('CLAUDE.md', 'The account\'s.', home)
    put('agents/tester.md', 'Test it.')
    put('agents/tester.md', 'Test it.', home)
    expect(await prepare()).toEqual({ changed: 0, left: 0 })
    put('CLAUDE.md', 'Theirs, changed.')
    put('agents/tester.md', 'Test it well.')
    expect(await prepare()).toEqual({ changed: 0, left: 0 })
    expect([there('CLAUDE.md'), there('agents/tester.md')]).toEqual(['The account\'s.', 'Test it.'])
    rmSync(join(home, 'CLAUDE.md'))
    put('CLAUDE.md', 'Theirs, changed again.')
    expect(await prepare()).toEqual({ changed: 0, left: 0 })
  })

  it.skipIf(!canLinkFiles)('a link it made is its own: nothing is written through it', async () => {
    const elsewhere = join(root, 'elsewhere')
    mkdirSync(elsewhere)
    linkFolder(elsewhere, join(home, 'skills'))
    symlinkSync(join(elsewhere, 'CLAUDE.md'), join(home, 'CLAUDE.md'))
    symlinkSync(join(elsewhere, 'settings.json'), join(home, 'settings.json'))
    put('CLAUDE.md', 'Be short.')
    put('skills/review/SKILL.md', 'Review it.')
    put('settings.json', '{"model":"opus"}')
    expect(await prepare()).toEqual({ changed: 0, left: 0 })
    expect(readdirSync(elsewhere)).toEqual([])
    expect(setupIn(home)).toEqual(['CLAUDE.md', 'settings.json', 'skills'])
  })

  it('a file where System default has a folder, and the other way round, stays', async () => {
    put('skills/review', 'A note.', home)
    put('agents/tester.md/a.md', 'A folder.', home)
    put('skills/review/SKILL.md', 'Review it.')
    put('agents/tester.md', 'Test it.')
    expect(await prepare()).toEqual({ changed: 0, left: 0 })
    expect([there('skills/review'), there('agents/tester.md/a.md')]).toEqual(['A note.', 'A folder.'])
  })
})

describe('the record', () => {
  it('holds hashes, sizes and times, no content, for this user alone', async () => {
    put('CLAUDE.md', 'made-up-words')
    put('settings.json', '{"model":"made-up-words"}')
    await prepare()
    expect(readFileSync(recordFile(), 'utf8')).not.toContain('made-up-words')
    if (posix) expect([statSync(recordFile()).mode & 0o777, statSync(dirname(recordFile())).mode & 0o777]).toEqual([0o600, 0o700])
  })

  it('lost: the files there count as the account\'s own', async () => {
    put('CLAUDE.md', 'Be short.')
    await prepare()
    rmSync(recordFile())
    put('CLAUDE.md', 'Be shorter.')
    put('agents/tester.md', 'Test it.')
    expect(await prepare()).toEqual({ changed: 1, left: 0 })
    expect(there('CLAUDE.md')).toBe('Be short.')
  })

  it('forgets what System default has no more once that is most of it', async () => {
    const most = { files: 1, bytes: 1000 }
    for (const name of ['a', 'b', 'c']) {
      rmSync(join(source, 'commands'), { recursive: true, force: true })
      put(`commands/${name}.md`, 'A command.')
      await prepare({ most })
    }
    expect(Object.keys(JSON.parse(readFileSync(recordFile(), 'utf8')).files)).toEqual(['commands/c.md'])
  })

  // Windows keeps no mode to take the reading away by.
  it.skipIf(!posix || process.getuid?.() === 0)('that can\'t be read now ends the call with nothing written: read as none, it would be lost for good', async () => {
    put('CLAUDE.md', 'Be short.')
    await prepare()
    put('CLAUDE.md', 'Be shorter.')
    chmodSync(recordFile(), 0)
    await expect(prepare()).rejects.toMatchObject({ name: 'StateFileUnreadable' })
    chmodSync(recordFile(), 0o600)
    expect(there('CLAUDE.md')).toBe('Be short.')
    expect(await prepare()).toEqual({ changed: 1, left: 0 })
  })
})

describe('a call cut short', () => {
  it('by a full disk says so once those under way have ended, starts no other, and what it had copied is Harness\'s still at the next', async () => {
    const names = [...'abcdefghijkl']
    for (const name of names) put(`skills/${name}/SKILL.md`, 'First.')
    put('settings.json', '{"model":"opus"}')
    seen.fails['b/SKILL.md'] = 'ENOSPC'
    const full = hold()
    seen.meanwhile = async (to) => {
      if (to.endsWith(join('b', 'SKILL.md'))) setImmediate(full.open)
      else await full.until
    }
    await expect(prepare()).rejects.toMatchObject({ code: 'ENOSPC' })
    expect(names.filter((name) => there(`skills/${name}/SKILL.md`) === 'First.')).toEqual(['a', 'c', 'd'])
    expect(seen.copied).toHaveLength(4)
    expect(there('settings.json')).toBeNull()

    // The process died in the middle of `b`: its part is still there.
    Object.assign(seen, { fails: {}, meanwhile: () => {} })
    put('skills/b/SKILL.md.harness-part', 'Fir', home)
    expect(await prepare()).toEqual({ changed: 10, left: 0 })
    expect(readdirSync(join(home, 'skills/b'))).toEqual(['SKILL.md'])
    for (const name of names) put(`skills/${name}/SKILL.md`, 'Second, longer.')
    expect(await prepare()).toEqual({ changed: 12, left: 0 })
    expect(there('skills/a/SKILL.md')).toBe('Second, longer.')
  })

  it('in an update is no change of the account\'s, and what the account changed since is', async () => {
    for (const name of ['a', 'b', 'c']) put(`skills/${name}/SKILL.md`, 'First.')
    await prepare()
    for (const name of ['a', 'b', 'c']) put(`skills/${name}/SKILL.md`, 'Second, longer.')
    seen.fails['c/SKILL.md'] = 'ENOSPC'
    await expect(prepare()).rejects.toMatchObject({ code: 'ENOSPC' })
    seen.fails = {}
    put('skills/b/SKILL.md', 'The account\'s.', home)
    expect(await prepare()).toEqual({ changed: 1, left: 0 })
    for (const name of ['a', 'b', 'c']) put(`skills/${name}/SKILL.md`, 'Third, longer still.')
    expect(await prepare()).toEqual({ changed: 2, left: 0 })
    expect([there('skills/a/SKILL.md'), there('skills/b/SKILL.md'), there('skills/c/SKILL.md')])
      .toEqual(['Third, longer still.', 'The account\'s.', 'Third, longer still.'])
  })

  it('by the end of its process is no change of the account\'s either: what it wrote and kept no hash of is known by its content', async () => {
    for (const name of ['a', 'b']) put(`skills/${name}/SKILL.md`, 'First.')
    put('settings.json', '{"model":"opus","theme":"dark"}')
    let kept = ''
    seen.meanwhile = () => { kept ||= readFileSync(recordFile(), 'utf8') }
    await prepare()
    writeFileSync(recordFile(), kept)
    put('skills/b/SKILL.md', 'The account\'s.', home)
    put('skills/b/SKILL.md.harness-part', 'Fir', home)
    put('settings.json', '{"model":"opus","theme":"light"}', home)
    expect(await prepare()).toEqual({ changed: 0, left: 0 })
    expect(readdirSync(join(home, 'skills/b'))).toEqual(['SKILL.md'])
    for (const name of ['a', 'b']) put(`skills/${name}/SKILL.md`, 'Second, longer.')
    put('settings.json', '{"model":"haiku","theme":"darker"}')
    expect(await prepare()).toEqual({ changed: 2, left: 0 })
    expect([there('skills/a/SKILL.md'), there('skills/b/SKILL.md')]).toEqual(['Second, longer.', 'The account\'s.'])
    expect(JSON.parse(there('settings.json')!)).toEqual({ model: 'haiku', theme: 'light' })
  })

  it('in a part whose file is gone from System default since: the part goes', async () => {
    put('skills/a/SKILL.md', 'First.')
    seen.fails['a/SKILL.md'] = 'ENOSPC'
    await expect(prepare()).rejects.toMatchObject({ code: 'ENOSPC' })
    put('skills/a/SKILL.md.harness-part', 'Fir', home)
    rmSync(join(source, 'skills'), { recursive: true })
    await prepare()
    expect(readdirSync(join(home, 'skills/a'))).toEqual([])
  })
})

describe('what is left out', () => {
  it('one file that can\'t be copied, and the rest comes; it is tried again at the next call', async () => {
    put('CLAUDE.md', 'Be short.')
    put('agents/tester.md', 'Test it.')
    seen.fails['CLAUDE.md'] = 'EACCES'
    expect(await prepare()).toEqual({ changed: 1, left: 1 })
    expect(logged.join('\n')).toMatch(/changed 1 · left out 1 \(EACCES 1\)/)
    seen.fails = {}
    expect(await prepare()).toEqual({ changed: 1, left: 0 })
    expect(there('CLAUDE.md')).toBe('Be short.')
  })

  it('past the files it may look at, it stops, and says so by count', async () => {
    for (let i = 0; i < 6; i++) put(`commands/c${i}.md`, 'A command.')
    expect(await prepare({ most: { files: 4, bytes: 1000 } })).toEqual({ changed: 4, left: 1 })
    expect(readdirSync(join(home, 'commands'))).toEqual(['c0.md', 'c1.md', 'c2.md', 'c3.md'])
    expect(logged.join('\n')).toMatch(/left out 1 \(past 4 files 1\)/)
    // The same ones at the next call.
    expect((await prepare({ most: { files: 4, bytes: 1000 } })).changed).toBe(0)
  })

  it('folders with nothing in them count too, so a tree of them ends', async () => {
    for (let i = 0; i < 6; i++) mkdirSync(join(source, `skills/s${i}/deep`), { recursive: true })
    put('skills/z/SKILL.md', 'A skill.')
    expect(await prepare({ most: { files: 4, bytes: 1000 } })).toEqual({ changed: 0, left: 1 })
  })

  it('a file that would take it past 200 MB, by count, and what fits still comes', async () => {
    put('skills/model/weights.bin', '')
    truncateSync(join(source, 'skills/model/weights.bin'), 200 * 1024 * 1024 + 1)
    put('skills/review/SKILL.md', 'Review it.')
    expect(await prepare()).toEqual({ changed: 1, left: 1 })
    expect(readdirSync(join(home, 'skills'))).toEqual(['review'])
    expect(logged.join('\n')).toMatch(/left out 1 \(past 200 MB 1\)/)
  })
})

describe('on a disk that does not answer', () => {
  const ends = { timeout: 10_000 }

  it('what a link leads to, and the settings, are left out by count, and the rest comes', ends, async () => {
    put('CLAUDE.md', 'Be short.')
    put('settings.json', '{"model":"a-model"}')
    mkdirSync(join(source, 'skills'))
    put('dotfiles/a/SKILL.md', 'A skill.', person)
    linkFolder(join(person, 'dotfiles/a'), join(source, 'skills/away'))
    Object.assign(silentDisk, { path: join(person, 'dotfiles/a'), asks: ['stat', 'realpath'] })
    expect(await prepare()).toEqual({ changed: 2, left: 1 })
    answers()
    put('CLAUDE.md', 'Be very short.')
    put('settings.json', '{"model":"another"}')
    Object.assign(silentDisk, { path: join(source, 'settings.json'), asks: ['open'] })
    rmSync(join(source, 'skills/away'))
    expect(await prepare()).toEqual({ changed: 1, left: 1 })
    expect(there('CLAUDE.md')).toBe('Be very short.')
  })

  it('what a link says is left out by count', ends, async () => {
    put('CLAUDE.md', 'Be short.')
    mkdirSync(join(source, 'skills'))
    put('dotfiles/a/SKILL.md', 'A skill.', person)
    linkFolder(join(person, 'dotfiles/a'), join(source, 'skills/away'))
    Object.assign(silentDisk, { path: join(source, 'skills/away'), asks: ['readlink'] })
    expect(await prepare()).toEqual({ changed: 1, left: 1 })
  })

  it('a file that may have come, as the call before was cut short, is left out by count', ends, async () => {
    put('CLAUDE.md', 'Be short.')
    await prepare()
    const kept = JSON.parse(readFileSync(recordFile(), 'utf8'))
    delete kept.files['CLAUDE.md'].hash
    kept.files['CLAUDE.md'].begun = true
    writeFileSync(recordFile(), JSON.stringify(kept))
    Object.assign(silentDisk, { path: join(source, 'CLAUDE.md'), asks: ['open'] })
    expect(await prepare()).toEqual({ changed: 0, left: 1 })
    answers()
    put('CLAUDE.md', 'Be very short.')
    expect(await prepare()).toEqual({ changed: 0, left: 0 })
  })

  it('a file that may have come in a call cut short is known again once its disk answers', ends, async () => {
    put('skills/a/SKILL.md', 'First.')
    await prepare()
    const kept = JSON.parse(readFileSync(recordFile(), 'utf8'))
    delete kept.files['skills/a/SKILL.md'].hash
    kept.files['skills/a/SKILL.md'].begun = true
    writeFileSync(recordFile(), JSON.stringify(kept))
    silentDisk.path = join(source, 'skills/a')
    expect(await prepare()).toEqual({ changed: 0, left: 1 })
    await answers()
    expect(await prepare()).toEqual({ changed: 0, left: 0 })
    put('skills/a/SKILL.md', 'Second, longer.')
    expect(await prepare()).toEqual({ changed: 1, left: 0 })
  })

  it('what it has is not forgotten for it, however much else there is', ends, async () => {
    for (let i = 0; i < 5; i++) put(`skills/a/${i}.md`, 'First.')
    await prepare()
    silentDisk.path = join(source, 'skills/a')
    put('CLAUDE.md', 'Be short.')
    const most = { files: 2, bytes: 1000 }
    expect(await prepare({ most })).toEqual({ changed: 1, left: 1 })
    await answers()
    put('skills/a/0.md', 'Second, longer.')
    expect((await prepare()).changed).toBe(1)
  })

  it.skipIf(!canLinkFiles)('five links that lead to one volume hold one file thread, and the rest comes', ends, async () => {
    put('CLAUDE.md', 'Be short.')
    put('skills/z/SKILL.md', 'Last.')
    for (const name of ['a', 'b', 'c', 'd', 'e']) symlinkSync(join(VOLUME, name), join(source, 'skills', name), 'dir')
    silentDisk.path = VOLUME
    expect(await prepare()).toEqual({ changed: 2, left: 5 })
    expect([there('skills/z/SKILL.md'), silentDisk.most]).toEqual(['Last.', 1])
  })

  it('the account\'s own folder ends the call', ends, async () => {
    put('CLAUDE.md', 'Be short.')
    silentDisk.path = home
    await expect(prepare()).rejects.toMatchObject({ code: 'ETIMEDOUT' })
  })

  it('one skill is left out by count, and the rest comes, at the next call too', ends, async () => {
    for (const name of ['a', 'b', 'c']) put(`skills/${name}/SKILL.md`, name)
    silentDisk.path = join(source, 'skills/b')
    expect(await prepare()).toEqual({ changed: 2, left: 1 })
    put('skills/c/SKILL.md', 'Changed.')
    expect(await prepare()).toEqual({ changed: 1, left: 1 })
    expect([there('skills/a/SKILL.md'), there('skills/c/SKILL.md')]).toEqual(['a', 'Changed.'])
  })

  it('System default\'s folder itself ends the call', ends, async () => {
    put('CLAUDE.md', 'Be short.')
    silentDisk.path = source
    await expect(prepare()).rejects.toMatchObject({ code: 'ETIMEDOUT' })
    expect(there('CLAUDE.md')).toBeNull()
  })
})

describe('whose folder it is', () => {
  it('a folder the person made is not opened, nor is System default', async () => {
    put('CLAUDE.md', 'Be short.')
    expect(await prepare({}, account({ made: false }))).toEqual({ changed: 0, left: 0 })
    expect(await prepare({}, account({ made: true, home: null }))).toEqual({ changed: 0, left: 0 })
    expect([readdirSync(home), readdirSync(dataDir), seen.opened]).toEqual([[], [], []])
  })

  it('one that was deleted by hand is not made again', async () => {
    put('CLAUDE.md', 'Be short.')
    renameSync(home, `${home}-moved`)
    expect(await prepare()).toEqual({ changed: 0, left: 0 })
    expect(existsSync(home)).toBe(false)
  })

  // A Remove deletes it (folders.ts): a setup from the switcher at the same time would write into it as it goes.
  it('one a Remove is taking off is not opened', async () => {
    put('CLAUDE.md', 'Be short.')
    expect(await prepare({ leaving: (id) => id === account().id })).toEqual({ changed: 0, left: 0 })
    expect([readdirSync(home), readdirSync(dataDir), seen.opened]).toEqual([[], [], []])
  })

  // A Remove that comes while a setup is under way moves the folder to a private name to walk it (folderRemoval.ts). The
  // setup writes on by the folder's path: made again there, it would be the folder of no account.
  it('one taken away while its setup is under way is not made again', async () => {
    // More than are copied at once: the rest begin once it is gone, each in a folder of its own.
    for (const name of [...'abcdefgh']) put(`skills/${name}/SKILL.md`, name)
    let gone = false
    seen.meanwhile = () => {
      if (!gone) renameSync(home, `${home}-walked`)
      gone = true
    }
    await prepare()
    expect(existsSync(home)).toBe(false)
  })
})

describe('calls at once', () => {
  it('of one account are one run, and its answer is both\'s; the one after it is a run of its own', async () => {
    put('CLAUDE.md', 'Be short.')
    const answers = await Promise.all([prepare(), prepare()])
    expect(answers).toEqual([{ changed: 1, left: 0 }, { changed: 1, left: 0 }])
    expect(seen.copied).toHaveLength(1)
    put('CLAUDE.md', 'Be shorter.')
    expect(await prepare()).toEqual({ changed: 1, left: 0 })
  })

  it('that fail are over for the next one too', async () => {
    put('CLAUDE.md', 'Be short.')
    seen.fails['CLAUDE.md'] = 'ENOSPC'
    const ends = await Promise.allSettled([prepare(), prepare()])
    expect(ends.map((end) => end.status)).toEqual(['rejected', 'rejected'])
    seen.fails = {}
    expect(await prepare()).toEqual({ changed: 1, left: 0 })
  })

  it('of two accounts each get the setup', async () => {
    put('CLAUDE.md', 'Be short.')
    const second = join(root, 'accounts', '2')
    mkdirSync(second)
    await Promise.all([prepare(), prepare({}, account({ id: 'fedcba9876543210', home: second }))])
    expect([there('CLAUDE.md'), readFileSync(join(second, 'CLAUDE.md'), 'utf8')]).toEqual(['Be short.', 'Be short.'])
  })
})

it('the log has counts and a time, and no name, folder or word of the person\'s', async () => {
  put('skills/made-up-name/SKILL.md', 'made-up-words')
  put('settings.json', '{"made-up-words": ')
  await prepare()
  expect(logged).toHaveLength(1)
  expect(logged[0]).toMatch(/^\[accounts\] claude setup · changed 1 · left out 1 \(SyntaxError 1\) · \d+ ms$/)
})
