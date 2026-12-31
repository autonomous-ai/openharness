import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DIAL_DEVICE_METRICS, DIAL_FILE_METRICS, DIAL_FLAG_METRICS, DIAL_RETIRED_METRICS, DIAL_USAGE_AGENTS_MAX,
  DIAL_WAITING_AGENTS,
  type DialFileMetric, type DialSkillEngine, type DialUsageSink, type DialWaitingAgent, type DialWaitingTime,
} from '../lib/dialUsageContract.js'
import {
  createDialUsage, dialEngine, dialHost, waitingAgent, waitingOutcome,
  type DialAgent, type DialUsage, type HookedAgent, type WaitingOutcome,
} from './dialUsage.js'
import { NOTICES_PENDING_MAX, type NoticeCaller, type NoticeEnd } from './notices.js'

const T0 = Date.parse('2026-11-23T10:00:00Z')
const DAY_MS = 86_400_000
const FLAGS = new Set<string>(DIAL_FLAG_METRICS)

const tmuxClaude: DialAgent = { engine: 'claude', host: 'tmux', page: 'tmux', held: false }
const orcaCodex: DialAgent = { engine: 'codex', host: 'orca', page: 'orca', held: false }

// A sink as the devices' file keeps it: it records every add, holds a flag at 1 a UTC day and says whether an add
// changed it, and spends each first-ever mark once. It outlives the devices' process: a rig handed it is the next run.
function fileSink() {
  const added: DialFileMetric[] = []
  const values = new Map<string, number>()
  const spent = new Set<string>()
  const sink: DialUsageSink = {
    add: (metric, n = 1) => {
      for (let i = 0; i < n; i++) added.push(metric)
      const key = `${Math.floor(Date.now() / DAY_MS)}:${metric}`
      const was = values.get(key) ?? 0
      values.set(key, FLAGS.has(metric) ? 1 : was + n)
      return values.get(key) !== was
    },
    unreached: mark => !spent.has(mark),
    firstEver: mark => !spent.has(mark) && !!spent.add(mark),
  }
  return { sink, added }
}

function rig(agents: Record<string, DialAgent> = { a: tmuxClaude, b: orcaCodex }, { sink, added } = fileSink()) {
  const logs: string[] = []
  // The agents at work, and those whose own app is not in front: none unless a test says so.
  const working = new Set<string>()
  const away = new Set<string>()
  // The engines whose skills folder holds Harness's skill file now.
  const installed = new Set<DialSkillEngine>()
  // The counts that wait for a place, while a test holds them.
  const held: { runs?: Array<() => void> } = {}
  // By account: the dials attached, the one whose input is handled now, the guests' agents, and what was counted for each.
  const account = { attached: ['pro'], dial: 'pro' as string | undefined, guests: new Set<string>(), shown: new Set<string>(), added: [] as string[] }
  const usage = createDialUsage({
    sink,
    account: {
      dial: () => account.dial,
      attached: () => account.attached,
      connected: () => { for (const dial of account.attached) account.added.push(`${dial} connected`) },
      count: (dial, name) => { if (dial) account.added.push(`${dial} ${name}`) },
      agent: (agentId, describe) => {
        const shown = account.shown.has(agentId) ? undefined : describe()
        if (!shown) return
        account.shown.add(agentId)
        account.added.push(`${agentId} ${shown.engine}/${shown.host}${shown.otherApp ? `/${shown.otherApp}` : ''}`)
      },
      turn: () => { account.added.push('turn') },
    },
    guest: id => account.guests.has(id),
    now: Date.now,
    after: (ms, run) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer) },
    describe: id => agents[id],
    whenPlaced: (_, run) => { if (held.runs) held.runs.push(run); else run() },
    working: id => working.has(id),
    away: id => away.has(id),
    log: line => logs.push(line),
    skills: () => [...installed],
  })
  const count = (metric: string) => added.filter(m => m === metric).length
  const prefixed = (prefix: string) => added.filter(m => m.startsWith(prefix))
  return { usage, added, count, prefixed, agents, logs, working, away, installed, account, held }
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0) })
afterEach(() => { vi.useRealTimers() })

