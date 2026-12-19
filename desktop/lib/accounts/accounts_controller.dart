import 'dart:async';
import 'dart:math';

import 'package:clock/clock.dart';
import 'package:flutter/foundation.dart';

import 'account_lines.dart';
import 'account_sign_in.dart';
import 'accounts_models.dart';

/// One of the person's own computers. [online]: it can be asked now.
typedef AccountsComputer = ({String id, String name, bool here, bool online});

/// Sends one request to a computer. A refusal is its answer's `error`; it never throws.
typedef AccountsAsk = Future<Map<String, dynamic>> Function(
  String machineId,
  String type,
  Map<String, dynamic> payload,
);

/// What the last reading of a computer came to. [unsupported]: its Harness has no accounts. [away]: it is off.
enum AccountsStatus { reading, read, failed, unsupported, away }

/// The Claude Code and Codex accounts of the person's computers: the Settings screen and the status bar read this one.
///
/// The computer an account is on holds the truth. Its newest answer is shown, a change is shown at once and taken back
/// when it is refused, and nothing is asked on a timer: a list is read when a screen asks, and, while somebody listens,
/// when a computer connects and, for this one, when the app is back in front. Between lists, the usage that is read for
/// the Models menu anyway counts too.
///
/// Every change answers the error to show, or null.
class AccountsController extends ChangeNotifier {
  AccountsController({
    required this._computers,
    required AccountsAsk ask,
    this._foreground,
    this._agentName,
  }) : _request = ask {
    _foreground?.addListener(_foregroundChanged);
  }

  final List<AccountsComputer> Function() _computers;
  final AccountsAsk _request;
  final ValueListenable<bool>? _foreground;

  /// What the window calls an agent, or null for one it doesn't list.
  final String? Function(String machineId, String agentId)? _agentName;

  /// Before each further try of an add whose service did not answer. It may be copying a large setup, for longer than
  /// the daemon waits for it, and the same request again answers that same account.
  static const _addWaits = [
    Duration(seconds: 1),
    Duration(seconds: 3),
    Duration(seconds: 5),
  ];

  /// How long a new agent waits to be told its account's folder.
  static const folderWait = Duration(seconds: 2);

  /// Back in front sooner than this after the last list, the app does not ask again.
  static const freshFor = Duration(minutes: 5);

  static const _unreachable = <String, dynamic>{'error': 'UNREACHABLE'};

  final _machines = <String, _Machine>{};

  /// Renames, drags and picks, until every computer has answered a question asked after them.
  final _changes = <_Change>[];

  /// The id of an add that has not answered an account yet, so that asking again goes on with the same folder.
  final _adding = <(String, AccountEngine), String>{};

  /// The folder added on a computer for an account of another one's, by that account's key. [asked]: it is in every list
  /// asked for later.
  final _addedFor =
      <(String, AccountEngine, String), ({String id, int asked})>{};

  /// Counts every question, so that of two answers the one asked for later is told.
  int _asked = 0;
  bool _disposed = false;

  /// The person's own linked computers, this one first. Never one that is shared with them.
  List<AccountsComputer> get computers => _computers();

  /// This computer, while it is one of the person's own.
  AccountsComputer? get thisComputer =>
      computers.where((each) => each.here).firstOrNull;

  /// This computer's engines with their accounts; empty until it has answered, and where it has none.
  List<EngineAccounts> get here => switch (thisComputer) {
    final computer? => of(computer.id),
    null => const [],
  };

  AccountsStatus statusOf(String machineId) =>
      _machines[machineId]?.status ??
      (_canAsk(machineId) ? AccountsStatus.reading : AccountsStatus.away);

  /// [machineId]'s engines with their accounts; empty until it has answered.
  List<EngineAccounts> of(String machineId) {
    final machine = _machines[machineId];
    if (machine == null) return const [];
    var engines = machine.engines;
    for (final change in _changes) {
      if (change.done && change.asked <= machine.asked) continue;
      engines = [
        for (final each in engines)
          each.engine == change.engine ? change.shownIn(each, machineId) : each,
      ];
    }
    return engines;
  }

