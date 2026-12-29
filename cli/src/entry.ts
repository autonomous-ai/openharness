#!/usr/bin/env node
/**
 * The bundle's entry (build-bundle.mjs): which process this is decides what it loads.
 *
 * Every daemon process runs the one `cli.js` the updater downloads and swaps, and every one used to
 * evaluate all of it at start: harnessd's master, each service in its own process and the CLI alike.
 * Measured from the bundle at idle on 2026-10-05, the master took 160 MiB resident and each service 115
 * to 160, so isolating the services cost more memory than everything else the daemon does. Here the
 * master and the services load only their own modules: esbuild, bundling without code splitting, turns
 * each dynamic import below into a module initialised the first time it is imported, so the code a
 * process never imports is parsed but never run. The core (`__run`) starts as it does from the lean bundle
 * (coreProcess.ts), the Windows follower of a session's inbox from its own module (deviceClaude/inboxCommand.ts), and
 * everything else is the CLI as it always was. A release's harness.exe starts the follower from inbox.mjs, its own file
 * (inboxEntry.ts); the follower's branch here serves an install without that file, and a harness.exe from before it.
 *
 * Nothing heavy may be imported statically here: it would be evaluated by every process.
 */
import './lib/connectWait.js'
import { fileURLToPath } from 'node:url'

const [, , command, name] = process.argv
// The Windows follower, `device claude inbox <session id>`, lives as long as its session: it starts from its own module,
// without evaluating the CLI (deviceClaude/inboxCommand.ts has the measurement).
const inbox = command === 'device' ? await import('./deviceClaude/inboxCommand.js') : null
const inboxSession = inbox?.inboxSessionOf(process.argv.slice(3)) ?? null
// The master's handler of an error nothing caught, first: the team guard and Linux's home move below run before
// startMaster installs its own, and Node's report of their error is its message and stack, on the stderr launchd and
// systemd make the daemon's log. Windows' master installs its own once that log is open (masterProcess.ts).
if (command === '__harnessd' && process.platform !== 'win32') (await import('./lib/log.js')).exitOnFatal('[harnessd] the master', 2)
// What an old Team account's boot job runs (its first step, its master, and what its master starts): only these load the guard.
const guard = command !== undefined && ['team', '__harnessd', '__run', '__service'].includes(command)
  ? await import('./team/bootGuard.js') : null
if (guard?.isOldTeamAccount()) {
  // An old Harness Team account's boot job: it ends here, before anything loads, with one line in its log (team/bootGuard.ts).
  console.error(guard.OLD_TEAM_ACCOUNT_LINE)
  process.exit(0)
}
// On Linux a start moves ~/.harness to the XDG folders before anything that resolves a path loads, then starts again from
// them (homeMove/start.ts). Nothing moves on macOS or Windows, which load none of it.
if (process.platform === 'linux' && (command === 'start' || command === '__harnessd')) {
  await (await import('./homeMove/start.js')).moveHomeAtStart(process.argv, process.env)
}
if (command === '__swarm-shell-guard') {
  // The Swarm's shell guard is gone (anh Dee, 2026-11-09), but an agent a release before started still runs its hook before
  // each tool, as its engine was told at launch, and Codex fails a tool call whose hook fails: the call is read, so the engine's
  // write never breaks, and allowed by printing nothing. Nothing else is loaded. Goes on 2026-12-10, 30 days on, when every
  // such session has been relaunched without it.
  ;(await import('node:fs')).readFileSync(0)
} else if (command === '__harnessd') {
  // This file is the bundle: the master starts the core from it, as cli.ts's own `SCRIPT_PATH` names it
  // for a master started from the sources, and itself and the services from the lean bundle it carries.
  (await import('./masterProcess.js')).startMasterFromBundle(fileURLToPath(import.meta.url))
} else if (command === '__harnessd-probe') {
  process.exitCode = (await import('./masterProcess.js')).probeThisMaster()
} else if (command === '__service') {
  await (await import('./serviceProcess.js')).startServiceProcess(name)
} else if (command === '__chief-key') {
  process.exitCode = await (await import('./chief/model.js')).printModelKey()
} else if (command === '__run') {
  // The core: started the one way it is started from the lean bundle too (coreProcess.ts), on cli.js.
  (await import('./coreProcess.js')).startCoreProcess(fileURLToPath(import.meta.url))
} else if (command === '__chief') {
  // Beside the devices process, which starts it (chief/host.ts).
  await (await import('./chief/main.js')).startChief()
} else if (inbox && inboxSession !== null) {
  process.exitCode = await inbox.runInbox(inboxSession, inbox.processInboxDeps())
} else {
  await import('./cli.js')
}
