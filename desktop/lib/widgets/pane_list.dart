import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:path/path.dart' as p;

import '../core/models.dart' show Agent, kUntitledPane;
import '../shared/theme/app_icons.dart';
import '../shared/theme/app_theme.dart' as grid;
import '../shared/theme/appearance_prefs_store.dart';
import '../shared/theme/workspace_bar_style.dart';
import '../state/app_state.dart';
import '../state/harness_activity.dart';
import '../state/harness_sessions.dart' show harnessActivityAge;
import '../state/pane_list.dart';
import '../state/terminal_pane.dart';
import '../terminal/terminal_theme.dart';
import '../terminal/terminal_theme_store.dart';
import 'desktop_chrome.dart';
import 'harness_activity_mark.dart';
import 'pane_grid.dart' show viewerPaneName;

// The List layout's column (#5144): one row per pane of the tab, in its one
// order. Each row rebuilds only when what it shows changes, and every age
// moves from one shared minute clock, never a timer per row.

/// The column's one width (design system: List layout).
const double kPaneListWidth = 280;

/// One clock for the List's ages, ticking at each whole minute while
/// something listens and the app is in front. No listeners means no timer.
class MinuteClock extends ChangeNotifier with WidgetsBindingObserver {
  MinuteClock({DateTime Function()? now}) : now = now ?? DateTime.now;
  final DateTime Function() now;
  Timer? _timer;
  int? _minute;
  bool _observing = false;

  bool get running => _timer != null;
  int get _currentMinute =>
      now().millisecondsSinceEpoch ~/ Duration.millisecondsPerMinute;

  @override
  void addListener(VoidCallback listener) {
    super.addListener(listener);
    if (!_observing) {
      WidgetsBinding.instance.addObserver(this);
      _observing = true;
    }
    _schedule();
  }

  @override
  void removeListener(VoidCallback listener) {
    super.removeListener(listener);
    if (!hasListeners) {
      _timer?.cancel();
      _timer = null;
      _minute = null;
      WidgetsBinding.instance.removeObserver(this);
      _observing = false;
    }
  }

  void _schedule() {
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    if (!hasListeners ||
        (lifecycle != null && lifecycle != AppLifecycleState.resumed)) {
      _timer?.cancel();
      _timer = null;
      return;
    }
    // Back in front after minutes away: the ages move at once.
    final minute = _currentMinute;
    if (_minute != null && _minute != minute) {
      _minute = minute;
      notifyListeners();
    }
    _minute = minute;
    if (_timer != null) return;
    const period = Duration.millisecondsPerMinute;
    _timer = Timer(
      Duration(milliseconds: period - now().millisecondsSinceEpoch % period),
      () {
        _timer = null;
        _schedule();
      },
    );
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) => _schedule();

  @override
  void dispose() {
    _timer?.cancel();
    _timer = null;
    if (_observing) WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }
}

/// The clock every List column shares.
final paneListClock = MinuteClock();

/// The name [pane]'s header shows.
String paneListName(AppNotifier app, TerminalPane pane) {
  final machine = app.stateOf(pane.machineId);
  Agent? agent(String? id) =>
      machine?.agents.where((agent) => agent.id == id).firstOrNull;
  return switch (pane.kind) {
    PaneKind.web => viewerPaneName(
      agent(pane.ownerAgentId),
      machine?.dsh.entries ?? const [],
    ),
    PaneKind.finder => p.basename(pane.finderRoot!),
    PaneKind.browser => 'Browser',
    PaneKind.companion => 'Companion',
    PaneKind.devices => 'Devices',
    PaneKind.terminal when pane.agentId == null =>
      machine?.machine.displayName ?? 'Machine',
    PaneKind.terminal =>
      pane.session?.agentName ??
          agent(pane.agentId)?.displayName ??
          kUntitledPane,
  };
}

/// What [pane]'s row says at [now]: its activity mark, the line
/// `<state> · <how long> · <computer>`, and whether it needs the person.
/// A viewer has neither mark nor line; a pane with no agent activity (a
/// shell) has no mark and a line without a state.
({HarnessActivity? activity, String? line, bool needsPerson}) paneListStatus(
  AppNotifier app,
  TerminalPane pane,
  DateTime now,
) {
  final agentId = pane.agentId;
  if (pane.isViewer || agentId == null) {
    final computer = pane.isViewer
        ? null
        : app.stateOf(pane.machineId)?.machine.displayName;
    return (activity: null, line: computer, needsPerson: false);
  }
  final machine = app.stateOf(pane.machineId);
  final activity = harnessActivity(app, pane.machineId, agentId);
  final at = switch (activity) {
    HarnessActivity.working => app.agentWorkingSince(pane.machineId, agentId),
    HarnessActivity.needsInput =>
      app.questionFor(pane.machineId, agentId)?.since,
    _ =>
      machine?.agents.where((a) => a.id == agentId).firstOrNull?.lastActivityAt,
  };
  final parts = [
    // The state alone: `Finished · unread` would read as two parts.
    ?activity?.label.split(' · ').first,
    if (at != null) harnessActivityAge(at, now),
    ?machine?.machine.displayName,
  ];
  return (
    activity: activity,
    line: parts.isEmpty ? null : parts.join(' · '),
    needsPerson: activity == HarnessActivity.needsInput,
  );
}

