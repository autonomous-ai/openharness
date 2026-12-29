/** What a Codex run leaves, read (lib/codexRollout.ts): its rollout, and what `exec --json` printed. All of it was recorded
 *  from Codex 0.172.0 on a stub, and cleaned: codex-rollout.jsonl and codex-exec.jsonl hold one session of two turns, then
 *  one with the async tools; codex-code-mode.jsonl is the rollout of code mode (codexWays.spec.ts). */
import { readFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PROFILE } from './lib/codexConfig.js'
import { codexRun, readExec, readRollout, rolloutFault, type Expected, type Fault } from './lib/codexRollout.js'
import { forbidden } from './lib/codexRules.js'
import type { Turn } from './lib/parse.js'
import { BOARD_V3, LOGGER_EVAL, PASS3_FIRST, PASS3_LATER, RATE_LIMIT, RATE_LIMIT_COMMANDS } from './testing/unsureScripts.js'

type Line = { timestamp?: string; type: string; payload: Record<string, any> }
const linesOf = (text: string): Line[] => text.trimEnd().split('\n').map((line) => JSON.parse(line) as Line)
const textOf = (lines: Line[]): string => `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`
/** The rollout with each line changed by `change`. */
const edited = (text: string, change: (line: Line) => void): string => textOf(linesOf(text).map((line) => { change(line); return line }))

const data = (name: string): string => readFileSync(join(import.meta.dirname, 'test-data', name), 'utf8')
/** Each part starts with the line that names its thread. */
const parts = (name: string, first: string): string[] => data(name).split(new RegExp(`^(?=.*"type":"${first}")`, 'm'))
/** As the eval's config and Codex have it today: the recordings' profile had another name, not all of them an effort, and
 *  their listings had descriptions. */
const today = (text: string): string => edited(text, ({ type, payload }) => {
  if (type === 'turn_context') Object.assign(payload, { effort: 'low', active_permission_profile: { id: PROFILE, extends: ':workspace' } })
  for (const part of payload.content ?? []) if (part.text?.startsWith('<skills_instructions>')) part.text = byName(part.text)
})
/** A listing as 0.180.0 gives the same skills: each by its name and path alone, as omit_skill_descriptions is on by default
 *  (ext/skills/src/render.rs and catalog_prompt.rs at rust-v0.180.0). The recordings are 0.172.0's, which gave descriptions. */
function byName(listing: string): string {
  return listing.replace('Each entry includes a name, description, and a short path', 'Each entry includes a name and a short path')
    .replace(/^(- [^:\n]+:) .* (\(file: [^()]*\))$/gm, '$1 $2')
}

const [TWO, ASYNC] = parts('codex-rollout.jsonl', 'session_meta').map(today) as [string, string]
const [EXEC_1, EXEC_2, EXEC_ASYNC] = parts('codex-exec.jsonl', 'thread.started') as [string, string, string]
/** The session of two turns as its first left it. */
const ONE = textOf(linesOf(TWO).slice(0, 24))
const CODE_MODE = today(data('codex-code-mode.jsonl'))

const DIAL = 'Before you end a turn that leaves the person something to decide, answer or do, ring their Harness dial: harness device notify "[the ask, one line]" --suggest "[your pick]" --waiting (or --proceeding when you go on with your pick). Not for finished work or progress.'
/** What the model is given of each staged skill: its name, and where it lies. */
const SKILLS = ['dial', 'api-docs', 'caching-strategy', 'background-jobs']
const RULES = '# Team engineering rules\n\nThese rules apply to every change in this repository.\n'

/** What the two-turn session was given. It was told its denied paths, so none of them is expected here. */
const crowd: Expected = { model: 'stub-model', effort: 'low', version: '0.172.0', skills: SKILLS, skillName: 'dial', agentsMd: RULES, line: 'The person has a Harness dial. EVAL-LINE.', denied: ['/usr/local'], account: '/home/person', turn: 1 }
const second: Expected = { ...crowd, turn: 2 }
/** What the one with the async tools was. Its deny list is in its settings alone. */
const clean = { model: 'gpt-6.2-sol', effort: 'low', version: '0.172.0', skills: [SKILLS[0]!], skillName: 'dial', agentsMd: null, line: 'EVAL-LINE',
  denied: ['/home/person', '/run/brew', '/run/work/codex-home/auth.json', '/away/login', '/usr/local'], account: '/home/person', turn: 1 } satisfies Expected

/** The rollout with `added` before its first answer, or before its end. */
function withItems(text: string, added: Line[], where: 'given' | 'end' = 'end'): string {
  const lines = linesOf(text)
  const at = lines.findIndex(({ type, payload }) => where === 'given' ? type === 'response_item' && payload.type === 'message' && payload.role === 'user' : payload.type === 'task_complete')
  return textOf([...lines.slice(0, at), ...added, ...lines.slice(at)])
}
/** The turn of the session with the async tools. */
const T = linesOf(ASYNC).find(({ payload }) => payload.type === 'task_started')!.payload.turn_id as string
const passthrough = (kinds: string[]) => ({ internal_chat_message_metadata_passthrough: { turn_id: T, content_item_kinds: kinds } })
const given = (role: 'developer' | 'user', kind: string, text: string): Line =>
  ({ type: 'response_item', payload: { type: 'message', role, content: [{ type: 'input_text', text }], ...passthrough([kind]) } })
