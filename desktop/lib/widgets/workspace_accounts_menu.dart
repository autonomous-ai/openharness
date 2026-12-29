import 'dart:async';

import 'package:flutter/material.dart';

import '../accounts/account_lines.dart';
import '../accounts/accounts_controller.dart';
import '../accounts/accounts_models.dart';
import '../shared/theme/app_theme.dart' as grid;
import '../settings/sections/accounts/account_menu.dart' show MoveWay, askUse;
import '../settings/sections/accounts/account_row.dart' show MoveProgress;
import '../shared/widgets/app_menu.dart';
import '../usage/models_menu_controller.dart';
import 'pane_list.dart';
import 'pane_menu.dart';
import 'workspace_subscription_usage.dart';

/// What a click on the status bar's subscriptions opens: this computer's accounts with what is used of each, a pick for
/// new agents, and a sign-in to those that only other computers have, with what is used of each there. Where there is no
/// list of accounts, what its subscriptions have used.
class WorkspaceAccountsMenu extends StatefulWidget {
  const WorkspaceAccountsMenu({
    super.key,
    required this.accounts,
    required this.subscriptions,
    required this.engine,
    required this.onManage,
    required this.onSignIn,
    required this.onRefused,
  });

  final AccountsController accounts;
  final ModelsMenuController subscriptions;

  /// The one clicked, or null for all.
  final String? engine;
  final VoidCallback onManage;

  /// Signs in to an account that only other computers have.
  final void Function(SignInAsked asked) onSignIn;

  /// Told why a pick was not kept, when the menu has closed before the answer.
  final void Function(String error) onRefused;

  static const width = 320.0;

  @override
  State<WorkspaceAccountsMenu> createState() => _WorkspaceAccountsMenuState();
}

class _WorkspaceAccountsMenuState extends State<WorkspaceAccountsMenu> {
  /// Why the last pick was not kept.
  (AccountEngine, String)? _refused;

  bool _asks(String engine) => widget.engine == null || widget.engine == engine;

