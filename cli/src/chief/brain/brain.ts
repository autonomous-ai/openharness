/** Chief's brain, put together: the decisions, the tools, and the two sessions that think and talk. */
import type { OpenBrain } from '../types.js'
import { openDecisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { lookAt } from './look.js'
import { openNotes } from './notes.js'
import { prompt } from './prompts.js'
import { openSession } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { openThink, THINKS, type Think } from './think.js'
import { openTools } from './tools.js'

/** Our server reads a conversation again whole at each turn, and the person waits for that: 1.0 to 1.4 s to the first word at
 *  6,000 tokens, 1.7 s at 20,000, 3.7 s at 60,000 (measured 2026-12-29). A new one starts at about 6,000. */
const TALK_HOLDS = 10_000

export const openBrain: OpenBrain = async ({ folder, reader, devices, model, log }) => {
  const [decisions, notes] = await Promise.all([openDecisions({ folder, reader, model: model.model, log }), openNotes({ folder, log })])
  const delivery = openDelivery({ reader, decisions, devices })
  let talk: Talk | undefined
  let think: Think | undefined
  const tools = await openTools({ reader, decisions, notes, talk: { delivery, turn: () => talk?.turn() }, log })
  const sessions = {
    think: openSession({ name: 'think', system: prompt('think'), tools: tools.access('think'), model, folder, log, onFresh: () => think?.fresh(), thinks: THINKS }),
    talk: openSession({ name: 'talk', system: prompt('talk'), tools: tools.access('talk'), model, folder, log, onFresh: () => talk?.fresh(), holds: TALK_HOLDS }),
  }
  talk = openTalk({ folder, reader, decisions, notes, delivery, devices, session: sessions.talk, log })
  think = openThink({ folder, reader, decisions, notes, session: sessions.think, look: (text, options) => lookAt(text, model, options), log })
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
