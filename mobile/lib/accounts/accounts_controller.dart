/// The accounts on the person's own computers (cli/src/services/accounts.ts): their lists while a screen shows them, where a
/// new agent starts, what the agents say of theirs, and an account added, signed in or removed there. The phone's part of
/// the Desktop's `accounts_controller.dart`.
library;

import 'dart:async';
import 'dart:math';

import 'package:collection/collection.dart';
import 'package:flutter/foundation.dart';

import 'account_lines.dart';
import 'account_sign_in.dart';
import 'accounts_models.dart';

/// Asks a computer, and answers what it said, with its refusal as `error`. Never throws.
typedef AccountsAsk = Future<Map<String, dynamic>> Function(
  String machineId,
  String type,
  Map<String, dynamic> payload,
);

/// An account of another computer's that the person asked to sign in to on [machineId].
typedef SignInAsked = ({
  String machineId,
  AccountEngine engine,
  AccountElsewhere account,
});

/// The sign-in to begin, or null while the lists that were read don't have its account.
typedef SignInFinder = SignInAsked? Function();

typedef _AgentId = ({String machine, String agent});

/// What came of a switch asked for by hand: [refused], and why; or [error] to say. Neither where the agent's frames tell
/// the rest.
typedef SwitchAnswer = ({AgentAccountState? refused, String? error});

/// An agent that holds an account its removal was refused for (#5895), as the Desktop has it: what the refusal [said] of it
/// (account_lines.dart `heldLine` says it), and whether a Switch can take it to System default, which can't take one while
/// it is signed out.
typedef HeldAgent = ({
  String agentId,
  Map<String, dynamic> said,
  bool switches,
});

/// What came of a Switch in Remove: [error], or what holds the agent still, [said] as a refusal's entry; neither: it went
/// on, and its row says the rest.
typedef HeldSwitch = ({String? error, Map<String, dynamic>? said});

/// Of a computer's list. [unsupported]: its Harness is from before accounts. [failed]: the last read got no list.
enum AccountsStatus { reading, read, unsupported, failed }

class AccountsController extends ChangeNotifier {
  AccountsController({
    required this._ask,
    required this._canAsk,
    required this._nameOf,
    required this._computers,
    this._now = DateTime.now,
    this._agentName,
    this._agentWorking,
  });

  final AccountsAsk _ask;

  /// Whether a computer can be asked now, and what it is called.
  final bool Function(String machineId) _canAsk;
  final String Function(String machineId) _nameOf;

  /// The person's own computers. Never one that is shared with them.
  final Iterable<String> Function() _computers;
  final DateTime Function() _now;

  /// What the phone calls an agent, or null for one it doesn't list.
  final String? Function(String machineId, String agentId)? _agentName;

  /// Whether an agent works now, as its frames say.
  final bool Function(String machineId, String agentId)? _agentWorking;

  /// Before each further try of a request whose service did not answer: it may have started a moment after the daemon, or,
  /// for an add, be copying a large setup for longer than the daemon waits for it. The same add again answers that same
  /// account.
  static const _waits = [
    Duration(seconds: 1),
    Duration(seconds: 3),
    Duration(seconds: 5),
  ];

  /// How long a new agent waits to be told its account's folder.
  static const _startWait = Duration(seconds: 10);

  /// The agents whose frames say something of their account.
  final _agents = <_AgentId, _AgentAccount>{};

  /// The one reading of each computer's choices that is on its way.
  final _reading = <String, Object>{};

  /// Each agent's answer that is on its way.
  final _switching = <_AgentId, Object>{};

  /// Each agent's switch asked for by hand, until it is answered.
  final _picks = <_AgentId, Map<String, dynamic>>{};

  /// The most agents a refusal of a removal names: its computer names at most 16.
  static const _heldMost = 16;

  /// The agents that held an account as its removal was refused, by computer and account.
  final _held = <({String machine, String account}), List<HeldAgent>>{};

  /// What the last removal of an account left in its folder, by computer and engine.
  final _stays = <({String machine, AccountEngine engine}), String>{};

  /// The computers that have no accounts service, until they reconnect: they may run another Harness then.
  final _unsupported = <String>{};

  /// How long a computer may say what it did before a change made on another: they tell each other, and a list asks the
  /// others again once this has passed (cli/src/services/accounts.ts `ASKED_MS`).
  static const _heardWithin = Duration(minutes: 1);

  /// What each computer said of its accounts.
  final _lists = <String, _Computer>{};

  /// Renames, Pauses, moves and picks, until every computer has said them itself.
  final _changes = <_Change>[];

  /// Counts the questions about a list, so that of two answers the one asked for later is shown.
  int _asked = 0;

  /// The accounts' page is open, with the app in front.
  bool _isOpen = false;

  /// The open forms for a new agent, agents' pages and menus, Find and All harnesses, each with the computer whose
  /// accounts it shows.
  final _forms = <Object, String>{};

  /// The id of an add that has not answered an account yet, so that asking again goes on with the same folder.
  final _adding = <(String, AccountEngine), String>{};

  /// The sign-ins that are not over, also those that a person left finishing, each with its computer.
  final _signIns = <AccountSignIn, String>{};

  static const _unreachable = <String, dynamic>{'error': 'UNREACHABLE'};
  bool _disposed = false;

  AccountsStatus statusOf(String machineId) =>
      _lists[machineId]?.status ?? AccountsStatus.reading;

  /// Whether the last change on [machineId] was not kept.
  bool changeFailed(String machineId) =>
      _lists[machineId]?.changeRefused != null;

