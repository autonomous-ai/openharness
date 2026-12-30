/**
 * One order, said once: it goes. Somebody gave one for two minutes and four times over, and it never went (2026-12-30). The recognizer had written the
 * agent's name as other words, two others were heard in what was left of the sentence, and those old words counted again with each new answer: "Yeah.
 * Send it." was refused as the order had been. No model is asked here: the one that stands in for it does what the real one did. Made-up names only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivered, type Delivery } from './deliver.js'
import { wholeOf } from './names.js'
import { openNotes } from './notes.js'
import type { Session } from './session.js'
import { withoutClaims } from './speech.js'
import { openTalk, type Talk } from './talk.js'
import { FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, voices: number
let ice: ChiefAgent, ponies: ChiefAgent, garden: ChiefAgent, docs: ChiefAgent
/** What the model does with their words, and says. */
let mind: (text: string) => Promise<string>, got: Delivered[], asked: string[]

beforeEach(async () => {
  const book = new Book(folder())
  ;[reader, devices, voices, got, asked] = [new FakeReader(), new FakeDevices(), 0, [], []]
  ;[ice, ponies, garden, docs] = ['packIce First Painter Lead', 'Ponies', 'Garden monitor seeds', 'Docs'].map((name) => reader.add(name)) as [ChiefAgent, ChiefAgent, ChiefAgent, ChiefAgent]
  mind = async () => '<say></say>'
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices })
  const session: Session = { ask: async (text) => { asked.push(text); return { text: await mind(text), tokens: 1 } }, close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {} })
  talk.line({ touch: 'talk' })
})
afterEach(async () => { await talk.close(); decisions.stop() })

/** What Chief says to that. */
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends + devices.missed
  talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends + devices.missed > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
/** It calls tell for [agent] with all they said, and says [words] where that is refused. */
const tells = (agent: ChiefAgent, message: string, words: string) => async (): Promise<string> => {
  const turn = talk.turn()!, answer = await delivery.tell(turn, { agents: [agent.name], message, words: turn.heard })
  got.push(answer)
  return answer.ok ? '<say></say>' : `<say>${words}</say>`
}
const sends = (): string[] => devices.sends.map(({ agentId, text }) => `${[ice, ponies, garden, docs].find(({ id }) => id === agentId)?.name}: ${text.split('\n')[0]}`)
const why = (): string[] => got.flatMap((one) => (one.ok ? [] : [one.why]))

/** Heard as the name of another, and by its sound alone: code leaves it to the model, and holds that to it. */
const HEARD = 'Tell the pony is to work on the fence until Friday'
const ORDER = 'Tell the pan ice first opinion to work on this: it is full of seeds from the gardens.', WORK = 'Work on this: it is full of seeds from the gardens.'

