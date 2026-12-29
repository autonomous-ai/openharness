import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { screenFor } from '../screens.js'
import { CLAUDE_ACCOUNT_PROMPT } from '../../lib/__fixtures__/takeoverScreens.js'
import { engineScreenRequests } from './screenRequests.js'
import { assembleScreen } from '../kit/screen.js'
import { screenReading, SCREEN_CAPABILITIES, SCREEN_CAPTURE_BYTES, SCREEN_IN_FLIGHT, SCREEN_READ, SCREEN_REPLY_BYTES, SCREEN_WAIT_MS } from './screenProtocol.js'

const who = { owner: true, local: true }
const capture = '────────────\n❯\n────────────\n? for shortcuts'
const payload = { version: 1, capture }
const answer = screenFor('claude').inspect(capture)
const fail = (error: string) => ({ version: 1, error })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })
describe('read-only engine screen workers', () => {
  it.each(['claude', 'codex'] as const)('%s preserves recorded permission evidence', async engine => {
    const text = readFileSync(new URL(`../../lib/__fixtures__/permission-${engine}.txt`, import.meta.url), 'utf8')
    const requests = engineScreenRequests(engine)
    expect(await requests[SCREEN_CAPABILITIES]({ version: 1 }, who)).toEqual({ version: 1, screen: 1, engine })
    const reply = await requests[SCREEN_READ]({ version: 1, capture: text }, who)
    expect(reply).toEqual({ version: 1, answer: screenFor(engine).inspect(text) })
    expect((reply as any).answer.messageHold).toBe('permission_open')
    expect(screenReading((reply as any).answer)).toBe(true)
  })
  it('accepts only private local core requests and bounded captures', async () => {
    const load = vi.fn(async () => screenFor('claude'))
    const requests = engineScreenRequests('claude', { load })
    const send = (p = payload, asker = who, closed?: AbortSignal) => requests[SCREEN_READ](p, asker, closed)
    for (const asker of [{ owner: false, local: true }, { owner: true, local: false }, { ...who, connection: 'client' }]) {
      expect(await send(payload, asker)).toEqual(fail('ENGINE_INVALID_REQUEST'))
    }
    for (const p of [{ version: 2, capture }, { version: 1, capture: 42 }, { ...payload, terminal: 'agent' },
      { ...payload, capture: 'é'.repeat(SCREEN_CAPTURE_BYTES) }]) {
      expect(await send(p as typeof payload)).toEqual(fail('ENGINE_INVALID_REQUEST'))
    }
    expect(await send(payload, who, AbortSignal.abort())).toEqual(fail('ENGINE_UNAVAILABLE'))
    expect(load).not.toHaveBeenCalled()
    expect(await requests[SCREEN_CAPABILITIES]({ version: 1 }, who)).toMatchObject({ screen: 1 })
    expect(load).not.toHaveBeenCalled()
    expect(await send({ ...payload, requestId: 'core-route-1' } as typeof payload)).toEqual({ version: 1, answer })
    expect(await send({ ...payload, requestId: 1 } as unknown as typeof payload)).toEqual(fail('ENGINE_INVALID_REQUEST'))
    expect(await send({ ...payload, requestId: 'x'.repeat(201) } as typeof payload)).toEqual(fail('ENGINE_INVALID_REQUEST'))
    expect(await send()).toEqual({ version: 1, answer })
    expect(load).toHaveBeenCalledOnce()
  })
  // A line its terminal wrapped is one, wider than the pane: the pane's columns say where its rows end (#6253).
  it.each(['claude', 'codex'] as const)('%s reads a pane by its columns, and refuses what is none', async engine => {
    const words = Array.from({ length: 6 }, (_, i) => `MadeUpValue${i}`).join('')
    const text = [`${'made up words '.repeat(9)}`, ...engine === 'claude'
      ? ['─'.repeat(40), ' Bash command', ' Look', '╌'.repeat(40), ` │ curl --made-up-x${words.slice(0, 20)}`, ` │ ${words.slice(20, 56)}`, ` │ ${words.slice(56)}@a.invalid`,
        '╌'.repeat(40), ' This command requires approval', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel']
      : ['  Would you like to run the following', '  command?', '', '  Environment: local', '', `  $ curl --made-up-x${words.slice(0, 18)}`, `  ${words.slice(18, 54)}`, `  ${words.slice(54)}@a.invalid`,
        '', '› 1. Yes, proceed (y)', '  2. No, and tell Codex what to do', '     differently (esc)', '', '  Press enter to confirm or esc to', '  cancel']].join('\n')
    const send = (cols?: unknown) => engineScreenRequests(engine)[SCREEN_READ]({ version: 1, capture: text, ...cols === undefined ? {} : { cols } }, who)
    const narrow = screenFor(engine).inspect(text, 40)
    expect(narrow.question).toMatchObject({ whole: false, command: expect.not.stringContaining('MadeUp') })
    expect(narrow).not.toEqual(screenFor(engine).inspect(text))
    expect(await send(40)).toEqual({ version: 1, answer: narrow })
    expect(await send()).toEqual({ version: 1, answer: screenFor(engine).inspect(text) })
    expect(await send(SCREEN_CAPTURE_BYTES)).toEqual({ version: 1, answer: screenFor(engine).inspect(text, SCREEN_CAPTURE_BYTES) })
    for (const wrong of [0, -1, 40.5, NaN, Infinity, '40', null, true, {}, SCREEN_CAPTURE_BYTES + 1]) expect(await send(wrong)).toEqual(fail('ENGINE_INVALID_REQUEST'))
  })
  it('bounds concurrent loads and contains a stopped or failed parser', async () => {
    vi.useFakeTimers()
    const recycle = vi.fn()
    let finish!: (value: ReturnType<typeof screenFor>) => void
    const requests = engineScreenRequests('claude', { recycle, load: () => new Promise(resolve => { finish = resolve }) })
    const send = () => requests[SCREEN_READ](payload, who)
    const pending = Array.from({ length: SCREEN_IN_FLIGHT }, send)
    expect(await send()).toEqual(fail('ENGINE_BUSY'))
    await vi.advanceTimersByTimeAsync(SCREEN_WAIT_MS)
    for (const read of pending) expect(await read).toEqual(fail('ENGINE_UNAVAILABLE'))
    expect(recycle).toHaveBeenCalled()
    finish(screenFor('claude'))
    const load = vi.fn().mockRejectedValueOnce(new Error('import failed')).mockResolvedValue(screenFor('claude'))
    const retry = engineScreenRequests('claude', { load })
    expect(await retry[SCREEN_READ](payload, who)).toEqual(fail('ENGINE_UNAVAILABLE'))
    expect(await retry[SCREEN_READ](payload, who)).toEqual({ version: 1, answer })
  })
  it('drops disconnected work and rejects faulty adapter output', async () => {
    const closed = new AbortController()
    const requests = engineScreenRequests('claude', { load: async () => { closed.abort(); return screenFor('claude') } })
    expect(await requests[SCREEN_READ](payload, who, closed.signal)).toEqual(fail('ENGINE_UNAVAILABLE'))
    for (const [result, error] of [[{}, 'ENGINE_INVALID_REPLY'], [{ ...answer, teamHold: 'invented' }, 'ENGINE_INVALID_REPLY'],
      [{ ...answer, extra: 'x'.repeat(SCREEN_REPLY_BYTES) }, 'ENGINE_REPLY_TOO_LARGE']] as const) {
      const worker = engineScreenRequests('claude', { load: async () => ({ inspect: () => result as typeof answer }) })
      expect(await worker[SCREEN_READ](payload, who)).toEqual(fail(error))
    }
    const throwing = engineScreenRequests('claude', { load: async () => ({ inspect: () => { throw new Error('bad decoder') } }) })
    expect(await throwing[SCREEN_READ](payload, who)).toEqual(fail('ENGINE_UNAVAILABLE'))
  })
  it('rejects malformed UI facts before any caller can treat a pane as writable', () => {
    for (const value of [null, [], {}, { ...answer, pane: { ...answer.pane, draft: true } },
      { ...answer, question: { kind: 'review', submitRow: 'C-c' } }, { ...answer, activity: { label: 2, indicator: '' } },
      { ...answer, question: { kind: 'question', rows: [], question: 'approve?', multi: false, typeRow: null } },
      { ...answer, messageHold: 'unknown' }, { ...answer, execute: 'Enter' }]) expect(screenReading(value)).toBe(false)
    expect(screenReading({ ...answer, question: { kind: 'review', submitRow: '1' }, messageHold: 'question_open' })).toBe(true)
  })
  // A row walked to carries its index from 0 (facets/screen.ts `walk`): Claude Code's teammate setup (2.1.351, #5640).
  it('accepts row 0 only for a row walked to (#5640)', () => {
    const asked = (rows: unknown[]) => ({ ...answer, messageHold: 'question_open',
      question: { kind: 'question', question: 'Set up iTerm2 split panes?', rows, multi: false, typeRow: null } })
    const walked = (number: string, walk?: string) => ({ number, label: 'Cancel', checked: false, ...walk ? { walk } : {} })
    expect(screenReading(asked([walked('0', 'down'), walked('1', 'down')]))).toBe(true)
    for (const rows of [[walked('0')], [walked('0', 'up')], [walked('00', 'down')]]) expect(screenReading(asked(rows))).toBe(false)
  })
  // A row cut before its folder carries a mark of its letters (#6258), as kit/requestMark.ts makes one.
  it('reads a row\'s letters by their mark alone', () => {
    const cut = (letters: unknown) => screenReading({ ...answer, messageHold: 'question_open',
      question: { kind: 'question', question: 'Which?', rows: [{ number: '1', label: 'Yes', checked: false, letters }], multi: false, typeRow: null } })
    expect(cut('0a1b2c3d')).toBe(true)
    for (const letters of ['Yes', '0A1B2C3D', '0a1b2c3d4', 1, null]) expect(cut(letters)).toBe(false)
  })

  // A row answered on the computer (#5640) is marked `onComputer: true`, nothing else.
  it('accepts a row answered on the computer only as marked true (#5640)', () => {
    const asked = (rows: unknown[]) => ({ ...answer, messageHold: 'question_open',
      question: { kind: 'question', question: 'Save the setup?', rows, multi: false, typeRow: null } })
    const marked = (onComputer: unknown) => ({ number: '0', label: 'Save it', checked: false, walk: 'down', onComputer })
    expect(screenReading(asked([marked(true)]))).toBe(true)
    for (const value of [false, 'true', 1, null]) expect(screenReading(asked([marked(value)])), String(value)).toBe(false)
  })
  // A question's place in its call (#6153): 0 for its only one, null where the screen doesn't say.
  it('accepts a question\'s place only as a small whole number or null', () => {
    const asked = (place: unknown) => ({ ...answer, messageHold: 'question_open', question: { kind: 'question', question: 'Which?', multi: false,
      rows: [{ number: '1', label: 'This', checked: false }], typeRow: null, place } })
    for (const value of [undefined, null, 0, 1, 99]) expect(screenReading(asked(value)), String(value)).toBe(true)
    for (const value of [-1, 1.5, 100, '1', true]) expect(screenReading(asked(value)), String(value)).toBe(false)
  })
  // How many requests wait, by the count on a permission's heading (#6172): none drawn is none sent.
  it('accepts the count of what waits only as a small whole number from 2', () => {
    const asked = (waiting: unknown) => ({ ...answer, messageHold: 'permission_open', question: { kind: 'question', permission: true, question: 'Approve Bash command: ls',
      multi: false, rows: [{ number: '1', label: 'Yes', checked: false }], typeRow: null, waiting } })
    for (const value of [undefined, 2, 99]) expect(screenReading(asked(value)), String(value)).toBe(true)
    for (const value of [null, 0, 1, 2.5, 100, '2']) expect(screenReading(asked(value)), String(value)).toBe(false)
  })
  // A permission as its pane draws it, to be known again at another width (#6172): how wide and its rows, together.
  it('accepts the width a permission is drawn for only as a width, and that it is still to be drawn anew only as that (#6247)', () => {
    const asked = (more: object) => ({ ...answer, messageHold: 'permission_open', question: { kind: 'question', permission: true, question: 'Approve Bash command: ls',
      multi: false, rows: [{ number: '1', label: 'Yes', checked: false }], typeRow: null, ...more } })
    for (const more of [{}, { frame: 43 }, { frame: 43, undrawn: true }, { frame: 43, uncut: true, tall: 20 }, { tall: 20, inPane: 6 }, { tall: 20, inPane: 0 }]) expect(screenReading(asked(more))).toBe(true)
    for (const more of [{ frame: 0 }, { frame: 4.5 }, { frame: '43' }, { undrawn: false }, { undrawn: 1 }, { uncut: 20 }, { uncut: false }, { tall: true }, { tall: 0 }, { inPane: -1 }, { inPane: 0.5 }, { inPane: '6' }, { inPane: SCREEN_CAPTURE_BYTES + 1 }]) expect(screenReading(asked(more))).toBe(false)
  })

  it('accepts a permission as drawn only with its width and its rows', () => {
    const asked = (drawn: unknown) => ({ ...answer, messageHold: 'permission_open', question: { kind: 'question', permission: true, question: 'Approve Bash command: ls',
      multi: false, rows: [{ number: '1', label: 'Yes', checked: false }], typeRow: null, drawn } })
    for (const value of [undefined, { width: 43, rows: 'Bash command\nls' }, { width: 43, rows: null }]) expect(screenReading(asked(value)), JSON.stringify(value)).toBe(true)
    for (const value of [null, 43, { width: 43 }, { rows: 'ls' }, { width: 0, rows: 'ls' }, { width: 43.5, rows: 'ls' }, { width: 43, rows: ['ls'] },
      { width: 43, rows: 'ls', more: 1 }, { width: 43, rows: 'x'.repeat(256 * 1024 + 1) }]) expect(screenReading(asked(value)), JSON.stringify(value)?.slice(0, 80)).toBe(false)
  })
  it('accepts a dialog that waits on the person only as a known kind, drawn, held, and with no question (#5479)', () => {
    const account = screenFor('claude').inspect(CLAUDE_ACCOUNT_PROMPT)
    expect(screenReading(account)).toBe(true)
    const question = { kind: 'question', question: 'Deploy?', rows: [{ number: '1', label: 'Yes', checked: false }], multi: false, typeRow: null }
    for (const value of [{ ...account, dialog: 'rewind' }, { ...account, dialog: undefined }, { ...account, pane: { ...account.pane, dialog: false } },
      { ...account, messageHold: null }, { ...account, question, messageHold: 'question_open' }]) expect(screenReading(value)).toBe(false)
    expect(screenReading({ ...account, question, messageHold: 'question_open', dialog: null })).toBe(true)
  })
  it('accepts each dialog of #5622 with its hold, and names it from its takeover', () => {
    const account = screenFor('claude').inspect(CLAUDE_ACCOUNT_PROMPT)
    const pane = { idle: false, plan: false, dialog: true, draft: false }
    for (const k of ['bypass', 'api_key', 'org_settings', 'held_message', 'mcp_input', 'resume', 'credits', 'auto_mode', 'renderer'] as const) {
      expect(screenReading({ ...account, dialog: k, messageHold: `${k}_open` }), k).toBe(true)
      expect(assembleScreen('claude', '', pane, null, k), k).toMatchObject({ dialog: k, messageHold: `${k}_open` })
    }
  })
  it('names a dialog drawn before any conversation from its kind alone (#5640)', () => {
    const pane = { idle: false, plan: false, dialog: true, draft: false }
    for (const k of ['trust', 'bypass', 'api_key', 'org_settings', 'renderer'] as const) {
      expect(assembleScreen('claude', '', pane, null, k).beforeConversation, k).toBe(true)
    }
    for (const k of ['account', 'sign_in', 'update', 'model', 'held_message', 'mcp_input', 'resume', 'credits', 'auto_mode'] as const) {
      expect(assembleScreen('claude', '', pane, null, k).beforeConversation, k).toBeUndefined()
    }
    const question = { kind: 'question' as const, question: 'Deploy?', rows: [{ number: '1', label: 'Yes', checked: false }], multi: false, typeRow: null }
    expect(assembleScreen('claude', '', pane, question, 'bypass').beforeConversation).toBeUndefined()
  })
  // An Enter there ends Claude Code's wait for its limit's reset (#5661): said where a draft hides it, and never without one.
  it('says a limit\'s wait under a draft, and takes it beside one alone (#6394)', async () => {
    const waits = readFileSync(new URL('../claude/__fixtures__/limit-wait-2.1.354-80x24.txt', import.meta.url), 'utf8'), at = waits.lastIndexOf('❯')
    const read = async (text: string) => (await engineScreenRequests('claude')[SCREEN_READ]({ version: 1, capture: text }, who) as any).answer
    const drafted = await read(`${waits.slice(0, at)}❯ fix it${waits.slice(at + 1).replace(/^[^\n]*/, '')}`)
    expect(drafted).toMatchObject({ teamHold: 'team_waiting_draft', limitWait: true })
    const empty = await read(waits)
    expect(empty.teamHold).toBe('team_waiting_limit')
    expect(empty).not.toHaveProperty('limitWait')
    for (const value of [{ ...empty, limitWait: true }, { ...drafted, limitWait: false }, { ...answer, limitWait: true }]) expect(screenReading(value)).toBe(false)
  })
  it('accepts beforeConversation only as true, beside a dialog (#5640)', () => {
    const bypass = screenFor('claude').inspect(readFileSync(new URL('../claude/__fixtures__/bypass-warning-2.1.351-100x30.txt', import.meta.url), 'utf8'))
    expect(bypass).toMatchObject({ dialog: 'bypass', beforeConversation: true })
    expect(screenReading(bypass)).toBe(true)
    for (const value of [{ ...bypass, beforeConversation: false }, { ...bypass, beforeConversation: 'yes' },
      { ...answer, beforeConversation: true }]) expect(screenReading(value)).toBe(false)
  })
  it('takes beforeConversation only beside a dialog drawn before any conversation (#5640)', () => {
    const bypass = screenFor('claude').inspect(readFileSync(new URL('../claude/__fixtures__/bypass-warning-2.1.351-100x30.txt', import.meta.url), 'utf8'))
    // The core closes or deletes an unused chat on this flag alone, so a worker that set it beside a mid-conversation
    // dialog would let a chat with a conversation go.
    for (const dialog of ['account', 'credits', 'auto_mode', 'held_message', 'mcp_input', 'resume'])
      expect(screenReading({ ...bypass, dialog }), dialog).toBe(false)
    for (const dialog of ['trust', 'bypass', 'api_key', 'org_settings', 'renderer']) expect(screenReading({ ...bypass, dialog }), dialog).toBe(true)
  })
  it('flags a refusal of the conversation beside its two dialogs alone, and takes the flag only there (#5900)', () => {
    const account = screenFor('claude').inspect(CLAUDE_ACCOUNT_PROMPT)
    for (const k of ['open_elsewhere', 'other_account'] as const) {
      const reading = assembleScreen('codex', '', account.pane, null, k)
      expect(reading, k).toMatchObject({ dialog: k, refusesConversation: true })
      expect(screenReading(reading), k).toBe(true)
    }
    // A restart into another home stops an engine that waits on the person on this flag alone: never beside another dialog,
    // a resume dialog the person answers among them.
    for (const k of ['resume', 'sign_in', 'safety', 'account'] as const) {
      expect(assembleScreen('codex', '', account.pane, null, k).refusesConversation, k).toBeUndefined()
      expect(screenReading({ ...assembleScreen('codex', '', account.pane, null, k), refusesConversation: true }), k).toBe(false)
    }
    const refused = assembleScreen('codex', '', account.pane, null, 'open_elsewhere')
    for (const value of [{ ...refused, refusesConversation: false }, { ...refused, refusesConversation: 'yes' }, { ...answer, refusesConversation: true }]) {
      expect(screenReading(value)).toBe(false)
    }
  })
  it.each(['daemon', 'sandbox', 'verify', 'safety', 'open_elsewhere', 'other_account'] as const)(
    'names Codex\'s %s dialog, held by its own hold (#5623, #5653, #5900)', k => {
      const account = screenFor('claude').inspect(CLAUDE_ACCOUNT_PROMPT)
      expect(screenReading({ ...account, dialog: k, messageHold: `${k}_open` })).toBe(true)
      expect(assembleScreen('codex', '', account.pane, null, k)).toMatchObject({ dialog: k, messageHold: `${k}_open` })
    })
})

// Messages waiting under Codex's working line pick the Stop's key (#6069): only `true`, or absent.
it('takes a reading with messages waiting, and refuses any other value there', () => {
  expect(screenReading({ ...answer, waiting: true })).toBe(true)
  for (const waiting of [false, null, 'yes', 1, {}]) expect(screenReading({ ...answer, waiting })).toBe(false)
})

// A Stop presses its key on this alone (#6216).
it('takes what a reader tells a Stop of the turn, and refuses any other shape of it', () => {
  for (const turn of [{ drawn: true }, { drawn: true, asks: true }, { drawn: null }, { drawn: true, again: true }, { drawn: false, list: true }, { drawn: false, agents: true }, { drawn: false, agents: true, empty: true }, { drawn: false, empty: true }, { drawn: null, gone: true }, { gone: true }]) {
    expect(screenReading({ ...answer, turn }), JSON.stringify(turn)).toBe(true)
  }
  for (const turn of [null, true, {}, { drawn: 'yes' }, { drawn: true, agents: true }, { drawn: true, empty: true }, { drawn: true, gone: true }, { gone: false }, { drawn: null, empty: true }, { drawn: false, list: false },
    { drawn: false, agents: true, empty: 1 }, { drawn: false, again: true }, { drawn: false, asks: true }, { drawn: true, asks: 1 }, { drawn: null, again: true }, { drawn: null, agents: true }, { drawn: true, more: 1 }]) expect(screenReading({ ...answer, turn }), JSON.stringify(turn)).toBe(false)
})

// A level goes from the screen to the header (#6412): one of the known words, or null for a notice not understood.
it('takes a chosen level from a worker, and refuses any other word', () => {
  for (const chose of ['high', 'ultracode', 'auto', null]) expect(screenReading({ ...answer, chose }), String(chose)).toBe(true)
  for (const chose of ['', 'highest', 'High', 1, true, ['high']]) expect(screenReading({ ...answer, chose }), String(chose)).toBe(false)
})

// Codex at work on a command: its Stop types /stop only for the command it waits on, and says how many it leaves running
// (#6069). A worker gives those two facts as Codex drew them, and nothing else gets past the core.
it('takes the commands Codex runs from a worker as Codex drew them, and refuses any other count or flag', async () => {
  const text = readFileSync(new URL('../codex/__fixtures__/stop-fresh-working-command-0.180.0-80x24.txt', import.meta.url), 'utf8')
  const reply = await engineScreenRequests('codex')[SCREEN_READ]({ version: 1, capture: text }, who)
  const reading = (reply as any).answer
  expect(reading).toMatchObject({ background: 1, commandRunning: true })
  expect(screenReading(reading)).toBe(true)
  for (const background of [0, -1, 1000, 1.5, '1', null]) expect(screenReading({ ...reading, background }), String(background)).toBe(false)
  for (const commandRunning of [false, 'true', 1, null]) expect(screenReading({ ...reading, commandRunning }), String(commandRunning)).toBe(false)
})

describe('a queued question in a screen reading (#5520)', () => {
  const line = { line: { key: 'S-Left' }, message: false, view: null, submitted: [], sent: [] }
  const view = { title: 'Which database should I use?', options: ['Postgres', 'SQLite', 'MySQL', 'Other'], of: { k: 1, n: 2 }, mainPrompt: 'S-Right' }
  const reading = (queued: unknown) => ({ ...answer, queued })
  it('takes the line with or without a key Harness names, a queued message, an opened view, submitted and sent titles', () => {
    for (const queued of [line, { ...line, line: { key: null } }, { ...line, line: null, message: true },
      { ...line, line: null, view }, { ...line, line: null, view: { ...view, of: null, mainPrompt: null } },
      { ...line, line: null, submitted: ['Which database should I use?', 'Ship it today?'] },
      { ...line, line: null, sent: ['Which database should I use?', 'Ship it today?'] }, { ...line, line: null, view, sent: ['x'] }, undefined]) {
      expect(screenReading(reading(queued))).toBe(true)
    }
  })
  it('refuses a queued part no reader draws, keys outside the closed list and unbounded or control-laden text', () => {
    const controls = ['Ship\u0007 it?', 'Ship\u009b it?', 'x'.repeat(4097), '']
    for (const queued of [
      null, 'queued', { ...line, view },
      { ...line, line: { key: 'Escape' } }, { ...line, line: { key: 'S-Left', extra: true } }, { ...line, line: {} }, { ...line, line: 'S-Left' },
      { ...line, message: 'yes' }, { ...line, submitted: 'Ship it today?' }, { ...line, extra: true },
      { line: { key: 'S-Left' }, message: false, view: null, sent: [] }, { line: { key: 'S-Left' }, message: false, view: null, submitted: [] },
      { ...line, sent: 'Ship it today?' }, { ...line, sent: Array.from({ length: 17 }, (_, i) => `title ${i}`) },
      { ...line, line: null, view: { ...view, mainPrompt: 'Escape' } },
      { ...line, line: null, view: { ...view, extra: true } }, { ...line, line: null, view: 'open' },
      { ...line, line: null, view: { ...view, options: Array.from({ length: 10 }, (_, i) => `option ${i}`) } },
      { ...line, line: null, view: { ...view, options: 'Postgres' } },
      { ...line, submitted: Array.from({ length: 17 }, (_, i) => `title ${i}`) },
      ...[{ k: 3, n: 2 }, { k: 0, n: 2 }, { k: 1, n: 100 }, { k: 1.5, n: 2 }, { k: 1, n: 2, extra: 1 }, { k: '1', n: 2 }, 'one']
        .map(of => ({ ...line, line: null, view: { ...view, of } })),
      ...controls.map(title => ({ ...line, line: null, view: { ...view, title } })),
      ...controls.map(option => ({ ...line, line: null, view: { ...view, options: [option] } })),
      ...controls.map(title => ({ ...line, submitted: [title] })),
      ...controls.map(title => ({ ...line, sent: [title] })),
      { line: null, message: false, view: null, submitted: [], sent: [] },
    ]) expect(screenReading(reading(queued))).toBe(false)
  })
  it('refuses an opened view beside a stopping question: one pane is never both', () => {
    const question = { kind: 'question', question: view.title, rows: [{ number: '1', label: 'Postgres', checked: false }], multi: false, typeRow: null }
    const asked = { ...answer, question, messageHold: 'question_open' }
    expect(screenReading({ ...asked, queued: line })).toBe(true)
    expect(screenReading({ ...asked, queued: { ...line, line: null, view } })).toBe(false)
  })
})
