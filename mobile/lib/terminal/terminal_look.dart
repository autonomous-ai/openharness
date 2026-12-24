import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../shared/theme/app_theme.dart';
import '../shared/theme/color_palette.dart';
import '../shared/theme/system_bars.dart';

/// A terminal's page. Everything under it wears [AppTheme.terminalPalette] instead of the app's
/// palette: while Settings ▸ Appearance ▸ Theme is chosen that is the dark side, so Light — or
/// System on a light phone — turns every screen light except the terminal, which stays dark.
/// Left to App colors, the two palettes are one and this changes nothing.
///
/// Three things carry the palette down, because the app's colours reach a widget three ways:
///
///  - **[Tty]** (the terminal-drawn chrome: header, key bar, input) and the terminal's own screen
///    resolve their theme from [paletteOf].
///  - **Material's theme** — a [Theme] built on the terminal's palette, so a button, a spinner or a
///    tooltip that takes its colours from `Theme.of` matches the page it sits on.
///  - **The design tokens** (`AppPalette.windowBg` and the rest) are globals, read with no context,
///    so they cannot follow a subtree on their own: each one read on a terminal's page goes through
///    [read], which resolves it on the terminal's palette.
///
/// It also sets the status bar for the page's own ground: light icons over a dark terminal in a
/// light app.
///
/// ⚠️ **The same tree whether or not the palettes differ.** A Theme switched while a terminal is
/// open (Settings pushed over it) must repaint it, never remount it — remounting a terminal drops
/// its view, its scroll position and its input connection.
class TerminalLook extends StatelessWidget {
  const TerminalLook({super.key, required this.child});

  final Widget child;

  /// Whether [context] stands on a terminal's page, and not in an [AppLook] there. A dependency:
  /// going from the chat to the terminal changes it under what stays mounted ([AppLook.applies]).
  /// The palettes themselves come with [AppTheme.watch].
  static bool on(BuildContext context) =>
      InheritedModel.inheritFrom<_LookScope>(
        context,
        aspect: #terminal,
      )?.terminal ??
      false;

  /// Where a sheet or a dialog opened from [context] takes its look from: the place just above the
  /// terminal's page when [context] is on one, in an [AppLook] or not, else [context] itself.
  ///
  /// A sheet is the app's, not the page's, so it follows the Theme like every other screen. Opened
  /// from the page's own context it would be drawn half and half: Material's sheet routes carry
  /// the opener's [Theme] across (`InheritedTheme.capture`), and this page's is the terminal's,
  /// while what the sheet draws itself reads the app's palette.
  static BuildContext outside(BuildContext context) {
    final scope = context.getElementForInheritedWidgetOfExactType<_LookScope>();
    if (scope == null) return context;
    // The scope's parent is the [TerminalLook] itself: above its Theme, and not under its scope. Or
    // the [AppLook], and the terminal's page is further up: a sheet takes the Themes between it and
    // the app along as they are when it opens, and would stay on them as the app's changes.
    BuildContext? look;
    scope.visitAncestorElements((element) {
      look = element;
      return false;
    });
    return look == null ? context : outside(look!);
  }

  /// The palette [context] is drawn on: the terminal's on a terminal's page, else the app's.
  static HarnessPalette paletteOf(BuildContext context) =>
      on(context) ? AppTheme.terminalPalette : AppTheme.palette.value;

  /// [read] as the design tokens resolve on [context]'s palette — see [AppTheme.asPalette], and
  /// do not `await` inside it. Off a terminal's page, or while the palettes agree, it is a plain
  /// call.
  static T read<T>(BuildContext context, T Function() read) {
    if (!on(context)) return read();
    final palette = AppTheme.terminalPalette;
    if (palette == AppTheme.palette.value) return read();
    return AppTheme.asPalette(palette, read);
  }

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    final palette = AppTheme.terminalPalette;
    final app = Theme.of(context);
    return _LookScope(
      terminal: true,
      app: app,
      child: Theme(
        data: palette == AppTheme.palette.value ? app : _themeFor(palette, app),
        child: AnnotatedRegion<SystemUiOverlayStyle>(
          value: systemBarsFor(palette.brightness),
          child: child,
        ),
      ),
    );
  }

  /// The last theme built for a terminal's palette, kept while the app's theme ([app]) is the one
  /// it was built beside: the page rebuilds far more often than either changes, and building a
  /// theme is not free.
  static (HarnessPalette, ThemeData, ThemeData)? _built;

  static ThemeData _themeFor(HarnessPalette palette, ThemeData app) {
    if (_built case (final p, final a, final theme)
        when p == palette && identical(a, app)) {
      return theme;
    }
    final theme = AppTheme.asPalette(
      palette,
      () => buildAppTheme(brightness: palette.brightness),
    );
    _built = (palette, app, theme);
    return theme;
  }
}

/// An agent's page on a [TerminalLook], whose chat is the app's, not the terminal's. The chat's
/// colours are the app's tokens; without this, what it leaves to Material (a field's ground, the
/// keyboard, a quote, a table's lines) and to [Tty] would be the terminal's, dark in a light app:
/// near-black words on a near-black box (#6151). Under it all of them are the app's again, and the
/// status bar.
///
/// The same tree whether or not the palettes differ, as [TerminalLook]'s: a Theme switched while a
/// message is typed keeps the words, the cursor and the keyboard.
class AppLook extends StatelessWidget {
  const AppLook({super.key, required this.applies, required this.child});

  /// Whether the page shows its chat. False leaves it the look of what is round it, in the same
  /// tree: it goes from its chat to its terminal and back, and keeps all it holds.
  final bool applies;

  final Widget child;

  @override
  Widget build(BuildContext context) {
    final around = context.dependOnInheritedWidgetOfExactType<_LookScope>();
    final here = Theme.of(context);
    final app = around?.app ?? here;
    final theme = applies ? app : here;
    return _LookScope(
      terminal: !applies && (around?.terminal ?? false),
      app: app,
      child: Theme(
        data: theme,
        child: AnnotatedRegion<SystemUiOverlayStyle>(
          value: systemBarsFor(theme.brightness),
          child: child,
        ),
      ),
    );
  }
}

/// Whose look what is under it has, the terminal's or the app's, and the app's theme for the
/// [AppLook] further down.
///
/// [TerminalLook.on] hears only of [terminal], by an aspect of its own: a Theme switched fades [app]
/// over a dozen frames, and each would build every page and its terminal again.
class _LookScope extends InheritedModel<Object> {
  const _LookScope({
    required this.terminal,
    required this.app,
    required super.child,
  });

  final bool terminal;
  final ThemeData app;

  @override
  bool updateShouldNotify(_LookScope oldWidget) =>
      terminal != oldWidget.terminal || app != oldWidget.app;

  @override
  bool updateShouldNotifyDependent(_LookScope oldWidget, Set<Object> aspects) =>
      terminal != oldWidget.terminal;
}
