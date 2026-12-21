/**
 * An agent's switch to another account when processes die in the middle of it, between two computers, and in an edge host
 * with little memory (docs/plans/2026-12-18-account-switch-plan.md, task 2.20), on the real daemon with fake engines.
 *
 * Each process is ended at a step, never at a time. The accounts service is held once a step is on the disk, or just before
 * (harness/accountSwitchEdges.ts `StepGate`), and the core at a tmux call of its restart (harness/tmuxGate.ts). What was on
 * the disk as it ended is looked at before anything is started again.
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import { Accounts, copyOf, ENGINES, halves, residentMiB, sameFile, StepGate, Switching, type Process, type Step } from './harness/accountSwitchEdges.js'
import { LocalClient } from './harness/client.js'
import { IsolatedDaemon, until } from './harness/daemon.js'
import { startFleet } from './harness/fleet.js'
import { enginesOf, transcriptOf } from './harness/movedHomes.js'
import { TmuxGate } from './harness/tmuxGate.js'

const MIB = 1024 * 1024

describe.each(ENGINES)('%s: a switch that is cut short', (engine) => {
  let on: Accounts | undefined, agent: Switching, steps: StepGate, tmux: TmuxGate
  // One daemon for all, and a new one after a test that failed.
  beforeEach(async () => {
    on ??= await Accounts.on(engine, { before: (d) => { steps = StepGate.install(d); tmux = TmuxGate.install(d) } })
    agent = await Switching.begin(on)
  })
  afterEach(async ({ task }) => {
    if (task.result?.state !== 'fail') return agent.end()
    console.log(`---- daemon log\n${on?.d.log().split('\n').slice(-200).join('\n')}\n---- hooks\n${on?.d.hookLog().split('\n').slice(-30).join('\n')}`)
    await on?.close()
    on = undefined
  })
  afterAll(async () => { await on?.close() })

  /** Codex's conversation is not in `b`'s folder; Claude Code's is the one file both accounts have (#5844). */
  const notCopied = (): void => {
    if (engine === 'codex') expect(transcriptOf(engine, on!.b, agent.sessionId)).toBeUndefined()
    else expect(sameFile(transcriptOf(engine, on!.b, agent.sessionId)!, transcriptOf(engine, on!.a, agent.sessionId)!)).toBe(true)
  }

  describe.each<Process>(['the edge host', 'the whole daemon'])('%s killed', (what) => {
    /** Ended with the switch held [when] its step is written, and [record] is what it left on the disk. */
    const killed = async (when: 'before' | 'after', step: Step, record: object): Promise<void> => {
      steps.arm(when, step)
      await agent.tap()
      expect(await steps.held()).toBe(on!.host())
      on!.end(what)
      expect(agent.record()).toMatchObject(record)
    }

    it('as it begins (waiting): nothing was copied or closed, and the choice is there again, which then goes through', async () => {
      await agent.limited()
      await killed('after', 'waiting', { step: 'waiting', said: false })
      await on!.back(what)
      await agent.offered()
      expect(agent.record()).toBeUndefined()
      notCopied()
      await agent.tap()
      await agent.goesOn('b', { messages: 1, launches: 1 })
    })

    it('as it waits for the agent\'s turn to end: it waits again, and goes once that turn is over, with nothing said', async () => {
      agent.send(`!until ${agent.id}`)
      await until('the agent to be at work', async () => (await agent.row()).activity?.state === 'working', 30_000, 50)
      expect(await agent.pick()).toMatchObject({ state: 'moving' })
      await agent.shows({ show: 'waiting', to: on!.ids.b })
      on!.end(what)
      expect(agent.record()).toMatchObject({ step: 'waiting', named: true })
      await on!.back(what)
      await agent.shows({ show: 'waiting', to: on!.ids.b })
      expect(enginesOf(on!.d, agent.sessionId)).toHaveLength(1)
      writeFileSync(join(on!.d.root, `${agent.id}.release`), 'all of it')
      await agent.goesOn('b', { messages: 0, launches: 1 })
      expect(agent.saidIn('b', 'all of it')).toBe(true)
    })

    // Claude Code's conversation is not copied: it is one file under both accounts (#5844).
    it.runIf(engine === 'codex')('in the middle of the conversation\'s file (copying): the half file is gone, and the choice is there again, which then goes through', async () => {
      agent.grow(64)
      await agent.limited()
      const part = `${copyOf(engine, on!.a, on!.b, agent.sessionId)}.harness-part`
      await agent.tap()
      await until('the file half copied', () => {
        const bytes = statSync(part, { throwIfNoEntry: false })?.size ?? 0
        if (bytes === 0 || bytes >= 64 * MIB) return false
        on!.end(what)
        return true
      }, 60_000, 1)
      expect(agent.record()).toMatchObject({ step: 'copying', said: false })
      const half = statSync(part).size
      expect([half > 0, half < 64 * MIB], `${half} bytes`).toEqual([true, true])
      await on!.back(what)
      await agent.offered()
      expect(halves(on!.b)).toEqual([])
      notCopied()
      await agent.tap()
      await agent.goesOn('b', { messages: 1, launches: 1 })
    })

    it('before the core was asked (restarting): it is asked now, and the agent goes on there, told once', async () => {
      await agent.limited()
      await killed('after', 'restarting', { step: 'restarting', said: false })
      expect(enginesOf(on!.d, agent.sessionId)).toHaveLength(1)
      await on!.back(what)
      await agent.goesOn('b', { messages: 1, launches: 1 })
    })

    it('once the core was done, before that was written down (restarting): the agent goes on there, told once', async () => {
      await agent.limited()
      await killed('before', 'saying', { step: 'restarting', said: false })
      expect(enginesOf(on!.d, agent.sessionId)).toHaveLength(1)
      await on!.back(what)
      await agent.goesOn('b', { messages: 1, launches: 1 })
    })

    it('before the message was left for the core (saying): it is sent, once', async () => {
      await agent.limited()
      await killed('after', 'saying', { step: 'saying', said: false })
      expect(agent.told(on!.b)).toBe(0)
      await on!.back(what)
      await agent.goesOn('b', { messages: 1, launches: 1 })
    })

    it('as the message was about to go (saying, said): whether it went isn\'t known, so it never goes again, and the row says so', async () => {
      await agent.limited()
      await killed('after', 'said', { step: 'saying', said: true })
      await on!.back(what)
      await agent.shows({ show: 'moved', why: 'unsure', from: on!.ids.a, to: on!.ids.b })
      await agent.goesOn('b', { messages: 0, launches: 1 })
    })

    it('once the message was taken, before the switch was called over (saying, said): it doesn\'t go again', async () => {
      await agent.limited()
      await killed('before', 'over', { step: 'saying', said: true })
      await until('the message in the conversation', () => agent.told(on!.b) === 1)
      await on!.back(what)
      await agent.goesOn('b', { messages: 1, launches: 1 })
    })
  })

  describe('in the middle of the core\'s restart', () => {
    const restarting = { step: 'restarting', said: false }

    it('the edge host killed with no engine running: the core goes on by itself, and the agent is told once', async () => {
      await agent.limited()
      tmux.arm('before', 'respawn')
      await agent.tap()
      await tmux.held()
      on!.end('the edge host')
      expect(enginesOf(on!.d, agent.sessionId)).toEqual([])
      expect(agent.record()).toMatchObject(restarting)
      tmux.release()
      await on!.back('the edge host')
      await agent.goesOn('b', { messages: 1, launches: 1 })
    })

    it('the whole daemon killed before the old engine was stopped: where the agent runs isn\'t known until it is written to, and it goes on where it was', async () => {
      await agent.limited()
      tmux.arm('before', 'keepPane')
      await agent.tap()
      await tmux.held()
      on!.end('the whole daemon')
      expect(agent.record()).toMatchObject(restarting)
      expect(enginesOf(on!.d, agent.sessionId)).toHaveLength(1)
      await on!.back('the whole daemon')
      // The core leaves that for the engine's next hook to say.
      await agent.shows({ show: 'refused', why: 'unsure', from: on!.ids.a, to: on!.ids.b })
      await agent.turn('go on by hand')
      await agent.goesOn('a', { messages: 0, launches: 0 })
      // It can go there yet.
      expect(await agent.pick()).toMatchObject({ state: 'moving' })
      await agent.goesOn('b', { messages: 0, launches: 1 })
    })

    it('the whole daemon killed with no engine running: the agent is stopped, and opened again it is where it was, with its choice', async () => {
      await agent.limited()
      tmux.arm('before', 'respawn')
      await agent.tap()
      await tmux.held()
      on!.end('the whole daemon')
      expect(agent.record()).toMatchObject(restarting)
      expect(enginesOf(on!.d, agent.sessionId)).toEqual([])
      await on!.back('the whole daemon')
      await agent.open()
      await agent.shows({ show: 'refused', why: 'went_back', from: on!.ids.a, to: on!.ids.b })
      expect([on!.a, on!.b].map((home) => agent.told(home))).toEqual([0, 0])
      await agent.tap()
      await agent.goesOn('b', { messages: 1, launches: 2 })
    })

    it('the whole daemon killed as the new engine starts: the agent goes on there, once its engine says where it is', async () => {
      await agent.limited()
      const hook = on!.holdFirstHook()
      tmux.arm('after', 'respawn')
      await agent.tap()
      await hook.waiting()
      await tmux.held()
      on!.end('the whole daemon')
      expect(agent.record()).toMatchObject(restarting)
      hook.release()
      await on!.back('the whole daemon')
      if (engine === 'claude') return agent.goesOn('b', { messages: 1, launches: 1 })
      // Codex says nothing before its first prompt, so the person's next message says where it runs.
      await agent.shows({ show: 'refused', why: 'unsure', from: on!.ids.a, to: on!.ids.b })
      await agent.turn('go on by hand')
      await agent.goesOn('b', { messages: 0, launches: 1 })
    })
  })
})

