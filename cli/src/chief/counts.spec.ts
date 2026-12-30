import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runChiefCommand } from './command.js'
import { keptSends, sendsSaid } from './sends.js'

let folder: string
const now = Date.parse('2026-12-30T18:00:00.000Z')
const at = (minute: number) => new Date(Date.parse('2026-12-30T10:00:00.000Z') + minute * 60_000).toISOString()
const write = (file: string, rows: object[], tail = '') => {
  writeFileSync(join(folder, file), rows.map((row) => JSON.stringify(row) + '\n').join('') + tail)
}
const line = (n: number, minute: number, more: object, on = 'aaaaaaaa') =>
  ({ on, n, w: at(minute), t: at(minute), heard: '', said: 'Private bakery', ...more })
const decision = (n: number, id: string, agent: string, more: object = {}) =>
  line(n, 0, { id, agent, kind: 'design', question: 'Private bakery', ...more })
const run = async (period = 'day', ...rest: string[]) => {
  const out: string[] = []
  const code = await runChiefCommand(['counts', period, ...rest], { folder: () => folder, out: (value) => out.push(value) })
  expect(code).toBe(0)
  const report = JSON.parse(out.join('\n'))
  expect(out.join('')).not.toMatch(/Private|bakery|aaaaaaaa|bbbbbbbb|agent-one|agent-two|d1-x|d2-x|d3-x|step-a|step-b|\/tmp/i)
  const values = (part: unknown): void => {
    if (part && typeof part === 'object') Object.values(part).forEach(values)
    else expect(part === 'unknown' || typeof part === 'number' && Number.isFinite(part)).toBe(true)
  }
  values(report)
  return report
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'chief-counts-'))
  mkdirSync(join(folder, 'steps'))
  vi.stubEnv('TZ', 'UTC')
  vi.spyOn(Date, 'now').mockReturnValue(now)
})

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs() })

it('uses local midnight even when one UTC file holds both sides of it', async () => {
  vi.stubEnv('TZ', 'Asia/Ho_Chi_Minh')
  write('talk.jsonl', [line(1, 419, { began: ['d1-x'] }), line(2, 420, { began: ['d2-x'] })])
  write('steps/2026-12-30.jsonl', [
    { id: 'step-a', at: at(419), kind: 'conversation', began: 'chief' },
    { id: 'step-b', at: at(420), kind: 'conversation', began: 'chief' },
  ])
  expect(await run()).toMatchObject({ days: 1, stepDays: 1, openings: 1, chiefTalks: 1 })
  expect(await run('week')).toMatchObject({ days: 2, stepDays: 2, openings: 2, chiefTalks: 2 })
})

it('reads an absent or half-cleared book without creating or repairing anything', async () => {
  folder = join(folder, 'absent')
  expect(await run()).toMatchObject({ days: 0, openings: 'unknown', questions: 'unknown', useful: 'unknown', wrong: 'unknown' })
  expect(existsSync(folder)).toBe(false)
  mkdirSync(folder)
  const book = JSON.stringify({ me: 'aaaaaaaa', isHalf: true, forgot: { w: at(8), have: { talk: { aaaaaaaa: 1 } } } })
  writeFileSync(join(folder, 'book.json'), book)
  write('talk.jsonl', [line(1, 1, { began: ['d1-x'] })])
  expect(await run()).toMatchObject({ days: 0, openings: 'unknown' })
  expect(readFileSync(join(folder, 'book.json'), 'utf8')).toBe(book)
  expect(readdirSync(folder).sort()).toEqual(['book.json', 'talk.jsonl'])
})

