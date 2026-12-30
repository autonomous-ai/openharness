import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DevLogMember } from '../lib/e2ee/deviceLog.js'
import type { DeviceRemovalNotice } from '../lib/e2ee/deviceLogSyncer.js'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { env } from '../config/env.js'
import type { GatewayEvents } from '../core/api.js'
import { emptyDevLogState } from '../lib/e2ee/deviceLog.js'
import { DeviceLogStore } from '../lib/e2ee/deviceLogStore.js'
import { MachinePeerStore } from '../lib/e2ee/machinePeers.js'
import { E2eeStore } from '../lib/e2ee/store.js'
import { accountTrustSwitcher, accountVault, announceNewDevice, markDevicesSeen, postDeviceAck, reportRemovedDevice, signDropped, startGateway, type GatewayHost } from './start.js'
import { b64e, newIdentity } from '../lib/e2ee/core.js'
import { openVault, sealVault } from '../lib/e2ee/connectorVault.js'

describe('postDeviceAck', () => {
  // The backend's refusal is its own text: a code reads as itself, anything else by its length.
  it.each([
    ['a code', 'ACK_INVALID', '(500: ACK_INVALID)'],
    ['anything else', '/Users/sentinel', '(500: text(15))'],
  ])('a refusal whose code is %s is logged by it', async (_, code, shown) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const backend = vi.fn(async () => ({ status: 500, body: { error: { code } } }))
    try {
      expect(await postDeviceAck({ backend }, { sig: 'ack' })).toBe(false)

      expect(backend).toHaveBeenCalledWith('POST', '/api/device-keys/acks', { ack: { sig: 'ack' } }, 10_000)
      const lines = log.mock.calls.map((call) => call.map(String).join(' ')).join('\n')
      expect(lines).not.toContain('sentinel')
      expect(lines).toBe(`[devlog] the backend did not keep "It's mine" ${shown}`)
    } finally {
      log.mockRestore()
    }
  })
})

describe('accountTrustSwitcher', () => {
  it.each([[false], [true]])('saves what waits before the files move, and starts over after, the move failing: %s', (fails) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const did: string[] = []
    const does = (what: string) => () => { did.push(what) }
    accountTrustSwitcher({
      e2ee: { finishUnpairing: () => { did.push('unpairings'); return true }, reloadPaired: does('reload') },
      syncer: { settleBlocks: does('blocks'), reset: does('reset') },
      relayPool: { close: does('close') },
    }, (from, to) => { did.push(`${from} to ${to}`); if (fails) throw new Error('fixture') })('a', 'b')
    expect(did).toEqual(['unpairings', 'blocks', 'a to b', 'reload', 'close', 'reset'])
    expect(log).toHaveBeenCalledTimes(fails ? 1 : 0)
    log.mockRestore()
  })
})

