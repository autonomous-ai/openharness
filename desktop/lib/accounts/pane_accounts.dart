import 'accounts_controller.dart';

/// Where an agent is: its account's folder and its conversation. A folder alone doesn't always tell its account: it can
/// be a link, and Codex's own is written out where System default's id has none.
typedef PanePlace = ({String? home, String? session});

typedef _Agent = ({String machine, String agent});

/// Which account each agent runs on, as its computer says (`accounts_list {agentId}`), for the footer and the Models
/// picker alike: asked once for each place an agent is in. One question on its way per agent; one for a place it moved to
/// meanwhile goes once that one is answered.
class PaneAccounts {
  PaneAccounts(this._accounts);

  final AccountsController _accounts;

  /// How many agents' answers are kept.
  static const kept = 32;

  final _answers =
      <_Agent, ({PanePlace place, Future<({String? id})?> said})>{};

  /// The id of the account [agentId] of [machineId] runs on in [place], null for one on none; null itself where its
  /// computer doesn't say (see [AccountsController.accountOf]).
  Future<({String? id})?> of(
    String machineId,
    String agentId,
    PanePlace place,
  ) {
    final agent = (machine: machineId, agent: agentId);
    final known = _answers.remove(agent);
    if (known != null && known.place == place) {
      _answers[agent] = known;
      return known.said;
    }
    final said = _ask(agent, after: known?.said);
    if (_answers.length >= kept) _answers.remove(_answers.keys.first);
    _answers[agent] = (place: place, said: said);
    return said;
  }

  Future<({String? id})?> _ask(
    _Agent agent, {
    Future<({String? id})?>? after,
  }) async {
    await after;
    try {
      return await _accounts.accountOf(agent.machine, agent.agent);
    } catch (_) {
      // Not said, as an answer that can't be read isn't.
      return null;
    }
  }
}
