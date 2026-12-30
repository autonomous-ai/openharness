import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DIAL_OTHER_APPS, ACCOUNT_DIAL_COUNTS, ACCOUNT_DIAL_FLAGS, ACCOUNT_TURNS_MAX, ACCOUNT_USAGE_CHOICE_FILE, ACCOUNT_USAGE_FILE,
  ACCOUNT_USAGE_FILE_MAX_BYTES, ACCOUNT_USAGE_PAIRS_MAX, DIAL_USAGE_AGENTS_MAX, DIAL_USAGE_ENGINES, DIAL_USAGE_HOSTS, DIAL_USAGE_MAX_COUNT,
  type AccountUsageDay,
} from '../lib/dialUsageContract.js'
import { readAccountChoice } from '../lib/accountUsageFile.js'
import { createDialUsage } from './dialUsage.js'
import { dialHeard } from './dialHeard.js'
import { ACCOUNT_CHOICE_READ_MS, ACCOUNT_USAGE_WRITE_MS, AccountUsageFile, type AccountUsageDeps } from './accountUsage.js'

// The real readers, their calls counted.
vi.mock('../lib/accountUsageFile.js', { spy: true })
// Pass-through: what a test does as the counts land on disk.
const landed = vi.hoisted(() => ({ run: undefined as (() => void) | undefined }))
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof import('node:fs')>()
  return { ...actual, renameSync: (...args: Parameters<typeof actual.renameSync>) => {
    actual.renameSync(...args)
    if (String(args[1]).endsWith('account-usage.json')) landed.run?.()
  } }
})

const DAY = 86_400_000
const NOW = Date.parse('2026-12-28T10:00:00.000Z')
const TODAY = '2026-12-28'
// A made-up address: no real board's.
const MAC = '02:00:00:00:00:01'
const ID = 'SERIAL-1'
const PRO = { id: ID, mac: MAC, board: 'pro', fw: '0.1.62', attached: true }

type Accounts = Record<string, { startDay: string; secret: string; days: Record<string, AccountUsageDay> }>
let folder: string
const path = (name = ACCOUNT_USAGE_FILE) => join(folder, name)
const choose = (machineId = 'm-a', startDay = '2026-12-20') =>
  writeFileSync(path(ACCOUNT_USAGE_CHOICE_FILE), JSON.stringify({ version: 1, machineId, startDay }))
const accounts = (): Accounts => (JSON.parse(readFileSync(path(), 'utf8')) as { accounts: Accounts }).accounts
const dialsOf = (machineId = 'm-a', day = TODAY) => accounts()[machineId]!.days[day]!.dials
const only = (machineId = 'm-a', day = TODAY) => Object.values(dialsOf(machineId, day))[0]!
const flush = () => vi.advanceTimersByTime(ACCOUNT_USAGE_WRITE_MS)

const open = (over: Partial<AccountUsageDeps> = {}) => {
  const who = { machineId: 'm-a', signedIn: true }
  const logs: string[] = []
  const usage = new AccountUsageFile({
    file: path(), choiceFile: path(ACCOUNT_USAGE_CHOICE_FILE),
    now: () => Date.now(),
    after: (ms, run) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer) },
    machineId: () => who.machineId, signedIn: () => who.signedIn,
    hadDial: () => true, greetedAt: () => undefined, dial: () => ID,
    system: 'macos', cli: '0.7.99', log: (line) => { logs.push(line) }, ...over,
  })
  return { usage, who, logs }
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'account-usage-'))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.setSystemTime(NOW)
})
afterEach(() => { landed.run = undefined; vi.useRealTimers(); rmSync(folder, { recursive: true, force: true }) })

