/** What the talk stands on: what was said, on every computer of theirs, what their next words are to, and what comes next. */
import { errorKind } from '../../../lib/log.js'
import { asHeard, heedful, type Advised } from '../../decide/advice.js'
import { redact } from '../../listen/redact.js'
import type { Decision } from '../../types.js'
import type { Exchange, Stands } from '../brief.js'
import { isIdea, isOpen } from '../check.js'
import { asksElse, asksElsewhere, asksPicture, content, isHum, isQuestion, isYesOrNo, lastTongues, staysWith, type Tongue } from '../heard.js'
import { againMs, type Raised, restMs } from '../opening.js'
import { mentioned, NAMED } from '../names.js'
import { wantsTopic, type Waits } from '../picking.js'
import { hasAll } from '../second.js'
import { matterOf, othersThan, saysOfOne } from '../orderToOne.js'
import { bareOption, isUntold, saysStillOpen, heardOpenSaid, tellSaid } from '../speech.js'
import { namedOf, saidTo, whichAgentSaid, whichOf, whichOpenSaid } from '../whichOpen.js'
import { REMEMBERED } from '../trueWords.js'
import { isAskedBy, putsOwn, wouldDo, STILL_MS, TABLE_MS, type Answering, type Talking, type Before } from './talking.js'

/** What they typed is read within so long, also where the first try fails, and Chief waits for it no longer than this: it takes 1.4 s. */
const DONE = Promise.resolve(), TYPED_MS = 20_000, TYPED_WAIT_MS = 2_000, TOOK_MS = 2_000

export interface StandsOn {
  readOn(): Exchange[]
  lastTongue(device?: string): Tongue
  /** The decision they were just asked, while it still waits. */
  onTable(): Advised | undefined
  /** A talk that is over has no question before them. */
  forget(last: { id: string; at: number } | undefined): void
  breaks(): void
  /** What was read back to them or offered is before them no more: they were silent, or cut it off before its end. */
  lapse(): void
  /** Those of these that still wait, in this order. */
  openOf(ids: string[]): Decision[]
  whichFor: Talking['whichFor']
  askWhichOpen: Talking['askWhichOpen']
  /** What they have just typed to an agent is read before Chief speaks of what that waits for. */
  typedFirst(turn: { heard: string; asked?: { id: string } }): Promise<unknown> | undefined
  /** The next of what they picked, while it still waits. */
  nextUp(): Promise<Decision | undefined>
  /** Those of [ids] that are of the agent of the first, or of [of]: a talk that Chief began is about the one it named first. Another's waits for their asking, or for a talk of its own. */
  ofOne(ids: string[], of?: string): string[]
  /** Those of what Chief had come for that may still come by themselves in this talk: of the agent that it named as it began, what they picked, and a warning. */
  comesNow(cameFor: string[]): Decision[]
  /** What Chief asked with this was whether to tell others than the one that asks [d]. */
  isOfOthers(stands: Stands, d: Decision): boolean
  /** With [one] they went to something else than [d]. */
  isElse(one: Exchange, d: Decision): boolean
  /** [d] is through with [heard]. The next of what they said yes to as Chief began, if that was the one before it and they stayed with it all the while; else none comes by itself any
   *  more in this talk. */
  nextAfter(d: Decision, heard: string): Promise<Decision | undefined>
  /** The same where [next], of the same agent, comes in between: what they said yes to goes on behind that. */
  staysAfter(d: Decision, heard: string, next: Decision): void
  /** They have heard this one: a "yes" is about it. */
  lay(d: Decision): void
  keep(exchange: Exchange, heardBySession: boolean): void
  heed(one: Exchange): void
  /** It, as it stands in that list. */
  row(d: Decision): Waits
  /** What waits, in the order of the list, as they call it. */
  waits(): Waits[]
  /** Chief's own ideas that are open, for whoever speaks of one. */
  ideaRows(): Waits[]
  /** The idea that may come by itself now: once nothing else waits, one in a talk, and none that they were told of already. */
  nextIdea(): Decision | undefined
  /** When they were told of a piece of news or an idea; not where they put an idea off since, and it has come back. */
  toldOf(id: string): Raised | undefined
  recent(): Before | undefined
  /** The talk is over: where Chief had asked them something and they said no word, that is learnt from (moment.ts). [isTapped]: they tapped it shut. */
  letGoBy(isTapped: boolean): void
}

