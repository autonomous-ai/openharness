/**
 * An account's history links lead straight to System default's (#6416). While Harness ran with an account's folder as System
 * default, an account added then was linked through that folder: the history is the right one for as long as the other
 * account is there, and with it removed each link led nowhere. So at a start such a link is made again, straight, where both
 * end at the one place. A folder, a link that ends elsewhere, and one that leads through no account's folder stay as they are.
 * Before an account's folder goes, the links through it are led to where they end, wherever that is.
 */
import { lstat, readlink, realpath, rename } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { errorKind } from '../lib/log.js'
import { within } from '../lib/pathContainment.js'
import { answered } from './answered.js'
import { HISTORY_FOLDERS, PROMPTS } from './claudeHistory.js'
import { CODEX_HISTORY_FOLDERS } from './codexHistory.js'
import { asideOf, drop, makeLink, onceFree } from './files.js'
import type { AccountEngine } from './types.js'

export interface Straighten {
  engine: AccountEngine
  /** A folder Harness made. */
  home: string
  /** The other accounts' folders of that engine, the person's own too. */
  others: readonly string[]
  /** System default's folder. Asked only once there is a link to make straight. */
  source(): Promise<string>
  /** Whether an agent runs on that account now. */
  inUse(): Promise<boolean>
  /** [others] is one folder that goes, next: with all in it, or only the links in it. */
  goes?: 'deleted' | 'unlinked'
  /** A link that leads nowhere is left too: what it led to may be aside, its move cut short. */
  aside?: boolean
  platform?: NodeJS.Platform
  /** Where a path really ends, null for nowhere: a spec's own changes meanwhile. */
  ends?(path: string): Promise<string | null>
}

/** One at a time on each account's folder: a start and a Remove make their links there under one private name. */
const under = new Map<string, Promise<unknown>>()

/** Never rejects: what it could not do stays as it was, for the next start, and is counted with why. False: a link leads
 *  through one of [others] still, or that can't be told. */
export function straightenLinks(ask: Straighten): Promise<boolean> {
  const made = (under.get(ask.home) ?? Promise.resolve()).then(() => straighten(ask))
  under.set(ask.home, made)
  void made.then(() => { if (under.get(ask.home) === made) under.delete(ask.home) })
  return made
}

async function straighten({ engine, home, others, source, inUse, goes, aside, platform = process.platform, ends = endOf }: Straighten): Promise<boolean> {
  const left = new Map<string, number>()
  let made = 0
  try {
    // Windows has the prompts' file as a hard link, which leads through nothing.
    const names = engine === 'codex' ? CODEX_HISTORY_FOLDERS : platform === 'win32' ? HISTORY_FOLDERS : [...HISTORY_FOLDERS, PROMPTS]
    const crooked: string[] = []
    for (const name of names) {
      await finish(home, name, platform)
      const text = await answered(home, () => readlink(join(home, name))).catch(notALink)
      if (text !== null && others.some((other) => within(other, resolve(home, text)))) crooked.push(name)
    }
    if (!crooked.length) return true
    const standard = await source()
    // An engine opens its conversation by this path at each line. On macOS an open just as the link is replaced can fail
    // (EINVAL, seen in this file's spec, 2026-12-29), and Windows has a moment with no link: no agent may write then.
    const waits = await inUse()
    for (const name of crooked) {
      const own = join(home, name), shared = join(standard, name)
      try {
        const end = await ends(own)
        if (waits) throw failure('in use')
        if (goes && end === null) {
          if (aside) throw failure('nowhere')
          continue
        }
        const isShared = end !== null && end === await ends(shared) && !await leadsThrough(shared, [home, ...others])
        if (!isShared && !goes) throw failure('another place')
        if (!isShared && await leadsThrough(end!, others)) {
          if (goes === 'unlinked') continue
          throw failure('kept there')
        }
        await makeLink(isShared ? shared : end!, own, name !== PROMPTS, {
          platform, ready: async (part) => { if (await ends(part) !== end) throw failure('another place') },
        })
        made++
      } catch (error) {
        const why = error instanceof Left ? error.message : errorKind(error)
        left.set(why, (left.get(why) ?? 0) + 1)
      }
    }
  } catch (error) {
    console.log(`[accounts] ${engine} history links not looked at · ${errorKind(error)}`)
    return false
  }
  const count = [...left.values()].reduce((sum, each) => sum + each, 0)
  const reasons = [...left].map(([why, times]) => ` · ${why}${times > 1 ? ` ×${times}` : ''}`).join('')
  console.log(`[accounts] ${engine} history links · made straight ${made}${count ? ` · left ${count}${reasons}` : ''}`)
  return !count
}

class Left extends Error {}
const failure = (why: string): Left => new Left(why)

/** What a start cut short on Windows left beside the link: its old one, which is back where nothing took its place. */
async function finish(home: string, name: string, platform: NodeJS.Platform): Promise<void> {
  const own = join(home, name), aside = asideOf(own)
  if (!(await answered(home, () => lstat(aside).catch(notThere)))?.isSymbolicLink()) return
  if (await answered(home, () => lstat(own).catch(notThere))) await drop(aside, platform)
  else await answered(home, () => onceFree(platform, () => rename(aside, own)))
}

/** Whether [path] is in one of [folders], or a link on its way leads into one: a link to it from there would be a circle, or
 *  as crooked as before. */
async function leadsThrough(path: string, folders: readonly string[]): Promise<boolean> {
  const real = await Promise.all(folders.map((folder) => endOf(folder)))
  const isIn = (at: string): boolean => [...folders, ...real].some((folder) => folder !== null && within(folder, at))
  for (let at = path, links = 0; links < LINKS_MAX; links++) {
    const folder = await endOf(dirname(at))
    if (isIn(at) || folder !== null && isIn(join(folder, basename(at)))) return true
    const text = await answered(dirname(at), () => readlink(at)).catch(notALink)
    if (text === null) return false
    at = resolve(folder ?? dirname(at), text)
  }
  return true
}
/** More links than this on one way are a circle. */
const LINKS_MAX = 40

const endOf = (path: string): Promise<string | null> => answered(path, () => realpath(path).catch(notThere))

const notThere = (error: unknown): null => {
  if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
  throw error
}
/** `EINVAL`, and on Windows `UNKNOWN` for some: a folder or a file, no link. */
const notALink = (error: unknown): null => {
  if (['ENOENT', 'EINVAL', 'UNKNOWN'].includes((error as NodeJS.ErrnoException).code ?? '')) return null
  throw error
}
