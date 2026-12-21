import 'package:flutter/material.dart';

import '../accounts/account_lines.dart';
import '../accounts/accounts_controller.dart';
import '../accounts/accounts_models.dart';
import '../shared/theme/app_theme.dart' as grid;
import '../shared/theme/status_line_style.dart';
import '../shared/theme/workspace_bar_style.dart';
import '../usage/usage_window.dart';
import 'engine_identity.dart';
import 'workspace_bar_control.dart';

enum WorkspaceUsageTone { normal, low, exhausted }

/// One control of the strip: an engine's account in use here, or one account of the computers' reports.
class WorkspaceSubscriptionAccount {
  const WorkspaceSubscriptionAccount({
    required this.id,
    required this.engine,
    required this.name,
    required this.figure,
    required this.tone,
    this.email,
    this.about = const [],
    this.used,
    this.note,
    this.limits = const [],
  });

  /// Names nobody: it is a key and goes to the native bar.
  final String id;
  final String engine, name, figure;
  final WorkspaceUsageTone tone;

  /// For the account's owner alone.
  final String? email;

  /// Whose it is and where it was read.
  final List<String> about;

  /// `73% used`, or null when that is not known.
  final String? used;

  /// What else there is to say of it, or why its usage is not known.
  final String? note;

  /// Each limit with its age, once it is an old figure, and its reset.
  final List<String> limits;

  /// What is used of [account] as of [now], its newest reading by [usageOf]: what the control names it, [name], and
  /// whose it is, [about].
  factory WorkspaceSubscriptionAccount.of(
    EngineAccount account, {
    required String id,
    required String name,
    required List<String> about,
    required AccountUsage? Function(EngineAccount account) usageOf,
    required DateTime now,
  }) {
    // What was read before it was signed out is no figure of it now.
    final signedIn = account.state == AccountState.signedIn;
    final usage = signedIn ? usageOf(account) : null;
    final shown = usage?.shown(now), used = shown?.usedPercent;
    final age = shown == null ? null : oldAge(shown.at, now);
    final limited = signedIn && isLimited(account, now);
    return WorkspaceSubscriptionAccount(
      id: id,
      engine: account.engine.name,
      name: name,
      figure: [WorkspaceSubscriptionUsage._figure(used), ?age].join(' · '),
      tone: limited
          ? WorkspaceUsageTone.exhausted
          : WorkspaceSubscriptionUsage._tone(used),
      about: about,
      note: account.state == AccountState.missing
          ? folderGoneLine(account.name, account.number)
          : usageLine(account, usage, now) ?? kUsageUnavailable,
      limits: [
        // An old one's line says it itself.
        if (shown != null && age == null) ?readAgeLine(shown.at, now),
        for (final window in usage?.current(now) ?? const <AccountWindow>[])
          windowUsedLine(window, now, at: window.at),
      ],
    );
  }

  /// The figure while nothing is read.
  static const unknown = '—';

  String get said => [?used, ?note].join(' · ');
  String get detail =>
      [name, ...about, if (said.isNotEmpty) said, ...limits].join('\n');

  Color ink(Color foreground, Color surface) =>
      statusLineInkOnSurface(switch (tone) {
        WorkspaceUsageTone.normal => foreground,
        WorkspaceUsageTone.low => grid.AppPalette.usageLow,
        WorkspaceUsageTone.exhausted => grid.AppPalette.usageCritical,
      }, surface);

  Map<String, Object?> native(Color foreground, Color surface, bool enabled) =>
      {
        'text': figure,
        'label': detail,
        'detail': detail,
        'field': id,
        'paneId': 0,
        'iconEngine': engine,
        'iconAsset': engineIdentity(engine).asset,
        if (engine == 'claude')
          'iconColor':
              (grid.AppTheme.isDark
                      ? const Color(0xffcc7c5e)
                      : const Color(0xffc2633f))
                  .toARGB32(),
        'interactive': enabled,
        'segments': [
          {'text': figure, 'foreground': ink(foreground, surface).toARGB32()},
        ],
      };
}

/// What is used of the subscriptions. Unknown readings never become 0% or 100%.
class WorkspaceSubscriptionUsage {
  const WorkspaceSubscriptionUsage._(this.accounts);

