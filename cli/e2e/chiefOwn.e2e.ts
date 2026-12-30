/**
 * Chief's pick by a model of the person's own (devices/harness-pro/docs/decision-model.md), on a stand-in for its server. Where the relay has
 * none, all is as it was. Its pick is written down, and told only to who asks for it. Where it is dead, slow, refuses or makes no sense, the
 * pick that was there stands, and no question and no answer is later for it. And nothing is ever sent by it. The world of chief.e2e.ts.
 */
import { writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
/** Their own key for it, which nobody hands out: Chief made it by chance. */
const ownKey = (world: ChiefWorld): string => world.files().map(({ text }) => /"own":"([\w-]{43})"/.exec(text)?.[1]).find(Boolean) ?? 'none was made'

/** The server of their own model: it takes the option with [likes] in it, or does as [is] says. */
class OwnModel {
  is: 'good' | 'slow' | 401 | 409 | 503 | 'no letter' | 'no sense' | 'cut off' = 'good'
  /** How long a good one takes. */
  ms = 0
  readonly asked: Array<{ at: number; key: string; text: string }> = []
  private constructor(private readonly server: Server, readonly url: string) {}
  static async start(likes: string): Promise<OwnModel> {
    let own: OwnModel
    const server = createServer((req, res) => { void own.answer(req, res, likes).catch(() => res.destroy()) })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    return own = new OwnModel(server, `http://127.0.0.1:${(server.address() as { port: number }).port}`)
  }
  private async answer(req: IncomingMessage, res: ServerResponse, likes: string): Promise<void> {
    const parts: Buffer[] = []
    for await (const part of req) parts.push(part as Buffer)
    const text = String((JSON.parse(Buffer.concat(parts).toString('utf8')) as { messages: Array<{ content: string }> }).messages.at(-1)!.content)
    this.asked.push({ at: Date.now(), key: String(req.headers.authorization), text })
    await sleep(this.is === 'slow' ? 6_000 : this.ms)
    if (typeof this.is === 'number') { res.writeHead(this.is, { 'content-type': 'application/json' }).end('{"error":"not now"}'); return }
    if (this.is === 'no sense') { res.writeHead(200, { 'content-type': 'text/html' }).end('<html>Welcome</html>'); return }
    if (this.is === 'cut off') { res.writeHead(200, { 'content-type': 'application/json', 'content-length': '4000' }); res.write('{"choices":['); setTimeout(() => res.destroy(), 100); return }
    const options = [...text.matchAll(/^([A-Z])\. (.*)$/gm)], top = this.is === 'no letter' ? [['the', -0.1], ['Yes', -2]] : options.map(([, letter, option]) => [letter, option!.includes(likes) ? -0.05 : -3.5])
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ choices: [{ logprobs: { content: [{ top_logprobs: top.map(([token, logprob]) => ({ token, logprob })) }] } }] }))
  }
  close(): Promise<void> { this.server.closeAllConnections(); return new Promise((done) => { this.server.close(() => done()) }) }
}

const OPTIONS = ['Yes, print it', 'Not yet', 'Only on matte paper']
/** Who picks what: each of them something else, so that a pick tells whose it is. */
const LOOKS = 0, OWN = 1, RECALLING = 2

