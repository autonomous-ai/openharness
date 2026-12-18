/// Tim's About box, in the style of Vim's boot screen (#5595): About Tim opens
/// it on every platform, with the running version and four rows whose keys
/// come from the shortcut table, each platform's own.
library;

import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/app_shell.dart';
import 'package:harness/shared/theme/app_theme.dart';
import 'package:harness/shortcuts/app_shortcuts.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/widgets/about_tim_dialog.dart';
import 'package:harness/widgets/in_window_menu_bar.dart';
import 'package:package_info_plus/package_info_plus.dart';

import 'elements_gallery_test.dart' show NearlyComparator;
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
        tester.binding.defaultBinaryMessenger.handlePlatformMessage(
          'harness/app_menu',
          const StandardMethodCodec().encodeMethodCall(
            const MethodCall('showAbout'),
          ),
          (_) {},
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

      // And its ×, clicked as a person does.
      await openAbout(tester);
      expect(box, findsOneWidget);
      await tap(tester, 'about-tim-close');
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

  // A route sits on the app itself, where Flutter's fallback text style draws
  // every line with a yellow double underline unless the box brings its own
  // (#5654): Tim 1.4.80 shipped that way. So the box is opened as a person
  // opens it, never inside a test's Scaffold.
  testWidgets(
    'About Tim, opened from the menu, draws its text in its own style',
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
      // The icon decoded before the image is taken, as the gallery does (#5373).
      await tester.runAsync(
        () => precacheImage(
          const AssetImage('assets/app_icon.png'),
          tester.element(find.byType(Scaffold)),
        ),
      );

      await openAbout(tester);

      final box = find.byKey(const ValueKey('about-tim'));
      expect(box, findsOneWidget);
      final lines = find.descendant(of: box, matching: find.byType(RichText));
      expect(lines, findsAtLeastNWidgets(12));
      for (final line in lines.evaluate()) {
        final text = (line.widget as RichText).text;
        expect(
          text.style?.decoration ?? TextDecoration.none,
          TextDecoration.none,
          reason: '"${text.toPlainText()}" is drawn in ${text.style}',
        );
      }

      // The route as it shows the box: the veil, the box on it, its icon and
      // ×, without the debug build's ribbon, which Windows has not. Words are
      // left out, as in the gallery, since hosts smooth them apart.
      final previous = goldenFileComparator;
      final comparator = NearlyComparator(
        (previous as LocalFileComparator).basedir.resolve(
          'about_tim_test.dart',
        ),
      );
      goldenFileComparator = comparator;
      addTearDown(() => goldenFileComparator = previous);
      comparator.words = [
        for (final text in find.byType(RichText).evaluate())
          tester.getRect(find.byElementPredicate((e) => e == text)).inflate(2),
      ];
      await expectLater(box, matchesGoldenFile('goldens/about-tim-route.png'));

      await tester.pumpWidget(const SizedBox());
      app.dispose();
    },
  );

  // The box is dark in both themes, so its × has to read on #121212 while the
  // app is light too: hovered and pressed, not only at rest.
  testWidgets('the close control reads on the dark box in a light theme', (
    tester,
  ) async {
    final before = AppTheme.brightness.value;
    AppTheme.brightness.value = Brightness.light;
    addTearDown(() => AppTheme.brightness.value = before);
    await tester.pumpWidget(
      MaterialApp(
        theme: buildAppTheme(brightness: Brightness.light),
        home: const Scaffold(body: AboutTimBox(version: '9.8.7')),
      ),
    );

    double luminance(Color c) => c.computeLuminance();
    double contrast(Color a, Color b) {
      final (hi, lo) = luminance(a) > luminance(b)
          ? (luminance(a), luminance(b))
          : (luminance(b), luminance(a));
      return (hi + .05) / (lo + .05);
    }

    final close = find.byKey(const ValueKey('about-tim-close'));
    final buttonFinder = find.descendant(
      of: close,
      matching: find.byWidgetPredicate((w) => w is ButtonStyleButton),
    );
    // The wash under the ×, as the button takes it: its own style first,
    // then its icon-button theme.
    Color wash(WidgetState state) {
      final button = tester.widget<ButtonStyleButton>(buttonFinder);
      final theme = IconButtonTheme.of(tester.element(buttonFinder)).style;
      return (button.style?.overlayColor ?? theme?.overlayColor)?.resolve({
            state,
          }) ??
          const Color(0x00000000);
    }

    // The × as drawn.
    Color ink() => tester
        .widget<RichText>(
          find.descendant(of: close, matching: find.byType(RichText)),
        )
        .text
        .style!
        .color!;

    void readsOnTheBox(WidgetState state) {
      final ground = Color.alphaBlend(wash(state), AboutTimBox.ground);
      expect(
        contrast(ink(), ground),
        greaterThanOrEqualTo(3),
        reason: '${state.name}: × ${ink()} on $ground',
      );
      // A wash drawn for a dark ground lifts it; one for a light ground
      // darkens a box that is already near black, and shows nothing.
      expect(
        luminance(ground),
        greaterThan(luminance(AboutTimBox.ground)),
        reason: '${state.name}: wash ${wash(state)}',
      );
    }

    // Under the pointer, then held down, as a person closes it.
    final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
    addTearDown(mouse.removePointer);
    await mouse.addPointer(location: Offset.zero);
    await mouse.moveTo(tester.getCenter(close));
    await tester.pumpAndSettle();
    readsOnTheBox(WidgetState.hovered);
    await mouse.down(tester.getCenter(close));
    await tester.pump();
    readsOnTheBox(WidgetState.pressed);
    await mouse.up();
  });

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
