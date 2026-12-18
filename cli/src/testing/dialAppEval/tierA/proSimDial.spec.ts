// Tier A's Harness Pro (proSimDial.ts): the Pro's own firmware built for the host (the Pro sim) behind the fleet's port,
// on virtual time. This spec is the daemon's end of the port, as loopbackDial.spec.ts is the round dial's.
import type * as ChildProcess from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi, type TestContext } from 'vitest'
import { CableDecoder, CableType, encodeCableFrame } from '../../../cable/cableFrame.js'
import { buildProSim, proSimDeps, type ProSimBuilt, type ProSimGap } from '../proSim.js'
import { installClock, quiet, settle } from './clock.js'
import { HEADER_TAP, ProSimDial } from './proSimDial.js'

/** The agent screen's top band, its header (pod_glue.h): a tap there opens the agent's app. */
const POD_BAR_H = 72
/** A cold build of the sim takes about 13 s; a warm one reads the cache. */
const BUILD_WITHIN_MS = 120_000
/** The Pro greets every quarter second or so once a host drives its port (pro_cable.c hello_task). */
const HELLO_WITHIN_MS = 5_000
/** The room opens on a pick's ring within POD_LANDING_MS (pod_glue.h). */
const LAND_WITHIN_MS = 5_000
/** The bound openRoom is given for each of its waits: the apps frame, then the room. */
const OPEN_WITHIN_MS = 10_000
/** A notice's toast is drawn at the next render, well within its 5 s on the glass (POD_TOAST_MS). */
const TOAST_WITHIN_MS = 2_000

// As the daemon greets a Pro (cableSession.ts): the window's tab list, and the apps with Claude's shown, made up.
const WELCOME = { t: 'welcome', proto: 3, app: 'Harness', machine: { id: 'eval-mac', name: 'Eval Mac' }, selected: 'eval-mac',
  voiceLang: 'en', features: ['voice.draft', 'agents.refresh', 'resync', 'ask', 'apps.switch', 'question.tier', 'needs', 'needsText', 'settings'] }
const SWARMS = { t: 'swarms', selected: 'eval-desk', items: [{ id: 'eval-desk', name: 'Main', agents: 0, agentIds: [], panes: 0 }], tiles: [] }
const APPS = { t: 'apps', shown: 'claude', apps: [{ id: 'codex', name: 'Codex', count: 1, waiting: 0, working: 0 },
  { id: 'claude', name: 'Claude', count: 3, waiting: 0, working: 0 }] }
const agent = (id: string, name: string) => ({ t: 'agent', id, name, engine: 'claude', model: '', effort: '', machineId: 'eval-mac',
  machine: 'Eval Mac', host: 'claude', caps: 'svfa' })
const RING = [{ t: 'agents.begin' }, agent('eval-a', 'Login fix'), agent('eval-b', 'Docs pass'), agent('eval-c', 'Test run'),
  { t: 'agents.end', total: 3, tab: '', view: 'machine' }]

let built: ProSimBuilt | ProSimGap
beforeAll(async () => {
  const childProcess = await vi.importActual<typeof ChildProcess>('node:child_process')
  built = await buildProSim(proSimDeps(childProcess))
  if ('bin' in built) await firstRun(childProcess, built.bin)
}, BUILD_WITHIN_MS)

/** A fresh binary's first run on macOS takes most of a second, once: the 200 ms answer bound below must not meet it. */
function firstRun(childProcess: typeof ChildProcess, bin: string): Promise<void> {
  return new Promise((done, failed) => {
    // At the end of its input the sim exits 0.
    childProcess.execFile(bin, [], (error) => (error ? failed(error) : done())).stdin?.end()
  })
}

const dials: ProSimDial[] = []
beforeEach(() => { installClock() })
afterEach(async () => {
  for (const dial of dials.splice(0)) await dial.close()
  vi.useRealTimers()
})

/** A Pro on the sim, its clock the world's; the case is skipped, saying why, when the sim did not build here. */
function pro(ctx: TestContext, opts: { shots?: string; answerWithinMs?: number } = {}): ProSimDial {
  if ('reason' in built) return ctx.skip(`the Pro sim did not build: ${built.reason}`)
  const dial: ProSimDial = new ProSimDial({ bin: built.bin, now: () => Date.now(), settle: (ms, until) => run(dial, ms, until), ...opts })
  dials.push(dial)
  return dial
}
const run = (dial: ProSimDial, ms: number, until?: () => boolean): Promise<void> => settle(ms, until, () => dial.pending())

