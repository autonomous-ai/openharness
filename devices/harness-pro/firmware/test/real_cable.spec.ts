// The rules of a talk (docs/chief.md) where both ends are real, and then a day by chance. Run by real_cable.sh.
import { expect, it, vi } from 'vitest'

import type { ChiefLine, ChiefRow } from '../../../../cli/src/chief/types.js'
import { Broken, World } from './real_cable.js'

const { env } = process
const SEED = Number(env.SEED ?? 1), MINUTES = Number(env.MINUTES ?? 4)
const LISTENS = 'listens mic talk', SPEAKS = 'speaks talk', THINKS = 'thinks talk', RESTS = 'rests'
const ROWS = Array.from({ length: 9 }, (_, i): ChiefRow => ({ id: `d${i + 7}-abc`, topic: `Topic ${i + 1}`, agent: `Agent ${i + 1}`, since: 1_700_000_000 }))

const shows = ({ screen }: World): string => [screen.light, screen.mic && 'mic', screen.talk && 'talk'].filter(Boolean).join(' ')
const all = <T>(world: World, of: (line: ChiefLine) => T | undefined): T[] => world.lines.flatMap((line) => of(line) ?? [])
const heard = (world: World): Array<{ id: string; text: string; to?: string }> => all(world, (line) => 'heard' in line ? line.heard : undefined)
const overs = (world: World): string => all(world, (line) => 'over' in line ? line.over : undefined).join()

function is(world: World, what: string, when: string): void { if (shows(world) !== what) throw new Broken(`${when} it ${shows(world)}, and should: ${what}`) }
async function until(world: World, what: string, most: number, when: string): Promise<number> {
  const from = world.t
  while (shows(world) !== what) {
    if (world.t - from > most) throw new Broken(`${when} it ${shows(world)}, and in ${most} ms never: ${what}`)
    await world.run(10)
  }
  return world.t - from
}
async function stays(world: World, what: string, ms: number, when: string): Promise<void> { for (const end = world.t + ms; world.t < end; await world.run(10)) is(world, what, when) }
async function begins(world: World): Promise<void> { world.tap(); await until(world, LISTENS, 500, 'a tap'); await world.run(700) }
/** They say something, and Chief hears just that. The note it is. */
async function says(world: World, count = 3): Promise<string> {
  const had = heard(world).length, { ms, text } = world.speak(count)
  await world.run(ms)
  for (const from = world.t; heard(world).length === had && world.t - from < 4_000;) await world.run(10)
  const got = heard(world).slice(had).map((one) => one.text.replace(/\.$/, '')).join(' | ')
  if (got !== text) throw new Broken(`they said "${text}", and Chief heard "${got}"`)
  return heard(world).at(-1)!.id
}
function say(world: World, id: number, text: string, more: Parameters<World['say']>[2] = {}): void { if (!world.say(id, text, more)) throw new Broken(`clip ${id} is refused`) }

/** One flow: from a Pro that is plugged in and rests, unless it begins with nothing there. */
function flow(name: string, run: (world: World) => Promise<void>, isBare = false): void {
  it(name, () => played(1, {}, async (world) => {
    if (!isBare) { world.plug(true); world.start(); await world.run(4_000) }
    await run(world)
  }))
}
async function played(seed: number, kind: ConstructorParameters<typeof World>[1], run: (world: World) => Promise<void>): Promise<void> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
  const world = new World(seed, kind)
  try { await run(world) } catch (error) {
    console.log(`${error instanceof Error ? error.message : String(error)}, at ${(world.t / 1000).toFixed(2)}\n${world.log.slice(-Number(env.LINES ?? 70)).join('\n')}`)
    throw error
  } finally {
    world.stop()
    vi.useRealTimers()
  }
}

// ── what Chief does with the decisions ────────────────────────────────────────────────────────────────────────────

flow('the mode and the picks: a tap goes to the next, by its name, the list follows, and in Ask no pick is left', async (world) => {
  const [video, price] = ROWS as [ChiefRow, ChiefRow], picked = [{ ...video, pick: 'The new one' }, price]
  const glass = (): string[] => world.screen.runs.flatMap(({ text }) => text ?? [])
  const has = (when: string, ...words: string[]): void => { for (const word of words) if (!glass().includes(word)) throw new Broken(`${when} the glass has no "${word}": ${glass().join(' | ')}`) }
  const went = (): string => all(world, (line) => 'mode' in line ? line.mode : undefined).join()
  world.desk.list(picked, 'advice')
  world.swipe(false)
  await world.run(800)
  has('at first', 'Decisions', 'Advice', video.topic, video.agent, 'The new one', price.topic)
  world.tap(690, 20, 80)
  await world.run(300)
  has('after a tap', 'Auto', 'The new one')
  world.desk.list([...picked, ROWS[2]!], 'advice')   // it was on its way
  await world.run(400)
  has('with an older list', 'Auto', ROWS[2]!.topic)
  world.desk.list(picked, 'auto')
  await world.run(400)
  world.tap(690, 20, 80)
  await world.run(300)
  has('after another', 'Ask', video.agent)
  if (glass().includes('The new one')) throw new Broken('a pick in Ask')
  if (went() !== 'auto,ask') throw new Broken(`Chief heard of ${went()}`)
  world.desk.list([video, price], 'ask')
  await world.run(400)
  has('with his list', 'Ask', video.topic)
})

