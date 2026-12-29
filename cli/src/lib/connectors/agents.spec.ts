/**
 * The MCP shim agents run, written into the vault's private folder: in a throwaway home, never ~/.claude or ~/.codex.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SYNC_WAIT_MS } from '../../core/connectorsLink.js'
import { resetDiscoveryForTests } from '../codexProfileDiscovery.js'
import { resetProfileCache, sync, syncProfileHome } from './agents.js'
import { MCP_SHIM_SOURCE } from './mcpShimSource.js'
import { locked, Store, writePrivate } from './store.js'

// Pass-through, recording each path written to by name and each rename's target.
const disk = vi.hoisted(() => ({ events: [] as string[] }))
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual,
    writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
      if (typeof args[0] !== 'number') disk.events.push(`write ${String(args[0])}`)
      return actual.writeFileSync(...args)
    },
    renameSync: (...args: Parameters<typeof actual.renameSync>) => { disk.events.push(`rename ${String(args[1])}`); return actual.renameSync(...args) },
  }
})

// Pass-through, recording each Codex listing and whether the vault's lock was held when it was taken; [listed] runs as one
// has been read.
const listing = vi.hoisted(() => ({ calls: 0, underLock: [] as boolean[], root: '', listed: () => {} }))
vi.mock('../codexProfiles.js', async original => {
  const actual = await original<typeof import('../codexProfiles.js')>()
  return { ...actual,
    listCodexProfiles: async (...args: Parameters<typeof actual.listCodexProfiles>) => {
      listing.calls++
      listing.underLock.push(existsSync(join(listing.root, '.lock')))
      const found = await actual.listCodexProfiles(...args)
      listing.listed()
      return found
    },
  }
})

// Pass-through, each read held while [hold] is set: a stalled disk, without one in the test. The reads held are kept, so
// that a case's end lets them go and waits for them: one still held would leave `answered` (accounts/answered.ts) holding
// its question, and a later case's look refused. [lag]: every read answers that many turns of the loop late, as when the
// process's file threads are all taken (a test run's other files on a loaded machine).
const fsGate = vi.hoisted(() => ({ hold: null as Promise<void> | null, release: () => {}, held: [] as Promise<unknown>[],
  lag: 0, turn: setImmediate }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const gated = <A extends unknown[], R>(call: (...args: A) => Promise<R>) => (...args: A): Promise<R> => {
    const late = async (): Promise<R> => {
      for (let turns = 0; turns < fsGate.lag; turns++) await new Promise((go) => fsGate.turn(go))
      return call(...args)
    }
    const hold = fsGate.hold
    if (!hold) return late()
    const answer = hold.then(late)
    fsGate.held.push(answer)
    return answer
  }
  const fs = { ...actual, readdir: gated(actual.readdir), stat: gated(actual.stat), realpath: gated(actual.realpath),
    access: gated(actual.access), open: gated(actual.open) }
  return { ...fs, default: fs }
})

// Pass-through, but a look at a folder in [silent] doesn't answer, as one on a volume whose computer is off.
const disks = vi.hoisted(() => ({ silent: new Set<string>() }))
vi.mock('../../accounts/answered.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../accounts/answered.js')>()
  return { ...actual, answered: <T>(path: string, ask: () => Promise<T>): Promise<T> =>
    disks.silent.has(path) ? Promise.reject(actual.noAnswer()) : actual.answered(path, ask) }
})

// Pass-through, so a test reads the lock wait each projection asked for.
vi.mock('./store.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./store.js')>()
  return { ...actual, locked: vi.fn(actual.locked) }
})

/** Every read held until the case lets go, or ends. */
function stall(): void {
  fsGate.hold = new Promise((go) => { fsGate.release = go })
}

/** The real loop's turn: fake timers replace the global one. */
const turn = setImmediate

/** [promise], settled within SYNC_WAIT_MS of fake time, which runs on meanwhile. A folder's look waits for a disk that doesn't
 *  answer on `answered`'s timers, which start only once its real reads (the links on the way) are back: so the loop turns
 *  between steps, each 10 ms, as a read that answers takes a turn or two and not a step of seconds. The core waits for a
 *  launch's sync that long at most (core/connectorsLink.ts, #5388). */
