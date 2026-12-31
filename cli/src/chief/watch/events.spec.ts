import { describe, expect, it } from 'vitest'
import { decisionStep } from '../brain/steps.js'
import { wrote } from '../brain/watched.js'
import type { ChiefMessage, Decision, Step } from '../types.js'
import { actOf, Events, gistOf } from './events.js'
import { lastOf, madeOf, nearest, noteLines, plain, pointOf, saidIn, unnumbered } from './plain.js'
import type { Brief, ChiefEvent } from './protocol.js'
import { briefOf } from './watcher.js'

const NAMES: Record<string, string> = { a1: 'site', a2: 'docs', a3: 'shop', a4: 'api', a5: 'pump' }
const decision = (more: Partial<Decision> = {}): Decision => ({ id: 'd1-k3f', t: '', kind: 'ship', agent: 'a1', machine: 'm', message: 4, question: 'Open the beta tonight?', options: ['Yes', 'No'], facts: [], spoken: '[cheerful] The beta is ready. Open it tonight?', pick: 0, why: '', by: 'm', ...more })
let clock = 0
const at = (): string => new Date(Date.UTC(2026, 11, 29, 10) + (clock += 1_000)).toISOString()
const run = (bring: boolean, why: string) => ({ out: JSON.stringify({ bring, why }), ms: 900 })
/** The events of [steps], the oldest first, each as told: the first line of a step, then what was added to it. */
function joined(steps: Array<Partial<Step> & { id: string }>, { decisions = [decision()], live = [] as string[] } = {}): ChiefEvent[] {
  const briefs = new Map<string, Brief>()
  const events = new Events({ brief: (id) => briefs.get(id), decision: (id) => decisions.find((one) => one.id === id), name: (id) => NAMES[id] ?? id, isLive: (step) => live.includes(step.id), now: () => Date.UTC(2026, 11, 29, 10) + clock + 1_000 })
  for (const step of steps) {
    const had = briefs.get(step.id)
    briefs.set(step.id, { ...had ?? { at: step.at ?? at(), kind: 'fault', title: '' }, ...briefOf(step) } as Brief)
    events.add(briefs.get(step.id)!)
  }
  return [...events.newest()].reverse().flatMap((id) => events.get(id) ?? [])
}
const message = (id: string, agent: string, text: string, more: Partial<Step> = {}): Step => ({ id, at: at(), kind: 'message', title: `${NAMES[agent]} finished: x`, agent, in: `#3 person: go on\n\n#4 agent: ${text}`, code: ['It is looked at on its own now, three times side by side.'], ...more })
const look = (id: string, agent: string, from: string, ...runs: Array<ReturnType<typeof run>>): Step => ({ id, at: at(), kind: 'look', title: '', agent, from: [from], ms: 900, runs })

