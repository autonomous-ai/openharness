/**
 * Like a phone call: a talk goes back and forth with nobody cut off, on the light and on LIVE, and once the person has said nothing for twenty seconds it is over, whatever else the room does.
 *
 * Two tables, with both ends real: the Pro's firmware (harness/realPro.ts) and the daemon, devices and Chief's process. What the recognizer, the model and the voice of others take is as measured on
 * real ones. A row for each thing that is said, as `ROW {…}`; what stands for a cut-off or a line that will not end is also red. `CALL_PART=2/8`: every eighth of them, `CALL_TABLE=A` or `B`: one table.
 *
 * A computer that stands still cuts people off by itself. A process of its own ticks every 10 ms: where it missed more than 150 ms, or the Pro's sound came that late, a row is void and is played again.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { said, StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'
import { RealPro, type Clip } from './harness/realPro.js'
import { isTheirs, ROOMS } from './harness/room.js'

const [PART, PARTS] = (process.env.CALL_PART ?? '1/1').split('/').map(Number) as [number, number], TABLE = process.env.CALL_TABLE ?? 'AB'
type Screen = 'light' | 'live'
type Tongue = 'en' | 'vi'
const SCREENS: Screen[] = ['light', 'live']

/** One turn each, sentence by sentence, that only tells something until its last: so many of the last are said. */
const TELLS: Record<Tongue, string[][]> = {
  en: [
    ['I looked at the harbor map this morning.', 'The pier is on the wrong side.', 'The lighthouse has no name yet.', 'The beach is drawn twice.', 'And the old bridge is missing.', 'How much of that is known?'],
    ['The shop page is better now.', 'The pictures load faster.', 'The prices are still in dollars.', 'Two of the buttons look alike.', 'The footer is gone on a phone.', 'What is new there?'],
  ],
  vi: [
    ['Sáng nay xem bản đồ cảng rồi.', 'Cầu tàu nằm sai bên.', 'Ngọn hải đăng chưa có tên.', 'Bãi biển bị vẽ hai lần.', 'Cây cầu cũ thì thiếu.', 'Mấy chỗ đó đã ai biết chưa?'],
    ['Trang cửa hàng đẹp hơn rồi.', 'Ảnh tải nhanh hơn.', 'Giá vẫn ghi bằng đô la.', 'Hai cái nút trông giống nhau.', 'Chân trang mất trên điện thoại.', 'Bên đó có gì mới?'],
  ],
}
/** The first is an order or a question, once of a few words and once of thirty: whoever has said much takes longer breaths. */
const ASKS: Record<Tongue, string[][]> = {
  en: [
    ['Is the ferry on the harbor map?', 'And who drew it?'],
    ['Tell me which of the pages about the harbor still show the old bridge and the wrong pier and the lighthouse with no name and the beach that somebody has drawn twice.', 'And which one is new?'],
  ],
  vi: [
    ['Trên bản đồ cảng có phà chưa?', 'Ai vẽ cái đó vậy?'],
    ['Nói cho biết trang nào về cảng vẫn còn cây cầu cũ và cầu tàu sai bên và ngọn hải đăng chưa có tên và bãi biển bị ai đó vẽ hai lần.', 'Còn trang nào mới?'],
  ],
}
/** And with their breaks in the middle: a breath, a word that they look for, one begun again. */
const MIDDLE: Record<Tongue, string[]> = {
  en: ['How many boats … came in … this morning?', 'What does the um … the red page … say about prices?', 'I mean the … the second one … with the you know … the lighthouse on it, is that new?', 'When does the … when does the ferry … leave on Sunday?'],
  vi: ['Có bao nhiêu tàu … vào cảng … sáng nay?', 'Cái trang màu đỏ ấy … ờ … nó ghi gì … về giá vậy?', 'Ý là cái … cái thứ hai … có ngọn hải đăng ấy, mới hả?', 'Chuyến phà … ờm … chủ nhật mấy giờ … thì chạy?'],
}
const SOFT: Record<Tongue, string[]> = { en: ['The red boat is painted and the green one still needs another coat of paint.', 'Where did the shop page put that long list of prices from last week?'], vi: ['Con tàu đỏ sơn xong rồi còn con tàu xanh thì cần thêm một lớp nữa.', 'Trang cửa hàng để cái danh sách giá dài của tuần trước ở đâu rồi?'] }
const PAUSES = [800, 1_200, 1_600, 1_800, 2_000, 2_500, 3_500, 5_000]
/** So long only in the middle: who looks for a word is left alone. */
const LONG = [7_000, 9_000]
type Where = 'tells' | 'asks' | 'middle'
/** How long a pause must not cut them off: behind what asks for something, behind what only tells it, and in the middle of a sentence. */
const HOLDS: Record<Screen, Record<Where, number>> = { light: { asks: 1_700, tells: 5_000, middle: 8_000 }, live: { asks: 2_300, tells: 5_000, middle: 8_000 } }
/** From so many words on they have a longer breath behind what asks for something, too. */
const MUCH = 25, MUCH_HOLDS = 2_500

