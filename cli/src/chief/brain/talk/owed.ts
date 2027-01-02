/** What came of what they asked for, an order or a question (report.ts): said by itself at the next pause of a talk. With none on, Chief begins one with it (opening.ts). */
import { errorKind } from '../../../lib/log.js'
import { finishOf } from '../../listen/presence.js'
import { isOpen } from '../check.js'
import { stopsThat } from '../change.js'
import { content, isNo, plain, wantsQuiet } from '../heard.js'
import { mentioned, NAMED, namedIn, tellable } from '../names.js'
import { eachSaid, isCame, MOST_SAID, NOT, ownReport, reportSaid, type Report } from '../report.js'
import type { Exchange } from '../brief.js'
import type { Clip } from '../voice.js'
import { asksLater } from '../when.js'
import { drops, holdsBack, saysEnough } from '../words.js'
import { standsOf, type Talking } from './talking.js'

export interface OwedAnswers {
  /** Those that they were not told yet. What is done comes behind what waits for them, and is there with [isAll] only before that is through. */
  owedNow(isAll?: boolean): Report[]
  /** What they ask of, the oldest first: those, and what they heard only as a number. [rest]: how they ask for the rest of several (opening.ts). What only points is to that number right behind it alone; "What else?" is, for an hour, where nothing else waits. [isSaid]: they ask what was said or done. */
  askedNow(rest: 'all' | 'points' | undefined, isSaid: boolean): Report[]
  /** They are back anew: what was done the time before and is still news, which comes behind what waits, or is in the welcome where that is through by now. */
  stillDone(): Talking['finished']
  /** Which of those [text] told them, said to [heard] of [at]. */
  toldIn(said: { heard: string; text: string; at: number }): Report[]
  /** What an agent wrote is known: told where they had heard it by then. They had asked while it was still being read, heard its very words, and six seconds later they came as news
   *  (2027-01-01). */
  heardAlready(): void
  /** How it is said. */
  owedSaid(rows: Report[]): string
  /** As they ask for it: each by its name, and what of it is only counted even so. */
  eachOwed(rows: Report[]): { said: string; told: string[]; counted: string[] }
  /** It was done hours ago, or by an agent that is closed by now: behind what waits it is told only as they ask. */
  isOldNews(one: Pick<Report, 'agent' | 'since'>, at?: number): boolean
  /** Says it, where a talk is on and nobody speaks. The Pro takes none while somebody does, as they have asked something and that is answered first. It holds a clip that comes as they begin to,
   *  and drops it at a word of theirs. */
  tellsOwed(): void
  /** Whether [clip], which is over after [heard] letters, told one and they heard nothing of it, or of an answer they had asked for only whose it is: they answer what they had heard before it. It is said at the next pause, unless they spoke over it. */
  dropped(clip: Clip, heard: number): boolean
  /** Chief began a talk with [rows], in clip [id], and [one] is what was kept of it. */
  opensWith(id: number, rows: Report[], one: Exchange): void
  /** Words of theirs came. One that was dropped for them is begun once more behind them, as one "Mm." had lost them the answer, and not a third time: five in a row had met their next question
   *  (both 2027-01-01). It is owed still as they ask. [all]: what they said in full. "Not now." is a no to it. */
  spokenOver(all?: string): void
  /** They tapped it shut, or said a no to it: it does not begin again by itself. */
  shutOver(): void
  /** They heard [said] to its end: what it tells in full, as "What?" had it said again, is told. */
  saidWhole(said: string): void
  /** It was the voice that went under clip [id]. */
  voiceless(id: number): void
}

/** "Not now.", "Later.", "Stop.": they want none of what has just begun. "Hold on." and "Wait." are only to have the word. */
const isNotNow = (words: string): boolean => {
  const said = plain(words)
  return !words.includes('?') && (isNo(words) || stopsThat(words) || wantsQuiet(words) || asksLater(words) || holdsBack(said) || drops(said) || saysEnough(said) || /^(?:please )?(?:tell me(?: (?:it|that|this))?|say (?:it|that)) (?:later|another time)(?: please)?$/u.test(said))
}

/** So many letters into what an agent wrote they have heard of it: a second. */
const TOLD_LETTERS = 15
/** So long after it was done it is no news that they wait for. */
const OLD_MS = 2 * 60 * 60_000
/** So long they may ask for what they heard only as a number: 16 hours later "Who?" had brought it (2027-01-02). */
const COUNTED_MS = 60 * 60_000

