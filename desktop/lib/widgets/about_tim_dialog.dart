/// Tim's About box, in the style of Vim's boot screen (#5595;
/// desktop-design-system.md, "About box"). One box on every platform: macOS's
/// About Tim reaches it over the menu channel, the in-window menu directly.
library;

import 'package:flutter/material.dart';

import '../core/app_version.dart';
import '../shared/theme/app_icons.dart';
import '../shared/theme/app_theme.dart' as grid;
import '../shared/widgets/app_dialog.dart';
import '../shortcuts/app_shortcuts.dart';

/// Opens the About box with the running version.
Future<void> showAboutTim(BuildContext context) async {
  final version = await runningAppVersion();
  if (!context.mounted) return;
  await showAppDialog<void>(
    context: context,
    builder: (_) => AboutTimBox(version: version),
  );
}

/// The four rows, in order: the action whose keys a row prints, and its text.
const _aboutTimRows = [
  (ShortcutAction.newAgent, 'for a new agent'),
  (ShortcutAction.newSwarm, 'for a new tab'),
  (ShortcutAction.showLayout, 'to change the layout'),
  (ShortcutAction.zoomPane, 'to zoom a pane, or put it back'),
];

/// The box itself. Fixed dark whatever the app's theme, as Vim's screen is:
/// its colours are its own, since no design token has them.
class AboutTimBox extends StatelessWidget {
  const AboutTimBox({super.key, required this.version, this.shortcuts});

  /// The running version, as [runningAppVersion] reads it.
  final String version;

  /// The shortcut table the rows read; [appShortcuts] unless a test passes
  /// another.
  final List<AppShortcut>? shortcuts;

  static const ground = Color(0xFF121212);
  static const text = Color(0xFFD0D0D0);
  static const title = Color(0xFFF0F0F0);
  static const keys = Color(0xFF6B8CFF);
  static const copyright = Color(0xFF9A9A9A);

  static TextStyle _mono(Color color, {double size = 13, FontWeight? weight}) =>
      TextStyle(
        fontFamily: grid.AppFont.mono,
        fontFamilyFallback: grid.AppFont.monoFallback,
        fontSize: size,
        // 20 px lines at 13 px, as Vim's screen sets them.
        height: size == 13 ? 20 / 13 : null,
        fontWeight: weight,
        color: color,
      );

  @override
  Widget build(BuildContext context) {
    final table = {
      for (final shortcut in shortcuts ?? appShortcuts())
        shortcut.action: shortcut,
    };
    final body = _mono(text);
    // One blank line between groups, as on Vim's screen.
    const blank = SizedBox(height: 20);
    // The box is dark in both themes, so what the theme draws in it (its ×,
    // hovered and pressed, and the ×'s tooltip) takes the dark theme's.
    return Theme(
      data: grid.buildAppTheme(
        brightness: Brightness.dark,
        highContrast: MediaQuery.highContrastOf(context),
      ),
      child: Center(
        child: SingleChildScrollView(
          child: Container(
            key: const ValueKey('about-tim'),
            width: 560,
            constraints: const BoxConstraints(minHeight: 460),
            // The box is its own Material: `showAppDialog` puts it straight on
            // the app, where Flutter's fallback text style draws every line
            // with a yellow double underline (#5654), and the ×'s ink needs
            // one to draw on.
            child: Material(
              color: ground,
              borderRadius: BorderRadius.circular(grid.AppCard.radius),
              // Centred both ways, each line on its own, as Vim centres its
              // screen.
              child: Stack(
                alignment: Alignment.center,
                children: [
                  Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 32,
                      vertical: 28,
                    ),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        // Already rounded with transparent corners: no clip.
                        Image.asset(
                          'assets/app_icon.png',
                          width: 72,
                          height: 72,
                          filterQuality: FilterQuality.medium,
                        ),
                        const SizedBox(height: 12),
                        Text(
                          'TIM - Tmux IMproved',
                          style: _mono(title, weight: FontWeight.bold),
                        ),
                        blank,
                        Text('version $version', style: body),
                        Text('by autonomous.ai', style: body),
                        Text(
                          'Tim runs your coding agents side by side',
                          style: body,
                        ),
                        blank,
                        Text(
                          'Your agents, your computer, your logins.',
                          style: body,
                        ),
                        blank,
                        _rows(table, body),
                        blank,
                        Text(
                          '© 2026 autonomous.ai. All rights reserved.',
                          style: _mono(copyright, size: 11),
                        ),
                      ],
                    ),
                  ),
                  Positioned(
                    top: 8,
                    right: 8,
                    // A dialog's close (`DesktopDialogHeader`), here in the dark
                    // theme around it.
                    child: IconButton(
                      key: const ValueKey('about-tim-close'),
                      tooltip: 'Close',
                      onPressed: () => Navigator.of(context).maybePop(),
                      icon: const Icon(AppIcons.close, size: 16),
                      constraints: const BoxConstraints.tightFor(
                        width: 32,
                        height: 32,
                      ),
                      padding: const EdgeInsets.all(8),
                      visualDensity: VisualDensity.standard,
                      style: const ButtonStyle(
                        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  /// The type / keys / text grid: each column as wide as its widest cell, so
  /// the keys and the texts line up.
  Widget _rows(Map<ShortcutAction, AppShortcut> table, TextStyle body) {
    final rows = <TableRow>[];
    for (final (action, words) in _aboutTimRows) {
      final shortcut = table[action];
      // A row whose action left the table would print keys nobody bound.
      assert(
        shortcut != null,
        'About Tim: ${action.name} is not in appShortcuts()',
      );
      if (shortcut == null) continue;
      rows.add(
        TableRow(
          children: [
            Text('type', style: body),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12),
              child: Text(
                describeShortcut(shortcut.activator),
                style: _mono(keys),
              ),
            ),
            Text(words, style: body),
          ],
        ),
      );
    }
    return Table(
      defaultColumnWidth: const IntrinsicColumnWidth(),
      defaultVerticalAlignment: TableCellVerticalAlignment.baseline,
      textBaseline: TextBaseline.alphabetic,
      children: rows,
    );
  }
}
