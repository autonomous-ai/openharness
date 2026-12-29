/// The phone's Accounts page has the Desktop's automatic switch (#5897): the account's `switch_accounts` experiment,
/// one choice for all the person's computers, and each engine's count of agents still moving to another account.
library;

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/accounts/automatic_setting.dart';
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
    'At a usage limit, agents move to the account whose limit resets soonest, and carry on.';

/// What a switch does to an agent's background commands (#5926).
const _restarts =
    'A switch restarts the agent: its background commands stop, and it is told to start them again.';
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
      'is off at first, marked Beta, with its lines and the warning word for word',
      (tester) async {
        final rig = await phone(tester);
        await openAccounts(tester, rig.app);

        expect(find.text(_title), findsOneWidget);
        expect(find.text('Beta'), findsOneWidget);
        expect(find.text(_line), findsOneWidget);
        expect(find.text(_restarts), findsOneWidget);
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

    testWidgets(
      'to a screen reader the row is one switch that turns once, and Refresh a button of its own',
      (tester) async {
        final semantics = tester.ensureSemantics();
        final rig = await phone(
          tester,
          backend: (api) => api.experimentsWriteFailure = Exception('refused'),
        );
        await openAccounts(tester, rig.app);
        await tester.tap(theSwitch());
        await frames(tester);
        expect(find.text(_unsaved), findsOneWidget);
        int asks({required bool writes}) => rig.api.experimentAsks
            .where((ask) => (ask != null) == writes)
            .length;
        final row = tester.getSemantics(theSwitch());
        expect(row.label, contains(_warning));
        final written = asks(writes: true);
        tester.semantics.tap(
          find.semantics.byPredicate((node) => node.id == row.id),
        );
        await frames(tester);
        expect(asks(writes: true), written + 1);

        final refresh = tester.getSemantics(find.text('Refresh'));
        expect(refresh.id, isNot(row.id));
        expect(
          refresh,
          isSemantics(label: 'Refresh', isButton: true, hasTapAction: true),
        );
        final read = asks(writes: false);
        tester.semantics.tap(find.semantics.byLabel('Refresh'));
        await frames(tester);
        expect(asks(writes: false), read + 1);
        expect(asks(writes: true), written + 1);
        semantics.dispose();
        await close(tester, rig);
      },
    );

    test('a sign-out takes what was read of the account with it', () async {
      for (final signOut in <Future<void> Function(AppNotifier)>[
        (app) => app.logout(),
        (app) async => app.authFailureForTest('Signed out.'),
      ]) {
        final rig = viewerApp();
        rig.api
          ..switchAccounts = true
          ..onMachines = () async => [remoteMachine('m', name: 'Mac Studio')];
        await rig.app.bootstrap();
        await settle();
        rig.app.automaticSwitch.open();
        await settle();
        expect(rig.app.automaticSwitch.shown, isTrue);
        expect(rig.app.automaticSwitch.on, isTrue);
        rig.app.automaticSwitch.close();

        await signOut(rig.app);
        await pumpEventQueue();
        expect(rig.app.automaticSwitch.shown, isFalse);
        expect(rig.app.automaticSwitch.on, isFalse);
        rig.app.dispose();
      }
    });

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

  group('its reads and writes', () {
    Json said({bool on = false, int revision = 0, String account = 'u1'}) => {
      'accountId': account,
      'revision': revision,
      'features': {'switch_accounts': on},
      'available': {'switch_accounts': true},
    };

    /// A switch, open, whose reads and writes wait for the test to answer them; its first read answered with [first].
    Future<_Held> held({Json? first}) async {
      final held = _Held()..choice.open();
      held.reads.single.complete(first ?? said());
      await pumpEventQueue();
      return held;
    }

    test(
      'a read asked before a tap says nothing after the tap is answered',
      () async {
        final h = await held();
        final crossing = h.choice.refresh();
        unawaited(h.choice.set(true));
        h.writes.single.answer.complete(said(on: true, revision: 1));
        await pumpEventQueue();

        h.reads.last.completeError(Exception('away'));
        await crossing;
        expect(h.choice.on, isTrue);
        expect(h.choice.error, isNull);
      },
    );

    test('nor does it take back the line of a tap that was refused', () async {
      final h = await held();
      final crossing = h.choice.refresh();
      unawaited(h.choice.set(true));
      h.writes.single.answer.completeError(Exception('refused'));
      await pumpEventQueue();
      expect(h.choice.error, _unsaved);

      h.reads.last.complete(said());
      await crossing;
      expect(h.choice.error, _unsaved);
    });

    test('after a sign-out, the account before is not shown, nor what it still answers', () async {
      final h = await held(first: said(on: true, revision: 3));
      final crossing = h.choice.refresh();
      unawaited(h.choice.set(false));

      h.choice.reset();
      expect(h.choice.shown, isFalse);
      expect(h.choice.saving, isFalse);
      h.writes.single.answer.complete(said(revision: 4));
      await pumpEventQueue();
      expect(h.choice.shown, isFalse);
      h.reads[1].complete(said(on: true, revision: 4));
      await crossing;
      expect(h.choice.shown, isFalse);

      unawaited(h.choice.refresh());
      h.reads.last.complete(said(account: 'u2'));
      await pumpEventQueue();
      expect((h.choice.shown, h.choice.on), (true, false));
      unawaited(h.choice.set(true));
      expect(h.writes.last.accountId, 'u2');
    });

    test('closed, what was asked for meanwhile is not read', () async {
      final h = await held();
      unawaited(h.choice.refresh());
      h.choice
        ..changedElsewhere()
        ..close();
      h.reads.last.complete(said());
      await pumpEventQueue();
      expect(h.reads, hasLength(2));
    });

    test('a read that finds nothing new redraws nothing', () async {
      final h = await held(first: said(on: true));
      var redraws = 0;
      h.choice.addListener(() => redraws++);
      final reading = h.choice.refresh();
      h.reads.last.complete(said(on: true, revision: 1));
      await reading;
      expect(redraws, 0);

      final next = h.choice.refresh();
      h.reads.last.complete(said(revision: 2));
      await next;
      expect((redraws, h.choice.on), (1, false));
    });
  });
}

/// An [AutomaticSwitch] whose reads and writes wait for the test to answer them.
class _Held {
  final reads = <Completer<Json>>[];
  final writes = <({String accountId, Completer<Json> answer})>[];

  late final choice = AutomaticSwitch(
    read: () => (reads..add(Completer())).last.future,
    write: (accountId, _) =>
        (writes..add((accountId: accountId, answer: Completer())))
            .last
            .answer
            .future,
  );
}
