import { posix } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { samePath, temporaryRoots, underRoot } from './codexTemporaryHome.js'

/** Real paths from a table, so every platform's case runs on every platform: [links] lead elsewhere, [gone] do not
 *  resolve, and any other path is its own. */
const at = (
  platform: NodeJS.Platform, tmpdir: string, home: string,
  { links = {}, gone = [] }: { links?: Record<string, string>; gone?: string[] } = {},
) => ({
  platform,
  tmpdir,
  home,
  realpath: vi.fn((path: string) => {
    if (gone.includes(path)) throw new Error(`ENOENT: ${path}`)
    return links[path] ?? path
  }),
})

const roots = (...args: Parameters<typeof at>): readonly string[] => temporaryRoots(at(...args)).roots

const macTmpdir = { links: { '/var/folders/ab/T': '/private/var/folders/ab/T' } }
const LINUX = ['/tmp', '/var/tmp', '/dev/shm']

describe('a temporary Codex home', () => {
  it('the roots of each platform', () => {
    expect(temporaryRoots(at('darwin', '/var/folders/ab/T', '/Users/a', macTmpdir))).toEqual({
      roots: ['/private/tmp', '/private/var/tmp', '/private/var/folders', '/private/var/folders/ab/T'],
      ignoreCase: true,
    })
    expect(temporaryRoots(at('linux', '/tmp', '/home/a'))).toEqual({ roots: LINUX, ignoreCase: false })
    expect(roots('linux', '/data/t', '/home/a')).toEqual([...LINUX, '/data/t'])
    // Two roots that are one folder count once, at the first one's place.
    expect(roots('linux', '/data/t', '/home/a', { links: { '/var/tmp': '/tmp', '/data/t': '/dev/shm' } }))
      .toEqual(['/tmp', '/dev/shm'])
    for (const none of [
      at('win32', 'C:\\Users\\a\\AppData\\Local\\Temp', 'C:\\Users\\a'),
      at('freebsd', '/tmp', '/home/a'),
    ]) {
      expect(temporaryRoots(none)).toEqual({ roots: [], ignoreCase: false })
      expect(none.realpath).not.toHaveBeenCalled()
    }
  })

  it('a root that does not resolve is left out', () => {
    expect(roots('linux', '/data/t', '/home/a', { gone: ['/dev/shm'] })).toEqual(['/tmp', '/var/tmp', '/data/t'])
    expect(roots('linux', '/data/t', '/home/a', { gone: ['/data/t'] })).toEqual(LINUX)
  })

  it('a relative TMPDIR is ignored', () => {
    for (const tmpdir of ['tmp', '', './t']) {
      // It would resolve, from wherever the daemon was started.
      const relative = at('linux', tmpdir, '/home/a', { links: { [tmpdir]: '/srv/t' } })
      expect(temporaryRoots(relative).roots, tmpdir).toEqual(LINUX)
    }
  })

  it('a root that is, or holds, the home is dropped', () => {
    for (const tmpdir of ['/home/a', '/home', '/']) expect(roots('linux', tmpdir, '/home/a'), tmpdir).toEqual(LINUX)
    // A container's account under /tmp, with a temporary folder of its own beside its home.
    expect(roots('linux', '/tmp/box/t', '/tmp/box/home')).toEqual(['/var/tmp', '/dev/shm', '/tmp/box/t'])
    // By where each really is.
    expect(roots('linux', '/tmp', '/home/a', { links: { '/home/a': '/var/tmp/a' } })).toEqual(['/tmp', '/dev/shm'])
    expect(roots('linux', '/t', '/home/a', { links: { '/t': '/home' } })).toEqual(LINUX)
    expect(roots('darwin', '/private/var/tmp', '/Private/TMP/a')).toEqual(['/private/var/tmp', '/private/var/folders'])
    // A home that does not resolve is taken as it is.
    expect(roots('linux', '/tmp', '/tmp/a', { gone: ['/tmp/a'] })).toEqual(['/var/tmp', '/dev/shm'])
    // Inside the home, or only sharing its first letters.
    expect(roots('linux', '/home/a/tmp', '/home/a')).toEqual([...LINUX, '/home/a/tmp'])
    expect(roots('linux', '/home/ab', '/home/abc')).toEqual([...LINUX, '/home/ab'])
  })

  it('under a root', () => {
    for (const temporary of [
      temporaryRoots(at('darwin', '/var/folders/ab/T', '/Users/a', macTmpdir)),
      temporaryRoots(at('linux', '/data/t', '/home/a')),
    ]) {
      expect(temporary.roots).toHaveLength(4)
      for (const root of temporary.roots) {
        for (const path of [root, `${root}/x`, `${root}/x/y`]) expect(underRoot(path, temporary), path).toBe(true)
        // Each root alone: the temporary folder macOS gives is itself under another root.
        const alone = { ...temporary, roots: [root] }
        for (const path of [root, `${root}/x`]) expect(underRoot(path, alone), path).toBe(true)
        for (const path of [`${root}x`, posix.dirname(root), '/']) expect(underRoot(path, alone), path).toBe(false)
      }
      expect(underRoot('/srv/x', temporary)).toBe(false)
    }
    expect(underRoot('/Private/TMP/x', { roots: ['/private/tmp'], ignoreCase: true })).toBe(true)
    expect(underRoot('/private/tmp/x', { roots: ['/Private/TMP'], ignoreCase: true })).toBe(true)
    expect(underRoot('/TMP/x', { roots: LINUX, ignoreCase: false })).toBe(false)
    for (const ignoreCase of [true, false]) {
      for (const path of ['/tmp/x', '/tmp', '/']) expect(underRoot(path, { roots: [], ignoreCase })).toBe(false)
    }
  })

  it('the same path', () => {
    for (const ignoreCase of [true, false]) {
      const temporary = { roots: [], ignoreCase }
      expect(samePath('/a/b', '/a/b', temporary)).toBe(true)
      expect(samePath('/A/b', '/a/B', temporary)).toBe(ignoreCase)
      expect(samePath('/a', '/a/b', temporary)).toBe(false)
      expect(samePath('/a/b', '/a', temporary)).toBe(false)
    }
  })
})
