/**
 * How the person's word reaches an agent, for the tools and for Talk alike. Two rules live here and no model can pass them:
 * nothing goes to an agent but what the person said in the turn of talk that is open, and what is told about it is what the
 * delivery answered. What an agent is sent is put together here from the choice and the person's own words.
 */
import type { ChiefAgent, Decision, Devices, Reader } from '../types.js'
import { findAgent, isOpen } from './check.js'
import { choiceOf, optionOf, plain, type Decisions } from './decisions.js'
import { meant } from './speech.js'

export interface Sent {
  agent: string
  ok: boolean
  held?: boolean
  reason?: string
  /** The person did not name this agent's question as they were asked it: they are told who got their words. */
  name?: true
}

/** What the person said, while Chief answers it. */
export interface Turn {
  /** Their words, whole. */
  heard: string
  /** What Chief said last before that. */
  before: string
  /** The decision Chief had just put to them. */
  table?: string
  /** Aborted by a cut-in: nothing more is sent. */
  signal: AbortSignal
  /** What the deliveries of this turn answered, in order. */
  sent: Sent[]
  /** The same thing asked for twice in a turn is done once (a session that died and was asked again). */
  done: Map<string, Promise<Delivered>>
  /** Something was done for them that is not a delivery: put off, a rule kept. */
  did?: boolean
  /** Told as a delivery is over, with the words of theirs it was for. */
  onSent?: (words: string) => void
}

/** `why` goes back to the model. */
export type Delivered = { ok: true; sent: Sent[] } | { ok: false; why: string }

export interface Delivery {
  decide(turn: Turn | undefined, input: { decision: string; option?: string | number; words: string; reason?: string }): Promise<Delivered>
  tell(turn: Turn | undefined, input: { agents: string[]; message: string; words: string }): Promise<Delivered>
}

/** The most agents one turn of talk may reach. */
export const MOST_SENDS = 20

const no = (why: string): Delivered => ({ ok: false, why })

/** The part of [heard] that [words] are, in the person's own spelling. When the model got a few words of a quote wrong, all of it. */
export function theirWords(heard: string, words: string): string | undefined {
  const said = plain(words)
  if (!said) return undefined
  const parts = [...heard.matchAll(/[\p{L}\p{N}\p{M}]+/gu)]
  const all = parts.map((part) => plain(part[0]))
  const want = said.split(' ')
  for (let at = 0; at + want.length <= all.length; at++) {
    if (!want.every((word, i) => all[at + i] === word)) continue
    const end = parts[at + want.length - 1]
    return heard.slice(parts[at].index, end.index + end[0].length)
  }
  const has = new Set(all)
  return want.filter((word) => has.has(word)).length / want.length >= 0.6 ? heard.trim() : undefined
}

const YES = /^(?:yes|yeah|yep|yup|sure|ok|okay|oke|go|go ahead|do it|approve|approved|có|ừ|ừm|được|đồng ý|duyệt|làm đi|ok đi)\b/u
const NO = /^(?:no(?! (?:problem|worries|doubt|issue|objection))|nope|nah|don t|do not|never|stop|không(?! (?:sao|vấn đề|có vấn đề))|đừng|chưa|thôi|khoan)(?=\s|$)/u
/** The option is the opposite of what they said: "no" with "Yes, open it". */
const against = (option: string, words: string): boolean => {
  const [a, b] = [plain(option), plain(words)]
  return (NO.test(b) && /^(?:yes|có|đồng ý)(?=\s|$)/u.test(a)) || (YES.test(b) && /^(?:no|không|đừng)(?=\s|$)/u.test(a))
}

const COMMON = new Set(('to of in on at for from by with and or but is are was were be been am i me my we us our you your they them their he she his her what which who when how why '
  + 'can could will would should may might just now then there here not all any some so if as about up out let get got have has had want need '
  + 'cho là và của với một các những thì mà ở để tôi em anh chị bạn mình nó họ gì sao nào khi nếu đã đang sẽ rồi còn cũng thôi nữa lại ra vào lên xuống').split(' '))
