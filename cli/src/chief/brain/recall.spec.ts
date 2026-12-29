import { readFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Decision } from '../types.js'
import { prompt } from './prompts.js'
import type { LookAccess } from './reason.js'
import { known, nearest, optionIn, pickBeside, put } from './recall.js'

/** Made by devices/harness-pro/training/test_recall.py, which says how: what was measured there is what is asked here. */
const same = JSON.parse(readFileSync(new URL('./testing/recall.json', import.meta.url), 'utf8')) as {
  zone: string
  decisions: Decision[]
  asked: Array<{ id: string; like?: string; letters?: number; beside: number; messages: [{ content: string }, { content: string }] }>
}
const all = same.decisions
const named = (id: string): Decision => all.find((d) => d.id === id)!
const waiting = (d: Decision): Decision => {
  const { call: _call, words: _words, how: _how, called: _called, sent: _sent, outcome: _outcome, ...open } = d
  return open
}

describe('what was measured', () => {
  it.each(same.asked)('is asked here word for word: $id, $beside beside it', ({ id, like, letters, beside, messages: [system, user] }) => {
    const asked = { ...waiting(named(id)), ...(like && (({ kind, question, options, facts }) => ({ kind, question, options, facts }))(named(like))) }
    const past = nearest(asked, known(asked, all), same.zone, letters)
    expect(past).toHaveLength(beside)
    expect(put(asked, past, same.zone)).toBe(user.content)
    expect(prompt('think-pick')).toBe(system.content)
  })
})

describe('the past calls beside a question', () => {
  const last = waiting(all.at(-1)!)

  it('are those they had answered with an option when it was opened', () => {
    const past = known(last, all)
    expect(past.length).toBeGreaterThan(30)
    expect(past.every((d) => Date.parse(d.called ?? d.t) < Date.parse(last.t))).toBe(true)
    expect(past.some((d) => d.id === last.id || d.how === 'later' || d.how === 'moved_on' || d.call == null)).toBe(false)
    // One put off or left behind is no answer, whatever else is on it.
    for (const how of ['later', 'moved_on'] as const) expect(known(last, [{ ...past[0], how }])).toEqual([])
    // Its own answer is no past call, also once it is there.
    expect(known(last, [...all, { ...last, call: 0, how: 'said', called: last.t }])).toEqual(past)
  })

  it('take no more room than they may', () => {
    const long = all.map((d) => ({ ...d, facts: Array.from({ length: 5 }, () => 'long '.repeat(60)), words: 'and long '.repeat(60) }))
    const past = nearest(last, known(last, long))
    expect(past.length).toBeGreaterThan(3)
    expect(put(last, past).length - put(last, []).length).toBeLessThan(10_100)
  })
})

it.each([['B', 1], [' **B**\n', 1], ['Answer: B', 1], ['They would choose option C.', 2], ['A person like this waits', undefined], ['D', undefined], ['', undefined], ['Yes', undefined]])('reads %j as an option, or as none', (text, option) => {
  expect(optionIn(text, 3)).toBe(option)
})

describe('a pick with past calls beside it', () => {
  let server: Server
  let access: LookAccess
  let asked: Array<{ system: string; text: string }>
  /** What the model says next: a text, or a status that is no answer. */
  let says: Array<string | number>
  const open = { ...waiting(all.at(-1)!), options: ['Release it', 'Hold it'], pick: 0, why: 'All checks pass.' }

  beforeEach(async () => {
    asked = []
    says = []
    server = createServer((request, response) => {
      let body = ''
      request.on('data', (part) => { body += part }).on('end', () => {
        const { system, messages } = JSON.parse(body) as { system: string; messages: Array<{ content: string }> }
        asked.push({ system, text: messages[0].content })
        const next = says.shift() ?? 500
        response.writeHead(typeof next === 'number' ? next : 200, { 'content-type': 'application/json' }).end(JSON.stringify({ content: [{ type: 'text', text: next }] }))
      })
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    access = { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, model: 'm', key: async () => 'k' }
  })
  afterEach(async () => {
    server.closeAllConnections()
    await new Promise((done) => server.close(done))
  })

  it('is what most of three thoughts say, and keeps the reason of the look when it is the same', async () => {
    says = ['A', 'B', 'A']
    expect(await pickBeside(open, all, access)).toEqual({ pick: 0, why: 'All checks pass.', beside: 16 })
    expect(asked).toHaveLength(3)
    expect(asked.every(({ text }) => text.includes('They chose: '))).toBe(true)
  })

  it('asks for no third thought when two agree', async () => {
    says = ['A', 'A']
    expect(await pickBeside(open, all, access)).toEqual({ pick: 0, why: 'All checks pass.', beside: 16 })
    expect(asked).toHaveLength(2)
    // One without an answer agrees with nobody, nor do two.
    says = ['A', 'no idea', 'A']
    expect((await pickBeside(open, all, access))?.pick).toBe(0)
    says = ['no idea', 'no idea', 'A']
    expect((await pickBeside(open, all, access))?.pick).toBe(0)
    expect(asked).toHaveLength(8)
  })

  it('has a reason of its own when it is another, from a call that is shown no past call', async () => {
    says = ['B', 'B', 'It is late on a Friday.\nAnd more.']
    expect(await pickBeside(open, all, access)).toEqual({ pick: 1, why: 'It is late on a Friday.', beside: 16 })
    const { system, text } = asked[2]
    expect(system).toBe(prompt('think-why'))
    expect(text).toContain('You would take: B. Hold it')
    expect(text).not.toMatch(/They chose|Their words|chose before/)
    for (const d of all) if (d.words) expect(text).not.toContain(d.words)
  })

  it('leaves the look\'s alone with no past call, no answer, no letter or no reason', async () => {
    expect(await pickBeside(open, [], access)).toBeUndefined()
    expect(asked).toHaveLength(0)
    says = [500, 500, 500]
    expect(await pickBeside(open, all, access)).toBeUndefined()
    says = ['I cannot say', 'It depends', '']
    expect(await pickBeside(open, all, access)).toBeUndefined()
    says = ['B', 'B', 500]
    expect(await pickBeside(open, all, access)).toBeUndefined()
  })

  it('counts the thoughts that came when one did not', async () => {
    says = [500, 'B', 'B', 'It is late.']
    expect((await pickBeside(open, all, access))?.pick).toBe(1)
  })

  it('stops when it is told to', async () => {
    const stop = new AbortController()
    stop.abort()
    expect(await pickBeside(open, all, access, { signal: stop.signal })).toBeUndefined()
    expect(asked).toHaveLength(0)
  })
})
