import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { askedSince, endedInError, failedAs, isLoginExpired, lastAsked, modelIs, stopIn, type FoundStop } from './stops.js'

/**
 * The fixtures in `__fixtures__/stops/`: captured lines, with every id, path and text made up.
 *
 * `claude-*.jsonl`: what Claude Code 2.1.351 for Linux wrote on 2026-12-19, in a container with no network but loopback,
 * signed in by its own `claude auth login` as a made-up account at example.invalid. A stand-in for the server there
 * refused with 429 and `anthropic-ratelimit-unified-representative-claim` set to the window. From a terminal: `five-hour`,
 * `week`, `opus-week`, `sonnet-week`. From `claude -p`: the rest. `unknown-type` is the claim `seven_day_zebra`,
 * `fable-week` `seven_day_overage_included`, `spend` and `credits` `overage`, and `five-hour-and-spend` `five_hour` with
 * the person's extra usage at its monthly cap. In `subagent` only the subagent was refused, and `subagent-own` is that
 * subagent's file. Left out: the lines that hold a request's own text.
 *
 * `claude-2.1.357-login-*.jsonl`: what Claude Code 2.1.357 for Linux wrote on 2026-12-23 in the same kind of container, signed
 * in with a made-up login, against a stand-in for the API and its token endpoint that refused every request with 401 (#6030).
 * In `login-expired` the stand-in refused the renewal itself (`invalid_grant`); in `login-401` it answered the renewal with a
 * 500, as a good login meets for a moment. From `claude -p` both, and `login-expired-pane` the same refusal in a Harness pane,
 * whose words differ: the check reads the line's fields, never its words.
 *
 * `claude-2.1.358-not-logged-in.jsonl`: the end of the turn Claude Code 2.1.358 for macOS wrote on 2026-12-25 from
 * `claude -p` in an empty home, with no account signed in (#6228), and the lines it writes after it.
 *
 * `codex-five-hour.jsonl`: the last turn Codex 0.178.0 wrote on 2026-12-18 against a loopback stand-in that answered 429
 * `usage_limit_reached`, under a made-up login.
 */
const fixture = (name: string): string[] =>
  readFileSync(new URL(`./__fixtures__/stops/${name}.jsonl`, import.meta.url), 'utf8').split('\n').filter(Boolean)

type Json = Record<string, any>
const edit = (line: string, change: (row: Json) => void): string => {
  const row = JSON.parse(line) as Json
  change(row)
  return JSON.stringify(row)
}
/** [lines] with [change] made to each line [which] picks. */
const edited = (lines: string[], which: (row: Json) => boolean, change: (row: Json) => void): string[] =>
  lines.map((line) => which(JSON.parse(line) as Json) ? edit(line, change) : line)

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR
const iso = (at: number): string => new Date(at).toISOString()

const refusal = (row: Json): boolean => row.isApiErrorMessage === true
const CLAUDE = fixture('claude-five-hour')
const CLAUDE_AT = Date.parse('2026-12-19T02:55:57.029Z')
const claudeSays = (text: string, more: Json = {}): string => JSON.stringify({
  type: 'assistant', isSidechain: false, timestamp: iso(CLAUDE_AT), uuid: 'u1', ...more,
  message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text }] },
})
const claudeAsked = (text: string, at: number, more: Json = {}): string => JSON.stringify({
  type: 'user', isSidechain: false, timestamp: iso(at), uuid: 'u2', ...more, message: { role: 'user', content: text },
})
/** The refusal as an older Claude Code writes it: an error line with its words, and no typed fields. */
const olderClaude = (text: string): string[] => [claudeAsked('go on', CLAUDE_AT - MINUTE), claudeSays(text, { isApiErrorMessage: true })]
/** The captured refusal with its limit type [type], saying [text]. */
const typed = (type: string, text: string): string[] => edited(CLAUDE, refusal, (row) => {
  row.apiErrorParams.rate_limit_info.rateLimitType = type
  row.message.content[0].text = text
})
const claude = (lines: string[]): FoundStop | null => stopIn('claude', 'agent-1', lines, null)

const CODEX = fixture('codex-five-hour')
const CODEX_AT = Date.parse('2026-12-18T03:51:27.111Z')
const ends = (row: Json): boolean => row.payload.type === 'task_complete'
const counts = (row: Json): boolean => row.payload.type === 'token_count'
/** [rowModel]: what the agent's row says it runs. */
const codex = (lines: string[], rowModel: string | null = null): FoundStop | null => stopIn('codex', 'agent-1', lines, rowModel)
/** The captured stop, saying [message], with [limits] in the token_count before it, and typed unless [info] is null. */
const codexStop = (message: string, limits: Json | null, info: string | null = 'usage_limit_exceeded'): string[] =>
  edited(edited(CODEX, counts, (row) => { row.payload.rate_limits = limits }), ends, (row) => {
    row.payload.error = { message, ...(info === null ? {} : { codex_error_info: info }) }
  })