  /// What is used of the accounts in use on this computer, or, while it has told none, of every one in [rows].
  factory WorkspaceSubscriptionUsage.of(
    AccountsController accounts,
    List<Map<String, Object?>> rows,
    DateTime now,
  ) {
    final here = accounts.here;
    return here.isEmpty
        ? WorkspaceSubscriptionUsage.fromRows(rows)
        : WorkspaceSubscriptionUsage.fromAccounts(
            here,
            usageOf: accounts.usageOf,
            now: now,
          );
  }

  final List<WorkspaceSubscriptionAccount> accounts;

  String get text => accounts.isEmpty
      ? 'Subscriptions'
      : accounts
            .map((a) => '${a.name} ${a.figure}')
            .join(workspaceBarGroupSeparator);
  String get detail => accounts.map((a) => a.detail).join('\n\n');

  List<({String text, WorkspaceUsageTone tone})> get segments => [
    for (final (index, account) in accounts.indexed) ...[
      (
        text: '${index == 0 ? '' : workspaceBarGroupSeparator}${account.name} ',
        tone: WorkspaceUsageTone.normal,
      ),
      (text: account.figure, tone: account.tone),
    ],
  ];

  List<StatusLinePaintSegment> paintSegments({
    required Color foreground,
    required Color surface,
  }) => [
    for (final (index, account) in accounts.indexed) ...[
      StatusLinePaintSegment(
        '${index == 0 ? '' : workspaceBarGroupSeparator}${account.name} ',
        statusLineInkOnSurface(foreground, surface),
        null,
      ),
      StatusLinePaintSegment(
        account.figure,
        account.ink(foreground, surface),
        null,
      ),
    ],
  ];

  factory WorkspaceSubscriptionUsage.fromAccounts(
    List<EngineAccounts> engines, {
    required AccountUsage? Function(EngineAccount account) usageOf,
    required DateTime now,
  }) {
    final accounts = <WorkspaceSubscriptionAccount>[];
    for (final engine in engines) {
      final account = engine.accounts.where((each) => each.inUse).firstOrNull;
      if (account == null) continue;
      // Agents don't start on it: what it has used elsewhere says nothing here.
      final gone = account.state == AccountState.missing;
      // Nobody is signed in to it here.
      if (!gone && !engine.accounts.any((each) => each.hasLogin)) continue;
      accounts.add(
        WorkspaceSubscriptionAccount.of(
          account,
          id: engine.engine.name,
          name: engine.engine.label,
          about: [if (!gone) accountName(account)],
          usageOf: usageOf,
          now: now,
        ),
      );
    }
    return WorkspaceSubscriptionUsage._(List.unmodifiable(accounts));
  }

  factory WorkspaceSubscriptionUsage.fromRows(List<Map<String, Object?>> rows) {
    final accounts = <WorkspaceSubscriptionAccount>[];
    final positions = <String, int>{};
    for (final row in rows) {
      if (row['status'] == 'Not signed in') continue;
      final engine = row['engine'] as String? ?? '';
      final email = row['account'] as String? ?? '';
      final position = positions.update(
        engine,
        (position) => position + 1,
        ifAbsent: () => 0,
      );
      final percent = row['usedPercent'];
      final used = percent is num && percent.isFinite
          ? percent.clamp(0, 100).toDouble()
          : null;
      final tone = _tone(used);
      final locations = [
        if (row['local'] == true) 'This computer',
        if (row['machines'] case final List machines)
          ...machines.whereType<String>(),
      ];
      accounts.add(
        WorkspaceSubscriptionAccount(
          id: '$engine:$position',
          engine: engine,
          name:
              AccountEngine.values
                  .where((each) => each.name == engine)
                  .firstOrNull
                  ?.label ??
              row['title'] as String? ??
              'Subscription',
          figure: _figure(used),
          tone: tone,
          email: email.isEmpty ? null : email,
          about: [
            if (email.isNotEmpty) 'Account: $email',
            if (locations.isNotEmpty) 'On: ${locations.join(', ')}',
          ],
          used: used == null ? null : '${_figure(used)} used',
          note: used == null
              ? row['status'] as String? ?? kUsageUnavailable
              : used >= 100
              ? 'Limit reached'
              : switch (tone) {
                  WorkspaceUsageTone.exhausted => 'Nearly at limit',
                  WorkspaceUsageTone.low => 'Running low',
                  WorkspaceUsageTone.normal => null,
                },
          limits: [
            if (row['usedDetails'] case final List details)
              ...details.whereType<String>(),
          ],
        ),
      );
    }
    return WorkspaceSubscriptionUsage._(List.unmodifiable(accounts));
  }

