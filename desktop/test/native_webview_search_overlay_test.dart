import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/screens/swarm_screen.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/shortcuts/app_keymap.dart';
import 'package:harness/state/swarm_catalog.dart';
import 'package:harness/widgets/native_webview_host.dart';
import 'package:harness/widgets/transient_menus.dart';

import 'keymap_host_test.dart' show MemoryKeymap, key;
import 'resource_picker_test.dart' show fixture;
import 'support/real_fonts.dart';

void main() {
  setUpAll(loadRealFonts);

  testWidgets('Models search hides native viewers until the picker closes', (
    tester,
  ) async {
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
      expect(find.text('Retained native viewer'), findsNothing);
      final releaseNested = registerTransientMenu(() {});
      await tester.tap(find.byKey(const ValueKey('search-close')));
      await tester.pumpAndSettle();
      expect(transientMenusVisible.value, isTrue);
      expect(find.text('Retained native viewer'), findsNothing);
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
}