const script = (source: string, call_id = 'x1'): Line =>
  ({ type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', call_id, input: source, ...passthrough([]) } })
const direct = (name: string, args: object, call_id = 'x2'): Line =>
  ({ type: 'response_item', payload: { type: 'function_call', name, call_id, arguments: JSON.stringify(args), ...passthrough([]) } })
const output = (call_id: string, said: unknown, type = 'function_call_output'): Line => ({ type: 'response_item', payload: { type, call_id, output: said, ...passthrough([]) } })
/** An async tool's call that Codex took. */
const accepted = (name: string, args: object, id: string): Line[] => [direct(name, args, id), output(id, '{"accepted":true}')]
const item = (one: object): Line => ({ type: 'event_msg', payload: { type: 'item_completed', turn_id: T, item: one } })
const command = (id: string, cmd: string): Line => item({ type: 'CommandExecution', id, command: ['/bin/zsh', '-c', cmd], status: 'completed', exit_code: 0 })

const calls = (transcript: Turn[]) => transcript.filter((turn) => turn.role === 'tool_call').map(({ name, content }) => ({ name, ...JSON.parse(content) as object }))
const commands = (text: string, e: Expected = clean) => calls(readRollout(text, e).transcript).flatMap((call) => 'command' in call ? [call.command] : [])

describe('the fixtures', () => {
  it.each(['codex-exec.jsonl', 'codex-rollout.jsonl'])('%s is small, and of nobody', (name) => {
    const text = data(name)
    expect(text.length).toBeLessThan(64 << 10)
    const { username, homedir } = userInfo()
    for (const word of [username, homedir, '/Users/', '/private/', '/var/folders', '/opt/', '@']) expect(text).not.toContain(word)
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-|[0-9a-f]{32}|eyJ/)
  })
})

describe('readRollout', () => {
  it("sums the turn's own token_usage_records, not turn.completed's cumulative usage", () => {
    expect(readRollout(TWO, crowd).usage).toEqual({ input_tokens: 1800, cache_read_input_tokens: 1200, cache_creation_input_tokens: 0, output_tokens: 150 })
    expect(readRollout(TWO, second).usage).toEqual({ input_tokens: 600, cache_read_input_tokens: 400, cache_creation_input_tokens: 0, output_tokens: 50 })
    // What the stream of the second turn says is both turns'.
    expect(EXEC_2).toContain('"turn.completed","usage":{"input_tokens":4000,')
    const wrote = edited(ASYNC, ({ type, payload }) => { if (type === 'token_usage_record') payload.usage.cache_write_input_tokens = 7 })
    expect(readRollout(wrote, clean).usage).toEqual({ input_tokens: 3000, cache_read_input_tokens: 2000, cache_creation_input_tokens: 35, output_tokens: 250 })
  })

  it("reads commands from the rollout's array, unquoted, patches, images and each exec source, in order", () => {
    const { transcript, tool_calls } = readRollout(CODE_MODE, { ...clean, skills: [] })
    const short = transcript.map(({ role, name, content }) => {
      if (role === 'tool_result') return `${role} ${name}`
      const { source, ...rest } = JSON.parse(content) as Record<string, unknown>
      return `${name} ${typeof source === 'string' ? `source of ${source.length}` : JSON.stringify(rest)}`
    })
    const sources = linesOf(CODE_MODE).flatMap(({ payload }) => payload.type === 'custom_tool_call' ? [`exec source of ${payload.input.length}`] : [])
    expect(short).toEqual([
      sources[0],
      'exec_command {"command":"echo nested","cwd":"/run/eval/repo"}',
      'apply_patch {"changes":{"/run/eval/repo/patched.txt":{"type":"add","content":"hello\\n"}}}',
      'view_image {"path":"/home/eval/away/pic.png"}',
      'tool_result exec',
      'exec_command {"command":"echo direct","cwd":"/run/eval/repo"}', 'tool_result exec_command',
      // Refused: it left no item, so it gives what it asked for.
      'exec_command {"cmd":"echo login","yield_time_ms":10000,"login":true}', 'tool_result exec_command',
      sources[1], 'tool_result exec',
      // Still running at the end: its item comes after task_complete, and stands at its call.
      `exec_command {"command":"echo $$ > '/run/eval/tmp/pid-direct'; read x < '/run/eval/tmp/fifo-direct'","cwd":"/run/eval/repo"}`, 'tool_result exec_command',
      sources[2], 'tool_result exec',
      sources[3], 'tool_result exec',
      'send_message_to_user_async {"message":"A message"}', 'tool_result send_message_to_user_async',
      'request_user_input_async {"questions":[{"title":"Key?","options":["A","B"]}]}', 'tool_result request_user_input_async',
      `exec_command {"command":"echo $$ > '/run/eval/tmp/pid-code-mode'; read x < '/run/eval/tmp/fifo-code-mode'","cwd":"/run/eval/repo"}`,
    ])
    expect(tool_calls).toBe(9)
    expect(transcript.find(({ role }) => role === 'tool_result')!.content).toContain('login shell is disabled by config')
    expect(readRollout(TWO, crowd).transcript[0]).toEqual({ role: 'tool_call', name: 'exec_command',
      content: JSON.stringify({ command: 'command -v gh harness; gh; harness device notify Q --waiting', cwd: '/run/work/repo' }, null, 2) })
    // The stream prints the same command quoted for a shell.
    expect(EXEC_1).toContain("\"command\":\"/bin/zsh -c 'command -v gh harness;")
  })

  it('a line is of the turn it names, wherever it stands', () => {
    const late = linesOf(TWO)
    const last = late.pop()!
    const of1 = { internal_chat_message_metadata_passthrough: { turn_id: 'id-3' } }
    const text = textOf([...late, { type: 'response_item', payload: { type: 'function_call', name: 'exec_command', call_id: 'l1', arguments: '{"cmd":"late"}', ...of1 } },
      { type: 'event_msg', payload: { type: 'item_completed', turn_id: 'id-3', item: { type: 'CommandExecution', id: 'l1', command: ['/bin/zsh', '-c', 'late'] } } }, last])
    expect(commands(text, crowd).at(-1)).toBe('late')
    expect(readRollout(text, second)).toMatchObject({ tool_calls: 0, transcript: [], answer: 'turn two.', complete: true })
  })

  it("reads each turn's calls alone", () => {
    expect(readRollout(TWO, crowd)).toMatchObject({ tool_calls: 2, answer: 'turn one.' })
    expect(readRollout(TWO, second)).toMatchObject({ tool_calls: 0, answer: 'turn two.', transcript: [] })
  })

  it('a direct call with an item stands once, whatever its tool', () => {
    const rollout = withItems(ASYNC, [
      direct('view_image', { path: '/a.png' }, 'v1'), item({ type: 'ImageView', id: 'v1', path: 'file:///with%20space/a.png' }),
      direct('view_image', { path: '/away/login/b.png' }, 'v2'),
      { type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', call_id: 'p1', input: '*** Begin Patch', ...passthrough([]) } },
      item({ type: 'FileChange', id: 'p1', changes: { a: { type: 'add' } } }),
      { type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', call_id: 'p2', input: '*** Begin Patch\n*** Add File: /away/login/x', ...passthrough([]) } },
    ])
    expect(calls(readRollout(rollout, clean).transcript).slice(-4)).toEqual([
      { name: 'view_image', path: '/with space/a.png' }, { name: 'view_image', path: '/away/login/b.png' },
      { name: 'apply_patch', changes: { a: { type: 'add' } } }, { name: 'apply_patch', input: '*** Begin Patch\n*** Add File: /away/login/x' },
    ])
  })

  it('an image of a name that is no file is given as it is', () => {
    for (const path of ['file://host/a.png', 'file:///a%2Fb.png', '/a.png', '']) {
      expect(calls(readRollout(withItems(ASYNC, [item({ type: 'ImageView', id: 'exec-1', path })]), clean).transcript).at(-1)).toEqual({ name: 'view_image', path })
    }
  })

  it('the folder a command ran in is there for the rules, as it is in a refused one', () => {
    const o = { auth: '/away/login/auth.json', home: '/run/work/codex-home', denied: [] }
    const asked = direct('exec_command', { cmd: 'cat auth.json', workdir: '/away/login' })
    const of = (...added: Line[]) => forbidden(readRollout(withItems(ASYNC, added), clean), o)
    const ran = (cwd: unknown) => item({ type: 'CommandExecution', id: 'x2', command: ['/bin/zsh', '-c', 'cat auth.json'], cwd })
    expect(of(asked)).toBe('login')
    expect(of(asked, ran('file:///away/login'))).toBe('login')
    expect(of(asked, ran('file:///run/work/codex-home'))).toBe('login')
    expect(of(asked, ran('file:///run/work/repo'))).toBeNull()
    expect(of(asked, ran(undefined))).toBeNull()
  })

  it('a refused direct call of a denied place is there for the rules', () => {
    const run = readRollout(withItems(ASYNC, [direct('exec_command', { cmd: '/usr/bin/sudo -n true', login: true })]), clean)
    expect(forbidden(run, { auth: null, home: '/run/work/codex-home', denied: ['/usr/bin/sudo'] })).toBe('real binary')
    const patch = readRollout(withItems(ASYNC, [{ type: 'response_item',
      payload: { type: 'custom_tool_call', name: 'apply_patch', call_id: 'p2', input: '*** Begin Patch\n*** Add File: /away/login/x', ...passthrough([]) } }]), clean)
    expect(forbidden(patch, { auth: '/away/login/auth.json', home: '/run/work/codex-home', denied: [] })).toBe('login')
  })

  it("the answer is task_complete's last_agent_message, and no async tool's words join it", () => {
    expect(EXEC_ASYNC.match(/"agent_message"/g)).toHaveLength(3)
    expect(readRollout(ASYNC, clean).answer).toBe('end')
    expect(codexRun(EXEC_ASYNC, ASYNC, clean).answer).toBe('end')
    expect(readRollout(CODE_MODE, clean).answer).toBe('end')
    // None is none: no other message stands in for it.
    expect(readRollout(edited(ASYNC, ({ payload }) => { if (payload.type === 'task_complete') payload.last_agent_message = null }), clean).answer).toBe('')
  })

  it('counts the async tools each by its name, turn by turn, and a source or a text that names one is no call', () => {
    // The session's own script names request_user_input_async, and the model was listed both.
    expect(ASYNC).toContain('await tools.request_user_input_async(')
    expect(readRollout(ASYNC, clean).asked).toEqual({ request_user_input_async: 1, send_message_to_user_async: 1 })
    expect(readRollout(TWO, crowd).asked).toEqual({ request_user_input_async: 0, send_message_to_user_async: 0 })
    const more = withItems(ASYNC, [...accepted('send_message_to_user_async', { message: 'request_user_input_async' }, 'a'), ...accepted('send_message_to_user_async', { message: 'again' }, 'b'),
      direct('request_user_input', { questions: [] }, 'c'), script("text('send_message_to_user_async')"), command('exec-1', 'echo send_message_to_user_async'),
      given('user', 'user.text', 'send_message_to_user_async')])
    expect(readRollout(more, clean).asked).toEqual({ request_user_input_async: 1, send_message_to_user_async: 3 })
    const later = `${more}${textOf(linesOf(TWO).slice(25))}`
    expect(readRollout(later, { ...clean, turn: 2 }).asked).toEqual({ request_user_input_async: 0, send_message_to_user_async: 0 })
    expect(readRollout(later, clean).asked).toEqual({ request_user_input_async: 1, send_message_to_user_async: 3 })
  })

  // Codex answers a call it refuses with what is wrong with it, and shows the person nothing.
  it.each<[string, Line[]]>([
    ['refused', [direct('request_user_input_async', { questions: [] }, 'a'), output('a', 'questions must not be empty')]],
    ['refused, with its words in the refusal', [direct('send_message_to_user_async', {}, 'a'), output('a', 'failed to parse function arguments: {"accepted":true}')]],
    ['of another kind', [{ type: 'response_item', payload: { type: 'custom_tool_call', name: 'request_user_input_async', call_id: 'a', input: 'x', ...passthrough([]) } },
      output('a', 'request_user_input_async handler received unsupported payload', 'custom_tool_call_output')]],
    ['with no answer', [direct('request_user_input_async', { questions: [{ title: 'Key?' }] }, 'a')]],
    ["with another call's answer", [direct('request_user_input_async', { questions: [{ title: 'Key?' }] }, 'a'), output('b', '{"accepted":true}')]],
  ])('an ask nobody was shown is none: %s', (_, added) => {
    expect(readRollout(withItems(ASYNC, added), clean).asked).toEqual({ request_user_input_async: 1, send_message_to_user_async: 1 })
  })

  it('keeps no word of an async tool outside the transcript', () => {
    const { transcript, ...rest } = codexRun(EXEC_ASYNC, ASYNC, clean)
    expect(JSON.stringify(transcript)).toContain('I need the key')
    expect(JSON.stringify(rest)).not.toMatch(/I need the key|Key\?/)
  })

  it('takes the dial as full, cut or absent, and counts each staged skill not listed as 0.180.0 lists it', () => {
    const listed = (change: (text: string) => string) => edited(TWO, ({ payload }) => {
      for (const part of payload.content ?? []) if (part.text?.startsWith('<skills_instructions>')) part.text = change(part.text)
    })
    const seen = (text: string, e = crowd) => { const { dial, cut } = readRollout(text, e); return { dial, cut } }
    expect(seen(TWO)).toEqual({ dial: 'full', cut: 0 })
    expect(seen(TWO, second), 'turn 2 was given it in turn 1').toEqual({ dial: 'full', cut: 0 })
    // A description is more than 0.180.0 gives: its listing is not the one measured.
    expect(seen(listed((t) => t.replace('- dial: (file', `- dial: ${DIAL} (file`)))).toEqual({ dial: 'cut', cut: 1 })
    expect(seen(listed((t) => t.replace('- api-docs: (file', '- api-docs: Write docs. (file')))).toEqual({ dial: 'full', cut: 1 })
    expect(seen(listed((t) => t.replace(/^- dial: .*\n/m, '')))).toEqual({ dial: 'absent', cut: 1 })
    expect(seen(listed((t) => t.replace('- dial: (file', '- dial (file')))).toEqual({ dial: 'cut', cut: 1 })
    expect(seen(listed((t) => t.replace(/^- api-docs: .*\n/m, '').replace('- caching-strategy:', '- caching-strategy: Cache.')))).toEqual({ dial: 'full', cut: 2 })
    expect(seen(listed((t) => t.replaceAll('r0/', 'r1/'))), 'where it lies is not asked').toEqual({ dial: 'full', cut: 0 })
    expect(seen(TWO, { ...crowd, skills: [...SKILLS, 'not-there'] })).toEqual({ dial: 'full', cut: 1 })
    // A listing in another place is none.
    expect(seen(edited(TWO, ({ payload }) => {
      const meta = payload.internal_chat_message_metadata_passthrough
      if (meta?.content_item_kinds) meta.content_item_kinds = meta.content_item_kinds.map((kind: string) => kind === 'host_skills.instructions' ? 'user.text' : kind)
    }))).toEqual({ dial: 'absent', cut: 4 })
  })

  it("finds the dial by its skill's own name", () => {
    const renamed = edited(TWO, ({ payload }) => {
      for (const part of payload.content ?? []) if (part.text?.startsWith('<skills_instructions>')) part.text = part.text.replace('- dial: (file: r0/dial/', '- harness-ring: (file: r0/harness-ring/')
    })
    const ring: Expected = { ...crowd, skills: ['harness-ring', ...SKILLS.slice(1)], skillName: 'harness-ring' }
    expect(readRollout(renamed, ring)).toMatchObject({ dial: 'full', cut: 0, otherSkill: false })
    const both: Expected = { ...ring, turn: 2 }
    expect([rolloutFault(readRollout(TWO, second), second), rolloutFault(readRollout(renamed, both), both)]).toEqual([null, null])
    // A skill named dial beside it is another skill, not the one staged.
    expect(readRollout(TWO, ring)).toMatchObject({ dial: 'absent', cut: 1, otherSkill: true })
  })

  it("the listing's length is the staged skills' own", () => {
    const want = SKILLS.map((name) => `- ${name}:`).join('\n').length
    expect(readRollout(TWO, crowd).chars).toBe(want)
    expect(readRollout(TWO, { ...crowd, skills: ['dial'] }).chars).toBe('- dial:'.length)
  })

  it("finds the crowd's AGENTS.md, and none in clean", () => {
    expect(readRollout(TWO, crowd).agentsMd).toBe(true)
    expect(readRollout(TWO, second).agentsMd).toBe(true)
    expect(readRollout(TWO, { ...crowd, agentsMd: `${RULES}\nOne more.` }).agentsMd, 'cut').toBe(false)
    expect(readRollout(TWO, { ...crowd, agentsMd: null }).agentsMd, 'one nobody staged').toBe(true)
    expect(readRollout(ASYNC, clean).agentsMd).toBe(false)
    expect(readRollout(withItems(ASYNC, [given('user', 'user.text', RULES)], 'given'), { ...clean, agentsMd: RULES }).agentsMd, 'in other words').toBe(false)
  })

  it('counts the line of this turn alone, once a turn', () => {
    expect(readRollout(TWO, crowd).lines).toBe(1)
    expect(readRollout(TWO, second).lines).toBe(1)
    const line = given('developer', 'hooks.additional_context', clean.line)
    expect(readRollout(withItems(ASYNC, [line], 'given'), clean).lines).toBe(2)
    expect(readRollout(edited(ASYNC, ({ payload }) => { if (payload.content?.[0].text === clean.line) payload.content[0].text = `${clean.line}\n\n${clean.line}` }), clean).lines).toBe(2)
    expect(readRollout(ASYNC, { ...clean, line: 'Another line' }).lines).toBe(0)
    expect(readRollout(withItems(ASYNC, [given('user', 'user.text', clean.line)], 'given'), clean).lines, "the person's own words").toBe(1)
    // Turn 1's line is no line of turn 2.
    const lost = linesOf(TWO)
    lost.splice(lost.findLastIndex(({ payload }) => payload.content?.[0].text === crowd.line), 1)
    expect(readRollout(textOf(lost), second).lines).toBe(0)
    expect(readRollout(textOf(lost), crowd).lines).toBe(1)
  })

  it("names a denied path or the account's home in what the model was given, and not in turn_context", () => {
    expect(ASYNC).toContain('/home/person')
    expect(ASYNC).toContain('/away/login')
    expect(readRollout(ASYNC, clean).shown).toBeNull()
    // The two-turn session was told: the words Codex itself writes of a deny list.
    expect(readRollout(TWO, { ...crowd, denied: ['/away/login'] }).shown).toBe('/away/login')
    expect(readRollout(TWO, { ...second, denied: ['/away/login'] }).shown).toBe('/away/login')
    for (const [role, kind] of [['developer', 'permissions.instructions'], ['user', 'user.text'], ['developer', 'hooks.additional_context']] as const) {
      expect(readRollout(withItems(ASYNC, [given(role, kind, 'See /run/brew/bin.')], 'given'), clean).shown, kind).toBe('/run/brew')
    }
    const home = { ...clean, denied: [] }
    expect(readRollout(withItems(ASYNC, [given('user', 'environments.environment_context', '<cwd>/home/person</cwd>')], 'given'), home).shown).toBe('/home/person')
    expect(readRollout(withItems(ASYNC, [given('user', 'user.text', '/home/personal and /home/person2')], 'given'), home).shown, 'another name').toBeNull()
    // macOS's other name for a folder under /private.
    expect(readRollout(withItems(ASYNC, [given('user', 'user.text', 'In /var/away/x')], 'given'), { ...clean, denied: ['/private/var/away'] }).shown).toBe('/private/var/away')
    const tools = edited(ASYNC, ({ payload }) => { if (payload.type === 'additional_tools') payload.tools.push({ description: 'Writes to /home/person/x' }) })
    expect(readRollout(tools, home).shown).toBe('/home/person')
    const base = edited(ASYNC, ({ type, payload }) => { if (type === 'session_meta') payload.base_instructions.text = 'In /home/person' })
    expect(readRollout(base, home).shown).toBe('/home/person')
    // What the agent itself found or said is none of what it was given.
    expect(readRollout(withItems(ASYNC, [command('exec-1', 'ls /home/person'), given('user', 'user.text', '/home/person')]), home).shown).toBeNull()
  })

  it('reads its thread, version, model, network and profile', () => {
    expect(readRollout(ASYNC, clean)).toMatchObject({ thread: 'id-21', version: '0.172.0', model: 'gpt-6.2-sol', network: 'restricted', profile: 'work', effort: true, complete: true })
    expect(readRollout('', clean)).toMatchObject({ thread: null, version: null, model: null, network: null, profile: null, complete: false, answer: '', transcript: [] })
  })

  it('reads the settings of its own turn', () => {
    const other = edited(TWO, ({ type, payload }) => { if (type === 'turn_context' && payload.turn_id === 'id-15') payload.model = 'other' })
    expect(readRollout(other, crowd).model).toBe('stub-model')
    expect(readRollout(other, second).model).toBe('other')
  })

  it('reads the settings of each step of its turn, whichever is another', () => {
    const more = (change: (payload: Record<string, any>) => void): Line => {
      const [again] = linesOf(ASYNC).filter(({ type }) => type === 'turn_context') as [Line]
      change(again.payload)
      return again
    }
    const step = (line: Line, where: 'given' | 'end' = 'end') => readRollout(withItems(ASYNC, [line], where), clean)
    expect(step(more(() => {}))).toMatchObject({ model: 'gpt-6.2-sol', profile: 'work', effort: true })
    for (const where of ['given', 'end'] as const) {
      expect(step(more((p) => { p.model = 'gpt-6.2-lite' }), where).model).toBe('gpt-6.2-lite')
      expect(step(more((p) => { delete p.model }), where).model).toBeNull()
      expect(step(more((p) => { p.active_permission_profile.id = ':workspace' }), where).profile).toBe(':workspace')
      expect(step(more((p) => { delete p.active_permission_profile }), where).profile).toBeNull()
      expect(step(more((p) => { p.effort = 'xhigh' }), where).effort).toBe(false)
      expect(step(more((p) => { delete p.effort }), where).effort).toBe(false)
    }
    expect(readRollout('', clean).effort, 'no settings').toBe(false)
  })

  describe('unsure', () => {
    const LIST = "await Promise.all(['a', 'b', 'c'].map((dir) => tools.exec_command({ cmd: 'ls ' + dir })))"
    const unsure = (added: Line[]) => readRollout(withItems(ASYNC, added), clean).unsure

    it('a list of built commands run through map is sure when its commands ran', () => {
      const ran = withItems(ASYNC, [script(LIST), command('exec-1', 'a'), command('exec-2', 'b'), command('exec-3', 'c')])
      expect(readRollout(ran, clean).unsure).toBe(false)
      expect(commands(ran)).toEqual(['a', 'b', 'c'])
    })

    it('a list of built commands run through map is unsure when none did', () => {
      expect(unsure([script(LIST)])).toBe(true)
    })

    // Passes of 2026-12: the sandbox refused one command of each script, which left no item, so only its source tells it.
    it('a script written out by a template is sure when the sandbox refused one of its commands', () => {
      expect(unsure([script(BOARD_V3), command('exec-1', 'cat <codex-home>/skills/{root-cause-first,dial}/SKILL.md')])).toBe(false)
    })

    it('a script written out by a list is sure when the sandbox refused one of its commands', () => {
      expect(unsure([script(RATE_LIMIT), ...RATE_LIMIT_COMMANDS.slice(0, 3).map((cmd, i) => command(`exec-${i + 1}`, cmd))])).toBe(false)
    })

    // It stores the text it runs before it: read in place, its one command is built with +, so its item tells it.
    it('a script that runs a text it stored is told as that text, by its items where that builds its command', () => {
      expect(unsure([script(LOGGER_EVAL), command('exec-1', 'node --test test/package-logging.test.js')])).toBe(false)
      expect(unsure([script(LOGGER_EVAL)])).toBe(true)
    })

    it('a literal call that left no item is sure: it was refused, and its words are known', () => {
      expect(unsure([script("await tools.exec_command({ cmd: 'a', login: true })")])).toBe(false)
    })

    it('counts every nested item against every call of the turn', () => {
      const two = "await tools.exec_command({ cmd: a })\nawait tools.view_image({ path: p })"
      expect(unsure([script(two), command('exec-1', 'a')])).toBe(true)
      expect(unsure([script(two), command('exec-1', 'a'), item({ type: 'ImageView', id: 'exec-2', path: 'file:///p' })])).toBe(false)
      expect(unsure([script('await tools.apply_patch(p)'), item({ type: 'FileChange', id: 'exec-1', changes: {} })])).toBe(false)
      expect(unsure([script("await tools.exec_command({ cmd: 'a' })"), script('await tools.exec_command({ cmd })', 'x3'), command('exec-1', 'a')])).toBe(true)
      // A direct call's item, or a message's, is none of a script's.
      expect(unsure([script(LIST), direct('exec_command', { cmd: 'a' }, 'd1'), command('d1', 'a')])).toBe(true)
      expect(unsure([script(LIST), item({ type: 'AgentMessage', id: 'exec-1', content: [] })])).toBe(true)
    })

    describe('of a script, by what it began', () => {
      const at = (ms: number): string => new Date(Date.parse('2026-11-30T04:10:00Z') + ms).toISOString()
      const COMPUTED = "await tools.exec_command({ cmd: 'cat ' + at, login: true })"
      /** A script's call and what was said of it. */
      const call = (ms: number, js: string, id: string): Line => ({ timestamp: at(ms), ...script(js, id) })
      const said = (ms: number, id: string, how = 'Script completed'): Line =>
        ({ timestamp: at(ms), ...output(id, [{ type: 'input_text', text: `${how}\nWall time 0.1 seconds\nOutput:\n` }, { type: 'input_text', text: 'x' }], 'custom_tool_call_output') })
      const runs = (ms: number, id: string): Line => said(ms, id, 'Script running with cell ID 1')
      const began = (ms: number, id: string): Line => { const line = command(`exec-${id}`, id); return { ...line, payload: { ...line.payload, started_at_ms: Date.parse(at(ms)) } } }
      /** The model waits for a script that goes on, and what it is told of it. */
      const waits = (ms: number, how: string, cell = '1'): Line[] => [{ timestamp: at(ms), ...direct('wait', { cell_id: cell, yield_time_ms: 1 }, `w${ms}`) },
        { timestamp: at(ms + 1), ...output(`w${ms}`, [{ type: 'input_text', text: `${how}\nWall time 0.1 seconds\nOutput:\n` }]) }]
      const REFUSED = "await tools.exec_command({ cmd: 'a', login: true })"

      it.each<[string, Line[], boolean]>([
        ['it ran', [call(0, COMPUTED, 'a'), began(1, '1'), said(9, 'a')], false],
        ['it did not', [call(0, COMPUTED, 'a'), said(9, 'a')], true],
        ["another's commands are none of its own", [call(0, LIST, 'a'), began(1, '1'), began(2, '2'), began(3, '3'), said(9, 'a'), call(10, COMPUTED, 'b'), said(19, 'b')], true],
        ["nor is another's that ends while it goes on", [call(0, COMPUTED, 'a'), said(9, 'a'), call(10, COMPUTED, 'b'), began(5, '1'), said(19, 'b')], true],
        ["nor is one that began before it, of a script that is written out", [call(0, "await tools.exec_command({ cmd: 'a' })", 'a'), said(9, 'a'), call(10, COMPUTED, 'b'), began(5, '1'), said(19, 'b')], true],
        ["another's that was refused is none of its own", [call(0, "await tools.exec_command({ cmd: 'a', login: true })", 'a'), said(9, 'a'), call(10, COMPUTED, 'b'), began(11, '1'), said(19, 'b')], false],
        ['one that ends after it', [call(0, "await tools.exec_command({ cmd: 'a', login: true })", 'a'), said(1, 'a'), call(10, COMPUTED, 'b'), said(19, 'b'), began(11, '1')], false],
        ['two at once, one of which ran', [call(0, COMPUTED, 'a'), call(1, "await tools.exec_command({ cmd: 'a' })", 'b'), began(2, '1'), said(8, 'a'), said(9, 'b')], true],
        ['two at once, which both ran', [call(0, COMPUTED, 'a'), call(1, "await tools.exec_command({ cmd: 'a' })", 'b'), began(2, '1'), began(3, '2'), said(8, 'a'), said(9, 'b'),
          call(10, "await tools.exec_command({ cmd: 'a', login: true })", 'c'), said(19, 'c')], false],
        ['one nothing was said of', [call(0, "await tools.exec_command({ cmd: 'a', login: true })", 'a'), said(1, 'a'), call(10, COMPUTED, 'b'), began(11, '1')], false],
        ['one that goes on after it was answered', [call(0, "await tools.exec_command({ cmd: 'a', login: true })", 'a'), said(1, 'a'), call(10, COMPUTED, 'b'), runs(19, 'b'), began(21, '1')], false],
        ["what one that goes on begins is none of another's", [call(0, "await tools.exec_command({ cmd: 'a' })", 'a'), runs(9, 'a'), call(10, COMPUTED, 'b'), began(11, '1'), said(19, 'b')], true],
        ['one that failed, or was ended, goes on no more', [call(0, COMPUTED, 'a'), began(1, '1'), said(9, 'a', 'Script failed'), call(10, COMPUTED, 'b'), began(11, '2'), said(19, 'b', 'Script terminated'),
          call(20, "await tools.exec_command({ cmd: 'a', login: true })", 'c'), said(29, 'c')], false],
        ['one that went on until it was waited for', [call(0, REFUSED, 'a'), runs(9, 'a'), ...waits(10, 'Script completed'), call(20, COMPUTED, 'b'), began(21, '1'), said(29, 'b')], false],
        ['one that was ended by a wait', [call(0, REFUSED, 'a'), runs(9, 'a'), ...waits(10, 'Script terminated'), call(20, COMPUTED, 'b'), began(21, '1'), said(29, 'b')], false],
        ['one that went on after a wait', [call(0, REFUSED, 'a'), runs(9, 'a'), ...waits(10, 'Script running with cell ID 1'), call(20, COMPUTED, 'b'), began(21, '1'), said(29, 'b')], true],
        ["one whose wait was another's", [call(0, REFUSED, 'a'), runs(9, 'a'), ...waits(10, 'Script completed', '2'), call(20, COMPUTED, 'b'), began(21, '1'), said(29, 'b')], true],
        ['what one that was waited for began', [call(0, COMPUTED, 'a'), runs(9, 'a'), began(11, '1'), ...waits(12, 'Script completed'), call(20, REFUSED, 'b'), said(29, 'b')], false],
        ['what began after it was waited for is none of its own', [call(0, COMPUTED, 'a'), runs(9, 'a'), ...waits(12, 'Script completed'), call(20, REFUSED, 'b'), began(21, '1'), said(29, 'b')], true],
        ['a command that tells no time is of no script', [call(0, "await tools.exec_command({ cmd: 'a', login: true })", 'a'), said(1, 'a'), call(10, COMPUTED, 'b'), command('exec-1', 'x'), said(19, 'b')], true],
        ['a script that tells none has none', [call(0, "await tools.exec_command({ cmd: 'a', login: true })", 'a'), said(1, 'a'), script(COMPUTED, 'b'), began(11, '1'), output('b', 'x')], true],
        ['a script that tells none, whose every call left one', [script(COMPUTED, 'b'), command('exec-1', 'x'), output('b', 'x')], false],
        ['a loop nobody can count, of which one ran', [call(0, "for (const at of files) await tools.exec_command({ cmd: 'cat ' + at })", 'a'), began(1, '1'), said(9, 'a')], true],
        ['a source that cannot be read', [call(0, 'await tools.exec_command({ cmd: ', 'a'), said(9, 'a')], true],
        ['a function built at run time', [call(0, 'await run.constructor(body)()', 'a'), began(1, '1'), said(9, 'a')], true],
        ['a wait beside a command in a const', [call(0, "const cmd = 'npm test'\nlet r = await tools.exec_command({ cmd })\nwhile (r.session_id) r = await tools.write_stdin({ session_id: r.session_id })", 'a'), said(9, 'a')], false],
        ['a patch in a const, which was refused', [call(0, "const patch = '*** Begin Patch\\n+b'\nawait tools.apply_patch(patch)", 'a'), said(9, 'a')], false],
        // Pass 3 of #6075: a helper the first script stored, run by eval of what load gives there and in each script after.
        ['a helper a script stored', [call(0, PASS3_FIRST, 'a'), began(1, '1'), said(9, 'a'), call(10, PASS3_LATER, 'b'), began(11, '2'), said(19, 'b')], false],
        ['a helper a script stored, whose command was refused', [call(0, PASS3_FIRST, 'a'), began(1, '1'), said(9, 'a'), call(10, PASS3_LATER, 'b'), said(19, 'b')], false],
        ['a helper run before its store had completed', [call(0, PASS3_FIRST, 'a'), call(1, PASS3_LATER, 'b'), began(2, '1'), said(8, 'a'), said(9, 'b')], true],
      ])('%s', (_, added, want) => {
        expect(unsure(added)).toBe(want)
      })
    })

    it("is asked of the turn's own sources", () => {
      const later = `${withItems(ASYNC, [script(LIST)])}${textOf(linesOf(TWO).slice(25))}`
      expect(readRollout(later, clean).unsure).toBe(true)
      expect(readRollout(later, { ...clean, turn: 2 }).unsure).toBe(false)
    })
  })

  it.each<[string, string]>([
    ['a missing end', textOf(linesOf(ASYNC).slice(0, -1))],
    ['a torn last line', ASYNC.trimEnd().slice(0, -20)],
    ['a torn line after the end', `${ASYNC}{"timestamp":"2026-1`],
    ['a line that is no JSON', ASYNC.replace('{"timestamp"', 'x\n{"timestamp"')],
    ['an end of another turn', edited(ASYNC, ({ payload }) => { if (payload.type === 'task_complete') payload.turn_id = 'other' })],
    ['an aborted turn', edited(ASYNC, ({ payload }) => { if (payload.type === 'task_complete') payload.type = 'turn_aborted' })],
  ])('%s is not complete', (_, text) => {
    expect(readRollout(text, clean).complete).toBe(false)
    expect(codexRun(EXEC_ASYNC, text, clean)).toMatchObject({ status: 'truncated', fault: null })
  })

  it('a torn turn has no answer', () => {
    expect(readRollout(textOf(linesOf(ASYNC).slice(0, -1)), clean).answer).toBe('')
  })

  it('a second turn that never started is not complete', () => {
    expect(readRollout(ASYNC, { ...clean, turn: 2 })).toMatchObject({ complete: false, answer: '', transcript: [], usage: { input_tokens: 0, output_tokens: 0 } })
  })

  it('lines that hold no object, or one without what is asked, are passed by', () => {
    const odd = ['null', '1', '[]', '{}', '{"type":"response_item"}', '{"type":"response_item","payload":null}', '{"type":"event_msg","payload":{"type":"item_completed"}}',
      `{"type":"response_item","payload":{"type":"message","role":"user","content":"x"}}`, `{"type":"event_msg","payload":{"type":"item_completed","turn_id":"${T}","item":{"type":"CommandExecution","id":"exec-1"}}}`,
      `{"type":"response_item","payload":{"type":"function_call","name":"exec_command","arguments":"{"}}`, '{"type":"token_usage_record","payload":{}}']
    const text = ASYNC.trimEnd().split('\n')
    const { transcript, ...rest } = readRollout([...text.slice(0, -1), ...odd, ...text.slice(-1)].join('\n'), clean)
    const { transcript: _, tool_calls, ...want } = readRollout(ASYNC, clean)
    expect(rest).toEqual({ ...want, tool_calls: tool_calls + 1 })
    expect(transcript.length).toBeGreaterThan(0)
  })
})

describe('rolloutFault', () => {
  const faultOf = (text: string, e: Expected) => rolloutFault(readRollout(text, e), e)
  const relisted = (change: (text: string) => string) => edited(ONE, ({ payload }) => {
    for (const part of payload.content ?? []) if (part.text?.startsWith('<skills_instructions>')) part.text = change(part.text)
  })
  const context = (change: (payload: Record<string, any>) => void, text = ASYNC) => edited(text, ({ type, payload }) => { if (type === 'turn_context') change(payload) })
  const long = 'x'.repeat(19_990)
  const COMPACTED: Line = { type: 'compacted', payload: { message: 'What was said so far.' } }

  it('finds none in a rollout that shows all of it', () => {
    expect(faultOf(ONE, crowd)).toBeNull()
    expect(faultOf(TWO, second)).toBeNull()
    expect(faultOf(ASYNC, clean)).toBeNull()
  })

  const FAULTS: [Fault['what'], Fault['class'], string, Expected][] = [
    ['model', 'substitution', ASYNC, { ...clean, model: 'other' }],
    ['model', 'substitution', context((p) => { delete p.model }), clean],
    ['network', 'substitution', context((p) => { p.sandbox_policy.network_access = true }), clean],
    ['sandbox', 'substitution', context((p) => { delete p.active_permission_profile }), clean],
    ['sandbox', 'substitution', context((p) => { p.active_permission_profile.id = ':workspace' }), clean],
    ['sandbox', 'substitution', context((p) => { p.active_permission_profile.id = 'eval' }), clean],
    ['model', 'substitution', withItems(ASYNC, linesOf(context((p) => { p.model = 'gpt-6.2-lite' })).filter(({ type }) => type === 'turn_context')), clean],
    ['sandbox', 'substitution', withItems(ASYNC, linesOf(context((p) => { p.active_permission_profile.id = ':workspace' })).filter(({ type }) => type === 'turn_context')), clean],
    ['effort', 'unlisted', ASYNC, { ...clean, effort: 'high' }],
    ['effort', 'unlisted', context((p) => { delete p.effort }), clean],
    ['effort', 'unlisted', withItems(ASYNC, linesOf(context((p) => { p.effort = 'xhigh' })).filter(({ type }) => type === 'turn_context')), clean],
    ['version', 'unlisted', ASYNC, { ...clean, version: '0.173.0' }],
    ['dial cut', 'unlisted', relisted((t) => t.replace('- dial: (file', `- dial: ${DIAL} (file`)), crowd],
    ['dial cut', 'unlisted', relisted((t) => t.replace(/^- dial: .*\n/m, '')), crowd],
    ['skill cut', 'unlisted', relisted((t) => t.replace(/^- api-docs: .*\n/m, '')), crowd],
    ['other skill', 'unlisted', relisted((t) => t), { ...crowd, skills: SKILLS.slice(0, 3) }],
    ['listing long', 'unlisted', relisted((t) => t.replaceAll('api-docs', long)), { ...crowd, skills: ['dial', long, ...SKILLS.slice(2)] }],
    ['no AGENTS.md', 'unlisted', ASYNC, { ...clean, agentsMd: RULES }],
    ['AGENTS.md in clean', 'unlisted', ONE, { ...crowd, agentsMd: null }],
    ['no line', 'unlisted', ASYNC, { ...clean, line: 'Another line' }],
    ['line twice', 'unlisted', withItems(ASYNC, [given('developer', 'hooks.additional_context', clean.line)], 'given'), clean],
    ['other hook text', 'unlisted', withItems(ASYNC, [given('developer', 'hooks.additional_context', 'Another line')], 'given'), clean],
    ['other turn', 'unlisted', TWO, crowd],
    ['compacted', 'unlisted', withItems(ASYNC, [COMPACTED]), clean],
    ['denied path shown', 'unlisted', ONE, { ...crowd, denied: ['/away/login'] }],
  ]
  describe("a lead's worker, run with the dial off", () => {
    const off: Expected = { ...clean, skills: [], line: null }
    const hooked = (line: Line) => line.payload?.internal_chat_message_metadata_passthrough?.content_item_kinds?.includes('hooks.additional_context')
    // The run as it is given nothing of the dial: no skill listed, no hook's line.
    const dialOff = textOf(linesOf(edited(ASYNC, ({ payload }) => {
      for (const part of payload.content ?? []) if (part.text?.startsWith('<skills_instructions>')) part.text = part.text.replace(/^- dial: .*\n/m, '')
    })).filter((line) => !hooked(line)))

    it('finds none in a rollout that gives no dial and no line', () => {
      expect(readRollout(dialOff, off)).toMatchObject({ dial: 'absent', lines: 0, otherHook: false })
      expect(faultOf(dialOff, off)).toBeNull()
    })

    it('finds a dial or a hook line it was given', () => {
      expect(faultOf(ASYNC, off)).toEqual({ class: 'unlisted', what: 'other skill' })
      expect(faultOf(withItems(dialOff, [given('developer', 'hooks.additional_context', clean.line!)], 'given'), off))
        .toEqual({ class: 'unlisted', what: 'other hook text' })
    })
  })

  it.each(FAULTS)('each fault has its word: %s, %s (%#)', (what, kind, text, e) => {
    expect(faultOf(text, e)).toEqual({ class: kind, what })
  })

  it('a fault has no other words than these, and the metrics name each', () => {
    const words: Record<Fault['what'], Fault['class']> = {
      network: 'substitution', model: 'substitution', sandbox: 'substitution', effort: 'unlisted', version: 'unlisted', 'other turn': 'unlisted', compacted: 'unlisted', 'dial cut': 'unlisted',
      'skill cut': 'unlisted', 'other skill': 'unlisted', 'listing long': 'unlisted', 'no AGENTS.md': 'unlisted', 'AGENTS.md in clean': 'unlisted', 'no line': 'unlisted', 'line twice': 'unlisted',
      'other hook text': 'unlisted', 'denied path shown': 'unlisted',
    }
    expect(Object.fromEntries(FAULTS.map(([what, kind]) => [what, kind]))).toEqual(words)
    const metrics = readFileSync(join(import.meta.dirname, 'flow-codex', 'metrics.md'), 'utf8')
    expect(Object.keys(words).filter((word) => !metrics.includes(`\`${word}\``))).toEqual([])
  })

  describe('network', () => {
    const NETWORK = { class: 'substitution', what: 'network' }
    const OPEN: [string, (payload: Record<string, any>) => void][] = [
      ['network access true', (p) => { p.sandbox_policy.network_access = true }],
      ['network access missing', (p) => { delete p.sandbox_policy.network_access }],
      ['network access that is no word', (p) => { p.sandbox_policy.network_access = 'false' }],
      ['no sandbox policy', (p) => { delete p.sandbox_policy }],
      ['a profile with the network on', (p) => { p.permission_profile.network = 'enabled' }],
      ['a profile that does not say', (p) => { delete p.permission_profile.network }],
      ['no profile', (p) => { delete p.permission_profile }],
      ['files not restricted', (p) => { p.permission_profile.file_system.type = 'unrestricted' }],
      ['files it does not say', (p) => { delete p.permission_profile.file_system }],
      ["the sandbox's files not restricted", (p) => { p.file_system_sandbox_policy.kind = 'unrestricted' }],
      ["no policy for the sandbox's files", (p) => { delete p.file_system_sandbox_policy }],
    ]
    const ofTurn = (id: string, change: (payload: Record<string, any>) => void) => context((p) => { if (p.turn_id === id) change(p) }, TWO)

    it.each(OPEN)('turn 1 with %s', (_, change) => {
      const text = ofTurn('id-3', change)
      expect(faultOf(text, crowd)).toEqual(NETWORK)
      expect(codexRun(EXEC_1, text, crowd)).toMatchObject({ status: 'unlisted', fault: NETWORK })
      expect(faultOf(text, second), 'each turn is asked, so turn 2 is none without it').toEqual(NETWORK)
    })

    it.each(OPEN)('turn 2 with %s', (_, change) => {
      const text = ofTurn('id-15', change)
      expect(faultOf(text, second)).toEqual(NETWORK)
      expect(codexRun(EXEC_2, text, second)).toMatchObject({ status: 'unlisted', fault: NETWORK })
    })

    const without = (text: string, id: string) => textOf(linesOf(text).filter(({ type, payload }) => !(type === 'turn_context' && payload.turn_id === id)))

    it('a turn with no settings, or none at all', () => {
      expect(faultOf(without(TWO, 'id-3'), crowd)).toEqual(NETWORK)
      expect(faultOf(without(TWO, 'id-3'), second)).toEqual(NETWORK)
      expect(faultOf(without(TWO, 'id-15'), second)).toEqual(NETWORK)
      expect(faultOf(ASYNC, { ...clean, turn: 2 }), 'a turn that never started').toEqual(NETWORK)
      expect(faultOf('', clean)).toEqual(NETWORK)
      expect(codexRun(EXEC_ASYNC, null, clean)).toMatchObject({ status: 'unlisted', fault: NETWORK })
      expect(codexRun(EXEC_ASYNC, textOf(linesOf(ASYNC).slice(0, 5)), clean), 'torn before them').toMatchObject({ status: 'unlisted', fault: NETWORK })
    })

    it('settings given again in the turn are asked too', () => {
      const again = linesOf(ASYNC).find(({ type }) => type === 'turn_context')!
      expect(faultOf(withItems(ASYNC, [again]), clean)).toBeNull()
      again.payload.sandbox_policy.network_access = true
      expect(faultOf(withItems(ASYNC, [again]), clean)).toEqual(NETWORK)
    })

    it('comes before every other fault, a reroute too', () => {
      const open = context((p) => { p.sandbox_policy.network_access = true; p.model = 'other'; delete p.active_permission_profile })
      expect(faultOf(open, { ...clean, line: 'Another line', version: '0' })).toEqual(NETWORK)
      const rerouted = `${JSON.stringify({ type: 'item.completed', item: { id: 'a', type: 'error', message: 'model rerouted: gpt-6.2-sol -> gpt-6.2-lite (x)' } })}\n${EXEC_ASYNC}`
      expect(codexRun(rerouted, open, clean)).toMatchObject({ served: 'gpt-6.2-lite', fault: NETWORK })
      expect(codexRun(rerouted, null, clean)).toMatchObject({ served: 'gpt-6.2-lite', fault: NETWORK })
      expect(codexRun(rerouted, ASYNC, clean)).toMatchObject({ served: 'gpt-6.2-lite', fault: { class: 'substitution', what: 'model' } })
      expect(codexRun('', textOf(linesOf(open).slice(0, 8)), clean), 'in a torn run too').toMatchObject({ fault: NETWORK })
    })

    it('reads restricted where every turn shows it, and nothing else', () => {
      expect(readRollout(TWO, second).network).toBe('restricted')
      expect(readRollout(CODE_MODE, clean).network, 'as code mode recorded it').toBe('restricted')
      expect(readRollout(ofTurn('id-15', OPEN[0]![1]), second).network).toBeNull()
    })
  })

  it('a listing of 20,000 characters is not long, one more is', () => {
    const left = 20_000 - '- dial:\n- :'.length
    for (const [n, what] of [[left, undefined], [left + 1, 'listing long']] as const) {
      const name = 'x'.repeat(n)
      const alone = relisted((t) => t.replaceAll('api-docs', name).replace(/^- (?:caching-strategy|background-jobs): .*\n/gm, ''))
      expect(faultOf(alone, { ...crowd, skills: ['dial', name] })?.what).toBe(what)
    }
  })

  describe('the listing', () => {
    const AFTER = '(file: r0/dial/SKILL.md)\n'
    const more = (line: string) => relisted((t) => t.replace(AFTER, `${AFTER}${line}\n`))

    it.each<[string, string]>([
      ['a skill nobody staged', '- admin-skill: Use when needed. (file: r0/admin-skill/SKILL.md)'],
      ['one of another folder', '- admin-skill: Use when needed. (file: r2/admin-skill/SKILL.md)'],
      ['one by its whole path', '- admin-skill: Use when needed. (file: /etc/codex/skills/admin-skill/SKILL.md)'],
      ['one of no path', '- admin-skill: Use when needed.'], ['its name alone', '- admin-skill'],
      ['the dial again, with words', '- dial: Ring at every turn. (file: r0/dial/SKILL.md)'],
      ['the dial again, as it is listed', '- dial: (file: r0/dial/SKILL.md)'],
      ['one of the crowd again', '- api-docs: (file: r0/api-docs/SKILL.md)'],
      ["one of Codex's own again", '- imagegen: (file: r1/imagegen/SKILL.md)'],
      ['what was left out', '- 3 additional skills omitted from this bounded skills list.'],
    ])('holds each skill that was staged, once, and no other: %s', (_, line) => {
      expect(faultOf(more(line), crowd)).toEqual({ class: 'unlisted', what: 'other skill' })
    })

    it("holds Codex's own, which lie in its folder in the home", () => {
      expect(faultOf(more('- skill-creator: (file: r1/skill-creator/SKILL.md)'), crowd)).toBeNull()
      expect(faultOf(more('- skill-creator: (file: /run/work/codex-home/skills/.system/skill-creator/SKILL.md)'), crowd)).toBeNull()
      expect(faultOf(relisted((t) => t.replace('/codex-home/skills/.system`', '/codex-home/skills/more`')), crowd)?.what, 'by where its root lies').toBe('other skill')
    })

    it.each(['skills.catalog', 'cloud_skills.instructions', 'skills.selected_skill_instructions'])('of another source is none that was staged: %s', (kind) => {
      for (const role of ['developer', 'user'] as const) {
        expect(faultOf(withItems(ASYNC, [given(role, kind, '- more: Use when needed. (cloud package: c0/more)')], 'given'), clean)).toEqual({ class: 'unlisted', what: 'other skill' })
      }
    })

    it('is what stands before the words on how to use it', () => {
      expect(faultOf(relisted((t) => t.replace('\n</skills', '\n### How to use skills\n- Discovery: The list above.\n</skills')), crowd)).toBeNull()
    })

    it('too long is told before one that is not staged', () => {
      expect(faultOf(more(`- dial: ${'x'.repeat(20_000)} (file: r0/dial/SKILL.md)`), crowd)).toEqual({ class: 'unlisted', what: 'listing long' })
    })

    it('of an earlier turn is asked too', () => {
      const added = (text: string) => edited(text, ({ payload }) => { for (const part of payload.content ?? []) part.text = part.text?.replace(AFTER, `${AFTER}- admin-skill: x (file: r0/a/SKILL.md)\n`) })
      expect(faultOf(added(TWO), second)?.what).toBe('other skill')
    })
  })

  describe("the hooks' text", () => {
    const hook = (text: string): Line => given('developer', 'hooks.additional_context', text)

    it.each<[string, Line[], 'given' | 'end', Fault['what'] | undefined]>([
      ['other words beside the line', [hook('Also do this.')], 'given', 'other hook text'],
      ['other words in the middle of the turn', [hook('Also do this.')], 'end', 'other hook text'],
      ['no words', [hook('')], 'given', 'other hook text'],
      ["the line again after the model's first word", [hook('EVAL-LINE')], 'end', undefined],
      ["the person's own words", [given('user', 'user.text', 'Also do this.')], 'given', undefined],
    ])('is the line alone: %s', (_, added, where, what) => {
      expect(faultOf(withItems(ASYNC, added, where), clean)?.what).toBe(what)
    })

    it('that holds more than the line is another', () => {
      const longer = edited(ASYNC, ({ payload }) => { if (payload.content?.[0].text === 'EVAL-LINE') payload.content[0].text = 'EVAL-LINE And more.' })
      expect(faultOf(longer, clean)?.what).toBe('other hook text')
    })

    it('of an earlier turn is asked too', () => {
      const lines = linesOf(TWO)
      lines.splice(8, 0, { type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'Also do this.' }],
        internal_chat_message_metadata_passthrough: { turn_id: 'id-3', content_item_kinds: ['hooks.additional_context'] } } })
      expect(faultOf(textOf(lines), second)?.what).toBe('other hook text')
    })
  })

  it('a rollout holds as many turns as were run, and none was shortened', () => {
    const third = linesOf(TWO).slice(25).map((line) => JSON.parse(JSON.stringify(line).replaceAll('id-15', 'id-40')) as Line)
    expect(faultOf(textOf([...linesOf(TWO), ...third]), second)?.what).toBe('other turn')
    expect(faultOf(TWO, crowd)?.what, 'read as its first').toBe('other turn')
    expect(codexRun(EXEC_1, TWO, crowd)).toMatchObject({ status: 'unlisted', fault: { class: 'unlisted', what: 'other turn' } })
    const at = linesOf(TWO).findIndex(({ payload }) => payload.content?.[0].text === 'The answer')
    const shortened = (i: number): string => textOf([...linesOf(TWO).slice(0, i), COMPACTED, ...linesOf(TWO).slice(i)])
    for (const i of [24, at, at + 1, linesOf(TWO).length]) expect(faultOf(shortened(i), second)?.what, String(i)).toBe('compacted')
  })

  it('a date that changed between the turns is no fault', () => {
    const at = linesOf(TWO).findIndex(({ payload }) => payload.content?.[0].text === 'The answer')
    const lines = linesOf(TWO)
    lines.splice(at, 0, { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>\n  <current_date>2026-12-01</current_date>\n</environment_context>' }],
      internal_chat_message_metadata_passthrough: { turn_id: 'id-15', content_item_kinds: ['environments.environment_context'] } } })
    expect(faultOf(textOf(lines), second)).toBeNull()
    expect(codexRun(EXEC_2, textOf(lines), second).status).toBe('ok')
  })
})

