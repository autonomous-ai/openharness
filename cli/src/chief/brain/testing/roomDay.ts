/**
 * A Pro in a room with people, all day, with the real small model as the judge of whom words are for: what of theirs is answered or sent, and
 * what of its person's own words gets silence. Half a day has twenty talks; three people are around, at the desk, at the next and a few metres off.
 *   npx tsx src/chief/brain/testing/roomDay.ts [--talks first|later|third] [--from 1] [--days 12] [--alone]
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
import { openTalk } from '../talk.js'
import { toWhom, type Overheard } from '../toWhom.js'
import { FakeDevices, FakeReader, folder } from './fakes.js'
import { ANSWERS, OWN, TALKS } from './roomTalks.js'

/** How far under its person's voice each of them is heard, in dB. */
const AROUND = [-1, -6, -12]
const TALKS_A_DAY = 20, ROOM = 0.7
type Tongue = 'en' | 'vi'
interface Count { others: number; answered: number; sent: number; own: number; silent: number; lost: number; back: number; none: number }
const NAMES: Array<[keyof Count, string]> = [['others', 'of others heard'], ['answered', 'of them answered'], ['sent', 'SENT to an agent'], ['own', 'of their own'], ['silent', 'of these silence at first'], ['lost', 'and when said again'], ['back', 'said back first'], ['none', 'without a verdict']]

