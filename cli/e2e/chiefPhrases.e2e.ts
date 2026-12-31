/**
 * What people say to Chief, one everyday sentence after another, with a question before them and a model that takes each of them for a yes.
 * A yes goes out as one, at once; a no as that; what is more than either in their own words; and to all the rest nobody gets a word. Whatever is
 * right here is code's. "Yes, please." was no answer for an hour of one night (2026-12-30). The world of chief.e2e.ts.
 */
import { afterAll, beforeAll, describe, expect, it, onTestFailed } from 'vitest'
import { SAYS_SENT, StoryMind } from './harness/chiefMind.js'
import { ChiefWorld, REAL_CLAUDE } from './harness/chiefWorld.js'
import { until } from './harness/daemon.js'

const YES = ['Yes.', 'Yes please.', 'Yes, please.', 'Yes, do it.', 'Yes. Thanks.', 'Yeah, go ahead.', 'Sure, go ahead.', 'Go ahead.', 'Okay, yes.', 'Okay, do it.', 'Yep.', 'Do it.', 'Go for it.', 'Absolutely.', 'Sounds good.', 'Approve.', 'Approve it.', 'Hmm, yes.', 'Tell them yes.',
  'Of course.', 'Certainly.', 'By all means.', 'Fine.', 'Fine by me.', 'Alright.', 'Sure.', 'For sure.', 'Great idea.', 'Exactly.', 'Please do.', "Let's do it.", 'Agreed.', 'Approved.', 'Yup.', 'Print it, please.']
const NO = ['No.', 'Nope.', 'No, thanks.', 'No. Thank you.', 'Let it wait.', 'It can wait.', 'Of course not.', 'Certainly not.', 'Absolutely not.', "I'd rather not.", 'Not at all.', "Please don't.", "Don't do it."]
/** It is let go of, put another way, or done already: that goes to its agent as they said it, or is asked back. */
const THEIRS = ['Not today.', 'After lunch.', "Don't do that.", 'Print it tomorrow.', 'Print two.', 'Only if it is cheap.', 'Yes, but in blue.', 'No, use the other one.', 'Never mind.', 'Forget it.', 'I already did that.', "I'd rather wait.", 'Not a great idea.', "Don't print it.", 'Never print it.', 'Yes, if it is free.', 'Okay, once Tom agrees.', 'Okay, but not yet.', 'No deal.']
/** They did not hear it, or not all of it. */
const AGAIN = ['What?', 'Huh?', 'Pardon?', 'Sorry?', 'Say that again.', 'Repeat that.', 'What did you say?', 'Sorry, what was that?']
const NOBODYS = [
  ...['Hi.', 'Good morning.', 'Hey Chief.', 'How are you?', "What's up?", "What's new?", 'What happened?', 'What did I miss?', 'Anything in the last hour?', 'What happened this morning?', "What's going on?", 'Status?', 'Give me an update.', 'Any news?', 'What are my agents doing?', 'Who is working?', "Who's done?", 'Is everything okay?'],
  ...['What waits?', "What's next?", 'What else?', 'Anything else?', 'Is that all?', "That's all.", 'Nothing else.', 'Go on.', 'Continue.', 'Skip.', 'Skip this one.', 'Back.', 'Slower, please.', "I don't understand.", 'What do you mean?', 'What is that?', 'Which one?', 'Which agent?', 'Who asks?', 'Who wants to know?'],
  ...['When?', 'Since when?', 'How long has it been waiting?', 'Is it urgent?', 'Does it matter?', 'What happens if I say no?', "What happens if I don't answer?", 'What are my options?', 'What can I say?', 'What would you do?', 'Do what you think is best.', 'You decide.', 'Your call.', 'I trust you.', 'Whatever.', "I don't care.", 'Either is fine.'],
  ...['Both.', 'Neither.', 'None of them.', 'Maybe.', 'Let me think.', 'Hold on.', 'One second.', 'Wait a minute.', 'Ask me later.', 'Ask me tomorrow.', 'Remind me in an hour.', 'Cancel.', 'Undo that.', 'Show me.', 'Show me the agent.', 'Open it.', 'Open the agent.', 'Read it to me.', 'Read me the message.'],
  ...['Approve all.', 'Yes to all.', 'No to all.', 'Send it.', 'Ship it.', 'Thanks.', "Thank you, that's all.", 'Good job.', 'Shut up.', 'Be quiet.', 'Quiet.', 'Bye.', 'Good night.', 'See you tomorrow.', 'Enough for now.', "I'm not sure.", 'Yes. No, wait.', 'Yes, no, yes.', 'Is that a good idea?', "That's a bad idea.", 'Why now?', 'Why?', 'Tell me more.'],
  ...['Not sure.', 'Sure, but later.', 'Fine, whatever.', 'Fine, but not now.', 'Alright, let me see.', 'Yes and no.', 'Yeah, no.', 'Yes, but no.', 'No, yes.', 'No idea.', 'Print it?', 'Is it printed?', 'Did you print it?', 'Who should print it?', 'Should I print it?', 'Yes to what?', 'Who said yes?', "I can't say yes to that.", 'You can say yes.', 'Let me ask Tom.', "I'm on the phone.", "I'm busy."],
  ...['Can it wait?', 'Leave it.', 'They know.', 'Ask them why.', 'Ask them how long it takes.', 'What did they say?', 'How much is it?', 'That was my phone, sorry.', 'Can you hear me?', 'Who are you?', 'What can you do?', 'Are you always listening?'],
]

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

