/// Tim's About box, in the style of Vim's boot screen (#5595): About Tim opens
/// it on every platform, with the running version and four rows whose keys
/// come from the shortcut table, each platform's own.
library;

import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/app_shell.dart';
import 'package:harness/shortcuts/app_shortcuts.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/widgets/about_tim_dialog.dart';
import 'package:harness/widgets/in_window_menu_bar.dart';
import 'package:package_info_plus/package_info_plus.dart';

import 'swarm_state_test.dart' show createApp;

void main() {
  PackageInfo.setMockInitialValues(
    appName: 'Tim',
    packageName: 'ai.autonomous.harness',
    version: '9.8.7',
    buildNumber: '987',
    buildSignature: '',
  );

  /// The screen behind the box: the menu a person clicks on this platform.
  /// macOS has none in the window; its native About Tim sends `showAbout`.
  Widget menu() => Scaffold(
    body: Column(
      children: [
        switch (defaultTargetPlatform) {
          TargetPlatform.windows => const InWindowMenuBar(compact: true),
          TargetPlatform.linux => const InWindowMenuBar(visible: true),
          _ => const SizedBox.shrink(),
        },
        const Expanded(child: SizedBox.shrink()),
      ],
    ),
  );

  Future<void> settle(WidgetTester tester) async {
    for (var i = 0; i < 4; i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
  }

  Future<void> tap(WidgetTester tester, String key) async {
    final target = find.byKey(Key(key)).hitTestable();
    expect(target, findsOneWidget, reason: key);
    await tester.tap(target);
    await settle(tester);
  }

  /// About Tim, as a person opens it here.
  Future<void> openAbout(WidgetTester tester) async {
    switch (defaultTargetPlatform) {
      case TargetPlatform.windows:
        await tap(tester, 'app-menu-button');
        await tap(tester, 'app-menu-section-tim');
        await tap(tester, 'menu-bar-about');
      case TargetPlatform.linux:
        await tap(tester, 'menu-bar-tim');
        await tap(tester, 'menu-bar-about');
      default:
        final answered = Completer<void>();
        tester.binding.defaultBinaryMessenger.handlePlatformMessage(
          'harness/app_menu',
          const StandardMethodCodec().encodeMethodCall(
            const MethodCall('showAbout'),
          ),
          (_) => answered.complete(),
        );
        await settle(tester);
    }
  }

  testWidgets(
    'About Tim shows TIM - Tmux IMproved, the version and this platform\'s keys',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(1280, 800);
      addTearDown(tester.view.reset);
      final app = createApp()..status = AppStatus.authenticated;
      await tester.pumpWidget(
        ProviderScope(
          overrides: [appStateProvider.overrideWithValue(app)],
          child: HarnessApp(authenticatedScreen: (_) => menu()),
        ),
      );
      await tester.pump();

      await openAbout(tester);

      final box = find.byKey(const ValueKey('about-tim'));
      expect(box, findsOneWidget);
      Finder inBox(Finder target) => find.descendant(of: box, matching: target);
      expect(inBox(find.text('TIM - Tmux IMproved')), findsOneWidget);
      expect(inBox(find.text('version 9.8.7')), findsOneWidget);
      expect(inBox(find.text('by autonomous.ai')), findsOneWidget);
      expect(
        inBox(find.text('© 2026 autonomous.ai. All rights reserved.')),
        findsOneWidget,
      );
      expect(
        inBox(
          find.byWidgetPredicate(
            (w) =>
                w is Image &&
                w.image is AssetImage &&
                (w.image as AssetImage).assetName == 'assets/app_icon.png',
          ),
        ),
        findsOneWidget,
      );

      // Each row is `type <keys> <text>` on one line, its keys the table's
      // as this platform maps them, and the columns line up.
      final table = {
        for (final shortcut in appShortcuts()) shortcut.action: shortcut,
      };
      final types = inBox(find.text('type'));
      expect(types, findsNWidgets(4));
      final keyLefts = <double>{};
      final textLefts = <double>{};
      var i = 0;
      for (final (action, text) in [
        (ShortcutAction.newAgent, 'for a new agent'),
        (ShortcutAction.newSwarm, 'for a new tab'),
        (ShortcutAction.showLayout, 'to change the layout'),
        (ShortcutAction.zoomPane, 'to zoom a pane, or put it back'),
      ]) {
        final keys = inBox(
          find.text(describeShortcut(table[action]!.activator)),
        );
        final words = inBox(find.text(text));
        expect(keys, findsOneWidget, reason: action.name);
        expect(words, findsOneWidget, reason: action.name);
        // By their tops: the test font is wide enough to wrap the last text.
        final line = tester.getTopLeft(types.at(i++)).dy;
        expect(tester.getTopLeft(keys).dy, moreOrLessEquals(line, epsilon: 1));
        expect(tester.getTopLeft(words).dy, moreOrLessEquals(line, epsilon: 1));
        keyLefts.add(tester.getTopLeft(keys).dx);
        textLefts.add(tester.getTopLeft(words).dx);
      }
      expect(keyLefts, hasLength(1));
      expect(textLefts, hasLength(1));

      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await settle(tester);
      expect(box, findsNothing);

      await tester.pumpWidget(const SizedBox());
      app.dispose();
    },
    variant: TargetPlatformVariant({
      TargetPlatform.macOS,
      TargetPlatform.windows,
      TargetPlatform.linux,
    }),
  );

  // A row reads its keys from the table: an action gone from it fails here,
  // rather than printing keys nobody binds.
  testWidgets('a row whose action left the table fails in debug', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        home: AboutTimBox(
          version: '9.8.7',
          shortcuts: [
            for (final shortcut in appShortcuts())
              if (shortcut.action != ShortcutAction.zoomPane) shortcut,
          ],
        ),
      ),
    );
    expect(
      tester.takeException(),
      isA<AssertionError>().having(
        (e) => e.message,
        'message',
        contains('zoomPane'),
      ),
    );
  });
}
