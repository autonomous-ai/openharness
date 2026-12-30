/** "Is it ready?", with several agents at work and none of them named: it was answered of the one that Chief had last sent something to, however long
 *  ago, or of any that the model took (2026-12-30). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import type { Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import { tongueOf } from './heard.js'
import { asksReady } from './plain.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, familiarPro, folder, ordinaryDesk } from './testing/fakes.js'
import { whoseWork } from './whose.js'

const UP = 'The new page is up.', UP_VI = 'Trang mới lên rồi.'
const MINUTE = 60_000, pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, dir: string, asked: string[], voices: number
let up = UP
let site: ChiefAgent, docs: ChiefAgent, shop: ChiefAgent
const start = async (): Promise<void> => {
  const book = new Book(dir), session: Session = { ask: async (text) => { asked.push(text); return { text: `<say>[calm] ${text.includes('Answer in Vietnamese') ? up === UP ? UP_VI : up.endsWith('nào?') ? up : 'Nó lên rồi. Muốn xem không?' : up}</say>`, tokens: 1 } }, close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, session, log: () => {} })
  talk.line(familiarPro)
  talk.line({ locked: false })
}
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 30, 10, 0) })
  dir = folder()
  reader = new FakeReader()
  devices = new FakeDevices()
  ;[site, docs, shop] = ['Site', 'Docs', 'Shop'].map((name) => reader.add(name, { state: 'working' })) as [ChiefAgent, ChiefAgent, ChiefAgent]
  asked = []
  up = UP
  voices = 0
  decisions = await ordinaryDesk({ book: new Book(dir), reader, model: 'm', log: () => {} })
  await start()
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
const say = async (text: string): Promise<string> => { const from = devices.clips.length; talk.line({ heard: { id: `v${++voices}`, text } }); await pass(100); return devices.clips.slice(from).map((clip) => clip.text).join(' ') }
const taps = async (): Promise<void> => { talk.line({ touch: 'talk' }); await pass(50) }
/** They write to it themselves, and that long goes by. */
const writes = async (agent: ChiefAgent, ms = 5 * MINUTE): Promise<void> => { reader.write(agent, 'person', 'make the button a bit larger please', { state: 'working' }); await pass(ms) }
const meant = (): string | undefined => /By "[^"]+" they mean ([^:]+): do not ask/u.exec(asked.at(-1) ?? '')?.[1]

