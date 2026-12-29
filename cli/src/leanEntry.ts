/**
 * The lean bundle's entry: harnessd's master and its services, and nothing else (harnessd/leanBundle.ts).
 *
 * Built a second time, on its own, and carried inside cli.js, so that the master and each service start
 * on their own code instead of the whole CLI's 4.4 MB: Node parses every byte of the files a process
 * loads, and the whole CLI cost each of them about 45 MiB at idle. Built split, each dynamic import below
 * a file of its own with what only it uses, so a process loads this file, its own and the shared ones it
 * imports: the master never the services' code, a service never the master's nor another service's
 * (leanEntry.spec.ts holds it to that). A master started on cli.js re-executes on this file
 * (masterProcess.ts `startMasterFromBundle`) and starts the services from it. The core has an entry of
 * its own, built apart (leanCoreEntry.ts), and the CLI always runs from cli.js.
 */
import './lib/connectWait.js'
import { fileURLToPath } from 'node:url'
import { refusedPath } from './config/localPath.js'

// A refusal ends by itself, not with process.exit, which can hang in Node (lib/processEnd.ts).
const [, , command, name] = process.argv
if (command === '__harnessd') {
  const master = await import('./masterProcess.js')
  const bundle = process.env[master.BUNDLE_ENV]
  if (!bundle) {
    console.error('[harnessd] the lean bundle runs a master only for the cli.js it was read from, which hands over its path')
    process.exitCode = 2
  } else if (refusedPath(bundle)) {
    console.error('[harnessd] HARNESSD_BUNDLE must be a full path on this computer.')
    process.exitCode = 2
  } else {
    const bundleFingerprint = process.env[master.BUNDLE_SHA256_ENV]
    const leanFingerprint = process.env[master.LEAN_FINGERPRINT_ENV]
    // Not for the core and the services: neither starts a master, and a master started from cli.js again,
    // after an update, hands over its own.
    delete process.env[master.BUNDLE_ENV]
    delete process.env[master.BUNDLE_SHA256_ENV]
    delete process.env[master.LEAN_FINGERPRINT_ENV]
    master.startMaster({
      scriptPath: bundle,
      serviceScriptPath: fileURLToPath(import.meta.url),
      ...(bundleFingerprint ? { bundleFingerprint } : {}),
      ...(leanFingerprint ? { leanFingerprint } : {}),
    })
  }
} else if (command === '__harnessd-probe') {
  process.exitCode = (await import('./masterProcess.js')).probeThisMaster()
} else if (command === '__service') {
  await (await import('./serviceProcess.js')).startServiceProcess(name)
} else if (command === '__chief-key') {
  // Chief runs from this file, and its Claude Code sessions ask for their key from the file it runs from (chief/model.ts).
  process.exitCode = await (await import('./chief/model.js')).printModelKey()
} else if (command === '__chief') {
  // Beside the devices process, which starts it from the file it runs on (chief/host.ts).
  await (await import('./chief/main.js')).startChief()
} else {
  console.error(`[harnessd] the lean bundle runs harnessd's master and its services; ${command ?? 'nothing'} is the CLI's (cli.js)`)
  process.exitCode = 2
}
