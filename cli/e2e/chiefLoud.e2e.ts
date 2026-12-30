/**
 * Where others speak too Chief asks once what they meant, and then lets them lead (brain/talk/byModel.ts). That takes nothing from them: what they want done and
 * say in a way of their own is offered as ever, whether the microphone was shut with a tap or not. And at home nothing of it happens: there a talk goes on
 * however often it has to ask. The model does what a good one does. The world of chief.e2e.ts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFailed } from 'vitest'
import { said, SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
const AGENTS = ['docs', 'site'] as const
/** What people at the next desk say to each other. */
const OTHERS = ['Did you see the match last night?', 'I will get us some coffee.', 'Anna, your lunch is here.', 'He said the train was late again.']
/** What they want done, and say as a thing that is so: no word of it is an order. */
const WANTED: Array<[string, string]> = [
  ['Docs needs the new logo by Friday.', 'docs'], ['The site still has the old price.', 'site'], ['That button on the site is too small.', 'site'], ['It would be good if docs had the numbers too.', 'docs'], ['The front page looks too dark.', 'site'], ['Trang site tối quá.', 'site'],
]
/** With people about, what would go is read back, to be tapped for. */
const TO_TAP = /(?:To send it, tap once|Muốn gửi thì chạm một lần)\.$/u
/** The owner, 2026-12-30: "the rule is NEVER use UI. always use voice like talking to a person, not using a device." */
const DEVICE = /\b(?:tap|press|swipe|touch|hold|button|screen|key)\b/i
const UNCLEAR = ['The other thing we had.', 'Like the last time.', 'Some more of that as well.']

