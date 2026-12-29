/**
 * What the looks made of each agent's messages, over a restart: `looks.json`. A look is as true after one as before while
 * nobody wrote to its agent since. Each restart of a day looked at 124 agents anew, and for two minutes Chief could only say
 * that it was still reading them (2026-12-29).
 */
import { join } from 'node:path'
import { errorKind } from '../../lib/log.js'
import { atomicWriteJson, jsonObject, readState } from '../../lib/secureState.js'
import type { ChiefState, Log, Saw } from '../types.js'
import type { Answer } from './look.js'

const FILE = 'looks.json'
/** Many land together at a start, and are written down together. */
const WRITE_MS = 2_000
/** Think reads no further back than this either. */
const KEEP_MS = 24 * 60 * 60_000
/** Of one agent: its end, and what it asked on the way there. */
const EACH = 4

export interface KeptLook {
  /** The message they are about, by its time and words: a number may be another's once Chief has forgotten. */
  saw: Saw
  /** The time of the newest message they were shown. */
  upTo: string
  /** How its agent stood then: that it works on, or waits, is part of what they judged. */
  state: ChiefState
  answers: Answer[]
  /** Which of the three each answer is, from 1. */
  numbers: number[]
  /** What became of it, when it was theirs and was not opened. */
  note?: string
  /** By which model and prompt. */
  by: string
  /** The step it is, for whoever watches. */
  step?: string
  at: string
}

export interface LookBook {
  find(agent: string, saw: Saw): KeptLook | undefined
  put(agent: string, look: KeptLook): void
  forget(agent: string): void
  /** Writes what is not written yet. */
  close(): void
}

const isLook = (one: KeptLook): boolean => typeof one?.saw?.at === 'string' && typeof one.saw.text === 'string' && typeof one.upTo === 'string' && Array.isArray(one.numbers) && Array.isArray(one.answers)
  && one.answers.every((a) => typeof a?.bring === 'boolean' && Array.isArray(a.options) && Array.isArray(a.facts) && [a.question, a.spoken, a.why].every((text) => typeof text === 'string'))

export function openLookBook({ folder, log, now = Date.now }: { folder: string; log: Log; now?: () => number }): LookBook {
  const file = join(folder, FILE)
  const read = readState(file, 'cache', (text) => Object.entries(jsonObject(text)).map(([agent, looks]): [string, KeptLook[]] => [agent, (Array.isArray(looks) ? looks as KeptLook[] : []).filter(isLook)]))
  const kept = new Map(read.state === 'ok' ? read.value : [])
  const isFresh = (one: KeptLook): boolean => now() - Date.parse(one.at) < KEEP_MS
  const isOf = (saw: Saw) => (one: KeptLook): boolean => one.saw.at === saw.at && one.saw.text === saw.text
  let timer: NodeJS.Timeout | undefined
  const write = (): void => {
    clearTimeout(timer)
    timer = undefined
    for (const [agent, looks] of kept) {
      const fresh = looks.filter(isFresh)
      if (fresh.length) kept.set(agent, fresh)
      else kept.delete(agent)
    }
    // Lost, it costs looks and nothing else.
    try { atomicWriteJson(file, Object.fromEntries(kept), 'cache', { mode: 0o600 }) } catch (error) { log(`[chief] look: what was made of them could not be written down (${errorKind(error)})`) }
  }
  const later = (): void => { timer ??= setTimeout(write, WRITE_MS) }
  return {
    find: (agent, saw) => kept.get(agent)?.find((one) => isOf(saw)(one) && isFresh(one)),
    put(agent, look) {
      kept.set(agent, [...(kept.get(agent) ?? []).filter((one) => !isOf(look.saw)(one)), look].slice(-EACH))
      later()
    },
    forget(agent) { if (kept.delete(agent)) later() },
    close() { if (timer) write() },
  }
}
