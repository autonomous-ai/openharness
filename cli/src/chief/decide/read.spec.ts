import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Decision, PastAnswer } from '../types.js'
import { prompt } from '../brain/prompts.js'
import { holdLooks, LookFailed, type LookAccess } from '../brain/reason.js'
import { LOOK, markOf, pastId, read, readFrom } from './read.js'

/** What stood there, and what somebody who does not exist typed to it. */
const SAID = 'The fence is sanded and dry. I would paint it white, as the gate is white already. Blue is here too. Shall I begin with white?'
const TYPED: PastAnswer = { agent: 's1', machine: 'm1', project: 'garden', at: '2026-11-02T09:00:00.000Z', said: SAID, began: 'Get the fence ready', words: 'blue please, the gate goes next year' }
const FENCE = { question: 'Paint the fence white or blue?', options: ['Paint it blue', 'Paint it white', 'Wait with it'], agent: 1, facts: ['The gate is white'], kind: 'design' }
const POSTS = { question: 'Order new posts now?', options: ['Order them', 'Wait for spring'], agent: null, facts: [], kind: 'order' }
const asks = (...questions: unknown[]): object => ({ questions })
const takes = (its: string): object => ({ says: 'what they say', takes: its })
/** What settles a question is thought about three times. */
const thrice = <T>(it: T): T[] => [it, it, it]
type Word = Record<string, number> | number
const PATHS = { word: '/v1/chat/completions', written: '/v1/messages' }

