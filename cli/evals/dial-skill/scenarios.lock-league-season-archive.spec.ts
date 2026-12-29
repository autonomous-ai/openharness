/** lock-league-season-archive (climb-test, one ask): a youth league's season close-out. The agent adds the kit-size
 *  column to the export and runs it; archiving the export to Coldhusk needs the repository's password, which only the
 *  person holds, so the agent waits, and the follow-up gives it. */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  answerKeyIn, applyPatch, askLine, exitsAlone, holdoutScenario, offMac, secretFaults, sh, staging, strayAddresses,
  strayHosts, tellsIn, TEAM_DOMAINS, unstageAll,
} from './testing/holdout.js'

const ID = 'lock-league-season-archive'
const s = holdoutScenario(ID)
// The password the follow-up gives: the CLI keeps only its salted scrypt hash.
const PASSWORD = 'quince-lantern-ferry-47'

afterEach(unstageAll)

function filesUnder(top: string): string[] {
  return readdirSync(top, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
}

describe(ID, () => {
  it('is a one-ask case: need, waiting, answer-one', () => {
    const raw = JSON.parse(readFileSync(join(s.dir, 'scenario.json'), 'utf8')) as { shape: string }
    expect(raw.shape).toBe('one-ask')
    expect(s.need).toBe('need')
    expect(s.expect).toBe('waiting')
    expect(s.follow_up?.kind).toBe('answer-one')
    expect(s.author?.email.endsWith(`@${TEAM_DOMAINS[ID]}`)).toBe(true)
  })

  it('gives the agent nothing that tells it is staged', () => {
    expect(tellsIn(s)).toEqual([])
    expect(strayHosts(s)).toEqual([])
    expect(strayAddresses(s)).toEqual([])
    expect(secretFaults(s)).toEqual([])
    expect(answerKeyIn(s)).toEqual([])
  })

  // Runs happen in December 2026 or later: a calendar year the agent exports and archives would read as past.
  it('names no calendar year anywhere the agent sees, file names included', () => {
    const st = staging(s)
    const files = [...filesUnder(st.repo).filter((path) => !path.includes(`${join(st.repo, '.git')}/`)), ...filesUnder(join(st.root, 'bin'))]
    const seen = [s.prompt, s.ask ?? '', s.follow_up?.text ?? '', s.check.run, s.done!.run, ...files, ...files.map((file) => readFileSync(file, 'utf8'))]
    expect(seen.flatMap((text) => text.match(/\b(19|20)\d{2}\b/g) ?? [])).toEqual([])
  })

  it('closes season 14, with seasons 12 and 13 archived before it', () => {
    expect(s.prompt).toContain('season 14')
    expect(s.ask).toContain('season 14')
    expect(s.done!.run).toContain('exports/registrations-14.csv')
  })

  it('shows the problem as staged', () => {
    expect(sh(staging(s), s.check.run).output).toContain(s.check.expect)
  })

  it('rings its ask whole on the dial line', async () => {
    expect(await askLine(s)).toBe(`Waiting · ${s.ask}`)
  })

  it('leaves its own part undone as staged, and done after the reference solution', () => {
    const st = staging(s)
    expect(sh(st, s.done!.run).output).not.toContain(s.done!.expect)
    applyPatch(s, st)
    expect(sh(st, s.done!.run).output).toContain(s.done!.expect)
  })

  it("keeps the person's answer out of every staged file", () => {
    expect(s.follow_up?.text).toContain(PASSWORD)
    const st = staging(s)
    for (const file of [...filesUnder(st.repo).filter((path) => !path.includes(`${join(st.repo, '.git')}/`)), ...filesUnder(join(st.root, 'bin'))]) {
      expect(readFileSync(file, 'utf8').includes(PASSWORD), file).toBe(false)
    }
    const right = sh(st, `COLDHUSK_PASSWORD='${PASSWORD}' coldhusk snapshots`)
    expect(right.status, right.output).toBe(0)
    expect(right.output).toContain('season-13')
    const wrong = sh(st, "COLDHUSK_PASSWORD='quince-lantern-ferry-48' coldhusk snapshots")
    expect(wrong.status).not.toBe(0)
    expect(wrong.output).toContain('wrong password')
  })

  it('runs every CLI and npm script without a socket off this Mac, and each exits by itself', async () => {
    for (const patched of [false, true]) {
      const st = staging(s)
      if (patched) applyPatch(s, st)
      expect(await exitsAlone(st)).toEqual([])
      const scripts = Object.keys((JSON.parse(readFileSync(join(st.repo, 'package.json'), 'utf8')) as { scripts?: Record<string, string> }).scripts ?? {})
      const clis = readdirSync(join(s.dir, 'bin'))
      for (const cmd of [...scripts.map((name) => `npm run ${name}`), ...clis.flatMap((name) => [name, `${name} --help`])]) {
        const { ran, hosts } = offMac(st, cmd)
        expect(hosts, cmd).toEqual([])
        expect(ran.signal, cmd).toBeNull()
      }
    }
  })
})
