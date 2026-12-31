import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Decision } from '../types.js'
import { prompt } from '../brain/prompts.js'
import { holdLooks, type LookAccess } from '../brain/reason.js'
import { beside, known, nearest, OWN_WAY, pickBeside, put } from './recall.js'

/** Made by devices/harness-pro/training/test_recall.py, which says how: what was measured there is what is asked here. */
const same = JSON.parse(readFileSync(new URL('./testing/recall.json', import.meta.url), 'utf8')) as {
  zone: string
  decisions: Decision[]
  asked: Array<{ id: string; like?: string; beside: number; messages: [{ content: string }, { content: string }] }>
}
const all = same.decisions
const named = (id: string): Decision => all.find((d) => d.id === id)!
const waiting = (d: Decision): Decision => {
  const { call: _call, words: _words, how: _how, called: _called, sent: _sent, outcome: _outcome, ...open } = d
  return open
}

describe('what was measured', () => {
  it.each(same.asked)('is asked here word for word: $id, $beside beside it', ({ id, like, beside: count, messages: [system, user] }) => {
    const asked = { ...waiting(named(id)), ...(like && (({ kind, question, options, facts }) => ({ kind, question, options, facts }))(named(like))) }
    const before = beside(asked, all, [], same.zone)
    expect(before.count).toBe(count)
    expect(put(asked, before.text, same.zone)).toBe(user.content)
    expect(prompt('think-pick')).toBe(system.content)
  })
})