/** The same turn, run on [model]. */
const ranOn = (model: string, lines: string[]): string[] => edited(lines, (row) => row.type === 'turn_context', (row) => { row.payload.model = model })
const spent = (minutes: number, resetsAt: number): Json => ({ used_percent: 100, window_minutes: minutes, resets_at: resetsAt / 1000 })
const room = (minutes: number): Json => ({ used_percent: 40, window_minutes: minutes, resets_at: CODEX_AT / 1000 + 400_000 })
/** A time as Codex writes it, in this computer's own zone: `Dec 18th, 2026 1:36 PM`. */
const codexTime = (at: number): string => {
  const date = new Date(at), hour = date.getHours()
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][date.getMonth()]
  return `${month} ${date.getDate()}th, ${date.getFullYear()} ${hour % 12 || 12}:${String(date.getMinutes()).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`
}
const HIT = 'You’ve hit your usage limit.'
const wholeMinute = Math.floor(CODEX_AT / MINUTE) * MINUTE

describe('Claude Code\'s stop', () => {
  it('its 5-hour line is a five_hour stop, with the reset in ms', () => {
    expect(claude(CLAUDE)).toEqual({
      quota: { kind: 'session', resets: 1797656157_000 }, at: CLAUDE_AT, model: 'claude-opus-5-5',
      stop: {
        id: expect.stringMatching(/^[0-9a-f]{16}$/), agentId: 'agent-1', engine: 'claude', window: 'five_hour', model: null,
        resetsAt: 1797656157_000, at: CLAUDE_AT,
      },
    })
  })

  it('its weekly line is a seven_day stop, with its own reset, days away', () => {
    const found = claude(fixture('claude-week'))
    expect(found).toMatchObject({ quota: { kind: 'weekly' }, stop: { window: 'seven_day', model: null, resetsAt: 1797994589_000 } })
    expect(found!.stop!.resetsAt! - found!.at).toBeGreaterThan(3 * DAY)
  })

  it('a model\'s weekly line is that model\'s', () => {
    expect(claude(fixture('claude-opus-week'))).toMatchObject({
      quota: { kind: 'model', limit: 'Opus', resets: 1798081022_000 }, model: 'claude-opus-5-5',
      stop: { window: 'model', model: 'Opus', resetsAt: 1798081022_000 },
    })
    expect(claude(fixture('claude-sonnet-week'))).toMatchObject({
      quota: { kind: 'model', limit: 'Sonnet', resets: 1798167456_000 }, model: 'claude-sonnet-5-5',
      stop: { window: 'model', model: 'Sonnet', resetsAt: 1798167456_000 },
    })
  })

  it('a known type is read without its words', () => {
    expect(claude(typed('seven_day_opus', 'Other words.'))).toMatchObject({ stop: { window: 'model', model: 'Opus' } })
  })

  it('a type not known here counts by its words: a model\'s, or a window\'s', () => {
    expect(claude(typed('seven_day_zebra', 'You\'ve hit your Opus limit · resets 4:55am (UTC)'))).toMatchObject({
      stop: { window: 'model', model: 'Opus', resetsAt: 1797656157_000 },
    })
    expect(claude(typed('seven_day_zebra', 'You\'ve hit your weekly limit'))).toMatchObject({ stop: { window: 'seven_day' } })
    // Fable's week comes under a type that does not name it.
    expect(claude(fixture('claude-fable-week'))).toMatchObject({
      quota: { kind: 'model', limit: 'Fable', resets: 1797994538_000 },
      stop: { window: 'model', model: 'Fable', resetsAt: 1797994538_000 },
    })
  })

  it('a type not known here, whose words name neither, is no stop a switch answers, however near its reset', () => {
    expect(claude(fixture('claude-unknown-type'))).toMatchObject({ quota: { kind: 'usage', resets: 1797994538_000 }, stop: null })
    expect(claude(typed('seven_day_zebra', 'You\'ve hit your limit · resets 4:55am (UTC)'))).toMatchObject({ quota: { kind: 'usage' }, stop: null })
    expect(claude(typed('constructor', 'Words nobody has seen.'))).toMatchObject({ quota: { kind: 'usage' }, stop: null })
  })

  it('its fields count under their own error alone: another error that holds them is no stop', () => {
    const other = (error: string): string[] => edited(typed('five_hour', 'Overloaded.'), refusal, (row) => { row.apiError = error })
    expect(claude(other('usage_limit_reached'))?.stop).toMatchObject({ window: 'five_hour' })
    expect(claude(other('overloaded'))).toBeNull()
  })

  it('credits and spend limits have their quota and no stop', () => {
    expect(claude(fixture('claude-spend'))).toMatchObject({ quota: { kind: 'monthly' }, stop: null })
    expect(claude(fixture('claude-credits'))).toMatchObject({ quota: { kind: 'credits' }, stop: null })
    expect(claude(olderClaude('You\'ve hit your team\'s shared budget · ask your admin to raise it'))).toMatchObject({ quota: { kind: 'team' }, stop: null })
  })

  it('the 5-hour limit is one too when the extra usage after it is at its monthly cap', () => {
    expect(claude(fixture('claude-five-hour-and-spend'))).toMatchObject({
      quota: { kind: 'session' }, stop: { window: 'five_hour', resetsAt: 1797656300_000 },
    })
  })

  it('without the typed fields, its words say it', () => {
    expect(claude(olderClaude('You\'ve hit your session limit · resets 4:55am (UTC)'))).toMatchObject({
      quota: { kind: 'session' }, model: null, stop: { window: 'five_hour', resetsAt: Date.parse('2026-12-19T04:55:00Z') },
    })
    expect(claude(olderClaude('You\'ve hit your Opus limit'))).toMatchObject({ stop: { window: 'model', model: 'Opus', resetsAt: null } })
    expect(claude(olderClaude('API Error: Server is temporarily limiting requests (not your usage limit)'))).toBeNull()
  })

  it('a time in its words is read from the stop\'s own day, not from today', () => {
    const old = edited(olderClaude('You\'ve hit your session limit · resets 4:55am (UTC)'), () => true, (row) => { row.timestamp = '2026-11-02T03:00:00.000Z' })
    expect(claude(old)!.stop!.resetsAt).toBe(Date.parse('2026-11-02T04:55:00Z'))
  })

  it('what Claude Code writes after it leaves it standing: its own lines, and those without a uuid', () => {
    const after = CLAUDE.findIndex((line) => refusal(JSON.parse(line))) + 1
    const types = CLAUDE.slice(after).map((line) => JSON.parse(line) as Json)
    expect(types.some((row) => row.type === 'system')).toBe(true)
    expect(types.some((row) => row.uuid === undefined)).toBe(true)
    const ended = CLAUDE.find((line) => line.includes('"turn_duration"'))!
    expect(claude([...CLAUDE, ended])?.stop).toEqual(claude(CLAUDE.slice(0, after))!.stop)
  })

  it('a command the person ran there, or an interrupt, leaves it standing', () => {
    const ran = JSON.stringify({ type: 'system', subtype: 'local_command', content: '<command-name>/usage</command-name>', timestamp: iso(CLAUDE_AT + MINUTE), uuid: 'u3' })
    const shell = claudeAsked('<bash-input>ls</bash-input>', CLAUDE_AT + MINUTE)
    const lines = [...CLAUDE, ran, shell, claudeAsked('[Request interrupted by user]', CLAUDE_AT + MINUTE)]
    expect(claude(lines)?.stop).toMatchObject({ window: 'five_hour' })
    expect(askedSince('claude', lines, CLAUDE_AT)).toBe(false)
  })

  it('the sentence in an answer, in a tool result or in an earlier turn is none', () => {
    const sentence = 'You\'ve hit your 5-hour limit · resets 4:55am (UTC)'
    expect(claude([claudeAsked('what does it say?', CLAUDE_AT - MINUTE), claudeSays(sentence)])).toBeNull()
    expect(claude([claudeAsked(sentence, CLAUDE_AT)])).toBeNull()
    const result = JSON.stringify({
      type: 'user', timestamp: iso(CLAUDE_AT), uuid: 'u4',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: sentence, is_error: true }] },
    })
    expect(claude([claudeSays('Reading.'), result])).toBeNull()
    expect(claude([...CLAUDE, claudeAsked('again', CLAUDE_AT + MINUTE), claudeSays('Done.')])).toBeNull()
    expect(claude([...CLAUDE, claudeSays('Done.')])).toBeNull()
  })

  it('a turn that ended in an error, a limit or another, and one that did not', () => {
    const codexEnd = (error?: object): string => JSON.stringify({ timestamp: iso(CLAUDE_AT), type: 'event_msg', payload: { type: 'task_complete', turn_id: 't', ...(error ? { error } : {}) } })
    const ended = { claude: (lines: string[]) => endedInError('claude', lines), codex: (lines: string[]) => endedInError('codex', lines) }
    expect([CLAUDE, [claudeSays('Overloaded', { isApiErrorMessage: true })], [...CLAUDE, claudeSays('Done.')], [...CLAUDE, claudeAsked('go on', CLAUDE_AT + MINUTE)], []].map(ended.claude)).toEqual([true, true, false, false, false])
    expect([[codexEnd({ message: 'no', codex_error_info: 'other' })], [codexEnd({ message: 'no' }), codexEnd()], ['half a li'], []].map(ended.codex)).toEqual([true, false, false, false])
  })

  it('a subagent\'s is none, in the agent\'s file or its own, and leaves the agent\'s own standing', () => {
    expect(claude(fixture('claude-subagent'))).toBeNull()
    const own = fixture('claude-subagent-own')
    expect(own.some((line) => refusal(JSON.parse(line)))).toBe(true)
    expect(claude(own)).toBeNull()
    const asked = edited(own, () => true, (row) => { if (row.timestamp) row.timestamp = iso(CLAUDE_AT + MINUTE) })
    expect(claude([...CLAUDE, ...asked])?.at).toBe(CLAUDE_AT)
    expect(askedSince('claude', asked, CLAUDE_AT)).toBe(false)
  })

  it('a person\'s line after it: no stop, and asked since', () => {
    const asked = [...CLAUDE, claudeAsked('go on', CLAUDE_AT + MINUTE)]
    expect(claude(asked)).toBeNull()
    expect(askedSince('claude', asked, CLAUDE_AT)).toBe(true)
    expect(askedSince('claude', CLAUDE, CLAUDE_AT)).toBe(false)
  })

  it('without a reset it keeps none', () => {
    expect(claude(edited(CLAUDE, refusal, (row) => { delete row.apiErrorParams.rate_limit_info.resetsAt; row.message.content = [] }))).toMatchObject({
      quota: { kind: 'session' }, stop: { window: 'five_hour', resetsAt: null },
    })
    expect(claude(edited(CLAUDE, refusal, (row) => { row.apiErrorParams.rate_limit_info.resetsAt = 'soon'; row.message.content = 'x' }))?.stop?.resetsAt).toBeNull()
  })

  it('the model is the one that turn ran: its last request\'s, or its last answer\'s, and no earlier turn\'s', () => {
    expect(claude(edited(CLAUDE, (row) => row.type === 'api-request', (row) => { row.params.model = 'claude-sonnet-5-5' }))?.model).toBe('claude-sonnet-5-5')
    const older = [claudeAsked('go on', CLAUDE_AT - MINUTE), claudeSays('Reading.'), olderClaude('You\'ve hit your session limit')[1]!]
    expect(claude(older)?.model).toBe('claude-opus-5-5')
    const retried = edit(claudeSays('API Error: Overloaded', { isApiErrorMessage: true }), (row) => { row.message.model = '<synthetic>' })
    expect(claude([...older.slice(0, 2), retried, '{"type":"cut', '{"type":"system"}', older[2]!])?.model).toBe('claude-opus-5-5')
    expect(claude([claudeSays('Done.'), ...olderClaude('You\'ve hit your session limit')])?.model).toBeNull()
    // The turn began before the lines read.
    expect(claude(CLAUDE.filter((line) => refusal(JSON.parse(line))))).toMatchObject({ model: null, stop: { window: 'five_hour' } })
    expect(codex(CODEX.filter((line) => !line.includes('"turn_context"')))).toMatchObject({ model: null, stop: { window: 'five_hour' } })
  })
})