  /// The account's newest reading, whichever computer took it. With no key it is only known to be itself.
  AccountUsage? usageOf(EngineAccount account) {
    final key = account.key;
    if (key == null) return account.usage;
    return AccountUsage.newest([
      for (final machine in _machines.values)
        for (final engine in machine.engines)
          if (engine.engine == account.engine)
            for (final each in engine.accounts)
              if (each.key == key) ?each.usage,
      for (final machine in _machines.values)
        ?machine.usage[(account.engine, key)],
    ]);
  }

  /// The account new agents of [engine] start on at [machineId], or null while that isn't known.
  EngineAccount? forNewAgents(String machineId, String engine) {
    for (final each in of(machineId)) {
      if (each.engine.name != engine) continue;
      return each.accounts
          .where((account) => account.id == each.newAgents)
          .firstOrNull;
    }
    return null;
  }

  /// The folder a new agent of [engine] starts in at [machineId]: that of the account in use there. Null for System
  /// default, which needs none, and where that computer doesn't say in [folderWait], or no longer has the folder.
  Future<String?> folderForNewAgents(String machineId, String engine) async {
    final wait = Completer<String?>();
    final timer = Timer(folderWait, () => wait.complete());
    unawaited(
      _folderForNewAgents(
        machineId,
        engine,
      ).then((folder) => wait.isCompleted ? null : wait.complete(folder)),
    );
    final folder = await wait.future;
    timer.cancel();
    return folder;
  }

  Future<String?> _folderForNewAgents(String machineId, String engine) async {
    if (!_canAsk(machineId)) return null;
    if (statusOf(machineId) == AccountsStatus.reading) await refresh(machineId);
    final account = forNewAgents(machineId, engine);
    if (account == null || account.isDefault) return null;
    final answer = await _ask(machineId, '${engine}_profiles_list', const {
      'observedPaths': <String>[],
    });
    final profiles = answer['profiles'];
    if (profiles is! List) return null;
    for (final profile in profiles.whereType<Map<Object?, Object?>>()) {
      if (profile['id'] != account.id) continue;
      final path = profile['path'];
      return path is String && profile['default'] != true ? path : null;
    }
    return null;
  }

  /// [report]: what [machineId] answered to a `usage_read`, which says whose each reading is.
  void usageRead(String machineId, Map<String, dynamic> report) {
    final machine = _machines[machineId];
    final providers = report['providers'];
    if (machine == null || providers is! List) return;
    var changed = false;
    for (final provider in providers.whereType<Map<Object?, Object?>>()) {
      final usage = AccountUsage.listFrom(provider['windows']);
      if (usage == null) continue;
      for (final engine in machine.engines) {
        final account = engine.accounts
            .where(
              (each) => each.key != null && each.key == provider['account'],
            )
            .firstOrNull;
        if (engine.engine.name != provider['provider'] || account == null) {
          continue;
        }
        machine.usage.update(
          (engine.engine, account.key!),
          (known) => AccountUsage.newest([known, usage])!,
          ifAbsent: () => usage,
        );
        changed = true;
      }
    }
    if (changed) _changed();
  }

  /// A turn ended on [machineId], and spent some of an account in use there.
  void turnEnded(String machineId) => _machines[machineId]?.spent = true;

  /// The accounts a turn may have spent on [machineId] since this was last asked. Not System default: a plain
  /// `usage_read` answers for it.
  List<EngineAccount> takeSpent(String machineId) {
    final machine = _machines[machineId];
    if (machine == null || !machine.spent) return const [];
    machine.spent = false;
    return [
      for (final engine in machine.engines)
        for (final account in engine.accounts)
          if (account.inUse && !account.isDefault && account.canUse) account,
    ];
  }

  /// Reads [machineId]'s list. [id]: that account's sign-in and usage afresh, not as last known.
  Future<void> refresh(String machineId, {String? id}) {
    if (!_canAsk(machineId)) return Future.value();
    final machine = _machines.putIfAbsent(machineId, _Machine.new);
    if (machine.status == AccountsStatus.unsupported) return Future.value();
    if (id == null) return machine.reading ??= _read(machineId, machine, null);
    return _read(machineId, machine, id);
  }

  Future<void> refreshAll() =>
      Future.wait([for (final computer in computers) refresh(computer.id)]);

