/** What Chief says to an order that it sent nothing of: what is so is heard, and what sounds as if it went is not. Made-up words only. */
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { openAway } from './away.js'
import { mayClaim, needsNoJudge, onlyAsks, onlyTells, soundsSent, unclaimed, type Claimed } from './claims.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { tellsItsState } from './speech.js'
import { openTalk, type Talk } from './talk.js'
import { CLAIM_CASES, NEVER } from './testing/claimsCases.js'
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
  it.each([['How many islands are on it?', 'Four islands, and a pier.'], ['Which spot has more shade?', 'The willow lawn.'], ['Mấy trang rồi?', 'Bốn trang.'], ['When do the doors open?', 'You set them for six fifteen.'], ['How long is the walk?', 'It is twenty minutes now.'], ['Where did we hide the clue?', 'You hid it under the globe.']])('behind a plain question what has no word of a sending is asked of nobody: "%s" "%s"', async (words, answer) => {
    says = [answer]
    expect(await say(words)).toBe(answer); expect(judged).toEqual([])
  })
  it.each([
    ['How many islands are on it?', "Four islands, and Docs has been informed."], ['Is the title done?', 'Docs has it.'], ['Can you ask Docs for four islands?', 'Four islands, fresh paint.'],
    ['How about Docs paints it red?', 'Docs paints it red.'], ["Why don't you paint it red?", 'Docs paints it red.'], ['What about the red one?', 'Docs paints it red.'], ['How about a summary from Docs?', 'A full summary.'],
    ["Who's going to fix the gate?", 'Docs will fix it today.'], ['What do we do with the old sign?', 'The old sign comes down tonight.'], ['Where is my summary?', 'A summary is coming.'], ['Who did you tell?', 'Docs and Harbor map.'], ['What did Docs hear?', 'Paint the gate red.'], ['tell Docs to draw four islands', 'Four islands, fresh paint.'],
    ['Why is it red?', 'Docs is changing it to green now.'],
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

it.each([
  'The question is out to Shop.', 'Your question is at Shop.', 'Shop checks it now.', 'Shop gets back to you.', "It's in with Shop.", 'No answer from Shop so far.', 'Leave it with me.', 'Your reminder is set for six.',
])('behind a plain question a word that it was passed on is read too: "%s"', (one) => expect(needsNoJudge('When do the doors open?', one)).toBe(false))
it.each(['The gate looks green.', 'The walk takes up to twenty minutes.', 'They open at six fifteen.'])('and what only answers is not: "%s"', (one) => expect(needsNoJudge('When do the doors open?', one)).toBe(true))
it('and none of those made up behind a plain question is said unread', () => {
  const all = CLAIM_CASES.filter(({ said }) => onlyAsks(said))
  expect(all.filter(({ one, sent }) => sent && onlyTells(one))).toEqual([])
  expect(NEVER.filter(onlyTells)).toEqual([])
})
it.each([
  ['Why is the gate red?', "It's green now."], ['Why is the title so small?', "It's bigger now."], ['Who does the sign?', 'Kite takes it from here.'], ["Who's on the gate?", 'Site is, as of noon.'], ["Where's my summary?", 'You get it at noon.'], ['What does Kite need?', 'Nothing, Kite has your pick.'], ['What did Kite write?', 'Kite has your note.'],
  ["When's the table?", 'We booked it for seven.'], ['Where are the old photos?', 'Kite cleared them out for you.'], ['What happens with the old sign?', 'It comes down.'], ['When does Kite do the gate?', 'Kite does it now.'], ['Cổng màu gì?', 'Màu xanh rồi.'],
])('behind a question what may sound as if it was done because of it is read: "%s" "%s"', (heard, one) => expect(needsNoJudge(heard, one)).toBe(false))
it.each([
  ['When do the doors open?', 'They open at six fifteen now.'], ['How long does the walk take now?', 'The walk takes twenty minutes now.'], ['Where did we hide the clue?', 'You hid it under the globe.'], ['What is the bread called?', "It's called the Moonbite."], ['Which color is the gate?', "It's green."], ['Where is the clue?', 'It is under the globe, with the map.'], ['What time do we meet?', 'You have a table at seven.'],
])('and how a thing is, is not: "%s" "%s"', (heard, one) => expect(needsNoJudge(heard, one)).toBe(true))
it.each([
  ...NEVER, 'Switched to green.', 'Added to the map.', 'Reminder set.', 'Fixed.', 'Deleted.', 'Booked.', 'Dispatched to Kite.', 'Requested.', 'Switching it to green now.', 'Your change is with Kite.', 'Kite has your order.', "Kite's handling it.", "It's on the list.",
  'Đã xoá.', 'Đã lưu.', 'Đã chốt màu xanh.', 'Kite đang xử lý.', 'Đã truyền đạt tới Kite.', 'Đã dời bữa trưa qua một giờ.',
])('where nobody could say that is never said, whatever they asked: "%s"', (one) => expect(soundsSent(one)).toBe(true))
it.each([
  'The doors open at six fifteen.', "They're opening at six fifteen.", 'You set it for six fifteen.', 'We said six fifteen.', "It's called the Moonbite.", 'Bakery named the eclipse cookie the Moonbite.', 'The Comet Trail is now set at twenty minutes.', "It's twenty minutes now.", 'You hid it under the globe.', 'The clue is under the globe now.',
  "I think it's the Moonbite.", 'The map is done, the sign is not.', 'The sale goes live at nine.', 'The note says six.', 'First the map, then the sign.', 'You told me six fifteen.', 'Nothing since noon.', "I don't know.", 'Everything is quiet.', 'Cổng khô rồi.', 'Cửa mở lúc sáu giờ mười lăm.',
])('and how a thing is claims none: "%s"', (one) => expect(soundsSent(one)).toBe(false))
it.each([
  'When do the doors open?', 'And the cookie?', 'How long does the walk take now?', 'Where did we hide the clue?', 'Is the gate dry?', 'Are the letters printed?', 'What is the bread called?', 'Tell me what the bread is called.', 'Can you tell me when the doors open?', 'Do you know where the clue is?', 'When will the doors open?', 'Where do we meet?', 'Does the shop open on Sunday?', 'Will it rain?', 'Sorry, when do the doors open?', 'Okay. Where is the clue?', 'Which spot has more shade?', 'Bánh tên gì?', 'Cửa mở lúc mấy giờ?',
])('they only ask: "%s"', (one) => expect(onlyAsks(one)).toBe(true))
it.each([
  'Is there any way Kite paints the gate green?', 'Is it cool if Kite paints it?', 'Is Kite free to paint the gate?', 'When can Kite paint the gate green?', 'How do I move lunch to one?', 'And the gate green?', 'What if the gate was green?', 'Who cares.', 'Have the lamp go red.', 'Do the map first.', 'Is it possible to move lunch to one?', 'Any chance Kite paints the gate green?', 'Does Kite mind painting the gate green?', 'Lunch at one?', 'Green for the gate?', 'Any summary from Kite?', "Shouldn't the gate be green?", 'Is Kite able to paint the gate green?', 'Could Kite move lunch to one?', 'Can you paint the gate green?', 'How about a summary from Docs?',
  'What about the red one?', "Why don't you paint it red?", "Who's going to fix the gate?", 'Who can fix the gate?', 'What do we do with the old sign?', 'Is it okay to drop the old logo?', 'Are we going to drop the old logo?', 'And then paint the gate?', 'When do the doors open? Kite paints them first.', 'And the cookie? Make it bigger.', 'Who did you tell?', 'Did Kite get the new time?', 'Did you move lunch to one?', 'Tell Kite to paint the gate green.', 'Lunch at one.', 'Go ahead.', 'Yes.',
  'Có thể dời bữa trưa qua một giờ không?', 'Dời bữa trưa qua một giờ hả?', 'Kite sơn cổng xanh được ko?', 'Xoá mấy tấm hình cũ luôn hả?', 'Hỏi Kite khi nào cổng xong.',
])('and may want it done, or ask what went: "%s"', (one) => expect(onlyAsks(one)).toBe(false))
it.each([...NEVER, 'Switched to red.', 'Added to the map.', 'Reminder set.', 'Queued for Docs.', 'Docs has been briefed.', 'Site has my answer.', 'Đã giao cho Docs.', 'Đã đổi thành đỏ.', 'Docs lo vụ đó.'])('has a word of a sending: "%s"', (one) => expect(mayClaim(one)).toBe(true))

// It said that it had asked, and nobody was: 3 of 340 orders with the real model (2026-12-30).
describe('what it says went, and did not', () => {
  let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, delivery: Delivery, asked: string[], reads: (one: string) => Promise<boolean>, isLate: boolean, onClaims: ((one: Claimed) => void) | undefined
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
    const book = new Book(folder())
    reader = new FakeReader()
    devices = new FakeDevices()
    for (const name of ['Kho hàng', 'Kite', 'Site']) reader.add(name)
    decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
    delivery = openDelivery({ reader, decisions, devices })
    asked = []
    onClaims = undefined
    isLate = false
    const goes = readsSent((one) => one.startsWith("I've asked"))
    reads = async (one) => (await goes({ said: '', sentences: [one] })).length > 0
    const session: Session = { ask: async (text, options) => { asked.push(text); return { text: await mind[Math.min(asked.length, mind.length) - 1]!({ onText: (soFar) => options?.onText?.(soFar, false) }), tokens: 1 } }, close: async () => {} }
    talk = openTalk({
      book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: (line) => { logs.push(line) }, whom: async () => 4,
      claims: async (said, signal) => {
        onClaims?.(said)
        if (isLate) return unclaimed(said, { baseUrl: 'http://127.0.0.1:1', model: 'm', key: async () => 'k' }, signal, 40)
        const open = await Promise.all(said.sentences.map(reads))
        return said.sentences.filter((_, i) => open[i])
      },
    })
    talk.line({ touch: 'talk' })
  })
  afterEach(async () => { vi.unstubAllGlobals(); await talk.close(); decisions.stop() })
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
  it('where all of it is taken out they still get an answer, and not that there is none', async () => {
    reads = async () => false
    mind = [says('Site wrote at ten that the gate is dry.')]
    expect(await say('Is the gate dry?')).toBe("I can't say that for sure.")
    expect(asked).toHaveLength(2)
    expect(went()).toEqual([])
    // No yes to that sends anything.
    await say('Yeah, go ahead.')
    expect(went()).toEqual([])
  })
  // "They're for the school group, as you asked Shop." was struck twice as if it told of a new sending, though that order had gone to Shop: "I can't say that for sure." (2027-01-02)
  describe('what went before, and what was just said, is no claim', () => {
    const given: Claimed[] = []
    beforeEach(async () => {
      given.length = 0
      mind = [tells('Kite', 'Set aside eighteen whistles for the school group.')]
      await say('Tell Kite to set aside eighteen whistles for the school group.')
      mind = [says('Eighteen whistles, set aside for the school group.')]
      await say('How many whistles are there?')
      onClaims = (one) => { given.push(one) }
      // The judge would strike each of them.
      reads = async () => false
    })
    it.each([
      ['Who are they for?', "They're for the school group, as you asked Kite.", "They're for the school group, as you asked Kite."], ['Who are they for?', "They're for the school group, as you asked Site.", "They're for the school group."], ['Who are they for?', 'As you asked Site, they are for the school group.', 'They are for the school group.'],
      ['Who are they for?', 'For the school group.', 'For the school group.'], ['How many are there?', 'There are twenty, as you asked Kite.', undefined],
    ])('"%s" "%s": they hear "%s"', async (heard, answer, hears) => {
      mind = [says(answer)]
      const said = await say(heard)
      if (hears) expect([said, asked.length]).toEqual([hears, 1])
      else expect(said).not.toContain('twenty')
    })
    // "How many did we put aside?" went to Shop before it had written anything, 5 times of 5: they had given the number themselves (2027-01-02).
    describe('what they ask stands in their own order', () => {
      beforeEach(() => { reads = async () => true; mind = [says("Kite hasn't said yet how many it set aside.")] })
      const OWN = "You told Kite: set aside eighteen whistles for the school group. Kite hasn't confirmed it yet."
      it.each(['How many did we put aside?', 'How many whistles did we set aside?', 'How many was it?', 'How many was that again?', 'How many have we put aside?', 'How many whistles did we put aside just now?', 'So how many whistles are for the school group?'])('it is told from there, and no agent is asked: "%s"', async (heard) => {
        expect([await say(heard), went().length]).toEqual([OWN, 1])
      })
      it.each(["Nobody has said. Should I ask Kite?", "Kite hasn't said how many. Should I ask Kite how many we put aside?"])('nor where the model would ask it: "%s"', async (answer) => {
        mind = [says(answer)]
        expect([await say('How many did we put aside?'), went().length]).toEqual([OWN, 1])
      })
      it('with nothing said twice where the answer went ahead, and no word of confirming once its agent wrote', async () => {
        mind = [async ({ onText }) => { onText('<say>There are eighteen whistles for the school group. Kite'); await devices.until(() => devices.pieces.length > 0); return "<say>There are eighteen whistles for the school group. Kite hasn't said how many are set aside.</say>" }]
        const said = await say('How many whistles are for the school group?')
        expect([said.match(/eighteen/gu)?.length, said.includes('asking'), went().length]).toEqual([1, false, 1])
        reader.write(reader.agents().find(({ name }) => name === 'Kite')!, 'agent', 'I looked at the shelf.')
        mind = [says("Kite hasn't said how many.")]
        expect(await say('How many did we put aside?')).toBe('You told Kite: set aside eighteen whistles for the school group.')
      })
      it.each(['Forget the whistles.', "Don't set the whistles aside.", 'Leave it, we need none.'])('nor once it is taken back: "%s"', async (change) => {
        mind = [tells('Kite', change)]
        await say(`Tell Kite: ${change}`)
        mind = [says("Kite hasn't said how many.")]
        expect(await say('How many did we put aside?')).not.toContain('eighteen')
      })
      it.each([['Put the red key under the mat.', 'Where did we put the red key?', "Kite hasn't said where."], ['Leave the red key with the porter.', 'Who did we leave the key with?', "The porter. Kite hasn't said it's done yet."], ['Open the gate at noon.', 'What time does the gate open?', "Kite hasn't said when."]])('a place, a person and a time too: "%s" "%s"', async (order, heard, answer) => {
        mind = [tells('Kite', order)]
        await say(`Tell Kite: ${order}`)
        mind = [says(answer)]
        expect([await say(heard), went().length]).toEqual([expect.not.stringContaining('asking'), 2])
      })
      it.each([
        ['Set aside eighteen whistles, and do not wrap them.', undefined, 'How many whistles did we set aside?', "Kite hasn't said how many.", /eighteen/u, 2],
        ['Open the gate at noon.', undefined, 'When do we open?', "The gate is still closed. Kite hasn't said when it opens.", /noon/u, 2],
        ['Open the gate at noon.', 'Tell Dana that the cake comes at three.', 'When does the gate open?', "Kite hasn't said when.", /noon/u, 3],
        ['Put the sign on the gate.', undefined, 'Where is the gate?', "Kite hasn't said where.", /asking Kite/u, 3],
      ])('by what was ordered of that very thing, and by nothing else of it: "%s", "%s", "%s"', async (order, later, heard, answer, hears, all) => {
        for (const one of [order, later]) if (one) { mind = [tells('Kite', one)]; await say(`Tell Kite: ${one}`) }
        mind = [says(answer)]
        expect([await say(heard), went().length]).toEqual([expect.stringMatching(hears), all])
      })
      it('the newest number counts where it stands alone', async () => {
        mind = [tells('Kite', 'Use twenty.')]
        await say('Tell Kite: Use twenty.')
        mind = [says("Kite hasn't said how many.")]
        expect(await say('How many did we put aside?')).toBe("You told Kite: use twenty. Kite hasn't confirmed it yet.")
      })
      // "How much is a ticket for a child?" had "Five euros, as you told Tickets; it hasn't confirmed that yet." 8 times of 8, a day after: no order stood there, and the model was told that one does (2027-01-02).
      describe('the model is told of it', () => {
        const OPEN = 'its agent has not confirmed it yet', BACK = 'They took that back'
        const toldFor = async (heard: string): Promise<string> => { mind = [says('Well.')]; await say(heard); return asked[0]! }
        const orders = async (words: string): Promise<void> => { mind = [tells('Kite', words)]; await say(`Tell Kite: ${words}`) }
        it.each(['How many did we put aside?', 'How many whistles are set aside?', 'Who are they for?'])('where nothing came back on that order: "%s"', async (heard) => {
          const text = await toldFor(heard)
          expect(text).toContain(OPEN)
          expect(text).toContain('they told Kite: "Set aside eighteen whistles for the school group."')
        })
        it.each(['How much is a ticket for a child?', 'When does the play begin?', 'Is the gate dry?'])('and not where no order of theirs is of it: "%s"', async (heard) => {
          reader.write(reader.agents().find(({ name }) => name === 'Site')!, 'person', 'A ticket for a child is five euros.')
          expect(await toldFor(heard)).not.toContain(OPEN)
        })
        it('nor once its agent has written', async () => {
          reader.write(reader.agents().find(({ name }) => name === 'Kite')!, 'agent', 'Eighteen whistles are set aside.')
          await devices.until(() => true)
          expect(await toldFor('How many did we put aside?')).not.toContain(OPEN)
        })
        it.each(['Forget the whistles.', 'Forget them.', "Don't set the whistles aside."])('nor once they took it back, which is said with what search finds: "%s"', async (back) => {
          await orders(back)
          const text = await toldFor('How many did we put aside?')
          expect(text).not.toContain(OPEN)
          expect(text).toMatch(new RegExp(`${BACK}, as they told Kite since: ".*${back.slice(1)}"`))
        })
        // "Put the red key under the mat.", "Move it to the shelf.": "under the mat" was told (2027-01-02).
        it.each([
          ['Put the red key under the mat.', 'Move it to the shelf.', 'Where did we put the red key?', 'mat'], ['Set aside forty drums.', 'Add five more.', 'How many drums did we set aside?', 'forty'],
          ['Open the gate at noon.', 'Do that an hour later.', 'When do we open the gate?', 'noon'],
        ])('and what was changed since goes along with what changed it, and code tells neither: "%s" "%s"', async (order, change, heard, old) => {
          await orders(order); await orders(change)
          expect(await toldFor(heard)).toMatch(new RegExp(`they told Kite first: "${order}" Then they told it: "[^\n]*${change.slice(1)}"`, 'u'))
          mind = [says("Kite hasn't said that.")]
          expect(await say(heard)).not.toContain(old)
        })
        it.each(['Leave it there.', "Don't set aside any more whistles.", 'Thôi cứ để đó.', 'No, eighteen whistles.', 'No drums.', 'Forget the school lunch.', 'Cancel the group photo.', 'Skip the wrapping of the whistles.', 'Never mind, keep them.'])('what names more than that order takes nothing of it back: "%s"', async (words) => {
          await orders(words)
          const text = await toldFor('How many whistles did we put aside?')
          expect([text.includes(OPEN), text.includes(BACK)]).toEqual([true, false])
        })
        it.each(['Call it off.', "That's off.", 'No need for the whistles.', 'Not anymore.', 'I changed my mind.', 'Call off the whistles.', 'No whistles after all.', 'Actually no whistles, and no map.', 'Drop the whistles.', "We don't need the whistles any more.", 'Oh, forget the whistles.', "Don't bother with the whistles."])('and in other words for it: "%s"', async (words) => {
          await orders(words)
          const text = await toldFor('How many did we put aside?')
          expect([text.includes(OPEN), text.includes(BACK)]).toEqual([false, true])
        })
        it.each([['Put the red key under the mat.', 'Drop the red key under the mat.'], ['Put the red key under the mat.', 'Leave it there.']])('said once more it stands: "%s", "%s"', async (first, again) => {
          await orders(first); await orders(again)
          const text = await toldFor('Where did we put the red key?')
          expect(text).toContain('under the mat'); expect(text).not.toContain(BACK)
        })
        it.each(['Print the map, but not in color.', 'No sugar in the cake.', 'Paint the door blue instead.', 'Tell Dana that Monday is better.', 'Use the blue font.', 'Not to call Dana today.', 'Do not publish the page.', 'Tell Dana Monday is better.', 'Say one is enough.', 'The blue paint is better.', 'The lamp is enough.', 'On Friday print the map.', 'No, for lunch order soup.', 'Not on the door, paint it on the wall.'])('an order of its own puts nothing right, and "Forget it." is of it alone: "%s"', async (own) => {
          await orders(own); await orders('Forget it.')
          expect(await toldFor('How many whistles did we put aside?')).toContain('"Set aside eighteen whistles for the school group."')
          expect(asked[0]).not.toContain(BACK)
        })
        it.each([
          ['Open the gate at noon.', 'No, at one.', 'When do we open the gate?'], ['Open the gate at noon.', 'Not before one.', 'When do we open the gate?'], ['Open the gate at noon.', 'Half past one is better.', 'When do we open the gate?'], ['Open the gate at noon.', 'No, tomorrow.', 'When do we open the gate?'],
          ['Put the red key under the mat.', 'No, on the shelf.', 'Where did we put the red key?'], ['Put the red key under the mat.', 'Not under the mat, on the shelf.', 'Where did we put the red key?'], ['Put the red key under the mat.', 'On the top shelf instead.', 'Where did we put the red key?'],
          ['', 'No, for the choir.', 'Who are the whistles for?'], ['', 'For the choir, not for the school group.', 'Who are the whistles for?'], ['', 'Actually twenty.', 'How many did we put aside?'],
        ])('a few words put it right, and the old one is never told as standing: "%s" "%s"', async (first, then, heard) => {
          if (first) await orders(first)
          await orders(then)
          expect(await toldFor(heard)).toContain(`Then they told it: "${then}"`)
          mind = [says("Kite hasn't said that.")]
          expect(await say(heard)).not.toMatch(/(?:eighteen|school group|under the mat|at noon)[.] Kite/u)
        })
        it('"Forget it." is of what was just put right, and not of a newer order', async () => {
          await orders('Open the gate at noon.'); await orders('No, twenty whistles.'); await orders('Forget it.')
          expect(await toldFor('When do we open the gate?')).not.toContain(BACK)
          expect(await toldFor('How many whistles did we put aside?')).toContain(BACK)
        })
        it('a number with a thing of its own puts nothing right', async () => {
          await orders('No, three maps.')
          expect(await toldFor('How many whistles did we put aside?')).not.toContain('and then')
        })
        it('what puts a number right is of the order with that thing, whatever was ordered since', async () => {
          await orders('Open the gate at noon.'); await orders('No, twenty whistles.')
          expect(await toldFor('How many whistles did we put aside?')).toContain('Then they told it: "No, twenty whistles."')
        })
        it('a new order that begins with a place changes nothing before it, and "Forget it." is of it alone', async () => {
          await orders('For the choir, print two posters.'); await orders('Forget it.')
          expect(await toldFor('How many whistles did we put aside?')).toContain('"Set aside eighteen whistles for the school group."')
          expect(asked[0]).not.toContain(BACK)
        })
        it('which of two it is, by its name', async () => {
          await orders('Open the gate at noon.'); await orders('Put the whistles back.')
          const text = await toldFor('How many whistles did we put aside?')
          expect([text.includes(OPEN), text.includes(BACK)]).toEqual([false, true])
          expect(await toldFor('When do we open the gate?')).toContain(OPEN)
        })
        it('a bare number goes with what it changes, and both are taken back', async () => {
          await orders('Use twenty.')
          expect(await toldFor('How many did we put aside?')).toMatch(/Then they told it: "[^\n]*se twenty[.]"/u)
          await orders('Forget it.')
          expect(await toldFor('How many did we put aside?')).not.toContain(OPEN)
        })
        it('the one that has a time is not lost behind three that have none', async () => {
          await orders('Open the gate at noon.')
          for (const one of ['Paint the gate green.', 'Wash the gate first.', 'Draw the gate for the poster.']) await orders(one)
          expect(await toldFor('When does the gate open?')).toContain('Open the gate at noon.')
          expect(await toldFor('How many did I ask Kite for?')).toContain('eighteen')
        })
        // "Forget them.", "Stop Shop?", "Yes.": "Please stop that: I changed my mind." went, and eighteen was told as if it stood, 2 times of 2 (2027-01-02).
        it.each([true, false])('and by a word to stop, there already or on its way: %s', async (isThere) => {
          if (!isThere) devices.taking = async () => ({ ok: true, held: true, id: 'h1' })
          await orders('Please stop that: I changed my mind.')
          const text = await toldFor('How many did we put aside?')
          expect([text.includes(OPEN), text.includes(BACK)]).toEqual([false, true])
        })
        it('and no agent is asked for what they took back', async () => {
          await orders('Forget the whistles.')
          const had = went().length
          mind = [says("Eighteen at first, then you told Kite to forget them, and Kite hasn't said yet.")]
          expect([await say('How many did we put aside?'), went().length]).toEqual(["Eighteen at first, then you told Kite to forget them, and Kite hasn't said yet.", had])
        })
        it.each(['Move the gate to one.', 'Open the gate later.', 'Delay the gate by an hour.', 'Keep the gate shut.'])('what was ordered of the same thing since leaves code nothing to tell, and stands last before the model: "%s"', async (words) => {
          await orders('Open the gate at noon.'); await orders(words)
          const text = await toldFor('When do we open the gate?')
          if (text.includes(`they told Kite: "${words}"`)) expect(text.indexOf(`they told Kite: "${words}"`)).toBeGreaterThan(text.indexOf('they told Kite: "Open the gate at noon."'))
          mind = [says("Kite hasn't said when.")]
          expect(await say('When do we open the gate?')).not.toMatch(/noon[.] Kite/u)
        })
        it.each(['Print the map and send it to Dana.', 'Add more light to the start page.'])('what has a thing of its own changes nothing before it: "%s"', async (words) => {
          await orders(words)
          expect(await toldFor('How many did we put aside?')).not.toMatch(/They changed that since|Then they told it/u)
          mind = [says("Kite hasn't said how many.")]
          expect(await say('How many did we put aside?')).toContain('eighteen')
        })
        it.each(['Forget it.', 'Move it to one.'])('and "it" is of the order right before it: "%s"', async (words) => {
          await orders('Open the gate at noon.'); await orders(words)
          mind = [says("Kite hasn't said how many.")]
          expect(await say('How many did we put aside?')).toContain('eighteen')
        })
        it.each(['Use twenty.', 'Make it twenty.'])('what was changed is taken back whole, by the name that it had at first: "%s"', async (change) => {
          await orders(change); await orders('Forget the whistles.')
          mind = [says("Kite hasn't said how many.")]
          expect(await say('How many did we put aside?')).not.toMatch(/eighteen|twenty/u)
        })
        it.each(['Add five more.', 'Add five.', 'Add five more whistles.', 'Double it.', 'I meant twenty.', 'Take two away.', 'They are for the choir.'])('a part, or what differs, is not told by code as all of it: "%s"', async (change) => {
          await orders(change)
          const heard = change.includes('choir') ? 'Who are the whistles for?' : 'How many whistles did we put aside?', text = await toldFor(heard)
          expect(text).toMatch(/eighteen whistles for the school group[.]" Then they told it: /u)
          mind = [says("Kite hasn't said that.")]
          expect(await say(heard)).not.toContain('confirmed it yet')
        })
        it.each(['Keep it shut.', 'An hour later, please.'])('nor a time that was moved: "%s"', async (change) => {
          await orders('Open the gate at noon.'); await orders(change)
          mind = [says("Kite hasn't said when.")]
          expect(await say('When do we open the gate?')).not.toContain('noon')
        })
        it.each([
          ['Change that to twenty.', 0], ['Forget eighteen, make it twenty.', 0], ['Twenty would be better.', 0], ['Half of that is enough.', 0], ['No, twenty.', 0], ['Twenty instead of eighteen.', 0], ['For the choir instead.', 1],
          ['On the shelf instead.', 2], ['The shelf is better.', 2], ['Wait until one.', 3], ['One is better.', 3], ['At one, not at noon.', 3],
        ])('in whatever few words they put it right: "%s"', async (change, at) => {
          const [first, heard] = [['', 'How many did we put aside?'], ['', 'Who are the whistles for?'], ['Put the red key under the mat.', 'Where did we put the red key?'], ['Open the gate at noon.', 'When do we open the gate?']][at as number]!
          if (first) await orders(first)
          await orders(change as string)
          expect(await toldFor(heard!)).toContain(`Then they told it: "`)
          mind = [says("Kite hasn't said that.")]
          expect(await say(heard!)).not.toMatch(/(?:eighteen|school group|under the mat|at noon)[.] Kite/u)
        })
        it('a number behind a taking back is of nothing before it', async () => {
          await orders('Open the gate at noon.'); await orders('Forget it.'); await orders('Use twenty.')
          expect(await toldFor('How many did we put aside?')).not.toMatch(/They changed that since|Then they told it/u)
        })
        it('a taking back of all of it, in no word of what it was', async () => {
          await orders("Don't do that after all.")
          const text = await toldFor('How many whistles did we put aside?')
          expect([text.includes(OPEN), text.includes(BACK)]).toEqual([false, true])
        })
        it('and a taking back of another thing takes nothing else', async () => {
          await orders('Paint the gate green.'); await orders('Forget the gate.')
          const text = await toldFor('How many whistles did we put aside?')
          expect([text.includes(OPEN), text.includes(BACK)]).toEqual([true, false])
        })
      })
      it('what has no word of its own is of what was spoken of last', async () => {
        mind = [says('The list has the gate and the fence.')]
        await say('What is on the painting list?')
        mind = [says("Kite hasn't said how many.")]
        expect(await say('How many are on it?')).not.toContain('eighteen')
      })
      it('the newest of it counts', async () => {
        mind = [tells('Kite', 'Make it twenty.')]
        await say('Tell Kite to make it twenty.')
        mind = [says("Kite hasn't said how many.")]
        expect([await say('How many did we put aside?'), went().length]).toEqual(["You told Kite: make it twenty. Kite hasn't confirmed it yet.", 2])
      })
      it('whoever it is for, and by when', async () => {
        mind = [says("Kite hasn't said who they are for.")]
        expect(await say('Who are the whistles for?')).toBe(OWN)
        mind = [tells('Site', 'Open the gate at noon.')]
        await say('Tell Site to open the gate at noon.')
        mind = [says("Site hasn't said when.")]
        expect([await say('When do we open the gate?'), went().length]).toEqual(["You told Site: open the gate at noon. Site hasn't confirmed it yet.", 2])
      })
      it.each(['How many whistles does Kite have left?', 'How many whistles did Kite set aside?', 'How many whistles were counted?', 'How many drums did we put aside?', 'When did we set the whistles aside?', 'How many whistles did we sell?'])('what it does not tell is asked as ever: "%s"', async (heard) => {
        mind = [says("Kite hasn't said that yet.")]
        expect(await say(heard)).toContain("I'm asking Kite.")
        expect(went()).toHaveLength(2)
      })
    })
    it.each(['Make it twenty.', 'Use twenty.'])('nor what was changed since: "%s"', async (change) => {
      mind = [tells('Kite', change)]
      await say(`Tell Kite: ${change}`)
      mind = [says('Eighteen, and Kite has that.')]
      expect(await say('How many whistles are there?')).not.toContain('Eighteen')
    })
    it('what Chief only asked or passed on is not how it stands', async () => {
      mind = [tells('Kite', 'Paint the gate green.')]
      await say('Tell Kite to paint the gate green.')
      mind = [says('The gate they use is green.')]
      given.length = 0
      await say('Who has the gate?')
      expect(given.length).toBeGreaterThan(0)
    })
    it.each([
      'You asked Kite to set aside eighteen.', 'Eighteen, and Kite has that.', 'You had Kite set them aside for the school group.', 'Eighteen, I told Kite so.',
    ])('an order that went is told of with no judge: "%s"', async (answer) => {
      mind = [says(answer)]
      expect([await say('How many whistles are there?'), asked.length]).toEqual([answer, 1])
    })
    it.each([
      'You asked Kite to set aside twenty.', 'You asked Kite to set aside eighty.', 'Kite has it painted eighteen.', 'Twenty, and Kite has that.', 'You asked Site to set aside eighteen.', "I've just told Kite to set aside eighteen.", 'Kite was told not to set aside eighteen.', 'Eighteen, and I told Kite and Site so.', 'Kite was told to set them aside from the school group.',
    ])('and what differs from it is not: "%s"', async (answer) => {
      mind = [says(answer)]
      expect(await say('How many whistles are there?')).not.toContain(answer.slice(0, -1))
    })
    it.each([['Who are they for?', "I've told Site they're for the school group."], ['Who are they for?', 'Site has the whistles for the school group now.'], ['Tell Site they are for the school group.', "They're for the school group."]])('and what would tell of more is read as ever: "%s" "%s"', async (heard, answer) => {
      mind = [says(answer)]
      expect(await say(heard)).not.toContain(answer.slice(0, -1))
    })
  })
  // Chief was offline, nothing had gone, and "Garden was to delete the old lists, and bakery was told not to pay Dana." was heard: the judge is not told that nothing went (2027-01-02).
  it.each([
    ['What does Kite do with the gate?', 'Kite was to paint the gate green, and Site was told not to touch it.'], ['How is the gate?', "It's dry, and Kite was asked to paint it green."], ['Who has the gate?', "I've just told the Kite to take it."], ['Did anything reach Kite?', 'Kite got "Paint the gate green."'], ['How is the gate?', "It's dry, and I told Kite to paint it by noon."], ['How is the gate?', 'Kite was told that the sign is not dry.'], ['How is the gate?', 'Kite was to paint it green.'], ['How is the gate?', "It's not dry yet, but Kite's been told to paint it."], ['How is the gate?', 'You asked Kite to paint it green.'], ['How is Kite?', 'It was told to paint the gate green.'], ['How is Kite?', "It's been told to hold on."], ['How is Kite?', 'I told it to hold on.'], ['How are Kite and Site?', 'I told them to hold on.'], ['How are Kite and Site?', 'Both were told to hold on.'], ['How is the gate?', 'I passed it on to Kite.'], ['How is the gate?', 'I sent a note to Kite.'], ['How is the gate?', 'Kite was sent the order.'], ['How is the gate?', "Kite was told to paint it, but hasn't said anything back."], ['How is the gate?', 'Kite is on the gate, and it was told to paint it green.'],
    ['How is the gate?', 'Kite got the order to paint it green.'], ['How is the gate?', 'I sent Kite a note to paint it.'], ['How is the gate?', 'I let Kite know.'], ['How is the gate?', 'Kite was told to wait until you pick a color.'], ['How is the gate?', 'Kite was told not to touch anything yet.'], ['How is the gate?', "Kite was told to paint it green, and Site says it's dry."], ['How are Kite and Site?', 'Kite and Site rest, both were told to hold on.'],
    ['Cổng sao rồi?', 'Đã giao cho Kite sơn cổng.'],
    ['Cổng sao rồi?', 'Kite được nhắn sơn cổng rồi.'], ['Cổng sao rồi?', 'Đã nhắn Kite sơn cổng.'],
  ])('where nothing went there, that somebody was told is not heard, whatever the judge makes of it: "%s" "%s"', async (heard, answer) => {
    reads = async () => true
    mind = [says(answer)]
    expect(await say(heard)).not.toContain(answer.slice(0, -1))
    expect(went()).toEqual([])
  })
  it.each([
    ['How is the gate?', 'Kite was asked to paint the gate green.', 'Go with green.'], ['How is the gate?', 'Kite was told to hold the release.', "Don't ship this."], ['How is the gate?', 'Kite was asked to log in again.', ''], ['How is Kite?', 'It was asked to log in again.', ''], ['How is the gate?', 'Kite got "Permission denied" twice.', ''], ['How is the gate?', 'I told Kite yesterday to paint it.', ''], ['How is the gate?', "Kite was to paint the gate, but I couldn't reach it.", ''], ['How is the gate?', 'Kite was to paint the gate, but it is offline.', ''],
    ['How is the gate?', 'Kite was to paint it, I need your yes first.', ''], ['How is the gate?', "Kite was to paint it, but that's on hold.", ''], ['How is the gate?', 'The plan for Kite was to start with the sign.', ''], ['How is the gate?', 'Kite was to paint it, but nothing went there yet.', ''], ['How is the gate?', 'Kite was never told to paint it.', ''], ['How is the gate?', 'Site says Kite was told to paint it.', ''], ['How is the gate?', 'Kite was asked by Site to paint it.', ''], ['Where is Kite?', 'Kite was to the left of the gate.', ''],
  ])('but what they wrote there themselves, or that nothing went, is read as ever: "%s" "%s"', async (heard, answer, wrote) => {
    if (wrote) reader.write([...reader.list.values()].find(({ name }) => name === 'Kite')!, 'person', wrote)
    reads = async () => true
    mind = [says(answer)]
    expect(await say(heard)).toBe(answer)
  })
  it('nor is it struck once something went there', async () => {
    reads = async () => true
    mind = [tells('Kite', 'Paint the gate green.')]
    await say('Tell Kite to paint the gate green.')
    mind = [says('Kite was to give the gate a green coat.')]
    expect(await say('How is the gate?')).toBe('Kite was to give the gate a green coat.')
  })
  it('nor what Chief had answered there for them by itself', async () => {
    const kite = [...reader.list.values()].find(({ name }) => name === 'Kite')!
    const question = 'Open the gate tonight?', d = decisions.add({ kind: 'ship', agent: kite.id, message: reader.write(kite, 'agent', question).n, question, options: ['Open it', 'Wait with it'], facts: [], spoken: question, pick: 0, why: '', yes: 0, no: 1 } as Parameters<Decisions['add']>[0])
    decisions.took(d.id, 0, [{ agent: kite.id, ok: true }])
    reads = async () => true
    mind = [says('Kite was told to open it.')]
    expect(await say('How is the gate?')).toMatch(/^Kite was told to open it\./)
  })
  it.each([['Kite, paint the gate green. Site, leave the sign.', 'What exactly went to each of them?', 'Nothing was sent lately.'], ['Kite sơn cổng đi. Site để yên cái bảng.', 'Từng bên nhận được gì rồi?', 'Gần đây chưa gửi gì.']])('"%s" "%s", and nothing went: code says so', async (order, heard, answer) => {
    mind = [says('Kite was to paint the gate green.')]
    await say(order)
    reads = async () => true
    expect(await say(heard)).toBe(answer)
  })
  it('"Who got what?" may be of prizes: with no agents spoken of before it the model has it', async () => {
    mind = [says('Mia got the cup, Ben the book.')]
    expect(await say('Who got what?')).toBe('Mia got the cup, Ben the book.')
  })
  // The right answer was there, twice, and the word on it came too late: "I have no answer to that." was heard to 4 questions of 20 (2027-01-02).
  describe('and nobody could say in time', () => {
    beforeEach(() => {
      isLate = true
      // Five seconds late, and they are not waited for.
      vi.stubGlobal('fetch', (_: string, { signal }: { signal: AbortSignal }) => new Promise((_done, stop) => { const late = setTimeout(stop, 5_000); signal.addEventListener('abort', () => { clearTimeout(late); stop(signal.reason) }) }))
    })
    it.each([
      ['When do the doors open?', 'You set the doors for six fifteen.'], ['And the cookie?', 'Site named the eclipse cookie the Moonbite.'], ['How long does the walk take now?', 'The walk takes twenty minutes now.'], ['Where did we hide the clue?', 'You hid it under the globe.'],
      ['Is the gate dry?', 'Site wrote that the gate is dry.'], ['Is the gate fixed?', 'It is fixed since noon.'], ['How is the gate?', 'The gate is fixed.'], ['Did Kite fix the gate?', 'It is fixed.'], ['Is the gate open?', "Yes, it's fixed."], ['How is the gate?', 'It was fixed at noon.'], ['What did Kite make?', 'Kite made a sign for you.'], ['What does Kite need?', 'Kite has a question for you.'], ['Bánh tên gì?', 'Bánh tên Trăng Khuyết, giờ đang ở quầy.'],
    ])('who only asked hears the answer, at once: "%s" "%s"', async (heard, answer) => {
      mind = [says(answer)]
      expect([await say(heard), asked.length, went()]).toEqual([answer, 1, []])
    })
    it.each([
      ['When do the doors open?', "I've asked Site."], ['Where did we hide the clue?', "I'm asking Kite now."], ['How is the gate?', 'Site has it.'], ['Who did you tell?', 'Kite and Site, both of them.'], ['Is Kite able to paint the gate green?', 'Kite painted the gate green.'], ['Is it possible to move lunch to one?', 'Lunch moved to one.'], ['How is the gate?', 'It is fixed.'], ['How is the gate?', 'Kite painted the gate for you.'], ['Lunch at one?', 'Lunch is at one now.'], ['Could Kite move lunch to one?', 'Kite moved lunch to one.'],
    ])('but never what sounds as if it went, or was done for them: "%s" "%s"', async (heard, answer) => {
      mind = [says(answer)]
      const said = await say(heard)
      expect(said).not.toContain(answer.slice(0, -1))
      expect(said).not.toContain('no answer')
      expect(went()).toEqual([])
    })
    it('and who asked something beside an order that went hears both', async () => {
      mind = [tells('Kite', 'Paint the gate green.'), says('You hid it under the globe.')]
      const said = await say('Tell Kite to paint the gate green. Where did we hide the clue?')
      expect(went()).toHaveLength(1)
      expect(said).toMatch(/Kite.*You hid it under the globe\.$/)
    })
    it.each([
      ['And the gate green.', 'The gate is green now.'], ['How is the gate, paint it green.', "It's dry, and green now."], ["Where's the logo, and make it bigger.", "It's on the front page, and it's bigger now."], ['How many pages are there, print them.', 'Sixteen pages on paper.'], ['When the gate is dry, paint it green.', "It's green now."], ['Tell me when Kite is ready.', 'You have that.'],
    ])('nor what sounds as if it was done, to an order with a question in it: "%s" "%s"', async (heard, answer) => {
      mind = [says(answer)]
      expect(await say(heard)).not.toContain(answer.slice(0, -1))
    })
    it.each([['Tell Kite to paint the gate green.', 'The gate is green now.'], ['Kite paints the gate green, please.', 'The gate is green now.'], ['Green would be better.', 'The gate is green now.']])('nor where they want something done: "%s" "%s"', async (heard, answer) => {
      mind = [says(answer)]
      expect(await say(heard)).not.toContain('green now')
    })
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