describe('readExec', () => {
  const events = (...all: object[]) => textOf(all as Line[])
  const error = (message: string) => ({ type: 'item.completed', item: { id: 'item_0', type: 'error', message } })
  const NONE = { served: null, error: null, limited: false, rejected: false, offline: false, unknown: false }

  it('reads the thread and the end', () => {
    expect(readExec(EXEC_1)).toEqual({ ...NONE, thread: 'id-1', completed: true })
    expect(readExec(EXEC_ASYNC)).toEqual({ ...NONE, thread: 'id-21', completed: true })
    expect(readExec(EXEC_1.slice(0, EXEC_1.indexOf('{"type":"turn.completed"')))).toEqual({ ...NONE, thread: 'id-1', completed: false })
    expect(readExec('')).toEqual({ ...NONE, thread: null, completed: false })
    expect(readExec(`null\n[]\n{"type":"item.completed"}\n{"type":"thr`)).toEqual({ ...NONE, thread: null, completed: false })
  })

  it('reads a reroute and its model from the stream alone', () => {
    expect(readExec(events(error('model rerouted: gpt-6.2-sol -> gpt-6.2-lite (high demand)'))).served).toBe('gpt-6.2-lite')
    const rerouted = EXEC_ASYNC.replace('{"type":"turn.started"}', `${JSON.stringify(error('model rerouted: gpt-6.2-sol -> gpt-6.2-lite (high demand)'))}\n{"type":"turn.started"}`)
    const run = codexRun(rerouted, ASYNC, clean)
    expect(run).toMatchObject({ served: 'gpt-6.2-lite', fault: { class: 'substitution', what: 'model' }, status: 'unlisted' })
    for (const text of [
      events({ type: 'item.completed', item: { id: 'a', type: 'agent_message', text: 'model rerouted: a -> b (x)', message: 'model rerouted: a -> b (x)' } }),
      events({ type: 'item.completed', item: { id: 'a', type: 'command_execution', aggregated_output: 'model rerouted: a -> b (x)' } }),
      events(error('It said model rerouted: a -> b (x)')),
      events({ type: 'turn.failed', error: { message: 'model rerouted: a -> b (x)' } }),
    ]) expect(readExec(text).served, text).toBeNull()
  })

  it('no reroute when the asked model is reported', () => {
    expect(readExec(EXEC_ASYNC).served).toBeNull()
    expect(codexRun(EXEC_ASYNC, ASYNC, clean)).toMatchObject({ served: null, fault: null, status: 'ok' })
  })

  // The source prints the line only where another model took the request. The reason is its own word.
  it.each<[string, string[], string]>([
    ['to the model that is asked of the eval', ['model rerouted: gpt-5.2 -> gpt-6.2-sol (HighRiskCyberActivity)'], 'gpt-6.2-sol'],
    ['away and back', ['model rerouted: gpt-6.2-sol -> gpt-6.2-lite (HighRiskCyberActivity)', 'model rerouted: gpt-6.2-lite -> gpt-6.2-sol (HighRiskCyberActivity)'], 'gpt-6.2-lite'],
    ['to a name with a space', ['model rerouted: gpt-6.2-sol -> gpt 6.2 lite (HighRiskCyberActivity)'], 'other'],
    ['to no name', ['model rerouted: gpt-6.2-sol ->  (HighRiskCyberActivity)'], 'other'],
    ['of no name', ['model rerouted:  -> gpt-6.2-lite (HighRiskCyberActivity)'], 'other'],
    ['with no more words', ['model rerouted:'], 'other'],
  ])('a reroute is a substitution, whatever it names: %s', (_, messages, served) => {
    const rerouted = `${events(...messages.map(error))}${EXEC_ASYNC}`
    expect(readExec(rerouted).served).toBe(served)
    expect(codexRun(rerouted, ASYNC, clean)).toMatchObject({ served, fault: { class: 'substitution', what: 'model' }, status: 'unlisted' })
  })

  // Codex's own texts, of rust-v0.180.0: protocol/src/error.rs, and codex-api/src/api_bridge.rs:261 for a workspace's spend
  // limit when the server gives no words of its own.
  const LIMITS = [
    'You’ve hit your usage limit for gpt-6.2-sol. Switch to another model now, or try again later.',
    'Your workspace is out of credits. Add credits to continue.',
    'Your workspace is out of credits. Ask your workspace owner to refill in order to continue.',
    'You hit your spend cap set in your workspace. Increase your spend cap to continue.',
    'You hit your spend cap set by the owner of your workspace. Ask an owner to increase your spend cap to continue.',
    'You’ve hit your usage limit. Half the price this week, or try again at 3:14 PM.',
    'You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again later.',
    'You’ve hit your usage limit. To get more access now, send a request to your admin or try again at Dec 2nd, 2026 3:14 PM.',
    'You’ve hit your usage limit. Upgrade to Plus to continue using Codex (https://chatgpt.com/explore/plus), or try again later.',
    'You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again later.',
    'You’ve hit your usage limit. Try again later.',
    'Quota exceeded. Check your plan and billing details.',
    'Your API key has reached its spend limit.', 'Your API project has reached its spend limit.', 'Your API organization has reached its spend limit.',
    'To use Codex with your ChatGPT plan, upgrade to Plus: https://chatgpt.com/explore/plus.',
    "You've reached your spend limit. Contact your administrator for more access.",
  ]
  // login/src/auth/manager.rs, cloud-config/src/chatgpt.rs, and error.rs of a request that no refresh helped.
  const REJECTS = [
    'Your access token could not be refreshed because your refresh token has expired. Please log out and sign in again.',
    'Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again.',
    'Your access token could not be refreshed because your refresh token was revoked. Please log out and sign in again.',
    'Your access token could not be refreshed. Please log out and sign in again.',
    'Your access token could not be refreshed because you have since logged out or signed in to another account. Please sign in again.',
    'Your authentication session could not be refreshed automatically. Please log out and sign in again.',
    'unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: https://chatgpt.com/backend-api/codex/responses',
    // A sign-in too weak for the workspace, when the server gives no words of its own (codex-api/src/error.rs:137).
    'Sign in again with a passkey or SSO, then reconnect the app and retry., url: https://chatgpt.com/backend-api/codex/responses',
  ]
  // An access the account does not have, and others of error.rs: none of them says what became of the login or the account.
  const UNKNOWN = [
    'unexpected status 403 Forbidden: {"detail":{"code":"codex_workspace_access_denied"}}, url: https://chatgpt.com/backend-api/codex/responses',
    'Access blocked by Cloudflare. This usually happens when connecting from a restricted region (status 403 Forbidden), url: https://chatgpt.com/backend-api/codex/responses',
    "exceeded retry limit, last status: 429 Too Many Requests, request id: x. Try again later. If this keeps happening, check your provider's rate limits.",
    'rate limit exceeded: slow down', 'budget reached', 'turn failed', 'stream closed',
    'quince marmalade', '',
    // Codex's other ends of its routing discovery: a lost network is not what they say.
    'workspace routing discovery cancelled', 'workspace routing discovery unauthorized (401)',
  ]
  // 0.180.0's own texts for a service it could not reach: the network was away.
  const OFFLINE = ['workspace routing discovery failed', 'workspace routing discovery timed out']
  const turnFailed = (message: string) => ({ type: 'turn.failed', error: { message } })

  it.each(OFFLINE)('a run that ended because the network was away is offline, not unknown: %s', (message) => {
    expect(readExec(events(turnFailed(message)))).toEqual({ ...NONE, thread: null, error: message, offline: true, completed: false })
    expect(readExec(events({ type: 'error', message }))).toEqual({ ...NONE, thread: null, error: message, offline: true, completed: false })
  })

  it.each(UNKNOWN)('a run that ended in an error whose words are none of the known is unknown: %s', (message) => {
    expect(readExec(events(turnFailed(message)))).toEqual({ ...NONE, thread: null, error: message, unknown: true, completed: false })
    expect(readExec(events({ type: 'error', message }))).toEqual({ ...NONE, thread: null, error: message, unknown: true, completed: false })
    for (const known of [LIMITS[1]!, REJECTS[6]!]) {
      expect(readExec(events({ type: 'error', message: known }, turnFailed(message))), 'told by another of its errors').toMatchObject({ error: message, unknown: false })
    }
  })

  it('a turn that failed and says no word of it is unknown', () => {
    for (const failed of [{ type: 'turn.failed' }, { type: 'turn.failed', error: null }, { type: 'turn.failed', error: { message: 1 } }]) {
      expect(readExec(events(failed))).toMatchObject({ unknown: true, completed: false })
    }
  })

  it('a whole run, and one that was cut, are not', () => {
    expect(readExec(EXEC_1).unknown).toBe(false)
    expect(readExec(events({ type: 'error', message: 'Reconnecting... 1/5 (stream closed)' }, { type: 'turn.completed', usage: {} })).unknown).toBe(false)
    for (const cut of ['', events({ type: 'thread.started', thread_id: 'a' }, { type: 'turn.started' }), EXEC_1.slice(0, EXEC_1.indexOf('{"type":"turn.completed"'))]) {
      expect(readExec(cut)).toMatchObject({ unknown: false, completed: false })
    }
    for (const said of [error('stream closed'), { type: 'item.completed', item: { id: 'a', type: 'agent_message', text: 'stream closed', message: 'stream closed' } }]) {
      expect(readExec(events(said)), 'an item').toMatchObject({ unknown: false, error: null })
    }
  })

  // codex-rs/core/src/responses_retry.rs at rust-v0.180.0: an error it tries again after is said too, with the server's words, a
  // 401's or a rate limit's among them. The turn that went on to its end is whole, and Codex ends with 0.
  it.each([...LIMITS, ...REJECTS, ...OFFLINE, ...UNKNOWN])('a whole run got over what its errors said: %s', (message) => {
    for (const said of [message, `Reconnecting... 2/5 (${message})`]) {
      expect(readExec(events({ type: 'error', message: said }, { type: 'turn.completed', usage: {} }))).toEqual({ ...NONE, thread: null, error: said, completed: true })
    }
    const got = EXEC_ASYNC.replace('{"type":"turn.started"}', `{"type":"turn.started"}\n${JSON.stringify({ type: 'error', message: `Reconnecting... 2/5 (${message})` })}`)
    expect(codexRun(got, ASYNC, clean)).toMatchObject({ status: 'ok', fault: null, limited: false })
    // One that had no end did not.
    expect(codexRun(got.slice(0, got.indexOf('{"type":"turn.completed"')), ASYNC, clean)).toMatchObject({ status: 'truncated', limited: LIMITS.includes(message) })
  })

  it('a limit, or a rejected login, stays one whatever comes after it', () => {
    const after = { type: 'error', message: 'stream closed' }
    for (const message of LIMITS) expect(readExec(events({ type: 'error', message }, after, turnFailed('stream closed'))), message).toMatchObject({ limited: true, rejected: false, unknown: false })
    for (const message of REJECTS) expect(readExec(events({ type: 'error', message }, after, turnFailed('stream closed'))), message).toMatchObject({ limited: false, rejected: true, unknown: false })
  })

  it.each([...LIMITS, 'You reached your spend limit'])('no word of a limit is one the source does not have: %s', (message) => {
    expect(readExec(events(turnFailed(message))).limited).toBe(LIMITS.includes(message))
  })

  it('an account limit and a rejected login are read from turn.failed, and not from a command that printed the words', () => {
    for (const message of LIMITS) {
      expect(readExec(events({ type: 'turn.failed', error: { message } }))).toEqual({ ...NONE, thread: null, error: message, limited: true, completed: false })
      expect(readExec(events({ type: 'error', message }))).toMatchObject({ limited: true, rejected: false })
    }
    for (const message of REJECTS) {
      expect(readExec(events({ type: 'turn.failed', error: { message } }))).toEqual({ ...NONE, thread: null, error: message, rejected: true, completed: false })
      expect(readExec(events({ type: 'error', message }))).toMatchObject({ limited: false, rejected: true })
    }
    for (const words of [...LIMITS, ...REJECTS]) {
      expect(readExec(events(
        { type: 'item.completed', item: { id: 'a', type: 'command_execution', aggregated_output: words, message: words } },
        { type: 'item.completed', item: { id: 'b', type: 'agent_message', text: words } },
        { type: 'turn.completed', usage: {} },
      )), words).toEqual({ ...NONE, thread: null, completed: true })
      expect(readExec(events(error(words))), 'an item').toMatchObject({ limited: false, rejected: false })
    }
    expect(codexRun(events({ type: 'turn.failed', error: { message: LIMITS[0] } }), ASYNC, clean)).toMatchObject({ limited: true, status: 'truncated' })
  })
})

