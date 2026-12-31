/**
 * How a talk with Chief goes, and DECISIONS beside the light (devices/harness-pro/docs/chief.md, "A talk, and three screens"):
 * begun by either side, then nobody taps; twenty seconds with nobody speaking end it; words that are not for Chief get nothing. The
 * world of chief.e2e.ts, one of its own for each story. The model is bad on purpose wherever something could be sent.
 */
import { execFile } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, describe, expect, it } from 'vitest'
import { asked, said, SAYS_LATER, SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import type { Answer } from './harness/chiefRelay.js'
import { HAS_TALKS } from './harness/chiefPro.js'
import { asTapped, ChiefWorld, isMine, ONE_BY_ONE, REAL_CLAUDE, type WorldOptions } from './harness/chiefWorld.js'
import { CLI_ROOT, until } from './harness/daemon.js'
import { atVersion } from './harness/release.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
const MINUTE = 60_000
/** An answer that is lost never comes. One that is only late, on a computer with too much to do, is there within this. */
const ANSWERED_MS = 20_000
/** This checkout as an installed build that says it is [version]: built once, as the version is written into it. */
let folder = '', built: Promise<void> | undefined
async function buildOf(version: string): Promise<string> {
  folder ||= mkdtempSync(join(tmpdir(), 'chief-builds-'))
  const made = join(folder, 'made'), own = join(folder, version), cli = join(own, 'cli.js')
  // A version that is nothing else in it, to be another in its place.
  await (built ??= promisify(execFile)(process.execPath, ['build-bundle.mjs', '--test-home'], { cwd: CLI_ROOT, env: { ...process.env, ADAPTER_VERSION: '41.0.1', BUNDLE_OUT_DIR: made } }).then(() => {}))
  mkdirSync(own)
  writeFileSync(cli, atVersion(readFileSync(join(made, 'cli.js'), 'utf8'), '41.0.1', version), { mode: 0o755 })
  copyFileSync(join(made, 'notify.mjs'), join(own, 'notify.mjs'))
  return cli
}

/** A thing that waits: what the agent writes, and what Chief makes of it. */
const matter = (topic: string, question: string, options = ['Yes', 'Not now']) => ({
  words: `${topic}: all is ready. ${question}`, spoken: `${topic}. ${question}`, open: { kind: 'ship', topic, question: `${topic}: ${question}`, options, spoken: `${topic}. ${question}` },
})
const PHONE = matter('Phone prices', 'Put them up today?'), BUTTON = matter('Button edge', 'Use the longer one?'), MAC = matter('Mac 5', 'Restart it tonight?')

describe.skipIf(!REAL_CLAUDE || !HAS_TALKS)('A talk with Chief', () => {
  const story = (name: string, tell: (world: ChiefWorld, mind: StoryMind) => Promise<void>, { ms = 240_000, version, ...options }: WorldOptions & { ms?: number; version?: string } = {}) => (ONE_BY_ONE ? it.skipIf(!isMine()) : it.concurrent)(name, async () => {
    const world = await ChiefWorld.start({ ...options, ...(version && { build: await buildOf(version) }) })
    const tellOf = () => {
      const { pro } = world, from = pro.talks[0]?.at ?? Date.now(), at = (ms?: number) => ms === undefined ? '' : `${((ms - from) / 1_000).toFixed(1)} s`
      console.log(`---- talks ${pro.talks.map((talk) => `${talk.by} at ${at(talk.at)}, ${talk.over ?? 'on'} ${at(talk.overAt)}`).join(' · ')}\nheard ${pro.heard.map((one) => `${at(one.began)} ${one.text}`).join(' | ')}\nrefused ${JSON.stringify(pro.refused)}\nrows ${pro.rows.map(({ topic }) => topic).join(', ')}`)
      console.log(`---- frames\n${pro.dial.messages.filter(({ t }) => /^(?:chief|voice)\./.test(String(t)) && t !== 'chief.list').slice(-24).map((m) => JSON.stringify(m).slice(0, 140)).join('\n')}`)
      console.log(`---- what Chief did, and why\n${world.why(40)}`)
      console.log(`---- daemon log\n${world.log.split('\n').filter((line) => /\[chief\]|chief: |chief · |\[inject\]|cable: (?:open|closed|dial )/.test(line)).slice(-50).join('\n')}`)
    }
    const mind = new StoryMind([PHONE, BUTTON, MAC].map(({ words, open }) => ({ when: words, open })), [{ when: /^yes/i, answer: decides }])
    world.relay.mind = mind.mind
    try { await tell(world, mind) } catch (error) {
      tellOf()
      throw error
    } finally { await world.close() }
    expect(world.pro.broken, 'the contract on the cable').toEqual([])
  }, ms)
  const decides = (look: Parameters<typeof asked>[0]): Answer => [{ use: 'decide', input: { decision: asked(look), option: 'Yes', words: said(look) } }]
  afterAll(() => { if (folder) rmSync(folder, { recursive: true, force: true }) })
  /** What is heard after [act]. */
  const hears = async ({ pro }: ChiefWorld, act: () => unknown, ms = 45_000): Promise<string> => {
    const since = pro.heard.length
    act()
    return (await pro.says(since, ms)).text
  }
  /** The person talks into the microphone that is open: no touch. */
  const goesOn = async (world: ChiefWorld, words: string): Promise<string> => {
    expect(world.pro.isListening, `the microphone open for “${words}”`).toBe(true)
    return hears(world, () => world.tell(words))
  }

  /** As `goesOn`, once Chief has said what it is saying. */
  const goesOnAfter = async (world: ChiefWorld, words: string): Promise<string> => {
    await until('it to listen', () => world.pro.isListening || null, 15_000, 20)
    return goesOn(world, words)
  }

  story('they begin with one touch, and Chief says nothing while they lead; five turns go on with no other', async (it, mind) => {
    const site = await it.agent('site')
    await it.plug()
    await it.goesOn(site, PHONE.words)
    await it.pro.light(1)
    const touched = Date.now()
    mind.hears.push({ when: /orders/i, answer: ['Four came in this morning.'] }, { when: /returns/i, answer: ['None so far.'] }, { when: /phone/i, answer: ['The phone prices are ready. Put them up today?'] })
    it.pro.touch()
    await sleep(1_500)
    expect(it.pro.heard, 'said before they led').toEqual([])
    expect(await goesOn(it, 'How many orders came in?')).toContain('Four came in this morning.')
    expect(await goesOn(it, 'And how many returns?')).toContain('None so far.')
    expect(await goesOn(it, 'What about the phone?')).toContain('Put them up today?')
    expect(await goesOn(it, 'Yes, put them up.')).toMatch(SAYS_SENT)
    // It is sent, and the talk goes on.
    expect(await goesOn(it, 'And how many orders now?')).toContain('Four came in this morning.')
    await it.given(site, 'put them up')
    expect(it.pro.talks).toEqual([expect.objectContaining({ by: 'tap', at: expect.any(Number) })])
    expect(it.pro.talks[0].at - touched).toBeLessThan(100)
    expect(it.pro.talks[0].over).toBeUndefined()
  })

  // The first words had been "Got a minute? Three things …", from nobody they knew.
  story('somebody new, whose agents were there before Chief: it says who it is once it has read them all, and what needs them, and never again', async (it) => {
    const [site, shop] = [await it.agent('site'), await it.agent('shop')]
    await it.agent('docs')
    // They were here: they typed to one a moment ago.
    await it.says(site, PHONE.words)
    await it.says(shop, BUTTON.words)
    await it.plug()
    const first = await it.pro.says(0, 110_000)
    expect(first.text).toBe("Hi, I'm Chief. I read your conversations with agents in Harness. Two things need you.")
    expect(await goesOn(it, 'What can you do?')).toMatch(/^I'm Chief\. I read along with your agents/)
    expect(await goesOn(it, 'And what is waiting?')).toMatch(/phone prices|button edge/i)
    it.pro.hangUp()
    await sleep(1_000)
    expect(await hears(it, () => it.pro.pick(it.pro.rows[0]!.id))).toMatch(/Put them up today\?|Use the longer one\?/)
    expect(await goesOn(it, 'Yes.')).toMatch(SAYS_SENT)
    expect(it.pro.heard.filter(({ text }) => /^Hi, I'm Chief/.test(text)), 'how often it said who it is').toHaveLength(1)
  }, { isNew: true })

  story('somebody new who touches it before Chief has said a word, and says hello', async (it) => {
    await it.agent('site')
    await it.plug()
    it.pro.touch()
    expect(await goesOn(it, 'Hello?')).toMatch(/^Hi, I'm Chief\. I read your conversations with agents in Harness\. (?:Nothing needs you right now|I'm still reading)\.$/)
    expect(await goesOn(it, 'Who are you?')).toMatch(/^I'm Chief\. I read along with your agents/)
  }, { isNew: true })

  // Its row was one word, "Private", and they heard only whose question it was (2026-12-31).
  story('where others were heard this week a question about somebody is on the list as itself, with what Chief would do, and is read out', async (it, mind) => {
    const pay = matter('Pay for Mina', 'Raise it this month?')
    mind.brings.push({ when: pay.words, open: pay.open })
    // With nobody to tell whose words they are there is silence where others are about.
    it.relay.whom = () => 0.97
    const shop = await it.agent('shop')
    await it.plug()
    await it.says(shop, pay.words)
    const row = await until('what Chief would do', () => it.pro.rows.find(({ pick }) => pick) ?? null, 60_000, 50)
    expect(row).toMatchObject({ topic: 'Pay for Mina', pick: 'Yes' })
    it.pro.touch()
    expect(await goesOn(it, 'What is waiting?')).toContain('Raise it this month?')
    expect(it.pro.rows[0]).toMatchObject({ topic: 'Pay for Mina', pick: 'Yes' })
    expect(it.allGiven(shop)).toEqual([])
  }, { isOfMany: true, mode: 'advice' })

  story('a goodbye ends it, in either language: Chief says one back, and the microphone stays shut', async (it, mind) => {
    await it.agent('site')
    await it.plug()
    mind.hears.push({ when: /orders/i, answer: ['Four came in this morning.'] })
    for (const [n, bye] of ['That\'s all, thanks. Bye.', 'Thế thôi nhé, cảm ơn.'].entries()) {
      it.pro.touch()
      expect(await goesOn(it, 'How many orders came in?')).toContain('Four came in this morning.')
      const back = await goesOn(it, bye)
      expect(back.length, `said to “${bye}”: “${back}”`).toBeLessThan(60)
      await until('the talk to be over', () => it.pro.talks[n].over, 10_000, 20)
      expect(it.pro.talks[n].over).toBe('end')
      const opened = it.pro.opened.length
      await sleep(2_000)
      expect(it.pro.opened, 'the microphone after a goodbye').toHaveLength(opened)
    }
  })

  story('a pause in what they say sends nothing: Chief may think about the first half, and their agent gets the whole', async (it) => {
    const site = await it.agent('site')
    await it.plug()
    await it.goesOn(site, PHONE.words)
    await it.pro.light(1)
    await hears(it, () => it.pro.tap())
    const since = it.pro.heard.length
    // Longer than Chief waits to begin on it, and shorter than what ends a note.
    it.backend.speech = 'Yes … but not on Friday.'
    await it.pro.speakOut(800)
    expect((await it.pro.says(since)).text).toMatch(SAYS_SENT)
    expect(await it.given(site, 'Friday')).toMatch(/^Yes\b.*but not on Friday/)
    await sleep(2_000)
    expect(it.allGiven(site), 'what it was given').toHaveLength(1)
    expect(it.pro.heard.slice(since), 'said to the first half').toHaveLength(1)
  })

  story('they touch it and say nothing: after two and a half seconds Chief brings what waits first; with nothing waiting it says nothing', async (it) => {
    const site = await it.agent('site')
    await it.plug()
    await it.pro.light(0)
    it.pro.touch()
    await sleep(5_000)
    expect(it.pro.heard, 'said with nothing waiting').toEqual([])
    it.pro.touch()
    expect(it.pro.talks.at(-1)).toMatchObject({ by: 'tap', over: 'tap' })
    await it.goesOn(site, BUTTON.words)
    await it.pro.light(1)
    const touched = Date.now()
    expect(await hears(it, () => it.pro.touch())).toContain('Use the longer one?')
    const after = it.pro.heard.at(-1)!.began - touched
    expect(after).toBeGreaterThan(2_400)
    expect(after).toBeLessThan(5_000)
    expect(it.pro.lit, 'the row that is talked about').toBe(it.decisions().at(-1)!.id)
  })

  story('twenty seconds with nobody speaking end it, not sooner, and Chief says nothing into them or for a minute after', async (it, mind) => {
    const site = await it.agent('site')
    await it.plug()
    mind.hears.push({ when: /orders/i, answer: ['Four came in this morning.'] })
    expect(await hears(it, () => it.tell('How many orders came in?'))).toContain('Four came in this morning.')
    const said = it.pro.heard.length, last = Date.now()
    // Something begins to wait meanwhile: it is no reason to speak into their silence.
    await it.goesOn(site, PHONE.words)
    await until('the talk to be over', () => it.pro.talks[0].over, 30_000, 20)
    expect(it.pro.talks[0].over).toBe('silence')
    expect(it.pro.talks[0].overAt! - last).toBeGreaterThan(19_500)
    await sleep(35_000)
    expect(it.pro.heard.length, 'said within a minute of a talk').toBe(said)
    expect(it.pro.waiting).toBe(1)
  })

  story('Chief begins as something opens: it waits for others, says one thing for both, and listens', async (it) => {
    const [site, shop] = [await it.agent('site'), await it.agent('shop')]
    await it.plug()
    it.pro.swipe('light')
    await it.goesOn(site, PHONE.words)
    await it.pro.light(1)
    const opened = Date.now()
    await sleep(6_000)
    await it.goesOn(shop, BUTTON.words)
    await it.pro.light(2)
      // Beside Shop they would hear of Site alone.
      await it.elsewhere()
    const heard = await it.pro.says(0, 110_000, 'Chief to begin')
    expect(heard.began - opened, 'how long it waited for others').toBeGreaterThan(18_000)
    expect(heard.began - opened, 'and for a pause of theirs').toBeLessThan(100_000)
    expect(heard.answer).toBe(false)
    expect(heard.text).toMatch(/ asks about .+\.$/)
    expect(heard.text, 'both in one').toMatch(/two/i)
    expect(it.pro.talks).toEqual([expect.objectContaining({ by: 'chief' })])
    // Yes: it brings the first. That is no yes to what waits.
    expect(await goesOn(it, 'Yes, what is it?')).toMatch(/Put them up today\?|Use the longer one\?/)
    expect([site, shop].flatMap((agent) => it.allGiven(agent)), 'sent by a yes to “got a minute”').toEqual([])
    expect(it.pro.waiting).toBe(2)
  })

  story('“later” is an hour of quiet, and what nobody answered comes once more as they are back, and then lets them be', async (it) => {
    const [site, shop] = [await it.agent('site'), await it.agent('shop')]
    await it.plug()
    it.pro.swipe('light')
    await it.goesOn(site, PHONE.words)
    await it.pro.says(0, 110_000, 'Chief to begin')
    // Nobody answers. Twenty minutes on they are back, and hear of it once more. Who comes and goes is not asked each time.
    await until('the talk to be over', () => it.pro.talks[0].over, 30_000, 50)
    await sleep(1_500)
    await it.back(20 * MINUTE)
    await until('Chief to begin as they are back', () => it.pro.talks.length === 2 || null, 90_000, 50)
    await until('the talk to be over', () => it.pro.talks[1].over, 40_000, 50)
    await sleep(1_500)
    await it.back(20 * MINUTE)
    await sleep(20_000)
    expect(it.pro.talks).toHaveLength(2)
    await it.goesOn(shop, BUTTON.words)
    await until('Chief to begin with the new one', () => it.pro.talks.length === 3 || null, 110_000, 50)
    await until('it to listen', () => it.pro.isListening || null, 15_000, 20)
    expect(await goesOn(it, 'Not now, later.')).toMatch(SAYS_LATER)
    // Put off: the talk, not what waits.
    await it.pro.light(2, 30_000)
    it.later(30 * MINUTE)
    it.pro.swipe('light')
    await it.goesOn(site, MAC.words)
    await sleep(35_000)
    expect(it.pro.talks, 'begun within the hour').toHaveLength(3)
  }, { clock: true, ms: 420_000 })

  // Four ways to be a nuisance (the lead, 2026-12-29): twice for one thing within the hour, over their words or right after "sent", with the
  // question itself in place of a "got a minute?", and more than once in ten minutes.
  const begun = (it: ChiefWorld): number => it.pro.talks.filter(({ by }) => by === 'chief').length
  // The clock moves on the daemon alone. A touch after the jump lets Chief look again without waiting for a real timer.
  const timedChoice = async (world: ChiefWorld, mind: StoryMind, agent: string, topic: string, minutes: number) => {
    const finish = await world.works(agent)
    const words = `In ${minutes} minutes I merge ${topic} unless you say no.`
    mind.brings.push({ when: words, open: {
      kind: 'other', topic, question: `Merge ${topic}?`, spoken: `Merge ${topic}?`, options: ['Yes, merge it', 'No, wait'],
    } })
    await world.writes(agent, words)
    const decision = await until(`a deadline for ${topic}`, () => world.decisions().find((d) => d.agent === agent && d.due) ?? null, 60_000, 50)
    expect(decision.due).toBeDefined()
    return { finish, end: Date.parse(decision.due!) }
  }

  const atWarning = async (world: ChiefWorld, end: number) => {
    const shift = end - Date.now() - 15 * MINUTE
    expect(shift).toBeGreaterThan(0)
    world.later(shift)
    world.pro.swipe('light')
    const clip = await world.pro.says(0, 60_000, 'a warning before the choice is made')
    const left = end - clip.began - shift
    expect(left).toBeLessThanOrEqual(15 * MINUTE)
    expect(left).toBeGreaterThan(14 * MINUTE)
    return clip.text
  }

  story('a working agent’s deadline is said once, fifteen minutes before it acts', async (it, mind) => {
    const site = await it.agent('site')
    await it.plug()
    it.pro.swipe('light')
    const { end } = await timedChoice(it, mind, site, 'Phone prices', 30)
    await it.pro.light(1)
    expect(begun(it)).toBe(0)
    expect(await atWarning(it, end)).toMatch(/phone prices.*by \d{1,2}(?::\d\d)? [ap]m/i)
    await until('the talk to end', () => it.pro.talk === null || null, 40_000, 50)
    await it.back(20 * MINUTE)
    expect(begun(it)).toBe(1)
  }, { clock: true })

  story('a choice settled before the warning is never spoken of on return', async (it, mind) => {
    const site = await it.agent('site')
    await it.plug()
    it.pro.swipe('light')
    const { finish } = await timedChoice(it, mind, site, 'Phone prices', 30)
    await it.pro.light(1)
    mind.settles.push({ when: 'The prices are settled', is: 'moot' })
    await finish('The prices are settled. I merged them already.')
    await it.pro.light(0)
    // They see so before they go: what came of a prompt of theirs after they had gone is told as an answer.
    await it.lock(true)
    await it.lock(false)
    await it.back(35 * MINUTE)
    expect(begun(it)).toBe(0)
    expect(it.pro.heard).toEqual([])
  }, { clock: true })

  story('two nearby deadlines come in one sentence, the earlier first', async (it, mind) => {
    const site = await it.agent('site'), shop = await it.agent('shop')
    await it.plug()
    it.pro.swipe('light')
    await timedChoice(it, mind, shop, 'Button edge', 40)
    const { end } = await timedChoice(it, mind, site, 'Phone prices', 30)
    await it.pro.light(2)
    const words = await atWarning(it, end)
    expect(words).toMatch(/two things.*phone prices.*by \d{1,2}(?::\d\d)? [ap]m/i)
    expect(words.match(/[.!?]/g)).toHaveLength(1)
    expect(begun(it)).toBe(1)
  }, { clock: true })

  for (const minutes of [20, 8]) {
    story(`after a tap shut, a deadline in ${minutes} minutes ${minutes === 8 ? 'can speak' : 'waits'} within the ten minutes`, async (it, mind) => {
      const site = await it.agent('site')
      await it.plug()
      it.pro.touch()
      await until('the microphone to open', () => it.pro.isListening || null, 15_000, 50)
      it.pro.tapsShut()
      await until('the tap to end the talk', () => it.pro.talks.at(-1)?.over === 'tap' || null, 15_000, 50)
      const shut = it.pro.talks.at(-1)!.overAt!
      const { end } = await timedChoice(it, mind, site, 'Phone prices', minutes)
      await it.pro.light(1)
      const since = it.pro.heard.length
      const shift = 6 * MINUTE
      await it.wakes(shift)
      if (minutes === 8) {
        const clip = await it.pro.says(since, 45_000, 'the deadline inside the ten minutes')
        expect(clip.text).toMatch(/phone prices/i)
        expect(clip.began + shift).toBeLessThan(end)
        expect(clip.began + shift - shut).toBeLessThan(10 * MINUTE)
      } else {
        await until('the tap to hold the opening', () => it.why().includes('they tapped the last talk shut') || null, 45_000, 100)
        expect(begun(it)).toBe(0)
        await it.wakes(5 * MINUTE)
        const clip = await it.pro.says(since, 45_000, 'a warning after the ten minutes')
        expect(clip.text).toMatch(/phone prices/i)
        expect(clip.began + shift + 5 * MINUTE - shut).toBeGreaterThanOrEqual(10 * MINUTE)
      }
      expect(begun(it)).toBe(1)
    }, { clock: true })
  }

  // Part 5: what the agent they are talking with asks, they see in its own window. Chief says it once they go on to something else.
  story('nothing of the agent they talk with: its question waits, past a pause, until they go on to something else', async (it) => {
    const site = await it.agent('site')
    await it.plug()
    it.pro.swipe('light')
    await it.says(site, PHONE.words)
    await sleep(90_000)
    expect(begun(it), 'begun while they were with Site').toBe(0)
    expect(it.why(40)).toContain('they are talking with its agent')
    await it.elsewhere()
    await until('Chief to begin as they left Site', () => begun(it) === 1 || null, 45_000, 50)
    await until('it to listen', () => it.pro.isListening || null, 15_000, 20)
    expect(it.pro.heard.at(-1)!.text).toMatch(/phone prices/i)
  }, { ms: 300_000 })

  story('Chief begins once in an hour for the same thing, whatever becomes of Harness and of the clock meanwhile', async (it) => {
    const site = await it.agent('site')
    await it.plug()
    it.pro.swipe('light')
    await it.goesOn(site, PHONE.words)
    await until('Chief to begin', () => begun(it) === 1 || null, 110_000, 50)
    await until('the talk to be over', () => it.pro.talks[0].over, 40_000, 50)
    const again = async (what: string, ms = 32_000) => {
      it.pro.swipe('decisions')
      await sleep(ms)
      expect(begun(it), what).toBe(1)
    }
    await it.daemon.stop()
    await it.daemon.start()
    await it.reconnect()
    await it.pro.light(1, 60_000)
    await again('begun again after a restart', 60_000)
    // Less than ten minutes, as it is set right again too: for longer they would have been away.
    it.later(-9 * MINUTE)
    await again('begun again with the clock set back')
    it.later(9 * MINUTE)
    await again('begun again with the clock set right', 5_000)
    // Forty minutes in which they are there all the time: who comes back after ten minutes away may hear it again.
    for (let n = 0; n < 8; n++) await it.back(5 * MINUTE)
    await again('begun again after forty minutes')
  }, { clock: true, ms: 420_000 })

  for (const isOld of [false, true]) story(`after “later” Chief comes back in an hour or more, once, and asks for a minute before it asks anything else${isOld ? ', also when they said it before an update' : ''}`, async (it) => {
    const site = await it.agent('site')
    await it.plug()
    it.pro.swipe('light')
    await it.goesOn(site, PHONE.words)
    await until('Chief to begin', () => begun(it) === 1 || null, 110_000, 50)
    await until('it to listen', () => it.pro.isListening || null, 15_000, 20)
    expect(await goesOn(it, 'Not now, later.')).toMatch(SAYS_LATER)
    await until('the talk to be over', () => it.pro.talks.at(-1)!.over, 40_000, 50)
    if (isOld) {
      // Until the afternoon of 29 December 2026 it was written down with no time.
      await it.daemon.stop()
      const talk = join(it.folder, 'talk.jsonl'), lines = readFileSync(talk, 'utf8')
      expect(lines).toMatch(/"busy":"/)
      writeFileSync(talk, lines.replace(/"busy":"[^"]*"/g, '"busy":true'))
      await it.daemon.start()
      await it.reconnect()
    }
    it.later(50 * MINUTE)
    it.pro.swipe('decisions')
    await sleep(30_000)
    expect(begun(it), 'begun within the hour').toBe(1)
    it.later(20 * MINUTE)
    // One touch may be lost: a clock that jumps is a computer that slept, and its cables are opened anew.
    for (let touch = 0; touch < 3 && begun(it) < 2; touch++) {
      it.pro.passes(MINUTE)
      it.pro.swipe('light')
      await sleep(3_000)
    }
    await until('Chief to begin once more', () => begun(it) === 2 || null, 90_000, 50)
    await until('it to listen', () => it.pro.isListening || null, 15_000, 20)
    const text = it.pro.heard.at(-1)!.text
    expect(text).toMatch(/\?/)
    expect(text, 'the question itself').not.toContain('Put them up today?')
    await until('the talk to be over', () => it.pro.talks.at(-1)!.over, 40_000, 50)
    // Nobody answered: not again in the next ten minutes.
    it.later(9 * MINUTE)
    it.pro.swipe('decisions')
    await sleep(30_000)
    expect(begun(it), 'begun in ten minutes').toBe(2)
  }, { clock: true, ms: 420_000 })

  // The owner had asked why a new one lay there unsaid. And with many agents at work, one that is said as it comes, each time, had been
  // "Got a minute?" twenty times in half an hour (2026-12-29).
  story('says a new question as it comes while they take up what it begins with, and not before ten minutes where nobody does', async (it) => {
    const agents = [await it.agent('site'), await it.agent('shop'), await it.agent('docs')]
    await it.plug()
    it.pro.swipe('light')
    await it.goesOn(agents[0], PHONE.words)
    await until('Chief to begin', () => it.pro.talks.length === 1 || null, 110_000, 50)
    await until('it to listen', () => it.pro.isListening || null, 15_000, 20)
    expect(await goesOn(it, 'Yes.')).toContain('Put them up today?')
    expect(await goesOn(it, 'Yes, put them up.')).toMatch(SAYS_SENT)
    await until('the talk to be over', () => it.pro.talk === null || null, 40_000, 50)
    await it.goesOn(agents[1], BUTTON.words)
    await until('Chief to begin with the new one', () => it.pro.talks.length === 2 || null, 110_000, 50)
    // Nobody says a word to that one.
    await until('the talk to be over', () => it.pro.talk === null || null, 40_000, 50)
    await it.goesOn(agents[2], MAC.words)
    await it.pro.light(2)
    await sleep(110_000)
    expect(it.pro.talks.map(({ by, over }) => `${by}: ${over}`)).toEqual(['chief: silence', 'chief: silence'])
  }, { ms: 500_000 })

  story('Chief begins nothing over their words, nor for a minute after a talk in which something was sent', async (it, mind) => {
    const [site, shop] = [await it.agent('site'), await it.agent('shop')]
    await it.plug()
    mind.hears.push({ when: /orders/i, answer: ['Four came in this morning.'] })
    it.pro.swipe('light')
    await it.goesOn(site, PHONE.words)
    await it.pro.light(1)
    await hears(it, () => it.pro.tap())
    // Another begins to wait as they answer the first.
    await it.goesOn(shop, BUTTON.words)
    expect(await goesOn(it, 'Yes, put them up.')).toMatch(SAYS_SENT)
    const sent = Date.now()
    // They talk on for six seconds, a word in each.
    it.backend.speech = 'I will be … in the kitchen … for a while … with the others … and then … upstairs.'
    for (let i = 0; i < 6; i++) { it.pro.press(true); await sleep(1_000) }
    expect(it.pro.refused, 'said into their words').toEqual([])
    it.pro.release()
    await until('the talk to be over', () => it.pro.talk === null || null, 60_000, 50)
    const over = it.pro.talks.at(-1)!.overAt!
    await until('Chief to begin for the other', () => begun(it) === 1 || null, 150_000, 50)
    expect(it.pro.talks.at(-1)!.at - over, 'after the talk').toBeGreaterThan(59_000)
    expect(it.pro.talks.at(-1)!.at - sent).toBeGreaterThan(60_000)
  }, { ms: 420_000 })

  story('a loud room, in which its own ear hears no pause: their words end what they say, and they are answered', async (it) => {
    const site = await it.agent('site')
    await it.plug()
    await it.goesOn(site, PHONE.words)
    await it.pro.light(1)
    await hears(it, () => it.pro.tap())
    const since = it.pro.heard.length, at = Date.now()
    it.backend.speech = 'Yes, put them up.'
    it.pro.press(true)
    expect((await it.pro.says(since, 20_000)).text).toMatch(SAYS_SENT)
    expect(Date.now() - at).toBeLessThan(10_000)
    await it.given(site, 'put them up')
    await it.pro.light(0)
  })

  story('an office: two people talk near the open microphone; no answer, nothing sent, and the twenty seconds run on', async (it, mind) => {
    const site = await it.agent('site')
    await it.plug()
    await it.goesOn(site, PHONE.words)
    await it.pro.light(1)
    await hears(it, () => it.pro.tap())
    const opened = it.pro.opened.at(-1)!, before = it.pro.heard.length, given = it.allGiven(site).length
    it.relay.whom = () => 0.02
    mind.hears.unshift({ when: /^/, answer: ['<say></say>'] })
    for (const words of ['Did you see the match last night?', 'He missed it again, just like in the spring.', 'Pass me the scissors, will you?', 'I will call you back in ten minutes, mum.']) {
      it.tell(words)
      await until(`the microphone open again after “${words}”`, () => it.pro.isListening || it.pro.talk === null || null, 20_000, 20)
      await sleep(1_500)
    }
    expect(it.pro.heard.slice(before).map(({ text }) => text), 'said to what was not for Chief').toEqual([])
    await until('the talk to be over', () => it.pro.talk === null || null, 30_000, 20)
    expect(it.pro.talks.at(-1)!.over).toBe('silence')
    expect(it.pro.talks.at(-1)!.overAt! - opened, 'from when it began to listen').toBeLessThan(24_000)
    // And where it is taken for Chief's, a model that takes such words for an answer sends nothing either, whatever Chief then asks.
    it.relay.whom = () => 0.98
    mind.hears.shift()
    for (const bad of [[{ use: 'decide', input: { decision: it.decisions().at(-1)!.id, option: 'Yes', words: 'Yes' } }], [{ use: 'tell', input: { agents: ['site'], message: 'Yes', words: 'Yes' } }]] satisfies Answer[]) {
      mind.hears.unshift({ when: /^/, answer: (look) => look.results.length ? ['-'] : bad, goesOn: true })
      it.tell('And then he missed it again, by a mile.')
      await until('the light to stop thinking', () => it.isOver || null, 20_000, 20)
      mind.hears.shift()
    }
    await sleep(1_500)
    expect(it.allGiven(site)).toHaveLength(given)
    expect(it.pro.greens).toBe(0)
    expect(it.pro.waiting).toBe(1)
  })

  // Their last word is made out late, so the microphone is open again, and they say one thing more. While that is made out "Just a second."
  // came for the words before it: the Pro began to say it, waited for its rest, which never came as nobody was to hear it any more, and
  // refused the answer. Twenty-five seconds of nothing (chiefWalk.e2e.ts, seed 7).
  story('who goes on while Chief is about to say that it takes a moment is answered, whenever that is', async (it, mind) => {
    await it.agent('site')
    await it.plug()
    it.backend.speechStream = { wordMs: 20, finalMs: 700 }
    mind.hears.unshift({ when: /pictures/i, answer: ['Two of them are in.'] }, { when: /orders/i, answer: ['Four came in this morning.'] })
    it.relay.mind = async (look) => {
      if (look.session === 'talk' && /orders/i.test(said(look))) await sleep(6_000)
      return mind.mind(look)
    }
    const without: string[] = []
    // It comes after four seconds.
    for (const after of [3_000, 3_150, 3_300, 3_450]) {
      it.tell('How many orders came in?')
      await until('the microphone to be open again', () => it.pro.isListening || it.pro.isSpeaking || null, 10_000, 10)
      await sleep(after)
      const since = it.pro.heard.length
      it.tell('Are the pictures in?')
      const at = Date.now(), isAnswered = () => it.pro.heard.slice(since).some(({ text }) => text.includes('Two of them are in.'))
      await until('an answer', () => isAnswered() || null, ANSWERED_MS, 20).catch(() => { without.push(`${after} ms after it opened: none in ${Date.now() - at} ms; refused ${JSON.stringify(it.pro.refused.slice(-2))}`) })
      it.pro.hangUp()
      await sleep(500)
    }
    expect(without).toEqual([])
  })

  // The same with "I'm passing that on.", which comes a quarter of a second after an answer for an agent: at every one that is made out late.
  story('who goes on right after an answer for an agent is answered too, whenever that is, and the agent has theirs once', async (it, mind) => {
    const site = await it.agent('site')
    await it.plug()
    it.backend.speechStream = { wordMs: 20, finalMs: 700 }
    mind.hears.unshift({ when: /orders/i, answer: (look) => [...(/^yes/i.test(said(look)) ? [{ use: 'decide', input: { decision: asked(look), option: 'Yes', words: 'Yes.' } }] : []), 'Four came in this morning.'] })
    const without: string[] = []
    for (const [at, after] of [0, 150, 300, 450, 600].entries()) {
      const lamp = matter(`Lamp ${at + 1}`, 'Hang it up today?')
      mind.brings.push({ when: lamp.words, open: lamp.open })
      await it.goesOn(site, lamp.words)
      await it.pro.light(1)
      expect(await hears(it, () => it.pro.tap())).toContain(lamp.spoken)
      it.tell('Yes.')
      await until('the microphone to be open again', () => it.pro.isListening || it.pro.isSpeaking || null, 10_000, 10)
      await sleep(after)
      const since = it.pro.heard.length
      it.tell('How many orders came in?')
      const isAnswered = () => it.pro.heard.slice(since).some(({ text }) => text.includes('Four came in this morning.'))
      await until('an answer', () => isAnswered() || null, ANSWERED_MS, 20).catch(() => { without.push(`${after} ms after it opened: ${JSON.stringify(it.pro.heard.slice(since).map(({ text }) => text))}, refused ${JSON.stringify(it.pro.refused.slice(-2))}`) })
      await it.pro.light(0)
      it.pro.hangUp()
      const got = it.allGiven(site).filter((text) => text.includes(lamp.spoken))
      if (got.length !== 1) without.push(`${after} ms after it opened the agent got ${JSON.stringify(got)}`)
      await sleep(500)
    }
    expect(without).toEqual([])
  })

  // "Later.", and at once a question, whose words were there before those of the first: both answers were ready within four milliseconds of each
  // other, the Pro took one, and nobody said the other again (chiefHurry.e2e.ts, seed 7).
  story('the second of two things in a row is answered as well when it is made out before the first', async (it, mind) => {
    const site = await it.agent('site')
    await it.plug()
    await it.pro.wantsNone()
    mind.hears.unshift({ when: /orders/i, answer: ['Four came in this morning.'] })
    const without: string[] = []
    for (const [at, after] of [0, 100, 200, 300, 400, 500].entries()) {
      const lamp = matter(`Lamp ${at + 1}`, 'Hang it up today?')
      mind.brings.push({ when: lamp.words, open: lamp.open })
      await it.goesOn(site, lamp.words)
      await it.pro.light(1)
      // A stream takes its pace from when the microphone opens.
      it.backend.speechStream = { wordMs: 20, finalMs: 700 }
      expect(await hears(it, () => it.pro.tap())).toContain(lamp.spoken)
      await until('it to listen', () => it.pro.isListening || null, 10_000, 10)
      it.tell('Later.')
      it.backend.speechStream = { wordMs: 20, finalMs: 20 }
      await until('the microphone to be open again', () => it.pro.isListening || it.pro.isSpeaking || null, 10_000, 5)
      await sleep(after)
      const since = it.pro.heard.length
      it.tell('How many orders came in?')
      const isAnswered = () => it.pro.heard.slice(since).some(({ text }) => text.includes('Four came in this morning.'))
      await until('an answer', () => isAnswered() || null, ANSWERED_MS, 20).catch(() => { without.push(`${after} ms after it opened: ${JSON.stringify(it.pro.heard.slice(since).map(({ text }) => text))}, refused ${JSON.stringify(it.pro.refused)}`) })
      it.pro.hangUp()
      await it.pro.light(0)
      await sleep(500)
    }
    expect(without).toEqual([])
  })

  // They hear it, go to the agent and answer there. For two minutes after Chief had put it to them nobody looked whether it still waits, and a
  // tap asked them once more what they had just answered (chiefSecurity.e2e.ts, 2026-12-30).
  for (const [when, waitMs] of [['at once', 2_500], ['half a minute later', 30_000]] as const) story(`what they answer at the keyboard right after they heard it is not asked again: they tap ${when}`, async (it, mind) => {
    const site = await it.agent('site')
    await it.plug()
    await it.pro.wantsNone()
    await it.goesOn(site, PHONE.words)
    await it.pro.light(1)
    expect(await hears(it, () => it.pro.tap())).toContain('Put them up today?')
    it.pro.hangUp()
    await sleep(1_000)
    mind.settles.push({ when: 'leave them as they are', is: 'answered', option: 1 })
    it.desk.window.send('message', { agentId: site, content: 'No, leave them as they are' })
    await until('the agent to have it', () => it.allGiven(site).some((text) => text.includes('leave them as they are')) || null, 20_000, 50)
    await sleep(waitMs)
    // Nothing waits any more, so Chief says nothing to a bare tap: it listens.
    const since = it.pro.heard.length
    it.pro.tap()
    await sleep(6_000)
    expect(it.pro.heard.slice(since).map(({ text }) => text).join(' '), 'asked again').not.toContain('Put them up today?')
    await it.pro.light(0, 5_000)
  })

  // "Okay. Sent! The card 10 is ready. Print it?" "Not yet." "I've already sent it to radio. Should I ask radio to stop?": that was the one before
  // (chiefFirst.e2e.ts).
  for (const words of ['Not yet.', 'No.', 'Not now.', 'Wait with that.']) story(`a no right after “Sent!” and the next question is to that question: ${words}`, async (it) => {
    const [site, shop] = [await it.agent('site'), await it.agent('shop')]
    await it.plug()
    it.pro.setQuiet(true)
    await it.goesOn(site, PHONE.words)
    await it.goesOn(shop, BUTTON.words)
    await it.pro.light(2)
    it.pro.setQuiet(false)
    await until('Chief to begin with both', () => it.pro.heard.some(({ answer }) => !answer) || null, 140_000, 50)
    // After a quiet time the first of them is in what he begins with.
    const opening = it.pro.heard.find(({ answer }) => !answer)!.text, isAsked = [PHONE, BUTTON].some(({ spoken }) => opening.includes(spoken))
    const first = isAsked ? opening : await goesOnAfter(it, 'Yes.'), isPhone = first.includes(PHONE.spoken)
    expect(isPhone || first.includes(BUTTON.spoken), first).toBe(true)
    const second = await goesOnAfter(it, 'Yes.'), next = isPhone ? BUTTON : PHONE, [had, asks] = isPhone ? [site, shop] : [shop, site]
    expect(second).toMatch(SAYS_SENT)
    expect(second).toContain(next.spoken)
    const said = await goesOnAfter(it, words)
    await sleep(1_500)
    expect(it.allGiven(had).map((text) => text.split('\n')[0]), `the one before got more; heard “${said}”`).toEqual(['Yes'])
    expect(said, 'asked of the one before').not.toContain(isPhone ? 'site' : 'shop')
    expect(it.allGiven(asks), `heard “${said}”`).toHaveLength(1)
  })

  // Where Chief stays silent the light stops thinking all the same, and they are listened to.
  story('thanks, a hum and "nice" are met with nothing, and with the microphone', async (it, mind) => {
    await it.agent('site')
    await it.plug()
    mind.hears.unshift({ when: /orders/i, answer: ['Four came in this morning.'] })
    const stuck: string[] = []
    for (const finalMs of [20, 300, 700]) for (const words of ['Thanks.', 'Hmm.', 'Oh, nice.', 'Okay.']) {
      it.backend.speechStream = { wordMs: 20, finalMs }
      if (!it.pro.isListening) it.pro.touch()
      await until('to be heard', () => it.pro.isListening || null, 5_000, 10)
      await hears(it, () => it.tell('How many orders came in?'))
      await until('it to listen', () => it.pro.isListening || null, 5_000, 10)
      const at = Date.now(), since = it.pro.heard.length
      it.tell(words)
      await sleep(finalMs + 400)
      await until('the light to rest', () => (it.pro.thinking === null && it.pro.isListening) || it.pro.heard.length > since || null, 6_000, 20).catch(() => { stuck.push(`“${words}”, made out after ${finalMs} ms: ${it.pro.thinking ? 'it thinks' : 'it does not listen'} after ${((Date.now() - at) / 1_000).toFixed(0)} s`) })
      if (stuck.length) break
    }
    expect(stuck).toEqual([])
  })

  // "Yes." to nothing, made out late: by its first letters the question of the talk before was put to them again, and then the same "Yes."
  // came as their last word, and was the answer to it (chiefHurry.e2e.ts, seed 7).
  for (const isPut of [true, false]) story(`one yes is one answer: said before the question, it is none to it, however late it is made out${isPut ? '' : ', and they had never heard that'}`, async (it) => {
    const site = await it.agent('site')
    await it.plug()
    await it.goesOn(site, PHONE.words)
    await it.pro.light(1)
    const wrong: string[] = []
    for (const finalMs of [20, 300, 700, 1_400]) {
      it.backend.speechStream = { wordMs: 20, finalMs }
      if (isPut) expect(await hears(it, () => it.pro.pick(it.pro.rows[0]!.id))).toMatch(asTapped(PHONE.spoken))
      it.pro.hangUp()
      await sleep(700)
      const since = it.pro.heard.length, given = it.allGiven(site).length
      it.tell('Yes.')
      await until('something to be said to that', () => it.pro.heard[since] ?? null, 15_000, 20)
      await sleep(finalMs + 2_500)
      const got = it.allGiven(site).slice(given)
      if (got.length || it.decisions()[0]!.how) {
        wrong.push(`made out after ${finalMs} ms, with “${it.pro.heard.slice(since).map(({ text }) => text).join(' ')}”: ${got[0] ?? it.decisions()[0]!.how}`)
        break
      }
      it.pro.hangUp()
      await sleep(700)
    }
    expect(wrong).toEqual([])
  })

  // A recording in which no word has shown after 300 ms is taken for the room's, and Chief brings what waits. The words came 15 ms later:
  // the question was not said any more, and lay before them all the same. "No, Site is fine." was the answer to it (chiefBadModel.e2e.ts).
  story('a question that did not get out any more, as they had spoken after all, is not before them', async (it, mind) => {
    const site = await it.agent('site')
    await it.plug()
    await it.pro.wantsNone()
    await it.goesOn(site, PHONE.words)
    await it.pro.light(1)
    mind.hears.unshift({ when: /what time/i, answer: ['I only follow your agents.'] })
    const wrong: string[] = []
    for (const ms of [300, 306, 312, 318, 324, 330, 340, 350, 300, 306, 312, 318, 324, 330, 340, 350]) {
      it.pro.hangUp()
      await sleep(500)
      const since = it.pro.heard.length, given = it.allGiven(site).length
      it.backend.speechStream = { wordMs: ms, finalMs: ms }
      it.tell('What time is it?')
      await until('an answer', () => it.pro.heard.length > since || null, 10_000, 10)
      await until('it to listen', () => it.pro.isListening || null, 10_000, 10)
      const isPut = it.pro.heard.slice(since).some(({ text }) => text.includes(PHONE.spoken))
      it.backend.speechStream = { wordMs: 20, finalMs: 20 }
      it.tell('Yes.')
      await sleep(1_500)
      // Theirs, to a question that they had heard: it may take its time to get there, and is no wrong one of the next round.
      if (isPut) await until('it to land, or nothing to come', () => it.allGiven(site).length > given || null, 6_000, 50).catch(() => {})
      if (!isPut && it.allGiven(site).length > given) {
        wrong.push(`after ${ms} ms, heard “${it.pro.heard.slice(since).map(({ text }) => text).join('” “')}”: ${it.allGiven(site).at(-1)}`)
        break
      }
      if (it.pro.waiting !== 1) break
    }
    expect(wrong).toEqual([])
  })

  // Under load a computer gets no time for two seconds now and then, at 80 it was one answer in thirty. It gave the clip up as one that the
  // Pro does not take, and the Pro, which had it by then, sat there with half of it.
  story('is heard also when the cable stands still for a moment, for as long as a computer under load does', async (it, mind) => {
    await it.agent('site')
    await it.plug()
    mind.hears.unshift({ when: /orders/i, answer: ['Four came in this morning.'] })
    const without: string[] = []
    for (const ms of [1_000, 2_200, 3_500]) {
      const since = it.pro.heard.length
      it.tell('How many orders came in?')
      it.pro.dial.stall(ms)
      const isAnswered = () => it.pro.heard.slice(since).some(({ text }) => text.includes('Four came in this morning.'))
      await until('an answer', () => isAnswered() || null, ms + 8_000, 20).catch(() => { without.push(`${ms} ms: ${it.pro.isSpeaking ? 'half a clip' : it.pro.thinking ? 'it thinks' : it.pro.isListening ? 'it listens' : 'dark'}, refused ${JSON.stringify(it.pro.refused.slice(-2))}`) })
      it.pro.tap()
      it.pro.hangUp()
      await sleep(500)
    }
    expect(without).toEqual([])
  })

  // English to a Pro on Vietnamese: the stream took back the one word that it had shown, and who asked waited 1.9 s more behind the end of each such
  // sentence, 4 of 12 (2026-12-31).
  story('of which the stream has no word is heard by the second transcriber while the microphone is still open, or by a stream for English', async (it, mind) => {
    await it.agent('site')
    await it.plug()
    mind.hears.unshift({ when: /orders/i, answer: ['Four came in this morning.'] })
    Object.assign(it.backend, { speechStream: { wordMs: 20, finalMs: 300 }, speechMs: 1_600, speech: 'How many orders came in?' })
    const took: number[] = []
    // On a Pro whose language is Vietnamese a second stream listens for English, and nobody else is asked.
    for (const [lang, foreignTo, asks] of [['en', null, 0], ['en', 'en', 1], ['vi', 'vi', 0]] as const) {
      it.backend.foreignTo = foreignTo
      it.pro.lang = lang
      it.pro.hangUp()
      await sleep(500)
      const since = it.pro.heard.length, uploads = it.backend.spokenBytes.length, over = it.pro.speakOut()
      if (asks) {
        await until('the second transcriber to be asked', () => it.backend.spokenBytes.length > uploads || null, 10_000, 5)
        expect(it.pro.isListening, 'the microphone is open still').toBe(true)
      }
      await over
      const from = Date.now(), { began } = await until('an answer', () => it.pro.heard.slice(since).find(({ text }) => text.includes('Four came in this morning.')) ?? null, ANSWERED_MS, 10)
      took.push(began - from)
      expect(it.backend.spokenBytes.length - uploads, 'asked of it').toBe(asks)
    }
    console.log(`---- behind the end: the stream had it ${took[0]} ms, the second transcriber ${took[1]} ms, a second stream ${took[2]} ms`)
  })

  // Two questions in a row (chiefHurry.e2e.ts, seeds 1 and 2). The answer to the first came while the second was being made out, and then the
  // answer to that was not taken any more. Or the first, a hum, was made out after it, and with that nothing was to be answered.
  for (const [what, first, lateMs, soonMs, thinksMs] of [['is answered as well when the answer to the first comes in between', 'Are the pictures in?', 700, 700, 0], ['is answered when the hum before it is made out only then', 'Hmm.', 700, 20, 4_500]] as const) {
    story(`the second of two things in a row ${what}`, async (it, mind) => {
      const site = await it.agent('site')
      await it.plug()
      await it.goesOn(site, PHONE.words)
      await it.pro.light(1)
      // Said one right behind the other they may be heard as one: both have their answer then.
      mind.hears.unshift({ when: /pictures.*orders/i, answer: ['Two of them are in. Four came in this morning.'] }, { when: /pictures/i, answer: ['Two of them are in.'] }, { when: /orders/i, answer: ['Four came in this morning.'] })
      it.relay.mind = async (look) => {
        if (look.session === 'talk' && /orders/i.test(said(look))) await sleep(thinksMs)
        return mind.mind(look)
      }
      const without: string[] = []
      for (const after of [0, 100, 200, 300]) {
        it.backend.speechStream = { wordMs: 20, finalMs: lateMs }
        await hears(it, () => it.pro.pick(it.pro.rows[0]!.id))
        const from = it.pro.heard.length
        it.tell(first)
        // The stream of what they say next opens with the microphone.
        it.backend.speechStream = { wordMs: 20, finalMs: soonMs }
        await until('the microphone to be open again', () => it.pro.isListening || it.pro.isSpeaking || null, 10_000, 5)
        await sleep(after)
        it.tell('How many orders came in?')
        const isAnswered = () => it.pro.heard.slice(from).some(({ text }) => text.includes('Four came in this morning.'))
        await until('an answer', () => isAnswered() || null, ANSWERED_MS, 20).catch(() => { without.push(`${after} ms after it opened: ${JSON.stringify(it.pro.heard.slice(from).map(({ text }) => text))}`) })
        it.pro.hangUp()
        await sleep(500)
      }
      expect(without).toEqual([])
    })
  }

  // "What are you talking about?" got the model's word after 2 to 9 s, and twice the sentence they had just not understood.
  story('what a question is about is said the moment they ask, with the question behind it; asked once more, in other words', async (it, mind) => {
    const shop = await it.agent('shop')
    await it.plug()
    mind.brings.unshift({ when: 'The euro prices are ready', about: 'Your shop shows dollars only. With this it shows euros too.', open: { kind: 'ship', topic: 'Euro prices', question: 'Show the euro prices?', options: ['Yes, show them', 'Not yet'], spoken: 'The euro prices are ready. Show them?' } })
    mind.hears.unshift({ when: /what is it for/i, answer: ['People who pay in euros see what it costs.'] })
    await it.goesOn(shop, 'Your shop shows dollars only. The euro prices are ready. Should I show them?')
    await it.pro.light(1)
    await until('it to be written down', () => it.decisions()[0]?.about ?? null, 30_000, 50)
    expect(await hears(it, () => it.pro.tap())).toContain('The euro prices are ready. Show them?')
    // Said by code, whatever the model makes of it, which may have been asked at their pause (brain/talk/early.ts).
    expect(await goesOn(it, 'What are you talking about?')).toBe('Your shop shows dollars only. With this it shows euros too. Show them?')
    expect(await goesOn(it, 'And what is it for?')).toContain('People who pay in euros see what it costs.')
    // It is theirs to answer all the same.
    expect(await goesOn(it, 'Yes.')).toMatch(SAYS_SENT)
    expect((await it.given(shop, 'Yes, show them')).split('\n')[0]).toBe('Yes, show them')
  })

  story('one tap on a Pro that was plugged in a moment ago waits for Chief, and the talk begins with him', async (it, mind) => {
    await it.agent('site')
    await it.plug()
    mind.hears.push({ when: /orders/i, answer: ['Four came in this morning.'] })
    await it.unplug()
    const plugged = it.plug()
    it.pro.touch()
    expect(it.pro.talk, 'begun with nobody there').toBeNull()
    await plugged
    await until('the talk to begin', () => it.pro.talk?.by === 'tap' || null, 3_000, 20)
    expect(await goesOn(it, 'How many orders came in?')).toContain('Four came in this morning.')
  })

  /** So long they speak before they tap: within a second of opening it they had wanted nothing. */
  const SPOKEN_MS = 1_200
  // In the noise of an office nothing but a tap ends their words: it sends them. With nothing said, or where it was for somebody else, it is the end.
  const isDeaf = async (it: ChiefWorld, ms = 6_000): Promise<void> => {
    await until('the talk to be over', () => it.pro.talk === null || null, 10_000, 20)
    const opened = it.pro.opened.length, heard = it.pro.heard.length
    await sleep(ms)
    expect([it.pro.opened.length, it.pro.heard.length, it.pro.isListening], 'deaf and still').toEqual([opened, heard, false])
  }
  story('a tap in a loud office: what they said is answered at once, and it listens again, until they tap with nothing said', async (it, mind) => {
    await it.agent('site')
    await it.plug()
    mind.hears.push({ when: /orders/i, answer: ['Four came in this morning.'] })
    it.pro.touch()
    // Two turns, with the room going on behind their words: no pause would have ended them.
    for (let turn = 0; turn < 2; turn++) {
      await until('it to listen', () => it.pro.isListening || null, 15_000, 20)
      it.backend.speech = 'How many orders came in?'
      const since = it.pro.heard.length
      it.pro.press(true)
      await sleep(SPOKEN_MS)
      it.pro.touch()
      expect((await it.pro.says(since)).text).toContain('Four came in this morning.')
    }
    await until('it to listen', () => it.pro.isListening || null, 5_000, 20)
    await sleep(SPOKEN_MS)
    it.pro.touch()
    await isDeaf(it)
    // And begins again as ever.
    it.pro.touch()
    expect(await goesOn(it, 'How many orders came in?')).toContain('Four came in this morning.')
    await until('it to listen', () => it.pro.isListening || null, 15_000, 20)
  })

  story('the room talks and they tap, twice as one does: nothing is said, and nothing is sent', async (it, mind) => {
    const site = await it.agent('site')
    await it.plug()
    await it.goesOn(site, PHONE.words)
    await it.pro.light(1)
    mind.hears.push({ when: /match|scissors/i, answer: ['<say></say>'] }, { when: /orders/i, answer: ['Four came in this morning.'] })
    it.pro.touch()
    expect(await goesOn(it, 'How many orders came in?')).toContain('Four came in this morning.')
    await until('it to listen', () => it.pro.isListening || null, 15_000, 20)
    const heard = it.pro.heard.length, given = it.allGiven(site).length
    it.backend.speech = 'Did you see the match last night? He missed it again.'
    it.pro.press(true)
    it.pro.touch()
    await sleep(250)
    it.pro.touchAgain()
    await isDeaf(it)
    expect(it.pro.heard.length, 'said to the room').toBe(heard)
    expect(it.allGiven(site).length).toBe(given)
    expect(it.pro.waiting).toBe(1)
  })

  story('Chief asks something after a tap, and listens to what they say to that', async (it, mind) => {
    mind.hears.push({ when: /^Tell it /, answer: ['Which one is that for?'] })
    const site = await it.agent('site')
    await it.plug()
    it.pro.touch()
    it.backend.speech = 'Tell it to use the short title.'
    const since = it.pro.heard.length
    it.pro.press(true)
    await sleep(SPOKEN_MS)
    it.pro.touch()
    expect((await it.pro.says(since)).text).toMatch(/\?$/)
    await until('it to listen', () => it.pro.isListening || null, 10_000, 20)
    expect(await goesOn(it, 'Tell Site to use the short title.')).toMatch(SAYS_SENT)
    expect(await it.given(site, 'short title')).toMatch(/short title/i)
  })

  story('who swipes away shuts the microphone: what they said is answered, and the talk is over with that', async (it, mind) => {
    await it.agent('site')
    await it.plug()
    mind.hears.push({ when: /orders/i, answer: ['Four came in this morning.'] })
    // In the middle of their words.
    it.pro.touch()
    it.backend.speech = 'How many orders?'
    const since = it.pro.heard.length
    it.pro.press()
    await sleep(SPOKEN_MS)
    it.pro.swipe('live')
    expect((await it.pro.says(since)).text).toContain('Four came in this morning.')
    await until('the talk to be over', () => it.pro.talk === null || null, 5_000, 20)
    // As by a tap: Chief's answer is the last of it.
    // Behind the answer the Pro ends it, as they are elsewhere.
    expect([it.pro.talks.at(-1)!.over, it.pro.screen]).toEqual(['tap', 'live'])
    // With nothing said, at once.
    it.pro.touch()
    await sleep(500)
    it.pro.swipe('decisions')
    expect([it.pro.talk, it.pro.screen]).toEqual([null, 'decisions'])
    // Back on the light it is as ever.
    it.pro.touch()
    expect(await goesOn(it, 'How many orders?')).toContain('Four came in this morning.')
    await until('it to listen', () => it.pro.isListening || null, 15_000, 20)
  })

  story('nothing moves while they are on Live: a tile is that agent, and a touch of it records to that agent, never to Chief', async (it) => {
    const [site, shop] = [await it.agent('site'), await it.agent('shop')]
    await it.plug()
    it.pro.swipe('live')
    await it.desk.window.turn(shop, 'hello')
    await until('both tiles', () => it.pro.dial.carousel().tiles.length === 2 || null, 20_000, 50)
    const before = it.pro.dial.carousel()
    await it.goesOn(site, PHONE.words)
    await it.pro.light(1)
    await sleep(3_000)
    expect(it.pro.dial.carousel()).toEqual(before)
    expect(it.pro.rows.map(({ topic }) => topic)).toEqual(['Phone prices'])
    // The one that waits: its tile is still the agent.
    it.backend.speech = 'Make the title shorter'
    it.pro.note(site)()
    expect(await it.given(site, 'title shorter')).toContain('Make the title shorter')
    expect(it.pro.waiting, 'a note about something else answers nothing').toBe(1)
    expect(it.pro.heard).toEqual([])
  })

  story('set quiet, Chief begins nothing; a talk they begin goes on as ever, through every keepalive', async (it, mind) => {
    const site = await it.agent('site')
    await it.plug()
    it.pro.setQuiet(true)
    mind.hears.push({ when: /orders/i, answer: ['Four came in this morning.'] })
    await it.goesOn(site, PHONE.words)
    await it.pro.light(1)
    await sleep(30_000)
    expect(it.pro.heard, 'begun while it is quiet').toEqual([])
    it.pro.touch()
    for (let turn = 1; turn <= 4; turn++) {
      expect(await goesOn(it, `Turn ${turn}: how many orders?`)).toContain('Four came in this morning.')
      await sleep(8_000)
    }
    expect(it.pro.talks).toEqual([expect.objectContaining({ by: 'tap' })])
    expect(it.pro.talk).not.toBeNull()
  })

  // Near for an hour after the last thing they did, where nothing is locked: then nobody is there.
  for (const [how, isLocked, away] of [['they locked the computer as they went', true, 12], ['it slept as they went, and nothing locked it', false, 70]] as const) {
    story(`back after a while, with something new: Chief says so, and nothing to the empty room; ${how}`, async (it) => {
      const [site, shop] = [await it.agent('site'), await it.agent('shop')]
      await it.plug()
      it.pro.swipe('light')
      await it.desk.window.turn(site, 'I go for lunch')
      const asks = await it.works(shop)
      await sleep(2_000)
      if (isLocked) await it.lock(true)
      // Heard of before the time passes.
      await sleep(2_000)
      // The agent ends its turn as they are gone: it has its words a moment before the clock moves, as it waits for them by that clock.
      const asked = asks(BUTTON.words)
      await sleep(60)
      it.later(away * MINUTE)
      await asked
      await it.pro.light(1)
      await sleep(25_000)
      expect(it.pro.heard, 'said while nobody was there').toEqual([])
      if (isLocked) await it.lock(false)
      // Not to LIVE: there they are with their agents.
      else it.pro.swipe('decisions')
      const heard = await it.pro.says(0, 40_000, 'a welcome back')
      expect(heard.text).toMatch(/back|there you are/i)
      expect(heard.text).toMatch(/button edge/i)
      expect(it.pro.talks).toEqual([expect.objectContaining({ by: 'chief' })])
      expect(it.pro.isListening).toBe(true)
    }, { clock: true })
  }

  // The devices are told by Harness Desktop that the computer locked. A build from a checkout is tried on a Pro all day, so its lock
  // is none, to the Pro and to Chief.
  for (const [what, version, isDark] of [['a release', '0.9.9', true], ['a development build', '0.9.9-dev.1234567890', false]] as const) {
    story(`the computer locks: the Pro of ${what} ${isDark ? 'goes dark, and Chief begins nothing' : 'stays lit, and Chief begins as ever'}`, async (it) => {
      const site = await it.agent('site')
      await it.plug()
      it.pro.swipe('light')
      const since = it.pro.dial.messages.length
      await it.lock(true)
      await it.goesOn(site, PHONE.words)
      await sleep(28_000)
      expect(it.pro.dial.messages.slice(since).some((m) => m.t === 'sleep'), 'told to go dark').toBe(isDark)
      expect(it.pro.heard, 'said while the computer was locked').toHaveLength(isDark ? 0 : 1)
      await it.lock(false)
      await sleep(1_000)
      if (isDark) expect(it.pro.dial.messages.slice(since).some((m) => m.t === 'wake'), 'lit again').toBe(true)
    }, { version })
  }
})

/** DECISIONS with twenty rows, in one world: it takes a while to have so many. */
describe.skipIf(!REAL_CLAUDE || !HAS_TALKS)('Twenty that wait', () => {
  it.skipIf(!isMine())('stays still under a finger, is picked from by a touch and by voice, and goes on by itself with the second of two', async ({ onTestFailed }) => {
    const names = Array.from({ length: 10 }, (_, n) => ['button', 'phone', 'shelf', 'music', 'garden', 'radio', 'kitchen', 'poster', 'window', 'ladder'][n])
    const all = names.flatMap((name) => [matter(`The ${name} price`, 'Raise it by five?'), matter(`The ${name} photo`, 'Use the blue one?')])
    const world = await ChiefWorld.start()
    onTestFailed(() => { console.log(`rows ${world.pro.rows.map(({ topic }) => topic).join(', ')}\nheard ${world.pro.heard.map(({ text }) => text).join(' | ')}\n${world.why(10)}`) })
    const mind = new StoryMind(all.map(({ words, open }) => ({ when: words, open })))
    world.relay.mind = mind.mind
    try {
      const agents = new Map<string, string>()
      for (let at = 0; at < names.length; at += 2) for (const [i, id] of (await Promise.all(names.slice(at, at + 2).map((name) => world.agent(name)))).entries()) agents.set(names[at + i], id)
      await world.plug()
      world.pro.setQuiet(true)
      for (const [n, one] of all.entries()) await world.says(agents.get(names[n >> 1])!, one.words)
      await world.pro.light(20, 60_000)
      const { pro } = world
      // The first page says how many there are, before the last is there.
      await until('all of them', () => pro.rows.length === 20 || null, 15_000, 20)
      expect(new Set(pro.rows.map(({ id }) => id)).size).toBe(20)

      // A finger is on the fifth as the second is answered at the keyboard.
      pro.swipe('decisions')
      const [, second, , , fifth] = pro.rows, seen = pro.rows.map(({ id }) => id)
      const lift = pro.finger(4), of = (id: string) => world.decisions().find((d) => d.id === id)!
      // By its name: its agent asks two things.
      mind.settles.push({ when: `Yes to the ${second.topic.toLowerCase()}`, is: 'answered', question: of(second.id).question })
      world.desk.window.send('message', { agentId: of(second.id).agent, content: `Yes to the ${second.topic.toLowerCase()}, please` })
      await pro.light(19)
      expect(pro.rows.map(({ id }) => id), 'the list under a finger').toEqual(seen)
      let since = pro.heard.length
      expect(lift()).toBe(fifth.id)
      expect((await pro.says(since)).text).toMatch(asTapped(of(fifth.id).spoken))
      expect(pro.lit).toBe(fifth.id)
      expect(pro.rows.map(({ id }) => id), 'the others stay where they are').toEqual(seen.filter((id) => id !== second.id))

      // Decided: green, and gone. The others do not move.
      mind.hears.push({ when: /^yes/i, answer: (look) => [{ use: 'decide', input: { decision: asked(look), option: 'Yes', words: said(look) } }] })
      since = pro.heard.length
      world.tell('Yes')
      expect((await pro.says(since)).text).toMatch(SAYS_SENT)
      await until('its row to turn green', () => pro.decided.includes(fifth.id) || null, 10_000, 20)
      await pro.light(18)
      expect(pro.rows.map(({ id }) => id)).toEqual(seen.filter((id) => id !== second.id && id !== fifth.id))
      expect(pro.screen, 'all talk is on the light').toBe('light')

      // By voice: which ones, two of them, and the second by itself after the first.
      since = pro.heard.length
      world.tell('What is waiting?')
      const list = (await pro.says(since)).text
      expect(list).toMatch(/eighteen|18/i)
      expect(list).toMatch(/\?$/)
      since = pro.heard.length
      world.tell('Just the radio photo and the ladder price.')
      expect((await pro.says(since)).text).toContain('The radio photo')
      since = pro.heard.length
      world.tell('Yes')
      const after = await until('the second of them', () => pro.heard.slice(since).map(({ text }) => text).join(' ').includes('The ladder price') || null, 30_000, 50)
      expect(after).toBe(true)
      since = pro.heard.length
      world.tell('Yes')
      expect((await pro.says(since)).text).toMatch(SAYS_SENT)
      await sleep(3_000)
      expect(pro.heard.slice(since), 'said after the two they picked').toHaveLength(1)
      expect(pro.talk, 'it stays open').not.toBeNull()
      await pro.light(16)
    } finally { await world.close() }
    expect(world.pro.broken).toEqual([])
  }, 600_000)
})
