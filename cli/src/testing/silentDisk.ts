/**
 * A disk that doesn't answer, as a network volume whose computer is off: whoever asks for [path], or for anything below
 * it, waits until [answers]. [asks]: which of its questions do; a link to such a disk is there, and only what it leads to isn't. In a spec:
 * `vi.mock('node:fs/promises', async (real) => (await import('../testing/silentDisk.js')).withSilentDisk(await real()))`.
 * So nothing that asks for a file is imported here.
 */
import { sep } from 'node:path'
import type * as FsPromises from 'node:fs/promises'

const ASKS = ['lstat', 'open', 'readdir', 'readlink', 'realpath', 'stat'] as const

export const silentDisk = { path: '', asks: ASKS as readonly string[], asked: [] as string[], waiting: [] as (() => void)[] }

export function answers(): void {
  Object.assign(silentDisk, { path: '', asks: ASKS, asked: [] })
  for (const go of silentDisk.waiting.splice(0)) go()
}

export function withSilentDisk(actual: typeof FsPromises): typeof FsPromises {
  const asks = ASKS.map((name) => [name, async (path: string, ...rest: unknown[]) => {
    if (silentDisk.path && silentDisk.asks.includes(name) && `${path}${sep}`.startsWith(`${silentDisk.path}${sep}`)) {
      silentDisk.asked.push(`${name} ${path}`)
      await new Promise<void>((go) => { silentDisk.waiting.push(go) })
    }
    return (actual[name] as (...args: unknown[]) => Promise<unknown>)(path, ...rest)
  }])
  return { ...actual, ...Object.fromEntries(asks) }
}
