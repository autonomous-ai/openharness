import '../shared/theme/prompt_style.dart';

import 'dart:async';
import 'dart:convert';

import 'package:collection/collection.dart' show compareNatural;
import 'package:flutter/foundation.dart' show immutable, listEquals, setEquals;

import '../accounts/account_lines.dart';
import '../accounts/accounts_models.dart';
import '../core/fuzzy_match.dart';
import '../core/local_key_value_store.dart';
import '../core/models.dart';
import '../widgets/engine_identity.dart';
import 'app_state.dart';
import 'harness_placement.dart';
import 'pane_arrangement.dart';
import 'session_content_search.dart';
import 'session_preview.dart';
import 'swarm.dart';
import 'swarm_catalog.dart';
import 'take_over.dart';
import 'terminal_pane.dart';

String swarmDestinationId(String id) => 'swarm:$id';
String agentDestinationId(String machineId, String agentId) =>
    'agent:$machineId\u0000$agentId';
String agentLocationId(String swarmId, int paneId) =>
    'location:$swarmId\u0000$paneId';

/// Session-local history contains identities only, never terminal buffers or
/// controllers. Repeated discovery/output notifications do not reorder it.
class SwarmNavigationHistory {
  SwarmNavigationHistory({this.storage});

  /// Where the recently used harnesses are kept between launches, or null to
  /// keep them for this session only (tests).
  ///
  /// A quick-open earns its keep in the first three rows, before anything is
  /// typed. Session-only memory meant every launch opened the box on an
  /// alphabetical list: the harness from an hour ago was no nearer than one
  /// from last month. Only harnesses are kept — their ids outlive a restart,
  /// and a tab's does not have to.
  final LocalKeyValueStore? storage;
  static const _storageKey = 'swarm_recent_v1';
  static const _commandsKey = 'swarm_recent_commands_v1';

  /// The commands run from the palette, most recent first. A palette that
  /// opens A–Z makes you type three letters for the command you ran a minute
  /// ago; an editor's opens on it.
  final _commands = <String>[];
  List<String> get recentCommands => List.unmodifiable(_commands);
  void rememberCommand(String id) {
    _commands.remove(id);
    _commands.insert(0, id);
    if (_commands.length > _kept) _commands.removeLast();
    _save();
  }

  static const _kept = 32;
  Timer? _saving;
  bool _disposed = false;

  /// Fold what the last session remembered in BEHIND what this one has already
  /// visited: a load that lands late must not reorder the present.
  Future<void> load() async {
    try {
      final raw = await storage?.read(_storageKey);
      if (raw == null || _disposed) return;
      final ids = jsonDecode(raw);
      if (ids is! List) return;
      for (final id in ids.take(_kept)) {
        if (id is String && id.startsWith('agent:') && !_recent.contains(id)) {
          _recent.add(id);
        }
      }
      _revision++;
      final commands = await storage?.read(_commandsKey);
      final ran = commands == null ? null : jsonDecode(commands);
      if (ran is List && !_disposed) {
        for (final id in ran.take(_kept)) {
          if (id is String && !_commands.contains(id)) _commands.add(id);
        }
      }
    } catch (_) {
      // A damaged list is an empty one; the next visit writes a good one.
    }
  }

  void _save() {
    if (storage == null || _disposed) return;
    // Focus moves in bursts; one write after it settles is enough.
    _saving?.cancel();
    _saving = Timer(const Duration(milliseconds: 600), () {
      final ids = [
        for (final id in _recent)
          if (id.startsWith('agent:')) id,
      ].take(_kept).toList();
      unawaited(
        storage!.write(_storageKey, jsonEncode(ids)).catchError((_) {}),
      );
      unawaited(
        storage!.write(_commandsKey, jsonEncode(_commands)).catchError((_) {}),
      );
    });
  }

  void dispose() {
    _disposed = true;
    _saving?.cancel();
  }

  static const capacity = 64;
  final _recent = <String>[];
  final _recentLocations = <String>[];
  (String, int?)? _location;
  final _trail = <(String, int?)>[];
  int _cursor = -1;
  bool _traversing = false;
  int _revision = 0;
  List<Object?>? _menuPresentation;
  List<SwarmDestination> _menuDestinations = const [];
  List<String> get recent => List.unmodifiable(_recent);
  List<String> get recentLocations => List.unmodifiable(_recentLocations);

  void record(AppNotifier app) {
    if (app.isDraftSwarm(app.activeSwarmId)) return;
    final location = (app.activeSwarmId, app.focusedPaneId);
    if (_location == location) return;
    if (!_traversing) {
      _trail.removeRange(_cursor + 1, _trail.length);
      _trail.add(location);
      if (_trail.length > capacity * 2) _trail.removeAt(0);
      _cursor = _trail.length - 1;
    }
    _revision++;
    if (_location?.$1 != location.$1) {
      _remember(swarmDestinationId(location.$1));
    }
    final pane = app.focusedPane;
    if (pane?.agentId != null) {
      _remember(agentDestinationId(pane!.machineId, pane.agentId!));
    }
    final destination = pane?.agentId != null
        ? agentLocationId(location.$1, pane!.id)
        : swarmDestinationId(location.$1);
    _recentLocations.remove(destination);
    _recentLocations.insert(0, destination);
    if (_recentLocations.length > capacity) _recentLocations.removeLast();
    _location = location;
  }

  int? _next(AppNotifier app, int direction) {
    for (
      var i = _cursor + direction;
      i >= 0 && i < _trail.length;
      i += direction
    ) {
      final (swarmId, paneId) = _trail[i];
      final swarm = app.swarms.where((s) => s.id == swarmId).firstOrNull;
      if (swarm == null ||
          (paneId == null && swarm.panes.isNotEmpty) ||
          (paneId != null && !swarm.panes.any((p) => p.id == paneId))) {
        continue;
      }
      if ((swarmId, paneId) != _location) return i;
    }
    return null;
  }

  bool canGoBack(AppNotifier app) => _next(app, -1) != null;
  bool canGoForward(AppNotifier app) => _next(app, 1) != null;

  /// Changes focus only; closed views are skipped without attaching a stream.
  void step(AppNotifier app, int direction) {
    if (direction != -1 && direction != 1) return;
    final index = _next(app, direction);
    if (index == null) return;
    final (swarmId, paneId) = _trail[index];
    _cursor = index;
    _traversing = true;
    try {
      app.selectSwarm(swarmId, attachPending: false);
      if (paneId != null) app.focusPane(paneId, reveal: true);
    } finally {
      _traversing = false;
    }
  }

  void _remember(String id) {
    _recent.remove(id);
    _recent.insert(0, id);
    if (_recent.length > capacity) _recent.removeLast();
    _save();
  }

  /// Native menus are ready before opening. Ordinary terminal output reuses
  /// this snapshot; navigation, membership and discovery invalidate it.
  List<SwarmDestination> menuDestinations(AppNotifier app) {
    final presentation = <Object?>[
      _revision,
      app.activeSwarmId,
      app.focusedPaneId,
      for (final swarm in app.swarms) ...[
        swarm.id,
        swarm.name,
        swarm.kind,
        for (final pane in swarm.panes)
          (
            pane.id,
            pane.machineId,
            pane.agentId,
            pane.session?.agentName,
            pane.session?.engineId,
          ),
      ],
      for (final machine in app.machineStates.values) ...[
        (
          machine.machine,
          machine.nodeOnline,
          machine.agents,
          machine.agents.length,
          machine.localEndpoint?.agentProjects,
          machine.localProjects,
        ),
        ...machine.dsh.byId.values,
        ..._accountNames(app, machine.machine.machineId),
      ],
    ];
    if (listEquals(_menuPresentation, presentation)) return _menuDestinations;
    _menuPresentation = presentation;
    final catalog = {
      for (final entry in swarmDestinations(
        app,
        recent: _recent,
        openOnly: true,
      ))
        if (entry.hasView) entry.id: entry,
    };
    return _menuDestinations = List.unmodifiable([
      for (final id in _recent) ?catalog[id],
    ]);
  }
}

