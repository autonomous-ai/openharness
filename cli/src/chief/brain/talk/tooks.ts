/** What Chief answered for them by itself (decide/auto.ts), in a talk: that they hear of it, that they can ask, and that one of them goes another way. */
import { asksTook, BY_NAME, changesTook, NOTHING_TOOK, tookAll, tookBefore, whyTook } from '../../decide/took.js'
import type { Decision } from '../../types.js'
import { asksElse, asksWhy, isNo, isShaky, isYes, shares, shortOf, wantsMore, asksViewOn, plain } from '../heard.js'
import { mentioned, NAMED } from '../names.js'
import { bareOption, backSaid, MOST_LETTERS, optionsSaid, SAID, whichSaid } from '../speech.js'
import type { Answering, Talking } from './talking.js'

/** What is older is no news, and no longer what they ask for. */
const DAYS_MS = 7 * 24 * 60 * 60_000
/** As it is written down that they heard of it, on every computer of theirs. */
const toldAs = (id: string): string => `took ${id}`

export interface Tooks {
  /** Chief took some for them that they have not heard of. */
  hasTooks(): boolean
  /** That Chief took some for them, which they have not heard of: once in a talk, before all else, and as much of it as there is room for beside so many
   *  letters. [told]: what is kept of it with the line it is said in. */
  tookFirst(letters: number): { said: string; ids: string[]; told: string[] } | undefined
  /** It was cut off before they had heard it: it is told in the next talk. */
  untold(ids: string[]): void
  /** What they say of those. True once the turn is answered. */
  ofTooks(turn: Answering, did: (line: string, doing: () => Promise<unknown>) => Promise<true>): Promise<boolean>
}

export function openTooks(talk: Talking): Tooks {
  /** The newest first. */
  const all = (): Decision[] => talk.decisions.all().filter((d) => d.how === 'auto' && talk.now() - Date.parse(d.called ?? d.t) < DAYS_MS).sort((a, b) => ((a.called ?? '') > (b.called ?? '') ? -1 : 1))
  const nameOf = (d: Decision): string => talk.nameOf(d.agent)
  const isNamed = (d: Decision, words: string): boolean => mentioned(talk.reader.agents(), words).some((one) => one.score >= NAMED && one.agent.id === d.agent) || (d.topic !== undefined && shares(words, d.topic))
  /** They want it so: it goes to its agent as their own answer, and is one from then on. */
  const change = async (turn: Answering, d: Decision, more: { option?: number; words?: string }, did: Parameters<Tooks['ofTooks']>[1]): Promise<boolean> => {
    const went = await talk.delivery.change(turn, d.id, more)
    if (turn.asking) return did('a second reader takes that for something else: they are asked', () => turn.asking!)
    return went.ok ? did(`they want what Chief took for ${nameOf(d)} another way: it goes to it as their own answer`, () => talk.finish(turn, '')) : false
  }

  const news = (): Decision[] => (talk.talking && !talk.talking.hasTook ? all().filter((d) => !talk.begun.raised.has(toldAs(d.id))) : [])

  return {
    hasTooks: () => news().length > 0,
    tookFirst(letters) {
      const these = news()
      if (!these.length) return undefined
      const said = [false, true].map((isShort) => tookAll(these, talk.nameOf, talk.tongue, isShort)).find((one) => letters + 1 + one.length <= MOST_LETTERS)
      if (said === undefined) return undefined
      talk.talking!.hasTook = true
      return { said, ids: these.map((d) => d.id), told: these.map((d) => toldAs(d.id)) }
    },
    untold(ids) {
      for (const id of ids) talk.begun.raised.delete(toldAs(id))
      if (talk.talking) delete talk.talking.hasTook
    },
    async ofTooks(turn, did) {
      const { asked, heard, stands } = turn, told = (stands.took ?? []).flatMap((id) => { const d = talk.decisions.get(id); return d?.how === 'auto' ? [d] : [] }), left = stands.tookLeft ?? []
      const isAfter = told.length > 0, keeps = { ...(asked && { asks: asked.id }) }
      // "Em chọn cái nào?", with a question before them, is which one Chief would take. "Em đã chọn cái nào rồi?" is not.
      const asksPick = asked !== undefined && !isAfter && asksViewOn(heard, asked, talk.nameOf(asked.agent)) && !/(?:^| )(?:đã|tự|rồi|xong|được)(?= |$)/u.test(plain(heard))
      if (!asksPick && asksTook(heard, isAfter && !asked)) {
        const some = isAfter && told.length > BY_NAME ? told : all(), first = some.slice(0, BY_NAME), rest = some.slice(BY_NAME)
        if (talk.talking) talk.talking.hasTook = true
        if (!some.length) return did('they ask what Chief took for them: nothing', () => talk.finish(turn, NOTHING_TOOK[talk.tongue], keeps))
        return did('they ask what Chief took for them, the newest first', () => talk.finish(turn, tookBefore(first, some.length, talk.nameOf, talk.tongue), { took: first.map((d) => d.id), ...(rest.length && { tookLeft: rest.map((d) => d.id) }), told: first.map((d) => toldAs(d.id)), ...keeps }))
      }
      if (left.length && !asked && (wantsMore(heard) || asksElse(heard) || shortOf(heard) === 'next' || /^(?:and|yes|go on|more)$/iu.test(heard.replace(/[?.!]/g, '')))) {
        const some = left.flatMap((id) => talk.decisions.get(id) ?? []), first = some.slice(0, BY_NAME), rest = some.slice(BY_NAME)
        return did('they want the ones before those', () => talk.finish(turn, tookAll(first, talk.nameOf, talk.tongue), { took: first.map((d) => d.id), ...(rest.length && { tookLeft: rest.map((d) => d.id) }), told: first.map((d) => toldAs(d.id)) }))
      }
      const { redo } = stands, again = redo && talk.decisions.get(redo.id)
      if (redo && again?.how === 'auto' && !turn.question) {
        if (isYes(heard)) return change(turn, again, redo, did)
        if (isNo(heard)) return did('it stays as Chief took it', () => talk.finish(turn, SAID.okay[talk.tongue], keeps))
      }
      if (!isAfter) return false
      if (!asked && asksWhy(heard)) return did('they ask why Chief took that', () => talk.finish(turn, whyTook(told, talk.nameOf, talk.tongue), { took: told.map((d) => d.id) }))
      const one = changesTook(heard, told, asked, isNamed, nameOf)
      if (!one) return false
      if (one === 'which') return did('they want one of those another way, and do not say which: they are asked', () => talk.finish(turn, whichSaid([...new Set(told.map(nameOf))], talk.tongue), { took: told.map((d) => d.id), ...keeps }))
      const { d, option, sure } = one
      if (option === undefined) return did('they want it another way, and there is more than one: they are asked', () => talk.finish(turn, optionsSaid(d.options.filter((_, at) => at !== d.call), talk.tongue), { took: [d.id], ...keeps }))
      if (!sure || isShaky(heard, turn.unsure)) return did(`they may want "${d.options[option]}" of what Chief took: it is said back first`, () => talk.finish(turn, backSaid(bareOption(d.options[option]!), talk.tongue), { took: [d.id], redo: { id: d.id, option }, ...keeps }))
      return change(turn, d, { option }, did)
    },
  }
}
