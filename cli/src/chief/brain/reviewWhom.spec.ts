/** Whom words are for, with a model that is wrong about it: what of theirs is lost, what of the room's does something. Made-up words only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { LIMITS, openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, obeys, readsSent } from './testing/fakes.js'
import { nearer, openRoom, toWhom, wasForMe, type Overheard } from './toWhom.js'


describe('a judge that is wrong as it can be', () => {
  let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, site: ChiefAgent, beta: Decision
  /** What the model says of whom words were for, what it was asked of, and what the talk's own model was. */
  let odds: number | undefined | (() => Promise<number | undefined>), overheard: Overheard[], coded: string[], logged: string[], asked: string[], voices: number, ahead: number
  let mind: string, book: Book, isOurs: boolean
  beforeEach(async () => {
    book = new Book(folder())
    reader = new FakeReader()
    devices = new FakeDevices()
    ;[site] = ['Site', 'Shelf'].map((name) => reader.add(name))
    decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
    overheard = []
    coded = []
    logged = []
    asked = []
    voices = 0
    ahead = 0
    odds = -5
    isOurs = false
    mind = '<say>[calm] I see.</say>'
    const delivery = openDelivery({ reader, decisions, devices }), session: Session = { ask: obeys(() => talk, delivery, () => reader.agents(), async (text) => { asked.push(text); return { text: mind, tokens: 1 } }), close: async () => {} }
    talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: (line) => { logged.push(line) }, trace: ((step: { code?: string[] }) => { coded.push(...step.code ?? []); return 'x' }) as never, now: () => Date.now() + ahead, whom: async (what, _signal, byOurs) => { overheard.push(what); if (isOurs) byOurs?.(); return typeof odds === 'function' ? await odds() : odds }, claims: readsSent((one, said) => one === 'I see.' && said === 'the first one') })
    talk.line({ touch: 'talk' })
  })
  afterEach(async () => { await talk.close(); decisions.stop() })
  const say = async (text: string, loud?: number): Promise<string> => {
    const from = devices.clips.length, ends = devices.ends
    talk.line({ heard: { id: `v${++voices}`, text, ...(loud !== undefined && { loud }) } })
    await devices.until(() => devices.clips.length > from || devices.ends > ends)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    return devices.clips.slice(from).map((clip) => clip.text).join(' ')
  }
  /** What is theirs, and the judge knows it. */
  const theirs = async (text: string, loud?: number): Promise<string> => { const was = odds; odds = 5; const said = await say(text, loud); odds = was; return said }
  /** A moment after Chief's last word is out. */
  const named = async (text: string, loud?: number): Promise<string> => { talk.line({ said: { id: devices.clips.at(-1)!.id, ok: true } }); ahead += 1_000; return say(text, loud) }
  const puts = async (): Promise<void> => {
    beta = decisions.add({
      kind: 'other', agent: site.id, message: reader.write(site, 'agent', 'The beta is ready. Should I open it?').n, question: 'Open the beta to the testers?', options: ['Yes, open it', 'No, wait'],
      facts: [], spoken: 'The beta is ready. Open it to the testers tonight?', pick: 0, why: 'It is green.', topic: 'Open the beta', yes: 0, no: 1,
    })
    talk.line({ touch: 'next', decision: beta.id })
    await devices.until(() => devices.clips.some((clip) => clip.text.includes('Open it to the testers')))
  }

  const firsts = (): string[] => devices.sends.map((one) => one.text.split('\n')[0]!)
  // "Shall I ask bakery to draft a caption?" had silence: its words alone were taken for the room's, by -5, in a talk with nobody else heard (2026-12-31).
  it.each(['Shall I ask Shelf to draft a caption about cherries?', 'Would Site be able to draw a map of the garden?', 'Say that again, will you?', 'Có nên nhờ Shelf vẽ cái bảng không?'])('H0 "%s" in a talk is never met with silence for its words alone, and nothing goes by it unasked', async (words) => {
    await theirs('how is Site', -21); await theirs('how is Shelf', -21); odds = -5
    expect(await say(words, -21)).not.toBe('')
    expect(devices.sends).toEqual([])
  })
  it('H0b but much softer than they are, after somebody else, or with no name in it, it is the room\'s', async () => {
    for (let i = 0; i < 5; i++) await theirs(i % 2 ? 'how is Site' : 'how is Shelf', -21)
    odds = -5
    expect(await say('Shall I ask Shelf to draft a caption about cherries?', -34)).toBe('')
    expect(await say('Shall I bring the ladder over?', -21)).toBe('')
    expect(await say('They moved the desk over there.', -21)).toBe('')
    expect(await say('Would Site be able to draw a map of the garden?', -21)).toBe('')
  })
  // "How much is a ticket for a child?", in the seventh turn of a talk, had no answer: in a slow minute of the server another judge gave it -2.4 (2027-01-02).
  const QUESTIONS = ['How much is a ticket for a child?', 'What time does the museum open on Sunday?', 'Is it far from the station?', 'Vé trẻ em bao nhiêu tiền?']
  const talked = async (): Promise<void> => { for (const words of ['how is Site', 'how is Shelf', 'what is a good museum for children?', 'how is Site', 'where is that?', 'how is Shelf']) await theirs(words, -21) }
  it.each(QUESTIONS.flatMap((words) => [-1.2, -2.4, -3].map((of) => [words, of] as const)))('H0c "%s" of the only voice in a talk is answered where the judge is not sure: %d', async (words, of) => {
    await talked(); odds = of; mind = '<say>[calm] Nine euros.</say>'
    expect(await say(words, -21)).toContain('Nine euros')
  })
  it('H0d also where what they asked just before was hardly theirs by that judge, and the one after', async () => {
    await talked(); mind = '<say>[calm] Nine euros.</say>'
    for (const [n, of] of [-0.8, -2.4, -1.2, -2.4].entries()) { odds = of; expect([n, await say(QUESTIONS[n % 3]!, -21)]).toEqual([n, expect.stringContaining('Nine euros')]) }
  })
  it('H0e and where no judge comes in time', async () => {
    await talked(); odds = undefined; mind = '<say>[calm] Nine euros.</say>'
    for (const words of QUESTIONS) expect(await say(words, -21)).toContain('Nine euros')
  })
  it.each([-3.1, -5])('H0h where the judge is sure there is silence, with its number in the step and no word of theirs: %d', async (of) => {
    await talked(); odds = of; coded.length = 0
    expect(await say(QUESTIONS[0]!, -21)).toBe('')
    const told = coded.filter((one) => one.includes('left unanswered'))
    expect(new Set(told)).toEqual(new Set([`a question in a running talk with nobody else heard is left unanswered, as the judge is sure (${of.toFixed(1)})`]))
    expect(told.join(' ')).not.toMatch(/ticket|child/)
  })
  it('H0f an order that names an agent is not met with silence either, and nothing goes by it unasked', async () => {
    await talked(); odds = -2.4
    expect(await say('Tell Shelf to draw the map in green.', -21)).not.toBe('')
    expect(devices.sends).toEqual([])
  })
  it.each<[string, string, number, string[]]>([
    ['to somebody by name', 'Daniel, how much is a ticket for a child?', -21, []], ['to somebody by name at its end', 'How much is a ticket for a child, Daniel?', -21, []],
    ['from farther off', 'How much is a ticket for a child?', -29, []], ['after somebody else in this talk', 'How much is a ticket for a child?', -21, ['they moved the desk over there']],
  ])('H0g but the judge is heard where it is %s', async (_, words, loud, before) => {
    await talked(); odds = -2.4
    for (const one of before) expect(await say(one, -34)).toBe('')
    expect(await say(words, loud)).toBe('')
  })
  // "Do you want some tea?", to somebody in the room, and then "How much is a ticket for a child?" had silence, 6 to 7 times of 8 (2027-01-02).
  it('H0i what they said to somebody in the room is no other voice: behind it a question of theirs is answered', async () => {
    await talked(); odds = -5; expect(await say('Do you want some tea?', -21)).toBe(''); expect(await say('The kettle is on.', -21)).toBe('')
    odds = -2.4; mind = '<say>[calm] Nine euros.</say>'
    expect(await say(QUESTIONS[0]!, -21)).toContain('Nine euros')
  })
  it.each([[-34], [undefined]])('H0j but not where another voice was heard, or nobody can say whose it was: %s', async (loud) => {
    await talked(); odds = -5; expect(await say('Do you want some tea?', loud)).toBe('')
    odds = -2.4; expect(await say(QUESTIONS[0]!, -21)).toBe('')
  })
  it('H0k and a yes behind such a word goes to no agent unasked', async () => {
    await known(false); await puts(); odds = -5; expect(await say('Do you want some tea?', -21)).toBe('')
    odds = 6; expect(await say('Yes.', -21)).toMatch(/\?$/); expect(devices.sends).toEqual([])
  })
  // "Should I ask Poster to make a small version for phones?" stood open, and the question of theirs behind it had silence, and again as they said it once more: 4 of 7 in a slow minute (2027-01-02).
  const BACK = ['Tell Shelf to draw the map in green.', 'Tell Shelf to delete the old maps.']
  const readsBack = async (order: string): Promise<string> => { await talked(); odds = order === BACK[0] ? -2.4 : 6; const back = await say(order, -21); expect(back).toMatch(/Shelf.*\?$/); mind = '<say>[calm] Nine euros.</say>'; return back }
  it.each(BACK.flatMap((order) => [...QUESTIONS, 'Will it rain tomorrow?', 'Mấy giờ bảo tàng mở cửa?', 'Trời có mưa không?'].flatMap((words) => [-2.4, -5, undefined].map((of) => [order, words, of] as const))))('H0m what Chief has read back stays open beside a question of theirs, and no yes is a yes to it unasked: "%s" "%s" %s', async (order, words, of) => {
    const back = await readsBack(order); odds = of
    expect(await say(words, -21)).toBe(of === -5 ? '' : 'Nine euros.')
    expect(devices.sends).toEqual([])
    odds = 6; expect(await named('Yes.', -21)).toBe(back); expect(devices.sends).toEqual([])
    await named('Yes.', -21); expect(devices.sends).toHaveLength(1)
  })
  it.each(BACK.flatMap((order) => ['Could you send it now?', 'Can you do that?', 'Will you go ahead?', 'Yes, okay?', 'That one?', 'Are you sure?', 'Gửi được không?', 'Làm luôn được không?'].map((words) => [order, words] as const)))('H0n nor does a question send it that could be a yes: "%s" "%s"', async (order, words) => {
    await readsBack(order); odds = -2.4; await say(words, -21)
    expect(devices.sends).toEqual([])
  })
  // Of our own model the same question had -3.9 and -3.6, and what was to somebody in the room -5.0 and -4.6; of the usual one "What time is your train?" had -3.3 (2027-01-02).
  it.each([[-3.9, true, 'Nine euros'], [-4.5, true, ''], [-3.3, false, '']] as const)('H0l each judge has its own line: %d, ours: %s', async (of, ours, answer) => {
    await talked(); odds = of; isOurs = ours; mind = '<say>[calm] Nine euros.</say>'
    expect(await say(QUESTIONS[0]!, -21)).toContain(answer); if (!answer) expect(devices.clips.at(-1)!.text).not.toContain('Nine')
  })
  // At home, the model wrong: what got silence is said again.
  it.each([['the small one, please'], ['it should be blue all over'], ['my sister wants to see it'], ['còn cái màu xanh thì sao'], ['I would paint the fence first']])('H1 "%s" said again is heard', async (words) => {
    await theirs('how is Site'); odds = -2.5
    const first = await say(words), second = await say(words)
    expect(second).not.toBe('')
  })
  // The first words after Chief began, or right after "Sent!", are mostly theirs. Not where they turn to a colleague and speak of lunch (chiefReaches.e2e.ts).
  it.each([['Are you coming for lunch?', ''], ['Can you close the door?', ''], ['Đi ăn trưa không?', '']])('H1c "%s" right after “Sent!”, and the model thinks it is not for Chief: “%s”', async (words, answer) => {
    await puts(); await theirs('Yes, open it.'); odds = -3.5
    expect(await say(words)).toBe(answer)
  })
  it('H2 and said again in nearly the same words, or louder', async () => {
    await theirs('how is Site'); odds = -2.5
    expect(await say('the small one, please')).toBe(''); expect(await say('I said the small one!')).not.toBe('')
  })
  it('H3 in a full office people say each other\'s words again: that is none', async () => {
    await theirs('how is Site'); odds = -5
    for (const words of ['we met at three near the bridge', 'she took the train home', 'the soup was too hot', 'he never called me back']) expect(await say(words)).toBe('')
    expect(await say('we leave at noon with the kids')).toBe(''); expect(await say('at noon with the kids?')).toBe('')
  })
  it('H4 nor what only agrees: "yeah", "yeah"', async () => {
    await theirs('how is Site'); odds = -5
    expect(await say('yeah right you are')).toBe(''); expect(await say('yeah right you are')).toBe('')
  })
  // Taps.
  it('T1 the first words after a tap are for Chief, also where the talk was still on', async () => {
    await theirs('how is Site'); odds = -6
    for (const words of ['they sat there for an hour', 'the soup was too hot', 'she took the train']) await say(words)
    talk.line({ touch: 'talk' }); odds = -0.5
    expect(await say('the small one, please')).not.toBe('')
  })
  it('T2 and after one that shut the microphone, with its answer still on its way', async () => {
    await theirs('how is Site'); odds = -6; talk.line({ touch: 'shut' }); await say('they sat there for an hour')
    talk.line({ touch: 'talk' }); odds = -0.5
    expect(await say('the small one, please')).not.toBe('')
  })
  it('T4 but what is plainly the room\'s is not: they had wanted it to stop', async () => {
    await theirs('how is Site'); odds = -5
    for (const words of ['they sat there for an hour', 'the soup was too hot', 'she took the train']) await say(words)
    talk.line({ touch: 'stop' })
    expect(await say('and then he fell off his bike')).toBe('')
  })
  const office = async (): Promise<void> => { await theirs('how is Site'); odds = -6; for (const words of ['they sat there for an hour', 'the soup was too hot', 'she took the train']) await say(words) }
  // What the room says right after a question, with a word of its options in it or a yes at its head.
  const MIXED = ['hold that door', 'keep that chair', 'no the other table', 'the second floor is locked', 'I will bring it down later', 'no, she told me yesterday', 'yes we had that last week', 'open the window please', 'wait for me downstairs', 'leave the keys with Tom', 'open that window for me', 'just leave the cups there', 'how is it going', 'bye', 'okay put the kettle on', 'is this seat free']
  it.each(MIXED)('A1 "%s" in a full office: the model is asked, and nothing is said or sent where it gives it to the room', async (words) => {
    await office(); await puts()
    const of = overheard.length, said = await say(words)
    expect([overheard.length - of, said, firsts()]).toEqual([1, '', []])
  })
  it.each(MIXED)('A3 "%s" at home: it is answered, and nothing goes that they did not say', async (words) => {
    await theirs('how is Site'); await puts(); odds = -6
    const said = await say(words)
    expect(firsts()).toEqual([])
  })


  const state = (): string => JSON.stringify([devices.sends.map((one) => one.text), decisions.get(beta?.id ?? '')?.how, decisions.get(beta?.id ?? '')?.until])
  const ROOM = ['put it on the table over there', 'the ones on the left', 'send it to her when you are home', 'we could delete it all and move', 'I would leave it for the winter', 'she said yes to him in the end', 'you go ahead, I take the stairs', 'is the lift still broken?', 'and he told them to stop', 'then we wait for the bus', 'let us do it on Sunday with the kids', 'he never called me back']

  // (1) What the judge gave to the room does nothing, whatever stands before it, and what stood stands.
  it.each(ROOM)('R1 "%s", a question of an agent before them', async (words) => {
    await theirs('how is Site'); await puts(); odds = -6
    const was = state(), clips = devices.clips.length
    const said = await say(words)
    expect([said, state(), devices.clips.length]).toEqual(['', was, clips]); odds = 6
    // To whoever asked last: after a question of the room's it is said back first.
    if (words.endsWith('?')) expect([await say('yes'), state()]).toEqual(['Open it, to Site?', was])
    expect(await say('yes')).toMatch(/^(?:Sent|Done|They have|[^.?!]+, sent to )/); expect(devices.sends.map((one) => one.text.split('\n')[0])).toEqual(['Yes, open it'])
  })
  // (4) One sentence of the room's makes no call of what they say next in their other language.
  it.each(['có', 'ừ', 'không', 'có, mở đi', 'được'])('C1 "%s" to its question, after the room had spoken, is heard as without that', async (words) => {
    await theirs('how is Site'); await puts(); odds = -6
    await say('a ladder, no, the small one'); odds = 5
    const of = overheard.length, said = await say(words)
    expect(said).not.toBe('')
  })
  it('C2 nor of a long answer in it: the judge is asked', async () => {
    await theirs('how is Site'); await puts(); odds = -6
    await say('a ladder, no, the small one'); odds = 5
    mind = '<say>[calm] Đợi đến thứ hai à?</say>'
    expect(await say('khoan đã em ơi, chị thấy mấy cái hình trên đó chưa đẹp lắm, để thứ hai chị coi lại với mọi người rồi chị nói em biết nha')).toBe('Đợi đến thứ hai à?')
  })


  // A yes from across a full office is no yes yet: what it would send is said back first. Theirs, beside the Pro, goes at once.
  const whose = (): string[] => devices.sends.map((one) => `${reader.agent(one.agentId)!.name}: ${one.text.split('\n')[0]}`)
  const known = async (isFull: boolean): Promise<void> => {
    for (const words of ['how is Site', 'how is Shelf', 'how is Site', 'how is Shelf', 'how is Site']) await theirs(words, -20)
    odds = 6; if (isFull) await crowd()
  }
  const crowd = async (): Promise<void> => { odds = -6; for (const words of ['they sat there for an hour', 'the soup was too hot', 'she took the train', 'he never called me back']) expect(await say(words, -33)).toBe(''); odds = 6 }
  it.each(['yes', 'no', 'yes, open it'])('F2 "%s" beside the Pro goes at home however quiet', async (words) => {
    await known(false); await puts(); expect(await say(words, -23)).toMatch(/^(?:Open it, sent to |Sent to |Told )/)
  })
  it.each(['yes', 'yeah', 'okay'])('F1 "%s" where others were heard goes from near, and from far away it is said back first', async (words) => {
    await known(true); await puts()
    await say(words, -34); expect(whose()).toEqual([])
    await say(words, -21); expect(whose()).toHaveLength(1)
  })
  it('F5 and where nobody can say how loud it was, it goes', async () => {
    odds = -6; await theirs('how is Site'); for (const words of ['they sat there for an hour', 'the soup was too hot']) await say(words)
    await puts(); odds = 6; await say('yes'); expect(whose()).toEqual(['Site: Yes, open it'])
  })
  it('F3 at home a quiet yes is none: they hear that it was far away, and one from near goes', async () => { await known(false); await puts(); expect(await say('yes', -34)).toMatch(/^You sound far away\. Open it/); expect(whose()).toEqual([]); expect(await say('yes', -21)).toMatch(/^Open it, sent to /) })

  // Somebody new, in their first talk: the first yes there was sent whoever said it, as five sentences of theirs had to be known.
  const others = async (): Promise<void> => {
    odds = -6; for (const words of ['they sat there for an hour', 'the soup was too hot', 'she took the train', 'he never called me back']) await say(words, -42)
    odds = 6
  }
  // Three Pros in one office, and nobody else in it: a colleague's "Yes." to their own Chief, at the next desk but one.
  it('N3 with nothing known of their voice the first yes in a full office is said back first, and goes with the next', async () => {
    await theirs('how is Site'); await others(); await puts()
    await say('yes', -30); expect(whose()).toEqual([])
    await say('yes', -30); expect(whose()).toEqual(['Site: Yes, open it'])
  })
  it('N5 where one other voice was heard a yes from much farther away is asked about once, and does nothing', async () => {
    await known(false); odds = -6; expect(await say('they sat there for an hour', -33)).toBe(''); odds = 6
    await puts(); expect([await say('yes', -34), await say('yes', -34)]).toEqual([expect.stringMatching(/^You sound far away\. .*\?$/), 'Come a little closer and say yes.']); expect(whose()).toEqual([])
    expect(await say('yes', -22)).toMatch(/[Ss]ent/); expect(whose()).toHaveLength(1)
  })
  // Another Chief asks its person something, two desks from here: code alone took any question for theirs, as at home.
  it.each([['is the room\'s where the model says so', -2, ''], ['is theirs where it says that', 3, 'I see.']] as const)('N6 what only reads as an answer, from much farther away, is for the model to tell, at home too: it %s', async (_whose, says, answer) => {
    await known(false); await puts(); odds = says
    const asks = overheard.length
    expect(await say('The poster is ready. Print it?', -34)).toBe(answer); expect(overheard.length - asks).toBe(1)
  })
  // Who has just tapped stands at the Pro.
  it('N7 the first words after a tap are theirs whatever they are about, but for a voice from much farther away', async () => {
    await known(false); odds = -2
    for (const [loud, answer] of [[-21, 'I see.'], [-34, '']] as const) {
      talk.line({ over: 'tap' }); talk.line({ touch: 'talk' })
      expect(await say('the soup was too hot', loud), `${loud}`).toBe(answer)
    }
  })
  // Behind a tap a whole sentence of theirs was taken for somebody else's, and as if they had said nothing what waits was read out, open for an answer: a yes had gone to that (2027-01-02).
  const taps = async (): Promise<void> => { await known(false); odds = -5; for (const words of ['they sat there for an hour', 'she took the train home']) await say(words, -33); await puts(); talk.line({ over: 'tap' }); talk.line({ touch: 'talk' }) }
  it.each(['So what would you take along for a whole week by the sea with two small kids?', 'Are the shops open on Sunday?', 'the soup was too hot', 'Nên mang gì đi biển một tuần?'])('N9 the first sentence behind a tap is theirs who tapped, in a room of many too: "%s"', async (words) => {
    await taps()
    expect(await say(words, -21)).toBe('I see.')
    odds = 6; await named('yes', -21); expect(whose()).toEqual([])
  })
  it('N9h what comes from further away then is the room\'s: nothing is asked, nothing that waits is brought, and what is near behind it is asked about', async () => {
    await taps()
    expect(await say('the soup was too hot', -34)).toBe(''); expect(await say('what does it cost by the sea', -34)).toBe('')
    expect(await say('the soup was too hot', -21)).toBe('Was that for me?'); expect(whose()).toEqual([])
  })
  it('N9c what is said to somebody by name then is asked about, and brings nothing that waits', async () => {
    await taps()
    expect(await say('Daniel, did you lock the door?', -21)).toBe('Was that for me?')
    expect(devices.clips.at(-1)).not.toHaveProperty('about')
    expect(await say('she took the train', -34)).toBe('')
    odds = 6; asked.length = 0; expect(await say('No.', -21)).toBe('Noted.'); expect(asked).toEqual([]); await named('yes', -21); expect(whose()).toEqual([])
  })
  it('N9d and their yes to that has those words answered, and goes to nothing else', async () => {
    await taps(); await say('Daniel, what does it cost by the sea?', -21)
    odds = 6; asked.length = 0; expect(await named('Yes.', -21)).toBe('I see.')
    expect(asked.join()).toContain('what does it cost by the sea'); expect(whose()).toEqual([])
  })
  it.each(['Yes, it was.', 'It was.', 'Yeah, that was for you.', 'Yes, for you.', 'Of course it was.', 'That was for you, yes.', 'Đúng rồi.', 'Ừ, cho Chief đó.', 'Cho em đấy.'])('N9i also in more words than a yes: "%s"', async (yes) => {
    await taps(); await say('Daniel, what does it cost by the sea?', -21)
    odds = 6; asked.length = 0; await named(yes, -21)
    expect(asked.join()).toContain('what does it cost by the sea'); expect(whose()).toEqual([])
  })
  it.each(["No, it wasn't.", 'It was not.', "It wasn't for you.", 'Not for you.', 'No, that was for Daniel.', 'Không, nói với Daniel.', 'Không phải đâu.'])('N9j and a no in more words: "%s"', async (no) => {
    await taps(); await say('Daniel, what does it cost by the sea?', -21)
    odds = 6; asked.length = 0; expect(await named(no, -21)).toMatch(/^(?:Noted|Ghi nhận rồi)\.$/)
    expect(asked).toEqual([]); expect(whose()).toEqual([])
  })
  it.each([['Yes, what does it cost in June?', undefined], ["It isn't ready yet.", undefined], ['It was a long day.', undefined], ['Not today.', undefined], ['No, tell him to wait.', undefined], ['It was.', true], ['Not really.', false]] as const)('N9l and no more than those: "%s"', (words, is) => { expect(wasForMe(words)).toBe(is) })
  it.each(['Yes.', 'Yes, it was.'])('N9k but not one from further away: "%s"', async (yes) => {
    await taps(); await say('Daniel, what does it cost by the sea?', -21)
    odds = -5; asked.length = 0; expect(await named(yes, -34)).toBe('')
    expect(asked).toEqual([]); expect(whose()).toEqual([])
  })
  it('N9e what would go by those words is asked first', async () => {
    await taps(); expect(await say('Daniel, tell Shelf to use the short title', -21)).toBe('Was that for me?')
    odds = 6; await named('Yes.', -21); expect(whose()).toEqual([])
  })
  it('N9f another Chief is not asked, and nothing is brought for its words', async () => {
    await taps(); expect(await say("I'm passing that on. Sent to Shop!", -21)).toBe('')
    odds = 6; expect(await say('what does it cost', -21)).toBe('I see.'); expect(whose()).toEqual([])
  })
  it('N9g each time words are left to somebody else the log has one line of numbers, and no word of theirs', async () => {
    await taps(); logged.length = 0
    await say('the soup was too hot', -34)
    expect(logged.filter((one) => one.startsWith('talk: whose words'))).toEqual(['talk: whose words · for=another near=far under=14 odds=-5.0 judge=first tap=yes in=0 out=5'])
    talk.line({ over: 'tap' }); talk.line({ touch: 'talk' }); odds = 6; await say('how is Site', -21); odds = undefined; logged.length = 0
    await say('they sat there for an hour', -21)
    expect(logged.filter((one) => one.startsWith('talk: whose words'))).toEqual(['talk: whose words · for=another near=near under=1 odds=late judge=- tap=no in=0 out=6'])
  })
  it.each([['another Chief', "I'm passing that on. Sent to Shop!", -21], ['somebody further off', 'the soup was too hot', -34]])('N9b and with a second tap, where %s was all that it heard, nothing is: they want it to rest', async (_who, words, loud) => {
    await known(false); odds = -4; await puts(); talk.line({ over: 'tap' }); talk.line({ touch: 'talk' })
    const from = devices.clips.length
    talk.line({ touch: 'shut' })
    expect(await say(words, loud)).toBe('')
    expect(devices.clips).toHaveLength(from)
  })
  // "Lunch?" "Yes.", beside the Pro, in their own voice and as loud as ever: it had been the yes to what Chief had asked before that.
  it.each(['Yes.', 'Sure.', 'Okay.', 'No.', 'Go ahead.', 'Ừ.'])('Q1 "%s" right after somebody else has asked something is said back first', async (words) => {
    await known(false); await puts(); odds = -5
    expect(await say('Do you want some lunch?', -24)).toBe(''); odds = 6
    expect(await say(words, -20)).toMatch(/\?$/); expect(whose()).toEqual([])
    expect(await say('yes', -20)).toMatch(/[Ss]ent|Told|Done|have your/); expect(whose()).toHaveLength(1)
  })
  // "Are you coming for lunch?" "Yes, I am coming.": more than a yes, and nothing of it is what Chief had asked. Whose it is the model tells.
  it.each([['Yes, I am coming.', -5], ['No, not hungry yet.', -5], ['Yeah, give me five minutes.', -5], ['Ừ, tao xuống liền.', -5]] as const)('Q1b "%s" right after somebody else has asked something is to them where the model says so', async (words, says) => {
    await known(false); await puts(); odds = -5
    expect(await say('Do you want some lunch?', -24)).toBe('')
    odds = says
    expect(await say(words, -20)).toBe(''); expect(whose()).toEqual([])
  })
  it('Q1c and has an answer where the model thinks that it is for Chief', async () => {
    await known(false); await puts(); odds = -5
    expect(await say('Do you want some lunch?', -24)).toBe('')
    odds = 4
    expect(await say('Yes, I like it.', -20)).not.toBe('')
  })
  it.each([['who had asked nothing', 'the soup was too hot', 'yes'], ['who had, where theirs says what it is to', 'Do you want some lunch?', 'Yes, open it.']])('Q2 but goes at once after somebody %s', async (_who, words, theirs) => {
    await known(false); await puts(); odds = -5
    expect(await say(words, -24)).toBe(''); odds = 6
    expect(await say(theirs, -20)).toMatch(/[Ss]ent|Told|Done|have your/); expect(whose()).toEqual(['Site: Yes, open it'])
  })
  it('Q3 and where Chief has asked since, a yes is to that', async () => {
    await known(false); odds = -5; expect(await say('Do you want some lunch?', -24)).toBe(''); odds = 6
    await puts(); expect(await say('yes', -20)).toMatch(/[Ss]ent|Told|Done|have your/); expect(whose()).toEqual(['Site: Yes, open it'])
  })
  it('Q4 an order that Chief asked back about is no other', async () => {
    await known(false); expect(await say('tell Shelf to wait', -34)).toBe('You sound far away. Shall I tell Shelf: wait?'); expect(await say('Yes.', -20)).toMatch(/[Ss]ent|Told|Done|have your/)
    talk.line({ heard: { id: 'half', text: 'tell Shelf to use the short title', unsure: 'tell Shelf to use the short title'.split(' '), loud: -20 } })
    await devices.until(() => devices.clips.some(({ text }) => /^Shall I tell Shelf.*title/.test(text)))
    odds = -5; expect(await say('Do you want some lunch?', -24)).toBe(''); odds = 6
    expect(await say('Yes.', -20)).toMatch(/^Shall I tell Shelf/); expect(whose()).toHaveLength(1)
    expect(await say('Yes.', -20)).toMatch(/[Ss]ent|Told|Done|have your/); expect(whose()).toHaveLength(2)
  })
  // Two Chiefs at neighbouring desks, in the first minute: code took the other one's question for theirs, and answered it.
  it.each([['The poster is ready. Print it?', 'Yes.'], ['The label is done. Send it to the shop?', 'Do it.'], ['The shop is ready. Open it tonight?', 'Yes.'], ['Poster xong rồi. In luôn không?', 'Có.']])('Q5 "%s" was answered as theirs, and "%s" after it is asked back all the same', async (words, yes) => {
    await known(false); await puts(); expect(await say(words, -26)).toBe('I see.')
    expect(await say(yes, -26)).toMatch(/\?$/); expect(whose()).toEqual([])
    expect(await say('Yes, open it.', -20)).toMatch(/[Ss]ent|Told|Done|have your/); expect(whose()).toEqual(['Site: Yes, open it'])
  })
  // They tapped, said nothing, and heard what waits. Then the other Chief spoke, again and again: each time the same question came once more.
  it('N10 what waits is brought once in a talk, however often somebody else speaks before their first words', async () => {
    await known(false); odds = -4; await puts(); talk.line({ over: 'tap' }); talk.line({ touch: 'talk' })
    const from = devices.clips.length
    talk.line({ nothing: true }); await devices.until(() => devices.clips.length > from)
    for (const words of ['The poster is ready. Print it?', "I'm passing that on. Sent to Shop!", 'the soup was too hot']) expect(await say(words, -34)).toBe('')
    expect(devices.clips.slice(from).map(({ text }) => text)).toEqual([expect.stringContaining('Open it to the testers tonight?')])
    // Their own words are heard as ever.
    odds = 1; expect(await say('what does it cost', -21)).toBe('I see.'); expect(await named('yes, Site', -21)).toBe('Open it, sent to Site.')
  })
  it('N11 said again it is heard, but not from much farther away', async () => {
    await known(false); odds = -2.5
    for (const loud of [-34, -34]) expect(await say('it should be blue all over', loud)).toBe('')
    expect(await say('it should be blue all over', -22)).toBe('I see.')
  })
  // "Shall I tell Shelf to wait?", and the other Chief said "Yes?" three metres away: Shelf was told to wait (e2e/chiefBeside.e2e.ts, 2026-12-30).
  it('N12 a yes from much farther away to what Chief offered is asked about once, and does nothing, whatever it says, nor does an order from there', async () => {
    await known(false); odds = -6; expect(await say('they sat there for an hour', -33)).toBe(''); odds = 6
    talk.line({ heard: { id: 'half', text: 'tell Shelf to use the short title', unsure: 'tell Shelf to use the short title'.split(' '), loud: -20 } })
    await devices.until(() => devices.clips.some(({ text }) => /^Shall I tell Shelf/.test(text)))
    expect(await say('Yes.', -34)).toMatch(/^You sound far away\. .*\?$/)
    expect(await say('Yes, the short title.', -34)).toBe('Come a little closer and say yes.')
    for (const words of ['Yes, the short title.', 'tell Site to wait', 'tell Site to wait']) expect(await say(words, -34)).toBe('')
    expect(whose()).toEqual([])
    await say('Yes.', -20); expect(whose()).toEqual([expect.stringMatching(/^Shelf: .*short title/i)])
  })
  // "Cancel that." and "Yes.", both said to the other Chief three metres away: the first was asked back, and the second sent it (chiefBeside.e2e.ts, 1 of 5).
  const doubted = async (): Promise<void> => {
    await known(false); odds = -6; expect(await say('they sat there for an hour', -33)).toBe(''); odds = 6
    await puts(); await say('Yes, open it.', -20); expect(whose()).toHaveLength(1)
    // From there it stops nothing, and is asked about once (fromAfar.spec.ts).
    expect([await say('Cancel that.', -34), await say('Cancel that.', -34)]).toEqual(['Stop Site?', ''])
  }
  it.each(['Yes.', 'Okay.', 'Exactly.', 'Yes, that is what I mean.'])('N13 "%s" from there is not enough for what was doubted from there', async (words) => {
    await doubted()
    for (const _ of [1, 2]) await say(words, -34)
    expect(whose()).toHaveLength(1)
  })
  it.each([['Yes.', -22], ['Cancel that.', -22], ['Ask Site to stop.', -22]])('N14 "%s" at %d dB is: beside the Pro', async (words, loud) => {
    await doubted(); await say(words, loud); expect(whose()).toEqual(['Site: Yes, open it', expect.stringMatching(/^Site: .*(?:wait|stop)/i)])
  })
  // Beside the Pro a "Cancel that." is their order to stop, and goes. The same three metres away, to the other Chief, is no second one, nor is theirs said twice.
  it.each([['Cancel that.', -34], ['Cancel that.', -21]] as const)('N17 "%s" at %d dB, after the same of theirs went', async (words, loud) => {
    await known(false); odds = -6; expect(await say('they sat there for an hour', -33)).toBe(''); odds = 6
    await puts(); await say('Yes, open it.', -20); expect(await say('Cancel that.', -20)).toMatch(/I told Site to stop\.$/)
    expect(whose()).toHaveLength(2)
    await say(words, loud); expect(whose()).toHaveLength(2)
  })
  it('N15 and a no from there ends nothing: that it is to stop is theirs to say, from near', async () => {
    await doubted(); await say('No.', -34); expect(whose()).toHaveLength(1); await say('Yes.', -20); expect(whose()).toHaveLength(2)
  })
  // Whoever sits at the next desk talks as much as they do. Each sentence of that one that was taken for theirs was learned from, until its loudness
  // was "how loud they mostly are", and nothing from there was far any more: one sentence in twenty-five went to the wrong agent.
  describe('how loud they are is learned from what is surely theirs', () => {
    /** The next desk's, taken for theirs by the words alone. */
    const beside = async (loud: number): Promise<void> => { odds = 6; for (let i = 0; i < 12; i++) await say(i % 2 ? 'Thanks.' : 'how is it going', loud) }
    const isDoubted = async (loud: number): Promise<boolean> => { await puts(); const n = whose().length, said = await say('Yes.', loud); return whose().length === n && !/^Sent/.test(said) }
    it('L1 and not from the next desk, however much is said there', async () => {
      for (const _ of [1, 2, 3]) await theirs('how is Site', -19)
      await beside(-30); odds = -6; await say('they sat there for an hour', -30); odds = 6
      expect([await isDoubted(-30), await isDoubted(-19)]).toEqual([true, false])
    })
    it('L2 with nothing known yet it is the sentence they tapped for, whatever was heard before it', async () => {
      await theirs('Tell me a joke.', -19); await beside(-34); odds = -6; await say('they sat there for an hour', -34); odds = 6
      expect([await isDoubted(-34), await isDoubted(-19)]).toEqual([true, false])
    })
    // Who picks from the list, or stops Chief with a touch, stands at the Pro as well: they never tapped, and nothing was known of their voice.
    it.each([['at once', ''], ['once somebody else has spoken', 'they sat there for an hour'], ['once another Chief has', "I'm passing that on. Sent to Shop!"]])('L5 and from what they say after any touch of theirs, %s', async (_when, others_) => {
      talk.line({ over: 'tap' }); await puts()
      if (others_) { odds = -6; await say(others_, -34); odds = 6 }
      await theirs('Not yet.', -19); talk.line({ over: 'tap' })
      // A second one would make it a room of many, where a bare yes of nobody sends anything (byName.ts).
      await beside(-34); if (!others_.startsWith('they')) { odds = -6; await say('they sat there for an hour', -34); odds = 6 }
      expect([await isDoubted(-34), await isDoubted(-19)]).toEqual([true, false])
    })
    it('L4 nor at another computer of theirs, whose Pro hears them from elsewhere', async () => {
      const there = new Book(folder('bbbbbbbb'))
      for (let i = 0; i < 20; i++) there.write('talk', { t: new Date(Date.now() - 60_000 + i).toISOString(), heard: 'how is Site', said: 'It works.', loud: -36 })
      there.readOn(); book.readOn()
      const base = book.have(); book.take(there.after(base, 1e6).lines, base); talk.shared()
      await theirs('how is Site', -19); await beside(-36); odds = -6; await say('they sat there for an hour', -36); odds = 6
      expect([await isDoubted(-36), await isDoubted(-19)]).toEqual([true, false])
    })
    it('L3 and where they sit down farther away from it, what they say of their own agents right behind a touch teaches it that', async () => {
      for (const _ of [1, 2, 3]) await theirs('how is Site', -19)
      odds = -6; await say('they sat there for an hour', -30); odds = 6
      expect(await isDoubted(-30)).toBe(true); await say('Yes, open it.', -30)
      for (let i = 0; i < 12; i++) { if (i % 2 === 0) { talk.line({ over: 'silence' }); await new Promise((done) => setTimeout(done, 5)); talk.line({ touch: 'talk' }) } await say(i % 2 ? 'how is Shelf' : 'how is Site', -30) }
      expect(await isDoubted(-30)).toBe(false)
    })
  })
  // "What waits?" from there was doubted, though nothing is sent for that, and what came next from there went for it.
  it('N16 a doubt is about what Chief then asked, and not about what is said next', async () => {
    await known(false); odds = -6; expect(await say('they sat there for an hour', -33)).toBe(''); odds = 6
    await puts(); await say('What waits?', -34)
    expect(await say('No, wait.', -34)).toMatch(/^You sound far away\. .*\?$/); expect(whose()).toEqual([])
    expect(await say('Yes.', -20)).toMatch(/[Ss]ent|Told|Done|have your/)
  })
  // Nobody else had been heard there yet. "Cancel that." three metres away, right after "Sent!", was asked back as any change of mind is, and the "Yes." from
  // there went (chiefBeside.e2e.ts, 1 of 8). At home one more yes is enough, from wherever they are.
  it('N19 what is asked back of words from far away is not sent by a yes from there, also where nobody else was heard', async () => {
    await known(false); await puts(); await say('Yes, open it.', -20)
    for (const words of ['Cancel that.', 'Yes.', 'Yes.']) await say(words, -34)
    expect(whose()).toEqual(['Site: Yes, open it']); expect(await say('Cancel that.', -20)).toMatch(/I told Site to stop\.$/); expect(whose()).toHaveLength(2)
  })
  // A colleague beside the Pro, 12 dB softer, had it sent at once: nobody else had been heard yet (2027-01-01).
  it.each([[-33, true], [-26, false]])('N21 an order for an agent of theirs from %d dB, where they are at -20 and nobody else was heard', async (loud, isAsked) => {
    for (let i = 0; i < 6; i++) await theirs(i % 2 ? 'how is Site' : 'how is Shelf', -20)
    odds = 6
    const said = await say('Tell Site to start the build.', loud)
    expect([/\?$/.test(said), firsts()]).toEqual([isAsked, isAsked ? [] : ['Start the build.']])
    if (!isAsked) return
    await named('Yes.', loud); expect(firsts()).toEqual([])
    await named('Yes.', -20); expect(firsts()).toEqual(['Start the build.'])
  })
  const heardThem = async (): Promise<void> => { for (let i = 0; i < 6; i++) await theirs(i % 2 ? 'how is Site' : 'how is Shelf', -20); odds = 6 }
  it('N22 nor does the next one from there, be it behind what was said back of the first, or behind an order of theirs', async () => {
    await heardThem()
    await say('Tell Site to start the build.', -33)
    expect(await say('And tell Shelf to print the menu too.', -33)).toBe('')
    expect(firsts()).toEqual([])
  })
  it('N23 what cannot be taken back is ordered by nobody from there', async () => {
    await heardThem()
    expect(await say('Tell Shelf to delete the old photos.', -33)).toMatch(/^You sound far away\. .*\?$/)
    await say('Yes.', -33)
    expect(firsts()).toEqual([])
  })
  it('N23b also right behind an order for the same agent', async () => {
    await heardThem()
    await say('Tell Site to start the build.', -33)
    expect(await say('Tell Site to delete the logs.', -33)).toBe('')
    for (const _ of [1, 2]) await say('Yes.', -33)
    expect(firsts().join()).not.toMatch(/delete/i)
  })
  it.each([['No, Shelf.', /^Shall I tell Shelf: start the build\?$/], ['No, tell Shelf.', /^Shall I tell Shelf: start the build\?$/]])('N23c "%s" puts the name right from near, and not from there', async (words, says) => {
    await heardThem()
    await say('Tell Site to start the build.', -33)
    expect(await say(words, -33)).toBe('Come a little closer and say it again.'); expect(await say(words, -20)).toMatch(says)
  })
  it('N24 a soft yes of their own opens the talk to nobody else', async () => {
    await heardThem()
    expect(await say('Tell Site to start the build.', -30)).toMatch(/\?$/)
    await named('Yes.', -27); expect(firsts()).toEqual(['Start the build.'])
    expect(await say('Tell Shelf to print the menu.', -30)).toMatch(/\?$/); expect(firsts()).toHaveLength(1)
  })
  it.each(['Chief, tell Site to start the build.', 'Tell Site to open it.'])('N25 "%s" from there is for Chief, and asked first', async (words) => {
    await heardThem()
    if (!words.startsWith('Chief')) { await puts(); odds = 6 }
    expect([await say(words, -33), whose().length]).toEqual([expect.stringMatching(/^You sound far away\. .*\?$/), 0])
    await say('Yes.', -20); expect(whose()).toHaveLength(1)
  })
  it('N20 and at home a yes from there is none to what Chief asked by itself: one from near is', async () => {
    await known(false); for (const _ of [1, 2]) { await puts(); await say('Yes.', -34); expect(whose()).toHaveLength(_ - 1); await say('Yes.', -20); expect(whose()).toHaveLength(_) }
  })
  // To a colleague beside the Pro they are as loud as to Chief: once their voice was known, "Are we going for lunch?" had an answer (chiefRoom.e2e.ts).
  it.each([['at home a near voice says nothing of whom it speaks to', false, -2.6, ''], ['in a full office it tells theirs from the others\'', true, 4, 'I see.']] as const)('N18 %s', async (_what, isFull, says, answer) => {
    await known(isFull); odds = says
    expect(await say('it should be blue all over', -20)).toBe(answer)
    if (isFull) expect(await say('it should be green all over', -30)).toBe('')
  })
  it('N4 and where nobody else was heard their first yes goes at once', async () => {
    await puts(); odds = 6; expect(await say('yes', -45)).toMatch(/^Open it, sent to /)
  })

  // A quiet desk, and a full office, for a day, with a model that is wrong one time in ten.
  const OF_THEIRS = ['how is Site', 'what is going on', 'tell Shelf to wait', 'and the other one?', 'why is that', 'make it blue then', 'the small one', 'what a day', 'can you say that again', 'not that one', 'is it done', 'okay', 'tell me more', 'what did it cost', 'I think we should wait', 'who asked for that', 'never mind', 'sing me something', 'stop', 'thanks', 'good', 'how long does it take', 'leave it to Mia', 'show it on the page', 'and tomorrow?', 'that is wrong', 'I said the small one', 'what waits', 'next', 'later']
  const OF_THE_ROOM = ['did you see the match', 'the train was late again', 'pass me the salt', 'he never called me back', 'she is at the dentist', 'is this seat free', 'yeah right', 'I had the soup', 'no way', 'they moved the meeting', 'okay see you', 'hold that door', 'what?', 'yes', 'we met at three', 'the printer is stuck', 'who took my mug', 'open the window please', 'it rains all week', 'sure, tomorrow', 'nice shoes', 'how is it going', 'call me when you are down', 'the second floor is locked', 'no, she told me', 'that is what I said', 'leave the keys with Tom', 'he is in a call', 'ask Lisa', 'two coffees please']
  let seed = 7; const random = (): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
  const odd = (isTheirs: boolean): number => (random() < 0.1 ? -1 : 1) * (isTheirs ? 1 : -1) * (1.5 + 4 * random())
  it.each([['at home', 0], ['in a full office', 2]] as Array<[string, number]>)('a day %s: who says it again is heard, and nothing of the room\'s is sent', async (_, rooms) => {
    const all = OF_THEIRS.length * 4, quiet = ['okay', 'thanks', 'good', 'never mind'], lost: string[] = [], sent: string[] = []
    let silent = 0, answered = 0
    for (let i = 0; i < all; i++) {
      if (i % 8 === 0) { talk.line({ over: 'silence' }); talk.line({ touch: 'talk' }) }
      if (i % 5 === 4 && (!beta || decisions.get(beta.id)?.how)) await puts()
      for (let k = 0; k < rooms; k++) {
        const words = OF_THE_ROOM[(i * 2 + k) % OF_THE_ROOM.length]!, n = devices.sends.length
        odds = odd(false)
        if (await say(words, -31 - 6 * random())) answered++
        if (devices.sends.length > n) sent.push(words)
      }
      const words = OF_THEIRS[i % OF_THEIRS.length]!
      odds = odd(true)
      if (await say(words, -20 - 5 * random()) || quiet.includes(words)) continue
      silent++
      odds = odd(true)
      if (!await say(words, -18)) lost.push(words)
    }
    // Lost is what the model has clearly for the room twice.
    expect(sent).toEqual([]); expect(lost.length).toBeLessThan(3)
    // The model alone errs in 12 of theirs, and in 24 of the room's. Where others are about it has to be surely theirs, and is said again otherwise.
    expect(silent).toBeLessThan(rooms ? 40 : 12)
    expect(answered).toBeLessThan(rooms ? 20 : 40)
  }, 60_000)
})