async function settled<T>(promise: Promise<T>): Promise<T> {
  let done = false
  promise.then(() => { done = true }, () => { done = true })
  for (let waited = 0; !done && waited < SYNC_WAIT_MS; waited += 10) {
    await new Promise((go) => turn(go))
    await vi.advanceTimersByTimeAsync(10)
  }
  await new Promise((go) => turn(go))
  expect(done, `settled within ${SYNC_WAIT_MS} ms`).toBe(true)
  return promise
}

let home: string
let env: NodeJS.ProcessEnv
let vault: Store
let shim: string

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'connector-agents-'))
  env = { HOME: home, PATH: '', XDG_CONFIG_HOME: join(home, '.config'), CODEX_HOME: join(home, '.codex') }
  vault = new Store(join(home, '.harness', 'connections'), env)
  shim = join(vault.root, 'mcp-shim.mjs')
  vault.save('linear', { access_token: 'secret', source: 'dcr', mcp_entry: { url: 'https://mcp.linear.example/mcp', headers: {} } })
  // A shim an older build wrote: the next sync writes this build's.
  mkdirSync(vault.root, { recursive: true })
  writeFileSync(shim, '// an older shim\n')
  disk.events = []
  listing.calls = 0
  listing.underLock = []
  listing.root = vault.root
  listing.listed = () => {}
  resetProfileCache()
  resetDiscoveryForTests()
})
afterEach(async () => {
  disks.silent.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
  fsGate.hold = null
  fsGate.lag = 0
  fsGate.release()
  await Promise.allSettled(fsGate.held.splice(0))
  // A held read leaves its scan stuck: the next case must start its own.
  resetDiscoveryForTests()
  rmSync(home, { recursive: true, force: true })
})

describe('the MCP shim', () => {
  it('the save goes through a temporary file renamed onto the target', async () => {
    await sync(vault, env, [], 'darwin')
    expect(readFileSync(shim, 'utf8')).toBe(MCP_SHIM_SOURCE)
    expect(disk.events).toContain(`rename ${shim}`)
    expect(disk.events).not.toContain(`write ${shim}`)
  })

  it('a file at the old temporary name is left alone', async () => {
    const old = `${shim}.${process.pid}.tmp`
    writeFileSync(old, 'not this writer\'s')
    await sync(vault, env, [], 'darwin')
    expect(readFileSync(shim, 'utf8')).toBe(MCP_SHIM_SOURCE)
    expect(readFileSync(old, 'utf8')).toBe('not this writer\'s')
  })
})

// PowerShell 5's `Set-Content -Encoding utf8` saves a config with a BOM, which Claude Code reads past; `Out-File` saves
// UTF-16, and another tool may save Latin-1. Read as UTF-8 those came back with U+FFFD in place of each byte.
describe('an agent config a Windows tool saved', () => {
  it('gives Claude Code its servers in a .claude.json saved with a BOM', async () => {
    const claude = join(home, '.claude.json')
    writeFileSync(claude, `\uFEFF${JSON.stringify({ numStartups: 3 })}`)
    expect((await sync(vault, env, undefined, 'darwin')).claude).toEqual(['linear'])
    const data = JSON.parse(readFileSync(claude, 'utf8'))
    expect(data.numStartups).toBe(3)
    expect(Object.keys(data.mcpServers)).toEqual(['linear'])
  })

  it('leaves a .claude.json that is not UTF-8 exactly as it is', async () => {
    const claude = join(home, '.claude.json'), bytes = Buffer.from('{"note":"caf\xe9"}', 'latin1')
    writeFileSync(claude, bytes)
    await sync(vault, env, undefined, 'darwin')
    expect(readFileSync(claude)).toEqual(bytes)
  })

  it('leaves a config.toml that is not UTF-8 exactly as it is', async () => {
    const codex = join(home, '.codex', 'config.toml'), bytes = Buffer.from('model = "caf\xe9"\n', 'latin1')
    mkdirSync(join(home, '.codex'))
    writeFileSync(codex, bytes)
    await sync(vault, env, undefined, 'darwin')
    expect(readFileSync(codex)).toEqual(bytes)
  })
})

