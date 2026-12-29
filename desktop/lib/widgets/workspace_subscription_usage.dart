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

/// What the status bar says of an account a spent limit stops, in place of its figure (#6267).
const kLimitedFigure = 'Limited';

/// What is used of one account of the engine, in a control of several: its percent and colour, what a screen reader
/// hears of it, `Work, 61% used`, and its tooltip, `Work · 61% used · resets in 3h`.
typedef WorkspaceUsageFigure = ({
  String figure,
  WorkspaceUsageTone tone,
  String label,
  String tooltip,
});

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
    this.read,
    this.limits = const [],
    this.perAccount = const [],
    this.unshown = const [],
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

  /// How old its figure is, `Read 2h ago`, from 2 minutes: the one place that says it (#6267).
  final String? read;

  /// How old its figure is, then each limit with its reset. With [others], one line for each account, and its [read].
  final List<String> limits;

  /// This computer's accounts of the engine, the one in use first, then in the order of Settings ▸ Accounts; none where
  /// it has one.
  final List<WorkspaceUsageFigure> perAccount;

  /// The ones past [maxFigures]: `+N`.
  final List<WorkspaceUsageFigure> unshown;

  /// Its other accounts, after the one in use.
  Iterable<WorkspaceUsageFigure> get others => perAccount.skip(1);

  /// How many more accounts it has than [maxFigures].
  int get more => unshown.length;

  /// The most figures a control shows.
  static const maxFigures = 4;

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
    final limited = signedIn && isLimited(account, usage, now);
    final read = shown == null ? null : readAgeLine(shown.at, now);
    return WorkspaceSubscriptionAccount(
      id: id,
      engine: account.engine.name,
      name: name,
      // A stopped account says so in place of its week's figure, however low that is (#6267).
      figure: limited
          ? kLimitedFigure
          : WorkspaceSubscriptionUsage._figure(used),
      tone: limited
          ? WorkspaceUsageTone.exhausted
          : WorkspaceSubscriptionUsage._tone(used),
      about: about,
      note: account.state == AccountState.missing
          ? folderGoneLine(account.name, account.number)
          : usageLine(account, usage, now) ?? kUsageUnavailable,
      read: read,
      limits: [
        ?read,
        for (final window in usage?.current(now) ?? const <AccountWindow>[])
          windowUsedLine(window, now),
      ],
    );
  }

  /// The figure while nothing is read.
  static const unknown = '—';

  /// Whether [figure] is a percent, which a screen reader hears as `65% used`; not [unknown] or [kLimitedFigure].
  static bool isPercent(String figure) =>
      figure != unknown && figure != kLimitedFigure;

  String get said => [?used, ?note].join(' · ');
  String get detail =>
      [name, ...about, if (said.isNotEmpty) said, ...limits].join('\n');

  Color ink(Color foreground, Color surface) => _ink(tone, foreground, surface);

  static Color _ink(WorkspaceUsageTone tone, Color foreground, Color surface) =>
      statusLineInkOnSurface(switch (tone) {
        WorkspaceUsageTone.normal => foreground,
        WorkspaceUsageTone.low => grid.AppPalette.usageLow,
        WorkspaceUsageTone.exhausted => grid.AppPalette.usageCritical,
      }, surface);

  /// The figures as the bar draws them: the account in use in the bar's ink, the others quieter after ` · `, then
  /// `+N`. All but the first are left out where there is no room for them.
  List<StatusLinePaintSegment> paint(Color foreground, Color surface) {
    final quiet = statusLineInkOnSurface(
      Color.lerp(surface, foreground, .55)!,
      surface,
    );
    // The engine is said with the first, as its mark is drawn with it.
    final first = perAccount.firstOrNull;
    return [
      StatusLinePaintSegment(
        figure,
        ink(foreground, surface),
        null,
        tooltip: first == null ? null : '$name\n${first.tooltip}',
        label: first == null ? null : '$name: ${first.label}',
      ),
      for (final other in others)
        for (final text in [' · ', other.figure])
          StatusLinePaintSegment(
            text,
            text == ' · ' ? quiet : _ink(other.tone, quiet, surface),
            null,
            dropsFirst: true,
            tooltip: other.tooltip,
            label: other.label,
          ),
      if (more > 0)
        StatusLinePaintSegment(
          ' +$more',
          quiet,
          null,
          dropsFirst: true,
          tooltip: unshown.map((each) => each.tooltip).join('\n'),
          label: '$more more: ${unshown.map((each) => each.label).join('; ')}',
        ),
    ];
  }

  /// Every figure, as [paint] draws them with room.
  String get figures =>
      [figure, for (final other in others) other.figure].join(' · ') +
      (more > 0 ? ' +$more' : '');

  Map<String, Object?> native(Color foreground, Color surface, bool enabled) =>
      {
        'text': figures,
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
          for (final segment in paint(foreground, surface)) segment.toJson(),
        ],
      };
}

/// What is used of the subscriptions. Unknown readings never become 0% or 100%.
class WorkspaceSubscriptionUsage {
  const WorkspaceSubscriptionUsage._(this.accounts);