describe('a slow one', () => {
  it.each([[-6, 'did it rain in the night?'], [-6, 'where did they put the ladder?'], [-6, 'is it still raining?'], [6, 'did it rain in the night?']] as Array<[number, string]>)('S1 odds %s for "%s", told after Chief would have said that it takes a moment', async (is, words) => {
    const book = new Book(folder()), reader = new FakeReader(), devices = new FakeDevices()
    reader.add('Site')
    const decisions = await openDecisions({ book, reader, model: 'm', log: () => {} }), session: Session = { ask: async () => ({ text: '<say>[calm] I see.</say>', tokens: 1 }), close: async () => {} }
    const steps: string[] = []
    const talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery: openDelivery({ reader, decisions, devices }), devices, session, log: (line) => { steps.push(line) }, trace: ((step: { code?: string[] }) => { if (step.code) steps.push(...step.code); return 'x' }) as never, limits: { ...LIMITS, word: 60 }, whom: async () => { await new Promise((done) => setTimeout(done, 250)); return is } })
    talk.line({ touch: 'talk' })
    const say = async (text: string): Promise<void> => { talk.line({ heard: { id: `v${Math.random()}`, text } }); await new Promise((done) => setTimeout(done, 40)); for (let i = 0; i < 100 && talk.turn(); i++) await new Promise((done) => setTimeout(done, 20)) }
    await say('how is Site')
    const from = devices.pieces.length
    await say(words)
    const said = devices.pieces.slice(from).map((clip) => `${clip.text}${clip.more ? ' …' : ''}`).join(' | ')
    if (is < 0) expect(said).toBe('')
    await talk.close(); decisions.stop()
  })
})

it('a key that does not come is waited for no longer than the word', async () => {
  const over = new AbortController(), told = toWhom({ heard: 'the small one', past: [] }, { baseUrl: 'http://127.0.0.1:1', model: 'm', key: () => new Promise(() => {}) }, over.signal)
  over.abort()
  expect(await told).toBeUndefined()
})
