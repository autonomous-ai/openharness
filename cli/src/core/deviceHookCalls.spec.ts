import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createDeviceHookCalls, HELD_QUESTION_BOUNDS, parseInboxPoll, parseQuestionCall, type DeviceHookPort, type HeldQuestion, type InboxAnswer,
  type InboxPoll, type QuestionHold, type QuestionHoldAnswer,
} from './deviceHookCalls.js'

/** A devices port whose answers the test gives, one pending call per request. */
function fakeDevices() {
  const polls: Array<{ poll: InboxPoll; resolve(a: InboxAnswer): void; reject(e: Error): void }> = []
  const holds: Array<{ hold: QuestionHold; resolve(a: QuestionHoldAnswer): void; reject(e: Error): void }> = []
  const port: DeviceHookPort = {
    inboxPoll: vi.fn((poll: InboxPoll) =>
      new Promise<InboxAnswer>((resolve, reject) => { polls.push({ poll, resolve, reject }) })),
    inboxGone: vi.fn(),
    questionHold: vi.fn((hold: QuestionHold) =>
      new Promise<QuestionHoldAnswer>((resolve, reject) => { holds.push({ hold, resolve, reject }) })),
    questionGone: vi.fn(),
    questionAnswered: vi.fn(),
  }
  return { port, polls, holds }
}

function setup() {
  const devices = fakeDevices()
  let n = 0
  const calls = createDeviceHookCalls({ ready: () => true, devices: () => devices.port, newId: () => `id-${++n}` })
  return { ...devices, calls }
}

const live = () => new AbortController().signal
/** Lets every settled promise run its callbacks, with no timer. */
const flush = () => new Promise((resolve) => setImmediate(resolve))

/** One question as Claude Code's AskUserQuestion asks it (checked by hand on 26 Nov, the design's "Checked first"). */
const QUESTION: HeldQuestion = {
  question: 'Which database for the tests?', header: 'Database',
  options: [{ label: 'SQLite', description: 'One file, no server' }, { label: 'Postgres' }], multiSelect: false,
}
/** A held `ask` as the plugin's client posts it. */
const hold = (over: Record<string, unknown> = {}) => ({ engine: 'claude', sessionId: 's1', cwd: '/work/api', questions: [QUESTION], ...over })
const answered = (over: Record<string, unknown> = {}) => ({ engine: 'claude', sessionId: 's1', answered: true, ...over })
/** Every string of a held question at its bound, in units of UTF-16 as the bounds count them. */
const at = (max: number) => 'q'.repeat(max)
const FULL: HeldQuestion[] = Array.from({ length: HELD_QUESTION_BOUNDS.questions }, (_q, i) => ({
  question: `${i}${at(HELD_QUESTION_BOUNDS.question - 1)}`, header: at(HELD_QUESTION_BOUNDS.header),
  options: Array.from({ length: HELD_QUESTION_BOUNDS.options }, (_o, j) => ({
    label: `${j}${at(HELD_QUESTION_BOUNDS.label - 1)}`, description: at(HELD_QUESTION_BOUNDS.description),
  })),
  multiSelect: i % 2 === 1,
}))
/** The promise's answer once it settles; `undefined` while it waits. */
function track<T>(answer: Promise<T>) {
  const state: { value?: T } = {}
  void answer.then((value) => { state.value = value })
  return state
}

describe('parseInboxPoll', () => {
  it('parses a poll, and keeps only its session', () => {
    expect(parseInboxPoll({ sessionId: 's1', text: 'x' })).toEqual({ sessionId: 's1' })
  })
})

// The dial only shows a waiting prompt (docs/specs/2026-11-13-device-claude-orca.md): the core holds no approval for it.
describe('createDeviceHookCalls: no approvals', () => {
  // A held question is the one answer path (docs/superpowers/specs/2026-11-26-harness-max-notify-reply-design.md), and it
  // is AskUserQuestion's alone: the client posts nothing else, and the parse takes no tool or command.
  it('has the inbox and the held question alone, and holds no approval', () => {
    const { calls } = setup()
    expect(Object.keys(calls).sort()).toEqual(['onInbox', 'onQuestion', 'open', 'watching'])
    expect(calls.open()).toStrictEqual({ polls: 0, holds: 0 })
  })
})

