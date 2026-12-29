// The dial's setup in the devices' own process: the skill in each home (dialHomeSetup.ts), then Claude Code's plugin
// (dialPluginSetup.ts), then Codex's in the Codex homes the skill setup serves (dialCodexPluginSetup.ts), at the service's
// start, at each attach, when another machine of the account shows a dial and at each open scan. The plugin reads from
// the homes' record whether a dial attached here once or on the account, the version that last set it up and the Orca
// homes it turned on. Harness's
// extension (vscodeExtensionSetup.ts), in VS Code and in Cursor, reads and saves each editor's version through it too,
// and Orca's own plugin its versions, so the record has one writer. Each of these moments also looks at the engines'
// commands that were left, whichever process left them, and while one is, so does each minute. The Codex step reads the
// process table only while a home's swap is due and, when it lists only Codex's managed daemon, the devices' Codex turns;
// it passes again once a command of Codex's that Harness runs ends.
import type { ClaudePluginSource, ClaudeRun } from '../devices/claudePlugin.js'
import { COPY_MS } from '../devices/codexPlugin.js'
import { writePluginTrust } from '../devices/codexPluginTrust.js'
import { readCodexRun } from '../devices/codexRunning.js'
import { readPluginHomes, type DialEngine, type DialSetupCount } from '../devices/dialSkillFiles.js'
import type { DialCodexPluginState, DialCodexVersion } from '../lib/dialUsageContract.js'
import { watchLeftCommands } from '../lib/engineCommand.js'
import { engineRuns } from '../lib/engineRuns.js'
import { listProcesses } from '../lib/sessionSearch/externals/support.js'
import type { RolloutOwner } from './codexRolloutHome.js'
import { CODEX_SETUP_COUNTS, createDialCodexPluginSetup } from './dialCodexPluginSetup.js'
import { createDialHomeSetup, type DialHomeSetup, type DialHomeSetupDeps } from './dialHomeSetup.js'
import { createDialPluginSetup } from './dialPluginSetup.js'
import { createEngineTally } from './engineTally.js'

export interface DialSetupDeps extends DialHomeSetupDeps {
  /** Claude Code's plugin asks it which Claude Code it may set up (devices/claudePlugin.ts). */
  platform: NodeJS.Platform
  /** Claude Code as the daemon finds it, for this Claude Code home; [shell] as the plugin's setup asks it. */
  claude(home: string, shell: boolean): Promise<ClaudeRun | null>
  /** Codex as the daemon finds it, pointed at this Codex home; [shell] as the Codex plugin's setup asks it. */
  codex(home: string, shell: boolean): Promise<ClaudeRun | null>
  /** Orca's Claude Code homes from its last read (devices/orcaHomes.ts); answered: that read gave Orca's answer. */
  orcaClaude(): { homes: readonly string[]; answered: boolean }
  /** How long ago, in ms, each Codex agent the devices list as working was last active, by its last hook or its
   *  transcript's last change (devices/codexRunning.ts codexTurnAges; at most 64 stats). Asked only when the daemon alone
   *  runs and the start's grace is over, once a pass. */
  codexTurns(): Promise<readonly number[]>
  /** A state a pass left a served Codex home's plugin in, for that state's day flag (cable/dialUsage.ts). */
  codexPluginState(state: DialCodexPluginState): void
  /** Codex's version as a pass read it, for its day flag (cable/dialUsage.ts). */
  codexVersion(version: DialCodexVersion): void
  /** The marketplace folder the plugins' installs and updates write, Claude Code's and Codex's, and what cli.js carries
   *  for it. */
  claudePlugin: ClaudePluginSource
  /** This CLI's version. */
  version: string
  /** The day's tally of the homes' setup and Claude Code's plugin's: only the plugin counts current, the homes' setup
   *  (the Codex skill's included) never does. */
  count(engine: DialEngine, kind: DialSetupCount, reason?: string): void
}