describe('in an edge host with 128 MiB of heap', () => {
  it.each(ENGINES)('%s: a 100 MB conversation and a 200 MB setup go along: the host goes on answering, is started once, and holds 64 MiB more at most', async (engine) => {
    const on = await Accounts.on(engine, { env: { HARNESSD_SERVICE_HEAP_LIMIT_MIB: '128' } })
    onTestFailed(() => { console.log(`---- daemon log\n${on.d.log().split('\n').slice(-200).join('\n')}`) })
    try {
      const agent = await Switching.begin(on)
      agent.grow(100)
      // After `b` was made, so that the switch brings them.
      const files = { 'large/one.bin': 100 * MIB, 'large/two.bin': 60 * MIB,
        ...Object.fromEntries(Array.from({ length: 2_000 }, (_, i) => [`small-${i % 100}/${i}.md`, 20 * 1024])) }
      for (const [name, bytes] of Object.entries(files)) {
        const file = join(on.a.settings, 'skills', name)
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, Buffer.alloc(bytes, `${name}\n`))
      }
      await agent.limited()
      await on.othersAnswer()
      const host = on.host(), before = residentMiB(host), held: { mib: number; step: string }[] = []
      const look = () => held.push({ mib: residentMiB(host), step: agent.record()?.step ?? 'over' })
      let answered = 0
      await agent.tap()
      await until('the switch to be over', async () => {
        look()
        await on.othersAnswer()
        if (!agent.record()) return true
        answered++
        return false
      }, 120_000, 100)
      look()
      const most = held.reduce((one, other) => other.mib > one.mib ? other : one)
      console.log(`${engine}: ${before.toFixed(0)} MiB before, ${most.mib.toFixed(0)} at most, as it was ${most.step}`)

      expect(answered, 'answered while the switch went on').toBeGreaterThan(1)
      expect(most.mib - before, held.map(({ mib, step }) => `${step} ${mib.toFixed(0)}`).join(', ')).toBeLessThanOrEqual(64)
      expect(on.host()).toBe(host)
      expect([on.d.log().split('[harnessd] service edge started').length - 1, on.d.coresStarted()]).toEqual([1, 1])
      for (const [name, bytes] of Object.entries(files)) expect(statSync(join(on.b.files, 'skills', name)).size, name).toBe(bytes)
      expect(statSync(transcriptOf(engine, on.b, agent.sessionId)!).size).toBeGreaterThan(100 * MIB)
      await agent.goesOn('b', { messages: 1, launches: 1 })
    } finally { await on.close() }
  })
})

