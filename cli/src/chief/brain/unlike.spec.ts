import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, it } from 'vitest'
import type { Decision } from '../types.js'
import { asking } from './look.js'
import { areIts, firstSaid, mayBeSame, readUnlike, takenFor, topicAgain, type Words } from './unlike.js'

const now = Date.parse('2026-12-29T16:30:00Z')
const door = { id: 'd1', agent: 'van', question: 'Paint the front door green?', options: ['Yes, green', 'No, leave it'], spoken: 'The front door is bare. Paint it green?', topic: 'Front door colour', facts: [], how: 'said', call: 0, words: 'yes', called: '2026-12-29T15:00:00Z', t: '2026-12-29T14:50:00Z' } as unknown as Decision
const back = { question: 'Paint the back door green?', options: ['Yes, green', 'No, leave it'], spoken: 'The back door is bare. Paint it green?', topic: 'Back door colour', facts: [] }

it('finds the one it would be taken for, and none that is old, open, put off or about something else', () => {
  expect(takenFor(back, 'van', [door], now)).toMatchObject({ d: { id: 'd1' }, isOwn: true, isAlike: true })
  expect(takenFor(back, 'shelf', [door], now)).toMatchObject({ d: { id: 'd1' }, isOwn: false })
  expect(takenFor({ ...back, question: 'Order the oak tonight?', options: ['Yes, order it', 'No, wait'], spoken: 'The oak is in the shop. Order it tonight?', topic: 'Oak' }, 'van', [door], now)).toBeUndefined()
  for (const more of [{ how: undefined }, { how: 'later' as const }, { how: 'moved_on' as const }, { called: '2026-12-20T15:00:00Z' }]) expect(takenFor(back, 'van', [{ ...door, ...more }], now), JSON.stringify(more)).toBeUndefined()
  // Of two the likest, and of two as like the agent's own.
  expect(takenFor(back, 'van', [door, { ...door, id: 'd2', question: 'Paint the back wall?', spoken: 'Paint the back wall?', topic: 'Back wall', options: ['Yes', 'No'] }], now)?.d.id).toBe('d1')
  expect(takenFor(back, 'van', [{ ...door, id: 'd3', agent: 'shelf' }, door], now)?.d.id).toBe('d1')
  // Another number is another thing.
  expect(takenFor({ ...back, question: 'Send build 42?', options: ['Send 42', 'Not 42'], spoken: 'Build 42 is there. Send it?', topic: 'Build 42' }, 'van', [{ ...door, question: 'Send build 41?', options: ['Send 41', 'Not 41'], spoken: 'Build 41 is there. Send it?', topic: 'Build 41' }], now)).toBeUndefined()
})

it('keeps one from them only where their answer has reached that agent, is no "wait", and the two are alike', () => {
  const taken = { d: door, isOwn: true, isAlike: true }
  expect(mayBeSame(taken)).toBe(true)
  expect(mayBeSame({ ...taken, isOwn: false })).toBe(false)
  expect(mayBeSame({ ...taken, isAlike: false })).toBe(false)
  for (const words of ['not tonight', 'wait until tomorrow', 'later', 'mai đi', 'chưa đâu', 'để đó đã']) expect(mayBeSame({ ...taken, d: { ...door, words } }), words).toBe(false)
  // By a tap there are no words: the option is their answer.
  expect(mayBeSame({ ...taken, d: { ...door, words: '', options: ['Yes', 'Not yet'], call: 1 } })).toBe(false)
})

