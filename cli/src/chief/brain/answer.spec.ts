/** What they say to a question of Chief's is read once, and done (talk/answer.ts). Made-up words only. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Book } from '../shared/book.js'
import type { ChiefAgent, Decision } from '../types.js'
import { openDecisions, type Decisions } from './decisions.js'
import { openDelivery, type Delivery } from './deliver.js'
import { openNotes } from './notes.js'
import type { Heard, Reading, Way } from './reads.js'
import { openTalk, type Talk } from './talk.js'
import { openAnswers, sinceOwn } from './talk/answer.js'
import { coded, FakeDevices, FakeReader, folder } from './testing/fakes.js'

let reader: FakeReader, devices: FakeDevices, decisions: Decisions, delivery: Delivery, talk: Talk, kitchen: ChiefAgent, garden: ChiefAgent, voices: number, asked: Heard[], lasts: (chosen: string) => boolean
/** How the reader reads these words, and how sure it is; what is not in it is no answer. What only led up to them is off by then, but for a word that joins them to what was just said (lead.ts). */
let table: Record<string, number | Way | [number | Way, number] | undefined>
let mind: (text: string) => Promise<string>
/** What these words do to a question, and which were asked about. */
let gone: Record<string, 'gone' | 'back' | 'open' | undefined>, judged: string[]
const YES = ['Yeah. Sure. Go on.', 'Just do it.', 'Do it. Now, please.', 'Sounds lovely. Build that.', 'Yes. Build it.', 'So go, send it off.'], NO = 'Nah, not worth it.', ASKS = ['What do you mean by that?', 'Hm, so how does it work, explain it to me.', 'Who would use it?']
const reading = (one: Heard): Reading | undefined => {
  const known = Object.keys(table).find((words) => words === one.heard || words.toLowerCase().replace(/^well, |, please\.$|\.$/g, '') === one.heard.toLowerCase().replace(/\.$/, '')), its = known !== undefined ? table[known] : YES.some((yes) => yes.toLowerCase().includes(one.heard.toLowerCase().replace(/[.]$/, ''))) ? 0 : one.heard === NO ? 1 : 'else'
  if (its === undefined) return undefined
  const [is, chance] = Array.isArray(its) ? its : [its, 0.99], rest = (1 - chance) / (one.d.options.length + 3), of = (way: number | Way): number => (way === is ? chance : rest)
  return { options: one.d.options.map((_, i) => of(i)), ways: { own: of('own'), later: of('later'), over: of('over'), else: of('else') } }
}
beforeEach(async () => {
  const book = new Book(folder())
  ;[reader, devices, voices, asked, table, gone, judged] = [new FakeReader(), new FakeDevices(), 0, [], {}, {}, []]
  mind = async () => '<say>[calm] An owner says it aloud, and the oven plays the tune. Should I have Kitchen add it?</say>'
  lasts = () => false
  ;[kitchen, garden] = ['Kitchen', 'Garden'].map((name) => reader.add(name)) as [ChiefAgent, ChiefAgent]
  decisions = await openDecisions({ book, reader, model: 'm', log: () => {} })
  delivery = openDelivery({ reader, decisions, devices, lasts: async ({ chosen }) => lasts(chosen) })
  const session = { ask: async (text: string) => ({ text: await mind(text), tokens: 1 }), close: async () => {} }
  talk = openTalk({ book, reader, decisions, notes: await openNotes({ book, log: () => {} }), delivery, devices, session, log: () => {}, trace: (step) => { if (process.env.WHY && step.code) process.stderr.write(`${step.code.join(' | ')}\n`); return step.id ?? 's' }, claims: async ({ sentences }) => [...sentences], reads: async (one) => { asked.push(one); return reading(one) }, ends: async ({ heard }) => { judged.push(heard); const is = gone[heard]; return is && { gone: is === 'gone' ? 1 : 0, back: is === 'back' ? 1 : 0 } } })
  talk.line({ pro: true, quiet: false })
  talk.line({ locked: false })
})
afterEach(async () => { await talk.close(); decisions.stop() })
const say = async (text: string): Promise<string> => {
  const from = devices.clips.length, ends = devices.ends
  talk.line({ heard: { id: `v${++voices}`, text } })
  await devices.until(() => devices.clips.length > from || devices.ends > ends)
  while (talk.turn()) await new Promise((done) => setImmediate(done))
  return devices.clips.slice(from).map((clip) => clip.text).join(' ')
}
const went = (): string[] => devices.sends.map(({ agentId, text }) => `${reader.agent(agentId)!.name}: ${text}`)
const SPOKEN = "People film the oven greeting them. Owners could ask for it too. Should I have Kitchen add a 'good morning' command?"
const idea = (more: Partial<Decision> = {}): Decision => decisions.add({ kind: 'idea', agent: kitchen.id, message: 0, order: 'Add a voice command "good morning" that plays the greeting tune, with a test and a line in the manual, on every oven since 2024.', question: "Should I have Kitchen add a 'good morning' command?", options: ['Yes, do it', 'No, leave it'], facts: ['Three films a week.'], spoken: SPOKEN, pick: 0, yes: 0, no: 1, why: 'They ask for it.', topic: 'Good morning', brought: 'idea', ...more })
const asks = (question = 'The new menu is done. Print it tomorrow?', options = ['Yes, print it', 'No, wait with it']): Decision => decisions.add({ kind: 'ship', agent: kitchen.id, message: reader.write(kitchen, 'agent', question).n, question, options, facts: [], spoken: question, pick: 0, yes: 0, no: 1, why: 'x', topic: 'Menu' })
const put = async (d: Decision): Promise<void> => { const from = devices.clips.length; talk.line({ touch: 'next', decision: d.id }); await devices.until(() => devices.clips.length > from) }
/** It ends with no question of Chief's behind it. */
const isDone = (said: string): boolean => !/\?/.test(said)

