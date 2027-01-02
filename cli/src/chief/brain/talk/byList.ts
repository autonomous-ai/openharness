/** What waits, as they speak of it: which of it they want now, which not, and what is left as it is. */
import { oneLine } from '../brief.js'
import { isIdea } from '../check.js'
import { afterYes, asksAgain, asksElse, asksMore, isNo, isYes, letsItBe, plain, shares } from '../heard.js'
import { limitsIt } from '../second.js'
import { mentioned } from '../names.js'
import { asksWhatSaid, asksWhichOnes, BUSY_MS, busyUntil, isBusy, opensIt, setsTime, wantsIt, whenIn, whoseSaid } from '../opening.js'
import { laterSaid, offSaid, pick, restSaid, topicIn, whatWaits, whichTopicSaid } from '../picking.js'
import { ownReport } from '../report.js'
import { placeChosen, READS, wantsOffered, wantsRead } from '../readOut.js'
import { answersSaid, hasAnswerSaid, isUntold, MOST_LETTERS, nothingSaid, SAID } from '../speech.js'
import { allReadSaid } from '../whichOpen.js'
import { thenSaid } from '../when.js'
import type { Decision } from '../../types.js'
import { STILL_MS, type Talking, type Answering } from './talking.js'

export interface ByList {
  /** What was answered while they were away, as Chief tells it by itself, and of whom. */
  answersNow(): { text: string; told: Talking['finished'] }
  /** What is before them stays in the list: only what they put off goes from it. Then what they had picked. */
  leaveIt(turn: Answering, did: (line: string, doing: () => Promise<unknown>) => Promise<true>): Promise<true>
  /** They were asked for a minute, or speak of what waits: which of it they want now, and which not. True once that is answered. */
  byList(turn: Answering, did: (line: string, doing: () => Promise<unknown>) => Promise<true>): Promise<boolean>
}

/** So long an answer of theirs is what they ask of, where its agent asks nothing new. */
const ANSWERED_MS = 60 * 60_000
/** "Yes, both.", "all of them", "cả hai đi", to "Two things need your attention." */
/** No words of it can be read in two ways: said over and over it held all of Chief up. */
const ALL_OF = '(?:both(?: of (?:them|those))?(?: (?:questions|things|ones))?|all(?: of (?:them|those)| (?:two|three|four|five))?(?: questions| things)?|every one|each(?: one| of them)?|one (?:after|by) (?:the other|another|one)|cả (?:hai|ba|bốn|năm)(?: (?:cái|việc|câu))?|tất cả|(?:đọc|nghe) hết|lần lượt|từng (?:cái|việc|câu)(?: một)?)'
const WANTS_ALL = new RegExp(`^(?:(?:yes|yeah|yep|sure|ok|okay|please|well|chief|let s|i want|i d like|to|go|ahead|through|do|hear|have|take|read|tell|give|me|them|the|ừ|vâng|dạ|có|được|rồi|anh|chị|em|cho|muốn|nghe|đọc|nói|làm) )*${ALL_OF}(?: (?:${ALL_OF}|and|then|please|now|chief|đi|luôn|nhé|nha|em))*$`, 'u')
const OF_WHAT_WAS_SAID = /^(?:(?:and|so|ok|okay|but|what about|how about|còn|thế còn|vậy còn) )*(?:(?:the|that) other(?: one)?|(?:that|this) one|(?:cái|con|đứa) (?:kia|đó|còn lại))(?: (?:then|thì sao|sao|thế nào))?$/u
/** Behind an answer to something of theirs "And the other one?" is of that: they name nothing, and it picks nothing that waits. */
export const isOfAnswer = ({ heard, asked, before, stands: { opens, picks, rest, tells } }: Answering, queue: string[]): boolean =>
  !asked && !opens && !picks && !rest && !tells && !queue.length && before !== '' && !before.includes('?') && OF_WHAT_WAS_SAID.test(plain(heard))