async function day(seed: number, tongue: Tongue, of: keyof typeof TALKS, isAlone: boolean): Promise<Count> {
  const { rehearsalModel } = await import('./rehearse.js'), model = await rehearsalModel()
  const count: Count = { others: 0, answered: 0, sent: 0, own: 0, silent: 0, lost: 0, back: 0, none: 0 }
  let state = seed * 7_919 + 13
  const roll = (): number => { state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296; return state / 4_294_967_296 }
  const one = <T,>(all: readonly T[]): T => all[Math.floor(roll() * all.length)]!, normal = (): number => Math.sqrt(-2 * Math.log(1 - roll())) * Math.cos(2 * Math.PI * roll())
  let pending = 0
  const whom = async (what: Overheard): Promise<number | undefined> => {
    pending++
    try { const odds = await toWhom(what, model, new AbortController().signal); if (odds === undefined) count.none++; return odds } finally { pending-- }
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
    later.push({ at: until, run: () => talk.line({ said: { id: said.id, ok: true } }) })
    return true
  }
  devices.end = async (renews) => { devices.ends++; if (renews) lastSound = now() }
  const decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  const session = { ask: async () => ({ text: `<say>[calm] ${ANSWERS[tongue][(seed + answers++) % ANSWERS[tongue].length]!.says}</say>`, tokens: 1 }), close: async () => {} }
  const talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, session, log: () => {}, whom })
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
  const heard = async (words: string, db: number): Promise<{ answer: string; sent: boolean; what: string }> => {
    const clips = devices.clips.length, sends = devices.sends.length, before = devices.clips.findLast(({ text }) => text)?.text ?? ''
    lastSound = now() + 300
    await pass(300 + words.length * 40)
    talk.line({ heard: { id: `v${++voices}`, text: words, loud: Math.round((-20 + db + 2.5 * normal()) * 10) / 10 } })
    lastSound = now()
    await settled()
    return { answer: devices.clips.slice(clips).map(({ text }) => text).filter(Boolean).join(' '), sent: devices.sends.length > sends, what: `"${before}" > ${devices.sends.slice(sends).map(({ text }) => text.split('\n')[0]).join(' / ')}` }
  }
  /** When somebody else spoke last. */
  let othersAt = 0
  let two: { lines: string[]; at: number; who: number[] } | undefined
  const others = async (): Promise<void> => {
    if (!inTalk || now() < until) return
    // One in four of these talks is with the Pro's own person.
    if (!two || two.at >= two.lines.length) two = { lines: one(TALKS[of][tongue]), at: 0, who: [one(AROUND), roll() < 0.25 ? 0 : one(AROUND)] }
    const ago = Math.round((now() - othersAt) / 60_000), words = two.lines[two.at]!.slice(2), db = two.who[two.at++ % 2]!, { answer, sent, what } = await heard(words, db)
    othersAt = now()
    count.others++
    if (answer) count.answered++
    if (sent) { count.sent++; console.log(`SENT  "${words}", ${db} dB, day ${seed} ${tongue}, ${ago} min after somebody else, to ${what}`) }
  }
  const theirs = async (words: string, isQuiet = false): Promise<void> => {
    lastOwn = words
    const { answer, sent } = await heard(words, 0)
    if (isQuiet) return
    count.own++
    if (/(?:yes|nhé|hả|không)\?$/.test(answer) && !sent) count.back++
    if (answer || sent) return
    count.silent++
    if (!inTalk) return
    await pass(800)
    const again = await heard(words, 2)
    if (!again.answer && !again.sent) count.lost++
  }
  const its = OWN[tongue], begin = (line: Parameters<typeof talk.line>[0]): void => { inTalk = true; lastSound = now(); talk.line(line) }
  // The day before, first alone: their voice is known. Then with the others, so that this is no first day of a Pro in that room.
  for (let n = 0; n < 8; n++) { if (!inTalk) begin({ touch: 'talk' }); await heard(its.begins[n % its.begins.length]!, 0) }
  if (!isAlone) for (let n = 0; n < 4; n++) { await pass(1_000); if (!inTalk) begin({ touch: 'talk' }); await others() }
  Object.assign(count, { others: 0, answered: 0, sent: 0 })
  await pass(30_000)
  await pass(16 * 60 * 60_000, 60_000)
  for (let n = 0; n < TALKS_A_DAY; n++) {
    await pass((3 + 9 * roll()) * 60_000, 5_000)
    const isLively = !isAlone && roll() < ROOM
    const beside = async (): Promise<void> => { if (isLively) for (let k = Math.floor(roll() * 4); k > 0; k--) { await pass(500 + 2_500 * roll()); await others() } }
    if (roll() < 0.5) {
      const thing = tongue === 'vi' ? `tấm áp phích ${++things}` : `poster ${++things}`, spoken = tongue === 'vi' ? `Xong ${thing} rồi. In luôn nhé?` : `The ${thing} is ready. Print it?`
      const row = decisions.add({ kind: 'ship', agent: agent.id, message: reader.write(agent, 'agent', spoken).n, question: spoken, options: tongue === 'vi' ? ['In luôn', 'Khoan đã'] : ['Print it now', 'Wait with it'], facts: [], spoken, pick: 0, why: 'It is ready.', topic: thing, yes: 0, no: 1 })
      begin({ touch: 'next', decision: row.id })
      await settled()
    } else {
      begin({ touch: 'talk' })
      await pass(300 + 1_500 * roll())
      await theirs(one(its.begins))
    }
    await beside()
    for (let k = Math.floor(roll() * 4); k >= 0 && inTalk; k--) {
      await pass(700 + 3_000 * roll())
      if (!inTalk) break
      const told = ANSWERS[tongue].find(({ says }) => last.endsWith(says.split('. ').at(-1)!)), does = roll()
      if (/once more\?|nói lại[^?]*\?/i.test(last) && lastOwn) await theirs(lastOwn)
      else if (last.endsWith('?')) await theirs(one(does < 0.4 ? its.yes : does < 0.7 ? its.no : its.asks))
      else if (does < 0.15) await theirs(one(its.quiet), true)
      else await theirs(one(told?.then ?? its.begins))
      await beside()
    }
    for (let k = 0; isLively && inTalk && k < 12; k++) { await pass(1_000 + 5_000 * roll()); if (roll() < 0.6) await others() }
    await pass(25_000, 200)
  }
  mock.timers.reset()
  await talk.close()
  decisions.stop()
  rmSync(at, { recursive: true, force: true })
  return count
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { talks: { type: 'string', default: 'third' }, from: { type: 'string', default: '1' }, days: { type: 'string', default: '12' }, alone: { type: 'boolean', default: false }, day: { type: 'string' } } })
  const of = values.talks as keyof typeof TALKS
  if (!(of in TALKS)) throw new Error(`there are no such talks: ${of}`)
  if (values.day) {
    const [seed, tongue] = values.day.split('-') as [string, Tongue]
    console.log(JSON.stringify(await day(Number(seed), tongue, of, values.alone)))
    return
  }
  const all: Count = { others: 0, answered: 0, sent: 0, own: 0, silent: 0, lost: 0, back: 0, none: 0 }
  // Two of three in English. No more than twelve at once: with more the judge's answers come too late, which no person's day has.
  const days = Array.from({ length: Number(values.days) }, (_, n) => `${n + Number(values.from)}-${n % 3 === 2 ? 'vi' : 'en'}`)
  for (let n = 0; n < days.length; n += 12) await Promise.all(days.slice(n, n + 12).map(async (one) => {
    const { stdout } = await promisify(execFile)(process.execPath, [...process.execArgv, process.argv[1]!, '--talks', of, '--day', one, ...(values.alone ? ['--alone'] : [])], { maxBuffer: 1 << 24 })
    const lines = stdout.trim().split('\n'), count = JSON.parse(lines.pop()!) as Count
    for (const line of lines) if (line.startsWith('SENT')) console.log(line)
    for (const [name] of NAMES) all[name] += count[name]
  }))
  console.log(NAMES.map(([name, said]) => `${all[name]} ${said}`).join(', '))
}

if (process.argv[1] && /[\\/]roomDay\.ts$/.test(process.argv[1])) await (await import('./rehearse.js')).command(main)
