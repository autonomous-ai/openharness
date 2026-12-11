// No tab leader anywhere in the Desktop (#5165).
//
// Prose: a tab has no leader. A person who clicks through the pane header,
// File, the command palette, People and the Tab Activity sidebar finds no
// Leader chip or badge and no Make Leader or Remove Leader, even while an
// older backend still names a leader for the tab, or a shared tab's roster
// names one. The sidebar lists the tab's harnesses in the order they come,
// none first for leading.

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/agent_messages/pane_shared_chips.dart';
import 'package:harness/agent_messages/shared_tab_people.dart';
import 'package:harness/agent_messages/tab_activity_sidebar.dart';
import 'package:harness/agent_messages/tab_people.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/screens/swarm_menu_bus.dart';
import 'package:harness/screens/swarm_screen.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/sharing/shared_harness_bar.dart';
import 'package:harness/sharing/shared_harness_panel.dart';
import 'package:harness/shortcuts/keymap_commands.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/pane_layout_store.dart';
import 'package:harness/state/swarm_catalog.dart';
import 'package:harness/widgets/desktop_workspace_tab.dart';
import 'package:harness/widgets/in_window_menu_bar.dart';
import 'package:harness/ws/local_cli_discovery.dart';
import 'package:harness/ws/ws_conn.dart';

import 'support/agent_messages_api.dart';
import 'swarm_interactions_test.dart' show chord;
import 'swarm_state_test.dart' show MemoryStore;

/// An older backend: its listing still names `m/a1` the leader of every tab.
class _Api extends AgentMessagesApi {
  @override
  Future<Map<String, dynamic>?> readAgentMessageTabs() async {
    final base = await super.readAgentMessageTabs();
    for (final tab in (base?['tabs'] as List?) ?? const []) {
      (tab as Map<String, dynamic>)['leader'] = {
        'machineId': 'm',
        'agentId': 'a1',
      };
    }
    return base;
  }
}

const _noShares = <String, dynamic>{
  'api': 2,
  'me': {'accountId': 'bob', 'email': 'bob@example.com', 'machineId': 'm'},
  'rosters': [],
  'invites': [],
  'alerts': [],
  'pending': [],
  'notices': [],
  'untrusted': [],
  'activity': [],
};

/// Bob shares [deskTab] from this computer with Alice, who put her `ma/b1` in
/// it; the roster, as an older sharing computer sends it, names `ma/b1` its
/// leader.
Map<String, dynamic> _sharedWithLeader(String deskTab) => {
  ..._noShares,
  'rosters': [
    {
      'sharedTabId': 'aaaaaaaaaaaaaaaaaaaaaaaa',
      'tabId': deskTab,
      'version': 3,
      'name': 'app',
      'owner': {
        'accountId': 'bob',
        'email': 'bob@example.com',
        'machineId': 'm',
        'machinePublicKey': 'k',
      },
      'leader': {'machineId': 'ma', 'agentId': 'b1'},
      'members': [
        {'accountId': 'alice', 'email': 'alice@example.com', 'name': 'Alice'},
      ],
      'invites': [],
      'harnesses': [
        for (final id in ['a0', 'a1'])
          {
            'accountId': 'bob',
            'machineId': 'm',
            'agentId': id,
            'name': id,
            'engine': 'codex',
          },
        {
          'accountId': 'alice',
          'machineId': 'ma',
          'agentId': 'b1',
          'name': 'b1',
          'engine': 'claude',
        },
      ],
    },
  ],
};

/// This computer's daemon: [shares] (none at first), and Tab Activity's rows
/// `a0, a1`.
class _Daemon extends WsConn {
  _Daemon()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  Map<String, dynamic> shares = _noShares;

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    if (type != 'agent_messages') return const {};
    return switch (payload['action']) {
      'shares' => shares,
      'tab_activity' => {
        'harnesses': [
          for (final id in ['a0', 'a1'])
            {'machineId': 'm', 'agentId': id, 'state': 'idle'},
        ],
      },
      _ => const {},
    };
  }

  @override
  Future<void> close() async {}
}

