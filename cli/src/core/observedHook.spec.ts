import { afterEach, describe, expect, it, vi } from 'vitest'
import { createObservedHook, parseObservedHook } from './observedHook.js'

const full = {
  engine: 'claude', sessionId: 's1', event: 'turn-stop', cwd: '/work/app', callerPid: 4242,
  transcriptPath: '/home/u/.claude/projects/p/s1.jsonl', hostHints: { TERM_PROGRAM: 'ghostty' },
}

describe('parseObservedHook', () => {
  it('parses a full event', () => {
    expect(parseObservedHook(full)).toEqual(full)
  })

  // Codex's interrupt, and Claude Code's subagents, which keep a lead outside a pane working (hook/notify.mjs).
  it.each(['turn-aborted', 'subagent-start', 'subagent-stop'])('parses %s', (event) => {
    expect(parseObservedHook({ ...full, event })).toEqual({ ...full, event })
  })

  it('parses an event without the optional fields', () => {
    expect(parseObservedHook({ engine: 'codex', sessionId: 's', event: 'session-start', callerPid: 1, hostHints: {} }))
      .toEqual({ engine: 'codex', sessionId: 's', event: 'session-start', callerPid: 1, hostHints: {} })
  })

  it('takes 10 hint keys', () => {
    const hostHints = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`K${i}`, 'v'.repeat(64)]))
    expect(parseObservedHook({ ...full, hostHints })).toEqual({ ...full, hostHints })
  })

  it.each([
    ['an unknown engine', { engine: 'vim' }],
    ['a missing sessionId', { sessionId: undefined }],
    ['an empty sessionId', { sessionId: '' }],
    ['an unknown event', { event: 'tool-start' }],
    ['callerPid 0', { callerPid: 0 }],
    ['callerPid 1.5', { callerPid: 1.5 }],
    ['a string callerPid', { callerPid: '7' }],
    ['a sessionId of 129 chars', { sessionId: 'x'.repeat(129) }],
    ['a cwd of 1025 chars', { cwd: 'x'.repeat(1025) }],
    ['a transcriptPath of 1025 chars', { transcriptPath: 'x'.repeat(1025) }],
    ['a control character in cwd', { cwd: '/work\n/app' }],
    ['11 hint keys', { hostHints: Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`K${i}`, 'v'])) }],
    ['a 65-char hint value', { hostHints: { TERM_PROGRAM: 'x'.repeat(65) } }],
    ['a non-string hint value', { hostHints: { TERM_PROGRAM: 3 } }],
    ['hostHints that is an array', { hostHints: ['a'] }],
    ['hostHints missing', { hostHints: undefined }],
  ])('rejects %s', (_name, patch) => {
    expect(parseObservedHook({ ...full, ...patch })).toBeNull()
  })

  it('rejects a body that is not an object', () => {
    expect(parseObservedHook(null)).toBeNull()
    expect(parseObservedHook('x')).toBeNull()
    expect(parseObservedHook([])).toBeNull()
  })
})

// Which subagents run (#6054): said by Claude Code's subagent events and its Stop, and a bad word of them never costs the event.
describe('parseObservedHook: subagents', () => {
  const started = { ...full, event: 'subagent-start' }

  it('takes a subagent\'s id, a Stop\'s list, and when the hook ran, and keeps nothing else of the list', () => {
    expect(parseObservedHook({ ...started, subagentId: 'a1', firedAt: 5 })).toEqual({ ...started, subagentId: 'a1', firedAt: 5 })
    expect(parseObservedHook({ ...full, running: { ids: ['a1'], unnamed: true, command: 'x' }, firedAt: 5 }))
      .toEqual({ ...full, running: { ids: ['a1'], unnamed: true }, firedAt: 5 })
  })

  it.each([
    ['an id that is a path', started, { subagentId: '../x' }],
    ['an id on another event', full, { subagentId: 'a1' }],
    ['a list on another event', started, { running: { ids: [] } }],
    ['a list with an id that is none', full, { running: { ids: [7] } }],
    ['a list that is an array', full, { running: ['a1'] }],
    ['a time that is none', full, { firedAt: '5' }],
    ['a time of 0', full, { firedAt: 0 }],
    ['a time of 1.5', full, { firedAt: 1.5 }],
  ])('%s is as if absent', (_name, event, patch) => {
    expect(parseObservedHook({ ...event, ...patch })).toStrictEqual(parseObservedHook(event))
  })
})

