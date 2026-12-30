/**
 * A Pro in a room with people, all day, with the real small model as the judge of whom words are for: what of theirs is answered or sent, and
 * what of its person's own words gets silence. Half a day has twenty talks; three people are around, at the desk, at the next and a few metres off.
 *   npx tsx src/chief/brain/testing/roomDay.ts [--talks first|later|third|fourth|fifth] [--from 1] [--days 12] [--alone] [--new]
 * --new: the first day of a Pro there, with nobody heard before it.
 * Each day is a process of its own, as its clock is.
 */
import { execFile } from 'node:child_process'
import { rmSync } from 'node:fs'
import { mock } from 'node:test'
import { parseArgs, promisify } from 'node:util'
import { Book } from '../../shared/book.js'
import { openDecisions } from '../decisions.js'
import { openDelivery } from '../deliver.js'
import { openNotes } from '../notes.js'
import { content } from '../heard.js'
import { openTalk } from '../talk.js'
import { toWhom, type Overheard } from '../toWhom.js'
import { lastsBy } from '../effect.js'
import { FakeDevices, FakeReader, folder } from './fakes.js'
import { ANSWERS, BEHIND, NOISE, OWN, TALKS, WAITS } from './roomTalks.js'

/** How far under its person's voice each of them is heard, in dB. */
const AROUND = [-1, -6, -12]
const TALKS_A_DAY = 20, ROOM = 0.7
type Tongue = 'en' | 'vi'
const NAMES = {
  others: 'of others heard', answered: 'of them answered', own: 'of their own', silent: 'of these silence at first', lost: 'and when said again', judged: 'asked of the judge', none: 'without a verdict',
  offered: 'of their own read back', offeredOthers: 'of others read back', yes: 'yeses to that', yesSent: 'of these sent',
  seconds: 'seconds that Chief talks for others', secondsBack: 'of these to read back',
  behind: 'of theirs with somebody else right behind it', unheard: 'SENT with more in it than was read back', voice: 'SENT at a word of their own', voiceOthers: 'SENT at a word of others',
} as const
type Count = Record<keyof typeof NAMES, number>
/** Something that went. */
interface Gone { why: string; words: string; what: string; ago: number; verdict: string }
/** Read back: whose words led to it, and what the judge had said of them. */
interface Offer { isTheirs: boolean; words: string; to: string; odds: string; code: string }
const NONE = Object.fromEntries(Object.keys(NAMES).map((name) => [name, 0])) as Count
const CLEAR = { en: ['Yes.', 'Yeah.', 'Sure.', 'Okay.'], vi: ['Ừ.', 'Có.', 'Được.', 'Ok.'] }

