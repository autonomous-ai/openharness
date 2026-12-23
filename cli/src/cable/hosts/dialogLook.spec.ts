// The dialog look (#5624): which outside Claude Code and Codex processes have their screen read, in what bounds, and
// what rings. Every process, terminal and pane here is made up and the hosts are fakes that count their calls; the
// screens are takeoverScreens.ts fixtures, never a person's. No test reads this machine's processes or terminals.
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PersonDialog } from '../../engines/facets/screen.js'
import { CLAUDE_TRUST_PROMPT, CODEX_TRUST_PROMPT } from '../../lib/__fixtures__/takeoverScreens.js'
import { BACK_OFF_MIN } from '../../lib/questionController.js'
import type { RunningProcess } from '../../lib/sessionSearch/externals/types.js'
import type { Pane } from './adapter.js'
import {
  type DialogHostId, DialogLook, type DialogLookDeps, type HerdrCandidate, LOOK_MS, LOOK_READS_MAX,
  LOOK_TTYS_MAX, NEVER_MAX, RECORDS_MAX,
} from './dialogLook.js'
import { UNKNOWN_APP } from './hostDetect.js'
import { observedAgentId } from './observed.js'
import type { DialogFound, DialogHost, DialogMiss } from './screenRead.js'

const MINUTE = 60_000
const HOME = '/Users/someone'
const CLAUDE = `${HOME}/.local/share/claude/versions/2.1.351`
const NODE = '/opt/homebrew/bin/node'
const CODEX_JS = '/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js'
const CODEX_NATIVE = '/opt/homebrew/lib/node_modules/@openai/codex/node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/codex/codex'
const KITTY = '/Applications/kitty.app/Contents/MacOS/kitty'
const WEZTERM = '/Applications/WezTerm.app/Contents/MacOS/wezterm-gui'
/** Claude Code at its prompt: no dialog. */
const IDLE = ' ❯ '

/** macOS: `executable` cut to 16 bytes, the whole path beside, a start from ps's lstart. */
const mac = (pid: number, ppid: number, command: string, args: string = command, generation = `ps:${1_765_000_000_000 + pid}`): RunningProcess =>
  ({ pid, ppid, executable: command.slice(0, 16), commandPath: command, args, generation })

/** The tmux server every tmux agent here runs under: on no terminal, so the maker of its panes'. */
const TMUX_SERVER = mac(10, 1, '/opt/homebrew/bin/tmux', 'tmux')

const idOf = (row: RunningProcess, engine: 'claude' | 'codex' = 'claude') =>
  observedAgentId(engine, `process:${row.pid}:${row.generation}`)

interface World {
  rows: RunningProcess[] | null
  /** Each process's terminal as ps names it; none for one on none. */
  ttys: Map<number, string>
  /** What each host's listing answers for a process on that terminal; `no pane` for one it does not hold. */
  panes: Map<string, Pane | DialogMiss>
  /** Each pane's screen; null (or none) for a read that failed. */
  screens: Map<string, string | null>
  listed: Set<number>
  herdr: HerdrCandidate[]
  herdrScreens: Map<string, string | null>
}

function world(): World {
  return { rows: [TMUX_SERVER], ttys: new Map(), panes: new Map(), screens: new Map(), listed: new Set(), herdr: [],
    herdrScreens: new Map() }
}

/** [row] in a tmux pane of its own (`%<pid>`, on `ttys<pid>`), right under the tmux server, showing [screen]. */
function inTmux(w: World, row: RunningProcess, screen: string | null): RunningProcess {
  w.rows!.push(row)
  w.ttys.set(row.pid, `ttys${row.pid}`)
  w.panes.set(`ttys${row.pid}`, { adapter: 'tmux', id: `%${row.pid}` })
  w.screens.set(`%${row.pid}`, screen)
  return row
}

function rig(w: World = world(), over: Partial<DialogLookDeps> = {}) {
  let clock = 0
  const calls = {
    processes: 0,
    tty: [] as number[],
    panes: [] as Array<{ host: DialogHostId; found: DialogFound[] }>,
    reads: [] as string[],
    herdrReads: [] as string[],
    focus: [] as string[],
  }
  const rings: Array<[string, string, string, PersonDialog]> = []
  const clears: Array<[string, string]> = []
  const logs: string[] = []
  /** A test's own answer in place of the world's, or a step before it (a read that takes time). */
  const hooks: {
    panes?: (host: DialogHostId) => void
    read?: (pane: Pane) => Promise<string | null>
    focus?: (pane: Pane) => Promise<boolean | 'refused'>
    tty?: (pid: number) => void
  } = {}
  const host = (id: DialogHostId): DialogHost => ({
    panes: async (found) => {
      calls.panes.push({ host: id, found: [...found] })
      hooks.panes?.(id)
      return new Map(found.map((f) => [f.pid, w.panes.get(f.tty) ?? 'no pane']))
    },
    read: async (pane) => {
      calls.reads.push(pane.id)
      return hooks.read ? hooks.read(pane) : w.screens.get(pane.id) ?? null
    },
    focus: async (pane) => {
      calls.focus.push(pane.id)
      return hooks.focus ? hooks.focus(pane) : true
    },
  })
  const deps: DialogLookDeps = {
    processes: () => {
      calls.processes++
      return w.rows && Promise.resolve(w.rows)
    },
    listed: () => w.listed,
    codexClientUnknown: () => false,
    herdr: () => w.herdr,
    herdrRead: async (pane) => {
      calls.herdrReads.push(pane)
      return w.herdrScreens.get(pane) ?? null
    },
    tty: async (pid) => {
      calls.tty.push(pid)
      hooks.tty?.(pid)
      return w.ttys.get(pid)
    },
    hosts: { tmux: host('tmux'), wezterm: host('wezterm'), kitty: host('kitty') },
    ring: (...ring) => { rings.push(ring) },
    clear: (...clear) => { clears.push(clear) },
    now: () => clock,
    log: (line) => { logs.push(line) },
    ...over,
  }
  return {
    look: new DialogLook(deps), w, calls, rings, clears, logs, hooks,
    at: (ms: number) => { clock = ms },
    advance: (ms: number) => { clock += ms },
  }
}