export function openStandsOn(talk: Talking): StandsOn {
  const languages = lastTongues()
  const lastTongue = (device?: string) => languages.of(device, talk.tongue)
  const readOn = (): Exchange[] => {
    const all: Array<Exchange & { w: string }> = []
    talk.book.news('talk', (line) => { all.push(line as unknown as Exchange & { w: string }) })
    all.sort((a, b) => (a.t < b.t ? -1 : 1))
    // What was said on LIVE was to an agent, or by it. What they heard there is told.
    for (const one of all) if (one.to) for (const id of one.told ?? []) { talk.raise(id, Date.parse(one.t)); talk.counted.delete(id) } else heed(one)
    // Dropped at another computer, an order may wait at this one.
    for (const id of all.flatMap(({ unwanted }) => unwanted ?? [])) if (talk.underWay.has(id)) void talk.devices.drop(id).then((isOff) => { if (isOff) talk.forgo(id) }).catch(() => {})
    const lines = all.filter((one) => !one.landed && !one.makes && !one.to && !one.lost && !one.unwanted), news = lines.filter((one) => !one.over)
    news.forEach(languages.remember)
    talk.past = [...talk.past, ...news].sort((a, b) => (a.t < b.t ? -1 : 1)).slice(-REMEMBERED)
    for (const { makes } of all) if (makes) talk.heedMakes(makes)
    if (!talk.talking) talk.tongue = lastTongue(talk.pro?.device)
    const own = lines.filter((one) => !one.again), newest = own.length ? own.reduce((a, b) => (a.w > b.w ? a : b)) : undefined
    const lost = all.reduce((last, one) => (one.lost && one.w > last ? one.w : last), '')
    // It is one talk: what was asked at the other Pro is what their next words here are to.
    if (newest && !(talk.lastAt && newest.w < talk.lastAt)) {
      talk.lastAt = newest.w
      if (newest.over) forget(newest.table === undefined ? undefined : { id: newest.table, at: Date.parse(newest.t) })
      else {
        talk.before = { ...newest.stands, ...asHeard(newest.said, newest.stands?.advice), at: Date.parse(newest.t), step: '' }
        talk.queue = newest.stands?.queue ?? []
        if (newest.stands?.asks) talk.table = { id: newest.stands.asks, at: talk.before.at }
        // Chief began anew there: what was asked before that is before them no more.
        else if (lines.some((one) => one.began)) talk.table = undefined
      }
      // The talk went on there: what they had left open here may have gone since.
      talk.lapsed = undefined
    }
    if (lost > (talk.lastAt ?? '')) {
      talk.lastAt = lost
      if (talk.before) breaks()
    }
    return news.filter((one) => !one.again)
  }
  /** Whether what Chief began with asked them something. */
  let isAsking = false
  /** It ended, or Chief begins anew, and they had said nothing. Where it only told them something there was nothing to say. */
  const letGoBy = (isTapped: boolean): void => talk.moment.ended(!isAsking ? undefined : isTapped ? 'no' : 'silence')
  /** When the last talk ended that was heard of, at whichever computer. */
  let overAt = 0
  const heed = (one: Exchange): void => {
    const at = Date.parse(one.t)
    if (one.view && one.table) talk.decisions.heardView(one.table)
    talk.reports.line(one)
    if (one.wished) talk.ideas?.wish?.(at)
    for (const id of one.told ?? []) talk.counted.delete(id)
    for (const id of one.counted ?? []) talk.counted.set(id, at)
    for (const to of one.sent ?? []) if (to.id) talk.underWay.set(to.id, to)
    for (const id of one.unwanted ?? []) { const to = talk.underWay.get(id); if (to) { to.unwanted = true; to.ok = false; delete to.held; delete to.asks } }
    if (one.landed) {
      const to = talk.underWay.get(one.landed.id)
      if (to) { to.ok = one.landed.ok; delete to.unknown; delete to.held; delete to.asks; delete to.unwanted; if (one.landed.unknown) to.unknown = true }
      talk.underWay.delete(one.landed.id)
    }
    // What was finished while they were away is told once, heard or not.
    if (one.began) {
      letGoBy(false)
      talk.moment.spoke(at, one.moment)
      // "Two things need your attention. First up, Garden's question about …" ends in no question, and waits for a word all the same.
      isAsking = one.said.includes('?') || (one.stands?.opens ?? one.stands?.asks) !== undefined
      for (const id of one.told ?? []) talk.raise(id, at)
      talk.opened = one.began
      for (const id of talk.opened) {
        talk.raise(id, at, true)
        // Of several only the first was put to them, or none: what they heard of the others was how many there are.
        const { opens, asks, tells } = one.stands ?? {}
        if (opens ? opens.includes(id) : asks !== undefined && !tells && id !== asks && talk.decisions.get(id)) talk.begun.raised.set(id, { ...talk.begun.raised.get(id)!, isUnput: true })
      }
      talk.begun.at = Math.max(talk.begun.at, at)
      talk.begun.times++
      return
    }
    if (one.many && one.on === talk.book.me) talk.wasOfMany(at)
    // The end of an older one, at another computer, may be heard of late.
    if (one.over && at > Math.max(overAt, talk.endedAt)) { overAt = at; talk.begun.shutAt = one.by === 'tap' ? at : 0 }
    if (one.over && at >= talk.begun.at) letGoBy(one.by === 'tap')
    // The table on an end line says where they left off, not that the question was put again.
    const asks = one.over ? undefined : one.stands?.asks ?? one.table
    for (const id of [...(asks === undefined ? [] : [asks]), ...one.told ?? []]) talk.raise(id, at)
    if (!one.heard) return
    talk.moment.ended(isHum(one.heard) ? undefined : one.notNow || one.busy || one.hush ? 'no' : 'took')
    if (one.notNow) talk.begun.noAt = Math.max(talk.begun.noAt, at)
    // They were there to hear it. "Later" is until then, for these as for any other.
    const until = Date.parse(one.busy ?? '')
    if (one.hush) { if (until > talk.begun.hush) talk.begun.hush = until } else if (until > talk.begun.until) talk.begun.until = until
    for (const id of talk.opened) {
      const was = talk.begun.raised.get(id)!, before = was.heard ?? 0, heard = before + 1
      // A hum acknowledges the opening. The question stays on the list until it changes or comes due.
      const due = isHum(one.heard) ? { due: Infinity } : until ? { due: until, isTheirs: true } : one.notNow ? { due: at + againMs(was.times - before), isNotNow: true } : { heard, due: at + restMs(heard) }
      talk.begun.raised.set(id, { ...was, isMissed: undefined, ...due })
    }
    talk.opened = []
  }
  /** The line to them broke: whatever is before them they may not have heard, until it is said again. */
  const breaks = (): void => {
    if (talk.before) talk.before = { ...talk.before, broke: true }
    if (talk.table) talk.table = { ...talk.table, broke: true }
  }
  const lapse = (): void => {
    const { before } = talk
    // "Nothing sent." asks nothing, whatever still stood behind it. What they had asked about in between is no more to it than they are silent now.
    talk.lapsed = before && before.text.includes('?') && (before.second || before.offer || before.crowd) ? { ...before, broke: true } : before && isAskedBy(before) ? undefined : talk.lapsed
  }
  /** A talk that is over has no question before them. */
  const forget = (last: { id: string; at: number } | undefined): void => {
    talk.askedLast = last && { would: wouldDo(talk.before), ...last }
    if (talk.before) lapse()
    talk.before = talk.table = talk.some = talk.after = undefined
    talk.queue = []
  }

  /** The decision they were just asked, while it still waits. */
  const onTable = (): Advised | undefined => {
    const d = talk.table && talk.now() - talk.table.at < TABLE_MS ? talk.decisions.get(talk.table.id) : undefined
    if (!d || !isOpen(d) || (d.how === 'later' && talk.table?.kept === undefined)) return undefined
    const { asks, advice } = recent() ?? {}, its = heedful(d)
    return advice && asks === d.id && d.options[advice.option] !== undefined ? { ...its, advice } : its
  }
  const recent = (): Before | undefined => (talk.before && talk.now() - talk.before.at < TABLE_MS ? talk.before : undefined)
  /** They have heard this one: a "yes" is about it. */
  const lay = (d: Decision): void => {
    talk.queue = talk.queue.filter((id) => id !== d.id)
    if (isIdea(d) && talk.talking) talk.talking.hadIdea = true
    if (isUntold(d)) { talk.table = undefined; return }
    // Put off a moment ago, and before them again: their answer counts.
    talk.table = { id: d.id, at: talk.now(), ...(d.how === 'later' && { kept: '' }) }
    talk.decisions.put(d.id)
  }
  const row = (d: Decision): Waits => {
    const agent = talk.nameOf(d.agent), own = talk.asWritten(d)
    const topic = d.topic ?? `${agent}'s question`, said = talk.topics.of(own, talk.tongue)
    return { id: d.id, topic, ...(said !== undefined && { said }), ...(own.question !== d.question && { wrote: own.question }), agent, question: d.question, options: d.options }
  }
  /** What an agent waits for, in the order of the list, as they call it. An idea of Chief's is none of it, and is not counted. */
  const waits = (): Waits[] => talk.decisions.open().filter((d) => !isIdea(d)).map(row)
  const ideaRows = (): Waits[] => talk.decisions.open().filter(isIdea).map(row)

  const keep = (exchange: Exchange, heardBySession: boolean): void => {
    if (exchange.heard && exchange.said && talk.pro?.device) exchange.device ??= talk.pro.device
    languages.remember(exchange)
    // Of one that was cut off while something of it was on its way, it is there already, and whole by now.
    if (!talk.past.includes(exchange)) talk.past = [...talk.past, exchange].slice(-REMEMBERED)
    heed(exchange)
    if (!heardBySession) talk.unheard.push(exchange)
    try {
      talk.lastAt = talk.book.write('talk', { ...exchange, heard: redact(exchange.heard), said: redact(exchange.said), ...talk.withOthers() }, talk.lastAt).w
    } catch (error) { talk.log(`talk: an exchange was not kept: ${errorKind(error)}`) }
    talk.readMakes(exchange)
  }

  /** They have just written to an agent whose question waits, at its own keyboard. Whether that was the answer is known a moment later: "Read me Bakery's question." read out the one that they
   *  had settled there, and the next one was not told (2026-12-31). Each time they typed is waited for once. Not for the one that Chief has just asked, unless they ask something: what they say
   *  may be the answer to it, and keeps its question. What Chief told that agent for them is nothing that they typed: their next question had waited two seconds for it (2027-01-01). */
  const typed = new Map<string, Promise<unknown>>()
  const typedFirst = (turn: { heard: string; asked?: { id: string } }): Promise<unknown> | undefined => {
    const wroteTo = (d: Decision, { agent, message }: { agent: string; message: number }): boolean => {
      const it = talk.reader.agent(agent), at = Date.parse(it?.personAt ?? '')
      if (!it || it.person <= message || talk.now() - at >= TYPED_MS || (d.still && it.personAt <= d.still)) return false
      return !talk.past.some(({ t, ms = 0, sent }) => sent?.some((one) => one.ok && one.agent === agent) && at >= Date.parse(t) && at <= Date.parse(t) + ms + TOOK_MS)
    }
    const answers = isQuestion(turn.heard) ? [] : [turn.asked?.id, talk.onTable()?.id], just = talk.decisions.open().filter((d) => !answers.includes(d.id) && !isIdea(d) && [d, ...(d.also ?? [])].some((side) => wroteTo(d, side)))
    const waits = just.flatMap((d) => {
      const key = [d.id, ...[d, ...(d.also ?? [])].map((side) => talk.reader.agent(side.agent)?.person)].join(' '), known = typed.get(key)
      if (known) return known === DONE ? [] : [known]
      const one = talk.still(d.id, TYPED_WAIT_MS).finally(() => { typed.set(key, DONE) })
      typed.set(key, one)
      return [one]
    })
    return waits.length ? Promise.all(waits) : undefined
  }
  /** The next of what they picked, while it still waits. */
  const nextUp = async (): Promise<Decision | undefined> => {
    while (talk.queue.length) {
      const d = talk.decisions.get(talk.queue.shift()!)
      if (d && talk.decisions.open().some((one) => one.id === d.id) && await talk.still(d.id, STILL_MS)) return d
    }
    return undefined
  }
  const isOfOthers = ({ offer, crowd, whose }: Stands, d: Decision): boolean => crowd !== undefined || whose !== undefined || (offer !== undefined && offer.agent !== d.agent)
  const isElse = (one: Exchange, d: Decision): boolean => {
    const topic = wantsTopic(waits(), one.heard)
    return isOfOthers(one.stands ?? {}, d) || one.sent?.some((to) => to.decision !== d.id) || (topic !== undefined && topic !== d.id) || asksPicture(one.heard) || asksElse(one.heard) || mentioned(talk.reader.agents(), one.heard).some(({ score, agent }) => score >= NAMED && agent.id !== d.agent)
  }
  const hasStayed = (d: Decision, heard: string): boolean => {
    const { of, at } = talk.after ?? {}
    // What they say now answers it, in whatever words: only a question of something else beside that is none.
    if (of !== d.id || isElse({ t: '', heard, said: '' }, d) || (asksElsewhere(heard, d) && !staysWith(heard, d))) return false
    return talk.past.every((one) => one.heard === '' || Date.parse(one.t) <= at! || (!isElse(one, d) && (one.stands?.put?.of === d.id || one.stands?.second?.key.startsWith(`${d.id}|`) === true || staysWith(one.heard, d))))
  }
  const nextAfter = async (d: Decision, heard: string): Promise<Decision | undefined> => {
    const ids = hasStayed(d, heard) ? talk.after!.ids : []
    talk.after = undefined
    for (const next of openOf(ids)) {
      if (isOpen(next) && !isIdea(next) && await talk.still(next.id, STILL_MS)) {
        talk.after = { ids: ids.slice(ids.indexOf(next.id) + 1), of: next.id, at: talk.now() }
        return next
      }
    }
    return undefined
  }
  const staysAfter = (d: Decision, heard: string, next: Decision): void => { talk.after = hasStayed(d, heard) ? { ...talk.after!, of: next.id, at: talk.now() } : undefined }
  const ofOne = (ids: string[], of = ids[0]): string[] => {
    const whose = (id: string | undefined): string[] => { const d = id === undefined ? undefined : talk.decisions.get(id); return d ? [d, ...d.also ?? []].map(({ agent }) => agent) : [] }
    const its = new Set(whose(of))
    return ids.filter((id) => whose(id).some((agent) => its.has(agent)))
  }
  const comesNow = (cameFor: string[]): Decision[] => {
    const began = talk.past.findLast((one) => one.began !== undefined && Date.parse(one.t) >= (talk.talking?.at ?? Infinity))?.stands
    const its = new Set(ofOne(cameFor, began?.opens?.[0] ?? began?.asks ?? ''))
    return openOf(cameFor).filter((d) => d.warning !== undefined || its.has(d.id) || talk.queue.includes(d.id))
  }
  /** When they were told of it; not where they put an idea off since, and it has come back. */
  const toldOf = (id: string): Raised | undefined => {
    const was = talk.begun.raised.get(id), d = talk.decisions.get(id)
    if (was && d && was.at < Date.parse(d.w ?? '') && (was.due === Infinity || (isIdea(d) && d.brought === 'them'))) return undefined
    return was
  }
  /** The idea that may come by itself now: once nothing else waits, one in a talk, and none that they were told of already. */
  const nextIdea = (): Decision | undefined => (talk.talking?.hadIdea || talk.waits().length || Math.max(talk.begun.until, talk.begun.hush) > talk.now() ? undefined : talk.decisions.open().find((d) => isIdea(d) && !toldOf(d.id)))
  /** Those of these that still wait, in this order. */
  const openOf = (ids: string[]): Decision[] => { const open = talk.decisions.open(); return ids.flatMap((id) => open.filter((d) => d.id === id)) }

  const whichFor = (turn: Answering, agents?: string[]): Decision | Decision[] | undefined => {
    const { stands, before, asked } = turn, several = talk.openOf(stands.several ?? [])
    if (turn.second || turn.put || putsOwn(stands) || (asked && isIdea(asked))) return undefined
    const said = saidTo(talk.reader.agents(), turn.heard), isBare = isYesOrNo(said.rest), of = agents ?? (said.named.length ? said.named : asked ? [asked.agent] : several.map(({ agent }) => agent))
    // A yes is to what Chief had just asked them, whatever else is open, and so is a place with no name in it: "Button edges, or button voices?" "The second one."
    if ((isBare || (!agents && !said.named.length)) && [stands.whose, stands.leaves, stands.later, stands.left, stands.quote, stands.opens, stands.picks, stands.redo, stands.replyTo, stands.rest].some((one) => one !== undefined)) return undefined
    const open = talk.decisions.open().filter((d) => !isIdea(d) && !isUntold(d)), isTheirs = (d: Decision): boolean => [d, ...d.also ?? []].some(({ agent }) => of.includes(agent))
    // With no name in it, it may be to whatever Chief has just told of.
    const its = open.filter((d) => isTheirs(d) || (!agents && !said.named.length && [d.topic ?? '', ...d.options].some((one) => content(one).length > 0 && hasAll(before, bareOption(one)))))
    if (isBare && !said.named.length && namedOf(its, before).length < 2) return undefined
    const is = whichOf(its, said, before, stands.asks, several.length > 1 && several.every((d) => its.includes(d)))
    return is === 'which' ? its : is
  }

  const askWhichOpen = async (turn: Answering, its: Decision[]): Promise<void> => {
    if (its.length === 1) {
      const to = its[0]!.id === turn.asked?.id ? talk.ofOrder(turn, its[0]!) : undefined
      if (to?.length === 1 && !talk.isTwice(turn, to[0]!, turn.heard)) {
        turn.code.push('the model took for an answer what may change the order that has just gone: nothing is sent, and they are asked whether it is for that one')
        return await talk.finish(turn, tellSaid(talk.nameOf(to[0]!), turn.heard, talk.tongue), { offer: { agent: to[0]!, words: turn.heard, goesOn: true }, asks: its[0]!.id })
      }
      if (saysOfOne(turn.heard, othersThan(talk.reader.agents(), its[0]!), matterOf(its[0]!))) {
        turn.code.push('they say what another agent has to do with it: they hear that it was heard, and that the question is open')
        return await talk.finish(turn, heardOpenSaid(its[0]!.spoken, saysStillOpen(turn.before), talk.tongue), { asks: its[0]!.id })
      }
      turn.code.push('they name one agent, and what is before them is of another: nothing is sent, and it is put to them again')
      return await talk.finish(turn, its[0]!.spoken, { asks: its[0]!.id })
    }
    const { rest } = saidTo(talk.reader.agents(), turn.heard), asked = its.find(({ id }) => id === turn.asked?.id)
    if (asked && new Set(its.map(({ agent }) => agent)).size === its.length) {
      turn.code.push('they name one agent, and what is before them is of another: nothing is sent, and they are asked which of the two')
      const all = [asked, ...its.filter((d) => d !== asked)]
      return await talk.finish(turn, whichAgentSaid(all.map(({ agent }) => talk.nameOf(agent)), talk.tongue), { place: { ids: all.map(({ id }) => id), words: turn.heard, rest, asked: asked.id } })
    }
    turn.code.push('a place in a list, or a yes, and more than one question of that agent is open: nothing is sent, and they are asked which')
    await talk.finish(turn, whichOpenSaid(its.map((d) => ({ spoken: d.spoken, ...(d.topic !== undefined && { topic: talk.topics.of(talk.asWritten(d), talk.tongue) ?? d.topic }) })), talk.tongue), { place: { ids: its.map(({ id }) => id), words: turn.heard, rest } })
  }

  return { whichFor, askWhichOpen, readOn, lastTongue, onTable, forget, breaks, lapse, openOf, typedFirst, nextUp, ofOne, comesNow, isOfOthers, isElse, nextAfter, staysAfter, lay, keep, heed, row, waits, ideaRows, nextIdea, toldOf, recent, letGoBy }
}