/// A Claude Code or Codex conversation Harness did not start, on one machine:
/// run in a terminal or in the engine's own app, found on disk by that
/// machine's daemon (cli/src/lib/sessionSearch/external.ts). Cmd-P shows one
/// when a search matches it, and opens it as a new harness resuming it.
@immutable
class ExternalSessionRef {
  const ExternalSessionRef({
    required this.sessionId,
    required this.engine,
    required this.cwd,
    required this.origin,
    this.title = '',
    this.open = false,
    this.openIn,
  });

  final String sessionId, engine, cwd, title;

  /// `terminal`, `claude-app`, `codex-app` or `editor`.
  final String origin;

  /// Open in a running process elsewhere: opening it here too would have two
  /// processes writing one conversation.
  final bool open;

  /// Where it is open: `terminal`, which Harness can take it over from; `app`,
  /// which it cannot; `harness`, one of Harness's own panes whose agent the
  /// machine is still binding; or `maybe` a terminal, whose process was started
  /// on it and may have moved on (never stopped from here). Null when it is not
  /// open, or the machine predates taking over.
  final String? openIn;

  /// Open, and only in a terminal: opening it here moves it.
  bool get inTerminal => open && openIn == 'terminal';

  /// Where it ran, as a person says it.
  String get originLabel => switch (origin) {
    'claude-app' => 'Claude app',
    'codex-app' => 'Codex app',
    'editor' => 'editor',
    'app' => 'app',
    _ => 'terminal',
  };

  /// The engine, as a person calls it.
  String get engineName => externalEngineName(engine);
}

/// An engine's name for a conversation Harness did not start: Claude Code and
/// Codex by their products' names, every other engine by its own.
String externalEngineName(String engine) => switch (engine) {
  'claude' => 'Claude Code',
  'codex' => 'Codex',
  final other => engineIdentity(other).label,
};

String externalDestinationId(String machineId, String sessionId) =>
    'external:$machineId:$sessionId';

/// A searchable snapshot. Resolving a result again at activation prevents live
/// discovery or a closed tab from redirecting an action to unrelated work.
class SwarmDestination {
  SwarmDestination({
    required this.id,
    required this.title,
    required this.detail,
    this.detailBranchOffset,
    this.terminalDetail,
    this.promptContext,
    this.lastActivityAt,
    required this.swarmId,
    required this.current,
    this.machineId,
    this.machineLabel = '',
    this.agentId,
    this.modelId,
    this.agentEngine,
    this.agentProfile,
    this.addsClaudeAccount = false,
    this.storeId,
    this.engine,
    this.closedId,
    this.commandId,
    this.pickerQuery,
    this.shortcut,
    this.paneId,
    this.swarmName = '',
    this.projectId,
    this.previewKey,
    this.members = const {},
    this.isStore = false,
    this.isCreate = false,
    this.isNote = false,
    this.task,
    this.external,
    this.devicePub,
    this.deviceIsComputer = false,
    Iterable<String?> searchFields = const [],
    int titleFields = 1,
  }) : fields = [
         title.toLowerCase(),
         ...searchFields.whereType<String>().map((s) => s.toLowerCase()),
       ],
       titleFieldCount = titleFields;

  /// How many leading [fields] are "the name of the thing" rather than
  /// metadata: the row's title, plus the agent's own title when it has one.
  /// A match there outranks any match in a folder, a machine or a recap.
  final int titleFieldCount;

  final String id, title, detail, machineLabel;

  /// The branch's start in the readable metadata, for its decorative glyph.
  final int? detailBranchOffset;

  /// Plain-text identity for results without a provider mark. Put the agent
  /// and machine before paths and branches, which are more likely to truncate.
  final String? terminalDetail;
  final PromptContext? promptContext;

  /// When the harness's conversation last moved ([Agent.lastActivityAt]) — the
  /// true time, not when someone last opened it. What Open Harness sorts by,
  /// and the age it prints beside the row.
  final DateTime? lastActivityAt;
  final String? swarmId, machineId, agentId, engine;
  final String? modelId;
  final String? agentEngine;

  /// The account to run [agentEngine] under ([AgentProfile.key]); null when the machine has one.
  final String? agentProfile;

  /// The row that opens a new Claude account folder to sign in to.
  final bool addsClaudeAccount;
  bool get isAgentChoice => agentEngine != null;
  bool get isModel => modelId != null;
  final String? storeId;
  bool get isStoreEntry => storeId != null;
  final String? closedId;
  final String? commandId, shortcut;

  /// A Quick Access help row changes the query in place, keeping the picker,
  /// its destination tab, and keyboard focus rather than running a command.
  final String? pickerQuery;

  /// An exact navigation location. Never fall back to a different swarm.
  final int? paneId;
  final String swarmName;
  bool get isCommand => commandId != null;
  final String? projectId;
  final SessionPreviewKey? previewKey;
  final Set<String> members;

  /// The Harness Store's tab, open or recently closed. It holds no agents, so
  /// without this it would be drawn as an empty group; it wears the app icon.
  final bool isStore;

  /// The box's last row: make what was typed instead of finding it, the way a
  /// browser's address bar offers to search for what is not a page.
  final bool isCreate;

  /// What the create row would start the new harness on: what was typed.
  final String? task;

  /// A line the box answers with, not a place to go (`xyzzy`: "Nothing
  /// happens."). Return never takes it.
  final bool isNote;

  /// A conversation Harness did not start; opening it resumes it as a harness.
  final ExternalSessionRef? external;

  /// A phone, browser or computer signed in to the account that is not one of its machines: the
  /// Machines picker's Phones & apps, and a signed-in computer with no machine record. Its key in
  /// the account's device list.
  final String? devicePub;

  /// [devicePub] is a computer rather than a phone or browser.
  final bool deviceIsComputer;
  bool get isAccountDevice => devicePub != null;
  final bool current;
  final List<String> fields;
  bool get isProject => projectId != null;
  bool get isMachine =>
      agentId == null &&
      machineId != null &&
      !isProject &&
      !isModel &&
      external == null;
  bool get isGroup => isProject || isMachine;
  bool get isSwarm =>
      agentId == null &&
      !isGroup &&
      !isCommand &&
      !isCreate &&
      !isNote &&
      !isModel &&
      !isStoreEntry &&
      !isAgentChoice &&
      pickerQuery == null &&
      external == null &&
      devicePub == null;
  bool get hasView => swarmId != null;
}

enum SwarmSearchAction { open, addHere }

class SwarmResumeFailure implements Exception {
  const SwarmResumeFailure(this.destination, this.message, {this.code});
  final SwarmDestination destination;
  final String message;

  /// The machine's refusal, such as `SESSION_BUSY_IN_TERMINAL`, when it said.
  final String? code;

  /// A conversation open in a terminal, which can be taken over from there.
  bool get canTakeOver =>
      code == 'SESSION_OPEN_IN_TERMINAL' || code == 'SESSION_BUSY_IN_TERMINAL';

