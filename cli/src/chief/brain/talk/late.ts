/** A deadline that passed between runs, or while the wall clock went on and the computer slept. */
import type { ChiefMessage, Decision } from '../../types.js'
import type { Tongue } from '../heard.js'
import type { Talking } from './talking.js'

const DAY = 86_400_000
const LIMIT = 80
const key = (d: Decision): string => `deadline:${d.id}`
type Outcome = { kind: 'chose'; option: string } | { kind: 'waiting'; since?: string } | { kind: 'unknown' }

/** Only an agent's own words can say what it chose. A promise, the passage of time and a tool call cannot. */
function result(d: Decision, messages: ChiefMessage[], stillAsks: boolean, since?: string): Outcome {
  const words = messages.filter((m) => m.from === 'agent')
  for (const m of words.toReversed()) {
    const chose = /^(?:I (?:went (?:ahead )?with|chose|picked|took)|Tôi đã chọn) ([^.!?\n]+)[.!]?$/iu.exec(m.text.trim())
    if (!chose) continue
    const option = d.options.find((o) => o.toLowerCase() === chose[1]!.trim().toLowerCase())
    if (option) return { kind: 'chose', option }
  }
  const last = messages.at(-1)
  const saysSo = last?.from === 'agent' && /^(?:I(?: am|['’]m) still waiting for your (?:answer|decision)|Tôi vẫn chờ (?:anh|chị|bạn) trả lời)\b/iu.test(last.text.trim())
  if (!d.how && (stillAsks || saysSo)) return { kind: 'waiting', since }
  return { kind: 'unknown' }
}

function day(at: string | undefined, now: number, tongue: Tongue): string {
  if (!at) return ''
  const date = new Date(at), today = new Date(now)
  if (!Number.isFinite(date.getTime()) || date.getTime() > now || now - date.getTime() >= 7 * DAY) return ''
  const here = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  if (date.getTime() < here && date.getTime() >= here - DAY && date.getHours() >= 18) return tongue === 'vi' ? 'tối qua' : 'last night'
  return date.toLocaleDateString(tongue === 'vi' ? 'vi-VN' : 'en-GB', { weekday: 'long' }).replace(/^Thứ/u, 'thứ')
}

function words(d: Decision, name: string, outcome: Outcome, now: number, tongue: Tongue): string {
  const vi = tongue === 'vi'
  if (outcome.kind === 'chose') return vi ? `${name} đã chọn ${outcome.option}.` : `${name} chose ${outcome.option}.`
  if (outcome.kind === 'waiting') {
    const since = day(outcome.since, now, tongue)
    const [a, b] = d.options
    const pair = d.options.length === 2 && a && b
    if (vi) return `${name} vẫn chờ câu trả lời${since ? ` từ ${since}` : ''}. ${pair ? `Chọn ${a} hay ${b}?` : 'Chọn phương án nào?'}`
    return `${name} has been waiting for your answer${since ? ` since ${since}` : ''}. ${pair ? `Do you want ${a} or ${b}?` : 'What do you choose?'}`
  }
  const when = day(d.due, now, tongue)
  if (vi) return `Hạn chót ${when ? `là ${when === 'tối qua' ? '' : 'hôm '}${when}` : 'đã qua'}. Chưa rõ ${name} đã quyết định hay chưa.`
  return `The deadline ${when ? `was ${when}` : 'has passed'}. I don't know if ${name} has decided.`
}

export function openLate(talk: Talking) {
  const found = new Map<string, Outcome>()
  let wall = 0, steady = performance.now()
  const read = async (d: Decision): Promise<Outcome> => {
    const agent = talk.reader.agent(d.agent)
    if (!agent || !d.message) return { kind: 'unknown' }
    const messages = await talk.reader.read(d.agent, { after: d.message - 1, limit: LIMIT + 1 }).catch(() => [])
    const asked = messages.find((m) => m.n === d.message && m.from === 'agent')
    const later = messages.filter((m) => m.n > d.message)
    const onScreen = agent.state === 'asking' && !!d.screen && agent.question?.id === d.screen
    // An open question can be the end of the turn. Silence since then is evidence only if it has stopped working.
    const atRest = !!asked && !later.length && agent.last === d.message && agent.state === 'idle'
      && await talk.reader.runs(d.agent).catch(() => null) === 0
    return result(d, later, onScreen || atRest, d.saw?.at ?? asked?.at)
  }
  const active = (d: Decision): boolean => !talk.toldOf(key(d)) && (!d.how || d.how === 'moved_on')
  const check = (): void => {
    const now = talk.now(), tick = performance.now()
    const since = wall ? wall + tick - steady : 0
    wall = now
    steady = tick
    if (now - since < 60_000) return
    for (const d of talk.decisions.all()) {
      const end = Date.parse(d.due ?? '')
      if (d.warning?.did || !(end > since && end <= now) || !active(d) || found.has(d.id)) continue
      void read(d).then((outcome) => {
        if (talk.closed || !active(talk.decisions.get(d.id) ?? d)) return
        found.set(d.id, outcome)
        if (outcome.kind === 'chose' && !d.how) talk.decisions.settled(d.id, d.agent, 'moved_on', { outcome: outcome.option })
        talk.opening.changed()
      })
    }
  }
  const notes = () => [...found].flatMap(([id, outcome]) => {
    const d = talk.decisions.get(id)
    if (!d || !active(d) || outcome.kind === 'waiting') return []
    return [{ id: key(d), text: words(d, talk.nameOf(d.agent), outcome, talk.now(), talk.tongue) }]
  })
  const breach = (id: string) => talk.decisions.get(id.slice('deadline:'.length))?.warning?.did !== undefined
  const questions = () => talk.decisions.all().filter((d) => active(d) && (d.warning?.did || (!d.how && found.get(d.id)?.kind === 'waiting'))).map((d) => ({ id: key(d), topic: d.topic ?? '', agent: talk.nameOf(d.agent) }))
  const ask = async (id: string) => {
    const reported = talk.decisions.get(id.slice('deadline:'.length))
    if (reported?.warning?.did && active(reported)) {
      const { against, did } = reported.warning
      const name = talk.nameOf(reported.agent)
      const text = talk.tongue === 'vi' ? `${name} báo: “${did}” Trước đó đã dặn: “${against}”` : `${name} says, “${did}” You said, “${against}”`
      return { d: reported, text }
    }
    const d = talk.decisions.open().find((one) => key(one) === id)
    if (!d || !active(d) || !await talk.still(d.id, 3_000)) return undefined
    const outcome = await read(d)
    const current = talk.decisions.open().find((one) => one.id === d.id)
    if (!current || !active(current)) return undefined
    found.set(d.id, outcome)
    if (outcome.kind !== 'waiting') return undefined
    return { d: current, text: words(current, talk.nameOf(d.agent), outcome, talk.now(), talk.tongue) }
  }
  /** Never repeat a promise in the future tense once its time has passed, including after another restart. */
  const expired = (d: Decision): boolean => !!d.due && Date.parse(d.due) <= talk.now() && !d.isAtKeyboard
  const unknown = (id: string): boolean => {
    const d = talk.decisions.get(id)
    return !!d && expired(d) && found.get(id)?.kind !== 'waiting'
  }
  const say = (d: Decision): string | undefined => {
    if (!expired(d)) return undefined
    return words(d, talk.nameOf(d.agent), found.get(d.id) ?? { kind: 'unknown' }, talk.now(), talk.tongue)
  }
  return { check, notes, questions, ask, unknown, say, breach }
}

export type Late = ReturnType<typeof openLate>
