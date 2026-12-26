import 'swarm_interactions_test.dart' show chord;

import 'dart:async';

import 'package:flutter/gestures.dart' show kDoubleTapTimeout;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/app_shell.dart';
import 'package:harness/clipboard/native_clipboard_messenger.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/widgets/terminal_panel.dart';
import 'package:harness/screens/swarm_screen.dart';
import 'package:harness/settings/settings_screen.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/state/app_state.dart';
import 'package:harness/state/pane_preset.dart';
import 'package:harness/widgets/account_menu.dart';
import 'package:harness/widgets/setup_tour.dart';

import 'swarm_state_test.dart' show createApp;
import 'terminal_clipboard_test.dart' show liveSession;

Future<void> _menu(WidgetTester tester, String method) {
  final result = Completer<void>();
  const codec = StandardMethodCodec();
  tester.binding.defaultBinaryMessenger.handlePlatformMessage(
    'harness/app_menu',
    codec.encodeMethodCall(MethodCall(method)),
    (reply) {
      try {
        codec.decodeEnvelope(reply!);
        result.complete();
      } catch (error, stack) {
        result.completeError(error, stack);
      }
    },
  );
  return result.future;
}

Future<void> _mount(WidgetTester tester, AppNotifier app) async {
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = const Size(1280, 800);
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  app.status = AppStatus.authenticated;
  await tester.pumpWidget(
    ProviderScope(
      overrides: [appStateProvider.overrideWithValue(app)],
      child: HarnessApp(authenticatedScreen: _swarm),
    ),
  );
  await tester.pump();
}