describe('createDialUsage', () => {
  it('connected on attach, and again past UTC midnight while attached', () => {
    const { usage, count } = rig()
    usage.attached(true)
    expect(count('dial_connected_installation_days')).toBe(1)
    const toMidnight = DAY_MS - T0 % DAY_MS
    vi.advanceTimersByTime(toMidnight - 1)
    expect(count('dial_connected_installation_days')).toBe(1)
    vi.advanceTimersByTime(1)
    expect(count('dial_connected_installation_days')).toBe(2)
    vi.advanceTimersByTime(DAY_MS)
    expect(count('dial_connected_installation_days')).toBe(3)
    usage.attached(false)
    vi.advanceTimersByTime(2 * DAY_MS)
    expect(count('dial_connected_installation_days')).toBe(3)
  })

  it('a day used is a day connected, though a sleep kept the midnight timer from running', () => {
    const { usage, count } = rig()
    usage.attached(true)
    vi.setSystemTime(T0 + DAY_MS)
    usage.used()
    expect(count('dial_connected_installation_days')).toBe(2)
  })

  // A Wi-Fi device's stroke comes through the same wiring as the dial's.
  it('use with no dial attached is none, and spends no first use', () => {
    const { usage, prefixed } = rig()
    usage.used()
    usage.attached(true)
    usage.attached(false)
    usage.used()
    expect(prefixed('dial_used_')).toEqual([])
    expect(prefixed('dial_first_use_')).toEqual([])
    usage.attached(true)
    usage.used()
    expect(prefixed('dial_first_use_')).toEqual(['dial_first_use_installations'])
  })

  it('a stop cancels the midnight and the hour\'s timers', () => {
    const { usage, added } = rig()
    usage.agentsPresent(true)
    usage.attached(true)
    const before = [...added]
    usage.stop()
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(2 * DAY_MS)
    expect(added).toEqual(before)
  })

  it('an attach alone is no use', () => {
    const { usage, prefixed } = rig()
    usage.agentsPresent(true)
    usage.attached(true)
    usage.shown('a')
    usage.attached(false)
    expect(prefixed('dial_used_')).toEqual([])
    expect(prefixed('dial_first_use_')).toEqual([])
  })

  it('each input is use; the first use ever once', () => {
    const { usage, count } = rig()
    usage.attached(true)
    usage.used()
    expect(count('dial_used_installation_days')).toBe(1)
    expect(count('dial_first_use_installations')).toBe(1)
    usage.voiceEnded({ outcome: 'other' })
    usage.voiceEnded({ outcome: 'sent', agentId: 'a', since: Date.now(), spoken: Date.now() })
    usage.opened('a', { outcome: 'ok' })
    usage.used()
    expect(count('dial_used_installation_days')).toBe(5)
    expect(count('dial_first_use_installations')).toBe(1)
  })

  it('the funnel base beside each connected: attach, midnight, use, a notice shown (#5604)', () => {
    const { usage, count } = rig()
    const both = (n: number) => {
      expect(count('dial_connected_installation_days')).toBe(n)
      expect(count('dial_funnel_connected_installation_days')).toBe(n)
    }
    usage.attached(true)
    both(1)
    vi.advanceTimersByTime(DAY_MS - T0 % DAY_MS)
    both(2)
    // No timer runs: a sleep.
    vi.setSystemTime(Date.now() + DAY_MS)
    usage.used()
    both(3)
    vi.setSystemTime(Date.now() + DAY_MS)
    usage.noticed('claude', 'shown', 'waiting')
    both(4)
  })

  it('active on a day the dial is used or a notice is shown on it, connected though a sleep held the midnight (#5604)', () => {
    const used = rig()
    used.usage.attached(true)
    expect(used.count('dial_active_installation_days')).toBe(0)
    used.usage.used()
    expect(used.count('dial_active_installation_days')).toBe(1)

    const rang = rig()
    rang.usage.attached(true)
    vi.setSystemTime(T0 + DAY_MS)
    rang.usage.noticed('codex', 'shown', 'proceeding')
    expect(rang.count('dial_connected_installation_days')).toBe(2)
    expect(rang.count('dial_funnel_connected_installation_days')).toBe(2)
    expect(rang.count('dial_active_installation_days')).toBe(1)
    // A notice is no use.
    expect(rang.prefixed('dial_used_')).toEqual([])
    expect(rang.prefixed('dial_first_use_')).toEqual([])
  })

  it('no dial, limited, not needed, or shown with no dial attached is not active (#5604)', () => {
    const { usage, count } = rig()
    const none = () => {
      expect(count('dial_active_installation_days')).toBe(0)
      expect(count('dial_connected_installation_days')).toBe(0)
      expect(count('dial_funnel_connected_installation_days')).toBe(0)
    }
    usage.noticed('claude', 'shown', 'waiting')
    usage.used()
    none()
    usage.attached(true)
    usage.noticed('claude', 'no dial', 'waiting')
    usage.noticed('claude', 'limited', 'waiting')
    usage.noticed('claude', 'not needed', 'waiting')
    expect(count('dial_active_installation_days')).toBe(0)
    usage.attached(false)
    usage.noticed('claude', 'shown', 'waiting')
    expect(count('dial_active_installation_days')).toBe(0)
    // The same notice with the dial back is active: the zeros above are the guards', not a flag never set.
    usage.attached(true)
    usage.noticed('claude', 'shown', 'waiting')
    expect(count('dial_active_installation_days')).toBe(1)
  })

  it('a new dial on the day it is first plugged in, with no agent running, unplugged before any, once ever (#5604)', () => {
    const s = fileSink()
    const r = rig(undefined, s)
    r.usage.attached(true)
    expect(r.count('dial_first_attach_installations')).toBe(1)
    // Past the first agent's hour with none ever running: no first agent, and still the day's new dial.
    r.usage.attached(false)
    vi.advanceTimersByTime(3_600_001)
    expect(r.prefixed('dial_first_agent_first_')).toEqual([])
    expect(r.count('dial_first_attach_installations')).toBe(1)
    r.usage.attached(true)
    vi.setSystemTime(Date.now() + DAY_MS)
    r.usage.attached(false)
    r.usage.attached(true)
    r.usage.used()
    r.usage.noticed('claude', 'shown', 'waiting')
    expect(r.count('dial_first_attach_installations')).toBe(1)
    // A restart: the sink outlives the process, and its one flag is the one from before.
    r.usage.stop()
    const next = rig(undefined, s)
    next.usage.attached(true)
    next.usage.connectedToday()
    expect(next.count('dial_first_attach_installations')).toBe(1)
  })

  it('the first plug-in at the sign-in read, and never on a computer whose mark is spent (#5604)', () => {
    const read = rig()
    read.usage.connectedToday()
    expect(read.count('dial_first_attach_installations')).toBe(1)

    const s = fileSink()
    s.sink.firstEver('attached')
    const { usage, count } = rig(undefined, s)
    usage.attached(true)
    vi.advanceTimersByTime(DAY_MS - Date.now() % DAY_MS)
    usage.used()
    usage.noticed('codex', 'shown', 'proceeding')
    usage.connectedToday()
    expect(count('dial_first_attach_installations')).toBe(0)
    // Each of the five still says connected, as before.
    expect(count('dial_connected_installation_days')).toBe(5)
  })

  it('first agent buckets at 59 999, 60 000, 180 000, 600 000 ms and none_1h', () => {
    const cases: Array<[number, string]> = [
      [59_999, 'under_1m'], [60_000, '1m_to_3m'], [180_000, '3m_to_10m'], [600_000, 'over_10m']]
    for (const [elapsed, bucket] of cases) {
      const { usage, prefixed } = rig()
      usage.agentsPresent(true)
      usage.attached(true)
      vi.advanceTimersByTime(elapsed)
      usage.shown('a')
      expect(prefixed('dial_first_agent_')).toEqual([
        `dial_first_agent_first_${bucket}_installations`, `dial_first_agent_day_${bucket}_installations`])
      usage.stop()
    }
    const none = rig()
    none.usage.agentsPresent(true)
    none.usage.attached(true)
    vi.advanceTimersByTime(3_599_999)
    expect(none.prefixed('dial_first_agent_')).toEqual([])
    vi.advanceTimersByTime(1)
    expect(none.prefixed('dial_first_agent_')).toEqual([
      'dial_first_agent_first_none_1h_installations', 'dial_first_agent_day_none_1h_installations'])
    none.usage.shown('a')
    expect(none.prefixed('dial_first_agent_')).toHaveLength(2)
    none.usage.stop()

    // No agent at the attach: the clock starts when one runs, whichever comes last.
    const late = rig()
    late.usage.attached(true)
    vi.advanceTimersByTime(3_600_000)
    late.usage.agentsPresent(true)
    vi.advanceTimersByTime(59_999)
    late.usage.shown('a')
    expect(late.prefixed('dial_first_agent_')).toEqual([
      'dial_first_agent_first_under_1m_installations', 'dial_first_agent_day_under_1m_installations'])
  })

  it('the first connection ever counts in both families, a later day\'s first in day only, a second attach in neither', () => {
    const { usage, prefixed } = rig()
    usage.agentsPresent(true)
    usage.attached(true)
    vi.advanceTimersByTime(30_000)
    usage.shown('a')
    usage.attached(false)
    usage.attached(true)
    vi.advanceTimersByTime(120_000)
    usage.shown('a')
    expect(prefixed('dial_first_agent_')).toEqual([
      'dial_first_agent_first_under_1m_installations', 'dial_first_agent_day_under_1m_installations'])
    usage.attached(false)

    vi.advanceTimersByTime(DAY_MS)
    usage.attached(true)
    vi.advanceTimersByTime(120_000)
    usage.shown('a')
    expect(prefixed('dial_first_agent_').slice(2)).toEqual(['dial_first_agent_day_1m_to_3m_installations'])
    usage.attached(false)

    // A measurement under way survives a detach: the next day's clock runs from its first attach.
    vi.advanceTimersByTime(DAY_MS)
    usage.attached(true)
    usage.attached(false)
    vi.advanceTimersByTime(240_000)
    usage.attached(true)
    usage.shown('a')
    expect(prefixed('dial_first_agent_').slice(3)).toEqual(['dial_first_agent_day_3m_to_10m_installations'])
  })

  // A sleep stops the timers but not the clock; a clock set back reads as no time at all.
  it('an agent shown past the hour after a sleep is none_1h; a clock set back is under 1m', () => {
    const slept = rig()
    slept.usage.agentsPresent(true)
    slept.usage.attached(true)
    vi.setSystemTime(T0 + 2 * 3_600_000)
    slept.usage.shown('a')
    expect(slept.prefixed('dial_first_agent_')).toEqual([
      'dial_first_agent_first_none_1h_installations', 'dial_first_agent_day_none_1h_installations'])
    slept.usage.stop()

    vi.setSystemTime(T0)
    const back = rig()
    back.usage.agentsPresent(true)
    back.usage.attached(true)
    back.usage.waitOpened('k', 'a')
    vi.setSystemTime(T0 - 3 * 3_600_000)
    back.usage.shown('a')
    back.usage.waitEnded('k', 'answered')
    vi.advanceTimersByTime(10_000)
    expect(back.prefixed('dial_first_agent_')).toEqual([
      'dial_first_agent_first_under_1m_installations', 'dial_first_agent_day_under_1m_installations'])
    expect(back.prefixed('dial_wait_')).toEqual(['dial_wait_elsewhere_under_30s'])
  })

  it('a restart of the devices takes no second first connection of the day', () => {
    const file = fileSink()
    const before = rig(undefined, file)
    before.usage.agentsPresent(true)
    before.usage.attached(true)
    vi.advanceTimersByTime(30_000)
    before.usage.shown('a')
    before.usage.stop()
    const after = rig(undefined, file)
    after.usage.agentsPresent(true)
    after.usage.attached(true)
    vi.advanceTimersByTime(120_000)
    after.usage.shown('a')
    expect(after.prefixed('dial_first_agent_')).toEqual([
      'dial_first_agent_first_under_1m_installations', 'dial_first_agent_day_under_1m_installations'])
  })

  it('a restart before the first agent measures the first connection again', () => {
    const file = fileSink()
    const before = rig(undefined, file)
    before.usage.agentsPresent(true)
    before.usage.attached(true)
    vi.advanceTimersByTime(30_000)
    before.usage.stop()
    const after = rig(undefined, file)
    after.usage.agentsPresent(true)
    after.usage.attached(true)
    vi.advanceTimersByTime(120_000)
    after.usage.shown('a')
    expect(after.prefixed('dial_first_agent_')).toEqual(['dial_first_agent_first_1m_to_3m_installations'])
  })

  it('an agent shown before midnight whose place lands after it counts once on the new day', () => {
    const { usage, count, held } = rig()
    usage.attached(true)
    vi.advanceTimersByTime(DAY_MS - T0 % DAY_MS - 1)
    held.runs = []
    usage.shown('a')
    vi.advanceTimersByTime(2)
    for (const run of held.runs) run()
    held.runs = undefined
    usage.shown('a')
    expect(count('dial_host_tmux_agents')).toBe(1)
  })

  it('an agent shown on the Other page tells its account what is behind it', () => {
    const { usage, account } = rig({ a: { engine: 'claude', host: 'terminal', page: 'terminal', held: false, otherApp: 'ssh' } })
    usage.attached(true)
    usage.shown('a')
    expect(account.added.filter((line) => line.startsWith('a '))).toEqual(['a claude/other/ssh'])
  })

  it('an agent shown while its place is looked up counts at the page it lands on, once, by account too', () => {
    const { usage, prefixed, agents, held, account } = rig({ a: { ...tmuxClaude, host: 'terminal' } })
    usage.attached(true)
    held.runs = []
    usage.shown('a')
    usage.shown('a')
    expect([prefixed('dial_host_'), account.shown.size]).toEqual([[], 0])
    agents.a = { ...tmuxClaude, host: 'vscode' }
    for (const run of held.runs) run()
    expect(prefixed('dial_host_')).toEqual(['dial_host_vscode_installation_days', 'dial_host_vscode_agents'])
    expect(account.added.filter((line) => line.startsWith('a '))).toEqual(['a claude/vscode'])
  })

  it('engine and host of each agent shown, an agent once a day, at most 16', () => {
    const agents: Record<string, DialAgent> = {}
    for (let i = 0; i < DIAL_USAGE_AGENTS_MAX + 4; i++) agents[`a${i}`] = tmuxClaude
    const { usage, count } = rig(agents)
    usage.attached(true)
    usage.shown(null)
    expect(count('dial_engine_claude_installation_days')).toBe(0)
    for (const id of Object.keys(agents)) { usage.shown(id); usage.shown(id) }
    expect(count('dial_engine_claude_installation_days')).toBeGreaterThan(0)
    expect(count('dial_host_tmux_installation_days')).toBeGreaterThan(0)
    expect(count('dial_engine_claude_agents')).toBe(DIAL_USAGE_AGENTS_MAX)
    expect(count('dial_host_tmux_agents')).toBe(DIAL_USAGE_AGENTS_MAX)
    vi.advanceTimersByTime(DAY_MS)
    usage.shown('a0')
    usage.shown('a0')
    expect(count('dial_engine_claude_agents')).toBe(DIAL_USAGE_AGENTS_MAX + 1)
    expect(count('dial_host_tmux_agents')).toBe(DIAL_USAGE_AGENTS_MAX + 1)
  })

  it('an agent counted today is not described again at each move of the dial', () => {
    let described = 0
    const { usage } = rig({ get a() { described++; return tmuxClaude } })
    usage.attached(true)
    usage.shown('a')
    usage.shown('a')
    usage.shown('a')
    expect(described).toBe(1)
  })

  it('an unknown engine and host are other; terminal-app is terminal_app', () => {
    expect(dialEngine('claude')).toBe('claude')
    expect(dialEngine('a-new-engine')).toBe('other')
    expect(dialHost('tmux')).toBe('tmux')
    expect(dialHost('terminal-app')).toBe('terminal_app')
    expect(dialHost('terminal')).toBe('other')
    expect(dialHost('zed')).toBe('other')
    const { usage, count } = rig({ x: { engine: 'a-new-engine', host: 'terminal', page: 'terminal', held: false } })
    usage.attached(true)
    usage.shown('x')
    expect(count('dial_engine_other_agents')).toBe(1)
    expect(count('dial_host_other_agents')).toBe(1)
  })

  it('delivered within 10 s, else no_turn; at most 16 wait', () => {
    const { usage, count } = rig()
    usage.attached(true)
    usage.voiceEnded({ outcome: 'sent', agentId: 'a', since: Date.now(), spoken: Date.now() })
    expect(count('dial_voice_installation_days')).toBe(1)
    expect(count('dial_voice_host_tmux_installation_days')).toBe(1)
    vi.advanceTimersByTime(9_999)
    usage.turnStarted('a')
    expect(count('dial_voice_delivered')).toBe(1)
    expect(count('dial_voice_host_tmux_delivered')).toBe(1)

    usage.voiceEnded({ outcome: 'sent', agentId: 'a', since: Date.now(), spoken: Date.now() })
    vi.advanceTimersByTime(10_000)
    usage.turnStarted('a')
    expect(count('dial_voice_delivered')).toBe(1)
    expect(count('dial_voice_failed')).toBe(1)
    expect(count('dial_voice_failed_no_turn')).toBe(1)
    expect(count('dial_voice_host_tmux_failed')).toBe(1)

    // The voices below begin after that turn started, so it is none of theirs.
    vi.advanceTimersByTime(1)
    for (let i = 0; i < 16; i++) usage.voiceEnded({ outcome: 'sent', agentId: 'a', since: Date.now(), spoken: Date.now() })
    expect(count('dial_voice_failed_no_turn')).toBe(1)
    usage.voiceEnded({ outcome: 'sent', agentId: 'a', since: Date.now(), spoken: Date.now() })
    expect(count('dial_voice_failed_no_turn')).toBe(2)
    usage.turnStarted('a')
    expect(count('dial_voice_delivered')).toBe(2)

    // A stop drops what waits uncounted.
    usage.stop()
    vi.advanceTimersByTime(10_000)
    expect(count('dial_voice_failed_no_turn')).toBe(2)
  })

  // A working agent holds typed words until its turn ends (Claude Code) or takes them into the running turn (Codex 0.106+):
  // no turn starts within 10 s, though the words reached it.
  it('sent to a working agent with no turn in 10 s is queued; to an idle one, no_turn; a turn in 10 s, delivered', () => {
    const { usage, count, working } = rig()
    usage.attached(true)
    working.add('a')
    usage.voiceEnded({ outcome: 'sent', agentId: 'a', since: Date.now(), spoken: Date.now() })
    // Read at the send: the agent idle by the time the 10 s run out was still working when the words went in.
    working.delete('a')
    vi.advanceTimersByTime(10_000)
    expect(count('dial_voice_queued')).toBe(1)
    expect(count('dial_voice_host_tmux_queued')).toBe(1)
    expect(count('dial_voice_failed')).toBe(0)
    expect(count('dial_voice_failed_no_turn')).toBe(0)

    usage.voiceEnded({ outcome: 'sent', agentId: 'b', since: Date.now(), spoken: Date.now() })
    vi.advanceTimersByTime(10_000)
    expect(count('dial_voice_failed_no_turn')).toBe(1)
    expect(count('dial_voice_host_orca_failed')).toBe(1)
    expect(count('dial_voice_queued')).toBe(1)

    working.add('a')
    usage.voiceEnded({ outcome: 'sent', agentId: 'a', since: Date.now(), spoken: Date.now() })
    vi.advanceTimersByTime(9_999)
    usage.turnStarted('a')
    expect(count('dial_voice_delivered')).toBe(1)
    vi.advanceTimersByTime(10_000)
    expect(count('dial_voice_queued')).toBe(1)
  })

  // Codex looks at its queue every 10 s (codex-rs ext/queue service.rs), and tells its turn's start by hooks of up to 5 s each.
  it('words Codex\'s queue took have 20 s for their turn; no other words have more than 10 s', () => {
    const { usage, count } = rig()
    usage.attached(true)
    const sent = (late?: true) => usage.voiceEnded({ outcome: 'sent', agentId: 'a', since: Date.now(), spoken: Date.now(), late })
    sent(true)
    vi.advanceTimersByTime(19_999)
    expect(count('dial_voice_failed_no_turn')).toBe(0)
    usage.turnStarted('a')
    expect(count('dial_voice_delivered')).toBe(1)

    vi.advanceTimersByTime(1)
    sent(true)
    vi.advanceTimersByTime(20_000)
    expect(count('dial_voice_failed_no_turn')).toBe(1)

    sent()
    vi.advanceTimersByTime(10_000)
    expect(count('dial_voice_failed_no_turn')).toBe(2)
    expect(count('dial_voice_delivered')).toBe(1)
  })

  it.each([[true, 1], [undefined, 0]] as const)('a draft\'s words answer a ring at their turn 15 s later only by Codex\'s queue (late: %s)', (late, dial) => {
    const { usage, added } = rig()
    usage.attached(true)
    usage.waitOpened('k', 'a')
    usage.voiceEnded({ outcome: 'draft_sent', agentId: 'a', since: Date.now(), late })
    vi.advanceTimersByTime(15_000)
    usage.turnStarted('a')
    usage.waitEnded('k', 'answered')
    vi.advanceTimersByTime(10_000)
    expect(added.filter(m => m.startsWith('dial_wait_dial_'))).toHaveLength(dial)
  })

  // `codex queue` exits only after an idle Codex started the queued turn: its start comes before the sent end is told.
  it('a turn that starts while the words are on their way is delivered; one that started before them is not', () => {
    const { usage, count, working } = rig()
    usage.attached(true)
    usage.turnStarted('a')
    vi.advanceTimersByTime(1)
    const since = Date.now()
    vi.advanceTimersByTime(500)
    // A newer start replaces the older.
    usage.turnStarted('a')
    // By the sent end the agent works on these very words.
    working.add('a')
    vi.advanceTimersByTime(500)
    usage.voiceEnded({ outcome: 'sent', agentId: 'a', since, spoken: since })
    expect(count('dial_voice_delivered')).toBe(1)
    expect(count('dial_voice_host_tmux_delivered')).toBe(1)
    vi.advanceTimersByTime(10_000)
    expect(count('dial_voice_queued')).toBe(0)
    expect(count('dial_voice_failed_no_turn')).toBe(0)

    // That start is spent: another voice begun as early waits, and reads queued as before.
    usage.voiceEnded({ outcome: 'sent', agentId: 'a', since, spoken: since })
    vi.advanceTimersByTime(10_000)
    expect(count('dial_voice_queued')).toBe(1)
    expect(count('dial_voice_delivered')).toBe(1)

    usage.turnStarted('b')
    vi.advanceTimersByTime(1)
    usage.voiceEnded({ outcome: 'sent', agentId: 'b', since: Date.now(), spoken: Date.now() })
    vi.advanceTimersByTime(10_000)
    expect(count('dial_voice_failed_no_turn')).toBe(1)
    expect(count('dial_voice_delivered')).toBe(1)
  })

  // The window's send begins before a person picks the agent, up to a minute: a turn more than 10 s before the words
  // went in is another input's.
  it('a turn that started more than 10 s before the sent end is not the voice\'s', () => {
    const { usage, count } = rig()
    usage.attached(true)
    const since = Date.now()
    vi.advanceTimersByTime(20_000)
    usage.turnStarted('a')
    vi.advanceTimersByTime(10_000)
    usage.voiceEnded({ outcome: 'sent', agentId: 'a', since, spoken: since })
    expect(count('dial_voice_delivered')).toBe(0)
    vi.advanceTimersByTime(10_000)
    expect(count('dial_voice_failed_no_turn')).toBe(1)

    const bSince = Date.now()
    usage.turnStarted('b')
    vi.advanceTimersByTime(9_999)
    usage.voiceEnded({ outcome: 'sent', agentId: 'b', since: bSince, spoken: bSince })
    expect(count('dial_voice_delivered')).toBe(1)
  })

  it('a voice delivered as it was sent is interrupted within 10 s of its turn\'s start, and redirected', () => {
    const { usage, count } = rig()
    usage.attached(true)
    const since = Date.now()
    usage.turnStarted('a')
    vi.advanceTimersByTime(5_000)
    usage.voiceEnded({ outcome: 'sent', agentId: 'a', since, spoken: since })
    vi.advanceTimersByTime(4_999)
    usage.turnAborted('a')
    expect(count('dial_voice_interrupted_10s')).toBe(1)
    expect(count('dial_voice_host_tmux_interrupted_10s')).toBe(1)

    const bSince = Date.now()
    usage.turnStarted('b')
    vi.advanceTimersByTime(5_000)
    usage.voiceEnded({ outcome: 'sent', agentId: 'b', since: bSince, spoken: bSince })
    expect(count('dial_voice_redirected_30s')).toBe(1)
    expect(count('dial_voice_host_tmux_redirected_30s')).toBe(1)
    // 10 s from its turn's start, though 5 s from its sent end.
    vi.advanceTimersByTime(5_000)
    usage.turnAborted('b')
    expect(count('dial_voice_interrupted_10s')).toBe(1)
  })

  it('at most 16 turns no voice waited for are kept, the oldest dropped first; a stop drops them', () => {
    const ids = Array.from({ length: 17 }, (_, i) => `d${i}`)
    const { usage, count } = rig(Object.fromEntries(ids.map(id => [id, tmuxClaude])))
    usage.attached(true)
    const since = Date.now()
    for (const id of ids) usage.turnStarted(id)
    usage.voiceEnded({ outcome: 'sent', agentId: 'd0', since, spoken: since })
    expect(count('dial_voice_delivered')).toBe(0)
    usage.voiceEnded({ outcome: 'sent', agentId: 'd1', since, spoken: since })
    expect(count('dial_voice_delivered')).toBe(1)
    usage.stop()
    usage.attached(true)
    usage.voiceEnded({ outcome: 'sent', agentId: 'd2', since, spoken: since })
    expect(count('dial_voice_delivered')).toBe(1)
  })

  it('the oldest of 16 waiting, ended by a 17th, is queued if its agent was working', () => {
    const { usage, count, working } = rig()
    usage.attached(true)
    working.add('a')
    usage.voiceEnded({ outcome: 'sent', agentId: 'a', since: Date.now(), spoken: Date.now() })
    working.delete('a')
    for (let i = 0; i < 16; i++) usage.voiceEnded({ outcome: 'sent', agentId: 'b', since: Date.now(), spoken: Date.now() })
    expect(count('dial_voice_queued')).toBe(1)
    expect(count('dial_voice_failed_no_turn')).toBe(0)
  })

  describe('words the core says the end of (#6372)', () => {
    const sent = (over: object = {}) => ({ outcome: 'sent' as const, agentId: 'a', since: Date.now(), spoken: Date.now(), seconds: 1, ...over })
    const ends = (added: string[]) => added.filter(m => /^dial_voice_(delivered|queued|failed_\w+)$/.test(m))
    const lengths = (added: string[]) => added.filter(m => m === 'pro voice_short').length

    it('another input\'s turn, started while the core still holds the words, is not theirs', () => {
      const { usage, added } = rig()
      usage.attached(true)
      const hear = usage.wordsGiven('a')
      usage.voiceEnded(sent())
      vi.advanceTimersByTime(5_000)
      usage.turnStarted('a', true)
      vi.advanceTimersByTime(60_000)
      expect(ends(added)).toEqual([])
      hear('typed')
      hear('started')
      expect(ends(added)).toEqual(['dial_voice_delivered'])
    })

    it.each([['the core\'s word first', true], ['the turn\'s card first', false]])('one turn told twice is one delivery, its interrupt still counted: %s', (_order, coreFirst) => {
      const { usage, added, count } = rig()
      usage.attached(true)
      const hear = usage.wordsGiven('a')
      usage.voiceEnded(sent())
      hear('typed')
      if (coreFirst) { hear('started'); usage.turnStarted('a') } else { usage.turnStarted('a'); hear('started') }
      expect(ends(added)).toEqual(['dial_voice_delivered'])
      vi.advanceTimersByTime(3_000)
      usage.turnAborted('a')
      expect(count('dial_voice_interrupted_10s')).toBe(1)
      // The next start is another turn's, and no voice's.
      const since = Date.now()
      usage.turnStarted('a')
      usage.voiceEnded(sent({ since }))
      expect(count('dial_voice_delivered')).toBe(2)
    })

    // A turn that starts as the core still writes: its card goes to the devices at once, and the core tells what became of the
    // words once its write is over, not knowing where the turn's prompt reads otherwise than they do.
    it.each(['started', 'unknown'] as const)('a turn whose card came before the core said the words were typed is theirs, once it says %s', (end) => {
      const { usage, added, account, count } = rig()
      usage.attached(true)
      const hear = usage.wordsGiven('a')
      usage.voiceEnded(sent())
      vi.advanceTimersByTime(50)
      usage.turnStarted('a')
      vi.advanceTimersByTime(50)
      hear('typed')
      vi.advanceTimersByTime(50)
      hear(end)
      expect(ends(added)).toEqual(['dial_voice_delivered'])
      expect(lengths(account.added)).toBe(1)
      // No card of that turn is due any more: the next voice's is its own.
      const next = usage.wordsGiven('a')
      usage.voiceEnded(sent())
      next('typed')
      usage.turnStarted('a')
      next('unknown')
      vi.advanceTimersByTime(60_000)
      expect(ends(added)).toEqual(['dial_voice_delivered', 'dial_voice_delivered'])
      expect(count('dial_voice_failed_no_turn')).toBe(0)
    })

    it.each(['before', 'after'] as const)('held behind another input\'s turn, then started: counted once, and a voice handed over %s its own card keeps its own turn', (handed) => {
      const { usage, added } = rig()
      usage.attached(true)
      const hear = usage.wordsGiven('a')
      usage.voiceEnded(sent())
      vi.advanceTimersByTime(50)
      usage.turnStarted('a', true)
      vi.advanceTimersByTime(50)
      hear('typed')
      hear('started')
      const second = () => { const words = usage.wordsGiven('a'); usage.voiceEnded(sent()); return words }
      let next = handed === 'before' ? second() : undefined
      vi.advanceTimersByTime(50)
      usage.turnStarted('a')
      expect(ends(added)).toEqual(['dial_voice_delivered'])
      vi.advanceTimersByTime(50)
      next ??= second()
      next('typed')
      expect(ends(added)).toEqual(['dial_voice_delivered'])
      usage.turnStarted('a')
      next('started')
      vi.advanceTimersByTime(60_000)
      expect(ends(added)).toEqual(['dial_voice_delivered', 'dial_voice_delivered'])
    })

    it('what the core said before the send returned is the voice\'s', () => {
      const { usage, added } = rig()
      usage.attached(true)
      const since = Date.now()
      const hear = usage.wordsGiven('a')
      vi.advanceTimersByTime(500)
      hear('typed')
      hear('started')
      usage.turnStarted('a')
      usage.voiceEnded(sent({ since }))
      expect(ends(added)).toEqual(['dial_voice_delivered'])
      vi.advanceTimersByTime(60_000)
      expect(ends(added)).toEqual(['dial_voice_delivered'])
    })

    it('words sent before the voice, by a press, are not its own', () => {
      const { usage, added } = rig()
      usage.attached(true)
      const press = usage.wordsGiven('a')
      vi.advanceTimersByTime(1)
      const hear = usage.wordsGiven('a')
      usage.voiceEnded(sent())
      press('refused')
      expect(ends(added)).toEqual([])
      hear('queued')
      expect(ends(added)).toEqual(['dial_voice_queued'])
    })

    // Pi writes its first turn once it is answered, after the core gave the words up; a turn of a prompt read otherwise too.
    it('a turn that starts within 10 s of the core not knowing is theirs; with none, no_turn', () => {
      const { usage, added, working } = rig()
      usage.attached(true)
      let hear = usage.wordsGiven('a')
      usage.voiceEnded(sent())
      vi.advanceTimersByTime(7_800)
      hear('unknown')
      vi.advanceTimersByTime(9_999)
      usage.turnStarted('a')
      expect(ends(added)).toEqual(['dial_voice_delivered'])
      vi.advanceTimersByTime(1)
      // At work as they went, and still the core's word: it knows a turn they were typed into.
      working.add('a')
      hear = usage.wordsGiven('a')
      usage.voiceEnded(sent())
      hear('unknown')
      vi.advanceTimersByTime(10_000)
      expect(ends(added)).toEqual(['dial_voice_delivered', 'dial_voice_failed_no_turn'])
    })

    it('held behind the turn under way, they answer its notice\'s wait there and then, as any queued words', () => {
      const { usage, added, working, prefixed } = rig()
      usage.attached(true)
      working.add('a')
      usage.waitOpened('k', 'a', true)
      usage.wordsGiven('a')
      usage.voiceEnded(sent())
      vi.advanceTimersByTime(60_000)
      usage.waitEnded('k', 'answered')
      vi.advanceTimersByTime(11_000)
      expect(prefixed('dial_wait_')).toEqual(['dial_wait_dial_30s_to_2m'])
      expect(ends(added)).toEqual([])
    })

    // The window delivers what it routes, up to a minute after the voice's send began, and gives the core nothing here.
    it('a voice the window delivered takes no other press\'s words, and has its 10 s', () => {
      const { usage, added } = rig()
      usage.attached(true)
      const since = Date.now()
      vi.advanceTimersByTime(2_000)
      const press = usage.wordsGiven('a')
      vi.advanceTimersByTime(2_000)
      usage.voiceEnded(sent({ since }))
      press('refused')
      expect(ends(added)).toEqual([])
      usage.turnStarted('a')
      expect(ends(added)).toEqual(['dial_voice_delivered'])
    })

    it('a 17th voice waiting ends the first, whatever the core says of it after', () => {
      const { usage, added } = rig()
      usage.attached(true)
      const hears = Array.from({ length: 17 }, () => {
        const hear = usage.wordsGiven('a')
        usage.voiceEnded(sent())
        return hear
      })
      expect(ends(added)).toEqual(['dial_voice_failed_no_turn'])
      hears[0]('started')
      expect(ends(added)).toEqual(['dial_voice_failed_no_turn'])
      hears[16]('queued')
      expect(ends(added)).toEqual(['dial_voice_failed_no_turn', 'dial_voice_queued'])
    })

    it('unanswered as the UTC day ends, they are counted once, as and when the core answers', () => {
      const { usage, added } = rig()
      usage.attached(true)
      vi.advanceTimersByTime(DAY_MS - Date.now() % DAY_MS - 1_000)
      const hear = usage.wordsGiven('a')
      usage.voiceEnded(sent())
      hear('typed')
      vi.advanceTimersByTime(60_000)
      expect(ends(added)).toEqual([])
      hear('started')
      hear('unknown')
      vi.advanceTimersByTime(60_000)
      expect(ends(added)).toEqual(['dial_voice_delivered'])
    })

    it('unanswered as the devices stop, they are counted as nothing, whatever comes after', () => {
      const { usage, added } = rig()
      usage.attached(true)
      const hear = usage.wordsGiven('a')
      usage.voiceEnded(sent())
      usage.stop()
      hear('refused')
      vi.advanceTimersByTime(60_000)
      expect(ends(added)).toEqual([])
    })

    // The daily review takes the lengths for the sum of delivered, queued and no_turn (backend dailyAccountReview.ts).
    it('its length is counted with its end, and not of a refused one', () => {
      const { usage, account } = rig()
      usage.attached(true)
      for (const [fate, lengthsNow] of [['refused', 0], ['queued', 1], ['started', 2]] as const) {
        const hear = usage.wordsGiven('a')
        usage.voiceEnded(sent())
        hear(fate)
        expect(lengths(account.added)).toBe(lengthsNow)
        vi.advanceTimersByTime(1)
      }
      const hear = usage.wordsGiven('a')
      usage.voiceEnded(sent())
      hear('unknown')
      vi.advanceTimersByTime(10_000)
      expect(lengths(account.added)).toBe(3)
    })
  })

  it('refused to a held agent is held', () => {
    const { usage, count } = rig({ a: tmuxClaude, h: { ...orcaCodex, held: true } })
    usage.attached(true)
    usage.voiceEnded({ outcome: 'failed', code: 'refused', agentId: 'h' })
    expect(count('dial_voice_held')).toBe(1)
    expect(count('dial_voice_host_orca_held')).toBe(1)
    expect(count('dial_voice_failed_refused')).toBe(0)
    usage.voiceEnded({ outcome: 'failed', code: 'refused', agentId: 'a' })
    expect(count('dial_voice_held')).toBe(1)
    expect(count('dial_voice_failed_refused')).toBe(1)
    expect(count('dial_voice_host_tmux_failed')).toBe(1)
  })

  it('cancelled, failed by code, other', () => {
    const { usage, count, prefixed } = rig()
    usage.attached(true)
    usage.voiceEnded({ outcome: 'cancelled', agentId: 'a' })
    usage.voiceEnded({ outcome: 'cancelled' })
    expect(count('dial_voice_cancelled')).toBe(2)
    expect(count('dial_voice_host_tmux_cancelled')).toBe(1)
    usage.voiceEnded({ outcome: 'failed', code: 'too_short' })
    expect(count('dial_voice_failed')).toBe(1)
    expect(count('dial_voice_failed_too_short')).toBe(1)
    expect(count('dial_voice_installation_days')).toBe(3)
    const before = prefixed('dial_voice_').length
    usage.voiceEnded({ outcome: 'other' })
    expect(prefixed('dial_voice_')).toHaveLength(before)
    expect(count('dial_used_installation_days')).toBe(4)
  })

  it('redirected within 30 s on the first voice\'s host', () => {
    const { usage, count } = rig()
    usage.attached(true)
    usage.voiceEnded({ outcome: 'sent', agentId: 'a', since: Date.now(), spoken: Date.now() })
    vi.advanceTimersByTime(29_999)
    usage.voiceEnded({ outcome: 'sent', agentId: 'b', since: Date.now(), spoken: Date.now() })
    expect(count('dial_voice_redirected_30s')).toBe(1)
    expect(count('dial_voice_host_tmux_redirected_30s')).toBe(1)
    expect(count('dial_voice_host_orca_redirected_30s')).toBe(0)
    vi.advanceTimersByTime(1_000)
    usage.voiceEnded({ outcome: 'sent', agentId: 'b', since: Date.now(), spoken: Date.now() })
    vi.advanceTimersByTime(30_000)
    usage.voiceEnded({ outcome: 'sent', agentId: 'a', since: Date.now(), spoken: Date.now() })
    expect(count('dial_voice_redirected_30s')).toBe(1)
  })

  // A card's words have one recipient, the agent that rang it, and answer that card alone: answering two pages one after the
  // other says nothing of the first's words, nor of what else either agent waits on.
  describe('a Voice on a card', () => {
    const at = (agentId: string, card = true) =>
      ({ outcome: 'sent', agentId, since: Date.now(), spoken: Date.now(), ...(card && { card: true as const }) }) as const
    const draftOf = (agentId: string) => ({ outcome: 'draft_sent', agentId, since: Date.now(), card: true }) as const

    it.each<[string, (agentId: string) => Parameters<DialUsage['voiceEnded']>[0], boolean, (usage: DialUsage) => void]>([
      ['starts its turn', (id) => at(id), false, (usage) => usage.turnStarted('a', true)],
      ['waits behind the turn under way', (id) => at(id), true, () => {}],
      ['is a draft\'s Send, which starts its turn', draftOf, false, (usage) => usage.turnStarted('a', true)],
      ['is a draft\'s Send behind the turn under way', draftOf, true, () => {}],
    ])('that %s leaves its agent\'s other waits to be counted where they are answered', (_, end, busy, then) => {
      const { usage, prefixed, working } = rig()
      usage.attached(true)
      if (busy) working.add('a')
      for (const key of ['W1', 'W2']) usage.waitOpened(key, 'a', true)
      usage.waitOpened('prompt', 'a')
      vi.advanceTimersByTime(1_000)
      usage.answeredOnDial('W2')
      usage.waitEnded('W2', 'answered')
      usage.voiceEnded(end('a'))
      then(usage)
      vi.advanceTimersByTime(11_000)
      expect(prefixed('dial_wait_')).toEqual(['dial_wait_dial_under_30s'])
      // Answered at the keyboard, later.
      vi.advanceTimersByTime(60_000)
      for (const key of ['W1', 'prompt']) usage.waitEnded(key, 'answered')
      vi.advanceTimersByTime(11_000)
      expect(prefixed('dial_wait_')).toEqual(['dial_wait_dial_under_30s', 'dial_wait_elsewhere_30s_to_2m', 'dial_wait_elsewhere_30s_to_2m'])
    })

    it('takes no wait of its agent that was answered elsewhere while its words were on their way', () => {
      const { usage, prefixed } = rig()
      usage.attached(true)
      usage.waitOpened('W1', 'a')
      const end = at('a')
      vi.advanceTimersByTime(100)
      usage.waitEnded('W1', 'answered')
      usage.voiceEnded(end)
      usage.turnStarted('a', true)
      vi.advanceTimersByTime(11_000)
      expect(prefixed('dial_wait_')).toEqual(['dial_wait_elsewhere_under_30s'])
    })

    it('is no redirect of another\'s words, nor are the next words one of its', () => {
      for (const [first, second] of [[true, true], [true, false], [false, true]]) {
        const { usage, prefixed } = rig()
        usage.attached(true)
        usage.voiceEnded(at('a', first))
        vi.advanceTimersByTime(10_000)
        usage.voiceEnded(at('b', second))
        expect(prefixed('dial_voice_redirected'), `${first} ${second}`).toEqual([])
        expect(prefixed('dial_voice_host_').filter((name) => name.includes('redirected'))).toEqual([])
      }
    })

    it('between two plain ones changes nothing of theirs', () => {
      const { usage, count } = rig()
      usage.attached(true)
      usage.voiceEnded(at('a', false))
      vi.advanceTimersByTime(10_000)
      usage.voiceEnded(at('a'))
      vi.advanceTimersByTime(10_000)
      usage.voiceEnded(at('b', false))
      expect(count('dial_voice_redirected_30s')).toBe(1)
      expect(count('dial_voice_host_tmux_redirected_30s')).toBe(1)
    })

    it('counts its own outcome, as a plain one does', () => {
      const run = (card: boolean) => {
        const { usage, prefixed, working } = rig()
        usage.attached(true)
        usage.voiceEnded(at('a', card))
        usage.turnStarted('a', true)
        usage.turnAborted('a')
        usage.voiceEnded(at('a', card))
        working.add('a')
        usage.voiceEnded(at('a', card))
        vi.advanceTimersByTime(11_000)
        return [...prefixed('dial_voice_'), ...prefixed('dial_used_')]
      }
      expect(run(true)).toEqual(run(false))
      expect(run(true)).toContain('dial_voice_queued')
    })
  })

  it('interrupted within 10 s of a delivered turn', () => {
    const { usage, count } = rig()
    usage.attached(true)
    usage.voiceEnded({ outcome: 'sent', agentId: 'a', since: Date.now(), spoken: Date.now() })
    usage.turnStarted('a')
    vi.advanceTimersByTime(9_999)
    usage.turnAborted('a')
    expect(count('dial_voice_interrupted_10s')).toBe(1)
    expect(count('dial_voice_host_tmux_interrupted_10s')).toBe(1)
    usage.voiceEnded({ outcome: 'sent', agentId: 'a', since: Date.now(), spoken: Date.now() })
    usage.turnStarted('a')
    vi.advanceTimersByTime(10_000)
    usage.turnAborted('a')
    usage.turnStarted('b')
    usage.turnAborted('b')
    expect(count('dial_voice_interrupted_10s')).toBe(1)
  })

  it('at most 16 delivered turns are kept, the oldest dropped first', () => {
    const ids = Array.from({ length: 17 }, (_, i) => `d${i}`)
    const { usage, count } = rig(Object.fromEntries(ids.map(id => [id, tmuxClaude])))
    usage.attached(true)
    for (const id of ids) {
      usage.voiceEnded({ outcome: 'sent', agentId: id, since: Date.now(), spoken: Date.now() })
      usage.turnStarted(id)
    }
    usage.turnAborted('d0')
    expect(count('dial_voice_interrupted_10s')).toBe(0)
    usage.turnAborted('d1')
    expect(count('dial_voice_interrupted_10s')).toBe(1)
  })

  it('a turn no voice started, stopped, is no voice interrupted', () => {
    const { usage, count } = rig()
    usage.attached(true)
    usage.voiceEnded({ outcome: 'sent', agentId: 'a', since: Date.now(), spoken: Date.now() })
    usage.turnStarted('a')
    vi.advanceTimersByTime(2_000)
    usage.turnStarted('a')
    vi.advanceTimersByTime(3_000)
    usage.turnAborted('a')
    expect(count('dial_voice_interrupted_10s')).toBe(0)
  })

  it('opened ok and failed by code, by host', () => {
    const { usage, count } = rig()
    usage.attached(true)
    usage.opened('a', { outcome: 'ok' })
    expect(count('dial_open_installation_days')).toBe(1)
    expect(count('dial_open_ok')).toBe(1)
    expect(count('dial_open_host_tmux_installation_days')).toBe(1)
    expect(count('dial_open_host_tmux_ok')).toBe(1)
    usage.opened('b', { outcome: 'failed', code: 'desktop_not_started' })
    expect(count('dial_open_failed')).toBe(1)
    expect(count('dial_open_failed_desktop_not_started')).toBe(1)
    expect(count('dial_open_host_orca_installation_days')).toBe(1)
    expect(count('dial_open_host_orca_failed')).toBe(1)
    expect(count('dial_used_installation_days')).toBe(2)
  })

  it('a hooked agent once a day at its state, Other by app, only while attached', () => {
    const { usage, count, prefixed } = rig()
    const placed: HookedAgent = { ...tmuxClaude, listed: true }
    usage.hooked('p', placed)
    expect(prefixed('dial_hooked_')).toEqual([])
    usage.attached(true)
    usage.hooked('p', placed)
    usage.hooked('p', { ...placed, listed: false })
    expect(count('dial_hooked_claude_installation_days')).toBeGreaterThan(0)
    expect(count('dial_hooked_claude_placed')).toBe(1)
    expect(count('dial_hooked_claude_not_shown')).toBe(0)
    usage.hooked('n', { ...placed, listed: false })
    usage.hooked('h', { ...placed, held: true })
    expect(count('dial_hooked_claude_not_shown')).toBe(1)
    expect(count('dial_hooked_claude_held')).toBe(1)
    usage.hooked('z', { engine: 'codex', host: 'terminal', page: 'terminal', held: false, listed: true, otherApp: 'zed' })
    usage.hooked('u', { engine: 'codex', host: 'terminal', page: 'terminal', held: false, listed: true })
    expect(count('dial_hooked_codex_other')).toBe(2)
    expect(count('dial_other_app_zed_installation_days')).toBe(1)
    expect(count('dial_other_app_zed_agents')).toBe(1)
    expect(count('dial_other_app_unknown_agents')).toBe(1)
    vi.advanceTimersByTime(DAY_MS)
    usage.hooked('p', placed)
    expect(count('dial_hooked_claude_placed')).toBe(2)
  })

  it('hooked agents by state and by app, at most 16 a name a day', () => {
    const { usage, count } = rig()
    usage.attached(true)
    for (let i = 0; i < DIAL_USAGE_AGENTS_MAX + 4; i++) {
      usage.hooked(`p${i}`, { ...tmuxClaude, listed: true })
      usage.hooked(`z${i}`, { engine: 'codex', host: 'terminal', page: 'terminal', held: false, listed: true, otherApp: 'zed' })
    }
    expect(count('dial_hooked_claude_placed')).toBe(DIAL_USAGE_AGENTS_MAX)
    expect(count('dial_hooked_codex_other')).toBe(DIAL_USAGE_AGENTS_MAX)
    expect(count('dial_other_app_zed_agents')).toBe(DIAL_USAGE_AGENTS_MAX)
  })

  it('past 256 agents hooked a day, the day\'s later ones are not looked at', () => {
    const { usage, count } = rig()
    usage.attached(true)
    for (let i = 0; i < 260; i++) usage.hooked(`h${i}`, { ...tmuxClaude, listed: true })
    expect(count('dial_hooked_claude_installation_days')).toBe(256)
    vi.advanceTimersByTime(DAY_MS)
    usage.hooked('h259', { ...tmuxClaude, listed: true })
    expect(count('dial_hooked_claude_installation_days')).toBe(257)
  })

  it('wait buckets at 29 999, 30 000, 120 000, 600 000 ms', () => {
    const { usage, prefixed } = rig()
    usage.attached(true)
    for (const elapsed of [29_999, 30_000, 120_000, 600_000]) {
      usage.waitOpened('k', 'a')
      vi.advanceTimersByTime(elapsed)
      usage.waitEnded('k', 'answered')
    }
    vi.advanceTimersByTime(10_000)
    expect(prefixed('dial_wait_')).toEqual(['dial_wait_elsewhere_under_30s', 'dial_wait_elsewhere_30s_to_2m',
      'dial_wait_elsewhere_2m_to_10m', 'dial_wait_elsewhere_over_10m'])
  })

  it('answered on the dial or after a tap is dial, else elsewhere; gone is none', () => {
    const { usage, prefixed } = rig()
    usage.waitOpened('before', 'a')
    usage.waitEnded('before', 'answered')
    expect(prefixed('dial_wait_')).toEqual([])
    usage.attached(true)
    usage.tapped('a')
    usage.waitOpened('k1', 'a')
    usage.waitEnded('k1', 'answered')
    vi.advanceTimersByTime(10_000)
    usage.waitOpened('k2', 'a')
    usage.answeredOnDial('k2')
    usage.waitEnded('k2', 'answered')
    usage.waitOpened('k3', 'a')
    usage.waitOpened('k4', 'b')
    usage.tapped('a')
    usage.waitEnded('k3', 'answered')
    usage.waitEnded('k4', 'answered')
    vi.advanceTimersByTime(10_000)
    usage.waitOpened('k5', 'a')
    usage.waitEnded('k5', 'gone')
    usage.waitEnded('k5', 'gone')
    expect(prefixed('dial_wait_')).toEqual(['dial_wait_elsewhere_under_30s', 'dial_wait_dial_under_30s',
      'dial_wait_dial_under_30s', 'dial_wait_elsewhere_under_30s', 'dial_wait_none'])

    // At most the desk's forty and 64 more open at once.
    const most = NOTICES_PENDING_MAX + 64
    for (let i = 0; i <= most; i++) usage.waitOpened(`m${i}`, 'a')
    for (let i = 0; i <= most; i++) usage.waitEnded(`m${i}`, 'gone')
    expect(prefixed('dial_wait_none')).toHaveLength(1 + most)
  })

  // A card found under another agent's id, as its agent left and its session came back (cable/notices.ts `moved`).
  it('a wait moved to another agent is answered by a tap on that agent, no longer by one on its first', () => {
    const { usage, prefixed } = rig()
    usage.attached(true)
    usage.waitOpened('k1', 'a', true)
    usage.waitOpened('k2', 'a', true)
    usage.waitMoved('k1', 'b')
    usage.waitMoved('none open', 'b')
    usage.tapped('a')
    usage.waitEnded('k1', 'answered')
    usage.waitEnded('k2', 'answered')
    vi.advanceTimersByTime(10_000)
    usage.waitOpened('k3', 'a', true)
    usage.waitMoved('k3', 'b')
    usage.tapped('b')
    usage.waitEnded('k3', 'answered')
    expect(prefixed('dial_wait_')).toEqual(['dial_wait_dial_under_30s', 'dial_wait_elsewhere_under_30s', 'dial_wait_dial_under_30s'])
  })

  it('past the desk\'s forty and 64 more open waits the oldest is dropped, said once', () => {
    const { usage, prefixed, logs } = rig()
    usage.attached(true)
    const opened = NOTICES_PENDING_MAX + 66
    for (let i = 0; i < opened; i++) usage.waitOpened(`m${i}`, 'a')
    usage.waitEnded('m0', 'answered')
    usage.waitEnded('m1', 'answered')
    expect(prefixed('dial_wait_')).toEqual([])
    usage.waitEnded('m2', 'answered')
    usage.waitEnded(`m${opened - 1}`, 'answered')
    vi.advanceTimersByTime(10_000)
    expect(prefixed('dial_wait_')).toEqual(['dial_wait_elsewhere_under_30s', 'dial_wait_elsewhere_under_30s'])
    expect(logs).toEqual(['[device] usage · wait dropped · over 104 open'])
  })

  // Each open waiting or plain card is a wait of its own, up to the desk's forty, and one can stay open for hours: the
  // prompts and pane questions that come beside them still have their 64.
  it('the desk\'s forty card waits leave room for 64 others', () => {
    const { usage, prefixed, logs } = rig()
    usage.attached(true)
    for (let i = 0; i < NOTICES_PENDING_MAX; i++) usage.waitOpened(`notice:${i}`, 'a', true)
    for (let i = 0; i < 64; i++) usage.waitOpened(`q${i}`, 'a')
    usage.waitEnded('notice:0', 'answered')
    usage.waitEnded('q0', 'answered')
    vi.advanceTimersByTime(10_000)
    expect(prefixed('dial_wait_')).toEqual(['dial_wait_elsewhere_under_30s', 'dial_wait_elsewhere_under_30s'])
    expect(logs).toEqual([])
  })

  it('a detach drops open waits', () => {
    const { usage, prefixed } = rig()
    usage.attached(true)
    usage.attached(true)
    usage.waitOpened('k', 'a')
    usage.attached(false)
    usage.waitEnded('k', 'answered')
    vi.advanceTimersByTime(10_000)
    expect(prefixed('dial_wait_')).toEqual(['dial_wait_elsewhere_under_30s'])
    usage.waitOpened('k', 'a')
    usage.attached(false)
    usage.waitEnded('k', 'answered')
    vi.advanceTimersByTime(10_000)
    expect(prefixed('dial_wait_')).toHaveLength(1)
  })

  it('every name it adds is in DIAL_FILE_METRICS', () => {
    const { usage, added, away } = rig({
      a: tmuxClaude, b: orcaCodex,
      'secret-agent-id': { engine: 'unheard', host: 'some-new-host', page: 'terminal', held: true },
    })
    for (const id of ['a', 'b', 'secret-agent-id', 'missing']) away.add(id)
    usage.agentsPresent(true)
    usage.attached(true)
    usage.used()
    for (const id of ['a', 'b', 'secret-agent-id', 'missing']) {
      usage.shown(id)
      usage.voiceEnded({ outcome: 'sent', agentId: id, since: Date.now(), spoken: Date.now() })
      usage.turnStarted(id)
      usage.turnAborted(id)
      usage.voiceEnded({ outcome: 'failed', code: 'refused', agentId: id })
      usage.voiceEnded({ outcome: 'cancelled', agentId: id })
      usage.voiceEnded({ outcome: 'draft_sent', agentId: id, since: Date.now() })
      usage.opened(id, { outcome: 'failed', code: 'unknown_agent' })
      usage.opened(id, { outcome: 'ok' })
      usage.hooked(id, { engine: 'unheard', host: 'x', page: 'terminal', held: false, listed: true, otherApp: 'unlisted' })
      usage.waitOpened(id, id)
      usage.tapped(id)
      usage.waitEnded(id, 'answered')
      usage.turnEnded(id)
      usage.turnAnnounced(id)
      usage.turnStarted(id, true)
      usage.noticeOpen(id, 4)
    }
    usage.voiceEnded({ outcome: 'sent', agentId: 'a', since: Date.now(), spoken: Date.now() })
    vi.advanceTimersByTime(DAY_MS)
    const known = new Set<string>(DIAL_FILE_METRICS)
    expect(added.length).toBeGreaterThan(30)
    expect(added.filter(m => !known.has(m))).toEqual([])
    expect(added.filter(m => m.includes('secret'))).toEqual([])
  })
})

