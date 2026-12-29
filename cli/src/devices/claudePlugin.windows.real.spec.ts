/**
 * Claude Code found where its native installer puts it on Windows: `claude.exe` in the profile's `.local\bin`, a folder
 * the installer leaves off PATH (docs/plans/2026-11-19-dial-windows-vm-notes.md `## Task 1` §3). The `.exe` and its
 * paths are Windows' own, so this runs on Windows alone; a Mac run would prove nothing. The stand-in `claude.exe` is a
 * copy of this run's node.exe, in a throwaway profile.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { env } from '../config/env.js'
import { removeRoot } from '../testing/removeRoot.js'
import { alive } from '../testing/spawnedRuns.js'
import { claudeFound, claudeRun } from './claudePlugin.js'

const profiles: string[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  // Asked again while it fails: the removal failed once with EPERM (windows-11-arm, 2026-12-01). The stand-in ran from here.
  for (const dir of profiles.splice(0)) await removeRoot(dir)
})

/** A throwaway profile with the stand-in claude.exe in its .local\bin, and this process pointed at it. */
function profileWithClaude(): { profile: string; exe: string } {
  const profile = realpathSync(mkdtempSync(join(tmpdir(), 'harness-profile-')))
  profiles.push(profile)
  const exe = join(profile, '.local', 'bin', 'claude.exe')
  mkdirSync(dirname(exe), { recursive: true })
  copyFileSync(process.execPath, exe)
  vi.stubEnv('USERPROFILE', profile)
  vi.stubEnv('HOME', profile)
  vi.stubEnv('LOCALAPPDATA', join(profile, 'AppData', 'Local'))
  // System32 alone: Windows' own programs, and no claude.
  vi.stubEnv('PATH', join(process.env.SystemRoot ?? 'C:\\Windows', 'System32'))
  return { profile, exe }
}

describe.runIf(process.platform === 'win32')('Claude Code on Windows', () => {
  it('finds claude.exe in the profile\'s .local\\bin, off PATH', async () => {
    const { profile, exe } = profileWithClaude()

    const runs = [await claudeFound(join(profile, '.claude'), false), await claudeFound(join(profile, '.claude'), true), claudeRun()]

    for (const run of runs) {
      expect(run).not.toBeNull()
      const { stdout, ...answer } = await run!(['-e', 'process.stdout.write(JSON.stringify([process.execPath, process.cwd(), process.pid]))'], 15_000)
      expect(answer).toEqual({ code: 0, stderr: '' })
      const [program, folder, pid] = JSON.parse(stdout) as [string, string, number]
      // In the home folder: the folder a command runs in cannot be renamed or deleted until it ends.
      expect([program, folder].map((path) => realpathSync(path))).toEqual([realpathSync(exe), profile])
      // Ended before the folder is removed: a removal that is tried again must not cover for one that still runs.
      expect(alive(pid)).toBe(false)
      expect(JSON.parse(readFileSync(join(env.ADAPTER_DATA_DIR, 'engine-runs.json'), 'utf8'))).toEqual([])
    }
  })
})
