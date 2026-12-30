import 'dart:async';

import 'package:flutter/foundation.dart';

import 'accounts_controller.dart';
import 'accounts_models.dart';

/// Where an agent is: its account's folder and its conversation. A folder alone doesn't always tell its account: it can
/// be a link, and Codex's own is written out where System default's id has none.
typedef PanePlace = ({String? home, String? session});

typedef _Agent = ({String machine, String agent});

/// Which account each agent runs on, as its computer says (`accounts_list {agentId}`), for the footer and the Models
/// picker alike: asked once for each place an agent is in. One question on its way per agent; one for a place it moved to
/// meanwhile goes once that one is answered. What its computer didn't say (it didn't answer, or can't tell yet) is not
/// kept, nor that it is on none, which a switch to System default can change with no other place on its row (#6416): the
/// next one to ask asks again. Its listeners hear a computer connect again, as what it didn't say it may now.
class PaneAccounts extends ChangeNotifier {
  PaneAccounts(this._accounts);

  final AccountsController _accounts;

  /// How many agents' answers are kept.
  static const kept = 32;

  final _answers = <_Agent, _Question>{};

  /// How many times each computer connected again.
  final _connects = <String, int>{};

  /// What [machineId] says that [agentId] runs on in [place]; null where it doesn't say (see
  /// [AccountsController.accountOf]).
  Future<AgentOn?> of(String machineId, String agentId, PanePlace place) {
    final agent = (machine: machineId, agent: agentId);
    final connects = connectsOf(machineId);
    final known = _answers.remove(agent);
    // One asked before its computer connected again may not come: it is asked again, after it.
    if (known != null &&
        known.place == place &&
        (known.answered || known.connects == connects)) {
      _answers[agent] = known;
      return known.said;
    }
    final question = _Question(
      place,
      connects,
      _ask(agent, after: known?.said),
    );
    if (_answers.length >= kept) _answers.remove(_answers.keys.first);
    _answers[agent] = question;
    unawaited(
      question.said.then((answer) {
        if (answer?.id != null) {
          question.answered = true;
        } else if (identical(_answers[agent], question)) {
          _answers.remove(agent);
        }
      }),
    );
    return question.said;
  }

  Future<AgentOn?> _ask(_Agent agent, {Future<AgentOn?>? after}) async {
    await after;
    try {
      return await _accounts.accountOf(agent.machine, agent.agent);
    } catch (_) {
      // Not said, as an answer that can't be read isn't.
      return null;
    }
  }

  /// How many times [machineId] connected again since this window began.
  int connectsOf(String machineId) => _connects[machineId] ?? 0;

  /// [machineId] connected again, or can be asked again.
  void machineConnected(String machineId) {
    _connects.update(machineId, (n) => n + 1, ifAbsent: () => 1);
    notifyListeners();
  }
}

class _Question {
  _Question(this.place, this.connects, this.said);

  final PanePlace place;

  /// How many times its computer had connected when it was asked.
  final int connects;
  final Future<AgentOn?> said;
  bool answered = false;
}