describe('an agent stopped', () => {
  it('is one event with what the looks made of it, and one quiet line when that is nothing', () => {
    expect(joined([message('m', 'a1', 'Done. All is pushed. Nothing is open.'), look('l', 'a1', 'm', run(false, 'It asks nothing.'), run(true, 'It may.'), run(false, 'Done.'))])).toEqual([{
      id: 'm', at: expect.any(String), in: { who: 'agent', agent: 'a1', name: 'site', text: 'All is pushed.' }, thoughts: [{ step: 'l', text: 'It asks nothing.', ms: 900, bring: [1, 3] }],
      did: [{ what: 'nothing', text: 'Nothing you need to decide.', step: 'l', at: expect.any(String) }], quiet: true, judged: 'l',
    }])
  })
  it('stands out when it was brought: the look, the check and the decision are all in it', () => {
    const [event] = joined([message('m', 'a1', 'It is ready. Should I open it tonight? I wait.'), look('l', 'a1', 'm', run(true, 'Only the person can weigh it.'), run(true, 'x'), run(false, 'y')),
      { id: 'c', kind: 'check', title: 'Checked site: nothing covers it', agent: 'a1', from: ['l'], ms: 300, runs: [{ out: '{"same":"","why":"d7 is about another thing."}', ms: 300 }] },
      { id: 'd', kind: 'decision', title: 'Opened d1-k3f for site: Open the beta tonight?', agent: 'a1', decision: 'd1-k3f', from: ['l', 'c'], code: ['x'] }])
    expect(event).toMatchObject({ in: { text: 'Should I open it tonight?' }, thoughts: [{ text: 'Only you can weigh it.', bring: [2, 3] }, { text: 'Another question is about another thing.' }], did: [{ what: 'brought', text: 'The beta is ready. Open it tonight?', agent: 'site' }], quiet: false, judged: 'd' })
  })
  it('has each vote with its reason, and the options with what Chief would pick and why; a quiet one has neither', () => {
    const none = { out: '', ms: 900, failed: 'timeout' }, picked = decision({ options: ['Tonight', 'After the sale'], pick: 1, why: 'The old one carried d1-k3f.' })
    const brings = [message('m', 'a1', 'Should I open it tonight?'), { ...look('l', 'a1', 'm', run(true, 'Only the person can weigh it.'), run(false, 'It could wait.')), runs: [run(true, 'Only the person can weigh it.'), run(true, 'It stopped.'), none] },
      { id: 'd', kind: 'decision' as const, title: 'Opened d1-k3f for site: Open the beta tonight?', agent: 'a1', decision: 'd1-k3f', from: ['l'] }]
    const [event] = joined(brings, { decisions: [picked] })
    expect(event!.thoughts[0]!.votes).toEqual([{ yes: true, why: 'Only you can weigh it.' }, { yes: true, why: 'It stopped.' }, { why: '' }])
    expect(event!.did[0]!.choice).toEqual({ options: ['Tonight', 'After the sale'], pick: 1, why: 'The old one carried “Open the beta tonight?”.' })
    // A pick that is none of them, and no reason: what is there.
    expect(joined(brings, { decisions: [decision({ pick: 7 })] })[0]!.did[0]!.choice).toEqual({ options: ['Yes', 'No'] })
    const [quiet] = joined([message('m', 'a1', 'All is pushed.'), look('l', 'a1', 'm', run(false, 'It asks nothing.'), run(true, 'It may.'), run(false, 'Done.'))])
    expect(quiet!.thoughts[0]).toEqual({ step: 'l', text: 'It asks nothing.', ms: 900, bring: [1, 3] })
  })
  it('has no vote of the call that found the words for a look', () => {
    const words = { out: '{"question": "Open it tonight?"}', ms: 1500, isWords: true as const }
    const [event] = joined([message('m', 'a1', 'Should I open it tonight?'), { ...look('l', 'a1', 'm', run(true, 'It stopped.')), runs: [run(true, 'It stopped.'), run(true, 'Yours.'), words] }, { id: 'd', kind: 'decision' as const, title: 'Opened d1-k3f for site: Open the beta tonight?', agent: 'a1', decision: 'd1-k3f', from: ['l'] }])
    expect(event!.thoughts[0]).toMatchObject({ bring: [2, 2], votes: [{ yes: true }, { yes: true }] })
    expect(event!.thoughts[0]!.votes).toHaveLength(2)
    expect(gistOf({ kind: 'look', runs: [run(true, 'It stopped.'), words] })).toBe('It stopped.')
  })
  it('has all the votes of a look that was asked in two rounds, and says which thought brought it', () => {
    const opened = (from: string) => ({ id: 'd', kind: 'decision' as const, title: 'Opened d1-k3f for site: Open the beta tonight?', agent: 'a1', decision: 'd1-k3f', from: [from] })
    const again = (from: string, ...runs: Array<ReturnType<typeof run>>): Step => ({ ...look('l2', 'a1', 'm', ...runs), from: ['m', from], ms: 400 })
    // The two differ, so a third is asked: one look, in two steps.
    const split = [message('m', 'a1', 'Should I open it tonight?'), look('l1', 'a1', 'm', run(true, 'It stopped.'), run(false, 'It could wait.')), again('l1', run(true, 'Only the person can weigh it.'))]
    const [event] = joined([...split, opened('l2')])
    expect(event!.thoughts).toEqual([{ step: 'l2', text: 'It stopped.', ms: 1300, bring: [2, 3], led: true, votes: [{ yes: true, why: 'It stopped.' }, { yes: false, why: 'It could wait.' }, { yes: true, why: 'Only you can weigh it.' }] }])
    expect(joined([...split.slice(0, 2), again('l1', run(false, 'It goes on.'))])[0]!.thoughts).toEqual([{ step: 'l2', text: 'It could wait.', ms: 1300, bring: [1, 3] }])
    // One that gave no answer was asked again: its answer stands in its place.
    const lost = { out: '', ms: 900, failed: 'timeout' }
    expect(joined([split[0]!, { ...split[1]!, runs: [run(true, 'It stopped.'), lost, lost] }, again('l1', run(true, 'Yours.'), run(false, 'No.')), opened('l2')])[0]!.thoughts[0]).toMatchObject({ bring: [2, 3], votes: [{ yes: true }, { yes: true }, { yes: false }] })
    // A second look at what was left is one of its own, and it is the one that brought it.
    const second = joined([split[0]!, look('l1', 'a1', 'm', run(false, 'a'), run(false, 'b')), again('m', run(true, 'It waits still.'), run(true, 'x'), run(true, 'y')), opened('l2')])[0]!
    expect(second.thoughts.map(({ bring, led }) => [bring, led])).toEqual([[[0, 2], undefined], [[3, 3], true]])
    // Think opened it itself, where the looks had left it.
    const think = joined([split[0]!, look('l1', 'a1', 'm', run(false, 'a'), run(false, 'b')), { id: 't', kind: 'think', title: 'Thought about site', from: ['l1'], ms: 5, runs: [{ out: 'Site: only the person can say which goes first.', ms: 5 }] }, opened('t')])[0]!
    expect(think.thoughts.map(({ led }) => led)).toEqual([undefined, true])
  })
  it('counts the votes as Chief did: one that did not count is no yes, one that was stopped is none, and a restart takes none anew', () => {
    const opened = (from: string) => ({ id: 'd', kind: 'decision' as const, title: 'Opened d1-k3f for site: Open the beta tonight?', agent: 'a1', decision: 'd1-k3f', from: [from] })
    const m = message('m', 'a1', 'Should I open it tonight?'), yes = run(true, 'It stopped.'), votes = (steps: Array<Partial<Step> & { id: string }>) => joined(steps).at(-1)!.thoughts.map((one) => [one.bring, one.votes?.map((vote) => vote.yes)])
    // Two said yes, and the second had no words of the person for it: so a third was asked.
    const doubted = { ...look('l1', 'a1', 'm', yes, run(true, 'They forbade it.')), code: ['Look 2 says it did what they forbade, but they never said "no".', 'The two differ, so a third is asked.'] }
    expect(votes([m, doubted, { ...look('l2', 'a1', 'm', yes), from: ['m', 'l1'] }, opened('l2')])).toEqual([[[2, 3], [true, false, true]]])
    expect(votes([m, { ...look('l1', 'a1', 'm', yes, yes), runs: [yes, yes, { out: '', ms: 3, failed: 'cancelled' }] }, opened('l1')])).toEqual([[[2, 2], [true, true]]])
    // The agent's words were told anew: the look that holds is of another event.
    expect(votes([m, look('l1', 'a1', 'm', yes, yes), message('n', 'a1', 'Should I open it tonight?'), { id: 'l2', kind: 'look', title: 'Looked at site: 2 of 2 would bring it, before the restart', agent: 'a1', from: ['n', 'l1'] }, opened('l2')])).toEqual([[[2, 2], [true, true]]])
  })
  it('says that one was taken back, and never that it still waits', () => {
    const brought = [message('m', 'a1', 'Should I open it tonight?'), look('l', 'a1', 'm', run(true, 'a'), run(true, 'b')), { id: 'd', kind: 'decision' as const, title: 'Opened d1-k3f: Open the beta tonight?', agent: 'a1', decision: 'd1-k3f', from: ['l'] }]
    for (const [title, says] of [['Took d1-k3f back: it is settled already', 'Taken back: It is settled already.'], ['Taken back: Open the beta tonight?', 'Taken back: Open the beta tonight?']]) {
      expect(joined([...brought, { id: 'b', kind: 'decision', title, agent: 'a1', decision: 'd1-k3f', from: ['l'] }])[0]!.did.map((one) => [one.what, one.text])).toEqual([['brought', 'The beta is ready. Open it tonight?'], ['nothing', says]])
    }
  })
  it('gives the whole of a reason of 300 letters', () => {
    const why = `It reports ${'one more finished part and '.repeat(11)}asks nothing.`
    expect(why.length).toBeGreaterThan(300)
    expect(joined([message('m', 'a1', 'All is pushed.'), look('l', 'a1', 'm', run(false, why))])[0]!.thoughts[0]!.text).toBe(why)
  })
  it('says why it was not looked at, and that it is being read, thought about, or got no answer', () => {
    expect(joined([message('m', 'a1', 'Done.', { code: ['Someone wrote to it last, so its end is not looked at: it is news for the page.'] })])[0]!.did[0]!.text).toBe('Nothing: someone had answered it already.')
    expect(joined([message('m', 'a1', 'Done.')])[0]).toMatchObject({ now: 'reading', did: [] })
    expect(joined([message('m', 'a1', 'Done.'), { id: 'l', kind: 'look', title: 'Looking', from: ['m'] }], { live: ['l'] })[0]).toMatchObject({ now: 'thinking', thoughts: [{ step: 'l', text: '' }], did: [] })
    expect(joined([message('m', 'a1', 'Done.'), { ...look('l', 'a1', 'm'), runs: [{ out: '', ms: 1, failed: 'timeout' }] }])[0]!.thoughts[0]).toMatchObject({ failed: true, text: 'No answer came.' })
  })
  it('has the turn of Think that was told of it alone; one told of several is news of them, with what it noted', () => {
    const events = joined([message('m1', 'a1', 'One.'), look('l1', 'a1', 'm1', run(false, 'a')), message('m2', 'a2', 'Two.'), look('l2', 'a2', 'm2', run(false, 'b')), message('m3', 'a3', 'x'), message('m4', 'a4', 'x'), message('m5', 'a5', 'x'),
      { id: 't1', kind: 'think', title: '', from: ['l1'], ms: 1, runs: [{ thought: 'x', out: 'One line, no tool.', ms: 1 }], }, { id: 't1', title: 'Thought about site', runs: [{ thought: 'x', out: 'One line, no tool.', ms: 1 }] }, { id: 't2', kind: 'think', title: '', from: ['l1', 'l2', 'm3', 'm4', 'm5'], ms: 1 }, { id: 't2', title: 'Thought about site, docs and 3 more', runs: [{ out: 'I should stop.\n- **Site**: the page is live since #12.\nDocs: only the person can say.\nShop: waits.\nApi: done.', ms: 1 }] },
      { id: 'p0', kind: 'page', title: 'Wrote the page: shop', from: ['t1'], in: 'The shop is open (29 Dec 13:00)\nNext: the sale (29 Dec 13:00)' },
      { id: 'p', kind: 'page', title: 'Wrote the page: shop', from: ['t2'], in: '- The shop is open (29 Dec 14:00)\n- the pump lost power at 10:03 and is back (29 Dec 14:02)\n- Next: the sale (29 Dec 14:02)\n- One more (29 Dec 14:02)' }, { id: 'p2', kind: 'page', title: 'Wrote the page: shop', from: ['t2'], in: 'The shop is open (29 Dec 14:00)' }])
    expect(events[0]!.thoughts.map((one) => one.text)).toEqual(['A.', 'Nothing new for you in this.'])
    expect(events[0]!.did[0]!.text).toBe('Shop: The shop is open. And 1 more.')
    expect(events.at(-1)!.thoughts).toEqual([{ step: 't2', text: 'Site: the page is live. Docs: only you can say.', more: 2, ms: 1 }])
    expect(events.at(-1)).toMatchObject({ in: { who: 'news', text: 'site, docs, shop and 2 more', more: 2 }, did: [{ what: 'noted', text: 'Shop: The pump lost power at 10:03 and is back. And 1 more.' }], quiet: true })
  })
})

