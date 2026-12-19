/// The strip under a pane's header while something stops its agent: the model not answering
/// ([PaneModelNote]), a named state the daemon says only the person can fix (`Agent.namedState`), or
/// its account's limit and the switch to another (`AccountNote`).
library;

import 'package:flutter/material.dart';

import '../shared/theme/app_theme.dart' as grid;
import '../theme/app_theme.dart';

/// One line: tall enough for an action button, and the same height with or without one, so a note
/// that loses its action does not resize the terminal again.
const double kPaneNoteHeight = 30;

/// One line under the header, in flow rather than over the output, like the composer: a note can
/// stand for hours, and a band that long over the top rows would hide what the agent last said.
class PaneNote extends StatelessWidget {
  const PaneNote({
    super.key,
    required this.icon,
    required this.text,
    String? tooltip,
    this.actions = const [],
    this.wraps = false,
  }) : tooltip = tooltip ?? text;

  final IconData icon;
  final String text, tooltip;
  final List<Widget> actions;

  /// Takes the lines it needs, with its actions beneath where they don't fit beside it: for one that
  /// names accounts, which a narrow pane would cut.
  final bool wraps;

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    final line = Row(
      mainAxisSize: wraps ? MainAxisSize.min : MainAxisSize.max,
      children: [
        Icon(icon, size: 14, color: AppColors.warning),
        const SizedBox(width: 8),
        Flexible(
          child: Tooltip(
            message: tooltip,
            // Read out once.
            excludeFromSemantics: tooltip == text,
            child: Text(
              text,
              maxLines: wraps ? 6 : 1,
              overflow: TextOverflow.ellipsis,
              style: grid.AppType.body(color: AppColors.textSoft),
            ),
          ),
        ),
        if (!wraps) ...actions,
      ],
    );
    return Semantics(
      container: true,
      liveRegion: true,
      child: Container(
        height: wraps ? null : kPaneNoteHeight,
        constraints: const BoxConstraints(minHeight: kPaneNoteHeight),
        alignment: Alignment.centerLeft,
        padding: EdgeInsets.fromLTRB(14, wraps ? 2 : 0, 8, wraps ? 2 : 0),
        decoration: BoxDecoration(
          color: Color.alphaBlend(
            AppColors.warning.withValues(alpha: 0.10),
            grid.AppPalette.panelBg,
          ),
          border: Border(bottom: BorderSide(color: AppColors.border)),
        ),
        child: wraps
            ? Wrap(
                spacing: 8,
                runSpacing: 4,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [line, ...actions],
              )
            : line,
      ),
    );
  }
}

/// A button in a [PaneNote].
class PaneNoteAction extends StatelessWidget {
  const PaneNoteAction({
    super.key,
    required this.label,
    required this.onPressed,
  });

  final String label;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    return TextButton(
      onPressed: onPressed,
      style: TextButton.styleFrom(
        minimumSize: Size.zero,
        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
        foregroundColor: AppColors.accent,
        textStyle: grid.AppType.monoLabel(),
      ),
      child: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis),
    );
  }
}