const good = { new: 'the back door', spoken: 'The back door is bare too. Green as well?', topic: 'Back door colour', what_for: 'It is the one to the yard.', yes: 0, no: 1 }
const read = (said: object, of: Partial<Decision> = {}) => readUnlike(JSON.stringify(said), back, { ...door, ...of }, 'The back door is bare.', 'en')
it('holds what a model says to what can be heard, and to what is known', () => {
  expect(read(good)).toEqual({ same: false, spoken: good.spoken, topic: 'Back door colour', fact: 'What is it for? It is the one to the yard.', yes: 0, no: 1, options: back.options })
  expect(read({ ...good, new: ' ' })).toEqual({ same: true })
  for (const [more, bad] of [
    [{ spoken: 'The back door.' }, /question/], [{ spoken: 'The front door is green now, as you said it should be. This one is about the back door, to the yard. Paint it green as well?' }, /letters long, 110/],
    [{ topic: 'Front door colour' }, /called as the other/], [{ topic: '' }, /called as the other/], [{ spoken: 'Cửa trước đã sơn xanh như đã nói. Cửa sau thì sao, xanh luôn nhé?' }, /other language/],
    [{ spoken: 'The front door is green. This is about the back door. Leave it?' }, /as they are/], [{ spoken: 'The front door took 7 days. This is about the back door. Green as well?' }, /says 7, which nothing says/],
  ] as const) expect(read({ ...good, ...more }), JSON.stringify(more)).toEqual({ bad: expect.stringMatching(bad) })
  expect(readUnlike('hm', back, door, '', 'en')).toEqual({ bad: 'it gave nothing that can be read' })
  expect(read({ spoken: good.spoken })).toEqual({ bad: 'it did not say what is new' })
})

it('tells of what they settled only where that changes this one', () => {
  for (const spoken of ['You chose green for the front door. This is the back door. Green as well?', 'The front door is green, as you said. This is about the back door. Green as well?', "You've settled the front door. The back door is bare. Green as well?"]) {
    expect(read({ ...good, spoken }), spoken).toEqual({ bad: expect.stringMatching(/changes nothing/) })
    expect(read({ ...good, spoken, changes: ' ' }), spoken).toEqual({ bad: expect.stringMatching(/changes nothing/) })
    expect(read({ ...good, spoken, changes: 'the same tin of paint is left' }), spoken).toMatchObject({ same: false, spoken })
  }
  const vi = { ...back, question: 'Sơn cửa sau màu xanh?', options: ['Ừ, xanh', 'Không'], spoken: 'Cửa sau còn trống. Sơn xanh nhé?' }
  for (const spoken of ['Cửa trước đã chốt màu xanh. Còn đây là cửa sau. Xanh luôn nhé?', 'Đã chọn xanh cho cửa trước. Còn đây là cửa sau. Xanh luôn nhé?']) expect(readUnlike(JSON.stringify({ ...good, topic: 'Màu cửa sau', spoken }), vi, door, '', 'vi'), spoken).toEqual({ bad: expect.stringMatching(/changes nothing/) })
})
it('what was said or given for this very one is no word of what they settled', () => {
  for (const spoken of ['The paint you took is for the back door. Green as well?', 'You said the back door is bare. Green as well?']) expect(read({ ...good, spoken }), spoken).toMatchObject({ same: false, spoken })
  const vi = { ...back, question: 'Sơn cửa sau màu xanh?', options: ['Ừ, xanh', 'Không'], spoken: 'Cửa sau còn trống. Sơn xanh nhé?' }, front = { ...door, question: 'Sơn cửa trước màu xanh?', options: ['Ừ, xanh', 'Không'], spoken: 'Cửa trước còn trống. Sơn xanh nhé?', topic: 'Cửa trước' }
  expect(readUnlike(JSON.stringify({ ...good, topic: 'Màu cửa sau', spoken: 'Thợ đã đưa sơn cho cửa sau. Xanh luôn nhé?' }), vi, front, '', 'vi')).toMatchObject({ same: false })
  expect(readUnlike(JSON.stringify({ ...good, topic: 'Màu cửa sau', spoken: 'Đã chọn xanh cho cửa trước. Còn đây là cửa sau. Xanh luôn nhé?' }), vi, front, '', 'vi')).toEqual({ bad: expect.stringMatching(/changes nothing/) })
})
it('keeps a choice of two a choice: a yes to one of them says nothing of the other', () => {
  const badge = { question: 'Harbour badge: heron or gull?', options: ['Heron', 'Gull'], spoken: 'Harbour badge: heron or gull?', topic: 'Harbour badge bird', facts: [] }
  const say = (spoken: string) => readUnlike(JSON.stringify({ ...good, spoken, topic: 'Harbour badge', yes: 0, no: 1 }), badge, door, '', 'en')
  expect(say('This is the harbour badge. Heron on it?')).toEqual({ bad: expect.stringMatching(/one of two ways/) })
  expect(say('This is the harbour badge. Heron, or gull?')).toMatchObject({ same: false, spoken: 'This is the harbour badge. Heron, or gull?' })
})

