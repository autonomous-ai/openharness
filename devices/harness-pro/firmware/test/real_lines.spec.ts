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
/** They say it on the line of [id], which is open, and are through: it goes with no press, and the microphone never shuts. Just that is told as said to it. How long it took. */
async function goes(world: World, id: string, { ms, text }: { ms: number; text: string }): Promise<number> {
  const had = heard(world).length
  await world.run(ms)
  for (const from = world.t; heard(world).length === had; await world.run(10)) {
    if (shows(world) !== LISTENS || world.screen.line !== id) throw new Broken(`they pause on the line of ${id}, and it ${shows(world)}`)
    if (world.t - from > 9_000) throw new Broken('they are through, and nobody is told')
  }
  same('what they said', went(world).slice(had), [[id, text]])
  return heard(world).at(-1)!.ms ?? 0
}
const says = (world: World, id: string, count = 3): Promise<number> => goes(world, id, world.speak(count))
/** Its agent has what they said last. [renews]: it was theirs, and not somebody else's beside the Pro. */
function takes(world: World, id: string, renews = true): void {
  world.desk.sent(undefined, id); world.desk.end(renews || undefined, heard(world).at(-1)!.id)
}
/** The agent on whose line they are says something by itself, and the microphone is open again after it. */
async function answers(world: World, clip: number, id: string): Promise<void> {
  say(world, clip, id)
  await until(world, SPEAKS, 2_800, `${id} answers`)
  await until(world, LISTENS, 6_000, `${id} has spoken`)
  same('the line', world.screen.line, id)
}
/** They press the tile whose line is open, and not in the moment after its agent's last word: it is over. */
async function hangsUp(world: World, id: string): Promise<void> { await world.run(900); press(world, id); await until(world, RESTS, 900, `a press on the open line of ${id}`) }
/** Nothing opens the microphone, for so long. */
async function staysShut(world: World, ms: number): Promise<void> {
  for (const end = world.t + ms; world.t < end; await world.run(50)) if (world.screen.mic || world.screen.talk) throw new Broken(`with no press it ${shows(world)}`)
}
function say(world: World, clip: number, id: string, more: Parameters<World['say']>[2] = {}): void {
  if (!world.say(clip, 'It is done, and it is green now.', { to: id, ...more })) throw new Broken(`clip ${clip} is refused`)
}
/** With no line open nothing speaks by itself: its key is green, they press it, and it says what is new. */
async function speaks(world: World, clip: number, id: string): Promise<void> {
  world.desk.news([id]); await world.run(300)
  same('green', world.screen.news, [id])
  press(world, id); await until(world, THINKS, 700, `a press on ${id}, which is green`)
  world.desk.news([]); await world.run(100)
  say(world, clip, id)
  await until(world, SPEAKS, 2_800, `${id} speaks`)
  same('the line', world.screen.line, id)
}
const said = (world: World): string => all(world, (line) => 'said' in line ? `${line.said.id} ${line.said.ok ? 'heard' : 'cut'}` : undefined).join()
const spoken = (world: World): string => all(world, (line) => 'said' in line && line.said.ok ? line.said.id : undefined).join()
/** Nobody asked it: what it says is not heard, and the Pro goes on as it is. */
async function isMute(world: World, clip: number, id?: string): Promise<void> {
  const was = shows(world)
  world.say(clip, 'I am done.', id ? { to: id } : {})
  for (const end = world.t + 1_500; world.t < end; await world.run(50)) if (shows(world) !== was) throw new Broken(`${id ?? 'Chief'} says something, and it ${shows(world)}`)
}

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