describe('a login that can no longer be renewed (#6030)', () => {
  const EXPIRED = fixture('claude-2.1.357-login-expired'), FAILED = fixture('claude-2.1.357-login-401')
  const ends = (row: Json): boolean => row.isApiErrorMessage === true
  /** The refused renewal's last line, changed by [change]. */
  const expired = (change: (row: Json) => void): string[] => edited(EXPIRED, ends, change)

  // A conversation taken along to another account still ends in the refusal it stood at: that one is not the next account's.
  it('is one written from a time on, where one is given', () => {
    const last = JSON.parse(EXPIRED.at(-1)!), at = Date.parse(last.timestamp)
    const untimed = [...EXPIRED.slice(0, -1), JSON.stringify({ ...last, timestamp: undefined })]
    expect([isLoginExpired(EXPIRED, at), isLoginExpired(EXPIRED, at + 1), isLoginExpired(untimed), isLoginExpired(untimed, 0)]).toEqual([true, false, true, false])
  })

  it('is the refused renewal as Claude Code 2.1.357 writes it, in a pane and with -p, whatever its words', () => {
    const pane = fixture('claude-2.1.357-login-expired-pane')
    expect(JSON.parse(pane.at(-1)!).message.content[0].text).not.toBe(JSON.parse(EXPIRED.at(-1)!).message.content[0].text)
    expect([isLoginExpired(EXPIRED), isLoginExpired(pane)]).toEqual([true, true])
  })

  it('is not the 401 the server passed on, as after a renewal that met a 500: the login may be good', () => {
    expect(JSON.parse(FAILED.at(-1)!)).toMatchObject({ error: 'authentication_failed', apiErrorStatus: 401 })
    expect(isLoginExpired(FAILED)).toBe(false)
  })

  it.each<[string, (row: Json) => void]>([
    ['a network error', (row) => { Object.assign(row, { error: 'unknown', apiErrorParams: undefined }) }],
    ['an overload', (row) => { Object.assign(row, { error: 'server_error', apiErrorStatus: 529, apiErrorParams: undefined }) }],
    ['a rate limit', (row) => { Object.assign(row, { error: 'rate_limit', apiErrorStatus: 429, apiErrorParams: undefined }) }],
    ['an organization\'s refusal', (row) => { Object.assign(row, { error: 'oauth_org_not_allowed', apiErrorParams: undefined }) }],
    ['the same words with a status', (row) => { row.apiErrorStatus = 401 }],
    ['a flag that isn\'t true', (row) => { row.apiErrorParams.login_expired = 'true' }],
    ['no flag', (row) => { delete row.apiErrorParams }],
    ['another error\'s name', (row) => { row.error = 'login_expired' }],
    ['a line no refusal of Claude Code\'s', (row) => { delete row.isApiErrorMessage }],
    ['a subagent\'s', (row) => { row.isSidechain = true }],
  ])('is not %s, nor any other shape of it', (_, change) => {
    expect(isLoginExpired(expired(change))).toBe(false)
  })

  it('is not a limit, nor a turn that went on after it', () => {
    expect(isLoginExpired(CLAUDE)).toBe(false)
    expect(isLoginExpired([...EXPIRED, claudeAsked('go on', Date.now())])).toBe(false)
    expect(isLoginExpired([...EXPIRED, claudeSays('Done.')])).toBe(false)
    expect(isLoginExpired([])).toBe(false)
  })
})