const BARE = new Set(('yes yeah yep yup no nope nah sure ok okay oke go ahead do it that this one the a please right correct exactly fine good approve approved '
  + 'first second third last option có không ừ ừm được đúng rồi đồng ý duyệt làm cái này kia đó đầu tiên thứ nhất hai ba chọn lấy ok').split(' '))
/** Words that answer a question and name nothing: they are about what was just asked, and about nothing else. */
const bare = (words: string): boolean => meant(words).every((word) => BARE.has(word) || /^\d$/.test(word))

const numbers = (text: string): string[] => text.match(/\d+(?:[.,:]\d+)*/g) ?? []
const shares = (a: string, b: string): boolean => {
  const said = (text: string): string[] => meant(text).filter((word) => word.length > 1 && !BARE.has(word) && !COMMON.has(word)).map((word) => word.slice(0, 5))
  const has = new Set(said(b))
  return said(a).some((word) => has.has(word))
}

/**
 * What an agent reads as the answer to its question. The choice alone is the first line: a question on its screen is answered
 * by it. All they said comes after, whatever part of it the model took: "only for the US" had lost its "not Europe yet".
 */
export function answerText(d: Pick<Decision, 'question' | 'options'>, call: number | null, words: string, heard: string): string {
  const first = call === null ? words : d.options[call]
  return `${first}\n\nThat is my answer to "${d.question}".${plain(first) === plain(heard) ? '' : ` What I said aloud to Chief: "${heard}"`}`
}

