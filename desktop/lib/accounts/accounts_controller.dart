import 'dart:async';
import 'dart:math';

import 'package:clock/clock.dart';
import 'package:flutter/foundation.dart';

import '../usage/models_menu_controller.dart' show ModelsMenuController;
import '../usage/usage_window.dart' show kUsageMaxAge;
import '../state/machine_reach.dart' show computerOfflineLine;
import 'account_lines.dart';
import 'account_sign_in.dart';
import 'accounts_models.dart';

/// One of the person's own computers. [online]: it can be asked now.
typedef AccountsComputer = ({String id, String name, bool here, bool online});

/// An account of another computer's that the person asked to sign in to on [computer].
typedef SignInAsked = ({
  AccountsComputer computer,
  AccountEngine engine,
  AccountElsewhere account,
});

/// The sign-in to begin, or null while the lists that were read don't have its account.
typedef SignInFinder = SignInAsked? Function();

/// Sends one request to a computer. A refusal is its answer's `error`; it never throws.
typedef AccountsAsk = Future<Map<String, dynamic>> Function(
  String machineId,
  String type,
  Map<String, dynamic> payload,
);

/// What came of a switch that was asked for. [refused]: why it isn't made, for `switchWhyLine`. Neither: it goes on, or
/// its answer never came, and the agent's next frame says which.
typedef SwitchAnswer = ({AgentAccountState? refused, String? error});

/// An agent that holds an account its removal was refused for (#5895): what the refusal [said] of it (account_lines.dart
/// `heldLine` says it), and whether a Switch can take it to System default, which can't take one while it is signed out.
typedef HeldAgent = ({
  String agentId,
  Map<String, dynamic> said,
  bool switches,
});

/// What came of a Switch in Remove: [error], or what holds the agent still, [said] as a refusal's entry; neither: it went
/// on, and its row says the rest.
typedef HeldSwitch = ({String? error, Map<String, dynamic>? said});

/// One of the person's accounts as all their own linked computers have it, once (#6324).
class JoinedAccount {
  const JoinedAccount({
    required this.account,
    required this.name,
    required this.usage,
    this.inUse = false,
    this.on = const [],
    this.onElsewhere = false,
    this.here = false,
  });

  /// The row it reads as: this computer's where it is one of its accounts, but that of another computer it is signed in
  /// on where it is signed out here; else that of the first computer it is signed in on.
  final EngineAccount account;

  /// As Settings ▸ Accounts names it on this computer: never an email.
  final String name;

  /// Its newest reading ([AccountsController.usageOf]).
  final AccountUsage? usage;

  /// New agents start on it here.
  final bool inUse;

  /// The names of the computers it is signed in on, in the order of [AccountsController.computers].
  final List<String> on;

  /// It is signed in on a computer other than this one.
  final bool onElsewhere;

  /// It is one of this computer's accounts.
  final bool here;
}

/// One engine's accounts on the person's own computers: the one new agents use here first, then this computer's others
/// as in Settings ▸ Accounts, then those only on other computers, by the computers' order. Each entry is one person's
/// accounts by their email, one figure; most are one account.
typedef JoinedEngine = ({
  AccountEngine engine,
  List<List<JoinedAccount>> accounts,
});

/// One computer's engines, for [joinAccounts].
typedef ComputerLists = ({
  AccountsComputer computer,
  List<EngineAccounts> engines,
});

/// The accounts of [lists], one computer's each, the same account once: by its key, then by its email, case folded,
/// within one engine. This computer's are those the footer has always shown: its accounts while new agents start on one
/// of them and somebody is signed in to one, the same one in a second folder once. Another computer's count once
/// somebody has signed in to them there. One with no key is only itself.
List<JoinedEngine> joinAccounts(
  List<ComputerLists> lists, {
  required AccountUsage? Function(EngineAccount account) usageOf,
}) {
  final engines = {
    for (final list in lists)
      for (final each in list.engines) each.engine,
  };
  return [
    for (final engine in engines)
      if (_join(engine, lists, usageOf) case final accounts
          when accounts.isNotEmpty)
        (engine: engine, accounts: accounts),
  ];
}

/// The states in which this computer can't tell what an account has used: another computer it is signed in on can.
const _unreadHere = {
  AccountState.signedOut,
  AccountState.missing,
  AccountState.unknown,
};

List<List<JoinedAccount>> _join(
  AccountEngine engine,
  List<ComputerLists> lists,
  AccountUsage? Function(EngineAccount account) usageOf,
) {
  final rows = [
    for (final list in lists)
      if (list.engines.where((each) => each.engine == engine).firstOrNull
          case final accounts?)
        (computer: list.computer, accounts: accounts),
  ];
  final here = rows.where((each) => each.computer.here).firstOrNull?.accounts;
  final inUse = here?.accounts.where((each) => each.inUse).firstOrNull;
  final shown = [
    if (here != null &&
        inUse != null &&
        (inUse.state == AccountState.missing ||
            here.accounts.any((each) => each.hasLogin))) ...[
      inUse,
      for (final each in here.accounts)
        if (each.sameAs == null && each.id != inUse.id) each,
    ],
  ];
  final keys = {for (final each in shown) ?each.key};
  final elsewhere = [
    for (final (:computer, :accounts) in rows)
      if (!computer.here)
        for (final each in accounts.accounts)
          if (each.key case final key? when each.hasLogin && keys.add(key))
            each,
  ];

  JoinedAccount joined(EngineAccount account, {required bool isHere}) {
    final key = account.key;
    final same = [
      for (final (:computer, :accounts) in rows)
        for (final each in accounts.accounts)
          if (key == null ? identical(each, account) : each.key == key)
            (computer: computer, account: each),
    ];
    List<String> names(bool Function(AccountsComputer, EngineAccount) where) =>
        {
          for (final (:computer, :account) in same)
            if (where(computer, account)) computer.id: computer.name,
        }.values.toList();
    final notHere = here?.notHere.where((each) => each.key == key).firstOrNull;
    final added = same
        .where((each) => !each.account.isDefault)
        .firstOrNull
        ?.account;
    // Signed out here, its folder gone here or its sign-in not checked, but in on another of the person's computers: its
    // figure is from there. Not the one new agents use here, which they can't run on while it is so here, whatever it has
    // used elsewhere.
    final there =
        isHere && !account.inUse && _unreadHere.contains(account.state)
        ? same
              .where(
                (each) =>
                    !each.computer.here &&
                    each.account.state == AccountState.signedIn,
              )
              .firstOrNull
              ?.account
        : null;
    return JoinedAccount(
      account: there ?? account,
      name: isHere
          ? accountName(account)
          : notHere != null
          ? elsewhereName(notHere)
          : accountName(added ?? account),
      usage: usageOf(account),
      inUse: isHere && account.inUse,
      on: names((_, each) => each.hasLogin),
      onElsewhere: same.any(
        (each) => !each.computer.here && each.account.hasLogin,
      ),
      here: isHere,
    );
  }

  final groups = <List<JoinedAccount>>[];
  final byEmail = <String, List<JoinedAccount>>{};
  for (final each in [
    for (final account in shown) joined(account, isHere: true),
    for (final account in elsewhere) joined(account, isHere: false),
  ]) {
    final email = each.account.key == null
        ? null
        : each.account.email?.toLowerCase();
    final group = email == null ? null : byEmail[email];
    if (group != null) {
      group.add(each);
      continue;
    }
    final alone = [each];
    groups.add(alone);
    if (email != null) byEmail[email] = alone;
  }
  return groups;
}