describe('what a last turn failed of (#6228)', () => {
  const NOT_LOGGED_IN = fixture('claude-2.1.358-not-logged-in')
  const refused = (error: string, more: Json = {}): string[] => [claudeAsked('go on', CLAUDE_AT - MINUTE), claudeSays('API Error', { isApiErrorMessage: true, error, ...more })]
  const codexEnd = (error?: object, type = 'task_complete'): string => JSON.stringify({ timestamp: iso(CODEX_AT), type: 'event_msg', payload: { type, turn_id: 't', ...(error ? { error } : {}) } })
  const SIGNED_OUT = codexEnd({ message: 'Your access token could not be refreshed.', codex_error_info: 'unauthorized' })

  it('Claude Code signed out: no login at all, or one that could not be renewed', () => {
    // What it writes after the turn's end is no message, and hides nothing.
    expect(NOT_LOGGED_IN.map((line) => JSON.parse(line).type)).toEqual(['assistant', 'last-prompt', 'atis-latch', 'api-request-route', 'cost-state'])
    for (const name of ['claude-2.1.358-not-logged-in', 'claude-2.1.357-login-expired', 'claude-2.1.357-login-expired-pane']) {
      expect(failedAs('claude', fixture(name)), name).toEqual({ reason: 'signed_out' })
    }
  })

  it('Claude Code\'s server overloaded or down', () => {
    expect(failedAs('claude', refused('server_error', { apiErrorStatus: 529 }))).toEqual({ reason: 'overloaded' })
  })

  it('no reason for a 401 with a login that may be good, nor for any other error', () => {
    expect(failedAs('claude', fixture('claude-2.1.357-login-401'))).toEqual({})
    expect(failedAs('claude', refused('unknown'))).toEqual({})
    expect(failedAs('claude', refused('oauth_org_not_allowed'))).toEqual({})
    expect(failedAs('codex', [codexEnd({ message: 'stream disconnected', codex_error_info: 'other' })])).toEqual({})
    expect(failedAs('codex', [codexEnd({ message: 'stream disconnected' })])).toEqual({})
  })

  it('Codex signed out, by its code and not its words', () => {
    expect(failedAs('codex', [SIGNED_OUT])).toEqual({ reason: 'signed_out' })
    expect(failedAs('codex', [codexEnd({ message: 'unauthorized', codex_error_info: { unauthorized: {} } })])).toEqual({})
  })

  it('none at a limit: that turn did not fail', () => {
    for (const name of ['five-hour', 'week', 'opus-week', 'sonnet-week', 'fable-week', 'unknown-type', 'credits', 'spend', 'five-hour-and-spend']) {
      expect(failedAs('claude', fixture(`claude-${name}`)), name).toBeNull()
    }
    expect(failedAs('claude', refused('rate_limit'))).toBeNull()
    expect(failedAs('claude', olderClaude('You\'ve hit your session limit'))).toBeNull()
    expect(failedAs('codex', CODEX)).toBeNull()
    expect(failedAs('codex', codexStop('You\'ve hit your usage limit.', null, null))).toBeNull()
  })

  it('none once a turn ended well, the person wrote or stopped it, or the next one runs', () => {
    expect(failedAs('claude', [...NOT_LOGGED_IN, claudeAsked('go on', Date.now())])).toBeNull()
    expect(failedAs('claude', [...NOT_LOGGED_IN, claudeAsked('go on', Date.now()), claudeSays('Done.')])).toBeNull()
    expect(failedAs('claude', [...NOT_LOGGED_IN, claudeAsked('go on', Date.now()), claudeAsked('[Request interrupted by user]', Date.now())])).toBeNull()
    expect(failedAs('claude', [claudeSays('Done.')])).toBeNull()
    expect(failedAs('codex', [SIGNED_OUT, codexEnd(undefined, 'task_started')])).toBeNull()
    expect(failedAs('codex', [SIGNED_OUT, codexEnd()])).toBeNull()
    expect(failedAs('codex', [SIGNED_OUT, codexEnd(undefined, 'turn_aborted')])).toBeNull()
  })

  it('none of a subagent\'s, of lines cut short or of no lines', () => {
    expect(failedAs('claude', edited(NOT_LOGGED_IN, refusal, (row) => { row.isSidechain = true }))).toBeNull()
    for (const engine of ['claude', 'codex'] as const) for (const lines of [[], ['half a li']]) expect(failedAs(engine, lines)).toBeNull()
    expect(failedAs('claude', ['half a li', ...NOT_LOGGED_IN])).toEqual({ reason: 'signed_out' })
  })
})