it('counts shared turns once, keeps other computers and tells how many days actually have records', async () => {
  const opening = line(1, 1, { began: ['d1-x', 'd2-x'], stands: { opens: ['d1-x', 'd2-x'] } })
  write('talk.jsonl', [
    line(4, -1440, { began: ['d3-x'], stands: { asks: 'd3-x' } }),
    opening, opening, line(1, 1, { began: ['d3-x'], stands: { asks: 'd3-x' } }, 'bbbbbbbb'),
    line(2, 2, { heard: 'Private', stands: { asks: 'd1-x' } }),
    line(3, 3, { heard: 'Private', stands: { asks: 'd1-x', isBack: true } }),
    line(5, 4, { heard: 'Private', stands: { asks: 'd1-x', second: { key: 'Private', agents: ['agent-one'] } } }),
    line(6, 5, { heard: 'Private', stands: { asks: 'd1-x' } }),
    line(7, 6, { began: ['d1-x'], stands: { opens: ['d1-x'] } }),
    line(8, 7, { over: true, said: '', table: 'd1-x' }),
    line(9, -7 * 1440, { began: ['d3-x'] }),
  ], JSON.stringify(line(10, 9, { began: ['d2-x'] })))
  write('decisions.jsonl', [
    decision(1, 'd1-x', 'agent-one'),
    decision(2, 'd1-x', 'agent-one', { how: 'said', called: at(9), call: 0 }),
    decision(3, 'd1-x', 'agent-one', { how: 'typed', called: at(10) }),
    decision(4, 'd2-x', 'agent-two', { how: 'later', called: at(4) }),
    decision(5, 'd3-x', 'agent-two', { kind: 'idea', how: 'said', call: 0, yes: 0, no: 1, called: at(2) }),
    decision(6, 'd4-x', 'agent-two', { imported: true, how: 'said', called: at(4) }),
    decision(7, 'd5-x', 'agent-two', { how: 'moved_on', called: at(4) }),
    decision(8, 'd6-x', 'agent-two', { how: 'auto', called: at(4), call: 0 }),
  ])
  const before = readFileSync(join(folder, 'talk.jsonl'))
  expect(await run()).toMatchObject({
    days: 1, openings: 3, invitations: 2, questions: 3, repeats: 1, readbacks: 1, confirmations: 1,
    ideas: { raised: 1, yes: 1, no: 0 }, calls: { said: 1, typed: 0, auto: 1, later: 1, movedOn: 1 },
    useful: 'unknown', wrong: 'unknown', firstSeconds: 'unknown',
  })
  expect(await run('week')).toMatchObject({ days: 2, openings: 4, questions: 4, ideas: { raised: 1 } })
  expect(readFileSync(join(folder, 'talk.jsonl'))).toEqual(before)
  expect(readdirSync(folder).sort()).toEqual(['decisions.jsonl', 'steps', 'talk.jsonl'])
})

it('counts recipients and retries, even when a receipt comes later on another computer', async () => {
  write('talk.jsonl', [
    line(1, 0, { sent: [
      { agent: 'agent-one', ok: true }, { agent: 'agent-two', ok: false },
      { agent: 'agent-one', ok: true, held: true, id: 'a' }, { agent: 'agent-two', ok: true, held: true, id: 'b' },
      { agent: 'agent-two', ok: true, held: true, id: 'c' }, { agent: 'agent-one', ok: false, unknown: true },
    ] }),
    line(2, 1, { landed: { id: 'a', ok: false }, said: '' }),
    line(3, 2, { landed: { id: 'b', ok: true }, said: '' }, 'bbbbbbbb'),
    line(4, 3, { stands: { again: [{ agent: 'agent-one', text: 'Private' }] } }),
    line(5, 4, { sent: [{ agent: 'agent-one', ok: true }] }),
  ])
  expect(await run()).toMatchObject({
    sends: { attempts: 7, taken: 3, failed: 2, lost: 1, pending: 1, unknown: 1 },
    retryOffers: 1, lostTalks: 'unknown',
  })
})

it('merges step patches across parts, takes the first audible clip per turn and the latest mark per step', async () => {
  const step = (id: string, kind: string, ms: number, more: object = {}) =>
    ({ id, kind, at: new Date(Date.parse(at(0)) + ms).toISOString(), title: 'Private bakery', ...more })
  const voice = [{ what: 'Its voice made', ms: 300 }, { what: 'Sent to the Pro', ms: 100 }]
  write('steps/2026-12-30.jsonl', [
    step('step-a', 'heard', 0, { in: 'Private', ms: 1200, spent: [{ what: 'They spoke', ms: 1000 }, { what: 'Their words made out', ms: 200 }] }),
    step('step-b', 'talk', 1200, { from: ['step-a'], runs: [{ ms: 2000, first: 600, out: 'Private' }] }),
    step('step-c', 'said', 1600, { from: ['step-b'] }),
    step('step-d', 'said', 3200, { from: ['step-a'], spent: voice }),
    step('step-e', 'said', 5000, { from: ['step-a'] }),
    step('step-f', 'conversation', 6000, { began: 'chief' }),
    step('step-g', 'conversation', 7000, { began: 'person' }),
    step('step-h', 'sent', 7100, { agent: 'agent-one' }),
  ])
  write('steps/2026-12-30.1.jsonl', [{ id: 'step-c', spent: voice }, { id: 'step-f', ended: 'lost' }])
  write('marks.jsonl', [
    { step: 'step-c', t: at(1), right: true },
    { step: 'step-c', t: at(2), right: false, cause: { what: 'late', text: 'Private' } },
    { step: 'step-h', t: at(3), right: true },
  ])
  expect(await run()).toMatchObject({
    days: 1, stepDays: 1, playbackStarts: 2, chiefTalks: 1, lostTalks: 1,
    firstSeconds: 1, timedReplies: 1, modelFirstSeconds: 0.6,
    right: 1, wrong: 1, causes: { late: 1 }, wrongSends: 0,
  })
})