  /// Mid-turn in that terminal: wait for the turn, or stop it.
  bool get busy => code == 'SESSION_BUSY_IN_TERMINAL';
}

/// The tab cannot take the harnesses asked for. The window has already told
/// the person why ([AppNotifier.lastError]): the result itself is still
/// there, so the caller says nothing more.
class SwarmFull implements Exception {
  const SwarmFull();
}

Future<void> _resumeStoppedDestination(
  AppNotifier app,
  SwarmDestination destination,
) async {
  final machineId = destination.machineId;
  final agentId = destination.agentId;
  if (machineId == null || agentId == null) return;
  final failure = await app.resumeStoppedSession(machineId, agentId);
  if (failure != null) throw SwarmResumeFailure(destination, failure);
}

({String text, String terminalText, int? branchOffset}) _harnessDetail(
  String? type,
  AgentProject? project,
  String machine,
  bool offline, {
  required String agentLabel,
  required String? account,
}) {
  final prefix = [
    type,
    project?.label,
  ].whereType<String>().where((part) => part.isNotEmpty).join(' · ');
  final branch = project?.branch;
  return (
    terminalText: [
      agentLabel,
      machine,
      if (offline) 'Offline',
      project?.label,
      branch,
      account,
    ].whereType<String>().where((part) => part.isNotEmpty).join(' · '),
    text: [
      prefix,
      branch,
      machine,
      if (offline) 'Offline',
      account,
    ].whereType<String>().where((part) => part.isNotEmpty).join(' · '),
    branchOffset: branch?.isNotEmpty == true
        ? (prefix.isNotEmpty ? prefix.length + 3 : 0)
        : null,
  );
}

String? _harnessType(MachineState? machine, String? engine) =>
    (engine == null ? null : machine?.dsh[engine]?.category) ??
    engineIdentity(engine).category;

String _harnessLabel(MachineState? machine, String? engine, String? name) =>
    engineIdentity(
      engine,
      displayName: (engine == null ? null : machine?.dsh[engine]?.name) ?? name,
    ).label;

class SwarmSearchSelection {
  const SwarmSearchSelection(
    this.destination, [
    this.action = SwarmSearchAction.open,
  ]);
  final SwarmDestination destination;
  final SwarmSearchAction action;
}

List<Object?> _catalogPresentation(
  AppNotifier app,
  List<SavedSwarmProject> projects, {
  List<String> recent = const [],
}) => [
  app.activeSwarmId,
  app.focusedPaneId,
  ...recent,
  ...projects,
  for (final swarm in app.swarms) ...[
    swarm.id,
    swarm.name,
    swarm.kind,
    for (final pane in swarm.panes)
      (
        pane.id,
        pane.machineId,
        pane.agentId,
        pane.session?.agentName,
        pane.session?.engineId,
      ),
  ],
  for (final machine in app.machineStates.values) ...[
    (
      machine.machine,
      machine.nodeOnline,
      machine.needsLink,
      machine.connectionStatus,
      machine.isLocalMachine,
      machine.agents,
      machine.agents.length,
      machine.localEndpoint?.agentProjects,
      machine.localProjects,
    ),
    ...machine.dsh.byId.values,
    ..._accountNames(app, machine.machine.machineId),
  ],
];

/// What harness rows say of [machineId]'s accounts, for the caches of those rows: a name, or one going, changes them.
Iterable<Object?> _accountNames(AppNotifier app, String machineId) => [
  for (final engine in app.accounts.of(machineId)) ...[
    engine.engine,
    for (final account in engine.accounts) ...[
      account.id,
      accountName(account),
    ],
  ],
];

/// The account [agent] of [machineId] runs on, as its harness row names it, or null for none. One on a grid model runs
/// on no account, as the footer says none (WorkspacePaneAccount).
String? _agentAccount(AppNotifier app, String machineId, Agent? agent) {
  final engine = AccountEngine.values.asNameMap()[agent?.engine];
  if (agent == null || engine == null || agent.gridModel != null) return null;
  return agentAccountLabel(
    app.accounts
            .of(machineId)
            .where((each) => each.engine == engine)
            .firstOrNull
            ?.accounts ??
        const [],
    engine,
    engine == AccountEngine.claude ? agent.claudeHome : agent.codexHome,
  );
}

/// One catalog for all search entry points. Terminal output leaves these
/// normalized snapshots intact; only discovery, membership or metadata changes
/// rebuild them. Typing never reads a folder or asks a machine for data.
class SwarmSearchCatalog {
  List<Object?>? _presentation;
  List<SwarmDestination> _entries = const [];

  List<SwarmDestination> read(
    AppNotifier app,
    List<SavedSwarmProject> projects, {
    List<String> recent = const [],
  }) {
    final presentation = _catalogPresentation(app, projects, recent: recent);
    if (listEquals(_presentation, presentation)) return _entries;
    _presentation = presentation;
    final groups = swarmProjects(app, projects);
    final entries = swarmDestinations(
      app,
      recent: recent,
      projectGroups: groups,
    );
    // A one-harness tab is another view of that harness, not another result.
    // Its name remains an alias on the harness, including after a tab rename.
    entries.removeWhere((entry) => entry.isSwarm && entry.members.length == 1);
    final agentsById = {
      for (final entry in entries)
        if (entry.agentId != null) entry.id: entry,
    };
    final machineMembers = <String, Set<String>>{};
    for (final entry in agentsById.values) {
      (machineMembers[entry.machineId!] ??= {}).add(entry.id);
    }
    for (final machine in app.machineStates.values) {
      final id = machine.machine.machineId;
      final members = machineMembers[id] ?? const <String>{};
      entries.add(
        SwarmDestination(
          id: 'machine:$id',
          title: machine.machine.displayName,
          detail: machineRowDetail(machine, members.length),
          machineId: id,
          swarmId: null,
          current: false,
          members: Set.unmodifiable(members),
        ),
      );
    }
    for (final group in groups) {
      final members = {
        for (final entry in group.agents)
          if (agentsById.containsKey(
            agentDestinationId(entry.machineId, entry.agent.id),
          ))
            agentDestinationId(entry.machineId, entry.agent.id),
      };
      entries.add(
        SwarmDestination(
          id: 'project:${group.id}',
          projectId: group.id,
          title: group.name,
          detail: _countLabel(members.length, 'harness'),
          swarmId: null,
          current: false,
          members: Set.unmodifiable(members),
          searchFields: {
            group.saved?.path,
            for (final entry in group.agents) ...[
              entry.machine.machine.displayName,
              entry.project?.cwd,
              entry.project?.branch,
            ],
          },
        ),
      );
      // Explicit project associations from older daemons are searchable too.
      final name = group.name.toLowerCase();
      for (final id in members) {
        final entry = agentsById[id]!;
        if (!entry.fields.contains(name)) entry.fields.add(name);
      }
    }
    return _entries = List.unmodifiable(entries);
  }
}

/// Global navigation lists places that already exist. The same runtime has a
/// separate location in every swarm; discovery alone never creates a result
/// whose activation would add membership. Output reuses the cached snapshot.
class SwarmLocationCatalog {
  List<Object?>? _presentation;
  List<SwarmDestination> _entries = const [];