describe('accountVault', () => {
  const [here, other, waiting, removed, left] = [newIdentity(), newIdentity(), newIdentity(), newIdentity(), newIdentity()]
  const pub = (id: { pub: Uint8Array }): string => b64e(id.pub)
  const setup = (over: { frozen?: boolean; ins?: () => string[]; hasList?: () => boolean; members?: () => Array<typeof here>; readToHead?: () => Promise<boolean> } = {}) => {
    const lines: string[] = [], tell = vi.fn(), readToHead = vi.fn(over.readToHead ?? (async () => true))
    const vault = accountVault({
      hasList: over.hasList ?? (() => true), readToHead,
      list: () => ({ frozen: over.frozen ? { reason: 'fork' } : null, members: (over.members?.() ?? [here, other, waiting, removed]).map((id) => ({ pub: pub(id), kind: 'machine' })) }) as never,
      sealsFor: over.ins ?? (() => [pub(here), pub(other)]),
    }, () => here, tell, (line) => lines.push(line))
    return { vault, lines, tell, readToHead }
  }
  const vault = (over: Parameters<typeof setup>[0] = {}) => setup(over).vault

  it('seals for the machines that are in', async () => {
    const envelope = await vault().seal('kept')
    expect(Object.keys(envelope.keys as object).sort()).toEqual([pub(here), pub(other)].sort())
    expect(openVault(envelope, waiting, new Set([pub(here)]))).toBeNull()
  })

  it('an envelope sealed for more machines is read, and is complete', async () => {
    const before = sealVault('kept', other, [pub(here), pub(waiting)])
    expect(await vault().open(before)).toEqual({ plaintext: 'kept', complete: true })
    expect(openVault(await vault().seal('kept'), waiting, new Set([pub(here)]))).toBeNull()
  })

  it.each([['one that waits', waiting], ['one removed here that the list still has', removed], ['one that is in, not for this one', other]])('what %s keeps there is waited for, never written over', async (_name, by) => {
    expect(await vault().open(sealVault('theirs', by, by === other ? [] : [pub(here)]))).toBeNull()
  })

  it('what only a machine off the list kept is written anew, once the list was read to its end after it came', async () => {
    const t = setup()
    const byLeft = sealVault('old', left, [pub(here)])
    expect(await t.vault.open(byLeft)).toBeNull()
    await vi.waitFor(() => expect(t.tell).toHaveBeenCalledOnce())
    expect(await t.vault.open(byLeft)).toEqual({ stranded: true })
    expect(t.readToHead).toHaveBeenCalledOnce()
    // Another one is another question, one from the same computer for the same ones too.
    expect(await t.vault.open(sealVault('old', left, [pub(here)]))).toBeNull()
  })

  it('a list that was not read to its end answers nothing: asked again each time, never written anew', async () => {
    const t = setup({ readToHead: async () => false })
    const byLeft = sealVault('old', left, [pub(here)])
    for (const times of [1, 2]) {
      expect(await t.vault.open(byLeft)).toBeNull()
      await vi.waitFor(() => expect(t.readToHead).toHaveBeenCalledTimes(times))
      await new Promise(setImmediate)
    }
    expect(t.tell).not.toHaveBeenCalled()
    expect(t.lines).toHaveLength(1)
  })

  it('one whose computer joined since the list was last read is opened, not written over', async () => {
    let joined = false
    const t = setup({ readToHead: async () => { joined = true; return true }, members: () => (joined ? [here, left] : [here]), ins: () => (joined ? [pub(here), pub(left)] : [pub(here)]) })
    const byNew = sealVault('theirs', left, [pub(here)])
    expect(await t.vault.open(byNew)).toBeNull()
    await vi.waitFor(() => expect(t.tell).toHaveBeenCalledOnce())
    expect(await t.vault.open(byNew)).toMatchObject({ plaintext: 'theirs' })
  })

  it('its own, sealed for others too, waits for the list as well: written over before, it would be for this one alone', async () => {
    let read = false
    const t = setup({ hasList: () => read, ins: () => (read ? [pub(here), pub(other)] : []), readToHead: async () => { await null; return (read = true) } })
    const own = sealVault('mine', here, [pub(other)])
    expect(await t.vault.open(own)).toBeNull()
    await vi.waitFor(() => expect(t.tell).toHaveBeenCalledOnce())
    expect(await t.vault.open(own)).toEqual({ plaintext: 'mine', complete: true })
  })

  it('waits while the list was not read yet, says so once, and goes by the list when it is there', async () => {
    let read = false, answers = false
    const t = setup({ hasList: () => read, ins: () => (read ? [pub(here), pub(other)] : []), readToHead: async () => { await null; return (read = answers) } })
    const [byOther, byLeft] = [sealVault('theirs', other, [pub(here)]), sealVault('old', left, [pub(here)])]
    for (const envelope of [byOther, byLeft, byOther]) expect(await t.vault.open(envelope)).toBeNull()
    expect(t.lines).toEqual(['[connectors] the account\'s saved connections wait until its device list was read'])
    // This computer's own is read as ever, and what it has is sealed for itself: the list is asked for then too.
    expect(await t.vault.open(sealVault('mine', here, []))).toMatchObject({ plaintext: 'mine' })
    await new Promise(setImmediate)
    answers = true
    expect(Object.keys((await t.vault.seal('mine')).keys as object)).toEqual([pub(here)])
    await vi.waitFor(() => expect(t.tell).toHaveBeenCalledOnce())
    expect(await t.vault.open(byOther)).toEqual({ plaintext: 'theirs', complete: true })
    expect(Object.keys((await t.vault.seal('mine')).keys as object).sort()).toEqual([pub(here), pub(other)].sort())
  })

  it('seals nothing from a frozen list, nor while it cannot be told who is in', async () => {
    await expect(vault({ frozen: true }).seal('kept')).rejects.toThrow('frozen')
    const unread = vault({ ins: () => { throw new Error('unreadable') } })
    await expect(unread.seal('kept')).rejects.toThrow('unreadable')
    await expect(unread.open(sealVault('kept', other, [pub(here)]))).rejects.toThrow('unreadable')
  })
})

