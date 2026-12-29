/**
 * The account's connections kept the same on every computer (vaultSync.ts): the merge, and two computers
 * against one backend that keeps an envelope under a revision, as routes/connectorVault.ts does.
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FakeService, saving } from '../../testing/connectorServers.js'
import { Flows } from './connect.js'
import { LocalSignIn } from './oauth.js'
import { refresh } from './renew.js'
import { Store, type Client, type Token } from './store.js'
import { merge, parseSnapshot, snapshotOf, VaultSync, vaultPortOf, type Snapshot, type VaultPort } from './vaultSync.js'

const token = (access: string, obtained: number, extra: Partial<Token> = {}): Token => ({
  access_token: access, refresh_token: `r-${access}`, source: 'dcr', issuer: 'https://mcp.linear.app', obtained_at: obtained,
  mcp_entry: { url: 'https://mcp.linear.app/mcp', headers: { Authorization: `Bearer ${access}` } }, ...extra,
})
const client = (id: string): Client => ({ client_id: id, client_secret: '', token_endpoint_auth_method: 'none', authorization_endpoint: 'https://linear.app/authorize',
  token_endpoint: 'https://linear.app/token', redirect_uri: 'http://127.0.0.1:51789/callback', registered_at: 1 })
const snap = (connections: Snapshot['connections'], removed: Snapshot['removed'] = {}): Snapshot => ({ v: 1, connections, removed })

describe('merging two computers\' connections', () => {
  const now = 2_000_000_000

  it('keeps the token issued last, and a disconnect over every older one', () => {
    const a = snap({ linear: { token: token('a1', now - 300) }, notion: { token: token('n1', now - 300) } })
    const b = snap({ linear: { token: token('b2', now - 100) } }, { notion: now - 200 })
    const merged = merge(a, b, now)
    expect(merged.connections.linear.token.access_token).toBe('b2')
    expect(merged.connections.notion).toBeUndefined()
    expect(merged.removed).toEqual({ notion: now - 200 })
    // Connected again after the disconnect: the newer connection stays.
    expect(merge(snap({ notion: { token: token('n2', now - 100) } }), b, now).connections.notion.token.access_token).toBe('n2')
  })

  it('lets a renewal made in time beat the stale copy another computer could not renew', () => {
    // A renewed (rotating the refresh token) while B, too late, tried the old one and marked it.
    const a = snap({ linear: { token: token('fresh', 300) } })
    const b = snap({ linear: { token: token('old', 200, { needs_reconnect: true }) } })
    expect(merge(a, b, now).connections.linear.token).toMatchObject({ access_token: 'fresh' })
    expect(merge(b, a, now).connections.linear.token.needs_reconnect).toBeUndefined()
    // The same token, dead on one computer: dead on all.
    const same = merge(snap({ linear: { token: token('t', 200) } }), b, now)
    expect(same.connections.linear.token.needs_reconnect).toBe(true)
  })

  it('carries the OAuth client a token was issued to, and forgets old disconnects', () => {
    const merged = merge(snap({ linear: { token: token('a', 1), client: client('c1') } }), snap({}, { old: now - 400 * 24 * 3600 }), now)
    expect(merged.connections.linear.client?.client_id).toBe('c1')
    expect(merged.removed).toEqual({})
  })

  it('takes from another computer only what this one would write itself', () => {
    expect(parseSnapshot('not json')).toBeNull()
    expect(parseSnapshot('{"v":2}')).toBeNull()
    const parsed = parseSnapshot(JSON.stringify({ v: 1, removed: { x: 'soon', y: 5 }, connections: {
      linear: { token: token('a', 1), client: { ...client('c'), token_endpoint: 'http://evil.example/token' } },
      bad: { token: { mcp_entry: { url: 'ftp://x', headers: {} } } },
    } }))!
    expect(Object.keys(parsed.connections)).toEqual(['linear'])
    expect(parsed.connections.linear.client).toBeUndefined()
    expect(parsed.removed).toEqual({ y: 5 })
  })
})

/** The backend: one envelope under a revision, written only over the revision it was read at. Sealing is
 *  plain JSON here, sealed "for" a set of machines; the real envelope is lib/e2ee/connectorVault.ts. */
