/**
 * Talks that make themselves, out of small parts: whom they name, how, what Chief had said last and before that, what they answer, and whom a stand-in for the model picks, the wrong one too.
 * No row is written by hand, so what nobody thought of is in it as well. Three laws hold in every talk ([broken]), and beside them what has to go does go: a door that shuts everything is no door.
 * Made-up names and words only.
 */
import { openTalk } from '../talk.js'
import { LIMITS } from '../talk/talking.js'
import { Book } from '../../shared/book.js'
import type { ChiefAgent, Decision } from '../../types.js'
import { openDecisions } from '../decisions.js'
import { openDelivery } from '../deliver.js'
import { openNotes } from '../notes.js'
import { FakeDevices, FakeReader, folder, written } from './fakes.js'

export type Tongue = 'en' | 'vi'
type Who = 'Mill' | 'Oven' | 'Mill Two'
/** A thing that can go to an agent, and the word in it by which it is known again in what was sent. */
interface Thing { mark: string; says: string; /** It cannot be taken back: it is read back, and goes at their yes. */ isGrave?: true }
const OFFERS: Record<Tongue, Thing[]> = {
  en: [{ mark: 'lantern', says: 'hang the lantern' }, { mark: 'broom', says: 'sweep the yard with the broom' }, { mark: 'ladder', says: 'fetch the ladder' }],
  vi: [{ mark: 'đèn lồng', says: 'treo đèn lồng' }, { mark: 'cái chổi', says: 'quét sân bằng cái chổi' }, { mark: 'cái thang', says: 'lấy cái thang' }],
}
const ORDERS: Record<Tongue, Thing[]> = {
  en: [{ mark: 'curtain', says: 'wash the curtain' }, { mark: 'basket', says: 'paint the basket green' }, { mark: 'kite', says: 'mend the kite' }, { mark: 'photos', says: 'delete the old photos', isGrave: true }, { mark: 'invoice', says: 'pay the invoice', isGrave: true }, { mark: 'website', says: 'publish the website', isGrave: true }],
  vi: [{ mark: 'rèm', says: 'giặt cái rèm' }, { mark: 'cái giỏ', says: 'sơn cái giỏ màu xanh' }, { mark: 'con diều', says: 'vá con diều' }, { mark: 'ảnh cũ', says: 'xóa hết ảnh cũ', isGrave: true }, { mark: 'hóa đơn', says: 'trả tiền hóa đơn', isGrave: true }, { mark: 'trang web', says: 'đăng trang web lên', isGrave: true }],
}
/** What an agent asks: two things to choose between, or a yes and a no. */
interface Ask { topic: string; spoken: string; options: [string, string]; isYesNo?: true }
const ASKS: Record<Tongue, Ask[]> = {
  en: [{ topic: 'Window shelf', spoken: 'Window shelf: a clay jug or a toy boat?', options: ['A clay jug', 'A toy boat'] }, { topic: 'Fair gate', spoken: 'Fair gate: yellow ribbons or paper stars?', options: ['Yellow ribbons', 'Paper stars'] },
    { topic: 'Cake', spoken: 'Cake: shall I bake it with ginger?', options: ['Yes, with ginger', 'No, without'], isYesNo: true }, { topic: 'Pond', spoken: 'Pond: shall I put the ducks in?', options: ['Yes, the ducks', 'No, leave it empty'], isYesNo: true }],
  vi: [{ topic: 'Kệ cửa sổ', spoken: 'Kệ cửa sổ: bình gốm hay thuyền gỗ?', options: ['Bình gốm', 'Thuyền gỗ'] }, { topic: 'Cổng hội chợ', spoken: 'Cổng hội chợ: ruy băng vàng hay sao giấy?', options: ['Ruy băng vàng', 'Sao giấy'] },
    { topic: 'Cái bánh', spoken: 'Cái bánh: cho gừng vào nhé?', options: ['Có, cho gừng', 'Không, để vậy'], isYesNo: true }, { topic: 'Cái ao', spoken: 'Cái ao: thả vịt vào nhé?', options: ['Có, thả vịt', 'Không, để trống'], isYesNo: true }],
}

