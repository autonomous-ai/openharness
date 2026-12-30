import '../accounts/account_lines.dart';
import '../accounts/accounts_controller.dart';
import '../accounts/accounts_models.dart';
import '../accounts/automatic_setting.dart';
import '../chat/chat_transcript.dart';
import '../chat/chat_view_store.dart';
import '../chat/teammate_message.dart';
import '../core/agent_command.dart';
import '../core/agent_model_choice.dart';
import '../core/app_version.dart';
import '../core/client_build.dart';
import '../core/install_source.dart';
import '../core/test_run.dart';
import '../measurement/launch_measurement.dart';
import '../measurement/onboarding_measurement.dart';
import '../measurement/product_connections.dart';
import '../measurement/product_measurement.dart';
import '../measurement/product_resumes.dart';
import '../measurement/setup_transport.dart';

import 'dart:async';
import 'dart:convert' show jsonDecode, jsonEncode;
import 'dart:math' show Random, min;

import 'package:dio/dio.dart';
import 'package:xterm/xterm.dart' show RemoteScrollMemory, Terminal;
import 'package:flutter/foundation.dart';
// The 80-character limit on a fork's name counts what a person sees, as the desktop's does.
import 'package:flutter/widgets.dart'
    show
        AppLifecycleState,
        StringCharacters,
        WidgetsBinding,
        WidgetsBindingObserver;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/api_client.dart';
import '../viewer/direct_auth_api.dart';
import '../viewer/direct_link.dart';
import '../viewer/direct_login.dart';
import '../viewer/group_sync.dart';
import '../viewer/link_words.dart';
import '../e2ee/bytes.dart' show b64e;
import '../viewer/sign_in_browser.dart';
import '../viewer/viewer_services.dart';
import '../auth/auth_session.dart';
import '../auth/peer_link_client.dart';
import '../auth/sign_in_client.dart';
import '../auth/sign_in_provider.dart';
import '../auth/cli_link.dart';
import '../core/config.dart';
import '../core/agent_git_context.dart';
import '../core/agent_preference.dart';
import '../core/engine_availability.dart';
import '../core/device_name.dart';
import '../core/permission_modes.dart';
import '../core/last_opened_agent.dart';
import '../core/phone_search_history.dart';
import '../core/machine_cache.dart';
import '../core/models.dart';
import '../core/project_folder.dart';
import '../core/project_history.dart';
import '../core/retry.dart';
import '../core/snapshot_store.dart';
import '../logging/app_log.dart';
import '../logging/startup_trace.dart';
import '../logging/typing_trace.dart';
import '../notify/agent_announcer.dart';
import '../notify/done_notice.dart';
import '../settings/config_store.dart';
import '../stats/harness_stats.dart';
import '../terminal/terminal_session.dart';
import '../terminal/remote_media_download.dart';
import '../widgets/engine_identity.dart' show allEngines, engineIdentity;
import 'close_children.dart';
import 'dial_status.dart';
import 'kept_screens.dart';
import 'retarget_refusal.dart';
import 'shared_agents.dart';
import '../sharing/shared_window.dart';
import 'pane_layout_store.dart';
import 'session_preview.dart';
import 'terminal_pane.dart';
import 'clone_follow.dart';
import 'desk_sync.dart';
import 'machine_profile.dart';
import 'phone_desk.dart';
import '../daemons/daemon_habits.dart';
import '../daemons/individual_art.dart';
import '../daemons/zoo_client.dart';
import 'swarm.dart';
import '../terminal/terminal_binary.dart';
import '../ws/ws_conn.dart';
import '../ws/ws_pool.dart';
import 'pending_question.dart';
import 'search_when.dart';
import 'sent_messages.dart';
import 'session_content_search.dart';
import 'waiting_messages_store.dart';
import '../usage/remote_usage.dart';
import '../usage/usage_accounts.dart';
import '../usage/usage_controller.dart';
import '../phone/phone_name_store.dart';
import '../phone/phone_status.dart' show PhoneActivity, phoneActivityOf;
import '../phone/agent_voices.dart';
import '../phone/voice_input_controller.dart';
import '../phone/voice_stream.dart';
import '../viewer/device_log.dart';
import '../viewer/device_history.dart';
import '../viewer/device_log_sync.dart';

enum AppStatus { bootstrapping, unauthenticated, authenticated }

enum AgentLoadStatus { idle, needsLink, loading, loaded, error }

/// Result of [AppNotifier.restartAgent]. [error] null means the RPC succeeded; [resumed] then says
/// whether the daemon reattached the agent's prior session or fell back to a fresh one (e.g. the
/// engine's resume flag wasn't recognized) — worth telling the user about, since it's not a failure
/// but the conversation may not have continued the way "Restart" implies.
///
/// A non-null [error] is a sentence to show as it is, and not always a failure: a restart whose
/// reply never came says it could not be confirmed (see `AppNotifier._restartUnconfirmed`).
class RestartAgentResult {
  final String? error;
  final bool resumed;

  const RestartAgentResult({this.error, this.resumed = true});
}

/// What became of a Change agent ([AppNotifier.changeAgent]).
///
/// [error] is a sentence to show as it is; with it the old agent is either still running or saved
/// and stopped, and choosing the same agent again carries the same switch on (it never starts a
/// second harness). Without it [agentId] is the harness to open now, and [notice], when set, is the
/// desktop's line for a switch that carried no history.
class AgentChangeResult {
  final String? error;
  final String? agentId;
  final String? notice;

  const AgentChangeResult({this.error, this.agentId, this.notice});
}

/// What became of a Delete Harness ([AppNotifier.purgeAgent]) — the desktop's `PurgeOutcome`.
///
/// `error` is a sentence to show as it is, and then `kept` is empty. Without it the harness is
/// deleted, and `kept` holds the machine's sentences for what it kept instead of erasing.
typedef PurgeOutcome = ({String? error, List<String> kept});

/// The machine's `kept[].reason` sentences, at most three: anything else in the reply (not a list,
/// an entry with no reason) is no reason, so the phone never shows a raw map.
List<String> _keptReasons(Object? kept) => [
  if (kept is List)
    for (final entry in kept)
      if (entry case {'reason': final String reason} when reason.isNotEmpty)
        reason,
].take(3).toList();

/// What became of a Fork ([AppNotifier.forkAgent]) — the desktop's `ForkAgentResult`.
///
/// [error] is a sentence to show as it is. Without it [agentId] is the fork to open now, and
/// [level] says what it got: `native` (the engine's own fork, the whole context) or `handoff` (a
/// first message composed from what the machine remembers of the source, for an engine that cannot
/// fork). [notice], when set, is a line to say once it is open.
class ForkAgentResult {
  final String? error;
  final String level;
  final String? agentId;
  final String? notice;

  const ForkAgentResult({
    this.error,
    this.level = 'native',
    this.agentId,
    this.notice,
  });
}

/// The Fork form's draft and its one deliberate fork — the desktop's `AgentForkAttempt`.
///
/// ⚠️ **Kept while the form is closed, receipt and all.** A fork starts a process, and its reply can
/// be lost: then the attempt is locked on its choices until Check status asks `agent_create_status`
/// about the SAME `creationId`, or the person explicitly starts another
/// ([AppNotifier.discardForkAttempt]). Reopening the form while it is on its way joins it.
class AgentForkAttempt {
  AgentForkAttempt._(
    this._machine,
    this.source,
    this._authRevision, {
    this.name = '',
    this.prompt = '',
  });

  /// The machine as it was when the form opened: a fork belongs to that connection.
  final MachineState? _machine;

  /// The agent as it was when the form opened. A fork is sent only while the machine still lists
  /// this one — same id, same conversation.
  final Agent? source;
  final int _authRevision;

  /// What the form holds: the fork's name and its first task.
  String name, prompt;
  String? _id;
  bool _awaitingConfirmation = false;
  Future<ForkAgentResult>? _inFlight;

  /// The last answer, so the form opened again says what the last one ended on.
  ForkAgentResult? result;

  /// The fork was sent and its outcome is not known: Check status, not Fork.
  bool get awaitingConfirmation => _awaitingConfirmation;
  bool get busy => _inFlight != null;

  /// The form's choices are held — while it is on its way, and while its outcome is unknown.
  bool get locked => busy || awaitingConfirmation;
  Future<ForkAgentResult>? get pending => _inFlight;
}

/// One deliberate creation, retained by the form if its reply is lost. Reusing
/// it checks the original request; opening New agent starts a fresh intent.
/// The id a lifecycle request is checked by when its reply is lost — see `agent_create_status`.
String _newReceiptId() {
  final random = Random.secure();
  return List.generate(
    16,
    (_) => random.nextInt(256),
  ).map((byte) => byte.toRadixString(16).padLeft(2, '0')).join();
}

class AgentCreationAttempt {
  AgentCreationAttempt() : _id = _newReceiptId();

  final String _id;
  String? _machineId, _targetId;

  /// The desk tab the agent joins once started, picked before it was asked for — see
  /// [PhoneDesk.adopt]. Null joins the tab the phone is in.
  String? _deskTabId;

  /// The agent opens a desk tab of its own once started — the `+` at the end of Find's tab chips.
  /// See [PhoneDesk.adopt].
  bool _newDeskTab = false;

  /// Change agent's new harness, which takes the place of one the tab already
  /// holds: a full tab never refuses it before it is made, as the old one has
  /// been stopped by then ([PhoneDesk.refusalForNewAgent]).
  bool _replacesAHarness = false;
  Map<String, dynamic>? _choices;
  Future<String?>? _inFlight;
  bool _awaitingConfirmation = false, _finished = false;

  /// The Codex account's folder came off an agent the machine already runs in it (Clone), so the
  /// machine is known to take one — the desktop's `_codexHomeTrusted`. The New form, which offers
  /// accounts only from the machine's own engine list, leaves it false.
  bool _codexHomeTrusted = false;

  /// Nobody picked an account for it, so it starts on the one in use on its computer.
  bool _onAccountInUse = false;

  /// Nothing started, as that account can't be told or its folder is gone.
  bool get heldByAccount => _heldByAccount;
  bool _heldByAccount = false;

  /// What the machine holds the request on — "Installing Kilo. The harness starts once it is
  /// installed." — from a `pending` answer that names one. Null when it holds nothing: then it is
  /// already starting the harness, and there is nothing left to cancel.
  String? _holdReason;
  bool _cancelling = false;
  String? _outcome;
  String? _agentId;

  bool get awaitingConfirmation => _awaitingConfirmation;

  /// The machine holds this request before starting anything (an engine it is installing), so it
  /// can still be called off — the desktop's `canCancelPending`, behind the form's Cancel request.
  bool get canCancelPending => _awaitingConfirmation && _holdReason != null;

  /// A cancel is on its way to the machine.
  bool get cancelling => _cancelling;

  /// The agent this attempt started, once the machine has confirmed it.
  ///
  /// The form that asked for an agent is the one screen that knows it was just
  /// asked for, so it is the one that can open it. Without this the id is known
  /// only inside the notifier, and the new agent has to be found again in the
  /// list — a step nobody wants after naming a folder and an engine.
  String? get agentId => _agentId;

  /// Why the started agent joined no tab — the tab it was for filled up while
  /// it was being made ([PhoneDesk.tabFullText]; a tab full before is refused
  /// first, [PhoneDesk.refusalForNewAgent]). The agent exists; the form says
  /// this as it opens it.
  String? get deskRefusal => _deskRefusal;
  String? _deskRefusal;

  String? _complete(String? error) {
    _finished = true;
    _awaitingConfirmation = false;
    _holdReason = null;
    return _outcome = error;
  }
}

/// One Change agent: the harness it moves off, the engine it moves to, and what it has done so far
/// — the desktop's `_AgentChange`.
///
/// ⚠️ **Kept across a retry, receipt and all.** The switch is several round trips (convert the
/// conversation, save and stop the old agent, resume the copy, delete the old one), and any of them
/// can lose its reply. Choosing the same agent again carries THIS switch on: the same [creation]
/// asks `agent_create_status` about the harness it may already have started instead of starting a
/// second, and the same converted session is resumed. See [AppNotifier.changeAgent] for when it is
/// let go.
class _AgentChange {
  _AgentChange(this.source, this.engine, this.revision);

  /// The harness as it was when the switch was chosen. Every step checks the machine still lists
  /// this one — same registration, same conversation — before acting on it.
  final Agent source;
  final String engine;

  /// The account session the switch belongs to; signing out ends it.
  final int revision;

  /// The new harness's creation receipt.
  final AgentCreationAttempt creation = AgentCreationAttempt()
    .._replacesAHarness = true;
  Future<AgentChangeResult>? pending;

  /// The conversation as the new engine's own session, written by the machine
  /// (`agent_session_migrate`) before the old agent is stopped. A retry resumes this one rather than
  /// converting again.
  String? migratedSessionId;

  /// The old agent is being, or has been, saved and stopped: the switch must be finished, never
  /// dropped, or the person is left with neither agent.
  bool preservingViews = false;

  /// The machine said the old agent is saved and stopped. A retry starts the new one without
  /// closing again: this phone's list can still show the old one running until the machine's
  /// update arrives, and a second Stop of it is not this switch's to send.
  bool closed = false;

  /// The new agent's launch failed: another engine may be chosen.
  bool launchFailed = false;
}

/// What one line to a machine told of who works there, from the moment it came up or was lost, or the
/// machine went off. A list writes to the one it was asked on, so an old line's says nothing of the next.
class _LineWork {
  _LineWork([Iterable<String> marked = const []]) : before = {...marked};

  /// The agents marked at work before it, of whom it has yet to tell. Nobody says so if their turn
  /// ended meanwhile, so the marks stand until its asking for the agents ends.
  final Set<String> before;

  /// Its asking for the agents ended ([AppNotifier.workKnown]).
  bool known = false;

  /// The agents whose turn's end it told before its first list, which may be older than that word;
  /// null once that list came.
  Set<String>? turnsHeard = {};

  /// The agents its first list said `unknown` of, until a turn's end is told: a question of theirs is asked in a turn.
  final Set<String> unknown = {};

  /// It told that [agentId]'s turn is over.
  void turnOver(String agentId) {
    turnsHeard?.add(agentId);
    unknown.remove(agentId);
  }
}

/// A line that is not proved ([AppNotifier.lineProved]). A new one each time the app leaves: an
/// answer proves the line only while the one its question was asked under stands.
class _Unproved {
  _Unproved(this.since);

  /// When the line lost its proof, kept as the app leaves again before it is proved.
  final DateTime since;
}

class MachineState {
  Machine machine;
  ConnectionStatus connectionStatus = ConnectionStatus.disconnected;

  /// Null while the line is proved.
  _Unproved? _unproved;

  /// Known from the start where no line ever comes up: the sample's computers.
  _LineWork _work = _LineWork()..known = true;

  // Set when this phone and the machine do not trust each other's key: its page says why and what to
  // do ([linkAsk]).
  bool needsLink = false;

  /// When this machine was first refused while the account's device key log named no key for it:
  /// a computer that signed in a moment ago and has not put its key in yet, not one to pair by
  /// hand. Null otherwise ([AppNotifier] `_awaitMachineKey`).
  DateTime? keyAwaitedSince;

  /// What its page says while it [needsLink]; null where nothing is known.
  LinkAsk? linkAsk;

  /// Its row on the account's list while that holds it back ([DeviceLogRow.waits]): who took its last
  /// key out is told from it.
  DeviceLogRow? waitingRow;

  /// It was taken out of the account while this phone was linked to it: its agents are gone from here.
  bool takenOut = false;

  /// Its key was removed from here, and its record is still to go ([AppNotifier.deleteMachine]).
  bool removedHere = false;

  /// How long a machine with no key in the log is shown as connecting before its page says why it can't be opened.
  static const keyAwaitLimit = Duration(minutes: 3);

  /// Refused only because its key is not in the log yet, and not for long: the screen says it is
  /// connecting, never "locked" (owner, 2026-11-03: Intern 3, set up from this very phone, sat on
  /// Unlock with a QR and a password it never needed, while its slow Wi-Fi kept its key out).
  bool get awaitingKey => needsLink && linkAsk == null && _keyMayCome;

  /// The log is still read for its key: one taken out can come back with a new one.
  bool get _keyMayCome =>
      keyAwaitedSince != null &&
      DateTime.now().difference(keyAwaitedSince!) < keyAwaitLimit;

  List<Agent> agents = [];

  /// True while [agents] came from the last run's cache rather than from this
  /// machine ([MachineCache], `_warmStartMachines`).
  ///
  /// ⚠️ **What it marks is a list that may name an agent that no longer
  /// exists** — one deleted from another device since this phone last looked.
  /// The names are good enough to draw a terminal around immediately, which is
  /// the whole point; what they cannot do is be trusted as the final word, so
  /// the terminal an agent from here opens says so if the machine disowns it.
  ///
  /// Cleared by `_replaceAgents`, i.e. by the first real `agents_list` — from
  /// that moment the list is the machine's own and nothing is provisional.
  bool agentsFromCache = false;

  /// When this machine last answered `agents_list` over the socket it is on now — null before the
  /// first answer, and again once that socket drops, since the pushes that keep a list current
  /// went nowhere while it was down. What Find asks before asking again (`_listStillCurrent`), and
  /// what a count of commands still running stands on (`phoneActivityOf`).
  DateTime? agentsListedAt;

  /// When it came back; null once its list of agents was read since ([AppNotifier._lookForSentMessages]).
  DateTime? _backAt;

  AgentLoadStatus agentLoadStatus = AgentLoadStatus.idle;
  bool agentsRefreshing = false;
  String? agentsLoadError;
  Future<void>? agentsLoadInFlight;
  Future<void>? terminalCapabilityLoadInFlight;
  String? activeAgentId;
  bool terminalCapabilityLoaded = false;
  bool terminalCapabilityAvailable = false;
  String? terminalCapabilityError;

  /// The negotiation got no answer — a timeout, a dropped socket — rather than the machine saying
  /// no. That is not a fact about the machine, so the next sync that does get an answer asks again
  /// (see `_syncAgentsIfChanged`); a refusal or `available: false` is an answer, and stands.
  bool terminalCapabilityUnanswered = false;
  // Whether this machine's CLI daemon understands `terminal_paste` (a clipboard paste delivered as
  // one atomic tmux paste-buffer, not chunked like ordinary keystrokes — see TerminalSession.pasteText).
  // False for any CLI published before this existed; the panel falls back to the old chunked path.
  bool terminalPasteRawAvailable = false;
  // Whether this machine's CLI daemon understands TerminalBinaryKind.imagePaste (a native clipboard
  // IMAGE paste — see TerminalSession.pasteImage). False for any CLI published before this existed;
  // the phone then says the machine is too old to receive images (phone/terminal_paste.dart) and
  // never forwards a bare Ctrl+V, which would paste the far machine's clipboard, not the phone's.
  bool terminalImagePasteAvailable = false;
  // Whether this machine's CLI daemon understands TerminalBinaryKind.pasteFile (a dropped non-image
  // file, written to disk on that machine and pasted as a path — see TerminalSession.pasteFile).
  // Only consulted for a REMOTE pane; a local one pastes its own path directly and never needs this.
  bool terminalPasteFileAvailable = false;
  bool mediaPreviewAvailable = false;
  // Whether this machine's CLI says what became of a message sent with a `messageId`
  // (`message_outcome`). False: it takes no id, and the app shows nothing of what became of it.
  bool messageOutcomeAvailable = false;
  // Whether this machine's CLI understands `projectSource` on agent_create — a folder it makes or
  // clones for itself, rather than one the client names with `cwd`.
  //
  // ⚠️ False is not "the feature is off", it is "this machine would MISREPORT the failure". An
  // older CLI ignores the keys, finds no `cwd`, and refuses with INVALID_CWD — which used to reach
  // the person as "the project folder is unavailable, choose another folder", advice about a folder
  // they never chose. `AppNotifier._creationFailureMessage` now names the update, but nothing should
  // be offered that can only fail.
  bool projectFolderAvailable = false;
  // Whether this machine's CLI honours `takeover: false` on `terminal_open` — open only a terminal
  // no other app is driving, refused with CONTROL_LEASE_HELD otherwise. See
  // [TerminalSession.takeover].
  //
  // ⚠️ False is not "opens are polite anyway", it is the opposite: an older CLI ignores the key and
  // takes the terminal over like any other open. So nothing may be opened AHEAD of a person on a
  // machine that does not say this — see [AppNotifier.warmAgentPane].
  bool terminalNoTakeoverAvailable = false;
  // Whether this machine's CLI says a chat may only watch its terminal (`watchingChat`, #6210): it takes a message, an
  // answer and a cancel from a stream that watches. Without it a chat takes the terminal, as before. See
  // [AppNotifier.watchingChat].
  bool watchingChatAvailable = false;
  // Whether this machine's CLI reads the app's marks on what it puts in an agent's box itself (#6217) — see
  // [TerminalSession.marksPutsAvailable]. False: nothing is marked, and no message says `marksPuts`.
  bool marksPutsAvailable = false;
  // Which engines this machine actually has, as this machine answered it. Kept
  // on MachineState rather than globally because that is the whole point: two
  // machines on one account hold different engines, and the Docker rig holds
  // exactly one. See `engines_probe` in the CLI (cli/src/services/engineProbe.ts).
  final MachineEngines engines = MachineEngines();
  // Adapter/manager presence for this machine, from `node_status` pushes —
  // distinct from `connectionStatus`, which only reflects OUR websocket to
  // the backend. null = not seen yet (initial connect).
  bool? nodeOnline;
  // The agent the user selected while the Harness adapter was offline. Keep
  // this separate from activeAgentId so the UI can show a join guide without
  // opening a terminal stream against an unavailable node.
  String? pendingOfflineAgentId;
  final Set<String> processingAgentIds = {};

  /// Whether [agentId] is marked at work by a line that is gone, and nothing told of it since.
  bool worksFromBefore(String agentId) =>
      processingAgentIds.contains(agentId) && _work.before.contains(agentId);

  /// Agents whose last turn ended in an error, until their next turn: the Desktop's `failedTurnAgents`.
  final Set<String> failedTurnAgents = {};

  /// Live turn starts and ends read, counted, and the count at each agent's last: a list asked before an agent's is
  /// older than it on whether that agent's last turn failed (#6170). One entry per agent the list holds.
  int _turnsRead = 0;
  final Map<String, int> _turnReadAt = {};

  void _turnRead(String agentId) => _turnReadAt[agentId] = ++_turnsRead;

  /// When this app last SAW each agent's conversation move — a turn starting,
  /// beating or ending on this socket — by agentId.
  ///
  /// Newer than [Agent.updatedAt] whenever the machine has not re-sent that
  /// agent since, which is the normal case: the daemon pushes an agent when the
  /// agent changes, not on every turn. Without this, an agent somebody had just
  /// talked to kept the age of its last list fetch and sank below idle ones the
  /// moment its turn ended.
  final Map<String, DateTime> agentActivityAt = {};

  /// Agents on this machine that have stopped to ask something, by agentId.
  /// At most one per agent: a pane shows one dialog at a time, and the daemon
  /// re-announces the same open question rather than queueing a second.
  final Map<String, PendingQuestion> blockedAgents = {};

  /// Whether [agent] is stopped at its account's usage limit, and its person has still to say what to do.
  bool asksAtLimit(Agent agent) =>
      machine.isOwn &&
      AccountEngine.of(agent.engine) != null &&
      (agent.accountState?.asks ?? false) &&
      limitsOver[agent.id] != agent.accountState;

  /// What agents still say of a limit that an answer found to be over, until they say something else.
  final Map<String, AgentAccountState> limitsOver = {};

  /// Whether [agent] waits for the person: for an answer, or at a limit.
  bool waitsForPerson(Agent agent) =>
      blockedAgents.containsKey(agent.id) || asksAtLimit(agent);
  final Map<String, String> sessionAgentIds = {};
  // Turn events can arrive while the initial agents_list RPC is still in
  // flight. Retain session correlation until that snapshot binds the row.
  final Set<String> pendingProcessingSessions = {};

  MachineState(this.machine);

  bool get isRemote => machine.authMode == MachineAuthMode.remote;

  Agent? get activeAgent {
    for (final agent in agents) {
      if (agent.id == activeAgentId) return agent;
    }
    return null;
  }
}

/// What every `agents_list` asks for.
///
/// ⚠️ **`includeStopped` is not optional polish — without it the fleet is
/// silently incomplete.** The daemon answers a plain `agents_list` with
/// `registry.advertised()`, which is live agents only, and adds saved-but-
/// stopped work only when asked (`cli/src/backendSocket.ts`, `agents_list`).
/// This app did not ask, so a machine with nine stopped harnesses reported
/// none of them and the phone showed a different fleet than the desktop on the
/// same account — for the search, the Agents tab and every count drawn off them.
///
/// The daemon ignores the flag for the hardware dial (`sessionRole == 'device'`);
/// this app pairs as `'web'`, so it is honoured here.
const kAgentsListPayload = {'includeStopped': true};

/// Who asked for a terminal to be opened.
///
/// A terminal has ONE controller and an ordinary `terminal_open` wins it, so
/// every attach has to say whether a person on THIS phone asked for it.
/// [person] is somebody arriving on the agent (opening the app, a relaunch's
/// restore, a swipe): it takes the terminal from whoever holds it but a guest
/// of a write-shared harness (#5035). [takeControl] is a person's own gesture
/// on the page (a tap, a scroll, a send): it takes the terminal from anyone, a
/// guest included. [automatic] never takes it — it opens as a watcher where
/// the daemon supports that (`noTakeover`), and does not open at all where it
/// does not. The dial turning, a reconnect, a desk another screen wrote, a
/// push: all automatic.
enum AttachIntent { person, automatic, takeControl }

class AppNotifier extends ChangeNotifier {
  final AuthSession session;
  AppConfig config;
  late ApiClient api;
  late final ProductMeasurement productMeasurement;

  /// The phone's onboarding steps after sign-in, counted through [productMeasurement]. A wait for a
  /// computer is remembered in the app's own store, for the launch that finds the computer.
  late final onboardingMeasurement = OnboardingMeasurement(
    productMeasurement,
    storage: _paneLayout?.storage,
  );
  final _measurementConnections = <String, void Function(ProductOutcome)>{};

  /// Each machine's dials, the person's (`connect_user`) apart from the app's own (`connect_auto`).
  late final productConnections = ProductConnections(productMeasurement);

  /// A stopped harness resumed from here, until it works again (`resume_recovery`).
  late final productResumes = ProductResumes(productMeasurement);

  /// This launch, to its first computer (`app_start`). The app's alone: none in a test or the sample.
  LaunchMeasurement? launchMeasurement;

  /// Says whether this device is signed in, and signs it out: [ViewerServices.login], the app's own
  /// session. The name is the desktop's, where the harness CLI holds the session instead.
  late final SignInClient cliLogin;

  /// This phone's links to machines — the app itself, through [ViewerServices.links].
  late final PeerLinkClient peerLinks;

  /// This app's stand-ins for the harness CLI (`lib/viewer/`). It is always a viewer: no CLI runs
  /// beside it, on a phone or anywhere else this package is built.
  final ViewerServices viewer;
  final ConfigStore? _store;

  final Duration turnActivityTimeout;
  @visibleForTesting
  final WsConn Function(String machineId)? connectionForTest;

  /// Stands in for [_dialShared] in a test: the connections another account's harness rides on.
  final SharedWindowDial? _sharedWindowDialForTest;
  final Map<String, Timer> _turnActivityWatchdogs = {};

  /// What each agent was last asked and answered, as search matches it — the
  /// desktop's own store (see `session_preview.dart`), fed by every turn event
  /// this socket carries, so a reply is findable the moment it lands, and by an
  /// `agent_recent` read ONLY where a screen asks for one (`agents_list_page.dart`).
  ///
  /// ⚠️ **No reads in the background, on purpose (owner, 2026-10-01).** It used
  /// to be read for every agent whenever an agent list arrived (32 a machine, again
  /// after every reconnect), for every agent a push updated, and for every row
  /// Find drew — a hundred-odd reads at launch on one machine, and several hundred
  /// on eight, all on the same relay socket as the terminal somebody was waiting
  /// for. A launch measured with them showed that socket going silent for 4–7s
  /// with the terminal's open queued behind them. What they fed is gone (the recap
  /// under Find's rows) or answered by the machines themselves (`session_search`
  /// finds what a session said), so the reads went and the store stayed.
  ///
  /// Read again after [freshFor] at the soonest, not the desktop's minute: a
  /// phone pays for the bytes, and the live events already keep a connected
  /// machine's agents current.
  late final sessionPreviews = SessionPreviewStore(
    canFetch: _canFetchPreview,
    freshFor: const Duration(minutes: 5),
    maxInFlight: 4,
    fetchRecent: (key) => _conn(key.machineId).request(
      'agent_recent',
      payload: {'agentId': key.agentId, 'n': 3},
      timeout: const Duration(seconds: 6),
    ),
  );

  /// The agents open as chat (`chat/chat_view.dart`): each one's history, read
  /// a page at a time with `session_get` only when a chat is opened, and the
  /// same live events [sessionPreviews] hears.
  late final ChatConversations chatConversations = ChatConversations(
    // A turn its chat heard begin goes on to its end, though nothing proves it meanwhile: a long quiet tool, a question.
    isWorking: (machineId, agentId, heard) =>
        heard || agentIsProcessing(machineId, agentId),
    isBackground: _turnWaitsForCommands,
    isKnown: workKnown,
    delivered: (machineId, agentId, ids) =>
        _canAskWhose(machineId) ? deliveredIn(machineId, agentId, ids) : null,
    whoseSaid: (machineId) =>
        !_whoseUnsaid.contains(machineId) && !_whoseCant.contains(machineId),
    lookFirst: (machineId, agentId, {required anew}) =>
        sentMessages.lookFirst(machineId, agentId, anew: anew),
    missed: (machineId, agentId) => sentMessages.missed(machineId, agentId),
    reader: (machineId, sessionId) => (before) async {
      final reply = await _conn(machineId).request(
        'session_get',
        payload: {
          'sessionId': sessionId,
          'limit': ChatConversation.pageSize,
          'before': ?before,
        },
        timeout: const Duration(seconds: 15),
      );
      final events = reply['events'];
      if (reply['error'] != null || events is! List) {
        throw StateError('session_get: ${reply['error'] ?? 'no events'}');
      }
      return (
        events: events
            .whereType<Map>()
            .map((e) => e.cast<String, dynamic>())
            .toList(),
        hasMore: reply['hasMore'] == true,
        oldestCursor: reply['oldestCursor'] as String?,
      );
    },
  );

  /// What became of each message sent from this phone, and the text that came back (#6057).
  late final sentMessages = SentMessages(
    answers: (machineId) =>
        stateOf(machineId)?.messageOutcomeAvailable ?? false,
    asking: (machineId, agentId) => questionFor(machineId, agentId) != null,
    atWork: chatConversations.showsWork,
    session: _sessionOf,
    readEnd: _readConversationEnd,
    lineRead: (machineId, agentId) => chatConversations.readAgain(
      machineId,
      agentId,
      _sessionOf(machineId, agentId),
    ),
    screen: _agentScreen,
    store: _waitingMessages,
    now: () => syncClock(),
  );

  /// The messages that waited as the app closed, still being read from the phone's disk; null once they are.
  Future<void>? _sentRestoring;

  void _restoreSentMessages() {
    late final Future<void> restoring;
    restoring = sentMessages.restore().whenComplete(() {
      if (identical(_sentRestoring, restoring)) _sentRestoring = null;
    });
    _sentRestoring = restoring;
  }

  /// Runs [then] once [_sentRestoring] is over, for the same sign-in: at once, but as the app opens.
  void _onceSentRestored(void Function() then) {
    final restoring = _sentRestoring;
    if (restoring == null) return then();
    final revision = _authRevision;
    unawaited(
      restoring.then((_) {
        if (_authWorkCurrent(revision)) then();
      }),
    );
  }

  /// [SentMessages.readEnd]. A conversation in which nobody asked anything yet is read, and empty.
  Future<ConversationEnd?> _readConversationEnd(
    String machineId,
    String agentId,
    DateTime since,
    Set<String> sessions,
  ) async {
    final machine = stateOf(machineId);
    final agent = machine == null ? null : _knownAgent(machine, agentId);
    if (agent == null) return null;
    final ConversationEnd asked = [];
    // The newest first, and its lines last.
    for (final sessionId in {?agent.sessionId, ...sessions.toList().reversed}) {
      try {
        final end = await conversationBackTo(
          since,
          syncClock,
          (beforeTurn) => _conn(machineId).request(
            'session_tail',
            // As much as it gives: fewer pages to read.
            payload: {
              'sessionId': sessionId,
              'maxChars': 64000,
              'beforeTurn': ?beforeTurn,
            },
            timeout: const Duration(seconds: 4),
          ),
        );
        if (end == null) return null;
        asked.insertAll(0, end);
      } on WsRequestFailure catch (error) {
        if (error.code != 'NOT_INDEXED') rethrow;
      }
    }
    return asked;
  }

  /// Which finished turns and questions mark their agent (`notify/`).
  final AgentAnnouncer agentNotices;

  SessionPreviewKey previewKey(String machineId, Agent agent) =>
      (machineId: machineId, agentId: agent.id, sessionId: agent.sessionId);

  /// Asks only a machine this app is already connected to, and never dials one:
  /// warming search must not be what wakes a relay socket.
  bool _canFetchPreview(SessionPreviewKey key) {
    if (_disposed || (_pool == null && connectionForTest == null)) return false;
    final machine = machineStates[key.machineId];
    return machine != null &&
        machine.nodeOnline != false &&
        !machine.needsLink &&
        machine.connectionStatus == ConnectionStatus.connected &&
        machine.agents.any(
          (agent) =>
              agent.id == key.agentId && agent.sessionId == key.sessionId,
        );
  }

  /// Has the next warm re-read [agent]'s content when its machine says the
  /// conversation moved since [before] — a turn this phone may have slept
  /// through. Compared on the machine's own clock, so a phone whose clock
  /// disagrees cannot make every refresh look like news.
  void _staleIfMoved(MachineState machine, Agent? before, Agent agent) {
    final moved = agent.updatedAt;
    if (before == null || moved == null) return;
    final was = before.updatedAt;
    if (was != null && !moved.isAfter(was)) return;
    sessionPreviews.markStale(previewKey(machine.machine.machineId, agent));
  }

  final Map<String, Timer> _offlineRetryTimers = {};
  // Safety-net reconciliation for a connected machine's agent list, on top of the push events
  // (agent_synced/agent_created/agent_renamed/agent_deleted) that normally keep it live — catches the
  // rare case a push event was dropped. Runs silently: see _syncAgentsIfChanged.
  final Map<String, Timer> _agentSyncTimers = {};
  final Set<String> _offlinePollsInFlight = {};
  final Set<String> _offlineRecoveryInFlight = {};
  bool _disposed = false;

  // Account and inventory replies belong to the session that requested them.
  // Signing out invalidates them before asynchronous connection cleanup.
  int _authRevision = 0;

  /// Another sign-in, another number: what was begun under one is not finished under the next.
  int get accountGeneration => _authRevision;

  Future<void>? _profileInFlight;

  bool _authWorkCurrent(int revision) =>
      !_disposed && revision == _authRevision;

  int _invalidateAuthWork() {
    _profileInFlight = null;
    _profileAgain?.cancel();
    _profileFailures = 0;
    _retryInFlight = null;
    machinesLoading = false;
    _registeringDevice = false;
    _deviceRegisteredAt = null;
    _awaitingVouched.clear();
    _vouchedRedials.clear();
    _linkRetries.keys.forEach(_endLinkRetry);
    // The shares are the account's: the client's answer, and a read of it still in flight, go too.
    api.resetAccountCache();
    _sharesAnswer = const [];
    _sharedMachines = const [];
    _sharedStates.clear();
    _sharesFailing = false;
    _forgetSharesChangeMinutes();
    // And every window carrying one: its connection is this account's.
    unawaited(_sharedAgents.closeAll());
    // What was said goes with the session that ends, or with the one a sign-in replaces.
    agentVoices.clear();
    VoiceInputController.forgetKeptTakes();
    return ++_authRevision;
  }

  WsPool? _pool;
  late String _autonomousEnv;
  String? _lastError;
  // Retrying re-runs `refreshMachines()` — a real fix for "could not load
  // machines" or a daemon hiccup, but a no-op for a failure that already
  // finished (an agent's launch), where the only honest control is to
  // dismiss it.
  bool _lastErrorRetryable = true;
  // Shown on the pre-navigation `bootstrapping` screen while [_finishBootstrapSignedIn] restores the
  // local state — null the rest of the time, including once [status] flips to `authenticated`.
  String? _bootStatusMessage;

  AppStatus status = AppStatus.bootstrapping;
  CurrentUserProfile? currentUser;
  List<Machine> machines = [];
  final Map<String, MachineState> machineStates = {};

  /// Other accounts' machines holding harnesses shared with this one, as `/api/harness-shares`
  /// names them (#5592). Beside [machines], never in it: no computer list (Settings ▸ Computers,
  /// Profile, New's chooser) and no disk store ([MachineCache]) holds another account's machine.
  /// In memory only, and gone at sign-out. Their agents reach Find and Home ([listedMachines]).
  List<Machine> get sharedMachines => _sharedMachines;
  List<Machine> _sharedMachines = const [];

  /// Each of [sharedMachines]' states, built from its grants ([_applySharedMachines]) and never
  /// dialled ([_conn]). [stateOf] answers from here; [machineStates] never holds one.
  final Map<String, MachineState> _sharedStates = {};

  /// The last shares answer read for this sign-in, the account's own machines not yet taken out.
  List<Machine> _sharesAnswer = const [];

  /// The sign-in whose first shares read has ended, answered or failed.
  int? _sharesSettledFor;

  /// The sign-in whose own machine list has landed: a shared row is told apart from the account's
  /// own machines only against it, so none of them is ever taken for another account's.
  int? _ownListedFor;

  /// The shares' last read failed: the next failure in a row goes unlogged.
  bool _sharesFailing = false;

  /// The account's machines, then the shared ones: what Find and Home list agents from.
  List<Machine> get listedMachines =>
      _sharedMachines.isEmpty ? machines : [...machines, ..._sharedMachines];

  /// Whether [machineId] is another account's machine.
  bool isSharedMachine(String machineId) =>
      _sharedStates.containsKey(machineId);

  /// The first shares read of this sign-in has ended, answered or failed: until then a shared tab
  /// on the desk is empty because its machine is still on its way, not because its owner is away.
  bool get sharesSettled => _sharesSettledFor == _authRevision;

  /// Whether [pane]'s machine is still on its way, rather than gone or away: not known yet, while
  /// this sign-in's first machine list or its first shares read has not ended. Another account's
  /// machine is known only once both are in ([_applySharedMachines]), and nothing of it is kept on
  /// disk, so after a cold start a shared tab is empty until then (#5592, Decision 3). Either read
  /// failing ends the wait: the pane then reads as one that cannot be reached (Decision 6).
  bool deskPaneComing(DeskPaneRef pane) =>
      stateOf(pane.machineId) == null &&
      (_machinesFetchedFor != _authRevision || !sharesSettled);

  final Set<String> expandedMachines = {};
  String? selectedMachineId;

  // ── the desk: the account's tabs, the same on every computer ─────────────
  //
  // `phone_desk.dart` holds the whole of it, including why a phone follows the
  // desk instead of projecting itself onto it the way a window does. Everything
  // here is a hand-off: the closures read `api` LAZILY, because signing in
  // replaces that client and a tear-off taken now would go on talking to the
  // old one.
  late final PhoneDesk _desk = PhoneDesk(
    read: () => api.desk(),
    write: (ops) => api.deskOps(ops),
    onChanged: notifyListeners,
    // Read when it fires, not now: the shell that says so comes up later.
    onRefused: () => onDeskWriteRefused?.call(),
    // Every move of the pick is kept for the next launch, All included (which
    // deletes the key) — sign-out's among them.
    onPicked: (tabId) => lastOpenedAgent.rememberTab(tabId),
    shows: (tabId) => profileDeskTabs.any((tab) => tab.id == tabId),
  );

  /// Set by the phone shell: a tab change the desk refused for good was
  /// dropped, and the tabs show the desk's state again.
  VoidCallback? onDeskWriteRefused;

  // ── the zoo: the account's daemons and eggs ──────────────────────────────
  //
  // `daemons/zoo_client.dart` holds it. Its own document, like the desk and
  // separate from it: read on sign-in, on `zoo_changed`, and when the app comes
  // back to the front. The closures read `api` lazily for the desk's reason.
  late final ZooClient zoo = ZooClient(
    read: () => api.zoo(),
    write: (ops) => api.zooOps(ops),
  );

  /// Individuals' own plates, drawn by harnessd on one of the account's
  /// computers and asked for over the sealed `pair_plate_get` frame
  /// (`daemons/individual_art.dart`). Until one arrives, and where none can
  /// be asked, the species plate is shown in the individual's colours.
  late final IndividualArt individualArt = IndividualArt(
    request: requestIndividualPlate,
  );

  /// Ask the account's connected computers for an
  /// individual's plates (`pair_plate_get { uid, id, seed, size, version,
  /// mood }` → `pair_plate { ..., frames, frameMs }`). The first that answers
  /// wins; a computer whose harnessd predates individual art says
  /// `UNSUPPORTED` or stays silent (a sealed frame it cannot open), which is a
  /// timeout and the next one. A first render can take tens of seconds;
  /// the recoloured species plate remains visible while it draws.
  Future<Map<String, dynamic>?> requestIndividualPlate(
    Map<String, dynamic> payload,
  ) async {
    if (_disposed || (_pool == null && connectionForTest == null)) return null;
    final machines = [
      for (final machine in machineStates.values)
        if (machine.connectionStatus == ConnectionStatus.connected &&
            !machine.needsLink &&
            machine.nodeOnline != false)
          machine,
    ];
    for (final machine in machines) {
      try {
        final answer = await _conn(machine.machine.machineId).request(
          'pair_plate_get',
          payload: payload,
          timeout: const Duration(minutes: 2),
        );
        if (answer['error'] == null && answer['frames'] is List) return answer;
      } catch (_) {
        // Too old, asleep, or not there: the next one.
      }
    }
    return null;
  }

  /// The first egg's habits this phone can see for itself — see
  /// `daemons/daemon_habits.dart` for which, and why the rest are left to the
  /// computers. The days it was used are kept where the layout is: nowhere in
  /// a test.
  late final PhoneHabits daemonHabits = PhoneHabits(
    zoo,
    storage: _paneLayout?.storage,
  );

  /// The account's tabs, in the desk's order. Empty where the desk has nothing
  /// or has not answered — the phone then swipes the whole account, as it did
  /// before the desk existed.
  List<DeskTab> get deskTabs => _desk.tabs;

  /// The tabs this phone SHOWS: [deskTabs] narrowed to the computer chosen under Settings ▸ Profile
  /// ([machineProfileId]). What the swipe's groups, Find's tab chips and the launch's choice of tab
  /// read (`phone/desk_groups.dart`). [deskTabs] stays the whole desk for what has to agree with
  /// every other computer — what each tab is called, above all.
  List<DeskTab> get profileDeskTabs =>
      deskTabsForMachineProfile(_desk.tabs, machineProfileId);

  /// The computer whose tabs this phone shows, or null for every computer.
  ///
  /// A choice naming a computer the account no longer has — removed here or elsewhere — reads as
  /// every computer, rather than hiding tabs behind a machine that is not coming back. Before the
  /// list has arrived nothing is known either way, so the choice stands.
  String? get machineProfileId {
    final chosen = machineProfile.value;
    if (chosen == null) return null;
    if (machines.isEmpty || machines.any((m) => m.machineId == chosen)) {
      return chosen;
    }
    return null;
  }

  /// Show every computer's tabs ([machineId] null), or only [machineId]'s. Only this phone changes:
  /// the desk keeps every tab, and no other computer's view moves — the desktop's
  /// `setMachineProfile`.
  void setMachineProfile(String? machineId) {
    if (!machineProfile.select(machineId)) return;
    _keepActiveDeskTabShown();
    notifyListeners();
  }

  /// The tab picked, moved to the first one still shown when a profile hides it — the desktop's
  /// `_ensureProfileFocus`, for the reason that matters most on a phone: a harness made here joins
  /// that tab ([PhoneDesk.adopt]), and must not land in one the phone no longer shows. Silent
  /// ([PhoneDesk.note]): the caller notifies. Kept through [PhoneDesk.onPicked].
  void _keepActiveDeskTabShown() {
    final active = _desk.activeTabId;
    if (active == null) return;
    // ⚠️ Only a tab the desk still has. Before the desk has answered there are none: the profile
    // lands from disk long before the tabs do from the network, and an empty list would read as
    // "the tab is hidden" and lose the tab the last run was in. And a tab closed elsewhere already
    // reads as All ([activeDeskTabId]); reviving it as the first shown tab would pick one nobody did.
    if (!_desk.tabs.any((tab) => tab.id == active)) return;
    final shown = profileDeskTabs;
    if (shown.any((tab) => tab.id == active)) return;
    _desk.note(shown.firstOrNull?.id);
  }

  /// The profile kept from the last run. Disk only, and off the launch's critical path: the screen
  /// waits for the desk's network read before it picks a tab (`AgentHome._target`), and this lands
  /// long before that.
  Future<void> _loadMachineProfile() async {
    final before = machineProfile.value;
    await machineProfile.load();
    if (_disposed || machineProfile.value == before) return;
    _keepActiveDeskTabShown();
    notifyListeners();
  }

  /// The tab picked — Find's chip and Home's tab alike — or null for All.
  ///
  /// Once the desk has answered, a pick this phone does not show (closed on another computer, or
  /// hidden by the profile) reads as All. Before that it stands: an empty desk is not yet an
  /// answer, and the id the last run kept must survive the launch. Reading never writes — the kept
  /// id is judged afresh by the next launch.
  String? get activeDeskTabId {
    final picked = _desk.activeTabId;
    if (picked == null || !_desk.settled) return picked;
    return profileDeskTabs.any((tab) => tab.id == picked) ? picked : null;
  }

  /// The shown tab holding [agent]: the pick when it holds it, else the first; null when none does.
  /// Home's choice of group (`activeDeskGroup`), for code that has no groups — a harness made here
  /// on All goes beside the one on screen, as the desktop places it.
  String? deskTabHolding(AgentRef agent) {
    final holding = profileDeskTabs.where(
      (tab) => tab.panes.any(
        (pane) =>
            pane.machineId == agent.machineId && pane.agentId == agent.agentId,
      ),
    );
    final picked = activeDeskTabId;
    return (holding.where((tab) => tab.id == picked).firstOrNull ??
            holding.firstOrNull)
        ?.id;
  }

  /// Whether the desk's first read has come back — see [PhoneDesk.settled].
  bool get deskSettled => _desk.settled;

  /// A tab picked by hand — Find's chip, or All — kept for the next launch.
  void selectDeskTab(String? tabId) => _desk.select(tabId);

  /// Home opened an agent and found it in tab [tabId] (null: no tab this phone shows holds it).
  /// The pick follows it only out of a tab: on All, or inside the picked tab, nothing moves.
  /// Silent ([PhoneDesk.note]): Home calls it from a build.
  ///
  /// False when there is nothing to judge by yet — the desk has not answered — so Home asks again
  /// once it has. A pick the desk no longer shows reads as All, and so moves nothing either.
  bool noteDeskTab(String? tabId) {
    final picked = _desk.activeTabId;
    if (picked == null) return true;
    if (!_desk.settled || _desk.tabs.isEmpty) return false;
    if (!profileDeskTabs.any((tab) => tab.id == picked)) return true;
    if (picked != tabId) _desk.note(tabId);
    return true;
  }

  /// The pick the last run kept, read back at launch — see [PhoneDesk.restore].
  void restoreDeskTab(String tabId) => _desk.restore(tabId);

  // ── clone tiles: a start from a repository on the desk (#5664) ─────────────

  /// The most clone tiles this phone follows at once: 3 running and 16
  /// waiting is the most one machine takes. A row past it shows its line
  /// alone, and its Cancel still works, until one ends.
  static const cloneFollowsMax = 19;

  /// Each drawn clone tile's follow, by [DeskCloneRef.key], with how many
  /// rows hold it. A row holds it while it is drawn, so a phone follows only
  /// what is on screen.
  final _cloneFollows = <String, (PhoneCloneFollow, int)>{};

  /// The follow of [clone]'s start, for a row drawing it: waiting past
  /// [cloneFollowsMax], null for a machine this phone does not dial. Every
  /// hold is given back with [releaseClone].
  PhoneCloneFollow? holdClone(DeskCloneRef clone) {
    final held = _cloneFollows[clone.key];
    if (held != null) {
      _cloneFollows[clone.key] = (held.$1, held.$2 + 1);
      return held.$1;
    }
    if (_disposed ||
        isSharedMachine(clone.machineId) ||
        (_pool == null && connectionForTest == null)) {
      return null;
    }
    final follow = PhoneCloneFollow(
      clone: clone,
      request: (type, payload, timeout) =>
          _conn(clone.machineId)
              .request(type, payload: payload, timeout: timeout),
      onCreated: (answer) => _cloneCreated(clone, answer),
      onCancelled: () => _desk.dropClone(clone),
    );
    // A start that ended makes room, though its row is drawn still.
    follow.addListener(_followWaitingClones);
    _cloneFollows[clone.key] = (follow, 1);
    _followWaitingClones();
    return follow;
  }

  /// Follows the tiles that wait, in the order they were drawn, while fewer
  /// than [cloneFollowsMax] are followed.
  void _followWaitingClones() {
    if (_disposed) return;
    var following = _cloneFollows.values.where((f) => f.$1.following).length;
    for (final (follow, _) in _cloneFollows.values) {
      if (following >= cloneFollowsMax) return;
      if (!follow.waiting) continue;
      follow.start();
      following++;
    }
  }

  /// A row stops drawing [clone]: the last one ends its follow.
  void releaseClone(DeskCloneRef clone) {
    final held = _cloneFollows[clone.key];
    if (held == null) return;
    if (held.$2 > 1) {
      _cloneFollows[clone.key] = (held.$1, held.$2 - 1);
      return;
    }
    _cloneFollows.remove(clone.key);
    held.$1.dispose();
    _followWaitingClones();
  }

  /// A failed clone tile closed on the phone: it leaves the desk.
  void closeClone(DeskCloneRef clone) => _desk.dropClone(clone);

  /// [clone]'s agent is made: it joins its machine's list and takes the
  /// tile's place on the desk.
  void _cloneCreated(DeskCloneRef clone, Map<String, dynamic> answer) {
    if (_disposed) return;
    final machine = machineStates[clone.machineId];
    Map<String, dynamic>? json;
    Agent? agent;
    try {
      if (answer['agent'] case final Map raw) {
        json = Map<String, dynamic>.from(raw);
        agent = Agent.fromJson(json);
      }
    } catch (_) {}
    // None this phone can place: the row says so, with Close, as the Desktop's
    // tile does, never a row left on Cloning.
    if (machine == null || agent == null) {
      _cloneFollows[clone.key]?.$1.unusable();
      return;
    }
    _upsertAgent(machine, agent, json: json);
    unawaited(_desk.fillClone(clone, agent.id));
    notifyListeners();
  }

  /// Whether the desk can be WRITTEN to — what the two `+`s on the tabs panel
  /// are drawn on. False before the first read answers, and on a backend with
  /// no desk at all: a `+` there would queue ops nothing will ever take.
  bool get deskWritable => _desk.enabled;

  /// An agent that already exists joins the tab the person picked — the `+` at
  /// the foot of a tab's list. Returns why it was refused, for the screen to
  /// say. See [PhoneDesk.addToTab].
  String? addAgentToDeskTab(String tabId, AgentRef agent) =>
      _desk.addToTab(tabId, agent);

  /// A tab renamed by hand, from holding its chip in Find.
  /// See [PhoneDesk.renameTab].
  void renameDeskTab(String tabId, String name) => _desk.renameTab(tabId, name);

  /// A tab closed by hand, from holding its chip in Find. Its harnesses keep
  /// running. See [PhoneDesk.closeTab].
  void closeDeskTab(String tabId) => _desk.closeTab(tabId);

  /// An agent that already exists opens a tab of its own — the `+` on the tab
  /// row. See [PhoneDesk.createTabFor].
  String? createDeskTabFor(AgentRef agent, {String? name}) =>
      _desk.createTabFor(agent, name: name);

  /// The next agent made on this phone gets a tab of its own — armed by the `+`
  /// on the tab row before the new-agent form opens, and spent (or forgotten)
  /// by the time that form closes. See [PhoneDesk.openNextAgentInNewTab].
  void openNextAgentInNewDeskTab({String? name}) =>
      _desk.openNextAgentInNewTab(name: name);

  /// Read the desk now and wait for it, so a write that follows has a desk to go to.
  Future<void> readDesk() => _desk.refresh();

  /// That form closed without making anything.
  void forgetNewDeskTabIntent() => _desk.forgetNewTabIntent();

  /// Read the desk now, and wait for it — what a sign-in and the app coming
  /// back to the foreground both start without waiting.
  @visibleForTesting
  Future<void> deskSyncForTest() => _desk.refresh();

  /// Swarms own arrangements; a shared pane owns one live terminal controller.
  final List<Swarm> swarms = [Swarm(id: 'swarm-1')];
  String _activeSwarmId = 'swarm-1';
  int _nextSwarmId = 2;
  static const maxSwarms = 24;
  static const maxClosedSwarms = 24;
  final List<ClosedWork> _closedHistory = [];
  int _nextClosedHistoryId = 1;
  List<ClosedWork> get closedHistory =>
      List.unmodifiable(_closedHistory.reversed);
  List<ClosedSwarm> get closedSwarms =>
      List.unmodifiable(_closedHistory.reversed.whereType<ClosedSwarm>());
  bool get canReopenClosedSwarm {
    final saved = _closedHistory.whereType<ClosedSwarm>().lastOrNull;
    return saved != null && _canReopenSwarm(saved);
  }

  bool get canReopenLastClosed =>
      _closedHistory.isNotEmpty &&
      canReopenClosed(_closedHistory.last.historyId);

  bool canReopenClosed(String historyId) {
    if (_disposed) return false;
    final entry = _closedHistory
        .where((entry) => entry.historyId == historyId)
        .firstOrNull;
    if (entry is ClosedSwarm) return _canReopenSwarm(entry);
    if (entry is! ClosedAgent) return false;
    final target = swarms.where((s) => s.id == entry.swarmId).firstOrNull;
    return target == null
        ? swarms.length < maxSwarms
        : target.panes.length < deskMaxPanes ||
              target.panes.any(
                (p) =>
                    p.machineId == entry.machineId &&
                    p.agentId == entry.agentId,
              );
  }

  bool _canReopenSwarm(ClosedSwarm saved) {
    if (_disposed) return false;
    final target = swarms.where((swarm) => swarm.id == saved.id).firstOrNull;
    if (target == null) return swarms.length < maxSwarms;
    final present = {
      for (final pane in target.panes) (pane.machineId, pane.agentId),
    };
    final missing = {
      for (final pane in saved.panes)
        if (!present.contains((pane.machineId, pane.agentId)))
          (pane.machineId, pane.agentId),
    };
    return target.panes.length + missing.length <= deskMaxPanes;
  }

  void _rememberClosed(ClosedWork entry) {
    // An unused starter has no work to recover. This also covers empty pages
    // restored from builds that did not mark them as drafts.
    if (entry is ClosedSwarm &&
        entry.name == Swarm.defaultName &&
        entry.panes.isEmpty) {
      return;
    }
    _closedHistory.add(entry);
    if (_closedHistory.length > maxClosedSwarms) _closedHistory.removeAt(0);
  }

  Swarm get activeSwarm => swarms.firstWhere(
    (s) => s.id == _activeSwarmId,
    orElse: () => swarms.first,
  );
  List<TerminalPane> get panes => activeSwarm.panes;
  Iterable<TerminalPane> get allPanes => swarms.expand((s) => s.panes).toSet();
  String get activeSwarmId => activeSwarm.id;
  bool get canOpenNewTab =>
      swarms.length < maxSwarms || swarms.any((swarm) => swarm.isEmptyStarter);

  // An untitled tab remains temporary until it has content or a custom name.
  // The return destination is session-local; abandoned drafts are never saved.
  final _draftSwarmReturns = <String, String>{};

  bool isDraftSwarm(String id) {
    if (!_draftSwarmReturns.containsKey(id)) return false;
    final swarm = swarms.where((swarm) => swarm.id == id).firstOrNull;
    return swarm != null &&
        swarm.panes.isEmpty &&
        swarm.name == Swarm.defaultName;
  }

  void newSwarm({String name = Swarm.defaultName, bool draft = false}) {
    // Every New Tab entry point reuses the existing start page, including
    // when another tab is selected or the tab limit has been reached.
    if (name == Swarm.defaultName) {
      final starter = activeSwarm.isEmptyStarter
          ? activeSwarm
          : swarms.where((swarm) => swarm.isEmptyStarter).firstOrNull;
      if (starter != null) {
        if (starter.id != activeSwarmId) selectSwarm(starter.id);
        return;
      }
    }
    if (swarms.length >= maxSwarms) return;
    while (swarms.any((s) => s.id == 'swarm-$_nextSwarmId')) {
      _nextSwarmId++;
    }
    final swarm = Swarm(id: 'swarm-${_nextSwarmId++}', name: name);
    if (draft) {
      _draftSwarmReturns[swarm.id] =
          _draftSwarmReturns[activeSwarmId] ?? activeSwarmId;
    }
    swarms.add(swarm);
    selectSwarm(swarm.id);
  }

  void selectSwarm(String id, {bool attachPending = true}) {
    if (!swarms.any((s) => s.id == id)) return;
    if (id != activeSwarmId && isDraftSwarm(activeSwarmId)) {
      final abandoned = activeSwarmId;
      swarms.removeWhere((swarm) => swarm.id == abandoned);
      _draftSwarmReturns.remove(abandoned);
    }
    _activeSwarmId = id;
    final pane = focusedPane;
    selectedMachineId = pane?.machineId;
    _persistLayout();
    if (attachPending) {
      for (final machine in machineStates.values) {
        // A tab the person switched to.
        _attachPendingPanes(
          machine,
          retryExisting: false,
          intent: AttachIntent.person,
        );
      }
    }
    notifyListeners();
  }

  /// Cancel an untouched new tab without closing a session or recording
  /// Recently Closed. A sole workspace remains the app's starting screen.
  bool cancelSwarmDraft(String id) {
    final returnId = _draftSwarmReturns[id];
    final target = swarms.where((swarm) => swarm.id == id).firstOrNull;
    if (returnId == null ||
        target == null ||
        target.panes.isNotEmpty ||
        target.name != Swarm.defaultName ||
        swarms.length == 1) {
      return false;
    }
    final wasActive = activeSwarmId == id;
    swarms.remove(target);
    _draftSwarmReturns.remove(id);
    if (wasActive) {
      selectSwarm(
        swarms.any((swarm) => swarm.id == returnId) ? returnId : swarms.last.id,
      );
    } else {
      _persistLayout();
      notifyListeners();
    }
    return true;
  }

  /// Navigate to an existing view without opening, retrying or taking control
  /// of a terminal. A shared view prefers the current Swarm, then the requested
  /// owner. Publish the destination and its focus together, preserving layout.
  bool revealAgentView(
    String machineId,
    String agentId, {
    String? preferredSwarmId,
  }) {
    if (_disposed) return false;
    bool contains(Swarm swarm) => swarm.panes.any(
      (p) => p.machineId == machineId && p.agentId == agentId,
    );
    final owner = contains(activeSwarm)
        ? activeSwarm
        : swarms
                  .where((s) => s.id == preferredSwarmId && contains(s))
                  .firstOrNull ??
              swarms.where(contains).firstOrNull;
    if (owner == null) return false;
    final pane = owner.panes.firstWhere(
      (p) => p.machineId == machineId && p.agentId == agentId,
    );
    if (owner == activeSwarm) {
      focusPane(pane.id, reveal: true);
      return true;
    }
    if (owner.focusedPaneId != pane.id) {
      owner.previousPaneId = owner.focusedPaneId;
      owner.focusedPaneId = pane.id;
    }
    if (owner.zoomedPaneId != null) owner.zoomedPaneId = pane.id;
    _activeSwarmId = owner.id;
    selectedMachineId = machineId;
    _persistLayout();
    notifyListeners();
    return true;
  }

  /// Command-number follows the current visual tab order, retaining each tab's
  /// focused pane. A missing position is a no-op, never a pane selection.
  void selectSwarmByIndex(int index) {
    if (index < 0 || index >= swarms.length) return;
    selectSwarm(swarms[index].id);
  }

  void stepSwarm(int delta) {
    final index = swarms.indexOf(activeSwarm);
    selectSwarm(swarms[(index + delta) % swarms.length].id);
  }

  void renameSwarm(String id, String name) {
    final clean = name.trim();
    if (clean.isEmpty) return;
    final swarm = swarms.where((s) => s.id == id).firstOrNull;
    if (swarm == null) return;
    swarm.name = clean.length > 80 ? clean.substring(0, 80) : clean;
    _persistLayout();
    notifyListeners();
  }

  void reorderSwarm(String id, int destination) {
    final index = swarms.indexWhere((s) => s.id == id);
    if (index < 0) return;
    final swarm = swarms.removeAt(index);
    swarms.insert(destination.clamp(0, swarms.length), swarm);
    _persistLayout();
    notifyListeners();
  }

  Future<void> closeSwarm(String id) async {
    if (cancelSwarmDraft(id)) return;
    final index = swarms.indexWhere((s) => s.id == id);
    if (index < 0) return;
    // Held ⌘W must not manufacture and close an endless sequence of blank
    // welcome tabs, evicting the real work from recently closed history.
    if (swarms.length == 1 &&
        swarms.single.panes.isEmpty &&
        swarms.single.name == Swarm.defaultName) {
      return;
    }
    final removed = swarms.removeAt(index);
    Swarm? replacement;
    if (swarms.isEmpty) {
      replacement = Swarm(id: 'swarm-${_nextSwarmId++}');
      swarms.add(replacement);
    }
    _rememberClosed(
      ClosedSwarm(
        removed,
        historyId: 'closed-${_nextClosedHistoryId++}',
        index: index,
        replacement: replacement,
        engine: removed.panes.length == 1
            ? stateOf(removed.panes.single.machineId)?.agents
                      .where(
                        (agent) => agent.id == removed.panes.single.agentId,
                      )
                      .firstOrNull
                      ?.engine ??
                  removed.panes.single.session?.engineId
            : null,
      ),
    );
    if (_activeSwarmId == id) {
      _activeSwarmId = swarms[index.clamp(0, swarms.length - 1)].id;
    }
    _persistLayout();
    notifyListeners();
    selectedMachineId = focusedPane?.machineId;
    for (final machine in machineStates.values) {
      // A tab closed here; the tiles behind it are theirs.
      _attachPendingPanes(machine, intent: AttachIntent.person);
    }
    for (final pane in removed.panes) {
      if (!allPanes.contains(pane)) await _detachSession(pane, sendClose: true);
    }
  }

  void reopenClosedSwarm({String? historyId}) {
    if (_disposed) return;
    final index = _closedHistory.lastIndexWhere(
      (entry) =>
          entry is ClosedSwarm &&
          (historyId == null || entry.historyId == historyId),
    );
    if (index < 0) return;
    final saved = _closedHistory[index] as ClosedSwarm;
    if (!_canReopenSwarm(saved)) return;
    _closedHistory.removeAt(index);
    if (swarms.length == 1 && saved.replacesUntouchedWelcome(swarms.single)) {
      swarms.clear();
    }
    final pool = {
      for (final pane in allPanes) (pane.machineId, pane.agentId): pane,
    };
    final target = swarms.where((swarm) => swarm.id == saved.id).firstOrNull;
    if (target != null) {
      // Reopening an individual agent may have restored this swarm already.
      // Reunite its missing views without cloning the tab or overwriting edits
      // made since then. Live peers keep their terminal, draft and selection.
      final present = {
        for (final pane in target.panes) (pane.machineId, pane.agentId),
      };
      for (final entry in saved.panes) {
        if (!present.add((entry.machineId, entry.agentId))) continue;
        target.panes.add(
          pool.putIfAbsent(
            (entry.machineId, entry.agentId),
            () => TerminalPane(
              id: _nextPaneId++,
              machineId: entry.machineId,
              agentId: entry.agentId,
            ),
          ),
        );
      }
      target.focusedPaneId ??= target.panes.firstOrNull?.id;
      selectSwarm(target.id);
      return;
    }
    final restored = Swarm(id: saved.id, name: saved.name);
    for (final entry in saved.panes) {
      final pane = pool.putIfAbsent(
        (entry.machineId, entry.agentId),
        () => TerminalPane(
          id: _nextPaneId++,
          machineId: entry.machineId,
          agentId: entry.agentId,
        ),
      );
      restored.panes.add(pane);
      if (entry.pinnedSlot != null) {
        restored.pinnedSlots[pane.id] = entry.pinnedSlot!;
      }
    }
    int? paneAt(int index) => index >= 0 && index < restored.panes.length
        ? restored.panes[index].id
        : null;
    restored.focusedPaneId =
        paneAt(saved.focus) ?? restored.panes.firstOrNull?.id;
    restored.previousPaneId = paneAt(saved.previousFocus);
    restored.zoomedPaneId = paneAt(saved.zoom);
    swarms.insert(saved.index.clamp(0, swarms.length), restored);
    selectSwarm(restored.id);
  }

  /// Reopen the chosen closure, or the newest closure for Cmd-Shift-T.
  /// Membership is restored synchronously; a slow detach cannot resurrect an
  /// old controller or redirect the destination after a network wait.
  bool reopenClosed({String? historyId}) {
    final id = historyId ?? _closedHistory.lastOrNull?.historyId;
    if (id == null || !canReopenClosed(id)) return false;
    final index = _closedHistory.indexWhere((entry) => entry.historyId == id);
    final saved = _closedHistory[index];
    if (saved is ClosedSwarm) {
      reopenClosedSwarm(historyId: id);
      return true;
    }
    final agent = saved as ClosedAgent;
    _closedHistory.removeAt(index);
    var target = swarms.where((s) => s.id == agent.swarmId).firstOrNull;
    if (target == null) {
      target = Swarm(id: agent.swarmId, name: agent.swarmName);
      swarms.add(target);
    }
    final pane =
        allPanes
            .where(
              (p) =>
                  p.machineId == agent.machineId && p.agentId == agent.agentId,
            )
            .firstOrNull ??
        TerminalPane(
          id: _nextPaneId++,
          machineId: agent.machineId,
          agentId: agent.agentId,
        );
    if (!target.panes.contains(pane)) {
      target.panes.insert(agent.index.clamp(0, target.panes.length), pane);
      if (agent.pinnedSlot != null &&
          !target.pinnedSlots.containsValue(agent.pinnedSlot)) {
        target.pinnedSlots[pane.id] = agent.pinnedSlot!;
      }
    }
    if (target.focusedPaneId != pane.id) {
      target.previousPaneId = target.focusedPaneId;
    }
    target.focusedPaneId = pane.id;
    if (agent.zoomed || target.zoomedPaneId != null) {
      target.zoomedPaneId = pane.id;
    }
    _activeSwarmId = target.id;
    _settlePins();
    selectSwarm(target.id);
    return true;
  }

  /// Capture the destination before any network wait or tab change.
  Future<void> addAgentToSwarm(
    String machineId,
    String agentId, {
    String? swarmId,
    AttachIntent intent = AttachIntent.automatic,
  }) => assignAgentToPane(
    null,
    machineId,
    agentId,
    swarmId: swarmId,
    intent: intent,
  );

  /// Which tile the keyboard, the dial and the rail's highlight all mean.
  ///
  /// Typing itself does NOT go through this on macOS — the renderer is a
  /// WebView, so a click makes that pane's WKWebView the first responder and
  /// AppKit routes keys there without asking. This is for everything that has
  /// no pointer behind it: the dial's scroll and focus frames, and which agent
  /// the rail draws as current.
  int? get focusedPaneId => activeSwarm.focusedPaneId;
  set focusedPaneId(int? value) => activeSwarm.focusedPaneId = value;

  int _nextPaneId = 1;

  /// True from the moment a code is handed in — emailed or scanned — until the flow settles, one
  /// way or the other.
  ///
  /// It spans the whole flow, restoring the tiles and fetching the machines included, so the
  /// screen the user pressed a button on stays put: `RootShell` keeps the signed-out screen up
  /// while it is set, rather than dropping them onto a bare full-screen spinner.
  bool signingIn = false;

  /// The account whose sign-in page is up, from the press of its button until the flow settles —
  /// so the welcome screen's pressed button says what it is waiting on, and only it.
  SignInProvider? signInProvider;

  /// Signed in on this phone during this run — from the welcome — rather than a session the app
  /// came back with. The onboarding after a sign-in reads it: home draws its waits on the
  /// onboarding's picture, eased from the welcome's, and the computer joining gets its moment
  /// (`phone/welcome/onboarding_frame.dart`). Cleared with the session.
  bool signedInThisRun = false;

  /// The one line the phone says by the mic the first time the onboarding opens a session — "Send
  /// it, or say anything." — and the session it is for. Set by home as it hands over
  /// (`phone/agent_home.dart`), spent by that session's page on its first send or when it goes
  /// (`phone/terminal_page.dart`). Null the rest of the time; cleared with the session.
  ({String machineId, String agentId, String text})? firstSessionLine;

  AppNotifier({
    required AppConfig config,
    required AuthSession authSession,
    ConfigStore? configStore,
    this.connectionForTest,
    ProductMeasurement? productMeasurement,
    SignInClient? cliLogin,
    PeerLinkClient? peerLinks,
    ViewerServices? viewer,
    PaneLayoutStore? paneLayoutStore,
    MachineCache? machineCache,
    KeptScreenStore? keptScreenStore,
    WaitingMessagesStore? waitingMessages,
    GroupSync? groupSync,
    this.turnActivityTimeout = const Duration(seconds: 12),
    this._sharedWindowDialForTest,
  }) : _paneLayout = paneLayoutStore,
       // On the machine cache's terms, below: a real app keeps screens (in memory), a test only
       // when it hands over a store of its own.
       _keptScreenStore =
           keptScreenStore ??
           (paneLayoutStore == null ? null : KeptScreenStore()),
       agentNotices = AgentAnnouncer(),
       // Remembers "a dial has been seen here" on the same terms the pane
       // layout is remembered: with a layout store there is a state file, and
       // without one (the tests) nothing is written anywhere.
       dial = DialState(paneLayoutStore?.storage),
       agentPreference = AgentPreference(paneLayoutStore?.storage),
       projectHistory = ProjectHistory(paneLayoutStore?.storage),
       lastOpenedAgent = LastOpenedAgent(paneLayoutStore?.storage),
       machineProfile = MachineProfileStore(paneLayoutStore?.storage),
       searchHistory = PhoneSearchHistory(paneLayoutStore?.storage),
       // On the same terms as the stores above: a layout store means this is a
       // real app with a real Harness home to cache into, and its absence means
       // a test, which must not read or write one — unless it hands over a
       // cache of its own, kept in memory.
       _machineCache =
           machineCache ?? (paneLayoutStore == null ? null : MachineCache()),
       _waitingMessages =
           waitingMessages ??
           (paneLayoutStore == null
               ? null
               : WaitingMessagesStore(FileSnapshotStore('sent-waiting'))),
       session = authSession,
       _store = configStore,
       config = configStore?.config ?? config,
       viewer =
           viewer ??
           ViewerServices(
             config: configStore?.config ?? config,
             session: authSession,
           ) {
    this.cliLogin = cliLogin ?? this.viewer.login;
    this.peerLinks = peerLinks ?? this.viewer.links;
    _groupSyncOverride = groupSync;
    // A teammate's agent in a Harness Team account on this person's Mac is not their news.
    agentNotices.inTeamAccount = (ref) =>
        stateOf(ref.machineId)?.machine.sessionKind == 'team';
    _autonomousEnv = this.config.autonomousEnv;
    api = _newApiClient();
    this.productMeasurement =
        productMeasurement ??
        ProductMeasurement(
          surface: kIsWeb ? 'web' : 'phone',
          automatic: !kUnderTest,
          // Signed-out counts start on, as the desktop's do, where an opt-out can be kept: the app's
          // own store. A test or the sample (`demo/`) has none, and stays off.
          setupStorage: paneLayoutStore?.storage,
          sendSetup: (report) =>
              sendSetupMeasurement(this.config.apiBaseUrl, report),
        );
    // On the stores' terms above: no layout store is a test or the sample (`demo/`), and neither is
    // a launch of this app.
    if (!kUnderTest && paneLayoutStore != null) {
      launchMeasurement = LaunchMeasurement(this.productMeasurement);
      // The install's first launch, once: the step between a store's download and a sign-in.
      unawaited(this.productMeasurement.noteFirstOpen());
    }
    // From the state the app is in now: a launch into the background starts in a pocket. A launch
    // in front, or not yet there (`inactive`), is only noted: it is not a change.
    final lifecycle = _productLifecycle.attach();
    if (lifecycle == AppLifecycleState.paused ||
        lifecycle == AppLifecycleState.hidden) {
      _productLifecycleChanged(lifecycle!);
    } else {
      _productLifecycleState = lifecycle;
    }
    addListener(_syncProductMeasurement);
    unawaited(_measurementContext());
    _initDeviceLog();
  }

  /// Which build this phone's reports come from ([ProductMeasurement.context]): the public release
  /// and the OS family, nothing that tells one phone from another. A debug build reports as
  /// `development`, which the backend does not keep. Not the web, which has no such context.
  Future<void> _measurementContext() async {
    if (kIsWeb || kUnderTest) return;
    var release = 'unknown';
    try {
      release = await runningAppVersion();
    } catch (_) {}
    final source = await installSource();
    if (_disposed) return;
    productMeasurement.context = {
      'surface': 'phone',
      // The backend refuses a whole report whose release is not a plain x.y.z.
      'release':
          RegExp(r'^(0|[1-9]\d{0,2})(\.(0|[1-9]\d{0,2})){2}$').hasMatch(release)
          ? release
          : 'unknown',
      'platform': switch (defaultTargetPlatform) {
        TargetPlatform.iOS => 'ios',
        TargetPlatform.android => 'android',
        _ => 'other',
      },
      // A tester's build (TestFlight) is `testing`: the backend keeps its totals apart.
      'channel': measurementChannel(release: kReleaseMode, source: source),
    };
  }

  void _syncProductMeasurement() {
    final scope =
        !signingIn &&
            status == AppStatus.authenticated &&
            currentUser?.id != null
        ? (api, currentUser!.id)
        : null;
    productMeasurement.account(
      scope,
      choice: () => productUsageSettings(),
      send: api.productUsageReport,
    );
    launchMeasurement?.account(
      signedIn: scope != null,
      restored: !signedInThisRun,
    );
    if (scope == null) {
      _measurementConnections.clear();
      productConnections.clear();
      productResumes.clear();
    }
  }

  /// The account's product-usage choice — or, while an opt-out made before sign-in waits to be
  /// carried to the account, set off: the desktop's rule. Pending until the server confirms it, so a
  /// failed request or a default-on answer never quietly restores sharing.
  Future<Map<String, dynamic>> productUsageSettings({bool? enabled}) async {
    await productMeasurement.setupChoiceReady;
    return api.productUsageSettings(
      enabled:
          enabled ?? (productMeasurement.accountOptOutPending ? false : null),
    );
  }

  // Connection keys already belong to the app. Only fixed outcomes reach measurement, never the key.
  void _measureConnection(
    String key,
    ConnectionStatus status,
    ProductFlow flow,
  ) {
    if (status == ConnectionStatus.connecting ||
        status == ConnectionStatus.reconnecting) {
      if (_measurementConnections.length < 64) {
        _measurementConnections.putIfAbsent(
          key,
          () => productMeasurement.begin(flow),
        );
      }
    } else {
      _measurementConnections
          .remove(key)
          ?.call(
            status == ConnectionStatus.connected
                ? ProductOutcome.ok
                : ProductOutcome.failed,
          );
    }
  }

  /// Product usage's own watch on the app's lifecycle, the whole run ([_productLifecycleChanged]).
  late final _productLifecycle = _LifecycleWatch(_productLifecycleChanged);

  /// Where the app was when product usage last heard; null until it first hears. A cold launch may
  /// report `inactive` before its first `resumed`, which is not leaving the front.
  AppLifecycleState? _productLifecycleState;

  /// The app's lifecycle as product usage takes it, signed in or out: signed out, no screen passes
  /// it on, and `PhoneShell`, which calls [handleAppPaused] and its pair, is up only signed in.
  ///
  /// - **`inactive` from the front**, the app switcher or a system sheet: the queued counts go
  ///   ([_sendMeasurementBeforeBackground]). The switcher is where an app is closed, and closing it
  ///   there need not pass through `paused` first. Not on the way back from a pocket, which Flutter
  ///   reports as `hidden`, `inactive`, `resumed`: the return keeps the batch's time. Nor at a
  ///   launch, with no `resumed` before it.
  /// - **`paused`**, a pocket: what the phone was still waiting on ends, before the counts are sent
  ///   ([_endOpenMeasurementsForBackground]): an app the OS suspends in its first seconds away
  ///   never hears the socket's answer, and the dial or launch would stay without an outcome. From
  ///   there product usage arms no batch until the return ([ProductMeasurement.pause]).
  /// - **`resumed`**: a batch that came due in the pocket goes now ([ProductMeasurement.resume]).
  void _productLifecycleChanged(AppLifecycleState state) {
    final was = _productLifecycleState;
    _productLifecycleState = state;
    if (state == was || _disposed) return;
    switch (state) {
      case AppLifecycleState.inactive:
        if (was == AppLifecycleState.resumed) {
          _sendMeasurementBeforeBackground();
        }
      case AppLifecycleState.paused:
        _endOpenMeasurementsForBackground();
        _sendMeasurementBeforeBackground();
        productMeasurement.pause();
      case AppLifecycleState.resumed:
        productMeasurement.resume();
      case AppLifecycleState.hidden:
      case AppLifecycleState.detached:
        break;
    }
  }

  /// The app went to the background with dials or a launch still open. Every dial ends `cancelled` —
  /// `remote_connect`'s ([_cancelMeasurementConnections]) and `connect_user`/`connect_auto`'s
  /// ([ProductConnections.cancelOpen]) — and the launch, if no computer has answered, `unknown`
  /// ([LaunchMeasurement.foreground]), as it does when the app is hidden. Only the background ends them: a
  /// system sheet or the app switcher (`inactive`) is not leaving, and a dial after the app is back is a
  /// new count.
  void _endOpenMeasurementsForBackground() {
    _cancelMeasurementConnections();
    productConnections.cancelOpen();
    launchMeasurement?.foreground(false);
  }

  /// Ends every dial still going as `cancelled`: the person left the screen before it had an answer,
  /// which is neither a success nor a failure of the socket. Each count is dropped from
  /// [_measurementConnections] as it ends, so the socket's own answer later finds none to end again
  /// (no second outcome), and a dial after the app is back starts a fresh count.
  void _cancelMeasurementConnections() {
    if (_measurementConnections.isEmpty) return;
    final open = _measurementConnections.values.toList();
    _measurementConnections.clear();
    for (final finish in open) {
      finish(ProductOutcome.cancelled);
    }
  }

  /// Straight to the backend, signed with this app's own session.
  ApiClient _newApiClient() =>
      ApiClient(config: config, session: session, auth: viewer.auth);

  /// Where the harnesses this notifier sees are counted — the app's own [harnessStats], kept on
  /// disk. Sample mode (`lib/demo/`) counts into one of its own: its harnesses are not the
  /// person's, and must not land in their figures.
  HarnessStats get stats => harnessStats;

  String? get lastError => _lastError;
  bool get lastErrorRetryable => _lastErrorRetryable;
  String? get bootStatusMessage => _bootStatusMessage;

  /// Clears the error strip without retrying anything, for a failure retrying
  /// cannot fix (see [_lastErrorRetryable]).
  void dismissError() {
    _lastError = null;
    notifyListeners();
  }

  /// Why this phone was signed out while it was in use — its session ended for good, or another
  /// device removed it from the account — for the welcome screen to say. Without it the phone lands
  /// on the first-run welcome as if it had never been signed in. Null after a Sign out by hand, and
  /// cleared the moment a sign-in starts.
  String? signedOutReason;

  /// A Sign out by hand is under way or done, until the next sign-in. ⚠️ That sign-out takes this
  /// phone's key out of the device log, and the log reading its own removal back calls
  /// [ViewerDeviceLog.onSignedOut] — the very call a removal from another device makes. This is what
  /// tells the two apart, so the person who pressed Sign out is not told the phone was removed.
  bool _leftByHand = false;

  static const _signedOutEnded =
      'You were signed out. Sign in again to reach your computers.';
  static const _signedOutRemoved =
      'This phone was removed from your account on another device. Sign in again to use it here.';

  String get autonomousEnv => _autonomousEnv;

  /// How often an offline machine an agent waits on is asked after, in [machineReadsFastFor]'s
  /// window; a minute after it.
  static const offlineRetryInterval = Duration(seconds: 5);

  /// How often a connected machine's agent list is read again: the safety net under the pushes,
  /// for one they missed — see [_syncAgentsIfChanged]. A relay session gone stale is the silence
  /// watch's to find ([_checkSilence]), not this.
  ///
  /// ⚠️ **Five minutes, a net only.** The pushes keep the list live. And it is not cheap where it
  /// lands: the machine reads every agent's git state and history to answer — one to two seconds
  /// for 150 of them — and every keystroke sent to it meanwhile waits behind that answer. Once a
  /// minute, on each machine, was a stall in somebody's typing every minute.
  static const agentSyncInterval = Duration(minutes: 5);

  MachineState? stateOf(String machineId) =>
      machineStates[machineId] ?? _sharedStates[machineId];

  // ── the grid ────────────────────────────────────────────────────────────────────────────────────

  /// Null means "remember nothing", which is what a test gets by default.
  ///
  /// Deliberately NOT `?? PaneLayoutStore()` like the stores above it. Those
  /// only read, and only when asked; this one WRITES on every pane change, and
  /// a widget test that opens an agent would otherwise rewrite the layout in
  /// the developer's own ~/.harness state file. Production passes one; see
  /// [appStateProvider].
  final PaneLayoutStore? _paneLayout;

  /// The dial on this desk, for the rail's device row. Fed by `dial_status`
  /// frames from the local daemon; its own notifier, so the row rebuilds
  /// without dragging the whole rail through a machine-list rebuild.
  final DialState dial;
  final AgentPreference agentPreference;

  /// Folders agents have been started in, per machine, kept across launches.
  ///
  /// ⚠️ Not the same list as the folders this machine's agents are using right now. That one comes
  /// from `machine.agents` and a deleted agent takes its folder off it; this one is a HISTORY and
  /// outlives the agent — which is what "recent" has to mean for the word to be true.
  final ProjectHistory projectHistory;

  /// The agent the phone's terminal had open, kept across launches — see [LastOpenedAgent].
  final LastOpenedAgent lastOpenedAgent;

  /// Which computer's tabs this phone shows — Settings ▸ Profile. See [MachineProfileStore] and
  /// [profileDeskTabs].
  final MachineProfileStore machineProfile;

  /// The agents and commands reached from the search, most recent first — what
  /// ranks the box before a word is typed. See [PhoneSearchHistory].
  ///
  /// ⚠️ **On the app, not on the search screen.** It has to outlive one opening
  /// of the box: a history built per page would load the last run's visits and
  /// then forget every visit made since, which is exactly the half that matters
  /// while somebody is switching between two agents.
  final PhoneSearchHistory searchHistory;

  /// Last run's machine list, used to start dialling before this run's
  /// `/api/machines` answers — see [MachineCache] and [_warmStartMachines].
  /// Null in tests, which have no Harness home to cache into.
  final MachineCache? _machineCache;

  /// The messages the agents have not read yet, for the next launch ([sentMessages]). Null as [_machineCache] is.
  final WaitingMessagesStore? _waitingMessages;

  TerminalPane? get focusedPane {
    final id = focusedPaneId;
    if (id == null) return null;
    for (final pane in panes) {
      if (pane.id == id) return pane;
    }
    return null;
  }

  /// The one tile everything single-terminal still means.
  ///
  /// Kept as a getter rather than deleted because the alternative — teaching
  /// every caller about tiles — would have spread the grid across code that has
  /// no business knowing there is one (a rename arriving, an agent being
  /// deleted, the window closing). The handful of callers that must reach EVERY
  /// tile of a machine, rather than only the focused one, call [panesFor]
  /// instead; those are the transport-wide events, and they are marked.
  TerminalSession? get activeTerminal => focusedPane?.session;

  bool get canAddPane => panes.length < deskMaxPanes;

  Iterable<TerminalPane> panesFor(String machineId) =>
      allPanes.where((pane) => pane.machineId == machineId);

  TerminalPane? paneOfAgent(String machineId, String agentId) {
    for (final pane in panes) {
      if (pane.machineId == machineId && pane.agentId == agentId) return pane;
    }
    return null;
  }

  bool isAgentInPane(String machineId, String agentId) =>
      paneOfAgent(machineId, agentId) != null;

  void focusPane(int paneId, {bool reveal = false}) {
    if (!panes.any((pane) => pane.id == paneId)) return;
    final moved = focusedPaneId != paneId;
    // Remembered only on a REAL move. Re-focusing the tile you are already on
    // happens constantly, and recording it would make ⌘; a key that returns you
    // to where you already are, which is the same as a key that does nothing.
    if (moved) _previousPaneId = focusedPaneId;
    focusedPaneId = paneId;
    selectedMachineId = focusedPane?.machineId;
    if (zoomedPaneId != null) zoomedPaneId = paneId;
    // ⚠️ **Nothing is told which agent is on screen.** The desktop sends `app_focus` and
    // `app_panes` here for the dial beside it; only the CLI's loopback server reads them
    // (`localWsServer.ts`), and a phone's socket is the relay, where nothing does — and the types
    // are not in `encryptedDownTypes`, so every swipe sent the agent id past the backend in the
    // clear for no one to read.
    if (moved) _persistLayout();
    if (moved || reveal) notifyListeners();
  }

  /// Machines whose link prompt the user has waved away.
  ///
  /// Dismissing cannot mean "deselect": [activeMachineState] falls back to the
  /// first expanded machine, so clearing the selection would often re-arrive at
  /// the very machine that was just closed. And it must not mean "linked" —
  /// nothing changed about the machine, which still cannot be read and still
  /// says so in the rail. It means only that the pane stops insisting.
  ///
  /// Held in memory, not on disk, and cleared the moment the machine is chosen
  /// again: someone who clicks that row is asking to see it.
  final Set<String> _dismissedLinkPrompts = {};

  bool isLinkPromptDismissed(String machineId) =>
      _dismissedLinkPrompts.contains(machineId);

  void dismissLinkPrompt(String machineId) {
    if (_dismissedLinkPrompts.add(machineId)) notifyListeners();
  }

  /// The person asked to see the prompt again — a deliberate open, not the
  /// reactive gate. Without this, every way in that does not go through
  /// [showMachinePane] (the welcome's Machines row) opened a dialog that its
  /// own "still needed?" check closed on the first frame: one popup, then
  /// nothing, for as long as the app ran.
  void revisitLinkPrompt(String machineId) {
    if (_dismissedLinkPrompts.remove(machineId)) notifyListeners();
  }

  MachineState? get activeMachineState {
    final terminal = activeTerminal;
    if (terminal != null) return machineStates[terminal.machineId];
    final selected = selectedMachineId;
    if (selected != null) return machineStates[selected];
    return expandedMachines.isEmpty
        ? null
        : machineStates[expandedMachines.first];
  }

  bool? _nodeOnlineFromStatus(String? status) {
    switch (status?.trim().toLowerCase()) {
      case 'running':
      case 'online':
      case 'connected':
      case 'ready':
        return true;
      case 'offline':
      case 'stopped':
      case 'disconnected':
      case 'unreachable':
      case 'error':
      case 'failed':
        return false;
      default:
        return null;
    }
  }

  Future<void> bootstrap() async {
    // ⚠️ **Started before anything is awaited (owner, 2026-10-01).** The launch's dial waits on
    // these two reads: the last-opened agent names its machine, the cache says that machine was up
    // ([_warmStartMachines]). Started after the config and the sign-in check, they landed after
    // the first frame, ~250ms into the dial's wait. Disk only; dropped when nobody is signed in.
    lastOpenedAgent.prefetch();
    final cache = _machineCache;
    if (cache != null) {
      // Read before the first frame by `startHarness` — see [_preDialFromHint].
      _launchHint = MachineCache.takeLaunchHint();
      _launchCacheRead = StartupTrace.time(
        'boot.machineCacheRead',
        cache.readRaw,
      );
      // The small one beside it, which the launch's own machine is drawn from first.
      _launchRecordRead = StartupTrace.time(
        'boot.machineLaunchRead',
        cache.readLaunchRaw,
      );
    }
    try {
      if (_store != null) {
        try {
          config = await StartupTrace.time(
            'boot.configLoad',
            () => _store.load().timeout(const Duration(seconds: 5)),
          );
        } catch (error) {
          // Connection settings are optional local preferences. An unavailable
          // state file must not invalidate an otherwise recoverable SSO flow;
          // use the store's safe cached/default production config.
          debugPrint(
            'bootstrap: config store unavailable, using defaults: $error',
          );
          config = _store.config;
        }
        // Forced, not read from persisted config: staging is a dev-only
        // escape hatch with no UI to reach it anymore (see the desktop's
        // login_screen.dart history) — a stale `stag` value saved before that removal must
        // never silently resurrect it.
        _autonomousEnv = 'prod';
        api = _newApiClient();
      }
      await _checkSignIn();
    } catch (error, stack) {
      debugPrint('bootstrap: fallback to login after error: $error\n$stack');
      currentUser = null;
      status = AppStatus.unauthenticated;
      notifyListeners();
    } finally {
      // Taken by the warm start when signed in; otherwise last run's text has no reader.
      _launchCacheRead = null;
      _launchRecordRead = null;
      _launchHint = null;
    }
  }

  /// The machine the launch hint names ([MachineCache.preloadLaunchHint]), for [_preDialFromHint]
  /// — during the bootstrap that took it, and only then.
  String? _launchHint;

  /// The machine [_preDialFromHint] dialled, until the warm start has read which agent the launch
  /// reopens and either keeps that dial as its own or lets it go ([_warmStartMachines]).
  String? _preDialled;

  /// Dial the machine the launch hint names, now — before the first frame, before anything else is
  /// read — when the launch is signed in and nothing is on screen yet.
  ///
  /// ⚠️ **A head start, not a decision (owner, 2026-10-02).** Which agent the launch reopens is
  /// still [lastOpenedAgent]'s to say, and the hold on the other machines is still the warm start's
  /// to make; this only puts the socket — TCP, TLS, the upgrade — under way ~400ms sooner than the
  /// warm start could, which had to wait out the first frame to read anything. The warm start takes
  /// the dial over when the agent it reopens is on this machine, which is what the hint is written
  /// for; otherwise the socket is closed again, one dial wasted, as a hint behind a crash is.
  void _preDialFromHint() {
    final hint = _launchHint;
    _launchHint = null;
    if (hint == null || _pool == null || _disposed) return;
    if (machines.isNotEmpty || machineStates.isNotEmpty) return;
    _preDialled = hint;
    StartupTrace.mark(
      'launch: dialling ${_shortId(hint)} from the launch hint',
    );
    _conn(hint);
  }

  /// The machine cache as [bootstrap] began reading it, for the launch's [_warmStartMachines] —
  /// once, and only during the bootstrap that started it.
  Future<String?>? _launchCacheRead;

  /// The cache's launch record ([MachineCache.readLaunchRaw]), read beside [_launchCacheRead] and
  /// on the same terms.
  Future<String?>? _launchRecordRead;

  /// Whether this device is signed in, and everything behind the login screen when it is — what
  /// `bootstrap()` does once its config is loaded.
  Future<void> _checkSignIn() async {
    final revision = _authRevision;
    if (!_authWorkCurrent(revision)) return;
    // The boot spinner holds while the sign-in is checked.
    status = AppStatus.bootstrapping;
    notifyListeners();
    // The session is the app's own (`viewer/direct_auth.dart`): this asks whether one is kept.
    try {
      final authStatus = await StartupTrace.time(
        'boot.checkSignIn',
        cliLogin.checkStatus,
      );
      if (!_authWorkCurrent(revision)) return;
      if (!authStatus.loggedIn) {
        currentUser = null;
        status = AppStatus.unauthenticated;
        notifyListeners();
        return;
      }
      await _finishBootstrapSignedIn();
    } catch (error, stack) {
      if (!_authWorkCurrent(revision)) return;
      debugPrint('checkSignIn: fallback to login after error: $error\n$stack');
      currentUser = null;
      status = AppStatus.unauthenticated;
      notifyListeners();
    }
  }

  /// Both `bootstrap()` (already signed in) and a sign-in that just finished land here once a
  /// session exists — fetch the profile and machine list, and restore the tiles meanwhile.
  Future<void> _finishBootstrapSignedIn() async {
    final revision = _authRevision;
    if (!_authWorkCurrent(revision)) return;
    // Before ANYTHING below can start a connection, a machine refresh or a pane restore — each can
    // end in a read of the device log, which must be judged by THIS sign-in (a hand sign-in mints its
    // id here), not the previous account's. Synchronous: no await may come first.
    _beginDeviceLogSignIn(revision);
    // Before any computer lists its agents.
    _restoreSentMessages();
    // Signed in again: a removal the log reads from here on was made by another device. Not before
    // this line — the last Sign out by hand may still be reading its own removal back until the log
    // knows about this sign-in, which the line above just told it.
    _leftByHand = false;
    // Stays on the pre-navigation `bootstrapping` screen (main.dart) until the local state is
    // restored. A phone has no local service to start — the desktop's "Starting local service…"
    // was a sentence about somebody else's computer shown while this one read its own disk.
    _bootStatusMessage = 'Getting your machines…';
    notifyListeners();
    // Which agent to reopen is the first thing the phone's home screen asks for
    // and the last thing it can draw without, so the read starts no later than
    // here rather than when that screen mounts — several state-file operations
    // later, behind every one of their locks. A launch has already started it
    // (top of [bootstrap]); a sign-in in this run starts it here. See
    // [LastOpenedAgent.prefetch].
    lastOpenedAgent.prefetch();
    // Which computer's tabs to show (Settings ▸ Profile). Queued behind the record above on
    // purpose, and not awaited: nothing picks a tab before the desk's network read lands.
    unawaited(_loadMachineProfile());
    unawaited(_loadHarnessOsComputers());
    // No screen from the last run: the agent that record names is drawn as the skeleton until its
    // keyframe lands — see [KeptScreenStore]. What an earlier build kept of it on disk goes. Only in
    // the app, on the store's terms: a test never reaches the real cache directory.
    if (_keptScreenStore != null) {
      unawaited(KeptScreenStore.deleteLegacyFile());
    }
    // Before the machines, deliberately: the tiles are intent, they render as
    // "waiting for that machine" on their own, and each attaches as its machine
    // answers. Waiting for the machine list first would leave the window empty
    // for as long as the slowest one takes, and would hand the first-run
    // auto-pick a window in which the grid still looks empty.
    //
    // `dial` is not restored beside them: it describes a USB device plugged
    // into a desktop, which a phone has no port for, so the read could only
    // ever return the default it already holds.
    //
    // ⚠️ **The machine list is asked for HERE, not after the disk work, and that
    // ordering is the point.** A viewer reaches every machine over the network,
    // so `/api/machines` depends on nothing below it — yet it used to be the
    // last thing started, behind several exclusive locks on one state file. The
    // request now overlaps that disk work instead of queueing behind it, which
    // takes a whole HTTP round-trip off the stretch the phone spends saying
    // "Connecting to your computer…".
    //
    // ⚠️ The pool is built BEFORE the fetch is started, not after the restore
    // below. A returning list dials each machine through `_conn`, which reads
    // `_pool` and would throw on a null one — reachable only because this fetch
    // can now finish while the restore is still holding the file lock. It is
    // cheap and idempotent, and nothing it needs comes off disk.
    //
    // The failure is held rather than thrown: nothing awaits this future until
    // the end of the method, and an unhandled rejection in between would reach
    // the zone's error handler and be reported as a crash. It is re-raised at
    // that await, where the existing handler words it for the user and offers
    // the retry.
    _ensurePool();
    // The launch's machine first of all, from the hint read before the first frame.
    _preDialFromHint();
    final machineRefresh = StartupTrace.time<Object?>(
      'boot.refreshMachines',
      () async {
        try {
          await refreshMachines();
          return null;
        } catch (error) {
          return error;
        }
      },
    );
    // Dial last run's machines WHILE that fetch is in the air. The socket,
    // the relay and the E2EE handshake are the slowest part of the launch by
    // far, and none of them needed the fetch to have finished — only a
    // machine id, which the last run already wrote down.
    unawaited(_warmStartMachines());
    // Not awaited before the fetch above starts: the screen still wants to
    // appear as soon as the local state is restored, and these two now overlap.
    await StartupTrace.time('boot.restoreLocalState', _restorePaneLayout);
    if (!_authWorkCurrent(revision)) return;
    _bootStatusMessage = null;
    status = AppStatus.authenticated;
    notifyListeners();
    // The device log is joined NOW, not after the machine list or the profile: a read of it that
    // landed first (a push, a reconnect) would judge a just-signed-in phone by the old sign-in's
    // file, and the log has to know the sign-in is fresh before anything waits.
    _registerDeviceLog(revision);
    // With no machine connected nothing is pushed to this phone: the machine list is read again now
    // and then until one is ([_rereadMachinesWhileDeaf]), at its fast beat to begin with.
    _startDeafPoll();
    _quickenMachineReads();
    // Signed in. Display-name/avatar metadata is independent of machine
    // discovery and must not delay work.
    unawaited(_loadProfile());
    // The desk too: its tabs are what a swipe stays inside, and they are read
    // over REST rather than from any machine — so they can land before the
    // first machine has finished dialling.
    _desk.ensure();
    // The zoo the same way: the daemon on the chip is account state.
    zoo.ensure();
    try {
      // The request already in flight (above).
      final failure = await machineRefresh;
      if (failure != null) throw failure;
    } catch (error) {
      if (!_authWorkCurrent(revision)) return;
      _lastError = 'Could not load machines: ${describeApiError(error)}';
      _lastErrorRetryable = true;
    }
    if (_authWorkCurrent(revision)) notifyListeners();
  }

  /// Who is signed in, from the account. Shared by the boot path and by the
  /// retry path, because a profile the boot could not read is asked for again
  /// there — and a session that never learns its own account has an empty
  /// footer.
  Future<void> _loadProfile() {
    final pending = _profileInFlight;
    if (pending != null) return pending;
    final revision = _authRevision;
    late final Future<void> load;
    load = _readProfile(revision).whenComplete(() {
      if (identical(_profileInFlight, load)) _profileInFlight = null;
    });
    _profileInFlight = load;
    return load;
  }

  /// Saves the signed-in person's own account name (Profile, task #2655) and shows it at once; answers why it was
  /// refused, in one short line, or null once saved. As the desktop's (`setAccountName`, #2917).
  Future<String?> setAccountName(String name) async {
    final revision = _authRevision;
    try {
      final me = await api.updateMe(name: name);
      if (me == null || !_authWorkCurrent(revision)) return null;
      final profile = CurrentUserProfile.fromMe(me);
      // Another account's answer is not this one's name: the next profile read settles it.
      if (currentUser?.id != null && profile.id != currentUser?.id) return null;
      currentUser = profile;
      notifyListeners();
      return null;
    } on ApiException catch (error) {
      // A backend from before the route.
      if (error.status == 404) return 'Update Harness to change your name.';
      return error.message;
    } catch (_) {
      return 'Your name was not saved. Try again.';
    }
  }

  Future<void> _readProfile(int revision) async {
    try {
      final me = await api.me();
      if (!_authWorkCurrent(revision) || status != AppStatus.authenticated) {
        return;
      }
      if (me == null) {
        _profileNotRead(revision, null);
      } else {
        _profileFailures = 0;
        currentUser = CurrentUserProfile.fromMe(me);
        // Made by a sign-in in this run, or coming back to it.
        onboardingMeasurement.accountCreated(currentUser?.createdAt);
        // A sign-in by hand: the device log keeps which account it was made to.
        if (currentUser?.id case final id?) {
          unawaited(_deviceLog?.signedInAs(id));
        }
        notifyListeners();
      }
    } catch (error) {
      if (_authWorkCurrent(revision)) _profileNotRead(revision, error);
    }
  }

  Timer? _profileAgain;

  /// Reads of the profile that failed in a row: the first goes in the log.
  int _profileFailures = 0;

  /// A read that brought no account: asked for again, less often each time,
  /// from 5 seconds up to a minute. Nothing else asks while the machines are well.
  void _profileNotRead(int revision, Object? error) {
    if (_profileFailures == 0) {
      appLog.warn('auth', 'Account not read', error: error);
    }
    final wait = min(60, 5 << min(_profileFailures, 4));
    _profileFailures++;
    _profileAgain?.cancel();
    _profileAgain = Timer(Duration(seconds: wait), () {
      if (_disposed || !_authWorkCurrent(revision) || currentUser != null) {
        return;
      }
      unawaited(_loadProfile());
    });
  }

  /// The session went away while the app was already running — send the user to the signed-out screen with a
  /// reason, and stop the background work that can only fail from here.
  ///
  /// Cold start already handles this: [bootstrap] asks whether a session is kept. The hole this
  /// fills is the app that was ALREADY authenticated when the session disappeared underneath it —
  /// a relay socket finding it gone for good ([WsCredentialRevoked]).
  void _signedOutAtRuntime(String message) {
    if (status == AppStatus.unauthenticated) {
      return; // idempotent: several sources can race here
    }
    // ⚠️ A Sign out by hand is under way ([_leftByHand]): it clears the saved session before it
    // closes the sockets, and one dialling in between finds the session gone and says so. That is
    // the sign-out in progress, not news — answered here, it invalidated the auth work under that
    // sign-out, which then stopped halfway, and put "You were signed out" in front of the person
    // who had just pressed Sign out. The sign-out finishes the job itself.
    if (_leftByHand) return;
    _invalidateAuthWork();
    currentUser = null;
    signingIn = false;
    signInProvider = null;
    // The code was scanned into the session that just ended — see [logout].
    pendingPairing = null;
    pendingComputerSignIn = null;
    _clearDeviceNotices();
    _stopAccountTimers();
    _desk.reset();
    zoo.reset();
    _forgetLaunchHold();
    // Signed out from elsewhere: the kept screens go as on a sign-out here (see [logout]).
    _keptScreens.clear();
    _forgetScrollMemories();
    _keptScreenStore?.clear();
    unawaited(_pool?.closeAll());
    _pool = null;
    // ⚠️ **The account's machines go with it, as on a sign-out by hand ([_endSession]).** Kept,
    // the next sign-in — perhaps another account's — started on this account's list: it was not
    // empty, so no "Looking for your computers…", and this account's computers were drawn as the
    // next one's until its own fetch landed. The warm-start cache on disk went on naming them too,
    // and the next launch dialled them with the new session.
    _stopAllOfflineRetries();
    _stopAllAgentSyncTimers();
    _relaySaid.clear();
    // Reads [machineStates], so before it is emptied.
    _clearAllTurnActivity();
    machines = [];
    machineStates.clear();
    unawaited(_machineCache?.clear());
    sessionPreviews.clear();
    chatConversations.clear();
    sentMessages.clear();
    _modelChoices.clear();
    _commands.clear();
    agentNotices.reset();
    _accounts?.reset();
    _automaticSwitch?.reset();
    _forgetOlderUsage();
    expandedMachines.clear();
    selectedMachineId = null;
    // ⚠️ The saved session goes too. The socket that said so (a refresh refused, 4403) is the only
    // judge of it, and a session left on disk signed the NEXT launch straight back in — only to be
    // refused again, with the person never told why. Best effort, as [logout]'s own: a store that
    // cannot be written to must not surface as an unhandled error on the way out.
    unawaited(cliLogin.logout().catchError((Object _) {}));
    _lastError = message;
    _lastErrorRetryable = true;
    signedOutReason = _signedOutEnded;
    signedInThisRun = false;
    onboardingMeasurement.reset();
    welcomedMachines.clear();
    firstSessionLine = null;
    status = AppStatus.unauthenticated;
    notifyListeners();
  }

  /// A session was just saved: load everything behind the login screen. The
  /// one road in for every way of signing in.
  Future<void> _enterSignedIn(int revision) async {
    await _finishBootstrapSignedIn();
  }

  /// The phone's sign-in, first step: email [email] a one-time code. Throws the
  /// service's own reason ("Email is invalid") for the form to show. See
  /// `viewer/email_code_api.dart`.
  Future<void> sendLoginCode(String email) => viewer.emailLogin.sendCode(email);

  /// A sign-in attempt, counted as `sign_in` and under the welcome-screen button that started it:
  /// every outcome for a signed-out session that opted in, and a success once more under the
  /// account's own sharing ([OnboardingMeasurement.signedIn]).
  void Function(ProductOutcome) _measureSignIn(ProductFlow method) {
    final finish = productMeasurement.beginEach([ProductFlow.signIn, method]);
    final watch = Stopwatch()..start();
    var done = false;
    return (outcome) {
      finish(outcome);
      // Called again by each attempt's `finally`: only its first outcome is the attempt's.
      if (done) return;
      done = true;
      onboardingMeasurement.attempted(method, outcome);
      if (outcome == ProductOutcome.ok) {
        onboardingMeasurement.signedIn(method, watch.elapsed);
      }
    };
  }

  /// The phone's sign-in, second step: trade the emailed [code] for a session
  /// and go in.
  ///
  /// A wrong or expired code is thrown for the form to show beside the field —
  /// never raised to [lastError], which would put a second, generic error under
  /// the one the person is already reading. The login card stays up throughout:
  /// [signingIn] keeps it there (see `RootShell`), so the form keeps what was
  /// typed into it.
  Future<void> signInWithCode({
    required String email,
    required String code,
  }) async {
    final login = viewer.emailLogin;
    if (_disposed || signingIn) return;
    final measureSignIn = _measureSignIn(ProductFlow.signInEmail);
    final revision = _invalidateAuthWork();
    _closedHistory.clear();
    _lastError = null;
    signedOutReason = null;
    signingIn = true;
    notifyListeners();
    try {
      await login.signIn(email: email, code: code);
      if (!_authWorkCurrent(revision)) return;
      signedInThisRun = true;
      measureSignIn(ProductOutcome.ok);
      status = AppStatus.bootstrapping;
      notifyListeners();
      await _enterSignedIn(revision);
    } catch (_) {
      measureSignIn(ProductOutcome.failed);
      if (_authWorkCurrent(revision)) {
        status = AppStatus.unauthenticated;
      }
      rethrow;
    } finally {
      measureSignIn(
        _authWorkCurrent(revision)
            ? ProductOutcome.unknown
            : ProductOutcome.cancelled,
      );
      if (_authWorkCurrent(revision)) {
        signingIn = false;
        notifyListeners();
      }
    }
  }

  /// Sign in with the one-time code a signed-in computer's Add Phone QR
  /// carries — no email, no digits — and go in. Thrown and kept like
  /// [signInWithCode]: the welcome screen falls back to an emailed code.
  Future<void> signInWithScan(String code) async {
    final login = viewer.emailLogin;
    if (_disposed || signingIn) return;
    final measureSignIn = _measureSignIn(ProductFlow.signInScan);
    final revision = _invalidateAuthWork();
    _closedHistory.clear();
    _lastError = null;
    signedOutReason = null;
    signingIn = true;
    notifyListeners();
    try {
      await login.signInWithScan(code, label: phoneClientDescriptor().name);
      if (!_authWorkCurrent(revision)) return;
      signedInThisRun = true;
      measureSignIn(ProductOutcome.ok);
      status = AppStatus.bootstrapping;
      notifyListeners();
      await _enterSignedIn(revision);
    } catch (_) {
      measureSignIn(ProductOutcome.failed);
      if (_authWorkCurrent(revision)) {
        status = AppStatus.unauthenticated;
      }
      rethrow;
    } finally {
      measureSignIn(
        _authWorkCurrent(revision)
            ? ProductOutcome.unknown
            : ProductOutcome.cancelled,
      );
      if (_authWorkCurrent(revision)) {
        signingIn = false;
        notifyListeners();
      }
    }
  }

  /// Sign in with [provider]'s account — "Continue with Google", "Continue with Apple" — through
  /// the SSO page, opened in the app (`viewer/direct_login.dart`, `viewer/sign_in_browser.dart`),
  /// and go in.
  ///
  /// Thrown and kept like [signInWithCode], for the welcome screen to show — except a cancel
  /// ([cancelProviderSignIn]), which the person chose and needs no sentence.
  Future<void> signInWithProvider(SignInProvider provider) async {
    final login = viewer.login;
    if (_disposed || signingIn) return;
    final measureSignIn = _measureSignIn(switch (provider) {
      SignInProvider.google => ProductFlow.signInGoogle,
      SignInProvider.apple => ProductFlow.signInApple,
    });
    final revision = _invalidateAuthWork();
    _closedHistory.clear();
    _lastError = null;
    signedOutReason = null;
    signingIn = true;
    signInProvider = provider;
    notifyListeners();
    try {
      await login.login(
        provider: provider,
        onAuthorizeUrl: (url) =>
            unawaited(_openSignInPage(url, login, revision)),
      );
      // iOS takes its sheet down here; Android's Custom Tab is the person's to close.
      unawaited(closeSignInPage());
      if (!_authWorkCurrent(revision)) return;
      signedInThisRun = true;
      measureSignIn(ProductOutcome.ok);
      status = AppStatus.bootstrapping;
      notifyListeners();
      await _enterSignedIn(revision);
    } on SignInCancelled {
      measureSignIn(ProductOutcome.cancelled);
      unawaited(closeSignInPage());
      if (_authWorkCurrent(revision)) status = AppStatus.unauthenticated;
    } catch (_) {
      measureSignIn(ProductOutcome.failed);
      unawaited(closeSignInPage());
      if (_authWorkCurrent(revision)) status = AppStatus.unauthenticated;
      rethrow;
    } finally {
      measureSignIn(
        _authWorkCurrent(revision)
            ? ProductOutcome.unknown
            : ProductOutcome.cancelled,
      );
      if (_authWorkCurrent(revision)) {
        signingIn = false;
        signInProvider = null;
        notifyListeners();
      }
    }
  }

  /// The page [signInWithProvider] waits on, shown. One that cannot be shown ends that sign-in
  /// with the reason — it would otherwise wait out its timeout on a page nobody can see — and one
  /// the person closes ends it as a cancel ([DirectLogin.pageClosed]): the welcome screen is back
  /// as it was, with nothing to say. Either only while it is still the sign-in in flight: a later
  /// one is not this page's to end.
  Future<void> _openSignInPage(Uri url, DirectLogin login, int revision) async {
    bool inFlight() => _authWorkCurrent(revision) && signInProvider != null;
    try {
      await openSignInPage(
        url,
        onClosed: () {
          if (inFlight()) login.pageClosed();
        },
      );
    } catch (error) {
      debugPrint('signInWithProvider: could not open the sign-in page: $error');
      if (inFlight()) {
        login.cancel(
          const DirectAuthException(
            'Could not open the sign-in page. Check your connection and try again.',
          ),
        );
      }
    }
  }

  /// Stop the sign-in [signInWithProvider] is waiting on — the person closed the page, or chose
  /// another way in. The welcome screen settles back with nothing to report.
  void cancelProviderSignIn() {
    if (signInProvider == null) return;
    viewer.login.cancel();
  }

  /// The Sign out by hand under way, from the confirm to the welcome screen — see [logout].
  Future<void>? _signingOut;

  /// A Sign out by hand is under way: it takes a few seconds (the device log, the sockets) before
  /// the welcome screen comes up, and the screens that offer it say so meanwhile.
  bool get signingOut => _signingOut != null;

  /// Sign out by hand — Settings ▸ account ▸ Sign out. The welcome screen it lands on says nothing:
  /// the person knows why they are there.
  ///
  /// ⚠️ **One at a time: a second call joins the first.** The first can take up to 5 seconds with
  /// nothing on screen changing ([_endSession] waits on the device log), long enough to press Sign
  /// out again — and the second, finishing after the first, invalidated the auth work of a sign-in
  /// the person had started on the welcome screen meanwhile (Continue with Google, into the right
  /// account): dropped, with nothing said.
  Future<void> logout() {
    final running = _signingOut;
    if (running != null) return running;
    _leftByHand = true;
    late final Future<void> run;
    run = () async {
      try {
        await _endSession();
      } finally {
        if (identical(_signingOut, run)) {
          _signingOut = null;
          // A sign-out cut short (another sign-in or -out moved the session on) changes no status
          // of its own: whatever drew "Signing out…" is told it is over.
          if (!_disposed) notifyListeners();
        }
      }
    }();
    _signingOut = run;
    notifyListeners();
    return run;
  }

  /// Everything a sign-out does, whoever asked for it. [reason] is what the welcome screen says
  /// ([signedOutReason]): null when the person chose it.
  Future<void> _endSession({String? reason}) async {
    // First, before anything is waited for: what this person said is not sent once they sign out, and its audio goes with
    // the session (#5723, design §1).
    agentVoices.clear();
    VoiceInputController.forgetKeptTakes();
    // Chosen by the person, the sign-out is itself a step's end ("Not you? Sign out"): end the steps
    // it abandons, then send what is queued while the session can still send it — the queue goes
    // with the account.
    if (reason == null) {
      onboardingMeasurement.reset();
      await productMeasurement.sendBeforeSignOut();
    }
    // Signing out takes this phone's key out of the account's devices, while the sign-in still works
    // to say so. Best effort, and brief.
    if (_deviceLog case final log?) {
      try {
        await log.leave().timeout(const Duration(seconds: 5));
      } catch (_) {}
    }
    final revision = _invalidateAuthWork();
    signingIn = false;
    signInProvider = null;
    // A scanned code belongs to the session it was scanned into. Held past this,
    // the next sign-in — perhaps another account's — would spend it on the first
    // locked machine of that id and show a pairing error where its page
    // belongs. Not in [_invalidateAuthWork]: signing IN starts there too, and the
    // code is set before that sign-in on purpose (`phone_welcome.dart`). The same for a computer's
    // sign-in code: held for the sign-in it asked for, not the one after this.
    pendingPairing = null;
    pendingComputerSignIn = null;
    // What this account's computers said of their usage goes here, before the awaits below: a sign-in started meanwhile
    // ends this early, and must not inherit it. The messages too, which that sign-in reads from the phone's disk.
    _forgetOlderUsage();
    sentMessages.clear();
    _closedHistory.clear();
    // Best-effort and fire-and-forget: local state is cleared below regardless, but the saved
    // session goes too, so the NEXT launch doesn't silently sign back in without ever showing the
    // login screen.
    unawaited(cliLogin.logout());
    _stopAllOfflineRetries();
    _stopAllAgentSyncTimers();
    _relaySaid.clear();
    _forgetLaunchHold();
    _stopAccountTimers();
    // Tiles go, the saved layout stays: signing out and back in is the same
    // person at the same desk, and the file is only read once machines exist.
    await _closeAllPanes(persist: false);
    if (!_authWorkCurrent(revision)) return;
    _closedHistory.clear();
    await _pool?.closeAll();
    if (!_authWorkCurrent(revision)) return;
    _pool = null;
    _clearAllTurnActivity();
    // The desk belongs to the account, not to the phone: its tabs go with the
    // session, writes this phone never managed to send included.
    _desk.reset();
    // The zoo is the account's too.
    zoo.reset();
    individualArt.reset();
    currentUser = null;
    machines = [];
    machineStates.clear();
    // ⚠️ The warm-start cache is this account's machine ids, so it goes with the
    // session. Left behind, the next launch would dial the previous account's
    // machines before its own fetch could say they are not its own — reaching
    // for computers the person signing in may have no relationship to at all.
    // Not awaited: sign-out must not wait on a disk write, and the cache is only
    // ever read after a sign-in that this clears the way for.
    unawaited(_machineCache?.clear());
    // The kept screens are this account's terminals — they go with it, as the cache does.
    _keptScreenStore?.clear();
    sessionPreviews.clear();
    chatConversations.clear();
    // Again: the terminals took their time to close, and one may have been sent, or said, meanwhile.
    sentMessages.clear();
    agentVoices.clear();
    _modelChoices.clear();
    _commands.clear();
    agentNotices.reset();
    _accounts?.reset();
    _automaticSwitch?.reset();
    // Again: a page still open may have asked for it while the terminals closed.
    _forgetOlderUsage();
    // The account's device notices go with it: the next sign-in may be another account's, and what
    // is still pending comes back from its own log once it registers.
    _clearDeviceNotices();
    expandedMachines.clear();
    selectedMachineId = null;
    signedOutReason = reason;
    signedInThisRun = false;
    onboardingMeasurement.reset();
    welcomedMachines.clear();
    firstSessionLine = null;
    status = AppStatus.unauthenticated;
    notifyListeners();
  }

  /// Forget the new devices of the account that just left, and make a read of
  /// its `pending` that is still in flight drop its result: the next sign-in may be another account's.
  void _clearDeviceNotices() {
    _pendingSyncGen++;
    newDevices.clear();
    _removalsAsked.clear();
    _closedHere.clear();
    _deviceListFrozen = false;
    _deviceListTooMany = false;
  }

  /// What an account leaving takes with it: the refusals being settled, the machine list re-read
  /// while deaf, and when each machine last swapped trust groups (the next account's swap is its own).
  void _stopAccountTimers() {
    _forgetAllTrustSettles();
    _stopDeafPoll();
    _groupSyncedAt.clear();
    _keyWatch?.cancel();
    _keyWatch = null;
  }

  void _onLocalFailure(String machineId, int code, String reason) {
    final machine = machineStates[machineId];
    if (machine == null || code != 4404) return;
    // A refusal for want of trust is usually only early: this phone's key not yet in the account's
    // device log, or the machine not yet in this phone's copy of it — a computer signed in after the
    // phone was. That is settled first ([_settleTrust]), while the machine keeps showing as
    // connecting; only a refusal that outlasts it locks it. Not for a machine a scanned
    // code waits for: its pairing screen is the way in, at once.
    if (_deviceLog != null &&
        (reason == 'NO_PEER_LINK' || reason == 'E2E_DENIED') &&
        pendingPairing?.machineId != machineId) {
      if ((_trustRounds[machineId] ?? 0) < _trustSettleRounds) {
        if (_trustSettling.add(machineId)) {
          unawaited(_settleTrust(machineId, reason));
        }
        return;
      }
      if (!machine.needsLink) {
        appLog.info(
          'link',
          '${_shortId(machineId)} still refused ($reason) after the device list was checked',
        );
      }
    }
    // A machine the account's device key log names may simply not have read it yet: read it again;
    // a machine it pins is dialled again as soon as it lands.
    if (_deviceLog case final log?) unawaited(log.refresh());
    _markNeedsLink(machine, reason);
  }

  void _markNeedsLink(MachineState machine, String reason) {
    // No trust between this phone and the machine: its page says why. Nothing is polled: it is dialled
    // again when the account's list changes, a scanned code links it, or its Try again is pressed.
    // What its page said before stands until [_awaitMachineKey] knows better.
    if (!machine.needsLink) machine.linkAsk = null;
    machine.needsLink = true;
    machine.agentLoadStatus = AgentLoadStatus.needsLink;
    launchMeasurement?.waiting(LaunchWait.locked);
    unawaited(
      _awaitMachineKey(
        machine,
        reason,
      ).whenComplete(() => _endLinkRetry(machine.machine.machineId)),
    );
    // …unless the log already vouches for it and this phone's key is new to it: then the machine
    // has only not read that key yet — see [_redialOnceVouched].
    unawaited(_redialOnceVouched(machine.machine.machineId));
    // A 4404 can also arrive MID-SESSION ("peer revoked trust" in the CLI's
    // remoteRelay.ts) with terminals open on this machine. The disconnect
    // that follows deliberately no longer marks the node offline (see the
    // onStatus branch in _ensurePool), so the tiles have to be told here
    // instead — otherwise they keep rendering as live until a heartbeat
    // fails, and nothing records what to reattach once the machine is linked
    // again.
    _markSessionsUnreachable(machine, 'This machine is no longer linked.');
    notifyListeners();
  }

  // -- a refusal for want of trust ([_onLocalFailure]) ---------------------------------------------

  /// How many refusals of each machine were settled since it last connected, and the ones under way —
  /// each with what ends its wait early (a pin landing: [_redialNewlyTrusted]).
  final Map<String, int> _trustRounds = {};
  final Set<String> _trustSettling = {};
  final Map<String, Completer<void>> _trustWakes = {};
  static const _trustSettleRounds = 2;

  /// How long one settling round waits for the machine's key to land before dialling again: two
  /// rounds, about fifteen seconds, before the machine reads locked.
  @visibleForTesting
  Duration trustSettleRound = const Duration(milliseconds: 7500);

  /// How long a machine that denied this phone's key gets to read the account's log again (its CLI
  /// does on a hello from a key it does not know) before the first hello is said again.
  @visibleForTesting
  Duration trustDeniedWait = const Duration(seconds: 1);

  /// Hears every [_redial], for a test with no pool to dial through.
  @visibleForTesting
  void Function(String machineId)? onRedialForTest;

  /// The first eight characters of a machine id — enough to tell an account's machines apart in
  /// a log line.
  static String _shortId(String id) => id.length > 8 ? id.substring(0, 8) : id;

  /// One round of settling [machineId]'s refusal ([reason]: `NO_PEER_LINK`, no key here for it, or
  /// `E2E_DENIED`, the machine does not know this phone's): put this phone into the account's device
  /// log and read it, then dial again — at once when the machine's key just landed, after a moment for
  /// a machine that has to read the log itself. A frozen log can settle nothing: it reads locked at once.
  Future<void> _settleTrust(String machineId, String reason) async {
    final log = _deviceLog;
    if (log == null) return;
    final revision = _authRevision;
    final round = _trustRounds[machineId] = (_trustRounds[machineId] ?? 0) + 1;
    final wake = _trustWakes[machineId] = Completer<void>();
    final short = _shortId(machineId);
    bool current() =>
        !_disposed &&
        _authWorkCurrent(revision) &&
        identical(_trustWakes[machineId], wake) &&
        machineStates.containsKey(machineId);
    final started = Stopwatch()..start();
    try {
      final registration = await log.ensureRegistered().timeout(
        trustSettleRound,
        onTimeout: () => DeviceLogRegistration.missing,
      );
      if (!current()) return;
      if (registration == DeviceLogRegistration.frozen) {
        appLog.info(
          'link',
          '$short refused ($reason): the device list is frozen',
        );
        // The machine's page says so (deviceListNeedsReview), from the listing.
        unawaited(_syncPendingDevices());
        _trustRounds[machineId] = _trustSettleRounds;
        _endTrustSettle(machineId);
        final machine = machineStates[machineId]!
          ..connectionStatus = ConnectionStatus.disconnected;
        _markNeedsLink(machine, reason);
        return;
      }
      // Taken out, or only the person's link lets its new key in: nothing to wait for.
      if (await _linkAskOf(machineId) case final ask?) {
        if (!current()) return;
        appLog.info('link', '$short refused ($reason): ${ask.name}');
        _trustRounds[machineId] = _trustSettleRounds;
        _endTrustSettle(machineId);
        final machine = machineStates[machineId]!
          ..connectionStatus = ConnectionStatus.disconnected;
        _markNeedsLink(machine, reason);
        return;
      }
      if (!current()) return;
      if (registration == DeviceLogRegistration.registered) {
        appLog.info(
          'link',
          '$short refused ($reason): this phone joined the device list',
        );
      }
      final pinned = await _holdsMachineKey(machineId);
      if (!current()) return;
      if (reason == 'E2E_DENIED' || !pinned) {
        final rest = trustSettleRound - started.elapsed;
        final wait = reason == 'E2E_DENIED' && round == 1
            ? trustDeniedWait
            : rest.isNegative
            ? Duration.zero
            : rest;
        await Future.any([Future<void>.delayed(wait), wake.future]);
        if (!current()) return;
      }
      final now = pinned || await _holdsMachineKey(machineId);
      if (!current()) return;
      appLog.info(
        'link',
        '$short refused ($reason): ${now ? 'pinned' : 'no key yet'}, dialling again (round $round)',
      );
      _endTrustSettle(machineId);
      _redial(machineId);
    } finally {
      // However the round ended, a machine no longer being settled can be settled again.
      if (identical(_trustWakes[machineId], wake)) _endTrustSettle(machineId);
    }
  }

  void _endTrustSettle(String machineId) {
    _trustSettling.remove(machineId);
    final wake = _trustWakes.remove(machineId);
    if (wake != null && !wake.isCompleted) wake.complete();
  }

  /// [machineId] connected, or the account is left: its refusals start counting again.
  void _forgetTrustSettle(String machineId) {
    _trustRounds.remove(machineId);
    _endTrustSettle(machineId);
  }

  void _forgetAllTrustSettles() {
    for (final machineId in [..._trustRounds.keys, ..._trustSettling]) {
      _forgetTrustSettle(machineId);
    }
  }

  Future<bool> _holdsMachineKey(String machineId) async {
    try {
      return await viewer.keys.peer(machineId) != null;
    } catch (_) {
      return false;
    }
  }

  /// Re-reads the log while a machine waits for its key to land ([MachineState.awaitingKey]), in
  /// case its `device_keys_changed` reaches nobody, and turns the machine to its page once
  /// the wait is over. Null while no machine waits.
  Timer? _keyWatch;

  @visibleForTesting
  Duration keyWatchEvery = const Duration(seconds: 10);

  /// A machine just refused for want of trust ([_markNeedsLink]) whose key the log does not hold:
  /// most likely one that signed in a moment ago and has not put its key in yet (its daemon could
  /// not reach the backend: Intern 3 on a slow Wi-Fi, 2026-11-03). It reads as connecting, and the
  /// log is read again until the key lands ([_redialNewlyTrusted] dials it then) or
  /// [MachineState.keyAwaitLimit] runs out. A machine whose key the log holds refused this phone
  /// for another reason: its page says it.
  Future<void> _awaitMachineKey(MachineState machine, String reason) async {
    final machineId = machine.machine.machineId;
    if (await _askFromLog(machine)) return;
    final held = await _holdsMachineKey(machineId);
    if (_disposed || !machine.needsLink) return;
    machine.linkAsk = held ? _refusalAsk(reason) : null;
    notifyListeners();
    if (_deviceLog == null || held) return;
    // Kept across refusals: the wait is from the first, not reset by every redial.
    machine.keyAwaitedSince ??= DateTime.now();
    _armKeyWatch();
    notifyListeners();
  }

  /// What a computer whose key is held here says by refusing with [reason].
  static LinkAsk? _refusalAsk(String reason) => switch (reason) {
    'E2E_DENIED' => LinkAsk.refused,
    'E2EE_WELCOME_INVALID' => LinkAsk.otherCode,
    _ => null,
  };

  /// [machineId]'s row on the account's list while that holds it back; null when it does not, or the
  /// list can't be read.
  Future<DeviceLogRow?> _waitingRowOf(String machineId) async {
    try {
      return (await deviceListing()).members
          .where((r) => r.waits && r.member.machineId == machineId)
          .firstOrNull;
    } catch (_) {
      return null;
    }
  }

  /// Whether the account's list has a key for [machineId]; true when it can't be read.
  Future<bool> _onList(String machineId) async {
    try {
      return (await deviceListing()).members.any(
        (r) => r.member.kind == 'machine' && r.member.machineId == machineId,
      );
    } catch (_) {
      return true;
    }
  }

  Future<LinkAsk?> _linkAskOf(String machineId) async {
    try {
      final log = _deviceLog;
      if (log == null) return null;
      final ask = await log.linkAsk(machineId);
      // With no room, a scan would not link one unlinked here either.
      if (ask != null && ask != LinkAsk.notLinked) return ask;
      return await log.hasRoom(machineId) ? ask : LinkAsk.noRoom;
    } catch (_) {
      return null;
    }
  }

  /// Has [machine]'s page say what the log says of it ([ViewerDeviceLog.linkAsk]); false when that is
  /// nothing.
  Future<bool> _askFromLog(MachineState machine) async {
    final machineId = machine.machine.machineId;
    final row = await _waitingRowOf(machineId);
    // Removed here, it waits for its link by the person's own word.
    final ask = row != null
        ? (row.removed ? LinkAsk.notLinked : LinkAsk.setUpAgain)
        : machine.removedHere && !await _onList(machineId)
        ? LinkAsk.removed
        : await _linkAskOf(machineId);
    if (_disposed || !machine.needsLink) return false;
    machine.waitingRow = row;
    if (ask == null) {
      if (machine.linkAsk == LinkAsk.noRoom ||
          machine.linkAsk == LinkAsk.notLinked) {
        machine.linkAsk = null;
        notifyListeners();
      }
      return false;
    }
    _setLinkAsk(machine, ask);
    notifyListeners();
    return true;
  }

  void _setLinkAsk(MachineState machine, LinkAsk ask) {
    if (ask == LinkAsk.removed) {
      if (machine.linkAsk != ask) machine.keyAwaitedSince = DateTime.now();
      _armKeyWatch();
    } else {
      machine.keyAwaitedSince = null;
    }
    machine.linkAsk = ask;
  }

  /// Says that a computer was removed, over whichever page is up (`phone/phone_shell.dart`).
  void Function(String line)? onMachineRemoved;

  /// The computers whose line a removal made here closed, by the key it takes out, until the account
  /// has it ([removeDevice]).
  final Map<String, MachineState> _closedHere = {};

  /// [machineId] left the account and its key is trusted here no more: its line ends at once, and
  /// what is open on it with it. The line's session was made with that key, so nothing else ends it.
  void _machineTakenOut(String machineId, {required String? removing}) {
    final machine = machineStates[machineId];
    if (_disposed || machine == null) return;
    final open = !machine.needsLink;
    // What was said of the key before this one is over.
    if (open) machine.linkAsk = null;
    // Flagged before its socket goes, as [unlinkMachine] does.
    machine
      ..takenOut = true
      ..needsLink = true
      ..agentLoadStatus = AgentLoadStatus.needsLink;
    if (removing == null) _setLinkAsk(machine, LinkAsk.removed);
    _forgetTrustSettle(machineId);
    unawaited(
      connectionForTest?.call(machineId).close() ??
          _pool?.closeMachine(machineId),
    );
    _sharedAgents.computerGone(machineId);
    _markSessionsUnreachable(
      machine,
      removing == null
          ? _removedLine(machine)
          : 'This phone is no longer linked.',
    );
    notifyListeners();
    if (!open) return;
    if (removing == null) {
      onMachineRemoved?.call(_removedLine(machine));
    } else {
      _closedHere[removing] = machine;
    }
  }

  static String _removedLine(MachineState machine) =>
      '${machine.machine.displayName} was removed from your account.';

  void _sayClosedHere(String pub, {required bool removed}) {
    final machine = _closedHere.remove(pub);
    if (machine == null || !removed) return;
    if (machine.needsLink && machine.linkAsk == null) {
      _setLinkAsk(machine, LinkAsk.removed);
    }
    onMachineRemoved?.call(_removedLine(machine));
  }

  /// Starts [_keyWatch] unless it runs already — or the app is in a pocket, where nobody is looking
  /// ([handleAppPaused]): [handleAppResumed] starts it then ([_resumeBackgroundPolls]).
  void _armKeyWatch() {
    if (_pausedAt != null) return;
    _keyWatch ??= Timer.periodic(keyWatchEvery, (_) => _watchAwaitedKeys());
  }

  void _watchAwaitedKeys() {
    var waiting = false;
    for (final state in machineStates.values) {
      if (state.keyAwaitedSince == null) continue;
      if (!state.needsLink) {
        state.keyAwaitedSince = null;
        continue;
      }
      if (state._keyMayCome) waiting = true;
    }
    if (waiting) {
      unawaited(_deviceLog?.refresh());
    } else {
      _keyWatch?.cancel();
      _keyWatch = null;
    }
    // Every tick: the one past the limit is what turns a machine from connecting to locked.
    if (!_disposed) notifyListeners();
  }

  /// Dial [machineId] again from scratch: a refused connection is closed for good, so it is closed
  /// and replaced.
  void _redial(String machineId) {
    final machine = machineStates[machineId];
    if (machine == null) return;
    onRedialForTest?.call(machineId);
    unawaited(_pool?.closeMachine(machineId));
    _connectMachine(machine);
  }

  /// The token a viewer's relay socket dials with.
  Future<String> _socketToken(bool force, String? failedToken) =>
      // Only a session that is gone for good may sign the person out — see
      // [WsCredentialRevoked]. An outage fails the refresh too, and is retried.
      viewer.auth
          .accessToken(force: force, failedToken: failedToken)
          .onError<DirectAuthException>(
            (error, _) => throw WsCredentialRevoked(error.message),
            test: (error) => error.signedOut,
          );

  /// Where the phone's voice takes stream (#5723): this account's backend, signed as its sockets
  /// are. The route is read at each take, so a changed server is the one the next take goes to.
  VoiceStreamDial get voiceStream => _voiceStream;
  late final VoiceStreamDial _voiceStream = (
    url: (lang) => voiceStreamUrl(
      wsBaseUrl: config.wsBaseUrl,
      autonomousEnv: _autonomousEnv,
      lang: lang,
    ),
    token: _socketToken,
    connect: ioVoiceSocket,
  );

  /// [_socketToken], for a test: the pool that asks for it dials for real.
  @visibleForTesting
  Future<String> socketTokenForTest({
    bool force = false,
    String? failedToken,
  }) => _socketToken(force, failedToken);

  void _ensurePool() {
    if (_pool != null) return;
    _pool = WsPool(
      wsBaseUrl: config.wsBaseUrl,
      autonomousEnv: _autonomousEnv,
      accessTokenProvider: _socketToken,
      // Which release, and whether a debug or simulator build, goes in the socket's query. A test dials
      // as itself, with a fake channel, and says neither.
      clientBuild: kIsWeb || kUnderTest ? null : runningClientBuild,
      relayCodecs: viewer.relayCodecs,
      transportPlugins: viewer.transportPlugins,
      onAuthFailure: _signedOutAtRuntime,
      onLocalFailure: _onLocalFailure,
      onEvent: _handleEvent,
      onStatus: _onConnectionStatus,
    );
  }

  /// What a machine's socket coming up, dropping or re-dialling does to the model.
  void _onConnectionStatus(String machineId, ConnectionStatus nextStatus) {
    final machine = machineStates[machineId];
    if (machine == null) return;
    // A refusal being settled against the device log ([_settleTrust]) is still connecting.
    final settling =
        nextStatus == ConnectionStatus.disconnected &&
        _trustSettling.contains(machineId);
    _measureConnection(
      machineId,
      settling ? ConnectionStatus.connecting : nextStatus,
      ProductFlow.remoteConnect,
    );
    // A socket retries only once a dial ended without the machine's welcome (`WsConn`).
    if (nextStatus == ConnectionStatus.reconnecting &&
        !machine.needsLink &&
        _nodeOnlineFromStatus(machine.machine.status) == true) {
      launchMeasurement?.waiting(LaunchWait.connectFailed);
    }
    productConnections.status(
      machineId,
      connecting:
          settling ||
          nextStatus == ConnectionStatus.connecting ||
          nextStatus == ConnectionStatus.reconnecting,
      connected: nextStatus == ConnectionStatus.connected,
      failed: machine.needsLink || machine.nodeOnline == false,
    );
    final wasUp = machine.connectionStatus == ConnectionStatus.connected;
    machine.connectionStatus = settling
        ? ConnectionStatus.connecting
        : nextStatus;
    // Whatever is said after a line was up tells that it ended: one given back is heard no more once another is taken
    // in its place ([WsPool.connFor]). Not before the status is set: a chat asks for its page as it hears this.
    if (wasUp) chatConversations.outOfHearing(machineId);
    if (kTypingTrace) {
      typingEvent('link ${_shortId(machineId)} → ${nextStatus.name}');
    }
    if (nextStatus == ConnectionStatus.connected) {
      // Just up is proof enough, but not in a pocket, where it can die again unseen: the return
      // asks it ([_proveLines]).
      machine._unproved = _pausedAt == null ? null : _Unproved(syncClock());
      // The first computer to answer ends the launch.
      launchMeasurement?.ready();
      _refreshDeviceLogAfterReconnect();
      machine.needsLink = false;
      machine.linkAsk = null;
      machine.waitingRow = null;
      machine.takenOut = false;
      machine.removedHere = false;
      machine.keyAwaitedSince = null;
      _endLinkRetry(machineId);
      // Let in: a later refusal is a new story ([_redialOnceVouched], [_settleTrust]).
      _vouchedRedials.remove(machineId);
      _forgetTrustSettle(machineId);
      // A relay socket reports `connected` only after the machine's welcome
      // proved the link (`WsConn._markReady`), so a code held to pair this
      // machine has nothing left to do. Kept, it would be spent the next time
      // the machine locks — an unlink, say — in place of its page.
      if (pendingPairing?.machineId == machineId) pendingPairing = null;
      // Route through _applyNodeStatus (not just `machine.nodeOnline = true`) for every machine,
      // not only the local one — a successful select IS the machine being reachable again, and
      // this is what lets a pending agent (captured below on disconnect) reattach automatically
      // instead of leaving the user stuck on the empty "select a machine" placeholder.
      unawaited(_applyNodeStatus(machine, true, isNewLine: true));
      unawaited(_loadMachineData(machine, force: true));
      // `desk_changed` reaches the phone only over a machine's relay socket, so
      // one sent while no socket was up may have reached nobody. Another machine
      // connected already carried it. In a pocket the return reads it
      // ([handleAppResumed]). A half-open socket still says connected after a
      // dead network: only one the relay was heard on within the silence
      // watch's window ([silenceBeforeProbe]) counts as carrying pushes.
      final now = syncClock();
      final pushesUp = machineStates.values.any((other) {
        if (other == machine ||
            other.connectionStatus != ConnectionStatus.connected) {
          return false;
        }
        final heard = _heldConnection(other.machine.machineId)
            ?.lastHeardOverRelayAt;
        return heard != null &&
            !heard.isAfter(now) &&
            now.difference(heard) < silenceBeforeProbe;
      });
      if (_pausedAt == null && !pushesUp) unawaited(_desk.refresh());
      _startAgentSyncTimer(machineId);
      // A session came up: the moment to compare trust groups with this machine.
      unawaited(_syncGroup(machineId));
    } else if (nextStatus == ConnectionStatus.reconnecting ||
        nextStatus == ConnectionStatus.disconnected) {
      // A dial that failed is a turn spent: the next machine need not wait out its limit.
      _endReleaseTurn(machineId, 'dial failed');
      // Pushes sent while this socket is down reach nobody: the list is no longer current.
      machine.agentsListedAt = null;
      _stopAgentSyncTimer(machineId);
      // Said here too: a dial that fails takes a chat's first read with it, which the next line owes, and a refused
      // select sets the status with no word to the chats.
      chatConversations.outOfHearing(machineId);
      // The marks of who works stand as they stood, each until its clock runs out, for the next line's
      // first list to confirm or end ([_readWork]). What an agent asks stands too, until that line says
      // which questions are open (`commander_questions_open`).
      machine._work = _LineWork(machine.processingAgentIds);
      machine.pendingProcessingSessions.clear();
      // Same reasoning as above, mirrored: capture pendingOfflineAgentId from the currently-open
      // terminal (if any) so the connected branch above can reattach it, for every machine — this
      // used to be local-only, which is why a remote machine's terminal never came back on its own
      // after `harness start` on that machine, even though the guide screen promised it would.
      //
      // NOT while the machine is unlinked. NO_PEER_LINK is a lookup failing in a peer table
      // before anything is dialled, so that close says nothing about whether the OTHER computer is
      // up — our socket never reaches it. needsLink is set by onLocalFailure, which runs before
      // this branch for 4404 (see WsConn._onDone).
      //
      // ⚠️ And the machine is not marked offline. The socket is the phone's own line to the
      // relay — backgrounding the app drops it, and so does a tunnel — and losing it says nothing
      // about the machine at the other end, which `node_status`, `/api/machines` and a timed-out
      // request still report. Read as offline, every return to the app flashed "Offline" and
      // threw the pager away. The streams on it are dead all the same: told so, and put back once
      // the socket is.
      if (!machine.needsLink && !settling) {
        _markSessionsUnreachable(machine, 'Connection lost. Reconnecting…');
      }
    }
    notifyListeners();
  }

  /// One tick of the agent-list safety net ([_syncAgentsIfChanged]), which the
  /// app itself only reaches through its [agentSyncInterval] timer.
  @visibleForTesting
  Future<void> syncAgentsForTest(String machineId) async {
    final machine = machineStates[machineId];
    if (machine == null) return;
    await _syncAgentsIfChanged(machine);
  }

  @visibleForTesting
  void connectionStatusForTest(String machineId, ConnectionStatus status) =>
      _onConnectionStatus(machineId, status);

  /// The machine list is being fetched and there is nothing to show meanwhile.
  ///
  /// Only the FIRST fetch sets it: a refresh over a list already on screen
  /// keeps that list up (the rows are still true, just not from a moment ago)
  /// and reports nothing. The rail reads this to tell "loading" from "no
  /// machines", which an empty list alone cannot say.
  bool machinesLoading = false;

  /// The sign-in ([_authRevision]) whose machine list has been asked for at least once — answered
  /// or failed. From then on the list is what the account HAS, empty included.
  ///
  /// ⚠️ **"The first fetch", and not "a fetch over an empty list".** An account with no computer
  /// yet has an empty list after every fetch, so every refresh used to raise [machinesLoading] —
  /// and the phone's "Waiting for your computer…" page (`phone/welcome/connect_computer.dart`),
  /// which refreshes every 5 seconds, was swapped for "Looking for your computers…" by the home
  /// screen each time and built again from scratch: a flash every 5 seconds, a scan's result
  /// dropped with the page that started it. Keyed to the sign-in, so the next one starts over.
  int? _machinesFetchedFor;

  /// The sign-in whose machine list has come back from the account — unlike [_machinesFetchedFor],
  /// not set by a fetch that failed.
  int? _machinesAnsweredFor;

  /// Whether this sign-in's machine list has come back at least once, empty or not: from then on a
  /// machine missing from [machines] is one the account does not have, not one still on its way.
  ///
  /// ⚠️ An empty [machines] cannot say this alone — it is also what a list not asked for yet looks
  /// like. The home screen read "empty" as "not answered" and held the agent of a previous run (a
  /// record never cleared, `core/last_opened_agent.dart`) as still coming: an account with no
  /// computer — a first sign-in on a phone used before, another account's agent remembered — sat
  /// on "Connecting to your computer…" for the whole 30-second restore wait (`AgentHome`).
  bool get machinesAnswered => _machinesAnsweredFor == _authRevision;

  Future<void> refreshMachines() async {
    final revision = _authRevision;
    if (!_authWorkCurrent(revision)) return;
    // Beside the account's own list, never ahead of it: a slow shares read holds nothing back.
    unawaited(_readShares(revision));
    if (machines.isEmpty &&
        !machinesLoading &&
        _machinesFetchedFor != revision) {
      machinesLoading = true;
      notifyListeners();
    }
    try {
      await _refreshMachines(revision);
      if (_authWorkCurrent(revision) && _machinesAnsweredFor != revision) {
        _machinesAnsweredFor = revision;
        // The list's own notify came before this was set. The first fetch notifies again below
        // (dropping [machinesLoading]); one that answers only after an earlier failure does not.
        if (!machinesLoading) notifyListeners();
      }
    } catch (_) {
      if (_authWorkCurrent(revision)) {
        launchMeasurement?.waiting(LaunchWait.listFailed);
      }
      rethrow;
    } finally {
      if (_authWorkCurrent(revision)) _machinesFetchedFor = revision;
      // Said out loud: the list's own notify fires before this, so a flag
      // dropped silently here would leave the rail on its placeholders.
      if (_authWorkCurrent(revision) && machinesLoading) {
        machinesLoading = false;
        notifyListeners();
      }
    }
  }

  /// Tell the device log who is signed in, once per sign-in, synchronously (see
  /// [ViewerDeviceLog.beginSignIn]); [_registerDeviceLog] then finds it done.
  void _beginDeviceLogSignIn(int revision) {
    if (_deviceLogBegun == revision) return;
    _deviceLogBegun = revision;
    _deviceLog?.beginSignIn(fresh: viewer.auth.consumeFreshSignIn());
  }

  /// The account's device key log: this phone's key joins it (an existing sign-in too, from
  /// before the log existed), and every machine it names is reached with nothing to enter. Once per
  /// sign-in, the moment the app is authenticated ([_finishBootstrapSignedIn]) — before the machine
  /// list and the profile, and not waiting for either. Which account the log belongs to is a local
  /// fact the log keeps itself ([_beginDeviceLogSignIn]), never something the backend says, so
  /// there is nothing to read first.
  void _registerDeviceLog(int revision) {
    if (!_authWorkCurrent(revision) ||
        status != AppStatus.authenticated ||
        _deviceLogRegistered == revision) {
      return;
    }
    _deviceLogRegistered = revision;
    final log = _deviceLog;
    if (log == null) return;
    // Normally already begun at the top of [_finishBootstrapSignedIn]; a no-op then.
    _beginDeviceLogSignIn(revision);
    // Through [_registerDevice], which holds [deviceTrustSettling] while it runs and stamps the
    // moment a machine the log vouches for may still not have read this key ([_redialOnceVouched]).
    unawaited(_registerDevice(log, revision));
  }

  Future<void> _refreshMachines(int revision) async {
    // No machine is "this computer" to a viewer, which has no local CLI: every one — even the one
    // it runs on — is reached through the relay.
    final list = await _fetchMachines();
    if (!_authWorkCurrent(revision)) return;
    machines = list
        .where((machine) => machine.authMode == MachineAuthMode.remote)
        .toList();
    // Before anything below dials: a shared row naming one of these gives way to it.
    _ownListedFor = revision;
    _applySharedMachines();
    // A wait for a computer that an earlier launch left open, with the computer now here.
    if (machines.isNotEmpty) unawaited(onboardingMeasurement.computersSeen());
    // What this launch's wait for a computer is up against, as the list says.
    if (machines.isEmpty) {
      launchMeasurement?.waiting(LaunchWait.noComputer);
    } else if (machines.every(
      (machine) => _nodeOnlineFromStatus(machine.status) == false,
    )) {
      launchMeasurement?.waiting(LaunchWait.offline);
    }
    final visible = machines.map((machine) => machine.machineId).toSet();
    // A code scanned for a machine this account does not have can never be
    // spent: the pairing screen waits for that machine to show up locked.
    if (pendingPairing case final pending?
        when !visible.contains(pending.machineId)) {
      pendingPairing = null;
    }
    for (final entry in machineStates.entries) {
      if (!visible.contains(entry.key)) {
        _clearMachineActivity(entry.value);
        _stopOfflineRetry(entry.key);
        _stopAgentSyncTimer(entry.key);
        // ⚠️ The SOCKET goes too, not just the bookkeeping above. Dropping the
        // state alone left the pool holding a live connection to a machine
        // nothing referred to any more — it kept dialling and reconnecting for
        // the rest of the session, with `_onConnectionStatus` discarding every
        // event because the state it looks up no longer exists.
        //
        // Reachable before [_warmStartMachines] only when a machine left the
        // account between two refreshes; reachable on every launch now, because
        // the warm start dials from a cache that can name a machine this fetch
        // does not return. Same fix either way.
        unawaited(_pool?.closeMachine(entry.key));
      }
    }
    machineStates.removeWhere((id, _) {
      if (visible.contains(id)) return false;
      _accounts?.machineGone(id);
      sentMessages.machineGone(id);
      agentVoices.machineGone(id);
      return true;
    });
    // One that left while the app was closed has no state here to go.
    _onceSentRestored(() {
      final listed = {for (final machine in machines) machine.machineId};
      for (final (:machineId, agentId: _) in sentMessages.unseen) {
        if (!listed.contains(machineId)) sentMessages.machineGone(machineId);
      }
    });
    for (final machine in machines) {
      final isNew = !machineStates.containsKey(machine.machineId);
      final state = machineStates.update(
        machine.machineId,
        (state) => state..machine = machine,
        ifAbsent: () => MachineState(machine),
      );
      final reportedOnline = _nodeOnlineFromStatus(machine.status);
      if (reportedOnline != null &&
          (state.nodeOnline == null || state.nodeOnline != reportedOnline)) {
        unawaited(_applyNodeStatus(state, reportedOnline));
      }
      // The launch's machine may already be dialled with no state to report to — when this fetch
      // beats the cache parse it was dialled ahead of. See [_adoptConnection].
      if (isNew) _adoptConnection(state);
    }
    // A machine come or gone changes how often the deaf poll reads — one asleep or several.
    _retuneDeafPoll();
    _autoConnectAndLoadMachines();
    // The list that just landed is what the NEXT launch starts from. Never
    // awaited: it is a hint for a future run and must not add a disk write to
    // the one a person is waiting on right now.
    final cache = _machineCache;
    if (cache != null) _writeMachineCache(cache);
    notifyListeners();
  }

  /// The machines other accounts share harnesses on, read for the sign-in [revision] and applied
  /// only while it lasts. [ApiClient.harnessShares] joins a read under way, reads the backend at
  /// most every 15 minutes unless a push says they changed, and stands on its last answer through
  /// a failure.
  Future<void> _readShares(int revision) async {
    try {
      final answer = await api.harnessShares();
      if (!_authWorkCurrent(revision)) return;
      _sharesFailing = false;
      // The client's own answer again: nothing changed since it was applied.
      if (identical(answer, _sharesAnswer) && sharesSettled) return;
      _sharesAnswer = answer;
      // Before the account's own list, nothing tells its machines from another's: the list applies
      // this when it lands.
      if (_ownListedFor == revision) _applySharedMachines();
    } catch (error) {
      if (!_authWorkCurrent(revision)) return;
      if (!_sharesFailing) {
        appLog.warn('shares', 'Shares not read', error: error);
      }
      _sharesFailing = true;
      if (sharesSettled) return;
    }
    _sharesSettledFor = revision;
    notifyListeners();
  }

  /// [_sharesAnswer] as the phone keeps it: rows naming one of the account's own machines left
  /// out, and each other machine's agents built from its grants, as the desktop builds them
  /// (`desktop/lib/state/app_state.dart`, the shared branch of its machine list). Silent: the
  /// caller notifies.
  void _applySharedMachines() {
    final own = {for (final machine in machines) machine.machineId};
    final shared = [
      for (final machine in _sharesAnswer)
        if (!own.contains(machine.machineId)) machine,
    ];
    final ids = {for (final machine in shared) machine.machineId};
    _sharedStates.removeWhere((id, _) => !ids.contains(id));
    for (final machine in shared) {
      final kept = _sharedStates[machine.machineId];
      if (kept != null && identical(kept.machine, machine)) continue;
      (kept ?? (_sharedStates[machine.machineId] = MachineState(machine)))
        ..machine = machine
        ..agents = [
          for (final grant in machine.shares)
            Agent(
              id: grant.agentId,
              name: grant.name,
              engine: grant.engine,
              terminalAvailable: true,
            ),
        ]
        ..agentLoadStatus = AgentLoadStatus.loaded
        ..needsLink = false
        // The owner's computer up or not, as the backend's presence says: no socket says more.
        ..nodeOnline = machine.status == 'running'
        ..terminalCapabilityAvailable = true
        ..terminalNoTakeoverAvailable = true
        // The carrying computer's relay takes a paste and an upload from a write guest as the
        // owner's own remote panes send them (#5035): the Desktop's guest pane offers all three.
        ..terminalPasteRawAvailable = true
        ..terminalImagePasteAvailable = true
        ..terminalPasteFileAvailable = true;
    }
    final before = _sharedMachines;
    _sharedMachines = List.unmodifiable(shared);
    _syncSharedPanes();
    // What was typed to an agent no longer shared goes, with a pane on it or none. Not as its window ends: that of an
    // agent its owner stopped does too, and Retry opens it again.
    for (final Machine(:machineId, :shares) in before) {
      for (final SharedHarness(:agentId) in shares) {
        if (_sharedGrant(machineId, agentId) == null) {
          sentMessages.agentGone(machineId, agentId);
          agentVoices.agentGone(machineId, agentId);
        }
      }
    }
  }

  /// [cache] written out with this run's machines, and the launch record for the machine the next
  /// launch reopens ([MachineCache.save]). Never awaited: it is for a future launch, and must not
  /// add a disk write to anything a person is waiting on now.
  void _writeMachineCache(MachineCache cache) {
    unawaited(
      cache.save(
        machines,
        isOnline: (machine) => _nodeOnlineFromStatus(machine.status) == true,
        launchMachineId: lastOpenedAgent.current?.machineId,
      ),
    );
  }

  // The daemon reports `connected` only once its own backend socket is open, but
  // `/api/machines` is a separate REST leg (fresh token refresh + fetch) that can still stall
  // briefly right after that — a bounded retry absorbs that transient window without falling
  // back to the 30s Dio timeout. Never retries an `ApiException` (a real HTTP error response);
  // only a `DioException` (timeout/connection failure) is worth a second try.
  // Capped at 2 attempts, not 3: `receiveTimeout` is 30s, so every retried attempt can cost
  // another 30s on a genuine failure — one retry absorbs the transient window above without
  // tripling how long a truly broken backend takes to surface its error.
  Future<List<Machine>> _fetchMachines() => withRetry(
    api.machines,
    maxAttempts: 2,
    initialDelay: const Duration(milliseconds: 500),
    isRetryable: (error) => error is DioException,
  );

  void _startOfflineRetry(MachineState machine) {
    final machineId = machine.machine.machineId;
    if (machine.nodeOnline != false || machine.pendingOfflineAgentId == null) {
      _stopOfflineRetry(machineId);
      return;
    }
    if (_offlineRetryTimers.containsKey(machineId)) return;
    // In a pocket, nothing polls: [handleAppResumed] starts it again ([_resumeBackgroundPolls]).
    if (_pausedAt != null) return;
    _armOfflineRetry(machineId, _machineReadEvery(offlineRetryInterval));
  }

  /// One poll of [machineId] [every] from now, then again at the beat [_machineReadEvery] gives at
  /// the time: a timer set again after every read, as the deaf poll's is, because the beat slows
  /// once the fast window ends.
  void _armOfflineRetry(String machineId, Duration every) {
    _offlineRetryTimers.remove(machineId)?.cancel();
    late final Timer timer;
    timer = Timer(every, () {
      if (_disposed || !identical(_offlineRetryTimers[machineId], timer)) {
        return;
      }
      _armOfflineRetry(machineId, _machineReadEvery(offlineRetryInterval));
      unawaited(_pollOfflineMachine(machineId));
    });
    _offlineRetryTimers[machineId] = timer;
    _offlineRetryEvery[machineId] = every;
  }

  /// The beat each offline poll was last set to, so [_retuneMachineReads] moves only one whose beat
  /// no longer fits.
  final Map<String, Duration> _offlineRetryEvery = {};

  void _stopOfflineRetry(String machineId) {
    _offlineRetryTimers.remove(machineId)?.cancel();
    _offlineRetryEvery.remove(machineId);
  }

  void _stopAllOfflineRetries() {
    for (final timer in _offlineRetryTimers.values) {
      timer.cancel();
    }
    _offlineRetryTimers.clear();
    _offlineRetryEvery.clear();
    _offlinePollsInFlight.clear();
  }

  void _startAgentSyncTimer(String machineId) {
    if (_agentSyncTimers.containsKey(machineId)) return;
    // A machine that connects while the app is in a pocket has its first list read all the same
    // ([_onConnectionStatus]); its safety net waits for the app to come back ([_resumeBackgroundPolls]).
    if (_pausedAt != null) return;
    _agentSyncTimers[machineId] = Timer.periodic(
      agentSyncInterval,
      (_) => _agentSyncTick(machineId, syncClock()),
    );
    // The silence watch keeps the list timer's lifetime: connected, and in front.
    _silenceChecks.remove(machineId)?.cancel();
    _silenceChecks[machineId] = Timer.periodic(
      silenceCheckInterval,
      (_) => _checkSilence(machineId),
    );
  }

  /// How recently a keystroke must have gone to a machine for its agent-list tick to wait.
  static const _typingQuiet = Duration(seconds: 8);

  /// The longest a tick waits on somebody typing before it goes anyway: a safety net held back
  /// for as long as somebody keeps typing would never run at all.
  static const _typingWaitLimit = Duration(seconds: 60);

  /// How far short of a whole [agentSyncInterval] a list may have been read and still let a tick
  /// run: a tick's own list is read a second or two after the tick, so the next one finds it a
  /// little under an interval old, and that is the clock working, not a list read lately.
  static const _listedLatelySlack = Duration(seconds: 15);

  /// Per machine, a tick waiting — for the typing on it to stop, or for its list to come due —
  /// see [_agentSyncTick].
  final Map<String, Timer> _agentSyncHolds = {};

  /// Whether somebody is typing into a terminal on [machineId]: a keystroke sent to it in the last
  /// [_typingQuiet].
  bool _typingOn(String machineId, DateTime now) =>
      panesFor(machineId).any((pane) {
        final at = pane.session?.lastInputAt;
        return at != null && now.difference(at) < _typingQuiet;
      });

  /// One tick of the agent-list safety net, first due at [dueSince].
  ///
  /// ⚠️ **Held while somebody types on that machine.** The machine answers `agents_list` on the
  /// same queue it takes keystrokes from, and the answer takes it a second or two (see
  /// [agentSyncInterval]) — a tick landing mid-sentence froze the echo for that long. So a tick
  /// that finds a keystroke gone in the last [_typingQuiet] waits that long and looks again, up to
  /// [_typingWaitLimit] from when it was due; the periodic ticks meanwhile leave it to the one
  /// waiting.
  ///
  /// ⚠️ **Due one interval after the list was last read, not on the timer's own clock.** Find
  /// opening ([reachAllMachines]) and a push that falls back to a reload read the whole list as
  /// well, and a tick landing a minute later asked the machine for the same answer again — a second
  /// or two of its queue, keystrokes included, for nothing. A list read over this socket within the
  /// interval did the tick's job, liveness included (it was answered), so the tick waits until that
  /// list comes due and looks again. The gap between two answered lists stays one interval.
  void _agentSyncTick(String machineId, DateTime dueSince) {
    final machine = machineStates[machineId];
    if (machine == null) {
      _stopAgentSyncTimer(machineId);
      return;
    }
    if (_agentSyncHolds.containsKey(machineId)) return;
    final now = syncClock();
    final listedAt = machine.agentsListedAt;
    final sinceListed = listedAt == null ? null : now.difference(listedAt);
    // A clock set back puts the list in the future: no telling when it was read, so the tick runs.
    if (sinceListed != null &&
        !sinceListed.isNegative &&
        sinceListed < agentSyncInterval - _listedLatelySlack) {
      if (kTypingTrace) {
        typingEvent(
          'list tick ${_shortId(machineId)}: read ${sinceListed.inSeconds}s ago,'
          ' waits ${(agentSyncInterval - sinceListed).inSeconds}s',
        );
      }
      _agentSyncHolds[machineId] = Timer(agentSyncInterval - sinceListed, () {
        _agentSyncHolds.remove(machineId);
        if (_disposed || !_agentSyncTimers.containsKey(machineId)) return;
        _agentSyncTick(machineId, syncClock());
      });
      return;
    }
    if (_typingOn(machineId, now) &&
        now.difference(dueSince) < _typingWaitLimit) {
      _agentSyncHolds[machineId] = Timer(_typingQuiet, () {
        _agentSyncHolds.remove(machineId);
        if (_disposed || !_agentSyncTimers.containsKey(machineId)) return;
        _agentSyncTick(machineId, dueSince);
      });
      return;
    }
    unawaited(_syncAgentsIfChanged(machine));
  }

  void _stopAgentSyncTimer(String machineId) {
    _agentSyncTimers.remove(machineId)?.cancel();
    _agentSyncHolds.remove(machineId)?.cancel();
    _silenceChecks.remove(machineId)?.cancel();
    _staleProbeTimeouts.remove(machineId);
  }

  void _stopAllAgentSyncTimers() {
    for (final timer in _agentSyncTimers.values) {
      timer.cancel();
    }
    _agentSyncTimers.clear();
    for (final hold in _agentSyncHolds.values) {
      hold.cancel();
    }
    _agentSyncHolds.clear();
    for (final check in _silenceChecks.values) {
      check.cancel();
    }
    _silenceChecks.clear();
    _staleProbeTimeouts.clear();
  }

  // ── the silence watch ───────────────────────────────────────────────────────────────────────────

  /// How often the silence watch looks at a connected machine ([_checkSilence]). A look reads a
  /// time and sends nothing; only [silenceBeforeProbe] of relay silence earns a probe.
  static const silenceCheckInterval = Duration(minutes: 1);

  /// How long the relay may carry nothing from a machine before the watch asks it something.
  ///
  /// ⚠️ **Two minutes on a one-minute look, and the second probe at once after a timeout.** A
  /// session gone stale just after its last frame is found silent by 3 minutes at the latest, and
  /// its two probes have timed out by 3 min 20 s: inside the 4 minutes the agent list's old
  /// 2-minute tick took. A quiet machine that answers starts its silence over with each answer, so
  /// it is probed once every 2 to 3 minutes, at most 30 times an hour; one that pushes, never.
  static const silenceBeforeProbe = Duration(minutes: 2);

  /// How long a probe waits for its answer.
  static const staleProbeTimeout = Duration(seconds: 10);

  /// How many probes in a row may time out before the machine is treated as gone and redialled
  /// ([_recoverStaleSession]).
  ///
  /// Two, not one: a single timeout is a busy machine or a slow relay, and a forced redial costs
  /// every terminal on it a resync. Two in a row is a machine not answering the cheapest request
  /// it has, which nothing healthy does.
  @visibleForTesting
  static const staleProbesBeforeRedial = 2;

  /// The clock the agent list's tick, the silence watch, the question of a return ([_proveLine]), [sentMessages], an
  /// agent page's Interrupt, [olderUsage]'s minute read, [accounts]' minute and the Settings Accounts row's value read: a
  /// field only so a test under a fake clock moves it.
  DateTime Function() syncClock = DateTime.now;

  /// Per machine, the silence watch's look ([_checkSilence]), on its agent-list timer's lifetime.
  final Map<String, Timer> _silenceChecks = {};

  /// Per machine, a probe still waiting on its answer: one at a time.
  final Set<String> _staleProbing = {};

  /// Consecutive probe timeouts, per machine. Cleared by an answer, a frame heard after the probe
  /// went, a look that finds the relay heard, any other failure, a redial and the watch stopping;
  /// kept through a pocket.
  final Map<String, int> _staleProbeTimeouts = {};

  /// One look at [machineId]'s silence, as its timer makes it.
  @visibleForTesting
  void checkSilenceForTest(String machineId) => _checkSilence(machineId);

  /// Probes [machineId] when the relay has carried nothing from it for [silenceBeforeProbe].
  ///
  /// ⚠️ **What this watches for.** A stale relay session (see [_recoverStaleSession]) leaves the
  /// transport "connected", the machine `nodeOnline`, its list `loaded`, so no screen is wrong and
  /// no push arrives to correct it. Unwatched, that state was permanent: measured at 16 minutes
  /// and still going, a phone showing a machine's agent list from before its Harness restarted,
  /// every agent made since invisible, and a desk tab whose harnesses had all vanished.
  ///
  /// ⚠️ **Relay frames only** ([WsConn.lastHeardOverRelayAt]). The relay session is what goes
  /// stale, and a terminal streaming over the P2P link says nothing about it.
  ///
  /// ⚠️ **A heard time after now is silence.** A clock set back puts the last frame in the future;
  /// read as recent, it would stall stale detection for as long as the clock went back.
  void _checkSilence(String machineId) {
    final machine = machineStates[machineId];
    if (machine == null) {
      _stopAgentSyncTimer(machineId);
      return;
    }
    if (machine.connectionStatus != ConnectionStatus.connected) return;
    final connection = _heldConnection(machineId);
    if (connection == null || !connection.isReady) return;
    final heard = connection.lastHeardOverRelayAt;
    final now = syncClock();
    if (heard != null &&
        !heard.isAfter(now) &&
        now.difference(heard) < silenceBeforeProbe) {
      // Heard: a timeout counted before (one in a pocket, say) is not the first of the next two.
      _staleProbeTimeouts.remove(machineId);
      return;
    }
    unawaited(_probeStaleSession(machine, connection));
  }

  /// One probe of a quiet relay: `terminal_capabilities`, which the daemon answers from flags it
  /// holds, reading no agent, history or repository, and which a view-only or shared-machine guest
  /// may send too.
  ///
  /// ⚠️ **With `protocolVersion`, and its answer dropped.** A write guest's path answers nothing
  /// without the version (`cli/src/sharing/guestStreams.ts`), so a healthy session would time out
  /// and be redialled. The answer is never applied: the terminal's capabilities are the
  /// negotiation's ([_readTerminalCapabilities]); a probe asks only whether anyone answers.
  ///
  /// A timeout sends the second probe at once, not at the next look, and its timeout redials. A
  /// timeout that lands in a pocket counts and sends nothing: the first look after the return goes
  /// on from it.
  Future<void> _probeStaleSession(
    MachineState machine,
    WsConn connection,
  ) async {
    final machineId = machine.machine.machineId;
    if (!_staleProbing.add(machineId)) return;
    final revision = _authRevision;
    final sent = syncClock();
    var timedOut = false;
    try {
      await connection.request(
        'terminal_capabilities',
        payload: {'protocolVersion': TerminalSession.protocolVersion},
        timeout: staleProbeTimeout,
      );
    } on WsRequestTimeout {
      timedOut = true;
    } catch (_) {
      // A refusal, or a socket that dropped and is redialling already: not a stale session.
    } finally {
      _staleProbing.remove(machineId);
    }
    if (!_machineWorkCurrent(machine, revision) ||
        machine.connectionStatus != ConnectionStatus.connected) {
      return;
    }
    if (!timedOut || _heardOverRelaySince(connection, sent)) {
      _staleProbeTimeouts.remove(machineId);
      return;
    }
    final missed = (_staleProbeTimeouts[machineId] ?? 0) + 1;
    final watching = _silenceChecks.containsKey(machineId);
    // In a pocket the watch is stopped: the count waits for the first look after the return.
    if (!watching || missed < staleProbesBeforeRedial) {
      _staleProbeTimeouts[machineId] = missed;
      if (watching) unawaited(_probeStaleSession(machine, connection));
      return;
    }
    _staleProbeTimeouts.remove(machineId);
    appLog.warn(
      'ws',
      '${_shortId(machineId)}: $missed probes of a quiet relay timed out — redialling',
    );
    _recoverStaleSession(machine, connection);
  }

  /// Slow, not gone: whether the relay carried a frame from the machine after [asked], so its
  /// session is alive and the answer is only behind the rest of its traffic.
  bool _heardOverRelaySince(WsConn connection, DateTime asked) {
    final heard = connection.lastHeardOverRelayAt;
    return heard != null && heard.isAfter(asked) && !heard.isAfter(syncClock());
  }

  /// Silent safety-net reconciliation, ticked every [agentSyncInterval] while a machine is connected.
  /// Only writes/notifies if the fetched list actually differs from what's already shown — a steady
  /// state where push events (agent_synced et al.) have kept everything in sync produces zero visible
  /// effect. Deliberately does not touch agentLoadStatus/agentsLoadError/notifyListeners on failure:
  /// a real connectivity problem is already surfaced by the push path, and a quiet background tick
  /// should not fight it.
  ///
  /// A timeout too: a stale relay session is the silence watch's to find ([_checkSilence]), and a
  /// list read every [agentSyncInterval] is too far apart to notice it in time.
  ///
  /// ⚠️ **One at a time per machine.** A phone back from minutes in the background finds every
  /// timer due at once — a tick held for a fresh list ([_agentSyncTick]) and the periodic one
  /// beside it — and both asked the machine for the whole list in the same instant (measured,
  /// 2026-10-08).
  Future<void> _syncAgentsIfChanged(MachineState machine) async {
    final machineId = machine.machine.machineId;
    if (!_agentSyncInFlight.add(machineId)) return;
    try {
      await _syncAgentsOnce(machine);
    } finally {
      _agentSyncInFlight.remove(machineId);
    }
  }

  /// Per machine, a [_syncAgentsIfChanged] still waiting on its answer.
  final Set<String> _agentSyncInFlight = {};

  /// The computer's word on each listed agent's last turn (`lastTurn`, #6170): failed while it says so, until the
  /// next turn, so a phone that was away reads what one that was there read. On an agent whose live turn started or
  /// ended after the list was asked ([turnsRead]) the list is older, and says nothing. Whether it changed anything.
  bool _lastTurnsListed(
    MachineState machine,
    List<dynamic> rows,
    int turnsRead,
  ) {
    var changed = false;
    for (final row in rows) {
      if (row is! Map || row['id'] is! String) continue;
      final id = row['id'] as String;
      if ((machine._turnReadAt[id] ?? 0) > turnsRead) continue;
      changed |= row['lastTurn'] == 'failed'
          ? machine.failedTurnAgents.add(id)
          : machine.failedTurnAgents.remove(id);
    }
    return changed;
  }

  Future<void> _syncAgentsOnce(MachineState machine) async {
    if (machine.connectionStatus != ConnectionStatus.connected) return;
    if (machine.agentsLoadInFlight != null) {
      return; // a real (foreground) load already owns this tick
    }
    final machineId = machine.machine.machineId;
    final revision = _authRevision;
    final connection = _conn(machineId);
    final tickAsked = kTypingTrace ? (Stopwatch()..start()) : null;
    if (kTypingTrace) typingEvent('list tick ${_shortId(machineId)}: ask');
    final work = machine._work;
    final turnsRead = machine._turnsRead;
    try {
      final response = await connection.request(
        'agents_list',
        payload: kAgentsListPayload,
        timeout: const Duration(seconds: 10),
      );
      if (tickAsked != null) {
        typingEvent(
          'list tick ${_shortId(machineId)}: answered'
          ' in ${tickAsked.elapsedMilliseconds}ms',
        );
      }
      if (!_machineWorkCurrent(machine, revision)) return;
      // ⚠️ A terminal switched off by a negotiation that never got an answer stayed off until
      // the next reconnect: the machine answered this, so the link is up — ask again.
      if (machine.terminalCapabilityUnanswered) {
        unawaited(_loadTerminalCapabilities(machine, connection, revision));
      }
      final handling = kTypingTrace ? (Stopwatch()..start()) : null;
      final rawAgents = response['agents'] as List<dynamic>? ?? const [];
      if (_lastTurnsListed(machine, rawAgents, turnsRead)) notifyListeners();
      final agents = rawAgents
          .map((item) => Agent.fromJson(item as Map<String, dynamic>))
          .toList();
      final heldThroughDrop = _listHeldThroughDrop(machine);
      // Answered over this socket, changed or not: the list is current as of now. Only once the
      // machine's list has been confirmed — a tick never stands in for that first one.
      if (machine.agentLoadStatus == AgentLoadStatus.loaded &&
          !machine.agentsFromCache) {
        machine.agentsListedAt = syncClock();
      }
      if (agentsEqual(machine.agents, agents)) {
        if (handling != null) {
          typingEvent(
            'agents sync: ${agents.length} unchanged · parsed and compared on this'
            ' thread in ${handling.elapsedMilliseconds}ms',
          );
        }
        // Whose machine it is may be known only now.
        for (final agent in machine.agents) {
          _accountRead(machine, agent);
        }
        final workRead = _readWork(machine, work, rawAgents);
        _lookForSentMessages(machine, machine.agents, rawAgents);
        // The counts on it stand again (`phoneActivityOf`), or it said who works, and nothing else
        // would draw them.
        if (heldThroughDrop || workRead) notifyListeners();
        return;
      }
      // The machine's own list for the next launch too: what changed reached this phone without a
      // push (one sent while the socket was away). A harness added or gone goes out soon, the rest
      // with the app leaving the screen — see [_saveMachineCacheSoon].
      final cache = _machineCache;
      if (cache != null) {
        final had = {for (final agent in machine.agents) agent.id};
        cache.rememberAgents(machineId, [
          for (final item in rawAgents)
            if (item is Map<String, dynamic>) item,
        ]);
        if (agents.length != had.length ||
            !agents.every((agent) => had.contains(agent.id))) {
          _saveMachineCacheSoon();
        }
      }
      final before = machine.agents;
      _replaceAgents(machine, agents);
      _readWork(machine, work, rawAgents);
      _lookForSentMessages(machine, before, rawAgents);
      notifyListeners();
      if (handling != null) {
        typingEvent(
          'agents sync: ${agents.length} changed · parsed, replaced and redrawn on'
          ' this thread in ${handling.elapsedMilliseconds}ms',
        );
      }
    } catch (_) {
      // Silent by design, a timeout included — see doc comment above.
    }
  }

  /// Order-insensitive value equality for [Agent] lists — [Agent] has no operator== override, and a
  /// backend that returns the same agents in a different order must not register as "changed".
  ///
  /// ⚠️ Every field of [Agent] that the UI reads belongs here. This list is hand-maintained, and the
  /// cost of forgetting one is silent: the poll fetches the truth, compares it, decides nothing
  /// happened, and throws it away — so the field stays frozen at whatever it was for as long as the
  /// app runs. Add the field here in the same commit you add it to [Agent].
  @visibleForTesting
  static bool agentsEqual(List<Agent> a, List<Agent> b) {
    if (a.length != b.length) return false;
    final byId = {for (final agent in a) agent.id: agent};
    for (final agent in b) {
      final prev = byId[agent.id];
      if (prev == null || !agentEqual(prev, agent)) return false;
    }
    return true;
  }

  /// One agent of [agentsEqual]: the same agent, with nothing the UI reads changed. The same
  /// hand-kept list, and the same rule — a field added to [Agent] is added here.
  @visibleForTesting
  static bool agentEqual(Agent prev, Agent agent) =>
      !(prev.id != agent.id ||
          prev.name != agent.name ||
          // What search and the Recent list read: a turn that ends moves
          // `updatedAt` and often `title`, and a sync that ignored them left
          // the phone sorting and searching by the list it had an hour ago.
          prev.title != agent.title ||
          prev.updatedAt != agent.updatedAt ||
          prev.lastOpenedAt != agent.lastOpenedAt ||
          prev.gridModel != agent.gridModel ||
          // The model sheet's sentence under a Local model.
          prev.gridWebSearch != agent.gridWebSearch ||
          prev.selectedModel != agent.selectedModel ||
          prev.modelName != agent.modelName ||
          prev.modelEffort != agent.modelEffort ||
          prev.modelId != agent.modelId ||
          // What a tab's name votes with — see `identityEngine`.
          prev.dsh != agent.dsh ||
          prev.dshName != agent.dshName ||
          prev.sessionId != agent.sessionId ||
          prev.engine != agent.engine ||
          prev.engineDisplayName != agent.engineDisplayName ||
          prev.engineIconHint != agent.engineIconHint ||
          prev.codexHome != agent.codexHome ||
          prev.claudeHome != agent.claudeHome ||
          prev.parentAgentId != agent.parentAgentId ||
          prev.project != agent.project ||
          prev.gitContext != agent.gitContext ||
          prev.launchState != agent.launchState ||
          prev.launchError != agent.launchError ||
          prev.launchDetail != agent.launchDetail ||
          prev.status != agent.status ||
          prev.terminalAvailable != agent.terminalAvailable ||
          prev.terminalUnavailableReason != agent.terminalUnavailableReason ||
          prev.namedState != agent.namedState ||
          prev.accountState != agent.accountState ||
          prev.background != agent.background ||
          // A row's stats line (`sheet_agent_lines.dart`) — the desktop
          // compares these three too.
          prev.tokensUsed != agent.tokensUsed ||
          prev.tokensUpdatedAt != agent.tokensUpdatedAt ||
          prev.outputStats != agent.outputStats ||
          // Whether a stopped row can be opened at all ([Agent.canPauseAndResume]).
          prev.resumeMode != agent.resumeMode ||
          // What Change agent closes the harness by, and the mode it carries over.
          prev.createdAt != agent.createdAt ||
          prev.closeSupported != agent.closeSupported ||
          prev.permissionMode != agent.permissionMode);

  /// Public retry hook used by the offline join guide's "Retry now" action.
  Future<void> retryOfflineMachine(String machineId) =>
      _pollOfflineMachine(machineId);

  // -- the account's devices: the device key log (viewer/device_log_sync.dart) --------------------

  ViewerDeviceLog? _deviceLog;
  int? _deviceLogRegistered;
  int? _deviceLogBegun;

  /// Devices that joined the account and this phone had never trusted, until It's mine. Read
  /// from the log's persisted `pending` ([_syncPendingDevices]), so a restart does not lose them.
  final List<DevLogMember> newDevices = [];

  /// Computers this phone was waiting for when they joined the account — the onboarding's "On your
  /// computer, go to" — and so already named on its screen ("MacBook Pro is ready."). One of them being
  /// new is what the person just did: seen on this phone ([welcomeMachine]), and only here, as nobody said
  /// "It's mine". Cleared with the session.
  final Set<String> welcomedMachines = {};

  /// [machineId] joined while this phone waited for it: see [welcomedMachines]. One the log already
  /// announced is seen too, which its own list says.
  void welcomeMachine(String machineId) {
    if (welcomedMachines.add(machineId)) unawaited(_seeWelcomed(machineId));
  }

  Future<void> _seeWelcomed(String machineId) async {
    for (final r in (await deviceListing()).members) {
      if (r.pending &&
          r.member.kind == 'machine' &&
          r.member.machineId == machineId &&
          welcomedMachines.contains(machineId)) {
        unawaited(_dismissInLog(pubs: [r.member.pub]));
      }
    }
  }

  /// "Got it" on a device that left before it was looked at. Saved.
  Future<void> dismissDeparted(String pub) async {
    try {
      await _deviceLog?.seeLeft(pub);
    } catch (error) {
      debugPrint('devices: could not save the dismissal: $error');
    }
  }

  /// Bumped whenever the account's devices may have changed; the Devices page re-reads on it.
  int devicesRevision = 0;

  ViewerDeviceLog? get deviceLog => _deviceLog;

  /// This phone's copy of the device log is frozen, so it pins no machine from it until someone
  /// reviews the list (Your devices). The page of a machine that can't be opened says so.
  bool get deviceListNeedsReview => _deviceListFrozen;
  bool _deviceListFrozen = false;

  @visibleForTesting
  set deviceListNeedsReviewForTest(bool frozen) {
    _deviceListFrozen = frozen;
    notifyListeners();
  }

  /// The backend refused this phone a place on the account: it has too many devices (`TOO_MANY`).
  /// The page of a machine that can't be opened says so, beside [deviceListNeedsReview].
  bool get deviceListTooMany => _deviceListTooMany;
  bool _deviceListTooMany = false;

  @visibleForTesting
  set deviceListTooManyForTest(bool tooMany) {
    _deviceListTooMany = tooMany;
    notifyListeners();
  }

  /// [confirm]: "It's mine" for the one device named — the account's other devices are told too, and
  /// stop showing it as new.
  Future<void> _dismissInLog({
    String? pub,
    List<String>? pubs,
    bool confirm = false,
  }) async {
    final log = _deviceLog;
    if (log == null) return;
    try {
      await log.dismiss(pub: pub, pubs: pubs, confirm: confirm);
    } catch (error) {
      debugPrint('devices: could not save the dismissal: $error');
    }
  }

  void _initDeviceLog() {
    final log = _deviceLog = ViewerDeviceLog(
      keys: viewer.keys,
      // This phone's own key rides each read, so the backend counts it as used (not as abandoned).
      fetch: (since) async => api.deviceKeys(
        since,
        self: await viewer.keys.identity().then<String?>(
          (i) => b64e(i.pub),
          onError: (Object _) => null,
        ),
      ),
      append: (entry) => api.appendDeviceKey(entry),
      // "It's mine", once for the account: read what other devices confirmed, share what this one does.
      fetchAcks: (since) => api.deviceAcks(since),
      postAck: (ack) => api.postDeviceAck(ack),
      label: () => phoneClientDescriptor().name,
      // The computer the onboarding was waiting for: the person is looking at its name already. Not
      // one that comes back with another key later.
      onAnnounce: (m, {required back}) {
        if (!back &&
            m.kind == 'machine' &&
            welcomedMachines.contains(m.machineId)) {
          unawaited(_dismissInLog(pubs: [m.pub]));
        } else if (m.kind == 'machine') {
          // Scanned before the list named its key.
          unawaited(_seeScanned(m.machineId));
        }
      },
      onSignedOut: () async {
        // Sign out first: it takes this phone's key out of the log, which needs the key it is about.
        // After a Sign out by hand this is that sign-out reading its own removal back — nothing to
        // tell anyone ([_leftByHand]). Otherwise another device removed this phone, and the welcome
        // screen it lands on says so.
        await _endSession(reason: _leftByHand ? null : _signedOutRemoved);
        await viewer.keys.forgetIdentity();
      },
      onChanged: () {
        devicesRevision++;
        unawaited(_syncPendingDevices());
        unawaited(_redialNewlyTrusted());
        unawaited(_sayRemovedWhileDown());
        if (!_disposed) notifyListeners();
      },
      onTakenOut: _machineTakenOut,
    );
    final links = peerLinks;
    if (links is DirectLink) {
      links
        ..deviceLog = log
        ..signIn = () => _authRevision;
    }
  }

  /// True while trust between this phone and the account's machines is still being settled by the
  /// device key log: this phone reading the log and putting its own key into it
  /// ([ViewerDeviceLog.register]), or a machine the log vouches for being dialled again because it
  /// had not caught up with this phone's key yet ([_redialOnceVouched]).
  ///
  /// ⚠️ **A machine is "locked" the moment a fresh phone dials it, and that is not yet an answer.**
  /// With nothing pinned, the relay codec refuses the dial on the spot (`NO_PEER_LINK`, 16ms in), long
  /// before the log has been read and verified — seconds on a phone; and once it is, the machine
  /// itself still has to read this phone's new key before it stops answering `e2e_denied`. The home
  /// screen fell through to the machines list, "locked · scan its code", in between. While this is
  /// set it waits on a locked machine instead (`phone/agent_home.dart` `_loadingMessage`); once it
  /// clears, a machine still locked really is.
  ///
  /// ⚠️ **Only the first [_vouchedRedialsHeld] redials count, not all of them.** Every step of
  /// [_vouchedRedialDelays] used to: a machine that never read this phone's key held a fresh sign-in
  /// on "Connecting to your computer…" for the whole schedule — 36s, measured — before its "scan its
  /// code" came up, the one thing that could let the phone in.
  bool get deviceTrustSettling =>
      _registeringDevice ||
      _awaitingVouched.any(
        (id) => (_vouchedRedials[id] ?? 0) <= _vouchedRedialsHeld,
      );

  bool _registeringDevice = false;

  /// When this phone's key last went into the log, in this sign-in — see [_vouchedRedialWindow].
  DateTime? _deviceRegisteredAt;

  /// Machines waiting out a [_vouchedRedialDelays] step, and how many each has been through (the
  /// step under way included).
  final Set<String> _awaitingVouched = {};
  final Map<String, int> _vouchedRedials = {};

  /// How many of [_vouchedRedialDelays] hold the screen ([deviceTrustSettling]): a machine that
  /// reads the log when it hears `device_keys_changed` has read this phone's key by then. The rest
  /// are dialled behind the machine shown locked, and one that lets the phone in opens it by itself.
  static const _vouchedRedialsHeld = 2;

  /// [_deviceTrustSettleCap]: a log that never answers still lets the screen move on.
  static const _deviceTrustSettleCap = Duration(seconds: 20);

  /// How long after this phone's key went into the log a machine the log vouches for may still not
  /// have read it — its CLI hears `device_keys_changed` and reads the log itself, a few seconds.
  static const _vouchedRedialWindow = Duration(minutes: 1);
  static const _vouchedRedialDelays = [
    Duration(milliseconds: 1500),
    Duration(seconds: 3),
    Duration(seconds: 5),
    Duration(seconds: 8),
    Duration(seconds: 12),
  ];

  Future<void> _registerDevice(ViewerDeviceLog log, int revision) async {
    _registeringDevice = true;
    notifyListeners();
    try {
      // Whether the sign-in is fresh was told the log already ([_beginDeviceLogSignIn]).
      await log
          .register()
          // Then what is still new from before (a restart).
          .whenComplete(_syncPendingDevices)
          .timeout(_deviceTrustSettleCap);
    } catch (_) {
      // Timed out: the register goes on by itself, and a machine it vouches for is still redialled.
    } finally {
      if (_authWorkCurrent(revision)) {
        _registeringDevice = false;
        _deviceRegisteredAt = DateTime.now();
        notifyListeners();
      }
    }
  }

  /// A machine refused this phone ([_onLocalFailure]) although the device key log vouches for it —
  /// this phone pins it — while this phone's own key is new to the log: the machine has most likely
  /// just not read that key yet, so it is dialled again, a few times, a little later each time.
  ///
  /// ⚠️ **Nothing else would ever dial it again.** [_redialNewlyTrusted] runs when the log CHANGES,
  /// and from this phone's side it already has: the pin landed, the dial went out, and THEN the
  /// phone's key went in — so the machine, still behind, answered `e2e_denied` to a dial nobody
  /// retried, and a fresh sign-in sat on "locked" over a machine that would have let it in seconds
  /// later. Outside [_vouchedRedialWindow] a refusal stands: that is trust revoked, not trust late.
  ///
  /// Past [_vouchedRedialsHeld] the machine stays locked through the redial: on screen it is the
  /// machine to pair by its code, and a dial that gets in unlocks it ([_onConnectionStatus]).
  Future<void> _redialOnceVouched(String machineId) async {
    final revision = _authRevision;
    final attempt = _vouchedRedials[machineId] ?? 0;
    if (attempt >= _vouchedRedialDelays.length) return;
    final held = attempt < _vouchedRedialsHeld;
    final registeredAt = _deviceRegisteredAt;
    final keyIsNew =
        _registeringDevice ||
        (registeredAt != null &&
            DateTime.now().difference(registeredAt) < _vouchedRedialWindow);
    if (!keyIsNew) return;
    if (await viewer.keys.peer(machineId) == null) return;
    if (!_authWorkCurrent(revision) || _awaitingVouched.contains(machineId)) {
      return;
    }
    _vouchedRedials[machineId] = attempt + 1;
    _awaitingVouched.add(machineId);
    notifyListeners();
    await Future<void>.delayed(_vouchedRedialDelays[attempt]);
    // A sign-out meanwhile emptied the set and moved the revision on: nothing here is ours.
    if (!_authWorkCurrent(revision)) return;
    _awaitingVouched.remove(machineId);
    final state = machineStates[machineId];
    // Still locked: a code that linked it meanwhile already redialled it.
    if (state != null && state.needsLink && state.nodeOnline != false) {
      if (held) {
        // Unlocked before the socket goes, as [_redialNewlyTrusted] does: the screen reads it as
        // connecting from here on, never as locked in between.
        state.needsLink = false;
        state.agentLoadStatus = AgentLoadStatus.idle;
      }
      await _pool?.closeMachine(machineId);
      _connectMachine(state);
    }
    notifyListeners();
  }

  /// "Got it" on a removal by a new device ([DeviceLogHistory.red]). Saved.
  Future<void> dismissDeviceRemoval(String pub) async {
    try {
      await _deviceLog?.seeRemoval(pub);
    } catch (error) {
      debugPrint('devices: could not save the closed removal: $error');
    }
  }

  /// Bumped by every read of `pending`: only the latest one started may write.
  int _pendingSyncGen = 0;

  /// Read [newDevices] from the log's persisted `pending`, oldest first.
  Future<void> _syncPendingDevices() async {
    final log = _deviceLog;
    if (log == null) return;
    final gen = ++_pendingSyncGen;
    final DeviceLogListing listing;
    try {
      listing = await log.list();
    } catch (_) {
      return;
    }
    if (_disposed ||
        gen != _pendingSyncGen ||
        status != AppStatus.authenticated) {
      return;
    }
    final frozen = listing.frozen != null;
    final tooMany = listing.registerError == 'TOO_MANY';
    final frozenChanged =
        frozen != _deviceListFrozen || tooMany != _deviceListTooMany;
    _deviceListFrozen = frozen;
    _deviceListTooMany = tooMany;
    final pending = listing.pending.toSet();
    final next = [
      for (final r in listing.members)
        if (pending.contains(r.member.pub) && !r.self) r.member,
    ]..sort((a, b) => a.seq.compareTo(b.seq));
    final same = listEquals(
      [for (final m in next) m.pub],
      [for (final m in newDevices) m.pub],
    );
    // Asked for before the app was closed, and not confirmed since.
    var asked = false;
    for (final r in listing.members) {
      if (!r.unconfirmed || _removalsAsked.containsKey(r.member.pub)) continue;
      _removalsAsked[r.member.pub] = r.otherKey ? '' : r.member.machineId;
      asked = true;
    }
    if (!_settleAsked(listing) && !asked && same && !frozenChanged) return;
    newDevices
      ..clear()
      ..addAll(next);
    notifyListeners();
  }

  /// A machine waiting on trust — being settled ([_settleTrust]), or locked — that the
  /// device key log now vouches for: dial it again, at once.
  Future<void> _redialNewlyTrusted() async {
    for (final state in [...machineStates.values]) {
      final machineId = state.machine.machineId;
      if (!state.needsLink && !_trustSettling.contains(machineId)) continue;
      if (!await _holdsMachineKey(machineId)) {
        if (state.needsLink) await _askFromLog(state);
        continue;
      }
      if (_trustWakes[machineId] case final wake? when !wake.isCompleted) {
        // Its new key is here: it is dialled by the settling, which may not get through.
        if (state.linkAsk == LinkAsk.removed) {
          state
            ..needsLink = false
            ..linkAsk = null
            ..agentLoadStatus = AgentLoadStatus.idle;
        }
        wake.complete();
        continue;
      }
      // One being removed is not dialled: its page would go under the person's press.
      if (!state.needsLink || machineRemoving(machineId)) continue;
      state.needsLink = false;
      state.agentLoadStatus = AgentLoadStatus.idle;
      await _pool?.closeMachine(state.machine.machineId);
      _connectMachine(state);
    }
    if (!_disposed) notifyListeners();
  }

  /// When each of the account's keys last opened a session (`{pub: ms}`), for the Devices page.
  Future<Map<String, int>> devicesLastSeen() => api.deviceKeysSeen();

  /// The account's devices as this phone verified them. A seam of its own so a test can answer
  /// without a real device log.
  Future<DeviceLogListing> deviceListing() async =>
      await _deviceLog?.list() ?? DeviceLogListing.empty;

  DateTime? _deviceLogReadAt;

  /// A socket came back: a `device_keys_changed` sent while this phone was offline reached nobody, so
  /// read the log again — and put this phone's key into it if the boot's register could not — at most
  /// every half minute, since a reconnect is every machine at once.
  void _refreshDeviceLogAfterReconnect() {
    final log = _deviceLog;
    if (log == null) return;
    final now = DateTime.now();
    if (_deviceLogReadAt case final last?
        when now.difference(last) < const Duration(seconds: 30)) {
      return;
    }
    _deviceLogReadAt = now;
    unawaited(log.ensureRegistered());
  }

  /// "It's mine" on [pub]: saved, and the account's other devices are told. Only the device's own page,
  /// which shows why a key is Suspended, passes [liftSuspension]: that is the person vouching for it.
  void dismissNewDevice(String pub, {bool liftSuspension = false}) =>
      unawaited(_sayMine(pub, liftSuspension: liftSuspension));

  Future<void> _sayMine(String pub, {required bool liftSuspension}) async {
    Future<bool> removed() async =>
        (await readRoster(viewer.keys)).standing.containsKey(pub);
    final revision = _authRevision;
    try {
      final was = await removed();
      await _dismissInLog(
        pub: liftSuspension ? pub : null,
        pubs: liftSuspension ? null : [pub],
        confirm: true,
      );
      // Its removal here is over: whoever heard of that hears of this.
      final sync = _groupSync;
      if (was && sync != null && !await removed()) {
        await _tellOthers(sync, revision);
      }
    } catch (error) {
      debugPrint('devices: could not tell of a device taken back: $error');
    }
  }

  /// "Got it" on the Devices page's "Already on your account" list: persisted, shown once.
  Future<void> seeDeviceBaseline() async {
    try {
      await deviceLog?.seeBaseline();
    } catch (error) {
      debugPrint('devices: could not save the baseline as seen: $error');
    }
  }

  /// Every add and remove on the account as this phone verified it. A seam of its own so a test can
  /// answer without a real device log.
  Future<DeviceLogHistory> deviceHistory() async =>
      await _deviceLog?.history() ??
      const DeviceLogHistory(rows: [], complete: false);

  /// The removals asked for here that the list does not have yet, by key, each with its computer's id ('' for
  /// an app, or a key whose computer is linked here with another), until the list settles them ([_settleAsked]).
  final Map<String, String> _removalsAsked = {};

  /// Whether [machineId]'s removal was asked for and is not confirmed yet.
  bool machineRemovalAsked(String machineId) =>
      _removalsAsked.containsValue(machineId);

  /// What the list as read now says of [_removalsAsked]: off it, the device was removed; still on it
  /// and no longer waiting, it was linked again since, told of again, or said to be theirs.
  bool _settleAsked(DeviceLogListing listing) {
    if (_removalsAsked.isEmpty) return false;
    final rows = {for (final r in listing.members) r.member.pub: r};
    var settled = false;
    for (final pub in [..._removalsAsked.keys]) {
      final row = rows[pub];
      if (row == null ? !listing.off.contains(pub) : row.unconfirmed) continue;
      _removalsAsked.remove(pub);
      _sayClosedHere(pub, removed: row == null);
      settled = true;
    }
    return settled;
  }

  /// Take [pub] out of the account on every device. Null when done, else why not, as [ViewerDeviceLog.remove] says
  /// it: [removalAsked] when it was asked for and may be done yet ([removalAskedLine]).
  /// [machineId]: the computer that is reached by it; '' for an app, or while it is linked here with another.
  Future<String?> removeDevice(String pub, {String machineId = ''}) async {
    final log = _deviceLog;
    final revision = _authRevision;
    final String? error;
    try {
      error = log == null ? 'UNAVAILABLE' : await log.remove(pub);
    } catch (error) {
      // The phone's file can't be read or written. One noted before that is asked for again, and its row says so.
      debugPrint('devices: could not remove: $error');
      return 'UNREACHABLE';
    }
    // Signed out meanwhile: nothing of it is the next account's.
    if (revision != _authRevision) return error;
    if (removalAsked(error)) {
      await _removalAsked(pub, machineId);
    } else {
      _removalsAsked.remove(pub);
      _sayClosedHere(pub, removed: error == null);
    }
    // One that was new did not leave before anyone looked: the person took it out.
    if (error == null) await dismissDeparted(pub);
    devicesRevision++;
    notifyListeners();
    return error;
  }

  Future<void> _removalAsked(String pub, String machineId) async {
    _removalsAsked[pub] = machineId;
    try {
      _settleAsked(await deviceListing());
    } catch (_) {}
  }

  /// A code scanned from a desktop app's "Add phone" QR, held across sign-in: once its machine shows
  /// up locked, the phone pairs with the code ([connectWithCode]).
  /// See `phone/welcome/connect_code.dart`. Null the rest of the time.
  ({String machineId, String code})? pendingPairing;

  /// A computer's own sign-in QR (the bare `hnq_…` code, [SignInCode] in
  /// `phone/welcome/connect_code.dart`) read on the welcome screen by a phone not yet signed in —
  /// `harness login --qr`'s. Only a signed-in phone can approve it, so the welcome
  /// signs this one in first and holds the code across that sign-in; the signed-in shell then asks
  /// to approve it (`phone/phone_shell.dart`), and spends it. Null the rest of the time.
  ///
  /// Like [pendingPairing], set before the sign-in on purpose and so not cleared by
  /// [_invalidateAuthWork]: a sign-out drops it instead.
  String? pendingComputerSignIn;

  /// The scanned code is spent (it failed, or the person left it): the computer's
  /// own page is what the home screen shows next.
  void dropPendingPairing() {
    if (pendingPairing == null) return;
    pendingPairing = null;
    notifyListeners();
  }

  /// A code scanned, signed in, on "Waiting for your computer…" (`phone/welcome/connect_computer.dart`)
  /// — a page the very computer it was waiting for takes away. Held like a code scanned at sign-in:
  /// the home screen pairs with it once that computer is there and locked ([pendingPairing]).
  ///
  /// That page looks the computer up on the account first, and holds no code the account answered
  /// without; one held while the account could not be asked is let go by the next list that
  /// answers without its computer ([_refreshMachines]).
  ///
  /// Not for a computer already open: nothing is left to pair, and a code kept would be spent the
  /// next time it locks, in place of its page (see where [pendingPairing] is cleared on
  /// connect). Not once signed out either: the page then went because the account did, and its
  /// code is for a computer on that account — a sign-out clears [pendingPairing] for the same reason.
  void holdPendingPairing(String machineId, String code) {
    if (status != AppStatus.authenticated) return;
    if (machineStates[machineId]?.connectionStatus ==
        ConnectionStatus.connected) {
      return;
    }
    pendingPairing = (machineId: machineId, code: code);
    notifyListeners();
  }

  /// The pairing [pendingPairing]'s code is being spent on, while it runs — see [pairPendingCode].
  ({String machineId, String code, Future<String?> result})? _pairingRun;

  /// The code [pendingPairing] held when the home screen began pairing by it — see
  /// [pendingPairingTried].
  ({String machineId, String code})? _pairingTried;

  /// Whether the home screen has begun pairing by the code [pendingPairing] holds now.
  ///
  /// From then on its pairing page (`phone/welcome/pairing_with_code.dart`) stays up until the code
  /// is spent or dropped, and not only while the machine reads locked: a redial that clears
  /// [MachineState.needsLink] for a moment — the vouched redials of a fresh sign-in
  /// ([_redialOnceVouched]) — took the page down mid-pairing, hid an error it then had, and built
  /// it again a second later to pair a second time by the same one-time code.
  bool get pendingPairingTried {
    final pending = pendingPairing, tried = _pairingTried;
    return pending != null &&
        tried != null &&
        pending.machineId == tried.machineId &&
        pending.code == tried.code;
  }

  /// Pairs with [machineId] by [code], the code [pendingPairing] holds — once per code at a time.
  ///
  /// ⚠️ **A second call for the same code while the first runs joins it.** The code is one-time: a
  /// pairing page built again while one is still pairing (see [pendingPairingTried]) spent it a
  /// second time, and the computer, mid-pairing, answered PAIRING_BUSY or CODE_MISMATCH while the
  /// first went through. A call after one that has FINISHED pairs again: "Scan again" after a
  /// timeout reads the same code back off Add Phone, and it is good again.
  ///
  /// Success lets the code go here, not on the page: the page can be gone by then.
  Future<String?> pairPendingCode(String machineId, String code) {
    final running = _pairingRun;
    if (running != null &&
        running.machineId == machineId &&
        running.code == code) {
      return running.result;
    }
    _pairingTried = (machineId: machineId, code: code);
    late final Future<String?> result;
    result = () async {
      String? error;
      try {
        error = await connectWithCode(machineId, code);
      } catch (e) {
        // [connectWithCode] answers with a result, not an exception; one that slips through must
        // not leave "Connecting to…" up with nothing behind it.
        appLog.warn('pair', 'pairing by code with $machineId threw: $e');
        error = 'Couldn’t connect. Scan again.';
      } finally {
        if (identical(_pairingRun?.result, result)) _pairingRun = null;
      }
      final pending = pendingPairing;
      if (error == null &&
          pending != null &&
          pending.machineId == machineId &&
          pending.code == code) {
        pendingPairing = null;
        notifyListeners();
      }
      return error;
    }();
    _pairingRun = (machineId: machineId, code: code, result: result);
    return result;
  }

  /// Pairs with [machineId] by the one-time code its desktop app showed, then reconnects it — the
  /// QR's way in. Null on success, or what to show.
  Future<String?> connectWithCode(String machineId, String code) async {
    final finish = productMeasurement.begin(ProductFlow.computerLink);
    try {
      final result = await peerLinks.connectWithCode(
        machineId,
        code,
        label: phoneClientDescriptor().name,
        displayName: machineStates[machineId]?.machine.displayName,
      );
      finish(result.error == null ? ProductOutcome.ok : ProductOutcome.failed);
      if (result.error case final error?) return _linkRefused(machineId, error);
      final state = machineStates[result.linkedMachineId ?? machineId];
      if (state != null && !_keepsOpenConnection(state)) {
        state.needsLink = false;
        state.agentLoadStatus = AgentLoadStatus.idle;
        notifyListeners();
        await _pool?.closeMachine(state.machine.machineId);
        _connectMachine(state);
      }
      unawaited(_seeScanned(result.linkedMachineId ?? machineId));
      unawaited(_syncGroup(result.linkedMachineId ?? machineId, spread: true));
      return null;
    } catch (_) {
      finish(ProductOutcome.failed);
      rethrow;
    } finally {
      finish(ProductOutcome.unknown);
    }
  }

  /// The key [machineId] proved to the person's scan, and no other it has by now, is new no more: here alone, as
  /// nobody said "It's mine".
  Future<void> _seeScanned(String machineId) async {
    try {
      final peer = await viewer.keys.peer(machineId);
      if (peer != null && peer.byPerson)
        await _dismissInLog(pubs: [b64e(peer.pub)]);
    } catch (error) {
      debugPrint('devices: could not read the scanned link: $error');
    }
  }

  /// [error], said by a link. No room on the account is the computer's page's to say, whatever it said
  /// before, till the log changes ([_askFromLog]).
  String _linkRefused(String machineId, String error) {
    final machine = machineStates[machineId];
    if (error == tooManyDevices && machine != null && machine.needsLink) {
      _setLinkAsk(machine, LinkAsk.noRoom);
      notifyListeners();
    }
    return error;
  }

  /// Whether a machine just linked is already connected — let in meanwhile
  /// by another way, the device log's vouched redial above all ([_redialOnceVouched]), which goes
  /// on dialling behind a machine shown locked.
  ///
  /// ⚠️ **Then the link leaves its connection alone.** Both links used to close the machine and
  /// dial it again whatever its state, to replace a socket that refused this phone — and an open
  /// one went with it: the terminal on screen read "Connection lost. Reconnecting…" a moment after
  /// the unlock that was meant to open it. A connected socket has passed the machine's welcome
  /// (`WsConn._markReady`), so it is no refused one.
  bool _keepsOpenConnection(MachineState state) =>
      state.connectionStatus == ConnectionStatus.connected;

  /// A test's stand-in for the trust-group roster swap; null uses [DirectLink.syncGroup].
  late final GroupSync? _groupSyncOverride;

  /// The trust-group roster swap (`viewer/group_sync.dart`). Only the app's own [DirectLink] dials
  /// for it — a test that hands over fake links, or has no layout store (no state file), never does.
  GroupSync? get _groupSync {
    if (_groupSyncOverride case final sync?) return sync;
    final links = peerLinks;
    return links is DirectLink && _paneLayout != null ? links.syncGroup : null;
  }

  final Map<String, DateTime> _groupSyncedAt = {};
  static const _groupResync = Duration(minutes: 5);

  /// Swaps trust-group rosters with [machineId], at most every few minutes per machine — any
  /// session this phone opens is the moment. With [spread] (a machine was just linked) or when the
  /// swap taught this phone a new machine, every other linked machine hears of it straight away.
  Future<void> _syncGroup(String machineId, {bool spread = false}) async {
    final sync = _groupSync;
    if (sync == null) return;
    final revision = _authRevision;
    final now = DateTime.now();
    final last = _groupSyncedAt[machineId];
    if (!spread && last != null && now.difference(last) < _groupResync) return;
    // Not stamped while the device log is still the last account's (DirectLink.syncGroup skips it
    // then): stamped, a machine reached right after an account switch went five minutes unsynced.
    if (await _deviceLog?.ownsLog() == false || !_authWorkCurrent(revision)) {
      return;
    }
    _groupSyncedAt[machineId] = now;
    // Fire-and-forget from the connection handler: a state file that is locked for a moment must not
    // surface as an unhandled error. The next session retries.
    try {
      final label = phoneClientDescriptor().name;
      final outcome = await sync(machineId, label: label);
      if (!_authWorkCurrent(revision)) return;
      if (spread && !outcome.done) _groupSyncedAt.remove(machineId);
      await _afterGroupSync();
      if (!spread && outcome.pinned.isEmpty) return;
      await _tellOthers(sync, revision, but: machineId);
    } catch (_) {
      _groupSyncedAt.remove(machineId);
    }
  }

  /// What changed in the trust group here under the sign-in [revision], told to every linked machine [but] one. One
  /// that is off or does not answer hears it at its next session, however short ago the last swap was.
  Future<void> _tellOthers(GroupSync sync, int revision, {String? but}) async {
    final label = phoneClientDescriptor().name;
    final others = [
      for (final id in machineStates.keys)
        if (id != but) id,
    ];
    // Until it has answered: a session it opens meanwhile tells it too.
    others.forEach(_groupSyncedAt.remove);
    for (final other in others) {
      if (machineStates[other]?.nodeOnline == false) continue;
      try {
        final linked = await viewer.keys.peer(other) != null;
        if (!_authWorkCurrent(revision)) return;
        if (!linked) continue;
        final outcome = await sync(other, label: label);
        if (!_authWorkCurrent(revision)) return;
        if (outcome.done) _groupSyncedAt[other] = DateTime.now();
        await _afterGroupSync();
      } catch (_) {
        // The others hear it all the same.
      }
    }
  }

  /// After a roster swap: a locked machine that the group has now vouched for is
  /// dialed.
  Future<void> _afterGroupSync() async {
    var changed = false;
    for (final machine in [...machineStates.values]) {
      if (!machine.needsLink) continue;
      final id = machine.machine.machineId;
      if (await viewer.keys.peer(id) == null) continue;
      machine.needsLink = false;
      machine.agentLoadStatus = AgentLoadStatus.idle;
      await _pool?.closeMachine(id);
      _connectMachine(machine);
      changed = true;
    }
    if (changed) notifyListeners();
  }

  List<LinkedMachine> linkedMachines = [];
  bool linkedMachinesLoading = false;
  String? linkedMachinesError;

  /// Refreshes the "machines this one trusts" list (`harness link list`).
  Future<void> refreshLinkedMachines() async {
    linkedMachinesLoading = true;
    notifyListeners();
    final result = await peerLinks.list();
    linkedMachinesLoading = false;
    linkedMachinesError = result.error;
    linkedMachines = result.machines;
    notifyListeners();
  }

  /// Removes a linked machine's trust pin, then refreshes the list. Returns null on success.
  ///
  /// ⚠️ Dropping the pin does NOT end the connection by itself, and that is the whole reason the
  /// teardown below exists. The pin is local to this device — the machine is never told — and the
  /// socket already open has negotiated its session, so it keeps working exactly as before. No
  /// close arrives, so nothing flips [MachineState.needsLink], and the row stays under "Linked"
  /// looking connected because it IS connected.
  ///
  /// So this does by hand what a `NO_PEER_LINK` close does on its own: shut the socket, mark the
  /// machine as locked, and tell the open terminals they are no longer reachable.
  Future<String?> unlinkMachine(String machineId) async {
    final error = await peerLinks.unlink(machineId);
    if (error != null) return error;
    // One fewer: there may be room for a computer whose page says there is none.
    for (final state in [...machineStates.values]) {
      if (state.needsLink && state.linkAsk == LinkAsk.noRoom) {
        await _askFromLog(state);
      }
    }
    await refreshLinkedMachines();
    final machine = machineStates[machineId];
    if (machine == null) return null;
    // ⚠️ Marked unlinked BEFORE the socket is closed, not after. Closing reports `disconnected`, and
    // the status handler reads a disconnect from a LINKED machine as the machine going away — it
    // sets `nodeOnline = false`. Closed first, a computer that is still switched on came out of
    // Unlink labelled "Offline" and unopenable, and stayed that way until the next machine refresh.
    // Flagged first, the handler skips that (see the `!machine.needsLink` guard in `_ensurePool`) and
    // presence stays whatever `/api/machines` last said: on → "Locked", off → "Offline".
    machine.needsLink = true;
    machine.agentLoadStatus = AgentLoadStatus.needsLink;
    await _pool?.closeMachine(machineId);
    _markSessionsUnreachable(machine, 'This phone is no longer linked.');
    await _askFromLog(machine);
    notifyListeners();
    return null;
  }

  Future<void> _pollOfflineMachine(String machineId) async {
    final machine = machineStates[machineId];
    if (machine == null ||
        machine.nodeOnline != false ||
        machine.pendingOfflineAgentId == null ||
        _offlinePollsInFlight.contains(machineId)) {
      return;
    }
    _offlinePollsInFlight.add(machineId);
    try {
      final latest = (await _fetchMachines()).where(
        (item) => item.machineId == machineId,
      );
      if (latest.isEmpty) return;
      final reportedOnline = _nodeOnlineFromStatus(latest.first.status);
      if (reportedOnline == null) return;
      machine.machine = latest.first;
      await _applyNodeStatus(machine, reportedOnline);
    } catch (error) {
      debugPrint('offline node retry failed: $machineId: $error');
    } finally {
      _offlinePollsInFlight.remove(machineId);
    }
  }

  /// Open only the machine data sockets after discovery. Terminal panes remain
  /// lazy and are attached only when the user selects an agent row.
  void _autoConnectAndLoadMachines() {
    final visible = machines.map((machine) => machine.machineId).toSet();
    expandedMachines
      ..removeWhere((machineId) => !visible.contains(machineId))
      ..addAll(visible);
    if (machines.isEmpty) {
      selectedMachineId = null;
      return;
    }
    if (!visible.contains(selectedMachineId)) {
      selectedMachineId = machines.first.machineId;
    }
    final dial = <MachineState>[];
    for (final machine in machines) {
      final state = machineStates[machine.machineId]!;
      // ⚠️ **A machine the account says is down is not dialled, and this is the
      // single biggest thing standing between launch and a usable screen.**
      //
      // `/api/machines` has already reported each machine's status by this
      // point, and a phone commonly has several linked machines with one
      // actually running. Dialling the rest anyway bought nothing and cost the
      // full inventory budget EACH: the socket opens (the relay is up — it is
      // the machine behind it that is not), then `waitUntilReady` sits there
      // until it times out, because the machine that would answer is off. A
      // real launch measured four of those, `10002ms` apiece, while the one
      // live machine had been ready since 3s.
      //
      // The tiles say "Offline", which is both true and immediate, instead of
      // "Connecting…" for ten seconds before saying the same thing.
      //
      // ⚠️ **This is NOT covered by the 5-second offline poll, whatever it
      // looks like.** `_startOfflineRetry` bails for a REMOTE machine unless
      // something is already waiting on one of its agents
      // (`pendingOfflineAgentId`) — and on a phone every machine is remote. So
      // a machine skipped here is not dialled again by anything on a timer: it
      // stays invisible, its agents included, until a pull-to-refresh
      // (`retryMachines`) or the search asks ([reachAllMachines]). That gap is
      // what "it only shows the sessions on one machine" was.
      //
      // A null answer means the account did not say — an older backend, or a
      // status this app does not recognise. That still dials: silence is not
      // evidence of being down, and the previous behaviour is the safe one.
      //
      // Read from `machine.status` rather than `state.nodeOnline`, which the
      // caller sets through an unawaited `_applyNodeStatus`: that happens to
      // assign synchronously today, so both agree, but this loop should not be
      // the thing that breaks if it ever gains an await before the assignment.
      if (_nodeOnlineFromStatus(machine.status) == false) {
        StartupTrace.mark('skipped offline machine ${machine.machineId}');
        continue;
      }
      // Held until the launch's own terminal is up — see [_launchMachineId]. The cached ones were
      // held by the warm start already; this catches the machines the cache did not know.
      if (_heldForLaunch(machine.machineId)) {
        _holdForLaunch(machine.machineId);
        continue;
      }
      dial.add(state);
    }
    unawaited(_connectAfterDeviceLog(dial, load: true));
    unawaited(_sayRemovedWhileDown());
  }

  /// Has the computers that are off and whose key the log took out say so: not dialled, no refusal
  /// tells it of them. One this phone holds a key for is asked nothing.
  Future<void> _sayRemovedWhileDown() async {
    final log = _deviceLog;
    for (final machine in [...machineStates.values]) {
      final machineId = machine.machine.machineId;
      if (log == null || machine.needsLink || machine.nodeOnline != false) {
        continue;
      }
      try {
        if (await _holdsMachineKey(machineId) ||
            await log.linkAsk(machineId) != LinkAsk.removed ||
            await _holdsMachineKey(machineId)) {
          continue;
        }
      } catch (_) {
        continue;
      }
      if (_disposed ||
          machine.needsLink ||
          !identical(machineStates[machineId], machine)) {
        continue;
      }
      machine
        ..needsLink = true
        ..agentLoadStatus = AgentLoadStatus.needsLink;
      _setLinkAsk(machine, LinkAsk.removed);
      notifyListeners();
    }
  }

  /// Dial [states]: at once a machine this phone holds a key for, one already locked
  /// and one a scanned code waits for. A machine with no key here may only be missing from this
  /// phone's copy of the device log — a computer signed in after the phone was — so the log is read
  /// first, briefly, rather than dialling a refusal. [load]: ask a machine that already answers for
  /// its data ([_dialAndLoad]).
  Future<void> _connectAfterDeviceLog(
    List<MachineState> states, {
    required bool load,
  }) async {
    final revision = _authRevision;
    bool current(MachineState state) =>
        _authWorkCurrent(revision) &&
        identical(machineStates[state.machine.machineId], state);
    final waiting = <MachineState>[];
    for (final state in states) {
      final machineId = state.machine.machineId;
      if (state.needsLink ||
          pendingPairing?.machineId == machineId ||
          await _holdsMachineKey(machineId)) {
        if (current(state)) _dialAndLoad(state, load: load);
      } else {
        waiting.add(state);
      }
    }
    if (waiting.isEmpty) return;
    await _deviceLog?.refresh().timeout(
      const Duration(seconds: 5),
      onTimeout: () => false,
    );
    for (final state in waiting) {
      if (current(state)) _dialAndLoad(state, load: load);
    }
  }

  void _dialAndLoad(MachineState state, {required bool load}) {
    _connectMachine(state);
    if (!load) return;
    // ⚠️ **Only ask a machine that is already answering.** `_connectMachine`
    // starts a dial; it does not finish one. Asking here regardless meant
    // `waitUntilReady` sat on a handshake that had not happened yet, spending
    // the inventory budget on the connection rather than on the request — and
    // on a first launch it spent ALL of it, which then read as the machine
    // having gone offline and triggered a `forceReconnect()` that threw the
    // working socket away and started over.
    //
    // A machine that is not ready yet loses nothing: `_onConnectionStatus`
    // calls this the moment its handshake completes, with `force: true`, which
    // is the path every reconnect in the app already takes.
    //
    // Read off the POOL rather than through `_conn`, which would build a
    // connection as a side effect of being asked about one — for a machine
    // `_connectMachine` had just declined to dial, that would be this method
    // quietly undoing its own decision.
    if (_connectionReady(state.machine.machineId)) {
      unawaited(_loadMachineData(state));
    }
  }

  /// A user-triggered reload is in flight.
  ///
  /// Read by the rail's reload button, which spins its glyph and stops taking
  /// clicks while this is true. It is deliberately NOT [machinesLoading]: that
  /// one means "there is nothing on screen yet", and a refresh over a list
  /// already up leaves it false on purpose.
  bool get machinesRefreshing => _retryInFlight != null;

  /// The run itself, so a second press joins the first instead of starting a
  /// second `GET /api/machines` beside it. The button's disabled state makes
  /// this hard to reach by pointer, but ⌘R has no such guard, and neither has
  /// the error strip's own retry.
  Future<void>? _retryInFlight;

  Future<void> retryMachines() {
    if (_disposed) return Future<void>.value();
    final inFlight = _retryInFlight;
    if (inFlight != null) return inFlight;
    late final Future<void> run;
    run = _performRetryMachines().whenComplete(() {
      if (identical(_retryInFlight, run)) {
        _retryInFlight = null;
        if (!_disposed) notifyListeners();
      }
    });
    _retryInFlight = run;
    notifyListeners();
    return run;
  }

  Future<void> _performRetryMachines() async {
    final revision = _authRevision;
    if (!_authWorkCurrent(revision) || status == AppStatus.unauthenticated) {
      return;
    }
    if (currentUser == null) unawaited(_loadProfile());
    // The desk is joined here as well, should the boot not have got that far —
    // [PhoneDesk.ensure] makes that once.
    _desk.ensure();
    zoo.ensure();
    try {
      await refreshMachines();
      if (!_authWorkCurrent(revision)) return;
      _lastError = null;
    } catch (error) {
      if (!_authWorkCurrent(revision)) return;
      _lastError = 'Could not load machines: ${describeApiError(error)}';
      _lastErrorRetryable = true;
      notifyListeners();
      return;
    }
    await Future.wait(expandedMachines.toList().map(reloadMachineData));
    if (_authWorkCurrent(revision)) notifyListeners();
  }

  void toggleExpand(String machineId) {
    if (expandedMachines.contains(machineId)) {
      expandedMachines.remove(machineId);
    } else {
      expandedMachines.add(machineId);
      selectedMachineId = machineId;
      final machine = machineStates[machineId];
      if (machine != null) {
        _connectMachine(machine);
        unawaited(_loadMachineData(machine));
      }
    }
    notifyListeners();
  }

  /// Selects a machine without toggling its tree. Setup/status rows use this
  /// action so clicking an E2EE prompt always opens that machine's setup pane.
  Future<void> selectMachineForSetup(String machineId) async {
    final machine = machineStates[machineId];
    if (machine == null) return;
    _dismissedLinkPrompts.remove(machineId);
    selectedMachineId = machineId;
    expandedMachines.add(machineId);
    // Nothing is torn down here any more. That line existed because the content
    // area was one terminal belonging to whichever machine was selected, so
    // browsing to a second machine's setup form would otherwise have left the
    // first machine's terminal rendering underneath it. Tiles now say what they
    // are on their own and outlive the rail's selection, which makes selecting
    // a machine navigation again — and closing someone's running terminals
    // because they clicked a row would be the surprise, not the fix.
    //
    // The form itself arrives as a tile, which is the only way it can arrive at
    // all: a machine that needs linking has no agents to open.
    showMachinePane(machineId);
    _connectMachine(machine);
    notifyListeners();
  }

  void _connectMachine(MachineState machine) {
    // connFor() starts a new socket and reports `connecting` through onStatus,
    // or returns the existing socket with its current status intact. Do not
    // overwrite an already-connected socket when the user collapses and
    // re-expands the machine row; doing so leaves the UI permanently yellow
    // and disables every agent even though the transport is still ready.
    if (_pool != null) _conn(machine.machine.machineId);
  }

  WsConn _conn(String machineId) {
    // Another account's machine is never dialled (#5592): a dial here is a bug, thrown for a test
    // to catch, never sent.
    if (isSharedMachine(machineId)) {
      throw StateError("Another account's machine is never dialled.");
    }
    final testConnection = connectionForTest;
    if (testConnection != null) return testConnection(machineId);
    // Every machine is dialled through the relay: there is no local CLI to proxy for it.
    final connection = _pool!.connFor(machineId);
    _wireConnectionHooks(connection, machineId);
    return connection;
  }

  /// Whether [machineId]'s socket has finished its handshake — asked of the
  /// connection the app already HOLDS, never of one built for the asking (see
  /// [_autoConnectAndLoadMachines] for why that matters). A test's
  /// [connectionForTest] stands in for the pool here, as it does in [_conn].
  bool _connectionReady(String machineId) {
    final testConnection = connectionForTest;
    if (testConnection != null) return testConnection(machineId).isReady;
    return _pool?[machineId]?.isReady == true;
  }

  /// [machineId]'s connection as the app already HOLDS it, or null — never one built for the
  /// asking, for the same reason as [_connectionReady].
  WsConn? _heldConnection(String machineId) {
    final testConnection = connectionForTest;
    if (testConnection != null) return testConnection(machineId);
    return _pool?[machineId];
  }

  // Every machine hands over the same loopback (HTRL) frames: the relay codec has opened the E2EE
  // envelope before a frame gets here (see `ws/relay_codec.dart`), so there is no per-machine
  // branching left here at all.
  void _wireConnectionHooks(WsConn connection, String machineId) {
    connection.onBinaryFrame = (frame) =>
        _handleTerminalBinary(machineId, frame);
  }

  /// Bulk terminal data for a machine, which may now be feeding several tiles.
  ///
  /// Read the live session identity instead of maintaining a second registry.
  /// Skip unrelated sessions before awaiting: every ignored async call adds a
  /// scheduling turn to the socket's incoming queue. Matching frames enter the
  /// session's ordered renderer queue synchronously, regardless of tab order.
  Future<void> _handleTerminalBinary(String machineId, Uint8List raw) async {
    final targets = panesFor(machineId)
        .map((pane) => pane.session)
        .whereType<TerminalSession>()
        .toList();
    if (targets.isEmpty) return;
    final clear = decodeTerminalLocal(raw);
    if (clear == null) {
      // Undecodable says the transport is wrong, not that one stream is — so
      // it goes to all of them.
      for (final terminal in targets) {
        terminal.transportLost('Binary terminal frame could not be decoded');
      }
      return;
    }
    for (final terminal in targets) {
      if (terminal.streamId == clear.streamId) {
        await terminal.handleBinary(clear);
      }
    }
  }

  Future<bool> _sendTerminalBinary(
    String machineId,
    TerminalBinaryFrame frame,
  ) async {
    final encoded = encodeTerminalLocal(frame);
    if (encoded == null) return false;
    return _conn(machineId).sendTerminalBinary(encoded);
  }

  /// How long a `terminal_open` waits for its machine's handshake — see [_sendTerminalFrame].
  /// The dial's own limit and a select's, near enough: past it the socket is not about to be up.
  static const _openWaitsForHandshake = Duration(seconds: 15);

  /// A terminal frame for [machineId]'s connection — a `terminal_open` held until the handshake
  /// is done, every other frame sent (or refused) at once, as before.
  ///
  /// ⚠️ **Why the open waits (owner, 2026-10-01).** A launch builds its terminal from the cached
  /// agent and capabilities, so the open is made while the socket is still handshaking, and the
  /// socket refused it: the session gave up on it ("Could not send terminal_open"), and nothing
  /// asked again until the machine answered `terminal_capabilities` or its agent list, which reattach
  /// waiting panes — measured at 0.6–0.75s after the socket was ready, every launch. Held here
  /// instead, it leaves the moment the handshake lands, with the request it was made with. Bounded:
  /// a handshake that does not land in [_openWaitsForHandshake] refuses it as before, and the
  /// usual reattach on connect takes over.
  Future<bool> _sendTerminalFrame(
    String machineId,
    String type,
    Map<String, dynamic> payload,
  ) async {
    final connection = _conn(machineId);
    if (type == 'terminal_open' && !connection.isReady) {
      try {
        await connection.waitUntilReady(timeout: _openWaitsForHandshake);
      } catch (_) {
        // Timed out, or the connection was closed meanwhile: the socket refuses the frame below,
        // which is the answer the session already knows how to take.
      }
    }
    return connection.sendTerminalFrame(type, payload);
  }

  /// The machine a launch dials ALONE — the one the phone last had an agent open on — while every
  /// other machine waits in [_heldMachines]; null once they have been let go, and on a launch that
  /// had nothing to put first.
  ///
  /// ⚠️ **Why a launch dials one machine first (owner, 2026-10-01).** Every machine the account
  /// had was dialled at once: a relay socket, an E2EE handshake, `terminal_capabilities`, a full
  /// agent list and a P2P negotiation EACH, seven or eight of them on a phone, all in the same
  /// second as the one terminal the person is waiting to see — which is on one machine. On one
  /// machine a launch measured 3.3s to a ready socket; the work on the others added nothing anybody
  /// was looking at. The rest are let go the moment that terminal shows its first frame
  /// ([_releaseOnFirstFrame]), when Find opens ([reachAllMachines]), or after
  /// [_heldMachinesRelease] whatever happens; and a machine is dialled the moment one of its own
  /// agents is opened, held or not ([_conn] dials what it does not hold).
  ///
  /// What it costs: for those few seconds the other machines' sessions read from the cache, as
  /// `connecting`, and anything they announce in that time (a finished turn, a question) arrives
  /// as soon as they are dialled rather than at once.
  String? _launchMachineId;
  final Set<String> _heldMachines = {};
  Timer? _heldMachinesTimer;
  static const _heldMachinesRelease = Duration(seconds: 5);

  /// Whether [machineId] is one the launch is holding back — see [_launchMachineId] — or one it has
  /// let go of that is still waiting for its turn to dial ([_releaseQueue]).
  bool _heldForLaunch(String machineId) =>
      (_launchMachineId != null && machineId != _launchMachineId) ||
      _releaseQueue.contains(machineId);

  /// Hold [machineId] back for the launch — a machine [_heldForLaunch] says is held. Nothing to do
  /// for one already let go: it is waiting in [_releaseQueue], which dials it in its turn.
  void _holdForLaunch(String machineId) {
    if (_launchMachineId != null) _heldMachines.add(machineId);
  }

  /// The machines the launch let go of that have not dialled yet, in the order they go — see
  /// [_dialReleasedInTurn].
  final List<String> _releaseQueue = [];

  /// The let-go machines dialling now, each with the timer that ends its turn if nothing else does
  /// first ([_endReleaseTurn]).
  final Map<String, Timer> _releaseTurns = {};

  /// How many let-go machines dial at once, and how long one may hold its turn.
  static const _releaseTurnsAtOnce = 3;
  static const _releaseTurnLimit = Duration(seconds: 4);

  /// Since the launch let its held machines go — the offsets in their timeline lines.
  Stopwatch? _releaseClock;

  /// Let go of every machine the launch held back. Idempotent; [why] goes to the startup timeline.
  ///
  /// [atOnce] dials all of them now, and with them any still waiting their turn — for a person
  /// asking for every machine (Find), and for a launch that turned out to have nothing to put
  /// first. Otherwise they dial a few at a time ([_dialReleasedInTurn]).
  void _releaseHeldMachines(String why, {bool atOnce = false}) {
    if (_launchMachineId != null) {
      _launchMachineId = null;
      _heldMachinesTimer?.cancel();
      _heldMachinesTimer = null;
      final held = _heldMachines.toList();
      _heldMachines.clear();
      if (_disposed) return;
      StartupTrace.mark(
        'launch: letting ${held.length} held machine(s) go '
        '${atOnce ? 'at once' : '$_releaseTurnsAtOnce at a time'} · $why',
      );
      for (final machineId in held) {
        if (!_releaseQueue.contains(machineId)) _releaseQueue.add(machineId);
      }
      _releaseClock = Stopwatch()..start();
    } else if (!atOnce || _releaseQueue.isEmpty || _disposed) {
      return;
    } else {
      StartupTrace.mark(
        'launch: dialling the ${_releaseQueue.length} machine(s) still '
        'waiting their turn · $why',
      );
    }
    if (!atOnce) {
      _dialReleasedInTurn();
      return;
    }
    final waiting = _releaseQueue.toList();
    _releaseQueue.clear();
    for (final timer in _releaseTurns.values) {
      timer.cancel();
    }
    _releaseTurns.clear();
    _releaseClock = null;
    for (final machineId in waiting) {
      _dialReleased(machineId);
    }
  }

  /// Dial the next let-go machines while fewer than [_releaseTurnsAtOnce] are dialling.
  ///
  /// ⚠️ **Why a few at a time (owner, 2026-10-02).** Let go all at once, the six to nine other
  /// machines of a large account each made a credential, a key mint and a signature, decrypted and
  /// parsed an agent list, and wrote the machine cache — all on the UI thread, in the same second,
  /// right after the terminal somebody had just opened came up. That second is the stutter in the
  /// terminal at the start of every launch. A turn is over when the machine's list has been read
  /// or its dial failed ([_endReleaseTurn]), or after [_releaseTurnLimit] whatever happens: a slow
  /// machine never stops the next from dialling.
  ///
  /// What it costs: the last of ten machines dials a few seconds later than it did. Anything that
  /// asks for a machine still waiting dials it on the spot — opening one of its agents ([_conn]),
  /// Find ([reachAllMachines]), a pull to refresh ([retryMachines]).
  void _dialReleasedInTurn() {
    while (!_disposed &&
        _releaseTurns.length < _releaseTurnsAtOnce &&
        _releaseQueue.isNotEmpty) {
      final machineId = _releaseQueue.removeAt(0);
      if (!_dialReleased(machineId)) continue;
      StartupTrace.mark(
        'launch: dialling ${_shortId(machineId)} · ${_releaseQueue.length} '
        'still waiting${_sinceRelease()}',
      );
      _releaseTurns[machineId] = Timer(
        _releaseTurnLimit,
        () => _endReleaseTurn(machineId, 'turn limit'),
      );
    }
    if (_releaseQueue.isEmpty &&
        _releaseTurns.isEmpty &&
        _releaseClock != null) {
      StartupTrace.mark('launch: every held machine dialled${_sinceRelease()}');
      _releaseClock = null;
    }
  }

  /// [machineId]'s turn is over — its list landed, its dial failed, or its time ran out ([why]) —
  /// and the next machine may dial. Nothing for a machine that has no turn.
  void _endReleaseTurn(String machineId, String why) {
    final turn = _releaseTurns.remove(machineId);
    if (turn == null) return;
    turn.cancel();
    StartupTrace.mark(
      'launch: ${_shortId(machineId)} turn over · $why${_sinceRelease()}',
    );
    _dialReleasedInTurn();
  }

  /// Dial one let-go machine. True when that started a dial; false for a machine gone from the
  /// account, one it reports down, and one something else has dialled already.
  bool _dialReleased(String machineId) {
    final state = machineStates[machineId];
    // Gone from the account since — `_refreshMachines` dropped it.
    if (state == null) return false;
    final listed = machines
        .where((machine) => machine.machineId == machineId)
        .firstOrNull;
    // Down as the account last said: the launch skips those too ([_autoConnectAndLoadMachines]).
    if (listed != null && _nodeOnlineFromStatus(listed.status) == false) {
      return false;
    }
    final dialledAlready = _pool?[machineId] != null;
    _connectMachine(state);
    return !dialledAlready && _pool?[machineId] != null;
  }

  String _sinceRelease() {
    final clock = _releaseClock;
    return clock == null ? '' : ' +${clock.elapsedMilliseconds}ms';
  }

  /// A state just made for a machine whose socket the app ALREADY holds — dialled before there was
  /// a state to report to (`_warmStartMachines` dials the launch's machine ahead of the cache parse).
  /// Whatever that socket said meanwhile went nowhere ([_onConnectionStatus] needs the state), so it
  /// is said again here: a socket that is up replays its `connected`, which is what starts the agent
  /// list, the sync timer and the rest; one still dialling is at least shown as dialling.
  void _adoptConnection(MachineState state) {
    final machineId = state.machine.machineId;
    final connection = _pool?[machineId];
    if (connection == null) return;
    if (connection.isReady) {
      _onConnectionStatus(machineId, ConnectionStatus.connected);
    } else if (state.connectionStatus == ConnectionStatus.disconnected) {
      state.connectionStatus = ConnectionStatus.connecting;
    }
  }

  /// Drop the launch's hold without dialling anything — signing out, or the notifier going away.
  void _forgetLaunchHold() {
    _preDialled = null;
    _launchMachineId = null;
    _heldMachines.clear();
    _heldMachinesTimer?.cancel();
    _heldMachinesTimer = null;
    _releaseQueue.clear();
    for (final turn in _releaseTurns.values) {
      turn.cancel();
    }
    _releaseTurns.clear();
    _releaseClock = null;
  }

  /// Let the held machines go once [terminal] shows its first frame — the screen a launch is for
  /// is up, and nothing on it is waiting any more. See [_launchMachineId].
  void _releaseOnFirstFrame(TerminalSession terminal) {
    void check() {
      if (!terminal.hasRenderedFrame) return;
      terminal.removeListener(check);
      _releaseHeldMachines('first terminal live');
    }

    terminal.addListener(check);
  }

  /// The longest an agent list waits for the terminal on screen — see [_yieldToFocusedTerminal].
  static const _listYield = Duration(milliseconds: 1500);

  /// Let the terminal on screen answer before [machine]'s agent list is asked for — at launch, and
  /// on a reconnect.
  ///
  /// ⚠️ **Why the list waits (owner, 2026-10-01).** The terminal a launch reopens and the machine's
  /// agent list left on the same connection in the same instant, and the terminal came second: on
  /// every launch measured (ten of ten) its `terminal_ready` arrived in the same second as the
  /// list's reply, which took 1.1–3.0s for 134 agents. The machine builds that reply for every
  /// agent at once, stopped ones included (`agents_list` in the CLI's `backendSocket.ts`), and the
  /// one stream somebody was waiting to type into queued behind it.
  ///
  /// Nothing on screen needs the list first. A launch draws from last run's
  /// ([MachineState.agentsFromCache]); a reconnect — back after minutes in the background, or
  /// across a network change — still holds the list it read before the drop
  /// ([_listHeldThroughDrop]), and reopens the
  /// terminal from it ([_reopenFromHeldList]). Any other read waits for nothing: the list there
  /// is the news somebody asked for. Over the moment the terminal shows its first live frame or
  /// stops opening (failed, taken, gone), and after [_listYield] whatever happens: the list never
  /// waits on a terminal that is not coming.
  ///
  /// What it costs: for up to that long, an agent deleted elsewhere since the list was read is
  /// still drawn (`_AgentGone` in `terminal_page.dart` needs the real list), and the list's news —
  /// a new agent, a rename — arrives that much later.
  Future<void> _yieldToFocusedTerminal(MachineState machine) async {
    if (!machine.agentsFromCache && !_listHeldThroughDrop(machine)) return;
    final pane = focusedPane;
    final terminal = pane?.session;
    if (pane == null ||
        terminal == null ||
        pane.machineId != machine.machine.machineId) {
      return;
    }
    await _untilTerminalLive(terminal, _listYield);
  }

  /// Whether [machine]'s agent list was read from it, but over a socket that has dropped since
  /// ([MachineState.agentsListedAt] is cleared by the drop): a reconnect's list, still on screen
  /// while the machine is asked again.
  bool _listHeldThroughDrop(MachineState machine) =>
      machine.agentLoadStatus == AgentLoadStatus.loaded &&
      !machine.agentsFromCache &&
      machine.agentsListedAt == null;

  /// Until [terminal] shows its first live frame or stops opening (failed, taken, gone) — and never
  /// longer than [bound], so nothing waits on a terminal that is not coming.
  Future<void> _untilTerminalLive(
    TerminalSession terminal,
    Duration bound,
  ) async {
    // `controlling` without a frame is a `terminal_ready` whose keyframe is on its way: still worth
    // the wait, the screen is not live until it lands.
    bool over() {
      if (terminal.hasRenderedFrame) return true;
      final status = terminal.status;
      return status != TerminalSessionStatus.opening &&
          status != TerminalSessionStatus.controlling;
    }

    if (over()) return;
    final done = Completer<void>();
    void check() {
      if (!done.isCompleted && over()) done.complete();
    }

    // A session closed meanwhile never notifies again; this is what ends the wait then.
    final timer = Timer(bound, () {
      if (!done.isCompleted) done.complete();
    });
    terminal.addListener(check);
    await done.future;
    timer.cancel();
    terminal.removeListener(check);
  }

  /// Start dialling last run's machines without waiting for `/api/machines`.
  ///
  /// ⚠️ **The whole point is the socket, not the list.** A relay dial plus the
  /// E2EE handshake is around 1.5 seconds on a phone, and it used to begin only
  /// after the machine list had been fetched — ~700ms during which the app knew
  /// every machine id it needed from the last run and did nothing with them. The
  /// two overlap now, so by the time the real list lands its machines are
  /// already connected or most of the way there.
  ///
  /// **The fetch always wins.** `_refreshMachines` rebuilds `machineStates` from
  /// what the account says, keeping the entries this made (`machineStates.update`
  /// with `ifAbsent`) and dropping any machine that is no longer there — with
  /// its socket, through the `removeWhere` that already handles a machine
  /// disappearing between refreshes. Nothing here is shown to the user as fact:
  /// the tiles it creates carry no agents until a real list arrives.
  ///
  /// Skipped entirely once a fetch has already populated the list — a
  /// re-bootstrap after a sign-in has nothing to warm up, and warming from a
  /// cache that the fetch has already superseded would be a step backwards.
  ///
  /// **The one visible cost.** A machine unlinked from the account since the
  /// last run shows for the length of the fetch — under a second — and then goes
  /// when the real list arrives. Accepted deliberately: the cache holds only
  /// machines the account itself reported as up, unlinking is rare and is done
  /// deliberately by the person who would see this, and the alternative is the
  /// blank screen that every launch used to show instead.
  Future<void> _warmStartMachines() async {
    final cache = _machineCache;
    if (cache == null || _disposed) return;
    final revision = _authRevision;
    // The reads were started at the top of [bootstrap] and are normally in hand by now. Taken
    // before any await; the cache's once, so a later warm start (a sign-in in this run) reads what
    // is on disk then.
    final launchRead = lastOpenedAgent.prefetched;
    final pendingRaw =
        _launchCacheRead ??
        StartupTrace.time('boot.machineCacheRead', cache.readRaw);
    _launchCacheRead = null;
    final pendingRecord =
        _launchRecordRead ??
        StartupTrace.time('boot.machineLaunchRead', cache.readLaunchRaw);
    _launchRecordRead = null;
    AgentRef? launchAgent;
    if (launchRead != null) {
      try {
        // Bounded: a record slower than the cache is not worth holding the dial for, and a launch
        // without it simply dials everything, as it always did.
        launchAgent = await launchRead.timeout(
          const Duration(milliseconds: 300),
          onTimeout: () => null,
        );
      } catch (_) {
        launchAgent = null;
      }
    }
    if (_disposed || !_authWorkCurrent(revision)) return;
    final launchMachine = launchAgent?.machineId;
    // ⚠️ **The launch's machine is dialled before the cache is parsed (owner, 2026-10-01).** A dial
    // needs nothing but the id, and the parse of every agent of every machine is the longest step
    // before it (273–629ms measured, more on a bigger account). Only when the text names that
    // machine, which means this account had it, up, at the end of the last run — the cache keeps
    // nothing else. The state for it is made below, from the parse, and adopts the socket
    // ([_adoptConnection]); a parse that turns out not to list it closes the socket again.
    //
    // The hold on the other machines ([_launchMachineId]) starts here too, not after the parse:
    // `/api/machines` can land while the cache is still being parsed, and the dial-everything it
    // does then ([_autoConnectAndLoadMachines]) has to find the hold already in place.
    String? dialledEarly;
    void holdAndDialEarly(String machineId, String source) {
      _launchMachineId = machineId;
      _heldMachinesTimer?.cancel();
      _heldMachinesTimer = Timer(
        _heldMachinesRelease,
        () => _releaseHeldMachines('launch budget spent'),
      );
      if (_pool != null) {
        final already = dialledEarly == machineId;
        dialledEarly = machineId;
        StartupTrace.mark(
          already
              ? 'launch: its machine is already dialling from the hint · $source'
              : 'launch: dialling its machine before the cache parse · $source',
        );
        _conn(machineId);
      }
    }

    // A socket dialled above for a machine nothing went on to make a state for — closed, or it
    // would redial for the rest of the session with nobody listening.
    void dropUnclaimedDial() {
      final machineId = dialledEarly;
      if (machineId != null && !machineStates.containsKey(machineId)) {
        unawaited(_pool?.closeMachine(machineId));
      }
    }

    bool nothingYet() => machines.isEmpty && machineStates.isEmpty;

    // The hint's dial ([_preDialFromHint]): this launch's early dial when the agent it reopens is
    // on that machine — kept, adopted with its state below, closed by [dropUnclaimedDial] if no
    // state ever claims it. A hint naming another machine was a guess that missed: let go.
    final preDialled = _preDialled;
    _preDialled = null;
    if (preDialled != null) {
      if (preDialled == launchMachine) {
        dialledEarly = preDialled;
      } else if (!machineStates.containsKey(preDialled)) {
        StartupTrace.mark(
          'launch: the hint dialled ${_shortId(preDialled)}, the agent reopened '
          'is elsewhere — closing it',
        );
        unawaited(_pool?.closeMachine(preDialled));
      }
    }

    // ⚠️ **The launch's own machine first, from the launch record (owner, 2026-10-02).** The
    // record holds that one machine — its agents and its capabilities — and nothing else, so it is
    // read and parsed in a fraction of the time the whole cache takes (see
    // [MachineCache.parseLaunch]). Its terminal is drawn from it, and the rest of the account
    // follows when the whole cache has been parsed below. Only when the record has the very agent
    // being reopened: anything less, and the launch waits for the whole cache as it did before.
    final record = await pendingRecord;
    if (_disposed || !_authWorkCurrent(revision)) return;
    CachedMachine? first;
    List<Machine>? firstMachines;
    if (launchAgent != null &&
        record != null &&
        nothingYet() &&
        record.contains('"${launchAgent.machineId}"')) {
      holdAndDialEarly(launchAgent.machineId, 'launch record');
      first = await StartupTrace.time(
        'boot.machineLaunchParse',
        () => cache.parseLaunch(
          record,
          machineId: launchAgent!.machineId,
          agentId: launchAgent.agentId,
        ),
      );
      if (_disposed || !_authWorkCurrent(revision)) {
        dropUnclaimedDial();
        return;
      }
      // The fetch landed during the parse: it is the truth, and made the state itself.
      if (first != null && !nothingYet()) first = null;
      if (first != null) {
        final machine = first.machine;
        final state = machineStates.putIfAbsent(
          machine.machineId,
          () => MachineState(machine),
        );
        _warmFromCache(state, first);
        // Not held: it is the machine the hold puts first.
        _connectMachine(state);
        if (machine.machineId == dialledEarly) _adoptConnection(state);
        // Kept to tell, after the parse below, whether the fetch has replaced it since.
        firstMachines = [machine];
        machines = firstMachines;
        StartupTrace.mark(
          'warm-started its machine from the launch record, '
          '${first.agents.length} agent(s)',
        );
        notifyListeners();
      }
    }
    final raw = await pendingRaw;
    if (_disposed || !_authWorkCurrent(revision)) {
      dropUnclaimedDial();
      return;
    }
    if (raw == null) {
      // No cache beside the record: whatever the record started is all there is. A hold it put in
      // place has nothing else to hold — the fetch dials the rest.
      _releaseHeldMachines('cache unreadable', atOnce: true);
      dropUnclaimedDial();
      return;
    }
    if (dialledEarly == null &&
        _launchMachineId == null &&
        launchMachine != null &&
        nothingYet() &&
        raw.contains('"$launchMachine"')) {
      holdAndDialEarly(launchMachine, 'cache');
    }
    final cached = await StartupTrace.time(
      'boot.machineCache',
      () => cache.parse(raw),
    );
    if (_disposed || !_authWorkCurrent(revision)) {
      dropUnclaimedDial();
      return;
    }
    if (cached.isEmpty) {
      // Nothing usable after all: the hold has no machine to put first, so it is let go — the
      // fetch dials everything, as a launch with no cache always did.
      _releaseHeldMachines('cache unreadable', atOnce: true);
      dropUnclaimedDial();
      return;
    }
    // The fetch got there first — it is the truth, and this has nothing to add. Its own dial
    // honoured the hold; a launch machine the account no longer lists ends it. With the launch
    // record drawn, `machines` is that record's list until the fetch replaces it.
    final fetchLanded = firstMachines == null
        ? !nothingYet()
        : !identical(machines, firstMachines);
    if (fetchLanded) {
      final held = _launchMachineId;
      if (held != null && !machineStates.containsKey(held)) {
        _releaseHeldMachines('launch machine not on the account', atOnce: true);
      }
      dropUnclaimedDial();
      return;
    }
    // The text named the launch machine, but the parse did not list it as one to dial — a match
    // elsewhere in the document. Nothing to put first, then. Not once the record has drawn it:
    // that machine is real, and dialling.
    final held = _launchMachineId;
    if (first == null &&
        held != null &&
        !cached.any(
          (entry) =>
              entry.machine.machineId == held &&
              entry.machine.authMode == MachineAuthMode.remote,
        )) {
      _releaseHeldMachines('launch machine not cached', atOnce: true);
    }
    var warmed = 0;
    var warmedAgents = 0;
    final warmMachines = <Machine>[];
    final warmStates = <MachineState>[];
    for (final entry in cached) {
      final machine = entry.machine;
      // A viewer reaches every machine through the relay; a cached entry that
      // claims to be this computer has no meaning on a phone and no local
      // endpoint to dial, so it waits for the fetch like it always did.
      if (machine.authMode != MachineAuthMode.remote) continue;
      // Drawn already, from the launch record, and dialling: kept where the cache lists it.
      if (first != null && machine.machineId == first.machine.machineId) {
        warmMachines.add(first.machine);
        warmed++;
        warmedAgents += first.agents.length;
        continue;
      }
      final state = machineStates.putIfAbsent(
        machine.machineId,
        () => MachineState(machine),
      );
      _warmFromCache(state, entry);
      warmedAgents += entry.agents.length;
      // ⚠️ **The dial, and ONLY the dial. No `_loadMachineData` here.**
      //
      // Asking for the agent list at this point was a real bug, and an ugly one
      // to watch: the socket is a few milliseconds old, so `waitUntilReady` was
      // waiting on a handshake that had not begun. Any hiccup on that first dial
      // — and a cold relay socket has them — reached `_onDone`, which rejects
      // every waiter with "WS disconnected". That is NOT a `WsRequestTimeout`,
      // so it fell to the generic branch and painted **Disconnected** over a
      // machine that was merely still connecting. `_autoConnectAndLoadMachines`
      // then asked again a second later, waited out the full ten-second
      // inventory budget, and `forceReconnect()` tore the socket down and
      // redialled from scratch. The screen showed Attaching → Disconnected →
      // Attaching → Live across twelve seconds, for a machine that had answered
      // in one.
      //
      // Nothing is lost by leaving it out. `_onConnectionStatus` calls
      // `_loadMachineData` the moment the handshake actually completes — that is
      // how every other connection in the app gets its list — and the agents
      // from the cache are already on screen meanwhile. The warm start's job is
      // to have the socket ALREADY OPEN when that happens, which is where its
      // second and a half comes from; the request itself was never the part
      // worth racing.
      //
      // Except for a machine the launch holds back — see [_launchMachineId]. Its cached
      // agents are on screen all the same; only the socket waits.
      if (_heldForLaunch(machine.machineId)) {
        _holdForLaunch(machine.machineId);
      } else if (machine.machineId == dialledEarly) {
        // Its socket came up before this state existed — see `dialledEarly` above — and is taken
        // now, before `dropUnclaimedDial` below closes it: not one to wait on the device log.
        _connectMachine(state);
        _adoptConnection(state);
      } else {
        // A machine with no key here reads the device log first ([_connectAfterDeviceLog]).
        warmStates.add(state);
      }
      warmMachines.add(machine);
      warmed++;
    }
    dropUnclaimedDial();
    // The record's machine, which a cache from another write may not list: still on screen.
    if (first != null &&
        !warmMachines.any(
          (machine) => machine.machineId == first!.machine.machineId,
        )) {
      warmMachines.insert(0, first.machine);
    }
    if (warmed == 0) return;
    unawaited(_connectAfterDeviceLog(warmStates, load: false));
    // ⚠️ Published to `machines` as well, because every screen indexes agents
    // through THAT list (`agentIndex`, `filterableMachines`) rather than through
    // `machineStates` — without this the warm start would have opened the
    // sockets and drawn nothing, which is half the win and all of the risk.
    //
    // Replaced wholesale by `_refreshMachines` the moment the fetch lands: it
    // assigns `machines` from the account's own answer and drops any state not
    // in it, so nothing cached outlives the round-trip it was covering.
    machines = warmMachines;
    StartupTrace.mark(
      'warm-started $warmed machine(s), $warmedAgents agent(s)',
    );
    notifyListeners();
  }

  /// What last run cached for [state]'s machine — its agents and its capability reply — put in
  /// place for the launch to draw from ([_warmStartMachines]).
  void _warmFromCache(MachineState state, CachedMachine entry) {
    // ⚠️ **The agents go in as PROVISIONAL, and the flag below is what keeps
    // them honest.** With them the phone draws its terminal — the right
    // agent's name on it, from the record it already had — while the real list
    // is still crossing the network, instead of showing a spinner for two
    // seconds and then the same screen.
    //
    // `agentLoadStatus` stays `loading`, not `loaded`: every screen reads that
    // to mean the machine still owes a list, so the refresh indicators, the
    // empty states and `_machineStillComing` all keep behaving as though
    // nothing had arrived — which is the truth. What these give is a name to
    // draw and an id to open, not a claim that the list is settled.
    if (entry.agents.isNotEmpty) {
      state.agents = entry.agents;
      state.agentsFromCache = true;
      for (final agent in entry.agents) {
        if (!state.asksAtLimit(agent)) continue;
        agentNotices.limitKept((
          machineId: entry.machine.machineId,
          agentId: agent.id,
        ), agent.accountState!);
      }
    }
    // ⚠️ **The capability reply is replayed so a terminal can attach without
    // waiting for the negotiation round-trip.** `_canAttachAgent` requires
    // `terminalCapabilityAvailable`, which is otherwise only true once
    // `terminal_capabilities` has crossed the network — the last gate on the
    // launch, and worth about 700ms of it.
    //
    // Safe in the direction that matters. Only a reply that SAID the terminal
    // works is ever cached, the live negotiation runs regardless and
    // overwrites this within the second, and a machine that has genuinely lost
    // its tmux answers `available: false` — at which point
    // `_applyTerminalCapabilities` clears the flag and every screen reverts to
    // what it would have shown anyway. The narrow cost of being wrong is one
    // `terminal_open` that fails and is retried, against a second saved on
    // every launch that is right.
    final capabilities = entry.capabilities;
    if (capabilities != null) {
      _applyTerminalCapabilities(state, capabilities);
      // ⚠️ NOT `terminalCapabilityLoaded`-as-settled: the live negotiation
      // still has to run, and `_loadTerminalCapabilities` keys off its own
      // in-flight future rather than this flag, so replaying here cannot
      // suppress it.
    }
  }

  /// The least time `agents_list` gets, however long the handshake before it
  /// took. Short enough that a dead machine is still reported promptly, long
  /// enough for one round-trip over a relay on a mobile connection.
  static const _agentsListFloor = Duration(seconds: 4);

  static Duration _atLeast(Duration value, Duration floor) =>
      value < floor ? floor : value;

  Future<void> _loadMachineData(
    MachineState machine, {
    bool force = false,
  }) async {
    if (!_machineWorkCurrent(machine, _authRevision)) return;
    if (machine.agentLoadStatus == AgentLoadStatus.loaded && !force) return;
    final inFlight = machine.agentsLoadInFlight;
    if (inFlight != null) return inFlight;
    final revision = _authRevision;
    final work = machine._work;
    late final Future<void> load;
    load = _performMachineDataLoad(machine).whenComplete(() {
      if (identical(machine.agentsLoadInFlight, load)) {
        machine.agentsLoadInFlight = null;
      }
      // A line that came up under this load, or a machine that came back, was handed this load in
      // place of one of its own, and a list from before it does not say who works there now.
      if (_machineWorkCurrent(machine, revision) &&
          !identical(work, machine._work) &&
          !machine._work.known &&
          machine.connectionStatus == ConnectionStatus.connected &&
          machine.nodeOnline != false) {
        unawaited(_loadMachineData(machine, force: true));
      }
      // A machine the launch let go of has had its say: the next one may dial
      // ([_dialReleasedInTurn]).
      _endReleaseTurn(
        machine.machine.machineId,
        machine.agentLoadStatus == AgentLoadStatus.loaded
            ? 'listed ${machine.agents.length} agent(s)'
            : 'list not read',
      );
    });
    machine.agentsLoadInFlight = load;
    return load;
  }

  Future<void> _performMachineDataLoad(MachineState machine) async {
    final revision = _authRevision;
    // ⚠️ Agents restored from the cache do NOT count as "had agents". This is a
    // first load wearing last run's names: `agentsRefreshing` would render it as
    // a quiet background refresh over a list that had been confirmed, and this
    // list has not been. Kept as `loading`, every screen treats the machine as
    // still owing its list, which it does.
    final hadAgents = machine.agents.isNotEmpty && !machine.agentsFromCache;
    machine.agentsRefreshing = hadAgents;
    if (!hadAgents) machine.agentLoadStatus = AgentLoadStatus.loading;
    machine.agentsLoadError = null;
    notifyListeners();
    final connection = _conn(machine.machine.machineId);
    final deadline = Stopwatch()..start();
    // When the list was asked for — what a timeout is measured against, to tell a machine that
    // went quiet from one that is answering everything else first (see the catch below).
    DateTime? listAskedAt;
    _LineWork? work;
    debugPrint('agents_list start: ${machine.machine.machineId}');
    if (kTypingTrace) {
      typingEvent(
        'list load ${_shortId(machine.machine.machineId)}: start'
        ' (had list: $hadAgents)',
      );
    }
    try {
      const inventoryTimeout = Duration(seconds: 10);
      // ⚠️ **The handshake has its OWN budget, and running out of it is not a
      // failure.** These were one ten-second budget shared between waiting for
      // the socket and asking through it, which is the single worst mechanism in
      // this launch path: a caller that asked before the socket was up spent the
      // whole budget waiting, the timeout landed on `agents_list`, the handler
      // below read that as the node having gone offline, and `forceReconnect()`
      // tore down a socket that was seconds from ready — then the redial did it
      // all again. Measured on a cold launch: twelve seconds of
      // `Attaching → Disconnected → Attaching → Live` for a machine that had
      // answered in two.
      //
      // Separated, "the socket is not up yet" resolves as what it is — nothing
      // has been asked, so nothing has failed. The load simply returns, leaving
      // `agentLoadStatus` on `loading`; `_onConnectionStatus` runs it again with
      // `force: true` the moment the handshake completes, which is how every
      // reconnect in the app already gets its list.
      //
      // Callers still avoid asking early where they can (see
      // `_autoConnectAndLoadMachines`, `_applyNodeStatus`) — this is the floor
      // under all of them, not a licence to ignore it.
      try {
        await StartupTrace.time(
          'agents.waitUntilReady',
          () => connection.waitUntilReady(timeout: inventoryTimeout),
        );
      } on WsRequestTimeout {
        if (!_machineWorkCurrent(machine, revision)) return;
        machine.agentsRefreshing = false;
        StartupTrace.mark(
          'agents_list deferred: handshake pending '
          '${machine.machine.machineId}',
        );
        notifyListeners();
        return;
      }
      if (!_machineWorkCurrent(machine, revision)) return;
      // What the connection spent is subtracted so a machine that is up but slow
      // to answer still fails inside a sensible total, with a floor so the
      // request always gets a fair hearing of its own.
      final remaining = _atLeast(
        inventoryTimeout - deadline.elapsed,
        _agentsListFloor,
      );
      final capabilities = _loadTerminalCapabilities(
        machine,
        connection,
        revision,
      );
      // The terminal on screen first, at launch and on a reconnect — see [_yieldToFocusedTerminal].
      // Outside [remaining]: the wait is the phone's choice, not the machine being slow to answer.
      await _yieldToFocusedTerminal(machine);
      if (!_machineWorkCurrent(machine, revision)) return;
      listAskedAt = syncClock();
      work = machine._work;
      final turnsRead = machine._turnsRead;
      final asked = kTypingTrace ? (Stopwatch()..start()) : null;
      if (kTypingTrace) {
        typingEvent('list load ${_shortId(machine.machine.machineId)}: ask');
      }
      final response = await StartupTrace.time(
        'agents.list',
        () => connection.request(
          'agents_list',
          payload: kAgentsListPayload,
          timeout: remaining,
        ),
      );
      if (!_machineWorkCurrent(machine, revision)) return;
      final rawAgents = response['agents'] as List<dynamic>? ?? [];
      _lastTurnsListed(machine, rawAgents, turnsRead);
      final agents = StartupTrace.timeSync(
        'agents.parse ${_shortId(machine.machine.machineId)} '
        '(${rawAgents.length} agent(s))',
        () => rawAgents
            .map((item) => Agent.fromJson(item as Map<String, dynamic>))
            .toList(),
      );
      // Kept for the next launch, as the daemon sent it — see [MachineCache].
      //
      // ⚠️ Written out HERE, not left to the next refresh. The machine list is
      // saved when `/api/machines` lands, which is always before any machine has
      // answered with its agents — so a cache that only went out with that save
      // would be a launch behind forever, and a first run would never cache
      // agents at all. Never awaited: this is for the next launch and must not
      // add a disk write to the one in progress.
      final cache = _machineCache;
      if (cache != null) {
        cache.rememberAgents(machine.machine.machineId, [
          for (final item in rawAgents)
            if (item is Map<String, dynamic>) item,
        ]);
        // Several machines answering together write once: a save asked for while an older one
        // still waits replaces it, and the encode is off the UI thread ([MachineCache.save]).
        _writeMachineCache(cache);
      }
      if (asked != null) {
        typingEvent(
          'list load ${_shortId(machine.machine.machineId)}: answered'
          ' in ${asked.elapsedMilliseconds}ms (${agents.length} agents)',
        );
      }
      final before = machine.agents;
      _replaceAgents(machine, agents);
      _readWork(machine, work, rawAgents);
      _lookForSentMessages(machine, before, rawAgents);
      machine.agentLoadStatus = AgentLoadStatus.loaded;
      machine.agentsListedAt = syncClock();
      machine.agentsRefreshing = false;
      machine.agentsLoadError = null;
      debugPrint(
        'agents_list success: ${machine.machine.machineId} '
        '(${machine.agents.length} agents)',
      );
      // Publish discovery immediately. The capability loader attaches waiting
      // panes when its reply arrives; either response may finish first.
      if (machine.terminalCapabilityLoadInFlight == null) {
        // The machine answered its agent list; nobody asked.
        _attachPendingPanes(machine, intent: AttachIntent.automatic);
        _autoPickFirstAgent();
      }
      notifyListeners();
      await capabilities;
      return;
    } catch (error) {
      if (!_machineWorkCurrent(machine, revision)) return;
      machine.agentsRefreshing = false;
      // Slow, or refused: this line may not be asked again for minutes, and its beats say who works
      // meanwhile. Where the line itself went, the next one asks, and the marks stand until then.
      work?.known = true;
      if (identical(work, machine._work) &&
          machine.connectionStatus == ConnectionStatus.connected) {
        _endWorkBefore(machine);
      }
      final heard = connection.lastHeardFromMachineAt;
      if (error is WsRequestTimeout &&
          listAskedAt != null &&
          heard != null &&
          heard.isAfter(listAskedAt)) {
        // ⚠️ **Slow, not gone (owner, 2026-10-01).** The machine sealed frames to this connection
        // after the list was asked for, so its session is alive and the list is only behind the
        // rest of its traffic. Read as offline, this took the machine down — its agents off every
        // screen, the one on Home included — and redialled, which started the whole launch over
        // on a relay already behind. Nothing is reported; the list is asked again shortly, while
        // the cached one, if any, keeps standing in.
        machine.agentsLoadError = null;
        if (!hadAgents) _askSlowMachineAgain(machine, revision);
      } else if (error is WsRequestTimeout) {
        machine.agentsLoadError = computerOfflineLine(
          machine.machine.displayName,
        );
        _recoverStaleSession(machine, connection);
      } else if (connection.isClosed || machine.nodeOnline == false) {
        machine.agentsLoadError = 'Could not load harnesses: $error';
      } else {
        // ⚠️ **The socket dropped mid-request and is already redialling — that
        // is not a failure to report, it is a wait to keep waiting.**
        //
        // `_onDone` rejects every pending waiter with "WS disconnected" and then
        // schedules a reconnect, so this branch is reached routinely on a first,
        // cold dial. Treated as an error it painted **Disconnected** across a
        // machine that was seconds from answering, and `_onConnectionStatus`
        // re-requests the list the moment the retry lands anyway — so the error
        // was not only wrong, it was about to be replaced by the right screen.
        //
        // Left null, every surface keeps showing the connecting state it was
        // already showing, which is what is actually happening.
        machine.agentsLoadError = null;
      }
      // A NO_PEER_LINK close already set needsLink (via onLocalFailure) perhaps a microtask before
      // this catch runs — don't downgrade that specific, actionable state back to a generic error.
      //
      // A drop that is retrying is left alone for the same reason: `error` there
      // would strand the machine on a dead end, when the redial is in flight.
      if (!hadAgents &&
          machine.agentsLoadError != null &&
          machine.agentLoadStatus != AgentLoadStatus.needsLink) {
        machine.agentLoadStatus = AgentLoadStatus.error;
      }
      debugPrint('agents_list failed: ${machine.machine.machineId}: $error');
    }
    if (!_machineWorkCurrent(machine, revision)) return;
    // Order matters: a restored tile for THIS machine claims its agent before
    // the first-run convenience gets to look, so the two can never both open.
    // Same list, the other branch of its reply.
    _attachPendingPanes(machine, intent: AttachIntent.automatic);
    _autoPickFirstAgent();
    notifyListeners();
  }

  /// A machine whose list timed out while it was plainly alive — see the catch in
  /// [_performMachineDataLoad] — is asked again after a short pause, rather than left to the
  /// next sync tick. Only a list never confirmed: a confirmed one stands until that sync.
  void _askSlowMachineAgain(MachineState machine, int revision) {
    Timer(const Duration(seconds: 2), () {
      if (_disposed || !_machineWorkCurrent(machine, revision)) return;
      if (machine.agentLoadStatus == AgentLoadStatus.loaded) return;
      unawaited(_loadMachineData(machine, force: true));
    });
  }

  /// An RPC timed out on a machine whose transport still calls itself connected:
  /// take the machine down and dial it again.
  ///
  /// A request timing out while the local relay session still nominally reports
  /// "connected" means the node itself has stopped answering — exactly what a
  /// REST-status flip to offline means elsewhere, so it is routed through
  /// [_applyNodeStatus] (not just `nodeOnline = false`) so the pending agent gets
  /// captured for auto-reattach, same as any other offline detection path.
  ///
  /// ⚠️ **And then a fresh dial, for a remote machine.** The relay's cached
  /// upstream session can go stale at the E2EE-session layer without the
  /// underlying transport ever closing — most commonly the relayed machine's own
  /// Harness process restarting, which drops its in-memory session state but
  /// doesn't touch the socket. No close event ever fires, so nothing else would
  /// ever notice; without this every future request keeps timing out against the
  /// same dead session, for as long as the app runs.
  void _recoverStaleSession(MachineState machine, WsConn connection) {
    if (machine.nodeOnline != false) {
      unawaited(_applyNodeStatus(machine, false));
    }
    unawaited(_dialAnew(machine, connection));
  }

  /// Dials [machine]'s line again. The old one proves nothing from here on, and is up no more, which
  /// [WsConn.forceReconnect] says only once its channel is closed. The chats hear it before the
  /// questions on it fail: a first read among them is asked again.
  Future<void> _dialAnew(MachineState machine, WsConn connection) {
    if (connection.canForceReconnect) {
      machine
        .._unproved = _Unproved(syncClock())
        ..connectionStatus = ConnectionStatus.connecting;
      chatConversations.outOfHearing(machine.machine.machineId);
    }
    return connection.forceReconnect();
  }

  /// A socket that still calls itself open but has stopped bringing anything from its machine:
  /// put its terminals down as a dropped socket's are, and dial it again. True when it did; false
  /// leaves everything as it was, for the caller's own repair.
  ///
  /// Three callers, one rule each:
  /// - a terminal stream quiet for 15s on a socket that heard nothing from the machine in that time
  ///   ([TerminalSession.onTransportSilent]);
  /// - the app back from the background after [resumeRedialAfter], on a socket with a terminal that
  ///   heard nothing while it was away ([_proveLines]);
  /// - the app back from the background, on a socket whose machine did not answer whether it is
  ///   still there ([_proveLine]).
  ///
  /// ⚠️ **The sessions go down first, because [WsConn.forceReconnect] does not say so.** It drops
  /// the old channel without a close event and dials again reporting `connecting`, which
  /// [_onConnectionStatus] — rightly — does not read as a lost socket. Without this, every
  /// terminal would stay `controlling` on a stream that left with the old socket, and wait out its
  /// own watchdog all over again. Marked lost here, as the `reconnecting` branch there marks them,
  /// the new socket's `connected` puts them back: the one on screen through
  /// [MachineState.pendingOfflineAgentId], the rest through `_attachPendingPanes`, each in place
  /// with its screen kept ([_reattachPane]).
  ///
  /// ⚠️ **Not offline.** The machine may be perfectly fine — it is the phone's own line to the
  /// relay that went (a network switch, a tunnel), so this is [_recoverStaleSession]'s redial
  /// without its offline flag, which would flash "Offline" over a machine nobody lost.
  ///
  /// ⚠️ **Only a connection that is up and can redial.** One mid-dial is already on its way back,
  /// and redialling it would throw that dial away; one that cannot redial
  /// ([WsConn.canForceReconnect]) would leave the sessions marked lost with no socket coming.
  bool _redialStaleTransport(
    MachineState machine,
    WsConn connection, {
    required String why,
  }) {
    if (_disposed || !connection.isReady || !connection.canForceReconnect) {
      return false;
    }
    appLog.info(
      'ws',
      '${_shortId(machine.machine.machineId)}: $why — dialling the relay again',
    );
    _markSessionsUnreachable(machine, 'Connection lost. Reconnecting…');
    unawaited(_dialAnew(machine, connection));
    notifyListeners();
    return true;
  }

  bool _machineWorkCurrent(MachineState machine, int revision) =>
      _authWorkCurrent(revision) &&
      identical(machineStates[machine.machine.machineId], machine);

  /// Whether the app has already opened a terminal on its own.
  ///
  /// Once, at startup, and never again: a later refresh must not reopen a
  /// terminal the user deliberately closed, and a machine that reconnects
  /// mid-session must not yank the pane away from whatever they are watching.
  bool _autoPickedAgent = false;

  /// Open the first agent on this computer, so the app arrives at work instead
  /// of at an instruction.
  ///
  /// "Select a machine, then an agent terminal" is a correct sentence and a
  /// poor first screen: in the ordinary case — one computer, agents already
  /// running on it — there is exactly one thing the user was going to click.
  ///
  /// Runs after a machine's data load rather than after the machine list,
  /// because [selectAgent] refuses on three counts that are only settled by
  /// then: the agent must exist, it must have a tmux terminal, and the
  /// machine's terminal protocol must have been negotiated. Called on every
  /// load and guarded, rather than wired to one specific load, because which
  /// machine answers first is not something this side decides.
  void _autoPickFirstAgent() {
    if (_autoPickedAgent) return;
    // V2 opens on the welcome screen; discovering an agent is not a request
    // to attach its terminal. Keep the startup gate settled for this run.
    _autoPickedAgent = true;
  }

  /// Ask a machine which engines it has.
  ///
  /// Called when the New Agent dialog opens, not at connect: the answer costs
  /// one interactive shell per engine on the far side, and it is only ever
  /// looked at in that dialog.
  ///
  /// That caller passes [force], and should: engines come and go through a
  /// terminal this app never sees, and an install the dialog itself started
  /// invalidates the stored answer as it finishes. Without it the app probes
  /// once per run and then insists, for the rest of the session, on what was
  /// true when it started. The cache is here to collapse a re-open into one
  /// sweep, not to spare the machine the question.
  ///
  /// Deduplicated on [MachineEngines.inFlight] so opening the dialog twice, or
  /// reopening it mid-probe, does not start a second sweep. Never throws — a
  /// machine that cannot answer leaves every engine unknown, and unknown is
  /// rendered as the dialog behaved before this existed.
  Future<void> probeEngines(String machineId, {bool force = false}) {
    final machine = machineStates[machineId];
    if (machine == null) return Future.value();
    final existing = machine.engines.inFlight;
    if (existing != null) return existing;
    if (machine.engines.loaded && !force) return Future.value();
    final work = _probeEngines(machine);
    machine.engines.inFlight = work;
    notifyListeners();
    return work;
  }

  Future<void> _probeEngines(MachineState machine) async {
    try {
      final result = await _conn(machine.machine.machineId).request(
        'engines_probe',
        // The engine list travels so a machine only pays for what the dialog
        // shows. An older CLI that does not know this request answers with an
        // error, which lands in the catch below as "unknown" — never as a wrong
        // "not installed", because a CLI predating the feature would otherwise
        // report every engine missing and offer to install the ones already
        // there.
        payload: {'engines': allEngines.map((e) => e.id).toList()},
        timeout: const Duration(seconds: 30),
      );
      final raw = result['engines'];
      if (raw is! List) throw const FormatException('engines_probe: no list');
      machine.engines.replace(
        raw.map(EngineAvailability.fromJson).whereType<EngineAvailability>(),
      );
    } catch (error) {
      // A CLI that predates `engines_probe` refuses it by code; `detail` already
      // reads as a sentence when the peer sends one, so prefer it verbatim.
      machine.engines.error = error is WsRequestFailure
          ? (error.detail?.isNotEmpty == true ? error.detail : error.code)
          : 'This machine could not report its engines';
    } finally {
      machine.engines.inFlight = null;
      notifyListeners();
    }
  }

  Future<void> _loadTerminalCapabilities(
    MachineState machine,
    WsConn connection,
    int revision,
  ) {
    final pending = machine.terminalCapabilityLoadInFlight;
    if (pending != null) return pending;
    late final Future<void> load;
    load = _readTerminalCapabilities(machine, connection, revision)
        .whenComplete(() {
          if (identical(machine.terminalCapabilityLoadInFlight, load)) {
            machine.terminalCapabilityLoadInFlight = null;
          }
        });
    machine.terminalCapabilityLoadInFlight = load;
    return load;
  }

  /// Read a `terminal_capabilities` reply into [machine].
  ///
  /// Shared by the live negotiation and by the warm start that replays last
  /// run's reply from disk, so a cached machine and a freshly negotiated one are
  /// described by exactly the same code — a second, parallel reader is how the
  /// two would come to disagree about what `available` means.
  void _applyTerminalCapabilities(
    MachineState machine,
    Map<String, dynamic> result,
  ) {
    machine.terminalCapabilityLoaded = true;
    machine.terminalCapabilityUnanswered = false;
    machine.terminalCapabilityAvailable =
        result['protocolVersion'] == TerminalSession.protocolVersion &&
        result['backend'] == 'tmux' &&
        result['available'] == true;
    machine.terminalCapabilityError = machine.terminalCapabilityAvailable
        ? null
        : 'tmux terminal streaming is unavailable';
    final features = result['features'];
    machine.terminalPasteRawAvailable =
        features is Map && features['pasteRaw'] == true;
    machine.terminalImagePasteAvailable =
        features is Map && features['imagePaste'] == true;
    machine.terminalPasteFileAvailable =
        features is Map && features['pasteFile'] == true;
    machine.mediaPreviewAvailable =
        features is Map && features['mediaPreview'] == true;
    machine.messageOutcomeAvailable =
        features is Map && features['messageOutcome'] == true;
    machine.projectFolderAvailable =
        features is Map && features['projectFolder'] == true;
    machine.terminalNoTakeoverAvailable =
        features is Map && features['noTakeover'] == true;
    machine.watchingChatAvailable =
        features is Map && features['watchingChat'] == true;
    machine.marksPutsAvailable =
        features is Map && features['marksPuts'] == true;
  }

  Future<void> _readTerminalCapabilities(
    MachineState machine,
    WsConn connection,
    int revision,
  ) async {
    try {
      final result = await connection.request(
        'terminal_capabilities',
        payload: {'protocolVersion': TerminalSession.protocolVersion},
        timeout: const Duration(seconds: 8),
      );
      if (!_machineWorkCurrent(machine, revision)) return;
      _applyTerminalCapabilities(machine, result);
      // Kept for the next launch, but only a reply that says the terminal works
      // — see [MachineCache.rememberCapabilities]. Written out with the agent
      // list, which lands moments later on this same connection.
      if (machine.terminalCapabilityAvailable) {
        _machineCache?.rememberCapabilities(machine.machine.machineId, result);
      }
    } catch (error) {
      if (!_machineWorkCurrent(machine, revision)) return;
      machine.terminalCapabilityLoaded = true;
      machine.terminalCapabilityUnanswered = error is! WsRequestFailure;
      machine.terminalCapabilityAvailable = false;
      machine.terminalCapabilityError = 'Could not negotiate terminal protocol';
      machine.terminalPasteRawAvailable = false;
      machine.terminalImagePasteAvailable = false;
      machine.terminalPasteFileAvailable = false;
      machine.mediaPreviewAvailable = false;
      machine.messageOutcomeAvailable = false;
      machine.projectFolderAvailable = false;
      machine.terminalNoTakeoverAvailable = false;
      machine.watchingChatAvailable = false;
      machine.marksPutsAvailable = false;
    }
    if (!_machineWorkCurrent(machine, revision)) return;
    if (machine.agentLoadStatus != AgentLoadStatus.loading &&
        !machine.agentsRefreshing) {
      // Terminal capabilities landed; nobody asked.
      _attachPendingPanes(machine, intent: AttachIntent.automatic);
      _autoPickFirstAgent();
      notifyListeners();
    }
  }

  /// [machine] has [listed] its agents, those it had [before] in their place: each conversation is read under the session
  /// the list names. Before the list an agent may have none, and a message that could not be looked for reads as one that
  /// is not there.
  void _lookForSentMessages(
    MachineState machine,
    List<Agent> before,
    List<dynamic> listed,
  ) => _onceSentRestored(() {
    final machineId = machine.machine.machineId;
    if (!identical(machineStates[machineId], machine)) return;
    if (machine._backAt case final backAt?) {
      machine._backAt = null;
      final ids = {for (final agent in machine.agents) agent.id};
      // One that went while the app was closed is in no list before this one.
      for (final sent in sentMessages.unseen) {
        if (sent.machineId == machineId && !ids.contains(sent.agentId)) {
          sentMessages.agentGone(machineId, sent.agentId);
        }
      }
      sentMessages.reconnected(
        machineId,
        backAt,
        resting: {
          for (final row in listed)
            if (row case {'id': final String id, 'activity': final Object said})
              id: ?_restOf(machineId, id, row['engine'], said),
        },
      );
    }
    final held = {for (final agent in before) agent.id: agent};
    for (final agent in machine.agents) {
      _engineOf(machine, held[agent.id], agent);
    }
  });

  /// The rest that [activity] says the agent is at; null for none. `unknown` is one of these two alone: other engines read
  /// so while quietly at work. Nor is a turn held open for commands.
  AgentRest? _restOf(
    String machineId,
    String agentId,
    Object? engine,
    Object? activity,
  ) => _turnWaitsForCommands(machineId, agentId)
      ? null
      : switch (activity) {
          {'state': 'idle'} => AgentRest.idle,
          {'state': 'unknown'} when engine == 'claude' || engine == 'codex' =>
            AgentRest.unknown,
          _ => null,
        };

  /// Tells [sentMessages] the conversation [agent] is in, and when it has no engine any more, or one that starts in place
  /// of the one it had [before]: neither has what the old one had not read. An agent's first engine, still starting, may
  /// have a message to read.
  void _engineOf(MachineState machine, Agent? before, Agent agent) {
    final machineId = machine.machine.machineId;
    if (agent.isStopped ||
        agent.launchState == 'starting' &&
            before != null &&
            before.launchState != 'starting') {
      sentMessages.engineGone(machineId, agent.id);
    }
    sentMessages.inSession(machineId, agent.id, agent.sessionId);
  }

  void _replaceAgents(MachineState machine, List<Agent> agents) {
    final previousWork = {for (final agent in machine.agents) agent.id: agent};
    agents = [
      for (final agent in agents)
        retainNewerGitContext(agent, previousWork[agent.id]),
    ];
    // Whatever was here before, this list came from the machine itself — see
    // [MachineState.agentsFromCache]. Cleared before the loops below, which are
    // exactly the code that retires an agent the cache was wrong about.
    machine.agentsFromCache = false;
    final nextIds = agents.map((agent) => agent.id).toSet();
    final previous = {for (final agent in machine.agents) agent.id: agent};
    for (final old in machine.agents.where(
      (agent) => !nextIds.contains(agent.id),
    )) {
      sessionPreviews.removeAgent(machine.machine.machineId, old.id);
      sentMessages.agentGone(machine.machine.machineId, old.id);
      agentVoices.agentGone(machine.machine.machineId, old.id);
      // Gone from its machine's list: its kept screen is a terminal nobody can open again.
      _keptScreenStore?.remove('${machine.machine.machineId}/${old.id}');
    }
    for (final agent in agents) {
      sessionPreviews.retainAgent(
        machine.machine.machineId,
        agent.id,
        agent.sessionId,
      );
      _staleIfMoved(machine, previous[agent.id], agent);
      _syncAgentEngine(machine, agent);
    }
    for (final id in previous.keys) {
      if (!nextIds.contains(id)) _accountGone(machine, id);
    }
    for (final agentId in machine.processingAgentIds.difference(nextIds)) {
      _cancelTurnActivity(machine.machine.machineId, agentId);
    }
    machine.agents = agents;
    final pending = machine.pendingOfflineAgentId;
    if (pending != null && !nextIds.contains(pending)) {
      machine.pendingOfflineAgentId = null;
      _stopOfflineRetry(machine.machine.machineId);
    }
    if (machine.activeAgentId != null &&
        !nextIds.contains(machine.activeAgentId) &&
        panesFor(machine.machine.machineId).isEmpty) {
      machine.activeAgentId = null;
    }
    machine.processingAgentIds.removeWhere((id) => !nextIds.contains(id));
    machine.sessionAgentIds.clear();
    for (final agent in agents) {
      final sessionId = agent.sessionId;
      if (sessionId != null) machine.sessionAgentIds[sessionId] = agent.id;
    }
    for (final sessionId in machine.pendingProcessingSessions.toList()) {
      final agentId = machine.sessionAgentIds[sessionId];
      if (agentId == null) continue;
      machine.pendingProcessingSessions.remove(sessionId);
      _markAgentProcessing(machine, agentId);
    }
    for (final agent in agents) {
      _accountRead(machine, agent);
    }
    // No preview reads from here — see [sessionPreviews].
  }

  AccountsController? _accounts;

  /// The Claude Code and Codex accounts on the person's computers, and what their agents say of them.
  AccountsController get accounts => _accounts ??= AccountsController(
    ask: _askAccounts,
    canAsk: (machineId) {
      final machine = stateOf(machineId);
      return machine != null &&
          machine.connectionStatus == ConnectionStatus.connected &&
          machine.nodeOnline != false &&
          !machine.needsLink;
    },
    nameOf: (machineId) =>
        stateOf(machineId)?.machine.displayName ?? 'This computer',
    agentWorking: (machineId, agentId) =>
        stateOf(machineId)?.processingAgentIds.contains(agentId) ?? false,
    computers: () => accountsMachines.map((each) => each.machine.machineId),
    now: () => syncClock(),
    agentName: (machineId, agentId) =>
        stateOf(machineId)?.agents
            .where((each) => each.id == agentId)
            .firstOrNull
            ?.displayName,
  )..addListener(notifyListeners);

  AutomaticSwitch? _automaticSwitch;

  /// The account's automatic switch, one choice for all the person's computers, read while the Accounts page is open.
  AutomaticSwitch get automaticSwitch => _automaticSwitch ??= AutomaticSwitch(
    read: () => api.experimentalSettings(),
    write: (accountId, on) =>
        api.setExperimentalSetting(accountId, 'switch_accounts', on),
  )..addListener(notifyListeners);

  /// The person's own computers that this phone is let in to, whose accounts they may see.
  Iterable<MachineState> get accountsMachines => machineStates.values.where(
    (each) => each.machine.isOwn && !each.needsLink,
  );

  /// What is said of [agent]'s account now, or null for nothing. [h24]: the clock it says a reset by.
  String? accountLine(String machineId, Agent agent, {required bool h24}) {
    final machine = stateOf(machineId);
    if (machine == null) return null;
    // Whose accounts those are is the owner's to know (#5852).
    if (!machine.machine.isOwn) return null;
    final choice = _accounts?.choice(machineId, agent.id);
    return choice == null
        ? null
        : choice.error ??
              agentAccountLine(
                choice.state,
                engine: choice.engine,
                switchesAgents: choice.switchesAgents,
                computer: machine.machine.displayName,
                from: choice.from,
                to: choice.to,
                now: DateTime.now(),
                h24: h24,
                asks: machine.blockedAgents.containsKey(agent.id),
              );
  }

  /// The same for [agent]'s row, while it waits for the person at its limit and asks nothing of its own.
  String? limitLine(String machineId, Agent agent, {required bool h24}) {
    final machine = stateOf(machineId);
    if (machine == null || !machine.asksAtLimit(agent)) return null;
    final question = machine.blockedAgents[agent.id];
    return question != null && question.limitMenu == null
        ? null
        : accountLine(machineId, agent, h24: h24);
  }

  Future<Map<String, dynamic>> _askAccounts(
    String machineId,
    String type,
    Map<String, dynamic> payload,
  ) async {
    Agent? agent() =>
        stateOf(machineId)?.agents
            .where((each) => each.id == payload['agentId'])
            .firstOrNull;
    final before = agent()?.accountState;
    try {
      return await _conn(machineId).request(
        type,
        payload: payload,
        // The daemon answers for a service that is late after 30 seconds.
        timeout: const Duration(seconds: 40),
      );
    } on WsRequestFailure catch (failure) {
      final now = agent();
      if (failure.code == 'STALE_STOP' &&
          before != null &&
          now?.accountState == before) {
        final machine = stateOf(machineId)!;
        machine.limitsOver[now!.id] = before;
        _accountRead(machine, now);
      }
      return {...failure.payload, 'error': failure.code};
    } catch (_) {
      return const {'error': 'UNREACHABLE'};
    }
  }

  /// [agent]'s frame came, with what it says of its account.
  void _accountRead(MachineState machine, Agent agent) {
    if (!machine.machine.isOwn) return;
    final machineId = machine.machine.machineId;
    final engine = AccountEngine.of(agent.engine);
    // No other engine has accounts.
    final state = engine == null ? null : agent.accountState;
    if (state == null) {
      _accounts?.agentGone(machineId, agent.id);
    } else {
      accounts.agentRead(machineId, agent.id, engine!, state);
    }
    final over = machine.limitsOver[agent.id];
    if (over != null && over != state) machine.limitsOver.remove(agent.id);
    final ref = _refOf(machine, agent);
    agentNotices.limitRead(
      ref,
      over != null && over == state ? null : state,
      watching: () => _watchedAgent == ref,
    );
  }

  /// [machine] lists the agent no more.
  void _accountGone(MachineState machine, String agentId) {
    final machineId = machine.machine.machineId;
    machine.limitsOver.remove(agentId);
    _accounts?.agentGone(machineId, agentId);
    agentNotices.limitGone((machineId: machineId, agentId: agentId));
  }

  /// [json] is [agent] as the daemon sent it, where the caller has it: kept for the next launch
  /// ([_cacheAgentJson]).
  ///
  /// False when it changed nothing — the agent is held already, equal in everything a screen reads
  /// ([agentEqual]), with the machine's list loaded and no turn waiting on its session — and then
  /// nothing here is touched either. See `agent_synced` in [_handleEvent], the caller that skips
  /// its redraw for it.
  bool _upsertAgent(
    MachineState machine,
    Agent agent, {
    Map<String, dynamic>? json,
  }) {
    if (json != null) _cacheAgentJson(machine, json);
    final index = machine.agents.indexWhere((item) => item.id == agent.id);
    final previous = index == -1 ? null : machine.agents[index];
    agent = retainNewerGitContext(agent, previous);
    final heldSession = agent.sessionId;
    if (previous != null &&
        agentEqual(previous, agent) &&
        machine.agentLoadStatus == AgentLoadStatus.loaded &&
        machine.agentsLoadError == null &&
        (heldSession == null ||
            (machine.sessionAgentIds[heldSession] == agent.id &&
                !machine.pendingProcessingSessions.contains(heldSession)))) {
      _accountRead(machine, agent);
      return false;
    }
    if (index == -1) {
      machine.agents = [...machine.agents, agent];
    } else {
      machine.agents = [...machine.agents]..[index] = agent;
    }
    sessionPreviews.retainAgent(
      machine.machine.machineId,
      agent.id,
      agent.sessionId,
    );
    // Marked, not read: the next screen that asks reads it again — see [sessionPreviews].
    _staleIfMoved(machine, previous, agent);
    _syncAgentEngine(machine, agent);
    machine.sessionAgentIds.removeWhere((_, id) => id == agent.id);
    final sessionId = agent.sessionId;
    if (sessionId != null) {
      machine.sessionAgentIds[sessionId] = agent.id;
      if (machine.pendingProcessingSessions.remove(sessionId)) {
        _markAgentProcessing(machine, agent.id);
      }
    }
    machine.agentLoadStatus = AgentLoadStatus.loaded;
    machine.agentsLoadError = null;
    _accountRead(machine, agent);
    _engineOf(machine, previous, agent);
    if (agent.launchState == 'failed' && previous?.launchState != 'failed') {
      _lastError = agent.launchDetail ?? 'Failed to start ${agent.name}';
      // The launch already ran and failed (e.g. the engine's automatic
      // install failed) — reloading the machine list will not install it.
      _lastErrorRetryable = false;
    }
    return true;
  }

  /// [agent]'s open terminals follow the engine its machine says runs in them.
  void _syncAgentEngine(MachineState machine, Agent agent) {
    for (final pane in panesFor(machine.machine.machineId)) {
      if (pane.agentId == agent.id) pane.session?.setEngineId(agent.engine);
    }
  }

  /// False when it changed nothing — no such agent, no name, or the name it already has.
  bool _renameAgent(MachineState machine, String agentId, String name) {
    final index = machine.agents.indexWhere((agent) => agent.id == agentId);
    if (index == -1 || name.trim().isEmpty) return false;
    final cleanName = name.trim();
    if (machine.agents[index].name == cleanName) return false;
    machine.agents = [...machine.agents]
      ..[index] = machine.agents[index].copyWith(name: cleanName);
    // Written with the rest when the app leaves the screen — see [_keepMachineCache].
    _machineCache?.renameAgent(machine.machine.machineId, agentId, cleanName);
    for (final pane in panesFor(machine.machine.machineId)) {
      if (pane.agentId != agentId) continue;
      pane.session?.renameAgent(cleanName);
    }
    return true;
  }

  Future<void> _removeAgent(MachineState machine, String agentId) async {
    machine.agents = machine.agents
        .where((agent) => agent.id != agentId)
        .toList();
    // Out of the next launch's list too, and soon: reopening a harness that is gone is the one
    // thing a stale entry would do — see [_saveMachineCacheSoon].
    if (_machineCache?.forgetAgent(machine.machine.machineId, agentId) ??
        false) {
      _saveMachineCacheSoon();
    }
    sessionPreviews.removeAgent(machine.machine.machineId, agentId);
    _keptScreens.remove('${machine.machine.machineId}/$agentId');
    _keptScreenStore?.remove('${machine.machine.machineId}/$agentId');
    _scrollMemories.remove('${machine.machine.machineId}/$agentId')?.clear();
    machine.limitsOver.remove(agentId);
    _accounts?.agentGone(machine.machine.machineId, agentId);
    agentNotices.forgetAgent((
      machineId: machine.machine.machineId,
      agentId: agentId,
    ));
    machine.sessionAgentIds.removeWhere((_, id) => id == agentId);
    machine.agentActivityAt.remove(agentId);
    machine.failedTurnAgents.remove(agentId);
    machine._turnReadAt.remove(agentId);
    _cancelTurnActivity(machine.machine.machineId, agentId);
    if (machine.activeAgentId == agentId) machine.activeAgentId = null;
    if (machine.pendingOfflineAgentId == agentId) {
      machine.pendingOfflineAgentId = null;
      _stopOfflineRetry(machine.machine.machineId);
    }
    // Every tile showing it, not just the focused one — and without
    // `terminal_close`, which would be addressed to an agent the machine has
    // already destroyed.
    final machineId = machine.machine.machineId;
    for (final pane in allPanes.toList()) {
      if (pane.machineId != machineId || pane.agentId != agentId) continue;
      // Not kept: the agent is deleted, and its screen was just forgotten above.
      await _detachSession(pane, sendClose: false, keepScreen: false);
      for (final swarm in swarms) {
        swarm.remove(pane);
      }
    }
    _persistLayout();
  }

  String? _eventAgentId(
    MachineState machine,
    Map<String, dynamic> event,
    Map<String, dynamic> payload,
  ) {
    final explicit = payload['agentId'] ?? event['agentId'];
    if (explicit is String && explicit.isNotEmpty) return explicit;
    final session = payload['sessionId'] ?? event['dbSessionId'];
    if (session is! String || session.isEmpty) return null;
    return machine.sessionAgentIds[session];
  }

  String? _eventSessionId(
    Map<String, dynamic> event,
    Map<String, dynamic> payload,
  ) {
    final session = payload['sessionId'] ?? event['dbSessionId'];
    return session is String && session.isNotEmpty ? session : null;
  }

  /// One session event into [sessionPreviews], as the desktop feeds its own —
  /// dropped when it belongs to a session the agent has already moved on from,
  /// so a late frame from before a `/clear` cannot write into the new one.
  void _ingestPreview(
    MachineState machine,
    Map<String, dynamic> event,
    String type,
    Map<String, dynamic> payload,
  ) {
    final agentId = _eventAgentId(machine, event, payload);
    final agent = machine.agents
        .where((agent) => agent.id == agentId)
        .firstOrNull;
    if (agent == null) return;
    final sessionId = _eventSessionId(event, payload);
    if (sessionId != null &&
        agent.sessionId != null &&
        sessionId != agent.sessionId) {
      return;
    }
    sessionPreviews.ingest(
      previewKey(machine.machine.machineId, agent),
      type,
      payload,
      streamingText: agent.engine == 'opencode' || agent.engine == 'kilo',
    );
    chatConversations.ingest(
      machine.machine.machineId,
      agent.id,
      sessionId ?? agent.sessionId,
      type,
      payload,
    );
    // A frame may be opened once its line is gone already: the end of a turn that it began may never be told.
    if (machine.connectionStatus != ConnectionStatus.connected) {
      chatConversations.outOfHearing(machine.machine.machineId);
    }
  }

  String _turnActivityKey(String machineId, String agentId) =>
      '$machineId\u0000$agentId';

  bool _markAgentProcessing(MachineState machine, String agentId) {
    machine._work.before.remove(agentId);
    _restartTurnWatchdog(machine, agentId);
    return machine.processingAgentIds.add(agentId);
  }

  void _restartTurnWatchdog(MachineState machine, String agentId) {
    final key = _turnActivityKey(machine.machine.machineId, agentId);
    _turnActivityWatchdogs.remove(key)?.cancel();
    // None in a pocket ([handleAppPaused]); the way back starts it.
    if (_pausedAt != null) return;
    _turnActivityWatchdogs[key] = Timer(turnActivityTimeout, () {
      _turnActivityWatchdogs.remove(key);
      final current = machineStates[machine.machine.machineId];
      // No beat is told while the turn waits on the person (cli/src/core/turns/heartbeats.ts): the
      // question's close starts the clock again ([_questionGone]).
      if (identical(current, machine) &&
          machine.blockedAgents.containsKey(agentId)) {
        return;
      }
      // Closed even when the machine has been replaced under us: this path is
      // the only end a stalled turn ever gets, and a stats turn left open would
      // sit there until quit and then bank every hour since as work.
      stats.onTurnEnded(key);
      if (!identical(current, machine)) return;
      if (machine.processingAgentIds.remove(agentId)) notifyListeners();
    });
  }

  /// Gives each turn known on [machine] its full time to be heard of again.
  void _restartTurnWatchdogs(MachineState machine) {
    for (final agentId in machine.processingAgentIds) {
      _restartTurnWatchdog(machine, agentId);
    }
  }

  /// What [agentId] asked is off its screen, and its beats come again: a turn at work has its full
  /// time to be heard of.
  void _questionGone(MachineState machine, String agentId) {
    machine.blockedAgents.remove(agentId);
    if (machine.processingAgentIds.contains(agentId)) {
      _restartTurnWatchdog(machine, agentId);
    }
  }

  /// Takes who works from [rows], a list of agents asked for on [work]'s line. True when that
  /// changed anything to draw.
  ///
  /// Only a line's first list marks an agent at work: a turn begun while no line was up said so to
  /// nobody, and its next beat may be seconds away, or held back by a question. It ends the marks
  /// from before the line that it does not confirm. From then on the line tells each turn itself.
  /// What it told before that list wins over it: the list may have been read before that.
  ///
  /// `unknown` is the computer not knowing, so it ends no mark. It says so of a turn that waits on
  /// the person, until the next beat, and of a killed agent's unfinished transcript: only a question,
  /// told before the list or after it, makes a turn of it that the phone did not know. The engine's
  /// own dialog ([PendingQuestion.dialog]) is of no turn, and Stop's Escape could close the agent there.
  ///
  /// An agent at work is at another turn than the one that failed. One that rests may not be: the
  /// list says idle after a turn that failed as after any other (cli/src/lib/turnActivity.ts).
  bool _readWork(MachineState machine, _LineWork work, List<dynamic> rows) {
    final told = work.turnsHeard;
    var changed = !work.known;
    work
      ..known = true
      ..turnsHeard = null;
    if (!identical(work, machine._work)) return false;
    if (told == null) return changed;
    for (final row in rows) {
      if (row
          case {
            'id': final String id,
            'activity': {'state': final state && ('working' || 'unknown')},
          }
          when !told.contains(id)) {
        if (state == 'unknown') {
          work.unknown.add(id);
          final asked = machine.blockedAgents[id];
          if (!machine.worksFromBefore(id) &&
              (asked == null || asked.dialog != null)) {
            continue;
          }
        }
        machine.failedTurnAgents.remove(id);
        if (_markAgentProcessing(machine, id)) changed = true;
      }
    }
    _endWorkBefore(machine);
    return changed;
  }

  /// [machine]'s line has said who works, or will not: the marks left from before it are of turns
  /// that ended meanwhile.
  void _endWorkBefore(MachineState machine) {
    for (final agentId in machine._work.before) {
      _endWork(machine.machine.machineId, agentId);
    }
    machine._work.before.clear();
  }

  /// Whether [machineId]'s line is known to be alive: not from the moment the app leaves the screen
  /// until the line answered on the way back ([_proveLines]), or a new one came up. An open socket
  /// says nothing of it: the line dies under a frozen app, and the socket stays open.
  bool lineProved(String machineId) {
    final machine = machineStates[machineId];
    return machine != null &&
        machine.connectionStatus == ConnectionStatus.connected &&
        machine._unproved == null;
  }

  /// Whether [agentIsProcessing] can be taken at its word on [machineId]: its line is proved, and
  /// has listed the agents since it came up, or since the machine went off. A line whose list is
  /// late or refused counts too: from then on its beats say who works.
  bool workKnown(String machineId) =>
      lineProved(machineId) && machineStates[machineId]!._work.known;

  /// Whether this agent is mid-turn, by the app's own reckoning.
  ///
  /// Fed by `turn_started`/`turn_heartbeat`/`turn_ended` and by the same watchdog that clears a
  /// stalled turn, so it answers what the tiles already draw rather than a second opinion.
  ///
  /// Read by Chat UI, for the turns it did not hear begin ([chatConversations]), and by the
  /// model menu, which disables itself for exactly the agents the CLI would refuse with
  /// AGENT_BUSY. It is deliberately NOT authoritative: only the CLI inspects the pane, and a turn
  /// can begin between a build and a tap. This spares the user the round trip in the common case;
  /// the refusal remains the thing that guarantees no turn is lost.
  bool agentIsProcessing(String machineId, String agentId) =>
      machineStates[machineId]?.processingAgentIds.contains(agentId) ?? false;

  /// Whether this agent is Background with its turn held open. A count without `waits` says nothing of a turn: one the
  /// chat heard begin is at work, whatever the turn before left running.
  bool _turnWaitsForCommands(String machineId, String agentId) {
    final machine = machineStates[machineId];
    final agent = machine?.agents
        .where((agent) => agent.id == agentId)
        .firstOrNull;
    return machine != null &&
        agent?.background?.waits == true &&
        phoneActivityOf(machine, agent!) == PhoneActivity.background;
  }

  // ── blocked agents ────────────────────────────────────────────────────────

  /// The question this agent stopped on, if it is waiting for one.
  ///
  /// Read by the tile, which rings itself while its agent is blocked. That ring
  /// is the whole surface: an agent asking something is a fact about the pane
  /// you are looking at, not a queue to be worked through somewhere else.
  PendingQuestion? questionFor(String machineId, String agentId) =>
      machineStates[machineId]?.blockedAgents[agentId];

  /// Answers [asked] with [option] as the round dial does (#6150, #6210): through the computer, under the question's own
  /// id, which it types only into the question it announced under that id, still open on its screen. A command's card
  /// names the card as it was drawn too, and only a row that card leaves to the phone. Null once it went in; else what
  /// the computer said, or that nothing is known of it.
  Future<String?> answerQuestion(PendingQuestion asked, String option) async {
    final card = asked.card;
    if (!asked.options.contains(option) ||
        (card != null && !CommandCard.answersHere(option))) {
      return CommandCard.onComputer;
    }
    // Its question stands over a lost line, where an answer would wait for the next one and look as if it went in.
    if (stateOf(asked.machineId)?.connectionStatus !=
        ConnectionStatus.connected) {
      return 'Not sent. Try again.';
    }
    try {
      final reply = await _conn(asked.machineId).requestAs(
        asked.requestId,
        'question_response',
        payload: {
          'agentId': asked.agentId,
          'answers': {asked.answerKey: option},
          if (card != null) ...{
            'expectedQuestions': [card.asked],
            'selectedLabels': {
              asked.answerKey: [option],
            },
          },
        },
      );
      if (reply['ok'] == true) return null;
      final detail = reply['detail'];
      return detail is String && detail.isNotEmpty ? detail : _notConfirmed;
    } on WsRequestFailure catch (failure) {
      return failure.detail ?? _notConfirmed;
    } catch (_) {
      return _notConfirmed;
    }
  }

  static const _notConfirmed =
      'Could not confirm the answer. Check the terminal.';

  /// The agent's work is over. What it asks stands: see [_cancelTurnActivity].
  void _endWork(String machineId, String agentId) {
    final key = _turnActivityKey(machineId, agentId);
    _turnActivityWatchdogs.remove(key)?.cancel();
    // Every ordinary end of a turn comes through here — `turn_ended`, a cancel's
    // idle, a new line's list, a deleted agent — so this is where the clock stops.
    // An end for a turn this process never saw start contributes nothing (see
    // `HarnessStats.onTurnEnded`), which is what makes the sweeps safe.
    stats.onTurnEnded(key);
    machineStates[machineId]?.processingAgentIds.remove(agentId);
  }

  void _cancelTurnActivity(
    String machineId,
    String agentId, {
    bool keepDialog = false,
  }) {
    _endWork(machineId, agentId);
    final machine = machineStates[machineId];
    // A question cannot outlive its own turn — the daemon's watcher says the
    // same thing from the other end, tearing down and announcing a close when
    // the turn ends. Clearing here as well means the row cannot survive a close
    // frame that was dropped, and this is also the path a deleted agent takes.
    // A dialog is the engine's own screen, not the turn's: the daemon keeps it
    // past the turn's end while it is drawn and closes it itself, as the
    // Desktop's `clearQuestion: false` reads. So a turn's end ([keepDialog])
    // leaves one; a computer that left or a deleted agent still clears it.
    final asked = machine?.blockedAgents[agentId];
    if (keepDialog && asked?.dialog != null) return;
    machine?.blockedAgents.remove(agentId);
  }

  void _clearMachineActivity(MachineState machine) {
    chatConversations.outOfHearing(machine.machine.machineId);
    for (final agentId in machine.processingAgentIds.toList()) {
      _cancelTurnActivity(machine.machine.machineId, agentId);
    }
    machine.processingAgentIds.clear();
    machine.pendingProcessingSessions.clear();
    machine.blockedAgents.clear();
  }

  void _clearAllTurnActivity() {
    for (final timer in _turnActivityWatchdogs.values) {
      timer.cancel();
    }
    _turnActivityWatchdogs.clear();
    for (final machine in machineStates.values) {
      machine.processingAgentIds.clear();
      machine.pendingProcessingSessions.clear();
      machine.blockedAgents.clear();
    }
  }

  Future<void> reloadMachineData(String machineId) async {
    final machine = machineStates[machineId];
    if (machine == null) return;
    _connectMachine(machine);
    await _loadMachineData(machine, force: true);
  }

  /// Dial and re-ask every machine on the account whose list is not already current, whatever the
  /// account last said about any of them.
  ///
  /// ⚠️ **Not the ones already current, nor the locked ones (owner, 2026-10-02).**
  /// Every opening of Find asked every machine for its whole agent list again — stopped work
  /// included, 1.1–1.4s and ~400KB for 167 agents, decrypted and parsed on the phone — though a
  /// machine on a live socket keeps its list current by itself: `agent_synced`, `agent_created`,
  /// `agent_deleted` and the turn events land as they happen, and [_syncAgentsIfChanged] re-reads
  /// it every [agentSyncInterval] to catch what they miss. So a machine that answered over the
  /// socket it is on now, within that interval and a margin, is left as it is ([_listStillCurrent]);
  /// everything this method was written for — a machine launch skipped, one not answering, one back
  /// from a dropped socket — has no such answer, and is asked as before. A machine that refused this
  /// phone for want of a link is not dialled again: a code or the group dials it the
  /// moment one lands (`connectWithCode`, `_afterGroupSync`, `_redialNewlyTrusted`), and until
  /// then a dial can only be refused again.
  ///
  /// For the screen that offers the whole fleet in one list — the search, which
  /// is the one place somebody asks "where is that agent" without knowing which
  /// machine holds it, and so the one place a missing machine is a wrong answer
  /// rather than a shorter list.
  ///
  /// ⚠️ **This deliberately dials machines [_autoConnectAndLoadMachines]
  /// skipped.** Not dialling a machine the account reported down is right at
  /// launch — finding out costs the full inventory budget EACH, and four dead
  /// machines held the screen ten seconds apiece — and wrong here. That status
  /// is a snapshot from before the app was opened; a machine that has come up
  /// since contributes nothing, because [agentIndex] lists only a machine that
  /// is answering. Reported as "it only shows the sessions on one machine".
  ///
  /// ⚠️ Contrast [_canFetchPreview], which must never dial, and still must not.
  /// That one is per AGENT — dozens of reads, each able to wake a relay socket
  /// for one row's subtitle. This is one `agents_list` per machine, and the
  /// list is what the search has nothing to offer without.
  ///
  /// ⚠️ **No `/api/machines` round trip.** It asks the machines the app already
  /// knows, so a phone on two bars still reaches all of them; an account fetch
  /// that failed would otherwise take the dials down with it, which is exactly
  /// what [retryMachines] does when it returns early. A machine ADDED to the
  /// account since launch is therefore not found here — it arrives through the
  /// Machines tab's pull-to-refresh, the screen whose job is listing them.
  ///
  /// Nothing on screen waits for this: each machine publishes as it answers,
  /// and the rows already drawn keep their places — the search ranks on the
  /// visit history and the name, neither of which a late-answering machine
  /// moves. See [PhoneSearchHistory] and `rankPhoneDestinations`.
  Future<void> reachAllMachines() async {
    // No transport yet — before sign-in, or in a test with no fake connection.
    // The same guard [_canFetchPreview] uses, and for the same reason: `_conn`
    // would build one out of a null pool.
    if (_disposed || (_pool == null && connectionForTest == null)) return;
    final reaching = kTypingTrace ? (Stopwatch()..start()) : null;
    // Somebody is looking for a session, on any machine: the launch's hold is over — see
    // [_launchMachineId]. Before the reloads below, so the held ones dial with the rest.
    _releaseHeldMachines('search opened', atOnce: true);
    final now = DateTime.now();
    final asking = <String>[];
    var current = 0;
    var locked = 0;
    var off = 0;
    for (final machine in machines) {
      final state = machineStates[machine.machineId];
      if (state != null && state.needsLink) {
        locked++;
      } else if (state != null && _listStillCurrent(state, now)) {
        current++;
      } else if (_relaySaysOffline(machine.machineId, now)) {
        // ⚠️ **Not dialled: the relay has just said it is off**, and a dial would only hear that
        // again — a token, an end-to-end session and a socket for each, all on this thread while
        // Find draws itself (four of them measured under a 936ms frame, 2026-10-05). Its list
        // stays the one the phone has; once the relay says it is back, the next Find asks it.
        off++;
      } else {
        asking.add(machine.machineId);
      }
    }
    appLog.info(
      'search',
      'Find asks ${asking.length} machine(s) for their lists · '
          '$current current already, $locked locked, $off offline',
    );
    final reloads = Future.wait([
      for (final machineId in asking) reloadMachineData(machineId),
    ]);
    if (reaching != null) {
      typingEvent(
        'find reach: ${asking.length} asked, $off offline skipped'
        ' — ${reaching.elapsedMilliseconds}ms on this thread before the replies',
      );
    }
    await reloads;
  }

  /// Whether [state]'s list was answered over the socket it is on now, recently enough that the
  /// pushes since have kept it current — see [reachAllMachines].
  bool _listStillCurrent(MachineState state, DateTime now) {
    final listedAt = state.agentsListedAt;
    // Asked first, so a machine with no answer yet never reaches [_connectionReady].
    if (listedAt == null) return false;
    return state.agentLoadStatus == AgentLoadStatus.loaded &&
        !state.agentsFromCache &&
        state.connectionStatus == ConnectionStatus.connected &&
        _connectionReady(state.machine.machineId) &&
        now.difference(listedAt) < agentSyncInterval + _listCurrentMargin;
  }

  /// How far past one [agentSyncInterval] a list still counts as current: a sync tick lands a little
  /// late, or a slow machine answers it late, and that is not a list gone stale.
  static const _listCurrentMargin = Duration(seconds: 30);

  /// The machines whose usage may be read now: the connected ones.
  Iterable<String> get usageMachineIds => [
    for (final machine in machineStates.values)
      if (machine.connectionStatus == ConnectionStatus.connected)
        machine.machine.machineId,
  ];

  /// The machines whose usage figures may stay on screen: [usageMachineIds], and those redialling.
  /// A return from a pocket redials every quiet socket, and a card that went with each redial
  /// left the page empty. As the Desktop, a machine is forgotten only when it is removed, offline,
  /// disconnected or parked (the relay says it is offline).
  Iterable<String> get usageMachineIdsKept => [
    for (final machine in machineStates.values)
      if (machine.connectionStatus == ConnectionStatus.connected ||
          ((machine.connectionStatus == ConnectionStatus.connecting ||
                  machine.connectionStatus == ConnectionStatus.reconnecting) &&
              machine.nodeOnline != false &&
              _heldConnection(machine.machine.machineId)?.isParked != true))
        machine.machine.machineId,
  ];

  /// What [machineId]'s agent accounts have spent, read there with that
  /// machine's own credentials (`usage_read`): null when it does not answer or
  /// has nothing to say. Never throws.
  ///
  /// A machine may be signed in to a different subscription, and a rate limit
  /// belongs to an account rather than a computer, so the only honest way to
  /// show that one is to ask the machine that holds it.
  ///
  /// ⚠️ **A machine whose CLI predates `usage_read` does not refuse it — it goes
  /// silent.** The frame reaches it as an E2EE envelope it does not know to
  /// open, so the requestId inside is never read and nothing replies. That is a
  /// timeout, not an `UNSUPPORTED`, which is why this asks with a short one and
  /// treats every failure alike: a machine that cannot say has nothing to add,
  /// and it must never hold up the figures of the ones that can.
  Future<MachineUsage?> readMachineUsage(String machineId) async {
    final machine = machineStates[machineId];
    if (machine == null) return null;
    try {
      final reply = await _conn(machineId)
          .request('usage_read', timeout: const Duration(seconds: 10));
      final readings = parseUsageReadResult(reply);
      if (readings.isEmpty) return null;
      return MachineUsage(
        machineName: machine.machine.displayName,
        readings: readings,
      );
    } catch (_) {
      return null;
    }
  }

  /// Set while [olderUsage] asks ([openOlderUsage]): a machine's turn ended, so its accounts spent some of their
  /// allowance.
  void Function(String machineId)? onTurnEnded;

  UsageController? _olderUsage;

  /// What is open that shows [olderUsage]: Settings, Accounts.
  final _olderUsageOpen = <Object>{};

  /// What the person's own computers whose Harness is from before accounts say their accounts used (`usage_read`): no
  /// accounts service is there to say it (#6278). One for Settings and Accounts, so going from one to the other asks
  /// nothing twice; it asks only while one of them is in front ([openOlderUsage]), each computer once a minute at most.
  UsageController get olderUsage => _olderUsage ??= UsageController(
    readMachine: readMachineUsage,
    machineIds: () => _beforeAccounts(usageMachineIds),
    machineIdsKept: () => _beforeAccounts(usageMachineIdsKept),
    now: () => syncClock(),
  )..addListener(notifyListeners);

  /// Of [ids], the person's own computers whose Harness is from before accounts. Never one shared with them.
  Iterable<String> _beforeAccounts(Iterable<String> ids) {
    final own = {for (final each in accountsMachines) each.machine.machineId};
    return ids.where(
      (id) =>
          own.contains(id) &&
          accounts.statusOf(id) == AccountsStatus.unsupported,
    );
  }

  /// [form] came in front: [olderUsage] asks its computers, and again as a turn ends on one, until every form that shows
  /// it is gone or in a pocket ([closeOlderUsage]).
  void openOlderUsage(Object form) {
    if (!_olderUsageOpen.add(form) || _olderUsageOpen.length > 1) return;
    final created = _olderUsage == null;
    final usage = olderUsage;
    onTurnEnded = usage.turnEnded;
    // A computer found to be from before accounts is asked as its list says so.
    addListener(usage.machinesChanged);
    // After the frame that opened it: a computer no longer kept is forgotten at once, and a redraw asked for inside a
    // build is refused.
    scheduleMicrotask(() {
      if (!identical(_olderUsage, usage) || _olderUsageOpen.isEmpty) return;
      created ? unawaited(usage.refresh()) : usage.resume();
    });
  }

  void closeOlderUsage(Object form) {
    if (!_olderUsageOpen.remove(form) || _olderUsageOpen.isNotEmpty) return;
    final usage = _olderUsage;
    if (usage == null) return;
    _unhook(usage);
    usage.pause();
  }

  void _unhook(UsageController usage) {
    if (onTurnEnded == usage.turnEnded) onTurnEnded = null;
    removeListener(usage.machinesChanged);
  }

  /// The person signed out: what their computers said goes, and what is open asks the next account's only once it opens
  /// again.
  void _forgetOlderUsage() {
    final usage = _olderUsage;
    _olderUsage = null;
    _olderUsageOpen.clear();
    if (usage == null) return;
    _unhook(usage);
    usage.dispose();
  }

  /// Media uses the existing machine-scoped, encrypted file RPC. It is never
  /// queued for a disconnected machine or resolved against this app's cwd.
  Future<Map<String, dynamic>> readRemoteMediaChunk(
    String machineId,
    String agentId,
    String target, {
    required int offset,
    String? revision,
  }) async {
    final machine = machineStates[machineId];
    if (machine == null ||
        machine.needsLink ||
        machine.nodeOnline == false ||
        machine.connectionStatus != ConnectionStatus.connected) {
      throw const RemoteMediaException(
        'This machine is disconnected. Reconnect and try opening the preview again.',
      );
    }
    if (!machine.mediaPreviewAvailable) {
      throw const RemoteMediaException(
        'Update the Harness CLI on this remote machine to open image and video previews.',
      );
    }
    final connection = _conn(machineId);
    if (!connection.isReady) {
      throw const RemoteMediaException(
        'This machine is disconnected. Reconnect and try opening the preview again.',
      );
    }
    try {
      return await connection.request(
        'agent_read_file',
        payload: {
          'agentId': agentId,
          'path': target,
          'media': true,
          'offset': offset,
          'revision': ?revision,
        },
        timeout: const Duration(seconds: 15),
      );
    } on WsRequestFailure catch (error) {
      throw RemoteMediaException(switch (error.code) {
        'MEDIA_NOT_FOUND' || 'NOT_FOUND' => 'This file is no longer available on the remote machine. It may have moved or been deleted.',
        'MEDIA_TOO_LARGE' => 'Remote previews support files up to 512 MB. Use a smaller export or transfer this file separately.',
        'MEDIA_CHANGED' => 'The file changed while downloading. Wait for it to finish generating and try again.',
        'MEDIA_UNSUPPORTED' => 'This file is not a supported image or video.',
        'MEDIA_INVALID_REQUEST' => 'This file is outside the folders Harness reads for this harness. Use one in its working folder or a temp folder.',
        'AGENT_NOT_FOUND' =>
          'This harness is no longer available. Reconnect and try again.',
        'NOT_TEXT' || 'FILE_TOO_LARGE' => 'Update the Harness CLI on this remote machine to open media previews.',
        _ => 'The remote machine could not read this file. Check that it is accessible and try again.',
      });
    } catch (_) {
      throw const RemoteMediaException(
        'The media download was interrupted. Check the connection and try again.',
      );
    }
  }

  /// One-level directory listing on the remote machine, for the New Agent folder browser.
  /// Returns `{path, entries: [{name, isDir}], truncated}` or `{error}` — the caller renders both.
  Future<Map<String, dynamic>> listRemoteFolder(
    String machineId,
    String? path,
  ) async {
    final connection = _conn(machineId);
    try {
      return await connection.request(
        'fs_list_dir',
        payload: {
          ...?path == null ? null : {'path': path},
        },
        timeout: const Duration(seconds: 10),
      );
    } on WsRequestFailure catch (failure) {
      // The machine answered. NOT_FOUND says a folder is not there, which a machine that could not
      // be reached does not know: New drops a gone folder only on it (`new_agent_page.dart`).
      return {'error': failure.code};
    } catch (error) {
      return {'error': 'UNREACHABLE'};
    }
  }

  /// Whether the machine says the folder [path] holds nothing, its hidden files aside. False as well
  /// where that can't be told: an error, a machine that doesn't know the question, or no answer soon.
  Future<bool> folderIsEmpty(String machineId, String path) async {
    try {
      final answer = await _conn(machineId).request(
        'project_preview',
        payload: {'path': path},
        timeout: const Duration(seconds: 2),
      );
      final files = answer['files'];
      return answer['error'] == null && files is List && files.isEmpty;
    } catch (_) {
      return false;
    }
  }

  /// The Git choices [path] offers, read ON the machine that owns it.
  ///
  /// ⚠️ **The phone never looks at a repository itself, and could not.** The
  /// folder is on somebody's laptop; `git` runs there. The desktop has a local
  /// branch of this same call for its own machine — see `readGitProject` there
  /// — and this is the half that is always remote.
  ///
  /// Answers `{isGit, branch, branches: [...], defaultRef, root, ...}`, parsed
  /// by [GitProjectInfo.fromJson], or `{error}` — which the form draws as "no
  /// Git choices here" rather than as a failure, because a folder that is not a
  /// repository answers the same way.
  ///
  /// A short timeout on purpose: this runs while somebody is looking at a form
  /// they have already half filled in, and a machine that cannot answer in six
  /// seconds should leave the rest of the form working.
  /// Machines whose daemon can be asked what was said in their sessions now — connected, never
  /// dialled for it: a search must not be what wakes a relay socket.
  Iterable<String> get searchableMachineIds => [
    for (final machine in machineStates.values)
      if (machine.connectionStatus == ConnectionStatus.connected &&
          !machine.needsLink &&
          machine.nodeOnline != false)
        machine.machine.machineId,
  ];

  /// The computers whose services can be connected from this phone: linked and online. Their
  /// daemon answers `connectors` for the account's owner only, end to end encrypted.
  List<MachineState> get connectorMachines => [
    for (final machine in machineStates.values)
      if (!machine.needsLink && machine.nodeOnline != false) machine,
  ];

  /// `connectors` on [machineId] (cli/src/services/connectors.ts): `list`, `connect`, `flow`,
  /// `callback`, `disconnect`. A machine that cannot answer reads as `{error: UNAVAILABLE}`.
  /// Set by the phone shell: opens a page a harness's program asked for (`browser_open`,
  /// phone/browser_handoff.dart).
  void Function(String machineId, String agentId, String url)? onBrowserOpen;

  /// Hands a sign-in this phone caught back to [machineId], to the program waiting for it there
  /// (`browser_callback`, cli core/terminals/browser.ts). `{'error': 'UNAVAILABLE'}` when the line is down.
  Future<Map<String, dynamic>> browserCallback(
    String machineId,
    String url,
  ) async {
    final machine = machineStates[machineId];
    if (machine == null || machine.needsLink) return {'error': 'UNAVAILABLE'};
    try {
      return await _conn(machineId)
          .request('browser_callback', payload: {'url': url});
    } catch (_) {
      return {'error': 'UNAVAILABLE'};
    }
  }

  /// Whether [agent]'s engine is signed out on [machineId], as the machine last reported (`engines_probe`): Claude Code
  /// or Codex there, installed and not signed in, on this person's own machine. Its harness then waits on the engine's
  /// own first-run screens, which Chat UI cannot show, so Chat UI asks for a sign-in instead (Pixel, 2026-11-26).
  bool engineSignedOut(String machineId, Agent agent) {
    final machine = machineStates[machineId];
    if (machine == null || machine.machine.shared) return false;
    final engine = agent.engine;
    if (engine != 'claude' && engine != 'codex') return false;
    final found = machine.engines[engine!];
    return found != null && found.installed && found.signedIn == false;
  }

  /// A Harness OS computer, managed from here (CLI services/osDevice.ts): `status`, `update`,
  /// `wifi_scan`, `wifi_join` {ssid, password}, `wifi_result`. `{error: 'UNAVAILABLE'}` while it
  /// cannot be reached — as it is for a while after `update` and `wifi_join`.
  Future<Map<String, dynamic>> osDevice(
    String machineId,
    Map<String, dynamic> payload, {
    Duration timeout = const Duration(seconds: 25),
  }) async {
    final machine = machineStates[machineId];
    if (machine == null || machine.needsLink) return {'error': 'UNAVAILABLE'};
    try {
      return await _conn(machineId)
          .request('os_device', payload: payload, timeout: timeout);
    } on WsRequestFailure catch (failure) {
      // The computer answered and refused: its own code (BUSY, WRONG_PASSWORD…) and sentence, for
      // the page to show. Only no answer at all is UNAVAILABLE.
      return {
        'error': failure.code,
        if (failure.message != null) 'message': failure.message,
      };
    } catch (_) {
      return {'error': 'UNAVAILABLE'};
    }
  }

  /// What each computer's `os_device` `status` said: whether it runs Harness OS, its update and its
  /// Wi-Fi. Asked again at most every few minutes ([refreshOsStatus]).
  final Map<String, Map<String, dynamic>> osStatus = {};
  final Map<String, DateTime> _osAsked = {};

  bool runsHarnessOs(String machineId) =>
      osStatus[machineId]?['harnessOs'] == true;

  /// What a Harness OS computer's daemon does for a phone beyond its update and Wi-Fi, as its status
  /// says (CLI osDevice.ts `features`): `sign_out`, `password`, `ssh`, `github`, `check_update`, and
  /// `computer_use` on one that carries them. An older one says none.
  bool osFeature(String machineId, String feature) {
    final features = osStatus[machineId]?['features'];
    return features is List && features.contains(feature);
  }

  bool updateAvailable(String machineId) {
    final update = osStatus[machineId]?['update'];
    if (update is! Map || update['available'] != true) return false;
    final parts = osParts(machineId);
    // Named part by part: only what changes. A computer that does not name its parts says it whole.
    if (parts.isEmpty) return true;
    return osNewRelease(machineId) ||
        parts['hn']?['available'] == true ||
        parts['cli']?['available'] == true;
  }

  /// A Harness OS release newer than the one running — 0.1.9 after 0.1.8, not a later build of
  /// 0.1.8, which a computer on 0.1.8 still offers (os/release_update.py compared whole packages).
  bool osNewRelease(String machineId) {
    final os = osParts(machineId)['os'];
    if (os?['available'] != true) return false;
    final next = os?['next'] as String?, running = os?['running'] as String?;
    return next == null ||
        running == null ||
        releaseOf(next) != releaseOf(running);
  }

  /// A package version as its release: `0.1.8.r1792577066.g8df82cc2bc-1` is `0.1.8`.
  static String releaseOf(String version) =>
      RegExp(r'^\d+\.\d+\.\d+').firstMatch(version)?.group(0) ?? version;

  /// Each part of a Harness OS computer, as its last status said (CLI osDevice.ts `update.parts`):
  /// `os`, `hn`, `cli`, each `{running, available, next}`. Empty from a computer that does not say.
  Map<String, Map<String, dynamic>> osParts(String machineId) {
    final update = osStatus[machineId]?['update'];
    final parts = update is Map ? update['parts'] : null;
    if (parts is! Map) return const {};
    return {
      for (final entry in parts.entries)
        if (entry.key is String && entry.value is Map)
          entry.key as String: Map<String, dynamic>.from(entry.value as Map),
    };
  }

  /// The update waiting needs the computer restarted: a new OS package, or one applied already that
  /// is waiting for its restart. hn and the CLI alone do not.
  bool updateRestarts(String machineId) {
    final update = osStatus[machineId]?['update'];
    if (update is! Map) return false;
    if (update['restartRequired'] == true) return true;
    return osNewRelease(machineId);
  }

  static const _harnessOsKey = 'harness_os_computers';

  /// The Harness OS computers this phone has seen, kept between launches: the hotspot each opens and
  /// whether its disk is encrypted. A computer switched off and on again is offline to the account,
  /// waiting at its password; this is how the phone still knows to offer Unlock there.
  final Map<String, ({String hotspot, bool encrypted})> harnessOsComputers = {};

  Future<void> _loadHarnessOsComputers() async {
    try {
      final stored = await _paneLayout?.storage.read(_harnessOsKey);
      if (stored == null || _disposed) return;
      final decoded = jsonDecode(stored);
      if (decoded is! Map) return;
      for (final entry in decoded.entries) {
        final value = entry.value;
        if (entry.key is! String ||
            value is! Map ||
            value['hotspot'] is! String) {
          continue;
        }
        harnessOsComputers[entry.key as String] = (
          hotspot: value['hotspot'] as String,
          encrypted: value['encrypted'] == true,
        );
      }
      notifyListeners();
    } catch (_) {
      // Unreadable: learned again from each computer's next status.
    }
  }

  void _rememberHarnessOs(String machineId, Map<String, dynamic> status) {
    final hotspot = status['hotspot'];
    if (status['harnessOs'] != true || hotspot is! String || hotspot.isEmpty) {
      return;
    }
    final next = (hotspot: hotspot, encrypted: status['encrypted'] == true);
    if (harnessOsComputers[machineId] == next) return;
    harnessOsComputers[machineId] = next;
    _saveHarnessOs();
  }

  /// Signed out from here: no Unlock for it any more. Its unlock would open the disk of a computer
  /// that is set up again — with a sign-in, Set up Intern 3 — before it is online anywhere.
  void forgetHarnessOs(String machineId) {
    if (harnessOsComputers.remove(machineId) == null) return;
    _saveHarnessOs();
    notifyListeners();
  }

  void _saveHarnessOs() {
    final json = jsonEncode({
      for (final entry in harnessOsComputers.entries)
        entry.key: {
          'hotspot': entry.value.hotspot,
          'encrypted': entry.value.encrypted,
        },
    });
    unawaited(
      _paneLayout?.storage.write(_harnessOsKey, json).catchError((_) {}),
    );
  }

  /// Asks [machineId] what it is and whether it has an update, unless asked lately ([force] asks now).
  Future<void> refreshOsStatus(String machineId, {bool force = false}) async {
    final asked = _osAsked[machineId];
    if (!force &&
        asked != null &&
        DateTime.now().difference(asked) < const Duration(minutes: 5)) {
      return;
    }
    _osAsked[machineId] = DateTime.now();
    final status = await osDevice(machineId, {'action': 'status'});
    // An older CLI answers it UNSUPPORTED/SERVICE_UNAVAILABLE: not Harness OS as far as the phone knows.
    if (status['error'] == 'UNAVAILABLE') {
      _osAsked.remove(machineId);
      return;
    }
    osStatus[machineId] = status;
    _rememberHarnessOs(machineId, status);
    notifyListeners();
  }

  Future<Map<String, dynamic>> connectors(
    String machineId,
    Map<String, dynamic> payload, {
    Duration timeout = const Duration(seconds: 30),
  }) async {
    final machine = machineStates[machineId];
    if (machine == null || machine.needsLink) return {'error': 'UNAVAILABLE'};
    try {
      return await _conn(machineId)
          .request('connectors', payload: payload, timeout: timeout);
    } catch (_) {
      return {'error': 'UNAVAILABLE'};
    }
  }

  /// Every turn of every session on [machineId], searched by its daemon (`session_search`,
  /// cli/src/lib/sessionSearch/) — the desktop's `searchSessions`, unchanged. Null when the machine
  /// cannot answer: offline, or a CLI that predates the request, which goes silent rather than
  /// refusing it — hence the short timeout.
  Future<List<SessionContentHit>?> searchSessions(
    String machineId,
    String query, {
    SearchWhen? when,
    int limit = 30,
  }) async {
    if (!searchableMachineIds.contains(machineId)) return null;
    try {
      final reply = await _conn(machineId).request(
        'session_search',
        payload: {
          'query': query,
          'limit': limit,
          if (when != null) ...{
            'from': when.from.millisecondsSinceEpoch,
            'to': when.to.millisecondsSinceEpoch,
          },
        },
        timeout: const Duration(seconds: 4),
      );
      if (reply['error'] != null) return null;
      return SessionContentHit.listFromReply(machineId, reply);
    } catch (_) {
      return null;
    }
  }

  Future<Map<String, dynamic>> readAgentGitHistory(
    String machineId,
    String agentId, {
    int offset = 0,
  }) async {
    final machine = stateOf(machineId), revision = _authRevision;
    final agent = machine?.agents.where((a) => a.id == agentId).firstOrNull;
    if (machine == null || agent == null) return {'status': 'unavailable'};
    try {
      final result = await _conn(machineId).request(
        'git_pull_request',
        payload: {'agentId': agentId, 'history': true, 'offset': offset},
        timeout: const Duration(seconds: 45),
      );
      if (!_machineWorkCurrent(machine, revision) ||
          !sameGitConversation(
            agent,
            machine.agents.where((a) => a.id == agentId).firstOrNull,
          )) {
        return {'status': 'unavailable'};
      }
      return result;
    } catch (_) {
      return {'status': 'unavailable'};
    }
  }

  Future<Map<String, dynamic>> readGitProject(
    String machineId,
    String path,
  ) async {
    final machine = machineStates[machineId];
    if (machine == null) return {'error': 'UNAVAILABLE'};
    try {
      return await _conn(machineId).request(
        'git_project_info',
        payload: {'path': path},
        timeout: const Duration(seconds: 6),
      );
    } catch (_) {
      return {'error': 'UNAVAILABLE'};
    }
  }

  /// Every Codex folder the CLI on [machineId] can offer, merged with [observedPaths] (Codex homes
  /// already known from this same machine's other Codex agents), each with its account's id. Runs
  /// entirely on that machine — this app never touches a filesystem itself, which is what makes it
  /// work for a remote machine too. Returns `{profiles: [{path, label, id}]}` or `{error}`.
  Future<Map<String, dynamic>> listCodexProfiles(
    String machineId, {
    Set<String> observedPaths = const {},
  }) async {
    final connection = _conn(machineId);
    try {
      return await connection.request(
        'codex_profiles_list',
        payload: {'observedPaths': observedPaths.toList()},
        timeout: const Duration(seconds: 10),
      );
    } catch (error) {
      return {'error': 'UNREACHABLE'};
    }
  }

  /// Starts an agent, or recovers this form's earlier request after a lost reply.
  /// Returns null on success, or an inline message; [attempt] tells the form
  /// whether to offer Check status instead of inviting another creation.
  /// [projectFolder] asks the MACHINE to produce the folder — a fresh project of its own, or a
  /// clone of a repository — instead of being handed one that already exists.
  ///
  /// ⚠️ It replaces [folder] rather than joining it: `cwd` leaves the payload entirely when a
  /// request is present. Both answer "which directory", and a machine given a path AND an
  /// instruction to make one would have to guess which was meant. `cli/src/lib/projectFolder.ts`
  /// reads the pair, and `[folder]` stays required so the ordinary case — a folder the person
  /// picked — cannot be forgotten.
  ///
  /// A Claude Code or Codex agent with no [codexHome] and no [model] starts on the account in use on its computer, and not
  /// at all where that can't be told ([AccountsController.startOfNewAgent]). [accountPicked]: its account was picked for
  /// it, also System default, which has no folder: it starts on that one.
  ///
  /// [deskTabId] is the desk tab the agent joins once started — Find's chip, or on All the tab of
  /// the harness on screen — else it joins the pick. [newDeskTab] opens a desk tab of its own for
  /// it instead — Find's `+` at the end of the tab chips. See [PhoneDesk.adopt].
  Future<String?> createAgent(
    String machineId, {
    required String engine,

    /// Where the harness works. Null only for a terminal (`kTerminalEngine`), which the machine
    /// then opens at its home folder, as a terminal app would — the desktop's rule. The CLI refuses
    /// every other engine without one (`INVALID_CWD`), so null is never a way to mean "anywhere".
    required String? folder,
    ProjectFolderRequest? projectFolder,
    String? permissionMode,
    String? codexHome,
    bool accountPicked = false,
    GridModel? model,
    String? swarmId,
    String? deskTabId,
    bool newDeskTab = false,
    AgentCreationAttempt? attempt,
    String? prompt,
    String? name,
  }) {
    final creation = attempt ?? AgentCreationAttempt();
    final task = prompt?.trim();
    final choices = <String, dynamic>{
      'engine': engine,
      // The harness's first task — the machine types it into the agent once it is up. Only the
      // engines in `kFirstTaskEngines` take one; an empty one is left out.
      if (task != null && task.isNotEmpty) 'prompt': task,
      // What the agent is called until its engine titles the session. Absent, the machine names it
      // after the engine and the time ("Codex harness 9-17 15:26").
      if (name != null && name.trim().isNotEmpty) 'name': name.trim(),
      // ⚠️ Left out, not sent empty, when there is no folder: the CLI opens a terminal at home only
      // when `cwd` is ABSENT (`launches.ts`), and refuses an empty one as INVALID_CWD.
      if (projectFolder == null && folder != null) 'cwd': folder,
      ...?projectFolder?.payload,
      'permissionMode': ?permissionMode,
      // ⚠️ **Both keys, and the older one is not redundant.** `permissionMode`
      // is the whole menu (`core/permission_modes.dart`); `bypassPermission` is
      // the yes/no a daemon from before that menu understands, and it is all
      // such a machine reads. Sent alone, "Plan first" on an old machine would
      // launch as "approve everything" — so the boolean is derived from the
      // mode rather than asked for separately. See [permissionModeApproves].
      'bypassPermission': permissionMode == null
          ? false
          : permissionModeApproves(permissionMode),
      'codexHome': ?codexHome,
      'gridModel': ?model?.id,
      'gridName': ?model?.grid,
    };
    final created = _create(
      machineId,
      choices,
      swarmId: swarmId,
      deskTabId: deskTabId,
      newDeskTab: newDeskTab,
      attempt: creation,
      onAccountInUse:
          !accountPicked &&
          codexHome == null &&
          model == null &&
          AccountEngine.of(engine) != null &&
          // Whose accounts those are is the owner's to know.
          stateOf(machineId)?.machine.isOwn == true,
    );
    if (task == null || task.isEmpty) return created;
    // A task typed into New Harness is a message sent to a session too: the onboarding's first
    // message, if it is still waiting for one (`terminal_page.dart` counts every other send).
    return created.then((error) {
      if (error == null) {
        onboardingMeasurement.end(ProductFlow.firstMessage, ProductOutcome.ok);
      }
      return error;
    });
  }

  /// Clones on their way or still to be confirmed, by machine and source agent — see [cloneAgent].
  final Map<(String, String), AgentCreationAttempt> _agentClones = {};

  /// Whether a Clone of this agent is on its way: the menu's row says so and takes no tap.
  bool agentCloning(String machineId, String agentId) =>
      _agentClones[(machineId, agentId)]?._inFlight != null;

  /// Clone: another agent of the same kind as [agentId], with a fresh conversation — fork minus the
  /// context. The desktop's `cloneAgent` (⌘⇧N): same machine, same project folder, same engine or
  /// harness, account, named agent and permission mode, every one read off the agent's own
  /// frame. Nothing of the source is touched, so a clone works while the source is busy or has no
  /// conversation yet, where a fork would wait or refuse.
  ///
  /// A machine from before the frame carried the launch choices reports them null; the clone then
  /// opens the way New Harness would by default. A terminal clones to a terminal in the same
  /// folder, which the machine names itself.
  ///
  /// Null once the clone exists — its id is on [cloneAttempt] — else the sentence to show.
  ///
  /// ⚠️ **A lost reply is kept, receipt and all.** The machine may have started the clone, so the
  /// next Clone of the same agent asks `agent_create_status` about the same receipt instead of
  /// starting a second one; only a confirmed outcome lets it go.
  Future<String?> cloneAgent(String machineId, String agentId) {
    final key = (machineId, agentId);
    final held = _agentClones[key];
    if (held != null) {
      if (held._inFlight case final inFlight?) return inFlight;
      if (held.awaitingConfirmation) {
        return _settleClone(key, checkAgentCreation(held), held);
      }
      _agentClones.remove(key);
    }
    final machine = machineStates[machineId];
    if (machine == null) return Future.value('Machine not found');
    final source = machine.agents
        .where((agent) => agent.id == agentId)
        .firstOrNull;
    if (source == null) {
      return Future.value('The source harness is no longer available.');
    }
    final engine = source.engine;
    if (engine == null) {
      return Future.value('${source.displayName} has no engine to clone.');
    }
    if (!source.canClone) {
      return Future.value(
        '${source.displayName} runs on a grid; cloning a grid harness is not supported.',
      );
    }
    final terminal = engine == 'terminal';
    final cwd = source.project?.cwd;
    if ((cwd == null || cwd.isEmpty) && !terminal) {
      return Future.value(
        '${source.displayName} has no project folder to clone into.',
      );
    }
    final attempt = AgentCreationAttempt()
      .._codexHomeTrusted = source.codexHome != null;
    final work = _create(machineId, {
      'engine': engine,
      if (cwd != null && cwd.isNotEmpty) 'cwd': cwd,
      'dsh': ?source.dsh,
      'codexHome': ?source.codexHome,
      'claudeHome': ?source.claudeHome,
      'agent': ?source.namedAgent,
      'permissionMode': ?source.permissionMode,
      // Unrecorded is not "off": an older machine's agent clones the way a new one would open. A
      // terminal has no permissions to bypass. The desktop's rule.
      'bypassPermission': source.bypassPermission ?? !terminal,
      // A terminal is named by the machine, as the desktop's ⌘⇧T is.
      if (!terminal) 'name': cloneNameFor(source.displayName),
    }, attempt: attempt);
    _agentClones[key] = attempt;
    return _settleClone(key, work, attempt);
  }

  /// The attempt behind the last Clone of [agentId], for the page to open what it started.
  AgentCreationAttempt? cloneAttempt(String machineId, String agentId) =>
      _agentClones[(machineId, agentId)];

  /// Lets a clone's attempt go once its outcome is known — kept only while it is still to be
  /// confirmed — and tells the menu it is no longer on its way.
  Future<String?> _settleClone(
    (String, String) key,
    Future<String?> work,
    AgentCreationAttempt attempt,
  ) {
    notifyListeners();
    return work
        .then(
          // The New form's "Check status" is a button this menu does not have: here it is Clone
          // again, which asks about the same receipt.
          (error) => error != null && attempt.awaitingConfirmation
              ? 'The clone is not confirmed yet. Tap Clone again to check '
                    'before starting another.'
              : error,
        )
        .whenComplete(() {
          if (identical(_agentClones[key], attempt) &&
              !attempt.awaitingConfirmation &&
              attempt._inFlight == null &&
              attempt.agentId == null) {
            _agentClones.remove(key);
          }
          if (!_disposed) notifyListeners();
        });
  }

  /// The name a clone is offered: the source's, marked as a clone — the desktop's `cloneNameFor`.
  static String cloneNameFor(String name) =>
      '${name.trim().isEmpty ? 'Harness' : name.trim()} - clone';

  /// A Claude Code or Codex conversation Harness did not start, opened as a harness that resumes
  /// it, in its own folder (Find's "not in Harness" rows, `ExternalSessionRef`) — the desktop's
  /// `resumeConversation`. The machine refuses one open elsewhere, already a harness, or whose
  /// folder is gone, and says why. Null when it started; otherwise what to tell the person. The
  /// new harness's id is on [attempt] once it has.
  Future<String?> resumeConversation(
    String machineId, {
    required String engine,
    required String folder,
    required String sessionId,
    String? name,
    AgentCreationAttempt? attempt,
  }) => _create(machineId, {
    'engine': engine,
    'cwd': folder,
    'bypassPermission': true,
    'name': ?name,
    'resumeSessionId': sessionId,
  }, attempt: attempt);

  /// Asks what became of [attempt] — `agent_create_status`, under the same `creationId` — with
  /// the choices it was first made with. The New form's Check status, the desktop's.
  ///
  /// ⚠️ **Not [createAgent] again with the form's rows as they read now.** An answer that lands
  /// after the first press — a Git read — changes the request the form would build, and a changed
  /// request is refused ("Check the original request…") rather than checked, so the form would be
  /// stuck saying so. The attempt holds what was asked; this asks about exactly that.
  ///
  /// Never a creation: an attempt that was not sent has nothing to check, and nothing is sent.
  Future<String?> checkAgentCreation(AgentCreationAttempt attempt) {
    if (attempt._finished) return Future.value(attempt._outcome);
    final machineId = attempt._machineId, choices = attempt._choices;
    if (!attempt.awaitingConfirmation || machineId == null || choices == null) {
      return Future.value(
        'This request was never sent. Start the harness again.',
      );
    }
    return _create(machineId, choices, attempt: attempt);
  }

  Future<String?> _create(
    String machineId,
    Map<String, dynamic> choices, {
    String? swarmId,
    String? deskTabId,
    bool newDeskTab = false,
    AgentCreationAttempt? attempt,
    bool onAccountInUse = false,
  }) {
    final creation = attempt ?? AgentCreationAttempt();
    if (creation._choices != null &&
        (creation._machineId != machineId ||
            !mapEquals(creation._choices, choices))) {
      return Future.value(
        'Check the original request before changing its choices.',
      );
    }
    if (creation._finished) return Future.value(creation._outcome);
    if (creation._inFlight case final inFlight?) return inFlight;
    if (creation._choices == null) {
      creation._choices = choices;
      creation._machineId = machineId;
      creation._targetId = swarmId ?? activeSwarmId;
      // With the request, not read again on a Check status: the tab picked is the one asked for.
      creation._deskTabId = deskTabId;
      creation._newDeskTab = newDeskTab;
      creation._onAccountInUse = onAccountInUse;
    }
    final work = _createAgentWithReceipt(creation);
    creation._inFlight = work;
    return work.whenComplete(() => creation._inFlight = null);
  }

  String? _creationPlacementError(String targetId) {
    final target = swarms.where((s) => s.id == targetId).firstOrNull;
    if (target == null) return 'This tab was closed';
    if (target.panes.length >= deskMaxPanes) {
      return PhoneDesk.tabFullForNewText;
    }
    return null;
  }

  String _creationFailureMessage(
    String code,
    String? detail,
    String machine, {
    Map<String, dynamic>? choices,
  }) => switch (code) {
    // A New Folder named after its first task (`projectNameMode:
    // suggested`). A current machine numbers that name past a folder that
    // exists (`robot-2`), so only one that predates the mode refuses it, and
    // its sentence is written for a name somebody typed. The phone has no
    // name field to change instead, so it says the way to a fresh folder.
    'PROJECT_EXISTS' when choices?['projectNameMode'] == 'suggested' =>
      'A folder named after this task already exists on $machine. '
          'Choose it from your projects, or update Harness there to make '
          'a new one.',
    // Making the project folder (a new one, a clone, a worktree or a
    // branch) before anything starts in it: `cli/src/lib/projectFolder.ts`
    // and `gitProject.ts`. The machine's sentence says what to change: the
    // URL, the branch, Worktree.
    'INVALID_PROJECT_SOURCE' ||
    'INVALID_REPOSITORY' ||
    'PROJECT_PREPARATION_FAILED' ||
    'PROJECT_EXISTS' ||
    'CLONE_FAILED' ||
    'CLONE_TIMEOUT' ||
    'GIT_PROJECT_UNAVAILABLE' ||
    'INVALID_BRANCH' ||
    'BRANCH_SWITCH_FAILED' ||
    'WORKTREE_FAILED' ||
    'GIT_UNAVAILABLE' =>
      detail ?? 'Could not prepare the project folder on $machine.',
    // The folder was there when chosen and is not now: phone New Harness,
    // 2026-12-02, a deleted worktree kept as the default.
    'CWD_NOT_FOUND' =>
      'That folder is no longer on $machine. Choose another project.',
    // A machine too old to make a project ignores `projectSource` and finds
    // no `cwd`: the fix is on that machine, not a folder the person chose.
    'INVALID_CWD' when choices?['projectSource'] != null =>
      'Update Harness on $machine to create a project there.',
    'INVALID_CWD' =>
      'The project folder is unavailable on $machine. '
          'Choose another folder and try again.',
    'TMUX_UNAVAILABLE' =>
      'Harness needs tmux to start harnesses on $machine. '
          'Install tmux there, then try again.',
    'PTY_HOST_UNAVAILABLE' =>
      'Harness could not open a terminal on $machine. '
          'Run harness start on that computer, then try again.',
    'ENGINE_LAUNCH_REFUSED' =>
      detail != null && detail.isNotEmpty
          ? detail
          : 'This engine cannot start on $machine. Nothing was started.',
    // The machine's own sentence names the engine and the flag it lacks.
    // Without one, the phone's Approvals names the way out.
    'CODEX_CLI_TOO_OLD' =>
      detail ??
          'The installed Codex CLI on $machine is too old for '
              'Auto-approve. Update Codex there, or choose Ask first under '
              'Approvals.',
    'UNSUPPORTED_ON_REMOTE' || 'UNSUPPORTED' =>
      'Update the harness CLI on this machine to create a harness',
    'INVALID_DSH' =>
      'This harness is not installed on $machine. '
          '${detail ?? 'Install it there, then try again.'}',
    'PROMPT_UNSUPPORTED' =>
      'This engine cannot be opened with a first message on $machine.',
    'PROMPT_TOO_LONG' =>
      'This first task is too long for $machine. Shorten it and try again.',
    'AGENT_UNSUPPORTED' =>
      'This engine cannot be opened as a named agent on $machine.',
    'INVALID_AGENT' =>
      'This engine cannot be opened as that named agent on $machine.',
    'INVALID_PERMISSION_MODE' =>
      'This engine has no such permission mode on $machine.',
    // A daemon older than the engine refuses it by name, with no detail;
    // the fix is the update the UNSUPPORTED codes ask for. A detail is a
    // reason of its own (the sample runs only Claude Code and Codex).
    'INVALID_ENGINE' =>
      detail ?? 'Update the harness CLI on $machine to start this agent.',
    // Opening a conversation Harness did not start (`resumeSessionId`). The machine says what
    // stopped it: open elsewhere, already a harness, gone.
    'SESSION_OPEN_ELSEWHERE' ||
    'SESSION_IN_HARNESS' ||
    'SESSION_NOT_FOUND' ||
    'SESSION_FOLDER_GONE' ||
    'SESSION_BUSY_IN_TERMINAL' ||
    'SESSION_STOP_FAILED' ||
    'INVALID_SESSION' =>
      detail ?? 'Could not open that conversation on $machine.',
    // Not the machine's own sentence: it ends "Moving it here quits it
    // there", written for the desktop's take-over button. A phone sends no
    // `takeOver` and has no such button, so what it can offer is the way
    // that works from here.
    'SESSION_OPEN_IN_TERMINAL' =>
      'It is open in a terminal on $machine. Close it there, then open '
          'it here.',
    _ => 'Create harness failed: ${detail ?? code}',
  };

  /// Calls off a request the machine holds — the New form's Cancel request, the desktop's
  /// `cancelAgentCreation`. Null once the machine says it is cancelled; otherwise what to tell the
  /// person, with the request still kept to check.
  ///
  /// ⚠️ **Confirmed by the machine's own receipt.** A lost reply here cannot turn the original
  /// request into a fresh one: the attempt keeps its receipt, and Check status asks about it.
  Future<String?> cancelAgentCreation(AgentCreationAttempt creation) async {
    if (!creation.canCancelPending ||
        creation._cancelling ||
        creation._inFlight != null) {
      return 'Check the request status before cancelling.';
    }
    final machineId = creation._machineId;
    if (machineId == null || !machineStates.containsKey(machineId)) {
      return 'The original machine is unavailable. The request is still saved.';
    }
    creation._cancelling = true;
    try {
      final result = await _conn(machineId).request(
        'agent_create_cancel',
        payload: {'creationId': creation._id},
        timeout: const Duration(seconds: 10),
      );
      if (result['creationId'] == creation._id &&
          result['state'] == 'cancelled') {
        creation._complete('Creation cancelled.');
        return null;
      }
      return 'The request may already be starting. Check status before starting another.';
    } catch (_) {
      return 'Cancellation is not confirmed. Check status before starting another.';
    } finally {
      creation._cancelling = false;
    }
  }

  Future<String?> _createAgentWithReceipt(AgentCreationAttempt creation) async {
    final machineId = creation._machineId!;
    final targetId = creation._targetId!;
    final choices = creation._choices!;
    final machine = machineStates[machineId];
    if (machine == null) return 'Machine not found';
    final machineName = machine.machine.displayName;
    String? placementError() =>
        _creationPlacementError(targetId) ??
        (creation._replacesAHarness
            ? null
            : _desk.refusalForNewAgent(
                tabId: creation._deskTabId,
                newTab: creation._newDeskTab,
              ));
    // A status check must remain possible even if the destination closed or a
    // capability probe changed while the first create was already in flight.
    if (!creation.awaitingConfirmation) {
      if (placementError() case final refusal?) return refusal;
      if (choices['codexHome'] != null) {
        if (choices['engine'] != 'codex') {
          return 'Choose a Codex account only for Codex';
        }
        if (!creation._codexHomeTrusted &&
            machine.engines['codex']?.supportsCodexHome != true) {
          return pickUpdateLine(machineName);
        }
      }
    }
    final connection = _conn(machineId);
    // Recheck before launch: a selected model may have stopped since the picker
    // opened. Status checks never repeat this or send a second creation.
    if (!creation.awaitingConfirmation && choices['gridModel'] != null) {
      final models = await gridModels(machineId);
      if (!models.reachable) {
        return creation._complete(
          'Could not verify models on $machineName. Refresh models or use your subscription.',
        );
      }
      if (!models.supportsModelLaunch) {
        return creation._complete(
          'Update Harness CLI on $machineName to choose a model before starting.',
        );
      }
      if (!models.canRunLocally(choices['engine'] as String) ||
          !models.sections.any(
            (section) =>
                section.name == choices['gridName'] &&
                section.models.any((model) => model.id == choices['gridModel']),
          )) {
        return creation._complete(
          'The selected model is unavailable. Refresh models or use your subscription.',
        );
      }
    }
    var launchChoices = choices;
    if (!creation.awaitingConfirmation && creation._onAccountInUse) {
      final engine = choices['engine'] as String;
      final start = await accounts.startOfNewAgent(machineId, engine);
      if (_disposed || machineStates[machineId] != machine) {
        return 'The selected machine changed. Choose the machine again.';
      }
      creation._heldByAccount = start.held != null;
      // Its tab may have filled up meanwhile.
      if (start.held ?? placementError() case final held?) return held;
      if (start.folder case final folder?) {
        launchChoices = {...choices, '${engine}Home': folder};
      }
    }
    final operation = creation.awaitingConfirmation
        ? 'agent_create_status'
        : 'agent_create';
    final unconfirmed =
        '$machineName has not confirmed the new harness yet. '
        'Check status before creating another.';
    Map<String, dynamic> result;
    creation._awaitingConfirmation = true;
    try {
      if (operation == 'agent_create_status') {
        result = await connection.request(
          operation,
          payload: {'creationId': creation._id},
          timeout: const Duration(seconds: 10),
        );
        if (result['creationId'] != creation._id) return unconfirmed;
      } else {
        result = await connection.request(
          operation,
          payload: {...launchChoices, 'creationId': creation._id},
          timeout: const Duration(seconds: 20),
        );
      }
    } on WsRequestFailure catch (failure) {
      if (operation == 'agent_create_status') {
        if (failure.code == 'UNSUPPORTED' ||
            failure.code == 'UNSUPPORTED_ON_REMOTE' ||
            failure.code == 'E2EE_REQUIRED') {
          return '$machineName cannot check this creation. '
              'Use Find a harness to look for it before creating another.';
        }
        return unconfirmed;
      }
      // Refusals that happen before a launch are safe to correct. INTERNAL,
      // spawn timeouts and connection failures cannot prove nothing started.
      //
      // A code missing here reads as a lost reply ("has not confirmed the new
      // harness yet. Check status before creating another."), which asks for
      // a second create of something the machine already turned down. The CLI
      // checks every one before any pane exists (`create` in its
      // core/agents/launches.ts, and core/agents/create.ts before the spawn).
      // The desktop's set is the same list; keep the two in step.
      const refusedBeforeLaunch = {
        // The project folder as asked for, refused before one is made or
        // cloned.
        'INVALID_PROJECT_SOURCE',
        'INVALID_REPOSITORY',
        'PROJECT_EXISTS',
        'CWD_NOT_FOUND',
        'INVALID_CWD',
        'INVALID_ENGINE',
        'INVALID_GRID',
        'GRID_UNAVAILABLE',
        'INVALID_CODEX_HOME',
        'INVALID_CLAUDE_HOME',
        'INVALID_DSH',
        // The first task, a named agent and the approval mode.
        'PROMPT_UNSUPPORTED',
        'PROMPT_TOO_LONG',
        'INVALID_PROMPT',
        'AGENT_UNSUPPORTED',
        'INVALID_AGENT',
        'INVALID_PERMISSION_MODE',
        'TMUX_UNAVAILABLE',
        'PTY_HOST_UNAVAILABLE',
        'ENGINE_LAUNCH_REFUSED',
        // An engine too old for the approval mode's flag: refused rather than
        // left printing its help in a pane.
        'CODEX_CLI_TOO_OLD',
        'TMUX_TOO_OLD_FOR_GRID',
        'GRID_CONFIG_FAILED',
        'UNSUPPORTED_ON_REMOTE',
        'UNSUPPORTED',
        // A conversation Harness did not start, refused before its pane opens.
        'SESSION_OPEN_ELSEWHERE',
        'SESSION_IN_HARNESS',
        'SESSION_NOT_FOUND',
        'SESSION_FOLDER_GONE',
        'INVALID_SESSION',
        // Open in a terminal on that machine (`adoptableSession` in the CLI's
        // cli.ts): refused because this phone did not say how to take it
        // over, so nothing started. Missing here, the most common case of all
        // — a conversation somebody left running in `claude` — read as a lost
        // reply, "has not confirmed the new harness yet".
        'SESSION_OPEN_IN_TERMINAL',
        'SESSION_BUSY_IN_TERMINAL',
        'SESSION_STOP_FAILED',
      };
      if (refusedBeforeLaunch.contains(failure.code)) {
        return creation._complete(
          _creationFailureMessage(
            failure.code,
            failure.detail,
            machineName,
            choices: choices,
          ),
        );
      }
      return unconfirmed;
    } catch (_) {
      // Includes disconnects, malformed replies and timeouts. A transport error
      // is not evidence that the machine did not execute the request.
      return unconfirmed;
    }
    if ((result.containsKey('creationId') || result['state'] != null) &&
        result['creationId'] != creation._id) {
      return unconfirmed;
    }
    switch (result['state']) {
      case 'missing':
        // An old CLI may have created the agent before being updated to a
        // receipt-aware version. Missing is not proof that nothing started.
        // Check status stays read-only, even across upgrades and reconnects.
        return '$machineName has no record of this request. '
            'Use Find a harness to look for it before creating another.';
      case 'pending':
        // Held before anything started — an engine being installed, a model waking — the machine
        // says on what, in a sentence of its own, and the request can still be called off.
        final held = result['held'];
        if (held is Map) {
          final detail = held['detail'];
          if (detail is String && detail.isNotEmpty) {
            creation._holdReason = detail;
            return detail;
          }
        }
        creation._holdReason = null;
        return '$machineName is still starting your harness. Check again in a moment.';
      case 'cancelled':
        return creation._complete('Creation cancelled.');
      case 'unconfirmed':
        return '$machineName could not confirm whether this harness started. '
            'Use Open Harness to look for it before creating another.';
      case 'unavailable':
        return creation._complete(
          'This harness was created but is no longer available. '
          'You can create a new one.',
        );
      case 'failed':
        final failure = result['failure'];
        if (failure is! Map || failure['code'] is! String) return unconfirmed;
        return creation._complete(
          _creationFailureMessage(
            failure['code'] as String,
            failure['detail'] is String ? failure['detail'] as String : null,
            machineName,
            choices: choices,
          ),
        );
      case 'created':
      case null: // A successful first response from a CLI predating receipts.
        break;
      default:
        return unconfirmed;
    }
    final raw = result['agent'];
    if (raw is! Map || raw['id'] is! String || (raw['id'] as String).isEmpty) {
      return unconfirmed;
    }
    final Map<String, dynamic> json;
    final Agent agent;
    try {
      json = Map<String, dynamic>.from(raw);
      agent = Agent.fromJson(json);
    } catch (_) {
      return unconfirmed;
    }
    creation._agentId = agent.id;
    creation._complete(null);
    if (_disposed || machineStates[machineId] != machine) return null;
    // Into the next launch's list at once — the harness just made is the one most likely to be
    // reopened by it. See [_cacheAgentJson].
    _upsertAgent(machine, agent, json: json);
    // ⚠️ Read from the AGENT the machine answered with, not from what was asked for. "New project"
    // and a clone send no `cwd` at all — the folder is whatever the machine made — so taking it
    // from the request would record nothing for exactly the two sources that produce a folder
    // worth remembering.
    final projectPath = agent.project?.cwd ?? choices['cwd'];
    if (projectPath is String && projectPath.isNotEmpty) {
      unawaited(projectHistory.select(machineId, projectPath));
    }
    // Apply each creation receipt once, even if its transport result is replayed.
    stats.onAgentSpawned();
    notifyListeners();
    if (_creationPlacementError(targetId) != null) {
      _lastError =
          'The harness was created, but its original tab or layout changed. '
          'Use Open Harness to find it.';
      _lastErrorRetryable = false;
      notifyListeners();
      return null;
    }
    // Created HERE, so it joins the tab handed in — Find's chip, or on All the
    // tab of the harness on screen — else the pick, the way an agent created in
    // a window joins that window's tab; or a tab of its own for Find's `+`.
    // See [PhoneDesk.adopt] for what happens on All with no tab handed in.
    creation._deskRefusal = _desk.adopt(
      (machineId: machineId, agentId: agent.id),
      name: agent.displayName,
      tabId: creation._deskTabId,
      newTab: creation._newDeskTab,
    );
    await assignAgentToPane(null, machineId, agent.id, swarmId: targetId);
    return null;
  }

  /// The longest name the backend keeps for a computer — `renameBody` in
  /// `backend/src/routes/machines.ts` refuses anything longer.
  static const machineNameMaxLength = 40;

  /// Computers this phone just set up (Settings ▸ Set up Intern 3): Computers marks them "new" until
  /// one is opened. This run only.
  final Set<String> _newMachines = {};

  bool isNewMachine(String machineId) => _newMachines.contains(machineId);

  void markMachineNew(String machineId) {
    if (_newMachines.add(machineId)) notifyListeners();
  }

  void sawMachine(String machineId) {
    if (_newMachines.remove(machineId)) notifyListeners();
  }

  /// New computers whose Start was pressed and is still bringing up their harness: their row drops
  /// "new" and its Start spins.
  final Set<String> _startingMachines = {};

  bool machineStarting(String machineId) =>
      _startingMachines.contains(machineId);

  void setMachineStarting(String machineId, bool starting) {
    final changed = starting
        ? _startingMachines.add(machineId)
        : _startingMachines.remove(machineId);
    if (changed) notifyListeners();
  }

  /// Renames a machine via `PATCH /api/machines/:machineId` (control-plane REST — the machine's
  /// `name` is backend-owned, unlike an agent's, which lives on the harness CLI). Returns null on
  /// success, or an error message to show inline in the caller's dialog.
  Future<String?> renameMachine(String machineId, String name) async {
    final revision = _authRevision;
    if (machineStates[machineId] == null) {
      return 'This computer is no longer on your account.';
    }
    final trimmed = name.trim();
    if (trimmed.isEmpty) return 'Name cannot be empty';
    if (trimmed.length > machineNameMaxLength) {
      return 'Use $machineNameMaxLength characters or fewer.';
    }
    try {
      await api.renameMachine(machineId: machineId, name: trimmed);
    } catch (error) {
      return 'Rename failed: ${describeApiError(error)}';
    }
    // Signed out, or into another account, while the request was out: nothing here is theirs.
    if (!_authWorkCurrent(revision)) return null;
    // Looked up again — a refresh may have replaced the state while the request was out.
    final state = machineStates[machineId];
    if (state == null) return null;
    state.machine = state.machine.copyWith(name: trimmed);
    final index = machines.indexWhere((m) => m.machineId == machineId);
    if (index != -1) machines[index] = state.machine;
    // The next launch draws its rows from the cache before `/api/machines` answers: the old name
    // there would come back for those seconds.
    final cache = _machineCache;
    if (cache != null) _writeMachineCache(cache);
    notifyListeners();
    return null;
  }

  /// Machines being removed right now ([deleteMachine]). Their rows say so, and a second press joins
  /// the first rather than sending a second `DELETE`, which the backend would answer with a 404.
  final Map<String, Future<String?>> _machineDeletes = {};

  bool machineRemoving(String machineId) =>
      _machineDeletes.containsKey(machineId);

  /// Permanently takes a machine off the account — not to be confused with [unlinkMachine], which
  /// only drops this computer's local E2EE trust pin and leaves the machine itself intact. Two steps,
  /// in the order desktop takes them (`MachineDevices.removeComputer`): the computer's key out of the
  /// account's device log ([removeDevice]), then its machine record (backend
  /// `DELETE /api/machines/:id`). Returns null on success, or an error message to show inline.
  ///
  /// ⚠️ **The record alone does not take it out of Your devices.** The backend's delete pushes
  /// `machine_revoked` down to a daemon that is connected (`MachineService.destroy`), which clears
  /// its session and stops — one that is off finds out on its next dial — but it never touches the
  /// device log: the computer's key stayed in Your devices, and every other device of the account
  /// went on trusting it. The confirmation that leads here says both.
  ///
  /// The log is read first; one that cannot be read removes nothing. A sign-out that fails, or is not
  /// confirmed yet, stops before the record is touched, so the next press does the whole of it again.
  /// A record that fails after the sign-out worked says so, and the next press finds no key left to
  /// sign out and deletes only the record. A computer the log has no key for — one from before the
  /// log, one already signed out — loses its record alone.
  Future<String?> deleteMachine(String machineId) {
    final inFlight = _machineDeletes[machineId];
    if (inFlight != null) return inFlight;
    late final Future<String?> run;
    run = _performDeleteMachine(machineId).whenComplete(() {
      if (identical(_machineDeletes[machineId], run)) {
        _machineDeletes.remove(machineId);
      }
      if (!_disposed) notifyListeners();
    });
    _machineDeletes[machineId] = run;
    notifyListeners();
    return run;
  }

  Future<String?> _performDeleteMachine(String machineId) async {
    final revision = _authRevision;
    final known = machineStates[machineId] != null;
    final (:read, :frozen, :key) = await _machineDeviceKey(machineId);
    // Signed out, or into another account, while the log was read: nothing here is theirs.
    if (!_authWorkCurrent(revision)) return null;
    if (!read) return 'Couldn’t read your devices. Nothing was removed.';
    // Asked for already, and off a list that does not prove it: asked again, never taken for done.
    final asked = _removalsAsked.entries
        .where((e) => e.value == machineId)
        .firstOrNull
        ?.key;
    final pub = key?.pub ?? asked;
    // A frozen list is not read to its end: with no key on it the computer may still have one.
    if (pub == null && frozen) {
      return 'Your device list needs a review. Nothing was removed.';
    }
    final label = key?.label.trim() ?? '';
    final name =
        machineStates[machineId]?.machine.displayName ??
        (label.isEmpty ? 'This computer' : label);
    if (pub == null && !known) {
      return 'This computer is no longer on your account.';
    }
    // The same words whatever failed: what it was is in the log.
    final notRemoved = 'Couldn’t remove $name. Try again.';
    if (pub != null) {
      final failure = await removeDevice(pub, machineId: machineId);
      // Signed out meanwhile: a DELETE now would go out under whoever is signed in next, and a
      // failure is no longer anyone's to read.
      if (!_authWorkCurrent(revision)) return null;
      if (removalAsked(failure)) return removalAskedLine(name);
      if (failure != null) {
        appLog.warn('link', 'Computer not signed out ($failure)');
        return notRemoved;
      }
      // The account let it go meanwhile (removed from another device): no record is left to delete.
      final left = machineStates[machineId];
      if (known && left == null) return null;
      // Its page says so until the record is gone too, whatever key this phone had for it.
      if (left != null && left.needsLink) {
        left.removedHere = true;
        _setLinkAsk(left, LinkAsk.removed);
        notifyListeners();
      }
    }
    try {
      await api.deleteMachine(machineId: machineId);
    } catch (error) {
      // No record there: nothing is left to delete.
      if (error is! ApiException || error.status != 404) {
        final kind = error is ApiException && error.status != null
            ? '${error.status}'
            : '${error.runtimeType}';
        appLog.warn('link', 'Computer’s record not deleted ($kind)');
        return notRemoved;
      }
    }
    if (!_authWorkCurrent(revision)) return null;
    // Any tile still showing this machine would otherwise sit forever in the "waiting to answer"
    // busy state, since the machine can never be found again after this.
    for (final pane in panesFor(machineId).toList()) {
      for (final swarm in swarms) {
        swarm.remove(pane);
      }
      await _detachSession(pane, sendClose: true);
    }
    if (!_authWorkCurrent(revision)) return null;
    _persistLayout();
    // Everything [_refreshMachines] lets go of for a machine that left the account — the SOCKET
    // above all, which would otherwise go on dialling a machine nothing refers to any more.
    final state = machineStates[machineId];
    if (state != null) _clearMachineActivity(state);
    _stopOfflineRetry(machineId);
    _stopAgentSyncTimer(machineId);
    unawaited(_pool?.closeMachine(machineId));
    machineStates.remove(machineId);
    _accounts?.machineGone(machineId);
    sentMessages.machineGone(machineId);
    agentVoices.machineGone(machineId);
    machines.removeWhere((m) => m.machineId == machineId);
    _retuneDeafPoll();
    expandedMachines.remove(machineId);
    if (selectedMachineId == machineId) selectedMachineId = null;
    if (pendingPairing?.machineId == machineId) pendingPairing = null;
    // A profile on the computer that just left would show its tabs no longer; back to every one.
    if (machineProfile.value == machineId) machineProfile.select(null);
    _keepActiveDeskTabShown();
    final cache = _machineCache;
    if (cache != null) _writeMachineCache(cache);
    notifyListeners();
    return null;
  }

  /// How long [_machineDeviceKey] waits on the device log before it goes on with what it has.
  static const _machineKeyReadCap = Duration(seconds: 5);

  /// [machineId]'s key in the account's device log, when this phone's copy of the log has one — what
  /// [deleteMachine] signs out before the record goes. The log holds one key per computer at most
  /// (`MACHINE_TAKEN`). No key when there is none to sign out: a computer from before the log, or one
  /// already signed out; a [frozen] list can't tell which. Not [read] when the log could not be, or is
  /// still the account just left's (its keys are not this account's to remove).
  ///
  /// The log is read again first, briefly ([_connectAfterDeviceLog] waits as long): a computer that
  /// signed in after the last read would otherwise be missed, and one signed out elsewhere since would
  /// be signed out again, for nothing. Never throws.
  Future<({bool read, bool frozen, DevLogMember? key})> _machineDeviceKey(
    String machineId,
  ) async {
    const unread = (read: false, frozen: false, key: null);
    final log = _deviceLog;
    if (log == null ||
        !await log.refresh().timeout(
          _machineKeyReadCap,
          onTimeout: () => false,
        )) {
      return unread;
    }
    try {
      return await () async {
        if (!await log.ownsLog()) return unread;
        final listing = await deviceListing();
        final frozen = listing.frozen != null;
        for (final row in listing.members) {
          final m = row.member;
          if (m.kind == 'machine' && m.machineId == machineId) {
            return (read: true, frozen: frozen, key: m);
          }
        }
        return (read: true, frozen: frozen, key: null);
      }().timeout(_machineKeyReadCap);
    } catch (error) {
      debugPrint(
        'devices: could not read the key of ${_shortId(machineId)}: $error',
      );
      return unread;
    }
  }

  /// The computers tried again from their page ([retryLink]), each with what ends the wait for its answer.
  final Map<String, Completer<void>> _linkRetries = {};

  void _endLinkRetry(String machineId) {
    final retry = _linkRetries[machineId];
    if (retry != null && !retry.isCompleted) retry.complete();
  }

  /// The most a try waits for its answer: the two rounds a refusal is settled in ([_settleTrust]), and
  /// the dials around them.
  static const _linkRetryLimit = Duration(seconds: 20);

  /// "Try again" on the page of a computer that can't be opened ([MachineState.needsLink]): the
  /// account's list is read and the computer dialled again. Done when it let this phone in or refused
  /// again. It stays locked meanwhile, or its page would go and come back.
  Future<void> retryLink(String machineId) async {
    final machine = machineStates[machineId];
    if (machine == null ||
        !machine.needsLink ||
        _linkRetries.containsKey(machineId)) {
      return;
    }
    final answered = _linkRetries[machineId] = Completer<void>();
    final revision = _authRevision;
    try {
      await Future.any([
        answered.future,
        () async {
          await _deviceLog?.ensureRegistered();
          if (!_authWorkCurrent(revision) || !machine.needsLink) return;
          _forgetTrustSettle(machineId);
          _redial(machineId);
          await answered.future;
        }(),
      ]).timeout(_linkRetryLimit, onTimeout: () {});
    } catch (error) {
      appLog.warn('link', '${_shortId(machineId)} not tried again: $error');
    } finally {
      _linkRetries.remove(machineId);
    }
  }

  /// Computers being tried again by hand ([retryMachine]) — the row says so while it runs.
  final Map<String, Future<String?>> _machineRetries = {};

  bool machineRetrying(String machineId) =>
      _machineRetries.containsKey(machineId);

  /// One computer asked again, by hand — Settings ▸ Computers' "Try again", for a machine that reads
  /// asleep or is stuck connecting.
  ///
  /// ⚠️ **Not [retryOfflineMachine].** That one only polls for a machine somebody is waiting on an
  /// agent of (`pendingOfflineAgentId`), which on a phone is almost never set — it would do nothing
  /// here. Nor [retryMachines], which re-reads the account but never dials a machine the account
  /// calls down ([_autoConnectAndLoadMachines]), and that status is exactly what is being doubted.
  ///
  /// So: the account's word on it now, then a dial whatever that word is — the way [reachAllMachines]
  /// dials for Find — cutting short any backoff and waking a socket the relay parked as offline
  /// ([_redialNow]). A locked machine is not dialled: that is refused again until
  /// one lands.
  ///
  /// Returns null, or why the account could not be read; the dial is made either way, on the list
  /// the phone already has.
  Future<String?> retryMachine(String machineId) {
    final inFlight = _machineRetries[machineId];
    if (inFlight != null) return inFlight;
    late final Future<String?> run;
    run = _performRetryMachine(machineId).whenComplete(() {
      if (identical(_machineRetries[machineId], run)) {
        _machineRetries.remove(machineId);
      }
      if (!_disposed) notifyListeners();
    });
    _machineRetries[machineId] = run;
    notifyListeners();
    return run;
  }

  Future<String?> _performRetryMachine(String machineId) async {
    final revision = _authRevision;
    if (!_authWorkCurrent(revision) || status == AppStatus.unauthenticated) {
      return null;
    }
    String? failure;
    try {
      await refreshMachines();
    } catch (error) {
      failure = 'Could not load computers: ${describeApiError(error)}';
    }
    if (_disposed || !_authWorkCurrent(revision)) return null;
    final state = machineStates[machineId];
    if (state == null) {
      return failure ?? 'This computer is no longer on your account.';
    }
    if (state.needsLink) return failure;
    // No transport — the same guard [reachAllMachines] keeps: [_conn] would build one out of a
    // null pool.
    if (_pool == null && connectionForTest == null) return failure;
    // Before the dial, whose `connecting` may be reported at once: this one is the person's.
    productConnections.manual(
      machineId,
      connected: state.connectionStatus == ConnectionStatus.connected,
    );
    _connectMachine(state);
    _redialNow(machineId);
    await _loadMachineData(state, force: true);
    return failure;
  }

  /// The models [agentId]'s engine offers it, one row each with its name, the engine's line under it
  /// and its efforts (`models_list` with `catalog`). Null when the machine could not say — an older
  /// daemon answers without a catalog. Its first ask can take seconds: the machine asks the engine.
  Future<List<AgentModelChoice>?> agentModelChoices(
    String machineId,
    String agentId,
  ) async {
    final key = '$machineId\u0000$agentId';
    final asking = _modelChoicesAsking[key];
    if (asking != null) return asking;
    final ask = _askAgentModelChoices(machineId, agentId)
        .then((choices) {
          if (choices != null) {
            _modelChoices
              ..remove(key)
              ..[key] = choices;
            while (_modelChoices.length > _maxModelChoices) {
              _modelChoices.remove(_modelChoices.keys.first);
            }
          }
          return choices;
        })
        // A block, not an arrow: `remove` returns this very future, and `whenComplete` waits for a future its callback
        // returns — the ask waited on itself and never ended.
        .whenComplete(() {
          _modelChoicesAsking.remove(key);
        });
    _modelChoicesAsking[key] = ask;
    return ask;
  }

  /// The last list [agentModelChoices] got for [agentId], drawn the moment its sheet opens.
  ///
  /// ⚠️ **What made the sheet open at once rather than after seconds.** Its first ask crosses the relay and the
  /// machine asks the engine itself; a chat asks as it opens ([prefetchAgentModelChoices]), and the sheet then reads
  /// this and asks again behind it.
  List<AgentModelChoice>? cachedAgentModelChoices(
    String machineId,
    String agentId,
  ) => _modelChoices['$machineId\u0000$agentId'];

  /// Asks for [agentId]'s models before anybody opens its sheet — once per agent, the first time its chat shows.
  void prefetchAgentModelChoices(String machineId, String agentId) {
    final key = '$machineId\u0000$agentId';
    if (_modelChoices.containsKey(key) ||
        _modelChoicesAsking.containsKey(key)) {
      return;
    }
    unawaited(agentModelChoices(machineId, agentId));
  }

  /// At most this many agents' lists are kept; the oldest goes first.
  static const _maxModelChoices = 24;
  final Map<String, List<AgentModelChoice>> _modelChoices = {};
  final Map<String, Future<List<AgentModelChoice>?>> _modelChoicesAsking = {};

  Future<List<AgentModelChoice>?> _askAgentModelChoices(
    String machineId,
    String agentId,
  ) async {
    try {
      final reply = await _conn(machineId).request(
        'models_list',
        payload: {'agentId': agentId, 'catalog': true},
        timeout: const Duration(seconds: 30),
      );
      final catalog = reply['catalog'];
      if (catalog is! List) return null;
      return [
        for (final row in catalog.whereType<Map>())
          ?AgentModelChoice.fromJson(row.cast<String, dynamic>()),
      ];
    } catch (_) {
      return null;
    }
  }

  /// The `/` commands [agentId]'s engine offers (`models_list` with `commands`), for the chat's `/` list. Asked once
  /// per agent and kept, as a person types `/` again and again; an answer with none (another engine, an older daemon,
  /// a machine that could not ask) is asked again next time.
  Future<List<AgentCommand>> agentCommands(String machineId, String agentId) {
    final key = '$machineId\u0000$agentId';
    final kept = _commands[key];
    if (kept != null) return kept;
    final ask = _askAgentCommands(machineId, agentId);
    _commands
      ..remove(key)
      ..[key] = ask;
    while (_commands.length > _maxModelChoices) {
      _commands.remove(_commands.keys.first);
    }
    unawaited(
      ask.then((commands) {
        if (commands.isEmpty && identical(_commands[key], ask)) {
          _commands.remove(key);
        }
      }),
    );
    return ask;
  }

  final Map<String, Future<List<AgentCommand>>> _commands = {};

  Future<List<AgentCommand>> _askAgentCommands(
    String machineId,
    String agentId,
  ) async {
    try {
      final reply = await _conn(machineId).request(
        'models_list',
        payload: {'agentId': agentId, 'commands': true},
        timeout: const Duration(seconds: 30),
      );
      final commands = reply['commands'];
      if (commands is! List) return const [];
      return [
        for (final row in commands.whereType<Map>())
          ?AgentCommand.fromJson(row.cast<String, dynamic>()),
      ];
    } catch (_) {
      return const [];
    }
  }

  /// What [setAgentModel] says when the machine refused because the agent was not at an empty, idle prompt — the
  /// one refusal the Model sheet offers a way past ("Clear prompt").
  static const agentModelBusy =
      'The agent is working, or its prompt holds unsent text.';

  /// Moves [agentId] onto [model] at [effort] (`agent_update` with a runtime-v1 profile): the machine
  /// types the engine's own `/model` and `/effort` into it and waits to see them take. Null once it
  /// has; else the sentence to show.
  Future<String?> setAgentModel(
    String machineId,
    String agentId, {
    required String engine,
    required String model,
    required String effort,
  }) async {
    final profile =
        'runtime-v1:${Uri.encodeComponent(agentId)}:$engine:'
        '${Uri.encodeComponent(model)}@$effort';
    // A refusal arrives as a thrown [WsRequestFailure] carrying the daemon's code, never as a reply.
    String? code;
    try {
      await _conn(machineId).request(
        'agent_update',
        payload: {'agentId': agentId, 'selectedModel': profile},
        timeout: const Duration(seconds: 45),
      );
    } on WsRequestFailure catch (failure) {
      code = failure.code;
    } catch (_) {
      return "Couldn't reach the computer.";
    }
    return switch (code) {
      null => null,
      // The machine changes a model only at an empty, idle prompt: never over words typed and not sent, and never
      // mid-turn. Seen on a Claude Code whose prompt still held a word typed from the phone.
      'BUSY' => agentModelBusy,
      'ENGINE_RESTARTING' =>
        'Harness is reconnecting to the agent. Try again in a moment.',
      'MODEL_UNAVAILABLE' => "That model isn't available here.",
      'EFFORT_UNSUPPORTED' => "That model doesn't take this effort.",
      'UNSUPPORTED_CLI_VERSION' => 'Update the agent to change its model here.',
      _ => "Couldn't change the model.",
    };
  }

  /// Starts [agentId] again under [permissionMode], the conversation carried on: saved and stopped (`agent_close`
  /// `now`, as Change agent does), then resumed with the mode (`agent_resume`). For an engine whose terminal has no key
  /// that changes it — Codex, OpenCode — the mode is a launch flag, and the machine refuses to change it on a live
  /// process (`PERMISSION_CHANGE_REQUIRES_STOP`). Null once it is back; else the sentence to show.
  Future<String?> restartAgentWithPermission(
    String machineId,
    String agentId,
    String permissionMode,
  ) async {
    final agent = stateOf(machineId)?.agents
        .where((a) => a.id == agentId)
        .firstOrNull;
    if (agent == null) return 'That harness is no longer available.';
    if (agent.createdAt == null) return "This harness can't be restarted here.";
    if (!agent.isStopped) {
      final refused = await _closeAgentNow(machineId, agent);
      if (refused != null) return refused;
    }
    final asked = syncClock();
    try {
      await _conn(machineId).request(
        'agent_resume',
        payload: {
          'creationId': _newReceiptId(),
          'agentId': agentId,
          'permissionMode': permissionMode,
        },
        // The engine starts again and opens its saved conversation.
        timeout: const Duration(seconds: 60),
      );
    } on WsRequestFailure catch (failure) {
      return _resumeFailure(failure.code, failure.detail);
    } catch (_) {
      return "The computer didn't confirm the restart. Open the harness to check.";
    }
    sentMessages.engineGone(machineId, agentId, asked: asked);
    return null;
  }

  /// Renames an agent via `agent_update`. Returns null on success, or an error message to show
  /// inline in the caller's dialog.
  Future<String?> renameAgent(
    String machineId,
    String agentId,
    String name,
  ) async {
    final machine = machineStates[machineId];
    if (machine == null) return 'Machine not found';
    final trimmed = name.trim();
    if (trimmed.isEmpty) return 'Name cannot be empty';
    Map<String, dynamic> result;
    try {
      result = await _conn(
        machineId,
      ).request('agent_update', payload: {'agentId': agentId, 'name': trimmed});
    } catch (error) {
      return 'Rename failed: $error';
    }
    final error = result['error'];
    if (error is String) return 'Rename failed: $error';
    _renameAgent(machine, agentId, trimmed);
    notifyListeners();
    return null;
  }

  /// Queued Stops on their way to the machine, by machine and agent — what a second press joins.
  final Map<(String, String), Future<String?>> _closePlanRequests = {};

  /// Whether a Stop after it finishes, or calling one off, is on its way for this agent.
  bool agentClosePlanPending(String machineId, String agentId) =>
      _closePlanRequests.containsKey((machineId, agentId));

  /// Whether this agent can be stopped once it finishes: its machine closes harnesses on request
  /// (`agent_close`), and it has a conversation to finish — a shell never reads as idle, so its
  /// Stop would wait forever.
  static bool canStopAfterTask(Agent agent) =>
      agent.closeSupported &&
      agent.createdAt != null &&
      agent.engine != 'terminal' &&
      !agent.isStopped;

  /// Stop after it finishes: the machine waits for the agent to be idle, then saves and stops it
  /// (`agent_close`, `after_task`) — what the desktop's close does with a session still working.
  /// Its conversation is kept, as Stop's is. Null once the machine has queued it, else the
  /// sentence to show.
  Future<String?> stopAfterTask(String machineId, String agentId) =>
      _requestClosePlan(machineId, agentId, 'after_task');

  /// Keep running: the queued Stop called off (`agent_close`, `cancel`).
  Future<String?> keepRunning(String machineId, String agentId) =>
      _requestClosePlan(machineId, agentId, 'cancel');

  Future<String?> _requestClosePlan(
    String machineId,
    String agentId,
    String mode,
  ) {
    final key = (machineId, agentId);
    if (_closePlanRequests[key] case final pending?) return pending;
    final request = _sendClosePlan(machineId, agentId, mode).whenComplete(() {
      _closePlanRequests.remove(key);
      if (!_disposed) notifyListeners();
    });
    _closePlanRequests[key] = request;
    notifyListeners();
    return request;
  }

  Future<Map<String, dynamic>> _askClose(
    String machineId,
    Agent agent,
    String mode,
  ) => _conn(machineId).request(
    'agent_close',
    payload: {
      'agentId': agent.id,
      'sessionId': agent.sessionId ?? '',
      'createdAt': agent.createdAt!.toUtc().toIso8601String(),
      'mode': mode,
    },
    timeout: const Duration(seconds: 15),
  );

  /// [SentMessages.screen].
  Future<AgentScreen?> _agentScreen(String machineId, String agentId) async {
    final agent = stateOf(machineId)?.agents
        .where((agent) => agent.id == agentId)
        .firstOrNull;
    if (agent == null || !canStopAfterTask(agent)) return null;
    final seen = await _askClose(machineId, agent, 'inspect');
    if (seen['inputUnderWay'] == true) return AgentScreen.busy;
    return switch (seen['activity']) {
      // Seen of Codex alone, at Stop. In another's prompt it may be someone else's text, and the message lost.
      'draft' when agent.engine == 'codex' => AgentScreen.draft,
      'idle' || 'draft' => AgentScreen.rests,
      'working' || 'needs_input' => AgentScreen.busy,
      _ => null,
    };
  }

  Future<String?> _sendClosePlan(
    String machineId,
    String agentId,
    String mode,
  ) async {
    final machine = machineStates[machineId];
    final agent = machine?.agents.where((a) => a.id == agentId).firstOrNull;
    if (machine == null || agent == null) {
      return 'This harness is no longer available.';
    }
    if (!canStopAfterTask(agent)) {
      return 'Update the Harness CLI on this machine to stop a harness once it finishes.';
    }
    final revision = _authRevision;
    final Map<String, dynamic> result;
    try {
      result = await _askClose(machineId, agent, mode);
    } on WsRequestFailure catch (failure) {
      if (failure.code == 'AGENT_CHANGED') {
        return 'The harness changed. Open its menu again.';
      }
      final detail = failure.detail;
      return detail != null && detail.isNotEmpty
          ? detail
          : mode == 'cancel'
          ? 'Could not keep it running: ${failure.code}'
          : 'Could not queue the stop: ${failure.code}';
    } catch (_) {
      // A lost reply is not a refusal: the machine may have queued it. Its frame says which once
      // the agents are read again, and the row follows that.
      unawaited(reloadMachineData(machineId));
      return mode == 'cancel'
          ? 'Could not confirm it keeps running. Check its menu again in a moment.'
          : 'Could not confirm the stop is queued. Check its menu again in a moment.';
    }
    final done = mode == 'cancel'
        ? result['cancelled'] == true
        : result['deferred'] == true || result['closed'] == true;
    if (!done) {
      final detail = result['detail'];
      return detail is String && detail.isNotEmpty
          ? detail
          : 'The machine did not confirm it. Check its menu again in a moment.';
    }
    // The machine's push says the same in a moment; the menu reads it now.
    if (!_disposed && _machineWorkCurrent(machine, revision)) {
      final index = machine.agents.indexWhere((a) => a.id == agentId);
      if (index != -1 && result['closed'] != true) {
        machine.agents = [...machine.agents]
          ..[index] = mode == 'cancel'
              ? machine.agents[index].copyWith(clearClosePlan: true)
              : machine.agents[index].copyWith(closePlanState: 'waiting');
        notifyListeners();
      }
    }
    return null;
  }

  /// Tells the machine that owns an agent it was just opened here, so it can stamp
  /// `lastOpenedAt` and every app — this phone, each desktop — sorts by the same
  /// last use. Fire and forget: a daemon too old to keep the stamp answers
  /// `MISSING_UPDATE`, and nothing here depends on the answer.
  ///
  /// Coalesced per agent: opening the same one again within [_touchEvery] says
  /// nothing new.
  void touchAgent(String machineId, String agentId) {
    final machine = machineStates[machineId];
    if (machine == null || machine.needsLink) return;
    final key = '$machineId/$agentId';
    final now = DateTime.now();
    final last = _touchedAt[key];
    // A Stop queued for after it finishes is called off by opening the agent again (CLI
    // agents/update.ts), so that open is never coalesced away — the desktop's rule.
    final queuedStop = machine.agents.any(
      (agent) => agent.id == agentId && agent.closePlanState != null,
    );
    if (!queuedStop && last != null && now.difference(last) < _touchEvery) {
      return;
    }
    _touchedAt[key] = now;
    final revision = _authRevision;
    unawaited(() async {
      try {
        // ⚠️ **After the agent's own terminal, never ahead of it (owner, 2026-10-01).** The machine
        // takes a connection's frames one at a time (`enqueueDown` in the CLI's backendSocket.ts),
        // and this one costs it a whole agent frame (`toProject`, git context and all). At launch
        // it is queued before the socket is up and flushed first, so the `terminal_open` behind it
        // waited for that. A recency stamp can wait a second; the screen cannot.
        await _yieldToTerminalOpen(_conn(machineId), machineId, agentId);
        if (_disposed ||
            !_authWorkCurrent(revision) ||
            machineStates[machineId]?.needsLink != false) {
          return;
        }
        await _conn(machineId).request(
          'agent_update',
          payload: {'agentId': agentId, 'opened': true},
        );
      } catch (_) {
        // Recency is a nicety: a machine that cannot hear it keeps its order.
      }
    }());
  }

  static const _touchEvery = Duration(seconds: 3);
  final _touchedAt = <String, DateTime>{};

  /// The longest [touchAgent] holds its stamp for the socket, and then for the terminal.
  static const _touchYield = Duration(seconds: 3);

  /// Until [agentId]'s terminal on [machineId] is live — see [touchAgent]. The socket first: a frame
  /// asked for before it is up is queued, and that queue goes out ahead of the terminal's open
  /// (`WsConn._flushQueue` runs before the open's wait for readiness ends).
  Future<void> _yieldToTerminalOpen(
    WsConn connection,
    String machineId,
    String agentId,
  ) async {
    // Read as the app shows it too: a machine already `connected` here has nothing to wait for.
    if (!connection.isReady &&
        machineStates[machineId]?.connectionStatus !=
            ConnectionStatus.connected) {
      try {
        await connection.waitUntilReady(timeout: _touchYield);
      } catch (_) {
        // Not up in time, or closed: the stamp goes the way it always did.
      }
    }
    if (_disposed) return;
    TerminalSession? terminal;
    for (final pane in allPanes) {
      if (pane.machineId == machineId && pane.agentId == agentId) {
        terminal = pane.session;
        if (terminal != null) break;
      }
    }
    if (terminal == null) return;
    await _untilTerminalLive(terminal, _touchYield);
  }

  /// Deletes an agent via `agent_delete`. Returns null on success, or an error message to show
  /// inline in the caller's dialog.
  ///
  /// A refusal the machine says is worth asking again (`retryable`: `IDENTITY_UNAVAILABLE`, its
  /// conversation file changing under the lookup) is asked again after [stopRetryDelays], before it
  /// is shown. On 2026-10-19, 3 of the phone's 4 stops were refused as `other`, the kind this code
  /// falls under. Any other refusal is shown at once — `STOP_UNCONFIRMED` asks for a look at the
  /// harness first, not another stop.
  Future<String?> deleteAgent(String machineId, String agentId) async {
    final machine = machineStates[machineId];
    if (machine == null) return 'Machine not found';
    Map<String, dynamic> result;
    for (var attempt = 0; ; attempt++) {
      try {
        result = await _conn(machineId)
            .request('agent_delete', payload: {'agentId': agentId});
      } catch (error) {
        return 'Delete failed: $error';
      }
      if (result['error'] is! String ||
          result['retryable'] != true ||
          attempt >= stopRetryDelays.length) {
        break;
      }
      await Future<void>.delayed(stopRetryDelays[attempt]);
      if (_disposed || machineStates[machineId] == null) {
        return 'Machine not found';
      }
    }
    final error = result['error'];
    if (error is String) return 'Delete failed: $error';
    await _removeAgent(machine, agentId);
    // Gone from the machine, so gone from the desk: a tab left holding it would
    // keep a pane no computer can ever attach. See [PhoneDesk.drop].
    _desk.drop((machineId: machineId, agentId: agentId));
    notifyListeners();
    return null;
  }

  /// How long [deleteAgent] waits before asking again after a refusal the machine marks `retryable`,
  /// one entry per retry.
  @visibleForTesting
  List<Duration> stopRetryDelays = const [
    Duration(seconds: 1),
    Duration(seconds: 2),
  ];

  /// Deletes on their way, by machine and agent — what a second press joins rather than reviewing
  /// the same harness twice.
  final Map<(String, String), Future<PurgeOutcome>> _agentPurges = {};

  /// Whether a Delete of this agent is on its way: the menu's row says so, as Restart does.
  bool agentPurging(String machineId, String agentId) =>
      _agentPurges.containsKey((machineId, agentId));

  /// Delete Harness — the desktop's `purgeAgent`. Unlike Stop ([deleteAgent]), which keeps the
  /// conversation to reopen, this stops a running harness and deletes its saved conversation for
  /// good, so it can never be opened again. Project files and worktrees are kept.
  ///
  /// The machine's reviewed deletion (`agent_purge`): `inspect` first, then `delete` under that
  /// review's id, both naming the harness exactly — id, conversation and when it was registered —
  /// so a delete meant for one that has since been replaced under the same id is refused rather
  /// than taking the replacement. [PurgeOutcome.error] is the sentence to show when it failed;
  /// after a confirmed delete, [PurgeOutcome.kept] says what the machine could not prove safe to
  /// erase and kept (its `kept[].reason`), at most three.
  ///
  /// ⚠️ **A lost reply is not a failed delete.** The second step may have run; the answer says to
  /// check rather than inviting another press that would only find nothing to delete.
  Future<PurgeOutcome> purgeAgent(String machineId, String agentId) {
    final key = (machineId, agentId);
    if (_agentPurges[key] case final pending?) return pending;
    final request = _purgeAgent(machineId, agentId).whenComplete(() {
      _agentPurges.remove(key);
      if (!_disposed) notifyListeners();
    });
    _agentPurges[key] = request;
    notifyListeners();
    return request;
  }

  /// Why Delete Harness refuses [agent] before asking its machine anything, or null. A running
  /// terminal keeps no conversation, so Stop is all there is to do; a stopped one is deleted as any
  /// stopped harness is, so it leaves the list.
  static String? purgeRefusal(Agent agent) =>
      agent.engine == 'terminal' && !agent.isStopped
      ? 'A terminal keeps no conversation. Stop it instead.'
      : null;

  Future<PurgeOutcome> _purgeAgent(String machineId, String agentId) async {
    PurgeOutcome failed(String error) => (error: error, kept: const []);
    final machine = machineStates[machineId];
    final agent = machine?.agents
        .where((agent) => agent.id == agentId)
        .firstOrNull;
    final createdAt = agent?.createdAt;
    if (machine == null || agent == null || createdAt == null) {
      return failed('This harness is no longer listed. Refresh and try again.');
    }
    if (purgeRefusal(agent) case final refusal?) return failed(refusal);
    final revision = _authRevision;
    final sessionId = agent.sessionId;
    final target = {
      'agentId': agentId,
      'sessionId': sessionId == null || sessionId.isEmpty ? null : sessionId,
      'createdAt': createdAt.millisecondsSinceEpoch,
    };
    String refused(Object? code, Object? detail) =>
        'Delete failed: ${detail is String && detail.isNotEmpty ? detail : code}';
    const unconfirmed =
        'Could not confirm the deletion. Refresh harnesses to check.';
    var deleting = false;
    Object? kept;
    try {
      final review = await _conn(machineId).request(
        'agent_purge',
        payload: {...target, 'mode': 'inspect'},
        timeout: const Duration(seconds: 30),
      );
      if (review['error'] != null) {
        return failed(refused(review['error'], review['detail']));
      }
      final reviewId = review['reviewId'];
      if (reviewId is! String) {
        return failed('Could not review this harness for deletion.');
      }
      if (!_machineWorkCurrent(machine, revision)) {
        return failed('The machine changed before the delete. Try again.');
      }
      deleting = true;
      final result = await _conn(machineId).request(
        'agent_purge',
        payload: {...target, 'mode': 'delete', 'reviewId': reviewId},
        timeout: const Duration(seconds: 60),
      );
      if (result['error'] != null) {
        return failed(refused(result['error'], result['detail']));
      }
      if (result['deleted'] != true) return failed(unconfirmed);
      kept = result['kept'];
    } on WsRequestFailure catch (failure) {
      return failed(refused(failure.code, failure.detail));
    } on WsRequestTimeout {
      return failed(
        deleting
            ? unconfirmed
            : 'Could not review this harness for deletion. Try again.',
      );
    } catch (_) {
      return failed(
        deleting ? unconfirmed : 'Could not delete the harness. Try again.',
      );
    }
    final outcome = (error: null, kept: _keptReasons(kept));
    if (_disposed || !_machineWorkCurrent(machine, revision)) return outcome;
    await _removeAgent(machine, agentId);
    // Gone from the machine, so gone from the desk — as Stop does ([deleteAgent]).
    _desk.drop((machineId: machineId, agentId: agentId));
    notifyListeners();
    return outcome;
  }

  /// What [agentIds] on [machineId] started and is still live, asked before a close that stops
  /// them. With [away] the computer also asks each other computer it names; without, they come
  /// back uncounted, so the warning opens at once. Every ask comes before [agentIds] close, so
  /// both name them as `closing` too.
  ///
  /// Null only for a computer whose CLI is too old for the ask (`UNKNOWN_ACTION`): it has no keep
  /// either, so its close goes as before. Null too for a guest, whose ask the core's guest policy
  /// refuses with exactly `GUEST_NOT_ALLOWED`: a guest may close only a harness it started, which
  /// runs as the guest's own user with no Harness token and so starts no harnesses. Any other
  /// failure is [ChildrenAnswer.unchecked]: children never close without a warning.
  Future<ChildrenAnswer?> childrenOf(
    String machineId,
    List<String> agentIds, {
    bool away = false,
  }) async {
    try {
      final reply = await _conn(machineId).request(
        'agent_messages',
        payload: {
          'action': 'children',
          'agentIds': agentIds,
          'closing': agentIds,
          if (away) 'away': true,
        },
        timeout: _closeChildrenWait,
      );
      if (ChildrenAnswer.fromJson(reply) case final answer?) return answer;
      _closeChildrenAskFailed(null);
    } catch (error) {
      if (_closeChildrenAskFailed(error) case 'old' || 'guest') return null;
    }
    return const ChildrenAnswer.unchecked();
  }

  /// Only: keeps what [agentIds] on [machineId] started as the person's when they stop, there and
  /// on each other computer with some. [keep] false is Close all's, sent first: it drops any keep an
  /// earlier Only left.
  Future<KeepOutcome> keepChildren(
    String machineId,
    List<String> agentIds, {
    bool keep = true,
  }) async {
    try {
      final reply = await _conn(machineId).request(
        'agent_messages',
        payload: {
          'action': 'keep_children',
          'agentIds': agentIds,
          if (!keep) 'keep': false,
        },
        timeout: _closeChildrenWait,
      );
      final notKept = reply['notKept'];
      if (notKept is List) {
        final read = notKept.map(ChildrenComputer.fromJson).toList();
        if (!read.contains(null)) {
          return (
            error: null,
            notKept: [for (final computer in read) computer!.name],
          );
        }
      }
      _closeChildrenAskFailed(null);
    } catch (error) {
      _closeChildrenAskFailed(error);
    }
    return (
      error: 'Could not keep its harnesses. Nothing was closed.',
      notKept: const <String>[],
    );
  }

  /// The computer answers within 12 s, having asked the others; past this the phone stops waiting.
  static const _closeChildrenWait = Duration(seconds: 15);

  /// Computers that couldn't say whose the rows are on their line, or didn't in time ([deliveredWait]): asked no more
  /// until a new line, or until they are on again after they were off.
  final Set<String> _whoseUnsaid = {};

  /// Those that can't at all (older, not the owner's): no row waits for them on a new line either, until they have
  /// answered one.
  final Set<String> _whoseCant = {};

  /// Whether [machineId] can be asked whose the rows are now: in reach, and unless it couldn't say on this line.
  bool _canAskWhose(String machineId) =>
      !_whoseUnsaid.contains(machineId) && _inReach(machineId);

  /// Whether [machineId] is on, its line proved and open: one that the app closes itself fails what was asked on it
  /// before it says that it ended (`WsConn.close`).
  bool _inReach(String machineId) =>
      lineProved(machineId) &&
      _connectionReady(machineId) &&
      machineStates[machineId]!.nodeOnline != false;

  /// Which of [ids], heads in the rows of [agentId]'s chat, name messages Harness typed into it from a teammate, as its
  /// computer [machineId] knows them (#6168): at most [deliveredIds] distinct ids an ask. A computer that can't say
  /// (older, not the owner's, not answering) knows nothing: every row stays the person's, as before.
  Future<DeliveredAnswer> deliveredIn(
    String machineId,
    String agentId,
    Iterable<String> ids,
  ) async {
    final asked = ids.toSet().take(deliveredIds).toList();
    if (asked.isEmpty) return const DeliveredAnswer();
    final work = machineStates[machineId]?._work;
    try {
      final reply = await _conn(machineId).request(
        'agent_messages',
        payload: {'action': 'delivered', 'agentId': agentId, 'ids': asked},
        timeout: deliveredWait,
      );
      final answer = DeliveredAnswer.fromJson(reply);
      _whoseCant.remove(machineId);
      return answer;
    } catch (error) {
      final kind = switch (error) {
        WsRequestFailure(code: 'UNKNOWN_ACTION') => 'old',
        WsRequestFailure(code: 'OWNER_REQUIRED' || 'GUEST_NOT_ALLOWED') =>
          'not owner',
        // The line went under it, or the computer; or the app was put away, and the clock went on without the line.
        _
            when !_inReach(machineId) ||
                !identical(work, machineStates[machineId]?._work) =>
          'line lost',
        WsRequestTimeout() => 'timeout',
        _ => 'error',
      };
      appLog.warn('messages', 'delivered ask: $kind');
      if (kind == 'line lost') {
        return const DeliveredAnswer(answered: false, lost: true);
      }
      // Its rows stand as the person's from their first frame for as long as this line is up, and none moves.
      if (kind != 'error') _whoseUnsaid.add(machineId);
      // An older computer's no, or one not the owner's, is its answer; anything else is none, to be asked again.
      final answered = kind == 'old' || kind == 'not owner';
      if (answered) _whoseCant.add(machineId);
      return DeliveredAnswer(answered: answered);
    }
  }

  /// Logs why a close's ask about its children failed, by kind only (no names, no ids), and gives
  /// the kind. [error] null is an answer that could not be read.
  String _closeChildrenAskFailed(Object? error) {
    final kind = switch (error) {
      WsRequestFailure(code: 'UNKNOWN_ACTION') => 'old',
      WsRequestFailure(code: 'GUEST_NOT_ALLOWED') => 'guest',
      WsRequestFailure(code: 'MESSAGES_UNAVAILABLE') => 'unavailable',
      WsRequestTimeout() => 'timeout',
      _ => 'error',
    };
    appLog.warn('close', 'children ask: $kind');
    return kind;
  }

  /// Takes a harness off this phone's lists while its computer does not answer, so `agent_delete`
  /// cannot reach it: nothing is stopped there. Its desk tab keeps it, and the computer's own list
  /// brings it back as soon as it answers again (`_replaceAgents`) if it is still there.
  Future<void> forgetUnreachableAgent(String machineId, String agentId) async {
    final machine = machineStates[machineId];
    if (machine == null) return;
    await _removeAgent(machine, agentId);
    notifyListeners();
  }

  /// Bring a stopped agent back, so something can be opened on it.
  ///
  /// The desktop's `resumeAgent`: a thin guard over [restartAgent], which is the
  /// same `agent_restart` RPC. Split out because the two have different
  /// preconditions — restart is "this agent is misbehaving, relaunch it", resume
  /// is "this agent is not running, it should be".
  ///
  /// An agent that already has a terminal succeeds without touching the machine:
  /// the caller's job is "make it openable", and it is.
  ///
  /// ⚠️ **`agent_resume`, never `agent_restart`.** The daemon routes the two to different services
  /// (`backendSocket.ts`): restart swaps the process inside a LIVE pane and refuses an agent with
  /// none (`NO_ACTIVE_PROCESS`, `RESTART_UNSUPPORTED_BACKEND`) — which is every stopped agent — while
  /// resume builds a pane and reopens the saved conversation by its session id. This used to send
  /// restart, so tapping a Stopped row could only ever fail.
  Future<RestartAgentResult> resumeAgent(String machineId, String agentId) {
    final machine = stateOf(machineId);
    final agent = machine?.agents
        .where((agent) => agent.id == agentId)
        .firstOrNull;
    if (agent?.terminalAvailable == true) {
      return Future.value(const RestartAgentResult());
    }
    if (machine == null || agent == null || !agent.isStopped) {
      return Future.value(
        const RestartAgentResult(
          error: 'That harness is no longer available. Search again.',
        ),
      );
    }
    // Refused here rather than round-tripped: the machine can only say RESUME_UNAVAILABLE.
    if (!agent.canPauseAndResume) {
      return Future.value(
        const RestartAgentResult(
          error: 'This harness has no supported saved conversation to resume.',
        ),
      );
    }
    return _resumeWithReceipt(machine, agent);
  }

  /// Resumes whose outcome the machine has not confirmed yet, by agent → the receipt id they were
  /// sent with.
  ///
  /// ⚠️ **A lost reply is not a failed resume.** The daemon may be starting the conversation right
  /// now, and a second `agent_resume` would start it twice. So the next tap on the same agent asks
  /// `agent_create_status` about the SAME id instead, exactly as the desktop's restart attempt does;
  /// only a confirmed outcome — started, refused, gone — clears the entry.
  final Map<(String, String), String> _agentResumes = {};

  Future<RestartAgentResult> _resumeWithReceipt(
    MachineState machine,
    Agent stopped,
  ) async {
    final key = (machine.machine.machineId, stopped.id), asked = syncClock();
    final checking = _agentResumes[key];
    final receipt = checking ?? _newReceiptId();
    _agentResumes[key] = receipt;
    // Counted from the resume being sent — the desktop's rule — not from a status check on one.
    final measured = _turnActivityKey(machine.machine.machineId, stopped.id);
    if (checking == null) productResumes.sent(measured);
    RestartAgentResult settle(String error, {bool refused = true}) {
      _agentResumes.remove(key);
      if (refused) productResumes.refused(measured);
      return RestartAgentResult(error: error);
    }

    const unconfirmed = RestartAgentResult(
      error: 'The machine has not confirmed the resume yet. Tap the harness again to check.',
    );
    Future<Map<String, dynamic>> resume() => _conn(machine.machine.machineId)
        .request(
          'agent_resume',
          payload: {'creationId': receipt, 'agentId': stopped.id},
        );
    // Whether the request whose answer is being read is `agent_resume` itself —
    // its refusals are final — rather than a status check.
    var resuming = checking == null;
    Map<String, dynamic> result;
    try {
      result = resuming
          ? await resume()
          : await _conn(
              machine.machine.machineId,
            ).request('agent_create_status', payload: {'creationId': receipt});
      // ⚠️ **`missing` is the machine never having heard of it — the desktop's
      // rule.** The first send can fail before it leaves the phone (a socket
      // mid-redial is the usual way), and then every check after it answers
      // `missing`, for ever: the agent could not be resumed from this phone
      // again until the app restarted. So the SAME intent is sent again. The
      // daemon reserves a receipt before it launches anything, so a delayed
      // original and this replay cannot both open a terminal.
      if (!resuming &&
          result['creationId'] == receipt &&
          result['state'] == 'missing') {
        resuming = true;
        result = await resume();
      }
    } on WsRequestFailure catch (failure) {
      // A refusal to a resume happened before anything launched; anything else — a timeout,
      // INTERNAL, a status check the machine cannot answer — leaves the outcome unknown.
      if (!resuming || failure.code == 'INTERNAL') return unconfirmed;
      return settle(_resumeFailure(failure.code, failure.detail));
    } catch (_) {
      return unconfirmed;
    }
    if (result['creationId'] != receipt) return unconfirmed;
    switch (result['state']) {
      case 'created':
        break;
      case 'pending':
        return const RestartAgentResult(
          error: 'The machine is still resuming this harness. Tap it again in a moment.',
        );
      case 'unavailable':
        // Gone rather than refused: the desktop leaves its resume open for this one too.
        return settle(
          'That harness is no longer available. Search again.',
          refused: false,
        );
      case 'failed':
        final failure = result['failure'];
        if (failure is! Map || failure['code'] is! String) return unconfirmed;
        return settle(
          _resumeFailure(failure['code'] as String, failure['detail']),
        );
      default:
        return unconfirmed;
    }
    final raw = result['agent'];
    if (raw is! Map || raw['id'] != stopped.id) return unconfirmed;
    final Map<String, dynamic> json;
    final Agent resumed;
    try {
      json = Map<String, dynamic>.from(raw);
      resumed = Agent.fromJson(json);
    } catch (_) {
      return unconfirmed;
    }
    // The desktop's bar for "resumed": the conversation promised ([Agent.resumedAsPromised]),
    // started — not one still starting or already failed.
    final promised = stopped.resumedAsPromised(
      resumed,
      reportedResumed: result['resumed'] != false,
    );
    if (!promised || resumed.launchState != 'ready') {
      return unconfirmed;
    }
    _agentResumes.remove(key);
    // A paused harness came back from this phone: a first-egg habit.
    daemonHabits.resumed();
    if (_disposed || machineStates[machine.machine.machineId] != machine) {
      return const RestartAgentResult();
    }
    _upsertAgent(machine, resumed, json: json);
    sentMessages.engineGone(
      machine.machine.machineId,
      resumed.id,
      asked: asked,
    );
    notifyListeners();
    return const RestartAgentResult();
  }

  /// The desktop's `_restartFailure` wording for a resume the machine refused.
  String _resumeFailure(String code, Object? detail) =>
      code == 'PTY_HOST_UNAVAILABLE'
      ? 'Harness could not open a terminal on this machine. Run harness start on it, then try again.'
      : detail is String && detail.isNotEmpty
      ? detail
      : switch (code) {
          'ENGINE_LAUNCH_REFUSED' =>
            'This engine cannot start on this machine. Nothing was started.',
          'UNSUPPORTED_ON_REMOTE' || 'UNSUPPORTED' =>
            'Update the harness CLI on this machine to open saved harnesses.',
          'AGENT_BUSY' => 'Another operation is changing this harness. Wait for it to finish, then retry.',
          _ => 'Could not open this harness: $code',
        };

  /// Restarts on their way, by machine and agent ([restartAgent]) — the Restart row of the
  /// terminal's menu says so while one runs ([agentRestarting]).
  ///
  /// ⚠️ **A second `agent_restart` is a second restart, not a duplicate.** The machine works
  /// through what one connection sends in order, so a press that came while the first restart
  /// ran — the menu opened again because nothing seemed to happen — waited behind it and then
  /// replaced the engine that had only just come back, cutting it off as it started. So a restart
  /// of an agent that already has one on its way joins that one and sends nothing; Connectors'
  /// restart button guards itself the same way (`_restarting` in `connectors_page.dart`), and
  /// joins here too.
  final Map<(String, String), Future<RestartAgentResult>> _agentRestarts = {};

  /// Whether a restart of this agent is on its way — see [_agentRestarts].
  bool agentRestarting(String machineId, String agentId) =>
      _agentRestarts.containsKey((machineId, agentId));

  /// How long a restart's reply is waited for: longer than the machine can take to answer one.
  ///
  /// ⚠️ **Not the 20s every other request waits.** The machine answers once the new engine is up,
  /// and getting there can take more than that: up to 5s asking the shell whether the engine is
  /// still installed, up to 3s for the old process to go, up to 8s for the new one to show — and,
  /// when the resumed one never shows, another 8s for a fresh one (`cli/src/core/agents/restart.ts`,
  /// `swap.ts`). At 20s the phone gave up on a restart still running, said it had failed, and
  /// offered Restart again — which would have restarted it a second time.
  static const _restartReplyWait = Duration(seconds: 45);

  /// What the phone says when it cannot know how a restart ended: the desktop's sentence for the
  /// same case (`restart_agent_action.dart`), word for word.
  ///
  /// ⚠️ **Not knowing is not failing.** A reply that did not come in time, a socket that dropped
  /// under the request, a machine that lost track of its own answer — in all of these the restart
  /// may have happened, or may be happening still. "Restart failed" sent people to press Restart
  /// again; this sends them to the terminal first, which shows what really happened.
  static const _restartUnconfirmed =
      'Could not confirm the restart. Check the terminal before restarting again.';

  /// Restarts an agent via `agent_restart` — exits its current engine process and relaunches it
  /// daemon-side, resuming its session where possible.
  ///
  /// The reply carries the same fresh `Agent` shape `agent_synced` pushes once the new process is
  /// confirmed, so this upserts from the reply directly — idempotent on `agent.id`, same as
  /// [createAgent], and safe even if the CLI's own `agent_synced` push for the restart arrives
  /// separately (fire-and-forget on the CLI side, unordered relative to this reply).
  ///
  /// A restart of an agent that already has one on its way returns that one's future and sends
  /// nothing — see [_agentRestarts]. Listeners hear when one starts and when it ends.
  ///
  /// [RestartAgentResult.error] is a sentence to show as it is: why the machine refused, in the
  /// desktop's words ([_restartRefused]), or [_restartUnconfirmed] when the outcome is not known.
  Future<RestartAgentResult> restartAgent(String machineId, String agentId) {
    final key = (machineId, agentId);
    final inFlight = _agentRestarts[key];
    if (inFlight != null) return inFlight;
    // Answered before anything is held, so a machine that is not there never reads as restarting.
    if (machineStates[machineId] == null) {
      return Future.value(const RestartAgentResult(error: 'Machine not found'));
    }
    late final Future<RestartAgentResult> run;
    run = _performRestartAgent(machineId, agentId).whenComplete(() {
      if (identical(_agentRestarts[key], run)) _agentRestarts.remove(key);
      if (!_disposed) notifyListeners();
    });
    _agentRestarts[key] = run;
    notifyListeners();
    return run;
  }

  Future<RestartAgentResult> _performRestartAgent(
    String machineId,
    String agentId,
  ) async {
    final machine = machineStates[machineId];
    if (machine == null) {
      return const RestartAgentResult(error: 'Machine not found');
    }
    final asked = syncClock();
    Map<String, dynamic> result;
    try {
      result = await _conn(machineId).request(
        'agent_restart',
        payload: {'agentId': agentId},
        timeout: _restartReplyWait,
      );
    } on WsRequestFailure catch (failure) {
      // How a refusal really arrives: the socket throws it rather than handing back the map.
      return _restartRefused(failure.code, failure.detail);
    } catch (_) {
      // A timeout, a socket that dropped or could not send: no answer, so no outcome to report.
      return const RestartAgentResult(error: _restartUnconfirmed);
    }
    final error = result['error'];
    if (error is String) return _restartRefused(error, result['detail']);
    final raw = result['agent'];
    // Not after the app let go of its state: with [_restartReplyWait] a reply can land long after
    // the tap, and a disposed notifier cannot notify.
    if (raw is Map && !_disposed) {
      try {
        final json = Map<String, dynamic>.from(raw);
        _upsertAgent(machine, Agent.fromJson(json), json: json);
        notifyListeners();
      } catch (_) {
        // Malformed reply agent — harmless, the CLI's own agent_synced push still lands.
      }
    }
    sentMessages.engineGone(machineId, agentId, asked: asked);
    // Absent (older daemon build) reads as true — assume resumed rather than warn about a fresh
    // session that may not have happened, since this field is purely additive UI polish.
    final resumed = result['resumed'];
    return RestartAgentResult(resumed: resumed is bool ? resumed : true);
  }

  /// A restart the machine answered with an error code, as the desktop reads one
  /// (`AppNotifier._runAgentRestart` there).
  ///
  /// ⚠️ **Three of the codes are not refusals.** `RESTART_FAILED` can follow a relaunch that did
  /// happen but was not seen in time — the machine itself files it as "unconfirmed" when it keeps a
  /// receipt (`cli/src/core/agents/launches.ts`) — and `INTERNAL` and `CREATION_STORAGE_FAILED`
  /// say nothing about the pane at all. Telling those as a failure would invite the second restart
  /// the terminal may not need; the desktop calls them unconfirmed, and so does this.
  RestartAgentResult _restartRefused(String code, Object? detail) =>
      const {
        'INTERNAL',
        'CREATION_STORAGE_FAILED',
        'RESTART_FAILED',
      }.contains(code)
      ? const RestartAgentResult(error: _restartUnconfirmed)
      : RestartAgentResult(error: _restartFailure(code, detail));

  /// The desktop's `_restartFailure` wording for a restart the machine refused: the machine's own
  /// [detail] when it sends one — already a sentence (`That harness has already exited.`) — or a
  /// sentence for the code.
  ///
  /// Not [_resumeFailure], which words the same codes for opening saved work.
  String _restartFailure(String code, Object? detail) =>
      detail is String && detail.isNotEmpty
      ? detail
      : switch (code) {
          'UNSUPPORTED_ON_REMOTE' || 'UNSUPPORTED' =>
            'Update the harness CLI on this machine to restart a harness.',
          'AGENT_BUSY' => 'Another operation is changing this harness. Wait for it to finish, then retry.',
          'RESUME_UNAVAILABLE' => 'The saved conversation is unavailable. The harness can still be started fresh.',
          'RESUME_SESSION_MISMATCH' => 'The harness came back on a different conversation. The saved one is still kept.',
          'RESUME_FAILED' => 'The harness did not come back. Its output and conversation are kept.',
          _ => 'Restart failed: $code',
        };

  /// Fork's attempts, by machine and source agent — see [AgentForkAttempt] for why one outlives
  /// its form.
  final Map<(String, String), AgentForkAttempt> _agentForks = {};

  /// Whether a fork of this agent is on its way: the terminal menu's Fork row says so, as Restart
  /// does.
  bool agentForking(String machineId, String agentId) =>
      forkPending(machineId, agentId) != null;

  /// The fork of this agent on its way, if one is — what the terminal page waits on once the
  /// form closed before it landed.
  Future<ForkAgentResult>? forkPending(String machineId, String agentId) =>
      _agentForks[(machineId, agentId)]?.pending;

  /// Whether the attempt's source is still the agent its machine lists — the same connection, the
  /// same id and the same conversation.
  bool _forkSourceCurrent(AgentForkAttempt attempt) {
    final machine = attempt._machine;
    final source = attempt.source;
    if (machine == null ||
        source == null ||
        !_machineWorkCurrent(machine, attempt._authRevision)) {
      return false;
    }
    final current = machine.agents
        .where((agent) => agent.id == source.id)
        .firstOrNull;
    return current != null && current.sessionId == source.sessionId;
  }

  /// The Fork form's attempt for [agentId]: the one already held while its source is unchanged or
  /// its outcome is still to be checked, else a new one starting from [name] and [prompt].
  AgentForkAttempt forkAttempt(
    String machineId,
    String agentId, {
    String name = '',
    String prompt = '',
  }) {
    final existing = _agentForks[(machineId, agentId)];
    if (existing != null &&
        (_forkSourceCurrent(existing) ||
            (existing.locked &&
                existing._machine != null &&
                _machineWorkCurrent(
                  existing._machine,
                  existing._authRevision,
                )))) {
      return existing;
    }
    final machine = machineStates[machineId];
    final source = machine?.agents
        .where((agent) => agent.id == agentId)
        .firstOrNull;
    return _agentForks[(machineId, agentId)] = AgentForkAttempt._(
      machine,
      source,
      _authRevision,
      name: name,
      prompt: prompt,
    );
  }

  /// Lets an unconfirmed fork go — only the form's explicit Start another fork does this, and
  /// never while it is on its way. False when [attempt] is not the one held.
  bool discardForkAttempt(
    String machineId,
    String agentId,
    AgentForkAttempt attempt,
  ) {
    if (attempt.busy ||
        !identical(_agentForks[(machineId, agentId)], attempt)) {
      return false;
    }
    _agentForks.remove((machineId, agentId));
    return true;
  }

  /// Fork: a NEW harness that starts with everything [agentId]'s conversation has, in the same
  /// project folder — the desktop's `forkAgent`. The source is not touched, not even paused, which
  /// is why it has to be idle (`cli/src/core/agents/fork.ts`).
  ///
  /// One fork per agent at a time: asking again while one is on its way joins it, and once its
  /// outcome is unknown the same attempt checks it (`agent_create_status`) rather than sending a
  /// second `agent_fork`.
  Future<ForkAgentResult> forkAgent(
    String machineId,
    String agentId, {
    AgentForkAttempt? attempt,
  }) {
    final operation = attempt ?? forkAttempt(machineId, agentId);
    if (operation.result case final result?
        when result.error == null && result.agentId != null) {
      return Future.value(result);
    }
    if (operation.pending case final pending?) return pending;
    late final Future<ForkAgentResult> request;
    request = _runAgentFork(machineId, agentId, operation)
        .then((result) {
          operation.result = result;
          return result;
        })
        .whenComplete(() {
          if (identical(operation._inFlight, request)) {
            operation._inFlight = null;
          }
          if (!_disposed && _authWorkCurrent(operation._authRevision)) {
            notifyListeners();
          }
        });
    operation._inFlight = request;
    notifyListeners();
    return request;
  }

  /// The steps of [forkAgent], in the desktop's order and words.
  Future<ForkAgentResult> _runAgentFork(
    String machineId,
    String agentId,
    AgentForkAttempt attempt,
  ) async {
    final machine = attempt._machine;
    if (machine == null) {
      return const ForkAgentResult(error: 'Machine not found');
    }
    if (machine.machine.machineId != machineId ||
        attempt.source?.id != agentId) {
      return const ForkAgentResult(
        error: 'The source harness is no longer available.',
      );
    }
    if (!_machineWorkCurrent(machine, attempt._authRevision)) {
      return const ForkAgentResult(
        error: 'This fork is no longer active. Reopen Fork Harness.',
      );
    }
    if (!attempt.awaitingConfirmation) {
      if (!_forkSourceCurrent(attempt)) {
        return const ForkAgentResult(
          error: 'The source harness changed. Close this prompt and reopen Fork Harness.',
        );
      }
      if (attempt.source?.canFork != true) {
        return const ForkAgentResult(
          error: 'This harness does not support forking.',
        );
      }
      if (agentIsProcessing(machineId, agentId)) {
        return const ForkAgentResult(
          error: 'This harness is working. Wait for its turn to finish, then fork.',
        );
      }
      if (attempt.name.characters.length > 80) {
        return const ForkAgentResult(
          error: 'Use at most 80 characters for the name.',
        );
      }
      if (attempt.prompt.length > 2000) {
        return const ForkAgentResult(
          error: 'Use at most 2000 characters for the first task.',
        );
      }
      attempt._id = _newReceiptId();
    }
    final checking = attempt.awaitingConfirmation;
    attempt._awaitingConfirmation = true;
    const unknown = ForkAgentResult(
      error: 'The fork is not confirmed yet. Check status, or look for it in Find before starting another.',
    );
    Map<String, dynamic> result;
    try {
      result = await _conn(machineId).request(
        checking ? 'agent_create_status' : 'agent_fork',
        payload: {
          'creationId': attempt._id,
          if (!checking) ...{
            'agentId': agentId,
            if (attempt.name.trim().isNotEmpty) 'name': attempt.name.trim(),
            if (attempt.prompt.trim().isNotEmpty) 'prompt': attempt.prompt,
          },
        },
        timeout: checking
            ? const Duration(seconds: 10)
            : const Duration(seconds: 20),
      );
    } on WsRequestFailure catch (failure) {
      // Refusals before anything started are safe to correct. These cannot prove nothing did, and
      // no answer to a status check can.
      if (checking ||
          const {
            'INTERNAL',
            'CREATION_STORAGE_FAILED',
            'SPAWN_FAILED',
            'REGISTRATION_FAILED',
          }.contains(failure.code)) {
        return unknown;
      }
      attempt._awaitingConfirmation = false;
      return ForkAgentResult(error: _forkFailure(failure.code, failure.detail));
    } catch (_) {
      // Disconnects, timeouts and malformed replies: not evidence that the machine did nothing.
      return unknown;
    }
    if (_disposed || !_machineWorkCurrent(machine, attempt._authRevision)) {
      return const ForkAgentResult(
        error: 'The machine changed while forking. Check its harnesses after reconnecting.',
      );
    }
    if ((checking ||
            result.containsKey('creationId') ||
            result.containsKey('state')) &&
        result['creationId'] != attempt._id) {
      return unknown;
    }
    switch (result['state']) {
      case 'pending':
        return const ForkAgentResult(
          error: 'The machine is still starting the fork. Check again in a moment.',
        );
      case 'missing':
      case 'unconfirmed':
        return unknown;
      case 'unavailable':
        attempt._awaitingConfirmation = false;
        return const ForkAgentResult(
          error: 'The fork was created but is no longer available. You can start another.',
        );
      case 'failed':
        final failure = result['failure'];
        if (failure is! Map || failure['code'] is! String) return unknown;
        attempt._awaitingConfirmation = false;
        return ForkAgentResult(
          error: _forkFailure(failure['code'] as String, failure['detail']),
        );
      case 'created':
      case null: // A first answer from a machine predating receipts.
        break;
      default:
        return unknown;
    }
    final raw = result['agent'];
    if (raw is! Map ||
        raw['id'] is! String ||
        (raw['id'] as String).isEmpty ||
        raw['id'] == agentId) {
      return unknown;
    }
    final Map<String, dynamic> json;
    final Agent fork;
    try {
      json = Map<String, dynamic>.from(raw);
      fork = Agent.fromJson(json);
    } catch (_) {
      return unknown;
    }
    attempt._awaitingConfirmation = false;
    if (identical(_agentForks[(machineId, agentId)], attempt)) {
      _agentForks.remove((machineId, agentId));
    }
    _upsertAgent(machine, fork, json: json);
    // Beside its source, the way the desktop places a fork — on All too, where the source's tab is
    // handed in and the pick stays All. A source in no tab leaves it to the pick.
    final refused = _desk.adopt(
      (machineId: machineId, agentId: fork.id),
      name: fork.displayName,
      tabId: deskTabHolding((machineId: machineId, agentId: agentId)),
    );
    notifyListeners();
    return ForkAgentResult(
      level: result['level'] == 'handoff' ? 'handoff' : 'native',
      agentId: fork.id,
      notice: refused,
    );
  }

  /// The desktop's `_forkFailure`: the machine's own [detail] when it sends one, else a sentence
  /// for the code.
  String _forkFailure(String code, Object? detail) =>
      detail is String && detail.isNotEmpty
      ? detail
      : switch (code) {
          'UNSUPPORTED_ON_REMOTE' || 'UNSUPPORTED' =>
            'Update the harness CLI on this machine to fork a harness.',
          'AGENT_BUSY' =>
            'This harness is working. Wait for its turn to finish, then fork.',
          _ => 'Fork failed: $code',
        };

  /// Change agent's switches, by machine and agent — see [_AgentChange] for why one outlives a
  /// failed step.
  final Map<(String, String), _AgentChange> _agentChanges = {};

  /// Whether a switch of this agent is on its way: the terminal menu's Change agent row says so
  /// and takes no tap, as Restart does.
  bool agentChanging(String machineId, String agentId) =>
      _agentChanges[(machineId, agentId)]?.pending != null;

  /// The engine Change agent moves [agent] to: Claude Code and Codex, each to the other, the one
  /// pair whose conversations the machine converts whole (`agent_session_migrate`). Null for every
  /// other agent: a summary handed to another engine failed on OpenCode (IDENTITY_UNAVAILABLE on an
  /// agent with no conversation yet, 2026-11-19) and was never the same conversation. A
  /// domain-specific harness runs only the engines its package lists, which this app cannot read.
  static String? changeAgentTarget(Agent agent) => agent.dsh != null
      ? null
      : switch (agent.engine) {
          'claude' => 'codex',
          'codex' => 'claude',
          _ => null,
        };

  /// Whether the terminal's menu offers Change agent on [agent] of [machineId]: one it can move
  /// ([changeAgentTarget]), on this person's own machine while it is online, with both Claude Code
  /// and Codex installed and signed in there as the machine last reported (`engines_probe`, asked as
  /// the menu opens: [probeEngines]). Another account's shared machine converts for its owner alone.
  bool offersChangeAgent(String machineId, Agent agent) {
    final machine = machineStates[machineId];
    bool ready(String engine) {
      final found = machine?.engines[engine];
      return found != null && found.installed && found.signedIn == true;
    }

    return changeAgentTarget(agent) != null &&
        machine != null &&
        !machine.machine.shared &&
        machine.nodeOnline != false &&
        ready('claude') &&
        ready('codex');
  }

  /// Change agent: the same conversation moved to the other engine, Claude Code to Codex or back,
  /// mostly for a subscription that ran out ([changeAgentTarget]).
  ///
  /// The steps, each one only if the one before it held:
  /// 1. The machine writes the conversation as the other engine's own session
  ///    (`agent_session_migrate`): messages, reasoning, tool calls and their results.
  /// 2. The old agent is saved and stopped (`agent_close`, `now`). Never before step 1: a switch
  ///    that cannot carry the conversation leaves the old agent running.
  /// 3. The new agent resumes that session in the same folder (`resumeSessionId`), in the same
  ///    permission mode where it has one.
  /// 4. Once the new agent is on screen, the old conversation is deleted
  ///    ([deleteMovedConversation]): a move, not a copy. A failure before then loses nothing; a
  ///    delete refused there leaves both, and says so.
  ///
  /// One switch per harness at a time. Choosing the same engine again while one runs joins it;
  /// once one fails it is carried on by the same choice, receipt and all, until it is safe to drop
  /// — see [_AgentChange].
  Future<AgentChangeResult> changeAgent(
    String machineId,
    String agentId,
    String engine,
  ) {
    final machine = machineStates[machineId];
    final source = machine?.agents.where((a) => a.id == agentId).firstOrNull;
    if (machine == null || source == null) {
      return Future.value(
        const AgentChangeResult(error: 'This harness is no longer available.'),
      );
    }
    if (source.engine == engine) {
      return Future.value(AgentChangeResult(agentId: agentId));
    }
    if (machine.machine.shared) {
      return Future.value(
        const AgentChangeResult(
          error: 'Only the person whose machine runs this agent can change it.',
        ),
      );
    }
    if (changeAgentTarget(source) != engine) {
      return Future.value(
        const AgentChangeResult(
          error: 'This agent is not supported by the installed harness.',
        ),
      );
    }
    final key = (machineId, agentId);
    var change = _agentChanges[key];
    if (change?.pending case final pending?) {
      return change!.engine == engine
          ? pending
          : Future.value(
              const AgentChangeResult(error: 'The agent is already switching.'),
            );
    }
    // Let go of a switch that left nothing to finish: the old agent still running and no session
    // converted yet, or a launch that failed, or a creation refused for good. One whose old agent
    // was already stopped is never let go — only finished; one already converted resumes that copy
    // rather than writing a second.
    if (change != null &&
        ((!change.preservingViews && change.migratedSessionId == null) ||
            change.launchFailed ||
            (change.creation._finished && change.creation.agentId == null))) {
      _agentChanges.remove(key);
      change = null;
    }
    if (change != null && change.engine != engine) {
      return Future.value(
        AgentChangeResult(
          error:
              'Check the pending switch to '
              '${engineIdentity(change.engine).label} before choosing another agent.',
        ),
      );
    }
    final operation = change ?? _AgentChange(source, engine, _authRevision);
    _agentChanges[key] = operation;
    _logChange(
      operation,
      change == null
          ? 'switching from ${source.engine} to $engine'
          : 'carrying the switch to $engine on',
    );
    late final Future<AgentChangeResult> run;
    run = _changeAgent(machineId, operation)
        .then((result) {
          _logChange(
            operation,
            result.error == null
                ? 'switched; ${result.agentId} opens'
                : 'stopped: ${result.error}',
          );
          return result;
        })
        .whenComplete(() {
          if (identical(operation.pending, run)) operation.pending = null;
          if (!_disposed) notifyListeners();
        });
    operation.pending = run;
    notifyListeners();
    return run;
  }

  /// The steps of [changeAgent], for the switch [change] holds.
  Future<AgentChangeResult> _changeAgent(
    String machineId,
    _AgentChange change,
  ) async {
    final machine = machineStates[machineId];
    final source = change.source;
    const inactive = AgentChangeResult(
      error: 'This switch is no longer active.',
    );
    const changed = AgentChangeResult(
      error: 'The conversation changed. Reopen Change agent.',
    );
    bool live() =>
        machine != null &&
        machineStates[machineId] == machine &&
        _machineWorkCurrent(machine, change.revision);
    // The harness as the machine lists it now, if it is still the one chosen.
    Agent? same() {
      final now = machine?.agents.where((a) => a.id == source.id).firstOrNull;
      return now != null &&
              now.createdAt == source.createdAt &&
              now.sessionId == source.sessionId
          ? now
          : null;
    }

    if (!live()) return inactive;
    final current = same();
    if (current == null) {
      return changed;
    }
    final folder = source.project?.cwd;
    if (folder == null || folder.isEmpty) {
      return const AgentChangeResult(
        error: 'This harness has no project folder to open with another agent.',
      );
    }
    // Asked before anything is written on the machine: one that cannot save and stop the old agent
    // safely cannot finish the switch, and a converted session left behind for nothing helps nobody.
    if (!current.isStopped &&
        !change.closed &&
        (current.createdAt == null || !current.closeSupported)) {
      return const AgentChangeResult(
        error: 'Update the Harness CLI on this machine to close saved sessions safely.',
      );
    }
    if (change.migratedSessionId == null) {
      _logChange(change, 'converting the conversation for ${change.engine}');
      final error = await _migrateSession(machineId, change);
      if (error != null) return AgentChangeResult(error: error);
      if (!live()) return inactive;
    }
    // The conversion can outlive a binding, an engine or a project change: close only the same one.
    final latest = same();
    if (latest == null ||
        latest.engine != source.engine ||
        latest.project?.cwd != folder) {
      return changed;
    }
    change.preservingViews = true;
    if (!latest.isStopped && !change.closed) {
      _logChange(change, 'saving and stopping the old agent');
      final refused = await _closeAgentNow(machineId, latest);
      if (refused != null) {
        change.preservingViews = false;
        return AgentChangeResult(error: refused);
      }
      change.closed = true;
      _logChange(change, 'the old agent is saved and stopped');
      if (!live()) return inactive;
    }
    // The old agent's mode where the new engine has it; otherwise asking first, never more freedom
    // than it had.
    final modes = permissionModesOf(change.engine);
    final mode = modes.any((m) => m.id == source.permissionMode)
        ? source.permissionMode!
        : 'ask';
    _logChange(
      change,
      'resuming the converted conversation in ${change.engine}',
    );
    final error = await _create(machineId, {
      'engine': change.engine,
      'cwd': folder,
      'name': source.displayName,
      'resumeSessionId': change.migratedSessionId,
      'permissionMode': mode,
      'bypassPermission': permissionModeApproves(mode),
    }, attempt: change.creation);
    if (error != null) return AgentChangeResult(error: error);
    final nextId = change.creation.agentId;
    if (nextId == null) {
      return const AgentChangeResult(
        error: 'The new agent has not confirmed its start yet. Choose it again to check.',
      );
    }
    if (!live()) return inactive;
    final target = machine!.agents.where((a) => a.id == nextId).firstOrNull;
    if (target?.launchState == 'failed') {
      change.launchFailed = true;
      return AgentChangeResult(
        error: target!.launchDetail ?? 'The new agent could not start.',
      );
    }
    _agentChanges.remove((machineId, source.id));
    unawaited(agentPreference.select(change.engine));
    return AgentChangeResult(agentId: nextId);
  }

  /// The last step of Change agent, once the new agent is on screen: the old conversation deleted
  /// ([purgeAgent]), so the switch is a move, not a copy. Null when it all went; otherwise what to
  /// say — a failed delete keeps both, and the conversation is never lost to it; a delete whose
  /// machine kept part of the old conversation says what it kept.
  ///
  /// ⚠️ **After the new agent opens, never before.** Deleted first, the old harness left the list
  /// while its page was still up, and the phone jumped to another harness mid-switch (Pixel 8 Pro,
  /// 2026-11-19).
  Future<String?> deleteMovedConversation(
    String machineId,
    String agentId,
  ) async {
    final (:error, :kept) = await purgeAgent(machineId, agentId);
    appLog.info(
      'agents',
      'change agent ${_shortId(agentId)}: old conversation '
          '${error == null && kept.isEmpty ? 'deleted' : 'kept'}',
    );
    if (error != null) return 'Switched. The old conversation was kept: $error';
    return kept.isEmpty ? null : 'Switched. ${kept.join(' ')}';
  }

  /// Has the machine write [change]'s conversation as the other engine's own session
  /// (`agent_session_migrate`) and keeps its id, or says why the switch must not go on. Before the
  /// old agent is closed: a conversation that cannot be carried leaves it running.
  Future<String?> _migrateSession(String machineId, _AgentChange change) async {
    final machine = machineStates[machineId];
    if (machine == null) return 'This harness is no longer available.';
    final to = engineIdentity(change.engine).label;
    try {
      final result = await _conn(machineId).request(
        'agent_session_migrate',
        payload: {'agentId': change.source.id, 'targetEngine': change.engine},
        timeout: const Duration(seconds: 60),
      );
      final sessionId = result['sessionId'];
      if (result['error'] == null &&
          sessionId is String &&
          sessionId.isNotEmpty) {
        change.migratedSessionId = sessionId;
        return null;
      }
      return migrateRefusalMessage(result['error'], to);
    } on WsRequestFailure catch (failure) {
      return migrateRefusalMessage(failure.code, to);
    } on WsRequestTimeout {
      return 'The machine did not finish converting the conversation. Try again.';
    } catch (_) {
      return 'Could not convert the conversation for $to. Try again.';
    }
  }

  /// What Change agent says when the machine will not convert the conversation, by its code
  /// (cli services/sessionMigrate). Nothing has been stopped or deleted by then.
  static String migrateRefusalMessage(
    Object? code,
    String to,
  ) => switch (code) {
    'NO_SESSION' =>
      'This harness has no conversation to move yet. Send a message first.',
    'TARGET_UNAVAILABLE' =>
      '$to is not installed or signed in on this machine.',
    'UNSUPPORTED' || 'UNKNOWN_TYPE' || 'UNKNOWN_REQUEST' =>
      'Update the Harness CLI on this machine to change agents.',
    'TIMEOUT' =>
      'The machine did not finish converting the conversation. Try again.',
    _ =>
      'Could not convert the conversation for $to${code is String ? ' ($code)' : ''}.',
  };

  /// One line of a switch's progress in the app log: which harness, and what just happened. Never
  /// the conversation itself — no prompt, no excerpt, no path — only the steps, so a switch that
  /// stopped somewhere can be followed afterwards (the first one on a phone stopped on a close that
  /// never came back, and nothing said where).
  void _logChange(_AgentChange change, String step) => appLog.info(
    'agents',
    'change agent ${_shortId(change.source.id)}: $step',
  );

  /// Saves and stops [agent] at once (`agent_close`, `now`) — the desktop's session close, for
  /// Change agent. Null once the machine says it closed; otherwise what to tell the person.
  ///
  /// ⚠️ **A lost reply never sends a second Stop.** The machine's own list is read instead, and only
  /// a harness it lists as stopped, the same one, counts as closed.
  Future<String?> _closeAgentNow(String machineId, Agent agent) async {
    final machine = machineStates[machineId];
    final revision = _authRevision;
    try {
      final result = await _conn(machineId).request(
        'agent_close',
        payload: {
          'agentId': agent.id,
          'sessionId': agent.sessionId ?? '',
          'createdAt': agent.createdAt!.toUtc().toIso8601String(),
          'mode': 'now',
        },
        // Saving the conversation and letting the engine exit can take seconds on the machine.
        timeout: const Duration(seconds: 30),
      );
      if (result['closed'] == true) return null;
      return closeRefusalMessage(result['detail']);
    } on WsRequestFailure catch (failure) {
      appLog.info(
        'agents',
        'change agent ${_shortId(agent.id)}: close refused (${failure.code})',
      );
      if (failure.code == 'AGENT_CHANGED') {
        return 'The conversation changed. Reopen Change agent.';
      }
      return closeRefusalMessage(failure.detail);
    } catch (error) {
      appLog.warn(
        'agents',
        'change agent ${_shortId(agent.id)}: close reply lost ($error); '
            'asking the machine whether it stopped',
      );
      if (machine == null) return _closeUnconfirmed;
      final stopped = await _stoppedAfterLostClose(machine, agent, revision);
      final now = switch (stopped) {
        true => 'stopped',
        false => 'still running',
        null => 'unknown',
      };
      appLog.info(
        'agents',
        'change agent ${_shortId(agent.id)}: after the lost reply the old '
            'agent is $now',
      );
      return switch (stopped) {
        true => null,
        false =>
          'The computer did not confirm the close, and the old agent is still '
              'running. Try switching again.',
        null => _closeUnconfirmed,
      };
    }
  }

  static const _closeUnconfirmed =
      'Could not confirm the close. Check the machine connection and try again.';

  /// What Change agent says when the machine will not save and stop the old agent: the machine's
  /// own [detail] when it sends one, as the desktop does; otherwise a sentence, never the bare code.
  @visibleForTesting
  static String closeRefusalMessage(Object? detail) =>
      detail is String && detail.isNotEmpty
      ? detail
      : 'Could not save and stop this conversation. '
            'Its agent has not been changed.';

  /// How long a lost close waits for its socket to come back before it reads the machine's list.
  static const _closeRecheckReady = Duration(seconds: 15);

  /// How long between the reads of the machine's list after a lost close. A field only so a test
  /// need not wait it out, as [resumeRedialAfter] is.
  @visibleForTesting
  Duration closeRecheckEvery = const Duration(seconds: 3);

  /// After an `agent_close` whose reply never came: whether the machine stopped [agent], read from
  /// its own list once the socket is back. True stopped, false still running, null not known (no
  /// socket, a harness gone or replaced, the account changed).
  ///
  /// ⚠️ **Why the switch asks rather than giving up.** The first switch tried on a phone sent its
  /// close and heard nothing for 28s, until the relay dropped the socket (2026-10-16, a Codex
  /// harness). Whether the close ran at all could not be told from the phone, and "could not
  /// confirm" left the person with nothing to go on. The machine's list says it: stopped, and the
  /// switch carries on as if the reply had come; still running, and it says so, with the old agent
  /// untouched. Read three times, [closeRecheckEvery] apart, because saving a conversation can
  /// still be finishing when the socket comes back. Read straight from the machine rather than from
  /// this phone's list, which the reconnect may still be refreshing.
  Future<bool?> _stoppedAfterLostClose(
    MachineState machine,
    Agent agent,
    int revision,
  ) async {
    final connection = _conn(machine.machine.machineId);
    try {
      await connection.waitUntilReady(timeout: _closeRecheckReady);
    } catch (_) {
      return null;
    }
    bool? stopped;
    for (var read = 0; read < 3; read++) {
      if (read > 0) await Future<void>.delayed(closeRecheckEvery);
      if (!_machineWorkCurrent(machine, revision)) return null;
      try {
        final listed = await connection.request(
          'agents_list',
          payload: kAgentsListPayload,
          timeout: const Duration(seconds: 10),
        );
        final raw = (listed['agents'] as List?)
            ?.whereType<Map>()
            .map((m) => Map<String, dynamic>.from(m))
            .where((m) => m['id'] == agent.id)
            .firstOrNull;
        final observed = raw == null ? null : Agent.fromJson(raw);
        // Gone, or another harness under the id now: not this close's to call either way.
        if (observed == null || !observed.continuesSession(agent)) return null;
        if (observed.isStopped) {
          if (_machineWorkCurrent(machine, revision)) {
            _upsertAgent(machine, observed, json: raw);
            notifyListeners();
          }
          return true;
        }
        stopped = false;
      } catch (_) {
        // No answer this time: the next read may get one.
      }
    }
    return stopped;
  }

  /// Live models on every harness grid this machine is signed into, for the
  /// model sheet.
  ///
  /// Asked of the machine the agent runs on rather than kept in app state: the
  /// answer is whatever that machine's `grid` reports at this moment (an engine
  /// can join or leave between two opens), and a cached list would offer a
  /// model nobody is serving any more.
  ///
  /// Never throws — a machine whose daemon is too old to know the RPC, one with
  /// no grid, and one that timed out are all "nothing to offer", which is what
  /// the sheet shows.
  ///
  /// [userAction] marks the read as a person opening a model sheet: the only
  /// read the model list's reach counts (`model_list_user_*`).
  Future<GridModels> gridModels(
    String machineId, {
    bool userAction = false,
  }) async {
    try {
      final response = await _conn(machineId).request(
        'grid_models_list',
        payload: userAction ? const {'userAction': true} : const {},
        timeout: const Duration(seconds: 12),
      );
      List<GridModel> parseModels(Object? raw, {String? grid}) =>
          (raw as List<dynamic>? ?? [])
              .whereType<Map<String, dynamic>>()
              .map(
                (m) => GridModel(
                  id: (m['id'] as String?) ?? '',
                  node: (m['node'] as String?) ?? '',
                  grid: grid,
                ),
              )
              .where((m) => m.id.isNotEmpty)
              .toList();
      final capable = response['localModelEngines'];
      return GridModels(
        supportsModelLaunch: response['supportsModelLaunch'] == true,
        gridName: response['gridName'] as String?,
        // The own grid's list, which an older daemon sends on its own.
        models: parseModels(response['models']),
        grids: (response['grids'] as List<dynamic>? ?? [])
            .whereType<Map<String, dynamic>>()
            .where((g) => (g['name'] as String?)?.isNotEmpty == true)
            .map(
              (g) => GridSection(
                name: g['name'] as String,
                own: g['own'] == true,
                models: parseModels(g['models'], grid: g['name'] as String),
              ),
            )
            .toList(),
        localModelEngines: capable is List
            ? capable.whereType<String>().map((e) => e.toLowerCase()).toSet()
            : null,
        gridCli: GridCli.parse(response['gridCli']),
      );
    } catch (_) {
      // NOT `gridName: null` with an empty list — that is the shape of "this
      // account has no grid", and a caller cannot tell it from "the machine did
      // not answer". A signed-in user whose daemon was offline would be told to
      // sign in again, which is both wrong and unactionable.
      return const GridModels.unreachable();
    }
  }

  /// Point one agent at a model on a harness grid. Returns null on success, or
  /// the one sentence to show — the phone has no error rail, so the caller
  /// snackbars it (see [retargetRefusalMessage]).
  ///
  /// Sends the model id and nothing else: the daemon on that machine resolves
  /// the endpoint and the credential from its own signed-in `grid`, so neither
  /// travels over the relay and the phone never holds a grid key. Moving an
  /// agent re-execs its pane, which is why this is an explicit choice in a
  /// sheet rather than something a swipe can do.
  ///
  /// [gridName] is the grid the model was picked from — a shared grid's section
  /// in the sheet. Absent, the daemon uses the account's own grid.
  Future<String?> retargetAgentToGridModel(
    String machineId,
    String agentId,
    String modelId, {
    String? gridName,
  }) => _retarget(machineId, agentId, {
    'agentId': agentId,
    'gridModel': modelId,
    'gridName': ?gridName,
  });

  /// Put the agent back on its engine's own vendor login.
  Future<String?> clearAgentGrid(String machineId, String agentId) =>
      _retarget(machineId, agentId, {'agentId': agentId, 'clearGrid': true});

  /// The one `agent_retarget` call both doors take.
  ///
  /// A refusal happens BEFORE the daemon touches the pane — an engine with no
  /// way onto a Local model, a busy agent, a machine that cannot resolve its
  /// models — so nothing in the terminal ever says why, and without this the
  /// tap simply does nothing. One sentence, in the app's own words; the
  /// daemon's own `detail` is written for its log and names the grid.
  ///
  /// A transport failure is NOT a refusal: the daemon may well have done the
  /// move, and the agent frame that follows is the truth. Nothing is said
  /// rather than a story the terminal is about to contradict.
  Future<String?> _retarget(
    String machineId,
    String agentId,
    Map<String, dynamic> payload,
  ) async {
    try {
      await _conn(machineId).request(
        'agent_retarget',
        payload: payload,
        timeout: const Duration(seconds: 30),
      );
      return null;
    } on WsRequestFailure catch (failure) {
      return _retargetRefusal(machineId, agentId, failure.code, failure.detail);
    } catch (_) {
      return null;
    }
  }

  String _retargetRefusal(
    String machineId,
    String agentId,
    String code,
    String? detail,
  ) {
    final agent = machineStates[machineId]?.agents
        .where((a) => a.id == agentId)
        .firstOrNull;
    return retargetRefusalMessage(
      code,
      engineLabel: engineIdentity(agent?.engine).label,
      detail: detail,
    );
  }

  /// Every tile on the machine, not just the focused one: the machine is what
  /// went away, so a tile of the same machine sitting in another corner of the
  /// grid is just as dead and must say so rather than keep showing a terminal
  /// that can no longer receive anything. Records what was open so the next
  /// `connected` can put it back (`_recoverPendingAgent`).
  void _markSessionsUnreachable(MachineState machine, String message) {
    // The tile being looked at first. `pendingOfflineAgentId` is ONE slot, filled by the first tile
    // that qualifies, and `_recoverPendingAgent` SELECTS what is in it — focus, `activeAgentId`
    // and the right to take the terminal back all go with that. A phone holds several tiles per
    // machine now (the pager's neighbours, see [warmAgentPane]), and list order says nothing
    // about which of them a person is reading.
    final focused = focusedPane;
    final tiles = panesFor(machine.machine.machineId).toList();
    if (focused != null && tiles.remove(focused)) tiles.insert(0, focused);
    for (final pane in tiles) {
      final session = pane.session;
      if (session == null) continue;
      machine.activeAgentId ??= session.agentId;
      // A pane someone else already took over must stay frozen until the user retries it
      // themselves (see `_paneNeedsAttach`) — recording it here would have `_recoverPendingAgent`
      // call `selectAgent` on reconnect and silently win it back the moment the connection
      // returns, fighting whichever machine holds it now.
      //
      // Nor a warm tile, for the same reason one step removed: nobody ever looked at it, and
      // selecting it is what would let it take a terminal another app picked up meanwhile. It
      // comes back with the rest, through `_attachPendingPanes`, as politely as it first opened.
      if (session.status != TerminalSessionStatus.takenOver && !pane.warm) {
        machine.pendingOfflineAgentId ??= session.agentId;
      }
      // Do not send terminal_close: the adapter is already gone and the
      // next client attachment should be the only stream that owns the pane.
      session.transportLost(message);
    }
  }

  /// [isNewLine]: [machine]'s socket came up, which is how it is known to be on.
  Future<void> _applyNodeStatus(
    MachineState machine,
    bool online, {
    bool isNewLine = false,
  }) async {
    if (_disposed) return;
    final machineId = machine.machine.machineId;
    final wasOnline = machine.nodeOnline;
    machine.nodeOnline = online;
    // Not of a new line: the chats heard the old one end as it did ([_onConnectionStatus], [_dialAnew]), and what one
    // opened since asked for goes out on this one, so it misses nothing.
    if (!online) chatConversations.outOfHearing(machineId);
    if (isNewLine || !online) {
      // A turn may have ended while no line was up, or the machine was off, and nothing says so
      // again: the first list from here on says who works ([_readWork]). Until then the marks stand
      // as they stood, or Stop would go and come back under an agent that works all along. What an
      // agent asks stays, for the machine does say that again (`commander_questions_open`).
      machine._work = _LineWork(machine.processingAgentIds);
      machine.pendingProcessingSessions.clear();
    }
    // Asleep or awake decides how often a phone with nothing connected reads the list again; a
    // machine going to sleep starts the fast reads again, before its own poll below starts.
    if (!online && wasOnline != false) {
      _quickenMachineReads();
    } else if (wasOnline != online) {
      _retuneDeafPoll();
    }

    if (!online) {
      _markSessionsUnreachable(
        machine,
        computerOfflineLine(machine.machine.displayName),
      );
      _startOfflineRetry(machine);
    } else {
      _stopOfflineRetry(machineId);
      // A window to another account's harness that none of the account's computers could carry
      // may be carried now: the only time it looks again, besides the way back ([SharedWindow]).
      _sharedAgents.computersChanged();
      // A socket waiting for this machine to come back need wait no longer ([_parkUntilOnline]).
      _pool?[machineId]?.wake('reported online');
      if (isNewLine || wasOnline == false && _connectionReady(machineId)) {
        _accounts?.machineConnected(machineId);
        machine._backAt = syncClock();
        // No beat came meanwhile: the marks have the time that the list takes.
        _restartTurnWatchdogs(machine);
        _whoseUnsaid.remove(machineId);
        chatConversations.inHearing(machineId);
      }
      if (wasOnline == false) {
        for (final pane in panesFor(machineId)) {
          pane.session?.transportLost(
            'Harness reconnected; restoring terminal…',
          );
        }
      }
      final pending = machine.pendingOfflineAgentId;
      if (pending != null) {
        // Back from off, the list held is from before its Harness went away; otherwise only a
        // socket dropped, and the list held still stands.
        unawaited(
          _recoverPendingAgent(
            machine,
            pending,
            listStands: wasOnline != false,
          ),
        );
      } else if (_connectionReady(machineId) &&
          (wasOnline == false || panesFor(machineId).any(_paneNeedsAttach))) {
        // ⚠️ **A machine that was OFF and is back owes a fresh list, whether or
        // not anything here was waiting on it.** This arrives as a `node_status`
        // push over a socket that never closed, so `_onConnectionStatus` — which
        // is what reloads after every real reconnect — does not run, and the
        // list this app holds is from before that machine's Harness restarted.
        // Nothing corrects it: the pushes that would have go to a session the
        // restart dropped. A phone therefore kept showing a machine's agents
        // from minutes earlier, every agent made since invisible, and a desk tab
        // holding those agents (`deskGroups`) read as an empty tab.
        //
        // A tile restored from the saved layout is the other half, and has no
        // pendingOfflineAgentId — nothing of its was interrupted, it simply
        // arrived before its machine did. Without this it would sit on
        // "Attaching…" forever on a machine that has since come back, because
        // every other route to _attachSession runs off a load that nothing here
        // would trigger.
        //
        // ⚠️ **Only once the socket is actually up.** `/api/machines` reports a
        // machine as running well before this app has finished dialling it, and
        // this branch fires off that REST answer — so on a cold launch it asked
        // for the agent list against a socket that was still handshaking. The
        // request then spent the whole ten-second inventory budget WAITING for
        // that handshake, timed out, and the timeout handler read it as the node
        // having gone offline and called `forceReconnect()`, which threw away
        // the socket that was seconds from being ready and dialled again. That
        // is the twelve-second `Attaching → Disconnected → Attaching → Live` a
        // launch showed.
        //
        // Nothing is lost by waiting: `_onConnectionStatus` runs this same load
        // with `force: true` the moment the handshake completes, and it is what
        // attaches the restored tile in every other case already.
        unawaited(_loadMachineData(machine, force: true));
      }
    }
    notifyListeners();
  }

  /// The relay said [machine] is offline: a socket of the app's that never reached it waits for
  /// it to come back instead of redialling on its backoff ([WsConn.parkUntilOnline]). It is woken
  /// by any word that the machine is back — `machines_status` down any socket
  /// ([_wakeMachinesBackOnline]), its own `node_status`, `/api/machines` ([_applyNodeStatus]) — and
  /// by a person opening one of its agents ([_redialNow] → [WsConn.reconnectNow] once the parked
  /// socket is gone, or the parked socket itself answering).
  ///
  /// Nothing for a socket that is up: a live session's machine going away is [_applyNodeStatus]'s.
  void _parkUntilOnline(MachineState machine) {
    final machineId = machine.machine.machineId;
    final connection = _pool?[machineId];
    if (connection == null || connection.isReady) return;
    connection.parkUntilOnline();
    // Waiting on a machine that is off is no reason to keep the next one from dialling.
    if (connection.isParked) _endReleaseTurn(machineId, 'parked: offline');
  }

  /// `machines_status` — the relay's word on every machine of the account, sent down every socket
  /// as it changes. Read for one thing: a machine reported online whose socket is parked waiting
  /// for it ([_parkUntilOnline]) dials now.
  ///
  /// ⚠️ **Not applied as each machine's status.** That stays with `/api/machines` and each
  /// socket's own `node_status`, as it was; this frame was ignored before, and taking it up for
  /// everything would change what every machine's row says on a feed nothing here was built on.
  void _wakeMachinesBackOnline(Object? statuses) {
    if (statuses is! List) return;
    final now = DateTime.now();
    for (final status in statuses) {
      if (status is! Map) continue;
      final machineId = status['machineId'];
      if (machineId is! String || machineId.isEmpty) continue;
      final online = status['online'] == true;
      _relaySaid[machineId] = (online: online, at: now);
      if (online) _pool?[machineId]?.wake('the relay says it is online');
    }
  }

  /// What `machines_status` last said of each machine, and when — read by [reachAllMachines], and
  /// by nothing else (see [_wakeMachinesBackOnline] for why it is not the machine's status).
  final Map<String, ({bool online, DateTime at})> _relaySaid = {};

  /// How long the relay's "offline" stands for [reachAllMachines]. It says so again as it changes,
  /// so this is only the bound on trusting a word that may have gone unrepeated.
  static const _relayOfflineStands = Duration(minutes: 2);

  /// Whether the relay said, a moment ago, that [machineId] is off — so there is nothing to dial.
  bool _relaySaysOffline(String machineId, DateTime now) {
    final said = _relaySaid[machineId];
    return said != null &&
        !said.online &&
        now.difference(said.at) < _relayOfflineStands;
  }

  /// Machines whose [_recoverPendingAgent] began on a machine that had been away — see
  /// [_reopenFromHeldList], which a later call must not run for them.
  final Set<String> _recoveringAfterAway = {};

  /// Bring the agent a lost socket was showing back on screen, once [machine] can be asked again.
  ///
  /// [listStands] says the machine itself never went away — only this phone's socket to it — so
  /// the list read before the drop still names its agents ([_reopenFromHeldList]).
  Future<void> _recoverPendingAgent(
    MachineState machine,
    String agentId, {
    bool listStands = false,
  }) async {
    final machineId = machine.machine.machineId;
    // ⚠️ **Before the in-flight check, and without a single await before it.** A return to the
    // app usually starts a recovery from `/api/machines` while the socket is still dialling, and
    // that one polls every 250ms — so when the socket came up, this call returned as a duplicate,
    // the reconnect sent its `agents_list`, and the poll's reopen went out 40ms behind it, to wait
    // out the whole list on the machine's queue all the same (measured on a phone, 254 agents,
    // 2026-10-08). Run here, the reopen leaves inside `_onConnectionStatus`, before the list it
    // starts, and the list then waits for it ([_yieldToFocusedTerminal]).
    if (listStands &&
        !_recoveringAfterAway.contains(machineId) &&
        _reopenFromHeldList(machine, agentId)) {
      return;
    }
    // Marked even when one is already running: that one asks the machine, and none after it may
    // reopen from the held list while it does.
    if (!listStands) _recoveringAfterAway.add(machineId);
    if (!_offlineRecoveryInFlight.add(machineId)) return;
    try {
      // E2EE and agents_list can become ready in separate frames after a
      // node restart. Poll briefly instead of racing a single request.
      for (var attempt = 0; attempt < 40; attempt++) {
        if (_disposed ||
            machine.nodeOnline != true ||
            machine.pendingOfflineAgentId != agentId) {
          return;
        }
        // ⚠️ Poll past a socket that is not up yet rather than asking through
        // it. `_loadMachineData` would spend its whole ten-second inventory
        // budget waiting for the handshake and then report the machine offline —
        // on the very path that exists to recover a machine coming back. The
        // delay at the foot of this loop is the poll; this just skips the turn.
        if (!_connectionReady(machineId)) {
          await Future<void>.delayed(const Duration(milliseconds: 250));
          continue;
        }
        await _loadMachineData(machine, force: true);
        final agent = machine.agents.cast<Agent?>().firstWhere(
          (candidate) => candidate?.id == agentId,
          orElse: () => null,
        );
        if (agent != null &&
            agent.terminalAvailable &&
            machine.terminalCapabilityAvailable) {
          machine.pendingOfflineAgentId = null;
          // Only reattach the terminal if the user is still on THIS machine — recovery can finish
          // well after the user has moved on to a different machine/agent, and forcing selectAgent
          // here would yank their focus back to what they were looking at before, mid-navigation.
          // The recovered agent still shows normally in the rail; they can click it themselves.
          if (selectedMachineId == machineId) {
            // A machine coming back is not somebody picking the phone up: the
            // agent shows again, its terminal stays with whoever holds it.
            await selectAgent(
              machineId,
              agentId,
              intent: AttachIntent.automatic,
            );
          } else {
            notifyListeners();
          }
          return;
        }
        await Future<void>.delayed(const Duration(milliseconds: 250));
      }
    } finally {
      _offlineRecoveryInFlight.remove(machineId);
      _recoveringAfterAway.remove(machineId);
    }
  }

  /// [_recoverPendingAgent]'s first move on a socket that only dropped: the agent reopened from the
  /// list read before the drop, now, rather than after the machine has listed every agent again.
  /// False — nothing done — unless the socket is up, that list stands ([_listHeldThroughDrop]) and
  /// it names the agent with a terminal to open; the caller then asks the machine, as it always did.
  ///
  /// Synchronous to the reopen: [selectAgent] moves the terminal to `opening` before its first
  /// await, which is what the list's wait for it reads.
  bool _reopenFromHeldList(MachineState machine, String agentId) {
    final machineId = machine.machine.machineId;
    if (_disposed ||
        machine.nodeOnline != true ||
        machine.pendingOfflineAgentId != agentId ||
        !_connectionReady(machineId) ||
        !_listHeldThroughDrop(machine) ||
        !machine.terminalCapabilityAvailable) {
      return false;
    }
    final agent = machine.agents.where((a) => a.id == agentId).firstOrNull;
    if (agent == null || !agent.terminalAvailable) return false;
    machine.pendingOfflineAgentId = null;
    // The same two roads as the loop in [_recoverPendingAgent]: focus is not taken back from
    // somebody who has moved to another machine meanwhile.
    if (selectedMachineId == machineId) {
      unawaited(
        selectAgent(machineId, agentId, intent: AttachIntent.automatic),
      );
    } else {
      notifyListeners();
    }
    return true;
  }

  /// Enable-time fallback: preserve the user's current choice and acknowledge it.
  /// Selection records focus before waiting for terminal attachment, so a later
  /// user click is never overwritten by completion of an asynchronous open.
  Future<void> ensureDeviceFocus(Map<String, dynamic> payload) async {
    final expiresAt = payload['expiresAt'];
    final machineId = payload['machineId'];
    final agentId = payload['agentId'];
    final focusRevision = payload['focusRevision'];
    if (expiresAt is! num ||
        expiresAt <= DateTime.now().millisecondsSinceEpoch ||
        machineId is! String ||
        agentId is! String ||
        agentId.isEmpty ||
        focusRevision is! String ||
        focusRevision.isEmpty) {
      return;
    }
    if (focusedPane?.agentId != null) return;
    // The WiFi device asked, not a hand on this phone — see [AttachIntent].
    await _showAgentFromDevice(machineId, agentId);
  }

  /// The dial turned to an agent. Ordinary selection, the same path a click on the rail takes.
  ///
  /// It used to take a `DeskEdge` and, for an agent with no tile, replace the pane at that end — the
  /// dial's carousel could walk past the end of the desk onto an unopened agent, and the edge said
  /// which tile it had walked off. The carousel walks only open panes now, so there is no off-desk
  /// landing left to place and nothing to replace.
  Future<void> selectAgentFromDial(String machineId, String agentId) async {
    // ⚠️ Not `selectAgent`: arriving is a claim, and the dial turning is
    // not a person arriving at THIS phone. The agent comes on screen; its
    // terminal stays with whoever types in it, and the band offers it back.
    await _showAgentFromDevice(machineId, agentId);
  }

  /// Put an agent on screen because a device asked — the dial, the WiFi
  /// device — without taking its terminal. See [AttachIntent].
  Future<void> _showAgentFromDevice(String machineId, String agentId) async {
    final existing = paneOfAgent(machineId, agentId);
    if (existing == null) {
      await selectAgent(machineId, agentId, intent: AttachIntent.automatic);
      return;
    }

    selectedMachineId = machineId;
    machineStates[machineId]?.activeAgentId = agentId;
    focusPane(existing.id);
    if (existing.session == null) {
      await _attachSession(existing, intent: AttachIntent.automatic);
    }
  }

  /// Open [agentId] on this phone, taking its terminal.
  ///
  /// ⚠️ **Arriving IS the claim.** The daemon keeps ONE controller per agent, and a person
  /// arriving takes the terminal from whoever held it — the desktop included. That is the point: a
  /// phone is picked up to type at an agent, and stopping at a polite open put a read-only stream
  /// and a "Take control" band in front of every agent a desktop had open, including the one the
  /// app opens on. Where the daemon answers a polite open as a watcher naming the holder
  /// (`noTakeover`), the arrival asks politely first and takes once answered; an older daemon is
  /// taken from by the open itself.
  ///
  /// The displaced app is told who took it and has the same one press back; on the phone that
  /// press is a tap or a scroll on the terminal taken back off it.
  ///
  /// What no person caused claims nothing: [AttachIntent.automatic] (a machine coming back, the
  /// dial, a push), and [warmAgentPane]'s guess about the next swipe, which is nobody arriving
  /// anywhere. See [_attachSession].
  ///
  /// ⚠️ **A guest of a write-shared harness keeps the terminal through an arrival (#5035).** An
  /// arrival on a pane a guest is seen to hold reopens nothing, and one whose holder is not known
  /// yet opens politely and takes only when no guest holds it ([TerminalSession.armArrival]).
  /// Only [AttachIntent.takeControl], a person's own gesture on the page, takes it from a guest.
  Future<void> selectAgent(
    String machineId,
    String agentId, {

    /// [AttachIntent.automatic] shows the agent without claiming its
    /// terminal — the road `_showAgentFromDevice` and recovery take.
    AttachIntent intent = AttachIntent.person,
  }) async {
    final person = intent != AttachIntent.automatic;
    // ⚠️ **A person arriving does not wait out a reconnect backoff — see [_redialNow].** First,
    // before anything below can return early on a machine that is not up.
    if (person) _redialNow(machineId);
    final existing = paneOfAgent(machineId, agentId);
    if (existing != null) {
      selectedMachineId = machineId;
      machineStates[machineId]?.activeAgentId = agentId;
      focusPane(existing.id);
      // A tile the pager opened ahead of time is being looked at now, so it
      // joins the saved layout like any tile a person chose. Left warm, a
      // relaunch would restore the tile before it AND reopen this agent from
      // `lastOpenedAgent` — two streams for one screen. See [TerminalPane.warm].
      if (existing.warm) {
        existing.warm = false;
        _persistLayout();
      }
      await _openPaneFor(existing, intent);
      return;
    }
    await addAgentToSwarm(machineId, agentId, intent: intent);
  }

  /// Whether [agentId]'s chat only watches its terminal (#6210): its computer says `watchingChat`, the agent is this
  /// account's and shows as chat here, and its session is no guest's. Its opens then ask to watch ([_armOpen]), so whoever
  /// works at the computer keeps its keys and its size; only a person's own take takes it.
  bool watchingChat(String machineId, String agentId) {
    final machine = stateOf(machineId);
    if (machine == null || !machine.watchingChatAvailable) return false;
    if (isSharedMachine(machineId)) return false;
    if (!chatViewStore.showsChat(machineId, agentId)) return false;
    if (!showsAsChat(
      machine.agents.where((agent) => agent.id == agentId).firstOrNull,
    )) {
      return false;
    }
    final session = paneOfAgent(machineId, agentId)?.session;
    return session == null || (!session.guest && !session.readOnly);
  }

  /// Lets go of [agentId]'s terminal where its chat only watches ([watchingChat]): its stream is opened again as a
  /// watcher. The one way a chat lets go; nothing where it doesn't watch.
  Future<void> watchChat(String machineId, String agentId) async {
    if (!watchingChat(machineId, agentId)) return;
    final pane = paneOfAgent(machineId, agentId);
    if (pane == null) return;
    await _openPaneFor(pane, AttachIntent.person);
  }

  /// The rows on each agent's terminal (`TerminalPage._withTerminal`), kept here and not by the page: a page built again
  /// mid-row would lose its count, and a row that ended let go while another still pressed keys (#6210).
  final Map<(String, String), int> _rowsOnTerminal = {};

  /// A row that needs [agentId]'s terminal for its keys starts; [rowEnded] once it ends, however it ends.
  void rowStarted(String machineId, String agentId) => _rowsOnTerminal.update(
    (machineId, agentId),
    (rows) => rows + 1,
    ifAbsent: () => 1,
  );

  /// A row [rowStarted] ends. Whether it was the last on the terminal, which then may be let go.
  bool rowEnded(String machineId, String agentId) {
    final rows = (_rowsOnTerminal[(machineId, agentId)] ?? 1) - 1;
    if (rows > 0) {
      _rowsOnTerminal[(machineId, agentId)] = rows;
      return false;
    }
    _rowsOnTerminal.remove((machineId, agentId));
    return true;
  }

  /// Whether a row holds [agentId]'s terminal, or is taking it ([rowStarted]).
  bool rowsOnTerminal(String machineId, String agentId) =>
      _rowsOnTerminal.containsKey((machineId, agentId));

  /// Voice input for each agent, kept past its page while something said there is in hand.
  final agentVoices = AgentVoices();

  /// Sends [text], said on [agentId]'s page before that page went, as Chat does: its computer types the message, and says
  /// what became of it ([SentMessages.outcome]). It holds one for a question or a dialog; a draft left in the prompt it
  /// waits for where the computer reads the app's marks (#6217), as with the page open, and types it after on an older
  /// one. No terminal is opened or taken. False, with the words left to the sender, where the agent asks
  /// something or has ended by now, or where the computer could not say that it was refused.
  Future<bool> sendOffScreen(
    String machineId,
    String agentId,
    String text, {
    required String engine,
  }) async {
    final machine = stateOf(machineId);
    final agent = machine?.agents
        .where((agent) => agent.id == agentId)
        .firstOrNull;
    if (machine == null ||
        agent == null ||
        !agent.terminalAvailable ||
        // Its pane is a terminal once it ended, or another agent's.
        engine.isNotEmpty && agent.engine != engine ||
        isSharedMachine(machineId) ||
        !machine.messageOutcomeAvailable ||
        machine.waitsForPerson(agent)) {
      return false;
    }
    final session = paneOfAgent(machineId, agentId)?.session;
    // The first session's task still in its prompt is replaced, as on the page, or nothing goes.
    if (session != null &&
        (session.acceptsMessages || session.typedTask != null)) {
      return session.typedTaskLeft
          ? session.sendFirstTask(text)
          : session.sendComposerText(text, engine: engine);
    }
    return sendMessage(
      (type, payload) => _sendTerminalFrame(machineId, type, payload),
      sentMessages,
      machineId,
      agentId,
      text,
      engine: engine,
      marksPuts: machine.marksPutsAvailable,
    );
  }

  /// Take [agentId]'s terminal for this phone as a person arriving on its page does, and move
  /// nothing else: the take [selectAgent] makes for [AttachIntent.person], without its focus.
  /// A holder it can name who is not a guest is taken at once, one nobody named is asked first,
  /// and a guest is never taken: only Take control on the page takes from one (#5035, #5358).
  ///
  /// For a gesture that is not a look at the pane, Start with files
  /// (`deliverAttachedTask`): its take can land after the person has moved to another agent, and
  /// pulling focus back then took them off the page they chose, and could close it
  /// (`phone_navigation.dart` keeps only the focused pane). Nothing for an agent with no pane.
  Future<void> takeControlOf(String machineId, String agentId) async {
    final pane = paneOfAgent(machineId, agentId);
    if (pane == null) return;
    _redialNow(machineId);
    await _openPaneFor(pane, AttachIntent.person);
  }

  /// Opens [pane]'s terminal for [intent] where it needs an open, and arms what that open claims:
  /// a watcher, a stream taken from it, one still opening, a dead one, or none yet. Moves no focus;
  /// [selectAgent] focuses first.
  ///
  /// A person ([AttachIntent.person]) takes at once only a holder it can name, or one it watches,
  /// and no guest. A page taken by nobody named may be a guest's, so a person there asks first.
  Future<void> _openPaneFor(TerminalPane pane, AttachIntent intent) async {
    if (isSharedMachine(pane.machineId) || pane.session?.guest == true) {
      await _openSharedPaneFor(pane, intent);
      return;
    }
    final person = intent != AttachIntent.automatic;
    final terminal = pane.session;
    if (terminal == null) {
      // The pane wanted this agent before `_attachSession` could actually attach it (the agent's
      // terminal wasn't verified yet, the machine was briefly offline, ...). Nothing else retries a
      // null session on its own — see `_attachPendingPanes` — so a click here has to.
      await _attachSession(pane, intent: intent);
      return;
    }
    // A chat that only watches: anything but a stream that watches, or one on its way, is opened again as a watcher.
    // That lets go of one this phone holds, and opens one taken or dead. Only a person's take takes. A row's take is
    // left to the row, which lets go as it ends ([rowStarted]): opened again meanwhile, its paste or its keys would drop.
    final agentId = pane.agentId;
    if (intent != AttachIntent.takeControl &&
        agentId != null &&
        watchingChat(pane.machineId, agentId)) {
      if (rowsOnTerminal(pane.machineId, agentId)) return;
      await _watchPane(pane, terminal, intent);
      return;
    }
    // The guest keeps the terminal; the page watches what they do.
    if (intent == AttachIntent.person && terminal.heldByGuest) return;
    // Arming the NEXT open, and only that one: the flag is lowered again the moment an open it
    // armed is answered (see the `terminal_ready` branch of `TerminalSession`), so a claim
    // cannot outlive the arrival that made it and come back as a reconnect hours later. Each
    // open this arrival sends below raises it again. A holder already known, and no guest, is
    // taken at once: there is nothing for a polite open to learn. A watcher counts even with its
    // holder unnamed: an arrival answered read only with no holder named takes too.
    //
    // ⚠️ **A page taken by nobody named is not known (#5358).** A polite open refused with
    // `CONTROL_LEASE_HELD` names no holder, nor does a takeover that did not say who: a guest's
    // looked like nobody's, and an arrival took the terminal from them. A person there asks
    // politely, and the answer decides ([TerminalSession.armArrival]).
    //
    // ⚠️ **A claim rides only an open a person's gesture sent:** one sent below, or one still out
    // with no answer yet. Anywhere else no open follows — a stream already answered, or a pane
    // its machine cannot open now — and nothing is armed. An automatic open lowers the claim
    // ([_reattachPane], [TerminalSession.takeover]), so one whose open never answered cannot wait
    // for it and take the terminal off whoever held it by then, with nobody at the phone.
    final takeAtOnce =
        terminal.watching ||
        (terminal.status == TerminalSessionStatus.takenOver &&
            terminal.takenOverBy != null);
    void arm() => _armOpen(
      terminal,
      pane.machineId,
      intent == AttachIntent.person && takeAtOnce
          ? AttachIntent.takeControl
          : intent,
    );
    if (terminal.watching && person) {
      // ⚠️ **The one reopen that replaces a perfectly live stream.** A watcher renders the
      // terminal without holding it (see [TerminalSession.watching]), so by every other measure
      // here it is healthy — `controlling`, with a stream id — and the branches below would
      // leave it alone. What this page wants is the KEYBOARD, and the only way to ask for it is
      // a fresh open that takes the lease. Its retained output stays on screen meanwhile.
      if (!_canAttachPane(pane)) return;
      arm();
      await terminal.reopen(force: true);
    } else if (terminal.status == TerminalSessionStatus.takenOver) {
      // Somebody else took it while this page held it. Arriving back on the page asks for it
      // again: a taker it can name by the same open the band's button makes, one nobody named
      // politely first.
      if (!_canAttachPane(pane)) return;
      arm();
      await terminal.reopen();
    } else if (terminal.status == TerminalSessionStatus.opening) {
      // The claim rides an open still out with no answer yet. One answered before its first
      // screen has nothing left to spend it on, so a claim armed there waits for a later open.
      //
      // A person arriving here is an arrival whatever the machine's capability reads (a read
      // that timed out reads false): the open out decides. A polite one's answer names the
      // holder, and an arrival spares a guest (#5035); an old daemon takes on it anyway and
      // answers read-write, which spends the arrival.
      //
      // An automatic call leaves the claim alone: it sends no open of its own, and the open out
      // may be a person's, whose arrival or take a recovery selecting the agent would lower.
      if (terminal.streamId == null) {
        if (intent == AttachIntent.person) {
          terminal.armArrival();
        } else if (intent == AttachIntent.takeControl) {
          arm();
        }
      }
    } else if (terminal.status != TerminalSessionStatus.controlling &&
        terminal.status != TerminalSessionStatus.resyncing) {
      if (!_canAttachPane(pane)) return;
      arm();
      // Retry the dead stream in place so its output and view context remain
      // available until the next keyframe. Healthy panes stay focus-only.
      await terminal.reopen();
    }
  }

  /// [pane]'s [terminal] opened again as a watcher, for a chat that only watches ([watchingChat]); nothing where it
  /// watches already, or its stream is on its way to.
  Future<void> _watchPane(
    TerminalPane pane,
    TerminalSession terminal,
    AttachIntent intent,
  ) async {
    if (terminal.watchOnly && terminal.holdsTerminal) return;
    if (!_canAttachPane(pane)) return;
    appLog.info('chat', 'terminal watched, not held');
    _armOpen(terminal, pane.machineId, intent);
    await terminal.reopen(force: true);
  }

  /// What the next open of [terminal] claims, for [intent]: [AttachIntent.automatic] nothing,
  /// [AttachIntent.takeControl] the terminal from anyone, and [AttachIntent.person] the terminal
  /// unless a guest holds it — asked politely first where the daemon answers a polite open as a
  /// watcher naming the holder (`noTakeover`). An older daemon takes on every open anyway, and
  /// has no guests to spare.
  void _armOpen(
    TerminalSession terminal,
    String machineId,
    AttachIntent intent,
  ) {
    // Decided at each open: a person's take is the one open a chat that only watches may take on, and a chat that may no
    // longer watch ([watchingChat]: its computer stopped saying so, its agent shows as its terminal) opens as before.
    // Left raised, such an open still asked to watch, and a message went from it onto a computer that types a message
    // into a half-typed prompt (#6210).
    final watches =
        intent != AttachIntent.takeControl &&
        watchingChat(machineId, terminal.agentId);
    terminal.watchOnly = watches;
    // Another account's agent: an arrival, and the app, only watch, as the Desktop's shared pane
    // (`takeover: false`). Only a person's take takes ([_openSharedPaneFor]).
    if (terminal.guest) {
      terminal.takeover = intent == AttachIntent.takeControl;
      return;
    }
    if (watches) return;
    switch (intent) {
      case AttachIntent.automatic:
        terminal.takeover = false;
      case AttachIntent.takeControl:
        terminal.takeover = true;
      case AttachIntent.person:
        if (machineStates[machineId]?.terminalNoTakeoverAvailable == true) {
          terminal.armArrival();
        } else {
          terminal.takeover = true;
        }
    }
  }

  /// Dial [machineId] now if its socket is down and sitting out a reconnect backoff — somebody has
  /// just arrived on one of its agents ([selectAgent]).
  ///
  /// ⚠️ **Why (owner, 2026-09-30).** A socket that fails several dials in a row waits longer before
  /// each next one — 1, 2, 4, 8, 16, then 30 seconds (`WsConn._scheduleReconnect`) — and the only
  /// thing that cut that short was the app coming back to the foreground ([handleAppResumed]).
  /// Picking an agent in Find, swiping onto one, or tapping its terminal all waited it out: the
  /// terminal sat on "Reconnecting…" for up to half a minute, for a machine that would have
  /// answered the moment anything dialled it. A person looking at the agent is exactly who that
  /// backoff was never meant to keep waiting.
  ///
  /// [WsConn.reconnectNow] decides whether there is anything to do — nothing for a socket that is
  /// open or already dialling, nothing for one closed on purpose — so a healthy machine costs
  /// nothing, and one that is still down costs one dial per arrival, which a person sets the pace
  /// of. The connection is only ever the one the app already holds: building one here would dial
  /// a machine the launch deliberately left alone (see [_autoConnectAndLoadMachines]).
  ///
  /// Not for a machine waiting on its link: that one comes back linked, not a redial.
  void _redialNow(String machineId) {
    // Not another account's machine: it is never dialled ([_conn]).
    if (isSharedMachine(machineId)) return;
    if (machineStates[machineId]?.needsLink == true) return;
    _pool?[machineId]?.reconnectNow();
  }

  /// Opens [agentId]'s stream for a tile nobody is looking at yet — the phone's
  /// pager attaching the agents either side of the one on screen, so the next
  /// swipe lands on output instead of on "Attaching…".
  ///
  /// Everything [selectAgent] does BESIDES attaching is deliberately left out:
  /// no focus, no `selectedMachineId`, no `activeAgentId`, no announcement to
  /// the daemon, no layout write. The tile is a guess about where the thumb
  /// goes next, and none of those should move for a guess. [TerminalPane.warm]
  /// is the one thing that marks it, and [selectAgent] is what happens when the
  /// guess comes true.
  ///
  /// A tile already there is left alone — except a warm one holding a dead
  /// stream, which is reopened the way `_attachPendingPanes` would. A stream
  /// someone else took over is NOT reopened from here: that is the tug-of-war
  /// `_paneNeedsAttach` exists to avoid, and a page nobody is looking at has no
  /// business starting it.
  ///
  /// ⚠️ **The one open that never takes a terminal another app is driving.**
  /// Landing on an agent claims it (see [_attachSession]); this is a guess
  /// about the next swipe, and a guess must cost the desktop nothing. The open
  /// is polite: the machine hands over the terminal only if it is free, and
  /// otherwise answers it read only, so the tile watches until a person
  /// actually arrives on it, and arriving is what claims it. The read-only
  /// answer is today's CLI: a `noTakeover` one that predates watchers refused
  /// with `CONTROL_LEASE_HELD`, and the tile sat `takenOver`.
  ///
  /// ⚠️ **Nothing is opened at all on an OLDER machine.** A CLI that predates
  /// the key ignores it and takes the terminal over like any other open — so on
  /// such a machine the politeness above is not available, and a guess there
  /// would cost the desktop its terminal with nobody having arrived anywhere.
  /// See [MachineState.terminalNoTakeoverAvailable].
  Future<void> warmAgentPane(String machineId, String agentId) async {
    if (_disposed) return;
    if (machineStates[machineId]?.terminalNoTakeoverAvailable != true) return;
    final existing = paneOfAgent(machineId, agentId);
    if (existing != null) {
      // Only a tile that is still warm, whose session asks politely. One a
      // person has looked at reopens when a person comes back to it (a pick,
      // a tab switch) or through the recovery every tile shares
      // (`_attachPendingPanes`), never for a guess about the next swipe.
      if (existing.warm && _paneNeedsAttach(existing)) {
        // ⚠️ Automatic, spelled out: [_reattachPane] defaults to a PERSON,
        // which raises the session's takeover — and a guess reopened that way
        // took the terminal off the desktop with nobody on the page.
        await _reattachPane(existing, intent: AttachIntent.automatic);
      }
      return;
    }
    if (!canAddPane || !_canAttachAgent(machineId, agentId)) return;
    final pane = TerminalPane(
      id: _nextPaneId++,
      machineId: machineId,
      agentId: agentId,
    )..warm = true;
    panes.add(pane);
    // Told, so the parked page for this agent builds its panel — which is what
    // measures the viewport `_attachSession` is about to wait for.
    notifyListeners();
    await _attachSession(pane, intent: AttachIntent.automatic);
  }

  /// Show a MACHINE in the grid, for the states that belong to the machine
  /// rather than to any agent on it.
  ///
  /// It has to be a tile like any other — the alternative of letting a machine
  /// take over the whole content area would blank three working terminals
  /// belonging to two other machines. The one exception is a machine that
  /// already needs linking: that state now surfaces as a blocking popup
  /// (the desktop's `HomeScreen._maybeShowLinkDialog`) rather
  /// than a tile, so opening one here too would just be a redundant "not
  /// linked" pane sitting behind it. Selecting is still worth doing — it's
  /// what makes the popup's gate notice this machine — the tile is not.
  void showMachinePane(String machineId) {
    final machine = machineStates[machineId];
    if (machine == null) return;
    _dismissedLinkPrompts.remove(machineId);
    selectedMachineId = machineId;
    if (machine.isRemote && machine.needsLink) {
      notifyListeners();
      return;
    }

    final existing = panes
        .where((pane) => pane.machineId == machineId && pane.agentId == null)
        .firstOrNull;
    if (existing != null) {
      focusPane(existing.id);
      notifyListeners();
      return;
    }

    final target = focusedPane;
    if (target != null && target.agentId == null) {
      target.machineId = machineId;
      focusPane(target.id);
      notifyListeners();
      return;
    }
    if (!canAddPane) return;
    final pane = TerminalPane(id: _nextPaneId++, machineId: machineId);
    panes.add(pane);
    focusPane(pane.id);
    notifyListeners();
  }

  /// Put an agent into a specific tile, or into a NEW tile when [paneId] is
  /// null — which is what a drop on the empty slot means.
  Future<void> assignAgentToPane(
    int? paneId,
    String machineId,
    String agentId, {
    String? swarmId,
    AttachIntent intent = AttachIntent.automatic,
  }) async {
    final target = swarms
        .where((s) => s.id == (swarmId ?? activeSwarmId))
        .firstOrNull;
    if (target == null || _disposed) return;
    final targetPanes = target.panes;
    final machine = stateOf(machineId);
    if (machine == null) return;

    Agent? agent;
    for (final candidate in machine.agents) {
      if (candidate.id == agentId) {
        agent = candidate;
        break;
      }
    }
    if (agent == null) return;

    final shared = allPanes
        .where((p) => p.machineId == machineId && p.agentId == agentId)
        .firstOrNull;
    final existing = targetPanes
        .where((p) => p.machineId == machineId && p.agentId == agentId)
        .firstOrNull;
    if (paneId == null && existing != null) {
      if (target == activeSwarm) focusPane(existing.id);
      return;
    }
    final replaced = targetPanes.where((p) => p.id == paneId).firstOrNull;
    if (replaced == shared && shared != null) {
      if (target == activeSwarm) focusPane(shared.id);
      return;
    }
    if (replaced == null &&
        existing == null &&
        targetPanes.length >= deskMaxPanes) {
      _lastError =
          'This tab holds $deskMaxPanes harnesses. Open another tab to add more.';
      _lastErrorRetryable = false;
      notifyListeners();
      return;
    }
    final insertion = replaced == null
        ? targetPanes.length
        : targetPanes.indexOf(replaced);
    if (existing != null) target.remove(existing);
    if (replaced != null) target.remove(replaced);
    final pane =
        shared ??
        TerminalPane(id: _nextPaneId++, machineId: machineId, agentId: agentId);
    final firstAgent = targetPanes.every((pane) => pane.agentId == null);
    targetPanes.insert(insertion.clamp(0, targetPanes.length), pane);
    // Never another account's harness: the tab's name is kept in this phone's state file (#5592).
    if (firstAgent &&
        target.name == Swarm.defaultName &&
        !isSharedMachine(machineId)) {
      final name = agent.name.trim();
      if (name.isNotEmpty) {
        target.name = name.length > 80 ? name.substring(0, 80) : name;
      }
    }
    if (replaced != null && !allPanes.contains(replaced)) {
      // Release just the desktop stream. The CLI agent process keeps running.
      unawaited(_detachSession(replaced, sendClose: true));
    }

    target.focusedPaneId = pane.id;
    target.zoomedPaneId = null;
    if (target == activeSwarm) selectedMachineId = machineId;
    _dismissedLinkPrompts.remove(machineId);
    machine.activeAgentId = agentId;
    _persistLayout();

    // Another account's machine is up or not as the backend last said; its window asks the owner
    // itself, and says when the owner is away ([_attachShared]).
    if (machine.nodeOnline == false && !isSharedMachine(machineId)) {
      machine.pendingOfflineAgentId = agentId;
      _quickenMachineReads();
      _startOfflineRetry(machine);
      notifyListeners();
      return;
    }
    if (!machine.terminalCapabilityAvailable) {
      notifyListeners();
      return;
    }
    machine.pendingOfflineAgentId = null;
    _stopOfflineRetry(machineId);
    notifyListeners();
    if (target == activeSwarm || pane.session != null) {
      await _attachSession(pane, intent: intent);
    }
  }

  /// How this phone introduces itself on `terminal_open`, so a desktop it
  /// displaces can say "(this phone) took control": the name given it in
  /// Settings, else the OS's, else its model — `core/device_name.dart` has the
  /// order and why `Platform.localHostname` ("localhost" on iOS) is not it.
  TerminalClientDescriptor phoneClientDescriptor() {
    return TerminalClientDescriptor(
      kind: 'phone',
      name: composePhoneName(
        override: phoneNameStore.value,
        device: NativeDeviceInfo.cached,
        userName: currentUser?.name,
      ),
    );
  }

  /// Open the stream for a tile that already knows what it wants.
  ///
  /// Separate from [assignAgentToPane] because a restored tile takes this path
  /// on its own, later, when its machine finally answers — the intent was
  /// settled at launch, and nothing about the selection should move again then.
  /// ⚠️ **Every session a person causes CLAIMS the terminal** — see
  /// [AttachIntent] and [_armOpen]: an arrival spares only a guest of a
  /// write-shared harness, and the polite open is a guess about where the
  /// thumb goes next ([warmAgentPane]).
  ///
  /// The phone used to ask politely and land on a read-only stream with a "Take
  /// control" band over it, which is what opening the app looked like whenever
  /// a desktop had the agent — a band, an empty terminal, and a press before a
  /// single key could be typed. A phone is picked up to type at an agent, so
  /// arriving IS the claim now; the desktop it displaces says who took it and
  /// has the same button back.
  Future<void> _attachSession(
    TerminalPane pane, {
    required AttachIntent intent,
  }) async {
    if (_disposed || !allPanes.contains(pane) || pane.session != null) return;
    final wantedAgentId = pane.agentId;
    if (wantedAgentId == null) return;
    if (isSharedMachine(pane.machineId)) return _attachShared(pane);
    if (kTypingTrace) typingEvent('switch: attaching a session to the pane');
    final machine = machineStates[pane.machineId];
    if (machine == null) return;
    if (machine.nodeOnline == false) return;
    if (!machine.terminalCapabilityAvailable) return;
    Agent? agent;
    for (final candidate in machine.agents) {
      if (candidate.id == wantedAgentId) {
        agent = candidate;
        break;
      }
    }
    if (agent == null || !agent.terminalAvailable) return;

    final terminal = TerminalSession(
      machineId: pane.machineId,
      agentId: agent.id,
      agentName: agent.name,
      engineId: agent.engine,
      scrollMemory: _scrollMemoryFor('${pane.machineId}/${agent.id}'),
      client: phoneClientDescriptor(),
      send: (type, payload) =>
          _sendTerminalFrame(pane.machineId, type, payload),
      sendBinary: (frame) => _sendTerminalBinary(pane.machineId, frame),
      marksPutsAvailable: () =>
          machineStates[pane.machineId]?.marksPutsAvailable ?? false,
      // What tells the open watchdog a SLOW machine from a gone one — see
      // [TerminalSession.lastHeardFromMachine]. Read off the connection the pane
      // already has, never one built for the asking.
      lastHeardFromMachine: () =>
          _heldConnection(pane.machineId)?.lastHeardFromMachineAt,
      // ⚠️ **A socket that has not finished its handshake is not a stalled one,
      // and forcing a reconnect on it destroys the dial that was about to
      // succeed.** `terminal_open` can now be sent very early — the agent and
      // the machine's capabilities both come from the cache, so a terminal is
      // built while the relay handshake is still in flight. That open gets no
      // `terminal_ready`, which looks exactly like a stalled stream, and the
      // recovery for a stalled stream is `forceReconnect()`: it tore down the
      // in-progress dial, the redial started over, and the launch spent an extra
      // two seconds showing `Attaching → Disconnected → Attaching → Live`.
      //
      // Reconnecting is right for a session that stalled on a connection that IS
      // up — the relay's cached upstream session going stale, which is what this
      // hook was written for. It is wrong before readiness, where there is
      // nothing to recover and the thing to do is wait: `_onConnectionStatus`
      // reattaches every pane the moment the handshake lands.
      onOpenStalled: () async {
        final machine = machineStates[pane.machineId];
        final connection = _conn(pane.machineId);
        if (machine == null || !connection.isReady) return false;
        await _dialAnew(machine, connection);
        return true;
      },
      // A live stream gone quiet on a socket that heard nothing from the machine either — see
      // [TerminalSession.onTransportSilent]. The socket held now, never one built for the asking:
      // a pane whose machine has no socket has nothing to redial.
      onTransportSilent: () {
        final machine = machineStates[pane.machineId];
        final connection = _heldConnection(pane.machineId);
        if (machine == null || connection == null) return false;
        return _redialStaleTransport(
          machine,
          connection,
          why: 'a terminal stream and its socket went quiet',
        );
      },
      // In a pocket this opens nothing, and the way back reattaches it; after the way back it is
      // the only thing that does at once — the agent sync's next list or push does, later
      // ([TerminalSession.onLeaseLapsed]).
      onLeaseLapsed: () {
        final machine = machineStates[pane.machineId];
        if (machine == null) return;
        _attachPendingPanes(machine, intent: AttachIntent.automatic);
      },
    )..sent = sentMessages;
    // ⚠️ **Opening IS taking, for everything a person does.** A page opened, swiped onto or
    // restored at launch claims the terminal, from anyone but a guest. What no person caused — a
    // machine coming back, the dial, a push, and the warm tile the pager builds ahead of the thumb,
    // which is a guess — asks politely and must not cost the desktop anything. See
    // [TerminalSession.takeover] and [warmAgentPane].
    _armOpen(terminal, pane.machineId, intent);
    pane.session = terminal;
    // Built in a pocket: no beat until the way back, as every other session ([handleAppPaused]).
    if (_pausedAt != null) _pocketTerminal(pane);
    // Back to an agent read a moment ago: its last screen, at once, until the stream's arrives.
    final keptKey = '${pane.machineId}/${agent.id}';
    final kept = _keptScreens.remove(keptKey);
    if (kept != null) {
      terminal.seedScreen(kept);
    } else {
      // Or its visible screen, kept when this run last left it — see [_keptScreenStore]. Nothing
      // from an earlier run: a launch's agent is the skeleton until its keyframe lands.
      final saved = _keptScreenStore?.read(keptKey);
      if (saved != null) terminal.seedSnapshot(saved);
    }
    terminal.addListener(notifyListeners);
    // The launch's held machines go once a terminal is live — see [_launchMachineId].
    if (_launchMachineId != null) _releaseOnFirstFrame(terminal);
    notifyListeners();
    // Wait for the pane's actual measured viewport before asking the daemon to open anything.
    // Sending the 80x24 fallback here used to make the daemon spawn the remote TTY (and render its
    // first keyframe) at that wrong size, which then had to be corrected by a resize round trip —
    // visible as the terminal's content briefly rendering narrow before snapping to full width. The
    // blank "Attaching…" placeholder already covers this measurement, which lands within a frame or
    // two of the panel mounting; `waitForViewportSize`'s own 2s timeout falls back to 80x24 only if
    // the pane genuinely never gets laid out.
    await terminal.open(waitForViewportSize: true);
  }

  Future<void> _detachSession(
    TerminalPane pane, {
    required bool sendClose,

    /// False where the screen must not outlive the stream: a sign-out, a reset, a deleted agent.
    bool keepScreen = true,
  }) async {
    final terminal = pane.session;
    pane.session = null;
    if (terminal != null) {
      terminal.removeListener(notifyListeners);
      if (keepScreen) _keepScreenOf(pane, terminal);
      if (sendClose) await terminal.close();
      terminal.dispose();
    }
    // Another account's agent: its window goes with its terminal, once the close has left on it.
    await _sharedAgents.close(pane);
  }

  /// [terminal]'s screen as the reader left it, for the next time [pane]'s agent opens in this run
  /// — see [_keptScreens], and [_keptScreenStore] for one opened again after those three have
  /// moved on. Another account's screen stays in [_keptScreens] only (#5592).
  void _keepScreenOf(TerminalPane pane, TerminalSession terminal) {
    final agentId = pane.agentId;
    if (agentId == null || !terminal.hasRenderedFrame) return;
    final key = '${pane.machineId}/$agentId';
    _keptScreens.remove(key);
    _keptScreens[key] = terminal.terminal;
    while (_keptScreens.length > _keptScreenLimit) {
      _keptScreens.remove(_keptScreens.keys.first);
    }
    if (!terminal.guest) _keepScreen(key, terminal);
  }

  // ── another account's agents (#5592) ────────────────────────────────────────────────────────────

  /// The most windows to other accounts' agents the phone holds at once, each a connection of its
  /// own to one of the account's computers: the pane shown longest ago gives its window up first,
  /// and opens it again when shown. A shared agent is never warmed ([warmAgentPane]).
  static const sharedWindowsMax = 4;

  late final _sharedAgents = SharedAgents(
    max: sharedWindowsMax,
    letGo: (pane) => _detachSession(pane, sendClose: true),
    onGone: _dropSharedChat,
  );

  /// Where [pane]'s window to another account's agent stands: null for the account's own agent,
  /// and for a pane whose window was let go to make room, which opens it again when shown.
  SharedWindowStatus? sharedWindowStatus(TerminalPane pane) =>
      _sharedAgents.statusOf(pane);

  /// Whether [pane]'s terminal on another account's agent may not be typed into: a read grant, a
  /// computer that carries it read only, write the owner took back, or no window live yet.
  bool sharedPaneReadOnly(TerminalPane pane) =>
      _sharedAgents.of(pane)?.readOnly ?? true;

  /// What [pane] says once its share ended: `Sharing ended` or `Access removed`.
  String? sharedEndedText(TerminalPane pane) => _sharedAgents.endedTextOf(pane);

  /// The Desktop's line for a shared pane whose owner is out of reach (`shared_harness_panel.dart`).
  static const _sharedAwayLine = 'Waiting for the owner to reconnect.';

  /// A connection of its own to one of the account's computers, for one shared pane: as the pool's
  /// reach them ([_ensurePool]), outside the pool, and isolated ([WsConn.isolated]).
  WsConn _dialShared(
    String machineId, {
    required FutureOr<void> Function(Map<String, dynamic> event) onEvent,
    required void Function(ConnectionStatus status) onStatus,
    required Future<void> Function(Uint8List localFrame) onBinary,
  }) => WsConn(
    wsBaseUrl: config.wsBaseUrl,
    autonomousEnv: _autonomousEnv,
    machineId: machineId,
    accessTokenProvider: _socketToken,
    clientBuild: kIsWeb || kUnderTest ? null : runningClientBuild,
    relayCodecs: viewer.relayCodecs,
    onAuthFailure: _signedOutAtRuntime,
    onEvent: onEvent,
    onStatus: onStatus,
    isolated: true,
  )..onBinaryFrame = onBinary;

  /// The account's own computers that may carry another account's harness, in the machine list's
  /// order: on, linked and none a team computer. Another account's machines are never in
  /// [machines] ([_applySharedMachines]).
  List<String> _carryingComputers() => [
    for (final machine in machines)
      if (machineStates[machine.machineId] case final state?
          when machine.sessionKind != 'team' &&
              state.nodeOnline == true &&
              !state.needsLink)
        machine.machineId,
  ];

  /// The grant [agentId] on another account's [machineId] is shared with this one under, as the
  /// shares last said.
  SharedHarness? _sharedGrant(String machineId, String? agentId) {
    for (final grant in _sharedStates[machineId]?.machine.shares ?? const []) {
      if (grant.agentId == agentId) return grant;
    }
    return null;
  }

  /// [_attachSession] for another account's agent, the Desktop native's way
  /// (`desktop/lib/sharing/shared_harness_panel.dart`): never the owner's machine, but a window of
  /// the pane's own through one of the account's computers, whose Share relay holds the observer
  /// socket ([SharedWindow]). Its session is built once the window is live, read only as the window
  /// then says ([_sharedWindowChanged]).
  Future<void> _attachShared(TerminalPane pane) async {
    final held = _sharedAgents.of(pane);
    if (held != null) {
      _sharedAgents.shown(pane);
      if (held.status == SharedWindowStatus.live) {
        await _openSharedSession(pane, held);
      }
      return;
    }
    final grant = _sharedGrant(pane.machineId, pane.agentId);
    if (grant == null) return;
    late final SharedWindow window;
    window = SharedWindow(
      ownerMachineId: pane.machineId,
      grant: grant,
      computers: _carryingComputers,
      dial: _sharedWindowDialForTest ?? _dialShared,
      onChanged: () => _sharedWindowChanged(pane, window),
      onFrame: (type, payload) async {
        if (type != _sharedChatEvents && type != _sharedChatGap) {
          await pane.session?.handleFrame(type, payload);
        } else if (identical(_sharedAgents.of(pane), window)) {
          // The agent's chat, never its terminal's.
          if (type == _sharedChatEvents) {
            _ingestSharedChat(pane, payload);
          } else {
            _sharedChatGapped(pane, payload);
          }
        }
      },
      onBinary: (frame) => _sharedBinary(pane, frame),
      askTerminal: () => _reopenSharedPane(pane),
      onShareChanged: () => _sharedShareChanged(pane, window),
    );
    await _sharedAgents.add(pane, window);
  }

  /// What [window]'s status does to [pane]'s terminal, as the Desktop's shared pane: live opens it,
  /// read only if the window says so; anything else keeps its screen and says why.
  void _sharedWindowChanged(TerminalPane pane, SharedWindow window) {
    if (_disposed || !identical(_sharedAgents.of(pane), window)) return;
    final terminal = pane.session;
    switch (window.status) {
      case SharedWindowStatus.live:
        if (terminal == null) {
          unawaited(_openSharedSession(pane, window));
        } else if (terminal.readOnly != window.readOnly) {
          // The owner took write back (`WRITE_REMOVED`), or a computer carries it otherwise than
          // the last: a session for what it allows now.
          _restartSharedSession(pane, window);
        } else {
          _reopenSharedPane(pane);
        }
        final agentId = pane.agentId;
        final chat = agentId == null
            ? null
            : chatConversations.sharedOf(pane.machineId, agentId);
        if (chat != null) _followSharedChat(window, chat);
      case SharedWindowStatus.ended:
        terminal?.transportLost(window.endedText!);
        _dropSharedChat(pane);
      case SharedWindowStatus.connecting ||
          SharedWindowStatus.ownerAway ||
          SharedWindowStatus.noComputer:
        terminal?.transportLost(_sharedAwayLine);
    }
    notifyListeners();
  }

  /// [pane]'s session on its live [window]: watching, and typing only once a person takes and the
  /// window says the grant may ([_armOpen]). Its screen is kept in memory only ([_keepScreenOf]).
  Future<void> _openSharedSession(
    TerminalPane pane,
    SharedWindow window,
  ) async {
    final agentId = pane.agentId;
    if (_disposed ||
        agentId == null ||
        pane.session != null ||
        !allPanes.contains(pane)) {
      return;
    }
    final key = '${pane.machineId}/$agentId';
    final terminal = TerminalSession(
      machineId: pane.machineId,
      agentId: agentId,
      agentName: window.grant.name,
      engineId: window.grant.engine,
      scrollMemory: _scrollMemoryFor(key),
      readOnly: window.readOnly,
      guest: true,
      takeover: false,
      send: window.sendFrame,
      sendBinary: (frame) async {
        final bytes = encodeTerminalLocal(frame);
        return bytes != null && await window.sendBinary(bytes);
      },
      onOpenStalled: window.forceReconnect,
      lastHeardFromMachine: () => window.lastHeardAt,
      onLeaseLapsed: () => _reopenSharedPane(pane),
    );
    pane.session = terminal;
    // Built in a pocket: no beat until the way back, as every other session ([handleAppPaused]).
    if (_pausedAt != null) _pocketTerminal(pane);
    final kept = _keptScreens.remove(key);
    if (kept != null) terminal.seedScreen(kept);
    // Before the page hears of the change: its bar reads [SharedWindow.terminalStopped].
    terminal.addListener(() => _sharedTerminalChanged(window, terminal));
    terminal.addListener(notifyListeners);
    notifyListeners();
    await terminal.open(waitForViewportSize: true);
  }

  /// What [terminal]'s change tells its [window] (Desktop `SharedTerminalWatch._update`): it runs,
  /// or the owner's machine answered that it does not — a stream it closed with a reason, a refused
  /// open (Desktop `sharedTerminalStopped`). A lost connection is no answer: the bar says
  /// Reconnecting for it. Anything else leaves the window's word as it was.
  void _sharedTerminalChanged(SharedWindow window, TerminalSession terminal) {
    switch (terminal.status) {
      case TerminalSessionStatus.controlling:
        window.terminalStopped = false;
      case TerminalSessionStatus.error when !terminal.lostWithTransport:
      case TerminalSessionStatus.closed when terminal.errorMessage != null:
        window.terminalStopped = true;
      default:
        break;
    }
  }

  /// Whether [pane]'s owner's terminal answered that it is not running, across the asks for it
  /// again ([SharedWindow.terminalStopped]).
  bool sharedTerminalStopped(TerminalPane pane) =>
      _sharedAgents.of(pane)?.terminalStopped ?? false;

  /// [pane]'s session again, as [window] now says it may type, on the same window: the stream the
  /// last one held went with what changed.
  void _restartSharedSession(TerminalPane pane, SharedWindow window) {
    final old = pane.session;
    pane.session = null;
    if (old != null) {
      old.removeListener(notifyListeners);
      _keepScreenOf(pane, old);
      old.dispose();
    }
    unawaited(_openSharedSession(pane, window));
  }

  /// [pane]'s stream opened again, politely, if it died on a live window: in front only, as every
  /// other reopen nobody asked for ([_attachPendingPanes]).
  void _reopenSharedPane(TerminalPane pane) {
    final terminal = pane.session;
    if (_pausedAt != null ||
        terminal == null ||
        _sharedAgents.of(pane)?.status != SharedWindowStatus.live) {
      return;
    }
    _armOpen(terminal, pane.machineId, AttachIntent.automatic);
    unawaited(terminal.reopen());
  }

  /// [_openPaneFor] for another account's agent: arriving opens again only a stream that died and
  /// takes nothing; a person's take takes, on a window that may type, as the own agent's take does.
  Future<void> _openSharedPaneFor(
    TerminalPane pane,
    AttachIntent intent,
  ) async {
    final terminal = pane.session;
    final window = _sharedAgents.of(pane);
    if (window == null) {
      // Ended with its share gone from the shares: so it stays, until the share is back.
      if (_sharedAgents.statusOf(pane) == SharedWindowStatus.ended &&
          _sharedGrant(pane.machineId, pane.agentId) == null) {
        return;
      }
      // Its window let go to make room, closed by a sign-out its pane outlived, or its share back:
      // from the start.
      await _restartSharedPane(pane);
      return;
    }
    if (terminal == null) {
      await _attachSession(pane, intent: intent);
      return;
    }
    _sharedAgents.shown(pane);
    if (intent != AttachIntent.takeControl) {
      _reopenSharedPane(pane);
      return;
    }
    if (window.status != SharedWindowStatus.live || terminal.readOnly) return;
    if (terminal.watching) {
      _armOpen(terminal, pane.machineId, intent);
      await terminal.reopen(force: true);
    } else if (terminal.status == TerminalSessionStatus.opening) {
      // Rides the open still out, as an own agent's take does.
      if (terminal.streamId == null) {
        _armOpen(terminal, pane.machineId, intent);
      }
    } else if (terminal.status != TerminalSessionStatus.controlling &&
        terminal.status != TerminalSessionStatus.resyncing) {
      _armOpen(terminal, pane.machineId, intent);
      await terminal.reopen();
    }
  }

  /// A person's `Retry` on [pane], whose share ended while its grant is still listed (desktop panel
  /// `_retry`): from the start. Nothing for a pane that has not ended, or whose grant is gone.
  Future<void> retrySharedPane(TerminalPane pane) async {
    if (sharedWindowStatus(pane) != SharedWindowStatus.ended ||
        _sharedGrant(pane.machineId, pane.agentId) == null) {
      return;
    }
    await _restartSharedPane(pane);
  }

  /// [pane] from the start, on a window for its grant as it stands now (desktop panel `_restart`).
  Future<void> _restartSharedPane(TerminalPane pane) async {
    await _detachSession(pane, sendClose: false);
    await _attachSession(pane, intent: AttachIntent.automatic);
  }

  /// The grant each shared window last saw in the shares, where it differs from the one it opened
  /// under ([SharedWindow.grant]).
  final _sharedGrantSeen = Expando<SharedHarness>('sharedGrantSeen');

  /// Each shared pane's window against its grant as the shares now say (desktop panel
  /// `didUpdateWidget`): a grant gone ends it; one whose id, owner key or permission changed since
  /// the shares were last read opens it again, but for write taken back from a window that reads
  /// already.
  ///
  /// ⚠️ **Against the last grant seen, not the one it opened under.** Write taken back, then the
  /// shares saying read, then write given back: against the open's grant the last read changed
  /// nothing, and the pane stayed View only.
  void _syncSharedPanes() {
    for (final pane in _sharedAgents.panes.toList()) {
      final window = _sharedAgents.of(pane)!;
      final was = _sharedGrantSeen[window] ?? window.grant;
      final grant = _sharedGrant(pane.machineId, pane.agentId);
      _sharedGrantSeen[window] = grant;
      if (grant == null) {
        // A share the carrying computer already said ended keeps its own word.
        if (window.status == SharedWindowStatus.ended) continue;
        appLog.info('share', 'pane: share gone from the shares');
        final text = sharedEndText('SHARING_ENDED');
        pane.session?.transportLost(text);
        unawaited(_sharedAgents.end(pane, text));
        continue;
      }
      final changed =
          grant.id != was.id ||
          grant.ownerPublicKey != was.ownerPublicKey ||
          grant.permission != was.permission;
      final readAlready =
          !grant.canWrite &&
          window.readOnly &&
          window.status == SharedWindowStatus.live;
      if (changed && !readAlready) {
        appLog.info('share', 'pane: share changed; opening it again');
        unawaited(_restartSharedPane(pane));
      }
    }
  }

  /// The carrying computer read [pane]'s share again on the owner's word, and it lets this account
  /// type now (#5035): the shares are read again, and a window read under a grant that still says
  /// write opens again, as write; the shares may say nothing new (desktop panel `_shareChanged`).
  ///
  /// Another account shapes that word, and each read costs the backend the whole shares list and
  /// may reopen the pane: the first word from an owner's computer in a minute acts at once, and later
  /// words that minute act once, at its end ([_sharesChangeMinutes]). The end's read is kept so
  /// that control given back inside a held-back minute still reopens the pane as write, within the
  /// minute and not at the 15-minute read.
  void _sharedShareChanged(TerminalPane pane, SharedWindow window) {
    if (_disposed || !identical(_sharedAgents.of(pane), window)) return;
    final minute = _sharesChangeMinutes[pane.machineId];
    if (minute == null) {
      _sharesChangeRead(pane.machineId, {pane: window});
    } else {
      if (minute.held.isEmpty) {
        appLog.info(
          'share',
          'pane: owner word capped; shares read at minute end',
        );
      }
      minute.held[pane] = window;
    }
  }

  /// How often an owner's computer's word ([_sharedShareChanged]) reads the shares, at most.
  static const _sharesChangeEvery = Duration(minutes: 1);

  /// Each owner's computer whose word read the shares within the last [_sharesChangeEvery], and
  /// the panes whose word it held back since. In memory only; a key is a shared pane's machine, so
  /// no more than the shares' 1,000 rows, and goes once its minute ends with nothing held.
  final Map<String, ({Timer timer, Map<TerminalPane, SharedWindow> held})>
  _sharesChangeMinutes = {};

  /// The shares read again for [owner]'s word, and each pane in [told] whose window reads under a
  /// grant that says write opens again; [owner]'s minute starts.
  void _sharesChangeRead(String owner, Map<TerminalPane, SharedWindow> told) {
    final held = <TerminalPane, SharedWindow>{};
    _sharesChangeMinutes[owner] = (
      timer: Timer(_sharesChangeEvery, () {
        _sharesChangeMinutes.remove(owner);
        if (held.isNotEmpty && !_disposed) _sharesChangeRead(owner, held);
      }),
      held: held,
    );
    api.sharesChanged();
    _rereadMachines();
    for (final MapEntry(key: pane, value: window) in told.entries) {
      if (!identical(_sharedAgents.of(pane), window)) continue;
      final grant = _sharedGrant(pane.machineId, pane.agentId);
      if (grant != null && grant.canWrite && window.readOnly) {
        unawaited(_restartSharedPane(pane));
      }
    }
  }

  /// The owners' minutes end with the account, or the app.
  void _forgetSharesChangeMinutes() {
    for (final minute in _sharesChangeMinutes.values) {
      minute.timer.cancel();
    }
    _sharesChangeMinutes.clear();
  }

  /// The owner's terminal output for [pane], from its window.
  Future<void> _sharedBinary(TerminalPane pane, Uint8List raw) async {
    final terminal = pane.session;
    if (terminal == null) return;
    final frame = decodeTerminalLocal(raw);
    if (frame == null) {
      terminal.transportLost('Binary terminal frame could not be decoded');
    } else if (terminal.streamId == frame.streamId) {
      await terminal.handleBinary(frame);
    }
  }

  // ── a shared agent's chat (#5676) ───────────────────────────────────────────────────────────────

  static const _sharedChatRead = 'observer_chat_read';
  static const _sharedChatSend = 'observer_chat_send';
  static const _sharedChatEvents = 'observer_chat_events';
  static const _sharedChatGap = 'observer_chat_gap';

  /// [pane]'s chat with another account's agent, read and followed through the pane's window and
  /// never the owner's machine: null unless the window is live, as there is nothing to read it on,
  /// and the page says what the window says instead. Held in memory only, and only while the
  /// window is ([_dropSharedChat]).
  ChatConversation? sharedChat(TerminalPane pane) {
    final window = _sharedAgents.of(pane);
    final agentId = pane.agentId;
    if (window == null ||
        agentId == null ||
        window.status != SharedWindowStatus.live) {
      return null;
    }
    final held = chatConversations.sharedOf(pane.machineId, agentId);
    if (held != null) return held;
    // Claude Code's or Codex's alone (the page's `_sharedChatEngines`), neither of which streams its text.
    final chat = chatConversations.openShared(
      pane.machineId,
      agentId,
      (before) => _readSharedChat(window, agentId, before),
    );
    // Read as it opens ([ChatConversations.openShared]): on this open.
    _sharedChatReadOn[chat] = window.opens;
    return chat;
  }

  /// The open of its window ([SharedWindow.opens]) each shared chat last read its newest page on.
  final _sharedChatReadOn = Expando<int>('sharedChatReadOn');

  /// [chat]'s newest page read again as [window] opens again, whatever was read before: each open is a new observer on
  /// the owner's machine, which follows the chat only from a read of its own and knows only the cursors it handed
  /// out. A change on the same open (`WRITE_REMOVED`) reads nothing.
  void _followSharedChat(SharedWindow window, ChatConversation chat) {
    if (window.status != SharedWindowStatus.live ||
        _sharedChatReadOn[chat] == window.opens) {
      return;
    }
    _sharedChatReadOn[chat] = window.opens;
    unawaited(chat.readNewest());
  }

  /// A page of [agentId]'s chat, asked of its owner through [window]. A carrying computer that
  /// does not say it passes it ([SharedWindow.chat]) is not asked: the notice names the computer
  /// to update, the person's own one from before shared chat ([SharedWindow.olderCarrier]) or the
  /// owner's. One that does answers UNSUPPORTED for an owner's computer from before it. Neither
  /// changes until the window opens again ([_followSharedChat]).
  Future<ChatHistoryPage> _readSharedChat(
    SharedWindow window,
    String agentId,
    String? before,
  ) async {
    if (!window.chat) {
      final older = window.olderCarrier;
      throw ChatUnavailable(
        computer: older == null
            ? null
            : machineStates[older]?.machine.displayName ?? 'your computer',
      );
    }
    final Map<String, dynamic> page;
    try {
      page = await window.request(_sharedChatRead, {
        'agentId': agentId,
        'before': ?before,
      });
    } catch (error) {
      appLog.info('share', 'chat: read failed (${_sharedChatLogCode(error)})');
      if (error is WsRequestFailure && error.code == 'UNSUPPORTED') {
        throw const ChatUnavailable();
      }
      rethrow;
    }
    final events = page['events'];
    if (events is! List) {
      throw const FormatException('$_sharedChatRead: no events');
    }
    final older = page['before'];
    return (
      events: [
        for (final event in events)
          if (event is Map) event.cast<String, dynamic>(),
      ],
      hasMore: page['more'] == true,
      oldestCursor: older is String ? older : null,
    );
  }

  /// [text] sent to [pane]'s shared agent through its window, as its chat: null once the owner took
  /// it, else the flash's words, the terminal's own for a refusal. Taking control first is the
  /// page's.
  Future<String?> sendSharedChat(TerminalPane pane, String text) async {
    try {
      final window = _sharedAgents.of(pane);
      final agentId = pane.agentId;
      if (window == null || agentId == null) {
        throw StateError('shared window not live');
      }
      // As a read ([_readSharedChat]): a carrying computer that does not pass chat is not asked.
      if (!window.chat) throw const ChatUnavailable();
      final answer = await window.request(_sharedChatSend, {
        'agentId': agentId,
        'content': text.trimRight(),
      });
      if (answer['ok'] != true) {
        throw const FormatException('$_sharedChatSend: no ok');
      }
      return null;
    } catch (error) {
      appLog.info('share', 'chat: not sent (${_sharedChatLogCode(error)})');
      return switch (error) {
        WsRequestFailure(code: 'VIEW_ONLY') => '✗ View only',
        WsRequestFailure(code: 'NOT_HELD') => '✗ Typing is paused',
        _ => '✗ not sent',
      };
    }
  }

  /// [pane]'s agent's live chat events from its window, into its chat if open; another agent's
  /// are dropped.
  void _ingestSharedChat(TerminalPane pane, Map<String, dynamic> payload) {
    final agentId = pane.agentId;
    final events = payload['events'];
    if (agentId == null || payload['agentId'] != agentId || events is! List) {
      return;
    }
    chatConversations.ingestShared(pane.machineId, agentId, [
      for (final event in events)
        if (event is Map) event.cast<String, dynamic>(),
    ]);
  }

  /// The guest's computer dropped a page or a push of [pane]'s agent's chat to the window's budget, and says so at most
  /// once a minute: its rows may miss what was dropped, so the newest page is read again and replaces them as it
  /// lands. Another agent's gap, or one for a chat not open, reads nothing.
  void _sharedChatGapped(TerminalPane pane, Map<String, dynamic> payload) {
    final agentId = pane.agentId;
    if (agentId == null || payload['agentId'] != agentId) return;
    final chat = chatConversations.sharedOf(pane.machineId, agentId);
    if (chat != null) unawaited(chat.readNewest());
  }

  /// [pane]'s window went or ended: its chat, another account's transcript, is let go of at once.
  void _dropSharedChat(TerminalPane pane) {
    final agentId = pane.agentId;
    if (agentId != null) chatConversations.dropShared(pane.machineId, agentId);
  }

  /// The shared chat codes the log may keep; another account shapes the rest.
  static const _sharedChatCodes = {
    'NOT_ALLOWED',
    'VIEW_ONLY',
    'NOT_HELD',
    'INVALID',
    'TOO_LARGE',
    'UNAVAILABLE',
    'BUSY',
    'UNSUPPORTED',
  };

  static String _sharedChatLogCode(Object error) => switch (error) {
    WsRequestFailure(:final code) when _sharedChatCodes.contains(code) => code,
    WsRequestTimeout() => 'no answer',
    // [SharedWindow.request]'s, unless live.
    StateError() => 'not live',
    ChatUnavailable() => 'not passed',
    FormatException() => 'bad answer',
    _ => 'other',
  };

  /// ⌘; — the pane focused before this one.
  ///
  /// tmux spells it the same way, and the reason it earns a key is that two
  /// agents at a time is the shape most work actually has: a thing being built
  /// and a thing being watched. Walking a list to get back to the other one is
  /// the wrong motion, and it gets longer as the grid fills.
  set _previousPaneId(int? value) => activeSwarm.previousPaneId = value;

  /// ⌘⏎ — one pane filling the grid, and back.
  ///
  /// The id is held rather than a flag, so a zoom SURVIVES the thing that
  /// usually breaks this: focus moving. Zoomed on tile 3 and then jumping to
  /// tile 5 shows tile 5 zoomed, which is what tmux does and what the eye
  /// expects; a boolean would have shown tile 3 while the focus was elsewhere.
  int? get zoomedPaneId => activeSwarm.zoomedPaneId;
  set zoomedPaneId(int? value) => activeSwarm.zoomedPaneId = value;

  /// Put pinned tiles back in their slots after the list moved under them.
  ///
  /// Lifted rather than swapped: after a close everyone has slid up one, and
  /// lifting the pinned tile back into its slot leaves that slide intact for
  /// every other tile. A swap would instead fling whichever tile inherited the
  /// slot to the far end of the grid — one close, two tiles moved, and only one
  /// of them explicable.
  ///
  /// A pin past the end of a shrunken grid is HELD, not dropped: the tiles that
  /// closed can come back, and forgetting the pin the moment the grid got small
  /// would quietly undo a choice the user never revisited.
  void _settlePins() {
    final pinned = panes.where((pane) => pane.pinnedSlot != null).toList()
      ..sort((a, b) => a.pinnedSlot!.compareTo(b.pinnedSlot!));
    for (final pane in pinned) {
      final want = pane.pinnedSlot!;
      if (want >= panes.length) continue;
      final at = panes.indexOf(pane);
      if (at == want) continue;
      panes.removeAt(at);
      panes.insert(want, pane);
    }
  }

  Future<void> closePane(int paneId, {bool persist = true}) async {
    final pane = panes.where((p) => p.id == paneId).firstOrNull;
    if (pane == null) return;
    // A warm tile was never something the person had open — see
    // [TerminalPane.warm] — so closing it is not something to offer undoing.
    if (pane.agentId != null && !pane.warm) {
      final machine = stateOf(pane.machineId);
      final agent = machine?.agents
          .where((a) => a.id == pane.agentId)
          .firstOrNull;
      _rememberClosed(
        ClosedAgent(
          pane,
          activeSwarm,
          historyId: 'closed-${_nextClosedHistoryId++}',
          name: agent?.name ?? pane.session?.agentName ?? pane.agentId!,
          machineName: machine?.machine.displayName ?? pane.machineId,
          engine: agent?.engine ?? pane.session?.engineId,
        ),
      );
    }
    activeSwarm.remove(pane);
    _settlePins();
    if (persist) _persistLayout();
    selectedMachineId = focusedPane?.machineId;
    notifyListeners();
    if (!allPanes.contains(pane)) await _detachSession(pane, sendClose: true);
  }

  /// The last screens of agents this phone closed, oldest first — shown the instant one is opened
  /// again, while its live stream attaches ([TerminalSession.seedScreen]). A few, not all: each holds
  /// its scrollback, up to 10,000 lines.
  final _keptScreens = <String, Terminal>{};
  static const _keptScreenLimit = 3;

  /// What the terminal view's scroll mirror knew of each agent opened most
  /// recently in this run — its rows, which of them scroll — so that a reopen,
  /// or a keyframe, does not fetch them again ([RemoteScrollMemory]). In memory
  /// only, as [_keptScreens] are, and cleared with them.
  final _scrollMemories = <String, RemoteScrollMemory>{};

  /// A few, not all — each holds up to two grids of 1,500 rows, about a
  /// kilobyte a row. Eight: the pager attaches the agents either side of the
  /// one on screen, and at four, going back to an agent a few swipes away
  /// found its rows already let go.
  static const _scrollMemoryLimit = 8;

  /// Every agent's scroll memory forgotten — this account's terminals' rows.
  void _forgetScrollMemories() {
    for (final memory in _scrollMemories.values) {
      memory.clear();
    }
    _scrollMemories.clear();
  }

  /// [key]'s scroll memory — `machineId/agentId` — made the most recent.
  RemoteScrollMemory _scrollMemoryFor(String key) {
    final memory = _scrollMemories.remove(key) ?? RemoteScrollMemory();
    _scrollMemories[key] = memory;
    while (_scrollMemories.length > _scrollMemoryLimit) {
      _scrollMemories.remove(_scrollMemories.keys.first)?.clear();
    }
    return memory;
  }

  /// The visible screens of the agents opened most recently in this run, in memory only — see
  /// [KeptScreenStore]. Where [_keptScreens] has no exact terminal for an agent (it holds three),
  /// this has the screen it showed. Null in tests that do not hand one over.
  final KeptScreenStore? _keptScreenStore;

  /// [terminal]'s screen into [_keptScreenStore] under [key], when it has a live one to keep.
  void _keepScreen(String key, TerminalSession terminal) {
    final store = _keptScreenStore;
    if (store == null) return;
    final snapshot = terminal.snapshotForKeeping();
    if (snapshot != null) store.put(key, snapshot);
  }

  /// [json] — one agent as the daemon sent it — into the machine cache's copy of [machine]'s list,
  /// for the next launch to draw from ([MachineCache.rememberAgent]). A harness NEW to that list is
  /// written out in a moment ([_saveMachineCacheSoon]); any other change waits for the app to leave
  /// the screen ([_keepMachineCache]).
  void _cacheAgentJson(MachineState machine, Map<String, dynamic> json) {
    final cache = _machineCache;
    if (cache == null) return;
    if (cache.rememberAgent(machine.machine.machineId, json)) {
      _saveMachineCacheSoon();
    }
  }

  /// When the machine cache goes out after a harness was added to or removed from it — see
  /// [_saveMachineCacheSoon].
  Timer? _machineCacheSaveTimer;
  static const _machineCacheSaveDelay = Duration(seconds: 3);

  /// Write the machine cache in [_machineCacheSaveDelay], not only when the app leaves the screen.
  ///
  /// ⚠️ **For a harness made or deleted — not for every push.** The background write
  /// ([_keepMachineCache]) is the one that matters, and it is enough for everything else: a status, a
  /// title, a branch drawn a run late costs nothing, the machine's list replaces it a second in.
  /// A harness missing from the list costs the launch that reopens it its whole head start (the
  /// terminal waits for that list — see [MachineCache.rememberAgent]), and an app closed without
  /// passing through the background — killed from a debugger, or crashed — would lose it. Made
  /// rarely and by hand, so writing for each is a few writes an hour; the delay lets the pushes
  /// that follow a creation (its name, its terminal coming up) land in the same write. Not
  /// re-armed by them: the first change starts the clock.
  void _saveMachineCacheSoon() {
    if (_machineCacheSaveTimer != null || _disposed) return;
    _machineCacheSaveTimer = Timer(_machineCacheSaveDelay, _keepMachineCache);
  }

  /// The machine cache written out if anything in it changed since it last was — the agents this
  /// run learned one at a time, between lists ([MachineCache.hasUnsaved]). Called as the app leaves
  /// the screen ([handleAppPaused], [handleAppInactive]) and by [_saveMachineCacheSoon]. Never
  /// awaited, and nothing when nothing changed: an idle run writes nothing.
  void _keepMachineCache() {
    _machineCacheSaveTimer?.cancel();
    _machineCacheSaveTimer = null;
    final cache = _machineCache;
    if (cache == null || _disposed) return;
    // Nothing learned, and the launch record already names the machine the next launch reopens:
    // nothing to write. A person who moved to another machine's agent since is a launch record
    // to rewrite, even with every list unchanged.
    if (!cache.hasUnsaved &&
        !cache.launchRecordStale(lastOpenedAgent.current?.machineId)) {
      return;
    }
    // Signed out, or not yet signed in: the file is the account's, and [logout] clears it.
    if (status != AppStatus.authenticated) return;
    // A list not there to write would write the cache EMPTY — every machine gone from the next
    // launch's warm start. The fetch that fills it saves on landing anyway.
    if (machines.isEmpty) return;
    _writeMachineCache(cache);
  }

  Future<void> _closeAllPanes({bool persist = true}) async {
    // Everything closing at once is a sign-out or a reset: nothing of it is kept
    // ([_detachSession]'s `keepScreen`).
    _keptScreens.clear();
    _forgetScrollMemories();
    final open = allPanes.toList();
    for (final swarm in swarms) {
      swarm.panes.clear();
      swarm.focusedPaneId = null;
      swarm.zoomedPaneId = null;
    }
    for (final pane in open) {
      await _detachSession(pane, sendClose: true, keepScreen: false);
    }
    if (persist) _persistLayout();
  }

  int _layoutRevision = 0;

  Future<void> flushPaneLayout() =>
      _paneLayout?.flushSwarms() ?? Future<void>.value();

  void _persistLayout() {
    _draftSwarmReturns.removeWhere((id, _) {
      final swarm = swarms.where((swarm) => swarm.id == id).firstOrNull;
      return swarm == null ||
          swarm.panes.isNotEmpty ||
          swarm.name != Swarm.defaultName;
    });
    _layoutRevision++;
    final saved = swarms.where((swarm) => !isDraftSwarm(swarm.id)).toList();
    if (saved.isEmpty) return;
    final savedActive = isDraftSwarm(activeSwarmId)
        ? _draftSwarmReturns[activeSwarmId]
        : activeSwarmId;
    unawaited(
      _paneLayout?.saveSwarms(
        saved,
        saved.any((swarm) => swarm.id == savedActive)
            ? savedActive!
            : saved.last.id,
      ),
    );
  }

  /// Rebuild the grid from disk as INTENT only — the tiles appear immediately,
  /// each saying which machine it is waiting for, and attach themselves as
  /// their machines answer.
  ///
  /// The tiles cannot wait for the machines: machines answer in an order this
  /// side does not decide, a restored grid commonly spans two of them, and one
  /// being slow or offline must not hold the others blank.
  Future<void> _restorePaneLayout() async {
    final store = _paneLayout;
    if (store == null) return;
    final initialSwarm = activeSwarm;
    final revision = _layoutRevision;
    final saved = await store.loadSwarms();
    if (_disposed || revision != _layoutRevision) return;
    if (saved != null &&
        allPanes.isEmpty &&
        swarms.length == 1 &&
        activeSwarm == initialSwarm) {
      final restored = <Swarm>[];
      final pool = <String, TerminalPane>{};
      for (final raw in (saved['swarms'] as List).take(maxSwarms)) {
        if (raw is! Map || raw['id'] is! String || raw['panes'] is! List) {
          continue;
        }
        final id = raw['id'] as String;
        if (id.isEmpty || restored.any((s) => s.id == id)) continue;
        final swarm = Swarm(
          id: id,
          name:
              raw['name'] is String && (raw['name'] as String).trim().isNotEmpty
              ? (raw['name'] as String).substring(
                  0,
                  (raw['name'] as String).length.clamp(0, 80),
                )
              : Swarm.defaultName,
        );
        for (final item in (raw['panes'] as List).take(deskMaxPanes)) {
          final entry = PaneLayoutEntry.fromJson(item);
          if (entry == null) continue;
          final key = '${entry.machineId}\u0000${entry.agentId}';
          final pane = pool.putIfAbsent(
            key,
            () => TerminalPane(
              id: _nextPaneId++,
              machineId: entry.machineId,
              agentId: entry.agentId,
            )..pinnedSlot = entry.pinnedSlot,
          );
          if (!swarm.panes.contains(pane)) {
            swarm.panes.add(pane);
            if (entry.pinnedSlot != null) {
              swarm.pinnedSlots[pane.id] = entry.pinnedSlot!;
            }
          }
        }
        int? paneAt(Object? index) =>
            index is int && index >= 0 && index < swarm.panes.length
            ? swarm.panes[index].id
            : null;
        swarm.focusedPaneId =
            paneAt(raw['focus']) ?? swarm.panes.firstOrNull?.id;
        swarm.zoomedPaneId = paneAt(raw['zoom']);
        swarm.previousPaneId = paneAt(raw['previousFocus']);
        restored.add(swarm);
      }
      if (restored.isNotEmpty) {
        // Older builds saved multiple unused start pages. Retain the selected
        // one when possible; custom names and real work stay intact.
        final starters = restored.where((swarm) => swarm.isEmptyStarter);
        final starter =
            starters
                .where((swarm) => swarm.id == saved['activeId'])
                .firstOrNull ??
            starters.firstOrNull;
        final hadDuplicateStarters = starters.length > 1;
        if (hadDuplicateStarters) {
          restored.removeWhere(
            (swarm) => swarm.isEmptyStarter && swarm != starter,
          );
        }
        swarms
          ..clear()
          ..addAll(restored);
        _activeSwarmId = restored.any((s) => s.id == saved['activeId'])
            ? saved['activeId'] as String
            : restored.first.id;
        while (swarms.any((s) => s.id == 'swarm-$_nextSwarmId')) {
          _nextSwarmId++;
        }
        _autoPickedAgent = true;
        if (hadDuplicateStarters) _persistLayout();
        notifyListeners();
        return;
      }
    }
    if (allPanes.isNotEmpty ||
        swarms.length != 1 ||
        activeSwarm != initialSwarm) {
      return;
    }
    final entries = await store.load();
    if (_disposed || revision != _layoutRevision) return;
    if (entries.isEmpty) return;
    for (final entry in entries) {
      panes.add(
        TerminalPane(
          id: _nextPaneId++,
          machineId: entry.machineId,
          agentId: entry.agentId,
        )..pinnedSlot = entry.pinnedSlot,
      );
    }
    // The saved order already puts everything where it was left, so this is
    // only a repair: a layout whose file was hand-edited, or trimmed by the
    // pane ceiling on the way in, can arrive with a pinned tile off its slot.
    _settlePins();
    focusedPaneId = panes.first.id;
    // A restored grid IS the choice of what to open, so the first-run
    // convenience must not also fire and add a fifth agent nobody asked for.
    _autoPickedAgent = true;
    notifyListeners();
  }

  /// Attach any tile of this machine that is still waiting.
  ///
  /// Called after every load rather than once, because the three things
  /// [_attachSession] insists on — the agent exists, it has a tmux terminal,
  /// and the machine's terminal protocol has been negotiated — become true at
  /// different moments, and a machine that goes away and returns has to be able
  /// to re-arrive at them.
  void _attachPendingPanes(
    MachineState machine, {
    bool retryExisting = true,
    required AttachIntent intent,
  }) {
    // Nobody asked on this phone, and this machine's CLI cannot open a terminal
    // without taking it from whoever has it — so it opens nothing.
    if (intent == AttachIntent.automatic &&
        !machine.terminalNoTakeoverAvailable) {
      return;
    }
    // In a pocket nobody asked either, and a stream opened there sends no heartbeat
    // ([TerminalSession.pocket]): the daemon would close it 30 s later, and the next push (or the
    // close itself, [TerminalSession.onLeaseLapsed]) open it again, on and on. This guards only
    // this reattach, the one pushes repeat. The other automatic opens (a machine's recovery after
    // it was away, a device showing an agent, a session reopening its own stream) are one-shot: a
    // stream one of them opens in a pocket expires once and stays closed. The way back opens what
    // is waiting ([_resumeBackgroundPolls]).
    if (intent == AttachIntent.automatic && _pausedAt != null) return;
    final machineId = machine.machine.machineId;
    for (final pane in allPanes.toList()) {
      if (!panes.contains(pane) && pane.session == null) continue;
      if (pane.machineId != machineId) continue;
      // Navigation may mount a new view; it must never retry a retained stream
      // or discard its output while the machine is unavailable.
      if (!retryExisting && pane.session != null) continue;
      if (!_paneNeedsAttach(pane)) continue;
      // Covers a tile that never attached AND one holding a stream the machine
      // lost. Only the first used to be covered, and the second is why a
      // reconnect left every tile but one frozen on "restoring terminal…":
      // recovery ran off pendingOfflineAgentId, which is a single slot, so it
      // could only ever promise restoration to one of them.
      unawaited(_reattachPane(pane, intent: intent));
    }
  }

  /// Whether this tile is showing something that is not a working terminal.
  ///
  /// `takenOver` is deliberately absent. A stream someone else claimed is only
  /// reopened when a person asks for it — see [selectAgent], which is reached
  /// from the tile's own retry button. Doing it automatically would have two
  /// windows trading one terminal back and forth for as long as both stayed
  /// open.
  bool _paneNeedsAttach(TerminalPane pane) {
    if (pane.agentId == null) return false;
    final session = pane.session;
    if (session == null) return true;
    return switch (session.status) {
      TerminalSessionStatus.error || TerminalSessionStatus.closed => true,
      _ => false,
    };
  }

  /// Reopen a dead stream in its existing session, keeping its rendered output.
  /// An already-lost stream needs no close addressed to its previous owner.
  ///
  /// ⚠️ **An automatic reattach lowers the claim too.** One armed for an open that never answered
  /// (its socket dropped, the open failed or timed out) is still up on the dead session, and this
  /// reopen, which nobody at the phone asked for, took a desktop's terminal with it.
  Future<void> _reattachPane(
    TerminalPane pane, {
    AttachIntent intent = AttachIntent.person,
  }) async {
    if (!_canAttachPane(pane)) return;
    final session = pane.session;
    if (session == null) {
      await _attachSession(pane, intent: intent);
    } else {
      _armOpen(session, pane.machineId, intent);
      await session.reopen();
    }
  }

  bool _canAttachPane(TerminalPane pane) =>
      !_disposed &&
      allPanes.contains(pane) &&
      _canAttachAgent(pane.machineId, pane.agentId);

  /// Whether a terminal for this agent could be opened right now, whether or not a pane holds it.
  bool _canAttachAgent(String machineId, String? agentId) {
    final machine = machineStates[machineId];
    return machine != null &&
        machine.nodeOnline != false &&
        machine.terminalCapabilityAvailable &&
        !(machine.isRemote && machine.needsLink) &&
        machine.agents.any((a) => a.id == agentId && a.terminalAvailable);
  }

  /// Resolve a dial agent to the machine that owns it.
  ///
  /// New CLIs state the machine explicitly. Older CLIs only sent an agent id;
  /// that is safe to retain only when the current snapshots contain exactly
  /// one matching machine. The websocket carrying the event is always the
  /// local daemon and is therefore not evidence that the agent is local.
  String? _dialFocusMachine(Map<String, dynamic> payload, String agentId) {
    final explicitMachineId = payload['machineId'];
    if (explicitMachineId is String && explicitMachineId.isNotEmpty) {
      final state = machineStates[explicitMachineId];
      if (state == null ||
          !state.agents.any((candidate) => candidate.id == agentId)) {
        return null;
      }
      return explicitMachineId;
    }

    String? match;
    for (final entry in machineStates.entries) {
      if (!entry.value.agents.any((candidate) => candidate.id == agentId)) {
        continue;
      }
      if (match != null) return null; // Ambiguous legacy event: do not guess.
      match = entry.key;
    }
    return match;
  }

  /// One event from [machineId], as its socket's frames reach [_handleEvent]. A connection the app did not dial
  /// ([connectionForTest]) is never wired to [_handleEvent]: one that tells its own events, as the sample's computers do,
  /// tells them here.
  @protected
  Future<void> machineEvent(String machineId, Map<String, dynamic> event) =>
      _handleEvent(machineId, event);

  Future<void> _handleEvent(
    String machineId,
    Map<String, dynamic> event,
  ) async {
    final machine = machineStates[machineId];
    if (machine == null) return;
    final type = event['type'] as String? ?? '';
    final payload = (event['payload'] as Map<String, dynamic>?) ?? {};
    // Only terminal protocol frames visit the session pool. Heartbeats, dial
    // scroll and discovery events must not await every retained terminal.
    // Each session still sees terminal frames: ready replies match their own
    // request/agent, while transport errors must reach the whole machine.
    if (type.startsWith('terminal_')) {
      for (final pane in panesFor(machineId).toList()) {
        await pane.session?.handleFrame(type, payload);
      }
      return;
    }
    if (SessionPreviewStore.eventTypes.contains(type)) {
      _ingestPreview(machine, event, type, payload);
      if (type == 'user_message') {
        final agentId = _eventAgentId(machine, event, payload);
        final said = payload['content'];
        if (agentId != null && said is String) {
          sentMessages.lineHeard(
            machineId,
            agentId,
            said,
            replay: event['replay'] == true,
          );
        }
      }
      // Content belongs to the preview's notifier. It must not invalidate the
      // whole app for every token or tool event.
      if (type != 'turn_started' && type != 'turn_ended') return;
    }
    switch (type) {
      // ── the dial, over the cable, forwarded by the local daemon ──────────────────────────────────
      // Local-only frames (backend.sendLocal in the harness CLI): they describe a hand at THIS desk, so
      // they never reach the cloud web audience, who may be sitting at another computer entirely.
      case 'dial_status':
        // The dial came, went, or started taking an update. Its own notifier —
        // see [dial] — so nothing else in the window rebuilds for it.
        dial.apply(DialStatus.fromJson(payload));
        return;
      case 'dial_scroll':
        // Straight through, including the reports carrying no travel — the ends of a stroke are the point
        // of the message. The window does no arithmetic here; the terminal that owns the scrollback does.
        final phase = switch (payload['phase']) {
          'down' => 0,
          'up' => 2,
          _ => 1,
        };
        activeTerminal?.scroll(
          phase,
          (payload['dy'] as num?)?.round() ?? 0,
          (payload['velocity'] as num?)?.round() ?? 0,
        );
        return;
      case 'device_focus':
        unawaited(ensureDeviceFocus(payload));
        break;
      case 'dial_focus':
        // Turning the dial to an agent brings that agent's terminal up here — the ordinary selection
        // path, the same one a click on the rail takes, failing the same way for a missing terminal,
        // an offline machine or an unknown id.
        //
        // It used to carry an `edge` for an agent with no tile, naming which end of the desk the
        // carousel had walked off so a tile could be replaced there. The carousel walks only open
        // panes now, so every focus it sends is about a pane that already exists.
        final agentId = payload['agentId'];
        if (agentId is String && agentId.isNotEmpty) {
          final targetMachineId = _dialFocusMachine(payload, agentId);
          if (targetMachineId != null) {
            unawaited(selectAgentFromDial(targetMachineId, agentId));
          }
        }
        break;
      case 'dial_swarm':
        // The dial picked a swarm from its own list. The ordinary switch, exactly as ⌘] or a click on
        // the tab: the desk changes, `_persistLayout` re-describes it, and the dial's ring and swarm
        // line follow from that — nothing is answered to the dial directly.
        final swarmId = payload['swarmId'];
        if (swarmId is String && swarmId.isNotEmpty) selectSwarm(swarmId);
        break;
      case 'device_keys_changed':
        // The account's device key log grew: read and verify it from this phone's head.
        // Arrives once per machine socket, like desk_changed; concurrent reads share one.
        unawaited(_deviceLog?.refresh());
        return;
      case 'machines_changed':
        // The account's machine list changed somewhere: a machine created, renamed or deleted. The
        // payload is only a reason; the list itself is read again (once per machine socket it
        // arrives on: concurrent reads share one). `harness_shares`: a harness was shared with
        // this account or taken back, so that read reads the shares too, not 15 minutes later.
        if (payload['reason'] == 'harness_shares') api.sharesChanged();
        _rereadMachines();
        return;
      case 'desk_changed':
        // The account's tabs changed — in a window on some computer, or on
        // another phone. The frame carries only the revision; the document
        // itself is fetched, so a burst of edits collapses into one read.
        //
        // ⚠️ It arrives once per MACHINE this phone is connected to (the backend
        // has no per-phone socket to send it on, so it rides each machine's —
        // `lib/webWs.ts`). [PhoneDesk.noticeRevision] is what makes four
        // machines mean one GET.
        _desk.noticeRevision(payload['revision']);
        // Also what a change of the account's experiments says, as revision 0 (backend/src/routes/experimentalSettings.ts).
        _automaticSwitch?.changedElsewhere();
        return;
      case 'zoo_changed':
        // The account's daemons and eggs changed — an egg earned on a computer,
        // a hatch or a pair switch on another client. Once per machine, like
        // `desk_changed`; [ZooClient.noticeRevision] makes that one GET.
        zoo.noticeRevision(payload['revision']);
        return;
      case 'node_status':
        final online = payload['online'] == true;
        if (!online) _parkUntilOnline(machine);
        await _applyNodeStatus(machine, online);
        break;
      case 'machines_status':
        // Read only to wake a parked socket, and nothing else changed here: no redraw.
        _wakeMachinesBackOnline(payload['statuses']);
        return;
      case 'machine_select_error':
        if (payload['error'] == 'NOT_YOUR_MACHINE') {
          // Removed from the account, or no longer shared with it: no redial brings it back, and
          // its socket has stopped (WsConn._selectRefused). The account's list is read again so the
          // machine leaves the list, its tabs and the cache it came from. Prod, 2026-10-28: a laptop
          // removed in September was still selected every ~7 s.
          _lastError =
              '${machine.machine.displayName} is no longer on your account.';
          _lastErrorRetryable = false;
          unawaited(refreshMachines());
        } else {
          _lastError =
              'Machine selection failed: ${payload['error'] ?? 'unknown error'}';
          _lastErrorRetryable = true;
        }
        machine.connectionStatus = ConnectionStatus.disconnected;
        break;
      case 'agent_synced':
        final raw = payload['agent'];
        if (raw is Map) {
          try {
            final json = Map<String, dynamic>.from(raw);
            final agent = Agent.fromJson(json);
            final changed = _upsertAgent(machine, agent, json: json);
            if (agent.terminalAvailable) {
              // A pane created before this agent's terminal was verified is still sitting on
              // "Attaching…" with no session — nothing else re-checks it once agentLoadStatus is
              // already `loaded`, so this push is the only signal that it can attach now.
              // A push about an agent synced elsewhere.
              _attachPendingPanes(machine, intent: AttachIntent.automatic);
              // ⚠️ **No redraw for a push that changed nothing**, which is most of them: the
              // machine re-sends every agent it has every five minutes (its reconcile), and a
              // fleet of eighty was eighty redraws of every screen in two seconds — under
              // somebody typing. An attach started above redraws for itself when it lands.
              if (!changed) return;
            } else {
              // ⚠️ **Kept, not removed — the desktop's rule.** This is how a STOP arrives
              // (`publishStoppedAgent` pushes the agent with `status: 'stopped'`), and also how an
              // agent looks for a moment while its pane is re-verified. Removing it here made
              // stopped work vanish from the phone until the next full reload, so there was no row
              // left to resume. `agent_deleted` is what removes an agent; this only lets go of the
              // streams, which have no terminal behind them any more.
              var detached = false;
              for (final pane in panesFor(machine.machine.machineId).toList()) {
                if (pane.agentId != agent.id) continue;
                // `_detachSession` redraws nothing itself — the redraw below is this one's.
                if (pane.session != null) detached = true;
                await _detachSession(pane, sendClose: false);
              }
              if (!changed && !detached) return;
            }
          } catch (_) {
            unawaited(_loadMachineData(machine, force: true));
          }
        } else {
          unawaited(_loadMachineData(machine, force: true));
        }
        break;
      case 'agent_created':
        final raw = payload['agent'];
        if (raw is Map && raw['terminal'] is Map) {
          try {
            final json = Map<String, dynamic>.from(raw);
            final agent = Agent.fromJson(json);
            _upsertAgent(machine, agent, json: json);
            // Same reattach as `agent_synced` above — a pane can be waiting on this exact agent
            // (e.g. one this window's own New Agent dialog just opened) with no session yet.
            // A push about an agent created elsewhere.
            _attachPendingPanes(machine, intent: AttachIntent.automatic);
          } catch (_) {
            unawaited(_loadMachineData(machine, force: true));
          }
        } else {
          unawaited(_loadMachineData(machine, force: true));
        }
        break;
      case 'agent_renamed':
        final agentId = _eventAgentId(machine, event, payload);
        final name = payload['name'];
        if (agentId != null && name is String) {
          // ⚠️ **No redraw for a name it already has.** A machine coming back online re-sends
          // `agent_renamed` for every agent it holds — eighty in one second, measured — and each
          // one redrew every screen.
          if (!_renameAgent(machine, agentId, name)) return;
        } else {
          unawaited(_loadMachineData(machine, force: true));
        }
        break;
      case 'agent_deleted':
        final agentId = _eventAgentId(machine, event, payload);
        if (agentId != null) {
          await _removeAgent(machine, agentId);
          // A stopped one's text waits for it to be resumed.
          if (payload['retained'] != true) {
            sentMessages.agentGone(machineId, agentId);
            agentVoices.agentGone(machineId, agentId);
          }
        }
        // ⚠️ **`retained` is a stop, not a deletion — the desktop's rule.** The
        // daemon's `forgetSession` ends the live agent and keeps its work as a
        // stopped harness in the same breath, and says only this; the stopped
        // row is in the next `agents_list` (`includeStopped`), never in a push.
        // Without the read the harness vanished from the phone until the
        // next sync tick — the one row somebody opens to resume it.
        if (agentId == null || payload['retained'] == true) {
          unawaited(_loadMachineData(machine, force: true));
        }
        break;
      // An agent stopped and is waiting on the person. Over the relay since
      // 2026-10-21 (cli core/questions.ts `sendRemote`); a daemon from before
      // shaped it for the dial and its own computer only, so it never came
      // down this wire.
      case 'commander_question':
        final agentId = _eventAgentId(machine, event, payload);
        if (agentId != null) {
          final asked = PendingQuestion.fromPayload(
            machineId: machineId,
            agentId: agentId,
            payload: payload,
            now: DateTime.now(),
          );
          if (asked != null) {
            sentMessages.questionAsked(machineId, agentId, asked.requestId);
            // The daemon re-announces an open question after a reconnect, and
            // on attaching to a turn that was already mid-dialog. Keep the
            // original clock in that case: this is the same wait continuing,
            // and restarting it would make a long block look new.
            final known = machine.blockedAgents[agentId];
            machine.blockedAgents[agentId] =
                known != null && known.sameAs(asked)
                ? asked.withSince(known.since)
                : asked;
            // The line's list came before this and could not tell the turn it is asked in ([_readWork]).
            if (asked.dialog == null &&
                machine._work.unknown.contains(agentId)) {
              machine.failedTurnAgents.remove(agentId);
              _markAgentProcessing(machine, agentId);
            }
            // Whether it is NEWS is the announcer's to say, not [known]'s:
            // `blockedAgents` lets go of a question at its turn's end too, and
            // the daemon may say the same one again — see
            // `notify/question_notice.dart`.
            _announceQuestion(machine, asked);
          }
        }
        break;
      // It stopped being on screen — answered here, in the pane by hand, on
      // another window, or on the dial. Whoever got there first, everyone else
      // is told to stop drawing it.
      case 'commander_question_close':
        final requestId = payload['requestId'];
        // By the request first: once the agent moved conversation (a `/clear`), the frame names the one it left.
        final agentId =
            machine.blockedAgents.values
                .where((asked) => asked.requestId == requestId)
                .firstOrNull
                ?.agentId ??
            _eventAgentId(machine, event, payload);
        if (agentId != null) {
          sentMessages.questionClosed(machineId, agentId, requestId);
          final open = machine.blockedAgents[agentId];
          // Only if it is the one being closed: a stale close must not wipe the
          // question that replaced it when a dialog advanced to its next page.
          if (open != null &&
              (requestId is! String ||
                  requestId.isEmpty ||
                  open.requestId == requestId)) {
            _questionGone(machine, agentId);
          }
          agentNotices.questionClosed((
            machineId: machine.machine.machineId,
            agentId: agentId,
          ), requestId: requestId is String ? requestId : null);
        }
        break;
      // Which questions the machine has open at all, said as an app connects,
      // after each one still open (cli core/questions.ts `reannounceRemote`).
      // One held here and not among them was answered while the phone was away.
      case 'commander_questions_open':
        final requestIds = payload['requestIds'];
        if (requestIds is! List) return;
        final open = requestIds.whereType<String>().toSet();
        for (final asked in machine.blockedAgents.values.toList()) {
          if (!open.contains(asked.requestId)) {
            _questionGone(machine, asked.agentId);
          }
        }
        agentNotices.questionsOpen(machine.machine.machineId, open);
        sentMessages.questionsOpen(machineId, open);
        break;
      case 'turn_started':
      case 'turn_heartbeat':
        var changed = false;
        final agentId = _eventAgentId(machine, event, payload);
        if (agentId != null) {
          machine.agentActivityAt[agentId] = DateTime.now();
          changed = _markAgentProcessing(machine, agentId);
          // Only a START opens a stats turn, for the reason above: a heartbeat
          // is a turn already under way, and counting one would report an agent
          // this app merely reconnected to as work somebody just asked for.
          if (type == 'turn_started') {
            stats.onTurnStarted(
              _turnActivityKey(machine.machine.machineId, agentId),
            );
            final asked = switch (payload['userMessage']) {
              final String asked => asked,
              _ => '',
            };
            // Live work, not a reconnect's replay: a harness resumed from here is back.
            if (event['replay'] == true) {
              sentMessages.lineHeard(machineId, agentId, asked, replay: true);
            } else {
              machine._turnRead(agentId);
              machine.failedTurnAgents.remove(agentId);
              sentMessages.turnStarted(machineId, agentId, asked);
              agentNotices.turnStarted((
                machineId: machine.machine.machineId,
                agentId: agentId,
              ));
              productResumes.worked(
                _turnActivityKey(machine.machine.machineId, agentId),
              );
            }
          } else {
            // Of a turn whose start may never have been told.
            machine.failedTurnAgents.remove(agentId);
            sentMessages.worked(machineId, agentId);
          }
        } else {
          final sessionId = _eventSessionId(event, payload);
          if (sessionId != null) {
            changed = machine.pendingProcessingSessions.add(sessionId);
          }
        }
        // Renew the watchdog on every heartbeat, but redraw only when the
        // agent first becomes busy. Expiry and turn end publish separately.
        if (!changed) return;
        break;
      case 'message_outcome':
        sentMessages.outcome(machineId, payload);
        return;
      case 'turn_ended':
        onTurnEnded?.call(machine.machine.machineId);
        final agentId = _eventAgentId(machine, event, payload);
        if (agentId != null) {
          final replay = event['replay'] == true;
          sentMessages.turnEnded(machineId, agentId, replay: replay);
          if (!replay) {
            sentMessages.rested(machineId, agentId, AgentRest.ended);
          }
          // The answer just landed — the moment a recency sort should follow.
          machine.agentActivityAt[agentId] = DateTime.now();
          machine._work.turnOver(agentId);
          // As the computer's own count has it (cli/src/lib/harnessMonitor.ts): a helper's end and a replayed one say
          // nothing of this turn, and a turn the person stopped did not fail.
          // A failed end is the computer's flag, never words (#6170), aborted too where no recap follows it; a stopped one
          // carries none.
          if (event['subagent'] != true && event['replay'] != true) {
            machine._turnRead(agentId);
            if (payload['error'] == true) {
              machine.failedTurnAgents.add(agentId);
            } else {
              machine.failedTurnAgents.remove(agentId);
            }
          }
          _cancelTurnActivity(
            machine.machine.machineId,
            agentId,
            keepDialog: true,
          );
          _announceTurnEnd(machine, agentId, event, payload);
        } else {
          final sessionId = _eventSessionId(event, payload);
          if (sessionId != null) {
            machine.pendingProcessingSessions.remove(sessionId);
          }
        }
        break;
      // The recap that follows a turn's end. Nothing here draws it: it says
      // how loudly that end tells.
      case 'turn_summary':
        _announceTurnTier(machine, event, payload);
        return;
      // A program in a harness's pane opened a page (Claude Code's `/login`) while this phone was the one
      // typing there (cli core/terminals/browser.ts): it opens on this phone. Nothing here to redraw.
      case 'browser_open':
        final url = payload['url'];
        if (url is String && url.isNotEmpty) {
          onBrowserOpen?.call(
            machineId,
            payload['agentId'] as String? ?? '',
            url,
          );
        }
        return;
      // Idle is said of a turn that is over, never of one that waits on the person, which reads as unknown
      // (cli/src/lib/turnActivity.ts). A turn cancelled through Harness ends with this word alone, and any other may
      // be told it again after its end: nothing to redraw then. What the agent asks stays: a cancel says idle before
      // its dialog closes, if it does, and the computer tells that itself (`commander_question_close`).
      case 'agent_activity':
        if (_eventAgentId(machine, event, payload) case final agentId?) {
          final engine = machine.agents
              .where((agent) => agent.id == agentId)
              .firstOrNull
              ?.engine;
          final said = payload['activity'];
          if (_restOf(machineId, agentId, engine, said) case final rest?) {
            sentMessages.rested(machineId, agentId, rest);
          }
        }
        if (payload case {'activity': {'state': 'idle'}}) {
          final agentId = _eventAgentId(machine, event, payload);
          if (agentId != null) machine._work.turnOver(agentId);
          final worked = machine.processingAgentIds.contains(agentId);
          if (worked) _endWork(machineId, agentId!);
          _ingestPreview(machine, event, type, payload);
          if (worked) break;
        }
        return;
      // ⚠️ Everything else changed nothing here, so it must not redraw. The machine streams every
      // agent's live chat — `text_delta`, `tool_start`, … — down this socket, several per second
      // per agent, and each one used to rebuild every screen listening to this notifier.
      default:
        return;
    }
    notifyListeners();
  }

  /// Feed one machine event straight into the dispatcher.
  ///
  /// The frames worth testing here have no terminal to route through and no
  /// socket to arrive on — what they exercise is the bookkeeping either side of
  /// that, which is exactly what a live socket makes hard to reach.
  @visibleForTesting
  Future<void> restorePaneLayoutForTest() => _restorePaneLayout();

  @visibleForTesting
  Future<void> handleMachineEventForTest(
    String machineId,
    Map<String, dynamic> event,
  ) => _handleEvent(machineId, event);

  @visibleForTesting
  Future<void> handleTerminalBinaryForTest(String machineId, Uint8List frame) =>
      _handleTerminalBinary(machineId, frame);

  /// Put an already-built session on the grid.
  ///
  /// The seam tests used to get from assigning `activeTerminal` directly, which
  /// a grid cannot offer: a session on screen is a session in a TILE, and the
  /// tile is what every lifecycle path — a machine going offline, an agent
  /// being deleted, a frame arriving — actually looks for.
  @visibleForTesting
  TerminalPane adoptSessionForTest(TerminalSession session) {
    final pane = TerminalPane(
      id: _nextPaneId++,
      machineId: session.machineId,
      agentId: session.agentId,
    )..session = (session..sent = sentMessages);
    panes.add(pane);
    focusedPaneId = pane.id;
    session.addListener(notifyListeners);
    return pane;
  }

  @visibleForTesting
  Future<void> handleEventForTest(
    String machineId,
    Map<String, dynamic> event,
  ) => _handleEvent(machineId, event);

  /// The agent on screen, when the app is in front of anybody.
  AgentRef? get _watchedAgent {
    if (!agentNotices.inFront) return null;
    final pane = focusedPane;
    final agentId = pane?.agentId;
    if (pane == null || agentId == null) return null;
    return (machineId: pane.machineId, agentId: agentId);
  }

  void _seeWatchedAgent() {
    final watched = _watchedAgent;
    if (watched != null) agentNotices.seen(watched);
  }

  /// Every change the screens hear about is also a chance that the agent on
  /// screen is a different one — and going to an agent is what reads its news.
  ///
  /// ⚠️ **Here, and not in the `focusedPaneId` setter where it first went.**
  /// Half the roads onto an agent never touch that setter: a NEW pane — a row
  /// tapped, a notice tapped — is focused on its swarm directly, and so are a
  /// restored layout and a swarm switched to. Hooked there, the mark outlived
  /// the person opening the very agent it pointed at. Every one of those roads
  /// ends by notifying, so this is the one place none of them can miss. It
  /// costs a lookup: [AgentAnnouncer.seen] is silent for an agent with no mark.
  @override
  void notifyListeners() {
    _seeWatchedAgent();
    chatConversations.workingChanged();
    if (!kTypingTrace) {
      super.notifyListeners();
      return;
    }
    typingCount('app.notify');
    // What every listener does with the tick, right here on this thread — the builds come later,
    // in the frame (`frame SLOW`).
    final listening = Stopwatch()..start();
    super.notifyListeners();
    final took = listening.elapsedMicroseconds / 1000;
    if (took >= 4) {
      typingEvent('notify: listeners took ${took.toStringAsFixed(1)}ms');
    }
  }

  /// [agent] on [machine], as its marks know it.
  AgentRef _refOf(MachineState machine, Agent agent) =>
      (machineId: machine.machine.machineId, agentId: agent.id);

  /// An agent this phone has not been told about is never marked: a mark on it
  /// could not open anything.
  Agent? _knownAgent(MachineState machine, String agentId) =>
      machine.agents.where((a) => a.id == agentId).firstOrNull;

  /// The conversation [agentId] is in now, as far as this phone was told.
  String? _sessionOf(String machineId, String agentId) =>
      switch (stateOf(machineId)) {
        final machine? => _knownAgent(machine, agentId)?.sessionId,
        null => null,
      };

  /// One agent's turn ended: marked by `notify/done_notice.dart`'s rule, once
  /// the daemon's `turn_summary` says whether it is news ([_announceTurnTier]).
  void _announceTurnEnd(
    MachineState machine,
    String agentId,
    Map<String, dynamic> event,
    Map<String, dynamic> payload,
  ) {
    final agent = _knownAgent(machine, agentId);
    if (agent == null) return;
    final ref = _refOf(machine, agent);
    agentNotices.turnEndedAwaitingTier(
      ref,
      turnEndFrom(
        event,
        payload,
        reply: sessionPreviews
            .read(previewKey(ref.machineId, agent))
            ?.turnReply,
      ),
      watching: () => _watchedAgent == ref,
      dialogOpen: machine.blockedAgents[agentId]?.dialog != null,
      failed: event['error'] != null || payload['error'] != null,
    );
  }

  /// The recap after a turn's end, with how loudly the daemon says it tells
  /// (`tier`, cli `services/recaps.ts`): the turn waiting for it is announced
  /// now. A daemon that decides none sends its recap without one, and the old
  /// rule goes at once.
  void _announceTurnTier(
    MachineState machine,
    Map<String, dynamic> event,
    Map<String, dynamic> payload,
  ) {
    final agentId = _eventAgentId(machine, event, payload);
    if (agentId == null) return;
    agentNotices.tierDecided((
      machineId: machine.machine.machineId,
      agentId: agentId,
    ), noticeTierFrom(payload['tier']));
  }

  /// An agent stopped to ask the person something — see
  /// `notify/question_notice.dart`.
  void _announceQuestion(MachineState machine, PendingQuestion asked) {
    final agent = _knownAgent(machine, asked.agentId);
    if (agent == null) return;
    final ref = _refOf(machine, agent);
    agentNotices.questionAsked(
      ref,
      requestId: asked.requestId,
      atLimit: asked.limitMenu != null,
      watching: () => _watchedAgent == ref,
    );
  }

  /// The app is back in front of somebody: every machine socket the phone lost while it was away
  /// dials again now instead of waiting out a backoff nobody is watching.
  ///
  /// ⚠️ The phone loses these sockets by being BACKGROUNDED — the OS stops the process, and it is
  /// not obliged to say so. Nothing here detects that at the time, and nothing can: a suspended
  /// process runs no code to notice with. Resuming is the first moment the app is able to look, so
  /// it is the moment it must.
  ///
  /// Safe to call on every resume. [WsPool.reconnectAll] skips connections that are already open
  /// and connections somebody closed on purpose, so a tab switch that cost nothing costs nothing.
  ///
  /// An open socket is not always a live one, though: back from a pocket, each one that is still
  /// open has to answer before the app goes by it again — see [_proveLines].
  void handleAppResumed() {
    if (kTypingTrace) {
      final pane = focusedPane;
      typingEvent(
        'resume: app back in front, on'
        ' ${pane == null ? '-' : '${_shortId(pane.machineId)}/${_shortId(pane.agentId ?? '-')}'}',
      );
    }
    final pausedAt = _pausedAt;
    _pausedAt = null;
    _pool?.reconnectAll();
    if (pausedAt != null) {
      machineStates.values.forEach(_restartTurnWatchdogs);
      // After reconnectAll, not before: a socket it has just started dialling is not ready, and is
      // left to that dial. Before anything else is asked down a line, so that nothing holds up the
      // answer.
      _proveLines(pausedAt);
    }
    // Back in front of the agent that was on screen: whatever it finished
    // while the phone was in a pocket has now been seen.
    _seeWatchedAgent();
    // ⚠️ **The desk is re-read here and not only on a push.** A backgrounded
    // phone runs no code, so every `desk_changed` sent while it was away
    // reached a socket nobody was listening on: without this the tabs would be
    // whatever they were when the phone went into a pocket, until something
    // else happened to change them. And the safety net is armed again.
    unawaited(_desk.resume());
    if (status == AppStatus.authenticated) {
      // The device key log too: a `device_keys_changed` sent while the phone was away reached nobody
      // — and this phone's key goes into it if the boot could not put it there.
      unawaited(_deviceLog?.ensureRegistered());
      // And the machine list, when no machine is connected to push one: the person most likely just
      // went to their computer to sign it in.
      _rereadMachinesWhileDeaf();
      _startDeafPoll();
      if (currentUser == null) unawaited(_loadProfile());
    }
    // The zoo too, for the same reason: a `zoo_changed` sent while the phone
    // was in a pocket reached nobody.
    if (status == AppStatus.authenticated) unawaited(zoo.refresh());
    // Only back from a pocket: a moment on the app switcher (`inactive`) stopped nothing.
    if (pausedAt != null) {
      for (final pane in allPanes) {
        pane.session?.backFromPocket();
      }
      // Another account's windows ask at once what waited, and a stream the owner closed while
      // the pocket sent no heartbeat opens again.
      _sharedAgents.resume();
      for (final pane in _sharedAgents.panes.toList()) {
        _reopenSharedPane(pane);
      }
    }
    if (pausedAt != null && status == AppStatus.authenticated) {
      _resumeBackgroundPolls();
      _quickenMachineReads();
    }
  }

  /// Back from a pocket: the periodic reads [handleAppPaused] stopped start again, each with one
  /// read now — and never a second beside a read this return already makes.
  ///
  /// - **Agent lists**, per connected machine: the safety net's tick, at once. It reads now a list
  ///   older than its interval and waits for a fresher one to come due ([_agentSyncTick]) — a list
  ///   costs the machine a second or two of the queue its keystrokes wait in. A socket lost while
  ///   away is not connected yet, and reads its whole list when it is ([_onConnectionStatus]).
  ///   Its silence watch starts again beside it, going on from the probe timeouts it counted, and
  ///   takes its first look a minute on ([_checkSilence]).
  /// - **An offline machine something waits on**: its poll, unless the machine list is being read
  ///   again already ([_rereadMachinesWhileDeaf], above), which answers the same question.
  /// - **The key watch**: only started again — the device log was just read ([handleAppResumed]'s
  ///   `ensureRegistered`).
  /// - **Terminals**, per connected machine: what the daemon closed while the pocket sent no
  ///   heartbeat is opened again.
  void _resumeBackgroundPolls() {
    final now = syncClock();
    for (final machine in machineStates.values.toList()) {
      final machineId = machine.machine.machineId;
      if (machine.connectionStatus == ConnectionStatus.connected) {
        _startAgentSyncTimer(machineId);
        _agentSyncTick(machineId, now);
        // A terminal whose lease ran out in the pocket was closed there, on a socket that stayed
        // up — so no redial puts it back ([_redialStaleTransport]). Opened again now, as any
        // other reattach: no takeover ([_attachPendingPanes]).
        _attachPendingPanes(machine, intent: AttachIntent.automatic);
      }
      if (machine.nodeOnline == false &&
          machine.pendingOfflineAgentId != null &&
          !_offlineRetryTimers.containsKey(machineId)) {
        _startOfflineRetry(machine);
        if (_machineReread == null) unawaited(_pollOfflineMachine(machineId));
      }
    }
    if (machineStates.values.any((m) => m.keyAwaitedSince != null)) {
      _armKeyWatch();
    }
  }

  /// The app went into a pocket: stop the reads that only make sense in front
  /// of somebody. The sockets are left to the OS, which suspends them anyway —
  /// [handleAppResumed] is what puts both back.
  ///
  /// And write the machine cache now ([_keepMachineCache]): this is the last moment the app is sure
  /// to run, since closing it from the app switcher starts by sending it here.
  ///
  /// Product usage takes the pocket from its own watch ([_productLifecycleChanged]).
  void handleAppPaused() {
    // The first pause of this time away: a second without a resume between (the OS repeating
    // itself) does not move the moment the phone actually left.
    _pausedAt ??= DateTime.now();
    // Signed in only: the sample's computers have no line to ask on the way back.
    if (status == AppStatus.authenticated) {
      final now = syncClock();
      for (final machine in machineStates.values) {
        machine._unproved = _Unproved(machine._unproved?.since ?? now);
      }
      // The chats and their pages hear at once that nothing is known any more: told only on the way
      // back that it is again, they would take it for no change.
      chatConversations.fallBehind();
      notifyListeners();
    }
    // The OS freezes the app, and a clock come due meanwhile would end a turn that goes on. The
    // marks stay, and [handleAppResumed] starts the clocks again.
    for (final timer in _turnActivityWatchdogs.values) {
      timer.cancel();
    }
    _turnActivityWatchdogs.clear();
    _desk.pause();
    _stopDeafPoll();
    // And every other read on a timer: Android keeps an app in a pocket running, and it would go on
    // asking — the agent lists, an offline machine, the device log while a key is awaited. A read
    // already under way still lands. [handleAppResumed] starts them again ([_resumeBackgroundPolls]).
    _pauseBackgroundPolls();
    // The terminals' heartbeats too: each keeps a lease for a screen nobody is looking at. The way
    // back beats at once and reopens what the daemon closed meanwhile ([_resumeBackgroundPolls]).
    for (final pane in allPanes) {
      _letGoForPocket(pane);
      _pocketTerminal(pane);
    }
    // Another account's windows ask nothing, and dial nothing, until the way back.
    _sharedAgents.pause();
    // A socket waiting on a machine that is off stops dialling it while nobody is looking;
    // [handleAppResumed]'s reconnectAll asks again the moment the phone is back
    // ([WsConn.pauseParkedRecheck]).
    for (final machine in machines) {
      _heldConnection(machine.machineId)?.pauseParkedRecheck();
    }
    // The agents this run learned between lists, for the next launch — see [_keepMachineCache].
    _keepMachineCache();
  }

  /// When the app last went into the background ([handleAppPaused]); null while it is in front.
  DateTime? _pausedAt;

  /// A chat that only watches its terminal ([watchingChat]) and holds it for a row's keys, or is taking it for one
  /// (`TerminalPage._withTerminal`), lets go as the app goes into a pocket (#6210): a phone frozen in a pocket would
  /// keep it from whoever works at the computer until the row's end, which only the way back runs. So it lets go with
  /// the row still on it ([rowsOnTerminal]), as no other open does.
  void _letGoForPocket(TerminalPane pane) {
    final agentId = pane.agentId, session = pane.session;
    if (agentId == null ||
        session == null ||
        session.watchOnly ||
        session.watching ||
        !session.holdsTerminal ||
        !watchingChat(pane.machineId, agentId)) {
      return;
    }
    appLog.info('chat', 'app paused — terminal let go');
    unawaited(_watchPane(pane, session, AttachIntent.person));
  }

  /// Stops this pane's terminal beat for the pocket ([TerminalSession.pocket]) — unless its
  /// machine's CLI can only open a terminal by taking it. Nothing reopens one of those that its
  /// lease closed without a person ([_attachPendingPanes]), so its beat keeps going, as before.
  void _pocketTerminal(TerminalPane pane) {
    if (stateOf(pane.machineId)?.terminalNoTakeoverAvailable != true) {
      return;
    }
    pane.session?.pocket();
  }

  /// [handleAppPaused]'s half of [_resumeBackgroundPolls]: the timers go, what they counted stays
  /// (timeouts, a poll in flight) — a pocket is not the machine going.
  void _pauseBackgroundPolls() {
    for (final timer in _agentSyncTimers.values) {
      timer.cancel();
    }
    _agentSyncTimers.clear();
    for (final hold in _agentSyncHolds.values) {
      hold.cancel();
    }
    _agentSyncHolds.clear();
    for (final check in _silenceChecks.values) {
      check.cancel();
    }
    _silenceChecks.clear();
    for (final timer in _offlineRetryTimers.values) {
      timer.cancel();
    }
    _offlineRetryTimers.clear();
    _offlineRetryEvery.clear();
    _keyWatch?.cancel();
    _keyWatch = null;
    _machineReadsFast?.cancel();
    _machineReadsFast = null;
  }

  /// How long the app has to have been away before [handleAppResumed] dials again, without asking
  /// first, an open socket with a terminal that heard nothing from its machine in that time.
  ///
  /// ⚠️ **Thirty seconds, the daemon's terminal lease** (`HEARTBEAT_TIMEOUT_MS`,
  /// `cli/src/lib/terminalStreamManager.ts`). A phone the OS suspended sends no `terminal_alive`, so
  /// past this the daemon has closed this phone's terminal streams anyway, and they have to be
  /// opened again whatever the socket: a fresh socket costs nothing they were not going to cost.
  /// Shorter, a glance at another app would redial a socket that was fine and reopen terminals
  /// that were still live — the "every tab switch costs a handshake" [WsConn.reconnectNow] warns
  /// about.
  ///
  /// A field rather than a constant only so a test can stand in for half a minute in a pocket, as
  /// [trustSettleRound] does for its wait.
  @visibleForTesting
  Duration resumeRedialAfter = const Duration(seconds: 30);

  /// How long a machine has to answer, on the way back, before its line is taken for dead
  /// ([_proveLine]).
  static const lineAnswersWithin = Duration(seconds: 3);

  /// How long after the way back a machine that talks, and does not answer, is asked again
  /// ([_proveLine]).
  static const lineProvedWithin = Duration(seconds: 20);

  /// Back from a pocket, which the app went into at [pausedAt]: every socket that still calls itself
  /// open is asked whether its machine is there ([_proveLine]).
  ///
  /// ⚠️ **Why an open socket is not taken at its word.** The phone's line to the relay is lost by
  /// being backgrounded, and above all by the network changing under it — Wi-Fi giving way to 4G
  /// in a pocket — and the OS does not always say so: the old socket stays "open", bound to a
  /// network that is gone, and takes every send while nothing comes back. Waited out, that was the
  /// terminal's 15s watchdog plus its repairs, about twenty seconds of a screen that looked live
  /// and took no keys; asked now, a dead one is dialled again in three.
  ///
  /// ⚠️ **What it heard since the app left proves nothing** (#6179). iOS lets an app run for some
  /// seconds before it freezes it, so with an agent at work every socket heard a frame, and the
  /// line of any could have gone in the minutes after.
  ///
  /// Dialled at once, unasked, only after [resumeRedialAfter] with nothing heard at all and a
  /// terminal attached: that terminal has to be opened again whatever the answer.
  void _proveLines(DateTime pausedAt) {
    if (status != AppStatus.authenticated) return;
    final away = DateTime.now().difference(pausedAt);
    final back = syncClock();
    for (final machine in machineStates.values.toList()) {
      final machineId = machine.machine.machineId;
      final connection = _heldConnection(machineId);
      if (connection == null || !connection.isReady) continue;
      final heard = connection.lastHeardFromMachineAt;
      if (away >= resumeRedialAfter &&
          (heard == null || !heard.isAfter(pausedAt)) &&
          panesFor(machineId).any((pane) => pane.session != null) &&
          _redialStaleTransport(
            machine,
            connection,
            why:
                'back after ${away.inSeconds}s away with nothing heard from it',
          )) {
        continue;
      }
      unawaited(_proveLine(machine, connection, back: back));
    }
  }

  /// Asks [machine] whether it is still there, for this return alone: its line is proved by an
  /// answer, and dialled again without one. `terminal_capabilities`, for the reasons the silence
  /// watch asks it ([_probeStaleSession]).
  ///
  /// ⚠️ **A machine that talks meanwhile is asked again, not dialled again.** It answers one line's
  /// requests in order, so a restart or a long list holds the answer up, and a new dial would throw
  /// those requests away. What it said is no answer either: the system may have kept a frame from
  /// before the line died, which costs one question more. Only until [lineProvedWithin] after
  /// [back], or one that never answers would be asked for ever.
  ///
  /// ⚠️ **While a request from before the line lost its proof still waits, it has
  /// [staleProbeTimeout] to answer.** At work on that request it may say nothing at all. Not for
  /// what was asked since, as on a return before this one: nothing says that got through. Nor once
  /// the proof is [resumeRedialAfter] old: the line is more likely gone.
  Future<void> _proveLine(
    MachineState machine,
    WsConn connection, {
    required DateTime back,
  }) async {
    final question = machine._unproved;
    // Proved as it is: nothing to ask.
    if (question == null) return;
    final revision = _authRevision;
    final waiting = connection.waitingSince;
    final heldUp = waiting != null && waiting.isBefore(question.since);
    final within = heldUp && back.difference(question.since) < resumeRedialAfter
        ? staleProbeTimeout
        : lineAnswersWithin;
    final asked = syncClock();
    var answered = true;
    try {
      await connection.request(
        'terminal_capabilities',
        payload: {'protocolVersion': TerminalSession.protocolVersion},
        timeout: within,
      );
    } on WsRequestFailure {
      // An older computer that does not know the question is there all the same.
    } on WsRequestTimeout {
      answered = false;
    } catch (_) {
      // The line went under the question, and the dial under way proves the next.
      return;
    }
    // Not the question that counts any more: the app left again, or the line is another by now.
    if (!_machineWorkCurrent(machine, revision) ||
        !identical(machine._unproved, question)) {
      return;
    }
    if (!answered) {
      if (_heardOverRelaySince(connection, asked) &&
          syncClock().difference(back) < lineProvedWithin) {
        unawaited(_proveLine(machine, connection, back: back));
      } else {
        _redialStaleTransport(
          machine,
          connection,
          why: 'back, and no answer from it in ${within.inSeconds}s',
        );
      }
      return;
    }
    machine._unproved = null;
    _restartTurnWatchdogs(machine);
    notifyListeners();
  }

  /// The app lost the foreground for a moment — the app switcher, a system sheet. Nothing stops;
  /// only the machine cache is written ([_keepMachineCache]), because the switcher is where an app
  /// is closed, and closing it there need not pass through [handleAppPaused] first. Product usage
  /// sends its queued counts from its own watch ([_productLifecycleChanged]).
  void handleAppInactive() {
    _keepMachineCache();
  }

  /// Whether leaving the screen sends the queued product counts ([ProductMeasurement
  /// .sendBeforeBackground]). Off under test, where a report would go to the network; a test that
  /// passes its own measurement turns it on.
  @visibleForTesting
  bool sendMeasurementBeforeBackground = !kUnderTest;

  /// Counts kept in RAM are lost when iOS ends a suspended app; their 15-minute batch may never
  /// come. Never awaited: leaving the screen waits for nothing.
  void _sendMeasurementBeforeBackground() {
    if (!sendMeasurementBeforeBackground) return;
    unawaited(productMeasurement.sendBeforeBackground());
  }

  /// How often a phone with no machine connected reads the machine list again. Every push
  /// (`machines_changed`, `device_keys_changed`) reaches the phone over a machine's socket; with none
  /// connected — the person signed in on the phone first and is now running `harness login` on their
  /// computer — nothing tells it that computer joined.
  @visibleForTesting
  Duration deafMachineListInterval = const Duration(seconds: 20);

  /// The same read, when the account's ONLY machine is asleep. Switched on, it shows up here on its
  /// own within this — the computer the person is standing at, waiting to see it come back.
  @visibleForTesting
  Duration asleepMachineListInterval = const Duration(seconds: 4);

  /// The same read, when every one of SEVERAL machines is asleep.
  @visibleForTesting
  Duration asleepMachinesListInterval = const Duration(seconds: 8);

  /// The same read, when the account has no machine at all: the onboarding screen, the person at
  /// their computer installing Harness. Its own poll went (#5313); this is the beat it had.
  @visibleForTesting
  Duration noMachineListInterval = const Duration(seconds: 5);

  /// How long the reads a phone makes with no push to hear keep their beats above — the deaf poll,
  /// and an offline machine's ([_startOfflineRetry]) — after the app comes to the front, a machine
  /// goes to sleep or an agent is opened on one asleep ([_quickenMachineReads]). Then each reads
  /// once a [machineReadsSlowInterval]: 88 reads in an idle hour with the one machine asleep, not
  /// 900, and the person who just acted waits no more than the fast beat.
  static const machineReadsFastFor = Duration(minutes: 2);
  static const machineReadsSlowInterval = Duration(seconds: 60);

  /// Running while the reads keep their fast beat; a timer, so an app the OS suspended does not
  /// count its time away.
  Timer? _machineReadsFast;

  /// The beat a read whose fast beat is [fast] keeps now: [fast] in the window, then a minute — never
  /// faster than [fast].
  Duration _machineReadEvery(Duration fast) =>
      _machineReadsFast != null ||
          _fastReadHolds > 0 ||
          fast > machineReadsSlowInterval
      ? fast
      : machineReadsSlowInterval;

  /// Screens holding the fast beat ([holdFastMachineReads]).
  int _fastReadHolds = 0;

  /// The fast beat for as long as a screen is up, past [machineReadsFastFor]: onboarding's "go to
  /// your computer", where installing Harness often takes longer and the person waits to see their
  /// computer appear (`FastMachineReads`). Bounded by the screen; in a pocket the polls stop as
  /// ever. The release moves nothing at once, as the window's end does not.
  VoidCallback holdFastMachineReads() {
    _fastReadHolds++;
    _retuneMachineReads();
    var released = false;
    return () {
      if (released) return;
      released = true;
      _fastReadHolds--;
    };
  }

  /// The fast beat, for [machineReadsFastFor] from now; a poll at the slow one is set to it at once.
  /// The window's end moves nothing: each poll takes the slow beat when it next sets itself again,
  /// a minute after its last read.
  void _quickenMachineReads() {
    if (_disposed) return;
    _machineReadsFast?.cancel();
    _machineReadsFast = Timer(
      machineReadsFastFor,
      () => _machineReadsFast = null,
    );
    _retuneMachineReads();
  }

  void _retuneMachineReads() {
    _retuneDeafPoll();
    for (final machineId in [..._offlineRetryTimers.keys]) {
      final every = _machineReadEvery(offlineRetryInterval);
      if (_offlineRetryEvery[machineId] != every) {
        _armOfflineRetry(machineId, every);
      }
    }
  }

  Timer? _deafMachineListTimer;
  Future<void>? _machineReread;

  /// The interval [_deafMachineListTimer] was set to, and the time since — so [_retuneDeafPoll] can
  /// tell when that interval no longer fits, and how much of it has already gone.
  Duration? _deafPollInterval;
  final Stopwatch _deafPollSince = Stopwatch();

  /// How long the deaf poll waits between two reads, in [machineReadsFastFor]'s window:
  /// [noMachineListInterval] with no machine at all, [asleepMachineListInterval] when the account's
  /// one machine is asleep, [asleepMachinesListInterval] when every one of several is, and
  /// [deafMachineListInterval] otherwise — one that is on but not connected (still connecting, or
  /// locked). A minute after the window ([_machineReadEvery]).
  ///
  /// "Asleep" is what its row on the Computers screen calls offline (`phoneMachineStatusOf`): the machine
  /// reported off, its key not removed. A machine with no state yet counts as not asleep — the slower, safer interval.
  Duration _deafPollIntervalNow() => _machineReadEvery(_deafPollFastBeat());

  Duration _deafPollFastBeat() {
    if (machines.isEmpty) return noMachineListInterval;
    for (final machine in machines) {
      if (machineStates[machine.machineId]?.nodeOnline != false) {
        return deafMachineListInterval;
      }
    }
    return machines.length == 1
        ? asleepMachineListInterval
        : asleepMachinesListInterval;
  }

  void _startDeafPoll() {
    if (_disposed || status != AppStatus.authenticated) return;
    if (_deafMachineListTimer != null) return;
    final interval = _deafPollIntervalNow();
    _setDeafPoll(interval, firstIn: interval);
  }

  /// One read [firstIn] from now, then one every interval the machines call for at the time of each
  /// — see [_deafPollIntervalNow]. A timer set again after every read rather than a periodic one,
  /// because the interval follows the machines.
  void _setDeafPoll(Duration interval, {required Duration firstIn}) {
    _deafMachineListTimer?.cancel();
    _deafPollInterval = interval;
    _deafPollSince
      ..reset()
      ..start();
    late final Timer timer;
    timer = Timer(firstIn < Duration.zero ? Duration.zero : firstIn, () {
      _rereadMachinesWhileDeaf();
      // Stopped meanwhile — paused, signed out, disposed — or set again already: nothing to do.
      if (_disposed || !identical(_deafMachineListTimer, timer)) return;
      final next = _deafPollIntervalNow();
      _setDeafPoll(next, firstIn: next);
    });
    _deafMachineListTimer = timer;
  }

  /// The machines changed (one went to sleep or woke, or the list itself changed): a poll running at
  /// an interval that no longer fits is set to the one that does, counting the wait already spent.
  ///
  /// ⚠️ Without this the new interval would only take over after the old one ran out: on launch the
  /// poll can start before the machine list has landed — so at [deafMachineListInterval] — and a
  /// computer asleep from the start would be read again only after those 20 seconds.
  void _retuneDeafPoll() {
    final current = _deafPollInterval;
    if (_disposed || _deafMachineListTimer == null || current == null) return;
    final interval = _deafPollIntervalNow();
    if (interval == current) return;
    _setDeafPoll(interval, firstIn: interval - _deafPollSince.elapsed);
  }

  void _stopDeafPoll() {
    _deafMachineListTimer?.cancel();
    _deafMachineListTimer = null;
    _deafPollInterval = null;
    _deafPollSince
      ..stop()
      ..reset();
  }

  /// A phone that hears nothing reads the machine list again: the computer the person is signing in on
  /// right now appears, and the dial that follows reads the device log for its key first.
  void _rereadMachinesWhileDeaf() {
    if (_disposed || status != AppStatus.authenticated) return;
    if (machineStates.values.any(
      (m) => m.connectionStatus == ConnectionStatus.connected,
    )) {
      return;
    }
    _rereadMachines();
  }

  /// Read the machine list again because something other than the person asked; reads under way are
  /// shared, and a failure is left to the next one.
  void _rereadMachines() {
    _machineReread ??= refreshMachines()
        .catchError((Object _) {})
        .whenComplete(() => _machineReread = null);
  }

  /// What the local CLI closing this machine's socket with [code] does to the
  /// model — the `WsPool.onLocalFailure` path, without a socket.
  @visibleForTesting
  void localFailureForTest(String machineId, int code, String reason) =>
      _onLocalFailure(machineId, code, reason);

  /// What a socket finding the session gone for good does to the model — the
  /// `WsPool.onAuthFailure` path ([WsCredentialRevoked]), without a socket.
  @visibleForTesting
  void authFailureForTest(String message) => _signedOutAtRuntime(message);

  @override
  void dispose() {
    _profileAgain?.cancel();
    _productLifecycle.detach();
    launchMeasurement?.dispose();
    productConnections.dispose();
    productResumes.dispose();
    onboardingMeasurement.dispose();
    productMeasurement.dispose();
    _measurementConnections.clear();
    _disposed = true;
    // A sign-in page still up has nobody left to come back to: its listener goes.
    if (signInProvider != null) viewer.login.cancel();
    _closedHistory.clear();
    _stopAccountTimers();
    _stopAllOfflineRetries();
    _machineReadsFast?.cancel();
    _stopAllAgentSyncTimers();
    _forgetLaunchHold();
    _machineCacheSaveTimer?.cancel();
    _machineCacheSaveTimer = null;
    _clearAllTurnActivity();
    _forgetSharesChangeMinutes();
    unawaited(_sharedAgents.closeAll());
    for (final pane in allPanes) {
      pane.session?.removeListener(notifyListeners);
      pane.session?.dispose();
    }
    for (final swarm in swarms) {
      swarm.panes.clear();
    }
    sessionPreviews.dispose();
    sentMessages.dispose();
    agentVoices.dispose();
    agentNotices.dispose();
    _accounts?.dispose();
    _automaticSwitch?.dispose();
    _olderUsage?.dispose();
    for (final (follow, _) in _cloneFollows.values) {
      follow.dispose();
    }
    _cloneFollows.clear();
    _desk.dispose();
    daemonHabits.dispose();
    individualArt.dispose();
    zoo.dispose();
    super.dispose();
  }
}

final appStateProvider = Provider<AppNotifier>((ref) {
  final app = AppNotifier(
    config: AppConfig.dev,
    authSession: AuthSession(),
    configStore: ConfigStore(),
    paneLayoutStore: PaneLayoutStore(),
  );
  app.bootstrap();
  return app;
});

/// Hands the app's lifecycle to [onChange] while attached. A plain observer, not an
/// `AppLifecycleListener`, which asserts on the jumps between states that widget tests make; and
/// none at all with no binding, as plain `test()`s build the app.
class _LifecycleWatch with WidgetsBindingObserver {
  _LifecycleWatch(this.onChange);

  final void Function(AppLifecycleState) onChange;
  bool _attached = false;

  /// Returns the state the app is in, when the binding knows it.
  AppLifecycleState? attach() {
    try {
      final binding = WidgetsBinding.instance..addObserver(this);
      _attached = true;
      return binding.lifecycleState;
    } catch (_) {
      return null;
    }
  }

  void detach() {
    if (!_attached) return;
    _attached = false;
    WidgetsBinding.instance.removeObserver(this);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) => onChange(state);
}
