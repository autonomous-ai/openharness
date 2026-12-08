import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { HELD_OUT, MAIN, scenario, scenariosFor, titleOf } from './catalog.js'
import { evaluate } from './checks.js'
import { runScenario } from './runner.js'
import { agentIdOf, DEVICES, DIMENSIONS_OF, hookHandle, orcaTerminalHandle, pageId, sessionPages, STEP_KINDS, THRESHOLDS, type Check, type CheckKind,
  type EvalDriver, type Platform, type Scenario, type Seen, type SessionKey, type Step, type StepKind } from './types.js'

const ALL = [...MAIN, ...HELD_OUT]
const byId = (id: string): Scenario => ALL.find((s) => s.id === id)!
const PLATFORMS: Platform[] = ['darwin', 'win32', 'linux']

/** The lines of `text` that make a scenario round-only with no `//` comment on them or on the line above: parity is the
 *  rule, so each exception says why. */
function unexplainedRoundOnly(text: string): number[] {
  const lines = text.split('\n')
  return lines.flatMap((line, i) => (/devices:\s*\[\s*['"]round['"]\s*\]/.test(line)
    && !line.includes('//') && !(lines[i - 1] ?? '').trimStart().startsWith('//') ? [i + 1] : []))
}

describe('the catalog by device', () => {
  it('scenario() passes devices through, and leaves them unset by default', () => {
    const plain = scenario({ id: 'T1', app: 'claude', title: 'Eval', dims: ['D1'], sessions: [], steps: [], checks: [], probes: [] })
    expect('devices' in plain).toBe(false)
    expect(scenario({ ...plain, devices: ['pro'] }).devices).toEqual(['pro'])
  })

  it('on the round, each platform\'s tier A list is the tier and platform\'s, as before the Pro', () => {
    for (const p of PLATFORMS) {
      const today = ALL.filter((s) => s.tiers.includes('a') && s.platforms.includes(p) && (s.devices ?? DEVICES).includes('round'))
      expect(scenariosFor('a', p).map((s) => s.id), p).toEqual(today.map((s) => s.id))
      expect(scenariosFor('a', p, 'round').map((s) => s.id), p).toEqual(today.map((s) => s.id))
    }
  })

  it('on the Pro, tier A holds every scenario of the tier and platform whose devices are unset or name the Pro', () => {
    for (const p of PLATFORMS) {
      const pro = ALL.filter((s) => s.tiers.includes('a') && s.platforms.includes(p) && (s.devices ?? DEVICES).includes('pro'))
      expect(scenariosFor('a', p, 'pro').map((s) => s.id), p).toEqual(pro.map((s) => s.id))
      expect(pro.filter((s) => s.devices === undefined).length, p).toBeGreaterThan(0)
    }
  })

  it('the Pro has no tier B scenario', () => {
    // Ids alone, so a failure never prints a held-out scenario.
    for (const p of PLATFORMS) expect(scenariosFor('b', p, 'pro').map((s) => s.id), p).toEqual([])
  })

  it('every public scenario\'s devices, when set, are known devices, at least one', () => {
    for (const s of MAIN) {
      if (s.devices === undefined) continue
      expect(s.devices.length, s.id).toBeGreaterThan(0)
      for (const d of s.devices) expect(DEVICES.includes(d), `${s.id} ${d}`).toBe(true)
    }
  })

  it('every scenario that runs on the round costs a D dimension first: its waits and errors score that one there', () => {
    const offP = (s: Scenario): boolean => (s.devices ?? DEVICES).includes('round') && !DIMENSIONS_OF.round.includes(s.dims[0]!)
    expect(MAIN.filter(offP).map((s) => s.id)).toEqual([])
    // Counted, never named: a failure prints no held-out scenario.
    expect(HELD_OUT.filter(offP).length).toBe(0)
  })

  it('a round-only line with no comment on it or above it is caught', () => {
    expect(unexplainedRoundOnly("  // The Pro has no carousel.\n  devices: ['round'],\n  devices: ['round'], // no carousel\n  x,\n  devices: [\"round\"],"))
      .toEqual([5])
  })

  it('each round-only scenario in the catalog and the apps\' files says why in a comment', () => {
    // The file names alone pick the files: heldOut.ts matches neither, and is never opened here.
    const files = readdirSync(new URL('.', import.meta.url)).filter((name) => name === 'catalog.ts' || /^[a-z]+Scenarios\.ts$/.test(name))
    expect(files).toContain('catalog.ts')
    expect(files).toContain('orcaScenarios.ts')
    for (const name of files) expect(unexplainedRoundOnly(readFileSync(new URL(`./${name}`, import.meta.url), 'utf8')), name).toEqual([])
  })
})

/** The session keys a step names. */
function stepKeys(step: Step): SessionKey[] {
  switch (step.kind) {
    case 'claude.write': return step.sessions
    case 'codex.write': return [...step.sessions, ...step.archived ?? [], ...Object.keys(step.names ?? {}), ...Object.keys(step.ages ?? {})]
    case 'hook': case 'attach': case 'tap': case 'swipe': case 'editor.focus': case 'editor.closeTerminal':
    case 'orca.focus': case 'orca.close': case 'tmux.detach': case 'tmux.attach': case 'tmux.selectPane': case 'herdr.focus':
      return [step.session]
    case 'editor.window': return [...step.terminals ?? [], ...step.active === null ? [] : [step.active]]
    case 'orca.layout': return Object.keys(step.renamed ?? {})
    case 'voice': return [step.target]
    default: return []
  }
}
/** The session keys a check names. */
function checkKeys(check: Check): SessionKey[] {
  switch (check.kind) {
    case 'ring': return [...check.expect, ...check.apart ?? []]
    case 'focus': case 'open': case 'state': case 'voice': case 'refused': case 'recap': case 'scroll': return [check.session]
    default: return []
  }
}

describe('the catalog', () => {
  it('the main ids are C1-C12, X1-X12, V1-V16, U1-U14, O1-O26, I1-I24 and the regressions PR1-PR9', () => {
    const range = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i + 1}`)
    expect(MAIN.map((s) => s.id)).toEqual([...range('C', 12), ...range('X', 12), ...range('V', 16), ...range('U', 14),
      ...range('O', 26), ...range('I', 24), 'PR1', 'PR1b', 'PR1c', 'PR5', 'PR5b', 'PR5c', 'PR3', 'PR4', 'PR6', 'PR7', 'PR8', 'PR8b', 'PR9'])
    expect(MAIN.every((s) => !s.heldOut)).toBe(true)
  })

  it('the held out are CH1-CH3, XH1-XH3, VH1-VH4, UH1-UH3, OH1-OH4 and IH1-IH5: 22 of 139, VS Code 4 of 20, Cursor 3 of 17, Orca 4 of 35, iTerm2 5 of 29', () => {
    expect(HELD_OUT.map((s) => s.id)).toEqual(['CH1', 'CH2', 'CH3', 'XH1', 'XH2', 'XH3', 'VH1', 'VH2', 'VH3', 'VH4', 'UH1', 'UH2', 'UH3',
      'OH1', 'OH2', 'OH3', 'OH4', 'IH1', 'IH2', 'IH3', 'IH4', 'IH5'])
    expect(HELD_OUT.every((s) => s.heldOut)).toBe(true)
    expect(ALL).toHaveLength(139)
    const of = (app: string) => [HELD_OUT.filter((s) => s.app === app).length, ALL.filter((s) => s.app === app).length]
    expect([of('vscode'), of('cursor'), of('orca'), of('iterm')]).toEqual([[4, 20], [3, 17], [4, 35], [5, 29]])
  })

  it('IH1 is D5 alone; IH3 tier A only', () => {
    expect(byId('IH1').dims.filter((d) => d !== 'D8')).toEqual(['D5'])
    expect(byId('IH3').tiers).toEqual(['a'])
  })

  it('IH4\'s herdr row gives no session', () => {
    const agents = byId('IH4').sessions.filter((d) => !d.ghost)
    expect(agents.map((d) => [d.key, d.place, d.herdrSession])).toEqual([['c', 'herdr', false]])
  })

  it('every iTerm2 ring, a check or a probe, counts the other pages exactly: its apart is every agent of the scenario not '
    + 'on its page, in start order', () => {
    // An agent in tmux or herdr is on iTerm2's page and the multiplexer's (Diego's 2026-11-26 rule,
    // docs/plans/2026-11-26-dial-mux-host-pages-design.md), so only the agents its page does not list are apart.
    for (const s of ALL.filter((s) => s.app === 'iterm')) {
      const order = [...new Set(s.steps.flatMap((step) => (step.kind === 'hook' && step.event === 'start' ? [step.session] : [])))]
      const pagesOf = (key: SessionKey): string[] => sessionPages(s.sessions.find((d) => d.key === key)!)
      for (const c of [...s.checks, ...s.probes]) {
        if (c.kind === 'ring') expect(c.apart, `${s.id} ${c.id}`).toEqual(order.filter((key) => !pagesOf(key).includes(pageId(c.page))))
      }
    }
  })

  it("every iTerm2 ring lists its rows in the order their agents started, as the dial's ring keeps them", () => {
    // An agent keeps its place from when it entered (cable/hosts/select.ts DialRing): IH3's sixteen newest are s16 to s01.
    for (const s of ALL.filter((s) => s.app === 'iterm')) {
      const order = s.steps.flatMap((step) => (step.kind === 'hook' && step.event === 'start' ? [step.session] : []))
      for (const c of s.checks) if (c.kind === 'ring') expect(c.expect, `${s.id} ${c.id}`).toEqual(order.filter((key) => c.expect.includes(key)))
    }
  })

  it("IH4's ring on herdr's page counts its agent on iTerm2's page too: an apps frame shown herdr with iterm 1 and herdr 1 "
    + 'passes its apart, and herdr 1 alone fails', () => {
    const ih4 = byId('IH4')
    const ring = ih4.checks.find((c) => c.id === 'ring')!
    const c = ih4.sessions.find((d) => d.key === 'c')!
    const step = (at: number, label: string): Seen['steps'][number] => {
      const index = ih4.steps.findIndex((s) => s.label === label)
      return { at, index, kind: ih4.steps[index]!.kind, label }
    }
    const apart = (apps: Array<{ id: string; count: number }>): number | undefined => evaluate(ring, ih4, {
      frames: [{ at: 2000, message: { t: 'apps', shown: 'herdr', apps } }, { at: 2000, message: { t: 'agents.begin' } },
        { at: 2000, message: { t: 'agent', id: agentIdOf(c), name: c.title } }, { at: 2000, message: { t: 'agents.end', total: 1, tab: '' } }],
      faces: [], commands: [], deliveries: [], steps: [step(1000, 'restart'), step(9000, 'tap')],
    }, 'a', 'darwin').find((r) => r.check === 'ring.apart')?.score
    // Diego's 2026-11-26 rule (docs/plans/2026-11-26-dial-mux-host-pages-design.md): c is on iTerm2's page and herdr's.
    expect(apart([{ id: 'iterm', count: 1 }, { id: 'herdr', count: 1 }])).toBe(1)
    expect(apart([{ id: 'herdr', count: 1 }])).toBe(0)
  })

  it("IH4's session has a turn before its restart, so the scan finds its conversation on disk", () => {
    const restarted = HELD_OUT.filter((s) => s.app === 'iterm' && s.steps.some((step) => step.kind === 'devices.restart'))
    expect(restarted.map((s) => s.id)).toEqual(['IH4'])
    for (const s of restarted) {
      const restart = s.steps.findIndex((step) => step.kind === 'devices.restart')
      for (const d of s.sessions.filter((d) => !d.ghost)) {
        const turned = s.steps.slice(0, restart).some((step) => step.kind === 'hook' && step.event === 'turn-stop' && step.session === d.key)
        expect(turned, `${s.id} ${d.key}`).toBe(true)
      }
    }
  })

  it('IH5\'s Codex runs in tmux under the daemon\'s CODEX_HOME', () => {
    // No home of its own: the daemon's, which its transcript and its recap are read from.
    const agents = byId('IH5').sessions.filter((d) => !d.ghost)
    expect(agents.map((d) => [d.key, d.engine, d.place, d.codexHome])).toEqual([['b', 'codex', 'tmux', undefined]])
  })

  it('VH1 and UH3 are D5 alone, UH1 macOS only', () => {
    for (const id of ['VH1', 'UH3']) expect(byId(id).dims.filter((d) => d !== 'D8'), id).toEqual(['D5'])
    expect(byId('UH1').platforms).toEqual(['darwin'])
  })

  it('OH1 and OH2 are D5 alone, on Codex agents: OH1\'s focused a beside a Claude Code, OH2\'s two', () => {
    // The plan's Decision 17: Codex's words are typed into its pane, so a send to the wrong pane is what they can catch.
    for (const id of ['OH1', 'OH2']) expect(byId(id).dims.filter((d) => d !== 'D8'), id).toEqual(['D5'])
    const engines = (id: string) => byId(id).sessions.filter((d) => !d.ghost).map((d) => [d.key, d.engine ?? 'claude'])
    expect([engines('OH1'), engines('OH2')]).toEqual([[['a', 'codex'], ['b', 'claude']], [['a', 'codex'], ['b', 'codex']]])
    // So their words are graded as typed: one that reached the agent another way is not what they ask.
    for (const id of ['OH1', 'OH2']) expect(byId(id).checks.flatMap((c) => (c.kind === 'voice' ? [c.path] : [])), id).toEqual(['typed'])
  })

  it('OH2 is driven on macOS, Linux and Windows alike, with no gap of its own', async () => {
    // PM, 2026-11-22: #4548 taught frontAppId Orca's Linux and Windows names, which OH2 waited for.
    const calls: string[] = []
    const note = (name: string) => async () => { calls.push(name) }
    const driver: EvalDriver = { tier: 'a', start: note('start'), step: note('step'), settle: note('settle'), stop: note('stop'),
      seen: () => ({ frames: [], faces: [], commands: [], deliveries: [], steps: [] }), gaps: () => [] }
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      calls.length = 0
      const run = await runScenario(driver, byId('OH2'), platform)
      expect([run.gaps, calls[0], calls.at(-1)], platform).toEqual([[], 'start', 'stop'])
    }
  })

  it('OH4\'s b names no handle in its hooks, a beside it in the same worktree does', () => {
    const agents = byId('OH4').sessions.filter((d) => !d.ghost)
    expect(agents.map((d) => [d.key, d.worktree, hookHandle(d, 0)])).toEqual([['a', 'w1', orcaTerminalHandle('a')], ['b', 'w1', undefined]])
  })

  it('VH2\'s two windows both list a, the focused w2 last; UH2\'s agent has two folders, neither its cwd: a tap that opens the cwd fails', () => {
    expect(byId('VH2').steps.filter((s) => s.kind === 'editor.window')).toEqual([
      { kind: 'editor.window', window: 'w1', terminals: ['a'], active: 'a', focused: false },
      { kind: 'editor.window', window: 'w2', terminals: ['a'], active: 'a', focused: true },
    ])
    const c = byId('UH2').sessions.find((d) => d.key === 'c')!
    expect([c.place, c.folders, c.cwd]).toEqual(['agent', ['/work/eval-c1', '/work/eval-c2'], '/work/eval-c'])
  })

  it('VH3\'s split is in a second window, behind the first, so its focus brings that window up and is not V3\'s', () => {
    const vh3 = byId('VH3')
    expect(vh3.sessions.filter((d) => !d.ghost).map((d) => [d.key, d.window])).toEqual([['a', 'w1'], ['c', 'w2'], ['b', 'w2']])
    expect(vh3.steps.filter((s) => s.kind === 'editor.window' || s.kind === 'editor.focus')).toEqual([
      { kind: 'editor.window', window: 'w1', terminals: ['a'], active: 'a', focused: true },
      { kind: 'editor.window', window: 'w2', terminals: ['c', 'b'], active: 'c', focused: false },
      { label: 'focus', kind: 'editor.focus', session: 'b' },
    ])
    expect(vh3.checks.filter((c) => c.kind !== 'cost')).toEqual([{ id: 'focus', kind: 'focus', dim: 'D2', session: 'b', after: 'focus' }])
  })

  it('no VS Code session is an agent of the editor\'s own: VS Code has none, only Cursor does', () => {
    for (const s of ALL) for (const d of s.sessions) if (d.app === 'vscode') expect(d.place, `${s.id} ${d.key}`).not.toBe('agent')
  })

  it('each scenario\'s checks cover exactly its dims', () => {
    for (const s of ALL) {
      expect(new Set(s.dims).size, s.id).toBe(s.dims.length)
      expect([...new Set(s.checks.map((c) => c.dim))].sort(), s.id).toEqual([...s.dims].sort())
    }
    expect(byId('CH3').dims.filter((d) => d !== 'D8')).toEqual(['D5'])
    expect(byId('XH3').dims.filter((d) => d !== 'D8')).toEqual(['D5'])
  })

  it('each scenario\'s check ids are its own, so no two results share a key', () => {
    for (const s of ALL) expect(new Set(s.checks.map((c) => c.id)).size, s.id).toBe(s.checks.length)
  })

  it('X10 counts the Codex CLI session apart from the thread, on another page, and its probe asks for one more there', () => {
    const x10 = byId('X10')
    expect(x10.checks.find((c) => c.id === 'ring')).toMatchObject({ kind: 'ring', expect: ['t1'], apart: ['c1'] })
    expect(x10.probes).toContainEqual(expect.objectContaining({ id: 'apart', kind: 'ring', expect: ['t1'], apart: ['c1', 'z'] }))
  })

  it('X3, V11, UH1 and every iTerm2 scenario are macOS only, O11, O24, O25, O26 and V16 macOS and Linux', () => {
    const mac = ['X3', 'V11', 'UH1']
    for (const s of ALL) {
      const platforms = mac.includes(s.id) || s.app === 'iterm' ? ['darwin']
        : ['O11', 'O24', 'O25', 'O26', 'V16'].includes(s.id) ? ['darwin', 'linux'] : ['darwin', 'win32', 'linux']
      expect(s.platforms, s.id).toEqual(platforms)
    }
  })

  it('an open check that brings is an iTerm2 scenario\'s, the one app it grades', () => {
    for (const s of ALL) {
      for (const c of s.checks) if (c.kind === 'open' && c.brings) expect(s.app, `${s.id} ${c.id}`).toBe('iterm')
    }
  })

  it('X3 starts with another app in front, so its front step brings the ChatGPT app up, on a world with no Accessibility', () => {
    expect(byId('X3').world).toEqual({ front: 'other', accessibility: false })
    for (const s of ALL) if (s.id !== 'X3') expect(s.world?.accessibility, s.id).toBeUndefined()
  })

  it('X3\'s still window ends at its tap, so the tap is not the dial moving by itself', () => {
    expect(byId('X3').checks.find((c) => c.kind === 'still')).toMatchObject({ after: 'front', at: 'tap' })
  })

  it('X3\'s ring check reads the ring the dial holds when its still window ends, though the whole list came before front', () => {
    const ringKept = byId('X3').checks.find((c) => c.id === 'ringKept')!
    expect(ringKept.after).toBeUndefined()
    expect(ringKept.at).toBe('tap')
  })

  it('C9 swipes from the older a to the new b, which has no hook yet, rests on it, and then b\'s hook arrives', () => {
    const c9 = byId('C9')
    expect(c9.sessions.filter((s) => !s.ghost).map((s) => [s.key, s.ageMs])).toEqual([['b', 60_000], ['a', 120_000]])
    expect(c9.steps.map((s) => [s.kind, 'session' in s ? s.session : s.kind === 'wait' ? s.ms : ''])).toEqual([
      ['front', ''], ['claude.write', ''], ['wait', 10_000], ['wait', 1_000], ['swipe', 'a'], ['wait', 1_000], ['swipe', 'b'], ['wait', 3_500], ['hook', 'b']])
    expect(c9.steps.filter((s) => s.kind === 'hook')).toEqual([{ label: 'hook', kind: 'hook', session: 'b', event: 'start' }])
    expect(c9.checks.filter((c) => c.kind !== 'cost')).toEqual([
      { id: 'open', kind: 'open', dim: 'D3', session: 'b', link: true, after: 'swipe', at: 'hook' },
      { id: 'ring', kind: 'ring', dim: 'D1', page: 'claude', expect: ['b', 'a'], after: 'hook' },
      { id: 'ringKept', kind: 'ring', dim: 'D7', page: 'claude', expect: ['b', 'a'] },
    ])
  })

  it('a ring read after a write comes after a listing, so it reads the change and not the first read of the store', () => {
    for (const s of ALL) {
      for (const c of s.checks.filter((c) => c.kind === 'ring' && c.after !== undefined)) {
        const step = s.steps.findIndex((step) => step.label === c.after)
        if (!['claude.write', 'codex.write'].includes(s.steps[step]!.kind)) continue
        expect(s.steps.slice(0, step).some((step) => step.kind === 'wait' && step.until !== undefined), `${s.id} ${c.id}`).toBe(true)
      }
    }
  })

  it("an editor's quit and its relaunch are farther apart than the end delay and one tick, so the relaunch grades its rows' return", () => {
    // An ended entry stays listed until the 30 s tick after its 10 s end delay (cable/hosts/observed.ts, services/devices.ts):
    // a relaunch sooner finds its rows still there, and a ring check after it passes whatever the relaunch does.
    const leave = 10 * 1_000 + 30 * 1_000
    const quits = ALL.filter((s) => s.steps.some((step) => step.kind === 'quit' && (step.app === 'vscode' || step.app === 'cursor')))
    expect(quits.map((s) => s.id)).toEqual(['V14', 'U13'])
    for (const s of quits) {
      const from = s.steps.findIndex((step) => step.kind === 'quit')
      const to = s.steps.findIndex((step) => step.kind === 'relaunch')
      const ms = s.steps.slice(from, to).reduce((sum, step) => sum + (step.kind === 'wait' && step.until === undefined ? step.ms : 0), 0)
      expect(ms, s.id).toBeGreaterThan(leave)
    }
  })

  it('an open window closed by a step is longer than the open\'s half mark, so a late open still scores half', () => {
    // The window leaves out its closing step's instant: a person's wait of exactly the half mark would leave out an open
    // that lands on it.
    for (const s of ALL) {
      for (const c of s.checks.filter((c) => c.kind === 'open' && c.at !== undefined)) {
        const from = s.steps.findIndex((step) => step.label === c.after)
        const to = s.steps.findIndex((step) => step.label === c.at)
        const ms = s.steps.slice(from, to).reduce((sum, step) => sum + (step.kind === 'wait' && step.until === undefined ? step.ms : 0), 0)
        expect(ms, `${s.id} ${c.id}`).toBeGreaterThan(THRESHOLDS.open[1])
      }
    }
  })

  it('XH2 shows the Claude app\'s page first and its title names the ChatGPT page\'s second tile, so only the title can pass it', () => {
    const xh2 = byId('XH2')
    expect(xh2.steps.find((s) => s.kind === 'wait' && s.until !== undefined)).toMatchObject({ until: { page: 'claude' } })
    expect(xh2.steps.find((s) => s.kind === 'thread')).toMatchObject({ title: titleOf('t2') })
    expect(xh2.sessions.filter((d) => d.app === 'chatgpt' && !d.ghost).map((d) => [d.key, d.ageMs])).toEqual([['t1', 60_000], ['t2', 120_000]])
  })

  it('a state is timed from a step after the dial listed its row, and a turn lasts at least 2 s', () => {
    // Before the first list the row is not on the dial, and the latency would time the first list, not the change. A
    // stop right after its start replaces working before a person could see it.
    for (const s of ALL) {
      for (const c of s.checks.filter((c) => c.kind === 'state')) {
        const step = s.steps.findIndex((step) => step.label === c.after)
        const listed = s.steps.slice(0, step).some((w) => w.kind === 'wait' && w.until?.kind === 'ring' && w.until.expect.includes(c.session))
        expect(listed, `${s.id} ${c.id}`).toBe(true)
      }
      for (const [i, step] of s.steps.entries()) {
        if (step.kind !== 'hook' || step.event !== 'turn-stop') continue
        const start = s.steps.slice(0, i).findLastIndex((h) => h.kind === 'hook' && h.event === 'turn-start' && h.session === step.session)
        const ms = s.steps.slice(start, i).reduce((sum, w) => sum + (w.kind === 'wait' && w.until === undefined ? w.ms : 0), 0)
        expect(ms, `${s.id} turn of ${step.session}`).toBeGreaterThanOrEqual(2_000)
      }
    }
  })

  it('a voice speaks to a session with a running process, to one its link resumes, to a resting ChatGPT thread Codex can queue to, or to a resting Orca chat whose refusal is checked', () => {
    // Words for a session with no process are refused before any send: the voice check and the gate then test nothing.
    // A resting thread of the ChatGPT app is queued to, when Harness's Codex home is the app's (X12). A resting chat of
    // Orca's is spoken to for its refusal alone (O22), which a refused check grades.
    for (const s of ALL) {
      for (const [i, step] of s.steps.entries()) {
        if (step.kind !== 'voice') continue
        const started = s.steps.slice(0, i).some((h) => h.kind === 'hook' && h.event === 'start' && h.session === step.target)
        const target = s.sessions.find((d) => d.key === step.target)!
        const queued = target.app === 'chatgpt' && s.world?.codexHome === 'app'
        const refused = target.chat === 'resting'
          && s.checks.some((c) => c.kind === 'refused' && c.session === step.target && c.after === step.label)
        expect(started || target.resumable === true || queued || refused, `${s.id} voice ${step.target}`).toBe(true)
      }
    }
  })

  it('C12 speaks to a running, idle Claude app session with no input first: the words reach it, once', () => {
    const c12 = byId('C12')
    expect([c12.app, c12.dims]).toEqual(['claude', ['D5', 'D8']])
    expect(c12.steps.filter((s) => s.kind !== 'wait').map((s) => s.kind)).toEqual(['claude.write', 'hook', 'voice'])
    expect(c12.checks.find((c) => c.kind === 'voice')).toMatchObject({ session: 'a', after: 'voice' })
  })

  it('C8 has no tap or swipe, so its open can only be the voice\'s', () => {
    // A swipe's rest opens the session too: one before the voice would pass the open whatever the voice did. The pick
    // lands on its only row.
    expect(byId('C8').steps.filter((s) => s.kind === 'tap' || s.kind === 'swipe')).toEqual([])
  })

  it('C3, CH1, CH2, XH1, X12, V2, O11, O16, O18-O26, IH3 and the regressions PR1-PR9 are tier A only, V12 and V16 tier B only, every other scenario (C10, C11, X7, C8, X9, CH3 and XH3 among them) runs in both', () => {
    const onlyA = ['C3', 'CH1', 'CH2', 'XH1', 'X12', 'V2', 'O11', 'O16', 'O18', 'O19', 'O20', 'O21', 'O22', 'O23', 'O24', 'O25', 'O26', 'IH3',
      'PR1', 'PR1b', 'PR1c', 'PR5', 'PR5b', 'PR5c', 'PR3', 'PR4', 'PR6', 'PR7', 'PR8', 'PR8b', 'PR9']
    const onlyB = ['V12', 'V16']
    for (const s of ALL) expect(s.tiers, s.id).toEqual(onlyA.includes(s.id) ? ['a'] : onlyB.includes(s.id) ? ['b'] : ['a', 'b'])
  })

  it('each tier B scenario carries exactly one cost check, D8, and the tier A only ones none', () => {
    for (const s of ALL) {
      const costs = s.checks.filter((c) => c.kind === 'cost')
      if (s.tiers.includes('b')) expect(costs, s.id).toEqual([{ id: 'cost', kind: 'cost', dim: 'D8' }])
      else expect([costs, s.dims.includes('D8')], s.id).toEqual([[], false])
    }
  })

  it('every key a step or check names is declared, and only probes name a ghost', () => {
    for (const s of ALL) {
      const declared = new Map(s.sessions.map((d) => [d.key, d]))
      const real = (key: SessionKey) => declared.has(key) && !declared.get(key)!.ghost
      expect(declared.size, s.id).toBe(s.sessions.length)
      for (const step of s.steps) {
        for (const key of stepKeys(step)) expect(real(key), `${s.id} ${step.kind} ${key}`).toBe(true)
        // A window title is the title of a session the scenario writes.
        if (step.kind === 'thread') expect(s.sessions.some((d) => !d.ghost && d.title === step.title), `${s.id} thread`).toBe(true)
      }
      for (const check of s.checks) for (const key of checkKeys(check)) expect(real(key), `${s.id} ${check.id} ${key}`).toBe(true)
      for (const probe of s.probes) {
        const keys = checkKeys(probe)
        expect(keys.every((key) => declared.has(key)), `${s.id} probe ${probe.id}`).toBe(true)
        expect(keys.some((key) => declared.get(key)!.ghost), `${s.id} probe ${probe.id}`).toBe(true)
      }
    }
  })

  it('each check\'s after and at name a step\'s label', () => {
    for (const s of ALL) {
      const labels = new Set(s.steps.flatMap((step) => (step.label === undefined ? [] : [step.label])))
      for (const check of [...s.checks, ...s.probes]) {
        for (const label of [check.after, check.at]) if (label !== undefined) expect(labels.has(label), `${s.id} ${check.id} ${label}`).toBe(true)
      }
    }
  })

  it('every title starts with "Eval " and every folder with /work/eval-', () => {
    for (const s of ALL) {
      for (const d of s.sessions) expect([d.title.startsWith('Eval '), d.cwd.startsWith('/work/eval-')], `${s.id} ${d.key}`).toEqual([true, true])
      for (const step of s.steps) {
        if (step.kind === 'codex.write') for (const name of Object.values(step.names ?? {})) expect(name.startsWith('Eval '), s.id).toBe(true)
        if (step.kind === 'voice') expect(step.transcript.startsWith('Eval '), s.id).toBe(true)
        if ((step.kind === 'hook' || step.kind === 'harness.turn') && step.lastAnswer !== undefined) {
          expect(step.lastAnswer.startsWith('Eval '), s.id).toBe(true)
        }
      }
    }
  })

  it('every scenario has a probe, and each step kind but wait is used by a scenario whose probe can see it', () => {
    const sees: Record<Exclude<StepKind, 'wait'>, CheckKind[]> = {
      'claude.write': ['ring'], 'codex.write': ['ring'], quit: ['ring'], relaunch: ['ring'],
      unplug: ['ring', 'focus'], replug: ['ring', 'focus'], pick: ['ring'],
      hook: ['state', 'recap'],
      tap: ['open', 'focus'], swipe: ['open', 'focus'],
      front: ['focus', 'open'], thread: ['focus', 'open'], attach: ['focus', 'open'],
      voice: ['voice'],
      'editor.window': ['ring', 'open', 'scroll'], 'editor.focus': ['focus'], 'editor.closeTerminal': ['ring'],
      'editor.reload': ['ring', 'open'], 'editor.close': ['open', 'scroll'], stroke: ['scroll'],
      'orca.layout': ['ring'], 'orca.focus': ['focus'], 'orca.front': ['ring'], 'orca.plugin': ['ring'], 'orca.close': ['ring'],
      'iterm.tab': ['ring', 'open'], 'iterm.split': ['ring', 'open'], 'iterm.closeTab': ['ring'], 'iterm.select': ['focus'],
      'iterm.relaunch': ['ring', 'open'], 'tmux.detach': ['ring', 'open'], 'tmux.attach': ['ring', 'open'],
      'tmux.selectPane': ['focus'], 'herdr.focus': ['focus'], 'herdr.restart': ['ring'], 'devices.restart': ['ring', 'open'],
      'devices.stop': ['ring'], 'devices.start': ['ring'], look: ['ring', 'focus'], home: ['ring', 'focus'],
      'harness.turn': ['state', 'recap'], lose: ['recap'],
    }
    for (const s of ALL) expect(s.probes.length, s.id).toBeGreaterThan(0)
    // A stroke is left out: V11 and V13 alone stroke, and neither has a scroll probe that is caught. V11's row is filed
    // under Terminal (the spec's Expected to fail at baseline), so tier A sees no frame, command or stream line between
    // its stroke and the window's close, and V13 has no stream.
    for (const kind of STEP_KINDS.filter((k) => k !== 'wait' && k !== 'stroke')) {
      const seenBy = ALL.filter((s) => s.steps.some((step) => step.kind === kind) && s.probes.some((p) => sees[kind].includes(p.kind)))
      expect(seenBy.length, kind).toBeGreaterThan(0)
    }
  })

  it('a wait is the person\'s own timing or a condition on the dial bounded by 10 s, never a fixed wait for the dial', () => {
    const waits = (kind: 'condition' | 'reading' | 'own'): string[] => ALL.flatMap((s) => s.steps.flatMap((step, i) => {
      if (step.kind !== 'wait') return []
      const after = s.steps[i - 1]
      const is = step.until !== undefined ? 'condition' : after?.kind === 'wait' && after.until !== undefined ? 'reading' : 'own'
      return is === kind ? [`${s.id} ${step.ms}`] : []
    }))
    // C6's turn, C9's rests on a and on b, C10's gap between quit and relaunch, C11's rest and its time unplugged, X3's
    // still window, X8's turn, X11's switches, CH3's rest on a and XH3's switch. The editors' agents start a second apart
    // (started), so each V scenario has one wait fewer than its starts; then V7's turn and its wait on the person, V10's
    // pause after the reload, V11's rests between its tap, strokes and close, V13's rest before the stroke, V14's gap
    // between quit and relaunch, and V15's rest and its time unplugged; U8's turn, U12's pause after the close and U13's
    // gap between quit and relaunch; O4's rests after the focus, the tap and the swipe, O7's after the tap and the
    // swipe, O8's two turns and the pause between them, O10's rest on b, O11's rests after the tap and the swipe, O12's
    // time quit, its time past the devices' next look after the relaunch and its rest after the focus, O16's agents a
    // second apart, O17's rest and its time unplugged, O20's after the tap and the swipe, O24's rests after the first two focuses and
    // its return 200 ms after the third, O25's rest after the tab's focus, and O26's rests after each focus; iTerm2's agents a second
    // apart (started), I2's rest after the select, I3's and I15's turns (turned), I3's rests after each pick, I4's pause before and after the split
    // and its rest after the first tap, I6's rests after the pick and the swipe, I7's rest after the first tap, I9's rests on b and on a and its wait
    // after the echo, I10's rest after the move to a's pane, I10's and I11's rests after the select, I13's rests after
    // the detach and the attach, I14's time past the devices' next look after herdr starts again, I15's time after the
    // relaunch and its rest after the first tap, I16's long turn, I17's turn, I19's rest after the select, I20's rest on c,
    // I21's rest and its time unplugged, I22's and I23's rests before and after the front, I23's rests after the pick and
    // on c, and I24's rest after the pick; PR1's time stopped past the hint and its pause before the start, PR1b's quiet
    // Home, PR1c's wait past the hello's 2 s after the restart, PR5's and PR5b's quiet before the front and settle after it, PR5c's rest before the swipe, its front
    // 500 ms after it and its look 2 s later, PR3's rest on a, its time past a turn's tab read and its rest after the
    // turn, PR4's rests after each swipe, PR6's turn, its rests after the stop and each front, and after each swipe,
    // PR7's turn, its wait past the library sent again and its rest after the look, PR8's the same, PR8b's turn, its time
    // unplugged before and after the error, its wait past the library the Pro asks for again and its rest after the look,
    // PR9's turn, its wait after the stop, its wait past the Pro's resync after b's turn, and its rests after each swipe;
    // VH1's rest on a, UH3's voice 200 ms after the prompt, OH1's rest on a and OH2's voice 200 ms after the focus;
    // IH1's voice 200 ms after the select, IH2's rests after the attach and each select, its two turns and the pause
    // between them, IH3's agents a second apart, IH4's turn (turned) and IH5's turn.
    const starts = (id: string, n: number): string[] => Array<string>(n - 1).fill(`${id} 1000`)
    expect(waits('own')).toEqual(['C6 5000', 'C9 1000', 'C9 3500', 'C10 2000', 'C11 1000', 'C11 3000', 'X3 5000', 'X8 2000',
      'X11 300', 'X11 300', ...starts('V1', 4), ...starts('V2', 20), ...starts('V3', 2), ...starts('V4', 2), ...starts('V5', 2),
      'V7 2000', 'V7 2000', ...starts('V10', 2), 'V10 2000', 'V11 1000', 'V11 1000', 'V11 1000', 'V13 1000',
      ...starts('V14', 3), 'V14 45000', ...starts('V15', 2), 'V15 1000', 'V15 3000', ...starts('V16', 2),
      ...starts('U1', 4), ...starts('U2', 2), ...starts('U3', 2), ...starts('U4', 2), 'U8 2000', 'U12 2000', ...starts('U13', 3),
      'U13 45000', ...starts('U14', 2),
      'O4 2000', 'O4 1000', 'O4 3000', 'O7 4000', 'O7 2000', 'O8 2000', 'O8 2000', 'O8 6000', 'O8 2000', 'O8 1000', 'O8 2000', 'O10 1000', 'O11 4000', 'O11 1000',
      'O12 2000', 'O12 35000', 'O12 2000',
      ...starts('O16', 40), 'O17 1000', 'O17 3000', 'O20 4000', 'O20 2000',
      'O24 2000', 'O24 2000', 'O24 200', 'O25 2000', 'O26 2000', 'O26 3000',
      ...starts('I2', 4), 'I2 2000', ...starts('I3', 4), 'I3 2000', 'I3 2000', 'I3 2000', 'I3 2000', 'I3 2000', 'I3 2000',
      'I4 1000', 'I4 1000', 'I4 4000', ...starts('I5', 2), ...starts('I6', 3), 'I6 2000', 'I6 2000', ...starts('I7', 3), 'I7 4000',
      ...starts('I8', 2), ...starts('I9', 2), 'I9 1000', 'I9 500', 'I9 3000', ...starts('I10', 2), 'I10 1000', 'I10 2000', ...starts('I11', 2), 'I11 2000',
      ...starts('I12', 2), ...starts('I13', 2), 'I13 2000', 'I13 2000', ...starts('I14', 3), 'I14 35000',
      ...starts('I15', 3), 'I15 2000', 'I15 2000', 'I15 2000', 'I15 2000', 'I15 4000', 'I16 30000', 'I17 2000',
      ...starts('I18', 2), ...starts('I19', 2), 'I19 3000', ...starts('I20', 2), 'I20 1000', ...starts('I21', 4), 'I21 1000', 'I21 3000',
      ...starts('I22', 2), 'I22 1500', 'I22 2000', ...starts('I23', 3), 'I23 2000', 'I23 1500', 'I23 3000', 'I23 2000',
      ...starts('I24', 2), 'I24 2000',
      'PR1 21000', 'PR1 2000', 'PR1b 2000', 'PR1c 3000', 'PR5 4000', 'PR5 2000', 'PR5b 4000', 'PR5b 2000', 'PR5c 2000', 'PR5c 500', 'PR5c 2000',
      'PR3 1000', 'PR3 31000', 'PR3 2000', 'PR4 4000', 'PR4 2000', 'PR6 2000', 'PR6 2000', 'PR6 3000', 'PR6 3000', 'PR6 1000', 'PR6 2000',
      'PR7 2000', 'PR7 3000', 'PR7 1000', 'PR8 2000', 'PR8 3000', 'PR8 1000',
      'PR8b 2000', 'PR8b 1000', 'PR8b 2000', 'PR8b 5000', 'PR8b 1000',
      'PR9 2000', 'PR9 2000', 'PR9 3000', 'PR9 1000', 'PR9 2000',
      'CH3 1000', 'XH3 200',
      ...starts('VH1', 2), 'VH1 1000', ...starts('VH3', 3), ...starts('UH3', 2), 'UH3 200',
      'OH1 1000', 'OH2 200',
      ...starts('IH1', 2), 'IH1 200', ...starts('IH2', 2), 'IH2 1000', 'IH2 1000', 'IH2 2000', 'IH2 1000', 'IH2 1000', 'IH2 2000',
      ...starts('IH3', 20), 'IH4 2000', 'IH5 2000'])
    expect(new Set(waits('condition').map((w) => w.split(' ')[1]))).toEqual(new Set(['10000']))
    // The person reading the face once the list is there.
    expect(new Set(waits('reading').map((w) => w.split(' ')[1]))).toEqual(new Set(['1000']))
    expect(waits('reading')).toHaveLength(waits('condition').length)
  })

  it('an input on the dial or the app comes at least 1 s after its listing, and any step at least 1 s after an input', () => {
    // Faster, it lands in the same instant the list arrives, inside the devices' echo window after a push, or inside a
    // swipe's rest, whose open makes the devices drop the next title as its echo: no person does either. X11's switches
    // 300 ms apart, XH3's voice 200 ms after the follow, OH2's 200 ms after the focus, O24's return 200 ms after the
    // focus away (within one tmux pane poll read), IH1's 200 ms after the select and I9's tab report 500 ms after the
    // rest and PR5c's front 500 ms after the swipe, within the touch's quiet, are those scenarios' point: only the
    // input right after one of their own short waits is let through. The person's tab selection and pane moves in
    // iTerm2 are inputs (docs/plans/2026-11-22-dial-eval-iterm2-plan.md, Decision 11), and so are the Pro's swipes up
    // to Home.
    const inputs = new Set<Step['kind']>(['tap', 'swipe', 'voice', 'attach', 'thread', 'stroke', 'pick', 'home', 'editor.focus',
      'orca.focus', 'iterm.select', 'tmux.selectPane', 'herdr.focus'])
    const quick = new Set(['X11', 'XH3', 'OH2', 'O24', 'I9', 'PR5c', 'IH1'])
    for (const s of ALL) {
      // Since the last listing, or the last input once there is one. A condition wait may end at once: it counts 0.
      let since: number | null = null
      let afterInput = false
      for (const [i, step] of s.steps.entries()) {
        if (step.kind === 'wait') {
          since = step.until !== undefined ? 0 : since === null ? null : since + step.ms
          if (step.until !== undefined) afterInput = false
          continue
        }
        const input = inputs.has(step.kind)
        if (!input && !afterInput) continue
        const before = s.steps[i - 1]
        if (!(quick.has(s.id) && before?.kind === 'wait' && before.until === undefined)) {
          expect(since, `${s.id} ${step.kind} ${i}`).toBeGreaterThanOrEqual(1_000)
        }
        if (input) [since, afterInput] = [0, true]
      }
    }
  })

  it('a step on a row of the dial comes after a wait until the dial lists that row, on the page the dial shows last', () => {
    for (const s of ALL) {
      // The latest condition wait's rows: the dial shows one page, so a row another page lists is not under the person's
      // hand (I15's tap on tmux's row while herdr's page is shown).
      let listed: readonly SessionKey[] = []
      for (const step of s.steps) {
        // An apps wait lists no rows.
        if (step.kind === 'wait' && step.until) listed = step.until.kind === 'ring' ? step.until.expect : []
        const row = step.kind === 'tap' || step.kind === 'swipe' || step.kind === 'attach' ? step.session
          : step.kind === 'voice' ? step.target
          : step.kind === 'thread' ? s.sessions.find((d) => d.title === step.title)!.key
          : undefined
        // Otherwise the step outruns the list, and the dial has no row to act on.
        if (row !== undefined) expect(listed.includes(row), `${s.id} ${step.kind} ${row}`).toBe(true)
      }
    }
  })

  it('a pick after the devices start again comes after a wait on the Apps screen since then that counts the picked page', () => {
    // Until the devices' scan counts a page's agents, a pick of it is ignored (cable/hosts/appFilter.ts pick): a person
    // picks what the Apps screen shows, not on a timer.
    for (const s of ALL) {
      let counted: ReadonlySet<string> | null = null
      for (const step of s.steps) {
        if (step.kind === 'devices.restart') counted = new Set()
        if (step.kind === 'wait' && step.until?.kind === 'apps' && counted) {
          counted = new Set(Object.entries(step.until.counts).flatMap(([page, n]) => (n > 0 ? [page] : [])))
        }
        if (step.kind === 'pick' && counted) expect(counted.has(step.page), `${s.id} pick ${step.page}`).toBe(true)
      }
    }
  })

  it('the held-out file cites both specs and says it is not to be read', () => {
    const lines = readFileSync(new URL('./heldOut.ts', import.meta.url), 'utf8').split('\n')
    const header = lines.slice(0, lines.findIndex((line) => !line.startsWith('//'))).map((line) => line.replace(/^\/\/ ?/, '')).join(' ')
    // No string starts with a path: the cross-read scan (scripts/ci-plan.py) takes a quoted one for a read of the docs.
    expect(header.startsWith('Held out (docs/plans/2026-11-21-dial-app-eval-design.md, Held-out set, and '
      + 'the editors\' docs/plans/2026-11-22-dial-eval-vscode-cursor-design.md, Held-out set): whoever fixes '
      + 'a failing group of the dial eval does not read this file.'), header).toBe(true)
  })
})
