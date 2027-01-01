/**
 * How fast the model is (devices/harness-pro/docs/chief.md, "Watching it"). For an hour its server wrote 25 tokens a second
 * instead of 110, and nobody could see it (2026-12-29). Every call's time and letters pass here with its step: from the last
 * ten, against the middle of the day for that kind of call, it says when the model is slow, and when it does not answer.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteJson } from '../../lib/secureState.js'
import type { Log, Step, Trace } from '../types.js'

/** `slow`: [now] and [usual] are ms, to the first word of an answer to the person, or of a whole call. `silent`: none of the last calls was answered. */
export type Pace = { is: 'slow'; since: string; what: 'first' | 'whole'; now: number; usual: number } | { is: 'silent'; since: string }

/** A call that was answered: of a [kind] of step, in [ms] without its tools, [per] letter. [slow]: while the model was, so it is no part of what is usual. */
interface Call { at: number; kind: string; ms: number; per: number; first?: number; slow?: true }

const DAY_MS = 86_400_000
/** Of each kind of call: a look is made some thousand times a day. */
const KEPT = 200
const LAST = 10
/** Of a kind, before its middle says what is usual; and of answers to the person among the last ten, before their first word is what is told. */
const ENOUGH = 10
const FEW = 3
/** Times the usual. Apart, so that it does not come and go. */
const SLOW = 2.5
const WELL = 1.5
/** The last ten say how it is now, when they are of now. */
const NOW_MS = 15 * 60_000
const WRITE_MS = 60_000
/** Steps whose calls were counted already: a step may be added to with the same ones. */
const STEPS = 500
/** Why the model gave no answer, in a run's fixed words (brain/session.ts, brain/reason.ts). The others are Chief's own doing. */
const NO_ANSWER = new Set(['timeout', 'model', 'unreachable', 'refused', 'used up'])

const middle = (all: number[]): number => [...all].sort((a, b) => a - b)[all.length >> 1]!
export const paceFile = (folder: string): string => join(folder, 'pace.json')
/** 0.5, 4, 12. */
export const secondsOf = (ms: number): string => String(ms < 9_950 ? Math.round(ms / 100) / 10 : Math.round(ms / 1_000))