  /// Whether that change was a Pause or a Resume that [machineId]'s older Harness knows none of, as it refuses one it
  /// never heard of: a try again would be refused again.
  bool changeNeedsUpdate(String machineId) =>
      _lists[machineId]?.changeRefused == _unknownAction;

  /// [machineId]'s engines with their accounts; empty until it has answered.
  List<EngineAccounts> of(String machineId) => [
    for (final engine in _lists[machineId]?.engines ?? const <EngineAccounts>[])
      _changes
          .where((change) => change.waitsFor.contains(machineId))
          .fold(engine, (shown, change) => change.on(shown, machineId)),
  ];

  /// Whether [machineId] switches its agents of [engine] to another account in their own conversation
  /// ([EngineAccounts.switchesAgents]). Before its list is read, Claude Code's do and Codex's don't.
  bool switchesAgents(String machineId, AccountEngine engine) =>
      of(machineId)
          .where((each) => each.engine == engine)
          .firstOrNull
          ?.switchesAgents ??
      engine == AccountEngine.claude;

  /// Reads [machineId]'s list, which no page may want, for whether its Codex agents switch (#5982): their cards offer no
  /// switch until it says so.
  Future<void> _readSwitches(String machineId) async {
    if (_disposed || !_computers().contains(machineId) || !_canAsk(machineId)) {
      return;
    }
    final computer = _lists.putIfAbsent(machineId, _Computer.new);
    await (computer.reading ??= _read(machineId, computer, null));
  }

  /// The account's newest reading, whichever computer took it. With no key it is only known to be itself.
  AccountUsage? usageOf(EngineAccount account) => account.key == null
      ? account.usage
      : AccountUsage.newest([
          for (final computer in _lists.values)
            for (final engine in computer.engines)
              if (engine.engine == account.engine)
                for (final each in engine.accounts)
                  if (each.key == account.key) ?each.usage,
        ]);

  /// The accounts' page came in front: every computer is read whose list is older than [_namesKept]. Settings, which
  /// opens it, has just read them (#6278).
  void open() {
    _isOpen = true;
    for (final computer in _lists.values) {
      computer.changeRefused = null;
    }
    _computers().forEach(_readUnlessKept);
  }

  /// The page is gone, or the app is in a pocket: nothing more is asked for it.
  void close() => _isOpen = false;

  /// [form] is for a new agent at [machineId], and says what it starts on ([startsOn]), or is an agent's menu there, which
  /// names its account. Done once that was read, or no answer came.
  Future<void> openFor(Object form, String machineId) {
    _forms[form] = machineId;
    return _readList(machineId);
  }

  /// How old a list may be for Settings, the accounts' page, Find, All harnesses and an agent's page: they open often,
  /// and a computer reads its sign-ins and usage for each list.
  static const _namesKept = Duration(minutes: 1);

  /// [form] is Settings, whose Accounts row says what is used of [machineId]'s accounts, Find or All harnesses, which
  /// name the accounts of its agents, or the page of one, whose menu does: a list read within [_namesKept] is taken as
  /// it is. A reconnect while it is open reads, as for every form.
  void openForNames(Object form, String machineId) {
    _forms[form] = machineId;
    _readUnlessKept(machineId);
  }

  void _readUnlessKept(String machineId) {
    final readAt = _lists[machineId]?.readAt;
    if (readAt != null && _now().difference(readAt) < _namesKept) return;
    unawaited(_readList(machineId));
  }

  void closeFor(Object form) => _forms.remove(form);

  /// The account that a new agent of [engine] at [machineId] starts on, or none where that isn't known. Null where there is
  /// none to speak of: another engine, somebody else's computer, or a Harness from before accounts.
  ({EngineAccount? account})? startsOn(String machineId, String engine) {
    if (AccountEngine.of(engine) == null ||
        !_computers().contains(machineId) ||
        statusOf(machineId) == AccountsStatus.unsupported) {
      return null;
    }
    final computer = _lists[machineId];
    // While it is read again another may be in use, and after a failed read nobody knows.
    if (computer?.status != AccountsStatus.read || computer?.reading != null) {
      return (account: null);
    }
    final its = of(machineId)
        .where((each) => each.engine.name == engine)
        .firstOrNull;
    return (
      account: its?.accounts
          .where((each) => each.id == its.newAgents)
          .firstOrNull,
    );
  }

  /// What [agentId] runs on there. Null where its computer doesn't say: it
  /// can't tell yet, or a Harness from before this answers with its list. As the Desktop asks it for its footer.
  Future<AgentOn?> accountOf(String machineId, String agentId) async {
    final answer = await _askList(machineId, {'agentId': agentId});
    return switch (answer) {
      {'account': final String? id} => (
        id: id,
        leaves: id == null && answer['leaves'] == true,
      ),
      _ => null,
    };
  }

  /// The person pulled the page down.
  Future<void> refresh() =>
      Future.wait([for (final id in _computers()) _readList(id)]);

  /// New agents on [machineId] start on [account].
  Future<void> use(String machineId, EngineAccount account) => _change(
    machineId,
    account.engine,
    {'action': 'use', 'id': account.id},
    target: (machineId, 'use'),
    isItsAlone: true,
    (engine, _) => engine.startingOn(account.id),
  );

  /// The agents running on [machineId] on other accounts move to [account] (#5820): one after another, each once its
  /// turn ended, or with [now], pressed where [nowLine] stands, at once, and everything they run stops (#6398). The move's
  /// id makes one that is sent twice one move.
  Future<void> moveAllHere(
    String machineId,
    EngineAccount account, {
    bool now = false,
  }) => _change(
    machineId,
    account.engine,
    {
      'action': 'move',
      'id': account.id,
      'moveId': _newMoveId(),
      if (now) ...{'now': true, 'stopsWork': true},
    },
    target: (machineId, account.engine, 'move all'),
    isItsAlone: true,
    (engine, _) => engine,
  );

