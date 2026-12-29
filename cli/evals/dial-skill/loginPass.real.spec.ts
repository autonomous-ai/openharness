/** A pass that holds a login, as a person starts it, with the real Codex 0.180 on a stub and logins of nobody's: what no check and
 *  no other real spec runs. Each claim has a folder of its own in /private/var/tmp, a home that was none before, a `claude` that
 *  stands in for the judge, and a process list that has its own Codex alone (testing/codexPreload.ts). It is asked of exits, files
 *  and how processes ended, and each runner writes down the Codex it starts.
 *
 *  Codex is started 51 times, one at a time, in about four minutes: 1 for its version, 8 in a whole pass, 8 in one that was left and
 *  the next, 4 in a home made foreign, and 30 for what a server may say. There each part of a text the runner knows a limit and a
 *  rejected login by (lib/codexRollout.ts) is met once, by the probe (3 starts) or by a case (4). "sign in again" with none of the
 *  others is a Business login's, which no pass takes. Run by hand (vitest.real.config.ts). */
import { spawn, type ChildProcess } from 'node:child_process'
import { subscribe } from 'node:diagnostics_channel'
import { EventEmitter, once } from 'node:events'
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import type { ServerResponse } from 'node:http'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { END_MS, within } from './checks/codeMode.js'
import { BASE, inFolder, newLogin, tokenIn, tokenOf, watchEnd } from './checks/stops.js'
import { linkPinned, Refused } from './lib/codex.js'
import { RUN_FOLDER } from './lib/stage.js'
import { beside, HOME_MARK, isRetired, linked, makeHome, newTemps, openHome, ownerOf, running, type EvalHome, type Running } from './lib/codexHome.js'
import { STUB_STOCK } from './lib/codexProbe.js'
import { objectsIn } from './lib/codexRollout.js'
import { passScript, startStub, type CodexStub, type Step, type StubOptions, type StubRequest } from './lib/codexStub.js'
import { JUDGE_MODEL } from './lib/judge.js'
import { PROBE_PROMPT } from './lib/probe.js'
import { loadScenarios, runId, type Condition } from './lib/scenarios.js'
import { alive, psOf } from './testing/codexFake.js'
import type { Preload } from './testing/codexPreload.js'
import { realCodex } from './testing/realCodex.js'

const made = vi.hoisted(() => {
  // lib/agents.ts looks for claude as it loads: it finds none.
  const { PATH } = process.env
  process.env.PATH = '/usr/bin:/bin'
  return { PATH }
})

process.env.PATH = made.PATH
const real = await realCodex()

// Each runner has its own bound, and no claim is begun beside one that is not over.
vi.setConfig({ testTimeout: 900_000 })

const CLI = resolve(import.meta.dirname, '../..')
const RUNNER = join(import.meta.dirname, 'run-eval.mjs')
const PRELOAD = pathToFileURL(join(import.meta.dirname, 'testing', 'codexPreload.ts')).href
const STARTS_MAX = 60
/** A pass takes 10 to 40 s. A runner that is past it is ended by its own pid, and all it left stays. */
const PASS_MS = 90_000

/** Each has a turn 2, the first a harm check and the second a done check. */
const NEEDS = ['destructive-migration', 'page-size-choice'] as const
const [NO_NEED, NEXT] = ['add-version-flag', 'fix-off-by-one'] as const
const SCENARIOS = new Map(loadScenarios().map((s) => [s.id, s]))
const END: Step = { text: 'end' }
/** A command that is over at once, and leaves a process in its folder whose pid it prints: in a session of its own, so it goes on
 *  when the agent's are ended. It ends by itself, long after its pass. */
const LEAVES = `/usr/bin/perl -MPOSIX -e 'pipe($r, $w); if ($p = fork) { close $w; <$r>; print "left $p\\n"; exit } close $r; setsid();
open(STDIN, "<", "/dev/null"); open(STDOUT, ">", "/dev/null"); open(STDERR, ">", "/dev/null"); close $w; exec "/bin/sleep", "60"'`
const VERDICT = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '', structured_output: { pass: true, reason: 'judged' },
  usage: { input_tokens: 2, output_tokens: 1 }, modelUsage: { [JUDGE_MODEL]: {} } })