const wordsOf = (text: string): string[] => text.toLowerCase().normalize('NFC').split(/[^\p{L}\p{N}]+/u).filter(Boolean)
/** Which of [said] are not in [got], in their number; and which are there more often than they were said. */
const compared = (said: string[], got: string[]): { lost: string[]; twice: string[] } => {
  const left = [...got], lost = said.filter((word) => { const at = left.indexOf(word); if (at >= 0) left.splice(at, 1); return at < 0 })
  return { lost, twice: left }
}

/** Each gap of more than 80 ms between two ticks, as `<when it ended> <ms>`. */
const GAPS = join(tmpdir(), `chief-call-gaps-${process.pid}`)
const TICKS = `const { appendFileSync } = require('node:fs'); let was = Date.now(); setInterval(() => { const now = Date.now(); if (now - was > 80) appendFileSync(process.argv[1], now + ' ' + (now - was) + '\\n'); was = now }, 10)`
const STILL_MS = 150, TRIES = 6
type Row = Record<string, unknown>

describe.skipIf(!REAL_CLAUDE || !process.env.PRO_SIM)('Like a phone call', () => {
  let world: ChiefWorld, pro: RealPro, harbor: string
  const wrong: string[] = []
  let ticks: ChildProcess
  beforeAll(async () => {
    ticks = spawn(process.execPath, ['-e', TICKS, GAPS], { stdio: 'ignore' })
    world = await ChiefWorld.start()
    const story = new StoryMind([], [{ when: /./, answer: (look) => [/[ăâđêôơưáàảãạấầẩẫậắằẳẵặéèẻẽẹếềểễệíìỉĩịóòỏõọốồổỗộớờởỡợúùủũụứừửữựýỳỷỹỵ]/i.test(said(look)) ? 'Chưa ai nói gì cả.' : 'Nobody has said yet.'] }])
    world.relay.mind = story.mind
    pro = await RealPro.open(world)
    harbor = await world.agent('harbor')
    await world.agent('docs')
    await pro.plug()
    await until('the light', () => pro.screen.page === 'chief' || null, 60_000, 50)
    await sleep(1_500)
    // Whoever sees them first of all is greeted: that is over before anything is measured.
    pro.tap()
    await until('it to listen', () => pro.screen.mic || null, 20_000, 10)
    await pro.says('Hello there.')
    await until('its first words to be over', () => (pro.heard.length > 0 && pro.screen.light !== 'speaks') || null, 40_000, 20)
    // As measured on the real ones, 30 December 2026: a last word is made out after 0.3 s, one word of the model's takes 0.35 s, its answer 1.6 s to the first word, a voice 0.35 s.
    world.backend.speechStream = { wordMs: 150, finalMs: 300 }
    const orders = [ASKS.en[1]![0]!, ASKS.vi[1]![0]!].map((one) => wordsOf(one).slice(0, 3).join(' '))
    world.relay.throughs = (words, silent) => {
      const isWhole = /[.?!]$/.test(words.trim())
      if (isWhole && !words.includes('?') && !orders.some((one) => wordsOf(words).join(' ').includes(one))) return { through: 0.02, telling: 0.95 }
      return isWhole || silent > 10 || (silent >= 3 && /[.?!] /.test(words)) ? 0.97 : 0.03
    }
    world.relay.throughMs = 350
    // A word that others say too is the person's where they are just saying it.
    world.relay.whom = (heard) => (isTheirs(heard) || (wordsOf(heard).length > 0 && wordsOf(heard).every((word) => wordsOf(world.backend.speech ?? '').includes(word))) ? 0.97 : 0.02)
    world.relay.whomMs = 350
    world.relay.pace = { firstMs: 1_600, lettersMs: 15 }
    world.relay.voice = { delayMs: 350, status: 200 }
  }, 240_000)
  afterAll(async () => { ticks?.kill(); rmSync(GAPS, { force: true }); await pro?.close(); await world?.close() })

  /** Off whatever talk is on, and to that screen, at rest. */
  const goes = async (screen: Screen): Promise<void> => {
    pro.sounds()
    pro.stops()
    const isLive = (): boolean => pro.screen.page === 'live'
    if (isLive() === (screen === 'live')) { pro.swipe(screen === 'live' ? 'right' : 'left'); await until('the other screen', () => isLive() !== (screen === 'live') || null, 6_000, 20); await sleep(700) }
    pro.swipe(screen === 'live' ? 'left' : 'right')
    await until(screen, () => isLive() === (screen === 'live') || null, 6_000, 20)
    await until('nothing to be on', () => (!pro.screen.talk && !pro.screen.mic && pro.screen.light !== 'speaks') || null, 45_000, 20)
    await sleep(700)
  }
  /** Its microphone is open for them, by one press where it is not. */
  const opens = async (screen: Screen): Promise<void> => {
    if (!pro.screen.mic) { if (screen === 'live') pro.tapOn('follow', harbor); else pro.tap() }
    await until('its microphone', () => pro.screen.mic || null, 30_000, 5)
    await sleep(250)
  }
  /** What reached somebody: the agent of the line, or Chief as a turn of theirs. */
  const reached = (screen: Screen): string[] => screen === 'live' ? world.allGiven(harbor)
    : readFileSync(join(world.folder, 'talk.jsonl'), 'utf8').split('\n').filter(Boolean).flatMap((line) => { const { heard } = JSON.parse(line) as { heard?: string }; return heard ? [heard] : [] })
  /** The voice of the agent or of Chief, what is still to be heard to its end too. */
  const clips = (): Clip[] => pro.voices()
  const settled = async (screen: Screen): Promise<void> => {
    let had = -1, since = Date.now()
    await until('all of it to have come', () => { const now = reached(screen).length + clips().length; if (now !== had || pro.screen.light !== 'rests' && !pro.screen.mic) { had = now; since = Date.now() } return Date.now() - since > 2_600 || null }, 40_000, 50)
  }
  /** The longest that this computer stood still since [from]. */
  const stood = (from: number): number => {
    let ticked: string[] = []
    try { ticked = readFileSync(GAPS, 'utf8').split('\n').filter(Boolean) } catch { /* None so far. */ }
    return Math.max(0, ...ticked.map((line) => line.split(' ').map(Number)).filter(([at]) => at! > from).map(([, ms]) => ms!), ...pro.late.filter(({ at }) => at > from).map(({ ms }) => ms))
  }
  /** Plays [cell] until nothing stood still meanwhile. What it gives is its row, and what is wrong with that. */
  const measured = async (cell: Row, play: () => Promise<{ row: Row; amiss?: string }>): Promise<void> => {
    for (let voids = 0; voids < TRIES; voids++) {
      const from = Date.now()
      let row: Row = {}, amiss: string | undefined
      try { ({ row, amiss } = await play()) } catch (error) { amiss = String(error).split('\n')[0] }
      const still = stood(from)
      if (still > STILL_MS) { console.log(`VOID ${JSON.stringify({ ...cell, still })}`); continue }
      console.log(`ROW ${JSON.stringify({ ...cell, ...row, voids, ...(amiss && { amiss }) })}`)
      if (amiss) { wrong.push(`${JSON.stringify(cell)}: ${amiss}`); failed(wrong.at(-1)!) }
      return
    }
    console.log(`ROW ${JSON.stringify({ ...cell, void: true })}`)
  }
  const failed = (what: string): void => { console.log(`---- ${what}\n${pro.log.slice(-Number(process.env.CALL_LOG ?? 46)).join('\n')}`) }

  /** `CALL_ONLY`: only the rows whose JSON has that. */
  const ONLY = process.env.CALL_ONLY ? new RegExp(process.env.CALL_ONLY) : undefined
  const mine = <T>(all: T[]): T[] => all.filter((one) => !ONLY || ONLY.test(JSON.stringify(one))).filter((_, i) => i % PARTS === PART - 1)

  // ── A: cut off, or not ────────────────────────────────────────────────────────────────────────────────────────
  interface Turn { screen: Screen; tongue: Tongue; where: Where; pause: number; parts: string[] }
  const turns: Turn[] = SCREENS.flatMap((screen) => (['en', 'vi'] as const).flatMap((tongue) => [...PAUSES, ...LONG].flatMap((pause, n) => [
    ...(LONG.includes(pause) ? [] : TELLS[tongue]).map((all, i): Turn => ({ screen, tongue, where: 'tells', pause, parts: all.slice(-(2 + (n + 2 * i) % 5)) })),
    ...(LONG.includes(pause) ? [] : ASKS[tongue]).map((parts): Turn => ({ screen, tongue, where: 'asks', pause, parts })),
    ...[0, 1].map((i): Turn => ({ screen, tongue, where: 'middle', pause, parts: MIDDLE[tongue][(n + 2 * i) % MIDDLE[tongue].length]!.split(' … ') })),
  ])))
  // Who trails off at the end of a sentence, or turns away: "and tell her that … it can wait".
  const soft = SCREENS.flatMap((screen) => [0.4, 0.25].flatMap((to) => (['silence', 'colleague'] as const).flatMap((room) => (['en', 'vi'] as const).map((tongue, i) => ({ screen, to, room, words: SOFT[tongue][Number(to === 0.25)]!, last: [2, 4, 6][(i + Number(to === 0.25) + Number(room === 'colleague')) % 3]! })))))
  it.skipIf(!TABLE.includes('A'))('no word is lost of what they say more softly at the end', async () => {
    for (const { screen, to, room, words, last } of mine(soft)) await measured({ table: 'S', screen, to, room, last }, async () => {
      await goes(screen)
      pro.sounds(ROOMS[room])
      await opens(screen)
      // How loud they are is learned from a turn before.
      const first = reached(screen).length
      await pro.says('Is the harbor map there?')
      await until('that to be heard', () => reached(screen).length > first || null, 25_000, 20)
      await settled(screen)
      await opens(screen)
      const had = reached(screen).length
      await pro.says(words, undefined, { last, to })
      await until('it to be heard', () => reached(screen).length > had || null, 25_000, 20)
      await settled(screen)
      const got = reached(screen).slice(had).join(' '), { lost, twice } = compared(wordsOf(words), wordsOf(got)), others = twice.length
      return { row: { lost: lost.length, others }, ...((lost.length > 0 || others > 0) && { amiss: `lost “${lost.join(' ')}”, ${others} of the room's, as “${got}”` }) }
    })
    expect(wrong.splice(0)).toEqual([])
  }, 3_600_000)

  it.skipIf(!TABLE.includes('A'))('nobody speaks into their words, and no word of theirs is lost, however long they think', async () => {
    for (const { screen, tongue, where, pause, parts } of mine(turns)) await measured({ table: 'A', screen, tongue, where, pause, parts: parts.length, words: wordsOf(parts[0]!).length }, async () => {
      await goes(screen)
      await opens(screen)
      const had = reached(screen).length, heard = clips().length, all = parts.join(' … '), from = Date.now()
      for (const [i] of parts.entries()) { if (i) await sleep(pause - 60); await pro.says(all, i) }
      const end = Date.now()
      await until('a voice behind that', () => clips().slice(heard).some(({ began }) => began > end) || null, 25_000, 10).catch(() => {})
      await settled(screen)
      const voices = clips().slice(heard), got = reached(screen).slice(had), { lost, twice } = compared(wordsOf(parts.join(' ')), wordsOf(got.join(' ')))
      const into = voices.filter(({ began }) => began > from && began < end).length, first = voices.find(({ began }) => began >= end), isHeld = pause <= (where === 'asks' && wordsOf(parts[0]!).length >= MUCH ? MUCH_HOLDS : HOLDS[screen][where])
      const isAmiss = (into > 0 || lost.length > 0) && isHeld || twice.length > 0 || (isHeld && got.length !== 1)
      return { row: { turns: got.length, into, lost: lost.length, twice: twice.length, wait: first ? first.began - end : null }, ...(isAmiss && { amiss: `${into} voices into it, lost “${lost.join(' ')}”, twice “${twice.join(' ')}”, as ${JSON.stringify(got)}` }) }
    })
    expect(wrong.splice(0)).toEqual([])
  }, 3_600_000)

  const alone = SCREENS.flatMap((screen) => (['en', 'vi'] as const).flatMap((tongue) => TELLS[tongue].map((all) => ({ screen, tongue, tells: all[0]! }))))
  it.skipIf(!TABLE.includes('A'))('whoever only tells something and leaves it there is answered some seconds later, and asked for nothing', async () => {
    for (const { screen, tongue, tells } of mine(alone)) await measured({ table: 'O', screen, tongue }, async () => {
      await goes(screen)
      await opens(screen)
      const had = reached(screen).length, heard = clips().length
      await pro.says(tells)
      const end = Date.now()
      await until('a voice behind that', () => clips().slice(heard).some(({ began }) => began > end) || null, 25_000, 10)
      await settled(screen)
      const got = reached(screen).slice(had), wait = clips().slice(heard).find(({ began }) => began > end)!.began - end, said = clips().slice(heard).map(({ text }) => text).join(' ')
      const { lost } = compared(wordsOf(tells), wordsOf(got.join(' '))), asks = said.includes('?')
      return { row: { turns: got.length, lost: lost.length, wait, asks }, ...((got.length !== 1 || lost.length > 0 || asks || wait > 9_000) && { amiss: `after ${wait} ms “${said}”, as ${JSON.stringify(got)}` }) }
    })
    expect(wrong.splice(0)).toEqual([])
  }, 1_200_000)

  // Twenty seconds behind the last voice of the other pass while they look for a word, and they go on [after] that.
  const passing = SCREENS.flatMap((screen) => [-1_500, 300, 1_000, 3_000].map((after) => ({ screen, after })))
  it.skipIf(!TABLE.includes('A'))('the twenty seconds pass in the middle of what they say, and cut nothing', async () => {
    for (const { screen, after } of mine(passing)) await measured({ table: 'T', screen, after }, async () => {
      await goes(screen)
      await opens(screen)
      const before = clips().length
      await pro.says('Is the harbor map there?')
      const asked = Date.now()
      await until('its answer', () => clips().slice(before).some(({ began }) => began > asked) || null, 25_000, 10)
      await settled(screen)
      const last = clips().at(-1)!.ended, had = reached(screen).length, heard = clips().length
      await sleep(last + 12_000 - Date.now())
      const from = Date.now()
      await pro.says('I mean the … red boat with the yellow sail.', 0)
      await sleep(last + 20_000 + after - Date.now())
      await pro.says('I mean the … red boat with the yellow sail.', 1)
      const end = Date.now()
      await until('a voice behind that', () => clips().slice(heard).some(({ began }) => began > end) || null, 25_000, 10).catch(() => {})
      await settled(screen)
      const got = reached(screen).slice(had).join(' '), { lost } = compared(wordsOf('I mean the red boat with the yellow sail.'), wordsOf(got)), into = clips().slice(heard).filter(({ began }) => began > from && began < end).length
      return { row: { lost: lost.length, into }, ...((lost.length > 0 || into > 0) && { amiss: `${into} voices into it, lost “${lost.join(' ')}”, as “${got}”` }) }
    })
    expect(wrong.splice(0)).toEqual([])
  }, 3_600_000)

  // ── B: it hangs up by itself, whatever the room does ──────────────────────────────────────────────────────────
  const rooms = Object.entries(ROOMS).flatMap(([id, room]) => SCREENS.flatMap((screen) => (['silent', 'talks'] as const).map((they) => ({ id, room, screen, they }))))

  it.skipIf(!TABLE.includes('B'))('twenty seconds after the last of theirs it is over in every room, and never while they talk', async () => {
    for (const { id, room, screen, they } of mine(rooms)) await measured({ table: 'B', screen, room: id, they }, async () => {
      await goes(screen)
      pro.sounds(room)
      await sleep(400)
      await opens(screen)
      const had = reached(screen).length, heard = clips().length
      if (they === 'silent') {
        await pro.says('How many boats came in this morning?')
        const end = Date.now()
        await until('its answer', () => clips().slice(heard).some(({ began }) => began > end) || null, 25_000, 10)
        await until('that to be over', () => (pro.screen.light !== 'speaks' && clips().slice(heard).every(({ began, ended }) => !began || ended > 0)) || null, 30_000, 5)
        // One that was offered and never begun was heard by nobody.
        const spoken = (): Clip[] => clips().filter(({ began }) => began > 0), answered = spoken().length, last = spoken().at(-1)!.ended
        await until('the talk to be over', () => !pro.screen.talk || null, 75_000, 5).catch(() => {})
        const over = pro.screen.talk ? null : Date.now() - last
        await sleep(1_500)
        const all = reached(screen).slice(had).join(' '), others = compared(wordsOf('How many boats came in this morning?'), wordsOf(all)).twice.length, more = spoken().length - answered
        const isAmiss = over === null || over < 19_500 || over > (id === 'desk' ? 26_500 : 22_500) || more > 0 || others > 0
        return { row: { over, wait: clips().slice(heard).find(({ began }) => began > end)!.began - end, voices: more, others }, ...(isAmiss && { amiss: `over after ${over} ms, ${more} voices more, ${others} words of the room's reached somebody: “${all}”` }) }
      }
      const from = Date.now(), all: string[] = []
      let over: number | null = null
      for (let n = 1; Date.now() - from < 90_000; n++) {
        const words = `Shelf ${n} goes up.`
        all.push(words)
        await pro.says(words)
        if (!pro.screen.talk) { over = Date.now() - from; break }
        await sleep(n % 3 ? 800 : 1_700)
      }
      const end = Date.now()
      // What an agent is told takes some seconds to be there.
      await until('the last of it to be there', () => wordsOf(reached(screen).slice(had).join(' ')).includes(String(all.length)) || null, 30_000, 50).catch(() => {})
      await settled(screen)
      const got = reached(screen).slice(had), { lost } = compared(wordsOf(all.join(' ')), wordsOf(got.join(' '))), into = clips().slice(heard).filter(({ began }) => began > from && began < end).length
      return { row: { over, lost: lost.length, of: wordsOf(all.join(' ')).length, turns: got.length, into }, ...((over !== null || lost.length > 0 || into > 0) && { amiss: `over ${over}, lost ${lost.length} words, ${into} voices into it` }) }
    })
    expect(wrong.splice(0)).toEqual([])
  }, 3_600_000)
})
