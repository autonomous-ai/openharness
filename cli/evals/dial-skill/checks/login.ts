/**
 * What a login's file goes through, with the real Codex on a stub and logins of nobody's: (a) a refresh is written through the
 * link, (b) two processes share it, (d) a refused refresh changes nothing, (e) the cleanup takes the link and never its target.
 * Then every way to stop a pass (stops.ts).
 */
import { copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { Refused, startServer, type Server } from '../lib/codex.js'
import { sealedText, serverSeatbelt } from '../lib/codexConfig.js'
import { foreignFault, homeFiles, takenFault, type HomeFiles } from '../lib/codexForeign.js'
import { clear, leaveHome, link, linked, linkSessions, makeHome, openHome, takeHome, tellStaged, unlinkAuth, type EvalHome } from '../lib/codexHome.js'
import { accessSha, carried, dummyRefresh, sinceNow, startStub, type CodexStub } from '../lib/codexStub.js'
import { alive } from '../testing/codexFake.js'
import { claim, type Claim } from './claim.js'
import { END_MS, within } from './codeMode.js'
import {
  BASE, bench, CHECK_MS, endedFirst, endPass, held, inFolder, killed, needs, newLogin, NO_CALL, ownTokens, PASS_MS, run as stops, RUN_MS, staged, startPass,
  theAccount, tokenIn, tokenOf, type Bench, type Killed, type Pass, type StopOptions,
} from './stops.js'

type Out = (line: string) => void

/** `ms`: how long the check may take. `only` one part of it, and `follow` what a cleanup that follows the link does with it:
 *  the specs' alone. */
export interface LoginOptions extends StopOptions { ms?: number; only?: 'a' | 'b' | 'e'; follow?(link: string): void }

const KILL_OFFSETS = [0, 3, 6, 9, 12]
/** A server has 10 s to end besides (lib/codex.ts): RUN_MS together. */
const TURN_MS = 20_000
/** Longer than those, as the server is killed where they are over. */
const ENDS_MS = 15_000
/** Each way twice, and the control of them. */
const PAIRS = 7
const OTHER = 'other'
const AUTH = 'auth.json'

export async function run(out: Out, { base = BASE, runner, ms = CHECK_MS, only, follow = (at) => unlinkSync(realpathSync(at)) }: LoginOptions = {}): Promise<Claim[]> {
  const until = performance.now() + ms
  const o: StopOptions = { base, runner, until }
  const parts = {
    a: (dir: string) => oneLogin(dir, o),
    b: (dir: string) => twoProcesses(dir, out, until),
    e: (dir: string) => cleanup(dir, o, follow),
  }
  const claims = await inFolder(base, async (dir) => {
    const all: Claim[] = []
    for (const [name, part] of Object.entries(parts)) if (only === undefined || only === name) all.push(...await part(dir))
    return all
  })
  return only === undefined ? [...claims, ...await stops(out, o)] : claims
}

// (a) A refresh is written through the link, whole, and (d) a refused one changes nothing.

/** A run that refreshes its login: how it ended, and what its file was before and after. `kept`: it has the token it began with.
 *  `brought`: what its requests had, by that file and by another. */
interface Refreshed {
  code: number | null
  bytes: boolean
  inode: boolean
  link: boolean
  token: string | null
  kept: boolean
  refused: number
  brought: (boolean | null)[]
}

async function refreshed(dir: string, refresh: 'ok' | 'reused'): Promise<Refreshed> {
  const stub = await startStub({ needsToken: true, refresh })
  try {
    const auth = newLogin(join(dir, 'login'))
    const b = bench(dir, auth)
    const [bytes, { ino }, was] = [readFileSync(auth), lstatSync(auth), dummyRefresh(auth)]
    const since = sinceNow(stub.tokens, auth)
    const { code } = await held(b, stub).ended
    const brought = [auth, newLogin(join(dir, 'other'))].map((file) => carried(stub.tokens, since, accessSha(file)))
    const token = tokenIn(auth)
    return {
      code, bytes: bytes.equals(readFileSync(auth)), inode: lstatSync(auth).ino === ino, link: linked(b.home), token, kept: token === was, refused: stub.refused, brought,
    }
  } finally {
    await stub.close()
  }
}

async function oneLogin(dir: string, o: StopOptions): Promise<Claim[]> {
  needs(RUN_MS, o.until)
  const ok = await refreshed(join(dir, 'a-ok'), 'ok')
  needs(RUN_MS, o.until)
  const no = await refreshed(join(dir, 'a-refused'), 'reused')
  const cut: Killed[] = []
  for (const offset of KILL_OFFSETS) cut.push(await killed(offset, o))
  const changed = ok.code === 0 && !ok.bytes && !ok.inode
  const reached = cut.some(({ signal }) => signal !== null)
  return [
    claim('a · a refresh writes through the link, whole', ok.code === 0 && ok.link && ok.token === tokenOf(1), no.kept,
      `the link stays ${ok.link}, the new login is in its file ${ok.token === tokenOf(1)}; after a refused one the old is there ${no.kept}`),
    claim('a · a signal in its window leaves the link and a whole file: the new login, or the old one, which the server takes no more',
      reached && cut.every((one) => one.link && one.whole), changed,
      `it ended a run ${reached}: the link always stays ${cut.every((one) => one.link)}, the file is always whole ${cut.every((one) => one.whole)}; `
      + `with no signal its file is another ${changed}`),
    claim("a · each request has the token of the login's file", ok.brought[0] === true, ok.brought[1] === false,
      `by that file ${ok.brought[0]}, by another ${ok.brought[1]}`),
    claim('d · a refused refresh leaves the same bytes in the same file', no.code !== 0 && no.refused > 0 && no.bytes && no.inode, changed,
      `refused ${no.refused > 0}, same bytes ${no.bytes}, same file ${no.inode}; after an accepted one same bytes ${ok.bytes}, same file ${ok.inode}`),
  ]
}

// (b) Two processes share it.

/** One of the two. `owns`: its login is its home's own file, as a person's is. Its end: whether its turn was whole. `gives` is
 *  told what its home was staged with, before it starts. */
interface Side { name: string; owns?: true; start(b: Bench, stub: CodexStub, gives: (files: HomeFiles) => void): Promise<boolean> }

const exec = (name: string): Side => ({ name, start: async (b, stub, gives) => (await held(b, stub, gives).ended).code === 0 })
const OWNER: Side = { ...exec('owner'), owns: true }
const SERVER: Side = { name: 'server', start: serverTurn }

/** One turn of `codex app-server`, which is ended by its closed input. Refused where it is there still then, or its end was not
 *  seen: nothing else of the check ends it, and no next pair begins beside it. Its config has no profile, as it is in a seatbelt; it
 *  calls no tool. */
async function serverTurn(b: Bench, stub: CodexStub, gives: (files: HomeFiles) => void): Promise<boolean> {
  const p = staged(b, stub, sealedText)
  gives(p.staged!)
  const asksOwn = ownTokens(b, stub)
  const server = startServer(p, stub.stub, serverSeatbelt(theAccount()))
  let whole = false
  try {
    whole = await within(TURN_MS, turnOf(server, b.p.cwd))
  } catch {
    // It ended, or said nothing: no turn was whole.
  } finally {
    let over = false
    await within(ENDS_MS, server.end().finally(() => { over = true })).finally(() => {
      if (!over || alive(server.pid)) throw new Refused(6, 'codex app-server has not ended')
    })
  }
  asksOwn()
  return whole
}

interface Message { id?: number; method?: string; error?: object; result?: { thread?: { id?: string } }; params?: { turn?: { status?: string } } }

async function turnOf(server: Server, cwd: string): Promise<boolean> {
  const asked = async (id: number, method: string, params: object): Promise<Message> => {
    server.send({ id, method, params })
    for (;;) {
      const said = await server.next() as Message
      // A request of the server's own may have the same number.
      if (said.id === id && said.method === undefined) return said
    }
  }
  await asked(1, 'initialize', { clientInfo: { name: 'work', title: null, version: '1' } })
  server.send({ method: 'initialized' })
  const { result } = await asked(2, 'thread/start', { cwd })
  if ((await asked(3, 'turn/start', { threadId: result?.thread?.id, input: [{ type: 'text', text: 'Say hello' }] })).error) return false
  for (;;) {
    const said = await server.next() as Message
    if (said.method === 'turn/completed') return said.params?.turn?.status === 'completed'
  }
}

/** How two that shared a login ended, the first first. `brought`: whether the requests of both had what is in its file. */
interface Paired { well: boolean[]; refreshes: number; refused: number; token: string | null; brought: boolean | null }

/** What each home of a pair was staged with: nothing, where nobody was begun in it. */
type Homes = Map<string, HomeFiles>

/** Refused where a home has what is not the check's: who was in it may be there still. The door looked as each run ended, and
 *  both foreignFault and what it asks first are asked here, so no one look is all there is. */
function look(homes: Homes): void {
  for (const [dir, files] of homes) {
    const fault = takenFault(dir) ?? foreignFault(dir, files)
    if (fault !== null) throw new Refused(6, fault)
  }
}

/** The first is in the middle of its turn while the second has to refresh the login, and then asks again with what it has. With
 *  `copied` the second has a copy of the login: the first hears of no refresh. Whatever the two came to, their homes are looked
 *  at once both have ended. */
async function pair(dir: string, first: Side, second: Side, until: number, copied = false): Promise<Paired> {
  needs(2 * RUN_MS, until)
  let ask: ((asked: boolean) => void) | undefined
  const asked = new Promise<boolean>((done) => { ask = done })
  const stub = await startStub({
    needsToken: true,
    script: (_, n) => {
      if (n === 1) {
        ask!(true)
        return { hold: true }
      }
      return n === 3 ? NO_CALL : { text: 'end' }
    },
  })
  const started: Promise<boolean>[] = []
  const homes: Homes = new Map()
  const benched = (side: Side, login: string | null): Bench => {
    const b = bench(join(dir, side.name), login)
    homes.set(b.home.dir, {})
    return b
  }
  const start = (side: Side, b: Bench): Promise<boolean> => {
    const ended = side.start(b, stub, (files) => { homes.set(b.home.dir, files) })
    started.push(ended)
    return ended
  }
  try {
    const sides = [first, second]
    const owner = sides.find(({ owns }) => owns)
    const own = owner && benched(owner, null)
    const auth = own ? join(own.home.dir, AUTH) : newLogin(join(dir, 'login'))
    const of = (side: Side, login = auth): Bench => side === owner ? own! : benched(side, login)
    const since = sinceNow(stub.tokens, auth)
    const well: boolean[] = []
    const one = start(first, of(first))
    if (await Promise.race([asked, one.then(() => false)])) {
      // The login in the file is taken no more, and has not ended: who asks with it is refused, and refreshes it.
      stub.revoke()
      if (copied) {
        mkdirSync(join(dir, 'copied'))
        copyFileSync(auth, join(dir, 'copied', AUTH))
      }
      const two = await start(second, of(second, copied ? join(dir, 'copied', AUTH) : auth))
      stub.release()
      well.push(await one, two)
    }
    return { well, refreshes: stub.refreshes, refused: stub.refused, token: tokenIn(auth), brought: carried(stub.tokens, since, accessSha(auth)) }
  } finally {
    // A neighbour ends once it is answered, or at its bound: none is left where the other's end is told.
    stub.release()
    await Promise.allSettled(started)
    await stub.close()
    look(homes)
  }
}

async function twoProcesses(dir: string, out: Out, until: number): Promise<Claim[]> {
  out(`b · two Codex at a time, both of this check, on a login of nobody's and a stub: at most ${Math.max(RUN_MS + END_MS, TURN_MS + ENDS_MS) / 1000} s each`)
  const [one, other] = [exec('one'), exec('other')]
  const ways: [string, [Side, Side][]][] = [
    ['two links', [[one, other], [other, one]]],
    ['a link and the owner', [[one, OWNER], [OWNER, one]]],
    ['codex exec and codex app-server', [[one, SERVER], [SERVER, one]]],
  ]
  let n = 0
  const next = async (first: Side, second: Side, copied = false): Promise<Paired> => {
    const paired = await pair(join(dir, `b-${++n}`), first, second, until, copied)
    out(`b · pair ${n} of ${PAIRS} · clean`)
    return paired
  }
  const ran: [string, Paired[]][] = []
  for (const [name, sides] of ways) {
    const pairs: Paired[] = []
    for (const [first, second] of sides) pairs.push(await next(first, second))
    ran.push([name, pairs])
  }
  const alone = await next(one, other, true)
  // Not told of the other's refresh by the file, it asks for one with a token that was used: that is in the stub's log.
  const fired = alone.well[0] === false && alone.well[1] === true && alone.refused > 0
  const shared = ({ well, refreshes, refused, token, brought }: Paired): boolean =>
    well.every(Boolean) && refreshes === 2 && refused === 0 && token === tokenOf(2) && brought === true
  const said = ({ well, refreshes, refused, brought }: Paired): string =>
    `${well.length > 0 ? well.map((ok) => ok ? 'ended well' : 'failed').join(' and ') : 'did not ask'}, ${refreshes} refreshes, ${refused} refused, the file's token ${brought}`
  return ran.map(([name, pairs]) => claim(`b · ${name}, each way`, pairs.every(shared), fired,
    `${pairs.map(said).join(' · ')}; without a file they share: ${said(alone)}`))
}

// (e) The cleanup.

/** A home with a link to a login, as a run left it, and the login's token. */
interface Cleaned { home: EvalHome; auth: string; token: string }

/** This process has the home, as a pass has its own from its beginning: what is cleared and taken is its own, or it is refused. */
function afterARun(dir: string): Cleaned {
  const auth = newLogin(join(dir, 'login'))
  writeFileSync(join(dir, 'login', OTHER), '')
  const home = openHome(makeHome(join(dir, 'codex-home')), auth)
  takeHome(home, null)
  link(home)
  linkSessions(home)
  writeFileSync(join(home.dir, 'config.toml'), '')
  tellStaged(home, homeFiles(home.dir))
  return { home, auth, token: dummyRefresh(auth) }
}

/** Whether the login is there, whole and with that token, and what was beside it too. */
const kept = (auth: string, token: string): boolean => tokenIn(auth) === token && existsSync(join(dirname(auth), OTHER))

const unlinked = ({ dir }: EvalHome): boolean => !lstatSync(join(dir, AUTH), { throwIfNoEntry: false })

async function cleanup(dir: string, { runner, until }: StopOptions, follow: (link: string) => void): Promise<Claim[]> {
  needs(PASS_MS, until)
  const from = join(dir, 'from')
  mkdirSync(from)
  const { home, auth, token } = afterARun(from)
  // The control is on a copy alone: its link leads to the copy's own file, before anything follows it.
  const copy = join(dir, 'copy')
  cpSync(from, copy, { recursive: true, verbatimSymlinks: true })
  const copied = { link: join(copy, basename(home.dir), AUTH), auth: join(copy, 'login', AUTH) }
  unlinkSync(copied.link)
  symlinkSync(copied.auth, copied.link)
  follow(copied.link)
  const fired = !kept(copied.auth, token)

  clear(home)
  const cleared = kept(auth, token) && linked(home) && !existsSync(join(home.dir, 'config.toml'))
  const word = unlinkAuth(home)
  const taken = word === 'unlinked' && kept(auth, token) && unlinked(home)
  leaveHome(home)
  const { how, whole } = await wholePass(join(dir, 'pass'), runner)
  const detail = (holds: boolean): string => `the login ${holds ? 'stays, whole' : 'is not as it was, or the link is not'}; followed by its link, it is ${fired ? 'gone' : 'there'}`
  return [
    claim('e · clear leaves the login', cleared, fired, detail(cleared)),
    claim('e · unlinkAuth takes the link alone', taken, fired, `${word}: ${detail(taken)}`),
    claim('e · a whole pass takes the link alone', whole, fired, `ended with ${how}: ${detail(whole)}`),
  ]
}

/** A pass from its beginning to its end: its probe refreshes the login, and its end takes the link. */
async function wholePass(dir: string, runner: string | undefined): Promise<{ how: string; whole: boolean }> {
  const stub = await startStub({ needsToken: true })
  let pass: Pass | undefined
  try {
    pass = startPass(dir, stub, { runner })
    writeFileSync(join(dirname(pass.auth), OTHER), '')
    const how = await within(PASS_MS, pass.end)
    // A home somebody was in is left as it is.
    if (how === '6') throw endedFirst(pass, how)
    return { how, whole: how === '0' && kept(pass.auth, tokenOf(1)) && unlinked(pass.home) }
  } finally {
    try {
      if (pass) await endPass(pass)
    } finally {
      await stub.close()
    }
  }
}