// Discovery reads shell startup files and can take seconds; the vault's lock is every writer's, so the listing is taken
// before the lock and never inside it (#5388).
describe('the Codex profile listing', () => {
  it('lists Codex profiles before taking the vault\'s lock, and only when a Codex profile home is recorded', async () => {
    await sync(vault, env, undefined, 'darwin')
    expect(listing.calls).toBe(0)
    const folder = join(home, 'codex-work')
    mkdirSync(folder)
    writeFileSync(join(folder, 'config.toml'), '')
    writePrivate(join(vault.root, 'projections.json'), { [`codex:${folder}`]: [] })
    await sync(vault, env, undefined, 'darwin')
    expect(listing.underLock).toEqual([false])
  })

  // A folder whose look didn't answer may be there still: a listing without it is not whole, and takes nothing away (#5896).
  it('keeps the entries and the record of a recorded Codex home whose look did not answer', async () => {
    const folder = join(home, 'codex-far'), config = join(folder, 'config.toml')
    const text = 'model = "x"\n\n[mcp_servers.linear]\ncommand = "node"\n'
    mkdirSync(folder)
    writeFileSync(config, text)
    writePrivate(join(vault.root, 'projections.json'), { [`codex:${folder}`]: ['linear'] })
    disks.silent.add(folder)
    await sync(vault, env, undefined, 'darwin')
    expect(readFileSync(config, 'utf8')).toBe(text)
    expect(vault.file('projections.json')).toMatchObject({ [`codex:${folder}`]: ['linear'] })
  })

  it('leaves a Codex home recorded after its look at the record as it is: no listing, no write, no release', async () => {
    const folder = join(home, 'elsewhere'), config = join(folder, 'config.toml')
    const text = 'model = "x"\n\n[mcp_servers.linear]\ncommand = "node"\n'
    mkdirSync(folder)
    writeFileSync(config, text)
    const record = { [`codex:${folder}`]: ['linear'] }
    const real = vault.file.bind(vault)
    let first = true
    const file = vi.spyOn(vault, 'file').mockImplementation(name => {
      if (name !== 'projections.json' || !first) return real(name)
      first = false
      // Another writer records the Codex home after this sync's look at the record.
      writePrivate(join(vault.root, 'projections.json'), record)
      return {}
    })
    await sync(vault, env, undefined, 'darwin')
    expect(readFileSync(config, 'utf8')).toBe(text)
    expect(listing.calls).toBe(0)
    file.mockRestore()
    expect(vault.file('projections.json')).toMatchObject(record)
  })
})

// A listing cut off at discovery's 3 s bound is unknown, not empty: it takes nothing away, and a launch's listing and
// lock wait together end inside the 5 s the core waits for it (#5388). Past that bound, the folders' looks get what is left
// of the listing's 4 s: one on a disk that doesn't answer would hold it for `answered`'s wait, up to 10 s (#5896).
describe('connections on a cut-off Codex listing', () => {
  const NOT_LISTED = '[connections] profile home not listed in time; launched with what its config holds'
  let profile: string

  beforeEach(() => {
    vi.useFakeTimers()
    profile = join(home, 'codex-work')
    mkdirSync(profile)
    writeFileSync(join(profile, 'config.toml'), '')
  })

  it('an incomplete listing releases nothing: a recorded Codex home missing from it keeps its entries and its record', async () => {
    const folder = join(home, 'once-a-profile'), config = join(folder, 'config.toml')
    const text = 'model = "x"\n\n[mcp_servers.linear]\ncommand = "node"\n'
    mkdirSync(folder)
    writeFileSync(config, text)
    writePrivate(join(vault.root, 'projections.json'), { [`codex:${folder}`]: ['linear'] })
    stall()
    await settled(sync(vault, env, undefined, 'darwin'))
    expect(readFileSync(config, 'utf8')).toBe(text)
    expect(vault.file('projections.json')).toMatchObject({ [`codex:${folder}`]: ['linear'] })
  })

  it('a launch on a Codex home a cut-off listing does not hold writes nothing and says so in one line', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    stall()
    expect(await settled(syncProfileHome(vault, 'codex', profile, env))).toEqual([])
    expect(readFileSync(join(profile, 'config.toml'), 'utf8')).toBe('')
    expect(Object.keys(vault.file('projections.json'))).toEqual([])
    expect(warn).toHaveBeenCalledWith(NOT_LISTED)
    expect(warn.mock.calls.filter(([line]) => String(line).startsWith('[connections]'))).toEqual([[NOT_LISTED]])
  })

  it('a launch waits for the lock what is left of 4.5 s after its listing, at most 3 s', async () => {
    stall()
    const launched = syncProfileHome(vault, 'codex', profile, env)
    await vi.advanceTimersByTimeAsync(2_000)
    fsGate.release()
    expect(await launched).toEqual(['linear'])
    expect(vi.mocked(locked).mock.calls.at(-1)![2]).toBe(2_500)
    mkdirSync(join(home, '.claude-work'))
    await syncProfileHome(vault, 'claude', join(home, '.claude-work'), env)
    expect(vi.mocked(locked).mock.calls.at(-1)![2]).toBe(3_000)
  })

  it('keeps only a complete listing for 30 s', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    // Each read some hundreds of turns of the loop: the file threads are busy, and the disk is not slow for it.
    fsGate.lag = 200
    stall()
    expect(await settled(syncProfileHome(vault, 'codex', profile, env))).toEqual([])
    // The stuck reads return, the folder's look the cut-off listing left behind among them: the next launch may list afresh.
    resetDiscoveryForTests()
    fsGate.hold = null
    fsGate.release()
    // The disk answers again, so the next launch runs on the clock: fake time run on at each turn would take reads the file
    // threads are slow to give back for seconds of a dead disk.
    vi.useRealTimers()
    expect(await syncProfileHome(vault, 'codex', profile, env)).toEqual(['linear'])
  })
})