// A permission prompt that waits, from the plugin's hook client (deviceClaude/asked.ts): it sends no process and no
// environment, and where the session runs stays its own hooks' to say.
describe('parseObservedHook: asked', () => {
  const asked = { engine: 'claude', sessionId: 's1', event: 'asked', tool: 'Bash', summary: 'npm test', cwd: '/work/app' }

  it('parses the client\'s body as it posts it', () => {
    expect(parseObservedHook(asked)).toStrictEqual(asked)
  })

  it('parses one with no tool, summary or cwd', () => {
    expect(parseObservedHook({ engine: 'claude', sessionId: 's1', event: 'asked' })).toStrictEqual({ engine: 'claude', sessionId: 's1', event: 'asked' })
  })

  it('takes a 64-character tool and a 200-byte summary of multi-byte characters', () => {
    const body = { ...asked, tool: 't'.repeat(64), summary: 'é'.repeat(100) }
    expect(parseObservedHook(body)).toStrictEqual(body)
  })

  it('keeps no process, hints or transcript an asked event carries, and no tool or summary another event carries', () => {
    expect(parseObservedHook({ ...asked, callerPid: 7, hostHints: { ORCA_TERMINAL_HANDLE: 'term_x' }, transcriptPath: '/t/s1.jsonl' }))
      .toStrictEqual(asked)
    expect(parseObservedHook({ ...full, tool: 'Bash', summary: 'npm test' })).toStrictEqual(full)
  })

  it.each([
    ['a tool of 65 characters', { tool: 't'.repeat(65) }],
    ['a summary of 201 bytes', { summary: `${'é'.repeat(100)}x` }],
    ['a summary of 201 characters', { summary: 'x'.repeat(201) }],
    ['a control character in tool', { tool: 'Ba\tsh' }],
    ['a control character in summary', { summary: 'npm\ntest' }],
    ['a non-string tool', { tool: 7 }],
    ['a non-string summary', { summary: { text: 'npm test' } }],
    ['a control character in cwd', { cwd: '/work\u007f/app' }],
    ['an empty sessionId', { sessionId: '' }],
  ])('rejects %s', (_name, patch) => {
    expect(parseObservedHook({ ...asked, ...patch })).toBeNull()
  })

  it('forwards it, under the session\'s own rate', () => {
    const forward = vi.fn(() => true)
    expect(createObservedHook({ forward, now: () => 7 }).onObserved(asked)).toBe('ok')
    expect(forward).toHaveBeenCalledWith(asked)
  })
})

// The hook says a typed prompt's turn came from another session (hook/notify.mjs); the core lets that one boolean
// through, on turn-start only, and nothing else of the prompt.
describe('parseObservedHook: relayed', () => {
  const turnStart = { ...full, event: 'turn-start' }

  it('takes relayed true and false on turn-start, and hands it on', () => {
    for (const relayed of [true, false]) {
      const body = { ...turnStart, relayed }
      expect(parseObservedHook(body)).toStrictEqual(body)
      const forward = vi.fn(() => true)
      expect(createObservedHook({ forward, now: () => 7 }).onObserved(body)).toBe('ok')
      expect(forward).toHaveBeenCalledWith(body)
    }
  })

  it('a turn-start without relayed has no such key', () => {
    expect(parseObservedHook(turnStart)).toStrictEqual(turnStart)
  })

  it.each([['true'], [1], [0], [null], [{}], [[]]])('rejects a relayed that is not a boolean: %j', (relayed) => {
    expect(parseObservedHook({ ...turnStart, relayed })).toBeNull()
  })

  const others = [
    ...['session-start', 'needs-input', 'turn-stop', 'turn-error', 'session-end', 'turn-aborted', 'subagent-start', 'subagent-stop']
      .map((event) => ({ ...full, event })),
    { engine: 'claude', sessionId: 's1', event: 'asked' },
  ]
  it.each(others.flatMap((body) => [true, false].map((relayed) => [body.event, relayed, body] as const)))(
    'rejects relayed on any other event: %s, relayed %s', (_event, relayed, body) => {
      expect(parseObservedHook(body)).not.toBeNull()
      expect(parseObservedHook({ ...body, relayed })).toBeNull()
    })
})

