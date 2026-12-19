/// What the agents on the person's own computers say of their accounts, with the names those computers give the accounts'
/// owner (cli/src/services/accounts.ts `accounts_choices`). The phone's part of the Desktop's `accounts_controller.dart`.
library;

import 'dart:async';

import 'package:flutter/foundation.dart';

import 'accounts_models.dart';

/// Asks a computer, and answers what it said, with its refusal as `error`. Never throws.
typedef AccountsAsk = Future<Map<String, dynamic>> Function(
  String machineId,
  String type,
  Map<String, dynamic> payload,
);

typedef _AgentId = ({String machine, String agent});

class AccountsController extends ChangeNotifier {
  AccountsController({required this._ask});

  final AccountsAsk _ask;

  /// Before each further try of a read whose service did not answer: it may have started a moment after the daemon.
  static const _waits = [
    Duration(seconds: 1),
    Duration(seconds: 3),
    Duration(seconds: 5),
  ];

  /// The agents whose frames say something of their account.
  final _agents = <_AgentId, _AgentAccount>{};

  /// The one reading of each computer's choices that is on its way.
  final _reading = <String, Object>{};

  /// The computers that have no accounts service, until they reconnect: they may run another Harness then.
  final _unsupported = <String>{};
  bool _disposed = false;

  /// [agentId]'s frame came, with [state] of its account.
  void agentRead(
    String machineId,
    String agentId,
    AccountEngine engine,
    AgentAccountState state,
  ) {
    final id = (machine: machineId, agent: agentId), known = _agents[id];
    if (known?.said == state) return;
    _agents[id] = known != null && known.said.stop == state.stop
        ? known.then(state)
        : _AgentAccount(engine, state);
    notifyListeners();
    unawaited(_readChoices(machineId));
  }

  /// Its frames say nothing of its account, or it is no more.
  void agentGone(String machineId, String agentId) {
    if (_agents.remove((machine: machineId, agent: agentId)) == null) return;
    notifyListeners();
  }

  /// What is shown of [agentId]'s account, or null for nothing.
  AccountChoice? choice(String machineId, String agentId) {
    final agent = _agents[(machine: machineId, agent: agentId)];
    if (agent == null) return null;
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
    );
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
  }

  /// The person signed out: nothing of their accounts stays.
  void reset() {
    _agents.clear();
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

  /// What its frame says, and what is shown of it.
  final AgentAccountState said;
  AgentAccountState state;

  /// What its computer's choices call the two accounts, and whether Codex is offered.
  String? from, to;
  bool codex = false;

  /// Whether its computer's choices have it: not while a switch is under way.
  bool get isNamed => said.isOffer || said.show == AgentAccountShow.refused;

  /// Its computer's choices have still to be read for it.
  late bool isOwed = isNamed;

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
