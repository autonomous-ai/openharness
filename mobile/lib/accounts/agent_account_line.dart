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
/// of the person's own Claude Code and Codex agents, where their computer has two accounts of that engine or more.
class AgentAccountLine extends ChangeNotifier {
  AgentAccountLine._(
    this._accounts,
    this._machineId,
    this._agentId,
    this._engine,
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
    final engine = AccountEngine.of(agent.engine);
    if (!own || engine == null || agent.gridModel != null) return null;
    return AgentAccountLine._(accounts, machineId, agent.id, engine);
  }

  final AccountsController _accounts;
  final String _machineId, _agentId;
  final AccountEngine _engine;
  String? _id;
  bool _closed = false;

  String? line(DateTime now) {
    final accounts = _accountsOf();
    if (_id == null || accounts.length < 2) return null;
    final account = accounts.where((each) => each.id == _id).firstOrNull;
    if (account == null) return null;
    // What is used now, never when it resets: the row is one line on a narrow phone (#5852).
    final used = _accounts.usageOf(account)?.shown(now)?.usedPercent;
    return [
      accountName(account),
      if (used != null) '${percentUsed(used)} used',
    ].join(' · ');
  }

  /// The accounts of its engine on its computer, System default first.
  List<EngineAccount> get accounts => _accountsOf();

  /// Whether it runs on [account].
  bool isOn(EngineAccount account) => _id != null && account.id == _id;

  /// Whether it can go on with [account] by hand: what its computer would refuse whatever the agent does is not offered
  /// (cli/src/services/accounts.ts `pick`, accounts/switcher.ts `fits`), as in the Desktop's Models picker
  /// (`swarm_search.dart` `accountPick`). None while its own isn't known: its computer takes no switch then.
  bool takes(EngineAccount account, DateTime now) {
    final own = _accountsOf().where(isOn).firstOrNull;
    if (own == null ||
        account.id == own.id ||
        !account.engine.switchesAgents ||
        !account.hasLogin ||
        account.state == AccountState.apiKey ||
        (account.limitedUntil?.isAfter(now) ?? false) ||
        own.state == AccountState.apiKey) {
      return false;
    }
    if (own.key == null) return own.state == AccountState.unknown;
    // The same login in a second folder.
    return account.state != AccountState.signedIn || account.key != own.key;
  }

  List<EngineAccount> _accountsOf() =>
      _accounts
          .of(_machineId)
          .where((each) => each.engine == _engine)
          .firstOrNull
          ?.accounts ??
      const [];

  Future<void> _read() async {
    await _accounts.openFor(this, _machineId);
    if (_closed || _accountsOf().length < 2) return;
    final said = await _accounts.accountOf(_machineId, _agentId);
    if (_closed || said == null) return;
    _id = said.id;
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