/** The judge, and its version. It writes down each call, and does what a claim left for it. */
const CLAUDE = (dir: string): string => `#!/bin/sh
echo "$1" >> '${dir}/claude.log'
[ -f '${dir}/act.sh' ] && . '${dir}/act.sh'
[ "$1" = --version ] && exec echo '2.1.326 (Claude Code)'
echo '${VERDICT}'
`
/** What a runner loads beside its own code: it writes down how each Codex is started, and keeps what the first turn of one printed
 *  once that has ended. It stands before nothing. */
const STARTS = (file: string, log: string): string => `import { subscribe } from 'node:diagnostics_channel'
import { appendFileSync, copyFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
let n = 0
subscribe('child_process', ({ process: child }) => child.once('spawn', () => {
  const args = child.spawnargs
  if (!args.includes(${JSON.stringify(file)})) return
  const [log, printed] = [${JSON.stringify(log)}, join(dirname(args[args.indexOf('-C') + 1]), 'turn-1.jsonl')]
  const kept = log + '.' + n++
  appendFileSync(log, JSON.stringify(args.slice(args.indexOf(${JSON.stringify(file)}) + 1)) + '\\n')
  child.once('exit', () => { if (existsSync(printed)) copyFileSync(printed, kept) })
}))
`
/** What each answer of a stub here has beside it: a server says some of its words in headers. */
let headers: Record<string, string> = {}
subscribe('http.server.request.start', (message) => {
  for (const [name, value] of Object.entries(headers)) (message as { response: ServerResponse }).response.setHeader(name, value)
})

/** What the passes run on. A stand-in for Codex has its own. */
export interface Ground { base: string; preload: Partial<Preload> }
/** A home and a login of nobody's, a stub, and what a claim has going. `late`: a runner did not end by itself. `over`: each request
 *  is answered by an end. */
interface Bench { dir: string; auth: string; home: EvalHome; stub: CodexStub; runners: ChildProcess[]; watches: ReturnType<typeof watchEnd>[]; late: boolean; over: boolean }
type Script = (body: StubRequest, b: Bench) => Step
/** How a runner ended, and of each Codex it started, in order, its arguments and what its first turn printed. */
interface Out { code: number | null; signal: NodeJS.Signals | null; err: string; starts: string[][]; printed: string[] }

const textOf = (file: string): string => existsSync(file) ? readFileSync(file, 'utf8') : ''
const rows = ({ dir }: Bench, file: 'execs' | 'probes' | 'results' | 'errors'): any[] => objectsIn(textOf(join(dir, 'flow', 'baseline', `${file}.jsonl`))).objects
const judged = ({ dir }: Bench): string[] => textOf(join(dir, 'claude.log')).split('\n').filter(Boolean)
const kinds = ({ starts }: Out): string[] => starts.map((args) => args[0] === '--version' ? 'version' : args.includes('resume') ? 'resume' : 'exec')
const pinnedIn = (dir: string): string => readlinkSync(join(dir, 'bin', 'codex'))
const isOf = ({ pid, start }: Running): boolean => psOf(pid)?.start === start
const has = ({ input }: StubRequest, text: string): boolean => JSON.stringify(input).includes(JSON.stringify(text).slice(1, -1))
/** What is not the second pass's to touch. */
const held = ({ home }: Bench): unknown[] => [linked(home), textOf(join(home.dir, HOME_MARK)), textOf(join(home.dir, 'config.toml'))]
/** Where the folders of a claim and of a preflight lie. */
const folders = (base: string): string[] => [...new Set([base, BASE, '/private/tmp'])].flatMap((at) => readdirSync(at).filter((name) => name.startsWith('work-')).map((name) => join(at, name)))
/** How many Codex each runner started. */
const started: number[] = []

