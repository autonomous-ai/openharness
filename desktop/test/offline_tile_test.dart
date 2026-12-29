// What a tile says when its computer can't be reached, clicked through as a person sees it (#6188).
//
// Each cause from its own fact: this computer's own Harness, this computer's own link, or the
// other computer. While this computer is the cause nothing is said about the others, and a link
// that is back within the first retry changes no tile.
//
// `HARNESS_OFFLINE_CAPTURE_DIR=<folder>` writes the small and large tiles, light and dark.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/state/app_state.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/widgets/pane_grid.dart';
import 'package:harness/ws/local_cli_discovery.dart';
import 'package:harness/ws/ws_conn.dart';

import 'support/capture.dart';

final _captureDir = Platform.environment['HARNESS_OFFLINE_CAPTURE_DIR'];

class _Link extends WsConn {
  _Link(String machineId)
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: machineId,
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  @override
  bool get isReady => true;
  @override
  void wake(String reason) {}
  @override
  Future<void> forceReconnect() async {}
  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async => switch (type) {
    'agents_list' => {
      'agents': [
        {
          'id': machineId == 'here' ? 'l0' : 'a0',
          'name': machineId == 'here' ? 'Notes' : 'Build fixer',
          'engine': 'claude',
          'terminal': {'available': true},
        },
      ],
    },
    'terminal_capabilities' => {
      'protocolVersion': TerminalSession.protocolVersion,
      'backend': 'tmux',
      'available': true,
    },
    _ => <String, dynamic>{},
  };

  @override
  Future<bool> sendTerminalFrame(
    String type,
    Map<String, dynamic> payload,
  ) async => true;
}

const _here = Machine(
  machineId: 'here',
  authMode: MachineAuthMode.remote,
  name: 'Studio',
);
const _remote = Machine(
  machineId: 'remote-1',
  authMode: MachineAuthMode.remote,
  name: 'build-box',
);

/// This computer's daemon: `/api/status` says whether its own link is up ([linkUp]).
class _Discovery extends LocalCliDiscovery {
  _Discovery() : super(config: AppConfig.dev);
  bool linkUp = true;
  @override
  Future<String?> computerId() async => 'aabbccddeeff0011';
  @override
  Future<LocalCliEndpoint?> discover({String? expectedComputerId}) async =>
      LocalCliEndpoint(
        computerId: 'aabbccddeeff0011',
        wsUri: Uri.parse('ws://127.0.0.1/api/local-ws'),
        protocolVersion: localWsProtocolVersion,
        terminalProtocolVersion: localTerminalProtocolVersion,
        backendOnline: linkUp,
      );
}

/// This computer (`Studio`, its daemon answering) and another (`build-box`, [remoteOnline]), each
/// with one agent; tiles for [tiles] of them.
AppNotifier _app({
  required bool remoteOnline,
  List<String> tiles = const ['remote-1'],
  _Discovery? discovery,
}) {
  final links = <String, _Link>{};
  final app = AppNotifier(
    config: AppConfig.dev,
    authSession: AuthSession(),
    configStore: null,
    localCliDiscovery: discovery ?? _Discovery(),
    connectionForTest: (id) => links.putIfAbsent(id, () => _Link(id)),
  )..hasNavigationRail = false;
  app.machines = [_here, _remote];
  app.machineStates['here'] = MachineState(_here)
    ..localOnly = true
    ..localEndpoint = LocalCliEndpoint(
      computerId: 'aabbccddeeff0011',
      wsUri: Uri.parse('ws://127.0.0.1/api/local-ws'),
      protocolVersion: localWsProtocolVersion,
      terminalProtocolVersion: localTerminalProtocolVersion,
    )
    ..nodeOnline = true
    ..connectionStatus = ConnectionStatus.connected
    ..agentLoadStatus = AgentLoadStatus.loaded
    ..agents = [const Agent(id: 'l0', name: 'Notes', terminalAvailable: true)];
  app.machineStates['remote-1'] = MachineState(_remote)
    ..nodeOnline = remoteOnline
    ..connectionStatus = remoteOnline
        ? ConnectionStatus.connected
        : ConnectionStatus.disconnected
    ..agentLoadStatus = AgentLoadStatus.loaded
    ..agents = [
      const Agent(id: 'a0', name: 'Build fixer', terminalAvailable: true),
    ];
  var id = 1;
  for (final machineId in tiles) {
    app.activeSwarm.panes.add(
      TerminalPane(
        id: id++,
        machineId: machineId,
        agentId: machineId == 'here' ? 'l0' : 'a0',
      ),
    );
  }
  return app;
}

