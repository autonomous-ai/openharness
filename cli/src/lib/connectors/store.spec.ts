import * as fs from 'node:fs'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { refresh } from './renew.js'
import { connectorsDir, Store, writePrivate, type Client, type Token } from './store.js'

// A copy of the module, so a test can make a removal, a rename or a flush fail.
vi.mock('node:fs', async (original) => ({ ...await original<object>() }))

describe('connectorsDir', () => {
  it('a relative HARNESS_CONNECTIONS_DIR is under the home, as config/env.ts reads every Harness folder', () => {
    expect(connectorsDir({ HARNESS_CONNECTIONS_DIR: 'c', HOME: '/h' })).toBe(join('/h', 'c'))
  })
})

describe('writePrivate', () => {
  let root = ''
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'connectors-store-')) })
  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(root, { recursive: true, force: true })
  })
  /** What Windows answers to the removal of a file another program still holds. */
  const holdRemovals = () => {
    const busy = () => { throw Object.assign(new Error('EBUSY: fixture'), { code: 'EBUSY' }) }
    vi.spyOn(fs, 'rmSync').mockImplementation(busy)
    vi.spyOn(fs, 'unlinkSync').mockImplementation(busy)
  }

  it('throws the error that stopped the write, not the one of its temporary\'s removal', () => {
    const denied = Object.assign(new Error('EACCES: fixture'), { code: 'EACCES' })
    vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw denied })
    holdRemovals()
    expect(() => writePrivate(join(root, 'tokens.json'), { a: 1 })).toThrow(denied)
  })

  it('writes the file when a removal would throw', () => {
    holdRemovals()
    writePrivate(join(root, 'tokens.json'), { a: 1 })
    expect(JSON.parse(readFileSync(join(root, 'tokens.json'), 'utf8'))).toEqual({ a: 1 })
    expect(readdirSync(root)).toEqual(['tokens.json'])
  })
})