describe('a wait answered by the dial\'s words', () => {
  const DIAL = ['dial_wait_dial_under_30s']
  const ELSEWHERE = ['dial_wait_elsewhere_under_30s']
  /** The dial attached, a wait of agent a open: a notice's, or a prompt's, whose opening says nothing of it. */
  const waiting = (notice?: boolean) => {
    const r = rig()
    r.usage.attached(true)
    r.usage.waitOpened('k', 'a', notice)
    return { ...r, waits: () => r.prefixed('dial_wait_') }
  }
  type Waiting = ReturnType<typeof waiting>
  const sent = (since = Date.now(), agentId = 'a', spoken = since) => ({ outcome: 'sent', agentId, since, spoken }) as const
  const draft = (since = Date.now(), agentId = 'a') => ({ outcome: 'draft_sent', agentId, since }) as const
  /** Plays it with a draft, then with a form field's recording in the draft's place, which must leave the same voice and
   *  value counts. Answers the draft's run. */
  const withDraft = (notice: boolean, play: (r: Waiting, drafted: (since?: number, agentId?: string) => void) => void) => {
    const run = (end: (since?: number, agentId?: string) => Parameters<DialUsage['voiceEnded']>[0]) => {
      const r = waiting(notice)
      play(r, (since, agentId) => r.usage.voiceEnded(end(since, agentId)))
      vi.advanceTimersByTime(20_000)
      return r
    }
    const drafted = run(draft)
    const other = run(() => ({ outcome: 'other' }))
    for (const prefix of ['dial_voice_', 'dial_value_']) expect(drafted.prefixed(prefix)).toEqual(other.prefixed(prefix))
    return drafted
  }

  it('the agent closes its card in the turn the voice started', () => {
    const { usage, waits } = waiting(true)
    usage.voiceEnded(sent())
    usage.turnStarted('a', true)
    vi.advanceTimersByTime(5_000)
    usage.waitEnded('k', 'answered')
    expect(waits()).toEqual(DIAL)
  })

  it('the wait ends before its turn\'s start is counted', () => {
    const { usage, waits } = waiting()
    usage.voiceEnded(sent())
    usage.waitEnded('k', 'answered')
    expect(waits()).toEqual([])
    usage.turnStarted('a')
    expect(waits()).toEqual(DIAL)
    vi.advanceTimersByTime(20_000)
    expect(waits()).toEqual(DIAL)
  })

  it('the wait ends and the turn starts before the send returns', () => {
    const { usage, waits } = waiting()
    const since = Date.now()
    vi.advanceTimersByTime(100)
    usage.waitEnded('k', 'answered')
    usage.turnStarted('a')
    vi.advanceTimersByTime(900)
    usage.voiceEnded(sent(since))
    expect(waits()).toEqual(DIAL)
    vi.advanceTimersByTime(20_000)
    expect(waits()).toEqual(DIAL)
  })

  it('a voice queued into a working agent that holds a card, closed later', () => {
    const { usage, waits, working } = waiting(true)
    working.add('a')
    usage.voiceEnded(sent())
    vi.advanceTimersByTime(15_000)
    usage.waitEnded('k', 'answered')
    expect(waits()).toEqual(DIAL)
  })

  it('a voice queued into a working agent that holds a card, closed before the 10 s are over', () => {
    const { usage, waits, working } = waiting(true)
    working.add('a')
    usage.voiceEnded(sent())
    vi.advanceTimersByTime(5_000)
    usage.waitEnded('k', 'answered')
    expect(waits()).toEqual([])
    vi.advanceTimersByTime(5_000)
    expect(waits()).toEqual(DIAL)
    vi.advanceTimersByTime(20_000)
    expect(waits()).toEqual(DIAL)
  })

  it('a draft whose turn starts after its send returned', () => {
    const seen: string[][] = []
    const { waits } = withDraft(false, (r, drafted) => {
      drafted()
      r.usage.waitEnded('k', 'answered')
      seen.push(r.waits())
      r.usage.turnStarted('a')
      seen.push(r.waits())
    })
    expect(seen.slice(0, 2)).toEqual([[], DIAL])
    expect(waits()).toEqual(DIAL)
  })

  it('a draft whose turn starts before its send returned', () => {
    const seen: string[][] = []
    const { waits } = withDraft(false, (r, drafted) => {
      const since = Date.now()
      vi.advanceTimersByTime(100)
      r.usage.waitEnded('k', 'answered')
      r.usage.turnStarted('a')
      vi.advanceTimersByTime(900)
      drafted(since)
      seen.push(r.waits())
    })
    expect(seen[0]).toEqual(DIAL)
    expect(waits()).toEqual(DIAL)
  })

  it.each([[true, DIAL], [false, ELSEWHERE]])('a queued draft marks a notice\'s wait only (a notice: %s)', (notice, expected) => {
    const { waits } = withDraft(notice, ({ usage, working }, drafted) => {
      working.add('a')
      drafted()
      vi.advanceTimersByTime(5_000)
      usage.waitEnded('k', 'answered')
    })
    expect(waits()).toEqual(expected)
  })

  describe('a draft beside a voice changes none of its counts', () => {
    it('a draft waiting before the voice does not take its turn', () => {
      const { count } = withDraft(false, ({ usage }, drafted) => {
        drafted()
        usage.voiceEnded(sent())
        usage.turnStarted('a')
      })
      expect(count('dial_voice_delivered')).toBe(1)
      expect(count('dial_voice_queued')).toBe(0)
      expect(count('dial_voice_failed')).toBe(0)
    })

    it('a draft told first does not spend the start the voice waits for', () => {
      const { count } = withDraft(false, ({ usage }, drafted) => {
        const since = Date.now()
        usage.turnStarted('a')
        drafted(since)
        usage.voiceEnded(sent(since))
      })
      expect(count('dial_voice_delivered')).toBe(1)
      expect(count('dial_voice_failed')).toBe(0)
    })

    it('a voice after a draft to another agent is no redirect', () => {
      const { count } = withDraft(false, ({ usage }, drafted) => {
        drafted(Date.now(), 'b')
        usage.voiceEnded(sent())
      })
      expect(count('dial_voice_redirected_30s')).toBe(0)
    })

    it('a draft\'s turn, stopped, is no voice interrupted', () => {
      const { count } = withDraft(false, ({ usage }, drafted) => {
        drafted()
        usage.turnStarted('a')
        usage.turnAborted('a')
      })
      expect(count('dial_voice_interrupted_10s')).toBe(0)
    })

    it.each([[false, 0], [true, 1]])('a draft\'s turn is the person\'s prompt by its hook alone (by the person: %s)', (byPerson, prompts) => {
      const { count } = withDraft(false, ({ usage, away }, drafted) => {
        away.add('a')
        usage.turnEnded('a')
        usage.turnAnnounced('a')
        drafted()
        usage.turnStarted('a', byPerson)
      })
      expect(count('dial_value_done_away_prompted_10m')).toBe(prompts)
    })
  })

  it('at most 16 drafts wait, the oldest ended by a 17th', () => {
    const { usage, waits, working } = waiting(true)
    working.add('a')
    usage.voiceEnded(draft())
    for (let i = 0; i < 16; i++) usage.voiceEnded(draft(Date.now(), 'b'))
    // The 16 and the midnight: the ended one's timer went with it.
    expect(vi.getTimerCount()).toBe(17)
    usage.waitEnded('k', 'answered')
    expect(waits()).toEqual(DIAL)
  })

  it('a turn takes its own agent\'s oldest draft, and that one alone', () => {
    const { usage, waits } = waiting()
    usage.voiceEnded(draft())
    vi.advanceTimersByTime(1)
    usage.waitOpened('k2', 'a')
    usage.voiceEnded(draft())
    usage.turnStarted('b')
    usage.turnStarted('a')
    usage.waitEnded('k', 'answered')
    usage.waitEnded('k2', 'answered')
    expect(waits()).toEqual(DIAL)
    usage.turnStarted('a')
    expect(waits()).toEqual([...DIAL, ...DIAL])
    // The midnight alone: each draft's timer went with it.
    expect(vi.getTimerCount()).toBe(1)
  })

  it.each([['sent', sent], ['draft_sent', draft]] as const)('%s: queued as the agent was as its send returned', (_, words) => {
    const { usage, waits, working } = waiting(true)
    working.add('a')
    usage.voiceEnded(words())
    working.delete('a')
    vi.advanceTimersByTime(5_000)
    usage.waitEnded('k', 'answered')
    vi.advanceTimersByTime(5_000)
    expect(waits()).toEqual(DIAL)
  })

  it('only a wait of an agent whose words went by Codex\'s queue is held for them, 20 s; another\'s is counted after 10 s', () => {
    const { usage, waits } = waiting()
    usage.waitOpened('k2', 'b')
    usage.voiceEnded({ ...sent(Date.now(), 'b'), late: true })
    vi.advanceTimersByTime(1)
    usage.waitEnded('k', 'answered')
    vi.advanceTimersByTime(10_000)
    expect(waits()).toEqual(ELSEWHERE)
    usage.waitEnded('k2', 'answered')
    vi.advanceTimersByTime(9_998)
    expect(waits()).toEqual(ELSEWHERE)
  })

  // Words Codex's queue took reach a working agent's notice only as their 20 s end (LATE_MS).
  it.each([['sent', sent], ['draft_sent', draft]] as const)('%s by Codex\'s queue: a notice closed while its words still wait is dial', (_, words) => {
    const { usage, waits, working } = waiting(true)
    working.add('a')
    usage.voiceEnded({ ...words(), late: true })
    vi.advanceTimersByTime(5_000)
    usage.waitEnded('k', 'answered')
    vi.advanceTimersByTime(15_000)
    expect(waits()).toEqual(DIAL)
  })

  it.each([['sent', sent], ['draft_sent', draft]] as const)('%s: a wait opened as the send began is dial', (_, words) => {
    const { usage, waits } = waiting()
    usage.voiceEnded(words())
    usage.turnStarted('a')
    usage.waitEnded('k', 'answered')
    expect(waits()).toEqual(DIAL)
  })

  // The send begins only after transcription: a wait opened meanwhile is one the person never heard of as they spoke.
  describe.each([
    ['as the person finished speaking is dial', 0, DIAL],
    ['1 ms after the person finished speaking is elsewhere', 1, ELSEWHERE],
  ] as const)('a wait opened %s', (_, opened, expected) => {
    /** The wait open, its voice transcribed: the send begins now, 2 000 ms after the person finished speaking. */
    const transcribed = (notice?: boolean) => {
      const spoken = Date.now()
      vi.advanceTimersByTime(opened)
      const r = waiting(notice)
      vi.advanceTimersByTime(2_000 - opened)
      const since = Date.now()
      return { ...r, voice: () => r.usage.voiceEnded(sent(since, 'a', spoken)), ended: () => {
        vi.advanceTimersByTime(20_000)
        expect(r.waits()).toEqual(expected)
      } }
    }

    it('delivered, the wait ended in its turn', () => {
      const { usage, voice, ended } = transcribed()
      voice()
      usage.turnStarted('a')
      usage.waitEnded('k', 'answered')
      ended()
    })

    it('delivered, the wait ended before its turn\'s start is counted', () => {
      const { usage, voice, ended } = transcribed()
      voice()
      usage.waitEnded('k', 'answered')
      usage.turnStarted('a')
      ended()
    })

    it('delivered, its turn started before the send returned', () => {
      const { usage, voice, ended } = transcribed()
      usage.turnStarted('a')
      vi.advanceTimersByTime(900)
      voice()
      usage.waitEnded('k', 'answered')
      ended()
    })

    it('delivered, the wait ended and its turn started before the send returned', () => {
      const { usage, voice, ended } = transcribed()
      usage.waitEnded('k', 'answered')
      usage.turnStarted('a')
      vi.advanceTimersByTime(900)
      voice()
      ended()
    })

    it.each([5_000, 15_000])('queued, a notice, its card closed %i ms after', (ms) => {
      const { usage, voice, working, ended } = transcribed(true)
      working.add('a')
      voice()
      vi.advanceTimersByTime(ms)
      usage.waitEnded('k', 'answered')
      ended()
    })
  })

  // Answered elsewhere while the words were transcribed: they had no wait left to answer as their send began.
  it.each([
    ['1 ms before the send began is elsewhere', 1_999, ELSEWHERE],
    ['as the send began is dial', 2_000, DIAL],
  ] as const)('a wait open as the person finished speaking, ended %s', (_, ended, expected) => {
    const { usage, waits } = waiting()
    const spoken = Date.now()
    vi.advanceTimersByTime(ended)
    usage.waitEnded('k', 'answered')
    vi.advanceTimersByTime(2_000 - ended)
    usage.voiceEnded(sent(spoken + 2_000, 'a', spoken))
    usage.turnStarted('a')
    vi.advanceTimersByTime(20_000)
    expect(waits()).toEqual(expected)
  })

  // A plain notice's key, and an outside agent's, is the same each time.
  it('a key opened again while its earlier wait is held', () => {
    const { usage, waits } = waiting()
    usage.waitEnded('k', 'answered')
    vi.advanceTimersByTime(1)
    usage.waitOpened('k', 'a')
    usage.voiceEnded(sent())
    usage.turnStarted('a')
    usage.waitEnded('k', 'answered')
    expect(waits()).toEqual(DIAL)
    vi.advanceTimersByTime(10_000)
    expect(waits()).toEqual([...DIAL, ...ELSEWHERE])
  })

  it('an unplug leaves the held ones', () => {
    const { usage, waits } = waiting()
    usage.waitOpened('kb', 'b')
    const since = Date.now()
    vi.advanceTimersByTime(1)
    usage.waitEnded('k', 'answered')
    usage.waitEnded('kb', 'answered')
    usage.attached(false)
    usage.voiceEnded(sent(since))
    usage.turnStarted('a')
    expect(waits()).toEqual(DIAL)
    vi.advanceTimersByTime(10_000)
    expect(waits()).toEqual([...DIAL, ...ELSEWHERE])
  })

  it('an answer with no words from the dial is nothing at 9 999 ms, elsewhere at 10 000', () => {
    const { usage, waits } = waiting()
    usage.waitEnded('k', 'answered')
    vi.advanceTimersByTime(9_999)
    expect(waits()).toEqual([])
    vi.advanceTimersByTime(1)
    expect(waits()).toEqual(ELSEWHERE)
  })

  it('one held past the desk\'s forty and 64 more counts the oldest', () => {
    const { usage, waits } = waiting()
    const most = NOTICES_PENDING_MAX + 64
    usage.waitEnded('k', 'answered')
    for (let i = 0; i < most - 1; i++) {
      usage.waitOpened(`k${i}`, 'a')
      usage.waitEnded(`k${i}`, 'answered')
    }
    expect(waits()).toEqual([])
    usage.waitOpened('k', 'a')
    usage.waitEnded('k', 'answered')
    expect(waits()).toEqual(ELSEWHERE)
    vi.advanceTimersByTime(10_000)
    expect(waits()).toHaveLength(most + 1)
  })

  it('stop() counts every one held, once', () => {
    const { usage, waits } = waiting()
    usage.waitOpened('kb', 'b')
    usage.waitEnded('k', 'answered')
    usage.waitEnded('kb', 'answered')
    // A draft on its way is dropped uncounted, as a voice is.
    usage.voiceEnded(draft())
    expect(waits()).toEqual([])
    usage.stop()
    expect(waits()).toEqual([...ELSEWHERE, ...ELSEWHERE])
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(10_000)
    expect(waits()).toHaveLength(2)
  })

  describe.each([['sent', sent], ['draft_sent', draft]] as const)('%s words that leave it elsewhere', (_, words) => {
    const elsewhere = ({ waits }: Waiting) => {
      vi.advanceTimersByTime(20_000)
      expect(waits()).toEqual(ELSEWHERE)
    }

    it.each([false, true])('no turn and an idle agent (a notice: %s)', (notice) => {
      const r = waiting(notice)
      r.usage.voiceEnded(words())
      r.usage.waitEnded('k', 'answered')
      elsewhere(r)
    })

    it('a turn 10 000 ms after the send returned', () => {
      const r = waiting()
      r.usage.voiceEnded(words())
      vi.advanceTimersByTime(10_000)
      r.usage.turnStarted('a')
      r.usage.waitEnded('k', 'answered')
      elsewhere(r)
    })

    it('words to another agent, whose turn starts', () => {
      const r = waiting()
      r.usage.voiceEnded(words(Date.now(), 'b'))
      r.usage.turnStarted('b')
      r.usage.waitEnded('k', 'answered')
      elsewhere(r)
    })

    it('words queued into another agent, with a notice\'s wait', () => {
      const r = waiting(true)
      r.working.add('b')
      r.usage.voiceEnded(words(Date.now(), 'b'))
      vi.advanceTimersByTime(5_000)
      r.usage.waitEnded('k', 'answered')
      elsewhere(r)
    })

    it('a wait opened 1 ms after the send began', () => {
      const r = waiting()
      r.usage.voiceEnded(words(Date.now() - 1))
      r.usage.turnStarted('a')
      r.usage.waitEnded('k', 'answered')
      elsewhere(r)
    })

    it('a wait ended 1 ms before the send began', () => {
      const r = waiting()
      r.usage.waitEnded('k', 'answered')
      vi.advanceTimersByTime(1)
      r.usage.voiceEnded(words())
      r.usage.turnStarted('a')
      elsewhere(r)
    })

    it('queued words with a prompt\'s wait', () => {
      const r = waiting()
      r.working.add('a')
      r.usage.voiceEnded(words())
      vi.advanceTimersByTime(5_000)
      r.usage.waitEnded('k', 'answered')
      elsewhere(r)
    })

    // A send this slow: the approved limit.
    it('words that reach the agent 10 000 ms after the wait ended', () => {
      const r = waiting()
      const since = Date.now()
      r.usage.waitEnded('k', 'answered')
      vi.advanceTimersByTime(10_000)
      r.usage.turnStarted('a')
      r.usage.voiceEnded(words(since))
      elsewhere(r)
    })
  })

  it.each([
    ['failed', { outcome: 'failed', code: 'send_failed', agentId: 'a' }, false],
    ['refused by a held agent', { outcome: 'failed', code: 'refused', agentId: 'a' }, true],
    ['cancelled', { outcome: 'cancelled', agentId: 'a' }, false],
  ] as const)('a voice %s leaves it elsewhere', (_, end, held) => {
    const { usage, waits, agents } = waiting()
    agents.a = { ...tmuxClaude, held }
    usage.voiceEnded(end)
    usage.turnStarted('a')
    usage.waitEnded('k', 'answered')
    vi.advanceTimersByTime(20_000)
    expect(waits()).toEqual(ELSEWHERE)
    // The same for a wait already ended as the voice fails.
    usage.waitOpened('k', 'a')
    usage.waitEnded('k', 'answered')
    usage.voiceEnded(end)
    usage.turnStarted('a')
    vi.advanceTimersByTime(20_000)
    expect(waits()).toEqual([...ELSEWHERE, ...ELSEWHERE])
  })
})