final _field = FocusNode(debugLabel: 'beside the grid');

Future<void> _pump(
  WidgetTester tester,
  AppNotifier app, {
  Size size = const Size(1100, 760),
  Brightness brightness = Brightness.light,
}) async {
  final oldBrightness = grid.AppTheme.brightness.value;
  final oldPalette = grid.AppTheme.palette.value;
  grid.AppTheme.palette.value = grid.AppTheme.paletteFor(brightness);
  grid.AppTheme.brightness.value = brightness;
  addTearDown(() {
    grid.AppTheme.brightness.value = oldBrightness;
    grid.AppTheme.palette.value = oldPalette;
  });
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = size;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    MaterialApp(
      debugShowCheckedModeBanner: false,
      theme: grid.buildAppTheme(brightness: brightness),
      home: Scaffold(
        body: Column(
          children: [
            SizedBox(height: 1, child: TextField(focusNode: _field)),
            Expanded(
              child: ListenableBuilder(
                listenable: app,
                builder: (_, _) => PaneGrid(notifier: app, swarmMode: false),
              ),
            ),
          ],
        ),
      ),
    ),
  );
  await tester.pump();
}

Future<void> _finish(WidgetTester tester, AppNotifier app) async {
  await tester.pumpWidget(const SizedBox());
  app.dispose();
}

/// Too small for the card: a tile says it in one line.
const _small = Size(900, 420);