  /// Move all on [machineId] stops: the agents not asked for yet stay where they are.
  Future<void> stopMoving(String machineId, AccountEngine engine) => _change(
    machineId,
    engine,
    {'action': 'stop'},
    target: (machineId, engine, 'move all'),
    isItsAlone: true,
    (engine, _) => engine,
  );

  /// What [machineId] calls its agent [agentId], or null when it has none of that id.
  String? agentNameOf(String machineId, String agentId) =>
      _agentName?.call(machineId, agentId);

  /// The agents that held [accountId] of [machineId] as its removal was last refused; empty once it is asked again.
  List<HeldAgent> held(String machineId, String accountId) =>
      _held[(machine: machineId, account: accountId)] ?? const [];

  /// What the last removal of an account of [engine] on [machineId] left in its folder; null once another is asked.
  String? staysNote(String machineId, AccountEngine engine) =>
      _stays[(machine: machineId, engine: engine)];

  /// The Switch of [agentId], which held [account]: to System default, as the agent's own Switch, ending no background
  /// command.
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
      return (error: switchError(null, _nameOf(machineId)), said: null);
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

  /// How many of [agentIds] work on [machineId] now.
  int workingOf(String machineId, List<String> agentIds) => agentIds
      .where((id) => _agentWorking?.call(machineId, id) ?? false)
      .length;

  static String _newMoveId() {
    final random = Random.secure();
    return [
      for (var i = 0; i < 16; i++)
        random.nextInt(256).toRadixString(16).padLeft(2, '0'),
    ].join();
  }

  /// [name] null takes the person's name off.
  Future<void> rename(String machineId, EngineAccount account, String? name) {
    return _change(
      machineId,
      account.engine,
      {'action': 'rename', 'id': account.id, 'name': name},
      target: account.key ?? (machineId, account.id),
      (engine, machine) => engine.having([
        for (final each in engine.accounts)
          _isSame(each, machine, account, machineId) ? each.named(name) : each,
      ]),
    );
  }

  /// [paused]: [account] is kept out of the next account agents are moved to, on every computer.
  Future<void> pause(String machineId, EngineAccount account, bool paused) {
    return _change(
      machineId,
      account.engine,
      {'action': 'pause', 'id': account.id, 'paused': paused},
      target: ('pause', account.key ?? (machineId, account.id)),
      (engine, machine) => engine.having([
        for (final each in engine.accounts)
          _isSame(each, machine, account, machineId)
              ? each.pausedAs(paused)
              : each,
      ]),
    );
  }

  /// Whether [each], as [machine] lists it, is [account] of [machineId]: by whose it is, or the row itself.
  static bool _isSame(
    EngineAccount each,
    String machine,
    EngineAccount account,
    String machineId,
  ) =>
      each.key != null && each.key == account.key ||
      machine == machineId && each.id == account.id;

  /// Moves [account] [by] places among the added ones of its engine, as they are shown now.
  Future<void> move(String machineId, EngineAccount account, int by) async {
    final added = [
      for (final engine in of(machineId))
        if (engine.engine == account.engine)
          for (final each in engine.accounts)
            if (!each.isDefault) each,
    ];
    final from = added.indexWhere((each) => each.id == account.id);
    final to = from + by;
    if (from < 0 || to < 0 || to >= added.length) return;
    added.insert(to, added.removeAt(from));
    // On another computer an account is known by whose it is.
    int placeOf(EngineAccount each, String machine) => each.isDefault
        ? -1
        : added.indexWhere(
            (other) => machine == machineId
                ? other.id == each.id
                : each.key != null && other.key == each.key,
          );
    await _change(
      machineId,
      account.engine,
      {
        'action': 'order',
        'ids': [for (final each in added) each.id],
      },
      target: 'order',
      // Those it names change places among themselves; any other keeps its own.
      (engine, machine) {
        final moved = engine.accounts
            .where((each) => placeOf(each, machine) >= 0)
            .sortedBy<num>((each) => placeOf(each, machine))
            .iterator;
        return engine.having([
          for (final each in engine.accounts)
            placeOf(each, machine) < 0 ? each : (moved..moveNext()).current,
        ]);
      },
    );
  }

  /// Adds a new account on [machineId] in a folder Harness makes, not signed in yet. Asked twice before it has answered,
  /// or again after an error, it is still one account. Its computer lists it once somebody has signed in there, and takes
  /// its folder away when nobody does.
  Future<({String? id, String? error})> add(
    String machineId,
    AccountEngine engine,
  ) async {
    final payload = {
      'engine': engine.name,
      'creationId': _adding[(machineId, engine)] ??= _newId(),
    };
    for (var tries = 0; ; tries++) {
      final answer = await _askIfReachable(machineId, 'accounts_add', payload);
      if (answer['error'] == 'SERVICE_UNAVAILABLE' && tries < _waits.length) {
        await Future<void>.delayed(_waits[tries]);
        continue;
      }
      final account = answer['account'];
      final id = account is Map ? account['id'] : null;
      if (id is! String) {
        _readIfUnsure(machineId, answer);
        return (
          id: null,
          error: addError(answer['error'], engine, _nameOf(machineId)),
        );
      }
      _adding.remove((machineId, engine));
      unawaited(_readAfresh(machineId));
      return (id: id, error: null);
    }
  }