describe('the value from the dial', () => {
  /** The value names added, each once: a flag is added at every count beside it, which the sink holds at 1 a day. */
  const named = (added: DialFileMetric[]) => [...new Set(added.filter(m => m.startsWith('dial_value_')))].sort()
  /** Its end's card came, then the dial rang or listed it. */
  const announce = (usage: DialUsage, agentId: string) => {
    usage.turnEnded(agentId)
    usage.turnAnnounced(agentId)
  }

  it('a ring answered within 2 min counts in both, within 10 min in 10m, past it in neither, each with its flags', () => {
    const { usage, count, added } = rig()
    usage.attached(true)
    for (const elapsed of [119_999, 120_000, 599_999, 600_000]) {
      usage.waitOpened('k', 'a')
      vi.advanceTimersByTime(elapsed)
      usage.waitEnded('k', 'answered')
    }
    // An agent that goes answered nothing.
    usage.waitOpened('k', 'a')
    usage.waitEnded('k', 'gone')
    expect(count('dial_value_ring_answered_2m')).toBe(1)
    expect(count('dial_value_ring_answered_10m')).toBe(3)
    expect(named(added)).toEqual(['dial_value_installation_days', 'dial_value_ring_answered_10m',
      'dial_value_ring_answered_10m_installation_days', 'dial_value_ring_answered_2m',
      'dial_value_ring_answered_2m_installation_days'])
  })

  it('away is read at the ring: its app in front by the answer still counts away, and the other way round', () => {
    const { usage, count, away } = rig()
    usage.attached(true)
    away.add('a')
    usage.waitOpened('k1', 'a')
    away.delete('a')
    vi.advanceTimersByTime(300_000)
    usage.waitEnded('k1', 'answered')
    usage.waitOpened('k2', 'a')
    away.add('a')
    usage.waitEnded('k2', 'answered')
    expect(count('dial_value_ring_away_answered_2m')).toBe(0)
    expect(count('dial_value_ring_away_answered_10m')).toBe(1)
    expect(count('dial_value_ring_away_answered_10m_installation_days')).toBe(1)
    expect(count('dial_value_ring_answered_10m')).toBe(2)
    usage.waitOpened('k3', 'a')
    usage.waitEnded('k3', 'answered')
    expect(count('dial_value_ring_away_answered_2m')).toBe(1)
    expect(count('dial_value_ring_away_answered_2m_installation_days')).toBe(1)
  })

  // A card the limits made quiet was shown and never rang: its answer is a wait as any card's, and no ring answered.
  it('a quiet card\'s wait answered is no ring answered, away or not', () => {
    const { usage, prefixed, away } = rig()
    usage.attached(true)
    away.add('a')
    usage.waitOpened('notice:1', 'a', true, true)
    usage.waitEnded('notice:1', 'answered')
    vi.advanceTimersByTime(10_000)
    expect(prefixed('dial_value_')).toEqual([])
    expect(prefixed('dial_wait_')).toEqual(['dial_wait_elsewhere_under_30s'])
  })

  it('with no dial attached nothing rings and nothing is announced', () => {
    const { usage, prefixed, away } = rig()
    away.add('a')
    usage.waitOpened('k', 'a')
    usage.waitEnded('k', 'answered')
    announce(usage, 'a')
    usage.turnStarted('a', true)
    usage.attached(true)
    usage.turnStarted('a', true)
    expect(prefixed('dial_value_')).toEqual([])
  })

  it('a turn end announced away, then the person\'s prompt within 10 min', () => {
    const { usage, count, away, added } = rig()
    usage.attached(true)
    away.add('a')
    announce(usage, 'a')
    vi.advanceTimersByTime(599_999)
    usage.turnStarted('a', true)
    expect(count('dial_value_done_away_prompted_10m')).toBe(1)
    expect(named(added)).toEqual(['dial_value_done_away_prompted_10m', 'dial_value_done_away_prompted_10m_installation_days',
      'dial_value_installation_days'])
    // That turn spent it.
    usage.turnStarted('a', true)
    announce(usage, 'a')
    vi.advanceTimersByTime(600_000)
    usage.turnStarted('a', true)
    // Its app in front at the announcement.
    away.delete('a')
    announce(usage, 'a')
    away.add('a')
    usage.turnStarted('a', true)
    expect(count('dial_value_done_away_prompted_10m')).toBe(1)
  })

  it('a turn whose source cannot be told counts nothing, and ends the announcement', () => {
    const { usage, prefixed, away } = rig()
    usage.attached(true)
    away.add('a')
    announce(usage, 'a')
    usage.turnStarted('a')
    usage.turnStarted('a', true)
    expect(prefixed('dial_value_')).toEqual([])
  })

  it('an end announced after the agent\'s next turn started was that start\'s: no later prompt counts', () => {
    const { usage, prefixed, away } = rig()
    usage.attached(true)
    away.add('a')
    usage.turnEnded('a')
    // A message queued while it worked starts the next turn as the summary waits behind its done.
    usage.turnStarted('a', true)
    usage.turnAnnounced('a')
    usage.turnStarted('a', true)
    expect(prefixed('dial_value_')).toEqual([])
  })

  it('at most 16 ends wait for their announcement, the oldest dropped first; a stop drops them', () => {
    const ids = Array.from({ length: 17 }, (_, i) => `d${i}`)
    const { usage, count, away } = rig(Object.fromEntries(ids.map(id => [id, tmuxClaude])))
    usage.attached(true)
    for (const id of ids) { away.add(id); usage.turnEnded(id) }
    for (const id of ids) usage.turnAnnounced(id)
    usage.turnStarted('d0', true)
    expect(count('dial_value_done_away_prompted_10m')).toBe(0)
    usage.turnStarted('d1', true)
    expect(count('dial_value_done_away_prompted_10m')).toBe(1)
    usage.turnEnded('d2')
    usage.stop()
    usage.attached(true)
    usage.turnAnnounced('d2')
    usage.turnStarted('d2', true)
    expect(count('dial_value_done_away_prompted_10m')).toBe(1)
  })

  it('the dial\'s voice is the person\'s prompt, waiting as its turn starts or begun before a turn it started', () => {
    const { usage, count, away } = rig()
    usage.attached(true)
    away.add('a')
    away.add('b')
    announce(usage, 'a')
    usage.voiceEnded({ outcome: 'sent', agentId: 'a', since: Date.now(), spoken: Date.now() })
    usage.turnStarted('a')
    expect(count('dial_value_done_away_prompted_10m')).toBe(1)

    // The turn starts before the send returns: it is the voice's, and so is the announcement's prompt.
    announce(usage, 'b')
    const since = Date.now()
    usage.turnStarted('b')
    vi.advanceTimersByTime(500)
    usage.voiceEnded({ outcome: 'sent', agentId: 'b', since, spoken: since })
    expect(count('dial_voice_delivered')).toBe(2)
    expect(count('dial_value_done_away_prompted_10m')).toBe(2)

    // A turn the hook says the dial's words started counts once, though the voice's send returns after it.
    announce(usage, 'a')
    const later = Date.now()
    usage.turnStarted('a', true)
    usage.voiceEnded({ outcome: 'sent', agentId: 'a', since: later, spoken: later })
    expect(count('dial_voice_delivered')).toBe(3)
    expect(count('dial_value_done_away_prompted_10m')).toBe(3)

    // A voice whose turn never starts prompted nothing.
    announce(usage, 'a')
    usage.voiceEnded({ outcome: 'sent', agentId: 'a', since: Date.now(), spoken: Date.now() })
    vi.advanceTimersByTime(10_000)
    expect(count('dial_value_done_away_prompted_10m')).toBe(3)
  })

  it('at most 16 announcements are kept, the oldest dropped first; a stop drops them', () => {
    const ids = Array.from({ length: 17 }, (_, i) => `d${i}`)
    const { usage, count, away } = rig(Object.fromEntries(ids.map(id => [id, tmuxClaude])))
    usage.attached(true)
    for (const id of ids) { away.add(id); announce(usage, id) }
    usage.turnStarted('d0', true)
    expect(count('dial_value_done_away_prompted_10m')).toBe(0)
    usage.turnStarted('d1', true)
    expect(count('dial_value_done_away_prompted_10m')).toBe(1)
    usage.stop()
    usage.attached(true)
    usage.turnStarted('d2', true)
    expect(count('dial_value_done_away_prompted_10m')).toBe(1)
  })
})

