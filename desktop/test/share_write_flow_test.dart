import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/sharing/share_harness_dialog.dart';
import 'package:harness/sharing/shared_harness_panel.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/widgets/terminal_panel.dart';
import 'package:harness/ws/ws_conn.dart';
import 'package:xterm/xterm.dart';

import 'support/loopback_websocket.dart';
import 'support/real_fonts.dart';
import 'swarm_state_test.dart' show createApp;

/// A harness shared with write permission, clicked through as people use it
/// (#5035): the owner invites Dana to control; Dana's pane watches until she
/// presses Take control or clicks in it, then types; the owner's own pane,
/// taken by Dana, keeps watching her until a click or Take control (#5082).
void main() {
  setUpAll(() async {
    await loadRealFonts();
    HttpOverrides.global = null;
  });

  final takeControl = find.widgetWithText(FilledButton, 'Take control');
  Future<void> click(WidgetTester tester) =>
      tester.tapAt(tester.getCenter(find.byType(TerminalView)));

  testWidgets('the owner invites someone to control', (tester) async {
    tester.view.physicalSize = const Size(1600, 900);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final app = _OwnerApp();
    await tester.pumpWidget(
      MaterialApp(
        theme: grid.buildAppTheme(brightness: Brightness.dark),
        home: Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () => showShareHarnessDialog(
                context,
                app,
                'machine',
                'agent',
                'Climate dashboard',
              ),
              child: const Text('Share'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('Share'));
    await tester.pumpAndSettle();

    await tester.tap(find.text('People'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'dana@example.com');
    await tester.pump();
    await tester.tap(find.text('Options'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Permission'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Can control'));
    await tester.pumpAndSettle();
    expect(
      find.text('They type into your own Claude Code login.'),
      findsOneWidget,
    );

    await tester.tap(find.text('People'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Add people'));
    await tester.pumpAndSettle();
    expect(app.invites, [
      {
        'emails': ['dana@example.com'],
        'days': 30,
        'permission': 'write',
      },
    ]);
    expect(find.text('dana@example.com'), findsOneWidget);
    expect(find.textContaining('Can control · Until '), findsOneWidget);
    expect(find.text('1 person can now control this harness.'), findsOneWidget);
    expect(tester.takeException(), isNull);

    await tester.tap(find.text('Close'));
    await tester.pumpAndSettle();
    app.dispose();
  });

  /// Dana opens the harness while the owner's Mac holds it, takes control
  /// with [take] and types.
  Future<void> guestTakesAndTypes(
    WidgetTester tester,
    Future<void> Function() take,
  ) async {
    tester.view.physicalSize = const Size(1100, 760);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    // The owner's Mac is at the terminal when Dana opens the harness.
    final daemon = _GuestDaemon()
      ..heldBy = {'kind': 'desktop', 'name': 'MacBook Pro'}
      // A link as slow as the Windows runner's.
      ..latency = const Duration(milliseconds: 30);
    await tester.runAsync(daemon.start);
    final app = AppNotifier(
      config: AppConfig(
        apiBaseUrl: 'http://127.0.0.1:9',
        localCliBaseUrl: 'http://127.0.0.1:${daemon.server.port}',
      ),
      authSession: AuthSession(),
      configStore: null,
    );
    // The loopback daemon fixture; Windows otherwise dials only its pipe.
    app.allowLocalTcpFixtureForTest = true;
    final grant = SharedHarness(
      id: 'grant',
      agentId: 'agent',
      name: 'Climate dashboard',
      engine: 'claude',
      expiresAt: DateTime(2027),
      permission: 'write',
    );
    await tester.pumpWidget(
      MaterialApp(
        theme: grid.buildAppTheme(brightness: Brightness.dark),
        home: Scaffold(
          body: SharedHarnessPanel(
            notifier: app,
            pane: TerminalPane(id: 1, machineId: 'shared', agentId: 'agent')
              ..sharedHarness = grant,
            grant: grant,
            hasAccess: true,
            visible: true,
            onClose: () {},
          ),
        ),
      ),
    );
    Future<void> settle(bool Function() ready) async {
      for (var i = 0; i < 150; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 20)),
        );
        await tester.pump();
        if (ready()) return;
      }
      fail('The shared pane did not reach the expected state');
    }

    const band = 'MacBook Pro took control of this terminal';
    await settle(() => find.text(band).evaluate().isNotEmpty);
    expect(daemon.opens.single, containsPair('takeover', false));
    expect(takeControl, findsOneWidget);

    // The band goes as the take reopens, before the open reaches the
    // daemon: the pane is waited for until it types.
    await take();
    await settle(
      () => tester
          .widget<TerminalPanel>(find.byType(TerminalPanel))
          .session
          .acceptsInput,
    );
    expect(daemon.opens, hasLength(2));
    expect(daemon.opens.last, containsPair('takeover', true));
    expect(find.text(band), findsNothing);
    expect(takeControl, findsNothing);

    await tester.tapAt(tester.getCenter(find.byType(TerminalView)));
    await tester.pump();
    tester.testTextInput.enterText('a');
    await settle(() => daemon.binary.isNotEmpty);
    final key = decodeTerminalLocal(Uint8List.fromList(daemon.binary.single))!;
    expect(key.kind, TerminalBinaryKind.input);
    expect(utf8.decode(key.bytes), 'a');
    expect(daemon.opens, hasLength(2));

    // A tap into a live terminal arms xterm's double-tap recognizer.
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpWidget(const SizedBox());
    app.dispose();
    await tester.runAsync(daemon.stop);
    await tester.pump(const Duration(seconds: 6));
  }

  testWidgets(
    'a guest takes control of a write share and types',
    (tester) => guestTakesAndTypes(tester, () => tester.tap(takeControl)),
  );

  testWidgets(
    'a guest\'s click takes control of a write share',
    (tester) => guestTakesAndTypes(tester, () => click(tester)),
  );

  /// The owner's own pane, taken by Dana, watches her until [take].
  Future<void> ownerWatchesGuestUntil(
    WidgetTester tester,
    Future<void> Function() take,
  ) async {
    final conn = _OwnerConn();
    final app = createApp(connectionForTest: (_) => conn);
    app.stateOf('m')!
      ..nodeOnline = true
      ..terminalCapabilityAvailable = true;
    unawaited(app.addAgentToSwarm('m', 'a0'));
    await tester.pump();
    final session = app.paneOfAgent('m', 'a0')!.session!;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Center(
            child: SizedBox(
              width: 900,
              height: 400,
              child: AnimatedBuilder(
                animation: app,
                builder: (_, _) => TerminalPanel(
                  notifier: app,
                  session: session,
                  focused: true,
                ),
              ),
            ),
          ),
        ),
      ),
    );
    await tester.pump();
    await tester.pump();
    Future<void> ready({required bool readOnly, Object? heldBy}) async {
      await session.handleFrame('terminal_ready', {
        'requestId': conn.opens.last['requestId'],
        'protocolVersion': 3,
        'streamId': 'stream-${conn.opens.length}',
        'agentId': 'a0',
        'readOnly': readOnly,
        'heldBy': ?heldBy,
      });
      await tester.pump();
    }

    // The terminal's first screen: the pane is live once it is drawn.
    Future<void> keyframe() async {
      await session.handleBinary(
        TerminalBinaryFrame(
          kind: TerminalBinaryKind.keyframe,
          streamId: 'stream-${conn.opens.length}',
          seq: 0,
          bytes: Uint8List.fromList(utf8.encode('OWNER_OUTPUT')),
          compressed: false,
          cols: 80,
          rows: 24,
        ),
      );
      await tester.pump();
    }

    expect(conn.opens.single, containsPair('takeover', true));
    await ready(readOnly: false);
    await keyframe();
    expect(session.status, TerminalSessionStatus.controlling);

    const dana = {'kind': 'guest', 'name': 'Dana'};
    await session.handleFrame('terminal_closed', {
      'streamId': 'stream-1',
      'code': 'TERMINAL_TAKEN_OVER',
      'takenBy': dana,
    });
    await tester.pump();
    // It reopens at once to watch her, never to take the terminal back.
    expect(conn.opens, hasLength(2));
    expect(conn.opens.last, containsPair('takeover', false));
    await ready(readOnly: true, heldBy: dana);
    await keyframe();
    expect(session.watching, isTrue);
    expect(find.text('Dana took control of this terminal'), findsOneWidget);

    await take();
    await tester.pump();
    expect(conn.opens, hasLength(3));
    expect(conn.opens.last, containsPair('takeover', true));
    expect(find.text('Taking control…'), findsOneWidget);

    // A tap into a live terminal arms xterm's double-tap recognizer.
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpWidget(const SizedBox());
    app.dispose();
  }

  testWidgets(
    'the owner\'s pane watches the guest until Take control',
    (tester) => ownerWatchesGuestUntil(tester, () => tester.tap(takeControl)),
  );

  testWidgets(
    'the owner\'s click takes the pane back from the guest',
    (tester) => ownerWatchesGuestUntil(tester, () => click(tester)),
  );
}

