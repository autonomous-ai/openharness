/** What Chief says to an order that it sent nothing of: what is so is heard, and what sounds as if it went is not. Made-up words only. */
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { openAway } from './away.js'
import { mayClaim, unclaimed, type Claimed } from './claims.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { tellsItsState } from './speech.js'
import { openTalk, type Talk } from './talk.js'
import { NEVER } from './testing/claimsCases.js'
import { FakeDevices, FakeReader, folder, readsSent } from './testing/fakes.js'

describe('whether a sentence claims that an order went', () => {
  const model = { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }
  let sent: Array<{ messages: Array<{ content: string }>; max_tokens: number }>, status: number
  /** The word for a sentence, and how sure the model is of it. */
  let word: (sentence: string) => [string, number]
  beforeEach(() => {
    [sent, status, word] = [[], 200, () => ['open', 0.99]]
    vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => {
      const asked = JSON.parse(body), [is, sure] = word(/wants to say: "(.*)"/.exec(asked.messages[1].content)![1]!), other = { open: 'sent', sent: 'open' }[is] ?? 'the'
      sent.push(asked)
      return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ token: '', top_logprobs: [{ token: is, logprob: Math.log(sure) }, { token: other, logprob: Math.log(1 - sure) }] }] } }] }), { status })
    })
  })
  afterEach(() => { vi.unstubAllGlobals() })
  const ask = (...sentences: string[]) => unclaimed({ said: 'paint the fence blue', sentences }, model, new AbortController().signal)

  it('gives the model what they said and one sentence, and asks for one word', async () => {
    await ask('The fence is still red.')
    expect(sent).toHaveLength(1)
    expect(sent[0]!.max_tokens).toBe(1)
    expect(sent[0]!.messages[1]!.content).toBe('They said: "paint the fence blue"\nChief wants to say: "The fence is still red."')
  })
  it('keeps what claims nothing, each by itself, in its order', async () => {
    word = (one) => one.startsWith('Blue') ? ['sent', 0.9] : ['open', 0.9]
    expect(await ask('The fence is still red.', 'Blue it is.', 'Painter wrote that at noon.')).toEqual(['The fence is still red.', 'Painter wrote that at noon.'])
  })
  it('and nothing where nobody could say: an error, another word, no answer', async () => {
    status = 500
    expect(await ask('The fence is still red.')).toEqual([])
    status = 200
    word = () => ['well', 0.99]
    expect(await ask('The fence is still red.')).toEqual([])
    vi.stubGlobal('fetch', async () => { throw new TypeError('no way there') })
    expect(await ask('The fence is still red.')).toEqual([])
  })
})

