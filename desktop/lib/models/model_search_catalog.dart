import 'dart:async';

import 'package:flutter/foundation.dart';

import '../accounts/account_lines.dart';
import '../accounts/accounts_controller.dart';
import '../accounts/accounts_models.dart';
import '../core/models.dart';
import '../state/swarm_navigation.dart';
import '../usage/models_menu_controller.dart';
import '../usage/usage_window.dart' show windowUsedLine;
import '../widgets/pane_list.dart' show paneListClock;
import '../widgets/resting_model_words.dart';
import 'api_connections_controller.dart';
import 'local_model.dart';
import 'model_manager_controller.dart';

/// Between a shared model's name and the machine serving it, in its row's title.
const modelMachineSeparator = ' · ';

/// What a shared model's second line says: the machine serving it, and the grid it serves on.
String servedOn(String machine, String? grid) => [
  if (machine.isNotEmpty) machine,
  if (grid != null && grid.isNotEmpty) grid,
].join(modelMachineSeparator);

enum ModelSearchSection {
  subscriptions('Subscriptions'),
  apis('APIs'),
  local('Your models'),

  /// Models a machine of yours can download: the grid catalog's picks for it. Its heading names the
  /// machine and its memory ([ModelSearchCatalog.catalogHeading]); this label is its search word.
  catalog('Get models'),
  shared('Shared with you');

  const ModelSearchSection(this.label);
  final String label;
}

/// Public model metadata shared by the picker and its preview. Filtering this
/// snapshot never scans a machine or changes a harness's selected model.
class ModelSearchEntry {
  ModelSearchEntry({
    required this.id,
    required this.name,
    required this.source,
    required this.status,
    this.local,
    this.api,
    this.apiModel,
    this.subscription,
    this.account,
    this.node,
    this.searchAliases = const [],
    this.controller,
    this.own = false,
    this.elsewhere = false,
    this.gridModel,
    this.sharedBy,
  });
  final String id, name, source, status;
  final String? node;
  final LocalModel? local;
  final ApiConnection? api;

  /// One of [api]'s chat models: a row a harness can run on through that API ([api] is its API).
  /// Null on the API's own row.
  final ApiModel? apiModel;
  final Map<String, Object?>? subscription;

  /// One of the person's accounts, where their computer lists them. Elsewhere [subscription] is what was read of one.
  final EngineAccount? account;

  /// Whether [account] is none that is listed, but the one a pane was started on, whichever that is.
  bool get isPanesOwn => account?.id.isEmpty ?? false;

  /// What its preview is headed by: of an account, all its Accounts page says.
  String get title => switch (account) {
    final account? when !isPanesOwn => accountTitle(account),
    _ => name,
  };
  final List<String> searchAliases;
  final ModelManagerController? controller;
  final bool own;

  /// Served by another machine — one of yours, or one shared with you. Its row is listed under
  /// Shared with you even when it is [own], and keeps the controls an own model has.
  final bool elsewhere;
  final GridModel? gridModel;
  final String? sharedBy;

  ModelSearchSection get section => subscription != null || account != null
      ? ModelSearchSection.subscriptions
      : api != null
      ? ModelSearchSection.apis
      : isDownload
      ? ModelSearchSection.catalog
      : own && !elsewhere
      ? ModelSearchSection.local
      : ModelSearchSection.shared;

  /// A catalog model a machine of yours does not have yet — downloading, or not started on.
  /// An engine of yours that is not serving is still yours ([LocalModel.canStop]).
  bool get isDownload =>
      local != null &&
      !local!.downloaded &&
      !local!.canStop &&
      gridModel == null;

  bool get needsDownload =>
      local != null &&
      !local!.downloaded &&
      gridModel == null &&
      controller?.operationFor(local!)?.active != true;

  // Installed weights stay above discovery-only rows and the download catalog.
  int get localRank => local?.downloaded == true
      ? 0
      : gridModel != null
      ? 1
      : 2;