  /// Use, asking first whether the agents running on other accounts go too (#5820). The menu may close meanwhile.
  Future<void> _use(
    AccountsComputer computer,
    EngineAccounts engine,
    EngineAccount account,
  ) async {
    setState(() => _refused = null);
    final accounts = widget.accounts, count = engine.toMove(account).length;
    final way = count == 0
        ? MoveWay.newOnly
        : await askUse(context, accounts, computer.name, account, count);
    if (way == null) return;
    final error =
        await accounts.use(computer.id, account) ??
        (way == MoveWay.newOnly
            ? null
            : await accounts.move(computer.id, account));
    if (error == null) return;
    if (!mounted) return widget.onRefused(error);
    setState(() => _refused = (account.engine, error));
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: Listenable.merge([
      widget.accounts,
      widget.subscriptions,
      paneListClock,
    ]),
    builder: (context, _) {
      grid.AppTheme.watch(context);
      final now = paneListClock.now();
      final computer = widget.accounts.thisComputer;
      final engines = widget.accounts.here;
      return SingleChildScrollView(
        key: const ValueKey('accounts-menu'),
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (computer == null || engines.isEmpty)
              ..._readings()
            else
              for (final engine in engines)
                if (_asks(engine.engine.name))
                  ..._accounts(computer, engine, now),
            const AppMenuDivider(),
            paneMenuItem(
              onTap: widget.onManage,
              child: const PaneMenuRow(selected: false, title: kManageAccounts),
            ),
          ],
        ),
      );
    },
  );

  List<Widget> _accounts(
    AccountsComputer computer,
    EngineAccounts engine,
    DateTime now,
  ) => [
    paneMenuHeader(engine.engine.label),
    for (final account in engine.accounts) ...[
      KeyedSubtree(
        key: ValueKey('accounts-menu:${account.id}'),
        child: _account(
          computer,
          engine,
          account,
          _signedOutHere(engine.engine, account, now) ??
              usageLine(account, widget.accounts.usageOf(account), now),
        ),
      ),
      if (engine.moving case final moving? when moving.to == account.id)
        Padding(
          padding: const EdgeInsets.symmetric(
            horizontal: kPaneMenuInset + kPaneMenuRowPadding,
          ),
          child: MoveProgress(
            moving: moving,
            to: accountName(account),
            engine: engine,
            nameOf: (agentId) =>
                widget.accounts.agentNameOf(computer.id, agentId),
            onStop: () => unawaited(
              widget.accounts.stopMoving(computer.id, engine.engine),
            ),
          ),
        ),
    ],
    for (final account in engine.notHere)
      paneMenuItem(
        onTap: () => widget.onSignIn((
          computer: computer,
          engine: engine.engine,
          account: account,
        )),
        child: PaneMenuRow(
          selected: false,
          title: signInOnLine(account, computer.name),
          subtitle: switch (_elsewhere(engine.engine, account.key)) {
            final joined? => usageLine(joined.account, joined.usage, now),
            null => null,
          },
        ),
      ),
    if (_refused case (final of, final error) when of == engine.engine)
      Semantics(
        liveRegion: true,
        child: Padding(
          padding: const EdgeInsets.symmetric(
            horizontal: kPaneMenuInset + kPaneMenuRowPadding,
            vertical: 5,
          ),
          child: Text(
            error,
            style: grid.AppType.body(
              color: Theme.of(context).colorScheme.error,
            ),
          ),
        ),
      ),
  ];

  /// The account [key] of [engine] as the person's other computers have it, with its newest reading.
  JoinedAccount? _elsewhere(AccountEngine engine, String key) => [
    for (final each in widget.accounts.everywhere ?? const <JoinedEngine>[])
      if (each.engine == engine)
        for (final group in each.accounts) ...group,
  ].where((each) => each.account.key == key).firstOrNull;

  /// For [account], signed out here but in on another of the person's computers, where it is and the footer's figure of it,
  /// with no reset, so that it fits one line. Null for any other, and for the one new agents use here, which has no figure.
  String? _signedOutHere(
    AccountEngine engine,
    EngineAccount account,
    DateTime now,
  ) {
    if (account.state != AccountState.signedOut || account.inUse) return null;
    final key = account.key;
    final joined = key == null ? null : _elsewhere(engine, key);
    // Its figure is from where it is signed in, as the footer has it.
    if (joined == null || joined.account.state != AccountState.signedIn) {
      return null;
    }
    final figure = WorkspaceSubscriptionAccount.of(
      joined.account,
      id: account.id,
      name: joined.name,
      about: const [],
      usageOf: (_) => joined.usage,
      now: now,
    ).figure;
    return [
      'Signed out here',
      if (WorkspaceSubscriptionAccount.isPercent(figure))
        '$figure used'
      else if (figure == kLimitedFigure)
        figure,
    ].join(' · ');
  }

  Widget _account(
    AccountsComputer computer,
    EngineAccounts engine,
    EngineAccount account,
    String? usage,
  ) {
    if (!account.inUse && account.canUse) {
      return paneMenuItem(
        onTap: () => unawaited(_use(computer, engine, account)),
        child: PaneMenuRow(
          selected: false,
          title: useHereLine(account),
          subtitle: usage,
        ),
      );
    }
    return Semantics(
      selected: account.inUse,
      child: _Stated(
        leading: account.inUse ? const _InUse() : null,
        title: accountTitle(account),
        subtitle: usage,
      ),
    );
  }

  List<Widget> _readings() {
    final readings = WorkspaceSubscriptionUsage.fromRows(
      widget.subscriptions.rows,
    ).accounts.where((each) => _asks(each.engine)).toList();
    return [
      for (final (i, reading) in readings.indexed) ...[
        if (i == 0 || readings[i - 1].engine != reading.engine)
          paneMenuHeader(reading.name),
        _Stated(title: reading.said, subtitle: reading.email),
      ],
    ];
  }
}

/// A row that says something and offers nothing: no hover, no tap.
class _Stated extends StatelessWidget {
  const _Stated({required this.title, this.leading, this.subtitle});

  final String title;
  final Widget? leading;
  final String? subtitle;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(horizontal: kPaneMenuInset),
    child: PaneMenuRow(
      selected: false,
      leading: leading,
      title: title,
      subtitle: subtitle,
    ),
  );
}

class _InUse extends StatelessWidget {
  const _InUse();

  @override
  Widget build(BuildContext context) => ExcludeSemantics(
    child: Text('●', style: grid.AppType.body(color: grid.AppPalette.accent)),
  );
}