describe('the dial skill\'s use', () => {
  const RING_ANSWERED = 'dial_value_ring_answered_10m'

  it('counts nothing for a notice that was not needed, the day\'s flags too', () => {
    const { usage, added } = rig()
    const before = added.length
    for (const engine of ['claude', 'codex', 'agent'] as const) usage.noticed(engine, 'not needed', 'waiting')
    expect(added.slice(before)).toEqual([])
  })

  it('counts each notice by the engine it names, its answer and its kind, with the day\'s flags, dial or no dial', () => {
    const { usage, added, count } = rig()
    usage.noticed('claude', 'shown', 'waiting')
    usage.noticed('claude', 'limited', 'waiting')
    usage.attached(true)
    usage.noticed('codex', 'shown', 'proceeding')
    usage.attached(false)
    usage.noticed('agent', 'no dial', 'plain')
    expect(count('dial_notice_claude')).toBe(2)
    expect(count('dial_notice_codex')).toBe(1)
    expect(count('dial_notice_other')).toBe(1)
    expect(count('dial_notice_shown')).toBe(2)
    expect(count('dial_notice_limited')).toBe(1)
    expect(count('dial_notice_no_dial')).toBe(1)
    expect(count('dial_notice_waiting')).toBe(2)
    expect(count('dial_notice_proceeding')).toBe(1)
    expect(count('dial_notice_plain')).toBe(1)
    // A flag is added at each notice; the sink holds it at 1 a day.
    expect(count('dial_notice_installation_days')).toBe(4)
    expect(count('dial_notice_claude_installation_days')).toBe(2)
    expect(count('dial_notice_codex_installation_days')).toBe(1)
    expect(count('dial_notice_other_installation_days')).toBe(1)
    for (const name of DIAL_RETIRED_METRICS) expect(added).not.toContain(name)
  })

  // From this CLI on the devices answer `limited` only at a full limit (docs/plans/2026-12-08-dial-needs-list-design.md):
  // its own name tells those from an older CLI's, whose limits also refused a card for its timing.
  it('limited counts limited_full', () => {
    const { usage, count } = rig()
    usage.noticed('claude', 'shown', 'waiting')
    usage.noticed('codex', 'no dial', 'plain')
    usage.noticed('agent', 'not needed', 'plain')
    expect(count('dial_notice_limited_full')).toBe(0)
    usage.noticed('codex', 'limited', 'plain')
    usage.noticed('agent', 'limited', 'waiting')
    expect(count('dial_notice_limited_full')).toBe(2)
    expect(count('dial_notice_limited')).toBe(2)
  })

  // Each notice's wait is its own (services/devices.ts noticeWait). An answer not from the dial is held 10 s for its words.
  it('a notice its agent closed within 10 minutes is a ring answered, once', () => {
    const { usage, count, prefixed } = rig()
    usage.attached(true)
    usage.waitOpened('k', 'a', true)
    vi.advanceTimersByTime(599_999)
    usage.waitEnded('k', 'answered')
    usage.waitEnded('k', 'answered')
    vi.advanceTimersByTime(10_000)
    expect(count(RING_ANSWERED)).toBe(1)
    expect(prefixed('dial_wait_')).toEqual(['dial_wait_elsewhere_2m_to_10m'])
  })

  it('a notice its agent closed at 10 minutes is not', () => {
    const { usage, count, prefixed } = rig()
    usage.attached(true)
    usage.waitOpened('k', 'a', true)
    vi.advanceTimersByTime(600_000)
    usage.waitEnded('k', 'answered')
    vi.advanceTimersByTime(10_000)
    expect(count(RING_ANSWERED)).toBe(0)
    expect(prefixed('dial_wait_')).toEqual(['dial_wait_elsewhere_over_10m'])
  })

  it('a notice that went otherwise is no answer, and is forgotten', () => {
    const { usage, prefixed } = rig()
    usage.attached(true)
    usage.waitOpened('k', 'a', true)
    usage.waitEnded('k', 'gone')
    usage.waitEnded('k', 'answered')
    vi.advanceTimersByTime(10_000)
    expect(prefixed('dial_wait_')).toEqual(['dial_wait_none'])
    expect(prefixed('dial_value_')).toEqual([])
  })

  // 2026-11-27: another agent's message started the turn, and the card counted as answered went unseen. Only its agent
  // can tell an answer: no turn start, the person's prompt or the dial's voice, answers or spends a notice. Each wait's
  // key is its agent's id here, so a turn start of that agent would find it.
  it('the person\'s prompt answers no notice, nor does the dial\'s voice', () => {
    const { usage, count, prefixed } = rig()
    usage.attached(true)
    usage.waitOpened('a', 'a', true)
    usage.waitOpened('b', 'b', true)
    usage.turnStarted('a', true)
    // The voice waiting as the turn starts, and the turn started before the send returns.
    usage.voiceEnded({ outcome: 'sent', agentId: 'b', since: Date.now(), spoken: Date.now() })
    usage.turnStarted('b')
    vi.advanceTimersByTime(61_000)
    const since = Date.now()
    usage.turnStarted('b')
    usage.voiceEnded({ outcome: 'sent', agentId: 'b', since, spoken: since })
    expect(count('dial_voice_delivered')).toBe(2)
    vi.advanceTimersByTime(10_000)
    expect(prefixed('dial_wait_')).toEqual([])
    expect(count(RING_ANSWERED)).toBe(0)
    usage.waitEnded('a', 'answered')
    usage.waitEnded('b', 'answered')
    vi.advanceTimersByTime(10_000)
    expect(prefixed('dial_wait_')).toEqual(['dial_wait_dial_30s_to_2m', 'dial_wait_elsewhere_30s_to_2m'])
    expect(count(RING_ANSWERED)).toBe(2)
  })

  it('a notice shown again under its key is the same wait, timed from the first', () => {
    const { usage, count, prefixed } = rig()
    usage.attached(true)
    usage.waitOpened('k', 'a', true)
    vi.advanceTimersByTime(540_000)
    usage.waitOpened('k', 'a', true)
    vi.advanceTimersByTime(540_000)
    usage.waitEnded('k', 'answered')
    vi.advanceTimersByTime(10_000)
    expect(prefixed('dial_wait_')).toEqual(['dial_wait_elsewhere_over_10m'])
    expect(count(RING_ANSWERED)).toBe(0)
  })

  it('an unplug ends a notice\'s wait uncounted, and so does a stop', () => {
    const { usage, prefixed } = rig()
    usage.attached(true)
    usage.waitOpened('k', 'a', true)
    usage.attached(false)
    usage.waitEnded('k', 'answered')
    usage.attached(true)
    usage.waitEnded('k', 'answered')
    usage.waitOpened('k2', 'a', true)
    usage.stop()
    usage.waitEnded('k2', 'answered')
    vi.advanceTimersByTime(10_000)
    expect(prefixed('dial_wait_')).toEqual([])
    expect(prefixed('dial_value_')).toEqual([])
  })

  it('the skill counts after each setup pass and at each UTC midnight from the first, by one timer', () => {
    const { usage, prefixed, count, installed } = rig()
    vi.advanceTimersByTime(2 * DAY_MS)
    expect(prefixed('dial_skill_')).toEqual([])
    installed.add('codex')
    usage.setupPassed()
    usage.setupPassed()
    expect(vi.getTimerCount()).toBe(1)
    expect(prefixed('dial_skill_')).toEqual(['dial_skill_codex_installation_days', 'dial_skill_codex_installation_days'])
    installed.add('claude')
    const toMidnight = DAY_MS - Date.now() % DAY_MS
    vi.advanceTimersByTime(toMidnight - 1)
    expect(count('dial_skill_claude_installation_days')).toBe(0)
    vi.advanceTimersByTime(1)
    expect(count('dial_skill_claude_installation_days')).toBe(1)
    expect(count('dial_skill_codex_installation_days')).toBe(3)
    vi.advanceTimersByTime(DAY_MS)
    expect(count('dial_skill_claude_installation_days')).toBe(2)
    expect(count('dial_skill_codex_installation_days')).toBe(4)
    expect(vi.getTimerCount()).toBe(1)
  })

  it('counts a second look\'s yes and its ring by engine', () => {
    const { usage, added } = rig()
    usage.nudgeYes('claude')
    usage.nudgeYes('claude')
    usage.nudgeYes('codex')
    usage.nudgeRang('claude')
    expect(added).toEqual(['dial_nudge_claude', 'dial_nudge_claude', 'dial_nudge_codex', 'dial_nudge_claude_rang'])
  })

  // The flag is added at each stop: the sink holds it at 1 a day.
  it('counts each stop heard by engine, its ask and its ring, with no dial attached', () => {
    const { usage, added } = rig()
    usage.stopHeard('claude', false, false)
    usage.stopHeard('claude', true, false)
    usage.stopHeard('codex', true, true)
    usage.stopHeard('codex', false, true)
    expect(added).toEqual(['dial_stop_claude_installation_days', 'dial_stop_claude',
      'dial_stop_claude_installation_days', 'dial_stop_claude', 'dial_stop_claude_ask',
      'dial_stop_codex_installation_days', 'dial_stop_codex', 'dial_stop_codex_ask', 'dial_stop_codex_ask_rang',
      'dial_stop_codex_installation_days', 'dial_stop_codex'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('counts an ask with no nudge by its engine and why, with no dial attached', () => {
    const { usage, added } = rig()
    usage.stopNotNudged('claude', 'no_dial')
    usage.stopNotNudged('codex', 'cooldown')
    expect(added).toEqual(['dial_stop_claude_no_nudge_no_dial', 'dial_stop_codex_no_nudge_cooldown'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('a reminder, the cards closed and rung after it are counted', () => {
    const { usage, added } = rig()
    usage.noticeReminded()
    usage.noticeReminderClosed()
    usage.noticeReminderClosed()
    usage.noticeReminderRang()
    usage.noticeReminded()
    expect(added).toEqual(['dial_notice_reminded', 'dial_notice_reminder_closed', 'dial_notice_reminder_closed',
      'dial_notice_reminder_rang', 'dial_notice_reminded'])
    expect(vi.getTimerCount()).toBe(0)
  })

  // docs/plans/2026-12-08-dial-needs-list-design.md, "Decided (PO and PM ...)" 4: an agent counts in every bucket it
  // reaches, at once, with no end-of-day timer. A bucket reached counts the ones under it too, so an agent whose open
  // cards came all at once (restored cards moved onto it) counts as one that rang them one by one.
  it('an agent counts once a day in each open bucket it reaches, at the card that reaches it', () => {
    const { usage, prefixed } = rig()
    const open = () => prefixed('dial_notice_open_max_')
    usage.noticeOpen('a', 0)
    expect(open()).toEqual([])
    usage.noticeOpen('a', 1)
    expect(open()).toEqual(['dial_notice_open_max_1'])
    usage.noticeOpen('a', 1)
    usage.noticeOpen('a', 2)
    expect(open()).toEqual(['dial_notice_open_max_1', 'dial_notice_open_max_2_3'])
    usage.noticeOpen('a', 3)
    usage.noticeOpen('a', 1)
    usage.noticeOpen('a', 2)
    expect(open()).toEqual(['dial_notice_open_max_1', 'dial_notice_open_max_2_3'])
    usage.noticeOpen('a', 4)
    expect(open()).toEqual(['dial_notice_open_max_1', 'dial_notice_open_max_2_3', 'dial_notice_open_max_4_10'])
    // Past ten by a move of restored cards: still the top bucket, counted once.
    usage.noticeOpen('a', 12)
    usage.noticeOpen('b', 5)
    expect(open()).toEqual(['dial_notice_open_max_1', 'dial_notice_open_max_2_3', 'dial_notice_open_max_4_10',
      'dial_notice_open_max_1', 'dial_notice_open_max_2_3', 'dial_notice_open_max_4_10'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('the open counts start again at the UTC day\'s turn', () => {
    const { usage, prefixed } = rig()
    const open = () => prefixed('dial_notice_open_max_')
    usage.noticeOpen('a', 2)
    // No timer turns the day: the next card after midnight does.
    vi.setSystemTime(T0 + DAY_MS)
    usage.noticeOpen('a', 1)
    expect(open()).toEqual(['dial_notice_open_max_1', 'dial_notice_open_max_2_3', 'dial_notice_open_max_1'])
    usage.noticeOpen('a', 2)
    expect(open()).toEqual(['dial_notice_open_max_1', 'dial_notice_open_max_2_3', 'dial_notice_open_max_1',
      'dial_notice_open_max_2_3'])
  })

  it('at most 256 open agents a day: later ones go uncounted, those held count as they grow; a stop forgets them', () => {
    const { usage, count } = rig()
    for (let i = 0; i < 260; i++) usage.noticeOpen(`n${i}`, 1)
    expect(count('dial_notice_open_max_1')).toBe(256)
    usage.noticeOpen('n0', 2)
    usage.noticeOpen('n259', 2)
    expect(count('dial_notice_open_max_2_3')).toBe(1)
    vi.setSystemTime(T0 + DAY_MS)
    usage.noticeOpen('n259', 1)
    expect(count('dial_notice_open_max_1')).toBe(257)
    usage.stop()
    usage.noticeOpen('n259', 1)
    expect(count('dial_notice_open_max_1')).toBe(258)
  })

  it('sets the Codex plugin\'s state flag, with no dial attached', () => {
    const { usage, added } = rig()
    usage.codexPluginState('on_trusted')
    usage.codexPluginState('failed')
    expect(added).toEqual(['dial_codex_plugin_on_trusted_installation_days', 'dial_codex_plugin_failed_installation_days'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('sets the Codex version\'s flag, with no dial attached', () => {
    const { usage, added } = rig()
    usage.codexVersion('newer')
    usage.codexVersion('unknown')
    expect(added).toEqual(['dial_codex_version_newer_installation_days', 'dial_codex_version_unknown_installation_days'])
    expect(vi.getTimerCount()).toBe(0)
  })

  // docs/plans/2026-12-16-turn-without-end-design.md: a count by engine and place, with no id, agent or line.
  it('stopped adds dial_stopped_<engine>_<where> at each stop', () => {
    const { usage, added } = rig()
    usage.stopped('claude', 'pane')
    usage.stopped('claude', 'pane')
    usage.stopped('codex', 'outside')
    usage.stopped('claude', 'outside')
    usage.stopped('codex', 'pane')
    expect(added).toEqual(['dial_stopped_claude_pane', 'dial_stopped_claude_pane', 'dial_stopped_codex_outside',
      'dial_stopped_claude_outside', 'dial_stopped_codex_pane'])
    expect(vi.getTimerCount()).toBe(0)
  })

  // docs/plans/2026-12-11-pro-needs-ignore-design.md, "Measures": a count by row kind, with no id, agent, line or app.
  it('counts each Needs you row a dial cleared by its kind alone, with no dial attached', () => {
    const { usage, added } = rig()
    usage.needsIgnored('wait')
    usage.needsIgnored('wait')
    expect(added).toEqual(['dial_needs_ignored_wait', 'dial_needs_ignored_wait'])
    usage.needsIgnored('card')
    usage.needsIgnored('pane')
    expect(added).toEqual(['dial_needs_ignored_wait', 'dial_needs_ignored_wait', 'dial_needs_ignored_card',
      'dial_needs_ignored_pane'])
    expect(vi.getTimerCount()).toBe(0)
  })

  // docs/plans/2026-12-15-dialog-needs-you-design.md, "Measure": a ring by dialog kind, with no id, agent, line or app.
  it('counts each dialog ring by its kind alone, with no dial attached (#5479)', () => {
    const { usage, added } = rig()
    usage.needsDialog('trust')
    usage.needsDialog('trust')
    expect(added).toEqual(['dial_needs_dialog_trust', 'dial_needs_dialog_trust'])
    expect(vi.getTimerCount()).toBe(0)
  })

  // docs/plans/2026-12-18-remote-needs-rows-design.md, "Measures and logs": a linked computer's row by kind alone, with
  // no id, agent, line or place.
  it('counts a linked computer\'s rows on the host and their posts on the agent\'s computer, with no dial attached (#5683)', () => {
    const { usage, added } = rig()
    usage.remoteRow('menu', 'shown')
    usage.remoteRow('menu', 'rang')
    usage.remoteRow('stopped', 'closed')
    usage.rowPosted('quota')
    usage.rowPosted('quota')
    usage.rowPostFailed()
    expect(added).toEqual(['dial_remote_row_menu_shown', 'dial_remote_row_menu_rang', 'dial_remote_row_stopped_closed',
      'dial_row_post_quota', 'dial_row_post_quota', 'dial_row_post_failed'])
    expect(vi.getTimerCount()).toBe(0)
  })

  // docs/plans/2026-12-16-card-closes-on-terminal-answer-design.md, "Measures": the kind alone, with no id, command or
  // session.
  it('counts what ended each outside wait by its kind alone, with no dial attached', () => {
    const { usage, added } = rig()
    usage.waitCleared('process')
    usage.waitCleared('transcript')
    expect(added).toEqual(['dial_wait_cleared_process', 'dial_wait_cleared_transcript'])
    expect(vi.getTimerCount()).toBe(0)
  })

  // docs/plans/2026-12-16-codex-queued-question-design.md, "The measure": a ring by kind, with no id, agent, words or
  // engine version.
  it('counts each queued question ring by its kind alone, with no dial attached (#5520)', () => {
    const { usage, added } = rig()
    usage.needsQuestion('queued')
    usage.needsQuestion('queued')
    expect(added).toEqual(['dial_needs_question_queued', 'dial_needs_question_queued'])
    expect(vi.getTimerCount()).toBe(0)
  })

  // A pass can settle after the devices stopped: a `claude` run it waited on was still going.
  it('nothing is armed after stop', () => {
    const { usage, prefixed, installed } = rig()
    installed.add('claude')
    usage.setupPassed()
    usage.stop()
    usage.setupPassed()
    vi.advanceTimersByTime(2 * DAY_MS)
    expect(prefixed('dial_skill_')).toEqual(['dial_skill_claude_installation_days'])
    expect(vi.getTimerCount()).toBe(0)
  })
})

// docs/plans/2026-12-01-waiting-answered-counts-design.md, "Outcomes": each waiting card shown becomes one of these, by its
// kind of agent.
describe('a waiting card: what it became', () => {
  type Outcomes = Record<NoticeEnd, readonly [prompted: WaitingOutcome, notPrompted: WaitingOutcome]>
  /** What each end is, prompted and not, for an agent whose prompts the devices hear. */
  const HEARD = {
    done: ['answered_under_30s', 'unprompted'],
    tapped: ['maybe', 'maybe'],
    expired: ['maybe', 'none'],
    cleared: ['maybe', 'none'],
    // Its agent left, and a new card took its place at the desk's forty: nobody answered it, as at its 24 hours.
    crowded: ['maybe', 'none'],
    // The person cleared it from a dial: nobody answered it, as when it goes.
    ignored: ['maybe', 'none'],
    // Its own Voice, that reached.
    replied: ['answered_under_30s', 'answered_under_30s'],
    // No waiting card has these: its agent's leaving keeps it, and the dial's words mark it prompted (2026-12-07).
    // Clarify's is Claude Code's alone.
    gone: ['maybe', 'none'],
    said: ['maybe', 'none'],
    prompted: ['maybe', 'none'],
    turned: ['maybe', 'none'],
    replaced: ['maybe', 'none'],
    clarified: ['maybe', 'none'],
  } as const satisfies Outcomes
  /** Claude Code's: Clarify asked it back, which is no answer, whoever prompted it (D3 of the notice-long design). */
  const CLAUDE = { ...HEARD, clarified: ['clarified', 'clarified'] } as const satisfies Outcomes
  /** The same for one whose prompts they do not: its agent's word alone. */
  const UNHEARD = {
    done: ['answered_under_30s', 'answered_under_30s'],
    tapped: ['unknown', 'unknown'],
    gone: ['unknown', 'unknown'],
    expired: ['unknown', 'unknown'],
    cleared: ['unknown', 'unknown'],
    crowded: ['unknown', 'unknown'],
    ignored: ['unknown', 'unknown'],
    replied: ['answered_under_30s', 'answered_under_30s'],
    said: ['unknown', 'unknown'],
    prompted: ['unknown', 'unknown'],
    turned: ['unknown', 'unknown'],
    replaced: ['unknown', 'unknown'],
    clarified: ['unknown', 'unknown'],
  } as const satisfies Outcomes
  const KINDS = { claude: CLAUDE, codex: HEARD, claude_pane: UNHEARD, codex_pane: UNHEARD, other: UNHEARD } as const satisfies
    Record<DialWaitingAgent, Outcomes>
  const ROWS = (Object.entries(KINDS) as Array<[DialWaitingAgent, Outcomes]>).flatMap(([agent, ends]) =>
    (Object.entries(ends) as Array<[NoticeEnd, Outcomes[NoticeEnd]]>).flatMap(([end, [prompted, notPrompted]]) =>
      [[agent, end, true, prompted], [agent, end, false, notPrompted]] as const))
  /** From its showing to its agent's close; a clock set back in between is the first. */
  const TIMES: Array<[number, DialWaitingTime]> = [
    [-3_600_000, 'under_30s'], [-1, 'under_30s'], [0, 'under_30s'], [29_999, 'under_30s'],
    [30_000, '30s_to_2m'], [119_999, '30s_to_2m'],
    [120_000, '2m_to_10m'], [599_999, '2m_to_10m'],
    [600_000, '10m_to_1h'], [3_599_999, '10m_to_1h'],
    [3_600_000, 'over_1h'], [86_399_999, 'over_1h'],
  ]

  describe('the outcome table', () => {
    it.each(ROWS)('%s, %s, prompted %s: %s', (agent, end, prompted, outcome) => {
      expect(waitingOutcome(agent, end, prompted, 0)).toBe(outcome)
    })

    it.each(['claude', 'codex'] as const)('claude and codex: nothing without a prompt can be answered: %s', (agent) => {
      const outcomes = (['done', 'prompted', 'replaced', 'tapped', 'gone', 'expired'] as const)
        .flatMap((end) => TIMES.map(([ms]) => waitingOutcome(agent, end, false, ms)))
      expect(outcomes).toHaveLength(6 * TIMES.length)
      expect(outcomes.filter((outcome) => outcome.startsWith('answered_'))).toEqual([])
    })

    // docs/plans/2026-12-11-pro-needs-ignore-design.md: a card the person cleared from a dial was answered by nobody.
    it.each(DIAL_WAITING_AGENTS.flatMap((agent) => [[agent, true], [agent, false]] as const))(
      '%s, prompted %s: ignored is what gone is', (agent, prompted) => {
        for (const [ms] of TIMES) {
          expect(waitingOutcome(agent, 'ignored', prompted, ms)).toBe(waitingOutcome(agent, 'gone', prompted, ms))
        }
      })

    it.each(TIMES)('answered %s ms after it was shown: %s', (ms, time) => {
      expect(waitingOutcome('claude', 'done', true, ms)).toBe(`answered_${time}`)
    })

    it.each(TIMES)('a Voice on it that reached %s ms after it was shown, with no prompt heard: %s', (ms, time) => {
      expect((Object.keys(KINDS) as DialWaitingAgent[]).map((agent) => waitingOutcome(agent, 'replied', false, ms)))
        .toEqual(Array(5).fill(`answered_${time}`))
    })
  })

  it.each<[string, Pick<NoticeCaller, 'host' | 'keys' | 'who'>, DialWaitingAgent]>([
    ['claude outside a pane', { host: 'orca', keys: ['claude:s'] }, 'claude'],
    ['codex outside a pane', { host: 'ghostty', keys: ['codex:s', 'herdr:w1:p1'] }, 'codex'],
    ['claude in a Harness pane', { host: 'harness', keys: ['claude:s'] }, 'claude_pane'],
    ['codex in a Harness pane', { host: 'harness', keys: ['codex:s'] }, 'codex_pane'],
    ['a caller no list holds, by the engine it named', { host: '', keys: [], who: { name: 'api', engine: 'codex', machine: 'm' } }, 'codex'],
    ['a caller no list holds that named no engine', { host: '', keys: [], who: { name: 'An agent', engine: '', machine: 'm' } }, 'other'],
    ['no key and no caller', { host: 'orca', keys: [] }, 'other'],
    ['a pane alone', { host: 'herdr', keys: ['herdr:w1:p1'] }, 'other'],
    ['a Harness pane with no key', { host: 'harness', keys: [] }, 'other'],
    ['another engine', { host: 'cursor', keys: ['cursor:s'] }, 'other'],
  ])('its kind of agent: %s', (_, card, agent) => {
    expect(waitingAgent(card)).toBe(agent)
  })

  it('shown adds its kind\'s flag and one, with no dial attached', () => {
    const { usage, added } = rig()
    usage.waitingShown('claude')
    expect(added).toEqual(['dial_notice_waiting_claude_installation_days', 'dial_notice_waiting_claude_shown'])
  })

  it('ended adds its kind\'s flag and its outcome, with no dial attached', () => {
    const { usage, added } = rig()
    usage.waitingEnded('claude_pane', 'unknown')
    expect(added).toEqual(['dial_notice_waiting_claude_pane_installation_days', 'dial_notice_waiting_claude_pane_unknown'])
  })

  it('a Claude Code card Clarify ended adds its kind\'s flag and one clarified, and no other end', () => {
    const { usage, added } = rig()
    usage.waitingEnded('claude', waitingOutcome('claude', 'clarified', false, 0))
    expect(added).toEqual(['dial_notice_waiting_claude_installation_days', 'dial_notice_waiting_claude_clarified'])
  })

  it('what the table gives, each shown and each flag are exactly the contract\'s forty-five names', () => {
    const { usage, added } = rig()
    for (const agent of Object.keys(KINDS) as DialWaitingAgent[]) usage.waitingShown(agent)
    for (const [agent, end, prompted] of ROWS) {
      for (const [ms] of TIMES) usage.waitingEnded(agent, waitingOutcome(agent, end, prompted, ms))
    }
    const names = DIAL_DEVICE_METRICS.filter((metric) => metric.startsWith('dial_notice_waiting_')).sort()
    expect(names).toHaveLength(45)
    expect([...new Set(added)].sort()).toEqual(names)
  })
})

describe('by account (#6375)', () => {
  beforeEach(() => { vi.useFakeTimers({ now: T0 }) })
  afterEach(() => { vi.useRealTimers() })
  /** A rig with its dials attached, and what was counted since. */
  const desk = (...dials: string[]) => {
    const r = rig()
    r.account.attached = dials
    r.usage.attached(true)
    r.account.added.length = 0
    /** What [run] counts as that dial's own input. */
    const on = (dial: string | undefined, run: () => void) => { r.account.dial = dial; run(); r.account.dial = undefined }
    return { ...r, on, got: () => r.account.added.filter((n) => !n.endsWith(' connected')).sort() }
  }
  const sent = (agentId = 'a', over: object = {}) => ({ outcome: 'sent' as const, agentId, since: Date.now(), spoken: Date.now(), ...over })

  it('says the attached dials are connected, at the attach and as the day turns', () => {
    const { usage, account } = rig()
    usage.attached(true)
    expect(account.added).toEqual(['pro connected'])
    vi.advanceTimersByTime(DAY_MS)
    expect(account.added).toEqual(['pro connected', 'pro connected'])
  })

  it('a voice is its dial\'s: delivered with its length and language', () => {
    const { usage, on, got } = desk('pro', 'max')
    on('max', () => usage.voiceEnded(sent('a', { seconds: 4.9, lang: 'vi' })))
    // The turn starts from the core, in no dial's input.
    usage.turnStarted('a')
    expect(got()).toEqual(['max used', 'max voice_delivered', 'max voice_lang_vi', 'max voice_short'])
  })

  it.each([[4.99, 'short'], [5, 'middle'], [20, 'middle'], [20.01, 'long']])('%s s is %s', (seconds, length) => {
    const { usage, on, got } = desk('pro')
    on('pro', () => usage.voiceEnded(sent('a', { seconds })))
    expect(got()).toContain(`pro voice_${length}`)
  })

  it.each([[undefined, 'unknown'], ['tlh', 'other'], ['en', 'en']])('a language %s is %s', (lang, name) => {
    const { usage, on, got } = desk('pro')
    on('pro', () => usage.voiceEnded(sent('a', { lang })))
    usage.turnStarted('a')
    expect(got().filter((n) => n.includes('lang'))).toEqual([`pro voice_lang_${name}`])
  })

  it('a voice that failed, was cancelled, or was held behind a turn has its outcome and no language', () => {
    const { usage, on, got, working } = desk('pro')
    on('pro', () => {
      usage.voiceEnded({ outcome: 'failed', code: 'refused', agentId: 'a' })
      usage.voiceEnded({ outcome: 'cancelled', agentId: 'a' })
      working.add('b'); usage.voiceEnded(sent('b', { seconds: 1, lang: 'en' }))
    })
    vi.advanceTimersByTime(10_000)
    expect(got()).toEqual(['pro used', 'pro used', 'pro used', 'pro voice_cancelled', 'pro voice_failed', 'pro voice_failed_refused', 'pro voice_queued', 'pro voice_short'])
  })

  it('a ring is every attached dial\'s; the one that answered has the answer', () => {
    const { usage, on, got } = desk('pro', 'max')
    usage.waitOpened('w', 'a')
    vi.advanceTimersByTime(60_000)
    on('max', () => usage.answeredOnDial('w'))
    usage.waitEnded('w', 'answered')
    expect(got()).toEqual(['max answered_dial_30s_to_2m', 'max rings', 'pro answered_elsewhere_30s_to_2m', 'pro rings'])
  })

  it('answered at the computer, or not at all, is that on each dial', () => {
    const { usage, got } = desk('pro')
    usage.waitOpened('w', 'a'); usage.waitEnded('w', 'answered')
    usage.waitOpened('x', 'a'); usage.waitEnded('x', 'gone')
    vi.advanceTimersByTime(10_000)
    expect(got()).toEqual(['pro answered_elsewhere_under_30s', 'pro answered_none', 'pro rings', 'pro rings'])
  })

  it('words that answer a wait already over are their dial\'s answer', () => {
    const { usage, on, got } = desk('pro', 'max')
    usage.waitOpened('w', 'a')
    vi.advanceTimersByTime(1_000)
    const words = sent('a')
    usage.waitEnded('w', 'answered')
    on('pro', () => usage.voiceEnded(words))
    usage.turnStarted('a')
    expect(got().filter((n) => n.includes('answered'))).toEqual(['max answered_elsewhere_under_30s', 'pro answered_dial_under_30s'])
  })

  it('a question still open as the dial comes back is no second ring, and has its answer', () => {
    const { usage, on, got } = desk('pro')
    usage.waitOpened('w', 'a')
    usage.attached(false); usage.attached(true)
    usage.waitOpened('w', 'a')
    on('pro', () => usage.answeredOnDial('w'))
    usage.waitEnded('w', 'answered')
    expect(got()).toEqual(['pro answered_dial_under_30s', 'pro rings'])
  })

  // A card and an outside agent's prompt are never told again as the dial comes back: only a pane's question is.
  it.each<[string, (d: ReturnType<typeof desk>) => void]>([
    ['its card', ({ usage, on }) => on('pro', () => usage.answeredOnDial('w'))],
    ['a tap on its agent', ({ usage, on }) => on('pro', () => usage.tapped('a'))],
    ['words before its end', ({ usage, on }) => { on('pro', () => usage.voiceEnded(sent('a'))); usage.turnStarted('a') }],
  ])('a ring not told again as the dial comes back is answered on it, by %s', (_, answer) => {
    const d = desk('pro')
    d.usage.waitOpened('w', 'a')
    d.usage.attached(false); d.usage.attached(true)
    answer(d)
    d.usage.waitEnded('w', 'answered')
    vi.advanceTimersByTime(10_000)
    expect(d.got().filter((n) => /answered|rings/.test(n))).toEqual(['pro answered_dial_under_30s', 'pro rings'])
    expect(d.added.filter((n) => n.startsWith('dial_wait_'))).toEqual([])
  })

  it('a ring not told again as the dial comes back is answered on it, by words whose turn starts after its end', () => {
    const { usage, on, got, added } = desk('pro')
    usage.waitOpened('w', 'a')
    usage.attached(false); usage.attached(true)
    vi.advanceTimersByTime(1_000)
    const words = sent('a')
    usage.waitEnded('w', 'answered')
    on('pro', () => usage.voiceEnded(words))
    usage.turnStarted('a')
    vi.advanceTimersByTime(10_000)
    expect(got().filter((n) => n.includes('answered'))).toEqual(['pro answered_dial_under_30s'])
    expect(added.filter((n) => n.startsWith('dial_wait_'))).toEqual([])
  })

  it('a ring answered while its dial is away was answered elsewhere', () => {
    const { usage, got } = desk('pro')
    usage.waitOpened('w', 'a'); usage.waitOpened('x', 'a')
    usage.attached(false)
    vi.advanceTimersByTime(60_000)
    usage.waitEnded('w', 'answered'); usage.waitEnded('x', 'gone')
    expect(got()).toEqual(['pro answered_elsewhere_30s_to_2m', 'pro answered_none', 'pro rings', 'pro rings'])
  })

  it('a question told and never rung is no ring', () => {
    const { usage, got } = desk('pro')
    usage.waitOpened('w', 'a', false, false, false); usage.waitEnded('w', 'gone')
    expect(got()).toEqual([])
  })

  it('a card the limits kept quiet is no ring', () => {
    const { usage, got } = desk('pro')
    usage.waitOpened('w', 'a', true, true); usage.waitEnded('w', 'answered')
    vi.advanceTimersByTime(10_000)
    expect(got()).toEqual([])
  })

  it('counts a press, an open and each agent shown', () => {
    const { usage, on, got } = desk('pro')
    on('pro', () => {
      usage.pressed('allow', 'a')
      usage.opened('a', { outcome: 'ok' }); usage.opened('a', { outcome: 'failed', code: 'not_opened' })
      usage.voiceEnded(sent('a', { card: true }))
    })
    usage.shown('b')
    expect(got()).toEqual(['b codex/orca', 'pro open_failed', 'pro open_ok', 'pro press_allow', 'pro press_reply', 'pro used', 'pro used', 'pro used'])
  })

  it('a press refused counts no reply', () => {
    const { usage, on, got } = desk('pro')
    on('pro', () => usage.voiceEnded({ outcome: 'failed', code: 'refused', agentId: 'a' }))
    expect(got()).not.toContain('pro press_reply')
  })

  it('counts a turn with no dial attached', () => {
    const { usage, account } = rig()
    usage.turned('a')
    expect(account.added).toEqual(['turn'])
  })

  it('nothing of a guest\'s agent is counted', () => {
    const { usage, on, got, account } = desk('pro')
    account.guests.add('a')
    usage.turned('a'); usage.shown('a'); usage.waitOpened('w', 'a')
    on('pro', () => {
      usage.voiceEnded(sent('a', { seconds: 1, lang: 'en', card: true })); usage.opened('a', { outcome: 'ok' })
      usage.pressed('deny', 'a'); usage.answeredOnDial('w')
    })
    usage.turnStarted('a'); usage.waitEnded('w', 'answered')
    expect(got()).toEqual(['pro used', 'pro used'])
  })
})