// ── a tap ─────────────────────────────────────────────────────────────────────────────────────────────────────────

for (const early of [100, 900, 2_000]) flow(`a tap ${early} ms after the light is up, before any computer is there: the talk begins with Chief`, async (world) => {
  await world.run(early)
  world.tap()
  await world.run(3_000)
  is(world, RESTS, 'with no computer')
  world.plug(true); world.start()
  await until(world, LISTENS, 1_500, 'once Chief is there')
  await world.run(500)
  await says(world)
}, true)

// Harness is away for 4 s here, and Chief for 1.5 s more. Until the next Harness speaks the light looks as ever.
for (const at of [200, 2_000, 3_900, 4_020, 5_000, 5_450]) flow(`a tap ${at} ms after Harness ended: the talk is there with the next Chief`, async (world) => {
  world.restart(4_000, 1_500)
  await world.run(at)
  world.tap(360, 354, 60)
  await world.run(6_400 - at)
  is(world, LISTENS, 'with the next Chief')
  await says(world)
})

for (const apart of [170, 400, 690]) {
  const twice = async (world: World): Promise<void> => { world.tap(360, 354, 80); await world.run(apart); world.tap(360, 354, 80); await world.run(700) }
  flow(`two taps ${apart} ms apart begin one talk`, async (world) => {
    await twice(world)
    is(world, LISTENS, 'after the two')
    await says(world)
  })
  flow(`two taps ${apart} ms apart stop him once, and he listens`, async (world) => {
    say(world, 1, 'A long sentence that goes on for some seconds, so that they can stop him in the middle.')
    await until(world, SPEAKS, 1_500, 'he begins'); await world.run(600)
    await twice(world)
    is(world, LISTENS, 'after the two')
  })
  flow(`two taps ${apart} ms apart end what they say once, and it is answered`, async (world) => {
    await begins(world)
    const { ms, text } = world.speak(3)
    await world.run(ms + 60)
    await twice(world)
    await world.run(1_000)
    is(world, THINKS, 'after the two')
    if (heard(world).map((one) => one.text.replace(/\.$/, '')).join() !== text) throw new Broken(`Chief heard ${JSON.stringify(heard(world))}`)
    say(world, 1, 'Done, and the page is out there now.', { answers: heard(world)[0]!.id })
    await until(world, SPEAKS, 1_500, 'his answer')
  })
}

for (const after of [60, 300, 600]) flow(`a tap ${after} ms after his last word is none: it listens`, async (world) => {
  say(world, 1, 'Shall I send it?')
  await until(world, SPEAKS, 1_500, 'he begins')
  while (world.screen.light === 'speaks') await world.run(10)
  await world.run(after)
  world.tap(360, 354, 60)
  await world.run(500)
  await stays(world, LISTENS, 1_000, 'a tap that meant his word')
  await says(world)
})

flow('a tap 200 ms after his goodbye is none, and one a second later begins a talk', async (world) => {
  say(world, 1, 'That was all. Bye.', { ends: true })
  await until(world, SPEAKS, 1_500, 'he begins'); await until(world, RESTS, 4_000, 'after it')
  await world.run(200); world.tap(360, 354, 60)
  await stays(world, RESTS, 800, 'a tap that meant him')
  await begins(world)
})

flow('a tap half a second after a pause had shut it means only that, and the answer comes', async (world) => {
  await begins(world)
  const note = await says(world)
  await until(world, THINKS, 3_000, 'after their words'); await world.run(400)
  world.tap()
  await stays(world, THINKS, 700, 'a tap within the second')
  say(world, 1, 'Sent to them.', { answers: note, ends: true })
  await until(world, SPEAKS, 1_500, 'his answer')
})

flow('a tap later, while it thinks, ends the talk, and what he says then is refused', async (world) => {
  await begins(world)
  const note = await says(world)
  await until(world, THINKS, 3_000, 'after their words'); await world.run(1_600)
  world.tap()
  await until(world, RESTS, 400, 'a tap while it thinks'); await world.run(300)
  if (world.say(1, 'Too late.', { answers: note })) throw new Broken('an answer to a talk that is over is taken')
  await stays(world, RESTS, 2_000, 'over')
})

