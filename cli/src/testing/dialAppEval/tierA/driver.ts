/**
 * Tier A's driver (docs/plans/2026-11-21-dial-app-eval-design.md, "Tier A: replay, in process"): each scenario on a
 * fresh world of its own (world.ts), the devices started for the platform it is run on, on virtual time.
 *
 * The platform reaches every part that reads it through the devices' deps: the `orca` deps (Orca's own CLI, the taps'
 * and the links' commands, and the editors' adapters', cable/hosts/vscode.ts, cursorFolder.ts, open.ts, appLink.ts), the
 * Codex queue's, the raises and the store places. The `process.platform` reads left on the devices' paths decide nothing
 * a check reads, on a Mac or a Linux host alike: each is in a default the world replaces (cable/hosts/codexQueue.ts,
 * cmuxCli.ts, orca.ts orcaDeps, kitty.ts, scannedApp.ts, vscodeTerminals.ts readForeground, devices/vscodeExtension.ts
 * vscodeExtensionDeps, devices/orcaHomes.ts orcaHomesDeps, devices/orcaPlugin.ts; cable/serial.ts, boardReset.ts,
 * usbConsoleUser.ts), the address of a client it stands in for (herdrClient.ts, hcClient.ts, opencodeClient.ts), or the
 * dial setup's ownership of its files (devices/dialSkill.ts); the Orca plugin's own `inputs.platform` is on no tier A
 * path, as tier A plays the plugin's messages itself (docs/plans/2026-11-22-dial-eval-orca-plan.md, Decision 20).
 * iTerm2's paths read none of their own (cable/hosts/tabs.ts, hostDetect.ts): a tab's tty is the world's `tty` dep, read
 * on macOS alone (services/devices.ts ttyOf), and the walk of its parents is scannedApp.ts's learnApps, the spec's mock,
 * which walks on darwin, the one platform an iTerm2 scenario runs on (docs/plans/2026-11-22-dial-eval-iterm2-plan.md,
 * Decision 4). A step that meets a read that does decide one says so with `world.gap`, which leaves that scenario on
 * that platform out of the scores.
 */
import { vi } from 'vitest'
import type { startDevices } from '../../../services/devices.js'
import { CAROUSEL_REFRESH_MS } from '../../dialCarousel.js'
import { EDITORS, PAGE, type App, type Device, type Editor, type EvalDriver, type Platform, type Scenario, type Seen, type Step,
  type StepKind } from '../types.js'
import { installClock, settle } from './clock.js'
import { installFakeApps } from './fakeApps.js'
import { machine } from './machine.js'
import { ProSimDial } from './proSimDial.js'
import { claudeStoreSteps } from './steps/claudeStore.js'
import { codexStoreSteps } from './steps/codexStore.js'
import { dialSteps } from './steps/dial.js'
import { closeWindows, editorSteps, reopenWindows } from './steps/editor.js'
import { harnessSteps } from './steps/harness.js'
import { herdrSteps } from './steps/herdr.js'
import { itermSteps, openTabs } from './steps/iterm.js'
import { closeOrca, orcaModelSteps, reopenOrca } from './steps/orca.js'
import { sessionsSteps } from './steps/sessions.js'
import { tmuxSteps } from './steps/tmux.js'
import { voiceSteps } from './steps/voice.js'
import { windowSteps } from './steps/window.js'
import { World, type StepHandler, type TierAWorld } from './world.js'