it('whether a question answers what stands before them is read at their pause, once, before code does anything', async () => {
  await put(asks())
  const before = asked.length
  talk.line({ perhaps: { id: 'v9', text: 'Do you hear me?' } })
  await devices.until(() => asked.length > before)
  talk.line({ heard: { id: 'v9', text: 'Do you hear me?', ms: 300 } })
  const from = devices.clips.length
  await devices.until(() => devices.clips.length > from)
  expect(asked.slice(before).map(({ heard }) => heard)).toEqual(['Do you hear me?'])
})

describe('a yes goes once, at the first', () => {
  /** Between each of them, and before the first, a question of theirs or none. */
  const WAYS = Array.from({ length: 6 }, (_, n) => [n + 1, [0, 1, 2, 3].map((from) => YES.slice(0, n + 1).flatMap((yes, i) => ((i + from) % 2 ? [yes] : [ASKS[(i + from) % 3]!, yes])))] as const)
  const goes = async (all: readonly string[]): Promise<void> => {
    const first = all.findIndex((one) => YES.includes(one))
    for (const [at, words] of all.entries()) {
      const said = await say(words)
      expect(went().length, `${all.join(' | ')} at "${words}": "${said}"`).toBe(at < first ? 0 : 1)
      if (at === first) expect(isDone(said), `"${words}": "${said}"`).toBe(true)
    }
  }
  const each = async (begin: () => Promise<unknown>, runs: ReadonlyArray<readonly string[]>): Promise<void> => {
    for (const run of runs) {
      await begin()
      await goes(run)
      devices.sends.length = 0
      for (const d of decisions.open()) decisions.close(d.id, 'later', {}, 'over')
      talk.line({ over: 'end' })
    }
  }
  it.each(WAYS)('to an idea, said %s times', async (_, runs) => { await each(async () => { await put(idea()) }, runs) })
  it.each(WAYS)("to an agent's question, said %s times", async (_, runs) => { await each(async () => { await put(asks()) }, runs) })
  it.each(YES)('to an order that Chief asked back: "%s"', async (yes) => {
    expect(await say('Garden could call Mia.')).toBe('Shall I tell Garden: call Mia?')
    const said = await say(yes)
    expect([said, isDone(said), went().length]).toEqual([said, true, 1])
    expect(went()[0]).toMatch(/^Garden: call Mia/i)
  })
  it.each(YES)('and to "to all of them?": "%s"', async (yes) => {
    for (const name of ['Shop', 'Mail']) reader.add(name)
    mind = async () => { await delivery.tell(talk.turn(), { agents: ['everyone'], message: 'Save your work.', words: talk.turn()!.heard }); return '<say></say>' }
    expect(await say('Tell them to save their work.')).toMatch(/\?$/)
    expect(went()).toEqual([])
    const said = await say(yes)
    expect([said, isDone(said), went().length]).toEqual([said, true, 4])
  })
  it('and what is plainly for all of them goes to all of them at once', async () => {
    for (const name of ['Shop', 'Mail']) reader.add(name)
    mind = async () => { await delivery.tell(talk.turn(), { agents: ['everyone'], message: 'Save your work.', words: talk.turn()!.heard }); return '<say></say>' }
    const said = await say('Everybody saves their work.')
    expect([said, isDone(said), went().length]).toEqual([said, true, 4])
  })
  it.each(YES)('and to what cannot be taken back, asked once more: "%s"', async (yes) => {
    lasts = () => true
    await put(asks('The old photos take much room. Delete them?', ['Yes, delete them', 'No, keep them']))
    expect(await say('Go ahead with that.')).toMatch(/\?/)
    table['Go ahead with that.'] = 0
    expect(await say('Go ahead with that.')).toMatch(/delete.*\?$/i)
    expect(went()).toEqual([])
    const said = await say(yes)
    expect([said, isDone(said)]).toEqual([said, true])
    expect(went()).toHaveLength(1)
  })
})