describe('"Is it ready?" with nobody named', () => {
  it('is of the one agent that they asked for something in the last hour, whatever else is at work', async () => {
    await writes(site, 70 * MINUTE)
    await writes(docs)
    await taps()
    expect(await say('Is it ready?')).toBe(UP)
    expect([asked.length, meant(), devices.sends]).toEqual([1, 'Docs', []])
  })
  it.each([['Is it ready?', 'Which one, Docs or Site?', 'Docs.'], ['Is that done yet?', 'Which one, Docs or Site?', 'the docs one'], ['Xong chưa?', 'Docs hay Site?', 'Docs'], ['Cái đó xong chưa?', 'Docs hay Site?', 'con Docs đi']])('"%s" where two fit: they are asked "%s", and "%s" is whom they mean', async (words, which, theirs) => {
    await writes(site)
    await writes(docs)
    await taps()
    expect(await say(words)).toBe(which)
    expect(asked).toEqual([])
    expect([UP, UP_VI]).toContain(await say(theirs))
    expect([asked.length, meant(), devices.sends]).toEqual([1, 'Docs', []])
    expect(asked[0]).toContain(`They said: "${words}"`)
  })
  it.each([['Both.', 'Docs and Site'], ['Docs?', 'Docs'], ['No, Shop.', 'Shop'], ['the second one', 'Site']])('"%s" to that is %s', async (words, whom) => {
    await writes(site)
    await writes(docs)
    await taps()
    await say('Is it ready?')
    await say(words)
    expect([meant(), devices.sends]).toEqual([whom, []])
  })
  it('and who lets it be, or asks something else, is not held to it', async () => {
    await writes(site)
    await writes(docs)
    await taps()
    await say('Is it ready?')
    await say('Never mind.')
    expect([asked, devices.sends]).toEqual([[], []])
    await say('Is it ready?')
    await say('How is Shop?')
    expect([meant(), devices.sends]).toEqual([undefined, []])
  })
  it('is of the one that was just spoken of, before all that they asked for', async () => {
    await writes(shop)
    await writes(docs)
    await taps()
    await say('How is Site?')
    await say('Is it ready?')
    expect(meant()).toBe('Site')
  })
  it('is answered from what went through Chief, where that is the one, and not where it is another', async () => {
    await taps()
    await say('Tell Docs to use the blue picture.')
    talk.line({ over: 'silence' })
    await pass(15 * MINUTE)
    await taps()
    expect(await say('Is it done?')).toBe('Docs has your word, and is still at work.')
    expect(asked).toEqual([])
    talk.line({ over: 'silence' })
    await pass(50 * MINUTE)
    await writes(site, 15 * MINUTE)
    await taps()
    await say('Is it done?')
    expect(meant()).toBe('Site')
  })
  it('and what they typed to that one since is what they mean, not what went before it', async () => {
    await taps()
    await say('Tell Docs to use the blue picture.')
    talk.line({ over: 'silence' })
    await pass(15 * MINUTE)
    await writes(docs, 15 * MINUTE)
    await taps()
    expect(await say('Is it done?')).toBe(UP)
    expect(meant()).toBe('Docs')
  })
  it('with a question before them is of that, and is never asked back', async () => {
    await taps()
    await say('Tell Docs to use the blue picture.')
    await writes(shop)
    const d: Decision = decisions.add({ kind: 'design', agent: site.id, message: reader.write(site, 'agent', 'Print it?').n, question: 'Print the poster?', options: ['Yes, print it', 'No'], facts: ['The ink is dry.'], spoken: 'The poster is done. Print it?', pick: 0, why: 'x', yes: 0, no: 1, topic: 'Poster' })
    talk.line({ touch: 'next', decision: d.id }); await pass(50)
    expect(await say('Is it ready?')).not.toMatch(/^(?:Which one|Docs has)/)
    expect(asked.at(-1)).toContain('They were just asked')
    expect(decisions.get(d.id)!.how).toBeUndefined()
    expect(devices.sends).toHaveLength(1)
  })
  it.each(['Docs.', 'Docs, I think.', 'I mean Docs.', 'The Docs page.', 'The bakery one, I think.', 'Docs của anh'])('sends no order that was asked back about just before, whomever they name then: "%s"', async (words) => {
    await writes(site)
    await writes(docs)
    for (const at of ['cafe', 'bakery']) reader.add('web', { id: `web-${at}-0000`, folder: `/w/${at}` })
    await taps()
    expect(await say('tell web to stop')).toBe('Which one, web in cafe or web in bakery?')
    expect(await say('Is it ready?')).toBe('Which one, web in cafe or web in bakery?')
    await say(words)
    // Nor is the model told that these words make that order whole.
    expect([devices.sends, asked.filter((text) => text.includes('about this order of theirs'))]).toEqual([[], []])
  })
  it('leaves what waits for them alone, where they put off to say whose', async () => {
    await writes(site)
    await writes(docs)
    for (const at of ['cafe', 'bakery']) reader.add('web', { id: `web-${at}-0000`, folder: `/w/${at}` })
    await taps()
    const d: Decision = decisions.add({ kind: 'design', agent: shop.id, message: reader.write(shop, 'agent', 'Print it?').n, question: 'Print the poster?', options: ['Yes, print it', 'No'], facts: ['The ink is dry.'], spoken: 'The poster is done. Print it?', pick: 0, yes: 0, no: 1, why: 'It is theirs.', sure: 0.9, risk: 'low', tone: 'curious', topic: 'the poster' } as unknown as Parameters<Decisions['add']>[0])
    talk.line({ touch: 'next', decision: d.id }); await pass(50)
    await say('tell web to stop')
    expect(await say('Is it ready?')).toBe('Which one, web in cafe or web in bakery?')
    await say('Later.')
    expect([decisions.get(d.id)!.how, devices.sends]).toEqual([undefined, []])
  })
  it('stands at the next computer, or after Chief started again', async () => {
    await writes(site)
    await writes(docs)
    await taps()
    await say('Is it ready?')
    talk.line({ over: 'elsewhere' })
    await talk.close()
    await start()
    await taps()
    await say('Docs.')
    expect(meant()).toBe('Docs')
  })
})