  /// [name] null takes the person's name off.
  Future<String?> rename(
    String machineId,
    EngineAccount account,
    String? name,
  ) => _update(machineId, account.engine, {
    'action': 'rename',
    'id': account.id,
    'name': name,
  }, (asked) => _Rename(machineId, account, name, asked));

  /// [ids]: the added accounts in their new order, without System default.
  Future<String?> order(
    String machineId,
    AccountEngine engine,
    List<String> ids,
  ) => _update(machineId, engine, {
    'action': 'order',
    'ids': ids,
  }, (asked) => _Order(machineId, engine, ids, _keysOf(machineId), asked));

  /// New agents on [machineId] start on [account].
  Future<String?> use(String machineId, EngineAccount account) => _update(
    machineId,
    account.engine,
    {'action': 'use', 'id': account.id},
    (asked) => _Use(machineId, account, asked),
  );

  /// The person has read that an added account is System default's too.
  Future<String?> dismiss(String machineId, AccountEngine engine) =>
      _update(machineId, engine, {'action': 'dismiss'});

  /// Adds the account in [path], or with none a new one in a folder Harness makes, not signed in yet. Asked twice before
  /// it has answered, or again after an error, a new one is still one account.
  ///
  /// [forKey]: for that account, which is signed in on other computers only. Asked again while nobody has signed in to the
  /// folder made for it, it is that one.
  Future<({String? id, String? error})> add(
    String machineId,
    AccountEngine engine, {
    String? path,
    String? forKey,
  }) async {
    if (forKey != null) {
      final made = _addedFor[(machineId, engine, forKey)];
      if (made != null && _isUnused(machineId, made)) {
        return (id: made.id, error: null);
      }
    }
    final payload = {
      'engine': engine.name,
      if (path != null)
        'path': path
      else
        'creationId': _adding[(machineId, engine)] ??= _newId(),
    };
    for (var tries = 0; ; tries++) {
      final answer = await _ask(machineId, 'accounts_add', payload);
      if (answer['error'] == 'SERVICE_UNAVAILABLE' &&
          tries < _addWaits.length) {
        await Future<void>.delayed(_addWaits[tries]);
        continue;
      }
      final account = answer['account'];
      final id = account is Map ? account['id'] : null;
      if (id is! String) {
        return (id: null, error: addError(answer, engine, _nameOf(machineId)));
      }
      if (path == null) _adding.remove((machineId, engine));
      if (forKey != null) {
        _addedFor[(machineId, engine, forKey)] = (id: id, asked: ++_asked);
      }
      _readAfresh(machineId);
      return (id: id, error: null);
    }
  }

  /// Whether nobody has signed in to the folder [made], which is there still.
  bool _isUnused(String machineId, ({String id, int asked}) made) {
    final machine = _machines[machineId];
    final account = machine?.engines
        .expand((engine) => engine.accounts)
        .where((account) => account.id == made.id)
        .firstOrNull;
    return account == null
        ? machine == null || machine.asked < made.asked
        : account.key == null;
  }

  /// Signs the account [id] of [machineId] in, once started. Whoever it is given to disposes it.
  AccountSignIn signIn(String machineId, AccountEngine engine, String id) =>
      AccountSignIn(
        engine: engine.name,
        accountId: id,
        here: computers.any((each) => each.id == machineId && each.here),
        ask: (payload) async {
          final answer = await _ask(machineId, 'engine_sign_in', payload);
          return answer['error'] == 'UNREACHABLE'
              ? const {'error': 'UNAVAILABLE'}
              : answer;
        },
      );

  /// Takes [account] out of Harness, signed out first when Harness made its folder.
  Future<String?> remove(String machineId, EngineAccount account) async {
    final machine = _machines[machineId];
    final answer = await _ask(machineId, 'accounts_remove', {'id': account.id});
    // One that is gone already is what was asked for.
    if (answer['ok'] != true && answer['error'] != 'NOT_FOUND') {
      return removeError(
        answer,
        account,
        _nameOf(machineId),
        (id) => _agentName?.call(machineId, id),
      );
    }
    if (machine != null && identical(machine, _machines[machineId])) {
      machine
        // A list asked for until now may have it still.
        ..asked = ++_asked
        ..engines = [
          for (final engine in machine.engines)
            engine.copyWith(
              accounts: [
                for (final each in engine.accounts)
                  if (each.id != account.id) each,
              ],
            ),
        ];
      _changed();
      _readAfresh(machineId);
    }
    return null;
  }

