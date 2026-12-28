/**
 * #6191: another computer's terminal said Restoring for about 30 s each time its TURN credential ended.
 *
 * Two daemons, a backend that hands out a credential of 100 s and a TURN server of our own that ends it on time
 * (src/testing/fakeTurn.ts). Computer A watches nine terminals on computer B, all printing, through three ends in a
 * row; then the TURN server goes away altogether.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { expect, it, onTestFailed } from 'vitest'
import { TerminalBinaryKind } from '../src/lib/terminalBinary.js'
import { FakeTurn } from '../src/testing/fakeTurn.js'
import { LocalClient } from './harness/client.js'
import { until } from './harness/daemon.js'
import { startFleet } from './harness/fleet.js'

const LIFE_MS = 100_000
const TERMINALS = 9
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

it('nine terminals on another computer keep their link through three TURN credential ends, and are on the relay within 10 s of the TURN server going', async () => {
  const turn = await FakeTurn.start()
  // A real server is some way off: what is sent as a link closes is still on its way.
  turn.delayMs = 60
  const minted: Array<{ username: string; credential: string; endsAt: number }> = []
  const mint = () => { const made = { ...turn.mint(LIFE_MS), endsAt: Date.now() + LIFE_MS }; minted.push(made); return made }
  let current = mint()
  // Nothing but a TURN allocation may be nominated: on one computer every other pair would win.
  const forced = { TERMINAL_P2P_FORCE_RELAY: 'true' }
  const fleet = await startFleet({ envA: forced, envB: forced })
  const { a, b, backend } = fleet
  // The real hub's policy (backend terminalP2pPolicy): one credential for everyone, replaced while it still has
  // life left, and how long it has left said as a length.
  backend.p2p = () => {
    if (current.endsAt - Date.now() <= 0.6 * LIFE_MS) current = mint()
    return { enabled: true, protocolVersion: 1, stunUrls: [], openWaitMs: 1_500,
      turn: { urls: [turn.url], username: current.username, credential: current.credential, expiresInMs: current.endsAt - Date.now() } }
  }
  const logA = () => a.daemon.log().split('\n')
  const said = (words: string) => logA().filter(line => line.includes(words))
  let onB: LocalClient | undefined
  let view: LocalClient | undefined
  let window: ReturnType<typeof setInterval> | undefined
  let typing: ReturnType<typeof setInterval> | undefined
  onTestFailed(() => {
    console.log(`---- A's p2p lines\n${logA().filter(line => /\[p2p|\[terminal-p2p/.test(line)).join('\n')}`)
    console.log(`---- TURN: allocated=${turn.allocated} refused=${turn.refused} live=${turn.liveAllocations} asks=${backend.policyAsks} minted=${minted.length}`)
  })
  try {
    onB = await LocalClient.connect(b.daemon, { machineId: b.machineId })
    const agents: string[] = []
    for (let i = 0; i < TERMINALS; i++) {
      const cwd = join(b.daemon.projectsDir, `turn-${i}`)
      mkdirSync(cwd)
      const created = await onB.request('agent_create', { engine: 'claude', cwd, bypassPermission: true }, 90_000)
      expect(created.error, JSON.stringify(created)).toBeUndefined()
      agents.push(created.agent.id as string)
    }
    const sessions = await until('every agent\'s conversation', async () => {
      const list = (await onB!.request('agents_list', { includeStopped: true })).agents as Array<Record<string, any>>
      const bound = agents.map(id => list.find(agent => agent.id === id)?.sessionId as string | undefined)
      return bound.every(Boolean) ? bound as string[] : null
    }, 90_000)

    view = await until('A to reach B', () => LocalClient.connect(a.daemon, { machineId: b.machineId }), 60_000, 250)
    await until('the link through TURN', () => said('[p2p] connected ·').some(line => line.includes('via=turn')), 30_000)
    // The credential the link is on, at the latest: a slow start has had the first one replaced already.
    const first = minted.length - 1
    const streams: string[] = []
    for (const agentId of agents) {
      const requestId = randomUUID()
      const answer = view.next(f => ['terminal_ready', 'terminal_error'].includes(f.type) && f.payload?.requestId === requestId, 30_000, 'terminal ready')
      view.send('terminal_open', { requestId, protocolVersion: 3, agentId, cols: 100, rows: 30 })
      const ready = await answer
      expect(ready.type, JSON.stringify(ready.payload)).toBe('terminal_ready')
      streams.push(String(ready.payload!.streamId))
    }
    const modes = () => {
      const latest = new Map<string, string>()
      for (const frame of view!.frames) if (frame.type === 'terminal_link_mode') latest.set(String(frame.payload!.streamId), String(frame.payload!.mode))
      return streams.map(id => latest.get(id))
    }
    // A window's cadence (the desktop's terminal_session.dart): a heartbeat every 5 s, and what was drawn said back.
    const acked = new Map<string, number>()
    let drawn = 0
    window = setInterval(() => {
      for (const streamId of streams) view!.send('terminal_alive', { streamId })
      for (; drawn < view!.binaries.length; drawn++) {
        const frame = view!.binaries[drawn]!
        if (frame.kind !== TerminalBinaryKind.input && frame.seq > (acked.get(frame.streamId) ?? -1)) acked.set(frame.streamId, frame.seq)
      }
      for (const [streamId, lastSeq] of acked) view!.send('terminal_ack', { streamId, lastSeq })
    }, 5_000)
    // Told right behind each terminal_ready.
    await until('every terminal on the link through TURN', () => modes().every(mode => mode === 'turn'), 10_000, 50)

    // Printing: a line to every agent every few seconds, each said back on its terminal.
    const typed: string[][] = agents.map(() => [])
    let round = 0
    const print = async () => {
      round++
      await Promise.all(agents.map(async (agentId, i) => {
        const content = `line ${round} for terminal ${i} ${randomUUID().slice(0, 8)}`
        typed[i]!.push(content)
        const ended = view!.next(f => f.type === 'turn_ended' && f.agentId === agentId, 60_000, `turn ${round} of terminal ${i}`)
        view!.send('message', { agentId, content })
        await ended
      }))
    }

    // Three ends in a row: of the link's first credential, and of the two the link was moved onto after it.
    // No longer than four lives: a link that is not moved never asks for a third credential.
    const giveUp = Date.now() + 4 * LIFE_MS
    while (Date.now() < giveUp && (minted.length < first + 3 || Date.now() < minted[first + 2]!.endsAt + 5_000)) {
      await print()
      await sleep(3_000)
    }
    // One ask a renewal, no more (no retry happened), once a renewal under way just now has ended.
    await until('as many moves as asks', () => said('[p2p-renew] moved ·').length === backend.policyAsks, 20_000)
    const moves = said('[p2p-renew] moved ·')
    expect(moves.length).toBeGreaterThanOrEqual(3)
    expect(moves.every(line => line.includes('via=turn'))).toBe(true)
    // No drop: nothing fell back to the relay, no terminal was told so, and nothing was asked of the TURN server
    // with a credential that had ended.
    expect(said('[p2p] demoted')).toEqual([])
    expect(view.frames.filter(f => f.type === 'terminal_link_mode' && f.payload?.mode !== 'turn')).toEqual([])
    expect(turn.refused).toBe(0)
    expect(view.frames.filter(f => f.type === 'terminal_closed' || f.type === 'terminal_error')).toEqual([])

    // Every byte once. A terminal's frames (output, screens, syncs) carry one count: each number once, in order,
    // none missing, across every move.
    for (const [i, streamId] of streams.entries()) {
      const seqs = view.binaries.filter(frame => frame.streamId === streamId
        && [TerminalBinaryKind.output, TerminalBinaryKind.keyframe, TerminalBinaryKind.sync].includes(frame.kind)).map(frame => frame.seq)
      expect(seqs.length, `terminal ${i}`).toBeGreaterThan(round)
      expect(seqs, `terminal ${i}`).toEqual(seqs.map((_, n) => seqs[0]! + n))
      // And every line typed reached its agent once.
      const history = await onB.request('session_get', { sessionId: sessions[i], limit: 2_000 })
      const messages = history.events.filter((event: Record<string, any>) => event.type === 'user_message')
        .map((event: Record<string, any>) => event.payload.content ?? event.payload.text)
      for (const line of typed[i]!) expect(messages.filter((text: string) => text === line), `terminal ${i}: ${line}`).toHaveLength(1)
    }

    // An idle terminal is not a quiet link: with nothing printing, nothing is moved.
    await sleep(15_000)
    expect(said('[p2p] demoted')).toEqual([])

    // What the server counts: a renewal is no fall, and no new link either.
    const results = () => [...backend.webSent.values()].flat().filter(frame => frame.type === 'p2p_result')
      .map(frame => `${frame.payload?.outcome}:${frame.payload?.reason}`)
    expect(results()).toEqual(['direct:relayed'])

    // The TURN server goes away while a person types at one terminal, a key a second. Every terminal is on the relay
    // within 10 s of it, said as a quiet link, and the one typed at has its screen again.
    const gone = Date.now()
    const beforeGone = view.binaries.length
    let keys = 0
    const type = () => view!.sendBinary({ kind: TerminalBinaryKind.input, streamId: streams[0]!, seq: keys++, compressed: false, bytes: new TextEncoder().encode('k') })
    await turn.stop()
    type()
    typing = setInterval(type, 1_000)
    await until('every terminal on the relay', () => modes().every(mode => mode === 'relay'), 10_000, 50)
    const backOnRelay = Date.now() - gone
    expect(backOnRelay).toBeLessThan(10_000)
    await view.waitForBinary(f => f.streamId === streams[0] && f.kind === TerminalBinaryKind.keyframe, Math.max(1, 10_000 - backOnRelay), 'the screen typed at, over the relay', beforeGone)
    const screenBack = Date.now() - gone
    clearInterval(typing)
    // The keys left in the prompt go before the next line is sent to it.
    view.sendBinary({ kind: TerminalBinaryKind.input, streamId: streams[0]!, seq: keys++, compressed: false, bytes: new Uint8Array([0x15]) })
    expect(results().filter(result => result.startsWith('dropped'))).toEqual(['dropped:quiet_link'])
    expect(said('[p2p] demoted').join('\n')).toContain('reason=quiet_link')
    // And it works there: a line printed over the relay shows on a new screen.
    await print()
    const since = view.binaries.length
    view.send('terminal_resync', { streamId: streams[0] })
    const screen = await view.waitForBinary(f => f.streamId === streams[0] && f.kind === TerminalBinaryKind.keyframe, 20_000, 'a screen over the relay', since)
    expect(Buffer.from(screen.compressed ? inflateSync(screen.bytes) : screen.bytes).toString()).toContain(typed[0]!.at(-1)!.slice(0, 20))
    // No more asks than one a renewal and one a retry.
    expect(backend.policyAsks).toBeLessThanOrEqual(moves.length + said('[p2p] retry scheduled').length)

    // No credential in a log.
    const logs = `${a.daemon.log()}\n${b.daemon.log()}`
    for (const made of minted) {
      expect(logs).not.toContain(made.credential)
      expect(logs).not.toContain(made.username)
    }
    // TURN_RENEW_REPORT=<file> keeps the run's numbers.
    if (process.env.TURN_RENEW_REPORT) {
      writeFileSync(process.env.TURN_RENEW_REPORT, JSON.stringify({ moves: moves.length, asks: backend.policyAsks, minted: minted.length,
        allocations: turn.allocated, refused: turn.refused, relayedBytes: turn.relayedBytes, backOnRelayMs: backOnRelay, screenBackMs: screenBack, rounds: round }) + '\n')
    }
  } finally {
    clearInterval(window)
    clearInterval(typing)
    view?.close()
    onB?.close()
    await fleet.close()
    await turn.stop()
  }
}, 900_000)