// A Codex hook says the home it runs under (hook/notify.mjs ownCodexHome), null for its default: the devices queue a dial's
// words under it, as an added account's conversations are System default's by a link (#5900). The core hands it on, bounded.
describe('parseObservedHook: codexHome', () => {
  const codex = { ...full, engine: 'codex', transcriptPath: '/home/u/.codex/sessions/r.jsonl' }

  it.each([['a home', '/home/u/.harness/codex-profiles/3'], ['its default', null]])('takes %s on a Codex event, and hands it on', (_, codexHome) => {
    const body = { ...codex, codexHome }
    expect(parseObservedHook(body)).toStrictEqual(body)
    const forward = vi.fn(() => true)
    expect(createObservedHook({ forward, now: () => 7 }).onObserved(body)).toBe('ok')
    expect(forward).toHaveBeenCalledWith(body)
  })

  it('a Codex event without one has no such key', () => {
    expect(parseObservedHook(codex)).toStrictEqual(codex)
  })

  it.each<[string, Record<string, unknown>]>([
    ['a relative home', { ...codex, codexHome: 'relative' }],
    ['one over 1,024 characters', { ...codex, codexHome: `/${'x'.repeat(1024)}` }],
    ['one with a control character', { ...codex, codexHome: '/bad\u0007x' }],
    ['one that is no text', { ...codex, codexHome: 7 }],
    ['one on another engine\'s event', { ...full, codexHome: '/home/u/.codex-work' }],
    ['one on an asked event', { engine: 'codex', sessionId: 's1', event: 'asked', codexHome: '/home/u/.codex-work' }],
  ])('refuses %s', (_, body) => {
    expect(parseObservedHook(body)).toBeNull()
  })
})