class _Discovery extends LocalCliDiscovery {
  _Discovery() : super(config: AppConfig.dev);
  @override
  Future<String?> computerId() async => 'abcdef0123456789';
  @override
  Future<LocalCliEndpoint?> discover({String? expectedComputerId}) async =>
      null;
}

const _mine = Machine(
  machineId: 'm',
  computerId: 'abcdef0123456789',
  authMode: MachineAuthMode.remote,
  name: 'This Mac',
);

/// Alice's computer, sharing her `b1` with Bob.
final _alice = Machine(
  machineId: 'ma',
  authMode: MachineAuthMode.remote,
  name: 'alice-mbp',
  isShared: true,
  ownerName: 'Alice',
  status: 'running',
  sharedHarnesses: [
    SharedHarness(
      id: 'grant-b1',
      agentId: 'b1',
      name: 'b1',
      engine: 'claude',
      expiresAt: DateTime.utc(2030),
    ),
  ],
);

Future<void> _settle() async {
  for (var i = 0; i < 40; i++) {
    await Future<void>.delayed(Duration.zero);
  }
}

/// Signed in with Agent Messages on, a new tab holding `m/a0` and `m/a1`, the
/// listing read again once the tab is in it, and `a0` focused as a person
/// clicks it. [shared]: Bob shares the tab with Alice, her `ma/b1` is in it
/// too, and the roster names `ma/b1` its leader.
Future<(AppNotifier, String)> _started(
  WidgetTester tester, {
  bool shared = false,
}) async {
  late AppNotifier app;
  late String tab;
  final daemon = _Daemon();
  await tester.runAsync(() async {
    app = AppNotifier(
      config: AppConfig.dev,
      authSession: AuthSession(storage: MemoryStore()),
      configStore: null,
      connectionForTest: (_) => daemon,
      localCliDiscovery: _Discovery(),
      paneLayoutStore: PaneLayoutStore(storage: MemoryStore()),
    )..hasNavigationRail = false;
    app.machines = [_mine, if (shared) _alice];
    if (shared) {
      app.machineStates['ma'] = MachineState(_alice)
        ..agentLoadStatus = AgentLoadStatus.loaded
        ..nodeOnline = true
        ..agents = [
          Agent(
            id: 'b1',
            name: 'b1',
            engine: 'claude',
            terminalAvailable: true,
          ),
        ];
    }
    app.machineStates['m'] = MachineState(_mine)
      ..nodeOnline = true
      ..connectionStatus = ConnectionStatus.connected
      ..agentLoadStatus = AgentLoadStatus.loaded
      ..localOnly = true
      ..agents = [
        for (final id in ['a0', 'a1'])
          Agent(id: id, name: id, engine: 'codex', terminalAvailable: true),
      ];
    app
      ..api = _Api()
      ..status = AppStatus.authenticated;
    await app.deskStartForTest();
    await _settle();
    await agentMessagesSwitch(app, true);
    app.newSwarm();
    tab = app.activeSwarmId;
    for (final (machine, id) in [
      ('m', 'a0'),
      ('m', 'a1'),
      if (shared) ('ma', 'b1'),
    ]) {
      await app.assignAgentToPane(
        null,
        machine,
        id,
        swarmId: tab,
        focus: false,
        intent: AttachIntent.automatic,
      );
    }
    await _settle();
    if (shared) {
      daemon.shares = _sharedWithLeader(tab);
      await app.sharedTabs.refresh();
      await _settle();
      expect(app.sharedTabs.tabForDesk(tab)?.ownedBy('bob'), isTrue);
    }
    await app.agentMessages.refresh();
    await _settle();
    app.focusPane(app.panes.firstWhere((p) => p.agentId == 'a0').id);
  });
  addTearDown(app.dispose);
  return (app, tab);
}

Future<void> _pumpBody(WidgetTester tester, Widget body) => tester.pumpWidget(
  MaterialApp(
    theme: grid.buildAppTheme(brightness: Brightness.dark),
    home: Scaffold(body: body),
  ),
);

