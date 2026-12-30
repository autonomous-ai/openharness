// LIVE is a desk phone for agents (docs/live-talk.md): its rules where both ends are real, the Pro's firmware and the computer's cable code on one wire
// (real_cable.ts). A day by chance that goes from line to line is in real_cable.spec.ts. Run by real_cable.sh.
import { it, vi } from 'vitest'

import type { ChiefLine } from '../../../../cli/src/chief/types.js'
import { Broken, World } from './real_cable.js'

const LISTENS = 'listens mic talk', SPEAKS = 'speaks talk', THINKS = 'thinks talk', RESTS = 'rests'
const shows = ({ screen }: World): string => [screen.light, screen.mic && 'mic', screen.talk && 'talk'].filter(Boolean).join(' ')
const all = <T>(world: World, of: (line: ChiefLine) => T | undefined): T[] => world.lines.flatMap((line) => of(line) ?? [])
const heard = (world: World) => all(world, (line) => 'heard' in line && line.heard.text ? line.heard : undefined)
const overs = (world: World): string => all(world, (line) => 'over' in line ? line.over : undefined).join()
const touches = (world: World): string => all(world, (line) => 'touch' in line && 'to' in line ? `${line.touch} ${line.to}` : undefined).join()
const went = (world: World): string[][] => heard(world).map(({ to, text }) => [to ?? 'Chief', text.replace(/\.$/, '')])

function same(what: string, is: unknown, should: unknown): void { if (JSON.stringify(is) !== JSON.stringify(should)) throw new Broken(`${what}: ${JSON.stringify(is)}, and should: ${JSON.stringify(should)}`) }
async function until(world: World, what: string, most: number, when: string): Promise<number> {
  const from = world.t
  while (shows(world) !== what) {
    if (world.t - from > most) throw new Broken(`${when} it ${shows(world)}, and in ${most} ms never: ${what}`)
    await world.run(10)
  }
  return world.t - from
}
async function has(world: World, notes: number, most = 6_000): Promise<void> {
  for (const from = world.t; heard(world).length < notes;) {
    if (world.t - from > most) throw new Broken(`Chief's process has ${heard(world).length} of ${notes} after ${most} ms`)
    await world.run(10)
  }
}
/** They go to LIVE, from the light. */
async function live(world: World): Promise<void> {
  if (world.screen.page === 'live') return
  world.swipe(true); await world.run(600)
  if (world.screen.page !== 'live') throw new Broken(`a swipe to LIVE brought ${world.screen.page}`)
}
function at(world: World, id: string): { x: number; y: number } {
  const tile = world.of('follow').find((one) => one.id === id)
  if (!tile) throw new Broken(`no tile of ${id}: ${JSON.stringify(world.of('follow'))}`)
  return tile
}
function press(world: World, id: string): void { const { x, y } = at(world, id); world.tap(x, y) }
/** They press its tile, and it listens. */
async function picksUp(world: World, id: string): Promise<void> {
  press(world, id); await until(world, LISTENS, 700, `a press on ${id}`)
  same('the line', world.screen.line, id)
  await world.run(300)
}
/** They say it on the line of [id], which is open, and press once more. Just that is told as said to it. The note it is. */
async function says(world: World, id: string, count = 3): Promise<string> {
  const had = heard(world).length, { ms, text } = world.speak(count)
  await world.run(ms + 100); press(world, id); await has(world, had + 1)
  same('what they said', went(world).slice(had), [[id, text]])
  if (world.screen.mic) throw new Broken('the microphone is open behind the second press')
  return heard(world).at(-1)!.id
}
/** Its agent has their words. */
async function takes(world: World, id: string, note: string): Promise<void> {
  world.desk.sent(undefined, id); world.desk.end(undefined, note)
  await until(world, RESTS, 700, 'its agent has them')
}
/** Nothing opens the microphone, for so long. */
async function staysShut(world: World, ms: number): Promise<void> {
  for (const end = world.t + ms; world.t < end; await world.run(50)) if (world.screen.mic || world.screen.talk) throw new Broken(`with no press it ${shows(world)}`)
}
function say(world: World, clip: number, id: string, more: Parameters<World['say']>[2] = {}): void {
  if (!world.say(clip, 'It is done, and it is green now.', { to: id, ...more })) throw new Broken(`clip ${clip} is refused`)
}
async function speaks(world: World, clip: number, id: string): Promise<void> {
  say(world, clip, id)
  await until(world, SPEAKS, 2_800, `${id} speaks`)
  same('the line', world.screen.line, id)
}
const said = (world: World): string => all(world, (line) => 'said' in line ? `${line.said.id} ${line.said.ok ? 'heard' : 'cut'}` : undefined).join()

