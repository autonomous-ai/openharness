/** How much is worked out for one answer, counted and not timed: an answer comes in many small pieces, and what is known of the agents is worked out once for all of them. */
import { afterEach, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { handles } from './names.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let talk: Talk, decisions: Decisions
afterEach(async () => { await talk.close(); decisions.stop() })

/** How often all agents are looked through in one turn, and whether their names are the same ones behind it, worked out no second time, with so many agents, orders before it and pieces. */
async function looksOf(agents: number, before: number, pieces: number): Promise<{ looks: number; isKept: boolean; said: string }> {
  let clock = Date.now(), looks = 0, isCounted = false, all = 'I see.', many = 1, voices = 0
  const now = (): number => clock, book = new Book(folder(), now), reader = new FakeReader(now), devices = new FakeDevices()
  for (let n = 0; n < agents; n++) reader.add(n ? `Shop ${n}` : 'Docs')
  const list = reader.agents.bind(reader)
  reader.agents = () => { if (isCounted) looks++; return list() }
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {}, now })
  const delivery = openDelivery({ reader, decisions, devices, settles: async () => 'send' })
  const ask: Session['ask'] = async (_, options) => {
    const text = `<say>${all}</say>`
    for (let n = 1; n <= many; n++) { options?.onText?.(text.slice(0, Math.ceil(text.length * n / many)), false); await new Promise((done) => setImmediate(done)) }
    return { text, tokens: 1 }
  }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session: { ask, close: async () => {} }, log: () => {}, now } as unknown as Parameters<typeof openTalk>[0])
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
  const say = async (text: string): Promise<string> => {
    const from = devices.clips.length, ends = devices.ends, last = devices.clips.at(-1)
    if (last) talk.line({ said: { id: last.id!, ok: true } })
    clock += 2_000
    talk.line({ heard: { id: `t${++voices}`, text, loud: -20 } })
    await devices.until(() => devices.clips.length > from || devices.ends > ends)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    return devices.clips.slice(from).map((clip) => clip.text).join(' ')
  }
  for (let n = 0; n < before; n++) await say('How is Docs?')
  const names = handles(list())
  isCounted = true; many = pieces
  all = 'The draft has nine pages, and the cover is blue. Nothing went to Docs about the map. The last page is still empty, so it is not ready.'
  const said = await say('How many pages does the draft have?')
  isCounted = false
  return { said, looks, isKept: handles(list()) === names }
}

it('an answer in sixty pieces takes no more of it than one in six: by the agents, and not by pieces, sentences or what was said before', async () => {
  const few = await looksOf(100, 2, 6); await talk.close(); decisions.stop()
  const many = await looksOf(100, 50, 60)
  expect([few.said, many.said]).toEqual([expect.stringContaining('nine pages'), expect.stringContaining('nine pages')])
  // Worked out anew only where one of them changed, and nobody did.
  expect([few.isKept, many.isKept]).toEqual([true, true])
  // It was 23,917 (2027-01-02).
  expect(many.looks).toBeLessThan(20 * 60)
}, 120_000)
