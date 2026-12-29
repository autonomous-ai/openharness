import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../core/runtime_platform.dart';
import '../logging/app_log.dart';
import '../shortcuts/keymap.dart';
import '../shortcuts/keymap_host.dart';
import '../state/app_state.dart';
import '../state/terminal_pane.dart';
import 'transient_menus.dart';

/// The computer's keyboard in a web page (#6414).
///
/// A page takes the computer's keyboard only from a real press on it (the
/// native side refuses a page's own script), and then says so:
/// `pageKeyboard` with the web view's frame in Flutter's view, logical pixels
/// from the top left. The page drawn there takes its pane, so the pane frame
/// shows where the keys go, and Flutter's focus moves onto the page, where
/// nothing types. When Flutter's focus leaves the page for what is not a page
/// (another pane, a menu, a dialog, another tab) or the page goes,
/// `releasePage` gives the keyboard back to Flutter; when it comes back (a
/// menu or a dialog closed), `focusPage` gives it to the page again.
///
/// On Linux and Windows a page has Harness's keys first (`pageKeysSnapshot`
/// in keymap_native.dart): the runner is told them with `pageKeys`, eats each
/// one before the page sees it and hands it over with `pageKey`; one that
/// starts a sequence also gives Flutter the keys for the rest of it, and the
/// page has them back after. macOS keeps its own keymap natively and sends no
/// `pageKey`.
abstract final class PageKeyboard {
  static const channel = MethodChannel('harness/page_keyboard');

  /// Every page drawn in a host, shown or not.
  static final _hosts = <_NativeWebViewHostState>{};
  static AppNotifier? _app;

  /// The latest [listen]: a screen built again with the same app listens
  /// before the old one stops.
  static Object? _listener;

  /// Answers the native side for [app]'s window until the returned call.
  static VoidCallback listen(AppNotifier app) {
    final listener = Object();
    _listener = listener;
    _app = app;
    channel.setMethodCallHandler((call) async {
      if (call.method == 'pageKeyboard') _pageKeyboard(call.arguments);
      if (call.method == 'pageKey') _pageKey(call.arguments);
      if (call.method == 'pageReleased') _pageReleased();
      return null;
    });
    return () {
      if (!identical(_listener, listener)) return;
      _listener = null;
      _app = null;
      channel.setMethodCallHandler(null);
    };
  }

  static Map<String, double> _frame(Rect rect) => {
    'x': rect.left,
    'y': rect.top,
    'width': rect.width,
    'height': rect.height,
  };

  static Rect? _rect(Object? arguments) {
    if (arguments is! Map) return null;
    final [x, y, width, height] = [
      for (final key in const ['x', 'y', 'width', 'height']) arguments[key],
    ];
    if (x is! num || y is! num || width is! num || height is! num) {
      return null;
    }
    return Rect.fromLTWH(
      x.toDouble(),
      y.toDouble(),
      width.toDouble(),
      height.toDouble(),
    );
  }

  /// The person moved [app]'s focused pane with Harness's own command (a
  /// pane focus key, a press on the pane): the keys follow the frame, so a
  /// page there is given the keyboard once it is drawn. A tab switch, the app
  /// coming back to the front and a page's own message never call this. A
  /// press at [press] on the page itself is the native side's to tell
  /// ([_pageKeyboard]).
  static void pointedAt(AppNotifier app, {Offset? press}) {
    final pane = app.focusedPane;
    if (pane == null || !pane.isViewer) return;
    for (final host in _hosts) {
      if (!identical(host.widget.pane, pane)) continue;
      if (press != null && host._paintBounds?.contains(press) == true) continue;
      unawaited(host._giveBack(app));
    }
  }

  /// Tells the Linux and Windows runners [keys] (`pageKeysSnapshot` in
  /// keymap_native.dart).
  static Future<void> sendKeys(Map<String, List<String>> keys) async {
    try {
      await channel.invokeMethod<void>('pageKeys', keys);
    } on MissingPluginException {
      // A runner that does not hand a page's keys over yet: the page keeps them.
    } on PlatformException catch (error) {
      appLog.warn('page_keyboard', 'pageKeys failed', error: error);
    }
  }