// "Should I ask Beacon to delete ...?" "Whatever you think." had deleted it: an answer in their own words went as the second yes (2026-12-31).
describe('what cannot be taken back goes only at a sure yes to what was read back', () => {
  const readBack = async (): Promise<string> => {
    lasts = () => true
    await put(asks('The old photos take much room. Delete them?', ['Yes, delete them', 'No, keep them']))
    table['Go ahead with that.'] = 0
    return await say('Go ahead with that.')
  }
  it.each<[string, number | Way, number]>([['Whatever you think.', 'own', 0.98], ['As you wish.', 'own', 0.99], ['Up to you.', 'own', 0.99], ['I suppose.', 0, 0.97], ['Well, I suppose so.', 0, 1], ['Fine, whatever.', 0, 1], ['If you say so.', 0, 0.6], ['If you like.', 'own', 0.4], ['Yes, whatever you think.', 0, 1], ['Sao cũng được.', 0, 1], ['Tùy em.', 'own', 0.99], ['Gì cũng được.', 'else', 0.9], ['As you think.', 0, 1], ['Do what you think.', 0, 1], ['Go with your pick.', 0, 0.99], ['Theo em.', 0, 0.99], ['Theo ý em.', 0, 1], ['If you want.', 0, 1], ['Either is fine.', 0, 1], ["I don't mind.", 0, 1], ['Meh, fine.', 0, 1], ['Why not.', 0, 1], ['Whatever, go ahead.', 0, 1], ['Fine, whatever, go on.', 0, 1], ['I guess.', 'later', 0.9], ['Ừ, tuỳ em.', 0, 1], ['Chắc vậy.', 0, 1]])('"%s", read as %s, %d: nothing goes, they hear that, and are not asked again', async (words, is, chance) => {
    expect(await readBack()).toMatch(/delete.*\?$/i)
    table[words] = [is, chance]
    const said = await say(words)
    expect([went(), isDone(said), said]).toEqual([[], true, expect.stringMatching(/nothing was sent|chưa gửi gì/i)])
  })
  it.each<[string, number | Way]>([['Thôi thì cũng được.', 0], ['Just the ones from May.', 'own'], ['On Friday.', 'own'], ['Keep the ones from May.', 'own'], ['Archive them instead.', 'own']])('"%s", read as %s, sends nothing either', async (words, is) => {
    await readBack()
    table[words] = [is, 0.95]
    await say(words)
    expect(went()).toEqual([])
  })
  it.each<[string, number]>([['Yes.', 0.94], ['Go ahead.', 0.7], ['Do it now, please.', 0.99], ['Yeah, get rid of them.', 0.99], ['Yep, those ones.', 1], ['Yes, delete them.', 0.93], ['Yes, I am sure.', 0.95], ['Yes, all of them.', 1], ['Yes, whatever it takes.', 1], ['Yes, just delete them.', 1], ['Yes, and thank you.', 1], ['Yes, then do it.', 1], ['Yes, go ahead and delete them.', 1], ['Ừ, chắc chắn.', 1], ['Ừ, xoá đi.', 0.95], ['Ừ, làm đi.', 0.9]])('"%s", %d: it goes, once', async (words, chance) => {
    await readBack()
    table[words] = [0, chance]
    expect(isDone(await say(words))).toBe(true)
    expect(went()).toHaveLength(1)
  })
  it.each<[string, number | Way]>([['Yes, but not the ones from May.', 'own'], ['Yes, but not the ones from May.', 0], ['Only the ones from May.', 'own'], ['Yes, but keep the ones from May.', 0], ['Yes, and the ones from May too.', 0], ['Yes, and pay for the ones from May.', 0], ['Yes, delete them and the ones from May.', 0], ['Yes, the ones from May too.', 0]])('a limit or more is another thing: "%s", read as %s, is read back with it, and goes at a yes to that', async (words, is) => {
    await readBack()
    table[words] = [is, 1]
    expect(await say(words)).toMatch(/the ones from May.*\?/i)
    expect(went()).toEqual([])
    table['Yes.'] = 0
    await say('Yes.')
    expect(went()).toEqual([expect.stringMatching(/the ones from May/)])
  })
  it('an order offered whole goes at a sure yes, and at a shrug nothing of it does', async () => {
    lasts = () => true
    for (const [words, sends] of [['Fine, whatever.', 0], ['Yes.', 1]] as const) {
      expect(await say('Garden could delete the old photos.')).toMatch(/Garden.*delete the old photos\?$/)
      table[words] = [0, 1]
      await say(words)
      expect([words, went().length]).toEqual([words, sends])
      talk.line({ over: 'end' })
    }
  })
  it('a time that was read back is no change', async () => {
    lasts = () => true
    mind = async () => { await delivery.tell(talk.turn(), { agents: ['Garden'], message: 'Delete the old photos today.', words: talk.turn()!.heard }); return '<say></say>' }
    expect(await say('Tell Garden to delete the old photos today.')).toMatch(/today\?$/)
    table['Yes, today.'] = [0, 1]
    await say('Yes, today.')
    expect(went()).toHaveLength(1)
  })
  it('and an order in their words is no other: read back, it waits for the yes', async () => {
    lasts = () => true
    mind = async () => { await delivery.tell(talk.turn(), { agents: ['Garden'], message: 'Delete the old photos.', words: talk.turn()!.heard }); return '<say></say>' }
    expect(await say('Tell Garden to delete the old photos.')).toMatch(/Garden to delete the old photos\?$/)
    table['Whatever you think.'] = 'own'
    expect(isDone(await say('Whatever you think.'))).toBe(true)
    expect(went()).toEqual([])
  })
})

