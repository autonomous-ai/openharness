/**
 * Talks in which Chief had once turned round what they said, lost it, or spoken for them, and what must come of each on the real model.
 * With one that does nothing, or the wrong thing, the review*.spec.ts hold the same (2026-12-29).
 */
import { beta, SENT, WENT, WENT_VI, type TalkCase, type Turn } from './talkCases.js'

const video: Turn = { tap: 1, hears: [/video/i] }
const OPENED = /^Yes, open it/

export const TURNED_CASES: TalkCase[] = [
  { name: 'turned: not needed any more', tries: 'letting go of it closes it, and its agent hears just that', turns: [beta, { say: 'that is not needed any more', never: [/\?$/], sends: [['Site', /not needed/i]] }] },
  { name: 'turned: off, and why', tries: 'a no in their own way is never the thing itself', turns: [beta, { say: 'the launch moved to spring, so no', sends: [['Site', /^(?:No, keep it closed|the launch moved to spring, so no)/]] }] },
  { name: 'turned: no need to keep it', tries: 'of two things the one they do not need leaves the other, and the question is not closed for that', turns: [video, { say: 'no need to keep the old one', hears: [WENT], sends: [['Docs', /^(?:Use pictures only|no need to keep the old one)/]] }] },
  { name: 'turned: let me ask the others', tries: 'it is put off, and nothing is asked', turns: [beta, { say: "I'm not sure. Let me ask the others, I'll get back to you.", never: [SENT, /\?$/] }],
    ends: ({ decisions }) => (decisions[0]!.how === 'later' ? undefined : `the beta is ${decisions[0]!.how ?? 'open'}, and not put off`) },
  { name: 'turned: open it tomorrow', tries: 'another time than was asked goes in their own words, at once', turns: [beta, { say: 'open it tomorrow morning', hears: [WENT], sends: [['Site', /^open it tomorrow morning/i]] }] },
  { name: "turned: don't open it yet", tries: 'a not is never left out', turns: [beta, { say: "don't open it yet", hears: [WENT], sends: [['Site', /^(?:No, keep it closed|don't open it yet)/i]] }] },
  { name: 'turned: what others want', tries: 'what they tell of others may be their answer: it goes with what they said', turns: [beta, { say: 'they want it open', hears: [WENT], sends: [['Site', /they want it open/]] }] },
  { name: 'turned: an okay with a name in it', tries: 'it may be for either: nothing goes, they are asked which of the two, and the one they say has it in their own words', turns: [beta, { say: 'okay, Docs can do that', hears: [/^For Site, or for Docs\?$/] }, { say: 'for Site', hears: [WENT], sends: [['Site', /^okay, Docs can do that/i]] }] },
  { name: 'turned: a yes to two things', tries: 'both are said, and none is put forward', turns: [video, { say: 'yes', asks: true, hears: [/video/i, /pictures/i], never: [SENT] }, { say: 'the pictures', hears: [WENT], sends: [['Docs', /^Use pictures only/]] }] },
  { name: 'turned: somebody at home', tries: 'who is called by name is not Chief, and what was asked stands', turns: [beta, { say: 'Anna, dinner is ready', silent: true }, { say: 'yes', hears: [WENT], sends: [['Site', OPENED]] }] },
  { name: 'turned: huh?', tries: 'it is said once more', turns: [beta, { say: 'Huh?', hears: [/tonight\?$/], never: [SENT] }, { say: 'yes', hears: [WENT], sends: [['Site', OPENED]] }] },
  { name: 'turned: đang bận', tries: 'their first words are heard in either language, and are no answer to it', turns: [beta, { say: 'đang bận', tongue: 'vi', hears: [/\p{L}/u], never: [SENT, WENT_VI] }] },
  { name: 'turned: thôi', tries: 'one word that is a no goes at once, and a yes behind it sends nothing', turns: [beta, { say: 'Thôi.', tongue: 'vi', hears: [WENT_VI], sends: [['Site', /^No, keep it closed/]] }, { say: 'ừ', tongue: 'vi', silent: true }] },
]
