import 'package:flutter/material.dart';

import '../shared/theme/app_theme.dart' as grid;
import '../shared/theme/appearance_prefs_store.dart';
import '../state/harness_activity.dart';
import '../state/session_activity.dart';
import '../terminal/terminal_theme.dart';
import '../terminal/terminal_theme_store.dart';
import 'harness_activity_mark.dart';

/// The same activity mark as tabs and panes, alongside conversation recency.
class SessionActivityLabel extends StatelessWidget {
  const SessionActivityLabel({
    super.key,
    required this.activity,
    required this.age,
    required this.style,
    required this.rowWidth,
    this.markColor,
    this.reason,
  });

  final SessionActivity activity;
  final String? age;
  final TextStyle style;

  /// The width of the row this stands in, from its list's constraints.
  final double rowWidth;
  final Color? markColor;
  final String? reason;

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    final status = activity.status;
    final showMark =
        status != null &&
        status != HarnessActivity.idle &&
        status != HarnessActivity.background &&
        status != HarnessActivity.unknown;
    final textScaler = MediaQuery.textScalerOf(context);
    final background = _background(context, textScaler);
    if (age == null && !showMark && background == null) {
      return const SizedBox.shrink();
    }
    final description = [
      if (reason != null && reason != status?.label) reason!,
      sessionActivityTooltip(activity),
    ].where((part) => part.isNotEmpty).join(' · ');
    return Tooltip(
      message: description,
      excludeFromSemantics: true,
      child: Semantics(
        label: description,
        excludeSemantics: true,
        child: background != null
            ? ConstrainedBox(
                // As wide as the two columns below at least, so names line up.
                constraints: BoxConstraints(
                  minWidth: textScaler.scale(16) + 6 + textScaler.scale(40),
                ),
                child: Text(
                  background,
                  maxLines: 1,
                  softWrap: false,
                  textAlign: TextAlign.right,
                  style: style,
                ),
              )
            : Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  // Keep both columns fixed as ages change (now, 1m, 12m), including
                  // rows without a confirmed status. Only the timestamp is shown
                  // when the status is unknown; its tooltip retains that detail.
                  SizedBox(
                    width: textScaler.scale(16),
                    child: showMark
                        ? Center(
                            heightFactor: 1,
                            child: ListenableBuilder(
                              listenable: Listenable.merge([
                                terminalThemeStore,
                                appearancePrefsStore,
                              ]),
                              builder: (context, _) => ActivityMark(
                                activity: status,
                                color:
                                    markColor ??
                                    activityColor(
                                      status,
                                      terminalThemeFor(
                                        grid.AppTheme.palette.value,
                                        terminalThemeStore.value,
                                      ),
                                      color: appearancePrefsStore
                                          .value
                                          .prompt
                                          .color,
                                    ),
                                tooltip: false,
                              ),
                            ),
                          )
                        : null,
                  ),
                  const SizedBox(width: 6),
                  SizedBox(
                    width: textScaler.scale(40),
                    child: age == null
                        ? null
                        : Text(
                            age!,
                            maxLines: 1,
                            textAlign: TextAlign.right,
                            style: style,
                          ),
                  ),
                ],
              ),
      ),
    );
  }

  /// `Background · 4m`, for an agent whose turn is over while its commands
  /// still run; null for any other. Where that would take more than half of the
  /// row the time stands alone, never a word cut short, and with no time either
  /// this is empty: it keeps its place, so the tooltip and the screen reader
  /// still say Background.
  String? _background(BuildContext context, TextScaler textScaler) {
    if (activity.status != HarnessActivity.background) return null;
    final word = HarnessActivity.background.label;
    final painter = TextPainter(
      text: TextSpan(
        // The widest time, whatever it is now: the word never goes because the
        // time grew a digit.
        text: '$word · 59m',
        style: DefaultTextStyle.of(context).style.merge(style),
      ),
      textDirection: Directionality.of(context),
      textScaler: textScaler,
      maxLines: 1,
    )..layout();
    final fits = painter.width <= rowWidth / 2;
    painter.dispose();
    final time = age ?? '';
    if (!fits) return time;
    return time.isEmpty ? word : '$word · $time';
  }
}