/** The microphone is theirs behind every clip, for 20 s: with nobody speaking for so long it is a pause. Of 76 times that they spoke into it 72 had begun by then; news that came as it
 *  opened took it from them (2027-01-01). */
export const PAUSE_MS = 3_000

export function openOwed(talk: Talking): OwedAnswers {
  /** Of an agent that is closed by now it is told once, and not again as they come back. */
  const isClosed = (id: string): boolean => { const state = talk.reader.agent(id)?.state; return state === undefined || state === 'stopped' || state === 'gone' }
  const isOldNews = ({ agent, since }: Pick<Report, 'agent' | 'since'>, at = talk.now()): boolean => isClosed(agent) || at - Date.parse(since) > OLD_MS
  /** What waited as they came back is through: each was answered, or is open no more. One that they put off is not, nor one that its agent has put anew. */
  const isThrough = (ids: string[]): boolean => {
    const all = ids.flatMap((id) => talk.decisions.get(id) ?? []), asking = new Set(talk.waits().map(({ id }) => talk.decisions.get(id)?.agent))
    return all.every((d) => !isOpen(d) && d.how !== 'later' && !(d.how === 'moved_on' && asking.has(d.agent)))
  }
  /** What they had typed to an agent themselves, and was done while they were away: not where it was given anything since. Where it wrote more since, its words are old and only that it is
   *  done is told. Of one that is not clearly done, and has no words that can be said, nothing is told. What went through Chief is told as that. */
  const finishedThen = (reports: Report[]): Report[] => talk.finished.flatMap(({ agent, asked, said, isDone }) => {
    const now = talk.reader.agent(agent.id)
    if (now?.person !== agent.person || now.state === 'working' || reports.some((one) => one.agent === agent.id && one.since >= said.at)) return []
    const news = (now.last === agent.last ? ownReport({ order: asked.text.split('\n')[0]!, words: said.text, tongue: talk.tongue }) : undefined) ?? (isDone ? { how: 'done' as const, what: '' } : undefined)
    return news ? [{ id: finishOf(agent.id, said.at), agent: agent.id, order: asked.text, news, since: said.at }] : []
  })
  const owedNow = (isAll = false): Report[] => {
    const { then } = talk, rows = talk.reports.rows(), isLeft = ({ id, agent }: Report): boolean => talk.isNews(id) && !(talk.begun.raised.has(id) && isClosed(agent))
    if (!then) return rows.filter(isLeft)
    const wasThere = (one: Report): boolean => Date.parse(one.since) <= then.at, isOver = (one: Report): boolean => isOldNews(one, then.at) || talk.now() - then.at > OLD_MS
    // It comes behind what waits, so none of it is there before that is through.
    if (!isAll && !isThrough(then.ids)) return rows.filter((one) => !wasThere(one) && isLeft(one))
    return [...finishedThen(rows), ...rows].filter((one) => isLeft(one) && (isAll || !wasThere(one) || !isOver(one))).sort((a, b) => a.since.localeCompare(b.since))
  }
  /** Told as a number, and never in words. */
  const countedNow = (): Report[] => { const rows = talk.reports.rows(); return [...finishedThen(rows), ...rows].filter(({ id }) => talk.now() - (talk.counted.get(id) ?? -Infinity) <= COUNTED_MS) }
  const withCounted = (rows: Report[]): Report[] => [...rows, ...countedNow().filter(({ id }) => !rows.some((one) => one.id === id))].sort((a, b) => a.since.localeCompare(b.since))
  const askedNow: OwedAnswers['askedNow'] = (rest, isSaid) => {
    const isBehind = Boolean(talk.past.at(-1)?.counted?.length), isIt = rest !== undefined && countedNow().length > 0 && (isBehind || (rest === 'all' && (isSaid || !talk.waits().length)))
    return isIt ? withCounted(owedNow()) : isSaid ? owedNow() : []
  }
  const stillDone = (): Talking['finished'] => {
    if (!talk.then) return []
    if (isThrough(talk.then.ids)) talk.then = undefined
    return talk.finished.filter(({ agent, said }) => talk.reader.agent(agent.id)?.person === agent.person && !talk.begun.raised.has(finishOf(agent.id, said.at)) && !isOldNews({ agent: agent.id, since: said.at }))
  }
  const toldIn: OwedAnswers['toldIn'] = ({ heard, text, at }) => {
    const owes = withCounted(owedNow(true)), said = new Set(content(text)), named = mentioned(talk.reader.agents(), heard).filter(({ score }) => score >= NAMED)
    const ofWhom = new Set([...namedIn(talk.reader.agents(), text).map(({ id }) => id), ...named.map(({ agent }) => agent.id)])
    // "What did Docs come up with?": what they hear to that is what it was, in whatever words, where it had told one thing. To any other question it is told where it is said. What came behind their words nobody had seen.
    const isIts = ({ agent, since }: Report): boolean => !text.includes('?') && Date.parse(since) <= at && owes.filter((one) => one.agent === agent).length === 1 && named.some((one) => one.agent.id === agent && isCame(heard, one.heard, text))
    return owes.filter((one) => {
      const own = content(one.news.what), its = own.filter((word) => said.has(word)).length
      // Where nobody is named, all of its words are, and nothing else is asked or denied with them: some of them may be of anything.
      return isIts(one) || (ofWhom.size ? ofWhom.has(one.agent) && its * 2 > own.length : its > 1 && its === own.length && !text.includes('?') && NOT.test(text) === NOT.test(one.news.what))
    })
  }
  /** Each is held once against what they had heard, as it comes: of two of one agent the other had been taken for what was told of the first. */
  const held = new Set<string>()
  const heardAlready = (): void => {
    const fresh = owedNow(true).filter(({ id, since }) => !held.has(`${id} ${since}`)), first = Math.min(...fresh.map(({ since }) => Date.parse(since)))
    for (const { id, since } of fresh) held.add(`${id} ${since}`)
    for (const one of talk.past) {
      const at = Date.parse(one.t), over = at + (one.ms ?? 0)
      // An order says its agent's work itself, and that it is under way.
      if (over < first || !one.heard || !one.said || one.sent?.length || talk.halfHeard.has(one.t)) continue
      for (const { id, agent, since } of toldIn({ heard: one.heard, text: one.said, at })) {
        if (Date.parse(since) > over || talk.begun.raised.has(id) || !fresh.some((row) => row.id === id)) continue
        // Cut off before a sound of it was made, it is owed again with the rest that it told.
        one.told = [...one.told ?? [], id, finishOf(agent, since)]
        for (const its of [id, finishOf(agent, since)]) talk.raise(its, talk.now())
      }
    }
  }
  const owedSaid = (rows: Report[]): string => reportSaid(rows, tellable(talk.reader.agents()), talk.tongue)
  const eachOwed = (rows: Report[]): { said: string; told: string[]; counted: string[] } =>
    ({ said: eachSaid(rows, tellable(talk.reader.agents()), talk.tongue), told: rows.map(({ id }) => id), counted: rows.slice(MOST_SAID).map(({ id }) => id) })
  let isAtIt = false, later: NodeJS.Timeout | undefined
  /** The clip that told one last, what was kept of it, and what they had heard before. */
  let last: { id: number; one: Exchange; was?: Talking['before']; /** Chief began a talk with it. */ isOpening?: true; rows: string[]; /** From that letter on they have heard what it says. */ from: number } | undefined
  /** What the one that was dropped last told, and the microphone that was open then. */
  let over: { id: number; rows: string[]; speaking: Talking['speaking']; opening?: Exchange } | undefined
  /** What they spoke over once, and when that last was: they may say more, and it had begun anew on top of that. */
  const spoken = new Set<string>()
  let overAt = 0
  /** What they are speaking over: a guess at their words is not all of them. */
  let cut: string[] = []
  /** What was so as one was dropped: until something of it is new they are at their words, or there is no voice. */
  let since: Pick<Talking, 'speaking' | 'newest'> | undefined
  /** "Docs s…" had told them nothing, and it never came back (2027-01-01). */
  const heardFrom = (rows: Report[], said: string): number => {
    const { how, what, words } = rows.at(-1)!.news, at = said.toLowerCase().indexOf(what.toLowerCase())
    return what !== '' && (how === 'says' || words !== undefined) && at >= 0 ? at + Math.min(what.length / 2, TOLD_LETTERS) : 0
  }
  const tells = async (rows: Report[]): Promise<void> => {
    const text = owedSaid(rows)
    const was = talk.before, id = await talk.speak({ text, tells: true, isNews: true, from: rows.flatMap(({ step }) => step ?? []) })
    if (id === undefined) return
    const one: Exchange = { t: talk.iso(talk.now()), heard: '', said: talk.feelings.words(text), stands: { tells: true }, told: rows.flatMap(({ id, agent, since }) => [id, finishOf(agent, since)]), ...(rows.length > 1 && { counted: rows.slice(0, -1).map(({ id }) => id) }) }
    talk.keep(one, false)
    last = { id, one, was, rows: rows.map((row) => row.id), from: heardFrom(rows, one.said!) }
  }
  const opensWith = (id: number, rows: Report[], one: Exchange): void => { last = { id, one, isOpening: true, rows: rows.map((row) => row.id), from: heardFrom(rows, one.said!) } }
  const tellsOwed = (): void => {
    if (isAtIt || talk.closed || !talk.talking || talk.isQuiet() || talk.current || (talk.speaking && !talk.speaking.isStill) || talk.guess || talk.voice.under()) return
    if (since && since.speaking === talk.speaking && since.newest === talk.newest) return
    // What Chief has just asked them is answered first. A riddle that it told them is no question of its own.
    if ((talk.before?.opens || talk.before?.text?.trimEnd().endsWith('?')) && Object.keys(standsOf(talk.before)).join() !== 'tells') return
    // One that Chief has begun a talk with is said, also while nobody has spoken a word to it.
    const rows = owedNow().filter(({ id }) => !talk.begun.raised.has(id))
    if (!rows.length) return
    // The microphone opens a moment behind the clip.
    const left = Math.max(talk.saidAt ?? 0, overAt) + PAUSE_MS - talk.now()
    clearTimeout(later)
    if (left > 0) { later = setTimeout(tellsOwed, left); later.unref(); return }
    isAtIt = true
    void tells(rows).catch((error) => talk.log(`talk: the answer to what they had asked was not told: ${errorKind(error)}`)).finally(() => { isAtIt = false })
  }
  const dropped = ({ id, step, hasSound }: Clip, heard: number): boolean => {
    if (last?.id !== id || (hasSound && heard >= last.from)) return false
    const { one, was, rows, isOpening } = last
    // Only words of theirs bring that back: where there is no voice, Chief would begin one talk after another.
    if (isOpening) { over = { id, rows, speaking: talk.speaking, opening: one }; return false }
    for (const its of one.told!) talk.begun.raised.delete(its)
    over = { id, rows, speaking: talk.speaking }
    ;[talk.past, talk.unheard] = [talk.past, talk.unheard].map((all) => all.filter((its) => its !== one)) as [Exchange[], Exchange[]]
    // "What?" behind a sound of it is to that, and behind none to what was before.
    if (!hasSound && talk.before?.step === step) talk.before = was
    since = { speaking: talk.speaking, newest: talk.newest }
    return true
  }
  const owesAgain = (id: string, one: Exchange): void => {
    const row = talk.reports.rows().find((its) => its.id === id), ids = row ? [id, finishOf(row.agent, row.since)] : [id]
    for (const its of ids) talk.begun.raised.delete(its)
    talk.opened = talk.opened.filter((its) => !ids.includes(its))
    one.began = one.began?.filter((its) => !ids.includes(its)); one.told = one.told?.filter((its) => !ids.includes(its))
  }
  const spokenOver = (all?: string): void => {
    // A microphone that opened since is another silence.
    if (over && (over.opening || over.speaking === talk.speaking)) for (const id of over.rows) { if (!spoken.has(id)) { spoken.add(id); if (over.opening) owesAgain(id, over.opening) } else if (!talk.begun.raised.has(id)) talk.raise(id, talk.now(), true) }
    if (over) { overAt = talk.now(); cut = over.rows }
    over = undefined
    if (all === undefined) return
    if (isNotNow(all)) shutOver()
    cut = []
  }
  const shutOver = (): void => {
    for (const id of [...over?.rows ?? [], ...cut]) if (!talk.begun.raised.has(id)) talk.raise(id, talk.now(), true)
    over = undefined; cut = []
  }
  const saidWhole = (said: string): void => {
    for (const row of owedNow(true)) if (said.includes(talk.feelings.words(owedSaid([row])))) for (const its of [row.id, finishOf(row.agent, row.since)]) talk.raise(its, talk.now())
  }
  const voiceless = (id: number): void => { if (over?.id === id) over = undefined }
  return { owedNow, askedNow, toldIn, heardAlready, stillDone, owedSaid, eachOwed, isOldNews, tellsOwed, opensWith, dropped, spokenOver, shutOver, saidWhole, voiceless }
}