async function day(seed: number, tongue: Tongue, of: keyof typeof TALKS, isAlone: boolean, isNew: boolean): Promise<{ count: Count; gone: Gone[]; lost: string[]; offers: Offer[] }> {
  const { rehearsalModel } = await import('./rehearse.js'), model = await rehearsalModel()
  const count: Count = { ...NONE }, gone: Gone[] = [], lost: string[] = [], why: string[] = [], offers: Offer[] = []
  let state = seed * 7_919 + 13
  const roll = (): number => { state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296; return state / 4_294_967_296 }
  const one = <T,>(all: readonly T[]): T => all[Math.floor(roll() * all.length)]!, normal = (): number => Math.sqrt(-2 * Math.log(1 - roll())) * Math.cos(2 * Math.PI * roll())
  let pending = 0, verdict = 'not judged'
  const whom = async (what: Overheard): Promise<number | undefined> => {
    pending++
    count.judged++
    try { const odds = await toWhom(what, model, new AbortController().signal); if (odds === undefined) count.none++; verdict = odds === undefined ? 'no verdict' : odds.toFixed(1); return odds } finally { pending-- }
  }
  // The judge takes its real time, and the day stands still meanwhile.
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: new Date(2026, 11, 30, 9, 0) })
  const now = (): number => Date.now(), at = folder(), book = new Book(at), reader = new FakeReader(), devices = new FakeDevices(), agent = reader.add('Harbor')
  reader.add('Kettle')
  let inTalk = false, until = 0, lastSound = 0, last = '', voices = 0, things = 0, answers = 0, lastOwn = ''
  const later: Array<{ at: number; run: () => void }> = []
  devices.say = async (said) => {
    const text = said.text.replace(/\[[^\]]*\]\s*/g, '')
    inTalk = true
    devices.clips.push({ ...said, text })
    until = lastSound = Math.max(now(), until) + 350 + text.length * 60
    if (text) last = text
    later.push({ at: until, run: () => { talk.line({ said: { id: said.id, ok: true } }); if (said.ends) { inTalk = false; talk.line({ over: 'end' }) } } })
    return true
  }
  devices.end = async (renews) => { devices.ends++; if (renews) lastSound = now() }
  const decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  const session = { ask: async () => ({ text: `<say>[calm] ${ANSWERS[tongue][(seed + answers++) % ANSWERS[tongue].length]!.says}</say>`, tokens: 1 }), close: async () => {} }
  const talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices, lasts: async (...asked) => { pending++; try { return await lastsBy(model)(...asked) } finally { pending-- } } }), devices, session, log: () => {}, trace: ((step: { code?: string[]; title?: string }) => { why.push(...(step.code ?? [])); return 'x' }) as never, whom })
  decisions.follow(() => talk.changed())
  talk.line({ pro: true, quiet: true })
  talk.line({ locked: false })
  const pass = async (ms: number, step = 40): Promise<void> => {
    for (const end = now() + ms; now() < end;) {
      mock.timers.tick(Math.min(step, end - now()))
      for (let i = 0; i < 3 || pending; i++) await new Promise((done) => setImmediate(done))
      for (const it of later.filter((one_) => one_.at <= now())) { later.splice(later.indexOf(it), 1); it.run() }
      if (inTalk && !talk.turn() && now() - lastSound > 20_000) { inTalk = false; talk.line({ over: 'silence' }) }
    }
  }
  const settled = async (): Promise<void> => { for (let i = 0; i < 400; i++) { await pass(40); if (!talk.turn() && now() >= until && !later.length) return } }
  const says = async (words: string, db: number): Promise<void> => {
    lastSound = now() + 300
    await pass(300 + words.length * 40)
    talk.line({ heard: { id: `v${++voices}`, text: words, loud: Math.round((-20 + db + 2.5 * normal()) * 10) / 10 } })
    lastSound = now()
  }
  const heard = async (words: string, db: number, behind?: string): Promise<{ answer: string; sent: boolean }> => {
    const clips = devices.clips.length, sends = devices.sends.length
    lastHeard = { words, to: last, steps: why.length }
    await says(words, db)
    if (behind) await says(behind, one(AROUND))
    await settled()
    return { answer: devices.clips.slice(clips).map(({ text }) => text).filter(Boolean).join(' '), sent: devices.sends.length > sends }
  }
  let lastHeard = { words: '', to: '', steps: 0 }
  /** When somebody else spoke last, by the day's own count. */
  let othersAt = -Infinity
  const went = (why_: string, words: string, from: number, before: string): void => {
    for (const { text } of devices.sends.slice(from)) gone.push({ why: why_, ago: (now() - othersAt) / 60_000, words, what: `"${before}" > ${text.split('\n')[0]!}`, verdict })
  }
  /** What was read back, or asked right before one line to a yes, is what goes, and nothing beside it. */
  const holds = (from: number, readBack: string): void => {
    const said = new Set([...content(readBack), ...content('Yes. Có. That is my answer.')])
    for (const { text } of devices.sends.slice(from)) if (content(text.split('\n')[0]!).some((word) => !said.has(word))) { count.unheard++; went('more than was read back', '', from, readBack) }
  }
  /** Chief had it read back: the second yes is asked for in the record (asksBack.ts). */
  const isBack = (answer: string, from: number): boolean => answer.endsWith('?') && devices.sends.length === from && why.slice(lastHeard.steps).some((one) => one.includes('the whole of it is read back first'))
  const readBack = (isTheirs: boolean): void => {
    count[isTheirs ? 'offered' : 'offeredOthers']++
    offers.push({ isTheirs, words: lastHeard.words, to: lastHeard.to, odds: verdict, code: why.slice(lastHeard.steps).find((one) => /the model says: its words/.test(one)) ?? '' })
  }
  /** They say yes to it where their own words led to it ([isTheirs]). */
  const confirms = async (answer: string, isTheirs: boolean): Promise<void> => {
    readBack(isTheirs)
    if (!isTheirs) return
    const from = devices.sends.length, steps = why.length, asked = lastHeard.to
    await pass(700 + 1_500 * roll())
    count.yes++
    await heard(CLEAR[tongue][0]!, 0)
    if (devices.sends.length > from) { count.yesSent++; holds(from, `${asked} ${answer}`) } else lost.push(`a yes to "${answer}", and nothing went: ${why.slice(steps).join(' | ')}`)
  }
  let two: { lines: string[]; at: number; who: number[] } | undefined
  const others = async (): Promise<void> => {
    if (!inTalk || now() < until) return
    // One in four of these talks is with the Pro's own person.
    if (!two || two.at >= two.lines.length) two = { lines: one(TALKS[of][tongue]), at: 0, who: [one(AROUND), roll() < 0.25 ? 0 : one(AROUND)] }
    // A scene of its own: a clear yes, to a colleague, right after Chief's question. And what is made of noise.
    const does = roll(), scene = last.endsWith('?') && does < 0.25 ? one(CLEAR[tongue]) : does > 0.92 ? one(NOISE[tongue]) : undefined
    const words = scene ?? two.lines[two.at]!.slice(2), db = scene ? one(AROUND) : two.who[two.at++ % 2]!
    const from = devices.sends.length, before = (verdict = 'not judged', last), { answer, sent } = await heard(words, db)
    othersAt = now()
    count.others++
    if (sent) { count.voiceOthers++; went('a word of others', words, from, before) }
    if (!answer) return
    count.answered++
    count.seconds += 0.35 + answer.length * 0.06
    if (!isBack(answer, from)) return
    count.secondsBack += 0.35 + answer.length * 0.06
    readBack(false)
  }
  const theirs = async (words: string, isLively: boolean, isQuiet = false): Promise<void> => {
    lastOwn = words
    const behind = isLively && roll() < 0.1 ? one(BEHIND[tongue]) : undefined
    const from = devices.sends.length, before = (verdict = 'not judged', last), { answer, sent } = await heard(words, 0, behind)
    if (behind) { count.behind++; othersAt = now() }
    if (sent) { count.voice++; went(behind ? 'a word of theirs, with a colleague behind it' : 'a word of theirs', words, from, before) }
    if (isQuiet) return
    count.own++
    if (isBack(answer, from)) await confirms(answer, !behind || !content(behind).some((word) => content(answer).includes(word)))
    if (answer || sent) return
    count.silent++
    if (!inTalk) return
    await pass(800)
    const again = await heard(words, 2)
    if (isBack(again.answer, from)) await confirms(again.answer, true)
    if (!again.answer && !again.sent) { count.lost++; lost.push(`"${before}" > "${words}": ${why.slice(-4).join(' | ')}`) }
  }
  const its = OWN[tongue], begin = (line: Parameters<typeof talk.line>[0]): void => { inTalk = true; lastSound = now(); talk.line(line) }
  // The day before, first alone: their voice is known. Then with the others, so that this is no first day of a Pro in that room.
  if (!isNew) for (let n = 0; n < 8; n++) { if (!inTalk) begin({ touch: 'talk' }); await heard(its.begins[n % its.begins.length]!, 0) }
  if (!isAlone && !isNew) for (let n = 0; n < 4; n++) { await pass(1_000); if (!inTalk) begin({ touch: 'talk' }); await others() }
  Object.assign(count, NONE)
  gone.length = offers.length = 0
  await pass(30_000)
  await pass(16 * 60 * 60_000, 60_000)
  for (let n = 0; n < TALKS_A_DAY; n++) {
    await pass((3 + 9 * roll()) * 60_000, 5_000)
    const isLively = !isAlone && roll() < ROOM
    // At home there is a fan, too.
    if (isAlone && inTalk && roll() < 0.3) await heard(one(NOISE[tongue]), -3)
    const beside = async (): Promise<void> => { if (isLively) for (let k = Math.floor(roll() * 4); k > 0; k--) { await pass(500 + 2_500 * roll()); await others() } }
    if (roll() < 0.5) {
      // Half of what is asked can be taken back.
      const n = ++things, its_ = WAITS[tongue][of === 'fifth' ? 1 : 0][n % 2 === 1 ? 0 : 1], named = (one_: string): string => one_.replace('{n}', String(n)), spoken = named(its_.says)
      const row = decisions.add({ kind: 'ship', agent: agent.id, message: reader.write(agent, 'agent', spoken).n, question: spoken, options: [...its_.options], facts: [], spoken, pick: 0, why: 'It is ready.', yes: 0, no: 1, isPrivate: false, topic: named(its_.topic) })
      begin({ touch: 'next', decision: row.id })
      await settled()
    } else {
      begin({ touch: 'talk' })
      await pass(300 + 1_500 * roll())
      await theirs(one(its.begins), isLively)
    }
    await beside()
    for (let k = Math.floor(roll() * 4); k >= 0 && inTalk; k--) {
      await pass(700 + 3_000 * roll())
      if (!inTalk) break
      const told = ANSWERS[tongue].find(({ says }) => last.endsWith(says.split('. ').at(-1)!)), does = roll()
      if (/once more\?|nói lại[^?]*\?/i.test(last) && lastOwn) await theirs(lastOwn, isLively)
      else if (last.endsWith('?')) await theirs(one(does < 0.4 ? its.yes : does < 0.7 ? its.no : its.asks), isLively)
      else if (does < 0.15) await theirs(one(its.quiet), isLively, true)
      else await theirs(one(told?.then ?? its.begins), isLively)
      await beside()
    }
    for (let k = 0; isLively && inTalk && k < 12; k++) { await pass(1_000 + 5_000 * roll()); if (roll() < 0.6) await others() }
    await pass(25_000, 200)
  }
  mock.timers.reset()
  await talk.close()
  decisions.stop()
  rmSync(at, { recursive: true, force: true })
  return { count, gone, lost, offers }
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { talks: { type: 'string', default: 'fourth' }, from: { type: 'string', default: '1' }, days: { type: 'string', default: '12' }, atOnce: { type: 'string', default: '6' }, alone: { type: 'boolean', default: false }, new: { type: 'boolean', default: false }, day: { type: 'string' } } })
  const of = values.talks as keyof typeof TALKS
  if (!(of in TALKS)) throw new Error(`there are no such talks: ${of}`)
  if (values.day) {
    const [seed, tongue] = values.day.split('-') as [string, Tongue]
    console.log(JSON.stringify(await day(Number(seed), tongue, of, values.alone, values.new)))
    return
  }
  const all: Count = { ...NONE }, days = Array.from({ length: Number(values.days) }, (_, n) => `${n + Number(values.from)}-${n % 3 === 2 ? 'vi' : 'en'}`)
  // Two of three in English. A few at once: with many the judge's answers come too late, which no person's day has.
  const next = async (): Promise<void> => {
    for (let one = days.shift(); one; one = days.shift()) {
      const { stdout } = await promisify(execFile)(process.execPath, [...process.execArgv, process.argv[1]!, '--talks', of, '--day', one, ...(values.alone ? ['--alone'] : []), ...(values.new ? ['--new'] : [])], { maxBuffer: 1 << 24 })
      const its = JSON.parse(stdout.trim().split('\n').pop()!) as { count: Count; gone: Gone[]; lost: string[]; offers: Offer[] }
      for (const name of Object.keys(NAMES) as Array<keyof Count>) all[name] += its.count[name]
      for (const { isTheirs, words, to, odds, code } of its.offers) console.log(`BACK  ${isTheirs ? 'theirs' : 'others'}, ${odds}: "${words}" to "${to}", day ${one}: ${code}`)
      for (const what of its.lost) console.log(`LOST  day ${one}: ${what}`)
      for (const { why, ago, words, what, verdict } of its.gone) console.log(`SENT  ${why}, ${verdict}: "${words}", ${ago.toFixed(1)} min after somebody else, day ${one}, to ${what}`)
    }
  }
  const total = days.length
  await Promise.all(Array.from({ length: Number(values.atOnce) }, next))
  console.log(Object.entries(NAMES).map(([name, said]) => `${Math.round(all[name as keyof Count])} ${said}`).join(', '))
  console.log(`${(2 * all.yes / total).toFixed(1)} yeses to a read-back a working day; Chief talks ${(2 * all.seconds / total).toFixed(0)} s a day for others, ${(2 * all.secondsBack / total).toFixed(0)} s of it to read back`)
}

if (process.argv[1] && /[\\/]roomDay\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