export interface DialSetup {
  started(): Promise<void>
  attached(): Promise<void>
  accountDialSeen(): Promise<void>
  scanned(owners: Iterable<RolloutOwner>): Promise<void>
  vscode: DialHomeSetup['vscode']
  recordVscode: DialHomeSetup['recordVscode']
  cursor: DialHomeSetup['cursor']
  recordCursor: DialHomeSetup['recordCursor']
  orca: DialHomeSetup['orca']
  recordOrca: DialHomeSetup['recordOrca']
  recordOrcaHeld: DialHomeSetup['recordOrcaHeld']
}

export function createDialSetup(deps: DialSetupDeps): DialSetup {
  const homes = createDialHomeSetup(deps)
  const plugin = createDialPluginSetup({
    platform: deps.platform,
    version: deps.version,
    home: deps.claudeHome,
    claude: (shell) => deps.claude(deps.claudeHome, shell),
    claudeIn: deps.claude,
    orca: deps.orcaClaude,
    plugin: deps.claudePlugin,
    pluginHomes: () => homes.pluginHomes(),
    recordPluginHomes: (list) => homes.recordPluginHomes(list),
    enabledByCommand: () => readPluginHomes(deps.dataDir),
    wanted: () => homes.wanted('claude'),
    recorded: () => homes.plugin(),
    record: (version) => homes.recordPlugin(version),
    now: deps.now,
    count: (kind, reason) => deps.count('claude', kind, reason),
  })
  const codexCount = createEngineTally('[device] codex plugin', ['codex'], CODEX_SETUP_COUNTS, deps.log)
  const runs = engineRuns(deps.dataDir, deps.log)
  const codexPlugin = createDialCodexPluginSetup({
    platform: deps.platform,
    version: deps.version,
    codex: deps.codex,
    plugin: deps.claudePlugin,
    homes: () => homes.codexHomes(),
    wanted: () => homes.wanted('codex'),
    recorded: () => homes.codexPlugin(),
    record: (home, version) => homes.recordCodexPlugin(home, version),
    trust: writePluginTrust,
    held: async () => await runs.hold('codex', 0) !== null,
    codexRuns: () => readCodexRun({ processes: listProcesses, own: async () => (await runs.running('codex')).flatMap(({ pid }) => pid === null ? [] : [pid]) }),
    codexTurns: deps.codexTurns,
    // COPY_MS: the longest time a command of Codex's this setup runs is given, so one of its own ends, or is past it, by
    // then. Another Harness command given longer (a connector's `plugin add`, 120 s) is found ended at the next pass.
    free: async () => await runs.hold('codex', COPY_MS) === null,
    log: deps.log,
    now: deps.now,
    count: (kind, reason) => codexCount('codex', kind, reason),
    pluginState: deps.codexPluginState,
    codexVersion: deps.codexVersion,
  })

  /** The homes first, so an attach records the dial before the plugins read it. A plugin this moment turned on has
   *  Claude Code's skill follow in the same moment, not a scan later. Codex's plugin last, over the Codex homes the
   *  skill setup serves after it. */
  const moment = async (homesStep: () => boolean | void, attached = false): Promise<void> => {
    // Not waited for, and before the passes, which a left command can hold up.
    void watchLeftCommands(deps.dataDir, deps.log)
    // A homes step that says no moment runs no pass.
    if (homesStep() === false) return
    if (await plugin.pass(attached)) homes.scanned([])
    await codexPlugin.pass(attached)
  }

  return {
    started: () => moment(() => homes.started()),
    attached: () => moment(() => homes.attached(), true),
    // The first moment the plugins are wanted, as at a first attach: the login shell's PATH is read at once. Once
    // recorded, a dial elsewhere plugged in or out is no moment: the scans keep the plugins.
    accountDialSeen: () => moment(() => homes.accountDialSeen(), true),
    scanned: (owners) => moment(() => homes.scanned(owners)),
    vscode: () => homes.vscode(),
    recordVscode: (version) => homes.recordVscode(version),
    cursor: () => homes.cursor(),
    recordCursor: (version) => homes.recordCursor(version),
    orca: () => homes.orca(),
    recordOrca: (version) => homes.recordOrca(version),
    recordOrcaHeld: (version) => homes.recordOrcaHeld(version),
  }
}