for (const before of [400, 120, 40, 0, -40]) flow(`a row tapped ${before} ms before his goodbye ends: the talk goes on with it`, async (world) => {
  world.rows = ROWS.slice(0, 3); world.desk.list(world.rows)
  const text = 'Good, that is all for now, have a nice one.'
  await begins(world)
  say(world, 1, text, { answers: await says(world), ends: true })
  await until(world, SPEAKS, 1_500, 'his goodbye')
  const ends = world.t + text.length * 55
  world.swipe(false); await world.run(600)
  const row = world.of('decision')[1]!
  await world.run(ends - before - 60 - world.t)
  world.tap(row.x, row.y, 60)
  await world.run(700)
  if (all(world, (line) => 'touch' in line && line.touch === 'next' ? line.decision : undefined).join() !== row.id) throw new Broken('Chief is not asked for that row')
  say(world, 2, 'That one is about the page.', { about: row.id })
  await until(world, SPEAKS, 1_500, 'on that row')
  if (world.screen.lit !== row.id) throw new Broken('the row is not lit')
})

// ── who says what, and when it is over ────────────────────────────────────────────────────────────────────────────

flow('nothing said for 2.5 s, and something waits: he brings the first, and then it listens', async (world) => {
  world.rows = ROWS.slice(0, 3); world.desk.list(world.rows)
  await begins(world)
  await world.run(2_600)
  if (!all(world, (line) => 'nothing' in line ? line : undefined).length) throw new Broken('Chief is not told that nobody speaks')
  say(world, 1, 'The page is ready. Open it?', { about: world.rows[0]!.id })
  await until(world, SPEAKS, 1_500, 'he brings it'); await until(world, LISTENS, 3_000, 'after it')
  await says(world)
})

flow('he begins, it listens for twenty seconds, and with nobody there the talk is over', async (world) => {
  say(world, 1, 'Two things need you. Got a minute?')
  await until(world, SPEAKS, 1_500, 'he begins'); await until(world, LISTENS, 4_000, 'after it')
  const ms = await until(world, RESTS, 24_000, 'with nobody there')
  await world.run(500)
  if (ms < 19_000 || overs(world) !== 'silence') throw new Broken(`over by ${overs(world)} after ${ms} ms`)
})

flow('words that are not for him, three times: twenty seconds in all, and no more', async (world) => {
  await begins(world)
  const from = world.t
  for (let i = 0; i < 3; i++) {
    const note = await says(world)
    await until(world, THINKS, 3_000, 'after words')
    world.desk.end(false, note)
    await until(world, LISTENS, 700, 'nothing to say to it'); await world.run(700)
  }
  await until(world, RESTS, 24_000, 'with no more words')
  if (world.t - from > 23_000) throw new Broken(`it listened for ${world.t - from} ms`)
})

flow('an answer in pieces, the second three seconds late: it waits, and listens after the last alone', async (world) => {
  say(world, 1, 'Let me see.', { more: true })
  await until(world, SPEAKS, 1_500, 'the first piece'); await world.run(3_600)
  if (world.screen.mic) throw new Broken('it listens in the middle of his answer')
  say(world, 1, 'Three are done, one is stuck.')
  await until(world, SPEAKS, 1_500, 'the second piece'); await until(world, LISTENS, 4_000, 'after the last')
})

for (const level of [900, 300, 120]) flow(`a voice as low as ${level}, which the Pro's ear misses: its words reach him whole`, async (world) => {
  await begins(world)
  world.level = level
  await says(world, 6)
})

flow('a press of any length is a press: it begins the talk, stops him, and ends the talk, and none sets him quiet', async (world) => {
  const long = (): void => world.tap(360, 354, 1_500)
  long(); await until(world, LISTENS, 2_500, 'a long press'); await world.run(700)
  const answers = await says(world)
  await until(world, THINKS, 3_000, 'after their words')
  say(world, 1, 'A sentence of some length which they cut in its middle.', { answers })
  await until(world, SPEAKS, 2_800, 'his answer'); await world.run(300)
  long(); await until(world, LISTENS, 2_500, 'a long press while he speaks'); await world.run(800)
  long(); await until(world, RESTS, 2_500, 'a long press while he listens'); await world.run(800)
  if (world.log.some((line) => /"op":"(?:quiet|voice)"/.test(line))) throw new Broken('a touch set him quiet')
  say(world, 2, 'He may begin.')
  await until(world, SPEAKS, 1_500, 'and he does')
})