/** The daemon's side of the port the Pro was plugged into: what the Pro wrote, decoded, and how to send it frames. */
async function plugged(dial: ProSimDial) {
  await dial.replug()
  const [found] = await dial.cable.discover!()
  const heard: Array<Record<string, unknown>> = []
  let pcm = 0
  let closed: string | undefined
  const decoder = new CableDecoder()
  const port = await dial.cable.open!(found.path, (chunk) => decoder.feed(chunk, (frame) => {
    if (frame.type === CableType.Json) heard.push(JSON.parse(Buffer.from(frame.payload).toString('utf8')) as Record<string, unknown>)
    if (frame.type === CableType.Pcm) pcm++
  }), (why) => { closed = why })
  const tell = async (...messages: object[]): Promise<void> => {
    for (const message of messages) await port.write(framed(message))
  }
  const said = (t: string) => heard.filter((m) => m.t === t)
  return { tell, write: (bytes: Uint8Array) => port.write(bytes), said, pcm: () => pcm, closed: () => closed }
}

const framed = (message: object): Uint8Array => encodeCableFrame(CableType.Json, Buffer.from(JSON.stringify(message), 'utf8'))

/** Greeted, welcomed and told the window's tabs and the apps, on Home. */
async function welcomed(dial: ProSimDial) {
  const end = await plugged(dial)
  await run(dial, HELLO_WITHIN_MS, () => end.said('hello').length > 0)
  await end.tell(WELCOME, SWARMS, APPS)
  return end
}

/** In Claude's room, on its first agent. */
async function inRoom(dial: ProSimDial) {
  const end = await welcomed(dial)
  await dial.pick('claude')
  await end.tell(...RING)
  await run(dial, LAND_WITHIN_MS, () => dial.faces.at(-1)?.active === 'eval-a')
  return end
}

const opens = (end: Awaited<ReturnType<typeof plugged>>) => end.said('agent.open').map((m) => [m.agentId, m.reason])

/** A Needs you card of c's that takes the screen once the glass is quiet: `take` puts its row ahead (pod/needs.c). */
const NEED = { t: 'needs', total: 1, items: [{ id: 'eval-n1', agentId: 'eval-c', name: 'Test run', engine: 'claude',
  text: 'Eval: go on?', kind: 'card', ageS: 0, take: true }] }
/** The card takes the screen within the needs' quiet after the last touch (HT_NEEDS_QUIET_MS) and a render pass. */
const CARD_WITHIN_MS = 5_000

/** In Claude's room on a, with the Needs you card up over it. */
async function carded(dial: ProSimDial) {
  const end = await inRoom(dial)
  await end.tell(NEED)
  await run(dial, CARD_WITHIN_MS, () => dial.faces.at(-1)?.screen?.card.up === true)
  expect(dial.faces.at(-1)?.screen?.card.up).toBe(true)
  return end
}