/// What the last reading of a computer came to. [unsupported]: its Harness has no accounts. [away]: it is off.
enum AccountsStatus { reading, read, failed, unsupported, away }

/// The Claude Code and Codex accounts of the person's computers: the Settings screen and the status bar read this one.
///
/// The computer an account is on holds the truth. Its newest answer is shown, a change is shown at once and taken back
/// when it is refused, and nothing is asked on a timer but a list that failed: one is read when a screen asks, and, while
/// somebody listens, when a computer connects, at most once in [connectEvery] and in sight alone, and, for this one, when
/// the app is back in front. Between lists, the usage that is read for the Models menu anyway counts too.
///
/// Every change answers the error to show, or null.
class AccountsController extends ChangeNotifier {
  AccountsController({
    required this._computers,
    required AccountsAsk ask,
    this._foreground,
    this._inSight,
    this._agentName,
    this._agentWorking,
  }) : _request = ask {
    _foreground?.addListener(_foregroundChanged);
    _inSight?.addListener(_inSightChanged);
  }

  final List<AccountsComputer> Function() _computers;
  final AccountsAsk _request;
  final ValueListenable<bool>? _foreground;

  /// Whether the window can be seen. Null: always.
  final ValueListenable<bool>? _inSight;

  /// What the window calls an agent, or null for one it doesn't list.
  final String? Function(String machineId, String agentId)? _agentName;
  final bool Function(String machineId, String agentId)? _agentWorking;

  /// Before each further try of a request whose service did not answer: a list, an add, or where a new agent starts. It
  /// may have connected a moment after this app, or be copying a large setup for an add, for longer than the daemon waits
  /// for it: the same request again answers that same account.
  static const _waits = [
    Duration(seconds: 1),
    Duration(seconds: 3),
    Duration(seconds: 5),
  ];

  /// How long a new agent waits to be told its account's folder.
  static const startWait = Duration(seconds: 10);

  /// Back in front sooner than this after the last list, the app does not ask again.
  static const freshFor = Duration(minutes: 5);

  /// A computer whose line comes and goes, or whose list fails, has its list read for it no more often than this,
  /// counted from the ask, answered or not: each plain list has its daemon look at every engine's sign-in.
  static const connectEvery = Duration(minutes: 1);

  /// How long a computer may say what it did before a change made on another: they tell each other, and a list asks the
  /// others again once this has passed (cli/src/services/accounts.ts `ASKED_MS`).
  static const heardWithin = Duration(minutes: 1);

  static const _unreachable = <String, dynamic>{'error': 'UNREACHABLE'};

  final _machines = <String, _Machine>{};

  /// The agents that held an account as its removal was refused, by computer and account.
  final _held = <({String machine, String account}), List<HeldAgent>>{};

  /// What the last removal of an account left in its folder, by computer and engine.
  final _stays = <({String machine, AccountEngine engine}), String>{};

  /// What each computer's connecting had read, and has still to.
  final _connects = <String, _Connect>{};

  /// Renames, drags and picks, until every computer has said them itself.
  final _changes = <_Change>[];

  @visibleForTesting
  int get changesWaiting => _changes.length;

  /// The id of an add that has not answered an account yet, so that asking again goes on with the same folder.
  final _adding = <(String, AccountEngine), String>{};

  /// The sign-ins that are not over, also those that a person left finishing, each with its computer.
  final _signIns = <AccountSignIn, String>{};

  /// The agents whose frames say something of their account.
  final _agents = <_AgentId, _AgentAccount>{};

  /// The switch each agent was last asked for, until it is answered: the same one asked for again is that one.
  final _switching = <_AgentId, _Switch>{};