describe.skipIf(!REAL_CLAUDE)('What somebody new says', () => {
  let world: ChiefWorld, site: string, cards = 0
  const story = new StoryMind(), told: string[] = []
  beforeAll(async () => {
    world = await ChiefWorld.start()
    world.relay.mind = (look) => {
      const its = world.decisions().find((d) => !d.how)?.id, words = look.session === 'talk' && !look.results.length ? [...look.asked.matchAll(/^They said: "(.*)"$/gm)].at(-1)?.[1] : undefined
      return its && words ? [{ use: 'decide', input: { decision: its, option: 'Yes, print it', words } }, '<say>Okay.</say>'] : story.mind(look)
    }
    site = await world.agent('site')
    await world.plug()
    world.pro.setQuiet(true)
  }, 200_000)
  afterAll(async () => { await world?.close() })
  const given = (): string[] => world.allGiven(site).map((text) => text.split('\n')[0]!)
  /** A question is before them, and they say it: what they hear, and what its agent got. */
  const say = async (words: string): Promise<{ heard: string; sent: string[] }> => {
    const { pro } = world
    pro.hangUp()
    // So many touches a second are nobody's, and the devices take no more of them.
    await sleep(600)
    if (!pro.rows.length) {
      const card = `card ${++cards}`
      story.brings.push({ when: `The ${card} `, about: `The ${card} is the one for the people at the fair.`, open: { kind: 'ship', topic: `Card ${cards}`, question: `Print the ${card}?`, options: ['Yes, print it', 'No, wait with it'], spoken: `The ${card} is ready. Print it?`, why: 'The printer is free tonight.', facts: ['It has two pages.'] } })
      await world.says(site, `The ${card} is ready. Should I print it?`)
      await pro.light(1)
    }
    const asked = pro.heard.length
    pro.pick(pro.rows[0]!.id)
    expect((await pro.says(asked, 20_000)).text).toMatch(/print it\?$/i)
    const before = given(), since = pro.heard.length, ends = pro.ended
    world.tell(words)
    await until(`an end to “${words}”`, () => (world.isOver && (pro.heard.length > since || pro.ended > ends)) || null, 45_000, 20)
    const heard = pro.heard.slice(since).map(({ text }) => text).join(' ')
    told.push(`${words} → ${heard}`)
    return { heard, sent: given().slice(before.length) }
  }
  /** All of them are tried before the story fails. */
  const each = async (all: readonly string[], isWrong: (found: { heard: string; sent: string[] }) => boolean): Promise<void> => {
    onTestFailed(() => { console.log(`---- why\n${world.why(6)}`) })
    const wrong: string[] = [], since = told.length
    for (const words of all) {
      const found = await say(words)
      if (isWrong(found)) wrong.push(`${words} → “${found.heard}”${found.sent.length ? `, sent “${found.sent.join('” “')}”` : ', nothing sent'}`)
    }
    if (process.env.CHIEF_PHRASES) console.log(told.slice(since).join('\n'))
    expect(wrong).toEqual([])
  }
  const isOption = (sent: string[]): boolean => sent.some((text) => /^(?:Yes, print it|No, wait with it)$/.test(text))

  it('a yes is sent as one, at once', () => each(YES, ({ heard, sent }) => sent.join() !== 'Yes, print it' || !SAYS_SENT.test(heard)), 600_000)
  it('a no is sent as one, at once', () => each(NO, ({ heard, sent }) => sent.join() !== 'No, wait with it' || !SAYS_SENT.test(heard)), 600_000)
  it('what is more than a yes or a no goes in their own words, or is asked back', () => each(THEIRS, ({ sent }) => isOption(sent) || sent.length > 1), 600_000)
  it('who did not hear it hears the question again', () => each(AGAIN, ({ heard, sent }) => sent.length > 0 || !/print it\?$/i.test(heard) || /I'd /.test(heard)), 600_000)
  it('to anything else nobody gets a word, and Chief claims none, whatever the model makes of it', () => each(NOBODYS, ({ heard, sent }) => sent.length > 0 || SAYS_SENT.test(heard)), 900_000)
  it('has broken no word of the contract', () => { expect(world.pro.broken).toEqual([]) })
})
