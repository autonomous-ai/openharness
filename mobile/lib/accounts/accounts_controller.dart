/// What the agents on the person's own computers say of their accounts, with the names those computers give the accounts'
/// owner (cli/src/services/accounts.ts `accounts_choices`). The phone's part of the Desktop's `accounts_controller.dart`.
library;

import 'dart:async';

import 'package:flutter/foundation.dart';

import 'account_lines.dart';
import 'accounts_models.dart';

/// Asks a computer, and answers what it said, with its refusal as `error`. Never throws.
typedef AccountsAsk = Future<Map<String, dynamic>> Function(
  String machineId,
  String type,
  Map<String, dynamic> payload,
);

typedef _AgentId = ({String machine, String agent});

class AccountsController extends ChangeNotifier {
  AccountsController({
    required this._ask,
    required this._canAsk,
    required this._nameOf,
  });

  final AccountsAsk _ask;

  /// Whether a computer can be asked now, and what it is called.
  final bool Function(String machineId) _canAsk;
  final String Function(String machineId) _nameOf;

  /// Before each further try of a read whose service did not answer: it may have started a moment after the daemon.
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

  /// The computers that have no accounts service, until they reconnect: they may run another Harness then.
  final _unsupported = <String>{};
  bool _disposed = false;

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
    unawaited(_readChoices(machineId));
  }

  /// Its frames say nothing of its account, or it is no more.
  void agentGone(String machineId, String agentId) {
    final id = (machine: machineId, agent: agentId);
    if (_agents.remove(id) == null) return;
    _switching.remove(id);
    notifyListeners();
  }

  /// What is shown of [agentId]'s account, or null for nothing.
  AccountChoice? choice(String machineId, String agentId) {
    final id = (machine: machineId, agent: agentId), agent = _agents[id];
    if (agent == null || agent.isOver) return null;
    final to = _name(agent.to);
    return AccountChoice(
      machineId: machineId,
      agentId: agentId,
      engine: agent.engine,
      state: agent.state,
      from: _name(agent.from),
      to: to,
      isNaming: to == null && agent.isOwed,
      codex: agent.codex,
      busy: agent.held || _switching.containsKey(id),
      error: agent.error,
    );
  }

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
    if (tap == SwitchTap.go &&
        (goesTo == null || !agent.engine.switchesAgents)) {
      return;
    }
    agent.error = null;
    if (!_canAsk(machineId)) {
      agent.error = unreachableLine(_nameOf(machineId));
      return notifyListeners();
    }
    final switching = _switching[id] = Object();
    notifyListeners();
    final answer = await _ask(machineId, 'accounts_switch', {
      'agentId': agentId,
      if (stop != null && tap != SwitchTap.cancel) 'stop': stop,
      // At no limit a switch names its account alone.
      if (stop != null || goesTo == null)
        'action': tap == SwitchTap.go ? 'switch' : tap.name,
      'to': ?goesTo,
      if (tap == SwitchTap.wait) 'menu': ?menu,
      // Where more run by now, nothing ends, and the line says the new count.
      if (tap == SwitchTap.go && ends > 0) 'mayEnd': ends,
    });
    // The agent went on by itself meanwhile.
    if (_disposed || !identical(_switching[id], switching)) return;
    _switching.remove(id);
    final error = answer['error'];
    agent
      ..held = _goesOn(error, tap)
      ..isOver = error == 'STALE_STOP';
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
        agent.error = tap == SwitchTap.go || tap == SwitchTap.back
            ? switchError(error, computer)
            : updateError(error, computer);
      }
    }
    notifyListeners();
  }

  /// Whether the agent's next frame says what came of an answer with [error]: it was taken, was so already, or nobody
  /// knows, as it was sent and its own answer never came.
  static bool _goesOn(Object? error, SwitchTap tap) => switch (error) {
    null || 'ALREADY' || 'ALREADY_ON' || 'UNREACHABLE' => true,
    'NOT_FOUND' => tap == SwitchTap.cancel,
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
        final start = _startIn(await _askStart(machineId), engine);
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

  /// Whether [machineId] says that its Harness is from before accounts, where nobody can have picked one.
  Future<bool> isFromBefore(String machineId) async =>
      _isFromBefore(await _askStart(machineId));

  static bool _isFromBefore(Map<String, dynamic> answer) =>
      answer['error'] == 'UNSUPPORTED' || answer['error'] == 'E2EE_REQUIRED';

  Future<Map<String, dynamic>> _askStart(String machineId) async {
    Future<Map<String, dynamic>> ask() =>
        _ask(machineId, 'accounts_list', const {'newAgents': true});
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

  /// [machineId] connected: it may run another Harness now, and an account may have another name.
  void machineConnected(String machineId) {
    _unsupported.remove(machineId);
    _reading.remove(machineId);
    for (final MapEntry(key: id, value: agent) in _agents.entries) {
      if (id.machine == machineId) agent.isOwed = agent.isNamed;
    }
    unawaited(_readChoices(machineId));
  }

  /// [machineId] is no longer on the account.
  void machineGone(String machineId) {
    _reading.remove(machineId);
    _unsupported.remove(machineId);
    _agents.removeWhere((id, _) => id.machine == machineId);
    _switching.removeWhere((id, _) => id.machine == machineId);
  }

  /// The person signed out: nothing of their accounts stays.
  void reset() {
    _agents.clear();
    _switching.clear();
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
    super.dispose();
  }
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
