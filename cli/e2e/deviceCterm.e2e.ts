/**
 * An agent in CTerm on the dial (#6259), on the real daemon: Claude Code started as CTerm starts it, by the variables
 * CTerm gives its terminals, its hook, and a fake dial on the desk. CTerm is never run, and the daemon's `open` is the
 * harness's fake (HARNESS_OPEN_BIN, harness/daemon.ts), so a tap brings nothing forward.
 */
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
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
  const fresh = async (): Promise<{ d: IsolatedDaemon; dial: FakeDial }> => {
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
