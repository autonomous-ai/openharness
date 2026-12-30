/**
 * A disk that doesn't answer, as a network volume whose computer is off: whoever asks for [path], or for anything below
 * it, by whatever link, waits until [answers], whose promise ends once each has its answer, and what is asked after it.
 * [asks]: which of its questions do. `most`: how many waited at once, each on a file thread of the process. And [held]:
 * what the system refuses, each with its error, as Windows does for what another process has open: a `rename`, `unlink` or
 * `rmdir` and its path, as `rmdir /a/1`. A folder a walk moved aside (accounts/folderRemoval.ts) is held by the path it had.
 * And [unnumbered]: the path whose disk gives no file numbers, as some Windows drives. In a spec:
 * `vi.mock('node:fs/promises', async (real) => (await import('../testing/silentDisk.js')).withSilentDisk(await real()))`.
 * So nothing that asks for a file with that module is imported here.
 */
import { readlinkSync } from 'node:fs'
import { join, parse, resolve, sep } from 'node:path'
import type * as FsPromises from 'node:fs/promises'

const ASKS = ['lstat', 'open', 'readdir', 'readlink', 'realpath', 'rename', 'rm', 'stat', 'symlink', 'unlink'] as const
/** These ask for a link, and not for what it leads to. */
const OF_THE_LINK = new Set<string>(['lstat', 'readlink', 'rename', 'rm', 'symlink', 'unlink'])

/** A volume of another computer, as this system names one. Nothing is there. */
export const VOLUME = process.platform === 'win32' ? '\\\\computer.invalid\\share' : '/Volumes/computer.invalid'

export const silentDisk = { path: '', asks: ASKS as readonly string[], asked: [] as string[], waiting: [] as (() => void)[], most: 0, held: {} as Record<string, string>, unnumbered: '' }
const under = new Set<Promise<unknown>>()
const refuse = (name: string, path: string): void => {
  const code = silentDisk.held[`${name} ${path.replace(/\.removing-(.+?)-[0-9a-f]{16}(?=[\\/]|$)/, '$1')}`]
  if (code) throw Object.assign(new Error(code), { code })
}

export async function answers(): Promise<void> {
  Object.assign(silentDisk, { path: '', asks: ASKS, asked: [], most: 0, held: {}, unnumbered: '' })
  for (const go of silentDisk.waiting.splice(0)) go()
  // Who asks one thing after another has asked the next by the loop's next turn.
  do {
    await Promise.allSettled(under)
    await new Promise((go) => { setImmediate(go) })
  } while (under.size)
}

export function withSilentDisk(actual: typeof FsPromises): typeof FsPromises {
  const asks = ASKS.map((name) => [name, (path: string, ...rest: unknown[]) => {
    const asked = ask(name, path, rest)
    under.add(asked)
    const over = (): void => { under.delete(asked) }
    asked.then(over, over)
    return asked
  }])
  async function ask(name: typeof ASKS[number], path: string, rest: unknown[]): Promise<unknown> {
    // A link is made at the second path it is given.
    const at = name === 'symlink' ? String(rest[0]) : path
    if (silentDisk.path && silentDisk.asks.includes(name) && asFolder(leadsTo(at, OF_THE_LINK.has(name))).startsWith(asFolder(leadsTo(silentDisk.path, true)))) {
      silentDisk.asked.push(`${name} ${at}`)
      await new Promise<void>((go) => {
        silentDisk.waiting.push(go)
        silentDisk.most = Math.max(silentDisk.most, silentDisk.waiting.length)
      })
    }
    refuse(name, String(path))
    const answer = await (actual[name] as (...args: unknown[]) => Promise<unknown>)(path, ...rest)
    return name === 'stat' && path === silentDisk.unnumbered ? Object.assign(answer as object, { ino: 0n }) : answer
  }
  const rmdir: typeof FsPromises.rmdir = async (path, ...rest) => {
    refuse('rmdir', String(path))
    return actual.rmdir(path, ...rest)
  }
  return { ...actual, ...Object.fromEntries(asks), rmdir }
}

// A share's own name ends in a separator already.
const asFolder = (path: string): string => path.endsWith(sep) ? path : `${path}${sep}`

function leadsTo(path: string, itself: boolean): string {
  let at = parse(path).root
  const names = path.slice(at.length).split(sep)
  while (names.length) {
    const next = join(at, names.shift()!)
    let text: string | undefined
    if (names.length || !itself) try { text = readlinkSync(next) } catch { /* no link */ }
    if (text === undefined) { at = next; continue }
    const target = resolve(at, text)
    at = parse(target).root
    names.unshift(...target.slice(at.length).split(sep))
  }
  return at
}