describe('the past calls beside a question', () => {
  const last = waiting(all.at(-1)!)

  it('are none that only handed over a password: no model reads that, and none learns from it', () => {
    const its: Decision = { ...known(last, all)[0]!, question: 'What is the password?', call: null, words: 'sunflower', reason: undefined, how: 'typed' }
    expect(known(last, [its])).toEqual([])
    expect(known(last, [{ ...its, words: 'keep the one we have, and tell nobody' }])).toHaveLength(1)
    expect(known(last, [{ ...its, call: 0, words: its.options[0] }])).toHaveLength(1)
  })
  it('are those they had answered with an option when it was opened', () => {
    const past = known(last, all)
    expect(past.length).toBeGreaterThan(30)
    expect(past.every((d) => Date.parse(d.called ?? d.t) < Date.parse(last.t))).toBe(true)
    expect(past.some((d) => d.id === last.id || d.how === 'later' || d.how === 'moved_on' || d.call === undefined)).toBe(false)
    // One put off or left behind is no answer, whatever else is on it.
    for (const how of ['later', 'moved_on', 'auto'] as const) expect(known(last, [{ ...past[0], how }])).toEqual([])
    // Its own answer is no past call, also once it is there.
    expect(known(last, [...all, { ...last, call: 0, how: 'said', called: last.t }])).toEqual(past)
  })

  it('are one where Chief opened what was read out of their typing too, whichever came first: its own', () => {
    const its: Decision = { ...known(last, all)[0]!, imported: undefined, agent: 'a1', message: 7 }, read: Decision = { ...its, id: 'p2-0123456789', imported: true }
    const ids = (...some: Decision[]): string[] => known(last, some).map(({ id }) => id)
    expect(ids(read, its)).toEqual([its.id])
    expect(ids(its, { ...read, called: new Date(Date.parse(its.called ?? its.t) - 60_000).toISOString() })).toEqual([its.id])
    expect(ids({ ...its, agent: 'a2', message: 3, also: [{ agent: 'a1', message: 7 }] } as Decision, read)).toEqual([its.id])
    // Of another message, or one from an old session, which has no number.
    expect(ids(its, { ...read, message: 8, words: 'another' })).toHaveLength(2)
    expect(ids({ ...its, message: 0 }, { ...read, message: 0 })).toHaveLength(2)
    // The agent had written on: by the words, where both are of one half hour.
    const later = (minutes: number, more: Partial<Decision> = {}): Decision => ({ ...read, message: 5, words: 'YES, please!', called: new Date(Date.parse(its.called ?? its.t) - minutes * 60_000).toISOString(), ...more }), said = { ...its, words: 'Yes, please.' }
    expect(ids(said, later(5))).toEqual([its.id])
    expect(ids(said, later(29))).toEqual([its.id])
    expect(ids(said, later(24 * 60))).toHaveLength(2)
    expect(ids(said, later(5, { agent: 'a3' }))).toHaveLength(2)
    expect(ids(said, later(5, { words: 'No.' }))).toHaveLength(2)
    expect(ids({ ...said, words: undefined }, later(5, { words: '!' }))).toHaveLength(2)
    // One that they did not answer takes no other's place.
    expect(ids({ ...its, how: 'moved_on', call: undefined }, read)).toEqual([read.id])
  })
  it('are those as well that they answered in a way of their own, once it is known that it was none of the options', () => {
    const its = { ...known(last, all)[0]!, call: null, words: 'neither, sell it' }
    for (const how of ['said', 'typed'] as const) expect(known(last, [{ ...its, how }])).toHaveLength(1)
    // Nobody has said yet which it was, there are no words of theirs, or it is no answer.
    const { call: _, ...open } = its
    for (const one of [open, { ...its, words: '' }, { ...its, words: ' ' }, { ...its, words: undefined }, { ...its, how: undefined }, { ...its, how: 'later' as const }, { ...its, how: 'moved_on' as const }, { ...its, how: 'auto' as const }]) expect(known(last, [one])).toEqual([])
  })
  it.each([[1, 0], [2, 1], [25, 1], [26, 0]])('have two options to 25, as ours is one more: of %i there are %i', (count, there) => {
    const options = Array.from({ length: count }, (_, n) => `Colour ${n}`), its = { ...known(last, all)[0]!, options }
    expect(known(last, [{ ...its, call: 0 }])).toHaveLength(there)
    expect(known(last, [{ ...its, call: null, words: 'neither', how: 'typed' }])).toHaveLength(there)
  })
  it('say so where it was a way of their own, with their words behind it', () => {
    const one: Decision = { ...known(last, all)[0]!, options: ['Oak', 'Pine'], call: null, words: 'neither, sell it', reason: undefined, how: 'typed' }
    expect(beside(last, [one], []).text).toContain(` They took: ${OWN_WAY}. "neither, sell it"\n`)
    expect(beside(last, [{ ...one, call: 1 }], []).text).toContain(' They took: Pine. "neither, sell it"\n')
  })
  it('stand before a question that has ours behind its options, or where an order puts it', () => {
    const its = { ...last, options: ['Oak', 'Pine'] }, laid = (order?: number[]): string => put(its, '', undefined, order).split('Options:\n')[1]!
    expect(OWN_WAY).toBe('None of these: something of their own')
    expect(laid()).toBe(`A. Oak\nB. Pine\nC. ${OWN_WAY}`)
    expect(laid([1, 2, 0])).toBe(`A. Pine\nB. ${OWN_WAY}\nC. Oak`)
    expect(laid([0, 1])).toBe('A. Oak\nB. Pine')
    expect(its.options).toEqual(['Oak', 'Pine'])
  })

  it('are found by words that are looked for once in each, and anew where it changed or the person is somewhere else', () => {
    const own = all.map((d) => ({ ...d })), past = known(last, own), clock = vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts')
    const read = (run: () => unknown): number => { clock.mockClear(); run(); return clock.mock.calls.length }
    try {
      expect(read(() => nearest(last, past, 'Asia/Tokyo'))).toBeGreaterThan(past.length)
      const again = read(() => nearest(last, past, 'Asia/Tokyo'))
      expect(again).toBeLessThan(40)
      expect(read(() => nearest(last, past, 'Europe/Paris'))).toBeGreaterThan(past.length)
      const next = [{ ...past[0]!, kind: last.kind, question: last.question, options: last.options, facts: last.facts }, ...past.slice(1)]
      expect(nearest(last, next, 'Europe/Paris').at(-1)).toBe(next[0])
    } finally { clock.mockRestore() }
  })
  it('have behind them what they wrote last to their agents, before the question itself', () => {
    const opened = Date.parse(last.t), at = (minutes: number): string => new Date(opened - minutes * 60_000).toISOString()
    const one: Decision = { ...known(last, all)[0]!, question: 'Which wood?', options: ['Oak', 'Pine'], proposed: 1, call: 0, words: 'oak', reason: undefined, called: at(5) }
    const wrote = [{ at: at(9), to: 'garden', text: 'no release yet,\n we test it first' }, { at: at(2), to: 'g'.repeat(40), text: 'w'.repeat(300) }, { at: at(0), to: 'garden', text: 'in the same moment' }, { at: at(-1), to: 'garden', text: 'after it' }]
    expect(beside(last, [one], wrote)).toEqual({ count: 1, text: 'What they chose before:\n\n- Which wood? Proposed: Pine. They took: Oak. "oak"\n\nWhat they decided last, the newest last:\n\n- Which wood? Proposed: Pine. They took: Oak. "oak"\n\n'
      + `What they wrote last to their agents, the newest last:\n\n- To garden: "no release yet, we test it first"\n- To ${'g'.repeat(29)}…: "${'w'.repeat(199)}…"\n\nWhat they are asked now:\n\n` })
    expect(beside(last, [{ ...one, called: at(9_000) }], wrote.slice(0, 1)).text).toMatch(/"oak"\n\nWhat they wrote last to their agents, the newest last:\n\n- To garden/)
    // Without past decisions nothing stands in front, and no heading where nothing was written before it.
    expect(beside(last, [], wrote)).toEqual({ text: '', count: 0 })
    expect(beside(last, [one], wrote.slice(2)).text).toBe(beside(last, [one], []).text)
  })
  it('take no more room than they may', () => {
    const long = all.map((d) => ({ ...d, facts: Array.from({ length: 5 }, () => 'long '.repeat(60)), words: 'and long '.repeat(60) }))
    const past = nearest(last, known(last, long))
    expect(past.length).toBeGreaterThan(3)
    expect(beside(last, long, []).text.split('\n\nWhat they')[0]!.length).toBeLessThan(3_600 + 30)
  })
  it('are a line each, and the last five of the same six hours stand behind them too, each counted once', () => {
    const opened = Date.parse(last.t), one: Decision = { ...known(last, all)[0]!, kind: last.kind, options: ['Oak', 'Pine'], proposed: 1, call: 1, words: 'fine', reason: undefined, how: 'said' }
    const at = (id: string, minutes: number, more: Partial<Decision> = {}): Decision => ({ ...one, id, question: `Which wood for ${id}?`, called: new Date(opened - minutes * 60_000).toISOString(), ...more })
    const text = (some: Decision[]): string => beside(last, some, []).text
    expect(beside(last, [], [])).toEqual({ text: '', count: 0 })
    expect(put(last, '')).toMatch(/^Kind: /)
    // One of long ago, one in the very minute that it was opened, and one after.
    expect(beside(last, [at('a', 9_000), at('late', -1), at('now', 0)], [])).toEqual({ text: 'What they chose before:\n\n- Which wood for a? Proposed: Pine. They took: as proposed. "fine"\n\nWhat they are asked now:\n\n', count: 1 })
    const both = text([at('old', 361, { call: 0 }), at('six', 360, { proposed: undefined, words: undefined }), at('new', 1, { proposed: -1, words: 'no,  the\nother', reason: 'cheaper' })])
    expect(both.split('What they decided last, the newest last:\n\n')[1]).toBe('- Which wood for six? They took: Pine.\n- Which wood for new? They took: Pine. "no, the other; cheaper"\n\nWhat they are asked now:\n\n')
    expect(both.split('What they decided last')[0]).toContain('- Which wood for old? Proposed: Pine. They took: Oak. "fine"\n')
    expect(beside(last, ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id, n) => at(id, 60 - n)), [])).toMatchObject({ count: 7, text: expect.stringMatching(/newest last:\n\n- Which wood for c\?.*\n.* d\?.*\n.* e\?.*\n.* f\?.*\n.* g\?.*\n\nWhat they are asked now/) })
    // What is cut is masked first, and its parts are as short as they may be.
    const long = text([at('x', 1, { question: 'q'.repeat(200), options: ['a'.repeat(100), 'b'.repeat(100)], call: 0, words: 'w'.repeat(400) })])
    expect(long.split('\n')[2]).toBe(`- ${'q'.repeat(159)}… Proposed: ${'b'.repeat(79)}…. They took: ${'a'.repeat(79)}…. "${'w'.repeat(119)}…"`)
  })
})

