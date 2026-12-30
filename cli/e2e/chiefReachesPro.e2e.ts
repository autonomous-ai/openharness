/**
 * Chief reaches out by himself while the Pro is quiet, dark, on another screen or recording: end to end with a real Pro
 * (harness/realPro.ts, which `PRO_SIM` names), the daemon and Chief's process. Each story prints what happened, and after how many seconds.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { StoryMind, asked, said } from './harness/chiefMind.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'
import { RealPro, type Clip } from './harness/realPro.js'

const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms))
const secs = (ms: number): string => (ms / 1_000).toFixed(1)

describe.skipIf(!REAL_CLAUDE || !process.env.PRO_SIM)('Chief reaches out', () => {
  let world: ChiefWorld, pro: RealPro, docs: string, site: string, story: StoryMind, n = 0
  const facts: string[] = []
  const row = (line: string): void => { facts.push(line); pro.note(`## ${line}`) }
  /** They sit at their computer, its Pro at rest beside them. [letters]: how many Chief's voice says in a second; what the computer keeps of it is
   *  made as the Pro comes. */
  const sits = async (letters?: number): Promise<void> => {
    story = new StoryMind([], [{ when: /^yes, put/i, answer: (look) => [{ use: 'decide', input: { decision: asked(look), option: 'Yes', words: said(look) } }] }])
    facts.length = 0
    world = await ChiefWorld.start({ clock: true })
    world.relay.mind = story.mind
    world.relay.voice.letters = letters
    ;[docs, site] = [await world.agent('docs'), await world.agent('site')]
    pro = await RealPro.open(world)
    await pro.plug()
    await until('the light', () => pro.screen.page === 'chief' || null, 60_000, 50)
    // They are at this computer.
    world.desk.window.send('message', { agentId: docs, content: 'Good morning.' })
    await world.given(docs, 'Good morning')
    await wait(1_500)
  }
  afterEach(async (context) => {
    console.log(`TABLE ${context.task.name}\n${facts.map((line) => `  - ${line}`).join('\n')}`)
    // Before the world is closed, which takes with it what Chief wrote down.
    if (context.task.result?.state === 'fail') console.log(`${pro?.log.slice(-90).join('\n')}\n---- why\n${world?.why(10)}`)
    if (process.env.SHOW) console.log(`LOG\n${pro?.log.join('\n')}`)
    await pro?.close(); await world?.close()
  })

  /** An agent ends its turn with a question that needs them. */
  async function opens(topic: string, agent = site): Promise<number> {
    const number = ++n
    story.brings.push({ when: `The ${topic} is ready, number ${number}`, open: { kind: 'ship', topic: `The ${topic}`, question: `Put the ${topic} up?`, options: ['Yes', 'Not yet'], spoken: `The ${topic} is ready. Put it up?` } })
    await world.goesOn(agent, `The ${topic} is ready, number ${number}, and every check passed. Should I put it up?`)
    return Date.now()
  }
  /** The next clip of his, once the light begins to speak it. */
  async function begins(ms: number, what = 'Chief to begin'): Promise<number> {
    await until(what, () => pro.screen.light === 'speaks' || null, ms, 20)
    return Date.now()
  }
  const next = (had: number, ms = 25_000): Promise<Clip> => until('what he says', () => pro.heard[had] ?? null, ms, 30)
  /** Nothing of his is heard for [ms]. */
  async function silent(ms: number): Promise<string[]> {
    const had = pro.heard.length
    for (const end = Date.now() + ms; Date.now() < end; await wait(50)) if (pro.screen.light === 'speaks') { await next(had); break }
    return pro.heard.slice(had).map(({ text }) => text)
  }
  /** He has begun: his words, the microphone after them, their yes, and the agent that gets it. */
  async function talksOver(at: number, since: string): Promise<void> {
    const had = pro.heard.length, first = await next(had)
    const micAt = await until('the microphone', () => pro.screen.mic && !pro.screen.note ? Date.now() : null, 4_000, 10)
    row(`begins ${secs(first.began - at)} s after ${since}: "${first.text}"; glass on ${pro.screen.page}, microphone ${secs(micAt - first.ended)} s after his last word`)
    if (!first.text.includes('Put it up?')) {
      await wait(400); await pro.says('Yes.')
      const second = await next(had + 1)
      row(`to "Yes." he says "${second.text}"`)
      await until('the microphone', () => pro.screen.mic || null, 4_000, 10)
    }
    await wait(400); await pro.says('Yes, put it up.')
    const saidAt = Date.now(), given = await world.given(site, 'put it up', world.desk, 30_000)
    row(`the answer is with the agent ${secs(Date.now() - saidAt)} s after their last word: "${given.split('\n')[0]!.slice(0, 60)}"`)
    const sent = await next(pro.heard.length, 15_000).catch(() => null)
    row(sent ? `he says "${sent.text}"` : 'he says nothing to it')
  }

  it('they are on DECISIONS', async () => {
    await sits()
    pro.swipe('right'); await until('DECISIONS', () => pro.screen.page === 'decisions' || null, 3_000, 20)
    const at = await opens('poster')
    await world.leaves('Poster')
    await begins(60_000)
    await talksOver(at, "the agent's turn")
    // The talk is over by itself, and the glass is back where they were.
    await until('the talk to be over', () => !pro.screen.talk || null, 40_000, 50); await wait(1_500)
    row(`after the talk the glass is on ${pro.screen.page}`)
    const more = await silent(12_000)
    row(`and he comes again: ${more.length ? more.join(' | ') : 'no'}`)
    expect(more).toEqual([])
    expect(pro.screen.page).toBe('decisions')
  }, 360_000)

  // There they lead, and he begins nothing (devices/harness-pro/docs/live-talk.md): what waits is on DECISIONS, and its agent's tile is green.
  const live = async (): Promise<void> => {
    pro.swipe('left'); await until('LIVE', () => pro.screen.page === 'live' && pro.screen.hits.some(({ action }) => action === 'follow') || null, 10_000, 20)
  }
  /** They go back to the light, and he brings what waited. */
  const leaves = async (): Promise<void> => {
    pro.swipe('right'); await until('the light', () => pro.screen.page !== 'live' || null, 3_000, 20)
    const back = Date.now()
    await begins(120_000, 'Chief to bring what waited')
    await talksOver(back, 'they left LIVE')
  }

  it('they are on LIVE', async () => {
    await sits()
    await live()
    const at = await opens('poster')
    await until("its agent's tile to be green", () => pro.screen.news.includes(site) || null, 60_000, 50)
    row(`its agent's tile is green ${secs(Date.now() - at)} s after the agent's turn`)
    const said = await silent(40_000)
    row(`and in ${secs(Date.now() - at)} s he says: ${said.length ? said.join(' | ') : 'nothing'}`)
    expect(said).toEqual([])
    await leaves()
  }, 360_000)

  it('they are on the line of an agent as it opens', async () => {
    await sits()
    await live()
    const at = await opens('poster')
    await wait(12_000)
    // It has answered their good morning from the computer: that is news, and a press says it. With the next one they talk.
    pro.tapOn('follow', docs)
    await until('what is new', () => pro.heard.length > 0 || null, 10_000, 20); await wait(500)
    pro.tapOn('follow', docs)
    await until('its line to listen', () => (pro.screen.mic && pro.screen.line === docs) || null, 3_000, 20)
    const words = 'please look at the page again and tell me what is still missing there before we show it to anybody else tomorrow in the morning at ten thank you'
    const had = pro.heard.length, began = Date.now()
    await pro.says(words)
    const over = pro.heard.slice(had).map(({ text }) => text)
    row(`while they speak, ${secs(Date.now() - began)} s, to ${secs(Date.now() - at)} s after the agent's turn: ${over.length ? over.join(' | ') : 'he says nothing'}`)
    expect(over).toEqual([])
    await wait(100); pro.tapOn('follow', docs)
    const given = await world.given(docs, 'still missing', world.desk, 30_000)
    row(`their words are with its agent: ${given.includes('at ten thank you') ? 'whole' : `"${given}"`}`)
    expect(given).toContain('at ten thank you')
    // It answers there, and nobody else speaks.
    await next(had); await wait(15_000)
    row(`on the line is heard: ${pro.heard.map(({ text }) => text).join(' | ')}`)
    expect(pro.heard.slice(had).map(({ text }) => text), 'what is heard after their words').toEqual([expect.stringMatching(/still missing/)])
    expect(pro.heard.slice(0, had).every(({ text }) => /Good morning/.test(text)), 'and before them').toBe(true)
    await leaves()
  }, 360_000)

  // As long as a real voice takes for a sentence, and as short as the stories' does. Nothing is said to a hold; as quiet ends, what still
  // needs them is brought two seconds after it.
  for (const letters of [15, 7]) it(`they have held the light for quiet, and hold it again; his voice says ${letters} letters a second`, async () => {
    await sits(letters)
    pro.hold()
    const held = await silent(5_000)
    row(`a hold: ${held.length ? held.join(' | ') : 'nothing is said'}`)
    expect(held).toEqual([])
    const at = await opens('poster')
    // Beside its agent he would be as silent without quiet.
    await world.leaves('Poster')
    const said = await silent(45_000)
    row(`quiet, something opens, and in ${secs(Date.now() - at)} s he says: ${said.length ? said.join(' | ') : 'nothing'}`)
    expect(said).toEqual([])
    pro.swipe('right'); await wait(900)
    row(`on DECISIONS: ${pro.screen.hits.filter(({ action }) => action === 'decision').length} row`)
    pro.swipe('left'); await wait(900)
    pro.hold(); const again = Date.now()
    const began = await begins(120_000, 'Chief to bring what waited')
    row(`a second hold, and in ${secs(began - again)} s: "${pro.heard.at(-1)?.text}"`)
    await talksOver(again, 'that sentence')
    expect(began - again).toBeLessThan(8_000)
  }, 420_000)

  for (const how of ['locked', 'asleep']) it(`the Mac is ${how}`, async () => {
    await sits()
    // An alert lights a locked glass too, for a minute (pod_wake.h): what the first agent finished is on the Pro before the lock.
    await until('what docs finished', () => pro.log.some((line) => line.includes(`"t":"summary","agentId":"${docs}"`)) || null, 20_000, 20)
    await world.lock(true)
    await until('a dark glass', () => pro.screen.dark || null, 10_000, 20)
    const at = await opens('poster')
    const pids = how === 'asleep' ? world.processes(world.desk) : []
    if (how === 'asleep') { await wait(3_000); pro.isStill = true; for (const pid of pids) try { process.kill(pid, 'SIGSTOP') } catch { /* it has gone */ } }
    const said = await silent(how === 'asleep' ? 25_000 : 40_000)
    row(`${how}, something opens, and in ${secs(Date.now() - at)} s he says: ${said.length ? said.join(' | ') : 'nothing'}; the glass is ${pro.screen.dark ? 'dark' : `lit, on ${pro.screen.page}`}`)
    expect(said).toEqual([])
    for (const pid of pids) try { process.kill(pid, 'SIGCONT') } catch { /* it has gone */ }
    pro.isStill = false
    if (how === 'asleep') await wait(2_000)
    await world.lock(false)
    const up = Date.now()
    await until('a lit glass', () => !pro.screen.dark || null, 20_000, 20)
    row(`the glass is lit ${secs(Date.now() - up)} s after the unlock`)
    await begins(120_000, 'Chief to bring what waited')
    await talksOver(up, 'the unlock')
  }, 420_000)
})
