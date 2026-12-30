import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ACCOUNT_DIAL_COUNTS, ACCOUNT_DIAL_FLAGS, ACCOUNT_TURNS_MAX, ACCOUNT_USAGE_CHOICE_FILE, ACCOUNT_USAGE_FILE,
  ACCOUNT_USAGE_FILE_MAX_BYTES, ACCOUNT_USAGE_PAIRS_MAX, DIAL_USAGE_AGENTS_MAX, DIAL_USAGE_ENGINES, DIAL_USAGE_HOSTS, DIAL_USAGE_MAX_COUNT,
  type AccountUsageDay,
} from '../lib/dialUsageContract.js'
import { readAccountChoice } from '../lib/accountUsageFile.js'
import { createDialUsage } from './dialUsage.js'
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
    Object.assign(day, { note: 'words', agents: { claude: { orca: 1, secret: 1 }, mine: { orca: 1 } } })
    file.accounts['m-a']!.days['2027-06-01'] = day
    writeFileSync(path(), JSON.stringify(file))
    const { usage } = open(); usage.count(usage.dial(), 'rings'); usage.dials([PRO]); usage.count(usage.dial(), 'rings'); usage.close()
    expect(only().counts).toEqual({ connected: 1, rings: 2 })
    expect(accounts()['m-a']!.days[TODAY]!.agents).toEqual({ claude: { orca: 1 } })
    expect(Object.keys(accounts()['m-a']!.days)).toEqual([TODAY])
    expect(readFileSync(path(), 'utf8')).not.toMatch(/words|email|mine/)
  })

  it('the fullest file fits its cap and is read back whole', () => {
    choose('m0', '2026-12-01')
    const counts = Object.fromEntries(ACCOUNT_DIAL_COUNTS.map((c) => [c, (ACCOUNT_DIAL_FLAGS as readonly string[]).includes(c) ? 1 : DIAL_USAGE_MAX_COUNT]))
    const agents = Object.fromEntries(DIAL_USAGE_ENGINES.map((e) => [e, Object.fromEntries(DIAL_USAGE_HOSTS.map((h) => [h, DIAL_USAGE_AGENTS_MAX]))]))
    const days = Object.fromEntries(Array.from({ length: 14 }, (_, i) => new Date(NOW - i * DAY).toISOString().slice(0, 10)).map((day) => [day, {
      day, system: 'windows', cli: '0.7.99', turns: 50, agents,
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
