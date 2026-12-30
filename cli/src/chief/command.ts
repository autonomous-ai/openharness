/**
 * `harness chief watch`: its brain at work (chief/watch/command.ts). `harness chief forget`: everything Chief has kept for
 * the account signed in, on every computer of theirs (devices/harness-pro/docs/chief.md, "Forgetting"). The devices process
 * does it (services/devicesChief.ts), as it runs Chief and reaches the other computers. With none there is no Chief here:
 * one is started for the other computers' sake, and where that cannot be, the folder is deleted from here.
 */
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { CHIEF_HELD_FILE } from '../cable/chiefHeld.js'
import { env } from '../config/env.js'
import { askDevices } from '../devices/listenerClient.js'
import { wakeDevices } from '../devices/notice.js'
import { readLinkedMachines } from '../lib/accountDial.js'
import { helpAsked } from '../lib/helpAsked.js'
import { chiefFolder } from './folder.js'
import { openHistory } from './decide/history.js'
import { Book, holding } from './shared/book.js'
import { MODEL_USAGE, runModelCommand } from './modelCommand.js'
import { runWatch, WATCH_USAGE } from './watch/command.js'

const USAGE = `Usage: harness chief watch [off]
       harness chief forget
       harness chief model
       harness chief history [on|off]

watch opens a page that shows how Chief thinks: what went in, what it thought, what it decided.

forget deletes what Chief has kept for your account on each of your computers: your agents' messages, its page, your rules
and your decisions. It starts over from your agents' last 24 hours. Keeps your Chief model settings and saved API keys.

model shows or sets your own model for each part of Chief, as Harness Device's Chief models does.

history shows or changes whether Chief reads your old sessions and sends decisions to the learning server.
The choice applies to all your computers.`

/** Past the devices' own bound (services/devicesListener.ts CHIEF_FORGET_MS), so its answer is the one heard. */
const FORGET_MS = 65_000
const WAKE_MS = 15_000
/** From the devices' first answer to their listener's opening. */
const OPEN_MS = 5_000
/** A Chief whose devices process has just gone ends in 5 s. */
const HOLD_MS = 15_000
/** Sixteen names. */
const ANSWER_BYTES = 8 * 1024

export interface ChiefCommandDeps {
  folder: () => string | null
  out: (line: string) => void
  /** The devices process's answer, or `none` while there is none. */
  ask: (type: 'chiefForget' | 'chiefWrote') => Promise<Record<string, unknown> | number | null | 'none'>
  /** Starts it. False when it did not start. */
  wake: () => Promise<boolean>
  /** Whether the account has other computers that this one shares with. */
  hasOthers: () => boolean
}

const real = (): ChiefCommandDeps => ({
  folder: chiefFolder, out: console.log,
  async ask(type) {
    let why = ''
    const answer = await askDevices(env.ADAPTER_DATA_DIR, { type }, { timeoutMs: FORGET_MS, maxBytes: ANSWER_BYTES, why: (said) => { why = said } })
    return why === 'no listener' ? 'none' : answer
  },
  wake: () => wakeDevices(env.ADAPTER_DATA_DIR, WAKE_MS),
  hasOthers: () => readLinkedMachines(env.ADAPTER_DATA_DIR).length > 0,
})

export async function runChiefCommand(args: string[], given: Partial<ChiefCommandDeps> = {}): Promise<number> {
  const deps = { ...real(), ...given }, { out } = deps
  if (helpAsked(args)) { out(args[0] === 'watch' ? WATCH_USAGE : args[0] === 'model' ? MODEL_USAGE : USAGE); return 0 }
  if (args[0] === 'watch') return runWatch(args.slice(1), { folder: deps.folder, out, tell: async () => !deps.hasOthers() || await asked('chiefWrote', deps) !== 'none' })
  if (args[0] === 'model') return runModelCommand(args.slice(1), { folder: deps.folder, out })
  if (args[0] === 'history' && (args.length === 1 || (args.length === 2 && ['on', 'off'].includes(args[1]!)))) {
    const at = deps.folder()
    if (!at) { out('Not signed in. Run `harness login`.'); return 1 }
    const history = openHistory(new Book(at))
    if (args.length === 2) {
      history.set(args[1] === 'on')
      if (history.get() !== (args[1] === 'on')) { out('Chief could not change the setting. Check your account files.'); return 1 }
      if (await asked('chiefWrote', deps) === 'none' && deps.hasOthers()) {
        out('Saved here. Start Harness to share this choice with your other computers.')
        return 1
      }
    }
    out(history.get() ? 'Learning from old sessions is on.' : 'Learning from old sessions is off.')
    return 0
  }
  if (args[0] === 'counts') return (await import('./counts.js')).runCounts(args.slice(1), deps)
  if (args[0] === 'forget' && args.length === 1) return forget(deps)
  out(USAGE)
  return args.length ? 2 : 0
}

/** The devices process's answer. For the person's other computers' sake it is started where there is none. */
async function asked(type: 'chiefForget' | 'chiefWrote', { ask, wake, hasOthers }: ChiefCommandDeps): ReturnType<ChiefCommandDeps['ask']> {
  let answer = await ask(type)
  if (answer === 'none' && hasOthers() && await wake()) {
    const until = Date.now() + OPEN_MS
    while ((answer = await ask(type)) === 'none' && Date.now() < until) await new Promise((done) => setTimeout(done, 100))
  }
  return answer
}

async function forget(deps: ChiefCommandDeps): Promise<number> {
  const { folder, out, hasOthers } = deps
  const at = folder()
  if (!at) { out('Not signed in. Run `harness login`.'); return 1 }
  const answer = await asked('chiefForget', deps)
  if (answer === 'none') {
    await holding(at, () => {
      new Book(at).forget()
      // Beside the accounts' folders, as the devices keep it (services/devices.ts).
      rmSync(join(at, '..', '..', CHIEF_HELD_FILE), { force: true })
    }, HOLD_MS)
    if (!hasOthers()) { out('Chief has forgotten everything.'); return 0 }
    out('Chief has forgotten everything on this computer. Harness is not running here, so your other computers were not told: start it with `harness start`, then run this again.')
    return 1
  }
  if (answer === null || typeof answer === 'number' || answer.ok !== true) {
    out('Chief may not have forgotten everything. Run `harness chief forget` again.')
    return 1
  }
  const later = (Array.isArray(answer.later) ? answer.later : []).filter((name): name is string => typeof name === 'string')
  out(!later.length ? 'Chief has forgotten everything.' : `Chief has forgotten everything here. ${new Intl.ListFormat('en').format(later)} ${later.length === 1 ? 'is told when it is' : 'are told when they are'} back.`)
  return 0
}
