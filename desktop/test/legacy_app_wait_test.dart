/// Tim opened while a Harness.app from before the rename is still open
/// (#5407): it took over Harness's daemon and every agent's terminal ended.
/// Now the window says so and builds no app state — no daemon check or
/// restart, no tabs — until Harness has quit; then the launch goes on.
library;

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/app_shell.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/update/install_move.dart';

import 'boot_flow_widget_test.dart' show makeNotifier;

void main() {
  testWidgets('Tim waits for an open Harness, asks it to quit, then opens', (
    tester,
  ) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1280, 800);
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final app = makeNotifier(AppStatus.authenticated);
    addTearDown(app.dispose);
    var created = false;
    var quitAsked = 0;
    final gone = Completer<void>();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          appStateProvider.overrideWith((ref) {
            created = true;
            return app;
          }),
        ],
        child: HarnessApp(
          deferFirstScreen: false,
          legacyApp: LegacyAppOpen(
            quit: () async => quitAsked++,
            gone: gone.future,
          ),
          authenticatedScreen: (_) =>
              const Scaffold(body: Center(child: Text('Workspace'))),
        ),
      ),
    );

    expect(find.text('Quit Harness to finish moving to Tim.'), findsOneWidget);
    expect(created, isFalse, reason: 'no app state while Harness is open');
    expect(find.byType(RootShell), findsNothing);

    await tester.tap(find.widgetWithText(FilledButton, 'Quit Harness'));
    await tester.pump();
    expect(quitAsked, 1);
    // Asked is not quit: Harness may ask the person first.
    expect(created, isFalse);
    expect(find.text('Quit Harness to finish moving to Tim.'), findsOneWidget);

    gone.complete();
    await tester.pump(); // Hears it.
    await tester.pump(); // Builds the app.
    expect(created, isTrue);
    expect(find.text('Workspace'), findsOneWidget);
    expect(find.text('Quit Harness to finish moving to Tim.'), findsNothing);
  });
}
