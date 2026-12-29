import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/new_agent_page.dart';
import 'package:harness_mobile/phone/terminal_search.dart';
import 'package:harness_mobile/phone/desk_tab_filter_bar.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/state/desk_sync.dart';
import 'package:harness_mobile/state/phone_desk.dart';

import 'agent_pager_fixture.dart';
import 'desk_fixture.dart';
import 'viewer_app_fixture.dart' as viewer;

/// A desk tab holds [deskMaxPanes] harnesses, and the backend ignores a `pane.add` past that.
///
/// ⚠️ The regression this is here for: a harness added on the phone to a full tab showed in it at
/// once (the replay had no cap), then the desk's answer took it away again, and nobody was told.
/// The phone now refuses the 129th itself, in the desktop's words.
void main() {
  const refusal = 'This tab holds 128 harnesses. Close one, then try again.';
  const refusalForNew = 'This tab is full. Open a new tab to start a harness.';

  /// `m`'s four running agents, then 124 more: a tab at the cap.
  final fullIds = [...pagerAgentIds, for (var i = 0; i < 124; i++) 'p$i'];
  DeskTab fullTab() => deskTab('full', 'Full', fullIds);

  List<String> agentsOf(List<DeskTab> tabs, String tabId) => [
    for (final pane in tabs.firstWhere((t) => t.id == tabId).panes)
      pane.agentId,
  ];

  group('the phone desk', () {
    late DeskApi api;
    late PhoneDesk desk;

    setUp(() async {
      api = DeskApi(
        tabs: [
          fullTab(),
          deskTab('t2', 'Docker', ['x']),
        ],
      );
      desk = PhoneDesk(read: api.desk, write: api.deskOps, onChanged: () {});
      addTearDown(desk.dispose);
      await desk.refresh();
      desk.pause();
    });

    test('adding a 129th to a full tab sends nothing and says why', () async {
      final said = desk.addToTab('full', (machineId: 'm', agentId: 'new'));
      await pumpEventQueue();

      expect(said, refusal);
      expect(agentsOf(desk.tabs, 'full'), fullIds);
      expect(api.written, isEmpty);
    });

    test('a tab with room still takes one, and says nothing', () async {
      final said = desk.addToTab('t2', (machineId: 'm', agentId: 'new'));
      await pumpEventQueue();

      expect(said, isNull);
      expect(agentsOf(desk.tabs, 't2'), ['x', 'new']);
    });

    test(
      'a harness made for a full tab stays out of it and says why',
      () async {
        desk.note('t2');

        final said = desk.adopt((
          machineId: 'm',
          agentId: 'new',
        ), tabId: 'full');
        await pumpEventQueue();

        expect(said, refusal);
        expect(agentsOf(desk.tabs, 'full'), fullIds);
        expect(api.written, isEmpty);
      },
    );

    test('so does one made with the phone in a full tab', () async {
      desk.note('full');

      final said = desk.adopt((machineId: 'm', agentId: 'new'));
      await pumpEventQueue();

      expect(said, refusal);
      expect(agentsOf(desk.tabs, 'full'), fullIds);
      expect(api.written, isEmpty);
    });
  });

  test('the replay adds no pane past the cap, as the backend does not', () {
    final next = applyDeskOps(
      [fullTab()],
      [
        {'op': 'pane.add', 'tabId': 'full', 'machineId': 'm', 'agentId': 'new'},
      ],
    );

    expect(agentsOf(next, 'full'), fullIds);
  });

  test('a harness asked for a full tab is not made, and the form says why, '
      'as on the desktop', () async {
    final conn = _Conn();
    final app = await deskApp(conn, opensTerminals: false, tabs: [fullTab()]);
    addTearDown(app.dispose);

    final error = await app.createAgent(
      'm',
      engine: 'claude',
      folder: '/work',
      deskTabId: 'full',
    );
    await pumpEventQueue();

    expect(error, refusalForNew);
    expect(conn.asked, isNot(contains('agent_create')));
    expect(agentsOf(app.deskTabs, 'full'), fullIds);
    expect(deskApiOf(app).written, isEmpty);
  });

  test('nor is one made with the phone in a full tab', () async {
    final conn = _Conn();
    final app = await deskApp(conn, opensTerminals: false, tabs: [fullTab()]);
    addTearDown(app.dispose);
    app.selectDeskTab('full');

    final error = await app.createAgent('m', engine: 'claude', folder: '/work');
    await pumpEventQueue();

    expect(error, refusalForNew);
    expect(conn.asked, isNot(contains('agent_create')));
  });

  // A pick this phone no longer shows reads as All, and stays kept: New Harness is judged on All.
  test('nor is one refused on All for a full tab picked before the profile '
      'hid it', () async {
    final conn = _Conn();
    final app = await deskApp(
      conn,
      opensTerminals: false,
      tabs: [
        fullTab(),
        deskTab('t2', 'Docker', ['x']),
      ],
    );
    addTearDown(app.dispose);
    app.setMachineProfile('m');
    app.selectDeskTab('full');
    // A desktop swaps one of Full's harnesses for another computer's: the profile hides it now.
    final api = deskApiOf(app);
    api.tabs = [
      DeskTab(
        id: 'full',
        name: 'Full',
        nameIsCustom: true,
        panes: [
          ...api.tabs.first.panes.skip(1),
          const DeskPaneRef(machineId: 'other', agentId: 'y'),
        ],
      ),
      api.tabs.last,
    ];
    api.revision++;
    await syncDesk(app);
    expect(app.activeDeskTabId, isNull);

    final error = await app.createAgent('m', engine: 'claude', folder: '/work');
    await pumpEventQueue();

    expect(error, isNull);
    expect(conn.asked, contains('agent_create'));
    expect(api.written, isEmpty);
  });

  test('a tab filled while the harness was being made: it is made, kept out, '
      'and the attempt carries why', () async {
    final conn = _Conn();
    final app = await deskApp(
      conn,
      opensTerminals: false,
      tabs: [deskTab('full', 'Full', fullIds.sublist(1))],
    );
    addTearDown(app.dispose);
    // Another computer adds the 20th while the machine starts this one.
    conn.onCreate = () =>
        app.addAgentToDeskTab('full', (machineId: 'm', agentId: fullIds.first));
    final attempt = AgentCreationAttempt();

    final error = await app.createAgent(
      'm',
      engine: 'claude',
      folder: '/work',
      deskTabId: 'full',
      attempt: attempt,
    );
    await pumpEventQueue();

    expect(error, isNull);
    expect(conn.asked, contains('agent_create'));
    expect(attempt.deskRefusal, refusal);
    expect(agentsOf(app.deskTabs, 'full'), hasLength(deskMaxPanes));
    expect(agentsOf(app.deskTabs, 'full'), isNot(contains('new')));
  });

  test(
    'a fork with the phone in a full tab is kept out and says why',
    () async {
      final rig = viewer.viewerApp();
      rig.api.deskTabs = [
        deskTab('full', 'Full', ['a', for (var i = 0; i < 127; i++) 'p$i']),
      ];
      rig.api.onMachines = () async => [viewer.remoteMachine('m')];
      final answers = rig.conn('m').answers;
      answers['agents_list'] = (_) => {
        'agents': [viewer.agentJson('a', sessionId: 's1')],
      };
      answers['terminal_capabilities'] = (_) => viewer.capabilities();
      answers['agent_fork'] = (p) => {
        'creationId': p['creationId'],
        'state': 'created',
        'level': 'native',
        'agent': viewer.agentJson('f'),
      };
      await rig.app.bootstrap();
      await rig.app.deskSyncForTest();
      rig.app.handleAppPaused();
      await viewer.settle();
      rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
      await viewer.settle();
      addTearDown(rig.app.dispose);
      rig.app.selectDeskTab('full');

      final result = await rig.app.forkAgent('m', 'a');
      await viewer.settle();

      expect(result.error, isNull);
      expect(result.agentId, 'f');
      expect(result.notice, refusal);
      expect(rig.api.deskWrites, isEmpty);
    },
  );

  test('Change agent in a full tab still moves the conversation, whose old '
      'harness is stopped first', () async {
    final rig = viewer.viewerApp();
    rig.api.deskTabs = [
      deskTab('full', 'Full', ['a', for (var i = 0; i < 127; i++) 'p$i']),
    ];
    rig.api.onMachines = () async => [viewer.remoteMachine('m')];
    final answers = rig.conn('m').answers;
    answers['agents_list'] = (_) => {
      'agents': [
        viewer.agentJson(
          'a',
          sessionId: 's1',
          extra: {
            'createdAt': '2026-10-16T01:00:00.000Z',
            'closeSupported': true,
          },
        ),
      ],
    };
    answers['terminal_capabilities'] = (_) => viewer.capabilities();
    answers['agent_session_migrate'] = (p) => {
      'engine': p['targetEngine'],
      'sessionId': 'moved',
      'cwd': '/work',
    };
    answers['agent_close'] = (_) => {'closed': true};
    answers['agent_create'] = (p) => {
      'creationId': p['creationId'],
      'state': 'created',
      'agent': viewer.agentJson('b', engine: p['engine'] as String),
    };
    await rig.app.bootstrap();
    await rig.app.deskSyncForTest();
    rig.app.handleAppPaused();
    await viewer.settle();
    rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
    await viewer.settle();
    addTearDown(rig.app.dispose);
    rig.app.selectDeskTab('full');

    final changing = rig.app.changeAgent('m', 'a', 'codex');
    for (var i = 0; i < 4; i++) {
      await viewer.settle();
      for (final pane in rig.app.panesFor('m')) {
        pane.session?.reportViewport(80, 24);
      }
    }
    final result = await changing;

    expect(result.error, isNull);
    expect(result.agentId, 'b');
    expect(rig.conn('m').asked, contains('agent_create'));
  });

  testWidgets('Find narrowed to a full tab: New Harness, Start, and the phone '
      'says the tab is full', (tester) async {
    final app = await deskApp(
      _Conn(),
      opensTerminals: false,
      tabs: [
        fullTab(),
        deskTab('t2', 'Docker', ['x']),
      ],
    );
    addTearDown(app.dispose);
    await app.projectHistory.select('m', '/work');
    app.selectDeskTab('t2');
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: TerminalSearchOverlay(
            notifier: app,
            animation: const AlwaysStoppedAnimation(1),
            onClose: () {},
            showing: (machineId: 'm', agentId: 'a'),
          ),
        ),
      ),
    );
    await tester.pump();

    await tester.tap(
      find.descendant(
        of: find.byType(DeskTabFilterBar),
        matching: find.text('Full'),
      ),
    );
    await tester.pump();
    final newHarness = find.byKey(const ValueKey('find-new-harness'));
    await tester.ensureVisible(newHarness);
    await tester.pump();
    await tester.tap(newHarness);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 500));
    expect(find.byType(NewAgentPage), findsOneWidget);

    await tester.tap(find.text('Start'));
    await tester.pump();
    for (var i = 0; i < 4; i++) {
      await tester.pump(const Duration(milliseconds: 400));
    }

    // Under the task, on the form: nothing was made.
    expect(find.text('✗ $refusalForNew'), findsOneWidget);
    expect(agentsOf(app.deskTabs, 'full'), fullIds);
    expect(deskApiOf(app).written, isEmpty);

    // Takes the pages down and runs their clocks out, so no timer outlives the test.
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 30));
  });
}

/// A machine that starts the agent it is asked for, and answers everything else with nothing.
class _Conn extends PagerConn {
  /// The requests it was asked, by type.
  final List<String> asked = [];

  /// Run as the machine starts the agent, before it answers.
  void Function()? onCreate;

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    asked.add(type);
    if (type == 'agent_create') onCreate?.call();
    return _answer(type, payload);
  }

  Map<String, dynamic> _answer(String type, Map<String, dynamic> payload) =>
      switch (type) {
        'agent_create' || 'agent_create_status' => {
          'creationId': payload['creationId'],
          'state': 'created',
          'agent': {
            'id': 'new',
            'name': 'new',
            'engine': 'claude',
            'terminal': {'available': true},
          },
        },
        'accounts_list' => throw noAccounts,
        _ => {},
      };
}