describe('AccountUsageFile', () => {
  it('keeps a dial\'s day for the account', () => {
    choose()
    const { usage } = open()
    usage.dials([PRO])
    usage.count(usage.dial(), 'used'); usage.count(usage.dial(), 'used')
    usage.count(usage.dial(), 'voice_delivered'); usage.count(usage.dial(), 'voice_delivered')
    usage.turn()
    usage.agent('a1', () => ({ engine: 'claude', host: 'orca' })); usage.agent('a1', () => ({ engine: 'claude', host: 'orca' })); usage.agent('a2', () => ({ engine: 'claude', host: 'orca' }))
    flush()
    expect(accounts()['m-a']!.days[TODAY]).toEqual({
      day: TODAY, system: 'macos', cli: '0.7.99', turns: 1, agents: { claude: { orca: 2 } },
      dials: { [Object.keys(dialsOf())[0]!]: {
        board: 'pro', firmware: '0.1.62', counts: { connected: 1, used: 1, voice_delivered: 2 },
      } },
    })
    expect(Object.keys(dialsOf())[0]).toMatch(/^[0-9a-f]{16}$/)
  })

  it.each([
    ['no choice', () => {}],
    ['another computer record\'s choice', () => choose('m-b')],
    ['a start day still to come', () => choose('m-a', '2026-12-29')],
    ['a damaged choice', () => writeFileSync(path(ACCOUNT_USAGE_CHOICE_FILE), '{')],
    ['a choice of another version', () => writeFileSync(path(ACCOUNT_USAGE_CHOICE_FILE), JSON.stringify({ version: 2, machineId: 'm-a', startDay: '2026-12-20' }))],
    ['a start day that is no day', () => choose('m-a', '2026-02-31')],
  ])('%s: nothing is counted', (_, set) => {
    set()
    const { usage } = open()
    usage.dials([PRO]); usage.count(usage.dial(), 'used'); usage.turn(); usage.agent('a1', () => ({ engine: 'claude', host: 'orca' }))
    flush(); usage.close()
    expect(existsSync(path())).toBe(false)
  })

  it('signed out, or on a computer that never had a dial, nothing is counted', () => {
    choose()
    const out = open(); out.who.signedIn = false
    const never = open({ hadDial: () => false })
    out.usage.dials([PRO]); out.usage.turn(); never.usage.turn()
    flush()
    expect(existsSync(path())).toBe(false)
  })

  it('two accounts in one day are never mixed, and one dial has another id in each', () => {
    choose('m-a')
    const { usage, who } = open()
    usage.dials([PRO]); usage.count(usage.dial(), 'rings'); usage.agent('a1', () => ({ engine: 'claude', host: 'orca' }))
    flush()
    who.machineId = 'm-b'; choose('m-b')
    usage.connected(); usage.count(usage.dial(), 'press_reply'); usage.agent('a1', () => ({ engine: 'claude', host: 'orca' }))
    flush()
    expect(only('m-a').counts).toEqual({ connected: 1, rings: 1 })
    expect(only('m-b').counts).toEqual({ connected: 1, press_reply: 1 })
    // An agent is counted once a day for each account.
    expect(accounts()['m-b']!.days[TODAY]!.agents).toEqual({ claude: { orca: 1 } })
    expect(Object.keys(dialsOf('m-a'))).not.toEqual(Object.keys(dialsOf('m-b')))
  })

  it('a dial keeps its id over days and restarts', () => {
    choose()
    const first = open(); first.usage.dials([PRO]); first.usage.close()
    vi.setSystemTime(NOW + DAY)
    const next = open(); next.usage.dials([PRO]); next.usage.close()
    expect(Object.keys(dialsOf('m-a', '2026-12-29'))).toEqual(Object.keys(dialsOf()))
  })

  it('no address, serial or agent id reaches the file or the log', () => {
    choose()
    const { usage, logs } = open()
    usage.dials([PRO]); usage.agent('agent-secret', () => ({ engine: 'claude', host: 'orca' })); usage.close()
    const text = readFileSync(path(), 'utf8') + logs.join()
    for (const secret of [MAC, MAC.replaceAll(':', ''), ID, 'agent-secret']) expect(text.toLowerCase()).not.toContain(secret.toLowerCase())
  })

  it('off means gone: the choice deleted while counts wait writes nothing', () => {
    choose()
    const { usage } = open()
    usage.dials([PRO])
    rmSync(path(ACCOUNT_USAGE_CHOICE_FILE))
    flush(); usage.close()
    expect(existsSync(path())).toBe(false)
  })

  it('switched off as the counts are written, they go; a choice that cannot be read then keeps them', () => {
    choose()
    const { usage } = open()
    landed.run = () => { rmSync(path(ACCOUNT_USAGE_CHOICE_FILE)); mkdirSync(path(ACCOUNT_USAGE_CHOICE_FILE)) }
    usage.dials([PRO]); flush()
    expect(existsSync(path())).toBe(true)
    rmSync(path(ACCOUNT_USAGE_CHOICE_FILE), { recursive: true }); choose()
    landed.run = () => rmSync(path(ACCOUNT_USAGE_CHOICE_FILE))
    vi.advanceTimersByTime(ACCOUNT_CHOICE_READ_MS)
    usage.count(usage.dial(), 'rings'); flush()
    expect(existsSync(path())).toBe(false)
  })

  it('off and on again between two looks starts anew, with another id', () => {
    choose()
    const { usage } = open()
    usage.dials([PRO]); usage.count(usage.dial(), 'rings'); flush()
    const was = Object.keys(dialsOf())
    rmSync(path())
    usage.count(usage.dial(), 'used'); flush()
    usage.count(usage.dial(), 'used'); flush()
    expect(only().counts).toEqual({ used: 1 })
    expect(Object.keys(dialsOf())).not.toEqual(was)
  })

  it('a new start day drops the days before it', () => {
    choose()
    const { usage } = open()
    usage.dials([PRO]); flush()
    vi.setSystemTime(NOW + DAY); choose('m-a', '2026-12-29')
    usage.connected(); flush()
    expect(Object.keys(accounts()['m-a']!.days)).toEqual(['2026-12-29'])
  })

  it('a choice made while the devices run is heard within a minute', () => {
    const { usage } = open()
    usage.dials([PRO]); choose(); usage.count(usage.dial(), 'rings')
    vi.advanceTimersByTime(ACCOUNT_CHOICE_READ_MS)
    usage.connected(); flush()
    expect(only().counts).toEqual({ connected: 1 })
  })

  it('says a dial was here before the start day', () => {
    choose()
    const at: Record<string, number> = { old: Date.parse('2026-12-19T23:59:59Z'), new: Date.parse('2026-12-20T00:00:00Z') }
    const { usage } = open({ greetedAt: (id) => at[id] })
    usage.dials([{ ...PRO, id: 'old', mac: 'x', fw: '1.0.0' }, { ...PRO, id: 'new', mac: 'y', fw: '2.0.0' }]); flush()
    const byFirmware = Object.fromEntries(Object.values(dialsOf()).map((d) => [d.firmware, d.earlier]))
    expect(byFirmware).toEqual({ '1.0.0': true, '2.0.0': undefined })
  })

  it('counts a disconnect once, never an update\'s restart', () => {
    choose()
    const { usage } = open()
    usage.dials([PRO]); usage.dials([{ ...PRO, attached: false }]); usage.dials([{ ...PRO, attached: false }])
    usage.dials([PRO]); usage.dials([])
    usage.dials([PRO]); usage.dials([{ ...PRO, updating: '0.1.63' }]); usage.dials([PRO]); usage.dials([{ ...PRO, attached: false }])
    usage.dials([{ ...PRO, fw: '0.1.63' }])
    flush()
    expect(only()).toMatchObject({ firmware: '0.1.63', counts: { connected: 1, disconnects: 2 } })
  })

  it('an update longer than its restart\'s wait is no disconnect', () => {
    choose()
    const { usage } = open()
    usage.dials([PRO]); usage.dials([{ ...PRO, updating: '0.1.63' }])
    vi.advanceTimersByTime(300_000)
    usage.dials([PRO]); usage.dials([{ ...PRO, attached: false }]); flush()
    expect(only().counts).toEqual({ connected: 1 })
  })

  describe('why it disconnected (#6454)', () => {
    const SECOND = 1_000
    const wait = (ms: number) => vi.setSystemTime(Date.now() + ms)
    /** A dial connected, its lines as it logs them: it has been up for `up` ms when it is first heard. */
    const desk = (over: Partial<AccountUsageDeps> = {}) => {
      choose()
      const made = open(over)
      const says = (line: string) => made.usage.heard(ID, dialHeard(line)!)
      const drop = () => made.usage.dials([{ ...PRO, attached: false }])
      const back = () => made.usage.dials([PRO])
      back(); says('I (600000) pro_cable: session up: A Mac')
      /** What the day has beside `connected`. */
      const counts = (day = TODAY) => { flush(); const { connected: _, ...rest } = only('m-a', day).counts; return rest }
      return { ...made, says, drop, back, counts }
    }
    /** Its first two lines after it started again, 2.4 s after that. */
    const started = (says: (line: string) => void, reason: string) => {
      says('I (2320) pro_cable: session up: A Mac'); says(`W (2321) boot: reset reason: ${reason}`)
    }

    it.each([
      ['PANIC', 'crash'], ['WATCHDOG', 'crash'], ['power-on', 'power'], ['BROWNOUT', 'power'], ['software (esp_restart)', 'restart'], ['usb', 'restart'],
    ])('a dial back with %s counts %s, once', (reason, cause) => {
      const { says, drop, back, counts } = desk()
      drop(); wait(3 * SECOND); back(); started(says, reason)
      wait(60 * SECOND); says('I (62364) ram: RAM tag=alive'); started(says, reason)
      expect(counts()).toEqual({ disconnects: 1, [`disconnected_${cause}`]: 1 })
    })

    it('a dial that kept running lost its link', () => {
      const { says, drop, back, counts } = desk()
      wait(60 * SECOND); drop(); wait(2 * SECOND); back(); says('I (662000) pro_cable: session up: A Mac')
      expect(counts()).toEqual({ disconnects: 1, disconnected_link: 1 })
    })

    // The port is closed 20 s after the dial fell silent: it may have started again well before that.
    it('a dial that started again before its silent port closed did not keep running', () => {
      const { says, drop, back, counts } = desk()
      wait(30 * SECOND); drop(); wait(2 * SECOND); back()
      says('I (20000) pro_cable: session up: A Mac'); says('W (20001) boot: reset reason: WATCHDOG')
      expect(counts()).toEqual({ disconnects: 1, disconnected_crash: 1 })
    })

    it('a dial not heard before it went was running as it connected', () => {
      choose()
      const { usage } = open()
      usage.dials([PRO]); wait(5 * SECOND); usage.dials([{ ...PRO, attached: false }]); wait(2 * SECOND); usage.dials([PRO])
      usage.heard(ID, { up: 90_000 }); flush()
      expect(only().counts).toEqual({ connected: 1, disconnects: 1, disconnected_link: 1 })
    })

    it.each([
      ['as it went', 0, 3_600 * SECOND, 'sleep'], ['a few seconds after it went', 9 * SECOND, 3_600 * SECOND, 'sleep'],
      ['a while after it went', 60 * SECOND, 3_600 * SECOND, 'power'],
    ])('the computer slept %s', (_, before, asleep, cause) => {
      const { usage, says, drop, back, counts } = desk()
      drop(); wait(before); const from = Date.now(); wait(asleep); usage.slept(from, Date.now())
      wait(3 * SECOND); back(); started(says, 'power-on')
      expect(counts()).toEqual({ disconnects: 1, [`disconnected_${cause}`]: 1 })
    })

    it('a dial told gone only once the computer woke went with its sleep, though it kept running', () => {
      const { usage, says, drop, back, counts } = desk()
      const from = Date.now(); wait(3_600 * SECOND); usage.slept(from, Date.now())
      wait(5 * SECOND); drop(); wait(2 * SECOND); back(); says(`I (${600_000 + 3_607_000}) pro_cable: session up: A Mac`)
      expect(counts()).toEqual({ disconnects: 1, disconnected_sleep: 1 })
    })

    it('a crash is a crash also as the computer slept', () => {
      const { usage, says, drop, back, counts } = desk()
      drop(); const from = Date.now(); wait(3_600 * SECOND); usage.slept(from, Date.now()); back(); started(says, 'PANIC')
      expect(counts()).toEqual({ disconnects: 1, disconnected_crash: 1 })
    })

    it('a dial that goes again before it says why leaves the first unknown', () => {
      const { says, drop, back, counts } = desk()
      drop(); wait(3 * SECOND); back(); drop(); wait(3 * SECOND); back(); started(says, 'power-on')
      expect(counts()).toEqual({ disconnects: 2, disconnected_power: 1 })
    })

    it.each([
      ['says nothing more', () => {}],
      ['said why on another computer', (says: (line: string) => void) => says('I (2320) pro_cable: session up: A Mac')],
      ['does not know itself', (says: (line: string) => void) => started(says, 'unknown')],
    ])('a dial that %s has no cause counted', (_, line) => {
      const { says, drop, back, counts } = desk()
      drop(); wait(100 * SECOND); back(); line(says)
      expect(counts()).toEqual({ disconnects: 1 })
    })

    // It restarted with its port open, which is no disconnect: its reason is not the older one's.
    it.each([
      ['had no reason to say', 'I (2320) pro_cable: session up: A Mac'], ['did not know its reason', 'W (2321) boot: reset reason: unknown'],
      ['has been up so long that its time began again', 'I (90000) ram: RAM tag=alive'],
    ])('a dial back that %s never gets a later restart\'s', (_, line) => {
      const { says, drop, back, counts } = desk()
      drop(); wait(100 * SECOND); back(); says(line)
      wait(3_600 * SECOND); started(says, 'WATCHDOG'); started(says, 'software (esp_restart)')
      expect(counts()).toEqual({ disconnects: 1 })
    })

    it('a clock set back meanwhile leaves the cause unknown', () => {
      const { says, drop, back, counts } = desk()
      wait(120 * SECOND); says('I (720000) ram: RAM tag=alive')
      drop(); wait(-60 * SECOND); wait(5 * SECOND); back(); started(says, 'power-on')
      expect(counts()).toEqual({ disconnects: 1 })
    })

    // Bytes from before the sleep still came at the wake, so the silence that closes the port is counted from there.
    it('a port found silent 20 s after the computer woke went with its sleep', () => {
      const { usage, says, drop, back, counts } = desk()
      const from = Date.now(); wait(3_600 * SECOND); usage.slept(from, Date.now())
      wait(21 * SECOND); drop(); wait(2 * SECOND); back(); started(says, 'power-on')
      expect(counts()).toEqual({ disconnects: 1, disconnected_sleep: 1 })
    })

    it('two dials away at once each have their own cause', () => {
      choose()
      const { usage } = open()
      const two = [PRO, { ...PRO, id: 'SERIAL-2', mac: '02:00:00:00:00:02', board: 'max' }]
      usage.dials(two); for (const { id } of two) usage.heard(id, { up: 600_000 })
      usage.dials([]); wait(3 * SECOND); usage.dials(two)
      usage.heard('SERIAL-2', { up: 2_321, reset: 'crash' }); usage.heard(ID, { up: 603_000 }); flush()
      expect(Object.fromEntries(Object.values(dialsOf()).map(({ board, counts }) => [board, counts]))).toEqual({
        pro: { connected: 1, disconnects: 1, disconnected_link: 1 }, max: { connected: 1, disconnects: 1, disconnected_crash: 1 } })
    })

    it('sharing off forgets the disconnect too, though its counts come back', () => {
      const { usage, says, drop, back } = desk()
      flush(); const before = readFileSync(path(), 'utf8')
      drop(); rmSync(path(ACCOUNT_USAGE_CHOICE_FILE)); wait(ACCOUNT_CHOICE_READ_MS); expect(usage.chosen()).toBe(false)
      writeFileSync(path(), before); choose(); wait(ACCOUNT_CHOICE_READ_MS)
      back(); started(says, 'power-on'); flush()
      expect(only().counts).toEqual({ connected: 1 })
    })

    it('an update\'s restart leaves nothing to explain, nor does a dial\'s first start here', () => {
      const { usage, says, back, counts, drop } = desk()
      started(says, 'power-on')
      usage.dials([{ ...PRO, updating: '0.1.63' }]); drop(); wait(4 * SECOND); back(); started(says, 'software (esp_restart)')
      expect(counts()).toEqual({})
    })

    it('a dial back the next day counts on the day it went', () => {
      const { says, drop, back, counts } = desk()
      drop(); wait(DAY); back(); started(says, 'power-on')
      expect(counts()).toEqual({ disconnects: 1, disconnected_power: 1 })
      expect(counts('2026-12-29')).toEqual({})
    })

    it('another account signed in as it comes back is told nothing of it, nor is the first later', () => {
      const { usage, who, says, drop, back, counts } = desk()
      drop(); flush(); who.machineId = 'm-b'; choose('m-b'); wait(3 * SECOND); back(); started(says, 'power-on'); flush()
      expect(only('m-b').counts).toEqual({ connected: 1 })
      who.machineId = 'm-a'; choose('m-a'); usage.connected(); started(says, 'power-on')
      expect(counts()).toEqual({ disconnects: 1 })
    })

    it('sharing turned off and on again meanwhile brings nothing back', () => {
      const { usage, says, drop, back } = desk()
      drop(); flush()
      rmSync(path(ACCOUNT_USAGE_CHOICE_FILE)); wait(ACCOUNT_CHOICE_READ_MS); expect(usage.chosen()).toBe(false)
      rmSync(path(), { force: true }); choose(); wait(ACCOUNT_CHOICE_READ_MS)
      back(); started(says, 'power-on'); flush()
      expect(only().counts).toEqual({ connected: 1 })
    })
  })

  it('an agent shown again after another account\'s turn is counted once in each', () => {
    const { usage, who } = open()
    for (const id of ['m-a', 'm-b', 'm-a']) { who.machineId = id; choose(id); usage.agent('a1', () => ({ engine: 'claude', host: 'orca' })); flush() }
    for (const id of ['m-a', 'm-b']) expect(accounts()[id]!.days[TODAY]!.agents).toEqual({ claude: { orca: 1 } })
  })

  it('a choice that cannot be read once stops the count and loses nothing', () => {
    choose()
    const { usage } = open()
    usage.dials([PRO]); usage.agent('a1', () => ({ engine: 'claude', host: 'orca' }))
    rmSync(path(ACCOUNT_USAGE_CHOICE_FILE)); mkdirSync(path(ACCOUNT_USAGE_CHOICE_FILE)); flush()
    usage.count(usage.dial(), 'rings')
    expect(existsSync(path())).toBe(false)
    rmSync(path(ACCOUNT_USAGE_CHOICE_FILE), { recursive: true }); choose()
    vi.advanceTimersByTime(ACCOUNT_USAGE_WRITE_MS)
    usage.count(usage.dial(), 'used'); usage.agent('a1', () => ({ engine: 'claude', host: 'orca' })); flush()
    expect(only().counts).toEqual({ connected: 1, used: 1 })
    expect(accounts()['m-a']!.days[TODAY]!.agents).toEqual({ claude: { orca: 1 } })
  })

  // A failed read waits on this process between its tries: the next is not at the next count.
  it('a choice that stays unreadable is tried again after a few seconds, not at each count', () => {
    choose()
    const { usage } = open()
    usage.dials([PRO])
    rmSync(path(ACCOUNT_USAGE_CHOICE_FILE)); mkdirSync(path(ACCOUNT_USAGE_CHOICE_FILE))
    vi.advanceTimersByTime(ACCOUNT_CHOICE_READ_MS)
    const read = vi.mocked(readAccountChoice).mockClear()
    for (let i = 0; i < 5; i++) usage.count(usage.dial(), 'rings')
    expect(usage.chosen()).toBe(false)
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('names what is behind each agent on the Other page, once an agent, and never one with a page', () => {
    choose()
    const { usage } = open()
    usage.dials([PRO])
    usage.agent('a1', () => ({ engine: 'claude', host: 'orca', otherApp: 'zed' }))
    flush()
    expect(accounts()['m-a']!.days[TODAY]).not.toHaveProperty('others')
    for (let i = 0; i < 2; i++) usage.agent('a2', () => ({ engine: 'claude', host: 'other', otherApp: 'ssh' }))
    usage.agent('a3', () => ({ engine: 'codex', host: 'other', otherApp: 'ssh' }))
    usage.agent('a4', () => ({ engine: 'codex', host: 'other' }))
    flush()
    expect(accounts()['m-a']!.days[TODAY]).toMatchObject({
      agents: { claude: { orca: 1, other: 1 }, codex: { other: 2 } }, others: { ssh: 2, unknown: 1 } })
    // Kept over a restart.
    const again = open()
    again.usage.dials([PRO])
    again.usage.agent('a5', () => ({ engine: 'claude', host: 'other', otherApp: 'background' }))
    again.usage.close()
    expect(accounts()['m-a']!.days[TODAY]!.others).toEqual({ ssh: 2, unknown: 1, background: 1 })
  })

  it('a new start day the same day counts its agents anew', () => {
    choose('m-a', '2026-12-20')
    const { usage } = open()
    const shown = () => usage.agent('a1', () => ({ engine: 'claude', host: 'orca' }))
    shown(); choose('m-a', TODAY); vi.advanceTimersByTime(ACCOUNT_CHOICE_READ_MS); shown(); flush()
    expect(accounts()['m-a']).toMatchObject({ startDay: TODAY, days: { [TODAY]: { agents: { claude: { orca: 1 } } } } })
  })

  // With the real counting (dialUsage.ts), which keeps a ring or a voice until it ends.
  describe('another account signs in while one is open', () => {
    const counting = (guest = false) => {
      choose(); const out = open(); out.usage.dials([PRO])
      const totals: string[] = []
      const dial = createDialUsage({
        sink: { add: (name) => { totals.push(name); return true }, unreached: () => false, firstEver: () => false }, account: out.usage,
        guest: () => guest, now: () => Date.now(), after: (ms, run) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer) },
        describe: () => ({ engine: 'claude', host: 'tmux', page: 'tmux', held: false }), whenPlaced: (_, run) => run(), working: () => false, away: () => false, log: () => {}, skills: () => [],
      })
      dial.attached(true)
      return { ...out, dial, totals, signIn: (machineId: string) => { out.who.machineId = machineId; choose(machineId); out.usage.connected() } }
    }

    it('a ring ends in the row of neither, and in the totals as before', () => {
      const { dial, signIn, totals } = counting()
      dial.waitOpened('q', 'a'); vi.advanceTimersByTime(1000)
      signIn('m-b')
      dial.answeredOnDial('q'); dial.waitEnded('q', 'answered'); vi.advanceTimersByTime(60_000); flush()
      expect(only('m-a').counts).toEqual({ connected: 1, rings: 1 })
      expect(only('m-b').counts).toEqual({ connected: 1 })
      expect(totals).toContain('dial_wait_dial_under_30s')
    })

    it('a voice sent and not yet begun ends in the row of neither, and in the totals as before', () => {
      const { dial, signIn, totals } = counting()
      dial.voiceEnded({ outcome: 'sent', agentId: 'a', since: Date.now(), spoken: Date.now(), seconds: 3, lang: 'en' }); vi.advanceTimersByTime(1000)
      signIn('m-b')
      dial.turnStarted('a', true); flush()
      expect(only('m-a').counts).toEqual({ connected: 1, used: 1, voice_short: 1 })
      expect(only('m-b').counts).toEqual({ connected: 1 })
      expect(totals.filter((name) => name.includes('delivered'))).not.toEqual([])
    })

    it('one begun before the sign-in was read counts for nobody', () => {
      const { dial, who, usage, signIn } = counting()
      who.machineId = ''
      dial.voiceEnded({ outcome: 'sent', agentId: 'a', since: Date.now(), spoken: Date.now(), seconds: 3, lang: 'en' }); vi.advanceTimersByTime(1000)
      signIn('m-a'); dial.turnStarted('a', true); flush()
      expect(only('m-a').counts).toEqual({ connected: 1 })
      expect(usage.attached()).toHaveLength(1)
    })

    it('back at the first account, its ring still ends in its row', () => {
      const { dial, signIn } = counting()
      dial.waitOpened('q', 'a'); vi.advanceTimersByTime(1000)
      signIn('m-b'); signIn('m-a')
      dial.answeredOnDial('q'); dial.waitEnded('q', 'answered'); vi.advanceTimersByTime(60_000); flush()
      expect(only('m-a').counts).toEqual({ connected: 1, rings: 1, answered_dial_under_30s: 1 })
    })
  })

  it('says whether any account is counted here', () => {
    const { usage } = open()
    expect(usage.chosen()).toBe(false)
    choose('m-b'); vi.advanceTimersByTime(ACCOUNT_CHOICE_READ_MS)
    expect(usage.chosen()).toBe(true)
  })

  it('names the dials connected now, none while nothing is counted', () => {
    const { usage } = open()
    usage.dials([PRO, { ...PRO, id: 'two', attached: false }])
    expect(usage.attached()).toEqual([])
    choose(); vi.advanceTimersByTime(ACCOUNT_CHOICE_READ_MS)
    expect(usage.attached()).toEqual([usage.dial()])
  })

  it('a board or firmware it does not know is never stored as it came', () => {
    choose()
    const { usage } = open()
    usage.dials([{ ...PRO, id: 'r', mac: 'r', board: undefined }, { ...PRO, id: 'o', mac: 'o', board: 'My Board', fw: 'Diego\'s /path' }]); flush()
    const dials = Object.values(dialsOf())
    expect(dials.map((d) => d.board).sort()).toEqual(['other', 'round'])
    expect(dials.find((d) => d.board === 'other')!.firmware).toBe('unknown')
  })

  it('keeps 14 days, 3 accounts and 4 dials', () => {
    const { usage, who } = open()
    for (let i = 0; i < 16; i++) { vi.setSystemTime(NOW + i * DAY); choose('m-a'); usage.dials([PRO]); usage.connected(); flush() }
    expect(Object.keys(accounts()['m-a']!.days)).toHaveLength(14)
    for (const id of ['m-b', 'm-c', 'm-d']) { who.machineId = id; choose(id); vi.advanceTimersByTime(1000); usage.connected(); flush() }
    expect(Object.keys(accounts())).toHaveLength(3)
    expect(Object.keys(accounts())).toContain('m-d')
    const day = new Date(Date.now()).toISOString().slice(0, 10)
    usage.dials(Array.from({ length: 6 }, (_, i) => ({ ...PRO, id: `d${i}`, mac: `d${i}` }))); flush()
    expect(Object.keys(dialsOf('m-d', day))).toHaveLength(4)
  })

  it('holds turns and a pair of engine and app at their caps', () => {
    choose()
    const { usage } = open()
    for (let i = 0; i < 60; i++) { usage.turn(); usage.agent(`a${i}`, () => ({ engine: 'codex', host: 'tmux' })) }
    flush()
    expect(accounts()['m-a']!.days[TODAY]).toMatchObject({ turns: ACCOUNT_TURNS_MAX, agents: { codex: { tmux: DIAL_USAGE_AGENTS_MAX } } })
  })

  it('holds the pairs of engine and app at what a row keeps', () => {
    choose()
    const { usage } = open()
    for (const engine of DIAL_USAGE_ENGINES) for (const host of DIAL_USAGE_HOSTS) usage.agent(`${engine} ${host}`, () => ({ engine, host }))
    flush()
    const { agents } = accounts()['m-a']!.days[TODAY]!
    expect(Object.values(agents).flatMap((hosts) => Object.values(hosts))).toHaveLength(ACCOUNT_USAGE_PAIRS_MAX)
  })

  it.each([['damaged', '{'], ['another version', '{"version":9,"accounts":{}}'], ['too long', ' '.repeat(ACCOUNT_USAGE_FILE_MAX_BYTES + 1)]])('a file %s starts anew', (_, text) => {
    choose(); writeFileSync(path(), text)
    const { usage } = open()
    usage.dials([PRO]); flush()
    expect(only().counts).toEqual({ connected: 1 })
  })

  it('a file that cannot be read is left as it is', () => {
    choose(); mkdirSync(path())
    const { usage } = open()
    usage.dials([PRO]); flush()
    expect(existsSync(path())).toBe(true)
  })

  it('keeps only known names and numbers from its file', () => {
    choose()
    const seed = open(); seed.usage.dials([PRO]); seed.usage.count(seed.usage.dial(), 'rings'); seed.usage.close()
    const file = JSON.parse(readFileSync(path(), 'utf8')) as { accounts: Accounts }
    const day = file.accounts['m-a']!.days[TODAY]!
    Object.assign(Object.values(day.dials)[0]!.counts, { email: 1, used: 7, open_ok: -1, open_failed: 'x' })
    Object.assign(day, { note: 'words', agents: { claude: { orca: 1, secret: 1 }, mine: { orca: 1 } },
      others: { ssh: 2, mine: 1, zed: -1, rio: 'x' } })
    file.accounts['m-a']!.days['2027-06-01'] = day
    writeFileSync(path(), JSON.stringify(file))
    const { usage } = open(); usage.count(usage.dial(), 'rings'); usage.dials([PRO]); usage.count(usage.dial(), 'rings'); usage.close()
    expect(only().counts).toEqual({ connected: 1, rings: 2 })
    expect(accounts()['m-a']!.days[TODAY]!.agents).toEqual({ claude: { orca: 1 } })
    expect(accounts()['m-a']!.days[TODAY]!.others).toEqual({ ssh: 2 })
    expect(Object.keys(accounts()['m-a']!.days)).toEqual([TODAY])
    expect(readFileSync(path(), 'utf8')).not.toMatch(/words|email|mine/)
  })

  it('the fullest file fits its cap and is read back whole', () => {
    choose('m0', '2026-12-01')
    const counts = Object.fromEntries(ACCOUNT_DIAL_COUNTS.map((c) => [c, (ACCOUNT_DIAL_FLAGS as readonly string[]).includes(c) ? 1 : DIAL_USAGE_MAX_COUNT]))
    const agents = Object.fromEntries(DIAL_USAGE_ENGINES.map((e) => [e, Object.fromEntries(DIAL_USAGE_HOSTS.map((h) => [h, DIAL_USAGE_AGENTS_MAX]))]))
    const days = Object.fromEntries(Array.from({ length: 14 }, (_, i) => new Date(NOW - i * DAY).toISOString().slice(0, 10)).map((day) => [day, {
      day, system: 'windows', cli: '0.7.99', turns: 50, agents,
      others: Object.fromEntries(DIAL_OTHER_APPS.map((name) => [name, DIAL_USAGE_MAX_COUNT])),
      dials: Object.fromEntries([0, 1, 2, 3].map((d) => [`${d}`.repeat(16), { board: 'round', firmware: '0.1.62', earlier: true, counts }])),
    }]))
    const full = { version: 1, accounts: Object.fromEntries(['m0', 'm1', 'm2'].map((m) => [m, { startDay: '2026-12-01', secret: 'a'.repeat(64), days }])) }
    const text = JSON.stringify(full)
    expect(Buffer.byteLength(text)).toBeLessThan(ACCOUNT_USAGE_FILE_MAX_BYTES)
    writeFileSync(path(), text)
    const { usage } = open({ machineId: () => 'm0' }); usage.agent('new', () => ({ engine: 'claude', host: 'orca' })); usage.dials([PRO]); usage.count(usage.dial(), 'rings'); usage.turn(); usage.close()
    expect(accounts()['m2']!.days).toEqual(days)
  })

  it('a change is one write after its wait, and none after close', () => {
    choose()
    const { usage } = open()
    usage.dials([PRO])
    vi.advanceTimersByTime(ACCOUNT_USAGE_WRITE_MS - 1)
    expect(existsSync(path())).toBe(false)
    usage.close(); usage.dials([]); usage.count(usage.dial(), 'rings'); flush()
    expect(only().counts).toEqual({ connected: 1 })
  })
})