  /// [machineId] connected: it may run another Harness now, and its accounts may have changed.
  void machineConnected(String machineId) {
    final machine = _machines[machineId];
    if (machine?.status == AccountsStatus.unsupported) {
      machine!.status = AccountsStatus.reading;
    }
    machine?.reading = null;
    if (hasListeners) unawaited(refresh(machineId));
  }

  /// [machineId] went off or was removed. An answer of its that is still on its way says nothing.
  void machineGone(String machineId) {
    if (_machines.remove(machineId) != null) _changed();
  }

  /// The person signed out: nothing of their accounts stays.
  void reset() {
    _machines.clear();
    _changes.clear();
    _adding.clear();
    _addedFor.clear();
    _changed();
  }

  @override
  void dispose() {
    _disposed = true;
    _foreground?.removeListener(_foregroundChanged);
    super.dispose();
  }

  void _foregroundChanged() {
    if (!_foreground!.value || !hasListeners) return;
    for (final computer in computers.where((each) => each.here)) {
      final readAt = _machines[computer.id]?.readAt;
      if (readAt == null || clock.now().difference(readAt) >= freshFor) {
        unawaited(refresh(computer.id));
      }
    }
  }

  void _changed() {
    if (!_disposed) notifyListeners();
  }

  bool _canAsk(String machineId) =>
      computers.any((each) => each.id == machineId && each.online);

  Future<Map<String, dynamic>> _ask(
    String machineId,
    String type,
    Map<String, dynamic> payload,
  ) async => _disposed || !_canAsk(machineId)
      ? _unreachable
      : await _request(machineId, type, payload);

  Future<void> _read(String machineId, _Machine machine, String? id) {
    final asked = ++_asked;
    late final Future<void> reading;
    reading = () async {
      final answer = await _ask(machineId, 'accounts_list', {'refresh': ?id});
      if (identical(machine.reading, reading)) machine.reading = null;
      _take(machineId, machine, asked, answer);
    }();
    return reading;
  }

  /// [machineId]'s list, not the one that may be on its way from before a change.
  void _readAfresh(String machineId) {
    _machines[machineId]?.reading = null;
    unawaited(refresh(machineId));
  }

  /// Shows [answer], unless one asked for later is shown already or the computer has gone since.
  void _take(
    String machineId,
    _Machine machine,
    int asked,
    Map<String, dynamic> answer,
  ) {
    if (!identical(_machines[machineId], machine) || asked < machine.asked) {
      return;
    }
    final engines = EngineAccounts.listFrom(answer);
    if (engines != null) {
      machine
        ..status = AccountsStatus.read
        ..readAt = clock.now()
        ..engines = engines
        ..asked = asked;
    } else if (answer['error'] == 'UNSUPPORTED') {
      machine
        ..status = AccountsStatus.unsupported
        ..engines = const []
        ..asked = asked;
    } else {
      machine.status = AccountsStatus.failed;
    }
    _changes.removeWhere(
      (change) =>
          change.done &&
          _machines.values.every((each) => each.asked >= change.asked),
    );
    _changed();
  }

  Future<String?> _update(
    String machineId,
    AccountEngine engine,
    Map<String, dynamic> payload, [
    _Change Function(int asked)? shown,
  ]) async {
    if (!_canAsk(machineId)) {
      return updateError(_unreachable, _nameOf(machineId));
    }
    final asked = ++_asked;
    final machine = _machines.putIfAbsent(machineId, _Machine.new);
    final change = shown?.call(asked);
    if (change != null) {
      // A later one of the same says it all.
      _changes
        ..removeWhere((each) => each.done && each.target == change.target)
        ..add(change);
      _changed();
    }
    final answer = await _ask(machineId, 'accounts_update', {
      'engine': engine.name,
      ...payload,
    });
    // Off or signed out meanwhile: whether it was done is not known, and what is shown is read again.
    final gone = !identical(_machines[machineId], machine);
    if (gone || answer['error'] != null) {
      _changes.remove(change);
      _changed();
      if (answer['error'] == 'NOT_FOUND') _readAfresh(machineId);
      return updateError(gone ? _unreachable : answer, _nameOf(machineId));
    }
    change?.done = true;
    _take(machineId, machine, asked, answer);
    return null;
  }

