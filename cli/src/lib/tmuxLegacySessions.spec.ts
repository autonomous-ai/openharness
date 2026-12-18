import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isLegacyHarnessSession } from './harnessSessionLabel.js'
import { adoptLegacyHarnessSessions, paneFormat } from './tmuxAgentDiscovery.js'
import { assumeTmuxVersion, resetTmuxVersionCache } from './tmuxVersion.js'

// The fake binaries below are /bin/sh scripts; their answers, not their speed, are what is tested
// (testing/patientExecWithoutDeadline.ts).
vi.mock('./patientExec.js', async (importOriginal) =>
  (await import('../testing/patientExecWithoutDeadline.js')).withoutDeadline(await importOriginal()))

const originalPath = process.env.PATH
const dirs: string[] = []

// Known up front: a rename asks which tmux this is (tmuxControlGate.ts), and a `tmux -V` through the fake
// would land in the calls compared below.
beforeEach(() => assumeTmuxVersion(null))

afterEach(() => {
  resetTmuxVersionCache()
  process.env.PATH = originalPath
  delete process.env.TMUX_LEGACY_CALLS
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** A fake tmux: answers `list-panes` with the given inventory and records every call. */
function fakeTmux(panes: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'tmux-legacy-'))
  dirs.push(dir)
  const calls = join(dir, 'calls')
  const tmux = join(dir, 'tmux')
  writeFileSync(tmux, `#!/bin/sh
printf '%s\\n' "$*" >> "$TMUX_LEGACY_CALLS"
case "$1" in
  list-panes) printf '${panes}' ;;
esac
`)
  chmodSync(tmux, 0o700)
  process.env.PATH = `${dir}${delimiter}${originalPath ?? ''}`
  process.env.TMUX_LEGACY_CALLS = calls
  return calls
}

describe('isLegacyHarnessSession', () => {
  it('recognises only the pre-prefix `<engine>-<ms>` label', () => {
    expect(isLegacyHarnessSession('claude-1787912296587')).toBe(true)
    expect(isLegacyHarnessSession('codex-1787549944131')).toBe(true)
    expect(isLegacyHarnessSession('harness-claude-1787912296587')).toBe(false)
    expect(isLegacyHarnessSession('work')).toBe(false)
    expect(isLegacyHarnessSession('claude-notes')).toBe(false)
    expect(isLegacyHarnessSession('claude-42')).toBe(false)
  })
})

describe('adoptLegacyHarnessSessions', () => {
  it('renames the registry\'s own pre-prefix sessions and nothing else', async () => {
    // The inventory seen on machine-remote-1: two sessions from before the prefix that the registry
    // owns, one already named right, one user session (`work`) that ALSO holds a registered pane, and
    // one legacy-looking session nobody registered.
    const calls = fakeTmux([
      '%%13|40496|claude-1787912296587|/home/agent/abc',
      '%%1|368|codex-1787549944131|/home/agent/proj',
      '%%18|32943|harness-codex-1789028699411|/home/agent/abc',
      '%%0|40087|work|/home/agent/proj',
      '%%7|700|claude-1787000000000|/tmp',
    ].join('\\n') + '\\n')
    const owned = new Map([['%13', 'claude'], ['%1', 'codex'], ['%18', 'codex'], ['%0', 'codex']])

    const adopted = await adoptLegacyHarnessSessions(owned, 1_800_000_000_000)

    expect(adopted).toEqual([
      { from: 'claude-1787912296587', to: expect.stringMatching(/^harness-claude-1800000000000-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/), paneId: '%13' },
      { from: 'codex-1787549944131', to: expect.stringMatching(/^harness-codex-1800000000001-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/), paneId: '%1' },
    ])
    expect(readFileSync(calls, 'utf8').trim().split('\n')).toEqual([
      `list-panes -a -F ${paneFormat(true)}`,
      `rename-session -t =claude-1787912296587 ${adopted[0]!.to}`,
      `rename-session -t =codex-1787549944131 ${adopted[1]!.to}`,
    ])
  })

  // tmux 2.x reads a title's cut another way (`paneFormat`): asked in the newer one, a title comes back whole.
  it('asks an older tmux in the format it knows', async () => {
    assumeTmuxVersion({ major: 2, minor: 8 })
    const calls = fakeTmux('%%2|20|claude-1787912296587|/a\\n')
    expect(await adoptLegacyHarnessSessions(new Map([['%2', 'claude']]), 5)).toHaveLength(1)
    expect(readFileSync(calls, 'utf8').split('\n')[0]).toBe(`list-panes -a -F ${paneFormat(false)}`)
  })

  it('renames a session once even when several of its panes are registered', async () => {
    const calls = fakeTmux('%%2|20|claude-1787912296587|/a\\n%%3|30|claude-1787912296587|/b\\n')
    const adopted = await adoptLegacyHarnessSessions(new Map([['%2', 'claude'], ['%3', 'claude']]), 5)
    expect(adopted).toHaveLength(1)
    expect(readFileSync(calls, 'utf8').trim().split('\n').filter((call) => call.startsWith('rename-session'))).toHaveLength(1)
  })

  it('does not touch tmux at all when the registry owns no panes', async () => {
    const calls = fakeTmux('%%2|20|claude-1787912296587|/a\\n')
    await expect(adoptLegacyHarnessSessions(new Map())).resolves.toEqual([])
    expect(() => readFileSync(calls, 'utf8')).toThrow()
  })
})
