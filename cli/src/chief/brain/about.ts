/**
 * What a question is about, for who hears it out of nowhere: "what is that?", "what is it for?". Two sentences in the person's own
 * world, written behind the question once it is open, with time to think, and said the moment they ask. Asked of the model only then,
 * it took 2 to 9 s, and twice came what they had just not understood (2026-12-29).
 */
import { redact } from '../listen/redact.js'
import type { ChiefMessage, Decision } from '../types.js'
import { invented, OWN_VIEW } from './check.js'
import { namesIn } from './could.js'
import { shown } from './describe.js'
import { plain, wrongTongue, type Tongue } from './heard.js'
import { asOf, daysIn } from './passing.js'
import { jsonIn } from './reason.js'
import { asSaid, COMPUTERS, IN } from './sound.js'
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

const DAY_MS = 24 * 60 * 60_000
const OWN_NAMES = `(?:${Object.values(IN).join('|')})`, LANGUAGE = new RegExp(`(?<=[.!?…])[\\s([–—-]*${OWN_NAMES}\\W*$|\\s*[([–—]\\s*${OWN_NAMES}[)\\]\\s]*(?=\\.?\\s*$)`, 'u')
/** That they are to agree is a view too. */
const PRESSES = /\b(?:say|says|needs?|give it) (?:an? |your )?(?:yes|no|okay|ok)\b/i

/** What it said, held to what can be heard and to what is known; or why not. They decide by it, and may ask days after [now]. */
export function readAbout(text: string, known: string[], spoken: string, tongue: Tongue, now: number): { about: string } | { bad: string } {
  const said = jsonIn(text)?.about
  if (typeof said !== 'string' || !said.trim()) return { bad: 'it gave nothing that can be read' }
  // Now and then it names the language it was told to write in: before it, after it, or in brackets at its end.
  const all = sentences(asSaid(said.replace(/^\s*\[\w+\]\s*/, '').replace(LANGUAGE, ''))).filter((one) => !Object.values(IN).includes(one.replace(/\W+$/, ''))), from = all.findIndex((one) => one.endsWith('?'))
  // What it asks comes after it in the words that they heard. What follows a question answers that, and says nothing without it: "Yes."
  if (from >= 0 && all.slice(from).some((one) => !one.endsWith('?'))) return { bad: 'it asks something and goes on' }
  const about = (from < 0 ? all : all.slice(0, from)).join(' '), facts = known.join('\n'), unknown = invented(about, known)
  if (!about) return { bad: 'it only asks' }
  if (about.length > MOST) return { bad: `it is ${about.length} letters long, ${MOST} at most` }
  if (all.some((one) => wrongTongue(one, tongue))) return { bad: `it is not in ${IN[tongue]}` }
  if (COMPUTERS.test(about) || /^\s*[-*•]\s/.test(about) || redact(about) !== about) return { bad: 'it holds a mark, a path or a number that only a computer needs' }
  if (unknown) return { bad: `it says ${unknown}, which nothing says` }
  if (OWN_VIEW.test(about) || PRESSES.test(about)) return { bad: 'it holds an own view, and they are to decide' }
  if (asOf(about, now, now + DAY_MS) !== about) return { bad: 'it names a day that is over when they ask' }
  const days = daysIn(facts, now), stranger = namesIn(about).find((name) => !facts.toLowerCase().includes(name.toLowerCase()))
  if ([...daysIn(about, now)].some((day) => !days.has(day))) return { bad: 'it names a day that nothing names' }
  if (stranger) return { bad: `it names ${stranger}, which nothing does` }
  return plain(spoken).includes(plain(about)) ? { bad: 'it says again what they heard' } : { about }
}
