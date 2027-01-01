/** What they lean to, want or said themselves no agent knows, and what an agent is not to be told yet it does not get as a question either (2026-12-31). Made-up words only. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import { asksOwnMind, isKeptFrom, saysTheyKeptIt, wantsItAsked } from './ownMind.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder, written } from './testing/fakes.js'
import { leavesUntold } from './untold.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, talk: Talk, falcon: ChiefAgent, says: string, delivery: Delivery, tells: string | undefined, voices = 0
/** The model takes its time: they have heard "Let me look that up." by then, and what it writes is said as it comes. */
let isLate = false
beforeEach(async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 31, 14, 0) })
  const book = new Book(folder())
  reader = new FakeReader(); devices = new FakeDevices(); says = ''; tells = undefined; isLate = false
  falcon = reader.add('Falcon'); reader.add('Harbor')
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices })
  talk = openTalk({
    book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, log: () => {},
    session: { ask: async (text, options) => { if (isLate) { await new Promise((done) => setTimeout(done, 5_500)); options?.onText?.(`<say>${says}</say>`, false); await new Promise((done) => setTimeout(done, 400)) } if (tells) { const message = tells; tells = undefined; await delivery.tell(talk.turn(), { agents: ['Falcon'], message, words: talk.turn()!.heard }) } return { text: says === NOTHING ? '' : written(says, text), tokens: 1 } }, close: async () => {} },
  })
  talk.line({ pro: true, quiet: false }); talk.line({ locked: false }); talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop(); vi.useRealTimers() })
/** The model wrote nothing at all, however often it was asked. */
const NOTHING = 'nothing'
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const say = async (text: string, answer = ''): Promise<string> => {
  const from = devices.clips.length, last = devices.clips.at(-1)
  says = answer
  if (last) talk.line({ said: { id: last.id!, ok: true } })
  await pass(1_000)
  talk.line({ heard: { id: `m${++voices}`, text } }); await pass(3_000)
  return devices.clips.slice(from).map((one) => one.text.replace(/^\[\w+\] /, '')).join(' ')
}
const sent = (): string[] => devices.sends.map((one) => `${one.agentId === falcon.id ? 'Falcon' : 'another'}: ${one.text.split('\n')[0]}`)
const ASKS = /asking|Should I ask|Để hỏi|Hỏi Falcon|has it been asked/i