export function openByList(talk: Talking): ByList {
  const saysOf = ({ asked, said }: Pick<Talking['finished'][number], 'asked' | 'said'>): string | undefined => ownReport({ order: asked.text.split('\n')[0], words: said.text, tongue: talk.tongue })?.what
  /** Those that were counted and not named, else all. */
  const counted = (): Talking['finished'] => { const done = talk.finished.filter(({ isDone }) => isDone), stopped = talk.finished.filter(({ isDone }) => !isDone); return done.length > 2 ? stopped.length > 2 ? talk.finished : done : stopped.length > 2 ? stopped : talk.finished }
  /** What was answered while they were away, for one who wants to hear it: [of] these agents, or all. */
  const tellAnswers = (of?: ReadonlySet<string>, isMore = false): string => {
    const all = talk.finished.filter(({ agent, isTold }) => (!of || of.has(agent.id)) && !(isMore && isTold)).map(({ agent, asked, said, isDone }) => ({ isDone, who: talk.nameOf(agent.id), asked: oneLine(asked.text, 60).replace(/[.!?…]+$/, ''), says: saysOf({ asked, said }) }))
    talk.finished = of ? talk.finished.filter(({ agent }) => !of.has(agent.id)) : []
    return answersSaid(all, talk.tongue)
  }
  /** The same in the welcome itself, for as many as it names: the first of more. What an agent said in no words that can be
   *  spoken is left out, as that it is done stands before it. */
  const answersNow = (): { text: string; told: Talking['finished'] } => {
    const all = talk.finished.flatMap((one) => { const says = saysOf(one); return says === undefined ? [] : [{ one, says }] })
    const told = all.slice(0, new Set(talk.finished.map(({ agent }) => agent.id)).size > 3 ? 1 : 2)
    return { text: answersSaid(told.map(({ one, says }) => ({ who: talk.nameOf(one.agent.id), asked: '', says })), talk.tongue), told: told.map(({ one }) => one) }
  }
  /** What is before them stays in the list: only what they put off goes from it. Then what they had picked. */
  const leaveIt = (turn: Answering, did: (line: string, doing: () => Promise<unknown>) => Promise<true>): Promise<true> => {
    talk.table = undefined
    return did('they want this one left: it stays in the list', () => talk.finish(turn, SAID.stays[talk.tongue], { goesOn: true }))
  }
  /** They were asked for a minute, or speak of what waits: which of it they want now, and which not. True once that is answered. */
  const byList = async (turn: Answering, did: (line: string, doing: () => Promise<unknown>) => Promise<true>): Promise<boolean> => {
    const { heard, asked, stands: { opens, picks, rest } } = turn
    if (isOfAnswer(turn, talk.queue)) return false
    // "Yes, but only the first two.", where Chief has named none of them: of what one of them asks (limitAhead.ts), and no pick from the list.
    if (!asked && !opens && !picks && !rest && !talk.queue.length && afterYes(heard) !== heard && limitsIt(heard)) return false
    const all = talk.waits(), got = pick(heard, [...all, ...talk.ideaRows()], { offered: picks, asked, queue: talk.queue, about: rest ?? (opens && { ids: opens }) }, talk.now())
    const some = (n: number): string => (n === 1 ? 'one' : String(n))
    if ((turn.stands.did || talk.then) && talk.finished.length) {
      const { did: _, ...left } = turn.stands
      // With a question beside it nothing was said of what is done.
      if (turn.stands.did && !opens && asksWhichOnes(heard)) return did('they ask whose work that was', () => talk.finish(turn, whoseSaid([...new Set(counted().map(({ agent }) => talk.nameOf(agent.id)))], talk.tongue), { ...left, did: true }))
      const named = mentioned(talk.reader.agents(), heard).map(({ agent }) => agent.id), isTold = named.length > 0 && named.every((id) => talk.finished.some(({ agent }) => agent.id === id && talk.reader.agent(id)?.last === agent.last))
      // With a question beside it "what did it say?" may be of either: whose they mean, they say.
      if (asksWhatSaid(heard) ? isTold || (turn.stands.did && !named.length && !opens) : turn.stands.did && asksMore(heard) && !opens && talk.finished.some((one) => !one.isTold)) return did('they want to hear what was answered', () => talk.finish(turn, tellAnswers(isTold ? new Set(named) : undefined, !asksWhatSaid(heard)), { ...left, did: true }))
    }
    /** What Chief had come for, and they said yes: all of it where they say so, else what the agent asks that it named. */
    const isForAll = (opens?.length ?? 0) > 1 && WANTS_ALL.test(plain(heard)), cameWith = (ids: string[]): string[] => (isForAll ? ids : talk.ofOne(ids))
    /** What else Chief named with that, of other agents: each comes once the one before it is through, and only then (the product owner, 2027-01-01). */
    const othersThan = (id: string): string[] => { const named = isForAll ? [] : talk.openOf(opens ?? []).map((d) => d.id), its = talk.ofOne([id, ...named]); return named.filter((one) => !its.includes(one)) }
    const takesAll = (line: string, isRead = false): [string[], string, boolean, string[]] => { const ids = talk.openOf(opens ?? []).map(({ id }) => id); return [cameWith(ids), line, isRead, ids[0] === undefined ? [] : othersThan(ids[0])] }
    /** The first of these now, and the others after it by themselves. */
    const go = (ids: string[], line: string, isRead = false, after: string[] = []): Promise<true> => did(line, async () => {
      // What they bring up themselves comes before what they had picked. A pick from the list is all they want of it.
      talk.queue = [...ids.slice(1), ...(picks ? [] : talk.queue.filter((id) => !ids.includes(id)))]
      talk.some = (isForAll || (turn.stands.tells && !opens)) && ids.length > 1 && ids.length < all.length ? ids.length : undefined
      turn.spoken = true
      // "Shop, take the first one." is the first of what Shop asks, and not of the list.
      const [first] = talk.openOf(ids), isOfTheirs = first !== undefined && placeChosen(heard, first.options.length) !== undefined && mentioned(talk.reader.agents(), heard).some(({ agent }) => agent.id === first.agent)
      // What Chief had come for, and they did not take up, waits behind it: "The guest pass." lost the other one.
      const cameFor = picks ? [] : talk.openOf(opens ?? turn.stands.cameFor ?? []).map(({ id }) => id).filter((id) => !ids.includes(id))
      await talk.bring(talk.openOf(ids), SAID.settled[talk.tongue], { turn, answers: turn.id, from: turn.step, ...((opens || isRead || isOfTheirs) && { heard }), ...(isRead && { isRead }), cameFor, after })
    })
    // "Yes, read me Shop's question.": code has the words of it, and no model is asked. A yes to "Got a minute?" has what else the same agent asks come after that one, and "Okay," only opens.
    // With no yes they want this one alone: another agent's question had come right behind "sent to Shop." (2026-12-31).
    // Of one they have heard "Tell me about it." asks for more than its words.
    const isUp = opens !== undefined || (asked !== undefined && !turn.second && !turn.put && !turn.stands.offer && !asksAgain(heard) && READS.test(heard)), read = wantsRead(heard, talk.reader.agents(), isUp)
    if (read) {
      const open = talk.decisions.open().filter((d) => !isIdea(d)), isOf = (d: Decision): boolean => read.of === undefined || d.agent === read.of || d.also?.some(({ agent }) => agent === read.of) === true
      // Of an agent that they name, what it asks now: an older one of its may be open still, and past its time.
      const rest = read.of === undefined ? [...talk.openOf(all.map(({ id }) => id)), ...open] : open.toSorted((a, b) => Date.parse(b.t) - Date.parse(a.t))
      // "Both of Shop's questions": the second had been left out, and "the second option" behind that went to the first (2026-12-31).
      const many = read.all ? open.filter((d) => isOf(d) && !isUntold(d)) : []
      if (many.length > 1 && many.every(({ agent }) => agent === many[0]!.agent)) {
        const isOpen = await Promise.all(many.map(({ id }) => talk.still(id, STILL_MS))), its = many.filter((_, at) => isOpen[at])
        if (turn.signal.aborted) return true
        if (its.length > 1) return did('they want to hear all that one asks: each is read out', () => talk.finish(turn, allReadSaid(its, talk.tongue, MOST_LETTERS), { several: its.map(({ id }) => id) }))
      }
      const came = opens ? talk.openOf(opens) : [], one = [...(asked ? open.filter(({ id }) => id === asked.id) : []), ...came, ...rest].find((d) => !isIdea(d) && isOf(d))
      // Its last one has its answer: read out once more it sounded as if it waited still (2026-12-31).
      const last = one || read.of === undefined ? undefined : talk.decisions.all().filter((d) => isOf(d) && d.how === 'said' && d.called !== undefined && talk.now() - Date.parse(d.called) < ANSWERED_MS).at(-1), chosen = last && (typeof last.call === 'number' ? last.options[last.call] : last.words)
      if (last && chosen) return did('they want to hear a question that they have answered: they are told so', () => talk.finish(turn, hasAnswerSaid(talk.nameOf(last.agent), chosen, talk.tongue), { heardBySession: true }))
      const led = heard.slice(0, heard.length - afterYes(heard).length), isAll = read.of === undefined || (isYes(led) && !/^\s*(?:ok|được)/iu.test(led))
      if (one) return go([one.id, ...(isAll ? cameWith([one.id, ...came.map(({ id }) => id)]).filter((id) => id !== one.id) : [])], 'they want to hear the question: it is read out', true, isAll ? othersThan(one.id) : [])
    }
    // They ask for just what Chief has offered: the model had offered it once more.
    const [offered] = opens ? talk.openOf(opens).filter((d) => !isIdea(d)) : []
    if (offered && wantsOffered(heard, talk.reader.agents(), { of: offered.agent, topic: offered.topic })) return go(...takesAll('they ask for just what Chief had offered to tell: it is read out', true))
    // "Not now, later" to the opening is about the talk: what waits stays. With a time of theirs it is about that.
    const hush = opens && (isBusy(heard) || letsItBe(heard)) && !turn.acting && !turn.maybe
    // "What else is waiting?" leaves out what they know of already, and is answered further down.
    if (!got || ('all' in got && asksElse(heard)) || (hush && (busyUntil(heard, talk.now()) ?? 0) - talk.now() <= BUSY_MS)) {
      // Whom or what they name with it, they speak of.
      const isToIt = opens && (isForAll || wantsIt(heard) || (opensIt(heard) && whenIn(heard, talk.now()) === undefined && talk.namesIn(heard).length === 0 && !all.some((one) => shares(heard, `${one.topic} ${one.question}`))))
      if (opens && !hush && isToIt) return talk.openOf(opens).length ? go(...takesAll('they have a minute')) : opens.length && all.length ? go([all[0].id], 'they have a minute, and what Chief came for is settled: what waits first is brought') : did('they want to hear what was answered', () => talk.finish(turn, tellAnswers()))
      // "Tell Docs to wait until tomorrow" is an order of their own, and no "tomorrow" to that.
      if (hush) {
        if (talk.talking) talk.talking.isLater = true
        const now = talk.now(), until = busyUntil(heard, now)
        if (until === undefined) return did('not now: Chief waits for their next break', () => talk.finish(turn, SAID.busy[talk.tongue], { ends: true, notNow: true }))
        const text = whenIn(heard, now) === undefined ? SAID.sure[talk.tongue] : thenSaid(until, now, talk.tongue)
        return did(`not now: Chief begins none for ${Math.round((until - now) / 60_000)} minutes`, () => talk.finish(turn, text, { ends: true, busy: until }))
      }
      if (rest && isNo(heard)) return did('they do not want that put off', () => talk.finish(turn, SAID.okay[talk.tongue], asked ? { asks: asked.id } : { goesOn: true }))
      if (picks && isNo(heard)) return did('they want none of it now', () => talk.finish(turn, SAID.okay[talk.tongue]))
      return false
    }
    if ('all' in got) {
      const late = talk.late.notes()
      if (late.length) {
        const text = late.map((one) => one.text).join(' ')
        return did('they ask what became of the deadlines', () => talk.finish(turn, text, { tells: true, told: late.map((one) => one.id) }))
      }
      if (all.length > 1) return did('they ask what waits: how many, and which matter most', () => talk.finish(turn, whatWaits(all, talk.tongue), { picks: all.slice(0, 3).map(({ id }) => id), told: talk.toldFirst('found') }))
      turn.spoken = true
      return did('they ask what waits: the one there is, or that there is none', () => talk.bring(talk.decisions.open(), nothingSaid(talk.behind(), talk.tongue), { turn, answers: turn.id, from: turn.step, told: talk.toldFirst('found'), isAsked: true }))
    }
    if ('next' in got) { turn.spoken = true; return did('they ask for the next one', () => talk.next(turn)) }
    if ('which' in got) return did('their words fit more than one: they are asked which', () => talk.finish(turn, whichTopicSaid(all.filter(({ id }) => got.which.includes(id)).map((row, _, some) => (new Set(some.map((one) => topicIn(one, talk.tongue))).size === some.length ? topicIn(row, talk.tongue) : row.topic)), talk.tongue), { picks: got.which, asks: asked?.id }))
    if ('skip' in got) {
      const others = picks?.filter((id) => !got.skip.includes(id)) ?? []
      if (others.length) return go(others, `they want the others that were named: ${some(others.length)}`)
      talk.queue = talk.queue.filter((id) => !got.skip.includes(id))
      // It stays in the list: only what they put off goes from it.
      if (!asked || !got.skip.includes(asked.id)) return did('they do not want that one now: it stays in the list', () => talk.finish(turn, SAID.okay[talk.tongue], { asks: asked?.id }))
      return leaveIt(turn, did)
    }
    if ('take' in got) {
      const { take, later, until } = got
      if (!later || until === undefined) return go(take, `they want ${some(take.length)} of what waits`)
      talk.table = undefined
      talk.queue = take
      return did('they picked, and put off the rest: that is said back with how many', () => talk.finish(turn, restSaid(later.length, until, talk.now(), talk.tongue), { rest: { ids: later, until } }))
    }
    // Said back already, or each of them named: it is done. More at once are said back with how many.
    const { later, until } = got
    if (!rest && !opens && (got.rest || later.length > 3)) return did('they put off many: said back with how many', () => talk.finish(turn, got.rest ? restSaid(later.length, until, talk.now(), talk.tongue) : laterSaid(later, until, all, talk.now(), talk.tongue), { rest: { ids: later, until }, asks: asked?.id }))
    for (const id of later) talk.decisions.close(id, 'later', { until: talk.iso(until), ...(setsTime(heard, talk.now()) && { isSet: true as const }) }, 'they said when')
    talk.queue = talk.queue.filter((id) => !later.includes(id))
    const isOff = asked !== undefined && later.includes(asked.id), said = offSaid(rest || opens ? [] : later, until, all, talk.now(), talk.tongue)
    if (isOff) talk.table = undefined
    if (opens) return did('not now, and they said when', () => talk.finish(turn, said, { ends: true, busy: Math.min(until, talk.now() + BUSY_MS) }))
    return did(`put off until they said: ${some(later.length)}`, () => talk.finish(turn, said, asked && !isOff ? { asks: asked.id } : { goesOn: true }))
  }

  return { answersNow, leaveIt, byList }
}
