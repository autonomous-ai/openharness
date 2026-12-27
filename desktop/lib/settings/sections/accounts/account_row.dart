import 'package:flutter/material.dart';

import '../../../accounts/account_lines.dart';
import '../../../accounts/accounts_models.dart';
import '../../../shared/theme/app_icons.dart';
import '../../../shared/theme/app_theme.dart';
import '../../../shared/widgets/app_icon_button.dart';
import '../../../shared/widgets/setting_row.dart';
import '../usage_panels.dart';

/// One account folder of a computer: which account, what is used of it or why that isn't known, and what to do.
class AccountRow extends StatefulWidget {
  const AccountRow({
    super.key,
    required this.account,
    required this.usage,
    required this.now,
    required this.onRefresh,
    this.handle,
    this.sameAs,
    this.onDismiss,
    this.onSignIn,
    this.menu,
    this.below,
    this.adding = false,
  });

  final EngineAccount account;

  /// The account's newest reading on any computer.
  final AccountUsage? usage;
  final DateTime now;
  final Future<void> Function() onRefresh;

  /// What drags the row. Null: it keeps its place.
  final Widget? handle;

  /// The account in the list that this one is too.
  final EngineAccount? sameAs;

  /// Takes the [sameAs] line away for good. Null: it stays.
  final VoidCallback? onDismiss;

  /// Signs in to it; offered while it is signed out. Null: nothing is drawn for it, nor for [menu].
  final VoidCallback? onSignIn;
  final Widget? menu;

  /// Drawn under the row: Move all's progress to it (#5820).
  final Widget? below;

  /// An account is being added, and no sign-in starts meanwhile.
  final bool adding;

  @override
  State<AccountRow> createState() => _AccountRowState();
}

class _AccountRowState extends State<AccountRow> {
  bool _refreshing = false;

  Future<void> _refresh() async {
    setState(() => _refreshing = true);
    await widget.onRefresh();
    if (mounted) setState(() => _refreshing = false);
  }

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    final account = widget.account, sameAs = widget.sameAs;
    final signIn = account.state == AccountState.signedOut
        ? widget.onSignIn
        : null;
    return _Row(
      handle: widget.handle,
      title: accountTitle(account),
      active: account.inUse,
      detail: switch ([if (account.paused) kPaused, ?identityLine(account)]) {
        final said when said.isEmpty => null,
        final said => said.join(' · '),
      },
      line: usageLine(account, widget.usage, widget.now),
      limited:
          account.state == AccountState.signedIn &&
          isLimited(account, widget.usage, widget.now),
      used: account.state == AccountState.signedIn
          ? widget.usage?.shown(widget.now)?.usedPercent
          : null,
      actions: [
        if (signIn != null)
          _SignIn(widget.adding ? null : signIn)
        else
          AppIconButton(
            icon: AppIcons.refreshCw,
            tooltip: refreshLabel(account),
            spinning: _refreshing,
            onPressed: _refresh,
          ),
        ?widget.menu,
      ],
      footer: sameAs == null && widget.below == null
          ? null
          : Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                if (sameAs != null)
                  Wrap(
                    spacing: AppDesktop.controlGap,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      Text(
                        sameAccountLine(sameAs),
                        style: AppType.caption(color: AppPalette.textSecondary),
                      ),
                      if (widget.onDismiss case final dismiss?)
                        TextButton(
                          onPressed: dismiss,
                          child: const Text(kDismiss),
                        ),
                    ],
                  ),
                ?widget.below,
              ],
            ),
    );
  }
}

/// An account signed in on another computer only: what to do for it to be on [computer] too.
class AccountElsewhereRow extends StatelessWidget {
  const AccountElsewhereRow({
    super.key,
    required this.account,
    required this.computer,
    this.onSignIn,
    this.adding = false,
  });

  final AccountElsewhere account;
  final String computer;
  final VoidCallback? onSignIn;
  final bool adding;