it('the accounts service not started: an agent of each engine at its limit has no choice on its row and works on, and the host\'s other services answer', async () => {
  const d = await IsolatedDaemon.create({ env: { HARNESSD_TEST_FAULTS: 'accounts' } })
  onTestFailed(() => { console.log(`---- daemon log\n${d.log().split('\n').slice(-200).join('\n')}`) })
  let window: LocalClient | undefined
  try {
    await d.start()
    const its = window = await LocalClient.connect(d)
    await until('the other services of the edge host', async () => (await its.request('fs_list_dir', {}, 10_000)).entries, 60_000)
    expect(d.log()).toContain('[service accounts] did not start')
    for (const engine of ENGINES) {
      const cwd = join(d.projectsDir, engine)
      mkdirSync(cwd)
      const { agent } = await its.request('agent_create', { engine, cwd, bypassPermission: true }, 90_000)
      const row = () => its.request('agents_list').then(({ agents }) => agents.find(({ id }: { id: string }) => id === agent.id))
      await until(`${engine} on its conversation`, async () => (await row())?.sessionId, 60_000)
      await its.turn(agent.id, 'before the limit')
      const ended = its.next((frame) => frame.type === 'turn_ended' && frame.agentId === agent.id, 60_000, 'the end of the turn')
      its.send('message', { agentId: agent.id, content: '!limit' })
      await ended
      expect(await its.request('accounts_switch', { agentId: agent.id, stop: '0'.repeat(16), action: 'switch', to: 'b' })).toMatchObject({ error: 'SERVICE_UNAVAILABLE', service: 'accounts' })
      await its.turn(agent.id, 'after the limit')
      expect((await row()).status).toBe('active')
    }
    expect(JSON.stringify(its.frames)).not.toContain('accountState')
    expect([d.log().split('[harnessd] service edge started').length - 1, d.coresStarted()]).toEqual([1, 1])
  } finally {
    window?.close()
    await d.close()
  }
})