/// The owner's app, whose daemon keeps each invitation it is sent.
class _OwnerApp extends AppNotifier {
  _OwnerApp()
    : super(
        config: AppConfig.dev,
        authSession: AuthSession(),
        configStore: null,
      ) {
    machineStates['machine'] = MachineState(
      const Machine(
        machineId: 'machine',
        authMode: MachineAuthMode.remote,
        name: 'Studio',
      ),
    )..agents = [const Agent(id: 'agent', name: 'Dashboard', engine: 'claude')];
  }

  final invites = <Map<String, dynamic>>[];

  @override
  Future<Map<String, dynamic>> manageHarnessShares(
    String machineId,
    String agentId,
    String action, [
    Map<String, dynamic> payload = const {},
  ]) async {
    if (action == 'invite') invites.add(payload);
    return {
      'shares': [
        for (final invite in invites)
          for (final email in invite['emails'] as List)
            {
              'id': email,
              'email': email,
              'expiresAt': '2027-01-08T00:00:00.000Z',
              'permission': invite['permission'] ?? 'read',
            },
      ],
    };
  }
}

/// The owner's own daemon, keeping the terminal frames its pane sends.
class _OwnerConn extends WsConn {
  _OwnerConn()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  final opens = <Map<String, dynamic>>[];

  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async => const {};

