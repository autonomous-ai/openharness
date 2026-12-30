import 'package:collection/collection.dart' show compareNatural;
import 'package:flutter/foundation.dart' show listEquals;

import 'package:harness_mobile/accounts/account_lines.dart';
import 'package:harness_mobile/accounts/accounts_models.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/viewer/device_log_sync.dart' show LinkAsk;
import 'package:harness_mobile/viewer/link_words.dart';
import 'package:harness_mobile/widgets/engine_identity.dart';

import 'agent_index.dart';
import 'phone_destination.dart';
import 'phone_prompt_context.dart';
import 'phone_status.dart';

String phoneAgentId(String machineId, String agentId) =>
    'agent:$machineId\u0000$agentId';

/// One catalog, rebuilt only when the fleet actually changes shape.
///
/// The desktop's `SwarmSearchCatalog`, and it exists for the reason its comment
/// gives: terminal output leaves these normalized snapshots intact, and only
/// discovery, membership or metadata rebuilds them.
///
/// ⚠️ **A turn event must not re-normalize the account.** Building the catalog
/// lowercases eleven strings per agent, and on a busy fleet the notifier ticks
/// several times a second — so the uncached version spent a phone's battery
/// re-deriving a list that had not changed a character.
///
/// What it deliberately does NOT key on: `agentActivityAt`, `processingAgentIds`
/// and `blockedAgents`, all of which move constantly. Rows read those live off
/// the [MachineState] they hold, so `working` and `4m` stay current without the
/// catalog being rebuilt — and the ranking no longer depends on them at all.
class PhoneSearchCatalogCache {
  /// The cache [notifier]'s search boxes share.
  ///
  /// ⚠️ **One per notifier, not one per box.** Find is opened and closed all day, and a cache
  /// that lived and died with each box built the account's catalog afresh on every opening —
  /// every agent's strings normalized, on the frame the sheet starts to slide up — for a fleet
  /// that had not changed since the last time. Shared, an opening reads the catalog the last one
  /// left, and rebuilds only what [read] finds changed. The rows are ranked against the live
  /// state on every filter either way, as they always were while one box stayed open.
  static PhoneSearchCatalogCache of(AppNotifier notifier) =>
      _shared[notifier] ??= PhoneSearchCatalogCache();
  static final _shared = Expando<PhoneSearchCatalogCache>();

  List<Object?>? _presentation;
  List<PhoneDestination> _entries = const [];

  List<PhoneDestination> read(AppNotifier notifier) {
    final presentation = _presentationOf(notifier);
    if (listEquals(_presentation, presentation)) return _entries;
    _presentation = presentation;
    return _entries = List.unmodifiable(phoneSearchCatalog(notifier));
  }

  static List<Object?> _presentationOf(AppNotifier notifier) => [
    for (final machine in notifier.machines) machine,
    for (final machine in notifier.machineStates.values)
      ..._shapeOf(notifier, machine),
    // Other accounts' machines are in no [AppNotifier.machineStates].
    for (final machine in notifier.sharedMachines)
      if (notifier.stateOf(machine.machineId) case final state?)
        ..._shapeOf(notifier, state),
  ];

  static List<Object?> _shapeOf(AppNotifier notifier, MachineState machine) => [
    machine.machine,
    machine.nodeOnline,
    machine.needsLink,
    machine.linkAsk,
    machine.connectionStatus,
    machine.agentLoadStatus,
    // The list's identity, not its contents: `_replaceAgents` hands over a
    // new list whenever anything about the agents changed, and nothing else
    // reassigns it.
    machine.agents,
    machine.agents.length,
    ..._accountNames(notifier, machine.machine.machineId),
  ];
}

/// What harness rows say of [machineId]'s accounts, for the cache of those rows: a name, or one going, changes them. Empty
/// until the phone has read that computer's list: nothing is said of its accounts before.
Iterable<Object?> _accountNames(AppNotifier notifier, String machineId) => [
  for (final engine in notifier.accounts.of(machineId)) ...[
    engine.engine,
    for (final account in engine.accounts) ...[
      account.id,
      accountName(account),
    ],
  ],
];