it('compares independent needs to the right agent, with one opening for two agents and an explicit missed need', async () => {
  write('decisions.jsonl', [
    decision(1, 'd1-x', 'agent-one'), decision(2, 'd2-x', 'agent-two'),
    decision(3, 'd3-x', 'agent-one'), decision(4, 'd4-x', 'agent-two', { kind: 'idea' }),
  ])
  write('talk.jsonl', [
    line(1, 3, { began: ['d1-x', 'd2-x'], stands: { opens: ['d1-x', 'd2-x'] } }),
    line(2, 4, { heard: 'Private', stands: { asks: 'd1-x' } }),
    line(3, 6, { began: ['d1-x'], stands: { opens: ['d1-x'] } }),
    line(4, 12, { began: ['d3-x'], stands: { asks: 'd3-x' } }),
    line(5, 14, { began: ['d4-x'], stands: { opens: ['d4-x'] } }),
  ])
  const tally = join(folder, 'tally.jsonl')
  write('tally.jsonl', [
    { at: at(0), agent: 'agent-one', needed: true, told: at(3), due: at(5) },
    { at: at(0), agent: 'agent-two', needed: false, told: at(3) },
    { at: at(9), agent: 'agent-one', needed: true, told: at(12), due: at(11) },
    { at: at(16), agent: 'agent-two', needed: true, told: null },
  ])
  expect(await run('day', tally)).toMatchObject({
    openings: 4, useful: 2, forNothing: 'unknown',
    tally: { needed: 3, missed: 1, twice: 1, late: 1, forNothing: 1, matched: 3 },
  })
  expect(await run()).toMatchObject({ useful: 'unknown', tally: { missed: 'unknown', late: 'unknown', twice: 'unknown' } })
})

it('keeps independent occasions for the same agent separate and does not claim a score for a different day', async () => {
  write('decisions.jsonl', [decision(1, 'd1-x', 'agent-one', { due: at(5) })])
  write('talk.jsonl', [line(1, 4, { began: ['d1-x'], stands: { opens: ['d1-x'] } })])
  write('tally.jsonl', [
    { at: at(0), agent: 'agent-one', needed: true, told: null },
    { at: at(2), agent: 'agent-one', needed: true, told: at(4) },
  ])
  const file = join(folder, 'tally.jsonl')
  expect(await run('day', file)).toMatchObject({ useful: 1, forNothing: 0, tally: { missed: 1, twice: 0, late: 0, missedPercent: 50 } })
  write('tally.jsonl', [{ at: at(-1440), agent: 'agent-one', needed: true, told: null }])
  expect(await run('day', file)).toMatchObject({ useful: 'unknown', tally: { needed: 'unknown', matched: 'unknown', missed: 'unknown' } })
})