/// The List layout's left column: the tab's rows, a tap to select one and a
/// drag by its handle to move it. The selected row is kept in view.
class PaneListColumn extends StatefulWidget {
  const PaneListColumn({super.key, required this.app, this.clock});
  final AppNotifier app;

  /// The clock the ages move by; [paneListClock] unless a test gives one.
  final MinuteClock? clock;

  @override
  State<PaneListColumn> createState() => _PaneListColumnState();
}

class _PaneListColumnState extends State<PaneListColumn> {
  final _scroll = ScrollController();

  /// Each built row's box, to bring the selected one into view.
  final _rowKeys = <int, GlobalKey>{};

  /// The rows last seen, to end a drag when they change.
  List<TerminalPane> _rows = const [];

  /// The selected row and its place, revealed again when either changes.
  (int, int)? _shown;

  @override
  void initState() {
    super.initState();
    widget.app.addListener(_appChanged);
    _appChanged();
  }

  @override
  void didUpdateWidget(PaneListColumn oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.app != widget.app) {
      oldWidget.app.removeListener(_appChanged);
      widget.app.addListener(_appChanged);
      _appChanged();
    }
  }

  @override
  void dispose() {
    widget.app.removeListener(_appChanged);
    _scroll.dispose();
    super.dispose();
  }

  void _appChanged() {
    final rows = paneListRows(widget.app.panes);
    if (!listEquals(rows, _rows)) {
      _rows = rows;
      _endDrag();
    }
    final selected = widget.app.paneListSelected;
    final shown = selected == null
        ? null
        : (selected.id, rows.indexOf(selected));
    if (shown == _shown) return;
    _shown = shown;
    if (shown != null) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _reveal(shown));
    }
  }

  /// A drag holds the places it started with, so a row added or closed
  /// elsewhere ends it before the list changes, as Flutter asks: else the
  /// wrong row drops, or the dragged one is drawn twice.
  void _endDrag() {
    for (final key in _rowKeys.values) {
      final row = key.currentContext;
      // The dragged row is drawn above the list, where no list is found.
      final list = row == null ? null : SliverReorderableList.maybeOf(row);
      if (list != null) {
        list.cancelReorder();
        return;
      }
    }
  }

  /// Scrolls the least that shows [shown]'s row whole. A row the list has
  /// not built (far out of view) is first jumped near, the next frame exact.
  void _reveal((int, int) shown, {bool jumped = false}) {
    if (!mounted || shown != _shown) return;
    final row = _rowKeys[shown.$1]?.currentContext;
    if (row != null) {
      Scrollable.ensureVisible(
        row,
        alignmentPolicy: ScrollPositionAlignmentPolicy.keepVisibleAtEnd,
      );
      Scrollable.ensureVisible(
        row,
        alignmentPolicy: ScrollPositionAlignmentPolicy.keepVisibleAtStart,
      );
      return;
    }
    if (jumped || !_scroll.hasClients) return;
    final rows = paneListRows(widget.app.panes).length;
    final position = _scroll.position;
    position.jumpTo(
      rows < 2 ? 0 : position.maxScrollExtent * shown.$2 / (rows - 1),
    );
    WidgetsBinding.instance.addPostFrameCallback(
      (_) => _reveal(shown, jumped: true),
    );
  }

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    final app = widget.app;
    final clock = widget.clock ?? paneListClock;
    return Container(
      key: const ValueKey('pane-list'),
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(
        color: grid.AppPalette.windowBg,
        borderRadius: BorderRadius.circular(grid.AppDesktop.paneRadius),
        border: Border.all(color: DesktopChrome.rim),
      ),
      child: Material(
        type: MaterialType.transparency,
        child: _Watch<List<TerminalPane>>(
          listenables: [app],
          select: () => paneListRows(app.panes),
          equals: listEquals,
          builder: (context, rows) {
            _rowKeys.removeWhere((id, _) => !rows.any((pane) => pane.id == id));
            return ReorderableListView.builder(
              scrollController: _scroll,
              padding: const EdgeInsets.symmetric(vertical: 8),
              buildDefaultDragHandles: false,
              itemCount: rows.length,
              onReorderItem: (from, to) => app.movePaneRow(rows[from].id, to),
              itemBuilder: (context, index) => _PaneListRow(
                key: ValueKey('pane-list-row:${rows[index].id}'),
                boxKey: _rowKeys.putIfAbsent(rows[index].id, GlobalKey.new),
                app: app,
                pane: rows[index],
                index: index,
                clock: clock,
              ),
            );
          },
        ),
      ),
    );
  }
}

typedef _RowView = ({
  String name,
  HarnessActivity? activity,
  Color? markColor,
  String? line,
  bool needsPerson,
  bool selected,
});

