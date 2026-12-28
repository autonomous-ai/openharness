/**
 * An agent in CTerm on the dial (#6259), on the real daemon: Claude Code started as CTerm starts it, by the variables
 * CTerm gives its terminals, its hook, and a fake dial on the desk. CTerm is never run, and the daemon's `open` is the
 * harness's fake (HARNESS_OPEN_BIN, harness/daemon.ts), so a tap brings nothing forward.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'
import { afterEach, describe, expect, it, onTestFailed } from 'vitest'
import { IsolatedDaemon, until } from './harness/daemon.js'
import { Desk } from './harness/desk.js'
import type { FakeDial } from './harness/fakeDial.js'
import { Outside } from './harness/outsideAgent.js'

const CTERM = 'net.doubletapsoftware.cterm'

describe.skipIf(process.platform !== 'darwin')('an agent in CTerm on the dial', () => {
  let daemon: IsolatedDaemon | undefined
  let desk: Desk | undefined
  const outside: Outside[] = []
  afterEach(async () => {
    for (const engine of outside.splice(0)) await engine.close()
    await desk?.close()
    await daemon?.close()
    daemon = undefined
    desk = undefined
  })

  /** A daemon of its own with a dial that holds one app's ring, as the round dial's firmware greets. */
  const fresh = async (before?: (home: string) => void): Promise<{ d: IsolatedDaemon; dial: FakeDial }> => {
    const d = await IsolatedDaemon.create({ env: { CABLE_DISABLE: 'false' } })
    daemon = d
    const open = d.env.HARNESS_OPEN_BIN ?? ''
    expect(isAbsolute(open), open).toBe(true)
    expect(relative(d.root, open).startsWith('..'), open).toBe(false)
    const file = join(d.root, 'dials.json')
    d.env.HARNESSD_TEST_DIAL_PORT = file
    writeFileSync(file, '[]')
    desk = new Desk(file)
    onTestFailed(() => console.log(`---- daemon log\n${d.log().split('\n').slice(-120).join('\n')}`))
    before?.(d.env.HOME!)
    await d.start()
    await d.hooksInstalled(['claude'])
    const dial = await desk.plug('E2E-A', 'e2:e0:00:00:00:0c', { appFilter: 'v1' })
    await dial.next((m) => m.t === 'agents.end', 45_000, 'the first list')
    return { d, dial }
  }
  const listed = (dial: FakeDial, agent: Outside) =>
    dial.next((m) => m.t === 'agent' && m.id === agent.id, 45_000, `${agent.id} listed`)

  it("each is on CTerm's page, and a tap opens its own tab by CTerm's link", async () => {
    const { d, dial } = await fresh()
    const sessions = [randomUUID().toUpperCase(), randomUUID()]
    const agents: Outside[] = []
    for (const [index, session] of sessions.entries()) {
      const agent = await Outside.start(d, `web${index}`, { TERM_PROGRAM: 'CTerm', CTERM_SESSION: session })
      outside.push(agent)
      agents.push(agent)
      expect(await listed(dial, agent)).toMatchObject({ host: 'cterm' })
    }
    await dial.next((m) => m.t === 'apps' && (m.apps as Array<{ id: string; count: number }>)
      .some((app) => app.id === 'cterm' && app.count === 2), 45_000, "CTerm's page")

    for (const [index, agent] of agents.entries()) {
      dial.send({ t: 'agent.open', agentId: agent.id })
      await until('the tap\'s open', () => d.opens().length > index, 30_000, 50)
    }
    expect(d.opens()).toEqual(sessions.map((session) => ['-b', CTERM, `cterm://session/${session}`]))
  })

  // Every update of Harness restarts it while agents sit idle (#6332): the hints of an agent's last hook are kept with
  // its very process, so it answers before its next one.
  it('an idle agent answers a tap after Harness restarts, before its next hook', async () => {
    const { d, dial } = await fresh()
    const session = randomUUID().toUpperCase()
    const agent = await Outside.start(d, 'web', { TERM_PROGRAM: 'CTerm', CTERM_SESSION: session }, 'cterm')
    outside.push(agent)
    expect(await listed(dial, agent)).toMatchObject({ host: 'cterm' })
    // The scan lists a session with a turn behind it.
    agent.type('hello')
    await until('its turn over', () => agent.ran(d, 'Stop'), 30_000, 100)
    await agent.idle(d)
    const file = join(d.dataDir, 'dial-places.json')
    // Its process's start comes with the next look at the processes, 30 s apart.
    await until('its place kept', () => existsSync(file) && readFileSync(file, 'utf8').includes(session), 60_000, 200)
    await desk!.unplug('E2E-A')
    await d.restart()
    const again = await desk!.plug('E2E-A', 'e2:e0:00:00:00:0c', { appFilter: 'v1' })
    expect(await listed(again, agent)).toMatchObject({ host: 'cterm' })
    const before = d.opens().length
    again.send({ t: 'agent.open', agentId: agent.id })
    await until('the tap\'s open', () => d.opens().length > before, 30_000, 50)
    expect(d.opens().slice(before)).toEqual([['-b', CTERM, `cterm://session/${session}`]])
  })

  // CTerm stops an idle agent and keeps its conversation in sleeping.json (#6331): the file first, then the process ends.
  it('an agent CTerm put to sleep keeps its row, and a tap opens its conversation', async () => {
    const { d, dial } = await fresh((home) => mkdirSync(join(home, 'Library', 'Application Support', 'CTerm'), { recursive: true }))
    const agent = await Outside.start(d, 'web', { TERM_PROGRAM: 'CTerm', CTERM_SESSION: randomUUID() })
    outside.push(agent)
    expect(await listed(dial, agent)).toMatchObject({ host: 'cterm' })
    const file = join(d.env.HOME!, 'Library', 'Application Support', 'CTerm', 'sleeping.json')
    const since = dial.messages.length
    writeFileSync(`${file}.tmp`, JSON.stringify({ web: agent.sessionId }))
    renameSync(`${file}.tmp`, file)
    // Its SessionEnd hook runs, as when CTerm ends it.
    agent.type('!exit')
    await dial.next((m) => m.t === 'agent' && m.id === agent.id && m.caps === 'sf', 45_000, 'its row asleep')
    // It was never off the dial: each list since holds it, the ones after its ended copy went too.
    await new Promise((resolve) => setTimeout(resolve, 3_000))
    const lists = dial.messages.slice(since).filter((m) => m.t === 'agents.end')
    expect(lists.map((m) => m.total)).toEqual(lists.map(() => 1))
    const before = d.opens().length
    dial.send({ t: 'agent.open', agentId: agent.id })
    await until('the tap\'s open', () => d.opens().length > before, 30_000, 50)
    expect(d.opens().slice(before)).toEqual([['-b', CTERM, `cterm://conversation/${agent.sessionId}`]])
  })

  it('a session that is no UUID never reaches a link: the tap only brings CTerm forward', async () => {
    const { d, dial } = await fresh()
    const agent = await Outside.start(d, 'web', { TERM_PROGRAM: 'CTerm', CTERM_SESSION: `${randomUUID()}/../run?x=ls` })
    outside.push(agent)
    expect(await listed(dial, agent)).toMatchObject({ host: 'cterm' })
    dial.send({ t: 'agent.open', agentId: agent.id })
    await until('the tap\'s open', () => d.opens().length > 0, 30_000, 50)
    expect(d.opens()).toEqual([['-b', CTERM]])
  })
})