describe('createDeviceHookCalls: inbox', () => {
  it('rejects a missing or 129-character sessionId', async () => {
    const { calls, port } = setup()
    for (const body of [{}, { sessionId: '' }, { sessionId: 'x'.repeat(129) }, { sessionId: 's\n1' }, null, ['s1']]) {
      expect(await calls.onInbox(body, live())).toBe('invalid')
    }
    expect(port.inboxPoll).not.toHaveBeenCalled()
  })

  it('a newer poll answers the older off and tells inboxGone for it', async () => {
    const { calls, port, polls } = setup()
    const olderClient = new AbortController()
    const older = calls.onInbox({ sessionId: 's1' }, olderClient.signal)
    const newer = calls.onInbox({ sessionId: 's1' }, live())
    expect(await older).toBe('off')
    expect(port.inboxGone).toHaveBeenCalledTimes(1)
    expect(port.inboxGone).toHaveBeenCalledWith('id-1')
    expect(port.inboxPoll).toHaveBeenNthCalledWith(2, { pollId: 'id-2', sessionId: 's1' })
    expect(calls.open().polls).toBe(1)

    olderClient.abort()
    polls[0].resolve({ text: 'late' })
    await flush()
    expect(port.inboxGone).toHaveBeenCalledTimes(1)
    expect(calls.open().polls).toBe(1)

    polls[1].resolve({ text: 'hello' })
    expect(await newer).toEqual({ text: 'hello' })
    expect(calls.open().polls).toBe(0)
  })

  it('the 65th open poll is off', async () => {
    const { calls, port } = setup()
    for (let i = 0; i < 64; i += 1) void calls.onInbox({ sessionId: `s${i}` }, live())
    expect(await calls.onInbox({ sessionId: 's64' }, live())).toBe('off')
    expect(port.inboxPoll).toHaveBeenCalledTimes(64)
    // A newer poll for a session already open takes the older's place, so it is held even at the bound.
    void calls.onInbox({ sessionId: 's0' }, live())
    expect(port.inboxPoll).toHaveBeenCalledTimes(65)
    expect(calls.open().polls).toBe(64)
  })

  it('the client going first tells inboxGone', async () => {
    const { calls, port, polls } = setup()
    const client = new AbortController()
    const answer = calls.onInbox({ sessionId: 's1' }, client.signal)
    client.abort()
    expect(await answer).toBe('off')
    expect(port.inboxGone).toHaveBeenCalledTimes(1)
    expect(port.inboxGone).toHaveBeenCalledWith('id-1')
    expect(calls.open().polls).toBe(0)

    polls[0].resolve({ text: 'late' })
    await flush()
    expect(port.inboxGone).toHaveBeenCalledTimes(1)
  })

  it('a client already gone is off, and nothing is forwarded', async () => {
    const { calls, port } = setup()
    const client = new AbortController()
    client.abort()
    expect(await calls.onInbox({ sessionId: 's1' }, client.signal)).toBe('off')
    expect(port.inboxPoll).not.toHaveBeenCalled()
  })

  it('answers the text, or {} when the hold ran out', async () => {
    const { calls, polls } = setup()
    const spoken = calls.onInbox({ sessionId: 's1' }, live())
    const quiet = calls.onInbox({ sessionId: 's2' }, live())
    polls[0].resolve({ text: 'run the tests' })
    polls[1].resolve({})
    expect(await spoken).toEqual({ text: 'run the tests' })
    expect(await quiet).toEqual({})
  })

  it('an off answer and a call that rejects are off', async () => {
    const { calls, polls } = setup()
    const off = calls.onInbox({ sessionId: 's1' }, live())
    const failed = calls.onInbox({ sessionId: 's2' }, live())
    polls[0].resolve({ text: 'ignored', off: true })
    polls[1].reject(new Error('devices gone'))
    expect(await off).toBe('off')
    expect(await failed).toBe('off')
    expect(calls.open()).toEqual({ polls: 0, holds: 0 })
  })

  it('a text over 20,000 characters or not a string is {}', async () => {
    const { calls, polls } = setup()
    const texts: unknown[] = ['x'.repeat(20_001), '', 42, null, 'x'.repeat(20_000), 'x'.repeat(10_000)]
    const answers = texts.map((_text, i) => calls.onInbox({ sessionId: `s${i}` }, live()))
    texts.forEach((text, i) => polls[i].resolve({ text } as InboxAnswer))
    expect(await Promise.all(answers)).toEqual([{}, {}, {}, {}, { text: 'x'.repeat(20_000) }, { text: 'x'.repeat(10_000) }])
  })
})