describe('the words where a name stands are held against whole names, and a word further on names nobody', () => {
  it('the order goes at once', async () => {
    mind = tells(ice, WORK, "[curious] Send it to packIce's Lead anyway?")
    expect(await say(ORDER)).toMatch(/^(?:Sent to|Done, it is with|.*packIce)/)
    expect(sends()).toEqual([`packIce First Painter Lead: ${WORK}`])
    expect(devices.sends[0]!.text).toContain(`What I said aloud to Chief: "${ORDER}"`)
  })
  it.each([
    ['Tell the pack ice first painting lead to count the seeds of the garden', 'Count the seeds of the garden.'],
    ['Ask pan ice first painter lead to look at the ponies of the fair', 'Look at the ponies of the fair.'],
    ['The ponies are hungry. Send that to the pack ice first painter', 'The ponies are hungry.'],
  ])('"%s"', async (words, message) => {
    mind = tells(ice, message, '[curious] Which one?')
    // Where it only sounds like the name, code asks first, by the right one.
    const said = await say(words)
    if (!sends().length) { expect(said).toContain('packIce First Painter Lead'); await say('yes') }
    expect(sends(), why().join()).toEqual([`packIce First Painter Lead: ${message}`])
  })
  it.each([
    // Whom the order speaks of does not get it, whatever the model takes.
    ['Tell Docs to ask Ponies for the pictures', () => ponies], ['Tell Docs to print what the garden monitor seeds', () => garden],
    ['Ask Docs to send the list to Ponies', () => ponies],
  ] as const)('"%s" goes to nobody but the one it is said to', async (words, other) => {
    mind = tells(other(), words, '[curious] Who shall get that?')
    await say(words)
    mind = tells(docs, words, '')
    await say(words)
    expect(new Set(devices.sends.map(({ agentId }) => agentId)), why().join()).toEqual(new Set([docs.id]))
  })
  it.each(['Tell Docs and Ponies to wait', 'Docs is slow. Send that to Docs and Ponies', 'Tell Docs, Ponies to wait'])('"%s" is for both, also where the model tells one after the other', async (words) => {
    mind = async () => { for (const one of [docs, ponies]) await tells(one, 'Wait.', '')(); return '<say></say>' }
    const said = await say(words)
    if (!sends().length) { expect(said).toMatch(/\?$/); await say('yes') }
    expect(new Set(devices.sends.map(({ agentId }) => agentId)), why().join()).toEqual(new Set([docs.id, ponies.id]))
  })
  it('of two that are called nearly the same code offers neither, and no third', async () => {
    const twin = reader.add('packIce Second Painter Lead')
    mind = tells(twin, 'Wait.', '[curious] The first or the second painter?')
    expect(await say('Tell the pan ice painter to wait')).not.toContain('Ponies')
    expect(sends()).toEqual([])
    await say('the second painter')
    expect(devices.sends.map(({ agentId }) => agentId)).toEqual([twin.id])
  })
  it.each([
    // What comes behind the name is what it is to hear, and is not cut off with it.
    ['Tell Docs a story to print', 'Tell Docs a story to print'], ['Tell Docs the way to print', 'Tell Docs the way to print'], ['Tell Docs not to wait', 'Do not wait.'], ['Tell Docs again to wait', 'Tell Docs again to wait'], ['Tell Docs the garden monitor is slow', 'The garden monitor is slow.'],
    ['Tell Docs: stop the lamp', 'Stop the lamp.'], ['tell docs nobody gets a letter today', 'Nobody gets a letter today.'], ['Tell Docs people want it bigger', 'People want it bigger.'],
  ])('"%s" goes to Docs, as "%s"', async (words, text) => {
    mind = tells(docs, words, '[curious] Which one?')
    await say(words)
    expect(sends(), why().join()).toEqual([`Docs: ${text}`])
  })
  it.each(['a friend', 'my mother', 'the guests', 'the doctor', 'the bank', 'everybody at the garden', 'the driver', 'somebody', 'the other'])('"tell %s to wait" goes to nobody, not to the one they spoke of either', async (whom) => {
    for (const agent of [ice, ponies, garden, docs]) {
      await delivery.tell({ heard: `Tell ${whom} to wait`, before: '', signal: new AbortController().signal, sent: [], done: new Map(), step: '', about: [agent.id] } as never, { agents: [agent.name], message: 'Wait.', words: `Tell ${whom} to wait` })
    }
    expect(sends()).toEqual([])
  })
  it('one that does not run is the one they named, and nobody gets it for that one', async () => {
    reader.add('Docs archive', { state: 'stopped' })
    mind = tells(docs, 'Wait.', '[curious] Which one?')
    await say('Tell Docs archive to wait')
    expect(sends()).toEqual([])
    mind = tells(docs, 'Wait.', '')
    await say('Tell Docs to wait')
    expect(sends()).toEqual(['Docs: Wait.'])
  })
  it('a name of twelve words that all sound alike is held against theirs at once', () => {
    reader.add('banner benner binner bonner bunner bannor bennor binnor bonnor bunnor bannar bennar')
    const began = performance.now()
    wholeOf(reader.agents(), 'banner benner binner bonner bunner bannor bennor binnor')
    expect(performance.now() - began).toBeLessThan(500)
  })
  it('and "tell Docs we are going to close" is no order to close', async () => {
    mind = tells(docs, 'Tell Docs we are going to close', '[curious] What shall it do?')
    await say('Tell Docs we are going to close')
    for (const { text } of devices.sends) expect(text.split('\n')[0]).not.toBe('Close.')
  })
  it.each(['Tell Ponies to wait', 'Tell the garden monitor to wait', 'Tell the kitchen lamp to wait', 'Tell the first one to wait', 'Tell them to wait'])('"%s" does not go to one that is called otherwise', async (words) => {
    mind = tells(ice, 'Wait.', '[curious] Which one?')
    await say(words)
    expect(devices.sends.filter(({ agentId }) => agentId === ice.id)).toEqual([])
  })
})