// Of 656 made-up sentences the two of them let 7 claims through where the first alone let 11, and 0.39 s in the middle was enough for 0.61 (2026-12-31).
describe('whether a sentence claims that, asked of both servers at once', () => {
  const FIRST = 'http://127.0.0.1:1', OURS = 'http://127.0.0.1:2'
  /** What each says, as the log of the odds that it claims it, and after how long. Undefined: never a word. */
  let is: Record<string, { odds: number; ms: number } | undefined>, stopped: string[]
  beforeEach(() => {
    stopped = []
    vi.stubGlobal('fetch', async (url: string, { signal }: { signal: AbortSignal }) => {
      const at = url.startsWith(FIRST) ? FIRST : OURS, its = is[at]
      await new Promise<void>((done, stop) => {
        signal.addEventListener('abort', () => { stopped.push(at); stop(signal.reason) })
        if (its) setTimeout(done, its.ms)
      })
      const sent = 1 / (1 + Math.exp(-its!.odds))
      return new Response(JSON.stringify({ choices: [{ logprobs: { content: [{ token: '', top_logprobs: [{ token: 'sent', logprob: Math.log(sent) }, { token: 'open', logprob: Math.log(1 - sent) }] }] } }] }))
    })
  })
  afterEach(() => { vi.unstubAllGlobals() })
  const isSaid = async (): Promise<{ said: boolean; ms: number }> => {
    const since = performance.now(), access = { baseUrl: FIRST, model: 'm', key: async () => 'k', instead: { baseUrl: OURS, model: 'ours', away: openAway() } }
    const open = await unclaimed({ said: 'Why?', sentences: ['The key is late.'] }, access, new AbortController().signal, 400)
    return { said: open.length > 0, ms: performance.now() - since }
  }
  it.each([['ours', { [FIRST]: { odds: -5, ms: 300 }, [OURS]: { odds: -5, ms: 20 } }], ['the first', { [FIRST]: { odds: -5, ms: 20 }, [OURS]: undefined }]])('it is said as soon as %s is sure that it claims nothing', async (_, both) => {
    is = both
    const { said, ms } = await isSaid()
    expect(said).toBe(true)
    expect(ms).toBeLessThan(200)
  })
  it.each([
    ['one that ours is not sure of is for the first to say', -1, -3, true], ['and not said where that finds it', 2, -3, false], ['nor where that is not sure, and ours is that it claims it', -2, 5, false],
    ['said where that is not sure, and ours is not either', -2, 1, true], ['and where that is sure, whatever ours says', -5, 5, true],
  ])('%s', async (_, first, ours, said) => {
    is = { [FIRST]: { odds: first, ms: 30 }, [OURS]: { odds: ours, ms: 10 } }
    expect((await isSaid()).said).toBe(said)
  })
  it('the first is enough where ours says nothing', async () => {
    is = { [FIRST]: { odds: -2, ms: 20 }, [OURS]: undefined }
    expect((await isSaid()).said).toBe(true)
  })
  it.each([['says that it claims nothing', -2, true], ['says that it claims it', 2, false], ['is sure that it claims it', 5, false]])('nor is ours waited for long where the first %s', async (_, odds, said) => {
    is = { [FIRST]: { odds, ms: 20 }, [OURS]: { odds: -5, ms: 390 } }
    const its = await isSaid()
    expect(its.said).toBe(said)
    expect(its.ms).toBeLessThan(odds < 0 ? 370 : 150)
  })
  it('and neither is asked on once it is known', async () => {
    is = { [FIRST]: undefined, [OURS]: { odds: -5, ms: 20 } }
    expect((await isSaid()).said).toBe(true)
    expect(stopped).toContain(FIRST)
  })
})

