/**
 * The person's words go to an agent as they were said, and its own name may be in them: "Ask Docs how much space it needs." went to
 * Docs, which did not know that it is Docs, and wrote that it had sent a message to Docs (2026-12-30). Code turns no sentence round
 * for that, and no model does: one fixed line behind their words says whom they are for.
 */
import type { ChiefAgent } from '../types.js'
import { handles, mentioned } from './names.js'
import { JUST_BEFORE, PUTS_RIGHT, SAME_AS } from './thatOne.js'

const lineFor = (name: string): string => `This is for you, ${name}. I said it aloud to Chief.`

/** [text], and that line behind it where [words], what [agent] is to do or answer, still hold its own name. */
export function forYou(text: string, words: string, agent: ChiefAgent, all: ChiefAgent[]): string {
  const name = handles(all).get(agent.id)
  return name !== undefined && mentioned(all, words).some((one) => one.agent.id === agent.id) ? `${text}\n\n${lineFor(name)}` : text
}

/** Whether [text] is [words] as they went to an agent, with that line or without it. */
export const isAsSent = (text: string | undefined, words: string): boolean => text === words || ['This is for you, ', JUST_BEFORE, SAME_AS, PUTS_RIGHT].some((its) => text?.startsWith(`${words}\n\n${its}`))