type Run = Exclude<Step, { kind: 'wait' }>
const isEditor = (app: App): app is Editor => (EDITORS as readonly App[]).includes(app)
/** The devices' stop, start and restart are the driver's own (startDevices): a start waits on the dial. */
const STEPS: { [K in Exclude<StepKind, 'wait' | 'devices.restart' | 'devices.stop' | 'devices.start'>]: StepHandler<K> } = {
  ...claudeStoreSteps, ...codexStoreSteps, ...sessionsSteps, ...windowSteps, ...dialSteps, ...voiceSteps, ...editorSteps,
  ...orcaModelSteps, ...itermSteps, ...tmuxSteps, ...herdrSteps, ...harnessSteps,
  // A moment the checks name by its label, which the step's record carries.
  look: async () => {},
  // An editor's windows go with it, and come back on its relaunch reporting its sessions' new shells. Orca's watches and
  // the plugin's stream go with Orca, and the stream comes back on its relaunch.
  quit: async (world, step) => {
    await sessionsSteps.quit(world, step)
    if (isEditor(step.app)) closeWindows(world, step.app)
    if (step.app === 'orca') closeOrca(world)
  },
  relaunch: async (world, step) => {
    await sessionsSteps.relaunch(world, step)
    if (isEditor(step.app)) await reopenWindows(world, step.app)
    if (step.app === 'orca') reopenOrca(world)
  },
}
/** Virtual time for the dial to be found and welcomed: the fleet looks every 2 s, the dial greets every 2 s. */
const START_WITHIN_MS = 30_000
/** The stop of the run started last. The fake clock and the machine are this process's, so a run starts once the one
 *  before it has stopped: a run still going after its test timed out would otherwise put the real timers back under the
 *  next one (#5099). */
let lastStop: Promise<void> = Promise.resolve()

export class TierADriver implements EvalDriver {
  readonly tier = 'a' as const
  readonly device: Device
  private world: World | undefined
  private steps: Seen['steps'] = []
  /** The index in the scenario of the next step after the last one run. */
  private next = 0
  private stopped = (): void => {}

  /** `proSimBin`: the built Pro sim (proSim.ts buildProSim), which the Pro's worlds run. `signal`: the test's, aborted as
   *  it times out, which ends the run at its next step or settle. */
  constructor(private readonly deps: { startDevices: typeof startDevices; device?: Device; proSimBin?: string; signal?: AbortSignal }) {
    this.device = deps.device ?? 'round'
  }

  async start(scenario: Scenario, platform: Platform): Promise<void> {
    const before = lastStop
    lastStop = new Promise((resolve) => { this.stopped = resolve })
    await before
    installClock()
    machine.reset()
    this.steps = []
    this.next = 0
    const world = this.world = new World(scenario, platform, this.deps.startDevices, this.device, this.deps.proSimBin)
    // Before the dial is up: a link the devices run from then on reaches the apps. The world sees words typed and answers
    // Orca's CLI from its start (world.ts).
    installFakeApps(world)
    await world.quiet()
    // The watch opens its tabs stream as it starts, before the dial is plugged in: a rest or a tap selects a tab on it.
    if (scenario.app === 'iterm') openTabs(world)
    const front = scenario.world?.front ?? scenario.app
    await windowSteps.front(world, { kind: 'front', app: front })
    await world.dial.replug()
    await this.settle(START_WITHIN_MS, () => world.dial.welcomed)
    if (!world.dial.welcomed) throw new Error(`${scenario.id} on ${platform}: the devices never welcomed the dial`)
    const page = PAGE[front === 'other' ? scenario.app : front]
    // The person picks the app's page. While no session of it is listed the devices keep the ring they show, and the app
    // in front decides it once one is.
    if (world.dial instanceof ProSimDial) await world.dial.openRoom(page, START_WITHIN_MS)
    else world.dial.pick(page)
    await world.quiet()
    world.origin = Date.now()
  }