describe('Codex\'s stop', () => {
  it('its window and reset are the spent one\'s in the token_count before it', () => {
    expect(codex(CODEX)).toEqual({
      quota: { kind: 'usage', resets: 1797576687_000 }, at: CODEX_AT, model: 'gpt-6-sol',
      stop: {
        id: expect.stringMatching(/^[0-9a-f]{16}$/), agentId: 'agent-1', engine: 'codex', window: 'five_hour', model: null,
        resetsAt: 1797576687_000, at: CODEX_AT,
      },
    })
    const week = CODEX_AT + 4 * DAY + 889
    expect(codex(codexStop(`${HIT} Try again later.`, { primary: room(300), secondary: spent(10_080, week) }))?.stop)
      .toMatchObject({ window: 'seven_day', resetsAt: week })
  })

  it('its time is the turn\'s own end, where its line was written again later: a fork may copy its history so', () => {
    const later = edited(CODEX, ends, (row) => { row.timestamp = iso(CODEX_AT + HOUR) })
    const at = Math.floor(CODEX_AT / 1000) * 1000 + 999
    expect(codex(later)).toMatchObject({ at, stop: { at, window: 'five_hour' } })
    expect(codex(edited(later, ends, (row) => { delete row.payload.completed_at }))?.at).toBe(CODEX_AT + HOUR)
  })

  it('and its id is the same in the copy, whose time is later within that second, and another a second later', () => {
    const copy = codex(edited(CODEX, ends, (row) => { row.timestamp = iso(CODEX_AT + HOUR) }))!, stop = codex(CODEX)!.stop!
    expect([stop.at % 1000, copy.at % 1000]).toEqual([111, 999])
    expect(copy.stop!.id).toBe(stop.id)
    const next = edited(CODEX, ends, (row) => { row.timestamp = iso(CODEX_AT + 1000); row.payload.completed_at++ })
    expect(codex(next)!.stop!.id).not.toBe(stop.id)
  })

  it('both spent: the one that resets last', () => {
    const soon = CODEX_AT + HOUR + 889, week = CODEX_AT + 4 * DAY + 889
    expect(codex(codexStop(HIT, { primary: spent(300, soon), secondary: spent(10_080, week) }))?.stop).toMatchObject({ window: 'seven_day', resetsAt: week })
    expect(codex(codexStop(HIT, { primary: spent(10_080, week), secondary: spent(300, soon) }))?.stop).toMatchObject({ window: 'seven_day', resetsAt: week })
    // One that says no reset gives way to one that does.
    const unsaid = { used_percent: 100, window_minutes: 10_080, resets_at: null }
    expect(codex(codexStop(HIT, { primary: spent(300, soon), secondary: unsaid }))?.stop).toMatchObject({ window: 'five_hour', resetsAt: soon })
    expect(codex(codexStop(HIT, { primary: unsaid, secondary: spent(300, soon) }))?.stop).toMatchObject({ window: 'five_hour', resetsAt: soon })
  })

  it('without the typed fields, by its words: the 5-hour one when it resets within 5 hours or names none, else the weekly', () => {
    const soon = wholeMinute + 3 * HOUR, later = wholeMinute + 4 * DAY
    const said = (words: string): FoundStop | null => codex(codexStop(words, null, null))
    expect(said(`${HIT} Try again at ${codexTime(soon)}.`)?.stop).toMatchObject({ window: 'five_hour', resetsAt: soon })
    expect(said(`${HIT} Upgrade to Plus to continue using Codex (https://chatgpt.com/explore/plus), or try again later.`)).toMatchObject({
      quota: { kind: 'usage' }, stop: { window: 'five_hour', resetsAt: null },
    })
    expect(said(`${HIT} Try again at ${codexTime(later)}.`)?.stop).toMatchObject({ window: 'seven_day', resetsAt: later })
    expect(said('Selected model is at capacity. Please try a different model.')).toBeNull()
  })

  it('5 hours to the minute is the 5-hour one, and a minute more the weekly', () => {
    const inMinutes = (minutes: number): FoundStop | null => codex(edited(
      codexStop(`${HIT} Try again at ${codexTime(wholeMinute + minutes * MINUTE)}.`, null, null), ends, (row) => { row.timestamp = iso(wholeMinute) }))
    expect(inMinutes(300)?.stop).toMatchObject({ window: 'five_hour', resetsAt: wholeMinute + 5 * HOUR })
    expect(inMinutes(301)?.stop).toMatchObject({ window: 'seven_day', resetsAt: wholeMinute + 5 * HOUR + MINUTE })
  })

  it('a window at 99% is not spent', () => {
    const nearly = { ...spent(300, CODEX_AT + HOUR), used_percent: 99.9 }, week = CODEX_AT + 4 * DAY + 889
    expect(codex(codexStop('New words.', { primary: nearly, secondary: room(10_080) }))).toMatchObject({ quota: { kind: 'usage' }, stop: null })
    expect(codex(codexStop(HIT, { primary: spent(10_080, week), secondary: nearly }))?.stop).toMatchObject({ window: 'seven_day', resetsAt: week })
    expect(codex(codexStop(HIT, { primary: { ...nearly, resets_at: week / 1000 + 1 }, secondary: spent(10_080, week) }))?.stop).toMatchObject({ window: 'seven_day' })
  })

  it('a spent window of another length counts by how far its reset is', () => {
    const month = CODEX_AT + 20 * DAY + 889
    expect(codex(codexStop(HIT, { primary: spent(43_200, month), secondary: null }))?.stop).toMatchObject({ window: 'seven_day', resetsAt: month })
  })

  it('a model\'s own limit is that model\'s', () => {
    const resetsAt = CODEX_AT + 2 * HOUR + 889
    const words = 'You’ve hit your usage limit for GPT-5.3-Codex-Spark. Switch to another model now, or try again later.'
    expect(codex(ranOn('gpt-5.3-codex-spark', codexStop(words, { limit_name: 'GPT-5.3-Codex-Spark', primary: spent(300, resetsAt), secondary: room(10_080) })))).toMatchObject({
      quota: { kind: 'model', limit: 'GPT-5.3-Codex-Spark', resets: resetsAt },
      stop: { window: 'model', model: 'GPT-5.3-Codex-Spark', resetsAt },
    })
  })

  describe('a model\'s own limit is never the account\'s', () => {
    const resetsAt = CODEX_AT + 4 * DAY + 889
    const limits = (name: unknown): Json => ({ limit_name: name, primary: room(300), secondary: spent(10_080, resetsAt) })
    const named = (name: string): string => `You’ve hit your usage limit for ${name}. Switch to another model now, or try again later.`
    const long = 'x'.repeat(65)

    it('in words nobody has seen, it is the one named beside the windows', () => {
      const sonic = (lines: string[]): FoundStop | null => codex(ranOn('gpt-5.2-codex-sonic', lines))
      expect(sonic(codexStop('New words.', limits('gpt-5.2-codex-sonic')))).toMatchObject({
        quota: { kind: 'model', limit: 'gpt-5.2-codex-sonic', resets: resetsAt }, stop: { window: 'model', model: 'gpt-5.2-codex-sonic', resetsAt },
      })
      expect(sonic(codexStop(`${HIT} Try again later.`, limits(' gpt-5.2-codex-sonic ')))?.stop).toMatchObject({ window: 'model', model: 'gpt-5.2-codex-sonic' })
    })

    it('under a name the dial can\'t show, it is that model\'s, and the quota is a plain one', () => {
      expect(codex(ranOn('gpt-5.3-codex-spark', codexStop(named('GPT-5.3 Codex (Spark)'), limits('GPT-5.3 Codex (Spark)'))))).toMatchObject({
        quota: { kind: 'usage', resets: resetsAt }, stop: { window: 'model', model: 'GPT-5.3 Codex (Spark)', resetsAt },
      })
    })

    it('under a name that isn\'t given there, or can\'t be kept, it is no stop', () => {
      for (const [words, name] of [[named('GPT-5.3 Codex (Spark)'), null], [named(long), undefined], [named(long), long], ['New words.', long], ['New words.', 'a\nb'],
        [named('GPT-5.3 Codex (Spark)'), 'codex']] as const) {
        expect(codex(ranOn(name ?? 'gpt-5.3-codex-spark', codexStop(words, limits(name))))).toMatchObject({ quota: { kind: 'usage', resets: resetsAt }, stop: null })
      }
    })

    // It may be the account's own under a word nobody has seen: no window is guessed, and no model that nobody runs.
    it.each(['ChatGPT', 'premium', 'GPT-5.3-Codex-Spark', '!'])('under %j, which isn\'t the model the turn ran, or that isn\'t known, it is no stop', (name) => {
      const unknown = (lines: string[]): string[] => lines.filter((line) => !line.includes('"turn_context"'))
      for (const words of ['New words.', `${HIT} Try again later.`, named(name)]) {
        for (const lines of [codexStop(words, limits(name)), unknown(codexStop(words, limits(name)))]) {
          expect(codex(lines)).toMatchObject({ quota: { kind: 'usage', resets: resetsAt }, stop: null })
        }
      }
    })

    // A long turn says its model before the lines that are read.
    it('the row\'s model is what its name is compared with when the lines don\'t say one', () => {
      const name = 'GPT-5.3-Codex-Spark', refused = codexStop(named(name), limits(name))
      const cut = refused.filter((line) => !line.includes('"turn_context"'))
      expect(codex(cut, 'gpt-5.3-codex-spark')).toMatchObject({
        quota: { kind: 'model', limit: name, resets: resetsAt }, model: null, stop: { window: 'model', model: name, resetsAt },
      })
      expect(codex(cut, 'gpt-6-sol')).toMatchObject({ quota: { kind: 'usage' }, model: null, stop: null })
      expect(codex(ranOn('gpt-6-sol', refused), 'gpt-5.3-codex-spark')).toMatchObject({ model: 'gpt-6-sol', stop: null })
    })

    it('nor is the account\'s a model\'s, where the windows beside it are another model\'s with room left', () => {
      const other = { limit_name: 'GPT-5.3-Codex-Spark', primary: { ...room(300), used_percent: 3 }, secondary: room(10_080) }
      for (const model of ['gpt-6-sol', 'gpt-5.3-codex-spark']) {
        expect(codex(ranOn(model, codexStop(`${HIT} Try again later.`, other)))).toMatchObject({ quota: { kind: 'usage' }, stop: { window: 'five_hour', model: null } })
        expect(codex(ranOn(model, codexStop('New words.', other)))).toMatchObject({ quota: { kind: 'usage' }, stop: null })
      }
    })

    // As Codex's own words for them name no model (protocol/src/error.rs).
    it.each(['codex', 'Codex', 'gpt-reserve', '', ' ', null, 7])('and %j beside the windows is no model: it is the account\'s', (name) => {
      for (const words of ['New words.', `${HIT} Try again later.`]) {
        expect(codex(codexStop(words, limits(name)))).toMatchObject({ quota: { kind: 'usage' }, stop: { window: 'seven_day', model: null, resetsAt } })
      }
    })

    it('nor do words after the sentence make it a model\'s', () => {
      expect(codex(codexStop(`${HIT} Upgrade to raise your usage limit for Codex, or try again later.`, limits(null)))?.stop).toMatchObject({ window: 'seven_day' })
    })
  })

  it('credits and a spend cap have their quota and no stop, whatever the windows say', () => {
    const limits = { primary: spent(300, CODEX_AT + HOUR), secondary: room(10_080) }
    expect(codex(codexStop('Your workspace is out of credits. Add credits to continue.', limits))).toMatchObject({ quota: { kind: 'credits' }, stop: null })
    expect(codex(codexStop('You hit your spend cap set in your workspace. Increase your spend cap to continue.', limits)))
      .toEqual({ quota: { kind: 'spend' }, at: CODEX_AT, model: 'gpt-6-sol', stop: null })
  })

  it('a typed limit in words nobody has seen counts by its spent window alone', () => {
    const resetsAt = CODEX_AT + HOUR + 889
    expect(codex(codexStop('New words.', { primary: spent(300, resetsAt), secondary: room(10_080) }))?.stop).toMatchObject({ window: 'five_hour', resetsAt })
    expect(codex(codexStop('New words.', { primary: room(300), secondary: room(10_080) }))).toMatchObject({ quota: { kind: 'usage' }, stop: null })
    expect(codex(codexStop('New words.', null, 'server_overloaded'))).toBeNull()
  })

  it('the sentence in an answer, a tool\'s output or an earlier turn is none', () => {
    const answer = edited(CODEX, ends, (row) => { delete row.payload.error; row.payload.last_agent_message = HIT })
    expect(codex(answer)).toBeNull()
    const output = JSON.stringify({ timestamp: iso(CODEX_AT), type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: HIT } })
    expect(codex([...CODEX.slice(0, -1), output])).toBeNull()
    expect(codex([...CODEX, ...answer])).toBeNull()
    expect(codex([...CODEX, CODEX[0]!])).toBeNull()
    // An earlier turn's spent window is not this one's.
    const now = codexStop(`${HIT} Try again later.`, null).filter((line) => !counts(JSON.parse(line)))
    expect(codex([...CODEX, ...now])?.stop).toMatchObject({ window: 'five_hour', resetsAt: null })
  })

  it('a person\'s line after it: no stop, and asked since', () => {
    const asked = edit(CODEX.find((line) => line.includes('"UserMessage"'))!, (row) => { row.timestamp = iso(CODEX_AT + MINUTE) })
    expect(codex([...CODEX, asked])).toBeNull()
    expect(askedSince('codex', [...CODEX, asked], CODEX_AT)).toBe(true)
    expect(askedSince('codex', CODEX, CODEX_AT)).toBe(false)
  })
})