// In an open office each answer waited for a colleague at another desk, until the line was over: nobody heard one (2026-12-31).
flow('a colleague far off talks on behind what they asked: its agent is heard all the same, and the line is over twenty seconds later', async (world) => {
  await live(world)
  await picksUp(world, 'a2')
  await says(world, 'a2', 4); takes(world, 'a2')
  world.level = 900
  let until_ = 0
  const colleague = async (ms: number): Promise<void> => { for (const end = world.t + ms; world.t < end; await world.run(50)) if (world.t >= until_) until_ = world.t + world.speak(4).ms + 200 }
  await colleague(4_000)
  say(world, 1, 'a2')
  for (const from = world.t; shows(world) !== SPEAKS; await colleague(50)) if (world.t - from > 2_800) throw new Broken(`its answer is not heard: it ${shows(world)}`)
  while (shows(world) === SPEAKS) await colleague(50)
  const from = world.t
  while (world.screen.talk && world.t - from < 40_000) {
    await colleague(50)
    for (const line of world.lines) if ('perhaps' in line && line.perhaps.late) world.desk.through(line.perhaps.id, { room: true })
    for (const { id, text } of heard(world).slice(1)) if (text) world.desk.end(undefined, id)
  }
  if (world.t - from < 19_000 || world.t - from > 23_000) throw new Broken(`the line was over ${world.t - from} ms after its last word`)
})

// The Pro takes a hold and an end only behind a word that it was told of: what they said low went after fifteen seconds, and the line was over (2026-12-31).
for (const [soft, room] of [[1_400, 0], [1_400, 500], [1_000, 400]] as const) flow(`they go on in a low voice (${soft}) ${room ? `beside a colleague far off who never stops (${room})` : 'in a quiet room'}: it goes within five seconds, and the line stays open`, async (world) => {
  await live(world)
  await picksUp(world, 'a2')
  await says(world, 'a2', 4); takes(world, 'a2')
  await world.run(1_500)
  world.level = soft
  const had = heard(world).length, { ms, text } = world.speak(5)
  await world.run(ms)
  const from = world.t
  world.level = room
  for (let until_ = 0; heard(world).length === had; await world.run(50)) {
    if (room && world.t >= until_) until_ = world.t + world.speak(4).ms + 200
    if (world.t - from > 5_000) throw new Broken('it does not go')
  }
  // What the colleague says right behind them may be in it (chief.md).
  if (!went(world)[had]![1]!.startsWith(text)) throw new Broken(`they said "${text}", and it got "${went(world)[had]![1]}"`)
  same('the line', world.screen.line, 'a2')
})

flow('a green tile whose agent says nothing after all is at rest again after ten seconds', async (world) => {
  await live(world)
  world.desk.news(['a3']); await world.run(400)
  press(world, 'a3'); await until(world, THINKS, 700, 'a press on a green tile')
  const ms = await until(world, RESTS, 11_500, 'nothing comes')
  if (ms < 9_000) throw new Broken(`it gave up after ${ms} ms`)
  await staysShut(world, 2_000)
})

for (const isLoud of [false, true]) flow(`three turns with one agent, and no press but the first${isLoud ? ', in a loud office' : ''}: each goes to it as they pause, it answers by itself, and the microphone is open after it`, async (world) => {
  await live(world)
  await picksUp(world, 'a2')
  for (let turn = 1; turn <= 3; turn++) {
    const ms = await says(world, 'a2')
    if (ms > 3_800) throw new Broken(`what was whole took ${ms} ms`)
    takes(world, 'a2'); await world.run(1_500)
    same('while it works', shows(world), LISTENS)
    await answers(world, turn, 'a2')
  }
  await hangsUp(world, 'a2'); await staysShut(world, 3_000)
  same('touches, and the end', [touches(world), overs(world)], ['talk a2', 'tap'])
  same('the pane', new Set(world.focused).size, 1)
  same('what was heard of it', spoken(world), '1,2,3')
  same('whom else', world.atAgents, [])
}, { isLoud })