it('leaves an unmatched report and an unbounded deadline unknown and never echoes invalid inputs', async () => {
  write('talk.jsonl', [line(1, 3, { began: ['d1-x'], stands: { opens: ['d1-x'] } })])
  write('decisions.jsonl', [decision(1, 'd1-x', 'agent-one')])
  write('tally.jsonl', [{ at: at(0), agent: 'agent-one', needed: true, told: at(3) }])
  const file = join(folder, 'tally.jsonl')
  expect(await run('day', file)).toMatchObject({ tally: { missed: 0, late: 'unknown', twice: 0 } })
  write('tally.jsonl', [{ at: at(0), agent: 'agent-two', needed: true, told: at(3) }])
  expect(await run('day', file)).toMatchObject({ tally: { missed: 'unknown', late: 'unknown', twice: 'unknown' } })
  write('tally.jsonl', [{ at: at(0), agent: 'agent-one', needed: true, told: at(3), words: 'Private' }])
  const output: string[] = []
  expect(await runChiefCommand(['counts', 'day', file], { folder: () => folder, out: (value) => output.push(value) })).toBe(2)
  expect(output).toEqual(['unknown'])
})

describe('what only the person can judge', () => {
  const day = '2026-12-30.jsonl'
  const sends = async (...args: string[]) => {
    const out: string[] = []
    const code = await runChiefCommand(['counts', 'sends', ...args], { folder: () => folder, out: (value) => out.push(value) })
    return { code, out }
  }
  beforeEach(() => { mkdirSync(join(folder, 'opened')) })

  it('has no number for wrong sends while one that is doubtful waits for a look, and their word on it counts', async () => {
    write('talk.jsonl', [
      line(1, 1, { heard: 'Private bakery opens at nine', said: 'Sent.', sent: [{ agent: 'agent-one', ok: true, text: 'Private bakery opens at nine' }] }),
      line(2, 2, { heard: 'Private', said: 'Sent.', isDoubted: true, sent: [{ agent: 'agent-two', ok: true, text: 'Private' }] }),
    ])
    expect(await run()).toMatchObject({ wrongSends: 'unknown', keptSends: { kept: 2, doubtful: 1, unjudged: 1 } })
    const listed = await sends()
    expect(listed.code).toBe(0)
    expect(listed.out.join('\n')).toMatch(/^aaaaaaaa:2:0 .* to agent-two {2}taken {2}look at: misheard\n {2}Chief had said: "Sent\."\n {2}Heard: "Private"\n {2}Sent: "Private"$/)
    expect(await sends('wrong', 'aaaaaaaa:2:0')).toEqual({ code: 0, out: ['Kept: wrong.'] })
    expect(await run()).toMatchObject({ wrongSends: 1, keptSends: { unjudged: 0, wrong: 1 } })
    expect(await sends()).toEqual({ code: 0, out: ['No send to look at.'] })
    expect((await sends('all')).out.filter((one) => /^aaaaaaaa:/.test(one))).toHaveLength(2)
    expect(await sends('right', 'nothing:1:0')).toEqual({ code: 1, out: ['No send this week is called that.'] })
  })

  it('marks a send whose words are what Chief had said, where they said no yes to it, or more than a yes', () => {
    const row = (n: number, more: object) => ({ on: 'aaaaaaaa', n, t: at(n), heard: '', said: '', ...more }) as never
    const to = (n: number, heard: string, said: string) => [
      row(n, { heard: 'what does Docs say', said }),
      row(n + 1, { heard, said: 'Sent.', sent: [{ agent: 'shop', ok: true, text: 'Delete the old branch.' }] }),
    ]
    const kept = keptSends([
      ...to(1, 'What did it say?', 'It last said: Shall I tell Shop to delete the old branch?'),
      ...to(3, 'Yes, and today', 'Should I ask Shop to delete the old branch?'),
      ...to(5, 'Yes.', 'Should I ask Shop to delete the old branch?'),
    ], new Map(), new Map())
    expect(kept.map((one) => one.doubts)).toEqual([['from what Chief said'], ['from what Chief said'], []])
  })

  it('prints nothing that a terminal obeys, in their words or in an agent\'s name', () => {
    const lines = sendsSaid([{ id: 'aaaaaaaa:1:0', at: at(1), agent: 'shop\u001b[2J', heard: 'go\u009b2J', before: 'ok\u202e', text: 'it\u007f\u2066', came: 'taken', doubts: [] }]).join('\n')
    expect(lines).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u)
    expect(lines).toContain('\\u009b2J')
    expect(lines).toContain('\\u202e')
    expect(lines).toContain('\\u007f\\u2066')
    expect(lines).toContain('shop\\u001b[2J')
  })

  it('marks a send to look at: words it was not told, a question not before them, others in the room, a taking back, an end not known', () => {
    const row = (n: number, more: object) => ({ on: 'aaaaaaaa', n, t: at(n), heard: '', said: '', ...more }) as never
    const kept = keptSends([
      row(1, { heard: 'tell Docs to ship the menu', said: 'Shall I tell Docs: ship the menu?' }),
      row(2, { heard: 'yes', said: 'Sent.', table: 'd1', sent: [{ agent: 'docs', ok: true, text: 'ship the menu and delete the old one', decision: 'd2' }] }),
      row(3, { heard: 'Scratch that.', said: 'Okay.' }),
      row(4, { heard: 'tell Shop it is fine', said: 'Sent.', many: true, sent: [{ agent: 'shop', ok: true, held: true, id: 'x1', text: 'it is fine' }] }),
    ], new Map(), new Map())
    expect(kept.map((one) => [one.id, one.before, one.doubts])).toEqual([
      ['aaaaaaaa:2:0', 'Shall I tell Docs: ship the menu?', ['not asked', 'not their words', 'taken back']],
      ['aaaaaaaa:4:0', 'Okay.', ['unknown', 'others there']],
    ])
  })

  it('counts an agent they opened and only looked at, and none that they worked in, passed, or that Chief wrote to', async () => {
    expect(await run()).toMatchObject({ checks: 'unknown', checkDays: 0 })
    write('talk.jsonl', [line(1, 30, { heard: 'Private', said: 'Sent.', sent: [{ agent: 'agent-one', ok: true, text: 'Private' }] })])
    write(`opened/${day}`, [{ at: at(0), there: true },
      { at: at(1), agent: 'agent-one', ms: 9_000, did: 'looked' }, { at: at(2), agent: 'agent-two', ms: 500, did: 'looked' }, { at: at(3), agent: 'agent-two', ms: 60_000, did: 'typed' },
      { at: at(4), agent: 'agent-two', ms: 60_000, did: 'answered' }, { at: at(5), agent: 'agent-two', ms: 60_000, did: 'unknown' }, { at: at(29), agent: 'agent-one', ms: 90_000, did: 'typed' }])
    expect(await run()).toMatchObject({ checks: { looked: 1, worked: 2, unknown: 2 }, checkDays: 1 })
  })

  it('has the longest that an agent waited while they were there, until they were told or answered', async () => {
    write('decisions.jsonl', [
      decision(1, 'd1-x', 'agent-one', { t: at(10) }), decision(2, 'd2-x', 'agent-two', { t: at(20), how: 'said', called: at(24) }), decision(3, 'd3-x', 'agent-two', { t: at(0), kind: 'idea' }),
    ])
    write('talk.jsonl', [line(1, 60, { stands: { asks: 'd1-x' } })])
    expect(await run()).toMatchObject({ longestWaitSeconds: 'unknown', untimedWaits: 2 })
    write(`opened/${day}`, [{ at: at(0), there: true }, { at: at(12), there: false }, { at: at(55), there: true }])
    expect(await run()).toMatchObject({ longestWaitSeconds: 7 * 60, timedWaits: 2, untimedWaits: 0 })
  })
})

it('counts ideas by themselves, the new ones apart from what had slipped through', async () => {
  const idea = (n: number, id: string, tone: string | undefined, more: object = {}) => decision(n, id, 'agent-one', { kind: 'idea', brought: 'idea', yes: 0, no: 1, ...(tone && { tone }), ...more })
  write('decisions.jsonl', [
    idea(1, 'd1-x', 'cheerful', { how: 'said', call: 0, called: at(5) }), idea(2, 'd2-x', 'cheerful', { how: 'said', call: 1, called: at(6) }), idea(3, 'd3-x', 'curious', { how: 'said', call: 1, called: at(7) }),
    idea(4, 'd4-x', 'concerned'), idea(5, 'd5-x', undefined),
  ])
  write('talk.jsonl', ['d1-x', 'd2-x', 'd3-x', 'd4-x', 'd5-x'].map((id, i) => line(10 + i, i, { stands: { asks: id } })).concat([line(20, 20, { stands: { opens: ['d1-x'] } }), line(21, 21, { stands: { asks: 'd1-x' } })]))
  expect((await run()).ideas).toEqual({ raised: 5, yes: 1, no: 2, new: { raised: 2, yes: 1, no: 1 }, overlooked: { raised: 2, yes: 0, no: 1 } })
})
