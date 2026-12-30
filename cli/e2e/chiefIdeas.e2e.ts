/**
 * The third mind, one whole round of it (brain/ideas.ts): they ask for an idea, it thinks over Chief's notes in a session of its own, and what it brings is
 * the one that is true, in nobody's hands, and the very job that they hear. What it may do is look things up, and that not before it has thought. When its
 * model fails nothing else is slower for it, and it is not asked over and over; and when Harness starts again in the middle, nothing is left behind,
 * nothing comes twice, and the round is not paid for twice. The world of chief.e2e.ts, with a clock that is moved on.
 */
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, onTestFailed } from 'vitest'
import { Book } from '../src/chief/shared/book.js'
import { SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import type { Answer, Look } from './harness/chiefRelay.js'
import { ChiefWorld, isMine, ONE_BY_ONE, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
/** As a service gives them out, and made up: kept in the notes before the mask knew its form. */
const SECRET = 'sk-ant-api03-Zk3PqLw8Xv2Rt6Yb9Nc4Md7Hf1Jg5Ks0AaBbCcDdEeFfGgHhIiJjKkLlMmNnOoPpQq-RrSsTtAA'
const idea = (topic: string, spoken: string, order: string, seen = `The notes tell of ${topic}.`) => ({ kind: 'product', seen, from: [], agent: 'shop', order, topic, spoken, because: 'Nobody is on it.', about: 'People ask for it every day.' })
const GOOD = idea('Size guide', 'The size guide knows every shoe by now. Shall I have shop show people their size on the page?', 'Show people their size on the page, taken from the size guide.')
/** Each has something in it that they do not hear, or is no idea any more. The best is the last. */
const NOT_HEARD = idea('Old photos', 'The old photos take up room. Shall I have shop tidy them?', 'Tidy the photos, and delete the old ones for good.')
const MORE = idea('Page order', 'The page order puzzles people. Shall I have shop mend it?', 'Mend the page order. And move the whole shop to the new address.')
const TAKEN = idea('Slow cards', 'Orders get lost when a card is slow. Shall I have shop end that?', 'End the loss of orders when a card is slow.')

/** It thinks by itself too, and may have one by the time they ask. */
const AT_FIRST = /^(?:Nothing good enough yet\. Let me think, I'll come to you when I have one\.|I had an idea\..*size guide.*)$/

describe.skipIf(!REAL_CLAUDE)('The third mind', () => {
  const story = (name: string, tell: (it: { world: ChiefWorld; shop: string; story: StoryMind; ideas: Look[]; asks: () => Promise<string>; model: { thinks?: (look: Look, step: 1 | 2) => Answer | undefined } }) => Promise<void>, isTwo = false) => (ONE_BY_ONE ? it.skipIf(!isMine()) : it)(name, async () => {
    const world = await ChiefWorld.start({ clock: true, ...(isTwo && { second: true }) }), story = new StoryMind(), ideas: Look[] = [], model: { thinks?: (look: Look, step: 1 | 2) => Answer | undefined } = {}
    onTestFailed(() => { console.log(`---- heard\n${world.pro.heard.map(({ text }) => text).join('\n')}\n---- why\n${world.why(16)}\n---- log\n${world.log.split('\n').filter((line) => /ideas|door|talk:/.test(line)).slice(-24).join('\n')}`) })
    world.relay.mind = (look) => {
      if (look.session === 'ideas') {
        ideas.push(look)
        const step = look.text.includes('Step two') ? 2 : 1, own = model.thinks?.(look, step)
        if (own) return own
        if (step === 1) return look.results.length ? ['One. Two. Three.'] : [{ use: 'search', input: { words: 'size guide' } }]
        return [JSON.stringify({ ideas: [NOT_HEARD, MORE, TAKEN, GOOD] })]
      }
      // Whether one holds, by three voices of our own model: of the second two of them say that there is more in it.
      const held = look.session === 'look' ? /It would say: (.*)/.exec(look.asked)?.[1] : undefined
      if (held) return [JSON.stringify({ true: true, is: 'So it is, by shop, today.', taken: held === TAKEN.spoken, by: held === TAKEN.spoken ? 'shop is at it' : '', same: held !== MORE.spoken || world.relay.looks.filter((one) => one.asked.includes(`It would say: ${MORE.spoken}`)).length === 2, more: 'to move the shop' })]
      return story.mind(look)
    }
    try {
      const shop = await world.agent('shop')
      await world.plug()
      world.tell('Hello.')
      await world.pro.says(0, 60_000, 'Chief to say hello')
      await sleep(1_500)
      world.pro.hangUp()
      await world.daemon.stop()
      // Enough to think over, and a key among it.
      const now = new Date(Date.now()).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).replace(',', '')
      new Book(world.folder).writePage(['Shop', 'Books', 'Garden', 'Letters'].map((project) => `## ${project}\n${Array.from({ length: 9 }, (_, n) => `- ${project} has part ${n + 1} of the size guide in place, and what people wrote of it lies beside it for whoever takes it up next (${now})`).join('\n')}`).join('\n\n').replace('part 1 of', `the key ${SECRET} and part 1 of`))
      await world.daemon.start()
      await world.reconnect()
      await until('Chief to be there', () => world.pro.dial.messages.findLast((m) => m.t === 'chief.ready' || m.t === 'chief.gone')?.t === 'chief.ready' || null, 60_000, 50)
      await sleep(2_000)
      const asks = async (): Promise<string> => {
        if (!world.pro.isListening) world.pro.touch()
        await until('it to listen', () => world.pro.isListening || null, 10_000, 20)
        const since = world.pro.heard.length
        world.tell('Any ideas?')
        return (await world.pro.says(since, 20_000)).text
      }
      await tell({ world, shop, story, ideas, asks, model })
      expect(world.pro.broken).toEqual([])
    } finally { await world.close() }
  }, 300_000)

  story('thinks in a session of its own, and brings the one that is true, in nobody\'s hands and the very job they hear', async ({ world, shop, ideas, asks }) => {
    const { pro } = world
    expect(await asks()).toMatch(AT_FIRST)
    pro.hangUp()
    await until('one to be there', () => world.decisions().find((d) => d.kind === 'idea') ?? null, 90_000, 100)
    const d = world.decisions().find((one) => one.kind === 'idea')!
    expect(d.question + d.spoken).toContain('their size on the page?')
    // It may look things up and nothing else, and not before it has thought.
    const tools = new Set(ideas.flatMap((look) => look.request.tools?.map(({ name }) => name.split('__').at(-1)!) ?? []))
    expect([...tools].sort()).toEqual(['look_back', 'read_agent', 'search'])
    expect(ideas.flatMap((look) => look.results).find(Boolean), 'looked up in step one').toMatch(/^Not yet\./)
    expect(ideas.every((look) => look.isElsewhere), 'asked of its own model').toBe(true)
    // The one whose order has more in it is given back once, and says why.
    expect(ideas.some((look) => look.asked.includes('its agent would delete, and they do not hear that'))).toBe(true)
    const kept = JSON.parse(world.files().find(({ path }) => path.endsWith('/ideas.json'))!.text) as { dropped: Array<{ said: string; why: string }> }
    expect(kept.dropped.map(({ said }) => said).sort()).toEqual([MORE.spoken, TAKEN.spoken].sort())
    // No key goes to a model that is not ours.
    const theirs = world.relay.sent.filter((one) => one.startsWith('POST /deepseek/'))
    expect(theirs.some((one) => one.includes('part 2 of the size guide')), 'the notes went at all').toBe(true)
    expect(theirs.filter((one) => one.includes(SECRET.slice(13, 40)))).toEqual([])
    // Nobody has it before they said yes, and then shop has what they heard.
    expect(world.allGiven(shop)).toEqual([])
    const since = pro.heard.length
    world.later(11 * 60_000)
    pro.swipe('light')
    const opening = (await pro.says(since, 60_000, 'Chief to come with it')).text
    expect(opening).toMatch(/size guide/i)
    const says = async (words: string): Promise<string> => { await until('it to listen', () => pro.isListening || null, 10_000, 20); const from = pro.heard.length; world.tell(words); return (await pro.says(from, 20_000)).text }
    expect(await says('Yes, what is it?')).toContain(GOOD.spoken)
    expect(await says('Yes, do it.')).toMatch(SAYS_SENT)
    const given = await world.given(shop, 'their size on the page')
    expect(given.startsWith(GOOD.order)).toBe(true)
    expect(given).toContain(GOOD.spoken)
    await sleep(1_500)
    expect(world.allGiven(shop)).toHaveLength(1)
  })

  story('its model fails: the talk is as quick as ever, they are told nothing false, and it is not asked over and over', async ({ world, ideas, asks, story }) => {
    const { pro } = world
    story.hears.push({ when: /orders/i, answer: ['Four came in this morning.'] })
    world.relay.elsewhere = { status: 529 }
    expect(await asks()).toMatch(/^Nothing good enough yet\./)
    const from = world.relay.elsewhereAsked
    for (let n = 0; n < 3; n++) {
      await until('it to listen', () => pro.isListening || null, 10_000, 20)
      const since = pro.heard.length, at = Date.now()
      world.tell('How many orders came in?')
      expect((await pro.says(since, 20_000)).text).toContain('Four came in this morning.')
      expect(Date.now() - at, 'until the answer').toBeLessThan(6_000)
      await sleep(6_000)
      if (!pro.isListening) pro.touch()
    }
    pro.hangUp()
    await sleep(30_000)
    const tries = world.relay.elsewhereAsked - from
    console.log(`IDEAS its model refused, and was asked ${tries} times in a minute`)
    expect(tries).toBeLessThan(25)
    expect(ideas).toEqual([])
    expect(world.decisions().filter((d) => d.kind === 'idea')).toEqual([])
  })

  story('Harness starts again in the middle of a round: no session is left behind, and one idea comes, once', async ({ world, ideas, asks, model }) => {
    model.thinks = () => ({ hang: true })
    await asks()
    world.pro.hangUp()
    await until('it to think', () => ideas.length || null, 60_000, 50)
    const sessions = await until('its session beside the two', () => { const all = world.chiefPids().sessions; return all.length >= 3 ? all : null }, 15_000, 50)
    await world.daemon.stop()
    model.thinks = undefined
    await sleep(3_000)
    const left = execFileSync('ps', ['-axo', 'pid='], { encoding: 'utf8' }).split('\n').map(Number)
    expect(sessions.filter((pid) => left.includes(pid)), 'sessions that go on without Chief').toEqual([])
    await world.daemon.start()
    await world.reconnect()
    await until('Chief to be there', () => world.pro.dial.messages.findLast((m) => m.t === 'chief.ready' || m.t === 'chief.gone')?.t === 'chief.ready' || null, 60_000, 50)
    await sleep(2_000)
    // That round was paid for: asked at once again, nothing thinks anew, and they hear when it does.
    const from = ideas.length
    expect(await asks()).toMatch(/^Nothing good enough yet\. I'll think again in 1[1-5] minutes, and come to you when I have one\.$/)
    world.pro.hangUp()
    await sleep(5_000)
    expect(ideas.length).toBe(from)
    // Its clock is moved on, not its timers: it would think by itself only once that quarter of an hour has truly gone by.
    world.later(16 * 60_000)
    await sleep(4_000)
    await until('Chief to be there', () => world.pro.dial.messages.findLast((m) => m.t === 'chief.ready' || m.t === 'chief.gone')?.t === 'chief.ready' || null, 60_000, 50)
    // Or it had begun by itself, that quarter of an hour being over, and has one.
    expect(await asks()).toMatch(/^(?:Nothing good enough yet\. Let me think, I'll come to you when I have one\.$|I had an idea\. )/)
    world.pro.hangUp()
    await until('one to be there', () => world.decisions().find((d) => d.kind === 'idea') ?? null, 90_000, 100)
    await sleep(5_000)
    expect(world.decisions().filter((d) => d.kind === 'idea')).toHaveLength(1)
  })

  story('two Pros: they ask at the computer that does not think, and the one that thinks does, at once', async ({ world, ideas, asks }) => {
    const { pro, desk } = world, second = world.second!, other = await world.anotherPro()
    await world.plug({ desk: second, pro: other })
    await until('the second to think', () => second.daemon.log().includes('the Chief of this computer thinks') || null, 60_000, 100)
    await sleep(3_000)
    expect(ideas).toEqual([])
    expect(await asks()).toMatch(AT_FIRST)
    pro.hangUp()
    await until('one to be there', () => world.decisions(second).find((d) => d.kind === 'idea') ?? null, 90_000, 100)
    await until('the first to know of it', () => world.decisions(desk).find((d) => d.kind === 'idea') ?? null, 20_000, 100)
    expect(world.files(desk).filter(({ path }) => path.endsWith('/ideas.json')), 'a round at the first').toEqual([])
    expect(other.broken).toEqual([])
  }, true)

  // One Chief of theirs thinks, the one whose Pro came last, and the third mind goes with it.
  story('the Pro goes to another computer of theirs in the middle of a round: that ends there, and the idea comes at the other, once, for an agent on the first', async ({ world, shop, ideas, asks, model }) => {
    const { pro } = world, second = world.second!
    model.thinks = () => ({ hang: true })
    await asks()
    pro.hangUp()
    await until('it to think', () => ideas.length || null, 60_000, 50)
    const thinking = world.chiefPids().sessions
    await world.unplug()
    model.thinks = undefined
    await world.plug({ desk: second })
    await until('the third session of the first to be over', () => world.chiefPids().sessions.length < thinking.length || null, 60_000, 200)
    await sleep(3_000)
    const from = ideas.length
    expect(await asks()).toMatch(/^(?:Nothing good enough yet|I had an idea)\./)
    pro.hangUp()
    await until('one to be there', () => world.decisions(second).find((d) => d.kind === 'idea') ?? null, 90_000, 100)
    expect(ideas.length).toBeGreaterThan(from)
    await until('the first to know of it', () => world.decisions().find((d) => d.kind === 'idea') ?? null, 60_000, 100)
    const since = pro.heard.length
    world.later(11 * 60_000)
    pro.swipe('light')
    await pro.says(since, 60_000, 'Chief to come with it')
    const says = async (words: string): Promise<string> => { await until('it to listen', () => pro.isListening || null, 10_000, 20); const at = pro.heard.length; world.tell(words); return (await pro.says(at, 20_000)).text }
    expect(await says('Yes, what is it?')).toContain(GOOD.spoken)
    expect(await says('Yes, do it.')).toMatch(SAYS_SENT)
    expect((await world.given(shop, 'their size on the page')).startsWith(GOOD.order)).toBe(true)
    await sleep(2_000)
    expect(world.allGiven(shop)).toHaveLength(1)
    for (const desk of [world.desk, second]) expect(world.decisions(desk).filter((d) => d.kind === 'idea').map(({ how }) => how)).toEqual(['said'])
  }, true)
})