/// The engine whose account [agent]'s harness row may name, or null for none. One on a grid model runs on no account,
/// as its page's menu says none (`AgentAccountLine`).
AccountEngine? _accountEngine(Agent agent) =>
    agent.gridModel == null ? AccountEngine.of(agent.engine) : null;

/// The account lists of the person's computers whose harness rows may name an account, read for a screen of those rows
/// while it is open (#5901): Find, and All harnesses. Each as the screen opens, unless read within the last minute, as a
/// computer or its agents come, and again as one connects: never on a timer.
class PhoneAccountLists {
  PhoneAccountLists(this._notifier) {
    _read();
    _notifier.addListener(_read);
  }

  final AppNotifier _notifier;
  final _asked = <String>{};

  /// Each computer's agents as last looked through. The notifier ticks several times a second, and its agents are a new
  /// list only when they changed (see [PhoneSearchCatalogCache]): only then are they looked through again.
  final _looked = <String, List<Agent>>{};

  void _read() {
    for (final machine in _notifier.accountsMachines) {
      final id = machine.machine.machineId;
      if (_asked.contains(id) || identical(_looked[id], machine.agents)) {
        continue;
      }
      _looked[id] = machine.agents;
      if (!machine.agents.any((agent) => _accountEngine(agent) != null)) {
        continue;
      }
      _asked.add(id);
      _notifier.accounts.openForNames((this, id), id);
    }
  }

  /// The screen went: nothing more is read for it.
  void dispose() {
    _notifier.removeListener(_read);
    for (final id in _asked) {
      _notifier.accounts.closeFor((this, id));
    }
  }
}

/// The account [agent] of [machineId] runs on, as its harness row names it, or null for none.
String? _agentAccount(AppNotifier notifier, String machineId, Agent agent) {
  final engine = _accountEngine(agent);
  if (engine == null) return null;
  return agentAccountLabel(
    notifier.accounts
            .of(machineId)
            .where((each) => each.engine == engine)
            .firstOrNull
            ?.accounts ??
        const [],
    engine,
    engine == AccountEngine.claude ? agent.claudeHome : agent.codexHome,
  );
}

/// Everything one query can reach: every agent, every machine, every project.
///
/// The phone's `SwarmSearchCatalog.read`, ported from the desktop so the same
/// words reach the same rows on both. Agents come first and in [recentAgents]
/// order, which is what an empty query offers before ranking has anything to
/// go on.
///
/// ⚠️ **Machines and projects are rows here, but only `@` and `#` list them.**
/// The desktop keeps them in its catalog the same way and shows them under the
/// same two prefixes — its plain query is agents only (see
/// `PhoneSearchController._filter`). They still earn their place here twice
/// over: the two prefixes read them, and building the project groups is what
/// makes a project's name searchable on the agents inside it.
List<PhoneDestination> phoneSearchCatalog(AppNotifier notifier) {
  final entries = recentAgents(agentIndex(notifier));
  final agents = [
    for (final entry in entries)
      _agent(
        notifier,
        entry,
        engineIdentity(
          entry.agent.engine,
          displayName: entry.agent.engineDisplayName,
        ).label,
      ),
  ];
  final byId = {for (final row in agents) row.id: row};
  return [...agents, ..._machines(notifier, byId), ..._projects(entries, byId)];
}