describe('a question about their own mind', () => {
  it.each([
    'Which shape am I leaning toward now?', 'which one was I leaning to', 'What did I say about the badges?', 'What do I want for the badges?', 'Which one do I actually prefer?', 'What did I choose?', 'Did I say squares?', 'What did I tell Falcon about the shape?', "What's my favourite of the two?",
    'What was I thinking of for the badges?', 'Do you remember which shape I wanted?', 'Remind me what I said about squares?', 'Have I decided yet?', 'What is my choice now?', 'Which shape are we leaning toward?',
    'Tao đang nghiêng về cái nào?', 'Mình chọn cái nào rồi nhỉ?', 'Tôi vừa nói gì về huy hiệu?', 'Anh thích hình nào hơn?', 'tao muốn hình gì ấy nhỉ', 'Lúc nãy chị nói hình vuông hay hình tròn?', 'Ý tao là cái nào nhỉ?', 'Tao đã quyết chưa?', 'Hình nào tao thích?', 'Em biết anh thích hình nào không?', 'Tao có nói gì về màu không?',
    'What was my idea?', 'What did I have in mind?', 'Tell me which one I was leaning toward.',
  ])('is known for one: "%s"', (words) => { expect(asksOwnMind(words)).toBe(true) })
  it.each([
    'Which shape does Falcon lean toward?', 'What does Falcon think I want?', 'What did Falcon say?', 'What do I have to choose from?', 'How long does it take?', 'If I want squares, how long does that take?', 'Is what I picked ready?', 'What I want to know is how long it takes?', 'When did I last water the plants?',
    'How many do I need?', 'How long has Falcon been waiting for my answer?', "I'm leaning towards squares.", 'What should I say to the printer?', 'When do we open?', 'Which one would you pick?', 'What does my plan cost?', 'When I said squares, how long would that take?',
    'Falcon nghiêng về cái nào?', 'Falcon nghĩ tao muốn gì?', 'Tao muốn biết bao lâu thì xong?', 'Mình muốn mở sớm thì mất bao lâu?', 'Mình chọn cái nào thì nhanh hơn?', 'Tôi cần mấy cái?', 'Em nghiêng về cái nào?', 'Tao đang nghiêng về hình vuông.', 'Mất bao lâu?',
    'Can you tell me how I pick a color in Falcon?', 'Do you know where I choose the theme in Falcon?', 'Have I picked up any errors in Falcon?',
    // Each had been refused, or answered with "You have not told me that yet."
    'How do I choose the theme in Falcon?', 'Where do I pick the color in Falcon?', 'Do we want the old build or the new one for Falcon?', 'How many badges did I ask Falcon for?', 'What is my view count on the Falcon page?', 'How do I tell Falcon to stop?', 'What do I say to the printer?',
    'Mình muốn Falcon dừng lại được không?', 'Tao muốn Falcon chạy lại test được không?', 'Tao muốn hình vuông, Falcon làm được không?', 'Falcon làm xong cái tao bảo chưa?', 'Mình chọn màu ở đâu trong Falcon?', 'Ý tao là Falcon cần mấy ngày?', 'Khách của mình nói gì?', 'Shop của tôi nói gì?',
  ])('and here is none: "%s"', (words) => { expect(asksOwnMind(words)).toBe(false) })

  const HELD = 'I am leaning towards squares for the badges, but do not tell Falcon yet.'
  it('is answered from the talk, and what they have not told an agent is no gap in that', async () => {
    await say(HELD, 'Got it.')
    const said = await say('Which shape am I leaning toward now?', 'You are leaning toward squares now, though you have not told Falcon yet.')
    expect([said, sent()]).toEqual(['You are leaning toward squares now, though you have not told Falcon yet.', []])
  })
  it('and so with nothing held back before', async () => {
    const said = await say('Which shape am I leaning toward now?', 'You are leaning toward squares now, though you have not told Falcon yet.')
    expect([said, sent()]).toEqual(['You are leaning toward squares now, though you have not told Falcon yet.', []])
  })
  // "Which sound would work better after dark?" went to the agent that had asked it, which asked anew, and their choice right behind it was refused (2027-01-01).
  it.each([
    ['Which shape would work better at night?', 'Circles feel softer to me, but nobody has said which would work better.'], ['Which one works best on a small badge?', 'Circles, I think, though Falcon has not said.'], ['Which would look nicer up there?', 'Circles, to me. Nobody has said, though.'],
    ['Which shape is better for a small badge?', 'Circles to me. Falcon has not said.'], ['Hình nào hợp hơn vào ban đêm?', 'Em thấy hình tròn hợp hơn, mà chưa ai nói gì.'], ['Cái nào tốt hơn cho huy hiệu nhỏ?', 'Em nghiêng về hình tròn. Falcon chưa nói gì.'],
  ])('"%s" is for Chief to say, and no agent gets it', async (words, answer) => {
    const spoken = 'The badges for the night walk are next. Squares or circles?', d = decisions.add({ kind: 'other', agent: falcon.id, message: reader.write(falcon, 'agent', spoken).n, question: 'Should the badges for the night walk be squares or circles?', spoken, options: ['Squares', 'Circles'], facts: [], pick: 1, why: '' })
    talk.line({ touch: 'next', decision: d.id }); await pass(1_000)
    const said = await say(words, answer); expect([said, sent(), ASKS.test(said)]).toEqual([expect.stringMatching(/Circles|hình tròn/), [], false])
  })
  // Chief had said which, and offered to ask the agent that asked. What they chose then was read as words behind that offer: "Circles" was refused, and the agent got their question (2027-01-01).
  const BADGES = (): ReturnType<typeof decisions.add> => { const spoken = 'The badges for the night walk are next. Squares or circles?'; return decisions.add({ kind: 'other', agent: falcon.id, message: reader.write(falcon, 'agent', spoken).n, question: 'Should the badges for the night walk be squares or circles?', spoken, options: ['Squares', 'Circles'], facts: [], pick: 1, why: '' }) }
  it.each([['Which shape would work better at night?', 'Circles feel softer to me. Should I ask Falcon?'], ['Which shape would work better at night?', 'Circles feel softer to me, but nobody has said. Shall I ask Falcon which would work better?'], ['Hình nào hợp hơn vào ban đêm?', 'Em thấy hình tròn hợp hơn. Để em hỏi Falcon nhé?']])('"%s" "%s": Chief has said, and does not offer to ask there', async (words, answer) => {
    const d = BADGES(); talk.line({ touch: 'next', decision: d.id }); await pass(1_000)
    const said = await say(words, answer); expect([said, sent()]).toEqual([expect.not.stringMatching(/ask Falcon|hỏi Falcon/i), []]); expect(said).toMatch(/Circles|hình tròn/)
  })
  // Its question was not before them as they asked: code put its own "Shall I ask garden?" behind Chief's view, and "The cricket, then." was taken for a yes to that (2027-01-01).
  const SOUND = async (answer: string, isLate_: boolean): Promise<string> => {
    for (const one of ['The sound after dark is the last part of the show.', 'The menu is in.']) reader.write(falcon, 'agent', one)
    const spoken = 'Should the after-dark sound be a cricket, or rain?'; decisions.add({ kind: 'design', agent: falcon.id, message: reader.write(falcon, 'agent', spoken).n, question: spoken, spoken, options: ['A cricket', 'Rain'], facts: [], pick: 0, why: '', topic: 'the radio show' })
    await pass(1_000); isLate = isLate_; const first = await say('Which sound would work better after dark?', answer), from = devices.clips.length; await pass(9_000)
    return [first, ...devices.clips.slice(from).map((one) => one.text.replace(/\[\w+\] /gu, ''))].join(' ')
  }
  describe.each([[false], [true]])('and it takes its time: %s', (isLate_) => {
    it.each([
      'Nobody has said which works better; a cricket is the more familiar night sound, though.', "Nobody has said which works better; a cricket is the more familiar night sound, but that's only my guess.", 'Nobody has said which works better; a cricket carries far on a quiet night, rain covers the gaps.',
      'I lean to the cricket. Shall I ask Falcon?',
    ])('behind Chief\'s own view nobody offers to ask the one that asks: "%s"', async (answer) => { const said = await SOUND(answer, isLate_); expect([said, sent()]).toEqual([expect.stringMatching(/cricket/), []]); expect(said).not.toMatch(/ask Falcon/i) })
    // None of these says a thing of the cricket or the rain: the offer had been cut all the same, and their "Yes." was to nothing (2027-01-02).
    it.each(['I have not heard either of them. Shall I ask Falcon?', 'There are two speakers. Shall I ask Falcon?', "I can't hear them. Shall I ask Falcon?", 'That was never measured. Shall I ask Falcon?'])('nor is it a view of theirs, and the offer stands: "%s"', async (answer) => { const said = await SOUND(answer, isLate_); expect(/ask(?:ing|ed)? Falcon/i.test(said) || sent().length > 0).toBe(true) })
    it.each(['Nobody has said.', 'Nobody has said which works better.'])('and where it has no view it is offered, or asked: "%s"', async (answer) => { const said = await SOUND(answer, isLate_); expect(/ask(?:ing|ed)? Falcon/i.test(said) || sent().length > 0).toBe(true) })
  })
  it('what the agent found is no view of Chief\'s: the offer to ask it stands, or it is asked', async () => {
    const d = BADGES(); talk.line({ touch: 'next', decision: d.id }); await pass(1_000)
    const said = await say('Which shape would work better at night?', 'Falcon tested both. Should I ask Falcon which held up?'); expect(/ask(?:ing)? Falcon/i.test(said) || sent().length > 0).toBe(true)
  })
  // What only its agent can tell is still asked there.
  it.each([['Which badge works best on the old jacket?', "Nobody has said. Should I ask Falcon?"], ['How long should I bake them?', 'Falcon hasn\'t said how long. Should I ask Falcon?'], ['Which does Falcon think is better?', "Falcon hasn't said."], ['Which shape would work better at night?', "Good question. Falcon hasn't said which."], ['Which shape would work better at night?', "I can find out. Falcon hasn't said which."]])('"%s", and nobody has said: that is for its agent', async (words, answer) => {
    const spoken = 'The badges for the night walk are next. Squares or circles?', d = decisions.add({ kind: 'other', agent: falcon.id, message: reader.write(falcon, 'agent', spoken).n, question: 'Should the badges for the night walk be squares or circles?', spoken, options: ['Squares', 'Circles'], facts: [], pick: 1, why: '' })
    talk.line({ touch: 'next', decision: d.id }); await pass(1_000)
    const said = await say(words, answer); expect([said, sent().length > 0 || ASKS.test(said)]).toEqual([said, true])
  })
  // Whatever the model makes of it: that nobody said it, that it asks, that it offers to, or nothing at all.
  it.each([
    'Which shape am I leaning toward for Falcon?', 'What did I say to Falcon about the badges?', 'Which one do I want from Falcon?', 'Tao đang nghiêng về cái nào cho Falcon?', 'Mình muốn Falcon vẽ hình nào nhỉ?',
  ].flatMap((heard) => (tongueIsVi(heard) ? ['Falcon chưa nói.', 'Chưa ai nói, để hỏi Falcon xem.', 'Chưa rõ. Hỏi Falcon nhé?', `Chưa rõ.<offer to="Falcon">${heard}</offer>`, NOTHING] : ["Falcon hasn't said.", "Nobody has said, I'll ask Falcon.", "I don't know. Should I ask Falcon?", `I don't know.<offer to="Falcon">${heard}</offer>`, NOTHING]).map((answer) => [heard, answer] as const)))('goes to nobody, and nobody offers to ask: "%s" "%s"', async (heard, answer) => {
    reader.write(falcon, 'agent', 'I am drawing the badges.')
    const said = await say(heard, answer)
    expect([sent(), said]).toEqual([[], expect.not.stringMatching(ASKS)])
    // That Falcon has not said it is no answer to it, and what Falcon does is none.
    expect(said).toMatch(/You have not told me that yet|Chuyện đó chưa nghe nói tới|don't know|Chưa rõ/)
  })
  it('also where the model would send it itself', async () => {
    tells = 'Which shape am I leaning toward now?'
    await say('Which shape am I leaning toward now?', "I'm asking Falcon.")
    expect(sent()).toEqual([])
  })
  it('and beside an order the order goes alone', async () => {
    tells = 'Use the old font again.'
    await say('Tell Falcon to use the old font again. Which font did I say I wanted?', 'Nobody has said which font.')
    expect(sent()).toEqual(['Falcon: Use the old font again.'])
  })
  it.each([
    ['Which shape does Falcon lean toward?', "Falcon hasn't said.", "I'm asking Falcon."], ['Falcon nghiêng về hình nào?', 'Falcon chưa nói.', 'Để hỏi Falcon.'],
  ])('one about the mind of the agent still goes to it: "%s"', async (heard, answer, last) => {
    const said = await say(heard, answer)
    expect([sent(), said.endsWith(last)]).toEqual([[`Falcon: ${heard}`], true])
  })
})
function tongueIsVi(words: string): boolean { return /[đăơư]|ình/iu.test(words) }

describe('what they have not told an agent', () => {
  it.each(['You are leaning toward squares now, though you have not told Falcon yet.', "Squares, but you haven't told Falcon.", 'Squares. You have told nobody yet.', 'Bạn đang nghiêng về hình vuông, nhưng chưa nói với Falcon.', 'Đang nghiêng về hình vuông, mà bạn chưa nói gì với Falcon.', "Squares, and Falcon hasn't been told."])('leaves nothing open: "%s"', (text) => {
    expect(leavesUntold(text, ['Falcon'])).toBe(false)
  })
  it.each(["Falcon hasn't said which day.", "I don't know when.", "Falcon has not told you when.", "Falcon hasn't told anybody.", 'You asked, but Falcon has not told you.', 'Falcon chưa nói hôm nào.', 'Bạn có hỏi, mà Falcon chưa nói.', 'Chưa ai nói bao lâu.', 'You have not told Falcon how many.'])('and this does: "%s"', (text) => {
    expect(leavesUntold(text, ['Falcon'])).toBe(true)
  })
})

it('a long text takes no long time', () => {
  const from = performance.now(), long = `${'tao thích gì you have not told don not tell '.repeat(3_000)}thì`
  asksOwnMind(`${long}?`); saysTheyKeptIt(long, ['Falcon']); isKeptFrom([{ heard: long, said: long }], ['Falcon'])
  expect(performance.now() - from).toBeLessThan(2_000)
})

describe('while an agent is not to be told', () => {
  const NOT_YET = [['I am leaning towards squares, but do not tell Falcon yet.', 'How long would Falcon need for squares?', "Falcon hasn't said how long."], ['Đang nghiêng về hình vuông, nhưng đừng nói với Falcon vội.', 'Falcon cần bao lâu cho hình vuông?', 'Falcon chưa nói cần bao lâu.']] as const
  it.each(NOT_YET)('no question goes to it by itself, and their yes sends it: "%s"', async (holds, heard, answer) => {
    await say(holds, 'Okay.')
    const said = await say(heard, answer)
    expect([sent(), said.endsWith('?')]).toEqual([[], true])
    await say(tongueIsVi(heard) ? 'Ừ, hỏi đi.' : 'Yes, ask it.')
    expect(sent()).toEqual([expect.stringContaining(heard.replace(/\?$/, ''))])
  })
  it('nor hours and other talk later', async () => {
    await say(NOT_YET[0][0], 'Okay.')
    await say('How is Harbor?', 'Harbor is at rest.'); await pass(3 * 60 * 60_000); talk.line({ touch: 'talk' })
    await say(NOT_YET[0][1], NOT_YET[0][2])
    expect(sent()).toEqual([])
  })
  it('nor where the model would send it itself, or says that it asks', async () => {
    await say(NOT_YET[0][0], 'Okay.')
    tells = NOT_YET[0][1]
    expect(await say(NOT_YET[0][1], "Nobody has said, I'll ask Falcon.")).not.toMatch(/I'm asking|I'll ask/)
    expect(sent()).toEqual([])
  })
  it('another agent is asked as before', async () => {
    await say(NOT_YET[0][0], 'Okay.')
    await say('How long does Harbor need for the builds?', "Harbor hasn't said how long.")
    expect(sent()).toEqual(['another: How long does Harbor need for the builds?'])
  })
  it('an order goes', async () => {
    await say(NOT_YET[0][0], 'Okay.')
    tells = 'How long would you need for squares?'
    await say('Ask Falcon how long it would need for squares.')
    expect(sent()).toEqual(['Falcon: How long would you need for squares?'])
  })
  it.each(['You can tell Falcon now.', 'Okay, Falcon can know.', 'Go ahead and tell Falcon.'])('and once they lift it, it is asked again: "%s"', async (lifts) => {
    await say(NOT_YET[0][0], 'Okay.')
    await say(lifts, 'Okay.')
    const before = sent().length
    await say(NOT_YET[0][1], NOT_YET[0][2])
    expect(sent().slice(before)).toEqual([`Falcon: ${NOT_YET[0][1]}`])
  })
  const at = (heard: string, more = {}) => ({ t: '2026-12-31T10:00:00Z', heard, said: 'Okay.', ...more })
  it.each([
    "Squares, but don't tell Falcon yet.", 'Do not let Falcon know.', 'Keep that from Falcon.', 'Not a word to Falcon.', "Don't ask Falcon about it.", 'Khoan nói với Falcon.', 'Đừng cho Falcon biết vội.', 'Đừng hỏi Falcon.', 'Giấu Falcon nhé.',
    'Do not tell Falcon yet.', 'Do not ask Falcon yet', 'Do not mention it to Falcon yet.', 'I want squares but do not tell Falcon yet', 'Can you not tell Falcon yet?', 'Can we keep it from Falcon for now?', "Don't send it to Falcon yet.", "Don't pass it on to Falcon.", "Don't tell it to Falcon.", "Don't tell that to Falcon yet.", "Don't send Falcon anything yet.", "Don't write to Falcon yet.", 'Đừng nói với thằng Falcon.', 'Đừng gửi cho Falcon.',
    "Squares, but don't mention it to Falcon yet.", "Don't say anything to Falcon yet.", "I don't want Falcon to know yet.", 'Hold off on telling Falcon.', "Don't share this with Falcon.", 'Leave Falcon out of it.', "Let's not tell Falcon yet.", 'Đừng nói chuyện này với Falcon.', 'Falcon chưa cần biết.', "Don't tell Harbor Two or Falcon yet.",
  ])('by what they said: "%s"', (heard) => { expect([isKeptFrom([at(heard)], ['Falcon']), isKeptFrom([at(heard)], ['Harbor'], { others: ['Harbor Two'] })]).toEqual([true, false]) })
  it.each(["I won't tell Falcon yet.", 'Chưa nói gì với Falcon.'])('by what Chief said to that: "%s"', (said) => { expect(isKeptFrom([at('Keep it between us.', { said })], ['Falcon'])).toBe(true) })
  it.each(["Don't tell anyone yet.", 'Keep it between us.', 'This stays between us.', 'Tell nobody yet.', 'Đừng nói ai hết.'])('nor anybody: "%s"', (heard) => { expect([isKeptFrom([at(heard)], ['Falcon']), isKeptFrom([at(heard)], ['Harbor'])]).toEqual([true, true]) })
  it.each([
    "I don't know. Tell Falcon to look.", 'Never mind, tell Falcon to go on.', 'Đừng quên báo Falcon.', 'No, not Harbor, ask Falcon.', "Don't worry, tell Falcon.", 'I did not tell Falcon to stop.', 'Không, hỏi Falcon đi.', 'Keep the old logo from Falcon.', "Why don't you ask Falcon how long it needs?", "Don't tell Falcon to stop yet.",
    "Falcon doesn't know how to deploy.", 'Keep it quiet tonight.', "Don't bother anyone tonight.", "Don't give Falcon more work today.", "Don't mention Falcon on the page.", 'Leave Falcon out of the menu.', "Don't ask anyone else, ask Falcon.", "Don't ask Falcon again.", "Don't send Falcon the old files.", "Don't write to the Falcon folder.", 'Keep that secret key in the vault.',
    'Wait ask Falcon how long it needs.', 'Đừng hỏi ai nữa, bảo Falcon làm.', "Don't tell Falcon Two yet.", "Don't forget to tell Falcon.",
  ])('and these keep nothing from it: "%s"', (heard) => { expect(isKeptFrom([at(heard)], ['Falcon'], { others: ['Falcon', 'Falcon Two'] })).toBe(false) })
  it("nor does what Chief says of another", () => { expect(isKeptFrom([at('Circles.', { said: "I won't tell Harbor. Falcon is done." })], ['Falcon'])).toBe(false) })
  it.each(['Tell Falcon I want squares.', 'You can tell it now.', 'Falcon already knows.', 'I told Falcon myself.', "It's okay to ask Falcon.", 'You can tell everyone now.', 'Feel free to tell Falcon.', 'You can share it with Falcon now.', 'Okay, tell Falcon.', 'Falcon biết rồi.', 'Nói với Falcon đi.'])('and it is over with: "%s"', (heard) => {
    expect(isKeptFrom([at("I'm leaning to squares, but don't tell Falcon yet."), at(heard)], ['Falcon'])).toBe(false)
  })
  it.each(['Tell Falcon to stop the printer.', 'Tell Falcon the lamp is broken.', 'You can tell Falcon tomorrow.', "You can't tell Falcon yet.", 'When can I tell Falcon?', 'You can tell Harbor now.', 'Okay.', "You can tell it's late.", 'I told Falcon to wait.', 'I told Falcon about the invoice.', 'It knows.'])('and not with: "%s"', (heard) => {
    expect(isKeptFrom([at("I'm leaning to squares, but don't tell Falcon yet."), at(heard)], ['Falcon'])).toBe(true)
  })
  it('their answer to what it asked is one that it has', () => {
    const sent = (heard: string, decision?: string) => at(heard, { sent: [{ agent: 'f', ok: true, ...(decision && { decision }) }] }), not = at("I'm leaning to squares, but don't tell Falcon yet.")
    expect([sent('Squares.', 'd1'), sent('Squares.'), sent('Yes, print it.', 'd2')].map((one) => isKeptFrom([not, one], ['Falcon'], { agent: 'f' }))).toEqual([false, true, true])
  })
  // They ask of the telling itself: that is Chief's to answer, and it had told Falcon of the squares.
  it.each(['When should we tell Falcon about the squares?', 'What happens if we tell Falcon about squares?', 'Did you tell Falcon how many squares there are?', 'How long do I wait before I ask Falcon?', 'Bao giờ mình hỏi Falcon?'])('and a question about telling it goes to nobody: "%s"', async (heard) => {
    expect(wantsItAsked(heard, ['Falcon'])).toBe(false)
    await say(NOT_YET[0][0], 'Okay.')
    tells = heard
    await say(heard, "Falcon hasn't said.")
    expect(sent()).toEqual([])
  })
  it.each(["Why don't you ask Falcon how long it needs?", 'Would you check with Falcon how long it needs?', 'Can we ask Falcon how long it needs?', 'Sao không hỏi Falcon cần bao lâu?'])('who wants it asked just now has it asked: "%s"', async (heard) => {
    expect([wantsItAsked(heard, ['Falcon']), wantsItAsked(heard, ['Harbor']), wantsItAsked("Don't ask Falcon.", ['Falcon'])]).toEqual([true, false, false])
    await say(NOT_YET[0][0], 'Okay.')
    tells = 'How long do you need?'
    await say(heard)
    expect(sent()).toEqual(['Falcon: How long do you need?'])
  })
  it.each(['Mình muốn Falcon dừng lại được không?', 'Tao muốn Falcon chạy lại test được không?'])('and an order that sounds like a question goes: "%s"', async (heard) => {
    tells = 'Dừng lại nhé.'
    await say(heard)
    expect(sent()).toEqual(['Falcon: Dừng lại nhé.'])
  })
  it('the last word on it counts', () => {
    const not = at("Don't tell Falcon yet."), now = at('You can tell Falcon now.')
    expect([isKeptFrom([not, now], ['Falcon']), isKeptFrom([now, not], ['Falcon']), isKeptFrom([], ['Falcon']), isKeptFrom([at('Tell Falcon to stop.')], ['Falcon'])]).toEqual([false, true, false, false])
  })
})