describe('markDevicesSeen', () => {
  const devlog = (waits: string[], shared = true) => ({ dismiss: vi.fn(async () => shared), waits: (pub: string) => waits.includes(pub), stillOut: (_pub: string) => false })

  it('one whose suspension the word lifted, and that waits now: done, and said', async () => {
    const log = { ...devlog(['a'], false), waits: vi.fn(() => true).mockReturnValueOnce(false) }
    expect(await markDevicesSeen(log, { pub: 'a', confirm: true })).toEqual({ status: 200, body: { ok: true, shared: false, waits: true } })
  })

  it.each([[{ pub: 'a', confirm: true }], [{ pubs: ['a'], confirm: true }], [{ pubs: ['a'] }]])('one that waits for its link is said to: %j', async (body) => {
    const log = devlog(['a'], false)
    expect(await markDevicesSeen(log, body)).toEqual({ status: 409, body: { error: 'WAITS_FOR_LINK' } })
    expect(log.dismiss).toHaveBeenCalledExactlyOnceWith(body)
  })

  it.each([[{ pub: 'b', confirm: true }], [{ pubs: ['b'], confirm: true }]])('“It’s mine” on one there is no room for is refused: %j', async (body) => {
    const log = { ...devlog([], false), stillOut: (pub: string) => pub === 'b' }
    expect(await markDevicesSeen(log, body)).toEqual({ status: 409, body: { error: 'NO_ROOM' } })
    expect(await markDevicesSeen(log, { pubs: ['b'] })).toEqual({ status: 200, body: { ok: true } })
  })

  it.each([[{ pubs: ['a', 'b'] }, { ok: true }], [{}, { ok: true }], [{ baseline: true }, { ok: true }], [{ pub: 'b', confirm: true }, { ok: true, shared: true }]])('a list that was looked at, or another device, is not: %j', async (body, answer) => {
    expect(await markDevicesSeen(devlog(['a']), body)).toEqual({ status: 200, body: answer })
  })
})

describe('the device key log\'s news', () => {
  // Two keys of 32 bytes, all 7s and all 9s, and their fingerprints.
  const PUB = 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc='
  const FP = '4BB0·6F8E·4E3A·7715'
  const SIGNER = 'CQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQk='
  const SIGNER_FP = '8C0C·C17A·0494·2CC4'
  // A device's label is what a person named it, here a path naming their home: the windows show it, the log never.
  const LABEL = '/Users/sentinel/laptop'
  const member: DevLogMember = { pub: PUB, kind: 'machine', machineId: 'm-1', label: LABEL, addedAt: 5, seq: 3 }
  const notice = (over: Partial<DeviceRemovalNotice>): DeviceRemovalNotice => ({
    pub: PUB, label: LABEL, kind: 'viewer', fingerprint: FP, signer: SIGNER, signerLabel: '/Users/sentinel/phone',
    signerFingerprint: SIGNER_FP, signerPending: false, selfRemoved: false, at: 9, ...over,
  })
  const heard = (run: (events: { toWindows: (frame: Record<string, unknown>) => void }) => void) => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const frames: Record<string, unknown>[] = []
    try {
      run({ toWindows: (frame) => frames.push(frame) })
      return { lines: log.mock.calls.map((call) => call.map(String).join(' ')), frames }
    } finally {
      log.mockRestore()
    }
  }

  it('says a new device by its kind and fingerprint, and hands the windows its label', () => {
    const { lines, frames } = heard((events) => announceNewDevice(events, member))
    expect(lines).toEqual([`[devlog] NEW DEVICE on this account: ${FP} (machine) — not yours? harness devices remove ${FP}`])
    expect(frames).toEqual([{ type: 'device_key_added', payload: { pub: PUB, label: LABEL, kind: 'machine', machineId: 'm-1', at: 5, fingerprint: FP } }])
  })

  it.each([
    ['signed out', { selfRemoved: true }, `[devlog] ${FP} (viewer) signed out of this account`],
    ['removed by a new device', { signerPending: true },
      `[devlog] ⚠ ${FP} (viewer) was removed by a NEW device you have not looked at: ${SIGNER_FP} — not yours? harness devices remove ${SIGNER_FP}`],
    ['removed by another device', {}, `[devlog] ${FP} (viewer) was removed from this account by ${SIGNER_FP}`],
    ['removed on another device\'s word', { toldBy: { pub: 'k', label: '/Users/sentinel/ipad', fingerprint: 'TOLD', flagged: false } },
      `[devlog] ${FP} (viewer) was removed from this account by ${SIGNER_FP}, told by TOLD`],
    ['removed on a new device\'s word', { toldBy: { pub: 'k', label: '/Users/sentinel/ipad', fingerprint: 'TOLD', flagged: true } },
      `[devlog] ⚠ ${FP} (viewer) was removed from this account by ${SIGNER_FP}, told by a NEW device: TOLD — not yours? harness devices remove TOLD`],
    ['removed on its own word, new here', { toldBy: { pub: PUB, label: LABEL, fingerprint: FP, flagged: true } },
      `[devlog] ⚠ ${FP} (viewer) was removed from this account by ${SIGNER_FP}, told by a NEW device: ${FP}`],
    ['removed on the word of a device the log does not hold', { toldBy: { pub: 'k', label: '', fingerprint: 'TOLD', flagged: true } },
      `[devlog] ⚠ ${FP} (viewer) was removed from this account by ${SIGNER_FP}, told by an unknown device: TOLD`],
    ['removed on the word of a device not named', { toldBy: { pub: '', label: '', fingerprint: '', flagged: true } },
      `[devlog] ⚠ ${FP} (viewer) was removed from this account by ${SIGNER_FP}, told by an unknown device`],
  ])('says a device %s by the fingerprints, and hands the windows the labels', (_, over, line) => {
    const { lines, frames } = heard((events) => reportRemovedDevice(events, notice(over)))
    expect(lines).toEqual([line])
    expect(lines.join('\n')).not.toContain('sentinel')
    expect(frames).toEqual([{ type: 'device_key_removed', payload: notice(over) }])
  })
})