for (const isLoud of [false, true]) flow(`they stop and think for five seconds in the middle, twice${isLoud ? ', in a loud office' : ''}: nothing of it goes before they are through, and then all of it at once`, async (world) => {
  await live(world)
  await picksUp(world, 'a2')
  world.reads = (text) => text.split(' ').length < 12 ? 0 : 1
  const parts: string[] = []
  for (const pause of [5_000, 5_000, 0]) {
    const { ms, text } = world.speak(4); parts.push(text)
    await world.run(ms)
    for (const end = world.t + pause; world.t < end; await world.run(50)) if (shows(world) !== LISTENS || heard(world).length) throw new Broken(`they think, and it ${shows(world)}: ${JSON.stringify(went(world))}`)
  }
  await goes(world, 'a2', { ms: 0, text: parts.join(' ') })
}, { isLoud })

flow('it goes too early, and they go on just then: what they add goes after it, and no word is missing between the two', async (world) => {
  await live(world)
  await picksUp(world, 'a2')
  // From well before the moment that the recording changes until well after it.
  for (let pause = 2_200; pause <= 3_400; pause += 100) {
    const had = heard(world).length, one = world.speak(3)
    await world.run(one.ms + pause)
    const two = world.speak(3)
    await goes(world, 'a2', { ms: 0, text: heard(world).length > had ? two.text : `${one.text} ${two.text}` }).catch(async (error: unknown) => {
      // Cut between the two: the first went while they said the second.
      if (!(error instanceof Broken) || went(world)[had]?.[1] !== one.text) throw error
      await has(world, had + 2)
    })
    same(`with a pause of ${pause} ms`, went(world).slice(had).map(([, text]) => text).join(' '), `${one.text} ${two.text}`)
    for (const { id } of heard(world).slice(had)) world.desk.end(true, id)
    await world.run(300)
  }
})

for (const slow of [undefined, 5_000]) flow(`the next tile while they still speak${slow ? ', and the recognizer takes 5 s' : ''}: each agent has its own words, and nobody the other's`, async (world) => {
  world.slowMs = slow
  await live(world)
  await picksUp(world, 'a1')
  const first = world.speak(5)
  await world.run(first.ms + 60)
  press(world, 'a3'); await until(world, LISTENS, 900, 'the next tile'); await world.run(400)
  same('the line', world.screen.line, 'a3')
  const second = world.speak(3)
  await world.run(second.ms); await has(world, 2, 14_000)
  same('what each has', went(world), [['a1', first.text], ['a3', second.text]])
  same('touches, and the end of the first', [touches(world), overs(world)], ['talk a1,talk a3', 'tap'])
  // What becomes of the first is nothing to the line they are on.
  const [one, two] = heard(world)
  world.desk.sent(undefined, 'a1'); world.desk.end(undefined, one!.id); await world.run(300)
  same('the line', [world.screen.line, shows(world)], ['a3', LISTENS])
  world.desk.sent(undefined, 'a3'); world.desk.end(true, two!.id); await world.run(300)
  await answers(world, 2, 'a3')
})

flow('the recognizer takes five seconds for each of three turns, said one behind the other: they arrive whole, in their order, and the line stays open', async (world) => {
  world.slowMs = 5_000
  await live(world)
  await picksUp(world, 'a2')
  const texts: string[] = []
  world.hears = (line) => { if ('heard' in line && line.heard.text) { const { id } = line.heard; world.later(200, () => world.desk.end(true, id)) } }
  for (let turn = 0; turn < 3; turn++) { const { ms, text } = world.speak(3); texts.push(text); await world.run(ms + 3_400); same('meanwhile', shows(world), LISTENS) }
  await has(world, 3, 14_000)
  same('what it has', went(world), texts.map((text) => ['a2', text]))
  same('the line', [world.screen.line, shows(world)], ['a2', LISTENS])
})

