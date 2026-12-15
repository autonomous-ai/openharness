import { describe, expect, it } from 'vitest'
import { KEYS_USAGE, keysCommand, parseKeysArgs } from './keysCommand.js'
import { KEYS_LIMITS, KEYS_LIST, KEYS_TIMES } from './keys.js'
import { MESSAGE_LINES } from './messageLines.js'
import { lineOf } from '../lib/knownLine.js'
import { RefusedError, type Rpc } from './rpc.js'

describe('harness keys arguments', () => {
  it('parses a teammate and its keys', () => {
    expect(parseKeysArgs(['api', '2', 'Enter'])).toEqual({ name: 'api', keys: ['2', 'Enter'], json: false })
    expect(parseKeysArgs(['--json', 'api', 'Esc'])).toEqual({ name: 'api', keys: ['Esc'], json: true })
    // As typed: the daemon reads any case, and judges every key, so a refused key is counted there.
    expect(parseKeysArgs(['api', 'enter'])).toEqual({ name: 'api', keys: ['enter'], json: false })
    for (const argv of [[], ['api'], ['--help'], ['-h'], ['api', '--nope', 'Enter']]) {
      expect(() => parseKeysArgs(argv)).toThrow(expect.objectContaining({ code: 'USAGE', kind: 'keys_usage', message: KEYS_USAGE }))
    }
  })

  it('says in its usage which keys, how many, and who may press them', () => {
    expect(KEYS_USAGE.split('\n')[0]).toBe('harness keys — press keys in another harness of your account')
    expect(KEYS_USAGE).toContain('harness keys <name> <key> [<key>...]')
    expect(KEYS_USAGE).toContain(KEYS_LIST)
    expect(KEYS_USAGE).not.toContain('C-c')
    expect(KEYS_USAGE).toContain('in any case')
    expect(KEYS_USAGE).toContain('at most 16, one digit')
    expect(KEYS_USAGE).toContain('From any harness of your account into another, on your own computers.')
    expect(KEYS_USAGE).toContain('Words go with harness send.')
    expect(KEYS_USAGE).toContain('--json')
  })

  it('KEYS_USAGE is keys_usage\'s line, at most KEYS_LIMITS.perCommand (#5378)', () => {
    expect(KEYS_USAGE).toBe(lineOf(MESSAGE_LINES, 'keys_usage', { count: KEYS_LIMITS.perCommand }))
  })
})

describe('harness keys', () => {
  const setup = (rpc: Rpc) => {
    const out: string[] = [], err: string[] = []
    const asked: Array<Record<string, unknown>> = []
    const io = {
      rpc: (async (target, payload, timeoutMs) => {
        asked.push({ ...payload, port: target.port, dataDir: target.dataDir, timeoutMs })
        return rpc(target, payload, timeoutMs)
      }) as Rpc,
      out: (l: string) => out.push(l), err: (l: string) => err.push(l),
      pane: '%3' as string | undefined, owner: () => ({ port: 19000, dataDir: '/d' }),
    }
    return { out, err, asked, io }
  }

  it('asks the pane\'s daemon and prints sent', async () => {
    const { out, err, asked, io } = setup(async () => ({ id: 'k1234567', state: 'sent' }))
    expect(await keysCommand(['api', '2', 'Enter'], io)).toBe(0)
    // Past the daemon's own time for a command: never the generic timeout while a press may still happen.
    expect(asked).toEqual([{ action: 'keys', pane: '%3', to: 'api', keys: ['2', 'Enter'], port: 19000, dataDir: '/d', timeoutMs: KEYS_TIMES.wait }])
    expect(out).toEqual(['sent'])
    expect(err).toEqual([])
    expect(await keysCommand(['api', 'Esc', '--json'], io)).toBe(0)
    expect(JSON.parse(out.at(-1)!)).toEqual({ id: 'k1234567', state: 'sent' })
  })

  it('prints the refusal and exits 1', async () => {
    const { out, err, io } = setup(async () => { throw new RefusedError('NOT_IN_ACCOUNT', 'Only a harness in your account\'s tabs presses keys.') })
    expect(await keysCommand(['api', 'Enter'], io)).toBe(1)
    expect(err).toEqual(['Only a harness in your account\'s tabs presses keys.'])
    expect(await keysCommand(['api', 'Enter', '--json'], io)).toBe(1)
    expect(JSON.parse(out.at(-1)!)).toEqual({ error: 'NOT_IN_ACCOUNT', detail: 'Only a harness in your account\'s tabs presses keys.' })
    const failing = setup(async () => { throw new Error('plain') })
    expect(await keysCommand(['api', 'Enter', '--json'], failing.io)).toBe(1)
    expect(JSON.parse(failing.out.at(-1)!)).toEqual({ error: 'FAILED', detail: 'plain' })
  })

  it('outside a harness pane', async () => {
    const { err, asked, io } = setup(async () => ({ state: 'sent' }))
    expect(await keysCommand(['api', 'Enter'], { ...io, pane: undefined })).toBe(1)
    expect(err).toEqual(['Run harness keys from a harness pane: it says who is sending.'])
    expect(asked).toEqual([])
  })

  it('prints its usage for bad arguments and exits 2', async () => {
    const { err, asked, io } = setup(async () => ({ state: 'sent' }))
    expect(await keysCommand(['api'], io)).toBe(2)
    expect(err).toEqual([KEYS_USAGE])
    expect(asked).toEqual([])
  })

  // On Windows a Harness terminal is a pty host pane (`<instance>:%N`), whose daemon is this install's.
  it('a pty host pane on Windows', async () => {
    const { asked, io } = setup(async () => ({ state: 'sent' }))
    expect(await keysCommand(['api', 'Enter'], { ...io, pane: 'p1:%3', owner: () => null })).toBe(0)
    expect(asked[0]).toMatchObject({ action: 'keys', pane: 'p1:%3', to: 'api', keys: ['Enter'] })
  })
})
