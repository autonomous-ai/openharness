import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/auth/cli_link.dart';
import 'package:harness/core/config.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/widgets/link_machine_dialog.dart';

import 'package:harness/shortcuts/app_keymap.dart';
import 'package:harness/shortcuts/keymap_host.dart';

import 'keymap_host_test.dart' show key, MemoryKeymap;
import 'support/password_cli.dart';

Future<void> _pumpDialog(
  WidgetTester tester,
  AppNotifier notifier, {
  AppKeymap? keymap,
}) async {
  tester.view.physicalSize = const Size(900, 700);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final opener = Scaffold(
    body: Builder(
      builder: (context) => TextButton(
        onPressed: () => showLinkMachineDialog(context, notifier),
        child: const Text('open'),
      ),
    ),
  );
  await tester.pumpWidget(
    MaterialApp(
      home: keymap == null
          ? opener
          : KeymapProvider(
              keymap: keymap,
              child: KeymapHost(
                keymap: keymap,
                actions: const {},
                enabled: () => false,
                child: opener,
              ),
            ),
    ),
  );
  await tester.tap(find.text('open'));
  await tester.pumpAndSettle();
}

void main() {
  AppNotifier notifier(PasswordCli cliLink) => AppNotifier(
    config: AppConfig.dev,
    authSession: AuthSession(),
    configStore: null,
    cliLink: cliLink,
  );

  testWidgets(
    'opens on the links; unlink failure is visible and keyboard retryable',
    (tester) async {
      final cli = PasswordCli()
        ..links = CliLinkListResult(
          machines: [
            LinkedMachine(
              machineId: 'build-box',
              fingerprint: 'AAAA·BBBB',
              linkedAt: '2026-09-19 12:00',
            ),
          ],
        )
        ..unlinkError = 'Machine is busy. Try again.';
      final app = notifier(cli);
      addTearDown(app.dispose);
      await _pumpDialog(tester, app);
      expect(find.text('Links from this computer'), findsOneWidget);
      expect(find.text('build-box'), findsOneWidget);
      expect(cli.lists, 1);
      await tester.tap(find.byKey(const Key('unlink-build-box')));
      await tester.pumpAndSettle();
      await key(tester, LogicalKeyboardKey.tab);
      await key(tester, LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(find.text('Machine is busy. Try again.'), findsOneWidget);
      expect(app.linkedMachines, hasLength(1));
      cli.unlinkError = null;
      await key(tester, LogicalKeyboardKey.tab);
      await key(tester, LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(cli.unlinks, ['build-box', 'build-box']);
      expect(find.text('No machines linked yet.'), findsOneWidget);
      await key(tester, LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(find.text('Links from this computer'), findsNothing);
    },
  );

  testWidgets(
    'Back from an unlink returns to the links, Close follows the keymap',
    (tester) async {
      final cli = PasswordCli()
        ..links = CliLinkListResult(
          machines: [
            LinkedMachine(
              machineId: 'build-box',
              fingerprint: 'AAAA·BBBB',
              linkedAt: '2026-09-19 12:00',
            ),
          ],
        );
      final app = notifier(cli);
      final map = MemoryKeymap()
        ..apply(
          jsonEncode({
            'bindings': [
              {'keys': 'escape', 'command': null, 'when': 'picker'},
              {'keys': 'f7', 'command': 'picker.cancel', 'when': 'picker'},
            ],
          }),
        );
      addTearDown(app.dispose);
      addTearDown(map.dispose);
      await _pumpDialog(tester, app, keymap: map);
      await tester.tap(find.byKey(const Key('unlink-build-box')));
      await tester.pumpAndSettle();
      expect(find.text('Unlink machine'), findsOneWidget);
      expect(find.textContaining('sign in to Harness on'), findsOneWidget);
      expect(find.textContaining('password'), findsNothing);
      await key(tester, LogicalKeyboardKey.escape);
      await tester.pumpAndSettle();
      expect(find.text('Unlink machine'), findsOneWidget);
      await key(tester, LogicalKeyboardKey.f7);
      await tester.pumpAndSettle();
      expect(find.text('Links from this computer'), findsOneWidget);
      expect(cli.unlinks, isEmpty);
      expect(
        find.byTooltip(RegExp('Close · f7', caseSensitive: false)),
        findsOneWidget,
      );
      await key(tester, LogicalKeyboardKey.f7);
      await tester.pumpAndSettle();
      expect(find.text('Links from this computer'), findsNothing);
    },
  );
}