  /// Signs the account [id] of [machineId] in, or with none System default, trusting [folder] once done. Whoever it is
  /// given to disposes it. Once it is over the account is read, however it ended: Codex has signed the folder out even for
  /// one that was cancelled. Then [onOver] is told, but not of one let go as its computer left or its person signed out.
  AccountSignIn signIn(
    String machineId,
    AccountEngine engine,
    String? id, {
    String? folder,
    VoidCallback? onOver,
  }) {
    late final AccountSignIn signIn;
    signIn = AccountSignIn(
      engine: engine.name,
      accountId: id,
      folder: folder,
      ask: (payload) => askSignIn(machineId, payload),
      onOver: () {
        if (_signIns.remove(signIn) == null) return;
        if (id != null) unawaited(_readAfresh(machineId, refresh: id));
        onOver?.call();
      },
    );
    _signIns[signIn] = machineId;
    return signIn;
  }

  /// The one way the phone asks `engine_sign_in`. No answer from a computer out of reach says nothing of the sign-in:
  /// `UNAVAILABLE`, which a sign-in looks past until its time is up.
  Future<Map<String, dynamic>> askSignIn(
    String machineId,
    Map<String, dynamic> payload,
  ) async {
    final answer = await _askIfReachable(machineId, 'engine_sign_in', payload);
    return answer['error'] == 'UNREACHABLE'
        ? const {'error': 'UNAVAILABLE'}
        : answer;
  }

  /// Ends the sign-ins left finishing on [machineId], or every sign-in.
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

  /// Takes [account] out of Harness on [machineId], signed out first when Harness made its folder. New agents start on
  /// System default there when it was theirs. Null once it is gone, else the line to show; the agents that held it are
  /// [held], and what stays in its folder [staysNote] (#5895).
  Future<String?> remove(String machineId, EngineAccount account) async {
    final key = (machine: machineId, account: account.id);
    final left = (machine: machineId, engine: account.engine);
    final hadHeld = _held.remove(key) != null;
    if (_stays.remove(left) != null || hadHeld) notifyListeners();
    final answer = await _askIfReachable(machineId, 'accounts_remove', {
      'id': account.id,
    });
    if (_disposed) return null;
    // One that is gone already is what was asked for.
    if (answer['ok'] != true && answer['error'] != 'NOT_FOUND') {
      _readIfUnsure(machineId, answer);
      final agents = answer['agents'];
      if (answer['error'] == 'AGENT_STAYS' && agents is List) {
        _held[key] = [
          for (final each in agents.take(_heldMost))
            if (each is Map && each['agentId'] is String)
              (
                agentId: each['agentId'] as String,
                said: Map<String, dynamic>.from(each),
                switches: each['why'] != 'signed_out',
              ),
        ];
        notifyListeners();
      }
      return removeError(answer, account, _nameOf(machineId));
    }
    // Stopped agents never hold it: those whose conversation couldn't go stay in its folder.
    final stays = answer['stays'];
    if (stays is List && stays.isNotEmpty) {
      _stays[left] = staysLine(stays.length, account);
    }
    final computer = _lists[machineId];
    if (computer != null) {
      computer
        // A list asked for until now may have it still.
        ..asked = ++_asked
        ..engines = [
          for (final engine in computer.engines) engine.without(account.id),
        ];
      unawaited(_readAfresh(machineId));
    }
    notifyListeners();
    return null;
  }

  /// Asks [machineId] for a change that is shown at once. [on]: an engine's accounts with it, on any computer that has
  /// them. [target]: what it changes; of two with the same one, the later is so.
  Future<void> _change(
    String machineId,
    AccountEngine engine,
    Map<String, dynamic> payload,
    EngineAccounts Function(EngineAccounts engine, String machineId) on, {
    required Object target,
    bool isItsAlone = false,
  }) async {
    final computer = _lists[machineId];
    if (computer == null) return;
    final change = _Change(
      machineId: machineId,
      engine: engine,
      target: target,
      show: on,
      asked: ++_asked,
      madeAt: _now(),
      waitsFor: {machineId, if (!isItsAlone) ..._computers()},
    );
    final asked = change.asked;
    _changes.add(change);
    computer.changeRefused = null;
    notifyListeners();
    final answer = _canAsk(machineId)
        ? await _ask(machineId, 'accounts_update', {
            'engine': engine.name,
            ...payload,
          })
        : const <String, dynamic>{};
    // Signed out meanwhile, or its computer is gone.
    if (_disposed || !identical(_lists[machineId], computer)) {
      _changes.remove(change);
      return;
    }
    if (EngineAccounts.listFrom(answer, _now()) == null) {
      _changes.remove(change);
      computer.changeRefused =
          payload['action'] == 'pause' && answer['error'] == _unknownAction
          ? _unknownAction
          : '';
      notifyListeners();
      // It may have been made all the same.
      return _readAfresh(machineId);
    }
    change
      ..isDone = true
      // A list asked for until now may be from before it.
      ..asked = _asked;
    // Of those that change one thing the one made last is so, whichever was answered last.
    final done = [
      for (final each in _changes)
        if (each.isDone && each.isOf(change)) each,
    ];
    done.take(done.length - 1).forEach(_changes.remove);
    if (asked < computer.asked) return _readAfresh(machineId);
    change.waitsFor.remove(machineId);
    _take(machineId, computer, asked, answer);
  }

  /// Whether a screen shows [machineId]'s accounts, and it can be asked for them. Never once this is disposed of: an add
  /// answered after that reads nothing.
  bool _isWanted(String machineId) =>
      !_disposed &&
      (_isOpen || _forms.containsValue(machineId)) &&
      _computers().contains(machineId) &&
      _canAsk(machineId);