describe('a yes to a question of Chief that names one agent sends the order to that one', () => {
  beforeEach(async () => {
    mind = tells(ice, 'Work on the fence until Friday.', "[curious] Send it to packIce's Lead anyway?")
    expect(await say(HEARD)).toBe("Send it to packIce's Lead anyway?")
    expect(sends()).toEqual([])
    asked = []
  })
  it.each(['Yeah. Send it.', 'yes', 'Yes, send it', 'yeah, send it to them', 'Sure, go ahead', 'send it', 'do it', 'ừ, gửi đi', 'Yes please'])('"%s"', async (words) => {
    await say(words)
    expect(sends()).toEqual(['packIce First Painter Lead: Work on the fence until Friday.'])
    // By code: the model is not asked what a yes means.
    expect(asked).toEqual([])
  })
  it.each(['no', 'No, never mind', 'Yes?', "I don't know", 'how is Docs doing?', 'no, to Ponies'])('and "%s" does not', async (words) => {
    mind = async () => '<say>[calm] Okay.</say>'
    await say(words)
    expect(sends()).toEqual([])
  })
})
it.each([
  ['[curious] Is that for Docs or for Ponies?'], ['[curious] Is Docs done with it?'], ['[curious] Do you want to hear what Docs says?'], ['[curious] What shall Docs do?'],
])('a yes to "%s" sends nothing: that names two, or asks something else', async (question) => {
  mind = tells(ice, 'Work on the fence until Friday.', question)
  await say(HEARD)
  mind = async () => '<say>[calm] Okay.</say>'
  await say('yes')
  expect(sends()).toEqual([])
})
it('nor does a yes to such a question where they had ordered nothing', async () => {
  mind = async () => "<say>[curious] Send it to Docs anyway?</say>"
  await say('The sky is grey today, is it not?')
  mind = async () => '<say>[calm] Okay.</say>'
  await say('yes')
  expect(sends()).toEqual([])
})

describe('the answer to "which one" is read by itself', () => {
  it.each(['The first painter lead', "packIce's Lead", 'the pack ice one', 'pack ice first painter lead please', 'The pan ice first opinion'])('"%s"', async (words) => {
    mind = tells(ice, 'Work on the fence until Friday.', '[curious] Which one shall get that?')
    await say(HEARD)
    expect(sends()).toEqual([])
    await say(words)
    expect(sends()).toEqual(['packIce First Painter Lead: Work on the fence until Friday.'])
  })
  it.each(['the kitchen one', 'the blue one', 'hm, the other'])('"%s" names nobody, and what they had said before does not either', async (words) => {
    mind = tells(ice, 'Work on the fence until Friday.', '[curious] Which one shall get that?')
    await say(HEARD)
    // The one that the old words sounded like.
    mind = tells(ponies, 'Work on the fence until Friday.', '[curious] And who is that?')
    await say(words)
    expect(sends(), why().join()).toEqual([])
  })
})