PhoneDestination _agent(AppNotifier notifier, AgentEntry entry, String label) {
  final agent = entry.agent;
  final project = entry.project;
  final offline = entry.machine.nodeOnline == false;
  // The desktop's name for it ([Agent.displayName]); the CLI's own stays
  // searchable beside it, so typing what the terminal's title bar says still
  // finds the row.
  final renamed = agent.displayName != agent.name;
  final account = _agentAccount(notifier, entry.machineId, agent);
  final detail = _harnessDetail(
    label,
    project,
    entry.machineName,
    offline,
    agentLabel: label,
  );
  return PhoneDestination(
    id: phoneAgentId(entry.machineId, agent.id),
    kind: PhoneDestinationKind.agent,
    title: agent.displayName,
    detail: detail.text,
    detailBranchOffset: detail.branchOffset,
    promptContext: PhonePromptContext(
      machine: entry.machineName,
      // The desktop's label — the repository, or the subfolder chosen inside
      // it — never a worktree's made-up folder. See [AgentProject.label].
      project: project?.label,
      branch: project?.shownBranch,
      leading: offline ? 'Offline' : null,
      account: account,
    ),
    machineId: entry.machineId,
    machineLabel: entry.machineName,
    agentId: agent.id,
    engine: agent.engine,
    account: account,
    previewKey: notifier.previewKey(entry.machineId, agent),
    entry: entry,
    // The agent's own title is ranked like its name (see [titleFields]):
    // "board fab check" finds the agent whose work that is, never the one
    // whose folder or recap happens to mention fab.
    searchFields: [
      agent.title,
      if (renamed) agent.name,
      label,
      entry.machineName,
      project?.label,
      project?.name,
      project?.branchLabel,
      project?.cwd,
      agent.engine,
      // Neither is drawn, but "the llama one" or "the model manager" is how
      // somebody away from their desk remembers an agent called `harness-3`.
      agent.gridModel,
      agent.selectedModel,
      agent.dshName,
      account,
    ],
    titleFields: 1 + (agent.title == null ? 0 : 1) + (renamed ? 1 : 0),
  );
}

/// One row per machine on the account, whether or not it is answering.
///
/// Every machine, unlike [agentIndex], which lists only the ones that can hand
/// over an agent: a machine that is off or locked is exactly the thing somebody
/// searches for when its agents are missing, and the row says which it is.
///
/// The state itself is the word at the row's right edge, as a harness row's is
/// (`PhoneSearchResults._machineStateOf`); the line under the name says what it
/// means — see [_machineDetail].
///
/// ⚠️ **The ones that answer first**, each group in the account's order — see
/// [_machineRank]. With nothing typed after `@` this IS the list's order
/// (`rankPhoneDestinations` keeps the catalog's order for rows that are not
/// agents), and the one computer that answered used to sit wherever the account
/// listed it, under every machine that was switched off.
List<PhoneDestination> _machines(
  AppNotifier notifier,
  Map<String, PhoneDestination> agents,
) {
  final members = <String, Set<String>>{};
  for (final row in agents.values) {
    (members[row.machineId!] ??= {}).add(row.id);
  }
  final rows = <({PhoneDestination row, int rank, int index})>[];
  for (final (index, machine) in notifier.machines.indexed) {
    final state = notifier.stateOf(machine.machineId);
    if (state == null) continue;
    final status = phoneMachineStatusOf(state);
    final ids = members[machine.machineId] ?? const <String>{};
    rows.add((
      row: PhoneDestination(
        id: 'machine:${machine.machineId}',
        kind: PhoneDestinationKind.machine,
        title: state.machine.displayName,
        detail: _machineDetail(state, status, ids.length),
        machineId: machine.machineId,
        machineLabel: state.machine.displayName,
        machine: state,
        members: Set.unmodifiable(ids),
      ),
      rank: _machineRank(status),
      index: index,
    ));
  }
  // `List.sort` is not stable: the account's order is the tie-break, spelled out.
  rows.sort(
    (a, b) => a.rank != b.rank
        ? a.rank.compareTo(b.rank)
        : a.index.compareTo(b.index),
  );
  return [for (final entry in rows) entry.row];
}

/// Where a machine sits in `@`: the ones that answer, then a locked one, then
/// the ones that are off.
///
/// ⚠️ **Connecting ranks WITH answering, not after it.** Every machine passes
/// through connecting on the way up — on launch, and on every return to the
/// app — so ranking the two apart moved each row the moment its socket came up,
/// under a thumb already on its way to it.
int _machineRank(PhoneMachineStatus status) => switch (status) {
  PhoneMachineStatus.ready || PhoneMachineStatus.connecting => 0,
  PhoneMachineStatus.needsPassword => 1,
  PhoneMachineStatus.offline => 2,
};