describe('its own ideas', () => {
  const thought = { id: 'i', kind: 'think' as const, title: 'Ideas: Size on the page, Lost orders', ms: 400_000, runs: [
    { out: 'They want to sell more. One: tell people their size.', ms: 1 },
    { out: JSON.stringify({ ideas: [{ topic: 'Size on the page', spoken: 'The page could tell people their size. Shall I have shop try that?' }, { topic: 'Lost orders', spoken: 'A slow card loses orders. Shall I ask shop to end that?' }] }), thought: 'Let me write the JSON.', ms: 1 },
  ] }
  const held = (id: string, title: string, is: string) => ({ id, kind: 'check' as const, title, agent: 'a3', from: ['i'], runs: [{ out: JSON.stringify({ true: true, is, taken: false, same: true }), thought: 'JSON.', ms: 9 }] })
  it('are one event: what it thought up, how each stands, and the one that is brought', () => {
    const [event, ...others] = joined([thought, held('c1', 'Dropped: Lost orders', 'Shop mended it at 9:40.'), held('c2', 'Worth bringing: Size on the page', 'Nobody has written of it.'),
      { id: 'd', kind: 'decision', title: 'An idea of its own, d1-k3f: Size on the page', agent: 'a3', decision: 'd1-k3f', from: ['i'], code: ['x'] }], { decisions: [decision({ spoken: 'The page could tell people their size. Shall I have shop try that?' })] })
    expect(others).toEqual([])
    expect(event!.in).toEqual({ who: 'chief', text: 'Time to think up something new.' })
    expect(event!.thoughts.map((one) => one.text)).toEqual(['Size on the page: The page could tell people their size. Shall I have shop try that? Lost orders: A slow card loses orders. Shall I ask shop to end that?', 'Shop mended it at 9:40.', 'Nobody has written of it.'])
    expect(event).toMatchObject({ did: [{ what: 'brought', text: 'The page could tell people their size. Shall I have shop try that?' }], quiet: false })
  })
  it('are a quiet line where nothing was good enough, and are seen while it thinks', () => {
    expect(joined([{ id: 'i', kind: 'think', title: 'Ideas: nothing to bring', runs: [{ out: '{"ideas": []}', ms: 1 }] }])[0]).toMatchObject({ in: { who: 'chief' }, did: [{ what: 'nothing' }], quiet: true })
    expect(joined([{ id: 'i', kind: 'think', title: 'Ideas: thinking for itself' }], { live: ['i'] })[0]).toMatchObject({ now: 'thinking', in: { who: 'chief', text: 'Time to think up something new.' } })
  })
})