describe.skipIf(!REAL_CLAUDE)('A model of the person\'s own', () => {
  let world: ChiefWorld, own: OwnModel, site: string, cards = 0
  const story = new StoryMind([], [{ when: /what waits/i, answer: () => [`Card ${cards} waits.`] }])
  /** What the key file says of it from now on: it is read each time. */
  const file = (its?: { url: string }): void => writeFileSync(join(world.daemon.env.HOME!, '.config', 'harness', 'pro-relay.key'), JSON.stringify({ ...JSON.parse(world.relay.keyFile), ...(its && { own: its }) }), { mode: 0o600 })
  beforeAll(async () => {
    world = await ChiefWorld.start()
    world.relay.mind = (look) => {
      const standing = JSON.stringify(look.request.system ?? '')
      if (standing.includes('Say why, as they will hear it')) return ['Matte is what the shop asked for.']
      return story.mind(look)
    }
    world.relay.proposes = () => 'A'
    world.relay.recalls = () => OPTIONS[RECALLING]!
    own = await OwnModel.start(OPTIONS[OWN]!)
    site = await world.agent('site')
    await world.plug()
    world.pro.setQuiet(true)
    // What they chose before, for recalling to have something beside a question.
    await settled((await asks()).topic)
  }, 240_000)
  afterAll(async () => { await world?.close(); await own?.close() })
  const failure = () => onTestFailed(() => { console.log(`---- decisions\n${world.decisions().map((d) => JSON.stringify({ topic: d.topic, pick: d.pick, by: d.by, how: d.how, sure: (d as Its).sure, recalled: (d as Its).recalled })).join('\n')}\n---- why\n${world.why(12)}\n---- log\n${world.log.split('\n').filter((line) => /\[chief\]/.test(line)).slice(-20).join('\n')}`) })
  /** The agent asks: how long until it waits on the Pro, and which decision it is. */
  const asks = async (): Promise<{ topic: string; ms: number; at: number }> => {
    const topic = `Card ${++cards}`, says = `${topic} is ready.`
    story.brings.push({ when: says, open: { kind: 'ship', topic, question: `Print ${topic}?`, options: OPTIONS, pick: LOOKS, spoken: `${says} Print it?` } })
    const at = Date.now()
    await world.says(site, `${says} Should I print it?`)
    await until(`${topic} to wait`, () => world.pro.rows.some((row) => row.topic === topic) || null, 30_000, 10)
    return { topic, ms: Date.now() - at, at }
  }
  type Its = ReturnType<ChiefWorld['decisions']>[number] & { sure?: number; recalled?: number; beside?: number; proposed?: number }
  const its = (topic: string): Its => world.decisions().find((d) => d.topic === topic)!
  const picked = (topic: string, pick: number, ms = 15_000) => until(`${topic} to be picked, not ${its(topic).pick}`, () => its(topic).pick === pick || null, ms, 20)
  const say = async (words: string): Promise<{ text: string; ms: number }> => {
    const since = world.pro.heard.length, at = Date.now()
    world.tell(words)
    const { text, began } = await world.pro.says(since, 20_000)
    return { text, ms: began - at }
  }
  /** They answer it at the keyboard, and it is off the Pro: within a minute, where they had just heard it (brain/waits.ts). */
  const settled = async (topic: string): Promise<void> => {
    world.pro.hangUp()
    story.settles.push({ when: `${topic} can wait`, is: 'answered', option: 1 })
    world.desk.window.send('message', { agentId: site, content: `Not yet, ${topic} can wait` })
    await until(`${topic} to be settled`, () => world.pro.rows.every((row) => row.topic !== topic) || null, 90_000, 50)
  }
  /** What Chief sent it: never the words of the keyboard. */
  const sent = () => world.allGiven(site).filter((text) => !/can wait$/.test(text))
  /** As it is with none, at its slowest of three: what each of the others is held to. */
  const usual = { waits: 0, answers: 0 }

  it('is asked for at the relay, and where that has none all is as it was', async () => {
    failure()
    for (let n = 0; n < 3; n++) {
      const { topic, ms } = await asks(), told = await say('What waits?')
      // Chief thinks of nothing else while they talk with it.
      world.pro.hangUp()
      await picked(topic, RECALLING)
      expect(its(topic).by).not.toBe('own')
      expect(its(topic).beside).toBeGreaterThan(0)
      expect(its(topic)).not.toHaveProperty('recalled')
      usual.waits = Math.max(usual.waits, ms)
      usual.answers = Math.max(usual.answers, told.ms)
      await settled(topic)
    }
    expect(own.asked).toEqual([])
    expect(sent()).toEqual([])
  })

  it('picks, with how sure it is and what recalling would take, and nobody hears of that who does not ask', async () => {
    failure()
    file({ url: own.url })
    const { topic, ms } = await asks()
    await until('its pick to be written down, and recalling\'s beside it', () => its(topic).recalled !== undefined || null, 15_000, 20)
    expect(its(topic)).toMatchObject({ pick: OWN, by: 'own', recalled: RECALLING, proposed: 0 })
    expect(its(topic).sure).toBeGreaterThan(0.8)
    expect(its(topic).how).toBeUndefined()
    // Once for each order of the options, in the words that it learned from, with its own key and no other.
    expect(own.asked).toHaveLength(OPTIONS.length)
    expect(new Set(own.asked.map(({ text }) => /^A\. (.*)$/m.exec(text)![1]))).toEqual(new Set(OPTIONS))
    for (const { key, text } of own.asked) {
      expect(key).toBe(`Bearer ${ownKey(world)}`)
      expect(text).toContain(`The agent itself proposes: ${OPTIONS[0]}`)
      expect(text).not.toContain('What they chose before')
    }
    // At the relay it opens the way to that server, and is in nothing else that goes there.
    expect(world.relay.sent.filter((one) => !/^\w+ \/own\//.test(one)).join('\n')).not.toContain(ownKey(world))
    await sleep(2_000)
    expect(world.pro.heard.map(({ text }) => text).join(' ')).not.toMatch(/matte|I'd/i)
    // They have it before them first: a tap on it, and its question.
    const since = world.pro.heard.length
    world.pro.pick(world.pro.rows.find((row) => row.topic === topic)!.id)
    await world.pro.says(since, 20_000)
    // Asked, it says which, and makes up no reason.
    const view = await say('What would you do?')
    expect(view.text).toMatch(/not yet|wait/i)
    const why = await say('Why?')
    expect(why.text).not.toMatch(/did not get that|undefined|null|matte/i)
    console.log(`waits after ${ms} ms, with none ${usual.waits} · “What would you do?” “${view.text}” · “Why?” “${why.text}”`)
    expect(sent(), 'sent by a pick').toEqual([])
    // What goes is what they were told, once they say so.
    let did = await say('Okay, do that.')
    // "Not yet" is no doing: it may be said back once, and nothing went until then.
    if (/not yet\?$/i.test(did.text)) {
      expect(sent()).toEqual([])
      did = await say('Yes.')
    }
    expect(did.text).toMatch(SAYS_SENT)
    await until('their word to be there', () => sent().length > 0 || null, 20_000, 50)
    expect(sent()).toHaveLength(1)
    expect(sent()[0]).toContain(OPTIONS[OWN])
  })

  it('changes nothing of what they were told when its pick comes a moment after that', async () => {
    failure()
    const before = sent().length
    file({ url: own.url })
    own.ms = 4_000
    const { topic } = await asks(), since = world.pro.heard.length
    world.pro.pick(world.pro.rows.find((row) => row.topic === topic)!.id)
    await world.pro.says(since, 20_000)
    const view = await say('What would you do?')
    // It had come by then: that is another story.
    const isEarly = its(topic).by !== 'own'
    await until('its pick to be written down', () => its(topic).by === 'own' || null, 15_000, 20)
    const did = await say('Okay, do that.')
    console.log(`their own model's pick ${isEarly ? 'after' : 'before'} the view · “${view.text}” · “Okay, do that.” “${did.text}”`)
    expect(isEarly, 'the pick came after they were told').toBe(true)
    await until('their word to be there, or a question', () => sent().length > before || !SAYS_SENT.test(did.text) || null, 20_000, 50)
    const told = OPTIONS.findIndex((_, option) => [/print it(?! on)|print (?:it|that|card)/i, /not yet|wait/i, /matte/i][option]!.test(view.text))
    for (const text of sent().slice(before)) expect(text, `told “${view.text}”`).toContain(OPTIONS[told])
    own.ms = 0
    if (world.pro.rows.some((row) => row.topic === topic)) await settled(topic)
    world.pro.hangUp()
  })

  it.each(['dead', 'slow', 401, 409, 503, 'no letter', 'no sense', 'cut off', 'a file that is not right'] as const)('leaves recalling\'s pick, and holds nobody up, when it is %s', async (is) => {
    failure()
    const went = sent().length
    const names = (): void => file({ url: is === 'dead' ? 'http://127.0.0.1:9' : is === 'a file that is not right' ? 'http://example.com' : own.url })
    names()
    if (is !== 'dead' && is !== 'a file that is not right') own.is = is
    // What holds them up does it each time. What came of a computer that was busy just then does not.
    const late: string[] = []
    for (let tries = 0; tries < 3; tries++) {
      const before = own.asked.length, { topic, ms, at } = await asks()
      // While it is asked still.
      const told = await say('What waits?')
      expect(told.text).toContain(topic)
      world.pro.hangUp()
      await picked(topic, RECALLING)
      const pickedMs = Date.now() - at
      expect(its(topic).by).not.toBe('own')
      expect(its(topic).beside).toBeGreaterThan(0)
      // Its answer may come after all.
      if (is === 'slow') await sleep(3_000)
      expect(its(topic)).toMatchObject({ pick: RECALLING })
      expect(own.asked.length - before).toBe(is === 'dead' || is === 'a file that is not right' ? 0 : OPTIONS.length)
      console.log(`${is}: waits after ${ms} ms, answered after ${told.ms}, picked after ${pickedMs}; with none it waits after ${usual.waits} and is answered after ${usual.answers} at most`)
      await settled(topic)
      if (ms - usual.waits < 1_000 && told.ms - usual.answers < 1_000) { late.length = 0; break }
      late.push(`waits after ${ms} ms, answered after ${told.ms}`)
      // How long it takes with none just now: the computer may be busier than it was as that was measured.
      file()
      const none = await asks(), without = await say('What waits?')
      world.pro.hangUp()
      await picked(none.topic, RECALLING)
      usual.waits = Math.max(usual.waits, none.ms)
      usual.answers = Math.max(usual.answers, without.ms)
      await settled(none.topic)
      names()
    }
    expect(late, `with none it waits after ${usual.waits} and is answered after ${usual.answers}`).toEqual([])
    expect(sent(), 'sent by a pick').toHaveLength(went)
    expect(world.log).not.toContain(ownKey(world))
    own.is = 'good'
  }, 400_000)

  it('has broken no word of the contract, and its key is in no file of Chief\'s but the one that their computers share', () => {
    expect(world.pro.broken).toEqual([])
    expect(world.files().filter(({ text }) => text.includes(ownKey(world))).map(({ path }) => path)).toEqual([expect.stringMatching(/settings\.jsonl$/)])
  })
})
