import 'package:flutter/material.dart';

import '../shared/theme/app_theme.dart' as grid;
import '../shared/theme/workspace_bar_style.dart';
import '../state/harness_share_status.dart';
import 'workspace_bar_control.dart';

/// The primary workspace action, also rendered by the native macOS title bar.
class WorkspaceShareButton extends StatelessWidget {
  const WorkspaceShareButton({
    super.key,
    required this.label,
    required this.tooltip,
    this.share,
    this.onPressed,
  });

  final String label;
  final String tooltip;

  /// How the focused harness is shared; null while it is not.
  final HarnessShare? share;
  final VoidCallback? onPressed;

  static const dot = '●';

  /// A public link invites nobody, so it has no count.
  static String textFor(HarnessShare? share) => share == null
      ? 'Share'
      : share.people > 0
      ? '$dot Sharing · ${share.people}'
      : '$dot Sharing';

  static double widthOf(BuildContext context, HarnessShare? share) =>
      workspaceBarTextSizeOf(context, textFor(share)).width +
      workspaceBarCellSizeOf(context).width * 2;

  static Color backgroundFor(bool enabled) =>
      enabled ? grid.AppPalette.accent : grid.AppSurface.recess;

  static Color foregroundFor(bool enabled) =>
      enabled ? Colors.white : grid.AppPalette.textFaint;

  // While sharing it is a status, not the bar's one filled action: null
  // leaves the bar's own surface and text color, marked by the accent dot.
  static Color? backgroundOf(bool enabled, HarnessShare? share) =>
      share == null ? backgroundFor(enabled) : null;

  static Color? foregroundOf(bool enabled, HarnessShare? share) =>
      share == null || !enabled ? foregroundFor(enabled) : null;

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    final enabled = onPressed != null;
    final sharing = share != null;
    final text = textFor(share);
    return WorkspaceBarControl(
      label: label,
      tooltip: tooltip,
      onPressed: onPressed,
      builder: (context, emphasized) => ColoredBox(
        color: backgroundOf(enabled, share) ?? Colors.transparent,
        child: SizedBox(
          width: widthOf(context, share),
          height: workspaceBarControlHeight(context),
          child: Center(
            child: Text.rich(
              TextSpan(
                children: [
                  if (sharing)
                    const TextSpan(
                      text: dot,
                      style: TextStyle(color: grid.AppPalette.accent),
                    ),
                  TextSpan(text: sharing ? text.substring(dot.length) : text),
                ],
              ),
              style: workspaceBarTextStyle(
                color: foregroundOf(enabled, share),
                emphasized: emphasized,
              ),
            ),
          ),
        ),
      ),
    );
  }
}