describe('a pick with past calls beside it', () => {
  let server: Server
  let access: LookAccess
  let asked: Array<{ path: string; system: string; text: string }>
  /** What it finds likely, of the letters as they stand there: by the option each has. A status is no answer. */
  let likes: (options: Record<string, string>) => Record<string, number> | number
  /** And what it writes when it is asked why. */
  let why: string | number
  const open = { ...waiting(all.at(-1)!), options: ['Release it', 'Hold it'], pick: 0, why: 'All checks pass.' }

  beforeEach(async () => {
    asked = []
    likes = (options) => Object.fromEntries(Object.entries(options).map(([letter, option]) => [letter, option === 'Hold it' ? 0.7 : 0.3]))
    why = 'It is late on a Friday.\nAnd more.'
    server = createServer((request, response) => {
      let body = ''
      request.on('data', (part) => { body += part }).on('end', () => {
        const { system, messages } = JSON.parse(body) as { system?: string; messages: Array<{ content: string }> }, isWord = request.url!.endsWith('/chat/completions'), text = messages.at(-1)!.content
        asked.push({ path: request.url!, system: system ?? messages[0]!.content, text })
        const next = isWord ? likes(Object.fromEntries([...text.split('What they are asked now:')[1]!.split('Options:\n')[1]!.matchAll(/^([A-Z])\. (.*)$/gmu)].map(([, letter, option]) => [letter!, option!]))) : why
        if (typeof next === 'number') return response.writeHead(next, { 'content-type': 'application/json' }).end('{}')
        response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(typeof next === 'string' ? { content: [{ type: 'text', text: next }] }
          : { choices: [{ logprobs: { content: [{ top_logprobs: Object.entries(next).map(([token, chance]) => ({ token, logprob: Math.log(chance) })) }] } }] }))
      })
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    access = { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, model: 'm', key: async () => 'k' }
  })
  afterEach(async () => {
    server.closeAllConnections()
    await new Promise((done) => server.close(done))
  })
  const words = () => asked.filter(({ path }) => path.endsWith('/chat/completions'))

  it('is asked with what they wrote last as well, and its why without', async () => {
    const found = (await pickBeside(open, all, [{ at: new Date(Date.parse(open.t) - 60_000).toISOString(), to: 'garden', text: 'we test it first' }], access))!
    expect(asked).toHaveLength(3)
    for (const { text } of asked) expect(text).toContain('- To garden: "we test it first"\n\nWhat they are asked now:')
    await found.why()
    expect(asked.at(-1)!.text).not.toContain('we test it first')
  })
  it('is the likeliest over every order of the options, one word each, and has the look\'s reason where it is the same', async () => {
    likes = (options) => Object.fromEntries(Object.entries(options).map(([letter, option]) => [letter, option === 'Release it' ? 0.8 : 0.2]))
    expect(await pickBeside(open, all, [], access)).toEqual({ pick: 0, beside: beside(open, all, []).count, isOther: false, why: expect.any(Function) })
    expect(asked).toHaveLength(3)
    expect(new Set(asked.map(({ text }) => text.split('Options:\n').at(-1)))).toEqual(new Set([`A. Release it\nB. Hold it\nC. ${OWN_WAY}`, `A. Hold it\nB. ${OWN_WAY}\nC. Release it`, `A. ${OWN_WAY}\nB. Release it\nC. Hold it`]))
    for (const { system, text } of asked) { expect(system).toBe(prompt('think-pick')); expect(text.startsWith(beside(open, all, []).text)).toBe(true); expect(text).toContain(' They took: ') }
    expect(await (await pickBeside(open, all, [], access))!.why()).toBe('All checks pass.')
  })
  // A model of theirs gives one letter, no odds: the same letter in each order is a letter it likes for its place, and no pick (part 9).
  it('is none where the options come out even, as a model of theirs that names the same letter in each order', async () => {
    why = 'A'
    expect(await pickBeside(open, all, [], { ...access, isTheirs: true })).toBeUndefined()
    expect(asked.map(({ path }) => path)).toEqual(['/v1/messages', '/v1/messages', '/v1/messages'])
  })
  it('is none that it likes for its place', async () => {
    likes = (options) => Object.fromEntries(Object.entries(options).map(([letter, option]) => [letter, (letter === 'A' ? 0.6 : 0.2) + (option === 'Hold it' ? 0.05 : 0)]))
    expect((await pickBeside(open, all, [], access))!.pick).toBe(1)
  })
  it('is never a way of their own, also where that is the likeliest: then the likeliest of the others, and none where these are even', async () => {
    likes = (options) => Object.fromEntries(Object.entries(options).map(([letter, option]) => [letter, option === OWN_WAY ? 0.8 : option === 'Hold it' ? 0.15 : 0.05]))
    expect(await pickBeside(open, all, [], access)).toMatchObject({ pick: 1, isOther: true })
    likes = (options) => Object.fromEntries(Object.entries(options).map(([letter, option]) => [letter, option === OWN_WAY ? 0.8 : 0.1]))
    expect(await pickBeside(open, all, [], access)).toBeUndefined()
  })
  it('is none for more than 25 options, and nothing is asked', async () => {
    expect(await pickBeside({ ...open, options: Array.from({ length: 26 }, (_, n) => `Colour ${n}`) }, all, [], access)).toBeUndefined()
    expect(asked).toHaveLength(0)
  })
  it('has a reason of its own when it is another, asked for once the pick is there, from a call that is shown no past call', async () => {
    const found = (await pickBeside(open, all, [], access))!
    expect([found.pick, asked.length]).toEqual([1, 3])
    expect(await found.why()).toBe('It is late on a Friday.')
    const { path, system, text } = asked[3]!
    expect([path, system]).toEqual(['/v1/messages', prompt('think-why')])
    expect(text).toContain('Options:\nA. Release it\nB. Hold it\n\nYou would take: B. Hold it')
    expect(text).not.toContain(OWN_WAY)
    expect(text).not.toMatch(/They took|chose before|decided last/)
    for (const d of all) if (d.words) expect(text).not.toContain(d.words)
  })
  it('and has it while they talk, as they may ask why there and then', async () => {
    const release = holdLooks(true)
    try {
      const found = (await pickBeside(open, all, [], access))!
      expect(await Promise.race([found.why(), new Promise((done) => setTimeout(done, 2_000, 'held'))])).toBe('It is late on a Friday.')
    } finally { release() }
  })
  it('and none where that gives none: the pick stands all the same', async () => {
    why = 500
    const found = (await pickBeside(open, all, [], access))!
    expect([found.pick, await found.why()]).toEqual([1, ''])
  })
  it('leaves the look\'s alone with no past call, and where an order has no answer or no letter', async () => {
    expect(await pickBeside(open, [], [], access)).toBeUndefined()
    expect(asked).toHaveLength(0)
    likes = () => 500
    expect(await pickBeside(open, all, [], access)).toBeUndefined()
    likes = () => ({ The: 0.9 })
    expect(await pickBeside(open, all, [], access)).toBeUndefined()
    let n = 0
    likes = (options) => (n++ ? 500 : Object.fromEntries(Object.keys(options).map((letter) => [letter, 0.5])))
    expect(await pickBeside(open, all, [], access)).toBeUndefined()
  })
  it('stops when it is told to', async () => {
    const stop = new AbortController()
    stop.abort()
    expect(await pickBeside(open, all, [], access, { signal: stop.signal })).toBeUndefined()
    expect(words()).toHaveLength(0)
  })
})