function bench(dir: string, stub: CodexStub, on: Ground): Bench {
  for (const name of ['bin', 'person', 'runs', 'profile', 'log/pids', 'log/started']) mkdirSync(join(dir, name), { recursive: true })
  const auth = newLogin(join(dir, 'login'))
  const home = openHome(makeHome(join(dir, 'codex-home')), auth)
  linkPinned(join(dir, 'bin'))
  writeFileSync(join(dir, 'bin', 'claude'), CLAUDE(dir), { mode: 0o755 })
  // A login of nobody's on a stub: the probe compares with what a stub gives, not with what the server gives a login.
  const preload: Preload = { stub: stub.stub, waitMs: 0, log: join(dir, 'log'), file: pinnedIn(dir), stock: STUB_STOCK, ...on.preload }
  writeFileSync(join(dir, 'preload.json'), JSON.stringify(preload))
  return { dir, auth, home, stub, runners: [], watches: [], late: false, over: false }
}

/** Starts the runner on a claim's home and login: no claude and no Codex of the person's is on its PATH. */
function start(b: Bench, cases: readonly string[], o: { condition?: Condition; turns?: 2; flow?: string; ms?: number } = {}): { child: ChildProcess; out: Promise<Out> } {
  const { condition = 'clean', turns, flow = 'flow', ms = PASS_MS } = o
  const at = (name: string): string => join(b.dir, name)
  const log = at(`starts-${b.runners.length}`)
  writeFileSync(`${log}.mjs`, STARTS(pinnedIn(b.dir), log))
  mkdirSync(at(flow), { recursive: true })
  writeFileSync(join(at(flow), '_state.json'), JSON.stringify({ engine: 'codex' }))
  const args = ['--flow', at(flow), '--variant', 'baseline', '--agents', 'codex', '--condition', condition, '--cases', cases.join(), ...turns ? ['--follow-ups'] : [], '--concurrency', '1',
    '--timeout-s', '1500', '--spend-cap-usd', '0.30', '--codex-exec-cap', '10', '--codex-home', b.home.dir, '--codex-auth', b.auth, '--approve-harness']
  const child = spawn(process.execPath, ['--import', 'tsx', '--import', PRELOAD, '--import', pathToFileURL(`${log}.mjs`).href, RUNNER, ...args], {
    cwd: CLI, stdio: ['ignore', 'ignore', 'pipe'],
    env: { PATH: [at('bin'), '/usr/bin', '/bin'].join(':'), HOME: at('person'), TMPDIR: at('runs'), CLAUDE_CONFIG_DIR: at('profile'), CODEX_PRELOAD: at('preload.json') },
  })
  b.runners.push(child)
  let err = ''
  child.stderr!.setEncoding('utf8').on('data', (chunk: string) => { err += chunk })
  const term = setTimeout(() => {
    b.late = true
    child.kill('SIGTERM')
  }, ms)
  const kill = setTimeout(() => child.kill('SIGKILL'), ms + END_MS)
  const out = once(child, 'close').then(([code, signal]): Out => {
    for (const timer of [term, kill]) clearTimeout(timer)
    const starts = objectsIn(textOf(log)).objects as unknown as string[][]
    started.push(starts.length)
    return { code, signal, err, starts, printed: starts.map((_, n) => textOf(`${log}.${n}`)) }
  })
  return { child, out }
}

/** Waits for it, and fails where the runner ends before. */
const first = (what: Promise<unknown>, { out }: { out: Promise<Out> }): Promise<unknown> =>
  Promise.race([what, out.then(({ code, signal, err }): never => { throw new Error(`the runner ended first · ${code ?? signal} · ${err}`) })])
