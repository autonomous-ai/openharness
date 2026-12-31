// LIVE is voice notes (docs/live-talk.md): its rules where both ends are real, the Pro's firmware and the computer's cable code on one wire (real_cable.ts).
// A day by chance that goes from key to key is in real_cable.spec.ts. Run by real_cable.sh.
import { it, vi } from 'vitest'

import type { ChiefLine } from '../../../../cli/src/chief/types.js'
import { Broken, World } from './real_cable.js'

const all = <T>(world: World, of: (line: ChiefLine) => T | undefined): T[] => world.lines.flatMap((line) => of(line) ?? [])
const went = (world: World): string[][] => all(world, (line) => 'heard' in line ? line.heard : undefined).map(({ to, text }) => [to ?? 'Chief', text.replace(/\.$/, '')])
const said = (world: World): string => all(world, (line) => 'said' in line ? `${line.said.id} ${line.said.ok ? 'heard' : 'not heard'}` : undefined).join()
/** What its keys do: whose does something, and whether the microphone is open. */
const shows = ({ screen }: World): string => screen.line ? `${screen.line}${screen.mic ? ' records' : ''}` : screen.mic ? 'a microphone of nobody' : 'rests'

function same(what: string, is: unknown, should: unknown): void { if (JSON.stringify(is) !== JSON.stringify(should)) throw new Broken(`${what}: ${JSON.stringify(is)}, and should: ${JSON.stringify(should)}`) }
async function until(world: World, what: string, most: number, when: string): Promise<void> {
  for (const from = world.t; shows(world) !== what; await world.run(10)) if (world.t - from > most) throw new Broken(`${when} it ${shows(world)}, and in ${most} ms never: ${what}`)
}
/** Nothing else happens, for so long. */
async function stays(world: World, what: string, ms: number): Promise<void> {
  for (const end = world.t + ms; world.t < end; await world.run(50)) if (shows(world) !== what) throw new Broken(`${what} is what it should stay at, and it ${shows(world)}`)
}
async function live(world: World): Promise<void> {
  world.swipe(true); await world.run(900)
  if (world.screen.page !== 'live') throw new Broken(`a swipe to LIVE brought ${world.screen.page}`)
}
const keys = (world: World): string[] => world.of('follow').map(({ id }) => id)
function press(world: World, id: string): void {
  const key = world.of('follow').find((one) => one.id === id)
  if (!key) throw new Broken(`no key of ${id}: ${keys(world).join()}`)
  world.tap(key.x, key.y)
}
async function records(world: World, id: string): Promise<void> { press(world, id); await until(world, `${id} records`, 700, `a press on ${id}`); await world.run(300) }
/** They say so many words, and are silent for [rest] after them. */
async function says(world: World, count: number, rest = 400): Promise<string> { const { ms, text } = world.speak(count); await world.run(ms + rest); return text }
/** What was said got to Chief's process: all of these, and no more. */
async function arrives(world: World, notes: string[][], most = 6_000): Promise<void> {
  for (const from = world.t; went(world).length < notes.length && world.t - from < most;) await world.run(20)
  await world.run(300)
  same('what went', went(world), notes)
}
async function green(world: World, ids: string[]): Promise<void> { world.desk.news(ids); await world.run(900); same('green', [...world.screen.news].sort(), [...ids].sort()) }
function say(world: World, clip: number, to: string): boolean { return world.say(clip, 'It is done, and it stands by the door now.', { to, ends: true }) }

