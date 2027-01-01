/** What the person answered in old sessions, read from files as Claude Code and Codex write them. Made-up words only. */
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionSearchStore } from '../../lib/sessionSearch/store.js'
import type { PastAnswer } from '../types.js'
import { openCollect, type Collect } from './collect.js'

const uuid = (n: number): string => `0b1c2d3e-0000-4000-8000-${String(n).padStart(12, '0')}`
const DAY = Date.parse('2026-11-20T09:00:00.000Z'), MINUTE = 60_000
const at = (minute: number): string => new Date(DAY + minute * MINUTE).toISOString()
type Line = Record<string, unknown>

/** Claude Code's lines. */
const base = { isSidechain: false, userType: 'external', cwd: '/Users/kim/work/garden', version: '2.1.300', gitBranch: 'main' }
const wrote = (minute: number, content: unknown, more: Line = {}): Line => ({ ...base, type: 'user', message: { role: 'user', content }, timestamp: at(minute), ...more })
const agent = (minute: number, text: string, more: Line = {}): Line => ({ ...base, message: { type: 'message', role: 'assistant', content: [{ type: 'text', text }] }, type: 'assistant', timestamp: at(minute), ...more })
const calls = (minute: number, id: string, name: string, input: Line): Line => ({ ...base, message: { type: 'message', role: 'assistant', content: [{ type: 'tool_use', id, name, input }] }, type: 'assistant', timestamp: at(minute) })
const result = (minute: number, id: string, content: string, toolUseResult: unknown): Line => ({ ...base, type: 'user', message: { role: 'user', content: [{ tool_use_id: id, type: 'tool_result', content }] }, timestamp: at(minute), toolUseResult })
const waited = (minute: number, prompt: unknown, more: Line = {}): Line => ({ ...base, type: 'attachment', attachment: { type: 'queued_command', prompt, commandMode: 'prompt', ...more }, timestamp: at(minute) })
/** Codex's. */
const item = (minute: number, payload: Line, type = 'response_item'): Line => ({ timestamp: at(minute), type, payload })
const meta = (source: unknown = 'cli'): Line => item(0, { id: uuid(9), cwd: '/Users/kim/work/kitchen', source }, 'session_meta')
const codexSays = (minute: number, role: 'user' | 'assistant' | 'developer', text: string): Line => item(minute, { type: 'message', role, content: [{ type: role === 'assistant' ? 'output_text' : 'input_text', text }] })
const rollout = (n: number, folder = 'sessions/2026/11/20'): string => `.codex/${folder}/rollout-2026-11-20T09-00-00-${uuid(n)}.jsonl`

