import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChoicePick } from '../cable/needs.js'
import { openDaemon } from '../agentClient/daemon.js'
import { askDevices } from '../devices/listenerClient.js'
import { wakeDevices } from '../devices/notice.js'
import { readAccountDials } from '../lib/accountDial.js'
import { askAccounts, DeviceLimits, tellLimits, type DeviceLimitsDeps } from './devicesLimits.js'

vi.mock('../agentClient/daemon.js', () => ({ openDaemon: vi.fn(), whereFor: () => ({ port: 1, dataDir: '/other', machineId: 'm' }) }))
vi.mock('../devices/listenerClient.js', () => ({ askDevices: vi.fn() }))
vi.mock('../devices/notice.js', () => ({ wakeDevices: vi.fn() }))
vi.mock('../lib/accountDial.js', () => ({ readAccountDials: vi.fn() }))

const STOP = '0123456789abcdef', NOW = Date.UTC(2026, 11, 20, 5, 0), HOUR = 3_600_000
type Shown = Parameters<DeviceLimitsDeps['shown']>

/** The list as the service has it, and what it was asked. */
let list: Record<string, unknown> | Error, asked: [string, Record<string, unknown>][], answer: Record<string, unknown> | Error
let shown: Shown[], gone: [string, string][], logs: string[], later: { ms: number; run: () => void }[]
beforeEach(() => {
  list = { choices: [] }; answer = { ok: true }
  asked = []; shown = []; gone = []; logs = []; later = []
})
const limits = (over: Partial<DeviceLimitsDeps> = {}) => new DeviceLimits({
  ask: async (type, payload) => {
    asked.push([type, payload])
    const said = type === 'accounts_choices' ? list : answer
    if (said instanceof Error) throw said
    return said
  },
  shown: (...one) => { shown.push(one) },
  gone: (...one) => { gone.push(one) },
  computer: () => 'Studio', now: () => NOW, clock: () => ({ h24: false, offsetMin: () => 0 }),
  after: (ms, run) => { later.push({ ms, run }) }, log: (line) => { logs.push(line) }, ...over,
})
const told = (state: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => ({
  agentId: 'one', engine: 'claude', from: 'Work', to: 'Personal', codex: false,
  state: { show: 'choice', stop: STOP, from: 'id-work', to: 'id-personal', resetsAt: NOW + 3 * HOUR, ...state }, ...over,
})
const rows = () => shown.map(([agentId, engine, { stop, go, words }]) => ({ agentId, engine, stop, go, ...words() }))
const failed = () => Object.assign(new Error('/fixture/private'), { code: 'EIO' })

describe('what the dials show of an agent at its limit', () => {
  it('names no account that nobody can name, and goes to none', async () => {
    list = { choices: [told({}, { from: null, to: null })] }
    await limits().read()
    expect(rows()).toMatchObject([{ go: undefined, line: expect.stringMatching(/ hit its limit/), opts: [{ key: 'wait' }] }])
  })

  it('is the line, and a switch that names the account it goes to', async () => {
    list = { choices: [told()] }
    await limits().read()
    expect(asked).toEqual([['accounts_choices', {}]])
    expect(rows()).toEqual([{ agentId: 'one', engine: 'claude', stop: STOP, go: { action: 'switch', to: 'id-personal', mayEnd: 0 },
      line: expect.stringContaining('Work hit its limit'), opts: [{ key: 'stop', label: expect.stringContaining('Personal') }, expect.objectContaining({ key: 'wait' })],
      times: [{ at: NOW + 3 * HOUR, said: '8:00 am' }] }])
  })

  it('allows the switch to end as many commands as the line says it will', async () => {
    list = { choices: [told({ show: 'refused', why: 'commands', commands: 2 })] }
    await limits().read()
    expect(rows()).toMatchObject([{ go: { action: 'switch', to: 'id-personal', mayEnd: 2 }, line: expect.stringContaining('2 commands will stop') }])
  })

  it('after the lab refused it, is the way back to the account it was on', async () => {
    list = { choices: [], refused: [told({ show: 'refused', why: 'lab_refused' })] }
    await limits().read()
    expect(rows()).toMatchObject([{ go: { action: 'back', to: 'id-work', mayEnd: 0 }, opts: [{ key: 'stop', label: 'Go back to Work' }] }])
  })

  it('with no other account, is the line and no switch', async () => {
    list = { choices: [told({ show: 'none', to: undefined }, { to: null })] }
    await limits().read()
    expect(shown[0]![2].go).toBeUndefined()
    expect(shown[0]![2].words().opts.map(({ key }) => key)).not.toContain('stop')
  })

  it('with only paused ones left, says the others are paused (#5904)', async () => {
    list = { choices: [told({ show: 'none', paused: true })] }
    await limits().read()
    expect(rows()).toMatchObject([{ go: undefined, line: 'Work hit its limit (resets 8:00 am) · Others are paused' }])
  })

  it('is nothing of a switch under way, nor of what is no agent at its limit', async () => {
    list = { choices: [told({ show: 'moving' }), null, {}, { agentId: 'two' }, told({}, { engine: 'other' }), told({ stop: undefined })] }
    await limits().read()
    expect([shown, gone]).toEqual([[], []])
  })

  it('goes as the service has it no more, and once', async () => {
    const at = limits()
    list = { choices: [told()] }
    await at.read()
    list = { choices: [] }
    await at.read(); await at.read()
    expect(gone).toEqual([['one', STOP]])
  })

  it('stays with no answer, which is asked for again a few times and logged once, with no word of it', async () => {
    const at = limits()
    list = { choices: [told()] }
    await at.read()
    list = failed()
    await at.read()
    for (const ms of [1_000, 5_000, 25_000]) {
      const next = later.shift()!
      expect(next.ms).toBe(ms)
      next.run()
      await vi.waitFor(() => expect(asked.length).toBeGreaterThan(0))
      await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    }
    expect([later, gone, logs.length]).toEqual([[], [], 1])
    expect(logs[0]).toMatch(/^\[device\] limits · not read · /)
    expect(logs[0]).not.toContain('private')
  })

  it('an answer with no list is no empty list', async () => {
    const at = limits()
    list = { choices: [told()] }
    await at.read()
    list = { error: 'UNSUPPORTED' }
    await at.read()
    expect([gone, later.length]).toEqual([[], 1])
  })

  it('a change during a read is read once more, however many there were', async () => {
    const answers: ((value: Record<string, unknown>) => void)[] = []
    const ask = vi.fn(() => new Promise<Record<string, unknown>>((resolve) => { answers.push(resolve) }))
    const at = limits({ ask })
    const first = at.read()
    void at.read(); void at.read()
    answers[0]!({ choices: [] })
    await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(2))
    answers[1]!({ choices: [told()] })
    await first
    expect([ask.mock.calls.length, shown.length]).toEqual([2, 1])
  })
})