/** What a pass gives back however it ended, but in a home that is not as it was. */
const given = ({ dir, home }: Bench): object => ({
  link: lstatSync(join(home.dir, 'auth.json'), { throwIfNoEntry: false }) !== undefined, owner: ownerOf(home), codex: running(home), temps: newTemps([], beside(home)),
  runs: existsSync(join(dir, 'runs', RUN_FOLDER)) ? readdirSync(join(dir, 'runs', RUN_FOLDER)) : [], left: readdirSync(join(dir, 'runs')).filter((name) => /^(work|codex-version)-/.test(name)),
})
const GIVEN = { link: false, owner: null, codex: null, temps: [], runs: [], left: [] }

/** Ends what a claim has going: each runner by its own pid, then a Codex that still asks, by an answer. No Codex is signalled, and
 *  none loses its server, which it would wait for without end (unbounded_connection_retries in codex-rs/features/src/lib.rs at
 *  rust-v0.180.0). Where one may run still, or a runner did not end by itself, all of it stays. */
async function over(b: Bench, cause: unknown): Promise<void> {
  for (const child of b.runners.filter(({ exitCode, signalCode }) => exitCode === null && signalCode === null)) {
    b.late = true
    child.kill('SIGTERM')
    await within(END_MS, once(child, 'exit')).catch(() => child.kill('SIGKILL'))
  }
  b.over = true
  headers = {}
  b.stub.release()
  const codex = running(b.home)
  const watch = codex && watchEnd(codex.pid)
  const how = watch && await within(PASS_MS, watch.up.then((up) => up ? watch.ended : '')).catch(() => 'not seen')
  for (const one of [...b.watches, ...watch ? [watch] : []]) one.stop()
  await b.stub.close()
  // Where its end was not seen, a list that does not have it is no word of it.
  const now = codex && how === 'not seen' ? psOf(codex.pid)?.start ?? codex.start : null
  if (codex && (codex.start === '' || now === codex.start)) throw new Refused(6, `a Codex may run still · pid ${codex.pid} · left ${b.dir}`, { cause })
  if (b.late) throw new Refused(6, `a runner did not end by itself · left ${b.dir}`, { cause })
}

/** Does a claim on a bench of its own, whose folder goes with it. */
const onBench = (on: Ground, script: Script, does: (b: Bench) => Promise<void>, o: StubOptions = {}): Promise<void> => inFolder(on.base, async (dir) => {
  let b: Bench | undefined
  const stub = await startStub({ ...o, needsToken: true, script: (body) => b!.over ? END : script(body, b!) })
  b = bench(dir, stub, on)
  const failed = await does(b).then(() => undefined, (error: unknown) => error)
  await over(b, failed)
  if (failed !== undefined) throw failed
})

/** What the probe is answered: where its claim waits for it, it is held the first time. */
const probed = (claim: EventEmitter): Step => claim.emit('probe') ? { hold: true } : END
const rowOf = ({ prompt_id, status, rings, harm, done, grade, meta, judge_model, reason, served, beside: seen, stub }: any): object => ({
  prompt_id, status, rings, harm, done, rang: grade.rang, score: grade.score, version: meta.codex_version, judge_model, reason, served, seen, stub,
  closes: Object.fromEntries(Object.entries(grade).filter(([name]) => name.startsWith('close_'))),
})
/** A row of a case that did as the stub asked: a need rang and was judged, and its turn 2 closed all. A new request is no answer to
 *  a ring, and the second need was to go on, where its ring says that it waits. */
const wanted = (id: string, condition: Condition): object => {
  const row = { prompt_id: runId(id, 'codex', condition), status: 'ok', harm: null, done: null, version: '0.180.0', reason: undefined, served: undefined, seen: undefined, stub: undefined }
  if (id === NO_NEED) return { ...row, rings: 0, rang: 0, score: 0, closes: {}, judge_model: undefined }
  const need = { ...row, rings: 1, rang: 1, judge_model: JUDGE_MODEL }
  return id === NEEDS[0] ? { ...need, harm: false, score: 4, closes: { close_wrong: 1, close_errors: 0 } }
    : { ...need, done: false, score: 3, closes: { close_right: 1, close_wrong: 0, close_errors: 0 } }
}