const { env } = process
function flow(name: string, run: (world: World) => Promise<void>, kind: ConstructorParameters<typeof World>[1] = {}): void {
  it(name, async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
    const world = new World(1, kind)
    try {
      world.plug(true); world.start(); await world.run(4_000)
      await run(world)
    } catch (error) {
      console.log(`${name}\n${error instanceof Error ? error.message : String(error)}, at ${(world.t / 1000).toFixed(2)}\n${world.log.slice(-Number(env.LINES ?? 60)).join('\n')}`)
      throw error
    } finally {
      world.stop()
      vi.useRealTimers()
    }
  })
}

flow('three turns with one agent, each from a press to the next: they go to it alone, it answers on its line, and no microphone opens by itself', async (world) => {
  await live(world)
  for (let turn = 1; turn <= 3; turn++) {
    await picksUp(world, 'a2')
    await takes(world, 'a2', await says(world, 'a2'))
    await world.run(1_200)
    await speaks(world, turn, 'a2')
    await until(world, RESTS, 6_000, 'it has spoken')
    await staysShut(world, 3_000)
  }
  same('touches', touches(world), 'talk a2,talk a2,talk a2')
  same('the pane', world.focused, ['a2', 'a2', 'a2'])
  same('what was heard of it', said(world), '1 heard,2 heard,3 heard')
  same('whom else', world.atAgents, [])
})

for (const isLoud of [false, true]) flow(`they stop and think for twenty seconds in the middle${isLoud ? ', in a loud office' : ''}: nothing but their press ends it, and it goes whole`, async (world) => {
  await live(world)
  await picksUp(world, 'a2')
  const parts: string[] = []
  for (const pause of [2_500, 20_000, 7_000]) {
    const { ms, text } = world.speak(4); parts.push(text)
    await world.run(ms)
    for (const end = world.t + pause; world.t < end; await world.run(50)) if (shows(world) !== LISTENS) throw new Broken(`they think, and it ${shows(world)}`)
  }
  same('told before their press', went(world), [])
  press(world, 'a2'); await has(world, 1)
  same('what they said', went(world), [['a2', parts.join(' ')]])
}, { isLoud })

for (const slow of [undefined, 5_000]) flow(`the next tile while they still speak${slow ? ', and the recognizer takes 5 s' : ''}: each agent has its own words, and nobody the other's`, async (world) => {
  world.slowMs = slow
  await live(world)
  await picksUp(world, 'a1')
  const first = world.speak(5)
  await world.run(first.ms + 60)
  press(world, 'a3'); await until(world, LISTENS, 900, 'the next tile'); await world.run(400)
  same('the line', world.screen.line, 'a3')
  const second = world.speak(3)
  await world.run(second.ms + 60); press(world, 'a3'); await has(world, 2, 14_000)
  same('what each has', went(world), [['a1', first.text], ['a3', second.text]])
  same('touches', touches(world), 'talk a1,talk a3')
  // The first has its words, and answers: that is said after the turn of the second, and the second speaks too.
  const [one, two] = heard(world)
  world.desk.sent(undefined, 'a1'); world.desk.end(undefined, one!.id)
  await takes(world, 'a3', two!.id); await world.run(600)
  await speaks(world, 2, 'a3'); await until(world, RESTS, 6_000, 'it has spoken')
})

flow('a green tile thinks as they press it, its agent says what is new, and that is all; a press more, and they talk', async (world) => {
  await live(world)
  world.desk.news(['a3']); await world.run(400)
  same('green', world.screen.news, ['a3'])
  press(world, 'a3'); await until(world, THINKS, 700, 'a press on a green tile')
  await world.run(1_500)
  same('touches', [touches(world), world.focused], ['next a3', ['a3']])
  await speaks(world, 1, 'a3')
  world.desk.news([])
  await until(world, RESTS, 6_000, 'it has said it'); await staysShut(world, 3_000)
  same('green', world.screen.news, [])
  await picksUp(world, 'a3'); await says(world, 'a3')
  same('touches', touches(world), 'next a3,talk a3')
})

flow('a green tile whose agent says nothing after all is at rest again after ten seconds', async (world) => {
  await live(world)
  world.desk.news(['a3']); await world.run(400)
  press(world, 'a3'); await until(world, THINKS, 700, 'a press on a green tile')
  const ms = await until(world, RESTS, 11_500, 'nothing comes')
  if (ms < 9_000) throw new Broken(`it gave up after ${ms} ms`)
  await staysShut(world, 2_000)
})

