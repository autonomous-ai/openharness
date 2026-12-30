import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Decision, PastAnswer } from '../types.js'
import { prompt } from '../brain/prompts.js'
import { holdLooks, LookFailed, type LookAccess } from '../brain/reason.js'
import { isOlder, PASS, pastId, read } from './read.js'

/** What stood there, and what somebody who does not exist typed to it. */
const SAID = 'The fence is sanded and dry. I would paint it white, as the gate is white already. Blue is here too. Shall I begin with white?'
const TYPED: PastAnswer = { agent: 's1', machine: 'm1', project: 'garden', at: '2026-11-02T09:00:00.000Z', said: SAID, began: 'Get the fence ready', words: 'blue please, the gate goes next year' }
const ASKED = { question: 'Paint the fence white or blue?', options: ['Paint it blue', 'Paint it white', 'Wait with it'], agent: 1, facts: ['The gate is white'], kind: 'design' }
type Word = Record<string, number> | number
const PATHS = { word: '/v1/chat/completions', written: '/v1/messages' }

let server: Server, access: LookAccess, asked: Array<{ name: string; text: string; thinks: boolean }>
/** What it answers to each prompt, the next first; the last one stays. */
let words: Record<string, Word[]>, written: Record<string, Array<object | string | number>>
const NAMES = ['past-who', 'past-settles', 'past-ask', 'past-which', 'past-so', 'past-again', 'think-proposes']
beforeEach(async () => {
  asked = []
  words = { 'past-who': [{ person: 0.9, program: 0.1 }], 'past-settles': [{ decides: 0.8, other: 0.2 }], 'past-which': [{ A: 0.95, B: 0.03, 0: 0.02 }], 'past-so': [{ yes: 0.97, no: 0.03 }], 'think-proposes': [{ B: 0.9, A: 0.1 }] }
  written = { 'past-ask': [ASKED] }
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
    ['they took none of it', () => { words['past-which'] = [{ 0: 0.9, A: 0.1 }] }, 'takes none of the options', 4],
  ])('is none where %s, and nothing more is asked', async (_, make, why, count) => {
    make()
    expect(await reads()).toBe(why)
    expect(asked).toHaveLength(count)
  })
  it.each([['with nothing of an agent before it', { said: '' }], ['of a command', { words: '/clear' }], ['of their shell', { words: '! git status' }]])('is none %s, and nothing is asked at all', async (_, more) => {
    expect(await reads(more)).toBe('nothing of an agent before it')
    expect(asked).toEqual([])
  })

  describe('where one word is not sure what they took', () => {
    const unsure = (): void => { words['past-which'] = [{ A: 0.5, B: 0.45, 0: 0.05 }] }
    it('is read twice with thought, the options in opposite orders, and what both say counts', async () => {
      unsure()
      // Paint it blue is A as they stand, and C the other way round.
      written['past-again'] = [{ option: 'A', sure: 90 }, { option: 'c', sure: 85 }]
      expect(await reads()).toMatchObject({ call: 0, read: expect.closeTo(0.97, 2) })
      expect(names()).toEqual(['past-who', 'past-settles', 'past-ask', 'past-which', 'past-again', 'past-again', 'past-so', 'think-proposes'])
      expect(asked.filter(({ name }) => name === 'past-again').map(({ text, thinks }) => [thinks, text.match(/^[A-C]\. .*$/gm)])).toEqual([[true, ['A. Paint it blue', 'B. Paint it white', 'C. Wait with it']], [true, ['A. Wait with it', 'B. Paint it white', 'C. Paint it blue']]])
    })
    it.each([
      ['they differ', [{ option: 'A', sure: 90 }, { option: 'A', sure: 90 }]], ['it is none of them', [{ option: 'none', sure: 95 }]], ['it is not sure of it', [{ option: 'A', sure: 40 }]],
      ['one cannot be read', [{ option: 'A', sure: 90 }, 'Blue, I think.']], ['it names one that is not there', [{ option: 'F', sure: 90 }]],
    ])('is none where %s', async (_, thoughts) => {
      unsure()
      written['past-again'] = thoughts
      expect(await reads()).toBe('not sure what it takes')
    })
    it('and also where it is sure, but their words do not say so', async () => {
      words['past-so'] = [{ yes: 0.4, no: 0.6 }, { yes: 0.88, no: 0.12 }]
      written['past-again'] = [{ option: 'B', sure: 90 }, { option: 'B', sure: 90 }]
      expect(await reads()).toMatchObject({ call: 1, read: expect.closeTo(0.88, 2) })
      words['past-so'] = [{ yes: 0.4, no: 0.6 }]
      expect(await reads()).toBe('not sure what it takes')
    })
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
  it('that they answered in other words is none', async () => {
    expect(await reads({ words: 'neither, leave it as it is', form })).toBe('a form, answered in other words')
  })
})

describe('its id', () => {
  it('is the same on every computer, and another for each thing that one form asked', () => {
    const form = (question: string): PastAnswer['form'] => ({ question, options: [] })
    expect(pastId(TYPED)).toMatch(new RegExp(`^p${PASS}-[0-9a-f]{10}$`))
    expect(pastId({ ...TYPED })).toBe(pastId(TYPED))
    expect(new Set([pastId(TYPED), pastId({ ...TYPED, at: '2026-11-02T09:00:01.000Z' }), pastId({ ...TYPED, form: form('Which?') }), pastId({ ...TYPED, form: form('When?') })]).size).toBe(4)
  })
  it('says which way of reading brought it in, and what somebody wrote by hand is of none', () => {
    expect(['p0123456789', pastId(TYPED, PASS - 1), pastId(TYPED), 'p001', 'd1-aaa'].map((id) => isOlder({ id }))).toEqual([true, true, false, false, false])
  })
})