flow('he is to be quiet: he begins nothing, a tap works, and he may begin again once that is over', async (world) => {
  world.quiet = true; world.desk.quieted(); await world.run(800)
  if (world.say(1, 'Nobody asked.')) throw new Broken('quiet, he begins a talk')
  await world.run(800)
  await begins(world)
  await says(world)
  await until(world, THINKS, 3_000, 'after their words'); await world.run(1_300)
  world.tap(); await until(world, RESTS, 400, 'a tap while it thinks'); await world.run(800)
  world.quiet = false; world.desk.quieted()
  say(world, 2, 'Now he may begin.')
  await until(world, SPEAKS, 1_500, 'not quiet any more')
})

for (const what of ['his goodbye', 'what he says']) flow(`${what} is cut by a note to an agent: what they say there is for that one alone, and no talk is left`, async (world) => {
  say(world, 1, 'A sentence of some length which they cut in its middle.', what === 'his goodbye' ? { ends: true } : {})
  await until(world, SPEAKS, 2_800, 'he speaks')
  world.swipe(true); await world.run(500)
  const tile = world.of('follow')[0]!
  world.tap(tile.x, tile.y); await world.run(900)
  const { ms, text } = world.speak(4)
  await world.run(ms + 300)
  world.tap(tile.x, tile.y); await world.run(2_500)
  const [note, more] = heard(world)
  if (note?.to !== tile.id || note.text !== `${text}.` || more || world.atAgents.length) throw new Broken(`Chief heard ${JSON.stringify(heard(world))}, agents got ${JSON.stringify(world.atAgents)}`)
  world.desk.sent('s1', tile.id); world.desk.end(true, note.id); await world.run(600)
  if (world.screen.talk || world.screen.mic || world.computer!.talks) throw new Broken(`after their words it ${shows(world)}, and the computer ${world.computer!.talks ? 'has' : 'has no'} talk`)
})

// ── what breaks a talk ────────────────────────────────────────────────────────────────────────────────────────────

for (const what of ['it listens', 'he speaks', 'it thinks']) for (const gone of [600, 3_500]) flow(`the cable is out for ${gone / 1_000} s while ${what}: the talk goes on, without a word`, async (world) => {
  if (what === 'he speaks') { say(world, 1, 'A longer sentence which the cable cuts in the middle of it all.'); await until(world, SPEAKS, 1_500, 'he begins'); await world.run(700) } else await begins(world)
  if (what === 'it thinks') { await says(world); await until(world, THINKS, 3_000, 'after their words') }
  world.plug(false); await world.run(gone); world.plug(true)
  await until(world, LISTENS, 9_000, 'back')
  await says(world)
})

flow('the computer locks in the middle of a talk: the glass is dark, and after it a tap begins anew', async (world) => {
  await begins(world)
  world.lock(true); await world.run(700)
  if (!world.screen.dark || world.screen.mic) throw new Broken(`locked, it ${shows(world)} on a ${world.screen.dark ? 'dark' : 'lit'} glass`)
  await world.run(3_000); world.lock(false); await world.run(900)
  await begins(world)
  await says(world)
})

flow('his voice is refused in a talk: the light goes, and a tap works once he is back', async (world) => {
  await begins(world)
  world.desk.isOut('voice', true); await world.run(9_000)
  if (world.screen.page !== 'off') throw new Broken(`the light is not dim: ${world.screen.page}`)
  world.desk.isOut('voice', false); await world.run(1_500)
  await begins(world)
  await says(world)
})

flow('his process ends as he says why he is not there: nothing more is waited for, and a tap works once he is back', async (world) => {
  world.desk.isOut('voice', true); await world.run(1_000)
  world.tap()
  await until(world, SPEAKS, 2_500, 'a tap on the dim light')
  world.loses(3_000); await world.run(400)
  is(world, RESTS, 'with nobody there')
  world.desk.isOut('voice', false); await world.run(3_500)
  await begins(world)
  await says(world)
})

for (const what of ['a tap ends the talk', 'his voice is refused']) flow(`their words take four seconds to be made out, and meanwhile ${what}: no talk is left on the computer alone`, async (world) => {
  world.slowMs = 4_000
  await begins(world)
  await world.run(world.speak(4).ms)
  await until(world, THINKS, 3_000, 'after their words'); await world.run(1_300)
  if (what === 'a tap ends the talk') world.tap(); else world.desk.isOut('voice', true)
  await world.run(12_000)
  is(world, RESTS, 'the talk is over')
  if (world.computer!.talks) throw new Broken('the computer has a talk on')
})

// ── how long they are waited for ──────────────────────────────────────────────────────────────────────────────────

