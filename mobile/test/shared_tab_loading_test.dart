import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/api/api_client.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/agent_home.dart';
import 'package:harness_mobile/phone/agent_swipe.dart';
import 'package:harness_mobile/phone/desk_tab_filter_bar.dart';
import 'package:harness_mobile/phone/phone_shell_scope.dart';
import 'package:harness_mobile/phone/terminal_search.dart';
import 'package:harness_mobile/phone/tty.dart';
import 'package:harness_mobile/state/desk_sync.dart';

import 'sharing/fake_shared_dial.dart' as shared;
import 'viewer_app_fixture.dart';
import 'voice_fakes.dart' show MemoryKeyValueStore;

/// A tab another account shared, after a cold start (#5592, Decisions 3 and 6): nothing of another
/// account is kept on disk, so until the first `/api/harness-shares` read returns the tab's agents
/// are not known. Until then the tab is loading, the way the phone's own agents are before their
/// list arrives: not dimmed and not "cannot be reached", which read as the owner gone. A first read
/// that fails ends the loading, and the tab then reads as it does when the owner is away.
void main() {
  // Pat signs in on this phone, with his own computer `m` running `a`. Ann shares `x`, on her
  // computer `om`, with him, in her tab "Launch", which the account's desk holds.
  const launchId = '184d7473a93163bdad62494806ed222b';
  const launch = DeskTab(
    id: launchId,
    name: 'Launch',
    nameIsCustom: true,
    panes: [DeskPaneRef(machineId: 'om', agentId: 'x')],
  );
  const work = DeskTab(
    id: 'w',
    name: 'Work',
    nameIsCustom: true,
    panes: [DeskPaneRef(machineId: 'm', agentId: 'a')],
  );

  Machine annMac() => Machine.fromJson({
    'machineId': 'om',
    'name': 'Ann Mac',
    'authMode': 'remote',
    'status': 'running',
    'shared': true,
    'ownerName': 'Ann',
    'shares': [
      {
        'id': '0b6c1f8e-2d3a-4e5f-9a7b-1c2d3e4f5a6b',
        'agentId': 'x',
        'name': 'Fix login',
        'engine': 'claude',
        'expiresAt': '2027-01-15T00:00:00.000Z',
        'permission': 'write',
      },
    ],
  });

  /// Lets the app's microtasks and zero-length timers run, on the test's clock.
  Future<void> flush(WidgetTester tester) async {
    for (var i = 0; i < 20; i++) {
      await tester.pump(Duration.zero);
    }
  }

  /// A cold start: Pat's own list answers at once and `m` comes up; the desk is read; the shares
  /// answer when [shares] does.
  Future<ViewerRig> coldStart(
    WidgetTester tester,
    Completer<List<Machine>> shares, {
    List<DeskTab> tabs = const [launch],
    MemoryKeyValueStore? storage,
    shared.FakeSharedDial? dial,
  }) async {
    final rig = viewerApp(storage: storage, sharedWindowDial: dial?.call);
    rig.api.onMachines = () async => [remoteMachine('m')];
    rig.api.onShares = () => shares.future;
    rig.api.deskTabs = tabs;
    rig.conn('m').answers['agents_list'] = (_) => {
      'agents': [agentJson('a')],
    };
    rig.conn('m').answers['terminal_capabilities'] = (_) => capabilities();
    unawaited(rig.app.bootstrap());
    await flush(tester);
    rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
    await flush(tester);
    await rig.app.deskSyncForTest();
    // Reading the desk arms the foreground poll; a test is not a phone in a hand.
    rig.app.handleAppPaused();
    await flush(tester);
    return rig;
  }

  /// Takes the screen down, then the app, and runs every clock out.
  Future<void> shutDown(WidgetTester tester, ViewerRig rig) async {
    await tester.pumpWidget(const SizedBox());
    rig.app.dispose();
    await tester.pump(const Duration(minutes: 1));
  }

  group('Find', () {
    /// Find, opened over `a`, on the tab the last run kept — read back as Home's launch reads it.
    Future<void> mountFind(WidgetTester tester, ViewerRig rig) async {
      rig.app.restoreDeskTab(launchId);
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: TerminalSearchOverlay(
              notifier: rig.app,
              animation: const AlwaysStoppedAnimation(1),
              onClose: () {},
              showing: (machineId: 'm', agentId: 'a'),
            ),
          ),
        ),
      );
      await tester.pump();
    }

    Finder chip(String name) => find.descendant(
      of: find.byType(DeskTabFilterBar),
      matching: find.text(name),
    );

    String? lit(WidgetTester tester) =>
        tester.widget<DeskTabFilterBar>(find.byType(DeskTabFilterBar)).selected;

    /// Whether the chip named [name] is drawn dimmed: its name in the terminal's dim ink. Read off
    /// a chip not picked, as the picked one is drawn solid whatever it holds.
    bool dimmed(WidgetTester tester, String name) {
      final tty = Tty.of(tester.element(find.byType(DeskTabFilterBar)));
      return tester.widget<Text>(chip(name)).style?.color == tty.dim;
    }

    final unreachable = find.text(
      'Nothing in Launch can be reached right now.',
      findRichText: true,
    );
    final showAll = find.text('Show all tabs', findRichText: true);
    final fixLogin = find.text('Fix login', findRichText: true);

    testWidgets(
      'Find reopens on the shared tab: loading, not dimmed, until the shares answer',
      (tester) async {
        final shares = Completer<List<Machine>>();
        final rig = await coldStart(tester, shares);
        await mountFind(tester, rig);

        expect(lit(tester), launchId);
        expect(unreachable, findsNothing);
        expect(showAll, findsNothing);

        // On All, the tab's chip is not dimmed either.
        await tester.tap(chip('All'));
        await tester.pump();
        expect(dimmed(tester, 'Launch'), isFalse);
        await shutDown(tester, rig);
      },
    );

    testWidgets('the shares answer: the tab\'s agent appears', (tester) async {
      final shares = Completer<List<Machine>>();
      final rig = await coldStart(tester, shares);
      await mountFind(tester, rig);
      expect(fixLogin, findsNothing);

      shares.complete([annMac()]);
      await flush(tester);

      expect(lit(tester), launchId);
      expect(fixLogin, findsWidgets);
      expect(unreachable, findsNothing);
      await shutDown(tester, rig);
    });

    testWidgets(
      'the first shares read fails: the tab reads as today (dimmed, cannot be reached)',
      (tester) async {
        final shares = Completer<List<Machine>>();
        final rig = await coldStart(tester, shares);
        await mountFind(tester, rig);

        shares.completeError(ApiException('Unavailable', status: 503));
        await flush(tester);

        expect(lit(tester), launchId);
        expect(unreachable, findsOneWidget);
        expect(showAll, findsOneWidget);
        await tester.tap(chip('All'));
        await tester.pump();
        expect(dimmed(tester, 'Launch'), isTrue);
        await shutDown(tester, rig);
      },
    );
  });

  group('Home', () {
    Future<void> mountHome(WidgetTester tester, ViewerRig rig) async {
      final request = ValueNotifier<({String machineId, String agentId})?>(
        null,
      );
      addTearDown(request.dispose);
      await tester.pumpWidget(
        MaterialApp(
          home: PhoneShellScope(
            onMachineLinked: (_) {},
            onOpenAgent: (machineId, agentId) {
              request.value = null;
              request.value = (machineId: machineId, agentId: agentId);
            },
            child: AgentHome(notifier: rig.app, openAgent: request),
          ),
        ),
      );
      await flush(tester);
    }

    String? opened(WidgetTester tester) {
      final pager = find.byType(AgentSwipeHost);
      if (pager.evaluate().isEmpty) return null;
      final host = tester.widget<AgentSwipeHost>(pager.first);
      return '${host.machineId}/${host.agentId}';
    }

    testWidgets(
      'the shared agent open last run is waited for, not passed over for another',
      (tester) async {
        final shares = Completer<List<Machine>>();
        final storage = MemoryKeyValueStore()
          ..values['phone_last_agent_v1'] = jsonEncode({
            'machineId': 'om',
            'agentId': 'x',
          })
          ..values['phone_last_tab_v1'] = launchId;
        final rig = await coldStart(
          tester,
          shares,
          storage: storage,
          dial: shared.FakeSharedDial(),
        );
        await mountHome(tester, rig);

        expect(opened(tester), isNull);

        shares.complete([annMac()]);
        await flush(tester);

        expect(opened(tester), 'om/x');
        expect(rig.app.activeDeskTabId, launchId);
        await shutDown(tester, rig);
      },
    );

    testWidgets(
      'the shared tab kept last run is waited for, not passed over for another tab',
      (tester) async {
        final shares = Completer<List<Machine>>();
        final storage = MemoryKeyValueStore()
          ..values['phone_last_agent_v1'] = jsonEncode({
            'machineId': 'm',
            'agentId': 'gone',
          })
          ..values['phone_last_tab_v1'] = launchId;
        final rig = await coldStart(
          tester,
          shares,
          tabs: const [work, launch],
          storage: storage,
          dial: shared.FakeSharedDial(),
        );
        await mountHome(tester, rig);

        expect(opened(tester), isNull);

        shares.complete([annMac()]);
        await flush(tester);

        expect(opened(tester), 'om/x');
        expect(rig.app.activeDeskTabId, launchId);
        await shutDown(tester, rig);
      },
    );
  });

  test('a pane on a machine the account removed is not loading once both reads settled', () async {
    final shares = Completer<List<Machine>>();
    final rig = viewerApp();
    addTearDown(rig.app.dispose);
    rig.api.onMachines = () async => [remoteMachine('m')];
    rig.api.onShares = () => shares.future;
    rig.conn('m').answers['agents_list'] = (_) => {
      'agents': [agentJson('a')],
    };
    rig.conn('m').answers['terminal_capabilities'] = (_) => capabilities();
    const removed = DeskPaneRef(machineId: 'gone', agentId: 'g');
    const own = DeskPaneRef(machineId: 'm', agentId: 'a');
    const annX = DeskPaneRef(machineId: 'om', agentId: 'x');

    // Before anything is read, every machine not known is on its way.
    expect(rig.app.deskPaneComing(removed), isTrue);

    await rig.app.bootstrap();
    await settle();
    rig.app.handleAppPaused();
    // The own list answered; the shares not yet: any of them may be another account's.
    expect(rig.app.deskPaneComing(removed), isTrue);
    expect(rig.app.deskPaneComing(own), isFalse);

    shares.complete([annMac()]);
    await settle();

    expect(rig.app.deskPaneComing(removed), isFalse);
    expect(rig.app.deskPaneComing(annX), isFalse);
  });
}