// The hook says the session's own name for itself (hook/notify.mjs); the core lets that one bounded string through, on
// session-start and turn-start only, and keeps none of it.
describe('parseObservedHook: title', () => {
  afterEach(() => { vi.useRealTimers() })

  const named = (event: string, title: unknown) => ({ ...full, event, title })

  it.each(['session-start', 'turn-start'])('takes a title on %s and hands it on', (event) => {
    const body = named(event, 'Tho')
    expect(parseObservedHook(body)).toStrictEqual(body)
    const forward = vi.fn(() => true)
    expect(createObservedHook({ forward, now: () => 7 }).onObserved(body)).toBe('ok')
    expect(forward).toHaveBeenCalledWith(body)
  })

  it('takes 64 UTF-16 units, letters outside ASCII and JSON\'s own characters', () => {
    for (const title of ['x'.repeat(64), '😀'.repeat(32), 'Thơ "gà" \\ 数学']) {
      const body = named('turn-start', title)
      expect(parseObservedHook(body)).toStrictEqual(body)
    }
  })

  it('takes a title beside relayed', () => {
    const body = { ...named('turn-start', 'Tho'), relayed: true }
    expect(parseObservedHook(body)).toStrictEqual(body)
  })

  it('an event without a title has no such key', () => {
    const body = { ...full, event: 'session-start' }
    expect(parseObservedHook(body)).toStrictEqual(body)
  })

  const bad: ReadonlyArray<readonly [string, unknown]> = [
    ['of 65 characters', 'x'.repeat(65)],
    ['of 66 UTF-16 units', '😀'.repeat(33)],
    ['that is empty', ''],
    ['with a bell', 'Th\u0007o'],
    ['with a newline', 'Th\no'],
    ['with a delete', 'Th\u007fo'],
    ['that is a number', 7],
    ['that is null', null],
    ['that is true', true],
    ['that is an object', { text: 'Tho' }],
    ['that is an array', ['Tho']],
  ]
  it.each(['session-start', 'turn-start'].flatMap((event) => bad.map(([name, title]) => [name, event, title] as const)))(
    'rejects a title %s on %s', (_name, event, title) => {
      expect(parseObservedHook(named(event, title))).toBeNull()
    })

  const others = [
    ...['needs-input', 'turn-stop', 'turn-error', 'session-end', 'turn-aborted', 'subagent-start', 'subagent-stop']
      .map((event) => ({ ...full, event })),
    { engine: 'claude', sessionId: 's1', event: 'asked' },
  ]
  it.each(others.map((body) => [body.event, body] as const))('rejects a title on %s', (_event, body) => {
    expect(parseObservedHook(body)).toStrictEqual(body)
    expect(parseObservedHook({ ...body, title: 'Tho' })).toBeNull()
  })

  it('says a refused title is refused, and logs none of it', () => {
    vi.useFakeTimers()
    const log = vi.fn()
    const hook = createObservedHook({ forward: () => true, now: () => 0, log })
    expect(hook.onObserved(named('turn-start', 'secret-title'))).toBe('ok')
    expect(hook.onObserved(named('turn-stop', 'secret-title'))).toBe('invalid')
    expect(hook.onObserved(named('turn-start', 'secret\u0007title'))).toBe('invalid')
    vi.advanceTimersByTime(60_000)
    expect(log.mock.calls).toEqual([
      ['[devices] a paneless hook event was refused; more are counted once a minute'],
      ['[devices] paneless hook events in the last minute: 1 refused, 0 over the rate, 0 with no devices process, 0 handled without a line'],
    ])
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/secret/)
  })
})