void main() {
  testWidgets('Edit Paste uses the focused terminal picture path', (
    tester,
  ) async {
    final app = createApp()..status = AppStatus.authenticated;
    app.stateOf('m')!.terminalImagePasteAvailable = true;
    final frames = <TerminalBinaryFrame>[];
    final controls = <String>[];
    final session = liveSession(
      'a0',
      frames,
      engine: 'claude',
      controls: controls,
    );
    const channel = MethodChannel('harness/clipboard_image');
    final messenger = tester.binding.defaultBinaryMessenger;
    final picture = Uint8List.fromList([137, 80, 78, 71]);
    messenger.setMockMethodCallHandler(channel, (call) async {
      expect(call.method, 'readImagePng');
      expect(call.arguments, true);
      return picture;
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    await tester.pumpWidget(
      ProviderScope(
        overrides: [appStateProvider.overrideWithValue(app)],
        child: HarnessApp(
          authenticatedScreen: (_) => Scaffold(
            body: TerminalPanel(notifier: app, session: session, focused: true),
          ),
        ),
      ),
    );
    await tester.pump();
    await tester.tapAt(tester.getCenter(find.byType(TerminalPanel)));
    await tester.pump(kDoubleTapTimeout);
    // Answered once the agent has the picture.
    final pasted = _menu(tester, 'paste');
    await tester.pump();
    expect(controls, contains('terminal_chunked_upload_begin'));
    await session.handleFrame('terminal_chunked_upload_begin_result', {
      'streamId': session.streamId,
      'accepted': true,
    });
    await tester.pump();
    expect(frames.single.kind, TerminalBinaryKind.imagePaste);
    expect(frames.single.bytes, picture);
    await session.handleFrame('terminal_paste_image_result', {
      'streamId': session.streamId,
      'outcome': 'clipboard',
    });
    await pasted;
    await tester.pumpWidget(const SizedBox());
    session.dispose();
    app.dispose();
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

  testWidgets('Edit Paste reads a Flutter field through the clipboard reader', (
    tester,
  ) async {
    final app = createApp()..status = AppStatus.authenticated;
    final field = TextEditingController(text: 'old');
    addTearDown(field.dispose);
    final messenger = tester.binding.defaultBinaryMessenger;
    final reader = NativeClipboardMessenger.over(messenger);
    const channel = MethodChannel('harness/clipboard_image');
    final text = Completer<String>();
    var reads = 0;
    messenger.setMockMethodCallHandler(channel, (call) async {
      if (call.method == 'hasText') return true;
      expect(call.method, 'readText');
      reads++;
      return text.future;
    });
    messenger.setMockMessageHandler(SystemChannels.platform.name, (
      message,
    ) async {
      final method = SystemChannels.platform.codec.decodeMethodCall(message);
      if (!method.method.startsWith('Clipboard.')) return null;
      return reader.send(SystemChannels.platform.name, message);
    });
    addTearDown(() {
      messenger.setMockMethodCallHandler(channel, null);
      messenger.setMockMessageHandler(SystemChannels.platform.name, null);
    });
    await tester.pumpWidget(
      ProviderScope(
        overrides: [appStateProvider.overrideWithValue(app)],
        child: HarnessApp(
          authenticatedScreen: (_) =>
              Scaffold(body: TextField(controller: field, autofocus: true)),
        ),
      ),
    );
    await tester.pump();
    field.selection = const TextSelection(baseOffset: 0, extentOffset: 3);
    await _menu(tester, 'paste');
    await tester.pump();
    expect(reads, 1);
    expect(field.text, 'old');
    text.complete('new');
    await tester.pump();
    expect(field.text, 'new');
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

  testWidgets('desktop shell preserves platform text size and contrast', (
    tester,
  ) async {
    final app = createApp()..status = AppStatus.authenticated;
    tester.platformDispatcher.textScaleFactorTestValue = 1.6;
    tester.platformDispatcher.accessibilityFeaturesTestValue =
        const FakeAccessibilityFeatures(highContrast: true);
    addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
    addTearDown(tester.platformDispatcher.clearAccessibilityFeaturesTestValue);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [appStateProvider.overrideWithValue(app)],
        child: HarnessApp(
          authenticatedScreen: (_) =>
              const Scaffold(body: Text('Readable desktop controls')),
        ),
      ),
    );
    await tester.pump();
    final context = tester.element(find.text('Readable desktop controls'));
    expect(MediaQuery.textScalerOf(context).scale(10), 16);
    expect(MediaQuery.highContrastOf(context), isTrue);
    final theme = Theme.of(context);
    final rim = theme.outlinedButtonTheme.style!.side!.resolve({})!;
    expect(rim.width, 2);
    expect(rim.color.a, greaterThan(.5));
    expect(theme.textTheme.bodyMedium!.fontFamily, grid.AppType.sansFamily);
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  });

  testWidgets('held app menu commands open only one dialog', (tester) async {
    final app = createApp();
    await _mount(tester, app);
    final first = _menu(tester, 'showShortcuts');
    final repeated = _menu(tester, 'showShortcuts');
    await tester.pump(const Duration(milliseconds: 300));
    await repeated;
    expect(find.byType(Dialog), findsOneWidget);
    await _menu(tester, 'showLayout');
    expect(find.byType(Dialog), findsOneWidget);
    Navigator.of(tester.element(find.byType(Dialog))).pop();
    await tester.pump(const Duration(milliseconds: 300));
    await first;
    expect(find.byType(Dialog), findsNothing);
    final reopened = _menu(tester, 'showShortcuts');
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.byType(Dialog), findsOneWidget);
    Navigator.of(tester.element(find.byType(Dialog))).pop();
    await tester.pump(const Duration(milliseconds: 300));
    await reopened;
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  });

  testWidgets('repeated layout menu shortcut cycles the visible palette', (
    tester,
  ) async {
    final app = createApp();
    for (var i = 0; i < 3; i++) {
      await app.addAgentToSwarm('m', 'a$i');
    }
    await _mount(tester, app);
    final before = app.presetFor(3);
    final opened = _menu(tester, 'showLayout');
    final beforeFirstFrame = _menu(tester, 'showLayout');
    await tester.pump(const Duration(milliseconds: 300));
    await beforeFirstFrame;
    await _menu(tester, 'showLayout');
    await _menu(tester, 'showShortcuts');
    await tester.pump();
    expect(find.byType(Dialog), findsOneWidget);
    expect(app.presetFor(3), before);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pump(const Duration(milliseconds: 300));
    await opened;
    expect(app.presetFor(3), PanePreset.forCount(3)[1]);
    expect(find.byType(Dialog), findsNothing);
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  });

  // A dropdown is an overlay entry, which stays above every route: a dialog or
  // page opened while one is up must close it first, or its rows stay live
  // over the modal (Sign out behind Check for Updates).
  testWidgets('a dialog or page that opens closes the open dropdown', (
    tester,
  ) async {
    final app = createApp();
    await _mount(tester, app);
    Future<void> openMenu() async {
      unawaited(
        showAccountMenu(
          tester.element(find.byType(SwarmScreen)),
          name: 'Tim',
          email: 'tim@example.com',
        ),
      );
      await tester.pump();
      expect(find.byType(AccountMenu), findsOneWidget);
    }

    await openMenu();
    final shortcuts = _menu(tester, 'showShortcuts');
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.byType(Dialog), findsOneWidget);
    expect(find.byType(AccountMenu), findsNothing);
    Navigator.of(tester.element(find.byType(Dialog))).pop();
    await tester.pump(const Duration(milliseconds: 300));
    await shortcuts;

    // Settings from the app menu (a page, not a dialog) too.
    await openMenu();
    final settings = _menu(tester, 'settings');
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.byType(SettingsScreen), findsOneWidget);
    expect(find.byType(AccountMenu), findsNothing);
    Navigator.of(tester.element(find.byType(SettingsScreen))).pop();
    await tester.pump(const Duration(milliseconds: 300));
    await settings;
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  });

  testWidgets('app menu dialogs do not open over Settings', (tester) async {
    final app = createApp();
    await _mount(tester, app);
    await chord(tester, LogicalKeyboardKey.comma);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.byType(SettingsScreen), findsOneWidget);
    for (final method in ['showShortcuts', 'showLayout']) {
      await _menu(tester, method);
    }
    await tester.pump();
    expect(find.byType(Dialog), findsNothing);
    expect(find.byType(SettingsScreen), findsOneWidget);
    Navigator.of(tester.element(find.byType(SettingsScreen))).pop();
    await tester.pump(const Duration(milliseconds: 300));
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  });

  // Help ▸ Welcome Tour (macOS native menu, Linux menu bar): the first-run
  // slides again, full window, with no install line.
  testWidgets('Welcome Tour shows the slides until Escape or Close', (
    tester,
  ) async {
    final app = createApp();
    await _mount(tester, app);

    final shown = _menu(tester, 'welcomeTour');
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.byType(SetupTour), findsOneWidget);
    expect(find.text(tourTagline), findsOneWidget);
    expect(find.byKey(const ValueKey('tour-install-line')), findsNothing);
    // Held or repeated, the menu opens one tour.
    await _menu(tester, 'welcomeTour');
    await _menu(tester, 'showShortcuts');
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.byType(SetupTour), findsOneWidget);
    expect(find.byType(Dialog), findsNothing);

    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    await shown;
    expect(find.byType(SetupTour), findsNothing);

    final again = _menu(tester, 'welcomeTour');
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    await tester.tap(find.byKey(const ValueKey('tour-close')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    await again;
    expect(find.byType(SetupTour), findsNothing);

    await tester.pumpWidget(const SizedBox());
    app.dispose();
  });
}

/// The screen the desktop app mounts once signed in — the argument `HarnessApp`
/// now takes, so the shell itself does not have to know about either app.
Widget _swarm(AppNotifier app) => SwarmScreen(notifier: app);
