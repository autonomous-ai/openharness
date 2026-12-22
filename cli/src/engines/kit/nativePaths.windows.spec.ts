// NativePaths on Windows paths, on any OS: the file system is a fixture of what Node's lstat answers on NTFS
// (the Windows VM, 2026-10-16: files 0o100666, folders 0o40666, uid 0, a junction reported as a symbolic link).
import * as fs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IdentityReadUnavailable } from './identityScan.js'
import { NativeEvidenceBudget } from './nativeEvidence.js'
import { NativePaths } from './nativePaths.js'
import { CLAUDE_HISTORY_FOLDERS, CODEX_HISTORY_FOLDERS, historyRoots } from './claudeHistoryLink.js'
import { harnessPath } from '../../config/harnessHome.js'
import { accountHome } from '../../lib/accountHome.js'
import { join } from 'node:path'

vi.mock('node:fs', async (original) => ({ ...await original<typeof fs>(), lstatSync: vi.fn(), readlinkSync: vi.fn(), realpathSync: Object.assign(vi.fn(), { native: vi.fn() }) }))

type Kind = 'dir' | 'file' | 'link'
const tree = new Map<string, { kind: Kind; ino: number; target?: string }>([
  ['C:\\', { kind: 'dir', ino: 1 }],
  ['C:\\Users', { kind: 'dir', ino: 2 }],
  ['C:\\Users\\u', { kind: 'dir', ino: 3 }],
  ['C:\\Users\\u\\.claude', { kind: 'dir', ino: 4 }],
  ['C:\\Users\\u\\.claude\\settings.json', { kind: 'file', ino: 5 }],
  ['C:\\Users\\u\\dotfiles', { kind: 'link', ino: 6, target: 'D:\\dotfiles\\' }],
  // An added account's folder, whose history folders are System default's, linked (accounts/claudeHistory.ts).
  ['C:\\Users\\u\\.harness', { kind: 'dir', ino: 10 }],
  ['C:\\Users\\u\\.harness\\claude-profiles', { kind: 'dir', ino: 11 }],
  ['C:\\Users\\u\\.harness\\claude-profiles\\1', { kind: 'dir', ino: 12 }],
  ['C:\\Users\\u\\.harness\\claude-profiles\\1\\projects', { kind: 'link', ino: 13, target: 'C:\\Users\\u\\.claude\\projects\\' }],
  ['C:\\Users\\u\\.harness\\claude-profiles\\1\\transcripts', { kind: 'link', ino: 14, target: '\\\\?\\C:\\Users\\u\\.claude\\transcripts' }],
  ['C:\\Users\\u\\.harness\\claude-profiles\\1\\skills', { kind: 'link', ino: 15, target: 'C:\\Users\\u\\.claude\\skills' }],
  ['C:\\Users\\u\\.harness\\claude-profiles\\1\\todos', { kind: 'link', ino: 16, target: 'C:\\Users\\u\\.claude\\projects' }],
  ['C:\\Users\\u\\.harness\\claude-profiles\\1\\plans', { kind: 'link', ino: 17, target: 'D:\\elsewhere\\plans' }],
  ['C:\\Users\\u\\.harness\\claude-profiles\\1\\tasks', { kind: 'link', ino: 18, target: 'C:\\Users\\u\\.claude\\tasks' }],
  ['C:\\Users\\u\\.harness\\claude-profiles\\1\\paste-cache', { kind: 'link', ino: 19, target: 'C:\\Users\\u\\.claude\\paste-cache' }],
  ['C:\\Users\\u\\.claude\\projects', { kind: 'dir', ino: 20 }],
  ['C:\\Users\\u\\.claude\\projects\\p', { kind: 'dir', ino: 21 }],
  ['C:\\Users\\u\\.claude\\projects\\p\\s.jsonl', { kind: 'file', ino: 22 }],
  ['C:\\Users\\u\\.claude\\projects\\p\\deeper', { kind: 'link', ino: 23, target: 'C:\\Users\\u\\dotfiles' }],
  ['C:\\Users\\u\\.claude\\transcripts', { kind: 'dir', ino: 24 }],
  ['C:\\Users\\u\\.claude\\skills', { kind: 'dir', ino: 25 }],
  ['C:\\Users\\u\\.claude\\tasks', { kind: 'link', ino: 26, target: 'D:\\tasks' }],
  ['C:\\Users\\u\\.claude\\paste-cache', { kind: 'file', ino: 27 }],
  ['C:\\Users\\u\\elsewhere', { kind: 'dir', ino: 28 }],
  ['C:\\Users\\u\\elsewhere\\projects', { kind: 'link', ino: 29, target: 'C:\\Users\\u\\.claude\\projects' }],
  // An added Codex account's, whose conversations and writer locks are System default's, linked (accounts/codexHistory.ts).
  ['C:\\Users\\u\\.codex', { kind: 'dir', ino: 30 }],
  ['C:\\Users\\u\\.codex\\sessions', { kind: 'dir', ino: 31 }],
  ['C:\\Users\\u\\.codex\\sessions\\r.jsonl', { kind: 'file', ino: 32 }],
  ['C:\\Users\\u\\.codex\\archived_sessions', { kind: 'dir', ino: 33 }],
  ['C:\\Users\\u\\.codex\\thread-writer-locks', { kind: 'dir', ino: 34 }],
  ['C:\\Users\\u\\.harness\\codex-profiles', { kind: 'dir', ino: 35 }],
  ['C:\\Users\\u\\.harness\\codex-profiles\\1', { kind: 'dir', ino: 36 }],
  ['C:\\Users\\u\\.harness\\codex-profiles\\1\\sessions', { kind: 'link', ino: 37, target: 'C:\\Users\\u\\.codex\\sessions\\' }],
  ['C:\\Users\\u\\.harness\\codex-profiles\\1\\archived_sessions', { kind: 'link', ino: 38, target: '\\\\?\\C:\\Users\\u\\.codex\\archived_sessions' }],
  ['C:\\Users\\u\\.harness\\codex-profiles\\1\\thread-writer-locks', { kind: 'link', ino: 39, target: 'C:\\Users\\u\\.codex\\thread-writer-locks' }],
  ['C:\\Users\\u\\.harness\\codex-profiles\\1\\projects', { kind: 'link', ino: 40, target: 'C:\\Users\\u\\.claude\\projects' }],
  ['C:\\Users\\u\\.harness\\codex-profiles\\1\\memories', { kind: 'link', ino: 41, target: 'C:\\Users\\u\\.codex\\memories' }],
  ['C:\\Users\\u\\.harness\\claude-profiles\\1\\sessions', { kind: 'link', ino: 42, target: 'C:\\Users\\u\\.codex\\sessions' }],
  // Repointed to another computer, or to a device: never asked of Windows, which would hold the core until it gives up.
  ['C:\\Users\\u\\.harness\\codex-profiles\\2', { kind: 'dir', ino: 43 }],
  ['C:\\Users\\u\\.harness\\codex-profiles\\2\\sessions', { kind: 'link', ino: 44, target: '\\\\server\\share\\sessions' }],
  ['C:\\Users\\u\\.harness\\codex-profiles\\2\\archived_sessions', { kind: 'link', ino: 45, target: '\\\\?\\UNC\\server\\share\\archived_sessions' }],
  ['C:\\Users\\u\\.harness\\codex-profiles\\2\\thread-writer-locks', { kind: 'link', ino: 46, target: '\\\\.\\C:\\Users\\u\\.codex\\thread-writer-locks' }],
  // A home with a short (8.3) name too, as a GitHub runner's: C:\Users\RUNNER~1 is C:\Users\runneradmin.
  ...['runneradmin', 'RUNNER~1'].flatMap((home): [string, { kind: Kind; ino: number; target?: string }][] => [
    [`C:\\Users\\${home}`, { kind: 'dir', ino: 50 }],
    [`C:\\Users\\${home}\\.codex`, { kind: 'dir', ino: 51 }],
    [`C:\\Users\\${home}\\.codex\\sessions`, { kind: 'dir', ino: 52 }],
    [`C:\\Users\\${home}\\.codex\\sessions\\r.jsonl`, { kind: 'file', ino: 53 }],
    [`C:\\Users\\${home}\\.harness`, { kind: 'dir', ino: 54 }],
    [`C:\\Users\\${home}\\.harness\\codex-profiles`, { kind: 'dir', ino: 55 }],
    [`C:\\Users\\${home}\\.harness\\codex-profiles\\1`, { kind: 'dir', ino: 56 }],
    [`C:\\Users\\${home}\\.harness\\codex-profiles\\1\\sessions`, { kind: 'link', ino: 57, target: 'C:\\Users\\RUNNER~1\\.codex\\sessions' }],
  ]),
])
/** Windows' own name of a path: the long one of each short (8.3) name in it. */
const longName = (path: string): string => {
  if (!tree.has(String(path))) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
  return String(path).replace(/^C:\\Users\\RUNNER~1(?=\\|$)/, 'C:\\Users\\runneradmin')
}
const stat = (kind: Kind, ino: number) => ({
  dev: 7n, ino: BigInt(ino), mode: kind === 'dir' ? 0o40666n : 0o100666n, uid: 0n, size: 0n, mtimeNs: 1n, ctimeNs: 1n,
  isDirectory: () => kind === 'dir', isFile: () => kind === 'file', isSymbolicLink: () => kind === 'link',
})
beforeEach(() => {
  vi.mocked(fs.lstatSync).mockImplementation(((path: string) => {
    const node = tree.get(String(path))
    if (!node) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' })
    return stat(node.kind, node.ino)
  }) as never)
  vi.mocked(fs.readlinkSync).mockImplementation(((path: string) => tree.get(String(path))!.target!) as never)
  vi.mocked(fs.realpathSync.native).mockImplementation(longName as never)
})
afterEach(() => { vi.mocked(fs.lstatSync).mockReset(); vi.mocked(fs.readlinkSync).mockReset(); vi.mocked(fs.realpathSync.native).mockReset() })
const HISTORY = [
  { profiles: 'C:\\Users\\u\\.harness\\claude-profiles', systemDefault: 'C:\\Users\\u\\.claude', folders: CLAUDE_HISTORY_FOLDERS },
  { profiles: 'C:\\Users\\u\\.harness\\codex-profiles', systemDefault: 'C:\\Users\\u\\.codex', folders: CODEX_HISTORY_FOLDERS },
]
const paths = () => new NativePaths(new NativeEvidenceBudget(), 'win32', HISTORY)
const ACCOUNT = 'C:\\Users\\u\\.harness\\claude-profiles\\1'