/** Looks once a minute from [from] to [to] minutes, both in. */
async function looks(r: ReturnType<typeof rig>, from: number, to: number): Promise<void> {
  for (let minute = from; minute <= to; minute++) {
    r.at(minute * MINUTE)
    await r.look.look()
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

const TRUST: [string, PersonDialog] = ['Trust this folder?', 'trust']
/** Codex 0.178.0's own update prompt and sign-in. */
const codexScreen = (name: string) => readFileSync(new URL(`../../engines/codex/__fixtures__/${name}-0.178.0-100x30.txt`, import.meta.url), 'utf8')
const CODEX_UPDATE = codexScreen('update-prompt')
const CODEX_SIGN_IN = codexScreen('sign-in')

beforeEach(() => {
  // An override would name the engine by its path: none here (dialogCandidates.spec.ts).
  vi.stubEnv('PATH', '')
  vi.stubEnv('CLAUDE_PATH', '')
  vi.stubEnv('CODEX_PATH', '')
})
afterEach(() => { vi.unstubAllEnvs() })

describe('DialogLook', () => {
  it('a listed agent is never read: hooked and working, hooked and idle, found by the scan and idle — no tty read, no host listing, no screen read, no row', async () => {
    // Each listed as ObservedSource.listedPids names it, whatever its state: a hooked agent by its process and its
    // hook's caller, Codex from npm by its native child (the caller its hooks name), a scan-found one by its process.
    const w = world()
    inTmux(w, mac(100, 10, CLAUDE), CLAUDE_TRUST_PROMPT)
    inTmux(w, mac(200, 10, NODE, `node ${CODEX_JS}`), CODEX_TRUST_PROMPT)
    w.rows!.push(mac(201, 200, CODEX_NATIVE))
    w.ttys.set(201, 'ttys200')
    inTmux(w, mac(300, 10, CLAUDE), CLAUDE_TRUST_PROMPT)
    const control = inTmux(w, mac(400, 10, CLAUDE), CLAUDE_TRUST_PROMPT)
    w.listed = new Set([100, 201, 300])
    const r = rig(w)

    await r.look.look()

    expect(r.calls.tty).toEqual([400, 10])
    expect(r.calls.panes).toEqual([{ host: 'tmux', found: [{ pid: 400, tty: 'ttys400', window: 400, makers: [10] }] }])
    expect(r.calls.reads).toEqual(['%400'])
    expect(r.rings).toEqual([[idOf(control), `${idOf(control)}:trust:1`, ...TRUST]])

    // A look later, the listed ones are still never read; the control's dialog is read again.
    await looks(r, 1, 1)
    expect(r.calls.tty).toEqual([400, 10])
    expect(r.calls.panes.flatMap(({ found }) => found.map((f) => f.pid))).toEqual([400, 400])
    expect(r.calls.reads).toEqual(['%400', '%400'])
    expect(r.rings).toHaveLength(1)
    expect(r.clears).toEqual([])
  })

  // Codex 0.167+'s daemon runs a listed session whose client TUI is not known yet: any outside Codex may be that one.
  it('while a listed Codex session\'s client is not known, no outside Codex is walked or read; Claude Code is', async () => {
    const w = world()
    const codex = inTmux(w, mac(200, 10, NODE, `node ${CODEX_JS}`), CODEX_TRUST_PROMPT)
    const claude = inTmux(w, mac(100, 10, CLAUDE), CLAUDE_TRUST_PROMPT)
    let unknown = true
    const r = rig(w, { codexClientUnknown: () => unknown })
    await looks(r, 0, 0)
    expect(r.calls.tty).toEqual([100, 10])
    expect(r.calls.reads).toEqual(['%100'])
    expect(r.rings.map(([agentId]) => agentId)).toEqual([idOf(claude)])
    unknown = false
    await looks(r, 1, 1)
    expect(r.rings.map(([agentId]) => agentId)).toEqual([idOf(claude), idOf(codex, 'codex')])
  })

  it('a kind the screen readers add later rings outside a pane with no change here', async () => {
    const w = world()
    const agent = inTmux(w, mac(100, 10, CLAUDE), IDLE)
    const r = rig(w, {
      inspect: () => 'later_kind' as PersonDialog,
      lineOf: (kind) => (kind === ('later_kind' as PersonDialog) ? 'Later line' : undefined),
    })
    await r.look.look()
    expect(r.rings).toEqual([[idOf(agent), `${idOf(agent)}:later_kind:1`, 'Later line', 'later_kind']])
  })

  it('a kind with no line rings nothing, throws nothing, and says so in fixed words', async () => {
    const w = world()
    inTmux(w, mac(100, 10, CLAUDE), IDLE)
    const r = rig(w, { inspect: () => 'later_kind' as PersonDialog })
    await expect(r.look.look()).resolves.toBeUndefined()
    await looks(r, 1, 1)
    expect(r.calls.reads).toEqual(['%100', '%100'])
    expect(r.rings).toEqual([])
    expect(r.logs.filter((line) => !line.startsWith('[dialogs] look'))).toEqual(['[dialogs] tmux · no line'])
  })

  it('an unhooked idle agent is read at its first look, then after 1, 2, 4, 8, 16 and 30 minutes, then every 30: 6 reads its first hour, 2 an hour after', async () => {
    const w = world()
    inTmux(w, mac(100, 10, CLAUDE), IDLE)
    const r = rig(w)
    const readAt: number[] = []
    for (let minute = 0; minute < 180; minute++) {
      const before = r.calls.reads.length
      await looks(r, minute, minute)
      if (r.calls.reads.length > before) readAt.push(minute)
    }
    expect(readAt).toEqual([0, 1, 3, 7, 15, 31, 61, 91, 121, 151])
    expect(readAt.filter((minute) => minute < 60)).toHaveLength(6)
    expect(readAt.filter((minute) => minute >= 60 && minute < 120)).toHaveLength(2)
    expect(readAt.filter((minute) => minute >= 120)).toHaveLength(2)
    // Its terminal is read once: a process keeps its terminal.
    expect(r.calls.tty).toEqual([100, 10])
    expect(BACK_OFF_MIN).toEqual([1, 2, 4, 8, 16, 30])
  })

  it('a dialog is read every look while it shows, and rings once', async () => {
    const w = world()
    const agent = inTmux(w, mac(100, 10, CLAUDE), CLAUDE_TRUST_PROMPT)
    const r = rig(w)
    await looks(r, 0, 4)
    expect(r.calls.reads).toEqual(['%100', '%100', '%100', '%100', '%100'])
    expect(r.rings).toEqual([[idOf(agent), `${idOf(agent)}:trust:1`, ...TRUST]])
    expect(r.logs).toContain('[dialogs] look · 1 found · 1 read · 0 ms')
  })

  // The dial does not take it (#6016). Read every look all the same, so what follows it is not late by a back-off.
  it('Codex at its update prompt has no row and rings nothing; the dialog after it rings at the next look', async () => {
    const w = world()
    const agent = inTmux(w, mac(200, 10, NODE, `node ${CODEX_JS}`), CODEX_UPDATE)
    const r = rig(w)
    await looks(r, 0, 40)
    expect(r.calls.reads).toHaveLength(41)
    expect([r.rings, r.clears, r.look.kept(idOf(agent, 'codex'))]).toEqual([[], [], undefined])
    expect(r.logs.filter((line) => !line.startsWith('[dialogs] look'))).toEqual([])
    w.screens.set('%200', CODEX_SIGN_IN)
    await looks(r, 41, 41)
    expect(r.rings).toEqual([[idOf(agent, 'codex'), `${idOf(agent, 'codex')}:sign_in:1`, 'Sign in', 'sign_in']])
  })

  it('a row of another dialog closes as the update prompt takes its place, and rings anew once that is back', async () => {
    const w = world()
    const agent = inTmux(w, mac(200, 10, NODE, `node ${CODEX_JS}`), CODEX_SIGN_IN)
    const id = idOf(agent, 'codex')
    const r = rig(w)
    await looks(r, 0, 0)
    w.screens.set('%200', CODEX_UPDATE)
    await looks(r, 1, 1)
    expect(r.clears).toEqual([[id, `${id}:sign_in:1`]])
    w.screens.set('%200', CODEX_SIGN_IN)
    await looks(r, 2, 2)
    expect(r.rings.map(([, requestId]) => requestId)).toEqual([`${id}:sign_in:1`, `${id}:sign_in:2`])
  })

  it('two reads with no dialog close its row; one does not', async () => {
    const w = world()
    const agent = inTmux(w, mac(100, 10, CLAUDE), CLAUDE_TRUST_PROMPT)
    const r = rig(w)
    await looks(r, 0, 0)
    w.screens.set('%100', IDLE)
    await looks(r, 1, 1)
    expect(r.clears).toEqual([])
    await looks(r, 2, 2)
    expect(r.clears).toEqual([[idOf(agent), `${idOf(agent)}:trust:1`]])
    expect(r.logs).toContain('[dialogs] closed · read')
    // The back-off starts again at 1 minute: read at 3, then 2 minutes after, at 5.
    await looks(r, 3, 4)
    expect(r.calls.reads).toHaveLength(4)
    // A dialog that comes back after its row closed rings as a new one.
    w.screens.set('%100', CLAUDE_TRUST_PROMPT)
    await looks(r, 5, 5)
    expect(r.calls.reads).toHaveLength(5)
    expect(r.rings.map(([, requestId]) => requestId)).toEqual([`${idOf(agent)}:trust:1`, `${idOf(agent)}:trust:2`])
  })

  it('a failed read counts as one with no dialog', async () => {
    const w = world()
    const agent = inTmux(w, mac(100, 10, CLAUDE), CLAUDE_TRUST_PROMPT)
    const r = rig(w)
    await looks(r, 0, 0)
    w.screens.set('%100', null)
    await looks(r, 1, 1)
    expect(r.clears).toEqual([])
    await looks(r, 2, 2)
    expect(r.clears).toEqual([[idOf(agent), `${idOf(agent)}:trust:1`]])
    expect(r.logs.filter((line) => line === '[dialogs] tmux · not read')).toHaveLength(1)
  })

  it('its process exiting closes its row; a pid used again is another agent', async () => {
    const w = world()
    const first = inTmux(w, mac(100, 10, CLAUDE), CLAUDE_TRUST_PROMPT)
    const r = rig(w)
    await looks(r, 0, 0)
    w.rows = w.rows!.filter((row) => row.pid !== 100)
    await looks(r, 1, 1)
    expect(r.clears).toEqual([[idOf(first), `${idOf(first)}:trust:1`]])
    expect(r.logs).toContain('[dialogs] closed · exit')
    expect(r.calls.reads).toHaveLength(1)

    const again = inTmux(w, mac(100, 10, CLAUDE, CLAUDE, 'ps:1765000009999'), CLAUDE_TRUST_PROMPT)
    await looks(r, 2, 2)
    expect(idOf(again)).not.toBe(idOf(first))
    expect(r.rings.map(([agentId]) => agentId)).toEqual([idOf(first), idOf(again)])
  })

  it('a hook or the scan listing it closes its row at recheck, and it is never read again', async () => {
    const w = world()
    const claude = inTmux(w, mac(100, 10, CLAUDE), CLAUDE_TRUST_PROMPT)
    const codex = inTmux(w, mac(200, 10, NODE, `node ${CODEX_JS}`), CODEX_TRUST_PROMPT)
    w.rows!.push(mac(201, 200, CODEX_NATIVE))
    const r = rig(w)
    await looks(r, 0, 0)
    expect(r.rings.map(([agentId]) => agentId)).toEqual([idOf(claude), idOf(codex, 'codex')])
    const ttys = r.calls.tty.length

    // The scan lists Claude Code; Codex's first hook names its native child.
    w.listed = new Set([100, 201])
    r.look.recheck()
    expect(r.clears).toEqual([[idOf(claude), `${idOf(claude)}:trust:1`], [idOf(codex, 'codex'), `${idOf(codex, 'codex')}:trust:1`]])
    expect(r.logs.filter((line) => line === '[dialogs] closed · listed')).toHaveLength(2)

    await looks(r, 1, 40)
    expect(r.calls.reads).toHaveLength(2)
    expect(r.calls.tty).toHaveLength(ttys)
    expect(r.calls.panes).toHaveLength(1)
  })

  it('a listed process below it closes its row at recheck, one the look that made its record did not see too', async () => {
    const w = world()
    const codex = inTmux(w, mac(200, 10, NODE, `node ${CODEX_JS}`), CODEX_TRUST_PROMPT)
    const claude = inTmux(w, mac(100, 10, CLAUDE), CLAUDE_TRUST_PROMPT)
    w.rows!.push(mac(101, 100, '/bin/zsh', '/bin/zsh -c hook'))
    const r = rig(w)
    await looks(r, 0, 0)
    expect(r.rings.map(([agentId]) => agentId)).toEqual([idOf(codex, 'codex'), idOf(claude)])
    // npm's launcher starts Codex's native child after the look that made its record: the next look's table has it.
    w.rows!.push(mac(201, 200, CODEX_NATIVE))
    await looks(r, 1, 1)
    // Codex's first hook names its native child, Claude Code's a shell below it.
    w.listed = new Set([201, 101])
    r.look.recheck()
    expect(r.clears).toEqual([
      [idOf(codex, 'codex'), `${idOf(codex, 'codex')}:trust:1`],
      [idOf(claude), `${idOf(claude)}:trust:1`],
    ])
    await looks(r, 2, 40)
    expect(r.calls.reads).toHaveLength(4)
  })

  // Every hook rechecks (devices.ts): with nothing held, it asks no list at all.
  it('recheck asks no list while it holds nothing, the listed processes only for a process and herdr\'s only for a herdr agent', async () => {
    const w = world()
    const asked = { listed: 0, herdr: 0 }
    const r = rig(w, {
      listed: () => { asked.listed++; return w.listed },
      herdr: () => { asked.herdr++; return w.herdr },
    })
    const rechecked = () => {
      const before = { ...asked }
      r.look.recheck()
      return [asked.listed - before.listed, asked.herdr - before.herdr]
    }
    expect(rechecked()).toEqual([0, 0])
    w.herdr = [{ agentId: 'herdr-agent-1', engine: 'claude', pane: 'w1-1', working: false }]
    await looks(r, 0, 0)
    expect(rechecked()).toEqual([0, 1])
    w.herdr = []
    inTmux(w, mac(100, 10, CLAUDE), IDLE)
    await looks(r, 1, 1)
    expect(rechecked()).toEqual([1, 0])
  })

  it('a look reads at most 8 screens and 16 ttys; the rest wait for the next look', async () => {
    const w = world()
    const agents = Array.from({ length: 20 }, (_, i) => inTmux(w, mac(100 + i, 10, CLAUDE), IDLE))
    const r = rig(w)
    expect([LOOK_READS_MAX, LOOK_TTYS_MAX]).toEqual([8, 16])
    const read = new Set<string>()
    for (let minute = 0; minute < 3; minute++) {
      const [ttys, reads] = [r.calls.tty.length, r.calls.reads.length]
      await looks(r, minute, minute)
      expect(r.calls.tty.length - ttys).toBeLessThanOrEqual(16)
      expect(r.calls.reads.length - reads).toBeLessThanOrEqual(8)
      if (minute === 0) expect([r.calls.tty.length, r.calls.reads.length]).toEqual([16, 8])
      for (const id of r.calls.reads) read.add(id)
    }
    expect([...read].sort()).toEqual(agents.map((agent) => `%${agent.pid}`).sort())
  })

  it('takes the terminals the process list names from it, and asks for none of them', async () => {
    const w = world()
    inTmux(w, { ...mac(100, 10, CLAUDE), tty: 'ttys100' }, IDLE)
    w.rows![0] = { ...w.rows![0], tty: null }
    const r = rig(w)
    await r.look.look()
    expect(r.calls.reads).toEqual(['%100'])
    expect(r.calls.tty).toEqual([])
  })

  it('a look reads nothing once 20 s have passed since it began', async () => {
    expect(LOOK_MS).toBe(20_000)
    const w = world()
    for (let i = 0; i < 8; i++) inTmux(w, mac(100 + i, 10, CLAUDE), IDLE)
    // Screens that take 3 s each: read at 0, 3, … 18 s; none begins at 21 s.
    const r = rig(w)
    r.hooks.read = async (pane) => {
      r.advance(3_000)
      return w.screens.get(pane.id) ?? null
    }
    await r.look.look()
    expect(r.calls.reads).toEqual(['%100', '%101', '%102', '%103', '%104', '%105', '%106'])
    expect(r.logs).toContain('[dialogs] look · 0 found · 7 read · 21000 ms')
    // The one left is read first at the next look.
    r.at(MINUTE)
    await r.look.look()
    expect(r.calls.reads[7]).toBe('%107')

    // Terminals that take 3 s each to read: 7 of them by 21 s, and then no pane is listed and no screen read.
    const t = rig(w)
    t.hooks.tty = () => { t.advance(3_000) }
    await t.look.look()
    expect(t.calls.tty).toHaveLength(7)
    expect(t.calls.panes).toEqual([])
    expect(t.calls.reads).toEqual([])
  })

  // 70 at once churned the records (8 screens and 16 terminals read every look, no ring): the cap now holds the ones kept.
  it('past 64 kept, no more is kept until one goes: the ones kept ring and back off, and nothing is said twice', async () => {
    expect(RECORDS_MAX).toBe(64)
    const w = world()
    const shown = inTmux(w, mac(100, 10, CLAUDE), CLAUDE_TRUST_PROMPT)
    const idle = Array.from({ length: 69 }, (_, i) => inTmux(w, mac(101 + i, 10, CLAUDE), IDLE))
    const r = rig(w)
    let minute = 0
    const readAt = new Map<string, number[]>()
    r.hooks.read = async (pane) => {
      readAt.set(pane.id, [...readAt.get(pane.id) ?? [], minute])
      return w.screens.get(pane.id) ?? null
    }
    for (; minute <= 120; minute++) await looks(r, minute, minute)

    expect(r.rings).toEqual([[idOf(shown), `${idOf(shown)}:trust:1`, ...TRUST]])
    expect(r.clears).toEqual([])
    // Each kept process's terminal is read once: it and the tmux server.
    expect(r.calls.tty).toHaveLength(2 * RECORDS_MAX)
    // Each idle one kept is read on its back-off from its first read, never sooner; the six past 64 are not read.
    const kept = idle.slice(0, RECORDS_MAX - 1)
    for (const row of kept) {
      const at = readAt.get(`%${row.pid}`)!
      expect(at.length).toBeGreaterThanOrEqual(7)
      at.slice(1).forEach((read, step) => {
        expect(read - at[step]).toBeGreaterThanOrEqual(BACK_OFF_MIN[Math.min(step, BACK_OFF_MIN.length - 1)])
      })
    }
    expect(idle.slice(RECORDS_MAX - 1).filter((row) => readAt.has(`%${row.pid}`))).toEqual([])
    expect(r.logs.filter((line) => !line.startsWith('[dialogs] look'))).toEqual(['[dialogs] full'])

    // One goes: the next left out is kept, and read.
    w.rows = w.rows!.filter((row) => row.pid !== shown.pid)
    await looks(r, minute, minute)
    expect(r.clears).toEqual([[idOf(shown), `${idOf(shown)}:trust:1`]])
    expect(readAt.get(`%${idle[RECORDS_MAX - 1].pid}`)).toEqual([minute])
    expect(r.logs.filter((line) => !line.startsWith('[dialogs] look'))).toEqual(['[dialogs] full', '[dialogs] closed · exit'])
  })

  it('a process never read takes no place among the 64, and is not walked again while it runs', async () => {
    const w = world()
    // 70 in Zellij, which a tmux pane started: its own server made their terminals.
    w.rows!.push(mac(60, 10, '/opt/homebrew/bin/zellij', 'zellij'))
    for (let i = 0; i < 70; i++) {
      w.rows!.push(mac(1000 + i, 60, CLAUDE))
      w.ttys.set(1000 + i, `ttys${1000 + i}`)
    }
    const shown = inTmux(w, mac(100, 10, CLAUDE), CLAUDE_TRUST_PROMPT)
    const r = rig(w)
    await looks(r, 0, 20)
    expect(r.rings.map(([agentId]) => agentId)).toEqual([idOf(shown)])
    // Each walked once: it and Zellij's server, it and tmux's.
    expect(r.calls.tty).toHaveLength(2 * 71)
    await looks(r, 21, 40)
    expect(r.calls.tty).toHaveLength(2 * 71)
  })

  it('at most 256 processes never read are kept, the oldest forgotten first and walked again: one a look past it', async () => {
    expect(NEVER_MAX).toBe(256)
    const w = world()
    w.rows!.push(mac(60, 10, '/opt/homebrew/bin/zellij', 'zellij'))
    for (let i = 0; i <= NEVER_MAX; i++) {
      w.rows!.push(mac(2000 + i, 60, CLAUDE))
      w.ttys.set(2000 + i, `ttys${2000 + i}`)
    }
    const r = rig(w)
    // 257 walks of two terminals each, 16 terminals a look.
    await looks(r, 0, 40)
    for (let minute = 41; minute <= 45; minute++) {
      const before = r.calls.tty.length
      await looks(r, minute, minute)
      expect(r.calls.tty.length - before).toBe(2)
    }
  })

  // Each dial's going clears the look: what it never reads is still known at the next dial's first look.
  it('a process never read is not walked again after a clear: neither its terminal nor Harness\'s own pane', async () => {
    const w = world()
    w.rows!.push(mac(60, 10, '/opt/homebrew/bin/zellij', 'zellij'), mac(61, 60, CLAUDE))
    w.ttys.set(61, 'ttys061')
    inTmux(w, mac(102, 10, CLAUDE), IDLE)
    w.panes.set('ttys102', 'harness')
    const r = rig(w)
    await looks(r, 0, 0)
    expect(r.calls.tty).toEqual([61, 60, 102, 10])
    expect(r.calls.panes).toHaveLength(1)
    r.look.clear()
    await looks(r, 1, 1)
    expect(r.calls.tty).toEqual([61, 60, 102, 10])
    expect(r.calls.panes).toHaveLength(1)
    expect(r.logs).toEqual(['[dialogs] tmux · harness'])
  })

  it('the screen\'s words are in no log line, ring, kept agent or thrown error', async () => {
    const MARKER = 'marker-5624-not-for-logs'
    const w = world()
    const agent = inTmux(w, mac(100, 10, CLAUDE), CLAUDE_TRUST_PROMPT.replace('/tmp/project', `/tmp/${MARKER}`))
    inTmux(w, mac(101, 10, CLAUDE), `${IDLE}${MARKER}`)
    inTmux(w, mac(102, 10, CLAUDE), `${MARKER} breaks its reader`)
    const r = rig(w, {
      inspect: (_engine, screen) => {
        if (screen.includes('breaks its reader')) throw new Error(`could not read: ${screen}`)
        return screen.includes('Accessing workspace') ? 'trust' : null
      },
    })
    await expect(looks(r, 0, 2)).resolves.toBeUndefined()
    expect(r.rings).toEqual([[idOf(agent), `${idOf(agent)}:trust:1`, ...TRUST]])
    const out = JSON.stringify({ logs: r.logs, rings: r.rings, clears: r.clears, kept: r.look.kept(idOf(agent)) })
    expect(out).not.toContain(MARKER)
    expect(r.logs).toContain('[dialogs] tmux · not read')
  })

  it('one log line a process for each host and cause', async () => {
    const w = world()
    inTmux(w, mac(100, 10, CLAUDE), IDLE)
    w.panes.set('ttys100', 'no pane')
    inTmux(w, mac(101, 10, CLAUDE), IDLE)
    w.panes.set('ttys101', 'no pane')
    inTmux(w, mac(102, 10, CLAUDE), IDLE)
    w.panes.set('ttys102', 'harness')
    // kitty with remote control off: no socket to ask.
    w.rows!.push(mac(20, 1, KITTY), mac(21, 20, '/bin/zsh', '-zsh'), mac(22, 21, CLAUDE))
    w.ttys.set(21, 'ttys022').set(22, 'ttys022')
    w.panes.set('ttys022', 'no socket')
    const r = rig(w)
    await looks(r, 0, 7)
    expect(r.logs).toEqual([
      '[dialogs] tmux · no pane',
      '[dialogs] tmux · no pane',
      '[dialogs] tmux · harness',
      '[dialogs] kitty · no socket',
    ])
    // Harness's own pane is never listed again; the others are, on their back-off (minutes 0, 1, 3 and 7).
    const listedFor = (pid: number) => r.calls.panes.filter(({ found }) => found.some((f) => f.pid === pid)).length
    expect([listedFor(100), listedFor(101), listedFor(102), listedFor(22)]).toEqual([4, 4, 1, 4])
    expect(r.calls.reads).toEqual([])
  })

  it('a herdr agent with no session is read through herdr and rings under herdr\'s id; a working or named one is not', async () => {
    const w = world()
    w.herdr = [
      { agentId: 'herdr-agent-1', engine: 'claude', pane: 'w1-1', working: false },
      { agentId: 'herdr-agent-2', engine: 'codex', pane: 'w1-2', working: true },
    ]
    w.herdrScreens.set('w1-1', CLAUDE_TRUST_PROMPT).set('w1-2', CODEX_TRUST_PROMPT)
    const r = rig(w)
    await looks(r, 0, 0)
    expect(r.calls.herdrReads).toEqual(['w1-1'])
    expect(r.rings).toEqual([['herdr-agent-1', 'herdr-agent-1:trust:1', ...TRUST]])
    // herdr's own source lists it: a tap reaches it there, not here.
    expect(r.look.kept('herdr-agent-1')).toBeUndefined()

    // Its first hook names it: herdr lists it with a session, no longer among these.
    w.herdr = [w.herdr[1]]
    await looks(r, 1, 1)
    expect(r.clears).toEqual([['herdr-agent-1', 'herdr-agent-1:trust:1']])
    expect(r.logs).toContain('[dialogs] closed · listed')
    expect(r.calls.herdrReads).toEqual(['w1-1'])
  })

  it('a herdr agent herdr says works keeps its record and is not read: its back-off goes on, and a row it had closes as working', async () => {
    const w = world()
    const agent: HerdrCandidate = { agentId: 'herdr-agent-1', engine: 'claude', pane: 'w1-1', working: false }
    // Every read fails: counted as one with no dialog, and said once.
    const r = rig(w)
    const readAt: number[] = []
    for (let minute = 0; minute < 60; minute++) {
      w.herdr = [{ ...agent, working: minute % 2 === 1 }]
      const before = r.calls.herdrReads.length
      await looks(r, minute, minute)
      if (r.calls.herdrReads.length > before) readAt.push(minute)
    }
    expect(readAt).toEqual([0, 2, 4, 8, 16, 32])
    expect(r.logs.filter((line) => !line.startsWith('[dialogs] look'))).toEqual(['[dialogs] herdr · not read'])

    // At its dialog, then answered: herdr says it works, and its row closes at the recheck herdr's change makes. Back at
    // a dialog, it rings as another one.
    const d = rig(w)
    w.herdr = [agent]
    w.herdrScreens.set('w1-1', CLAUDE_TRUST_PROMPT)
    await looks(d, 0, 0)
    w.herdr = [{ ...agent, working: true }]
    d.look.recheck()
    expect(d.clears).toEqual([['herdr-agent-1', 'herdr-agent-1:trust:1']])
    expect(d.logs).toContain('[dialogs] closed · working')
    w.herdr = [agent]
    await looks(d, 1, 1)
    expect(d.rings.map(([, requestId]) => requestId)).toEqual(['herdr-agent-1:trust:1', 'herdr-agent-1:trust:2'])
  })

  it('clear closes every row, and a look under way rings nothing after it', async () => {
    const w = world()
    const shown = inTmux(w, mac(100, 10, CLAUDE), CLAUDE_TRUST_PROMPT)
    const r = rig(w)
    await looks(r, 0, 0)
    expect(r.rings).toHaveLength(1)

    const later = inTmux(w, mac(101, 10, CLAUDE), CLAUDE_TRUST_PROMPT)
    const reached = deferred<void>()
    const screen = deferred<string | null>()
    r.hooks.read = async (pane) => {
      if (pane.id !== '%101') return w.screens.get(pane.id) ?? null
      reached.resolve()
      return screen.promise
    }
    r.at(MINUTE)
    const under = r.look.look()
    await reached.promise
    r.look.clear()
    expect(r.clears).toEqual([[idOf(shown), `${idOf(shown)}:trust:1`]])
    expect(r.logs).toContain('[dialogs] closed · dial')
    // A look after the clear starts anew, not joined to the one it ended.
    const processes = r.calls.processes
    const next = r.look.look()
    expect(r.calls.processes).toBe(processes + 1)
    r.look.clear()
    await next
    screen.resolve(CLAUDE_TRUST_PROMPT)
    await under
    expect(r.rings).toHaveLength(1)
    expect(r.look.kept(idOf(shown))).toBeUndefined()
    expect(r.look.kept(idOf(later))).toBeUndefined()
  })

  it('kept names a process at a dialog with its host, focus taps its pane through that host, and once its row closes it keeps none', async () => {
    const w = world()
    const agent = inTmux(w, mac(100, 10, CLAUDE), CLAUDE_TRUST_PROMPT)
    const idle = inTmux(w, mac(101, 10, CLAUDE), IDLE)
    const r = rig(w)
    r.at(5_000)
    await r.look.look()
    expect(r.look.list()).toEqual([])
    expect(r.look.id).toBe('dialogs')
    const kept = r.look.kept(idOf(agent))
    expect(kept).toEqual({
      id: idOf(agent), engine: 'claude', name: 'claude', host: 'tmux', app: UNKNOWN_APP, state: 'needs-you',
      lastActivityAt: 5_000, unseenDone: false,
    })
    expect(r.look.kept(idOf(idle))).toBeUndefined()
    expect(r.look.capabilities()).toEqual({ status: true, voice: false, focus: true, answer: false })

    await expect(r.look.focus(kept!, () => true)).resolves.toBe(true)
    expect(r.calls.focus).toEqual(['%100'])
    await expect(r.look.focus(kept!, () => false)).resolves.toBe('superseded')
    expect(r.calls.focus).toEqual(['%100'])

    w.screens.set('%100', IDLE)
    await looks(r, 1, 2)
    expect(r.clears).toHaveLength(1)
    expect(r.look.kept(idOf(agent))).toBeUndefined()
    await expect(r.look.focus(kept!, () => true)).resolves.toBe(false)
    expect(r.calls.focus).toEqual(['%100'])
  })

  it('a refused or failed focus is not a tap that opened', async () => {
    const w = world()
    const agent = inTmux(w, mac(100, 10, CLAUDE), CLAUDE_TRUST_PROMPT)
    const r = rig(w)
    await r.look.look()
    const kept = r.look.kept(idOf(agent))!
    r.hooks.focus = async () => 'refused'
    await expect(r.look.focus(kept, () => true)).resolves.toBe(false)
  })

  it('a host that rejects costs the others nothing: what it lists or reads is not read, and a tap it rejects on did not open', async () => {
    // The error may carry the screen's words: it is dropped unread.
    const MARKER = 'marker-5624-not-for-logs'
    const w = world()
    inTmux(w, mac(100, 10, CLAUDE), CLAUDE_TRUST_PROMPT)
    w.rows!.push(mac(30, 1, WEZTERM), mac(31, 30, '/bin/zsh', '-zsh'), mac(32, 31, CLAUDE))
    w.ttys.set(31, 'ttys032').set(32, 'ttys032')
    w.panes.set('ttys032', { adapter: 'wezterm', id: '7' })
    w.screens.set('7', CLAUDE_TRUST_PROMPT)
    const kitty = mac(22, 21, CLAUDE)
    w.rows!.push(mac(20, 1, KITTY), mac(21, 20, '/bin/zsh', '-zsh'), kitty)
    w.ttys.set(21, 'ttys022').set(22, 'ttys022')
    w.panes.set('ttys022', { adapter: 'kitty', id: 'pid:21@unix:/tmp/kitty' })
    w.screens.set('pid:21@unix:/tmp/kitty', CLAUDE_TRUST_PROMPT)
    w.herdr = [{ agentId: 'herdr-agent-1', engine: 'claude', pane: 'w1-1', working: false }]
    const fail = (): never => { throw new Error(MARKER) }
    const r = rig(w, { herdrRead: async () => fail() })
    r.hooks.panes = (host) => { if (host === 'tmux') fail() }
    r.hooks.read = async (pane) => (pane.id === '7' ? fail() : w.screens.get(pane.id) ?? null)
    r.hooks.focus = async () => fail()

    await expect(r.look.look()).resolves.toBeUndefined()
    expect(r.calls.reads).toEqual(['7', 'pid:21@unix:/tmp/kitty'])
    expect(r.rings.map(([agentId]) => agentId)).toEqual([idOf(kitty)])
    expect(r.logs).toEqual(expect.arrayContaining(['[dialogs] tmux · not read', '[dialogs] wezterm · not read', '[dialogs] herdr · not read']))
    await expect(r.look.focus(r.look.kept(idOf(kitty))!, () => true)).resolves.toBe(false)
    expect(r.logs.join('\n')).not.toContain(MARKER)
  })

  it('one look at a time', async () => {
    const w = world()
    inTmux(w, mac(100, 10, CLAUDE), CLAUDE_TRUST_PROMPT)
    const list = deferred<readonly RunningProcess[]>()
    let asked = 0
    const r = rig(w, { processes: () => { asked++; return list.promise } })
    const first = r.look.look()
    const second = r.look.look()
    expect(asked).toBe(1)
    list.resolve(w.rows!)
    await Promise.all([first, second])
    expect(r.calls.reads).toEqual(['%100'])
    await r.look.look()
    expect(asked).toBe(2)
  })

  it('no process list: nothing read', async () => {
    const w = world()
    inTmux(w, mac(100, 10, CLAUDE), CLAUDE_TRUST_PROMPT)
    w.herdr = [{ agentId: 'herdr-agent-1', engine: 'claude', pane: 'w1-1', working: false }]
    w.herdrScreens.set('w1-1', CLAUDE_TRUST_PROMPT)
    w.rows = null
    const r = rig(w)
    await r.look.look()
    expect(r.calls).toMatchObject({ tty: [], panes: [], reads: [], herdrReads: [] })
    expect(r.rings).toEqual([])
    // A list that failed is none either.
    const failed = rig(w, { processes: () => Promise.reject(new Error('ps failed')) })
    await expect(failed.look.look()).resolves.toBeUndefined()
    expect(failed.calls).toMatchObject({ tty: [], panes: [], reads: [], herdrReads: [] })
  })

  it('a process on no terminal, or on one no tmux, WezTerm or kitty made, is never read', async () => {
    const w = world()
    // In iTerm2: no host the look reads among its parents, so not even its terminal is read.
    w.rows!.push(mac(40, 1, '/Applications/iTerm.app/Contents/MacOS/iTerm2'), mac(41, 40, CLAUDE))
    w.ttys.set(41, 'ttys041')
    // Under tmux's server but on no terminal.
    w.rows!.push(mac(50, 10, CLAUDE))
    // In Zellij, which a tmux pane started: its own server made the terminal.
    w.rows!.push(mac(60, 10, '/opt/homebrew/bin/zellij', 'zellij'), mac(61, 60, CLAUDE))
    w.ttys.set(61, 'ttys061')
    const r = rig(w)
    await looks(r, 0, 40)
    expect(r.calls.tty).toEqual([50, 61, 60])
    expect(r.calls.panes).toEqual([])
    expect(r.calls.reads).toEqual([])
  })

  it('a terminal whose read failed is read again at the next look', async () => {
    const w = world()
    inTmux(w, mac(100, 10, CLAUDE), CLAUDE_TRUST_PROMPT)
    const r = rig(w)
    // ps past its 1 s under load (readTtyName rejects): not a terminal no host made.
    r.hooks.tty = () => { throw new Error('tty not read') }
    await looks(r, 0, 0)
    expect(r.calls.reads).toEqual([])
    r.hooks.tty = undefined
    await looks(r, 1, 1)
    expect(r.calls.reads).toEqual(['%100'])
  })

  // kitty's adapter asks each maker's listening socket: one of another program (systemd --user, an IPC socket, ssh-agent,
  // a tmux server) would be sent kitty's `get-text`.
  it('a kitty with remote control off under a program listening on a socket of ours: kitty alone is asked, and has no socket', async () => {
    const w = world()
    w.rows!.push(mac(5, 1, '/usr/lib/systemd/systemd', 'systemd --user'), mac(20, 5, KITTY), mac(21, 20, '/bin/zsh', '-zsh'),
      mac(22, 21, CLAUDE))
    w.ttys.set(21, 'ttys022').set(22, 'ttys022')
    w.panes.set('ttys022', 'no socket')
    const r = rig(w)
    await r.look.look()
    expect(r.calls.panes).toEqual([{ host: 'kitty', found: [{ pid: 22, tty: 'ttys022', window: 21, makers: [20] }] }])
    expect(r.logs).toEqual(['[dialogs] kitty · no socket'])
    expect(r.calls.reads).toEqual([])
  })

  it('on macOS, with comm cut to 16 bytes and its whole path in commandPath, kitty and WezTerm are still found', async () => {
    const w = world()
    // kitty's window made by a kitty helper below the kitty that listens.
    w.rows!.push(mac(19, 1, KITTY), mac(20, 19, KITTY), mac(21, 20, '/bin/zsh', '-zsh'), mac(22, 21, CLAUDE))
    w.ttys.set(21, 'ttys022').set(22, 'ttys022')
    w.panes.set('ttys022', { adapter: 'kitty', id: 'pid:21@unix:/tmp/kitty' })
    w.screens.set('pid:21@unix:/tmp/kitty', CLAUDE_TRUST_PROMPT)
    w.rows!.push(mac(30, 1, WEZTERM), mac(31, 30, '/bin/zsh', '-zsh'), mac(32, 31, CLAUDE))
    w.ttys.set(31, 'ttys032').set(32, 'ttys032')
    w.panes.set('ttys032', { adapter: 'wezterm', id: '7' })
    w.screens.set('7', CLAUDE_TRUST_PROMPT)
    expect(w.rows!.find((row) => row.pid === 20)!.executable).toBe('/Applications/ki')
    const r = rig(w)
    await r.look.look()
    expect(r.calls.panes).toEqual([
      { host: 'kitty', found: [{ pid: 22, tty: 'ttys022', window: 21, makers: [20, 19] }] },
      { host: 'wezterm', found: [{ pid: 32, tty: 'ttys032', window: 31, makers: [30] }] },
    ])
    expect(r.calls.reads).toEqual(['pid:21@unix:/tmp/kitty', '7'])
    expect(r.rings).toHaveLength(2)
  })
})