  late final destination = SwarmDestination(
    id: id,
    modelId: id,
    // An API's model is listed under its API's row, so it is named alone.
    title: sharedBy?.isNotEmpty == true
        ? '$name$modelMachineSeparator$sharedBy'
        : name,
    detail: [source, node, if (status.isNotEmpty) status].nonNulls.join(' · '),
    swarmId: null,
    current: false,
    searchFields: [
      section.label,
      source,
      node,
      sharedBy,
      status,
      local?.id,
      api?.host,
      api?.name,
      apiModel?.name,
      ...searchAliases,
    ],
  );
}

/// The row id of [modelId] on the API saved as [connectionId].
String apiModelRowId(String connectionId, String modelId) =>
    'model:apimodel:$connectionId:$modelId';

class ModelSearchCatalog extends ChangeNotifier {
  ModelSearchCatalog(
    this.manager,
    this.subscriptions, {
    this.pollHosts = true,
  }) {
    manager.addListener(_changed);
    manager.apis.addListener(_apisChanged);
    subscriptions.addListener(_changed);
    manager.app.addListener(_machinesChanged);
  }
  final ModelManagerController manager;
  final ModelsMenuController subscriptions;
  final bool pollHosts;
  AccountsController get _accounts => manager.app.accounts;

  /// The computer whose accounts are listed: that of the pane which asked, or null for this one.
  String? _accountsOf;
  final _hosts = <String, ModelManagerController>{};
  final _managedRowIds = <String, String>{};
  bool _visible = false;
  bool _watchInstalled = false;
  bool _disposed = false;

  /// Something the list is made of changed since it was built.
  bool _stale = true;
  bool _telling = false;
  Map<String, ModelSearchEntry> _entries = const {};
  List<SwarmDestination> _rows = const [];

  Map<String, ModelSearchEntry> get entries {
    if (_stale) _build();
    return _entries;
  }

  /// The entry of a row, by its [SwarmDestination.modelId]. A row that is no model has none, and asking builds nothing.
  ModelSearchEntry? entry(String? modelId) =>
      modelId == null ? null : entries[modelId];

  List<SwarmDestination> get rows {
    if (_stale) _build();
    return _rows;
  }

  /// The list is built when it is read, so not while it is closed. One change of the app comes from the app and from
  /// each computer's models in turn: the listeners are told once, after the last.
  void _changed() {
    _stale = true;
    if (_telling) return;
    _telling = true;
    scheduleMicrotask(() {
      if (_telling) _tell();
    });
  }

  /// Told at once: whoever saves an API looks for its row as soon as it is saved.
  void _apisChanged() {
    _stale = true;
    _tell();
  }

  void _tell() {
    _telling = false;
    if (!_disposed) notifyListeners();
  }

  /// The footer shares the picker's per-machine inventory, without loading API
  /// catalogs or marking the picker visible. Start after the first frame.
  void watchInstalled() {
    if (_watchInstalled) return;
    _watchInstalled = true;
    _machinesChanged();
  }

  List<ModelManagerController> get _inventories => [manager, ..._hosts.values];

  /// Same daemon model id + quantization on several machines is one variant.
  /// Catalog downloads, API rows, subscriptions and shared grids are excluded.
  int? get installedCount {
    final inventories = _inventories.where((owner) => owner.loaded);
    if (inventories.isEmpty) return null;
    return {
      for (final owner in inventories)
        for (final model in owner.localModels)
          if (model.downloaded || model.canStop)
            (model.id.trim().toLowerCase(), model.quantization?.toLowerCase()),
    }.length;
  }

