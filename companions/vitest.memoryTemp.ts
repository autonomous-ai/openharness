/**
 * Gives the run's temp files a folder in memory (tmpfs) where the system has one: Linux, and so CI.
 *
 * Most companion specs write their temp folder: durable SQLite commits, git processes, 0600 files. Once a runner's disk
 * stalled for seconds and those specs ran 6-33 times as long, past their limits, while the CPU-only specs ran at their
 * usual speed (#5285). In memory a commit's flush needs no disk. Where there is none (macOS, Windows), where it is
 * small, or where nothing may run from it (a `noexec` mount: some specs run stand-in engines from their temp folder),
 * the run keeps the system's temp folder. Workers start after this and take TMPDIR with them.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, statfsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const MEMORY = '/dev/shm'
/** The prefix of a run's folder there. */
export const RUN_PREFIX = 'harness-companions-'
/** Room the run needs there: it used about 25 MiB at its peak (2026-12-12). A container's 64 MiB /dev/shm falls back. */
export const ROOM = 256 * 1024 * 1024

/** Points TMPDIR at a new folder in `memory`, and returns what removes it and puts TMPDIR back. A run that ends on a
 *  signal removes it too; one killed outright leaves it to the next reboot. */
export function memoryTemp(memory = MEMORY, room = ROOM): (() => void) | undefined {
  let folder: string | undefined
  try {
    const space = statfsSync(memory)
    if (space.bavail * space.bsize < room) return undefined
    folder = mkdtempSync(join(memory, RUN_PREFIX))
    const probe = join(folder, 'runs')
    writeFileSync(probe, '#!/bin/sh\nexit 0\n', { mode: 0o700 })
    execFileSync(probe, { stdio: 'ignore', timeout: 10_000 })
    rmSync(probe)
  } catch {
    if (folder) rmSync(folder, { recursive: true, force: true })
    return undefined
  }
  const made = folder
  const before = process.env.TMPDIR
  process.env.TMPDIR = made
  const remove = () => {
    try { rmSync(made, { recursive: true, force: true }) } catch (error) {
      console.warn(`vitest.memoryTemp.ts could not remove ${made}: ${(error as NodeJS.ErrnoException).code ?? String(error)}`)
    }
  }
  process.once('exit', remove)
  return () => {
    process.off('exit', remove)
    if (before === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = before
    remove()
  }
}

export default function setup(): (() => void) | undefined {
  return memoryTemp()
}