flow('a green tile waits as they press it, its agent says what is new, and the microphone opens by itself: they answer, or it is over after twenty seconds', async (world) => {
  await live(world)
  world.desk.news(['a3']); await world.run(400)
  same('green', world.screen.news, ['a3'])
  press(world, 'a3'); await until(world, THINKS, 700, 'a press on a green tile')
  world.desk.news([]); await world.run(1_500)
  same('touches', [touches(world), world.focused], ['next a3', ['a3']])
  say(world, 1, 'a3'); await until(world, SPEAKS, 2_800, 'it speaks')
  same('the line', world.screen.line, 'a3')
  await until(world, LISTENS, 6_000, 'it has said it')
  await says(world, 'a3'); takes(world, 'a3')
  const ms = await until(world, RESTS, 23_000, 'nobody says a word')
  if (ms < 16_500) throw new Broken(`it is over after ${ms} ms`)
  await staysShut(world, 3_000)
  same('touches, and the end', [touches(world), overs(world), world.screen.news], ['next a3', 'silence', []])
})

flow('a green tile with nothing new after all: the microphone opens, and they talk', async (world) => {
  await live(world)
  world.desk.news(['a3']); await world.run(400)
  press(world, 'a3'); await until(world, THINKS, 700, 'a press on a green tile')
  world.desk.end(); await until(world, LISTENS, 700, 'there is nothing new')
  await says(world, 'a3')
})

flow('a press on the one that speaks hangs up: it stops, and no microphone opens; the next press picks up again', async (world) => {
  await live(world)
  await speaks(world, 1, 'a2'); await world.run(600)
  press(world, 'a2'); await until(world, RESTS, 700, 'a press as it speaks'); await staysShut(world, 3_000)
  same('what was heard of it', said(world), '1 cut')
  await picksUp(world, 'a2'); await says(world, 'a2')
  same('touches', touches(world), 'next a2,talk a2')
})

flow('a press on the tile whose line is open sends what they have said, at once, and that was it', async (world) => {
  await live(world)
  await picksUp(world, 'a2')
  const { ms, text } = world.speak(4)
  await world.run(ms + 60)
  press(world, 'a2'); await until(world, RESTS, 900, 'a press with words on their lips'); await has(world, 1); await staysShut(world, 4_000)
  same('what they said, and the end', [went(world), overs(world)], [[['a2', text]], 'tap'])
  // It has them, and what it says to them later waits for a press.
  takes(world, 'a2'); await isMute(world, 1, 'a2')
})

for (const isLoud of [false, true]) flow(`with nobody saying a word the line is over after twenty seconds${isLoud ? ', in a loud office' : ''}, and nothing goes`, async (world) => {
  await live(world)
  press(world, 'a2'); await until(world, LISTENS, 700, 'a press')
  const ms = await until(world, RESTS, 23_000, 'nobody says a word')
  if (ms < 18_500) throw new Broken(`it is over after ${ms} ms`)
  await staysShut(world, 5_000)
  same('what was told, and the end', [went(world), all(world, (line) => 'nothing' in line ? line : undefined), overs(world)], [[], [], 'silence'])
  await picksUp(world, 'a2'); await says(world, 'a2')
}, { isLoud })

flow('a colleague talks beside the open line: that is none of theirs, goes to nobody, and gives the line no more time', async (world) => {
  await live(world)
  await picksUp(world, 'a2')
  await says(world, 'a2'); takes(world, 'a2')
  const from = world.t
  await world.run(7_000)
  world.level = 900
  await says(world, 'a2'); takes(world, 'a2', false)
  same('it listens on', shows(world), LISTENS)
  await until(world, RESTS, 23_000, 'nobody says a word to it')
  if (world.t - from > 24_500) throw new Broken(`the line had ${world.t - from} ms, as if the colleague's words were theirs`)
  same('the end', overs(world), 'silence')
})