  String _nameOf(String machineId) =>
      computers.where((each) => each.id == machineId).firstOrNull?.name ??
      'That computer';

  /// Whose each of [machineId]'s accounts is.
  Map<String, String> _keysOf(String machineId) => {
    for (final engine in _machines[machineId]?.engines ?? const [])
      for (final account in engine.accounts) account.id: ?account.key,
  };

  static String _newId() {
    final random = Random.secure();
    return [
      for (var i = 0; i < 16; i++)
        random.nextInt(256).toRadixString(16).padLeft(2, '0'),
    ].join();
  }
}

class _Machine {
  List<EngineAccounts> engines = const [];
  AccountsStatus status = AccountsStatus.reading;

  /// When the list shown was asked for.
  int asked = 0;

  /// When it last told its list.
  DateTime? readAt;

  /// The plain reading on its way.
  Future<void>? reading;

  /// What it has read of an account, by whose it is, outside its lists.
  final usage = <(AccountEngine, String), AccountUsage>{};

  /// A turn has ended there since its accounts in use were last read.
  bool spent = false;
}

/// A rename, a drag or a pick, shown on every computer that has the account until that computer has said it itself.
sealed class _Change {
  _Change(this.machineId, this.engine, this.asked);

  final String machineId;
  final AccountEngine engine;
  final int asked;

  /// Its computer took it.
  bool done = false;

  Object get target;
  EngineAccounts shownIn(EngineAccounts engine, String machineId);
}

class _Rename extends _Change {
  _Rename(String machineId, this.account, this.name, int asked)
    : super(machineId, account.engine, asked);

  final EngineAccount account;
  final String? name;

  @override
  Object get target => (machineId, account.id);

  @override
  EngineAccounts shownIn(EngineAccounts engine, String machineId) {
    bool isIt(String? key) => key != null && key == account.key;
    return engine.copyWith(
      accounts: [
        for (final each in engine.accounts)
          isIt(each.key) || machineId == this.machineId && each.id == account.id
              ? each.named(name)
              : each,
      ],
      notHere: [
        for (final each in engine.notHere)
          isIt(each.key) ? each.named(name) : each,
      ],
    );
  }
}

class _Use extends _Change {
  _Use(String machineId, this.account, int asked)
    : super(machineId, account.engine, asked);

  final EngineAccount account;

  @override
  Object get target => (machineId, engine, 'use');

  @override
  EngineAccounts shownIn(EngineAccounts engine, String machineId) {
    if (machineId != this.machineId ||
        !engine.accounts.any((each) => each.id == account.id)) {
      return engine;
    }
    return engine.copyWith(
      newAgents: account.id,
      accounts: [
        for (final each in engine.accounts) each.used(each.id == account.id),
      ],
    );
  }
}

class _Order extends _Change {
  _Order(
    super.machineId,
    super.engine,
    List<String> ids,
    Map<String, String> keys,
    super.asked,
  ) : _byId = {for (final (i, id) in ids.indexed) id: i},
      _byKey = {
        for (final (i, id) in ids.indexed.toList().reversed) ?keys[id]: i,
      };

  final Map<String, int> _byId, _byKey;

  @override
  Object get target => (machineId, engine);

  /// The accounts it names change places among themselves; any other keeps its own.
  @override
  EngineAccounts shownIn(EngineAccounts engine, String machineId) {
    int? place(EngineAccount account) => account.isDefault
        ? null
        : machineId == this.machineId
        ? _byId[account.id]
        : _byKey[account.key];
    final named = [
      for (final each in engine.accounts)
        if (place(each) != null) each,
    ]..sort((a, b) => place(a)!.compareTo(place(b)!));
    final next = named.iterator;
    return engine.copyWith(
      accounts: [
        for (final each in engine.accounts)
          place(each) == null ? each : (next..moveNext()).current,
      ],
    );
  }
}