  List<SwarmDestination> read(
    AppNotifier app,
    List<SavedSwarmProject> projects,
  ) {
    final presentation = _catalogPresentation(app, projects);
    if (listEquals(presentation, _presentation)) return _entries;
    _presentation = presentation;
    // Resolve metadata once, and format only open locations. Navigation does
    // not need the Add catalog's thousands of unused agents or project groups.
    final agents = {
      for (final machine in app.machineStates.entries)
        for (final agent in machine.value.agents)
          (machine.key, agent.id): agent,
    };
    return _entries = List.unmodifiable([
      // Each tab's name worked out once, for its row and every pane's.
      for (final (swarm, name) in [
        for (final swarm in app.swarms) (swarm, swarm.name),
      ]) ...[
        _swarm(app, swarm, name),
        for (final pane in swarm.panes)
          if (pane.agentId != null)
            _location(
              app,
              swarm,
              name,
              pane,
              agents[(pane.machineId, pane.agentId!)],
            ),
      ],
    ]);
  }

  SwarmDestination _swarm(AppNotifier app, Swarm swarm, String name) {
    final machineLabel = _swarmMachineLabel(app, [
      for (final pane in swarm.panes)
        if (pane.agentId != null) pane.machineId,
    ]);
    return SwarmDestination(
      id: swarmDestinationId(swarm.id),
      title: name,
      detail: _agentCountLabel(swarm.panes.map((pane) => pane.agentId)),
      machineLabel: machineLabel,
      swarmId: swarm.id,
      swarmName: name,
      isStore: swarm.isStore,
      current: swarm.id == app.activeSwarmId,
      searchFields: [machineLabel],
    );
  }

  SwarmDestination _location(
    AppNotifier app,
    Swarm swarm,
    String swarmName,
    TerminalPane pane,
    Agent? agent,
  ) {
    final machine = app.machineStates[pane.machineId];
    final project = agent == null ? null : machine?.projectOf(agent);
    final machineLabel = machine?.machine.displayName ?? pane.machineId;
    final engine = agent?.identityEngine ?? pane.session?.engineId;
    final label = _harnessLabel(machine, engine, agent?.identityDisplayName);
    final detail = _harnessDetail(
      _harnessType(machine, engine),
      project,
      machineLabel,
      machine?.nodeOnline == false,
      agentLabel: label,
      account: _agentAccount(app, pane.machineId, agent),
    );
    return SwarmDestination(
      id: agentLocationId(swarm.id, pane.id),
      title: agent?.displayName ?? pane.session?.agentName ?? pane.agentId!,
      detail: detail.text,
      detailBranchOffset: detail.branchOffset,
      terminalDetail: detail.terminalText,
      promptContext: PromptContext(
        harness: label,
        machine: machineLabel,
        project: project?.label,
        branch: project?.shownBranch,
        leading: machine?.nodeOnline == false ? 'Offline' : null,
      ),
      swarmId: swarm.id,
      swarmName: swarmName,
      paneId: pane.id,
      machineId: pane.machineId,
      machineLabel: machineLabel,
      agentId: pane.agentId,
      previewKey: agent == null ? null : app.previewKey(pane.machineId, agent),
      engine: engine,
      lastActivityAt: agent?.lastActivityAt,
      current: swarm.id == app.activeSwarmId && pane.id == app.focusedPaneId,
      // The agent's own title first, ranked like the name: "board fab check"
      // finds the agent whose work that is, not whichever recap mentions fab.
      searchFields: [
        agent?.title,
        detail.text,
        project?.cwd,
        engine,
        label,
        swarmName,
      ],
      titleFields: agent?.title == null ? 1 : 2,
    );
  }
}

/// Open Harness sorts by conversation activity — the same time shown beside each
/// session, within each [SwarmMatchStrength]: typing "hn" puts the harness named
/// hn first, however many newer ones live in a folder whose path spells h…n.
/// Undated rows come last; ties retain visit recency and search relevance.
List<SwarmDestination> rankSwarmDestinationsByActivity(
  List<SwarmDestination> all,
  String query, {
  List<String> recent = const [],
  SessionPreviewStore? previews,
  Map<String, SessionContentHit>? contentHits,
  DateTime? Function(SwarmDestination row)? activityOf,
}) {
  final activity = activityOf ?? (SwarmDestination row) => row.lastActivityAt;
  final matches = _matchSwarmDestinations(
    all,
    query,
    previews,
    contentHits: contentHits,
  );
  final visits = {for (var i = 0; i < recent.length; i++) recent[i]: i};
  matches.sort((a, b) {
    final strength = a.strength.index.compareTo(b.strength.index);
    if (strength != 0) return strength;
    // What was said is ranked by the index, which weighs how well it matched
    // against how long ago; conversation activity decides between equal answers.
    if (a.strength == SwarmMatchStrength.said ||
        a.strength == SwarmMatchStrength.content) {
      final said = b.said.compareTo(a.said);
      if (said != 0) return said;
    }
    final aTime = activity(a.entry);
    final bTime = activity(b.entry);
    final byTime = aTime == null
        ? (bTime == null ? 0 : 1)
        : bTime == null
        ? -1
        : bTime.compareTo(aTime);
    if (byTime != 0) return byTime;
    final visit = (visits[a.entry.id] ?? recent.length).compareTo(
      visits[b.entry.id] ?? recent.length,
    );
    if (visit != 0) return visit;
    final score = a.score.compareTo(b.score);
    if (score != 0) return score;
    final name = compareNatural(a.entry.fields.first, b.entry.fields.first);
    return name != 0 ? name : a.entry.id.compareTo(b.entry.id);
  });
  return [for (final match in matches) match.entry];
}

/// Each swarm is one selectable parent, followed by its matching agent views.
/// Keep the parent even when only an agent matches, so its destination is clear.
/// Order groups by their best match/previous place, and agents by match within it.
List<SwarmDestination> rankSwarmLocations(
  List<SwarmDestination> all,
  String query, {
  List<String> recent = const [],
  SessionPreviewStore? previews,
}) {
  final groups = <String, List<SwarmDestination>>{};
  final parents = {
    for (final row in all)
      if (row.agentId == null) row.swarmId!: row,
  };
  for (final row in rankSwarmDestinations(
    all,
    query,
    recent: recent,
    previews: previews,
  )) {
    (groups[row.swarmId!] ??= []).add(row);
  }
  return [
    for (final group in groups.entries) ...[
      ?parents[group.key],
      ...group.value.where((row) => row.agentId != null),
    ],
  ];
}

Future<void> _attachSearchHarness(
  AppNotifier app,
  String machineId,
  String agentId, {
  required String swarmId,
  PaneSplitRequest? split,
  bool autoTile = false,
}) {
  final attachment = app.assignAgentToPane(
    null,
    machineId,
    agentId,
    swarmId: swarmId,
    split: split,
    autoTile: autoTile,
  );
  return attachment;
}

/// Opens or adds [selection], or false when the result is no longer there.
/// Throws [SwarmResumeFailure] when a stopped harness would not resume, and
/// [SwarmFull] when the tab cannot take it (the person is told why).
Future<bool> activateSwarmSearchSelection(
  AppNotifier app,
  SwarmSearchSelection selection, {
  required String destinationSwarmId,
  List<SavedSwarmProject> projects = const [],
  PaneSplitRequest? split,
  HarnessPlacement? placement,
  TakeOver? takeOver,
}) async {
  final opened = await _activateSwarmSearchSelection(
    app,
    selection,
    destinationSwarmId: destinationSwarmId,
    projects: projects,
    split: split,
    placement: placement,
    takeOver: takeOver,
  );
  return opened;
}