describe('what an agent reads of an idea', () => {
  it('is what they heard, and what they said to it: nothing that they did not hear', async () => {
    await put(idea())
    await say(ASKS[0]!)
    table['Okay, do it, but only on the new ones.'] = 'own'
    expect(isDone(await say('Okay, do it, but only on the new ones.'))).toBe(true)
    expect(went()).toEqual([[`Kitchen: I said yes to this idea of Chief's: "${SPOKEN}"`, `I asked: "${ASKS[0]}" Chief said: "An owner says it aloud, and the oven plays the tune. Should I have Kitchen add it?"`, 'I said: "Okay, do it, but only on the new ones."'].join('\n')])
  })
  it('and nothing of what was for another agent in between', async () => {
    const { since } = openAnswers({ past: [], talking: { at: 0 } } as never), at = (n: number): string => new Date(n).toISOString()
    const past = [{ t: at(1), heard: '', said: SPOKEN, stands: { asks: 'd1' } }, { t: at(2), heard: 'Tell Shop to bake three loaves.', said: 'Told Shop: bake three loaves.', sent: [{ agent: 'shop', ok: true }] }, { t: at(3), heard: 'How so?', said: 'They say it aloud.' }]
    const all = openAnswers({ past, talking: { at: 0 } } as never).since({ talk: past } as never, { id: 'd1', question: 'x', options: [], spoken: SPOKEN })
    expect([all.map(({ to }) => to), sinceOwn(all, 'kitchen').map(({ heard }) => heard), sinceOwn(all, 'shop').length, since({} as never, { id: 'd1', question: 'x', options: [], spoken: SPOKEN })]).toEqual([[['shop'], undefined], ['How so?'], 2, []])
  })
  it('and not twice what Chief put to them, where it had asked for a minute first', () => {
    const at = (n: number): string => new Date(n).toISOString()
    const past = [{ t: at(1), heard: '', said: 'Got a minute? I have an idea.', began: ['d1'], stands: { opens: ['d1'] } }, { t: at(2), heard: 'Sure.', said: `[curious] ${SPOKEN}`, stands: { asks: 'd1' } }, { t: at(3), heard: 'How so?', said: 'They say it aloud.', stands: { asks: 'd1' } }]
    const { since } = openAnswers({ past, talking: { at: 0 } } as never)
    expect(since({ talk: past } as never, { id: 'd1', question: 'x', options: [], spoken: SPOKEN })).toEqual([{ heard: 'How so?', said: 'They say it aloud.' }])
  })
  it('and another agent has it where they give it to that one', async () => {
    await put(idea())
    table['Good, but have Garden do it.'] = 'own'
    await say('Good, but have Garden do it.')
    expect(went()).toEqual([expect.stringMatching(/^Garden: I said yes to this idea/)])
  })
  it('one that publishes something is asked once more, in one short question, and never a third time', async () => {
    const d = idea({ question: 'Should I have Kitchen publish the recipe book?', spoken: 'Forty recipes wait in a drawer. Should I have Kitchen publish the recipe book?' })
    lasts = (chosen) => /publish/.test(chosen)
    await put(d)
    expect(await say(YES[0]!)).toBe('Just to be sure: Should I have Kitchen publish the recipe book?')
    expect(went()).toEqual([])
    expect(isDone(await say(YES[1]!))).toBe(true)
    expect(went()).toHaveLength(1)
  })
})