export function openDelivery({ reader, decisions, devices }: { reader: Reader; decisions: Decisions; devices: Devices }): Delivery {
  const send = async (turn: Turn, agent: string, text: string, name?: true): Promise<Sent> => {
    // Listen will read these words as the person's own; they are, but not typed.
    decisions.sending(agent, text)
    const answer = await devices.send({ agentId: agent, text }).catch(() => ({ ok: false, reason: undefined, held: undefined }))
    const sent: Sent = { agent, ok: answer.ok === true, ...(answer.ok && answer.held && { held: true }), ...(!answer.ok && answer.reason && { reason: answer.reason }), ...(name && { name }) }
    turn.sent.push(sent)
    return sent
  }
  /** Why nothing may be sent now, or the person's own words for it. */
  const theirs = (turn: Turn | undefined, words: string): { ok: true; turn: Turn; words: string } | { ok: false; why: string } => {
    if (!turn || turn.signal.aborted) return { ok: false, why: 'Nobody is talking to you now, so nothing was sent.' }
    const quoted = theirWords(turn.heard, words)
    return quoted === undefined ? { ok: false, why: `They did not say that, so nothing was sent. words is a part of what they just said: "${turn.heard}"` } : { ok: true, turn, words: quoted }
  }
  const once = (turn: Turn, key: string, run: () => Promise<Delivered>): Promise<Delivered> => {
    const before = turn.done.get(key)
    if (before) return before
    const running = run()
    turn.done.set(key, running)
    return running
  }

  return {
    async decide(turn, input) {
      const said = theirs(turn, input.words)
      if (!said.ok) return said
      const { words } = said
      const id = String(input.decision ?? '').trim()
      const known = said.turn.done.get(`decide ${id}`)
      if (known) return known
      const d = decisions.get(id)
      if (!d) return no(`No decision is called "${id.slice(0, 20)}". Use an id from <waiting>, or tell for anything else.`)
      if (!isOpen(d)) return no(d.how === 'typed' ? `${d.id} is closed: they answered it at the keyboard.` : `${d.id} is closed: ${d.how === 'said' ? 'they have already decided it' : 'its agent moved on without it'}. Use tell to say something else to the agent.`)
      const name = reader.agent(d.agent)?.name ?? ''
      // "Yes" is about what they were just asked. For any other decision their words have to say which.
      const about = `${d.question} ${d.options.join(' ')} ${d.spoken} ${name}`
      const asked = said.turn.table === d.id
      if (!asked && !shares(words, about) && (said.turn.table !== undefined || !shares(said.turn.heard, about))) {
        return no(`They have not been asked ${d.id} yet, and "${words}" does not say it is about that. Nothing was sent. Put it to them first, in its own words.`)
      }
      // Their very words for one of the options stand over what the model made of them.
      const exact = asked ? choiceOf(d, words) : optionOf(d.options, words)
      const given = input.option
      const picked = exact ?? (given === undefined || given === null || given === '' ? null
        : optionOf(d.options, String(given)) ?? (/^\d$/.test(String(given)) && d.options[Number(given) - 1] !== undefined ? Number(given) - 1 : undefined))
      if (picked === undefined) return no(`option is one of: ${d.options.map((option) => `"${option}"`).join(', ')}. Leave it out when they want something else. Nothing was sent.`)
      if (picked !== null && against(d.options[picked], words)) return no(`They said "${words}", which is not "${d.options[picked]}". Nothing was sent. If you are not sure what they want, ask.`)

      return once(said.turn, `decide ${id}`, async () => {
        const release = decisions.answering(d.id)
        try {
          const text = answerText(d, picked, words, said.turn.heard)
          const sent = await Promise.all([d.agent, ...d.also?.map((side) => side.agent) ?? []].map((agent) => send(said.turn, agent, text, asked ? undefined : true)))
          const reason = input.reason ? theirWords(said.turn.heard, input.reason) : undefined
          decisions.called(d.id, { call: picked, words: said.turn.heard, ...(reason && { reason }), sent: sent.map(({ name: _, ...one }) => one) })
          said.turn.onSent?.(words)
          return { ok: true, sent }
        } finally { release() }
      })
    },
    async tell(turn, input) {
      const said = theirs(turn, input.words)
      if (!said.ok) return said
      const { words } = said
      if (bare(words) && !said.turn.before.includes('?')) return no(`"${words}" answers nothing you asked. Nothing was sent. Ask what they want sent, and to whom.`)
      const to: ChiefAgent[] = []
      for (const one of input.agents) {
        const found = findAgent(reader.agents(), one)
        if (!found.ok) return no(`${found.why} Nothing was sent.`)
        if (found.agent.state === 'gone' || found.agent.state === 'stopped') return no(`${found.agent.name} is not running, so it cannot take an order. Nothing was sent.`)
        if (!to.some((agent) => agent.id === found.agent.id)) to.push(found.agent)
      }
      if (!to.length) return no('Say which agent. Nothing was sent.')
      if (to.length + said.turn.sent.length > MOST_SENDS) return no(`At most ${MOST_SENDS} agents at a time. Nothing was sent.`)
      // The model may put an order in its own words for the agent, with what "that one" means. An order that has a number
      // they never heard, or shares no word with what was said, is not theirs: then the agent gets their words as they are.
      const message = input.message.trim()
      const source = `${said.turn.heard} ${said.turn.before}`
      const known = new Set(numbers(source))
      const faithful = message !== '' && message.length <= 2_000 && numbers(message).every((n) => known.has(n)) && shares(message, source)
      const text = plain(message) === plain(said.turn.heard) ? message : `${faithful ? message : words}\n\nWhat I said aloud to Chief: "${said.turn.heard}"`
      const sent = await Promise.all(to.map(async (agent) => once(said.turn, `tell ${agent.id} ${plain(text)}`, async () => ({ ok: true, sent: [await send(said.turn, agent.id, text, true)] }))))
      said.turn.onSent?.(words)
      return { ok: true, sent: sent.flatMap((one) => (one.ok ? one.sent : [])) }
    },
  }
}