it('may say when that was, and that this is a second one', () => {
  const at = new Date(2026, 11, 29, 15, 20).toISOString()
  for (const when of ['at three', 'at twenty past three', 'just before four']) {
    const spoken = `The front door was done ${when}. This is a second one, at the back. Green too?`
    expect(read({ ...good, spoken }, { called: at }), when).toMatchObject({ same: false, spoken })
  }
  expect(read({ ...good, spoken: 'The front door was done at nine. This is a second one, at the back. Green too?' }, { called: at })).toEqual({ bad: 'it says nine, which nothing says' })
  // It is in the message.
  expect(readUnlike(JSON.stringify({ ...good, spoken: 'The front door is green. The painter comes for the back door at nine. Green as well?' }), back, door, 'The painter is here at 9:00 for the back door.', 'en')).toMatchObject({ same: false })
  const vi = { ...good, topic: 'Màu cửa sau' }, its = { ...back, question: 'Sơn cửa sau màu xanh?', options: ['Ừ, xanh', 'Không'], spoken: 'Cửa sau còn trống. Sơn xanh nhé?' }
  const inVi = (when: string) => readUnlike(JSON.stringify({ ...vi, spoken: `Cửa trước sơn xanh lúc ${when} giờ rồi. Còn đây là cửa sau. Xanh luôn nhé?` }), its, { ...door, called: at }, '', 'vi')
  expect([inVi('ba'), inVi('chín')]).toEqual([expect.objectContaining({ same: false }), { bad: 'it says chín giờ, which nothing says' }])
})

it('leaves out what it is for where that is made up, and is called without a comma, as it is said too', () => {
  expect(read({ ...good, what_for: 'It keeps 12 cats in.' })).not.toHaveProperty('fact')
  expect(read({ ...good, topic: 'Second door, at the back' })).toMatchObject({ topic: 'Second door at the back' })
})

it('goes only with the options it was made for: of others a yes could be the opposite', () => {
  const words = read(good) as Words
  expect(areIts(words, ['yes, green', 'No, leave it.'])).toBe(true)
  for (const options of [['No, leave it', 'Yes, green'], ['Yes, green'], ['Yes, green', 'No, white']]) expect(areIts(words, options), options.join()).toBe(false)
})

it('says by itself no more than is known', () => {
  expect(firstSaid('Paint it?', 'Van', false)).toBeUndefined()
  expect(firstSaid('Paint it?', 'Van', true)).toBe('You settled this, and Van asks again.')
  expect(firstSaid('Sơn xanh luôn nhé?', 'Van', true)).toBe('Việc này đã quyết rồi, mà Van hỏi lại.')
  expect([topicAgain('Front door colour', door), topicAgain('Back door colour', door), topicAgain(undefined, door)]).toEqual(['Front door colour again', 'Back door colour', undefined])
})

it('is asked with no thinking before it: with it one in eleven came to nothing, and the question waited seconds to open', async () => {
  let asked: { thinking?: { type: string }; max_tokens?: number } = {}
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', (part) => { body += part }).on('end', () => { asked = JSON.parse(body) as typeof asked; response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ content: [{ type: 'text', text: '{"new":""}' }] })) })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  try {
    await asking({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, model: 'm', key: async () => 'k' }).unlike('a', new AbortController().signal)
    expect(asked).toMatchObject({ thinking: { type: 'disabled' }, max_tokens: 500 })
  } finally { server.closeAllConnections(); server.close() }
})