/** They say a sentence, with a [rest] of so many ms before its last three words. How long after its last word the microphone shut, and what Chief had of it. */
async function thinks(world: World, rest?: number): Promise<{ ms: number; got: string[]; text: string }> {
  const had = heard(world).length, first = world.speak(4)
  await world.run(first.ms)
  let { text } = first
  if (rest !== undefined) {
    await world.run(rest)
    const then = world.speak(3)
    text += ` ${then.text}`
    await world.run(then.ms)
  }
  const at = world.t - 60, isOpen = (): boolean => world.screen.mic
  while (isOpen() && world.t - at < 16_000) await world.run(10)
  const ms = world.t - at
  for (const from = world.t; world.t - from < 1_500 && heard(world).length === had;) await world.run(10)
  return { ms, text, got: heard(world).slice(had).map((one) => one.text.replace(/\.$/, '')) }
}
/** Their model takes them to be through with a whole sentence, which has seven words here, and not with the half of one. */
const knows = (world: World, count = 7): void => { world.reads = (text) => text.split(' ').length >= count ? 1 : 0 }
/** One flow in a full office, where the Pro hears others all the time. */
const loudly = (name: string, run: (world: World) => Promise<void>): void => { it(name, () => played(1, { isLoud: true }, async (world) => { world.plug(true); world.start(); await world.run(4_000); await run(world) })) }
const wasOne = ({ got, text }: Awaited<ReturnType<typeof thinks>>): void => { if (got.join(' | ') !== text) throw new Broken(`they said "${text}", and Chief heard "${got.join(' | ')}"`) }
const within = (ms: number, least: number, most: number): void => { if (ms < least || ms > most) throw new Broken(`its microphone shut ${ms} ms after their last word, and not within ${least} to ${most}`) }
/** The computer holds no microphone that is shut, nor one that hears them. */
function holdsNone(world: World): void {
  const lines = world.log.flatMap((line) => { const [at, what] = [Number(line.slice(0, 8)), line.slice(9)]; return /"hold":true|"t":"voice\.(?:begin|end|abort)"/.test(what) ? [{ at, what }] : [] })
  let isOpen = false, shutAt = 0
  for (const { at, what } of lines) {
    if (what.includes('voice.begin')) isOpen = true
    else if (what.includes('voice.')) { isOpen = false; shutAt = at }
    else if (!isOpen && at - shutAt > 0.05) throw new Broken(`held ${Math.round((at - shutAt) * 1_000)} ms after it was shut`)
  }
}

flow('a whole sentence: its microphone is open until Chief has what comes next, and no less than two seconds', async (world) => {
  await begins(world)
  const one = await thinks(world)
  wasOne(one); within(one.ms, 1_900, 2_200)
})

for (const rest of [700, 1_500, 2_000, 3_000, 3_600, 7_000, 11_500]) flow(`they stop for ${rest} ms in the middle of a sentence, to think: it is one all the same, and over two after its end`, async (world) => {
  knows(world)
  await begins(world)
  const one = await thinks(world, rest)
  wasOne(one); within(one.ms, 1_900, 2_200); holdsNone(world)
})

flow('they hum as they think, twice, and it takes them seven seconds: it is one sentence', async (world) => {
  knows(world)
  await begins(world)
  const first = world.speak(4)
  await world.run(first.ms + 1_600); await world.run(world.hum(400)); await world.run(2_400); await world.run(world.hum(300)); await world.run(2_300)
  const one = await thinks(world)
  wasOne({ ...one, text: `${first.text} ${one.text}` })
})

flow('they stop in the middle and say no more: they are waited for fourteen seconds, and what they had said is heard', async (world) => {
  world.reads = () => 0
  await begins(world)
  const one = await thinks(world)
  wasOne(one); within(one.ms, 13_900, 14_300); holdsNone(world)
})

for (const [what, chance, readMs] of [['never comes', undefined, 300], ['takes three seconds', 0, 3_000]] as const) flow(`a reading that ${what}: two and a half seconds, so two of thinking are no end`, async (world) => {
  world.reads = (text) => text.split(' ').length >= 7 ? 1 : chance
  world.readMs = readMs
  await begins(world)
  wasOne(await thinks(world, 2_000))
  const alone = await (async () => { await until(world, THINKS, 3_000, 'after words'); world.desk.end(true, heard(world).at(-1)!.id); await until(world, LISTENS, 700, 'nothing to say to it'); world.reads = () => chance; return thinks(world) })()
  wasOne(alone); within(alone.ms, 2_450, 2_800)
})

flow('a reading that is late for a whole sentence: over as soon as it is there', async (world) => {
  world.readMs = 1_900
  await begins(world)
  const one = await thinks(world)
  wasOne(one); within(one.ms, 2_200, 2_750)
})

