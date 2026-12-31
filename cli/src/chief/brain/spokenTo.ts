/**
 * "Tell Mill to cut the paper.", and the model's tool named Oven: it went to Oven, and they heard "Sent to Oven!" (2026-12-31). The names in their words are held
 * against whom it would go to, at the door of every sending (deliver.ts), and nothing of how they say it: that list never ends. Of two that they name it is as
 * the model has it, and they hear whom it went to.
 */
import type { ChiefAgent } from '../types.js'
import { plain } from './heard.js'
import { namesIn, saysMany } from './saidWhom.js'

const IT = /(?:^| )(?:(?:tell|ask|have|let|remind|bảo|nhờ|nhắn|kêu|nói|nhắc|dặn|hỏi)(?: với)? (?:it|him|her|them|nó|họ|đứa đó|con đó)|(?:it|they) (?:should|can|could|must|may|has to|have to|needs to|need to)|(?:nó|họ) (?:nên|phải|cứ|có thể))(?= |$)/u
/** Whether their words are for [id]. True: they name it. False: they name others alone. Undefined: no name says it. [of]: whose matter is being talked of. Told to "it", to that one, a name is
 *  a word of what it is told: "tell it to update the docs". */
export function isFor(heard: string, agents: ChiefAgent[], id: string, of?: readonly string[]): boolean | undefined {
  if (saysMany(heard)) return undefined
  const isIt_ = IT.test(plain(heard))
  if (isIt_ && (!of || of.includes(id))) return of && true
  const { named } = namesIn(agents, heard), own = agents.find((one) => one.id === id), isIt = agents.some((one) => named.includes(one.id) && own !== undefined && plain(one.name) === plain(own.name))
  if (named.length) return isIt
  return isIt_ && of?.length ? false : undefined
}