Future<bool> _activateSwarmSearchSelection(
  AppNotifier app,
  SwarmSearchSelection selection, {
  required String destinationSwarmId,
  List<SavedSwarmProject> projects = const [],
  PaneSplitRequest? split,
  HarnessPlacement? placement,
  TakeOver? takeOver,
}) async {
  final destination = selection.destination;
  if (destination.external case final external?) {
    final machineId = destination.machineId;
    if (machineId == null || split != null) return false;
    // A new harness that resumes it, in its own folder: the machine refuses one
    // that is open elsewhere, or already a harness, and says so. One open in a
    // terminal is moved here without a question (the owner, 2026-10-09: "why do
    // we need to confirm? just move"): `wait` quits that terminal at once when
    // it is between turns, and holds the move until a running turn ends. Sent
    // with the first create, so a move the daemon must first verify (its search
    // service busy) keeps that consent rather than stalling as open elsewhere.
    final (:error, :refusal) = await app.resumeConversation(
      machineId,
      engine: external.engine,
      folder: external.cwd,
      sessionId: external.sessionId,
      name: external.title.isEmpty ? null : external.title,
      swarmId: destinationSwarmId,
      placement: placement ?? HarnessPlacement.currentTab,
      takeOver: takeOver ?? TakeOver.wait,
    );
    if (error != null) {
      throw SwarmResumeFailure(destination, error, code: refusal);
    }
    return true;
  }
  if (placement != null && !destination.isGroup) {
    final machineId = destination.machineId;
    final agentId = destination.agentId;
    if (machineId == null || agentId == null || destination.isCommand) {
      return false;
    }
    final agent = app
        .stateOf(machineId)
        ?.agents
        .where((agent) => agent.id == agentId)
        .firstOrNull;
    final hasView = app.allPanes.any(
      (pane) => pane.machineId == machineId && pane.agentId == agentId,
    );
    if (agent == null ||
        (!agent.terminalAvailable && !agent.isStopped && !hasView)) {
      return false;
    }
    var target = app.swarms
        .where((tab) => tab.id == destinationSwarmId)
        .firstOrNull;
    if (placement == HarnessPlacement.currentTab) {
      if (target == null || target.isUtility || target.isOrchestrator) {
        return false;
      }
      _requireRoomFor(app, target, machineId, agentId);
    }
    await _resumeStoppedDestination(app, destination);
    if (placement == HarnessPlacement.currentTab) {
      if (!app.swarms.contains(target)) return false;
      _requireRoomFor(app, target!, machineId, agentId);
    } else {
      // Validate the saved target and wait for its terminal before allocating
      // a tab, so a refusal cannot leave an empty tab behind.
      app.newSwarm();
      target = app.activeSwarm;
    }
    await _attachSearchHarness(
      app,
      machineId,
      agentId,
      swarmId: target.id,
      autoTile: true,
    );
    if (app.activeSwarmId == target.id) {
      app.revealAgentView(machineId, agentId, preferredSwarmId: target.id);
    }
    return target.panes.any(
      (pane) => pane.machineId == machineId && pane.agentId == agentId,
    );
  }
  if (selection.action == SwarmSearchAction.open && !destination.isGroup) {
    return _activateSwarmDestination(
      app,
      destination,
      destinationSwarmId: destinationSwarmId,
    );
  }
  if (selection.action == SwarmSearchAction.addHere) {
    if (destination.agentId == null) {
      if (split != null || destination.isCommand) return false;
      var target = app.swarms
          .where((swarm) => swarm.id == destinationSwarmId)
          .firstOrNull;
      final catalog = SwarmSearchCatalog().read(app, projects);
      final live = catalog.where((row) => row.id == destination.id).firstOrNull;
      if (target == null ||
          live == null ||
          !setEquals(destination.members, live.members)) {
        return false;
      }
      final separateTab = placement == HarnessPlacement.newTab;
      final currentPanes = separateTab ? const <TerminalPane>[] : target.panes;
      final members = catalog
          .where(
            (row) =>
                destination.members.contains(row.id) &&
                !currentPanes.any(
                  (pane) =>
                      pane.machineId == row.machineId &&
                      pane.agentId == row.agentId,
                ),
          )
          .toList();
      if (members.isEmpty ||
          members.any(
            (row) =>
                !(app.machineStates[row.machineId]?.agents.any(
                      (agent) => agent.id == row.agentId,
                    ) ??
                    false),
          ) ||
          !_fits(app, target, members.length, separateTab)) {
        return false;
      }
      // Every membership is recorded before awaiting any attachment. A slow
      // machine cannot retarget the add or hold up the other agents.
      for (final row in members) {
        await _resumeStoppedDestination(app, row);
      }
      if (!app.swarms.contains(target) ||
          !_fits(app, target, members.length, separateTab)) {
        return false;
      }
      if (separateTab) {
        app.newSwarm();
        target = app.activeSwarm;
      }
      final openedTab = target;
      if (openedTab.panes.isEmpty && openedTab.name == Swarm.defaultName) {
        app.renameSwarm(openedTab.id, destination.title);
      }
      await Future.wait([
        for (final row in members)
          _attachSearchHarness(
            app,
            row.machineId!,
            row.agentId!,
            swarmId: openedTab.id,
          ),
      ]);
      return members.every(
        (row) => openedTab.panes.any(
          (pane) =>
              pane.machineId == row.machineId && pane.agentId == row.agentId,
        ),
      );
    }
    if (destination.agentId == null ||
        (split != null &&
            (split.swarmId != destinationSwarmId ||
                !app.isPaneSplitCurrent(split))) ||
        !app.swarms.any((s) => s.id == destinationSwarmId)) {
      return false;
    }
    final live = swarmDestinations(app)
        .where((e) => e.id == destination.id)
        .firstOrNull;
    if (live == null) return false;
    _requireRoomFor(
      app,
      app.swarms.singleWhere((s) => s.id == destinationSwarmId),
      destination.machineId!,
      destination.agentId!,
    );
    await _resumeStoppedDestination(app, live);
    final target = app.swarms
        .where((s) => s.id == destinationSwarmId)
        .firstOrNull;
    if (target == null || (split != null && !app.isPaneSplitCurrent(split))) {
      return false;
    }
    _requireRoomFor(app, target, destination.machineId!, destination.agentId!);
    final targetId = target.id;
    await _attachSearchHarness(
      app,
      destination.machineId!,
      destination.agentId!,
      swarmId: targetId,
      split: split,
    );
    if (app.activeSwarmId == targetId) {
      app.revealAgentView(
        destination.machineId!,
        destination.agentId!,
        preferredSwarmId: targetId,
      );
    }
    return app.swarms.any(
      (s) =>
          s.id == targetId &&
          s.panes.any(
            (p) =>
                p.machineId == destination.machineId &&
                p.agentId == destination.agentId,
          ),
    );
  }
  if (!canOpenSwarmGroup(
    app,
    destination,
    destinationSwarmId: destinationSwarmId,
  )) {
    return false;
  }
  final entries = SwarmSearchCatalog().read(app, projects);
  final group = entries
      .where((entry) => entry.id == destination.id)
      .firstOrNull;
  // Keep the membership represented by the selected result. Discovery may
  // change while this action is waiting to run.
  if (group == null || !group.members.containsAll(destination.members)) {
    return false;
  }
  final agents = [
    for (final entry in entries)
      if (entry.agentId != null && destination.members.contains(entry.id))
        (machineId: entry.machineId!, agentId: entry.agentId!),
  ];
  if (agents.length != destination.members.length) return false;
  final existing = _matchingGroupSwarm(app, destination);
  if (existing != null) {
    app.selectSwarm(existing.id);
    final focus = existing.focusedPaneId;
    if (focus != null) app.focusPane(focus);
    return true;
  }
  final target = app.swarms
      .where((swarm) => swarm.id == destinationSwarmId)
      .firstOrNull;
  if (target != null &&
      placement != HarnessPlacement.newTab &&
      target.panes.isEmpty) {
    app.selectSwarm(target.id);
  } else {
    app.newSwarm(name: group.title);
  }
  await app.seedSwarm(group.title, agents);
  return true;
}

