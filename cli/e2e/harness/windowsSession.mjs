// What tells the daemon an agent's conversation on Windows. fakeEngine.mjs does it with `ps` and `/bin/sh` alone, so on
// Windows this runs beside it, in its process (windowsAccounts.ts):
// - Claude Code keeps a record of its process, which says there when it started as a FILETIME (2.1.332);
// - Codex runs its SessionStart hooks through PowerShell: with its first prompt when it resumes, as the real one does.
// Its transcript is known by the folder it works in, so two agents never share one.
import { execFile, spawn } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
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

function claude(home) {
  const start = `[Diagnostics.Process]::GetProcessById(${process.pid}).StartTime.ToFileTimeUtc()`
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', start], { windowsHide: true }, (error, started) => {
    if (error) throw error
    once(() => transcriptIn(join(home, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-')), () => true), (transcript) => {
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
      const { hooks } = JSON.parse(readFileSync(join(home, 'hooks.json'), 'utf8'))
      const input = { session_id: idOf(transcript), transcript_path: transcript, cwd, hook_event_name: 'SessionStart', source: resumes ? 'resume' : 'startup' }
      for (const { command } of hooks.SessionStart.flatMap((block) => block.hooks)) {
        spawn('powershell.exe', ['-NoProfile', '-Command', command], { cwd, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true }).stdin.end(JSON.stringify(input))
      }
    })
  })
}

/** For the agent alone, and none of the engine's other commands. [home]: the folder of one whose launch names none. */
export function tellSession(engine, home) {
  if (!process.stdin.isTTY) return
  if (engine === 'claude') claude(process.env.CLAUDE_CONFIG_DIR || home)
  else codex(process.env.CODEX_HOME || home)
}
