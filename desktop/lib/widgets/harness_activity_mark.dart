import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:xterm/xterm.dart' show TerminalTheme;

import '../shared/theme/app_icons.dart';
import '../shared/theme/app_theme.dart' as grid;
import '../shared/theme/appearance_prefs_store.dart';
import '../shared/theme/workspace_bar_style.dart';
import '../state/app_state.dart';
import '../state/harness_activity.dart';
import '../terminal/terminal_theme.dart';
import '../terminal/terminal_theme_store.dart';

Color activityColor(
  HarnessActivity state,
  TerminalTheme theme, {
  bool color = true,
}) {
  if (!color) return theme.foreground;
  return switch (state) {
    HarnessActivity.needsInput => needsYouInk(theme),
    HarnessActivity.starting => theme.yellow,
    HarnessActivity.failed => theme.red,
    HarnessActivity.done => theme.green,
    HarnessActivity.working => theme.cyan,
    _ => theme.foreground.withValues(alpha: .55),
  };
}

/// One clock for visible Flutter marks, aligned with hn and AppKit's Unix-time
/// frames. No listeners means no timer; background apps do not keep ticking.
class ActivityClock extends ChangeNotifier with WidgetsBindingObserver {
  ActivityClock({DateTime Function()? now}) : now = now ?? DateTime.now;
  final DateTime Function() now;
  Timer? _timer;
  int? _lastFrame;
  bool _observing = false;
  int get frame => activityFrameAt(now());
  bool get running => _timer != null;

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
      _lastFrame = null;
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
    if (_timer != null) return;
    _lastFrame ??= frame;
    final interval = activityFrameInterval.inMilliseconds;
    _timer = Timer(
      Duration(
        milliseconds: interval - now().millisecondsSinceEpoch % interval,
      ),
      () {
        _timer = null;
        final next = frame;
        if (next != _lastFrame) {
          _lastFrame = next;
          notifyListeners();
        }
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

final _activityClock = ActivityClock();

/// One status cell, with a stable semantic label outside the animated subtree.
/// Only this repaint boundary changes on a tick, never the terminal or tab.
class ActivityMark extends StatelessWidget {
  const ActivityMark({
    super.key,
    required this.activity,
    required this.color,
    this.visible = true,
    this.emphasized = false,
    this.tooltip = true,
    this.showIdle = false,
    this.clock,
  });
  final HarnessActivity activity;
  final Color color;
  final bool visible, emphasized, tooltip;
  // Rows with an explicit status line need a visible mark for every state.
  final bool showIdle;
  final ActivityClock? clock;

  @override
  Widget build(BuildContext context) {
    final animate =
        activity == HarnessActivity.working &&
        visible &&
        TickerMode.valuesOf(context).enabled &&
        !MediaQuery.disableAnimationsOf(context);
    final mark = showIdle && activity == HarnessActivity.idle
        ? '○'
        : activity.mark;
    final cell = workspaceBarCellSizeOf(context);
    final style = workspaceBarTextStyle(color: color, emphasized: emphasized)
        .copyWith(
          fontFamilyFallback: [
            ...?workspaceBarTextStyle().fontFamilyFallback,
            // SF Mono and Menlo lack Braille; the fixed cell still uses
            // workspace metrics while the OS symbol font supplies dots.
            'Apple Symbols',
            'DejaVu Sans',
          ],
        );
    Widget glyph(String text) => Text(
      text,
      textAlign: TextAlign.center,
      maxLines: 1,
      overflow: TextOverflow.clip,
      style: style,
    );

    final ticker = clock ?? _activityClock;
    final child = Semantics(
      label: activity.label,
      child: ExcludeSemantics(
        child: RepaintBoundary(
          // Failed is the triangle, never the terminal's ✗: in the app an X
          // means close (task #4461). It keeps the text's cell.
          child: activity == HarnessActivity.failed
              ? SizedBox(
                  width: cell.width,
                  height: cell.height,
                  child: Icon(
                    AppIcons.triangleAlert,
                    size: math.min(cell.height, style.fontSize ?? cell.height),
                    color: color,
                  ),
                )
              : SizedBox(
                  width: cell.width,
                  height: animate ? cell.height : null,
                  // A local build scope keeps ticks out of the header or tab's
                  // LayoutBuilder. Tight constraints stop layout here too.
                  child: animate
                      ? LayoutBuilder(
                          builder: (context, _) => ListenableBuilder(
                            listenable: ticker,
                            builder: (context, _) =>
                                glyph(activitySpinnerFrames[ticker.frame]),
                          ),
                        )
                      : glyph(mark),
                ),
        ),
      ),
    );
    return tooltip ? Tooltip(message: activity.label, child: child) : child;
  }
}

/// Pane headers listen to activity and acknowledgement independently of their
/// cached title/controls, so a turn or unread change never rebuilds a terminal.
class HarnessActivityMark extends StatelessWidget {
  const HarnessActivityMark({
    super.key,
    required this.app,
    required this.machineId,
    required this.agentId,
    this.visible = true,
  });
  final AppNotifier app;
  final String machineId, agentId;
  final bool visible;

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    return ListenableBuilder(
      listenable: Listenable.merge([
        app,
        app.agentUnread,
        terminalThemeStore,
        appearancePrefsStore,
      ]),
      builder: (context, _) {
        final state = harnessActivity(app, machineId, agentId);
        if (state == null) return const SizedBox.shrink();
        final theme = terminalThemeFor(
          grid.AppTheme.palette.value,
          terminalThemeStore.value,
        );
        return Padding(
          padding: EdgeInsets.only(left: workspaceBarCellSizeOf(context).width),
          child: ActivityMark(
            activity: state,
            color: activityColor(
              state,
              theme,
              color: appearancePrefsStore.value.prompt.color,
            ),
            visible:
                visible &&
                !app.activeSwarm.isStore &&
                !app.activeSwarm.isOrchestrator,
          ),
        );
      },
    );
  }
}
