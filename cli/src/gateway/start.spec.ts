import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DevLogMember } from '../lib/e2ee/deviceLog.js'
import type { DeviceRemovalNotice } from '../lib/e2ee/deviceLogSyncer.js'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { env } from '../config/env.js'
import type { GatewayEvents } from '../core/api.js'
import { emptyDevLogState } from '../lib/e2ee/deviceLog.js'
import { DeviceLogStore } from '../lib/e2ee/deviceLogStore.js'
import { MachinePeerStore } from '../lib/e2ee/machinePeers.js'
import { E2eeStore } from '../lib/e2ee/store.js'
import { accountTrustSwitcher, announceNewDevice, postDeviceAck, reportRemovedDevice, signDropped, startGateway } from './start.js'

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
  it('is taken out of the log in the name of whoever told it, if the log holds it and it is not this computer', () => {
    const remove = vi.fn(async () => ({ ok: true as const }))
    const members = [{ pub: 'held', self: false }, { pub: 'me', self: true }]
    const drop = signDropped({ list: () => ({ members }), remove } as unknown as Parameters<typeof signDropped>[0])
    drop('held', 'teller')
    drop('me', 'teller')
    drop('gone', 'teller')
    drop('held')
    expect(remove.mock.calls).toEqual([['held', 'teller'], ['held', undefined]])
  })
})

describe('the trust group as the gateway starts', () => {
  const E2E = join(env.ADAPTER_DATA_DIR, 'e2e')
  const key = (n: number) => Buffer.alloc(32, n).toString('base64')
  const id = (n: number) => String(n).repeat(32)
  const machine = (n: number) => ({ pub: key(n), kind: 'machine', machineId: id(n), label: `box ${n}`, at: n })
  const start = (signedIn: boolean) => startGateway({
    events: new Proxy({}, { get: () => () => undefined }) as GatewayEvents, tokens: { accessToken: async () => { throw new Error('offline') } },
    machineId: id(1), computerId: id(1), autonomousEnv: 'test', signedIn, machineName: 'here', hostname: 'here', account: { machineId: signedIn ? id(1) : null } as never,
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
})
