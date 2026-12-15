// Hachi has left the Desktop (#5466), clicked through as a person does: what the account still says
// (the backend answers `hachi: true` until it forgets the setting), a tab a Desktop with Hachi on
// wrote to the desk, and an older CLI's goal notice are all ordinary, or nothing at all.
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/core/project_folder.dart';
import 'package:harness/notify/agent_alerts.dart';
import 'package:harness/notify/alert_sounds.dart';
import 'package:harness/screens/swarm_screen.dart';
import 'package:harness/settings/experimental_features.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/state/app_state.dart';
import 'package:harness/state/desk_sync.dart';
import 'package:harness/state/swarm_catalog.dart' show SwarmProjectStore;
import 'package:harness/ws/local_cli_discovery.dart';
import 'package:harness/ws/ws_conn.dart';

import 'desk_sync_test.dart' show hachiId;
import 'support/desk_api.dart';
import 'swarm_interactions_test.dart' show chord;
import 'swarm_state_test.dart' show MemoryStore;

const hachiAgent = Agent(
  id: 'h1',
  name: 'Hachi',
  engine: 'claude',
  dsh: 'autonomous/hachi',
);

/// The backend until it forgets the setting (#5466 Part 3): it still names `hachi`, on for this
/// account.
class _OldServer implements ExperimentalSettingsTransport {
  Map<String, bool> get _features => {
    for (final feature in ExperimentalFeature.values) feature.id: false,
    'hachi': true,
  };

  @override
  Future<Map<String, dynamic>> read() async => {
    'accountId': 'u1',
    'revision': 1,
    'features': _features,
    'available': {for (final id in _features.keys) id: true},
  };

  @override
  Future<Map<String, dynamic>> write(
    String accountId,
    ExperimentalFeature feature,
    bool enabled,
  ) => throw StateError('no switch is turned here');
}

/// This computer's daemon: every request recorded, and any harness it is asked for made.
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
  final requests = <({String type, Map<String, dynamic> payload})>[];

  @override
  Future<void> waitUntilReady({
    Duration timeout = const Duration(seconds: 10),
  }) async {}

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    requests.add((type: type, payload: Map.of(payload)));
    if (type != 'agent_create') return {};
    return {
      'state': 'created',
      'creationId': payload['creationId'],
      'agent': {
        'id': 'made-1',
        'name': payload['name'],
        'engine': payload['engine'],
        'dsh': payload['dsh'],
        'terminal': {'available': true},
      },
    };
  }
}

/// A signed-in window on this Mac (`m`, connected), its banners on.
class _Window extends AppNotifier {
  _Window(this.daemon)
    : super(
        config: AppConfig.dev,
        authSession: AuthSession(),
        configStore: null,
        connectionForTest: (_) => daemon,
        experimentalSettingsTransport: _OldServer(),
        agentAlerts: AgentAlerts(
          store: ScreenAlertStore(storage: MemoryStore())..value = true,
        ),
      ) {
    hasNavigationRail = false;
    const local = Machine(
      machineId: 'm',
      authMode: MachineAuthMode.remote,
      name: 'This Mac',
    );
    machines = [local];
    machineStates['m'] = MachineState(local)
      ..localEndpoint = LocalCliEndpoint(
        computerId: 'fixture',
        wsUri: Uri.parse('ws://fixture.invalid'),
        protocolVersion: 1,
        terminalProtocolVersion: 3,
      )
      ..connectionStatus = ConnectionStatus.connected
      ..agentLoadStatus = AgentLoadStatus.loaded;
    currentUser = const CurrentUserProfile(id: 'u1', email: 'u1@example.test');
  }

  final _Daemon daemon;

  /// A harness's folder without the disk: a widget test's clock never finishes real I/O, so a
  /// create that got this far would hang instead of being seen.
  @override
  Future<String> prepareLocalProjectFolder(
    ProjectFolderRequest request, {
    String label = 'harness',
  }) async => '/home/test/harnesses/${request.name}';
}