  @override
  Future<bool> sendTerminalFrame(
    String type,
    Map<String, dynamic> payload,
  ) async {
    if (type == 'terminal_open') opens.add(Map.of(payload));
    return true;
  }

  @override
  Future<bool> sendTerminalBinary(Uint8List bytes) async => true;
}

/// Dana's own daemon relaying a write share: a polite open watches whoever
/// holds the owner's terminal, an open with `takeover: true` takes it.
class _GuestDaemon {
  Map<String, dynamic>? heldBy;

  /// How long each frame the pane sends takes to reach this daemon. On
  /// Windows a frame can land after the pane has drawn what sent it: the
  /// test waits for the frame itself.
  Duration latency = Duration.zero;

  final sockets = <WebSocket>[];
  final opens = <Map>[];
  final binary = <List<int>>[];
  late HttpServer server;

  static const streamId = '00112233-4455-6677-8899-aabbccddeeff';

  Future<void> start() async {
    server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    server.listen((request) async {
      final ws = await acceptWebSocket(request);
      if (ws == null) return;
      sockets.add(ws);
      final arriving = latency == Duration.zero
          ? ws
          : ws.asyncMap((raw) => Future.delayed(latency, () => raw));
      arriving.listen((raw) {
        if (ws.readyState != WebSocket.open) return;
        if (raw is! String) {
          binary.add(raw as List<int>);
          return;
        }
        final frame = jsonDecode(raw) as Map<String, dynamic>;
        final type = frame['type'] as String, p = frame['payload'] as Map;
        if (type == 'machine_select') {
          send(ws, 'connected', {'machineId': 'shared', 'readOnly': false});
        } else if (type == 'terminal_open') {
          opens.add(p);
          if (p['takeover'] == true) heldBy = null;
          send(ws, 'terminal_ready', {
            'requestId': p['requestId'],
            'protocolVersion': 3,
            'streamId': streamId,
            'agentId': 'agent',
            'readOnly': heldBy != null,
            'heldBy': ?heldBy,
          });
          ws.add(
            encodeTerminalLocal(
              TerminalBinaryFrame(
                kind: TerminalBinaryKind.keyframe,
                streamId: streamId,
                seq: 0,
                bytes: Uint8List.fromList(utf8.encode('OWNER_OUTPUT')),
                compressed: false,
                cols: 80,
                rows: 24,
              ),
            )!,
          );
        }
      });
    });
  }

  void send(WebSocket ws, String type, Map<String, dynamic> payload) =>
      ws.add(jsonEncode({'type': type, 'payload': payload}));

  Future<void> stop() async {
    for (final ws in sockets) {
      unawaited(ws.close());
    }
    await server.close(force: true);
  }
}