describe('parseQuestionCall', () => {
  it('parses a hold, keeping only the fields it knows, at every depth', () => {
    const body = {
      ...hold(), transcriptPath: '/t/s1.jsonl', tool_name: 'Bash',
      questions: [{ ...QUESTION, extra: 1, options: [{ label: 'SQLite', description: 'One file, no server', preview: 'x' }, { label: 'Postgres', x: 2 }] }],
    }
    expect(parseQuestionCall(body)).toStrictEqual({ kind: 'hold', engine: 'claude', sessionId: 's1', cwd: '/work/api', questions: [QUESTION] })
    // No cwd, no header, no description: each is optional, and absent stays absent.
    const bare = { question: 'Go on?', options: [{ label: 'Yes' }], multiSelect: true }
    expect(parseQuestionCall({ engine: 'claude', sessionId: 's1', questions: [bare] }))
      .toStrictEqual({ kind: 'hold', engine: 'claude', sessionId: 's1', questions: [bare] })
  })

  it('parses the terminal\'s answer, keeping only its session', () => {
    expect(parseQuestionCall(answered({ cwd: '/work/api', answers: { 'Which database for the tests?': 'SQLite' } })))
      .toStrictEqual({ kind: 'answered', engine: 'claude', sessionId: 's1' })
  })

  it('takes every bound at its limit: 4 questions of 4 options, each string as long as it may be', () => {
    const sessionId = at(HELD_QUESTION_BOUNDS.sessionId)
    const cwd = at(HELD_QUESTION_BOUNDS.cwd)
    expect(parseQuestionCall(hold({ sessionId, cwd, questions: FULL }))).toStrictEqual({ kind: 'hold', engine: 'claude', sessionId, cwd, questions: FULL })
    expect(parseQuestionCall(answered({ sessionId }))).toStrictEqual({ kind: 'answered', engine: 'claude', sessionId })
    // Counted in UTF-16 units, not bytes: a label of 200 Vietnamese letters is 600 bytes and still at its bound.
    const label = 'ữ'.repeat(HELD_QUESTION_BOUNDS.label)
    expect(parseQuestionCall(hold({ questions: [{ ...QUESTION, options: [{ label }] }] }))).not.toBeNull()
  })

  it('refuses a hold one past any bound, or with nothing to ask', () => {
    const first = FULL[0]
    const over = (field: 'question' | 'header', max: number) => [{ ...first, [field]: at(max + 1) }]
    const overOption = (field: 'label' | 'description', max: number) => [{ ...first, options: [{ ...first.options[0], [field]: at(max + 1) }] }]
    for (const body of [
      hold({ questions: [...FULL, FULL[0]] }),
      hold({ questions: [] }),
      hold({ questions: [{ ...first, options: [...first.options, first.options[0]] }] }),
      hold({ questions: [{ ...first, options: [] }] }),
      hold({ questions: over('question', HELD_QUESTION_BOUNDS.question) }),
      hold({ questions: over('header', HELD_QUESTION_BOUNDS.header) }),
      hold({ questions: overOption('label', HELD_QUESTION_BOUNDS.label) }),
      hold({ questions: overOption('description', HELD_QUESTION_BOUNDS.description) }),
      hold({ sessionId: at(HELD_QUESTION_BOUNDS.sessionId + 1) }),
      hold({ cwd: at(HELD_QUESTION_BOUNDS.cwd + 1) }),
      answered({ sessionId: at(HELD_QUESTION_BOUNDS.sessionId + 1) }),
      // A question or a label that says nothing, or no session.
      hold({ questions: [{ ...QUESTION, question: '' }] }),
      hold({ questions: [{ ...QUESTION, options: [{ label: '' }] }] }),
      hold({ sessionId: '' }),
      answered({ sessionId: '' }),
    ]) expect(parseQuestionCall(body), JSON.stringify(body).slice(0, 120)).toBeNull()
  })

  // Each would reach the Max's screen or Claude Code's dialog: the client strips them, so one here is a forged body.
  it('refuses a control character in any string, U+0000 to U+001F and U+007F', () => {
    for (const control of ['\u0000', '\n', '\r', '\t', '\u001b', '\u001f', '\u007f']) {
      const bad = `api${control}fix`
      for (const body of [
        hold({ sessionId: bad }),
        hold({ cwd: bad }),
        hold({ questions: [{ ...QUESTION, question: bad }] }),
        hold({ questions: [{ ...QUESTION, header: bad }] }),
        hold({ questions: [{ ...QUESTION, options: [{ label: bad }] }] }),
        hold({ questions: [{ ...QUESTION, options: [{ label: 'SQLite', description: bad }] }] }),
        answered({ sessionId: bad }),
      ]) expect(parseQuestionCall(body), JSON.stringify(body)).toBeNull()
    }
    // U+0080 and past are a person's text, not control characters by this rule.
    expect(parseQuestionCall(hold({ questions: [{ ...QUESTION, question: 'Cơ sở dữ liệu nào?\u0080' }] }))).not.toBeNull()
  })

  it('refuses anything but Claude Code\'s shape', () => {
    for (const body of [
      null, [], 'hold', 42,
      hold({ engine: undefined }), hold({ engine: 'codex' }), answered({ engine: 'cursor' }),
      hold({ sessionId: 7 }), hold({ cwd: 7 }), hold({ questions: undefined }), hold({ questions: QUESTION }),
      hold({ questions: [null] }), hold({ questions: ['Which database?'] }),
      hold({ questions: [{ ...QUESTION, multiSelect: undefined }] }), hold({ questions: [{ ...QUESTION, multiSelect: 'false' }] }),
      hold({ questions: [{ ...QUESTION, header: 7 }] }), hold({ questions: [{ ...QUESTION, options: 'SQLite' }] }),
      hold({ questions: [{ ...QUESTION, options: [null] }] }), hold({ questions: [{ ...QUESTION, options: ['SQLite'] }] }),
      hold({ questions: [{ ...QUESTION, options: [{ label: 'SQLite', description: 7 }] }] }),
      // The answer's flag is true or absent; a hold that also says it was answered is neither shape.
      answered({ answered: false }), answered({ answered: 'yes' }), hold({ answered: true }),
    ]) expect(parseQuestionCall(body), JSON.stringify(body)).toBeNull()
  })
})