/// Whether [count] harnesses fit in a tab of their own with [separateTab]
/// ([AppNotifier.harnessRoom]); into [target], [_requireRoom]. The desk drops
/// a `pane.add` past a tab's `deskMaxPanes` harnesses without a word, so a
/// selection that does not fit is refused whole, before any is added.
bool _fits(AppNotifier app, Swarm target, int count, bool separateTab) {
  if (separateTab) return count <= app.harnessRoom(null);
  _requireRoom(app, target, count);
  return true;
}

/// Throws [SwarmFull] when [target] does not take [count] more harnesses
/// ([AppNotifier.takesHarnesses], which tells the person why).
void _requireRoom(AppNotifier app, Swarm target, int count) {
  if (!app.takesHarnesses(target, count)) throw const SwarmFull();
}

/// [_requireRoom] for the harness [agentId], unless [target] shows it
/// already. Asked before a stopped harness is resumed, so none is resumed for
/// a tab that cannot show it, and again after.
void _requireRoomFor(
  AppNotifier app,
  Swarm target,
  String machineId,
  String agentId,
) {
  if (!target.panes.any(
    (pane) => pane.machineId == machineId && pane.agentId == agentId,
  )) {
    _requireRoom(app, target, 1);
  }
}

bool canOpenSwarmGroup(
  AppNotifier app,
  SwarmDestination destination, {
  required String destinationSwarmId,
}) =>
    // With no tab cap a group always has somewhere to open; only its size is
    // bounded, by what a new tab takes (`deskMaxPanes`). A group whose tab is
    // already open is selected there, whatever its size.
    destination.isGroup &&
    (destination.members.length <= app.harnessRoom(null) ||
        _matchingGroupSwarm(app, destination) != null);

Swarm? _matchingGroupSwarm(AppNotifier app, SwarmDestination destination) {
  bool matches(Swarm swarm) =>
      // Empty tabs only match their name; two empty projects are distinct.
      (destination.members.isNotEmpty || swarm.name == destination.title) &&
      swarm.panes.length == destination.members.length &&
      swarm.panes.every(
        (pane) =>
            pane.agentId != null &&
            destination.members.contains(
              agentDestinationId(pane.machineId, pane.agentId!),
            ),
      );
  return app.swarms
          .where((swarm) => swarm.name == destination.title && matches(swarm))
          .firstOrNull ??
      (matches(app.activeSwarm) ? app.activeSwarm : null) ??
      app.swarms.where(matches).firstOrNull;
}

String _agentCountLabel(Iterable<String?> ids) {
  final count = ids.whereType<String>().length;
  return '$count ${count == 1 ? 'harness' : 'harnesses'}';
}

/// What [machine]'s row says of it: its state ([MachineState.outOfReach]) and [mark], New or Suspended,
/// before what a narrow row may cut.
String machineRowDetail(
  MachineState machine,
  int harnesses, {
  bool waits = false,
  String? mark,
}) => [
  'Machine',
  if (machine.machine.machineShare case final share?)
    'Shared by ${share.owner}',
  ...machine.outOfReach(waits: waits),
  ?mark,
  _countLabel(harnesses, 'harness'),
].join(' · ');

String _countLabel(int count, String noun) {
  final plural = noun == 'harness' ? 'harnesses' : '${noun}s';
  return '$count ${count == 1 ? noun : plural}';
}

String _swarmMachineLabel(AppNotifier app, Iterable<String> machineIds) {
  final ids = machineIds.toSet();
  if (ids.isEmpty) return '';
  if (ids.length > 1) return '${ids.length} machines';
  final id = ids.single;
  return app.stateOf(id)?.machine.displayName ?? id;
}

/// The tab a closed agent was in, by its name while the tab is open; else as it was named then.
String _closedAgentSwarm(AppNotifier app, ClosedAgent entry) =>
    switch (app.swarms.where((s) => s.id == entry.swarmId).firstOrNull) {
      final tab? => tab.name,
      null => entry.swarmName,
    };

List<SwarmDestination> closedWorkDestinations(AppNotifier app) => [
  for (final entry in app.closedHistory)
    if (entry is ClosedSwarm)
      SwarmDestination(
        id: entry.historyId,
        closedId: entry.historyId,
        title: entry.name,
        engine: entry.engine,
        isStore: entry.kind == 'store',
        members: {
          for (final pane in entry.panes)
            if (pane.agentId != null)
              agentDestinationId(pane.machineId, pane.agentId!),
        },
        machineLabel: _swarmMachineLabel(app, [
          for (final pane in entry.panes)
            if (pane.agentId != null) pane.machineId,
        ]),
        detail:
            '${_agentCountLabel(entry.panes.map((pane) => pane.agentId))} · Recently closed',
        swarmId: null,
        current: false,
      )
    else if (entry is ClosedAgent)
      _closedAgentDestination(app, entry),
];

/// A closed agent's row names its account as an open one does, while its computer still lists the agent; nothing is said
/// of one it lists no more.
SwarmDestination _closedAgentDestination(AppNotifier app, ClosedAgent entry) {
  final account = _agentAccount(
    app,
    entry.machineId,
    app.machineStates[entry.machineId]?.agents
        .where((agent) => agent.id == entry.agentId)
        .firstOrNull,
  );
  return SwarmDestination(
    id: entry.historyId,
    closedId: entry.historyId,
    title: entry.name,
    detail: [
      entry.machineName,
      _closedAgentSwarm(app, entry),
      ?account,
      'Recently closed',
    ].join(' · '),
    swarmId: null,
    machineId: entry.machineId,
    machineLabel:
        app.stateOf(entry.machineId)?.machine.displayName ?? entry.machineName,
    agentId: entry.agentId,
    engine: entry.engine,
    current: false,
    searchFields: [
      entry.machineName,
      _closedAgentSwarm(app, entry),
      entry.engine,
      account,
    ],
  );
}