class _PaneListRow extends StatelessWidget {
  const _PaneListRow({
    super.key,
    required this.boxKey,
    required this.app,
    required this.pane,
    required this.index,
    required this.clock,
  });
  final GlobalKey boxKey;
  final AppNotifier app;
  final TerminalPane pane;
  final int index;
  final MinuteClock clock;

  void _select() => app.focusPane(pane.id, reveal: true);

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    return _Watch<_RowView>(
      listenables: [
        app,
        app.agentUnread,
        terminalThemeStore,
        appearancePrefsStore,
        clock,
      ],
      select: () {
        final status = paneListStatus(app, pane, clock.now());
        return (
          name: paneListName(app, pane),
          activity: status.activity,
          markColor: _markColor(status.activity),
          line: status.line,
          needsPerson: status.needsPerson,
          selected: app.paneListSelected?.id == pane.id,
        );
      },
      // One node a screen reader reads once: the name, then the line. The
      // list's move actions stay on the node around it.
      builder: (context, row) => Semantics(
        key: boxKey,
        container: true,
        button: true,
        selected: row.selected,
        label: row.name,
        value: row.line,
        onTap: _select,
        excludeSemantics: true,
        child: Padding(
          padding: const EdgeInsets.symmetric(
            horizontal: 8,
            vertical: grid.AppDesktop.listRowGap / 2,
          ),
          child: Material(
            color: row.selected ? DesktopChrome.selection : Colors.transparent,
            borderRadius: BorderRadius.circular(DesktopChrome.rowRadius),
            child: InkWell(
              onTap: _select,
              canRequestFocus: false,
              borderRadius: BorderRadius.circular(DesktopChrome.rowRadius),
              child: Padding(
                padding: const EdgeInsets.fromLTRB(4, 8, 12, 8),
                child: Row(
                  children: [
                    ReorderableDragStartListener(
                      index: index,
                      child: MouseRegion(
                        cursor: SystemMouseCursors.grab,
                        child: Padding(
                          padding: const EdgeInsets.all(4),
                          child: Icon(
                            AppIcons.gripVertical,
                            key: ValueKey('pane-list-handle:${pane.id}'),
                            size: AppIcons.inlineSize,
                            color: DesktopChrome.hint,
                          ),
                        ),
                      ),
                    ),
                    _mark(context, row.activity, row.markColor),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(
                            row.name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: DesktopChrome.control(medium: true),
                          ),
                          if (row.line case final line?)
                            Padding(
                              padding: const EdgeInsets.only(top: 4),
                              child: Text(
                                line,
                                key: ValueKey('pane-list-line:${pane.id}'),
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: DesktopChrome.metadata(),
                              ),
                            ),
                        ],
                      ),
                    ),
                    if (row.needsPerson)
                      Padding(
                        padding: const EdgeInsets.only(left: 8),
                        child: Icon(
                          AppIcons.circleAlert,
                          key: ValueKey('pane-list-alert:${pane.id}'),
                          size: AppIcons.inlineSize,
                          color: row.markColor,
                        ),
                      ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  /// The activity mark, or its empty cell so names line up.
  Widget _mark(BuildContext context, HarnessActivity? activity, Color? color) {
    if (activity == null || color == null) {
      return SizedBox(width: workspaceBarCellSizeOf(context).width);
    }
    return ActivityMark(activity: activity, color: color, showIdle: true);
  }

  /// The mark's colour, as the pane header's: the terminal theme's, or its
  /// foreground when the colour setting is off.
  static Color? _markColor(HarnessActivity? activity) => activity == null
      ? null
      : activityColor(
          activity,
          terminalThemeFor(
            grid.AppTheme.palette.value,
            terminalThemeStore.value,
          ),
          color: appearancePrefsStore.value.prompt.color,
        );
}

/// Builds from [select] and rebuilds only when its value changes, however
/// often [listenables] fire: the app notifies on every frame of every agent.
class _Watch<T> extends StatefulWidget {
  const _Watch({
    super.key,
    required this.listenables,
    required this.select,
    required this.builder,
    this.equals,
  });
  final List<Listenable> listenables;
  final T Function() select;
  final Widget Function(BuildContext context, T value) builder;
  final bool Function(T a, T b)? equals;

  @override
  State<_Watch<T>> createState() => _WatchState<T>();
}

class _WatchState<T> extends State<_Watch<T>> {
  late T _value = widget.select();

  @override
  void initState() {
    super.initState();
    for (final listenable in widget.listenables) {
      listenable.addListener(_changed);
    }
  }

  @override
  void didUpdateWidget(_Watch<T> oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!listEquals(oldWidget.listenables, widget.listenables)) {
      for (final listenable in oldWidget.listenables) {
        listenable.removeListener(_changed);
      }
      for (final listenable in widget.listenables) {
        listenable.addListener(_changed);
      }
    }
    _value = widget.select();
  }

  void _changed() {
    final next = widget.select();
    if ((widget.equals ?? _same)(next, _value)) return;
    setState(() => _value = next);
  }

  static bool _same(Object? a, Object? b) => a == b;

  @override
  void dispose() {
    for (final listenable in widget.listenables) {
      listenable.removeListener(_changed);
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.builder(context, _value);
}