  static void _pageKey(Object? arguments) {
    if (arguments is! Map) return;
    final text = arguments['stroke'];
    if (text is! String) return;
    final KeyStroke stroke;
    try {
      stroke = KeyStroke.parse(text);
    } on FormatException {
      appLog.warn('page_keyboard', 'pageKey not a stroke');
      return;
    }
    KeymapHost.feed(
      stroke,
      repeat: arguments['repeat'] == true,
      // A prefix the runner took moved the keys to Flutter for the rest of
      // the sequence: once none is pending, the page still focused in Flutter
      // has them back. After a lone chord the page has them already, and the
      // runner answers focusPage without moving them (a prompt in the page
      // keeps them).
      afterSequence: () {
        for (final host in _hosts) {
          if (host._holdsKeyboard && host._page.hasFocus) {
            unawaited(host._giveBack());
          }
        }
      },
    );
  }

  /// The Linux or Windows runner gave Flutter's view the keys a page had lost
  /// by itself (it went, or was hidden). A page still focused in Flutter lets
  /// go, or Dart would think the keys there while they reach nothing. A page
  /// under a menu or a dialog keeps its claim: the keys go back to it as that
  /// closes.
  static void _pageReleased() {
    // Hidden under a menu that left Flutter's focus on it.
    if (transientMenusVisible.value) return;
    for (final host in _hosts) {
      if (!host._holdsKeyboard || !host._page.hasFocus) continue;
      host._holdsKeyboard = false;
      host._page.unfocus();
    }
  }

  /// The page that has the keyboard gives it back to Flutter; for an [asked]
  /// page, only if the page the last focusPage gave it to has it.
  static Future<void> _releasePage({bool asked = false}) async {
    try {
      await channel.invokeMethod<void>('releasePage', asked ? true : null);
    } on MissingPluginException {
      // A platform that never gave a page the keyboard has none to take back.
    } on PlatformException catch (error) {
      appLog.warn('page_keyboard', 'releasePage failed', error: error);
    }
  }

  static void _pageKeyboard(Object? arguments) {
    final app = _app;
    final rect = _rect(arguments);
    if (app == null || rect == null) return;
    final drawn = [
      for (final host in _hosts)
        if (host._drawnAt(rect, app)) host,
    ];
    // Two pages at one rect cannot be told apart, so neither takes the pane.
    if (drawn.length == 1) {
      // A sequence begun from a page ends where a press puts the keys.
      KeymapHost.cancelSequence(drawn.single.context);
      drawn.single._tookKeyboard(app);
    } else {
      appLog.info(
        'page_keyboard',
        'pageKeyboard matched ${drawn.length} of ${_hosts.length} pages',
      );
    }
  }
}

/// Holds a native web view, and its page's place in Flutter's focus.
///
/// Detaches the native web view that Linux and Windows draw above the Flutter
/// window (GTK's overlay, WebView2's window) while Flutter draws there, and
/// while a [TickerMode] mutes it (a pane culled out of view, #5612), where
/// Flutter draws nothing of it. The controller stays with its owner,
/// retaining the loaded page until the widget returns.
///
/// In a tile ([pane]), the page holds the pane's Flutter focus
/// ([TerminalPane.focusViewerInput]) on a node with no text input, so a
/// terminal's input closes when the pane is focused, and it takes the pane
/// when the computer's keyboard moves into it ([PageKeyboard]).
class NativeWebViewHost extends StatefulWidget {
  const NativeWebViewHost({
    super.key,
    required this.child,
    this.visible = true,
    this.pane,
  });

  final Widget child;
  final bool visible;

  /// The tile the page is drawn in; null for a page outside the panes.
  final TerminalPane? pane;

  @override
  State<NativeWebViewHost> createState() => _NativeWebViewHostState();
}

class _NativeWebViewHostState extends State<NativeWebViewHost> {
  final _page = FocusNode(debugLabel: 'Page', skipTraversal: true);

  /// In sight: its tile shown, not muted, and no route over it.
  bool _shown = false;

  /// The computer's keyboard went into this page, and its pane is still the
  /// focused one: a menu or a dialog over it gives the keyboard back as it
  /// closes.
  bool _holdsKeyboard = false;

  /// A focusPage ask is in flight. The native side handles each call in
  /// order, so a release for it sent meanwhile lands right after the grant,
  /// and leaves a page a press gave the keys to since.
  bool _asking = false;

  /// The next focus is the one [_tookKeyboard] asked for: the page already has
  /// the keyboard, so it asks nothing back.
  bool _focusFromPage = false;

  /// A menu opened while the page had Flutter's focus, and nothing has moved
  /// that since.
  bool _menuLeftFocus = false;

