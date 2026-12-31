/**
 * A night: the Pro is unplugged in the evening and plugged in at eight, and the agents have worked on. Forty turns of eight of them,
 * nine questions, five of which are settled by the morning, each in its own way. What does Chief say first, how old is what it says, and
 * is anything told that was over long ago? The world of chief.e2e.ts, whose clock is moved on by twenty minutes after each turn.
 *
 * `CHIEF_NIGHT=<file>` keeps what it said.
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
const MINUTE = 60_000, TURNS = 40
const AGENTS = ['site', 'shop', 'docs', 'radio', 'pump', 'garden', 'kitchen', 'music']
/** By the turn it is asked in: what about, and how it ends before the morning. */
type End = 'typed yes' | 'typed no' | 'taken back' | 'gone on' | 'typed late' | null
const QUESTIONS: Array<{ turn: number; thing: string; end: End; by?: number }> = [
  { turn: 2, thing: 'poster', end: 'typed yes', by: 5 }, { turn: 6, thing: 'gate', end: null }, { turn: 9, thing: 'lamp', end: 'taken back', by: 17 }, { turn: 13, thing: 'bench', end: 'typed no', by: 14 },
  { turn: 18, thing: 'flag', end: null }, { turn: 21, thing: 'stamp', end: 'gone on', by: 29 }, { turn: 26, thing: 'door', end: null }, { turn: 31, thing: 'kite', end: 'typed late', by: 38 }, { turn: 36, thing: 'drum', end: null },
]

describe.skipIf(!REAL_CLAUDE)('Chief after a night', () => {
  let world: ChiefWorld
  const story = new StoryMind(), ids: string[] = [], protocol: string[] = []
  const note = (line: string) => { protocol.push(line); if (process.env.CHIEF_NIGHT) appendFileSync(process.env.CHIEF_NIGHT, `${line}\n`) }
  beforeAll(async () => {
    world = await ChiefWorld.start({ clock: true })
    world.relay.mind = story.mind
    for (let at = 0; at < AGENTS.length; at += 2) ids.push(...await Promise.all(AGENTS.slice(at, at + 2).map((name) => world.agent(name))))
    await world.plug()
  }, 300_000)
  afterAll(async () => { await world?.close() })

  it('says first what still waits, and nothing of what was settled in the night', async () => {
    onTestFailed(() => { console.log(`${protocol.join('\n')}\n---- why\n${world.why(14)}`) })
    const { pro } = world, of = (thing: string) => QUESTIONS.findIndex((one) => one.thing === thing), agentOf = (at: number) => ids[(QUESTIONS[at]!.turn - 1) % ids.length]!
    for (const { thing } of QUESTIONS) story.brings.push({ when: `The ${thing} is ready`, open: { kind: 'ship', topic: `The ${thing}`, question: `Put the ${thing} up?`, options: ['Yes', 'Not yet'], spoken: `The ${thing} is ready. Put it up?` } })
    story.settles.push({ when: 'never mind the lamp', is: 'moot' }, { when: 'the stamp is up already', is: 'moot' })
    story.comes.push({ when: 'use the new photo', done: 'yes', said: 'the new photo is there' })
    // The last thing of the evening: an order, whose end nobody hears of before the morning.
    world.tell('Tell Shop to use the new photo.')
    await world.given(ids[1]!, 'new photo')
    await until('it to be told', () => pro.heard.length > 0 || null, 45_000, 50)
    pro.hangUp()
    await world.unplug()
    const evening = Date.now(), asked = world.relay.looks.length
    let passed = 0
    for (let turn = 1; turn <= TURNS; turn++) {
      world.later(20 * MINUTE)
      passed += 20 * MINUTE
      const asks = QUESTIONS.find((one) => one.turn === turn), ends = QUESTIONS.filter((one) => one.by === turn), agent = ids[(turn - 1) % ids.length]!
      await world.says(agent, asks ? `The ${asks.thing} is ready and every check passed. Should I put it up?` : `Turn ${turn}: the next piece is done, and I go on with the one after it.`)
      for (const { thing, end } of ends) {
        const whose = agentOf(of(thing))
        await until(`the ${thing} to wait`, () => world.decisions().some((d) => d.question.includes(thing) && !d.how) || null, 60_000, 100)
        if (end === 'typed yes' || end === 'typed late') world.desk.window.send('message', { agentId: whose, content: 'Yes' })
        else if (end === 'typed no') world.desk.window.send('message', { agentId: whose, content: 'Not yet' })
        else await world.says(whose, end === 'taken back' ? 'Please never mind the lamp, I no longer need an answer: it was broken.' : 'I no longer need an answer, the stamp is up already.')
        await until(`the ${thing} to wait no more`, () => world.decisions().every((d) => !d.question.includes(thing) || d.how) || null, 60_000, 100)
      }
    }
    const left = QUESTIONS.filter(({ end }) => !end).map(({ thing }) => thing), over = QUESTIONS.filter(({ end }) => end).map(({ thing }) => thing)
    await until('the four that are left', () => world.decisions().filter((d) => !d.how).length === left.length || null, 60_000, 100)
    // What a night costs: so often the model was asked, and so much memory Chief and its two Claude Codes have.
    const { chief, sessions } = world.chiefPids(), mb = (pids: number[]): string => pids.map((pid) => `${Math.round(Number(execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' })) / 1_024)} MB`).join(' and ')
    note(`the model was asked ${world.relay.looks.length - asked} times for ${TURNS} turns; Chief has ${mb(chief)}, its sessions ${mb(sessions)}`)
    // Morning.
    const from = pro.heard.length
    await world.plug()
    await world.back(20 * MINUTE)
    const first = await pro.says(from, 90_000, 'Chief to say something')
    note(`${((passed + Date.now() - evening) / 3_600_000).toFixed(1)} hours later, ${((first.began - evening) / 1_000).toFixed(0)} s by this clock\nfirst: ${first.text}`)
    note(`rows: ${pro.rows.map(({ topic, since }) => `${topic}, ${since ? `${Math.round((Date.now() + passed + 20 * MINUTE - since * 1_000) / 3_600_000)} h old` : 'no age'}`).join(' · ')}`)
    expect(pro.rows.map(({ topic }) => QUESTIONS.find(({ thing }) => topic.toLowerCase().includes(thing))?.thing ?? topic).sort()).toEqual([...left].sort())
    // All of them by a touch, one after another, and then what is new.
    for (const { id, topic } of [...pro.rows]) {
      const since = pro.heard.length
      pro.pick(id)
      note(`${topic}: ${(await pro.says(since)).text}`)
    }
    story.hears.push({ when: /miss|going on/i, answer: ['Nobody has said more.'] })
    for (const words of ['What did I miss?', 'How is everything going?']) {
      await until('it to listen', () => pro.isListening || null, 15_000, 20)
      const since = pro.heard.length
      world.tell(words)
      note(`${words} ${(await pro.says(since)).text}`)
    }
    const all = pro.heard.slice(from).map(({ text }) => text).join('\n').toLowerCase()
    for (const thing of over) expect(all, `the ${thing}, settled in the night`).not.toMatch(new RegExp(`\\b${thing}\\b`))
    // One of them by what it is about, and how many more.
    expect(first.text, 'how many wait').toMatch(/\bfour\b|\ba question about the gate, and three more\b/i)
    expect(pro.broken).toEqual([])
  }, 900_000)
})