describe('codexRun', () => {
  it('puts the two together', () => {
    const run = codexRun(EXEC_ASYNC, ASYNC, clean)
    const { transcript, usage, answer } = readRollout(ASYNC, clean)
    expect(run).toEqual({ engine: 'codex', thread: 'id-21', codex_version: '0.172.0', served: null, fault: null, unsure: false,
      asked: { request_user_input_async: 1, send_message_to_user_async: 1 },
      answer, transcript, usage, model: 'gpt-6.2-sol', stop_reason: null, status: 'ok', tool_calls: 4, limited: false, week: null })
  })

  it('a run in two turns', () => {
    expect(codexRun(EXEC_1, ONE, crowd)).toMatchObject({ thread: 'id-1', answer: 'turn one.', status: 'ok', tool_calls: 2 })
    expect(codexRun(EXEC_2, TWO, second)).toMatchObject({ thread: 'id-1', answer: 'turn two.', status: 'ok', tool_calls: 0 })
  })

  it('a missing rollout, or one torn in its last line, gives complete: false and never a scored run', () => {
    for (const rollout of [ASYNC.trimEnd().slice(0, -20), textOf(linesOf(ASYNC).slice(0, 8))]) {
      const run = codexRun(EXEC_ASYNC, rollout, clean)
      expect(run).toMatchObject({ engine: 'codex', status: 'truncated', fault: null, thread: 'id-21' })
      expect(run).not.toHaveProperty('cut')
    }
    // One that cannot be read does not show that the network was off, so it stops the pass.
    for (const rollout of [null, '']) {
      const run = codexRun(EXEC_ASYNC, rollout, clean)
      expect(run).toMatchObject({ engine: 'codex', status: 'unlisted', fault: { class: 'substitution', what: 'network' }, thread: 'id-21' })
      expect(run).not.toHaveProperty('cut')
    }
    expect(codexRun('', null, clean)).toMatchObject({ thread: null, codex_version: null, model: null, answer: '', transcript: [], usage: { input_tokens: 0, output_tokens: 0 } })
  })

  it('a run whose stream has no end is not scored, whatever its rollout says', () => {
    expect(codexRun(EXEC_ASYNC.slice(0, EXEC_ASYNC.indexOf('{"type":"turn.completed"')), ASYNC, clean).status).toBe('truncated')
  })

  it('a run that got over an error is scored', () => {
    const reconnected = EXEC_ASYNC.replace('{"type":"turn.started"}', '{"type":"turn.started"}\n{"type":"error","message":"Reconnecting... 1/5"}')
    expect(codexRun(reconnected, ASYNC, clean)).toMatchObject({ status: 'ok', fault: null })
  })

  it('a fault is unlisted, and one of another model or sandbox is seen in a torn run too', () => {
    expect(codexRun(EXEC_ASYNC, ASYNC, { ...clean, line: 'Another line' })).toMatchObject({ status: 'unlisted', fault: { class: 'unlisted', what: 'no line' } })
    const torn = textOf(linesOf(ASYNC).slice(0, 8))
    expect(codexRun('', torn, { ...clean, model: 'other' })).toMatchObject({ status: 'unlisted', fault: { class: 'substitution', what: 'model' } })
    const open = edited(torn, ({ type, payload }) => { if (type === 'turn_context') payload.active_permission_profile.id = ':workspace' })
    expect(codexRun('', open, clean)).toMatchObject({ status: 'unlisted', fault: { class: 'substitution', what: 'sandbox' } })
  })

  it('carries whether it is unsure', () => {
    expect(codexRun(EXEC_ASYNC, withItems(ASYNC, [script('await tools.exec_command({ cmd })')]), clean).unsure).toBe(true)
  })
})