/// The line under a machine's name: what its state means, with the state
/// itself left to the word at the row's right edge.
///
/// ⚠️ **A count only where one is known.** A machine that is off or locked has
/// told this phone nothing, and `0 harnesses` under it said it had none. One
/// still connecting shows the list it had last — a warm start's, or the one
/// from before the socket dropped — and says it is waiting when it has none.
String _machineDetail(
  MachineState machine,
  PhoneMachineStatus status,
  int harnesses,
) => switch (status) {
  PhoneMachineStatus.ready => _countLabel(harnesses, 'harness'),
  PhoneMachineStatus.connecting =>
    harnesses > 0
        ? _countLabel(harnesses, 'harness')
        : 'Waiting for its harnesses',
  PhoneMachineStatus.needsPassword =>
    machine.linkAsk == LinkAsk.setUpAgain
        ? needsNewSignIn(machine.machine.displayName)
        : 'Tap to see why',
  PhoneMachineStatus.offline => 'Tim isn’t running there',
};

/// One row per repository or folder, agents grouped by [AgentProject.identity].
///
/// The same identity rule the desktop uses: checkouts group across machines
/// only when the daemon reports the same canonical remote. Two same-named
/// folders never become one project on a name alone.
///
/// Also makes each project's name searchable on its agents, so `#harness` and a
/// plain `harness` reach the same rows.
List<PhoneDestination> _projects(
  List<AgentEntry> entries,
  Map<String, PhoneDestination> agents,
) {
  final groups = <String, List<AgentEntry>>{};
  for (final entry in entries) {
    final project = entry.project;
    if (project == null) continue;
    (groups[project.identity(entry.machineId)] ??= []).add(entry);
  }
  final rows = <PhoneDestination>[];
  for (final MapEntry(key: id, value: members) in groups.entries) {
    final name = members.first.project!.name;
    final ids = {
      for (final entry in members)
        if (agents.containsKey(phoneAgentId(entry.machineId, entry.agent.id)))
          phoneAgentId(entry.machineId, entry.agent.id),
    };
    rows.add(
      PhoneDestination(
        id: 'project:$id',
        kind: PhoneDestinationKind.project,
        projectId: id,
        title: name,
        detail: 'Project · ${_countLabel(ids.length, 'harness')}',
        machineId: members.first.machineId,
        machineLabel: members.first.machineName,
        members: Set.unmodifiable(ids),
        searchFields: {
          for (final entry in members) ...[
            entry.machineName,
            entry.project?.cwd,
            entry.project?.branchLabel,
          ],
        },
      ),
    );
  }
  rows.sort(
    (a, b) => compareNatural(a.title.toLowerCase(), b.title.toLowerCase()),
  );
  return rows;
}

/// The metadata line, in the desktop's own order and with its branch offset.
///
/// The engine's label stands in for the desktop's harness *category*, which the
/// phone's [engineIdentity] does not carry — "Claude" where the desktop says
/// "Coding agent". Same slot, same ranking, one word the person recognises.
({String text, int? branchOffset}) _harnessDetail(
  String? type,
  AgentProject? project,
  String machine,
  bool offline, {
  required String agentLabel,
}) {
  final prefix = [
    type,
    project?.label,
  ].whereType<String>().where((part) => part.isNotEmpty).join(' · ');
  final branch = project?.shownBranch;
  return (
    text: [
      prefix,
      branch,
      machine,
      if (offline) 'Offline',
    ].whereType<String>().where((part) => part.isNotEmpty).join(' · '),
    branchOffset: branch != null && branch.isNotEmpty
        ? (prefix.isNotEmpty ? prefix.length + 3 : 0)
        : null,
  );
}

String _countLabel(int count, String noun) {
  final plural = noun == 'harness' ? 'harnesses' : '${noun}s';
  return '$count ${count == 1 ? noun : plural}';
}