  @override
  Widget build(BuildContext context) => _Row(
    title: elsewhereTitle(account),
    detail: account.paused ? kPaused : null,
    line: signInOnLine(account, computer),
    actions: [if (onSignIn case final signIn?) _SignIn(adding ? null : signIn)],
  );
}

class _SignIn extends StatelessWidget {
  const _SignIn(this.onPressed);

  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) =>
      OutlinedButton(onPressed: onPressed, child: const Text(kSignIn));
}

class _Row extends StatelessWidget {
  const _Row({
    required this.title,
    required this.line,
    required this.actions,
    this.handle,
    this.active = false,
    this.detail,
    this.limited = false,
    this.used,
    this.footer,
  });

  final Widget? handle, footer;
  final String title;
  final String? detail, line;
  final bool active, limited;

  /// Percent, for the bar. Null: none is drawn.
  final double? used;
  final List<Widget> actions;

  /// Of the usage and the buttons after it, so that they stand in columns.
  static const double _controlSpace = 300;

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    final used = this.used;
    return Padding(
      padding: const EdgeInsets.only(bottom: AppDesktop.controlGap),
      child: Row(
        children: [
          SizedBox(width: 24, child: handle),
          Expanded(
            child: SettingRow(
              title: title,
              badge: active ? kActive : null,
              badgeColor: AppPalette.online,
              detail: detail,
              raised: true,
              controlSpace: _controlSpace,
              control: ConstrainedBox(
                constraints: BoxConstraints(
                  maxWidth: MediaQuery.textScalerOf(context)
                      .scale(_controlSpace),
                ),
                child: Row(
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          if (line case final line?)
                            Text(
                              line,
                              style: AppType.caption(
                                color: limited
                                    ? AppPalette.usageCritical
                                    : AppPalette.textSecondary,
                                fontFeatures: AppFont.tabularFigures,
                              ),
                            ),
                          if (used != null) ...[
                            const SizedBox(height: 6),
                            UsageBar(share: used / 100),
                          ],
                        ],
                      ),
                    ),
                    for (final action in actions) ...[
                      const SizedBox(width: AppDesktop.controlGap),
                      action,
                    ],
                  ],
                ),
              ),
              footer: footer,
            ),
          ),
        ],
      ),
    );
  }
}

/// Move all's progress to one account, with Stop, and once it ended what it came to: each agent that stayed and why, in
/// its tooltip (#5820).
class MoveProgress extends StatelessWidget {
  const MoveProgress({
    super.key,
    required this.moving,
    required this.to,
    required this.engine,
    required this.nameOf,
    required this.onStop,
  });

  final MoveAll moving;

  /// The account's name.
  final String to;

  /// The accounts of the engine it moves, which name the one an agent is back on.
  final EngineAccounts engine;
  final String? Function(String agentId) nameOf;
  final VoidCallback onStop;

  String? _named(String? id) =>
      switch (engine.accounts.where((each) => each.id == id).firstOrNull) {
        final account? => accountName(account),
        null => null,
      };

  @override
  Widget build(BuildContext context) {
    final style = AppType.caption(
      color: AppPalette.textSecondary,
      fontFeatures: AppFont.tabularFigures,
    );
    if (!moving.ended) {
      return Wrap(
        spacing: AppDesktop.controlGap,
        crossAxisAlignment: WrapCrossAlignment.center,
        children: [
          Semantics(
            liveRegion: true,
            child: Text(movingLeft(moving.left), style: style),
          ),
          TextButton(onPressed: onStop, child: const Text(kStop)),
        ],
      );
    }
    final line = Text(
      movedLine(moving.moved.length, moving.stayed.length),
      style: style,
    );
    if (moving.stayed.isEmpty) return line;
    return Tooltip(
      message: [
        for (final (:agentId, :why, :from) in moving.stayed)
          '${nameOf(agentId) ?? kAnAgent}: ${stayedWhy(why, to, engine: engine.engine, back: _named(from))}',
      ].join('\n'),
      child: line,
    );
  }
}