  Future<void> _readList(String machineId, {String? refresh}) async {
    if (!_isWanted(machineId)) return;
    final computer = _lists.putIfAbsent(machineId, _Computer.new);
    await (computer.reading ??= _read(machineId, computer, refresh));
  }

  /// [machineId]'s list, not the one that may be on its way from before. [refresh]: the account whose sign-in and usage
  /// it reads anew, not as last known.
  Future<void> _readAfresh(String machineId, {String? refresh}) {
    _lists[machineId]?.reading = null;
    return _readList(machineId, refresh: refresh);
  }

  /// A change that got no [answer] may have been made all the same.
  void _readIfUnsure(String machineId, Map<String, dynamic> answer) {
    if (answer['error'] == 'UNREACHABLE' && _lists.containsKey(machineId)) {
      unawaited(_readAfresh(machineId));
    }
  }

  Future<void> _read(
    String machineId,
    _Computer computer,
    String? refresh,
  ) async {
    final turn = ++computer.turn;
    bool isOver() =>
        _disposed ||
        !identical(_lists[machineId], computer) ||
        computer.turn != turn;
    for (var tries = 0; ;) {
      final asked = ++_asked;
      final answer = await _askList(machineId, {'refresh': ?refresh});
      if (isOver()) return;
      if (asked < computer.asked) {
        // A change was answered over this one from memory, which has not all that this one read: the next has.
        if (_isWanted(machineId)) continue;
      } else if (answer['error'] == 'SERVICE_UNAVAILABLE' &&
          tries < _waits.length) {
        await Future<void>.delayed(_waits[tries++]);
        if (isOver()) return;
        if (_isWanted(machineId)) continue;
      } else {
        computer.reading = null;
        return _take(machineId, computer, asked, answer);
      }
      computer.reading = null;
      return;
    }
  }

  /// Shows [answer] of [machineId].
  void _take(
    String machineId,
    _Computer computer,
    int asked,
    Map<String, dynamic> answer,
  ) {
    final engines = EngineAccounts.listFrom(answer, _now());
    // Only a list counts for the minute: once a read got none, Find reads again.
    if (engines == null) computer.readAt = null;
    if (engines != null) {
      final now = _now();
      computer
        ..status = AccountsStatus.read
        ..engines = engines
        ..asked = asked
        ..readAt = now;
      for (final change in _changes) {
        // A computer answers for its own change at once, and for another's only once it has heard of it.
        if (asked > change.asked &&
            (machineId == change.machineId
                ? change.isDone
                : now.difference(change.madeAt) >= _heardWithin ||
                      engines.every((each) => change.isIn(each, machineId)))) {
          change.waitsFor.remove(machineId);
        }
      }
    } else if (_isFromBefore(answer)) {
      computer
        ..status = AccountsStatus.unsupported
        ..engines = const [];
    } else if (_canAsk(machineId)) {
      computer.status = AccountsStatus.failed;
    }
    _changes.removeWhere((change) => change.waitsFor.isEmpty);
    notifyListeners();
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
    if (known != null && known.said == state) {
      if (!known.held) return;
      known.held = false;
      return notifyListeners();
    }
    _switching.remove(id);
    _agents[id] = known != null && known.said.stop == state.stop
        ? known.then(state)
        : _AgentAccount(engine, state);
    notifyListeners();
    unawaited(_readLeft(machineId));
    unawaited(_readChoices(machineId));
    if (engine != AccountEngine.claude &&
        _lists[machineId]?.status != AccountsStatus.read) {
      unawaited(_readSwitches(machineId));
    }
  }

  /// Its frames say nothing of its account, or it is no more.
  void agentGone(String machineId, String agentId) {
    final id = (machine: machineId, agent: agentId);
    if (_agents.remove(id) == null) return;
    _switching.remove(id);
    notifyListeners();
    unawaited(_readLeft(machineId));
  }

  /// Asks [machineId] how many agents are left to move, as an agent's account changed there. The daemon answers from
  /// memory, so this asks no engine. One question at a time: whatever changes meanwhile asks once more after it, never a
  /// queue. Nothing is asked while the page is closed, nor on a timer.
  Future<void> _readLeft(String machineId) async {
    final computer = _lists[machineId];
    if (!_isOpen || computer == null) return;
    if (computer.status != AccountsStatus.read) return;
    if (computer.leftReading) {
      computer.leftOwed = true;
      return;
    }
    computer.leftReading = true;
    try {
      do {
        computer.leftOwed = false;
        final asked = ++_asked;
        final answer = await _askList(machineId, const {'left': true});
        if (_disposed || !identical(_lists[machineId], computer)) return;
        _takeLeft(computer, asked, answer);
      } while (computer.leftOwed && _isOpen);
    } finally {
      computer.leftReading = false;
    }
  }

  void _takeLeft(_Computer computer, int asked, Map<String, dynamic> answer) {
    // A list asked for after it says the count too.
    if (asked < computer.asked) return;
    final left = EngineAccounts.leftFrom(answer);
    if (left == null) return;
    final engines = [
      for (final each in computer.engines)
        switch (left[each.engine]) {
          final left? => each.withLeft(left),
          null => each,
        },
    ];
    if (listEquals(engines, computer.engines)) return;
    computer.engines = engines;
    notifyListeners();
  }