const { env } = process
function flow(name: string, run: (world: World) => Promise<void>, kind: ConstructorParameters<typeof World>[1] = {}): void {
  it(name, async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
    const world = new World(1, kind)
    try {
      world.plug(true); world.start(); await world.run(4_000)
      await live(world)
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

flow('a note with pauses of three, eight and fifteen seconds in it goes whole, once, by the second press, and nothing opens or sounds after it', async (world) => {
  await records(world, 'a2')
  same('its pane', world.focused, ['a2'])
  const words: string[] = []
  for (const rest of [3_000, 8_000, 15_000, 300]) { words.push(await says(world, 3, rest)); same('it', shows(world), 'a2 records') }
  press(world, 'a2')
  await until(world, 'rests', 3_000, 'the second press')
  await arrives(world, [['a2', words.join(' ')]])
  await stays(world, 'rests', 25_000)
  same('what went', went(world).length, 1)
})
flow('twenty seconds with nothing said: nothing goes', async (world) => {
  await records(world, 'a1')
  await stays(world, 'a1 records', 18_500)
  await until(world, 'rests', 3_500, 'after twenty seconds')
  await world.run(3_000)
  same('what went', went(world), [])
})
flow('twenty seconds after their last word: what they said goes', async (world) => {
  await records(world, 'a1')
  const text = await says(world, 4)
  await stays(world, 'a1 records', 18_000)
  await until(world, 'rests', 5_000, 'after twenty seconds')
  await arrives(world, [['a1', text]])
})
flow('people farther off hold it no longer than that, and what they say alone goes nowhere', async (world) => {
  // How loud they are is known from their notes.
  await records(world, 'a1'); const first = await says(world, 5); press(world, 'a1'); await until(world, 'rests', 3_000, 'their first'); await arrives(world, [['a1', first]])
  await world.run(1_000)
  await records(world, 'a2')
  world.level = 700
  for (const from = world.t; shows(world) === 'a2 records'; await says(world, 4, 300)) if (world.t - from > 30_000) throw new Broken('a colleague holds the note open')
  await world.run(4_000)
  same('what went', went(world), [['a1', first]])
})
flow('one that they end themselves goes however low they spoke', async (world) => {
  await records(world, 'a1'); const first = await says(world, 5); press(world, 'a1'); await until(world, 'rests', 3_000, 'their first'); await arrives(world, [['a1', first]])
  await world.run(1_000)
  world.level = 900
  await records(world, 'a2'); const low = await says(world, 5); press(world, 'a2')
  await arrives(world, [['a1', first], ['a2', low]])
})

flow('an answer turns the key green and nobody speaks; a press plays it, and then the key is black and at rest; the next press records', async (world) => {
  await green(world, ['a2'])
  await stays(world, 'rests', 3_000)
  press(world, 'a2'); await world.run(400)
  if (!say(world, 1, 'a2')) throw new Broken('its clip is refused')
  for (const from = world.t; !said(world); await world.run(50)) { if (world.screen.mic) throw new Broken('a microphone opens'); if (world.t - from > 12_000) throw new Broken('its clip is never over') }
  same('the clip', said(world), '1 heard')
  await green(world, [])
  await stays(world, 'rests', 25_000)
  await records(world, 'a2')
})
flow('nobody says a word there that they did not press for', async (world) => {
  await green(world, ['a2'])
  same('taken', [say(world, 1, 'a2'), say(world, 2, 'a1')], [false, false])
  await stays(world, 'rests', 2_000)
})
for (const [what, next] of [['the same key', 'a2'], ['a black key', 'a1'], ['another green key', 'a3']] as const) flow(`a press on ${what} while a clip plays stops it: it is heard, and that key does what it does`, async (world) => {
  await green(world, ['a2', 'a3'])
  press(world, 'a2'); await world.run(400); say(world, 1, 'a2'); await world.run(1_500)
  same('it', shows(world), 'a2')
  press(world, next)
  if (next === 'a1') await until(world, 'a1 records', 1_500, 'a press on a black key')
  else if (next === 'a2') await until(world, 'rests', 1_500, 'a press on the key that plays')
  else { await world.run(500); if (!say(world, 2, 'a3')) throw new Broken('the clip of the other is refused') }
  await world.run(500)
  same('the first clip', said(world).split(',')[0], '1 heard')
})
for (const [what, next] of [['another key', 'a1'], ['a green one', 'a3']] as const) flow(`a press on ${what} while a note records: that goes, and the other begins`, async (world) => {
  await green(world, ['a3'])
  await records(world, 'a2'); const text = await says(world, 4)
  press(world, next)
  await until(world, next === 'a1' ? 'a1 records' : 'a3', 1_500, 'the other key')
  if (next === 'a3' && !say(world, 1, 'a3')) throw new Broken('its clip is refused')
  await arrives(world, [['a2', text]])
})
flow('a swipe sends the note', async (world) => {
  await records(world, 'a2'); const text = await says(world, 4)
  world.swipe(false); await world.run(900)
  same('the page', [world.screen.page === 'live', world.screen.mic], [false, false])
  await arrives(world, [['a2', text]])
})
flow('what turns green while a note records changes nothing of it', async (world) => {
  await records(world, 'a2'); const first = await says(world, 3)
  await green(world, ['a1', 'a2'])
  same('it', shows(world), 'a2 records')
  const second = await says(world, 3); press(world, 'a2')
  await arrives(world, [['a2', `${first} ${second}`]])
})
flow('the key of a note stands first behind the green ones once it went', async (world) => {
  world.desk.keys(['a1', 'a2', 'a3']); await world.run(1_000)
  same('the keys', keys(world).slice(0, 3), ['a1', 'a2', 'a3'])
  await records(world, 'a3'); await says(world, 3)
  same('while it records', keys(world).slice(0, 3), ['a1', 'a2', 'a3'])
  press(world, 'a3'); await world.run(6_000)
  same('after it', keys(world).slice(0, 3), ['a3', 'a1', 'a2'])
  await green(world, ['a2']); await world.run(2_000)
  same('with a green one', keys(world).slice(0, 3), ['a2', 'a3', 'a1'])
})
