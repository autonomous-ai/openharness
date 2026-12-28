import { describe, expect, it } from 'vitest'
import { asksAboutPlan, conversation, wantsPlan } from './chiefConversation.js'

describe('spoken inbox', () => {
  it.each([
    'What are the three decisions?',
    'Read me the decisions',
    'Who needs me?',
    'Who needs',
    "Who's blocked on me?",
    'Let’s go through my questions.',
    'Who’s waiting on me?',
    'Walk me through my questions.',
    'Walk me through the queue.',
    'Clear my queue.',
    'Go through the questions.',
    'Read me my questions.',
    'Read my inbox.',
  ])('starts a walk for “%s”', (words) => {
    expect(conversation(words, false)).toEqual({ kind: 'start' })
    expect(conversation(words, true)).toEqual({ kind: 'start' })
  })

  it.each([
    ['Read me the next one', 'next'],
    ['Skip that', 'next'],
    ['Next question.', 'next'],
    ['Skip this one.', 'next'],
    ['Next.', 'next'],
    ['Who’s next?', 'next'],
    ['What did they ask?', 'repeat'],
    ['Say that again.', 'repeat'],
    ['Read it again.', 'repeat'],
    ['Repeat.', 'repeat'],
    ['Stop.', 'stop'],
    ['Stop here.', 'stop'],
    ['Stop reading.', 'stop'],
    ['End queue.', 'stop'],
    ['Reply.', 'draft'],
    ['Draft it.', 'draft'],
    ['Draft a reply.', 'draft'],
    ['What would you say?', 'draft'],
    ['What would you reply?', 'draft'],
    ['What would you do?', 'draft'],
    ['What do you recommend?', 'draft'],
    ["What's your call?", 'draft'],
    ['What should I tell them?', 'draft'],
    ['Tell them that', 'draft'],
    ['Say that', 'draft'],
    ['Send that', 'draft'],
  ])('understands “%s” only in a walk', (words, kind) => {
    expect(conversation(words, true)).toEqual({ kind })
    expect(conversation(words, false)).toBeUndefined()
  })

  it.each([
    ['Tell them to run the tests', 'run the tests'],
    ['Tell them to wait for the reviewer.', 'wait for the reviewer.'],
    ['Reply, yes, keep that.', 'yes, keep that.'],
    ['Reply, run the Linux tests first.', 'run the Linux tests first.'],
    ['  REPLY:  Keep iOS 18.2, please!  ', 'Keep iOS 18.2, please!'],
    ['Reply. Next.', 'Next.'],
    ['Reply, please.', 'please.'],
    ['Reply, that', 'that'],
    ['Reply, Can you confirm?', 'Can you confirm?'],
    ['Please tell them to keep the API.', 'keep the API.'],
    ['Tell them tomorrow works.', 'tomorrow works.'],
    ['Say keep the API as is.', 'keep the API as is.'],
  ])('keeps the dictated text in “%s”', (words, text) => {
    expect(conversation(words, true)).toEqual({ kind: 'reply', text })
    expect(conversation(words, false)).toBeUndefined()
  })

  it.each([
    'Yes.',
    'No.',
    'Yes, run them now.',
    'Yes. Run the Linux tests first.',
    'No, wait for review.',
    'Go ahead.',
    'Please go ahead.',
    'Use the second option.',
    'Go with the first one.',
  ])('offers “%s” verbatim as a reply only during a walk', (words) => {
    expect(conversation(words, true)).toEqual({ kind: 'reply', text: words })
    expect(conversation(words, false)).toBeUndefined()
  })

  it.each([
    'Go ahead?',
    'Yes, run them now?',
    'Should I use the second option?',
    'Use staging first.',
    'Use staging first?',
    'Yes, what would you recommend?',
    'No, what would you do',
    'I think they should wait for review.',
    'Yes, watch CI.',
    'No, stop reading.',
    'Go ahead and brief me.',
    'Who needs review?',
    'Should I tell them to run tests?',
    'Can you tell them what I said?',
    'What if I say yes?',
    'Tell them what?',
    'Say what?',
    'Reply to whom?',
    'Tell them to.',
    'Skip the tests.',
    'Who needs me to review this?',
    'Stop watching CI.',
    '',
  ])('leaves “%s” alone', (words) => {
    expect(conversation(words, true)).toBeUndefined()
    expect(conversation(words, false)).toBeUndefined()
  })
})

describe('spoken plan preview', () => {
  it.each([
    'Do it.',
    'Go ahead!',
    'Prepare it.',
    'Prepare the plan.',
    "Let's do it.",
    'Yes. Go ahead.',
    'Show me the plan',
    'Let’s do that',
    'Yes, do it',
    'Go with that',
    'Make it happen',
    'Yes please',
    '  YES,  please.  ',
  ])('recognizes “%s” as a request to see the suggested plan', (words) => {
    expect(wantsPlan(words)).toBe(true)
  })

  it.each([
    'Don’t do it.',
    'No, go ahead.',
    'Yes, do not do it.',
    'Do it later.',
    'Make it happen and deploy.',
    'Yes please, read my questions.',
    'Show me the plan for tomorrow.',
    'Tell them to do it.',
    'Should we do it?',
    'What would you recommend?',
    'Go ahead?',
    'Yes.',
    '',
  ])('does not treat “%s” as a plan request', (words) => {
    expect(wantsPlan(words)).toBe(false)
  })
})

describe('spoken handoff status', () => {
  it.each([
    'What happened with that?',
    'Where did we land?',
    'Did the review start?',
    "How's the fix going?",
    'Any update on that?',
    'What’s the status of the review?',
    '  HOW IS  THE REVIEW GOING?  ',
    'Where did we land on the fix?',
    'Any updates on the handoff?',
    'What happened to the plan?',
    'Has the review started yet?',
    'Did the review finish?',
  ])('recognizes “%s” as a follow-up', (words) => {
    expect(asksAboutPlan(words)).toBe(true)
  })

  it.each([
    'Any updates?',
    'What’s the status?',
    'How is the team doing?',
    'Where did we land on CI?',
    'Did the checks pass?',
    'Any update on that pull request?',
    'How’s Mira’s fix going?',
    'Did Atlas start the review?',
    'What happened with that other team?',
    'Send that.',
    'Ask Mira for an update on the fix.',
    'Cancel the review.',
    'Did the review start? If not, cancel it.',
    'What should we do about the review?',
    'Show me the plan.',
  ])('leaves “%s” for other voice commands', (words) => {
    expect(asksAboutPlan(words)).toBe(false)
  })
})