  static String _figure(double? used) =>
      used == null ? WorkspaceSubscriptionAccount.unknown : percentUsed(used);

  /// By the percent as it is said, so that one figure has one colour.
  static WorkspaceUsageTone _tone(double? used) => switch (used?.round()) {
    null || < 80 => WorkspaceUsageTone.normal,
    < 95 => WorkspaceUsageTone.low,
    _ => WorkspaceUsageTone.exhausted,
  };
}

/// Whole account controls, with +N for overflow instead of clipped percentages.
class WorkspaceSubscriptionStrip extends StatelessWidget {
  const WorkspaceSubscriptionStrip({
    super.key,
    required this.usage,
    required this.foreground,
    required this.surface,
    required this.onOpen,
  });
  final WorkspaceSubscriptionUsage usage;
  final Color foreground, surface;

  /// [id]: the account of [control], or null for the ones that don't fit.
  final void Function(String? id, BuildContext control)? onOpen;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, constraints) {
      final cell = workspaceBarCellSizeOf(context);
      final height = workspaceBarControlHeight(context);
      final iconSize = MediaQuery.textScalerOf(context).scale(14);
      double textWidth(String text) =>
          workspaceBarTextSizeOf(context, text).width;
      final widths = [
        for (final account in usage.accounts)
          cell.width * 3 + iconSize + textWidth(account.figure),
      ];
      var count = widths.length;
      var width = widths.fold(0.0, (a, b) => a + b);
      while (count > 0 &&
          width +
                  (count < widths.length
                      ? textWidth('+${widths.length - count}') + cell.width * 2
                      : 0) >
              constraints.maxWidth) {
        width -= widths[--count];
      }
      return Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          for (var i = 0; i < count; i++)
            SizedBox(
              width: widths[i],
              height: height,
              child: Builder(
                builder: (control) => WorkspaceBarControl(
                  key: ValueKey(
                    'workspace-subscription:${usage.accounts[i].id}',
                  ),
                  label: usage.accounts[i].detail,
                  tooltip: usage.accounts[i].detail,
                  onPressed: onOpen == null
                      ? null
                      : () => onOpen!(usage.accounts[i].id, control),
                  builder: (context, emphasized) => Padding(
                    padding: EdgeInsets.symmetric(horizontal: cell.width),
                    child: Row(
                      children: [
                        EngineMark(
                          engine: usage.accounts[i].engine,
                          size: iconSize,
                        ),
                        SizedBox(width: cell.width),
                        Text(
                          usage.accounts[i].figure,
                          style: workspaceBarTextStyle(
                            color: usage.accounts[i].ink(foreground, surface),
                            emphasized: emphasized,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          if (count < widths.length)
            Flexible(
              child: Builder(
                builder: (control) => WorkspaceBarControl(
                  key: const ValueKey('workspace-subscriptions-overflow'),
                  label: '${widths.length - count} more subscriptions',
                  tooltip: usage.accounts
                      .skip(count)
                      .map((a) => a.detail)
                      .join('\n\n'),
                  onPressed: onOpen == null
                      ? null
                      : () => onOpen!(null, control),
                  builder: (context, emphasized) => Padding(
                    padding: EdgeInsets.symmetric(horizontal: cell.width),
                    child: SizedBox(
                      height: height,
                      child: Center(
                        widthFactor: 1,
                        child: Text(
                          '+${widths.length - count}',
                          maxLines: 1,
                          style: workspaceBarTextStyle(
                            color: foreground,
                            emphasized: emphasized,
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
        ],
      );
    },
  );
}