/** None has the form of a question. */
const ASKS = ['Okay, and the bakery?', 'So the bakery?', 'But the bakery?', 'còn bakery', 'Tell me how the bakery is.', 'Tell me about the bakery.', 'Show me the bakery.', 'Check on the bakery.', 'I want to know how the bakery is doing.', 'the bakery status', 'the bakery running?', 'I wonder how the bakery is.', 'The latest on the bakery.', 'An update on the bakery, please.', 'Wait, tell me about the bakery.', 'Actually, show me the bakery.', 'Sorry, how is the bakery?', 'Then the bakery?', 'Or the bakery?', 'tình hình bakery', 'bakery ra sao rồi', 'cập nhật bakery', 'cho anh nghe về bakery', 'làm xong chưa em', 'done yet']
describe('"Which one?" to an order for one of two that are called the same', () => {
  beforeEach(() => { for (const at of ['shop', 'bakery']) reader.add('web', { id: `web-${at}-0000`, folder: `/w/${at}` }) })
  it.each(['How is the bakery?', 'How is the web in the bakery?', 'What is the bakery one?', 'Is it the bakery?', 'Web bakery sao rồi?', 'Bakery xong chưa?', 'And the bakery?', 'Còn bakery?', 'the bakery one, is it?', ...ASKS])('"%s" is no answer to it: the order goes to nobody', async (words) => {
    await taps()
    // In their language: another than they talk in is somebody else's in the room.
    if (tongueOf(words, 'en') === 'vi') expect(await say('bảo web dừng lại')).toBe('Web in shop hay web in bakery?')
    else expect(await say('tell web to stop')).toBe('Which one, web in shop or web in bakery?')
    up = 'It is up. Want to see it?'
    await say(words)
    // Nor is the model told that these words, or a yes after them, make that order whole.
    await say(tongueOf(words, 'en') === 'vi' ? 'Ừ.' : 'Yes.')
    expect([devices.sends, asked.filter((text) => text.includes('about this order of theirs'))]).toEqual([[], []])
  })
  it.each(['Yes.', 'Okay.', 'bakery', 'Do it.'])('and after such a question the order waits no longer: "%s" sends nothing', async (words) => {
    up = 'It is up. Want to see it?'
    await taps()
    await say('tell web to stop')
    expect(await say('How is the bakery?')).toBe(up)
    await say(words)
    expect([devices.sends, asked.filter((text) => text.includes('about this order of theirs'))]).toEqual([[], []])
  })
  it.each(['the bakery, no.', 'Not the bakery.', 'bakery? No.', 'No bakery.', 'No to the bakery.', 'thôi bakery'])('"%s" is a no to it', async (words) => {
    await taps()
    await say('tell web to stop')
    await say(words)
    expect([devices.sends, asked.filter((text) => text.includes('about this order of theirs'))]).toEqual([[], []])
  })
  it.each(['Not Docs.', 'Never Docs.', 'Anyone but Docs.', 'Leave Docs alone.', 'Docs, no.', 'không phải Docs', 'đừng Docs', 'trừ Docs', 'thôi Docs', 'No Docs.', 'No to Docs.', "It isn't Docs.", 'Docs? Nah.', 'Without Docs.', 'Skip Docs.', 'không Docs', 'không cho Docs', 'đâu phải Docs', 'chưa Docs', 'bỏ Docs ra'])('where the model asked with no name, "%s" is a no to that one, and ends it', async (words) => {
    const isVi = tongueOf(words, 'en') === 'vi'
    expect(await goesOn(isVi ? 'Bảo nó dừng lại.' : 'Tell it to stop.', isVi ? 'Con nào?' : 'Which one?', words, isVi ? 'Ừ.' : 'Yes.')).toBe(false)
  })
  const goesOn = async (order: string, asks: string, words: string, then?: string): Promise<boolean> => {
    up = asks
    await taps()
    await say(order)
    await say(words)
    if (then) await say(then)
    return asked.slice(1).some((text) => text.includes('about this order of theirs'))
  }
  it.each([
    ['Docs', undefined], ['Docs?', undefined], ['Say it again?', 'Docs.'], ['Let me see, Docs.', undefined], ['Docs and Site?', undefined], ['Docs and Site.', undefined], ['Yes, Docs.', undefined], ['Docs, please.', undefined], ['I mean Docs.', undefined], ['Docs thôi', undefined], ["It's Docs.", undefined], ['Definitely Docs.', undefined], ['Give it to Docs.', undefined], ['Docs, of course.', undefined], ['the docks one', undefined],
  ])('which agent the model asked, and "%s", "%s" says it: the order goes on', async (words, then) => { expect(await goesOn('Tell it to stop.', 'Which one do you mean, Docs or Site?', words, then)).toBe(true) })
  it.each(['How is Docs?', 'Check on Docs.', 'Give me an update on Docs.', 'Tell me about Docs.', 'And Docs?', 'I wonder how Docs is.', 'What is new?', 'Docs, no.', 'Docs? No.', 'Not Docs.', 'Docs, not that one.'])('but "%s" ends it', async (words) => { expect(await goesOn('Tell it to stop.', 'Which one do you mean, Docs or Site?', words, 'Yes.')).toBe(false) })
  it.each([
    ['The blue one.', undefined], ['The blue one?', 'Yes.'], ['the second one, please', undefined], ['The news.', undefined], ['the one with the news', undefined], ['the status', undefined], ['I want to see the blue one.', undefined], ['by Friday', undefined], ['Friday?', 'Yes.'],
  ])('which page, and "%s", "%s" says it: the order goes on', async (words, then) => { expect(await goesOn('Tell it to use the other page.', 'Which page?', words, then)).toBe(true) })
  it.each(['How is Site?', 'Tell me about Site.', 'the news on Site', 'What time is it?', 'And Site?'])('but "%s" ends that too', async (words) => { expect(await goesOn('Tell it to use the other page.', 'Which page?', words, 'Yes.')).toBe(false) })
  /** The real model sent the order for each of the first nine, ten times of ten (2026-12-30). */
  const UNCLEAR = ["Docs can't.", "Docs won't do.", 'Docs is fine.', 'Anything from Docs.', 'I am curious about Docs.', 'chẳng phải Docs', 'Docs đâu mà', 'thôi, Docs', 'Neither Docs.', 'Docs? Đâu có.', 'Maybe Docs.', 'Docs, I think.', 'No, wait, Docs.', 'Docs should wait until tomorrow.', 'the one on this Mac', 'Docs or Site.', 'Docs, but slowly.']
  describe.each(['Which one should wait until tomorrow?', 'Who do you mean?', 'Which agent, and until when?', 'Which one do you mean, Docs or Site?'])('the model asked "%s"', (asks) => {
    it.each(UNCLEAR)('"%s" lets no order go: they are asked once more with the names, and then it is dropped, and said so', async (words) => {
      up = tongueOf(words, 'en') === 'vi' ? 'Con nào?' : asks
      await taps()
      await say(tongueOf(words, 'en') === 'vi' ? 'Bảo một con đợi tới mai.' : 'Tell one of them to wait until tomorrow.')
      const from = asked.length, isVi = tongueOf(words, 'en') === 'vi'
      expect([words, await say(words)]).toEqual([words, expect.stringMatching(asks.includes('Docs') && !isVi ? /^Which one, Docs or Site\?$/ : /^(?:Do you mean .+, .+, or another agent|.+, .+ hay agent khác|Docs hay Site)\?$/)])
      expect(await say(isVi ? 'Docs được đó, chắc vậy.' : 'Docs, I suppose.')).toBe(isVi ? 'Vậy không gửi gì cả.' : "I won't send anything.")
      await say(isVi ? 'Docs.' : 'Docs.')
      expect([devices.sends, asked.slice(from).filter((text) => text.includes('about this order of theirs'))]).toEqual([[], []])
    })
    it.each(['Docs.', 'The docs one.', 'Docs, please.', 'Yes, Docs.'])('"%s" plainly says it, at once or when asked once more', async (words) => {
      for (const first of [undefined, "Docs can't."]) {
        up = asks
        await taps()
        await say('Tell one of them to wait until tomorrow.')
        if (first) await say(first)
        const from = asked.length
        await say(words)
        expect([first, asked.slice(from).some((text) => text.includes('about this order of theirs'))]).toEqual([first, true])
        talk.line({ over: 'silence' }); await pass(50)
      }
    })
  })
  const told = (from: number): boolean => asked.slice(from).some((text) => text.includes('about this order of theirs'))
  const ONE = 'Tell one of them to wait until tomorrow.'
  it.each<readonly [string, string, string]>([
    [ONE, 'Do you mean Docs?', "Docs can't."], [ONE, 'Which?', "Docs can't."], [ONE, 'Which session?', "Docs can't."], [ONE, 'What agent?', 'Docs is fine.'], [ONE, 'Which project should wait?', "Docs can't."], [ONE, 'Should Docs wait?', "Docs can't."],
    ['Tell one of them to update the docs.', 'Which one should do that?', "Site can't."], ['Tell it to stop.', 'Which one?', "Docs can't."],
    ...['them', 'whoever is free', 'the right one', 'two of them', 'just one of them', 'the other one', 'that agent', 'my agent', 'the team', 'someone'].map((whom) => [`Tell ${whom} to update the docs.`, 'Which one should do that?', "Site can't."] as const),
    ...['I want one of them to update the docs.', 'One of them should update the docs.', 'Have one update the docs.', 'Send one of them this: update the docs.', 'Please, tell one of the agents to update the docs.'].map((order) => [order, 'Which one should do that?', "Site can't."] as const),
    [ONE, 'Which one should wait?', "It's for the docs."], [ONE, 'Which one should wait?', 'Docs and nobody.'], [ONE, 'Which one should wait?', 'Docs and cancel.'], [ONE, 'Which one should wait?', 'Let me see the docs.'], [ONE, 'Which one should wait?', 'I want the docs.'], [ONE, 'Which one should wait?', 'Yes, I want to shop.'],
    ['Get the docs updated.', 'Which one should do that?', "Site can't."], ['Make the docs shorter.', 'Which one should do that?', "Site can't."], ['Have Site and Docs wait until ten.', 'Should Site and Docs wait until ten?', "Docs can't."], ['Have Site and Docs wait until ten.', 'Should Site and Docs wait until ten?', 'Docs is busy.'],
    // Nobody had asked which agent: that says where the link goes.
    ['Tell one of them to add a link.', 'Where should it go?', 'To the shop.'], ['Tell one of them to add a link.', 'Which page?', 'The docs.'],
  ])('however it asked: "%s" "%s" "%s" sends nothing', async (order, asks, words) => {
    up = asks
    await taps()
    await say(order)
    const from = asked.length
    await say(words)
    expect([devices.sends, told(from)]).toEqual([[], false])
  })
  it.each<readonly [string, string]>([['Ignore list', 'Ignore.'], ['Dismiss banner', 'Dismiss.'], ['Discard old drafts', 'Discard.'], ['Revert menu', 'Revert.'], ['Archive the photos', 'Archive.'], ['Cancel button', 'Cancel, cancel.'], ['Cancel button', 'Cancel.'], ['No ads build', 'No.'], ['Later', 'Later.'], ['Never', 'Never.'], ['Skip', 'Skip.'], ['Sorry', 'Sorry.'],
    ...['Undo', 'Leave', 'Drop', 'Pause', 'Hold', 'Wrong', 'Not', 'Forget', 'Quit', 'Abort', 'Back', 'Done', 'Delete', 'Different', 'Right', 'Good', 'Enough', 'Maybe', 'Mute', 'Nevermind', 'Yes'].map((word) => [`${word} page`, `${word}.`] as const)])('of an agent called "%s", "%s" is no name', async (name, words) => {
    reader.add(name, { state: 'working' })
    up = 'Which one should wait?'
    await taps()
    await say(ONE)
    const from = asked.length
    await say(words)
    expect([devices.sends, told(from)]).toEqual([[], false])
  })
  it('but "the skip one" is', async () => {
    reader.add('Skip', { state: 'working' })
    expect(await goesOn(ONE, 'Which one should wait?', 'The skip one.')).toBe(true)
  })
  it.each([['Tell it to use the other picture.', 'Which one?', 'The blue one.'], ['Ask it to send the invitation.', 'Who should get it?', 'Anna.'], ['Tell it to use the other page.', 'Which page?', 'The docs page.'],
    ['Tell it to put up a sign.', 'What should it say?', 'That the shop is open.'], ['Tell it to move the button.', 'Where should it go?', 'To the top of the shop.'], ['Tell it to use the other picture.', 'Do you mean the blue one?', 'No, the one from the shop.']])('what is asked of a thing is not of an agent: "%s" "%s" "%s" goes on', async (order, asks, words) => { expect(await goesOn(order, asks, words)).toBe(true) })
  it.each([['Docs then.'], ['Docs, thank you.'], ['Hmm, Docs.']])('"%s" says it plainly too', async (words) => { expect(await goesOn(ONE, 'Which one should wait?', words)).toBe(true) })
  describe('with a question of an agent before them', () => {
    let print: Decision
    const asks = async (): Promise<void> => {
      print = decisions.add({ kind: 'design', agent: shop.id, message: reader.write(shop, 'agent', 'Print the poster?').n, question: 'Print the poster?', options: ['Yes, print it', 'No, leave it'], facts: [], spoken: 'The poster is done. Print it?', pick: 0, why: 'x', yes: 0, no: 1 })
      talk.changed()
      await taps()
      talk.line({ touch: 'next', decision: print.id }); await pass(50)
      up = 'Which one should wait?'
      await say(ONE)
    }
    it.each([['Yes, print it.', 0], ['No, leave it.', 1]])('"%s" is the answer to that', async (words, call) => {
      await asks()
      await say(words)
      expect([decisions.get(print.id)!.call, devices.sends.map(({ agentId }) => agentId)]).toEqual([call, [shop.id]])
    })
    it.each(['Never mind.', 'Forget it.', 'Not now.', 'Later.', 'I am in a meeting.', 'Remind me at five.'])('"%s" is taken as ever, and asks nobody which one', async (words) => {
      await asks()
      up = 'All right.'
      expect(await say(words)).not.toMatch(/Which one/)
      expect(devices.sends).toEqual([])
      const from = asked.length
      await say('Docs.')
      expect([devices.sends, told(from)]).toEqual([[], false])
    })
  })
  it.each([[ONE, 'Which one should wait?', 'Docs.'], ['Tell it to use the other picture.', 'Which one?', 'The blue one.']])('called off, "%s" waits no longer, and they hear that nothing is sent', async (order, asks, name) => {
    for (const words of ['Never mind.', 'Forget it.', 'Cancel that.', 'Cancel.', 'Actually, never mind.', 'Never mind, thanks.', 'Drop it.', 'Skip it.']) {
      up = asks
      await taps()
      await say(order)
      expect([words, await say(words)]).toEqual([words, "I won't send anything."])
      const from = asked.length
      await say(name)
      expect([words, devices.sends, told(from)]).toEqual([words, [], false])
      talk.line({ over: 'silence' }); await pass(50)
    }
  })
  it('where Chief asked of one alone, the others are named too when it asks once more', async () => {
    up = 'Do you mean Docs?'
    await taps()
    await say(ONE)
    expect(await say("Docs can't.")).toMatch(/^Do you mean .*Docs.* or another agent\?$/)
  })
  it('"Louder." is for Chief: it is louder, and asks what it had asked', async () => {
    up = 'Which one should wait?'
    await taps()
    await say(ONE)
    expect(await say('Louder.')).toMatch(/^Louder now\..*Which one should wait\?$/)
    const from = asked.length
    await say('Docs.')
    expect(told(from)).toBe(true)
    expect(asked.at(-1)).not.toMatch(/Louder\. … /)
  })
  it('and so where Chief itself had asked: once more, and then nothing is sent', async () => {
    await taps()
    await say('tell web to stop')
    expect(await say("The bakery can't.")).toBe('Which one, web in shop or web in bakery?')
    expect(await say('The bakery is fine.')).toBe("I won't send anything.")
    expect(devices.sends).toEqual([])
    await say('tell web to stop')
    await say("The bakery can't.")
    await say('The bakery one.')
    expect(devices.sends.map(({ agentId }) => agentId)).toEqual(['web-bakery-0000'])
  })
  it.each(['the bakery one', 'The bakery one?', 'bakery'])('"%s" is', async (words) => {
    await taps()
    await say('tell web to stop')
    await say(words)
    expect(devices.sends.map(({ agentId }) => agentId)).toEqual(['web-bakery-0000'])
  })
})

