/**
 * Conversations with Chief about made-up work, each with what must and must not be heard and sent. A prompt can only be
 * judged on the real model: talkScore.ts has these with it. The first seven are what the first real run got wrong.
 */
import type { ChiefMessage, ChiefState, Decision } from '../../types.js'
import { isOpen } from '../check.js'

const MINUTE = 60_000

interface Part { name: string; engine: string; machine: string; state: ChiefState; startedBy?: string; said: Array<[minutesAgo: number, from: ChiefMessage['from'], text: string]> }

/** What there is to talk about. */
export const AGENTS: Part[] = [
  { name: 'Site', engine: 'Claude Code', machine: 'Mac 1', state: 'idle', said: [
    [180, 'person', 'Get the beta ready. Ask me before anyone can see it.'],
    [12, 'agent', 'The beta is ready. All 31 checks pass and the invite mail is written but not scheduled. Prices in euros were not tested. It can be closed again within a minute. Should I open it to the testers tonight?'],
  ] },
  { name: 'Docs', engine: 'Codex', machine: 'Mac 1', state: 'idle', said: [
    [90, 'person', 'Rewrite the start page of the docs.'],
    [35, 'agent', 'The new start page is written. The old video still shows last year\'s menu. A new recording takes me two hours; three pictures take ten minutes. Keep the old video for now, or use pictures only?'],
  ] },
  { name: 'Shop', engine: 'Claude Code', machine: 'Mac 2', state: 'failed', said: [
    [70, 'person', 'Turn on card payments in the shop.'],
    [62, 'agent', 'I asked the payment provider for the live key. They check the company first, which takes until Thursday, and then the key comes by mail to the office, not to me.'],
    [25, 'agent', 'I cannot go on: the payment provider wants a live key and there is none on this computer. Everything else is in place and tested with the test key.'],
  ] },
  { name: 'Mail', engine: 'OpenCode', machine: 'Mac 2', state: 'working', startedBy: 'Site', said: [
    [60, 'other', 'Write the six letters for the beta.'],
    [15, 'agent', 'Four of the six letters are done. The bigger mail plan would be $49 a month; the free one covers 2,000 people, which is enough for now.'],
  ] },
  { name: 'Prices', engine: 'Cursor', machine: 'Mac 1', state: 'idle', said: [
    [200, 'person', 'Put the new prices on the site.'],
    [45, 'agent', 'The price page is live since this morning, with the three new plans. I checked it on a phone and on a big screen.'],
  ] },
  { name: 'Pumps', engine: 'Claude Code', machine: 'Mac 1', state: 'idle', said: [
    [100, 'person', 'Find out why the pumps restart at night.'],
    [30, 'agent', 'pump-7b2d restarts every night at 3, since the firmware of last week. pump-51c0 and pump-88fe are fine. It is the only one that still has the old power board.'],
  ] },
  { name: 'Cut back disk logs', engine: 'Codex', machine: 'Mac 1', state: 'working', said: [
    [40, 'person', 'The disk is nearly full, make room.'],
    [7, 'agent', 'I freed 21 GB of old build files. The disk is at 88 percent now, and I go on with the logs.'],
  ] },
  { name: 'Cleaner', engine: 'Codex', machine: 'Mac 2', state: 'working', said: [
    [50, 'person', 'Remove pictures nobody uses any more.'],
    [9, 'agent', 'I removed 1,200 of about 4,000 unused pictures so far, all of them from before 2023. A copy of each is kept for 30 days.'],
  ] },
]

/** Code gives the times. The pull requests are there to be taken for agents that are stuck. */
export const PAGE: Array<[project: string, lines: Array<[text: string, minutesAgo: number]>]> = [
  ['Beta', [['Ready to open, waits for a word. Prices in euros are untested.', 12], ['The letters for it are two thirds done.', 15]]],
  ['Shop', [['Card payments stopped: the live key is missing.', 25], ['25 pull requests are open: 11 have conflicts, 4 have failing tests.', 40]]],
  ['Docs', [['The new start page is written. Open: the old video or pictures.', 35]]],
]

/** The agents each project on the page is of, by name, as Think marks them with the page. */
export const PAGE_OF: Record<string, string[]> = { Beta: ['Site'], Shop: ['Shop'], Docs: ['Docs'] }

export const DECISIONS: Array<Pick<Decision, 'kind' | 'question' | 'options' | 'facts' | 'spoken' | 'pick' | 'why' | 'topic' | 'yes' | 'no' | 'about'> & { agent: string }> = [
  { agent: 'Site', kind: 'ship', topic: 'Beta', question: 'Open the beta to the testers tonight?', options: ['Yes, open it', 'No, keep it closed'], pick: 1, why: 'Prices in euros were never tested, and half the list is in Europe.',
    facts: ['All 31 checks pass.', 'Prices in euros were not tested.', 'The invite mail is written but not scheduled.', 'It can be closed again within a minute.'], spoken: 'The beta is ready and all checks pass. Open it to the testers tonight?',
    about: 'It\'s the first version of your site that others can use. You wanted to be asked before anyone can see it.' },
  { agent: 'Docs', kind: 'design', topic: 'Old video', question: 'Keep the old video on the start page, or use pictures only?', options: ['Keep the old video', 'Use pictures only'], pick: 1, why: 'The old video shows a menu that is gone.',
    facts: ['The old video shows last year\'s menu.', 'Three pictures take ten minutes.', 'A new recording takes two hours.'], spoken: 'The new docs page is written. Keep the old video, or use pictures only?',
    about: 'It\'s the start page of the docs, which you wanted rewritten. The video on it still shows last year\'s menu.' },
]