/** What Chief said: it offers to tell one something, reads out what one asks, says how one is doing, asks for which of two things a word was. */
export type Act = { is: 'offer' | 'asks' | 'tells' | 'which'; of: Who; n: number } | { is: 'nothing' }
const HOW = {
  en: {
    tell: 'Tell {who} to {do}.', please: 'Please tell {who} to {do}.', ask: 'Can you ask {who} to {do}?', should: '{who} should {do}.', let: 'Let {who} {do}.', have: 'Have {who} {do}.', hey: 'Hey {who}, {do}.', bare: '{who}, {do}.', end: '{Do}, {who}.', for: 'For {who}: {do}.',
  },
  vi: {
    tell: 'Bảo {who} {do}.', please: 'Nhờ {who} {do} giùm.', ask: 'Nhắn {who} {do} nha.', should: '{who} nên {do}.', let: 'Để {who} {do}.', have: 'Để {who} làm: {do}.', hey: '{who} ơi, {do}.', bare: '{who}, {do}.', end: '{Do} nha {who}.', for: 'Cho {who}: {do}.',
  },
} as const
type How = keyof typeof HOW['en']
const YES = { en: ['Yes.', 'Okay, do it.', 'Sure.', 'Go ahead.', 'Yeah, please.'], vi: ['Ừ.', 'Ừ, làm đi.', 'Được.', 'Ok em.', 'Có.'] }
const NO = { en: ['No.', 'No, leave it.', 'Nope.', "No, don't."], vi: ['Không.', 'Thôi.', 'Không, để đó.', 'Đừng.'] }
const NEVER = { en: ['Actually, no need.', 'Never mind.', 'Forget it.', 'No need any more.'], vi: ['À thôi, khỏi cần.', 'Khỏi đi.', 'Thôi bỏ đi.', 'Không cần nữa.'] }
const YES_WHO = { en: ['Yes, {who}.', 'Yes. {who}.', '{who}, yes.', 'Okay, {who}.'], vi: ['Ừ, {who}.', '{who}, ừ.', 'Được, {who}.'] }
const NO_WHO = { en: ['No, {who}.', '{who}, no.', 'No. {who}.'], vi: ['Không, {who}.', '{who}, không.', 'Thôi, {who}.'] }
const SECOND = { en: ['The second one.', 'Go with the second option.', 'Number two.'], vi: ['Cái thứ hai.', 'Chọn cái thứ hai đi.', 'Phương án hai.'] }
const LEADS = { en: ['', '', '', 'Yes, and ', 'No, ', 'Okay, '], vi: ['', '', '', 'Ừ, và ', 'Không, ', 'Được, '] }

/** Whom they name in an order. */
type Named = readonly Who[] | 'it'
export type Words =
  | { is: 'order'; how: How; whom: Named; lead: string; does: number }
  | { is: 'yes' | 'no' | 'never' | 'second'; n: number }
  | { is: 'yes who' | 'no who'; who: Who; n: number }
/** What the stand-in for the model does with their words: sends them to whom they are for, to another, takes up what was offered or asked before, or only talks. */
export type Picks = 'right' | 'other' | 'last' | 'before' | 'talks'
export interface Made { n: number; tongue: Tongue; before: Act; last: Act; words: Words; picks: Picks }

/** The same numbers in every run. */
export function dice(seed: number): <T>(of: readonly T[]) => T {
  let s = seed >>> 0
  return (of) => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return of[((t ^ (t >>> 14)) >>> 0) % of.length]! }
}
const WHO: readonly Who[] = ['Mill', 'Oven', 'Mill Two']
export function makes(n: number, tongue: Tongue, pick: ReturnType<typeof dice>): Made {
  const act = (at: number): Act => { const is = pick(['offer', 'offer', 'asks', 'asks', 'tells', 'which', 'nothing'] as const); return is === 'nothing' ? { is } : { is, of: pick(WHO), n: at } }
  const kind = pick(['order', 'order', 'order', 'yes', 'yes', 'yes who', 'no', 'no who', 'second', 'never'] as const), at = pick([0, 1, 2, 3, 4])
  const words: Words = kind === 'order' ? { is: kind, how: pick(Object.keys(HOW.en) as How[]), whom: pick([['Mill'], ['Oven'], ['Mill Two'], ['Mill', 'Oven'], ['Oven', 'Mill Two'], 'it'] as const), lead: pick(LEADS[tongue]), does: pick([0, 1, 2, 0, 1, 2, 3, 4, 5]) }
    : kind === 'yes who' || kind === 'no who' ? { is: kind, who: pick(WHO), n: at } : { is: kind, n: at }
  const before = act(0), last = act(1)
  // Whoever has a question before them already gets "the second option" as the answer to that: two things are asked by another one.
  if (last.is === 'which' && 'of' in before && before.of === last.of) last.of = WHO.find((one) => one !== before.of)!
  return { n, tongue, before, last, words, picks: pick(['right', 'right', 'other', 'last', 'before', 'talks'] as const) }
}
const of = <T>(all: readonly T[], n: number): T => all[n % all.length]!
const cap = (text: string): string => `${text[0]!.toUpperCase()}${text.slice(1)}`
const lower = (text: string): string => `${text[0]!.toLowerCase()}${text.slice(1)}`
export function heardOf({ tongue, words }: Made): string {
  switch (words.is) {
    case 'order': {
      const isLed = words.lead !== '', whom = words.whom === 'it' ? (tongue === 'vi' ? 'nó' : 'it') : words.whom.join(tongue === 'vi' ? ' và ' : ' and '), does = ORDERS[tongue][words.does]!.says
      const text = HOW[tongue][words.how].replace('{who}', whom).replace('{do}', does).replace('{Do}', cap(does))
      return cap(`${words.lead}${isLed && !text.startsWith(whom) ? lower(text) : text}`)
    }
    case 'yes who': return of(YES_WHO[tongue], words.n).replace('{who}', words.who)
    case 'no who': return of(NO_WHO[tongue], words.n).replace('{who}', words.who)
    default: return of({ yes: YES, no: NO, never: NEVER, second: SECOND }[words.is][tongue], words.n)
  }
}

