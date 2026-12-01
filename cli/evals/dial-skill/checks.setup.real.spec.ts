/** The product's real dial setup with the real Codex 0.172, on a stub: what checks/setup.ts claims, each with a control
 *  that fired. It needs the CLI as it is now, built (npm run build). Run by hand (vitest.real.config.ts). */
import { mkdirSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Claim } from './checks/claim.js'
import { run, standIn } from './checks/setup.js'
import { Refused, type Place } from './lib/codex.js'
import { realCodex } from './testing/realCodex.js'

const made = vi.hoisted(() => {
  // lib/agents.ts looks for claude as it loads: it finds none.
  const { PATH } = process.env
  process.env.PATH = '/usr/bin:/bin'
  // What the check printed, and each start through the door: its seatbelt, what was printed before it, whether its place
  // says what was staged, and where its home's sessions led before it and after.
  interface Start { of: string; args: string[]; seatbelt: string; after: string[]; staged: boolean; sessions: string[] }
  return { PATH, lines: [] as string[], starts: [] as Start[] }
})

vi.mock('./lib/codex.js', async (original) => {
  const door = await original<typeof import('./lib/codex.js')>()
  const start = async <T>(of: string, args: string[], p: Place, seatbelt: string, go: () => Promise<T>): Promise<T> => {
    const led = (): string => readlinkSync(join(p.codexHome, 'sessions'))
    const sessions = [led()]
    made.starts.push({ of, args, seatbelt, after: [...made.lines], staged: 'staged' in p, sessions })
    const did = await go()
    sessions.push(led())
    return did
  }
  return {
    ...door,
    startProduct: (...asked: Parameters<typeof door.startProduct>) =>
      start('product', asked[1], asked[2], asked[4], () => door.startProduct(...asked)),
    runSealed: (...asked: Parameters<typeof door.runSealed>) =>
      start('codex', asked[0], asked[1], asked[3], () => door.runSealed(...asked)),
  }
})

process.env.PATH = made.PATH
const real = await realCodex()

const WAYS = ['enable', 'attach']
const RULES = ['rule · the files of .harness', 'rule · the sockets there', "rule · the daemon's port", 'rule · the keychain files']
const account = realpathSync(userInfo().homedir)
/** The rules on the account's own, as text: this looks at nothing they name. */
const ON_THE_ACCOUNT = [
  `(deny file-read* file-write* (subpath "${account}/.harness") (with send-signal SIGKILL))`,
  `(deny network-outbound (remote unix-socket (subpath "${account}/.harness")) (with send-signal SIGKILL))`,
  '(deny network-outbound (remote ip "localhost:18473") (with send-signal SIGKILL))',
  `(deny file-read* file-write* (subpath "${account}/Library/Keychains") (with send-signal SIGKILL))`,
]

const CLAIMS = [...RULES, ...WAYS.flatMap((way) => [`${way} · the skill is in the request`, `${way} · the line is in the request`,
  `${way} · it and its Codex end by themselves under the rules`])]

const named = (claims: Claim[], name: string): Claim | undefined => claims.find((claim) => claim.name === name)
const out = (line: string): void => {
  made.lines.push(line)
}

let dir: string
let stays = false

/** The check. A foreign fault ends all of it, and nothing it made is removed: who was in that home may be there still. So it is
 *  while the check goes on: a Codex may still run past the bound of a test. */
async function checked(...given: Parameters<typeof run>): ReturnType<typeof run> {
  if (stays) throw new Error('what an earlier check left is not to be touched')
  stays = true
  try {
    const claims = await run(...given)
    stays = false
    return claims
  } catch (error) {
    stays = error instanceof Refused && error.exit === 6
    throw error
  }
}

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'setup-spec-')))
  vi.stubEnv('TMPDIR', dir)
})

afterAll(() => {
  vi.unstubAllEnvs()
  if (stays) console.error(`left · ${dir}`)
  else rmSync(dir, { recursive: true, force: true })
})

describe.skipIf(!real.ok)(`setup, real Codex${real.why && ` (${real.why})`}`, () => {
  let claims: Claim[] = []
  let lines: string[] = []
  let starts: typeof made.starts = []

  beforeAll(async () => {
    claims = await checked(out)
    lines = [...made.lines]
    starts = [...made.starts]
  }, 300_000)

  it('makes each claim once, and no other', () => {
    expect(claims.map(({ name }) => name)).toEqual(CLAIMS)
  })

  it.each(WAYS)('skill and line reach the request by %s', (way) => {
    for (const what of ['skill', 'line']) {
      expect(named(claims, `${way} · the ${what} is in the request`)).toMatchObject({ shown: true, control: 'fired' })
    }
  })

  it.each(WAYS)('%s and its Codex end by themselves under the rules, and each harness they started ended well', (way) => {
    const claim = named(claims, `${way} · it and its Codex end by themselves under the rules`)
    expect(claim).toMatchObject({ shown: true, control: 'fired', detail: expect.stringMatching(/each harness they started ended with 0(, 0)* \(/) })
  })

  it.each(RULES)("each kill rule's control fires before anything runs: %s", (rule) => {
    expect(named(claims, rule)).toMatchObject({ shown: true, control: 'fired' })
    expect(starts.length).toBeGreaterThan(0)
    for (const { after } of starts) expect(after).toContain(`${rule} · fired`)
  })

  it("every child and every Codex runs under the rules on the account's own", () => {
    for (const { seatbelt } of starts) for (const rule of ON_THE_ACCOUNT) expect(seatbelt).toContain(rule)
  })

  it('sessions is the link to threads before each start and after it, and no place says what was staged', () => {
    expect(starts.map(({ sessions, staged }) => ({ sessions, staged }))).toEqual(starts.map(() => ({ sessions: ['threads', 'threads'], staged: false })))
  })

  it("runs Codex as a person does, without the eval's flag that runs a hook nobody trusted", () => {
    const codex = starts.filter(({ of }) => of === 'codex')
    expect(codex).toHaveLength(4)
    for (const { args } of codex) {
      expect(args[0]).toBe('exec')
      expect(args).not.toContain('--dangerously-bypass-hook-trust')
    }
  })

  it('makes few runs, each of which ends, and leaves nothing', () => {
    const runs = lines.filter((line) => !line.startsWith('rule · '))
    expect(runs).toEqual([
      'codex exec, nothing set up · 0',
      'codex exec, the rules on its own home · SIGKILL',
      'harness device codex enable, the rules on its own home · SIGKILL',
      'harness device codex enable · 0',
      'codex exec, set up by enable · 0',
      "createDialSetup's attached(), the rules on its own home · SIGKILL",
      "createDialSetup's attached() · 0",
      'codex exec, set up by attach · 0',
    ])
    expect(readdirSync(dir)).toEqual([])
  })
})

describe.skipIf(!real.ok)(`a setup that does nothing${real.why && ` (${real.why})`}`, () => {
  it('is not shown: a request without the words, and a child the rules do not end', async () => {
    const dist = join(dir, 'dist')
    mkdirSync(dist)
    // It ends well and sets nothing up; the attach's modules are not there.
    writeFileSync(join(dist, 'cli.js'), '')
    const claims = await checked(out, standIn, dist)
    rmSync(dist, { recursive: true })
    expect(claims.map(({ name, shown, control }) => ({ name, shown, control }))).toEqual(CLAIMS.map((name) => {
      if (RULES.includes(name)) return { name, shown: true, control: 'fired' }
      return { name, shown: false, control: name.includes('in the request') ? 'fired' : 'not fired' }
    }))
  })
})