for (const after of [0, 150, 300, 500, 800, 1_300]) flow(`its answer comes, and ${after} ms later they begin to speak: each of their words goes, and it is heard before them or right behind, once`, async (world) => {
  await live(world)
  await picksUp(world, 'a2')
  await says(world, 'a2'); takes(world, 'a2'); await world.run(800)
  say(world, 1, 'a2'); await world.run(after)
  const had = heard(world).length
  // With its voice in their ear they wait for its end, as with anybody.
  if (!world.screen.mic) { await until(world, LISTENS, 6_000, 'it has spoken'); await world.run(200) }
  const { text } = world.speak(5)
  await has(world, had + 1, 9_000)
  takes(world, 'a2')
  for (const from = world.t; spoken(world) !== '1'; await world.run(20)) if (world.t - from > 9_000) throw new Broken(`what it answered is not heard: ${said(world)}`)
  same('what they said', went(world).slice(had), [['a2', text]])
  same('what was told of the clip', said(world), '1 heard')
  await until(world, LISTENS, 3_000, 'after both')
})

flow('nobody speaks by itself on LIVE while no line is open, not Chief and no agent; and on a line only whose it is', async (world) => {
  await live(world)
  await isMute(world, 9); await isMute(world, 10, 'a2')
  await picksUp(world, 'a2')
  await isMute(world, 11, 'a1'); await isMute(world, 12)
  await says(world, 'a2'); takes(world, 'a2')
  await answers(world, 1, 'a2')
  await hangsUp(world, 'a2'); await isMute(world, 13, 'a2')
  same('what was heard', spoken(world), '1')
})

flow('what an agent writes once the line is over is green, and a press says it, four times over', async (world) => {
  await live(world)
  for (let clip = 1; clip <= 4; clip++) {
    await speaks(world, clip, 'a2')
    await until(world, LISTENS, 6_000, 'it has said it')
    await hangsUp(world, 'a2'); await world.run(900)
  }
  same('what was heard of it', spoken(world), '1,2,3,4')
  await staysShut(world, 2_000)
})

flow('three minutes with long breaths: every word goes, in its order, however often it goes, and the line is open to the end', async (world) => {
  await live(world)
  await picksUp(world, 'a2')
  world.hears = (line) => { if ('heard' in line) { const { id, text } = line.heard; world.later(300, () => world.desk.end(text !== '' || undefined, id)) } }
  world.reads = () => world.r()
  const texts: string[] = []
  for (let part = 0; part < 14; part++) {
    const { ms, text } = world.speak(26); texts.push(text)
    await world.run(ms + world.int(1_500, 5_500))
    same('the line', [world.screen.line, world.screen.mic], ['a2', true])
  }
  await world.run(8_000)
  same('what they said', went(world).map(([, text]) => text).join(' '), texts.join(' '))
  same('to whom', new Set(went(world).map(([to]) => to)).size, 1)
})

flow('a call comes in the middle of a line: another app has the computer\'s microphone, and the line is over', async (world) => {
  await live(world)
  await picksUp(world, 'a2'); await world.run(500)
  world.desk.ends()
  await until(world, RESTS, 900, 'a call'); await staysShut(world, 4_000)
  same('the end', overs(world), 'lost')
})

