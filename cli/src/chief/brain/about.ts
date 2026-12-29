/**
 * What a question is about, for who hears it out of nowhere: "what is that?", "what is it for?". Two sentences in the person's own
 * world, written behind the question once it is open, with time to think, and said the moment they ask. Asked of the model only then,
 * it took 2 to 9 s, and twice came what they had just not understood (2026-12-29).
 */
import type { ChiefMessage, Decision } from '../types.js'
import { invented } from './check.js'
import { shown } from './describe.js'
import { plain, wrongTongue, type Tongue } from './heard.js'
import { jsonIn } from './reason.js'
import { asSaid, IN } from './sound.js'
import { sentences } from './speech.js'

/** Of the message it came from, and of each thing they asked that agent for. */
const WROTE_CHARS = 3_000
const ASKED_CHARS = 600
/** About eleven seconds: nobody listens longer to what they did not know they had. */
const MOST = 190

/** What the call is told. [near]: what was said in its agent's conversation up to the message it came from, the oldest first. */
export function aboutText(d: Pick<Decision, 'question' | 'facts' | 'spoken' | 'message'>, near: ChiefMessage[], tongue: Tongue): string {
  const asked = near.filter((m) => m.from === 'person').slice(-2), wrote = near.find((m) => m.n === d.message)
  return [
    ...(asked.length ? [`What the person asked that agent for, the oldest first:\n${asked.map((m) => shown(m, ASKED_CHARS)).join('\n')}`] : []),
    ...(wrote ? [`What it wrote:\n${shown(wrote, WROTE_CHARS)}`] : []),
    `The question: ${d.question}`,
    ...(d.facts.length ? [`What is known about it:\n${d.facts.map((one) => `- ${one}`).join('\n')}`] : []),
    `What the person heard: "${d.spoken}"`,
    `Write it in ${IN[tongue]}.`,
  ].join('\n\n')
}

/** What it said, held to what can be heard and to what is known; or why not. */
export function readAbout(text: string, known: string[], spoken: string, tongue: Tongue): { about: string } | { bad: string } {
  const said = jsonIn(text)?.about
  if (typeof said !== 'string' || !said.trim()) return { bad: 'it gave nothing that can be read' }
  // What it asks comes after it in the words that they heard. Now and then it names the language it was told to write in.
  const about = sentences(asSaid(said.replace(/^\s*\[\w+\]\s*/, ''))).filter((one) => !one.endsWith('?') && !Object.values(IN).includes(one.replace(/\W+$/, ''))).join(' '), unknown = invented(about, known)
  if (!about) return { bad: 'it only asks' }
  if (about.length > MOST) return { bad: `it is ${about.length} letters long, ${MOST} at most` }
  if (wrongTongue(about, tongue)) return { bad: `it is not in ${IN[tongue]}` }
  if (unknown) return { bad: `it says ${unknown}, which nothing says` }
  if (/[`*|{}<>[\]_]|https?:|#\d|\b\w{2,}\/\w{2,}/.test(about)) return { bad: 'it holds a mark, a path or a number that only a computer needs' }
  return plain(spoken).includes(plain(about)) ? { bad: 'it says again what they heard' } : { about }
}