flow('a reading that is wrong, sure of the half of a sentence: as it was before there was any', async (world) => {
  await begins(world)
  const one = await thinks(world, 2_000)
  if (one.got.length > 1) throw new Broken(`Chief heard "${one.got.join(' | ')}"`)
  within(one.ms, -2_000, 2_200)
})

flow('a tap while they are waited for: it is shut at once, what they said is heard, and nothing holds it open again', async (world) => {
  world.reads = () => 0
  await begins(world)
  const { ms, text } = world.speak(4)
  await world.run(ms + 1_800)
  is(world, LISTENS, 'while they think')
  world.tap()
  await until(world, THINKS, 400, 'a tap')
  await world.run(3_000)
  if (heard(world).map((one) => one.text.replace(/\.$/, '')).join(' | ') !== text) throw new Broken(`Chief heard ${JSON.stringify(heard(world))}`)
  holdsNone(world)
})

flow('every third of the frames that hold it open is damaged on its way: it stays open, and what they say after three seconds is still of that sentence', async (world) => {
  let n = 0
  world.damages = (frame) => frame.includes('"hold":true') && ++n % 3 === 0
  knows(world)
  await begins(world)
  wasOne(await thinks(world, 3_000))
  if (n < 9) throw new Broken(`held ${n} times`)
})

for (const rest of [undefined, 2_000, 3_000]) loudly(`in a full office ${rest ? `they stop for ${rest} ms in the middle of a sentence: it is one` : 'a whole sentence ends'}, and the Pro still knows whose voice is theirs`, async (world) => {
  knows(world, rest ? 7 : 4)
  await begins(world)
  for (let i = 0; i < 3; i++) {
    const one = await thinks(world, rest)
    wasOne(one); within(one.ms, 1_800, 3_800)
    await until(world, THINKS, 3_000, 'after words')
    world.desk.end(true, heard(world).at(-1)!.id)
    await until(world, LISTENS, 700, 'nothing to say to it'); await world.run(500)
  }
  holdsNone(world)
})

flow('somebody beside them talks on as they are done, as near as they, and nothing of it is made out: over within three seconds and a half', async (world) => {
  await begins(world)
  const { ms, text } = world.speak(4)
  await world.run(ms)
  world.hum(9_000)
  const from = world.t
  while (world.screen.mic && world.t - from < 9_000) await world.run(10)
  within(world.t - from, 900, 3_600)
  await world.run(1_500)
  if (heard(world)[0]?.text.replace(/\.$/, '') !== text) throw new Broken(`Chief heard ${JSON.stringify(heard(world))}`)
})

flow('somebody beside them says something in their pause: it is in what Chief hears, and they are waited for from there', async (world) => {
  knows(world, 9)
  await begins(world)
  const first = world.speak(4)
  await world.run(first.ms + 1_500)
  world.level = 3_000
  const other = world.speak(2)
  await world.run(other.ms + 2_500)
  world.level = 4_000
  const one = await thinks(world)
  wasOne({ ...one, text: `${first.text} ${other.text} ${one.text}` })
})

it.each([['quiet', {}], ['full', { isLoud: true }]] as const)('thirty sentences by chance in an office that is %s: with as much thinking in them as three seconds and a half, none is cut in two', (office, kind) => played(SEED + 40, kind, async (world) => {
  world.plug(true); world.start()
  await world.run(4_000)
  world.tap(); await until(world, LISTENS, 500, 'a tap'); await world.run(700)
  const ends: number[] = [], cut: string[] = []
  for (let i = 0; i < 30; i++) {
    world.readMs = world.int(150, 700)
    const had = heard(world).length, rests = Array.from({ length: world.int(0, 2) }, () => world.int(200, 3_500)), wants = 3 * (rests.length + 1)
    world.reads = (text) => text.split(' ').length >= wants ? 0.9 + world.r() / 10 : world.r() / 10
    let text = ''
    for (const rest of [0, ...rests]) {
      await world.run(rest)
      const part = world.speak(3)
      text += ` ${part.text}`
      await world.run(part.ms)
    }
    const at = world.t - 60
    for (; world.screen.mic && world.t - at < 9_000;) await world.run(10)
    ends.push(world.t - at)
    for (const from = world.t; heard(world).length === had && world.t - from < 3_000;) await world.run(10)
    const got = heard(world).slice(had).map((one) => one.text.replace(/\.$/, '')).join(' | ')
    if (got !== text.trim()) cut.push(`"${text.trim()}" rests ${rests.join()}: "${got}"`)
    await until(world, THINKS, 3_000, 'after words')
    world.desk.end(true, heard(world).at(-1)?.id)
    await until(world, LISTENS, 700, 'nothing to say to it'); await world.run(world.int(200, 900))
  }
  ends.sort((a, b) => a - b)
  console.log(`${office}: ${cut.length} of 30 cut, shut after ${ends[15]} ms in the middle, ${ends[26]} at the ninth of ten, ${ends.at(-1)} at most`)
  holdsNone(world)
  if (cut.length) throw new Broken(cut.join('\n'))
}))