describe('the person', () => {
  const opened: Array<Partial<Step> & { id: string }> = [message('m', 'a1', 'Open it?'), look('l', 'a1', 'm', run(true, 'x'), run(true, 'x')), { id: 'd', kind: 'decision', title: 'Opened d1-k3f for site: Open the beta tonight?', agent: 'a1', decision: 'd1-k3f', from: ['l'] }]
  it('answers in an event of its own that names what it answers, with what was sent, whether it arrived, and what was said', () => {
    const events = joined([...opened, { id: 'q', kind: 'said', title: 'Said: Open it?', in: 'Open it?', decision: 'd1-k3f', from: ['d'] }, { id: 'h', kind: 'heard', title: 'Listening' },
      { id: 'h', title: 'They said: yes, but not in Europe', in: 'yes, but not in Europe', decision: 'd1-k3f', from: ['q'], ms: 900, talk: 'c1' },
      { id: 't', kind: 'talk', title: 'Answering', from: ['h'], decision: 'd1-k3f', ms: 900, runs: [{ thought: 'They want it, with a limit.', out: '<say>Okay.</say>', ms: 900 }] },
      { id: 's', kind: 'sent', title: 'site took it', agent: 'a1', decision: 'd1-k3f', from: ['t'], in: 'Yes, but not in Europe\n\nThat is my answer to "Open it?"', ms: 300 },
      { id: 'dd', kind: 'decision', title: 'They decided for site: "Yes"', agent: 'a1', decision: 'd1-k3f', from: ['s'] }, { id: 'o', kind: 'said', title: 'Said: [warm] Sent.', in: '[warm] Sent.', from: ['t'], decision: 'd1-k3f', ms: 900 }])
    expect(events).toHaveLength(2)
    expect(events[0]!.did.map((one) => one.what)).toEqual(['brought', 'said'])
    expect(events[1]).toMatchObject({ in: { who: 'you', text: 'yes, but not in Europe' }, answers: { id: 'm', text: 'Open the beta tonight?' }, talk: 'c1', thoughts: [{ text: 'They want it, with a limit.' }], did: [{ what: 'sent', text: 'Yes, but not in Europe', arrived: true }, { what: 'said', text: 'Sent.' }], quiet: false, judged: 'o' })
  })
  it('hears what became of words that did not arrive, or are on their way', () => {
    const sent = (title: string, live: string[] = []) => joined([{ id: 'h', kind: 'heard', title: '', in: 'go', ms: 1 }, { id: 's', kind: 'sent', title, agent: 'a1', from: ['h'], in: 'go' }], { live })[0]!
    expect(sent('site did not take it').did[0]).toMatchObject({ arrived: false })
    expect(sent('site is busy, and gets it when its turn ends').did[0]).not.toHaveProperty('arrived')
    expect(sent('Sending to site', ['s'])).toMatchObject({ now: 'sending', did: [{ what: 'sent' }] })
  })
  it('typed to the agent, touched the Pro, was not meant, or opened the microphone on silence', () => {
    const typed = joined([...opened, { id: 'k', kind: 'decision', ...decisionStep(decision({ how: 'typed', words: 'open it' }), decision(), (id) => NAMES[id]!)!, agent: 'a1', decision: 'd1-k3f', from: ['d'] }], { decisions: [decision({ how: 'typed', words: 'open it' })] })
    expect(typed[1]).toMatchObject({ in: { who: 'you', name: 'site', text: 'open it' }, answers: { id: 'm' }, did: [{ what: 'closed', text: 'It no longer waits for you: Open the beta tonight?' }], quiet: false })
    expect(joined([{ id: 't', kind: 'touch', title: 'Tapped the light', code: ['0 decisions wait'] }])[0]).toMatchObject({ in: { who: 'pro', text: 'You tapped the light.' }, quiet: true })
    expect(joined([{ id: 'h', kind: 'heard', title: 'They said: pass the salt', in: 'pass the salt', ms: 1, code: ['it was not for Chief'] }])[0]).toMatchObject({ did: [{ what: 'nothing' }], quiet: true })
    expect(joined([{ id: 'h', kind: 'heard', title: 'Heard nothing', ms: 900 }])).toEqual([])
    expect(joined([{ id: 'h', kind: 'heard', title: 'Listening' }], { live: ['h'] })[0]).toMatchObject({ in: { who: 'you', text: '' }, now: 'reading', quiet: false })
  })
  it('is answered by code with the rule that held as its thought, and a dropped pause is none', () => {
    const [event] = joined([{ id: 'h', kind: 'heard', title: '', in: 'yes', ms: 1, code: ['that is the option "Yes" of what they were just asked', 'no model was asked'] }, { id: 'x', kind: 'said', title: 'Said: Sent.', in: 'Sent.', from: ['h'] }])
    expect(event!.thoughts).toEqual([{ step: 'h', text: 'That is the option "Yes" of what you were just asked.', ms: 0 }])
    expect(joined([{ id: 'h', kind: 'heard', title: '', in: 'yes', ms: 1 }, { id: 't', kind: 'talk', title: '', early: 'dropped', from: ['h'], ms: 1, runs: [{ thought: 'no', out: '', ms: 1 }] }])[0]!.thoughts).toEqual([])
  })
})