  String get installedDetail {
    final count = installedCount;
    final machines = _inventories
        .where(
          (owner) => owner.localModels.any(
            (model) => model.downloaded || model.canStop,
          ),
        )
        .length;
    final unknown = _inventories
        .where((owner) => !owner.inventoryAvailable)
        .length;
    return [
      count == null
          ? 'Installed local models have not been read yet.'
          : '$count local model${count == 1 ? '' : 's'} installed across '
                '$machines machine${machines == 1 ? '' : 's'}.',
      if (unknown > 0)
        'Inventory unavailable on $unknown machine${unknown == 1 ? '' : 's'}; showing last known models.',
      'Open local models.',
    ].join('\n');
  }

  void setVisible(bool visible) {
    if (_visible == visible) return;
    _visible = visible;
    _followAccounts(visible);
    manager.apis.loadModels(wanted: visible);
    _machinesChanged();
    for (final controller in _hosts.values) {
      controller.setPanelVisible(visible);
      if (visible) unawaited(controller.refresh());
    }
  }

  void _machinesChanged() {
    final machines = manager.app.machineStates;
    for (final id in _hosts.keys.toList()) {
      final machine = machines[id];
      if (machine == null ||
          id == manager.machine?.machine.machineId ||
          machine.machine.isShared ||
          machine.needsLink) {
        _hosts.remove(id)!.dispose();
        _managedRowIds.removeWhere((key, _) => key.startsWith('$id:'));
      }
    }
    if (_visible || _watchInstalled) {
      for (final machine in machines.values) {
        final id = machine.machine.machineId;
        if (id == manager.machine?.machine.machineId ||
            machine.machine.isShared ||
            machine.needsLink ||
            _hosts.containsKey(id)) {
          continue;
        }
        final controller = ModelManagerController(
          manager.app,
          targetMachineId: id,
          poll: manager.poll && pollHosts,
          backgroundInventory: _watchInstalled,
        );
        _hosts[id] = controller;
        controller.addListener(_changed);
        controller.setPanelVisible(_visible);
        controller.start();
      }
    }
    _changed();
  }

  /// Their rows follow them, and the minutes their figures age by, while they are in sight.
  void _followAccounts(bool follow) {
    for (final each in [_accounts, paneListClock]) {
      follow ? each.addListener(_changed) : each.removeListener(_changed);
    }
  }

  /// Lists the accounts of [machineId], or with null this computer's.
  void showAccountsOf(String? machineId) {
    if (_accountsOf == machineId) return;
    _accountsOf = machineId;
    _changed();
  }

  /// The computer whose accounts are listed, or would be once it has told them.
  String? get accountsMachineId => _accountsOf ?? _accounts.thisComputer?.id;

  /// Whether [accountsMachineId] runs a Harness from before accounts. Until it has answered, nobody knows.
  bool get hasNoAccounts => switch (accountsMachineId) {
    final id? => _accounts.statusOf(id) == AccountsStatus.unsupported,
    null => true,
  };

  /// The person's accounts on [accountsMachineId]. While it has told none, what was read of them on every computer, as a
  /// Harness from before accounts has it. None of someone else's. For a pane also [ModelSearchEntry.isPanesOwn], which the
  /// picker lists where it can't tell the pane's account.
  Iterable<ModelSearchEntry> _subscriptionEntries() sync* {
    final machineId = accountsMachineId;
    final machine = manager.app.stateOf(machineId ?? '');
    if (_accountsOf != null && machine?.isOwnComputer != true) return;
    final engines = machineId == null
        ? const <EngineAccounts>[]
        : _accounts.of(machineId);
    if (engines.isEmpty) {
      for (final row in subscriptions.rows) {
        yield ModelSearchEntry(
          id: subscriptionSearchId(row),
          name: [
            '${row['title'] ?? 'Subscription'}',
            if ('${row['account'] ?? ''}'.isNotEmpty) '${row['account']}',
          ].join(' · '),
          source: 'Subscription',
          status: '${row['status'] ?? 'Usage unavailable'}',
          subscription: row,
        );
      }
      return;
    }
    final now = paneListClock.now();
    for (final account in engines.expand((engine) => engine.accounts)) {
      yield ModelSearchEntry(
        id: 'model:account:${account.engine.name}:${account.id}',
        name: accountName(account),
        source: account.engine.lab,
        node: machine?.machine.displayName,
        status: usageLine(account, _accounts.usageOf(account), now) ?? '',
        account: account,
        searchAliases: [accountTitle(account), account.engine.label],
      );
    }
    if (_accountsOf == null) return;
    for (final engine in AccountEngine.values) {
      yield ModelSearchEntry(
        id: 'model:account:${engine.name}:',
        name: kOwnAccount,
        source: engine.lab,
        status: '',
        account: EngineAccount(id: '', engine: engine, isDefault: false),
        searchAliases: [engine.label],
      );
    }
  }

