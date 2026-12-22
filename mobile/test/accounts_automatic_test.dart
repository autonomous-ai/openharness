/// The phone's Accounts page has the Desktop's automatic switch (#5897): the account's `switch_accounts` experiment,
/// one choice for all the person's computers, and each engine's count of agents still moving to another account.
library;

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/accounts_page.dart';
import 'package:harness_mobile/phone/phone_header.dart';
import 'package:harness_mobile/phone/settings_page.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:package_info_plus/package_info_plus.dart';

import 'accounts_list_fixture.dart';
import 'phone_edge/edge_fixture.dart' hide settle;
import 'viewer_app_fixture.dart';

const _title = 'Switch accounts automatically';
const _line =
    'At a usage limit, agents move to the next account in this order and carry on.';
const _warning =
    'The labs may treat this as avoiding their limits and lock the account.';
const _unsaved =
    'Couldn’t confirm the change. Refresh to check your saved setting.';
const _unread = 'Couldn’t read your account settings. Refresh to try again.';

void main() {
  setUpAll(
    () => PackageInfo.setMockInitialValues(
      appName: 'Harness',
      packageName: 'ai.autonomous.harness',
      version: '1.2.3',
      buildNumber: '456',
      buildSignature: '',
    ),
  );

  FakeAccounts studio() => FakeAccounts({
    'claude': [
      accountJson('system', name: 'Own'),
      accountJson('work', number: 1, name: 'Work'),
    ],
    'codex': [
      accountJson('codex-system'),
      accountJson('codex-work', number: 1, name: 'Work'),
    ],
  });

  FakeAccounts laptop() => FakeAccounts({
    'claude': [
      accountJson('l-system'),
      accountJson('l-work', key: 'key-work', number: 1, name: 'Work'),
    ],
  });

  /// A phone with `Mac Studio` and `Laptop` connected.
  Future<ViewerRig> phone(
    WidgetTester tester, {
    FakeAccounts? first,
    FakeAccounts? second,
    void Function(FakeApi api)? backend,
  }) async {
    setPhone(tester, largePhone);
    return (await tester.runAsync(() async {
      final rig = viewerApp();
      rig.api.onMachines = () async => [
        remoteMachine('m', name: 'Mac Studio'),
        remoteMachine('n', name: 'Laptop'),
      ];
      backend?.call(rig.api);
      (first ?? studio()).serve(rig.conn('m'));
      (second ?? laptop()).serve(rig.conn('n'));
      await rig.app.bootstrap();
      await settle();
      for (final id in ['m', 'n']) {
        rig.app.connectionStatusForTest(id, ConnectionStatus.connected);
      }
      await settle();
      return rig;
    }))!;
  }

  Future<void> openAccounts(WidgetTester tester, AppNotifier app) async {
    await tester.pumpWidget(
      phoneApp(Scaffold(body: SettingsPage(notifier: app))),
    );
    await frames(tester);
    await tapInView(tester, find.text('Accounts'));
    await frames(tester);
  }

  /// Back to Settings: the Accounts page is gone.
  Future<void> leaveAccounts(WidgetTester tester) async {
    Navigator.of(tester.element(find.byType(PhoneHeader).last)).pop();
    // Cupertino's slide back, then the page is gone.
    await frames(tester, count: 8);
    expect(find.byType(AccountsPage), findsNothing);
  }

  Future<void> close(WidgetTester tester, ViewerRig rig) async {
    await tester.pumpWidget(const SizedBox());
    rig.app.dispose();
    await tester.pump(const Duration(minutes: 1));
  }

  Finder theSwitch() => find.byKey(const ValueKey('switch-accounts'));
  bool isOn(WidgetTester tester) => tester.widget<Switch>(theSwitch()).value;

  Finder on(String machineId, Finder finder) => find.descendant(
    of: find.byKey(ValueKey('accounts-$machineId')),
    matching: finder,
  );

  List<Json> counts(ViewerRig rig, String machineId) => [
    for (final payload in rig.conn(machineId).payloadsOf('accounts_list'))
      if (payload['left'] == true) payload,
  ];

  /// An agent's frame from [machineId] that says it is moving to another account, or, with [state] null, nothing of one.
  Future<void> agentSays(
    WidgetTester tester,
    ViewerRig rig,
    String machineId,
    String agentId, {
    Json? state = const {'show': 'moving', 'to': 'work'},
  }) async {
    await tester.runAsync(
      () => push(rig, machineId, 'agent_synced', {
        'agent': agentJson(agentId, extra: {'accountState': ?state}),
      }),
    );
    await frames(tester);
  }

  group('the automatic switch', () {
    testWidgets(
      'is off at first, marked Beta, with its line and the warning word for word',
      (tester) async {
        final rig = await phone(tester);
        await openAccounts(tester, rig.app);

        expect(find.text(_title), findsOneWidget);
        expect(find.text('Beta'), findsOneWidget);
        expect(find.text(_line), findsOneWidget);
        expect(find.text(_warning), findsOneWidget);
        expect(isOn(tester), isFalse);
        // It is the first thing on the page, above the computers.
        expect(
          tester.getTopLeft(find.text(_title)).dy,
          lessThan(tester.getTopLeft(find.text('Mac Studio')).dy),
        );
        await close(tester, rig);
      },
    );

    testWidgets('a tap shows it on at once and saves it for the account', (
      tester,
    ) async {
      final rig = await phone(tester);
      final gate = rig.api.experimentsWriteGate = Completer<void>();
      await openAccounts(tester, rig.app);

      await tester.tap(theSwitch());
      await frames(tester);
      expect(isOn(tester), isTrue);
      expect(rig.api.experimentAsks.last, {
        'accountId': 'u1',
        'feature': 'switch_accounts',
        'enabled': true,
      });

      gate.complete();
      await frames(tester);
      expect(isOn(tester), isTrue);
      expect(rig.api.switchAccounts, isTrue);
      await close(tester, rig);
    });

    testWidgets(
      'a refused write turns it back, with its line and Refresh, which reads it again',
      (tester) async {
        final rig = await phone(
          tester,
          backend: (api) => api.experimentsWriteFailure = Exception('refused'),
        );
        await openAccounts(tester, rig.app);

        await tester.tap(theSwitch());
        await frames(tester);
        expect(isOn(tester), isFalse);
        expect(find.text(_unsaved), findsOneWidget);

        final reads = rig.api.experimentAsks.where((ask) => ask == null).length;
        await tester.tap(find.text('Refresh'));
        await frames(tester);
        expect(
          rig.api.experimentAsks.where((ask) => ask == null).length,
          reads + 1,
        );
        expect(find.text(_unsaved), findsNothing);
        await close(tester, rig);
      },
    );

    testWidgets('a backend without it shows no choice', (tester) async {
      final rig = await phone(
        tester,
        backend: (api) => api.switchAccountsKnown = false,
      );
      await openAccounts(tester, rig.app);

      expect(find.text(_title), findsNothing);
      expect(find.text('Mac Studio'), findsOneWidget);
      await close(tester, rig);
    });

    testWidgets(
      'one where it is no longer offered shows it while it is on, so it can be turned off',
      (tester) async {
        final rig = await phone(
          tester,
          backend: (api) => api.switchAccountsAvailable = false,
        );
        await openAccounts(tester, rig.app);
        expect(find.text(_title), findsNothing);
        await leaveAccounts(tester);

        rig.api.switchAccounts = true;
        await openAccounts(tester, rig.app);
        expect(find.text(_title), findsOneWidget);
        expect(isOn(tester), isTrue);
        await close(tester, rig);
      },
    );

    testWidgets(
      'until it is read, nothing is drawn; a read that fails later says so, with Refresh',
      (tester) async {
        final rig = await phone(
          tester,
          backend: (api) => api.experimentsReadFailure = Exception('away'),
        );
        await openAccounts(tester, rig.app);
        expect(find.text(_title), findsNothing);
        expect(find.text(_unread), findsNothing);

        rig.api.experimentsReadFailure = null;
        await tester.runAsync(
          () => push(rig, 'm', 'desk_changed', {'revision': 0}),
        );
        await frames(tester);
        expect(find.text(_title), findsOneWidget);

        rig.api.experimentsReadFailure = Exception('away');
        await tester.runAsync(
          () => push(rig, 'm', 'desk_changed', {'revision': 0}),
        );
        await frames(tester);
        expect(find.text(_unread), findsOneWidget);

        rig.api.experimentsReadFailure = null;
        await tester.tap(find.text('Refresh'));
        await frames(tester);
        expect(find.text(_unread), findsNothing);
        await close(tester, rig);
      },
    );

    testWidgets(
      'a change made on another device shows at desk_changed while the page is open; closed, nothing is read',
      (tester) async {
        final rig = await phone(tester);
        await openAccounts(tester, rig.app);
        expect(isOn(tester), isFalse);

        rig.api
          ..switchAccounts = true
          ..experimentsRevision = 1;
        await tester.runAsync(
          () => push(rig, 'm', 'desk_changed', {'revision': 0}),
        );
        await frames(tester);
        expect(isOn(tester), isTrue);

        await leaveAccounts(tester);
        final asked = rig.api.experimentAsks.length;
        await tester.runAsync(
          () => push(rig, 'n', 'desk_changed', {'revision': 0}),
        );
        await frames(tester);
        expect(rig.api.experimentAsks.length, asked);
        await close(tester, rig);
      },
    );
  });

  group('Moving N', () {
    testWidgets(
      'says how many agents of an engine are still moving on that computer, and nothing where none are',
      (tester) async {
        final rig = await phone(
          tester,
          first: studio()..left = {'claude': 3, 'codex': 0},
        );
        await openAccounts(tester, rig.app);

        expect(on('m', find.text('Moving 3 agents')), findsOneWidget);
        expect(find.textContaining('Moving'), findsOneWidget);
        await close(tester, rig);
      },
    );

    testWidgets(
      'the count follows the agents, asked of their computer alone while the page is open',
      (tester) async {
        final studioAccounts = studio()..left = {'claude': 2};
        final rig = await phone(tester, first: studioAccounts);
        await openAccounts(tester, rig.app);
        expect(on('m', find.text('Moving 2 agents')), findsOneWidget);

        studioAccounts.left = {'claude': 1};
        await agentSays(tester, rig, 'm', 'a1');
        expect(counts(rig, 'm'), [
          {'left': true},
        ]);
        expect(counts(rig, 'n'), isEmpty);
        expect(on('m', find.text('Moving 1 agent')), findsOneWidget);

        studioAccounts.left = {'claude': 0};
        await agentSays(tester, rig, 'm', 'a1', state: null);
        expect(counts(rig, 'm'), hasLength(2));
        expect(find.textContaining('Moving'), findsNothing);
        await close(tester, rig);
      },
    );

    testWidgets(
      'one question at a time per computer, and one more after it for what changed meanwhile',
      (tester) async {
        final studioAccounts = studio()..left = {'claude': 3};
        final rig = await phone(tester, first: studioAccounts);
        await openAccounts(tester, rig.app);
        final gate = studioAccounts.leftGate = Completer<void>();

        await agentSays(tester, rig, 'm', 'a1');
        await agentSays(tester, rig, 'm', 'a2');
        await agentSays(tester, rig, 'm', 'a3');
        expect(counts(rig, 'm'), hasLength(1));

        studioAccounts
          ..left = {'claude': 1}
          ..leftGate = null;
        gate.complete();
        await frames(tester);
        expect(counts(rig, 'm'), hasLength(2));
        expect(on('m', find.text('Moving 1 agent')), findsOneWidget);
        await close(tester, rig);
      },
    );

    testWidgets('with the page closed, an agent that moves asks nothing', (
      tester,
    ) async {
      final rig = await phone(tester, first: studio()..left = {'claude': 2});
      await openAccounts(tester, rig.app);
      await leaveAccounts(tester);

      await agentSays(tester, rig, 'm', 'a1');
      expect(counts(rig, 'm'), isEmpty);
      await close(tester, rig);
    });

    for (final said in <Object?>[0, null, 'three', -2, 2.5]) {
      testWidgets('a count of $said says nothing', (tester) async {
        final rig = await phone(
          tester,
          first: studio()..left = {'claude': said},
        );
        await openAccounts(tester, rig.app);
        expect(find.textContaining('Moving'), findsNothing);
        await close(tester, rig);
      });
    }
  });
}
