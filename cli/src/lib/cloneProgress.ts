/**
 * A clone's progress, read from git's own stderr (`git clone --progress`) into numbers a pane can show (#5664). Only the
 * numbers are kept: git's words stay in the clone's bounded diagnostic (lib/gitProjectFolder.ts), never in what the apps
 * are told.
 */

/** Where a clone is, as the apps are told it (project_clone_watch). */
export type ClonePhase = 'waiting' | 'connecting' | 'receiving' | 'resolving' | 'checking_out' | 'done' | 'failed' | 'cancelled'

/** What one of git's progress lines says. */
export interface CloneNumbers {
  phase: 'receiving' | 'resolving'
  percent: number
  /** Received so far, in bytes. */
  bytes?: number
  bytesPerSecond?: number
}

/** Git's units are binary (progress.c, `throughput_string`). */
const UNITS: Readonly<Record<string, number>> = { bytes: 1, KiB: 1024, MiB: 1024 ** 2, GiB: 1024 ** 3, TiB: 1024 ** 4 }
const SIZE = String.raw`([\d.]+) (bytes|KiB|MiB|GiB|TiB)`
const RECEIVING = new RegExp(String.raw`^Receiving objects:\s+(\d{1,3})%(?: \([^)]*\))?(?:, ${SIZE} \| ${SIZE}/s)?`)
const RESOLVING = /^Resolving deltas:\s+(\d{1,3})%/

const size = (amount: string, unit: string): number | undefined => {
  const value = Number(amount) * UNITS[unit]!
  return Number.isFinite(value) ? Math.round(value) : undefined
}

/** One line of git's: `Receiving objects: 48% (…), 1.30 GiB | 5.00 MiB/s`, `Resolving deltas: 92% (…)`; else null. */
export function readProgressLine(line: string): CloneNumbers | null {
  const text = line.trim()
  const receiving = RECEIVING.exec(text)
  if (receiving) {
    const percent = Math.min(100, Number(receiving[1]))
    if (receiving[2] === undefined) return { phase: 'receiving', percent }
    const bytes = size(receiving[2], receiving[3]!), bytesPerSecond = size(receiving[4]!, receiving[5]!)
    return { phase: 'receiving', percent, ...(bytes !== undefined ? { bytes } : {}), ...(bytesPerSecond !== undefined ? { bytesPerSecond } : {}) }
  }
  const resolving = RESOLVING.exec(text)
  return resolving ? { phase: 'resolving', percent: Math.min(100, Number(resolving[1])) } : null
}

/** Git's longest progress line is under 200 characters: anything longer without an end is not one, and is dropped. */
const MAX_PARTIAL = 1024

/** A reader of git's stderr as it arrives: each chunk's whole lines (git redraws with `\r`), a partial one kept for the
 *  next chunk. */
export function progressLines(): (chunk: string) => CloneNumbers[] {
  let partial = ''
  return (chunk) => {
    const lines = (partial + chunk).split(/[\r\n]/)
    partial = lines.pop()!
    if (partial.length > MAX_PARTIAL) partial = ''
    return lines.map(readProgressLine).filter((numbers): numbers is CloneNumbers => numbers !== null)
  }
}

/** Seconds until the pack is in, from what came so far: undefined below 5 %, where the estimate swings widely, or with no
 *  rate. Past two minutes, a whole minute: a pane says `3m left`, and the seconds would only flicker. */
export function secondsLeft(bytes: number, percent: number, bytesPerSecond: number): number | undefined {
  if (percent < 5 || percent > 100 || !(bytesPerSecond > 0)) return undefined
  const seconds = (bytes / (percent / 100) - bytes) / bytesPerSecond
  return seconds > 120 ? Math.round(seconds / 60) * 60 : Math.round(seconds)
}
