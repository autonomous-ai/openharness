/** Resolve git's exclusion destination from bounded, retained local metadata, without spawning git. */
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { NativeFiles } from '../engines/kit/nativeFiles.js'
import type { FolderAnswer } from './folderCheck.js'
import { HandoffError, type HandoffGit } from './handoffAuthority.js'
import { readHandoffFile } from './handoffFiles.js'

const hold = (): never => { throw new HandoffError('HANDOFF_UNAVAILABLE') }

/** The route, yielding each folder a pointer (`.git`'s `gitdir:`, `commondir`) names before any call on it. */
function* walk(cwd: string): Generator<string, HandoffGit, void> {
  const paths = new NativeFiles(), files: HandoffGit['files'] = []
  const pointer = (path: string, prefix = ''): string => {
    const file = readHandoffFile(path, 16 * 1024)
    if (file.text === null || !file.text.startsWith(prefix)) return hold()
    const target = file.text.slice(prefix.length).trim()
    if (!target || /[\r\n\0]/.test(target)) return hold()
    files.push({ path, version: file.version! })
    return isAbsolute(target) ? target : resolve(dirname(path), target)
  }
  /** [target] located, once the driver has asked its folder. */
  function* hop(target: string) {
    yield target
    return paths.locate(target)
  }
  for (let at = cwd, hops = 0; ; at = dirname(at), hops++) {
    if (hops >= 128) return hold()
    const dot = paths.locate(join(at, '.git'), true)
    if (dot) {
      const git = dot.info.isDirectory() ? dot : dot.info.isFile() ? yield* hop(pointer(dot.path, 'gitdir:')) : null
      if (!git?.info.isDirectory()) return hold()
      const common = paths.locate(join(git.path, 'commondir'), true)
      const base = common ? yield* hop(pointer(common.path)) : git
      if (!base?.info.isDirectory()) return hold()
      return { exclude: join(base.path, 'info', 'exclude'), route: paths.paths.snapshot(), files }
    }
    if (dirname(at) === at) return { exclude: null, route: paths.paths.snapshot(), files }
  }
}

export function handoffGitRoute(cwd: string): HandoffGit {
  const route = walk(cwd)
  let step = route.next()
  while (!step.done) step = route.next()
  return step.value
}

/**
 * handoffGitRoute, each folder a pointer names asked first: a worktree on the local drive may name its repository on a
 * share (`gitdir: Z:\repo\.git\worktrees\w`), and on Windows the handoff runs in the core's process, where the route's
 * synchronous reads there hold the whole core for 43 s when that computer does not answer (lib/folderCheck.ts).
 */
export async function askedHandoffGitRoute(cwd: string, check: (path: string) => Promise<FolderAnswer>): Promise<HandoffGit> {
  const route = walk(cwd)
  let step = route.next()
  while (!step.done) {
    if (await check(step.value) === 'not-answering') return hold()
    step = route.next()
  }
  return step.value
}
