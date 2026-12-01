// Which Codex homes are temporary, for the dial's setup. The open scan finds the home of every Codex it sees running, so
// a test's or a tool's throwaway home looked like the person's own: on 2026-11-30 an eval's homes were set up, which must
// stay exactly as the eval made them. A home under the system's temporary folders belongs to what made it. Judged by
// where it is and nothing else, so no file in it is looked at.
import { posix } from 'node:path'

/** Real paths, and how this platform compares them. */
export interface TemporaryRoots { readonly roots: readonly string[]; readonly ignoreCase: boolean }

/** Windows has none because the scan gives no home there. */
const SYSTEM: Partial<Record<NodeJS.Platform, readonly string[]>> = {
  darwin: ['/private/tmp', '/private/var/tmp', '/private/var/folders'],
  linux: ['/tmp', '/var/tmp', '/dev/shm'],
}

/** Worked out once a process start. [realpath] throws for a path that does not resolve. */
export function temporaryRoots(at: { platform: NodeJS.Platform; tmpdir: string; home: string; realpath(path: string): string }): TemporaryRoots {
  const ignoreCase = at.platform === 'darwin'
  const system = SYSTEM[at.platform]
  if (!system) return { roots: [], ignoreCase }
  const real = (path: string): string | null => {
    try { return at.realpath(path) } catch { return null }
  }
  const home = real(at.home) ?? at.home
  // A relative TMPDIR would name a folder under wherever the daemon was started.
  const paths = posix.isAbsolute(at.tmpdir) ? [...system, at.tmpdir] : system
  const roots = new Set<string>()
  for (const path of paths) {
    const root = real(path)
    // A root that holds the person's home (TMPDIR set to it, a container's account under /tmp) would make every home
    // of theirs temporary.
    if (root !== null && !underRoot(home, { roots: [root], ignoreCase })) roots.add(root)
  }
  return { roots: [...roots], ignoreCase }
}

/** [path] is a root or under one: strings alone, no file is read. */
export function underRoot(path: string, temporary: TemporaryRoots): boolean {
  const asked = folded(path, temporary)
  return temporary.roots.some((root) => {
    const folder = folded(root, temporary)
    // Whole segments, so `/tmpx` is not under `/tmp`. The filesystem root already ends with its `/`.
    return asked === folder || asked.startsWith(folder === '/' ? folder : `${folder}/`)
  })
}

/** The same path as this platform compares them. */
export function samePath(a: string, b: string, temporary: TemporaryRoots): boolean {
  return folded(a, temporary) === folded(b, temporary)
}

function folded(path: string, { ignoreCase }: TemporaryRoots): string {
  return ignoreCase ? path.toLowerCase() : path
}
