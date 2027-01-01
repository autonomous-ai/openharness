import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Decision, PastAnswer } from '../types.js'
import { prompt } from '../brain/prompts.js'
import { holdLooks, LookFailed, type LookAccess } from '../brain/reason.js'
import { isOlder, LOOK, PASS, pastId, read, typedId } from './read.js'

/** What stood there, and what somebody who does not exist typed to it. */
const SAID = 'The fence is sanded and dry. I would paint it white, as the gate is white already. Blue is here too. Shall I begin with white?'
const TYPED: PastAnswer = { agent: 's1', machine: 'm1', project: 'garden', at: '2026-11-02T09:00:00.000Z', said: SAID, began: 'Get the fence ready', words: 'blue please, the gate goes next year' }
const ASKED = { question: 'Paint the fence white or blue?', options: ['Paint it blue', 'Paint it white', 'Wait with it'], agent: 1, facts: ['The gate is white'], kind: 'design' }
type Word = Record<string, number> | number
const PATHS = { word: '/v1/chat/completions', written: '/v1/messages' }

let server: Server, access: LookAccess, asked: Array<{ name: string; text: string; thinks: boolean }>
/** What it answers to each prompt, the next first; the last one stays. */
let words: Record<string, Word[]>, written: Record<string, Array<object | string | number>>
const NAMES = ['past-who', 'past-settles', 'past-speaks', 'past-ask', 'past-answers', 'past-which', 'past-own', 'past-so', 'think-proposes']
/** What they want in the place of the options, or of what the agent proposed. */
const OWN = { proposal: 'paints it white', decided: 'the fence stays bare until spring', word: 'wrong' }
beforeEach(async () => {
  asked = []
  words = { 'past-who': [{ person: 0.9, program: 0.1 }], 'past-settles': [{ decides: 0.8, other: 0.2 }], 'past-which': [{ A: 0.95, B: 0.03, 0: 0.02 }], 'past-so': [{ yes: 0.97, no: 0.03 }], 'think-proposes': [{ B: 0.9, A: 0.1 }] }
  written = { 'past-ask': [ASKED], 'past-own': [OWN] }
  server = createServer((request, response) => {
    let body = ''
    request.on('data', (part) => { body += part }).on('end', () => {
      const { system, messages, thinking } = JSON.parse(body) as { system?: string; messages: Array<{ content: string }>; thinking?: { type: string } }, isWord = request.url === PATHS.word
      const said = system ?? messages[0]!.content, name = NAMES.find((one) => prompt(one) === said)!
      asked.push({ name, text: messages.at(-1)!.content, thinks: thinking?.type === 'enabled' })
      const all: Array<Word | object | string> = (isWord ? words : written)[name] ?? [500], next = all.length > 1 ? all.shift()! : all[0]!
      if (typeof next === 'number') return response.writeHead(next).end('{}')
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(isWord
        ? { choices: [{ logprobs: { content: [{ top_logprobs: Object.entries(next as Record<string, number>).map(([token, chance]) => ({ token, logprob: Math.log(chance) })) }] } }] }
        : { content: [{ type: 'text', text: typeof next === 'string' ? next : JSON.stringify(next) }] }))
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  access = { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, model: 'm', key: async () => 'k' }
})
afterEach(async () => { server.closeAllConnections(); await new Promise((done) => server.close(done)) })
const reads = (more: Partial<PastAnswer> = {}) => read({ ...TYPED, ...more }, access, new AbortController().signal)
const names = (): string[] => asked.map(({ name }) => name)

describe('what they typed', () => {
  it('is a decision: the question that was left to them, what they could have said, and what they took', async () => {
    const found = await reads()
    expect(found).toEqual({
      id: pastId(TYPED), t: TYPED.at, called: TYPED.at, agent: 's1', machine: 'm1', message: 0, question: ASKED.question, options: ASKED.options, facts: ASKED.facts, kind: 'design', spoken: '',
      call: 0, read: expect.closeTo(0.97, 2), proposed: 1, pick: -1, why: '', by: 'm', words: TYPED.words, how: 'typed', imported: true,
    } satisfies Decision)
    expect(names()).toEqual(['past-who', 'past-settles', 'past-ask', 'past-which', 'past-so', 'think-proposes'])
  })
  it('has its question written by who is not shown the answer', async () => {
    await reads()
    const wrote = asked.find(({ name }) => name === 'past-ask')!.text
    expect(wrote).toBe(`Project: garden\n\nBefore, they had written:\n| Get the fence ready\n\nThe agent wrote:\n| ${SAID}`)
    for (const { name, text } of asked) if (['past-ask', 'think-proposes'].includes(name)) expect(text).not.toMatch(/blue please|next year/)
  })
  it.each([
    ['a program wrote it', () => { words['past-who'] = [{ person: 0.4, program: 0.6 }] }, 'not theirs', 1],
    ['it settles nothing', () => { words['past-settles'] = [{ decides: 0.3, other: 0.7 }] }, 'settles nothing', 2],
    ['the message left nothing to them', () => { written['past-ask'] = [{ question: '' }] }, 'leaves nothing to decide', 3],
    ['there is one way alone', () => { written['past-ask'] = [{ ...ASKED, options: ['Paint it'] }] }, 'leaves nothing to decide', 3],
    ['two ways are the same', () => { written['past-ask'] = [{ ...ASKED, options: ['Paint it', 'Paint it'] }] }, 'leaves nothing to decide', 3],
    ['what it wrote cannot be read', () => { written['past-ask'] = ['I cannot say.'] }, 'leaves nothing to decide', 3],
  ])('is none where %s, and nothing more is asked', async (_, make, why, count) => {
    make()
    expect(await reads()).toBe(why)
    expect(asked).toHaveLength(count)
  })
  it.each([['with nothing of an agent before it', { said: '' }], ['of a command', { words: '/clear' }], ['of their shell', { words: '! git status' }]])('is none %s, and nothing is asked at all', async (_, more) => {
    expect(await reads(more)).toBe('nothing of an agent before it')
    expect(asked).toEqual([])
  })

  const NONE = [{ 0: 0.9, A: 0.1 }], ORDER = ['past-who', 'past-settles', 'past-ask', 'past-which', 'think-proposes', 'past-own', 'past-so']
  const LATER = { words: 'leave it bare until spring' }
  describe('in a way of their own', () => {
    beforeEach(() => { words['past-which'] = NONE })
    it('is a decision with no option, as sure as the last word was', async () => {
      const found = await reads(LATER)
      expect(found).toEqual({
        id: pastId(TYPED), t: TYPED.at, called: TYPED.at, agent: 's1', machine: 'm1', message: 0, question: ASKED.question, options: ASKED.options, facts: ASKED.facts, kind: 'design', spoken: '',
        call: null, read: expect.closeTo(0.97, 2), proposed: 1, pick: -1, why: '', by: 'm', words: LATER.words, how: 'typed', imported: true,
      } satisfies Decision)
      expect(names()).toEqual(ORDER)
      expect(asked.some(({ thinks }) => thinks)).toBe(false)
    })
    it('is asked about in these very words', async () => {
      await reads(LATER)
      expect(asked.find(({ name }) => name === 'past-own')!.text).toBe(`The end of the agent's message:\n| ${SAID}\n\nThe question it left: Paint the fence white or blue?\nIt would answer: Paint it white\n\nThe owner wrote back:\n| leave it bare until spring`)
      expect(asked.find(({ name }) => name === 'past-so')!.text).toBe(`The agent wrote:\n| ${SAID}\n\nThe owner answered:\n| leave it bare until spring\n\nPut down as\nthe question: Paint the fence white or blue?\ndecided: the fence stays bare until spring\nand not: Paint it blue / Paint it white / Wait with it`)
    })
    it('is shown the end of a long message, and the beginning of long words', async () => {
      await reads({ said: `${'a'.repeat(3_000)}${'b'.repeat(1_800)}`, words: `${'c'.repeat(900)}${'d'.repeat(900)}` })
      const its = asked.find(({ name }) => name === 'past-own')!.text
      expect([/\| (a*)(b*)\n/.exec(its)!.slice(1).map(({ length }) => length), /\| (c+)(d*)$/.exec(its)!.slice(1).map(({ length }) => length)]).toEqual([[0, 1_800], [900, 0]])
    })
    it('is what the agent proposed, where it could have gone ahead with that', async () => {
      written['past-own'] = [{ ...OWN, decided: 'paint it white, and the gate too', word: 'fine' }]
      expect(await reads({ words: 'and do the gate too' })).toMatchObject({ call: 1, proposed: 1, read: expect.closeTo(0.97, 2) })
      expect(asked.find(({ name }) => name === 'past-so')!.text).toMatch(/\ndecided: paint it white, and the gate too\nand not: Paint it blue \/ Wait with it$/)
    })
    it('is none of the options where nothing was proposed, also where it says that this is fine', async () => {
      words['think-proposes'] = [{ 0: 0.95, A: 0.05 }]
      written['past-ask'] = [{ ...ASKED, agent: undefined }]
      written['past-own'] = [{ ...OWN, word: 'fine' }]
      expect(await reads(LATER)).toMatchObject({ call: null, proposed: -1 })
      expect(asked.find(({ name }) => name === 'past-own')!.text).toContain('\nIt would answer: nothing, it leaves this open\n')
      expect(asked.find(({ name }) => name === 'past-so')!.text).toMatch(/\nand not: Paint it blue \/ Paint it white \/ Wait with it$/)
    })
    it.each<[string, Array<object | string>, number]>([
      ['their words do not say', [{ ...OWN, word: 'unknown' }], 1], ['nothing is to happen about it', [{ ...OWN, decided: ' ' }], 1], ['it says nothing of that', [{ word: 'wrong' }], 1],
      ['it writes no JSON, twice', ['I cannot say.'], 2], ['it says another word, twice', [{ ...OWN, word: 'perhaps' }], 2],
    ])('is none where %s', async (_, says, count) => {
      written['past-own'] = says
      expect(await reads(LATER)).toBe('takes none of the options')
      expect(names()).toEqual([...ORDER.slice(0, 5), ...Array<string>(count).fill('past-own')])
    })
    it('is asked once more where it could not be read', async () => {
      written['past-own'] = ['{"decided": "the fence', OWN]
      expect(await reads(LATER)).toMatchObject({ call: null })
    })
    it('is none where their words do not say so', async () => {
      words['past-so'] = [{ yes: 0.79, no: 0.21 }]
      expect(await reads(LATER)).toBe('not sure what it takes')
      expect(names()).toEqual(ORDER)
    })
    it('is read later where the model gives no answer', async () => {
      written['past-own'] = [500]
      await expect(reads(LATER)).rejects.toBeInstanceOf(LookFailed)
    })
  })
  it('is looked at as one in their own way where one word is not sure which', async () => {
    words['past-which'] = [{ A: 0.5, B: 0.45, 0: 0.05 }]
    expect(await reads()).toMatchObject({ call: null })
    expect(names()).toEqual(ORDER)
  })
  it('and where their words do not say that option; which one is proposed is asked once', async () => {
    words['past-so'] = [{ yes: 0.6, no: 0.4 }, { yes: 0.9, no: 0.1 }]
    expect(await reads()).toMatchObject({ call: null, read: expect.closeTo(0.9, 2) })
    expect(names()).toEqual(['past-who', 'past-settles', 'past-ask', 'past-which', 'past-so', 'think-proposes', 'past-own', 'past-so'])
  })
  it('is told what the writer of the options took for the agent\'s own, and thinks where the word says another', async () => {
    words['think-proposes'] = [{ C: 0.9, B: 0.1 }]
    written['think-proposes'] = ['B', 'B']
    expect(await reads()).toMatchObject({ proposed: 1 })
  })
  it('waits while they talk with Chief, and stops at once where it is to', async () => {
    const over = holdLooks(), stop = new AbortController()
    const waits = read(TYPED, access, stop.signal), stopped = expect(waits).rejects.toBeInstanceOf(LookFailed)
    try {
      await new Promise((done) => setTimeout(done, 30))
      expect(asked).toEqual([])
      stop.abort()
      await stopped
    } finally { over() }
  })
  it('says so where the model gives no answer: it is read later', async () => {
    words['past-settles'] = [500]
    await expect(reads()).rejects.toBeInstanceOf(LookFailed)
  })
})

describe('a form of the agent\'s', () => {
  const form = { question: 'Which colour?', options: [{ label: 'White (Recommended)', description: 'As the gate is' }, { label: 'Blue', description: '' }] }
  it('is a decision as it is written down, and no model is asked', async () => {
    expect(await reads({ words: 'Blue', form })).toMatchObject({ question: 'Which colour?', options: ['White', 'Blue'], facts: ['White: As the gate is'], kind: 'other', call: 1, read: 1, proposed: 0, words: 'Blue' })
    expect(await reads({ words: 'white (recommended)', form: { ...form, options: [form.options[0]!, { label: 'Blue', description: '' }] } })).toMatchObject({ call: 0 })
    expect(await reads({ words: 'Blue', form: { question: 'Which?', options: [{ label: 'Red', description: '' }, { label: 'Blue', description: '' }] } })).not.toHaveProperty('proposed')
    expect(asked).toEqual([])
  })
  const TOLD = `| ${SAID}\n| \n| It asked: Which colour?\n| - White: As the gate is\n| - Blue`
  it('that they answered in other words is the option which these say', async () => {
    words['past-which'] = [{ B: 0.95, A: 0.05 }]
    expect(await reads({ words: 'the second one', form })).toMatchObject({ question: 'Which colour?', options: ['White', 'Blue'], facts: ['White: As the gate is'], kind: 'other', call: 1, read: expect.closeTo(0.97, 2), proposed: 0, words: 'the second one', how: 'typed' })
    expect(asked.map(({ name, text }) => [name, text])).toEqual([
      ['past-which', `The agent wrote:\n${TOLD}\n\nThe question: Which colour?\nOptions:\nA. White\nB. Blue\n\nThe owner answered:\n| the second one`],
      ['past-so', `The agent wrote:\n${TOLD}\n\nThe owner answered:\n| the second one\n\nPut down as\nthe question: Which colour?\ndecided: Blue\nand not: White`],
    ])
  })
  it('that they answered in a way of their own is one: what it marks is what it proposes, and nobody is asked that', async () => {
    words['past-which'] = [{ 0: 0.9, A: 0.1 }]
    const its = { words: 'neither, leave it as it is', form }
    expect(await reads(its)).toMatchObject({ call: null, proposed: 0, read: expect.closeTo(0.97, 2) })
    expect(names()).toEqual(['past-which', 'past-own', 'past-so'])
    expect(asked[1]!.text).toBe(`The end of the agent's message:\n${TOLD}\n\nThe question it left: Which colour?\nIt would answer: White\n\nThe owner wrote back:\n| neither, leave it as it is`)
    written['past-own'] = [{ ...OWN, word: 'fine' }]
    expect(await reads(its)).toMatchObject({ call: 0 })
    const open = { ...form, options: [{ label: 'White', description: '' }, { label: 'Blue', description: '' }] }
    const found = await reads({ ...its, form: open })
    expect(found).toMatchObject({ call: null })
    expect(found).not.toHaveProperty('proposed')
    expect(asked.at(-2)!.text).toContain('\nIt would answer: nothing, it leaves this open\n')
  })
  it('is read with no word of an agent before it as well', async () => {
    words['past-which'] = [{ B: 0.95, A: 0.05 }]
    expect(await reads({ words: 'the second one', said: '', form })).toMatchObject({ call: 1 })
    expect(asked[0]!.text).toContain('The agent wrote:\n| It asked: Which colour?\n')
  })
  it.each([1, 9])('of %i options leaves nothing to decide', async (count) => {
    expect(await reads({ words: 'neither', form: { ...form, options: Array.from({ length: count }, (_, n) => ({ label: `Colour ${n}`, description: '' })) } })).toBe('leaves nothing to decide')
    expect(asked).toEqual([])
  })
})

describe('what they typed while the agent worked', () => {
  const before = (seconds: number): string => new Date(Date.parse(TYPED.at) - seconds * 1_000).toISOString()
  const TALK: NonNullable<PastAnswer['talk']> = [
    { from: 'agent', message: 4, at: before(7_200), text: 'The gate is done.' }, { from: 'person', message: 5, at: before(600), text: 'Now the fence.' },
    { from: 'agent', message: 7, at: before(180), text: SAID }, { from: 'person', message: 8, at: before(60), text: 'Is there a brush?' }, { from: 'agent', message: 9, at: before(6), text: 'I order the brushes now.' }]
  const PART = 'I would paint it white, as the gate is white already.'
  const speaks = (message: number, does: string, part = PART) => { written['past-speaks'] = [{ message, part, does }] }
  const answers = (...all: Array<string | number>) => { written['past-answers'] = all.map((answer) => ({ settles: 'They want it blue.', answer })) }
  const typed = () => reads({ talk: TALK, said: 'I order the brushes now.' })
  beforeEach(() => { speaks(2, 'changes'); answers('1') })

  it('is an answer to the one message that it speaks to, whatever was told after it', async () => {
    const shown = `The agent, 1 (2 hours before):\n| The gate is done.\n\nThe person (10 minutes before):\n| Now the fence.\n\nThe agent, 2 (3 minutes before):\n| ${SAID}\n\n`
      + `The person (60 seconds before):\n| Is there a brush?\n\nThe agent, 3 (6 seconds before):\n| I order the brushes now.\n\nThe person now wrote:\n| ${TYPED.words}`
    expect(await typed()).toMatchObject({ id: typedId(TYPED), message: 7, question: ASKED.question, call: 0, proposed: 1, imported: true })
    expect(names()).toEqual(['past-who', 'past-speaks', 'past-ask', 'past-answers', 'think-proposes'])
    expect(asked[1]).toMatchObject({ thinks: true, text: shown })
    // And which option that was is thought over with all of it in view once more, as their words alone often do not say it.
    expect(asked[3]).toMatchObject({ thinks: true, text: `${shown}\n\nThe question, written down from what the agent told in 2:\n${ASKED.question}\n1. Paint it blue\n2. Paint it white\n3. Wait with it` })
  })
  it('has its question written from that message and the part of it that they spoke to, by who is not shown the answer', async () => {
    const wrote = `Project: garden\n\nBefore, they had written:\n| Now the fence.\n\nThe agent wrote:\n| ${SAID}`
    await typed()
    expect(asked[2]!.text).toBe(`${wrote}\n\nThe decision is the one about this part of it:\n| ${PART}`)
    // What is not in that message may be of theirs, and is not handed on.
    asked = []
    speaks(2, 'changes', 'paint it blue')
    await typed()
    expect(asked[2]!.text).toBe(wrote)
  })
  it('is none where they answer something beside the question', async () => {
    answers('other')
    expect(await typed()).toBe('answers something else')
    expect(names()).toEqual(['past-who', 'past-speaks', 'past-ask', 'past-answers'])
  })
  it('is one with no option where they want it in a way of their own', async () => {
    answers('own')
    expect(await typed()).toMatchObject({ message: 7, call: null, proposed: 1 })
  })
  it('has the option asked once more where that cannot be read, and then is none', async () => {
    answers('4', 2)
    expect(await typed()).toMatchObject({ call: 1, proposed: 1 })
    asked = []
    written['past-answers'] = ['I would say']
    expect(await typed()).toBe('answers something else')
    expect(names()).toEqual(['past-who', 'past-speaks', 'past-ask', 'past-answers', 'past-answers'])
  })
  it.each([['they only ask', 2, 'asks'], ['it says nothing about it', 2, 'nothing'], ['it speaks to none of it', 0, 'changes'], ['there is no such message', 9, 'agrees']])('is none where %s, and nothing more is asked', async (_, message, does) => {
    speaks(message, does)
    expect(await typed()).toBe('settles nothing')
    expect(names()).toEqual(['past-who', 'past-speaks'])
  })
  it('has what it speaks to asked once more where that cannot be read, and then is none', async () => {
    written['past-speaks'] = ['I would say', { message: 2, part: PART, does: 'changes' }]
    expect(await typed()).toMatchObject({ message: 7, call: 0 })
    asked = []
    written['past-speaks'] = ['I would say']
    expect(await typed()).toBe('settles nothing')
    expect(names()).toEqual(['past-who', 'past-speaks', 'past-speaks'])
  })
})

describe('its id', () => {
  it('is of the pass, which a new look back leaves as it is', () => { expect([PASS, LOOK]).toEqual([2, '2.1']) })
  it('is the same on every computer, and another for each thing that one form asked', () => {
    const form = (question: string): PastAnswer['form'] => ({ question, options: [] })
    expect(pastId(TYPED)).toMatch(new RegExp(`^p${PASS}-[0-9a-f]{10}$`))
    expect(pastId({ ...TYPED })).toBe(pastId(TYPED))
    expect(new Set([pastId(TYPED), pastId({ ...TYPED, at: '2026-11-02T09:00:01.000Z' }), pastId({ ...TYPED, form: form('Which?') }), pastId({ ...TYPED, form: form('When?') })]).size).toBe(4)
  })
  it('says which way of reading brought it in, and what somebody wrote by hand is of none', () => {
    expect(['p0123456789', pastId(TYPED, PASS - 1), pastId(TYPED), 'p001', 'd1-aaa', typedId(TYPED)].map((id) => isOlder({ id, message: 0 }))).toEqual([true, true, false, false, false, false])
    // Of what they typed to an agent that Chief followed: each that was read as an answer to the last message alone, or had its option read in one word.
    expect([pastId(TYPED), typedId(TYPED).replace(/^t\d+/, 't2'), typedId(TYPED), 'd1-aaa', 't001'].map((id) => isOlder({ id, message: 7 }))).toEqual([true, true, false, false, false])
  })
})