describe('a token saved with its registration (#6396)', () => {
  const ISSUER = 'https://mcp.linear.app'
  const { renameSync, fsyncSync } = fs
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
  const token = (name: string): Token => ({ access_token: `a-${name}`, refresh_token: `r-${name}`, source: 'dcr', issuer: ISSUER, obtained_at: 1,
    mcp_entry: { url: `${ISSUER}/mcp`, headers: { Authorization: `Bearer a-${name}` } } })
  const client = (name: string): Client => ({ client_id: `c-${name}`, client_secret: '', token_endpoint_auth_method: 'none',
    authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, redirect_uri: 'http://127.0.0.1:51789/callback', registered_at: 1 })
  let root = ''
  let store: Store
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'connectors-pair-'))
    store = new Store(root, {})
    store.save('linear', token('old'), client('old'))
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', platform)
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    rmSync(root, { recursive: true, force: true })
  })

  const on = (name: NodeJS.Platform) => { Object.defineProperty(process, 'platform', { value: name }) }
  /** The waits between tries, none of them real. */
  const waits = () => vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out')
  const fault = (code: string) => Object.assign(new Error(`${code}: fixture`), { code })
  /** The renames tried, by the file each makes; [refuse] answers the code the nth one to that file fails with. */
  function renames(refuse: (name: string, nth: number) => string | undefined = () => undefined): string[] {
    const tried: string[] = []
    vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      const name = basename(String(to))
      tried.push(name)
      const code = refuse(name, tried.filter(other => other === name).length)
      if (code) throw fault(code)
      renameSync(from, to)
    })
    return tried
  }
  const saveNew = () => store.save('linear', token('new'), client('new'))
  function holds(name: string) {
    expect(store.token('linear')).toEqual(token(name))
    expect(store.client(ISSUER)).toEqual(client(name))
    expect(readdirSync(root).sort()).toEqual(['clients.json', 'tokens.json'])
  }

  it('saves both, the registration first', () => {
    const tried = renames()
    saveNew()
    expect(tried).toEqual(['clients.json', 'tokens.json'])
    holds('new')
    if (process.platform !== 'win32') for (const name of tried) expect(statSync(join(root, name)).mode & 0o777).toBe(0o600)
  })

  it('writes one file when the registration is the saved one', () => {
    const tried = renames()
    store.save('linear', token('new'), client('old'))
    expect(tried).toEqual(['tokens.json'])
    expect(store.token('linear')).toEqual(token('new'))
    expect(store.client(ISSUER)).toEqual(client('old'))
  })

  it('keeps the old pair, which renews, when the token cannot be put in place', async () => {
    const tried = renames((name, nth) => name === 'tokens.json' && nth === 1 ? 'EIO' : undefined)
    expect(saveNew).toThrow('EIO: fixture')
    expect(tried).toEqual(['clients.json', 'tokens.json', 'clients.json'])
    holds('old')
    const asked: Record<string, string>[] = []
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      asked.push(Object.fromEntries(new URLSearchParams(String(init.body))))
      return Response.json({ access_token: 'a-renewed' })
    })
    expect(await refresh(store, 'linear', true)).toMatchObject({ access_token: 'a-renewed' })
    expect(asked).toEqual([expect.objectContaining({ client_id: 'c-old', refresh_token: 'r-old' })])
  })

  it('leaves no registration when there was none and the token cannot be put in place', () => {
    rmSync(join(root, 'clients.json'), { force: true })
    const tried = renames((name) => name === 'tokens.json' ? 'EIO' : undefined)
    expect(saveNew).toThrow('EIO: fixture')
    expect(tried).toEqual(['clients.json', 'tokens.json', 'clients.json'])
    expect(store.token('linear')).toEqual(token('old'))
    expect(store.client(ISSUER)).toBeUndefined()
  })

  it.each([1, 2, 3])('keeps the old pair when the disk fills on file %i, before anything moves', (nth) => {
    const tried = renames()
    let flushed = 0
    vi.spyOn(fs, 'fsyncSync').mockImplementation((fd) => { if (++flushed === nth) throw fault('ENOSPC'); fsyncSync(fd) })
    expect(saveNew).toThrow('ENOSPC: fixture')
    expect(tried).toEqual([])
    holds('old')
  })

  it.each(['EPERM', 'EACCES', 'EBUSY'])('on Windows a rename refused for a moment with %s goes through', (code) => {
    on('win32')
    const waited = waits()
    renames((name, nth) => name === 'clients.json' && nth <= 2 ? code : undefined)
    saveNew()
    expect(waited.mock.calls.map(call => call[3])).toEqual([100, 100])
    holds('new')
  })

  it('on Windows a registration refused for good leaves the old pair', () => {
    on('win32')
    const waited = waits()
    const tried = renames((name) => name === 'clients.json' ? 'EBUSY' : undefined)
    expect(saveNew).toThrow('EBUSY: fixture')
    expect(tried).toEqual(Array(10).fill('clients.json'))
    expect(waited).toHaveBeenCalledTimes(9)
    holds('old')
  })

  it('on Windows a token refused for good leaves the old pair, its registration put back by the same rule', () => {
    on('win32')
    waits()
    const tried = renames((name, nth) => name === 'tokens.json' ? 'EBUSY' : nth === 2 ? 'EPERM' : undefined)
    expect(saveNew).toThrow('EBUSY: fixture')
    expect(tried).toEqual(['clients.json', ...Array(10).fill('tokens.json'), 'clients.json', 'clients.json'])
    holds('old')
  })

  it('says by its code alone that a registration could not be put back, and throws what stopped the save', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    renames((name, nth) => name === 'tokens.json' ? 'EIO' : nth === 2 ? 'EROFS' : undefined)
    expect(saveNew).toThrow('EIO: fixture')
    expect(warn.mock.calls).toEqual([['[connections] a registration could not be put back: EROFS']])
  })

  it.each([['darwin', 'EBUSY'], ['win32', 'ENOSPC']] as const)('tries a rename once on %s refused with %s', (name, code) => {
    on(name)
    const waited = waits()
    const tried = renames(() => code)
    expect(() => writePrivate(join(root, 'tokens.json'), {})).toThrow(`${code}: fixture`)
    expect(tried).toEqual(['tokens.json'])
    expect(waited).not.toHaveBeenCalled()
  })

  it('removes a file of its own left beside its place over a minute ago, and nothing else', () => {
    const left = `.incoming-${randomUUID()}`, fresh = `.incoming-${randomUUID()}`, folder = `.incoming-${randomUUID()}`
    for (const name of [left, fresh, '.incoming-notes']) writeFileSync(join(root, name), '{}')
    mkdirSync(join(root, folder))
    const then = Date.now() / 1000 - 61
    for (const name of [left, folder, '.incoming-notes']) utimesSync(join(root, name), then, then)
    writePrivate(join(root, 'page.json'), {})
    const names = readdirSync(root)
    expect(names).not.toContain(left)
    expect(names).toEqual(expect.arrayContaining([fresh, folder, '.incoming-notes']))
  })
})