void main() {
  setUpAll(() => loadCaptureFonts(_captureDir));

  testWidgets(
    'the other computer off: the small tile names it offline, under the agent\'s name',
    (tester) async {
      final app = _app(remoteOnline: false);
      await _pump(tester, app, size: _small);
      expect(find.text('build-box is offline.'), findsOneWidget);
      expect(find.textContaining('not running'), findsNothing);
      expect(find.text('Build fixer'), findsOneWidget, reason: 'its title');
      await _finish(tester, app);
    },
  );

  testWidgets('the other computer off: the large card', (tester) async {
    final app = _app(remoteOnline: false);
    await _pump(tester, app);
    expect(find.text('build-box is offline'), findsOneWidget);
    expect(
      find.text(
        'It may be asleep, have no internet, or not be running Harness. '
        'This tile comes back by itself.',
      ),
      findsOneWidget,
    );
    expect(find.text('harness start'), findsOneWidget);
    expect(find.text('Checking…'), findsOneWidget);
    expect(find.textContaining('5s'), findsNothing);
    expect(find.text('Retry now'), findsOneWidget);
    await _finish(tester, app);
  });

  testWidgets(
    'this computer offline: the others\' tiles say so after the hold, its own are untouched',
    (tester) async {
      final app = _app(remoteOnline: false, tiles: const ['here', 'remote-1']);
      await _pump(tester, app, size: const Size(1100, 420));
      final ownBefore = _tileTexts(tester, app, 'here');
      app.noteBackendOnlineForTest(false);
      await tester.pump(const Duration(seconds: 4));
      expect(find.textContaining('This computer is offline'), findsNothing);
      await tester.pump(const Duration(seconds: 1));
      expect(
        find.text('This computer is offline. Reconnecting…'),
        findsOneWidget,
      );
      expect(find.textContaining('build-box'), findsNothing);
      expect(_tileTexts(tester, app, 'here'), ownBefore);
      await _finish(tester, app);
    },
  );

  testWidgets('this computer offline: the large card says only that', (
    tester,
  ) async {
    final app = _app(remoteOnline: false);
    await _pump(tester, app);
    app.noteBackendOnlineForTest(false);
    await tester.pump(const Duration(seconds: 5));
    expect(find.text('This computer is offline'), findsOneWidget);
    expect(find.text('Reconnecting…'), findsOneWidget);
    expect(find.textContaining('build-box'), findsNothing);
    expect(find.text('harness start'), findsNothing);
    expect(find.text('Retry now'), findsNothing);
    await _finish(tester, app);
  });

  testWidgets('a drop shorter than the hold changes no tile', (tester) async {
    final app = _app(remoteOnline: true, tiles: const ['here', 'remote-1']);
    await _pump(tester, app, size: const Size(1100, 420));
    final before = _tileTexts(tester, app, 'remote-1');
    app.connectionStatusForTest('remote-1', ConnectionStatus.reconnecting);
    app.noteBackendOnlineForTest(false);
    for (var i = 0; i < 4; i++) {
      await tester.pump(const Duration(seconds: 1));
      expect(_tileTexts(tester, app, 'remote-1'), before);
    }
    app.noteBackendOnlineForTest(true);
    app.connectionStatusForTest('remote-1', ConnectionStatus.connected);
    // Back: its list is read again, and nothing ever said it was away.
    for (var i = 0; i < 10; i++) {
      await tester.pump(const Duration(seconds: 1));
      expect(find.textContaining('offline'), findsNothing);
      expect(find.textContaining('not running'), findsNothing);
    }
    await _finish(tester, app);
  });

  /// This computer's link down past the hold, with build-box's socket dropped
  /// with it: build-box's tile reads this computer offline. Then the link is back.
  Future<AppNotifier> linkBackAfterOutage(WidgetTester tester) async {
    final discovery = _Discovery()..linkUp = false;
    final app = _app(
      remoteOnline: true,
      tiles: const ['here', 'remote-1'],
      discovery: discovery,
    );
    await _pump(tester, app, size: const Size(1100, 420));
    app.noteBackendOnlineForTest(false);
    app.connectionStatusForTest('remote-1', ConnectionStatus.reconnecting);
    await tester.pump(const Duration(seconds: 6));
    expect(
      find.text('This computer is offline. Reconnecting…'),
      findsOneWidget,
    );
    discovery.linkUp = true;
    app.noteBackendOnlineForTest(true);
    await tester.pump();
    return app;
  }

  testWidgets(
    'this computer back: its socket connects at 2 s, and build-box never reads offline',
    (tester) async {
      final app = await linkBackAfterOutage(tester);
      for (var i = 0; i < 2; i++) {
        expect(find.text('build-box is offline.'), findsNothing);
        expect(
          find.text('This computer is offline. Reconnecting…'),
          findsOneWidget,
        );
        await tester.pump(const Duration(seconds: 1));
      }
      app.connectionStatusForTest('remote-1', ConnectionStatus.connected);
      for (var i = 0; i < 5; i++) {
        await tester.pump(const Duration(seconds: 1));
        expect(find.textContaining('offline'), findsNothing);
      }
      await _finish(tester, app);
    },
  );

  testWidgets(
    'this computer back, build-box never connects: it reads offline once the hold ends',
    (tester) async {
      final app = await linkBackAfterOutage(tester);
      await tester.pump(const Duration(milliseconds: 4900));
      expect(find.text('build-box is offline.'), findsNothing);
      expect(
        find.text('This computer is offline. Reconnecting…'),
        findsOneWidget,
      );
      await tester.pump(const Duration(milliseconds: 200));
      expect(find.text('build-box is offline.'), findsOneWidget);
      expect(find.textContaining('This computer is offline'), findsNothing);
      await _finish(tester, app);
    },
  );

  testWidgets('back by itself: no click, and the keyboard stays where it was', (
    tester,
  ) async {
    final app = _app(remoteOnline: false, tiles: const ['here', 'remote-1']);
    await _pump(tester, app, size: const Size(1100, 420));
    app.focusPane(1);
    _field.requestFocus();
    await tester.pump();
    expect(find.text('build-box is offline.'), findsOneWidget);
    await app.handleEventForTest('remote-1', {
      'type': 'node_status',
      'payload': {'online': true},
    });
    await tester.pump(const Duration(seconds: 2));
    expect(find.text('build-box is offline.'), findsNothing);
    expect(_field.hasFocus, isTrue);
    expect(app.focusedPaneId, 1);
    await _finish(tester, app);
  });

  for (final brightness in Brightness.values) {
    testWidgets('pictures, ${brightness.name}', (tester) async {
      if (_captureDir == null) return;
      for (final (name, ownLinkDown) in [
        ('computer-offline', false),
        ('this-computer-offline', true),
      ]) {
        for (final (size, label) in [
          (_small, 'small'),
          (const Size(1100, 760), 'large'),
        ]) {
          final app = _app(remoteOnline: false);
          await _pump(tester, app, size: size, brightness: brightness);
          if (ownLinkDown) {
            app.noteBackendOnlineForTest(false);
            await tester.pump(const Duration(seconds: 5));
          }
          await captureWindow(
            tester,
            _captureDir,
            '$name-$label-${brightness.name}',
          );
          await _finish(tester, app);
        }
      }
    });
  }
}

/// Every text in the tile of [machineId]'s agent.
List<String> _tileTexts(
  WidgetTester tester,
  AppNotifier app,
  String machineId,
) {
  final pane = app.activeSwarm.panes.firstWhere(
    (p) => p.machineId == machineId,
  );
  return [
    for (final text in tester.widgetList<Text>(
      find.descendant(
        of: find.byKey(pane.cellKey),
        matching: find.byType(Text),
      ),
    ))
      text.data ?? '',
  ];
}
