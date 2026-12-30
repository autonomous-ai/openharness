/**
 * A made-up Chief to watch: agents, looks, decisions and talk of made-up work, in the form Chief's own parts write them.
 * The tests drive the page on it.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChiefAgent, Decision, Step } from '../../types.js'
import { stepsFolder, tellRunning } from '../store.js'

const NAMES = ['checkout', 'store release', 'photo import', 'nightly export', 'docs links', 'onboarding', 'dark mode', 'windows installer', 'pricing page', 'billing', 'search rewrite', 'api cleanup', 'mobile login', 'storage', 'i18n sweep', 'thumbs', 'saved items', 'launch lead', 'price cache', 'banner', 'crm connector', 'upload test', 'invoice rounding', 'booking backend']
const REPORT = (name: string, i: number): string => `The ${name} work is done and pushed.\n\n**Changes**\n- Moved the slow part off the main thread\n- Added \`retry\` with a limit of ${3 + i % 4}\n- Kept the old path behind a flag\n\n**Checks**\n| Suite | Result |\n|---|---|\n| unit | ${200 + i} passed |\n| end to end | ${10 + i % 9} passed |\n\n\`\`\`ts\nexport const limit = ${3 + i % 4}\n\`\`\`\n\nNothing is left open. I will pick up the next item on the list.`
const ASKS = (name: string): string => `The ${name} is ready on staging and every check is green.\n\nProduction is untouched. The weekend sale opens **Friday at 09:00**, and the old version is the one that carried the last sale.\n\nShould I put this live today, or hold it until the sale is over?`

export interface Made { folder: string; steps: Step[]; agents: ChiefAgent[]; decisions: Decision[]; more(count: number): Step[] }

/** [count] steps up to [now], some hours of them. */
export function makeSteps({ count = 300, now = Date.now(), over = 10 * 3_600_000, folder = mkdtempSync(join(tmpdir(), 'chief-made-')) } = {}): Made {
  let seed = 7
  const chance = (): number => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 }
  const agents = NAMES.map((name, i): ChiefAgent => ({
    id: `agent-${i}`, machine: `machine-${i % 3}`, machineName: ['Studio', 'Laptop', 'Build box'][i % 3]!, name, engine: ['Claude Code', 'Codex', 'Cursor'][i % 3]!, folder: name.replace(/ /g, '-'),
    state: i % 6 === 5 ? 'working' : 'idle', last: 4, answered: 2, person: 2, personAt: new Date(now - 3_600_000).toISOString(), at: new Date(now - over).toISOString(),
  }))
  const steps: Step[] = [], decisions: Decision[] = [], waits: Decision[] = []
  let n = 0, clock = now - over
  const put = (step: Omit<Step, 'id' | 'at'>, after = 0): string => { const id = `s-${(n += 1).toString(36)}`; steps.push({ id, at: new Date(clock + after).toISOString(), ...step }); return id }
  const round = (): void => {
    const agent = agents[Math.floor(chance() * agents.length)]!, { name } = agent, i = n
    const kind = chance(), asks = kind > 0.96, split = kind > 0.88 && !asks, text = asks ? ASKS(name) : REPORT(name, i)
    agent.at = new Date(clock).toISOString()
    const message = put({ kind: 'message', title: `${name} finished: ${text.split('\n')[0]}`, agent: agent.id, in: text, code: ['It is looked at on its own now, three times side by side.'] })
    const answer = (bring: boolean, k: number): string => JSON.stringify(bring
      ? { asks: 'Whether it goes live before the sale or after it.', if_silent: 'It stays on staging, and the sale runs on the old version.', bring, why: ['It asks for a release with a real date, and only the person can weigh the sale.', 'A release before a sale cannot be taken back quietly.', 'The agent stopped and waits for a yes.'][k], question: `Put the ${name} live before the sale?`, options: k === 2 ? ['Today', 'After the sale', 'Only for staff'] : ['Today', 'After the sale'], pick: k === 2 ? 0 : 1, pick_why: 'The old one carried the last sale.', kind: k === 1 ? 'order' : 'ship', spoken: `The ${name} is ready. Put it live today, or after the sale?`, facts: ['The sale opens Friday at 09:00.', 'Every check is green on staging.'] }
      : { asks: '', if_silent: 'Nothing changes: the work is pushed.', bring, why: ['It reports finished work and asks nothing.', 'All of it was asked for, and it is done.', 'Nothing in it is the person\'s to settle.'][k] })
    const runs = [0, 1, 2].map((k) => ({ thought: `The agent ${name} says its work is ${asks ? 'ready but not live' : 'done and pushed'}.\n\nWho decides this? ${asks || (split && k === 1) ? 'The date of the sale is the person\'s own, and nothing they said settles it. The agent cannot know which risk they prefer.' : 'Nobody has to: it was told to do it and it did.'}\n\nWhat if nobody answers? ${asks ? 'It waits, and the sale opens on the old version. That is a choice too, made by nobody.' : 'The next item starts by itself.'}\n\nSo I would ${asks || (split && k === 1) ? 'bring it' : 'leave it'}.`, out: answer(asks || (split && k === 1), k), ms: 5_000 + Math.floor(chance() * 9_000), tokens: 600 + Math.floor(chance() * 1_500) }))
    const yes = asks ? 3 : split ? 1 : 0
    const look = put({ kind: 'look', title: `Looked at ${name}: ${yes} of 3 would bring it`, agent: agent.id, from: [message], prompt: 'think-look', ms: Math.max(...runs.map((run) => run.ms)), runs,
      in: `It is Tuesday, 29 Dec 14:30.\n\nHow the person wants things done, in their own words:\n- Merge what is green, do not ask me\n\n=== ${name} · ${agent.engine} on ${agent.machineName}, folder ${agent.folder}\nfinished its turn and waits, 1 min\nWhat it was asked before:\n#2 · 29 Dec 12:01 · THE PERSON:\n| Get the ${name} into shape this week.\nNew:\n#3 · 29 Dec 14:20 · call: Bash: npm test\n#4 · 29 Dec 14:28 · the agent:\n${text.split('\n').map((line) => `| ${line}`).join('\n')}`,
      code: [yes >= 2 ? `${yes} of 3 would bring it, and it takes 2: it is the person's to decide.` : `${yes} of 3 would bring it, and it takes 2: it is left alone.`, ...(yes === 1 ? ['It is told to Think as news, with what the one look said.'] : [])] }, 400)
    if (asks) {
      const id = `d${decisions.length + 1}-k3f`
      const decision: Decision = { id, t: new Date(clock + 15_000).toISOString(), kind: 'ship', agent: agent.id, machine: agent.machine, message: 4, question: `Put the ${name} live before the sale?`, options: ['Today', 'After the sale'], facts: ['The sale opens Friday at 09:00.', 'Every check is green on staging.'], spoken: `The ${name} is ready. Put it live today, or after the sale?`, pick: 1, why: 'The old one carried the last sale.', by: 'qwen' }
      put({ kind: 'decision', title: `Opened ${id}: ${decision.question}`, agent: agent.id, decision: id, from: [look], code: [`In the words of look 1, the plainest of the three.`, `They hear: "${decision.spoken}"`] }, 15_000)
      if (clock < now - over / 12) {
        const touch = put({ kind: 'touch', title: 'Tapped the light', code: ['1 decision waits'] }, 60_000)
        const said = put({ kind: 'said', title: `Said: ${decision.spoken}`, in: decision.spoken, decision: id, from: [touch], ms: 4_100, code: ['they heard it to its end'] }, 61_000)
        const heard = put({ kind: 'heard', title: 'They said: after the sale, and tell them to write a note about it', in: 'after the sale, and tell them to write a note about it', decision: id, from: [said], ms: 3_100, spent: [{ what: 'They spoke', ms: 2_200 }, { what: 'Their words made out', ms: 900 }] }, 70_000)
        const talk = put({ kind: 'talk', title: 'Answered: It waits until after the sale, and it writes the note.', decision: id, from: [heard], prompt: 'talk', in: `Open: ${id}, ${name}: ${decision.question}\n\nThey said: after the sale, and tell them to write a note about it`, ms: 2_200, runs: [{ out: 'It waits until after the sale, and it writes the note.', ms: 1_900, waited: 300, first: 1_200, tokens: 88, tools: [{ name: 'decide', in: JSON.stringify({ id, call: 1, words: 'after the sale' }), out: 'Sent.', ms: 40 }] }], code: ['It answers the open decision, in the same turn they spoke in: the call is theirs.'] }, 73_150)
        put({ kind: 'sent', title: `Sent to ${name}`, agent: agent.id, decision: id, from: [talk], in: 'Hold it until after the sale, and write a note about it.', ms: 320, code: ['the agent took it'] }, 75_000)
        put({ kind: 'said', title: 'Said: It waits until after the sale, and it writes the note.', in: 'It waits until after the sale, and it writes the note.', decision: id, from: [talk], ms: 4_400, spent: [{ what: 'Its voice made', ms: 800 }, { what: 'Sent to the Pro', ms: 150 }], code: ['they heard it to its end'] }, 75_500)
        put({ kind: 'message', title: `${name} finished: Held until after the sale.`, agent: agent.id, in: 'Held until after the sale. The note is in `docs/launch.md`.' }, 160_000)
        decisions.push({ ...decision, call: 1, words: 'after the sale, and tell them to write a note about it', how: 'said', called: new Date(clock + 71_000).toISOString(), sent: [{ agent: agent.id, ok: true }], outcome: 'held, and the note is written' })
        agent.answered = 5; agent.person = 5; agent.last = 5
      } else decisions.push(decision)
    } else if (chance() > 0.55) {
      const think = put({ kind: 'think', title: `Thought about ${name}`, from: [look], prompt: 'think', in: `NEWS, one part for each agent:\n\n${name}: ${text}`, ms: 21_000, runs: [{ thought: 'Nothing here needs the person.', out: 'Noted.', ms: 21_000, tokens: 940, tools: [{ name: 'write_page', in: '{"project":"shop","lines":["checkout done"]}', out: 'Written.', ms: 3 }] }], code: ['Its page was changed.'] }, 16_000)
      put({ kind: 'page', title: 'Wrote the page: shop', from: [think], in: `${name} is done and pushed.` }, 36_000)
    }
    if (chance() > 0.995) put({ kind: 'fault', title: 'The model did not answer in time', agent: agent.id, from: [look], code: ['It is asked again in 5 seconds.'] }, 30_000)
  }
  /** A minute of talk: a pause that was one, one that was not, and an answer that missed what an agent wrote. */
  const talk = (): void => {
    const talks = steps.length
    const agent = agents[4]!, spent = (spoke: number, made: number) => ({ ms: spoke + made, spent: [{ what: 'They spoke', ms: spoke }, { what: 'Their words made out', ms: made }] })
    const voice = { ms: 3_900, spent: [{ what: 'Its voice made', ms: 640 }, { what: 'Sent to the Pro', ms: 210 }], code: ['they heard it to its end'] }
    clock = now - 170_000
    const wrote = put({ kind: 'message', title: `${agent.name} finished: The French pages go live on Thursday.`, agent: agent.id, in: 'The French pages go live on Thursday, once legal has read them. Nothing else is open.', code: ['It is looked at on its own now, three times side by side.'] })
    const first = put({ kind: 'look', title: `Stopped looking at ${agent.name}`, agent: agent.id, from: [wrote], prompt: 'think-look', in: 'The French pages go live on Thursday.', ms: 2_100, runs: [], code: ['More was said to the agent in the meantime: it is looked at anew, with that.'] }, 500)
    put({ kind: 'look', title: `Looked at ${agent.name}: nothing for them`, agent: agent.id, from: [wrote, first], prompt: 'think-look', in: 'The French pages go live on Thursday. The person: fine.', ms: 6_200, runs: [0, 1, 2].map(() => ({ out: '{"bring":false,"why":"The date is set and the person has seen it."}', ms: 6_000, tokens: 700 })), code: ['0 of 3 would bring it: it is left alone.'] }, 2_700)
    const one = put({ kind: 'heard', title: 'They said: Are you online?', in: 'Are you online?', ...spent(1_300, 500) }, 60_000)
    const quick = put({ kind: 'talk', title: 'Answered: They ask whether I run. <say>[cheerful] I am, and all twenty four agents answer.</say>', early: 'stood', from: [one], prompt: 'talk', in: 'They said: "Are you online?"\nAnswer in English, between <say> and </say>.', ms: 1_500, runs: [{ thought: 'They ask whether I run.', out: 'They ask whether I run. <say>[cheerful] I am, and all twenty four agents answer.</say>', ms: 1_400, first: 700, tokens: 2_100 }] }, 60_900)
    put({ kind: 'said', title: 'Said: [cheerful] I am, and all twenty four agents answer.', in: '[cheerful] I am, and all twenty four agents answer.', from: [quick], ...voice }, 62_400)
    const two = put({ kind: 'heard', title: 'They said: What is going on with the French pages, when do they go live?', in: 'What is going on with the French pages, when do they go live?', ...spent(4_100, 700) }, 90_000)
    put({ kind: 'talk', title: 'Dropped: What is going on', early: 'dropped', from: [two], prompt: 'talk', in: 'They said: "What is going on"', ms: 900, runs: [{ out: '', ms: 900, failed: 'cancelled' }], code: ['They went on: "with the French pages, when do they go live?"'] }, 91_500)
    const slow = put({ kind: 'talk', title: 'Answered: <say>[concerned] Nobody has said yet. Shall I ask docs links?</say>', from: [two], prompt: 'talk', in: 'They said: "What is going on with the French pages, when do they go live?"\nAnswer in English, between <say> and </say>.', ms: 5_200, runs: [{ thought: 'No line of the page speaks of a date. I should say that nobody has said.', out: '<say>[concerned] Nobody has said yet. Shall I ask docs links?</say>', ms: 5_100, waited: 60, first: 4_300, tokens: 3_300 }] }, 94_850)
    put({ kind: 'said', title: 'Said: [concerned] Nobody has said yet. Shall I ask docs links?', in: '[concerned] Nobody has said yet. Shall I ask docs links?', from: [slow], ...voice }, 100_100)
    const id = put({ kind: 'conversation', title: 'They began to talk', began: 'person', ended: 'silence', ms: 72_000, code: ['One tap on the light.'] }, 59_500)
    for (const step of steps.slice(talks)) if (['heard', 'talk', 'said'].includes(step.kind)) step.talk = id
    // Chief begins one, about the newest decision, and they say later.
    const d = decisions.at(-1)
    if (!d) return
    const own = put({ kind: 'conversation', title: 'Chief began: got a minute?', began: 'chief', ended: 'later', ms: 9_400, decision: d.id, code: [`${d.question} opened, and 20 s passed with no other.`, 'Nobody spoke for 60 s, and no talk was begun in 10 minutes.'] }, -400_000)
    const asks = put({ kind: 'said', title: "Said: [cheerful] Hey, got a minute? It's about the dark mode.", in: "[cheerful] Hey, got a minute? It's about the dark mode.", talk: own, from: [own], ...voice }, -399_500)
    const no = put({ kind: 'heard', title: 'They said: not now', in: 'not now', talk: own, from: [asks], ...spent(700, 400), code: ['they say later: nothing for an hour'] }, -395_000)
    put({ kind: 'said', title: 'Said: Okay, later.', in: 'Okay, later.', talk: own, from: [no], ...voice, ms: 900 }, -393_600)
    // Two more wait, with no talk begun about them.
    for (const [i, name, why] of [[7, 'Installer icon', 'they said later at 11:52: nothing for an hour'], [2, 'Old photos', 'they gave no answer when it was brought']] as const) {
      const one: Decision = { ...d, id: `w${i}-k3f`, t: new Date(clock - 300_000).toISOString(), agent: agents[i]!.id, question: i === 7 ? 'Ship the installer with the old icon?' : 'Delete the photos that are in the archive too?', options: ['Yes', 'No'], spoken: name, how: undefined, call: undefined, words: undefined, until: undefined }
      waits.push(one)
      put({ kind: 'held', title: `No talk begun: ${one.question}`, agent: one.agent, decision: one.id, code: [why] }, -290_000)
    }
  }
  while (n < count) { clock += over / (count / 2.9); if (clock > now - 20_000) clock = now - 20_000; round() }
  talk()
  // One is put off, so that the page has one to show.
  const later = decisions.at(-1)
  if (later) { decisions[decisions.length - 1] = { ...later, call: undefined, words: undefined, called: undefined, sent: undefined, outcome: undefined, how: 'later', until: new Date(now + 2 * 3_600_000).toISOString() } }
  decisions.push(...waits)
  steps.sort((a, b) => a.at.localeCompare(b.at))
  mkdirSync(stepsFolder(folder), { recursive: true, mode: 0o700 })
  const lines = (all: unknown[]): string => all.map((one) => `${JSON.stringify(one)}\n`).join('')
  for (const day of new Set(steps.map((step) => step.at.slice(0, 10)))) writeFileSync(join(stepsFolder(folder), `${day}.jsonl`), lines(steps.filter((step) => step.at.startsWith(day))))
  writeFileSync(join(folder, 'decisions.jsonl'), lines(decisions))
  if (waits.length) writeFileSync(join(folder, 'list.json'), JSON.stringify({ at: new Date(now - 20_000).toISOString(), rows: [{ id: 'w2-k3f', topic: 'Old photos', agent: 'agent-2', why: 'the agent stands still on it, and it cannot be undone' }, { id: 'w7-k3f', topic: 'Installer icon', agent: 'agent-7', why: 'the agent works on meanwhile' }] }))
  writeFileSync(join(folder, 'page.json'), JSON.stringify({ w: new Date(now).toISOString(), text: '## shop\n- 14:02 checkout is done and waits for the sale\n- 13:40 billing asked for the price\n\n## photos\n- 12:15 the import runs again from batch 40\n' }))
  writeFileSync(join(folder, 'state.json'), JSON.stringify({ machines: [{ id: 'machine-0', name: 'Studio', reachable: true }, { id: 'machine-1', name: 'Laptop', reachable: true }, { id: 'machine-2', name: 'Build box', reachable: false }], agents }))
  for (const agent of agents) {
    mkdirSync(join(folder, 'events', agent.machine), { recursive: true })
    const last = steps.findLast((step) => step.kind === 'message' && step.agent === agent.id)
    writeFileSync(join(folder, 'events', agent.machine, `${agent.id}.jsonl`), lines([{ n: 2, at: agent.personAt, from: 'person', text: `Get the ${agent.name} into shape this week.` }, ...(last ? [{ n: 4, at: last.at, from: 'agent', text: last.in }] : [])]))
  }
  tellRunning(folder, { since: new Date(now - over).toISOString(), doing: 'ready' })
  return { folder, steps, agents, decisions, more(extra) { const from = steps.length; clock = Date.now() - 1_000; while (steps.length < from + extra) round(); return steps.slice(from) } }
}