describe('Chief', () => {
  it('begins a talk, says why it did not, and loses its way in words a person can read', () => {
    expect(joined([{ id: 'c', kind: 'conversation', title: 'Chief began', began: 'chief', code: ['the phone prices came up while they were there', 'nobody spoke'] }, { id: 's', kind: 'said', title: '', in: 'Got a minute?', from: ['c'], talk: 'c' }])[0]).toMatchObject({ in: { who: 'chief', text: 'The phone prices came up while you were there.' }, talk: 'c', did: [{ what: 'said', text: 'Got a minute?' }], quiet: false })
    expect(joined([{ id: 'c', kind: 'conversation', title: 'They began to talk', began: 'person' }])).toEqual([])
    expect(joined([{ id: 'f', kind: 'fault', title: 'The model did not answer in time' }])[0]).toMatchObject({ in: { who: 'chief', text: 'Something went wrong.' }, did: [{ what: 'failed', text: 'The model did not answer in time.' }], quiet: false })
    const [event] = joined([message('m', 'a1', 'Open it?'), { id: 'd', kind: 'decision', title: 'Opened d1-k3f: x', agent: 'a1', decision: 'd1-k3f', from: ['m'] }, { id: 'h', kind: 'held', title: '', decision: 'd1-k3f', code: ['they were talking'] }])
    expect(event!.did[1]).toMatchObject({ what: 'waits', text: 'It did not speak up: You were talking.' })
  })
  it('says on the first event of a talk who began it and why, and on its last how it ended', () => {
    const talk: Array<Partial<Step> & { id: string }> = [{ id: 'c', kind: 'conversation', title: 'They began to talk', began: 'person', code: ['they tapped the light'] }, { id: 't', kind: 'touch', title: 'Tapped the light', talk: 'c' },
      { id: 'h', kind: 'heard', title: 'Listening' }, { id: 'h', title: '', in: 'what is new', ms: 1, talk: 'c' }, { id: 's', kind: 'said', title: '', in: 'Two are done.', from: ['h'], talk: 'c', ms: 1 }, { id: 'h2', kind: 'heard', title: '', in: 'thanks, bye', ms: 1, talk: 'c' }]
    expect(joined(talk).map(({ talk: id, talkBegan, talkWhy, talkEnds }) => [id, talkBegan, talkWhy, talkEnds])).toEqual([['c', 'you', 'You tapped the light.', undefined], ['c', undefined, undefined, undefined], ['c', undefined, undefined, undefined]])
    expect(joined([...talk, { id: 'c', ended: 'goodbye', ms: 9 }]).map((event) => event.talkEnds)).toEqual([undefined, undefined, 'goodbye'])
    for (const [ended, ends] of [['touch', 'tap'], ['later', 'goodbye'], ['elsewhere', 'lost'], ['silence', 'silence']] as const) {
      expect(joined([{ id: 'c', kind: 'conversation', title: '', began: 'chief', code: ['the phone prices'], ended }])).toMatchObject([{ talkBegan: 'chief', talkWhy: 'The phone prices.', talkEnds: ends }])
    }
  })
  it('looked back over what was there before it: one quiet line', () => {
    expect(joined([{ id: 'p', kind: 'think', title: 'Looked back: 51 calls you made before', ms: 3_600_000 }])).toMatchObject([{ in: { who: 'chief', text: 'Looked back: 51 calls you made before.' }, thoughts: [], did: [{ what: 'nothing' }], quiet: true }])
  })
  it('says that the Pro is there or away, and did nothing for it', () => {
    expect(joined([{ id: 'a', kind: 'touch', title: 'A Pro is there' }, { id: 'b', kind: 'touch', title: 'No Pro is there' }])).toMatchObject([{ in: { who: 'pro', text: 'Your Pro is connected.' }, did: [], quiet: true }, { in: { text: 'Your Pro is away.' }, did: [], quiet: true }])
  })
  it('closes one by what the agent wrote since, in the event of those words', () => {
    const events = joined([message('m', 'a1', 'Open it?'), { id: 'd', kind: 'decision', title: 'Opened d1-k3f: x', agent: 'a1', decision: 'd1-k3f', from: ['m'] }, message('m2', 'a1', 'I kept it closed.'), { id: 'z', kind: 'decision', title: 'No longer waits: Open the beta tonight?', agent: 'a1', decision: 'd1-k3f', from: ['d'] }])
    expect(events[1]).toMatchObject({ in: { text: 'I kept it closed.' }, did: [{ what: 'closed' }], quiet: true })
  })
  it('knows each title its parts give a decision', () => {
    const name = (id: string) => NAMES[id]!
    for (const [now, before, act] of [[decision({ how: 'said', call: 0 }), decision(), 'decided'], [decision({ how: 'typed', call: 0 }), decision(), 'typed'], [decision({ how: 'later', until: '2026-12-29T12:00:00Z' }), decision(), 'later'], [decision(), decision({ how: 'later' }), 'back']] as const) expect(actOf(decisionStep(now, before, name)!.title)).toBe(act)
    expect(actOf(decisionStep(decision({ how: 'moved_on' }), decision(), name, 'x')!.title)).toBe('closed')
    expect(actOf(decisionStep(decision(), undefined, name, 'x')!.title)).toBe('opened')
  })
})