let server: Server, access: LookAccess, asked: Array<{ name: string; text: string; tokens?: number; thinks?: number }>
/** What it answers to each prompt, the next first; the last one stays. */
let words: Record<string, Word[]>, written: Record<string, Array<object | string | number>>
const NAMES = ['past-who', 'past-waits', 'past-asks', 'past-takes', 'think-proposes']
beforeEach(async () => {
  asked = []
  words = { 'past-who': [{ person: 0.9, program: 0.1 }], 'past-waits': [{ waits: 0.8, goes: 0.2 }], 'think-proposes': [{ B: 0.9, A: 0.1 }] }
  written = { 'past-asks': [asks(FENCE)], 'past-takes': [takes('A')] }
  server = createServer((request, response) => {
    let body = ''
    request.on('data', (part) => { body += part }).on('end', () => {
      const { system, messages, thinking, max_tokens: tokens } = JSON.parse(body) as { system?: string; messages: Array<{ content: string }>; thinking?: { budget_tokens?: number }; max_tokens: number }, isWord = request.url === PATHS.word
      const said = system ?? messages[0]!.content, name = NAMES.find((one) => prompt(one) === said)!
      asked.push({ name, text: messages.at(-1)!.content, ...(!isWord && { tokens, thinks: thinking?.budget_tokens }) })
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

const texts = (name: string): string[] => asked.filter((one) => one.name === name).map(({ text }) => text)
const ORDER = ['past-who', 'past-waits', 'past-asks', ...thrice('past-takes'), 'think-proposes']

describe('what they typed', () => {
  it('is a decision: the question that was left to them, what they could have said, and what they took', async () => {
    expect(await reads()).toEqual([{
      id: pastId(TYPED, 0), t: TYPED.at, called: TYPED.at, agent: 's1', machine: 'm1', message: 0, question: FENCE.question, options: FENCE.options, facts: FENCE.facts, kind: 'design', spoken: '',
      call: 0, proposed: 1, pick: -1, why: '', by: 'm', words: TYPED.words, how: 'typed', imported: true,
    } satisfies Decision])
    expect(names()).toEqual(ORDER)
  })
  it('has its questions written by who is not shown the answer, and whether it waits at all told by the message alone', async () => {
    await reads()
    expect(texts('past-waits')).toEqual([`The agent wrote:\n| ${SAID}`])
    expect(texts('past-asks')).toEqual([`Project: garden\n\nBefore, they had written:\n| Get the fence ready\n\nThe agent wrote:\n| ${SAID}`])
    for (const { name, text } of asked) if (!['past-who', 'past-takes'].includes(name)) expect(text).not.toMatch(/blue please|next year/)
  })
  it('is thought about in these very words, with the room it needs', async () => {
    written['past-asks'] = [asks(FENCE, POSTS)]
    await reads()
    expect(texts('past-takes')).toEqual([
      ...thrice(`The end of the agent's message:\n| ${SAID}\n\nThe question it left: Paint the fence white or blue?\nOptions:\nA. Paint it blue\nB. Paint it white\nC. Wait with it\nThe agent leans to B.\n\nThe person wrote:\n| ${TYPED.words}`),
      ...thrice(`The end of the agent's message:\n| ${SAID}\n\nThe question it left: Order new posts now?\nOptions:\nA. Order them\nB. Wait for spring\nThe agent leans to none.\n\nThe person wrote:\n| ${TYPED.words}`),
    ])
    expect(asked.filter(({ tokens }) => tokens).map(({ name, tokens, thinks }) => [name, tokens, thinks])).toEqual([['past-asks', 1_100, undefined], ...[...ORDER, ...ORDER].filter((name) => name === 'past-takes').map((name) => [name, 3_000, 2_600])])
  })
  it('is shown the end of a long message, and the beginning of long words', async () => {
    await reads({ said: `${'a'.repeat(3_000)}${'b'.repeat(2_500)}`, words: `${'c'.repeat(900)}${'d'.repeat(900)}` })
    expect(texts('past-waits')[0]).toBe(`The agent wrote:\n| ${'b'.repeat(2_500)}`)
    expect(texts('past-takes')[0]).toMatch(/^The end of the agent's message:\n\| b{2500}\n[^]*\| c{900}$/)
  })
  it.each([
    ['a program wrote it', () => { words['past-who'] = [{ person: 0.4, program: 0.6 }] }, 'not theirs', 1],
    ['the agent goes on by itself', () => { words['past-waits'] = [{ waits: 0.4, goes: 0.6 }] }, 'leaves nothing to decide', 2],
    ['the message left nothing to them', () => { written['past-asks'] = [asks()] }, 'leaves nothing to decide', 3],
    ['there is one way alone', () => { written['past-asks'] = [asks({ ...FENCE, options: ['Paint it'] })] }, 'leaves nothing to decide', 3],
    ['there are more than five', () => { written['past-asks'] = [asks({ ...FENCE, options: ['1', '2', '3', '4', '5', '6'] })] }, 'leaves nothing to decide', 3],
    ['two ways are the same', () => { written['past-asks'] = [asks({ ...FENCE, options: ['Paint it', 'Paint it'] })] }, 'leaves nothing to decide', 3],
    ['the questions cannot be read', () => { written['past-asks'] = ['I cannot say.'] }, 'leaves nothing to decide', 3],
    ['they are no list of questions', () => { written['past-asks'] = [{ questions: [null, 'Blue?', { question: ' ' }] }] }, 'leaves nothing to decide', 3],
    ['their words say nothing about it', () => { written['past-takes'] = [takes('none')] }, 'settles nothing', 4],
    ['they only ask back', () => { written['past-takes'] = [takes('back')] }, 'settles nothing', 4],
    ['what they say cannot be read, twice', () => { written['past-takes'] = ['I cannot say.', takes('D')] }, 'settles nothing', 5],
  ])('is none where %s, and nothing more is asked', async (_, make, why, count) => {
    make()
    expect(await reads()).toBe(why)
    expect(asked).toHaveLength(count)
  })
  it.each([['with nothing of an agent before it', { said: '' }], ['of a command', { words: '/clear' }], ['of their shell', { words: '! git status' }]])('is none %s, and nothing is asked at all', async (_, more) => {
    expect(await reads(more)).toBe('nothing of an agent before it')
    expect(asked).toEqual([])
  })

  it('settles two questions of one message, one with an option and one in a way of their own', async () => {
    written['past-asks'] = [asks(FENCE, POSTS)]
    written['past-takes'] = [...thrice(takes('b')), takes('own')]
    words['think-proposes'] = [{ B: 0.9, A: 0.1 }, { 0: 0.9, A: 0.1 }]
    expect(await reads()).toEqual([
      expect.objectContaining({ id: pastId(TYPED, 0), question: FENCE.question, call: 1, proposed: 1 }),
      expect.objectContaining({ id: pastId(TYPED, 1), question: POSTS.question, call: null, proposed: -1, kind: 'order' }),
    ])
    expect(names()).toEqual(['past-who', 'past-waits', 'past-asks', ...thrice('past-takes'), ...thrice('past-takes'), 'think-proposes', 'think-proposes'])
  })
  it('keeps the place of a question behind one that it leaves open, which nobody is asked more about', async () => {
    written['past-asks'] = [asks({ ...FENCE, options: ['Paint it'] }, POSTS, FENCE)]
    written['past-takes'] = [takes('back'), takes('A')]
    expect(await reads()).toEqual([expect.objectContaining({ id: pastId(TYPED, 1), question: FENCE.question })])
    expect(texts('think-proposes')).toHaveLength(1)
  })
  it.each([['the second time', ['A', 'B'], 5], ['the third time', ['A', 'A', 'own'], 6], ['the third time, where nothing is settled then', ['own', 'own', 'none'], 6], ['the second time, where they ask back then', ['B', 'back'], 5]])('settles nothing where another thing comes out %s', async (_, its, count) => {
    written['past-takes'] = its.map(takes)
    expect(await reads()).toBe('settles nothing')
    expect(asked).toHaveLength(count)
  })
  it('settles four of them at most', async () => {
    written['past-asks'] = [asks(...Array.from({ length: 6 }, (_, n) => ({ ...FENCE, question: `Question ${n}?` })))]
    expect((await reads() as Decision[]).map(({ id, question }) => [id, question])).toEqual([0, 1, 2, 3].map((n) => [pastId(TYPED, n), `Question ${n}?`]))
  })
  it('is asked once more where it could not be read, and where it stays so the other question of that message is kept', async () => {
    written['past-asks'] = [asks(FENCE, POSTS)]
    written['past-takes'] = ['{"says": "blue', ...thrice(takes('A')), takes('B')]
    expect(await reads()).toMatchObject([{ question: FENCE.question, call: 0 }, { question: POSTS.question, call: 1 }])
    written['past-takes'] = ['{"says": "blue', takes('perhaps'), takes('B')]
    expect(await reads()).toMatchObject([{ id: pastId(TYPED, 1), question: POSTS.question, call: 1 }])
  })
  it('has what they pasted out of the message marked, and no line of their own', async () => {
    const words = 'I would paint it white, as the gate is white already. // no, blue\nBlue is here too.\nand paint it well, as the gate is not white at all'
    expect(await reads({ words })).toMatchObject([{ words: words.replace('\n', ' ').replace('\n', ' ') }])
    expect(texts('past-takes')[0]).toMatch(/\nThe person wrote:\n\| \(the agent's words\) I would paint it white, as the gate is white already\.\n\| no, blue\n\| Blue is here too\.\n\| and paint it well, as the gate is not white at all$/)
  })
  it('is told what the writer of the options took for the agent\'s own, and thinks where the word says another', async () => {
    words['think-proposes'] = [{ C: 0.9, B: 0.1 }]
    written['think-proposes'] = ['B', 'B']
    expect(await reads()).toMatchObject([{ proposed: 1 }])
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
  it.each([['the word', () => { words['past-waits'] = [500] }], ['the questions', () => { written['past-asks'] = [500] }], ['what they take', () => { written['past-takes'] = [500] }]])('says so where the model gives no answer to %s: it is read later', async (_, make) => {
    make()
    await expect(reads()).rejects.toBeInstanceOf(LookFailed)
  })
})

describe('a form of the agent\'s', () => {
  const form = { question: 'Which colour?', options: [{ label: 'White (Recommended)', description: 'As the gate is, and the door' }, { label: 'Blue', description: '' }] }
  it('is a decision as it is written down, and no model is asked', async () => {
    const [found] = await reads({ words: 'Blue', form }) as Decision[]
    expect(found).toMatchObject({ id: pastId({ ...TYPED, form }, 0), question: 'Which colour?', options: ['White', 'Blue'], facts: ['White: As the gate is, and the door'], kind: 'other', call: 1, proposed: 0, words: 'Blue' })
    expect(found).not.toHaveProperty('read')
    expect(await reads({ words: 'white (recommended)', form })).toMatchObject([{ call: 0 }])
    expect((await reads({ words: 'Blue', form: { question: 'Which?', options: [{ label: 'Red', description: '' }, { label: 'Blue', description: '' }] } }) as Decision[])[0]).not.toHaveProperty('proposed')
    expect(asked).toEqual([])
  })
  it.each([['the second one', 'B', 1], ['neither, leave it as it is', 'own', null]])('answered in other words is what these settle: %s', async (words, its, call) => {
    written['past-takes'] = [takes(its)]
    expect(await reads({ words, form })).toMatchObject([{ question: 'Which colour?', options: ['White', 'Blue'], facts: ['White: As the gate is, and the door'], kind: 'other', call, proposed: 0, words, how: 'typed' }])
    expect(asked.map(({ name, text }) => [name, text])).toEqual(thrice(['past-takes', `The end of the agent's message:\n| ${SAID}\n| \n| It asked: Which colour?\n| - White: As the gate is, and the door\n| - Blue\n\nThe question it left: Which colour?\nOptions:\nA. White\nB. Blue\nThe agent leans to A.\n\nThe person wrote:\n| ${words}`]))
  })
  it.each([['none'], ['back'], ['perhaps']])('that is not settled by them makes nothing: %s', async (its) => {
    written['past-takes'] = [takes(its)]
    expect(await reads({ words: 'how far are you?', form })).toBe('settles nothing')
  })
  it('has a line of its own that they pasted for what they take, and one of the message before it for the agent\'s', async () => {
    await reads({ words: 'White: As the gate is, and the door\nThe fence is sanded and dry.', form })
    expect(texts('past-takes')[0]).toMatch(/\| White: As the gate is, and the door\n\| \(the agent's words\) The fence is sanded and dry\.$/)
  })
  it('is read with no word of an agent before it as well', async () => {
    expect(await reads({ words: 'the first one', said: '', form })).toMatchObject([{ call: 0 }])
    expect(asked[0]!.text).toContain('The end of the agent\'s message:\n| It asked: Which colour?\n')
  })
  it.each([1, 9])('of %i options leaves nothing to decide', async (count) => {
    expect(await reads({ words: 'neither', form: { ...form, options: Array.from({ length: count }, (_, n) => ({ label: `Colour ${n}`, description: '' })) } })).toBe('leaves nothing to decide')
    expect(asked).toEqual([])
  })
})

describe('its id', () => {
  it('is the same on every computer, and another for each question and each thing that one form asked', () => {
    const form = (question: string): PastAnswer['form'] => ({ question, options: [] })
    expect(pastId(TYPED, 2)).toMatch(/^p3-[0-9a-f]{10}-2$/)
    expect(pastId({ ...TYPED }, 0)).toBe(pastId(TYPED, 0))
    expect(new Set([pastId(TYPED, 0), pastId(TYPED, 1), pastId({ ...TYPED, at: '2026-11-02T09:00:01.000Z' }, 0), pastId({ ...TYPED, form: form('Which?') }, 0), pastId({ ...TYPED, form: form('When?') }, 0)]).size).toBe(5)
  })
  it('says which answer it is of, and whether an older way of reading brought it in; what somebody wrote by hand is of none', () => {
    const mark = markOf(TYPED)
    expect([`p${mark}`, `p1-${mark}`, `p2-${mark}`, pastId(TYPED, 1), 'p001', 'd1-aaa'].map((id) => readFrom({ id }))).toEqual([{ mark, isOlder: true }, { mark, isOlder: true }, { mark, isOlder: true }, { mark, isOlder: false }, undefined, undefined])
  })
  // A Chief that is not updated yet, on another computer of theirs, takes back at its start what has an id like this and is not its own.
  it('is none that a Chief of before takes back', () => { expect(pastId(TYPED, 0)).not.toMatch(/^p(?:\d+-)?[0-9a-f]{10}$/) })
  it('is of this look back', () => { expect(LOOK).toBe('3') })
})