describe('createDeviceHookCalls: held question', () => {
  it('refuses a body the parse refuses, forwarding nothing', async () => {
    const { calls, port } = setup()
    for (const body of [{}, null, hold({ questions: [] }), hold({ sessionId: 's\n1' }), answered({ answered: false })]) {
      expect(await calls.onQuestion(body, live())).toBe('invalid')
    }
    expect(port.questionHold).not.toHaveBeenCalled()
    expect(port.questionAnswered).not.toHaveBeenCalled()
  })

  it('forwards a hold under an id of the core\'s own, as it parsed it, and answers what the devices answered', async () => {
    const { calls, port, holds } = setup()
    const asked = calls.onQuestion({ ...hold(), holdId: 'forged', transcriptPath: '/t/s1.jsonl' }, live())
    expect(port.questionHold).toHaveBeenCalledWith({ holdId: 'id-1', engine: 'claude', sessionId: 's1', cwd: '/work/api', questions: [QUESTION] })
    expect(calls.open().holds).toBe(1)
    holds[0].resolve({ answers: ['SQLite'] })
    expect(await asked).toEqual({ answers: ['SQLite'] })
    expect(calls.open().holds).toBe(0)
    expect(port.questionGone).not.toHaveBeenCalled()
  })

  it('off at once when not ready, for a hold and for the terminal\'s answer', async () => {
    const { port } = fakeDevices()
    const devices = vi.fn(() => port)
    const notReady = createDeviceHookCalls({ ready: () => false, devices, newId: () => 'id' })
    expect(await notReady.onQuestion(hold(), live())).toBe('off')
    expect(await notReady.onQuestion(answered(), live())).toBe('off')
    expect(devices).not.toHaveBeenCalled()
    const noPort = createDeviceHookCalls({ ready: () => true, devices: () => undefined, newId: () => 'id' })
    expect(await noPort.onQuestion(hold(), live())).toBe('off')
    expect(await noPort.onQuestion(answered(), live())).toBe('off')
    expect(port.questionHold).not.toHaveBeenCalled()
    expect(port.questionAnswered).not.toHaveBeenCalled()
  })

  // Esc in the terminal, or Claude Code quitting, kills the hook: its request closes (the design's "Checked first", 4).
  it('the client going first tells questionGone once, and drops the devices\' late answer', async () => {
    const { calls, port, holds } = setup()
    const client = new AbortController()
    const asked = calls.onQuestion(hold(), client.signal)
    client.abort()
    expect(await asked).toBe('off')
    expect(port.questionGone).toHaveBeenCalledTimes(1)
    expect(port.questionGone).toHaveBeenCalledWith('id-1')
    expect(calls.open().holds).toBe(0)

    holds[0].resolve({ answers: ['SQLite'] })
    await flush()
    client.abort()
    expect(port.questionGone).toHaveBeenCalledTimes(1)
    expect(calls.open().holds).toBe(0)
  })

  it('a client already gone is off, and nothing is forwarded', async () => {
    const { calls, port } = setup()
    const client = new AbortController()
    client.abort()
    expect(await calls.onQuestion(hold(), client.signal)).toBe('off')
    expect(port.questionHold).not.toHaveBeenCalled()
  })

  // Claude Code asks one question at a time in a session: an older hold is a dialog that ended with no word (an old
  // plugin with no PostToolUse), so the newer one takes its place as a newer poll does.
  it('a newer hold for the session answers the older off and tells questionGone for it', async () => {
    const { calls, port, holds } = setup()
    const older = calls.onQuestion(hold(), live())
    const newer = calls.onQuestion(hold(), live())
    expect(await older).toBe('off')
    expect(port.questionGone).toHaveBeenCalledTimes(1)
    expect(port.questionGone).toHaveBeenCalledWith('id-1')
    expect(port.questionHold).toHaveBeenNthCalledWith(2, expect.objectContaining({ holdId: 'id-2', sessionId: 's1' }))
    expect(calls.open().holds).toBe(1)

    holds[0].resolve({ answers: ['late'] })
    holds[1].resolve({ answers: ['Postgres'] })
    expect(await newer).toEqual({ answers: ['Postgres'] })
    expect(port.questionGone).toHaveBeenCalledTimes(1)
  })

  it('the 65th open hold is off', async () => {
    const { calls, port } = setup()
    for (let i = 0; i < 64; i += 1) void calls.onQuestion(hold({ sessionId: `s${i}` }), live())
    expect(await calls.onQuestion(hold({ sessionId: 's64' }), live())).toBe('off')
    expect(port.questionHold).toHaveBeenCalledTimes(64)
    void calls.onQuestion(hold({ sessionId: 's0' }), live())
    expect(port.questionHold).toHaveBeenCalledTimes(65)
    expect(calls.open().holds).toBe(64)
  })

  it('answers each question in the order asked, and anything but one answer a question within its bound is off', async () => {
    const { calls, holds } = setup()
    const two = hold({ questions: [QUESTION, { ...QUESTION, question: 'Which runner?', multiSelect: true }] })
    const longest = at(HELD_QUESTION_BOUNDS.answer)
    const answers: unknown[] = [
      ['SQLite', 'vitest, jest'], [longest, 'Postgres'],
      ['SQLite'], ['SQLite', 'vitest', 'more'], ['SQLite', ''], ['SQLite', 7], ['SQLite', null], [`${longest}x`, 'Postgres'],
      ['SQLite', 'vitest\u0000'], 'SQLite', { 'Which database for the tests?': 'SQLite' }, undefined,
    ]
    const asked = answers.map((_a, i) => calls.onQuestion({ ...two, sessionId: `s${i}` }, live()))
    answers.forEach((value, i) => holds[i].resolve({ answers: value } as QuestionHoldAnswer))
    expect(await Promise.all(asked)).toEqual([
      { answers: ['SQLite', 'vitest, jest'] }, { answers: [longest, 'Postgres'] },
      'off', 'off', 'off', 'off', 'off', 'off', 'off', 'off', 'off', 'off',
    ])
  })

  it('an off answer and a call that rejects are off', async () => {
    const { calls, holds, port } = setup()
    const off = calls.onQuestion(hold(), live())
    const failed = calls.onQuestion(hold({ sessionId: 's2' }), live())
    holds[0].resolve({ off: true })
    holds[1].reject(new Error('devices gone'))
    expect(await off).toBe('off')
    expect(await failed).toBe('off')
    expect(calls.open()).toEqual({ polls: 0, holds: 0 })
    expect(port.questionGone).not.toHaveBeenCalled()
  })

  // The person answered in the terminal (PostToolUse): the devices close the session's hold and answer it off themselves,
  // so the core ends nothing, and tells no questionGone, which would close it as Esc does, with no toast.
  it('forwards the terminal\'s answer to questionAnswered at once, and leaves the session\'s hold to the devices', async () => {
    const { calls, port, holds } = setup()
    const asked = calls.onQuestion(hold(), live())
    expect(await calls.onQuestion(answered({ cwd: '/work/api' }), live())).toEqual({ ok: true })
    expect(port.questionAnswered).toHaveBeenCalledTimes(1)
    expect(port.questionAnswered).toHaveBeenCalledWith({ engine: 'claude', sessionId: 's1' })
    expect(calls.open().holds).toBe(1)
    expect(port.questionGone).not.toHaveBeenCalled()

    holds[0].resolve({ off: true })
    expect(await asked).toBe('off')
    expect(port.questionGone).not.toHaveBeenCalled()
    // An answer for a session with no hold is forwarded too: the devices know which they hold.
    expect(await calls.onQuestion(answered({ sessionId: 's9' }), live())).toEqual({ ok: true })
    expect(port.questionAnswered).toHaveBeenLastCalledWith({ engine: 'claude', sessionId: 's9' })
  })
})

