import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { env } from '../config/env.js'
import { accountMachines, isLinked } from './computers.js'

const PEERS = join(env.ADAPTER_DATA_DIR, 'e2e', 'machinePeers.json')
const HERE = { port: 4711, dataDir: env.ADAPTER_DATA_DIR, machineId: 'here' }
afterEach(() => rmSync(PEERS, { force: true }))

const answers = (status: number, body: unknown) => {
  const asked: string[] = []
  const fetch = (async (url: string) => { asked.push(url); return new Response(JSON.stringify(body), { status }) }) as unknown as typeof globalThis.fetch
  return { asked, machines: () => accountMachines(HERE, fetch) }
}
const row = (machineId: string, status: string, over: Record<string, unknown> = {}) => ({ machineId, name: `name of ${machineId}`, status, ...over })

describe("the account's computers", () => {
  it("are asked of this computer's daemon, each with whether it is on, without those another account shared", async () => {
    const { asked, machines } = answers(200, { success: true, data: { machines: [
      row('here', 'running'), row('on', 'running'), row('off', 'offline'), row('gone', 'stopped'), row('new', 'starting'),
      row('theirs', 'running', { isShared: true }), { name: 'no id' }, null,
    ] } })
    expect((await machines()).map(({ machineId, local, state }) => [machineId, local, state])).toEqual([
      ['here', true, 'ready'], ['on', false, 'ready'], ['off', false, 'offline'], ['gone', false, 'offline'], ['new', false, 'unknown'],
    ])
    expect(asked).toEqual(['http://127.0.0.1:4711/api/machines'])
  })

  it('are this one alone signed out, as the daemon says it', async () => {
    expect(await answers(200, { machines: [row('here', 'running')] }).machines()).toHaveLength(1)
  })

  it.each([
    [503, { error: 'UNAVAILABLE' }], [409, { error: { code: 'ACCOUNT_CHANGED' } }], [200, { machines: 'none' }], [200, null],
  ])('are no list at all when they can\'t be read: %i %j rejects', async (status, body) => {
    await expect(answers(status, body).machines()).rejects.toMatchObject({ code: 'MACHINES_UNREAD' })
  })
})

describe('a linked computer', () => {
  const peers = (...list: unknown[]) => {
    mkdirSync(join(env.ADAPTER_DATA_DIR, 'e2e'), { recursive: true, mode: 0o700 })
    writeFileSync(PEERS, JSON.stringify(list), { mode: 0o600 })
  }
  const peer = (machineId: string, over = {}) => ({ machineId, pub: 'made-up', label: 'x', linkedAt: 1, ...over })

  it("is one pinned here, and not as another account's share", () => {
    expect(isLinked('a')).toBe(false)
    peers(peer('a'), peer('theirs', { shared: true }))
    expect(['a', 'theirs', 'b'].map(isLinked)).toEqual([true, false, false])
  })

  it('is not said to be linked no more by a file that can\'t be read: that throws', () => {
    peers(peer('a'))
    writeFileSync(PEERS, '{"half', { mode: 0o600 })
    expect(() => isLinked('a')).toThrow()
  })
})