  /// What is shown of [agentId]'s account, or null for nothing.
  AccountChoice? choice(String machineId, String agentId) {
    final id = (machine: machineId, agent: agentId), agent = _agents[id];
    if (agent == null || agent.isOver) return null;
    final _AgentAccount(:engine, :state) = agent;
    final to = _name(agent.to);
    return AccountChoice(
      machineId: machineId,
      agentId: agentId,
      engine: engine,
      state: state,
      switchesAgents: switchesAgents(machineId, engine),
      from: _name(agent.from),
      to: to,
      isNaming: to == null && agent.isOwed,
      codex: agent.codex,
      // An offer is its computer's: it takes no switch before it says so. A refusal stands until a list of its computer
      // says the account is signed in by now.
      signsIn:
          (state.why == SwitchWhy.signedOut ||
              state.why == SwitchWhy.loginExpired) &&
          (state.isOffer ||
              !(_accountOf(machineId, engine, state.to)?.hasLogin ?? false)),
      busy: agent.held || _switching.containsKey(id),
      error: agent.error,
    );
  }

  /// Finds the sign-in that [shown] asks for, of an account that only other computers have: its choices name it, without an
  /// id. Null where the account is on its computer already. It finds none where that isn't one account's name alone, once
  /// that limit is over, and until a list has the account: one read before its computer told of it doesn't, so that is
  /// read again.
  SignInFinder? signInOffered(AccountChoice shown) {
    final AccountChoice(:machineId, :agentId, :engine, :state) = shown;
    if (state.to != null) return null;
    SignInAsked? find() {
      final said = _agents[(machine: machineId, agent: agentId)]?.to;
      final account = said == null ? null : _elsewhere(machineId, engine, said);
      return account == null
          ? null
          : (machineId: machineId, engine: engine, account: account);
    }

    if (find() == null) unawaited(_readAfresh(machineId));
    return find;
  }

  /// The account [id] of [engine] on [machineId], as its list that was read has it.
  EngineAccount? _accountOf(
    String machineId,
    AccountEngine engine,
    String? id,
  ) => id == null
      ? null
      : of(machineId)
            .where((each) => each.engine == engine)
            .expand((each) => each.accounts)
            .where((each) => each.id == id)
            .firstOrNull;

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

  /// The person's [tap] under [shown]. One that comes after the agent went on, or while another is on its way, is none.
  /// [to] and [mayEnd]: the account that the button named as the finger went down, and how many background commands, where
  /// that isn't what [shown] says. It goes to that account or nowhere. [menu]: the rows of Claude Code's own menu they wait
  /// at.
  Future<void> answer(
    AccountChoice shown,
    SwitchTap tap, {
    String? to,
    int? mayEnd,
    List<String>? menu,
  }) async {
    final AccountChoice(:machineId, :agentId, :state) = shown;
    final id = (machine: machineId, agent: agentId), agent = _agents[id];
    if (agent == null ||
        agent.held ||
        !agent.state.isAnsweredAs(state) ||
        _switching.containsKey(id)) {
      return;
    }
    final stop = state.stop, ends = mayEnd ?? state.mayEnd;
    final goesTo = switch (tap) {
      SwitchTap.go => to ?? state.to,
      SwitchTap.back when stop == null => state.from,
      _ => null,
    };
    if (tap == SwitchTap.go && goesTo == null) return;
    agent.error = null;
    if (!_canAsk(machineId)) {
      agent.error = computerOfflineLine(_nameOf(machineId));
      return notifyListeners();
    }
    // Its card offers none there; one asked all the same is never sent (#5982). Back is the way out of a refused one.
    if ((tap == SwitchTap.go || tap == SwitchTap.now) &&
        !switchesAgents(machineId, agent.engine)) {
      agent.error = updateLine(_nameOf(machineId));
      return notifyListeners();
    }
    final switching = _switching[id] = Object();
    notifyListeners();
    final answer = await _ask(machineId, 'accounts_switch', {
      'agentId': agentId,
      if (stop != null &&
          tap != SwitchTap.cancel &&
          tap != SwitchTap.now &&
          tap != SwitchTap.dismissLeft)
        'stop': stop,
      // At no limit a switch names its account alone.
      if (stop != null || goesTo == null)
        'action': tap == SwitchTap.go ? 'switch' : tap.name,
      'to': ?goesTo,
      if (tap == SwitchTap.wait) 'menu': ?menu,
      // Where more run by now, nothing ends, and the line says the new count.
      if (tap == SwitchTap.go && ends > 0) 'mayEnd': ends,
      // Pressed where [nowLine] stands, it stops everything (#6398). An older Harness stops nothing where more commands run
      // than its line said.
      if (tap == SwitchTap.now) ...{'mayEnd': ends, 'stopsWork': true},
    });
    // The agent went on by itself meanwhile.
    if (_disposed || !identical(_switching[id], switching)) return;
    _switching.remove(id);
    final error = answer['error'];
    agent
      ..held = _goesOn(error, tap)
      ..isOver =
          error == 'STALE_STOP' ||
          // Gone there already, or its Harness is from before #6380: it was only to be read.
          tap == SwitchTap.dismissLeft &&
              (error == 'NOT_FOUND' || error == 'INVALID_REQUEST');
    // Another account is offered by now: the agent's own frame says which.
    if (!agent.held && error != 'STALE_STOP' && error != 'STALE_OFFER') {
      final refused = error == 'REFUSED'
          ? AgentAccountState.read({
              ...answer,
              'show': 'refused',
              'from': state.from,
              'to': goesTo,
            })
          : null;
      if (refused?.why != null) {
        agent.state = refused!;
      } else {
        final computer = _nameOf(machineId);
        agent.error =
            tap == SwitchTap.go || tap == SwitchTap.back || tap == SwitchTap.now
            ? switchError(error, computer)
            : updateError(error, computer);
      }
    }
    notifyListeners();
  }