export function openPace(folder: string, log: Log, now: () => number = Date.now): { step(id: string, step: Partial<Step>): void; is: NonNullable<Trace['pace']>; close(): void } {
  let calls: Call[] = []
  let pace: Pace | null = null
  /** Those without an answer since the last that had one: when each began and was given up, and its step. */
  let none: Array<{ at: number; to: number; step: string }> = []
  let wrote = 0
  const steps = new Map<string, { kind?: string; seen: Set<string> }>()

  try {
    const kept = JSON.parse(readFileSync(paceFile(folder), 'utf8')) as { calls?: Call[] }
    calls = (kept.calls ?? []).filter((call) => typeof call.kind === 'string' && [call.at, call.ms, call.per].every(Number.isFinite))
  } catch { /* the first start, or a file nobody can read: what is usual is learned again */ }

  const write = (): void => {
    wrote = now()
    try { atomicWriteJson(paceFile(folder), { pace, calls }, 'cache', { mode: 0o600 }) } catch { /* the page then does not say it, and the log does */ }
  }

  const of = (kind: string, value: (call: Call) => number | undefined, from: Call[]): number[] => from.filter((call) => call.kind === kind).flatMap((call) => value(call) ?? [])
  /** The last ten, what is usual, and how many times that the ten took. Null while there is too little to tell by. */
  const against = (): { last: Call[]; usual: Call[]; times: number } | null => {
    const last = calls.filter((call) => call.at > now() - NOW_MS).slice(-LAST)
    if (last.length < LAST) return null
    const usual = calls.filter((call) => !call.slow && !last.includes(call))
    const times = last.flatMap((call) => { const before = of(call.kind, (one) => one.per, usual); return before.length < ENOUGH ? [] : [call.per / middle(before)] })
    return times.length <= LAST / 2 ? null : { last, usual, times: middle(times) }
  }
  /** How it is from the last ten, or null for as ever. */
  const slow = (): Pace | null => {
    const found = against()
    if (!found || found.times < (pace?.is === 'slow' ? WELL : SLOW)) return null
    const { last, usual } = found
    const since = pace?.is === 'slow' ? pace.since : new Date(last[0]!.at).toISOString()
    // The person's own wait is what they know. Without one, the kind of call there were most of.
    // The newest few, not all ten: as it begins half of those are from before.
    const first = [of('talk', (one) => one.first, last).slice(-FEW), of('talk', (one) => one.first, usual)] as const
    if (first[0].length >= FEW && first[1].length >= ENOUGH && middle(first[0]) >= middle(first[1]) * WELL) return { is: 'slow', since, what: 'first', now: middle(first[0]), usual: middle(first[1]) }
    const kinds = last.map((call) => call.kind).filter((kind) => of(kind, (one) => one.ms, usual).length >= ENOUGH)
    const most = kinds.sort((a, b) => kinds.filter((kind) => kind === b).length - kinds.filter((kind) => kind === a).length)[0]!
    return { is: 'slow', since, what: 'whole', now: middle(of(most, (one) => one.ms, last).slice(-FEW)), usual: middle(of(most, (one) => one.ms, usual)) }
  }

  const judge = (): void => {
    const was = pace, count = none.length
    // One of a while ago says nothing of now, no more than an answer does.
    none = none.filter(({ to }) => to > now() - NOW_MS)
    // Three looks at one agent are asked at once: one moment's fault is no silence.
    const isSilent = none.length >= FEW && new Set(none.map((one) => one.step)).size > 1
    pace = isSilent ? { is: 'silent', since: was?.is === 'silent' ? was.since : new Date(Math.min(...none.map((one) => one.at))).toISOString() } : slow()
    if (was?.is === pace?.is) { if (now() - wrote > WRITE_MS) write(); return }
    const lasted = was ? `, after ${Math.max(1, Math.round((now() - Date.parse(was.since)) / 60_000))} min` : ''
    if (pace?.is === 'silent') log(`the model does not answer, for ${secondsOf(now() - Date.parse(pace.since))} s now`)
    else if (pace) log(`the model ${was ? 'answers again and ' : ''}is slow: ${pace.what === 'first' ? 'first words' : 'an answer'} after ${secondsOf(pace.now)} s, usually ${secondsOf(pace.usual)}${lasted}`)
    else log(`the model ${was!.is === 'slow' ? 'is as fast as usual again' : none.length < count ? 'was not asked for a while: nobody knows whether it answers' : 'answers again'}${lasted}`)
    write()
  }
  // With nothing asked for a while nobody knows how it is. Who waits for a silence to end would else wait until somebody else asks, which at night is nobody.
  const timer = setInterval(() => { if (pace) judge() }, WRITE_MS)
  timer.unref()

  return {
    step(id, { kind, runs }) {
      const known = steps.get(id) ?? { seen: new Set<string>() }
      if (kind) known.kind = kind
      steps.delete(id)
      steps.set(id, known)
      if (steps.size > STEPS) steps.delete(steps.keys().next().value!)
      if (!runs?.length || !known.kind) return
      let isNew = false
      for (const { ms, out, thought = '', tools = [], first, failed } of runs) {
        const letters = out.length + thought.length + tools.reduce((sum, tool) => sum + tool.in.length, 0), mine = `${ms} ${letters} ${first} ${failed}`
        if (known.seen.has(mine)) continue
        known.seen.add(mine)
        if (failed && NO_ANSWER.has(failed)) none.push({ at: now() - ms, to: now(), step: id })
        // Whatever it wrote that Chief could not read, it answered.
        else if (!failed || failed === 'unreadable') {
          none = []
          const took = ms - tools.reduce((sum, tool) => sum + tool.ms, 0)
          if (!letters || took <= 0) { isNew = true; continue }
          calls.push({ at: now(), kind: known.kind, ms: took, per: took / letters, ...(first !== undefined && { first }), ...(pace?.is === 'slow' && { slow: true as const }) })
        } else continue
        isNew = true
      }
      if (!isNew) return
      none = none.slice(-LAST)
      const count = new Map<string, number>()
      calls = calls.filter((call) => call.at > now() - DAY_MS).reverse().filter((call) => { const n = (count.get(call.kind) ?? 0) + 1; count.set(call.kind, n); return n <= KEPT }).reverse()
      judge()
    },
    is: () => pace?.is ?? (against() ? 'usual' : undefined),
    close() { clearInterval(timer); write() },
  }
}
