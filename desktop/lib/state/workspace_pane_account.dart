import 'dart:async';
import 'dart:ui' show Color;

import 'package:flutter/foundation.dart';

import '../accounts/account_lines.dart';
import '../accounts/accounts_models.dart';
import '../accounts/pane_accounts.dart';
import '../shared/theme/status_line_style.dart';
import '../widgets/workspace_subscription_usage.dart';
import 'app_state.dart';
import 'workspace_status.dart';

typedef _Agent = ({String machine, String agent});

/// A pane's agent where it was when its computer was asked. Another place is a switch, or a new conversation, and is
/// asked again.
typedef _Asked = ({_Agent agent, AccountEngine engine, PanePlace place});

/// The account the focused pane runs on, for the footer: the one the Models picker marks `●` for it. Its computer is
/// asked as the pane gets the focus, and again only when its frame says it is somewhere else; never on a timer. Only of
/// the person's own Claude Code and Codex agents, where their computer has two accounts of that engine or more.
class WorkspacePaneAccount extends ChangeNotifier {
  WorkspacePaneAccount(this.app) {
    app.addListener(_changed);
    app.accounts.addListener(_changed);
    app.paneAccounts.addListener(_connected);
    _changed();
  }

  final AppNotifier app;

  /// How many panes' answers are kept.
  static const kept = 32;

  _Asked? _focused;

  /// What each agent's computer said: only answers. What it didn't say is asked again at the next focus.
  final _said = <_Agent, ({_Asked asked, String? id})>{};

  /// The focused one, while its question has no answer, and how many times its computer had connected when it was
  /// asked.
  ({_Asked asked, int connects})? _asking;

  /// The focused one, where its computer last said that it is on none and can leave that (#6416).
  _Asked? _leaves;

  /// Whether a switch of the focused one was under way.
  bool _switching = false;
  bool _disposed = false;

  /// What the footer shows of the focused pane's account, or null for nothing: also before its computer has said it,
  /// never the account of the pane that had the focus before.
  PaneAccount? value(DateTime now) {
    final asked = _focused;
    if (asked == null) return null;
    final said = _said[asked.agent];
    if (said == null || said.asked != asked || said.id == null) return null;
    final account = _accountsOf(
      asked.agent.machine,
      asked.engine,
    ).where((each) => each.id == said.id).firstOrNull;
    if (account == null) return null;
    return PaneAccount(
      engine: asked.engine,
      opens: app.accounts.switchesAgents(asked.agent.machine, asked.engine),
      usage: WorkspaceSubscriptionAccount.of(
        account,
        id: account.id,
        name: accountName(account),
        about: [asked.engine.label],
        usageOf: app.accounts.usageOf,
        now: now,
      ),
    );
  }

  List<EngineAccount> _accountsOf(String machineId, AccountEngine engine) =>
      app.accounts
          .of(machineId)
          .where((each) => each.engine == engine)
          .firstOrNull
          ?.accounts ??
      const [];

  _Asked? _askedOf(WorkspacePaneContext? focused) {
    final agent = focused?.agent;
    // Someone else's agent, and one on a local, shared or API model, show none.
    if (focused == null ||
        agent == null ||
        focused.shared ||
        agent.gridModel != null) {
      return null;
    }
    final engine = AccountEngine.values.asNameMap()[agent.engine];
    final machineId = focused.pane.machineId;
    if (engine == null ||
        app.stateOf(machineId)?.isOwnComputer != true ||
        _accountsOf(machineId, engine).length < 2) {
      return null;
    }
    return (
      agent: (machine: machineId, agent: agent.id),
      engine: engine,
      place: (
        home: agent.claudeHome ?? agent.codexHome,
        session: agent.sessionId,
      ),
    );
  }

  void _changed() {
    final focused = WorkspacePaneContext.focused(app);
    final asked = _askedOf(focused);
    final wasSwitching = _switching;
    _switching = focused?.agent?.accountState?.isUnderWay ?? false;
    if (asked == _focused) {
      // It may be on an account now, also with the same place on its row: System default's can be none, as this was.
      if (asked != null && asked == _leaves && wasSwitching && !_switching) {
        unawaited(_read(asked));
      }
      return;
    }
    _focused = asked;
    notifyListeners();
    if (asked != null && _said[asked.agent]?.asked != asked) {
      unawaited(_read(asked));
    }
  }

  /// A computer connected again: the focused pane's, while its question has no answer, is asked once more.
  void _connected() {
    final asking = _asking;
    if (asking == null ||
        asking.asked != _focused ||
        app.paneAccounts.connectsOf(asking.asked.agent.machine) ==
            asking.connects) {
      return;
    }
    unawaited(_read(asking.asked));
  }

  Future<void> _read(_Asked asked) async {
    final machine = asked.agent.machine;
    final asking = _asking = (
      asked: asked,
      connects: app.paneAccounts.connectsOf(machine),
    );
    final said = await app.paneAccounts.of(
      machine,
      asked.agent.agent,
      asked.place,
    );
    if (_disposed) return;
    // Not said: the next focus, or its computer connecting again, asks again; of one that can leave the folder it is in, the
    // end of its switch too.
    if (said == null) return;
    if (_focused == asked) _leaves = said.leaves ? asked : null;
    if (said.leaves) return;
    if (identical(_asking, asking)) _asking = null;
    _said.remove(asked.agent);
    if (_said.length >= kept) _said.remove(_said.keys.first);
    _said[asked.agent] = (asked: asked, id: said.id);
    if (_focused == asked) notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    app.removeListener(_changed);
    app.accounts.removeListener(_changed);
    app.paneAccounts.removeListener(_connected);
    super.dispose();
  }
}

/// The focused pane's account, as the footer shows it.
class PaneAccount {
  const PaneAccount({
    required this.engine,
    required this.usage,
    required this.opens,
  });

  final AccountEngine engine;

  /// Only where its computer switches it ([AccountsController.switchesAgents]): Harness 0.7.85 doesn't Codex's (#5982).
  final bool opens;

  /// Its name, what is used of it, and the tooltip's lines, as the subscription icons have them.
  final WorkspaceSubscriptionAccount usage;

  /// Null while nothing is read: then the name alone shows.
  String? get figure => usage.figure == WorkspaceSubscriptionAccount.unknown
      ? null
      : usage.figure;

  /// What a screen reader names the field: `Work, 65% used`, or `Work, Limited` (#6267).
  String get label => switch (figure) {
    null => usage.name,
    final figure when !WorkspaceSubscriptionAccount.isPercent(figure) =>
      '${usage.name}, $figure',
    final figure => '${usage.name}, $figure used',
  };

  String get tooltip => usage.detail;

  /// The field of the status line: the figure in the subscription icons' colours on [surface].
  StatusLineAccount line(Color foreground, Color surface) => (
    name: usage.name,
    figure: figure ?? '',
    ink: usage.tone == WorkspaceUsageTone.normal
        ? null
        : usage.ink(foreground, surface),
  );
}
