import { appendFileSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Book } from '../shared/book.js'
import { sawOf } from '../shared/saw.js'
import type { ChiefAgent, Decision } from '../types.js'
import { LATER_MS, openDecisions, outweighs, type Decisions } from './decisions.js'
import { FakeReader, folder } from './testing/fakes.js'
import { LEAVE } from '../shared/words.js'

let reader: FakeReader, decisions: Decisions, dir: string, site: ChiefAgent, docs: ChiefAgent
let lights: number[]
const START = Date.parse('2026-12-29T03:00:00Z')

const reopen = async (): Promise<Decisions> => openDecisions({ book: new Book(dir), reader, model: 'qwen', log: () => {} })
const ask = (agent: ChiefAgent, question: string, more: Partial<Decision> = {}): Decision => {
  const { n } = reader.write(agent, 'agent', question)
  return decisions.add({ kind: 'ship', agent: agent.id, message: n, question, options: ['Yes', 'No'], facts: ['31 of 31 pass'], spoken: `${question}`, pick: 1, why: 'Untested.', ...more })
}
const written = (): Decision[] => readFileSync(join(dir, 'decisions.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Decision)
const settled = async (): Promise<void> => { await vi.advanceTimersByTimeAsync(0) }

beforeEach(async () => {
  vi.useFakeTimers({ now: START, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  dir = folder()
  reader = new FakeReader()
  site = reader.add('Site')
  docs = reader.add('Docs')
  decisions = await reopen()
  lights = []
  decisions.follow((open) => lights.push(open.length))
})
afterEach(() => {
  decisions.stop()
  vi.useRealTimers()
})

describe('what waits for the person', () => {
  it('replaces only the reported plan even when two plans share the same instruction', async () => {
    const against = 'Wait for my review.'
    const cards = ask(site, 'Turn on gift cards?', { topic: 'Gift cards', warning: { against, plan: 'I will turn on gift cards.' } })
    const prices = ask(site, 'Publish prices?', { topic: 'Prices', warning: { against, plan: 'I will publish prices.' } })
    const report = ask(site, 'I turned on gift cards.', { topic: 'Gift cards', warning: { against, did: 'I turned on gift cards.' } })
    expect(decisions.rows().map((d) => d.id)).toEqual([prices.id, report.id])
    decisions.close(report.id, 'moved_on', { outcome: 'Left alone.' })
    decisions.stop()
    decisions = await reopen()
    expect(decisions.rows().map((d) => d.id)).toEqual([prices.id])
    expect(decisions.rows()).not.toContainEqual(cards)
  })

  it('reads an older answer without a view mark as it was', async () => {
    const before = ask(site, 'Open the beta?')
    decisions.called(before.id, { call: 0, words: 'yes', sent: [{ agent: site.id, ok: true }] })
    const line = written().at(-1)!
    expect(line).not.toHaveProperty('afterView')
    decisions.stop()
    decisions = await reopen()
    expect(decisions.get(before.id)).toMatchObject({ call: 0, how: 'said', words: 'yes' })
    expect(decisions.get(before.id)).not.toHaveProperty('afterView')
  })

  it('is brought oldest first, and each is written down with its pick before they answer', async () => {
    const first = ask(site, 'Open the beta?')
    vi.advanceTimersByTime(1000)
    const second = ask(docs, 'Drop the video?')
    expect(decisions.open().map((d) => d.id)).toEqual([first.id, second.id])
    expect(lights).toEqual([1, 2])
    expect(written()).toMatchObject([{ id: 'd1-aaa', pick: 1, why: 'Untested.', by: 'qwen', machine: 'm1', t: '2026-12-29T03:00:00.000Z' }, { id: 'd2-aaa' }])
    expect(written()[0]).not.toHaveProperty('call')
    if (process.platform !== 'win32') expect(statSync(join(dir, 'decisions.jsonl')).mode & 0o777).toBe(0o600)
  })

  it('has what was read out of an old session with no key in it, and nothing of their answer once that is taken back', async () => {
    const key = `sk-ant-${'a1B2'.repeat(12)}`, its: Decision = { id: 't3-0123456789', t: '2026-11-20T09:00:00.000Z', called: '2026-11-20T09:00:00.000Z', kind: 'design', agent: 's1', machine: 'm1', message: 0, question: 'Round or square?', options: ['Round', 'Square'],
      facts: [], spoken: '', pick: -1, why: '', by: 'qwen', call: 0, words: 'round', settles: `They want it round, with ${key}.`, how: 'typed' }
    decisions.bringIn(its)
    expect(written().at(-1)).toMatchObject({ call: 0, settles: expect.stringMatching(/^They want it round, with /) })
    expect(written().at(-1)!.settles).not.toContain('a1B2a1B2')
    decisions.takeBack(its.id)
    expect(written().at(-1)).toMatchObject({ id: its.id, how: 'moved_on' })
    for (const field of ['call', 'words', 'settles']) expect(written().at(-1)).not.toHaveProperty(field)
  })

  it('stands as it was after a restart, whatever the last line looks like', async () => {
    ask(site, 'Open the beta?')
    const done = ask(docs, 'Drop the video?')
    decisions.called(done.id, { call: 0, words: 'yes', sent: [{ agent: docs.id, ok: true }] })
    appendFileSync(join(dir, 'decisions.jsonl'), '{"id":"d3-aaa","t":"2026')
    decisions.stop()
    decisions = await reopen()
    expect(decisions.all().map((d) => [d.id, d.how])).toEqual([['d1-aaa', undefined], ['d2-aaa', 'said']])
    expect(ask(docs, 'Move the page?').id).toBe('d3-aaa')
    decisions.stop()
    decisions = await reopen()
    expect(decisions.open().map((d) => d.id)).toEqual(['d1-aaa', 'd3-aaa'])
  })

  it('calls the computer an agent runs on by its name, where they have more than one', () => {
    const says = { spoken: 'Mac 1 has both files. Delete the copies left on this Mac?', question: "Clear this Mac's downloads?", options: ['Yes, clear this computer', 'No'], facts: ['This laptop is nearly full.', 'Máy này còn 9 GB.', 'This machine learning set stays.'] }
    expect(ask(site, 'Clear it?', says)).toMatchObject(says)
    const den = reader.add('Den', { machine: 'm2', machineName: 'den-mac-mini.local' })
    const d = ask(den, 'Clear it?', says)
    expect(d).toMatchObject({
      spoken: 'Mac 1 has both files. Delete the copies left on den mac mini?', question: "Clear den mac mini's downloads?", options: ['Yes, clear den mac mini', 'No'],
      facts: ['Den mac mini is nearly full.', 'Den mac mini còn 9 GB.', 'This machine learning set stays.'],
    })
    expect(decisions.better(d.id, { spoken: 'This Mac Studio is full. Clear it?' })!.spoken).toBe('Den mac mini is full. Clear it?')
    decisions.called(d.id, { call: 0, words: 'yes, clear this Mac', sent: [{ agent: den.id, ok: true }] })
    expect(decisions.get(d.id)!.words).toBe('yes, clear this Mac')
  })

  it('has no key in it, whoever wrote it', () => {
    const key = `sk-ant-${'a1B2'.repeat(12)}`
    const d = ask(site, 'Use this?', { question: `Use ${key}?`, facts: [`it is ${key}`], spoken: `Use ${key}?`, why: key, options: [`Yes ${key}`, 'No'] })
    decisions.called(d.id, { call: 0, words: `yes ${key}`, reason: key, sent: [{ agent: site.id, ok: true }] })
    decisions.setOutcome(d.id, key)
    expect(readFileSync(join(dir, 'decisions.jsonl'), 'utf8')).not.toContain(key)
    expect(JSON.stringify(decisions.all())).not.toContain(key)
  })

  it('asked in words, it has not the question that its agent came to on the screen before it was opened', () => {
    const { n } = reader.write(site, 'agent', 'Open the beta?')
    reader.write(site, 'agent', 'Delete the backups?', { state: 'asking', question: { id: 'q2', text: 'Delete the backups?', options: ['Yes', 'No'] } })
    const d = decisions.add({ kind: 'ship', agent: site.id, message: n, question: 'Open the beta?', options: ['Yes', 'No'], facts: [], spoken: 'Open it?', pick: 1, why: 'x' })
    expect(d).not.toHaveProperty('screen')
  })

  describe('asked again, as its answer never reached the agent', () => {
    const lost = (d: Decision): Decision => {
      decisions.called(d.id, { call: 0, words: 'yes', sent: [{ agent: site.id, ok: true }] })
      return d
    }
    const onScreen = (id: string, text: string) => ({ state: 'asking' as const, question: { id, text, options: ['Yes', 'No'] } })

    it('is of the question it was, and not of another that its agent has on the screen by then', () => {
      reader.change(site, { conversation: 's1' })
      const d = lost(ask(site, 'Open the beta?'))
      reader.write(site, 'agent', 'Delete the backups?', onScreen('q2', 'Delete the backups?'))
      const again = decisions.lost(d.id, site.id)!
      expect(again).not.toHaveProperty('screen')
      expect(again).not.toHaveProperty('shows')
    })

    it('has the question on the screen where that is still this one', () => {
      const { n } = reader.write(site, 'agent', 'Open the beta?', onScreen('q1', 'Open the beta?'))
      const d = lost(decisions.add({ kind: 'ship', agent: site.id, message: n, question: 'Open the beta?', options: ['Yes', 'No'], facts: [], spoken: 'Open it?', pick: 1, why: 'x' }))
      expect(decisions.lost(d.id, site.id)).toMatchObject({ screen: 'q1', shows: d.shows })
    })

    it('does not take the conversation its agent is in by now for the one it was asked in, where that is not known', async () => {
      const d = lost(ask(site, 'Open the beta?')), { saw, ...line } = decisions.get(d.id)!, { conversation: _, ...seen } = saw!
      decisions.stop()
      dir = folder()
      new Book(dir).write('decisions', { ...line, saw: seen })
      decisions = await reopen()
      reader.change(site, { conversation: 's2' })
      expect(decisions.lost(d.id, site.id)!.saw!.conversation).toBe('')
    })
  })

  it('of a question on a screen it keeps a digest, and none of its words, a key or not; and no log has either', async () => {
    const key = `sk-ant-${'a1B2'.repeat(12)}`, logged: string[] = []
    decisions.stop()
    decisions = await openDecisions({ book: new Book(dir), reader, model: 'qwen', log: (line) => { logged.push(line) } })
    const { n } = reader.write(site, 'agent', 'x', { state: 'asking', question: { id: 'q1', text: `Set the launch ${key}?`, options: ['Violet', 'No'] } })
    const d = decisions.add({ kind: 'other', agent: site.id, message: n, question: 'Set it?', options: ['Yes', 'No'], facts: [], spoken: 'Set it?', pick: 1, why: 'x' })
    expect(d.shows).toMatch(/^[0-9a-f]{12}$/)
    const line = readFileSync(join(dir, 'decisions.jsonl'), 'utf8')
    for (const words of [key, 'launch', 'Violet']) expect(line).not.toContain(words)
    for (const words of [key, 'launch', 'Violet', d.shows!]) expect(logged.join('\n')).not.toContain(words)
  })
})

describe('what no longer waits, with no model', () => {
  it('is closed as typed when their words at the keyboard can be nothing but its answer, with the option they are', async () => {
    const beta = ask(site, 'Open the beta?')
    const video = ask(docs, 'Drop the video?')
    reader.write(site, 'person', 'Yes!')
    reader.write(docs, 'person', 'keep it for the first week')
    await settled()
    expect(lights.at(-1)).toBe(1)
    expect(decisions.get(beta.id)).toMatchObject({ how: 'typed', words: 'Yes!', call: 0, called: '2026-12-29T03:00:00.000Z' })
    // Free words may be about anything: Think reads them, and says so.
    expect(decisions.get(video.id)!.how).toBeUndefined()
    decisions.settled(video.id, docs.id, 'typed', { words: 'keep it for the first week' })
    expect(decisions.get(video.id)).toMatchObject({ how: 'typed', words: 'keep it for the first week' })
    expect(decisions.get(video.id)).not.toHaveProperty('call')
    // Think says later which option that was, once.
    expect(decisions.close(video.id, 'typed', { call: 1 })).toMatchObject({ call: 1, how: 'typed' })
    expect(decisions.close(video.id, 'typed', { call: 0 })).toBeUndefined()
  })

  it('is closed as moved on when the agent is gone', async () => {
    const video = ask(docs, 'Drop the video?')
    reader.change(docs, { state: 'gone' })
    expect(lights.at(-1)).toBe(0)
    await settled()
    expect(decisions.get(video.id)!.how).toBe('moved_on')
  })

  // 2026-12-29: the lead of nine agents asked at 10:56:18, one of the nine reported to it at 10:56:59, and "Nothing" waited.
  it('stays when another agent writes to its agent, whatever that says, and when they write to it about something else', async () => {
    const beta = ask(site, 'Change it on your Pro?')
    const rule = ask(docs, 'Change the rule that way?')
    reader.write(site, 'other', 'chief-pro: the build is on the Pro. Yes, all green.')
    reader.write(docs, 'person', 'What is the volume set to?')
    reader.write(docs, 'agent', 'It is 60. Shall I raise it?')
    // A yes to the last thing it asked is none to what it asked before.
    reader.write(docs, 'person', 'Yes')
    for (let i = 0; i < 40; i++) reader.write(docs, 'agent', `Step ${i} is done.`)
    await settled()
    expect(decisions.open().map((d) => d.id)).toEqual([beta.id, rule.id])
    expect(lights).toEqual([1, 2])
    // What was read answers nothing: a word after that is looked at by itself.
    const read = reader.agent(site.id)!
    expect(decisions.stands(beta.id, read.at)).toMatchObject({ still: read.at })
    expect(decisions.stands(beta.id, read.at)).toBeUndefined()
    decisions.stop()
    decisions = await reopen()
    expect(decisions.open()).toHaveLength(2)
    vi.advanceTimersByTime(1000)
    reader.write(site, 'person', 'yes')
    await settled()
    expect(decisions.get(beta.id)).toMatchObject({ how: 'typed', words: 'yes', call: 0 })
  })

  it.each([['Beta is ready. Ship it?', 'typed'], ['The docs are ready. Ship it?', undefined]])('takes a yes after the same words once more for its answer, and after others for none: %s', async (again, how) => {
    const { n } = reader.write(site, 'agent', 'Beta is ready. Ship it?')
    // In the words of a look, which are not its agent's.
    const beta = decisions.add({ kind: 'ship', agent: site.id, message: n, question: 'Put the beta out?', options: ['Yes', 'No'], facts: [], spoken: 'Put the beta out?', pick: 0, why: 'It is ready.', yes: 0, no: 1 })
    reader.write(site, 'agent', again)
    reader.write(site, 'person', 'Yes')
    await settled()
    expect(decisions.get(beta.id)!.how).toBe(how)
  })

  // One "Yes" at the keyboard closed both questions of an agent, and the older was never asked again (chief-check, 2026-12-29).
  it('takes a bare yes at the keyboard for the newest question of its agent alone', async () => {
    const price = ask(site, 'Raise the pump price by five?', { yes: 0, no: 1 })
    vi.advanceTimersByTime(1_000)
    const photo = ask(site, 'Use the blue pump photo?', { yes: 0, no: 1 })
    // What it asked since was read, and answers nothing.
    decisions.stands(price.id, reader.agent(site.id)!.at)
    vi.advanceTimersByTime(1_000)
    reader.write(site, 'person', 'Yes')
    await settled()
    expect([decisions.get(price.id)!.how, decisions.get(photo.id)!.how]).toEqual([undefined, 'typed'])
    expect(decisions.open().map((d) => d.id)).toEqual([price.id])
    // The same question in other words is no other one.
    vi.advanceTimersByTime(1_000)
    reader.write(site, 'agent', 'The photo is in. So, raise the pump price by five?')
    reader.write(site, 'person', 'yes')
    await settled()
    expect(decisions.get(price.id)).toMatchObject({ how: 'typed', call: 0 })
  })

  it('is said and picked better while it is open, its words never while they hear them', async () => {
    const beta = ask(site, 'Open the beta?', { spoken: 'Long words. Open the beta?', yes: 0, no: 1 })
    expect(decisions.better(beta.id, { spoken: 'Open it?' })).toMatchObject({ spoken: 'Open it?', pick: beta.pick })
    expect(decisions.get(beta.id)).not.toHaveProperty('yes')
    decisions.put(beta.id)
    // Nobody changes it under them; but whether it still waits is known before it is said once more, and once the talk is over it is as before.
    expect([decisions.busy(beta.id), decisions.busy(beta.id, true)]).toEqual([true, false])
    decisions.put()
    expect(decisions.busy(beta.id)).toBe(false)
    decisions.put(beta.id)
    expect(decisions.better(beta.id, { spoken: 'Shall we?', pick: 0, why: 'They always do.', beside: 16 })).toMatchObject({ spoken: 'Open it?', pick: 0, why: 'They always do.', beside: 16 })
    // Another computer, and a start, have it so.
    decisions.stop()
    decisions = await reopen()
    expect(decisions.get(beta.id)).toMatchObject({ spoken: 'Open it?', pick: 0, beside: 16 })
    decisions.close(beta.id, 'typed', { words: 'yes', call: 0 })
    expect(decisions.better(beta.id, { pick: 1, why: 'x', beside: 3 })).toBeUndefined()
    expect(decisions.get(beta.id)).toMatchObject({ pick: 0, beside: 16 })
  })

  it('is closed by a plain answer that comes after hundreds of steps', async () => {
    const beta = ask(site, 'Open the beta?')
    for (let i = 0; i < 250; i++) reader.write(site, 'agent', `Step ${i} is done.`)
    reader.write(site, 'person', 'yes')
    await settled()
    expect(decisions.get(beta.id)).toMatchObject({ how: 'typed', words: 'yes', call: 0 })
  })

  it('stays when the agent only writes more', async () => {
    const beta = ask(site, 'Open the beta?')
    reader.write(site, 'agent', 'The tests are done. I still wait for your word on the beta.')
    await settled()
    expect(decisions.open().map((d) => d.id)).toEqual([beta.id])
  })

  it('goes with the question on the screen, and waits a moment for its answer to land', async () => {
    const { n } = reader.write(site, 'agent', 'Which colour?\n- Blue\n- White', { state: 'asking', question: { id: 'q1', text: 'Which colour?', options: ['Blue', 'White'] } })
    const d = decisions.add({ kind: 'design', agent: site.id, message: n, question: 'Which colour?', options: ['Blue', 'White'], facts: [], spoken: 'Blue or white?', pick: 0, why: 'x' })
    expect(d.screen).toBe('q1')
    reader.change(site, { state: 'working', question: undefined })
    expect(lights.at(-1)).toBe(0)
    await settled()
    expect(decisions.get(d.id)!.how).toBeUndefined()
    reader.write(site, 'person', 'Blue')
    await settled()
    expect(decisions.get(d.id)).toMatchObject({ how: 'typed', call: 0 })
  })

  // Two of them, one after the other: each its own row, and the first never stands for the second (part 8).
  it('of leave to run a command, goes as that one closes, though another opens in the same second', async () => {
    const leave = (id: string): Partial<ChiefAgent> => ({ state: 'asking', question: { id, text: LEAVE, options: [], isLeave: true } })
    const { n } = reader.write(site, 'agent', 'Publishing it now.', leave('p1'))
    const first = decisions.add({ kind: 'access', agent: site.id, message: n, question: LEAVE, options: [], facts: [], spoken: 'Review it.', pick: -1, why: '', isAtKeyboard: true })
    expect(first.screen).toBe('p1')
    reader.change(site, leave('p2'))
    await vi.advanceTimersByTimeAsync(10_000)
    await settled()
    expect(decisions.get(first.id)!.how).toBe('moved_on')
  })

  it('of one in another app, which stands on no screen, goes once they wrote to it there', async () => {
    const { n } = reader.write(site, 'agent', 'Blue or white for the banner?', { state: 'idle', app: 'iTerm' })
    const d = decisions.add({ kind: 'design', agent: site.id, message: n, question: 'Which colour?', options: [], facts: [], spoken: 'Site in iTerm needs you. Open it to answer.', pick: -1, why: '', isAtKeyboard: true })
    await vi.advanceTimersByTimeAsync(10_000)
    await settled()
    expect(decisions.get(d.id)!.how).toBeUndefined()
    reader.write(site, 'person', 'White', { state: 'working' })
    await vi.advanceTimersByTimeAsync(10_000)
    await settled()
    expect(decisions.get(d.id)!.how).toBeDefined()
  })

  it('of another kind, opened while leave to run a command stands on the screen, is not that one\'s and stays when it goes', async () => {
    const { n } = reader.write(site, 'agent', 'Blue or white for the banner?', { state: 'asking', question: { id: 'p1', text: LEAVE, options: [], isLeave: true } })
    const d = decisions.add({ kind: 'design', agent: site.id, message: n, question: 'Which colour?', options: ['Blue', 'White'], facts: [], spoken: 'Blue or white?', pick: 0, why: 'x' })
    expect(d.screen).toBeUndefined()
    reader.change(site, { state: 'working', question: undefined })
    await vi.advanceTimersByTimeAsync(10_000)
    await settled()
    expect(decisions.get(d.id)!.how).toBeUndefined()
  })

  it('stays when its question is read from the screen too, under another id, and goes with the next question', async () => {
    const question = { text: 'Which drink?', options: ['Tea', 'Coffee'] }
    const { n } = reader.write(site, 'agent', 'Which drink?\n- Tea\n- Coffee', { state: 'asking', question: { id: 'toolu_1', ...question } })
    const d = decisions.add({ kind: 'other', agent: site.id, message: n, question: 'Which drink?', options: ['Tea', 'Coffee'], facts: [], spoken: 'Tea or coffee?', pick: 0, why: 'x' })
    // A second after it was read from the conversation (2026-12-29: amber for one second, and never again).
    reader.change(site, { question: { id: 'q_1', ...question } })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(lights.at(-1)).toBe(1)
    expect(decisions.get(d.id)).toMatchObject({ screen: 'q_1' })
    expect(decisions.get(d.id)!.how).toBeUndefined()
    // It keeps that through a restart, and through the agent's next line.
    decisions.stop()
    decisions = await reopen()
    reader.write(site, 'agent', 'I look at the pages meanwhile.')
    expect(decisions.open().map((one) => one.id)).toEqual([d.id])
    reader.write(site, 'agent', 'Which cup?\n- Big\n- Small', { question: { id: 'q_2', text: 'Which cup?', options: ['Big', 'Small'] } })
    expect(decisions.open()).toEqual([])
    await vi.advanceTimersByTimeAsync(5_000)
    expect(decisions.get(d.id)!.how).toBe('moved_on')
  })

  it('is not of the question on the screen where its own was written before that, and stays when that goes', async () => {
    const { n } = reader.write(site, 'agent', 'Use the green roof picture?')
    reader.write(site, 'agent', 'Delete the old pages?\n- Yes\n- No', { state: 'asking', question: { id: 'q7', text: 'Delete the old pages?', options: ['Yes', 'No'] } })
    const d = decisions.add({ kind: 'design', agent: site.id, message: n, question: 'Use the green roof picture?', options: ['Yes', 'No'], facts: [], spoken: 'Use the green roof picture?', pick: 0, why: 'x' })
    expect(d.screen).toBeUndefined()
    reader.change(site, { state: 'working', question: undefined })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(decisions.open().map((one) => one.id)).toEqual([d.id])
  })

  it('is of the question on the screen where that is known, though its agent wrote on, and goes with it', async () => {
    const { n } = reader.write(site, 'agent', 'Which colour?\n- Blue\n- White', { state: 'asking', question: { id: 'q1', text: 'Which colour?', options: ['Blue', 'White'] } })
    reader.write(site, 'agent', 'I look at the pages meanwhile.')
    const d = decisions.add({ kind: 'design', agent: site.id, message: n, isShown: true, question: 'Which colour?', options: ['Blue', 'White'], facts: [], spoken: 'Blue or white?', pick: 0, why: 'x' })
    expect(d).toMatchObject({ screen: 'q1' })
    expect(d).not.toHaveProperty('isShown')
    reader.change(site, { state: 'working', question: undefined })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(decisions.get(d.id)!.how).toBe('moved_on')
  })

  it('goes with its question where the next is in the same words, with other choices', async () => {
    const { n } = reader.write(site, 'agent', 'Shall I go ahead?\n- Yes\n- No', { state: 'asking', question: { id: 'q1', text: 'Shall I go ahead?', options: ['Yes', 'No'] } })
    const d = decisions.add({ kind: 'design', agent: site.id, message: n, question: 'Shall I go ahead?', options: ['Yes', 'No'], facts: [], spoken: 'Go ahead with the roof?', pick: 0, why: 'x' })
    reader.write(site, 'agent', 'Shall I go ahead?\n- Yes\n- No\n- Only the drafts', { question: { id: 'q2', text: 'Shall I go ahead?', options: ['Yes', 'No', 'Only the drafts'] } })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(decisions.get(d.id)!.how).toBe('moved_on')
  })
  it('goes with a plan that was approved at the keyboard, whatever its screen calls it', async () => {
    const { n } = reader.write(site, 'agent', 'Approve this plan?\n\nFirst the roof.', { state: 'asking', question: { id: 'q1', text: 'Would you like to proceed?', options: ['Yes', 'No'] } })
    const d = decisions.add({ kind: 'design', agent: site.id, message: n, isShown: false, question: 'Do the roof first?', options: ['Yes', 'No'], facts: [], spoken: 'Do the roof first?', pick: 0, why: 'x' })
    reader.change(site, { state: 'working', question: undefined })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(decisions.get(d.id)!.how).toBeDefined()
  })

  it('stays when its agent wrote on and its question is read under another id', async () => {
    const question = { text: 'Which colour?', options: ['Blue', 'White'] }
    const { n } = reader.write(site, 'agent', 'Which colour?\n- Blue\n- White', { state: 'asking', question: { id: 'toolu_1', ...question } })
    reader.write(site, 'agent', 'I look at the pages meanwhile.')
    const d = decisions.add({ kind: 'design', agent: site.id, message: n, isShown: true, question: 'Which colour?', options: ['Blue', 'White'], facts: [], spoken: 'Blue or white?', pick: 0, why: 'x' })
    reader.change(site, { question: { id: 'q_1', ...question } })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(decisions.get(d.id)).toMatchObject({ screen: 'q_1' })
    expect(decisions.get(d.id)!.how).toBeUndefined()
    reader.change(site, { question: { id: 'q_2', text: 'Delete the old pages?', options: ['Yes', 'No'] } })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(decisions.get(d.id)!.how).toBe('moved_on')
  })

  it('is moved on when the question went and nobody answered', async () => {
    const { n } = reader.write(site, 'agent', 'Allow it?', { state: 'asking', question: { id: 'q1', text: 'Allow it?', options: ['Yes', 'No'] } })
    const d = decisions.add({ kind: 'access', agent: site.id, message: n, question: 'Allow it?', options: ['Yes', 'No'], facts: [], spoken: 'Allow it?', pick: 0, why: 'x' })
    reader.change(site, { state: 'working', question: undefined })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(decisions.get(d.id)!.how).toBe('moved_on')
  })

  it('is found closed at the start when it was answered while Chief was not running', async () => {
    const beta = ask(site, 'Open the beta?')
    decisions.stop()
    reader.write(site, 'person', 'No.')
    decisions = await reopen()
    expect(decisions.get(beta.id)).toMatchObject({ how: 'typed', call: 1 })
  })

  it('is off the light while its agent does not run, back when it does, and gone after a day', async () => {
    const beta = ask(site, 'Open the beta?')
    reader.change(site, { state: 'stopped' })
    await settled()
    expect(decisions.open()).toEqual([])
    expect(decisions.get(beta.id)!.how).toBeUndefined()
    reader.change(site, { state: 'idle' })
    expect(decisions.open()).toHaveLength(1)
    reader.change(site, { state: 'stopped' })
    vi.advanceTimersByTime(25 * 60 * 60_000)
    reader.change(site, { state: 'stopped' })
    await settled()
    expect(decisions.get(beta.id)!.how).toBe('moved_on')
  })

  it('is asked again for the other agent that waits on it, once one has its answer', async () => {
    const { n } = reader.write(docs, 'agent', 'Blue or white?')
    const both = ask(site, 'Blue or white?', { options: ['Blue', 'White'], also: [{ agent: docs.id, message: n }] })
    reader.write(site, 'person', 'blue')
    await settled()
    expect(decisions.get(both.id)).toMatchObject({ how: 'typed', call: 0 })
    expect(decisions.open()).toMatchObject([{ id: 'd2-aaa', agent: docs.id, message: n, question: 'Blue or white?', pick: 1 }])
    expect(decisions.open()[0]).not.toHaveProperty('also')
  })

  it('drops the other agent from it once that one has its answer', async () => {
    const { n } = reader.write(docs, 'agent', 'Blue or white?')
    const both = ask(site, 'Blue or white?', { options: ['Blue', 'White'], also: [{ agent: docs.id, message: n }] })
    reader.write(docs, 'person', 'blue')
    await settled()
    expect(decisions.get(both.id)).not.toHaveProperty('also')
    expect(decisions.open().map((d) => d.id)).toEqual([both.id])
  })
})

describe('an answer through Chief', () => {
  it('is not taken for typing when Listen reads it in the agent\'s conversation', async () => {
    const beta = ask(site, 'Open the beta?')
    const over = decisions.answering(beta.id)
    decisions.sending(site.id, 'Yes\n\nThat is my answer.')
    reader.write(site, 'person', 'Yes\n\nThat is my answer.')
    await settled()
    expect(decisions.open()).toHaveLength(1)
    decisions.called(beta.id, { call: 0, words: 'yes', sent: [{ agent: site.id, ok: true }] })
    over()
    await settled()
    expect(decisions.get(beta.id)).toMatchObject({ how: 'said', call: 0 })
    expect(lights).toEqual([1, 0])
  })

  // Another computer gave it, or this one before it started anew: the words alone tell.
  it('is for the question that it names, and for no other of its agent', async () => {
    const move = ask(site, 'Move the shop?'), beta = ask(site, 'Open the beta?')
    reader.write(site, 'person', 'Yes\n\nThat is my answer to "Move the shop?" What I said aloud to Chief: "Yes."')
    await settled()
    expect(decisions.open().map((d) => d.id)).toContain(beta.id)
    // The first that is not for another is to it, as ever.
    reader.write(site, 'person', 'yes')
    await settled()
    expect(decisions.get(beta.id)).toMatchObject({ how: 'typed', call: 0 })
    expect(decisions.get(move.id)!.words ?? '').not.toBe('yes')
  })

  // An agent that asks again on its screen has both before them (bring.ts): they answer that once where it is the same question.
  it('ends both where its agent asked the same in the same words twice, and only its own where the words differ', async () => {
    const lamp = ask(site, 'Paint the lamp blue?')
    reader.write(site, 'agent', 'Meanwhile the help page is written.')
    const again = ask(site, 'Paint the lamp blue?'), card = ask(docs, 'Print the poster before the card?'), poster = ask(docs, 'Print the card before the poster?')
    for (const [agent, d] of [[site, again], [docs, poster]] as const) {
      const over = decisions.answering(d.id)
      decisions.called(d.id, { call: 0, words: 'yes', sent: [{ agent: agent.id, ok: true }] })
      over()
      // Picked on its screen, its conversation has the choice alone.
      reader.write(agent, 'person', 'Yes')
    }
    await settled()
    expect([lamp, again, poster].map(({ id }) => decisions.get(id)!.how !== undefined)).toEqual([true, true, true])
    expect(decisions.open().map(({ id }) => id)).toEqual([card.id])
  })

  it('counts an order Chief passed on as no answer to the question', async () => {
    const beta = ask(site, 'Open the beta?')
    decisions.sending(site.id, 'Fix the footer first.')
    reader.write(site, 'person', 'Fix the footer first.')
    await settled()
    expect(decisions.open().map((d) => d.id)).toEqual([beta.id])
  })

  it('distinguishes a later keyboard answer even when it repeats words Chief sent', async () => {
    const beta = ask(site, 'Open the beta?', { options: ['Yes', 'No'] })
    decisions.sending(site.id, 'Yes')
    reader.write(site, 'person', 'Yes')
    await settled()
    expect(decisions.get(beta.id)?.how).toBeUndefined()
    reader.write(site, 'person', 'Yes')
    await settled()
    expect(decisions.get(beta.id)).toMatchObject({ how: 'typed', call: 0 })
  })

  it('still waits while no agent took it, with their call on it', () => {
    const beta = ask(site, 'Open the beta?')
    decisions.called(beta.id, { call: 0, words: 'yes', sent: [{ agent: site.id, ok: false, reason: 'It has stopped.' }] })
    expect(decisions.open()).toHaveLength(1)
    expect(decisions.get(beta.id)).toMatchObject({ call: 0, words: 'yes', sent: [{ ok: false }] })
    expect(decisions.get(beta.id)!.how).toBeUndefined()
  })
})

describe('one more agent that waits on the same answer', () => {
  it('joins the decision that is there, with new words, and nothing is announced again', async () => {
    const both = ask(site, 'Blue or white?', { options: ['Blue', 'White'] })
    const { n } = reader.write(docs, 'agent', 'Which logo, blue or white?')
    const spoken = 'Two agents wait on this. Blue or white?'
    expect(decisions.join(both.id, { agent: docs.id, message: n }, spoken)).toMatchObject({ id: both.id, spoken, also: [{ agent: docs.id, message: n }] })
    expect(lights).toEqual([1])
    expect(written().at(-1)).toMatchObject({ id: both.id, spoken })
    expect(decisions.join(both.id, { agent: docs.id, message: n }, spoken)).toBeUndefined()
    expect(decisions.join(both.id, { agent: site.id, message: n }, spoken)).toBeUndefined()
  })

  it('is said with the names of those that still wait, and as it was once one is left', async () => {
    const both = ask(site, 'Blue or white?', { options: ['Blue', 'White'], spoken: 'Blue, or white?' })
    const { n } = reader.write(docs, 'agent', 'Which logo, blue or white?')
    decisions.join(both.id, { agent: docs.id, message: n }, 'Site and Docs ask the same. Blue, or white?')
    // Docs needs it no longer.
    decisions.settled(both.id, docs.id, 'moved_on')
    expect(decisions.get(both.id)).toMatchObject({ spoken: 'Blue, or white?' })
    expect(decisions.get(both.id)).not.toHaveProperty('also')
    expect(decisions.get(both.id)).not.toHaveProperty('alone')
    // The first of the two: the other is asked by itself.
    const next = reader.write(docs, 'agent', 'Which logo then, blue or white?')
    decisions.join(both.id, { agent: docs.id, message: next.n }, 'Site and Docs ask the same. Blue, or white?')
    decisions.settled(both.id, site.id, 'moved_on')
    expect(decisions.open()).toMatchObject([{ agent: docs.id, spoken: 'Blue, or white?' }])
  })

  it('and where they had heard it of both, what is left is asked anew: a yes to both is no yes to one', async () => {
    const both = ask(site, 'Blue or white?', { options: ['Blue', 'White'], spoken: 'Blue, or white?' })
    decisions.join(both.id, { agent: docs.id, message: reader.write(docs, 'agent', 'Which logo, blue or white?').n }, 'Site and Docs ask the same. Blue, or white?')
    decisions.put(both.id)
    decisions.settled(both.id, docs.id, 'moved_on')
    expect(decisions.get(both.id)!.how).toBe('moved_on')
    expect(decisions.open()).toMatchObject([{ agent: site.id, spoken: 'Blue, or white?' }])
    expect(decisions.open()[0]!.id).not.toBe(both.id)
  })

  it('keeps both names whatever is found to say it better, and says it of one alone where one did not get the answer', async () => {
    const both = ask(site, 'Blue or white?', { options: ['Blue', 'White'], spoken: 'Blue, or white?' })
    decisions.join(both.id, { agent: docs.id, message: reader.write(docs, 'agent', 'Blue or white?').n }, 'Site and Docs ask the same. Blue, or white?')
    decisions.better(both.id, { spoken: 'The logo is drawn. Blue, or white?', yes: 1, pick: 0 })
    expect(decisions.get(both.id)).toMatchObject({ spoken: 'Site and Docs ask the same. Blue, or white?', pick: 0 })
    decisions.called(both.id, { call: 0, words: 'blue', sent: [{ agent: site.id, ok: true }, { agent: docs.id, ok: true }] })
    expect(decisions.lost(both.id, docs.id)).toMatchObject({ agent: docs.id, spoken: 'Blue, or white?' })
  })

  it('and once one of three has its answer, the others are asked each by itself in one breath', async () => {
    const lamps = reader.add('Lamps')
    const all = ask(site, 'Blue or white?', { options: ['Blue', 'White'], spoken: 'Blue, or white?' })
    for (const agent of [docs, lamps]) decisions.join(all.id, { agent: agent.id, message: reader.write(agent, 'agent', 'Blue or white?').n }, 'Site, Docs and Lamps ask the same. Blue, or white?')
    decisions.settled(all.id, site.id, 'typed', { call: 0, words: 'blue' })
    expect(decisions.open().map((d) => [d.spoken, d.also ?? []]).sort()).toEqual([['Docs asks the same: blue too?', []], ['Lamps asks the same: blue too?', []]])
  })

  it('and one asked again is not what its agent shows on its screen by now', async () => {
    const both = ask(site, 'Blue or white?', { options: ['Blue', 'White'], spoken: 'Blue, or white?' })
    decisions.join(both.id, { agent: docs.id, message: reader.write(docs, 'agent', 'Blue or white?').n }, 'Site and Docs ask the same. Blue, or white?')
    reader.change(docs, { state: 'asking', question: { id: 'q9', text: 'Clear the cache?', options: ['Yes', 'No'] } })
    expect(await decisions.parted(both.id)).toBe(true)
    const its = decisions.open().find((d) => d.agent === docs.id)!
    expect(its).toMatchObject({ question: 'Blue or white?' }); expect(its).not.toHaveProperty('screen')
  })

  it('of three where two did not get it, "again" is for each of them, also where there is no room to name both', async () => {
    const long = `The banner for the spring fair is drawn in two ways, and the printer waits for one of them today. ${'Blue, or white, for the big one? '.trim()}`
    for (const spoken of ['Blue, or white?', long.padStart(200, 'So. ')]) {
      const names = ['Lamps for the garden', 'Letters for the season'].map((name) => reader.add(name)), all = ask(site, 'Blue or white?', { options: ['Blue', 'White'], spoken })
      for (const agent of names) decisions.join(all.id, { agent: agent.id, message: reader.write(agent, 'agent', 'Blue or white?').n }, 'All ask the same. Blue, or white?')
      decisions.called(all.id, { call: 0, words: 'blue', sent: [{ agent: site.id, ok: true }, ...names.map(({ id }) => ({ agent: id, ok: false }))] })
      const left = decisions.open().filter((d) => names.some(({ id }) => id === d.agent))
      expect(left.flatMap((d) => d.sent?.map(({ agent }) => agent) ?? []).sort()).toEqual(names.map(({ id }) => id).sort())
      for (const d of left) decisions.close(d.id, 'moved_on')
    }
  })

  it('keeps no key in what it asks of one alone', () => {
    const key = `gh${'p_'}${'a1B2'.repeat(9)}`, d = ask(site, 'Use it?', { alone: `Use ${key}?`, also: [{ agent: docs.id, message: 1 }] })
    expect(d.alone).toBeDefined(); expect(d.alone).not.toContain(key)
  })

  it('does not change what they are answering now, or have answered', async () => {
    const both = ask(site, 'Blue or white?', { options: ['Blue', 'White'] })
    const side = { agent: docs.id, message: reader.write(docs, 'agent', 'Which logo?').n }
    decisions.put(both.id)
    expect(decisions.join(both.id, side, 'Two wait.')).toBeUndefined()
    vi.advanceTimersByTime(3 * 60_000)
    const over = decisions.answering(both.id)
    expect(decisions.join(both.id, side, 'Two wait.')).toBeUndefined()
    over()
    expect(decisions.join(both.id, side, 'Two wait.')).toBeDefined()
    decisions.close(both.id, 'moved_on')
    expect(decisions.join(both.id, { agent: 'another', message: 1 }, 'Three wait.')).toBeUndefined()
  })
})

describe('put off', () => {
  it('comes back when it is time, after a restart too', async () => {
    const beta = ask(site, 'Open the beta?')
    decisions.close(beta.id, 'later')
    expect(lights).toEqual([1, 0])
    expect(decisions.get(beta.id)).toMatchObject({ how: 'later', until: new Date(START + LATER_MS).toISOString() })
    decisions.stop()
    decisions = await reopen()
    decisions.follow((open) => lights.push(open.length))
    await vi.advanceTimersByTimeAsync(LATER_MS - 1000)
    expect(decisions.open()).toEqual([])
    await vi.advanceTimersByTimeAsync(2000)
    expect(decisions.open().map((d) => d.id)).toEqual([beta.id])
    expect(decisions.get(beta.id)).not.toHaveProperty('how')
    expect(lights.at(-1)).toBe(1)
  })

  it('is closed when it is answered meanwhile', async () => {
    const beta = ask(site, 'Open the beta?')
    decisions.close(beta.id, 'later', { until: new Date(START + 60_000).toISOString() })
    reader.write(site, 'person', 'yes')
    await settled()
    expect(decisions.get(beta.id)).toMatchObject({ how: 'typed', call: 0 })
    await vi.advanceTimersByTimeAsync(120_000)
    expect(decisions.open()).toEqual([])
  })
})

describe('one Chief on two computers', () => {
  /** A computer: what it read itself, by its own numbers, and its own folder. */
  interface Computer { dir: string; reader: FakeReader; decisions: Decisions; lights: number[]; site: ChiefAgent; docs: ChiefAgent }
  let a: Computer, b: Computer
  const computer = async (letters: string, before: number, thinks: boolean): Promise<Computer> => {
    const dir = folder(letters), reader = new FakeReader(), lights: number[] = []
    const [site, docs] = ['Site', 'Docs'].map((name) => reader.add(name, { last: before }))
    const decisions = await openDecisions({ book: new Book(dir), reader, model: 'qwen', log: () => {}, thinks })
    decisions.follow((open) => lights.push(open.length))
    return { dir, reader, decisions, lights, site: site!, docs: docs! }
  }
  /** What the devices of both do within half a second of a line. */
  const share = async (): Promise<void> => {
    const [one, other] = [new Book(a.dir), new Book(b.dir)]
    for (const [from, to, at] of [[one, other, b], [other, one, a]] as const) {
      from.readOn(); to.readOn()
      const base = to.have()
      if (to.take(from.after(base, 1e6).lines, base)) at.decisions.shared()
    }
    await settled()
  }
  /** An agent says it, and each computer reads it. */
  const says = (name: 'site' | 'docs', text: string, on: Computer[] = [a, b]): number[] => on.map((one) => one.reader.write(one[name], 'agent', text).n)
  const opens = (at: Computer, name: 'site' | 'docs', message: number, question: string, more: Partial<Decision> = {}): Decision => at.decisions.add({
    kind: 'ship', agent: at[name].id, message, saw: sawOf(at.reader.said.get(at[name].id)!.find(({ n }) => n === message)!), question, options: ['Yes', 'No'], facts: [], spoken: question, pick: 0, why: 'x', ...more,
  })
  const linesOf = (at: Computer): number => { try { return readFileSync(join(at.dir, 'decisions.jsonl'), 'utf8').trim().split('\n').length } catch { return 0 } }

  beforeEach(async () => {
    ;[a, b] = [await computer('aaaaaaaa', 0, true), await computer('bbbbbbbb', 10_000, false)]
  })
  afterEach(() => { a.decisions.stop(); b.decisions.stop() })

  it('one opened on the first waits on the second, by the number the message has there, and is answered once for both', async () => {
    const [n, far] = says('site', 'The beta is ready. Open it?')
    const d = opens(a, 'site', n!, 'Open the beta?')
    await share()
    expect(b.decisions.open()).toMatchObject([{ id: 'd1-aaa', message: far, question: 'Open the beta?' }])
    b.decisions.called(d.id, { call: 0, words: 'yes', sent: [{ agent: b.site.id, ok: true }] })
    await share()
    expect(a.decisions.get(d.id)).toMatchObject({ how: 'said', call: 0, words: 'yes', message: n })
    expect([a.lights, b.lights]).toEqual([[1, 0], [1, 0]])
    // The next one opened on either is the next one.
    const [, m] = says('docs', 'Which logo?')
    b.decisions.thinks(true)
    expect(opens(b, 'docs', m!, 'Which logo?').id).toBe('d2-bbb')
  })

  it('one whose message the second has not read yet waits there unseen, and comes with it', async () => {
    const [n] = says('site', 'The beta is ready. Open it?', [a])
    opens(a, 'site', n!, 'Open the beta?')
    await share()
    expect(b.decisions.open()).toEqual([])
    says('site', 'The beta is ready. Open it?', [b])
    await settled()
    expect(b.lights).toEqual([1])
    // Nor is it closed by a Chief there that thinks, until a day has gone.
    const [m] = says('docs', 'Which logo?', [a])
    opens(a, 'docs', m!, 'Which logo?')
    await share()
    b.decisions.thinks(true)
    await settled()
    expect(b.decisions.get('d2-aaa')!.how).toBeUndefined()
    vi.advanceTimersByTime(25 * 60 * 60_000)
    b.reader.change(b.docs, { state: 'idle' })
    await settled()
    expect(b.decisions.get('d2-aaa')!.how).toBe('moved_on')
  })

  it('of two messages that say the same it is the one from that time', async () => {
    says('site', 'Ready. Go on?')
    vi.advanceTimersByTime(60 * 60_000)
    const [n, far] = says('site', 'Ready. Go on?')
    opens(a, 'site', n!, 'Go on?')
    await share()
    expect(b.decisions.open()).toMatchObject([{ message: far }])
  })

  it('a question on a screen is another one by its name elsewhere: it waits while the agent asks, and goes with it', async () => {
    const { n } = a.reader.write(a.site, 'agent', 'Which colour?\n- Blue\n- White', { state: 'asking', question: { id: 'q1', text: 'Which colour?', options: ['Blue', 'White'] } })
    opens(a, 'site', n, 'Which colour?', { options: ['Blue', 'White'] })
    await share()
    expect(b.decisions.open()).toEqual([])
    b.reader.write(b.site, 'agent', 'It waits on you.', { state: 'asking', question: { id: 'screen:1', text: 'It waits on you.', options: [] } })
    await settled()
    expect(b.decisions.open()).toMatchObject([{ id: 'd1-aaa', screen: 'screen:1' }])
    b.decisions.close('d1-aaa', 'later', { until: new Date(Date.now() + 60_000).toISOString() })
    await share()
    expect(a.decisions.get('d1-aaa')).toMatchObject({ how: 'later', screen: 'q1' })
    await vi.advanceTimersByTimeAsync(61_000)
    await share()
    expect([a.decisions.open(), b.decisions.open()]).toMatchObject([[{ screen: 'q1' }], [{ screen: 'screen:1' }]])
    // Read once more under another id, with more written: still that one.
    b.reader.write(b.site, 'agent', 'I look at the pages meanwhile.')
    b.reader.change(b.site, { question: { id: 'screen:2', text: 'It waits on you.', options: [] } })
    await settled()
    expect(b.decisions.open()).toMatchObject([{ screen: 'screen:2' }])
    vi.advanceTimersByTime(1_000)
    b.reader.change(b.site, { state: 'working', question: undefined, at: new Date(Date.now()).toISOString() })
    expect(b.decisions.open()).toEqual([])
  })

  it('what became of one is written down by the Chief that thinks alone, and the other\'s light is right before that', async () => {
    const [n] = says('site', 'Open it?')
    const d = opens(a, 'site', n!, 'Open the beta?')
    await share()
    b.reader.write(b.site, 'person', 'Yes!')
    await settled()
    expect(b.lights).toEqual([1, 0])
    expect(linesOf(b)).toBe(1)
    expect(b.decisions.get(d.id)!.how).toBeUndefined()
    a.reader.write(a.site, 'person', 'Yes!')
    await settled()
    await share()
    for (const one of [a, b]) expect(one.decisions.get(d.id)).toMatchObject({ how: 'typed', call: 0, words: 'Yes!' })
    // The other takes over what nobody had written down yet.
    const [m, far] = says('docs', 'Which logo?')
    const e = opens(a, 'docs', m!, 'Which logo?')
    await share()
    b.reader.write(b.docs, 'person', 'No')
    await settled()
    b.decisions.thinks(true)
    await settled()
    expect(b.decisions.get(e.id)).toMatchObject({ how: 'typed', words: 'No', message: far })
  })

  it('what they said to Chief stands over any other line, and else the one written last, in whatever order they come', () => {
    const line = (on: string, n: number, w: string, how?: Decision['how']) => ({ on, n, w, how }) as Decision
    const said = line('a', 3, '2026-12-29T03:00:00.000Z', 'said'), typed = line('b', 9, '2026-12-29T04:00:00.000Z', 'typed')
    expect([outweighs(said, typed), outweighs(typed, said)]).toEqual([true, false])
    const [older, newer] = [line('b', 9, '2026-12-29T03:00:00.000Z', 'later'), line('a', 1, '2026-12-29T03:00:01.000Z')]
    expect([outweighs(newer, older), outweighs(older, newer)]).toEqual([true, false])
    const [one, two] = [line('a', 7, newer.w!), line('b', 1, newer.w!)]
    expect([outweighs(two, one), outweighs(one, two), outweighs(line('a', 8, newer.w!), one), outweighs(one, one)]).toEqual([true, false, true, false])
  })

  it('one that is being answered on the other waits for nobody here, and nothing is made of the words the agent gets', async () => {
    const [n] = says('site', 'Open it?')
    const d = opens(a, 'site', n!, 'Open the beta?')
    await share()
    a.decisions.taken(d.id)
    expect(a.lights).toEqual([1, 0])
    a.reader.write(a.site, 'person', 'Yes\n\nThat is my answer to "Open the beta?"')
    await settled()
    expect(a.decisions.get(d.id)!.how).toBeUndefined()
    b.decisions.called(d.id, { call: 0, words: 'yes', sent: [{ agent: b.site.id, ok: true }] })
    await share()
    expect(a.decisions.get(d.id)).toMatchObject({ how: 'said', words: 'yes' })
  })

  it('one whose answer did not arrive on the other waits again, at its word or when no word comes', async () => {
    const [n] = says('site', 'Open it?')
    const d = opens(a, 'site', n!, 'Open the beta?')
    await share()
    a.decisions.taken(d.id)
    b.decisions.called(d.id, { call: 0, words: 'yes', sent: [{ agent: b.site.id, ok: false }] })
    await share()
    expect(a.lights).toEqual([1, 0, 1])
    a.decisions.taken(d.id)
    a.decisions.taken(d.id)
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    expect(a.lights).toEqual([1, 0, 1, 0, 1])
  })

  it('two that were opened on one message while the computers were apart are one: the older', async () => {
    b.decisions.thinks(true)
    const [n, far] = says('site', 'Open it?')
    opens(b, 'site', far!, 'Open the beta tonight?')
    vi.advanceTimersByTime(1_000)
    opens(a, 'site', n!, 'Open the beta?')
    b.decisions.thinks(false)
    await share()
    expect([a, b].map((one) => one.decisions.open().map(({ id }) => id))).toEqual([['d1-bbb'], ['d1-bbb']])
    await share()
    expect(b.decisions.get('d1-aaa')!.how).toBe('moved_on')
  })

  it('one that is told of by another computer is a change for whoever watches, with where it came from', async () => {
    const changed = vi.fn(), [n] = says('site', 'Open it?')
    const c = await openDecisions({ book: new Book(b.dir), reader: b.reader, model: 'qwen', log: () => {}, thinks: false, changed })
    opens(a, 'site', n!, 'Open the beta?')
    await share()
    c.shared()
    await settled()
    expect(changed.mock.calls).toEqual([[expect.objectContaining({ id: 'd1-aaa' }), undefined, 'on another computer']])
    c.stop()
  })
})

// Chief thought of it, and nobody waits: what is said to its agent, or by it, has nothing to do with it (2026-12-30).
describe("an idea of Chief's own", () => {
  const idea = (more: Partial<Decision> = {}): Decision => decisions.add({
    kind: 'idea', order: 'Make the reminders come within two seconds.', agent: site.id, message: 0, question: 'Shall Site make the reminders faster?', options: ['Yes, do it', 'No, leave it'], facts: ['Up to twenty seconds'],
    spoken: 'The reminders take up to twenty seconds, and nobody is on it. Shall I have Site end that?', pick: 0, yes: 0, no: 1, why: 'Nobody waits that long.', topic: 'Reminders', brought: 'idea', ...more,
  })
  it('is kept with its order, and waits though it rests on no message', async () => {
    const d = idea()
    expect(decisions.open()).toMatchObject([{ id: d.id, kind: 'idea', order: 'Make the reminders come within two seconds.', brought: 'idea' }])
    decisions.stop(); decisions = await reopen()
    expect(decisions.open()).toMatchObject([{ id: d.id, order: 'Make the reminders come within two seconds.' }])
  })
  it('comes after what an agent waits for, whichever was first', () => {
    const d = idea(), asks = ask(docs, 'Drop the video?')
    expect(decisions.open().map((one) => one.id)).toEqual([asks.id, d.id])
  })
  it('stays as it is whatever they type to its agent, and whatever that writes', async () => {
    const d = idea()
    for (const words of ['yes', 'no, leave it', 'do something else']) { reader.write(site, 'person', words); await settled() }
    reader.write(site, 'agent', 'Done with that. Shall I go on?'); await settled()
    expect(decisions.get(d.id)!.how).toBeUndefined()
    expect(decisions.open().map((one) => one.id)).toEqual([d.id])
  })
  it('and a question of the same agent beside it is another one, also where both rest on one message', async () => {
    const asks = ask(site, 'Open the beta?'), d = idea({ message: asks.message })
    expect(decisions.open().map((one) => one.id)).toEqual([asks.id, d.id])
    reader.write(site, 'person', 'yes'); await settled()
    expect([decisions.get(asks.id)!.how, decisions.get(d.id)!.how]).toEqual(['typed', undefined])
  })
  it('is no question on its screen, waits for nobody while its agent is not there, and goes with it', async () => {
    Object.assign(reader.agent(site.id)!, { state: 'asking', question: { id: 'q1', text: 'Which one?', options: [] } })
    const d = idea()
    expect(d.screen).toBeUndefined()
    Object.assign(reader.agent(site.id)!, { state: 'stopped' })
    expect(decisions.open()).toEqual([])
  })
  it('stores no key that is in its order', () => { expect(idea({ order: 'Use sk-ant-api03-' + 'a'.repeat(40) + ' for it.' }).order).not.toContain('a'.repeat(40)) })
})