// ── a day ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A Chief by chance: it answers most of what it hears, now at once and now late, whole or in pieces. On Live an agent turns green, and says what it has for a press. */
function chance(world: World): void {
  let id = 1_000, asked = 0
  // It reads their pauses well or badly, soon or late, and now and then not at all.
  world.reads = () => { world.readMs = world.int(100, 2_500); return world.is(0.1) ? undefined : world.r() }
  /** What the green keys say, by its clip. */
  const clips = new Map<number, string>()
  const says = (more: { answers?: string; about?: string }): void => {
    const mine = ++id, isGoodbye = world.is(0.2)
    let left = world.is(0.35) ? world.int(1, 3) : 0
    const piece = (): void => {
      const isLast = left-- === 0, text = `${Array.from({ length: world.int(2, 14) }, () => 'word').join(' ')}.`
      if (world.say(mine, text, { ...more, ...(!isLast && { more: true as const }), ...(isLast && isGoodbye && { ends: true as const }) }) && !isLast)
        world.later(world.is(0.1) ? world.int(3_000, 8_000) : world.int(100, 1_800), piece)
    }
    piece()
  }
  const answers = (more: { answers?: string; about?: string }): void => {
    const mine = ++asked
    if (world.is(0.03)) return   // never
    world.works(world.is(0.15) ? world.int(3_000, 9_000) : world.int(150, 2_500), () => {
      if (mine !== asked && world.is(0.7)) return
      if (more.answers && world.is(0.15)) world.desk.end(world.is(0.5), more.answers); else says(more)
    })
  }
  world.hears = (line) => {
    if ('heard' in line && line.heard.to) {   // the agent has it, and mostly something for them later
      const { to } = line.heard
      world.works(world.int(100, 1_500), () => world.desk.sent(`s${++id}`))
      if (world.is(0.7)) world.later(world.int(2_000, 30_000), () => { green = [...green.filter((one) => one !== to), to]; world.desk.news(green) })
    } else if ('said' in line && clips.has(line.said.id)) {   // they have heard it, or it is green still
      const to = clips.get(line.said.id)!
      if (line.said.ok) green = green.filter((one) => one !== to)
      world.desk.news(green)
    } else if ('heard' in line) answers({ answers: line.heard.id })
    else if ('perhaps' in line && world.is(0.6)) answers({ answers: line.perhaps.id })
    else if ('touch' in line && 'to' in line) {
      const { to } = line
      if (line.touch === 'next') world.works(world.int(50, 1_500), () => { const mine = ++id; clips.set(mine, to); if (!world.say(mine, `${'word '.repeat(world.int(2, 14))}now.`, { to, ends: true })) clips.delete(mine) })
    }
    else if ('touch' in line && line.touch === 'next' && 'decision' in line) answers({ about: line.decision })
    else if ('nothing' in line) { if (world.rows.length) answers({ about: world.rows[0]!.id }); else world.later(100, () => world.desk.end()) }
  }
  begin = () => { if (world.rows.length) says({ about: world.rows[0]!.id }) }
}
let begin = (): void => {}
let green: string[] = []

/** On every other day they are on Live for most of it, and go from key to key. */
const AT_DESK = SEED % 2 === 1