List<SwarmDestination> swarmDestinations(
  AppNotifier app, {
  List<String> recent = const [],
  bool openOnly = false,
  List<SwarmProjectGroup> projectGroups = const [],
}) {
  final owners = <String, List<Swarm>>{};
  final agents = <String, (MachineState, Agent)>{};
  final result = <SwarmDestination>[];
  final recency = {for (var i = 0; i < recent.length; i++) recent[i]: i};
  final projectsByAgent = <String, Set<String>>{};
  for (final group in projectGroups) {
    for (final entry in group.agents) {
      final id = agentDestinationId(entry.machineId, entry.agent.id);
      (projectsByAgent[id] ??= {}).add(group.id);
    }
  }
  for (final machine in app.machineStates.values) {
    for (final agent in machine.agents) {
      agents[agentDestinationId(machine.machine.machineId, agent.id)] = (
        machine,
        agent,
      );
    }
  }
  for (final swarm in app.swarms) {
    final context = <String?>[];
    final panes = swarm.panes.where((pane) => pane.agentId != null).toList();
    final members = <String>{};
    final projects = <String>{};
    final machines = <String>{};
    for (final pane in panes) {
      final id = agentDestinationId(pane.machineId, pane.agentId!);
      members.add(id);
      machines.add(pane.machineId);
      (owners[id] ??= []).add(swarm);
      final row = agents[id];
      final project = row?.$1.projectOf(row.$2);
      if (project != null) projects.add(project.identity(pane.machineId));
      projects.addAll(projectsByAgent[id] ?? const {});
      context.addAll([
        row?.$1.machine.displayName,
        row?.$2.name ?? pane.session?.agentName,
        project?.label,
        project?.name,
        project?.branch,
        project?.cwd,
        _harnessType(row?.$1, row?.$2.identityEngine ?? pane.session?.engineId),
      ]);
    }
    result.add(
      SwarmDestination(
        id: swarmDestinationId(swarm.id),
        title: swarm.name,
        engine: panes.length == 1
            ? agents[agentDestinationId(
                        panes.single.machineId,
                        panes.single.agentId!,
                      )]
                      ?.$2
                      .identityEngine ??
                  panes.single.session?.engineId
            : null,
        machineLabel: _swarmMachineLabel(app, machines),
        detail: [
          // Project and machine rows name their kind; a tab beside them
          // without one read as some fourth, unnamed thing.
          if (!swarm.isStore) 'Tab',
          _countLabel(members.length, 'harness'),
          if (projects.isNotEmpty) _countLabel(projects.length, 'project'),
          if (machines.isNotEmpty) _countLabel(machines.length, 'machine'),
        ].join(' · '),
        members: members,
        isStore: swarm.isStore,
        swarmId: swarm.id,
        current: swarm.id == app.activeSwarmId,
        searchFields: context.toSet(),
      ),
    );
  }
  // History refreshes on focus changes, but only offers existing views. Keep
  // their normal owner/metadata resolution without formatting every unopened
  // runtime in discovery. Add agent continues to include those runtimes.
  for (final id in {...owners.keys, if (!openOnly) ...agents.keys}) {
    final memberships = owners[id] ?? const <Swarm>[];
    final row = agents[id];
    if (memberships.isEmpty &&
        row?.$2.terminalAvailable != true &&
        row?.$2.isStopped != true) {
      continue;
    }
    Swarm? owner;
    var ownerRank = 1000;
    for (final candidate in memberships) {
      final rank = candidate.id == app.activeSwarmId
          ? -1
          : recency[swarmDestinationId(candidate.id)] ?? 999;
      if (rank < ownerRank) {
        owner = candidate;
        ownerRank = rank;
      }
    }
    final pane = owner?.panes
        .where(
          (p) =>
              p.agentId != null &&
              agentDestinationId(p.machineId, p.agentId!) == id,
        )
        .firstOrNull;
    final machineId = row?.$1.machine.machineId ?? pane!.machineId;
    final agentId = row?.$2.id ?? pane!.agentId!;
    final machine = app.machineStates[machineId];
    final project = row?.$1.projectOf(row.$2);
    final machineName = machine?.machine.displayName ?? machineId;
    final engine = row?.$2.identityEngine ?? pane?.session?.engineId;
    final type = _harnessType(machine, engine);
    final label = _harnessLabel(machine, engine, row?.$2.identityDisplayName);
    final account = _agentAccount(app, machineId, row?.$2);
    final detail = _harnessDetail(
      type,
      project,
      machineName,
      machine?.nodeOnline == false,
      agentLabel: label,
      account: account,
    );
    result.add(
      SwarmDestination(
        id: id,
        title: row?.$2.name ?? pane?.session?.agentName ?? agentId,
        detail: detail.text,
        detailBranchOffset: detail.branchOffset,
        terminalDetail: detail.terminalText,
        promptContext: PromptContext(
          harness: label,
          machine: machineName,
          project: project?.label,
          branch: project?.shownBranch,
          leading: machine?.nodeOnline == false ? 'Offline' : null,
        ),
        swarmId: owner?.id,
        machineId: machineId,
        machineLabel: machineName,
        agentId: agentId,
        previewKey: row == null ? null : app.previewKey(machineId, row.$2),
        engine: engine,
        lastActivityAt: row?.$2.lastActivityAt,
        current:
            owner?.id == app.activeSwarmId && pane?.id == app.focusedPaneId,
        // The agent's own title is ranked like its name (see titleFields):
        // "board fab check" finds the agent whose work that is, never the
        // one whose folder or recap happens to mention fab.
        searchFields: [
          row?.$2.title,
          type,
          machineName,
          project?.label,
          project?.name,
          project?.branch,
          project?.cwd,
          engine,
          label,
          account,
          ...memberships.map((s) => s.name),
        ],
        titleFields: row?.$2.title == null ? 1 : 2,
      ),
    );
  }
  return result;
}

final _words = RegExp(r'\s+');

List<String> swarmQueryTerms(String query) {
  final needle = query.trim().toLowerCase();
  return needle.isEmpty ? const [] : needle.split(_words);
}

/// The same field preference drives ranking and the visible match emphasis.
/// A good metadata match should not paint unrelated fuzzy title characters.
/// Whole words beat fragments: "port" is exact in "port", a prefix of
/// "port audit", a word of "windows port" and only a fragment of "support".
/// Scattered letters must start a word and stay close together; loose, they
/// matched nearly any folder ("auth" in ".../autonomous-harness/...").
///
/// [strict] is for harness rows: hundreds of names and long folder paths, where
/// loose letters match nearly anything, so scattered letters must start a word
/// and stay close, and two letters count only as initials. Commands, machines,
/// projects and models are short curated lists that keep any scattered
/// letters, so abbreviations like "kb" and "mbp" still work.
int? swarmFieldMatchScore(
  String field,
  String term, {
  required bool title,
  bool strict = false,
}) {
  final offset = field.indexOf(term);
  final int score;
  if (offset == 0) {
    score = field.length == term.length ? 0 : 8;
  } else if (offset > 0) {
    score = wordStartIndexOf(field, term, offset) >= 0 ? 12 : 16;
  } else {
    final spread = strict
        ? wordSubsequenceSpread(field, term)
        : subsequenceSpread(field, term);
    if (spread == null) return null;
    score = 128 + spread;
  }
  return (title ? 0 : 64) + score;
}

/// How well a row matched, coarsest first. Harnesses order by activity only
/// among equally good matches, so the one named for a word is never buried
/// under newer ones that mention it in a folder or a recap.
enum SwarmMatchStrength {
  /// The whole query is the name.
  exact,

  /// Every word starts a word of the name or title.
  name,

  /// A fragment of the name, or a whole word of the project, branch or machine.
  context,

  /// A fragment of the project, branch, folder or machine.
  fragment,

  /// Every word in one turn of the conversation — asked, answered, or a file
  /// or command it touched — as the machine's session index found it.
  said,

  /// The words appear in the conversation, but not together.
  content,

  /// Scattered letters of the name or its context: real words anywhere in
  /// the conversation are better evidence than letters strewn across a name.
  scattered;

  static SwarmMatchStrength ofScore(int score) => score <= 12
      ? name
      : score <= 76
      ? context
      : score < 128
      ? fragment
      : scattered;
}

typedef _SwarmMatch = ({
  SwarmDestination entry,
  int score,
  SwarmMatchStrength strength,

  /// How the session index ranked this row among its machine's hits, as a
  /// reciprocal rank (higher is better), when it found it.
  double said,
});

