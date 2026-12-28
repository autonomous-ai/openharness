import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CtermSleepingSource, SLEEPING_MAX, SLEEPING_MAX_BYTES, WAKING_MS } from './ctermSleeping.js'
import { observedAgentId } from './observed.js'
import { HostRegistry } from './registry.js'
import { DialRing } from './select.js'
import type { HostAgent, HostSource, PaneSwitch } from './types.js'

const uuid = (n: number): string => `0f8fad5b-d9cb-469f-a165-${String(n).padStart(12, '0')}`
const A = uuid(1)
const B = uuid(2)
const idOf = (session: string): string => observedAgentId('claude', session)

describe("CTerm's sleeping agents (#6331)", () => {
  let root: string
  let folder: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cterm-sleeping-'))
    folder = join(root, 'CTerm')
    mkdirSync(folder)
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const write = (text: string): void => writeFileSync(join(folder, 'sleeping.json'), text)
  const sleep = (map: Record<string, unknown>): void => write(JSON.stringify(map))

  /** The source on a real folder, with a watch, timers and links a case drives. */
  function setUp({ awake = [] as HostAgent[] } = {}) {
    const logs: string[] = []
    const links: Array<[what: string, session: string, agentId: string]> = []
    const watches: Array<{ folders: readonly string[]; changed: (file?: string) => void; stopped: boolean }> = []
    const timers = new Set<{ ms: number; run: () => void }>()
    let changes = 0
    const source = new CtermSleepingSource({
      folder,
      watch: (folders, changed) => {
        const held = { folders, changed, stopped: false }
        watches.push(held)
        return () => { held.stopped = true }
      },
      after: (ms, run) => {
        const timer = { ms, run }
        timers.add(timer)
        return () => timers.delete(timer)
      },
      observed: () => awake,
      focus: async (session, agentId) => { links.push(['tap', session, agentId]); return true },
      canShow: () => true,
      show: async (session, agentId): Promise<PaneSwitch> => { links.push(['rest', session, agentId]); return 'ok' },
      log: (line) => logs.push(line),
    })
    source.onChange(() => { changes++ })
    return {
      source, logs, links, timers, awake, watches,
      get changes() { return changes },
      watching: () => watches.filter(({ stopped }) => !stopped).map(({ folders }) => folders),
      /** A change in CTerm's folder, by the name the OS gave for it, if any. */
      told: (file?: string) => { for (const held of watches) if (!held.stopped) held.changed(file) },
      /** Every timer running now comes due. */
      due: () => { for (const timer of [...timers]) { timers.delete(timer); timer.run() } },
    }
  }

  const running = (session: string, more: Partial<HostAgent> = {}): HostAgent => ({
    id: idOf(session), engine: 'claude', sessionId: session, name: 'Fix the login page', cwd: '/work/web', host: 'cterm',
    app: 'cterm', state: 'idle', lastActivityAt: 5_000, unseenDone: false, callerPid: 77, ...more,
  })

  describe('its rows', () => {
    it("lists each on CTerm's page, resting and idle, under the running agent's own id", () => {
      sleep({ alpha: A, beta: B })
      const { source, logs } = setUp()
      source.start()
      expect(source.list()).toEqual([['alpha', A], ['beta', B]].map(([name, session]) => ({
        id: idOf(session), engine: 'claude', sessionId: session, name, host: 'cterm', app: 'cterm', state: 'idle',
        unseenDone: false, resting: true, lastActivityAt: 0,
      })))
      expect(logs).toEqual(['[cterm] sleeping · 2'])
    })

    it('takes the name, folder and time its running copy had, and never what only a process has', () => {
      sleep({ alpha: A })
      const { source } = setUp({ awake: [running(A, { lastAnswer: 'Done.', state: 'done', unseenDone: true })] })
      source.start()
      expect(source.list()).toEqual([{ id: idOf(A), engine: 'claude', sessionId: A, name: 'Fix the login page', cwd: '/work/web',
        host: 'cterm', app: 'cterm', state: 'idle', unseenDone: false, resting: true, lastActivityAt: 5_000 }])
    })

    it('keeps that name once the copy is gone', () => {
      sleep({ alpha: A })
      const t = setUp({ awake: [running(A)] })
      t.source.start()
      t.awake.length = 0
      sleep({ alpha: A, beta: B })
      t.told('sleeping.json')
      expect(t.source.list().map(({ name }) => name)).toEqual(['Fix the login page', 'beta'])
    })

    it('one renamed in CTerm while it sleeps is named so', () => {
      sleep({ alpha: A })
      const t = setUp()
      t.source.start()
      sleep({ gamma: A })
      t.told('sleeping.json')
      expect(t.source.list().map(({ id, name }) => [id, name])).toEqual([[idOf(A), 'gamma']])
      expect(t.changes).toBe(2)
    })

    it('takes no voice, and says how to wake it', () => {
      sleep({ alpha: A })
      const { source } = setUp()
      source.start()
      expect(source.capabilities()).toEqual({ status: true, voice: false, focus: true, answer: false })
      expect(source.voiceRefusal()).toBe('Asleep. Wake it in CTerm.')
      expect('send' in source).toBe(false)
    })

    it("a tap and a rest go to the row's own session; a row not listed opens nothing", async () => {
      sleep({ alpha: A })
      const { source, links } = setUp()
      source.start()
      const [row] = source.list()
      expect(await source.focus(row!)).toBe(true)
      expect(source.hasPane(row!)).toBe(true)
      expect(await source.showPane(row!)).toBe('ok')
      // The session is the source's own, never one the caller's copy names.
      expect(await source.focus({ ...row!, sessionId: B })).toBe(true)
      expect(links).toEqual([['tap', A, idOf(A)], ['rest', A, idOf(A)], ['tap', A, idOf(A)]])
      const other = { ...row!, id: idOf(B) }
      expect(await source.focus(other)).toBe(false)
      expect(source.hasPane(other)).toBe(false)
      expect(await source.showPane(other)).toBe('failed')
      expect(links).toHaveLength(3)
    })
  })

  describe('the file is outside text', () => {
    it.each<[string, () => void]>([
      ['no file', () => {}],
      ['an empty file', () => write('')],
      ['half a file', () => write(`{"alpha":"${A}","be`)],
      ['no JSON', () => write('sleeping')],
      ['a list', () => write(`["${A}"]`)],
      ['null', () => write('null')],
      ['a file past its bound', () => write(`{"alpha":"${A}"${' '.repeat(SLEEPING_MAX_BYTES)}}`)],
      ['a folder of that name', () => mkdirSync(join(folder, 'sleeping.json'))],
      ['a pipe', () => { execFileSync('/usr/bin/mkfifo', [join(folder, 'sleeping.json')]) }],
    ])('%s lists nothing and throws nothing', (_what, make) => {
      make()
      const { source, logs } = setUp()
      source.start()
      expect(source.list()).toEqual([])
      // Fixed words alone: never the path, a name or what the file says.
      for (const line of logs) expect(line).toMatch(/^\[cterm\] sleeping · (not read|not a map|not a file|too large)$/)
    })

    it('a session that is no whole UUID is left out alone', () => {
      const bad = [`${A}/../run?x=ls`, ` ${A}`, `${A}\n`, `${A}\n${B}`, A.slice(1), `{${A}}`, `cterm://session/${A}`, '--help', '', 7, null, [A], { id: A }]
      sleep({ ...Object.fromEntries(bad.map((session, at) => [`bad${at}`, session])), good: B })
      const { source } = setUp()
      source.start()
      expect(source.list().map(({ sessionId }) => sessionId)).toEqual([B])
    })

    it('a session named twice is one row, in either case of its letters', () => {
      const session = 'abcdef01-2345-4678-9abc-def012345678'
      sleep({ alpha: session.toUpperCase(), again: session })
      const { source } = setUp()
      source.start()
      // The running copy's session is in lower case: the same row.
      expect(source.list().map(({ id, name, sessionId }) => [id, name, sessionId])).toEqual([[idOf(session), 'alpha', session]])
    })

    it('keeps the first rows of a file with too many', () => {
      sleep(Object.fromEntries(Array.from({ length: SLEEPING_MAX + 9 }, (_, n) => [`agent ${n}`, uuid(n)])))
      const { source } = setUp()
      source.start()
      expect(source.list().map(({ name }) => name)).toEqual(Array.from({ length: SLEEPING_MAX }, (_, n) => `agent ${n}`))
    })

    it("cleans a name as every outside agent's is: cut, one line, no key", () => {
      const key = `sk-ant-api03-${'a'.repeat(80)}`
      sleep({ ['x'.repeat(500)]: uuid(1), 'two\n lines': uuid(2), [`use ${key}`]: uuid(3), '\u0007': uuid(4), '': uuid(5) })
      const { source } = setUp()
      source.start()
      const names = source.list().map(({ name }) => name)
      expect(names[0]!.length).toBeLessThanOrEqual(64)
      expect(names[1]).toBe('two lines')
      expect(names[2]).not.toContain('aaaaaaaa')
      expect(names.slice(3)).toEqual(['claude', 'claude'])
    })
  })

  describe('pushed, and only while a dial is there', () => {
    it("watches CTerm's folder alone from its start to its stop, and lists nothing after", () => {
      sleep({ alpha: A })
      const t = setUp()
      expect(t.watching()).toEqual([])
      expect(t.source.list()).toEqual([])
      t.source.start()
      expect(t.watching()).toEqual([[folder]])
      t.source.stop()
      expect(t.watching()).toEqual([])
      expect(t.source.list()).toEqual([])
      expect(t.timers.size).toBe(0)
    })

    it('reads at a change of its file or one with no name, never of another file', () => {
      const t = setUp()
      t.source.start()
      sleep({ alpha: A })
      t.told('config.json')
      expect(t.source.list()).toEqual([])
      t.told('sleeping.json')
      expect(t.source.list()).toHaveLength(1)
      sleep({ alpha: A, beta: B })
      t.told()
      expect(t.source.list()).toHaveLength(2)
    })

    it('with no CTerm folder it watches and says nothing, and looks again at its next start', () => {
      rmSync(folder, { recursive: true })
      const t = setUp()
      t.source.start()
      expect(t.watching()).toEqual([])
      expect(t.logs).toEqual([])
      t.source.stop()
      mkdirSync(folder)
      sleep({ alpha: A })
      t.source.start()
      expect(t.source.list()).toHaveLength(1)
    })

    it('a change told after its stop reads nothing', () => {
      const t = setUp()
      t.source.start()
      const late = t.watches[0]!.changed
      t.source.stop()
      sleep({ alpha: A })
      late('sleeping.json')
      expect(t.source.list()).toEqual([])
      expect(t.changes).toBe(0)
    })

    it('tells a change of its rows once, and an unchanged file never', () => {
      sleep({ alpha: A })
      const t = setUp()
      t.source.start()
      expect(t.changes).toBe(1)
      t.told('sleeping.json')
      expect(t.changes).toBe(1)
      sleep({ alpha: A, beta: B })
      t.told('sleeping.json')
      expect(t.changes).toBe(2)
      // CTerm writes the same agents in another order from one write to the next.
      sleep({ beta: B, alpha: A })
      t.told('sleeping.json')
      expect(t.changes).toBe(2)
      expect(t.source.list().map(({ name }) => name)).toEqual(['alpha', 'beta'])
    })
  })

  describe('one row, asleep and awake', () => {
    it('a row that left the file stays until its agent runs, at most 30 s', () => {
      sleep({ alpha: A, beta: B })
      const t = setUp()
      t.source.start()
      sleep({ beta: B })
      t.told('sleeping.json')
      expect(t.source.list().map(({ name }) => name)).toEqual(['alpha', 'beta'])
      expect([...t.timers].map(({ ms }) => ms)).toEqual([WAKING_MS])
      t.due()
      expect(t.source.list().map(({ name }) => name)).toEqual(['beta'])
      expect(t.changes).toBe(2)
    })

    it('a full list gives the place of a row that left the file to a new one', () => {
      const names = (from: number) => Object.fromEntries(Array.from({ length: SLEEPING_MAX }, (_, n) => [`agent ${from + n}`, uuid(from + n)]))
      sleep(names(0))
      const t = setUp()
      t.source.start()
      sleep(names(2))
      t.told('sleeping.json')
      expect(t.source.list().map(({ name }) => name)).toEqual(Array.from({ length: SLEEPING_MAX }, (_, n) => `agent ${n + 2}`))
      expect(t.timers.size).toBe(0)
    })

    it('reads its file as a running agent ends or goes, told by its watch or not', () => {
      const t = setUp({ awake: [running(A), running(B)] })
      t.source.start()
      t.source.look()
      sleep({ alpha: A })
      // Nothing of them changed: nothing is read.
      t.source.look()
      expect(t.source.list()).toEqual([])
      t.awake[0] = { ...t.awake[0]!, ended: true }
      t.source.look()
      expect(t.source.list().map(({ id }) => id)).toEqual([idOf(A)])
      sleep({ alpha: A, beta: B })
      t.awake.pop()
      t.source.look()
      expect(t.source.list().map(({ id }) => id)).toEqual([idOf(A), idOf(B)])
      t.source.stop()
      t.awake.push(running(B))
      t.source.look()
      t.awake.pop()
      t.source.look()
      expect(t.source.list()).toEqual([])
    })

    it("watches CTerm's folder from its first sleeping agent on, made after the start", () => {
      rmSync(folder, { recursive: true })
      const t = setUp({ awake: [running(A)] })
      t.source.start()
      t.source.look()
      mkdirSync(folder)
      sleep({ alpha: A })
      t.awake.pop()
      t.source.look()
      expect(t.watching()).toEqual([[folder]])
      expect(t.source.list().map(({ id }) => id)).toEqual([idOf(A)])
    })

    it('a half written file and the whole one after it move nothing', () => {
      sleep({ alpha: A, beta: B })
      const t = setUp()
      t.source.start()
      const before = t.source.list()
      write(`{"alpha":"${A}","be`)
      t.told('sleeping.json')
      expect(t.source.list()).toEqual(before)
      sleep({ alpha: A, beta: B })
      t.told('sleeping.json')
      expect(t.timers.size).toBe(0)
      expect(t.source.list()).toEqual(before)
      expect(t.changes).toBe(1)
    })

    it('asleep, awake and asleep again it is one row of one id in one place, whichever of the two is told first', () => {
      const t = setUp({ awake: [running(uuid(8)), running(A), running(uuid(9))] })
      const observed: HostSource = { id: 'observed', list: () => t.awake.map((agent) => ({ ...agent })), capabilities: () => ({ status: true, voice: false, focus: true, answer: false }) }
      const registry = new HostRegistry([t.source, observed])
      const ring = new DialRing(() => 1)
      const look = () => ring.select(registry.entries().map(({ agent }) => agent)).rows
      const order = [idOf(uuid(8)), idOf(A), idOf(uuid(9))]
      t.source.start()
      expect(look().map(({ id }) => id)).toEqual(order)
      // Its process ended: the observed source lists it as ended a while yet, and CTerm writes its file.
      t.awake[1] = { ...t.awake[1]!, ended: true }
      expect(look().map(({ id }) => id)).toEqual(order)
      sleep({ alpha: A })
      t.told('sleeping.json')
      expect(look().map(({ id, resting }) => [id, resting])).toEqual(order.map((id, at) => [id, at === 1 ? true : undefined]))
      t.awake.splice(1, 1)
      expect(look().map(({ id }) => id)).toEqual(order)
      // It wakes: out of the file first, its first hook later.
      rmSync(join(folder, 'sleeping.json'))
      t.told('sleeping.json')
      expect(look().map(({ id }) => id)).toEqual(order)
      t.awake.push(running(A))
      expect(look().map(({ id, resting }) => [id, resting])).toEqual(order.map((id) => [id, undefined]))
      expect(look()[1]!.name).toBe('Fix the login page')
      t.due()
      expect(look().map(({ id }) => id)).toEqual(order)
      // And asleep again.
      sleep({ alpha: A })
      t.told('sleeping.json')
      t.awake.pop()
      expect(look().map(({ id, name }) => [id, name])).toEqual(order.map((id) => [id, 'Fix the login page']))
    })
  })
})
