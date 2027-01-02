/** A Pro in a room with people, all day: what others say to each other gets no answer, and nothing of it goes to an agent. Made-up words only. */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, readsSent } from './testing/fakes.js'
import type { Overheard } from './toWhom.js'

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR
describe('people beside the Pro', () => {
  let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, site: ChiefAgent, clock: number, voices: number, at: string, said: string, logs: string[]
  let odds: number | undefined, overheard: Overheard[], delivery: Delivery, acts: (() => Promise<unknown>) | undefined
  beforeEach(async () => {
    clock = Date.now(); voices = 0; odds = 4; overheard = []; logs = []; said = '[calm] I see.'; acts = undefined
    at = folder()
    reader = new FakeReader(now); devices = new FakeDevices(); site = reader.add('Site')
    decisions = await openDecisions({ book: new Book(at, now), reader, model: 'm', log: () => {}, now })
    await opens()
    talk.line({ touch: 'talk' })
    for (let n = 0; n < 6; n++) await say('how is Site')
    overheard = []
  })
  const now = (): number => clock
  const opens = async (): Promise<void> => {
    const book = new Book(at, now)
    const session: Session = { ask: async () => { await acts?.(); return { text: said && `<say>${said}</say>`, tokens: 1 } }, close: async () => {} }
    delivery = openDelivery({ reader, decisions, devices })
    talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: (line) => { logs.push(line) }, now, whom: async (what) => { overheard.push(what); return odds }, claims: readsSent((one) => one.startsWith("I've sent")) })
  }
  /** Chief ends, and starts so much later. */
  const again = async (ms: number): Promise<void> => { await talk.close(); clock += ms; await opens(); talk.line({ touch: 'talk' }); await say('how is Site'); overheard = [] }
  afterEach(async () => { await talk.close(); decisions.stop() })
  const say = async (text: string, loud = -20): Promise<string> => {
    const from = devices.clips.length, ends = devices.ends
    clock += 2_000
    talk.line({ heard: { id: `v${++voices}`, text, loud } })
    await devices.until(() => devices.clips.length > from || devices.ends > ends)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    return devices.clips.slice(from).map((clip) => clip.text).join(' ')
  }
  /** Others talk to each other, and the judge knows it. Right into a question of Chief's, and as loud as who talks with it, they are asked back (silence.ts), and nothing goes. */
  const others = async (...all: string[]): Promise<void> => othersAt(-21, ...all)
  const othersAt = async (loud: number, ...all: string[]): Promise<void> => {
    odds = -5
    for (const one of all) { const isAsked = devices.clips.at(-1)?.text.endsWith('?'), sent = devices.sends.length, heard = await say(one, loud); if (!isAsked) expect(heard).toBe(''); expect(devices.sends).toHaveLength(sent) }
    odds = 4
  }
  const CHAT = ['they moved the desk over there', 'she is back on Thursday']
  const later = (ms: number): void => { talk.line({ over: 'silence' }); clock += ms }
  const puts = async (thing: string): Promise<Decision> => {
    const spoken = `The ${thing} is ready. Print it?`
    const row = decisions.add({ kind: 'ship', agent: site.id, message: reader.write(site, 'agent', spoken).n, question: spoken, options: ['Print it now', 'Wait with it'], facts: [], spoken, pick: 0, why: 'It is ready.', topic: thing, yes: 0, no: 1 })
    const from = devices.clips.length
    talk.line({ touch: 'next', decision: row.id })
    await devices.until(() => devices.clips.slice(from).some((clip) => clip.text.includes('Print it?')))
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    return row
  }

  describe('each time Chief speaks and it may have been to somebody else is a line of the log, without their words', () => {
    const counted = (): string[] => logs.filter((line) => line.startsWith('talk: spoke'))
    it.each<[string, string, number | undefined, number, string[]]>([
      ['the judge is sure of the person', 'What is Site up to?', 4, -20, []],
      ['the judge is not sure', 'What did you say?', 1, -20, ['unsure · answer']],
      ['the judge leans a little to somebody else, and Chief answers all the same', 'What did you say?', -0.01, -20, ['other · answer']],
      ['there is no verdict', 'Can you hear me?', undefined, -20, ['unsure · answer']],
      ['the voice is plainly farther off', 'What is Site up to?', 5, -32, ['other · answer']],
      ['nothing was asked', 'Site can take its time', 1, -20, ['unsure · other']],
      ['it gets silence', 'she took the late train', -5, -21, []],
    ])('%s', async (_, words, verdict, loud, lines) => {
      await others(...CHAT)
      await say('how is Site')
      expect(counted()).toEqual([])
      odds = verdict
      await say(words, loud)
      expect(counted()).toEqual(lines.map((one) => `talk: spoke among others · ${one}`))
    })
    it('and none where nobody else is heard', async () => {
      odds = 1
      await say('What is Site up to?')
      expect(counted()).toEqual([])
    })
  })

  describe('how loud Chief is to be is done, whoever the judge thinks said it: it harms nobody, and they hear that it is so', () => {
    const verdicts = [4, 1, -0.5, -5, undefined].flatMap((odds) => [-20, -32].map((loud) => [odds, loud] as const))
    it.each(['Âm lượng mười', 'Âm lượng 10.', 'Volume ten.', 'Max volume.', 'Turn it up, please.', 'Nói to lên'])('%s', async (words) => {
      await others(...CHAT)
      for (const [verdict, loud] of verdicts) {
        await say('how is Site')
        devices.level = 5; odds = verdict; overheard = []
        expect([verdict, loud, await say(words, loud)]).toEqual([verdict, loud, expect.stringMatching(/^(?:Âm lượng 10\.|Volume 10\.|That is as loud as I go\.|Louder now\.|Đây là to nhất rồi\.|To hơn rồi\.)$/)])
        expect(devices.level).toBeGreaterThan(5)
        expect(overheard).toEqual([])   // and nobody waits for a judge
        odds = 4
      }
      expect(devices.sends).toEqual([])
    })
    it('with a question before them, which stays open', async () => {
      await others(...CHAT)
      const row = await puts('label')
      devices.level = 5; odds = -5
      expect(await say('Âm lượng mười')).toContain('Âm lượng 10.')
      expect([devices.level, devices.sends, decisions.open().map(({ id }) => id)]).toEqual([10, [], [row.id]])
    })
    it('but not what Chief has just said itself: another one beside it says the same, and they would go on for ever', async () => {
      await others(...CHAT)
      for (const [words, said] of [['Volume ten.', 'Volume 10.'], ['Louder.', 'Louder now.']] as const) {
        devices.level = 5
        expect(await say(words)).toBe(said)
        odds = -5
        const level = devices.level
        expect([await say(said, -21), devices.level]).toEqual(['', level])
        odds = 4
        await say('how is Site')
      }
      await puts('label')
      expect(await say('Volume ten.')).toMatch(/^Volume 10\. .*Print it\?$/)
      odds = -5
      expect(await say('Volume 10.', -21)).toBe('')
      clock += MINUTE
      expect(await say('Volume 10.', -21)).toContain('Volume 10.')
    })
    it.each(['I can\'t hear you', 'Không nghe rõ', 'nhỏ lại', 'to quá', 'tell Mia to turn it up', 'the volume was at ten all day'])('and what may be of anything else is the judge\'s: %s', async (words) => {
      await others(...CHAT)
      devices.level = 5; odds = -5
      expect([await say(words, -21), devices.level]).toEqual(['', 5])
    })
  })

  describe('"Can you hear me?" in the middle of a talk is answered', () => {
    it.each(['Can you hear me?', 'Hello, can you hear me?', 'Do you hear me?', 'Nghe không?', 'Nghe rõ không?', 'Can you still hear me?', 'Can you hear me okay?', 'Sorry, can you hear me?', 'Can you hear me? Hello?', 'Nghe được không?', 'Em nghe anh không?', 'Nghe không vậy?', 'Can you hear me? Can you hear me?', 'Can you hear me or not?', 'Nghe không đó?'] as const)('"%s"', async (words) => {
      await others(...CHAT)
      overheard = []; odds = 4
      expect(await say(words, -40)).toMatch(/^(?:I can hear you|Nghe rõ)\.$/)
    })
    it('and nothing goes by it: what waits is still open', async () => {
      await others(...CHAT)
      const row = await puts('label')
      odds = 4
      expect(await say('Can you hear me?')).toContain('I can hear you')
      expect([devices.sends, decisions.open().map(({ id }) => id)]).toEqual([[], [row.id]])
    })
    it('and what was asked before it is asked again: their order is not lost', async () => {
      for (const place of ['garden', 'bakery']) reader.add('web', { id: `web-${place}`, folder: `/work/${place}` })
      await others(...CHAT)
      said = '[curious] Which one, the garden or the bakery?'
      const which = await say('tell web to stop')
      expect(which).toMatch(/^Which one, /)
      odds = 4
      expect(await say('Can you hear me?', -21)).toBe(`I can hear you. ${which}`)
      odds = 4
      acts = () => delivery.tell(talk.turn(), { agents: ['web-bakery'], message: 'Stop.', words: 'tell web to stop' })
      await say('the bakery')
      expect(devices.sends.map(({ agentId, text }) => [agentId, text.split('\n')[0]])).toEqual([['web-bakery', 'Stop.']])
    })
    it.each(['Can you hear me?', 'Nghe không?', 'Can you hear the music?'])('"%s" that the judge gives to the room is not', async (words) => {
      await others(...CHAT); odds = -5
      expect(await say(words, -21)).toBe('')
    })
  })

  it('the judge has more time once others are about, as no word of it is silence there', async () => {
    await say('why is that'); await others(...CHAT); await say('why is that then')
    expect([overheard[0]!.isMany, overheard.at(-1)!.isMany]).toEqual([undefined, true])
  })
  it('the judge is told what others said in the last minute, the newest last, and four at most', async () => {
    await others('one was late', ...CHAT, 'who does the numbers', 'Peter does')
    await say('why is that')
    expect(overheard.at(-1)!.room).toEqual([...CHAT, 'who does the numbers', 'Peter does'])
    clock += MINUTE
    await say('why is that then')
    expect(overheard.at(-1)!.room).toBeUndefined()
  })
  // Shown to it as somebody else's, "No, to the right." went from -0.2 to -5.2 as they said it again, and was lost for good. Not a word in these is one of its own.
  it.each([['No, to the right.', -2], ['That is too much.', -2], ['Is it any good?', -2], ['Có gì mới không?', -2]])('and "%s", said again, is theirs', async (words, says) => {
    await othersAt(-29, ...CHAT); odds = says
    expect(await say(words)).toBe('')
    expect(await say(words)).not.toBe('')
    expect(overheard.at(-1)!.room).toEqual(CHAT)
  })
  it('but not what the person says again: that had been theirs', async () => {
    await others(...CHAT); odds = -5
    expect(await say('the small one, please')).toBe('')
    await say('the small one, please')
    expect(overheard.at(-1)!.room).toEqual(CHAT)
  })
  it.each(['what is next', 'tell me more', 'is it done'])('"%s", which code knows, is asked of the judge as well while others talk', async (words) => {
    await others(...CHAT); odds = -5
    expect(await say(words, -26)).toBe('')
  })
  it.each(['how was the soup', 'write it down'])('"%s", and no verdict in the middle of a talk while others are about: silence, and nothing goes', async (words) => {
    await others(...CHAT); odds = undefined
    expect(await say(words, -26)).toBe('')
    expect(devices.sends).toEqual([])
  })
  it.each(['It is done.', 'never mind', 'forget it', 'xong rồi'])('"%s", and no verdict: it may be a colleague\'s, and closes no idea of Chief\'s', async (words) => {
    await others(...CHAT); const row = await puts('poster'); Object.assign(row, { kind: 'idea', order: 'Print the poster.' })
    await others('are you coming'); odds = undefined
    await say(words, -21)
    expect([devices.sends, decisions.open().map(({ id }) => id)]).toEqual([[], [row.id]])
  })
  it('nor does a yes go without a verdict', async () => {
    await others(...CHAT); await puts('poster'); await others('they are coming'); odds = undefined
    expect([await say('Yes.', -21), devices.sends]).toEqual(['', []])
  })
  it('a yes sends there at once, an hour and a day later too', async () => {
    await others(...CHAT)
    for (const [n, after] of [5 * MINUTE, HOUR, DAY].entries()) {
      later(after); await puts('poster'); await say('Yes.')
      expect(devices.sends).toHaveLength(n + 1)
    }
  })
  it.each(['Ask Lisa.', 'Do it before noon.', 'Then wait for the lift.'])('"%s", said to somebody else, is no yes to the question', async (words) => {
    await others(...CHAT); await puts('poster')
    odds = -5; await say(words, -21)
    expect(devices.sends).toEqual([])
  })
  // "Docs, or site?" "Docs." was asked a second time in a loud office: "Shall I tell docs: wait until Friday?" (chiefLoud.e2e.ts, 2026-12-30).
  it('their answer to whom an order of theirs is for sends it: that was asked already', async () => {
    const docs = reader.add('Docs')
    await others(...CHAT)
    said = '[curious] Docs, or Site?'
    expect(await say('Tell the one with the logo to wait until Friday.')).toBe('Docs, or Site?')
    said = ''
    acts = async () => await delivery.tell(talk.turn(), { agents: ['Docs'], message: 'Wait until Friday.', words: 'Docs.' })
    await say('Docs.')
    expect(devices.sends.map(({ agentId }) => agentId)).toEqual([docs.id])
  })
  it('a yes right after somebody else has asked something is asked back once, in a few words, and the next one sends', async () => {
    await others(...CHAT); await puts('poster'); await others('did you find it')
    expect([await say('Yes.'), devices.sends]).toEqual(['Poster: print it now, to Site?', []])
    expect([await say('Yes.'), devices.sends.length]).toEqual(['Print it now, sent to Site.', 1])
  })
  it.each(['how was the soup', 'Can you hear me?', 'it is over there'])('"%s" between talks, and no verdict: silence', async (words) => {
    await others(...CHAT); later(10_000); odds = undefined
    expect(await say(words, -26)).toBe('')
    expect(devices.sends).toEqual([])
  })
  it('but after a touch of theirs their words are, whoever had spoken before it', async () => {
    await others(...CHAT); talk.line({ touch: 'talk' }); odds = -1.5
    expect(await say('the small one, please')).not.toBe('')
  })
  it.each([['Yes.', "A yes won't do here. What exactly shall I pass on?"], ['Yeah, go ahead.', "A yes won't do here. What exactly shall I pass on?"], ['Ừ, làm đi.', 'Chỉ ừ thì chưa đủ. Cần chuyển nguyên câu nào?'], ['Okay.', '']])('"%s" to “Say it once more?” hears once what is needed instead, but for who is about to say it, and nothing goes', async (words, answer) => {
    await others(...CHAT); await puts('poster'); said = "[calm] I've sent it to Site."; expect(await say('put the long ladder behind the blue shed')).toMatch(/say the whole message again\?$/)
    expect(await say(words)).toBe(answer)
    expect(await say(words)).toBe('')
    expect(devices.sends).toEqual([])
  })
  it('a room of many is that again on Monday, in a Chief that has started anew, and no word of others is kept', async () => {
    await others(...CHAT); later(1_000)
    expect(readFileSync(join(at, 'talk.jsonl'), 'utf8')).not.toMatch(/desk|Thursday/)
    await again(3 * DAY)
    await say('what is next')
    expect(overheard).toHaveLength(1)
  })
  it('nor does a Chief forget it that stopped in the middle of the talk: a bare yes sends nothing', async () => {
    await others(...CHAT); await puts('label')
    await again(14 * 3_600_000)
    await puts('poster'); odds = -4; await say('Yes.')
    expect(devices.sends).toEqual([])
    expect(readFileSync(join(at, 'talk.jsonl'), 'utf8')).not.toMatch(/desk|Thursday/)
  })
  // A long weekend away: four days were too few, and the first colleague's "Yes." of the fifth sent (2026-12-31).
  let lastSaid = ''
  /** "Stop." right behind their own order is done at once where nobody else was heard lately, and asked about where somebody was. */
  const stops = async (words = 'Stop.'): Promise<boolean> => {
    acts = async () => await delivery.tell(talk.turn(), { agents: ['Site'], message: 'Use the blue font.', words: 'Tell Site to use the blue font.' }); await say('Tell Site to use the blue font.'); acts = undefined
    expect(devices.sends).toHaveLength(1)
    lastSaid = await say(words)
    return devices.sends.length > 1
  }
  it.each(["Don't do that.", "No, don't.", 'Actually no.', 'No.'])('"%s" is as "Stop." is: at once where nobody else is heard, and asked where others work', async (words) => {
    expect(await stops(words)).toBe(true)
    devices.sends.length = 0; await others(...CHAT); odds = 1
    expect(await stops(words)).toBe(false)
    expect(lastSaid).toBe('Stop Site?')
  })
  it.each(['I can look for another one, if you like.', 'Say so if you want another one.', 'Let me know if you want it darker.', 'Site could try green as well.', 'It could be green as well, if you like.', 'Site can do green as well.', 'It would look good in green too.'].flatMap((offer) => ['No.', 'No, thanks.'].map((words) => [words, offer] as const)))('"%s" to an offer behind that order is of the offer: "%s"', async (words, offer) => {
    acts = async () => await delivery.tell(talk.turn(), { agents: ['Site'], message: 'Use the blue font.', words: 'Tell Site to use the blue font.' })
    said = `[calm] White goes well with that. ${offer}`
    expect(await say('Tell Site to use the blue font. And which color would you put behind it?')).toContain(offer)
    acts = undefined; said = '[calm] I see.'
    await say(words)
    expect(devices.sends).toHaveLength(1)
  })
  it.each(['No.', "No, don't.", 'No, thanks.'])('"%s" to what Chief asks behind that order is the answer to it', async (words) => {
    acts = async () => await delivery.tell(talk.turn(), { agents: ['Site'], message: 'Use the blue font.', words: 'Tell Site to use the blue font.' })
    said = '[curious] Do you have a favourite page?'
    expect(await say('Tell Site to use the blue font. And which page would you put first?')).toContain('Do you have a favourite page?')
    acts = undefined; said = '[calm] I see.'
    expect(devices.sends).toHaveLength(1)
    await say(words)
    expect(devices.sends).toHaveLength(1)
  })
  it('on the fifth day it still is one', async () => {
    await others(...CHAT); later(1_000); await again(5 * DAY)
    expect(await stops()).toBe(false)
  })
  it.each([['after eight days', 8, true], ['where nobody else was heard', 3, false]])('but it is none %s', async (_when, days, were) => {
    if (were) await others(...CHAT)
    later(1_000); await again(days * DAY)
    expect(await stops()).toBe(true)
  })
  it.each(["Yeah, I printed it, Mum, the photo's fine.", 'Yes, each one, Daniel, one of each.', "Print it yourself, Martin, I'm not your secretary.", 'Print it now, darling, your boarding pass.', 'Ừ in đi Minh ơi, người ta đợi kìa.'])('“%s”, the first heard after Chief\'s question, calls somebody else: it is no answer, and in no question of Chief\'s', async (words) => {
    await puts('poster'); odds = -5
    expect(await say(words)).toBe('')
    expect(devices.sends).toEqual([])
  })
  it.each([['Yes, print it now, please.', 1], ['Yes, Chief, print it now.', 1], ['Yes, Site, print it now.', 1], ['Print it now, please, thanks.', 1]])('“%s” calls nobody else: it goes, alone in the room, and also where no verdict comes', async (words, sent) => {
    for (const is of [5, undefined]) { await puts('poster'); odds = is; await say(words) }
    expect(devices.sends).toHaveLength(2 * sent)
  })
  it('without a verdict what calls somebody else is not sent', async () => {
    await puts('poster'); odds = undefined
    await say('Yes, each one, Daniel, one of each.')
    expect(devices.sends).toEqual([])
  })
  it('alone in the room a yes goes at once', async () => {
    await puts('poster'); await say('Yes.')
    expect(devices.sends).toHaveLength(1)
    await puts('label')
    await say('Yes, until six.')
    expect(devices.sends).toHaveLength(2)
  })
  it('nor do their own thanks to Chief, which need no answer', async () => {
    odds = -5; for (const words of ['Good.', 'Okay.', 'Good.']) await say(words); odds = 4
    await puts('poster'); await say('Yes.')
    expect(devices.sends).toHaveLength(1)
  })
  it('and one sentence that the judge took for the room\'s makes no room of many', async () => {
    odds = -5; expect(await say('I would paint the fence first')).toBe(''); odds = 4
    await say('that is a lot'); expect(overheard.at(-1)!.room).toBeUndefined()
    await puts('poster'); await say('Yes.')
    expect(devices.sends).toHaveLength(1)
  })
})
