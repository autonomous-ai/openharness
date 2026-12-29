/** Chief's brain, put together: the decisions, the tools, and the two sessions that think and talk. */
import type { OpenBrain } from '../types.js'
import { openDecisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { asking } from './look.js'
import { handles } from './names.js'
import { openNotes } from './notes.js'
import { prompt } from './prompts.js'
import { reason, untilFree } from './reason.js'
import { SECOND_MS, SECOND_TOKENS } from './second.js'
import { openSession } from './session.js'
import { chained, decisionStep, untraced } from './steps.js'
import { openTalk, TALK_HOLDS, type Talk } from './talk.js'
import { openThink, THINKS, type Think } from './think.js'
import { openTools } from './tools.js'

export const openBrain: OpenBrain = async ({ folder, reader, devices, model, log, trace: write = untraced }) => {
  // One chain for all of them: what became of a decision points at its last step, whoever took that.
  const { trace, last } = chained(write)
  const [decisions, notes] = await Promise.all([
    openDecisions({
      folder, reader, model: model.model, log,
      changed(now, before, why) {
        const step = decisionStep(now, before, (id) => handles(reader.agents()).get(id) ?? 'an agent that is gone', why)
        const from = last(now.id)
        if (step) trace({ kind: 'decision', ...step, agent: now.agent, decision: now.id, ...(from && { from: [from] }) })
      },
    }),
    openNotes({ folder, log }),
  ])
  const delivery = openDelivery({ reader, decisions, devices, trace })
  let talk: Talk | undefined
  let think: Think | undefined
  const tools = await openTools({ reader, decisions, notes, talk: { delivery, turn: () => talk?.turn() }, log, trace })
  const sessions = {
    think: openSession({ name: 'think', system: prompt('think'), tools: tools.access('think'), model, folder, log, onFresh: () => think?.fresh(), thinks: THINKS, waits: untilFree, trace }),
    talk: openSession({ name: 'talk', system: prompt('talk'), tools: tools.access('talk'), model, folder, log, onFresh: () => talk?.fresh(), holds: TALK_HOLDS, trace }),
  }
  talk = openTalk({
    folder, reader, decisions, notes, delivery, devices, session: sessions.talk, log, trace, about: last,
    behind: () => think?.behind() ?? { agents: 0, starting: true },
    reason: (asked) => reason({ ...asked, ...SECOND_TOKENS, access: model, timeoutMs: SECOND_MS, theirs: true }),
  })
  think = openThink({ folder, reader, decisions, notes, session: sessions.think, ask: asking(model), log, trace })
  const light = (): void => { void devices.light(decisions.open().length) }
  const unfollow = decisions.follow(light)
  light()

  return {
    line(line) { talk.line(line) },
    async close() {
      unfollow()
      decisions.stop()
      await Promise.all([talk.close(), think.close(), sessions.think.close(), sessions.talk.close()])
      await tools.close()
    },
  }
}