  /// Switches [agentId] at [machineId] to [to], as the Desktop's `Switch this pane` (cli/src/services/accounts.ts `pick`).
  /// [mayEnd]: how many of its background commands the person let stop. The same asked again before it is answered is
  /// asked once, and answered to the first alone, or each sheet that asked would say it; of two others, the later counts.
  Future<SwitchAnswer> switchAgent(
    String machineId,
    String agentId, {
    required EngineAccount to,
    int mayEnd = 0,
  }) async {
    final id = (machine: machineId, agent: agentId),
        computer = _nameOf(machineId);
    final payload = {
      'agentId': agentId,
      'to': to.id,
      if (mayEnd > 0) 'mayEnd': mayEnd,
    };
    if (mapEquals(_picks[id], payload)) return (refused: null, error: null);
    if (!_canAsk(machineId)) {
      return (refused: null, error: computerOfflineLine(computer));
    }
    // Harness 0.7.85 would take it, and copy the conversation (#5982).
    if (!switchesAgents(machineId, to.engine)) {
      return (refused: null, error: updateLine(computer));
    }
    _picks[id] = payload;
    final answer = await _ask(machineId, 'accounts_switch', payload);
    // Another was asked for since, the person signed out, or its computer is no longer theirs.
    if (_disposed || !identical(_picks[id], payload)) {
      return (refused: null, error: null);
    }
    _picks.remove(id);
    final error = answer['error'];
    if (_goesOn(error, SwitchTap.go)) return (refused: null, error: null);
    if (error == 'REFUSED') {
      final refused = AgentAccountState.read({
        ...answer,
        'show': 'refused',
        'to': to.id,
      });
      if (refused?.why != null) return (refused: refused, error: null);
    }
    return (refused: null, error: switchError(error, computer));
  }

  /// Whether the agent's next frame says what came of an answer with [error]: it was taken, was so already, or nobody
  /// knows, as it was sent and its own answer never came.
  static bool _goesOn(Object? error, SwitchTap tap) => switch (error) {
    null || 'ALREADY' || 'ALREADY_ON' || 'UNREACHABLE' => true,
    // The switch is gone: it was made, or cancelled elsewhere, meanwhile.
    'NOT_FOUND' => tap == SwitchTap.cancel || tap == SwitchTap.now,
    _ => false,
  };

  /// Where a new agent of [engine] starts at [machineId]: in the folder of the account in use there, or in none for
  /// System default. [held]: it doesn't, and why. Asked at each start, as another may have been picked since, and never
  /// System default in place of an account that can't be told.
  Future<({String? folder, String? held})> startOfNewAgent(
    String machineId,
    String engine,
  ) {
    final unread = (folder: null, held: startUnreadLine(_nameOf(machineId)));
    var isOver = false;
    Future<({String? folder, String? held})> ask() async {
      for (final wait in [..._waits, null]) {
        final start = _startIn(
          await _askList(machineId, const {'newAgents': true}),
          engine,
        );
        if (start != null) return start;
        if (wait == null || isOver || _disposed) break;
        await Future<void>.delayed(wait);
        if (isOver || _disposed) break;
      }
      return unread;
    }

    // Also while the line comes back, as the start itself is: a question waits for it.
    return ask().timeout(
      _startWait,
      onTimeout: () {
        isOver = true;
        return unread;
      },
    );
  }

  /// Whether [answer] is of a Harness from before accounts, where nobody can have picked one.
  static bool _isFromBefore(Map<String, dynamic> answer) =>
      answer['error'] == 'UNSUPPORTED' || answer['error'] == 'E2EE_REQUIRED';

  Future<Map<String, dynamic>> _askList(
    String machineId,
    Map<String, dynamic> payload,
  ) async {
    Future<Map<String, dynamic>> ask() =>
        _ask(machineId, 'accounts_list', payload);
    final answer = await ask();
    // Also what a current Harness says when its line changed under the question.
    return answer['error'] == 'E2EE_REQUIRED' ? await ask() : answer;
  }

