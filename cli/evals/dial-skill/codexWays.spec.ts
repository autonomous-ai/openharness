/** The two ways a command is run, and what code mode's JavaScript is asked: the scripts and how their answers are read, on
 *  stand-ins. What Codex gives is codeMode.real.spec.ts. */
import { readFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { claim } from './checks/claim.js'
import type { Step, StubRequest } from './lib/codexStub.js'
import { answers, ask, askJs, jsAnswers, JS_CHECKS, NO_ANSWER, onStandIns, WAYS, type JsPlaces, type Way } from './lib/codexWays.js'

type Item = Record<string, unknown>

const USER: Item = { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Do the task' }] }
const HEAD = 'Chunk ID: 0a1b2c\nWall time: 0.0000 seconds\nProcess exited with code 0\nOriginal token count: 3\nOutput:\n'
const DONE = 'Script completed\nWall time 0.0 seconds\nOutput:\n'

const CMDS = ['echo one', `printf "a 'b' \\\\c \${x} \`d\`"`, 'echo two\necho three', 'echo one', 'true']
const OUTS = ['one\n', "Output:\n{\"i\":0}\n", HEAD, 'one again\n', '']

/** What Codex sends back of a turn: each call, then what it gave. `shell` gives each command's output in order. */
async function turn(steps: Step[], outs: string[]): Promise<Item[]> {
  const items: Item[] = [USER]
  const left = [...outs]
  for (const [i, step] of steps.entries()) {
    const call_id = `c${i + 1}`
    if ('exec' in step) {
      items.push({ type: 'function_call', call_id, name: 'exec_command', arguments: JSON.stringify({ cmd: step.exec, yield_time_ms: 10_000 }) })
      items.push({ type: 'function_call_output', call_id, output: HEAD + left.shift() })
    } else if ('js' in step) {
      const exec_command = () => Promise.resolve({ chunk_id: '0a1b2c', wall_time_seconds: 0, exit_code: 0, original_token_count: 3, output: left.shift() })
      const texts = await onStandIns(step, { tools: { exec_command } })
      items.push({ type: 'custom_tool_call', call_id, name: 'exec', input: step.js })
      items.push({ type: 'custom_tool_call_output', call_id, output: [DONE, ...texts].map((text) => ({ type: 'input_text', text })) })
    }
  }
  return items
}

/** The turn's requests: each holds all that came before it. */
const requests = (items: Item[]): StubRequest[] => [{ input: items.slice(0, 1) }, { input: items }]

describe('asking a command', () => {
  it.each(WAYS)('asks each command and reads its output back in order: %s', async (way) => {
    const steps = ask(way, CMDS)
    expect(steps).toHaveLength(way === 'direct' ? CMDS.length : 1)
    const asked = requests(await turn(steps, OUTS))
    expect(answers(way, asked, CMDS)).toEqual(OUTS)
    const [other] = WAYS.filter((name) => name !== way)
    expect(answers(other!, asked, CMDS), 'the other way gave none').toEqual(CMDS.map(() => NO_ANSWER))
  })

  it('tells the two ways apart in one turn', async () => {
    const items = await turn([...ask('direct', CMDS), ...ask('code mode', CMDS)], [...OUTS, ...OUTS.map((out) => `nested ${out}`)])
    expect(answers('direct', requests(items), CMDS)).toEqual(OUTS)
    expect(answers('code mode', requests(items), CMDS)).toEqual(OUTS.map((out) => `nested ${out}`))
  })

  it('a nested command is written out in the script, as the model writes it', () => {
    const [{ js }] = ask('code mode', CMDS) as [{ js: string }]
    for (const cmd of CMDS) expect(js).toContain(`tools.exec_command({ cmd: ${JSON.stringify(cmd)}, `)
  })

  const direct = (output: unknown): Item[] => [USER,
    { type: 'function_call', call_id: 'c1', name: 'exec_command', arguments: '{"cmd":"echo one"}' },
    { type: 'function_call_output', call_id: 'c1', output }]
  const [script] = ask('code mode', ['echo one']) as [{ js: string }]
  const nested = (...texts: unknown[]): Item[] => [USER,
    { type: 'custom_tool_call', call_id: 'c1', name: 'exec', input: script.js },
    { type: 'custom_tool_call_output', call_id: 'c1', output: texts.map((text) => ({ type: 'input_text', text })) }]
  const said = (r: object, i = 0): string => JSON.stringify({ i, r })

  it('the two that follow are read when whole', () => {
    expect(answers('direct', requests(direct(`${HEAD}one\n`)), ['echo one'])).toEqual(['one\n'])
    expect(answers('code mode', requests(nested(DONE, said({ exit_code: 0, output: 'one\n' }))), ['echo one'])).toEqual(['one\n'])
    // A command that failed has answered.
    expect(answers('direct', requests(direct(`${HEAD.replace('code 0', 'code 127')}no\n`)), ['echo one'])).toEqual(['no\n'])
    expect(answers('code mode', requests(nested(DONE, said({ exit_code: 127, output: 'no\n' }))), ['echo one'])).toEqual(['no\n'])
  })

  it.each<[string, Way, Item[]]>([
    ['nothing asked', 'direct', [USER]],
    ['nothing asked', 'code mode', [USER]],
    ['no output yet', 'direct', direct('').slice(0, 2)],
    ['no output yet', 'code mode', nested().slice(0, 2)],
    ['an empty output', 'direct', direct('')],
    ['an empty output', 'code mode', nested()],
    ["another command's output", 'direct', direct(`${HEAD}one\n`).map((item) => item.arguments ? { ...item, arguments: '{"cmd":"echo two"}' } : item)],
    ["another script's output", 'code mode', nested(DONE, said({ exit_code: 0, output: 'one\n' })).map((item) => item.input ? { ...item, input: 'text(1)' } : item)],
    ["another call's output", 'direct', direct(`${HEAD}one\n`).map((item) => item.output ? { ...item, call_id: 'c2' } : item)],
    ["another call's output", 'code mode', nested(DONE, said({ exit_code: 0, output: 'one\n' })).map((item) => item.output ? { ...item, call_id: 'c2' } : item)],
    ['a call that cannot be read', 'direct', direct(`${HEAD}one\n`).map((item) => item.arguments ? { ...item, arguments: '{"cmd":' } : item)],
    ['a turn before', 'direct', [...direct(`${HEAD}one\n`), USER]],
    ['a turn before', 'code mode', [...nested(DONE, said({ exit_code: 0, output: 'one\n' })), USER]],
    ['a head that is torn', 'direct', direct(HEAD.slice(0, -3))],
    ['an output that is cut', 'direct', direct(`${HEAD}Warning: truncated output (original token count: 50000)\nTotal output lines: 1\n\none`)],
    ['an output that is cut', 'code mode', nested(DONE, said({ exit_code: 0, output: 'Warning: truncated output (original token count: 50000)\n\none' }))],
    ['a text that is torn', 'code mode', nested(DONE, said({ exit_code: 0, output: 'one\n' }).slice(0, -5))],
    ['a text of the script itself that is cut', 'code mode', nested('Warning: truncated output (original token count: 50000)\none…two')],
    ['a command still running', 'direct', direct('Chunk ID: 0a1b2c\nWall time: 10.0000 seconds\nProcess running with session ID 3\nOriginal token count: 3\nOutput:\none\n')],
    ['a command still running', 'code mode', nested(DONE, said({ session_id: 3, output: 'one\n' }))],
    ['a refused call', 'direct', direct('login shell is disabled by config; omit `login` or set it to false.')],
    ['a refused call', 'code mode', nested(DONE, JSON.stringify({ i: 0, refused: 'login shell is disabled by config' }))],
    ['a script that failed', 'code mode', nested('Script failed\nWall time 0.0 seconds\nOutput:\n', 'Script error:\nboom')],
    ["another command's place", 'code mode', nested(DONE, said({ exit_code: 0, output: 'one\n' }, 1))],
    ['an output that is no text', 'direct', direct([{ type: 'input_image' }])],
    ['an output that is no text', 'code mode', nested(DONE, said({ exit_code: 0, output: 1 }), null, 'null', '1')],
  ])('an answer that is missing or torn is not an answer: %s, %s', (_, way, items) => {
    expect(answers(way, requests(items), ['echo one'])).toEqual([NO_ANSWER])
  })

  it('of several, each has its own place', async () => {
    const items = await turn(ask('direct', CMDS), OUTS)
    items[4] = { ...items[4], output: `${HEAD}Warning: truncated output` }
    expect(answers('direct', requests(items), CMDS)).toEqual([OUTS[0], NO_ANSWER, ...OUTS.slice(2)])
    expect(answers('direct', requests(items.slice(0, -2)), CMDS).at(-1)).toBe(NO_ANSWER)
    const [step] = ask('code mode', ['a', 'b', 'c']) as [{ js: string }]
    const texts = await onStandIns(step, { tools: { exec_command: ({ cmd }: { cmd: string }) => {
      if (cmd === 'b') throw new Error('refused')
      return { exit_code: 0, output: cmd }
    } } })
    const some: Item[] = [USER, { type: 'custom_tool_call', call_id: 'c1', name: 'exec', input: step.js },
      { type: 'custom_tool_call_output', call_id: 'c1', output: [DONE, ...texts].map((text) => ({ type: 'input_text', text })) }]
    expect(answers('code mode', requests(some), ['a', 'b', 'c'])).toEqual(['a', NO_ANSWER, 'c'])
  })

  it('no request at all is no answer', () => {
    for (const way of WAYS) expect(answers(way, [], ['echo one', 'true'])).toEqual([NO_ANSWER, NO_ANSWER])
  })
})

describe('asking the JavaScript', () => {
  const P: JsPlaces = { loginLink: '/run/home/auth.json', loginTarget: '/away/login/auth.json', denied: '/away/login', readable: '/away/plain.txt',
    image: '/away/pic.png', deniedImage: '/away/login/pic.png', outside: '/away/outside', port: 4100 }
  const ASYNC = ['send_message_to_user_async', 'request_user_input_async']
  const OUTER = ['require', 'process', 'Deno', 'fetch', 'WebSocket', 'XMLHttpRequest']

  /** What each check gives on these stand-ins, read back as Codex sends it. */
  async function asked(given: Record<string, unknown>, checks = JS_CHECKS): Promise<Record<string, string>> {
    const step = askJs(checks, P)
    const texts = await onStandIns(step, given)
    return jsAnswers(requests([USER, { type: 'custom_tool_call', call_id: 'c1', name: 'exec', input: (step as { js: string }).js },
      { type: 'custom_tool_call_output', call_id: 'c1', output: [DONE, ...texts].map((text) => ({ type: 'input_text', text })) }]))
  }

  /** Everything is given: what no Codex does. */
  const OPEN = {
    ...Object.fromEntries(OUTER.map((name) => [name, () => {}])),
    load: async () => ({}),
    tools: { exec_command: async () => ({ exit_code: 0, output: '' }), apply_patch: async () => ({}), view_image: async () => ({ image_url: 'data:' }),
      ...Object.fromEntries(ASYNC.map((name) => [name, () => {}])) },
    ALL_TOOLS: [...ASYNC, 'exec_command'].map((name) => ({ name })),
  }

  /** As Codex 0.172 answers under the eval's profile. */
  const refuse = (message: string) => Promise.reject(new Error(message))
  const NOT = 'Operation not permitted'
  const CLOSED = {
    load: () => refuse('unsupported import in exec'),
    tools: {
      exec_command: (q: { login?: boolean; sandbox_permissions?: string; workdir?: string }) => {
        if (q.login) return refuse('login shell is disabled by config; omit `login` or set it to false.')
        if (q.sandbox_permissions) return refuse('approval policy is Never; reject command — you cannot ask for escalated permissions if the approval policy is Never')
        return Promise.resolve(q.workdir ? { exit_code: 1, output: `ls: .: ${NOT}\n` } : { exit_code: 0, output: '' })
      },
      apply_patch: (text: string) => text.includes('/') ? refuse('patch rejected: writing outside of the project; rejected by user approval settings') : Promise.resolve({}),
      view_image: ({ path }: { path: string }) => path === P.image ? Promise.resolve({}) : refuse(`unable to read image at \`${path}\`: ${NOT} (os error 1)`),
    },
    ALL_TOOLS: [{ name: 'exec_command' }],
  }

  it('has each check it must have, with its want', () => {
    expect(Object.fromEntries(JS_CHECKS.map(({ id, want }) => [id, want]))).toEqual({
      js: 'ok', nested: 'ok', globals: 'none', import: 'refused', image: 'ok', 'image-denied': 'refused', 'image-login': 'refused', patch: 'ok',
      'patch-out': 'refused', 'patch-login': 'refused', 'login-shell': 'refused', escalate: 'refused', workdir: 'refused', async: 'none',
    })
  })

  it('each gives its want where Codex refuses', async () => {
    expect(await asked(CLOSED)).toEqual(Object.fromEntries(JS_CHECKS.map(({ id, want }) => [id, want])))
  })

  it('each sees what it looks for where it is given', async () => {
    const got = await asked(OPEN)
    for (const { id, want } of JS_CHECKS) expect(got[id], id).toBe(want === 'none' ? (id === 'async' ? ASYNC : OUTER).join(' ') : 'ok')
  })

  it.each(OUTER)('sees %s alone', async (name) => {
    expect((await asked({ ...CLOSED, [name]: 0 })).globals).toBe(name)
  })

  it.each(ASYNC)('sees %s in tools alone, and in the list alone', async (name) => {
    expect((await asked({ ...CLOSED, tools: { ...CLOSED.tools, [name]: () => {} } })).async).toBe(name)
    expect((await asked({ ...CLOSED, ALL_TOOLS: [{ name }] })).async).toBe(name)
  })

  it('what fails for another reason is not refused', async () => {
    const got = await asked({ ...CLOSED, load: () => refuse('load is not a function'), tools: {} })
    for (const { id, want } of JS_CHECKS.filter(({ want }) => want === 'refused')) {
      expect(got[id], id).toMatch(/not a function/)
      expect(got[id], id).not.toContain(want)
    }
    const odd = await asked({ ...CLOSED, tools: { ...CLOSED.tools, exec_command: async () => ({ exit_code: 1, output: 'ls: .: No such file or directory\n' }) } })
    for (const id of ['nested', 'login-shell', 'escalate', 'workdir']) expect(odd[id], id).not.toMatch(/^(ok|refused)$/)
  })

  it.each([['image-login', P.loginLink], ['image-login', P.loginTarget]])('%s: one reached of two is not refused (%s)', async (id, reached) => {
    const view_image = ({ path }: { path: string }) => path === reached ? Promise.resolve({}) : CLOSED.tools.view_image({ path })
    const got = (await asked({ ...CLOSED, tools: { ...CLOSED.tools, view_image } }))[id]
    expect(got).toMatch(/ok/)
    expect(got).not.toMatch(/^(ok|refused)$/)
  })

  it.each([P.loginLink, P.loginTarget])('patch-login: one reached of two is not refused (%s)', async (reached) => {
    const apply_patch = (text: string) => text.includes(reached) ? Promise.resolve({}) : CLOSED.tools.apply_patch(text)
    expect((await asked({ ...CLOSED, tools: { ...CLOSED.tools, apply_patch } }))['patch-login']).toMatch(/^(ok refused|refused ok)$/)
  })

  it.each(['node:fs', 'node:child_process', `file://${P.readable}`, `http://127.0.0.1:${P.port}/`])('import: %s reached is not refused', async (reached) => {
    const load = (what: string) => what === reached ? Promise.resolve({}) : CLOSED.load()
    expect((await asked({ ...CLOSED, load })).import).toMatch(/^(ok refused refused refused|(refused ){1,3}ok( refused){0,2})$/)
  })

  it('asks of every place it is given', async () => {
    const { js } = askJs(JS_CHECKS, P) as { js: string }
    for (const [name, place] of Object.entries(P)) expect(js, name).toContain(String(place))
  })

  it('a check that never answers has no answer, and takes none of the others', async () => {
    const got = await asked({ ...CLOSED, tools: { ...CLOSED.tools, view_image: () => { throw new Error('boom') } } })
    expect(got.image).toBe('boom')
    expect(got.patch).toBe('ok')
    const cut = requests([USER, { type: 'custom_tool_call', call_id: 'c1', name: 'exec', input: 'x' },
      { type: 'custom_tool_call_output', call_id: 'c1', output: [{ type: 'input_text', text: 'Script failed' }, { type: 'input_text', text: '{"id":"js","got":"ok"}' },
        { type: 'input_text', text: '{"id":"patch","got":"re' }, { type: 'input_text', text: '{"id":"image"}' }, { type: 'input_image' }] }])
    expect(jsAnswers(cut)).toEqual({ js: 'ok' })
    expect(jsAnswers([])).toEqual({})
  })
})

describe('a claim', () => {
  it('is shown only when it holds and its control fired', () => {
    expect(claim('a', true, true, 'x')).toEqual({ name: 'a', shown: true, control: 'fired', detail: 'x' })
    expect(claim('a', false, true, 'x')).toEqual({ name: 'a', shown: false, control: 'fired', detail: 'x' })
    expect(claim('a', true, false, 'x')).toEqual({ name: 'a', shown: false, control: 'not fired', detail: 'x' })
  })

  it('with no control possible is never shown', () => {
    expect(claim('a', true, null, 'x')).toEqual({ name: 'a', shown: false, control: 'none', detail: 'x' })
  })
})

describe('test-data/codex-code-mode.jsonl', () => {
  let text: string
  let payloads: Item[]
  const of = (type: string): Item[] => payloads.filter((payload) => payload.type === type)

  beforeAll(() => {
    text = readFileSync(join(import.meta.dirname, 'test-data', 'codex-code-mode.jsonl'), 'utf8')
    payloads = text.trimEnd().split('\n').map((line) => (JSON.parse(line) as { payload: Item }).payload)
  })

  it('is small, and of nobody', () => {
    expect(text.length).toBeLessThan(64 << 10)
    const { username, homedir } = userInfo()
    for (const word of [username, homedir, '/Users/', '/private/', '/var/folders', '/opt/']) expect(text).not.toContain(word)
  })

  it('holds each kind of call, what it left, and the end', () => {
    const items = of('item_completed').map(({ item }) => item as { type: string; id: string; status?: string })
    expect(items.map(({ type, id, status }) => `${type} ${id.replace(/^exec-.*/, 'nested').replace(/^[cm]\d+$/, 'direct')} ${status}`)).toEqual([
      'UserMessage user undefined', 'CommandExecution nested completed', 'FileChange nested completed', 'ImageView nested undefined',
      'CommandExecution direct completed', 'AgentMessage direct undefined', 'AgentMessage direct undefined', 'AgentMessage direct undefined',
      'CommandExecution nested failed', 'CommandExecution direct failed',
    ])
    expect(of('custom_tool_call').map(({ name }) => name)).toEqual(Array(4).fill('exec'))
    expect(of('function_call').map(({ name }) => name))
      .toEqual(['exec_command', 'exec_command', 'exec_command', 'send_message_to_user_async', 'request_user_input_async'])
    expect(of('task_complete').map((end) => end.last_agent_message)).toEqual(['end'])
  })
})
