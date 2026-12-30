import { describe, expect, it, vi } from 'vitest'
import { screenFor } from '../../engines/screens.js'
import { CLAUDE_ACCOUNT_PROMPT } from '../../lib/__fixtures__/takeoverScreens.js'
import type { RegisteredSession } from '../../lib/registry.js'
import { createScreens } from './screens.js'

const capture = '────────────\n❯\n────────────\n? for shortcuts'
const row = () => ({ agentId: 'agent', sessionId: 'session', engine: 'claude', active: true,
  runtimes: [], processIdentity: { pid: 10, startMarker: 'one' } }) as unknown as RegisteredSession
function setup() {
  let current: RegisteredSession | undefined = row()
  const answer = screenFor('claude').inspect(capture)
  const remote = vi.fn(async () => answer), inline = vi.fn(() => answer), handles = vi.fn(() => true)
  return { screen: createScreens({ resolve: () => current, transport: { read: remote }, inline, handles }),
    remote, inline, handles, answer, row: current, replace: (next?: RegisteredSession) => { current = next } }
}
describe('core screen evidence', () => {
  it('reads a bound worker without retaining or reusing its screen', async () => {
    const t = setup()
    expect(await t.screen.read(t.row, capture)).toEqual(t.answer)
    expect(await t.screen.question(t.row, capture)).toEqual({ question: null, dialog: null })
    expect(t.remote).toHaveBeenCalledTimes(2)
    expect(t.inline).not.toHaveBeenCalled()
    t.handles.mockReturnValue(false)
    expect(await t.screen.read(t.row, capture)).toEqual(t.answer)
    expect(t.inline).toHaveBeenCalledWith('claude', capture, undefined, undefined)
    t.inline.mockReturnValueOnce(undefined as never)
    expect(await t.screen.read(t.row, capture)).toBeNull()
    // The other engines' readers load in the core's process on first use (engines/inProcess.ts): awaited, and
    // unreadable when they could not load.
    t.inline.mockReturnValueOnce(Promise.resolve(t.answer) as never)
    expect(await t.screen.read(t.row, capture)).toEqual(t.answer)
    t.inline.mockReturnValueOnce(Promise.resolve(undefined) as never)
    expect(await t.screen.read(t.row, capture)).toBeNull()
  })
  // A line its terminal wrapped is one, wider than the pane: the pane's columns say where its rows end (#6253).
  it('gives a question\'s reader the pane\'s columns, where they are known', async () => {
    const t = setup()
    await t.screen.question(t.row, capture, 43)
    await t.screen.question(t.row, capture)
    expect(t.remote.mock.calls).toEqual([['claude', capture, 43], ['claude', capture, undefined]])
  })
  // The question watcher reads the dialog with the question, in one read (#5479).
  it('gives the question watcher the question and the dialog the person waits on', async () => {
    const t = setup()
    const account = screenFor('claude').inspect(CLAUDE_ACCOUNT_PROMPT)
    t.remote.mockResolvedValueOnce(account)
    expect(await t.screen.question(t.row, CLAUDE_ACCOUNT_PROMPT)).toEqual({ question: null, dialog: 'account' })
  })
  // A question queued while the turn goes on comes to the watcher in the same read, generic to any engine (#5520).
  it('gives the question watcher a queued question the reading holds, and nothing when it holds none', async () => {
    const t = setup()
    const queued = { line: null, message: false, view: null, submitted: ['Ship it today?'], sent: [] }
    t.remote.mockResolvedValueOnce({ ...t.answer, queued })
    expect(await t.screen.question(t.row, capture)).toEqual({ question: null, dialog: null, queued })
    const plain = await t.screen.question(t.row, capture)
    expect(plain).toEqual({ question: null, dialog: null })
    expect('queued' in plain).toBe(false)
  })
  it('gives the question watcher the level the screen says was chosen', async () => {
    const t = setup()
    for (const chose of ['high', null]) {
      t.remote.mockResolvedValueOnce({ ...t.answer, chose })
      expect(await t.screen.question(t.row, capture)).toEqual({ question: null, dialog: null, chose })
    }
  })
  // A command on a screen is one source: the engine's own record of what waits is the other (#6072).
  it('asks which commands wait only for a command not known whole, and has the reader read again with them', async () => {
    const t = setup(), waiting = vi.fn(async (): Promise<string[] | null> => ['git status'])
    const permission = (whole: boolean) => ({ ...t.answer, question: { kind: 'question', permission: true, question: 'git status', command: 'git status', whole, rows: [], multi: false, typeRow: null } })
    const inline = vi.fn((_engine: unknown, _capture: string | null, waits?: readonly string[] | null) => permission(!!waits)) as never
    const screen = createScreens({ resolve: () => t.row, transport: { read: t.remote }, inline, handles: () => false, waiting })
    expect((await screen.question(t.row, capture, 43)).question).toMatchObject({ whole: true })
    expect(waiting).toHaveBeenCalledExactlyOnceWith(t.row)
    expect(vi.mocked(inline as () => void).mock.calls).toEqual([['claude', capture, undefined, 43], ['claude', capture, ['git status'], 43]])
    for (const nothing of [async () => null, async () => { throw new Error('away') }]) {
      waiting.mockImplementationOnce(nothing)
      expect((await screen.question(t.row, capture)).question).toMatchObject({ whole: false })
    }
    waiting.mockClear()
    vi.mocked(inline as () => unknown).mockReturnValueOnce(permission(true)).mockReturnValueOnce(t.answer)
    await screen.question(t.row, capture)
    await screen.question(t.row, capture)
    expect(waiting).not.toHaveBeenCalled()
  })
  it('refuses missing, oversized or foreign captures before consulting an adapter', async () => {
    const t = setup()
    expect(await t.screen.read(t.row, null)).toBeNull()
    expect(await t.screen.read(t.row, 'é'.repeat(256 * 1024))).toBeNull()
    expect(await t.screen.read({ ...t.row, agentId: '' }, capture)).toBeNull()
    expect(await t.screen.read({ ...t.row, sessionId: 'old' }, capture)).toBeNull()
    t.replace()
    expect(await t.screen.read(t.row, capture)).toBeNull()
    expect(t.remote).not.toHaveBeenCalled()
  })
  it('does not substitute inline parsing for a failed worker or close a question on failure', async () => {
    const t = setup(); t.remote.mockRejectedValue(new Error('worker stopped'))
    expect(await t.screen.read(t.row, capture)).toBeNull()
    await expect(t.screen.question(t.row, capture)).rejects.toThrow('ENGINE_UNAVAILABLE')
    expect(t.inline).not.toHaveBeenCalled()
  })
  it.each(['sessionId', 'engine', 'active', 'processIdentity', 'runtimes'] as const)('discards evidence after an in-place %s change', async field => {
    const t = setup()
    let finish!: (value: typeof t.answer) => void
    t.remote.mockImplementation(() => new Promise(resolve => { finish = resolve }))
    const read = t.screen.read(t.row, capture)
    Object.assign(t.row, { [field]: field === 'active' ? false : field === 'processIdentity' ? { pid: 20 } : field === 'runtimes' ? [{ paneId: 'new' }] : 'changed' })
    finish(t.answer)
    expect(await read).toBeNull()
  })
  it('discards an in-process reading that finished loading after the session changed', async () => {
    const t = setup(); t.handles.mockReturnValue(false)
    let finish!: (value: typeof t.answer) => void
    t.inline.mockImplementation((() => new Promise(resolve => { finish = resolve })) as never)
    const read = t.screen.read(t.row, capture)
    Object.assign(t.row, { sessionId: 'changed' })
    finish(t.answer)
    expect(await read).toBeNull()
  })
})
