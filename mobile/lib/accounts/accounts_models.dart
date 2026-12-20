/// An agent's Claude Code or Codex account as its computer tells it (cli/src/services/accounts.ts): what is said of it at a
/// usage limit. The phone's part of the Desktop's `accounts_models.dart`, and in step with it.
///
/// Nothing here throws on what a computer sent: it may run an older or a newer Harness, so what can't be read is left out.
library;

import 'package:flutter/foundation.dart' show immutable;

enum AccountEngine {
  claude('Claude Code'),
  codex('Codex');

  const AccountEngine(this.label);

  final String label;

  /// Whether a switch of its agents is offered. Not for Codex yet: nobody has checked that it resumes a real conversation
  /// from another account's folder. What its computer says of a switch asked for elsewhere is shown all the same.
  bool get switchesAgents => this == claude;

  /// The accounts of an agent of [engine], or null for one without any.
  static AccountEngine? of(String? engine) => values.asNameMap()[engine];
}

/// What an agent's row says of its account: a switch is offered, every account is at its limit, one waits for the turn to
/// end, is under way, was made, or was not.
enum AgentAccountShow { choice, none, waiting, moving, moved, refused }

/// Why an agent was not switched, or what to know about its switch (cli/src/accounts/types.ts `SwitchWhy`).
enum SwitchWhy {
  draft('draft'),
  commands('commands'),
  otherCopy('other_copy'),
  twoPanes('two_panes'),
  signedOut('signed_out'),
  busy('busy'),
  disk('disk'),
  wentBack('went_back'),
  labRefused('lab_refused'),
  unsure('unsure'),
  stopped('stopped'),
  noRoom('no_room');

  const SwitchWhy(this.code);

  final String code;
}

/// `accountState` of an agent's frame: ids and codes alone, as someone the agent is shared with gets it too.
@immutable
class AgentAccountState {
  const AgentAccountState({
    required this.show,
    this.stop,
    this.why,
    this.from,
    this.to,
    this.resetsAt,
    this.commands = 0,
  });

  final AgentAccountShow show;

  /// The limit it is about. Null for a switch at no limit.
  final String? stop;
  final SwitchWhy? why;

  /// The ids of two accounts of the agent's computer. [to] is null while it isn't chosen.
  final String? from, to;
  final DateTime? resetsAt;

  /// The background commands that a switch ends.
  final int commands;

  /// Null also for a state or a reason that only a newer Harness knows: nothing is said then, and nothing is offered.
  static AgentAccountState? read(Object? value) {
    if (value is! Map) return null;
    final show = AgentAccountShow.values.asNameMap()[value['show']];
    final why = SwitchWhy.values
        .where((each) => each.code == value['why'])
        .firstOrNull;
    if (show == null || value['why'] != null && why == null) return null;
    final commands = _number(value['commands']) ?? 0;
    return AgentAccountState(
      show: show,
      stop: _text(value['stop']),
      why: why,
      from: _text(value['from']),
      to: _text(value['to']),
      resetsAt: _time(value['resetsAt']),
      commands: commands > 0 ? commands : 0,
    );
  }

  /// Whether the person is asked what to do at a limit.
  bool get isOffer =>
      show == AgentAccountShow.choice || show == AgentAccountShow.none;

  /// Which limit an offer is about: whose, and when it ends.
  (String?, DateTime?) get limit => (from, resetsAt);

  /// Whether a limit is told with nothing known to go to, as to a person with one account.
  bool get isAlone =>
      show == AgentAccountShow.choice && why == null && to == null;

  /// Whether a stop has no answer yet: also where a switch was not made after all.
  bool get asks =>
      stop != null &&
      (isOffer || show == AgentAccountShow.refused && why != SwitchWhy.stopped);

  /// How many background commands a tap under the line about it may end: the [commands], where it names them.
  int get mayEnd =>
      why == SwitchWhy.commands ||
          why == null && show == AgentAccountShow.choice
      ? commands
      : 0;

  /// Whether a tap under [other] answers this too: it is the same but for when the limit ends and how many [commands] run.
  bool isAnsweredAs(AgentAccountState other) =>
      (show, stop, why, from, to) ==
      (other.show, other.stop, other.why, other.from, other.to);

  /// The same, about [to] when it names none itself.
  AgentAccountState withTo(String? to) => AgentAccountState(
    show: show,
    stop: stop,
    why: why,
    from: from,
    to: this.to ?? to,
    resetsAt: resetsAt,
    commands: commands,
  );

  Object get _all => (show, stop, why, from, to, resetsAt, commands);

  @override
  bool operator ==(Object other) =>
      other is AgentAccountState && other._all == _all;

  @override
  int get hashCode => _all.hashCode;
}

/// What a person can answer about an agent's account. [go]: switch it. [wait]: at its limit, in Claude Code's own menu as
/// well. [dismiss]: the line alone goes. [cancel]: not the switch that waits, or the line of one that was not made is read.
enum SwitchTap { go, wait, dismiss, back, cancel }

/// What the phone shows an agent's owner of its account, as `AccountsController.choice` has it now.
class AccountChoice {
  const AccountChoice({
    required this.machineId,
    required this.agentId,
    required this.engine,
    required this.state,
    this.from,
    this.to,
    this.isNaming = false,
    this.codex = false,
    this.busy = false,
    this.error,
  });

  final String machineId, agentId;
  final AccountEngine engine;
  final AgentAccountState state;

  /// What the two accounts are called, or null for one that can't be named without an email.
  final String? from, to;

  /// What [to] is called is still to be read.
  final bool isNaming;

  /// Codex is signed in there with room, where no account of the agent's own engine is left.
  final bool codex;

  /// Somebody has to sign in to [to] at its computer before anything can switch to it.
  bool get signsIn => state.why == SwitchWhy.signedOut;

  /// An answer is on its way, or the agent has not said yet what came of it.
  final bool busy;

  /// Why the last answer was not taken.
  final String? error;
}

String? _text(Object? value) =>
    value is String && value.isNotEmpty ? value : null;
int? _number(Object? value) => value is int ? value : null;

/// Epoch milliseconds. What `DateTime` can't hold is none.
DateTime? _time(Object? value) =>
    value is num && value.isFinite && value > 0 && value < 8.64e15
    ? DateTime.fromMillisecondsSinceEpoch(value.round())
    : null;