  /// The route over the page that took Flutter's focus from it (a dialog):
  /// the keyboard goes back once it has faded away.
  TransitionRoute<Object?>? _over;

  /// Refused focusPage asks, each a frame after the last, before the page is
  /// left without the keyboard: a menu fading over it fails the native hit test.
  static const _asks = 5;

  @override
  void initState() {
    super.initState();
    PageKeyboard._hosts.add(this);
    _page.addListener(_focusChanged);
    if (RuntimePlatform.isLinux || RuntimePlatform.isWindows) {
      transientMenusVisible.addListener(_menusChanged);
    }
    widget.pane?.focusViewerInput = _focus;
  }

  @override
  void didUpdateWidget(NativeWebViewHost oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (identical(oldWidget.pane, widget.pane)) return;
    _release(oldWidget.pane);
    widget.pane?.focusViewerInput = _focus;
  }

  @override
  void dispose() {
    // A closed pane, a page that went: the keys must not stay in a web view
    // nothing draws.
    _letGo();
    PageKeyboard._hosts.remove(this);
    transientMenusVisible.removeListener(_menusChanged);
    _release(widget.pane);
    _page.dispose();
    super.dispose();
  }

  void _release(TerminalPane? pane) {
    if (pane != null && pane.focusViewerInput == _focus) {
      pane.focusViewerInput = null;
    }
  }

  bool _focus() {
    if (!_page.canRequestFocus) return false;
    _page.requestFocus();
    return true;
  }

  /// A menu that takes no focus (the menu bar's) leaves Flutter's on the page,
  /// so no focus change gives the page the keyboard back as it closes; the
  /// press that opened it gave the computer's to Flutter's view.
  void _menusChanged() {
    if (transientMenusVisible.value) {
      _menuLeftFocus = _page.hasFocus;
      return;
    }
    if (_menuLeftFocus && _holdsKeyboard && _page.hasFocus) {
      unawaited(_giveBack());
    }
    _menuLeftFocus = false;
  }

  void _focusChanged() {
    _menuLeftFocus = false;
    if (_page.hasFocus) {
      if (_focusFromPage) {
        _focusFromPage = false;
      } else if (_holdsKeyboard) {
        unawaited(_giveBack());
      }
      return;
    }
    _focusFromPage = false;
    final app = PageKeyboard._app;
    final primary = FocusManager.instance.primaryFocus;
    // Only a page in this tab that already took the keyboard natively (a press
    // on it: pageKeyboard marks it before Flutter's focus moves) has the keys.
    // A pane key or the pointer onto another page has not, nor has a menu, a
    // dialog or a pane, whose Esc and Enter must not go to this page.
    final toPageHere =
        PageKeyboard._hosts.any(
          (host) => identical(host._page, primary) && host._holdsKeyboard,
        ) &&
        app?.panes.contains(widget.pane) == true;
    if (!toPageHere) _letGo();
    final over = primary?.context == null
        ? null
        : ModalRoute.of(primary!.context!);
    _over = over is TransitionRoute<Object?> && over != ModalRoute.of(context)
        ? over
        : null;
    // Another pane or another tab took the keys; a menu or a dialog over the
    // page leaves its pane focused, and gets the page the keyboard back.
    if (!identical(app?.focusedPane, widget.pane)) _holdsKeyboard = false;
  }

  /// The keys leave this page: given or being asked for, it lets them go.
  void _letGo() {
    if (_holdsKeyboard) {
      unawaited(PageKeyboard._releasePage());
    } else if (_asking) {
      _asking = false;
      unawaited(PageKeyboard._releasePage(asked: true));
    }
  }

