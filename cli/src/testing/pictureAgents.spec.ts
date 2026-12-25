/**
 * The proof with real agents (e2e/pictureClipboardMac.e2e.ts, #6162) writes a Mac's general clipboard and has an agent read
 * it. Everywhere but on GitHub's own Mac a person's copy lies there. So every way to it refuses anywhere else, before any
 * program runs, and the proof has no other. No program runs in this spec, whatever the harness does.
 */
import * as programs from 'node:child_process'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const RUN = vi.hoisted(() => ['exec', 'execFile', 'execFileSync', 'execSync', 'fork', 'spawn', 'spawnSync'] as const)
vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  ...Object.fromEntries(RUN.map((name) => [name, vi.fn(() => { throw new Error('a program was started') })])),
}))

type Harness = Record<'installAgents' | 'copyOurs' | 'startStranger' | 'openAgent' | 'pressPictureKey', (...args: unknown[]) => Promise<unknown>>
  & { nobodysMac(platform: string, env: NodeJS.ProcessEnv): boolean }
// Outside tsconfig's rootDir (src), so loaded untyped, as testNode.spec.ts does.
const harness = await import('../../e2e/harness/pictureAgents.js' as string) as Harness

/** No such file, so that even a real tool would leave every clipboard as it is. */
const PICTURE = '/no/such/folder/picture.png'
const WAYS: Record<string, () => Promise<unknown>> = {
  'the agents\' install': () => harness.installAgents('/no/such/folder'),
  'our own write': () => harness.copyOurs(PICTURE),
  'the stranger who copies': () => harness.startStranger(PICTURE),
  'an agent, which reads it': () => harness.openAgent('claude', {}),
  'the terminal\'s picture key': () => harness.pressPictureKey({}, PICTURE),
}

describe('the proof on a Mac\'s general clipboard', () => {
  beforeEach(() => { for (const name of RUN) vi.mocked(programs[name]).mockClear() })
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals() })

  it.each([
    ['darwin', undefined, 'github-hosted'], ['darwin', '', 'github-hosted'], ['darwin', '1', 'github-hosted'], ['darwin', 'false', 'github-hosted'],
    ['linux', 'true', 'github-hosted'], ['win32', 'true', 'github-hosted'],
    // A runner on somebody's own Mac runs GitHub's jobs too, and says so.
    ['darwin', 'true', 'self-hosted'], ['darwin', 'true', undefined],
  ])('refuses on %s with GITHUB_ACTIONS %j on a runner that is %j, and runs no program', async (platform, github, runner) => {
    vi.stubEnv('GITHUB_ACTIONS', github)
    vi.stubEnv('RUNNER_ENVIRONMENT', runner)
    vi.stubGlobal('process', Object.create(process, { platform: { value: platform } }))
    for (const [way, take] of Object.entries(WAYS)) await expect(take(), way).rejects.toThrow('may be a person\'s')
    for (const name of RUN) expect(programs[name], name).not.toHaveBeenCalled()
  })

  it('runs on GitHub\'s Mac', () => {
    expect(harness.nobodysMac('darwin', { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' })).toBe(true)
  })

  it('knows no other way there', () => {
    const proof = readFileSync(new URL('../../e2e/pictureClipboardMac.e2e.ts', import.meta.url), 'utf8')
    expect(proof).toContain('nobodysMac()')
    expect(proof).not.toMatch(/child_process|[a-z]Clipboard\.js|osascript|pbcopy|pbpaste|terminalStreamManager/)
  })
})
