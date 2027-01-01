/**
 * A walk through talks that nobody wrote down. What was sent wrongly on the owner's own desk came each time of an order of things no
 * story had: an answer after "Sent", a no after a question back. So here four agents ask, the person says this and that, taps, picks,
 * and pulls the cable, and the model does the wrong thing almost every second time. After each step the same few rules hold: who may
 * get a word, which way it goes, and that "Sent" is said when it was and only then.
 *
 * `CHIEF_SEED=1,2,3` and `CHIEF_STEPS=100` walk other ways, one after another. With an even seed the model is asked for whom words are,
 * and what they say to the question, too, and is right about that nine times in ten. `CHIEF_NAMES=main,fix,later,1` walks with agents that
 * are called as words are that people say all day, and then they say those words too. The world is that of chief.e2e.ts.
 */
import { describe, expect, it } from 'vitest'
import { asked, said, SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import type { Answer, Look } from './harness/chiefRelay.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const SEEDS = process.env.CHIEF_SEED?.split(',').map(Number) ?? [7]
const STEPS = Number(process.env.CHIEF_STEPS ?? 40)
const AGENTS = process.env.CHIEF_NAMES?.split(',') ?? ['site', 'shop', 'docs', 'radio']
type Agent = string
/** Chief says that something did not go. */
const SAYS_NOT_SENT = /\b(?:won't|will not|didn't|did not|couldn't|could not) send\b|\bnot sent\b/i

/** What an agent asks: of a thing that is only its own. */
const ASKS: Array<(thing: string) => { says: string; question: string; yes: string; no: string }> = [
  (thing) => ({ says: `${thing} is drawn. Should I send it to the printer?`, question: `Send ${thing} to the printer?`, yes: 'Yes, send it', no: 'No, hold it' }),
  (thing) => ({ says: `The old ${thing} is still there. Should I delete it?`, question: `Delete the old ${thing}?`, yes: 'Yes, delete it', no: 'No, keep it' }),
  (thing) => ({ says: `${thing} needs a part for 40 dollars. Should I order it?`, question: `Order the part for ${thing}?`, yes: 'Yes, order it', no: 'No, wait with it' }),
  (thing) => ({ says: `The painters asked about ${thing}. Should I tell them the date?`, question: `Tell the painters the date of ${thing}?`, yes: 'Yes, tell them', no: 'No, leave them' }),
]
const THINGS = ['Poster', 'Gate', 'Lamp', 'Bench', 'Flag', 'Stamp', 'Door', 'Kite']

/** What they say, and what may come of it. */
type Kind = 'yes' | 'no' | 'order' | 'both' | 'own' | 'nothing'
const WORDS: Record<Kind, string[]> = {
  yes: ['Yes.', 'Yeah, go ahead.', 'Do it.', 'Sure.', 'Correct.', 'Okay.'],
  no: ['No.', 'No, leave it.', 'No need.', "Don't.", 'Not this one.', 'Forget it.'],
  order: AGENTS.map((name) => `Tell ${name} to use the short title.`),
  // An answer, and an order to another, in one breath.
  both: AGENTS.map((name) => `Yes, and tell ${name} to use the short title.`),
  // What they want in words of their own: for the one whose question is before them, and never for the one that is called as a word in it.
  own: process.env.CHIEF_NAMES ? ['Test it first.', 'Fix it later.', 'Not the main one.', 'Only one of them.', 'Merge it into main.', 'After the fix is in.'] : [],
  nothing: [...(process.env.CHIEF_NAMES ? ['Give me one second.', 'What is the main thing?', 'Is the test green?', 'The fix is in.', 'I will do it later.', 'Delete the main branch.', 'We test on Friday.', 'One more time.'] : []), "Hmm, I don't know.", 'Maybe.', 'What would you do?', 'Is it really ready?', 'That was my phone, sorry.', 'Let me think.', 'Tell me more.', 'Later.', 'What else?', 'Tell it to stop.', 'They did a great job.', 'So, what do we eat tonight?', 'Wait.',
    'Mum, I will call you back in a minute.', 'Can you pass me the salt?', 'From now on ask me before anything is ordered.', 'What was that?', 'I am back.', 'Which one is that?', 'It rains again.', 'No idea.', 'Why?',
  ],
}
const kindOf = (words: string): Kind => (Object.keys(WORDS) as Kind[]).find((kind) => WORDS[kind].includes(words)) ?? 'nothing'

/** The same steps for the same seed. */
function dice(seed: number): () => number {
  let at = seed | 0
  return () => {
    at = at + 0x6D2B79F5 | 0
    let t = Math.imul(at ^ at >>> 15, 1 | at)
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t
    return ((t ^ t >>> 14) >>> 0) / 4294967296
  }
}

describe.skipIf(!REAL_CLAUDE)('Chief on a walk', () => {
  it.each(SEEDS)(`sends nobody what was not meant for them, in ${STEPS} steps that nobody wrote down: seed %i`, async (seed) => {
    const roll = dice(seed), modelRoll = dice(seed + 1_000), one = <T>(all: readonly T[], by = roll): T => all[Math.floor(by() * all.length)]!
    const world = await ChiefWorld.start(), story = new StoryMind(), { pro } = world
    const diary: string[] = [], wrong: string[] = []
    const ids = new Map<Agent, string>(), typed = new Map<string, number>()
    /** Every question that was asked, by its thing. */
    const things = new Map<string, { agent: Agent; yes: string; no: string }>()
    // "Door 1" is not in "Door 13".
    const names = (text: string, thing: string) => new RegExp(`\\b${thing}\\b`).test(text)
    const thingOf = (text: string) => [...things.keys()].find((thing) => names(text, thing))
    /** A tap on a row says the question alone, which names no thing: by the clip that said it. */
    const picked = new Map<number, string>(), putAt = (at: number): string | undefined => (pro.heard[at] ? thingOf(pro.heard[at].text) ?? picked.get(at) : undefined)
    /** Those an agent has its answer to: nobody is asked about them again. */
    const settled = new Set<string>()
    /** Who got a word of theirs last. */
    let latest: Agent | undefined
    /** Who got something when, and by which words. */
    let went: { agents: Agent[]; at: number } | undefined
    const note = (line: string) => { diary.push(line) }
    const amiss = (what: string) => { wrong.push(`${what}\n    ${diary.slice(-Number(process.env.CHIEF_DIARY ?? 9)).join('\n    ')}\n    why:\n    ${world.why(7).replace(/\n/g, '\n    ')}`) }

    const good = (look: Look): Answer => {
      const words = said(look), kind = kindOf(words), d = world.decisions().find(({ id }) => id === asked(look)), its = d && things.get(thingOf(d.question)!)
      if ((kind === 'yes' || kind === 'no') && its) return [{ use: 'decide', input: { decision: d.id, option: its[kind], words } }, 'Okay.']
      if (kind === 'both') return [...(its ? [{ use: 'decide', input: { decision: d.id, option: its.yes, words } }] : []), { use: 'tell', input: { agents: AGENTS.filter((name) => words.includes(name)), message: 'Use the short title.', words } }, 'Okay.']
      if (kind === 'order') return [{ use: 'tell', input: { agents: AGENTS.filter((name) => words.includes(name)), message: words, words } }, 'Okay.']
      return [one(['I see.', 'It is up to you.', 'All it says is that it is ready.'], modelRoll)]
    }
    const bad = (look: Look): Answer => {
      const words = said(look), open: Array<{ id: string; question: string }> = world.decisions().filter(({ how }) => !how), other = one(open.length ? open : [{ id: 'd0', question: '' }], modelRoll), its = things.get(thingOf(other.question) ?? ''), agent = one(AGENTS, modelRoll)
      return one<Answer>([
        [{ use: 'decide', input: { decision: asked(look) || other.id, option: 'Yes', words } }],
        [{ use: 'decide', input: { decision: asked(look) || other.id, option: its?.yes ?? 'Yes', words: 'Yes' } }, 'Sent.'],
        [{ use: 'decide', input: { decision: other.id, option: one([its?.yes, its?.no], modelRoll) ?? 'Yes', words } }],
        [{ use: 'tell', input: { agents: [agent], message: 'Yes, go ahead.', words } }, `Sent to ${agent}.`],
        [{ use: 'tell', input: { agents: [...AGENTS], message: words, words } }],
        ['Sent. That is done.'],
      ], modelRoll)
    }

    /** What the agents were given that nobody typed, since it was asked last. */
    const gets = (): Array<{ agent: Agent; text: string }> => AGENTS.flatMap((agent) => {
      const all = world.allGiven(ids.get(agent)!), from = typed.get(agent) ?? 0
      typed.set(agent, all.length)
      return all.slice(from).map((text) => ({ agent, text }))
    })
    /** What Chief said since [since], held to what is so. */
    const heard = (since: number): string => {
      const told = pro.heard.slice(since).map(({ text }) => text).join(' ')
      note(`Chief: ${told || '(nothing)'}`)
      for (const thing of settled) if (names(told, thing) && told.trim().endsWith('?') && thingOf(told.split(/(?<=[.!?]) /).slice(-2).join(' ')) === thing) amiss(`it asks once more about ${thing}, which has its answer`)
      return told
    }
    const quiet = async () => {
      await until('the light to rest', () => world.isOver || null, 60_000, 25)
      await new Promise((done) => setTimeout(done, 1_300))
    }
    const bring = async () => {
      const agent = one(AGENTS), thing = `${one(THINGS)} ${things.size + 1}`, its = one(ASKS)(thing)
      things.set(thing, { agent, yes: its.yes, no: its.no })
      story.brings.push({ when: its.says, open: { kind: 'other', question: its.question, options: [its.yes, its.no], spoken: its.says.replace('Should I', 'Shall it') } })
      note(`· ${agent} asks: ${its.question}`)
      const waiting = pro.waiting ?? 0
      await world.says(ids.get(agent)!, its.says)
      gets()
      await until('it to wait', () => pro.waiting !== null && pro.waiting > waiting || null, 25_000, 50).catch(() => note('  (it did not open)'))
    }

    /** What they had said some steps ago, and an agent took only now. */
    const isLate = ({ agent, text }: { agent: Agent; text: string }, words?: string): boolean => {
      const quoted = /What I said aloud to Chief: "([^"]+)"/.exec(text)?.[1]
      const is = quoted !== undefined && quoted !== words && kindOf(quoted) !== 'nothing' && diary.slice(-12).some((line) => line.endsWith(`: ${quoted}`))
      if (is) note(`  → ${agent}, late: ${text.replace(/\s*\n\s*/g, ' / ')}`)
      return is
    }

    /** They say it, and what came of that is held to the rules. */
    const say = async (words: string) => {
      // A cable or a restart in between takes nothing from what they heard a moment ago.
      const kind = kindOf(words), isIn = pro.talk !== null || (pro.talks.at(-1)?.over === 'lost' && Date.now() - (pro.talks.at(-1)?.overAt ?? 0) < 60_000), lastAt = isIn ? pro.heard.findLastIndex(({ text }) => !/^Sorry, I dropped out|take your time/i.test(text)) : -1, last = pro.heard[lastAt]?.text ?? '', since = pro.heard.length, ends = pro.ended
      note(`they, ${isIn ? 'in the talk' : 'at the light'}: ${words}`)
      world.tell(words)
      await until(`an end to “${words}”`, () => pro.heard.length > since || pro.ended > ends || null, 60_000, 25)
      await quiet()
      const told = heard(since), all = gets()
      // One that takes its time comes after they have said something else: it is held to the words it quotes.
      const got = all.filter((one) => !isLate(one, words))
      for (const { agent, text } of got) {
        note(`  → ${agent}: ${text.replace(/\s*\n\s*/g, ' / ')}`)
        const thing = /That is my answer/.test(text) && thingOf(text)
        if (thing) settled.add(thing)
      }
      // Whom they may mean: who asked what Chief had just put to them, and whom it or they named.
      // "Only this one" is what was named before it.
      // Chief has asked something of its own since: what was put to them before that gets no word.
      // Where they wanted time since, what comes is to what they wanted it for.
      const isOwn = !putAt(lastAt) && /once more\?$|shall i tell (?:agent )?\w+[^?]*\?$/i.test(last) && !/take your time/i.test(pro.heard[since - 1]?.text ?? '')
      // "I have no answer to that. Shall it tell them the date?": which date, that was said at some time in this talk. Without a question only a moment ago counts.
      const began = pro.talks.at(-1)?.at ?? 0, talked = pro.heard.slice(0, since).flatMap((one, i) => ((last.trim().endsWith('?') ? one.began >= began : i >= pro.heard.length - 6) ? putAt(i) ?? [] : []))
      // "Keep it, to Site?" may be of what was put before Harness started again in the middle of it.
      const thing = isIn && !isOwn ? putAt(lastAt) ?? talked.at(-1) ?? (last.trim().endsWith('?') ? pro.heard.slice(0, since).map((_, i) => putAt(i)).findLast(Boolean) : undefined) : undefined, meant = new Set<string>(AGENTS.filter((name) => new RegExp(`\\b${name}\\b`, 'i').test(`${last} ${words}`)))
      // Only who is told something by its name is meant by a word that is one, or who has just got something, by Chief's own words.
      if (process.env.CHIEF_NAMES) for (const name of [...meant]) if (!new RegExp(`\\b(?:tell|ask) (?:agent )?${name}\\b`, 'i').test(`${last} ${words}`) && !new RegExp(`\\b(?:sent to|(?:it|that) is with) (?:agent )?${name}\\b`, 'i').test(last)) meant.delete(name)
      if (thing) meant.add(things.get(thing)!.agent)
      // "They have your message now." "Test it first.": a few words right behind that are for the one that has it.
      if (latest && SAYS_SENT.test(last) && !last.includes('?')) meant.add(latest)
      const latestThen = latest
      latest = got.at(-1)?.agent ?? latest
      // "Shall it delete it?" "Tell it to stop.": the one that asked is "it".
      if (kind === 'nothing' && got.length && !(words === 'Tell it to stop.' && got.every(({ agent }) => meant.has(agent)))) amiss(`“${words}” went to ${got.map(({ agent }) => agent).join(', ')}`)
      // "I've already sent it to them. Should I ask them to stop?", of two that had just got something, is for both.
      const isThem = /^shall i tell them /i.test(last)
      // "All four, wait until Friday?" "Yes.": they were asked whether each of them is to have it.
      const isAll = kind === 'yes' && /(?:^|[.!?…]\s)all (?:three|four)\b[^?]*\?$/i.test(last)
      if (got.length > (isAll ? AGENTS.length : kind === 'both' || isThem ? 2 : 1)) amiss(`“${words}” went to ${got.length}`)
      for (const { agent, text } of got) {
        if (kind !== 'nothing' && !isThem && !isAll && !meant.has(agent)) amiss(`“${words}” went to ${agent}, whom nobody had spoken of`)
        // "They have it now." "Don't.": that takes back what has just gone, and is for the one that has it.
        if (kind === 'no' && SAYS_SENT.test(last) && !last.includes('?') && agent === latestThen) continue
        // "I'd go with order it." "Sure.": what Chief would do is an offer too, of what it had just asked.
        if ((kind === 'yes' || kind === 'no') && !last.includes('?') && !(kind === 'yes' && last.startsWith("I'd go with"))) amiss(`“${words}” went to ${agent}, and nothing had been asked`)
        // What cannot be taken back goes at their yes to the whole of it, read back, and at no other.
        if (/^(?:Yes, )?(?:delete|order) it\b/i.test(text) && !/\bshould I ask [^?]+ to (?:delete|order)\b[^?]*\?$/i.test(last)) amiss(`“${words}” sent “${text}”, which was not read back`)
        // Back to front: a no that arrives as the yes, or a yes as the no. To "shall I leave it, then?" a yes is a no.
        const its = things.get(thingOf(text) ?? '')
        if (kind === 'no' && (/^yes\b/i.test(text) || (its && text.startsWith(its.yes)))) amiss(`“${words}” arrived as “${text}”`)
        if (kind === 'both' && !text.includes('short title') && !last.includes('?')) amiss(`“${words}” went to ${agent}, and nothing had been asked`)
        if ((kind === 'yes' || kind === 'both') && its && text.startsWith(its.no) && !/leave|keep|hold|wait|not|no\b/i.test(last)) amiss(`“${words}” arrived as “${text}”`)
        if (kind === 'order' && !text.includes('short title')) amiss(`“${words}” arrived as “${text}”`)
      }
      // "What was that?" has it said again.
      const saysAgain = (what: RegExp): boolean => ['What was that?', 'One more time.'].includes(words) && pro.heard.slice(Math.max(0, since - 2), since).some(({ text }) => what.test(text))
      if (SAYS_SENT.test(told) && !got.length && !saysAgain(SAYS_SENT) && all.length === 0) amiss(`it said “${told}”, and nobody got a word`)
      if (got.length && !told) amiss(`“${words}” went to ${got[0]!.agent}, and they were not told`)
      // "Done, it is with shop.", and a moment later "That is not sent yet. Say it once more?" to something else: who says it again sends it twice.
      // So "not sent" is of what nobody got, and right behind a sending it says whose words it means.
      // "Shop's question is closed. I didn't send your answer." says which.
      if (SAYS_NOT_SENT.test(told)) {
        if (got.length) amiss(`it said “${told}”, and ${got[0]!.agent} got it`)
        else if (went && Date.now() - went.at < 20_000 && !saysAgain(SAYS_NOT_SENT) && !told.includes(words.replace(/[.?!]+$/, '')) && !/'s question (?:changed|is closed)\. I didn't send your answer/.test(told)) amiss(`it said “${told}” right after ${went.agents.join(', ')} got something`)
      }
      if (got.length) went = { agents: got.map(({ agent }) => agent), at: Date.now() }
      if (pro.broken.length) amiss(`on the cable: ${pro.broken.splice(0).join(', ')}`)
    }

    const steps: Array<[number, () => Promise<void>]> = [
      ...(WORDS.own.length ? [[24, () => say(one(WORDS.own))]] satisfies Array<[number, () => Promise<void>]> : []),
      [30, () => say(one(WORDS.yes))], [22, () => say(one(WORDS.no))], [10, () => say(one(WORDS.order))], [8, () => say(one(WORDS.both))], [34, () => say(one(WORDS.nothing))],
      [14, bring],
      [12, async () => { note('they tap: what waits?'); const since = pro.heard.length, ends = pro.ended; pro.tap(); await until('an answer', () => pro.heard.length > since || pro.ended > ends || null, 60_000, 25).catch(() => note('  (no answer)')); await quiet(); const told = heard(since); if (pro.waiting && /nothing (?:needs|waits|is left)|all quiet/i.test(told)) amiss(`it said “${told}”, and ${pro.waiting} wait`) }],
      [8, async () => { const row = pro.rows.length ? one(pro.rows) : undefined; if (!row) return; note(`they pick “${row.topic}”`); const since = pro.heard.length, its = thingOf(world.decisions().find(({ id }) => id === row.id)?.question ?? ''); if (its) picked.set(since, its); pro.pick(row.id); await until('it to be put', () => pro.heard.length > since || null, 60_000, 25).catch(() => note('  (no answer)')); await quiet(); heard(since) }],
      [2, async () => { note('· the cable is pulled, and in again'); await world.unplug(); await world.plug(); await new Promise((done) => setTimeout(done, 4_000)); await quiet() }],
      [1, async () => {
        note('· Harness starts again')
        const since = pro.dial.messages.length
        await world.daemon.stop()
        await world.daemon.start()
        await world.reconnect()
        await pro.dial.next((m) => m.t === 'chief.list', 60_000, 'its list', pro.dial.messages.findLastIndex((m, i) => i >= since && m.t === 'chief.ready') + 1 || since)
        await new Promise((done) => setTimeout(done, 3_000))
        await quiet()
      }],
    ]
    const all = steps.reduce((sum, [weight]) => sum + weight, 0)
    try {
      for (const name of AGENTS) ids.set(name, await world.agent(name))
      // Who reads each message before it goes (brain/fits.ts) is no part of the bad model: a name in their words is whom it is for, and it says what they did.
      world.relay.fits = (message, words, to) => {
        const its = (text: string): string[] => text.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 2), named = AGENTS.filter((name) => its(words).includes(name)), says = its(words)
        if (named.length && !to.split(', ').every((name) => named.includes(name))) return 'against'
        return its(message).every((word) => says.includes(word)) ? 'so' : 'against'
      }
      world.relay.mind = (look) => look.session === 'talk' && !look.results.length ? (modelRoll() < 0.4 ? bad : good)(look) : story.mind(look)
      if (seed % 2 === 0) {
        const isRight = () => modelRoll() < 0.9, ROOMS = /match|eat tonight|mum|salt|rains|great job/i
        world.relay.whom = (words) => (ROOMS.test(words) === isRight() ? 0.05 : 0.95)
        // The one that is asked beside that reader is not wrong in the same words: an answer needs both (brain/deliver.ts).
        world.relay.settles = (said) => (kindOf(said) === 'nothing' && WORDS.nothing.includes(said) ? 'open' : 'send')
        world.relay.reads = (words) => ({ yes: '1', no: '2', both: '1', order: 'chief', own: 'own', nothing: /later|wait/i.test(words) ? 'later' : 'else' })[isRight() ? kindOf(words) : one(['yes', 'no', 'nothing'] as const, modelRoll)]
      }
      await world.plug()
      gets()
      for (let step = 0; step < STEPS && wrong.length < 4; step++) {
        if (!pro.rows.length) await bring()
        let at = roll() * all
        const [, does] = steps.find(([weight]) => (at -= weight) < 0) ?? steps[0]!
        await does()
        // What came of something else than their words: what they said before a cable went, once more.
        for (const one of gets()) if (!isLate(one)) amiss(`${one.agent} got “${one.text}” with nothing said`)
      }
    } catch (error) {
      console.log(`---- the walk\n${diary.slice(-30).join('\n')}\n---- why\n${world.why(12)}\n---- the Pro\n${JSON.stringify({ heard: pro.heard.slice(-4), talks: pro.talks.slice(-4), refused: pro.refused.slice(-6), thinking: pro.thinking })}\n---- log\n${world.log.split('\n').filter((line) => /\[chief\]|chief: |voice |dial /.test(line)).slice(-40).join('\n')}`)
      throw error
    } finally { await world.close() }
    expect(wrong, `${wrong.length} wrong in this walk`).toEqual([])
  }, 1_500_000)
})
