import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/usage_page.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';

import 'viewer_app_fixture.dart';

/// What makes the phone ask a machine `usage_read` (#5312): the Usage page opening, and that
/// machine's turn ending while the page is open. Nothing on a clock, and nothing with the page
/// closed.
void main() {
  /// A phone with machines `m` and `n` connected, each answering `usage_read` with a Claude
  /// figure. Signed in on the real clock: the rig settles on zero-length timers, which a widget
  /// test's fake clock only fires when pumped.
  Future<ViewerRig> phone(WidgetTester tester) async {
    final rig = (await tester.runAsync(
      () => signedInWith({
        'm': ['a'],
        'n': ['b'],
      }),
    ))!;
    for (final machineId in ['m', 'n']) {
      rig.conn(machineId).answers['usage_read'] = (_) => {
        'providers': [
          {
            'provider': 'claude',
            'outcome': 'answered',
            'httpStatus': 200,
            'body': {
              'seven_day': {'utilization': 40, 'resets_at': null},
            },
          },
        ],
      };
    }
    return rig;
  }

  int reads(ViewerRig rig, String machineId) =>
      rig.conn(machineId).asked.where((type) => type == 'usage_read').length;

  final navigator = GlobalKey<NavigatorState>();

  /// The Usage page opened over Settings, as a person opens it.
  Future<void> open(WidgetTester tester, ViewerRig rig) async {
    await tester.pumpWidget(
      MaterialApp(
        navigatorKey: navigator,
        theme: buildAppTheme(brightness: Brightness.dark),
        home: const SizedBox(),
      ),
    );
    navigator.currentState!.push(
      MaterialPageRoute<void>(
        builder: (_) =>
            UsagePage(notifier: rig.app, now: tester.binding.clock.now),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(seconds: 1));
  }

  /// The page closed, and the app with it: nothing left running.
  Future<void> close(WidgetTester tester, ViewerRig rig) async {
    if (navigator.currentState!.canPop()) navigator.currentState!.pop();
    await tester.pump(const Duration(seconds: 1));
    rig.app.dispose();
    await tester.pumpWidget(const SizedBox());
  }

  testWidgets('the Usage page reads every connected machine when it opens', (
    tester,
  ) async {
    final rig = await phone(tester);
    await open(tester, rig);

    expect(reads(rig, 'm'), 1);
    expect(reads(rig, 'n'), 1);
    expect(find.text('60% remaining'), findsWidgets);
    await close(tester, rig);
  });

  testWidgets("a machine's turn_ended reads that machine while the page is "
      'open', (tester) async {
    final rig = await phone(tester);
    await open(tester, rig);
    await tester.pump(const Duration(minutes: 1));

    await rig.app.handleEventForTest('m', {
      'type': 'turn_ended',
      'payload': {'agentId': 'a'},
    });
    await tester.pump();

    expect(reads(rig, 'm'), 2);
    expect(reads(rig, 'n'), 1);
    await close(tester, rig);
  });

  testWidgets('a machine that redials while the page is open keeps its card, '
      'and its trailing read lands once it is back', (tester) async {
    final rig = await phone(tester);
    await open(tester, rig);
    expect(find.text('Machine m'), findsOneWidget);

    // m's turn ends inside its minute: one trailing read, due at the minute's end.
    await rig.app.handleEventForTest('m', {
      'type': 'turn_ended',
      'payload': {'agentId': 'a'},
    });
    await tester.pump();
    expect(reads(rig, 'm'), 1);

    // Its socket drops and redials across that moment, as a return from a pocket redials a
    // quiet one.
    rig.app.connectionStatusForTest('m', ConnectionStatus.reconnecting);
    await tester.pump(const Duration(seconds: 30));
    rig.app.connectionStatusForTest('m', ConnectionStatus.connecting);
    await tester.pump(const Duration(seconds: 40));
    expect(find.text('Machine m'), findsOneWidget, reason: 'kept, redialling');
    expect(reads(rig, 'm'), 1, reason: 'nobody to ask yet');

    rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
    await tester.pump(const Duration(seconds: 1));
    expect(reads(rig, 'm'), 2, reason: 'the trailing read, once it is back');
    expect(find.text('Machine m'), findsOneWidget);
    expect(reads(rig, 'n'), 1);
    await close(tester, rig);
  });

  testWidgets('an idle hour with the page open reads each machine once', (
    tester,
  ) async {
    final rig = await phone(tester);
    await open(tester, rig);

    for (var minute = 0; minute < 60; minute++) {
      await tester.pump(const Duration(minutes: 1));
    }

    expect(reads(rig, 'm'), 1);
    expect(reads(rig, 'n'), 1);
    await close(tester, rig);
  });

  testWidgets('with the page closed a turn_ended reads nothing', (
    tester,
  ) async {
    final rig = await phone(tester);
    await open(tester, rig);
    navigator.currentState!.pop();
    await tester.pumpAndSettle();
    expect(rig.app.onTurnEnded, isNull);
    final before = reads(rig, 'm');

    await tester.pump(const Duration(minutes: 2));
    await rig.app.handleEventForTest('m', {
      'type': 'turn_ended',
      'payload': {'agentId': 'a'},
    });
    await tester.pump(const Duration(minutes: 2));

    expect(reads(rig, 'm'), before);
    await close(tester, rig);
  });
}