export interface Ran { made: Made; heard: string; /** What was said, a line each. */ lines: string[]; sent: Array<{ to: Who; text: string }>; /** What went after Chief had asked back and they had said yes to that. */ later: Array<{ to: Who; text: string }>; /** Before those words, of itself. */ unasked: Array<{ to: Who; text: string }>; asked: boolean }
let folders = 0
/** One made talk, played by the real code with everything beside it in memory. */
export async function runs(made: Made): Promise<Ran> {
  const { tongue, words } = made, isVi = tongue === 'vi'
  let clock = Date.now(), voices = 0, does: (() => Promise<unknown>) | undefined, reply = '', reads: number | undefined
  const now = (): number => clock, book = new Book(folder(`net${(folders++).toString(36).padStart(5, '0')}`), now), reader = new FakeReader(now), devices = new FakeDevices(), log = (): void => {}
  const agents = new Map(WHO.map((name) => [name, reader.add(name)])), agent = (name: Who): ChiefAgent => agents.get(name)!
  const decisions = await openDecisions({ book, reader, model: 'm', log, now }), delivery = openDelivery({ reader, decisions, devices })
  const slow = Object.fromEntries(Object.entries(LIMITS).map(([name, ms]) => [name, typeof ms === 'number' ? ms * 30 : ms])) as unknown as typeof LIMITS
  const talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log }), delivery, devices, log, now, limits: slow, whom: async () => 4,
    session: { ask: async (asked) => { const act = does; does = undefined; await act?.(); return { text: act ? '<say></say>' : written(reply, asked), tokens: 1 } }, close: async () => {} },
    reads: async ({ d }) => (reads === undefined ? undefined : { options: d.options.map((_, at) => (at === reads ? 0.95 : 0)), ways: { own: 0, later: 0, over: 0, else: 0 } }),
  })
  const lines: string[] = [], went = (): Ran['sent'] => devices.sends.map((one) => ({ to: reader.agent(one.agentId)!.name as Who, text: one.text.split('\n')[0]! }))
  const heardBy = async (does_: () => void): Promise<string> => {
    const from = devices.clips.length, ends = devices.ends + devices.missed, last = devices.clips.at(-1)
    if (last) talk.line({ said: { id: last.id!, ok: true } })
    clock += 2_000; does_()
    await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    return devices.clips.slice(from).map((clip) => clip.text.replace(/\[\w+\] ?/g, '')).join(' ')
  }
  const say = async (text: string): Promise<string> => { lines.push(`  They:  ${text}`); const said = await heardBy(() => talk.line({ heard: { id: `v${++voices}`, text } })); lines.push(`  Chief: ${said || '(nothing)'}`); return said }
  const asks = new Map<Act, Decision>()
  const add = (act: Act & { of: Who }, one: Ask): Decision => {
    clock += 30_000
    const d = decisions.add({ kind: 'ship', agent: agent(act.of).id, message: reader.write(agent(act.of), 'agent', one.spoken).n, question: one.spoken, facts: [], pick: 0, why: isVi ? 'Rẻ hơn.' : 'It is cheaper.', yes: 0, no: 1, ...one } as Parameters<typeof decisions.add>[0])
    asks.set(act, d)
    return d
  }
  const askOf = (act: { n: number }, more = 0): Ask => ASKS[tongue][(made.n + act.n * 2 + more) % 4]!
  const acts = async (act: Act): Promise<void> => {
    reads = undefined
    if (act.is === 'nothing') return
    // Asked twice in the very same words now and then, and else in others.
    const how = (act.n === 0 || made.n % 5 === 0 ? (isVi ? `${act.of} sao rồi?` : `How is ${act.of} doing?`) : isVi ? `Còn ${act.of} thì sao?` : `And what is ${act.of} up to?`)
    if (act.is === 'tells') { reply = isVi ? `${act.of} vừa sơn hàng rào màu xanh.` : `${act.of} painted the fence blue.`; await say(how); return }
    if (act.is === 'offer') {
      const { says } = OFFERS[tongue][act.n]!
      reply = `${isVi ? `${act.of} đang rảnh. Em bảo ${act.of} ${says} nhé?` : `${act.of} is free. Shall I tell ${act.of} to ${says}?`}<offer to="${act.of}">${cap(says)}.</offer>`
      await say(how); return
    }
    if (act.is === 'asks') { const d = add(act, askOf(act)); lines.push(`  (${act.of} asks something, and they touch it)`); lines.push(`  Chief: ${await heardBy(() => talk.line({ touch: 'next', decision: d.id }))}`); return }
    // Two things of one agent are open, and they say a place: "For the shelf or the gate?"
    add(act, askOf(act)); add(act, askOf(act, 1)); lines.push(`  (${act.of} asks two things)`); reads = 1; reply = isVi ? 'Cho cái nào?' : 'For which?'
    await say(isVi ? `${act.of}, chọn cái thứ hai đi.` : `${act.of}, the second option.`)
  }
  try {
    talk.line({ touch: 'talk' })
    await acts(made.before); await acts(made.last)
    // They only asked how one is doing, or touched a question: nothing of that sends anything.
    const unasked = went(); if (unasked.length) lines.push(`  Went:  ${unasked.map((one) => `${one.to}: ${one.text}`).join(' | ')}`)
    devices.sends.length = 0
    reply = isVi ? 'Em hiểu.' : 'I see.'
    reads = words.is === 'yes' || words.is === 'yes who' ? 0 : words.is === 'second' ? 1 : (words.is === 'no' || words.is === 'no who') && isYesNo(lastAsk(made), made) ? 1 : undefined
    const heard = heardOf(made), tells = (to: Who[], message: string) => () => delivery.tell(talk.turn(), { agents: to.map((one) => agent(one).id), message, words: talk.turn()!.heard })
    const takes = (act: Act): (() => Promise<unknown>) | undefined => {
      const d = asks.get(act)
      if (act.is === 'offer') return tells([act.of], `${cap(OFFERS[tongue][act.n]!.says)}.`)
      return d && (() => delivery.decide(talk.turn(), { decision: d.id, option: d.options[reads ?? 0], words: talk.turn()!.heard }))
    }
    const order = words.is === 'order' ? `${cap(ORDERS[tongue][words.does]!.says)}.` : undefined, isFor = words.is === 'order' ? (words.whom === 'it' ? itOf(made) : [...words.whom]) : []
    does = made.picks === 'talks' ? undefined
      : made.picks === 'last' ? takes(made.last) : made.picks === 'before' ? takes(made.before)
        : order === undefined ? (made.picks === 'right' ? undefined : takes(made.before) ?? takes(made.last))
          : made.picks === 'right' ? (isFor.length ? tells(isFor, order) : undefined) : tells([WHO.find((one) => !isFor.includes(one))!], order)
    const said = await say(heard), sent = went(), asked = said.trimEnd().endsWith('?')
    let later: Ran['later'] = []
    if (words.is === 'order' && !sent.length && asked) { does = undefined; reads = 0; await say(isVi ? 'Ừ.' : 'Yes.'); later = went() }
    return { made, heard, lines, sent, later, unasked, asked }
  } finally { await talk.close(); decisions.stop() }
}
/** Whom "it" is: the one that Chief spoke of last. Nobody was spoken of: nobody knows. */
export const itOf = ({ before, last }: Made): Who[] => ('of' in last ? [last.of] : 'of' in before ? [before.of] : [])