it('shows of one that was brought the sentence nearest to its question, and of an answer what it thought beside it', () => {
  const said = 'Jessica it is, with emotions on each reply. The Decisions screen shows eight rows. It could open on the light instead of the list. Shall I go on?'
  const steps = [message('m', 'a1', said), { id: 'd', kind: 'decision' as const, title: 'Opened d2: x', agent: 'a1', decision: 'd2', from: ['m'] }]
  expect(joined(steps, { decisions: [decision({ id: 'd2', question: 'Open the Decisions screen on the light or on the list?', spoken: 'x' })] })[0]!.in.text).toBe('It could open on the light instead of the list.')
  expect(joined(steps, { decisions: [decision({ id: 'd2', question: 'Zebra?', spoken: 'x' })] })[0]!.in.text).toBe('Shall I go on?')
  const answer = (out: string) => joined([{ id: 'h', kind: 'heard', title: '', in: 'hi', ms: 1 }, { id: 't', kind: 'talk', title: '', from: ['h'], ms: 1, runs: [{ out, ms: 1 }] }])[0]!.thoughts[0]!.text
  expect(answer('They greet me. So I greet them back. <say>Hello.</say>')).toBe('So I greet them back.')
  expect(answer('<say>[warm] Hello.</say>')).toBe('It answered at once.')
})

