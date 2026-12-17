import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/phone/agent_home.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/agent_swipe.dart';
import 'package:harness_mobile/phone/machines_tab.dart';
import 'package:harness_mobile/phone/welcome/onboarding_copy.dart';
import 'package:harness_mobile/phone/welcome/pick_up_page.dart';
import 'package:harness_mobile/phone/phone_shell_scope.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/state/desk_sync.dart';

import 'agent_pager_fixture.dart';
import 'desk_fixture.dart';
import 'voice_fakes.dart';

/// Which agent a launch opens when the account has desk tabs.
///
/// Focus holds ONE agent — there is no sideways swipe any more (see
/// `docs/plans/2026-09-26-001-mobile-zero-questions.md`) — so the pager is
/// handed no `neighbours`, and the tabs decide only where a launch lands.
void main() {
  /// [AgentHome] over [app], under a [PhoneShellScope] that opens an agent as
  /// the shell does: reset first, so the agent already asked for is asked for
  /// again.
  Future<void> mountHome(WidgetTester tester, AppNotifier app) async {
    final request = ValueNotifier<({String machineId, String agentId})?>(null);
    addTearDown(request.dispose);
    await tester.pumpWidget(
      MaterialApp(
        home: PhoneShellScope(
          onMachineLinked: (_) {},
          onOpenAgent: (machineId, agentId) {
            request.value = null;
            request.value = (machineId: machineId, agentId: agentId);
          },
          child: AgentHome(notifier: app, openAgent: request),
        ),
      ),
    );
    await tester.pump();
  }

  /// The home screen as the shell mounts it: an agent picked anywhere else —
  /// the tabs panel included — arrives through [AgentHome.openAgent], and the
  /// shell is what carries it there.
  Future<AppNotifier> pumpHome(
    WidgetTester tester, {
    required List<DeskTab> tabs,
    MemoryKeyValueStore? storage,
  }) async {
    final app = await deskApp(
      PagerConn(),
      // Nothing here is about the terminals themselves — see [deskApp].
      opensTerminals: false,
      tabs: tabs,
      storage: storage,
    );
    addTearDown(app.dispose);
    await mountHome(tester, app);
    return app;
  }

  AgentSwipeHost pager(WidgetTester tester) =>
      tester.widget<AgentSwipeHost>(find.byType(AgentSwipeHost));

  group('with nothing of last time to reopen, a launch opens a tab', () {
    testWidgets('the one the phone was last in, on its first agent', (
      tester,
    ) async {
      await pumpHome(
        tester,
        storage: MemoryKeyValueStore()..values['phone_last_tab_v1'] = 't2',
        tabs: [
          deskTab('t1', 'Desktop', ['a']),
          deskTab('t2', 'Docker', ['d', 'c']),
        ],
      );

      expect(pager(tester).agentId, 'd');
      expect(pager(tester).neighbours, isNull);
      // A fixture with storage persists what it loads; its write timers run out before teardown.
      await tester.pump(const Duration(seconds: 11));
    });

    testWidgets('and so does one whose last agent is gone', (tester) async {
      await pumpHome(
        tester,
        storage: MemoryKeyValueStore()
          ..values['phone_last_agent_v1'] = jsonEncode({
            'machineId': 'm',
            'agentId': 'deleted',
          })
          ..values['phone_last_tab_v1'] = 't2',
        tabs: [
          deskTab('t1', 'Desktop', ['a', 'b']),
          deskTab('t2', 'Docker', ['c', 'd']),
        ],
      );

      expect(pager(tester).agentId, 'c');
      // A fixture with storage persists what it loads; its write timers run out before teardown.
      await tester.pump(const Duration(seconds: 11));
    });

    testWidgets('or, with nothing remembered at all, the computer\'s moment, then the session used on it '
        'last — not a tab', (tester) async {
      final app = await pumpHome(
        tester,
        tabs: [
          deskTab('t1', 'Empty', ['gone']),
          deskTab('t2', 'Docker', ['c', 'd']),
        ],
      );
      // The desktop opened `a` last: its pane took focus there (`lastOpenedAt`).
      app.stateOf('m')!.agents = [
        for (final id in pagerAgentIds)
          Agent(
            id: id,
            name: id,
            engine: 'claude',
            project: const AgentProject(name: 'work', cwd: '/work'),
            terminalAvailable: true,
            lastOpenedAt: id == 'a' ? DateTime(2026, 10, 12, 9) : null,
          ),
      ];
      app.notifyListeners();
      await tester.pump();

      // A new phone signed in to an account that had the computer: "Test host is ready.", not
      // "Pick up where you left off", and not a tab's first agent.
      expect(find.text(OnboardingCopy.ready('Test host')), findsOneWidget);
      expect(find.byType(PickUpPage), findsNothing);
      await tester.pump(const Duration(milliseconds: 2300));
      await tester.pump(const Duration(milliseconds: 500));
      expect(pager(tester).agentId, 'a');
      expect(app.firstSessionLine?.text, OnboardingCopy.micTalk);
      // The record and the machines' reach run on timers: let them run out.
      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 30));
    });
  });
  group('the pick follows the agent opened', () {
    final tabs = [
      deskTab('t1', 'Desktop', ['a']),
      deskTab('t2', 'Docker', ['c', 'd']),
    ];

    /// An agent opened as a notification, Computers or Find opens one.
    Future<void> open(WidgetTester tester, String agentId) async {
      tester
          .widget<PhoneShellScope>(find.byType(PhoneShellScope))
          .onOpenAgent('m', agentId);
      await tester.pump();
      await tester.pump();
    }

    Future<void> tearDownHome(WidgetTester tester) async {
      // The record and the machines' reach run on timers: let them run out.
      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 30));
    }

    testWidgets('an agent opened outside the picked tab moves the pick to its '
        'tab', (tester) async {
      final app = await pumpHome(tester, tabs: tabs);
      await open(tester, 'a');
      app.selectDeskTab('t1');
      await tester.pump();

      await open(tester, 'c');

      expect(pager(tester).agentId, 'c');
      expect(app.activeDeskTabId, 't2');
      await tearDownHome(tester);
    });

    testWidgets("Computers' Start opens a harness in a tab, and on All the "
        'pick stays All', (tester) async {
      final app = await deskApp(PagerConn(), opensTerminals: false, tabs: tabs);
      addTearDown(app.dispose);
      // Just set up from this phone, and its harness, `a`, is already in Desktop.
      app.markMachineNew('m');
      final opened = <String>[];
      await tester.pumpWidget(
        MaterialApp(
          home: PhoneShellScope(
            onMachineLinked: (_) {},
            onOpenAgent: (_, agentId) => opened.add(agentId),
            child: MachinesTab(notifier: app),
          ),
        ),
      );

      await tester.tap(find.byKey(const ValueKey('machines-start-m')));
      await tester.pump();
      await tester.pump();
      // Start reads the desk, which arms the foreground poll: put the phone away.
      app.handleAppPaused();

      expect(opened, ['a']);
      expect(app.activeDeskTabId, isNull);
      await tearDownHome(tester);
    });

    testWidgets('a tab picked while the agent on screen is elsewhere stays '
        'picked', (tester) async {
      final app = await pumpHome(tester, tabs: tabs);
      await open(tester, 'a');
      expect(app.activeDeskTabId, isNull);

      app.selectDeskTab('t2');
      // Home rebuilds on the notify, with `a` (in t1) still on screen.
      await tester.pump();
      await tester.pump();

      expect(pager(tester).agentId, 'a');
      expect(app.activeDeskTabId, 't2');
      await tearDownHome(tester);
    });

    testWidgets('the agent on screen opened again, outside the picked tab, '
        'moves the pick', (tester) async {
      final app = await pumpHome(tester, tabs: tabs);
      await open(tester, 'a');
      app.selectDeskTab('t2');
      await tester.pump();
      expect(app.activeDeskTabId, 't2');

      // A notification for the agent already on screen: an open like any other.
      await open(tester, 'a');

      expect(app.activeDeskTabId, 't1');
      await tearDownHome(tester);
    });

    testWidgets('an agent still being verified moves the pick once it can be '
        'opened', (tester) async {
      final app = await pumpHome(tester, tabs: tabs);
      app.selectDeskTab('t1');
      Agent c({required bool verified}) => Agent(
        id: 'c',
        name: 'c',
        engine: 'claude',
        project: const AgentProject(name: 'work', cwd: '/work'),
        terminalAvailable: verified,
      );
      final machine = app.stateOf('m')!;
      // Listed, its terminal not verified yet: in no group, so Home falls back to the picked one.
      machine.agents = [
        for (final agent in machine.agents)
          agent.id == 'c' ? c(verified: false) : agent,
      ];
      await open(tester, 'c');
      expect(pager(tester).agentId, 'c');
      expect(app.activeDeskTabId, 't1');

      machine.agents = [
        for (final agent in machine.agents)
          agent.id == 'c' ? c(verified: true) : agent,
      ];
      app.notifyListeners();
      await tester.pump();
      await tester.pump();

      expect(app.activeDeskTabId, 't2');
      await tearDownHome(tester);
    });

    testWidgets('at launch the pick waits for the desk, then follows the agent '
        'reopened', (tester) async {
      final store = MemoryKeyValueStore()
        ..values['phone_last_tab_v1'] = 't1'
        ..values['phone_last_agent_v1'] = jsonEncode({
          'machineId': 'm',
          'agentId': 'c',
        });
      final app = pagerApp(PagerConn(), storage: store);
      addTearDown(app.dispose);
      // Nothing here is about the terminals themselves — see [deskApp].
      app.stateOf('m')!.terminalCapabilityAvailable = false;
      // The desk is there, and not read yet.
      app.api = DeskApi(tabs: tabs);
      await mountHome(tester, app);
      await tester.pump();

      expect(pager(tester).agentId, 'c');
      expect(store.values['phone_last_tab_v1'], 't1');

      await syncDesk(app);
      await tester.pump();
      await tester.pump();

      expect(app.activeDeskTabId, 't2');
      expect(store.values['phone_last_tab_v1'], 't2');
      await tearDownHome(tester);
    });
  });
}