// Answered 503 at once with no dial, the mod asked again only a minute later, so words said right after a dial was
// plugged in waited 5 s for a poll that did not come (Diego, CLI 0.6.90).
describe('createDeviceHookCalls: no dial watching', () => {
  afterEach(() => { vi.useRealTimers() })

  /** Calls whose dial starts watching at `watch`, as the devices tell the core (core/main.ts `dialWatching`). */
  function unwatched() {
    const devices = fakeDevices()
    let ready = false
    let n = 0
    const calls = createDeviceHookCalls({ ready: () => ready, devices: () => devices.port, newId: () => `id-${++n}` })
    return { ...devices, calls, watch: () => { ready = true; calls.watching() } }
  }

  it('holds the poll 25 s and answers {}, never asking for the devices', async () => {
    vi.useFakeTimers()
    const { port } = fakeDevices()
    const devices = vi.fn(() => port)
    const calls = createDeviceHookCalls({ ready: () => false, devices, newId: () => 'id' })
    const poll = track(calls.onInbox({ sessionId: 's1' }, live()))
    await vi.advanceTimersByTimeAsync(24_999)
    expect(poll.value).toBeUndefined()
    expect(calls.open()).toEqual({ polls: 1, holds: 0 })
    await vi.advanceTimersByTimeAsync(1)
    expect(poll.value).toEqual({})
    expect(calls.open()).toEqual({ polls: 0, holds: 0 })
    expect(devices).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('holds the poll as well when a dial watches and the devices are not there', async () => {
    vi.useFakeTimers()
    const calls = createDeviceHookCalls({ ready: () => true, devices: () => undefined, newId: () => 'id' })
    const poll = track(calls.onInbox({ sessionId: 's1' }, live()))
    await vi.advanceTimersByTimeAsync(24_999)
    expect(poll.value).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(poll.value).toEqual({})
  })

  it('a dial that starts watching ends every held poll at once with {}, and the next poll reaches the devices', async () => {
    vi.useFakeTimers()
    const { calls, port, watch } = unwatched()
    const s1 = track(calls.onInbox({ sessionId: 's1' }, live()))
    const s2 = track(calls.onInbox({ sessionId: 's2' }, live()))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(port.inboxPoll).not.toHaveBeenCalled()
    watch()
    await vi.advanceTimersByTimeAsync(0)
    expect(s1.value).toEqual({})
    expect(s2.value).toEqual({})
    expect(calls.open()).toEqual({ polls: 0, holds: 0 })
    expect(vi.getTimerCount()).toBe(0)
    void calls.onInbox({ sessionId: 's1' }, live())
    expect(port.inboxPoll).toHaveBeenCalledWith({ pollId: 'id-1', sessionId: 's1' })
  })

  // The mod takes {} sooner than 1 s for no hold, and asks again only a minute later (harness-device's HELD_MS).
  it('a poll under 1.5 s old when the dial starts watching ends once it is 1.5 s old', async () => {
    vi.useFakeTimers()
    const { calls, watch } = unwatched()
    const poll = track(calls.onInbox({ sessionId: 's1' }, live()))
    await vi.advanceTimersByTimeAsync(500)
    watch()
    await vi.advanceTimersByTimeAsync(999)
    expect(poll.value).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(poll.value).toEqual({})
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a client that goes ends its hold and its timer, before the dial watches or after, and tells the devices nothing', async () => {
    vi.useFakeTimers()
    const { calls, port, watch } = unwatched()
    const before = new AbortController()
    const first = calls.onInbox({ sessionId: 's1' }, before.signal)
    before.abort()
    expect(await first).toBe('off')
    expect(vi.getTimerCount()).toBe(0)
    const after = new AbortController()
    const second = calls.onInbox({ sessionId: 's1' }, after.signal)
    watch()
    after.abort()
    expect(await second).toBe('off')
    expect(vi.getTimerCount()).toBe(0)
    expect(calls.open()).toEqual({ polls: 0, holds: 0 })
    expect(port.inboxGone).not.toHaveBeenCalled()
  })

  it('a newer poll for the session takes a held one\'s place: the older is off, and one timer is left', async () => {
    vi.useFakeTimers()
    const { calls } = unwatched()
    const older = calls.onInbox({ sessionId: 's1' }, live())
    const newer = track(calls.onInbox({ sessionId: 's1' }, live()))
    expect(await older).toBe('off')
    expect(calls.open()).toEqual({ polls: 1, holds: 0 })
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(25_000)
    expect(newer.value).toEqual({})
  })

  it('holds 64 polls at most, one timer each: the 65th is off', async () => {
    vi.useFakeTimers()
    const { calls } = unwatched()
    for (let i = 0; i < 64; i += 1) void calls.onInbox({ sessionId: `s${i}` }, live())
    expect(vi.getTimerCount()).toBe(64)
    expect(await calls.onInbox({ sessionId: 's64' }, live())).toBe('off')
    expect(calls.open()).toEqual({ polls: 64, holds: 0 })
  })
})

describe('createDeviceHookCalls: counts', () => {
  afterEach(() => { vi.useRealTimers() })

  const REFUSED = '[devices] a dial hook call was refused; more are counted once a minute'
  const OVER = '[devices] a dial hook call was over the bound; more are counted once a minute'

  // Counts only, as the paneless events' lines (core/observedHook.ts): a forged or flooding hook is seen, and what it said is not.
  it('says the first refused call and the first over the bound at once, the minute\'s count only if more came; a poll held with no dial is not counted', async () => {
    vi.useFakeTimers()
    const log = vi.fn()
    const { port } = fakeDevices()
    let ready = false
    let n = 0
    const calls = createDeviceHookCalls({ ready: () => ready, devices: () => port, newId: () => `id-${++n}`, log })
    void calls.onInbox({ sessionId: 's1' }, live())
    vi.advanceTimersByTime(60_000)
    expect(log).not.toHaveBeenCalled()

    ready = true
    expect(await calls.onInbox({ sessionId: 'secret\nsession' }, live())).toBe('invalid')
    expect(log.mock.calls).toEqual([[REFUSED]])
    expect(await calls.onInbox({ sessionId: 'secret-session'.repeat(10) }, live())).toBe('invalid')
    for (let i = 0; i < 64; i += 1) void calls.onInbox({ sessionId: `poll-${i}` }, live())
    expect(await calls.onInbox({ sessionId: 'poll-64' }, live())).toBe('off')
    expect(log.mock.calls).toEqual([[REFUSED], [OVER]])
    vi.advanceTimersByTime(60_000)
    expect(log.mock.calls[2]).toEqual(['[devices] dial hook calls in the last minute: 1 refused, 0 over the bound'])
    vi.advanceTimersByTime(120_000)
    expect(log).toHaveBeenCalledTimes(3)

    // A later minute says its first loss at once again, and one loss alone leaves no minute line.
    expect(await calls.onInbox(null, live())).toBe('invalid')
    expect(log.mock.calls[3]).toEqual([REFUSED])
    vi.advanceTimersByTime(60_000)
    expect(log).toHaveBeenCalledTimes(4)
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/secret|s1|poll-|id-/)
  })
})

describe('createDeviceHookCalls: counts of held questions', () => {
  afterEach(() => { vi.useRealTimers() })

  it('counts a refused or over-the-bound hold as the inbox\'s calls are, saying nothing of what it asked', async () => {
    vi.useFakeTimers()
    const log = vi.fn()
    const { port } = fakeDevices()
    let n = 0
    const calls = createDeviceHookCalls({ ready: () => true, devices: () => port, newId: () => `id-${++n}`, log })
    expect(await calls.onQuestion(hold({ questions: [{ ...QUESTION, question: 'secret\nquestion' }] }), live())).toBe('invalid')
    for (let i = 0; i < 64; i += 1) void calls.onQuestion(hold({ sessionId: `held-${i}` }), live())
    expect(await calls.onQuestion(hold({ sessionId: 'held-64' }), live())).toBe('off')
    expect(log.mock.calls).toEqual([
      ['[devices] a dial hook call was refused; more are counted once a minute'],
      ['[devices] a dial hook call was over the bound; more are counted once a minute'],
    ])
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/secret|held-|SQLite|database/)
  })
})

