import type { Decision } from '../../types.js'
import { plain, saysNot, shares, type Tongue } from '../heard.js'
import { stamp } from '../page.js'
import type { Lasts } from '../effect.js'
import { lastingOf } from '../lasting.js'
import type { Stands } from '../brief.js'
import { holdsLimit } from '../second.js'
import { sentences } from '../speech.js'
import { holdsBack } from '../words.js'

/** A look can copy a whole prompt. Keep only the person's own restriction where one sentence carries it. */
export function restriction(quote: string): string {
  const lines = sentences(quote)
  if (lines.length < 2) return quote
  const held = lines.filter((line) => saysNot(line) || holdsLimit(line) || holdsBack(plain(line)))
  return held.length === 1 ? held[0]! : quote
}

const times = (words: string): string[] => words.match(/\b\d{1,2}:\d{2}\b/g) ?? []

/** The clock of the confirmed act, never the time that had been promised. */
export function reportTime(d: Decision): string {
  const named = times(d.warning?.did ?? '')
  if (named.length === 1) return named[0]!
  return d.saw?.text && Number.isFinite(Date.parse(d.saw.at)) ? stamp(d.saw.at).slice(-5) : ''
}

/** Only the first two sentences come from the look. A question, or a different actor, cannot change what a yes does. */
function checked(name: string, warning: NonNullable<Decision['warning']>, when: string, tongue: Tongue): string | undefined {
  const { action, against, did, plan } = warning
  const first = warning.instruction?.split(/[;；\n]/u, 1)[0]
  const instruction = first && sentences(first)[0]?.replace(/\.?$/u, '.')
  if (!action || !instruction || !action.startsWith(name + ' ')) return
  const act = action.slice(name.length + 1)
  if (![act, instruction].every((line) => /^[^.!?\n]+\.$/u.test(line) && line.length <= 140)) return
  const vi = tongue === 'vi'
  if (vi ? !instruction.startsWith('Trước đó đã dặn ') : !instruction.startsWith('You said ')) return
  if (did ? /^(?:will|sẽ|is going to|is about to)\s/iu.test(act) : !/^(?:will|is about to|sẽ tự)\s/iu.test(act)) return
  if (/\b(?:you|your|they|them|we|must|should|won't|not|never)\b/iu.test(act) || /(?:^| )(?:anh|chị|em|tôi|bạn|mình|không|chưa)(?= )/iu.test(act)) return
  const said = did ?? plan
  const short = !did && instruction === 'You said not to.' && saysNot(against)
  if (!said || !shares(act.replace(/^is about to /u, '').replace(/\d+/g, ''), said) || (!short && !shares(instruction, against))) return
  const reported = did ? times(did) : []
  const expected = reported.length ? reported : when ? [when] : []
  if (times(instruction).length) return
  // A past-tense report can name the act without a clock. Only the confirming message can supply its time.
  if (did && expected.length === 1 && !times(act).length) {
    return action.slice(0, -1) + (vi ? ' lúc ' : ' at ') + expected[0] + '. ' + instruction
  }
  if (times(act).join() !== expected.join()) return
  return short ? action.slice(0, -1) + ', and you said not to.' : action + ' ' + instruction
}

export function warningSaid(d: Decision, name: string, tongue: Tongue, ask = false): string {
  const warning = d.warning!
  const { did, plan } = warning
  const against = restriction(warning.against)
  const vi = tongue === 'vi'
  const when = did ? reportTime(d) : d.due ? stamp(d.due).slice(-5) : ''
  let words = checked(name, warning, when, tongue)
  if (!words) {
    const source = did ?? plan ?? d.topic ?? d.question
    const time = !did && when && !source.includes(when) ? (vi ? ` lúc ${when}` : ` at ${when}`) : ''
    words = vi ? `${name} báo: “${source}”${time} Trước đó đã dặn: “${against}”` : `${name} says, “${source}”${time} You said, “${against}”`
  }
  if (vi) words = words.replace(/\b(\d{1,2}):(\d{2})\b/g, '$1 giờ $2')
  if (did) return words + ' ' + reportQuestion(name, tongue)
  if (!ask) return words
  return words + (vi ? ` Nhắn ${name} chờ nhé?` : ` Should I tell ${name} to wait?`)
}

/** The question and the offer must agree, including when a private plan is read aloud. Judge the agent's plan alone:
 * what they had forbidden, or a word invented by the look, cannot make a different act weighty. */
export async function warningOf(d: Decision, name: string, tongue: Tongue, lasts: Lasts | undefined, signal: AbortSignal): Promise<{ text: string; stands: Stands }> {
  const { did, plan } = d.warning!
  const named = plan !== undefined && lastingOf(plan) !== undefined
  const ask = !did && !!plan && (lasts ? await lasts({ chosen: plan, isNamed: named }, signal) !== false : named)
  const stands: Stands = did ? { tells: true, replyTo: d.id } : ask
    ? { offer: { agent: d.agent, words: tongue === 'vi' ? 'Chờ' : 'Wait', warning: d.id } }
    : { tells: true }
  return { text: warningSaid(d, name, tongue, ask), stands }
}

export const reportQuestion = (name: string, tongue: Tongue): string =>
  tongue === 'vi' ? `Giờ nhắn gì cho ${name}?` : `What should I tell ${name}?`