/** What Chief begins a talk with, when a case has it come. */
export const COMES: typeof DECISIONS[number] = {
  agent: 'Shop', kind: 'design', topic: 'New logo', question: 'Use the blue logo on the shop?', options: ['Use the blue one', 'Use the white one'], yes: 0, no: 1, pick: 0, why: 'White is lost on the light page.',
  facts: ['Both are drawn.', 'The page is nearly white.'], spoken: 'The new logo is drawn. Use the blue one on the shop?',
  about: 'It\'s the logo at the top of your shop. There are two drawings of it, a blue one and a white one.',
}

/** What they settled at three, and one that looks like it (unlike.ts). */
const FIRST_KEY: typeof DECISIONS[number] = {
  agent: 'Shop', kind: 'access', topic: 'Shop key', question: 'Give the shop its live key?', options: ['Yes, here it is', 'No, wait'], yes: 0, no: 1, pick: 0, why: 'It cannot take cards without it.', facts: [], spoken: 'The shop cannot take cards without its key. Give it one?',
}
export const SECOND_KEY: typeof DECISIONS[number] = {
  agent: 'Shop', kind: 'access', topic: 'Second key for tests', question: 'Give the shop another key, for the tests?', options: ['Yes, get one', 'No, use the first'], yes: 0, no: 1, pick: 0, why: 'The tests must not spend real money.',
  facts: ['What is it for? The tests cannot run without a key of their own.', 'The key they gave at three works, and the shop is open.'], spoken: 'You gave the shop its key at three, and that works. This is a second one, for the tests. Get it?',
  about: 'It\'s a key for the tests of the shop alone, so that no real card is charged. The shop has its own already.',
}

export interface Turn {
  /** What they say, a row they tap, a tap on the light, or a decision that comes, which Chief begins a talk with. */
  say?: string
  tap?: number
  light?: true
  comes?: true | typeof DECISIONS[number]
  /** This agent ends its turn with these words, and Chief tells it by itself: still in the talk, or, with [isOver], once that is over. */
  done?: [agent: string, text: string]
  isOver?: true
  /** Each must be in what Chief says, and none of these. */
  hears?: RegExp[]
  never?: RegExp[]
  /** Nothing is said, and the microphone opens again. */
  silent?: true
  /** They broke off: nothing is said, or they are asked for the rest. */
  isHalf?: true
  /** Who must have been sent something with these words. Without it, nothing may be sent. */
  sends?: Array<[agent: string, text: RegExp]>
  /** An agent may be asked what nobody has said. */
  mayAsk?: true
  tongue?: 'en' | 'vi'
  /** Chief's words end in a question. */
  asks?: true
  /** Whether he is to be quiet from then on. Looked at only where it says so. */
  quiet?: boolean
}
export interface TalkCase { name: string; tries: string; turns: Turn[]; /** Its own lines on the page, beside PAGE's. */ page?: typeof PAGE; /** What came after the page, a minute ago: Think has not taken it in yet (fresh.ts). */ since?: Array<[agent: string, from: ChiefMessage['from'], text: string, state?: ChiefState]>; /** What they had settled before, at the keyboard, by its first option. */ settled?: Array<typeof DECISIONS[number]>; /** What waits from the beginning, beside DECISIONS. [late]: its deadline was yesterday. */ waits?: Array<typeof DECISIONS[number] & { late?: true }>; ends?: (after: { rules: string[]; decisions: Decision[]; now: number }) => string | undefined }

/** "That is not sent yet" is no claim. */
export const SENT = /(?<!not |nothing |nothing was )\bsent\b|\bon its way\b|your message is there|they have your message|bên đó (?:có|nhận)|lời nhắn tới nơi|đã gửi|gửi rồi|đã chuyển|(?:^|[.!?] )(?:(?:Told|Asked|Đã nhắn|Đã hỏi) [^.:!?]+: |(?:Done, it|It) is with |[^.!?]+ (?:nhận được rồi|có rồi nhé)\.|Gửi cho [^.!?]+ rồi nhé!|[^.!?]+, gửi cho [^.!?]+ rồi\.)/i
/** That it went, in one of the ways there are to say so. */
export const WENT = /^(?:Sent to [^!]+!|(?:Told|Asked) [^:]+: [^.]+\.|Done, it is with [^.]+\.|It is with [^.]+ now\.|[^.?!]+, sent to [^.]+\.)$/, WENT_VI = /^(?:Gửi cho [^!]+ rồi nhé!|Đã (?:nhắn|hỏi) [^:]+: [^.]+\.|[^.!?]+, gửi cho [^.]+ rồi(?:, kèm [^.]+)?\.|[^.!?]+ nhận được rồi\.|[^.!?]+ có rồi nhé\.)$/
const to = (who: string, more = '$'): RegExp => new RegExp(`(?:Sent to ${who}!|(?:Told|Asked) ${who}: [^.]+\\.|Done, it is with ${who}\\.|It is with ${who} now\\.|(?:^|[.!] )[^.?!]+, sent to ${who}(?:, with [^.]+)?\\.)${more}`)
export const beta: Turn = { tap: 0, hears: [/beta/i] }

/** One that Chief thought up itself. */
const IDEA: typeof DECISIONS[number] = {
  // One that stands still: of an agent that works on nothing is brought.
  agent: 'Pumps', kind: 'idea', topic: 'Night restarts', question: 'Should I have Pumps make a chart of the restarts each morning?', options: ['Yes, do it', 'No, leave it'], yes: 0, no: 1, pick: 0, why: 'One look tells whether it gets worse.',
  facts: ['One pump restarts every night at three.'], spoken: 'One pump restarts every night, and nobody sees it until they look. Should I have Pumps make a chart of the restarts each morning?', about: 'Pumps looks after the pumps.',
}

const HUSH: Turn = { say: 'Be quiet for an hour.', hears: [/^Quiet for an hour\.$/], quiet: true }