  /// [pointedBy] is the app whose command moved the pane onto this page; null
  /// when Flutter's focus came back to the page.
  Future<void> _giveBack([AppNotifier? pointedBy]) async {
    final over = _over;
    _over = null;
    // A popped dialog's barrier still fades over the page, and the native hit
    // test refuses a page under it.
    if (pointedBy == null && over != null && !over.isActive) {
      await over.completed;
    }
    for (var ask = 1; ask <= _asks; ask++) {
      // Focus comes back as a dialog pops, and a command's focus lands, before
      // the page is drawn in place: its frame and whether it is shown are read
      // once it is.
      await WidgetsBinding.instance.endOfFrame;
      // A field in the pane's header (the address) keeps the keys it took.
      if (!mounted || !_page.hasFocus || !_shown) return;
      if (pointedBy != null && !pointedBy.panes.contains(widget.pane)) return;
      final rect = _paintBounds;
      if (rect == null) return;
      try {
        _asking = true;
        final bool? taken;
        // Released while it was asked: [_letGo] forgot the ask.
        var letGo = false;
        try {
          taken = await PageKeyboard.channel.invokeMethod<bool>(
            'focusPage',
            PageKeyboard._frame(rect),
          );
        } finally {
          letGo = !_asking;
          _asking = false;
        }
        // Closed while it was asked: dispose released it.
        if (!mounted) return;
        if (taken == true) {
          if (_page.hasFocus) {
            // Flutter's focus left and came back while it was asked: the
            // release went after the grant, so it is asked again.
            if (letGo) continue;
            _holdsKeyboard = true;
            return;
          }
          // Flutter's focus left the page while it was asked (a held pane
          // key's next move, its tab left, a menu, a press on another page):
          // its leaving released this page. A menu over it leaves its pane
          // focused, and the keys come back as it closes; a page a press took
          // since may have lost them to this grant, and takes them again.
          _holdsKeyboard = identical(
            PageKeyboard._app?.focusedPane,
            widget.pane,
          );
          for (final host in PageKeyboard._hosts) {
            if (host._holdsKeyboard && host._page.hasFocus) {
              unawaited(host._giveBack());
            }
          }
          return;
        }
      } on MissingPluginException {
        // A platform that never gave a page the keyboard has no answer.
        return;
      } on PlatformException catch (error) {
        appLog.warn('page_keyboard', 'focusPage failed', error: error);
        return;
      }
    }
    _holdsKeyboard = false;
    appLog.info('page_keyboard', 'page refused focus $_asks times');
  }

  Rect? get _paintBounds {
    final box = context.findRenderObject();
    if (box is! RenderBox || !box.attached || !box.hasSize) return null;
    return MatrixUtils.transformRect(
      box.getTransformTo(null),
      Offset.zero & box.size,
    );
  }

  /// The native frame and Flutter's layout round differently.
  static const _slack = 2.0;

  bool _drawnAt(Rect rect, AppNotifier app) {
    final pane = widget.pane;
    if (pane == null || !_shown || !app.panes.contains(pane)) return false;
    final drawn = _paintBounds;
    return drawn != null &&
        (drawn.left - rect.left).abs() <= _slack &&
        (drawn.top - rect.top).abs() <= _slack &&
        (drawn.right - rect.right).abs() <= _slack &&
        (drawn.bottom - rect.bottom).abs() <= _slack;
  }

  void _tookKeyboard(AppNotifier app) {
    _holdsKeyboard = true;
    if (!_page.hasFocus) _focusFromPage = true;
    app.focusPane(widget.pane!.id);
    _page.requestFocus();
  }

  @override
  Widget build(BuildContext context) {
    final routeCovered = ModalRoute.isCurrentOf(context) == false;
    final muted = !TickerMode.valuesOf(context).enabled;
    _shown = widget.visible && !muted && !routeCovered;
    return Focus(
      focusNode: _page,
      includeSemantics: false,
      child: !RuntimePlatform.isLinux && !RuntimePlatform.isWindows
          ? widget.child
          : ValueListenableBuilder<bool>(
              valueListenable: transientMenusVisible,
              builder: (_, menuVisible, child) =>
                  !_shown || menuVisible ? const SizedBox.shrink() : child!,
              child: widget.child,
            ),
    );
  }
}

/// Reserves Flutter's foreground while a workspace overlay is present.
/// A hidden overlay releases its reservation without losing its own state.
class NativeWebViewCover extends StatefulWidget {
  const NativeWebViewCover({
    super.key,
    required this.child,
    this.active = true,
  });

  final Widget child;
  final bool active;

  @override
  State<NativeWebViewCover> createState() => _NativeWebViewCoverState();
}

class _NativeWebViewCoverState extends State<NativeWebViewCover> {
  VoidCallback? _release;

  void _sync() {
    if (widget.active) {
      _release ??= registerTransientMenu();
    } else {
      _release?.call();
      _release = null;
    }
  }

  @override
  void initState() {
    super.initState();
    _sync();
  }

  @override
  void didUpdateWidget(NativeWebViewCover oldWidget) {
    super.didUpdateWidget(oldWidget);
    _sync();
  }

  @override
  void dispose() {
    _release?.call();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