describe('whose work it is', () => {
  const NOW = Date.parse('2026-12-30T10:00:00.000Z'), ago = (minutes: number): string => new Date(NOW - minutes * MINUTE).toISOString()
  const team = (...of: Array<[string, number, ChiefAgent['state']?]>): ChiefAgent[] => of.map(([id, minutes, state = 'working']) => ({ id, state, personAt: Number.isFinite(minutes) ? ago(minutes) : '' }) as ChiefAgent)
  const whose = (agents: ChiefAgent[], about: string[] = [], sent: Array<{ agent: string; at: string; ok: boolean }> = []): string => whoseWork(agents, { about, sent, now: NOW }).join(' ')
  it('is all that they asked for within the hour, the latest first, and none that is closed', () => {
    expect(whose(team(['a', 50], ['b', 5], ['c', 61], ['d', NaN], ['e', 3, 'stopped']))).toBe('b a')
    expect(whose(team(['a', 50], ['b', NaN]), [], [{ agent: 'b', at: ago(2), ok: true }, { agent: 'a', at: ago(1), ok: false }])).toBe('b a')
  })
  it('is who was just spoken of, and of several those that they asked for something', () => {
    expect(whose(team(['a', 5], ['b', NaN]), ['b'])).toBe('b')
    expect(whose(team(['a', 5], ['b', NaN], ['c', 1]), ['b', 'a'])).toBe('a')
    expect(whose(team(['a', NaN], ['b', NaN], ['c', 1]), ['b', 'a'])).toBe('b a')
  })
  it.each(['Is it ready?', 'is it done', 'So, is it finished yet?', 'Is this done?', 'Is that one ready?', "Isn't it ready yet?", 'Has it finished?', 'Did it work?', 'Ready yet?', 'xong chưa', 'Nó xong chưa?', 'Cái đó xong chưa em?', 'Sẵn sàng chưa?', 'nó làm xong chưa'])('"%s" names nobody', (words) => { expect(asksReady(words)).toBe('one') })
  it.each(['Are they done?', 'are they all ready', 'Tụi nó xong chưa?'])('"%s" is of several', (words) => { expect(asksReady(words)).toBe('many') })
  it.each(['Is Site ready?', 'Is the page ready?', 'Is my cover ready?', 'Is it ready to print?', 'Is it cheap?', 'It is ready.', 'When is it ready?', 'Is dinner done?', 'Are you ready?', 'Trang giá xong chưa?', 'Site xong chưa?', 'Xong rồi.', 'did it stop', 'does it have it'])('"%s" is none of these', (words) => { expect(asksReady(words)).toBeUndefined() })
})