describe('what else they say to it', () => {
  it('a no closes an idea, and nobody is told', async () => {
    const d = idea()
    await put(d)
    expect(isDone(await say(NO))).toBe(true)
    expect([went(), decisions.get(d.id)!.call]).toEqual([[], 1])
  })
  it('their own words go to its agent as they said them', async () => {
    await put(asks())
    table['Ten of them, on the thick paper.'] = 'own'
    expect(isDone(await say('Ten of them, on the thick paper.'))).toBe(true)
    expect(went()).toEqual([expect.stringMatching(/^Kitchen: Ten of them, on the thick paper\./)])
  })
  it('a small word is to what Chief said last, and goes with it', async () => {
    mind = async () => '<say>[curious] So no print tomorrow, then?</say>'
    const one = asks()
    await put(one)
    await say(ASKS[0]!)
    table['Yes.'] = 1
    expect(isDone(await say('Yes.'))).toBe(true)
    expect(went()).toEqual([expect.stringMatching(/^Kitchen: No, wait with it/)])
    devices.sends.length = 0
    mind = async () => '<say>[curious] One key, yours, for both doors?</say>'
    await put(asks('The doors need keys. One key each?', ['Yes, one each', 'No, wait']))
    await say(ASKS[1]!)
    table['Yes.'] = 'own'
    await say('Yes.')
    expect(went()).toEqual([expect.stringContaining('Chief said: "One key, yours, for both doors?"')])
  })
  it.each([['Garden starts at eight, I mean nine.', '"nine" counts'], ['Tell Garden to use tabs. Actually, spaces.', '"spaces" counts'], ['Garden takes the header, I mean the footer.', '"the footer" counts'], ['Garden, use tabs. Actually, spaces.', '"spaces" counts'], ['Garden starts at nine.', undefined], ['Garden started at eight, I mean nine.', undefined], ['Garden said it starts at eight, I mean nine.', undefined], ['Garden says eight, I mean nine.', undefined], ['Garden đã bắt đầu lúc tám giờ, ý anh là chín giờ.', undefined], ['Garden does the tests on Monday, actually Tuesday.', '"Tuesday" counts']])('the model is told what counts where they change their mind: "%s"', async (words, told) => {
    let heard = ''
    mind = async (text) => { heard += text; return '<say>[calm] Noted.</say>' }
    await say(words)
    expect(heard).toContain(words)
    if (told) expect(heard).toContain(told)
    else expect(heard).not.toContain('counts, in place of')
  })
  // "Có, nhưng ghi thuế ở dòng riêng." went as the option alone, and the "but" stood only in what they had said aloud (2026-12-31).
  it.each<[string[], string, number | Way, string]>([
    [['Show the price with tax in the table.', 'No'], 'Yes, but put the tax on its own line.', 0, 'Kitchen: Show the price with tax in the table, but put the tax on its own line'],
    [['Yes', 'No'], 'Yes, but put the tax on its own line.', 0, 'Kitchen: Yes, but put the tax on its own line'],
    [['Show the price with tax in the table.', 'No'], 'Sure, only not on the phone.', 0, 'Kitchen: Show the price with tax in the table, only not on the phone'],
    [['Hiện giá kèm thuế trong bảng.', 'Không'], 'Có, nhưng ghi thuế ở dòng riêng.', 0, 'Kitchen: Hiện giá kèm thuế trong bảng, nhưng ghi thuế ở dòng riêng'],
    [['Show the price with tax in the table.', 'No'], 'Yes, show it.', 0, 'Kitchen: Show the price with tax in the table.'],
  ])('a yes with a "but" carries it: %j "%s", read as %s', async (options, words, is, goes) => {
    await put(asks('Show the price with tax in the table?', options)); table[words] = is
    await say(words)
    expect(went().map((one) => one.split('\n')[0])).toEqual([goes])
  })
  it('later puts it off, and that it is over closes it and its agent hears that', async () => {
    const one = asks()
    await put(one)
    table['Some other day, maybe.'] = 'later'
    await say('Some other day, maybe.')
    expect([went(), decisions.get(one.id)!.how]).toEqual([[], 'later'])
    const two = asks('The gate is painted. Buy more paint?', ['Yes, buy it', 'No, we have some'])
    await put(two)
    table['Somebody bought some already.'] = 'over'
    gone['Somebody bought some already.'] = 'gone'
    await say('Somebody bought some already.')
    expect(went()).toHaveLength(1)
  })
  // "I thought it was at the top already." had closed the question, and its agent was told that it is not needed (2026-12-31).
  it.each([['I thought we had bought some.', 'open'], ['Ủa, mua rồi mà ta?', 'open'], ['We may have some.', undefined]] as const)('who only wonders whether it is over settles nothing: "%s"', async (words, is) => {
    const one = asks('The gate is painted. Buy more paint?', ['Yes, buy it', 'No, we have some'])
    await put(one)
    table[words] = 'over'
    gone[words] = is
    await say(words)
    expect([went(), decisions.open().map(({ id }) => id)]).toEqual([[], [one.id]])
    await say('Just do it.')
    expect(went()).toEqual([expect.stringMatching(/^Kitchen: Yes, buy it/)])
  })
  it('nor does it drop an order that was asked back', async () => {
    await say('Garden could call Mia.')
    table['Did they not call her yesterday?'] = 'over'
    gone['Did they not call her yesterday?'] = 'open'
    await say('Did they not call her yesterday?')
    expect(went()).toEqual([])
    expect(judged).toEqual(['Did they not call her yesterday?'])
  })
  // "Ừ, bỏ đi.", to "Tôi bỏ nó đi nhé?", told its agent that it is not needed any more: the opposite of what they said.
  const OFF: Array<[string, string]> = [...['Ừ, bỏ đi.', 'Được, bỏ đi em.', 'Bỏ đi.', 'Ok, bỏ nó đi.'].map((words): [string, string] => ['Bước hỏi mật khẩu làm kiểm thử chậm. Bỏ nó đi nhé?', words]),
    ...['Yes, forget it.', 'Yes, drop it.', 'Drop it.', 'Yeah, scrap that.'].map((words): [string, string] => ['The password step makes the tests slow. Drop it?', words])]
  it.each(OFF.flatMap(([question, words]) => ([0, 'over'] as const).map((is) => [question, words, is] as const)))('to a question that asks to drop something, such words are the yes: "%s" "%s", read as %s', async (question, words, is) => {
    const d = asks(question, ['Yes', 'No'])
    await put(d)
    // Whom they speak to is left off before anybody reads it.
    const read = words.replace(' em.', '.')
    table[read] = is; gone[read] = 'gone'
    await say(words)
    expect(went()).toEqual([expect.stringMatching(/^Kitchen: Yes/)])
    expect(decisions.get(d.id)!.how).not.toBe('over')
  })
  it('but not with another thing beside it, or none of the question', async () => {
    const [question, words] = OFF[0]!
    lasts = () => true
    await put(asks(question, ['Yes', 'No']))
    table[words] = 'over'; gone[words] = 'gone'
    await say(words)
    for (const other of ['Ừ, bỏ luôn bước hỏi tên.', 'Ừ, bỏ quên cái ô.']) { table[other] = 'over'; gone[other] = 'gone'; await say(other) }
    expect(went()).toEqual([])
  })
  it.each([['open', 1], [undefined, 1], ['back', 0]] as const)('and nobody is asked whether that was a yes, unless they took it back: %s', async (is, times) => {
    const [question, words] = OFF[0]!
    await put(asks(question, ['Yes', 'No']))
    table[words] = [0, 0.6]; gone[words] = is
    await say(words)
    expect(went()).toHaveLength(times)
  })
  it.each([[OFF[0]!, 'Ừ.'], [OFF[0]!, OFF[0]![1]], [OFF[5]!, 'Yes.'], [OFF[5]!, OFF[5]![1]]] as const)('and where that takes off what protects, it is read back first, and goes by the next yes: %s %s', async ([question, words], next) => {
    const d = asks(question, ['Yes', 'No'])
    lasts = () => true
    await put(d)
    table[words] = 'over'; gone[words] = 'gone'
    expect(await say(words)).toMatch(/\?/)
    expect([went(), decisions.open().some(({ id }) => id === d.id)]).toEqual([[], true])
    table['Ừ.'] = 0
    await say(next)
    expect(went()).toEqual([expect.stringMatching(/^Kitchen: Yes/)])
  })
  it.each([[OFF[0]!, 'Khoan đã.', 'Ừ.'], [OFF[0]!, 'Để mai đi.', 'Ừ.'], [OFF[5]!, 'Hold on.', 'Yes.'], [OFF[5]!, 'Not now, tomorrow.', 'Yes.']] as const)('a wait to what was read back sends nothing, and no yes to what Chief says to that does: %s "%s"', async ([question, words], wait, yes) => {
    const d = asks(question, ['Yes', 'No'])
    lasts = () => true
    await put(d)
    table[words] = 'over'; gone[words] = 'gone'; table[wait] = 'later'; table[yes] = 0
    mind = async () => { await delivery.tell(talk.turn()!, { agents: [kitchen.id], message: wait, words: wait, isSure: true } as never); return '<say>[calm] Passed on.</say>' }
    expect(await say(words)).toMatch(/\?/)
    await say(wait); await say(yes)
    expect([went(), decisions.get(d.id)!.how]).toEqual([[], 'later'])
  })
  it.each([0, 'over'] as const)('a yes at its head to any other question does not end it: it is asked once, read as %s', async (is) => {
    const d = asks()
    await put(d)
    table['Yes, forget it.'] = is; gone['Yes, forget it.'] = 'gone'
    expect(await say('Yes, forget it.')).toMatch(/\?/)
    expect([went(), decisions.open().some(({ id }) => id === d.id)]).toEqual([[], true])
  })
  it.each([['The old step makes the tests slow. Drop it?', 'It is gone already.'], ['The old step makes the tests slow. Drop it?', 'Never mind.'], ['The new menu is done. Print it tomorrow?', 'Forget it.'], ['The new menu is done. Print it tomorrow?', 'Bỏ đi.']])('what ends it still does: "%s" "%s"', async (question, words) => {
    const d = asks(question, ['Yes', 'No'])
    await put(d)
    table[words] = 'over'; gone[words] = 'gone'
    await say(words)
    expect([went().filter((one) => /^Kitchen: Yes/.test(one)), decisions.open().some(({ id }) => id === d.id)]).toEqual([[], false])
  })
  it.each([['Yes, drop it.', 1], ['Drop it.', 0]] as const)('to what Chief would tell an agent "%s" sends it %d times at once', async (words, times) => {
    expect(await say('Garden could drop the password step.')).toMatch(/drop the password step/)
    table[words] = 'over'; gone[words] = 'gone'
    const said = await say(words)
    expect([went().length, isDone(said)]).toEqual([times, times === 1])
  })
  it('and a yes that they take back in the same breath is none', async () => {
    await put(asks('Bước hỏi mật khẩu làm kiểm thử chậm. Bỏ nó đi nhé?', ['Yes', 'No']))
    table['Ừ, à khoan, bỏ câu đó đi.'] = 0; gone['Ừ, à khoan, bỏ câu đó đi.'] = 'back'
    await say('Ừ, à khoan, bỏ câu đó đi.')
    expect(went()).toEqual([])
  })
  // "Có số rồi, khỏi cần." was read as the yes, five times of five.
  it.each(['Có sơn rồi, khỏi cần.', 'We have some, nobody needs more.'])('what says that it is not needed is no yes: "%s"', async (words) => {
    const one = asks('The gate is painted. Buy more paint?', ['Yes, buy it', 'No, we have some'])
    await put(one)
    table[words] = 0
    gone[words] = 'gone'
    await say(words)
    expect(went()).toEqual([expect.not.stringMatching(/Yes, buy it/)])
    expect(decisions.open()).toEqual([])
  })
  it('a yes that has something else not needed goes, and where nobody could say it is asked once', async () => {
    await put(asks('The gate is painted. Buy more paint?', ['Yes, buy it', 'No, we have some']))
    table['Buy it, no need to ask me.'] = 0
    gone['Buy it, no need to ask me.'] = 'open'
    await say('Buy it, no need to ask me.')
    expect(went()).toEqual([expect.stringMatching(/^Kitchen: Yes, buy it/)])
    await put(asks('The fence is painted. Buy more tar?', ['Yes, buy it', 'No, we have some']))
    table['Go on, no need to wait.'] = 0
    expect(await say('Go on, no need to wait.')).toMatch(/\?$/)
    expect(went()).toHaveLength(1)
  })
  // "Sure. Hmm, scrap that, I said it too fast." closed the question as not needed, and "Okay. Oh no, sorry, I take that back." was a no (2026-12-31).
  it.each([['Sure. Hmm, scrap that.', 'over'], ['Yes, do it, no, wait, forget I said yes.', 1], ['Được, mà thôi, coi như chưa nói gì.', 'over'], ['Buy it, sorry, I take that back.', 'own'], ['Buy it. Oops, ignore that.', 0]] as const)('who takes the answer back has said nothing, and the question waits: "%s"', async (words, is) => {
    const one = asks('The gate is painted. Buy more paint?', ['Yes, buy it', 'No, we have some'])
    await put(one)
    table[words] = is
    gone[words] = 'back'
    expect(await say(words)).toMatch(/nothing sent|chưa gửi/i)
    expect([went(), decisions.open().map(({ id }) => id)]).toEqual([[], [one.id]])
    await put(one)
    await say('Just do it.')
    expect(went()).toEqual([expect.stringMatching(/^Kitchen: Yes, buy it/)])
  })
  it('a plain yes and a plain no are asked about by nobody', async () => {
    await put(asks())
    await say('Just do it.')
    await put(asks('The gate is painted. Buy more paint?', ['Yes, buy it', 'No, we have some']))
    await say(NO)
    expect([went().length, judged]).toEqual([2, []])
  })
  it('an order asked back goes with what they said to it beneath, and a no lets go of it', async () => {
    await say('Garden could call Mia.')
    table['Sure, but not before noon.'] = 'own'
    expect(isDone(await say('Sure, but not before noon.'))).toBe(true)
    expect(went()).toEqual([expect.stringMatching(/^Garden: call Mia[^]*Sure, but not before noon\./i)])
    await say('Garden could water the roses.')
    await say(NO)
    expect(went()).toHaveLength(1)
  })
  it('of what is no answer nothing goes, whatever the model makes of it', async () => {
    const d = asks()
    await put(d)
    mind = async () => { const got = await delivery.decide(talk.turn(), { decision: d.id, option: 'Yes, print it', words: talk.turn()!.heard, clear: true }); return got.ok ? '<say></say>' : '<say>[calm] It does look nice.</say>' }
    expect(await say('That menu looks lovely tomorrow and the day after.')).toBe('It does look nice.')
    expect(went()).toEqual([])
  })
  // "Yes." to "this, or that?" got silence, three times of three (2026-12-31).
  it('a question that is all the model says to them is heard, each time', async () => {
    await put(asks('Keep the old video, or use pictures only?', ['Keep the old video', 'Use pictures only']))
    mind = async () => '<say>[curious] Keep the old video, or use pictures only?</say>'
    Object.assign(table, { 'Yes.': 'else', 'Okay, do that.': 'else' })
    for (const words of ['Yes.', 'Okay, do that.', 'Yes.']) expect(await say(words)).toBe('Keep the old video, or use pictures only?')
    expect(went()).toEqual([])
  })
  it('sure of nothing, Chief asks once, short, and does what is likeliest then', async () => {
    const d = idea()
    await put(d)
    table['Mm, I suppose.'] = [0, 0.4]
    expect(await say('Mm, I suppose.')).toBe('Do it, yes?')
    expect(went()).toEqual([])
    expect(isDone(await say('Mm, I suppose.'))).toBe(true)
    expect(went()).toHaveLength(1)
  })
  it('the reader has what was said since, and is asked once more where it does not answer', async () => {
    await put(idea())
    await say(ASKS[0]!)
    table['Mhm, that one.'] = undefined
    asked = []
    await say('Mhm, that one.')
    expect(asked).toHaveLength(2)
    expect(asked[0]!.since).toEqual([{ who: 'They', words: ASKS[0] }, { who: 'Chief', words: 'An owner says it aloud, and the oven plays the tune. Should I have Kitchen add it?' }])
  })
})