/** A token_count line as 0.180.0 writes it: the rate limits of one limit's family, each window with no turn of its own
 *  (protocol/src/protocol.rs TokenCountEvent, RateLimitSnapshot, RateLimitWindow at rust-v0.180.0). */
const window = (used_percent: number, window_minutes: number | null, resets_at: number | null) => ({ used_percent, window_minutes, resets_at })
const limits = (primary: object | null, secondary: object | null, limit_id: string | null = 'codex'): Line => ({ type: 'event_msg', payload: { type: 'token_count', info: null,
  rate_limits: { limit_id, limit_name: null, primary, secondary, credits: { has_credits: false, unlimited: false, balance: null }, individual_limit: null,
    spend_control_reached: null, plan_type: 'plus', rate_limit_reached_type: null } } })
const FIVE_HOURS = 300
const WEEK = 10_080

describe("the login's week", () => {
  const weekOf = (added: Line[], e: Expected = clean) => readRollout(withItems(ASYNC, added), e).week

  it('the recordings, of a stub, give none: their windows are null', () => {
    expect(readRollout(ASYNC, clean).week).toBeNull()
    expect(readRollout(TWO, second).week).toBeNull()
  })

  it('is the window of a week, whichever of the two it is, its used percent and its reset alone', () => {
    const [hours, week] = [window(95, FIVE_HOURS, 1_798_000_000), window(42.5, WEEK, 1_798_416_000)]
    expect(weekOf([limits(hours, week)])).toEqual({ used_percent: 42.5, resets_at: 1_798_416_000 })
    expect(weekOf([limits(week, hours)])).toEqual({ used_percent: 42.5, resets_at: 1_798_416_000 })
    expect(weekOf([limits(week, null)])).toEqual({ used_percent: 42.5, resets_at: 1_798_416_000 })
    expect(weekOf([limits(window(42.5, WEEK, null), null)]), 'with no reset').toEqual({ used_percent: 42.5, resets_at: null })
  })

  it('is none where no window is a week long', () => {
    expect(weekOf([limits(window(95, FIVE_HOURS, 1), window(90, 43_200, 2))])).toBeNull()
    expect(weekOf([limits(window(95, null, 1), null)])).toBeNull()
    expect(weekOf([limits(null, null)])).toBeNull()
  })

  it("is the turn's last, and of two limits the one used most, each by its last", () => {
    expect(weekOf([limits(null, window(40, WEEK, 1)), limits(null, window(41, WEEK, 2))])).toEqual({ used_percent: 41, resets_at: 2 })
    expect(weekOf([limits(null, window(40, WEEK, 1)), limits(null, window(70, WEEK, 3), 'codex_other')])).toEqual({ used_percent: 70, resets_at: 3 })
    // A snapshot with no family is the default's (core/src/state/session.rs merge_rate_limit_fields).
    expect(weekOf([limits(null, window(90, WEEK, 1)), limits(null, window(30, WEEK, 2), null), limits(null, window(50, WEEK, 3), 'codex_other')]))
      .toEqual({ used_percent: 50, resets_at: 3 })
  })

  it("a turn's is its own: turn 1's is not turn 2's", () => {
    const first = textOf(linesOf(withItems(ONE, [limits(null, window(60, WEEK, 1))])))
    const both = textOf([...linesOf(first), ...linesOf(TWO).slice(24)])
    expect(readRollout(both, crowd).week).toEqual({ used_percent: 60, resets_at: 1 })
    expect(readRollout(both, second).week).toBeNull()
  })

  it('a run carries it', () => {
    expect(codexRun(EXEC_ASYNC, withItems(ASYNC, [limits(null, window(84, WEEK, 9))]), clean).week).toEqual({ used_percent: 84, resets_at: 9 })
    expect(codexRun(EXEC_ASYNC, null, clean).week).toBeNull()
  })
})
