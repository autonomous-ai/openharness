/** Kept events put through Think at speed, with the real session, tools and rules, in a folder that is gone afterwards. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { KEY_COMMAND, modelAccess, printModelKey } from '../model.js'
import type { Decision, Log, ModelAccess } from '../types.js'
import { openDecisions } from './decisions.js'
import { clock, type Kept } from './kept.js'
import { openNotes } from './notes.js'
import { prompt } from './prompts.js'
import { openSession, type Session, type SessionOptions } from './session.js'
import { openThink } from './think.js'
import { openTools } from './tools.js'

export interface Look { at: number; batch: string; reply: string; opened: Decision[]; failed?: string }

export interface Rehearsal {
  looks: Look[]
  /** Every decision, as it stands at the end. */
  decisions: Decision[]
  page: string
}

export async function rehearse({ kept, start, looks, rules = [], model, log, session: open = openSession, told }: {
  kept: Kept
  /** What is older was read before. */
  start: number
  looks: Iterable<number>
  rules?: string[]
  model: ModelAccess
  log: Log
  /** Another way to a model, for a test. */
  session?: (options: SessionOptions) => Session
  told?: (look: Look) => void
}): Promise<Rehearsal> {
  const folder = mkdtempSync(join(tmpdir(), 'chief-rehearsal-'))
  const { reader, now, go } = clock(kept, start)
  const decisions = await openDecisions({ folder, reader, model: model.model, log, now })
  const notes = await openNotes({ folder, log })
  for (const rule of rules) notes.addRule(rule)
  const tools = await openTools({ reader, decisions, notes, log, now })
  const session = open({ name: 'think', system: prompt('think'), tools: tools.access('think'), model, folder, log, onFresh: () => think.fresh() })
  const think = openThink({ folder, reader, decisions, notes, session, log, now, timed: false })
  const done: Look[] = []
  try {
    for (const at of looks) {
      go(at)
      // What the log makes of an answer that came on the way is written before Think looks.
      await new Promise(setImmediate)
      const had = new Set(decisions.all().map((d) => d.id))
      const opened = () => decisions.all().filter((d) => !had.has(d.id))
      try {
        const look = await think.look()
        if (!look) continue
        done.push({ at, ...look, opened: opened() })
      } catch (error) {
        // Once more, as the live one does: what it was given is still to be read.
        const look = await think.look().catch(() => undefined)
        done.push({ at, batch: '', reply: '', ...look, opened: opened(), failed: error instanceof Error ? error.message : 'failed' })
      }
      told?.(done.at(-1)!)
    }
    return { looks: done, decisions: decisions.all(), page: notes.page() }
  } finally {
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
  const model = await modelAccess((line) => { missing = line })
  if (!model) throw new Error(missing)
  return model
}

/** Runs a command of ours. The sessions it starts ask this same script for the model's key, as they ask Chief's own process. */
export async function command(main: () => Promise<void>): Promise<void> {
  if (process.argv[2] === KEY_COMMAND) {
    process.exitCode = await printModelKey()
    return
  }
  await main()
}