  async step(step: Run): Promise<void> {
    this.deps.signal?.throwIfAborted()
    const world = this.need()
    const index = world.scenario.steps.indexOf(step, this.next)
    if (index < 0) throw new Error(`${world.scenario.id}: a ${step.kind} step that is not its next`)
    this.next = index + 1
    // The person speaks to the session the glass shows, and the round's glass applies a list the dial just heard within
    // its refresh period: speaking at the moment the list came, they would speak to a face that has not drawn it yet.
    // The Pro draws a list as it comes, so its wait ends at once on the target; one the Pro does not show waits as long
    // as on the round, which keeps the voice's moment the same on both.
    if (step.kind === 'voice') {
      const target = world.agentId(step.target)
      await this.settle(CAROUSEL_REFRESH_MS, () => world.dial.faces.at(-1)?.active === target)
      // A round's face that never showed the target is not the scenario's: its scores are left out, saying why. The
      // person speaks all the same, so words that reach another session still fail the gate. What the Pro shows is its
      // firmware's choice, and a voice that cannot reach the target there is scored.
      if (this.device === 'round' && world.dial.faces.at(-1)?.active !== target) {
        world.gap(`voice step ${index}: the face never showed ${step.target}`)
      }
    }
    this.steps.push({ at: Date.now(), index, kind: step.kind, ...(step.label === undefined ? {} : { label: step.label }) })
    const named = `step ${index} (${step.kind}${step.label === undefined ? '' : ` ${step.label}`})`
    this.doing(world, named)
    if (step.kind === 'devices.stop') await world.stopDevices()
    else if (step.kind === 'devices.start') await this.startDevices(world, false)
    else if (step.kind === 'devices.restart') await this.startDevices(world, true)
    else await (STEPS[step.kind] as (world: TierAWorld, step: Run) => Promise<void>)(world, step)
    // What the step set going lands before anything else happens: the next step comes at the same virtual moment.
    await world.quiet()
    this.doing(world, `after ${named}`)
  }

  async settle(ms: number, until?: () => boolean): Promise<void> {
    const signal = this.deps.signal
    await settle(ms, () => signal?.aborted === true || (until?.() ?? false), this.need().inFlight)
    signal?.throwIfAborted()
  }

  seen(): Seen {
    return this.need().seen(this.steps)
  }

  gaps(): string[] {
    return [...this.need().gaps]
  }

  faults(): Array<{ step: string; stderr: string }> {
    const dial = this.world?.dial
    return dial instanceof ProSimDial ? dial.faults() : []
  }

  async stop(): Promise<void> {
    const world = this.world
    try {
      await world?.close()
    } finally {
      vi.useRealTimers()
      vi.unstubAllEnvs()
      try {
        world?.remove()
      } finally {
        this.stopped()
      }
    }
    // A loss that never happened tested nothing: the checks after it passed on a link that lost no frame, as when the
    // daemon stops sending the frame the step names.
    const unlost = world?.dial.unlost() ?? []
    if (unlost.length > 0) throw new Error(unlost.map((t) => `a lose step's ${t} frame never came`).join('; '))
  }

  /**
   * The devices start again under the dial (the plan's Decision 9), stopped first for a restart, or already by a
   * `devices.stop`: it is theirs once they welcome it on its port opened again. The watch opens its tabs stream on their
   * listener as soon as it is open, on its own retry after its stream ended, whether or not the dial is theirs yet; and it
   * tells them the app in front again, as it does on the status saying the dial is attached (devices/client.ts
   * runDialWatch): the new devices know none.
   */
  private async startDevices(world: World, restart: boolean): Promise<void> {
    // The welcome flag still holds from the port that closed: the next welcome frame is the new devices'.
    const welcomes = (): number => world.dial.frames.filter((f) => f.message.t === 'welcome').length
    const before = welcomes()
    if (restart) await world.restartDevices()
    else world.startDevices()
    if (world.scenario.app === 'iterm') openTabs(world)
    await this.settle(START_WITHIN_MS, () => welcomes() > before)
    if (welcomes() === before) throw new Error(`${world.scenario.id}: the devices never welcomed the dial after they started again`)
    await windowSteps.front(world, { kind: 'front', app: world.front })
  }

  /** What a fault of the Pro's sim names: the step under way, or the last one run while the scenario waits. */
  private doing(world: World, what: string): void {
    if (world.dial instanceof ProSimDial) world.dial.doing = what
  }

  private need(): World {
    if (!this.world) throw new Error('tier A: no scenario started')
    return this.world
  }
}