  /// What is used of each limit of [account]. What was read before it was signed out is no figure of it now.
  List<String> limitsOf(EngineAccount account) {
    if (account.state != AccountState.signedIn) return const [];
    final now = paneListClock.now();
    return [
      for (final window
          in _accounts.usageOf(account)?.current(now) ??
              const <AccountWindow>[])
        windowUsedLine(window, now),
    ];
  }

  Future<void> refresh({bool force = false}) async {
    _machinesChanged();
    if (_visible) manager.apis.loadModels(reread: force);
    await Future.wait([
      manager.refresh(force: force),
      for (final controller in _hosts.values) controller.refresh(force: force),
    ]);
  }

  // Harness already stores both naming conventions on one machine record.
  // Resolve that record first, then take model ids and capabilities from its
  // own inventory. Duplicate names never grant control over an arbitrary host.
  ModelManagerController? _hostFor(String node) {
    if (node.isEmpty) return null;
    final matching = manager.app.machineStates.values.where(
      (state) =>
          !state.machine.isShared &&
          (state.machine.hostname == node || state.machine.name == node),
    );
    if (matching.length != 1) return null;
    final host = matching.single;
    return host.machine.machineId == manager.machine?.machine.machineId
        ? manager
        : _hosts[host.machine.machineId];
  }

  String _managedKey(ModelManagerController owner, LocalModel model) =>
      '${owner.machine?.machine.machineId}:${model.id}';