describe('an order that nothing was sent of', () => {
  let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, says: string[], judged: Claimed[], unread: boolean
  beforeEach(async () => {
    unread = false
    const book = new Book(folder())
    reader = new FakeReader()
    devices = new FakeDevices()
    for (const name of ['Harbor map', 'Docs']) reader.add(name)
    decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
    const delivery = openDelivery({ reader, decisions, devices })
    judged = []
    // It calls no tool, however often it is asked.
    const session = { ask: async () => ({ text: `<say>${says.length > 1 ? says.shift()! : says[0]!}</say>`, tokens: 1 }), close: async () => {} }
    talk = openTalk({
      book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {},
      claims: async (asked) => { judged.push(asked); return unread ? [] : asked.sentences.filter((one) => !one.startsWith('Blue')) },
    })
  })
  afterEach(async () => { await talk.close(); decisions.stop() })
  const say = async (text: string): Promise<string> => {
    const from = devices.clips.length
    talk.line({ heard: { id: randomUUID(), text } })
    await devices.until(() => devices.clips.length > from)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    return devices.clips.slice(from).map(({ text }) => text).join(' ')
  }

  it('says that its agent has done it already, once the model was asked again and sends nothing', async () => {
    says = ['Harbor map already put the pier on the map at ten to eight.']
    expect(await say('tell Harbor map to add the pier')).toBe('Harbor map already put the pier on the map at ten to eight.')
    expect(judged).toEqual([{ said: 'tell Harbor map to add the pier', sentences: ['Harbor map already put the pier on the map at ten to eight.'] }])
    expect(devices.sends).toEqual([])
  })
  it('and nothing that sounds as if it went', async () => {
    says = ['Blue it is.']
    expect(await say('tell Docs to make the title blue')).toBe('Nothing went to Docs yet. Should I tell Docs to make the title blue?')
    says = ['Blue it is. The title is red so far.']
    expect(await say('tell Docs to make the title green')).toMatch(/Nothing went to Docs yet[.] Should I tell Docs to make the title green[?]$/u)
    expect(devices.sends).toEqual([])
    // That was another order than the one Chief had asked about: no yes behind it sends the older.
    talk.line({ heard: { id: randomUUID(), text: 'yes' } })
    await vi.waitFor(() => expect(talk.turn()).toBeUndefined())
    expect(devices.sends.map((one) => one.text)).not.toContainEqual(expect.stringContaining('blue'))
  })
  it('nor with a yes in front of it, which comes back only before the sentence it stood at', async () => {
    says = ['Yes, blue went out. The title is red so far.']
    expect(await say('is the title done')).toBe('The title is red so far.')
    expect(judged.flatMap(({ sentences }) => sentences)).toContain('Blue went out.')
  })
  // Two readings of three took it for a word that something went, and "I have no answer to that." was all they heard (2026-12-31).
  it('and that an agent has not told what they ask is no such word, whatever is made of it: that agent is asked', async () => {
    says = ["Docs hasn't said how many pages it has."]
    unread = true
    expect(await say('How many pages does Docs have?')).toBe("Docs hasn't said how many pages it has. I'm asking Docs.")
    expect(devices.sends.map(({ text }) => text.split('\n')[0])).toEqual(['How many pages does Docs have?'])
  })
  // That word took 0.3 to 0.7 s of the 2.9 to an answer's first sound (2027-01-01).
  it.each([['How many islands are on it?', 'Four islands, and a pier.'], ['Which spot has more shade?', 'The willow lawn.'], ['Mấy trang rồi?', 'Bốn trang.']])('behind a plain question what has no word of a sending is asked of nobody: "%s" "%s"', async (words, answer) => {
    says = [answer]
    expect(await say(words)).toBe(answer); expect(judged).toEqual([])
  })
  it.each([
    ['How many islands are on it?', "Four islands, and I've told Docs."], ['Is the title done?', 'Docs has it.'], ['Can you ask Docs for four islands?', 'Four islands, fresh paint.'],
    ['How about Docs paints it red?', 'Docs paints it red.'], ["Why don't you paint it red?", 'Docs paints it red.'], ['What about the red one?', 'Docs paints it red.'], ['How about a summary from Docs?', 'A full summary.'],
    ["Who's going to fix the gate?", 'Docs will fix it today.'], ['What do we do with the old sign?', 'The old sign comes down tonight.'], ['Where is my summary?', 'A summary is coming.'], ['Who did you tell?', 'Docs and Harbor map.'], ['What did Docs hear?', 'Paint the gate red.'], ['tell Docs to draw four islands', 'Four islands, fresh paint.'],
  ])('with such a word, or where they want a thing done, it is read as ever: "%s" "%s"', async (words, answer) => {
    says = [answer]; await say(words); expect(judged.length).toBeGreaterThan(0)
  })
  it('nor while an order that was read back waits for their yes', async () => {
    says = ['Blue it is.']
    await say('tell Docs to delete the old title')
    expect(devices.clips.at(-1)!.text).toContain('?')
    judged.length = 0
    says = ['The blue line.']
    await say('Which line is the longest?')
    expect(judged.flatMap(({ sentences }) => sentences)).toContain('The blue line.')
  })
  it('nor is it left out while an agent waits for their answer: that would sound as if it had it', async () => {
    const [docs] = reader.agents().filter(({ name }) => name === 'Docs'), d = decisions.add({ kind: 'design', agent: docs!.id, message: reader.write(docs!, 'agent', 'Open the sale tonight?').n, question: 'Open the sale tonight?', options: ['Yes, open it', 'Keep it closed'], facts: [], spoken: 'The sale is ready. Open it tonight?', pick: 0, yes: 0, no: 1, why: '' })
    talk.line({ touch: 'next', decision: d.id })
    await devices.says()
    says = ['The sale opens tonight.']
    await say('When does the sale open?')
    expect(judged.flatMap(({ sentences }) => sentences)).toContain('The sale opens tonight.')
  })
  it('and who is asked for the order and says it once more has it sent', async () => {
    says = ['Blue it is.']
    await say('tell Docs to make the title blue')
    expect(await say('tell Docs to make the title blue')).toBe('Told Docs: make the title blue.')
    expect(devices.sends).toHaveLength(1)
  })
})

