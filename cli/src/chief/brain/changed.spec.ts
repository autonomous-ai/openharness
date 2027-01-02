/** What an order makes of those before it: one word for each, read behind it, and kept beside it. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { becomesOf, type Becomes, type MaybeChanged } from './changed.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

describe('what the model is asked, and what counts', () => {
  const model = { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }
  let sent: string[], word: (text: string) => [Becomes, number], status: number
  beforeEach(() => {
    [sent, status] = [[], 200]
    vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => {
      const text = JSON.parse(body).messages[1].content as string, [is, sure] = word(text), other = is === 'stands' ? 'back' : 'stands'
      sent.push(text)
      return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ token: '', top_logprobs: [{ token: is, logprob: Math.log(sure) }, { token: other, logprob: Math.log(1 - sure) }] }] } }] }), { status })
    })
  })
  afterEach(() => { vi.unstubAllGlobals() })
  const ask = () => becomesOf({ orders: ['Water the ferns.', 'Dust the piano at two.'], said: 'Three is better.' }, model, new AbortController().signal)

  it('each of them by itself, and of which the bare words are', async () => {
    word = (text) => [text.includes('make of order 2,') ? 'changed' : 'stands', 0.9]
    expect(await ask()).toEqual(['stands', 'changed'])
    expect(sent).toHaveLength(2)
    expect(sent[0]).toContain('1. Water the ferns.\n2. Dust the piano at two.\n\nNow they told it: "Three is better."')
  })
  it('nothing of one that it is unsure of, and nothing at all where nobody could say', async () => {
    word = (text) => ['stands', text.includes('make of order 2,') ? 0.55 : 0.9]
    expect(await ask()).toEqual(['stands', undefined])
    word = () => ['stands', 0.9]
    status = 500
    expect(await ask()).toEqual([undefined, undefined])
  })
})

describe('kept beside the order', () => {
  const OPEN = 'its agent has not confirmed it yet', BACK = 'They took that back'
  let root: string, book: Book, reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, text: string, tells: Array<[string, string]>, logs: string[], judged: MaybeChanged[]
  let becomes: (asked: MaybeChanged, signal: AbortSignal) => Promise<Array<Becomes | undefined>>
  const open = async (): Promise<void> => {
    book = new Book(root)
    devices = new FakeDevices()
    decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
    const delivery = openDelivery({ reader, decisions, devices })
    const session: Session = { ask: async (all) => {
      text = all
      if (!tells.length) return { text: '<say>Well.</say>', tokens: 1 }
      const turn = talk.turn()!
      await Promise.all(tells.map(([who, message]) => delivery.tell(turn, { agents: [who], message, words: turn.heard })))
      return { text: '<say></say>', tokens: 1 }
    }, close: async () => {} }
    talk = openTalk({
      book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: (line) => { logs.push(line) }, whom: async () => 4,
      becomes: async (asked, signal) => { judged.push(asked); return await becomes(asked, signal) },
    })
    talk.line({ touch: 'talk' })
  }
  beforeEach(async () => {
    [root, reader, logs, judged] = [folder(), new FakeReader(), [], []]
    tells = []
    for (const name of ['Kite', 'Site']) reader.add(name)
    await open()
  })
  afterEach(async () => { await talk.close(); decisions.stop() })
  const say = async (heard: string): Promise<void> => {
    const from = devices.pieces.length, ends = devices.ends + devices.missed
    talk.line({ heard: { id: `v${judged.length}-${from}`, text: heard } })
    await devices.until(() => devices.pieces.length > from || devices.ends + devices.missed > ends)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
  }
  const order = async (words: string, who = 'Kite', ...more: string[]): Promise<void> => {
    const { length } = devices.sends
    tells = [words, ...more].map((one) => [who, one])
    await say(`Tell ${who}: ${[words, ...more].join(' And tell them too: ')}`)
    tells = []
    expect(devices.sends.length).toBe(length + 1 + more.length)
    for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done))
  }
  /** Kite asks, and it is put to them. */
  const asks = async (question: string): Promise<void> => {
    const kite = reader.agents().find(({ name }) => name === 'Kite')!, { length } = devices.clips
    const d = decisions.add({ kind: 'design', agent: kite.id, message: reader.write(kite, 'agent', question).n, question, options: ['Yes, fold them', 'No, leave them flat'], facts: [], spoken: question, pick: 0, yes: 0, no: 1, why: 'x', topic: 'Menus' })
    talk.line({ touch: 'next', decision: d.id })
    await devices.until(() => devices.clips.length > length)
  }
  const toldFor = async (heard: string): Promise<string> => { await say(heard); return text }

  // Search finds the order, and not what has none of its words: "On the shelf", 5 times of 6 (2027-01-02).
  it.each([['changed', 'The drawer is better.', ' They changed that since: "The drawer is better."'], ['back', 'The party is over.', ' They took that back, as they told Kite since: "The party is over."']] as const)('what search finds of it says so too: %s', async (is, words, told) => {
    becomes = async () => [is]
    await order('Put the wax on the shelf.')
    reader.write(reader.agents().find(({ name }) => name === 'Kite')!, 'person', 'Put the wax on the shelf.')
    await order(words)
    const found = (await toldFor('Where did we put the wax?')).split('\n').filter((line) => line.startsWith('- ') && line.includes('wax on the shelf'))
    expect(found).toHaveLength(1)
    expect(found[0]).toContain(`Kite: "Put the wax on the shelf."${told}`)
  })
  const wrote = (words: string): void => { reader.write(reader.agents().find(({ name }) => name === 'Kite')!, 'person', words) }
  /** What search found of their words to Kite, in turn. */
  const found = async (heard: string): Promise<string[]> => (await toldFor(heard)).split('\n').flatMap((line) => /^- .*?they wrote to Kite: (.*)$/u.exec(line)?.[1] ?? [])
  it('said once more behind what took it back, it stands', async () => {
    becomes = async ({ orders, said }) => orders.map(() => said === 'Forget it.' ? 'back' : 'stands')
    for (const one of ['Open the gate at noon.', 'Forget it.', 'Open the gate at noon.']) { await order(one); wrote(one) }
    const all = await found('When do we open the gate?')
    expect([all.length > 0, all.some((line) => line.includes('took that back'))]).toEqual([true, false])
  })
  it('a change has only what came after it, and one that begins alike has nothing', async () => {
    becomes = async ({ said }) => [said.startsWith('The gate') ? 'changed' : 'stands']
    for (const one of ['Open the gate at noon', 'The gate opens at one.']) { await order(one); wrote(one) }
    wrote('Open the gate at noon on Friday, for the circus.')
    expect((await found('When do we open the gate?')).sort()).toEqual([
      '"Open the gate at noon on Friday, for the circus."',
      '"Open the gate at noon" They changed that since: "The gate opens at one." What was said last counts; what no later word replaces still stands.',
      '"The gate opens at one."',
    ])
  })
  it('a change that says what it puts right has what came after it all the same', async () => {
    becomes = async () => ['changed']
    for (const one of ['No, print twenty pages.', 'No, print thirty pages.']) await order(one)
    wrote('No, print twenty pages.\n\nThis puts right what I said just before: "Print twelve pages."')
    expect((await found('How many pages do we print?')).join()).toContain('They changed that since: "No, print thirty pages."')
  })
  it('of several changes each goes with its own order, and the last counts', async () => {
    becomes = async ({ orders, said }) => orders.map((one) => one.includes('gate') && said.startsWith('No,') ? 'changed' : 'stands')
    for (const one of ['Open the gate at noon.', 'Paint the gate at three.', 'No, at one.', 'No, leave it at noon.']) await order(one, one.startsWith('Paint') ? 'Site' : 'Kite')
    const all = await toldFor('When do we open the gate?')
    expect(all).toContain('they told Kite first: "Open the gate at noon." Then they told it: "No, at one.", and then: "No, leave it at noon." So an earlier one is over wherever a later one says another thing: answer with the last that says it, and from the ones before only what that leaves as it was.')
    expect(all).not.toMatch(/Paint the gate at three\."[^\n]*is over wherever/u)
  })
  // The first of two in one minute was told anew at every turn, and nothing came back on it: ten turns later it was what held (2027-01-02).
  const LONG = 'Paint the long wooden shelf at the back of the garden house in'
  it.each([['Put the wax on the shelf.', 'The drawer is better.'], [`${LONG} white.`, `${LONG} blue.`]])('two of one minute are each told once: "%s", "%s"', async (one, other) => {
    becomes = async () => ['changed']
    await order(one)
    await order(other)
    expect(await toldFor('Good morning to you.')).toContain(`"Tell Kite: ${other}"`)
    expect(await toldFor('I had a long walk today.')).not.toContain('<done>')
  })
  // No list had these words (2027-01-02).
  it('a change that no list knows, and one that is none though it sounds so', async () => {
    becomes = async ({ said }) => [said.startsWith('Tomorrow') ? 'changed' : 'stands']
    await order('Dust the piano at two.')
    await order('Tomorrow morning is better.')
    expect(judged).toEqual([{ orders: ['Dust the piano at two.'], said: 'Tomorrow morning is better.' }])
    expect(await toldFor('When do we dust the piano?')).toContain('they told Kite first: "Dust the piano at two." Then they told it: "Tomorrow morning is better."')
    await order('Put the wax on the shelf.', 'Site')
    await order('The blue wax is better.', 'Site')
    expect(await toldFor('Where did we put the wax?')).not.toMatch(/They changed that since|Then they told it/u)
  })
  it('a taking back that no list knows', async () => {
    becomes = async () => ['back']
    await order('Dust the piano at two.')
    await order('The piano is sold.')
    const all = await toldFor('When do we dust the piano?')
    expect([all.includes(OPEN), all.includes(BACK)]).toEqual([false, true])
  })
  it('one after another: the third is asked with what the second made of the first', async () => {
    let free = (): void => {}
    becomes = async ({ orders, said }) => { if (said.startsWith('Tomorrow')) await new Promise<void>((done) => { free = done }); return orders.map(() => 'changed') }
    await order('Dust the piano at two.'); await order('Tomorrow morning is better.'); await order('And the stool.')
    expect(judged).toHaveLength(1)
    free()
    await vi.waitFor(() => { expect(judged).toHaveLength(2) })
    expect(judged[1]).toEqual({ orders: ['Dust the piano at two. Then: Tomorrow morning is better.'], said: 'And the stool.' })
  })
  it.each(['late', 'failed', 'unsure'])('the lists tell where it is %s, and no answer waits for it', async (how) => {
    becomes = async () => { if (how === 'failed') throw new Error('gone'); if (how === 'late') await new Promise(() => {}); return [undefined] }
    await order('Dust the piano at two.')
    await order('Forget it.')
    expect(await toldFor('When do we dust the piano?')).toContain(BACK)
    expect(logs.join('\n')).not.toMatch(/piano|Forget/u)
  })
  it('it is there after a start, with no word in the line that keeps it', async () => {
    becomes = async () => ['changed']
    await order('Dust the piano at two.')
    await order('Tomorrow morning is better.')
    await talk.close(); decisions.stop()
    await open()
    talk.shared()
    expect(await toldFor('When do we dust the piano?')).toContain('"Dust the piano at two." Then they told it: "Tomorrow morning is better."')
    expect(judged).toHaveLength(1)
  })
  // "Forget the menus." behind five others: they stood (2027-01-02).
  it.each([['Forget the menus.', true], ['No, twenty menus.', false]])('one that it was not asked of is told by the lists: "%s"', async (words, isBack) => {
    becomes = async ({ orders }) => orders.map(() => 'stands')
    for (const one of ['Print twelve menus.', 'Wash the van.', 'Sweep the yard.', 'Mend the lamp.', 'Paint the shed.', words]) await order(one)
    const all = await toldFor('How many menus did we print?')
    expect(all).toContain(isBack ? BACK : `they told Kite first: "Print twelve menus." Then they told it: "${words}"`)
  })
  // Both were taken back, or neither: the two have one time (2027-01-02).
  it.each([['Forget the towels.', 'towels', 'menus'], ['Forget the menus.', 'menus', 'towels']])('two of one breath are two: "%s"', async (words, gone, stands) => {
    becomes = async ({ orders, said }) => orders.map((one) => said === words && one.includes(gone) ? 'back' : 'stands')
    await order('Print twelve menus.', 'Kite', 'Wash nine towels.')
    await order(words)
    expect(await toldFor(`How many ${gone} was it?`)).toContain(BACK)
    const all = await toldFor(`How many ${stands} was it?`)
    expect([all.includes(OPEN), all.includes(BACK)]).toEqual([true, false])
  })
  it('and the second of a breath may be of the first', async () => {
    becomes = async ({ orders, said }) => orders.map((one) => said === 'Twenty is better.' && one.includes('menus') ? 'changed' : 'stands')
    await order('Wash the van.')
    await order('Print twelve menus.', 'Kite', 'Twenty is better.')
    expect(judged.at(-1)).toEqual({ orders: ['Wash the van.', 'Print twelve menus.'], said: 'Twenty is better.' })
    expect(await toldFor('How many menus did we print?')).toContain('they told Kite first: "Print twelve menus." Then they told it: "Twenty is better."')
  })
  // "Forget it." behind "No, twenty menus." took back the towels: these had been ordered last (2027-01-02).
  it('the one that was changed last is the newest, also where others were ordered since', async () => {
    becomes = async ({ orders, said }) => orders.map((one, i) => said === 'No, twenty menus.' && one.includes('menus') ? 'changed' : said === 'Forget it.' && i === orders.length - 1 ? 'back' : 'stands')
    for (const one of ['Print twelve menus.', 'Wash nine towels.', 'Mend the lamp.', 'No, twenty menus.', 'Sweep the yard.', 'No, twenty menus.']) await order(one)
    await order('Forget it.')
    expect(judged.at(-1)!.orders).toEqual(['Mend the lamp.', 'Sweep the yard.', 'Print twelve menus. Then: No, twenty menus. Then: No, twenty menus.'])
    expect(await toldFor('How many menus did we print?')).toContain(BACK)
    expect(await toldFor('How many towels did we wash?')).not.toContain(BACK)
  })
  it('no answer to what an agent asks is read', async () => {
    becomes = async ({ orders }) => orders.map(() => 'back')
    await order('Print twelve menus.')
    await asks('Should I fold them?')
    tells = [['Kite', 'No.']]
    await say('No.')
    expect(devices.sends.at(-1)!.text).toMatch(/^No|flat/u)
    expect([devices.sends.length, judged]).toEqual([2, []])
  })
  it('the line that keeps it is no exchange: what stood before them stays', async () => {
    becomes = async () => ['stands']
    await order('Print twelve menus.')
    await asks('Should I fold them?')
    const other = new Book(folder('bbbbbbdd'))
    other.write('talk', { t: new Date(Date.now() + 1).toISOString(), heard: '', said: '', makes: { t: '2027-01-02T00:00:00.000Z', nth: 0, of: [] } })
    other.readOn(); book.readOn()
    const had = book.have()
    expect(book.take(other.after(had, 1e6).lines, had)).toBeGreaterThan(0)
    talk.shared()
    const all = await toldFor('And then?')
    expect(all).toContain('You have just asked them: "Should I fold them?"')
    expect(all).not.toContain('You: ""')
  })
  it('nothing is read once the talk is closed', async () => {
    let over = false
    becomes = async (_, signal) => { await new Promise<void>((done) => signal.addEventListener('abort', () => { over = true; done() })); return ['back'] }
    await order('Print twelve menus.'); await order('The café is shut.')
    await talk.close()
    expect(over).toBe(true)
  })
  it('nobody is asked of the first order, of one to another agent, or of a question', async () => {
    becomes = async () => ['stands']
    await order('Dust the piano at two.')
    await order('Put the wax on the shelf.', 'Site')
    await order('Is the stool dry?')
    expect(judged).toEqual([])
  })
})