describe('a press', () => {
  const GO: ChoicePick = { key: 'stop', agentId: 'one', stop: STOP, go: { action: 'switch', to: 'id-personal', mayEnd: 2 } }

  it.each<[string, ChoicePick, Record<string, unknown>]>([
    ['a switch goes to the account the row named', GO, { action: 'switch', to: 'id-personal', mayEnd: 2 }],
    ['the way back names its account too', { ...GO, go: { action: 'back', to: 'id-work', mayEnd: 0 } }, { action: 'back', to: 'id-work', mayEnd: 0 }],
    ['Wait answers the menu as it was on the row', { key: 'wait', agentId: 'one', stop: STOP, menu: ['Stop', 'Wait'] }, { action: 'wait', menu: ['Stop', 'Wait'] }],
    ['Not now, with no menu', { key: 'wait', agentId: 'one', stop: STOP }, { action: 'dismiss' }],
  ])('%s', async (_, pick, what) => {
    expect(await limits().press(pick)).toBe(true)
    expect(asked).toEqual([['accounts_switch', { agentId: 'one', stop: STOP, ...what }]])
    expect(logs).toEqual([`[device] limit · ${what.action} · sent`])
  })

  it('one under way already is taken', async () => {
    answer = { error: 'ALREADY' }
    expect(await limits().press(GO)).toBe(true)
  })

  it.each<[string, () => Record<string, unknown> | Error, string]>([
    ['the account is another now', () => ({ error: 'STALE_OFFER' }), 'STALE_OFFER'],
    ['no answer', failed, ''],
    ['an answer with words of its own', () => ({ error: '/fixture/private went wrong' }), 'other'],
  ])('%s: it was not taken, and the row is read again', async (_, said, why) => {
    answer = said()
    expect(await limits().press(GO)).toBe(false)
    await vi.waitFor(() => expect(asked.map(([type]) => type)).toEqual(['accounts_switch', 'accounts_choices']))
    expect(logs[0]).toContain(`[device] limit · switch · not sent · ${why}`)
    expect(logs.join()).not.toContain('private')
  })
})

describe('the service and the dials\' process', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('the service is asked through the daemon of its own folder, on a line that is closed whatever it answers', async () => {
    const request = vi.fn(async (): Promise<Record<string, unknown>> => ({ choices: [] })), close = vi.fn()
    vi.mocked(openDaemon).mockResolvedValue({ machineId: 'm', request, close })
    expect(await askAccounts('/data')('accounts_choices', {})).toEqual({ choices: [] })
    expect([vi.mocked(openDaemon).mock.calls, request.mock.calls]).toEqual([[[{ port: 1, dataDir: '/data', machineId: 'm' }]], [['accounts_choices', {}, 15_000]]])
    request.mockRejectedValue(failed())
    await expect(askAccounts('/data')('accounts_choices', {})).rejects.toThrow()
    expect(close).toHaveBeenCalledTimes(2)
  })

  const answers = (...whys: string[]) => vi.mocked(askDevices).mockImplementation(async (_dir, _message, options) => {
    const why = whys.shift()
    if (why) options!.why!(why)
    return why ? null : 204
  })
  const dials = (hosts: number) => vi.mocked(readAccountDials).mockReturnValue({ hosts: Array(hosts).fill({}), unlinked: [], here: false })

  it.each<[string, string[], number, number, number]>([
    ['heard: told once', [''], 1, 1, 0],
    ['not there, with a dial on another computer: started, and it reads for itself', ['no listener'], 1, 1, 1],
    ['not there, and no dial anywhere: left so', ['no listener'], 0, 1, 0],
  ])('%s', async (_, whys, hosts, told, woken) => {
    answers(...whys); dials(hosts)
    await tellLimits('/data')
    expect(vi.mocked(askDevices).mock.calls.map(([dir, message]) => [dir, message])).toEqual(Array(told).fill(['/data', { type: 'limits' }]))
    expect(wakeDevices).toHaveBeenCalledTimes(woken)
  })

  it.each<[string, number | null, string]>([['its rate refuses it', 429, ''], ['it cuts the line', null, 'error ECONNRESET'], ['it is too late', null, 'timeout before headers (2000 ms)']])(
    'there, and %s: not heard, and whoever told it knows', async (_, status, why) => {
      vi.mocked(askDevices).mockImplementation(async (_dir, _message, options) => { if (why) options!.why!(why); return status })
      dials(1)
      await expect(tellLimits('/data')).rejects.toMatchObject({ code: 'NOT_HEARD' })
      expect([vi.mocked(askDevices).mock.calls.length, vi.mocked(wakeDevices).mock.calls.length]).toEqual([1, 0])
    })
})