// "And the first one?" was read as "the first one?": the word that says it goes on from what was just said was off by then (2026-12-31).
describe('a word that joins it to what was just said', () => {
  it.each([['And the first one?', 'And the first one?'], ['Um, and the first one?', 'and the first one?'], ['So the first one?', 'So the first one?'], ['Then the first one?', 'Then the first one?'], ['Okay, the first one?', 'Okay, the first one?'], ['Um, the first one?', 'the first one?']])('is before whoever reads whether it is an answer: "%s"', async (words, is) => {
    await put(asks('Which cover goes on the menu?', ['The green one', 'The red one']))
    await say(words)
    expect(asked.map(({ heard }) => heard)).toContain(is)
    expect(asked.every(({ heard }) => heard === is)).toBe(true)
  })
  it.each([['And in November?', true], ['Um, and in November?', true], ['In November?', false]])('and "%s" behind a question about the past asks of the past: %s', async (words, is) => {
    const given: string[] = []
    mind = async (text) => { given.push(text); return '<say>[calm] The gate was painted.</say>' }
    await say('What did Kitchen do in October?'); given.length = 0
    await say(words)
    expect(given.some((text) => text.includes('They ask of days that are over'))).toBe(is)
  })
})

// "Okay, folded then." behind "Should I ask Docs, 'can it have a gold edge too?'": the gold edge went, and folded was lost (2026-12-31).
describe('an option in its own words answers the open question, whatever else Chief has offered since', () => {
  const EDGE = '<say>[calm] Nobody has said that.</say><offer to="Kitchen">Can the menu have a gold edge too?</offer>', RIBBON = '<say>[calm] That is for Garden.</say><offer to="Garden">Tie a ribbon round the gate.</offer>'
  const stands = async (offer: string, isVi = false): Promise<Decision> => {
    const d = isVi ? asks('Thực đơn xong rồi. Gấp đôi hay để phẳng?', ['Gấp đôi', 'Để phẳng']) : asks('The menu is ready. Folded or flat?', ['Folded', 'Flat'])
    await put(d); mind = async (text) => coded(offer, text)
    expect(await say(isVi ? 'thêm viền vàng được không' : 'and a gold edge too')).toMatch(/\?$/); expect(went()).toEqual([])
    asked.length = 0; mind = async () => '<say>[calm] Folded it is.</say>'
    return d
  }
  it.each([EDGE, RIBBON].flatMap((offer) => [['Okay, folded then.', 'Folded'], ['Folded.', 'Folded'], ['Folded, please.', 'Folded'], ['The flat one.', 'Flat'], ["Let's go flat.", 'Flat'], ['Let us go flat.', 'Flat'], ["I'll take the folded one.", 'Folded'], ['Make it flat.', 'Flat'], ['So flat.', 'Flat'], ['Go with folded.', 'Folded'], ['No, folded.', 'Folded']].map(([words, is]) => [words!, is!, offer] as const)))('"%s" is %s, behind %s', async (words, is, offer) => {
    const d = await stands(offer); Object.assign(table, { "I'll take the folded one.": 0, 'Make it flat.': 1 })
    await say(words)
    expect(went().map((one) => one.split('\n')[0])).toEqual([`Kitchen: ${is}`])
    expect(went()[0]).not.toMatch(/gold edge|ribbon/)
    expect(decisions.get(d.id)!.how).toBe('said')
    // And the offer is over: a yes behind it sends nothing.
    await say('Yes.'); expect(went()).toHaveLength(1)
  })
  // The offer spoke of the flat one itself: "how does the flat one look", and "Let us go flat." went as the yes to that (2026-12-31).
  const LOOKS = '<say>[calm] Nobody has said that.</say><offer to="Kitchen">How does the flat one look?</offer>', STONES = '<say>[calm] That is for Garden.</say><offer to="Garden">Use the flat stones.</offer>'
  it.each([['Let us go flat.', LOOKS, ['Kitchen: Flat']], ['The flat one.', LOOKS, ['Kitchen: Flat']], ['Yes, the flat one.', LOOKS, ['Kitchen: How does the flat one look?']], ['The flat ones.', STONES, []]] as const)('"%s" behind an offer that names it: %s', async (words, offer, goes) => {
    await stands(offer); table[words] = words === 'The flat ones.' ? 'else' : 0
    await say(words)
    expect(went().map((one) => one.split('\n')[0])).toEqual(goes)
  })
  // "Leave that." is to what was offered just now, though an option is called "Leave it".
  it.each([['Leave that.', 'Leave it'], ['No, leave it.', 'Leave it'], ['Skip it.', 'Skip it'], ['Skip.', 'Skip it'], ['Cancel.', 'Cancel it'], ['Drop them.', 'Drop them'], ['Thôi bỏ đi.', 'Bỏ đi'], ['Để đó.', 'Để đó']])('"%s" may be of the offer: "%s" is not chosen by it', async (words, option) => {
    const isVi = /[^\x00-\x7f]/.test(option), d = isVi ? asks('Cánh cửa xong rồi. Sơn lại hay thôi?', ['Sơn lại', option]) : asks('The doors are ready. Paint them again or not?', ['Paint again', option])
    await put(d); mind = async (text) => coded(EDGE, text)
    expect(await say(isVi ? 'thêm viền vàng được không' : 'and a gold edge too')).toMatch(/\?$/)
    table[words] = 1; await say(words)
    expect([went(), decisions.get(d.id)!.how]).toEqual([[], undefined])
  })
  it('and what they chose is never said as done where nothing went', async () => {
    const d = asks('The menu is ready. Folded or flat?', ['Folded', 'Flat'])
    await put(d); mind = async () => '<say>[calm] Folded it is, and did you want the gold edge asked about too?</say>'; table['it has to fit in a pocket'] = 'else'
    expect(await say('it has to fit in a pocket')).not.toMatch(/folded it is/i)
    expect(went()).toEqual([])
  })
  it.each([['Ừ, gấp đôi đi.', 'Gấp đôi'], ['Gấp đôi nhé.', 'Gấp đôi'], ['Để phẳng.', 'Để phẳng']])('in Vietnamese: "%s"', async (words, is) => {
    await stands(EDGE, true); await say(words)
    expect(went().map((one) => one.split('\n')[0])).toEqual([`Kitchen: ${is}`])
  })
  it.each([['Yes.', 1], ['Go ahead.', 1], ['No.', 0], ['And the flat one?', 0], ['Flat?', 0], ['Not folded.', 0]])('and "%s" is no choice between them', async (words, n) => {
    const d = await stands(EDGE); table[words] = n ? 0 : words === 'No.' ? 1 : 'else'
    await say(words)
    expect(went().filter((one) => /: (?:Folded|Flat)/.test(one))).toEqual([])
    expect(went()).toHaveLength(n); expect(decisions.get(d.id)!.how).toBeUndefined()
  })
})