describe.skipIf(!REAL_CLAUDE)('Where it is loud', () => {
  const story = new StoryMind(), ids = new Map<string, string>()
  let world: ChiefWorld, offered: { to: string; words: string } | undefined
  beforeAll(async () => {
    world = await ChiefWorld.start({ clock: true })
    world.relay.mind = story.mind
    for (const [i, id] of (await Promise.all(AGENTS.map((name) => world.agent(name)))).entries()) ids.set(AGENTS[i]!, id)
    await world.plug()
    world.pro.setQuiet(true)
    world.relay.whom = (heard) => (OTHERS.includes(heard) ? 0.02 : 0.97)
    // What it can make nothing of it asks about, and what they want done it offers to pass on.
    story.hears.push({ when: /./, answer: (look) => { const words = said(look), to = WANTED.find(([one]) => one === words)?.[1]; 
      // It says what it would pass on: a yes to "shall I tell docs about that" sends nothing, as nobody has heard what.
      if (to) { offered = { to, words }; return [`Shall I tell ${to}: ${words.replace(/\.$/, '')}?`] }
      const [, agent, first, rest] = /^Tell (docs|site) to (.)(.*)$/.exec(words) ?? []
      if (agent) return [{ use: 'tell', input: { agents: [agent], message: `${first!.toUpperCase()}${rest}`, words } }, 'All right.']
      if (/^Tell the one /.test(words)) return ['Docs, or site?']
      if (words === 'Docs.') return [{ use: 'tell', input: { agents: ['docs'], message: 'Wait until Friday.', words } }, 'All right.']
      // Their yes to what it has just offered.
      if (offered && /^yes/i.test(words)) { const { to: agent, words: message } = offered; offered = undefined; return [{ use: 'tell', input: { agents: [agent], message, words } }, 'All right.'] }
      offered = undefined
      return ['Which one do you mean?']
    } })
  }, 200_000)
  afterAll(async () => { await world?.close() })
  const failure = () => onTestFailed(() => { console.log(`---- heard\n${world.pro.heard.slice(-8).map(({ text }) => text).join('\n')}\n---- talks\n${world.pro.talks.slice(-4).map((one) => JSON.stringify(one)).join('\n')}\n---- frames\n${world.pro.dial.messages.filter(({ t }) => /^(?:chief|voice|welcome)/.test(t ?? '')).slice(-24).map((one) => JSON.stringify(one).slice(0, 160)).join('\n')}\n---- why\n${world.why(9)}`) })
  const listens = async (): Promise<void> => { const { pro } = world; if (!pro.isListening) pro.touch(); await until('it to listen', () => pro.isListening || null, 10_000, 20) }
  /** They say it, [isShut]: and tap the light, as many do. What they hear. */
  const says = async (words: string, isShut = false, gain = 1): Promise<string> => {
    await listens()
    const { pro } = world, since = pro.heard.length, ends = pro.ended
    if (isShut) { world.backend.speech = words; pro.press(false, 1); await sleep(250); pro.touch() } else world.tell(words, pro, gain)
    await until(`an end to “${words}”`, () => (pro.thinking === null && !pro.speaking && (pro.heard.length > since || pro.ended > ends)) || null, 12_000, 20).catch(() => {})
    await sleep(900)
    return pro.heard.slice(since).map(({ text }) => text).join(' | ')
  }
  /** They tap for what was read back, once its talk is over (chief.md 20: from half a second to 8 s after its last word). What they hear, where it [says] something. */
  const taps = async (says = true): Promise<string> => {
    const { pro } = world
    if (says) await until('the talk to end with the read-back', () => pro.talk === null || null, 5_000, 20)
    else pro.hangUp()
    await sleep(700)
    const since = pro.heard.length
    pro.touch()
    if (says) await until('an answer to the tap', () => (pro.heard.length > since && pro.thinking === null && !pro.speaking) || null, 12_000, 20).catch(() => {})
    await sleep(900)
    return pro.heard.slice(since).map(({ text }) => text).join(' | ')
  }
  /** Others are heard in the microphone, one after the other. */
  const isLoud = async (): Promise<void> => { for (const one of OTHERS) await says(one, false, 0.35); world.pro.hangUp(); await sleep(600) }
  const given = (): number => AGENTS.reduce((sum, name) => sum + world.allGiven(ids.get(name)!).length, 0)
  /** Eleven minutes on nobody else was heard "lately". */
  const isQuiet = async (): Promise<void> => { world.pro.hangUp(); world.later(20 * 60_000); await sleep(4_000); await until('Chief to be there', () => world.pro.dial.messages.findLast((m) => m.t === 'chief.ready' || m.t === 'chief.gone')?.t === 'chief.ready' || null, 30_000, 50); await world.quiets() }
  beforeEach(async () => { world.pro.hangUp(); await sleep(600) })

  it.each([['said, and the microphone shut with a tap', true], ['said, with a pause behind it', false]] as const)('what they want done is offered in a loud office, and goes with their yes: %s', async (_, isShut) => {
    failure()
    const lost: string[] = []
    for (const [words, to] of WANTED) {
      await isLoud()
      const heard = await says(words, isShut)
      if (!heard.includes(`tell ${to}`)) lost.push(`“${words}”: heard “${heard}”`)
      else {
        const before = given()
        let sent = await says('Yes.')
        // In a room of many the code says back once more itself what would go.
        if (/^Shall I tell /.test(sent)) sent = await says('Yes.')
        if (given() !== before + 1 || !SAYS_SENT.test(sent)) lost.push(`“${words}”, “Yes.”: ${given() - before} sent, heard “${sent}”`)
      }
      world.pro.hangUp()
      await sleep(400)
    }
    expect(lost).toEqual([])
  }, 300_000)

  it.each(['Tell docs to use the blue logo.', 'Tell site to show the new price.'])('with others about an order goes at once, by voice alone: %s', async (words) => {
    failure()
    await isLoud()
    const before = given(), heard = await says(words)
    expect([given() - before, SAYS_SENT.test(heard)], `heard “${heard}”`).toEqual([1, true])
    expect(heard).not.toMatch(DEVICE)
  }, 60_000)
  it.each([['Tell the one with the logo to wait until Friday.', 'Docs.'], ['Docs needs the new logo by Friday.', 'Yes.']])('and where Chief had to ask, one answer that is said sends it: %s %s', async (words, answer) => {
    failure()
    await isLoud()
    const before = given(), asked = await says(words)
    expect([given() - before, asked], 'asked first').toEqual([0, expect.stringMatching(/\?$/)])
    const heard = await says(answer)
    expect([given() - before, SAYS_SENT.test(heard)], `“${asked}” “${answer}” “${heard}”`).toEqual([1, true])
    expect(`${asked} ${heard}`).not.toMatch(DEVICE)
  }, 60_000)

  it('and right after something that nothing could be made of', async () => {
    failure()
    const lost: string[] = []
    for (const [words, to] of WANTED.slice(0, 4)) {
      await isLoud()
      const first = await says(UNCLEAR[0]!), heard = await says(words)
      if (!heard.includes(`tell ${to}`)) lost.push(`“${UNCLEAR[0]}” “${first}” “${words}”: heard “${heard}”`)
      world.pro.hangUp()
      await sleep(400)
    }
    expect(lost).toEqual([])
  }, 300_000)

  it('in a loud office it asks once, then lets them lead; a tap, and it is there again', async () => {
    failure()
    await isLoud()
    expect(await says(UNCLEAR[0]!)).toBe('Which one do you mean?')
    expect(await says(UNCLEAR[1]!)).toMatch(/loud here/i)
    expect(world.pro.talk).toBeNull()
    world.pro.touch()
    expect(await says('Docs needs the new logo by Friday.')).toContain('tell docs')
  }, 120_000)

  it('at home a talk goes on, however often it has to ask', async () => {
    failure()
    await isQuiet()
    for (const words of UNCLEAR) expect(await says(words), words).toBe('Which one do you mean?')
    expect(world.pro.talk).not.toBeNull()
    // One sentence of the television makes no office of it.
    await says(OTHERS[3]!, false, 0.35)
    for (const words of UNCLEAR) expect(await says(words), words).toBe('Which one do you mean?')
  }, 180_000)
})
