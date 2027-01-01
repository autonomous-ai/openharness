/** How much is worked out for one answer, counted and not timed: an answer comes in many small pieces, and what is known of the agents is worked out once for all of them. */
import { afterEach, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { handles } from './names.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let talk: Talk, decisions: Decisions, delivery: Delivery, reader: FakeReader, devices: FakeDevices, clock: number
/** What the model writes, in so many pieces, and what happens before each of them. */
let writes: string, pieces: number, before: (piece: number) => unknown
/** What the judge of claims was asked. */
let judged: string[]
const close = async (): Promise<void> => { await talk.close(); decisions.stop() }
afterEach(close)

async function open(agents: number): Promise<void> {
  clock = Date.now(); writes = 'I see.'; pieces = 1; before = () => {}; judged = []
  const now = (): number => clock, book = new Book(folder(), now)
  reader = new FakeReader(now); devices = new FakeDevices()
  for (let n = 0; n < agents; n++) reader.add(n ? `Shop ${n}` : 'Docs')
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  delivery = openDelivery({ reader, decisions, devices, settles: async () => 'send' })
  const ask: Session['ask'] = async (_, options) => {
    const text = `<say>${writes}</say>`, all = pieces
    for (let n = 1; n <= all; n++) { await before(n); options?.onText?.(text.slice(0, Math.ceil(text.length * n / all)), false); await new Promise((done) => setImmediate(done)) }
    return { text, tokens: 1 }
  }
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask, close: async () => {} }, log: () => {}, now,
    claims: async ({ sentences }: { sentences: readonly string[] }) => { judged.push(...sentences); return [...sentences] },
  } as unknown as Parameters<typeof openTalk>[0])
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
}
let voices = 0
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends, last = devices.clips.at(-1)
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  clock += 2_000
  talk.line({ heard: { id: `t${++voices}`, text, loud: -20 } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}

/** How often all agents are looked through in one turn, and whether their names are the same ones behind it, worked out no second time, with so many agents, turns before it and pieces. */
async function looksOf(agents: number, turns: number, many: number): Promise<{ looks: number; isKept: boolean; said: string }> {
  await open(agents)
  let looks = 0, isCounted = false
  const list = reader.agents.bind(reader)
  reader.agents = () => { if (isCounted) looks++; return list() }
  for (let n = 0; n < turns; n++) await say('How is Docs?')
  const names = handles(list())
  isCounted = true; pieces = many
  writes = 'The draft has nine pages, and the cover is blue. Nothing went to Docs about the map. The last page is still empty, so it is not ready.'
  const said = await say('How many pages does the draft have?')
  isCounted = false
  return { said, looks, isKept: handles(list()) === names }
}

it('an answer in sixty pieces takes no more of it than one in six: by the agents, and not by pieces, sentences or what was said before', async () => {
  const few = await looksOf(100, 2, 6); await close()
  const many = await looksOf(100, 50, 60)
  expect([few.said, many.said]).toEqual([expect.stringContaining('nine pages'), expect.stringContaining('nine pages')])
  // Worked out anew only where one of them changed, and nobody did.
  expect([few.isKept, many.isKept]).toEqual([true, true])
  // It was 23,917 (2027-01-02).
  expect(many.looks).toBeLessThan(20 * 60)
}, 120_000)

it('what came of an order while the answer is written counts at once: that it never got there needs no judge', async () => {
  await open(2)
  devices.taking = async () => ({ ok: true, held: true, id: 'h1' })
  before = async () => { const turn = talk.turn(); if (turn) await delivery.tell(turn, { agents: ['Docs'], message: 'Print the map.', words: turn.heard }) }
  await say('Tell Docs to print the map.')
  expect(devices.sends).toHaveLength(1)
  judged = []; pieces = 8; writes = 'The draft is long. The order never reached Docs.'
  before = (piece) => { if (piece === 8) talk.line({ sent: { id: 'h1', agentId: devices.sends[0]!.agentId, ok: false } }) }
  expect([await say('How is the map?'), judged]).toEqual(['The draft is long. The order never reached Docs.', []])
})
