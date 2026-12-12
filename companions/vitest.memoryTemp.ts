/**
 * Gives the run's temp files a folder in memory (tmpfs) where the system has one: Linux, and so CI.
 *
 * Most companion specs write their temp folder: durable SQLite commits, git processes, 0600 files. Once a runner's disk
 * stalled for seconds and those specs ran 6-33 times as long, past their limits, while the CPU-only specs ran at their
 * usual speed (#5285). In memory a commit's flush needs no disk. Where there is none (macOS, Windows) the run keeps the
 * system's temp folder. Workers start after this and take TMPDIR with them.
 */
import { mkdtempSync, rmSync, statfsSync } from 'node:fs'
import { join } from 'node:path'

export const MEMORY = '/dev/shm'
/** Room the run needs there: it used about 25 MiB at its peak (2026-12-12). A container's 64 MiB /dev/shm falls back. */
const ROOM = 256 * 1024 * 1024

/** Points TMPDIR at a new folder in `memory`, and returns what removes it and puts TMPDIR back. */
export function memoryTemp(memory = MEMORY, room = ROOM): (() => void) | undefined {
  let folder: string
  try {
    const space = statfsSync(memory)
    if (space.bavail * space.bsize < room) return undefined
    folder = mkdtempSync(join(memory, 'harness-companions-'))
  } catch {
    return undefined
  }
  const before = process.env.TMPDIR
  process.env.TMPDIR = folder
  return () => {
    if (before === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = before
    rmSync(folder, { recursive: true, force: true })
  }
}

export default function setup(): (() => void) | undefined {
  return memoryTemp()
}
