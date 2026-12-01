/**
 * An entry of lib/engineRuns.ts's record that reads as a command running, for a spec of what a caller does beside one:
 * its pid is the spec's own process. It is past its time unless [inTime]. Taken back by what it answers.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { EngineName } from '../lib/engineLines.js'
import { processStartMarker } from '../lib/processLiveness.js'
import { atomicWriteJson } from '../lib/secureState.js'

const MINUTE_MS = 60_000

export function recordRunning(dataDir: string, of: { engine: EngineName; words: string; minutes?: number; inTime?: boolean }): () => void {
  const file = join(dataDir, 'engine-runs.json')
  const entries = (): Array<{ id: string }> => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as Array<{ id: string }> : []
  const [id, start, began] = [randomUUID(), processStartMarker(process.pid) ?? '', Date.now() - (of.minutes ?? 1) * MINUTE_MS]
  mkdirSync(dataDir, { recursive: true, mode: 0o700 })
  atomicWriteJson(file, [...entries(), {
    id, kind: 'command', engine: of.engine, words: of.words,
    pid: process.pid, start, by: process.pid, byStart: start, began, until: of.inTime ? Date.now() + 60 * MINUTE_MS : began,
  }], 'cache')
  return () => {
    if (existsSync(file)) atomicWriteJson(file, entries().filter((each) => each.id !== id), 'cache')
  }
}