describe("tier A's Pro on the Pro sim", () => {
  it("builds where CI's Linux job grades the Pro", (ctx) => {
    if ('reason' in built && !(process.env.CI && process.platform === 'linux')) ctx.skip(`the Pro sim did not build: ${built.reason}`)
    expect(built, (built as ProSimGap).detail).not.toHaveProperty('reason')
  })

  it("greets the daemon with the firmware's own hello, and a welcome sets welcomed", async (ctx) => {
    const dial = pro(ctx)
    const end = await plugged(dial)
    await run(dial, HELLO_WITHIN_MS, () => end.said('hello').length > 0)
    expect(end.said('hello')[0]).toMatchObject({ board: 'pro' })
    expect(dial.sent.map((s) => s.message.t)).toContain('hello')
    expect(dial.welcomed).toBe(false)
    await end.tell(WELCOME)
    expect(dial.welcomed).toBe(true)
    expect(dial.frames.map((f) => f.message.t)).toEqual(['welcome'])
  })

  it('counts a write as pending until its answer lands', async (ctx) => {
    const dial = pro(ctx)
    const end = await plugged(dial)
    await quiet(() => dial.pending())
    expect(dial.pending()).toBe(0)
    void end.tell(WELCOME)
    expect(dial.pending()).toBeGreaterThan(0)
    await quiet(() => dial.pending())
    expect(dial.pending()).toBe(0)
  })

  it("picks an app by its gestures on Home, and the ring opens the app's first agent", async (ctx) => {
    const dial = pro(ctx)
    const end = await welcomed(dial)
    await dial.pick('claude')
    expect(end.said('app.pick')).toEqual([expect.objectContaining({ app: 'claude' })])
    await end.tell(...RING)
    await run(dial, LAND_WITHIN_MS, () => dial.faces.at(-1)?.active === 'eval-a')
    expect(dial.faces.at(-1)).toMatchObject({ page: 'claude', tiles: ['eval-a', 'eval-b', 'eval-c'], active: 'eval-a', refused: 0 })
    expect(dial.faces.at(-1)?.screen?.stack.at(-1)).toEqual({ view: 'agent', tab: 'app', tabId: 'claude', agent: 'eval-a' })
  })

  it('picks the last app from the Working card, past the Harness card', async (ctx) => {
    const dial = pro(ctx)
    const end = await plugged(dial)
    await run(dial, HELLO_WITHIN_MS, () => end.said('hello').length > 0)
    // The agents and a turn before the apps frame: Home's only page is the Working card, and level 1 keeps it there.
    await end.tell(WELCOME, SWARMS, ...RING, { t: 'turn.started', agentId: 'eval-a' }, APPS)
    await quiet(() => dial.pending())
    const hits = dial.faces.at(-1)?.screen?.hits.map((h) => h.action) ?? []
    expect(hits).toContain('follow')
    expect(hits).not.toContain('pick_app')
    await dial.pick('claude')
    expect(end.said('app.pick')).toEqual([expect.objectContaining({ app: 'claude' })])
  })

  it("from Harness's tabs taps Apps, then swipes past the Harness card", async (ctx) => {
    const dial = pro(ctx)
    const end = await plugged(dial)
    await run(dial, HELLO_WITHIN_MS, () => end.said('hello').length > 0)
    // The window's tab holds eval-a, so Harness has a window and Home has its two levels.
    await end.tell(WELCOME, { ...SWARMS, items: [{ ...SWARMS.items[0], agents: 1, panes: 1, agentIds: ['eval-a'] }] }, ...RING, APPS)
    // pod_nav_follow opens the tab's room; up from it, Home lands on level 2 on that tab.
    await end.tell({ t: 'focus', agentId: 'eval-a' })
    await quiet(() => dial.pending())
    await dial.home()
    expect(dial.faces.at(-1)?.screen?.hits.map((h) => h.action)).toContain('home_apps')
    await dial.pick('codex')
    expect(end.said('app.pick')).toEqual([expect.objectContaining({ app: 'codex' })])
  })

  it('records each face from the answer that drew it: a daemon write already queued behind that answer is not in it', async (ctx) => {
    const dial = pro(ctx)
    const end = await inRoom(dial)
    const named = (name: string) => [{ t: 'agents.begin' }, agent('eval-a', name), agent('eval-b', 'Docs pass'),
      agent('eval-c', 'Test run'), { t: 'agents.end', total: 3, tab: '', view: 'machine' }]
    // As the daemon writes: the second ring is in the sim's input before the answers to the first land.
    await end.tell(...named('Eval one'), ...named('Eval two'))
    await quiet(() => dial.pending())
    const shows = (text: string) => dial.faces.filter((f) => f.screen?.runs.some((r) => r.text?.includes(text))).map((f) => f.at)
    expect(shows('Eval two')).not.toEqual([])
    expect(shows('Eval one')).not.toEqual([])
  })

  it("opens the room by the latest apps frame: an app counted only once its agents came is picked", async (ctx) => {
    const dial = pro(ctx)
    const end = await plugged(dial)
    await run(dial, HELLO_WITHIN_MS, () => end.said('hello').length > 0)
    await end.tell(WELCOME, SWARMS, { ...APPS, apps: APPS.apps.map((app) => ({ ...app, count: 0 })) })
    await end.tell(APPS)
    // No ring answers the pick here: the open fails, and the pick is what this case reads.
    await dial.openRoom('claude', OPEN_WITHIN_MS).catch(() => {})
    expect(end.said('app.pick')).toEqual([expect.objectContaining({ app: 'claude' })])
  })

  it('a lost frame never reaches the Pro: the next `count` frames of its kind are not in its input nor heard, and the ones after them are', async (ctx) => {
    const dial = pro(ctx)
    const end = await plugged(dial)
    await run(dial, HELLO_WITHIN_MS, () => end.said('hello').length > 0)
    dial.lose('apps', 2)
    await end.tell(WELCOME, SWARMS, APPS, APPS)
    // The Pro's Home lists the apps of the last apps frame it read: none came.
    const listed = (): string[] => dial.faces.at(-1)?.screen?.apps.map((app) => app.id) ?? []
    await run(dial, LAND_WITHIN_MS, () => listed().length > 0)
    expect([dial.welcomed, listed()]).toEqual([true, []])
    await end.tell(APPS)
    await run(dial, LAND_WITHIN_MS, () => listed().length > 0)
    expect(listed()).toEqual(['codex', 'claude'])
    expect(dial.frames.map((f) => f.message.t)).toEqual(['welcome', 'swarms', 'apps'])
  })

  it('a frame split across writes reaches the Pro whole, also when its first part shares a write with a lost frame', async (ctx) => {
    const dial = pro(ctx)
    const end = await plugged(dial)
    await run(dial, HELLO_WITHIN_MS, () => end.said('hello').length > 0)
    await end.tell(WELCOME, SWARMS)
    dial.lose('apps', 1)
    const apps = framed(APPS)
    await end.write(Buffer.concat([apps, apps.subarray(0, 10)]))
    await end.write(apps.subarray(10))
    const listed = (): string[] => dial.faces.at(-1)?.screen?.apps.map((app) => app.id) ?? []
    await run(dial, LAND_WITHIN_MS, () => listed().length > 0)
    expect(listed()).toEqual(['codex', 'claude'])
    expect(dial.frames.map((f) => f.message.t)).toEqual(['welcome', 'swarms', 'apps'])
  })

  it('a start the devices send no apps frame fails, saying so', async (ctx) => {
    const dial = pro(ctx)
    const end = await plugged(dial)
    await run(dial, HELLO_WITHIN_MS, () => end.said('hello').length > 0)
    await end.tell(WELCOME, SWARMS)
    await expect(dial.openRoom('claude', OPEN_WITHIN_MS)).rejects.toThrow(/no apps/)
  })

  it("a pick whose room never opens fails the start with what the Pro shows", async (ctx) => {
    const dial = pro(ctx)
    const end = await welcomed(dial)
    await expect(dial.openRoom('claude', OPEN_WITHIN_MS)).rejects.toThrow(/claude.*did not open.*the Pro shows/)
    expect(end.said('app.pick')).toEqual([expect.objectContaining({ app: 'claude' })])
  })

  it("swipes toward the agent, each swipe the Pro's agent.open of the agent it lands on, and the face shows it", async (ctx) => {
    const dial = pro(ctx)
    const end = await inRoom(dial)
    await dial.swipe('eval-c')
    expect(dial.faces.at(-1)?.active).toBe('eval-c')
    await dial.swipe('eval-a')
    expect(opens(end)).toEqual([['eval-b', 'swipe'], ['eval-c', 'swipe'], ['eval-b', 'swipe'], ['eval-a', 'swipe']])
    expect(dial.faces.at(-1)?.active).toBe('eval-a')
  })

  it('sets a Needs you card aside before it swipes: a sideways swipe on the card pages its rows', async (ctx) => {
    const dial = pro(ctx)
    const end = await carded(dial)
    await dial.swipe('eval-b')
    expect(dial.faces.at(-1)).toMatchObject({ active: 'eval-b', screen: { card: { up: false } } })
    expect(opens(end)).toEqual([['eval-b', 'swipe']])
  })

  it('a swipe to an agent no app holds throws with what the Pro shows, and saves its picture', async (ctx) => {
    const shots = mkdtempSync(join(tmpdir(), 'pro-shots-'))
    try {
      const dial = pro(ctx, { shots })
      await inRoom(dial)
      await expect(dial.swipe('eval-zz')).rejects.toThrow(/eval-zz.*agent app claude eval-a.*Login fix/)
      expect(existsSync(join(shots, '1.png'))).toBe(true)
    } finally {
      rmSync(shots, { recursive: true, force: true })
    }
  })

  // #4844: a tap on the agent screen's header opens its app, as the round's tap does; a tap below it talks.
  it("taps the header once it shows the agent: the swipe's agent.open, then the tap's with no reason, and no recording starts", async (ctx) => {
    const dial = pro(ctx)
    const end = await inRoom(dial)
    await dial.tap('eval-b')
    expect(opens(end)).toEqual([['eval-b', 'swipe'], ['eval-b', undefined]])
    expect(end.said('voice.begin')).toEqual([])
  })

  it("taps the header of the agent already shown: its agent.open with no reason alone", async (ctx) => {
    const dial = pro(ctx)
    const end = await inRoom(dial)
    await dial.tap('eval-a')
    expect(opens(end)).toEqual([['eval-a', undefined]])
  })

  it('taps the header at a point in the top band that no hit of the agent screen covers', async (ctx) => {
    const dial = pro(ctx)
    await inRoom(dial)
    const [x, y] = HEADER_TAP
    expect(y).toBeLessThan(POD_BAR_H)
    const screen = dial.faces.at(-1)?.screen
    expect(screen?.stack.at(-1)?.view).toBe('agent')
    expect(screen?.hits.filter((h) => x >= h.x && x < h.x + h.w && y >= h.y && y < h.y + h.h)).toEqual([])
  })

  // Another agent's notice toasts over the room for 5 s (ph_toast.c): a tap on the toast opens Notices, so the header
  // tap must fall clear of it, or a scenario's tap during a toast would open Notices and leave the Pro there.
  it("taps the header clear of another agent's toast: its agent.open, and Notices stay closed", async (ctx) => {
    const dial = pro(ctx)
    const end = await inRoom(dial)
    await end.tell({ t: 'turn.error', agentId: 'eval-b', message: 'Eval: it broke' })
    await run(dial, TOAST_WITHIN_MS, () => dial.faces.at(-1)?.screen?.hits.some((h) => h.action === 'banner') === true)
    const screen = dial.faces.at(-1)?.screen
    expect(screen?.hits.map((h) => h.action)).toContain('banner')
    const [x, y] = HEADER_TAP
    expect(screen?.hits.filter((h) => x >= h.x && x < h.x + h.w && y >= h.y && y < h.y + h.h)).toEqual([])
    await dial.tap('eval-a')
    expect(opens(end)).toEqual([['eval-a', undefined]])
    expect(dial.faces.at(-1)?.screen?.stack.at(-1)?.view).toBe('agent')
  })

  // #4816: a Needs you card that waits on the person (a Voice or Clarify button, so not progress-only) and is set aside
  // leaves the `Needs you · N` band hanging from the top edge's middle (ph_chrome.c ph_band); a tap on the band reopens
  // the card, so the header tap must fall beside it.
  it('taps the header beside the Needs you band once the card is set aside: its agent.open, and the card stays down', async (ctx) => {
    const dial = pro(ctx)
    const end = await inRoom(dial)
    await end.tell({ ...NEED, items: [{ ...NEED.items[0], act: 'vc' }] })
    await run(dial, CARD_WITHIN_MS, () => dial.faces.at(-1)?.screen?.card.up === true)
    expect(dial.faces.at(-1)?.screen?.card.up).toBe(true)
    await dial.tap('eval-a')
    expect(opens(end)).toEqual([['eval-a', undefined]])
    const screen = dial.faces.at(-1)?.screen
    expect(screen?.card.up).toBe(false)
    expect(screen?.hits.map((h) => h.action)).toContain('need_band')
    const [x, y] = HEADER_TAP
    expect(screen?.hits.filter((h) => x >= h.x && x < h.x + h.w && y >= h.y && y < h.y + h.h)).toEqual([])
  })

  it("strokes the agent screen: the host's scroll, down, moves and up", async (ctx) => {
    const dial = pro(ctx)
    const end = await inRoom(dial)
    await dial.stroke()
    const phases = end.said('scroll').map((m) => m.phase)
    expect(phases[0]).toBe('down')
    expect(phases.at(-1)).toBe('up')
    expect(phases.slice(1, -1)).toEqual(expect.arrayContaining(['move']))
    expect(phases.slice(1, -1).every((phase) => phase === 'move')).toBe(true)
  })

  it("sets a Needs you card aside before it strokes: a drag on the card is the card's", async (ctx) => {
    const dial = pro(ctx)
    const end = await carded(dial)
    await dial.stroke()
    const phases = end.said('scroll').map((m) => m.phase)
    expect([phases[0], phases.at(-1)]).toEqual(['down', 'up'])
  })

  it('goes Home from a room, up from the bottom: no agent on the glass', async (ctx) => {
    const dial = pro(ctx)
    await inRoom(dial)
    await dial.home()
    expect(dial.faces.at(-1)).toMatchObject({ page: 'home', active: null })
    expect(dial.faces.at(-1)?.screen?.stack).toEqual([{ view: 'tabs' }])
  })

  it('talks to the agent on its screen: voice.begin, the PCM and voice.end', async (ctx) => {
    const dial = pro(ctx)
    const end = await inRoom(dial)
    await dial.swipe('eval-b')
    await dial.voice([Buffer.alloc(640, 7), Buffer.alloc(640, 7)])
    const [begin] = end.said('voice.begin')
    expect(begin).toMatchObject({ agentId: 'eval-b' })
    expect(end.pcm()).toBe(2)
    expect(end.said('voice.end')).toEqual([expect.objectContaining({ uploadId: begin.uploadId })])
  })

  it("sets a Needs you card aside before it talks: a tap on the card is the card's", async (ctx) => {
    const dial = pro(ctx)
    const end = await carded(dial)
    await dial.voice([Buffer.alloc(640, 7)])
    expect(end.said('voice.begin')).toEqual([expect.objectContaining({ agentId: 'eval-a' })])
    expect(end.pcm()).toBe(1)
  })

  it('talks to nobody with no agent screen on the glass: nothing is sent, and the step goes on', async (ctx) => {
    const dial = pro(ctx)
    const end = await welcomed(dial)
    await dial.voice([Buffer.alloc(640, 7)])
    expect([end.said('voice.begin'), end.said('app.pick'), end.pcm()]).toEqual([[], [], 0])
  })

  it('unplugged, the port closes under the daemon and discovery finds no Pro; plugged in again, it does', async (ctx) => {
    const dial = pro(ctx)
    const end = await welcomed(dial)
    await dial.unplug()
    expect(end.closed()).toBeDefined()
    expect(dial.welcomed).toBe(false)
    expect(await dial.cable.discover!()).toEqual([])
    await dial.replug()
    expect(await dial.cable.discover!()).toHaveLength(1)
  })

  // Review Focus 2: the sim dies or hangs mid-step.
  it('a sim killed under it is a fault with its stderr, and every later call throws at once', async (ctx) => {
    const dial = pro(ctx)
    await welcomed(dial)
    process.kill(dial.pid!, 'SIGKILL')
    await run(dial, 1_000, () => dial.faults().length > 0)
    expect(dial.faults()).toEqual([{ step: expect.stringContaining('SIGKILL'), stderr: expect.any(String) }])
    await expect(dial.swipe('eval-a')).rejects.toThrow(/Pro sim/)
  })

  it("runs the sim on an environment of its own: the host's sanitizer options never change what it reports", async (ctx) => {
    vi.stubEnv('ASAN_OPTIONS', 'verbosity=1')
    try {
      const dial = pro(ctx)
      await welcomed(dial)
      process.kill(dial.pid!, 'SIGKILL')
      await run(dial, 1_000, () => dial.faults().length > 0)
      expect(dial.faults()[0]?.stderr).not.toContain('AddressSanitizer')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('a fault names the step the driver is on, then the command the sim was answering', async (ctx) => {
    const dial = pro(ctx)
    await welcomed(dial)
    dial.doing = 'step 4 (swipe onA)'
    process.kill(dial.pid!, 'SIGKILL')
    await run(dial, 1_000, () => dial.faults().length > 0)
    expect(dial.faults()[0]?.step).toMatch(/^step 4 \(swipe onA\), \w+: it ended by SIGKILL$/)
  })

  it('a sim that stops answering is a fault naming the bound it missed', async (ctx) => {
    const dial = pro(ctx, { answerWithinMs: 200 })
    await welcomed(dial)
    process.kill(dial.pid!, 'SIGSTOP')
    await run(dial, 1_000, () => dial.faults().length > 0)
    expect(dial.faults()[0]?.step).toContain('200 ms')
  })

  it('close ends the sim: its pid is gone', async (ctx) => {
    const dial = pro(ctx)
    await plugged(dial)
    const pid = dial.pid!
    await dial.close()
    let code: unknown
    try {
      process.kill(pid, 0)
    } catch (error) {
      code = (error as NodeJS.ErrnoException).code
    }
    expect(code).toBe('ESRCH')
  })
})
