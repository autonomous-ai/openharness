/**
 * Chief's process, as the devices process runs it (devices/harness-pro/docs/chief.md): started once a Pro that has Chief
 * is on the cable, again when it ends, and stopped with the devices. A process of its own because it holds two model
 * sessions and a month of every agent's words: what breaks or leaks there costs Chief, never the Pro or an agent.
 */
import { spawn } from 'node:child_process'
import { env } from '../config/env.js'
import { coreExecArgv } from '../harnessd/master.js'
import { namedNode } from '../harnessd/processName.js'
import { harnessdEnv } from '../lib/harnessdEnv.js'
import { errorKind } from '../lib/log.js'
import { managedNodePath } from '../lib/nodeRuntime.js'
import type { Log } from './types.js'

const HEAP_LIMIT_MIB = 512
export const FIRST_WAIT_MS = 1_000
export const LONGEST_WAIT_MS = 60_000
/** One that ran this long had started well: the next start waits as the first did. */
export const SETTLED_MS = 60_000
/** What it has to close its files and its sessions in. */
export const CLOSE_MS = 5_000

/** The least of a child process this needs, so a test can hand in a fake. */
export interface ChiefChild {
  stdin: { end(): unknown; on(event: 'error', listener: (error: Error) => void): unknown } | null
  kill(signal: 'SIGKILL'): boolean
  once(event: 'exit', listener: (code: number | null, signal: string | null) => void): unknown
  once(event: 'error', listener: (error: Error) => void): unknown
}

/** From the file this process runs on, which every bundle's entry and the sources' own start Chief from. */
function spawnChief(alone: boolean): ChiefChild {
  // Those of harnessd's own variables that are Chief's (brain/microphone.ts, listen/desk.ts), and only end to end.
  const { HARNESSD_TEST_MICROPHONE_FILE, HARNESSD_TEST_DESK_FILE } = harnessdEnv()
  return spawn(namedNode(managedNodePath(), 'harnessd-chief', env.ADAPTER_RUNTIME_DIR),
    [...coreExecArgv(process.execArgv, HEAP_LIMIT_MIB), process.argv[1]!, '__chief', ...(alone ? ['alone'] : [])],
    // It ends when its stdin does, however this process went.
    { stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true, env: { ...process.env, ...(HARNESSD_TEST_MICROPHONE_FILE && { HARNESSD_TEST_MICROPHONE_FILE }), ...(HARNESSD_TEST_DESK_FILE && { HARNESSD_TEST_DESK_FILE }) } })
}

export function startChiefProcess({ log, alone = false, start = spawnChief, now = Date.now }: { log: Log; alone?: boolean; start?: (alone: boolean) => ChiefChild; now?: () => number }) {
  let child: ChiefChild | null = null
  let again: NodeJS.Timeout | null = null
  let wait = FIRST_WAIT_MS
  let stopped = false
  let changing = false

  const run = (): void => {
    again = null
    const since = now()
    let over = false
    const ended = (why: string): void => {
      if (over) return
      over = true
      child = null
      if (stopped) return
      if (changing) {
        changing = false
        run()
        return
      }
      if (now() - since >= SETTLED_MS) wait = FIRST_WAIT_MS
      log(`[chief] ended (${why}); starts again in ${Math.round(wait / 1000)} s`)
      again = setTimeout(run, wait)
      wait = Math.min(wait * 2, LONGEST_WAIT_MS)
    }
    try {
      child = start(alone)
    } catch (error) { ended(errorKind(error)); return }
    child.stdin?.on('error', () => { /* it is gone, and its exit says so */ })
    child.once('error', (error) => ended(errorKind(error)))
    child.once('exit', (code, signal) => ended(signal ?? `exit ${code}`))
  }
  run()

  const end = (): void => {
    if (again) clearTimeout(again)
    const closing = child
    if (!closing || changing) return
    changing = true
    const kill = setTimeout(() => closing.kill('SIGKILL'), CLOSE_MS)
    kill.unref()
    closing.once('exit', () => clearTimeout(kill))
    closing.stdin?.end()
  }
  return {
    // Listen is the only writer of the local words. Wait for the old process to exit before changing its role.
    mode(next: boolean) {
      if (stopped || next === alone) return
      alone = next
      end()
      if (!child && !changing && again) run()
    },
    stop() {
      if (stopped) return
      stopped = true
      end()
    },
  }
}
