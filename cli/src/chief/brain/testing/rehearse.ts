/** Kept events put through Think at speed, with the real session, tools and rules, in a folder that is gone afterwards. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { errorKind } from '../../../lib/log.js'
import { KEY_COMMAND, modelAccess, printModelKey } from '../../model.js'
import { Book } from '../../shared/book.js'
import type { Decision, Log, ModelAccess } from '../../types.js'
import { openDecisions } from '../decisions.js'
import { clock, type Kept } from './kept.js'
import { asking } from '../look.js'
import { openNotes } from '../notes.js'
import type { Tongue } from '../heard.js'
import { openPassing } from '../passing.js'
import { prompt } from '../prompts.js'
import { pickBeside } from '../../decide/recall.js'
import { openSession, SessionFailed, type Session, type SessionOptions } from '../session.js'
import { openThink, THINK_HOLDS, THINKS, type ThinkOptions, type Turned } from '../think.js'
import { openToldChief } from '../toldChief.js'
import type { Exchange } from '../brief.js'
import { openTools } from '../tools.js'

/** One moment of it: the looks taken, what the session was told and wrote, and the decisions that came of it. */
export interface Moment extends Turned { at: number; /** Think's turn, in real time. */ ms: number; /** As it stands after it. */ page: string; opened: Decision[]; failed?: string }

export interface Rehearsal {
  moments: Moment[]
  /** By decision: how long after its agent stopped it was open, in ms of real time. */
  after: Map<string, number>
  /** Every decision, as it stands at the end. */
  decisions: Decision[]
  page: string
  rules: string[]
}

export async function rehearse({ kept, start, times, rules = [], model, log, session: open = openSession, ask = asking(model), told, talked = [], page, aloud }: {
  kept: Kept
  /** What is older was read before. */
  start: number
  /** When Think takes its turns, by the events' own clock. */
  times: Iterable<number>
  rules?: string[]
  model: ModelAccess
  log: Log
  /** Another way to a model, for a test. */
  session?: (options: SessionOptions) => Session
  ask?: ThinkOptions['ask']
  told?: (moment: Moment) => void
  /** What the person said to Chief, by the events' own clock: written to the talk before the turn that comes after it. */
  talked?: Exchange[]
  /** The page as it is before the first turn. */
  page?: string
  /** What is said of its projects aloud is written too, after each turn, in these languages (passing.ts). */
  aloud?: Tongue[]
}): Promise<Rehearsal> {
  const folder = mkdtempSync(join(tmpdir(), 'chief-rehearsal-'))
  const { reader, now, go } = clock(kept, start)
  const book = new Book(folder, now)
  const decisions = await openDecisions({ book, reader, model: model.model, log, now })
  const after = new Map<string, number>()
  let went = 0
  const { add } = decisions
  decisions.add = (decision) => {
    const opened = add(decision)
    after.set(opened.id, Date.now() - went)
    return opened
  }
  const notes = await openNotes({ book, log })
  for (const rule of rules) notes.addRule(rule)
  if (page) notes.writePage(page)
  const stop = new AbortController(), passing = aloud && openPassing({ notes, ask, tongues: () => aloud, trace: () => '', log, signal: stop.signal, now })
  const tools = await openTools({ reader, decisions, notes, log, now, round: () => think.round() })
  const session = open({ name: 'think', thinks: THINKS, system: prompt('think'), tools: tools.access('think'), model, folder, log, holds: THINK_HOLDS })
  const toldChief = talked.length ? openToldChief({ book, folder, now }) : undefined
  const think = openThink({ folder, reader, decisions, notes, session, ask, recall: (d, all, signal) => pickBeside(d, all, model, { signal }), log, now, timed: false, toldChief })
  let spoken = 0
  const moments: Moment[] = []
  try {
    for (const at of times) {
      went = Date.now()
      // Each said at its own time, so that a talk is over by the next turn as it is live.
      for (; spoken < talked.length && Date.parse(talked[spoken]!.t) <= at; spoken++) {
        go(Date.parse(talked[spoken]!.t))
        book.write('talk', talked[spoken]!)
      }
      go(at)
      // What the log makes of an answer that came on the way is written before Think's turn.
      await new Promise(setImmediate)
      const had = new Set(decisions.all().map((d) => d.id))
      let failed: string | undefined
      let turned: Turned | undefined
      // Once more when it fails, as the live one does: what it was given is still to be told.
      for (const _ of [1, 2]) {
        try {
          turned = await think.turn()
          break
        } catch (error) { failed = error instanceof SessionFailed ? error.kind : errorKind(error) }
      }
      const ms = Date.now() - went
      passing?.look()
      await passing?.done()
      if (!turned && !failed) continue
      moments.push({ looks: [], batch: '', reply: '', ...turned, at, ms, page: notes.page(), opened: decisions.all().filter((d) => !had.has(d.id)), ...(failed && { failed }) })
      told?.(moments.at(-1)!)
    }
    return { moments, after, decisions: decisions.all(), page: notes.page(), rules: notes.rules() }
  } finally {
    stop.abort()
    await think.close()
    await session.close()
    await tools.close()
    decisions.stop()
    rmSync(folder, { recursive: true, force: true })
  }
}

/** The model as Chief itself reaches it, from the key file or the sign-in. */
export async function rehearsalModel(): Promise<ModelAccess> {
  let missing = 'no model'
  // Ours alone: a measure reads no setting of this computer's person.
  const model = await modelAccess((line) => { missing = line }, () => ({}))
  if (!model) throw new Error(missing)
  return model
}

/** Runs a command of ours. The sessions it starts ask this same script for the model's key, as they ask Chief's own process. */
export async function command(main: () => Promise<void>): Promise<void> {
  if (process.argv[2] === KEY_COMMAND) {
    process.exitCode = await printModelKey([], () => ({}))
    return
  }
  await main()
}
