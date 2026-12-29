/// The app is Tim where a person reads its name: the window's title, the app
/// menu and About (#5407). The product, its account and the CLI stay Harness.
library;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/app_shell.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/measurement/product_measurement.dart';
import 'package:harness/screens/login_screen.dart';
import 'package:harness/shared/theme/app_theme.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/widgets/in_window_menu_bar.dart';
import 'package:package_info_plus/package_info_plus.dart';

import 'support/memory_key_value_store.dart';

void main() {
  PackageInfo.setMockInitialValues(
    appName: 'Harness',
    packageName: 'ai.autonomous.harness',
    version: '1.2.80',
    buildNumber: '80',
    buildSignature: '',
  );

  testWidgets(
    'the window is Tim, and About, as the Mac menu opens it, says Tim',
    (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(1100, 760);
      addTearDown(tester.view.reset);
      final usage = ProductMeasurement(
        surface: 'desktop',
        automatic: false,
        setupStorage: MemoryKeyValueStore(),
        sendSetup: (_) async => {'accepted': true},
      );
      await usage.setupChoiceReady;
      final app =
          AppNotifier(
              config: AppConfig.dev,
              authSession: AuthSession(storage: MemoryKeyValueStore()),
              productMeasurement: usage,
            )
            ..signedIn = false
            ..status = AppStatus.unauthenticated;
      addTearDown(app.dispose);
      await tester.pumpWidget(
        ProviderScope(
          overrides: [appStateProvider.overrideWithValue(app)],
          child: HarnessApp(
            authenticatedScreen: (_) => const SizedBox.shrink(),
          ),
        ),
      );
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.byType(LoginScreen), findsOneWidget);
      expect(
        tester.widget<MaterialApp>(find.byType(MaterialApp).first).title,
        'Tim',
      );

      // About…, as the native app menu reports it.
      tester.binding.defaultBinaryMessenger.handlePlatformMessage(
        'harness/app_menu',
        const StandardMethodCodec().encodeMethodCall(
          const MethodCall('showAbout'),
        ),
        (_) {},
      );
      await tester.pumpAndSettle();
      final about = find.byKey(const ValueKey('about-tim'));
      expect(about, findsOneWidget);
      expect(
        find.descendant(of: about, matching: find.text('TIM - Tmux IMproved')),
        findsOneWidget,
      );
      expect(
        find.descendant(of: about, matching: find.textContaining('Harness')),
        findsNothing,
      );
    },
  );

  testWidgets('the app menu is Tim, with About Tim and Quit Tim', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(900 * 2, 700 * 2);
    tester.view.devicePixelRatio = 2;
    addTearDown(tester.view.reset);
    final actions = <String>[];
    var quits = 0;
    await tester.pumpWidget(
      MaterialApp(
        theme: buildAppTheme(brightness: Brightness.dark),
        home: Scaffold(
          body: Column(
            children: [
              InWindowMenuBar(
                onAction: (action) async => actions.add(action),
                onQuit: () async => quits++,
                visible: true,
              ),
              const Expanded(child: SizedBox.shrink()),
            ],
          ),
        ),
      ),
    );

    expect(find.text('Tim'), findsOneWidget);
    expect(find.text('Harness'), findsNothing);
    await tester.tap(find.text('Tim'));
    await tester.pumpAndSettle();
    expect(find.text('About Tim'), findsOneWidget);
    expect(find.text('Quit Tim'), findsOneWidget);
    await tester.tap(find.text('About Tim'));
    await tester.pumpAndSettle();
    expect(actions, ['showAbout']);

    await tester.tap(find.text('Tim'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Quit Tim'));
    await tester.pumpAndSettle();
    expect(quits, 1);
  });
}