describe('the answer to "which one, this or that?" by its place in that question', () => {
  let painter: ChiefAgent, planner: ChiefAgent
  beforeEach(() => { [painter, planner] = ['Site painter', 'Site planner'].map((name) => reader.add(name)) as [ChiefAgent, ChiefAgent] })
  const asks = async (tongue: string): Promise<void> => {
    mind = tells(painter, 'Wait until Friday.', '[curious] Which one?')
    expect(await say(tongue === 'en' ? 'Tell the site one to wait until Friday' : 'Bảo con site dừng lại')).toBe(tongue === 'en' ? 'Which one, Site painter or Site planner?' : 'Site painter hay Site planner?')
    expect(devices.sends).toEqual([])
  }
  it.each([
    ['en', 'The first one.', 0], ['en', 'first', 0], ['en', 'Uh, the second one, please.', 1], ['en', 'The last one.', 1], ['en', 'Number two.', 1], ['en', 'the former', 0], ['en', 'The second of the two', 1],
    ['vi', 'Cái đầu.', 0], ['vi', 'Cái thứ hai nhé.', 1], ['vi', 'cái sau', 1], ['vi', 'Số một.', 0],
  ] as const)('%s: "%s"', async (tongue, words, at) => {
    await asks(tongue)
    mind = tells([painter, planner][at]!, 'Wait until Friday.', '[curious] Which one?')
    await say(words)
    expect(devices.sends.map(({ agentId }) => agentId), why().join()).toEqual([[painter, planner][at]!.id])
  })
  it('they are asked once: no model is needed for what it means, and none is asked', async () => {
    await asks('en')
    asked = []
    mind = tells(planner, 'Wait until Friday.', '[curious] Which one?')
    expect(await say('The first one.')).toMatch(/^(?:Sent to|Done, it is with) Site painter/)
    expect([devices.sends.map(({ agentId }) => agentId), asked]).toEqual([[painter.id], []])
  })
  it('and to a question that the model had worded itself: the one it takes has to be that one, else they are asked by its name, and their yes sends it there', async () => {
    mind = async () => '<say>[curious] Is that for Site painter, or for Site planner?</say>'
    await say('Tell the site one to wait until Friday')
    mind = tells(planner, 'Wait until Friday.', '[curious] Which one?')
    expect(await say('The first one.')).toMatch(/^Shall I tell Site painter: wait until Friday\?$/)
    expect(devices.sends).toEqual([])
    await say('Yes.')
    expect(devices.sends.map(({ agentId }) => agentId)).toEqual([painter.id])
  })
  it('a third of two is nobody, and so is a first of what was not named', async () => {
    await asks('en')
    await say('The third one.')
    expect(devices.sends).toEqual([])
    mind = async () => '<say>[curious] Which one is it for?</say>'
    await say('Tell the kitchen to wait')
    mind = tells(planner, 'Wait.', '[curious] And who is that?')
    await say('The first one.')
    expect(devices.sends).toEqual([])
  })
})

describe('the same refusal never comes twice', () => {
  it('they are asked by the full name, and their yes to that sends it', async () => {
    mind = tells(ice, 'Work on the fence until Friday.', '[curious] Who is that for?')
    await say(HEARD)
    expect(await say('I told you already')).toBe('Shall I tell packIce First Painter Lead: work on the fence until Friday?')
    expect(sends()).toEqual([])
    await say('yes')
    expect(sends()).toEqual(['packIce First Painter Lead: Work on the fence until Friday.'])
    expect(new Set(why()).size).toBe(why().length)
  })
  it('a no to it is one, and then it is over', async () => {
    mind = tells(ice, 'Work on the fence until Friday.', '[curious] Who is that for?')
    await say(HEARD)
    await say('I told you already')
    await say('no')
    mind = async () => '<say>[calm] Okay.</say>'
    await say('yes')
    expect(sends()).toEqual([])
  })
})

describe('nobody hears that it went where nothing went', () => {
  it.each([
    'That message went already.', 'It went already.', 'That already went.', 'It has gone out.', 'That one went through a moment ago.', 'Your message already went to them.', "It's already with them.", 'They already have it.', 'That is already on its way.',
    'Lời nhắn đó đi rồi.', 'Cái đó gửi đi rồi.', 'Bên đó có rồi.',
  ])('"%s"', async (claims) => {
    mind = tells(ice, 'Work on the fence until Friday.', "[curious] Send it to packIce's Lead or not?")
    await say(HEARD)
    mind = async () => `<say>[calm] ${claims}</say>`
    const said = await say('Send it to the kitchen then')
    expect(said).not.toContain(claims.slice(0, -1))
    expect(sends()).toEqual([])
    expect(withoutClaims(claims, { ordered: true })).toMatchObject({ claimed: true, text: '' })
  })
  it.each(['It has gone out.', 'They have it.', 'That went through a minute ago.'])('"%s" is an answer all the same where they only asked', (words) => {
    expect(withoutClaims(words)).toMatchObject({ claimed: false, text: words })
  })
  it.each(['The train went already.', 'Docs went through the list and found two.', 'It went well.', 'The gate has gone out of fashion.', 'They already have three pictures.', 'That went up by two today.'])('"%s" says nothing of the kind', (words) => {
    expect(withoutClaims(words)).toMatchObject({ claimed: false, text: words })
  })
})
