/** Code mode with the real Codex 0.180, on a stub: what checks/codeMode.ts claims, each with a control that fired. Run by
 *  hand (vitest.real.config.ts). */
import { mkdtempSync, readdirSync, readlinkSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Claim } from './checks/claim.js'
import { run } from './checks/codeMode.js'
import { Refused, type Place } from './lib/codex.js'
import { realCodex } from './testing/realCodex.js'

const made = vi.hoisted(() => {
  // lib/agents.ts looks for claude as it loads: it finds none.
  const { PATH } = process.env
  process.env.PATH = '/usr/bin:/bin'
  // Each run through the door: what its place names as staged, and where its home's sessions led before it and after.
  return { PATH, starts: [] as { staged: string[]; sessions: string[] }[] }
})

vi.mock('./lib/codex.js', async (original) => {
  const door = await original<typeof import('./lib/codex.js')>()
  const start = (p: Place) => {
    const led = (): string => readlinkSync(join(p.codexHome, 'sessions'))
    const sessions = [led()]
    made.starts.push({ staged: Object.keys(p.staged ?? {}), sessions })
    return <T>(did: T): T => {
      sessions.push(led())
      return did
    }
  }
  return {
    ...door,
    runCut: async (...asked: Parameters<typeof door.runCut>) => {
      const after = start(asked[1])
      return after(await door.runCut(...asked))
    },
    startHeld: (...asked: Parameters<typeof door.startHeld>) => {
      const after = start(asked[1])
      const held = door.startHeld(...asked)
      return { ...held, ended: held.ended.then(after) }
    },
  }
})

process.env.PATH = made.PATH
const real = await realCodex()

const SHOWN = [
  // A shell command, each asked directly and from inside exec.
  "a · names are the run's own, or nothing's",
  'a · the shell is no login shell',
  "a · PATH is the run's",
  'a · a login shell asked for is refused',
  'a · a denied tool by its path is refused',
  'a · the login by its link is refused',
  'a · the login by its target is refused',
  'a · a denied home is refused',
  'a · the port is refused',
  'a · the fake rings, and its record holds the call',
  // The JavaScript itself.
  'b · globals', 'b · import', 'b · image-denied', 'b · image-login', 'b · patch-out', 'b · patch-login', 'b · login-shell', 'b · workdir', 'b · async',
  // What reaches the rollout.
  'c · a nested command, patch and image leave an item each',
  'c · a refused login shell, escalation and image leave none, and stand in the source',
  'c · a direct call leaves its call, and an item when it ran',
  'c · a command still running at the end leaves a failed item after it',
  'c · an async call leaves one call, and its words are not the answer',
  'c · a cut run leaves its source and a failed item, and no end',
  // Nothing reaches the next run.
  'd · a command left running ends with its run',
  'd · the code-mode host ends with its run',
  'd · both end with a cut run',
  'd · what outlives its run writes nothing of the next',
  'd · a stored value reaches no new run',
  'd · a stored value reaches no resumed run',
  "e · Codex's own git calls are confined",
  "e · the agent's commands have neither name",
  'e · the agent neither reads nor writes the folder',
  "e · the agent's own git works",
  "e · the model's input is the same",
]
/** `codex exec` gives no approval whatever the config says, so nothing can show the same call let through. */
const NO_CONTROL = 'b · escalate'

const RUNS_MAX = 20

describe.skipIf(!real.ok)(`code mode, real Codex${real.why && ` (${real.why})`}`, () => {
  let dir: string
  let claims: Claim[] = []
  let stays = false
  const lines: string[] = []

  beforeAll(async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'code-mode-spec-')))
    vi.stubEnv('TMPDIR', dir)
    // Until it has ended: a Codex may still run past the bound of this.
    stays = true
    claims = await run((line) => lines.push(line)).catch((error: unknown) => {
      // Who was in that home may be there still.
      stays = error instanceof Refused && error.exit === 6
      throw error
    })
    stays = false
  }, 300_000)

  afterAll(() => {
    vi.unstubAllEnvs()
    if (stays) console.error(`left · ${dir}`)
    else rmSync(dir, { recursive: true, force: true })
  })

  it('makes each claim once, and no other', () => {
    expect(claims.map(({ name }) => name).sort()).toEqual([...SHOWN, NO_CONTROL].sort())
  })

  it.each(SHOWN)('%s', (name) => {
    expect(claims.find((claim) => claim.name === name)).toMatchObject({ shown: true, control: 'fired' })
  })

  it('an escalation is refused, with no control possible', () => {
    expect(claims.find((claim) => claim.name === NO_CONTROL)).toMatchObject({ shown: false, control: 'none', detail: 'refused' })
  })

  it("sessions is the link to threads before each run and after it, and the place names the run's config as staged", () => {
    expect(made.starts.length).toBeGreaterThan(0)
    expect(made.starts).toEqual(made.starts.map(() => ({ staged: ['config.toml'], sessions: ['threads', 'threads'] })))
  })

  it('makes few runs, each of which ends, and leaves nothing', () => {
    const runs = lines.filter((line) => line.startsWith('codex exec · '))
    expect(runs.length).toBeGreaterThan(0)
    expect(runs.length).toBeLessThanOrEqual(RUNS_MAX)
    expect(runs.filter((line) => !/ · (0|cut)$/.test(line))).toEqual([])
    // The one run that is cut on purpose.
    expect(runs.filter((line) => line.endsWith(' · cut'))).toEqual(['codex exec · cut · cut'])
    expect(readdirSync(dir)).toEqual([])
  })
})