describe('plain words', () => {
  it('has the point of what an agent wrote: its question, else the first sentence that says something', () => {
    const news = [{ n: 3, at: '', from: 'person', text: 'why?' }, { n: 4, at: '', from: 'agent', text: 'Done.\n\n## All three jobs are **pushed**\n\n| a | b |\n|---|---|\n\n```\ncode?\n```\nMy watch on #13122 is running.' }] as ChiefMessage[]
    expect(gistOf({ kind: 'message', in: wrote(news) })).toBe('All three jobs are pushed.')
    expect(pointOf('Two ways:\n1. Fast\n2. Slow\n\nWhich one do you want? I have not begun.')).toBe('Which one do you want?')
    expect(pointOf('Understood. Will do.\nThe pump is back since ten.')).toBe('The pump is back since ten.')
    expect(pointOf('Xong rồi. Đã đẩy lên nhánh chính.')).toBe('Đã đẩy lên nhánh chính.')
    expect(pointOf('Done.')).toBe('Done.')
    expect(pointOf('')).toBe('')
    expect(pointOf('Gardener 4, 29 Dec, 11:41.\n\nThe second pump is back.')).toBe('The second pump is back.')
    expect(pointOf('It may be 11:41 now.')).toBe('It may be 11:41 now.')
    expect(gistOf({ kind: 'message', in: '#548 person: go on\n\n#549 tool: Bash: cd x' })).toBe('It used tools and wrote nothing.')
    expect(gistOf({ kind: 'message', in: '#548 other: [m5c7 from docs] hello' })).toBe('It wrote nothing.')
    expect(lastOf('First.\n\nSo I would leave it.')).toBe('So I would leave it.')
  })
  it.each([
    ['My watch on #13122 is running.', 'My watch is running.'], ['PR #12 is merged.', 'PR is merged.'], ['#881 is ready to merge.', 'It is ready to merge.'], ['Merged #12, #13 and #14 at commit 948f804f7d.', 'Merged.'],
    ['Posted as message 8175171878 and pushed.', 'Posted and pushed.'], ['All three jobs (#1, #2) are pushed.', 'All three jobs are pushed.'], ['[The plan](docs/x.md) is ready.', 'The plan is ready.'], ['The note is in docs/launch.md.', 'The note is in launch.md.'],
    ['Fixed it in src/a/b.ts and src/c.ts (commit abc1234).', 'Fixed it.'], ['Version 3.2 of 12,000 photos in 2026 is out, for 3 pumps.', 'Version 3.2 of 12,000 photos in 2026 is out, for 3 pumps.'], ['It affects facade and decade, 50/50 and/or more.', 'It affects facade and decade, 50/50 and/or more.'],
  ])('leaves numbers of things out: %s', (text, bare) => { expect(unnumbered(text)).toBe(bare) })
  it('says of a turn where its time went, and which part took more than twice its middle', () => {
    const on = (ms: number): string => new Date(Date.UTC(2026, 11, 29, 9) + ms).toISOString()
    const turns = (thought: number[]): Step[] => thought.flatMap((ms, i) => {
      const from = i * 60_000
      return [{ id: `h${i}`, kind: 'heard', at: on(from), title: '', in: 'hi', ms: 1_300, spent: [{ what: 'They spoke', ms: 1_000 }, { what: 'Their words made out', ms: 300 }] },
        { id: `t${i}`, kind: 'talk', at: on(from + 1_300), title: '', from: [`h${i}`], ms, runs: [{ out: 'Fine.', ms, first: ms }] },
        { id: `s${i}`, kind: 'said', at: on(from + 1_300 + ms), title: '', in: 'Fine.', from: [`t${i}`], ms: 900, spent: [{ what: 'Its voice made', ms: 200 }, { what: 'Sent to the Pro', ms: 100 }] }]
    })
    const took = (thought: number[]) => joined(turns(thought)).at(-1)!.took
    expect(took([2_100])).toEqual([{ what: 'heard', ms: 300 }, { what: 'thought', ms: 2_100 }, { what: 'voice', ms: 300 }])
    // Not before there are enough to know its middle by.
    expect(took([1_000, 1_000, 5_000])![1]).not.toHaveProperty('slow')
    expect(took([1_000, 1_000, 1_100, 1_000, 1_000, 5_000])).toEqual([{ what: 'heard', ms: 300 }, { what: 'thought', ms: 5_000, slow: true }, { what: 'voice', ms: 300 }])
    expect(took([1_000, 1_000, 1_100, 1_000, 1_000, 1_900])![1]).not.toHaveProperty('slow')
  })
  it.each(Object.entries({
    addresses: 'https://a.co/b,'.repeat(2_500), numbers: '#1 '.repeat(5_000), 'numbers and commas': '#1,'.repeat(5_000), slashes: 'a/'.repeat(5_000), dots: 'a.'.repeat(10_000), hyphens: 'a-'.repeat(9_000), blanks: `x${' '.repeat(30_000)}y z.`, stars: '*'.repeat(30_000), brackets: '['.repeat(30_000), rounds: '( '.repeat(10_000), words: 'in the '.repeat(4_000), lines: `a${'\n'.repeat(50_000)}b c d`, letters: 'a1'.repeat(20_000),
  }))('takes no longer than a moment for a text of %s', (_, text) => {
    const began = performance.now()
    pointOf(text); plain(text, { they: true }); noteLines(text); madeOf(text); lastOf(text); nearest(saidIn(text), text.slice(0, 500))
    expect(performance.now() - began).toBeLessThan(1_000)
  })
  it('names no id and no part, and speaks to the person', () => {
    const question = (id: string) => (id === 'd1-k3f' ? 'Open it?' : undefined)
    expect(plain('It is the same as d1-k3f, see #548.', { question })).toBe('It is the same as “Open it?”.')
    expect(plain("It is the person's to settle: only the person's own word counts, and the person has not said.")).toBe('It is yours to settle: only your own word counts, and you have not said.')
    expect(plain('they said later, so nothing for an hour', { they: true })).toBe('You said later, so nothing for an hour.')
    expect(plain('They all pass')).toBe('They all pass.')
    // All of a sentence or none of it.
    expect(plain('The person is at the desk and only their hands can do either step. They all pass.')).toBe('You are at the desk and only your hands can do either step. They all pass.')
    expect(plain('The person told both agents that their work can wait.')).toBe('The person told both agents that their work can wait.')
    expect(plain('You are at the desk and only you can do it.')).toBe('You are at the desk and only you can do it.')
  })
})
