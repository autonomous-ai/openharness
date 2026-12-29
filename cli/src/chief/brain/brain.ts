/** Chief's brain, put together: the decisions, the tools, and the two sessions that think and talk. */
import { errorKind } from '../../lib/log.js'
import type { OpenBrain } from '../types.js'
import { openDecisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { asking } from './look.js'
import { handles } from './names.js'
import { openNotes } from './notes.js'
import { prompt } from './prompts.js'
import { pickBeside } from './recall.js'
import { reason, untilFree } from './reason.js'
import { SECOND_MS, SECOND_TOKENS } from './second.js'
import { openSession, type Session } from './session.js'
import { chained, decisionStep, untraced } from './steps.js'
import { openTalk, TALK_HOLDS, type Talk } from './talk.js'
import { openThink, THINKS, type Think } from './think.js'
import { openTools } from './tools.js'

/** Lines that are written together are told of together. */
const WROTE_MS = 100
/** The devices say within ten seconds whether this Chief is the one that thinks. With no word from them it is. */
const ALONE_MS = 30_000

export const openBrain: OpenBrain = async ({ book, reader, devices, model, log, trace: write = untraced }) => {
  const { folder } = book
  // One chain for all of them: what became of a decision points at its last step, whoever took that.
  const { trace, last } = chained(write)
  /** How far it has thought, for the Chief that thinks after it. */
  let to: string | undefined
  let telling: NodeJS.Timeout | undefined
  book.wrote = () => { telling ??= setTimeout(() => { telling = undefined; devices.wrote(to) }, WROTE_MS) }

  const decisions = await openDecisions({
    book, reader, model: model.model, log, thinks: false,
    changed(now, before, why) {
      const step = decisionStep(now, before, (id) => handles(reader.agents()).get(id) ?? 'an agent that is gone', why)
      const from = last(now.id)
      if (step) trace({ kind: 'decision', ...step, agent: now.agent, decision: now.id, ...(from && { from: [from] }) })
    },
  })
  const notes = await openNotes({ book, log })
  const delivery = openDelivery({ reader, decisions, devices, trace })
  let talk: Talk | undefined
  let think: { think: Think; session: Session } | undefined
  const tools = await openTools({ reader, decisions, notes, talk: { delivery, turn: () => talk?.turn() }, log, trace })
  const session = openSession({ name: 'talk', system: prompt('talk'), tools: tools.access('talk'), model, folder, log, onFresh: () => talk?.fresh(), holds: TALK_HOLDS, trace })

  /** Whether it thinks here: undefined until the devices have said. */
  let isMine: boolean | undefined
  let turning: Promise<void> = Promise.resolve()
  /** Of the person's computers with Chief at work one thinks. The others show what it finds, and talk with the person. */
  const thinks = (on: boolean, from?: string): void => {
    clearTimeout(alone)
    if (isMine === on) return
    isMine = on
    log(`think: ${on ? 'the Chief of this computer thinks' : 'another computer\'s Chief thinks'}`)
    decisions.thinks(on)
    turning = turning.then(async () => {
      if (!on) {
        const was = think
        think = undefined
        await Promise.all([was?.think.close(), was?.session.close()])
        return
      }
      const own = openSession({ name: 'think', system: prompt('think'), tools: tools.access('think'), model, folder, log, onFresh: () => think?.think.fresh(), thinks: THINKS, waits: untilFree, trace })
      think = {
        session: own,
        think: openThink({
          folder, reader, decisions, notes, session: own, ask: asking(model), log, trace, from,
          recall: (d, all, signal) => pickBeside(d, all, model, { signal }),
          reached(until) {
            to = until
            book.wrote?.()
          },
        }),
      }
    }).catch((error: unknown) => log(`think: it could not be ${on ? 'opened' : 'closed'} (${errorKind(error)})`))
  }
  const alone = setTimeout(() => thinks(true), ALONE_MS)

  talk = openTalk({
    book, reader, decisions, notes, delivery, devices, session, log, trace, about: last,
    behind: () => think?.think.behind() ?? { agents: 0, starting: isMine !== false },
    reason: (asked) => reason({ ...asked, ...SECOND_TOKENS, access: model, timeoutMs: SECOND_MS, theirs: true }),
  })
  const light = (): void => { void devices.light(decisions.open().length) }
  const unfollow = decisions.follow(light)
  light()

  return {
    line(line) {
      if ('thinks' in line) thinks(line.thinks, line.from)
      else if ('shared' in line) for (const part of [decisions, notes, talk!]) part.shared()
      else if ('taken' in line) decisions.taken(line.taken)
      else talk!.line(line)
    },
    async close() {
      thinks(false)
      unfollow()
      decisions.stop()
      await Promise.all([talk!.close(), turning, session.close()])
      clearTimeout(telling)
      await tools.close()
    },
  }
}