describe('what they answered in old sessions', () => {
  let home: string, collect: Collect, talks: boolean, logged: string[], rested: number[]
  const text = (lines: Line[]): string => `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`
  /** A session's file, last written to at [minute]. */
  const put = (path: string, minute: number, data: string | Buffer): string => {
    const file = join(home, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, data)
    utimesSync(file, new Date(DAY + minute * MINUTE), new Date(DAY + minute * MINUTE))
    return file
  }
  const claude = (n: number, minute: number, lines: Line[]): string => put(`.claude/projects/-Users-kim-work-garden/${uuid(n)}.jsonl`, minute, text(lines))
  const open = (over: Partial<Parameters<typeof openCollect>[0]> = {}): Collect => openCollect({
    machine: () => 'mac-1', places: () => ({ claude: [join(home, '.claude/projects')], codex: [join(home, '.codex')] }), dataDir: home, log: (line) => logged.push(line),
    isTalking: () => talks, pause: async (ms) => { rested.push(ms); await new Promise((done) => { setImmediate(done) }) }, ...over,
  })
  /** All of them, page after page. */
  const all = async (limit = 100, before?: string): Promise<PastAnswer[]> => {
    const found: PastAnswer[] = []
    for (let pages = 0; pages < 200; pages++) {
      const page = await collect.page({ limit, ...(before !== undefined && { before }) })
      found.push(...page!.answers)
      if (!page!.more) return found
      before = page!.answers.at(-1)!.at
    }
    throw new Error('it never ends')
  }
  const words = async (): Promise<string[]> => (await all()).map((one) => one.words)
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'collect-'))
    talks = false
    logged = []
    rested = []
    collect = open()
  })
  afterEach(() => { collect.close(); vi.useRealTimers(); rmSync(home, { recursive: true, force: true }) })

  it('is what an agent had said last, and what they then wrote themselves', async () => {
    claude(1, 30, [wrote(0, 'plant the beans'), agent(1, 'I can do it now, or on Monday.'), agent(2, 'I would wait for Monday.'), wrote(5, [{ type: 'text', text: 'monday is fine' }]), agent(6, 'Then Monday it is.')])
    // Nothing of an agent's stands before the first: it answers nothing.
    expect(await all()).toEqual([{ agent: uuid(1), machine: 'mac-1', project: 'garden', at: at(5), said: 'I would wait for Monday.', began: 'plant the beans', words: 'monday is fine', talk: [{ from: 'agent', message: 0, at: at(2), text: 'I would wait for Monday.' }] }])
  })

  it('is what they chose on an agent\'s own form, with all that stood there', async () => {
    const options = [{ label: 'Red (Recommended)', description: 'As on the sign' }, { label: 'Blue', description: '' }]
    const questions = [{ question: 'Which colour?', header: 'Colour', multiSelect: false, options }, { question: 'Which days?', header: 'Days', multiSelect: true, options }, { question: 'How wide?', header: 'Width', options: [{ label: 'Two' }, { label: 'Four' }] }, { question: 'How high?', options }]
    claude(1, 30, [agent(1, 'The fence can be painted.'), calls(2, 'toolu_1', 'AskUserQuestion', { questions }), calls(2, 'toolu_2', 'Bash', { command: 'ls' }), result(2, 'toolu_2', 'a b', { stdout: 'a b' }),
      result(4, 'toolu_1', 'Your questions have been answered.', { questions, answers: { 'Which colour?': 'Blue', 'Which days?': 'Red, Blue', 'How wide?': 'three, please' } }), agent(5, 'Blue, and three wide. Now?'), wrote(6, 'now')])
    const found = await all()
    expect(found).toEqual(await all(1))
    expect(found.map(({ words: chosen, said, began, form }) => ({ chosen, said, began, form }))).toEqual([
      { chosen: 'now', said: 'Blue, and three wide. Now?', began: '', form: undefined },
      { chosen: 'Blue', said: 'The fence can be painted.', began: '', form: { question: 'Which colour?', options } },
      { chosen: 'three, please', said: 'The fence can be painted.', began: '', form: { question: 'How wide?', options: [{ label: 'Two', description: '' }, { label: 'Four', description: '' }] } },
    ])
  })

  it('is the same of Codex, on both of its forms', async () => {
    const form = { questions: [{ id: 'db', header: 'Oven', question: 'Which oven?', options: [{ label: 'Gas', description: 'What we have' }, { label: 'Wood', description: '' }] }, { id: 'b', question: 'Which tiles?', options: [] }] }
    put(rollout(7), 40, text([meta(), codexSays(1, 'developer', 'Be brief.'), codexSays(1, 'user', '<environment_context>\n<cwd>/x</cwd></environment_context>'), codexSays(1, 'user', 'sketch the kitchen'),
      item(1, { type: 'user_message', message: 'sketch the kitchen' }, 'event_msg'), codexSays(2, 'assistant', 'Two ovens would fit.'), item(2, { type: 'function_call', name: 'shell', call_id: 'c0', arguments: '{}' }), item(2, { type: 'function_call_output', call_id: 'c0', output: 'x' }),
      item(3, { type: 'function_call', name: 'request_user_input', call_id: 'c1', arguments: JSON.stringify(form) }), item(4, { type: 'function_call_output', call_id: 'c1', output: '{"answers":{"db":{"answers":["Wood","user_note: a small one"]},"b":{"answers":[]}}}' }),
      codexSays(5, 'assistant', 'Wood, then. Shall I order it?'), item(8, { cwd: '/Users/kim/work/kitchen/sketches' }, 'turn_context'), codexSays(9, 'user', 'yes, order it'),
      item(10, { type: 'function_call', name: 'request_user_input_async', call_id: 'c2', arguments: JSON.stringify({ questions: [{ title: 'Tiles now or later?', options: ['Now', 'Later'] }] }) }), item(10, { type: 'function_call_output', call_id: 'c2', output: '{"accepted":true}' }),
      codexSays(12, 'user', '<send_user_message_question_reply>[{"answer":"Later","question":"Tiles now or later?","questionItemId":"q1"}]</send_user_message_question_reply>')]))
    expect((await all()).map(({ words: said, project, began, form: on }) => [said, project, began, on?.question, on?.options.map(({ label }) => label)])).toEqual([
      ['Later', 'sketches', 'yes, order it', 'Tiles now or later?', ['Now', 'Later']], ['yes, order it', 'sketches', 'sketch the kitchen', undefined, undefined], ['Wood\na small one', 'kitchen', 'sketch the kitchen', 'Which oven?', ['Gas', 'Wood']],
    ])
  })

  it('is in every account\'s folder, archived and packed too, and each session once', async () => {
    const says = (minute: number, ...answers: string[]): Line[] => [meta(), codexSays(minute, 'assistant', 'And now?'), ...answers.map((one, i) => codexSays(minute + 1 + i, 'user', one))]
    collect.close()
    collect = open({ places: () => ({ claude: [join(home, '.claude/projects'), join(home, 'second/projects'), join(home, 'none')], codex: [join(home, '.codex')] }) })
    claude(1, 12, [agent(10, 'And now?'), wrote(11, 'in the first')])
    put(`second/projects/-Users-kim/${uuid(2)}.jsonl`, 22, text([agent(20, 'And now?'), wrote(21, 'in the second')]))
    put(`${rollout(3, 'archived_sessions')}.zst`, 9_000, zstdCompressSync(text(says(30, 'in the archive'))))
    put(`${rollout(4)}.zst`, 8_000, zstdCompressSync(text(says(40, 'packed'))))
    // Somebody went on with that one, which unpacks it beside.
    put(rollout(4), 8_001, text(says(40, 'packed', 'and gone on with')))
    expect((await all()).map((one) => [one.words, one.said])).toEqual(['and gone on with', 'packed', 'in the archive', 'in the second', 'in the first'].map((one) => [one, 'And now?']))
  })

  it.each([
    ['another agent sent it', '[mab12cd3 from site · Claude Code · Mac 2]\nthe gate is painted'],
    ['a tab\'s note is before it', '[from the lead · Claude Code · Mac 2] please paint the gate'],
    ['Harness wrote it', '[Harness] Agent Messages are on in this tab.'],
    ['an engine told of a task', '<task-notification>done</task-notification>'],
    ['it is a command\'s line', '<command-name>/compact</command-name>'],
    ['they typed a command', '/compact keep the plan'],
    ['it was stopped', '[Request interrupted by user]'],
    ['a summary was put there', 'This session is being continued from a previous conversation that ran out of context.'],
    ['a skill was read in', 'Base directory for this skill: /x'],
    ['a hook said it', 'Stop hook feedback: the tests are red'],
    ['a log line came in', '09:12:44 the pump is on'],
    ['a teammate\'s note was handed on', 'From Site (Claude Code): the gate is painted'],
    ['a button was pressed', 'Still on the gate: paint it red. Go on.'],
    ['an agent that started it wrote', '[from site, the harness that started you. It reads your answer itself.] paint the gate'],
    ['it holds a private key', 'use this -----BEGIN KEY----- aGVsbG8='],
    ['Chief decided it for them', 'Open it on Monday. My answer to "Open it now, or on Monday?", given for me by Chief.'],
    ['it was Chief\'s own idea', 'Paint the gate red.\n\nThat is Chief\'s idea, and I said yes to it: "Paint the gate red?"'],
    ['it was Chief\'s own idea, with what they said to it', 'I said yes to this idea of Chief\'s: "Paint the gate red?"\nI said: "Yes, but only the front."'],
    ['it is only a paste', '<pasted_content id="1a">a long text\nof somebody else</pasted_content>'],
    ['it is only a picture', '[Image #1]'],
    ['it is too long for an answer', 'so many words '.repeat(120)],
  ])('is not what %s', async (_why, said) => {
    claude(1, 30, [agent(1, 'Paint it red?'), wrote(2, said), wrote(3, 'yes, red')])
    expect((await all()).map((one) => [one.words, one.began])).toEqual([['yes, red', '']])
  })

  it('is not what an engine marks as none of theirs, nor a session that a program or an agent started', async () => {
    claude(1, 30, [agent(1, 'Paint it red?'), wrote(2, 'a side talk', { isSidechain: true }), wrote(3, 'a note', { isMeta: true }), wrote(4, 'a summary', { isCompactSummary: true }), wrote(5, 'from a program', { entrypoint: 'sdk-cli' }),
      wrote(5, 'from a peer', { origin: { kind: 'peer' } }), waited(5, 'from a peer in line', { origin: { kind: 'peer' } }), wrote(6, 'yes, red', { origin: { kind: 'human' } })])
    put(`.claude/projects/-Users-kim-work-garden/${uuid(1)}/subagents/${uuid(8)}.jsonl`, 31, text([agent(1, 'So?'), wrote(1, 'to a helper')]))
    put('.claude/projects/-Users-kim-work-garden/agent-b2.jsonl', 32, text([agent(1, 'So?'), wrote(1, 'to another helper')]))
    put(rollout(5), 40, text([meta('exec'), codexSays(1, 'assistant', 'So?'), codexSays(1, 'user', 'from a script')]))
    put(rollout(6), 41, text([meta({ subagent: { thread_spawn: {} } }), codexSays(1, 'assistant', 'So?'), codexSays(1, 'user', 'from another thread')]))
    expect(await words()).toEqual(['yes, red'])
  })

  describe('is not what a guest of theirs may have typed, as the session looks the same', () => {
    const HISTORY = 'harness-share-control.json', SECOND = 1 / 60, HOURS = 60, DAYS = 24 * HOURS
    /** Share's own history of who held control of an agent here, each time another guest, by the minute. With no end: it holds it still. */
    const held = (...holds: Array<[from: number, until?: number]>): string => JSON.stringify({ version: 1, invitations: Object.fromEntries(holds.map(([from, until], i) => [`i${i}`,
      { endedAt: null, spans: [{ at: DAY + from * MINUTE, until: until === undefined ? null : DAY + until * MINUTE, end: until === undefined ? null : 'released' }] }])) })
    const typed = (...all: Array<[minute: number, words: string]>): Line[] => all.flatMap(([minute, said]) => [agent(minute - 0.5, 'And now?'), wrote(minute, said)])

    it('while it held control of whichever agent here, and so close to it that hands were changing', async () => {
      put(HISTORY, 90, held([10, 12], [11, 14], [30]))
      claude(1, 40, typed([5, 'long before'], [10 - 3 * SECOND, 'just before'], [10 - SECOND, 'as the first took it'], [11.5, 'while both had one'], [14 + SECOND, 'as the last let go'],
        [14 + 3 * SECOND, 'just after'], [29, 'long after'], [31, 'while one has it still']))
      put(rollout(2), 41, text([meta(), codexSays(12, 'assistant', 'And now?'), codexSays(13, 'user', 'to another agent'), codexSays(20, 'assistant', 'And now?'), codexSays(21, 'user', 'to it, later')]))
      const found = await all()
      expect(found.map((one) => one.words)).toEqual(['long after', 'to it, later', 'just after', 'just before', 'long before'])
      // Nor does any of it stand with what they said themselves.
      expect(found.map((one) => one.began)).toEqual(['just after', '', 'just before', 'long before', ''])
    })

    it('nor what was chosen on an agent\'s form then', async () => {
      const questions = [{ question: 'Which colour?', header: 'Colour', multiSelect: false, options: [{ label: 'Red', description: '' }, { label: 'Blue', description: '' }] }]
      const form = (minute: number, id: string, label: string): Line[] => [agent(minute - 1, 'It needs a colour.'), calls(minute - 0.9, id, 'AskUserQuestion', { questions }),
        result(minute, id, 'Answered.', { questions, answers: { 'Which colour?': label } })]
      put(HISTORY, 90, held([10, 12]))
      claude(1, 40, [...form(11, 'toolu_1', 'Red'), ...form(20, 'toolu_2', 'Blue')])
      expect(await words()).toEqual(['Blue'])
    })

    it('nor what came the moment a turn was over: that was typed while the agent still worked', async () => {
      put(HISTORY, 90, held([3, 4]))
      claude(1, 40, [agent(1, 'Paint it?'), wrote(2, 'yes, red'), agent(8, 'It is red.'), wrote(8 + SECOND, 'and the gate'), agent(9, 'So is the gate.'), wrote(9 + SECOND, 'and the door'),
        agent(20, 'And now?'), wrote(21, 'that is all'), agent(25, 'Fine.'), wrote(25 + SECOND, 'thanks')])
      // One that was given in the middle of a turn says itself when it was typed.
      claude(2, 41, [agent(1, 'Paint it?'), wrote(2.5, 'yes, blue'), agent(6, 'Half of it is.'), waited(5, 'the rest too')])
      expect(await words()).toEqual(['thanks', 'that is all', 'the rest too', 'yes, blue', 'yes, red'])
    })

    it.each([['is broken', HISTORY], ['was, and Share has put it aside', `${HISTORY}.unreadable`]])('nor any of the last 30 days where that history %s, and it is said once', async (_why, name) => {
      vi.useFakeTimers({ toFake: ['Date'], now: DAY + 40 * DAYS * MINUTE })
      put(name, 39 * DAYS, '{"version":1,"invit')
      claude(1, 39 * DAYS, typed([8 * DAYS, 'before that'], [9 * DAYS, 'a month ago'], [11 * DAYS, 'since then'], [39 * DAYS, 'yesterday']))
      expect((await all(1)).map((one) => one.words)).toEqual(['a month ago', 'before that'])
      expect(logged).toEqual(['past: who held control here cannot be read, so nothing of the last 30 days is given'])
    })
  })

  it('has a prompt that waited in line once', async () => {
    claude(1, 30, [agent(1, 'Paint it red?'), wrote(2, 'yes, red'), waited(3, 'yes, red'), waited(4, [{ type: 'text', text: 'and the door too' }]), waited(5, 'a task is done', { commandMode: 'task-notification' })])
    expect(await words()).toEqual(['and the door too', 'yes, red'])
  })

  it('leaves out what the same day has three times, as a timer writes it, but for short words that people say often', async () => {
    const timer = (minute: number, n: number): Line => wrote(minute, `Check ${n} of the pump house: look at the pressure, the tank and the two valves, and say what is new.`)
    claude(1, 3_000, [agent(0, 'All is well.'), timer(1, 1), wrote(2, 'go on'), timer(3, 2), wrote(4, 'go on'), timer(5, 3), wrote(6, 'go on'), timer(2_900, 4)])
    expect(await words()).toEqual(['Check 4 of the pump house: look at the pressure, the tank and the two valves, and say what is new.', 'go on', 'go on', 'go on'])
  })

  it('counts them over every session of that day, however small the page, and a copy of one for nothing', async () => {
    const script = 'Stop here for tonight, write down what is still open in the garden, and go on tomorrow.', once = 'Take the narrow boards for the fence, the wide ones go to the shed behind the house.'
    for (const n of [1, 2, 3]) claude(n, 10 * n, [agent(1, 'And now?'), wrote(2 * n, script), wrote(2 * n + 1, `answer ${n}`)])
    const said = [agent(20, 'Which boards?'), wrote(21, once)]
    for (const n of [4, 5, 6]) claude(n, 40 + n, said)
    expect((await all(1)).map((one) => one.words)).toEqual([once, 'answer 3', 'answer 2', 'answer 1'])
    collect.close()
    collect = open()
    // Those that ended before the page's last are looked at all the same, as they are of that day.
    expect((await collect.page({ limit: 1, before: at(21) }))!.answers.map((one) => one.words)).toEqual(['answer 3'])
  })

  it('is their own words of a prompt: no paste, no picture, nothing that Harness, Chief or an editor put round them', async () => {
    claude(1, 30, [agent(1, 'Paint it red?'), wrote(2, 'like this one [Image #1] <pasted_content id="2b">#ff0000</pasted_content> please'), wrote(3, 'Monday.\n\nThat is my answer to "Paint it now, or on Monday?"'),
      wrote(4, 'Yes, paint it.\n\nWhat I said aloud to Chief: "yeah go for the red one"'), wrote(5, 'later<system-reminder>be brief</system-reminder>'),
      wrote(6, '# Files mentioned by the user:\n\n## gate.png: /x/gate.png\n\n## My request for Codex:\nthe left one')])
    expect((await words()).map((one) => one.replace(/\s+/g, ' '))).toEqual(['the left one', 'later', 'yeah go for the red one', 'Monday.', 'like this one [paste] [paste] please'])
  })

  it('has no key, login, link or address in it, in nobody\'s words', async () => {
    const key = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789'
    claude(1, 30, [agent(1, 'The door is at http://10.0.0.7:8080/door?x=1 and 10.0.0.8, password: hunter22x. Change it?'), wrote(2, `yes, the token is ${key}`), calls(3, 'toolu_1', 'AskUserQuestion', { questions: [{ question: `Keep ${key}?`, options: [{ label: 'No', description: `It is ${key}` }] }] }),
      result(4, 'toolu_1', '', { answers: { [`Keep ${key}?`]: `use ${key}` } })])
    const found = JSON.stringify(await all())
    expect(found).not.toMatch(/10\.0\.0\.|hunter22x|abcdefghijklmnop/)
    expect(found).toContain('The door is at <link> and <address>')
    expect(await words()).toHaveLength(2)
  })

  describe('comes with the end of its talk', () => {
    const talkOf = async (said: string): Promise<string[]> => (await all()).find((one) => one.words === said)!.talk!.map(({ from, message, at: when, text: its }) => `${from} ${(Date.parse(when) - DAY) / MINUTE}${message ? ' !' : ''}: ${its}`)
    const long = [agent(1, 'Dig here?'), wrote(2, 'yes, dig'), agent(3, 'Dug. Beans?'), agent(4, 'Or peas?'), wrote(5, 'peas'), agent(6, 'Water them?'), wrote(7, 'tomorrow')]
    const LONG = ['agent 1: Dig here?', 'person 2: yes, dig', 'agent 4: Or peas?', 'person 5: peas', 'agent 6: Water them?']
    it('what the agent had said last before each of their words, and these, in Claude Code', async () => {
      claude(1, 30, long)
      expect(await talkOf('tomorrow')).toEqual(LONG)
      expect(await talkOf('yes, dig')).toEqual(['agent 1: Dig here?'])
    })
    it('in Codex, as it lies there and packed', async () => {
      const lines = [meta(), codexSays(1, 'assistant', 'Dig here?'), codexSays(2, 'user', 'yes, dig'), codexSays(4, 'assistant', 'Or peas?'), codexSays(5, 'user', 'peas'), codexSays(6, 'assistant', 'Water them?'), codexSays(7, 'user', 'tomorrow')]
      put(rollout(1), 30, text(lines))
      expect(await talkOf('tomorrow')).toEqual(LONG)
      rmSync(join(home, '.codex'), { recursive: true })
      collect.close(); collect = open()
      put(`${rollout(2)}.zst`, 30, zstdCompressSync(text(lines)))
      expect(await talkOf('tomorrow')).toEqual(LONG)
    })
    it('with a form of the agent\'s, at the time that it asked', async () => {
      const questions = [{ question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Blue' }] }]
      claude(1, 30, [agent(1, 'The fence can be painted.'), calls(3, 'toolu_1', 'AskUserQuestion', { questions }), result(4, 'toolu_1', 'Answered.', { questions, answers: { 'Which colour?': 'Blue' } }), agent(5, 'Blue. Now?'), wrote(6, 'now')])
      expect(await talkOf('Blue')).toEqual(['agent 3: The fence can be painted.'])
      expect(await talkOf('now')).toEqual(['agent 3: The fence can be painted.', 'person 4: Blue', 'agent 5: Blue. Now?'])
    })
    it('has a message that they wrote to twice once', async () => {
      claude(1, 30, [agent(1, 'Dig here?'), wrote(2, 'yes'), wrote(3, 'but not deep')])
      expect(await talkOf('but not deep')).toEqual(['agent 1: Dig here?', 'person 2: yes'])
    })
    it('has eight of the agent\'s at most, each cut as one alone, and is the same on every page', async () => {
      claude(1, 60, Array.from({ length: 12 }, (_, n) => [agent(2 * n, `${'so '.repeat(1_000)}part ${n}`), wrote(2 * n + 1, `${n} is fine${' really'.repeat(n === 10 ? 100 : 0)}`)]).flat())
      const found = await all(), talk = found[0]!.talk!
      expect(talk.filter(({ from }) => from === 'agent').map(({ text: its }) => [its.length, its.slice(-7).trim()])).toEqual([4, 5, 6, 7, 8, 9, 10, 11].map((n) => [2_500, `part ${n}`.slice(-7).trim()]))
      expect(talk.filter(({ from }) => from === 'person').map(({ text: its }) => its.length)).toEqual([...Array<number>(6).fill(9), 400])
      expect(talk.at(-1)).toMatchObject({ from: 'agent', text: found[0]!.said })
      collect.close(); collect = open()
      expect(await all(2)).toEqual(found)
    })
    it('has nothing that a guest may have typed, and no timer\'s words', async () => {
      const timer = 'look after the greenhouse, and write down how warm it is there now'
      writeFileSync(join(home, 'harness-share-control.json'), JSON.stringify({ version: 1, invitations: { i0: { endedAt: null, spans: [{ at: DAY + 4 * MINUTE, until: DAY + 6 * MINUTE, end: 'released' }] } } }))
      claude(1, 90, [agent(1, 'Dig here?'), wrote(2, 'yes, dig'), agent(3, 'Dug. Beans?'), wrote(5, 'peas, says the guest'), ...[10, 20, 30].flatMap((minute) => [agent(minute, `Warm at ${minute}.`), wrote(minute + 1, timer)]), agent(40, 'Water them?'), wrote(41, 'tomorrow')])
      expect(await talkOf('tomorrow')).toEqual(['agent 1: Dig here?', 'person 2: yes, dig', 'agent 40: Water them?'])
    })
    it('out of the search index', async () => {
      const store = SessionSearchStore.open(join(home, 'session-search.db'))!
      const turn = (n: number, ask: string, answer: string) => ({ turn: n, offset: n, at: DAY + n * MINUTE, ask, answer, tools: '' })
      store.writeSession({ sessionId: uuid(8), agentId: 'a', engine: 'claude', path: join(home, 'gone.jsonl'), header: '', size: 1, mtime: DAY + 9 * MINUTE, resumeOffset: 0, resumeTurn: 0, lastAt: DAY + 9 * MINUTE, turns: 4, cwd: '/Users/kim/work/cellar' }, 0,
        [turn(1, 'look at the beds', 'Dig here?'), turn(2, 'yes, dig', 'Or peas?'), turn(3, 'peas', 'Water them?'), turn(7, 'tomorrow', '')])
      store.close()
      expect(await talkOf('tomorrow')).toEqual(['agent 1: Dig here?', 'person 2: yes, dig', 'agent 2: Or peas?', 'person 3: peas', 'agent 3: Water them?'])
    })
  })

  it('has the end of what the agent said, and the beginning of what they had said before', async () => {
    claude(1, 30, [wrote(0, `first ${'x'.repeat(900)}`), agent(1, `${'long '.repeat(2_000)}Paint it red?`), wrote(2, 'yes')])
    const [one] = await all()
    expect([one!.said.length, one!.said.endsWith('Paint it red?'), one!.began.length, one!.began.startsWith('first')]).toEqual([2_500, true, 400, true])
  })

  describe('a page at a time', () => {
    /** Four sessions side by side, an answer in each every four minutes. */
    const session = (n: number, from = 0, to = 6): Line[] => [agent(0, 'And now?'), ...Array.from({ length: to - from }, (_, i) => wrote(4 * (from + i) + n, `session ${n} word ${from + i}`))]
    const ORDER = [5, 4, 3, 2, 1, 0].flatMap((i) => [4, 3, 2, 1].map((n) => `session ${n} word ${i}`))
    beforeEach(() => { for (let n = 1; n <= 4; n++) claude(n, 20 + n, session(n)) })

    it.each([1, 3, 5, 24, 100])('of %i has each answer once, the newest first, whichever session it is in', async (limit) => {
      expect((await all(limit)).map((one) => one.words)).toEqual(ORDER)
    })

    it('goes on where it was after a restart, with sessions that somebody has gone on with, and copies of them', async () => {
      const first = await collect.page({ limit: 7 })
      collect.close()
      collect = open()
      claude(3, 900, [...session(3), wrote(890, 'gone on with')])
      const copy = join(home, '.claude/projects/-Users-kim-work-garden', `${uuid(5)}.jsonl`)
      copyFileSync(join(home, '.claude/projects/-Users-kim-work-garden', `${uuid(1)}.jsonl`), copy)
      expect([...first!.answers, ...await all(7, first!.answers.at(-1)!.at)].map((one) => one.words)).toEqual(ORDER)
    })

    it('has together what came at one moment', async () => {
      claude(5, 30, [agent(25, 'And now?'), wrote(26, 'one'), wrote(26, 'two'), wrote(26, 'three')])
      const page = await collect.page({ limit: 1 })
      expect(page!.answers.map((one) => one.words).sort()).toEqual(['one', 'three', 'two'])
      expect((await collect.page({ limit: 1, before: page!.answers.at(-1)!.at }))!.answers.map((one) => one.words)).toEqual([ORDER[0]])
    })

    it('reads no session before it is needed, and none twice', async () => {
      const old = claude(6, -900, [agent(-1_000, 'And now?'), wrote(-950, 'long ago')])
      rested.length = 0
      const first = await collect.page({ limit: 3 })
      expect(first!.more).toBe(true)
      // All of that day: a piece each, and what tells the end of it.
      expect(rested).toHaveLength(4 * 2)
      expect((await collect.page({ limit: 3, before: first!.answers.at(-1)!.at }))!.answers).toHaveLength(3)
      expect(rested).toHaveLength(4 * 2)
      rmSync(old)
      expect(await collect.page({ limit: 100, before: at(-900) })).toEqual({ answers: [], more: false })
    })

    it('is as long as the relay can take, and goes on behind that', async () => {
      claude(7, 60, [agent(30, 'x '.repeat(1_249)), ...Array.from({ length: 100 }, (_, i) => wrote(30 + i / 10, `word ${i}`))])
      const page = await collect.page({ limit: 100 })
      expect(page!.answers.length).toBeLessThan(80)
      expect(page!.more).toBe(true)
      expect((await all()).map((one) => one.words)).toEqual([...Array.from({ length: 100 }, (_, i) => `word ${99 - i}`), ...ORDER])
    })
  })

  it('lets the computer rest after each megabyte, nine times as long as that took', async () => {
    const big = 'y'.repeat(200_000)
    claude(1, 30, [agent(1, 'Paint it red?'), ...Array.from({ length: 30 }, (_, i) => result(2, `toolu_${i}`, big, { stdout: big })), wrote(3, 'yes, red')])
    const began = performance.now()
    expect(await words()).toEqual(['yes, red'])
    const took = performance.now() - began, rests = rested.reduce((sum, ms) => sum + ms, 0)
    expect(rested.length).toBeGreaterThanOrEqual(12)
    expect(rests).toBeGreaterThan(0)
    expect(rests).toBeLessThanOrEqual(9 * took)
  })

  it('waits while they talk with Chief, and whoever asked is told to ask again', async () => {
    collect.close()
    collect = open({ waitMs: 50 })
    claude(1, 30, [agent(1, 'Paint it red?'), wrote(2, 'yes, red')])
    talks = true
    expect(await collect.page({ limit: 5 })).toBeNull()
    talks = false
    await vi.waitFor(async () => expect((await collect.page({ limit: 5 }))?.answers.map((one) => one.words)).toEqual(['yes, red']))
  })

  it('goes on past a file that is broken, gone, or none, and says so without its name', async () => {
    claude(1, 10, [agent(1, 'And now?'), wrote(2, 'the whole one')])
    put(`.claude/projects/-Users-kim-work-garden/${uuid(2)}.jsonl`, 20, `{"type":"user" half a line\n${text([agent(3, 'And now?'), wrote(4, 'after the break'), wrote(5, 'at no time', { timestamp: 'x' })])}`)
    put(`${rollout(3)}.zst`, 30, Buffer.from('no zstd at all'))
    mkdirSync(join(home, '.claude/projects/-Users-kim-work-garden', `${uuid(4)}.jsonl`))
    const lost = claude(5, 40, [agent(5, 'And now?'), wrote(6, 'gone meanwhile'), wrote(9, 'gone as well')])
    claude(6, 41, [agent(7, 'And now?'), wrote(8, 'there no more')])
    const page = await collect.page({ limit: 1 })
    expect(page!.answers.map((one) => one.words)).toEqual(['gone as well'])
    rmSync(lost)
    // Somebody wrote that one anew: nothing of an agent's stands there now.
    claude(6, 41, [])
    expect((await all(1, page!.answers[0]!.at)).map((one) => one.words)).toEqual(['after the break', 'the whole one'])
    expect(logged).toEqual([expect.stringMatching(/^past: a session cannot be read · \w+$/)])
  })

  it('has from the search index what is no longer on the disk', async () => {
    const store = SessionSearchStore.open(join(home, 'session-search.db'))!
    const kept = (id: string, engine: string, minute: number) => ({ sessionId: id, agentId: 'a', engine, path: join(home, `${id}.jsonl`), header: '', size: 1, mtime: DAY + minute * MINUTE, resumeOffset: 0, resumeTurn: 0, lastAt: DAY + minute * MINUTE, turns: 2, cwd: '/Users/kim/work/cellar' })
    const turn = (n: number, minute: number, ask: string, answer: string) => ({ turn: n, offset: n, at: DAY + minute * MINUTE, ask, answer, tools: '' })
    store.writeSession(kept(uuid(8), 'claude', 5), 0, [turn(0, 1, 'count the bottles', 'There are forty.'), turn(1, 2, '', 'Shall I sort them by year?'), turn(2, 5, 'by colour', 'Done.')])
    store.writeSession(kept(uuid(9), 'codex', 6), 0, [turn(0, 5, 'and the jars', ''), ...Array.from({ length: 40 }, (_, i) => turn(i + 1, 6, `jar ${i}`, 'z'.repeat(9_000)))])
    claude(1, 10, [agent(1, 'And now?'), wrote(2, 'still there')])
    store.writeSession(kept(uuid(1), 'claude', 9), 0, [turn(0, 1, '', 'And now?'), turn(1, 2, 'still there', '')])
    store.writeSession(kept(uuid(5), 'opencode', 9), 0, [turn(0, 1, '', 'And now?'), turn(1, 2, 'another engine', '')])
    store.close()
    const found = await all()
    expect(found.filter((one) => one.agent !== uuid(9)).map(({ words: said, said: before, project }) => [said, before, project])).toEqual([
      ['by colour', 'Shall I sort them by year?', 'cellar'], ['still there', 'And now?', 'garden'],
    ])
    expect(found.filter((one) => one.agent === uuid(9))).toHaveLength(39)
  })
})