/// Each word may match a different field, in either order: "mini auth" and
/// "auth mini" both find Auth on Mac mini. Existing preview text is the last
/// resort, matched at word starts so "port" does not find every "support".
/// Reading it never warms the cache or contacts a machine.
///
/// [contentHits] are what the machines' session indexes found for this query,
/// by row id: everything ever said in each session, not only the recent
/// excerpt the preview holds. A hit vouches for every word, so it admits a
/// row the fields alone cannot, and lifts one that only scattered letters
/// matched.
List<_SwarmMatch> _matchSwarmDestinations(
  List<SwarmDestination> all,
  String query,
  SessionPreviewStore? previews, {
  Map<String, SessionContentHit>? contentHits,
}) {
  final needle = query.trim().toLowerCase();
  final terms = swarmQueryTerms(query);
  final matches = <_SwarmMatch>[];
  for (final entry in all) {
    if (needle.isNotEmpty &&
        entry.fields.take(entry.titleFieldCount).contains(needle)) {
      matches.add((
        entry: entry,
        score: -1,
        strength: SwarmMatchStrength.exact,
        said: 0,
      ));
      continue;
    }
    final hit = terms.isEmpty ? null : contentHits?[entry.id];
    final hitStrength = hit == null
        ? null
        : hit.together
        ? SwarmMatchStrength.said
        : SwarmMatchStrength.content;
    var total = 0;
    var strength = SwarmMatchStrength.name;
    String? excerpt;
    for (final term in terms) {
      int? best;
      for (var i = 0; i < entry.fields.length; i++) {
        final field = entry.fields[i];
        final score = swarmFieldMatchScore(
          field,
          term,
          title: i < entry.titleFieldCount,
          strict: entry.agentId != null,
        );
        if (score == null) continue;
        if (best == null || score < best) best = score;
        // Every remaining field is metadata, whose best possible score is 64.
        // A whole-word or fragment title match already beats that; an exact
        // metadata match ties it. Neither needs further field scans.
        if (best <= 64) break;
      }
      final SwarmMatchStrength termStrength;
      if (best == null) {
        excerpt ??= entry.previewKey == null
            ? ''
            : previews?.read(entry.previewKey!)?.searchText ?? '';
        if (wordStartIndexOf(excerpt, term) < 0) {
          total = -1;
          break;
        }
        termStrength = SwarmMatchStrength.content;
        best = 256;
      } else {
        termStrength = SwarmMatchStrength.ofScore(best);
      }
      if (termStrength.index > strength.index) strength = termStrength;
      total += best;
    }
    if (hitStrength != null &&
        (total < 0 || hitStrength.index < strength.index)) {
      strength = hitStrength;
      if (total < 0) total = 256 * terms.length;
    }
    if (total >= 0) {
      matches.add((
        entry: entry,
        score: total,
        strength: strength,
        // Reciprocal rank: each machine's session index ranks its own hits, and
        // a machine's first is as good as another's first.
        said: hit == null ? 0 : 1 / (1 + hit.position),
      ));
    }
  }
  return matches;
}

/// Names outrank incidental metadata, and metadata outranks preview text.
List<SwarmDestination> rankSwarmDestinations(
  List<SwarmDestination> all,
  String query, {
  List<String> recent = const [],
  SessionPreviewStore? previews,
}) {
  final needle = query.trim().toLowerCase();
  final recency = {for (var i = 0; i < recent.length; i++) recent[i]: i};
  final ranked = _matchSwarmDestinations(all, query, previews);
  int tier(SwarmDestination e) => !e.hasView
      ? 3
      : e.current
      ? 2
      : recency.containsKey(e.id)
      ? 0
      : 1;
  bool content(_SwarmMatch match) =>
      match.strength == SwarmMatchStrength.content ||
      match.strength == SwarmMatchStrength.said;
  ranked.sort((a, b) {
    var order = (content(a) ? 1 : 0).compareTo(content(b) ? 1 : 0);
    if (order == 0) order = a.score.compareTo(b.score);
    if (order == 0 && needle.isEmpty) {
      order = tier(a.entry).compareTo(tier(b.entry));
    }
    if (order == 0) {
      order = (recency[a.entry.id] ?? 999).compareTo(
        recency[b.entry.id] ?? 999,
      );
    }
    if (order == 0) {
      order = compareNatural(a.entry.fields.first, b.entry.fields.first);
    }
    return order == 0 ? a.entry.id.compareTo(b.entry.id) : order;
  });
  return [for (final row in ranked) row.entry];
}

/// Opens [destination], or false. A tab that cannot take it has told the
/// person why ([SwarmFull]); this answers false for it, as its callers show
/// nothing more either way.
Future<bool> activateSwarmDestination(
  AppNotifier app,
  SwarmDestination destination, {
  required String destinationSwarmId,
}) async {
  try {
    return await _activateSwarmDestination(
      app,
      destination,
      destinationSwarmId: destinationSwarmId,
    );
  } on SwarmFull {
    return false;
  }
}

Future<bool> _activateSwarmDestination(
  AppNotifier app,
  SwarmDestination destination, {
  required String destinationSwarmId,
}) async {
  // Workspace commands are owned by the screen, never resolved as an agent.
  if (destination.isCommand) return false;
  if (destination.closedId != null) {
    return app.reopenClosed(historyId: destination.closedId);
  }
  if (destination.paneId != null) {
    final swarm = app.swarms
        .where((s) => s.id == destination.swarmId)
        .firstOrNull;
    final pane = swarm?.panes
        .where(
          (p) =>
              p.id == destination.paneId &&
              p.machineId == destination.machineId &&
              p.agentId == destination.agentId,
        )
        .firstOrNull;
    if (swarm == null || pane == null) return false;
    app.selectSwarm(swarm.id, attachPending: false);
    app.focusPane(pane.id, reveal: true);
    return true;
  }
  if (destination.isSwarm) {
    if (!app.swarms.any((s) => s.id == destination.swarmId)) return false;
    app.selectSwarm(destination.swarmId!, attachPending: false);
    final pane = app.focusedPane;
    if (pane != null) app.focusPane(pane.id, reveal: true);
    return true;
  }
  if (app.revealAgentView(
    destination.machineId!,
    destination.agentId!,
    preferredSwarmId: destination.swarmId,
  )) {
    return true;
  }
  // An existing-view result that disappeared must never become an Add action.
  if (destination.hasView) return false;
  final agent = app.machineStates[destination.machineId]?.agents
      .where((a) => a.id == destination.agentId)
      .firstOrNull;
  final machineId = destination.machineId!;
  final agentId = destination.agentId!;
  final before = app.swarms
      .where((s) => s.id == destinationSwarmId)
      .firstOrNull;
  if ((agent?.terminalAvailable != true && agent?.isStopped != true) ||
      before == null) {
    return false;
  }
  _requireRoomFor(app, before, machineId, agentId);
  await _resumeStoppedDestination(app, destination);
  final target = app.swarms
      .where((s) => s.id == destinationSwarmId)
      .firstOrNull;
  if (target == null) return false;
  _requireRoomFor(app, target, machineId, agentId);
  final targetId = target.id;
  await _attachSearchHarness(
    app,
    destination.machineId!,
    destination.agentId!,
    swarmId: targetId,
  );
  if (app.activeSwarmId == targetId) {
    final pane = app.focusedPane;
    if (pane?.machineId == destination.machineId &&
        pane?.agentId == destination.agentId) {
      app.focusPane(pane!.id, reveal: true);
    }
  }
  final opened = app.swarms.any(
    (s) =>
        s.id == targetId &&
        s.panes.any(
          (p) =>
              p.machineId == destination.machineId &&
              p.agentId == destination.agentId,
        ),
  );
  return opened;
}