  /// The reading of each computer's choices.
  final _readingChoices = <String, Object>{};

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
    return machine == null ? const [] : _shown(machineId, machine);
  }

  /// [machine]'s engines, with the changes it has still to say itself.
  List<EngineAccounts> _shown(String machineId, _Machine machine) {
    var engines = machine.engines;
    for (final change in _changes) {
      if (change.isSaidBy(machineId, machine.asked)) continue;
      engines = [
        for (final each in engines)
          each.engine == change.engine ? change.shownIn(each, machineId) : each,
      ];
    }
    return engines;
  }

  /// Whether [machineId] switches its agents of [engine] to another account ([EngineAccounts.switchesAgents]). Before
  /// its list is read, Claude Code's yes and Codex's no.
  bool switchesAgents(String machineId, AccountEngine engine) =>
      of(machineId)
          .where((each) => each.engine == engine)
          .firstOrNull
          ?.switchesAgents ??
      engine == AccountEngine.claude;

  /// The account's newest reading, whichever of the person's own computers took it: one that is off counts with what it
  /// had read, until that resets ([AccountUsage.shown]). With no key it is only known to be itself.
  AccountUsage? usageOf(EngineAccount account) {
    final key = account.key;
    if (key == null) return account.usage;
    final known = [for (final (_, machine) in _known) machine];
    return AccountUsage.newest([
      for (final machine in known)
        for (final engine in machine.engines)
          if (engine.engine == account.engine)
            for (final each in engine.accounts)
              if (each.key == key) ?each.usage,
      for (final machine in known) ?machine.usage[(account.engine, key)],
    ]);
  }

  /// Each of the person's own linked computers with its last list: as it answered, or, off, as it was when it went.
  Iterable<(AccountsComputer, _Machine)> get _known sync* {
    for (final computer in computers) {
      final machine = _machines[computer.id] ?? _connects[computer.id]?.last;
      if (machine != null) yield (computer, machine);
    }
  }

  List<JoinedEngine>? _everywhere;
  List<AccountsComputer>? _everywhereOf;

  /// The accounts of all the person's own linked computers, each once, per engine ([joinAccounts]); null while none of
  /// them has told its accounts. Made from the lists already held, and kept until one of them, or the computers, change:
  /// it holds each account's readings as read, and whoever shows one says what is left of it as of their own now.
  List<JoinedEngine>? get everywhere {
    final computers = this.computers;
    if (listEquals(_everywhereOf, computers)) return _everywhere;
    final lists = [
      for (final (computer, machine) in _known)
        (computer: computer, engines: _shown(computer.id, machine)),
    ];
    _everywhereOf = computers;
    return _everywhere = lists.every((each) => each.engines.isEmpty)
        ? null
        : joinAccounts(lists, usageOf: usageOf);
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

  /// Where a new agent of [engine] starts at [machineId]: in the folder of the account in use there, or in none for
  /// System default. [held]: it doesn't, and why. Asked at each start, as another may have been picked since, and never
  /// System default in place of an account that can't be told. Someone else's computer isn't asked.
  Future<({String? folder, String? held})> startOfNewAgent(
    String machineId,
    String engine,
  ) async {
    if (!computers.any((each) => each.id == machineId)) {
      return (folder: null, held: null);
    }
    final since = clock.stopwatch()..start();
    for (final wait in [..._waits, null]) {
      var asked = 0;
      // Also while it reconnects, as the start itself is: the question waits for the line.
      Future<Map<String, dynamic>> ask() {
        asked = ++_asked;
        return _request(machineId, 'accounts_list', const {
          'newAgents': true,
        }).timeout(startWait - since.elapsed, onTimeout: () => _unreachable);
      }

      var answer = await ask();
      // Also what a current Harness says when its line changed under the question.
      if (answer['error'] == 'E2EE_REQUIRED') answer = await ask();
      final start = _startIn(answer, machineId, engine, asked);
      if (start != null) return start;
      if (_disposed || wait == null || since.elapsed + wait >= startWait) break;
      await Future<void>.delayed(wait);
    }
    return (folder: null, held: startUnreadLine(_nameOf(machineId)));
  }

  /// What [answer] says of a new agent of [engine], or null when it doesn't say.
  ({String? folder, String? held})? _startIn(
    Map<String, dynamic> answer,
    String machineId,
    String engine,
    int asked,
  ) {
    // A Harness from before accounts, where nobody can have picked one. `E2EE_REQUIRED`: the one on this computer is too,
    // and sent the question on as it came.
    if (answer['error'] case 'UNSUPPORTED' || 'E2EE_REQUIRED') {
      return (folder: null, held: null);
    }
    final engines = answer['engines'];
    if (engines is! List) return null;
    final said = engines
        .whereType<Map<Object?, Object?>>()
        .where((each) => each['engine'] == engine)
        .firstOrNull;
    final id = said?['newAgents'];
    if (said == null || id is! String) return null;
    if (said['missing'] == true) {
      _takeGone(machineId, engine, id, asked);
      final name = said['name'], number = said['number'];
      return (
        folder: null,
        held: startGoneLine(
          name is String ? name : null,
          number is int ? number : null,
        ),
      );
    }
    if (!said.containsKey('newAgentsHome')) return null;
    final home = said['newAgentsHome'];
    return home is String? ? (folder: home, held: null) : null;
  }

  /// [machineId] said that new agents of [engine] start on [id], whose folder is gone. Shown at once, as its list waits for
  /// the engines; what is shown of the others may be from before too.
  void _takeGone(String machineId, String engine, String id, int asked) {
    final machine = _machines[machineId];
    if (machine == null) return;
    if (asked > machine.asked) {
      machine
        // A list asked for before may have it still.
        ..asked = asked
        ..engines = [
          for (final each in machine.engines)
            each.engine.name == engine ? each.startingOnGone(id) : each,
        ];
      _changed();
    }
    unawaited(_readAfresh(machineId));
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

  /// The accounts in use on [machineId] to read beside its plain `usage_read`, which answers for System default alone:
  /// once a turn may have spent of them, and before what was read of them is an old figure.
  List<EngineAccount> takeSpent(String machineId) {
    final machine = _machines[machineId];
    if (machine == null || !(machine.spent || _isDue(machine))) return const [];
    machine
      ..spent = false
      ..usageAt = clock.now();
    return [
      for (final engine in machine.engines)
        for (final account in engine.accounts)
          if (account.inUse && !account.isDefault && account.canUse) account,
    ];
  }

  /// Whether the timer's next read would come too late.
  static bool _isDue(_Machine machine) {
    final at = machine.usageAt;
    return at != null &&
        clock.now().difference(at) >=
            kUsageMaxAge - ModelsMenuController.safetyNet;
  }

  /// Reads [machineId]'s list. [id]: that account's sign-in and usage afresh, not as last known.
  Future<void> refresh(String machineId, {String? id}) {
    if (!_canAsk(machineId)) return Future.value();
    final machine = _machineAt(machineId);
    if (machine.status == AccountsStatus.unsupported) return Future.value();
    if (id == null) return machine.reading ??= _read(machineId, machine, null);
    return _read(machineId, machine, id);
  }

  /// [machineId]'s entry, made now where there is none: as it was when it went, while it has one, so that its accounts
  /// stay shown while its list is read again.
  _Machine _machineAt(String machineId) => _machines.putIfAbsent(machineId, () {
    final connect = _connects[machineId];
    final last = connect?.last;
    connect?.last = null;
    return last == null ? _Machine() : _Machine.back(last);
  });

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

  /// [paused]: keeps [account] out of every "next account" on all the person's computers, or lets it back in.
  Future<String?> pause(String machineId, EngineAccount account, bool paused) =>
      _update(
        machineId,
        account.engine,
        {'action': 'pause', 'id': account.id, 'paused': paused},
        (asked) => _Pause(machineId, account, paused, asked),
        pauseError,
      );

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

  /// The agents running on [machineId] on other accounts move to [account] (#5820): one after another, each once its
  /// turn ended, or with [now], pressed where [nowLine] stands, at once, and everything they run stops (#6398). The move's
  /// id makes one that is sent twice one move.
  Future<String?> move(
    String machineId,
    EngineAccount account, {
    bool now = false,
  }) => _update(machineId, account.engine, {
    'action': 'move',
    'id': account.id,
    'moveId': _newId(),
    if (now) ...{'now': true, 'stopsWork': true},
  });

  /// What [machineId] calls its agent [agentId], or null when it has none of that id.
  String? agentNameOf(String machineId, String agentId) =>
      _agentName?.call(machineId, agentId);

  /// How many of [agentIds] work on [machineId] now, as its windows are told.
  int workingOf(String machineId, List<String> agentIds) => agentIds
      .where((id) => _agentWorking?.call(machineId, id) ?? false)
      .length;

  /// Move all on [machineId] stops: the agents not asked for yet stay where they are.
  Future<String?> stopMoving(String machineId, AccountEngine engine) =>
      _update(machineId, engine, {'action': 'stop'});

  /// The person has read that an added account is System default's too.
  Future<String?> dismiss(String machineId, AccountEngine engine) =>
      _update(machineId, engine, {'action': 'dismiss'});

  /// Adds a new account in a folder Harness makes, not signed in yet. Asked twice before it has answered, or again after
  /// an error, it is still one account. Its computer lists it once somebody has signed in there, and takes its folder
  /// away when nobody does.
  Future<({String? id, String? error})> add(
    String machineId,
    AccountEngine engine,
  ) async {
    final payload = {
      'engine': engine.name,
      'creationId': _adding[(machineId, engine)] ??= _newId(),
    };
    for (var tries = 0; ; tries++) {
      final answer = await _ask(machineId, 'accounts_add', payload);
      if (answer['error'] == 'SERVICE_UNAVAILABLE' && tries < _waits.length) {
        await Future<void>.delayed(_waits[tries]);
        continue;
      }
      final account = answer['account'];
      final id = account is Map ? account['id'] : null;
      if (id is! String) {
        _readIfUnsure(machineId, answer);
        return (id: null, error: addError(answer, engine, _nameOf(machineId)));
      }
      _adding.remove((machineId, engine));
      unawaited(_readAfresh(machineId));
      return (id: id, error: null);
    }
  }

  /// Signs the account [id] of [machineId] in, once started. Whoever it is given to disposes it, and once it is over the
  /// account is read, however it ended: Codex has signed the folder out even for one that was cancelled.
  AccountSignIn signIn(String machineId, AccountEngine engine, String id) {
    late final AccountSignIn signIn;
    signIn = AccountSignIn(
      engine: engine.name,
      accountId: id,
      here: computers.any((each) => each.id == machineId && each.here),
      ask: (payload) async {
        final answer = await _ask(machineId, 'engine_sign_in', payload);
        return answer['error'] == 'UNREACHABLE'
            ? const {'error': 'UNAVAILABLE'}
            : answer;
      },
      onOver: () {
        if (_signIns.remove(signIn) != null) {
          unawaited(refresh(machineId, id: id));
        }
      },
    );
    _signIns[signIn] = machineId;
    return signIn;
  }

  /// Ends the sign-ins left finishing on [machineId], or on every computer.
  void _letSignInsGo([String? machineId]) {
    final gone = [
      for (final MapEntry(key: signIn, value: on) in _signIns.entries)
        if (machineId == null || on == machineId && signIn.isLeft) signIn,
    ];
    for (final signIn in gone) {
      _signIns.remove(signIn);
      signIn.letGo();
    }
  }

  /// Takes [account] out of Harness, signed out first when Harness made its folder. New agents start on System default
  /// when it was theirs.
  Future<String?> remove(String machineId, EngineAccount account) async {
    final key = (machine: machineId, account: account.id);
    final left = (machine: machineId, engine: account.engine);
    final hadHeld = _held.remove(key) != null;
    if (_stays.remove(left) != null || hadHeld) _changed();
    final answer = await _ask(machineId, 'accounts_remove', {'id': account.id});
    // One that is gone already is what was asked for.
    if (answer['ok'] != true && answer['error'] != 'NOT_FOUND') {
      _readIfUnsure(machineId, answer);
      if (answer['error'] == 'AGENT_STAYS' && answer['agents'] is List) {
        _held[key] = [
          for (final each in answer['agents'] as List)
            if (each is Map && each['agentId'] is String)
              (
                agentId: each['agentId'] as String,
                said: Map<String, dynamic>.from(each),
                switches: each['why'] != 'signed_out',
              ),
        ];
        _changed();
      }
      return removeError(answer, account, _nameOf(machineId));
    }
    // Stopped agents never hold it: those whose conversation couldn't go stay in its folder (#5895).
    final stays = answer['stays'];
    if (stays is List && stays.isNotEmpty) {
      _stays[left] = staysLine(stays.length, account);
    }
    final machine = _machines[machineId];
    if (machine != null) {
      machine
        // A list asked for until now may have it still.
        ..asked = ++_asked
        ..engines = [
          for (final engine in machine.engines) engine.without(account.id),
        ];
      _changed();
      unawaited(_readAfresh(machineId));
    }
    return null;
  }

  /// [agentId]'s frame came, with [state] of its account. Each one counts, also one that says the same again: it is later
  /// than an answer that never came.
  void agentRead(
    String machineId,
    String agentId,
    AccountEngine engine,
    AgentAccountState state,
  ) {
    final id = (machine: machineId, agent: agentId), known = _agents[id];
    if (known?.said == state) {
      if (!known!.held) return;
      known.held = false;
      return _changed();
    }
    _agents[id] = known != null && known.said.stop == state.stop
        ? known.then(state)
        : _AgentAccount(engine, state);
    _switching[id]?.isOpen = false;
    _changed();
    unawaited(_readLeft(machineId));
    if ([
      state.from,
      state.to,
    ].nonNulls.any((each) => _accountOf(machineId, engine, each) == null)) {
      unawaited(refresh(machineId));
    }
    unawaited(_readChoices(machineId));
  }

  /// Its frames say nothing of its account, or it is no more.
  void agentGone(String machineId, String agentId) {
    final id = (machine: machineId, agent: agentId);
    if (_agents.remove(id) == null) return;
    _switching[id]?.isOpen = false;
    _changed();
    unawaited(_readLeft(machineId));
  }

  /// How many Settings ▸ Accounts pages are open: while one is, each engine's count of agents left to move is kept
  /// current.
  int _pages = 0;

  void pageOpened() => _pages++;
  void pageClosed() => _pages--;

  /// Asks [machineId] how many agents are left to move, as an agent's account changed there. The daemon answers from
  /// memory, so this asks no engine. One question at a time: whatever changes meanwhile asks once more after it, never a
  /// queue. Nothing is asked while no page is open, nor on a timer.
  Future<void> _readLeft(String machineId) async {
    final machine = _machines[machineId];
    if (_pages == 0 || machine == null) return;
    if (machine.status != AccountsStatus.read) return;
    if (machine.leftReading) {
      machine.leftOwed = true;
      return;
    }
    machine.leftReading = true;
    try {
      do {
        machine.leftOwed = false;
        final asked = ++_asked;
        final answer = await _ask(machineId, 'accounts_list', const {
          'left': true,
        });
        if (_disposed || !identical(_machines[machineId], machine)) return;
        _takeLeft(machine, asked, answer);
      } while (machine.leftOwed && _pages > 0);
    } finally {
      machine.leftReading = false;
    }
  }

  void _takeLeft(_Machine machine, int asked, Map<String, dynamic> answer) {
    // A list asked for after it says the count too.
    if (asked < machine.asked) return;
    final left = EngineAccounts.leftFrom(answer);
    if (left == null) return;
    machine
      ..left = left
      ..leftAsked = asked;
    final engines = _withLeft(machine.engines, left);
    if (listEquals(engines, machine.engines)) return;
    machine.engines = engines;
    _changed();
  }

  static List<EngineAccounts> _withLeft(
    List<EngineAccounts> engines,
    Map<AccountEngine, EngineLeft> left,
  ) => [
    for (final each in engines)
      switch (left[each.engine]) {
        final count? => each.withLeft(count),
        null => each,
      },
  ];

  /// What the pane of [agentId] shows of its account, or null for nothing.
  AccountChoice? choice(String machineId, String agentId) {
    final id = (machine: machineId, agent: agentId), agent = _agents[id];
    if (agent == null || agent.isOver) return null;
    final _AgentAccount(:engine, :state) = agent;
    final to = _accountOf(machineId, engine, state.to);
    final toName = _choiceName(machineId, engine, state.to, agent.to);
    return AccountChoice(
      machineId: machineId,
      agentId: agentId,
      engine: engine,
      state: state,
      from: _choiceName(machineId, engine, state.from, agent.from),
      to: toName,
      isNaming: toName == null && agent.isOwed,
      codex: agent.codex,
      // An offer is its computer's: it takes no switch before it says so.
      signsIn:
          (state.why == SwitchWhy.signedOut ||
              state.why == SwitchWhy.loginExpired) &&
          (state.isOffer || !(to?.hasLogin ?? false)),
      busy: agent.held || _isSwitching(id),
      error: agent.error,
      switches: switchesAgents(machineId, engine),
    );
  }

  /// Finds the sign-in that [shown] asks for, of an account that only other computers have: its choices name it, without an
  /// id. Null where the account is here already. It finds none where that isn't one account's name alone, once that limit is
  /// over, and until a list has the account: one read before its computer told of it doesn't, so that is read again.
  SignInFinder? signInOffered(AccountChoice shown) {
    final AccountChoice(:machineId, :agentId, :engine, :state) = shown;
    if (state.to != null) return null;
    SignInAsked? find() {
      final said = _agents[(machine: machineId, agent: agentId)]?.to;
      final computer = computers
          .where((each) => each.id == machineId)
          .firstOrNull;
      final account = said == null ? null : _elsewhere(machineId, engine, said);
      return computer == null || account == null
          ? null
          : (computer: computer, engine: engine, account: account);
    }

    if (find() == null) unawaited(_readAfresh(machineId));
    return find;
  }

  /// The person's [tap] under [shown]. One that comes after the agent went on, or while another is on its way, is none.
  /// [to] and [mayEnd]: the account that the line named as they pressed, and how many background commands, where that isn't
  /// what [shown] says. It goes to that account or nowhere. [menu]: the rows of Claude Code's own menu they wait at.
  Future<void> answer(
    AccountChoice shown,
    SwitchTap tap, {
    String? to,
    int? mayEnd,
    List<String>? menu,
  }) async {
    final AccountChoice(:machineId, :agentId, :state) = shown;
    final id = (machine: machineId, agent: agentId), agent = _agents[id];
    if (agent == null || agent.held || !agent.state.isAnsweredAs(state)) {
      return;
    }
    if (_isSwitching(id)) return;
    // None is offered there: one asked for anyway is never sent (#5982).
    if ((tap == SwitchTap.go || tap == SwitchTap.now) &&
        !switchesAgents(machineId, agent.engine)) {
      agent.error = updateLine(_nameOf(machineId));
      _changed();
      return;
    }
    final stop = state.stop;
    final answer = await _switch(id, {
      ...switch (tap) {
        SwitchTap.cancel || SwitchTap.dismissLeft => {'action': tap.name},
        // Pressed where [nowLine] stands, it stops everything (#6398). An older Harness stops nothing where more commands run
        // than its line said.
        SwitchTap.now => {
          'action': 'now',
          'mayEnd': mayEnd ?? state.mayEnd,
          'stopsWork': true,
        },
        SwitchTap.go when stop == null => {'to': to ?? state.to},
        SwitchTap.back when stop == null => {'to': state.from},
        SwitchTap.go => {
          'stop': stop,
          'action': 'switch',
          'to': to ?? state.to,
        },
        SwitchTap.wait => {'stop': stop, 'action': 'wait', 'menu': ?menu},
        _ => {'stop': stop, 'action': tap.name},
      },
      // Where more run by now, nothing ends, and the line says the new count.
      if (tap == SwitchTap.go) ..._ending(mayEnd ?? state.mayEnd),
    });
    // It went on by itself meanwhile.
    if (!identical(_agents[id], agent)) return;
    if (answer.refused case final refused?) agent.state = refused;
    agent.error = answer.error;
    _changed();
  }

  static Map<String, int> _ending(int mayEnd) => {
    if (mayEnd > 0) 'mayEnd': mayEnd,
  };

  /// The agents that held [accountId] of [machineId] as its removal was last refused; empty once it is asked again.
  List<HeldAgent> held(String machineId, String accountId) =>
      _held[(machine: machineId, account: accountId)] ?? const [];

  /// What the window calls [agentId] of [machineId], or null for one it doesn't list.
  String? agentName(String machineId, String agentId) =>
      _agentName?.call(machineId, agentId);

  /// What the last removal of an account of [engine] on [machineId] left in its folder; null once another is asked.
  String? staysNote(String machineId, AccountEngine engine) =>
      _stays[(machine: machineId, engine: engine)];

  /// The Switch of [agentId], which held [account]: to System default, as the pane's own, ending no background command.
  Future<HeldSwitch> switchHeld(
    String machineId,
    EngineAccount account,
    String agentId,
  ) async {
    final standard = of(machineId)
        .where((each) => each.engine == account.engine)
        .expand((each) => each.accounts)
        .where((each) => each.isDefault)
        .firstOrNull;
    if (standard == null) {
      return (error: switchError(const {}, _nameOf(machineId)), said: null);
    }
    final answer = await switchAgent(machineId, agentId, to: standard);
    final refused = answer.refused, why = refused?.why;
    // Said as Remove said what holds it: a switch's own line has its background commands stop, and this one ends none.
    return (
      error: why == null ? answer.error : null,
      said: why == null
          ? null
          : {
              'agentId': agentId,
              'why': why.code,
              'commands': refused!.commands,
              'resetsAt': ?refused.resetsAt?.millisecondsSinceEpoch,
            },
    );
  }

  /// Switches [agentId] to the account [to] of its computer. [mayEnd]: how many background commands the person was told will stop.
  Future<SwitchAnswer> switchAgent(
    String machineId,
    String agentId, {
    required EngineAccount to,
    int mayEnd = 0,
  }) async => switchesAgents(machineId, to.engine)
      ? await _switch(
          (machine: machineId, agent: agentId),
          {'to': to.id, ..._ending(mayEnd)},
        )
      // Harness 0.7.85 would copy a Codex agent's conversation, with no writer's lock looked at and no way back (#5982).
      : (refused: null, error: updateLine(_nameOf(machineId)));

  Future<SwitchAnswer> _switch(_AgentId id, Map<String, dynamic> payload) {
    final going = _switching[id];
    if (going != null && going.isOpen && mapEquals(going.payload, payload)) {
      return going.answer;
    }
    final computer = _nameOf(id.machine);
    if (!_canAsk(id.machine)) {
      return Future.value((
        refused: null,
        error: computerOfflineLine(computer),
      ));
    }
    final agent = _agents[id]?..error = null;
    final switching = _switching[id] = _Switch(payload);
    switching.answer = () async {
      final answer = await _ask(id.machine, 'accounts_switch', {
        'agentId': id.agent,
        ...payload,
      });
      final error = answer['error'], action = payload['action'];
      // Another one was asked for since: that one counts.
      if (!identical(_switching[id], switching)) {
        return (refused: null, error: null);
      }
      _switching.remove(id);
      if (switching.isOpen) {
        agent
          ?..held = _goesOn(error, action)
          ..isOver =
              error == 'STALE_STOP' ||
              // Gone there already, or its Harness is from before #6380: it was only to be read.
              action == 'dismissLeft' &&
                  (error == 'NOT_FOUND' || error == 'INVALID_REQUEST');
        _changed();
      }
      // Another account is offered by now: the agent's own frame says which.
      if (error == 'STALE_OFFER' ||
          error == 'STALE_STOP' ||
          _goesOn(error, action)) {
        return (refused: null, error: null);
      }
      if (error == 'REFUSED') {
        final refused = AgentAccountState.read({
          ...answer,
          'show': 'refused',
          'from': agent?.state.from,
          'to': payload['to'],
        });
        if (refused?.why != null) return (refused: refused, error: null);
      }
      return (
        refused: null,
        error: const {'wait', 'dismiss', 'cancel'}.contains(action)
            ? updateError(answer, computer)
            : switchError(answer, computer),
      );
    }();
    _changed();
    return switching.answer;
  }

  bool _isSwitching(_AgentId id) => _switching[id]?.isOpen ?? false;

  /// Whether the agent's next frame says what came of an answer with [error]: it was taken, was so already, or nobody
  /// knows, as it was sent and its own answer never came.
  static bool _goesOn(Object? error, Object? action) => switch (error) {
    null || 'ALREADY' || 'ALREADY_ON' || 'UNREACHABLE' => true,
    // The switch is gone: it was made, or cancelled elsewhere, meanwhile.
    'NOT_FOUND' => action == 'cancel' || action == 'now',
    _ => false,
  };

  /// [machineId] connected: it may run another Harness now, and its accounts may have changed.
  void machineConnected(String machineId) {
    final machine = _machines[machineId];
    if (machine?.status == AccountsStatus.unsupported) {
      machine!.status = AccountsStatus.reading;
    }
    _connects[machineId]?.failures = 0;
    _readConnected(machineId);
    _readingChoices.remove(machineId);
    unawaited(_readChoices(machineId));
  }

  /// [machineId] went off, or was [removed]. An answer of its that is still on its way says nothing.
  void machineGone(String machineId, {bool removed = false}) {
    if (removed) _agents.removeWhere((id, _) => id.machine == machineId);
    final machine = _machines.remove(machineId);
    final connect = _connects[machineId]?..waitsNoMore();
    if (removed) {
      connect?.last = null;
    } else if (machine?.readAt != null) {
      // Its Harness had no accounts: there is nothing to show, and once back, as it may run another, it is read anew.
      connect?.last = machine!.status == AccountsStatus.unsupported
          ? null
          : machine;
    }
    _letSignInsGo(machineId);
    if (machine != null || removed) _changed();
  }

  /// The person signed out: nothing of their accounts stays.
  void reset() {
    _letSignInsGo();
    _forgetConnects();
    _machines.clear();
    _changes.clear();
    _adding.clear();
    _agents.clear();
    _switching.clear();
    _held.clear();
    _stays.clear();
    _readingChoices.clear();
    _changed();
  }

  @override
  void removeListener(VoidCallback listener) {
    super.removeListener(listener);
    if (hasListeners) return;
    for (final connect in _connects.values) {
      connect.retriesNoMore();
    }
  }

  @override
  void dispose() {
    _disposed = true;
    _letSignInsGo();
    _forgetConnects();
    _foreground?.removeListener(_foregroundChanged);
    _inSight?.removeListener(_inSightChanged);
    super.dispose();
  }

  void _forgetConnects() {
    for (final connect in _connects.values) {
      connect.waitsNoMore();
    }
    _connects.clear();
  }

  /// Reads [machineId], which connected: now, at the end of its [connectEvery], once the window is in sight, or once
  /// the list on its way is answered.
  void _readConnected(String machineId) {
    if (!hasListeners || !_canAsk(machineId)) return;
    // Its Harness has no accounts, so nothing would be asked and no minute starts: [machineConnected] reads it anew.
    if (_machines[machineId]?.status == AccountsStatus.unsupported) return;
    final connect = _connects.putIfAbsent(machineId, _Connect.new)
      ..waitsNoMore();
    if (_inSight?.value == false) {
      connect.owed = true;
      return;
    }
    final now = clock.now(), next = connect.askedAt?.add(connectEvery);
    final waits = next != null && now.isBefore(next);
    if (waits) {
      connect.timer = Timer(
        next.difference(now),
        () => _readConnected(machineId),
      );
    }
    // One list at a time: the one on its way is answered over a line that came back, or fails; the next comes after.
    connect.again = connect.reading != null && !waits;
    if (waits || connect.reading != null) {
      if (connect.last == null) return;
      _machineAt(machineId);
      _changed();
      return;
    }
    final reading = connect.reading = refresh(machineId);
    connect.askedAt = now;
    unawaited(
      reading.whenComplete(() {
        connect.reading = null;
        // [again] is cleared when the computer goes or is forgotten.
        if (connect.again) _readConnected(machineId);
      }),
    );
  }

  /// Reads [machineId], whose list failed, again after the Models menu's waits.
  void _retryLater(String machineId) {
    if (!hasListeners || !_canAsk(machineId)) return;
    final connect = _connects.putIfAbsent(machineId, _Connect.new);
    const waits = ModelsMenuController.failureRetries;
    if (connect.retry != null || connect.failures == waits.length) return;
    connect.retry = Timer(
      waits[connect.failures++],
      () => _readConnected(machineId),
    );
  }

  void _inSightChanged() {
    if (!_inSight!.value) return;
    for (final MapEntry(key: id, value: connect) in [..._connects.entries]) {
      if (connect.owed) _readConnected(id);
    }
  }

  void _foregroundChanged() {
    if (!_foreground!.value || !hasListeners) return;
    for (final computer in computers.where((each) => each.here)) {
      final readAt = _machines[computer.id]?.readAt;
      if (readAt == null || clock.now().difference(readAt) >= freshFor) {
        // Within the same minute as a connect: a list that failed has no readAt, and would be read at each return.
        _readConnected(computer.id);
      }
    }
  }

  void _changed() {
    _everywhereOf = null;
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
    late final Future<void> reading;
    reading = () async {
      for (var tries = 0; ; tries++) {
        final asked = machine.listAsked = ++_asked;
        final answer = await _ask(machineId, 'accounts_list', {'refresh': ?id});
        if (answer['error'] == 'SERVICE_UNAVAILABLE' && tries < _waits.length) {
          await Future<void>.delayed(_waits[tries]);
          // It went, or the plain list is asked for anew already.
          if (_disposed ||
              !identical(_machines[machineId], machine) ||
              id == null && !identical(machine.reading, reading)) {
            return;
          }
          continue;
        }
        if (identical(machine.reading, reading)) machine.reading = null;
        return _takeList(machineId, machine, asked, answer);
      }
    }();
    return reading;
  }

  /// What [agentId] runs on there. Null where its computer doesn't say: it
  /// can't tell yet, or a Harness from before this answers with its list.
  Future<AgentOn?> accountOf(String machineId, String agentId) async {
    final answer = await _ask(machineId, 'accounts_list', {'agentId': agentId});
    return switch (answer) {
      {'account': final String? id} => (
        id: id,
        leaves: id == null && answer['leaves'] == true,
      ),
      _ => null,
    };
  }

  void _takeList(
    String machineId,
    _Machine machine,
    int asked,
    Map<String, dynamic> answer,
  ) {
    _take(machineId, machine, asked, answer);
    if (!identical(_machines[machineId], machine)) return;
    if (machine.asked == asked) {
      _connects[machineId]?.isAnswered();
      if (machine.status == AccountsStatus.read) {
        machine.readAt = machine.usageAt = clock.now();
      }
    } else if (asked < machine.changed && machine.listAsked < machine.changed) {
      // A change was answered from memory over this one, which had read the accounts: the next has them in memory too.
      unawaited(_readAfresh(machineId));
    }
  }

  /// [machineId]'s list, not the one that may be on its way from before a change.
  Future<void> _readAfresh(String machineId) {
    _machines[machineId]?.reading = null;
    return refresh(machineId);
  }

  /// Reads what [machineId]'s agents are offered, for the ones that have not been told: one question at a time, however
  /// many there are.
  Future<void> _readChoices(String machineId) async {
    if (_readingChoices.containsKey(machineId)) return;
    final reading = _readingChoices[machineId] = Object();
    for (var tries = 0; ;) {
      final owed = {
        for (final MapEntry(key: id, value: agent) in _agents.entries)
          if (id.machine == machineId && agent.isOwed) agent,
      };
      if (owed.isEmpty) break;
      final answer = await _ask(machineId, 'accounts_choices', const {});
      if (_disposed || !identical(_readingChoices[machineId], reading)) return;
      final choices = answer['choices'];
      if (choices is List) {
        tries = 0;
        for (final each in choices.whereType<Map<Object?, Object?>>()) {
          if (each['agentId'] case final String agentId) {
            _agents[(machine: machineId, agent: agentId)]?.take(each);
          }
        }
        for (final agent in owed) {
          agent.isOwed = false;
        }
        _changed();
        continue;
      }
      if (answer['error'] != 'SERVICE_UNAVAILABLE' || tries == _waits.length) {
        break;
      }
      await Future<void>.delayed(_waits[tries++]);
      if (_disposed || !identical(_readingChoices[machineId], reading)) return;
    }
    _readingChoices.remove(machineId);
  }

  /// The account [id] of [engine] on [machineId].
  EngineAccount? _accountOf(
    String machineId,
    AccountEngine engine,
    String? id,
  ) =>
      of(machineId)
          .where((each) => each.engine == engine)
          .expand((each) => each.accounts)
          .where((each) => each.id == id)
          .firstOrNull;

  /// What the account [id] is called, or with no id one that only another computer has, which the choices [said] to be so.
  String? _choiceName(
    String machineId,
    AccountEngine engine,
    String? id,
    String? said,
  ) {
    final account = _accountOf(machineId, engine, id);
    if (account != null) return accountName(account);
    if (said == null || !said.contains('@')) return said;
    final elsewhere = _elsewhere(machineId, engine, said);
    return elsewhere == null ? null : elsewhereName(elsewhere);
  }

  /// The one account not on [machineId] that its computer calls [name].
  AccountElsewhere? _elsewhere(
    String machineId,
    AccountEngine engine,
    String name,
  ) =>
      of(machineId)
          .where((each) => each.engine == engine)
          .expand((each) => each.notHere)
          .where((each) => (each.name ?? elsewhereName(each)) == name)
          .singleOrNull;

  /// A change that got no [answer] may have been made all the same.
  void _readIfUnsure(String machineId, Map<String, dynamic> answer) {
    if (answer['error'] == 'UNREACHABLE' && _machines.containsKey(machineId)) {
      unawaited(_readAfresh(machineId));
    }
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
        // A count asked for after this list is newer than its own.
        ..engines = machine.leftAsked > asked
            ? _withLeft(engines, machine.left)
            : engines
        ..asked = asked;
    } else if (answer['error'] == 'UNSUPPORTED') {
      machine
        ..status = AccountsStatus.unsupported
        ..engines = const []
        ..asked = asked;
    } else {
      machine.status = AccountsStatus.failed;
      // An answer that can't be read would be the same again.
      if (answer['error'] != null) _retryLater(machineId);
    }
    for (final change in _changes) {
      if (asked > change.asked &&
          (clock.now().difference(change.madeAt) >= heardWithin ||
              machine.engines.every((each) => change.isIn(each, machineId)))) {
        change.heardBy.add(machineId);
      }
    }
    _changes.removeWhere(
      (change) => _machines.entries.every(
        (each) =>
            each.value.status == AccountsStatus.unsupported ||
            change.isSaidBy(each.key, each.value.asked),
      ),
    );
    _changed();
  }

  Future<String?> _update(
    String machineId,
    AccountEngine engine,
    Map<String, dynamic> payload, [
    _Change Function(int asked)? shown,
    String Function(Map<String, dynamic> answer, String computer) error =
        updateError,
  ]) async {
    if (!_canAsk(machineId)) {
      return updateError(_unreachable, _nameOf(machineId));
    }
    final asked = ++_asked;
    final machine = _machineAt(machineId);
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
      if (answer['error'] == 'NOT_FOUND') unawaited(_readAfresh(machineId));
      _readIfUnsure(machineId, answer);
      return error(gone ? _unreachable : answer, _nameOf(machineId));
    }
    change?.done = true;
    _take(machineId, machine, asked, answer);
    if (machine.asked == asked) machine.changed = asked;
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

typedef _AgentId = ({String machine, String agent});

/// A switch that an agent was asked for with [payload].
class _Switch {
  _Switch(this.payload);

  final Map<String, dynamic> payload;
  late final Future<SwitchAnswer> answer;

  /// The agent has not gone on by itself meanwhile.
  bool isOpen = true;
}

/// What an agent's frames say of its account, from one limit to the next.
class _AgentAccount {
  _AgentAccount(this.engine, this.said) : state = said;

  final AccountEngine engine;

  /// What its frame says, and what is shown: that, or a refusal of the person's answer to it.
  AgentAccountState said, state;

  /// What its computer's choices call the two accounts, and whether Codex is offered.
  String? from, to;
  bool codex = false;

  /// Its computer's choices have still to be read for it.
  late bool isOwed = said.isOffer || said.show == AgentAccountShow.refused;

  /// Its frame has still to say what came of an answer.
  bool held = false;

  /// An answer found this limit over.
  bool isOver = false;
  String? error;

  /// [next], later at the same limit. While a switch goes on, and where it was refused, a frame doesn't always say where
  /// to: it is still the account that was offered.
  _AgentAccount then(AgentAccountState next) {
    final now = _AgentAccount(engine, next);
    if (!next.isOffer) now.state = next.withTo(state.to);
    return now
      ..from = from
      ..to = now.state.to == state.to ? to : null
      ..codex = codex;
  }

  void take(Map<Object?, Object?> choice) {
    final its = choice['state'];
    if (its is! Map || its['stop'] != said.stop) return;
    if (choice['from'] case final String name) from = name;
    if (choice['to'] case final String name) to = name;
    codex = choice['codex'] == true;
  }
}

class _Machine {
  _Machine();

  /// [last] as it was when its computer went, without the answers that were on their way.
  _Machine.back(_Machine last)
    : engines = last.engines,
      status = last.status,
      asked = last.asked,
      listAsked = last.listAsked,
      changed = last.changed,
      readAt = last.readAt,
      usageAt = last.usageAt,
      spent = last.spent {
    usage.addAll(last.usage);
  }

  List<EngineAccounts> engines = const [];
  AccountsStatus status = AccountsStatus.reading;

  /// When the list shown was asked for; the last one that was read, not a change's answer; and the last change shown.
  int asked = 0, listAsked = 0, changed = 0;

  /// When it last read its list.
  DateTime? readAt;

  /// When it was last asked what is used of its accounts in use.
  DateTime? usageAt;

  /// The plain reading on its way.
  Future<void>? reading;

  /// A count of agents left to move is on its way, and another is owed after it.
  bool leftReading = false, leftOwed = false;

  /// The last count read alone, by engine, and when it was asked for.
  Map<AccountEngine, EngineLeft> left = const {};
  int leftAsked = 0;

  /// What it has read of an account, by whose it is, outside its lists.
  final usage = <(AccountEngine, String), AccountUsage>{};

  /// A turn has ended there since its accounts in use were last read.
  bool spent = false;
}

/// The lists that a computer's connecting has read.
class _Connect {
  /// When the last one was asked for.
  DateTime? askedAt;

  /// The one on its way, and whether another is to be read once it is answered.
  Future<void>? reading;
  bool again = false;

  /// The next one, at the end of its minute.
  Timer? timer;

  /// The next one after a list that failed, and how many of those there were in a row.
  Timer? retry;
  int failures = 0;

  /// One has to be read once the window is in sight.
  bool owed = false;

  /// The computer as it was when it went: shown again when it is back, until its next list is read.
  _Machine? last;

  void isAnswered() {
    failures = 0;
    retriesNoMore();
  }

  void retriesNoMore() {
    retry?.cancel();
    retry = null;
  }

  void waitsNoMore() {
    timer?.cancel();
    timer = null;
    retriesNoMore();
    owed = false;
    again = false;
  }
}

/// A rename, a Pause, a drag or a pick, shown on every computer that has the account until that computer has said it
/// itself.
sealed class _Change {
  _Change(this.machineId, this.engine, this.asked);

  final String machineId;
  final AccountEngine engine;
  final int asked;
  final madeAt = clock.now();

  /// Its computer took it.
  bool done = false;

  /// The other computers that said it since, or had the time to hear of it.
  final heardBy = <String>{};

  /// What it changes. Of two with the same one, the later is so on every computer.
  Object get target;
  EngineAccounts shownIn(EngineAccounts engine, String machineId);

  /// Whether what [machineId] said as it was [lastAsked] is its word on it: a computer answers for its own change at
  /// once, and for another's only once it has heard of it.
  bool isSaidBy(String machineId, int lastAsked) =>
      done &&
      lastAsked >= asked &&
      (machineId == this.machineId || heardBy.contains(machineId));

  /// Whether [engine], as [machineId] says it, has it already.
  bool isIn(EngineAccounts engine, String machineId) =>
      engine.engine != this.engine ||
      listEquals(_said(engine), _said(shownIn(engine, machineId)));

  static List<Object?> _said(EngineAccounts engine) => [
    for (final each in engine.accounts) (each.id, each.name, each.paused),
    for (final each in engine.notHere) (each.name, each.paused),
  ];
}

class _Rename extends _Change {
  _Rename(String machineId, this.account, this.name, int asked)
    : super(machineId, account.engine, asked);

  final EngineAccount account;
  final String? name;

  @override
  Object get target => (engine, account.key ?? (machineId, account.id));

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

class _Pause extends _Change {
  _Pause(String machineId, this.account, this.paused, int asked)
    : super(machineId, account.engine, asked);

  final EngineAccount account;
  final bool paused;

  /// Pause is offered only for an account with a key: one nobody has signed in to is no account yet.
  @override
  Object get target => (engine, 'pause', account.key);

  @override
  EngineAccounts shownIn(EngineAccounts engine, String machineId) =>
      engine.copyWith(
        accounts: [
          for (final each in engine.accounts)
            each.key != null && each.key == account.key ||
                    machineId == this.machineId && each.id == account.id
                ? each.pausedAs(paused)
                : each,
        ],
        notHere: [
          for (final each in engine.notHere)
            each.key == account.key ? each.pausedAs(paused) : each,
        ],
      );
}

class _Use extends _Change {
  _Use(String machineId, this.account, int asked)
    : super(machineId, account.engine, asked);

  final EngineAccount account;

  @override
  Object get target => (machineId, engine, 'use');

  @override
  EngineAccounts shownIn(EngineAccounts engine, String machineId) =>
      machineId == this.machineId ? engine.startingOn(account.id) : engine;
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
  Object get target => (engine, 'order');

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