  /// What is used of the accounts of all the person's own computers, each once ([AccountsController.everywhere]), or,
  /// while none of them has told its accounts, of every one in [rows].
  factory WorkspaceSubscriptionUsage.of(
    AccountsController accounts,
    List<Map<String, Object?>> rows,
    DateTime now,
  ) => switch (accounts.everywhere) {
    final joined? => WorkspaceSubscriptionUsage.fromJoined(joined, now: now),
    null => WorkspaceSubscriptionUsage.fromRows(rows),
  };

  final List<WorkspaceSubscriptionAccount> accounts;

  String get text => accounts.isEmpty
      ? 'Subscriptions'
      : accounts
            .map((a) => '${a.name} ${a.figures}')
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

  factory WorkspaceSubscriptionUsage.fromJoined(
    List<JoinedEngine> engines, {
    required DateTime now,
  }) {
    final accounts = <WorkspaceSubscriptionAccount>[];
    for (final (:engine, accounts: groups) in engines) {
      WorkspaceSubscriptionAccount of(
        JoinedAccount each, {
        String? id,
        String? name,
        List<String> about = const [],
      }) => WorkspaceSubscriptionAccount.of(
        each.account,
        id: id ?? each.account.id,
        name: name ?? each.name,
        about: about,
        usageOf: (_) => each.usage,
        now: now,
      );
      final first = groups.first.first, account = first.account;
      // Agents don't start on it: what it has used elsewhere says nothing here, and its folder being gone is all there is
      // to say of it. The engine's other accounts follow it as in any control, while somebody is signed in to one.
      final gone = first.inUse && account.state == AccountState.missing;
      if (gone &&
          groups.every(
            (group) => group.every(
              (each) => identical(each, first) || each.on.isEmpty,
            ),
          )) {
        accounts.add(of(first, id: engine.name, name: engine.label));
        continue;
      }
      if (groups.length == 1 && groups.single.length == 1) {
        accounts.add(
          of(
            first,
            id: engine.name,
            name: engine.label,
            about: [first.name, ..._where(first)],
          ),
        );
        continue;
      }
      final shown = [
        for (final group in groups)
          [
            for (final each in _inOrder(group, now))
              (
                joined: each,
                figure: of(each),
                // Of one person's several, each with what Settings says of it beside its name: never the email.
                title: gone && identical(each, first)
                    ? null
                    : group.length == 1
                    ? each.name
                    : [each.name, ?_about(each.account)].join(' · '),
              ),
          ],
      ];
      // Named as its row is, with what its row says of it, and of each other account of its person.
      WorkspaceUsageFigure named(List<_Shown> group) {
        final (:figure, :title, joined: _) = group.first;
        return (
          figure: figure.figure,
          tone: figure.tone,
          label: title == null
              ? figure.note!
              : '${figure.name}, ${WorkspaceSubscriptionAccount.isPercent(figure.figure) ? '${figure.figure} used' : figure.note}',
          tooltip: [for (final each in group) ..._lines(each, ' · ')]
              .join('\n'),
        );
      }

      final figure = shown.first.first.figure;
      accounts.add(
        WorkspaceSubscriptionAccount(
          id: engine.name,
          engine: engine.name,
          name: engine.label,
          figure: figure.figure,
          tone: figure.tone,
          limits: [
            for (final group in shown)
              for (final each in group) ..._lines(each, ' — '),
          ],
          perAccount: [
            for (final group in shown.take(
              WorkspaceSubscriptionAccount.maxFigures,
            ))
              named(group),
          ],
          unshown: [
            for (final group in shown.skip(
              WorkspaceSubscriptionAccount.maxFigures,
            ))
              named(group),
          ],
        ),
      );
    }
    return WorkspaceSubscriptionUsage._(List.unmodifiable(accounts));
  }

  /// What a control says of [shown]: its title and note with [between] them, how old its figure is, and where it is; only
  /// the note of one with no title.
  static List<String> _lines(_Shown shown, String between) {
    final (:joined, :figure, :title) = shown;
    if (title == null) return [?figure.note];
    return ['$title$between${figure.note}', ?figure.read, ..._where(joined)];
  }

  /// [group], one person's accounts, the figure's first: the one new agents use here, else the most used as of [now].
  static List<JoinedAccount> _inOrder(List<JoinedAccount> group, DateTime now) {
    if (group.length == 1) return group;
    double used(JoinedAccount each) {
      final account = each.account;
      if (each.inUse) return double.infinity;
      if (account.state != AccountState.signedIn) return -1;
      // A stopped one is the most used, whatever its week says (#6267).
      if (isLimited(account, each.usage, now)) return 100.5;
      return each.usage?.shown(now)?.usedPercent ?? -1;
    }

    final first = group.reduce((a, b) => used(b) > used(a) ? b : a);
    return [
      first,
      for (final each in group)
        if (!identical(each, first)) each,
    ];
  }