describe('createObservedHook', () => {
  afterEach(() => { vi.useRealTimers() })

  const REFUSED = '[devices] a paneless hook event was refused; more are counted once a minute'
  const OVER = '[devices] a paneless hook event was dropped: over 20 a second for its session; more are counted once a minute'
  const NO_DEVICES = '[devices] a paneless hook event was dropped: no devices process; more are counted once a minute'
  const minute = (refused: number, over: number, none: number, unnoted = 0): string =>
    `[devices] paneless hook events in the last minute: ${refused} refused, ${over} over the rate, ${none} with no devices process, ${unnoted} handled without a line`
  // What a session said, where it runs and which engine it is stay out of the log.
  const quiet = (log: ReturnType<typeof vi.fn>): void => {
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/s1|s2|secret|\/work|\.jsonl|ghostty|claude/)
  }

  it('says the first loss at once and the minute\'s count only if more came', () => {
    vi.useFakeTimers()
    const log = vi.fn()
    const hook = createObservedHook({ forward: () => true, now: () => 0, log })
    // The 21st within a second is over the rate.
    for (let i = 0; i < 21; i += 1) hook.onObserved(full)
    expect(log.mock.calls).toEqual([[OVER]])
    for (let i = 0; i < 5; i += 1) expect(hook.onObserved(full)).toBe('dropped')
    expect(log).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(60_000)
    expect(log.mock.calls).toEqual([[OVER], [minute(0, 5, 0)]])
    vi.advanceTimersByTime(60_000)
    expect(log).toHaveBeenCalledTimes(2)
    quiet(log)
  })

  it('says one loss in a minute once', () => {
    vi.useFakeTimers()
    const log = vi.fn()
    const hook = createObservedHook({ forward: () => true, now: () => 0, log })
    for (let i = 0; i < 21; i += 1) hook.onObserved(full)
    vi.advanceTimersByTime(60_000)
    expect(log.mock.calls).toEqual([[OVER]])
    quiet(log)
  })

  it('says no devices once a devices-down period', () => {
    vi.useFakeTimers()
    const log = vi.fn()
    let devices = false
    const hook = createObservedHook({ forward: () => devices, now: () => 0, log })
    expect(hook.onObserved(full)).toBe('dropped')
    expect(log.mock.calls).toEqual([[NO_DEVICES]])
    hook.onObserved({ ...full, sessionId: 's2' })
    vi.advanceTimersByTime(60_000)
    expect(log.mock.calls).toEqual([[NO_DEVICES], [minute(0, 0, 1)]])
    // Still down in a later minute: counted, not said again.
    hook.onObserved({ ...full, sessionId: 'secret-session', cwd: '/secret/path' })
    expect(log).toHaveBeenCalledTimes(2)
    vi.advanceTimersByTime(60_000)
    expect(log.mock.calls[2]).toEqual([minute(0, 0, 1)])
    devices = true
    expect(hook.onObserved(full)).toBe('ok')
    devices = false
    hook.onObserved(full)
    expect(log.mock.calls[3]).toEqual([NO_DEVICES])
    quiet(log)
  })

  // A refused body is a broken or forged hook, whose events are lost as the others' are.
  it('says the first refused body at once, as the other losses, and keeps each kind apart', () => {
    vi.useFakeTimers()
    const log = vi.fn()
    let devices = true
    const hook = createObservedHook({ forward: () => devices, now: () => 0, log })
    hook.onObserved({ nope: 1 })
    expect(log.mock.calls).toEqual([[REFUSED]])
    hook.onObserved({ ...full, sessionId: 'secret\nsession' })
    hook.onObserved({ ...full, sessionId: 'secret-session', hostHints: { TERM_PROGRAM: 'secret' } })
    expect(log).toHaveBeenCalledTimes(1)
    for (let i = 0; i < 22; i += 1) hook.onObserved(full)
    devices = false
    hook.onObserved({ ...full, sessionId: 's2' })
    hook.onObserved({ ...full, sessionId: 's2' })
    expect(log.mock.calls).toEqual([[REFUSED], [OVER], [NO_DEVICES]])
    vi.advanceTimersByTime(60_000)
    // 23 handled in the second, 3 past the 20 noted.
    expect(log.mock.calls[3]).toEqual([minute(1, 1, 1, 3)])
    quiet(log)
  })

  it('notes each handled paneless event in one line, with no session or path', () => {
    const body = { ...full, event: 'turn-start', sessionId: 'secret-session', hostHints: { TERM_PROGRAM: 'secret-hint' } }
    const note = vi.fn()
    let devices = true
    const hook = createObservedHook({ forward: () => devices, now: () => 0, note, log: () => {} })
    hook.onObserved(body)
    expect(note.mock.calls).toEqual([['[hooks] paneless claude turn-start · forwarded']])
    devices = false
    hook.onObserved(body)
    expect(note.mock.calls[1]).toEqual(['[hooks] paneless claude turn-start · no devices'])
    // Over the rate and refused bodies are the loss lines' to say.
    for (let i = 0; i < 19; i += 1) hook.onObserved(body)
    expect(note).toHaveBeenCalledTimes(20)
    expect(hook.onObserved(body)).toBe('dropped')
    expect(hook.onObserved({ nope: 1 })).toBe('invalid')
    expect(note).toHaveBeenCalledTimes(20)
    expect(JSON.stringify(note.mock.calls)).not.toMatch(/secret|\/work|\.jsonl/)
  })

  // Each session's rate bounds only its own lines: 1024 sessions at 20 a second each were 20,480 lines a second.
  it('notes at most 20 events a second across sessions, and counts the rest in the minute\'s line', () => {
    vi.useFakeTimers()
    let clock = 0
    const note = vi.fn()
    const log = vi.fn()
    const hook = createObservedHook({ forward: () => true, now: () => clock, note, log })
    for (let i = 0; i < 30; i += 1) expect(hook.onObserved({ ...full, sessionId: `s${i % 3}` })).toBe('ok')
    expect(note).toHaveBeenCalledTimes(20)
    expect(log).not.toHaveBeenCalled()
    clock += 1000
    expect(hook.onObserved({ ...full, sessionId: 's3' })).toBe('ok')
    expect(note).toHaveBeenCalledTimes(21)
    vi.advanceTimersByTime(60_000)
    expect(log.mock.calls).toEqual([[minute(0, 0, 0, 10)]])
    quiet(log)
  })

  it('forwards a valid event and answers ok', () => {
    const forward = vi.fn(() => true)
    expect(createObservedHook({ forward, now: () => 7 }).onObserved(full)).toBe('ok')
    expect(forward).toHaveBeenCalledWith(full)
  })

  it('answers invalid and forwards nothing for a bad body', () => {
    const forward = vi.fn(() => true)
    expect(createObservedHook({ forward, now: () => 1 }).onObserved({ nope: 1 })).toBe('invalid')
    expect(forward).not.toHaveBeenCalled()
  })

  it("drops the 21st event within a second for one session, keeps another session's", () => {
    let clock = 1000
    const forward = vi.fn(() => true)
    const hook = createObservedHook({ forward, now: () => clock })
    const results = Array.from({ length: 21 }, () => hook.onObserved(full))
    expect(results.slice(0, 20).every((r) => r === 'ok')).toBe(true)
    expect(results[20]).toBe('dropped')
    expect(hook.onObserved({ ...full, sessionId: 's2' })).toBe('ok')
    expect(forward).toHaveBeenCalledTimes(21)
    clock += 1000
    expect(hook.onObserved(full)).toBe('ok')
  })

  it('refills the bucket gradually', () => {
    let clock = 0
    const hook = createObservedHook({ forward: () => true, now: () => clock })
    for (let i = 0; i < 20; i += 1) hook.onObserved(full)
    expect(hook.onObserved(full)).toBe('dropped')
    clock += 50
    expect(hook.onObserved(full)).toBe('ok')
    expect(hook.onObserved(full)).toBe('dropped')
  })

  it('keeps serving a session whose clock stepped back', () => {
    let clock = 10_000
    const hook = createObservedHook({ forward: () => true, now: () => clock })
    for (let i = 0; i < 20; i += 1) hook.onObserved(full)
    clock = 0
    expect(hook.onObserved(full)).toBe('dropped')
    clock += 1000
    expect(hook.onObserved(full)).toBe('ok')
  })

  it("forward false (devices down) is 'dropped', not an error", () => {
    expect(createObservedHook({ forward: () => false, now: () => 1 }).onObserved(full)).toBe('dropped')
  })

  it('keeps nothing: a second instance after forward has no memory of the first except the bucket', () => {
    const seen: unknown[] = []
    const first = createObservedHook({ forward: (e) => { seen.push(e); return true }, now: () => 1 })
    first.onObserved(full)
    const forward = vi.fn(() => true)
    const second = createObservedHook({ forward, now: () => 1 })
    expect(second.onObserved(full)).toBe('ok')
    expect(forward).toHaveBeenCalledTimes(1)
    expect(Object.keys(first)).toEqual(['onObserved'])
  })

  it('forgets the counters of sessions idle for a second so the table stays bounded', () => {
    let clock = 0
    const hook = createObservedHook({ forward: () => true, now: () => clock })
    for (let i = 0; i < 300; i += 1) hook.onObserved({ ...full, sessionId: `s${i}` })
    clock += 2000
    expect(hook.onObserved({ ...full, sessionId: 'fresh' })).toBe('ok')
  })

  it('refuses a new session when 1024 are active at once, and still serves the known ones', () => {
    const hook = createObservedHook({ forward: () => true, now: () => 0 })
    for (let i = 0; i < 1024; i += 1) hook.onObserved({ ...full, sessionId: `s${i}` })
    expect(hook.onObserved({ ...full, sessionId: 'one-more' })).toBe('dropped')
    expect(hook.onObserved({ ...full, sessionId: 's5' })).toBe('ok')
  })
})
