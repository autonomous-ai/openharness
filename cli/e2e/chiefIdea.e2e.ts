/**
 * An idea of Chief's own, as a person lives it: nobody asked for it, and nobody waits. Chief begins with it once nothing else does; a yes gives the job to
 * its agent, and they hear what came of it; a no is told to nobody. The world of chief.e2e.ts, with a clock that is moved on.
 *
 * What thinks one up has stories of its own (brain/ideas.ts). Here it stands in Chief's file as it starts.
 */
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

describe.skipIf(!REAL_CLAUDE)('An idea of Chief\'s own', () => {
  let world: ChiefWorld, timer: string, docs: string, news = '', count = 0
  const story = new StoryMind()
  beforeAll(async () => {
    world = await ChiefWorld.start({ clock: true })
    world.relay.mind = (look) => (JSON.stringify(look.request.system ?? '').includes('told one of these agents something aloud') ? [news] : story.mind(look))
    ;[timer, docs] = [await world.agent('timer'), await world.agent('docs')]
    await world.plug()
    // They have spoken with Chief before: it does not say first who it is.
    world.tell('Hello.')
    await world.pro.says(0, 60_000, 'Chief to say who it is')
    await sleep(1_500)
    world.pro.hangUp()
  }, 360_000)
  afterEach(() => { expect(world.pro.broken, 'the contract on the cable').toEqual([]) })
  afterAll(async () => { await world?.close() })
  const failure = () => onTestFailed(() => { console.log(`---- the Pro heard\n${world.pro.heard.slice(-8).map(({ text }) => text).join('\n')}\n---- given\n${[...world.allGiven(timer), ...world.allGiven(docs)].join('\n')}\n---- why\n${world.why(12)}`) })
  /** One that Chief has thought up: what [agent] is to do on a yes, and what they are asked. */
  const opens = async (topic: string, order: string, spoken: string, agent = timer): Promise<string> => {
    const id = `d${900 + ++count}-zzz`, t = new Date().toISOString()
    await world.daemon.stop()
    appendFileSync(join(world.folderOn(world.desk), 'decisions.jsonl'), `${JSON.stringify({
      on: 'zzzzzzzz', n: count, w: t, id, t, kind: 'idea', order, agent, machine: '', message: 0, question: spoken, options: ['Yes, do it', 'No, leave it'], facts: [], spoken, topic, pick: 0, yes: 0, no: 1,
      why: 'Nobody is on it.', because: 'It is your time.', about: 'It comes up every day.', by: 'm', brought: 'idea',
    })}\n`)
    await world.daemon.start()
    await world.reconnect()
    return id
  }
  const idea = (id: string) => world.decisions().find((one) => one.id === id)!
  /** They say it, and what they hear to it. */
  const says = async (words: string): Promise<string> => {
    const since = world.pro.heard.length
    world.tell(words)
    await until(`an answer to “${words}”`, () => (world.pro.heard.length > since && world.pro.thinking === null && !world.pro.speaking) || null, 45_000, 50)
    await sleep(700)
    return world.pro.heard.slice(since).map(({ text }) => text).join(' ')
  }
  /** Chief begins by itself, once the last talk is a while ago and it sees that they are there. */
  const begins = async (): Promise<string> => {
    const since = world.pro.heard.length
    world.later(11 * 60_000)
    world.pro.swipe('light')
    return (await world.pro.says(since, 140_000, 'Chief to begin')).text
  }

  it('Chief begins with it, a yes gives the job to its agent, and what came of it is told', async () => {
    failure()
    news = JSON.stringify({ done: 'yes', said: 'the reminders take less than twenty seconds' })
    const id = await opens('Reminders', 'Make each reminder come right away.', 'The reminders take up to twenty seconds, and nobody is on it. Shall I have timer end that?')
    expect(await begins()).toMatch(/(?:idea about|came to me about) (?:the )?reminders/i)
    expect(await says('Yes, what is it?')).toContain('Shall I have timer end that?')
    expect(await says('Yes, do it.')).toMatch(SAYS_SENT)
    const given = await world.given(timer, 'twenty seconds')
    expect(given).toMatch(/^I said yes to this idea of Chief's: "The reminders take up to twenty seconds/)
    expect(idea(id)).toMatchObject({ how: 'said', call: 0 })
    world.pro.hangUp()
    const since = world.pro.heard.length
    await sleep(8_000)
    // Chief had begun that talk, and begins the next one no sooner than ten minutes later.
    await world.back(11 * 60_000)
    expect((await world.pro.says(since, 60_000, 'Chief to tell what came of it')).text).toMatch(/timer is done: the reminders take less than twenty seconds\.$/)
    world.pro.hangUp()
  }, 360_000)

  it('a no is told to nobody, closes it, and it does not come again', async () => {
    failure()
    const before = world.allGiven(timer).length, id = await opens('Night lamp', 'Turn the lamp off at seven.', 'The lamp burns all day, and nobody needs it. Shall I have timer turn it off?')
    expect(await begins()).toMatch(/(?:idea about|came to me about) (?:the )?night lamp/i)
    expect(await says('Sure.')).toContain('Shall I have timer turn it off?')
    expect(await says('No, we have that already.')).toBe("I won't bring that one up again.")
    expect(idea(id)).toMatchObject({ how: 'said', call: 1 })
    world.pro.hangUp()
    const since = world.pro.heard.length
    await world.back(3 * 60 * 60_000)
    await sleep(25_000)
    expect(world.pro.heard.slice(since).map(({ text }) => text)).toEqual([])
    expect(world.allGiven(timer)).toHaveLength(before)
  }, 360_000)

  it('with a question of the same agent beside it that one comes first, and each has its own answer', async () => {
    failure()
    story.brings.push({ when: 'The green label ', open: { kind: 'design', topic: 'Green label', question: 'Print the green label?', options: ['Yes, print it', 'No, wait with it'], spoken: 'The green label is ready. Print it?' } })
    const id = await opens('Tea', 'Say when the tea is done.', 'Nobody hears when the tea is done. Shall I have timer say it?')
    const notes = await world.agent('notes')
    await world.goesOn(timer, 'The green label is ready. Should I print it?')
    await until('both to wait', () => world.pro.rows.length === 2 || null, 60_000, 50)
    expect(world.pro.rows.map(({ topic, icon }) => [topic, icon])).toEqual([['Green label', undefined], ['Tea', 'idea']])
    // While they are with timer they see its question there: they go on to another, which is at work until long after.
    await world.works(notes)
    expect(await begins()).toMatch(/green label/i)
    expect(await says('Yes.')).toContain('Print it?')
    const from = world.pro.heard.length
    await says('Yes.')
    expect(await world.given(timer, 'print it')).toContain('That is my answer to')
    await until('what comes after it', () => world.pro.heard.slice(from).some(({ text }) => /And I had an idea\. Nobody hears when the tea is done\./.test(text)) || null, 20_000, 50)
    await until('it to listen', () => world.pro.isListening || null, 15_000, 20)
    expect(await says('Give it to docs.')).toMatch(/docs/)
    expect(await world.given(docs, 'tea is done')).toMatch(/^I said yes to this idea of Chief's: "Nobody hears when the tea is done\./)
    expect(world.allGiven(timer).join('\n')).not.toContain('Nobody hears when the tea is done')
    expect(idea(id)).toMatchObject({ how: 'said', call: 0, agent: docs })
  }, 360_000)
})