  /// What Settings says of [account] beside its name, but its email: its organization, else its plan.
  static String? _about(EngineAccount account) {
    final plan = account.plan;
    return account.organization ??
        (plan == null ? null : plan[0].toUpperCase() + plan.substring(1));
  }

  /// Where [account] is, in one line: the computers it is signed in on, where one is not this one. One only other
  /// computers have, named System default as each of them has it, says so of them, as its name alone would say this one.
  static List<String> _where(JoinedAccount account) => [
    if (account.onElsewhere)
      !account.here && account.name == kSystemDefault
          ? '$kSystemDefault on ${account.on.join(', ')}'
          : 'On: ${account.on.join(', ')}',
  ];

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
      // A stopped account says so in place of its week's figure (#6267).
      final limited = row['limited'] == true;
      final tone = limited ? WorkspaceUsageTone.exhausted : _tone(used);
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
          figure: limited ? kLimitedFigure : _figure(used),
          tone: tone,
          email: email.isEmpty ? null : email,
          about: [
            if (email.isNotEmpty) 'Account: $email',
            if (locations.isNotEmpty) 'On: ${locations.join(', ')}',
          ],
          used: used == null ? null : '${_figure(used)} used',
          note: used == null || limited
              ? row['status'] as String? ?? kUsageUnavailable
              : used >= 100
              ? 'Limit reached'
              : switch (tone) {
                  WorkspaceUsageTone.exhausted => 'Nearly at limit',
                  WorkspaceUsageTone.low => 'Running low',
                  WorkspaceUsageTone.normal => null,
                },
          limits: [
            if (row['details'] case final List details)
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

/// One account of a figure, with what its control says of it and what it is called there; no title: the account in use
/// here whose folder is gone, of which its note says it all.
typedef _Shown = ({
  JoinedAccount joined,
  WorkspaceSubscriptionAccount figure,
  String? title,
});

typedef _Part = ({
  List<StatusLinePaintSegment> segments,
  String label,
  String tooltip,
});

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
      double widthOf(String figures) =>
          cell.width * 3 + iconSize + textWidth(figures);
      final full = [
        for (final account in usage.accounts) widthOf(account.figures),
      ];
      // Where every figure has no room, each engine keeps its first alone; then engines go under +N.
      final narrow =
          full.fold(0.0, (a, b) => a + b) > constraints.maxWidth &&
          usage.accounts.any((account) => account.figures != account.figure);
      final widths = narrow
          ? [for (final account in usage.accounts) widthOf(account.figure)]
          : full;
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
              key: ValueKey('workspace-subscription:${usage.accounts[i].id}'),
              width: widths[i],
              height: height,
              child: Builder(
                builder: (control) {
                  final account = usage.accounts[i];
                  final parts = _parts(account, narrow: narrow);
                  return Row(
                    children: [
                      for (final (index, part) in parts.indexed)
                        _part(
                          part,
                          // The mark and the gutters go with the figures at the ends: no gap says nothing.
                          first: index == 0 ? account.engine : null,
                          last: index == parts.length - 1,
                          cell: cell,
                          iconSize: iconSize,
                          onPressed: onOpen == null
                              ? null
                              : () => onOpen!(account.id, control),
                        ),
                    ],
                  );
                },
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

  /// What [account]'s control draws, in parts that each say whose they are: one for each figure where it has several,
  /// each ` · ` with the figure after it; else one, which says it all. Those [narrow] leaves out go with their words.
  List<_Part> _parts(
    WorkspaceSubscriptionAccount account, {
    required bool narrow,
  }) {
    final parts = <_Part>[];
    for (final segment in account.paint(foreground, surface)) {
      if (narrow && segment.dropsFirst) continue;
      final last = parts.lastOrNull;
      if (last != null && last.tooltip == (segment.tooltip ?? account.detail)) {
        last.segments.add(segment);
      } else {
        parts.add((
          segments: [segment],
          label: segment.label ?? account.detail,
          tooltip: segment.tooltip ?? account.detail,
        ));
      }
    }
    return parts;
  }

  Widget _part(
    _Part part, {
    required String? first,
    required bool last,
    required Size cell,
    required double iconSize,
    required VoidCallback? onPressed,
  }) {
    final control = WorkspaceBarControl(
      label: part.label,
      tooltip: part.tooltip,
      hint: part.tooltip == part.label ? null : part.tooltip,
      onPressed: onPressed,
      builder: (context, emphasized) => Padding(
        padding: EdgeInsets.only(
          left: first == null ? 0 : cell.width,
          right: last ? cell.width : 0,
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (first != null) ...[
              EngineMark(engine: first, size: iconSize),
              SizedBox(width: cell.width),
            ],
            Text.rich(
              TextSpan(
                children: [
                  for (final segment in part.segments)
                    TextSpan(
                      text: segment.text,
                      style: TextStyle(color: segment.foreground),
                    ),
                ],
              ),
              maxLines: 1,
              softWrap: false,
              style: workspaceBarTextStyle(emphasized: emphasized),
            ),
          ],
        ),
      ),
    );
    // The last has what room is left, so a click there opens the menu too.
    return last ? Expanded(child: control) : control;
  }
}