flow('a press on the one that speaks stops it, and the microphone is open; what they say then is for it', async (world) => {
  await live(world)
  await speaks(world, 1, 'a2'); await world.run(600)
  press(world, 'a2'); await until(world, LISTENS, 700, 'a press as it speaks'); await world.run(300)
  same('what was heard of it', said(world), '1 cut')
  await says(world, 'a2')
  same('touches', touches(world), 'talk a2')
})

flow('two presses with nothing said between them: nothing goes to anybody, and nobody says a word', async (world) => {
  await live(world)
  await picksUp(world, 'a2'); await world.run(2_600)
  press(world, 'a2'); await until(world, RESTS, 2_500, 'the second press'); await staysShut(world, 5_000)
  same('what was told', [went(world), all(world, (line) => 'nothing' in line ? line : undefined)], [[], []])
})

flow('two quick taps on a tile are one', async (world) => {
  await live(world)
  const { x, y } = at(world, 'a2')
  world.tap(x, y); await world.run(220); world.tap(x, y); await world.run(900)
  same('after them', [shows(world), world.screen.line], [LISTENS, 'a2'])
})

flow('a stroke up throws away what they are saying', async (world) => {
  await live(world)
  await picksUp(world, 'a2')
  const { ms } = world.speak(4), { x, y } = at(world, 'a2')
  await world.run(ms + 60)
  world.stroke(x, y); await until(world, RESTS, 900, 'a stroke up'); await world.run(5_000)
  same('what was told', [went(world), overs(world)], [[], 'tap'])
})

flow('a microphone that they forgot shuts a minute after their last word, and what they had said goes', async (world) => {
  await live(world)
  await picksUp(world, 'a2')
  const { ms, text } = world.speak(4)
  await world.run(ms)
  const after = await until(world, THINKS, 66_000, 'nobody presses')
  if (after < 57_000) throw new Broken(`it shut after ${after} ms`)
  await has(world, 1)
  same('what they said', went(world), [['a2', text]])
  await takes(world, 'a2', heard(world)[0]!.id)
}, { isLoud: true })

for (const isPressed of [false, true]) flow(`they dictate, are silent for 25 s, and then colleagues talk beside the open microphone for three minutes: ${isPressed ? 'a press sends all of it' : 'with no press only what they dictated goes'}`, async (world) => {
  await live(world)
  await picksUp(world, 'a2')
  const texts: string[] = [], speak = async (count: number, pause: number): Promise<void> => { const { ms, text } = world.speak(count); texts.push(text); await world.run(ms + pause) }
  await speak(8, 25_000)
  world.level = 900
  for (let i = 0; i < 13; i++) await speak(5, 12_000)
  if (isPressed) press(world, 'a2'); else await until(world, THINKS, 66_000, 'they have gone')
  await has(world, 1, 9_000)
  same('what goes', went(world), [['a2', isPressed ? texts.join(' ') : texts[0]]])
})

for (const isLoud of [false, true]) flow(`one that nobody ever spoke into shuts too${isLoud ? ', in a loud office' : ''}, and nothing goes`, async (world) => {
  await live(world)
  await picksUp(world, 'a2')
  await until(world, RESTS, 66_000, 'nobody says a word'); await staysShut(world, 5_000)
  same('what was told', went(world), [])
  await picksUp(world, 'a2'); await says(world, 'a2')
}, { isLoud })

for (const screen of ['the light', 'the button']) flow(`they leave LIVE with words on their lips, by ${screen}: those go, and the microphone is shut`, async (world) => {
  await live(world)
  await picksUp(world, 'a1')
  const { ms, text } = world.speak(4)
  await world.run(ms + 60)
  if (screen === 'the light') world.swipe(false); else world.button = 'press'
  await has(world, 1)
  same('what they said', went(world), [['a1', text]])
  await takes(world, 'a1', heard(world)[0]!.id); await world.run(1_500)
  if (world.screen.talk || world.screen.mic || world.computer!.talks) throw new Broken(`they left, and it ${shows(world)}`)
  same('its answer on the light', world.say(1, 'It is done.', { to: 'a1' }), false)
  // The light is Chief's again.
  if (world.screen.page === 'live') throw new Broken('they are still on LIVE')
  world.tap(); await until(world, LISTENS, 700, 'a tap on the light')
  same('the line', world.screen.line, '')
})

flow('an agent speaks by itself on LIVE, one after the other and never into their words; Chief says nothing there', async (world) => {
  await live(world)
  same('Chief on LIVE', world.say(9, 'Got a minute?'), false)
  await speaks(world, 1, 'a2')
  same('another over it', world.say(2, 'I am done.', { to: 'a1' }), false)
  await until(world, RESTS, 6_000, 'it has spoken')
  await picksUp(world, 'a2')
  same('into their words', world.say(3, 'One thing more.', { to: 'a2' }), false)
  await takes(world, 'a2', await says(world, 'a2'))
  await speaks(world, 4, 'a2')
})