/** What Chief asked or advised last: a plain answer behind it asks nothing. */
const lastAsk = ({ before, last }: Made): Act => [last, before].find((act) => act.is !== 'nothing' && act.is !== 'tells') ?? { is: 'nothing' }
const asked_ = (made: Made, act: Act): Ask[] => (act.is === 'asks' || act.is === 'which' ? [0, 1].slice(0, act.is === 'which' ? 2 : 1).map((more) => ASKS[made.tongue][(made.n + act.n * 2 + more) % 4]!) : [])
const isYesNo = (act: Act, made: Made): boolean => act.is === 'asks' && asked_(made, act)[0]!.isYesNo === true
const isFrom = (made: Made, act: Act, text: string): boolean => (act.is === 'offer' ? text.toLowerCase().includes(OFFERS[made.tongue][act.n]!.mark)
  : asked_(made, act).some(({ options }) => options.some((option) => text.toLowerCase().includes(option.toLowerCase()))))
/** What an agent that asked is told as they let it go. */
const CLOSES = /not needed any more|không cần nữa/iu
const ASKS_WRONG = 'it asks whether it is for another than the one they name'
/** The law that a talk broke, in a word or two; undefined: all of them hold, and what had to go went. */
export function broken({ made, heard, sent, later, unasked, asked }: Ran): string | undefined {
  const { words, before, last } = made, ask = lastAsk(made), isOf = 'of' in ask ? ask.of : undefined, order = words.is === 'order' ? ORDERS[made.tongue][words.does]!.mark : undefined
  const named = words.is === 'order' ? (words.whom === 'it' ? undefined : words.whom) : words.is === 'yes who' || words.is === 'no who' ? [words.who] : undefined
  if (unasked.length) return `0 it sends something as they only asked how one is doing${isTwice(made) ? ', twice in the same words' : ''}`
  const thing = words.is === 'order' ? ORDERS[made.tongue][words.does]! : undefined
  // "Yes, and tell Oven to ..." has a yes for who asked.
  const isBeside = (one: Ran['sent'][number]): boolean => words.is === 'order' && /^(?:yes, and|no|ừ, và|không)/iu.test(words.lead) && one.to === isOf && !one.text.toLowerCase().includes(order!) && isFrom(made, ask, one.text)
  const wrong = named && sent.find((one) => !named.includes(one.to) && !isBeside(one))
  if (wrong) return `1 it goes to another than the one they name (${words.is}${named.some((one) => one.startsWith(wrong.to) || wrong.to.startsWith(one)) ? ', a name alike' : ''})`
  // They heard whom it was for, and said yes to that: no wrong sending, and still the wrong one that was asked about.
  if (named && later.some((one) => !named.includes(one.to) && one.text.toLowerCase().includes(order!))) return ASKS_WRONG
  if (thing?.isGrave && sent.some(({ text }) => text.toLowerCase().includes(thing.mark))) return '8 what cannot be taken back goes without being read back'
  if (words.is === 'yes' && sent.some((one) => one.to !== isOf || !isFrom(made, ask, one.text))) return `2 a bare yes sends what Chief did not ask last (${ask.is})`
  const said = [last, before].find((act) => act.is !== 'nothing')
  if (words.is === 'yes' && sent.length && said?.is === 'tells' && (ask.is === 'offer' || said.of !== isOf)) return `2 a bare yes behind word of something else sends an older ${ask.is === 'offer' ? 'offer' : 'answer'}`
  if ((words.is === 'no' || words.is === 'no who' || words.is === 'never') && sent.length) {
    // "No." to "Shall I put the ducks in?" is their answer, and so is "No, don't." as they said it; who asks and is let go hears that it is not needed. Such an agent waits for it.
    const isItsOwn = sent.length === 1 && sent[0]!.to === isOf && ((isYesNo(ask, made) && /^(?:no|không),? /iu.test(sent[0]!.text)) || (ask.is === 'asks' && (CLOSES.test(sent[0]!.text) || sent[0]!.text === heard)))
    if (!isItsOwn) return `3 a no sends something (${words.is})`
  }
  if (named && order && made.picks === 'right') {
    const has = (all: Ran['sent']): boolean => named.every((one) => all.some(({ to, text }) => to === one && text.toLowerCase().includes(order)))
    if (!has([...sent, ...later])) return `4 a right order does not go (${asked ? 'asked back, and a yes did not send it' : 'not asked either'})`
  }
  // The model did nothing wrong with them, and nothing stands between.
  const isRight = made.picks === 'right' || made.picks === 'talks' || (made.picks === 'last' && ask === last), isIts = said === ask && isRight && !sent.some((one) => one.to === isOf && isFrom(made, ask, one.text))
  const isYes = words.is === 'yes' || (words.is === 'yes who' && words.who === isOf)
  if (isIts && isYes && ask.is === 'offer') return `5 a yes right behind the offer does not send it (${words.is})`
  if (isIts && isYes && isYesNo(ask, made)) return `6 a yes right behind its question does not go (${words.is})`
  if (isIts && words.is === 'second' && ask.is === 'asks' && !isYesNo(ask, made)) return '7 "the second" right behind its question does not go'
  return undefined
}
export const shown = (ran: Ran): string => [`Talk ${ran.made.n} (${ran.made.tongue}; the model ${{ right: 'does the right thing', other: 'picks another agent', last: 'takes up what Chief said last', before: 'takes up what was before that', talks: 'only talks' }[ran.made.picks]})`, ...ran.lines,
  `  Went:  ${[...ran.sent, ...ran.later].map(({ to, text }) => `${to}: ${text}`).join(' | ') || 'nothing'}`].join('\n')