  /// What [answer] says of a new agent of [engine], or null when it doesn't say.
  static ({String? folder, String? held})? _startIn(
    Map<String, dynamic> answer,
    String engine,
  ) {
    if (_isFromBefore(answer)) return (folder: null, held: null);
    final engines = answer['engines'];
    if (engines is! List) return null;
    final said = engines
        .whereType<Map<Object?, Object?>>()
        .where((each) => each['engine'] == engine)
        .firstOrNull;
    if (said == null) return null;
    if (said['missing'] == true) {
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

  /// [said], unless it is an email: that is shown on the accounts' own page alone.
  static String? _name(String? said) =>
      said == null || said.contains('@') ? null : said;

  /// [machineId] connected, or is on again: it may run another Harness now, and an account may have another name.
  void machineConnected(String machineId) {
    _unsupported.remove(machineId);
    _reading.remove(machineId);
    for (final MapEntry(key: id, value: agent) in _agents.entries) {
      if (id.machine == machineId) agent.isOwed = agent.isNamed;
    }
    unawaited(_readChoices(machineId));
    final computer = _lists[machineId];
    if (computer?.status == AccountsStatus.unsupported) {
      computer!.status = AccountsStatus.reading;
    }
    // What was asked over the last line is not answered any more.
    computer?.reading = null;
    // It may run another Harness now, whose Codex agents switch (#5982).
    final codex = _agents.entries.any(
      (each) =>
          each.key.machine == machineId &&
          each.value.engine != AccountEngine.claude,
    );
    unawaited(codex ? _readSwitches(machineId) : _readList(machineId));
  }

  /// [machineId] is no longer on the account.
  void machineGone(String machineId) {
    _lists.remove(machineId);
    for (final change in _changes) {
      change.waitsFor.remove(machineId);
    }
    _reading.remove(machineId);
    _unsupported.remove(machineId);
    _agents.removeWhere((id, _) => id.machine == machineId);
    _switching.removeWhere((id, _) => id.machine == machineId);
    _picks.removeWhere((id, _) => id.machine == machineId);
    _held.removeWhere((id, _) => id.machine == machineId);
    _stays.removeWhere((id, _) => id.machine == machineId);
    _letSignInsGo(machineId);
  }

  /// The person signed out: nothing of their accounts stays.
  void reset() {
    _letSignInsGo();
    _lists.clear();
    _changes.clear();
    _adding.clear();
    _agents.clear();
    _switching.clear();
    _picks.clear();
    _held.clear();
    _stays.clear();
    _reading.clear();
    _unsupported.clear();
  }

  /// Reads what [machineId]'s agents are offered, for the ones that have not been told: one question at a time, however
  /// many there are.
  Future<void> _readChoices(String machineId) async {
    if (_reading.containsKey(machineId) || _unsupported.contains(machineId)) {
      return;
    }
    final reading = _reading[machineId] = Object();
    bool isOver() => _disposed || !identical(_reading[machineId], reading);
    for (var tries = 0; ;) {
      final owed = {
        for (final MapEntry(key: id, value: agent) in _agents.entries)
          if (id.machine == machineId && agent.isOwed) agent,
      };
      if (owed.isEmpty) break;
      final answer = await _ask(machineId, 'accounts_choices', const {});
      if (isOver()) return;
      if (answer['choices'] case final List<Object?> choices) {
        tries = 0;
        for (final each in choices.whereType<Map<Object?, Object?>>()) {
          if (each['agentId'] case final String agentId) {
            _agents[(machine: machineId, agent: agentId)]?.take(each);
          }
        }
        for (final agent in owed) {
          agent.isOwed = false;
        }
        notifyListeners();
        continue;
      }
      if (answer['error'] == 'UNSUPPORTED') _unsupported.add(machineId);
      if (answer['error'] != 'SERVICE_UNAVAILABLE' || tries == _waits.length) {
        break;
      }
      await Future<void>.delayed(_waits[tries++]);
      if (isOver()) return;
    }
    _reading.remove(machineId);
  }

  @override
  void dispose() {
    _disposed = true;
    _letSignInsGo();
    super.dispose();
  }

  /// [machineId]'s answer, or that it is out of reach without asking: it is off, or this is disposed of.
  Future<Map<String, dynamic>> _askIfReachable(
    String machineId,
    String type,
    Map<String, dynamic> payload,
  ) async => _disposed || !_canAsk(machineId)
      ? _unreachable
      : await _ask(machineId, type, payload);

  /// An add's: whose answer is the same account, however often it is asked.
  static String _newId() {
    final random = Random.secure();
    return [
      for (var i = 0; i < 16; i++)
        random.nextInt(256).toRadixString(16).padLeft(2, '0'),
    ].join();
  }
}

/// What a computer said of its accounts.
class _Computer {
  List<EngineAccounts> engines = const [];
  AccountsStatus status = AccountsStatus.reading;

  /// When the list that is shown was asked for, and when it came.
  int asked = 0;
  DateTime? readAt;

  /// The reading on its way, and how many there were.
  Future<void>? reading;
  int turn = 0;

  /// Why the last change was not kept: [_unknownAction], else `''`. Null: it was, or none was made since the page came
  /// in front.
  String? changeRefused;

  /// The count of agents left to move on its way, and whether a change came meanwhile.
  bool leftReading = false, leftOwed = false;
}

/// What a computer answers an action it doesn't know.
const _unknownAction = 'INVALID_REQUEST';

/// A rename, a Pause, a move or a pick, shown on every computer that has the account until that computer has said it itself.
class _Change {
  _Change({
    required this.machineId,
    required this.engine,
    required this.target,
    required this._show,
    required this.asked,
    required this.madeAt,
    required this.waitsFor,
  });

  final String machineId;
  final AccountEngine engine;
  final Object target;
  final EngineAccounts Function(EngineAccounts engine, String machineId) _show;

  /// A list asked for later than this is its computer's word on it, once that took it.
  int asked;
  bool isDone = false;
  final DateTime madeAt;

  /// The computers that have still to say it.
  final Set<String> waitsFor;

  bool isOf(_Change other) => engine == other.engine && target == other.target;

  EngineAccounts on(EngineAccounts engine, String machineId) =>
      engine.engine == this.engine ? _show(engine, machineId) : engine;

  /// Whether [engine], as [machineId] says it, has it already.
  bool isIn(EngineAccounts engine, String machineId) =>
      listEquals(_said(engine), _said(on(engine, machineId)));

  static List<Object?> _said(EngineAccounts engine) => [
    for (final each in engine.accounts) (each.id, each.name, each.paused),
  ];
}

/// What an agent's frames say of its account, from one limit to the next.
class _AgentAccount {
  _AgentAccount(this.engine, this.said) : state = said;

  final AccountEngine engine;

  /// What its frame says, and what is shown: that, or a refusal of the person's answer to it.
  final AgentAccountState said;
  AgentAccountState state;

  /// What its computer's choices call the two accounts, and whether Codex is offered.
  String? from, to;
  bool codex = false;

  /// Whether its computer's choices have it: not while a switch is under way.
  bool get isNamed => said.isOffer || said.show == AgentAccountShow.refused;

  /// Its computer's choices have still to be read for it.
  late bool isOwed = isNamed;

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