describe('a key the trust group dropped', () => {
  const group = (over: Partial<Parameters<typeof signDropped>[1]> = {}): Parameters<typeof signDropped>[1] =>
    ({ syncAll: async () => {}, tombstoned: () => true, toldAgain: () => new Set<string>(), isBlocked: () => false, ...over })

  it('is taken out of the log in the name of whoever told it, if the log holds it and it is not this computer', async () => {
    const remove = vi.fn(async () => ({ ok: true as const }))
    const members = [{ pub: 'held', self: false }, { pub: 'me', self: true }]
    const drop = signDropped({ list: () => ({ members }), remove } as unknown as Parameters<typeof signDropped>[0], group())
    drop('held')
    drop('me', 'teller')
    drop('gone', 'teller')
    expect(remove.mock.calls).toEqual([['held']])
    drop('held', 'teller')
    await vi.waitFor(() => expect(remove.mock.calls).toEqual([['held'], ['held', 'teller']]))
  })

  it.each<[string, Partial<Parameters<typeof signDropped>[1]>, number]>([
    ['is linked again, as another computer says', { tombstoned: () => false }, 0],
    ['is told of again, as another computer says', { toldAgain: () => new Set(['held']) }, 0],
    ['is still out', {}, 1],
    ['is still out, by the block alone', { tombstoned: () => false, isBlocked: () => true }, 1],
    ['is still out, and no other computer answers', { syncAll: async () => { throw new Error('offline') } }, 1],
  ])('told by another device, waits for what the other computers know, and %s', async (_, over, signed) => {
    const remove = vi.fn(async () => ({ ok: true as const }))
    let answer = (): void => {}
    const asked = new Promise<void>((resolve) => { answer = resolve })
    const deps = group(over)
    const syncAll = vi.fn(async (everyone?: boolean) => { await asked; await deps.syncAll(everyone) })
    signDropped({ list: () => ({ members: [{ pub: 'held', self: false }] }), remove } as unknown as Parameters<typeof signDropped>[0], { ...deps, syncAll })('held', 'teller')
    await new Promise((resolve) => setImmediate(resolve))
    expect(syncAll.mock.calls).toEqual([[true]])
    expect(remove).not.toHaveBeenCalled()
    answer()
    await new Promise((resolve) => setImmediate(resolve))
    expect(remove).toHaveBeenCalledTimes(signed)
  })
})