void main() {
  /// Built in the test's own zone, the account's settings read: the first read starts with it.
  Future<_Window> window(WidgetTester tester) async {
    final app = _Window(_Daemon());
    addTearDown(app.dispose);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1280, 800);
    addTearDown(tester.view.reset);
    await app.experimentalFeatures.refresh();
    return app;
  }

  Future<void> mount(WidgetTester tester, _Window app) async {
    await tester.pumpWidget(
      MaterialApp(
        debugShowCheckedModeBanner: false,
        theme: grid.buildAppTheme(brightness: Brightness.dark),
        home: SwarmScreen(
          notifier: app,
          nativeTabs: false,
          projectStore: SwarmProjectStore(),
        ),
      ),
    );
    await tester.pump(const Duration(milliseconds: 100));
  }

  /// A few frames, each letting replies land: a terminal's caret keeps the workspace from settling.
  Future<void> settle(WidgetTester tester) async {
    for (var i = 0; i < 5; i++) {
      await tester.pump(const Duration(milliseconds: 100));
    }
  }

  Future<void> unmount(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 10));
  }

  testWidgets(
    'Settings ▸ Experimental shows no Hachi, though the account still says it is on',
    (tester) async {
      final app = await window(tester);
      // The old answer loads whole: the name it no longer knows is skipped, not an error.
      expect(app.experimentalFeatures.loaded, isTrue);
      expect(app.experimentalFeatures.error, isNull);
      await mount(tester, app);
      await chord(tester, LogicalKeyboardKey.comma);
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byKey(const Key('settings-search-field')),
        'experimental',
      );
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pumpAndSettle();
      expect(
        find.byKey(const ValueKey('experimental-share_button')),
        findsOneWidget,
        reason: 'the section is open',
      );
      expect(find.byKey(const ValueKey('experimental-hachi')), findsNothing);
      expect(find.text('Hachi'), findsNothing);
      await unmount(tester);
    },
  );

  testWidgets('⇧⌘H opens nothing and creates nothing', (tester) async {
    final app = await window(tester);
    await mount(tester, app);
    final tabs = app.swarms.map((s) => s.id).toList();
    final active = app.activeSwarmId;
    await chord(tester, LogicalKeyboardKey.keyH, shift: true);
    await settle(tester);
    expect(app.daemon.requests.where((r) => r.type == 'agent_create'), isEmpty);
    expect(app.swarms.map((s) => s.id), tabs);
    expect(app.activeSwarmId, active);
    await unmount(tester);
  });

  testWidgets(
    'a desk tab under Hachi\'s old id is an ordinary tab: where the desk put it, numbered, closed by its ×',
    (tester) async {
      final app = await window(tester);
      app.stateOf('m')!.agents = const [
        Agent(id: 'a1', name: 'Work', engine: 'codex'),
        hachiAgent,
      ];
      app.api = DeskApi()
        ..doc = const DeskDoc(
          revision: 1,
          tabs: [
            DeskTab(
              id: 'd1',
              name: 'Work',
              nameIsCustom: true,
              panes: [DeskPaneRef(machineId: 'm', agentId: 'a1')],
            ),
            DeskTab(
              id: hachiId,
              name: 'Hachi',
              nameIsCustom: true,
              panes: [DeskPaneRef(machineId: 'm', agentId: 'h1')],
            ),
          ],
        );
      // This window's starter tab, seeded after the desk's own tabs.
      final starter = app.activeSwarm;
      await app.deskStartForTest();
      await mount(tester, app);
      expect(app.swarms.map((s) => s.id), ['d1', hachiId, starter.id]);

      await chord(tester, LogicalKeyboardKey.digit2);
      expect(app.activeSwarmId, hachiId);

      final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
      await mouse.addPointer(location: const Offset(1200, 700));
      await mouse.moveTo(tester.getCenter(find.byKey(const ValueKey(hachiId))));
      await tester.pump();
      final close = find.byKey(const ValueKey('tab-close:$hachiId'));
      expect(close.hitTestable(), findsOneWidget);
      await tester.tap(close.hitTestable());
      await mouse.removePointer();
      await settle(tester);
      expect(app.swarms.map((s) => s.id), ['d1', starter.id]);
      await unmount(tester);
    },
  );

  testWidgets('hachi_goal_done from an older CLI raises no notice', (
    tester,
  ) async {
    final app = await window(tester);
    await mount(tester, app);
    app.stateOf('m')!.agents = const [hachiAgent];
    await app.handleMachineEventForTest('m', {
      'type': 'hachi_goal_done',
      'payload': {'agentId': 'h1', 'goalId': 'g1', 'title': 'flaky login test'},
    });
    await tester.pump();
    expect(find.text('Hachi: flaky login test is done'), findsNothing);
    expect(app.agentAlerts.alerts, isEmpty);
    expect(app.agentUnread.kindFor('m', 'h1'), isNull);
    await unmount(tester);
  });
}