describe('NativePaths on Windows', () => {
  it('walks a drive path component by component from its root', () => {
    const walker = paths()
    expect(walker.resolveSync('C:\\Users\\u\\.claude\\settings.json')?.path).toBe('C:\\Users\\u\\.claude\\settings.json')
    expect(walker.snapshot().map((fact) => fact.path)).toEqual(['C:\\', 'C:\\Users', 'C:\\Users\\u', 'C:\\Users\\u\\.claude', 'C:\\Users\\u\\.claude\\settings.json'])
  })

  it('reads a lower-case drive and forward slashes as the same path', () => {
    expect(paths().resolveSync('c:/Users/u/.claude/settings.json')?.path).toBe('C:\\Users\\u\\.claude\\settings.json')
  })

  it('reports a missing leaf as absent when absence is allowed', () => {
    const walker = paths()
    expect(walker.resolveSync('C:\\Users\\u\\.claude\\hooks.json', true)).toBeNull()
    expect(walker.absentLeaf('C:\\Users\\u\\.claude\\hooks.json')).toBe(true)
    expect(() => paths().resolveSync('C:\\Users\\u\\.claude\\hooks.json')).toThrow(IdentityReadUnavailable)
  })

  it('refuses a link or junction on the way instead of following it', () => {
    expect(() => paths().resolveSync('C:\\Users\\u\\dotfiles\\settings.json', true)).toThrow(/reparse point/)
    expect(fs.readlinkSync).toHaveBeenCalledTimes(1)
  })

  it.each(['\\\\server\\share\\settings.json', '\\\\?\\C:\\Users\\u', 'C:relative\\settings.json', '/Users/u/.claude',
    '\\\\.\\C:\\Users\\u', '\\Users\\u\\.claude', 'C:\\Users\\u\\.claude\\settings.json:stream', 'C:\\Users\\u\\.claude\\settings.json::$DATA'])(
    'refuses a path that is not on a drive: %s', (path) => {
      expect(() => paths().resolveSync(path, true)).toThrow(IdentityReadUnavailable)
    })

  it('stops a membership walk at the drive root', () => {
    const walker = paths()
    walker.resolveSync('C:\\Users\\u\\.claude\\settings.json')
    expect(walker.within('C:\\Users\\u\\.claude\\settings.json', [stat('dir', 99) as never])).toBe(false)
    expect(walker.within('C:\\Users\\u\\.claude\\settings.json', [stat('dir', 3) as never])).toBe(true)
  })

  it('resolves . and .. lexically and stops .. at the drive root', () => {
    expect(paths().resolveSync('C:\\Users\\.\\u\\..\\u\\.claude')?.path).toBe('C:\\Users\\u\\.claude')
    expect(paths().resolveSync('C:\\..\\..\\Users')?.path).toBe('C:\\Users')
    expect(paths().resolveSync('C:\\..')?.path).toBe('C:\\')
  })

  it('retains the route outside a removed subtree and re-verifies only that', () => {
    const walker = paths()
    walker.resolveSync('C:\\Users\\u\\.claude\\settings.json')
    const verify = walker.retainOutside('C:\\Users\\u\\.claude')
    const removed = tree.get('C:\\Users\\u\\.claude\\settings.json')!
    tree.delete('C:\\Users\\u\\.claude\\settings.json')
    try { expect(() => verify()).not.toThrow() } finally { tree.set('C:\\Users\\u\\.claude\\settings.json', removed) }
    const ancestor = tree.get('C:\\Users\\u')!
    tree.set('C:\\Users\\u', { kind: 'dir', ino: 42 })
    try { expect(() => verify()).toThrow(/changed/) } finally { tree.set('C:\\Users\\u', ancestor) }
  })

  it("follows an added account's history folder, linked, to System default's same folder, and proves membership there", () => {
    const walker = paths()
    expect(walker.resolveSync(`${ACCOUNT}\\projects\\p\\s.jsonl`)?.path).toBe('C:\\Users\\u\\.claude\\projects\\p\\s.jsonl')
    expect(walker.resolveSync(`${ACCOUNT}\\projects`)).toMatchObject({ path: 'C:\\Users\\u\\.claude\\projects', info: { ino: 20n } })
    expect(walker.within(`${ACCOUNT}\\projects\\p\\s.jsonl`, [stat('dir', 20) as never])).toBe(true)
    // The link is part of the route: a later look sees it changed.
    expect(walker.snapshot().find((fact) => fact.path === `${ACCOUNT}\\projects`)?.alias?.target).toBe('C:\\Users\\u\\.claude\\projects\\')
    // As Windows can say a junction's target: from its device path.
    expect(paths().resolveSync(`${ACCOUNT}\\transcripts`)?.path).toBe('C:\\Users\\u\\.claude\\transcripts')
  })

  // #5900: a Codex account's conversations and writer locks are System default's too, and an agent's transcript is read there.
  it.each([['sessions\\r.jsonl', 'sessions\\r.jsonl'], ['archived_sessions', 'archived_sessions'], ['thread-writer-locks', 'thread-writer-locks']])(
    "follows an added Codex account's %s, linked, to System default's same folder", (rest, there) => {
      expect(paths().resolveSync(`C:\\Users\\u\\.harness\\codex-profiles\\1\\${rest}`)?.path).toBe(`C:\\Users\\u\\.codex\\${there}`)
    })

  // A GitHub runner's home is C:\Users\RUNNER~1 to the daemon, and an agent's row or a junction may say the long name.
  it.each([
    ['the account by its long name, the roots by the short one', 'runneradmin', 'RUNNER~1'],
    ['the account by its short name, the roots by the long one', 'RUNNER~1', 'runneradmin'],
  ])("follows a history link where %s, as one folder", (_, account, roots) => {
    const walker = new NativePaths(new NativeEvidenceBudget(), 'win32', [
      { profiles: `C:\\Users\\${roots}\\.harness\\codex-profiles`, systemDefault: `C:\\Users\\${roots}\\.codex`, folders: CODEX_HISTORY_FOLDERS },
    ])
    expect(walker.resolveSync(`C:\\Users\\${account}\\.harness\\codex-profiles\\1\\sessions\\r.jsonl`)?.path)
      .toBe(`C:\\Users\\${roots}\\.codex\\sessions\\r.jsonl`)
  })

  it.each(['sessions', 'archived_sessions', 'thread-writer-locks'])(
    "refuses a Codex account's %s linked to another computer or a device, and never asks Windows its name", (name) => {
      expect(() => paths().resolveSync(`C:\\Users\\u\\.harness\\codex-profiles\\2\\${name}`, true)).toThrow(/reparse point/)
      const target = tree.get(`C:\\Users\\u\\.harness\\codex-profiles\\2\\${name}`)!.target!
      expect(vi.mocked(fs.realpathSync.native).mock.calls.map(([path]) => String(path))).not.toContain(target)
    })

  it("does not take another folder for System default's by its long name", () => {
    const walker = new NativePaths(new NativeEvidenceBudget(), 'win32', [
      { profiles: 'C:\\Users\\RUNNER~1\\.harness\\codex-profiles', systemDefault: 'C:\\Users\\u\\.codex', folders: CODEX_HISTORY_FOLDERS },
    ])
    expect(() => walker.resolveSync('C:\\Users\\runneradmin\\.harness\\codex-profiles\\1\\sessions\\r.jsonl')).toThrow(/reparse point/)
  })

  it("takes the accounts Harness made and System default's folder as the daemon has them, each engine's", () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', '')
    vi.stubEnv('CODEX_HOME', '')
    try {
      expect(historyRoots()).toEqual([
        { profiles: harnessPath('claude-profiles'), systemDefault: join(accountHome(), '.claude'), folders: CLAUDE_HISTORY_FOLDERS },
        { profiles: harnessPath('codex-profiles'), systemDefault: join(accountHome(), '.codex'), folders: CODEX_HISTORY_FOLDERS },
      ])
      vi.stubEnv('CLAUDE_CONFIG_DIR', '/made/up/claude')
      vi.stubEnv('CODEX_HOME', '/made/up/codex')
      expect(historyRoots().map(({ systemDefault }) => systemDefault)).toEqual(['/made/up/claude', '/made/up/codex'])
    } finally { vi.unstubAllEnvs() }
  })

  it.each([
    ['a folder of the account that is not its history', `${ACCOUNT}\\skills`, /reparse point/],
    ["another of System default's folders", `${ACCOUNT}\\todos`, /reparse point/],
    ['a folder elsewhere', `${ACCOUNT}\\plans`, /reparse point/],
    ["System default's folder that is itself a link", `${ACCOUNT}\\tasks\\a.json`, /reparse point/],
    ["System default's that is no folder", `${ACCOUNT}\\paste-cache`, /not a directory/],
    ['a second link on the way', `${ACCOUNT}\\projects\\p\\deeper\\settings.json`, /reparse point/],
    ["a history folder's link outside Harness's accounts", 'C:\\Users\\u\\elsewhere\\projects\\p\\s.jsonl', /reparse point/],
    ["a Codex account's folder that is Claude Code's history", 'C:\\Users\\u\\.harness\\codex-profiles\\1\\projects', /reparse point/],
    ["a Codex account's folder that is not its conversations", 'C:\\Users\\u\\.harness\\codex-profiles\\1\\memories', /reparse point/],
    ["a Claude Code account's folder that is Codex's conversations", `${ACCOUNT}\\sessions`, /reparse point/],
  ])('refuses any other link: %s', (_, path, why) => {
    expect(() => paths().resolveSync(path, true)).toThrow(why)
  })

  it('does not take a step across a link as proof of membership', () => {
    const walker = paths()
    expect(() => walker.resolveSync('C:\\Users\\u\\dotfiles\\settings.json', true)).toThrow(/reparse point/)
    expect(() => walker.within('C:\\Users\\u\\dotfiles\\settings.json', [stat('dir', 99) as never])).toThrow(IdentityReadUnavailable)
  })
})