flow('two presses with nothing said between them: nothing goes to anybody, and nobody says a word', async (world) => {
  await live(world)
  await picksUp(world, 'a2'); await world.run(2_600)
  await hangsUp(world, 'a2'); await staysShut(world, 5_000)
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

for (const screen of ['the light', 'the button']) flow(`they leave LIVE with words on their lips, by ${screen}: those go, and the microphone is shut`, async (world) => {
  await live(world)
  await picksUp(world, 'a1')
  const { ms, text } = world.speak(4)
  await world.run(ms + 60)
  if (screen === 'the light') world.swipe(false); else world.button = 'press'
  await has(world, 1)
  same('what they said', went(world), [['a1', text]])
  takes(world, 'a1'); await world.run(1_500)
  if (world.screen.talk || world.screen.mic || world.computer!.talks) throw new Broken(`they left, and it ${shows(world)}`)
  same('its answer on the light', world.say(1, 'It is done.', { to: 'a1' }), false)
  // The light is Chief's again.
  if (world.screen.page === 'live') throw new Broken('they are still on LIVE')
  world.tap(); await until(world, LISTENS, 700, 'a tap on the light')
  same('the line', world.screen.line, '')
})

flow('a talk with Chief is on, and they go to LIVE and press a tile: that one is over, and the line is that agent\'s', async (world) => {
  world.tap(); await until(world, LISTENS, 700, 'a tap on the light'); await world.run(400)
  await live(world)
  await picksUp(world, 'a1')
  await says(world, 'a1')
  same('touches', touches(world), 'talk a1')
})

for (const what of ['it listens', 'their words are on the way', 'it speaks']) flow(`Chief's process goes while ${what} on a line: a tile takes a note meanwhile, and is a line again after`, async (world) => {
  await live(world)
  if (what === 'it speaks') await speaks(world, 1, 'a2')
  else {
    await picksUp(world, 'a2')
    if (what === 'their words are on the way') { world.slowMs = 5_000; const { ms } = world.speak(3); await world.run(ms + 3_300) }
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

for (const what of ['it listens', 'their words are on the way', 'it speaks']) for (const gone of [600, 3_500]) flow(`the cable is out for ${gone / 1_000} s while ${what} on a line: no talk is left on one side alone, and the next press is a line`, async (world) => {
  await live(world)
  if (what === 'it speaks') { await speaks(world, 1, 'a2'); await world.run(400) }
  else {
    await picksUp(world, 'a2')
    if (what === 'their words are on the way') { world.slowMs = 5_000; const { ms } = world.speak(3); await world.run(ms + 3_300) }
  }
  world.plug(false); await world.run(gone); world.plug(true); await world.run(7_000); world.slowMs = undefined
  same('both ends', world.screen.talk, world.computer!.talks)
  await live(world)
  if (world.screen.talk) { press(world, 'a2'); await until(world, RESTS, 3_000, 'the line that was broken off') }
  const had = heard(world).length
  await picksUp(world, 'a3'); await says(world, 'a3')
  same('after it', went(world).slice(had).map(([to]) => to), ['a3'])
})

flow('the apps over LIVE: a tap shows the agents of that app alone, at once, and the computer hears nothing of it; who comes is there within a second, and an app nobody is in is gone', async (world) => {
  const line = (): string[] => world.of('pick_app').map(({ id }) => id), keys = (): string[] => world.of('follow').map(({ id }) => id).sort()
  const pick = async (app: string): Promise<void> => { const { x, y } = world.of('pick_app').find(({ id }) => id === app)!; world.tap(x, y); await world.run(200) }
  await live(world)
  same('with Tim alone', [line(), keys()], [[''], ['a1', 'a2', 'a3']])
  const c1 = { id: 'c1', app: 'codex' }, c2 = { id: 'c2', app: 'codex' }, c3 = { id: 'c3', app: 'codex' }, o1 = { id: 'o1', app: 'orca' }
  world.has(c1, c2, o1); await world.run(1_000)
  same('the line, and everybody', [line(), keys()], [['', 'harness', 'codex', 'orca'], ['a1', 'a2', 'a3', 'c1', 'c2', 'o1']])
  const told = world.lines.length, brought = world.focused.length
  for (const [app, who] of [['codex', ['c1', 'c2']], ['orca', ['o1']], ['harness', ['a1', 'a2', 'a3']], ['', ['a1', 'a2', 'a3', 'c1', 'c2', 'o1']], ['codex', ['c1', 'c2']]] as const) {
    await pick(app); same(app || 'All', keys(), who)
  }
  same('what the computer heard of it', [world.lines.slice(told), world.focused.length], [[], brought])
  world.has(c1, c3, o1); await world.run(1_000)   // one goes as another comes
  same('after that', keys(), ['c1', 'c3'])
  await picksUp(world, 'c3'); await says(world, 'c3'); takes(world, 'c3'); await hangsUp(world, 'c3')
  world.has(o1); await world.run(1_000)
  same('with nobody left in it', [line(), keys()], [['', 'harness', 'orca'], ['a1', 'a2', 'a3', 'o1']])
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