  void _build() {
    _stale = false;
    final discovered = <ModelSearchEntry>[];
    final served = <String, GridModel>{};
    for (final section in manager.sections) {
      for (final model in section.models) {
        final owner = section.own ? _hostFor(model.node) : null;
        final matches =
            owner?.localModels
                .where(
                  (local) =>
                      (local.downloaded || local.canStop) &&
                      local.answersTo(model.id),
                )
                .toList() ??
            const <LocalModel>[];
        final id =
            'model:${section.own ? 'own' : 'shared'}:${section.name}:${model.node}:${model.id}';
        final gridModel = GridModel(
          id: model.id,
          node: model.node,
          grid: model.grid ?? section.name,
          unavailable: model.unavailable,
        );
        if (owner != null && matches.length == 1) {
          served[_managedKey(owner, matches.single)] = gridModel;
          _managedRowIds.putIfAbsent(
            _managedKey(owner, matches.single),
            () => id,
          );
          continue;
        }
        final words = sectionWords(section);
        // Your models are this computer's. A model another machine serves — on your own grid too —
        // is shared with you, named with that machine and its grid (owner, 2026-10-18: Muse-Glimmer,
        // served by another machine on the account's grid, read as if it were on this one).
        final here = section.own && identical(owner, manager);
        final machine = owner?.machine?.machine.displayName ?? model.node;
        discovered.add(
          ModelSearchEntry(
            id: id,
            // Shown without its quant, as hn shows it; found, and switched onto, by its id.
            name: withoutQuant(model.id),
            source: here ? 'On this computer' : 'Shared · ${gridModel.grid}',
            node: machine,
            searchAliases: [model.id, model.node, if (here) 'local'],
            own: section.own,
            elsewhere: !here,
            controller: owner,
            gridModel: gridModel,
            sharedBy: here ? null : servedOn(machine, gridModel.grid),
            status:
                offlineRowNote(model) ??
                words.sentence ??
                words.subtitle ??
                (manager.models?.reachable == false
                    ? 'Unavailable'
                    : 'Available'),
          ),
        );
      }
    }
    final local = [
      for (final owner in [manager, ..._hosts.values])
        for (final model in owner.localModels) (owner: owner, model: model),
    ];
    int rank(ModelManagerController owner, LocalModel model) =>
        owner.operationFor(model)?.active == true
        ? 0
        : model.running
        ? 1
        : model.downloaded
        ? 2
        : 3;
    local.sort((a, b) {
      final state = rank(a.owner, a.model).compareTo(rank(b.owner, b.model));
      if (state != 0) return state;
      // Preserve the daemon's order, not an alphabetised re-sort: it ranks the
      // catalog's downloads for a coding agent on that machine (`rankForCoding`
      // in the CLI's localModels.ts), so its first are the ones to offer.
      final aIndex = a.owner.localModels.indexOf(a.model);
      final bIndex = b.owner.localModels.indexOf(b.model);
      final order = aIndex.compareTo(bIndex);
      if (order != 0) return order;
      final host = (a.owner.machine?.machine.displayName ?? '').compareTo(
        b.owner.machine?.machine.displayName ?? '',
      );
      return host != 0
          ? host
          : _managedKey(
              a.owner,
              a.model,
            ).compareTo(_managedKey(b.owner, b.model));
    });
    // A row names its model alone; the quantization is in the preview. Only two versions of one
    // model on one machine need it to be told apart.
    final named = <String, int>{};
    for (final (:owner, :model) in local) {
      final key = '${identityHashCode(owner)}:${model.shownName.toLowerCase()}';
      named[key] = (named[key] ?? 0) + 1;
    }
    bool twin(ModelManagerController owner, LocalModel model) =>
        (named['${identityHashCode(owner)}:${model.shownName.toLowerCase()}'] ??
            0) >
        1;
    final all = [
      for (final (:owner, :model) in local)
        // Another machine's — one of yours, or one shared with you — is listed as shared, under
        // its machine and the grid it serves on, as a model found on a grid is.
        ModelSearchEntry(
          id: _managedRowIds.putIfAbsent(
            _managedKey(owner, model),
            () => (identical(owner, manager)
                ? 'model:local:${model.id}'
                : 'model:machine:${_managedKey(owner, model)}'),
          ),
          name: model.name.isEmpty || twin(owner, model)
              ? model.displayName
              : model.shownName,
          source: 'Local',
          node: owner.machine?.machine.displayName,
          status: localStatus(model, controller: owner),
          local: model,
          own: true,
          elsewhere: !identical(owner, manager),
          controller: owner,
          gridModel: served[_managedKey(owner, model)],
          sharedBy: identical(owner, manager)
              ? null
              : servedOn(
                  owner.machine?.machine.displayName ?? '',
                  served[_managedKey(owner, model)]?.grid,
                ),
          searchAliases: [
            ?owner.machine?.machine.hostname,
            ?model.quantization,
          ],
        ),
      ...discovered.where((entry) => entry.own),
      ...discovered.where((entry) => !entry.own),
      ..._subscriptionEntries(),
      for (final api in manager.apis.connections) ...[
        ModelSearchEntry(
          id: 'model:api:${api.id}',
          name: api.name,
          source: 'API',
          status: api.host,
          api: api,
        ),
        // Straight after their API, in the API's order: the list keeps a section's rows as built.
        for (final model
            in manager.apis.models[api.id]?.models ?? const <ApiModel>[])
          ModelSearchEntry(
            id: apiModelRowId(api.id, model.id),
            name: model.id,
            source: 'API',
            status: api.name,
            api: api,
            apiModel: model,
          ),
      ],
    ];
    final order = {for (final (index, entry) in all.indexed) entry.id: index};
    all.sort((a, b) {
      final section = a.section.index.compareTo(b.section.index);
      if (section != 0) return section;
      final installed = a.localRank.compareTo(b.localRank);
      return installed != 0 ? installed : order[a.id]!.compareTo(order[b.id]!);
    });
    _entries = {for (final entry in all) entry.id: entry};
    _rows = [for (final entry in all) entry.destination];
  }

