/**
 * Sets the seam (lib/codexSeam.ts) in the runner's own process, before it loads: `node --import tsx --import` this file, by
 * its URL, with CODEX_PRELOAD naming a JSON file. With no such file, or in a process that was not started so, it sets
 * nothing, and without this preload the name is read by nobody.
 */
import cp from 'node:child_process'
import { subscribe } from 'node:diagnostics_channel'
import fs, { appendFileSync, readFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import os from 'node:os'
import { join } from 'node:path'
import type { Proc } from '../lib/codexOthers.js'
import type { Stock } from '../lib/codexProbe.js'
import { preloaded, seam, type Seam } from '../lib/codexSeam.js'
import { listed } from './codexFake.js'

export interface Preload {
  stub: Seam['stub']
  waitMs: number | null
  /** The fake's log, and its file. Each look at the list leaves a dot in the log. */
  log: string
  file: string
  /** What a probe is compared with, in place of what the code holds. The runner reads it off the seam, and nothing else
   *  gives it. */
  stock?: Stock | null
  /** What is on the list too, while a run of the fake's is. */
  besides?: Proc[]
  /** A file of what is on it at any time, once the file is there. */
  there?: string
  /** What stands in for this Mac's own (standIns). */
  mac?: Mac
  /** The agent's time is up when the process gets SIGUSR2, and never by itself. */
  clock?: true
  /** A file that says by how many ms the runner's clock is late, once it is there. */
  late?: string
}

/** `account` is the account's home, `here` the folder that has what the runner asks for in one all of this Mac shares, and
 *  `layers` a file that names the config files outside a home that are there, a line each: none, while it is not. */
export interface Mac { account: string; here: string; layers: string }

/** Every child this process started: the list has one at once, as the real one has. */
const children: cp.ChildProcess[] = []
subscribe('child_process', (message) => { children.push((message as { process: cp.ChildProcess }).process) })

/** The list of `p`'s fake, and what a test adds to it. */
export function tableOf(p: Pick<Preload, 'log' | 'file' | 'besides' | 'there'>, more: () => Proc[] = () => []): () => Proc[] {
  const own = (): number[] => children.flatMap(({ pid, exitCode, signalCode, spawnargs }) =>
    pid !== undefined && exitCode === null && signalCode === null && spawnargs?.includes(p.file) && spawnargs.includes('exec') ? [pid] : [])
  return () => {
    appendFileSync(join(p.log, 'looks'), '.')
    const running = listed(p.log, own)
    return [...running, ...(running.length > 0 ? p.besides ?? [] : []), ...inFile(p.there), ...more()]
  }
}

/** None where there is no file, as long as it is not whole, and where it goes as it is read. */
function inFile(file: string | undefined): Proc[] {
  try {
    return file === undefined ? [] : JSON.parse(readFileSync(file, 'utf8')) as Proc[]
  } catch {
    return []
  }
}

export function setSeam(to: Partial<Seam> & { stock?: Stock | null }): void {
  seam.stub = to.stub ?? null
  seam.table = to.table ?? null
  seam.waitMs = to.waitMs ?? null
  if (to.stock !== undefined) Object.assign(seam, { stock: to.stock })
}

/** Puts stand-ins in the place of what is this Mac's: a guard that fails reaches nothing of the person's, and whether the Mac
 *  has a config file of Codex's is nothing a test is told. What is slow at its first start is a link or an empty file: the
 *  node a run has is this one, and nothing here starts what would be compiled. */
function standIns({ account, here, layers }: Mac): void {
  const { userInfo } = os
  const { lstatSync, mkdtempSync } = fs
  const { execFileSync } = cp
  Object.assign(os, { userInfo: () => ({ ...userInfo(), homedir: account }) })
  Object.assign(fs, {
    lstatSync: (path: string, ...more: unknown[]): unknown => {
      if (!/^\/(etc\/codex|Library\/Managed Preferences)(\/|$)/.test(String(path))) return (lstatSync as (...all: unknown[]) => unknown)(path, ...more)
      const named = fs.existsSync(layers) ? readFileSync(layers, 'utf8').split('\n') : []
      // A folder is there with what is in it.
      return named.some((one) => one === path || one.startsWith(`${path}/`)) ? lstatSync('/dev/null') : undefined
    },
    mkdtempSync: (prefix: string): string => mkdtempSync(/^\/private\/(var\/)?tmp\//.test(prefix) ? join(here, 'work-') : prefix),
  })
  Object.assign(cp, {
    execFileSync: (file: string, args: string[], options: object): unknown => {
      if (file === '/bin/cp') return fs.symlinkSync(args.at(-2)!, args.at(-1)!)
      if (file.endsWith('/node/bin/node')) return ''
      if (file === '/usr/bin/cc') return fs.writeFileSync(args[args.indexOf('-o') + 1]!, '')
      return execFileSync(file, args, options)
    },
  })
  syncBuiltinESMExports()
}

/** A timer as long as an agent's share of a case's time goes off at SIGUSR2: no test waits for one, nor races it. How long each
 *  was to be is in the log. */
function clock(log: string): void {
  const { setTimeout } = globalThis
  let up: (() => void) | undefined
  Object.assign(globalThis, { setTimeout: (call: () => void, ms?: number, ...more: unknown[]) => {
    if (ms === undefined || ms < 1_000_000) return (setTimeout as (...all: unknown[]) => unknown)(call, ms, ...more)
    appendFileSync(join(log, 'timers'), `${ms}\n`)
    up = call
    return undefined
  } })
  process.on('SIGUSR2', () => up?.())
}

if (preloaded() && process.env.CODEX_PRELOAD) {
  const p = JSON.parse(readFileSync(process.env.CODEX_PRELOAD, 'utf8')) as Preload
  if (p.mac) standIns(p.mac)
  if (p.clock) clock(p.log)
  const { late } = p
  const { now } = Date
  if (late !== undefined) Date.now = () => now() + (fs.existsSync(late) ? Number(readFileSync(late, 'utf8')) : 0)
  setSeam({ stub: p.stub, waitMs: p.waitMs, table: tableOf(p), stock: p.stock })
}