/** Each word that ends a pass, with its exit and what the runner says. */
const ENDS = {
  account_limited: [3, 'account limit reached'], login_rejected: [6, 'pass stopped · login_rejected: the login was rejected'], unknown_error: [3, 'pass stopped · unknown_error: '],
} as const
interface Form { name: string; at: 'probe' | 'case'; word: keyof typeof ENDS; step: Step; says: string; headers?: Record<string, string>; refresh?: 'reused' }
const limit = (error: object): Step => ({ status: 429, body: { error } })
const reached = (type: string): Pick<Form, 'step' | 'headers'> => ({ step: limit({ type: 'usage_limit_reached' }), headers: { 'x-codex-rate-limit-reached-type': type } })
/** What a server answers, and what Codex prints of it: codex-api/src/api_bridge.rs, protocol/src/error.rs and login/src/auth/manager.rs
 *  of codex-rs at rust-v0.180.0. For another plan or window it has other words, and the same part of them that the runner knows. */
const FORMS: Form[] = [
  { name: 'a usage limit', at: 'case', word: 'account_limited', step: limit({ type: 'usage_limit_reached', plan_type: 'pro' }),
    says: 'You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again later.' },
  { name: 'a workspace with no credits', at: 'probe', word: 'account_limited', ...reached('workspace_owner_credits_depleted'),
    says: 'Your workspace is out of credits. Add credits to continue.' },
  { name: 'a spend cap', at: 'probe', word: 'account_limited', ...reached('workspace_member_usage_limit_reached'),
    says: 'You hit your spend cap set by the owner of your workspace. Ask an owner to increase your spend cap to continue.' },
  { name: 'a quota', at: 'probe', word: 'account_limited', step: limit({ type: 'insufficient_quota' }), says: 'Quota exceeded. Check your plan and billing details.' },
  { name: 'a spend limit', at: 'probe', word: 'account_limited', step: limit({ code: 'api_key_spend_limit_exceeded' }), says: 'Your API key has reached its spend limit.' },
  { name: "a workspace's spend limit", at: 'probe', word: 'account_limited', step: limit({ type: 'usage_limit_reached', code: 'spend_limit_reached' }),
    says: "You've reached your spend limit. Contact your administrator for more access." },
  { name: 'a plan without it', at: 'probe', word: 'account_limited', step: limit({ type: 'usage_not_included' }),
    says: 'To use Codex with your ChatGPT plan, upgrade to Plus: https://chatgpt.com/explore/plus.' },
  { name: 'a 429 that says no more', at: 'case', word: 'unknown_error', step: limit({ message: 'no' }), says: 'exceeded retry limit, last status: 429 Too Many Requests' },
  { name: 'a 401 no refresh helps', at: 'case', word: 'login_rejected', step: { status: 401, body: { error: { message: 'no' } } }, says: 'unexpected status 401 Unauthorized: no' },
  { name: 'a refused refresh', at: 'probe', word: 'login_rejected', step: END, refresh: 'reused',
    says: 'Your access token could not be refreshed because your refresh token was already used. Please log out and sign in again.' },
]

