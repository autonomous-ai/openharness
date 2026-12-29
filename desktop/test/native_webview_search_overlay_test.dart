import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/runtime_platform.dart';
import 'package:harness/screens/swarm_screen.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/shortcuts/app_keymap.dart';
import 'package:harness/state/swarm_catalog.dart';
import 'package:harness/widgets/native_webview_host.dart';
import 'package:harness/widgets/transient_menus.dart';

import 'keymap_host_test.dart' show MemoryKeymap, key;
import 'resource_picker_test.dart' show field, fixture, search;
import 'support/open_harness.dart';
import 'support/real_fonts.dart';
import 'swarm_screen_test.dart' show mount;

void main() {
  setUpAll(loadRealFonts);

  testWidgets('Models search hides native viewers until the picker closes', (
    tester,
  ) async {
    // A Mac draws the page inside Flutter's own layers, so it stays there.
    final whileCovered = RuntimePlatform.isLinux || RuntimePlatform.isWindows
        ? findsNothing
        : findsOneWidget;
    final app = await fixture();
    final projects = SwarmProjectStore();
    final keymap = MemoryKeymap();
    try {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(1280, 800);
      addTearDown(tester.view.resetPhysicalSize);
      addTearDown(tester.view.resetDevicePixelRatio);
      await tester.pumpWidget(
        MaterialApp(
          theme: grid.buildAppTheme(brightness: Brightness.dark),
          builder: (_, child) => KeymapProvider(
            keymap: keymap,
            child: Stack(
              children: [
                const NativeWebViewHost(child: Text('Retained native viewer')),
                child!,
              ],
            ),
          ),
          home: SwarmScreen(
            notifier: app,
            nativeTabs: false,
            projectStore: projects,
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Retained native viewer'), findsOneWidget);
      await key(tester, LogicalKeyboardKey.keyI, cmd: true);
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('swarm-search-input')), findsOneWidget);
      expect(transientMenusVisible.value, isTrue);
      expect(find.text('Retained native viewer'), whileCovered);
      final releaseNested = registerTransientMenu(() {});
      await tester.tap(find.byKey(const ValueKey('search-close')));
      await tester.pumpAndSettle();
      expect(transientMenusVisible.value, isTrue);
      expect(find.text('Retained native viewer'), whileCovered);
      releaseNested();
      await tester.pump();
      expect(transientMenusVisible.value, isFalse);
      expect(find.text('Retained native viewer'), findsOneWidget);
      await key(tester, LogicalKeyboardKey.keyI, cmd: true);
      await tester.pumpAndSettle();
      expect(transientMenusVisible.value, isTrue);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
      expect(transientMenusVisible.value, isFalse);
      expect(tester.takeException(), isNull);
    } finally {
      await tester.pumpWidget(const SizedBox.shrink());
      app.dispose();
      projects.dispose();
    }
  });

  testWidgets('search still hides native viewers after its dialog closes', (
    tester,
  ) async {
    final app = await fixture();
    await mount(tester, app);
    await openHarnessPicker(tester);
    await tester.enterText(field, ':qwen');
    await tester.pump();
    final controller = search(tester);
    controller.move(
      controller.rows.indexWhere((row) => row.modelId == 'model:local:qwen') -
          controller.cursor,
    );
    await tester.pumpAndSettle();
    expect(transientMenusVisible.value, isTrue);
    await key(tester, LogicalKeyboardKey.keyP, cmd: true, shift: true);
    await tester.pumpAndSettle();
    final commands = find.byKey(const ValueKey('resource-command-picker'));
    expect(commands, findsOneWidget);
    await key(tester, LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(commands, findsNothing);
    expect(field, findsOneWidget);
    expect(transientMenusVisible.value, isTrue);
    await key(tester, LogicalKeyboardKey.escape);
    await tester.pumpAndSettle();
    expect(field, findsNothing);
    expect(transientMenusVisible.value, isFalse);
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  });
}