describe('createDeviceHookCalls: state', () => {
  it('keeps nothing once every request has ended', async () => {
    const { calls, polls } = setup()
    const client = new AbortController()
    const replaced = calls.onInbox({ sessionId: 's1' }, live())
    const held = calls.onInbox({ sessionId: 's1' }, live())
    const other = calls.onInbox({ sessionId: 's2' }, client.signal)
    const failed = calls.onInbox({ sessionId: 's3' }, live())
    expect(calls.open()).toEqual({ polls: 3, holds: 0 })

    client.abort()
    polls[1].resolve({})
    polls[3].reject(new Error('devices gone'))
    await Promise.all([replaced, held, other, failed])
    expect(calls.open()).toEqual({ polls: 0, holds: 0 })
  })

  it('keeps no held question once every request has ended', async () => {
    const { calls, holds } = setup()
    const client = new AbortController()
    const replaced = calls.onQuestion(hold(), live())
    const held = calls.onQuestion(hold(), live())
    const other = calls.onQuestion(hold({ sessionId: 's2' }), client.signal)
    const failed = calls.onQuestion(hold({ sessionId: 's3' }), live())
    expect(calls.open()).toEqual({ polls: 0, holds: 3 })

    client.abort()
    holds[1].resolve({ answers: ['SQLite'] })
    holds[3].reject(new Error('devices gone'))
    await Promise.all([replaced, held, other, failed])
    expect(calls.open()).toEqual({ polls: 0, holds: 0 })
  })
})