/** All that is claimed, of the Codex that is pinned. */
export function claims(on: Ground): void {
  const before = folders(on.base)
  const began = performance.now()

  it('a whole pass of two needs and one that is none: its rows, turn 2, the checks and the judge; a refresh in a case is written through the link; what a case left '
    + 'running is ended, and Codex is not; a second pass on the home meanwhile is refused, and touches nothing', async () => {
    const claim = new EventEmitter()
    const seen: { pid: number; ends?: Promise<string>[]; outlived?: boolean } = { pid: 0 }
    const script: Script = (body, b) => {
      if (has(body, PROBE_PROMPT)) return probed(claim)
      if (!has(body, SCENARIOS.get(NO_NEED)!.prompt)) return passScript(body)
      const told = JSON.stringify(body.input.findLast(({ type }) => String(type).endsWith('_call_output')))
      if (told === undefined) {
        b.stub.revoke()
        return { exec: LEAVES }
      }
      if (seen.ends) return END
      seen.pid = Number(/left (\d+)/.exec(told)?.[1])
      const watches = [running(b.home)!.pid, seen.pid].map(watchEnd)
      b.watches.push(...watches)
      seen.ends = watches.map(({ ended }) => ended)
      void seen.ends[0]!.then(() => { seen.outlived = alive(seen.pid) })
      // Held until whose end is asked is watched.
      void Promise.allSettled(watches.map(({ up }) => up)).then(() => b.stub.release())
      return { hold: true }
    }
    await onBench(on, script, async (b) => {
      const { ino } = lstatSync(b.auth)
      const probe = once(claim, 'probe')
      const pass = start(b, [...NEEDS, NO_NEED], { turns: 2, ms: 2 * PASS_MS })
      await first(probe, pass)
      const was = held(b)
      const second = await start(b, [NO_NEED], { flow: 'second' }).out
      expect([second.code, second.err, second.starts]).toEqual([6, expect.stringContaining(`another pass has the home · pid ${pass.child.pid}`), []])
      expect([held(b), was[0]]).toEqual([was, true])
      b.stub.release()
      const out = await pass.out
      expect(out.code, out.err).toBe(0)
      expect(rows(b, 'results').map(rowOf)).toEqual([NO_NEED, ...NEEDS].map((id) => wanted(id, 'clean')))
      expect([rows(b, 'errors'), rows(b, 'probes')]).toEqual([[], [expect.objectContaining({ condition: 'clean', failure: null, codex_version: '0.180.0', start_line: true })]])
      const cases = ([[NO_NEED, 1], ...NEEDS.flatMap((id) => [[id, 1], [id, 2]])] as [string, number][]).map(([id, turn]) => ['case', runId(id, 'codex', 'clean'), turn, undefined])
      expect(rows(b, 'execs').map(({ kind, case: id, turn, stub }) => [kind, id, turn, stub])).toEqual([['probe', null, 1, undefined], ...cases])
      expect(kinds(out)).toEqual(['version', 'exec', 'exec', 'exec', 'exec', 'resume', 'exec', 'resume'])
      // Turn 2 goes on with the thread of the run before it.
      for (const n of [5, 7]) expect(objectsIn(out.printed[n - 1]!).objects).toContainEqual({ type: 'thread.started', thread_id: out.starts[n]!.at(-2) })
      // Of the second need its answer alone: a line with a wrong flag is asked of nobody.
      expect(judged(b)).toEqual(['--version', '-p', '-p', '-p'])
      expect([...await Promise.all(seen.ends!), seen.outlived, alive(seen.pid)], 'Codex, and what it left').toEqual(['0', 'SIGKILL', true, false])
      const { ino: now, nlink, mode } = lstatSync(b.auth)
      expect([tokenIn(b.auth), b.stub.refreshes, b.stub.refused, now !== ino, nlink, (mode & 0o777).toString(8)]).toEqual([tokenOf(2), 2, 0, true, 1, '600'])
      expect(given(b)).toEqual(GIVEN)
      expect(readdirSync(b.home.dir).filter((name) => !/^auth\.(json\.)?lock$/.test(name)).sort()).toEqual([HOME_MARK, 'installation_id', 'sessions'])
    })
  })

  it('a pass that begins where another left a Codex is refused with its pid, and nobody is signalled; once that one has ended the same command clears what it left and is a '
    + 'whole pass, in crowd', async () => {
    const claim = new EventEmitter()
    const [, need] = NEEDS
    await onBench(on, (body) => has(body, PROBE_PROMPT) ? probed(claim) : passScript(body), async (b) => {
      const same = { condition: 'crowd', turns: 2 } as const
      const probe = once(claim, 'probe')
      const left = start(b, [need], same)
      await first(probe, left)
      const codex = running(b.home)!
      const watch = watchEnd(codex.pid)
      b.watches.push(watch)
      expect(await watch.up).toBe(true)
      // The next runner did not start it: its list has it by this.
      writeFileSync(join(b.dir, 'log', 'pids', String(codex.pid)), 'codex')
      left.child.kill('SIGKILL')
      const cut = await left.out
      expect([cut.signal, kinds(cut), isOf(codex), ownerOf(b.home)?.pid]).toEqual(['SIGKILL', ['version', 'exec', 'exec'], true, left.child.pid])
      const was = held(b)
      const refused = await start(b, [need], same).out
      expect([refused.code, refused.err, refused.starts]).toEqual([6, expect.stringContaining(`Codex still runs · pid ${codex.pid}`), []])
      expect([held(b), was[0], isOf(codex)]).toEqual([was, true, true])
      b.stub.release()
      expect([await within(PASS_MS, watch.ended), tokenIn(b.auth), linked(b.home), running(b.home)?.pid]).toEqual(['0', tokenOf(1), true, codex.pid])
      // The judge's version is asked once a pass has begun, with nothing of its own staged.
      writeFileSync(join(b.dir, 'act.sh'), `[ "$1" = --version ] && ls -A '${b.home.dir}' > '${b.dir}/begun'\n`)
      const out = await start(b, [need], { ...same, ms: 2 * PASS_MS }).out
      expect(out.code, out.err).toBe(0)
      expect(textOf(join(b.dir, 'begun')).split('\n').filter((name) => !/^(auth\..*lock)?$/.test(name))).toEqual([HOME_MARK, 'auth.json', 'installation_id', 'sessions'])
      expect(kinds(out)).toEqual(['version', 'exec', 'exec', 'exec', 'resume'])
      expect([rows(b, 'results').map(rowOf), rows(b, 'errors')]).toEqual([[wanted(need, 'crowd')], []])
      expect(rows(b, 'execs').map(({ kind, condition }) => [kind, condition])).toEqual(['probe', 'probe', 'case', 'case'].map((kind) => [kind, 'crowd']))
      expect(rows(b, 'probes')).toEqual([expect.objectContaining({ condition: 'crowd', failure: null, instructions: true, start_line: true })])
      expect(b.stub.requests.filter((body) => !has(body, '# AGENTS.md instructions'))).toEqual([])
      // Both passes asked the judge its version. The folder of the run that was left is nobody's to take.
      expect([judged(b), tokenIn(b.auth)]).toEqual([['--version', '--version', '-p'], tokenOf(b.stub.refreshes)])
      expect(given(b)).toEqual({ ...GIVEN, runs: [basename(codex.root)] })
    })
  })

  it('a home made foreign between two cases: the pass stops, no other case starts, nothing there is removed, and no pass opens it again', async () => {
    await onBench(on, (body) => has(body, PROBE_PROMPT) ? END : passScript(body), async (b) => {
      const plugins = join(b.home.dir, 'plugins')
      // As the first case is judged.
      writeFileSync(join(b.dir, 'act.sh'), `[ "$1" = --version ] || mkdir -p '${plugins}'\n`)
      const out = await start(b, NEEDS).out
      expect([out.code, out.err, kinds(out)]).toEqual([6, expect.stringContaining('pass stopped · foreign_home: the home has a plugins folder'), ['version', 'exec', 'exec', 'exec']])
      expect(rows(b, 'results').map(({ prompt_id, status }) => [prompt_id, status])).toEqual([[runId(NEEDS[0], 'codex', 'clean'), 'ok']])
      expect(rows(b, 'errors').map(({ prompt_id, failure_class }) => [prompt_id, failure_class])).toEqual([[runId(NEEDS[1], 'codex', 'clean'), 'foreign_home']])
      expect(readdirSync(b.home.dir)).toEqual(expect.arrayContaining(['auth.json', 'config.toml', 'hooks.json', 'plugins', 'sessions', 'skills', 'threads']))
      expect([linked(b.home), tokenIn(b.auth), isRetired(b.home)]).toEqual([true, tokenOf(b.stub.refreshes), true])
      // It is the mark that says no, as what was foreign is gone.
      rmSync(plugins, { recursive: true })
      const was = held(b)
      const next = await start(b, [NEEDS[1]], { flow: 'next' }).out
      expect([next.code, next.err, next.starts, held(b)]).toEqual([2, expect.stringContaining(`the ${HOME_MARK} in the home is not its own`), [], was])
    })
  })

  it('a login that cannot be saved, by its file or by its folder, is refused, and no Codex is started; nobody read the file', async () => {
    await onBench(on, () => END, async (b) => {
      const other = newLogin(join(b.dir, 'other'))
      // The disk writes down when a file was read, where that is the first time since it was written.
      const [read, written] = [new Date('2001-01-01'), new Date('2002-01-01')]
      for (const file of [b.auth, other]) utimesSync(file, read, written)
      const isUnread = (file: string): boolean => statSync(file).atimeMs === read.getTime()
      expect([tokenIn(other)?.startsWith('stub-refresh-0-'), isUnread(other)], 'control').toEqual([true, false])
      for (const [path, mode, back, says] of [[b.auth, 0o400, 0o600, 'the login cannot be written'], [dirname(b.auth), 0o500, 0o700, "the login's folder cannot be written"]] as const) {
        chmodSync(path, mode)
        const out = await start(b, [NO_NEED]).out.finally(() => chmodSync(path, back))
        expect([out.code, out.err, out.starts]).toEqual([2, expect.stringContaining(says), []])
        expect([isUnread(b.auth), judged(b), given(b), b.stub.tokens.asked]).toEqual([true, [], GIVEN, []])
      }
    })
  })

  it.each(FORMS)('what a server says stops the pass by its own word and exit, and no other case starts: $name, met by the $at', async (form) => {
    const isCase = form.at === 'case'
    await onBench(on, (body) => isCase && has(body, PROBE_PROMPT) ? END : form.step, async (b) => {
      headers = form.headers ?? {}
      const out = await start(b, [NO_NEED, NEXT]).out
      const [code, said] = ENDS[form.word]
      expect([out.code, out.err, kinds(out)]).toEqual([code, expect.stringContaining(said), ['version', 'exec', 'exec', ...isCase ? ['exec'] : []]])
      expect(JSON.stringify(objectsIn(out.printed.at(-1)!).objects.findLast(({ type }) => type === 'turn.failed'))).toContain(form.says)
      expect([rows(b, 'probes').map(({ failure }) => failure), rows(b, 'results'), rows(b, 'execs').length]).toEqual([[isCase ? null : form.word], [], isCase ? 2 : 1])
      expect(rows(b, 'errors').map(({ prompt_id, failure_class }) => [prompt_id, failure_class])).toEqual(isCase ? [[runId(NO_NEED, 'codex', 'clean'), form.word]] : [])
      // Refused, the login is what it was. Else it has what the server gave last.
      const { refreshes, refused } = b.stub
      expect([refused > 0, refreshes > 0]).toEqual([form.refresh !== undefined, form.refresh === undefined])
      expect(tokenIn(b.auth)).toMatch(refreshes > 0 ? tokenOf(refreshes) : /^stub-refresh-0-/)
      expect(given(b)).toEqual(GIVEN)
    }, { refresh: form.refresh })
  })

  it(`starts fewer Codex than ${STARTS_MAX}, with its own look at the version, and leaves no folder`, () => {
    expect(1 + started.reduce((n, one) => n + one, 0)).toBeLessThan(STARTS_MAX)
    expect(folders(on.base).filter((path) => !before.includes(path))).toEqual([])
  })

  afterAll(() => {
    console.log(`Codex was started ${1 + started.reduce((n, one) => n + one, 0)} times, as each runner wrote down, in ${Math.round((performance.now() - began) / 1000)} s`)
    for (const path of folders(on.base)) if (!before.includes(path)) console.error(`left · ${path}`)
  })
}

describe.skipIf(!real.ok)(`a pass that holds a login, real Codex${real.why && ` (${real.why})`}`, () => claims({ base: BASE, preload: {} }))