class FakeBackend {
  revision = 0
  envelope: { plaintext: string, for: string[], sender: string, keys: Record<string, string> } | null = null
  writes = 0
  machines = ['A', 'B']
  /** The machines that are in as one computer sees it, where it isn't as the others do. */
  views: Record<string, string[]> = {}
  /** The computers that have not read the account's device list yet. */
  unread = new Set<string>()
  port(machine: string): VaultPort {
    const machines = () => this.unread.has(machine) ? [machine] : this.views[machine] ?? this.machines
    return {
      read: async () => ({ revision: this.revision, envelope: this.envelope }),
      write: async (base, envelope) => {
        if (base !== this.revision) return { written: false, revision: this.revision, envelope: this.envelope }
        this.revision++; this.writes++
        this.envelope = envelope as unknown as FakeBackend['envelope']
        return { written: true, revision: this.revision, envelope: this.envelope }
      },
      seal: async (plaintext) => ({ plaintext, for: [...machines()], sender: machine, keys: Object.fromEntries(machines().map(m => [m, 'k'])) }),
      open: async (envelope) => {
        const e = envelope as FakeBackend['envelope']
        if (e && this.unread.has(machine) && e.sender !== machine) return null
        // Sealed for none of the account's machines: nobody will open it (the gateway says so, gateway/start.ts).
        if (e && !e.for.some(m => machines().includes(m))) return { stranded: true }
        return e && e.for.includes(machine) ? { plaintext: e.plaintext, complete: machines().every(m => e.for.includes(m)) } : null
      },
    }
  }
}

