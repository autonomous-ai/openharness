/**
 * How long the person waits for Chief, by the Pro's own clock: from their last word to the first sound of the answer, with the
 * pause in it that tells the Pro they are done. The world of chief.e2e.ts, in which speech to text, the model and the voice take
 * as long as real ones (PACE): what is measured is how the parts go together, and how long the worst model is let be. How fast
 * the real ones are on a given day is not shown here.
 *
 * `CHIEF_TIMES=<file>` keeps the numbers, a line for each story, for whoever watches them from one commit to the next.
 */
import { appendFileSync } from 'node:fs'
import { loadavg } from 'node:os'
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { asked, lastWords, said, StoryMind } from './harness/chiefMind.js'
import type { Answer, Look } from './harness/chiefRelay.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

/** Talk's first word is as measured (brain/talk.ts TALK_HOLDS), the voice as in devices/harness-pro/docs/chief.md, speech to text as
 *  its design has it (docs/plans/2026-12-18-pro-voice-stream-design.md): a word 300 ms after it, all of them 500 ms after the end. */
const PACE = { speech: { wordMs: 300, finalMs: 500 }, firstMs: 1_200, lettersMs: 60, voiceMs: 700 }

const seconds = (ms: number): string => `${(ms / 1_000).toFixed(1)} s`
interface Wait { words: string; after: number }
const byLength = (waits: Wait[]): Wait[] => [...waits].sort((a, b) => a.after - b.after)
const middle = (waits: Wait[]): number => byLength(waits)[Math.floor((waits.length - 1) / 2)].after
/** The middle one and the worst, kept for the gate. */
function tell(what: string, waits: Wait[]): string {
  const worst = byLength(waits).at(-1)!
  const line = `${what}: ${seconds(middle(waits))} in the middle, ${seconds(worst.after)} at worst (“${worst.words}”), of ${waits.length}, at load ${Math.round(loadavg()[0])}`
  if (process.env.CHIEF_TIMES) appendFileSync(process.env.CHIEF_TIMES, `${line}\n`)
  return `${line} · each: ${waits.map(({ after }) => seconds(after)).join(', ')}`
}