describe('the trust group as the gateway starts', () => {
  const E2E = join(env.ADAPTER_DATA_DIR, 'e2e')
  const key = (n: number) => Buffer.alloc(32, n).toString('base64')
  const id = (n: number) => String(n).repeat(32)
  const machine = (n: number) => ({ pub: key(n), kind: 'machine', machineId: id(n), label: `box ${n}`, at: n })
  const start = (signedIn: boolean, heard: Partial<GatewayEvents> = {}, over: Partial<GatewayHost> = {}) => startGateway({
    events: new Proxy(heard, { get: (own, name) => own[name as keyof GatewayEvents] ?? (() => undefined) }) as GatewayEvents, tokens: { accessToken: async () => { throw new Error('offline') } },
    machineId: id(1), computerId: id(1), autonomousEnv: 'test', signedIn, machineName: 'here', hostname: 'here', account: { machineId: signedIn ? id(1) : null } as never, ...over,
  })
  const trusted = () => { const store = new E2eeStore(); store.init(); return [2, 3].filter((n) => store.isPaired(key(n)) || new MachinePeerStore().get(id(n))) }
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline') }))
    rmSync(E2E, { recursive: true, force: true })
    mkdirSync(E2E, { recursive: true })
    writeFileSync(join(E2E, 'group.json'), JSON.stringify({ members: [machine(2), machine(3)], removed: [] }), { mode: 0o600 })
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); rmSync(E2E, { recursive: true, force: true }) })

  it.each([
    ['trusts its members but the ones the device log holds back', true, () => { new DeviceLogStore().write({ ...new DeviceLogStore().read(), state: emptyDevLogState('acct'), suspended: [key(2)] }) }, [3]],
    ['never trusts a key this computer had', true, () => { writeFileSync(join(E2E, 'own-keys.json'), JSON.stringify({ former: [{ pub: key(2), acct: 'acct' }] })) }, [3]],
    ['trusts nobody new while the device log cannot be read', true, () => { writeFileSync(join(E2E, 'devlog.json'), '{') }, []],
    ['waits for the sign-in', false, () => {}, []],
  ] as Array<[string, boolean, () => void, number[]]>)('%s', async (_name, signedIn, log, there) => {
    log()
    const started = start(signedIn)
    try {
      expect(trusted()).toEqual(there)
      if (signedIn) return
      started.ops.account({ machineId: id(1), signIn: null })
      expect(trusted()).toEqual([2, 3])
    } finally { await started.stop() }
  })

  it('a change of the device list is told to the windows and the services that go by it', async () => {
    new DeviceLogStore().write({ ...new DeviceLogStore().read(), state: emptyDevLogState('acct'), pending: [key(2)] })
    const notice = vi.fn()
    const started = start(true, { notice })
    try {
      await started.requests.gateway_http({ method: 'POST', target: '/api/devices/dismiss', body: '{}' }, { local: true, owner: true, door: 'socket' } as never, new AbortController().signal)
      expect(notice).toHaveBeenCalledWith({ type: 'device_keys_changed' })
    } finally { await started.stop() }
  })

  it.each([['goes aside, and the gateway starts again', true], ['cannot be read, and the gateway goes on', false]])('a key to be replaced %s', async (_name, held) => {
    const pub = b64e(new E2eeStore().init().pub)
    const signIn = { epoch: 'two', adopted: false, at: Date.now(), acct: null }
    new DeviceLogStore().write({ ...new DeviceLogStore().read(), state: { ...emptyDevLogState('acct'), removed: [pub] }, owner: 'two' })
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const startAgain = vi.fn()
    const started = start(true, {}, { startAgain, account: { machineId: id(1), signIn } as never })
    try {
      const identity = join(E2E, 'identity.json')
      if (!held) writeFileSync(identity, '{')
      vi.advanceTimersByTime(10 * 60_000)
      const said = () => vi.mocked(console.log).mock.calls.map(String).some((line) => line.includes(held ? 'takes a new key' : 'could not take a new key'))
      await vi.waitFor(() => expect(said()).toBe(true))
      expect(startAgain).toHaveBeenCalledTimes(held ? 1 : 0)
      expect(existsSync(identity)).toBe(!held)
      expect(readdirSync(E2E).some((f) => f.startsWith('identity.json.removed-'))).toBe(held)
    } finally { vi.useRealTimers(); await started.stop() }
  })
})
