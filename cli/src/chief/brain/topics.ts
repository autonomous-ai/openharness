/**
 * What a question is called, in the language that they talk to Chief in. An agent that is written to in Vietnamese has Vietnamese topics, and to who speaks English Chief said "The giá điện
 * thoại came up." (2026-12-31). It is asked for behind the question, the moment it is seen that it will be needed, and nobody ever waits for it: until it is there Chief says whose question it is.
 */
import { redact } from '../listen/redact.js'
import type { Decision } from '../types.js'
import { invented, unsayable } from './check.js'
import { isOtherTopic, type Tongue } from './heard.js'
import { prompt } from './prompts.js'
import { reason, type LookAccess } from './reason.js'
import { asSaid, IN } from './sound.js'

export interface OtherTopic { topic: string; question: string; tongue: Tongue }
const TOPIC_MS = 20_000, MOST_WORDS = 7, MOST_LETTERS = 48

/** What the model wrote, held to what a topic is. */
export function readTopic(text: string, { topic, question, tongue }: OtherTopic): string | undefined {
  const said = asSaid(text.trim().split('\n')[0]!.replace(/^["“'‘]+|["”'’.!]+$/gu, '').trim()), known = [topic, question]
  if (!said || said.length > MOST_LETTERS || said.split(/\s+/u).length > MOST_WORDS || /[?:;]/u.test(said) || redact(said) !== said) return undefined
  return isOtherTopic(said, tongue === 'vi' ? said : undefined, tongue) || unsayable(said) !== undefined || invented(said, known) !== undefined ? undefined : said
}
/** Undefined: it gave nothing that can be said, or not in time. */
export async function topicElse(asked: OtherTopic, access: LookAccess, signal: AbortSignal): Promise<string | undefined> {
  const text = redact(`It is called: "${asked.topic}"\nThe question: "${asked.question}"\nWrite it in ${IN[asked.tongue]}.`)
  return await reason({ system: prompt('topic'), text, access, thinking: 0, maxTokens: 40, timeoutMs: TOPIC_MS, signal, last: true }).then((said) => readTopic(said.text, asked), () => undefined)
}

/** One that came to nothing is asked for once more, and no more than that. */
const TRIES = 2
export interface Topics { of(d: Pick<Decision, 'id' | 'topic' | 'question'>, tongue: Tongue): string | undefined; close(): void }
export function openTopics(ask: ((asked: OtherTopic, signal: AbortSignal) => Promise<string | undefined>) | undefined): Topics {
  const all = new Map<string, { said?: string; tries: number; isAsked: boolean }>(), over = new AbortController()
  return {
    /** What is there now. Where there is none it is asked for from here on. */
    of({ id, topic, question }, tongue) {
      const key = `${id} ${tongue} ${topic}`, was = all.get(key)
      if (was?.said !== undefined) return was.said
      if (!ask || topic === undefined || !isOtherTopic(topic, question, tongue)) return undefined
      const one = was ?? { tries: 0, isAsked: false }
      if (one.isAsked || one.tries >= TRIES || over.signal.aborted) return undefined
      one.isAsked = true; one.tries++
      all.set(key, one)
      void ask({ topic, question, tongue }, over.signal).catch(() => undefined).then((said) => { one.isAsked = false; if (said !== undefined) one.said = said })
      return undefined
    },
    close() { over.abort() },
  }
}
