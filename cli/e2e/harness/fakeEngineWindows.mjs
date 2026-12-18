/**
 * The fake Claude Code and Codex (fakeEngine.mjs) as programs of Windows, where that file runs its hooks through `/bin/sh`.
 * It stays as it is: what it asks of Node's `fs` and `child_process` is answered here, before it is loaded.
 *
 * - A hook runs as the real CLI runs one there: Claude Code's by its exec form, `command` with `args` and no shell; Codex's
 *   line by `powershell.exe -NoProfile -Command`. Both with no window.
 * - Codex's native child, which its npm wrapper starts, is this file again, so that its hooks run the same way.
 * - Each launch is noted as it starts, one JSON line in `starts` (the config's): who it is, and of its environment only the
 *   values of [NAMED] and the names of those whose value has the folder name of [homes], the made-up homes', however the
 *   path to it is spelled. No other value is written.
 *
 * Off Windows the notes and the exec form are the same, and a hook's line still goes to `/bin/sh`.
 */
import childProcess from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { basename } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

/** What codexWrapper (fakeEngine.mjs) hands its child: the config, by this name. */
const CODEX_NATIVE = 'HARNESS_FAKE_CODEX_NATIVE'
const SELF = fileURLToPath(import.meta.url)
/** The variables whose values are noted: a home's, and the one that keeps Claude Code's account screen away. */
const NAMED = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG']
/** Before an exec-form hook's program and arguments, as JSON, in the one line fakeEngine.mjs takes a hook for. */
const EXEC_FORM = 'exec-form:'

/** A settings file's hooks with each exec-form one as a line: fakeEngine.mjs reads `command` alone, and the same program
 *  with other arguments is another hook. */
function execFormAsLines(text) {
  let settings
  try { settings = JSON.parse(text) } catch { return text } // not JSON, or a BOM first: fakeEngine.mjs says what comes of it
  for (const blocks of Object.values(settings?.hooks ?? {})) {
    for (const hook of (Array.isArray(blocks) ? blocks : []).flatMap((block) => Array.isArray(block?.hooks) ? block.hooks : [])) {
      if (Array.isArray(hook?.args)) hook.command = EXEC_FORM + JSON.stringify([hook.command, ...hook.args])
    }
  }
  return JSON.stringify(settings)
}

/** The program and arguments that run the hook [line]; null for `/bin/sh`'s. */
function hookProgram(line) {
  if (line.startsWith(EXEC_FORM)) return JSON.parse(line.slice(EXEC_FORM.length))
  return process.platform === 'win32' ? ['powershell.exe', '-NoProfile', '-Command', line] : null
}

function noteStart(engine, { starts, homes }) {
  const folder = basename(homes).toLowerCase()
  const names = Object.entries(process.env).filter(([, value]) => value.toLowerCase().includes(folder)).map(([name]) => name)
  fs.writeFileSync(starts, `${JSON.stringify({ engine, pid: process.pid, args: process.argv.slice(2), cwd: process.cwd(),
    pane: process.env.HARNESS_PANE ?? process.env.TMUX_PANE ?? null,
    env: Object.fromEntries(NAMED.map((name) => [name, process.env[name] ?? null])), homeNames: names.sort() })}\n`, { flag: 'a' })
}

/** Codex names a moved home by its real path (fakeEngine.mjs), so the root it must be in is named the same way then: the two
 *  differ where the way to the temporary folder goes through a link. */
const rootAsCodexNamesIt = (engine, config) => engine === 'codex' && process.env.CODEX_HOME && process.env.CODEX_HOME !== config.codexHome
  ? { ...config, root: fs.realpathSync(config.root) } : config

async function start(engine, given, native) {
  const config = rootAsCodexNamesIt(engine, given)
  const { readFileSync, appendFileSync } = fs, { spawn } = childProcess
  fs.readFileSync = (file, ...rest) => {
    const read = readFileSync(file, ...rest)
    return typeof read === 'string' && ['settings.json', 'hooks.json'].includes(basename(String(file))) ? execFormAsLines(read) : read
  }
  // Its line for `launch-argv` is the one moment only a real launch comes to, in the engine's own process.
  fs.appendFileSync = (file, ...rest) => {
    if (basename(String(file)) === 'launch-argv') noteStart(engine, config)
    return appendFileSync(file, ...rest)
  }
  childProcess.spawn = (file, args, options) => {
    if (file === '/bin/sh' && args[0] === '-c') {
      const program = hookProgram(args[1])
      if (program) return spawn(program[0], program.slice(1), { ...options, windowsHide: true })
    }
    // The wrapper's child has the pane's terminal, so it opens no window.
    if (options?.env?.[CODEX_NATIVE]) return spawn(file, [SELF, ...args.slice(1)], options)
    return spawn(file, args, options)
  }
  syncBuiltinESMExports()
  const { run } = await import('./fakeEngine.mjs')
  await run(engine, config, { native })
}

/** The engine a pane's command names, with the config in the file [configFile]. */
export const startEngine = (engine, configFile) => start(engine, JSON.parse(fs.readFileSync(configFile, 'utf8')), false)

// Codex's native child: this file run as a script, by the wrapper above.
if (process.env[CODEX_NATIVE] && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = JSON.parse(process.env[CODEX_NATIVE])
  delete process.env[CODEX_NATIVE]
  void start('codex', config, true)
}