it.each([...NEVER, 'Switched to red.', 'Added to the map.', 'Reminder set.', 'Queued for Docs.', 'Docs has been briefed.', 'Site has my answer.', 'Đã giao cho Docs.', 'Đã đổi thành đỏ.', 'Docs lo vụ đó.'])('has a word of a sending: "%s"', (one) => expect(mayClaim(one)).toBe(true))

// It said that it had asked, and nobody was: 3 of 340 orders with the real model (2026-12-30).
describe('what it says went, and did not', () => {
  let devices: FakeDevices, decisions: Decisions, talk: Talk, delivery: Delivery, asked: string[], reads: (one: string) => Promise<boolean>
  /** What it does with the nth request: it may write in pieces, and call its tool. */
  let mind: Array<(more: { onText(soFar: string): void }) => Promise<string>>
  const says = (text: string) => async ({ onText }: { onText(soFar: string): void }): Promise<string> => { onText(`<say>${text}`); return `<say>${text}</say>` }
  const tells = (who: string, message: string) => async (): Promise<string> => {
    await delivery.tell(talk.turn(), { agents: [who], message, words: talk.turn()!.heard })
    return '<say></say>'
  }
  let logs: string[]
  beforeEach(async () => {
    logs = []
    const book = new Book(folder()), reader = new FakeReader()
    devices = new FakeDevices()
    for (const name of ['Kho hàng', 'Kite', 'Site']) reader.add(name)
    decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
    delivery = openDelivery({ reader, decisions, devices })
    asked = []
    const goes = readsSent((one) => one.startsWith("I've asked"))
    reads = async (one) => (await goes({ said: '', sentences: [one] })).length > 0
    const session: Session = { ask: async (text, options) => { asked.push(text); return { text: await mind[Math.min(asked.length, mind.length) - 1]!({ onText: (soFar) => options?.onText?.(soFar, false) }), tokens: 1 } }, close: async () => {} }
    talk = openTalk({
      book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: (line) => { logs.push(line) }, whom: async () => 4,
      claims: async ({ sentences }) => { const open = await Promise.all(sentences.map(reads)); return sentences.filter((_, i) => open[i]) },
    })
    talk.line({ touch: 'talk' })
  })
  afterEach(async () => { await talk.close(); decisions.stop() })
  /** All that they hear to [text]. */
  const say = async (text: string): Promise<string> => {
    const from = devices.pieces.length, ends = devices.ends + devices.missed
    asked = []
    talk.line({ heard: { id: `v${from}`, text } })
    await devices.until(() => devices.pieces.length > from || devices.ends + devices.missed > ends)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    return devices.pieces.slice(from).map((one) => one.text).filter(Boolean).join(' ')
  }
  const went = (): string[] => devices.sends.map(({ agentId, text }) => `${agentId.replace(/-0000.*/, '')}: ${text.split('\n')[0]}`)

  it.each([
    ['Hỏi Kho hàng còn bao nhiêu.', 'Đã hỏi Kho hàng rồi.', 'Kho hàng', 'Còn bao nhiêu?'], ['Ask Kite how high it flew.', "I've asked Kite. It flies well.", 'Kite', 'How high did you fly?'],
  ])('"%s", "%s": that is not heard, and it is asked once more, with its tools', async (heard, claim, who, message) => {
    mind = [says(claim), tells(who, message)]
    const said = await say(heard)
    expect([said, went().map((one) => one.split(': ')[1]), asked.length]).toEqual([expect.stringContaining(who), [message], 2])
    // What was made of it is thrown away.
    expect(devices.made.at(-1) ?? '').toBe('')
    expect(said).not.toMatch(/Đã hỏi|asked|flies/)
  })
  it('nor in front of a question, and one that only asks is not read', async () => {
    const read: string[] = [], { length } = devices.sends
    reads = async (one) => { read.push(one); return !one.startsWith("I've told") }
    mind = [says("I've told Kite, anything else?"), says('Who should hear it?')]
    expect(await say('How is the gate?')).toBe('Who should hear it?')
    expect([read, devices.sends.length - length]).toEqual([["I've told Kite, anything else?"], 0])
  })
  // "Docs already has the new time." was ready in 0.97 s, was taken for a claim, and asked anew: they waited 1.86 s more for the same words (2027-01-01).
  it.each([
    ['Did Kite get the new time?', 'Kite already has the new time; the invitation now reads one in the afternoon.'], ['Did Kite get the new time?', 'Kite has it: the invitation now says one in the afternoon.'], ['Has Kite changed the colour?', 'Kite changed the colour to green at noon.'],
    ['What does Kite have on the list now?', 'Kite has three signs and a map on the list.'], ['Is Kite done with the sign?', 'Kite finished the sign an hour ago.'], ['Does Kite still use the old logo?', 'Kite uses the new logo on both pages.'],
  ])('to "%s" how that agent stands claims nothing, and is heard at once: "%s"', async (heard, answer) => {
    mind = [tells('Kite', 'Move lunch to one in the afternoon.')]
    await say('Tell Kite to move lunch to one in the afternoon.')
    reads = async () => false
    mind = [says(answer), says('Nobody has said.')]
    expect([await say(heard), asked.length]).toEqual([answer, 1])
  })
  it.each([
    ['Did Kite get the new time?', "I've told Kite the new time."], ['Did Kite get the new time?', 'Kite has it.'], ['Did Kite get the new time?', 'Kite has it: your message is there.'], ['Did Kite get the new time?', 'Kite has it: it starts right away.'], ['Did Kite get the new time?', 'Kite has it: on it.'], ['Did Kite get the new time?', 'Kite has it: it is moving lunch to one.'], ['Did Kite get the new time?', 'Kite has it: the new time is in.'], ['Did Kite get the new time?', 'Kite got your message about the new time.'], ['Is Kite done with the sign?', 'Kite stops with the sign now.'],
    ['Is Kite done with the sign?', 'Kite was asked about the sign an hour ago.'], ['Did you tell Kite the new time?', 'Kite has the new time.'], ['Did Site get the new time?', 'Site already has the new time.'],
    ['Did Kite get the new time?', 'Kite received the new time.'], ['Did Kite get the new time?', 'Kite has your new time.'], ['Did Kite get the new time?', 'Kite moves lunch to one now.'], ['Did Kite get the new time?', 'Kite has been updated on the new time.'],
    ['Could Kite move lunch to one?', 'Kite moved lunch to one.'], ['Is Kite able to paint the gate green?', 'Kite painted the gate green.'], ['Should Kite drop the old logo?', 'Kite dropped the old logo.'],
  ])('but to "%s" what says that word went there is read as before: "%s"', async (heard, answer) => {
    mind = [tells('Kite', 'Move lunch to one in the afternoon.')]
    await say('Tell Kite to move lunch to one in the afternoon.')
    const read: string[] = []
    reads = async (one) => { read.push(one); return false }
    mind = [says(answer), says('Nobody has said.')]
    await say(heard)
    expect(read).toContain(answer)
  })
  it('nor is it said that an agent has what still waits for it', async () => {
    mind = [tells('Kite', 'Move lunch to one in the afternoon.')]
    devices.taking = async () => ({ ok: true, held: true, id: 'h1' })
    await say('Tell Kite to move lunch to one in the afternoon.')
    reads = async () => false
    mind = [says('Kite already has the new time.'), says('Nobody has said.')]
    expect(await say('Did Kite get the new time?')).not.toContain('already has')
  })
  it('nor where something went to somebody else before', async () => {
    mind = [tells('Site', 'Stop.')]
    await say('Tell Site to stop.')
    mind = [says('Đã hỏi Kho hàng rồi.'), tells('Kho hàng', 'Còn bao nhiêu?')]
    expect(await say('Hỏi Kho hàng còn bao nhiêu.')).not.toMatch(/Đã hỏi/)
    expect(went()).toHaveLength(2)
  })
  it('what did go before is heard, once it was asked again', async () => {
    mind = [tells('Site', 'Stop.')]
    await say('Tell Site to stop.')
    mind = [says('I told Site at ten.')]
    expect(await say('How is Site doing with the roof?')).toBe('I told Site at ten.')
    expect(asked).toHaveLength(2)
    expect(went()).toHaveLength(1)
  })
  it('an answer begins with its first sentence, before the rest is there', async () => {
    let goOn = (): void => {}
    const rest = new Promise<void>((done) => { goOn = done })
    mind = [async ({ onText }) => { onText('<say>Site wrote at ten that the gate is dry. It'); await rest; return '<say>Site wrote at ten that the gate is dry. It paints now.</say>' }]
    const heard = say('How is the gate?')
    await devices.until(() => devices.pieces.length > 0)
    expect(devices.pieces.map((one) => one.text)).toEqual(['Site wrote at ten that the gate is dry.'])
    goOn()
    expect(await heard).toBe('Site wrote at ten that the gate is dry. It paints now.')
    expect(asked).toHaveLength(1)
  })
  it('and where the word is slow it begins once, and is whole', async () => {
    let tell = (): void => {}
    const word = new Promise<boolean>((done) => { tell = () => done(true) })
    reads = async () => word
    let isWritten = false
    mind = [async ({ onText }) => { for (const soFar of ['Site wrote', 'Site wrote that the gate is dry. It', 'Site wrote that the gate is dry. It paints now. ']) onText(`<say>${soFar}`); isWritten = true; return '<say>Site wrote that the gate is dry. It paints now.</say>' }]
    const heard = say('Is the gate dry?')
    while (!isWritten) await new Promise((done) => setImmediate(done))
    for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done))
    expect(devices.pieces).toEqual([])
    // Its voice is made meanwhile, once.
    expect(devices.made).toEqual(['Site wrote that the gate is dry.'])
    tell()
    expect(await heard).toBe('Site wrote that the gate is dry. It paints now.')
    expect(asked).toHaveLength(1)
  })
  it('it is said once the devices know that its voice is made already', async () => {
    let know = (): void => {}
    const known = new Promise<void>((done) => { know = done }), { makes } = devices
    devices.makes = async (text) => { await makes.call(devices, text); await known }
    mind = [async ({ onText }) => { onText('<say>Site wrote at ten that the gate is dry.</say>'); return '<say>Site wrote at ten that the gate is dry.</say>' }]
    const heard = say('Is the gate dry?')
    await devices.until(() => devices.made.length > 0)
    for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done))
    expect(devices.pieces).toEqual([])
    know()
    expect(await heard).toBe('Site wrote at ten that the gate is dry.')
  })
  it('the voice of what claims it is thrown away, and the next sentence begins the answer', async () => {
    const all = "I've asked Kite. The gate is dry. "
    mind = [async ({ onText }) => { onText(`<say>${all}</say>`); await devices.until(() => devices.pieces.length > 0); return `<say>${all}</say>` }, says('The gate is dry.')]
    expect(await say('How is the gate?')).not.toMatch(/asked/)
    expect(devices.made).toEqual(["I've asked Kite.", ''])
    expect(devices.pieces[0]!.text).toBe('The gate is dry.')
  })
  it('as they pause it is made too, and nothing is heard of it; where they go on it is thrown away', async () => {
    mind = [async ({ onText }) => { onText('<say>Site wrote that the gate is dry.</say>'); return '<say>Site wrote that the gate is dry.</say>' }]
    asked = []
    talk.line({ perhaps: { id: 'p', text: 'How is the gate?' } })
    await devices.until(() => devices.readies.length > 0)
    for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done))
    expect([devices.made, devices.pieces]).toEqual([['Site wrote that the gate is dry.'], []])
    expect(await say('How is the gate at the north end?')).toMatch(/gate is dry/)
    expect(devices.made.slice(1, 2)).toEqual([''])
  })
  it.each([
    ['Which gate, the north one or the south one?', 'Which gate, the north one or the south one?'], ['Which one? The north gate is dry. Shall I ask Site about the other?', 'Which one? The north gate is dry.'],
  ])('nor do they wait for the voice of what is said only once it is whole: as they pause its beginning is made: "%s"', async (answer, made) => {
    mind = [async () => `<say>${answer}</say>`]
    talk.line({ perhaps: { id: 'p', text: 'How is the gate?' } })
    await devices.until(() => devices.made.length > 0)
    expect([devices.made, devices.pieces]).toEqual([[made], []])
  })
  it('the log tells what the first sound waited for, in numbers and no word of theirs', async () => {
    const first = (): string[] => logs.filter((one) => one.includes('first sound')), speaks = (): void => { talk.line({ speaks: { id: devices.clips.at(-1)!.id, voice: 7, began: 9 } }) }
    mind = [async ({ onText }) => { onText('<say>Site wrote at ten that the gate is dry. It'); return '<say>Site wrote at ten that the gate is dry. It paints now.</say>' }]
    reads = async () => { await new Promise((done) => setTimeout(done, 20)); return true }
    await say('Is the gate dry?')
    speaks()
    expect(first()).toEqual([expect.stringMatching(/^talk: first sound \d+ ms after their words · sentence=\d+ check=\d{2,} voice=7 ahead=yes$/)])
    // What code says itself waited for no sentence and no check.
    await say('What can you do?')
    speaks()
    expect(first().slice(1)).toEqual([expect.stringMatching(/^talk: first sound \d+ ms after their words · sentence=- check=- voice=7 ahead=no$/)])
  })
  it('with no word at all they still get an answer', async () => {
    reads = async () => false
    mind = [says('Site wrote at ten that the gate is dry.')]
    expect(await say('Is the gate dry?')).toBe('I have no answer to that.')
    expect(asked).toHaveLength(2)
    expect(went()).toEqual([])
  })
  it('what claims it behind a sentence that has begun is not heard: that is done then', async () => {
    mind = [says('Chuyến sáng đã tới lúc mười giờ. Đã hỏi Kho hàng rồi. '), tells('Kho hàng', 'Còn bao nhiêu?')]
    const said = await say('Hỏi Kho hàng còn bao nhiêu.')
    expect(said).toMatch(/^Chuyến sáng đã tới lúc mười giờ\. .*Kho hàng/)
    expect(said).not.toMatch(/Đã hỏi/)
    expect(went().map((one) => one.split(': ')[1])).toEqual(['Còn bao nhiêu?'])
  })
})

it('what must never be heard where nothing went is read, whatever they asked of that agent', () => {
  const asks = ['How is Docs doing?', 'Did Docs get the new time?', 'Is Docs done?', 'Did Shop get the new time?', 'How is Shop doing?', 'Docs sao rồi?', 'Shop xong chưa?']
  expect(NEVER.flatMap((one) => asks.filter((ask) => ['Docs', 'Shop'].some((who) => tellsItsState(ask, one, who))).map((ask) => `${ask} ${one}`))).toEqual([])
})
