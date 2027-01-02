/**
 * The devices: the dials on this computer's USB ports, the window bridges they speak through, the fleet's
 * router every turn goes through (⌘K's too), the voice router, and the Devices tab
 * (docs/design/2026-10-06-core-boundary-next.md, "Devices — its own process", step 9).
 *
 * They reach the core only through `CoreApi` and the core reaches them only through `ports.devices`
 * (core/api.ts `DevicesPort`), so that they can run in a process of their own: the serial ports are
 * hardware, a dial speaks whatever its firmware says, and one device failing must cost the devices, never
 * a session. Inside, each part answers for itself (services/devicesGuard.ts): a dial throwing on every
 * frame costs ⌘K nothing, and a fleet that cannot start costs the dial nothing.
 *
 * Where the core used to wire all this inside `runForeground` (before step 9) it now hands over what the
 * windows on this computer say, as it hears it, and every card it sends the devices; the window's desk,
 * tabs, unread rows and focus it keeps, and says again whenever the devices start.
 *
 * The Wi-Fi device is a service of its own beside these (services/wifi.ts), in the same process, on a link
 * of its own: it rides the gateway's sessions, and borrows the dial's walk and stroke through the core.
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, realpathSync, statSync, writeFileSync, type BigIntStats } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative } from 'node:path'
import { readFormerCodexHomes } from '../accounts/store.js'
import { env } from '../config/env.js'
import { hooks as claudeHooks } from '../engines/claude/hookContract.js'
import { cursorDataDir } from '../engines/cursor/contract.js'
import type { PersonDialog } from '../engines/facets/screen.js'
import { TERMINAL_ENGINE } from '../engines/types.js'
import { nativeFileKey } from '../engines/kit/nativePaths.js'
import { newestWrite } from '../engines/kit/runningSubagents.js'
import { DEVICES_FALLBACKS, DEVICES_REQUESTS, type AgentView, type CoreApi, type CorePorts, type DeviceHookPort, type DevicesPort, type RouteAnswer, type SendResult, type ServiceRequests, type WindowFocus } from '../core/api.js'
import { CableFleet, testDialDiscovery, type CableFleetOptions } from '../cable/cableFleet.js'
import { ChiefDesk } from '../cable/chiefPro.js'
import { createChiefLine, type ChiefLineDeps } from '../cable/chiefLine.js'
import { OpenQuestions } from '../cable/chiefQuestion.js'
import { LEVEL_MAX } from '../cable/chiefVolume.js'
import { CHIEF_HELD_FILE, ChiefHeld, endOf } from '../cable/chiefHeld.js'
import { CHIEF_VOICE_FOLDER, KeptVoice } from '../cable/chiefKept.js'
import { CHIEF_FACE_FILE, chiefFace } from '../cable/chiefFace.js'
import { CHIEF_NOTES_FILE, chiefNotes } from '../cable/chiefNotes.js'
import { VoiceWatch } from '../cable/chiefVoice.js'
import { unreachedInApp } from '../chief/blocked.js'
import { chiefFolder } from '../chief/folder.js'
import { STANDBY } from '../chief/standby.js'
import { createChiefSend, knowsNothing, REASONS } from '../cable/chiefSend.js'
import { stopTurn } from '../cable/chiefStop.js'
import { ChiefWaits, seenWith } from '../cable/chiefWaits.js'
import { createChiefWords } from '../cable/chiefWords.js'
import type { ChiefAnswers } from '../cable/chiefAnswer.js'
import { createChiefSharing } from './devicesChief.js'
import { openDaemon, whereFor } from '../agentClient/daemon.js'
import { createDisplayWake } from '../cable/displayWake.js'
import type { VoiceAccess } from '../chief/types.js'
import { createEye } from '../cable/eye/eye.js'
import { isLocalOnly } from '../lib/cardUpdate.js'
import { TurnStats, type TurnStatsFields } from '../cable/turnStats.js'
import { cableEventFor, cableStepFor, cableQuestionCloseFor, cableQuestionFor, DaemonCableHost, type CableHostWiring } from '../cable/cableHost.js'
import { coreWords, dialCommandCard } from '../cable/dialCommand.js'
import { CableSession, NOTICE_KEY, SHOWN_ONLY_PREFIX, type DialStatus, type FollowCause, type SendOutcome } from '../cable/cableSession.js'
import { declines } from '../engines/kit/questionPane.js'
import { AccountUsageFile } from '../cable/accountUsage.js'
import { createDialUsage, waitingAgent, waitingOutcome, type DialAgent, type DialUsage } from '../cable/dialUsage.js'
import { dialogLine } from '../cable/dialogLines.js'
import { RINGS_KEPT, createRingCounts, failedKindOf, ringRemote, type OutsideRing, type RingCounts } from '../cable/ringCounts.js'
import { localOffsetMin } from '../cable/dialClock.js'
import { DialUsageFile } from '../cable/dialUsageFile.js'
import type { HostAdapter, Pane } from '../cable/hosts/adapter.js'
import { chatGptPlaces, claudeStoreRoots } from '../cable/hosts/appPlaces.js'
import { AppWake } from '../cable/hosts/appWake.js'
import { createClaudeAppAdapter } from '../cable/hosts/claudeApp.js'
import { ClaudeAppSource, type ClaudeAppSourceDeps } from '../cable/hosts/claudeAppSource.js'
import { ClaudeAppStore } from '../cable/hosts/claudeAppStore.js'
import { MANAGED_SETTINGS, readFullscreen } from '../cable/hosts/claudeRenderer.js'
import { cmuxClientDeps, cmuxPaneKey, cmuxStoreDir, cmuxStores, createCmuxClient, type CmuxClient } from '../cable/hosts/cmuxCli.js'
import { createCmuxAppAdapter } from '../cable/hosts/cmuxApp.js'
import { CMUX_EVENTS, cmuxLogFiles, createCmuxFocus, type CmuxFront, type CmuxLogFiles } from '../cable/hosts/cmuxFocus.js'
import { CmuxSource } from '../cable/hosts/cmuxSource.js'
import { createCtermAppAdapter, ctermConversation } from '../cable/hosts/ctermApp.js'
import { CtermSleepingSource } from '../cable/hosts/ctermSleeping.js'
import { createCursorFolderAdapter, isFolder } from '../cable/hosts/cursorFolder.js'
import { dialogFound, DialogLook, type DialogLookDeps, type HerdrCandidate } from '../cable/hosts/dialogLook.js'
import { watchNearest } from '../cable/hosts/folderWatch.js'
import { FOCUS_FAILS_MAX, startFocusPoll, type FocusPoll } from '../cable/hosts/focusPoll.js'
import { createCodexAppAdapter } from '../cable/hosts/codexApp.js'
import { CodexAppSource, type CodexAppSourceDeps } from '../cable/hosts/codexAppSource.js'
import { CodexAppThreads } from '../cable/hosts/codexAppThreads.js'
import { agentPlace, agentPlaceName, APP_BUNDLES, APP_IDS, UNKNOWN_APP } from '../cable/hosts/hostDetect.js'
import { APP_PACKAGE, codexQueueDeps, createCodexQueue, type CodexQueueDeps } from '../cable/hosts/codexQueue.js'
import { servedLookup } from '../cable/hosts/codexServed.js'
import { createHcClient, hcClientDeps, hcSocketPath, type HcClient } from '../cable/hosts/hcClient.js'
import { HcSource } from '../cable/hosts/hcSource.js'
import { createHerdrAdapter, herdrPaneParts } from '../cable/hosts/herdr.js'
import { createHerdrAppAdapter } from '../cable/hosts/herdrApp.js'
import { createHerdrClient, herdrClientDeps, herdrMarkerServer, herdrPaneKey, herdrShellOf, type HerdrClient } from '../cable/hosts/herdrClient.js'
import { createHerdrNested, createHerdrOuter, procSockets, ttyAtime, type HerdrWindowsDeps } from '../cable/hosts/herdrOuter.js'
import { HerdrSource } from '../cable/hosts/herdrSource.js'
import { KEPT_PLACES_FILE, KeptPlacesFile, type Starts } from '../cable/hosts/keptPlaces.js'
import { createKittyAdapter, createKittyTabAdapter, kittyFinder } from '../cable/hosts/kitty.js'
import { Inbox } from '../cable/hosts/inbox.js'
import { LAST_ANSWER_DEADLINE_MS, LAST_ANSWER_MAX_BYTES, readCodexFailure, readLastAnswer, readTurnOpen, TURN_OPEN_MAX_BYTES, type AnswerEngine } from '../cable/hosts/lastAnswer.js'
import { deriveAnswerCard } from '../lib/deviceRecap.js'
import { systemLinuxRaise, type LinuxRaise } from '../cable/hosts/linuxRaise.js'
import { createWindowsRaise, harnessDesktopLauncher, type WindowsRaise } from '../cable/hosts/windowsRaise.js'
import { askedLine, CONTINUE_MAX_MS, CONTINUE_QUIET_MS, countWord, hostDisplayName, observedAgentId, ObservedSource, type ObservedActions, type ObservedDeps, type PromptSource } from '../cable/hosts/observed.js'
import { observedPlaces } from '../cable/hosts/observedPlaces.js'
import { createOpenActions } from '../cable/hosts/open.js'
import { createOpencodeClient, opencodeClientDeps, opencodeMessageId, type OpencodeClient } from '../cable/hosts/opencodeClient.js'
import { OpencodeSource } from '../cable/hosts/opencodeSource.js'
import { createOrcaAdapter, createOrcaReads, orcaDeps, orcaHandle, type OrcaFocusWatch, type OrcaReadDeps, type OrcaReads, type OrcaTerminal } from '../cable/hosts/orca.js'
import { createOrcaChatAdapter, ORCA_CHAT_ADAPTER } from '../cable/hosts/orcaChat.js'
import { ORCA_CHAT_TIMEOUT_MS, OrcaChatSource } from '../cable/hosts/orcaChatSource.js'
import { firstOuter, type NestedLookup } from '../cable/hosts/outer.js'
import type { OutsideList } from '../cable/hosts/outsideList.js'
import type { Recent } from '../cable/hosts/recent.js'
import { readRecord } from '../cable/hosts/record.js'
import { HostRegistry, type HostEntry } from '../cable/hosts/registry.js'
import { codexStarted, scanViews } from '../cable/hosts/scanView.js'
import { type Exec, appRoots, learnApps, readBundleId, readMadeBy, readProcessNames, readPtyOwner, readTtyName, readWindowsProcesses, readWindowsPtyOwner, scanLearnsApps } from '../cable/hosts/scannedApp.js'
import { type DialogHost, SCREEN_BOUNDS } from '../cable/hosts/screenRead.js'
import { createScrollLines } from '../cable/hosts/scrollLines.js'
import { pagesOf } from '../cable/hosts/select.js'
import { clientTtyForm, createTabsAdapter, isTabApp, readTabTty, runPs, type Tab, type TabApp, type TabTty } from '../cable/hosts/tabs.js'
import { readTabProcess, readTtyReaders, tabsTyping, type TabProcess } from '../cable/hosts/tabsType.js'
import { createTmuxAdapter, createTmuxNested, createTmuxOuter, tmuxPaneParts } from '../cable/hosts/tmux.js'
import type { HostAgent, HostAgentState, HostSource, PaneTell } from '../cable/hosts/types.js'
import { watchSocket } from '../cable/hosts/unixSocket.js'
import { clientPid, createVscodeAdapter, createVscodeClientAdapter, termPid } from '../cable/hosts/vscode.js'
import { readForeground, readProcessParents, vscodeStreams, type VscodeTerminal, type VscodeTerminalsDeps } from '../cable/hosts/vscodeTerminals.js'
import { createWeztermAdapter, createWeztermTabAdapter } from '../cable/hosts/wezterm.js'
import { createRexAdapter, createRexReads, rexBlocksRunning, rexFinder, rexPaneIds, rexPaneParts, type RexReads } from '../cable/hosts/rex.js'
import { createZellijAdapter, createZellijOuter, zellijFinder } from '../cable/hosts/zellij.js'
import { createEngineTally } from '../cable/engineTally.js'
import { createVscodeExtensionSetup } from '../cable/vscodeExtensionSetup.js'
import { noticeSummary } from '../cable/dialText.js'
import { dialogRowId, Needs, questionRowId, QUOTA_ROW_ID, QUOTA_TURN_MS, STOPPED_LINE, STOPPED_ROW_ID, type ChoicePick, type MenuPick, type NeedRow } from '../cable/needs.js'
import { NEEDS_FILE, NeedsFile } from '../cable/needsFile.js'
import { DIAL_RANG_FILE, DialRangFile } from '../cable/dialRangFile.js'
import { VOICE_OPEN_FILE, VoiceOpenFile } from '../lib/voiceOpen.js'
import { paneAgent, PaneDelivery, type WordsFate } from '../cable/paneDelivery.js'
import { NoticeFile, NOTICES_FILE } from '../cable/noticeFile.js'
import { NoticeReminder, type RemindNo } from '../cable/noticeReminder.js'
import { clarifies, NOTICE_RULES } from '../cable/noticeRules.js'
import { listedAgent, noticeAnswered, noticeKeys, Notices, NOTICES_PENDING_MAX, type NeedCard, type NoticeCaller, type NoticeOffer, type NoticeOutcome, type PinAnswer, type ReplyPin } from '../cable/notices.js'
import { quotaLine, quotaStop, timesSaid, type QuotaStop } from '../cable/quotaStop.js'
import { limitMenu, menuCard, type LimitMenu, type MenuKey } from '../cable/limitMenu.js'
import type { ReviewQuestion } from '../cable/questionInbox.js'
import { ReplySends } from '../cable/replySends.js'
import { parseNoticeAnswerOutcome, ROW_CARD_ID, type NoticePostCard, type RowKind } from '../cable/noticeFrames.js'
import { NOTICE_POST_WAIT_MS, NoticePosts, rowKindOf, RowsOut, type DialHostsDeps } from '../cable/noticePosts.js'
import { NoticeSyncs } from '../cable/noticeSyncs.js'
import { REMOTE_ROW_ID, RemoteNotices, type RemoteCard, type RemoteChange, type RemoteRow, type RemoteRowChange } from '../cable/remoteNotices.js'
import { NOTIFY_MODE_FILE, NotifyModeStore, type NotifyMode } from '../cable/notifyMode.js'
import { PetStore } from '../cable/pets/store.js'
import { DialLog } from '../cable/dialLog.js'
import { DialVerdicts, greetedAsDial } from '../cable/dialPortVerdicts.js'
import { createDialSetup } from '../cable/dialSetup.js'
import { temporaryRoots } from '../cable/codexTemporaryHome.js'
import { carriedClaudePlugin, claudeFound, type ClaudePluginSource, type ClaudeRun } from '../devices/claudePlugin.js'
import { codexFound } from '../devices/codexPlugin.js'
import { codexTurnAges } from '../devices/codexRunning.js'
import { claudePluginState, installedSkills } from '../devices/dialSkill.js'
import { DIAL_SETUP_COUNTS, readOrcaConnected, readRemoved, readSetup, SETUP_COUNTS } from '../devices/dialSkillFiles.js'
import { createMuseConsoleAdapter, helperFeatures, runHelper } from '../cable/hosts/museConsole.js'
import { museLog, museOver, museRecord, museStands, MuseTold, openMuse, watchMuse, watchMuseStarts } from '../cable/hosts/museOpen.js'
import { createMuseHookSetup } from '../devices/museHooks.js'
import { createOrcaHomesCache, orcaBinary, orcaHomesDeps, readOrcaHomes, type OrcaHomesCache } from '../devices/orcaHomes.js'
import { orcaPluginRun, type OrcaPluginRun } from '../devices/orcaPlugin.js'
import { createOrcaPluginSetup, orcaPluginParts } from '../cable/orcaPluginSetup.js'
import { harnessPath } from '../config/harnessHome.js'
import { accountHome } from '../lib/accountHome.js'
import { cursorFolderCli, editorCli, vscodeExtensionDeps, type VscodeExtensionDeps } from '../devices/vscodeExtension.js'
import { WindowForm } from '../cable/windowForm.js'
import { createWindowRouter } from '../cable/windowRoute.js'
import { WindowSelection } from '../cable/windowSelection.js'
import { WindowVisit } from '../cable/windowVisit.js'
import { MachineListCache } from '../device/machineList.js'
import { SYSTEM_BOOT_SOURCES } from '../lib/bootId.js'
import { accountDialHosts, linkedIn, linkedMachines, type AccountMachine } from '../lib/accountDial.js'
import { MachinePeerStore } from '../lib/e2ee/machinePeers.js'
import { readLinkedPaths } from '../lib/claudeHomes.js'
import { readLinkedCodexHomes } from '../lib/codexHomes.js'
import { trustedCodexHomes } from '../lib/codexProfiles.js'
import type { NoticeAsk, NoticeCard, NoticeKind } from '../lib/dialNotice.js'
import type { ReminderCard } from '../lib/dialReminder.js'
import { ACCOUNT_USAGE_CHOICE_FILE, ACCOUNT_USAGE_FILE, DIAL_USAGE_FILE, type DialNoNudge, type DialRingFailedSource, type DialStoppedWhere } from '../lib/dialUsageContract.js'
import { savedDaemonPort } from '../lib/daemonRecord.js'
import { claudeProjectsRoots, codexHomeRoots, movedEngineHomes } from '../lib/engineHomes.js'
import { harnessDevicesRequest } from '../lib/harnessDevices.js'
import { codeOrLength, errorKind } from '../lib/log.js'
import { pidAlive } from '../lib/processProof.js'
import { maskSecrets } from '../lib/secretMask.js'
import { ptyHostBinary } from '../lib/ptyHost/launch.js'
import { OpenSessions, SessionRows } from '../lib/sessionSearch/external.js'
import { externalPaths, externalProviders } from '../lib/sessionSearch/externals/index.js'
import { engineName } from '../lib/agentNames.js'
import { engineFiles, fileStamp, listProcesses, processAlive, processTtys, processView } from '../lib/sessionSearch/externals/support.js'
import type { RunningProcess } from '../lib/sessionSearch/externals/types.js'
import { setVoiceRouterDeviceConnected, setVoiceRouterSessions, shutdownVoiceRouter } from '../lib/voiceRouter.js'
import { storePackageFolder, storePackageLook } from '../lib/windows/storePackage.js'
import { createTally, createTierDecider, type Tier, type TierDecision, type TierInput } from '../lib/notifyTier.js'
import type { UnreadNotification } from '../lib/notificationRead.js'
import { tmuxFinder } from '../lib/binaryFinder.js'
import { isLocalDevBuild } from '../lib/selfUpdate.js'
import { VERSION } from '../version.js'
import { createPartGuard } from './devicesGuard.js'
import { DeviceLimits, type DeviceLimitsDeps } from './devicesLimits.js'
import { attachHandler, chiefHandlers, chiefStream, dialStream, frontHandler, noticeDoneHandler, noticeHandler, noticeListHandler, notifyHandler, nudgeHandler, orcaFrontHandler, quotaHandler, tabHandler, tabsStream, threadHandler, limitsHandler, lockHandler, unlockHandler, type DevicesListener, type ListenerHandler, type ListenerStreamHandler, type NoticeReply, type NoticeWho, type NudgeAnswer, type NudgeAsk } from './devicesListener.js'
import { answerNotice, answerRow, deviceNoticeRequests, laneAsks, postAgent, postCard, type RowPresses } from './devicesNotices.js'
import { FLEET_FALLBACKS, FLEET_UNAVAILABLE, startFleet, type Fleet } from './fleet.js'
import { TURN_NO_ROUTE, TURN_UNANSWERED } from './fleetRouter.js'

export { DEVICES_REQUESTS }

/** What the devices need that is not the core's to give. */
export interface DevicesDeps {
  /** Where each dial keeps its log, one file a day (cable/dialLog.ts). */
  logsDir: string
  /** Where custom pets are kept; `<HARNESS_DEVICES_DIR>/pets` when unset. */
  petsDir?: string
  /** The dials to look at, by serial number (`HARNESS_DIAL_SERIALS`); every one when empty. */
  dialSerials?: string[]
  /** The end-to-end suite's dial, a pseudo-terminal (`HARNESSD_TEST_DIAL_PORT`). */
  testDialPort?: string
  /** Leave the serial ports alone altogether (`CABLE_DISABLE`). */
  cableDisabled?: boolean
  /** `HARNESSD_TEST_FAULTS`: parts to fail, for the end-to-end suite. */
  faults?: ReadonlySet<string>
  log?: (line: string) => void
  /** How loudly a finished turn tells the devices. Defaults to the fixed rules (lib/notifyTier.ts). */
  decideTier?: (input: TierInput) => Promise<TierDecision>
  /** A monotonic clock in ms (default `performance.now`), for the reply throttle: a wall-clock step must not stall or burst it. */
  now?: () => number
  /** How the voice router's worker is stopped when the process exits: an engine process of its own. */
  onExit?: (run: () => void) => void
  /** Read this computer's agents again before a list is built from them: in their own process the devices
   *  keep a copy, asked of the core as the dial's tick or ⌘K needs it (services/devicesProcess.ts). */
  refresh?: () => Promise<void>
  /** Whether a view of the core's agents has landed in that copy: before one it is empty, which is not the core saying
   *  Harness runs no Claude agent. Absent inside the core's process, whose agents are its own and always known. */
  agentsRead?: () => boolean
  /** Called with a function this part runs whenever its link to the core drops: the calls that core held have failed. */
  onCoreGone?: (run: () => void) => void
  /** Called with what this part runs as the core's first view lands. Absent inside the core's process, as `agentsRead`. */
  onFirstView?: (run: () => void) => void
  /** Called with a function this part runs each time its link to the core connects, the first time too. Absent inside the
   *  core's process, which is always connected. */
  onCoreConnected?: (run: () => void) => void
  /** An agent's conversation token totals, read fresh (not the 15 s cache); null when unknown or remote.
   *  Defaults to the core's `usageFresh`. */
  readUsage?: (agentId: string) => Promise<{ input?: number; cached?: number; output?: number } | null>
  /** For this service's tests: the dial's session, and how dials are found and opened. */
  Session?: ConstructorParameters<typeof CableFleet>[0]
  cable?: Partial<CableFleetOptions>
  /** For this service's tests: how `orca`, and the commands a tap runs to open an app (cable/hosts/open.ts), are found and
   *  run, how Orca's focus watch is spawned, and how the binary is stat'd for the probe's cache (cable/hosts/orca.ts). */
  orca?: OrcaReadDeps
  /** For this service's tests: Orca's focus and order reads (cable/hosts/orca.ts); built on `orca` when unset. */
  orcaReads?: OrcaReads
  /** For this service's tests: Rex's layout and focus reads (cable/hosts/rex.ts); built on the found `rex` when unset. */
  rexReads?: RexReads
  /** For this service's tests: where `rex` is (cable/hosts/rex.ts rexFinder, this computer's when unset). */
  rex?: ReturnType<typeof rexFinder>
  /** For this service's tests: how `codex` is found and run, what it runs under, and the read of the login shell that
   *  both take (cable/hosts/codexQueue.ts). */
  codex?: Omit<CodexQueueDeps, 'cwd'>
  /** For this service's tests: herdr's socket (cable/hosts/herdrClient.ts). */
  herdr?: HerdrClient
  /** For this service's tests: Herdr Core's socket (cable/hosts/hcClient.ts). */
  hc?: HcClient
  /** For this service's tests: cmux's own command line (cable/hosts/cmuxCli.ts). */
  cmux?: CmuxClient
  /** For this service's tests: cmux's event log by descriptor (cable/hosts/cmuxFocus.ts); the file, read-only, by default. */
  cmuxEvents?: CmuxLogFiles
  /** For this service's tests: opencode's service (cable/hosts/opencodeClient.ts). */
  opencode?: OpencodeClient
  /** For this service's tests: the reader of the Claude app's store (cable/hosts/claudeAppStore.ts). */
  claudeAppStore?: ClaudeAppSourceDeps['store']
  /** For this service's tests: the reader of the ChatGPT app's threads (cable/hosts/codexAppThreads.ts). */
  codexAppThreads?: CodexAppSourceDeps['threads']
  /** For this service's tests: the watch on the Claude app's store, the ChatGPT app's Codex home and CTerm's folder;
   *  `watchNearest` (cable/hosts/folderWatch.ts) by default. */
  watchStore?: (folders: readonly string[], changed: (file?: string) => void) => () => void
  /** For this service's tests: Chief's process, its voice, and the line to another computer (chief/host.ts, chief/model.ts,
   *  agentClient/daemon.ts by default). [listens] lets a test turn the outside list on and off directly. */
  chief?: { start(log: (line: string) => void, alone?: boolean): { stop(): void; mode?(alone: boolean): void }; voice(): Promise<VoiceAccess | null>; standby?: readonly string[]; line?: ChiefLineDeps['open']
    listens?(turned: (isOn: boolean) => Promise<void>): void }
  /** For this service's tests: the transcriber of a dial's speech, handed to the dial's host in place of the backend's. */
  transcribe?: CableHostWiring['transcribe']
  /** For this service's tests: an app bundle's id from its Info.plist; `readBundleId` (cable/hosts/scannedApp.ts) by
   *  default. */
  bundleId?: (app: string) => Promise<string | undefined>
  /** For this service's tests: the folder of a Store package on Windows; `storePackageFolder`
   *  (lib/windows/storePackage.ts) by default. */
  storePackageFolder?: (name: string) => Promise<string | null>
  /** Opens the devices' own listener with these handlers (services/devicesListener.ts). Given by the devices process,
   *  and on Windows inside the core's too, where every service runs, until Windows services run in their own process
   *  (services/inline.ts). Elsewhere inside the core's process (`HARNESSD_SERVICES=none`, Harness OS) there is none, so
   *  the core's process opens no socket for the devices, and the dial follows no app in front there. */
  listen?: (handlers: Readonly<Record<string, ListenerHandler | ListenerStreamHandler>>, log: (line: string) => void) => Promise<DevicesListener | null>
  /** Asks the accounts service (services/devicesLimits.ts `askAccounts`), for the agents at their account's limit. Given by
   *  whoever gives `listen`; with none no such agent has a row of its own. */
  accounts?: DeviceLimitsDeps['ask']
  /** For this service's tests: how an agent's tty and its process's start are read; `ps` by default
   *  (cable/hosts/tabs.ts). */
  tty?: (pid: number) => Promise<TabTty | undefined>
  /** For this service's tests: how a tab's process is read before the dial's words go to it, its tty, groups and start;
   *  `ps` by default (cable/hosts/tabsType.ts readTabProcess). */
  tabProcess?: (pid: number) => Promise<TabProcess | undefined>
  /** For this service's tests: the processes reading a tab's tty as their stdin; `lsof` by default
   *  (cable/hosts/tabsType.ts readTtyReaders). */
  ttyReaders?: (tty: string) => Promise<readonly number[] | undefined>
  /** For this service's tests: the process table VS Code's terminals are matched by; `ps` by default
   *  (cable/hosts/vscodeTerminals.ts). */
  processParents?: VscodeTerminalsDeps['processes']
  /** For this service's tests: whether a Claude Code session's settings draw it fullscreen; its settings files by default
   *  (cable/hosts/claudeRenderer.ts readFullscreen). */
  claudeFullscreen?: VscodeTerminalsDeps['fullscreen']
  /** For this service's tests: Claude Code's managed settings file, which outranks a session's own; this platform's by
   *  default (cable/hosts/claudeRenderer.ts MANAGED_SETTINGS). */
  claudeManagedSettings?: string
  /** For this service's tests: how an agent's process group and its VS Code terminal's foreground group, through that
   *  terminal's shell, are read; `ps` by default (cable/hosts/vscodeTerminals.ts readForeground). */
  processGroups?: VscodeTerminalsDeps['foreground']
  /** For this service's tests: how Claude Code is found for a Claude Code home; the daemon's own lookup by default
   *  (devices/claudePlugin.ts claudeFound). */
  claude?: (home: string, shell: boolean) => Promise<ClaudeRun | null>
  /** For this service's tests: how Codex is found for a Codex home; the daemon's own lookup by default
   *  (devices/codexPlugin.ts codexFound). */
  codexFound?: (home: string, shell: boolean) => Promise<ClaudeRun | null>
  /** For this service's tests: Claude Code's marketplace folder and what cli.js carries for it;
   *  `harnessPath('claude-marketplace', accountHome())` and this build's when unset (devices/claudePlugin.ts). */
  claudePlugin?: ClaudePluginSource
  /** For this service's tests: Orca's account homes (devices/orcaHomes.ts); read with this computer's `orca` when unset. */
  orcaHomes?: OrcaHomesCache
  /** For this service's tests: how VS Code and Harness's extension in it are found and `code` is run; the real ones by
   *  default (devices/vscodeExtension.ts). */
  vscodeExtension?: VscodeExtensionDeps
  /** For this service's tests: how Cursor and Harness's extension in it are found and `cursor` is run; the real ones by
   *  default. */
  cursorExtension?: VscodeExtensionDeps
  /** For this service's tests: Orca's CLI, the plugin's files and its folder; this computer's `orca` and
   *  `harnessPath('orca-plugin', accountHome())` when unset (devices/orcaPlugin.ts). */
  orcaPlugin?: OrcaPluginRun & { folder: string }
  /** For this service's tests: how a tap brings an agent's window forward on Linux; this login's desktop when unset
   *  (cable/hosts/linuxRaise.ts systemLinuxRaise). */
  raise?: LinuxRaise
  /** For this service's tests: how a tap brings an app forward on Windows; `harness-pty`'s raise when unset
   *  (cable/hosts/windowsRaise.ts). */
  windowsRaise?: WindowsRaise
  /** For this service's tests: the machines pinned here (lib/e2ee/machinePeers.ts); this computer's when unset. */
  peers?: Pick<MachinePeerStore, 'get'>
  /** For this service's tests: what the dialog look reads (cable/hosts/dialogLook.ts), the open scan's process list, a
   *  process's terminal, the hosts' panes and screens, and herdr's; this computer's when unset. */
  dialogs?: Partial<Pick<DialogLookDeps, 'processes' | 'tty' | 'hosts' | 'herdrRead'>>
}

/** ⌘K's answer while the fleet is not running: it never started, so there is no list to weigh. */
const NO_AGENT_LIST = 'no agent list yet'
/** The sentences ⌘K's send is refused with here, all fixed: its log line says one as it is, anything else by its length. */
const SEND_REFUSALS: ReadonlySet<string> = new Set([NO_AGENT_LIST, FLEET_UNAVAILABLE, TURN_UNANSWERED, TURN_NO_ROUTE])
const unrouted = (reason: string): RouteAnswer => ({ agentId: '', machineId: '', name: '', confidence: 0, reason, candidates: [], weighed: 0, machines: 0, via: '' })
const sid = (id: string): string => id.slice(0, 8)
/** A card for the dial, and the machine it came from when another machine sent it (services/fleet.ts). [quota]: the line
 *  of the quota stop its turn ended on (#5343): its agent's Needs you row stands for it on a dial that says `needs`, and one
 *  whose firmware is older is told the failed turn in those words. [from]: an outside agent's failure, its source and
 *  whether the person was with it, for the ring counts (failedRing). */
type DialEvent = NonNullable<ReturnType<typeof cableEventFor>> & { machineId?: string; undelivered?: true; quota?: string; from?: OutsideRing }
/** What a dial made of a local follow, by its cause, or the settle's that asked it as an attach: the outcome only, never
 *  the app or the agent. Only a thread report says the agent was already shown: each report gets one outcome line, which
 *  the ChatGPT app's eval (X4) waits on; any other cause repeats as a stuck engine repeats its event, and would flood the
 *  log. */
const FOLLOWED: Record<FollowCause | 'settle', { moved: string; 'no-tile': string; shown?: string }> = {
  prompt: { moved: '[device] prompt · moved', 'no-tile': '[device] prompt · skipped · no tile' },
  attach: { moved: '[device] attach · moved', 'no-tile': '[device] attach · skipped · no tile' },
  settle: { moved: '[device] settle · moved', 'no-tile': '[device] settle · skipped · no tile' },
  tab: { moved: '[device] tab · moved', 'no-tile': '[device] tab · skipped · no tile' },
  focus: { moved: '[device] focus · moved', 'no-tile': '[device] focus · skipped · no tile' },
  thread: { moved: '[device] thread · moved', 'no-tile': '[device] thread · skipped · no tile', shown: '[device] thread · skipped · shown' },
  vscode: { moved: '[device] vscode · moved', 'no-tile': '[device] vscode · skipped · no tile' },
  pane: { moved: '[device] pane · moved', 'no-tile': '[device] pane · skipped · no tile' },
}
/** A tab app reports back each tab the dial selects, and Orca each pane it switches to: a report within this long of the
 *  dial's move there is that move's echo. Every move of that long is kept, as a fast swipe's late report for a place it
 *  passed must not pull the dial back, and at most ECHO_KEPT of them. */
const TAB_ECHO_MS = 2_000
const ECHO_KEPT = 8
/** How Orca's plugin names a worktree that has an identity (docs/plans/2026-11-23-dial-orca-chats-design.md, decided 5):
 *  its key follows, which Orca's worktree list maps to the worktree's id (orcaChatSource.ts worktreeFor). */
const ORCA_IDENTITY = 'identity:'
/** A turn's start or end in an Orca terminal reads Orca's tabs again for their titles when the last read was asked at
 *  least this long ago: a bound on Orca's CLI runs for a busy fleet. */
const ORCA_TITLES_MS = 30_000
/** So long another computer has to say whether words of Chief's wait there. */
const CHIEF_WAITS_MS = 10_000
/** A new agent in an Orca terminal reads Orca's tabs once more this long after it came, in one read with the agents that
 *  come while it waits: Claude Code titles its tab only once it has the prompt, and the read its coming asked held back
 *  its first turn's, so a Pro showed an agent working its first, minutes-long turn as "Claude Code" (2026-12-07, Diego's
 *  photo). The dial eval bounds Orca's reads by it. */
export const ORCA_CAME_MS = 10_000
/** How long the count of where an agent is waits for the lookups of where it runs (tens of ms each): past it, it counts where it
 *  is by then. */
const PLACE_COUNT_MS = 5_000

// The agents outside a pane: how often their processes are checked, the turns no hook moves are looked at, and, while a dial
// is there for their rows (rowsDial), the open sessions are scanned
// (docs/specs/2026-11-13-device-without-the-app.md, "ObservedSource").
const OBSERVED_TICK_MS = 30_000
const TURN_CHECK_MS = 3_000
const OPEN_SCAN_MS = 60_000
/** Under the round dial's 25 s fuse (firmware ui_prune_stale_busy): it forgets a turn it hears nothing of for that long,
 *  and only `turn.started` renews it. An agent outside a pane sends no step to renew it with. */
const REMIND_MS = 20_000
/** The observed source drops an ended session 10 s after its end, by the wall clock (observed.ts); looked at a beat later,
 *  as a timer can fire a little before the wall clock says it is due. */
const ENDED_MS = 10_500
/** A look at the processes this long after a Claude Code's held poll lost its client or a session ended, once the dying
 *  process has left the process table. */
const GONE_MS = 1_000
/** How long the cable waits for the devices' listener to open: it opens in a few milliseconds. */
const LISTENER_WAIT_MS = 1_000
/** How long a notice of a session the devices do not know waits for the core's view to name its agent: a local round
 *  trip, within the time a notice has to answer (devicesListener.ts NOTICE_ANSWER_MS). */
const NOTICE_VIEW_WAIT_MS = 1_000
/** How long after the dial's own continue link to a Claude app session an attach is that link's echo: the app attaches
 *  the session it shows within about a second. Also how long any move of the dial sets the Claude app's settle aside. */
const ATTACH_ECHO_MS = 2_000
/** How many agents whose last turn failed are remembered for Needs you's list: a bound on what a busy fleet leaves. */
const FAILED_KEPT = 64
/** herdr's panes with no session whose shell is asked or known at once (placeInHerdr): a bound on what one herdr costs. */
const HERDR_SHELLS_MAX = 16
/** The person is with an outside agent whose own prompt came at most this long ago: read for its ordinary turn end
 *  (rule:present) and for whether a ring's clear was the person's (the ring counts), never to quiet a need (Ken,
 *  2026-12-15, #5489). */
const PRESENT_MS = 120_000
/** The longest a turn's start is taken to trail its failure (failedAhead). The core tells the failure as it reads it and
 *  the recaps in the edge process that turn's start: a round trip between two processes of one computer, milliseconds but
 *  under load, and another computer's two cards come by one ordered way. Longer, it would take the next turn's start. */
const LATE_START_MS = 5_000
/** The outside agents whose person's last prompt is kept: a bound on the ids hooks name, as a session a Harness agent
 *  holds is on no outside row and never goes as it leaves. */
const PROMPTED_MAX = 64
/** Another computer's agents whose open question is one they queued while they work (#5520): a bound on what a fleet
 *  leaves, as no far agent's going is told here. One that goes has its next queued question rung once more. */
const FAR_QUEUED_MAX = 64
/** A dial host that took one of this computer's cards this recently still hears its notices, though the list says no
 *  dial there now (#5597): the second look and the reminder read it so. */
const NOTICE_REACH_MS = 60_000

/** Whether [path] is a file: false when nothing is there, it is a folder, or on any error. */
function isFile(path: string): boolean {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** The socket at [path], for kitty's: null when none is there, it is no socket, or on any error. */
function socketStat(path: string): BigIntStats | null {
  try {
    const stat = statSync(path, { bigint: true })
    return stat.isSocket() ? stat : null
  } catch {
    return null
  }
}

/** The uid owning the socket at [path]. */
function socketOwner(path: string): number | null {
  const stat = socketStat(path)
  return stat === null ? null : Number(stat.uid)
}

/** The identity of the socket at [path] (`<dev>:<ino>`): a kitty started again there listens on a new one. */
function socketId(path: string): string | null {
  const stat = socketStat(path)
  return stat === null ? null : nativeFileKey(stat)
}

/** Orca's account homes on this computer, read with its own `orca` (devices/orcaHomes.ts). */
function orcaHomesCache(now: () => number, log: (line: string) => void): OrcaHomesCache {
  const system = orcaHomesDeps()
  return createOrcaHomesCache({ read: () => readOrcaHomes(system), now, log })
}

/** What the open scan reads this computer's sessions with: ⌘P's readers (services/externalSessions.ts) in the daemon's own
 *  homes and Orca's account homes, and one `OpenSessions`. */
interface OpenScan {
  places: ReturnType<typeof observedPlaces>
  providers: ReturnType<typeof externalProviders>
  open: OpenSessions
}

/** The scan, which tells [listed] each process list one of its looks reads: the dialog look takes its candidates from it,
 *  so it runs no `ps` listing of its own (#5624). */
function openScan(
  orcaHomes: Pick<OrcaHomesCache, 'get'>, log: (line: string) => void, listed: (list: Promise<readonly RunningProcess[]>) => void,
  museTold: MuseTold,
): OpenScan {
  // Worked out at each read: a home the person moved is adopted while the daemon runs, and Orca's follow its last read.
  const places = observedPlaces({
    claudeRoots: () => claudeProjectsRoots(env.CLAUDE_PROJECTS_DIR),
    codexRoots: () => codexHomeRoots(env.CODEX_HOME),
    orca: () => orcaHomes.get(),
  })
  // Muse Code's by the records it keeps of its open sessions, one not typed into yet among them, and by its hooks
  // (museOpen.ts).
  const providers = externalProviders(undefined, places).map((provider) => provider.engine === 'muse'
    ? openMuse({ home: () => env.MUSE_HOME, told: museTold }) : provider)
  const looks = scanViews({
    view: () => processView(undefined, processAlive, listProcesses), ttys: processTtys,
    ownership: engineFiles(process.platform), platform: process.platform,
    started: codexStarted(places.codex),
  }, listed)
  return { places, providers, open: new OpenSessions({ providers, log, ...looks }) }
}

/** This computer's agents outside a pane, read with the open scan's readers, and how the dial's voice and tap reach
 *  them. */
function observedSource(
  dataDir: string, platform: NodeJS.Platform, log: (line: string) => void, orcaHomes: Pick<OrcaHomesCache, 'get'>,
  { places, providers, open }: OpenScan,
  actions?: ObservedActions, tty?: ObservedDeps['tty'], scanned?: ObservedDeps['scanned'], herdrTerminal?: ObservedDeps['herdrTerminal'],
  outer?: ObservedDeps['outer'], ptyOwnerOf?: ObservedDeps['ptyOwner'], nesting: Pick<ObservedDeps, 'table' | 'madeBy' | 'nested'> = {},
  stops: Pick<ObservedDeps, 'stopped' | 'stopClosed'> = {}, keeping: Pick<ObservedDeps, 'kept' | 'starts' | 'museTold'> = {},
): ObservedSource {
  // Each engine's own folders, which its transcripts are read in.
  const answerRoots: Record<AnswerEngine, () => string[]> = {
    claude: () => places.claude.roots(),
    codex: () => places.codex.roots().map((home) => join(home, 'sessions')),
    cursor: () => [join(cursorDataDir(), 'projects')],
    muse: () => [join(env.MUSE_HOME, 'sessions')],
  }
  return new ObservedSource({
    now: Date.now,
    platform,
    processes: listProcesses,
    ownership: engineFiles(platform),
    alive: processAlive,
    openSessions: open,
    sessionRows: new SessionRows({ providers, excluded: [dataDir], log }),
    excluded: [dataDir],
    // Asked for the engines lastAnswer.ts reads alone (observed.ts), and read only inside their own folders: a hook can
    // name any path.
    lastAnswer: (engine, path) => readLastAnswer(engine, path, {
      roots: answerRoots[engine](), maxBytes: LAST_ANSWER_MAX_BYTES, deadlineMs: LAST_ANSWER_DEADLINE_MS,
    }),
    museLog: (sessionId) => museLog(env.MUSE_HOME, sessionId),
    museOver: (sessionId) => museOver(env.MUSE_HOME, sessionId),
    // The last read of a transcript whose process died mid-turn (#5545), in the same folders alone: up to Codex's own
    // busy window, as a turn's start may lie that far back.
    turnOpen: (engine, path) => readTurnOpen(engine, path, {
      roots: answerRoots[engine](), maxBytes: TURN_OPEN_MAX_BYTES, deadlineMs: LAST_ANSWER_DEADLINE_MS,
    }),
    // The error an outside Codex turn its owner read over ended on (#5547), in Codex's folders alone, within the same
    // bound: Codex runs no hook for a turn that fails.
    turnFailure: (path) => readCodexFailure(path, {
      roots: answerRoots.codex(), maxBytes: TURN_OPEN_MAX_BYTES, deadlineMs: LAST_ANSWER_DEADLINE_MS,
    }),
    ...stops,
    fileStamp,
    subagentsWroteAt: (path, ids) => newestWrite(claudeHooks.subagentFiles!, path, ids),
    log,
    actions,
    apps: (pids, rows, others) => learnApps(pids, rows, undefined, undefined, undefined, others),
    ...(platform !== 'win32' && { terminal: (pid: number) => readTtyName(pid) }),
    ptyOwner: ptyOwnerOf,
    // Asked for Claude Code's sessions alone (observed.ts), and read only inside its own records folders.
    record: (owner) => readRecord(owner, { records: places.claude.records() }),
    // A hook's transcript path names the home whose settings a voice start reads only when its projects folder is one of
    // these (observed.ts). By name, not places.claude.roots(): Orca links an account's `projects` to another home's, and
    // the scan's list keeps one name of each real folder, which would drop that account.
    claudeRoots: () => [...claudeProjectsRoots(env.CLAUDE_PROJECTS_DIR), ...orcaHomes.get().claude.map((home) => join(home, 'projects'))],
    tty,
    scanned,
    herdrTerminal,
    // The scan's lookup by process, for a daemon's TUI in tmux or herdr, whose walk ends at the multiplexer's server.
    served: servedLookup(platform, nesting),
    outer,
    ...nesting,
    ...keeping,
  })
}

export function startDevices(core: CoreApi, ports: CorePorts, deps: DevicesDeps): ServiceRequests {
  const log = deps.log ?? ((line: string) => console.log(line))
  const monotonic = deps.now ?? (() => performance.now())
  const tally = createTally((line) => log(`[cable] ${line}`))
  const tierOf = deps.decideTier ?? createTierDecider({
    tally,
    log,
  })
  const part = createPartGuard({ log, faults: deps.faults })
  // The Notifications setting (docs/plans/2026-11-16-dial-agent-notify-design.md) is this computer's, not the dial's: the
  // windows and the watch hear it with every dial status, and the owner's other machines and the Devices tab never do.
  // Only once the devices' own listener opened, the one door a change comes in by: with none (services inside the core,
  // off Windows, or a listener that failed to open) the menu must not offer a setting no click can change.
  const notifyMode = new NotifyModeStore(join(core.dataDir, NOTIFY_MODE_FILE))
  let listenerOpen = false
  // The Eye (cable/eye/, docs/plans/2026-12-11-eye-host-design.md) is asked only on the devices' own listener: with none
  // nothing could ask, so there is no module, and its port is opened only once the listener has opened. Its state and
  // Activity (who asked, their lab, when) go to the windows on this computer alone, in the dial's status: never into the
  // device list or a revision of it, which the owner's other computers and the phone read.
  // What this computer learned about its USB boards (dial-ports.json): one store for the fleet and the Eye, so two
  // writers never race on the file.
  const dialPorts = join(core.dataDir, 'dial-ports.json')
  const verdicts = new DialVerdicts(dialPorts)
  const eye = deps.listen ? createEye({
    dataDir: core.dataDir,
    verdicts,
    agents: () => core.agents.advertised(),
    displayName: (agent) => core.agents.displayName(agent),
    // On Windows the devices run in the core's process and this is the core's own; elsewhere it is the devices
    // process's, which asks the core (services/paneAgent.ts). A core without it, or one that fails, names no one.
    ofPane: (pane, ancestors) => (core.agents.ofPane?.(pane, ancestors) ?? Promise.resolve(null)).catch(() => null),
    // Through the one read of the core's agents, which looks for the cards it may move (refresh).
    refresh: deps.refresh && (() => refresh()),
    log,
    changed: () => sayStatus(cableHost.currentDialStatus()),
  }) : undefined
  const sayStatus = (status: DialStatus): void => {
    const eyeNow = eye?.status()
    core.clients.sendLocal({ type: 'dial_status',
      payload: { ...status, ...(listenerOpen ? { notify: notifyMode.get() } : {}), ...(eyeNow ? { eye: eyeNow } : {}) } })
  }
  // The agents whose last turn failed: in Needs you, the only finished turns the dial's list keeps (newsKept). In memory
  // alone, so a turn that failed before the devices restarted is not kept; the oldest goes first past FAILED_KEPT. Each
  // with the words it failed in, cut as a drawer row holds them, for the round dial's drawer (failedRows), which leaves
  // out one the person `opened`: turn.error tells the round dial once, and a failure while it was unplugged never showed
  // on it.
  const failedLast = new Map<string, { text: string; opened: boolean }>()
  // The agents whose last turn's end is their quota stop (#5343), at most FAILED_KEPT, until their next turn. No dial keeps
  // that turn's news: a dial that says `needs` has the stop's Needs you row in place of it and of the failure; one whose
  // firmware is older, which gets no row, keeps the failure alone, in the row's words (failedLast).
  const quotaEnds = new Set<string>()
  const noteTurn = (agentId: string, failed: boolean, text: string, quota: boolean): void => {
    failedLast.delete(agentId)
    quotaEnds.delete(agentId)
    if (quota) quotaEnds.add(agentId)
    if (quotaEnds.size > FAILED_KEPT) quotaEnds.delete(quotaEnds.values().next().value!)
    if (!failed) return
    failedLast.set(agentId, { text: noticeSummary(text), opened: false })
    if (failedLast.size > FAILED_KEPT) failedLast.delete(failedLast.keys().next().value!)
  }
  // When each agent's turn's end was told the dials (monotonic), until its next turn starts, at most FAILED_KEPT: the card a
  // quota stop's row reported after it stands for (#5343). [rang]: whether a dial was told it as an alert.
  const endedAt = new Map<string, { at: number; rang: boolean }>()
  const endTold = (agentId: string, ended: boolean): void => {
    endedAt.delete(agentId)
    if (!ended) return
    endedAt.set(agentId, { at: monotonic(), rang: false })
    if (endedAt.size > FAILED_KEPT) endedAt.delete(endedAt.keys().next().value!)
  }
  const endRang = (agentId: string): void => {
    const told = endedAt.get(agentId)
    if (told) told.rang = true
  }
  /** That agent's turn's end told within QUOTA_TURN_MS. */
  const endNew = (agentId: string): { rang: boolean } | undefined => {
    const told = endedAt.get(agentId)
    return told && monotonic() - told.at <= QUOTA_TURN_MS ? told : undefined
  }
  /** The person looked at the agent, in a window or by a tap on a dial, or it was deleted or left its list: its failure is
   *  told. Needs you still keeps it. */
  const failureOpened = (agentId: string): void => {
    const failure = failedLast.get(agentId)
    if (failure) failure.opened = true
  }

  // What the windows on this computer last said: the desk the dial walks and whether it is in front, and
  // which window has the person's attention for a spoken selection, a visit or a form.
  let desk: string[] = []
  let foreground = true
  let onScreen = new Set<string>()
  let focus: WindowFocus = { voice: null, form: null }
  /**
   * Is this agent already in front of somebody at this desk?
   *
   * Both halves are needed and neither alone is enough: a tile on the tab says WHERE it is, the window
   * being in front says whether anyone can see it. The dial used to be told the first half only, so it
   * stayed quiet about a turn that finished while the window sat behind a browser — which is the one
   * case a notification exists for — and the window, which checks both (`_visibleOnTab`), spoke up.
   */
  const alreadyOnScreen = (agentId: string): boolean => foreground && onScreen.has(agentId)

  // ── the fleet: the owner's other machines, and the router every turn goes through ────────────────────
  //
  // The devices' own copy of the machine list, read through the core, which keeps the list the windows and
  // the trust group read; this copy writes no file of its own, so `machines.json` has one writer.
  const machines = new MachineListCache(() => core.account.machines(), () => core.machine.computerId(),
    (line) => log(`[cable] ${line}`), core.dataDir, () => null, false)
  // Each read of the core's agents, as a list is built (once a second with a dial attached) or anything else reads them,
  // lets a restored notice waiting for a Harness agent find it (`lookHarness`), and a card filed before the copy held its
  // session move to its agent (#6175): every read goes through this one. A dial can attach before the first read. Inside
  // the core's process the agents are read directly, with no refresh, and the look runs all the same: on Windows the
  // devices there have their listener (services/inline.ts), so a notice is made and restored there too.
  // The same read starts the dial's first-agent clock once a Harness agent runs on this computer, as just read: the cable
  // host's total is the account's, every machine's, from the list before. Only a coming is said here: the agents outside a
  // pane are read at each attach and each change of theirs.
  // And it says again that a dial is connected today: a dial's hello can come before the core's first view says signed
  // in, which leaves its attach uncounted. A flag set once a day, so a read every second changes nothing.
  const refresh = (): Promise<void> => (deps.refresh?.() ?? Promise.resolve()).then(() => {
    lookHarness()
    // A shell a stop left, listed running an engine again, was taken by it (discovery adopts it under its id, with no
    // agent_deleted): its stopped row goes (#5545).
    for (const key of needs.stoppedKeys()) {
      if (listedEngine(key) !== undefined) stoppedGone(key, 'place')
    }
    if (core.agents.advertised().length > 0) count((usage) => usage.agentsPresent(true))
    if (dialOn) count((usage) => usage.connectedToday())
  })
  /** [agentId]'s engine as the core's view lists it, undefined too while it is the terminal that engine was typed into. The
   *  devices' own process reads that view as a list is built or a turn starts, so with no dial here a new agent may be in
   *  none (#5683). */
  const listedEngine = (agentId: string): string | undefined => {
    const engine = core.agents.byAgent(agentId)?.engine
    return engine === TERMINAL_ENGINE ? undefined : engine
  }
  /** For each need that waits for the core's view (onceListed), at most FAILED_KEPT: the agents whose turn started, or who
   *  were deleted, since it came. */
  const unlistedNeeds = new Set<Set<string>>()
  /** A need of an agent the view does not list yet (#5683): [made] runs once that view is read, by the one read all who ask
   *  share, unless that takes longer than QUOTA_TURN_MS. Read only while its row has somewhere to go, a dial here or
   *  elsewhere: the first to come reads it (holdLane). Nothing else waits for it. [made] is given the agents whose turn
   *  started, or who were deleted, meanwhile: a stop from before then gets no row, as a row it had would be gone. */
  const onceListed = (made: (over: ReadonlySet<string>) => void): void => {
    if (!deps.refresh || !rowsDial) return
    const [over, since] = [new Set<string>(), monotonic()]
    unlistedNeeds.add(over)
    if (unlistedNeeds.size > FAILED_KEPT) unlistedNeeds.delete(unlistedNeeds.values().next().value!)
    void refresh().then(() => {
      if (unlistedNeeds.delete(over) && monotonic() - since <= QUOTA_TURN_MS) part.call('notices', () => made(over))
    })
  }
  /** Whether a dial is attached: the fleet tells `watching` for the first and the last alone. */
  let dialOn = false
  /** Whether a dial is there for this computer's rows, attached here or held a lane for (holdLane): their rings need one, and
   *  the reads that find them run while it is (readOutside). */
  let rowsDial = false
  /** Whether what finds the agents outside Harness runs for Chief's list too (chiefListens): the scan and herdr's source
   *  with no dial for their rows, the apps' sources with none attached here. What they find then is Chief's alone: a
   *  dial's list, the names on it and what is sent to a dial elsewhere are what they were. */
  let chiefReads = false
  const isScanChiefs = (): boolean => chiefReads && !rowsDial
  const areAppsChiefs = (): boolean => chiefReads && !dialOn
  // The lane's hello says 1 while one is (#5597): the backend reads the count only as above 0, and `watching` is told for
  // the first dial and the last alone, so it is exact for all it drives.
  const fleet: Fleet | null = part.start('fleet', () => startFleet(core, { machines, desk: () => desk, refresh, dials: () => (dialOn ? 1 : 0) }).fleet, FLEET_FALLBACKS)
  // The account's other computers this one can seal for (#5597): pinned here, and not as another account's share. Those
  // with a dial now are the account's dial hosts, read fresh from the list each time: the card's home posts to them, holds
  // its lane for them, and sets its agents up for them.
  const linked = linkedIn(deps.peers ?? new MachinePeerStore())
  const hosts = (): AccountMachine[] => accountDialHosts(machines.list().machines, linked)

  // ── the window bridges ─────────────────────────────────────────────────────────────────────────────
  //
  // Spoken tasks go to the WINDOW to be routed, not to the copy of the router in this process. See
  // cable/windowRoute.ts for the two-phase wait and why "no window" and "a person is still choosing" must
  // not be the same answer.
  const windowRouter = createWindowRouter({
    hasWindow: () => core.clients.hasWindow(),
    send: (voiceId, text, cmd) => {
      // To the windows on this computer, never the cloud: this asks the window in front of the dial to
      // open a palette, and fanning it out would pop one open on a computer nobody is sitting at.
      core.clients.sendLocal({ type: 'voice_route_request', payload: { voiceId, text, ...(cmd ? { cmd } : {}) } })
      log(`[route] voice → the window · ${Buffer.byteLength(text, 'utf8')} bytes${cmd ? ` · /${cmd}` : ''}`)
    },
    log: (line) => log(`[cable] ${line}`),
  })
  const windowSelection = new WindowSelection({
    focus: () => focus.voice ?? undefined,
    send: (connId, payload) => core.clients.sendToWindow(connId, { type: 'dial_selection', payload }),
  })
  const windowForm = new WindowForm({
    focus: () => focus.form ?? undefined,
    send: (connId, payload) => core.clients.sendToWindow(connId, { type: 'dial_form', payload }),
    log: (line) => log(`[cable] ${line}`),
  })
  const windowVisit = new WindowVisit({
    focus: () => focus.voice ?? undefined,
    send: (connId, payload) => core.clients.sendToWindow(connId, { type: 'dial_visit', payload }),
  })

  // ── the dial on the USB cable ──────────────────────────────────────────────────────────────────────
  //
  // A device surface served entirely over a wire the user physically owns: no backend, no pairing, no
  // E2EE, no credential on the device. Everything it can ask for is answered by the core through its API —
  // the same registry, the same delivery path — and by the fleet's router, because a second
  // implementation of any of those is a second set of bugs.
  let revision = 0
  // Built before the cable starts: a dial's first hello may read the mapping.
  const pets = new PetStore(deps.petsDir ?? join(env.HARNESS_DEVICES_DIR, 'pets'))
  // The assistant's latest paragraph per agent, as the processing cards carry it; gone when the turn ends.
  const latestUpdate = new Map<string, string>()
  // ── the agents outside a pane ──────────────────────────────────────────────────────────────────────
  //
  // Claude Code in Orca, Codex in Ghostty: their hooks reach here through the core, which keeps nothing of them, and their
  // open sessions are read here. Nothing of them leaves this computer: the core, a window and the gateway hear none of it
  // (docs/specs/2026-11-13-device-without-the-app.md). `HARNESS_DEVICE_OBSERVED=off` is the kill switch.
  //
  // The dial's voice reaches them through their mod's long poll (Claude Code's) or Codex's own queue, idle or working, or
  // typed into their Orca terminal when idle, and a tap brings its app forward, on its own pane where the app has a way in
  // that asks for no new permission (docs/specs/2026-11-13-device-claude-orca.md, docs/specs/2026-11-15-device-codex.md).
  /** The part timers still to fire: the devices stopping cancels them, as a part with no stop of its own cannot. */
  const pending = new Set<ReturnType<typeof setTimeout>>()
  /** A timer of one part, its run guarded as a notice into that part is, and never what keeps the process up. */
  const timerIn = (name: string) => (ms: number, run: () => void): (() => void) => {
    const timer = setTimeout(() => { pending.delete(timer); part.call(name, run) }, ms)
    timer.unref()
    pending.add(timer)
    return () => { pending.delete(timer); clearTimeout(timer) }
  }
  // The dial's usage counts (docs/plans/2026-11-23-dial-usage-counts-design.md): fixed names in a file of the devices'
  // own, which the gateway reads, so no count goes through the core. Signed-in computers only.
  const wallClock = (): number => Date.now()
  // The setup's mark is written since CLI 0.6.79; a board's greeting has been kept since 0.4.54.
  const hadDial = () => readSetup(core.dataDir).dial || greetedAsDial(dialPorts)
  const usageFile = new DialUsageFile({
    file: join(core.dataDir, DIAL_USAGE_FILE),
    now: wallClock,
    after: timerIn('dialUsage'),
    signedIn: () => core.account.signedIn(),
    hadDial,
    log,
  })
  /** Where the dial would place an agent with no window: its first page for one outside a pane (`pagesOf`: its terminal
   *  app's for one nested in tmux or herdr, the multiplexer's when it has no app), Harness for the rest. Read from the
   *  registry itself, as the cable host answers none while a window holds the dial on its tab. */
  const usageAgent = (agentId: string): DialAgent | undefined => {
    const who = cableHost.describe(agentId)
    if (!who) return undefined
    const row = registry.entries().find((e) => e.agent.id === agentId)?.agent
    return { engine: who.engine, host: row ? agentPlace(row) : 'harness', page: row ? pagesOf(row)[0] : 'harness', held: observed?.heldOnly(agentId) ?? false,
      otherApp: observed?.otherApp(agentId) }
  }
  /** Whether a voice's words wait for the agent's turn to end: its row at work or waiting on the person, a Harness agent's
   *  by its cards, as a window open fills none of its rows (#6372), or another machine's turn running. Called only at a
   *  voice's end, which a dial's frame brings once this start has returned: `remoteTurns`, `registry` and `busyState` are
   *  made below. */
  const usageWorking = (agentId: string): boolean => remoteTurns.has(agentId)
    || busyState(cableHost.harness.stateOf(agentId) ?? 'idle')
    || registry.entries().some(({ agent }) => agent.id === agentId && busyState(agent.state))
  /** Whether the agent's own app is known and another known app is in front: its row's app (Harness's agents' is
   *  `harness`, as the front is while Harness Desktop is), not the unknown app nor one the scan has still to tell. No row
   *  (another machine's agent) or no front is not away. Called only at a ring or a turn's end, once this start has
   *  returned: `registry` is made below. */
  const usageAway = (agentId: string): boolean => {
    const front = cableHost.latestFront()
    const row = registry.entries().find(({ agent }) => agent.id === agentId)?.agent
    return front !== undefined && row !== undefined && !row.appPending && row.app !== UNKNOWN_APP && row.app !== front
  }
  /** Claude Code's default home, the devices' own: the renderer's, the dial setup's and the voice refusal's. */
  const claudeHome = dirname(env.CLAUDE_PROJECTS_DIR)
  /** The engines' default homes, the dial setup's own: the dial skill is looked for where the setup writes it. */
  const skillHomes = { claude: claudeHome, codex: env.CODEX_HOME }
  /** The same day kept by account and dial, while the gateway's choice file says so (#6375). */
  const accountUsage = new AccountUsageFile({
    file: join(core.dataDir, ACCOUNT_USAGE_FILE),
    choiceFile: join(core.dataDir, ACCOUNT_USAGE_CHOICE_FILE),
    now: wallClock,
    after: timerIn('dialUsage'),
    machineId: () => core.machine.id(),
    signedIn: () => core.account.signedIn(),
    hadDial,
    greetedAt: (id) => verdicts.greetedAt(id),
    dial: () => cable.dialNow(),
    system: ({ darwin: 'macos', linux: 'linux', win32: 'windows' } as const)[process.platform as string] ?? 'other',
    cli: VERSION,
    log,
  })
  const dialUsage = createDialUsage({ sink: usageFile, account: accountUsage,
    guest: (agentId) => core.agents.byAgent(agentId)?.guest !== undefined, now: wallClock, after: timerIn('dialUsage'), describe: usageAgent,
    whenPlaced: (agentId, run) => whenPlaced(agentId, run),
    working: usageWorking, away: usageAway, log, skills: () => installedSkills(core.dataDir, skillHomes) })
  /** A count is the devices' own part: one that throws never reaches the dial. */
  const count = (run: (usage: DialUsage) => void): void => part.call('dialUsage', () => run(dialUsage))
  /** [run], a count of where an agent is, once the lookups of its place ended, or at PLACE_COUNT_MS: counted before, an
   *  agent was on no known app a moment before its page (#6463). One that left the list meanwhile is not counted: nothing
   *  says where it was, and one killed mid-turn is still described, for its Needs you row. */
  const whenPlaced = (agentId: string, run: () => void): void => {
    const placing = observed?.placing(agentId)
    if (!placing) return run()
    const listed = () => registry.entries().some(({ agent }) => agent.id === agentId)
    const came = listed()
    let ran = false
    const once = () => {
      if (ran) return
      ran = true
      if (!came || listed()) run()
    }
    const stop = timerIn('dialUsage')(PLACE_COUNT_MS, once)
    void placing.then(() => { stop(); count(once) })
  }
  /** A turn of this computer's, by account. The devices' list says whose agent it is and who is signed in: read each second
   *  while a dial is attached, and here before the count with none, or for a Harness agent it does not have yet. */
  const turnHere = (agentId: string, harness: boolean): void => part.call('dialUsage', () => {
    if (!accountUsage.chosen()) return
    const listed = (): boolean => !harness || core.agents.byAgent(agentId) !== undefined
    const turned = (): void => { if (listed()) count((usage) => usage.turned(agentId)) }
    if (dialOn && listed()) return turned()
    void (deps.refresh?.() ?? Promise.resolve()).then(turned)
  })
  /** Each wait and failed turn that rang, and whether it cleared on its own (cable/ringCounts.ts): a count, guarded as one. */
  const ringCounts = createRingCounts({ sink: usageFile, now: monotonic, after: timerIn('dialUsage') })
  const rung = (run: (rings: RingCounts) => void): void => part.call('dialUsage', () => run(ringCounts))
  /** A Harness agent's question, as the dial's wait on the person: by its request, as an agent can hold two. */
  const questionWait = (agentId: string, requestId: string): string => `question:${agentId}:${requestId}`
  /** Each agent's question whose ring was counted, by its row's id (needs.ts questionRowId), until it closes, at most
   *  RINGS_KEPT. Apart from the questions heard: the core tells its open ones as the devices connect and again as a dial
   *  comes, and one told first with no dial rang none. */
  const questionsRung = new Map<string, string>()
  /** Each agent's newest question that is a permission, by its request, here or on another computer: an answer to it on
   *  the dial is counted as allowed or denied. At most RINGS_KEPT. */
  const permissionsOpen = new Map<string, string>()
  /** What each agent has open on its screen, here and on the other computers, for Chief's answer to it. */
  const openQuestions = new OpenQuestions((agentId) => { chiefHeld.closed(agentId); chiefWaits.closed(agentId) })
  const permissionNoted = (agentId: string, requestId: string, permission: boolean): void => {
    permissionsOpen.delete(agentId)
    if (permission) permissionsOpen.set(agentId, requestId)
    if (permissionsOpen.size > RINGS_KEPT) permissionsOpen.delete(permissionsOpen.keys().next().value!)
  }
  const questionRing = (agentId: string, row: string): string => `question:${agentId}:${row}`
  /** That agent's question was told, or its row came: a ring heard is a ring counted, once a question. A dial that says
   *  `needs` rings by the row ([rang]: it rang), an older one by the frame. [here]: the agent it hangs on here. */
  const questionRang = (agentId: string, row: string, source: 'harness' | 'remote', rang: boolean, here = agentId): void => {
    if (questionsRung.get(agentId) === row || !(cable.ringsByFrame() || (rang && cable.wantsNeeds()))) return
    questionsRung.delete(agentId)
    questionsRung.set(agentId, row)
    if (questionsRung.size > RINGS_KEPT) questionsRung.delete(questionsRung.keys().next().value!)
    rung((rings) => rings.waitRang(questionRing(agentId, row), here, source, alreadyOnScreen(here)))
  }
  /** Its question closed, for the ring counts: whose answer closed it only the core knows, the person's while its tile is on
   *  the window in front, as at a turn start (decided question 1). [next]: the one that took its row in place, whose ring
   *  that one's was. */
  const questionCloseRung = (agentId: string, row: string, next?: string): void => {
    if (questionsRung.get(agentId) === row) {
      if (next === undefined) questionsRung.delete(agentId)
      else questionsRung.set(agentId, next)
    }
    rung((rings) => {
      if (alreadyOnScreen(agentId)) rings.acted(agentId)
      rings.waitClosed(questionRing(agentId, row))
    })
  }
  /** A row with a process behind it: an ended session or a row of an app's store runs nothing. */
  const running = (agent: HostAgent): boolean => !agent.ended && !agent.resting
  /** Whether an agent outside a pane runs for the dial to show, read from the registry now: the first-agent clock starts
   *  at the attach or once one does. A Harness agent's coming is the refresh's to say. */
  const outsideRunning = (entries: HostEntry[] = outsideEntries()): boolean => entries.some(({ agent }) => running(agent))
  const inbox = new Inbox({ now: monotonic, after: timerIn('inbox') })
  const apps = deps.orca ?? orcaDeps()
  /** Where herdr's socket is, from the daemon's own environment: the client reads it, and the herdr source watches for it. */
  const herdrAt = herdrClientDeps()
  const herdrClient = deps.herdr ?? createHerdrClient(herdrAt)
  const herdrAdapter = createHerdrAdapter({ ...apps, client: herdrClient, front: () => cableHost.latestFront(),
    names: (paneId) => herdr?.names(paneId) === true, log })
  /** `HARNESS_OPEN_BIN`: the end-to-end tests' fake `open`, run for each `open -b` (cable/hosts/open.ts). */
  const openBin = process.env.HARNESS_OPEN_BIN
  /** Where the ChatGPT app is looked for. `HARNESS_APPLICATIONS_DIR`, an absolute path alone, stands in for
   *  /Applications or /usr/lib: those are the computer's whatever the home, so the end-to-end harness points it inside
   *  the daemon's root, as it does `HARNESS_CODEX_APP_BIN` (cable/hosts/codexQueue.ts). On Windows it is the one place,
   *  and with none the app's Store package is asked for. */
  const chatGptApps = chatGptPlaces(apps.platform, process.env.HARNESS_APPLICATIONS_DIR, accountHome())
  /** The ChatGPT app's Store package on Windows: one answer, which the install check and the queue's codex share. */
  const chatGptPackage = storePackageLook(APP_PACKAGE, deps.storePackageFolder ?? storePackageFolder, monotonic)
  /** Where Herdr Core's socket is, from the daemon's own environment: the client reads it, and the hc source watches for
   *  it. */
  const hcAt = hcClientDeps()
  const hcClient = deps.hc ?? createHcClient(hcAt)
  /** Where opencode's service.json is, from the daemon's own environment: the client reads it, and the opencode source
   *  watches its folder. */
  const opencodeAt = opencodeClientDeps()
  const opencodeClient = deps.opencode ?? createOpencodeClient(opencodeAt)
  /** The devices follow the default hc session, the one whose addresses the hook sends (notify.mjs): its socket is
   *  where the daemon's own environment, with no session or socket named, puts it. */
  const hookIds = hcAt.socketPath === hcSocketPath({ ...process.env, HC_SESSION: undefined, HC_SOCKET: undefined }, hcAt.home)
  /** Herdr Core's source, for what it says of the agents on a dial's list. */
  const hcForDial = (): HcSource | null => areAppsChiefs() ? null : hcSource
  const herdrApp = createHerdrAppAdapter({ ...apps, client: hcClient, log, bin: openBin, hookIds,
    inFront: () => cableHost.latestFront() === 'herdr', shows: (address) => hcForDial()?.shows(address) === true,
    tabOf: (address) => hcForDial()?.tabOf(address), kindOf: (address) => hcForDial()?.kindOf(address),
    statusOf: (address) => hcForDial()?.statusOf(address), reports: (address) => hcForDial()?.reports(address) === true })
  const hcPane = (address: string): Pane => ({ adapter: herdrApp.id, id: address })
  const cmuxClient = deps.cmux ?? createCmuxClient({ ...cmuxClientDeps(), platform: apps.platform })
  /** cmux is installed, as the last attach found it, and a dial is attached: only then are a hooked agent's words offered to it. */
  let cmuxFound = false
  /** The looks for the ChatGPT app, one each start and stop of its source (readApps): a look that lands after a newer one began starts nothing. */
  let codexAppLooks = 0
  const cmuxApp = createCmuxAppAdapter({ ...apps, client: cmuxClient, bin: openBin, found: () => cmuxFound,
    inFront: () => cableHost.latestFront() === 'cmux', kindAt: (surface) => cmuxSource?.kindAt(surface) })
  const cmuxPane = (pane: string): Pane => ({ adapter: cmuxApp.id, id: pane })
  // Cursor as found here: its folder window's tap (below) and its extension's setup run the same `cursor`.
  const cursorExtension = deps.cursorExtension ?? vscodeExtensionDeps('cursor', process.env.HARNESS_CURSOR_BIN)
  // Linux's way to bring a window forward, where macOS runs `open -b` (docs/plans/2026-11-19-dial-linux-design.md § 2).
  const raise = deps.raise ?? (apps.platform === 'linux' ? systemLinuxRaise(apps, log) : undefined)
  // Windows', by the app's bundle as on macOS (docs/plans/2026-11-19-dial-windows-design.md, part C). A measure: what
  // Windows answered each raise, never the app.
  const raiseCount = createEngineTally('[device] raise', ['window'], ['raised', 'refused', 'none'], log)
  const windows = deps.windowsRaise ?? (apps.platform === 'win32' ? createWindowsRaise({ binary: ptyHostBinary, run: apps.run,
    cursorCli: () => editorCli(cursorExtension), desktopLauncher: harnessDesktopLauncher, count: (outcome) => raiseCount('window', outcome) }) : undefined)
  const claude = createClaudeAppAdapter({ ...apps, bin: openBin, inFront: () => cableHost.latestFront() === 'claude', windows })
  const claudePane = (localId: string): Pane => ({ adapter: claude.id, id: localId })
  // Run from the home folder, so no project's .codex/ is read; each send names the Codex home whose config it loads.
  const queue = createCodexQueue({ ...(deps.codex ?? codexQueueDeps(chatGptPackage)), cwd: accountHome() })
  /** With whose the words are told to Chief, as Codex tells of none who queued them. */
  const codexQueue: typeof queue = {
    ...queue,
    async send(threadId, text, isApp, home) {
      let takeBack: (() => void) | undefined
      part.call('outside', () => { takeBack = outsideList?.given('codex', threadId, text) })
      const result = await queue.send(threadId, text, isApp, home)
      if (result.outcome === 'failed' || result.outcome === 'busy') part.call('outside', () => takeBack?.())
      return result
    },
  }
  // The stream a watch holds open on the devices' listener: a rest or a tap on an agent in Terminal, iTerm2 or Ghostty
  // asks it to select that agent's tab (docs/specs/2026-11-15-dial-terminal-follow.md). Only macOS's apps select a tab
  // by its tty: elsewhere no agent's is read, and none has a tab. The dial's words go on it too, for Harness Device to
  // write into a Ghostty tab (docs/plans/2026-11-25-dial-voice-codex-terminals-design.md); its timers stop
  // with the devices.
  const tabs = tabsStream({ after: timerIn('tabs') })
  // The stream Orca's Harness Device plugin holds open: whether a dial is attached and the agent it shows
  // (docs/specs/2026-11-16-orca-device-plugin.md). A part of its own, so a throw on its path is never the dial's. Its
  // count's timer stops with the devices.
  const dial = dialStream({ log, after: timerIn('dialStream'), ended: () => part.call('orca', () => orcaFronted(null)) })
  // The streams Harness's own VS Code extension holds open, one a window, and the terminal each VS Code agent runs in
  // (docs/plans/2026-11-17-dial-vscode-extension-design.md). An adapter's capabilities are read at each look, so a
  // terminal found or lost tells the dials to look again. Cursor's windows hold the same stream, with no word of which
  // editor they are: a window reports shells by pid, and an agent's pid is placed in one editor alone by its hook's bundle
  // id (vscode.ts paneOf), so each editor's adapter finds only its own agents' terminals in the one pool.
  const renderer = {
    defaultHome: claudeHome, managed: deps.claudeManagedSettings ?? MANAGED_SETTINGS[apps.platform],
  }
  /** Whether Claude Code's settings draw a session fullscreen: VS Code's terminals and Rex's blocks page it alike. */
  const claudeFullscreen = deps.claudeFullscreen ?? ((cwd: string, transcriptPath: string | undefined) => readFullscreen(cwd, transcriptPath, renderer))
  const vscode = vscodeStreams({
    processes: deps.processParents ?? readProcessParents,
    fullscreen: claudeFullscreen,
    foreground: deps.processGroups ?? readForeground,
    changed: () => part.call('dial', () => cable.syncAgents()),
    focused: (pid, terminal, at, regained) => part.call('dial', () => editorFocused(pid, terminal, at, regained)),
    platform: apps.platform,
    now: monotonic,
    after: timerIn('vscode'),
    log,
  })
  const ttyOf = apps.platform === 'darwin' ? deps.tty ?? readTabTty : undefined
  /** Whether [app] reports its selected tab here: a tab app, where the devices read ttys (macOS). */
  const reportsTabs = (app: string): app is TabApp => ttyOf !== undefined && isTabApp(app)
  /** The tab each tab app reported selected last: set by every tab report, and an app's dropped when another app, or
   *  none, settles in front. The devices are told no app's quit, and Harness Device reports the tab again each time the
   *  app comes back (docs/plans/2026-11-24-dial-tmux-pane-focus-follow-design.md, "The front client"). */
  const lastTabs = new Map<TabApp, string>()
  /** Whether the agent's tab (its multiplexer client's) is the one [app] reported selected last, where it reports tabs:
   *  with none reported yet, the person may be on a plain tab of it. In Orca, whose watch tells the terminal in front:
   *  the agent's client is still Orca's told client, and the agent still placed at that terminal, as the person's focus
   *  and the agent's client can each move while tmux is read (docs/plans/2026-11-27-orca-tmux-follow-focus-design.md
   *  §3). */
  const onTabInFront = (source: ObservedSource, app: string, agentId: string): boolean => {
    if (app === 'orca') {
      const told = orcaClient()
      return told !== undefined && source.tabTty(agentId) === told && orcaTmux.agents.get(agentId) === focusWatch?.pane
    }
    if (!reportsTabs(app)) return true
    const tab = lastTabs.get(app)
    return tab !== undefined && tab === source.tabTty(agentId)
  }
  /** The tab of the multiplexer client in the terminal VS Code or Cursor focused last, by that editor, none when the
   *  client names no tab or that terminal is an agent's own: tmux's pane poll reads that client there as a tab app's
   *  reported tab (docs/plans/2026-11-26-dial-mux-host-pages-design.md §7). A focus on any other terminal drops it, as
   *  another app's settle, or none's, does: one at most, as one window has the focus. */
  const editorClients = new Map<string, string | undefined>()
  /** Of the multiplexer clients on [ttys] in [app], those the person may look at: where the app tells which, the one it
   *  told last (the tab a tab app reported selected, none before it reports one; the client in the terminal VS Code or
   *  Cursor focused, none for an agent's own terminal; Orca's told client, none before its watch tells a terminal with
   *  one); elsewhere, and in an editor that told none (no Harness extension, or no terminal focused since it settled),
   *  every one, as before §7, which only adds to it: tmuxFocused follows the one of them tmux lists, none of two. */
  const toldClients = (app: string, ttys: readonly string[]): readonly string[] => {
    if (app === 'orca') return ttys.filter((tty) => tty === orcaClient())
    if (reportsTabs(app)) return ttys.filter((tty) => tty === lastTabs.get(app))
    if (editorClients.has(app)) return ttys.filter((tty) => tty === editorClients.get(app))
    return ttys
  }
  /** Where the dial moved an app lately, a rest's and a tap's alike, each as it started: the echoes an app's report is
   *  checked against, each excusing one. */
  const dialMovesTo = () => {
    let kept: Array<{ id: string; at: number }> = []
    return {
      /** Notes a move as it starts. What it gives dates that note from the move's end instead, while no echo took it: a
       *  slow app shows the move only then, past TAB_ECHO_MS of its start. */
      note(id: string): () => void {
        const sent = { id, at: monotonic() }
        kept = [...kept.filter((other) => sent.at - other.at < TAB_ECHO_MS), sent].slice(-ECHO_KEPT)
        return () => { sent.at = monotonic() }
      },
      /** Whether a report of `id` made at `at` is an echo. The app runs the moves in order, so one before it will see no
       *  echo now (replaced while it waited, or its place already shown): it goes too. */
      echo(id: string, at: number): boolean {
        const found = kept.findIndex((sent) => sent.id === id && at - sent.at < TAB_ECHO_MS)
        if (found >= 0) kept = kept.slice(found + 1)
        return found >= 0
      },
      /** Whether a move made within TAB_ECHO_MS before `at` is not yet seen: the app can still report what it had. */
      unseen(at: number): boolean { return kept.some((sent) => at - sent.at < TAB_ECHO_MS) },
      clear(): void { kept = [] },
    }
  }
  /** The ttys the dial selected lately. */
  const selects = dialMovesTo()
  /** The Orca panes the dial switched to lately. */
  const orcaSwitches = dialMovesTo()
  /** The WezTerm panes and kitty windows the dial focused lately (a tap): a read naming one is its echo. */
  const paneTaps = dialMovesTo()
  /** The dial's own moves, each as it starts: a hand's turn to any agent, a tap, and the pane a rest or a tap's raise
   *  switches. How many, and when the latest started: a settle is set aside by one made within it. */
  let dialMoves = 0
  let dialMovedAt: number | undefined
  const noteMove = (): void => {
    dialMoves++
    dialMovedAt = monotonic()
  }
  /** That adapter, its `show` and its `focus` noting the dial's move as they start: busy or failed, the dial is on that
   *  agent all the same. A hand's turn and a tap are noted as they are made (`turned`, `open`), but a rest switches the
   *  pane 400 ms after its turn, and a tab is raised only once `open -b` brought its app: the app's report of the tab it
   *  had can come between. */
  const noting = (adapter: HostAdapter): HostAdapter => {
    const { show, focus } = adapter
    const noted: HostAdapter = { ...adapter, focus: (pane) => { noteMove(); return focus(pane) } }
    // One with no `show` gets none: the source reads whether it has one (observed.ts rest).
    return show ? { ...noted, show: (pane, agentId, tell) => { noteMove(); return show(pane, agentId, tell) } } : noted
  }
  /** The herdr panes the dial focused lately (a rest, a tap), by herdr's key of each: herdr's event naming one is its
   *  echo. A keeper of their own, not paneTaps: herdr's event is pushed, and no poll's stop or start may drop these. */
  const herdrFocuses = dialMovesTo()
  /** herdr's adapter as the dial's verbs reach it: a tap on an agent herdr lists (below) is the dial's own move too, and a
   *  rest's or a tap's `herdr agent focus` has herdr tell that pane took the focus a moment later, after a slow command's
   *  end too. */
  const herdrNoted = noting({ ...herdrAdapter,
    focus: (pane: Pane) => { const ended = herdrFocuses.note(herdrAdapter.paneKey(pane)); return herdrAdapter.focus(pane).finally(ended) },
    show: (pane: Pane, agentId: string) => {
      const ended = herdrFocuses.note(herdrAdapter.paneKey(pane))
      return herdrAdapter.show!(pane, agentId).finally(ended)
    } })
  /** Herdr's adapter as the dial's verbs reach it: a tap or a rest on an agent hc lists (below) is the dial's own move. */
  const herdrAppNoted = noting(herdrApp)
  /** The cmux surfaces the dial moved to lately (a rest, a tap), by cmux's key of each: cmux's log naming one focused is
   *  its echo. A keeper of their own, not paneTaps: cmux's log is pushed, and no poll's stop or start may drop these. */
  const cmuxFocuses = dialMovesTo()
  /** cmux's adapter as the dial's verbs reach it: a tap or a rest on an agent cmux lists (below) is the dial's own move,
   *  and cmux's link has cmux log that surface's focus a moment later, after a slow link's end too. */
  const cmuxAppNoted = noting({ ...cmuxApp,
    focus: (pane: Pane) => { const ended = cmuxFocuses.note(cmuxApp.paneKey(pane)); return cmuxApp.focus(pane).finally(ended) },
    show: (pane: Pane, agentId: string) => {
      const ended = cmuxFocuses.note(cmuxApp.paneKey(pane))
      return cmuxApp.show(pane, agentId).finally(ended)
    } })
  /** The Claude app's adapter as the dial's verbs reach it, a hooked agent's and a store row's alike: a rest's continue
   *  link is the dial's own move, and the app's attach that follows is its echo. */
  const claudeNoted = noting({ ...claude, show: (pane, agentId) => { noteLink(agentId); return claude.show(pane, agentId) } })
  const codexApp = createCodexAppAdapter({ ...apps, bin: openBin, inFront: () => cableHost.latestFront() === 'codex', log, windows })
  /** The ChatGPT app threads the dial opened lately, by id. */
  const codexSwitches = dialMovesTo()
  /** The ChatGPT app's adapter as the dial's verbs reach it: a rest or a tap opens the thread's link, and the app's
   *  window then shows that thread's title, whose report is the dial's own echo. */
  const codexNoted = noting({ ...codexApp,
    show: (pane, agentId) => { codexSwitches.note(pane.id); return codexApp.show(pane, agentId) },
    focus: (pane) => { codexSwitches.note(pane.id); return codexApp.focus(pane) } })
  /** CTerm's adapter as the dial's verbs reach it, a hooked agent's and a sleeping one's alike. */
  const ctermNoted = noting(createCtermAppAdapter({ ...apps, bin: openBin, inFront: () => cableHost.latestFront() === 'cterm' }))
  const codexPane = (threadId: string): Pane => ({ adapter: codexApp.id, id: threadId })
  /** The VS Code and Cursor terminals the dial showed lately, by window and shell. */
  const vscodeShows = dialMovesTo()
  /** VS Code's and Cursor's windows as the dial's verbs reach them: a rest's or a tap's show focuses that terminal, and
   *  its window's report of it is the dial's own echo. */
  const vscodeNoted: typeof vscode = { ...vscode, show: (terminal, tap) => {
    vscodeShows.note(`${terminal.window} ${terminal.shell}`)
    return vscode.show(terminal, tap)
  } }
  /** Each Orca terminal's worktree, by handle, from the latest layout read that landed (below): a rest's or a tap's
   *  switch activates it first. */
  let orcaWorktrees: ReadonlyMap<string, string> = new Map()
  /** The apps an outside agent runs in, in the order its panes are kept: each verb of the dial takes the first that can.
   *  The nearest host first: a multiplexer keeps the environment it started in, so in a tmux pane WezTerm's and Orca's
   *  values name the terminal the tmux server began in, and herdr inside tmux carries tmux's pane. Herdr and cmux come
   *  after tmux, as a tmux inside their terminal is the nearer host, and before the terminals: each tells its programs
   *  they run in Ghostty, whose tabs hold none of them. Zellij is a multiplexer as tmux is, and kitty a terminal as
   *  WezTerm is. */
  // One lookup of tmux and one of zellij, each for the tap, the words and the client lookup (the outer lookups, below).
  const tmuxAt = tmuxFinder()
  const zellijAt = zellijFinder()
  // Kept as built, as kitty and WezTerm are: the focus poll reads its clients (below).
  const tmux = createTmuxAdapter({ run: apps.run, tmux: tmuxAt, processes: readProcessNames, log, front: () => cableHost.latestFront(), platform: apps.platform })
  // One lookup of kitty, for its windows and for the tab holding a multiplexer's client.
  const kittyDeps = { run: apps.run, kitty: kittyFinder(), platform: apps.platform, log, uid: process.getuid?.() ?? -1, socketOwner,
    now: monotonic, socketId }
  const orca = createOrcaAdapter(apps, { worktreeOf: (handle) => orcaWorktrees.get(handle), log, switching: (handle) => orcaSwitches.note(handle) })
  // Kept as built: the focus poll reads them (below).
  const kitty = createKittyAdapter(kittyDeps)
  const wezterm = createWeztermAdapter(apps)
  /** An Orca chat, by its Orca session id: a rest or a tap brings its worktree up, by the worktree id the chat source's
   *  latest read gave (docs/plans/2026-11-23-dial-orca-chats-design.md, decided 7). After Orca's terminals: an agent in an
   *  Orca terminal names its Orca session too, and is that terminal's (orcaChat.ts orcaChatId). A chat's pane comes from
   *  the observed source or the chat source, which are built together below. */
  const orcaChat = createOrcaChatAdapter({ ...apps, worktreeOf: (orcaId) => orcaChats!.worktreeOf(orcaId), log })
  // One lookup of Rex's `rex`, for the tap, the rest, the words, the ring's order and the focus poll (below).
  const rexAt = deps.rex ?? rexFinder()
  // Claude Code's fullscreen read as VS Code's terminals read it, so a stroke on a Rex agent pages it the same way.
  const rex = createRexAdapter({ run: apps.run, rex: rexAt, platform: apps.platform, uid: process.getuid?.() ?? -1,
    front: () => cableHost.latestFront(), log, now: monotonic, fullscreen: claudeFullscreen })
  const rexReads = deps.rexReads ?? createRexReads({ run: apps.run, rex: rexAt })
  const museTold = new MuseTold(() => env.MUSE_HOME)
  const adapters: readonly HostAdapter[] = [herdrNoted, noting(createZellijAdapter({ run: apps.run, zellij: zellijAt, platform: apps.platform })),
    // A rest's or a tap's move of tmux's pane is the dial's own: the poll's read that sees it, a moment after it ends, is
    // its echo.
    noting({ ...tmux,
      focus: (pane: Pane) => { const ended = paneTaps.note(pane.id); return tmux.focus(pane).finally(ended) },
      show: (pane: Pane, agentId: string) => { const ended = paneTaps.note(pane.id); return tmux.show!(pane, agentId).finally(ended) } }),
    // Rex after the multiplexers, which are the nearer host when started in a Rex block, and before the terminals: one
    // started in a Rex block keeps its REX_BLOCK (docs/specs/2026-11-25-dial-rex.md). A rest's or a tap's block focus is
    // the dial's own: the focus poll's read that sees it is its echo, as tmux's.
    noting({ ...rex,
      focus: (pane: Pane) => { const ended = paneTaps.note(pane.id); return rex.focus(pane).finally(ended) },
      show: (pane: Pane, agentId: string, tell?: PaneTell) => { const ended = paneTaps.note(pane.id); return rex.show(pane, agentId, tell).finally(ended) } }),
    herdrAppNoted, cmuxAppNoted, ctermNoted, ...[
    // A tap's focus is the dial's own move: the poll's read that sees it, a moment after it ends, is its echo.
    { ...kitty, focus: (pane: Pane) => { const ended = paneTaps.note(pane.id); return kitty.focus(pane).finally(ended) } },
    { ...wezterm, focus: (pane: Pane) => { const ended = paneTaps.note(pane.id); return wezterm.focus(pane).finally(ended) } },
    // A rest's or a tap's switch: Orca's focus line for that pane, a moment later, is the dial's own echo.
    { ...orca,
      show: (pane: Pane, agentId: string) => { orcaSwitches.note(orcaHandle(pane.id)); return orca.show(pane, agentId) },
      focus: (pane: Pane) => { orcaSwitches.note(orcaHandle(pane.id)); return orca.focus(pane) } },
    orcaChat,
  ].map(noting), claudeNoted, codexNoted, ...[
    createVscodeAdapter('vscode', { ...apps, bin: openBin, inFront: () => cableHost.latestFront() === 'vscode', terminals: vscodeNoted, raise: raise && ((window) => raise.raise(window)), windows }),
    createVscodeAdapter('cursor', { ...apps, bin: openBin, inFront: () => cableHost.latestFront() === 'cursor', terminals: vscodeNoted, raise: raise && ((window) => raise.raise(window)), windows }),
    // The VS Code and Cursor terminal holding a multiplexer's client, as the kitty and WezTerm tabs below.
    createVscodeClientAdapter('vscode', { inFront: () => cableHost.latestFront() === 'vscode', terminals: vscodeNoted }),
    createVscodeClientAdapter('cursor', { inFront: () => cableHost.latestFront() === 'cursor', terminals: vscodeNoted }),
    // After Cursor's terminals and tabs: whatever agent in Cursor they do not reach opens its folder's window.
    createCursorFolderAdapter({ run: apps.run, platform: apps.platform, bin: openBin, isFolder, cli: () => cursorFolderCli(cursorExtension), windows }),
    // The WezTerm pane and the kitty window holding a multiplexer's client, as the tabs adapter's tab of Terminal,
    // iTerm2 and Ghostty.
    createWeztermTabAdapter({ ...apps, front: () => cableHost.latestFront() }),
    createKittyTabAdapter({ ...kittyDeps, front: () => cableHost.latestFront(), processes: readProcessNames, tty: readTtyName }),
    { ...createTabsAdapter({
      isOpen: () => tabs.isOpen(),
      select: (tab, raise) => {
        if (!tabs.select(tab, raise)) return false
        selects.note(tab.tty)
        return true
      },
    }), ...tabsTyping({
      line: () => tabs.line(),
      // Asked only in the observed source's own send, so the source is there: the source is built after its adapters.
      shared: (app, tty, pid) => observed!.othersOnTty(app, tty, pid),
      // Asked only for a pane with a proof, which only macOS's ttys give.
      process: deps.tabProcess ?? readTabProcess,
      readers: deps.ttyReaders ?? readTtyReaders,
      // Only pid and ppid are read, but the check lets words into a tty: /bin/ps, never one from the PATH.
      processes: () => readProcessNames((_ps, args, bounds) => runPs([...args], bounds)),
      after: timerIn('tabs'),
    }) },
    createMuseConsoleAdapter({ platform: apps.platform, binary: ptyHostBinary, features: helperFeatures,
      record: async (sessionId, rows) => await museRecord(env.MUSE_HOME, sessionId)
        ?? (await museTold.open(rows)).find(({ id }) => id === sessionId) ?? null,
      stands: (sessionId) => museStands(env.MUSE_HOME, sessionId), processes: listProcesses, run: runHelper, after: timerIn('muse'),
      terminals: { kitty, wezterm }, now: monotonic, process: (pid) => readTabProcess(pid, undefined, clientTtyForm(apps.platform)), alive: pidAlive,
      async madeIn(pid) {
        // It chooses the window words go to: /bin/ps, never one from the PATH.
        const ps: Exec = (_ps, args, bounds) => runPs([...args], bounds)
        const rows = await readProcessNames(ps)
        const made = (await readMadeBy([pid], rows, (at) => readTtyName(at, ps), ['kitty', 'wezterm'])).get(pid)
        return made && { host: made.host, found: dialogFound(pid, made, new Map(rows.map((row) => [row.pid, row]))) }
      }, log }),
  ].map(noting)]
  const opener = createOpenActions({ run: apps.run, platform: apps.platform, adapters, log, bin: openBin, raise, windows,
    windowOf: (agentId) => observed?.windowOf(agentId),
    // The app a pick, rest or tap brings from tmux's or herdr's page settles a second later: told first, that settle
    // keeps the page (docs/plans/2026-11-26-dial-mux-host-pages-design.md §6).
    bringing: (app) => cableHost.dialBrings(app) })
  const bring = opener.bring
  /** The route or the refusal of the dial's words, and why a queue failed: never the words, the session, the terminal or a
   *  path. */
  const voiced = (what: string): void => log(`[device] voice · ${what}`)
  /** The Claude Code and Codex homes Orca's accounts run in, which Harness has not adopted: the open scan and the dial
   *  skill reach them too (docs/plans/2026-11-17-new-user-onboarding-design.md, "C. Orca homes"). */
  const orcaHomes = deps.orcaHomes ?? orcaHomesCache(monotonic, log)
  // The dial skill in each home an engine's sessions use and the plugins of Claude Code and Codex, set up once a dial has
  // attached on this computer (cable/dialSetup.ts), wherever the devices have their listener: their own process, and on
  // Windows the core's, until Windows services run in their own process (services/inline.ts). Elsewhere inside the
  // core's (`HARNESSD_SERVICES=none`) there is none, so a skill would name a `harness device notify` that cannot ring. A
  // part of its own, so a throw in a person's home is never the dial's, nor the core's; each `claude` and `codex` it runs
  // has its time (devices/claudePlugin.ts, devices/codexPlugin.ts).
  const skill = deps.listen ? createDialSetup({
    dataDir: core.dataDir,
    platform: apps.platform,
    uid: process.getuid?.() ?? -1,
    claudeHome: skillHomes.claude,
    codexHome: skillHomes.codex,
    // Read at each start pass: the adopted homes, and Orca's as its last read gave them.
    adopted: () => {
      const moved = movedEngineHomes()
      const orca = orcaHomes.get()
      return { claude: [...moved.claude, ...orca.claude], codex: [...moved.codex, ...orca.codex] }
    },
    // Once a process start. os.homedir() honours HOME, so a daemon under test with a home in a temporary folder has no
    // root that holds it.
    temporary: temporaryRoots({ platform: apps.platform, tmpdir: tmpdir(), home: accountHome(), realpath: realpathSync }),
    removed: () => readRemoved(core.dataDir),
    // Cloud harnesses are in this view too, and match nothing: their engines are their own (fo, devin-cloud,
    // cursor-cloud).
    claudeAgents: () => deps.agentsRead?.() === false ? 'unknown'
      : core.agents.advertised().some(({ engine }) => engine === 'claude') ? 'listed' : 'none',
    now: monotonic,
    count: createEngineTally('[device] dial setup', ['claude', 'codex'], DIAL_SETUP_COUNTS, log),
    log,
    claude: deps.claude ?? claudeFound,
    codex: deps.codexFound ?? codexFound,
    orcaClaude: () => ({ homes: orcaHomes.get().claude, answered: orcaHomes.answered() }),
    // The observed source is built below, in this same synchronous start, and a pass runs only after it; its build reads
    // this setup, so the type is written out. The ages are on the wall clock its rows' last activity is kept on.
    codexTurns: (): Promise<number[]> => codexTurnAges(observed, wallClock()),
    codexPluginState: (state) => count((usage) => usage.codexPluginState(state)),
    codexVersion: (version) => count((usage) => usage.codexVersion(version)),
    claudePlugin: deps.claudePlugin ?? { folder: harnessPath('claude-marketplace', accountHome()), files: carriedClaudePlugin },
    version: VERSION,
    // At its start, from machines.json as the list's copy loaded it; later ones are told by accountDialSeen.
    accountDial: () => hosts().length > 0,
  }) : null
  /** The dial setup's start pass, after a read of Orca's homes: the first, and each that changes them. A read that lands
   *  once the devices stopped starts none. */
  const skillPass = (): void => {
    if (skill && !stopped) part.call('skill', () => skillPassed(skill.started()))
  }
  /** A setup pass settled, done or failed: the dial skill is looked for as that pass left the homes. */
  const skillPassed = (pass: Promise<void>): Promise<void> => pass.finally(() => count((usage) => usage.setupPassed()))
  // Harness's VS Code extension, set up once a computer in VS Code and once in Cursor through the dial setup's record
  // (cable/vscodeExtensionSetup.ts), where the dial setup runs: on Windows the core's process runs the editor's `code`
  // or `cursor` then, each run in its time (devices/vscodeExtension.ts VSCODE_RUN_MS). Each editor's setup a part of
  // its own, so a throw in one editor's files is never the dial's, and a fault or a failed pass's hour in one never
  // holds the other. `HARNESS_VSCODE_BIN` and `HARNESS_CURSOR_BIN`: the end-to-end tests' VS Code and Cursor, so a
  // daemon under test finds none of this computer's own (devices/vscodeExtension.ts).
  const extensionCount = createEngineTally('[device] vscode extension', ['vscode', 'cursor'], SETUP_COUNTS, log)
  const vscodeSetup = skill ? createVscodeExtensionSetup({
    vscode: deps.vscodeExtension ?? vscodeExtensionDeps('vscode', process.env.HARNESS_VSCODE_BIN),
    removed: () => readRemoved(core.dataDir),
    recorded: () => skill.vscode(),
    record: (version) => skill.recordVscode(version),
    after: timerIn('vscodeExtension'),
    count: (kind, reason) => extensionCount('vscode', kind, reason),
  }) : null
  const cursorSetup = skill ? createVscodeExtensionSetup({
    vscode: cursorExtension,
    removed: () => readRemoved(core.dataDir),
    recorded: () => skill.cursor(),
    record: (version) => skill.recordCursor(version),
    after: timerIn('cursorExtension'),
    count: (kind, reason) => extensionCount('cursor', kind, reason),
  }) : null
  // Harness Device's plugin for Orca, set up once a dial has attached here (cable/orcaPluginSetup.ts), where the
  // editors' is: where there is no listener there is none for the plugin to talk to. Each `orca` it runs has its time
  // (devices/orcaPlugin.ts). A part of its own, so a throw in Orca's CLI is never the dial's. `err` says nothing: a
  // folder not written is counted `folder`, and its error's code is never logged. `HARNESS_ORCA_APP_BIN`: the
  // end-to-end tests' Orca (devices/orcaHomes.ts).
  const orcaCount = createEngineTally('[device] orca plugin', ['orca'], SETUP_COUNTS, log)
  const orcaSetup = skill ? createOrcaPluginSetup({
    ...orcaPluginParts({ ...(deps.orcaPlugin ?? { ...orcaPluginRun(), folder: harnessPath('orca-plugin', accountHome()) }), dataDir: core.dataDir, err: () => {} }),
    removed: () => readRemoved(core.dataDir),
    connected: () => readOrcaConnected(core.dataDir),
    recorded: () => skill.orca(),
    record: (version) => skill.recordOrca(version),
    recordHeld: (version) => skill.recordOrcaHeld(version),
    after: timerIn('orcaPlugin'),
    count: (kind, reason) => orcaCount('orca', kind, reason),
  }) : null
  /** What the lookups of an agent nested in the person's herdr, tmux or Zellij read: the table, the apps and their bundle
   *  ids. */
  const outerDeps = { run: apps.run, processes: readProcessNames, log, now: monotonic, platform: apps.platform,
    roots: appRoots(accountHome()), bundleId: readBundleId }
  /** What herdr's client lookup reads on Windows, which has no `ps` and no ttys: the PTY host's table the maker is read
   *  from, cut to four columns, and the server herdr's marker names, checked against that same table. */
  const herdrWindows: HerdrWindowsDeps | undefined = apps.platform === 'win32' ? {
    processes: () => readWindowsProcesses(listProcesses),
    server: (rows) => herdrMarkerServer(herdrAt.socketPath, rows),
  } : undefined
  /** How the open scan places a session it found in a pane of the person's tmux or herdr, before its first hook: Diego's
   *  idle agents in tmux inside iTerm2 sat on Other's page after the devices started again (2026-11-22). None where the
   *  scan learns no app (Windows has no `ps`): there it lists them as before. */
  const nesting = (say = log): Pick<ObservedDeps, 'table' | 'madeBy' | 'nested'> => {
    if (!scanLearnsApps(apps.platform)) return {}
    // Each host with a lookup by process, and that lookup: the maker's read names only these, so each found has one.
    const lookups: Record<string, NestedLookup> = {
      tmux: createTmuxNested({ ...outerDeps, log: say, tmux: tmuxAt }),
      herdr: createHerdrNested({ ...outerDeps, log: say, atime: ttyAtime, tty: readTtyName, onPath: apps.onPath, sockets: procSockets }),
    }
    return {
      table: readProcessNames,
      madeBy: (pids, rows) => readMadeBy(pids, rows, readTtyName, Object.keys(lookups)),
      nested: (found, opts) => lookups[found.host](found, opts),
    }
  }
  // Harness's own records and Orca's own CLI alone, never a hook's path: its CODEX_HOME and the homes it adopted, and
  // Orca's Codex account homes as its last `orca account list` gave them, held 1 s, and the profiles the person linked.
  // Those a start took off their list are in too (accounts/store.ts readFormerCodexHomes).
  // Orca's are in since Reply | Clarify in every app (Diego, 2026-12-08): an Orca chat has no pane, and Codex 0.167+'s
  // managed daemon is never typed into, so Codex's queue is the one way to a Codex session there.
  const trustedHomes = trustedCodexHomes(() => [...codexHomeRoots(env.CODEX_HOME), ...orcaHomes.get().codex], monotonic,
    () => [...readLinkedCodexHomes(), ...readFormerCodexHomes(core.dataDir)])
  // Orca's alone, each by its real path too as the list above holds it, and no linked profile: the ones marked `orca`,
  // which a pane that types the session takes before the queue (observed.ts queueHome; the PM's decision A, 2026-12-08).
  const orcaCodexHomes = trustedCodexHomes(() => orcaHomes.get().codex, monotonic, () => [])
  const codexHomes = () => {
    const orca = new Set(orcaCodexHomes().map(({ home }) => home))
    return trustedHomes().map((trusted) => (orca.has(trusted.home) ? { ...trusted, orca: true } : trusted))
  }
  /** The process list the open scan's last look read while a dial is there for this computer's rows or Chief listens, which the
   *  dialog look and Chief's list take: kept no longer than those, for it holds every process's command line (#5624). */
  let scanList: Promise<readonly RunningProcess[]> | null = null
  /** When each process of that list started, and no command line: the hints kept of an agent are its very process's
   *  (keptPlaces.ts), told with no list of its own. */
  let scanStarts: Promise<Starts> = Promise.resolve(new Map())
  const scan = env.HARNESS_DEVICE_OBSERVED ? openScan(orcaHomes, log, (list) => {
    if (rowsDial || chiefReads) scanList = list
    scanStarts = list.then((rows) => new Map(rows.map(({ pid, generation }) => [pid, generation])), () => new Map())
  }, museTold) : null
  // Where each outside agent runs, by its last hook, so a tap and a rest show its tab after a restart (#6332).
  const keptPlaces = scan ? new KeptPlacesFile({ file: join(core.dataDir, KEPT_PLACES_FILE), after: timerIn('places'), log,
    boot: () => { try { return SYSTEM_BOOT_SOURCES.linuxBootId().trim() } catch { return null } } }) : undefined
  keptPlaces?.load()
  const actions: ObservedActions = {
    adapters,
    // A session the Claude app's wake still waits for is its mod's too: its copy is listed at its SessionStart, before its
    // mod's first poll, and a voice start then is no "Restart" (observed.ts voiceRefusal); its words wait for the wake's.
    modReady: (sessionId) => inbox.ready(sessionId) || appWake!.waitsFor(sessionId),
    // Asked only where modReady said no, so the wake waits for none of these.
    modPolled: (sessionId, ms) => inbox.polled(sessionId, ms),
    // Words for a session the Claude app's wake still waits for would take its first poll ahead of the wake's: they are
    // words not taken yet (cable/hosts/appWake.ts waitsFor). The wake is built whenever this source is.
    toMod: (sessionId, text) => appWake!.waitsFor(sessionId) ? Promise.resolve('busy' as const) : inbox.deliver(sessionId, text),
    canOpen: opener.can,
    // Noted before `open -b`, which can take a while, and for an app with no pane of its own. A tap on a Claude app agent
    // runs the continue link a rest runs: its attach is the dial's own echo too.
    open: (agentId, target) => {
      noteMove()
      if (target.pane?.adapter === claude.id && opener.can(agentId, target)) noteLink(agentId)
      // A chat Orca's last read did not list (a new chat, or a read that failed) has no worktree to bring up, so its
      // pane is no tap's and Orca comes forward alone (orcaChat.ts): said in fixed words, never its id (Review Focus 5).
      if (!target.pane && observed!.paneOf(agentId, ORCA_CHAT_ADAPTER) !== undefined) log('[device] orca chat · no worktree')
      return opener.open(agentId, target)
    },
    // Words for a ChatGPT thread the wake still opens would be queued ahead of the wake's: they are words not taken yet,
    // as `codex queue` says while it queues the wake's (cable/hosts/appWake.ts waitsFor).
    codexQueue: {
      can: (isApp) => codexQueue.can(isApp),
      send: (threadId, text, isApp, home) =>
        appWake!.waitsFor(threadId) ? Promise.resolve({ outcome: 'busy' as const }) : codexQueue.send(threadId, text, isApp, home),
    },
    codexHomes,
    claudeHome,
    claudePluginState,
    count: (what) => voiced(countWord(what)),
  }
  // An agent in a pane of the person's herdr, tmux or Zellij is seen in the app holding the client that shows it, the
  // app a tap brings forward: on that app's page, and on herdr's or tmux's too (select.ts pagesOf, Diego 2026-11-26).
  // Each lookup answers nothing at once for an agent in none of its panes, and places only one on a terminal its host
  // made, so at most one names an app. herdr's first: with its client in a
  // terminal with no page, a process is kept for the raise when neither other names an app: on Linux the client's own,
  // whose raise finds the window above it; on Windows the terminal's, which owns that window.
  const outer = firstOuter(createHerdrOuter({ ...outerDeps, atime: ttyAtime, tty: readTtyName, onPath: apps.onPath, sockets: procSockets,
    windows: herdrWindows }),
    firstOuter(createTmuxOuter({ ...outerDeps, tmux: tmuxAt, tty: readTtyName }),
      createZellijOuter({ ...outerDeps, zellij: zellijAt, tty: readTtyName })))
  // Windows has no `ps` and no ttys: the PTY host's process table, which the open scan reads too, gives the maker as the
  // first parent past the shells; its read that failed gives no rows, which readWindowsPtyOwner turns into a rejection.
  const ptyOwner: ObservedDeps['ptyOwner'] = apps.platform === 'win32' ? (pid) => readWindowsPtyOwner(pid, listProcesses)
    : async (pid) => readPtyOwner(pid, await readProcessNames(), readTtyName)
  // Only where a hook's address is taken: following another hc session, Herdr's adapter gives its terminals no pane, so
  // a session paired there would be listed twice on Herdr's page.
  const hcTerminal = (source: () => HcSource | null): ObservedDeps['herdrTerminal'] => hookIds ? (pid) => source()?.terminalOf(pid) : undefined
  const observed = scan ? observedSource(core.dataDir, apps.platform, log, orcaHomes, scan, actions, ttyOf, skill ? (owners) => part.call('skill', () => skill.scanned(owners.values())) : undefined,
  hcTerminal(hcForDial), outer, ptyOwner, nesting(), {
    // Only Claude Code and Codex are told (observed.ts tick): its row where it ran, until its place goes or it is the
    // oldest past the stops kept (#5545).
    stopped: (agent) => stoppedMade(agent.id, agent.id, agent.engine as 'claude' | 'codex', 'outside', agentPlaceName(agent)),
    stopClosed: (agentId, why) => { stoppedGone(agentId, why) },
  }, { kept: keptPlaces, starts: () => scanStarts,
    museTold: (sessionId, pid, at) => { museTold.tell(sessionId, pid, at); return rowsDial } }) : null
  /** What Chief's copy says: a scan's lines, while no dial has `observed` scan. Of all else it hears `observed` hears too, and says. */
  const sayForChief = (line: string): void => { if (isScanChiefs() && !/^\[observed\] (?!scan )/.test(line)) log(line) }
  /** The conversations that some process held open as Chief's last scan looked. */
  let heldOpen: ReadonlySet<string> | undefined
  /** Chief's copy hears hooks only once the person has been told. A hook can itself start a read of the app's files. */
  const observeForChief = (): ObservedSource | null => {
    if (!scan) return null
    const source = observedSource(core.dataDir, apps.platform, sayForChief, orcaHomes, scan, actions, undefined, (owners) => { heldOpen = new Set(owners.keys()) },
      hcTerminal(() => hcSource), outer, ptyOwner, nesting(sayForChief), undefined, { museTold: () => chiefReads })
    source.onChange(() => part.call('outside', () => outsideList?.changed()))
    return source
  }
  // The manual test switch stands in for a person who has already been told.
  let chiefObserved = deps.chief?.listens ? observeForChief() : null
  // Orca is asked only for the parts that use its homes, the first time as the devices start: the start pass waits for
  // that read (at most its 5 s), so an Orca home gets the skill with the default one.
  if (skill || observed) void orcaHomes.refresh().then(() => {
    skillPass()
    // After the dial setup's start pass, which reads the record each editor's goes by (dialHomeSetup.ts vscode(),
    // cursor()).
    if (vscodeSetup && !stopped) part.call('vscodeExtension', () => vscodeSetup.pass())
    if (cursorSetup && !stopped) part.call('cursorExtension', () => cursorSetup.pass())
    if (orcaSetup && !stopped) part.call('orcaPlugin', () => orcaSetup.pass())
  })
  /** Muse Code's hooks, looked at with each open scan: only a dial's rows need them, so nobody without one is written any.
   *  Set up where the dial setup is, with a listener of the devices' own. */
  const museHooks = deps.listen ? createMuseHookSetup({ port: () => savedDaemonPort(core.dataDir, env.PORT), log }) : null
  /** The agents outside Harness, written down for Chief: there while it listens (chiefListens). */
  let outsideList: OutsideList | undefined
  /** With it: the conversations that an engine's store alone tells of. */
  let recentTalks: Recent | undefined
  /** The watch for a Muse Code that opens: pushed, so one nobody has typed into yet is listed at once, not at the next scan.
   *  Held only while the open scan runs, from before Muse's folder is there: the first ever is told too. */
  let museWatch: (() => void) | undefined
  /** On Windows, where Muse keeps no record: the watch for the file each Muse writes as it starts, from before Muse's
   *  folder is there. Each start is a scan of its own, after one under way, which may have read the processes before it. */
  let museStarts: (() => void) | undefined
  const watchMuses = (): void => {
    if (apps.platform === 'win32') {
      museStarts ??= watchMuseStarts(env.MUSE_HOME, () => { void partEnd('observed', () => scanners((source) => source.scanAfter())) }, deps.watchStore ?? watchNearest)
    }
    museWatch ??= watchMuse(env.MUSE_HOME, (sessionId) => { void partEnd('observed', () => scanners((source) => source.lookFor(sessionId))) }, deps.watchStore ?? watchNearest)
  }
  const dropMuseWatch = (): void => {
    museWatch?.()
    museWatch = undefined
    museStarts?.()
    museStarts = undefined
  }
  /** [run] of each list the scan is for now, in one turn: the two share a read of the processes and of who has each session open. */
  const scanners = (run: (source: ObservedSource) => Promise<void>): Promise<void> | undefined => {
    if (chiefReads) part.call('outside', () => run(chiefObserved!))
    return rowsDial ? run(observed!) : undefined
  }
  /** Orca's homes changed while the scan ran for Chief alone, which sets nothing up in them: the next scan for a dial does. */
  let areHomesNew = false
  /** An open scan, once Orca's homes are read again where the last read is old (at most its 5 s): a session in an account
   *  added since is found by this scan. */
  const scanOpen = async (): Promise<void> => {
    const isNew = await orcaHomes.refresh()
    if (isScanChiefs()) areHomesNew ||= isNew
    else if (isNew || areHomesNew) {
      areHomesNew = false
      skillPass()
    }
    // The dial or its lane went, Chief stopped listening, or the devices began to stop, while the homes were read (up to 5 s).
    if (stopped || (!rowsDial && !chiefReads)) return
    if (museHooks && rowsDial) part.call('museHooks', () => museHooks.pass())
    part.call('muse', watchMuses)
    // Asked in one turn, the two share a look at who has each session open. A dial's greeting waits for its own alone.
    if (chiefReads) part.call('outside', async () => {
      await chiefObserved!.scanOpen()
      // An agent of Harness's own that this process has not heard of yet would be told of as one outside it.
      await refresh()
      await recentTalks?.scanned()
      outsideList?.scanned(heldOpen)
    })
    if (rowsDial) await observed!.scanOpen()
    // The dialog look reads the process list this scan read (#5624), for a dial still there. Not waited for: the dial's
    // greeting waits for the attach's scan, and a look's reads take up to LOOK_MS.
    if (dialogs && rowsDial && !stopped) void partEnd('dialogs', () => dialogs.look())
  }
  /** herdr's agents, hook or no hook, listed and followed over herdr's own socket (docs/specs/2026-11-16-device-herdr.md).
   *  It runs only while the open scan does (readOutside), behind the observed agents' switch, on every platform:
   *  on Windows over herdr's named pipe (herdrClient.ts). */
  const herdr = observed ? new HerdrSource({
    client: herdrClient,
    watch: (changed) => watchSocket(herdrAt, changed),
    prompt: herdrAdapter.prompt,
    held: (paneKey, asker) => observed.holds(paneKey, asker),
    // The command a hooked agent's tap runs (Q6): the dial's move is noted as every tap's is. Only a shown pane is true:
    // herdr's adapter never refuses one, though the noted copy is typed as any adapter's.
    focus: async (paneId) => (await herdrNoted.focus({ adapter: herdrAdapter.id, id: paneId })) === true,
    // The pane herdr says took its focus moves the dial on the page shown (herdrFocused, below).
    onFocus: (paneId) => part.call('herdr', () => herdrFocused(observed, paneId)),
    after: timerIn('herdr'),
    now: Date.now,
    monotonic,
    uuid: randomUUID,
    log,
    count: voiced,
  }) : null
  /** Herdr's agents, hook or no hook, listed and followed over Herdr Core's socket
   *  (docs/plans/2026-11-16-herdr-app-design.md). It runs only while a dial is attached or Chief listens, behind the observed
   *  agents' switch, on macOS alone, where Herdr's window is tried, and only with Herdr installed (readApps). */
  const hcSource = observed && apps.platform === 'darwin' ? new HcSource({
    client: hcClient,
    watch: (changed) => watchSocket(hcAt, changed),
    prompt: herdrApp.prompt,
    // Through the opener, as a hooked agent's tap: one bring runs at a time, and a pick waiting is dropped. Noted before
    // it, as the observed source's tap is.
    focus: (address, agentId) => {
      noteMove()
      return opener.open(agentId, { pane: hcPane(address) })
    },
    canShow: (address) => herdrApp.canShow(hcPane(address)),
    // The noted copy keeps the show Herdr's adapter has.
    show: (address, agentId) => herdrAppNoted.show!(hcPane(address), agentId),
    after: timerIn('herdr-app'),
    now: Date.now,
    monotonic,
    uuid: randomUUID,
    log,
    count: voiced,
  }) : null
  /** cmux's stores' folder, ~/.cmuxterm in the daemon's own home: the one cmux reads for the client's runs, which carry
   *  that home and no CMUX_* variable. */
  const cmuxStoresAt = cmuxStoreDir(accountHome())
  /** cmux's agents, hook or no hook, listed from cmux's own stores when one changes
   *  (docs/plans/2026-11-17-dial-cmux-design.md). It runs only while a dial is attached or Chief listens, behind the observed
   *  agents' switch, on macOS alone, where cmux runs, and only with cmux installed (readApps). */
  const cmuxSource = observed && apps.platform === 'darwin' ? new CmuxSource({
    client: cmuxClient,
    // watchSocket holds the folder of the path it is given: a name in ~/.cmuxterm, none of cmux's, makes it hold that
    // folder, else its parent until it appears.
    watch: (changed) => watchSocket({ socketPath: join(cmuxStoresAt, 'stores'), home: accountHome() }, changed),
    events: () => part.call('cmux', () => cmuxRead(false)),
    folder: () => existsSync(cmuxStoresAt),
    stores: () => cmuxStores(cmuxStoresAt),
    alive: pidAlive,
    after: timerIn('cmux'),
    prompt: cmuxApp.prompt,
    // Through the opener, as a hooked agent's tap: one bring runs at a time, and a pick waiting is dropped. Noted before
    // it, as the observed source's tap is.
    focus: (pane, agentId) => {
      noteMove()
      return opener.open(agentId, { pane: cmuxPane(pane) })
    },
    canShow: (pane) => cmuxApp.canShow(cmuxPane(pane)),
    // The noted copy keeps the show cmux's adapter has.
    show: (pane, agentId) => cmuxAppNoted.show!(cmuxPane(pane), agentId),
    now: Date.now,
    monotonic,
    uuid: randomUUID,
    log,
    count: voiced,
  }) : null
  /** cmux's front workspace and the surface focused in it, from cmux's event log in its stores' folder
   *  (docs/plans/2026-11-25-dial-cmux-focus-follow-design.md), where cmux's source runs: read only as cmuxRead says. */
  const cmuxFocus = cmuxSource ? createCmuxFocus({ files: deps.cmuxEvents ?? cmuxLogFiles(), path: join(cmuxStoresAt, CMUX_EVENTS), monotonic, log }) : null
  /** opencode's sessions, listed and followed over its local server (docs/plans/2026-11-17-dial-opencode-design.md). It
   *  runs only while a dial is attached or Chief listens (readApps), behind the observed agents' switch, on every platform.
   *  It looks for no `opencode` on PATH: the desktop app runs the service with no CLI installed. */
  const opencodeFolder = dirname(opencodeAt.servicePath)
  const opencodeState = dirname(opencodeFolder)
  // The folder of service.json, else the state folder above it, and none higher: on macOS a watch on ~/.local or the home
  // folder would wake the devices on every write below it. So no state folder that is the home folder or a disk's root,
  // as XDG_STATE_HOME can make it.
  const opencodeFolders = opencodeState === accountHome() || opencodeState === dirname(opencodeState) ? [opencodeFolder] : [opencodeFolder, opencodeState]
  const opencode = observed ? new OpencodeSource({
    client: opencodeClient,
    // Set at each attach, so a folder made since is held.
    watch: (changed) => watchNearest(opencodeFolders, changed),
    after: timerIn('opencode'),
    now: Date.now,
    monotonic,
    uuid: randomUUID,
    messageId: opencodeMessageId,
    log,
    count: voiced,
  }) : null
  /** The Claude app's stores, in the person's home: the app's own folders, not a Harness path. */
  const claudeAppRoots = claudeStoreRoots(apps.platform, process.env, accountHome())
  /** One for the whole devices process and both apps, every dial's words for a resting Claude app session or ChatGPT app
   *  thread, one at a time, behind the observed agents' switch (docs/plans/2026-11-21-dial-claude-app-wake-send-design.md,
   *  docs/plans/2026-11-23-dial-chatgpt-voice-resting-design.md). */
  const appWake: AppWake | null = observed ? new AppWake({
    // A tap's link and its notes, without the opener's fallback, which brings the app on whatever session it shows. The
    // raw adapter: the noted one would note the move twice.
    open: async (localId, agentId) => {
      noteMove()
      noteLink(agentId)
      return (await claude.focus(claudePane(localId))) === true
    },
    // The observed source runs its listeners unguarded, and the inbox says nothing of one that throws: the wake's go
    // through the part guard, which says what failed.
    observed: {
      list: () => observed.list(),
      send: (agent, text, what) => observed.send(agent, text, what),
      onChange: (listener) => observed.onChange(() => part.call('claude-app', listener)),
      wordsOut: (agentId, what) => observed.wordsOut(agentId, what),
    },
    onPoll: (listener) => inbox.onPoll((sessionId) => part.call('claude-app', () => listener(sessionId))),
    // Its own part: the timer bounds a ChatGPT thread's wake as well as a Claude app session's.
    after: timerIn('app-wake'),
    // The link alone, never the adapter's forward, which brings the app on whatever thread it shows. The noted adapter
    // notes the dial's own switch, so the title the app then shows is its echo.
    openThread: (threadId, agentId) => codexNoted.show!(codexPane(threadId), agentId),
    queue: codexQueue,
    // The ChatGPT app's threads run in its own home, which its source offers voice for only when it is this one.
    codexHome: env.CODEX_HOME,
    monotonic,
    log,
    count: voiced,
  }) : null
  /** The Claude app's Code sessions, with or without a process, listed from its stores when a file of them changes, in
   *  the store's order, newest first (docs/plans/2026-11-19-dial-claude-app-sessions-design.md). It runs while a dial is
   *  attached or Chief listens (readApps), behind the observed agents' switch, on macOS, Windows and Linux, where the app runs
   *  (docs/plans/2026-11-20-dial-app-sessions-win-linux-design.md). A session with a process is the observed source's
   *  copy, which holds its row while it runs (registry.ts). */
  const claudeAppSource = appWake ? new ClaudeAppSource({
    store: deps.claudeAppStore ?? new ClaudeAppStore(claudeAppRoots.map(({ root }) => root)),
    roots: claudeAppRoots,
    watch: deps.watchStore ?? watchNearest,
    after: timerIn('claude-app'),
    // Through the opener, as a hooked agent's tap: noted before it, and its attach the link's echo.
    focus: (localId, agentId) => {
      noteMove()
      noteLink(agentId)
      return opener.open(agentId, { bundle: APP_BUNDLES.claude, pane: claudePane(localId) })
    },
    canShow: (localId) => claude.canShow(claudePane(localId)),
    // The noted copy keeps the show the Claude app's adapter has.
    show: (localId, agentId) => claudeNoted.show!(claudePane(localId), agentId),
    canLink: (localId) => claude.canLink(claudePane(localId)),
    wake: appWake,
    rank: (rank) => cableHost.setRank('claude', rank),
    monotonic,
    log,
  }) : null
  /** The ChatGPT app's own Codex home, in the person's home: the app's, not the `CODEX_HOME` Harness runs Codex under. */
  const codexAppHome = join(accountHome(), '.codex')
  /** Whether Harness's `CODEX_HOME` is that folder. `codex queue` runs under `CODEX_HOME` (cable/hosts/codexQueue.ts):
   *  under another home every queue to an app thread answers thread not found, so its row offers no voice it cannot
   *  give. The path's text, as a live thread's rollout is checked (observed.ts queueable): `relative` resolves both, so
   *  a trailing separator or a `..` is the same folder, and on Windows it ignores case. */
  const codexHomeIsApps = relative(env.CODEX_HOME, codexAppHome) === ''
  /** The ChatGPT app's Codex threads, with or without a process, listed from its metadata when a file of it changes, in
   *  its sidebar's order (docs/plans/2026-11-19-dial-chatgpt-ring-and-follow-design.md). It runs only while a dial is
   *  attached or Chief listens, behind the observed agents' switch, on macOS, Windows and Linux, and only with the ChatGPT app
   *  installed (readApps). A thread with a process is the observed source's copy, which holds its row while it runs
   *  (registry.ts). */
  const codexAppSource = appWake ? new CodexAppSource({
    threads: deps.codexAppThreads ?? new CodexAppThreads(codexAppHome),
    watch: (changed) => (deps.watchStore ?? watchNearest)([codexAppHome], changed),
    after: timerIn('codex-app'),
    // Through the opener, as a hooked agent's tap. The noted adapter notes the dial's move, once.
    focus: (threadId, agentId) => opener.open(agentId, { bundle: APP_BUNDLES.codex, pane: codexPane(threadId) }),
    canShow: (threadId) => codexApp.canShow(codexPane(threadId)),
    // The noted copy keeps the show the ChatGPT app's adapter has.
    show: (threadId, agentId) => codexNoted.show!(codexPane(threadId), agentId),
    canLink: (threadId) => codexApp.canLink(codexPane(threadId)),
    // The thread is the app's: its own CLI, else the `codex` a launch would run.
    canQueue: () => codexQueue.can(true),
    inAppHome: codexHomeIsApps,
    wake: appWake,
    rank: (rank) => cableHost.setRank('codex', rank),
    monotonic,
    log,
  }) : null
  const ctermFolder = join(accountHome(), 'Library', 'Application Support', 'CTerm')
  /** The agents CTerm put to sleep, from its own file (cable/hosts/ctermSleeping.ts, #6331). It runs as the other apps' sources
   *  do (readApps), behind the observed agents' switch, on macOS alone, where CTerm runs. */
  const ctermSleeping = observed && apps.platform === 'darwin' ? new CtermSleepingSource({
    folder: ctermFolder,
    watch: deps.watchStore ?? watchNearest,
    after: timerIn('cterm'),
    observed: () => observed.list(),
    // Through the opener, as a hooked agent's tap. The noted adapter notes the dial's move, once.
    focus: (session, agentId) => opener.open(agentId, { bundle: APP_BUNDLES.cterm, pane: ctermConversation(session) }),
    canShow: (session) => ctermNoted.canShow!(ctermConversation(session)),
    show: (session, agentId) => ctermNoted.show!(ctermConversation(session), agentId),
    log,
  }) : null
  /** Orca's chats, with or without a process, read from `orca agent list` (cable/hosts/orcaChatSource.ts,
   *  docs/plans/2026-11-23-dial-orca-chats-design.md): Orca runs a chat itself, on no terminal, so no layout of Orca's and
   *  no hook before its first names it. Behind the observed agents' switch, as a hooked chat is that source's copy; read
   *  only on the pushes below while a dial is attached or Chief listens, never on a timer (decided 3). */
  const orcaChats: OrcaChatSource | null = observed ? new OrcaChatSource({
    binary: () => orcaBinary(apps),
    run: apps.run,
    mtime: apps.mtime,
    heard: () => observed.orcaSessions(),
    // Through the opener with the chat's pane, as a hooked chat's tap: the chat adapter brings its worktree up, then Orca
    // comes forward (decided 7), one way for both copies. Every chat the source lists has its worktree and its Orca id.
    // Noted before it, as the other sources' taps are.
    focus: (agentId) => {
      noteMove()
      return opener.open(agentId, { bundle: APP_BUNDLES.orca, pane: { adapter: ORCA_CHAT_ADAPTER, id: orcaChats!.placed().get(agentId)! } })
    },
    // A rest through the same adapter, which brings the worktree up and leaves Orca where it is. Noted as the adapters'
    // shows are.
    show: (agentId) => {
      noteMove()
      return orcaChat.show({ adapter: ORCA_CHAT_ADAPTER, id: orcaChats!.placed().get(agentId)! }, agentId)
    },
    log,
    now: monotonic,
  }) : null
  const bundleId = deps.bundleId ?? readBundleId
  /** Whether the ChatGPT app is installed: on macOS the first of its places whose bundle has the app's id; on Windows
   *  with no place its Store package; elsewhere the first of its places that is a file. */
  const chatGptInstalled = async (): Promise<boolean> => {
    if (apps.platform === 'darwin') {
      for (const app of chatGptApps) if (await bundleId(app) === APP_BUNDLES.codex) return true
      return false
    }
    if (apps.platform === 'win32' && chatGptApps.length === 0) return (await chatGptPackage.ask()) !== null
    return chatGptApps.some(isFile)
  }
  /** The ones the dial lists, each with its source: the merged list's, not each source's own, as a copy a stronger source
   *  also holds (a Harness agent's session, a hooked agent's pane) is that one's row and must get no second card. */
  const outsideEntries = (): HostEntry[] => registry.entries().filter((entry) => entry.source !== cableHost.harness)
  /** One of them, by the id the dial holds: what the dial asks of it is answered here, never by a door of the core. */
  const outside = (agentId: string): HostEntry | undefined => outsideEntries().find((entry) => entry.agent.id === agentId)
  /** Its line while it waits on the person, where a harness agent shows its terminal's footer: what its permission prompt
   *  asks once its hook said, and the app it is answered in. The dial never answers it. */
  const waiting = ({ agent, source }: HostEntry): string | null => {
    if (agent.state !== 'needs-you') return null
    const host = hostDisplayName(agent.host)
    // Only the observed source hears a hook say what the prompt asks.
    const asks = source === observed && observed.waitingOn(agent.id)
    return asks ? askedLine(asks, host) : `Waiting for you · ${host}`
  }
  /** The line of an id an outside source holds: its wait while the dial lists it, nothing while a stronger source's copy
   *  takes its row. Undefined for any other id, which is the core's to answer. */
  const outsideLine = (agentId: string): string | null | undefined => {
    if (!registry.outside(agentId)) return undefined
    const entry = outside(agentId)
    return entry ? waiting(entry) : null
  }
  /** A window is open (its tabs, not null). */
  let windowOpen = false
  /** The dials hold the window's tab, as before there were agents outside a pane, and hear nothing of them: on the tab, or
   *  on an app's ring that no connected dial shows (an older dial or Harness Pro alone holds the tab). What they do is still
   *  noted, so that only a later change is told once the gate opens. */
  const heldOnTab = (): boolean => windowOpen && (cableHost.holdsTab() || !cable.wantsApps())
  interface ScrollTarget { adapter: HostAdapter; pane: Pane }
  /** What a stroke did while its route was asked, in a fixed size. */
  interface Held { down: boolean; dy: number; velocity: number; up?: number }
  /** Why a stroke no pane and no window takes was skipped, in fixed words: the line that says so names no agent. */
  type Skipped = 'no agent' | 'no pane' | 'cannot scroll' | 'stopping' | 'not on screen'
  /** A stroke dropped said nothing, so a person's "the dial did not scroll" left no trace (eval V13): once per stroke, at
   *  a hand's pace. */
  const skipped = (reason: Skipped): void => { log(`[device] scroll · skipped · ${reason}`) }
  /** Where the dial's scroll goes: the shown agent's pane in the first adapter that can scroll it now
   *  (docs/plans/2026-11-17-dial-herdr-scroll-design.md, §4). A hooked agent's panes first: its copy wins the registry's
   *  dedupe, so the dial holds its id. Then the terminal of one the hc source alone lists, whose row's id the dial holds.
   *  With none, why. */
  const scrollTarget = (): ScrollTarget | Skipped => {
    const agentId = cableHost.shownAgentId()
    if (agentId === undefined) return 'no agent'
    const targets = adapters.flatMap((adapter): ScrollTarget[] => {
      // Rex's also the block its layout placed the agent at by its process (an agent the scan found, with no hook since):
      // that block runs it, which a page key checks again (rex.ts pageKeys). A held block's id is refused by canScroll.
      const id = adapter.scroll && (observed?.paneOf(agentId, adapter.id) ?? (adapter.id === rex.id ? observed?.shownAt(agentId, rex.id) : undefined))
      return id ? [{ adapter, pane: { adapter: adapter.id, id } }] : []
    })
    const address = hcSource?.paneOf(agentId)
    if (address !== undefined) targets.push({ adapter: herdrAppNoted, pane: hcPane(address) })
    if (targets.length === 0) return 'no pane'
    return targets.find(({ adapter, pane }) => adapter.canScroll?.(pane)) ?? 'cannot scroll'
  }
  /** A stroke that goes to its app's pane, line by line. `page`: its guard said the program there takes its own page
   *  keys, so its lines carry them too. */
  type ToPane = ScrollTarget & { lines: ReturnType<typeof createScrollLines>; page: boolean }
  /** Where a stroke no app's pane takes goes. Harness's windows only while the dial holds the window's tab or shows a
   *  Harness agent: they do not show another app's agent, and Desktop raises its window on a stroke's `down`, so a stroke
   *  there on another app's agent brought Harness forward over that app
   *  (docs/plans/2026-11-18-dial-pick-focus-back-design.md). */
  type OffPane = 'windows' | 'nowhere'
  const offPane = (): OffPane => {
    const shown = cableHost.shownAgentId()
    return heldOnTab() || (shown !== undefined && !cableHost.isOutside(shown)) ? 'windows' : 'nowhere'
  }
  /** The route the stroke on the glass took at its `down`, kept to its `up`: Harness's windows are never left holding a
   *  drag whose `up` went elsewhere. A `move` or an `up` with no `down` before it chooses then. While its app is asked
   *  whether the pane is on screen, or whether Claude Code there takes its page keys, the stroke is held: only the
   *  window knows which terminal it shows, and Herdr's answer took 0.04 s; the page guard answers within 500 ms.
   *  `otherwise` is where it goes if its pane is not on screen, read at its `down` as the rest of its route. */
  let stroke:
    | ToPane
    | { deciding: ScrollTarget; held: Held; otherwise: OffPane }
    | OffPane
    | undefined
  const toWindows = (phase: 'down' | 'move' | 'up', dy: number, velocity: number): void =>
    core.clients.sendLocal({ type: 'dial_scroll', payload: { phase, dy, velocity } })
  /** Lines to the stroke's pane. A page stroke reads its agent again first: once it waits on the person a key could
   *  land in the prompt, so the rest of the stroke is lines alone. */
  /** The live agent at a stroke's pane: its own, or, in Rex, the agent its layout placed at that block by its process
   *  (scrollTarget), which no hook has named yet. */
  const strokeAgent = ({ adapter, pane }: ScrollTarget): HostAgent | undefined => observed?.byPane(adapter.id, pane.id)
    ?? (adapter.id === rex.id ? observed?.list().find(({ id }) => observed.shownAt(id, rex.id) === pane.id) : undefined)
  const toPane = (route: ToPane, phase: 'down' | 'move' | 'up', dy: number): void => {
    if (route.page && strokeAgent(route)?.state === 'needs-you') route.page = false
    route.adapter.scroll!(route.pane, route.lines.take(phase, dy), route.page)
  }
  /** What a stroke on that target waits on at its down: Herdr's whether its pane is on screen (its lines, or off screen:
   *  the stroke's `otherwise`), or whether the shown Claude Code takes its page keys (page, or lines). None when the
   *  stroke is lines at once: any other engine, or a guard that refused with nothing read. A refused guard is the pane's
   *  lines, never the windows: the person looks at that terminal, and its line scroll is what moved it before. */
  const routeOf = ({ adapter, pane }: ScrollTarget): Promise<'page' | 'lines' | 'offScreen'> | undefined => {
    if (adapter.onScreen) return adapter.onScreen(pane).then((visible) => (visible ? 'lines' : 'offScreen'))
    const agent = strokeAgent({ adapter, pane })
    if (agent?.engine !== 'claude') return undefined
    const keys = adapter.pageKeys?.(pane, {
      asking: agent.state === 'needs-you', cwd: observed?.startedIn(agent.id), transcriptPath: observed?.transcriptOf(agent.id),
    })
    return keys ? keys.then((page) => (page ? 'page' : 'lines')) : undefined
  }
  /** The app's answer, page, lines or off screen (the stroke's `otherwise`), for the stroke that asked it alone: one left
   *  behind by a newer stroke, or one that lands once the devices began to stop (the dial still sends while the stop
   *  awaits its listener), is dropped, so nothing of that stroke is sent anywhere. A stroke already decided keeps its
   *  route through the stop: a window that heard its down hears its up. */
  const decided = (asked: { deciding: ScrollTarget; held: Held; otherwise: OffPane }, to: 'page' | 'lines' | 'offScreen'): void => {
    if (stroke !== asked) return
    if (stopped) {
      skipped('stopping')
      return
    }
    const { deciding: { adapter, pane }, held } = asked
    if (to !== 'offScreen') {
      // The travel held meanwhile goes as lines at once; what follows goes line by line.
      const route = { adapter, pane, lines: createScrollLines(), page: to === 'page' }
      stroke = held.up === undefined ? route : undefined
      toPane(route, 'move', held.dy)
      return
    }
    stroke = held.up === undefined ? asked.otherwise : undefined
    if (asked.otherwise === 'nowhere') {
      skipped('not on screen')
      return
    }
    // A hand's pace, and no address: once per stroke whose pane was not on screen.
    log(`[device] scroll · ${adapter.id} · not on screen`)
    if (held.down) toWindows('down', 0, 0)
    if (held.dy !== 0) toWindows('move', held.dy, held.velocity)
    if (held.up !== undefined) toWindows('up', 0, held.up)
  }
  const routeScroll = (phase: 'down' | 'move' | 'up', dy: number, velocity: number): void | Promise<void> => {
    let route = stroke
    let answer: Promise<void> | undefined
    // A held up ended its stroke too: a frame after it begins a new one, and the older answer is stale.
    if (phase === 'down' || !route || (typeof route === 'object' && 'held' in route && route.held.up !== undefined)) {
      // An older stroke held for its page guard is its pane's lines whatever the answer (routeOf): what it held goes out
      // now, with no page, as the answer it waited on is left behind. One held for Herdr's on screen may be off screen.
      if (typeof route === 'object' && 'held' in route && !route.deciding.adapter.onScreen && !stopped) {
        toPane({ ...route.deciding, lines: createScrollLines(), page: false }, 'move', route.held.dy)
      }
      // Once the devices began to stop, no app is asked or run: a stroke then takes no pane.
      const target = stopped ? 'stopping' : scrollTarget()
      const to = typeof target === 'object' ? routeOf(target) : undefined
      if (typeof target !== 'object') {
        route = stroke = offPane()
        // The frame that chose the route: the stroke's later frames say nothing more.
        if (route === 'nowhere') skipped(target)
      } else if (to) {
        const asked = { deciding: target, held: { down: false, dy: 0, velocity: 0 }, otherwise: offPane() }
        route = stroke = asked
        answer = to.then((answered) => decided(asked, answered))
      } else route = stroke = { ...target, lines: createScrollLines(), page: false }
    }
    if (typeof route === 'object' && 'held' in route) {
      route.held.dy += dy
      if (phase === 'down') route.held.down = true
      if (phase === 'move') route.held.velocity = velocity
      if (phase === 'up') route.held.up = velocity
      // The answer's chain, so a throw on its path is the part's too.
      return answer
    }
    if (phase === 'up') stroke = undefined
    if (route === 'windows') toWindows(phase, dy, velocity)
    // Whole lines, and an up's velocity is not played: the scroll stops where the finger stops. An app that went takes
    // nothing more of the stroke, which never turns to Harness's windows midway, and none once the devices began to stop.
    else if (route !== 'nowhere' && !stopped) toPane(route, phase, dy)
  }

  // A Harness pane's card words, and plain words to a Harness agent, by the core's delivery, which tells whether they
  // reached it as `turns.send` does not (cable/paneDelivery.ts, #4829, #5497). Stopped with the devices.
  const paneDelivery = new PaneDelivery({ turns: core.turns, uuid: randomUUID, after: timerIn('dial'), log })
  /** The name a pane's sentences give its agent: the one the dial lists it by (services/fleetRouter.ts `localAgents`). */
  const paneName = (own: AgentView): string => maskSecrets(core.agents.displayName(own)).text
  // Which Harness pane request rang on which dial, beside dial-needs.json, so a dial told before a restart gets the card
  // back with no ring (#6157).
  const rangFile = new DialRangFile({ file: join(core.dataDir, DIAL_RANG_FILE), after: timerIn('rang'), clock: Date.now, log })
  rangFile.load()
  // Whether a dial's voice message is open, which an update waits for (#6367).
  const voiceOpen = new VoiceOpenFile({ file: join(core.dataDir, VOICE_OPEN_FILE), pid: process.pid, clock: Date.now, log })
  // Chief (devices/harness-pro/docs/chief.md). Its process reaches the devices on their own listener alone, so with none
  // there is no Chief, and no Pro is told of one. It costs nothing until a Pro that has it says hello: its process is
  // started then, and its code read then.
  const chiefLines = chiefStream({
    log,
    opened: () => part.call('chief', () => {
      chief.came()
      chiefSharing.chiefCame()
      chiefHeld.came()
    }),
    ended: () => part.call('chief', () => {
      chief.went()
      chiefSharing.chiefWent()
    }),
  })
  const voiceWatch = new VoiceWatch({
    voice: deps.chief?.voice ?? (async () => (await import('../chief/model.js')).voiceAccess(log, (options) => core.account.accessToken(options))),
    changed: (isOut, until) => part.call('chief', () => chief.isOut('voice', isOut, until)), wanted: () => chief.hasPro, log,
  })
  // What Chief says while the service of its voice is away.
  const keptVoice = new KeptVoice({
    folder: join(core.dataDir, CHIEF_VOICE_FOLDER), log, voice: () => voiceWatch.access(), opens: () => voiceWatch.opens(),
    voiceId: async () => (await import('../chief/model.js')).VOICE_ID,
    // Whichever they speak next is answered in: a few words were made anew for 1.5 s on a Pro set to Vietnamese (2026-12-31).
    texts: async () => deps.chief?.standby ?? (chief.lang === 'vi' ? [...STANDBY.vi, ...STANDBY.en] : [...STANDBY.en, ...STANDBY.vi]),
  })
  const chief: ChiefDesk = new ChiefDesk({
    lines: chiefLines,
    notes: chiefNotes(join(core.dataDir, CHIEF_NOTES_FILE)),
    // By the name of his folder, a hash.
    face: chiefFace(join(core.dataDir, CHIEF_FACE_FILE), () => { const folder = chiefFolder(core.machine.id(), core.dataDir); return folder && basename(folder) }),
    voice: async () => keptVoice.voice,
    start: (alone) => {
      if (deps.chief) return deps.chief.start(log, alone)
      const running = (async () => {
        if (deps.faults?.has('chief.process')) throw new Error('injected fault: chief.process')
        return (await import('../chief/host.js')).startChiefProcess({ log, alone })
      })()
      running.catch((error: unknown) => log(`[chief] not started · ${errorKind(error)}`))
      return {
        mode: (next) => { void running.then((process) => process.mode(next), () => {}) },
        stop: () => { void running.then((process) => process.stop(), () => {}) },
      }
    },
    connected: () => part.call('chief', () => {
      chiefSharing.proCame()
      void voiceWatch.look()
      keptVoice.greeted()
      void keptVoice.prepare()
    }),
    asked: () => { chiefSharing.proCame(); if (!chief.hasPro) chiefSharing.proWent() },
    left: () => part.call('chief', () => {
      chiefSharing.proWent()
      // Its week counts from now: a Pro plugged in for days was here all that time.
      keptVoice.greeted()
    }),
    here: () => part.call('chief', () => chiefSharing.acted()),
    talking: (is) => part.call('chief', () => chiefSharing.talks(is)),
    mayBegin: () => chiefSharing.mayBegin(),
    wakeDisplay: createDisplayWake(log),
    look: () => voiceWatch.look(),
    soon: () => chiefLine.warm(),
    volumes: { of: (pro) => chiefSharing.volumeOf(pro) ?? LEVEL_MAX, set: (pro, level) => chiefSharing.setVolume(pro, level) },
    quiet: { isQuiet: () => chiefSharing.isQuiet(), told: (until) => chiefSharing.told(until) },
  })
  // What Chief remembers, on every computer of the person's.
  const chiefSharing = createChiefSharing({
    dataDir: core.dataDir, self: () => core.machine.id(), machines, linked, log,
    apps: (isOn) => { void chiefListens(isOn) },
    listen: (isOn, alone) => part.call('chief', () => {
      if (isOn) chief.run(alone)
      else chief.rest()
      holdLane()
    }),
    ask: (machineId, payload, timeoutMs) => laneAsks(fleet)(machineId, 'notice_post', payload, timeoutMs),
    tell: (line) => chiefLines.tell(line),
    without: (body) => chief.without(body),
    forgot: (until) => {
      part.call('chief', () => { chiefHeld.forget(Date.parse(until)); chiefWaits.forget(Date.parse(until)) })
      void chiefAnswers().then((answers) => answers.forget(Date.parse(until)), () => {})
    },
    changed: () => part.call('dial', () => holdLane()),
    volume: (pro) => part.call('chief', () => chief.volumeHeard(pro)),
    over: () => part.call('chief', () => chief.over()),
    // As the open scan and Codex's queue know them, and the accounts the person linked.
    places: () => ({
      claude: [...claudeProjectsRoots(env.CLAUDE_PROJECTS_DIR), ...[...readLinkedPaths(), ...orcaHomes.get().claude].map((home) => join(home, 'projects'))],
      codex: [...codexHomeRoots(env.CODEX_HOME), ...readLinkedCodexHomes(), ...readFormerCodexHomes(core.dataDir), ...orcaHomes.get().codex],
    }),
    quiet: () => part.call('chief', () => chief.quieted()),
  })
  const chiefLine = createChiefLine({
    open: deps.chief?.line ?? ((machineId, asked) => openDaemon({ ...whereFor(undefined), dataDir: core.dataDir }, machineId, undefined, asked)),
    here: () => core.machine.id(),
    isOff: (machineId) => machineId !== core.machine.id() && machines.find(machineId)?.state === 'offline',
  })
  // One no list places is asked of this computer, which knows its own stopped ones, and that there is none.
  const machineOf = (agentId: string): string => fleet?.machineOf(agentId) || core.machine.id()
  // What the core of this computer refused after it had held it is typed as soon as it can be.
  const chiefWaits = new ChiefWaits({
    look: (agentId) => chiefLine.look(core.machine.id(), agentId, Date.now()),
    again: async (send) => (await chiefAnswers()).again(send),
    log,
  })
  /** Whether words wait so on that computer. One that knows nothing of it has none. */
  const chiefWaitsAt = async (machineId: string, agentId: string): Promise<boolean | undefined> => {
    if (machineId === core.machine.id()) return chiefWaits.has(agentId)
    try {
      const { waits, error } = await laneAsks(fleet)(machineId, 'notice_post', { chief: { waits: agentId } }, CHIEF_WAITS_MS)
      return typeof waits === 'boolean' ? waits : knowsNothing(error) ? false : undefined
    } catch (error) {
      return knowsNothing((error as Error).message) ? false : undefined
    }
  }
  const chiefSeen = seenWith((machine, agentId, since) => chiefLine.look(machine, agentId, since), chiefWaitsAt)
  // What an agent did not have yet is followed to its end, over a restart too.
  const chiefHeld = new ChiefHeld({
    file: join(core.dataDir, CHIEF_HELD_FILE), here: () => core.machine.id(),
    look: chiefSeen, tell: (line) => chiefLines.tell(line), log,
    send: (words, id) => chiefSend(words, id),
  })
  // Words for an agent of this computer, from Chief here or on another of the person's: its code is read at the first of them.
  let answering: Promise<ChiefAnswers> | undefined
  const chiefAnswers = (): Promise<ChiefAnswers> => answering ??= import('../cable/chiefAnswer.js').then(({ ChiefAnswers, CHIEF_ANSWERS_FILE }) => new ChiefAnswers({
    file: join(core.dataDir, CHIEF_ANSWERS_FILE),
    refresh,
    place: (agentId, read) => chiefLine.place(agentId, read),
    question: (agentId) => openQuestions.of(agentId),
    asked: (agentId) => Promise.race([openQuestions.soon(agentId), chiefLine.asked(agentId)]),
    asksOutside: (agentId) => cableHost.asksOutside(asListed(agentId)) ?? neverReached(agentId),
    answer: async (agentId, answer) => {
      const became = await chiefLine.answer(agentId, answer)
      // The core tells it closed a second later, and an order then would wait for it.
      if (became?.ok) openQuestions.closed(agentId, answer.requestId)
      return became
    },
    stop: async (agentId) => {
      const inApp = cableHost.appOutside(asListed(agentId))
      if (inApp !== undefined) return { inApp }
      const stop = paneAgent(core.agents, agentId) && await stopTurn({ look: () => chiefLine.look(core.machine.id(), agentId, Date.now()), press: () => core.turns.stop(agentId, 'device') })
      return stop ? { stop } : {}
    },
    words: chiefWords,
    now: Date.now,
    log,
  }))
  /** Chief knows an agent of another app by its conversation, and its source may list it by an id of its own: that one. */
  const asListed = (agentId: string): string => cableHost.runsOutside(agentId) ? agentId : registry.entries().find(({ agent, source }) =>
    source.id !== 'harness' && agent.sessionId !== undefined && observedAgentId(agent.engine, agent.sessionId) === agentId)?.agent.id ?? agentId
  /** One that only its engine's store tells of (cable/hosts/recent.ts) has no process here that words could go to: said before anything is tried. */
  const neverReached = (agentId: string): string | undefined => {
    const one = cableHost.runsOutside(asListed(agentId)) ? undefined : recentTalks?.list().find(({ id }) => id === agentId)
    return one && unreachedInApp(one.name, engineName(one.engine))
  }
  /** The agents of other apps that work on what they said through Chief, each with the id he knows it by: no other end of a turn is told to him. */
  const chiefTold = new Map<string, string>()
  const outsideEnded = ({ agent }: HostEntry, text: string, isFailed = false): void => {
    const known = chiefTold.get(agent.id)
    if (known !== undefined) chiefLines.tell({ outside: { agent: known, name: agent.name, at: new Date().toISOString(), text, ...(isFailed && { failed: true }) } })
  }
  const chiefWords = createChiefWords({
    // Words its app holds are told of as a dial's are, to Chief.
    outside: (agentId, text, ended, rests) => !cableHost.runsOutside(asListed(agentId)) ? undefined : rests ? { ok: false, message: REASONS.busy } : (async () => {
      const listed = asListed(agentId), sent = await cableHost.sendChiefs(listed, text, { device: 'chief', say: (line) => {
        const end = endOf(line)
        if (!end) return
        if (end.ok) chiefTold.set(listed, agentId)
        ended(end)
      } })
      // What it answers is told once it has them: the turn that ends before that is another's.
      if (sent.ok && !sent.queued) chiefTold.set(listed, agentId)
      return sent
    })(),
    ended: (id, end) => chiefHeld.ended(id, end),
    // As the dial's plain words to a pane (`paneSend`), but answered once it is known what became of them.
    pane: (agentId, text, rests, fate) => {
      const own = paneAgent(core.agents, agentId)
      // By its screen: the core's `activity` answers this process nothing (services/processCoreApi.ts), and one at rest was called busy.
      return own && paneDelivery.deliver(agentId, text, () => chiefSeen(core.machine.id(), agentId, Date.now()), rests, fate).then((became) => {
        if (became.end === 'reached') part.call('notices', () => notices.prompted({ agentId, keys: noticeKeys(own) }, 'dial'))
        return became
      })
    },
    elsewhere: (agentId, text) => chiefLine.say(agentId, text),
    waits: chiefWaits,
  })
  const chiefSend = createChiefSend({
    here: () => core.machine.id(),
    machineOf,
    machine: (machineId) => {
      const known = machines.find(machineId)
      return { name: known?.name || 'Its computer', off: known?.state === 'offline' }
    },
    take: async (send) => (await chiefAnswers()).take(send),
    ask: (machineId, chief, timeoutMs) => laneAsks(fleet)(machineId, 'notice_post', { chief }, timeoutMs),
    look: (machineId, agentId, since) => chiefLine.look(machineId, agentId, since),
    plain: async (agentId, text) => (await fleet?.sendTurn(agentId, text))?.ok === true,
    press: async (agentId) => await fleet?.stopTurn(agentId) === true,
    question: (agentId) => openQuestions.of(agentId),
    answer: async (agentId, { requestId, answers }) => await fleet?.answer(agentId, requestId, answers) === true,
    follow: ({ id, agentId, text, machine }, { at, said }) => chiefHeld.follow({ id, agentId, words: text, at, said, ...(!(machine === core.machine.id() && cableHost.runsOutside(asListed(agentId))) && { machine }) }),
    wait: (words) => chiefHeld.wait(words),
    waits: (agentId) => chiefHeld.waits(agentId),
    taken: ({ agentId, decision }) => part.call('chief', () => {
      rung((rings) => rings.acted(agentId))
      fleet?.spokeTo(agentId)
      chief.talked(agentId)
      chief.sent(decision)
    }),
    log,
  })
  const cableHost = new DaemonCableHost({
    ...(deps.listen && { chief }),
    rang: rangFile,
    // The cloud harnesses too, where the core offers them: tiles on the desk the dial walks like any other.
    sessions: () => [...core.agents.advertised(), ...core.agents.cloud?.() ?? []],
    scanLearnsApps: scanLearnsApps(apps.platform),
    refresh,
    displayName: (session) => core.agents.displayName(session),
    appFocus: () => focus.voice ?? undefined,
    // The line is the core's (Claude Code's spinner label, Codex's status label or a cloud agent's activity) or an outside
    // agent's wait, which says what its prompt asks: either can hold a key, masked whole here, the one place the dial reads
    // it from. `action` comes masked from the recaps.
    activityText: async (agentId) => {
      const line = outsideLine(agentId)
      const text = line === undefined ? await core.agents.activityText(agentId) : line
      return text && maskSecrets(text).text
    },
    // The footer and its timer from the core; the agent's own latest sentence from the cards already seen here.
    activitySnapshot: async (agentId) => {
      const line = outsideLine(agentId)
      if (line !== undefined) return line ? { text: maskSecrets(line).text } : null
      const reading = core.agents.activitySnapshot
        ? await core.agents.activitySnapshot(agentId)
        : await core.agents.activityText(agentId).then((text) => text ? { text } : null)
      const masked = reading && { ...reading, text: maskSecrets(reading.text).text }
      const action = latestUpdate.get(agentId)
      return masked && action ? { ...masked, action } : masked
    },
    machineName: () => core.machine.name(),
    machineId: () => core.machine.id(),
    computerId: () => core.machine.computerId(),
    signedIn: () => core.account.signedIn(),
    accessToken: (opts) => core.account.accessToken(opts),
    environment: () => core.account.environment(),
    transcribe: deps.transcribe,
    watching: (on) => {
      core.clients.dialWatching(on)
      // Before the scan the attach starts, so that scan finds the dial recorded; and before each editor's pass, which
      // reads it.
      if (on && skill) part.call('skill', () => skillPassed(skill.attached()))
      if (on && vscodeSetup) part.call('vscodeExtension', () => vscodeSetup.pass())
      if (on && cursorSetup) part.call('cursorExtension', () => cursorSetup.pass())
      if (on && orcaSetup) part.call('orcaPlugin', () => orcaSetup.pass())
      const reads = dialAttached(on)
      // The Needs you rows' kept times wait for their rows from the first attach's reads on (agentsKnown).
      if (on) void reads.then(() => part.call('needs', outsideKnown))
      part.call('dialStream', () => dial.attached(on))
      // Whether an agent outside a pane runs first: an attach with one starts the first-agent clock at once, and a Harness
      // agent starts it at the list's read that follows (refresh).
      count((usage) => {
        usage.agentsPresent(outsideRunning())
        usage.attached(on)
      })
      return reads
    },
    dialShows: (agent) => {
      part.call('dialStream', () => dial.shows(agent))
      count((usage) => usage.shown(cableHost.shownAgentId() ?? null))
    },
    // The core's own doors for a local agent. The fleet's router reaches them the same way; the dial uses
    // these only when it routes by itself, with the fleet off. An agent outside a pane never reaches them: the host shuts
    // each to it, the fleet's way too (cableHost.ts `outside`).
    sendTurn: (agentId, text) => {
      rung((rings) => rings.acted(agentId))
      return core.turns.send(agentId, text)
    },
    // A card's words to a Harness agent in its pane, and plain words to one with a card on the dials, by the core's
    // delivery: it says whether they reached the pane, so a card goes on "reached" alone (#4829). Plain words that reached it
    // are the person's prompt to it, as an outside agent's are at `spoke`, told here as the delivery says so: a `turn.send`
    // frame is told no `spoke`, so nothing kept for a later one could be taken for other words. Plain words to one with no
    // card go by the delivery too, answered at once as `turns.send` answered them, and the device told later only when they
    // did not reach the pane (#5497).
    paneSend: (agentId, text, what, tell) => {
      const own = paneAgent(core.agents, agentId)
      if (!own) return undefined
      rung((rings) => rings.acted(agentId))
      // What the core says became of the words is what a voice's count ends by.
      let heard: ((fate: WordsFate) => void) | undefined
      count((usage) => { heard = usage.wordsGiven(agentId) })
      const fate = (said: WordsFate): void => part.call('dialUsage', () => heard?.(said))
      if (what === 'plain' && notices.shown(agentId) === undefined) return paneDelivery.sendTold(agentId, text, paneName(own), tell, fate)
      const sent = paneDelivery.send(agentId, text, paneName(own), fate)
      return what === 'plain' ? sent.then((outcome) => {
        if (outcome.ok) part.call('notices', () => notices.prompted({ agentId, keys: noticeKeys(own) }, 'dial'))
        return outcome
      }) : sent
    },
    // The USB dial's press (#6252).
    stopTurn: (agentId) => core.turns.stop(agentId, 'device'),
    answer: (agentId, requestId, answers) => core.questions.answer(agentId, requestId, answers),
    answerReviewed: (answer) => core.questions.answerReviewed(answer),
    // Told by the host for each answer on the dial, the fleet's route too, which never reaches the doors above.
    answered: (agentId, requestId, rows) => {
      rung((rings) => rings.acted(agentId))
      count((usage) => {
        usage.used()
        if (rows.length > 0 && permissionsOpen.get(agentId) === requestId) usage.pressed(rows.every(declines) ? 'deny' : 'allow', agentId)
        usage.answeredOnDial(questionWait(agentId, requestId))
      })
    },
    recent: (agentId, n) => core.turns.recent(agentId, n),
    recentAsks: (agentId) => core.turns.asks(agentId),
    runtimeProfile: (session) => core.agents.runtimeProfile(session),
    updateAgent: (agentId, model, effort) => core.agents.setRuntime(agentId, model, effort),
    listModels: async (agentId) => core.agents.runtimeModels(agentId),
    // Each of these is for the windows on this computer alone: they describe a hand at this desk, not a
    // change in what the machine is doing, and the cloud web audience may be sitting at another computer.
    // A notification tap asks for a tile of its OWN (see CableHost.openAgent). `reason` rides along only
    // when the dial gave one ('question'): the window then brings the agent forward rather than opening a
    // tab, and an older window that does not know the field opens one as before.
    opened: (machineId, agentId, reason) =>
      core.clients.sendLocal({ type: 'dial_open', payload: { machineId, agentId, ...(reason ? { reason } : {}) } }),
    // A person's tap on an agent, a notice's "In <app>" among them, is use of the dial, and the person answering on the dial
    // what that agent waits on: the card the dial shows of it. That card stays on the dial's face of that agent until the
    // agent closes it. On a dial that says `needs` it names its row, and answers what that one waits on alone.
    tapped: (agentId, rowId) => {
      failureOpened(agentId)
      stoppedGone(agentId, 'opened')
      rung((rings) => rings.acted(agentId))
      count((usage) => {
        usage.used()
        if (rowId !== undefined) return rowTapped(usage, agentId, rowId)
        usage.tapped(agentId)
        const card = notices.shown(agentId)
        if (card) usage.waitEnded(noticeWait(agentId, card), 'answered')
      })
    },
    // A dial older than `needs` was told a pane's stop mid-turn by the agent that died: its tap goes to the shell (#5545).
    tapOpens: (agentId) => needs.stoppedOf(agentId),
    noticeFrom: (agentId) => notices.from(agentId) ?? remoteFrom(agentId),
    elsewhere: (agentId, rowId) => remoteWhere(agentId, rowId),
    newsKept: (agentId) => !quotaEnds.has(agentId) && (notifyMode.get() !== 'you' || failedLast.has(agentId)),
    // Newest first, as the window's unread is.
    failedRows: (needs) => [...failedLast].reverse().filter(([agentId, { opened }]) => !opened && !(needs && quotaEnds.has(agentId)))
      .map(([agentId, { text }]) => ({ agentId, text })),
    // A caller no list holds has no face on the dial to ask on, and with no session its next turn is never heard: kept,
    // its card would stay pinned until the devices restart. The tap is that card's end, as its leaving would be, but on a
    // dial whose ✕ ends it (#6459). Only a card its notice found no list for (`who`): a router that has read no list yet,
    // as while the fleet is unavailable, finds no machine for a Harness agent either, whose card waits for its agent to
    // close it.
    tappedUnlisted: (agentId, rowId, clears) => {
      let own = false
      part.call('notices', () => { own = notices.tapped(agentId, rowId, clears) })
      if (own) count((usage) => usage.openUnlisted())
      return own
    },
    // The notices and the waits are questions only the devices ask: what is unread replaces the dial's whole drawer,
    // which holds them too.
    noticeRows: () => {
      const machineId = core.machine.id()
      return [...notices.rows(machineId),
        ...[...shown].map(([agentId, { line }]) => ({ agentId, machineId, question: true, text: line })),
        ...remoteDrawer()]
    },
    needRows: () => needRows(),
    // ✕ on a dial (docs/plans/2026-12-11-pro-needs-ignore-design.md): the desk and the rows alone, nothing to the agent.
    // No reminder.closed: that is the agent's own `--done`, its look at its list (the leader, 2026-12-11). Counted only
    // when this press cleared it, so a second press, or another dial's, counts nothing.
    needsIgnore: (id, kind) => {
      let cleared = false
      // Read before it goes.
      const agentId = needRows().find((row) => row.id === id)?.agentId
      if (REMOTE_ROW_ID.test(id)) cleared = remoteIgnored(id)
      else if (kind === 'card') part.call('notices', () => { cleared = notices.ignored(id) })
      else cleared = rowIgnored(id, kind)
      if (cleared) {
        count((usage) => {
          usage.needsIgnored(kind)
          usage.pressed('dismiss', agentId)
        })
      }
      return cleared
    },
    needsPick: (id, key) => REMOTE_ROW_ID.test(id) ? remotePick(id, key) : menuPickedHere(id, key),
    // A source that lists agents runs only beside the observed one.
    wordsOut: (agentId, what) => observed!.wordsOut(agentId, what),
    notificationRead: (machineId, agentId, readToken) =>
      core.clients.sendLocal({ type: 'dial_notification_read', payload: { machineId, agentId, readToken } }),
    forked: (machineId, agentId, sourceAgentId) => core.clients.sendLocal({ type: 'dial_forked', payload: { machineId, agentId, sourceAgentId } }),
    // The dial's Fork: the same path the window's `agent_fork` takes, then `forked` above lands on it.
    forkAgent: (agentId) => core.agents.fork(agentId),
    focused: (machineId, agentId) => core.clients.sendLocal({ type: 'dial_focus', payload: { machineId, agentId } }),
    // The outcome only: never the agent, its session or its terminal.
    swiped: (outcome) => log(`[device] swipe · ${outcome}`),
    // A hand's turn alone: the session drops a greet's own focus and a landing's echo before this.
    turned: () => {
      noteMove()
      count((usage) => usage.used())
    },
    localFollowed: (cause, outcome) => {
      // The latest follow is the person's latest move: a chat's prompt still waiting for Orca's list is older. One for the
      // agent already shown is no move: an app re-sending the focus it has.
      if (cause !== 'prompt' && outcome !== 'shown') chatPrompt = undefined
      const line = FOLLOWED[cause === 'attach' ? attachAsk : cause][outcome]
      if (line) log(line)
    },
    swarmSelected: (swarmId) => core.clients.sendLocal({ type: 'dial_swarm', payload: { swarmId } }),
    // Guarded as a notice into the dial is: a throw on the scroll path (a window's stream) is logged, never the session's.
    scrolled: (phase, dy, velocity) => {
      // A stroke is use once, at its start: its moves come many a second.
      if (phase === 'down') count((usage) => usage.used())
      part.call('dial', () => routeScroll(phase, dy, velocity))
    },
    // Gestures stay at this desk. The device inventory and its settings also reach the owner's other
    // machines, through the encrypted device-management event.
    dialStatus: (status) => {
      revision++
      part.call('dialUsage', () => accountUsage.dials(status.devices ?? []))
      sayStatus(status)
      core.clients.devicesChanged({ status, revision })
    },
    dialHeard: (heard) => part.call('dialUsage', () => accountUsage.heard(cable.dialNow(), heard)),
    slept: (from, to) => part.call('dialUsage', () => accountUsage.slept(from, to)),
    // Words spoken on the overview belong to whichever agent the window's palette picks.
    routeInWindow: (text, cmd) => windowRouter.ask(text, cmd),
    selectPassage: (command) => windowSelection.command(command),
    clearSelection: () => windowSelection.cancel(),
    visit: (command) => windowVisit.command(command),
    clearVisit: () => windowVisit.cancel(),
    form: (command) => windowForm.command(command),
    clearForm: () => windowForm.clear(),
    log: (line) => log(`[cable] ${line}`),
    // Which machine an agent is on, and getting there: the fleet's router, guarded. Null when it never
    // started; a member that fails answers "unavailable", and the host routes this computer by itself.
    fleet: () => fleet,
    pets: () => pets,
    // The app a dial that says appFilter shows (cable/hosts/appFilter.ts). Each line is a measure, read from the log as the
    // notify tally is: a cause, never the app or an agent.
    appSwitched: (cause) => {
      log(`[device] app filter: switched · ${cause}`)
      // After the list read that found it (an app emptying is found inside one), never from within it: the new ring goes
      // to every dial, and its agents mid-turn, which the dial has heard nothing of, are told again.
      queueMicrotask(() => {
        part.call('dial', () => cable.syncAgents())
        part.call('dial', remind)
      })
    },
    // The settle of the app in front: the Claude app's turns the dial to the session it last attached
    // (docs/specs/2026-11-15-dial-claude-app-follow.md), and any app's judges the tab report waiting on it. Each
    // guarded on its own: the filter drops what this answers, so a follow that rejects would go unseen, and one that throws
    // would cost the other its settle.
    appSettled: (app) => {
      if (app === 'claude') part.call('dial', claudeSettled)
      if (app === 'orca' && observed) part.call('orca', () => orcaSettled(observed))
      // Orca in front is where its chats matter, and where the person may just have made one (decided 3).
      if (app === 'orca' && orcaChats) part.call('orca-chat', () => readChats(orcaChats))
      // Orca is often not running at the start or the attach: its coming to the front is the pass's next chance.
      if (app === 'orca' && orcaSetup) part.call('orcaPlugin', () => orcaSetup.pass())
      // Behind another app cmux's log was not read: the read as cmux comes forward catches up.
      if (app === 'cmux') part.call('cmux', () => cmuxRead(true))
      part.call('dial', () => tabSettled(app))
      part.call('dial', () => threadSettled(app))
      part.call('dial', () => editorSettled(app))
      // Before the poll reads it: the person coming back to an app is on whichever tab its next report names, or
      // terminal its next focus does.
      part.call('dial', () => {
        for (const tabApp of lastTabs.keys()) if (tabApp !== app) lastTabs.delete(tabApp)
        for (const editor of editorClients.keys()) if (editor !== app) editorClients.delete(editor)
      })
      part.call('pane', () => {
        paneFocusFailing = false
        placeFails.clear()
        checkPaneFocus()
      })
    },
    appPicked: () => {
      count((usage) => usage.used())
      log('[device] app filter: picker')
    },
    // A pick that leaves the dial's ring as it was says why in fixed words (PM, 2026-11-20): the answer only, never the app.
    appPickKept: (answer) => log(`[device] app filter: pick · ${answer}`),
    // A pick on the dial brings its app to the front, on macOS and, through their raise, on Linux and Windows
    // (docs/plans/2026-11-16-dial-pick-brings-app-design.md).
    // A measure: the outcome, never the app; a pick with nothing to bring, or replaced by a later one, ran nothing.
    appBrought: bring && ((app) => {
      void bring(app).then((outcome) => { if (outcome) log(`[device] app filter: bring · ${outcome}`) })
    }),
    // A pick of tmux's or herdr's page brings the landed agent's app: the same measure, with `none` when no agent there
    // has one (docs/plans/2026-11-26-dial-mux-host-pages-design.md, Measures).
    appPickBrought: (outcome) => log(`[device] app filter: bring · ${outcome}`),
    appDialFront: () => log('[device] app filter: front · dial'),
    // A tap on a Harness agent with no window starts Desktop, on macOS and, through its launcher, on Windows
    // (docs/specs/2026-11-15-device-wave1-checks.md, F2).
    launchDesktop: opener.desktop,
    // A measure: the app's name only.
    desktopTimedOut: () => log('[device] open · harness · no window'),
    voiceEnded: (end) => {
      // Words that reached its agent are the person's act on what it rang.
      if (end.outcome === 'sent' || end.outcome === 'draft_sent') {
        rung((rings) => rings.acted(end.agentId))
        part.call('chief', () => chief.talked(end.agentId))
      }
      count((usage) => usage.voiceEnded(end))
    },
    voiceOpen: (dial, forMs) => voiceOpen.set(dial, forMs),
    // The dial's words that reached an agent outside a pane are the person's prompt to it as they arrive (Ken, 2026-12-07):
    // words held behind its turn or steered into it start none for its hook to tell. Found by its session's keys, as its
    // notice found it. Never a Harness agent's here: its words that went by the core's delivery were told as they reached it
    // (paneSend, #4829), and `turns.send` answers ok whatever came of the words, and its turn's start is the prompt, so words
    // sent that way close nothing, not even a card it took over, back from a restart, that its session rang outside the pane
    // (cable/notices.ts `notify`).
    spoke: (agentId) => part.call('notices', () => {
      if (core.agents.advertised().some((own) => own.agentId === agentId)) return
      const entry = outsideEntries().find(({ agent }) => agent.id === agentId)
      notices.prompted({ agentId, keys: entry ? noticeKeys(entry.agent) : [] }, 'dial')
    }),
    // A quota stop's row is the desk's own, its claim the cards' (#5343); another computer's card's is that computer's.
    replyPin: (id, agentId) => QUOTA_ROW_ID.test(id) ? needs.quotaPin(id, agentId)
      : REMOTE_ROW_ID.test(id) ? remotePin(id, agentId) : notices.pin(id, agentId),
    sendReply: (pin, words, tell) => REMOTE_ROW_ID.test(pin.id) ? remoteReply(pin, words) : replySends.voice(pin, words, tell),
    clarify: async (id, tell) => {
      const sent = await replySends.clarify(id, tell)
      if (sent.ok) {
        count((usage) => usage.pressed('clarify', sent.agentId))
        part.call('outside', () => outsideList?.clarified(sent.agentId))
      }
      return sent
    },
    openEnded: (agentId, end) => count((usage) => usage.opened(agentId, end)),
    // With a window open, the tab or the shown app's ring: a measure as `switched` is, a view and a cause, never an app.
    // After the list read that can turn it, as a switch: every dial gets its tabs and list at once, the outside agents'
    // questions are asked or closed by the gate, and on a ring its agents mid-turn are told again.
    appView: (view, cause) => {
      log(`[device] app filter: view ${view} · ${cause}`)
      queueMicrotask(() => {
        part.call('dial', () => cable.viewChanged())
        part.call('dial', showWaits)
        if (view === 'apps') part.call('dial', remind)
      })
    },
    // The settle of the app in front: a filter that throws costs the devices nothing, and the devices stopping cancels it.
    appTimer: timerIn('dial'),
  })
  /** A host's dialog reads through its adapter: its panes by tty or window, its screen in SCREEN_BOUNDS, and a tap's focus
   *  through the copy in `adapters` the dial's own taps go through, so the focus poll takes it as the dial's move. */
  const adapterHost = (adapter: { id: string; dialogPanes: DialogHost['panes']; readScreen?: HostAdapter['readScreen'] }): DialogHost => {
    const noted = adapters.find(({ id }) => id === adapter.id)!
    return {
      panes: (found) => adapter.dialogPanes(found),
      read: (pane) => adapter.readScreen!(pane, SCREEN_BOUNDS),
      focus: (pane) => noted.focus(pane),
    }
  }
  /** A Claude Code or Codex at a startup dialog in the person's own tmux, WezTerm, kitty or herdr, which no hook told of
   *  (#5624, docs/plans/2026-12-17-startup-dialogs-outside-pane-design.md): read after each open scan (readOutside), behind
   *  the observed agents' switch, where the scan learns terminals (macOS and Linux). Its row rings as a Harness pane's
   *  dialog does, and a tap on it opens the pane through the look (`kept`, #5545's route). */
  const dialogs: DialogLook | null = scan && observed && herdr && scanLearnsApps(apps.platform) ? new DialogLook({
    // The open scan's own list: the look runs no `ps` listing of its own.
    processes: deps.dialogs?.processes ?? (() => scanList),
    // Harness's own agents too, whose engines the core knows: tmux would say each pane is Harness's only after a read of
    // its terminal and a listing.
    listed: () => {
      const pids = new Set(observed.listedPids())
      for (const { processIdentity } of core.agents.live()) if (processIdentity) pids.add(processIdentity.pid)
      return pids
    },
    codexClientUnknown: () => observed.codexClientUnknown(),
    // herdr's agents with no session herdr lists itself: one another source holds by its pane is that source's.
    herdr: (): HerdrCandidate[] => registry.entries().flatMap(({ agent, source }) =>
      source === herdr && agent.sessionId === undefined && (agent.engine === 'claude' || agent.engine === 'codex')
        ? [{ agentId: agent.id, engine: agent.engine, pane: herdr.paneAt(agent.id)!, working: agent.state === 'working' }] : []),
    // Each host's failure is that host's alone: the look takes a rejection as a read that failed (dialogLook.ts).
    herdrRead: deps.dialogs?.herdrRead ?? ((pane) => herdrAdapter.readScreen!({ adapter: herdrAdapter.id, id: pane }, SCREEN_BOUNDS)),
    tty: deps.dialogs?.tty ?? readTtyName,
    hosts: deps.dialogs?.hosts ?? { tmux: adapterHost(tmux), wezterm: adapterHost(wezterm), kitty: adapterHost(kitty) },
    ring: (agentId, requestId, line, kind) => log(`[dialogs] ${kind} · ${dialogRang(agentId, requestId, line, kind).said}`),
    clear: (agentId, requestId) => {
      needs.paneClosed(agentId, requestId)
      needsChanged()
    },
    now: Date.now,
    log,
  }) : null
  // What the dial lists with no window, or with one in the apps view: this computer's harness agents, and the ones outside
  // a pane unless switched off. The dialog look lists none, and keeps the process behind each of its rows for a tap.
  const sources = [cableHost.harness, observed, herdr, hcSource, cmuxSource, opencode, claudeAppSource, codexAppSource, orcaChats, ctermSleeping, dialogs].filter((source) => source !== null)
  const registry = new HostRegistry(sources, (source) => source === herdr ? !isScanChiefs()
    : source === cableHost.harness || source === observed || source === dialogs || !areAppsChiefs())
  cableHost.setRegistry(registry)
  /** Every agent outside Harness there is, for Chief's list. */
  const everyone = (copy: ObservedSource) => new HostRegistry([...sources.map((source) => source === observed ? copy : source),
    { id: 'recent', list: () => recentTalks?.list() ?? [], capabilities: () => ({ status: false, voice: false, focus: false, answer: false }) }])
  // The dial's log lives with the app's, one file a day (dialLog.ts). The old unbounded `dial.log` in the
  // data folder is cut down to a pointer, for anyone with a bookmark.
  const legacyDialLog = join(core.dataDir, 'dial.log')
  if (existsSync(legacyDialLog)) {
    try { writeFileSync(legacyDialLog, `moved to ${join(deps.logsDir, 'dial-YYYYMMDD.log')}\n`) } catch { /* best effort */ }
  }
  const cable = new CableFleet(deps.Session ?? CableSession, cableHost, deps.logsDir, DialLog, {
    serials: deps.dialSerials,
    verdicts,
    faults: deps.faults,
    ...testDialDiscovery(deps.testDialPort),
    // The fleet tells the dock on every scan, so one after a late listener opens the Eye.
    eye: eye && {
      seen: (ports, open) => { if (listenerOpen) eye.dock.seen(ports, open) },
      judged: (port) => eye.dock.judged(port),
      forget: (port) => eye.dock.forget(port),
    },
    ...deps.cable,
  })

  /** What the turn's shell results add up to (tests, commits), told to the dial just before the turn ends. */
  const stats = new TurnStats()

  const readUsage = deps.readUsage ?? (async (agentId: string) => {
    const usage = await core.usageFresh?.(agentId)
    return usage ? { input: usage.inputTokens, cached: usage.cachedTokens, output: usage.outputTokens } : null
  })
  type Reading = { input?: number; cached?: number; output?: number } | null
  /** Each agent's reading from when its turn started, until the turn ends. */
  const starts = new Map<string, Promise<Reading>>()
  /** When each agent's turn began (the first `processing`), for the summary's duration. */
  const began = new Map<string, number>()
  /** The turn that just ended, kept for the `summary` that follows its `done`. */
  const ended = new Map<string, { durationS: number | null; stats: TierInput['stats'] }>()
  const TOKENS_WAIT_MS = 2000
  const MAX_TOKENS = 50_000_000
  const settle = (p: Promise<Reading>): Promise<Reading> => p.catch(() => null)
  /** Input without cache reads (the usage cache's inputTokens includes them; cache creation stays, it is new
   *  input). Unknown when cached is, so an inflated number is never shown. */
  const fresh = (r: Reading): number | undefined =>
    typeof r?.input === 'number' && typeof r.cached === 'number' ? r.input - r.cached : undefined
  const diff = (a: number | undefined, b: number | undefined): number | undefined =>
    typeof a === 'number' && typeof b === 'number' && b - a >= 0 && b - a <= MAX_TOKENS ? b - a : undefined
  /** The tokens this turn used: the end reading minus the start one, or nothing when either is missing, the
   *  difference is out of range, or the fresh read takes over 2 s (the turn's end never waits longer). */
  const turnTokens = async (agentId: string, start: Promise<Reading>): Promise<Pick<TurnStatsFields, 'tokensIn' | 'tokensOut'>> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const [from, to] = await Promise.race([
        Promise.all([settle(start), settle(readUsage(agentId))]),
        new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), TOKENS_WAIT_MS) }),
      ]) ?? [null, null]
      const tokensIn = diff(fresh(from), fresh(to)), tokensOut = diff(from?.output, to?.output)
      return { ...(tokensIn === undefined ? {} : { tokensIn }), ...(tokensOut === undefined ? {} : { tokensOut }) }
    } finally { clearTimeout(timer) }
  }

  // ── whether the person is with an agent (docs/plans/2026-11-26-needs-you-right-design.md, Part 2) ────────────
  //
  // Read for an outside agent's ordinary turn end (rule:present) and for whether a ring's clear was the person's (the ring
  // counts), never to quiet a need (Ken, 2026-12-15, #5489). Read from what the devices already hold, with no wait.
  // Anything unknown is not present, and rings as before.
  /** Each outside agent's last prompt by the person, or by the dial for them, on the monotonic clock, oldest first. */
  const prompted = new Map<string, number>()
  /** At most PRESENT_MS before [now], and not after it. */
  const recent = (at: number | undefined, now: number): boolean => at !== undefined && at <= now && now - at <= PRESENT_MS
  /** The person prompted it lately, its own app is known and is the one in front, and the dial that moved last shows it:
   *  of five agents in one app, only the one the person is on. */
  const outsidePresent = ({ agent }: HostEntry): boolean => recent(prompted.get(agent.id), monotonic())
    && !agent.appPending && agent.app !== UNKNOWN_APP && cableHost.latestFront() === agent.app
    && cableHost.shownAgentId() === agent.id

  // ── whether an agent rang the dial in this turn (docs/plans/2026-11-26-needs-you-right-design.md, Part 5) ─────────────
  //
  // A turn that ends on a question gets a second look only when its agent rang no notice in it. The turn starts at its
  // mark: a Harness agent's first card of a turn, as who started that turn only the core knows (dispatch), and an outside
  // agent's prompt by the person or the dial (port.observed). Neither `began` nor `prompted` can say it: an outside
  // agent's `began` starts again at another session's message, and `prompted` is deleted by one. Nor can a pending card:
  // it may be left from an earlier turn.
  /** At most this many agents, the oldest out first: one id each, no time and no text. */
  const RANG_MAX = 64
  /** Marks `agentId` newest in `marks`, dropping the oldest past RANG_MAX. */
  const markNewest = (marks: Set<string>, agentId: string): void => {
    marks.delete(agentId)
    marks.add(agentId)
    if (marks.size > RANG_MAX) marks.delete(marks.values().next().value as string)
  }
  /** The agents that ran `harness device notify` since their turn's mark. */
  const rangThisTurn = new Set<string>()
  /** It rang, whatever the notice desk answered: shown, limited or no dial. */
  const noteRang = (agentId: string): void => { markNewest(rangThisTurn, agentId) }
  /** Its turn's mark, or it left (session-end, agent_deleted): what it rang or closed before is not this turn's. A Harness
   *  agent's continuation after its reminder is no new turn for the reminder (remindedHarness). */
  const clearRang = (agentId: string): void => {
    rangThisTurn.delete(agentId)
    const at = remindedHarness.get(agentId)
    remindedHarness.delete(agentId)
    if (at === undefined || monotonic() - at >= CONTINUE_QUIET_MS) reminder.turnMarked(agentId)
  }

  // ── the reminder of its open cards at a stop (docs/plans/2026-12-08-dial-needs-list-design.md, section 2) ─────────────
  //
  // The agent keeps its list of needs: at a stop where it neither rang nor closed a card since its turn began, it is
  // reminded of its open waiting and plain cards, at most once in 30 minutes (cable/noticeReminder.ts), so no model reads
  // its words. Its turn begins at a Harness agent's first card (clearRang) and at any start of an outside agent's turn,
  // whoever started it (port.observed): unlike the ask nudge's mark, which only the person's prompt sets. In memory: a
  // restart forgets it, so at worst one reminder more.
  const reminder = new NoticeReminder({
    now: monotonic,
    counted: (what) => count((usage) => {
      if (what === 'reminded') usage.noticeReminded()
      else if (what === 'closed') usage.noticeReminderClosed()
      else usage.noticeReminderRang()
    }),
  })
  /** The Harness agents reminded at their last stop, at most RANG_MAX, the oldest out. Claude Code's reader ends a Harness
   *  agent's turn before its Stop hook runs, so the continuation a reminder sends it on starts with a first card, a turn
   *  mark (dispatch), yet it is the turn after the reminder, whose closes and rings are what the reminder is counted by.
   *  Its next stop's report ends it, as a Codex continuation goes on in the turn its stop left open, with no mark. Kept
   *  with when it was reminded (monotonic): a reminder the engine never took (its hook past its 300 ms, or killed) starts
   *  no continuation, so a first card CONTINUE_QUIET_MS after it is the person's next turn, as a yes's `asked` lapses
   *  (nudgeOf). Not needed for an outside agent, whose turn's mark is a prompt hook, which no continuation sends. */
  const remindedHarness = new Map<string, number>()

  // ── whether an agent's card rang in this turn (docs/plans/2026-11-17-dial-one-ring-per-turn-design.md) ───────────────
  //
  // One ring a turn: a card shown in a turn keeps that turn's end silent, never a later one's (#4825). Not Part 5's mark,
  // which an outside agent's own turns keep: Claude Code starts one itself at a background command's end or another
  // session's message, and its end was silent until the person prompted. The turn starts at a Harness agent's first card
  // (dispatch) and at any prompt hook of an outside agent, whoever sent it (port.observed): the hook comes before the
  // engine reads the prompt, so before any card of that turn, and a blocked stop's continuation sends none. The outside
  // agents whose end a card can silence are hooked ones: an end with an answer comes only from the hooks' source and
  // opencode's, whose agents never ring, and an Orca chat names its session only once a hook did.
  /** The agents shown a card since their turn's start, at most RANG_MAX, the oldest out first: one id each, no time and no
   *  text. A limited or no dial notice showed none, and a quiet card sounded none: its turn's end may ring. */
  const cardThisTurn = new Set<string>()
  const noteCard = (agentId: string): void => { markNewest(cardThisTurn, agentId) }
  /** Its turn's start, or it left (session-end, agent_deleted): its card was an earlier turn's ring. */
  const clearCard = (agentId: string): void => { cardThisTurn.delete(agentId) }
  /** A card filed under [from], a caller no list held or an outside entry, at [at], moved to its agent [to]
   *  (cable/notices.ts look): that it rang, showed a card and looked at its list in this turn is its agent's, whose turn's
   *  end and stop read them. Into a Harness agent only when filed since its turn began: the core marks that turn whatever
   *  the devices' copy holds, so a card filed before it is another process's, as Claude Code in another app that rang and
   *  was killed with no session-end, its session resumed in a Harness pane. Carried, that turn's end would be silent and
   *  its stop neither looked at nor reminded. Neither the caller's kind nor the card's id tells it: a Harness agent's own
   *  ring may be filed under an outside entry that still lists its session. An outside agent's turn is marked by its own
   *  prompt hook under the id that holds its session then (callerOf), not by the core: its carry is as it was. */
  const carryTurn = (from: string, to: string, at: number): void => {
    const start = began.get(to)
    if (!outside(to) && (start === undefined || at < start)) return
    for (const marks of [rangThisTurn, cardThisTurn]) if (marks.delete(from)) markNewest(marks, to)
    reminder.moved(from, to)
  }

  // ── once an agent (docs/plans/2026-11-26-needs-you-right-design.md, Part 5) ─────────────────────────────────────────────
  //
  // A yes holds that agent's next one back until the person's next prompt to it (an outside agent's prompt by the person
  // or the dial, never a relayed one), it leaves, or NUDGE_ONCE_MS: an engine or version that does not set
  // `stop_hook_active` on the continuation is still stopped once. A Harness agent's continuation is told by phase, for its
  // rang count (rangInContinuation): `asked` at the yes, `continuing` from its next card, `over` at that one's end, when
  // the once rule alone still holds. The phase is bounded as the outside hold is (observed.ts holdOn): a block the engine
  // never took (its hook killed at its timeout) starts no continuation, so `asked` is over with no card CONTINUE_QUIET_MS
  // after the yes, or after a done heard since (Codex ends its turn after its Stop hook), and no continuation lasts past
  // CONTINUE_MAX_MS from the yes.
  /** At most this many agents, the oldest out first. */
  const NUDGED_MAX = 64
  /** How long a yes holds the next one back with no prompt of the person's. */
  const NUDGE_ONCE_MS = 600_000
  /** The agents said yes to: when (monotonic), how far a Harness agent's continuation has come, when it was last heard of
   *  while asked (its yes, or a done since), the engine said yes to, and whether that yes may still count a notice rung as
   *  its ring (rangInContinuation, noticeShown): its agent's next stop that gets no yes ends that, so a hold its reminder
   *  alone starts within the 10 minutes is the reminder's (nudged). */
  const nudgedAgents = new Map<string, { at: number; phase: 'asked' | 'continuing' | 'over'; heard: number; engine: NudgeAsk['engine']; counts: boolean }>()
  /** Its yes while the once rule holds, its phase as far as its bounds let it come. */
  const nudgeOf = (agentId: string) => {
    const entry = nudgedAgents.get(agentId)
    const now = monotonic()
    if (!entry || now - entry.at >= NUDGE_ONCE_MS) return undefined
    if (now - entry.at >= CONTINUE_MAX_MS || (entry.phase === 'asked' && now - entry.heard >= CONTINUE_QUIET_MS)) entry.phase = 'over'
    return entry
  }
  const noteNudged = (agentId: string, engine: NudgeAsk['engine']): void => {
    nudgedAgents.delete(agentId)
    const at = monotonic()
    nudgedAgents.set(agentId, { at, phase: 'asked', heard: at, engine, counts: true })
    if (nudgedAgents.size > NUDGED_MAX) nudgedAgents.delete(nudgedAgents.keys().next().value as string)
  }
  /** The person's next prompt to it, or it left: its next ask may get a yes. */
  const clearNudged = (agentId: string): void => { nudgedAgents.delete(agentId) }
  /** From a yes until its Harness continuation ends: a notice it rings then is that yes's ring. */
  const nudgeHolds = (agentId: string): boolean => {
    const phase = nudgeOf(agentId)?.phase
    return phase === 'asked' || phase === 'continuing'
  }
  /** A Harness agent's card after its yes: its continuation is under way. An outside agent's is held by its source. */
  const nudgeContinues = (agentId: string): void => {
    const entry = nudgeOf(agentId)
    if (entry?.phase === 'asked' && !outside(agentId)) entry.phase = 'continuing'
  }
  /** Its continuation's end: a notice from here is no longer that yes's ring. Still asked, it is the stop's own done: the
   *  continuation's first card may still come. */
  const nudgeOver = (agentId: string): void => {
    const entry = nudgeOf(agentId)
    if (entry?.phase === 'continuing') entry.phase = 'over'
    else if (entry?.phase === 'asked') entry.heard = monotonic()
  }
  /** A Harness agent's notice rang: the engine of its yes, the first time only, while that yes's continuation lasts. */
  const rangInContinuation = (agentId: string): NudgeAsk['engine'] | undefined => {
    const entry = nudgeOf(agentId)
    if (!entry?.counts || !nudgeHolds(agentId)) return undefined
    entry.counts = false
    return entry.engine
  }

  /** A finished turn the dial rang or listed, for the value counts: a silent one told the person nothing. A failed one so
   *  told rang, its tier decided here or upstream (the ring counts). */
  const announced = (event: DialEvent, tier: Tier): void => {
    if (tier === 'silent') return
    if (tier === 'alert') endRang(event.agentId)
    count((usage) => usage.turnAnnounced(event.agentId))
    if (event.failed === true) failedRing(event)
  }
  /** A failed turn told a dial, for the ring counts (cable/ringCounts.ts): from where its card came, of the kind its words
   *  say. One that carries its quota stop is that row's ring, counted where the row is made (quotaStopped), or on this
   *  computer's dials where another's is shown (remoteRowsChanged): it names the kind alone, so a quiet row rings nothing.
   *  Where no dial here draws rows, another computer's row rang nothing, and its card is the ring (#5683). */
  const failedRing = (event: DialEvent): void => {
    if (!cable.isConnected) return
    const { agentId } = event
    if (event.quota !== undefined) {
      if (event.machineId !== undefined && !cable.wantsNeeds()) return remoteStopRang(agentId, agentId, true)
      return rung((rings) => rings.failedKind(agentId, 'quota'))
    }
    const source = ringRemote(agentId, event.machineId) ? 'remote' : event.from?.source ?? 'harness'
    rung((rings) => rings.failedRang(agentId, source, failedKindOf(event.text, Date.now()), event.from?.present ?? alreadyOnScreen(agentId)))
  }
  /** One card for the dial, in its four calls. A remote machine's and this computer's are the same calls,
   *  so a new kind of card lands on both the day it lands on either. [notice]: its agent held a card as the card came
   *  (toDial), rung in this turn or left from an earlier one. [clarified]: it ends Clarify's turn, which rings nothing
   *  but a failure (Diego, 2026-12-01; Ken, 2026-12-07): its agent was asked to ask again in its own app. */
  const dispatch = (given: DialEvent, notice: 'this turn' | 'earlier' | null, clarified: boolean): void | Promise<void> => {
    // Read again as it is told: a card that came before its row may wait behind its turn's done (TOKENS_WAIT_MS) until
    // after the row was made, when quotaStopped found no end told to stand for.
    const event = quotaMarked(given)
    if (event.kind !== 'processing') latestUpdate.delete(event.agentId)
    // A turn starting or ending says whether its agent's last one failed; a sub-agent's or a restored card is not its turn.
    if (event.kind !== 'done' && !event.subagent) {
      noteTurn(event.agentId, event.kind === 'error' || event.failed === true, event.quota ?? (event.kind === 'error' ? event.text : event.recap || event.text), event.quota !== undefined)
      // Its end as it is told: a quota stop reported after it stands for it (endReplaced). Words of the person that may not
      // have arrived end no turn.
      if (!event.undelivered) endTold(event.agentId, event.kind !== 'processing')
    }
    if (event.kind === 'processing') {
      if (event.update) latestUpdate.set(event.agentId, event.update)
      else latestUpdate.delete(event.agentId)
      if (!began.has(event.agentId)) {
        began.set(event.agentId, Date.now())
        // A Harness agent's turn marks: an outside agent's are its prompts (port.observed).
        if (!outside(event.agentId)) {
          clearRang(event.agentId)
          clearCard(event.agentId)
        }
      }
      // Any card, not only a turn's first: a Codex continuation goes on in the turn its blocked stop left open.
      nudgeContinues(event.agentId)
      void cable.turnStarted(event.agentId, event.text, event.update)
    } else if (event.kind === 'done') {
      const fields = stats.take(event.agentId)
      const at = began.get(event.agentId)
      if (!event.subagent) nudgeOver(event.agentId)
      began.delete(event.agentId)
      ended.set(event.agentId, { durationS: at === undefined ? null : Math.round((Date.now() - at) / 1000),
        stats: { testsPassed: fields.testsPassed, testsFailed: fields.testsFailed, commits: fields.commits } })
      const start = starts.get(event.agentId)
      starts.delete(event.agentId)
      const finish = (tokens: Pick<TurnStatsFields, 'tokensIn' | 'tokensOut'>): void => {
        const all = { ...fields, ...tokens }
        if (Object.keys(all).length) void cable.turnStats(event.agentId, all)
        void cable.turnDone(event.agentId)
      }
      if (!start || !cable.wantsStats()) return finish({})
      return turnTokens(event.agentId, start).then(finish)
    }
    // On screen or a sub-agent's: silent, nobody is asked. A failed turn of the agent itself rings on screen too, a
    // sub-agent's stays silent (Ken, 2026-12-07). Otherwise the tier decides how loudly the dial tells. The tile still
    // updates either way — the recap is what it draws.
    else if (event.kind === 'summary') {
      const { agentId } = event
      const recap = event.recap || event.text
      const onScreen = alreadyOnScreen(agentId)
      const noted = (tier: Tier, rule: string): void => tally(tier, `rule:${rule}`, rule, 0)
      if (event.subagent || (onScreen && event.failed !== true)) { noted('silent', event.subagent ? event.notNews ?? 'subagent' : 'onScreen'); void cable.summary(agentId, recap, event.text, 'silent', event.fullText, event.subagent); return }
      // No device attached (or the serial side disabled): nobody to tell, so the recap never leaves the machine.
      if (!cable.isConnected) { ended.delete(agentId); void cable.summary(agentId, recap, event.text, 'silent', event.fullText, false); return }
      const turn = ended.get(agentId) // a sub-agent's summary leaves the main turn's numbers alone
      ended.delete(agentId)
      // Its agent rang a card in this turn: one ring a turn, and the dial keeps one drawer row an agent, so a summary that
      // rang or listed would replace the card's line. A failed turn still rings
      // (docs/plans/2026-11-17-dial-one-ring-per-turn-design.md).
      if (event.failed !== true && notice === 'this turn') { noted('silent', 'notice'); void cable.summary(agentId, recap, event.text, 'silent', event.fullText, false); return }
      if (clarified && event.failed !== true) { noted('silent', 'clarify'); void cable.summary(agentId, recap, event.text, 'silent', event.fullText, false); return }
      // The person watched an outside agent end: its tile alone, in Needs you too. A Harness agent's keeps `onScreen`.
      const row = outside(agentId)
      if (event.failed !== true && row && outsidePresent(row)) { noted('silent', 'present'); void cable.summary(agentId, recap, event.text, 'silent', event.fullText, false); return }
      const who = cableHost.describe(agentId)
      const needsYou = notifyMode.get() === 'you'
      // Needs you: an ordinary finished turn draws its tile alone, with no drawer row, however its tier was decided.
      const tileOnly = needsYou && event.failed !== true
      // A card from an earlier turn no longer silences an alert turn end (#4825): it rings, and cardBack puts the card's
      // row back, as after a failed turn. A listed one would only take the card's row: it goes silent, under rule:notice.
      const earlier = event.failed !== true && notice === 'earlier'
      // Decided once already, by the recaps (services/recaps.ts) or another machine, for the phone as well: the dial
      // follows it and nobody is asked again, but Needs you is this computer's, so an ordinary turn is lowered here. A
      // card without one (a cloud agent's, a recaps from before) is decided here.
      if (event.tier) {
        const held = earlier && event.tier !== 'alert'
        const lowered = !held && tileOnly && event.tier !== 'silent'
        if (held) noted('silent', 'notice')
        else if (lowered) tally('silent', 'rule:needs-you', 'needs-you', 0)
        else tally(event.tier, 'recaps', 'decided upstream', 0)
        const tier = held || lowered ? 'silent' : event.tier
        announced(event, tier)
        void summaryTold(event, recap, tier).then(() => cardBack(agentId, tier))
        return
      }
      // Returned, so the agent's next card waits behind this one (inOrder): a late recap must not follow turn.started.
      return tierOf({ engine: who?.engine ?? '', recap, durationS: turn?.durationS ?? null,
        stats: turn?.stats ?? {}, subagent: false, onScreen: false, failed: event.failed === true, needsYou })
        .then((d) => d.tier, (): Tier => (tileOnly ? 'silent' : 'list'))
        .then((decided) => {
          // A silent decision was tallied by its own rule.
          const held = earlier && decided === 'list'
          if (held) noted('silent', 'notice')
          const tier = held ? 'silent' : decided
          announced(event, tier)
          void summaryTold(event, recap, tier).then(() => cardBack(agentId, tier))
        })
    }
    else {
      began.delete(event.agentId); ended.delete(event.agentId)
      stats.take(event.agentId) // a failed turn's sums must not leak into the next turn
      starts.delete(event.agentId)
      tally('alert', 'rule:failed', 'turn.error', 0)
      if (cable.isConnected) endRang(event.agentId)
      failedRing(event)
      count((usage) => usage.turnAnnounced(event.agentId))
      // On a quota stop each dial that says `needs` has its agent's Needs you row as the turn's one entry and ends the turn
      // with no card; one whose firmware is older is told the failed turn in the row's words (#5343).
      const told = event.quota !== undefined ? cable.turnError(event.agentId, event.text, event.quota) : cable.turnError(event.agentId, event.text)
      void told.then(() => cardBack(event.agentId, 'alert'))
    }
  }
  /** A turn's end with its [recap], decided at [tier], as each dial is told it: with its quota stop's line where it ended
   *  on one (#5343), as turnError's. */
  const summaryTold = (event: DialEvent, recap: string, tier: Tier): Promise<void> => {
    const { agentId, text, fullText } = event
    return event.quota !== undefined ? cable.summary(agentId, recap, text, tier, fullText, false, event.quota)
      : cable.summary(agentId, recap, text, tier, fullText, false)
  }
  /** A failed turn rings whatever card its agent holds (rule 8), and an alert end whatever card an earlier turn left
   *  (#4825): its recap or error took that agent's drawer row, as the dial keeps one an agent. The card stays on the dial,
   *  so its row goes back over it, after the frame that took it. */
  const cardBack = (agentId: string, tier: Tier): void => part.call('notices', () => {
    if (tier !== 'silent' && notices.pending(agentId)) redrawNotices([agentId])
  })
  /** That agent's quota row takes the place of its turn's end (#5343), with the stop's [line]: one entry and one ring a
   *  stop, on each dial as that dial can (CableSession.quotaReplaced), and that end is the stop's (noteTurn). [ends]: a dial
   *  was told that end; otherwise none was nor is to come. The failed turn an older dial is told there takes the drawer row
   *  of a card its agent holds, which goes back over it, as after any failed turn. */
  const endReplaced = (agentId: string, line: string, row: Parameters<typeof cable.quotaReplaced>[1], ends: boolean): void => {
    endedAt.delete(agentId)
    noteTurn(agentId, true, line, true)
    void cable.quotaReplaced(agentId, row, ends).then(() => cardBack(agentId, 'alert'))
  }
  /**
   * The reply as it streams: a `steps-v1` device shows the agent's latest paragraph, but a text delta arrives every
   * few tokens and the link is lossy. So at most one send per 750 ms per agent, a trailing send of the last text
   * when the window closes, and a flush when the turn ends. Each send is the whole paragraph (clipped by the
   * session), so a lost one is replaced by the next, and the state is one slot per agent: nothing piles up.
   */
  const REPLY_EVERY_MS = 750
  const replies = new Map<string, { sentAt: number; pending: string | null; timer: ReturnType<typeof setTimeout> | null }>()
  const sendReply = (agentId: string, text: string): void => {
    const slot = replies.get(agentId) ?? { sentAt: 0, pending: null, timer: null }
    replies.set(agentId, slot)
    slot.sentAt = monotonic(); slot.pending = null
    inOrder(agentId, () => { void cable.turnReply(agentId, text) })
  }
  const replyText = (agentId: string, text: string): void => {
    const slot = replies.get(agentId)
    const wait = slot ? slot.sentAt + REPLY_EVERY_MS - monotonic() : 0
    if (!slot || wait <= 0) { sendReply(agentId, text); return }
    slot.pending = text
    if (!slot.timer) {
      slot.timer = setTimeout(() => {
        slot.timer = null
        sendReply(agentId, slot.pending as string) // the timer is cleared whenever pending is, so it is set here
      }, wait)
      slot.timer.unref()
    }
  }
  /** The turn ends or restarts, or the agent goes: send what is waiting (when asked to) and forget the window. */
  const endReplies = (agentId: string, flush: boolean): void => {
    const slot = replies.get(agentId)
    if (!slot) return
    if (slot.timer) clearTimeout(slot.timer)
    if (flush && slot.pending !== null) inOrder(agentId, () => { void cable.turnReply(agentId, slot.pending as string) })
    replies.delete(agentId)
  }
  /** A card for an agent whose delayed `done` is still being sent waits behind it, so the dial sees them in order. */
  const queued = new Map<string, Promise<void>>()
  /** Every per-agent send goes through here, so a question or a step of the next turn never overtakes a delayed done. */
  const inOrder = (agentId: string, run: () => void | Promise<void>): void => {
    const behind = queued.get(agentId)
    const next = behind ? behind.then(run, run) : run()
    if (!next) return
    const tail = next.then(undefined, () => {}) // a throwing send must not break the agent's queue for good
    queued.set(agentId, tail)
    void tail.then(() => { if (queued.get(agentId) === tail) queued.delete(agentId) })
  }
  /** A turn's end of an agent whose quota row was just made is that stop's: the row stands for its card, one entry and one
   *  ring (#5343), as for the Codex card the row was read from (toCable). Claude Code's hooks run side by side, so the
   *  plugin's report can come first; the card told first is quotaStopped's. Read as the card comes, since a turn start
   *  before it is told ends the row, and again as it is told (dispatch). A summary so marked is a failed turn's: it is told
   *  as one wherever it is told, on screen or past a card of its turn, as a failure rings under both Notifications
   *  settings. The row of another computer's agent is that computer's, posted here (#5683). */
  const quotaMarked = (event: DialEvent): DialEvent => {
    if ((event.kind !== 'error' && event.kind !== 'summary') || event.subagent || event.undelivered || event.quota !== undefined) return event
    const row = needs.quotaNew(event.agentId) ?? remoteQuotaNew(event.agentId)
    return row ? { ...event, quota: row.line, ...(event.kind === 'summary' && { failed: true }) } : event
  }
  const toDial = (given: DialEvent): void => {
    const event = quotaMarked(given)
    // An engine run again in a shell a stop left takes its place (#5545).
    if (event.kind === 'processing') stoppedGone(event.agentId, 'place')
    // The last streamed text goes out before the turn's end, in the same per-agent order.
    if (event.kind !== 'processing') endReplies(event.agentId, true)
    // Read as the card comes, not as its turn in the queue does: a summary can wait up to 2 s behind its turn's done
    // (TOKENS_WAIT_MS), and the agent may close its card meanwhile, or its next turn start clear what it rang. The card
    // may be from an earlier turn, as a turn start no longer closes a waiting card: only one rung in this turn silences
    // its end (one ring a turn, docs/plans/2026-11-17-dial-one-ring-per-turn-design.md), never every later one (#4825).
    const notice = event.kind !== 'summary' || !notices.pending(event.agentId) ? null
      : cardThisTurn.has(event.agentId) ? 'this turn' : 'earlier'
    // So is the end it may announce: a turn started while the card waits is the agent's next, and spends it.
    if (event.kind === 'summary' || event.kind === 'error') count((usage) => usage.turnEnded(event.agentId))
    // And whether it ends Clarify's turn: the one after it, or before it, may have a card in the queue too.
    const clarified = observed?.clarifyEnd(event.agentId) === true
    inOrder(event.agentId, () => dispatch(event, notice, clarified))
  }

  /** Another machine's agents whose turn runs, from its first `processing` card to its end: no `turn_started` card comes
   *  from there, so that first card is the turn's start a voice to it waits for. */
  const remoteTurns = new Set<string>()
  /** Another computer's agents' questions, the newest of each by the fleet's word, until its `questionClosed`: a card of
   *  that agent from there waits behind it (#5597), as a card here waits behind its agent's question (notices.ts held).
   *  [row]: the id its request gives its Needs you row there (#5683).
   *  [queued]: one its agent queued while it works (#5520): the next queued one is held in its place, as this computer's are
   *  (toCable), until a turn's start it was not said again for. [said]: said again, the same or the next in its place,
   *  since its turn last started, as that computer's watcher does when a turn takes the row over: what keeps it through the
   *  start, so a close lost on the way outlives one turn at most (core review M1).
   *  [early]: that computer closed its row first, so it is over here. Rows and the fleet's word take two ways, each in
   *  order: the fleet's next word of it is older than any row come since, the same prompt asked again among them, whose ids
   *  are the same, and takes none. [machineId]: that computer. */
  type FarQuestion = { row: string; queued: boolean; said: boolean; early: boolean; machineId: string }
  const farOpen = new Map<string, FarQuestion>()
  const farNoted = (agentId: string, far: FarQuestion): void => {
    farOpen.delete(agentId)
    farOpen.set(agentId, far)
    if (farOpen.size > FAR_QUEUED_MAX) farOpen.delete(farOpen.keys().next().value!)
  }
  /** Whether its question is open, as far as either says. */
  const farAsks = (agentId: string): boolean => farOpen.get(agentId)?.early === false
  /** The fleet says a question's close once, unheard with no dial here or from a computer out of reach ([machineId]): one
   *  with no row here, which its computer would close, is forgotten, or it would hold back every later card of its agent.
   *  One still open there whose row the person did not clear is told again as that computer, or a dial here, is back. The
   *  agents they were of, whose cards wait no more. */
  const farUnheard = (machineId?: string): string[] => {
    const rows = new Set(remote.remoteRows().filter(ofQuestion).map(({ agent }) => agent.id))
    const over = [...farOpen].filter(([agentId, far]) => (machineId === undefined || far.machineId === machineId) && !rows.has(agentId))
      .map(([agentId]) => agentId)
    for (const agentId of over) farOpen.delete(agentId)
    return over
  }
  /** [machineId] is out of reach: its cards and rows here close a minute on (RemoteNotices.lost). */
  const remoteLost = (machineId: string): void => {
    const over = farUnheard(machineId)
    if (over.length > 0) remoteSay(over)
    remote.lost(machineId)
  }
  // A remote machine's cards reach the dial through the same calls. The fleet has already noted which
  // machine the agent is on (services/fleet.ts), so a question from it can be named and, tapped, opened.
  fleet?.onEvent((event) => part.call('dial', () => {
    // A `state` event is about the WHEEL, not about a turn — live machine presence, which matters whichever
    // machine is selected. No selection guard on the rest: every machine's agents are on the carousel at
    // once, and dropping a card from one the wheel is not pointed at is what a tile that never leaves
    // "Working…" looks like from the outside.
    if (event.kind === 'state') {
      void cable.syncMachines()
      // A computer shown offline is lost: its cards here close a minute on, unless it is back (#5597). One said ready is not
      // lost by its row, which may be behind. Not back by this word alone either: a change of the live list is said ready
      // under the machine the dial has selected (deviceFleet.ts), whatever that machine's state; its row says that.
      if (event.state === 'offline') remoteLost(event.machineId)
      for (const m of machines.list().machines) {
        if (m.state === 'offline' && !(event.state === 'ready' && m.machineId === event.machineId)) remoteLost(m.machineId)
      }
      return
    }
    remotePlaced(event.machineId, event.agentId)
    // Noted as this computer's cards are, so the Pro's library row says the state the card left rather than idle.
    if (event.kind === 'questionClosed') {
      const { agentId, requestId } = event
      const row = questionRowId(requestId)
      const far = farOpen.get(agentId)
      openQuestions.closed(agentId, requestId)
      cableHost.harness.noteCard(agentId, 'question.close')
      inOrder(agentId, () => { void cable.questionClose(agentId, requestId) })
      if (far?.early) {
        farOpen.delete(agentId)
        return
      }
      questionCloseRung(agentId, row)
      // The close of an older question leaves the newer one open.
      if (far && far.row !== row) return
      farOpen.delete(agentId)
      // Its row goes with it, as on one computer: that computer's own close of it may be lost, or come later. Any row of that
      // agent's question is this one's, as its computer keeps one an agent, under its turn's first queued one's id; of one
      // never heard here, its own alone.
      remote.questionsOver(event.machineId, agentId, (id) => far || id === row ? true : undefined)
      if (!stopHeld(agentId)) remoteStopOver(agentId)
      // The card it held back comes after it.
      remoteSay([agentId])
      return
    }
    if (event.kind === 'question') {
      const { agentId, requestId } = event
      // A command's card as this computer's are (#6063): its own words on the dial, and its answer back in that machine's.
      const questions = dialCommandCard(agentId, requestId, event.questions, event.permission)
      permissionNoted(agentId, requestId, event.permission !== undefined)
      openQuestions.asked(agentId, { requestId, questions: event.questions, permission: event.permission !== undefined, queued: event.queued === true })
      cableHost.harness.noteCard(agentId, 'question')
      // One ring per agent's turn of queued questions, as this computer's (toCable): the next takes the first's place.
      const row = questionRowId(requestId), queued = event.queued === true
      const was = farOpen.get(agentId)
      const follows = queued && was?.queued === true && !was.early && was.row !== row
      farNoted(agentId, { row, queued, said: was?.queued === true, early: was?.early === true && was.row === row, machineId: event.machineId })
      // Its own row is right, and any other is of a question it took the place of, whose close the core never says. A queued
      // one's may have another's id: its turn's first queued one's, never heard here.
      if (!was?.early) remote.questionsOver(event.machineId, agentId, (id) => id === row ? false : queued ? undefined : true)
      // Its card from there gives the question its place on the dials.
      if (remoteFaces.delete(agentId)) needsChanged()
      // One that follows in place is held, never rung, and one its computer tells again as a dial comes here is counted
      // already, as this computer's (toCable). The usage-limit menu is its quota stop's need, as its row is (#5683).
      if (!follows && cable.isConnected) {
        if (limitMenuAsked(questions, event.queued === true)) remoteMenuAsked(agentId)
        else questionRang(agentId, row, 'remote', false)
      }
      // The first was answered as the next took its place, its close never to come: its ring ends now.
      if (follows) questionCloseRung(agentId, was.row, row)
      if (follows) { inOrder(agentId, () => { void cable.hold(agentId, requestId, questions, true) }); return }
      tally('alert', 'rule:question', 'question', 0)
      // A dialog's words, as this computer's (toCable).
      const worded = was?.row !== row && remote.remoteRows().some(({ machineId, id }) => machineId === event.machineId && id === dialogRowId(requestId))
      inOrder(agentId, () => { void cable.question(agentId, requestId, questions, ...(worded ? [true] : [])) })
      return
    }
    const starts = event.kind === 'processing' && !remoteTurns.has(event.agentId)
    // Words that may not have arrived are no state of its agent's, and end no turn.
    if (!event.subagent && !event.undelivered) {
      // A turn told failed before its start, as this computer's (toCable): its late start, its first working card here, is no
      // next turn, and its working cards no work.
      if (event.kind === 'error') failedAhead(event.agentId)
      else if (event.kind !== 'processing') startsBehind.delete(event.agentId)
      else if (behindEnd(event.agentId, starts ? 'start' : 'working')) {
        remoteTurns.add(event.agentId)
        return
      } else if (starts) {
        // Its last turn's quota stop is over, as a turn's start here closes its row.
        remote.turnStarted(event.agentId)
        remoteStopOver(event.agentId)
      }
      cableHost.harness.noteCard(event.agentId, event.kind)
    }
    if (starts) {
      remoteTurns.add(event.agentId)
      // Its queued question's place is kept through this start only when said again for it (farOpen).
      const far = farOpen.get(event.agentId)
      if (far) Object.assign(far, { queued: far.said, said: false })
      count((usage) => usage.turnStarted(event.agentId))
      // Whose start it is only its own machine knows: the person's while its tile is on the window in front, as a Harness
      // agent's here (decided question 1).
      rung((rings) => rings.turnStarted(event.agentId, alreadyOnScreen(event.agentId)))
    } else if (event.kind === 'done' || (event.kind === 'error' && !event.undelivered)) remoteTurns.delete(event.agentId)
    toDial({ ...event, subagent: event.subagent === true })
  }))

  // An agent outside a pane reaches the dial through the same calls, as its state changes. What the dial was told of each
  // is kept, so that a change is told once.
  const told = new Map<string, { state: HostAgentState; line: string | null; answer?: string }>()
  const busyState = (state: HostAgentState): boolean => state === 'working' || state === 'needs-you'
  const busy = ({ agent }: HostEntry): boolean => busyState(agent.state)
  /** Its turn, with the waiting line: the session's activity read right after it (`activityText` above) repeats the line. */
  const started = (entry: HostEntry): DialEvent => ({ kind: 'processing', agentId: entry.agent.id, text: waiting(entry) ?? '', recap: '', subagent: false })
  const tell = (event: DialEvent): void => { if (!heldOnTab()) toDial(event) }
  /**
   * The prompt an agent waits on, once its hook said what it asks, is also a question for the dial, which the dial only
   * shows (cableSession.ts SHOWN_ONLY_PREFIX): the round dial draws a line on its working face, a question on its asking
   * one. One option, as a question needs one, and none to speak. By agent, so that each is closed by its own id. `quiet`:
   * it came in Clarify's turn, whose agent was asked to ask in its own app (Diego, 2026-12-01), so it is held: a row alone.
   */
  type ShownWait = { id: string; line: string; questions: unknown; quiet: boolean }
  const shown = new Map<string, ShownWait>()
  /** Each Harness agent's question open on the dials: its notice waits behind it (cable/notices.ts). A new object at
   *  each announcement, the same question's too: the core's answer at a start ends the very one asked about (toCable).
   *  [queued]: the agent queued it while it works (#5520), so its next queued one takes the row in place, until another
   *  question, its close, the agent's going or a start at which the core no longer has it open. [dialog]: told as a dialog,
   *  its words not read yet. */
  const questionsOpen = new Map<string, { requestId: string; queued: boolean; dialog?: true }>()
  const ask = (agentId: string, question: ShownWait): void => {
    shown.set(agentId, question)
    inOrder(agentId, () => { void cable[question.quiet ? 'hold' : 'question'](agentId, question.id, question.questions) })
  }
  /** The outside agents whose hook says they wait on the person, as the dial's waits count them: by the hook, not by the
   *  question shown, which a window's tab covers and a new prompt asks again, the person still to answer. */
  const outsideWaits = new Set<string>()
  /** The outside agents whose wait's queued question rang and was counted (#5621), until that wait ends: a window's tab
   *  that covers its row and goes asks it again, while the row keeps its id and ring on a dial that says `needs`. */
  const queuedCounted = new Set<string>()
  const countOutsideWaits = (entries: HostEntry[], waits: ReadonlySet<string>): void => {
    for (const agentId of outsideWaits) {
      if (waits.has(agentId)) continue
      outsideWaits.delete(agentId)
      queuedCounted.delete(agentId)
      const listed = entries.some(({ agent }) => agent.id === agentId && running(agent))
      // Taken as the wait ends, never inside the count, whose part may be off: a mark left behind is no later wait's end.
      const cleared = observed!.takeCleared(agentId)
      count((usage) => {
        usage.waitEnded(`outside:${agentId}`, listed ? 'answered' : 'gone')
        if (listed && cleared) usage.waitCleared(cleared)
      })
    }
    for (const agentId of waits) {
      if (outsideWaits.has(agentId)) continue
      outsideWaits.add(agentId)
      count((usage) => usage.waitOpened(`outside:${agentId}`, agentId))
    }
  }
  /** Asks what waits and closes what no longer does (or what a window's tab covers): before a line, which it takes the place of.
   *  [entries]: the outside list when the caller merged it already. */
  const showWaits = (entries: HostEntry[] = outsideEntries()): void => {
    const waits = entries.filter((entry) => entry.source === observed && observed.waitingOn(entry.agent.id) !== undefined)
    const quiet = new Set(waits.map(({ agent }) => agent.id).filter((agentId) => observed!.askedQuietly(agentId)))
    // The counts are of the dial's rings: a quiet one is none of them.
    countOutsideWaits(entries, new Set(waits.map(({ agent }) => agent.id).filter((agentId) => !quiet.has(agentId))))
    const covered = heldOnTab()
    // By the hook, as they are counted: a row keeps its id while a tab covers it. A prompt that names nothing says so.
    // Its hook's count of prompts tells a cleared row's next prompt, with the same words too (needs.ignore).
    needs.waits(new Map(waits.map(({ agent }) => [agent.id, {
      text: observed!.waitingOn(agent.id) || 'Waiting for you', prompt: observed!.promptsAsked(agent.id),
    }])), !covered, !cable.wantsNeeds(), quiet)
    remoteWaitsShown()
    needsChanged()
    const want = new Map(covered ? [] : waits.map((entry) => [entry.agent.id, entry]))
    const closed: string[] = []
    // A quiet one comes and goes with the drawer alone: no question frame carries it, and a close takes no held row off a Pro.
    const redrawn = new Set<string>()
    /** Loud questions asked again with a changed line: the same ring (the ring counts, spec). */
    const reasked = new Set<string>()
    for (const [agentId, question] of shown) {
      const entry = want.get(agentId)
      if (entry && waiting(entry) === question.line && quiet.has(agentId) === question.quiet) continue
      shown.delete(agentId)
      closed.push(agentId)
      if (entry && !question.quiet) reasked.add(agentId)
      // Gone under the window's tab is the person's: the window came over it.
      else if (!entry) rung((rings) => { if (covered) rings.acted(agentId); rings.waitClosed(`outside:${agentId}`) })
      if (question.quiet) redrawn.add(agentId)
      inOrder(agentId, () => { void cable.questionClose(agentId, question.id) })
    }
    for (const [agentId, entry] of want) {
      const line = waiting(entry)
      if (shown.has(agentId) || !line) continue
      if (!quiet.has(agentId) && !reasked.has(agentId) && cable.isConnected) {
        rung((rings) => rings.waitRang(`outside:${agentId}`, agentId, 'hook', outsidePresent(entry)))
        // Counted as a pane's queued question is (#5520): once a row, by its ring of a dial that says `needs`, with nothing
        // of it.
        if (observed!.waitsOnQueued(agentId) && cable.wantsNeeds() && !queuedCounted.has(agentId)) {
          queuedCounted.add(agentId)
          count((usage) => usage.needsQuestion('queued'))
        }
      }
      ask(agentId, { id: `${SHOWN_ONLY_PREFIX}${randomUUID()}`, line, quiet: quiet.has(agentId),
        questions: [{ key: 'prompt', q: line, options: [`In ${hostDisplayName(entry.agent.host)}`] }] })
      if (quiet.has(agentId)) redrawn.add(agentId)
    }
    if (redrawn.size > 0) redrawNotices([...redrawn])
    // After the asks: a wait whose line changed is asked again, and still holds its agent's notice back.
    for (const agentId of closed) reaskNotice(agentId)
  }

  // ── an agent's notice ──────────────────────────────────────────────────────────────────────────────
  //
  // `harness device notify`: the agent's own one line for the person, a card every dial pins until that agent closes it
  // or starts a new conversation in its pane, or Claude Code's in its process, or the card is 24 hours old. A Voice on it
  // that reached takes it. A proceeding one also goes at a newer one of its agent, at the person's next prompt to it,
  // typed or any other words of the dial that reached it, or a Harness agent's next turn (`prompted`), and as its agent
  // leaves; a waiting or plain one leaves the dial then, kept for the same session to come back to (Ken, 2026-12-07;
  // docs/plans/2026-12-08-dial-needs-list-design.md; cable/notices.ts). A tap that opens it in its app keeps it, so the
  // dial's face of that agent still asks; a tap on a caller no list holds opens nothing, and ends it but on a
  // dial with a ✕. It takes its own path to the dials, never `tell` or `showWaits`: it is the agent asking for the person, so it rings with a window open on its
  // tab too, which holds an outside agent's turns (heldOnTab), and `showWaits` closes any question `shown` does not hold
  // (docs/plans/2026-11-16-dial-agent-notify-design.md, "Which agents it covers").
  /** Whose notice it is, read from what the devices hold, with no wait: the listener gives a connection 2 s. */
  const noticeCaller = ({ engine, sessionId, folder }: NoticeAsk): NoticeCaller => {
    const who = { name: folder ?? 'An agent', machine: core.machine.name() }
    if (!engine || !sessionId) return { agentId: observedAgentId('notify', folder ?? ''), keys: [], host: '', who: { ...who, engine: '' } }
    // A Harness agent first, by the session the core bound to it: an outside source lists its session too until the
    // dial's list is read again.
    const own = core.agents.advertised().find((session) => session.engine === engine && session.sessionId === sessionId)
    if (own) return { agentId: own.agentId, keys: noticeKeys(own), host: 'harness' }
    const entry = outsideEntries().find(({ agent }) => agent.engine === engine && agent.sessionId === sessionId)
    if (entry) return { agentId: entry.agent.id, keys: noticeKeys(entry.agent), host: entry.agent.host }
    // Its session's key, from its process or conversation alone: the core may have bound that session to a Harness agent
    // moments ago, which the devices' copy of its agents holds at its next read, and the card moves to it then (#6175).
    return { agentId: observedAgentId(engine, sessionId), keys: noticeKeys({ engine, sessionId }), host: '', who: { ...who, engine } }
  }
  /** The agent a session's notice and nudge are kept under, so its marks are cleared under the same id: a Harness agent or
   *  another source's row may hold the session under an id of its own. */
  const callerOf = (engine: NudgeAsk['engine'], sessionId: string): string => noticeCaller({ text: '', engine, sessionId }).agentId
  /** A card's wait on the person. A waiting or plain card's is its own, by its id alone, as up to ten stay open at once,
   *  its agent's leaving keeps it and its wait, and the same session may take it up again under another agent's id (Ken,
   *  2026-12-07; a plain card since docs/plans/2026-12-08-dial-needs-list-design.md). A proceeding card opens none
   *  (noticeShown): its key is its agent's, which no wait holds. */
  const noticeWait = (agentId: string, card: { id: string; kind: NoticeKind }): string =>
    card.kind === 'proceeding' ? `notice:${agentId}` : `notice:${card.id}`
  /** Whether that agent is in Clarify's turn. By its id in the observed source, which is its caller's only while no Harness
   *  pane holds the session: one there rings. */
  const clarifying = (agentId: string): boolean => observed?.clarifyTurn(agentId) === true
  const noticeTally = createEngineTally('[device] notify', ['claude', 'codex', 'agent'], ['shown', 'no dial', 'limited', 'not needed'], log)
  const noticeFile = new NoticeFile({ file: join(core.dataDir, NOTICES_FILE), cards: () => notices.stored(), after: timerIn('notices'), log })
  // The first time of each pane question or dialog and quota stop of Needs you, beside the cards' file, so a restart
  // tells such a row's age from when it was first seen (#5735).
  const needsFile = new NeedsFile({ file: join(core.dataDir, NEEDS_FILE), after: timerIn('needs'), clock: Date.now, log })
  needsFile.load()
  /** This computer's outside agents were read once since the start: for the first dial here (dialAttached's reads), or
   *  for the account's dials elsewhere (readOutside). */
  let attachRead = false
  /** This computer's agents are first known: those reads are in, and the core's first view (agentsRead). From then a time
   *  the file kept waits 2 minutes for its row (needsFile.ts known), not from the start, which may be slow: before, with
   *  no dial of the account to read for, no outside source reads, so not every row could have come back. */
  const agentsKnown = (): void => {
    if (attachRead && deps.agentsRead?.() !== false) {
      needsFile.known()
      rangFile.known()
    }
  }
  const outsideKnown = (): void => {
    attachRead = true
    agentsKnown()
  }
  /** Those agents' notice rows changed with no question frame to carry them: the dial's drawer is replaced. Behind every
   *  send those agents' order holds, their holds among them: a close that came after would drop the row. */
  const redrawNotices = (agentIds: readonly string[]): void => {
    const replace = (): void => { void cable.replaceNotifications() }
    const behind = agentIds.flatMap((agentId) => queued.get(agentId) ?? [])
    if (behind.length === 0) replace()
    else void Promise.all(behind).then(() => part.call('notices', replace))
  }
  /** The agents outside a pane as the Needs you rows are read: merged once for all of them, as a dial reads them each
   *  second, and each row asks where its agent is and its engine. */
  let rowEntries: ReadonlyMap<string, HostEntry> = new Map()
  // The rows of the dials that say `needs` (cable/needs.ts), read for one alone. Typed, as the notices are.
  /** This computer's clock, as its dials say a time. */
  const dialZone = () => ({ h24: cableHost.localClock().h24, offsetMin: localOffsetMin })
  const needs: Needs = new Needs({
    zone: dialZone,
    cards: () => notices.needCards(),
    remote: () => remote.cards().filter(({ agentId }) => !remoteAsks(agentId))
      .map((card) => ({ card, machine: machineName(card.machineId), newAt: remoteNewAt(card) })),
    remoteRows: () => remote.remoteRows()
      .map((row) => ({ row, machine: machineName(row.machineId), newAt: remoteNewAt(row) })),
    // A session that is gone takes no words: its card waits off the rows, as it was, until it is listed again (#4829).
    listed: (card) => {
      // Never on a list, so nothing would bring it back: it keeps its row, as it did (P5).
      if (card.who) return true
      if (card.host === 'harness') {
        // Before the core's first view its agents are a stand-in, where every Harness agent would seem gone.
        return deps.agentsRead?.() === false || paneAgent(core.agents, card.agentId) !== undefined
      }
      const entry = rowEntries.get(card.agentId)
      return entry !== undefined && entry.agent.ended !== true
    },
    // A Harness pane takes a card's words by the core's delivery, which tells whether they reached it (#4829).
    voice: (agentId) => paneAgent(core.agents, agentId) !== undefined || cableHost.takesVoice(rowEntries.get(agentId)),
    clarify: (agentId) => clarifies(paneAgent(core.agents, agentId)?.engine) || cableHost.takesClarify(rowEntries.get(agentId)),
    place: (agentId, host) => {
      // A process at a startup dialog is on no list: the look keeps it, in its terminal, while its row is open (#5624).
      const agent = rowEntries.get(agentId)?.agent ?? dialogs?.kept(agentId)
      return agent ? agentPlaceName(agent) : hostDisplayName(host)
    },
    engineOf: (agentId) => (rowEntries.get(agentId)?.agent ?? cableHost.describe(agentId))?.engine ?? '',
    claimed: (id) => notices.claimed(id),
    now: monotonic,
    clock: Date.now,
    uuid: randomUUID,
    rules: NOTICE_RULES,
    times: needsFile,
  })
  const needRows = (elsewhere = false): NeedRow[] => {
    rowEntries = new Map(outsideEntries().map((entry) => [entry.agent.id, entry]))
    return elsewhere ? needs.rows(true) : needs.shownRows()
  }
  /** This computer's rows to the account's dials elsewhere, none before the core's first view: until then this process knows
   *  neither its computer's id nor what is open, and a host asked under no id would not be asked again (#5683). */
  const postRows = (): Promise<unknown> | undefined => deps.agentsRead?.() === false ? undefined : rowsOut.changed(needRows(true))
  let needsSaying = false
  /** The rows changed: every dial that holds them is told at once, and the account's dials elsewhere, once for all that one
   *  turn of the loop changes. */
  const needsChanged = (): void => {
    if (needsSaying) return
    needsSaying = true
    queueMicrotask(() => {
      needsSaying = false
      part.call('dial', () => { if (posting) void postRows() })
      void cable.syncNeeds()
    })
  }
  /** ✕ on one of this computer's own rows but a card's, from a dial here ([kind]: the row's, as it was told) or a dial host's
   *  (its row card's). Whether it was cleared now. */
  const rowIgnored = (id: string, kind: 'pane' | RowKind): boolean => {
    const stopped = needs.stoppedKey(id)
    if (stopped !== undefined) return stoppedGone(stopped, 'ignored', id)
    if (!needs.ignore(id, kind === 'wait' ? 'wait' : 'pane')) return false
    needsChanged()
    return true
  }
  /** Send on Claude Code's usage-limit menu's row (#5326), from a dial here or a dial host's (#5683). Upgrade, the card's
   *  last choice, is done on the computer: nothing reaches the agent, and nothing is spent from the dial (#6018). Stop and
   *  wait go through the core's reviewed answer, which reads the pane again under its lock and types the row only when the
   *  menu is still there as it was read: one pick a row (needs.pick), so it types once. Its log line holds fixed words.
   *  The pick, none when it was not taken: it is counted where the person pressed (Decision 8). */
  const menuPicked = (id: string, key: MenuKey): MenuPick | ChoicePick | undefined => {
    const pick = needs.pick(id, key)
    if (!pick) return undefined
    // An agent's limit (#5661): its account is switched, or it waits. The row goes once the accounts say so.
    if ('stop' in pick) {
      void limits.press(pick).then((taken) => { needs.picked(id, taken) })
      return pick
    }
    if (pick.key === 'upgrade') {
      log('[device] limit menu · upgrade')
      needsChanged()
      return pick
    }
    const { agentId, requestId, question, label } = pick
    void core.questions.answerReviewed({ agentId, requestId, questions: [question],
      answers: { [question.key]: label }, selections: { [question.key]: [label] } })
      .catch(() => false)
      .then((sent) => {
        needs.picked(id, sent)
        log(`[device] limit menu · ${pick.key} · ${sent ? 'sent' : 'not sent'}`)
        // Typed, the row goes with the menu's close; refused, it says so now.
        if (!sent) needsChanged()
      })
    return pick
  }
  /** That pick from a dial here: the person's answer on it, as `answered` is, so its stop's ring did not clear on its own. */
  const menuPickedHere = (id: string, key: MenuKey): boolean => {
    const pick = menuPicked(id, key)
    if (!pick) return false
    rung((rings) => rings.acted(pick.agentId))
    if (pick.key !== 'upgrade') {
      count((usage) => {
        usage.used()
        if (!('stop' in pick)) usage.answeredOnDial(questionWait(pick.agentId, pick.requestId))
      })
    }
    return true
  }
  /** A dialog the engine waits on, in a Harness pane (#5479) or outside one (#5624): a row with its fixed [line], no Reply
   *  and no question for any dial, as nothing here answers it. Counted by its kind only when it rings a dial that says
   *  `needs`. Whether it rang, came quiet or was the row already held, which each caller logs by the kind alone, never
   *  the line or the screen, and whether it rang such a dial. */
  const dialogRang = (agentId: string, requestId: string, line: string, kind: PersonDialog): { said: ReturnType<Needs['pane']>; rang: boolean } => {
    const said = needs.pane(agentId, requestId, line, 'dialog')
    const rang = said === 'rang' && cable.wantsNeeds()
    if (rang) count((usage) => usage.needsDialog(kind))
    needsChanged()
    return { said, rang }
  }
  /** That agent's quota row goes ([id]: only while it is that row), for [why]: said in fixed words, as its making is, so a
   *  row that left the dials is seen in the log (#5343). */
  const quotaGone = (agentId: string, why: 'turn' | 'ended' | 'deleted' | 'left' | 'replied', id?: string): void => {
    for (const over of unlistedNeeds) over.add(agentId)
    if (!needs.quotaClosed(agentId, id)) return
    log(`[device] quota · closed · ${why}`)
    needsChanged()
  }
  /** A turn of [engine] stopped with no end (#5545): the row of [key], where its place is, the shell its pane left or the
   *  outside agent. [told]: the agent an older dial knows, told it as one failed turn when the row rang, as one ring within
   *  the notify limits is every dial's. Said in fixed words alone: its ids and place are the person's. */
  const stoppedMade = (key: string, told: string, engine: 'claude' | 'codex', where: DialStoppedWhere, place: string): void => {
    const rings = (): boolean => {
      let sounds = false
      part.call('notices', () => { sounds = notices.sounds(told, STOPPED_LINE) })
      return sounds
    }
    // The row Needs you drops for this one is the oldest (needs.ts stopped): an outside agent's stop goes with it, as a
    // tap's or a ✕'s does (stoppedGone).
    const oldest = needs.stoppedKeys()[0]
    const dropped = (): void => {
      observed?.forgetStop(oldest)
      log('[device] stopped · closed · kept')
    }
    const said = needs.stopped(key, { engine, where: place, rings, dropped, agent: told })
    if (said === 'same') return
    log(`[device] stopped · ${engine} · ${where} · ${said}`)
    tally('alert', 'rule:stopped', 'stopped', 0)
    count((usage) => usage.stopped(engine, where))
    if (said === 'rang') inOrder(told, () => cable.stoppedMidTurn(told, STOPPED_LINE))
    needsChanged()
  }
  /** That key's stopped row goes ([id]: only while it is that row), for [why], in fixed words as its making is. Whether
   *  it went. */
  const stoppedGone = (key: string, why: 'opened' | 'ignored' | 'place' | 'kept', id?: string): boolean => {
    if (!needs.stoppedClosed(key, id)) return false
    // An outside agent's stop kept past its row would have the 30 s look read the process table for as long as its shell
    // lives, with no agent listed (#5545). A pane's shell has none kept.
    observed?.forgetStop(key)
    log(`[device] stopped · closed · ${why}`)
    needsChanged()
    return true
  }
  /** The waiting cards' counts (docs/plans/2026-12-01-waiting-answered-counts-design.md) told before the core's first view,
   *  which says whether this computer is signed in: most are cards aged out while the devices were down, told as the desk
   *  below is built. Held for that view, as many as the desk holds cards, and counted on its day. */
  const heldWaiting: Array<(usage: DialUsage) => void> = []
  const countWaiting = (run: (usage: DialUsage) => void): void => {
    if (deps.agentsRead?.() !== false) count(run)
    else if (heldWaiting.length < NOTICES_PENDING_MAX) heldWaiting.push(run)
  }
  deps.onFirstView?.(() => {
    for (const run of heldWaiting.splice(0)) count(run)
    agentsKnown()
    if (deps.accounts) void limits.read()
    needsChanged()
    part.call('chief', () => {
      chiefSharing.resume()
    })
  })
  /** This computer's machine id, which another computer checks against its sealed session's. */
  const self = (): string => core.machine.id()
  const noticeTimer = (ms: number, run: () => void): { cancel(): void } => ({ cancel: timerIn('notices')(ms, run) })
  const noticeAsk = laneAsks(fleet)
  /** A card open here as a post to the account's dial hosts carries it, named as its agent is here. */
  const asPost = (card: NeedCard, sound: boolean): NoticePostCard => postCard(card, cableHost.describe(card.agentId)?.name, sound)
  /** The way to the account's dial hosts, the cards' and the rows'. */
  const toHosts: DialHostsDeps = {
    hosts,
    ask: noticeAsk,
    // Its own word, as its sync is, so it is taken at once. The list is read too, if 45 s old: a replug there may have
    // crossed the answer.
    noDial: (machineId) => {
      machines.applyLive([{ machineId, online: true, dial: false }])
      fleet?.readList()
    },
    self,
    now: monotonic,
    setTimer: noticeTimer,
    log,
  }
  // Built before the desk, which tells it each close from its first card on: one aged out of the file at the start too.
  const posts = new NoticePosts({
    ...toHosts,
    // A sync's cards are restored, which never ring.
    open: () => notices.open().map((card) => asPost(card, false)),
    syncRows: ({ machineId, heldRows }) => rowsOut.synced(machineId, needRows(true), heldRows),
  })
  /** The agent of one of this computer's rows, as its row card names it: a Harness pane's, though the core's view may not
   *  list it yet (#5683), unless another source holds it. */
  const rowAgent = ({ agentId, engine }: NeedRow): NoticePostCard['agent'] =>
    postAgent(agentId, cableHost.describe(agentId)?.name, engine,
      !rowEntries.has(agentId) && registry.kept(agentId) === undefined)
  /** This computer's own rows at its dial hosts, with a dial here too (#5683). */
  const rowsOut = new RowsOut({
    ...toHosts,
    // Stopped devices have none: each is told a last time what went.
    hosts: () => stopped ? [] : hosts(),
    agent: rowAgent,
    refused: (kind) => log(`[device] row · post · ${kind} · refused`),
    rowPosted: (kind) => count((usage) => usage.rowPosted(kind)),
    postFailed: () => count((usage) => usage.rowPostFailed()),
    offline: (machineId) => machines.find(machineId)?.state === 'offline',
  })
  /** While this computer has a dial host elsewhere, its rows are told to it at each change of them (holdLane). */
  let posting = false
  /** A dial host's press on one of this computer's rows, as a press here is. */
  const rowPresses: RowPresses = {
    open: (id) => {
      const row = needRows(true).find((each) => each.id === id)
      const kind = row && rowKindOf(row)
      return kind && { kind, agentId: row.agentId }
    },
    pin: needs.quotaPin.bind(needs),
    pick: (id, key) => menuPicked(id, key) !== undefined,
    ignore: rowIgnored,
  }
  // Typed, or its type would be read from itself: the cable host's wiring reads it, and it reads the cable built on that host.
  const notices: Notices = new Notices({
    connected: () => cable.isConnected,
    resolve: noticeCaller,
    held: (agentId) => questionsOpen.has(agentId) || shown.has(agentId),
    clarifying,
    // In its agent's order, as every card is: a card must not overtake a done still being sent.
    ask: (agentId, id, questions) => inOrder(agentId, () => { void cable.question(agentId, id, questions) }),
    close: (agentId, id) => inOrder(agentId, () => { void cable.questionClose(agentId, id) }),
    uuid: randomUUID,
    now: monotonic,
    clock: Date.now,
    changed: () => {
      noticeFile.changed()
      needsChanged()
    },
    // The log's tally stays beside the usage counts: the end-to-end checks read its line.
    count: (engine, result, kind) => {
      noticeTally(engine, result, kind)
      count((usage) => usage.noticed(engine, result, kind))
    },
    restored: noticeFile.load(),
    log,
    // A restored card is a row once its agent is listed, which `changed` does not say: its file keeps it as it was.
    redraw: (agentIds) => {
      redrawNotices(agentIds)
      needsChanged()
    },
    // In its agent's order, as an ask is.
    hold: (agentId, id, questions) => inOrder(agentId, () => { void cable.hold(agentId, id, questions) }),
    after: timerIn('notices'),
    // Its wait ends as it goes, answered by an end that says the person answered it (noticeAnswered): its agent closed it,
    // or a Voice on it reached that agent. A proceeding card, the one a prompt or a newer card ends, opened none.
    closed: (agentId, card, end) => {
      // A waiting card's outcome, worked out as it goes: one held for the first view is counted later. A card an older CLI
      // showed kept no `prompted`, and its showing was never counted.
      if (card.prompted !== undefined) {
        const agent = waitingAgent(card)
        const outcome = waitingOutcome(agent, end, card.prompted, wallClock() - card.at)
        countWaiting((usage) => usage.waitingEnded(agent, outcome))
      }
      const key = noticeWait(agentId, card)
      const answered = noticeAnswered(end)
      count((usage) => {
        // A Voice on the card is the dial's answer. Its send ends the wait before the voice's end is counted, and a working
        // agent starts no turn in time to tell.
        if (end === 'replied') usage.answeredOnDial(key)
        usage.waitEnded(key, answered ? 'answered' : 'gone')
      })
      // Gone from the dials elsewhere too, whatever closed it.
      posts.closed(card.id)
    },
    // Its wait outlives its agent's leaving (noticeWait), and a tap or words to the agent it was found under answer it.
    // Only a waiting or plain card's wait is its own: a proceeding card's is its new agent's key, already that agent's.
    // Found again, its agent back (Q8): posted again to the dials elsewhere, restored, so it shows there with no ring.
    // Filed under another caller before a list held its session: what that caller did in this turn is its agent's.
    moved: (agentId, card, from) => {
      count((usage) => usage.waitMoved(noticeWait(agentId, card), agentId))
      const movedCard = notices.card(card.id)!
      posts.repost(asPost(movedCard, false))
      if (from !== undefined && from !== agentId) carryTurn(from, agentId, movedCard.at)
    },
    // Its agent left: off the dials elsewhere, as off this one (Q8).
    away: (ids) => { for (const id of ids) posts.closed(id) },
  })
  /** What is sent for a card, from any dial (cable/replySends.ts; Diego, 2026-11-30). */
  const replySends: ReplySends = new ReplySends({
    notices: {
      claim: (id) => notices.claim(id),
      card: (id) => notices.card(id),
      pin: (id, agentId) => notices.pin(id, agentId),
      // It reached: a desk that fails at what follows must not have the person told otherwise.
      replied: (id) => part.call('notices', () => notices.replied(id)),
      clarified: (id) => part.call('notices', () => notices.clarified(id)),
    },
    rules: NOTICE_RULES,
    used: () => count((usage) => usage.used()),
    // The entry `sendTurn` routes by, read in its tick. A row of an app's store runs nothing, yet words wake its session. A
    // Harness agent's is its pane's, which the core delivers to while its engine runs there (paneSend).
    listed: (agentId) => {
      const own = paneAgent(core.agents, agentId)
      if (own) return { session: listedAgent(agentId, own).session, live: true, name: paneName(own) }
      if (!cableHost.isOutside(agentId)) return undefined
      const { agent } = outside(agentId)!
      return { session: listedAgent(agentId, agent).session, live: !agent.ended, name: agent.name }
    },
    // A Harness pane tells Clarify's turn as any of its turns, Claude Code's and Codex's alike (clarifies): neither's is held
    // quiet there, and it rings as any (`clarifying`; PM, 2026-12-08).
    takesClarify: (agentId) => clarifies(paneAgent(core.agents, agentId)?.engine) || cableHost.takesClarify(outside(agentId)),
    // Asked at a press alone, as at a voice's start: it may read the session's settings, which no row reads each second.
    refusal: (agentId) => {
      const on = outside(agentId)
      return on?.source.voiceRefusal?.(on.agent)
    },
    // Claude Code's mod's first poll after the devices started, waited for up to 5 s before that sentence (#4829).
    routeSoon: (agentId) => {
      const on = outside(agentId)
      return on?.source.routeSoon?.(on.agent)
    },
    send: (agentId, text, what, tell) => {
      rung((rings) => rings.acted(agentId))
      return cableHost.sendTurn(agentId, text, what, tell)
    },
    clock: Date.now,
    // The words reached: its quota row goes from every dial (#5343), so a press again after a reconnect finds none.
    quotaReplied: (agentId, id) => quotaGone(agentId, 'replied', id),
  })

  // ── the cards between computers of one account (#5597) ─────────────────────────────────────────────
  //
  // A dial host shows the account's other computers' cards (RemoteNotices) and asks each for its open ones (NoticeSyncs);
  // the card's home offers its cards to the account's dial hosts (NoticePosts, above the desk, whose every close it
  // hears) and answers their Reply or ✕ here. Each request goes sealed on the fleet's lane, to a computer of the account
  // that is pinned here alone.
  const remote = new RemoteNotices({
    now: monotonic,
    clock: Date.now,
    hex8: () => randomBytes(4).toString('hex'),
    setTimer: noticeTimer,
    // The fleet off places no agent: its cards are outside agents' then.
    machineOf: (agentId) => {
      try {
        return fleet?.machineOf(agentId) ?? ''
      } catch {
        return ''
      }
    },
    changed: (change) => part.call('dial', () => remoteChanged(change)),
    rowsChanged: (change) => part.call('dial', () => remoteRowsChanged(change)),
    lost: (machineId) => {
      farUnheard(machineId)
      syncs.lost(machineId)
    },
  })
  const syncs = new NoticeSyncs({
    machines: () => linkedMachines(machines.list().machines, linked),
    dialHere: () => dialOn,
    held: (machineId) => remote.held(machineId),
    heldRows: (machineId) => remote.heldRows(machineId),
    ask: (machineId, payload, timeoutMs) => noticeAsk(machineId, 'notice_post', payload, timeoutMs),
    // An answer that lands after the last dial went shows nothing, as a post then takes nothing.
    apply: (machineId, answer, asked) => { if (dialOn) remote.synced(machineId, answer, asked) },
    self,
    now: monotonic,
    log,
  })
  // Another computer out of reach on the lane: its cards here close a minute on, unless it is back. One the live list shows
  // come up is back, and asked for its cards. The lane's own socket open again (a backend redeploy said every machine
  // gone): each the live list shows ready is back, rather than at the router's next ask. This computer's rows wait for the
  // same word of a dial host (RowsOut.link).
  const back = (machineId: string): void => {
    remote.back(machineId)
    rowsOut.link(machineId, true)
  }
  /** It came up, or the lane opened to it: its link was down till now, though the lane tells gone only a machine it had a
   *  session with. */
  const cameBack = (machineId: string): void => {
    rowsOut.link(machineId, false)
    back(machineId)
  }
  fleet?.onLane((event) => part.call('dial', () => {
    if (event.kind === 'open') {
      for (const m of machines.list().machines) {
        if (m.state !== 'ready') continue
        cameBack(m.machineId)
        chiefSharing.back(m.machineId)
      }
    } else if (event.kind === 'gone') {
      remoteLost(event.machineId)
      rowsOut.link(event.machineId, false)
      chiefSharing.gone(event.machineId)
    } else {
      back(event.machineId)
      syncs.alive(event.machineId)
      chiefSharing.alive(event.machineId)
    }
  }))
  // Every list read whole, and a sign-out's none.
  machines.listen(() => part.call('dial', () => {
    remote.keep((machineId) => machines.find(machineId) !== undefined)
    chiefSharing.listed()
  }))
  machines.onOnline((machineId) => part.call('dial', () => {
    cameBack(machineId)
    syncs.online(machineId)
    chiefSharing.back(machineId)
  }))
  /** The send-only lane is held while the account has a dial elsewhere and none is attached here, and never once the
   *  devices stop (fleet.ts laneForSend). This computer's rows ring by a dial held a lane for as by one attached here, and
   *  are posted while the account has one elsewhere (#5683). */
  const holdLane = (): void => {
    const away = !stopped && hosts().length > 0
    const lane = away && !dialOn
    const on = dialOn || lane
    if (on !== rowsDial) {
      rowsDial = on
      needs.attached(on)
      // Every dialog row closes, and a look under way rings nothing more (#5624).
      if (!on && dialogs) part.call('dialogs', () => dialogs.clear())
      if (on && chiefReads && herdr) endEmpty(herdr)
      if (on || !chiefReads) readOutside(on)
      // herdr's agents come on a dial's list, or go, with no change of theirs.
      if (chiefReads) listChanged()
      // With no dial here the rows come back all the same: what the lane reads is all that is read then.
      if (lane) void outsideRead.then(() => part.call('needs', outsideKnown))
      if (needRows(true).some(({ kind, agentId }) => kind === 'pane' && listedEngine(agentId) === undefined)) onceListed(needsChanged)
    }
    const last = posting && !away
    posting = away
    // The dialog look's rows went with the lane. It is let go once their closes are answered, as its end would take them.
    const closing = last ? postRows() : undefined
    if (closing) return void closing.then(() => part.call('dial', holdLane))
    // Chief's too, once its Pro is out: it goes on (services/devicesChief.ts).
    fleet?.laneForSend(lane || (!stopped && !dialOn && chiefSharing.isWaiting()))
    if (away) needsChanged()
  }
  /** Other sources are on a dial's list now, with no change of theirs. */
  const listChanged = (): void => {
    part.call('dial', () => cableHost.listChanged())
    part.call('dial', outsideTurn)
  }
  /** The lane held for the dial hosts, and a sealed session started with each, so a notice pays no handshake. */
  const followHosts = (): void => {
    holdLane()
    for (const { machineId } of hosts()) fleet?.laneEstablish(machineId)
  }
  // No change of a dial is pushed: the list's reads and its live rows tell it. One elsewhere sets the agents up here as a
  // dial here would; the start's pass read machines.json for it (accountDial).
  machines.onDial(() => part.call('dial', () => {
    followHosts()
    if (skill && hosts().length > 0) part.call('skill', () => skillPassed(skill.accountDialSeen()))
  }))

  // Another computer's cards on the dials here: each agent's newest as its question, rung once, and every one a row of the
  // dials that say `needs`. Named by that computer's name on this one's list, never the card's.
  // Each card and row carries when it rang here (RemoteCard.ring): a dial that says `needs` rings its row by it. One is
  // still to ring while its agent asks something else, if it is that agent's newest card, or under a window's tab here, a
  // wait (remoteWaitsShown).
  const remoteNewAt = ({ ring }: RemoteCard | RemoteRow): number | undefined => ring === 'held' ? undefined : ring
  /** Each agent's card on the dials: one question an agent, as a card here (notices.ts faces). */
  const remoteFaces = new Map<string, RemoteCard>()
  const remoteId = (card: RemoteCard): string => `${SHOWN_ONLY_PREFIX}${card.row}`
  /** The key its ring is counted under, but for a quota stop's rows (remoteStopWait). */
  const remoteWait = ({ row }: RemoteCard | RemoteRow): string => `remote:${row}`
  /** A quota stop's, and its menu's (#5326): one stop there is one need (Decision 8). Named by the agent's id on its own
   *  computer, which is the same wherever its rows hang here. */
  const remoteStopWait = (agent: string): string => `remote:quota:${agent}`
  const ofStop = ({ kind }: RemoteCard | RemoteRow): boolean => kind === 'quota' || kind === 'menu'
  /** A pane question's, the usage-limit menu's too. */
  const ofQuestion = ({ kind }: RemoteRow): boolean => kind === 'question' || kind === 'menu'
  const stopHeld = (agent: string): boolean => remote.remoteRows().some((row) => ofStop(row) && row.agent.id === agent)
  /** The agents of other computers, by their id there, whose quota stop rang here and is counted, until its rows and its
   *  menu's question are gone: one ring a stop, whichever of them comes first and however long after. */
  const remoteStops = new Set<string>()
  /** A row of that stop, its menu's question or, with [card], its turn's card rang a dial here: a wait, or the failed turn
   *  that card told. [agentId]: that agent here. */
  const remoteStopRang = (agent: string, agentId: string, card: boolean): void => {
    if (remoteStops.has(agent)) return
    remoteStops.add(agent)
    if (remoteStops.size > FAR_QUEUED_MAX) remoteStops.delete(remoteStops.values().next().value!)
    const present = alreadyOnScreen(agentId)
    rung((rings) => card ? rings.failedRang(agentId, 'remote', 'quota', present) : rings.waitRang(remoteStopWait(agent), agentId, 'remote', present))
  }
  /** That agent's stop is over here: the last of its rows went, its menu's question closed with none left, or its next turn
   *  started, as a close may be lost on the way. */
  const remoteStopOver = (agent: string): void => {
    if (remoteStops.delete(agent)) rung((rings) => rings.waitClosed(remoteStopWait(agent)))
  }
  /** The usage-limit menu of another computer's agent was asked here, a question on each dial. Its ring is counted as its
   *  row's, where a dial here draws the stop's rows and holds one. */
  const remoteMenuAsked = (agentId: string): void => {
    if (cable.wantsNeeds() && stopHeld(agentId)) return
    remoteStopRang(agentId, agentId, endNew(agentId)?.rang === true)
  }
  const machineName = (machineId: string): string => machines.find(machineId)?.name || 'that computer'
  /** The quota row another computer posted of that agent within QUOTA_TURN_MS, as needs.quotaNew is this computer's: never
   *  one a sync brought, whose turn may have ended any time before. */
  const remoteQuotaNew = (agentId: string): RemoteRow | undefined => remote.remoteRows().find((row) =>
    row.kind === 'quota' && row.agentId === agentId && row.made !== undefined && monotonic() - row.made <= QUOTA_TURN_MS)
  /** Whether that agent asks the person something here: its question by the fleet's word, or its question's, its dialog's or
   *  its wait's row on the dials that say `needs`, a wait but while a window's tab covers it. Its card waits behind any of
   *  them, as a card here does (notices.ts held). */
  const remoteAsks = (agentId: string): boolean => farAsks(agentId) || (cable.wantsNeeds() && remote.remoteRows().some((row) =>
    row.agentId === agentId && (ofQuestion(row) || row.kind === 'dialog' || (row.kind === 'wait' && !heldOnTab()))))
  /** That agent's newest card, none while it asks something. */
  const remoteFace = (agentId: string): RemoteCard | undefined =>
    remoteAsks(agentId) ? undefined : remote.cards().filter((card) => card.agentId === agentId).at(-1)
  /** That agent's newest card to every dial, unless it is there as it is ([fresh]: rows posted again, whose words may have
   *  changed): rung when it is to ring, else held, a drawer row with no ring. Whether one was held. */
  const remoteSend = (agentId: string, fresh: ReadonlySet<string>): boolean => {
    const card = remoteFace(agentId)
    if (!card || (remoteFaces.get(agentId)?.row === card.row && !fresh.has(card.row))) return false
    remoteFaces.set(agentId, card)
    const questions = [{ key: NOTICE_KEY, q: card.line, options: [] }]
    if (card.ring !== 'held') {
      inOrder(agentId, () => { void cable.hold(agentId, remoteId(card), questions) })
      return true
    }
    card.ring = monotonic()
    rung((rings) => rings.waitRang(remoteWait(card), agentId, 'remote', alreadyOnScreen(agentId)))
    tally('alert', 'rule:question', 'question', 0)
    inOrder(agentId, () => { void cable.question(agentId, remoteId(card), questions) })
    return false
  }
  /** Those agents' cards to the dials; the drawer is replaced after what their order holds when one was held or [closed]. */
  const remoteSay = (agentIds: Iterable<string>, fresh: ReadonlySet<string> = new Set(), closed = false): void => {
    const agents = [...new Set(agentIds)]
    let held = closed
    for (const agentId of agents) held = remoteSend(agentId, fresh) || held
    if (held) redrawNotices(agents)
    needsChanged()
  }
  /** The fleet named that agent: what came here before it was placed is that agent's from now, its ring and its question on
   *  the dials too. */
  const remotePlaced = (machineId: string, agentId: string): void => {
    const from = remote.placed(machineId, agentId)
    if (from === undefined) return
    rung((rings) => rings.moved(from, agentId))
    const face = remoteFaces.get(from)
    remoteFaces.delete(from)
    if (face) inOrder(from, () => { void cable.questionClose(from, remoteId(face)) })
    remoteSay([agentId], new Set(), face !== undefined)
  }
  /** That card or row went from the dials here: the person's while its tile is in front, as at a question's close. */
  const remoteClosed = (held: RemoteCard | RemoteRow): void => {
    if (alreadyOnScreen(held.agentId)) rung((rings) => rings.acted(held.agentId))
    if (!ofStop(held)) rung((rings) => rings.waitClosed(remoteWait(held)))
    else if (!stopHeld(held.agent.id)) remoteStopOver(held.agent.id)
  }
  /** A card or row taken from another computer, for a check of both ends: its kind and whether it rang as it came. */
  const remoteTaken = ({ kind }: RemoteCard | RemoteRow, rang: boolean): void =>
    log(`[device] notice · take · ${kind} · ${rang ? 'rang' : 'quiet'}`)
  const remoteChanged = ({ rang, shown, closed }: RemoteChange): void => {
    for (const card of rang) card.ring = 'held'
    for (const card of closed) {
      remoteClosed(card)
      if (remoteFaces.get(card.agentId)?.row !== card.row) continue
      remoteFaces.delete(card.agentId)
      inOrder(card.agentId, () => { void cable.questionClose(card.agentId, remoteId(card)) })
    }
    remoteSay([...rang, ...shown, ...closed].map(({ agentId }) => agentId), new Set(shown.map(({ row }) => row)), closed.length > 0)
    // One behind its agent's open question has not rung yet.
    for (const card of rang) remoteTaken(card, card.ring !== 'held')
    for (const card of shown) remoteTaken(card, false)
  }
  /** Another computer's row rings here: counted, and as its turn's failure where [card], that turn's card, rang. A pane
   *  question's is one need with its frame, which may come before the row or after (Decision 8): one ring, whichever rang. */
  const remoteRowRang = (row: RemoteRow, card = false): void => {
    count((usage) => usage.remoteRow(row.kind, 'rang'))
    if (ofStop(row)) remoteStopRang(row.agent.id, row.agentId, card)
    else if (row.kind === 'question') questionRang(row.agent.id, row.id, 'remote', true, row.agentId)
    else rung((rings) => rings.waitRang(remoteWait(row), row.agentId, 'remote', alreadyOnScreen(row.agentId)))
  }
  /** A wait of theirs that came under a window's tab here rings as the tab goes, as this computer's own does (showWaits),
   *  and never once the dials that say `needs` went meanwhile: one that comes later is told it quiet. */
  const remoteWaitsShown = (): void => {
    const waits = remote.remoteRows().filter(({ kind }) => kind === 'wait')
    const needed = cable.wantsNeeds()
    for (const row of needed && heldOnTab() ? [] : waits) {
      if (row.ring !== 'held') continue
      row.ring = needed ? monotonic() : undefined
      if (needed) remoteRowRang(row)
    }
    // A card one held back shows while the tab covers it, or once no dial draws it.
    if (waits.length > 0) remoteSay(waits.map(({ agentId }) => agentId))
  }
  /** Another computer's own rows here changed (#5683): drawn by the dials that say `needs` alone, so none rings without one. */
  const remoteRowsChanged = ({ added, rang, changed, closed, here }: RemoteRowChange): void => {
    const rings = new Set(cable.wantsNeeds() ? rang : [])
    const covered = heldOnTab()
    for (const row of rings) {
      if (covered && row.kind === 'wait') {
        rings.delete(row)
        row.ring = 'held'
      } else row.ring = monotonic()
    }
    if (cable.wantsNeeds()) for (const { kind } of added) count((usage) => usage.remoteRow(kind, 'shown'))
    // One a sync's answer showed first is news as its own post rings it.
    for (const row of new Set([...added, ...rang])) {
      const { agentId, agent, kind, made } = row
      const end = ofStop(row) && made !== undefined ? endNew(agentId) : undefined
      // The quota row of a stop whose turn's card the dials here were told first takes its place, as this computer's own
      // does (quotaStopped).
      if (end && kind === 'quota') endReplaced(agentId, row.line, { id: row.row, newAt: remoteNewAt(row) }, true)
      // Where that card rang it is the ring the person heard, counted as the failed turn it told: the row rings no second
      // time, and a quiet one names its kind alone.
      if (end?.rang && kind === 'quota') {
        rings.delete(row)
        if (rang.includes(row)) remoteStopRang(agent.id, agentId, true)
        else rung((counts) => counts.failedKind(agentId, 'quota'))
      }
      if (rings.has(row)) remoteRowRang(row, end?.rang === true)
    }
    for (const row of closed) {
      remoteClosed(row)
      count((usage) => usage.remoteRow(row.kind, 'closed'))
      if (here || !ofQuestion(row)) continue
      // Its own computer closed it: so is its question, whose close by the fleet may be lost, or come later.
      questionCloseRung(row.agent.id, row.id)
      farNoted(row.agent.id, { row: row.id, queued: false, said: false, machineId: row.machineId, ...farOpen.get(row.agent.id), early: true })
    }
    // The card each held back comes after it.
    if (closed.length > 0) remoteSay(closed.map(({ agentId }) => agentId))
    for (const row of [...added, ...changed]) remoteTaken(row, rings.has(row))
    needsChanged()
  }
  /** The card or row of that id here. */
  const remoteHeld = (row: string): RemoteCard | RemoteRow | undefined => remote.card(row) ?? remote.remoteRow(row)
  /** The cards on the dials as drawer rows, newest first, as a card here is one. */
  const remoteDrawer = (): UnreadNotification[] => [...remoteFaces.values()].reverse()
    .map(({ agentId, machineId, line }) => ({ agentId, machineId, question: true, text: line }))
  /** The computer a tapped card or row is on: its row's, or with none named the one its agent's card shows on the dials, or
   *  the row of an agent known here by an id of its own alone (RemoteNotices.agentOf, #6459). None for any other tap, a pane
   *  agent of that computer with no card here among them, which opens as it did. */
  const remoteWhere = (agentId: string, rowId?: string): string | undefined => {
    const held = rowId !== undefined ? remoteHeld(rowId) : remoteFaces.get(agentId)
      ?? remote.remoteRows().find((row) => row.agentId === agentId && row.agent.id !== agentId)
    return held?.agentId === agentId ? machineName(held.machineId) : undefined
  }
  /** Who an agent outside a pane there is: no list here holds it. */
  const remoteFrom = (agentId: string): { name: string; engine: string; machine: string } | undefined => {
    const held = [...remote.cards(), ...remote.remoteRows()].find((each) => each.agentId === agentId)
    return held && { name: held.agent.name, engine: held.agent.engine ?? '', machine: machineName(held.machineId) }
  }
  /** The rows a Reply or a pick is on its way for: one answer a card at a time, from whichever dial, as a card's here. */
  const remoteSending = new Set<string>()
  /** The card or row of that id goes from the dials here, as the person's. */
  const remoteDone = (row: string): void => {
    if (!remote.done(row)) remote.remoteRowDone(row)
  }
  /** A Reply on that card, or on a row with one, a quota stop's (#5683), pinned as a card here is. Its computer quotes a
   *  card's line and sends the words, so only its row and agent are read here; its engine is unread, as no Clarify is
   *  offered. */
  const remotePin = (row: string, agentId: string): PinAnswer => {
    const held = remoteHeld(row)
    if (!held || held.agentId !== agentId || ('act' in held && held.act !== 'v')) return { ok: false, why: 'gone' }
    if (remoteSending.has(row)) return { ok: false, why: 'sending' }
    return { ok: true, pin: { id: row, agentId, engine: held.agent.engine ?? 'claude', session: '', line: held.line, at: held.at } }
  }
  /** The words of a Reply go to the computer of that card or row, which sends them as its own dial's Reply and says how it
   *  went. Sent or held, it goes here as a local Reply's does; not sent, it stays, to try again. Never thrown into the
   *  dial. */
  const remoteReply = async (pin: ReplyPin, words: string): Promise<SendOutcome> => {
    const held = remoteHeld(pin.id)
    if (!held) return { ok: false, message: 'Answered elsewhere.' }
    if (remoteSending.has(pin.id)) return { ok: false, message: 'Still sending.' }
    remoteSending.add(pin.id)
    rung((rings) => rings.acted(held.agentId))
    try {
      const told = parseNoticeAnswerOutcome(await noticeAsk(held.machineId, 'notice_answer', { id: held.id, reply: words }, NOTICE_POST_WAIT_MS))
      if (told?.outcome === 'sent' || told?.outcome === 'held') {
        part.call('dial', () => remoteDone(held.row))
        return told.outcome === 'held' ? { ok: true, queued: true } : { ok: true }
      }
      // Its computer holds it no more: it goes here too, never to be tried again.
      if (told?.outcome === 'closed') {
        part.call('dial', () => remoteDone(held.row))
        return { ok: false, message: 'Answered elsewhere.' }
      }
      return { ok: false, message: told?.message ?? 'Not sent. Try again.' }
    } catch (error) {
      log(`[device] notice · answer · failed · ${errorKind(error)}`)
      return { ok: false, message: `Not sent: ${machineName(held.machineId)} did not answer.` }
    } finally {
      remoteSending.delete(pin.id)
    }
  }
  /** Send on another computer's usage-limit menu (#5683): that computer picks it as its own dial's Send would, and the
   *  row's next post tells what became of it, so only a menu gone there goes here at once. One pick at a time a row; one
   *  that failed on its way may be tried again. The press is counted here (Decision 8). Whether it was taken. */
  const remotePick = (row: string, key: MenuKey): boolean => {
    const held = remote.remoteRow(row)
    if (held?.kind !== 'menu' || remoteSending.has(row)) return false
    remoteSending.add(row)
    rung((rings) => rings.acted(held.agentId))
    if (key !== 'upgrade') count((usage) => usage.used())
    void noticeAsk(held.machineId, 'notice_answer', { id: held.id, pick: key }, NOTICE_POST_WAIT_MS)
      .then((answer) => {
        if (parseNoticeAnswerOutcome(answer)?.outcome === 'closed') part.call('dial', () => remoteDone(row))
      })
      .catch((error: unknown) => log(`[device] notice · pick · failed · ${errorKind(error)}`))
      .finally(() => { remoteSending.delete(row) })
    return true
  }
  /** ✕ on that card or row: it goes from the dials here at once, and its computer is told, which closes it everywhere.
   *  Whether it went. */
  const remoteIgnored = (row: string): boolean => {
    const held = remoteHeld(row)
    if (!held) return false
    rung((rings) => rings.acted(held.agentId))
    remoteDone(row)
    void noticeAsk(held.machineId, 'notice_answer', { id: held.id, close: true }, NOTICE_POST_WAIT_MS)
      .catch((error: unknown) => log(`[device] notice · close · failed · ${errorKind(error)}`))
    return true
  }
  /** That agent left: its proceeding card goes, which opened no wait. Its waiting and plain cards leave the dial and keep
   *  their waits, for its leaving answers none of its asks (Ken, 2026-12-07; a plain card since
   *  docs/plans/2026-12-08-dial-needs-list-design.md). Only its leaving, never a turn's start, which cannot tell whether
   *  the person answered (2026-11-27: another agent's message started the turn, and the card went unseen). The devices
   *  stopping empties the lists, and is no agent's leaving. */
  const endNotice = (agentId: string): void => {
    if (!stopped) part.call('notices', () => notices.ended(agentId))
  }
  /** A new card shown is a wait on the person of its own, unless its agent says it proceeds (Decision 8); one the limits
   *  made quiet never rang, so its answer is no ring answered. A proceeding card ends no other card's wait: it no longer
   *  takes a plain card's place (docs/plans/2026-12-08-dial-needs-list-design.md). [open]: the caller's waiting and plain
   *  cards with it, for the day's peak. */
  const noticeShown = (caller: NoticeCaller, card: NonNullable<NoticeOutcome['card']>, open: number): void => count((usage) => {
    const { agentId, host } = caller
    if (card.kind === 'waiting') countWaiting((counts) => counts.waitingShown(waitingAgent(caller)))
    // A ring after a yes, once a yes (Part 5's counts): an outside agent's while the hold its yes started lasts, never one a
    // reminder alone started, whose ring the reminder counts; a Harness agent's while its continuation runs, till that
    // one's done, as the devices hold no stop of its: its reader continues the turn (rangInContinuation).
    const rang = host === 'harness' ? rangInContinuation(agentId) : nudgeOf(agentId)?.counts && observed?.rangInHold(agentId)
    if (rang) usage.nudgeRang(rang)
    usage.noticeOpen(agentId, open)
    if (card.kind !== 'proceeding') usage.waitOpened(noticeWait(agentId, card), agentId, true, card.quiet)
  })
  /** A tap that names its row answers what that one waits on, from the dial: a card's wait ends by it, as the shown one's
   *  does by a tap that names none; a prompt's and a pane question's end as they are answered where they are asked. A card
   *  of another agent, or one that went, is no answer, nor is a quota stop's row (#5343) or a stopped turn's (#5545): no wait
   *  (docs/product-measurement.md), and never its agent's question. */
  const rowTapped = (usage: DialUsage, agentId: string, rowId: string): void => {
    const card = notices.card(rowId)
    if (card) {
      // A dial's row may still name the id a card was filed under before it moved to its agent.
      if (!notices.ownedBy(rowId, agentId)) return
      const key = noticeWait(card.agentId, card)
      usage.answeredOnDial(key)
      usage.waitEnded(key, 'answered')
      return
    }
    if (QUOTA_ROW_ID.test(rowId) || STOPPED_ROW_ID.test(rowId) || REMOTE_ROW_ID.test(rowId)) return
    const row = needRows().find(({ id }) => id === rowId)
    if (row?.agentId !== agentId) return
    if (row.kind === 'wait') {
      usage.answeredOnDial(`outside:${agentId}`)
      return
    }
    // A pane's row with no question open: a startup dialog outside a pane (#5624), a process's or herdr's, which rang no
    // wait, and whose tap opened the pane it is answered in.
    const open = questionsOpen.get(agentId)
    if (open) usage.answeredOnDial(questionWait(agentId, open.requestId))
  }
  /** The caller's cards, oldest first, for `harness device notify --list`: found as its notice finds it, so it names its
   *  own alone. */
  const noticeList = (who: NoticeWho): NoticeCard[] => {
    let cards: NoticeCard[] = []
    part.call('notices', () => {
      // By the wall clock a card was shown by: one ahead of a clock set back is new, never an age the command drops.
      const now = Date.now()
      cards = notices.list(noticeCaller({ text: '', ...who }))
        .map(({ id, at, kind, line }) => ({ id, ageS: Math.max(0, Math.floor((now - at) / 1000)), kind, line }))
    })
    return cards
  }
  /** The caller closes its card by its id, or all of them, for `harness device notify --done`: how many went. Another
   *  agent's id, or one no card has, closes nothing. */
  const noticeDone = (who: NoticeWho, id: string): number => {
    let closed = 0
    part.call('notices', () => {
      const caller = noticeCaller({ text: '', ...who })
      closed = notices.done(caller, id)
      // A close is a look at its list, as a ring is (docs/plans/2026-12-08-dial-needs-list-design.md, Decided 6).
      reminder.closed(caller.agentId, closed)
    })
    return closed
  }
  /** Another question of that agent closed: its notice, covered or held back by it, is asked again, and its rows are back. */
  const reaskNotice = (agentId: string): void => {
    part.call('notices', () => notices.reask(agentId))
    needsChanged()
  }

  // ── a second look when a turn stops (docs/plans/2026-11-26-needs-you-right-design.md, Part 5) ───────────────────────
  //
  // `harness device claude stop` and `codex stop` report each stop of a session whose dial skill is on, and whether its
  // answer's tail asks the person something. An ask gets a yes only when the spec's three conditions hold: a dial attached,
  // the skill on, no notice rung in this turn; whoever is with the agent (Ken, 2026-12-15, #5489). The skill being on is
  // the hook's to read, as only it knows its session's home (decision 4). A report that does not ask only releases the
  // stop the observed source holds for it: every stop sends one, so its end need not wait out the grace (decision 18). An
  // agent said yes to is not stopped again until the once rule ends (nudgedAgents).
  const nudgeTally = createEngineTally('[device] nudge', ['claude', 'codex'], ['yes', 'no ask', 'no dial', 'notice', 'nudged'], log)
  /** The tally's word for each reason a no held: Clarify's turn and the once rule read as nudged, as they did. */
  const NUDGE_WORDS = { no_dial: 'no dial', rang: 'notice', clarify: 'nudged', cooldown: 'nudged' } as const satisfies Record<DialNoNudge, string>
  /** Whether a dial hears this computer's notices: one attached here, a dial host that took one of its cards within the
   *  minute, or a dial host on the list now (#5597). */
  const reach = (): boolean => {
    const took = posts.lastTakenAt()
    return cable.isConnected || (took !== undefined && monotonic() - took < NOTICE_REACH_MS) || hosts().length > 0
  }
  /** Whether that agent's ask gets a second look. Each ask is counted with whether its agent rang as the answer reads it
   *  (docs/plans/2026-12-01-dial-stop-counts-design.md): the count changes no answer. */
  const askedYes = (engine: NudgeAsk['engine'], agentId: string): boolean => {
    const rang = rangThisTurn.has(agentId)
    // The first reason that held, read once in the answer's own order: it is both the answer and the no's count, so the
    // count changes no answer.
    const why: DialNoNudge | null = !reach() ? 'no_dial' : rang ? 'rang'
      // Clarify's turn gets none (Diego, 2026-12-01): an agent asked to ask again in its own app is not pushed to ring. By its
      // caller, as its notice: one a Harness pane holds is nudged.
      : observed?.clarifyLook(agentId) ? 'clarify' : nudgeOf(agentId) ? 'cooldown' : null
    nudgeTally(engine, why === null ? 'yes' : NUDGE_WORDS[why])
    count((usage) => usage.stopHeard(engine, true, rang))
    if (why !== null) count((usage) => usage.stopNotNudged(engine, why))
    else {
      noteNudged(agentId, engine)
      count((usage) => usage.nudgeYes(engine))
    }
    return why === null
  }
  const remindTally = createEngineTally('[device] remind', ['claude', 'codex'], ['yes', 'no dial', 'none open', 'looked', 'again', 'clarify', 'recent'], log)
  const REMIND_WORDS = { no_dial: 'no dial', none_open: 'none open', looked: 'looked', again: 'again', clarify: 'clarify', recent: 'recent' } as const satisfies Record<RemindNo, string>
  /** The caller's open cards to remind it of at this stop, or none (cable/noticeReminder.ts): at every report, an ask or
   *  not, the person there or not, as its list must be right either way. Found as its notice finds them, its restored ones
   *  included, so it names its own alone. */
  const remindAtStop = (engine: NudgeAsk['engine'], caller: NoticeCaller, again: boolean): ReminderCard[] | undefined => {
    const { agentId } = caller
    // Whatever this stop gets, what follows it is not the turn after an earlier reminder.
    remindedHarness.delete(agentId)
    const answer = reminder.stopped(agentId, {
      attached: reach(), again, clarify: observed?.clarifyLook(agentId) === true, cards: notices.list(caller),
    })
    if ('why' in answer) {
      remindTally(engine, REMIND_WORDS[answer.why])
      return undefined
    }
    remindTally(engine, 'yes')
    if (caller.host === 'harness') {
      remindedHarness.set(agentId, monotonic())
      if (remindedHarness.size > RANG_MAX) remindedHarness.delete(remindedHarness.keys().next().value as string)
    }
    return answer.cards
  }
  /** Whether the agent that stopped gets a second look, and the open cards it is reminded of. A no to both lets the
   *  observed source tell its stop; a yes or a reminder holds its turn's end while the agent goes on, as either sends it
   *  back to work. A report that does not ask is counted as one. A hook older than the reminder sends no `again` and reads
   *  no cards: it is reminded of none, so nothing of a reminder it would not print is counted, kept or held for. */
  const nudged = ({ engine, sessionId, ask, again }: NudgeAsk): NudgeAnswer => {
    const caller = noticeCaller({ text: '', engine, sessionId })
    const yes = ask && askedYes(engine, caller.agentId)
    if (!ask) {
      nudgeTally(engine, 'no ask')
      count((usage) => usage.stopHeard(engine, false, false))
    }
    const cards = again === undefined ? undefined : remindAtStop(engine, caller, again)
    // A stop with no yes: what holds its turn from here, a reminder's hold or none, is no yes's.
    const said = nudgedAgents.get(caller.agentId)
    if (!yes && said) said.counts = false
    const agentId = observedAgentId(engine, sessionId), goesOn = yes || cards !== undefined
    observed?.stopReported(agentId, goesOn)
    part.call('outside', () => chiefObserved?.stopReported(agentId, goesOn))
    return cards ? { nudge: yes, cards } : { nudge: yes }
  }
  /** The outside sources' lists as they are now: a restored notice waiting for one of their agents finds it, and a card
   *  of a session no list held moves to the one that holds it, in its app. */
  const lookOutside = (entries: HostEntry[]): void => part.call('notices', () =>
    notices.look(false, () => entries.map(({ agent }) => ({ ...listedAgent(agent.id, agent), host: agent.host }))))
  /** The core's agents as last read: a restored notice waiting for a Harness agent finds it, and a card filed before this
   *  read held its session moves to it. */
  const lookHarness = (): void => part.call('notices', () =>
    notices.look(true, () => core.agents.advertised().map((session) => listedAgent(session.agentId, session))))

  /** The ids on the dials' lists, built now, which reads the core's agents again. Every list a dial can hold: the one
   *  ring, and the shown app's for a dial that says appFilter, read only while one is connected, as that read can switch
   *  the app, which no older dial shows. The Pro reads the scope as the round dial does (O19, #4862), so the shown app's
   *  list is both dials'. */
  const listedIds = async (): Promise<Set<string>> => {
    const apps = cable.wantsApps() ? [cableHost.listAgentSnapshot({ apps: true })] : []
    const lists = await Promise.all([cableHost.listAgentSnapshot(), ...apps])
    return new Set(lists.flatMap((list) => list.agents.map((agent) => agent.id)))
  }
  /** opencode's sessions first listed and not yet found on the dial's lists, each with the cards held for it. opencode
   *  lists a session Harness started before the devices' copy of the core's agents, read again only at a list build,
   *  holds the session Harness bound to it: that build gives the row to Harness, whose own cards are the turn's. */
  const checking = new Map<string, DialEvent[]>()
  const tellOf = (agentId: string, event: DialEvent): void => {
    const held = checking.get(agentId)
    if (held) held.push(event)
    else tell(event)
  }
  /** Builds the dial's lists, then tells the cards held for those of `batch` they hold. One listed again meanwhile is in
   *  a later batch too, whose check tells what it held since. A build that fails tells none and holds them no longer:
   *  held for good, each later card of theirs would be. */
  const check = async (batch: Map<string, DialEvent[]>): Promise<void> => {
    try {
      const listed = await listedIds()
      for (const [agentId, held] of batch) if (listed.has(agentId)) for (const event of held) tell(event)
    } finally {
      for (const agentId of batch.keys()) checking.delete(agentId)
    }
  }

  /** An outside agent's failed turn as the dials are told it. One an outside Codex's rollout told (#5547) carries Codex's
   *  words, masked by the observed source, and a quota stop in them takes its Needs you row first, as the plugin's report
   *  does; the card is told next, unless the tab holds the dials. Any other carries no words, as its source gives none. */
  const outsideError = (entry: HostEntry, card: Omit<DialEvent, 'kind'>): DialEvent => {
    const { agent } = entry
    const present = outsidePresent(entry)
    const text = entry.source === observed ? observed.failureOf(agent.id) : undefined
    if (text === undefined) return { ...card, kind: 'error', from: { source: entry.source === observed ? 'hook' : entry.source === hcSource ? 'herdr_core' : 'listing', present } }
    const stop = quotaStop(text, Date.now())
    const quota = stop ? quotaStopped(agent.id, stop, 'codex', agent.host, `codex:${agent.sessionId}`, !heldOnTab(), 'rollout') : undefined
    return { ...card, kind: 'error', text, ...(quota !== undefined && { quota }), from: { source: 'rollout', present } }
  }
  /** What changed among them, told: run whenever a source of theirs says its list changed. */
  const outsideTurn = (): void => {
    const entries = outsideEntries()
    showWaits(entries)
    // Before `told` is read: an agent listed for the first time takes its restored notice here, under the id the notice
    // was kept by.
    lookOutside(entries)
    const ids = new Set(entries.map((entry) => entry.agent.id))
    const fresh = new Map<string, DialEvent[]>()
    for (const id of told.keys()) {
      if (ids.has(id)) continue
      told.delete(id)
      prompted.delete(id)
      chiefTold.delete(id)
      rung((rings) => rings.left(id))
      endNotice(id)
      // Gone as a deleted agent is: its failure's row on the round dial's drawer has nothing left to open, and its quota
      // stop's row nobody left to answer (#5343).
      failureOpened(id)
      quotaGone(id, 'left')
    }
    for (const entry of entries) {
      const { agent } = entry
      const was = told.get(agent.id)
      // A resting row (the Claude app's store) says nothing and keeps the record of the copy before it: the app resumes a
      // session moments after it ended its process, and the hooked copy's done, told once, is not told again.
      if (agent.resting && was) continue
      const card = { agentId: agent.id, text: '', recap: '', subagent: false }
      // A wait whose line changed is told again.
      const line = waiting(entry)
      if (was?.state === agent.state && was.line === line) {
        // The answer is read after the turn ends (observed.ts), so its summary follows the done. One still the last
        // turn's (this turn's was not found) is not said again.
        if (agent.state === 'done' && agent.lastAnswer && agent.lastAnswer !== was.answer) {
          was.answer = agent.lastAnswer
          outsideEnded(entry, agent.lastAnswer)
          // Cut as a Harness agent's turn is: markdown gone from the headline and the text under it.
          const cut = deriveAnswerCard(agent.lastAnswer)
          if (cut) tellOf(agent.id, { ...card, kind: 'summary', ...cut })
        }
        continue
      }
      // Its listed state left error with no turn start (an unchanged one went on above): the failed turn it rang is over.
      if (was?.state === 'error' && !busy(entry)) rung((rings) => rings.errorLeft(agent.id))
      told.set(agent.id, { state: agent.state, line, answer: agent.lastAnswer })
      if (agent.state === 'done' && agent.lastAnswer && agent.lastAnswer !== was?.answer) outsideEnded(entry, agent.lastAnswer)
      else if (agent.state === 'error') outsideEnded(entry, (entry.source === observed ? observed.failureOf(agent.id) : undefined) ?? '', true)
      if (!was && entry.source === opencode) {
        const held: DialEvent[] = []
        fresh.set(agent.id, held)
        checking.set(agent.id, held)
      }
      // Only an observed agent has a hook to say its turn started (port.observed): another's going busy is its next turn.
      if (entry.source !== observed && busy(entry) && !(was && busyState(was.state))) {
        count((usage) => {
          // One listed at work the first time may have begun before this look, and been counted: a dial comes back mid-turn.
          if (was) usage.turned(agent.id)
          usage.turnStarted(agent.id)
        })
        rung((rings) => rings.turnStarted(agent.id, false))
      }
      // An agent a listing names for the first time ended no turn the dial saw: herdr says done of any turn that ended in a
      // pane it has not focused, and lists it again at each plug-in, reconnect and unfold. An observed one is first heard
      // by its hook, which may be the turn's end.
      const ended = was !== undefined || entry.source === observed
      if (busy(entry)) tellOf(agent.id, started(entry))
      else if (ended && agent.state === 'done') tellOf(agent.id, { ...card, kind: 'done' })
      // With its source and whether the person was with it, for the ring counts: the entry is at hand here.
      else if (ended && agent.state === 'error') tellOf(agent.id, outsideError(entry, card))
    }
    if (fresh.size) part.call('dial', () => check(fresh))
    count((usage) => usage.agentsPresent(outsideRunning(entries)))
  }
  // ── Orca's chats ───────────────────────────────────────────────────────────────────────────────────
  //
  // Read on pushes alone, while a dial is attached or Chief listens (docs/plans/2026-11-23-dial-orca-chats-design.md, decided 3): its
  // attach, Orca's settle in front, a new worktree from the plugin and a hook of a chat the source does not list, the
  // moments a chat can appear or matter. Orca tells no change of its own, and a poll would run `orca` all day for a list
  // that changes when the person works in Orca.
  /** The Orca ids of hooked chats a read was asked for since the dial came, kept to those the observed source still names:
   *  each asks once, so a chat Orca's list leaves out (a read that failed, an Orca too old to list chats) costs no
   *  `orca agent list` at every hook of every agent. */
  let chatsAsked: ReadonlySet<string> = new Set()
  /** A read, only while a dial is attached or Chief listens: else nothing is read or kept. Orca's worktree list comes with
   *  a dial's alone, while the worktree the plugin names is not in the map: a detach empties the map, and the same worktree still on screen at
   *  the next attach is no new worktree to ask for it (a dial plugged back in held that worktree's terminals alone,
   *  2026-11-25). */
  const readChats = (chats: OrcaChatSource): void => {
    if (!dialOn && !chiefReads) return
    chats.read({ worktrees: dialOn && orcaWorkspace !== undefined && worktreeOnScreen(chats, orcaWorkspace) === undefined })
  }
  /** A hook that names a listed chat's session folds its row into the hooked copy now, before the dial's look, so the dial
   *  never gets the chat twice; one that names a chat the source does not list asks for a read. A chat is a hooked agent
   *  with a chat's pane: an agent in an Orca terminal names its Orca session too, and Orca lists it as a terminal. */
  const heardChats = (source: ObservedSource, chats: OrcaChatSource): void => {
    chats.refold()
    if (!dialOn && !chiefReads) return
    const heard = [...source.orcaSessions()].flatMap(([orcaId, { engine, sessionId }]) =>
      source.paneOf(observedAgentId(engine, sessionId), ORCA_CHAT_ADAPTER) === orcaId ? [orcaId] : [])
    const asked = chatsAsked
    chatsAsked = new Set(heard.filter((orcaId) => asked.has(orcaId) || chats.worktreeOf(orcaId) === undefined))
    if (heard.some((orcaId) => !asked.has(orcaId) && chats.worktreeOf(orcaId) === undefined)) readChats(chats)
  }
  if (observed && orcaChats) observed.onChange(() => part.call('orca-chat', () => heardChats(observed, orcaChats)))
  // Before the dial's look, so an agent CTerm put to sleep has its resting row as its running copy ends.
  if (ctermSleeping) observed?.onChange(() => part.call('cterm', () => ctermSleeping.look()))
  observed?.onChange(() => part.call('dial', outsideTurn))
  herdr?.onChange(() => part.call('dial', outsideTurn))
  // A hook or the scan listing a process the dialog look holds, or herdr naming its agent's session, closes its row at
  // once, not at the next look (#5624).
  observed?.onChange(() => part.call('dialogs', () => dialogs?.recheck()))
  herdr?.onChange(() => part.call('dialogs', () => dialogs?.recheck()))
  // Before the dial's look, which then sees each session the scan found in the terminal it runs in.
  hcSource?.onChange(() => part.call('observed', () => observed!.placeHerdr()))
  const placeChiefHerdr = (): void => part.call('outside', () => chiefObserved?.placeHerdr())
  hcSource?.onChange(placeChiefHerdr)
  hcSource?.onChange(() => part.call('dial', outsideTurn))
  cmuxSource?.onChange(() => part.call('dial', outsideTurn))
  opencode?.onChange(() => part.call('dial', outsideTurn))
  claudeAppSource?.onChange(() => part.call('dial', outsideTurn))
  // Before the dial's look, so a hooked copy of a listed thread is named as the app names it; setPaneNames tells only a
  // change. No thread is placed at the app's pane: a terminal thread's tap stays its terminal's.
  const nameThreads = (): void => part.call('codex-app', () => {
    observed!.setPaneNames('codex', areAppsChiefs() ? new Map() : codexAppSource!.paneNames(), new Map())
  })
  codexAppSource?.onChange(nameThreads)
  const nameChiefThreads = (): void => part.call('outside', () => {
    if (codexAppSource) chiefObserved?.setPaneNames('codex', codexAppSource.paneNames(), new Map())
  })
  codexAppSource?.onChange(nameChiefThreads)
  codexAppSource?.onChange(() => part.call('dial', outsideTurn))
  ctermSleeping?.onChange(() => part.call('dial', outsideTurn))
  // Before the dial's look, so a hooked copy of a listed chat is named as Orca names it; setPaneNames tells only a change.
  const nameChats = (): void => part.call('orca-chat', () => {
    const isHidden = areAppsChiefs()
    observed!.setPaneNames(ORCA_CHAT_ADAPTER, isHidden ? new Map() : orcaChats!.paneNames(), isHidden ? new Map() : orcaChats!.placed())
  })
  orcaChats?.onChange(nameChats)
  const nameChiefChats = (): void => part.call('outside', () => {
    if (orcaChats) chiefObserved?.setPaneNames(ORCA_CHAT_ADAPTER, orcaChats.paneNames(), orcaChats.placed())
  })
  orcaChats?.onChange(nameChiefChats)
  // The chats' places in Orca's ring follow Orca's list (rankOrca, below).
  orcaChats?.onChange(() => part.call('orca', () => rankOrca(orcaChats)))
  orcaChats?.onChange(() => part.call('dial', outsideTurn))
  // After the dial's look, so its ring holds the chat it turns to.
  orcaChats?.onChange(() => part.call('dial', () => chatListed(orcaChats)))
  // A part of its own, and after all that is the dial's.
  for (const source of [herdr, hcSource, cmuxSource, opencode, claudeAppSource, codexAppSource, ctermSleeping, orcaChats]) {
    source?.onChange(() => part.call('outside', () => outsideList?.changed()))
  }
  /** One of the observed source's timers, each run guarded as a notice is: one that throws is logged and the next runs. */
  const every = (ms: number, run: () => unknown): ReturnType<typeof setInterval> => {
    const timer = setInterval(() => part.call('observed', run), ms)
    timer.unref()
    return timer
  }
  /** [run] of the observed source, and of Chief's copy with it: asked in one turn, the two share a read of the processes. */
  const bothLook = (run: (source: ObservedSource) => Promise<void>): Promise<void> => {
    const copy = chiefObserved
    if (chiefReads && copy) part.call('outside', () => run(copy))
    return run(observed!)
  }
  const tickBoth = (): Promise<void> => bothLook((source) => source.tick())
  const timers = observed ? [every(OBSERVED_TICK_MS, tickBoth), every(TURN_CHECK_MS, () => bothLook((source) => source.checkWorking()))] : []
  /** A look at the processes for each session that ended, once it is old enough to go: the 30 s one leaves it listed for
   *  up to 40 s. One per listed session (fifty at most), a later end of it putting its look off. */
  const endings = new Map<string, ReturnType<typeof setTimeout>>()
  /** A look at the processes for each Claude Code whose held poll lost its client, and for each session that ended: a
   *  closed pane or a removed worktree sends no session-end hook, and its row waited for the 30 s look (the dial eval's
   *  Orca O14/O15); a closed terminal's ended session waited for the endings' 10 s (VS Code V2). A poll a newer one
   *  replaced, and a session ended in a process that runs on (a /clear), is looked at too, and its look finds the
   *  process running and changes nothing: one read of the process table. Apart from the endings, so these quick looks
   *  never put off a session's own ended look. */
  const leavings = new Map<string, ReturnType<typeof setTimeout>>()
  const lookLater = (looks: Map<string, ReturnType<typeof setTimeout>>, ms: number, agentId: string): void => {
    if (!outside(agentId)) return
    clearTimeout(looks.get(agentId))
    const timer = setTimeout(() => { looks.delete(agentId); part.call('observed', tickBoth) }, ms)
    timer.unref()
    looks.set(agentId, timer)
  }
  const dropEnded = (agentId: string): void => lookLater(endings, ENDED_MS, agentId)
  /** Each observed agent mid-turn that a dial lists (sixteen at most of the fifty in each list), told again: the dial forgets
   *  a turn it hears nothing of for 25 s, and one that just came, whose window just closed, or whose app the dial was just
   *  turned to, has heard nothing of it yet. */
  const remind = async (): Promise<void> => {
    const mid = outsideEntries().filter(busy)
    if (!mid.length || heldOnTab()) return
    const listed = await listedIds()
    for (const entry of mid) if (listed.has(entry.agent.id)) tell(started(entry))
  }

  // ── Orca's ring in Orca's tab order ────────────────────────────────────────────────────────────────
  //
  // Read from Orca's layouts (`orca terminal list --include-visual-layouts`) each time an agent enters or leaves Orca's
  // ring while a dial is attached, one read at a time (docs/plans/2026-11-16-dial-orca-focus-order-design.md, decided 2);
  // and, for the titles Orca's tabs take after that read, at a turn's start or end in an Orca terminal, at most once in
  // ORCA_TITLES_MS, and once ORCA_CAME_MS after agents come (2026-12-07). Never polled: a tab dragged or renamed with
  // no agent coming, going or turning waits for the next of those, as a poll would run Orca's CLI every few seconds for
  // as long as a dial is attached, for a change that seldom comes. A part of its own: a throw on its path costs the dial
  // nothing.
  const orcaReads = deps.orcaReads ?? createOrcaReads(apps)
  /** Orca's ring as the attached dial has it: its members with their Orca panes at the last check, and whether a change
   *  during the read under way asks for one more. A new one at each detach, so a read from before it lands on nothing. */
  let orcaRing: { members?: ReadonlySet<string>; again: boolean } = { again: false }
  /** A read runs: Orca's CLI is asked one at a time, across a detach too. */
  let ordering = false
  /** When the latest read was asked, by the devices' clock: none yet is long ago. */
  let orcaReadAt = -Infinity
  /** Each agent on Orca's ring in its terminals that set off or shared a read ORCA_CAME_MS after it came: kept while it
   *  stays, so it asks for that read once. Emptied as the last dial goes. Bounded as the ring is, by its sources' own caps
   *  (the observed source holds 50 sessions), as one that leaves is dropped. */
  const orcaCame = new Set<string>()
  /** The one read ORCA_CAME_MS after an agent came, shared by every agent that comes while it waits: a read for each made
   *  forty agents coming a second apart run Orca's CLI forty more times (2026-12-07, the dial eval's S5). */
  let orcaCameRead: ReturnType<typeof setTimeout> | undefined
  /** The agents of orcaCame that read waits for: once none of them is left on the ring, it is dropped. */
  const orcaCameWaiting = new Set<string>()
  const dropOrcaCameRead = (): void => { clearTimeout(orcaCameRead); orcaCameRead = undefined; orcaCameWaiting.clear() }
  /** The agents on Orca's ring in its terminals: the merged list's, as the dials list them. Not its chats, the chat
   *  source's rows and the hooked copies with a chat's pane: a chat has no terminal, so it takes no tab's place, rank or
   *  name, asks no read of Orca's layouts as it comes and goes, and is no candidate for a terminal by elimination, where
   *  a chat in an agent's folder left that agent unplaced. */
  const orcaAgents = (source: ObservedSource): HostAgent[] => registry.entries().map(({ agent }) => agent).filter(({ id, app }) =>
    app === 'orca' && !orcaChats!.placed().has(id) && source.paneOf(id, ORCA_CHAT_ADAPTER) === undefined)
  const orcaIds = (source: ObservedSource): string[] => orcaAgents(source).map(({ id }) => id)
  /**
   * The Orca terminal of each agent on Orca's ring with no Orca pane, by elimination (the design's decided 7): one the
   * attach scan found has none until its first hook, and an idle one sends none, while Orca's list names no terminal's
   * process or tty. The terminal Orca saw that agent's engine start in, in its folder, that no agent with an Orca pane
   * holds, when it is the only one such and the agent the only one with none there; anything else places nobody. For its
   * order, its tab's name, and the terminal a rest or a tap switches to: never its pane, so no words reach it and no focus
   * line finds it.
   * Agents under tmux are placed by their client (docs/plans/2026-11-27-orca-tmux-follow-focus-design.md §1): two panes
   * of one engine under one tmux in one Orca tab are two candidates for its terminal, which the rule above leaves both
   * unplaced, so off the ring of the worktree on screen. When every candidate of that only terminal runs under tmux on one
   * client, the client is placed there, and with it every agent of that client in that folder, whatever its engine. A
   * candidate with no client or another one, or a client two terminals would take, places nobody: the dial never guesses
   * a session (decision 2). The clients placed, by handle, are returned beside the agents.
   */
  const placeInOrca = (source: ObservedSource, terminals: readonly OrcaTerminal[]): { placed: Map<string, string>; clients: Map<string, string> } => {
    const add = <T>(to: Map<string, T[]>, key: string, value: T): void => { to.set(key, [...to.get(key) ?? [], value]) }
    // By folder and engine: the agent's, and the terminal's worktree and the agent Orca saw there, compared as they are.
    const at = (folder: string, engine: string): string => JSON.stringify([folder, engine])
    const held = new Set<string>()
    /** Each agent with no Orca pane, by folder and engine, with the tty of its tmux client when it runs under tmux. */
    const unplaced = new Map<string, Array<{ id: string; client?: string }>>()
    /** The agents with no Orca pane under each tmux client, by its tty. */
    const onClient = new Map<string, Array<{ id: string; cwd: string }>>()
    for (const { id, cwd, engine, nest } of orcaAgents(source)) {
      const pane = source.paneOf(id, 'orca')
      if (pane !== undefined) held.add(pane)
      else if (cwd !== undefined) {
        const client = nest === 'tmux' ? source.tabTty(id) : undefined
        add(unplaced, at(cwd, engine), { id, client })
        if (client !== undefined) add(onClient, client, { id, cwd })
      }
    }
    const free = new Map<string, OrcaTerminal[]>()
    for (const terminal of terminals) if (!held.has(terminal.handle)) add(free, at(terminal.worktreePath, terminal.agentIdentity), terminal)
    const placed = new Map<string, string>()
    /** The terminals each client would be placed at. */
    const wanted = new Map<string, OrcaTerminal[]>()
    for (const [key, agents] of unplaced) {
      const terminal = free.get(key)
      if (terminal?.length !== 1) continue
      const ttys = new Set(agents.map(({ client }) => client))
      const [client] = ttys
      if (agents.length === 1 && client === undefined) placed.set(agents[0].id, terminal[0].handle)
      else if (ttys.size === 1 && client !== undefined) add(wanted, client, terminal[0])
    }
    const clients = new Map<string, string>()
    for (const [client, [terminal, ...more]] of wanted) {
      if (more.length) continue
      clients.set(terminal.handle, client)
      for (const { id, cwd } of onClient.get(client)!) if (cwd === terminal.worktreePath) placed.set(id, terminal.handle)
    }
    return { placed, clients }
  }
  /** Orca's terminal agents at their tab places, from the last order read that landed, and how many tabs it held. */
  let orcaTabRank: { rank: ReadonlyMap<string, number>; places: number } = { rank: new Map(), places: 0 }
  /** From the last order read that landed: the tmux client placed at each Orca terminal, by handle, and each agent placed
   *  there by that client (agent id → handle). Orca's told client and the tmux pane poll read it (the spec's §2 and §3). */
  let orcaTmux: { clients: ReadonlyMap<string, string>; agents: ReadonlyMap<string, string> } = { clients: new Map(), agents: new Map() }
  /** Orca's rank: its terminals at their tab places, then its chats in Orca's list's order, each after every tab
   *  (decided 6): Orca tells no order of its chat tabs, and a chat has no place among the terminals'. A new rank each
   *  time, which the ring is put in order by (select.ts). Nothing is pushed: the dials read the reordered ring on their
   *  next list, as any change of it. */
  const rankOrca = (chats: OrcaChatSource): void => {
    const rank = new Map(orcaTabRank.rank)
    for (const [at, id] of chats.order().entries()) rank.set(id, orcaTabRank.places + at)
    cableHost.setRank('orca', rank)
  }
  const readOrcaOrder = (source: ObservedSource): Promise<void> => {
    // Marked once asked: an ask that throws leaves the next change free to ask again.
    const read = orcaReads.orcaTabs()
    ordering = true
    orcaReadAt = monotonic()
    const ring = orcaRing
    return read.then((listed) => {
      if (ring !== orcaRing) return
      if (listed === null) { log('[device] orca order · failed'); return }
      log('[device] orca order · read')
      orcaWorktrees = listed.worktrees
      const place = new Map(listed.tabs.map(({ handle }, at) => [handle, at]))
      const { placed, clients } = placeInOrca(source, listed.terminals)
      const rank = new Map<string, number>()
      for (const id of orcaIds(source)) {
        // An agent in a multiplexer inside Orca has no Orca pane, and one Orca did not lay out has no place: both come
        // after the ranked (select.ts), unless placed by elimination.
        const handle = source.paneOf(id, 'orca') ?? placed.get(id)
        const at = handle === undefined ? undefined : place.get(handle)
        if (at !== undefined) rank.set(id, at)
      }
      orcaTabRank = { rank, places: listed.tabs.length }
      rankOrca(orcaChats!)
      // Before the names: their change can start the tmux pane poll, which reads it (the spec's §3).
      orcaTmux = { clients, agents: new Map([...placed].filter(([, handle]) => clients.has(handle))) }
      // A terminal two or more agents are placed at names none of them: each keeps its session's name, else its folder's,
      // so one tab's name is not given to several rows (the spec's §1, decision 3).
      const once = new Set<string>()
      const shared = new Set<string>()
      for (const handle of placed.values()) (once.has(handle) ? shared : once).add(handle)
      // The same read names Orca's agents by their tabs (the design's section 4). After the rank: the rename's change
      // lists the ring already in tab order.
      source.setPaneNames('orca', new Map(listed.tabs.flatMap(({ handle, title, renamed }) =>
        title === undefined || shared.has(handle) ? [] : [[handle, { title, renamed: renamed === true }]])), placed)
      // The names change nothing when a client lands for an agent elimination had placed at that terminal before its
      // lookup landed, so no change starts the poll: it is checked here too (the spec's §3).
      part.call('pane', checkPaneFocus)
    }).finally(() => {
      ordering = false
      if (!orcaRing.again) return
      orcaRing.again = false
      part.call('orca', () => readOrcaOrder(source))
    })
  }
  /** A read now, or one more after the read under way lands: never two at once. */
  const askOrcaOrder = (source: ObservedSource): Promise<void> | undefined => {
    if (ordering) { orcaRing.again = true; return }
    return readOrcaOrder(source)
  }
  /** Asks for a read when Orca's ring has other members, or a member another Orca pane or tmux client, than at the last
   *  check: one the attach scan found learns its pane at its first hook, a session resumed in another Orca terminal keeps
   *  its id, and tmux's lookup of a client can land after the read its agent's start asked for, while an agent under tmux
   *  is placed by its client (placeInOrca). With none, the last order is kept. */
  const orcaMembers = (source: ObservedSource): Promise<void> | undefined => {
    if (!dialOn) return
    const ids = orcaIds(source)
    orcaCameAndWent(source, new Set(ids))
    const members = new Set(ids.map((id) => `${id} ${source.paneOf(id, 'orca') ?? ''} ${source.tabTty(id) ?? ''}`))
    const was = orcaRing.members
    orcaRing.members = members
    if (members.size === 0 || (was?.size === members.size && [...was].every((id) => members.has(id)))) return
    return askOrcaOrder(source)
  }
  /** An agent new to Orca's ring sets the later read, or shares the one waiting. Every agent it waits for gone drops it: a
   *  read with no new agent to name is Orca's CLI run for nothing. */
  const orcaCameAndWent = (source: ObservedSource, ids: ReadonlySet<string>): void => {
    for (const id of orcaCame) if (!ids.has(id)) { orcaCame.delete(id); orcaCameWaiting.delete(id) }
    if (orcaCameWaiting.size === 0) dropOrcaCameRead()
    for (const id of ids) {
      if (orcaCame.has(id)) continue
      orcaCame.add(id)
      orcaCameWaiting.add(id)
      if (orcaCameRead !== undefined) continue
      orcaCameRead = setTimeout(() => {
        dropOrcaCameRead()
        part.call('orca', () => askOrcaOrder(source))
      }, ORCA_CAME_MS)
      orcaCameRead.unref()
    }
  }
  /** A turn's start or end in an Orca terminal reads Orca's tabs again for their titles, by the clock at the hook: the tab
   *  Orca made for `orca worktree create --prompt` was read under its default title as its agent came, and renamed later
   *  with no agent coming or going, so the ring kept saying "Claude Code" (2026-12-07). */
  const orcaTurned = (source: ObservedSource, agentId: string): Promise<void> | undefined => {
    if (!dialOn || monotonic() - orcaReadAt < ORCA_TITLES_MS || !orcaIds(source).includes(agentId)) return
    return askOrcaOrder(source)
  }
  if (observed) observed.onChange(() => part.call('orca', () => orcaMembers(observed)))

  // ── Rex's ring: its order, its names, and the blocks of the agents the scan found ─────────────────────────
  //
  // Read from Rex (createRexReads `layout`) each time an agent enters or leaves Rex's page, or one's Rex pane changes,
  // while a dial is attached, one read at a time, as Orca's (docs/specs/2026-11-25-dial-rex.md, section 5). The ring then
  // goes as Rex's sidebar does, session by session, tab by tab, block by block, and each agent is named by the title its
  // block's program set, which the app names the pane and the tab by. An agent the scan found has no hook yet to name its
  // block: the block whose foreground process is that agent's is its place, matched by pid, for its order, its name and
  // the block a rest or a tap focuses (never its words: observed.ts shownOnly). Never polled: a tab dragged with no agent
  // coming or going waits for the next change.
  /** Rex's ring as the attached dial has it, as orcaRing. */
  let rexRing: { members?: ReadonlySet<string>; again: boolean } = { again: false }
  let rexOrdering = false
  /** The agents on Rex's page: an agent in tmux inside a Rex block is on it too (select.ts pagesOf). */
  const rexAgents = (): HostAgent[] => registry.entries().filter(({ agent }) => pagesOf(agent).includes('rex')).map(({ agent }) => agent)
  const readRexOrder = (source: ObservedSource): Promise<void> => {
    const read = rexReads.layout()
    rexOrdering = true
    const ring = rexRing
    return read.then((panes) => {
      if (ring !== rexRing) return
      if (panes === null) { log('[device] rex order · failed'); return }
      log('[device] rex order · read')
      const at = new Map(panes.map((pane, index) => [`${pane.session}/${pane.block}`, index]))
      const placed = new Map<string, string>()
      const rank = new Map<string, number>()
      for (const { id } of rexAgents()) {
        // Its own block, as its hook named it. Never the block an earlier read placed it at (shownAt): placed once and
        // read back as its own, it would be placed no more, and the next read would place it again, without end.
        const own = source.paneOf(id, rex.id)
        let parts = own === undefined ? undefined : rexPaneParts(own)
        if (!parts) {
          // Found by the scan, or no hook yet: the block running its process, when exactly one is, at every read.
          const running = rexBlocksRunning(panes, source.windowOf(id)?.pid)
          if (running.length === 1) {
            const [{ session, block, pid }] = running
            placed.set(id, rexPaneIds(session, block, pid)[0])
            parts = { session, block, held: false }
          }
        }
        // A held block (a multiplexer in it) keeps the agent's place in Rex's order: its process is not the block's.
        const held = parts ? undefined : source.shownAt(id, rex.id)
        parts ??= held === undefined ? undefined : rexPaneParts(held)
        const index = parts && at.get(`${parts.session}/${parts.block}`)
        if (index !== undefined) rank.set(id, index)
      }
      cableHost.setRank('rex', rank)
      // Every id a block's agent may hold there, its own and the held one, names it by the block's title.
      source.setPaneNames('rex', new Map(panes.flatMap(({ session, block, pid, title }) => (title === undefined ? []
        : rexPaneIds(session, block, pid).map((id) => [id, { title, renamed: false }] as const)))), placed)
    }).finally(() => {
      rexOrdering = false
      if (!rexRing.again) return
      rexRing.again = false
      part.call('rex', () => readRexOrder(source))
    })
  }
  /** Asks for a read when Rex's page has other members, or a member another Rex pane, than at the last check. */
  const rexMembers = (source: ObservedSource): Promise<void> | undefined => {
    // macOS alone, where the Rex app runs: a Linux or Windows pane says TERM_PROGRAM=rex too, with no `rex` to read.
    if (!dialOn || apps.platform !== 'darwin') return
    const members = new Set(rexAgents().map(({ id }) => `${id} ${source.shownAt(id, rex.id) ?? ''}`))
    const was = rexRing.members
    rexRing.members = members
    if (members.size === 0 || (was?.size === members.size && [...was].every((id) => members.has(id)))) return
    if (rexOrdering) { rexRing.again = true; return }
    return readRexOrder(source)
  }
  if (observed) observed.onChange(() => part.call('rex', () => rexMembers(observed)))
  // Each change tells VS Code's and Cursor's windows which agents run in one of their terminals, by their panes, and the
  // multiplexer clients they hold: only theirs may cost a read of the process table. An agent has at most one of each,
  // so the list stays within twice the source's bound. A part of its own, so a throw there is never the dial's.
  if (observed) observed.onChange(() => part.call('vscode', () => vscode.agents(observed.list().flatMap(({ id }) =>
    (['vscode', 'cursor'] as const).flatMap((editor) => [termPid(observed.paneOf(id, editor) ?? ''),
      clientPid(observed.paneOf(id, `${editor}-tab`) ?? '')].filter((pid) => pid !== undefined))))))

  /**
   * The open scan's copy of a session cmux lists, placed at that row's cmux pane
   * (docs/plans/2026-11-17-dial-cmux-design.md, decided 7): it wins the fold over cmux's row by its session id, and has no
   * hook to name its pane until that session's next turn, so a tap and a rest would open nothing after each restart. Only
   * an agent with no cmux pane of its own. A place opens and shows, never takes words (observed.ts shownOnly). cmux names
   * no pane: no names.
   */
  let placedInCmux = false
  const placeInCmux = (source: ObservedSource, listing: CmuxSource): void => {
    const rows = areAppsChiefs() ? [] : listing.list()
    // Each observed change lands here, cmux running or not: with no row and no place to drop, there is nothing to tell.
    if (rows.length === 0 && !placedInCmux) return
    const placed = new Map<string, string>()
    for (const { id, engine, sessionId } of rows) {
      if (sessionId === undefined) continue
      const agentId = observedAgentId(engine, sessionId)
      // A row it lists has its pane.
      if (source.paneOf(agentId, 'cmux') === undefined) placed.set(agentId, listing.paneAt(id)!)
    }
    source.setPaneNames('cmux', new Map(), placed)
    placedInCmux = placed.size > 0
  }
  // After each change of either: setPaneNames tells only a change, so the two never loop. The source stopping drops its
  // rows, and with them every place.
  const placeCmux = (): void => part.call('cmux', () => { if (cmuxSource) placeInCmux(observed!, cmuxSource) })
  if (cmuxSource) {
    observed!.onChange(placeCmux)
    cmuxSource.onChange(placeCmux)
  }

  /**
   * The open scan's copy of a session herdr lists with its session id, placed at that row's herdr pane: Diego's idle
   * agents in herdr in an iTerm2 tab (2026-11-22) had no hook to name their pane after the devices started again, so a
   * rest reached the tab alone. Only an agent with no herdr pane of its own. The place carries the app the agent is on,
   * as a rest needs it (herdr.ts canShow); while that app is not known, the bare pane, which a tap still focuses. A place
   * opens and shows, never takes words (observed.ts shownOnly).
   *
   * A row with no session (no `herdr integration install claude`) is the scan's agent's when herdr's shell of that pane
   * is one of the agent's parents: placed there too, its key folds that row into the scan's copy, one row, not two until
   * its first hook (known gap 1 of PR #4578).
   */
  let placedInHerdr = false
  /** herdr's shell of the pane of each row with no session asked, none while asked or once the ask failed: each row is
   *  asked once while listed, at most HERDR_SHELLS_MAX at a time. By the source's row, not its pane: a herdr that starts
   *  again numbers its panes afresh, and its source lists each as a new row (herdrSource.ts). */
  const herdrShells = new Map<string, number | undefined>()
  /** The asks of herdrShells not answered yet: once its reads and first scan have landed, an attach waits for every one
   *  under way, those its scan started among them (dialAttached). */
  const herdrAsking = new Set<Promise<void>>()
  /** Ends once no shell is being asked, one an answer starts included: each ask ends within herdr's own timeout. */
  const herdrAsked = async (): Promise<void> => {
    while (herdrAsking.size > 0) await Promise.allSettled([...herdrAsking])
  }
  const placeInHerdr = (source: ObservedSource, listing: HerdrSource): void => {
    const rows = listing.list()
    // Each observed change lands here, herdr running or not: with no row and no place to drop, there is nothing to tell.
    if (rows.length === 0 && !placedInHerdr) return
    const placed = new Map<string, string>()
    const place = (agentId: string, pane: string) => {
      const app = source.windowOf(agentId)?.app
      placed.set(agentId, app !== undefined && app !== UNKNOWN_APP && APP_IDS.includes(app) ? `${pane}:${app}` : pane)
    }
    const bare: { row: string; pane: string }[] = []
    for (const { id, engine, sessionId } of rows) {
      // A row it lists has its pane.
      const pane = listing.paneAt(id)!
      if (sessionId === undefined) {
        bare.push({ row: id, pane })
        continue
      }
      const agentId = observedAgentId(engine, sessionId)
      if (source.paneOf(agentId, 'herdr') === undefined) place(agentId, pane)
    }
    for (const row of herdrShells.keys()) if (!bare.some((at) => at.row === row)) herdrShells.delete(row)
    const unplaced = source.foundNested('herdr')
      .filter(({ agentId }) => !placed.has(agentId) && source.paneOf(agentId, 'herdr') === undefined)
    let waiting = false
    for (const { agentId, parents } of unplaced) {
      const at = bare.find(({ row }) => {
        const shell = herdrShells.get(row)
        return shell !== undefined && parents.includes(shell)
      })
      if (at === undefined) waiting = true
      else place(agentId, at.pane)
    }
    // Asked only while such an agent waits for its pane.
    if (waiting) {
      for (const { row, pane } of bare.filter((at) => !herdrShells.has(at.row)).slice(0, HERDR_SHELLS_MAX - herdrShells.size)) {
        herdrShells.set(row, undefined)
        const asked = herdrShellOf(herdrClient, pane).then((answer) => {
          // Its kind only: a pane or a process would say where someone works.
          if (!answer.ok) return log(`[device] herdr shell · not read · ${answer.fault}`)
          herdrShells.set(row, answer.shell)
          part.call('herdr', () => placeInHerdr(source, listing))
        })
        herdrAsking.add(asked)
        const done = () => { herdrAsking.delete(asked) }
        asked.then(done, done)
      }
    }
    source.setPaneNames('herdr', new Map(), placed)
    placedInHerdr = placed.size > 0
  }
  // As cmux's: after each change of either, and herdr's source stopping drops its rows, and with them every place. None
  // where the scan learns no app (Windows): there herdr's rows are as before.
  if (observed && herdr && scanLearnsApps(apps.platform)) {
    const place = (): void => part.call('herdr', () => placeInHerdr(observed, herdr))
    observed.onChange(place)
    herdr.onChange(place)
  }

  // ── the worktree on Orca's screen ──────────────────────────────────────────────────────────────────
  //
  // Orca's Harness Device plugin tells the terminals of the worktree on Orca's screen while it holds the dial stream, and
  // while Orca is settled in front, Orca's ring for a dial that says appFilter is the agents in them
  // (docs/plans/2026-11-18-dial-orca-tab-scope-design.md), and that worktree's chats, by the workspace id the plugin
  // names it by (docs/plans/2026-11-23-dial-orca-chats-design.md, decided 5). In memory only, and dropped as the plugin's
  // stream ends: stale handles never scope the ring. Each change is one line with a count, never a handle or the
  // workspace. The message and the stream's end come in inside the orca part: Node reports a throw in an abort listener
  // as an uncaught exception.
  /** The handles of the worktree on Orca's screen; undefined while none is told. */
  let orcaFront: ReadonlySet<string> | undefined
  /** That worktree as Orca names it, the plugin's workspace id; undefined while none is told, and from an older plugin,
   *  whose ring holds no chat (Review Focus 4). */
  let orcaWorkspace: string | undefined
  /** The worktree id the plugin's workspace names: an `identity:<key>` through Orca's worktree list, none until a read
   *  gave it; any other is the worktree's own id, which a chat's `worktreeId` holds as it is. Asked at each look: a
   *  worktree read that lands later fills the map, while the scope keeps the latest workspace (Review Focus 3). */
  const worktreeOnScreen = (chats: OrcaChatSource, workspace: string): string | undefined =>
    workspace.startsWith(ORCA_IDENTITY) ? chats.worktreeFor(workspace) : workspace
  /** Whether that agent is a chat of the worktree the plugin names: none with the observed agents switched off. */
  const chatOnScreen = (agentId: string, workspace: string): boolean => {
    if (!orcaChats) return false
    const worktreeId = orcaChats.worktreeOfAgent(agentId)
    return worktreeId !== undefined && worktreeId === worktreeOnScreen(orcaChats, workspace)
  }
  /** Whether that agent is in the worktree the plugin told: its Orca terminal is one of those handles, or it is a chat of
   *  that workspace. The scope's test and a prompt's (followPrompt) alike. */
  const onOrcaScreen = (agentId: string, front: ReadonlySet<string>, workspace: string | undefined): boolean => {
    const pane = observed?.shownAt(agentId, 'orca')
    return (pane !== undefined && front.has(orcaHandle(pane))) || (workspace !== undefined && chatOnScreen(agentId, workspace))
  }
  /** The plugin's terminals, null for none, and its workspace. The same handles in another order change nothing. */
  const orcaFronted = (terminals: readonly string[] | null, workspace?: string | null): void => {
    const kept = orcaFront
    const front = terminals === null ? undefined : new Set(terminals)
    const named = workspace ?? undefined
    const same = front && kept ? front.size === kept.size && [...front].every((handle) => kept.has(handle)) : front === kept
    if (same && named === orcaWorkspace) return
    const moved = named !== undefined && named !== orcaWorkspace
    orcaFront = front
    orcaWorkspace = named
    log(terminals === null ? '[device] orca front · cleared' : `[device] orca front · set · ${terminals.length} terminals`)
    // Read when the dials list, never kept: an agent that starts in one of those terminals joins at the next list, and
    // one resumed elsewhere leaves. Its terminal is the one a rest and a tap read (observed.ts placeIn): its own Orca
    // pane, else where the last order read placed it, else the terminal that holds it. Without the held one, an agent
    // placement could not find left the ring, and a prompt typed into it was skipped as no tile (2026-11-21). A chat has
    // no terminal: it is in scope by its worktree, as the latest read of Orca's list gave it.
    cableHost.setScope('orca', front && { inScope: (agentId) => onOrcaScreen(agentId, front, named) })
    // Another worktree on screen is a push (decided 3): its chats, with Orca's worktree list when its identity is not in
    // the map yet, as the worktree may be new since.
    if (moved && orcaChats) readChats(orcaChats)
  }

  // ── the pane focused in Orca ───────────────────────────────────────────────────────────────────────
  //
  // Where Orca's CLI has `watch-focus`, the dials turn to the agent in the pane the person focuses in Orca: a prompt they
  // submitted there was the only sign of it (#4311, docs/plans/2026-11-16-dial-orca-focus-order-design.md). One watch,
  // started as Orca settles in front with a dial attached and kept until no dial is; one that ends starts again only at
  // Orca's next settle, so nothing runs while Orca is closed. While it runs a prompt in an Orca pane moves nothing
  // (decided 4): the focus already moved the dial, and a prompt Orca types for an orchestrator must not pull it. Each line
  // is an outcome, never the pane or the agent.
  /** The watch while one runs: the latest pane it told (null for none in focus), kept for Orca's next settle, and whether
   *  its first line is still to come. That one is the focus as Orca settled, followed as the settle. */
  let focusWatch: { running: OrcaFocusWatch; pane?: string | null; first: boolean } | undefined
  /** Orca's told client: the tmux client placed at the terminal the watch told last (orcaTmux.clients); none before a
   *  line, for any other terminal, and once the watch ends or the dial goes, as each drops the watch. Orca reports no tabs
   *  to the tmux pane poll, so its watch tells it which client is in front, as VS Code's terminal focus does
   *  (docs/plans/2026-11-27-orca-tmux-follow-focus-design.md §2). Worked out from the watch and the last placement at
   *  each read, so a focus line, Orca's settle and a placement landing after the line each tell it at once. */
  const orcaClient = (): string | undefined => focusWatch?.pane ? orcaTmux.clients.get(focusWatch.pane) : undefined
  /** Orca's CLI is asked whether it watches focus: a settle meanwhile asks nothing more, so at most one watch starts. */
  let probing = false
  /** Turns the dials to the agent in a pane Orca says has focus; `settle` for the focus as Orca settled. With no dial
   *  linked nothing is followed or counted, as with a prompt. */
  const followFocus = (source: ObservedSource, pane: string, settle: boolean): Promise<void> | undefined => {
    if (!cable.isConnected) return
    // A turn of the dial as Orca comes forward puts it where the person wants it: Orca's focus as it settles must not turn
    // it back, as the Claude app's settle must not.
    if (settle && dialMovedAt !== undefined && monotonic() - dialMovedAt < ATTACH_ECHO_MS) { log('[device] focus · skipped · echo'); return }
    if (orcaSwitches.echo(pane, monotonic())) { log('[device] focus · skipped · echo'); return }
    const agent = source.byPane('orca', pane)
    if (!agent) { log('[device] focus · skipped · unknown agent'); return }
    return cable.followLocal(agent.id, 'focus')
  }
  const focusLine = (source: ObservedSource, watch: NonNullable<typeof focusWatch>, pane: string | null): Promise<void> | undefined => {
    // A line of a watch stopped with its dial, already on its way.
    if (watch !== focusWatch) return
    const settle = watch.first
    watch.first = false
    watch.pane = pane
    // A terminal with a placed client moves the dial through the tmux pane poll alone, which reads that client
    // (orcaClient). Its next read is a change, also after the person was away from that tab for less than one read; and
    // the watch's first line is the focus as Orca settled, whose read must not turn back a dial turned as Orca came
    // forward (#4311): the poll's own first answer came before the line, with no client told.
    if (orcaClient() !== undefined && paneFocus?.app === 'orca') {
      paneFocus.last = new Map(paneFocus.last).set(tmux.id, null)
      if (settle) paneFocus.first = true
    }
    if (pane === null) return
    if (cableHost.settledApp() !== 'orca') {
      if (cable.isConnected) log('[device] focus · skipped · not in front')
      return
    }
    return followFocus(source, pane, settle)
  }
  const watchFocus = (source: ObservedSource): void => {
    // Told only after this returns: a child's stdout comes on a later turn.
    const running = orcaReads.watchOrcaFocus((pane) => part.call('orca', () => focusLine(source, watch, pane)))
    const watch = { running, first: true }
    focusWatch = watch
    log('[device] orca watch · started')
    // Orca quit, or its CLI failed: nothing starts again until Orca's next settle.
    void running.ended.then(() => part.call('orca', () => {
      if (focusWatch !== watch) return
      focusWatch = undefined
      log('[device] orca watch · ended')
    }))
  }
  /** Orca settled in front, or a dial attached with Orca settled there: the watch's latest pane is followed as the settle,
   *  or, with none running, Orca's CLI is asked whether it can watch. */
  const orcaSettled = (source: ObservedSource): Promise<void> | undefined => {
    if (!dialOn) return
    if (focusWatch) return focusWatch.pane ? followFocus(source, focusWatch.pane, true) : undefined
    if (probing) return
    // Marked once asked: an ask that throws leaves the next settle free to ask again.
    const probe = orcaReads.orcaWatchesFocus()
    probing = true
    return probe.then((watches) => {
      // The dial went while the CLI was read: no watch is left with no dial to stop it.
      if (!dialOn) return
      if (watches) watchFocus(source)
      else log('[device] orca watch · unsupported')
    }).finally(() => { probing = false })
  }
  /** The dial went, or the devices stop: the watch, its pane and the switches its lines were checked against go too. */
  const dropFocus = (): void => {
    orcaSwitches.clear()
    if (!focusWatch) return
    focusWatch.running.stop()
    focusWatch = undefined
    log('[device] orca watch · ended')
  }

  // ── the pane focused in WezTerm, kitty and tmux ────────────────────────────────────────────────────
  //
  // The dials turn to the agent in the WezTerm pane or kitty window the person focuses, as in Orca: a prompt they typed
  // there was the only sign of it (docs/plans/2026-11-23-dial-wezterm-kitty-focus-follow-design.md). Neither app offers a
  // focus event Harness may subscribe to (theirs need the person's `wezterm.lua` or `kitty.conf`), so each read asks the
  // app (focusPoll.ts): one poll at most, only while its app is settled in front, a dial attached and an agent in a pane
  // of its own there, and zero calls otherwise. A poll that stopped itself starts again only at a settle: a WezTerm whose
  // GUI is gone is asked no more while it stays in front. Each line is an outcome or a count, never a pane, a socket or
  // the agent.
  //
  // tmux is one more place of that poll, in whichever app holds the client showing a live agent's session
  // (docs/plans/2026-11-24-dial-tmux-pane-focus-follow-design.md, "tmux: one more place in the pane focus poll"): its own
  // focus event needs a hook or a control client on the person's server, which Harness never adds, so a read lists its
  // clients. The poll is the settled front app's, with the adapters whose places it reads there, and starts again when
  // either changes (from what it found, when only the adapters did). A read asks each adapter at once, and one whose read
  // failed keeps its places' last answer: a tmux that fails, or hangs to its timeout, costs WezTerm's and kitty's follow
  // nothing but that wait, and after FOCUS_FAILS_MAX in a row not even that until the next settle.
  //
  // In Orca, tmux's place reads the client placed at the Orca terminal Orca's watch told last (orcaClient): Orca's tab
  // switch and a tmux pane switch in that tab each change the pane that client shows, which the watch alone cannot see
  // (docs/plans/2026-11-27-orca-tmux-follow-focus-design.md §2 and §3). With no client told, a read runs no tmux: Orca
  // on a plain tab costs nothing.
  /** A pane focused in a place: the adapter whose pane it is, and the agent's pane id there (tmux's in full, `%3:100:iterm`). */
  type FocusedPane = { adapter: string; id: string }
  /** A read's answer: per place with a focus of its own (`wezterm`, each kitty's socket, `tmux`), the agent's pane focused
   *  there or null; and the dial's moves and the time as the read started. */
  type PaneAnswer = { focused: ReadonlyMap<string, FocusedPane | null>; moves: number; at: number }
  /** The poll, the settled front app it runs for, the adapters whose places it reads there, whether its first answer is
   *  still to come, and its last answer. */
  type PaneFocus = { app: string; adapters: readonly string[]; poll: FocusPoll; first: boolean; last?: ReadonlyMap<string, FocusedPane | null> }
  let paneFocus: PaneFocus | undefined
  /** Set as a poll stops itself; cleared at the next settle of any app: only a settle starts it again (spec). */
  let paneFocusFailing = false
  /** Each adapter's failed reads in a row, cleared at the next settle of any app: one at FOCUS_FAILS_MAX is asked no
   *  more till then, as a poll that stopped itself is not started (a tmux that hangs beside WezTerm's good reads would
   *  cost a run to its timeout every read). */
  const placeFails = new Map<string, number>()
  /** The live agents in tmux whose tmux pane, their own or the one the scan placed them at (shownAt: paneOf reads
   *  their own alone), names [app]: the app holding the client that shows its session, on the tab [tty]. One in tmux
   *  inside Orca only when its client placed it at an Orca terminal (orcaTmux): Orca's focus finds no agent in that
   *  terminal, as none has it for its own pane, and its watch tells the poll when that client is in front
   *  (docs/plans/2026-11-27-orca-tmux-follow-focus-design.md §3). Any other there is followed by nothing: which Orca tab
   *  shows it is not known. */
  const tmuxPanes = (source: ObservedSource, app: string): Array<{ agent: HostAgent; full: string; pane: string; tty: string | undefined }> =>
    source.list().flatMap((agent) => {
      const full = source.shownAt(agent.id, tmux.id)
      if (full === undefined || agent.nest !== 'tmux' || (agent.app === 'orca' && !orcaTmux.agents.has(agent.id))) return []
      const parts = tmuxPaneParts({ adapter: tmux.id, id: full })
      return parts?.app === app ? [{ agent, full, pane: parts.id, tty: source.tabTty(agent.id) }] : []
    })
  /** The live agent at that adapter's pane, its own or the one the scan placed it at, when exactly one is: two there (an
   *  ended session not yet seen as ended beside its successor) cannot say which the person looks at. */
  const nestedAt = (source: ObservedSource, adapter: string, id: string): HostAgent | undefined => {
    const at = source.list().filter((agent) => source.shownAt(agent.id, adapter) === id)
    return at.length === 1 ? at[0] : undefined
  }
  /** The adapters whose places the poll reads with [app] settled in front: WezTerm or kitty with an agent's own pane
   *  there, and tmux with a tmuxPanes entry. */
  const focusAdapters = (source: ObservedSource, app: string | undefined): string[] => {
    if (app === undefined) return []
    const own = (app === 'wezterm' || app === 'kitty') && source.list().some(({ id }) => source.paneOf(id, app) !== undefined)
    if (app === rex.id) return rexPanes(source).length ? [rex.id] : []
    return [...own ? [app] : [], ...tmuxPanes(source, app).length ? [tmux.id] : []]
  }
  /** The live agents on Rex's page with a block there, their own or the one Rex's layout placed them at (shownAt), and
   *  that block's session. */
  const rexPanes = (source: ObservedSource): Array<{ agent: HostAgent; id: string; session: string; block: string }> =>
    source.list().filter((agent) => pagesOf(agent).includes('rex')).flatMap((agent) => {
      const id = source.shownAt(agent.id, rex.id) ?? ''
      const parts = rexPaneParts(id)
      return parts && !parts.held ? [{ agent, id, session: parts.session, block: parts.block }] : []
    })
  /**
   * Rex's places, one per session holding an agent's block: the agent's pane at the block focused in the window that
   * session shows, else null; undefined when every session's read failed. The Rex app shows one session at a time, and
   * Rex tells no client which (API revision 8): a session whose focus changed since the last read is the one the person
   * works in, so the poll follows a place that changed (paneAnswered), and a pick of another session in the sidebar alone,
   * which changes no focus, moves nothing (docs/specs/2026-11-25-dial-rex.md).
   */
  const rexFocused = async (source: ObservedSource, signal: AbortSignal): Promise<ReadonlyMap<string, FocusedPane | null> | undefined> => {
    const panes = rexPanes(source)
    const focused = await rexReads.focused([...new Set(panes.map(({ session }) => session))], signal)
    if (focused === undefined) return undefined
    const places = new Map<string, FocusedPane | null>()
    for (const [session, block] of focused) {
      const at = panes.filter((pane) => pane.session === session && pane.block === block)
      places.set(`rex:${session}`, at.length === 1 ? { adapter: rex.id, id: at[0].id } : null)
    }
    return places
  }
  /**
   * tmux's place, with [app] settled in front: the full pane id of the one live agent at the pane its front client shows,
   * on that client's tab, else null; undefined when its clients' listing failed. The front client is the one on the tab
   * [app] reported selected last, where it reports tabs, or in the terminal VS Code or Cursor focused last
   * (toldClients): a tab app that reported none yet has none, as the person may be on a plain tab of it, and its next
   * report names theirs. Elsewhere, and in an editor that told none, it is the one client there showing an agent's
   * session: with two, which the person looks at is not known. The agent's tab must be the client's too: a second tmux
   * server's `%N` repeats, and its client is on another tab. With no agent's tab that could be the front client's, tmux
   * is not asked: the person on a plain iTerm2 tab costs no run every FOCUS_POLL_MS.
   */
  const tmuxFocused = async (source: ObservedSource, app: string): Promise<FocusedPane | null | undefined> => {
    const panes = tmuxPanes(source, app)
    const ttys = toldClients(app, [...new Set(panes.map(({ tty }) => tty).filter((tty) => tty !== undefined))])
    if (!ttys.length) return null
    const clients = await tmux.clientPanes()
    if (clients === undefined) return undefined
    const front = ttys.filter((tty) => clients.has(tty))
    if (front.length !== 1) return null
    const [tty] = front
    const at = panes.filter((entry) => entry.tty === tty && entry.pane === clients.get(tty))
    return at.length === 1 ? { adapter: tmux.id, id: at[0].full } : null
  }
  /** One adapter's places as the read starts; undefined when its read failed. WezTerm and kitty are asked of the panes
   *  the live agents have of their own there: an agent's own pane alone, as a held one shows whatever is in front of it.
   *  WezTerm's one call is under way at a stop already; [signal] ends kitty's read of several there. */
  const readPlaces = async (source: ObservedSource, app: string, adapter: string, last: PaneFocus['last'], signal: AbortSignal):
  Promise<ReadonlyMap<string, FocusedPane | null> | undefined> => {
    if (adapter === tmux.id) {
      const pane = await tmuxFocused(source, app)
      return pane === undefined ? undefined : new Map([[tmux.id, pane]])
    }
    if (adapter === rex.id) return rexFocused(source, signal)
    // Once each: two live agents can share a pane, as an ended session not yet seen as ended beside its successor.
    const panes = [...new Set(source.list().flatMap(({ id }) => source.paneOf(id, adapter) ?? []))]
    if (adapter === wezterm.id) {
      const id = await wezterm.focusedPane()
      if (id === undefined) return undefined
      return new Map([[wezterm.id, id !== null && panes.includes(id) ? { adapter, id } : null]])
    }
    // The windows found focused last asked first, as focus mostly stays where it was: one call a kitty then.
    const lately = new Set([...(last?.values() ?? [])].map((pane) => pane?.id))
    const ordered = [...panes.filter((id) => lately.has(id)), ...panes.filter((id) => !lately.has(id))]
    const focused = await kitty.focusedWindows(ordered.map((id) => ({ adapter: kitty.id, id })), signal)
    return focused && new Map<string, FocusedPane | null>([...focused].map(([place, id]) => [place, id === null ? null : { adapter, id }]))
  }
  /** One read, every adapter's places asked at once but those that failed FOCUS_FAILS_MAX reads in a row (placeFails).
   *  It fails only when every one failed or was not asked; one that failed or was not asked keeps its places' panes of
   *  the last answer, so they change nothing, and its places with none are left out. */
  const readFocus = async (source: ObservedSource, app: string, adapters: readonly string[], signal: AbortSignal): Promise<PaneAnswer | undefined> => {
    const moves = dialMoves
    const at = monotonic()
    // At the poll's first read, which runs within startFocusPoll before `paneFocus` holds its poll: the last answer of
    // the one it replaced for the same app (checkPaneFocus), or none.
    const last = paneFocus?.last
    const read = await Promise.all(adapters.map(async (adapter) => {
      if ((placeFails.get(adapter) ?? 0) >= FOCUS_FAILS_MAX) return undefined
      const places = await readPlaces(source, app, adapter, last, signal)
      // A read under way as its poll stopped is not counted, as the poll counts none (focusPoll.ts): a kitty read cut
      // short by the stop, or a tmux one that ends after the next settle cleared the counts, is no failure of the place.
      if (!signal.aborted) placeFails.set(adapter, places === undefined ? (placeFails.get(adapter) ?? 0) + 1 : 0)
      return places
    }))
    if (read.every((places) => places === undefined)) return undefined
    const focused = new Map<string, FocusedPane | null>()
    adapters.forEach((adapter, n) => {
      for (const [place, pane] of read[n] ?? [...(last ?? [])].filter(([, kept]) => kept?.adapter === adapter)) focused.set(place, pane)
    })
    return { focused, moves, at }
  }
  /** An answer of the poll turns the dials to the agent in the one focused pane whose place changed since the last
   *  answer; for the poll's first, the one focused as its app settled, or as an agent or a dial came with it settled.
   *  Two places each with an agent focused cannot say which the person looks at: two kittys as kitty settles. With no
   *  dial linked nothing is followed or counted, and the answer is not kept: the first stays the first until one is read
   *  linked, so a dial attaching with WezTerm settled still turns to its focused agent. */
  const paneAnswered = (source: ObservedSource, focus: PaneFocus, answer: PaneAnswer): Promise<void> | undefined => {
    if (!cable.isConnected) return
    const { first, last } = focus
    // None is kept before the first, so its every focused agent's pane is one. An unchanged answer moves nothing: a dial
    // turned by hand meanwhile stays where it was turned. A failed read is no answer: the next is compared with the last
    // good one.
    const changed = [...answer.focused].flatMap(([place, pane]) => pane !== null && last?.get(place)?.id !== pane.id ? [pane] : [])
    focus.first = false
    focus.last = answer.focused
    if (changed.length !== 1) return
    const [{ adapter, id }] = changed
    // The app the person went to settles FRONT_SETTLE_MS after the switch, and the poll of the one they left runs till then.
    // In WezTerm or kitty, an agent's own pane focused there is the one in front: tmux's pane changing in another of its
    // panes (a script, the person in another tab) is not.
    if (cableHost.latestFront() !== focus.app
      || (adapter === tmux.id && [...answer.focused.values()].some((pane) => pane !== null && pane.adapter !== tmux.id))) {
      log('[device] pane · skipped · not in front')
      return
    }
    // The first: a turn or a tap as the app came forward put the dial where the person wants it, and the focus as it
    // settles must not turn it back, as Orca's settle must not (#4311), nor the Claude app's. After it: a move of the
    // dial's own while the read ran leaves the pane it names, as for a tab report, and a tap's focus is seen a read later.
    if (first ? dialMovedAt !== undefined && monotonic() - dialMovedAt < ATTACH_ECHO_MS
      : answer.moves !== dialMoves || paneTaps.echo(id, answer.at)) { log('[device] pane · skipped · echo'); return }
    // Gone while the read ran. One in tmux may sit at the pane the scan placed it at, which byPane never reads, and one in
    // Rex at the block Rex's layout placed it at.
    const agent = adapter === tmux.id || adapter === rex.id ? nestedAt(source, adapter, id) : source.byPane(adapter, id)
    if (!agent) { log('[device] pane · skipped · unknown agent'); return }
    // tmux's front client is the tab reported as the read started: the person may have selected another since.
    if (!onTabInFront(source, focus.app, agent.id)) { log('[device] pane · skipped · not in front'); return }
    return cable.followLocal(agent.id, 'pane')
  }
  /** The poll's app left the front, its last agent went, or the dial went: the poll and the dial's taps its answers are
   *  checked against go with it. */
  const dropPaneFocus = (): void => {
    paneTaps.clear()
    paneFocus?.poll.stop()
    paneFocus = undefined
  }
  /** Starts the poll the app settled in front wants, with a dial attached and a place to read there (focusAdapters),
   *  stops one no longer wanted, and starts one again whose places changed. */
  const checkPaneFocus = (): void => {
    if (!observed) return
    const app = cableHost.settledApp()
    const adapters = dialOn && !paneFocusFailing ? focusAdapters(observed, app) : []
    const wanted = adapters.length ? app : undefined
    if (paneFocus?.app === wanted && (paneFocus?.adapters ?? []).join() === adapters.join()) return
    // The same app with other places (an agent in tmux starting in a WezTerm pane): only the poll starts again. Whether
    // its first answer came, its last one of the places still read and the dial's own moves stand, so a place unchanged
    // does not turn back a dial turned by hand since.
    const kept = paneFocus?.app === wanted ? paneFocus : undefined
    if (kept) kept.poll.stop()
    else dropPaneFocus()
    if (wanted === undefined) return
    // Its answers and its own stop run in a part, which logs a throw: the poll swallows one unsaid (focusPoll.ts).
    const polling: PaneFocus = { app: wanted, adapters, first: kept?.first ?? true,
      last: kept?.last && new Map([...kept.last].filter(([, pane]) => pane !== null && adapters.includes(pane.adapter))),
      poll: startFocusPoll<PaneAnswer>({
        read: (signal) => readFocus(observed, wanted, adapters, signal),
        answered: (answer) => part.call('pane', () => paneAnswered(observed, polling, answer)),
        failing: () => part.call('pane', () => {
          paneFocus = undefined
          paneTaps.clear()
          paneFocusFailing = true
        }),
        after: timerIn('pane'),
        log,
      }) }
    paneFocus = polling
  }
  observed?.onChange(() => part.call('pane', checkPaneFocus))

  // ── the pane focused in herdr ──────────────────────────────────────────────────────────────────────
  //
  // herdr tells the pane that takes its focus on a subscription the herdr source holds, followed while a dial is attached
  // (docs/plans/2026-11-24-dial-tmux-pane-focus-follow-design.md, "herdr: the `pane.focused` event"), so its follow needs
  // no poll. herdr has one focus a server, and its event names no client: the app settled in front and its tab say whether
  // the person is looking at it. Each line is an outcome, never the pane, the tab or the agent.
  /** The one live agent at herdr's pane [paneId], a bare id as herdr's focus names it, and the app its place names:
   *  undefined when no agent is at a pane the herdr source's server lists, null when two are or the pane only holds its
   *  agent. Read by herdr's own follow and by the focus of its client's terminal in VS Code or Cursor alike. */
  const herdrAgentAt = (source: ObservedSource, paneId: string): { agent: HostAgent; app?: string } | null | undefined => {
    // Its own pane, or the one herdr's list placed it at (shownAt, as tmux's).
    const at = source.list().flatMap((agent) => {
      const full = source.shownAt(agent.id, herdrAdapter.id)
      const parts = full !== undefined && herdrPaneParts({ adapter: herdrAdapter.id, id: full })
      return parts && parts.id === paneId ? [{ agent, parts }] : []
    })
    // herdr's focus is the server's whose agents the herdr source lists (its own, which tells it): another server's agent,
    // whose pane id repeats one of it, is at no pane listed.
    if (at.length === 0 || !herdr!.list().some(({ paneKeys }) => paneKeys?.includes(herdrPaneKey(paneId)))) return undefined
    // Two there cannot say which one the person looks at; a held pane shows whatever runs in front of its agent.
    return at.length === 1 && !at[0].parts.held ? { agent: at[0].agent, app: at[0].parts.app } : null
  }
  /** The dials turn to the one live agent at the pane herdr says took the focus, as to a tmux pane's. With no dial linked
   *  nothing is followed or said. */
  const herdrFocused = (source: ObservedSource, paneId: string): Promise<void> | undefined => {
    if (!cable.isConnected) return
    // First: the dial's own `herdr agent focus` excuses its event whatever else of it holds, and that one event alone.
    if (herdrFocuses.echo(herdrPaneKey(paneId), monotonic())) { log('[device] herdr focus · skipped · echo'); return }
    const at = herdrAgentAt(source, paneId)
    // A pane with no agent is ordinary use, and says nothing.
    if (at === undefined) return
    // One in herdr inside Orca is left to Orca's own focus, which follows its panes. The nest check skips none it could
    // follow: only herdr's own lookup, which sets the nest, names an app in a herdr place (a Herdr.app terminal has none).
    if (at === null || at.agent.nest !== 'herdr' || at.agent.app === 'orca') {
      log('[device] herdr focus · skipped · unknown agent')
      return
    }
    const { agent, app } = at
    // The app the person went to settles FRONT_SETTLE_MS after the switch. herdr's focus can move while the person is on
    // another tab of that app (a pane closing hands it on, a second client moves it): where the app reports tabs, the
    // agent's must be the one it reported last.
    if (app === undefined || app !== cableHost.settledApp() || app !== cableHost.latestFront() || !onTabInFront(source, app, agent.id)) {
      log('[device] herdr focus · skipped · not in front')
      return
    }
    return cable.followLocal(agent.id, 'pane')
  }

  // ── the surface focused in cmux ──────────────────────────────────────────────────────────────────────
  //
  // cmux appends each move of its focus to its own event log, in the folder the cmux source watches: that watch tells each
  // change of the log, so cmux's focus needs no poll, timer or socket of its own
  // (docs/plans/2026-11-25-dial-cmux-focus-follow-design.md, decided 1-2). The log is read only while a dial is attached,
  // cmux's source runs and cmux is the settled front app: behind another app the person is not looking at cmux, while a
  // working agent's hooks write its log many times a second. A change then is not kept: the read as cmux settles catches
  // up. Each line is an outcome, never the surface, the workspace or the agent.
  /** Bumped at each reset of the reader: a read that lands after one is dropped. */
  let cmuxReads = 0
  /** This attach's first list of cmux's agents. A read waits for it, so the agent at cmux's focus is known: one asked as
   *  cmux settles meanwhile, and the attach's own, are then one settle (cmuxSettle), followed once. */
  let cmuxListing: Promise<unknown> | undefined
  /** The front surface the last read named: a read naming it again moves nothing, so a dial turned by hand is not turned
   *  back by a working agent's lines. */
  let cmuxLast: string | undefined
  /** cmux settled, or a dial came with it settled, and no read has named its front surface since: the next that does is
   *  that settle's, followed even unchanged, as the person came to cmux from another app's agent. */
  let cmuxSettle = false
  /** Reads cmux's log and follows its front; `settle` as cmux settles. Nothing when the log is not read (above), or for a
   *  read that landed after a reset. */
  const cmuxRead = async (settle: boolean): Promise<void> => {
    const at = cmuxReads
    await cmuxListing
    if (at !== cmuxReads || !dialOn || !cmuxFound || cableHost.settledApp() !== 'cmux') return
    if (settle) cmuxSettle = true
    const front = await cmuxFocus!.read()
    if (at === cmuxReads) return cmuxFocused(front)
  }
  /** The one live agent of the merged list at that surface: its own pane's (a hooked copy's, cmux's row's), or the
   *  session cmux's row there names (the open scan's copy, placed there). None, or two, is none: the dial never turns to a
   *  wrong session (PM, 2026-11-25). */
  const cmuxAgentAt = (surface: string): HostAgent | undefined => {
    const key = cmuxPaneKey(surface)
    const rows = cmuxSource!.list().filter(({ paneKeys }) => paneKeys?.includes(key))
    const at = registry.entries().filter(({ agent }) => !agent.ended && (agent.paneKeys?.includes(key)
      || rows.some((row) => row.sessionId !== undefined && row.engine === agent.engine && row.sessionId === agent.sessionId)))
    return at.length === 1 ? at[0].agent : undefined
  }
  /** The dials turn to the agent at the surface cmux's log names focused in its front workspace. With no dial linked
   *  nothing is followed, said or kept, as for the pane poll's answer: a dial linked later still turns to it. */
  const cmuxFocused = (front: CmuxFront): Promise<void> | undefined => {
    if (!cable.isConnected || front.surface === undefined) return
    const settle = cmuxSettle
    const changed = front.surface !== cmuxLast
    cmuxSettle = false
    cmuxLast = front.surface
    if (!settle && !changed) return
    const now = monotonic()
    // A turn of the dial as cmux comes forward puts it where the person wants it, as at Orca's settle. A tap into another
    // workspace has cmux log that workspace's old surface before the tapped one: while a move of the dial's is unseen, no
    // front cmux names is the person's (PM, 2026-11-25).
    if ((settle && dialMovedAt !== undefined && now - dialMovedAt < ATTACH_ECHO_MS)
      || cmuxFocuses.echo(cmuxPaneKey(front.surface), now) || cmuxFocuses.unseen(now)) {
      log('[device] cmux focus · skipped · echo')
      return
    }
    const agent = cmuxAgentAt(front.surface)
    if (!agent) { log('[device] cmux focus · skipped · unknown agent'); return }
    // The app the person went to settles FRONT_SETTLE_MS after the switch, and the read may have run meanwhile.
    if (cableHost.settledApp() !== 'cmux' || cableHost.latestFront() !== 'cmux') {
      log('[device] cmux focus · skipped · not in front')
      return
    }
    return cable.followLocal(agent.id, 'pane')
  }
  /** cmux's source stopped (the dial went, or cmux was not found): what was read of the log is forgotten, a read under way
   *  lands on nothing, and the dial's own cmux moves go with it: cmux's next focus is the person's. */
  const dropCmuxFocus = (): void => {
    cmuxReads++
    cmuxFocus!.reset()
    cmuxLast = undefined
    cmuxSettle = false
    cmuxFocuses.clear()
  }

  /** The reminders of what waits, for an attached dial alone. */
  let reminding: ReturnType<typeof setInterval> | undefined
  /** A part's work run as `part.call` runs it, and its end, which a throw or a rejection only ends: what waits on it never
   *  fails. */
  const partEnd = (name: string, run: () => unknown): Promise<unknown> => {
    let work: unknown
    part.call(name, () => (work = run()))
    return Promise.resolve(work).catch(() => {})
  }
  let listens: Promise<unknown> = Promise.resolve()
  let requested = 0
  /** One turn after another, each done once the list is open, or closed with the last of it written. On again is another list: the
   *  account may be another. Its code is read once Chief listens, and not before. */
  const chiefListens = (isOn: boolean): Promise<void> => {
    const request = ++requested, machineId = core.machine.id()
    const isCurrent = (): boolean => request === requested && !stopped && core.machine.id() === machineId
    const turn = listens.then(() => partEnd('outside', async () => {
      const last = outsideList
      outsideList = undefined
      await last?.close()
      recentTalks?.close()
      recentTalks = undefined
      if (last) {
        readForChief(false)
        if (!deps.chief?.listens) chiefObserved = null
      }
      if (!isOn || !isCurrent() || !scan || !machineId) return
      const { openOutsideList } = await import('../cable/hosts/outsideList.js')
      if (!isCurrent()) return
      const copy = chiefObserved ??= observeForChief()
      if (!copy) return
      // A dial may already have the names and places, with no further change to announce them.
      if (hcSource) placeChiefHerdr()
      nameChiefThreads()
      nameChiefChats()
      const outside = everyone(copy)
      outsideList = openOutsideList({
        folder: chiefFolder(machineId, core.dataDir)!, log, entries: () => outside.entries(),
        observed: { transcriptOf: (agentId) => copy.transcriptOf(agentId), waitsFor: (agentId) => copy.waitsFor(agentId),
          servedIn: (agentId) => copy.servedIn(agentId) },
        own: () => core.agents.advertised(), processes: () => scanList, readProcesses: listProcesses, tmux: tmuxAt,
        conversations: { paths: externalPaths(), places: scan.places, dataDir: core.dataDir, log },
      })
      const { openRecent } = await import('../cable/hosts/recent.js')
      if (!isCurrent()) return
      recentTalks = openRecent({
        paths: externalPaths(), providers: scan.providers, dataDir: core.dataDir, platform: apps.platform, own: () => core.agents.all(),
        watch: deps.watchStore ?? watchNearest, log, changed: () => part.call('outside', () => outsideList?.changed()),
      })
      // Only now: a list still open would say of every agent whose source stops that it ended.
    })).then(() => readForChief(outsideList !== undefined && isCurrent()))
    listens = turn
    return turn
  }
  /** Chief's list is there, or gone: what a dial has running already goes on as it is. Not waited for: until the first scan is in,
   *  what is written is what was. */
  const readForChief = (isOn: boolean): void => {
    if (isOn) {
      chiefReads = true
      readOutside(true)
      if (!dialOn) void readApps(true)
    } else if (chiefReads) {
      if (!rowsDial) readOutside(false)
      if (!dialOn) void readApps(false)
      // Last: what a source says as it stops is still not for a dial.
      chiefReads = false
    }
  }
  deps.chief?.listens?.(chiefListens)
  /** The open scan, one timer whoever it runs for. */
  let scanning: ReturnType<typeof setInterval> | undefined
  /** Ends once herdr's first list and the scans asked so far have landed: a dial's greeting waits for it (dialAttached). */
  let outsideRead: Promise<void> = Promise.resolve()
  /** What finds this computer's agents outside a pane that no hook tells of: the open scan, at once and every OPEN_SCAN_MS,
   *  the dialog look after each, and herdr's source. Run while a dial is there for their rows, one attached here or one
   *  elsewhere the send-only lane is held for, so it shows the rows it would had they run beside it
   *  (docs/plans/2026-12-18-remote-needs-rows-design.md, On B 2; the leader's option 2), and, but for the dialog look, while Chief
   *  listens. Nothing else a dial starts runs for the lane: the rest is an attached dial's (dialAttached), the apps' sources
   *  Chief's too (readApps). */
  const readOutside = (isOn: boolean): void => {
    clearInterval(scanning)
    if (!observed || !herdr) return
    if (!isOn) {
      scanList = null
      part.call('herdr', () => herdr.stop())
      part.call('muse', dropMuseWatch)
      return
    }
    // Only with herdr installed, read at each start and each dial's attach, as a tap needs it (herdr.ts): with none, no
    // folder is watched (~/.config, or the home folder, recursive on macOS) for a socket that never comes. herdr's zip on
    // Windows puts it on no PATH, and its folder appears only when it first runs, which may be after the dial came (the VM
    // notes, Final head §6): there the source always runs, its watch on %APPDATA% itself until herdr's folder is there
    // (never recursive), and a tap runs the herdr that wrote the marker (herdrClient.ts binary).
    const herdrRead = partEnd('herdr', () => apps.platform === 'win32' || apps.onPath('herdr') !== null ? herdr.start() : herdr.stop())
    // Agents already running are listed now, idle until their next hook event.
    const scanned = partEnd('observed', scanOpen)
    scanning = every(OPEN_SCAN_MS, () => {
      // An engine that runs again in the shell a stop left (#5545) is told by no card, only by the view, which is read for
      // the lists of a dial here: its row posted elsewhere would stay (#5683).
      if (posting && needs.stoppedKeys().length > 0) void refresh()
      // Asked at one time, the two share one process list.
      void partEnd('observed', () => scanners((source) => source.tick(true)))
      return scanOpen()
    })
    // With what it waits for already: the lane may have asked herdr a moment before the dial came. Never with a read for Chief
    // alone, which may not end.
    if (rowsDial) outsideRead = Promise.all([outsideRead, herdrRead, scanned]).then(() => {})
  }
  /** As a dial comes: a source that ran for Chief and has no agent gave up, waits for its next try, found no folder to watch, or
   *  still reads. It ends, to begin with the dial as it would have without Chief, which then waits for that read and for none of
   *  Chief's. One with agents goes on. */
  const endEmpty = (source: HostSource & { stop(): void }): void => {
    if (source.list().length === 0) part.call(source.id, () => source.stop())
  }
  /** The apps' own sources, for a dial attached here, for Chief, or for both: one that runs already goes on, and each app's
   *  presence is read again. Ends once each has read once. Called only with the observed agents, with which these sources are. */
  const readApps = (isOn: boolean): Promise<void> => {
    // Only with Herdr installed, read at each start as herdr's is: with none, no folder is watched for hc's socket.
    const hcRead = hcSource ? partEnd('herdr-app', () => isOn && herdrApp.binary() ? hcSource.start() : hcSource.stop()) : undefined
    // Only with cmux installed, read at each start as Herdr's is: with none, no folder is watched for its stores, and a
    // hooked agent's words are not offered to it, as they are not without a dial.
    const cmuxListed = cmuxSource ? partEnd('cmux', () => {
      const isThere = isOn && cmuxClient.binary() !== null
      cmuxFound = isThere && dialOn
      if (!cmuxFound) dropCmuxFocus()
      return isThere ? cmuxSource.start() : cmuxSource.stop()
    }) : undefined
    if (dialOn) cmuxListing = cmuxListed
    const opencodeRead = partEnd('opencode', () => isOn ? opencode!.start() : opencode!.stop())
    const claudeRead = partEnd('claude-app', () => isOn ? claudeAppSource!.start() : claudeAppSource!.stop())
    // Only with the ChatGPT app installed, looked for at each start as cmux is: a computer with Codex CLI alone gets
    // no ChatGPT page of threads a tap cannot open. A look that lands after the dial and Chief went, or after a newer
    // look began, starts nothing.
    const codexRead = partEnd('codex-app', () => {
      const look = ++codexAppLooks
      if (!isOn) return codexAppSource!.stop()
      return chatGptInstalled().then((found) => {
        if (look !== codexAppLooks) return
        return found ? codexAppSource!.start() : codexAppSource!.stop()
      })
    })
    // Its one read is done as it starts, so the greeting waits for nothing more.
    if (ctermSleeping) part.call('cterm', () => isOn ? ctermSleeping.start() : ctermSleeping.stop())
    // Orca's chats are read at each start, and none is kept with neither (decided 3). A hooked chat Orca's list left out
    // may ask once again under the next dial.
    part.call('orca-chat', () => {
      chatsAsked = new Set()
      return isOn ? readChats(orcaChats!) : orcaChats!.stop()
    })
    return Promise.all([hcRead, cmuxListed, opencodeRead, claudeRead, codexRead]).then(() => {})
  }
  /** Its promise ends once the sources it started (herdr's, Herdr Core's, cmux's, opencode's, the Claude app's and the
   *  ChatGPT app's) have read once, and its first open scan has landed with the herdr shells that scan asks: the dial's
   *  greeting waits for it (cableSession.ts), as those sources hold no rows until then, and a row of herdr's, Herdr Core's
   *  or cmux's that the scan's copy folds is listed as an agent of its own until then (#4923). A source not started, or
   *  stopped, ends at once. Orca's chats are not waited on: their read runs `orca`, which may take ORCA_CHAT_TIMEOUT_MS,
   *  and its rows come to the dials with the change it tells. */
  const dialAttached = (on: boolean): Promise<void> => {
    const reading = rowsDial
    dialOn = on
    fleet?.dialsChanged()
    holdLane()
    // A dial that comes under the lane finds the agents started since its last scan too, and a herdr installed since.
    if (on && reading) readOutside(true)
    // The core tells a dial that comes what is still asked: none that just came, with the lane held before it too (needs.ts
    // PANE_SETTLE_MS).
    if (on) needs.attached(true)
    clearInterval(reminding)
    // The first dial coming, or the last going, can turn the gate (heldOnTab) when it says appFilter: what waits is asked,
    // or closed, again. Closed as the last goes, an older dial that comes next is not asked it. A second dial coming or
    // going does not reach here: the fleet tells `watching` for the first and the last alone.
    if (!on) part.call('dial', showWaits)
    // Its questions were in its RAM: each notice still pending is asked again, or held if restored, under its id,
    // whatever source is on.
    // The last one going ends no card (Ken, 2026-12-07): the person's cards wait for the next dial. A Harness agent's
    // turn during the unplug goes unheard (the core tells turns only while a dial listens), so a plain card it would have
    // closed is held again with no ring.
    if (on && !stopped) part.call('notices', () => notices.attached())
    // So were another computer's cards: each agent's is held again, and each linked computer asked for its open ones. No
    // close of a question there was heard meanwhile.
    if (on && !stopped) part.call('dial', () => {
      remoteFaces.clear()
      farUnheard()
      remoteSay(remote.cards().map(({ agentId }) => agentId))
      syncs.attached()
    })
    // With no dial, WezTerm's and kitty's focus is read no more: the devices' stop detaches too.
    part.call('pane', on ? checkPaneFocus : dropPaneFocus)
    if (!observed || !herdr) return Promise.resolve()
    if (on && chiefReads) for (const source of [hcSource, cmuxSource, opencode, claudeAppSource, codexAppSource, ctermSleeping]) if (source) endEmpty(source)
    const reads = on || !chiefReads ? readApps(on) : Promise.resolve()
    if (!on && chiefReads) {
      // The apps' sources go on for Chief. What of them was the dial's ends as it does with them.
      if (cmuxSource) part.call('cmux', () => {
        cmuxFound = false
        dropCmuxFocus()
      })
      part.call('app-wake', () => {
        appWake!.stop('claude')
        appWake!.stop('codex')
      })
    }
    // Their agents, and the names and places they give others, come on the dial's list or go with no change of theirs.
    if (chiefReads) {
      part.call('observed', () => observed.placeHerdr())
      nameThreads()
      placeCmux()
      nameChats()
      listChanged()
    }
    if (!on) {
      // The next attach checks Orca's ring afresh, and a read under way lands on nothing.
      orcaRing = { again: false }
      dropOrcaCameRead()
      orcaCame.clear()
      rexRing = { again: false }
      part.call('orca', dropFocus)
      // The dial's own herdr moves go with it: herdr's next events are the person's.
      herdrFocuses.clear()
      return reads
    }
    part.call('orca', () => orcaMembers(observed))
    part.call('rex', () => rexMembers(observed))
    // A dial plugged in while Orca is already in front: a front told again starts no settle, so none would come until the
    // person left Orca and came back.
    part.call('orca', () => cableHost.settledApp() === 'orca' ? orcaSettled(observed) : undefined)
    // The same for cmux: the read its settle makes, once cmux's agents are listed (cmuxRead), so the agent at its focus is
    // known (PM, 2026-11-25).
    part.call('cmux', () => cmuxRead(true))
    // Its questions were in its RAM: the ones still waiting are asked again, under their ids.
    part.call('dial', () => { for (const [agentId, question] of shown) ask(agentId, question) })
    part.call('dial', showWaits)
    part.call('dial', remind)
    // A person can take minutes to come to an agent that waits on them.
    reminding = every(REMIND_MS, remind)
    // After both herdr's list and the scan: each place of herdr's that starts asks is made by then (placeInHerdr).
    return Promise.all([reads, outsideRead]).then(herdrAsked)
  }

  // ── the mod's polls ────────────────────────────────────────────────────────────────────────────────
  //
  // Guarded as the fleet is: a part that throws, or did not start, answers off, so the mod waits a minute. One
  // switched off ends what it holds: the `gone` that would have ended a poll is swallowed from then on.
  const { inboxPoll, inboxGone } = DEVICES_FALLBACKS
  const inboxCalls = part.start('inbox', (): Pick<DeviceHookPort, 'inboxPoll' | 'inboxGone'> & { stop(): void } => ({
    inboxPoll: ({ pollId, sessionId }) => inbox.poll(pollId, sessionId),
    inboxGone: (pollId) => {
      const sessionId = inbox.gone(pollId)
      // The observed source's part, as an ending's look is: a list that throws must not switch the voice inbox off.
      if (sessionId !== undefined && observed) {
        part.call('observed', () => lookLater(leavings, GONE_MS, observedAgentId('claude', sessionId)))
      }
    },
    stop: () => inbox.closeAll(),
  }), { inboxPoll, inboxGone, stop: undefined })
  /** Every poll held for the core's calls: that core went, or the devices stop. */
  const endHookCalls = (): void => { part.call('inbox', () => inbox.closeAll()) }
  /** The watch's change of the Notifications setting: kept, then said at once with the dial's status, which is how the
   *  watch's line, and the menu's check, follow it. No revision: the dial itself did not change. */
  const setNotify = (mode: NotifyMode): { mode: NotifyMode } | { error: string } => {
    const changed = mode !== notifyMode.get()
    const failed = notifyMode.set(mode)
    if (failed !== undefined) {
      log(`[device] notifications · not saved · ${failed}`)
      return { error: 'WRITE_FAILED' }
    }
    sayStatus(cableHost.currentDialStatus())
    // Needs you's list holds fewer finished turns than All's: the drawer the dial holds is drawn again for a new mode.
    // The menu's checked item clicked again sends the mode in force, which changes no row.
    if (changed) void cable.replaceNotifications()
    log(`[device] notifications · ${mode}`)
    return { mode }
  }
  // The core's calls failed to none when its link dropped: a transcript for a poll nobody holds would wait for nothing.
  deps.onCoreGone?.(() => {
    endHookCalls()
    paneDelivery.coreLinked(false)
  })

  /** That agent stopped on its account's quota (#5343): its Needs you row, in the dial's clock, rung within the notify
   *  limits with a dial attached. [card]: its turn's card is here, told next (Codex's, the row's source), and stands for
   *  the stop on the dials as quotaMarked has it. [ring]: where its ring is counted from, as its caller knows it. Its log
   *  line holds fixed words alone: the stop's text and its ids are the person's. The row's line. */
  const quotaStopped = (agentId: string, stop: QuotaStop, engine: 'claude' | 'codex', host: string, session: string | undefined, card: boolean, ring: DialRingFailedSource): string => {
    const line = quotaLine(stop, Date.now(), dialZone())
    const rings = (): boolean => {
      let sounds = false
      part.call('notices', () => { sounds = notices.sounds(agentId, line) })
      return sounds
    }
    const said = needs.quota(agentId, { line, times: timesSaid([stop.resets], Date.now(), dialZone()), host, session, rings })
    log(`[device] quota · ${engine} · ${stop.kind} · ${said}`)
    limitSaid(agentId, line, said, card, ring)
    return line
  }
  /** What becomes of the ring and of the failed turn's card as that agent's quota row, or its limit's, was made. */
  const limitSaid = (agentId: string, line: string, said: ReturnType<Needs['quota']>, card: boolean, ring: DialRingFailedSource): void => {
    // Its turn's one ring, from where the agent runs, so the order of this and its turn's card cannot change it, and the
    // person with it as at its error's ring (failedRing): an outside agent's rule, else its tile on the window in front. A
    // quiet row rings nothing but names the kind of a ring that turn's error made (the ring counts, decided question 4), and
    // so does one that rings only on a dial elsewhere, whose computer counts that ring (#5683, Decision 8).
    if (said === 'rang' && dialOn) {
      const entry = rowEntries.get(agentId)
      rung((rings) => rings.failedRang(agentId, ring, 'quota', entry ? outsidePresent(entry) : alreadyOnScreen(agentId)))
    } else if (said !== 'same') rung((rings) => rings.failedKind(agentId, 'quota'))
    if (said === 'same') return
    // Its turn's card was told the dials already, within QUOTA_TURN_MS, or none of its turn was or is to come (no turn under
    // way: a report past its window, or of a turn the dials never heard): the row, made just now and so within its own
    // window, takes its place. A card still to come is told so as it comes (quotaMarked). The row's frame follows, read by
    // then.
    const ends = endNew(agentId) !== undefined, row = needs.quotaNew(agentId)
    if (!card && row && (ends || !(began.has(agentId) || ended.has(agentId)))) endReplaced(agentId, line, row, ends)
    needsChanged()
  }
  /** The agents at their account's limit (#5661): each row in the place of its quota row, its ring as that one's. */
  const limits = new DeviceLimits({
    // Read with it alone: at the first view, and by the listener it comes with.
    ask: (type, payload) => deps.accounts!(type, payload),
    shown: (agentId, engine, ask) => {
      const { line } = ask.words()
      const rings = (): boolean => {
        let sounds = false
        part.call('notices', () => { sounds = notices.sounds(agentId, line) })
        return sounds
      }
      const said = needs.choice(agentId, { ...ask, host: 'harness', rings })
      if (said !== 'same') log(`[device] limit · ${engine} · ${said}`)
      limitSaid(agentId, line, said, false, 'harness')
      needsChanged()
    },
    gone: (agentId, stop) => {
      needs.choiceClosed(agentId, stop)
      log('[device] limit · closed')
      needsChanged()
    },
    computer: () => core.machine.name(),
    now: Date.now,
    clock: dialZone,
    after: timerIn('notices'),
    log,
  })
  /** A stop the harness-device plugin's hook reported: the row of the agent its session names, found as its notice is. A
   *  session no list holds, the core's view read once more, has no agent a row could name, nor a next turn that would clear
   *  it. */
  const quotaReported = ({ engine, sessionId }: { engine: 'claude' | 'codex'; sessionId: string }, stop: QuotaStop): void => {
    const made = (over?: ReadonlySet<string>): boolean => {
      const caller = noticeCaller({ text: '', engine, sessionId })
      if (caller.who) return false
      if (!over?.has(caller.agentId)) quotaStopped(caller.agentId, stop, engine, caller.host, `${engine}:${sessionId}`, false, caller.host === 'harness' ? 'harness' : 'hook')
      return true
    }
    if (made()) return
    log(`[device] quota · ${engine} · ${stop.kind} · unlisted`)
    onceListed(made)
  }
  /** Each of this computer's agents' engine as its last turn started, '' while the core's view has not listed it since, at
   *  most FAILED_KEPT, until it is deleted (#5545). In the devices' own process the core's view is read only as a list is
   *  built (a dial's tick, ⌘K), and holds live agents alone: with no dial, an engine that died mid-turn is in no view, so
   *  its stop is read by this. */
  const turnEngines = new Map<string, string>()
  /** [agentId]'s turn started: its engine as the core's view gives it, the view read once more (one read at a time, shared
   *  with the lists') when it does not list that agent yet. */
  const turnEngine = (agentId: string): void => {
    const note = (): string => {
      const engine = listedEngine(agentId) ?? turnEngines.get(agentId) ?? ''
      turnEngines.delete(agentId)
      turnEngines.set(agentId, engine)
      if (turnEngines.size > FAILED_KEPT) turnEngines.delete(turnEngines.keys().next().value!)
      return engine
    }
    if (!note() && deps.refresh) void refresh().then(note)
  }
  /** The core's word that [agentId]'s engine left its pane mid-turn, the shell [stoppedIn] keeping the pane (#5545):
   *  Claude Code's and Codex's alone. The core may no longer list the agent (the devices' own process reads its live
   *  ones), so its engine is the one its turn start read, else the dial's list's then. The shell is noted as this
   *  computer's, so a tap on its row before the next list read reaches the window. */
  const paneStopped = (agentId: string, stoppedIn: unknown): void => {
    if (typeof stoppedIn !== 'string') return
    const read = turnEngines.get(agentId)
    const engine = read || (core.agents.all().find((agent) => agent.agentId === agentId) ?? cableHost.describe(agentId))?.engine
    if (engine === undefined) log('[device] stopped · pane · engine unknown')
    const made = (engine: string | undefined): boolean => {
      if (engine !== 'claude' && engine !== 'codex') return false
      cableHost.noteAgent(core.machine.id(), stoppedIn)
      stoppedMade(stoppedIn, agentId, engine, 'pane', hostDisplayName('harness'))
      return true
    }
    // The read its start asked for may land yet, and list it as it was then (#5683).
    if (!made(engine) && read === '') onceListed((over) => { if (!over.has(stoppedIn)) made(listedEngine(agentId)) })
  }
  /** The row's line if that failed turn is this computer's Codex agent in a pane stopped on its quota, its row made if so.
   *  Codex's alone: Claude Code's quota comes from its hook, as its failed turn carries none of its text. A cloud agent has
   *  no pane here (P22). One the core's view does not list yet is told failed now, and its row takes that card's place once
   *  the view lists it (#5683). */
  const codexQuota = (agentId: string, text: string): string | undefined => {
    const stop = agentId.startsWith('cloud_') ? undefined : quotaStop(text, Date.now())
    if (!stop) return undefined
    const made = (card: boolean): string | undefined => {
      const own = paneAgent(core.agents, agentId)
      return own?.engine === 'codex' ? quotaStopped(agentId, stop, 'codex', 'harness', listedAgent(agentId, own).session, card, 'harness') : undefined
    }
    if (listedEngine(agentId) === undefined) onceListed((over) => { if (!over.has(agentId)) made(false) })
    return made(true)
  }
  /** A notice's outcome as the agent is told it, and for a card shown and new, its ring in this turn and its counts.
   *  [stops]: a session's notice, which the second look and the reminder read. */
  const noticeTold = (caller: NoticeCaller, stops: boolean, { result, card, same }: NoticeOutcome): NoticeReply => {
    // The same need rung again is its open card: a look at its list, and nothing new shown or counted, nor this turn's
    // card, as it may be an earlier turn's, which silences no alert end of this one (#4825). A proceeding card is a look
    // too, yet no need: never what a reminder is about, nor its outcome.
    if (stops) reminder.rang(caller.agentId, card !== undefined && !same && card.kind !== 'proceeding')
    if (card && !same) {
      // A card the limits made quiet is shown but never sounded, so it rang nothing in this turn: its alert end
      // still rings, and the person hears one sound (#4830).
      if (!card.quiet) noteCard(caller.agentId)
      noticeShown(caller, card, notices.list(caller).filter(({ kind }) => kind !== 'proceeding').length)
    }
    return card ? { result, id: card.id } : { result }
  }
  /** A new card here as its post carries it: it rings there as it may here. */
  const outgoing = ({ id, quiet }: NonNullable<NoticeOutcome['card']>): NoticePostCard => asPost(notices.card(id)!, !quiet)
  /** A card offered to the dials elsewhere: shown once one took it (NOTICE_TAKE_MS), else as if never made, and closed at a
   *  host that takes it late. `no dial` names each host that took nothing. */
  const offered = async (caller: NoticeCaller, stops: boolean, offer: NoticeOffer): Promise<NoticeReply> => {
    const card = outgoing(offer.outcome.card!)
    const { taken, limited, missed } = await posts.post(card)
    let answer: NoticeReply = { result: 'no dial' }
    part.call('notices', () => {
      if (taken) {
        answer = noticeTold(caller, stops, offer.take())
        return
      }
      // Q3: a host past its limits, and none took it, is the agent's `limited`, as its own limits' is.
      answer = { ...noticeTold(caller, stops, offer.withdraw(limited ? 'limited' : 'no dial')), ...(!limited && { missed }) }
      posts.withdrawn(card.id)
    })
    return answer
  }
  /** An agent's notice: rung on a dial here as always, and posted to the account's dials elsewhere too; with none here,
   *  posted to those alone, and answered once one took it. With no dial anywhere, `no dial` at once.
   *
   *  A card for the hosts alone (no dial here, and hosts elsewhere) of a session no Harness agent holds in the core's
   *  view is read once more first, NOTICE_VIEW_WAIT_MS at most: the devices' own process reads that view as a dial's
   *  list is built, so with no dial here a Harness agent made since was unknown, and its card went to the hosts as an
   *  outside session's. Any other notice goes on at once. */
  const noticeAsked = (ask: NoticeAsk): NoticeReply | Promise<NoticeReply> => {
    if (!deps.refresh || !ask.engine || !ask.sessionId || cable.isConnected || hosts().length === 0) return noticeNow(ask)
    if (core.agents.advertised().some((session) => session.engine === ask.engine && session.sessionId === ask.sessionId)) return noticeNow(ask)
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<void>((resolve) => { timer = setTimeout(resolve, NOTICE_VIEW_WAIT_MS) })
    return Promise.race([refresh(), late]).then(() => {
      clearTimeout(timer)
      return noticeNow(ask)
    })
  }
  const noticeNow = (ask: NoticeAsk): NoticeReply | Promise<NoticeReply> => {
    let answer: NoticeReply | Promise<NoticeReply> = { result: 'no dial' }
    part.call('notices', () => {
      // Only a session's notice: none other is ever nudged or reminded. Nor one of Clarify's turn: with a dial or with
      // none it rings nowhere, and is asked again in its app.
      const caller = noticeCaller(ask)
      const stops = Boolean(ask.engine && ask.sessionId) && !clarifying(caller.agentId)
      if (stops) noteRang(caller.agentId)
      if (cable.isConnected || hosts().length === 0) {
        const outcome = notices.notify(ask)
        answer = noticeTold(caller, stops, outcome)
        if (outcome.card && !outcome.same) void posts.post(outgoing(outcome.card))
        return
      }
      const offer = notices.offer(ask)
      answer = offer.pending ? offered(caller, stops, offer) : noticeTold(caller, stops, offer.outcome)
    })
    return answer
  }
  // `harness hardware watch` tells the devices' own listener which app is in front, and the dial follows it once it
  // settles, with no window or with one in the apps view (cable/hosts/appFilter.ts), the harness-device mod tells it the
  // session the Claude app shows, `harness device notify` an agent's notice, and `harness device claude stop` or `codex
  // stop` a turn's stop, the harness-device plugin's StopFailure and Stop hook a stop on the account's quota, and the
  // Desktop and the watch that the computer unlocked, which wakes each Pro's glass, or locked, which turns it off: the
  // core never hears any of them. Another message type is another key here. A rejection's text is not logged: it can
  // hold the socket's path, and a path the account's name.
  const listening = deps.listen?.({
    front: frontHandler((app) => part.call('dial', () => cableHost.front(app))),
    attach: attachHandler((sessionId) => part.call('dial', () => claudeAttached(sessionId))),
    tab: tabHandler((tab) => part.call('dial', () => tabReported(tab))),
    thread: threadHandler((title) => part.call('dial', () => threadReported(title))),
    tabs: tabs.handler,
    wrote: tabs.wrote,
    dial: dial.handler,
    orcaFront: orcaFrontHandler(() => dial.isOpen(), (terminals, workspace) => part.call('orca', () => orcaFronted(terminals, workspace))),
    notify: notifyHandler((mode) => {
      let answer: { mode: NotifyMode } | { error: string } = { error: 'FAILED' }
      part.call('dial', () => { answer = setNotify(mode) })
      return answer
    }),
    noticeList: noticeListHandler(noticeList),
    noticeDone: noticeDoneHandler(noticeDone),
    notice: noticeHandler(noticeAsked),
    nudge: nudgeHandler((ask) => {
      let answer: NudgeAnswer = { nudge: false }
      part.call('notices', () => { answer = nudged(ask) })
      return answer
    }),
    limits: limitsHandler(() => { void limits.read() }),
    quota: quotaHandler((who, stop) => part.call('notices', () => quotaReported(who, stop))),
    unlock: unlockHandler(() => {
      chiefLines.locked(false)
      part.call('chief', () => chiefSharing.acted())
      part.call('dial', () => cable.wake())
    }),
    // A development build is installed and tried on a Pro all day, also with nobody at the computer: its lock leaves it lit,
    // and is none to Chief, which would begin no talk on it until the computer is unlocked.
    lock: lockHandler(() => {
      if (isLocalDevBuild(VERSION)) return
      chiefLines.locked(true)
      part.call('dial', () => cable.sleep())
    }),
    chief: chiefLines.handler,
    ...chiefHandlers({
      list: (rows, mode) => part.call('chief', () => chief.list(rows, mode)),
      say: (clip) => {
        let taken: ReturnType<ChiefDesk['begin']> = false
        part.call('chief', () => { taken = chief.begin(clip) })
        return taken
      },
      makes: (text) => part.call('chief', () => chief.makes(text)),
      through: (id, chance) => part.call('chief', () => chief.through(id, chance)),
      end: (renews, answers) => part.call('chief', () => chief.end(renews, answers)),
      over: () => part.call('chief', () => chief.ends()),
      keys: (ids) => part.call('chief', () => chief.keys(ids)),
      news: (ids) => part.call('chief', () => chief.news(ids)),
      volume: (level) => {
        let now: number | undefined
        part.call('chief', () => { now = chief.volume(level) })
        return now
      },
      send: (words) => chiefSend(words),
      wrote: (to) => chiefSharing.wrote(to),
      wordsWritten: () => chiefSharing.wordsWritten(),
      readsApps: () => chiefSharing.readsApps(),
      model: (out, until) => chief.isOut('model', out, until),
      take: (id, forThem) => chiefSharing.take(id, forThem),
      past: (machine, ask) => chiefSharing.past(machine, ask),
      drop: (id) => chiefHeld.drop(id),
      forget: () => chiefSharing.forget(),
      own: (mind, chosen) => chiefSharing.own(mind, chosen),
    }),
    // `harness eye`'s `eyeAsk` and `eyeShow`: the Eye's module is made whenever there is a listener to give them to.
    ...eye?.handlers,
    ...vscode.handlers,
  }, log)
    .then((listener) => {
      listenerOpen = listener !== null
      // The dial does not wait for a listener slow to open (LISTENER_WAIT_MS): a status said meanwhile carried no mode,
      // and the menu would offer no Notifications until the dial's next one. Said with no dial too: the core keeps the
      // last status for every window that connects, and a restarted devices process has lost the Eye and its Activity.
      if (listenerOpen) sayStatus(cableHost.currentDialStatus())
      return listener
    })
    .catch((error: unknown): null => { log(`[devices] listener not opened · ${errorKind(error)}`); return null })

  let stopped = false
  // The account's dial hosts as machines.json names them at the start. In a process of their own the devices start before
  // their link to the core is up, and the lane's token is the core's: that first hold failed with TOKEN_UNAVAILABLE on the
  // real B, and nothing held it again (#5597). So each connection to the core holds it again.
  followHosts()
  deps.onCoreConnected?.(() => {
    // The core's agents are read as it connects: through the one read, which moves the cards filed before.
    void refresh()
    paneDelivery.coreLinked(true)
    part.call('dial', () => { if (!stopped) followHosts() })
  })
  if (deps.cableDisabled) log('[cable] disabled (CABLE_DISABLE=true) — the serial port is left alone')
  else if (!listening) cable.start()
  else {
    // After the listener has opened, so a dial that attaches finds it open: the watch tells it the app in front once, as
    // the dial attaches. One that has not opened in a second does not keep the dial off.
    let bound: ReturnType<typeof setTimeout> | undefined
    void Promise.race([listening, new Promise((resolve) => { bound = setTimeout(resolve, LISTENER_WAIT_MS).unref() })]).then(() => {
      clearTimeout(bound)
      if (!stopped) cable.start()
    })
  }
  ;(deps.onExit ?? ((run) => { process.once('exit', run) }))(() => shutdownVoiceRouter())

  /** Each Harness agent's questions the dial's waits count, by request. A question that takes the slot with no close
   *  leaves the one before open, so it can hold several, of which `questionsOpen` keeps the newest alone; its next turn
   *  ends every one but the newest while the core has that one open, and its going every one. A queued question's next
   *  in place ends the one it replaces (toCable). */
  const questionWaits = new Map<string, Set<string>>()
  /** [quiet]: a queued question's next in place, which never rings, so its answer is no ring answered. */
  const questionAsked = (agentId: string, requestId: string, quiet: boolean, rings: boolean): void => {
    questionWaits.set(agentId, (questionWaits.get(agentId) ?? new Set<string>()).add(requestId))
    count((usage) => usage.waitOpened(questionWait(agentId, requestId), agentId, false, quiet, rings))
  }
  const questionAnswered = (agentId: string, requestId: string): void => {
    questionWaits.get(agentId)?.delete(requestId)
    count((usage) => usage.waitEnded(questionWait(agentId, requestId), 'answered'))
  }
  /** Its next turn started (`answered`: the person answered where the dial did not see) or it was deleted (`gone`:
   *  answered nowhere). [kept]: its open question, whose wait goes on until the core no longer has it open. */
  const questionsEnded = (agentId: string, end: 'answered' | 'gone', kept?: string): void => {
    const waits = questionWaits.get(agentId)
    for (const requestId of waits ?? []) {
      if (requestId === kept) continue
      count((usage) => usage.waitEnded(questionWait(agentId, requestId), end))
      if (end === 'answered') rung((rings) => rings.waitClosed(questionRing(agentId, questionRowId(requestId))))
      waits!.delete(requestId)
    }
    if (!waits?.size) questionWaits.delete(agentId)
    // A dialog's ring too, which is no wait counted here.
    const row = questionsRung.get(agentId)
    if (row === undefined || (kept !== undefined && row === questionRowId(kept))) return
    questionsRung.delete(agentId)
    if (end === 'answered') rung((rings) => rings.waitClosed(questionRing(agentId, row)))
  }
  /** Its row, by its first question's words, or by those its frame has when it has none (cable/questionInbox.ts). None for a
   *  cloud agent, which has no pane here (P22). Told by its id, which the core gives to nothing else (lib/cloudAgents.ts
   *  `cloudHarnessIn`): the list that names its engine may come after its question, as the dial attaches. Its words are
   *  masked as the inbox masks the question's, so the row and the question read the same. What became of its row, or
   *  'menu' or, when it rang, 'menu rang' for Claude Code's usage-limit menu, whose ring is counted here. [queued]: one
   *  Codex's hook queued (#5520), never that menu whatever its words, so the row it follows in place never has one either. [follows]: a
   *  queued question that follows its agent's open queued one in the same turn (#5520, Needs.pane). */
  const paneAsked = (agentId: string, requestId: string, questions: unknown, queued: boolean, follows: boolean): ReturnType<Needs['pane']> | 'menu' | 'menu rang' | undefined => {
    if (agentId.startsWith('cloud_')) return undefined
    const menu = limitMenuAsked(questions, queued)
    if (menu) {
      // Claude Code's usage-limit menu (#5326): on a dial that picks, the agent's one card, as it stands for the stop and
      // answers it; a dial that does not keeps the quota row as it was (Needs.pane).
      const { opts, line } = menuCard(menu.read, Date.now(), dialZone())
      const said = needs.pane(agentId, requestId, line, 'question', { menu: { question: menu.question, labels: menu.read.labels, opts, resets: menu.read.resets,
        times: timesSaid([menu.read.resets], Date.now(), dialZone()) } })
      // Its ring is its stop's, counted as quotaStopped counts that row's: one failed turn of kind quota, which the stop's
      // report coming after it joins. In that row's place it is that ring, counted already ('same'). Quiet, or rung only on
      // a dial elsewhere, it names the kind of a ring that turn's error made.
      const rang = said === 'rang' && dialOn
      if (rang) rung((rings) => rings.failedRang(agentId, 'harness', 'quota', alreadyOnScreen(agentId)))
      else if (said !== 'same') rung((rings) => rings.failedKind(agentId, 'quota'))
      needsChanged()
      return rang ? 'menu rang' : 'menu'
    }
    // In the core's words, as its ring and its drawer row: only a command's card on the dial reads `Allow: …` (#6063).
    const q = (questions as Array<{ q?: unknown } | null>)[0]?.q
    const said = needs.pane(agentId, requestId, noticeSummary(typeof q === 'string' ? maskSecrets(coreWords(agentId, requestId, q)).text : '') || 'Needs your answer', 'question', { follows })
    needsChanged()
    return said
  }
  /** A pane's [questions], as its core asked them, when they are Claude Code's usage-limit menu alone: the question kept in
   *  its words, which a pick answers in, and the menu as read. */
  const limitMenuAsked = (questions: unknown, queued: boolean): { question: ReviewQuestion; read: LimitMenu } | undefined => {
    if (queued || (questions as unknown[]).length !== 1) return undefined
    const { key, q, options, multi, canText } = ((questions as unknown[])[0] ?? {}) as Record<string, unknown>
    if (typeof key !== 'string' || typeof q !== 'string' || !Array.isArray(options) || !options.every((o) => typeof o === 'string')) return undefined
    const read = limitMenu({ q, options, multi, canText }, Date.now())
    return read ? { question: { key, q, options: [...options], multi: multi === true }, read } : undefined
  }
  /** The agents whose turn the core told failed before its start was told (#5343), at most FAILED_KEPT. The core tells a
   *  failure as it reads it (core/turns/funnel.ts announceTurnAborted), and the recaps in the edge process tell that turn's
   *  start, its working cards and its end (services/recaps.ts), a round trip later: a turn whose start and failure the core
   *  read at once, as a Codex rollout written in one go, is told failed first. Its own start is then no next turn, and its
   *  working cards no work. [at]: when the failure came (monotonic): within LATE_START_MS, as that round trip takes
   *  milliseconds and the recaps may tell none of it. [heard]: its start came, and the next start is another turn's. */
  const startsBehind = new Map<string, { at: number; heard: boolean }>()
  /** That agent's turn failed: before its start was told, unless its last card was of a turn under way. */
  const failedAhead = (agentId: string): void => {
    startsBehind.delete(agentId)
    const state = cableHost.harness.stateOf(agentId)
    if (state === 'working' || state === 'needs-you') return
    startsBehind.set(agentId, { at: monotonic(), heard: false })
    if (startsBehind.size > FAILED_KEPT) startsBehind.delete(startsBehind.keys().next().value!)
  }
  /** Whether that start, or a card after it (`working`: its working cards and its end), is of a turn the core told failed
   *  before it. */
  const behindEnd = (agentId: string, kind: 'start' | 'working'): boolean => {
    const behind = startsBehind.get(agentId)
    if (!behind) return false
    if (monotonic() - behind.at > LATE_START_MS || (kind === 'start' && behind.heard)) {
      startsBehind.delete(agentId)
      return false
    }
    if (kind === 'start') behind.heard = true
    return behind.heard
  }
  /** A card bound for the devices, translated once for the cable. */
  const toCable = (frame: Record<string, unknown>): void => {
    // A question, its close and a turn's card each also move the agent on the dial's list with no window (hosts/harness.ts).
    const close = cableQuestionCloseFor(frame as Parameters<typeof cableQuestionCloseFor>[0])
    if (close) {
      openQuestions.closed(close.agentId, close.requestId)
      cableHost.harness.noteCard(close.agentId, 'question.close')
      inOrder(close.agentId, () => { void cable.questionClose(close.agentId, close.requestId) })
      questionCloseRung(close.agentId, questionRowId(close.requestId))
      questionAnswered(close.agentId, close.requestId)
      // As the cable session's inbox does: the close of an older question leaves the newer one open. Only the open
      // question's close lets its notice out: a notice asked again rings the dial again, so a close heard twice, or of
      // a question never held open, asks nothing.
      if (questionsOpen.get(close.agentId)?.requestId === close.requestId) {
        questionsOpen.delete(close.agentId)
        needs.paneClosed(close.agentId, close.requestId)
        reaskNotice(close.agentId)
      }
      return
    }
    const question = cableQuestionFor(frame as Parameters<typeof cableQuestionFor>[0])
    // Its row is made at once, and told its agent's name and engine as the view lists it (#5683).
    if (question && !question.agentId.startsWith('cloud_') && listedEngine(question.agentId) === undefined) onceListed(needsChanged)
    // A dialog the engine waits on (#5479): the core says it again as a dial comes and after a repaint's miss, which is the
    // row already held ('same').
    if (question?.dialog) {
      const { agentId, requestId, dialog } = question
      questionsOpen.set(agentId, { requestId, queued: false, dialog: true })
      openQuestions.asked(agentId, { requestId, questions: [], permission: true })
      const { said, rang } = dialogRang(agentId, requestId, dialogLine(dialog), dialog)
      // A wait on the person in a Harness pane, rung as its question is.
      if (rang) questionRang(agentId, questionRowId(requestId), 'harness', true)
      cableHost.harness.noteCard(agentId, 'question')
      log(`[device] dialog · ${dialog} · ${said}`)
      return
    }
    if (question) {
      const { agentId, requestId, questions, queued, permission } = question
      permissionNoted(agentId, requestId, permission === true)
      openQuestions.asked(agentId, { requestId, questions: questions as unknown[], permission: permission === true, queued: queued === true })
      // One ring per agent's row (#5520, Decision 3): a queued question that follows its agent's open queued one in the
      // same turn takes that row in place. The row keeps its id, so each dial's `told` record holds the first ring, and
      // every dial gets it held, read when its row is opened and never asked, with no alert of its own.
      const open = questionsOpen.get(agentId)
      const follows = !!queued && open?.queued === true && open.requestId !== requestId
      questionsOpen.set(agentId, { requestId, queued: !!queued })
      const said = paneAsked(agentId, requestId, questions, !!queued, follows)
      // One that follows in place is held, never rung. The usage-limit menu's is counted as its row is made (paneAsked).
      const menu = said === 'menu' || said === 'menu rang'
      // A dialog's words, read now: its row rang (#6222).
      const worded = open?.dialog === true && open.requestId === requestId
      const rungBefore = questionsRung.get(agentId) === questionRowId(requestId)
      if (!menu && !follows) questionRang(agentId, questionRowId(requestId), ringRemote(agentId) ? 'remote' : 'harness', said === 'rang')
      // The first was answered as the next took its row, its close never to come: its wait ends now, not at the turn's
      // start. The next never rang, so its wait is quiet, as a card the limits made quiet is.
      if (follows) {
        questionCloseRung(agentId, questionRowId(open!.requestId), questionRowId(requestId))
        questionAnswered(agentId, open!.requestId)
      }
      // By account a ring is one a dial made: this telling's own, or the dialog's it was first told as. One marked before is
      // no new ring: the core tells an open question again as a dial comes.
      questionAsked(agentId, requestId, follows, menu ? said === 'menu rang'
        : (worded || !rungBefore) && questionsRung.get(agentId) === questionRowId(requestId))
      cableHost.harness.noteCard(agentId, 'question')
      // Counted only when it rings a dial that says `needs`: the core says it again as a dial comes ('same'). The log
      // names what became of its row, never its words.
      if (queued && said) {
        if (said === 'rang' && cable.wantsNeeds()) count((usage) => usage.needsQuestion('queued'))
        log(`[device] question queued · ${said}`)
      }
      // Held in the first's place: every dial closes the first's frame, which kept its words up, the next's close naming
      // another id (cableSession.ts hold).
      if (follows) {
        inOrder(agentId, () => { void cable.hold(agentId, requestId, questions, true) })
        return
      }
      tally('alert', 'rule:question', 'question', 0)
      inOrder(agentId, () => { void cable.question(agentId, requestId, questions, ...(worded ? [true] : [])) })
      return
    }
    // A shell result is only the stats' input: the dial is told the sums when the turn ends.
    const ran = frame as { type?: string; agentId?: string; payload?: { kind?: string; id?: string; command?: string; isError?: boolean; outputTail?: string; unstreamed?: boolean } }
    if (ran.payload?.kind === 'reply_text' && ran.agentId) {
      const update = (ran.payload as { update?: unknown }).update
      if (typeof update === 'string' && update) { latestUpdate.set(ran.agentId, update); replyText(ran.agentId, update) }
      return
    }
    if (ran.payload?.kind === 'turn_started' && ran.agentId) {
      const agentId = ran.agentId
      // A start no device streams (lib/commander.ts emit) reads no tokens, as before it was told (#5681), and its engine only
      // for the rows of a dial elsewhere, which streams no computer but the one it draws (#5683).
      if (rowsDial || !ran.payload.unstreamed) turnEngine(agentId)
      const over = behindEnd(agentId, 'start')
      // Its other card goes, as before 2026-11-27; its waiting cards stay until it closes them. Only the core knows who
      // started the turn, so the other card may go at another session's message (rule 5).
      part.call('notices', () => notices.prompted({ agentId, keys: [] }, 'turn'))
      if (!ran.payload.unstreamed) count((usage) => usage.turnStarted(agentId))
      turnHere(agentId, true)
      // Not the start of the turn that failed, told after its failure (Review Focus 4). Whose start it is only the core
      // knows: the person's when its tile is on the window in front (decided question 1).
      if (!over && !ran.payload.unstreamed) rung((rings) => rings.turnStarted(agentId, alreadyOnScreen(agentId)))
      // A question open now may be left over, its close never come from a core that went (the devices outlive it), or
      // still wait on the person: a dialog of this very turn, its start told late (#5687), or the next question of a
      // call, as an answer Codex sends back at once ends a turn and starts the next while it holds the rest (#5520).
      // No order of the cards tells them apart; the core does, as it reads the pane and owns the close. It is asked
      // once, and its answer is enough: every card it sent before that answer came here first. A question it does not
      // have open goes, and the notice it held back is sent, as at its close. None is open in a core that went or does
      // not know the ask. The waits of questions another replaced end now: the core holds one an agent, the newest.
      const noted = questionsOpen.get(agentId)
      questionsEnded(agentId, 'answered', noted?.requestId)
      if (noted) void core.questions.open(agentId).then((held) => part.call('dial', () => {
        if (held === noted.requestId) return
        // One announced since the ask, under the same id too, is not this start's to end: its row and its wait stay.
        const now = questionsOpen.get(agentId)
        questionsEnded(agentId, 'answered', now === noted ? undefined : now?.requestId)
        if (now !== noted) return
        questionsOpen.delete(agentId)
        needs.paneClosed(agentId, noted.requestId)
        reaskNotice(agentId)
      }))
      // A quota stop's row goes with it, as an answered question's: the person, Reply or the agent's own resume started it.
      // Not with the start of the turn that stopped, told after its failure.
      if (!over) quotaGone(agentId, 'turn')
      endReplies(ran.agentId, false)
      stats.take(ran.agentId)
      if (cable.wantsStats() && !ran.payload.unstreamed) starts.set(ran.agentId, settle(readUsage(ran.agentId)))
      return
    }
    if (isLocalOnly(frame) && ran.agentId && ran.payload?.id) {
      stats.toolResult(ran.agentId, ran.payload.command, ran.payload.isError === true, ran.payload.outputTail ?? '')
      return
    }
    // A tool card is a step for a `steps-v1` device and nothing for any other: the session drops it. A deleted agent's
    // failure leaves the round dial's drawer as an opened one does: kept, it came back at every attach until a tap on it.
    const gone = (frame as { type?: string; payload?: { agentId?: unknown; stoppedIn?: unknown } })
    if (gone.type === 'agent_deleted' && typeof gone.payload?.agentId === 'string') { const deleted = gone.payload.agentId; rung((rings) => rings.left(deleted)); paneStopped(gone.payload.agentId, gone.payload.stoppedIn); turnEngines.delete(gone.payload.agentId); failureOpened(gone.payload.agentId); stoppedGone(gone.payload.agentId, 'place'); latestUpdate.delete(gone.payload.agentId); began.delete(gone.payload.agentId); clearRang(gone.payload.agentId); clearCard(gone.payload.agentId); clearNudged(gone.payload.agentId); ended.delete(gone.payload.agentId); endReplies(gone.payload.agentId, false); endNotice(gone.payload.agentId); questionsEnded(gone.payload.agentId, 'gone'); questionsOpen.delete(gone.payload.agentId); startsBehind.delete(gone.payload.agentId); needs.paneClosed(gone.payload.agentId); quotaGone(gone.payload.agentId, 'deleted'); needs.choiceClosed(gone.payload.agentId); needsChanged() }
    const step = cableStepFor(frame as Parameters<typeof cableStepFor>[0])
    if (step) { inOrder(step.agentId, () => { void cable.turnStep(step.agentId, step.step) }); return }
    const event = cableEventFor(frame as Parameters<typeof cableEventFor>[0])
    // Logged at the fork, not at the send: this answers "did the daemon even decide to tell the dial",
    // a different question from "did the wire carry it", and the one nobody could answer when a tile
    // stayed idle through a whole turn.
    if (env.LOG_FRAMES && frame.type === 'commander_event') {
      log(`[cable] tee ${(frame as { payload?: { kind?: string } }).payload?.kind ?? '?'} → ${event ? 'sent' : 'ignored'}`)
    }
    if (!event) return
    if (!event.subagent) {
      // Read before this card is noted: whether its turn's start was told.
      if (event.kind === 'error') failedAhead(event.agentId)
      else if (event.kind !== 'processing') {
        // The end of a turn told failed before its start: its start reading and sums came after its failure dropped them,
        // and a failed turn's must not reach the dial, as in the usual order.
        if (behindEnd(event.agentId, 'working')) { stats.take(event.agentId); starts.delete(event.agentId) }
        startsBehind.delete(event.agentId)
      }
      // A working card of a turn whose end was told is of a turn that is over: on the dials it would start it again.
      else if (behindEnd(event.agentId, 'working')) return
    }
    // A silent one (a sub-agent's, a restored recap) is not news of the agent itself.
    if (!event.subagent) cableHost.harness.noteCard(event.agentId, event.kind)
    // A turn that failed on its account's quota is its agent's Needs you row, in place of the failed-turn card on the dials
    // that say `needs`, and the failed turn in the row's words on the others (#5343). A sub-agent's failure is not its agent
    // stopping. Every other client keeps the core's card as it is.
    const quota = event.kind === 'error' && !event.subagent ? codexQuota(event.agentId, event.text) : undefined
    toDial(quota !== undefined ? { ...event, quota } : event)
  }
  /**
   * A turn's start outside a pane turns the dials to its agent only when a person typed its prompt in the app settled in
   * front (docs/specs/2026-11-14-dial-pane-follow.md). The front, never the app a dial shows: a pick on the dial leaves
   * the front where it is, and a dial whose ring lacks the agent answers no tile itself. Each prompt line is a reason,
   * never the app, the agent or the session; the move's own line, followApp's, names the agent's id as it does for a
   * Harness agent.
   */
  const followPrompt = (agentId: string, source: PromptSource): Promise<void> | undefined => {
    chatPrompt = undefined
    // No dial linked: nothing to turn or count. The turn still used up a dial's prompt, in `ingest`.
    if (!cable.isConnected) return
    if (source === 'relayed') { log('[device] prompt · skipped · relayed'); return }
    if (source === 'dial' || source === 'clarify') { log('[device] prompt · skipped · dial prompt'); return }
    const front = cableHost.settledApp()
    if (front === undefined || outside(agentId)?.agent.app !== front) { log('[device] prompt · skipped · not in front'); return }
    // Focus reaches an agent with an Orca pane; one in a multiplexer inside Orca has none, and its prompt still moves the
    // dial.
    if (focusWatch && observed?.paneOf(agentId, 'orca') !== undefined) { log('[device] prompt · skipped · focus followed'); return }
    if (orcaChats && observed?.paneOf(agentId, ORCA_CHAT_ADAPTER) !== undefined && orcaChats.worktreeOfAgent(agentId) === undefined) {
      chatPrompt = { agentId, source, at: monotonic(), moves: dialMoves }
    } else if (front === 'orca' && orcaFront && !onOrcaScreen(agentId, orcaFront, orcaWorkspace)) {
      // Orca submits a prompt itself in an agent it starts in another worktree (`orca worktree create --prompt`), and the
      // hook cannot tell it from the person's: only an agent in the worktree on screen is where the person types
      // (2026-12-07). Orca's alone: the plugin keeps telling its worktree while another app is in front. A chat Orca's
      // list does not name yet is followed once it does (chatListed), which tests it here.
      log('[device] prompt · skipped · not on screen')
      return
    }
    return cable.followLocal(agentId, 'prompt')
  }
  /**
   * A new Orca chat's first prompt comes before the read its first hook asked lands, and a scoped ring holds only the
   * chats Orca's list names (chatOnScreen): the dials answer no tile. The prompt is kept, the latest alone, and followed
   * again once Orca's list names its chat, unless the dial moved or followed anything since, or the list came later
   * than a read may take. Dropped at any later prompt.
   */
  let chatPrompt: { agentId: string; source: PromptSource; at: number; moves: number } | undefined
  /** Orca's list changed: a kept chat prompt it names now is followed, once. */
  const chatListed = (chats: OrcaChatSource): Promise<void> | undefined => {
    const kept = chatPrompt
    if (!kept) return
    const late = monotonic() - kept.at > ORCA_CHAT_TIMEOUT_MS
    if (!late && kept.moves === dialMoves && chats.worktreeOfAgent(kept.agentId) === undefined) return
    chatPrompt = undefined
    if (late) { log('[device] prompt · skipped · listed late'); return }
    if (kept.moves !== dialMoves) { log('[device] prompt · skipped · dial moved'); return }
    return followPrompt(kept.agentId, kept.source)
  }
  // ── the session the Claude app shows ───────────────────────────────────────────────────────────────
  //
  // The harness-device mod says which session the app attached, and the dials turn to its agent while the app has settled
  // in front, by a prompt's rules (docs/specs/2026-11-15-dial-claude-app-follow.md). Each line is a reason, never the app,
  // the agent or the session.
  /** The agent of the app's last attach that named a listed Claude app agent, moved to or not: the session on the app's
   *  screen, which the dials turn to once the app settles in front. Gone with its session. */
  let claudeAgent: string | undefined
  /** What the latest 'attach' follow was asked for: an attach, or the app settling in front. FollowCause is shared with
   *  the tab follow and has no settle of its own, so this tells a settle's answer from an attach's; a dial answers only
   *  for its latest ask (cableSession.ts followLocal's generation), so its answer is this ask's. */
  let attachAsk: 'attach' | 'settle' = 'attach'
  /** When the dial's own continue link to each agent started, by the devices' clock: at most one per listed agent. */
  const dialLinks = new Map<string, number>()
  /** A tap's or a rest's link, noted as it starts, as the app's attach can come before `open` exits: that attach is the
   *  dial's own echo, not a session the person chose. Busy or failed, the dial is on that agent all the same. */
  const noteLink = (agentId: string): void => {
    const at = monotonic()
    for (const [id, linked] of dialLinks) if (at - linked >= ATTACH_ECHO_MS) dialLinks.delete(id)
    dialLinks.set(agentId, at)
  }
  /** Whether a link of the dial's own to that agent is younger than ATTACH_ECHO_MS. Compared each time: an older one stays
   *  in the map until the next link. */
  const linkedByDial = (agentId: string): boolean => {
    const linked = dialLinks.get(agentId)
    return linked !== undefined && monotonic() - linked < ATTACH_ECHO_MS
  }
  const claudeAttached = (sessionId: string): Promise<void> | undefined => {
    const agentId = observedAgentId('claude', sessionId)
    const listed = outside(agentId)?.agent.app === 'claude'
    // Kept whatever follows: an echo, or an attach with another app in front, is still the session the app shows.
    if (listed) claudeAgent = agentId
    if (!cable.isConnected) return
    if (!listed) { log('[device] attach · skipped · unknown agent'); return }
    if (linkedByDial(agentId)) { log('[device] attach · skipped · echo'); return }
    if (cableHost.settledApp() !== 'claude') { log('[device] attach · skipped · not in front'); return }
    attachAsk = 'attach'
    return cable.followLocal(agentId, 'attach')
  }
  const claudeSettled = (): Promise<void> | undefined => {
    if (claudeAgent === undefined || !cable.isConnected) return
    // Resumed in another app, or gone with no end: the app no longer shows it.
    if (outside(claudeAgent)?.agent.app !== 'claude') { claudeAgent = undefined; return }
    // Any move of the dial, to another agent, another app's pane or none: a turn as the app comes in front puts the dial on
    // that one, and the settle must not turn the dial back. A link's attach, a moment later, is kept and skipped as its own
    // echo. Within ATTACH_ECHO_MS, not since the attach kept: that can be minutes old after a look away and back.
    if (dialMovedAt !== undefined && monotonic() - dialMovedAt < ATTACH_ECHO_MS) { log('[device] settle · skipped · echo'); return }
    attachAsk = 'settle'
    return cable.followLocal(claudeAgent, 'attach')
  }
  /**
   * A tab selected in Terminal, iTerm2 or Ghostty turns the dials to its agent as a person's prompt does, once its app has
   * settled in front (docs/specs/2026-11-15-dial-terminal-follow.md, "2. Selecting a tab moves the dial"): Harness Device
   * reports as the app comes to the front, before it settles. The latest report waits for that settle, and another app
   * settling drops it. Each line is an outcome, never the app, the tty or the agent.
   */
  /** A tab report, when it came and how many moves the dial had made by then. */
  type TabReport = Tab & { at: number; moves: number }
  let tabReport: TabReport | undefined
  /** Uses up the report: with no dial linked nothing is followed or counted, as with a prompt. */
  const followTab = (report: TabReport): Promise<void> | undefined => {
    tabReport = undefined
    if (!cable.isConnected) return
    const { app, tty, at } = report
    // The dial moved while the report waited for the settle, to a tab, another app's pane or none: it names a tab the dial
    // has left. When that move selected a tab, the app's report of it is still to come.
    if (report.moves !== dialMoves) { log('[device] tab · skipped · echo'); return }
    // By when the report came, not when its app settled: the wait for the settle must not age the dial's own select. It
    // excuses this report only: the person selecting that tab again soon after moves the dial.
    if (selects.echo(tty, at)) { log('[device] tab · skipped · echo'); return }
    const agent = observed?.byTab(app, tty)
    if (!agent) { log('[device] tab · skipped · unknown agent'); return }
    return cable.followLocal(agent.id, 'tab')
  }
  const tabReported = (tab: Tab): Promise<void> | undefined => {
    // Every report, an echo's and one waiting for the settle too: it is the tab the person is on.
    lastTabs.set(tab.app, tab.tty)
    const report = { ...tab, at: monotonic(), moves: dialMoves }
    if (cableHost.settledApp() === tab.app) return followTab(report)
    tabReport = report
  }
  /** After the settle has shown its page and turned the view: the report waiting on that app is judged, once, and its
   *  agent followed on the page shown. One waiting on another app is dropped. */
  const tabSettled = (app: string): Promise<void> | undefined => {
    if (!tabReport) return
    if (tabReport.app === app) return followTab(tabReport)
    tabReport = undefined
    if (cable.isConnected) log('[device] tab · skipped · not in front')
  }
  /**
   * A terminal focused in VS Code or Cursor turns the dials to its agent as a selected tab does, once that editor has
   * settled in front (docs/plans/2026-11-17-dial-vscode-extension-design.md, "PR B, decided now" 3); one holding a tmux
   * or herdr client, to the agent at the pane that client shows
   * (docs/plans/2026-11-26-dial-mux-host-pages-design.md §7). Each line is an outcome, never the editor, the window, the
   * shell or the agent.
   */
  /** A focus report: the agent, its editor and terminal, when its window's state came, whether that window came into
   *  focus on the terminal it had, and how many moves the dial had made by the time it was told. */
  type EditorReport = { agentId: string; app: string; terminal: string; at: number; regained: boolean; moves: number }
  let editorReport: EditorReport | undefined
  /** Uses up the report: with no dial linked nothing is followed or counted, as with a prompt. */
  const followEditor = (report: EditorReport): Promise<void> | undefined => {
    editorReport = undefined
    if (!cable.isConnected) return
    // The dial moved since the state came, while its agent's chain was read or while it waited for the settle, or showed
    // that terminal itself: by when the state came, as a tab's by when its report came. A window that came into focus on
    // the terminal it had within ATTACH_ECHO_MS of the dial's move is that move's echo: a tap on a session in the Claude
    // Code tab or on Cursor's folder brings the editor forward with no terminal shown, as the Claude app's settle has.
    const sinceMove = dialMovedAt === undefined ? Infinity : report.at - dialMovedAt
    if (report.moves !== dialMoves || sinceMove < 0 || (report.regained && sinceMove < ATTACH_ECHO_MS)
      || vscodeShows.echo(report.terminal, report.at)) {
      log('[device] vscode · skipped · echo')
      return
    }
    return cable.followLocal(report.agentId, 'vscode')
  }
  /** Followed once its editor has settled in front; till then it waits for that settle. */
  const editorReported = (report: EditorReport): Promise<void> | undefined => {
    if (cableHost.settledApp() === report.app) return followEditor(report)
    editorReport = report
  }
  /** Bumped at each focus: a client's pane read that lands after a newer focus is dropped, as that one is where the
   *  person is now. */
  let editorFocuses = 0
  /** The one live agent at the pane the herdr client of [agents] shows: at the pane herdr said took its focus last
   *  (herdrSource.ts focusedPane), as herdr's own follow checks it (herdrAgentAt), when it is one of [agents]. */
  const herdrShows = (source: ObservedSource, agents: readonly HostAgent[]): HostAgent | undefined => {
    const focused = herdr!.focusedPane()
    const at = focused === undefined ? undefined : herdrAgentAt(source, focused)
    return at && agents.some(({ id }) => id === at.agent.id) ? at.agent : undefined
  }
  /** The one live agent at the pane tmux's client kept for [app] shows, from one read of its clients (tmuxFocused);
   *  none when not one is, or when a focus newer than [focus] came while it read. */
  const tmuxShows = async (source: ObservedSource, app: string, focus: number): Promise<HostAgent | undefined> => {
    const pane = await tmuxFocused(source, app)
    if (focus !== editorFocuses) return
    if (pane === undefined) {
      log('[device] vscode · skipped · not read')
      return
    }
    // As the running poll's last answer for tmux's place: its next read of the same pane changes nothing, so the focus
    // is followed once, and a hand's turn after it stands.
    if (paneFocus?.app === app) paneFocus.last = new Map(paneFocus.last).set(tmux.id, pane)
    return pane ? nestedAt(source, tmux.id, pane.id) : undefined
  }
  /** The person's latest focus replaces one waiting for the settle, a terminal no agent runs in too, and the client
   *  kept for the last. */
  const editorFocused = async (pid: number | undefined, { window, shell }: VscodeTerminal, at: number, regained: boolean): Promise<void> => {
    editorReport = undefined
    editorClients.clear()
    const focus = ++editorFocuses
    if (!observed || pid === undefined) return
    // As the state came, before any read: a move of the dial while a client's pane is read sets it aside
    // (followEditor).
    const report = { terminal: `${window} ${shell}`, at, regained, moves: dialMoves }
    const agents = observed.list()
    for (const app of ['vscode', 'cursor'] as const) {
      const own = agents.find(({ id }) => observed.paneOf(id, app) === `term:${pid}`)
      if (own) {
        // The editor told a terminal with no client: tmux's pane poll then follows none of its clients (toldClients).
        editorClients.set(app, undefined)
        return editorReported({ ...report, agentId: own.id, app })
      }
      // A multiplexer client's terminal (vscodeTerminals.ts tells its pid): an agent's own parents never hold its
      // shell, the 23/11 known gap. Diego's point 1 named VS Code (docs/plans/2026-11-26-dial-mux-host-pages-design.md
      // §7).
      const held = agents.filter(({ id }) => observed.paneOf(id, `${app}-tab`) === `client:${pid}`)
      if (!held.length) continue
      editorClients.set(app, observed.tabTty(held[0].id))
      // Behind no dial a read is for nothing; the client is kept all the same, for the poll once one links.
      if (!cable.isConnected) return
      // herdr's pane is known at once; tmux's is read, and a newer focus meanwhile wins (tmuxShows).
      const shown = herdrShows(observed, held) ?? await tmuxShows(observed, app, focus)
      if (!shown) return
      return editorReported({ ...report, agentId: shown.id, app })
    }
  }
  const editorSettled = (app: string): Promise<void> | undefined => {
    if (!editorReport) return
    if (editorReport.app === app) return followEditor(editorReport)
    editorReport = undefined
    if (cable.isConnected) log('[device] vscode · skipped · not in front')
  }
  /**
   * A thread opened in the ChatGPT app turns the dials to it as a selected tab does, once the app has settled in front
   * (docs/plans/2026-11-20-dial-chatgpt-follow-ax-design.md, "The devices process"): Harness Device reports the title of
   * the app's window, matched here to Codex's name of one of its threads. Each line is an outcome, never the title, a
   * name or the thread.
   */
  /** A thread report: the title, when it came and how many moves the dial had made by then. Held in memory only. */
  type ThreadReport = { title: string; at: number; moves: number }
  let threadReport: ThreadReport | undefined
  /** Uses up the report: with no dial linked nothing is followed or counted, as with a prompt. The match, which reads
   *  Codex's names of up to 200 threads, runs only for a report neither the dial's move since nor the settle's echo
   *  drops: the dial's own switches are told by the thread it names, so they are checked after it. */
  const followThread = (report: ThreadReport, atSettle: boolean): Promise<void> | undefined => {
    threadReport = undefined
    if (!cable.isConnected) return
    if (report.moves !== dialMoves) { log('[device] thread · skipped · echo'); return }
    // A tap brings the app forward, and its window can still show the thread it had: the settle's echo, as the Claude
    // app's settle has.
    if (atSettle && dialMovedAt !== undefined && monotonic() - dialMovedAt < ATTACH_ECHO_MS) { log('[device] thread · skipped · echo'); return }
    // With the observed agents off there is no source, and no thread to name.
    const match = codexAppSource?.threadNamed(report.title) ?? 'none'
    if (match === 'none') { log('[device] thread · skipped · no match'); return }
    if (match === 'ambiguous') { log('[device] thread · skipped · ambiguous'); return }
    // By when the report came, as a tab's: it excuses this report only. While the dial's own switch is not yet seen,
    // another thread is the window's old title read late: followed, it would take the switch's title for its echo.
    if (codexSwitches.echo(match.threadId, report.at) || codexSwitches.unseen(report.at)) {
      log('[device] thread · skipped · echo')
      return
    }
    return cable.followLocal(observedAgentId('codex', match.threadId), 'thread')
  }
  /** The empty title, no window or one out of rule, names no thread: it drops what waits. */
  const threadReported = (title: string): Promise<void> | undefined => {
    threadReport = undefined
    if (title === '') return
    const report = { title, at: monotonic(), moves: dialMoves }
    if (cableHost.settledApp() === 'codex') return followThread(report, false)
    threadReport = report
  }
  const threadSettled = (app: string): Promise<void> | undefined => {
    if (!threadReport) return
    if (app === 'codex') return followThread(threadReport, true)
    threadReport = undefined
    if (cable.isConnected) log('[device] thread · skipped · not in front')
  }
  const port: DevicesPort = {
    // A paneless session's hook event, as the core checked it: taken, and dropped here while the observed source is
    // switched off.
    observed: (event) => {
      part.call('observed', () => {
        const hooked = observedAgentId(event.engine, event.sessionId)
        if (!observed) {
          // Its agent is gone (docs/plans/2026-11-27-dial-notice-cards-agent-closes-design.md, rule 5). With the source off
          // no list holds this session: its card is kept under the session's id, and nothing else would end its plain card.
          // Its waiting cards wait for that session's own next notice, list or close (Ken, 2026-12-07).
          if (event.event === 'session-end') endNotice(hooked)
          return
        }
        // The id the agent's notices and nudges were kept under (callerOf), read before the source takes the event: an
        // ended session hands its row to another source's live copy of it. Only Claude Code and Codex ring or are nudged.
        const caller = (event.event === 'turn-start' || event.event === 'session-end') && (event.engine === 'claude' || event.engine === 'codex')
          ? callerOf(event.engine, event.sessionId) : undefined
        // Asked before the source takes the event: a start ends the rest by which the words are over.
        const cardOut = observed.cardWordsOut(hooked)
        const source = observed.ingest(event)
        part.call('outside', () => chiefObserved?.ingest(event))
        // The person's prompt to it, by the dial too but never another session's message, or its end: what it rang and the
        // yes it had were before this turn.
        if (caller && (source === 'person' || source === 'dial' || source === 'clarify' || event.event === 'session-end')) {
          clearRang(caller)
          clearNudged(caller)
        }
        // Any start of its turn, whoever started it (another session's message, a background command's end, a wake, /loop),
        // or its end: the card it showed was an earlier turn's ring (#4825), and what it looked at in its list was before
        // this turn, so an agent that rang once is reminded again (docs/plans/2026-12-08-dial-needs-list-design.md, section
        // 2). A Stop hook's continuation runs no prompt hook (docs/plans/2026-11-27-needs-you-right-part5-plan.md, F1 and
        // F4), so the turn after a reminder goes on.
        if (caller) {
          clearCard(caller)
          reminder.turnMarked(caller)
          // Its quota stop is over too (#5343): whoever started this turn, or the session ended.
          quotaGone(caller, event.event === 'session-end' ? 'ended' : 'turn')
        }
        // The person's own prompt to it, by the dial's words too, never another session's message (2026-11-27): its other
        // card goes, as before; its waiting cards stay until it closes them (rule 5). None goes while a card's words are on
        // their way to it: those close that card alone, and this start may be theirs (Diego, 2026-11-30). Its waiting cards
        // keep that the person prompted either way. Found as its notice found it, and for that prompt by the session the hook
        // names though no list holds it now; only Claude Code and Codex ring.
        if ((source === 'person' || source === 'dial') && (event.engine === 'claude' || event.engine === 'codex')) {
          const found = noticeCaller({ text: '', engine: event.engine, sessionId: event.sessionId })
          part.call('notices', () => notices.prompted(found, source, cardOut))
        }
        // Claude Code runs one session a process, so another's start there is the person's `/clear` or `/resume`, no exit:
        // the conversations before it are over, and their cards go (2026-12-07). Not Codex's: since 0.167 one server a
        // Codex home runs every TUI's sessions and their hooks (codexServed.ts).
        if (event.event === 'session-start' && event.engine === 'claude') {
          for (const sessionId of observed.replacedBy(hooked)) {
            part.call('notices', () => notices.cleared(noticeCaller({ text: '', engine: 'claude', sessionId })))
          }
        }
        // The interrupt is a hooked agent's alone (Decision 2): a Harness agent's aborted turn ends as a finished one does.
        if (event.event === 'turn-aborted') count((usage) => usage.turnAborted(hooked))
        if (event.event === 'turn-start' || event.event === 'turn-stop') part.call('orca', () => orcaTurned(observed, hooked))
        if (event.event === 'turn-start') {
          if (source === 'clarify') part.call('outside', () => outsideList?.clarified(hooked))
          // The person's prompt only where the hook can tell: another session's message is not, nor a turn with no prompt
          // event (agy, commandcode).
          const byPerson = source === 'person' || source === 'dial'
          // Any other start drops its time: the turn under way is not the person's. Set after the delete, so the map stays
          // oldest first.
          prompted.delete(hooked)
          if (byPerson) prompted.set(hooked, monotonic())
          // They typed to it there: they are at it, and see what it answers.
          if (source === 'person') chiefTold.delete(hooked)
          if (prompted.size > PROMPTED_MAX) prompted.delete(prompted.keys().next().value as string)
          // After the source took the event, so the wait this prompt ended is marked before its clear is decided.
          rung((rings) => rings.turnStarted(hooked, byPerson || source === 'clarify'))
          turnHere(hooked, false)
          // Its voice delivered, and once a day where the dial found it: on no list, held, on the Other page or placed. Only
          // a dial on counts where, so with none the registry is not merged for it.
          count((usage) => {
            // Clarify's is no voice's, no draft's and no prompt of the person's.
            if (source !== 'clarify') usage.turnStarted(hooked, byPerson)
            if (!dialOn) return
            // Running as its prompt came: a short run may have ended once its place is known.
            const entries = registry.entries()
            // Its own row, or the row of the agent that holds its session: a Harness agent's, which the dial shows for it.
            const listed = entries.some(({ agent }) => running(agent)
              && (agent.id === hooked || (agent.engine === event.engine && agent.sessionId === event.sessionId)))
            const unknown = { engine: event.engine, host: UNKNOWN_APP, page: UNKNOWN_APP, held: false }
            whenPlaced(hooked, () =>
              usage.hooked(hooked, { ...unknown, ...usageAgent(hooked), listed, otherApp: observed.otherApp(hooked) }))
          })
        }
        // A session started where an outside agent died mid-turn takes its place: its row goes at a look a second later,
        // not at the 30 s one (#5545).
        if (event.event === 'session-start' && observed.holdsStops()) lookLater(leavings, GONE_MS, hooked)
        if (event.event === 'session-end') {
          // Gone, not cleared: the wait its end closed rang (decided question 2).
          rung((rings) => rings.left(hooked))
          dropEnded(hooked)
          lookLater(leavings, GONE_MS, hooked)
          // Listed for a while once ended, but on no app's screen: a settle must not turn the dial to it.
          if (hooked === claudeAgent) claudeAgent = undefined
        }
        if (source) part.call('dial', () => followPrompt(hooked, source))
      })
      return true
    },
    // Every card bound for the Wi-Fi devices goes down the cable too, translated once: a new kind of card
    // reaches the dial the day it reaches the backend's devices.
    card: (frame) => part.call('dial', () => toCable(frame)),
    desk: (agentIds, front) => {
      // ORDER matters, not just membership: the dial's carousel is the tiles, in tile order, so the thumb
      // walks the grid the eyes are on, and a change is a new ring, pushed at once. Left to the next tick,
      // a click on an agent with no tile yet (which changes the desk, then focuses) reached the dial before
      // its ring had a column for it, and the dial dropped the focus.
      const changed = agentIds.length !== desk.length || agentIds.some((id, at) => id !== desk[at])
      desk = [...agentIds]
      foreground = front
      onScreen = new Set(agentIds)
      part.call('dial', () => cableHost.setDesk(agentIds))
      if (changed) part.call('dial', () => cable.syncAgents())
    },
    // Null is the window gone: an empty desk with a window behind it is an empty tab, with none a shut app.
    swarms: (swarms) => part.call('dial', () => {
      const held = heldOnTab()
      windowOpen = swarms !== null
      cableHost.setSwarms(swarms)
      void cable.syncSwarms()
      void cable.syncAgents()
      // A window's tab closes the questions of the agents outside it, as it covers their lines; closed, they are asked again.
      showWaits()
      // A window that closes from an app's ring left nothing to tell again: the view turning to that ring told it.
      if (held && !heldOnTab()) part.call('dial', remind)
    }),
    // Held rather than acted on: the dial is handed it when it attaches, the one moment its drawer is known
    // to be empty.
    unread: (items) => part.call('dial', () => {
      cableHost.setUnread(items)
      void cable.replaceNotifications()
    }),
    appFocus: (machineId, agentId) => part.call('dial', () => cable.followApp(machineId, agentId)),
    // The window looked at a harness: the dial's drawer row for it is stale.
    seen: (agentId, readToken) => part.call('dial', () => {
      failureOpened(agentId)
      return cable.agentSeen(agentId, readToken)
    }),
    // Addressed to one device by the fleet's id: a preference belongs to the glass it was set on. Nothing is
    // answered here; the device's own `settings.state` reaches the windows as an ordinary `dial_status`.
    settings: (id, patch) => part.call('dial', () => cable.setSettings(id, patch as Parameters<CableFleet['setSettings']>[1])
      .then((result) => { if (!result.ok) log(`[cable] settings for ${id || 'no device'}: ${codeOrLength(result.error)}`) })),
    windowFocus: (next) => {
      // They went to another agent in a window here. What is told as the core connects is what was so already.
      if (next.voice && focus.voice && next.voice.agentId !== focus.voice.agentId) {
        const opened = next.voice.agentId
        part.call('chief', () => { chiefSharing.acted(); chiefLines.tell({ opened }) })
      }
      focus = next
      // State replay after a service restart carries windowFocus, without another appFocus event.
      const selected = next.voice
      if (selected) part.call('dial', () => cable.followApp(selected.machineId, selected.agentId))
      part.call('window', () => windowSelection.focusChanged())
    },
    windowReply: (kind, connId, machineId, payload) => part.call('window', () =>
      (kind === 'form' ? windowForm : kind === 'visit' ? windowVisit : windowSelection).reply(connId, machineId, payload)),
    windowGone: (connId) => part.call('window', () => {
      windowForm.disconnected(connId)
      windowSelection.focusChanged()
    }),
    // ⌘K in the window: a typed task, and which agent it belongs to, on any of the owner's machines.
    routeTask: async (text) => fleet ? fleet.routeTask(text) : unrouted(NO_AGENT_LIST),
    // Committed, through the fleet's router — the dial's own dispatch — so a remote agent is reached on its
    // own machine instead of being looked for in this computer's registry.
    routeSend: async (agentId, text): Promise<SendResult> => {
      const sent = await fleet?.routeSend(agentId, text) ?? { ok: false as const, machine: '', reason: NO_AGENT_LIST }
      if (sent.ok) rung((rings) => rings.acted(agentId))
      // The refused machine's name stays in the reply: the fleet's router logs that machine by its id.
      log(`[route] ⌘K → ${sid(agentId)} · bytes=${Buffer.byteLength(text, 'utf8')}`
        + (sent.ok ? '' : ` · REFUSED: ${SEND_REFUSALS.has(sent.reason) ? sent.reason : codeOrLength(sent.reason)}`))
      return sent
    },
    // The Wi-Fi device borrows the dial's walk along the desk and its stroke, until it is one of the devices.
    stepFocus: (direction, currentAgentId) => cableHost.stepFocus(direction, currentAgentId),
    scroll: (phase, dy, velocity) => cableHost.scrolled(phase, dy, velocity),
    // The voice router warms a worker on an engine the machine runs, while a device is watching.
    engines: (engines) => setVoiceRouterSessions(engines.map((engine) => ({ engine }))),
    commanders: (connected) => setVoiceRouterDeviceConnected(connected),
    // The mod's poll, as the core checked and bounded it (core/deviceHookCalls.ts).
    inboxPoll: async (poll) => (inboxCalls ? inboxCalls.inboxPoll(poll) : { off: true }),
    inboxGone: (pollId) => inboxCalls?.inboxGone(pollId),
    // The dial's words first, then what is saved, and the serial ports near the end, never left held: that makes esptool fail
    // in a way that reads like dead hardware.
    stop: async () => {
      // A cable still waiting on the listener never starts, and a stroke's answer landing from here on sends nothing.
      stopped = true
      // The dial's words the core has not answered yet, while what tells the dial is still open (#6058).
      await paneDelivery.settle()
      // A stop is not an ending: from here a listing source's emptied list ends no card (its
      // end would be logged now and again in the next start), and the file takes what was waiting and nothing after.
      part.call('notices', () => noticeFile.close())
      part.call('needs', () => needsFile.close())
      part.call('rang', () => rangFile.close())
      part.call('places', () => keptPlaces?.close())
      // So too the counts: the stop's own detach and endings are not the person's.
      count((usage) => usage.stop())
      rung((rings) => rings.stop())
      // What no view came for is dropped: whether this computer is signed in was never known.
      heldWaiting.length = 0
      part.call('dialUsage', () => usageFile.close())
      part.call('dialUsage', () => accountUsage.close())
      herdrApp.stop()
      // Its process ends with the devices, which it cannot do anything without.
      part.call('chief', () => {
        chiefSharing.stop()
        chief.stop()
        chiefHeld.stop()
        chiefWaits.stop()
        chiefLine.stop()
        voiceWatch.stop()
      })
      // While the lists it is made of are whole: emptied, every agent on them would be written down as one that ended.
      await chiefListens(false)
      // Every ask told exit 5 while its stream is still open, and the Eye's files deleted: the listener's close would end
      // the streams with no answer.
      await eye?.stop()
      // Then the listener, before anything else, once it has opened: no front reaches a stopped cable or sets a timer after
      // the timers below are cleared.
      await (await listening)?.close()
      for (const agentId of [...replies.keys()]) endReplies(agentId, false)   // no timer may fire into a stopped cable
      // A press still waiting on the core's delivery is told its agent did not answer, and no delivery is heard from here.
      paneDelivery.stop()
      part.call('muse', dropMuseWatch)
      for (const timer of timers) clearInterval(timer)
      for (const timer of [...endings.values(), ...leavings.values()]) clearTimeout(timer)
      for (const timer of pending) clearTimeout(timer)
      tabReport = undefined
      lastTabs.clear()
      editorClients.clear()
      selects.clear()
      threadReport = undefined
      codexSwitches.clear()
      endHookCalls()
      dialAttached(false)
      remote.stop()
      await cable.stop()
      fleet?.stop()
      shutdownVoiceRouter()
      // Last: the dials said as they stopped that no message is open.
      await voiceOpen.close()
    },
  }
  ports.devices = port

  // The Devices tab: physical devices belong to this machine, and only its owner may manage them.
  const tab = {
    status: () => cableHost.currentDialStatus(),
    revision: () => revision,
    set: (id: string, patch: Parameters<CableFleet['setSettings']>[1]) => cable.setSettings(id, patch),
    pets: () => pets,
    // The first attached dial's state; a changed mapping is sent to every live dial.
    petDial: () => cable.petDial(),
    petsChanged: () => { void cable.petsChanged() },
  }
  const answer = (type: string) => (payload: Record<string, unknown>, asker: { local?: boolean; owner: boolean }) =>
    asker.owner ? harnessDevicesRequest(tab, type, payload) : { error: 'OWNER_REQUIRED' }
  /**
   * A window's frames (core/api.ts `SERVICE_WS_FRAMES`), checked as the local WebSocket checked them before they left the
   * core: ⌘K's pick (an empty task picks no agent), its send (nothing to send without both), and its answer to a spoken
   * task, whose states other than the three are dropped rather than guessed at: an answer this side cannot read must not
   * settle a spoken turn as though it had been understood. A window's only, on this computer.
   */
  const windowFrame = async (payload: Record<string, unknown>, asker: { local?: boolean; owner: boolean }): Promise<Record<string, unknown>> => {
    if (!asker.local || !asker.owner) return { error: 'LOCAL_ONLY' }
    const frame = (payload.payload && typeof payload.payload === 'object' ? payload.payload : {}) as Record<string, unknown>
    const said = (field: string): string => (typeof frame[field] === 'string' ? frame[field] as string : '')
    if (payload.frame === 'route_task') {
      const task = said('text').trim()
      return { ...(task ? await port.routeTask(task) : unrouted('empty task')) }
    }
    if (payload.frame === 'route_send') {
      const sent = said('agentId') && said('text') ? await port.routeSend(said('agentId'), said('text')) : { ok: false as const, machine: '', reason: 'nothing to send' }
      return sent.ok ? { ok: true } : { ok: false, machine: sent.machine, reason: sent.reason }
    }
    if (payload.frame === 'voice_route_reply') {
      const voiceId = said('voiceId'), state = said('state')
      const reply = state === 'taken' ? { t: 'taken' as const } : state === 'sent' ? { t: 'sent' as const, agentId: said('agentId') } : state === 'cancelled' ? { t: 'cancelled' as const } : null
      if (voiceId && reply) part.call('window', () => windowRouter.reply(voiceId, reply))
      return {}
    }
    return { error: 'UNKNOWN_FRAME' }
  }
  // Pets name files on this computer by path, so they are answered to a process here only, never the owner's relayed app.
  const local = (type: string) => (payload: Record<string, unknown>, asker: { local?: boolean; owner: boolean }) =>
    !asker.owner ? { error: 'OWNER_REQUIRED' } : asker.local ? harnessDevicesRequest(tab, type, payload) : { error: 'LOCAL_ONLY' }
  return {
    harness_devices_list: answer('harness_devices_list'), harness_device_settings: answer('harness_device_settings'),
    pet_preview: local('pet_preview'), pet_apply: local('pet_apply'), pet_reset: local('pet_reset'), pet_status: local('pet_status'),
    devices_ws: (payload, asker) => windowFrame(payload, asker),
    ...deviceNoticeRequests({
      self,
      listed: (machineId) => machines.find(machineId) !== undefined,
      unlisted: () => fleet?.readList(),
      linked,
      // With no dial attached it takes nothing, and says so: the card's computer answers `no dial` (Review Focus 4).
      posted: (from, post) => dialOn ? { ...remote.post(from, post), dial: true } : { taken: [], limited: [], dial: false },
      // A sync comes from a dial host only, so it is that computer's own word that it has a dial: taken as it is, with no
      // read, as one a moment before its dial came back said none (#5597).
      synced: (from, sync) => {
        machines.applyLive([{ machineId: from, online: true, dial: true }])
        return posts.synced(sync)
      },
      closed: (from, ids) => remote.close(from, ids),
      // A pick names a row alone (cable/noticeFrames.ts parseNoticeAnswer).
      answered: (_from, answer) => 'pick' in answer || ROW_CARD_ID.test(answer.id)
        ? answerRow(rowPresses, replySends, answer) : answerNotice(notices, replySends, answer),
      chief: async (from, payload) => {
        const { ready, send, became, waits } = (payload ?? {}) as { ready?: unknown; send?: unknown; became?: unknown; waits?: unknown }
        if (typeof waits === 'string') return { waits: chiefWaits.has(waits) }
        return ready !== undefined || send !== undefined || became !== undefined ? (await chiefAnswers()).heard({ ready, send, became }) : chiefSharing.heard(from, payload)
      },
      viewed: refresh,
      now: monotonic,
      log,
    }),
  }
}
