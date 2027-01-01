/**
 * Several Pros in one office, each with its own person and its own Chief. What one Chief says aloud, the next one's open microphone hears:
 * "Okay.", which each says as an order goes, was sent as the yes to what the other had just asked (2026-12-29). Made-up words only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import { ANYBODYS, GOT, STANDBY } from '../standby.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery } from './deliver.js'
import { isAnswer, isYesOrNo } from './heard.js'
import { openNotes } from './notes.js'
import { greetSaid, introSaid, ofItselfSaid, quietSaid, restOfFirst } from './opening.js'
import { leftSaid, stillOpenSaid, stuckSaid } from './picking.js'
import { doubtedBeside, isChiefs, withoutChiefs } from './room.js'
import type { Session } from './session.js'
import { askSaid, backSaid, decidedSaid, heardSaid, isAnswerAlone, knowsSaid, needlessSaid, nothingSaid, onlyThisSaid, optionsSaid, outcomeSaid, SAID, tellSaid, withoutAnswer, type Told } from './speech.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, obeys, readsHalf } from './testing/fakes.js'
import { dueSaid } from './deadline.js'
import { thenSaid } from './when.js'

const bare = (text: string): string => text.replace(/\[\w+\] ?/g, '')

describe('what another Chief says beside this one', () => {
  let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, site: ChiefAgent, beta: Decision
  /** What the model says of whom words were for, and how often it and the talk's own were asked. */
  let odds: number, asks: number, voices: number
  const opens = async (): Promise<void> => {
    const book = new Book(folder())
    reader = new FakeReader()
    devices = new FakeDevices()
    ;[site] = ['Site', 'Shelf'].map((name) => reader.add(name))
    decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
    asks = voices = 0
    odds = 5
    const delivery = openDelivery({ reader, decisions, devices }), session: Session = { ask: obeys(() => talk, delivery, () => reader.agents(), async () => { asks++; return { text: '<say>[calm] I see.</say>', tokens: 1 } }), close: async () => {} }
    talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {}, whom: async () => { asks++; return odds }, through: readsHalf(new Set(['tell Shelf to'])) })
    talk.line({ touch: 'talk' })
  }
  const closes = async (): Promise<void> => { await talk.close(); decisions.stop() }
  beforeEach(opens)
  afterEach(closes)
  /** What is heard, as loud as their own voice unless told, and what this Chief says to it. */
  const heard = async (text: string, loud = -22): Promise<string> => {
    const from = devices.clips.length, ends = devices.ends
    talk.line({ heard: { id: `v${++voices}`, text, loud } })
    await devices.until(() => devices.clips.length > from || devices.ends > ends)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    return devices.clips.slice(from).map((clip) => clip.text).join(' ')
  }
  /** This Chief asks its own person something, in the middle of their talk: whether it may, or [toDo], to do something themselves. */
  const puts = async (tongue: 'en' | 'vi' = 'en', toDo = false): Promise<void> => {
    await heard(tongue === 'vi' ? 'Site sao rồi' : 'how is Site')
    beta = decisions.add(toDo ? {
      kind: 'other', agent: site.id, message: reader.write(site, 'agent', 'The lamp is dark. Can you plug it in?').n, question: 'Plug the lamp in?', options: ['It is plugged in', 'Not today'],
      facts: [], spoken: tongue === 'vi' ? 'Đèn không sáng. Cắm điện giúp được không?' : 'The lamp is dark. Can you plug it in?', pick: 0, why: 'It has no power.', topic: 'The lamp', no: 1,
    } : {
      kind: 'other', agent: site.id, message: reader.write(site, 'agent', 'The beta is ready. Should I open it?').n, question: 'Open the beta to the testers?', options: ['Yes, open it', 'No, wait'],
      facts: [], spoken: tongue === 'vi' ? 'Bản thử xong rồi. Mở cho mọi người tối nay nhé?' : 'The beta is ready. Open it to the testers tonight?', pick: 0, why: 'It is green.', topic: 'Open the beta', yes: 0, no: 1,
    })
    talk.line({ touch: 'next', decision: beta.id })
    await devices.until(() => devices.clips.some((clip) => clip.text.includes(beta.spoken.split('. ')[1]!)))
    asks = 0
  }
  /** A word or two may be anybody's ("Noted."), and so may a few more. Such a one may be answered, and does nothing. */
  const isAnybodys = (words: string): boolean => words.split(' ').length < 3 || ANYBODYS.includes(words)

  /** No agent hears of it, and nothing is settled: at most it waits, which is what "ask me again in a minute" asks for. */
  const doesNothing = (): void => { expect(devices.sends).toEqual([]); expect([undefined, 'later']).toContain(decisions.get(beta.id)?.how) }

  const ALL = (['en', 'vi'] as const).flatMap((tongue) => STANDBY[tongue].map((text) => [bare(text), tongue] as const))
  it.each(ALL)('is nothing to this one, right after its own question: "%s"', async (words, tongue) => {
    await puts(tongue)
    const answer = await heard(words)
    doesNothing()
    if (isAnybodys(words)) return
    expect([answer, asks]).toEqual(['', 0])
    // The question stands, and their own word is heard as ever: at once, or said back where the other had asked something.
    const yes = tongue === 'vi' ? 'Ừ.' : 'Okay.', back = await heard(yes)
    if (words.includes('?')) { expect([back.endsWith('?'), devices.sends]).toEqual([true, []]); await heard(yes) }
    expect(devices.sends).toHaveLength(1)
  })
  it.each(ALL)('nor right after it asked them to do something: "%s"', async (words, tongue) => {
    await puts(tongue, true)
    const answer = await heard(words)
    if (!isAnybodys(words)) expect(answer).toBe('')
    doesNothing()
  })

  it.each(["I'm passing that on. Sent to Docs!", "I'm passing that on. It is with my-blog v1.2 now.", 'Để chuyển lời ngay. Gửi cho Docs và web in shop rồi nhé!', "They'll have it in a second. Sent to Site, Docs and 3 others!", 'Đang chuyển lời đây. Docs nhận được rồi.', "I'm checking that for you. Your message is on its way.", 'Nothing needs you right now. I\'m here if you need me.'])('is so too where it says several in one breath: "%s"', async (words) => {
    await puts()
    expect(await heard(words)).toBe('')
    expect([devices.sends, asks]).toEqual([[], 0])
  })

  // In one recording, as between desks: what the other said is taken off, and what is left was said by somebody.
  it.each([["I'm checking that for you. Yes, open it."], ["Yes, open it. I'm passing that on. It is with Docs now."], ["I'm passing that on. Sent to Docs! Yes, open it."]])('takes nothing from what their own person says in the same breath, which is asked back: "%s"', async (words) => {
    await puts()
    expect(await heard(words)).toBe('Open it, to Site?')
    expect(devices.sends).toEqual([])
    await heard('yes')
    expect(devices.sends).toHaveLength(1)
  })
  // "Tell Docs to draft a lunch invitation for noon." was read back as if it had been heard wrong, for what stood before it (2026-12-31).
  it.each(["I'm passing that on. Sent to Docs! Tell Shelf to draft a lunch invitation for noon.", "Tell Shelf to draft a lunch invitation for noon. I'm passing that on. Sent to Docs!"])('and an order to one of theirs that stands whole beside it goes at once: "%s"', async (words) => {
    await heard('how is Site')
    expect(await heard(words)).toMatch(/Shelf/)
    expect(devices.sends.map(({ agentId, text }) => [reader.agent(agentId)!.name, text])).toEqual([['Shelf', expect.stringMatching(/draft a lunch invitation for noon/i)]])
  })

  // Only what stands whole goes so: cut in the sentence, half said, to nobody of theirs, doubted by the recognizer or past taking back, it is said back first.
  it.each<[string, string, string[]?]>([
    ['it was cut in the sentence', "Shelf to draft a lunch invitation for noon. I'm passing that on. Sent to Docs!"], ['it is to nobody of theirs', "I'm passing that on. Sent to Docs! Tell Paper to draft a lunch invitation for noon."],
    ['the recognizer doubts a word of it', "I'm passing that on. Sent to Docs! Tell Shelf to draft a lunch invitation for noon.", ['noon']], ['it cannot be taken back', "I'm passing that on. Sent to Docs! Tell Shelf to delete all the photos."],
  ])('but not where %s', async (_, words, unsure) => {
    await heard('how is Site')
    const from = devices.clips.length, ends = devices.ends
    talk.line({ heard: { id: 'w1', text: words, loud: -22, ...(unsure && { unsure }) } })
    await devices.until(() => devices.clips.length > from || devices.ends > ends)
    while (talk.turn()) await new Promise((done) => setImmediate(done))
    expect(devices.sends).toEqual([])
  })
  it.each<[string, string[] | undefined, { unsure?: string[]; why?: string }]>([
    ["I'm passing that on. Sent to Docs! Tell Shelf to draft it.", undefined, {}], ["I'm passing that on. Sent to Docs! Tell Shelf to draft it.", ['Docs'], {}], ["I'm passing that on. Sent to Docs! Tell Shelf to draft it.", ['draft'], { unsure: ['draft'], why: 'the recognizer doubts "draft"' }],
    ["Tell Shelf to draft it I'm passing that on. Sent to Docs!", undefined, { unsure: ['it'], why: 'another Chief spoke beside it, in the same sentence: doubted where it was cut, at "it"' }],
    ["I'm passing that on. Sent to Docs! Yes, open it.", undefined, { unsure: ['Yes,', 'open', 'it.'], why: 'another Chief spoke beside it, and what is left is no whole order to an agent of theirs: every word of it is doubted' }],
  ])('and why a word is doubted is told: "%s", the recognizer %s', (words, unsure, is) => { expect(doubtedBeside(words, withoutChiefs(words)!, unsure, reader.agents())).toEqual(is) })

  it('a lamp beside it that has no answer is nobody: no model is asked, nothing is said to it or sent, and what waits still does', async () => {
    await puts()
    asks = 0
    const from = devices.sends.length
    for (const words of ["Sorry. I couldn't answer that. Could you ask me again?", "Sorry, I'm going to be slower just now."]) expect(await heard(words)).toBe('')
    expect([asks, devices.sends.length - from, decisions.get(beta.id)?.call]).toEqual([0, 0, undefined])
    expect(await heard('Yes, open it.')).toContain('Open it, sent to Site.')
  })
  it('and what it goes on to say in words of its own is for the model to tell', async () => {
    await puts()
    odds = -5
    expect(await heard("I'm checking that for you. Kettle still runs its tests.")).toBe('')
    expect([devices.sends, asks]).toEqual([[], 1])
  })

  // What code makes for the moment, as it leaves the loudspeaker (voice.ts): "Okay, Site knows." was a yes.
  const at = Date.parse('2026-12-29T14:00:00'), ok = (who: string): Told => ({ who, ok: true })
  const MADE = (tongue: 'en' | 'vi'): string[] => [
    ...Object.values(SAID).map((one) => one[tongue]), knowsSaid('Kettle', tongue), thenSaid(at + 3_600_000, at, tongue), thenSaid(at + 86_400_000, at, tongue), dueSaid(at + 7 * 3_600_000, 'Kettle', at, tongue), askSaid('Kettle', tongue), tellSaid('Kettle', 'use dollars', tongue),
    backSaid('Yes, ship it', tongue), ...(tongue === 'vi' ? ['Chưa', 'Không', 'Có'] : ['Not yet', 'No', 'Yes', 'Later']).flatMap((option) => [backSaid(option, tongue), heardSaid(option, tongue)]), optionsSaid(['Yes, ship it', 'Not today'], tongue), ...[0, 1, 2].map((way) => outcomeSaid([ok('Kettle')], tongue, way)), outcomeSaid([ok('Kettle'), ok('Porch')], tongue), onlyThisSaid('Ship it on Friday?', tongue), decidedSaid('the print', 'Yes, print it', tongue),
    nothingSaid({ agents: 0, starting: false }, tongue), nothingSaid({ agents: 3, starting: false }, tongue), greetSaid(1, 'the print', 0, tongue), greetSaid(3, 'the print', 1, tongue), quietSaid(0, tongue), quietSaid(1, tongue), needlessSaid('The label', tongue), ...(['there', 'who', 'how', 'off', 'hears', 'light', 'test', 'this', 'near', 'kept', 'new'] as const).map((what) => ofItselfSaid(what, tongue)),
    introSaid(0, { agents: 21, isReading: true, tongue }), introSaid(2, { agents: 21, isReading: false, tongue }), ...[0, 1, 3].map((n) => restOfFirst(n, false, tongue)),
    leftSaid(1, true, tongue), leftSaid(1, false, tongue), leftSaid(3, false, tongue), stillOpenSaid(['Kettle'], 2, false, tongue), stillOpenSaid(['Kettle'], 0, true, tongue), stuckSaid(['Kettle'], true, tongue), stuckSaid(['Kettle', 'Porch'], false, tongue),
  ]
  it.each((['en', 'vi'] as const).flatMap((tongue) => [...new Set(MADE(tongue).map((text) => bare(withoutAnswer(text))))].map((text) => [text, tongue] as const)))('nor is what code makes for the moment, whomever the model takes it for: "%s"', async (words, tongue) => {
    for (const is of [-5, 5]) {
      await puts(tongue)
      odds = is
      await heard(words)
      doesNothing()
      await closes()
      await opens()
    }
  })

  // Nor is any of it the yes to an order that this one has just asked back.
  it.each((['en', 'vi'] as const).map((tongue) => [tongue] as const))('and sends no order that Chief asked back about: %s', async (tongue) => {
    const wrong: string[] = []
    for (const words of new Set([...STANDBY[tongue], ...MADE(tongue), tongue === 'vi' ? 'Có?' : 'Yes?'].map((text) => bare(withoutAnswer(text))))) for (const is of [-5, 5]) {
      await heard(tongue === 'vi' ? 'Site sao rồi' : 'how is Site')
      const from = devices.clips.length
      talk.line({ heard: { id: `o${++voices}`, text: tongue === 'vi' ? 'nhắn Shelf dùng tên ngắn' : 'tell Shelf to use the short title', unsure: [tongue === 'vi' ? 'ngắn' : 'short'], loud: -22 } })
      await devices.until(() => devices.clips.slice(from).some(({ text }) => text.includes('Shelf') && text.endsWith('?')))
      odds = is
      const answer = await heard(words)
      if (devices.sends.length) wrong.push(`${is} "${words}" -> "${answer}"`)
      await closes()
      await opens()
    }
    expect(wrong).toEqual([])
  }, 120_000)

  // Asked back without its "Not yet," it was "Yes?", and the yes to what the next Chief had offered.
  it.each([['Not yet', 'en'], ['No', 'en'], ['Yes', 'en'], ['Later', 'en'], ['Chưa', 'vi'], ['Không', 'vi'], ['Có', 'vi']] as const)('an option that is an answer by itself is asked back whole: "%s"', (option, tongue) => {
    const said = bare(withoutAnswer(backSaid(option, tongue)))
    expect(said.toLowerCase()).toContain(option.toLowerCase()); expect(said).toMatch(/\?$/)
    // A question, also where nobody writes its mark, and no answer in the next one's ears.
    for (const heard of [said, said.replace('?', '.')]) expect([isAnswer({ options: ['Yes, open it', 'No, wait'] }, heard), isYesOrNo(heard)]).toEqual([false, false])
  })

  it('is nothing too as the first words after a tap', async () => {
    expect(await heard('It stays on your list.')).toBe('')
    expect(asks).toBe(0)
  })

  it('is no part of a sentence of theirs that a pause has cut', async () => {
    await puts()
    talk.line({ perhaps: { id: `v${voices + 1}`, text: 'tell Shelf to' } })
    await new Promise((done) => setImmediate(done))
    expect(await heard('tell Shelf to')).toBe('Tell Shelf to… what?')
    expect(await heard('Shall I bring it up again later?')).toBe('')
    expect(devices.sends).toEqual([])
    // Theirs goes on where they had stopped.
    expect(await heard('stop')).toMatch(/Shelf/)
  })

  // It knows then where it stands: beside another Chief, whose person speaks to it here as well.
  it('makes a full office of the room: what only may be theirs is asked about from then on', async () => {
    await puts()
    odds = -3
    // At home a doubt is for them.
    expect(await heard('It is green. I would open it.')).not.toBe('')
    await closes()
    await opens()
    await puts()
    odds = -3
    expect(await heard("I'm passing that on. Sent to Docs!")).toBe('')
    expect(await heard('It is green. I would open it.')).toBe('')
    expect(devices.sends).toEqual([])
    // Their own yes, beside the Pro, goes at once there too.
    odds = 5
    await heard('Okay.')
    expect(devices.sends).toHaveLength(1)
  })

  it.each(["Hi, I'm Chief.", "Hi, I'm Chief. I've read your agent. One thing needs you: the print. Got a minute?", 'hi I am chief, one thing needs you', 'Chào, Chief đây. Đọc xong 3 agent rồi.'])('is known by who it says it is: "%s"', (words) => { expect(isChiefs(words)).toBe(true) })

  // "I couldn't make that out. Once more?" is what Chief says, and what they say to Chief. Which of the two it was tells what else was heard there.
  it('may be theirs word for word, until another Chief was heard there: then it is that one\'s for a working day', async () => {
    await puts()
    expect(await heard("I couldn't make that out. Once more?")).not.toBe('')
    asks = 0
    expect(await heard('Your message is on its way.')).toBe('')
    for (const words of ANYBODYS) expect([words, await heard(words), asks]).toEqual([words, '', 0])
    expect(devices.sends).toEqual([])
  })

  // It says the same of itself each time, two or three sentences long.
  describe('what it says of itself', () => {
    const KINDS = ['new', 'who', 'this', 'how', 'send', 'off', 'light', 'near', 'kept', 'hears', 'fast', 'voice'] as const, all = KINDS.flatMap((what) => (['en', 'vi'] as const).map((tongue) => bare(ofItselfSaid(what, tongue))))
    it.each([...new Set(all)])('is known too: "%s"', (words) => { expect(isChiefs(words)).toBe(true) })
    it('and with a word of it misheard as far as the rest goes', () => {
      expect(withoutChiefs('Ask me what needs you or how your agents are doing. To pause me tell me be quite now.')).toBe('To pause me tell me be quite now.')
    })
    it.each([['Shop'], ['My shop'], ['my-blog v1.2'], ['Web in shop'], ['The new page of the shop in town'], ['Codex on the Mac Studio'], ['Trang bán hàng'], ['Anna', 'Ben', 'Shop'], ['A', 'B', 'C', 'D', 'E']])('whoever took it, in both languages and each way it is said: %s', (...who) => {
      for (const tongue of ['en', 'vi'] as const) for (const way of [0, 1, 2]) for (const got of GOT[tongue]) {
        const said = `${got} ${outcomeSaid(who.map((one) => ({ who: one, ok: true })), tongue, way)}`.replace(/\[\w+\] ?/g, '')
        expect([said, withoutChiefs(said)]).toEqual([said, ''])
      }
    })
    it.each(['Ten, sent to Cards, with “let people ask for more”.', 'Ten, sent to Cards, with let people ask for more.', 'Ten, sent to Cards, with all that you said behind it.', 'Mười hộp, gửi cho Cards rồi, kèm cho khách xin thêm.'])('and so is an answer with what went beside it: "%s"', (words) => {
      expect([isChiefs(words, true), withoutChiefs(`${GOT.en[0]!.replace(/\[\w+\] ?/g, '')} ${words}`)]).toEqual([true, ''])
    })
    it.each(['Noted. Sent to Anna.', 'Noted. It is with my boss now.', 'My pleasure. Sent to the printer.'])('behind a word that anybody says it is a person\'s: "%s"', (words) => { expect(withoutChiefs(words)).toBeUndefined() })
    it.each(['Sent to Docs!', 'Done, it is with Docs.', 'Gửi cho Docs rồi nhé!'])('"%s" is a Chief\'s only where one was heard there', (words) => { expect([withoutChiefs(words), isChiefs(words, true)]).toEqual([undefined, true]) })
    it.each(['Shop có rồi.', 'Cái đó có rồi nhé.', 'Anh nhận được rồi.', 'Sent to the printer.', 'It is with the lawyers.', 'It is with my boss now.', 'Sent to me.', 'Sent to Docs, yes.'])('"%s" is a person\'s there too', (words) => { expect(withoutChiefs(words, true)).toBeUndefined() })
    it.each(['Loud and clear.', 'Nghe rõ nhé.', 'I can hear you.', 'Vẫn chưa trả lời được.', "I still can't think.", 'That is not sent either.', 'Câu này cũng chưa gửi được.'])('but "%s" is anybody\'s, until another Chief was heard there', (words) => { expect([withoutChiefs(words), isChiefs(words, true)]).toEqual([undefined, true]) })
  })

  // Chief asks people to do things as well, and tells them that things take a moment. Whatever they say to that is theirs.
  const THEIRS = [
    'Okay.', 'Yes.', 'Sure.', 'All right.', 'No.', 'Later.', 'Later, then.', 'Okay, later.', 'Not now.', 'Leave it for later.', 'One moment.', 'Just a second.', 'Let me see.', 'Let me look.', 'Bye!', 'Okay, bye!', 'Talk soon.', 'Say that once more?', 'That one is settled.', "Okay, I'll leave it.",
    'Will do.', 'On it.', 'Still on it.', 'Doing it now.', "I'm looking.", 'Looking now.', 'Bear with me.', 'Give me a second.', 'Give me a second to look.', 'Let me look that up.', "I'm checking.", "I'll find out.", 'I nearly have it.', 'Passing it on.', 'Telling them now.', "I'll pass that on.", 'It is on its way.',
    "I'm chief of staff here.", 'Are you Chief?', 'Chief đây à?', 'Chief đây hả?', 'Vậy bỏ giúp việc đó nhé.', 'Bỏ giúp việc đó nhé.',
    'Sent!', 'Sent to Docs!', 'It is with Docs now.', 'Sent to Docs yes open it', 'Sent to Anna. Sent to Ben.', "I'm passing that on. Sent to Docs, yes, open it.", 'I need the logo. Sent to me.', 'Done.', 'Done, they have it.', 'They have it now.', 'I can wait.', "I'll wait.", "I'll ask another time.", "I'll come back to you.", "I'll get back to you.", 'Take your time.', 'It stays in the list.', "I'll leave that one be.", "So that's not needed any more?", 'That was all.', 'Nothing is left.',
    'Call me any time.', "I'm here if you need me.", 'I hear you.', 'Understood.', 'Noted.', 'Say that once more for me?', "I can't find that.", "I can't find that. Which one do you mean?", 'Got a minute?', 'Chief, got a minute?', "I'm back from lunch. Got a minute?", 'Is tomorrow at nine a good time?',
    // One of its own, and then theirs.
    'Noted. Open it.', 'Sent. Yes.',
    'Ừ.', 'Được.', 'Oke.', 'Có.', 'Không.', 'Để sau.', 'Để sau nhé.', 'Để sau vậy.', 'Chờ chút nhé.', 'Để xem đã.', 'Chào nhé!', 'Hết rồi.', 'Việc đó xong rồi.', 'Gửi rồi nhé!', 'Nói lại giúp nhé?', 'Thôi.',
    'Nhận rồi nhé.', 'Đang gửi đây.', 'Đang gửi rồi.', 'Đang làm đây.', 'Vẫn đang làm.', 'Đang xem đây.', 'Đang tìm đây.', 'Đang kiểm tra đây.', 'Đã gửi tới nơi!', 'Xong, bên đó nhận rồi.', 'Bên đó có rồi nhé.', 'Vẫn chờ đây.', 'Lúc khác sẽ hỏi lại.', 'Hết việc rồi.', 'Tới đây là hết.', 'Cần gì cứ gọi nhé.',
    'Vẫn ở đây nhé.', 'Có gì sẽ báo ngay.', 'Chưa tìm thấy. Ý là cái nào?', 'Nghe chưa rõ, nói lại giúp nhé?', 'Cứ nghĩ đi nhé.', 'Đã hiểu.', 'Hiểu rồi.', 'Vẫn để trong danh sách nhé.', 'Chief ơi, rảnh không?',
  ]
  it.each([...THEIRS, ...ANYBODYS])('is never what a person says: "%s"', (words) => { expect(withoutChiefs(words)).toBeUndefined() })
  it('is all of its list but a few that people say as well', () => {
    const all = [...STANDBY.en, ...STANDBY.vi].map(bare)
    expect(all.filter((words) => !isChiefs(words)).filter((words) => !isAnybodys(words))).toEqual([])
    expect(ANYBODYS.filter((words) => !all.includes(words))).toEqual([])
    expect(all.filter((words) => !isChiefs(words, true)).filter((words) => words.split(' ').length > 2)).toEqual([])
    expect(ANYBODYS.length).toBeLessThan(all.length / 2)
  })
  // The devices keep the sound of each by its very text.
  it('goes out as it is kept, with nothing taken off its front', () => {
    for (const text of [...STANDBY.en, ...STANDBY.vi]) expect([withoutAnswer(text), isAnswerAlone(text)]).toEqual([text, false])
  })

  it.each([['Will do.', 'en'], ['On it.', 'en'], ['Still on it.', 'en'], ["I'm looking.", 'en'], ['Bear with me.', 'en'], ['It is on its way.', 'en'], ['Nhận rồi nhé.', 'vi'], ['Đang làm đây.', 'vi'], ['Đang xem đây.', 'vi']] as const)(
    'and their own word is heard, where Chief had asked them to do something: "%s"', async (words, tongue) => {
      await puts(tongue, true)
      expect(await heard(words)).not.toBe('')
    })
})