  String localStatus(LocalModel model, {ModelManagerController? controller}) {
    final owner = controller ?? manager;
    final operation = owner.operationFor(model);
    if (operation?.active == true) {
      final progress = operation!.progress;
      return '${operation.label}${progress == null ? '' : ' ${(progress * 100).floor()}%'}';
    }
    if (owner.pendingId == model.id) {
      return owner.pendingDownload
          ? 'Downloading'
          : owner.pendingStart
          ? 'Starting'
          : 'Stopping';
    }
    if (operation?.failed == true) return 'Failed · try again';
    return model.running
        ? 'Running'
        : model.downloaded
        ? 'Downloaded'
        : 'Not downloaded';
  }

  /// The inline status word for a list row: a short word with no progress
  /// percentage (the percentage lives in the pane/detail). Operation and pending
  /// states map to their bare label so the row never repeats the "42%".
  String localStatusWord(
    LocalModel model, {
    ModelManagerController? controller,
  }) {
    final owner = controller ?? manager;
    final operation = owner.operationFor(model);
    if (operation?.active == true) return operation!.label;
    if (owner.pendingId == model.id) {
      return owner.pendingDownload
          ? 'Downloading'
          : owner.pendingStart
          ? 'Starting'
          : 'Stopping';
    }
    if (operation?.failed == true) return 'Failed';
    return model.running
        ? 'Running'
        : model.downloaded
        ? 'Downloaded'
        : 'Not downloaded';
  }

  /// The downloads' heading: the machine they are for and its memory, `Get for this Mac · 64 GB`.
  /// Downloads for more than one machine are headed plainly; each row's preview names its machine.
  String get catalogHeading {
    final owners = {
      for (final entry in entries.values)
        if (entry.section == ModelSearchSection.catalog)
          entry.controller ?? manager,
    };
    if (owners.length != 1) return ModelSearchSection.catalog.label;
    final owner = owners.single;
    final machine = owner.machine;
    // (An NVIDIA machine's models run in its card: its VRAM, not the machine's RAM.)
    final memory = owner.headingMemory;
    return [
      'Get for ${machine == null || machine.isLocalMachine ? thisComputerName() : machine.machine.displayName}',
      if (memory != null)
        [
          gigabytesLabel(memory.bytes),
          if (memory.unit.isNotEmpty) memory.unit,
        ].join(' '),
    ].join(' · ');
  }

  @override
  void dispose() {
    _disposed = true;
    if (_visible) _followAccounts(false);
    manager.app.removeListener(_machinesChanged);
    for (final controller in _hosts.values) {
      controller.dispose();
    }
    manager.removeListener(_changed);
    manager.apis.removeListener(_apisChanged);
    subscriptions.removeListener(_changed);
    super.dispose();
  }
}

/// Bytes as a person reads a model's size: `2.7 GB` under ten, `27 GB` above.
String gigabytesLabel(double bytes) {
  final gb = bytes / (1024 * 1024 * 1024);
  return gb < 9.95 ? '${gb.toStringAsFixed(1)} GB' : '${gb.round()} GB';
}

/// This computer as its owner calls it: `this Mac` on a Mac, `this computer` on Linux.
String thisComputerName() => defaultTargetPlatform == TargetPlatform.macOS
    ? 'this Mac'
    : 'this computer';
