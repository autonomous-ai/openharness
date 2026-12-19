import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentClientError, type Daemon } from '../agentClient/daemon.js'
import { AGAIN_MS, createCoreDoor } from './coreDoor.js'

const KEY = 'a'.repeat(16)
const WINDOW = { window: 'five_hour', usedPercent: 40, resetsAt: null, at: 1 }

/** A daemon that answers every request with [reply], or rejects with it. */
function door(reply: Record<string, unknown> | Error) {
  const request = vi.fn<Daemon['request']>(async () => {
    if (reply instanceof Error) throw reply
    return reply
  })
  const close = vi.fn()
  const open = vi.fn(async () => ({ machineId: 'machine-1', request, close }))
  return { core: createCoreDoor(open), request, close, open }
}

afterEach(() => { vi.useRealTimers() })

describe('a folder linked through the core', () => {
  it.each(['claude', 'codex'] as const)('%s: answers the path it is linked by', async (engine) => {
    const { core, request, close } = door({ profile: { id: 'x', path: '/fixture/work', label: 'work' } })
    expect(await core.link(engine, '/fixture/work/')).toEqual({ path: '/fixture/work' })
    expect(request.mock.calls).toEqual([[`${engine}_profile_link`, { path: '/fixture/work/' }]])
    expect(close).toHaveBeenCalledTimes(1)
  })

  it.each(['INVALID_PATH', 'NOT_FOUND'])('says %s as the core does', async (error) => {
    expect(await door({ error }).core.link('claude', 'x')).toEqual({ error })
  })

  it.each<[string, Record<string, unknown> | Error, string]>([
    ['refused for any other reason', { error: 'INTERNAL_ERROR' }, 'INTERNAL_ERROR'],
    ['answered with no folder', { profile: {} }, 'INVALID_REPLY'],
    ['cut off', new AgentClientError('DISCONNECTED', 'gone'), 'DISCONNECTED'],
  ])('rejects when %s, and leaves no line open', async (_, reply, code) => {
    const { core, close } = door(reply)
    await expect(core.link('codex', '/fixture/work')).rejects.toMatchObject({ code })
    expect(close).toHaveBeenCalledTimes(1)
  })
})

describe("an account's usage, as usage_read says it", () => {
  it('is its windows, and whose they are', async () => {
    const { core, request, close } = door({ providers: [{ provider: 'claude', account: KEY, outcome: 'unreachable', windows: [WINDOW] }] })
    expect(await core.usage('claude', 'id-1')).toEqual({ key: KEY, windows: [WINDOW] })
    expect(request.mock.calls).toEqual([['usage_read', { profile: { engine: 'claude', id: 'id-1' } }]])
    expect(close).toHaveBeenCalledTimes(1)
  })

  it.each<[string, Record<string, unknown>]>([
    ['nobody known', { providers: [{ provider: 'claude', account: null, windows: [WINDOW] }] }],
    ['no report', { providers: [{ provider: 'claude', account: KEY, outcome: 'unreachable' }] }],
    ['a folder no longer linked', { error: 'PROFILE_UNKNOWN' }],
  ])('is none with %s', async (_, reply) => {
    expect(await door(reply).core.usage('claude', 'id-1')).toBeNull()
  })

  // Both services start beside each other, and a list asked for at once found the accounts up and the usage not yet.
  it('is asked for once more when its service is not up yet, and rejects when it still is not', async () => {
    vi.useFakeTimers()
    const { core, request, close } = door({ error: 'SERVICE_UNAVAILABLE' })
    request.mockResolvedValueOnce({ error: 'SERVICE_UNAVAILABLE' }).mockResolvedValueOnce({ providers: [{ provider: 'claude', account: KEY, windows: [WINDOW] }] })
    const read = core.usage('claude', 'id-1')
    await vi.advanceTimersByTimeAsync(AGAIN_MS)
    expect(await read).toEqual({ key: KEY, windows: [WINDOW] })
    const off = expect(core.usage('claude', 'id-1')).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    await vi.advanceTimersByTimeAsync(AGAIN_MS)
    await off
    expect([request.mock.calls.length, close.mock.calls.length]).toEqual([4, 4])
  })

  it('rejects when cut off, and leaves no line open', async () => {
    const { core, close } = door(new AgentClientError('TIMEOUT', 'late'))
    await expect(core.usage('codex', 'id-1')).rejects.toMatchObject({ code: 'TIMEOUT' })
    expect(close).toHaveBeenCalledTimes(1)
  })
})

describe("the sign-ins into an account's folder, ended", () => {
  it('asks for all of them, by the account alone', async () => {
    const { core, request, close } = door({ ok: true, state: 'cancelled' })
    await core.endSignIn('id-1')
    expect(request.mock.calls).toEqual([['engine_sign_in', { account: 'id-1', cancel: true }]])
    expect(close).toHaveBeenCalledTimes(1)
  })

  // An older one refuses a cancel with no operation id, and one that answers anything else has not ended them.
  it.each<[string, Record<string, unknown> | Error, string]>([
    ['refused', { error: 'ACCOUNT_NOT_FOUND', detail: 'No such account.' }, 'ACCOUNT_NOT_FOUND'],
    ['answered with a sign-in that goes on', { ok: true, state: 'checking' }, 'INVALID_REPLY'],
    ['not answered in time', new AgentClientError('TIMEOUT', 'late'), 'TIMEOUT'],
  ])('rejects when %s, and leaves no line open', async (_, reply, code) => {
    const { core, close } = door(reply)
    await expect(core.endSignIn('id-1')).rejects.toMatchObject({ code })
    expect(close).toHaveBeenCalledTimes(1)
  })
})
