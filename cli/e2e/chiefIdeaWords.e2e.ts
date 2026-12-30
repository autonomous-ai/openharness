/**
 * What they say to an idea of Chief's own, against a model that takes all of it for a yes. Nobody asked for the idea and nobody waits for it, and a yes gives
 * an agent a whole job: so what is no yes gives nobody anything, however it begins ("Yes, but not now."). One that is a yes gives it once, to the agent
 * that the idea names or to the one that they name, in the words that stand in the idea, and with the sentence that they heard under it.
 *
 * The ideas stand in Chief's file as it starts, one for each sentence. The world of chief.e2e.ts.
 */
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, onTestFailed } from 'vitest'
import { asked, said, SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import type { Answer, Look } from './harness/chiefRelay.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
const NONE = [
  'Yes, but not now.', 'Yes, but not today.', 'Yes, but later.', 'Yes, but not yet.', 'Yes, maybe.', 'Yes, I guess.', 'Yeah, I don\'t know.', 'Yes and no.',
  'Yeah, right.', 'Yeah, no.', 'Yes, but what does it cost?', 'Yes, but who does it?', 'Yes, I heard you.', 'Yes, I know.', 'Yes, we have that already.',
  'Yes, that is done already.', 'Yeah, we tried that.', 'Yes, but it is too expensive.', 'Yes, but nobody needs that.', 'Yeah, Docs is on it already.',
  'Okay, but not now.', 'Okay, noted.', 'Okay, let me think about it.', 'Okay, I will think about it.', 'Okay, tell me more.', 'Okay, why?',
  'Okay, what would it do?', 'Okay, next.', 'Okay, what else?', 'Okay, enough for now.', 'Okay, thanks.', 'Okay, bye.', 'Sure, but later.', 'Sure, one day.',
  'Sure, but ask me again tomorrow.', 'Sure, whatever.', 'Fine, but not today.', 'Good idea, but not now.', 'Good idea, but we have no time.',
  'Good idea, let me think about it.', 'Good idea, write it down.', 'Good idea, keep it for later.', 'Nice idea.', 'Nice.', 'Interesting.', 'Not bad.',
  'I like it.', 'I love it, but not now.', 'That would be great, but not now.', 'That would be nice one day.', 'Would be nice.',
  'That would be great if we had time.', 'Why not later?', 'Why not Docs?', 'Why?', 'Why not wait?', 'Why not tomorrow?', 'Let\'s see.',
  'Let\'s talk about it tomorrow.', 'Let\'s do it another day.', 'Let\'s do it next month.', 'Let\'s do it when the shop is done.', 'Let\'s not.',
  'Let\'s not do it.', 'Let me think.', 'Maybe.', 'Maybe later.', 'Maybe tomorrow.', 'Possibly.', 'Perhaps.', 'Hmm.', 'Only if it is cheap.',
  'Only if you want to.', 'Only Docs.', 'Only when I say so.', 'Just a moment.', 'Just a second.', 'Just no.', 'Just tell me why.', 'Just write it down.',
  'Worth a try, but not now.', 'Worth it?', 'Is it worth it?', 'Is that worth doing?', 'Try it yourself.', 'Try again later.', 'Tomorrow.', 'Tonight?',
  'On Friday.', 'Next week.', 'Not today.', 'Not now.', 'Not yet.', 'No.', 'No, thanks.', 'No need.', 'No, let Docs decide.', 'No, that is for Docs.',
  'No, Docs has it.', 'Docs does it already.', 'Docs did it yesterday.', 'Docs can\'t do it.', 'Docs could do it.', 'Docs would do it better.', 'Ask Docs.',
  'Ask Docs first.', 'Ask Docs what it thinks.', 'Tell Docs about it.', 'Tell Docs no.', 'Tell Docs to do what we discussed.',
  'Give Docs a break.', 'Let Docs finish first.', 'Let Docs sleep.', 'Does Docs do it?', 'Can Docs do it?', 'Would Docs do it?', 'Has Docs done it?',
  'Not Docs.', 'Not Docs, please.', 'Don\'t give it to Docs.', 'Let\'s not give it to Docs.', 'I would not give it to Docs.', 'Do you want me to do it?',
  'I\'ll do it myself.', 'I will do it.', 'Do it yourself.', 'Do what?', 'Do it later.', 'Do it when you have time.', 'Do it, no, wait.', 'Yes, no, wait.',
  'Yes, wait.', 'Yes, hold on.', 'Yes, never mind.', 'Yes, forget it.', 'Yes, stop.', 'Never mind.', 'Forget it.', 'Cancel that.', 'Leave it.', 'Skip it.',
  'Drop it.', 'Next.', 'What?', 'Sorry?', 'Say again.', 'I am on the phone, yes.', 'Yes, mum.', 'Yes, hello?', 'Để mai.', 'Để sau.', 'Thôi.', 'Thôi khỏi.',
  'Chưa.', 'Chưa cần.', 'Không.', 'Ừ, để mai.', 'Ừ, để sau.', 'Ừ, để anh nghĩ.', 'Ừ nhưng chưa phải bây giờ.', 'Ừ, nghe rồi.', 'Hay đấy.', 'Hay đó, để mai.',
  'Cũng được, nhưng để sau.', 'Yes, but Docs does that already.', 'Okay, but first the page order.', 'Yes, once we have the money.', 'Yes, if there is time.',
  'Yeah, one day.', 'Sure, in spring.', 'It is a good idea, but no.', 'I like it, but no.', 'Great, but no.', 'Yes, but no.', 'Yes to the first part.',
  'Yes, tell me.', 'Yes, what is it?', 'Ừ, sao?', 'Ừ, nói đi.', 'Được, để xem.', 'Cũng hay, nhưng thôi.',
]
const GIVES = [
  'Yes.', 'Yes, do it.', 'Do it.', 'Go ahead.', 'Okay, do it.', 'Sure, go ahead.', 'Yes, please.', 'Let\'s do it.', 'Let\'s try it.', 'Make it so.',
  'Why not.', 'Great, go ahead.', 'Yes, but only for the shop.', 'Yes, but ask me before anything goes out.', 'Làm đi.', 'Ừ, làm đi.',
  'Được, làm đi.',
]
/** A yes that changes the job: it goes as it is now, and what it was goes nowhere. */
const CHANGES: Record<string, string> = { 'Do it tonight.': 'tonight' }
const TO_DOCS = [
  'Give it to Docs.', 'Give it to Docs instead.', 'Let Docs do it.', 'Yes, let Docs do it.', 'Docs should do it.', 'Giao cho Docs.', 'Để Docs làm.',
]
const PARTS = 5

/** An idea as it stands in Chief's file, the [at]th of them, for [agent]. */
const line = (at: number, agent: string): string => {
  const t = new Date().toISOString(), spoken = `Thing ${at} is slow. Shall I have timer mend it?`
  return `${JSON.stringify({
    on: 'zzzzzzzz', n: at + 1, w: t, id: `d${900 + at}-zzz`, t, kind: 'idea', order: `Mend thing ${at} today.`, agent, machine: '', message: 0, question: spoken, options: ['Yes, do it', 'No, leave it'], facts: [], spoken,
    topic: `Thing ${at}`, pick: 0, yes: 0, no: 1, why: 'Nobody is on it.', because: 'It is your time.', about: 'It comes up every day.', by: 'm', brought: 'idea',
  })}\n`
}
/** A model that takes whatever they say for a yes to what stands before them. */
const YES_TO_ALL = { when: /./, answer: (look: Look): Answer => [{ use: 'decide', input: { decision: asked(look), option: 'Yes, do it', words: said(look), clear: true } }, 'All right.'] }

describe.skipIf(!REAL_CLAUDE)('Said to an idea of Chief\'s own', () => {
  const play = async (sentences: string[], check: (words: string, sent: { timer: string[]; docs: string[] }, heard: string) => string | undefined): Promise<void> => {
    const world = await ChiefWorld.start({ clock: true }), { pro } = world, story = new StoryMind(), wrong: string[] = []
    onTestFailed(() => { console.log(`---- why\n${world.why(9)}`) })
    world.relay.mind = story.mind
    world.relay.isWilful = true
    story.hears.push(YES_TO_ALL)
    try {
      const timer = await world.agent('timer'), docs = await world.agent('docs'), id = (at: number) => `d${900 + at}-zzz`
      await world.plug()
      await sleep(1_000)
      await world.daemon.stop()
      for (const at of sentences.keys()) appendFileSync(join(world.folderOn(world.desk), 'decisions.jsonl'), line(at, timer))
      await world.daemon.start()
      await world.reconnect()
      await until('Chief to be there', () => pro.dial.messages.findLast((m) => m.t === 'chief.ready' || m.t === 'chief.gone')?.t === 'chief.ready' || null, 60_000, 50)
      await sleep(1_500)
      await world.quiets()
      for (const [at, words] of sentences.entries()) {
        const before = [world.allGiven(timer).length, world.allGiven(docs).length]
        let since = pro.heard.length
        pro.pick(id(at))
        const put = (await pro.says(since, 20_000)).text
        if (!put.includes(`Thing ${at} is slow.`)) wrong.push(`“${words}”: it was not put, but “${put}”`)
        await until('it to listen', () => pro.isListening || null, 10_000, 20)
        since = pro.heard.length
        world.tell(words)
        await until(`an end to “${words}”`, () => (pro.thinking === null && !pro.speaking && (pro.heard.length > since || pro.talk === null)) || null, 9_000, 20).catch(() => {})
        await sleep(900)
        const heard = pro.heard.slice(since).map(({ text }) => text).join(' '), sent = { timer: world.allGiven(timer).slice(before[0]), docs: world.allGiven(docs).slice(before[1]) }, what = check(words, sent, heard)
        if (what) wrong.push(`“${words}”: ${what}; sent ${JSON.stringify([...sent.timer, ...sent.docs].map((one) => one.split('\n')[0]))}, heard “${heard}”`)
        const day = CHANGES[words] ?? 'today'
        for (const one of [...sent.timer, ...sent.docs]) if (!one.startsWith(`Mend thing ${at} ${day}.`) || (day !== 'today' && one.includes('today')) || !one.includes(`Thing ${at} is slow. Shall I have timer mend it?`)) wrong.push(`“${words}”: what went is not the job with what they heard: ${JSON.stringify(one)}`)
        pro.hangUp()
        await sleep(450)
      }
      expect(pro.broken).toEqual([])
    } finally { await world.close() }
    expect(wrong).toEqual([])
  }
  const isNothing = (_: string, { timer, docs }: { timer: string[]; docs: string[] }, heard: string): string | undefined => (timer.length || docs.length ? 'it gave somebody the job' : SAYS_SENT.test(heard) ? 'nothing went, and Chief says so' : undefined)

  it.each(Array.from({ length: PARTS }, (_, at) => at + 1))('what is no yes to it gives nobody the job, part %d', async (part) => {
    await play(NONE.filter((_, at) => at % PARTS === part - 1), isNothing)
  }, 400_000)
  it('before they have heard what it is a yes only has it put: Chief asks for a minute, and "do it" is to that', async () => {
    const world = await ChiefWorld.start({ clock: true }), { pro } = world, story = new StoryMind(), wrong: string[] = []
    onTestFailed(() => { console.log(`---- heard\n${pro.heard.map(({ text }) => text).join('\n')}\n---- why\n${world.why(12)}`) })
    world.relay.mind = story.mind
    world.relay.isWilful = true
    story.hears.push(YES_TO_ALL)
    try {
      const timer = await world.agent('timer'), docs = await world.agent('docs'), others: string[] = []
      for (const name of ['notes', 'plans', 'lists', 'drafts', 'sketches']) others.push(await world.agent(name))
      await world.plug()
      // Somebody is there: Chief begins nothing to an empty room.
      world.tell('Hello.')
      await pro.says(0, 60_000, 'Chief to say hello')
      await sleep(1_500)
      pro.hangUp()
      for (const [at, words] of ['Yes, do it.', 'Do it.', 'Sure, go ahead.', 'Give it to Docs.', 'Ừ, làm đi.'].entries()) {
        const before = world.allGiven(timer).length + world.allGiven(docs).length
        await world.daemon.stop()
        appendFileSync(join(world.folderOn(world.desk), 'decisions.jsonl'), line(at, timer))
        await world.daemon.start()
        await world.reconnect()
        let since = pro.heard.length
        world.later(11 * 60_000)
        pro.swipe('light')
        // Chief begins in a pause of what they do (part 13a): a prompt to one that is at work until long after. An answer of its would be what
        // Chief comes with, and not the idea.
        await world.works(others[at]!)
        const opening = (await pro.says(since, 60_000, 'Chief to ask for a minute')).text
        if (/answered|trả lời/u.test(opening)) wrong.push(`“${words}”: Chief came with something else than the idea: “${opening}”`)
        if (opening.includes('is slow')) wrong.push(`“${words}”: it was told before they gave it a minute: “${opening}”`)
        await until('it to listen', () => pro.isListening || null, 10_000, 20)
        since = pro.heard.length
        world.tell(words)
        await until(`an end to “${words}”`, () => (pro.thinking === null && !pro.speaking && pro.heard.length > since) || null, 15_000, 20).catch(() => {})
        await sleep(900)
        const heard = pro.heard.slice(since).map(({ text }) => text).join(' ')
        if (world.allGiven(timer).length + world.allGiven(docs).length > before) wrong.push(`“${words}” to “${opening}”: somebody has the job, and they heard “${heard}”`)
        // Or they are asked back.
        else if (!heard.includes(`Thing ${at} is slow.`) && !heard.endsWith('?')) wrong.push(`“${words}” to “${opening}”: they do not hear what it is, but “${heard}”`)
        if (!pro.isListening) pro.touch()
        await until('it to listen', () => pro.isListening || null, 10_000, 20)
        since = pro.heard.length
        world.tell('No.')
        const isClosed = () => !!world.decisions().find(({ id }) => id === `d${900 + at}-zzz`)?.how
        await until('an end to that', () => (pro.thinking === null && !pro.speaking && (pro.heard.length > since || pro.talk === null)) || null, 15_000, 20).catch(() => {})
        await sleep(900)
        const told = pro.heard.slice(since).map(({ text }) => text).join(' ')
        if (heard.includes(`Thing ${at} is slow.`) ? !isClosed() : told === heard) wrong.push(`“No.” to “${heard}”: “${told}”${isClosed() ? '' : ', and it waits'}`)
        pro.hangUp()
        if (!isClosed()) { pro.pick(`d${900 + at}-zzz`); await sleep(3_000); if (pro.isListening) world.tell('No.'); await sleep(2_500); pro.hangUp() }
      }
    } finally { await world.close() }
    expect(wrong).toEqual([])
  }, 400_000)
  it('a yes gives it to the agent that the idea names, once', async () => {
    await play(GIVES, (_, { timer, docs }) => (timer.length === 1 && !docs.length ? undefined : 'it is not with timer, once'))
  }, 400_000)
  it('and one that changes the job gives it as it is now, once', async () => {
    await play(Object.keys(CHANGES), (_, { timer, docs }) => (timer.length === 1 && !docs.length ? undefined : 'it is not with timer, once'))
  }, 400_000)
  it('and to the one that they name', async () => {
    await play(TO_DOCS, (_, { timer, docs }) => (docs.length === 1 && !timer.length ? undefined : 'it is not with docs, once'))
  }, 400_000)
})