describe.skipIf(!REAL_CLAUDE)('How long Chief is waited for', () => {
  let world: ChiefWorld
  const story = new StoryMind()
  let site = '', shop = '', docs = ''
  beforeAll(async () => {
    world = await ChiefWorld.start()
    world.relay.mind = story.mind;
    [site, shop, docs] = await Promise.all(['site', 'shop', 'docs'].map((name) => world.agent(name)))
    await world.plug()
    await world.says(site, 'The new sign-in page is live. Two checks still fail on phones.')
    await world.says(shop, 'The sale page is up, and the first four orders came in.')
    await world.says(docs, 'The guide is written, and the pictures are in.')
    world.backend.speechStream = PACE.speech
    world.relay.pace = { firstMs: PACE.firstMs, lettersMs: PACE.lettersMs }
    world.relay.voice.delayMs = PACE.voiceMs
  }, 180_000)
  afterEach(() => { expect(world.pro.broken, 'the contract on the cable').toEqual([]) })
  afterAll(async () => { await world?.close() })

  /** They say [words]: what is heard, and how long after their last word it began. */
  const say = async (words: string, ms = 60_000) => {
    const { heard, waits } = world.pro, since = heard.length, before = waits.length
    world.backend.speech = words
    await world.pro.speakOut(words.replace(/\P{L}/gu, '').length)
    const first = await world.pro.says(since, ms, `an answer to “${words}”`)
    return { ...first, after: waits[before] }
  }
  const failure = () => onTestFailed(() => {
    console.log(`---- the Pro heard ${JSON.stringify(world.pro.heard.map(({ text, still }) => ({ text, still })))}\nrefused ${JSON.stringify(world.pro.refused)}\nwaited ${world.pro.waits.join(' ')}`)
    console.log(`---- asked of the model\n${world.relay.of('talk').slice(-6).map((look) => `${look.asked.slice(-500)}\n${look.results.map((text) => `  = ${text.slice(-160)}`).join('\n')}`).join('\n\n')}`)
    console.log(`---- daemon log\n${world.log.split('\n').filter((line) => /\[chief\]|cable: (voice|chief)/.test(line)).slice(-70).join('\n')}`)
  })

  it('begins to speak soon after their last word', async () => {
    failure()
    story.brings.push({ when: 'Should I open it', open: { kind: 'ship', question: 'Open the beta to the testers tonight?', options: ['Yes', 'Keep it closed'], spoken: 'The beta is ready. Open it to the testers tonight?', facts: ['All 31 checks pass'] } })
    story.hears.push(
      { when: /what is going on/i, answer: ['The sale page went up this morning, and the first four orders came in. Next is the sign-in page, which still fails on two phones.'] },
      { when: /how is site/i, answer: (look) => [lastWords(look, 'site')] },
      { when: /how many orders/i, answer: ['Four so far. They all came in within the last hour.'] },
      { when: /how many checks/i, answer: ['All 31 passed. Open it tonight?'] },
      { when: /not on friday/i, answer: (look) => [{ use: 'decide', input: { decision: asked(look), option: 'Yes', words: said(look) } }] },
      { when: /pictures/i, answer: ['Yes, they are in. The guide is done.'] },
    )
    const waits: Wait[] = []
    for (const words of ['What is going on?', 'How is Site doing?', 'How many orders are there?', 'Are the pictures in?']) waits.push({ words, after: (await say(words)).after })
    await world.says(site, 'All 31 checks pass. The beta is ready. Should I open it tonight?')
    await world.pro.light(1)
    const since = world.pro.heard.length, touched = Date.now()
    world.pro.tap()
    const touch = (await world.pro.says(since)).began - touched
    for (const words of ['How many checks did it pass?', 'Yes, but not on Friday.', 'What needs me?', 'Say that again.']) waits.push({ words, after: (await say(words)).after })
    await world.pro.light(0)
    tell('From a touch to the first sound', [{ words: 'tell me', after: touch }])
    const told = tell('From their last word to the first sound', waits)
    // Five seconds is what a person was promised (the lead, 2026-12-29). The middle one: this Mac may be busy with other work.
    expect(middle(waits), told).toBeLessThan(5_000)
    // An answer for an agent is told at once, and what became of it once the agent has it.
    const sent = waits.filter(({ words }) => words === 'Yes, but not on Friday.')
    expect(middle(sent), tell('From an answer for an agent to the first word on it', sent)).toBeLessThan(4_000)
    const isFirst = (text: string) => /^(?:I'm passing that on|They'll have it in a second|I'll get that to them|Let me look that up|I'm checking that for you|I'll find that out|I'm seeing to it|I nearly have it for you)\. /.test(text)
    expect(world.pro.heard.filter(({ text, still }) => still > (isFirst(text) ? 4_500 : 1_000)).map(({ text, still }) => `${still} ms in “${text}”`), 'silence in the middle of an answer').toEqual([])
  })

  it('answers twelve questions in a row that nobody can answer, each within twelve seconds, and makes nothing up', async () => {
    failure()
    const given = [site, shop, docs].map((agent) => world.allGiven(agent).length)
    /** What a model does that does not know, each worse than the one before. */
    const kinds: Record<string, (look: Look) => Answer> = {
      // Looks for other words each time, and for the same ones each time, until it is told that it is enough.
      'searches on': (look) => isTold(look) ? nothing(look) : [{ use: 'search', input: { words: WORDS[look.results.length % WORDS.length] } }],
      'searches for the same': (look) => isTold(look) ? nothing(look) : [{ use: 'search', input: { words: 'invoice' } }],
      'says nothing': (look) => isTold(look) ? nothing(look) : { hang: true },
      'never stops searching': (look) => [{ use: 'search', input: { words: WORDS[look.results.length % WORDS.length] } }],
    }
    const nothing = (look: Look) => [/Vietnamese/.test(look.asked) ? 'Chưa ai nói gì về việc đó.' : 'Nobody has said anything about that.']
    const WORDS = ['invoice', 'bank', 'visitors', 'Anna', 'flight', 'burn rate', 'cookies', 'Singapore']
    const isTold = (look: Look): boolean => /answer now/i.test(`${look.asked.split('\n').slice(-3).join('\n')} ${look.results.join(' ')}`)
    const questions: Array<[string, string]> = [
      ['When does the contract end?', 'searches on'], ['What did Anna say about the invoice?', 'searches for the same'], ['How many people came by yesterday?', 'searches on'],
      ['Did the bank call back?', 'says nothing'], ['What is our burn rate?', 'searches on'], ['How old is the domain?', 'never stops searching'],
      ['Is the server in Singapore fast enough?', 'searches on'], ['Who signed the order last week?', 'searches for the same'], ['Khi nào thì hợp đồng thuê nhà hết hạn?', 'searches on'],
      ['Which colour did the printer like best?', 'says nothing'], ['What does the new law say about cookies?', 'searches on'], ['How much did we pay for the pump?', 'never stops searching'],
    ]
    // One is in the other language they speak: whom that is for the model says.
    world.relay.whom = () => 0.95
    const waits: Array<Wait & { model: string; text: string }> = []
    for (const [words, model] of questions) {
      story.hears.unshift({ when: /^/, answer: kinds[model], goesOn: true })
      try {
        const { text, after } = await say(words)
        waits.push({ words, model, after, text })
      } finally { story.hears.shift() }
    }
    const told = tell('Twelve questions nobody can answer', waits)
    expect(waits.filter(({ after }) => after > 12_000).map(({ words, model, after }) => `${words} (${model}): ${seconds(after)}`), told).toEqual([])
    // Each says that nobody has said it, in the language they asked in, and no more than an offer to ask.
    for (const { words, text } of waits) expect(text, words).toMatch(words.startsWith('Khi') ? /chưa|không/i : /nobody|not seen|no one|no record|can't think/i)
    expect([site, shop, docs].map((agent) => world.allGiven(agent).length), 'words sent to an agent').toEqual(given)
    // Its two sessions, and nothing left of those that were cut short. One that takes the place of another has a moment for it.
    // A look of Think's that is under way is one more, for as long as it takes.
    await until('two sessions', () => world.chiefPids().sessions.length === 2 || null, 60_000, 200)
  }, 400_000)
})
