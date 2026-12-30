/// The account an agent runs on, for its page's menu: the phone has no footer, and a switch that went through leaves the
/// page no line (#5852).
library;

import 'dart:async';

import 'package:flutter/foundation.dart';

import '../core/models.dart';
import '../usage/usage_window.dart';
import 'account_lines.dart';
import 'accounts_controller.dart';
import 'accounts_models.dart';

/// `Work · 37% used`, once [agent]'s computer has said which account it runs on, as the Desktop's footer asks it
/// (`accounts_list {agentId}`); null until then, and for nothing to say. Asked as the menu opens, never on a timer. Only
/// of the person's own Claude Code and Codex agents, with one account of that engine on their computer or more (#6347).
class AgentAccountLine extends ChangeNotifier {
  AgentAccountLine._(
    this._accounts,
    this._machineId,
    this._agentId,
    this.engine,
  ) {
    _accounts.addListener(notifyListeners);
    unawaited(_read());
  }

  /// Null where there is nothing to ask: someone else's agent, or one on a local model or of another engine.
  static AgentAccountLine? of(
    AccountsController accounts,
    String machineId,
    Agent agent, {
    required bool own,
  }) {
    final engine = _engineOf(agent, own: own);
    if (engine == null) return null;
    return AgentAccountLine._(accounts, machineId, agent.id, engine);
  }

  static AccountEngine? _engineOf(Agent agent, {required bool own}) =>
      own && agent.gridModel == null ? AccountEngine.of(agent.engine) : null;

  /// Has [agent]'s computer read ahead for [page], its page, so that its menu knows as it opens whether there is a
  /// choice (#6277). Whether there is anything to read; [AccountsController.closeFor] once the page is gone.
  static bool readAhead(
    AccountsController accounts,
    Object page,
    String machineId,
    Agent agent, {
    required bool own,
  }) {
    if (_engineOf(agent, own: own) == null) return false;
    accounts.openForNames(page, machineId);
    return true;
  }

  final AccountsController _accounts;
  final String _machineId, _agentId;
  final AccountEngine engine;
  AgentOn? _on;
  bool _closed = false;

  String? line(DateTime now) {
    final accounts = _accountsOf();
    final account = accounts.where(isOn).firstOrNull;
    if (account == null) return null;
    // What is used now, never when it resets: the row is one line on a narrow phone (#5852). While Limited, that and
    // no figure: a low week beside a stopped account reads as room to run (#6267).
    final usage = _accounts.usageOf(account);
    final shown = usage?.shown(now);
    return [
      accountName(account),
      if (limitedUntil(account, usage, now) != null)
        'Limited'
      else if (shown != null)
        figureUsed(shown),
    ].join(' · ');
  }

  /// The accounts of its engine on its computer, System default first.
  List<EngineAccount> get accounts => _accountsOf();

  /// Whether its computer has two or more, as far as it was read.
  bool get hasChoice => _accountsOf().length >= 2;

  /// Whether it runs on [account].
  bool isOn(EngineAccount account) => account.id == _on?.id;

  /// Whether it runs on none of them, and can go on with any all the same (#6416).
  bool get leaves => _on?.leaves ?? false;

  /// Whether its computer said that it runs on none of them, and it stays there.
  bool get isUnknown => _on == (id: null, leaves: false);

  /// Whether it can go on with [account] by hand: what its computer would refuse whatever the agent does is not offered
  /// (cli/src/services/accounts.ts `pick`, accounts/switcher.ts `fits`), as in the Desktop's Models picker
  /// (`swarm_search.dart` `accountPick`). While its own isn't known, only where it [leaves] that.
  bool takes(EngineAccount account, DateTime now) {
    final own = _accountsOf().where(isOn).firstOrNull;
    if (own == null && !leaves ||
        account.id == own?.id ||
        !_accounts.switchesAgents(_machineId, engine) ||
        !account.hasLogin ||
        account.state == AccountState.apiKey ||
        stoppedThere(account, now) ||
        own?.state == AccountState.apiKey) {
      return false;
    }
    // The same sign-in in a second folder is another account, which it can go to and so leave its own (#5907).
    return own == null || own.key != null || own.state == AccountState.unknown;
  }

  List<EngineAccount> _accountsOf() =>
      _accounts
          .of(_machineId)
          .where((each) => each.engine == engine)
          .firstOrNull
          ?.accounts ??
      const [];

  Future<void> _read() async {
    await _accounts.openFor(this, _machineId);
    if (_closed || _accountsOf().isEmpty) return;
    final said = await _accounts.accountOf(_machineId, _agentId);
    if (_closed || said == null) return;
    _on = said;
    notifyListeners();
  }

  /// The menu went: nothing more is read for it.
  void close() {
    _closed = true;
    _accounts
      ..removeListener(notifyListeners)
      ..closeFor(this);
    dispose();
  }
}
