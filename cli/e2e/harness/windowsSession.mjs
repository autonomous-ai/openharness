// What tells the daemon an agent's conversation on Windows. fakeEngine.mjs does it with `ps` and `/bin/sh` alone, so on
// Windows this runs beside it, in its process (windowsAccounts.ts):
// - Claude Code runs its SessionStart hooks as it starts, each a program with its arguments and no shell, and keeps a record
//   of its process, which says there when it started as a FILETIME (2.1.332);
// - Codex runs its own through PowerShell: with its first prompt when it resumes, as the real one does. It names its
//   transcript by the real path of a CODEX_HOME it was given, however that was typed (codex-rs/utils/home-dir), and a
//   resumed one by the rollout's own real path: through an added account's `sessions` junction, System default's.
//   Real Codex (0.177.4) puts `\\?\` before that path on Windows (#6088's Windows table), but the daemon's registration
//   refuses a `\\?\` path today (`windowsSteps` via `transcriptEvidence`), so this gives the real path without it
//   until that is fixed.
// Its transcript is known by the folder it works in, so two agents never share one.
import { execFile, spawn } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const cwd = process.cwd()

/** Calls [then] with what [find] finds, once it does. */
function once(find, then) {
  const look = setInterval(() => {
    let found
    try { found = find() } catch { /* not there yet */ }
    if (!found) return
    clearInterval(look)
    then(found)
  }, 50)
}
const transcriptIn = (folder, isIts) => readdirSync(folder).filter((name) => name.endsWith('.jsonl')).map((name) => join(folder, name)).find(isIts)
const idOf = (transcript) => transcript.slice(-42, -6)

/** Runs the SessionStart hooks in [file], as [programOf] says the engine does. */
function sessionStarts(file, transcript, resumes, programOf) {
  const { hooks } = JSON.parse(readFileSync(file, 'utf8'))
  const input = { session_id: idOf(transcript), transcript_path: transcript, cwd, hook_event_name: 'SessionStart', source: resumes ? 'resume' : 'startup' }
  for (const hook of hooks.SessionStart.flatMap((block) => block.hooks)) {
    spawn(...programOf(hook), { cwd, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true }).stdin.end(JSON.stringify(input))
  }
}

function claude(home) {
  const its = () => transcriptIn(join(home, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')), () => true)
  once(its, (transcript) => {
    sessionStarts(join(home, 'settings.json'), transcript, process.argv.includes('--resume'), ({ command, args }) => [command, args])
  })
  const start = `[Diagnostics.Process]::GetProcessById(${process.pid}).StartTime.ToFileTimeUtc()`
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', start], { windowsHide: true }, (error, started) => {
    if (error) throw error
    once(its, (transcript) => {
      const records = join(home, 'sessions'), record = join(records, `${process.pid}.json`)
      mkdirSync(records, { recursive: true })
      writeFileSync(record, JSON.stringify({ pid: process.pid, sessionId: idOf(transcript), cwd, procStartFt: started.trim(), status: 'idle' }))
      process.on('exit', () => rmSync(record, { force: true }))
    })
  })
}

function codex(home) {
  const resumes = process.argv.includes('resume')
  once(() => transcriptIn(join(home, 'sessions', '2026', '10', '03'), (path) => readFileSync(path, 'utf8').includes(JSON.stringify(cwd))), (transcript) => {
    const { size } = statSync(transcript)
    once(() => !resumes || statSync(transcript).size > size, () => {
      sessionStarts(join(home, 'hooks.json'), resumes ? realpathSync.native(transcript) : transcript, resumes, ({ command }) => ['powershell.exe', ['-NoProfile', '-Command', command]])
    })
  })
}

/** For the agent alone, and none of the engine's other commands. [home]: the folder of one whose launch names none. */
export function tellSession(engine, home) {
  if (!process.stdin.isTTY) return
  if (engine === 'claude') claude(process.env.CLAUDE_CONFIG_DIR || home)
  else codex(process.env.CODEX_HOME ? realpathSync.native(process.env.CODEX_HOME) : home)
}