it('a limit met on one computer is the other\'s too, until it is set aside there, and then it stays aside', async () => {
  const env = { HARNESSD_SERVICE_INITIAL_BACKOFF_MS: '100' }
  const fleet = await startFleet({ mutual: true, envA: env, envB: env })
  onTestFailed(() => {
    for (const { daemon } of [fleet.a, fleet.b]) console.log(`---- daemon log\n${daemon.log().split('\n').slice(-100).join('\n')}`)
  })
  const windows: LocalClient[] = []
  try {
    // The account that is System default on the one is the added one on the other. Its second one there is the other's own.
    const one = await Accounts.of(fleet.a.daemon, 'codex', { a: 'grace', b: 'ada', machineId: fleet.a.machineId })
    windows.push(one.window)
    const other = await Accounts.of(fleet.b.daemon, 'codex', { machineId: fleet.b.machineId })
    windows.push(other.window)
    expect(other.keys.b).toBe(one.keys.a)
    await (await Switching.begin(one)).limited()
    const resets = await one.limitedUntil('a')
    expect(resets).toBeGreaterThan(Date.now())
    await until('the limit on the other', async () => await other.limitedUntil('b') === resets, 60_000)

    // An agent there comes to the limit of its own account, and none has room.
    const agent = await Switching.begin(other)
    agent.send('!limit')
    await agent.shows({ show: 'none' })

    // The person picks the account all the same, and it is offered. That it is told of the limit again changes nothing.
    const { error } = await other.window.request('accounts_update', { engine: 'codex', action: 'use', id: other.ids.b })
    expect(error).toBeUndefined()
    const choice = { show: 'choice', from: other.ids.a, to: other.ids.b } as const
    await agent.shows(choice)
    const said = heardAt(other)
    other.end('the edge host')
    await other.back('the edge host')
    await until('the one to have said it again', () => heardAt(other) > said, 60_000)
    await agent.shows(choice)
    // Each list shows the limit all the same.
    expect([await other.limitedUntil('b'), await one.limitedUntil('a')]).toEqual([resets, resets])
  } finally {
    for (const window of windows) window.close()
    await fleet.close()
  }
})

/** When that computer last heard from another. */
const heardAt = ({ d }: Accounts): number => JSON.parse(readFileSync(join(d.dataDir, 'accounts.json'), 'utf8')).heard[0]?.at ?? 0