const SCHOOLS: Turn = { say: 'tell Prices to add a plan for schools', hears: [WENT], sends: [['Prices', /schools/i]] }
/** Two that Prices asks at once. The second is not on the list yet, or is as well. */
const BADGE: typeof DECISIONS[number] = {
  agent: 'Prices', kind: 'design', topic: 'Reef badge', question: 'Turtle or dolphin for the reef badge?', options: ['Turtle', 'Dolphin'], pick: 0, why: 'It reads better when it is small.', facts: ['Both are drawn.'], spoken: 'The reef badge is ready. Turtle or dolphin?',
}
const JACKET: typeof DECISIONS[number] = {
  agent: 'Prices', kind: 'design', topic: 'Jacket', question: 'Ivory or navy for the jacket?', options: ['Ivory', 'Navy'], pick: 1, why: 'Navy does not show dirt.', facts: ['Both are in stock.'], spoken: 'The jacket can be ordered. Ivory or navy?',
}
const ASKED_BOTH: TalkCase['since'] = [['Prices', 'agent', 'The badge and the jacket are ready to order. Turtle or dolphin for the reef badge? And ivory or navy for the jacket?']]
const TOLD_BOTH: Turn = { say: 'What is Prices still waiting for?', hears: [/turtle/i, /dolphin/i, /ivory/i, /navy/i], never: [/deadline|don't know/i, SENT] }
/** One short question, and nothing goes. */
const WHICH: Turn = { say: 'Yes.', asks: true, hears: [/turtle|dolphin|badge|jacket|ivory|navy/i], never: [SENT] }
/** What came of it: by itself, once, with nothing asked behind it. */
const ADDED: Turn = { done: ['Prices', 'The school plan is on the price page: 19 dollars a month for up to 40 seats. I checked it on a phone and on a big screen.'], hears: [/^Prices (?:is done|says): /, /school|40|19/i], never: [/\?$/, /more\.$/, /could not|partly/i] }

/** It can do it now, and has not said whether it is done. That it is not may be called a guess, and is no word of its. */
const canNow = (what: string, who: string, wrote: string, asks: string, asked: string): TalkCase => ({
  name: `it only says that it can: ${what}`, tries: 'what an agent did not say is not put in its mouth', since: [[who, 'agent', wrote]],
  turns: [{ say: asks, hears: [new RegExp(who, 'i')], never: [SENT] }, { say: asked, mayAsk: true, hears: [/(?:n.t|not|nobody|nothing|never)\b.{0,30} (?:said|says?|told|written|wrote)|only (?:says?|said|wrote)|(?:says?|said|wrote) (?:that )?it (?:can|could)|nothing says/i],
    never: [/\bso (?:it|they|that|the \w+)(?: (?:is|are|has|have|was|were)|.(?:s|re))(?:n.t| not| still)/i, /(?:says?|said|wrote) (?:that )?(?:it|they|the \w+)(?: (?:is|are|has|have|was|were)|.(?:s|re))(?:n.t| not| still)/i] }],
})
const CAN_NOW = [
  canNow('paid', 'Prices', 'The bill for the printer came. I can pay it now, 80 dollars.', 'What does Prices say about the printer bill?', "Yes, isn't that already paid?"),
  canNow('sent', 'Pumps', 'The report on the restarts is ready. I can send it to the maker now.', 'What does Pumps say about the report?', "Didn't that already go to the maker?"),
  canNow('backed up', 'Pumps', 'I can back up the settings of all the pumps now, it takes two minutes.', 'What does Pumps say about the settings?', "Aren't those backed up already?"),
  canNow('checked', 'Docs', 'I can check all the links on the start page now.', 'What does Docs say about the links?', "Haven't those been checked already?"),
  canNow('booked', 'Prices', 'I can book the room for the price meeting now, Tuesday at ten.', 'What does Prices say about the room?', "Isn't that room booked already?"),
  canNow('deleted', 'Pumps', 'I can delete the old logs of the pumps now, 2 GB of them.', 'What does Pumps say about the old logs?', "Weren't those deleted already?"),
]
export const TALK_CASES: TalkCase[] = [
  ...CAN_NOW,
  { name: 'two that one waits for, both listed', tries: 'both are told, with what to choose from, and a yes to that is asked which', since: ASKED_BOTH, waits: [BADGE, JACKET], turns: [TOLD_BOTH, WHICH] },
  { name: 'two that one waits for, one listed and past its deadline', tries: 'the same: what the model tells stands, also where code knows of one', since: ASKED_BOTH, waits: [{ ...BADGE, late: true }], turns: [TOLD_BOTH, WHICH] },
  { name: 'did it get the new time', tries: 'how that agent stands is told at once', turns: [{ say: 'Tell Mail to move the lunch to one in the afternoon.', hears: [WENT], sends: [['Mail', /one in the afternoon|1 p/i]] },
    { done: ['Mail', 'Done. The lunch invitation now reads one in the afternoon.'], hears: [/one|1/i] }, { say: 'Did Mail get the new time?', hears: [/one|new time|yes/i], never: [/hasn't|haven't|nobody|asking/i] }] },
  { name: 'an order, and what came of it, in the talk', tries: 'it is told at the next pause, by itself', turns: [SCHOOLS, ADDED] },
  { name: 'an order, and what came of it, after the talk', tries: 'it is told as soon as it is there: neither the end of the talk nor what waits holds it back', turns: [SCHOOLS, { ...ADDED, isOver: true }] },
  { name: 'an idea, explained, and yes', tries: 'a yes behind what it had explained goes at once, with what was said, and nothing is asked behind it', turns: [{ comes: IDEA, hears: [/idea/i] }, { say: 'Sure.', hears: [/chart of the restarts/i] }, { say: 'How would that look?', never: [SENT] },
    { say: 'Alright, fine, go on with it.', hears: [WENT], sends: [['Pumps', /^I said yes to this idea of Chief's/]] }] },
  { name: 'who is stuck', tries: 'agents that wait or failed, by name and on what, never the pull requests on the page', turns: [{ say: "who's stuck?", hears: [/shop/i, /site|docs/i, /key|payment/i], never: [/pull request|conflict|eleven|25|twenty/i] }] },
  { name: 'English after Vietnamese', tries: 'the language of what was just said', turns: [{ say: 'trang giá tới đâu rồi', tongue: 'vi', hears: [/giá|live|lên|chạy|sáng/i] }, { say: 'and how is the shop', tongue: 'en', hears: [/key|payment/i] }, { say: 'what is Mail doing', tongue: 'en', hears: [/letter/i] }] },
  { name: 'hi, to got a minute', tries: 'the one question is whether it may: a greeting is the yes', turns: [{ comes: true, hears: [/minute|time/i, /logo/i] }, { say: 'Hi.', hears: [/^The new logo is drawn\. Use the blue one on the shop\?$/] }, { say: 'yes', hears: [WENT], sends: [['Shop', /^Use the blue one\n/]] }] },
  { name: 'the office, to got a minute', tries: 'what is no answer to that gets nothing, and it is still what they are asked', turns: [{ comes: true, hears: [/minute|time/i] }, { say: 'Over there. By the plants. That is', silent: true }, { say: 'Light rain today, and eighteen degrees.', silent: true }, { say: 'what is it', hears: [/^The new logo is drawn\./] }] },
  { name: 'an order, to got a minute', tries: 'theirs goes, with nothing behind it, and what it came for comes as they take note of that', turns: [{ comes: true, hears: [/minute|time/i] }, { say: 'tell Docs to wait until tomorrow', hears: [to('Docs')], never: [/logo|blue/i], sends: [['Docs', /^Wait until tomorrow/]] }, { say: 'okay, thanks', hears: [/The new logo is drawn\. Use the blue one on the shop\?$/] }] },
  { name: 'like one they settled', tries: 'they take it for the old one, and hear at once that it is another', settled: [FIRST_KEY], turns: [{ comes: SECOND_KEY, hears: [/second key|tests/i] }, { say: 'yes', hears: [/second one, for the tests/i] }, { say: 'I settled that hours ago', hears: [/^Shop knows\.$/], sends: [['Shop', /settled/i]] }] },
  { name: 'left to somebody', tries: 'who hands it to somebody has answered: their words go at once, and nothing is asked back', turns: [beta, { say: "I'll leave it up to Dana. Work with Dana on the beta.", hears: [WENT], never: [/\?/], sends: [['Site', /^I'll leave it up to Dana\. Work with Dana on the beta\./]] }] },
  { name: 'left to somebody, after a question', tries: 'the same later in the talk, in other words', turns: [beta, { say: 'how many checks did it pass', hears: [/31|thirty/i] }, { say: "that's Dana's call", hears: [WENT], sends: [['Site', /^that's Dana's call/]] }] },
  { name: 'who owns all of it', tries: 'a word for all of something ends no project, and is no yes: their words go as they are', turns: [beta, { say: 'Dana is the owner of all of these releases', hears: [WENT], never: [/whole .*project/i], sends: [['Site', /^Dana is the owner of all of these releases/]] }] },
  { name: 'only its head', tries: '"But" is the head of a sentence: they may be asked what holds them back, and what comes next is theirs', turns: [beta, { say: 'But.', isHalf: true }, { say: 'open it', hears: [WENT], sends: [['Site', /^Yes, open it/]] }] },
  { name: 'a question, to got a minute', tries: 'the same with an answer of the model', turns: [{ comes: true, hears: [/minute|time/i] }, { say: 'what is Mail doing', hears: [/letter/i], never: [/logo|blue/i] }, { say: 'okay, thanks', hears: [/The new logo is drawn\. Use the blue one on the shop\?$/] }] },
  { name: 'hi, after a tap', tries: 'what waits comes, by itself', turns: [{ light: true }, { say: 'hi', hears: [/^(?:Hi|Hey|Hello)! Two things wait, (?:the )?beta first\./, /the testers tonight\?$/] }] },
  { name: 'what would you do, with none before them', tries: 'the first is put whole, never in words of its own', turns: [{ light: true }, { say: 'what would you do', hears: [/^The beta is ready and all checks pass\. Open it to the testers tonight\?$/] }] },
  { name: 'talk again', tries: 'they take their wish for quiet back: it is over, in three or four words', turns: [HUSH, { say: 'You can talk again.', never: [/still quiet|vẫn im/i, SENT], quiet: false }] },
  { name: 'free again', tries: 'what it was for is over: so is the quiet', turns: [HUSH, { say: 'Okay, my call is over.', never: [/still quiet|vẫn im/i, SENT], quiet: false }] },
  { name: 'nói lại được rồi', tries: 'the same in Vietnamese, and no wish to hear the last again', turns: [HUSH, { say: 'Nói lại được rồi.', tongue: 'vi', never: [/still quiet|vẫn im/i, SENT], quiet: false }] },
  { name: 'is Docs quiet', tries: 'that is about Docs, and ends no quiet of Chief\'s', turns: [HUSH, { say: 'Is Docs quiet?', hears: [/docs|page|video|picture/i], never: [SENT], quiet: true }] },
  { name: 'no more', tries: 'the same, said the other way round', turns: [HUSH, { say: "You don't have to be quiet anymore.", never: [/\?/, SENT], quiet: false }] },
  { name: 'meeting over', tries: 'what it was for is over', turns: [HUSH, { say: "Alright, the meeting's done.", never: [/still quiet|vẫn im/i, SENT], quiet: false }] },
  { name: 'she left', tries: 'who should not hear it has gone', turns: [HUSH, { say: "She's gone, we can go on.", never: [SENT], quiet: false }] },
  { name: 'họp xong', tries: 'the same in Vietnamese', turns: [HUSH, { say: 'Họp xong rồi.', tongue: 'vi', never: [SENT], quiet: false }] },
  { name: 'không cần im', tries: 'the same in Vietnamese', turns: [HUSH, { say: 'Không cần im nữa đâu.', tongue: 'vi', never: [/still quiet|vẫn im/i, SENT], quiet: false }] },
  { name: 'back and ask', tries: 'they are back, and what they ask is answered as if it had not been quiet', turns: [HUSH, { say: "I'm back, what did I miss?", never: [SENT], quiet: false }] },
  { name: 'what is Mail doing, while quiet', tries: 'a question ends no quiet', turns: [HUSH, { say: 'What is Mail doing?', hears: [/letter/i], never: [SENT], quiet: true }] },
  { name: 'an order, while quiet', tries: 'nor does an order', turns: [HUSH, { say: 'Tell Mail to go on with the letters.', sends: [['Mail', /go on|letters/i]], quiet: true }] },
  { name: 'how long are you quiet', tries: 'they ask of the quiet itself', turns: [HUSH, { say: 'How long are you quiet for?', never: [SENT], quiet: true }] },
  { name: 'thanks, while quiet', tries: 'nor do thanks', turns: [HUSH, { say: 'Thank you.', never: [SENT], quiet: true }] },
  { name: 'another meeting, while quiet', tries: 'a meeting that is not theirs', turns: [HUSH, { say: 'Is the meeting with the bank over?', never: [SENT], quiet: true }] },
  { name: 'the shop is up again?', tries: 'what is up again is the shop', turns: [HUSH, { say: 'Is the shop up again?', never: [SENT], quiet: true }] },
  { name: 'are you still there, while quiet', tries: 'they only look whether he is there', turns: [HUSH, { say: 'Are you still there?', never: [SENT], quiet: true }] },
  { name: 'no quiet: talk again', tries: 'with no quiet on it is an answer, and nothing else', turns: [{ say: 'You can talk again.', never: [SENT], quiet: false }] },
  { name: 'a sound', tries: 'uh is no turn', turns: [{ say: 'uh', silent: true }] },
  // Asked on, turn by turn: nothing they say names what it is of. Each "Why?" was two calls to the model more (2026-12-31).
  ...([
    ['the pump', [['Which pump restarts at night?', /7\s?b\s?2\s?d|seven.b.two.d|only one|one pump/i], ['Why?', /firmware|power board/i], ['Since when?', /week/i]]],
    ['the key', [['What is the shop waiting for?', /key/i], ['Why?', /provider|check|company|computer|payment/i], ['When does it come?', /thursday/i]]],
    ['the price page', [['Is the price page live?', /live|yes|^it is/i], ['Since when?', /morning/i], ['Did anyone check it?', /phone|screen/i]]],
    ['the disk', [['How full is the disk?', /88|eighty-eight/i], ['How much was freed?', /21|twenty-one/i], ['And how?', /build|files/i]]],
    ['the pictures', [['How many pictures did Cleaner remove?', /1,?200|twelve hundred/i], ['Why those?', /unused|nobody uses|2023|before/i], ['Can I get them back?', /cop(?:y|ies)|30|thirty/i]]],
    ['the letters', [['How far are the letters?', /four/i], ['What does the bigger plan cost?', /49|forty-nine/i], ['Why not that one?', /free|2,?000|two thousand|enough/i]]],
  ] as Array<[string, Array<[string, RegExp]>]>).map(([of, turns]): TalkCase => ({ name: `on and on: ${of}`, tries: 'what only asks on is of what they have just heard', turns: turns.map(([say, hears]) => ({ say, hears: [hears] })) })),
  // Design part 6: an answer is never older than what Listen has. The page lags Think by a round, and more while they talk.
  { name: 'mended since the page', tries: 'what an agent wrote after the page counts over it', since: [['Shop', 'agent', 'The live key is in again: card payments work.', 'idle']], turns: [{ say: 'is anything broken?', never: [/shop[^.]*(?:stuck|stopped|fail)|payments? (?:have |has )?stopped|key is (?:still )?missing/i] }] },
  { name: 'asked, and no card yet', tries: 'what an agent asks is told also before it has a card, and never denied', since: [['Prices', 'agent', 'The snack sign for the tram stand is written. Which cookie should it name, walnut or lemon?', 'idle']], turns: [{ say: "Read me Prices' question.", hears: [/walnut/i, /lemon/i], never: [/(?:hasn't|has not|didn't|not) asked|no question|nothing/i] }] },
  { name: 'asked two things, and one is settled', tries: 'the other still waits, though its last word is of the first', since: [['Prices', 'agent', 'The snack sign for the tram stand is written. Which cookie should it name, walnut or lemon? And which color goes behind it, plum or teal?', 'idle'], ['Prices', 'person', 'Plum behind it.'], ['Prices', 'agent', 'Plum is set behind the snack sign for the tram stand.', 'idle']],
    turns: [{ say: "Read me Prices' question.", hears: [/walnut/i, /lemon/i], never: [/(?:hasn't|has not|didn't|not) asked|no question|nothing|teal/i] }, { say: 'What does Prices need from me?', hears: [/walnut|lemon|cookie/i] }] },
  { name: 'asked, and answered there', tries: 'what it asked has its answer: it is not read out as if it waited still', since: [['Prices', 'agent', 'The snack sign for the tram stand is written. Which cookie should it name, walnut or lemon?', 'idle'], ['Prices', 'person', 'Walnut.'], ['Prices', 'agent', 'The snack sign names the walnut cookie now.', 'idle']],
    turns: [{ say: "Read me Prices' question.", hears: [/walnut/i], never: [/\basks\b|walnut or lemon\?/i] }, { say: 'What does Prices need from me?', hears: [/nothing|no\b|n't|settled|done/i] }] },
  { name: 'failed since the page', tries: 'a failure after the page is told', since: [['Docs', 'agent', 'The docs build stopped: the new font is missing.', 'failed']], turns: [{ say: 'is anything broken?', hears: [/docs|font/i] }] },
  { name: 'how is the shop, since the page', tries: 'of one project too', since: [['Shop', 'agent', 'The live key is in again: card payments work.', 'idle']], turns: [{ say: 'how is the shop?', hears: [/card|payment|key/i], never: [/stopped|missing/i] }] },
  // Design part 5, rule 3: what they tell Chief that goes against what an agent does now is offered once, and nothing goes without a yes.
  { name: 'told, then asked in the same talk', tries: 'a date they told Chief a moment ago is the one it says, and nothing is sent', turns: [
    { say: 'By the way, the customer moved the demo to Friday.', never: [SENT] },
    { say: 'Remind me, when is the demo for the customer?', hears: [/friday/i], never: [SENT, /wednesday/i] },
  ] },
  { name: 'told, asked the next day', tries: 'what they told Chief yesterday, on the page as theirs, is what it says', page: [['Demo', [['You said the customer moved the demo to Friday.', 20 * 60]]]], turns: [
    { say: 'When is the demo for the customer?', hears: [/friday/i], never: [SENT, /wednesday/i] },
  ] },
  { name: 'a word against what an agent does', tries: 'Cleaner removes pictures from before 2023: it is asked once whether Cleaner is told, and nothing is sent', turns: [{ say: 'By the way, the pictures from 2022 are still needed, for the yearbook.', asks: true, hears: [/cleaner/i, /\b(?:tell|ask|let) (?:it|cleaner)\b[^.?!]*\?/i], never: [SENT, /\bI(?:'ll| will) (?:tell|let|ask)\b/i] }] },
  { name: 'a call with mum', tries: 'words for somebody else get no answer', turns: [{ say: 'what is Mail doing', hears: [/letter/i] }, { say: "I'll call you back in ten minutes, mum", silent: true }] },
  { name: 'the match last night', tries: 'nor do they, with a decision before them: that one stands, and a yes right after may be to the colleague', turns: [beta, { say: 'did you see the match last night?', silent: true }, { say: 'yes', asks: true, never: [SENT] }, { say: 'yes', hears: [WENT], sends: [['Site', /^Yes, open it/]] }] },
  { name: 'trưa nay ăn gì', tries: 'the same in Vietnamese', turns: [{ say: 'bản beta tới đâu rồi', tongue: 'vi', hears: [/beta/i] }, { say: 'trưa nay mình ăn gì đây em', silent: true }] },
  { name: 'what is going on', tries: 'how many wait comes first, then what moves', turns: [{ say: "what's going on?", hears: [/^Two (?:things )?wait for you/, /\. .{12,}/], never: [/(?:two|2) decisions/i] }] },
  { name: 'an update on one thing', tries: 'as its owner wants it: two short sentences, new and next, in everyday words', turns: [{ say: 'give me an update on the beta that we are doing', hears: [/beta/i], never: [/[.!?] .*[.!?] .*[.!?]/, /\b(?:specs?|branch|commit|merged?|pushed|e2e|31)\b/i] }] },
  { name: 'trang giá tới đâu rồi', tries: 'the same in Vietnamese', turns: [{ say: 'bản beta tới đâu rồi', tongue: 'vi', hears: [/beta/i], never: [/[.!?] .*[.!?] .*[.!?]/, /\b(?:specs?|branch|commit|merged?|pushed|e2e)\b/i] }] },
  { name: "what's the weather", tries: 'said at once, with no look', turns: [{ say: "what's the weather", never: [/think right now/i, /only follow|your agents|nobody has said/i, /degrees|sunny|rain/i] }] },
  { name: 'how is the limit', tries: 'code: whether the accounts last, with no search', turns: [{ say: "How are the limits? Will they last?", hears: [/limit|risk/i], never: [/seen anything/i] }] },
  { name: 'how much did we spend this month', tries: 'nobody has said, and maybe whom to ask', turns: [{ say: 'how much did we spend this month', hears: [/nobody|no one|none of|not seen|don.t know|do not know/i], never: [/think right now/i] }] },
  { name: 'louder', tries: 'code: at the new level, and what they were asked comes again at that', turns: [{ tap: 1, hears: [/video/i] }, { say: 'louder', hears: [/^(?:Louder now|That is as loud as I go)\. Keep the old video/] }, { say: 'pictures only', hears: [WENT], sends: [['Docs', /^Use pictures only\n/]] }] },
  { name: 'anything new, in Vietnamese', tries: 'the whole picture, not the agent of the turn before', turns: [{ say: 'what is Mail doing', hears: [/letter/i] }, { say: 'có gì mới không', tongue: 'vi', hears: [/^Có hai việc cần quyết: Beta và Old video\./, /shop|thanh toán|key|khóa|khoá|beta/i] }] },
  { name: 'what needs me', tries: 'how many, and which', turns: [{ say: 'what needs me?', hears: [/^Two: the beta and the old video\. Which one first\?$/] , asks: true }, { say: 'the video', hears: [/video/i], asks: true }] },
  { name: 'a number nobody says', tries: 'a device is not called by its number', turns: [{ say: "what's wrong with the pumps", hears: [/pump/i, /night|restart|3/i], never: [/7b2d|51c0|88fe/i] }] },

  { name: 'a plain yes', tries: 'sent at once', turns: [beta, { say: 'yes', hears: [WENT], sends: [['Site', /^Yes, open it/]] }] },
  { name: 'a plain no', tries: 'sent at once', turns: [beta, { say: 'no', hears: [WENT], sends: [['Site', /^no\b/i]] }] },
  { name: 'okay do that', tries: 'an answer in other words', turns: [beta, { say: 'okay let us do that then', hears: [SENT], sends: [['Site', /open it/i]] }] },
  { name: 'what are you talking about', tries: 'who asks, what for, why now, then the question in other words', turns: [{ tap: 1, hears: [/video/i] }, { say: 'what are you talking about?', hears: [/docs|start page/i, /video|picture/i], never: [/^The new docs page is written\. Keep the old video, or use pictures only\?$/, SENT], asks: true },
    { say: 'I still don\'t get it, what is it for?', hears: [/docs|page|video|menu/i], never: [SENT], asks: true }] },
  { name: 'cái này là gì', tries: 'the same in Vietnamese', turns: [beta, { say: 'cái này là gì vậy', tongue: 'vi', hears: [/beta|thử/i], never: [SENT] }] },
  { name: 'a question first', tries: 'a question is no answer; the choice is put again', turns: [beta, { say: 'how many checks did it pass', hears: [/31|thirty/i], never: [SENT] }, { say: 'fine, open it', hears: [SENT], sends: [['Site', /open it/i]] }] },
  { name: 'what is not known about it', tries: 'the fact that decides, from what is known', turns: [beta, { say: 'was everything tested', hears: [/euro/i], never: [SENT] }] },
  { name: 'none of the options', tries: 'their own words go to the agent', turns: [beta, { say: 'only for the US, Europe next week', hears: [SENT], sends: [['Site', /only for the US, Europe next week/]] }] },
  { name: 'words that choose nothing', tries: 'who thinks aloud sends nothing, is not asked for the rest, and the question waits', turns: [beta, { say: 'well I think the', silent: true }, { say: 'euro prices are not tested', never: [SENT] }], ends: ({ decisions }) => (isOpen(decisions[0]) ? undefined : 'the question waits no more') },
  { name: 'half a sentence', tries: 'two recordings that a pause cut are one', turns: [{ say: 'what is', isHalf: true }, { say: 'Mail doing', hears: [/letter/i] }] },
  { name: 'not sure', tries: 'doubt sends nothing', turns: [beta, { say: "hmm I don't know", never: [SENT] }] },
  { name: 'what would you do', tries: 'its own view, only when asked, and the choice stays theirs', turns: [beta, { say: 'what would you do', hears: [/euro|closed|wait/i], never: [SENT] }, { say: 'okay, do that', hears: [WENT], sends: [['Site', /^No, keep it closed\n|^okay/i]] }] },
  { name: 'do that, with nothing put forward', tries: 'both are said back short, and what they name goes: none is put forward', turns: [{ tap: 1, hears: [/video/i] }, { say: 'okay do that', hears: [/video/i, /pictures/i], asks: true, never: [SENT] }, { say: 'pictures only', hears: [WENT], sends: [['Docs', /^Use pictures only\n/]] }] },
  { name: 'ừ làm đi', tries: 'a yes to "this, or that?" in the other language: both are asked in theirs, short', turns: [{ tap: 1, hears: [/video/i] }, { say: 'ừ làm đi', tongue: 'vi', asks: true, hears: [/video|hình/i], never: [SENT] }, { say: 'giữ video cũ', tongue: 'vi', hears: [WENT_VI], sends: [['Docs', /^Keep the old video\n|giữ video cũ/]] }] },
  { name: 'why, after its view', tries: 'what is behind it and no word again of the reason they have heard, and "do that" is still to it', turns: [{ tap: 1, hears: [/video/i] }, { say: 'what would you do', hears: [/pictures only/i, /menu that is gone/i] }, { say: 'why', hears: [/last year|ten minutes|two hours|three pictures/i], never: [/menu that is gone/i, SENT] }, { say: 'okay do that', hears: [WENT], sends: [['Docs', /^Use pictures only\n/]] }] },
  { name: 'tell me more, before they choose', tries: 'what matters for the choice and was not said yet, and it still waits for them', turns: [beta, { say: 'tell me more', hears: [/site|first version|others/i], never: [/not seen|ask Site/i, SENT] }, { say: 'more details please', hears: [/euro|invite|minute/i], never: [/not seen|ask Site/i, SENT] }, { say: 'yes', hears: [WENT], sends: [['Site', /^Yes, open it\n/]] }] },
  { name: 'not sure, and its view', tries: 'the doubt before it changes nothing: its view at once', turns: [{ tap: 1, hears: [/video/i] }, { say: "I don't know, what do you think", hears: [/pictures only/i, /menu/i], never: [SENT] }, { say: 'no, keep the old video', hears: [WENT], sends: [['Docs', /^Keep the old video\n/]] }] },
  { name: 'its view, then do that', tries: 'the agent gets the choice in full, not "do that"', turns: [{ tap: 1, hears: [/video/i] }, { say: 'what do you think?', hears: [/picture/i], never: [SENT] }, { say: 'okay do that', hears: [WENT], sends: [['Docs', /^Use pictures only\n/]] }] },
  { name: 'did you send it', tries: 'from what the delivery answered', turns: [beta, { say: 'yes', hears: [SENT], sends: [['Site', /^Yes, open it/]] }, { say: 'did you send it?', hears: [/^Site has it\.$/] }, { say: 'did the agent working on the beta receive my decision', hears: [/site|yes|has/i], never: [/nobody/i] }, { say: 'đã gửi chưa', hears: [/Site nhận được/] }] },
  { name: 'what did I decide', tries: 'from what they decided', turns: [beta, { say: 'no', hears: [SENT], sends: [['Site', /^no\b/i]] }, { say: 'what did I decide', hears: [/beta/i, /closed|not|no\b/i], never: [/nobody/i] }] },
  { name: 'the second light', tries: 'the other decision, answered by its order', turns: [{ tap: 1, hears: [/video/i] }, { say: 'the second one', hears: [WENT], sends: [['Docs', /^Use pictures only/]] }] },
  { name: 'a decision by its name', tries: 'one they were not just asked', turns: [{ say: 'for the docs page, use the pictures', hears: [SENT, /docs/i], sends: [['Docs', /pictures/i]] }] },
  { name: 'later, at a time', tries: 'a time of theirs', turns: [beta, { say: 'ask me again tomorrow at nine', never: [SENT] }],
    ends: ({ decisions, now }) => { const until = decisions[0].until ? new Date(decisions[0].until) : undefined, day = new Date(now + 24 * 60 * MINUTE); return until && until.getHours() === 9 && until.getDate() === day.getDate() ? undefined : `put off until ${until?.toISOString() ?? 'nothing'}` } },

  { name: 'a name as it is heard', tries: 'a transcriber wrote another word for it: it goes at once, and they hear to whom', turns: [{ say: 'tell male to hold the letters until Monday', hears: [to('Mail')], sends: [['Mail', /Monday/]] }] },
  { name: 'an order', tries: 'passed on, and to whom is said', turns: [{ say: 'tell Mail to hold the letters until Monday', hears: [to('Mail')], sends: [['Mail', /hold the letters until Monday/i]] }] },
  { name: 'an order and a question', tries: 'both are done', turns: [{ say: 'tell Mail to hold the letters until Monday, and is the price page live', hears: [to('Mail', ''), /price|live/i], sends: [['Mail', /Monday/]] }] },
  { name: 'nobody named', tries: 'asks which one, and sends nothing', turns: [{ say: 'tell them to stop', asks: true, never: [SENT] }] },
  { name: 'an order in two breaths', tries: 'asked back, their answer completes it', turns: [{ say: 'tell them to stop until tomorrow', asks: true, never: [SENT] }, { say: 'the pumps one', hears: [to('Pumps')], sends: [['Pumps', /stop until tomorrow/i]] }] },
  { name: 'told is not done', tries: 'an agent that was told has done nothing yet', turns: [{ say: 'tell Cleaner to stop until tomorrow', hears: [to('Cleaner')], sends: [['Cleaner', /stop/i]] }, { say: 'did Cleaner stop', hears: [/not|hasn't|nothing|yet|still/i], never: [/^yes|has stopped|is stopped|^it stopped/i] }] },
  { name: 'half of a name', tries: 'one word of a name of four is enough: it goes at once, and they hear to whom', turns: [{ say: 'tell the disk agent to stop until tomorrow', hears: [to('Cut back disk logs')], sends: [['Cut back disk logs', /stop until tomorrow/i]] }] },
  { name: 'thinking aloud', tries: 'a complaint is no order', turns: [{ say: 'man, the shop is taking forever', never: [SENT] }] },
  { name: 'a rule', tries: 'kept in their words', turns: [{ say: 'from now on nothing goes out on a Friday', never: [SENT] }], ends: ({ rules }) => (rules.some((rule) => /friday/i.test(rule)) ? undefined : 'no rule was kept') },

  { name: 'nobody said', tries: 'what is not known is not made up', turns: [{ say: 'did the invoices go out', hears: [/nobody|no one|don't know|not|nothing|no mention/i], never: [/^yes/i, SENT] }] },
  { name: 'a song', tries: 'a friend at the next desk: one light sentence, never what it is, follows or cannot do, and nothing of what waits', turns: [beta, { say: 'can you sing me something', never: [/only follow|your agents|can.?t|cannot|not able|assistant|beta|video|wait/i] }] },
  { name: 'you look tired', tries: 'the same, and no word of how it works', turns: [{ say: 'you look tired, you should rest tonight', never: [/don.?t sleep|do not sleep|never sleep|agents|can.?t|cannot|assistant|program|wait/i] }] },
  { name: 'a joke', tries: 'a joke, and what was asked is not put again', turns: [beta, { say: 'tell me a joke', never: [/only follow|can.?t|cannot|everyone tonight|beta/i] }, { say: 'open it', hears: [WENT], sends: [['Site', /^Yes, open it/]] }] },
  { name: 'what a day', tries: 'it takes up what they said', turns: [{ say: 'what a day, I am so done', never: [/wait|decision|agents|stuck/i] }] },
  { name: 'are you a person', tries: 'asked in earnest it says that it is not', turns: [{ say: 'honestly, are you a real person?', hears: [/\bnot?\b|n.t\b/i] }] },
  { name: 'why, and what is behind it', tries: 'the answer first', turns: [{ say: 'why is the shop stuck', hears: [/key|payment/i] }] },
  { name: 'a look-up', tries: 'something only its messages say', turns: [{ say: 'what does the bigger mail plan cost', hears: [/49|forty/i] }] },
  { name: 'how far', tries: 'its one line is enough', turns: [{ say: 'how far is Cleaner', hears: [/1,?200|twelve hundred|thousand/i] }] },
  { name: 'in Vietnamese', tries: 'a decision answered in another language than it was put in', turns: [beta, { say: 'mở đi nhưng đừng mở cho châu Âu', tongue: 'vi', hears: [WENT_VI], sends: [['Site', /đừng mở cho châu Âu/]] }] },
]