/** What they do next, and what happens to them. */
function next(world: World): number {
  const { screen: s } = world
  let what = world.r()
  if (!world.isPlugged || !world.isUp) return 500
  if (s.dark) { if (what < 0.1) world.tap(); return world.int(500, 3_000) }
  const at = s.page === 'decisions' ? world.one(world.of('decision')) : s.page === 'live' ? world.one(world.of('follow').filter(({ id }) => !s.line || id === s.line || world.is(0.3))) : undefined
  const twice = (x?: number, y?: number): void => { world.tap(x, y); if (world.is(0.25)) world.later(world.int(170, 690), () => world.tap(x, y)) }
  if (s.mic && !world.isSpeaking && what < 0.7) {
    world.level = world.is(0.7) ? 4_000 : world.one([900, 300, 150])!
    const { ms } = world.speak(world.int(1, 9), 0.15)
    if (world.is(0.12)) world.later(world.int(100, ms), () => world.tap(at?.x, at?.y))
    return ms + world.int(200, 4_000)
  }
  if (at && what < 0.6) { world.count(s.page === 'live' ? 'tiles' : 'rows'); twice(at.x, at.y); return world.int(1_200, 5_000) }
  if (s.page === 'live' && what < 0.7) { green = ['a1', 'a2', 'a3'].filter(() => world.is(0.4)); world.desk.news(green); return world.int(300, 2_000) }
  if (!world.isLight && (s.page !== 'live' || !AT_DESK || what > 0.97)) { if (what < 0.7) world.button = 'press'; else world.swipe(s.page === 'decisions'); return world.int(400, 2_500) }
  if (s.page === 'live') what = 0.78 + what * 0.14   // only what happens to them
  if (what < 0.45) { world.count('taps'); twice() }
  else if (what < 0.5) { world.count('long presses'); world.tap(360, 354, world.int(600, 2_200)) }
  else if (what < 0.62) world.swipe(AT_DESK || world.is(0.5))
  else if (what < 0.7) begin()
  else if (what < 0.78) { world.rows = ROWS.filter(() => world.is(0.4)); world.desk.list(world.rows) }
  else if (what < 0.8) { world.count('locks'); world.lock(true); world.later(world.int(2_000, 20_000), () => world.lock(false)) }
  else if (what < 0.825) { world.count('restarts'); world.restart(world.int(1_500, 14_000), world.is(0.5) ? world.int(300, 9_000) : 0) }
  else if (what < 0.845 && world.isThere) { world.count('Chief gone'); world.loses(world.int(500, 20_000)) }
  else if (what < 0.86) { world.count('reboots'); world.reboot() }
  else if (what < 0.88) { world.count('cable out'); world.plug(false); world.later(world.int(300, 12_000), () => world.plug(true)) }
  else if (what < 0.9 && world.isThere) {
    world.count('voice refused')
    const { desk } = world
    desk.isOut('voice', true); world.later(world.int(1_000, 15_000), () => { if (world.desk === desk) desk.isOut('voice', false) })
  } else if (what < 0.92) world.desk.volume(world.int(1, 10))
  return world.is(0.12) ? world.int(6_000, 26_000) : world.int(200, 3_000)
}

/** All of it rests, and then a plain talk works. */
async function rests(world: World): Promise<void> {
  world.mayHurt = false
  for (let i = 0; i < 9 && (i < 1 || world.screen.dark || !world.isPlugged || world.isLocked || !world.isUp || !world.isThere); i++) await world.run(3_000)
  world.button = 'press'; await world.run(100_000)
  if (!world.isLight) { world.button = 'press'; await world.run(700) }   // a talk that he began goes back to where they were
  is(world, RESTS, 'after a hundred seconds of nothing')
  if (world.taken.size) throw new Broken(`clips are taken, and nobody was told what came of them: ${[...world.taken].join(' ')}`)
  world.tap(); if (world.is(0.5)) world.later(world.int(170, 690), () => world.tap())
  await until(world, LISTENS, 700, 'a tap on the resting light'); await world.run(900)
  world.level = 4_000
  const { reads } = world
  world.reads = () => 1
  world.readMs = 300
  await says(world, 4)
  world.reads = reads
}

it(`a day by chance, seed ${SEED}`, () => played(SEED, { isLossy: SEED % 3 === 0, isLoud: SEED % 4 === 1 }, async (world) => {
  chance(world)
  world.plug(true); world.start()
  await world.run(4_000)
  while (world.t < MINUTES * 60_000) {
    world.mayHurt = true
    for (const end = world.t + world.int(120_000, 200_000); world.t < end;) await world.run(next(world))
    await rests(world)
  }
  // Whose words went where: what was said to the light is no agent's, and a note is nobody's but that agent's.
  const saidTo = (to?: string): string[] => all(world, (line) => 'heard' in line ? (line.heard.to === to ? line.heard.text : undefined) : 'perhaps' in line && to === undefined ? line.perhaps.text : undefined).join(' ').replaceAll('.', '').split(' ')
  const at = new Map([undefined, 'a1', 'a2', 'a3'].map((to) => [to ?? 'Chief', saidTo(to)]))
  for (const [n, whose] of world.into.entries()) {
    const word = world.words[n]!, got = [...at].filter(([, words]) => words.includes(word)).map(([who]) => who)
    if (whose !== undefined && at.has(whose) && got.some((who) => who !== whose)) throw new Broken(`${word} was said to ${whose}, and ${got.join()} has it`)
  }
  console.log(`seed ${SEED}: ${JSON.stringify(world.counts)}, ${heard(world).filter(({ to }) => !to).length} notes to Chief, ${heard(world).filter(({ to }) => to).length} notes to agents; apart at most: ${[...world.apart].map(([what, [ms]]) => `${what} ${ms} ms`).join(', ') || 'never'}`)
  expect(heard(world).length).toBeGreaterThan(0)
}))