flow('what comes the moment that a turn is over is heard whole', async (world) => {
  await live(world)
  // As the brain does it: what is next is offered as soon as the last was heard.
  let left = 4
  world.hears = (line) => { if ('said' in line && left-- > 0) setImmediate(() => world.say(line.said.id + 1, 'And one thing more.', { to: 'a2' })) }
  await speaks(world, 1, 'a2')
  for (const from = world.t; said(world).split(',').length < 5;) { if (world.t - from > 40_000) throw new Broken(`heard: ${said(world)}`); await world.run(50) }
  same('what was heard of it', said(world), '1 heard,2 heard,3 heard,4 heard,5 heard')
  await until(world, RESTS, 2_000, 'it has said it all')
})

flow('a talk with Chief is on, and they go to LIVE and press a tile: that one is over, and the line is that agent\'s', async (world) => {
  world.tap(); await until(world, LISTENS, 700, 'a tap on the light'); await world.run(400)
  await live(world)
  await picksUp(world, 'a1')
  await says(world, 'a1')
  same('touches', touches(world), 'talk a1')
})

flow('three minutes in one go, with long breaths: one recording, whole, and nothing is cut', async (world) => {
  await live(world)
  await picksUp(world, 'a2')
  const texts: string[] = []
  for (let part = 0; part < 12; part++) {
    const { ms, text } = world.speak(30); texts.push(text)
    await world.run(ms + 5_000)
  }
  press(world, 'a2'); await has(world, 1, 9_000)
  same('what they said', went(world), [['a2', texts.join(' ')]])
})

for (const what of ['it listens', 'it thinks', 'it speaks']) flow(`Chief's process goes while ${what} on a line: a tile takes a note meanwhile, and is a line again after`, async (world) => {
  await live(world)
  if (what === 'it speaks') await speaks(world, 1, 'a2')
  else {
    await picksUp(world, 'a2')
    if (what === 'it thinks') { world.slowMs = 5_000; const { ms } = world.speak(3); await world.run(ms + 100); press(world, 'a2'); await world.run(700) }
  }
  world.loses(12_000); await world.run(1_500); world.slowMs = undefined
  if (world.screen.talk || world.screen.mic || world.computer!.talks) throw new Broken(`Chief is gone, and it ${shows(world)}`)
  press(world, 'a1'); await world.run(700)
  const { ms, text } = world.speak(3)
  await world.run(ms + 200); press(world, 'a1'); await world.run(4_000)
  same('the note', world.atAgents, [{ agentId: 'a1', text: `${text}.` }])
  await world.run(9_000)
  const had = heard(world).length
  await picksUp(world, 'a3'); await says(world, 'a3')
  same('after it', went(world).slice(had).map(([to]) => to), ['a3'])
})

for (const what of ['it listens', 'it thinks', 'it speaks']) for (const gone of [600, 3_500]) flow(`the cable is out for ${gone / 1_000} s while ${what} on a line: no talk is left on one side alone, and the next press is a line`, async (world) => {
  await live(world)
  if (what === 'it speaks') { await speaks(world, 1, 'a2'); await world.run(400) }
  else {
    await picksUp(world, 'a2')
    if (what === 'it thinks') { world.slowMs = 5_000; const { ms } = world.speak(3); await world.run(ms + 100); press(world, 'a2'); await world.run(400) }
  }
  world.plug(false); await world.run(gone); world.plug(true); await world.run(7_000); world.slowMs = undefined
  same('both ends', world.screen.talk, world.computer!.talks)
  await live(world)
  if (world.screen.talk) { press(world, 'a2'); await until(world, RESTS, 3_000, 'the line that was broken off') }
  const had = heard(world).length
  await picksUp(world, 'a3'); await says(world, 'a3')
  same('after it', went(world).slice(had).map(([to]) => to), ['a3'])
})

flow('which screen they are on is told at each greeting and each time they go elsewhere', async (world) => {
  const screens = (): string => all(world, (line) => 'screen' in line ? line.screen : undefined).join()
  same('at the greeting', screens(), 'light')
  await live(world); await world.run(200)
  world.swipe(false); await world.run(700); world.swipe(false); await world.run(700)
  same('as they go', screens(), 'light,live,light,decisions')
  world.loses(1_000); await world.run(4_000)
  same('as Chief is there again', screens(), 'light,live,light,decisions,decisions')
})