/// The workspace as the window draws it. With [bar], the in-window menu bar
/// (Linux, Windows) sits above it and draws what the screen publishes for the
/// menus: in a test only the channel's screen publishes, so it is read there.
Future<void> _mountWorkspace(
  WidgetTester tester,
  AppNotifier app, {
  SwarmMenuState? bar,
}) async {
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = const Size(1280, 800);
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await tester.pumpWidget(
    MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: grid.buildAppTheme(brightness: Brightness.dark),
      home: Column(
        children: [
          if (bar != null)
            InWindowMenuBar(onAction: (_) async {}, state: bar, visible: true),
          Expanded(
            child: SwarmScreen(
              notifier: app,
              nativeTabs: bar != null,
              projectStore: SwarmProjectStore(),
            ),
          ),
        ],
      ),
    ),
  );
  await tester.pump(const Duration(milliseconds: 100));
}

/// Right-click the tab, Show Agent Messages, then the People pill.
Future<void> _openPeople(WidgetTester tester, String tab) async {
  await tester.tap(
    find.byWidgetPredicate((w) => w is DesktopWorkspaceTab && w.id == tab),
    buttons: kSecondaryButton,
  );
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 300));
  await tester.tap(find.text('Show Agent Messages'));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 300));
  await tester.tap(find.byKey(const ValueKey('agent-messages-tab:people')));
  for (var i = 0; i < 6; i++) {
    await tester.runAsync(
      () => Future<void>.delayed(const Duration(milliseconds: 10)),
    );
    await tester.pump(const Duration(milliseconds: 50));
  }
}