describe('a file\'s last lines', () => {
  it('the person\'s newest message is the last by its time, not by its place, and one with no time is none', () => {
    const untimed = edit(claudeAsked('when?', CLAUDE_AT), (row) => { delete row.timestamp })
    expect(lastAsked('claude', [claudeAsked('two', CLAUDE_AT + 2), untimed, claudeAsked('one', CLAUDE_AT + 1), claudeSays('Done.'), untimed])).toBe(CLAUDE_AT + 2)
    expect(lastAsked('claude', [untimed, claudeSays('Done.')])).toBe(-Infinity)
  })

  it('a cut first line, a broken one and one that is no record are skipped', () => {
    const broken = ['t":"cut"}', '{"type":"assis', '', 'null', '7', '[]', '{}']
    for (const [engine, lines] of [['claude', CLAUDE], ['codex', CODEX]] as const) {
      expect(stopIn(engine, 'agent-1', [...broken, ...lines, ...broken], null)).toEqual(stopIn(engine, 'agent-1', lines, null))
      expect(askedSince(engine, broken, 0)).toBe(false)
      expect(stopIn(engine, 'agent-1', broken, null)).toBeNull()
      expect(stopIn(engine, 'agent-1', [], null)).toBeNull()
    }
  })

  it('a stop whose own time cannot be read is none', () => {
    expect(claude(edited(CLAUDE, refusal, (row) => { row.timestamp = 'x' }))).toBeNull()
    expect(codex(edited(CODEX, ends, (row) => { delete row.timestamp }))).toBeNull()
  })

  it('its id is the same on a second read, another agent\'s or stop\'s is another, and it holds no agent id', () => {
    const id = claude(CLAUDE)!.stop!.id
    expect(claude([...CLAUDE, '{"type":"cost-state"}'])!.stop!.id).toBe(id)
    expect(id).not.toContain('agent-1')
    expect(stopIn('claude', 'agent-2', CLAUDE, null)!.stop!.id).not.toBe(id)
    expect(claude(edited(CLAUDE, refusal, (row) => { row.timestamp = iso(CLAUDE_AT + 1) }))!.stop!.id).not.toBe(id)
  })
})

