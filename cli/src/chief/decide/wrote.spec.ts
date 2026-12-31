import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FakeReader } from '../brain/testing/fakes.js'
import type { ChiefAgent } from '../types.js'
import { openWrote, WROTE, type Wrote, type WroteLast } from './wrote.js'

const START = Date.parse('2027-01-01T09:00:00.000Z'), MINUTE = 60_000, HOUR = 60 * MINUTE
let reader: FakeReader, clock: number, wrote: WroteLast, site: ChiefAgent, docs: ChiefAgent
const types = (agent: ChiefAgent, text: string): void => { clock += MINUTE; reader.write(agent, 'person', text) }
const last = (at = clock + 1): Wrote[] => wrote.before(new Date(at).toISOString())
const texts = (at?: number): string[] => last(at).map(({ text }) => text)
const lets = async (): Promise<void> => { for (let n = 0; n < 20; n++) await new Promise((go) => { setImmediate(go) }) }
beforeEach(() => {
  clock = START; reader = new FakeReader(() => clock)
  site = reader.add('Site', { folder: '/work/garden', machine: 'desk' }); docs = reader.add('Docs', { folder: 'C:\\work\\handbook', machine: 'laptop' })
})
afterEach(() => { wrote.close() })
const open = async (): Promise<void> => { wrote = openWrote(reader, () => {}, () => clock); await lets() }

describe('what they wrote last to their agents', () => {
  it('is of every agent on every computer, by time, from before Chief started and since', async () => {
    types(site, 'No release yet, we test it first.')
    types(docs, 'Keep the short title.')
    await open()
    types(site, 'And in blue.')
    expect(last()).toEqual([
      { at: new Date(START + MINUTE).toISOString(), to: 'garden', text: 'No release yet, we test it first.' },
      { at: new Date(START + 2 * MINUTE).toISOString(), to: 'handbook', text: 'Keep the short title.' },
      { at: new Date(START + 3 * MINUTE).toISOString(), to: 'garden', text: 'And in blue.' },
    ])
    // Only what stood there by then.
    expect(texts(START + 3 * MINUTE)).toEqual(['No release yet, we test it first.', 'Keep the short title.'])
    expect(texts(START)).toEqual([])
  })
  it('is of the last six hours', async () => {
    types(site, 'An old one.')
    clock += 3 * HOUR
    types(site, 'A newer one.')
    clock += 3 * HOUR - MINUTE
    await open()
    expect(texts(START + MINUTE + 6 * HOUR)).toEqual(['An old one.', 'A newer one.'])
    expect(texts(START + MINUTE + 6 * HOUR + 1)).toEqual(['A newer one.'])
    clock += 7 * HOUR
    types(docs, 'We go on today.')
    expect(texts()).toEqual(['We go on today.'])
  })
  it('is ten at most, the last ones, the newest last', async () => {
    for (let n = 0; n < WROTE + 5; n++) types(n % 2 ? site : docs, `Number ${n} is to go.`)
    await open()
    for (let n = WROTE + 5; n < WROTE + 8; n++) types(n % 2 ? site : docs, `Number ${n} is to go.`)
    expect(texts()).toEqual(Array.from({ length: WROTE }, (_, n) => `Number ${n + 8} is to go.`))
    // And those of a question that opened a while ago.
    expect(texts(START + (WROTE + 1) * MINUTE).at(-1)).toBe(`Number ${WROTE - 1} is to go.`)
  })
  it('has nothing that a program, a guest or another agent wrote, no paste, no key and no password', async () => {
    await open()
    reader.write(site, 'other', 'From a guest, or another agent.')
    for (const text of ['<task-notification>Done.</task-notification>', '/compact', '[m1234567 from Lead · Claude Code · Desk] Go on.', '<pasted_content id="1">A long file.</pasted_content>', 'sunflower77']) types(site, text)
    types(site, 'It runs with sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGh now.')
    expect(texts()).toHaveLength(1)
    expect(texts()[0]).toMatch(/^It runs with .* now\.$/)
    expect(texts()[0]).not.toMatch(/AbCdEfGh/)
  })
  it('has the words that they said to Chief, and not what Chief puts round them', async () => {
    await open()
    types(site, 'One way\n\nThat is my answer to "One way or two?" What I said aloud to Chief: "One way, and test it first."')
    expect(texts()).toEqual(['One way, and test it first.'])
  })
  it('each once, also what comes in while the record is read, and what was said before what was told already', async () => {
    types(site, 'First of all.')
    wrote = openWrote(reader, () => {}, () => clock)
    types(site, 'Second of all.')
    await lets()
    expect(texts()).toEqual(['First of all.', 'Second of all.'])
    const [told] = await reader.read(site.id, { by: 'person', limit: 1 })
    reader.change(site, {}, [{ ...told!, n: 0, at: new Date(START).toISOString(), text: 'Before them all.' }])
    expect(texts()).toEqual(['Before them all.', 'First of all.', 'Second of all.'])
  })
  it('no more once it is closed', async () => {
    await open()
    wrote.close()
    types(site, 'After the end.')
    expect(texts()).not.toContain('After the end.')
  })
})