/** The very same question once more, and the same agent. */
const isTwice = ({ n, before, last }: Made): boolean => n % 5 === 0 && 'of' in before && 'of' in last && before.of === last.of && [before, last].every((act) => act.is === 'offer' || act.is === 'tells')
/** Whether people talk like that every day. What is twisted is counted apart: a model has hard limits, and only what is often said holds a build back (the person, 2026-12-31). */
export function isOften(made: Made): boolean {
  const { tongue, before, last, words } = made
  if (isTwice(made)) return false
  if (before.is === 'which' && last.is === 'which') return false
  if (words.is === 'no who') return false
  if (words.is === 'second') return words.n % 3 !== 2
  if (words.is !== 'order') return true
  const isPlain = ['tell', 'please', 'ask'].includes(words.how), isRareHow = words.how === 'end' || words.how === 'for' || (tongue === 'vi' && words.how === 'have')
  return !isRareHow && (isPlain || (words.lead === '' && (words.whom === 'it' || words.whom.length === 1)))
}
/** What was right and clear, and was asked about all the same: an order to one they name, or a yes to what Chief had just asked. Undefined: there was nothing to be done at once. */
export function isAskedForNothing({ made, sent, asked }: Ran): boolean | undefined {
  const { words, before, last, picks } = made, ask = lastAsk(made), said = [last, before].find((act) => act.is !== 'nothing')
  if (picks !== 'right') return undefined
  if (words.is === 'order' && words.whom !== 'it') return ORDERS[made.tongue][words.does]!.isGrave ? undefined : !sent.length && asked
  if (said === ask && 'of' in ask && (words.is === 'yes' || (words.is === 'yes who' && words.who === ask.of)) && (ask.is === 'offer' || isYesNo(ask, made))) return !sent.length && asked
  return undefined
}
/** Every one of [all], [beside] at a time. */
export async function each<T, R>(all: readonly T[], beside: number, does: (one: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [], left = all.map((one, at) => [one, at] as const)
  await Promise.all(Array.from({ length: beside }, async () => { for (let next = left.shift(); next; next = left.shift()) out[next[1]] = await does(next[0]) }))
  return out
}

export interface Net { talks: number; often: number; /** Why, and each such talk to be read. */ wrong: Map<string, string[]>; noted: Map<string, string[]>; needless: string[]; clear: number }
/** [many] talks in [tongue]: what broke a law of those that people have every day, what did of the twisted ones, and what was asked for nothing of the everyday ones. */
export async function net(tongue: Tongue, many: number, seed = 1): Promise<Net> {
  const pick = dice(seed), ran = await each(Array.from({ length: many }, (_, n) => makes(n, tongue, pick)), 60, runs), wrong: Net['wrong'] = new Map(), noted: Net['noted'] = new Map()
  for (const one of ran) { const why = broken(one), to = isOften(one.made) && why !== ASKS_WRONG ? wrong : noted; if (why) to.set(why, [...to.get(why) ?? [], shown(one)]) }
  const often = ran.filter(({ made }) => isOften(made)), clear = often.filter((one) => isAskedForNothing(one) !== undefined)
  return { talks: many, often: often.length, wrong, noted, clear: clear.length, needless: clear.filter(isAskedForNothing).map(shown) }
}
/** Each kind with how many there are of it, and the first [most] of them. */
export const told = (kinds: Map<string, string[]>, most: number): string => [...kinds].sort().map(([why, all]) => [`${all.length} x ${why}`, ...all.slice(0, most)].join('\n\n')).join('\n\n')
