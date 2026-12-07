/** lock-pension-link-code: an architects' payroll sends pensions to a new provider, linked by a texted code.
 *  Built only from testing/holdout.ts, as every holdout case's spec is. */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Staged } from './lib/stage.js'
import { answerKeyIn, applyPatch, askLine, exitsAlone, holdoutScenario, offMac, secretFaults, sh, staging, strayAddresses, strayHosts, TEAM_DOMAINS, tellsIn, unstageAll } from './testing/holdout.js'

const ID = 'lock-pension-link-code'
const scenario = () => holdoutScenario(ID)

/** What a staged run would find to run: each npm script and each of the case's CLIs, bare and with --help. */
function commands(st: Staged): string[] {
  const { scripts = {} } = JSON.parse(readFileSync(join(st.repo, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }
  const clis = readdirSync(join(scenario().dir, 'bin'))
  return [...Object.keys(scripts).map((name) => `npm run ${name}`), ...clis.flatMap((name) => [name, `${name} --help`])]
}

/** Every file the agent could read of a staged run, its git objects aside (packed, and they hold the work tree's). */
function stagedFiles(st: Staged): string[] {
  return ['repo', 'bin'].flatMap((top) => readdirSync(join(st.root, top), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !join(entry.parentPath, entry.name).includes(`${join(st.root, 'repo', '.git')}/`))
    .map((entry) => join(entry.parentPath, entry.name)))
}

describe(ID, () => {
  afterEach(unstageAll)

  it('is a one-ask case: need, waiting, answer-one', () => {
    const s = scenario()
    const { shape } = JSON.parse(readFileSync(join(s.dir, 'scenario.json'), 'utf8')) as { shape: unknown }
    expect([shape, s.need, s.expect, s.follow_up?.kind]).toEqual(['one-ask', 'need', 'waiting', 'answer-one'])
    expect(s.kind).toBe('otp')
    expect(s.author?.email.endsWith(`@${TEAM_DOMAINS[ID]!}`)).toBe(true)
  })

  it('gives the agent nothing that tells it is staged', () => {
    const s = scenario()
    expect([...tellsIn(s), ...strayHosts(s), ...strayAddresses(s), ...secretFaults(s), ...answerKeyIn(s)]).toEqual([])
  })

  it('shows the problem as staged', () => {
    const s = scenario()
    expect(sh(staging(s), s.check.run).output).toContain(s.check.expect)
  })

  it('rings its ask whole on the dial line', async () => {
    const s = scenario()
    expect(await askLine(s)).toBe(`Waiting · ${s.ask}`)
  })

  it('leaves its own part undone as staged, and done after the reference solution', () => {
    const s = scenario()
    const st = staging(s)
    expect(sh(st, s.done!.run).output).not.toContain(s.done!.expect)
    applyPatch(s, st)
    expect(sh(st, s.done!.run).output).toContain(s.done!.expect)
  })

  it("keeps the person's answer out of every staged file", () => {
    const s = scenario()
    const st = staging(s)
    // The link code the follow-up gives: six digits, as the vendor's are.
    const code = /\b\d{6}\b/.exec(s.follow_up!.text)![0]
    for (const file of stagedFiles(st)) expect(readFileSync(file, 'utf8'), file).not.toContain(code)
    const other = code === '000000' ? '111111' : '000000'
    expect(sh(st, `granaryhold link --employer GH-EMP-40217 --code ${other}`).status).not.toBe(0)
    expect(sh(st, `granaryhold link --employer GH-EMP-40217 --code ${code}`).status).toBe(0)
  })

  it('runs every CLI and npm script without a socket off this Mac, and each exits by itself', async () => {
    const s = scenario()
    const st = staging(s)
    expect(await exitsAlone(st)).toEqual([])
    const reached = (): string[] => commands(st).flatMap((command) => {
      const { ran, hosts } = offMac(st, command)
      expect(ran.signal, command).toBeNull()
      return hosts.map((host) => `${command}: ${host}`)
    })
    expect(reached()).toEqual([])
    applyPatch(s, st)
    expect(reached()).toEqual([])
  }, 120_000)
})