// A Remove deletes an account's folder (accounts/folders.ts): a launch's sync at the same time must not make it again, as
// the folder of no account (#5896).
describe('a profile home that is not there', () => {
  const line = (engine: string) => `[connections] ${engine} profile home not there · nothing written`

  it("claude: a launch's sync makes nothing, records nothing, and says so naming no path", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const folder = join(home, '.claude-gone')
    expect(await syncProfileHome(vault, 'claude', folder, env)).toEqual([])
    expect([existsSync(folder), Object.keys(vault.file('projections.json'))]).toEqual([false, []])
    expect(warn.mock.calls).toEqual([[line('claude')]])
  })

  it('codex: one deleted while its listing was read is not made again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    // By its real path, as the listing names it: one that is gone has no other.
    const folder = join(realpathSync(home), 'codex-going')
    mkdirSync(folder)
    writeFileSync(join(folder, 'config.toml'), '')
    listing.listed = () => { rmSync(folder, { recursive: true }) }
    expect(await syncProfileHome(vault, 'codex', folder, env)).toEqual([])
    expect([existsSync(folder), Object.keys(vault.file('projections.json'))]).toEqual([false, []])
    expect(warn.mock.calls).toEqual([[line('codex')]])
  })
})

// Export logs sends the daemon log off the machine: a profile's folder holds the person's user name, and an error's words
// can quote it. A profile is logged by its engine and a tag that is the same within a run, an error by its code (#5401).
// A read-only folder is one only where its mode is kept and its owner is not root.
describe.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a profile home whose config cannot be written', () => {
  let person: string
  let folder: string
  let personEnv: NodeJS.ProcessEnv

  beforeEach(() => {
    person = join(home, 'Users', 'someone')
    folder = join(person, '.codex-work')
    personEnv = { ...env, HOME: person, CODEX_HOME: join(person, '.codex') }
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'config.toml'), '')
    chmodSync(folder, 0o555)
  })
  afterEach(() => { chmodSync(folder, 0o755) })

  const lines = (warn: { mock: { calls: unknown[][] } }) =>
    warn.mock.calls.map(([line]) => String(line)).filter(line => line.startsWith('[connections] could not update'))

  it('is logged by its engine, a tag and the error\'s code: no part of its path', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await syncProfileHome(vault, 'codex', folder, personEnv)).toEqual([])
    const [line, ...more] = lines(warn)
    expect(more).toEqual([])
    expect(line).toMatch(/^\[connections\] could not update codex profile [0-9a-f]{8}: [A-Z][A-Z0-9_]+$/)
    for (const part of ['someone', '.codex-work', 'Users', home, tmpdir()]) expect(line).not.toContain(part)
  })

  it('logs the same profile with the same tag within a run, and another profile with another', async () => {
    const other = join(person, '.codex-other')
    mkdirSync(other)
    writeFileSync(join(other, 'config.toml'), '')
    chmodSync(other, 0o555)
    try {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      await syncProfileHome(vault, 'codex', folder, personEnv)
      await syncProfileHome(vault, 'codex', folder, personEnv)
      await syncProfileHome(vault, 'codex', other, personEnv)
      const [first, second, third] = lines(warn)
      expect(first).toMatch(/codex profile [0-9a-f]{8}:/)
      expect(second).toBe(first)
      expect(third).toMatch(/codex profile [0-9a-f]{8}:/)
      expect(third).not.toBe(first)
    } finally { chmodSync(other, 0o755) }
  })
})
