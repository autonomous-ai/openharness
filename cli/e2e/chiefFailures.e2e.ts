/**
 * What fails around Chief, and what the person sees of it (devices/harness-pro/docs/chief.md): the light stops thinking,
 * an answer is never sent twice nor said to be sent when it was not, every agent works on, and it comes back by itself.
 * The same world as chief.e2e.ts, one of its own for each story, as each breaks something.
 */
import { cpus, loadavg } from 'node:os'
import { describe, expect, it } from 'vitest'
import { Book } from '../src/chief/shared/book.js'
import { BusyEngine } from './harness/busyEngine.js'
import { asked, said, SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import type { Answer, Mind } from './harness/chiefRelay.js'
import { ChiefWorld, isMine, ONE_BY_ONE, REAL_CLAUDE, type WorldOptions } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const WORDS = 'The beta is ready. Should I open it tonight?'
const BETA = { question: 'Open the beta to the testers tonight?', options: ['Yes', 'Keep it closed'], spoken: 'The beta is ready. Open it to the testers tonight?' }
/** As the agent is given it: a last full stop is the transcriber's, and is left out. */
const YES = 'Yes, but keep the old one too'

/** False for one that is gone: a daemon's helpers come and go. */
const signal = (pid: number, name: NodeJS.Signals): boolean => { try { return process.kill(pid, name) } catch { return false } }

describe.skipIf(!REAL_CLAUDE)('Chief, when something fails', () => {
  /** A story in a world of its own, beside others: most of it is waiting. */
  const story = (name: string, tell: (world: ChiefWorld, mind: StoryMind) => Promise<void>, options: WorldOptions & { ms?: number } = {}) => (ONE_BY_ONE ? it.skipIf(!isMine()) : it.concurrent)(name, async () => {
    const world = await ChiefWorld.start(options)
    const tellOf = () => {
      console.log(`---- the Pro heard ${JSON.stringify(world.pro.heard)} · frames ${world.pro.dial.messages.map((m) => String(m.t)).filter((t) => t.startsWith('chief') || t.startsWith('voice')).join(' ')}`)
      console.log(`---- what Chief did, and why\n${world.why()}`)
      console.log(`---- daemon log\n${world.log.split('\n').filter((line) => /chief|voice|think|talk|tools|listen|inject|submit|question|turn\]/i.test(line)).slice(-80).join('\n')}`)
    }
    const mind = new StoryMind([{ when: WORDS, open: BETA }], [{ when: /^yes/i, answer: decides }])
    world.relay.mind = mind.mind
    try { await tell(world, mind) } catch (error) {
      tellOf()
      throw error
    } finally { await world.close() }
    if (world.pro.broken.length) console.log(`---- the cable\n${world.log.split('\n').filter((line) => /cable: (?!voice|chief)|\[devices\]|core started/.test(line)).slice(-50).join('\n')}`)
    expect(world.pro.broken, 'the contract on the cable').toEqual([])
  }, options.ms ?? 240_000)
  const decides = (look: Parameters<Mind>[0]): Answer => [{ use: 'decide', input: { decision: asked(look), option: 'Yes', words: said(look) } }]
  /** An agent waits for a decision, and the person has just heard it. */
  const brought = async (it: ChiefWorld, name = 'site'): Promise<string> => {
    const agent = await it.agent(name)
    await it.plug()
    await it.says(agent, WORDS)
    await it.pro.light(1)
    await hear(it)
    return agent
  }
  const hear = async (it: ChiefWorld): Promise<void> => {
    const since = it.pro.heard.length
    it.pro.tap()
    // An agent that works on meanwhile is told of between its words.
    expect((await it.pro.says(since)).text).toContain('Open it to the testers tonight?')
  }
  const once = async (it: ChiefWorld, agent: string): Promise<void> => {
    await it.given(agent, YES)
    await it.pro.light(0)
    await new Promise((done) => setTimeout(done, 2_000))
    expect(it.allGiven(agent).filter((text) => text.includes(YES))).toHaveLength(1)
    expect(it.decisions().at(-1)).toMatchObject({ how: 'said', words: YES, sent: expect.arrayContaining([expect.objectContaining({ agent, ok: true })]) })
  }
  /** Whether their words went all the same, by code. What is on its way is waited for. */
  const wasSent = async (it: ChiefWorld): Promise<boolean> => {
    await until('what became of it', () => it.pro.greens > 0 || (!it.pro.speaking && !/(?:on its way|passing that on|have it in a second|get that to them)\.$/i.test(it.pro.heard.at(-1)?.text ?? '')) || null, 60_000, 50)
    // It may be on its way with nothing said of it yet.
    if (!it.pro.greens) await new Promise((done) => setTimeout(done, 4_000))
    return it.pro.greens > 0
  }
  /** The light thinks no more: it spoke, or was told there is nothing to say. */
  const rested = (it: ChiefWorld, ms: number) => until('the light to stop thinking', () => it.isOver || null, ms, 50)

  story('the Pro is on the cable before Harness: the light is Chief\'s within ten seconds of the start', async (it) => {
    await it.agent('site')
    await it.plug()
    await it.daemon.stop()
    const since = it.pro.dial.messages.length, at = Date.now()
    await it.daemon.start({ ready: 'none' })
    await it.pro.dial.next((m) => m.t === 'chief.ready', 60_000, 'chief.ready', since)
    await it.pro.dial.next((m) => m.t === 'chief.list', 60_000, 'chief.list', since)
    const took = Date.now() - at
    // Where the time went, by the daemon's own clock.
    const steps = ['core started', 'service devices started', 'cable: dial', '[chief] ready', 'chief · open'].map((step) => {
      const line = it.log.split('\n').findLast((one) => one.includes(step)) ?? ''
      return `${step} ${Date.parse(line.slice(0, 23)) - at} ms`
    }).join(', ')
    // As it ships (E2E_BUNDLE=1). From the sources every one of its processes first reads the whole tree through tsx.
    // A computer with three times the work it has cores for is no measure of it.
    expect(took, steps).toBeLessThan(!process.env.E2E_BUNDLE_PATH ? 40_000 : loadavg()[0] > 3 * cpus().length ? 20_000 : 10_000)
  })

  story('the agent is gone as it is answered: no green light, and the person hears that it did not arrive', async (it) => {
    const site = await brought(it)
    process.kill(await it.engine(), 'SIGKILL')
    const since = it.pro.heard.length
    it.tell(YES)
    const { text } = await it.pro.says(since)
    expect(text).not.toMatch(SAYS_SENT)
    expect(text).toMatch(/site/i)
    expect(it.pro.greens).toBe(0)
    expect(it.allGiven(site).filter((words) => words.includes(YES))).toEqual([])
    expect(it.decisions().at(-1)?.how).not.toBe('said')
  })

  story('the agent hangs as it is answered: no green light, nothing is said to be sent, and it still waits', async (it) => {
    const site = await brought(it)
    const since = it.pro.heard.length
    it.hang(true)
    try {
      it.tell(YES)
      await rested(it, 130_000)
      await new Promise((done) => setTimeout(done, 1_000))
      expect(it.pro.heard.slice(since).map(({ text }) => text).join(' ')).not.toMatch(SAYS_SENT)
      expect(it.pro.greens).toBe(0)
      expect(it.decisions().at(-1)?.how).not.toBe('said')
    } finally { it.hang(false) }
    // Whatever became of the first, it has the answer once in the end.
    await new Promise((done) => setTimeout(done, 5_000))
    expect(it.allGiven(site).filter((words) => words.includes(YES)).length).toBeLessThanOrEqual(1)
  }, { ms: 300_000 })

  const wrong: Array<[string, Answer]> = [
    ['is down', { status: 529 }], ['says nothing', { hang: true }], ['answers nonsense', { raw: 'event: nonsense\ndata: {{{\n\n' }],
    ['calls a tool there is not', [{ use: 'mcp__chief__delete_everything', input: { all: true } }]], ['calls a tool with nothing in it', [{ use: 'decide', input: {} }]],
  ]
  for (const [what, answer] of wrong) {
    story(`the model ${what}: the light stops thinking, agents work on, and their answer is sent once, by code or as they say it again`, async (it, mind) => {
      const site = await brought(it)
      it.relay.mind = (look) => look.session === 'talk' && !look.results.length ? answer : mind.mind(look)
      it.tell(YES)
      await rested(it, 70_000)
      // A plain "yes" with a word more is known to code: it may go without the model, whole. Else it waits, and is not said to be sent.
      const isSent = await wasSent(it)
      if (!isSent) {
        expect(it.pro.waiting).toBe(1)
        expect(it.pro.heard.map(({ text }) => text).join(' ')).not.toMatch(SAYS_SENT)
      }
      await it.desk.window.turn(await it.agent('other'), 'work goes on')
      it.relay.mind = mind.mind
      if (!isSent) {
        await hear(it)
        it.tell(YES)
      }
      await once(it, site)
    })
  }

  story('the relay is gone, voice and all: the light stops thinking, and it works again once it is back', async (it, mind) => {
    const site = await brought(it)
    it.relay.mind = () => ({ status: 503 })
    it.relay.voice.status = 503
    it.tell(YES)
    await rested(it, 70_000)
    // Plain words are sent by code, with neither model nor voice; else it waits on.
    const isSent = await wasSent(it)
    it.pro.tap()
    await rested(it, 30_000)
    // While Chief is away the list stays as it was.
    await until('the list to say so', () => it.pro.waiting === null || it.pro.waiting === (isSent ? 0 : 1) || null, 10_000, 50)
    it.relay.mind = mind.mind
    it.relay.voice.status = 200
    if (!isSent) {
      await hear(it)
      it.tell(YES)
    }
    await once(it, site)
  })

  story('the model is gone: how everything goes, and how one of them stands, is said all the same', async (it, mind) => {
    const ids = [await it.agent('shop'), await it.agent('garden')]
    await it.plug()
    mind.writes.push(
      { when: 'menu page', project: 'Shop', text: 'The new menu page is live', en: 'The menu page is live.' },
      { when: 'plant list', project: 'Garden', text: 'The plant list is in order again', en: 'The plant list is in order.' },
    )
    await it.says(ids[0], 'The new menu page is live.')
    await it.says(ids[1], 'The plant list is in order again.')
    // Read from the page itself: here nobody can judge a sentence, so of two projects written in one round only the first is asked about.
    const page = () => new Book(it.folder).page()?.text ?? ''
    await until('both to be on the page', () => (page().includes('menu page') && page().includes('plant list')) || null, 90_000, 100)
    await new Promise((done) => setTimeout(done, 2_000))
    it.relay.mind = () => ({ status: 503 })
    const ask = async (words: string): Promise<string> => {
      const since = it.pro.heard.length
      it.tell(words)
      return (await it.pro.says(since, 20_000)).text
    }
    const all = await ask('How is everything going?')
    expect(all).toMatch(/nothing waits/i)
    expect(all).toContain('enu page is live')
    expect(all).toContain('lant list is in order')
    const one = await ask('And the garden?')
    expect(one).toContain('lant list is in order')
    expect(one).not.toMatch(/menu page/i)
  })

  story('the key is refused: the light stops thinking, no key is in the log, and a good one is taken with no restart', async (it, mind) => {
    const site = await brought(it)
    it.relay.isKeyRefused = true
    it.tell(YES)
    await rested(it, 70_000)
    const isSent = await wasSent(it)
    it.relay.isKeyRefused = false
    // Where it was refused no Chief is on the Pro, until the model answers again.
    await until('Chief to be back', () => it.pro.dial.messages.findLast(({ t }) => t === 'chief.ready' || t === 'chief.gone')?.t === 'chief.ready' || null, 45_000, 50)
    if (!isSent) {
      // A tap on a Pro that shows no Chief has the model tried again, and begins no talk.
      await it.pro.light(1)
      await hear(it)
      it.tell(YES)
    }
    await once(it, site)
    // The good key is taken: something only the model can answer.
    mind.hears.push({ when: /how many orders/i, answer: ['Four came in this morning.'] })
    const since = it.pro.heard.length
    it.tell('How many orders came in?')
    expect((await it.pro.says(since)).text).toContain('Four came in this morning')
    expect(it.log).not.toContain('Pump_')
  })

  story('the model server refuses us for a while: they are told once, the Pro shows no Chief, and it comes back by itself with what they had asked', async (it, mind) => {
    const site = await it.agent('site')
    await it.plug()
    await it.says(site, 'Two new pages are live.')
    await until('its words to be looked at', () => it.relay.looks.length > 0 || null, 60_000, 100)
    await new Promise((done) => setTimeout(done, 3_000))
    const good = it.relay.mind, since = it.pro.heard.length, frames = it.pro.dial.messages.length
    it.relay.mind = () => ({ status: 401 })
    it.tell('What is new on the site?')
    expect((await it.pro.says(since, 25_000)).text).toContain("I can't think right now. I'll tell you once I'm back.")
    await it.pro.dial.next((m) => m.t === 'chief.gone', 15_000, 'chief.gone', frames)
    // The looks had asked 246 times in a quarter of an hour. Now one word is asked, after 5, 10 and 20 s, each with the key as it
    // is then.
    const asks = it.relay.looks.length
    await it.says(site, 'A third page is live as well.')
    await new Promise((done) => setTimeout(done, 30_000))
    expect(it.relay.looks.length - asks).toBeLessThanOrEqual(6)
    mind.hears.push({ when: /new on the site/i, answer: ['Three new pages are live.'] })
    const later = it.pro.dial.messages.length
    it.relay.mind = good
    await it.pro.dial.next((m) => m.t === 'chief.ready', 45_000, 'chief.ready', later)
    // Not within a minute of the talk that ended with it.
    expect((await it.pro.says(since + 1, 100_000)).text).toMatch(/^I'm back\. You asked about .{2,30}: Three new pages are live\./)
    await new Promise((done) => setTimeout(done, 5_000))
    expect(it.pro.heard.slice(since + 1).filter(({ text }) => text.includes("I'm back"))).toHaveLength(1)
  })

  // What stands before a server may refuse a text for what is in it, and agents write a lot of code. The key is good all the while.
  for (const [what, status] of [['once, for the key', 401], ['each time, for what it says', 403]] as const) {
    story(`one agent's words are refused ${what}, and all else is answered: Chief stays, and so does the talk they are in`, async (it, mind) => {
      const [site, docs] = [await it.agent('site'), await it.agent('docs')]
      await it.plug()
      await it.says(site, 'Two new pages are live.')
      await until('its words to be looked at', () => it.relay.looks.some(({ session }) => session === 'look') || null, 60_000, 100)
      mind.hears.push({ when: /new on the site/i, answer: ['Two new pages are live.'] })
      const ask = async (): Promise<string> => {
        const since = it.pro.heard.length
        it.tell('What is new on the site?')
        return (await it.pro.says(since, 25_000)).text
      }
      expect(await ask()).toContain('Two new pages are live.')
      await until('it to listen', () => it.pro.isListening || null, 15_000, 20)
      const frames = it.pro.dial.messages.length
      let refused = 0
      it.relay.mind = (look) => look.asked.includes('drop table orders') && (status === 403 || refused === 0) && ++refused ? { status } : mind.mind(look)
      await it.says(docs, 'The old rows went with drop table orders, and the guide is done.')
      await until('them to be refused', () => refused || null, 60_000, 50)
      // The talk goes on over all the times it is tried.
      for (let n = 0; n < 4; n++) {
        await new Promise((done) => setTimeout(done, 7_000))
        expect(await ask()).toContain('Two new pages are live.')
      }
      expect(it.pro.dial.messages.slice(frames).filter(({ t }) => t === 'chief.gone'), `the light went out, with ${refused} refused`).toEqual([])
    })
  }

  story('its voice is refused for a while: the Pro shows no Chief, and it is back by itself with what waits', async (it) => {
    const site = await brought(it), frames = it.pro.dial.messages.length
    it.relay.voice.status = 401
    it.pro.tap()
    await it.pro.dial.next((m) => m.t === 'chief.gone', 30_000, 'chief.gone', frames)
    await rested(it, 5_000)
    // They touch it all the same: they hear so, in a voice that is kept here, once in a minute, and no talk begins.
    const later = it.pro.dial.messages.length, talks = it.pro.talks.length
    for (let n = 0; n < 4; n++) {
      it.pro.tap()
      await new Promise((done) => setTimeout(done, 4_000))
    }
    expect(it.pro.heard.filter(({ text }) => /lost my connection/i.test(text)).length, 'how often it said so').toBe(1)
    expect(it.pro.talks).toHaveLength(talks)
    expect(it.pro.dial.messages.slice(later).filter(({ t }) => t === 'chief.ready'), 'there, with no voice').toEqual([])
    it.relay.voice.status = 200
    await it.pro.dial.next((m) => m.t === 'chief.ready', 45_000, 'chief.ready', later)
    await it.pro.light(1)
    await new Promise((done) => setTimeout(done, 1_000))
    await hear(it)
    it.tell(YES)
    await once(it, site)
  })

  story('Chief dies: it is back by itself, with what waited, and nothing is sent twice', async (it) => {
    const site = await brought(it)
    const [before] = it.chiefPids().chief
    expect(before, 'Chief\'s own process').toBeGreaterThan(0)
    process.kill(before, 'SIGKILL')
    await until('another Chief', () => { const [now] = it.chiefPids().chief; return (now && now !== before) || null }, 30_000, 200)
    await until('its Claude Codes, and none of the old one\'s', () => it.chiefPids().sessions.length >= 2 || null, 30_000, 200)
    await it.pro.light(1)
    // Said to a Chief that has just started: it is told what was asked.
    await hear(it)
    it.tell(YES)
    await once(it, site)
  })

  story('Chief dies as the answer is on its way: the agent has it once, and it no longer waits', async (it) => {
    const site = await brought(it)
    it.tell(YES)
    await it.given(site, YES)
    const [before] = it.chiefPids().chief
    if (before) process.kill(before, 'SIGKILL')
    await until('another Chief', () => { const [now] = it.chiefPids().chief; return (now && now !== before) || null }, 30_000, 200)
    await it.pro.light(0)
    await new Promise((done) => setTimeout(done, 3_000))
    expect(it.pro.waiting).toBe(0)
    expect(it.allGiven(site).filter((text) => text.includes(YES))).toHaveLength(1)
  })

  // The new one knows of no talk: until the Pro's own was over, what they said went to nobody (chiefWalk.e2e.ts, seeds 1 and 16).
  story('Harness starts again in the middle of a talk: that one is over on the Pro, and what they say next is answered', async (it, mind) => {
    await it.agent('site')
    await it.plug()
    mind.hears.push({ when: /orders/i, answer: ['Four came in this morning.'] })
    const ask = async (ms: number): Promise<string> => {
      const since = it.pro.heard.length
      it.tell('How many orders came in?')
      return (await it.pro.says(since, ms)).text
    }
    expect(await ask(45_000)).toContain('Four came in this morning.')
    await until('it to listen', () => it.pro.isListening || null, 15_000, 20)
    const since = it.pro.dial.messages.length
    await it.daemon.stop()
    await it.daemon.start()
    await it.reconnect()
    await it.pro.dial.next((m) => m.t === 'chief.ready', 60_000, 'chief.ready', since)
    await until('the talk of before to be over', () => it.pro.talk === null || null, 3_000, 20)
    expect(await ask(20_000)).toContain('Four came in this morning.')
  })

  story('Harness starts again in the middle of a decision: it still waits, and is answered once', async (it) => {
    const site = await brought(it)
    const since = it.pro.dial.messages.length
    await it.daemon.stop()
    await it.daemon.start()
    await it.reconnect()
    await it.pro.dial.next((m) => m.t === 'chief.ready', 60_000, 'chief.ready', since)
    await it.pro.light(1)
    await hear(it)
    it.tell(YES)
    await once(it, site)
  })

  // Harness is replaced while the person's answer is on its way: each moment of that way once. `CHIEF_AFTER=900,1100` tries others.
  for (const after of process.env.CHIEF_AFTER?.split(',').map(Number) ?? [0, 500, 1_500, 3_000]) {
    story(`Harness starts again ${after} ms after they answered: the agent has it once, or it still waits, or they hear that it never came`, async (it) => {
      const site = await brought(it)
      it.tell(YES)
      await new Promise((done) => setTimeout(done, after))
      await it.daemon.stop()
      const since = it.pro.dial.messages.length, before = it.pro.heard.length
      await it.daemon.start()
      await it.reconnect()
      await it.pro.dial.next((m) => m.t === 'chief.ready', 60_000, 'chief.ready', since)
      await it.pro.dial.next((m) => m.t === 'chief.list', 60_000, 'chief.list', since)
      // As long as it takes Chief to read what the agents were told meanwhile.
      await new Promise((done) => setTimeout(done, 4_000))
      // By its own conversation: it may have taken the words as no window was there to see it.
      const has = async () => (await it.conversation(site)).filter((text) => text.includes(YES)).length
      const isTold = () => it.pro.heard.slice(before).some(({ text }) => /did not arrive|can't tell whether/i.test(text)), wentAgain = () => it.pro.heard.slice(before).some(({ text }) => /sent it again/i.test(text))
      // Never none of them: a light that is out, over an agent that was told nothing. A word is given up after forty seconds.
      const now = await until('what became of it', async () => await has() ? 'given' : it.pro.waiting ? 'waits' : isTold() ? 'told' : null, 80_000, 500)
      if (now === 'waits') {
        await hear(it)
        it.tell(YES)
      } else if (now === 'told' && !wentAgain()) it.tell('Send it again.')
      await until('its agent to have it', async () => await has() || null, 45_000, 500)
      await it.pro.light(0)
      await new Promise((done) => setTimeout(done, 2_000))
      expect(await has(), 'times it was given').toBe(1)
    })
  }

  let pump: BusyEngine
  story('Harness starts again while a busy agent\'s word is held: the agent has it once in the end, and they hear where it did not come at first', async (it, mind) => {
    await it.agent('site')
    await pump.open(it.desk.window)
    await it.plug()
    await pump.works(it.desk.window)
    mind.hears.push({ when: /old banner/, answer: (look) => [{ use: 'tell', input: { agents: ['pump'], message: said(look), words: said(look) } }] })
    const since = it.pro.heard.length
    it.tell('Tell Pump to put the old banner back.')
    // It is not said to be sent, as it is not.
    // Harness takes its time to know that it is held: until then it is on its way.
    await until('what became of it', () => it.pro.heard.slice(since).some(({ text }) => /pump is busy/i.test(text)) || null, 60_000, 100)
    const told = it.pro.heard.slice(since).map(({ text }) => text).join(' ')
    expect(told).not.toMatch(SAYS_SENT)
    expect(told, 'said again, it would have it twice').not.toMatch(/once more/i)
    expect(it.pro.greens).toBe(0)
    const seen = it.pro.dial.messages.length
    await it.daemon.stop()
    await it.daemon.start()
    await it.reconnect()
    await it.pro.dial.next((m) => m.t === 'chief.ready', 60_000, 'chief.ready', seen)
    expect(pump.lines, 'typed into its turn').toEqual([])
    await pump.rests()
    // Never silence, over a word that is lost: it comes by itself, or Chief says that it did not.
    const has = () => pump.lines.some((line) => line.includes('old banner'))
    const later = () => it.pro.heard.slice(since).map(({ text }) => text).join(' ').replace(told, '')
    await until('the word to reach it, or the person to hear that it did not', () => has() || /pump/i.test(later()) || null, 60_000, 100)
    if (!has()) {
      expect(later()).toMatch(/did not arrive|never reached|can't tell whether/i)
      // What surely never arrived goes again by itself.
      if (!/sent it again|gets it when/i.test(later())) it.tell('Send it again.')
      await until('the word to reach it', () => has() || null, 45_000, 100)
    }
    await new Promise((done) => setTimeout(done, 3_000))
    expect(pump.lines.filter((line) => line.includes('old banner'))).toHaveLength(1)
  }, { before: (daemon) => { pump = new BusyEngine(daemon, 'pump') } })

  /** The cable is in again, soon after it was pulled in the middle of a talk: the Pro listens again, without a word. */
  const backInTalk = async (it: ChiefWorld): Promise<void> => {
    const since = it.pro.heard.length
    await it.plug()
    await until('it to listen', () => it.pro.isListening || null, 20_000, 20)
    expect(it.pro.heard.slice(since)).toEqual([])
  }
  story('the cable is pulled in the middle of an answer: it is back with what waits, and nothing is sent twice', async (it) => {
    const site = await brought(it)
    it.pro.hold = true
    it.pro.tap()
    await until('Chief to be speaking', () => it.pro.speaking || null, 20_000, 20)
    await it.unplug()
    it.pro.hold = false
    await backInTalk(it)
    await it.pro.light(1)
    await hear(it)
    it.tell(YES)
    await it.given(site, YES)
    // And as the answer is said to be sent.
    await it.unplug()
    await backInTalk(it)
    await once(it, site)
  })

  story('the cable is pulled while the person speaks: nothing is sent of what was cut', async (it) => {
    const site = await brought(it)
    it.backend.speech = 'Yes'
    it.pro.press()
    await it.unplug()
    await backInTalk(it)
    await it.pro.light(1)
    await new Promise((done) => setTimeout(done, 2_000))
    expect(it.allGiven(site).filter((text) => text.startsWith('Yes'))).toEqual([])
    expect(it.pro.greens).toBe(0)
  })

  story('has no key file: the light stays dim, every agent works, and the log says why once', async (it) => {
    const site = await it.agent('site')
    await it.plug({ dim: true })
    await it.desk.window.turn(site, 'work goes on')
    await new Promise((done) => setTimeout(done, 5_000))
    expect(it.pro.waiting).toBeNull()
    expect(it.pro.dial.messages.some((m) => m.t === 'chief.ready')).toBe(false)
    expect(it.log.split('\n').filter((line) => /\[chief\] no model/.test(line))).toHaveLength(1)
  }, { key: null })

  story('two computers, one asleep: its decision is brought, not said to be sent, and sent once when it is awake', async (it) => {
    const second = it.second!
    const far = await it.agent('far', second)
    await it.plug()
    await it.says(far, WORDS, second)
    await it.pro.light(1, 90_000)
    await hear(it)
    // Asleep: nothing of it runs, and the relay has not noticed.
    const asleep = it.processes(second).filter((pid) => signal(pid, 'SIGSTOP'))
    let since = it.pro.heard.length
    try {
      it.tell(YES)
      const { text } = await it.pro.says(since, 130_000)
      expect(text).not.toMatch(SAYS_SENT)
      expect(it.pro.greens).toBe(0)
    } finally { for (const pid of asleep) signal(pid, 'SIGCONT') }
    // Awake again: what was on its way arrives, or they hear that it did not and say it again. Until it is sent, and no more.
    for (let tries = 0; ; tries++) {
      expect(tries, 'times it was said to a computer that is awake').toBeLessThan(6)
      const told = () => it.pro.heard.slice(since).map(({ text }) => text).join(' ')
      if (await until(`what became of it (heard: ${told()})`, () => it.pro.greens ? 'sent' : /did not reach|not sent|didn't send|no answer/i.test(told()) ? 'not' : null, 60_000, 100) === 'sent') break
      await hear(it)
      since = it.pro.heard.length
      it.tell(YES)
    }
    await it.pro.light(0, 90_000)
    await new Promise((done) => setTimeout(done, 3_000))
    expect(it.allGiven(far, second).filter((words) => words.includes(YES))).toHaveLength(1)
  }, { second: true, ms: 400_000 })
})
