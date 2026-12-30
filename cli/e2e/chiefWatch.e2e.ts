/**
 * Chief watched from another computer (devices/harness-pro/docs/chief.md, "Watching it"): two real daemons on one
 * account, linked, through the fake relay. Chief's files are on the first, made up; `harness chief watch` is run on the
 * second, which has none, and is asked as its page asks. What it shows was sealed on the way: the relay never saw it.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { chiefFolder } from '../src/chief/folder.js'
import type { Answers, Ask, News } from '../src/chief/watch/protocol.js'
import { makeSteps, type Made } from '../src/chief/watch/testing/madeSteps.js'
import { ChiefPro } from './harness/chiefPro.js'
import { sourcesCli, until } from './harness/daemon.js'
import { startFleet, type Fleet } from './harness/fleet.js'

describe('harness chief watch, on another computer', () => {
  let fleet: Fleet, pro: ChiefPro, made: Made, command: ChildProcess, own = '', said = '', url = ''
  const ask = async <K extends keyof Answers>(question: Ask): Promise<Answers[K]> =>
    await (await fetch(`${url}ask`, { method: 'POST', headers: { 'content-type': 'application/json', origin: new URL(url).origin }, body: JSON.stringify(question) })).json() as Answers[K]

  beforeAll(async () => {
    own = mkdtempSync(join(tmpdir(), 'chief-watch-'))
    // Its Pro, as Chief runs only where one came; Chief's own process is not what this is about.
    const dials = join(own, 'dials.json')
    writeFileSync(dials, '[]')
    fleet = await startFleet({ mutual: true, envA: { CABLE_DISABLE: 'false', HARNESSD_TEST_DIAL_PORT: dials, HARNESSD_TEST_FAULTS: 'chief.process' } })
    pro = await ChiefPro.open({ backend: fleet.backend })
    writeFileSync(dials, JSON.stringify([{ serial: 'E2E-PRO', path: pro.path }]))
    pro.dial.keepGreeting()
    await pro.dial.next((m) => m.t === 'agents.end', 60_000, 'its greeting')
    const folder = chiefFolder(fleet.a.machineId, fleet.a.daemon.dataDir)!
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    made = makeSteps({ count: 200, folder })
    // No browser opens on the computer that runs this.
    for (const name of ['open', 'xdg-open']) { writeFileSync(join(own, name), '#!/bin/sh\n'); chmodSync(join(own, name), 0o755) }
    command = spawn(process.execPath, [...sourcesCli(), 'chief', 'watch'], { env: { ...fleet.b.daemon.env, PATH: `${own}:${fleet.b.daemon.env.PATH}` } })
    for (const stream of [command.stdout!, command.stderr!]) stream.on('data', (bytes: Buffer) => { said += bytes.toString() })
    url = await until('its address', () => /http:\/\/127\.0\.0\.1:\d+\/[\w-]+\//.exec(said)?.[0], 60_000)
  })
  afterAll(async () => { command?.kill(); await pro?.close(); await fleet?.close(); rmSync(own, { recursive: true, force: true }) })

  it('finds the computer Chief runs on, and shows its steps whole', async () => {
    expect(said).toMatch(/^Chief runs on \S/)
    const { events } = await ask<'events'>({ get: 'events' })
    expect(events.map((event) => event.id)).toContain(made.steps.findLast((step) => step.kind === 'message')!.id)
    const look = made.steps.find((step) => step.kind === 'look')!
    expect(await ask({ get: 'step', id: look.id })).toEqual(look)
  })

  /** What the page is told, from now on. */
  const listen = async (): Promise<{ news: News[]; stop: () => void }> => {
    const over = new AbortController(), news: News[] = []
    const reader = (await fetch(`${url}events`, { signal: over.signal })).body!.pipeThrough(new TextDecoderStream()).getReader()
    void (async () => {
      let text = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) return
        text += value
        const parts = text.split('\n\n')
        text = parts.pop()!
        for (const part of parts) if (part.startsWith('data:')) news.push(JSON.parse(part.slice(5)) as News)
      }
    })().catch(() => {})
    return { news, stop: () => over.abort() }
  }
  const writes = (id: string): void => appendFileSync(join(made.folder, 'steps', `${new Date().toISOString().slice(0, 10)}.jsonl`), `${JSON.stringify({ id, at: new Date().toISOString(), kind: 'said', title: 'Said: hello' })}\n`)

  it('shows what comes there as it comes, and keeps a mark there', async () => {
    const { news, stop } = await listen()
    await until('how it stands', () => news.some((one) => one.now?.chief === 'ready' && one.now.on), 20_000)
    writes('live')
    await until('the step', () => news.some((one) => one.steps?.some((step) => step.id === 'live')), 10_000)
    stop()
    expect(await ask({ mark: { step: 'live', right: false, note: 'too short' } })).toEqual({ ok: true })
    expect(readFileSync(join(made.folder, 'marks.jsonl'), 'utf8')).toContain('too short')
  })

  it.each([['where Chief runs', 'a'], ['where it is watched', 'b']] as const)('goes on by itself after Harness started again %s', async (_, which) => {
    const { news, stop } = await listen()
    await until('how it stands', () => news.some((one) => one.now?.chief === 'ready'), 20_000)
    const before = news.length
    await fleet[which].daemon.restart()
    await until('that it does not answer', () => news.slice(before).some((one) => one.now?.chief === 'away'), 40_000)
    await until('all of it again', () => news.slice(before).some((one) => one.again && one.now?.chief === 'ready'), 60_000)
    writes(`after ${which}`)
    await until('what comes then', () => news.some((one) => one.steps?.some((step) => step.id === `after ${which}`)), 20_000)
    expect((await ask<'events'>({ get: 'events' })).events[0]?.id).toBe(`after ${which}`)
    expect(command.exitCode).toBeNull()
    stop()
  }, 150_000)

  it('ends the log where Chief runs too, said from here, and leaves the marks', async () => {
    const steps = join(made.folder, 'steps')
    expect(existsSync(steps)).toBe(true)
    const off = spawn(process.execPath, [...sourcesCli(), 'chief', 'watch', 'off'], { env: fleet.b.daemon.env })
    let told = ''
    for (const stream of [off.stdout, off.stderr]) stream.on('data', (bytes: Buffer) => { told += bytes.toString() })
    await until('the command to end', () => off.exitCode !== null, 60_000)
    expect([off.exitCode, told]).toEqual([0, expect.stringMatching(/^Chief keeps no log of its steps any more\.[^\n]*\n$/)])
    await until('the log there to be gone', () => !existsSync(steps), 30_000)
    expect(readFileSync(join(made.folder, 'marks.jsonl'), 'utf8')).toContain('too short')
  }, 120_000)
})