describe('whether a limit\'s name is a model\'s', () => {
  it.each([
    ['Opus', 'claude-opus-5-5'], ['Opus 5.5', 'claude-opus-5-5'], ['opus 5.5', 'claude-opus-5-5[1m]'], ['Opus 5', 'claude-opus-5-20260101'],
    ['Sonnet 3.5', 'claude-3-5-sonnet-20241022'], ['GPT-5.3-Codex-Spark', 'gpt-5.3-codex-spark'], ['Fable 5.2', 'claude-fable-5-2'],
    // Whatever else the id ends with.
    ['Opus', 'claude-opus-5-5-fast'], ['Opus 5.5', 'claude-opus-5-5-fast[1m]'], ['Opus', 'claude-opus-6-preview'], ['Opus 6', 'claude-opus-6-preview-2'],
    ['Opus', 'opus'], ['Opus', 'opus[1m]'], ['Haiku', 'claude-3-5-haiku-latest'],
  ])('%s is %s', (limit, model) => { expect(modelIs(limit, model)).toBe(true) })

  it.each([
    ['Opus', 'claude-sonnet-5-5'], ['Opus 5', 'claude-opus-5-5'], ['Opus 4.5', 'claude-opus-5-4'], ['GPT-5.3-Codex', 'gpt-5.3-codex-spark'],
    ['GPT-5.3-Codex-Spark', 'gpt-5.3-codex'], ['', 'claude-opus-5-5'], ['Opus 5', 'claude-opus-5-5-fast'], ['Opus 5.5', 'claude-opus-5-fast-5'],
    // It plans on Opus and works on Sonnet, so Opus's limit doesn't stop it alone.
    ['Opus', 'opusplan'], ['Opus', 'opusplan[1m]'],
  ])('%s is not %s', (limit, model) => { expect(modelIs(limit, model)).toBe(false) })
})
