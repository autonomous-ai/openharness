import { execFile } from 'node:child_process'
import { open, opendir, realpath, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { checkFolder } from './folderCheck.js'
import { folderFirst } from './folderFirst.js'
import { insideGitCheckout, ownSettings } from './gitProject.js'
import { gitPath } from './gitOnPath.js'
import { withinRoots } from './pathContainment.js'
import { accountHome } from './accountHome.js'

const exec = promisify(execFile)

/** Existing local content only. Paths/README symlinks stay inside the browsable
 * home or an agent's known workspace, unless the account's owner asks, who may choose
 * [anywhere]; all Git commands are read-only/bounded, and run no program that the
 * repository's own settings name: a person only looks at the folder. */
export async function projectPreview(path: string, knownRoots: string[] = [], anywhere = false) {
  if (!isAbsolute(path) || path.length > 4096 || /[\x00-\x1f\x7f]/.test(path)) return { error: 'INVALID_PATH' }
  // A person's request, asked with a call before any other on the folder: on Windows in the core's process, where a call
  // on a share whose computer does not answer holds a pool thread for 43 s (lib/folderCheck.ts).
  if (await folderFirst(path, anywhere) === 'not-answering') return { error: 'UNREADABLE' }
  try {
    const target = await realpath(path)
    if (!anywhere && !(await withinRoots(target, [accountHome(), ...knownRoots], checkFolder))) return { error: 'FORBIDDEN' }
    if (!(await stat(target)).isDirectory()) return { error: 'NOT_FOUND' }
    const files: string[] = []
    let readme: string | undefined
    const directory = await opendir(target)
    let seen = 0
    for await (const entry of directory) {
      if (!entry.name.startsWith('.')) files.push(entry.name)
      if (!readme && entry.isFile() && /^readme(?:\.(?:md|markdown|txt))?$/i.test(entry.name)) {
        const file = await open(join(target, entry.name), constants.O_RDONLY | constants.O_NOFOLLOW)
        try {
          const buffer = Buffer.alloc(32 * 1024)
          const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
          const bytes = buffer.subarray(0, bytesRead)
          if (!bytes.includes(0)) readme = bytes.toString('utf8')
        } finally { await file.close() }
      }
      if (++seen >= 200) break
    }
    // Any folder the picker previews, a checkout or not (insideGitCheckout).
    const checkout = await insideGitCheckout(target)
    const git = async (args: string[]) => {
      if (!checkout) return undefined
      try {
        return (await exec(await gitPath(), ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'safe.bareRepository=explicit', '-c', 'log.showSignature=false', '-C', target, ...args], {
          timeout: 2000, maxBuffer: 32 * 1024,
          // Without the GIT_* the daemon may have inherited, so git finds what insideGitCheckout found. No protocol: what a
          // partial clone left out would be fetched, by the ssh its settings name.
          env: Object.fromEntries(Object.entries({ ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_ALLOW_PROTOCOL: 'none' })
            .filter(([key]) => !['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_NAMESPACE', 'GIT_PREFIX'].includes(key))),
        })).stdout.trim()
      } catch { return undefined }
    }
    // Git compares a changed file through its filter, a program: with one of the repository's own, or one it has Git LFS
    // start, nothing is counted.
    const filtered = checkout && (await ownSettings(target))?.some((key) => /^(?:filter|lfs\.extension)\./.test(key)) !== false
    const [branch, status, last, authors] = await Promise.all([
      git(['symbolic-ref', '--quiet', '--short', 'HEAD']),
      // `dirty`: a repository inside this one has filters of its own.
      filtered ? undefined : git(['status', '--porcelain=v1', '--untracked-files=no', '--ignore-submodules=dirty']),
      git(['log', '-1', '--format=%s%n%an%n%aI']),
      git(['log', '-100', '--format=%an']),
    ])
    const commit = last?.split('\n')
    return { path: target, readme, files: files.sort().slice(0, 12), branch,
      ...(status !== undefined ? { changedFiles: status ? status.split('\n').length : 0 } : {}),
      ...(commit && commit.length >= 3 ? { commit: { subject: commit[0], author: commit[1], date: commit[2] } } : {}),
      contributors: authors ? [...new Set(authors.split('\n'))].slice(0, 5) : [],
    }
  } catch { return { error: 'UNREADABLE' } }
}