describe('two computers and the backend', () => {
  let home: string
  const env = () => ({ HOME: home, PATH: '', XDG_CONFIG_HOME: join(home, '.config') })
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'vault-sync-')) })
  afterEach(() => { rmSync(home, { recursive: true, force: true }) })
  const computer = (name: string, backend: FakeBackend) => {
    const vault = new Store(join(home, name), env())
    return { vault, sync: new VaultSync({ vault, port: backend.port(name), env: env() }) }
  }

  it('hands a connection made on one computer to the other, and its renewal and disconnect too', async () => {
    const backend = new FakeBackend()
    const a = computer('A', backend), b = computer('B', backend)
    a.vault.save('linear', token('a1', 100), client('c-a'))
    await a.sync.run()
    expect(backend.revision).toBe(1)
    await b.sync.run()
    expect(b.vault.token('linear')?.access_token).toBe('a1')
    expect(b.vault.client('https://mcp.linear.app')?.client_id).toBe('c-a')

    // B renews it; A hears `connectors_changed` and takes the renewal.
    b.vault.save('linear', token('b2', 200))
    await b.sync.run()
    await a.sync.run()
    expect(a.vault.token('linear')?.access_token).toBe('b2')

    // A disconnects it; B drops it without recording a disconnect of its own.
    a.vault.disconnect('linear')
    await a.sync.run()
    await b.sync.run()
    expect(b.vault.token('linear')).toBeUndefined()
    expect(b.vault.removed()).toHaveProperty('linear')
    const writes = backend.writes
    await a.sync.run(); await b.sync.run()
    expect(backend.writes).toBe(writes)
  })

  it('merges into a newer envelope when another computer wrote first', async () => {
    const backend = new FakeBackend()
    const a = computer('A', backend), b = computer('B', backend)
    a.vault.save('linear', token('a1', 100))
    b.vault.save('notion', token('n1', 100, { mcp_entry: { url: 'https://mcp.notion.com/mcp', headers: {} } }))
    await a.sync.run()
    await b.sync.run()
    await a.sync.run()
    for (const side of [a, b]) expect(Object.keys(snapshotOf(side.vault).connections).sort()).toEqual(['linear', 'notion'])
  })

  it('writes nothing over an envelope not sealed for this computer, and seals again for one added since', async () => {
    const backend = new FakeBackend()
    backend.machines = ['A']
    const a = computer('A', backend), c = computer('C', backend)
    a.vault.save('linear', token('a1', 100))
    await a.sync.run()
    c.vault.save('notion', token('n1', 100))
    await c.sync.run()
    // C could not open it: nothing of C's replaced what A keeps there.
    expect(JSON.parse(backend.envelope!.plaintext).connections).toHaveProperty('linear')
    expect(backend.envelope!.for).toEqual(['A'])
    // C is a machine of the account now (`device_keys_changed`): A, which can open it, seals it for C.
    backend.machines = ['A', 'C']
    a.sync.changed(null)
    await a.sync.run()
    expect(backend.envelope!.for).toEqual(['A', 'C'])
    await c.sync.run()
    expect(Object.keys(snapshotOf(c.vault).connections).sort()).toEqual(['linear', 'notion'])
  })

  it('two computers that each let another one in settle, and seal for it again once the devices changed', async () => {
    const backend = new FakeBackend()
    backend.views = { A: ['A', 'B', 'D'], B: ['A', 'B', 'C'] }
    const a = computer('A', backend), b = computer('B', backend)
    a.vault.save('linear', token('a1', 100))
    const rounds = async () => { for (let i = 0; i < 5; i++) { await a.sync.run(); await b.sync.run() } }
    await rounds()
    const settled = backend.writes
    expect(settled).toBeLessThanOrEqual(4)
    await rounds()
    expect(backend.writes).toBe(settled)
    // What is new is written as ever, and reaches the other.
    a.vault.save('linear', token('a2', 200))
    await rounds()
    expect(b.vault.token('linear')?.access_token).toBe('a2')
    // Both let both in: said by `device_keys_changed`.
    backend.views = { A: ['A', 'B', 'C', 'D'], B: ['A', 'B', 'C', 'D'] }
    a.sync.changed(null); b.sync.changed(null)
    await rounds()
    expect(backend.envelope!.for).toEqual(['A', 'B', 'C', 'D'])
  })

  it('seals over the same envelope once for the same computers, and again for one more', async () => {
    const backend = new FakeBackend()
    backend.views = { A: ['A', 'B', 'D'], B: ['A', 'B'] }
    const a = computer('A', backend), b = computer('B', backend)
    b.vault.save('linear', token('b1', 100))
    await b.sync.run()
    const byB = backend.envelope
    const again = async () => { backend.envelope = byB; backend.revision++; await a.sync.run(); return backend.envelope!.for }
    expect(await again()).toEqual(['A', 'B', 'D'])
    expect(await again()).toEqual(['A', 'B'])
    backend.views.A = ['A', 'B', 'D', 'E']
    expect(await again()).toEqual(['A', 'B', 'D', 'E'])
  })

  it('a computer that is in on one of them alone gets each thing that is new', async () => {
    const backend = new FakeBackend()
    backend.views = { A: ['A', 'B'], B: ['A', 'B', 'C'], C: ['A', 'B', 'C'] }
    const a = computer('A', backend), b = computer('B', backend), c = computer('C', backend)
    for (const [text, at] of [['t1', 100], ['t2', 200], ['t3', 300]] as const) {
      a.vault.save('linear', token(text, at))
      for (let i = 0; i < 3; i++) { await a.sync.run(); await b.sync.run(); await c.sync.run() }
      expect(c.vault.token('linear')?.access_token).toBe(text)
    }
  })

  it('waits for the device list, then takes what the account keeps and adds its own', async () => {
    const backend = new FakeBackend()
    const a = computer('A', backend), b = computer('B', backend)
    a.vault.save('linear', token('a1', 100))
    await a.sync.run()
    backend.unread.add('B')
    b.vault.save('notion', token('n1', 100))
    await b.sync.run()
    expect(backend.writes).toBe(1)
    expect(Object.keys(snapshotOf(b.vault).connections)).toEqual(['notion'])
    backend.unread.clear()
    b.sync.changed(null)
    await b.sync.run()
    await a.sync.run()
    for (const side of [a, b]) expect(Object.keys(snapshotOf(side.vault).connections).sort()).toEqual(['linear', 'notion'])
  })

  it('an envelope none of the account opens any more is still replaced once the list is there', async () => {
    const backend = new FakeBackend()
    backend.envelope = { plaintext: '{}', for: ['X'], sender: 'X', keys: {} }
    backend.revision = 3
    const a = computer('A', backend)
    backend.unread.add('A')
    a.vault.save('linear', token('a1', 100))
    await a.sync.run()
    expect(backend.writes).toBe(0)
    backend.unread.clear()
    a.sync.changed(null)
    await a.sync.run()
    expect(backend.envelope!.for).toEqual(['A', 'B'])
    expect(JSON.parse(backend.envelope!.plaintext).connections).toHaveProperty('linear')
  })

  it('an account’s first computer saves its own though the list never comes, each change too', async () => {
    const backend = new FakeBackend()
    const a = computer('A', backend)
    backend.unread.add('A')
    for (const [text, at] of [['a1', 100], ['a2', 200]] as const) {
      a.vault.save('linear', token(text, at))
      await a.sync.run()
      expect(JSON.parse(backend.envelope!.plaintext).connections.linear.token.access_token).toBe(text)
      expect(a.vault.token('linear')?.access_token).toBe(text)
    }
  })

  it('one whose list never comes keeps its own beside what the account has, over runs and restarts', async () => {
    const backend = new FakeBackend()
    const b = computer('B', backend)
    b.vault.save('linear', token('b1', 100))
    await b.sync.run()
    const kept = backend.envelope
    backend.unread.add('A')
    const a = computer('A', backend)
    a.vault.save('notion', token('n1', 100))
    for (const side of [a, a, computer('A', backend)]) await side.sync.run()
    expect(backend.envelope).toBe(kept)
    expect(a.vault.token('notion')?.access_token).toBe('n1')
  })

  it('replaces an envelope sealed only for computers the account no longer has, so the ones it has share again', async () => {
    const backend = new FakeBackend()
    // Written by a computer since signed out (its key gone from the log), sealed for it and one other gone.
    backend.envelope = { plaintext: JSON.stringify({ v: 1, connections: { old: { token: token('o1', 50) } }, removed: {} }), for: ['X', 'Y'], sender: 'gone', keys: {} }
    backend.revision = 3
    const logged: string[] = []
    const vault = new Store(join(home, 'A'), env())
    const a = { vault, sync: new VaultSync({ vault, port: backend.port('A'), env: env(), log: (line) => logged.push(line) }) }
    const b = computer('B', backend)
    a.vault.save('exa', token('e1', 100))
    await a.sync.run()
    expect(logged).toEqual([expect.stringContaining('sealed for computers no longer in the account')])
    expect(backend.envelope!.for).toEqual(['A', 'B'])
    expect(Object.keys(JSON.parse(backend.envelope!.plaintext).connections)).toEqual(['exa'])
    await b.sync.run()
    expect(Object.keys(snapshotOf(b.vault).connections)).toEqual(['exa'])
  })

  describe('a new sign-in on one of them to a service that is connected (#6396)', () => {
    /** The fake service at an https address, as a real one is: only such a client is taken from another computer. */
    const SERVICE = 'https://mcp.service.example'
    let fake: FakeService
    beforeEach(async () => {
      fake = await new FakeService().start()
      const { base } = fake, real = fetch
      fake.base = SERVICE
      vi.stubGlobal('fetch', (url: string, init?: RequestInit) => real(url.replace(SERVICE, base), init))
    })
    afterEach(() => { vi.unstubAllGlobals(); fake.close() })

    /** Connect pressed on a computer, then finished in the browser or left; the client it signed in as. */
    async function signIn(vault: Store, then: 'finished' | 'left'): Promise<string> {
      const flows = new Flows(vault, env()), local = new LocalSignIn(vault, SERVICE + '/mcp')
      const { flow, authorize_url } = await flows.start('linear', local)
      const { client_id, redirect_uri } = Object.fromEntries(new URL(authorize_url!).searchParams)
      if (then === 'left') onTestFinished(() => local.deliver(`${redirect_uri}?error=access_denied`))
      else {
        void fetch(authorize_url!).then(answer => answer.text()).catch(() => undefined)
        await vi.waitFor(() => expect(flows.get(flow).state).toBe('connected'), { timeout: 5_000 })
      }
      return client_id
    }

    /** What [vault] holds is one pair, and renews. */
    async function renewsAs(vault: Store, client_id: string) {
      expect(vault.client(SERVICE)?.client_id).toBe(client_id)
      expect(await refresh(vault, 'linear', true)).toMatchObject({ access_token: 'access-2' })
      expect(fake.tokenForms.at(-1)).toMatchObject({ grant_type: 'refresh_token', client_id })
    }

    it.each(['the connection', 'nothing'])('left: the other, which had %s before, holds the token with its own client', async (before) => {
      const backend = new FakeBackend()
      const a = computer('A', backend), b = computer('B', backend)
      const client_id = await signIn(a.vault, 'finished')
      if (before === 'the connection') { await a.sync.run(); await b.sync.run() }
      // The first holds its address, so the second registers anew.
      await signIn(a.vault, 'left'); await signIn(a.vault, 'left')
      await a.sync.run(); await b.sync.run()
      expect(b.vault.token('linear')).toEqual(a.vault.token('linear'))
      await renewsAs(b.vault, client_id)
    })

    it('finished: the other holds the new token with its own client', async () => {
      const backend = new FakeBackend()
      const a = computer('A', backend), b = computer('B', backend)
      const old = await signIn(a.vault, 'finished')
      // A minute ago, since which token is newer is told in whole seconds, and at an address no sign-in gets, so the next registers anew.
      const token = a.vault.token('linear')!, registration = a.vault.client(SERVICE)!
      a.vault.save('linear', { ...token, obtained_at: token.obtained_at! - 60 }, { ...registration, redirect_uri: 'http://127.0.0.1:1/callback' })
      await a.sync.run(); await b.sync.run()
      const client_id = await signIn(a.vault, 'finished')
      expect(client_id).not.toBe(old)
      await a.sync.run(); await b.sync.run()
      expect(b.vault.token('linear')).toEqual(a.vault.token('linear'))
      await renewsAs(b.vault, client_id)
    })

    it('is saved and sent in the shape an older CLI reads', async () => {
      const backend = new FakeBackend()
      const a = computer('A', backend)
      await signIn(a.vault, 'finished'); await signIn(a.vault, 'left'); await signIn(a.vault, 'finished')
      await a.sync.run()
      const token = a.vault.file('tokens.json').linear as Token, client = a.vault.file('clients.json')[SERVICE] as Client
      expect(Object.keys(a.vault.file('clients.json'))).toEqual([SERVICE])
      expect(Object.keys(token).sort()).toEqual(['access_token', 'expires_at', 'issuer', 'mcp_entry', 'obtained_at', 'refresh', 'refresh_token', 'scope', 'source', 'token_type'])
      expect(Object.keys(client).sort()).toEqual(['authorization_endpoint', 'client_id', 'client_secret', 'redirect_uri', 'registered_at', 'token_endpoint', 'token_endpoint_auth_method'])
      expect(JSON.parse(backend.envelope!.plaintext)).toEqual({ v: 1, connections: { linear: { token, client } }, removed: {} })
    })
  })

  it.each([
    ['c-a', 'c-b', 'A'], ['c-a', 'c-b', 'B'], ['c-a', undefined, 'A'], [undefined, 'c-b', 'B'],
  ] as const)('one token with different registrations (%s, %s) is not sent again, and a renewal on %s reaches both (#6396)', async (ofA, ofB, renews) => {
    const backend = new FakeBackend()
    const a = computer('A', backend), b = computer('B', backend)
    const rounds = async (n: number) => { for (let i = 0; i < n; i++) { await a.sync.run(); await b.sync.run() } }
    const registrations = () => [a, b].map(side => side.vault.client('https://mcp.linear.app')?.client_id)
    a.vault.save('linear', token('t1', 100), ofA && client(ofA))
    b.vault.save('linear', token('t1', 100), ofB && client(ofB))
    await rounds(1)
    const writes = backend.writes
    await rounds(3)
    expect(backend.writes).toBe(writes)
    expect(registrations()).toEqual([ofA, ofB])
    const { vault } = renews === 'A' ? a : b, own = vault.client('https://mcp.linear.app')!
    vault.save('linear', token('t2', 200), own)
    await rounds(2)
    for (const side of [a, b]) expect(side.vault.token('linear')).toEqual(token('t2', 200))
    expect(registrations()).toEqual([own.client_id, own.client_id])
  })

  it('sends once a registration the account\'s copy lacks, so a new computer can renew (#6396)', async () => {
    const backend = new FakeBackend()
    backend.machines = ['A', 'B', 'C']
    const a = computer('A', backend), b = computer('B', backend), c = computer('C', backend)
    a.vault.save('linear', token('t1', 100))
    b.vault.save('linear', token('t1', 100), client('c-b'))
    await a.sync.run(); await b.sync.run(); await c.sync.run()
    expect(snapshotOf(c.vault).connections.linear).toEqual({ token: token('t1', 100), client: client('c-b') })
    for (let i = 0; i < 3; i++) for (const side of [a, b, c]) await side.sync.run()
    expect(backend.writes).toBe(2)
  })

  it('keeps the account\'s registration for a token when another service is sent (#6396)', async () => {
    const backend = new FakeBackend()
    backend.machines = ['A', 'B', 'C']
    const a = computer('A', backend), b = computer('B', backend), c = computer('C', backend)
    a.vault.save('linear', token('t1', 100), client('c-a'))
    b.vault.save('linear', token('t1', 100), client('c-b'))
    b.vault.save('notion', token('n1', 100, { issuer: 'https://mcp.notion.com' }), client('c-n'))
    await a.sync.run(); await b.sync.run(); await c.sync.run()
    expect(snapshotOf(c.vault).connections).toEqual({
      linear: { token: token('t1', 100), client: client('c-a') },
      notion: { token: token('n1', 100, { issuer: 'https://mcp.notion.com' }), client: client('c-n') },
    })
    expect(b.vault.client('https://mcp.linear.app')).toEqual(client('c-b'))
    for (let i = 0; i < 3; i++) for (const side of [a, b, c]) await side.sync.run()
    expect(backend.writes).toBe(2)
  })

  it('does not send a registration no other computer would take (#6396)', async () => {
    const backend = new FakeBackend()
    const a = computer('A', backend)
    a.vault.save('linear', token('t1', 100), { ...client('c-a'), token_endpoint: 'http://127.0.0.1:8080/token' })
    for (let i = 0; i < 3; i++) await a.sync.run()
    expect(JSON.parse(backend.envelope!.plaintext).connections.linear).toEqual({ token: token('t1', 100) })
    expect(backend.writes).toBe(1)
  })

  it('waits for a connection that is being saved, and sends it whole (#6396)', async () => {
    const backend = new FakeBackend()
    const a = computer('A', backend)
    a.vault.save('linear', token('new', 200), client('c-new'))
    saving(a.vault, 'linear')
    await a.sync.run()
    expect(JSON.parse(backend.envelope!.plaintext).connections.linear).toEqual({ token: token('new', 200), client: client('c-new') })
  })

  it('asks the backend without holding the lock (#6396)', async () => {
    const backend = new FakeBackend()
    const a = computer('A', backend), b = computer('B', backend)
    b.vault.save('notion', token('n1', 100))
    await b.sync.run()
    a.vault.save('linear', token('a1', 100))
    const asked: string[] = []
    const port = new Proxy(backend.port('A'), { get: (real, op: keyof VaultPort) => (...args: never[]) => {
      asked.push(`${op} ${existsSync(join(a.vault.root, '.lock'))}`)
      return (real[op] as (...args: never[]) => unknown)(...args)
    } })
    await new VaultSync({ vault: a.vault, port, env: env() }).run()
    expect(asked).toEqual(['read false', 'open false', 'seal false', 'write false'])
  })

  it('reads a backend it cannot reach as nothing to do', async () => {
    const port = vaultPortOf(async () => ({ status: 503, body: { error: 'SERVICE_UNAVAILABLE' } }))
    const a = new VaultSync({ vault: new Store(join(home, 'A'), env()), port, env: env() })
    await a.run()
    expect(await port.read()).toBeNull()
    expect(await port.open({})).toBeNull()
    await expect(port.seal('x')).rejects.toThrow('could not seal')
  })

  it('reads the core\'s answers as the backend and the gateway give them', async () => {
    const calls: Array<[string, unknown]> = []
    const port = vaultPortOf(async (op, payload) => {
      calls.push([op, payload])
      if (op === 'read') return { status: 200, body: { success: true, data: { revision: 3, envelope: { e: 1 } } } }
      if (op === 'write') return { status: 200, body: { success: true, data: { written: false, revision: 4, envelope: { e: 2 } } } }
      if (op === 'seal') return { envelope: { sealed: true } }
      return { plaintext: '{}', complete: true }
    })
    expect(await port.read()).toEqual({ revision: 3, envelope: { e: 1 } })
    expect(await port.write(3, { x: 1 })).toEqual({ written: false, revision: 4, envelope: { e: 2 } })
    expect(await port.seal('p')).toEqual({ sealed: true })
    expect(await port.open({ e: 1 })).toEqual({ plaintext: '{}', complete: true })
    expect(await vaultPortOf(async () => ({ stranded: true })).open({ e: 1 })).toEqual({ stranded: true })
    expect(calls.map(([op]) => op)).toEqual(['read', 'write', 'seal', 'open'])
  })
})