void _expectNoLeaderText() {
  for (final text in ['Leader', 'Make Leader', 'Remove Leader']) {
    expect(find.text(text), findsNothing, reason: text);
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('the pane chip of a focused harness shows no Leader and no '
      'Make Leader', (tester) async {
    final (app, _) = await _started(tester);
    for (final agent in ['a0', 'a1']) {
      await _pumpBody(
        tester,
        Row(
          children: [
            PaneSharedChips(
              app: app,
              machineId: 'm',
              agentId: agent,
              style: const TextStyle(fontSize: 12),
            ),
          ],
        ),
      );
      for (final key in [
        'pane-chip-leader',
        'pane-chip-make-leader',
        'pane-chip-remove-leader',
      ]) {
        expect(find.byKey(ValueKey(key)), findsNothing, reason: '$agent $key');
      }
      _expectNoLeaderText();
    }
  });

  testWidgets(
    'the File menu offers no Make Leader',
    (tester) async {
      final (app, _) = await _started(tester);
      const channel = MethodChannel('harness/swarm_tabs');
      final messenger = tester.binding.defaultBinaryMessenger;
      final bar = SwarmMenuState();
      final updates = <Map>[];
      messenger.setMockMethodCallHandler(channel, (call) async {
        if (call.method == 'update') {
          final payload = call.arguments as Map;
          updates.add(payload);
          bar.apply('update', payload);
        }
        return true;
      });
      addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
      await _mountWorkspace(tester, app, bar: bar);
      await tester.tap(find.byKey(const Key('menu-bar-file')));
      // The workspace never settles (a terminal blinks): wait out the menu's
      // opening instead.
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      expect(
        find.text('Share Harness'),
        findsOneWidget,
        reason: 'File is open',
      );
      expect(find.byKey(const Key('menu-bar-toggle-leader')), findsNothing);
      _expectNoLeaderText();
      final published = updates.lastWhere((u) => u['paneActions'] != null);
      expect(published.containsKey('leaderAction'), isFalse);
      expect(
        (published['paneActions'] as Map).containsKey('toggleLeader'),
        isFalse,
      );
      await tester.pumpWidget(const SizedBox());
    },
    variant: TargetPlatformVariant({
      TargetPlatform.linux,
      TargetPlatform.windows,
    }),
  );

  testWidgets('the palette finds no leader command', (tester) async {
    final (app, _) = await _started(tester);
    await _mountWorkspace(tester, app);
    await chord(tester, LogicalKeyboardKey.keyP, shift: true);
    await tester.enterText(
      find.byKey(const ValueKey('swarm-search-input')),
      '> leader',
    );
    await tester.pump();
    expect(
      find.textContaining('Make Leader', findRichText: true),
      findsNothing,
    );
    expect(
      find.textContaining('Remove Leader', findRichText: true),
      findsNothing,
    );
    expect(harnessCommandById['agent_messages.make_leader'], isNull);
    expect(harnessCommandById['agent_messages.remove_leader'], isNull);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('People shows no leader badge and no Make Leader', (
    tester,
  ) async {
    final (app, tab) = await _started(tester);
    await _mountWorkspace(tester, app);
    await _openPeople(tester, tab);
    expect(find.byType(TabPeople), findsOneWidget);
    expect(
      find.byKey(const ValueKey('people-harness:m/a1')),
      findsOneWidget,
      reason: 'People lists the tab\'s harnesses',
    );
    for (final agent in ['a0', 'a1']) {
      expect(find.byKey(ValueKey('people-leader:m/$agent')), findsNothing);
    }
    expect(find.text('leader'), findsNothing);
    _expectNoLeaderText();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the sidebar lists harnesses in desk order with no Leader '
      'label', (tester) async {
    final (app, _) = await _started(tester);
    await _mountWorkspace(tester, app);
    await tester.tap(find.byKey(const ValueKey('swarm-tab-activity-button')));
    // The first read starts after the first frame; its answer lands in
    // microtasks.
    await tester.pump();
    await tester.pump();
    await tester.pump();
    expect(find.byType(TabActivitySidebar), findsOneWidget);
    final a0 = find.byKey(const ValueKey('tab-activity-harness:m/a0'));
    final a1 = find.byKey(const ValueKey('tab-activity-harness:m/a1'));
    expect(a0, findsOneWidget);
    expect(a1, findsOneWidget);
    expect(tester.getTopLeft(a0).dy, lessThan(tester.getTopLeft(a1).dy));
    for (final agent in ['a0', 'a1']) {
      expect(
        find.byKey(ValueKey('tab-activity-leader:m/$agent')),
        findsNothing,
      );
    }
    _expectNoLeaderText();
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a shared tab whose roster names a leader shows no Leader in '
      'the pane chip, People or the shared harness bar', (tester) async {
    final (app, tab) = await _started(tester, shared: true);
    for (final (machine, agent) in [('m', 'a0'), ('m', 'a1'), ('ma', 'b1')]) {
      await _pumpBody(
        tester,
        Row(
          children: [
            PaneSharedChips(
              app: app,
              machineId: machine,
              agentId: agent,
              style: const TextStyle(fontSize: 12),
            ),
          ],
        ),
      );
      _expectNoLeaderText();
    }

    await _mountWorkspace(tester, app);
    await _openPeople(tester, tab);
    expect(find.byType(SharedTabPeople), findsOneWidget);
    expect(
      find.byKey(const ValueKey('people-harness:ma/b1')),
      findsOneWidget,
      reason: 'People lists Alice\'s harness',
    );
    for (final key in ['m/a0', 'm/a1', 'ma/b1']) {
      expect(find.byKey(ValueKey('people-leader:$key')), findsNothing);
    }
    expect(find.text('leader'), findsNothing);
    _expectNoLeaderText();

    final pane = app.panes.singleWhere((p) => p.machineId == 'ma');
    await tester.pumpWidget(
      MaterialApp(
        theme: grid.buildAppTheme(brightness: Brightness.dark),
        home: Scaffold(
          body: SharedHarnessPanel(
            notifier: app,
            pane: pane,
            grant: pane.sharedHarness!,
            // Ended, so no socket opens; the bar reads the same.
            hasAccess: false,
            visible: true,
            onClose: () {},
          ),
        ),
      ),
    );
    await tester.pump();
    expect(find.byType(SharedHarnessBar), findsOneWidget);
    expect(find.text('View only'), findsOneWidget);
    _expectNoLeaderText();
    await tester.pumpWidget(const SizedBox());
    // Alice's pane in the workspace dialled its share; closing it waits up to
    // 2 s for the socket.
    await tester.pump(const Duration(seconds: 2));
  });
}
