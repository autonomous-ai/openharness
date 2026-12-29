import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:desktop_drop/desktop_drop.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/api/api_client.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/sharing/harness_comments.dart';
import 'package:harness/sharing/shared_harness_panel.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/state/app_state.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/widgets/pane_grid.dart' show PaneFileDrop, PaneGrid;
import 'package:harness/widgets/terminal_panel.dart';

import 'keymap_host_test.dart' show key;
import 'support/loopback_websocket.dart';
import 'support/real_fonts.dart';

final _png = base64Decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
);

/// The guest's own daemon, as a shared pane reaches it: it answers each
/// connection's `connected` with that connection's [readOnly], hands each open
/// a stream, and keeps every frame the pane sends. It takes an image or file
/// upload as the owner's machine does: accepted, each chunk confirmed, then
/// pasted.
class _GuestDaemon {
  _GuestDaemon({required this.readOnly});

  /// What the daemon says of each connection, by its index: true for a read
  /// share or an older daemon, false for a write share it relays.
  final bool Function(int connection) readOnly;

  /// Who holds the owner's terminal: a polite open then watches them.
  Map<String, dynamic>? heldBy;

  /// While true, opens wait in [held] until [answerHeld]: the pane is between
  /// an open and its answer.
  bool holdOpens = false;
  final held = <({int connection, Map payload})>[];

  /// How long each frame the pane sends takes to reach this daemon, for the
  /// connections opened after it is set. On Windows a frame can land after
  /// the pane has drawn what sent it: a test waits for the frame itself.
  Duration latency = Duration.zero;

  final sockets = <WebSocket>[];
  final frames = <({int connection, String type, Map payload})>[];
  final binary = <({int connection, List<int> bytes})>[];
  late HttpServer server;
  int _uploadTotal = 0, _uploaded = 0;

  static const streamId = '00112233-4455-6677-8899-aabbccddeeff';

  Future<void> start() async {
    server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    server.listen((request) async {
      final ws = await acceptWebSocket(request);
      if (ws == null) return;
      final connection = sockets.length;
      sockets.add(ws);
      final arriving = latency == Duration.zero
          ? ws
          : ws.asyncMap((raw) => Future.delayed(latency, () => raw));
      arriving.listen((raw) {
        if (ws.readyState != WebSocket.open) return;
        if (raw is! String) {
          binary.add((connection: connection, bytes: raw as List<int>));
          _chunk(connection, raw);
          return;
        }
        final frame = jsonDecode(raw) as Map<String, dynamic>;
        final type = frame['type'] as String, p = frame['payload'] as Map;
        frames.add((connection: connection, type: type, payload: p));
        if (type == 'machine_select') {
          send(connection, 'connected', {
            'machineId': 'shared',
            'readOnly': readOnly(connection),
          });
        } else if (type == 'terminal_open') {
          if (holdOpens) {
            held.add((connection: connection, payload: p));
          } else {
            _answer(connection, p);
          }
        } else if (type == 'terminal_chunked_upload_begin') {
          _uploadTotal = (p['totalBytes'] as num).toInt();
          _uploaded = 0;
          send(connection, 'terminal_chunked_upload_begin_result', {
            'streamId': p['streamId'],
            'accepted': true,
          });
        }
      });
    });
  }

  void _chunk(int connection, List<int> raw) {
    final frame = decodeTerminalLocal(Uint8List.fromList(raw));
    if (frame == null) return;
    final image = frame.kind == TerminalBinaryKind.imagePaste;
    if (!image && frame.kind != TerminalBinaryKind.pasteFile) return;
    _uploaded += frame.bytes.length;
    send(connection, 'terminal_chunked_upload_progress', {
      'streamId': frame.streamId,
      'bytesWritten': _uploaded,
      'totalBytes': _uploadTotal,
    });
    if (_uploaded < _uploadTotal) return;
    send(
      connection,
      image ? 'terminal_paste_image_result' : 'terminal_paste_file_result',
      {'streamId': frame.streamId},
    );
  }

  /// The binary frames the pane sent, decoded.
  List<TerminalBinaryFrame> get sent => [
    for (final frame in binary)
      decodeTerminalLocal(Uint8List.fromList(frame.bytes))!,
  ];

  /// Every frame of [type] the pane sent.
  List<Map> framesOf(String type) => [
    for (final frame in frames)
      if (frame.type == type) frame.payload,
  ];

  void _answer(int connection, Map open) {
    final watcher =
        readOnly(connection) || (heldBy != null && open['takeover'] != true);
    send(connection, 'terminal_ready', {
      'requestId': open['requestId'],
      'protocolVersion': 3,
      'streamId': streamId,
      'agentId': 'agent',
      'readOnly': watcher,
      if (watcher && heldBy != null) 'heldBy': heldBy,
    });
    sockets[connection].add(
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

  /// Answers the opens [holdOpens] kept, and every later one at once.
  void answerHeld() {
    holdOpens = false;
    for (final open in held) {
      _answer(open.connection, open.payload);
    }
    held.clear();
  }

  /// The link to the owner drops: the connection closes under the pane.
  Future<void> drop(int connection) =>
      sockets[connection].close(1001, 'Owner disconnected');

  void send(int connection, String type, Map<String, dynamic> payload) =>
      sockets[connection].add(jsonEncode({'type': type, 'payload': payload}));

  List<Map> opens(int connection) => [
    for (final frame in frames)
      if (frame.connection == connection && frame.type == 'terminal_open')
        frame.payload,
  ];

  Future<void> stop() async {
    for (final ws in sockets) {
      unawaited(ws.close());
    }
    await server.close(force: true);
  }
}

/// Counts the times the app is told the shares changed.
class _SharesApi extends ApiClient {
  _SharesApi() : super(config: AppConfig.dev, session: AuthSession());
  int told = 0;

  @override
  void sharesChanged() => told++;
}

void main() {
  setUpAll(() async {
    await loadRealFonts();
    HttpOverrides.global = null;
  });
  const streamId = '00112233-4455-6677-8899-aabbccddeeff';
  testWidgets(
    'read-only terminal receives output, keeps its lease alive and never sends input or resize',
    (tester) async {
      final sent = <Map<String, dynamic>>[], binary = <TerminalBinaryFrame>[];
      final session = TerminalSession(
        machineId: 'shared',
        agentId: 'agent',
        agentName: 'Demo',
        engineId: 'codex',
        readOnly: true,
        send: (type, payload) async {
          sent.add({'type': type, ...payload});
          return true;
        },
        sendBinary: (frame) async {
          binary.add(frame);
          return true;
        },
      );
      await session.open();
      await session.handleFrame('terminal_ready', {
        'requestId': sent.first['requestId'],
        'protocolVersion': 3,
        'streamId': streamId,
        'agentId': 'agent',
      });
      await session.handleBinary(
        TerminalBinaryFrame(
          kind: TerminalBinaryKind.keyframe,
          streamId: streamId,
          seq: 0,
          bytes: Uint8List.fromList(utf8.encode('Live shared output')),
          compressed: false,
          cols: 110,
          rows: 33,
        ),
      );
      expect(session.terminal.buffer.getText(), contains('Live shared output'));
      expect(session.acceptsInput, isFalse);
      session.terminal.textInput('forbidden');
      session.resize(12, 12);
      expect(await session.sendComposerText('forbidden'), isFalse);
      expect(await session.pasteText('forbidden'), isFalse);
      session.sendScrollCommand(true, 10);
      await tester.pump(const Duration(seconds: 15));
      expect(
        sent.where((frame) => frame['type'] == 'terminal_alive'),
        isNotEmpty,
      );
      expect(
        sent.where((frame) => frame['type'] == 'terminal_resize'),
        isEmpty,
      );
      expect(binary, isEmpty);
      session.dispose();
    },
  );

  for (final width in [1100.0, 620.0, 390.0]) {
    testWidgets(
      'shared pane live output, reconnect, revocation and renewal at width $width',
      (tester) async {
        tester.view.physicalSize = Size(width, 760);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.reset);
        final sockets = <WebSocket>[], requests = <Map<String, dynamic>>[];
        final closingSockets = <WebSocket>{};
        late HttpServer server;
        await tester.runAsync(() async {
          server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
          server.listen((request) async {
            final ws = await acceptWebSocket(request);
            if (ws == null) return;
            sockets.add(ws);
            ws.listen((raw) {
              if (closingSockets.contains(ws) ||
                  ws.readyState != WebSocket.open) {
                return;
              }
              if (raw is! String) {
                fail('An observer sent terminal bytes');
              }
              final frame = jsonDecode(raw) as Map<String, dynamic>;
              requests.add(frame);
              final p = frame['payload'] as Map;
              if (frame['type'] == 'machine_select') {
                ws.add(
                  jsonEncode({
                    'type': 'connected',
                    'payload': {'machineId': 'shared', 'readOnly': true},
                  }),
                );
              } else if (frame['type'] == 'terminal_open') {
                ws.add(
                  jsonEncode({
                    'type': 'terminal_ready',
                    'payload': {
                      'requestId': p['requestId'],
                      'protocolVersion': 3,
                      'streamId': streamId,
                      'agentId': 'agent',
                      'readOnly': true,
                    },
                  }),
                );
                ws.add(
                  encodeTerminalLocal(
                    TerminalBinaryFrame(
                      kind: TerminalBinaryKind.keyframe,
                      streamId: streamId,
                      seq: 0,
                      bytes: Uint8List.fromList(
                        utf8.encode('LIVE_OBSERVER_OUTPUT'),
                      ),
                      compressed: false,
                      cols: 110,
                      rows: 33,
                    ),
                  )!,
                );
              } else if (frame['type'] == 'observer_comments') {
                ws.add(
                  jsonEncode({
                    'type': 'observer_comments',
                    'payload': {
                      'requestId': p['requestId'],
                      'comments': [],
                      'canComment': true,
                    },
                  }),
                );
              } else if (frame['type'] == 'observer_viewer') {
                ws.add(
                  jsonEncode({
                    'type': 'observer_viewer',
                    'payload': {
                      'state': 'waiting',
                      'message': 'The viewer will appear when this harness produces an output.',
                    },
                  }),
                );
              }
            });
          });
        });
        final app = AppNotifier(
          config: AppConfig(
            apiBaseUrl: 'http://127.0.0.1:9',
            localCliBaseUrl: 'http://127.0.0.1:${server.port}',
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
          engine: 'codex',
          expiresAt: DateTime(2027),
        );
        final pane = TerminalPane(id: 1, machineId: 'shared', agentId: 'agent')
          ..sharedHarness = grant
          ..sharedOwnerName = 'D';
        var hasAccess = true, closePressed = false;
        Future<void> draw() => tester.pumpWidget(
          MaterialApp(
            theme: grid.buildAppTheme(brightness: Brightness.dark),
            home: Scaffold(
              body: SharedHarnessPanel(
                notifier: app,
                pane: pane,
                grant: grant,
                hasAccess: hasAccess,
                visible: true,
                onClose: () => closePressed = true,
              ),
            ),
          ),
        );
        Future<void> settleNetwork(bool Function() ready) async {
          for (var i = 0; i < 100; i++) {
            await tester.runAsync(
              () => Future<void>.delayed(const Duration(milliseconds: 20)),
            );
            await tester.pump();
            if (ready()) return;
          }
          fail('Observer UI did not reach expected state');
        }

        await draw();
        await settleNetwork(() => find.text('Live').evaluate().isNotEmpty);
        expect(requests.first['payload'], containsPair('shareId', 'grant'));
        expect(find.text('View only'), findsOneWidget);
        await tester.tap(find.widgetWithText(TextButton, 'Comments'));
        await settleNetwork(
          () => find.byKey(const Key('comment-input')).evaluate().isNotEmpty,
        );
        await tester.enterText(
          find.byKey(const Key('comment-input')),
          'Keep this draft',
        );
        await tester.tap(find.widgetWithText(TextButton, 'Watch'));
        await tester.pump();
        await tester.tap(find.widgetWithText(TextButton, 'Comments'));
        await tester.pump();
        expect(
          tester
              .widget<TextField>(find.byKey(const Key('comment-input')))
              .controller!
              .text,
          'Keep this draft',
        );
        await tester.tap(find.widgetWithText(TextButton, 'Watch'));
        await tester.pump();
        // Receiving the request on the server does not mean its reply has
        // reached the UI yet. Wait for the response we are about to inspect.
        await settleNetwork(
          () => requests.any((r) => r['type'] == 'observer_viewer'),
        );
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 30)),
        );
        await tester.pump();
        // A harness with no viewer yet gets the whole pane for its terminal:
        // no empty viewer column, no Terminal/Viewer switch.
        expect(
          find.textContaining('The viewer will appear', skipOffstage: false),
          findsNothing,
        );
        expect(find.text('Viewer'), findsNothing);
        expect(
          requests.map((r) => r['type']),
          isNot(contains('terminal_resize')),
        );
        expect(tester.takeException(), isNull);
        void viewer(Map<String, dynamic> payload) => sockets.last.add(
          jsonEncode({'type': 'observer_viewer', 'payload': payload}),
        );
        viewer({'state': 'loading'});
        await settleNetwork(
          () => find
              .text('Opening the viewer…', skipOffstage: false)
              .evaluate()
              .isNotEmpty,
        );
        viewer({'state': 'live', 'data': 'not-base64!'});
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 30)),
        );
        await tester.pump();
        expect(tester.takeException(), isNull);
        // The first frame that decodes brings the viewer to the front on a
        // narrow pane: nobody had to find the "Viewer" tab.
        viewer({'state': 'live', 'data': 'aW52YWxpZC1pbWFnZQ=='});
        await settleNetwork(
          () => find
              .text('Waiting for the next viewer frame.')
              .evaluate()
              .isNotEmpty,
        );
        viewer({
          'state': 'live',
          'data': 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lZkAAAAASUVORK5CYII=',
        });
        await settleNetwork(() => find.byType(Image).evaluate().isNotEmpty);
        if (width < 880) {
          // …and a person's own pick stands over any later frame.
          await tester.tap(find.text('Terminal'));
          await tester.pump();
          viewer({
            'state': 'live',
            'data': 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lZkAAAAASUVORK5CYII=',
          });
          await tester.runAsync(
            () => Future<void>.delayed(const Duration(milliseconds: 30)),
          );
          await tester.pump();
          expect(find.byType(Image), findsNothing);
        }
        await tester.runAsync(() async {
          closingSockets.add(sockets.last);
          await sockets.last.close(1001, 'Owner disconnected');
        });
        await settleNetwork(
          () => find.text('Reconnecting').evaluate().isNotEmpty,
        );
        await tester.pump(const Duration(seconds: 1));
        await settleNetwork(
          () => sockets.length == 2 && find.text('Live').evaluate().isNotEmpty,
        );
        await tester.runAsync(() async {
          closingSockets.add(sockets.last);
          // The share relay's code (#5366): the panel shows its own line.
          await sockets.last.close(4403, 'ACCESS_REMOVED');
        });
        await settleNetwork(
          () => find.text('Sharing ended').evaluate().isNotEmpty,
        );
        expect(find.text('Access removed'), findsOneWidget);
        await tester.pump(const Duration(seconds: 30));
        expect(sockets.length, 2);
        hasAccess = false;
        await draw();
        hasAccess = true;
        await draw();
        await settleNetwork(
          () => sockets.length == 3 && find.text('Live').evaluate().isNotEmpty,
        );
        hasAccess = false;
        await draw();
        expect(find.text('Sharing ended'), findsOneWidget);
        await tester.tap(find.byTooltip('Close shared harness'));
        expect(closePressed, isTrue);
        await tester.pumpWidget(const SizedBox());
        app.dispose();
        await tester.runAsync(() async {
          for (final ws in sockets) {
            closingSockets.add(ws);
            unawaited(ws.close());
          }
          await server.close(force: true);
        });
        await tester.pump(const Duration(seconds: 6));
      },
    );
  }
  testWidgets(
    'a restored pane without an invitation opens in the ended state',
    (tester) async {
      final app = AppNotifier(
        config: const AppConfig(
          apiBaseUrl: 'http://127.0.0.1:9',
          localCliBaseUrl: 'http://127.0.0.1:9',
        ),
        authSession: AuthSession(),
        configStore: null,
      );
      final grant = SharedHarness(
        id: 'expired',
        agentId: 'agent',
        name: 'Demo',
        expiresAt: DateTime(2000),
      );
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SharedHarnessPanel(
              notifier: app,
              pane: TerminalPane(id: 1, machineId: 'shared', agentId: 'agent'),
              grant: grant,
              hasAccess: false,
              visible: true,
              onClose: () {},
            ),
          ),
        ),
      );
      expect(find.text('Sharing ended'), findsOneWidget);
      await tester.pumpWidget(const SizedBox());
      app.dispose();
    },
  );

  testWidgets(
    'a harness the owner is not running says so instead of showing Live',
    (tester) async {
      tester.view.physicalSize = const Size(1100, 760);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final sockets = <WebSocket>[];
      late HttpServer server;
      await tester.runAsync(() async {
        server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
        server.listen((request) async {
          final ws = await acceptWebSocket(request);
          if (ws == null) return;
          sockets.add(ws);
          ws.listen((raw) {
            if (raw is! String || ws.readyState != WebSocket.open) return;
            final frame = jsonDecode(raw) as Map<String, dynamic>;
            final p = frame['payload'] as Map;
            if (frame['type'] == 'machine_select') {
              ws.add(
                jsonEncode({
                  'type': 'connected',
                  'payload': {'machineId': 'shared', 'readOnly': true},
                }),
              );
            } else if (frame['type'] == 'terminal_open') {
              ws.add(
                jsonEncode({
                  'type': 'terminal_error',
                  'payload': {
                    'requestId': p['requestId'],
                    'protocolVersion': 3,
                    'code': 'TERMINAL_RUNTIME_UNAVAILABLE',
                  },
                }),
              );
            }
          });
        });
      });
      final app = AppNotifier(
        config: AppConfig(
          apiBaseUrl: 'http://127.0.0.1:9',
          localCliBaseUrl: 'http://127.0.0.1:${server.port}',
        ),
        authSession: AuthSession(),
        configStore: null,
      )..allowLocalTcpFixtureForTest = true;
      final grant = SharedHarness(
        id: 'grant',
        agentId: 'agent',
        name: 'Stopped harness',
        engine: 'codex',
        expiresAt: DateTime(2027),
      );
      await tester.pumpWidget(
        MaterialApp(
          theme: grid.buildAppTheme(brightness: Brightness.dark),
          home: Scaffold(
            body: SharedHarnessPanel(
              notifier: app,
              pane: TerminalPane(id: 1, machineId: 'shared', agentId: 'agent'),
              grant: grant,
              hasAccess: true,
              visible: true,
              onClose: () {},
            ),
          ),
        ),
      );
      for (var i = 0; i < 100; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 20)),
        );
        await tester.pump();
        if (find.text('Not running').evaluate().isNotEmpty) break;
      }
      expect(find.text('Not running'), findsOneWidget);
      expect(find.text('Live'), findsNothing);
      expect(find.textContaining('isn’t running right now'), findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox());
      app.dispose();
      await tester.runAsync(() async {
        for (final ws in sockets) {
          unawaited(ws.close());
        }
        await server.close(force: true);
      });
      await tester.pump(const Duration(seconds: 6));
    },
  );

  group('a write share', () {
    late _GuestDaemon daemon;
    late AppNotifier app;
    late SharedHarness grant;
    late TerminalPane pane;

    SharedHarness grantOf(String permission) => SharedHarness(
      id: 'grant',
      agentId: 'agent',
      name: 'Climate dashboard',
      engine: 'codex',
      expiresAt: DateTime(2027),
      permission: permission,
    );

    Future<void> startDaemon(
      WidgetTester tester,
      bool Function(int connection) readOnly,
    ) async {
      tester.view.physicalSize = const Size(1100, 760);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      daemon = _GuestDaemon(readOnly: readOnly);
      await tester.runAsync(daemon.start);
      app = AppNotifier(
        config: AppConfig(
          apiBaseUrl: 'http://127.0.0.1:9',
          localCliBaseUrl: 'http://127.0.0.1:${daemon.server.port}',
        ),
        authSession: AuthSession(),
        configStore: null,
      );
      // The loopback daemon fixture, as the pane alone and in the grid dial
      // it; Windows otherwise dials only its pipe.
      app.allowLocalTcpFixtureForTest = true;
      pane = TerminalPane(id: 1, machineId: 'shared', agentId: 'agent');
    }

    Future<void> draw(WidgetTester tester) => tester.pumpWidget(
      MaterialApp(
        theme: grid.buildAppTheme(brightness: Brightness.dark),
        home: Scaffold(
          body: SharedHarnessPanel(
            notifier: app,
            pane: pane..sharedHarness = grant,
            grant: grant,
            hasAccess: true,
            visible: true,
            onClose: () {},
            // The grid's own drop, as it wraps a shared pane.
            fileDrop: (session, onScreen, child) => PaneFileDrop(
              notifier: app,
              pane: pane,
              visible: onScreen,
              session: session,
              child: child,
            ),
          ),
        ),
      ),
    );

    Future<void> settle(WidgetTester tester, bool Function() ready) async {
      for (var i = 0; i < 150; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 20)),
        );
        await tester.pump();
        if (ready()) return;
      }
      fail('The shared pane did not reach the expected state');
    }

    /// The pane is live on [connection]: its open was answered and drawn.
    Future<void> liveOn(WidgetTester tester, int connection) => settle(
      tester,
      () =>
          daemon.sockets.length > connection &&
          daemon.opens(connection).isNotEmpty &&
          find.text('Live').evaluate().isNotEmpty,
    );

    TerminalPanel panel(WidgetTester tester) =>
        tester.widget<TerminalPanel>(find.byType(TerminalPanel));

    /// The pane types on [connection], and has drawn it: Live comes with the
    /// link, before the daemon's answer to the open, and a drop goes only to
    /// a pane drawn taking input.
    Future<void> typingOn(WidgetTester tester, int connection) async {
      await liveOn(tester, connection);
      await settle(tester, () => panel(tester).session.acceptsInput);
      await tester.pump();
    }

    Future<void> finish(WidgetTester tester) async {
      // A tap into a live terminal arms xterm's double-tap recognizer.
      await tester.pump(const Duration(milliseconds: 400));
      await tester.pumpWidget(const SizedBox());
      app.dispose();
      await tester.runAsync(daemon.stop);
      await tester.pump(const Duration(seconds: 6));
    }

    testWidgets('drives a write share like an owner\'s pane', (tester) async {
      await startDaemon(tester, (_) => false);
      grant = grantOf('write');
      await draw(tester);
      await liveOn(tester, 0);

      // It never takes the owner's terminal by itself: a polite open.
      expect(daemon.opens(0).single, containsPair('takeover', false));
      expect(panel(tester).sharedGuest, isTrue);
      expect(panel(tester).readOnly, isFalse);
      expect(panel(tester).session.acceptsInput, isTrue);
      expect(find.text('View only'), findsNothing);

      await tester.tapAt(tester.getCenter(find.byType(TerminalPanel)));
      await tester.pump();
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await settle(tester, () => daemon.binary.isNotEmpty);
      final key = decodeTerminalLocal(
        Uint8List.fromList(daemon.binary.first.bytes),
      )!;
      expect(key.kind, TerminalBinaryKind.input);
      expect(key.streamId, _GuestDaemon.streamId);
      expect(utf8.decode(key.bytes), '\r');
      expect(daemon.opens(0), hasLength(1), reason: 'a click takes nothing');
      expect(daemon.sockets, hasLength(1));
      await finish(tester);
    });

    testWidgets('stays read only behind an older guest daemon', (tester) async {
      await startDaemon(tester, (_) => true);
      grant = grantOf('write');
      await draw(tester);
      await liveOn(tester, 1);
      expect(daemon.opens(1).single.containsKey('takeover'), isFalse);
      expect(panel(tester).readOnly, isTrue);
      expect(panel(tester).sharedGuest, isFalse);
      // Once: the read pane does not ask again. Asking again closes this
      // connection first, so its heartbeat arriving says it is still the one.
      await tester.pump(const Duration(seconds: 5));
      await settle(
        tester,
        () => daemon.frames.any(
          (f) => f.connection == 1 && f.type == 'terminal_alive',
        ),
      );
      expect(daemon.sockets, hasLength(2));
      await finish(tester);
    });

    testWidgets('turns read only when write is removed', (tester) async {
      await startDaemon(tester, (connection) => connection > 0);
      grant = grantOf('write');
      await draw(tester);
      await liveOn(tester, 0);
      daemon.send(0, 'terminal_closed', {
        'streamId': _GuestDaemon.streamId,
        'code': 'WRITE_REMOVED',
        'reason': 'Write removed',
      });
      await liveOn(tester, 1);
      expect(daemon.opens(1).single.containsKey('takeover'), isFalse);
      expect(panel(tester).readOnly, isTrue);
      expect(panel(tester).sharedGuest, isFalse);
      expect(find.text('View only'), findsOneWidget);
      await finish(tester);
    });

    testWidgets('restarts when the permission changes', (tester) async {
      await startDaemon(tester, (connection) => connection == 0);
      grant = grantOf('read');
      await draw(tester);
      await liveOn(tester, 0);
      expect(daemon.opens(0).single.containsKey('takeover'), isFalse);
      expect(panel(tester).readOnly, isTrue);

      grant = grantOf('write');
      await draw(tester);
      await liveOn(tester, 1);
      expect(daemon.opens(1).single, containsPair('takeover', false));
      expect(panel(tester).readOnly, isFalse);
      expect(panel(tester).sharedGuest, isTrue);
      await finish(tester);
    });

    // The guest's daemon read the share again on the owner's word and it is
    // Can control now (#5035): the shares are read at once, not when the
    // daemon passes the account's notice on, which it spreads over 10 s.
    testWidgets('reads the shares at once when its daemon says the owner '
        'made it Can control', (tester) async {
      await startDaemon(tester, (_) => true);
      final api = _SharesApi();
      app.api = api;
      grant = grantOf('read');
      await draw(tester);
      await liveOn(tester, 0);
      daemon.send(0, 'observer_share_changed', {});
      await settle(tester, () => api.told == 1);
      // The grant still says read: the pane waits for the shares' answer.
      expect(daemon.sockets, hasLength(1));
      expect(panel(tester).readOnly, isTrue);
      await finish(tester);
    });

    // Switched to read and back before the shares were read again: the grant
    // here still says write, and only the daemon's word reopens the pane.
    testWidgets('reopens as write when its daemon says so, after write was '
        'removed', (tester) async {
      await startDaemon(tester, (connection) => connection == 1);
      grant = grantOf('write');
      await draw(tester);
      await liveOn(tester, 0);
      daemon.send(0, 'terminal_closed', {
        'streamId': _GuestDaemon.streamId,
        'code': 'WRITE_REMOVED',
      });
      await liveOn(tester, 1);
      expect(panel(tester).readOnly, isTrue);
      daemon.send(1, 'observer_share_changed', {});
      await liveOn(tester, 2);
      expect(daemon.opens(2).single, containsPair('takeover', false));
      expect(panel(tester).readOnly, isFalse);
      expect(panel(tester).sharedGuest, isTrue);
      await finish(tester);
    });

    final takeControl = find.widgetWithText(FilledButton, 'Take control');

    /// The link drops, and the pane says so.
    Future<void> dropLink(WidgetTester tester) async {
      await tester.runAsync(() => daemon.drop(daemon.sockets.length - 1));
      await settle(
        tester,
        () => find.text('Reconnecting').evaluate().isNotEmpty,
      );
    }

    // Take control asks once. Whatever became of that open, the pane's own
    // reopens after it never take the owner's terminal (#5035).
    testWidgets('a Take control answered as a watcher is spent', (
      tester,
    ) async {
      await startDaemon(tester, (_) => false);
      grant = grantOf('write');
      await draw(tester);
      await liveOn(tester, 0);

      // The owner's Mac takes the terminal, and the person here presses Take
      // control while the pane's open to watch it is still out.
      daemon
        ..holdOpens = true
        ..heldBy = {'kind': 'desktop', 'name': 'MacBook Pro'};
      daemon.send(0, 'terminal_closed', {
        'streamId': _GuestDaemon.streamId,
        'code': 'TERMINAL_TAKEN_OVER',
        'takenBy': daemon.heldBy,
      });
      await settle(tester, () => daemon.held.isNotEmpty);
      await tester.tap(takeControl);
      await tester.pump();
      daemon.answerHeld();
      await settle(tester, () => panel(tester).session.watching);
      expect(daemon.opens(0), hasLength(2));

      await dropLink(tester);
      // The reconnect's backoff.
      await tester.pump(const Duration(seconds: 1));
      await liveOn(tester, 1);
      expect(daemon.opens(1).single, containsPair('takeover', false));
      await finish(tester);
    });

    testWidgets('a Take control the link lost is spent', (tester) async {
      await startDaemon(tester, (_) => false);
      daemon.heldBy = {'kind': 'desktop', 'name': 'MacBook Pro'};
      grant = grantOf('write');
      await draw(tester);
      await liveOn(tester, 0);
      await settle(tester, () => takeControl.evaluate().isNotEmpty);

      // Take control's open is still out when the link drops.
      daemon.holdOpens = true;
      await tester.tap(takeControl);
      await settle(tester, () => daemon.held.isNotEmpty);
      expect(daemon.opens(0).last, containsPair('takeover', true));
      await dropLink(tester);
      // The stream ended with the link, and nobody watches a stream that is
      // gone: the pane reconnects, with no band naming a holder (#5348).
      expect(takeControl, findsNothing);

      // The reconnect's backoff.
      await tester.pump(const Duration(seconds: 1));
      await liveOn(tester, 1);
      expect(daemon.opens(1).single, containsPair('takeover', false));
      await finish(tester);
    });

    testWidgets('keeps watching after a takeover', (tester) async {
      await startDaemon(tester, (_) => false);
      // A link as slow as the Windows runner's.
      daemon.latency = const Duration(milliseconds: 30);
      grant = grantOf('write');
      await draw(tester);
      await liveOn(tester, 0);

      daemon.heldBy = {'kind': 'desktop', 'name': 'MacBook Pro'};
      daemon.send(0, 'terminal_closed', {
        'streamId': _GuestDaemon.streamId,
        'code': 'TERMINAL_TAKEN_OVER',
        'takenBy': daemon.heldBy,
      });
      // The band is up from the takeover itself, before the watcher's open
      // reaches the daemon: the pane is waited for until it watches.
      await settle(tester, () => panel(tester).session.watching);
      expect(
        find.text('MacBook Pro took control of this terminal'),
        findsOneWidget,
      );
      expect(daemon.opens(0), hasLength(2));
      expect(daemon.opens(0).last, containsPair('takeover', false));
      expect(find.text('Live'), findsOneWidget);

      // Take control takes this pane's stream back, and only it.
      await tester.tap(find.widgetWithText(FilledButton, 'Take control'));
      await settle(tester, () => daemon.opens(0).length == 3);
      expect(daemon.opens(0).last, containsPair('takeover', true));
      expect(daemon.sockets, hasLength(1));
      await finish(tester);
    });

    /// What the person's clipboard holds: text, else a picture, else nothing.
    String? clipboardText;
    Uint8List? clipboardImage;
    void clipboard(WidgetTester tester) {
      clipboardText = null;
      clipboardImage = null;
      final messenger = tester.binding.defaultBinaryMessenger;
      const images = MethodChannel('harness/clipboard_image');
      messenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
        if (call.method == 'Clipboard.getData') {
          return clipboardText == null ? null : {'text': clipboardText};
        }
        return null;
      });
      messenger.setMockMethodCallHandler(images, (call) async {
        if (call.method != 'readImagePng') return null;
        if (call.arguments == true && clipboardText != null) {
          return clipboardText;
        }
        return clipboardImage;
      });
      addTearDown(() {
        messenger.setMockMethodCallHandler(SystemChannels.platform, null);
        messenger.setMockMethodCallHandler(images, null);
      });
    }

    /// ⌘V into the pane's terminal, as a person presses it.
    Future<void> paste(WidgetTester tester) async {
      await key(tester, LogicalKeyboardKey.keyV, cmd: true);
      await tester.pump(const Duration(milliseconds: 20));
    }

    /// Files dropped from Finder on every drop target the pane offers.
    void dropOnPane(WidgetTester tester, List<DropItem> files) {
      for (final target in tester.widgetList<DropTarget>(
        find.byType(DropTarget),
      )) {
        if (!target.enable) continue;
        target.onDragDone!(
          DropDoneDetails(
            files: files,
            localPosition: const Offset(20, 20),
            globalPosition: const Offset(20, 20),
          ),
        );
      }
    }

    /// Lets frames the pane might still send reach the daemon.
    Future<void> quiet(WidgetTester tester) async {
      for (var i = 0; i < 10; i++) {
        await tester.runAsync(
          () => Future<void>.delayed(const Duration(milliseconds: 20)),
        );
        await tester.pump();
      }
    }

    // Can control is input on the terminal, and on it the guest is the
    // owner: no guest-only limit (#5035).
    testWidgets('a write guest pastes 100 KiB as one paste', (tester) async {
      await startDaemon(tester, (_) => false);
      clipboard(tester);
      grant = grantOf('write');
      await draw(tester);
      await liveOn(tester, 0);
      await tester.tapAt(tester.getCenter(find.byType(TerminalPanel)));
      await tester.pump();

      clipboardText = '0123456789abcdef' * (100 * 1024 ~/ 16);
      await paste(tester);
      await settle(tester, () => daemon.binary.isNotEmpty);
      await quiet(tester);
      final pasted = daemon.sent.single;
      expect(pasted.kind, TerminalBinaryKind.paste);
      expect(pasted.streamId, _GuestDaemon.streamId);
      expect(utf8.decode(pasted.bytes), clipboardText);
      expect(find.byType(SnackBar), findsNothing);
      await finish(tester);
    }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

    // The owner's remote upload, never a bare Ctrl-V: that has the owner's
    // agent read the owner's clipboard.
    testWidgets('a write guest pastes an image through the owner\'s upload', (
      tester,
    ) async {
      await startDaemon(tester, (_) => false);
      clipboard(tester);
      grant = grantOf('write');
      await draw(tester);
      await liveOn(tester, 0);
      await tester.tapAt(tester.getCenter(find.byType(TerminalPanel)));
      await tester.pump();

      await paste(tester);
      await quiet(tester);
      expect(daemon.binary, isEmpty, reason: 'nothing to paste, no Ctrl-V');

      clipboardImage = _png;
      await paste(tester);
      await settle(
        tester,
        () =>
            daemon.binary.isNotEmpty &&
            panel(tester).session.uploadProgress == null,
      );
      final begin = daemon.framesOf('terminal_chunked_upload_begin').single;
      expect(begin, containsPair('uploadKind', 'image'));
      expect(begin, containsPair('totalBytes', _png.length));
      final chunk = daemon.sent.single;
      expect(chunk.kind, TerminalBinaryKind.imagePaste);
      expect(chunk.bytes, _png);
      await finish(tester);
    }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

    // Over the 8 MB an image goes up in, a guest's clipboard picture is
    // said to be too large, as a dropped one is: not nothing at all.
    testWidgets('a write guest is told a clipboard image is too large', (
      tester,
    ) async {
      await startDaemon(tester, (_) => false);
      clipboard(tester);
      grant = grantOf('write');
      await draw(tester);
      await liveOn(tester, 0);
      await tester.tapAt(tester.getCenter(find.byType(TerminalPanel)));
      await tester.pump();

      clipboardImage = Uint8List(8 * 1024 * 1024 + 1);
      await paste(tester);
      await quiet(tester);
      expect(find.text('The image is larger than 8 MB'), findsOneWidget);
      expect(daemon.binary, isEmpty);
      expect(daemon.framesOf('terminal_chunked_upload_begin'), isEmpty);
      await finish(tester);
    }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

    testWidgets('a write guest drops a file and an image on the pane', (
      tester,
    ) async {
      await startDaemon(tester, (_) => false);
      // A link as slow as the Windows runner's.
      daemon.latency = const Duration(milliseconds: 30);
      grant = grantOf('write');
      await draw(tester);
      await typingOn(tester, 0);
      app.activeSwarm.panes.add(pane);

      final notes = Uint8List.fromList(utf8.encode('the owner reads this'));
      final plan = Uint8List.fromList(utf8.encode('the owner reads this too'));
      // A Mac's path and a Windows one, on whichever computer runs this: the
      // owner is sent each file's name, never where it was on the guest's.
      dropOnPane(tester, [
        DropItemFile.fromData(notes, path: '/Users/dana/notes.txt'),
        DropItemFile.fromData(_png, path: '/Users/dana/shot.png'),
        DropItemFile.fromData(plan, path: r'C:\Users\dana\plan.md'),
      ]);
      await settle(
        tester,
        () =>
            daemon.binary.length == 5 &&
            panel(tester).session.uploadProgress == null,
      );
      // The image first, then each other file, as on the owner's panes.
      final begins = daemon.framesOf('terminal_chunked_upload_begin');
      expect(begins, hasLength(3));
      expect(begins.first, containsPair('uploadKind', 'image'));
      expect(begins[1], containsPair('uploadKind', 'file'));
      expect(begins[1], containsPair('filename', 'notes.txt'));
      expect(begins.last, containsPair('uploadKind', 'file'));
      expect(begins.last, containsPair('filename', 'plan.md'));
      expect(daemon.sent.first.kind, TerminalBinaryKind.imagePaste);
      expect(daemon.sent.first.bytes, _png);
      expect(daemon.sent[1].kind, TerminalBinaryKind.pasteFile);
      expect(daemon.sent[1].bytes, notes);
      // Each file's path is followed by a space, so what comes after stands apart from it (#6217).
      expect(daemon.sent[2].kind, TerminalBinaryKind.paste);
      expect(utf8.decode(daemon.sent[2].bytes), ' ');
      expect(daemon.sent[3].kind, TerminalBinaryKind.pasteFile);
      expect(daemon.sent[3].bytes, plan);
      expect(daemon.sent.last.kind, TerminalBinaryKind.paste);
      expect(utf8.decode(daemon.sent.last.bytes), ' ');
      await finish(tester);
    });

    // Can view stays exactly as today (leader comment 7565121068): nothing a
    // person does there sends input, whoever holds the terminal.
    testWidgets('a Can view pane stays as today', (tester) async {
      await startDaemon(tester, (_) => true);
      clipboard(tester);
      daemon.heldBy = {'kind': 'desktop', 'name': 'MacBook Pro'};
      grant = grantOf('read');
      await draw(tester);
      await liveOn(tester, 0);
      app.activeSwarm.panes.add(pane);
      expect(find.text('View only'), findsOneWidget);
      expect(find.textContaining('took control'), findsNothing);
      expect(find.text('Take control'), findsNothing);

      await tester.tapAt(tester.getCenter(find.byType(TerminalPanel)));
      await tester.pump();
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.sendKeyEvent(LogicalKeyboardKey.keyA);
      clipboardText = 'a paste';
      await paste(tester);
      clipboardText = null;
      clipboardImage = _png;
      await paste(tester);
      dropOnPane(tester, [
        DropItemFile.fromData(_png, path: '/Users/dana/shot.png'),
        DropItemFile.fromData(
          Uint8List.fromList(utf8.encode('notes')),
          path: '/Users/dana/notes.txt',
        ),
      ]);
      await quiet(tester);

      expect(daemon.binary, isEmpty);
      expect(daemon.framesOf('terminal_chunked_upload_begin'), isEmpty);
      expect(daemon.framesOf('terminal_resize'), isEmpty);
      expect(daemon.opens(0), hasLength(1));
      expect(daemon.opens(0).single.containsKey('takeover'), isFalse);
      expect(daemon.sockets, hasLength(1));
      expect(find.text('Take control'), findsNothing);
      await finish(tester);
    }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

    /// The pane as the workspace draws it: the shared machine's tile in the
    /// grid, whose drop is the grid's own.
    Future<void> drawInGrid(WidgetTester tester) async {
      final machine = Machine(
        machineId: 'shared',
        authMode: MachineAuthMode.remote,
        isShared: true,
        ownerName: 'Alice',
        sharedHarnesses: [grant],
        status: 'running',
      );
      app.machines = [machine];
      app.machineStates['shared'] = MachineState(machine)..nodeOnline = true;
      app.activeSwarm.panes.add(pane..sharedHarness = grant);
      await tester.pumpWidget(
        MaterialApp(
          theme: grid.buildAppTheme(brightness: Brightness.dark),
          home: Scaffold(
            body: ListenableBuilder(
              listenable: app,
              builder: (_, _) => PaneGrid(notifier: app, swarmMode: true),
            ),
          ),
        ),
      );
    }

    testWidgets('a write guest\'s pane in the grid takes a person\'s drop', (
      tester,
    ) async {
      await startDaemon(tester, (_) => false);
      // A link as slow as the Windows runner's.
      daemon.latency = const Duration(milliseconds: 30);
      grant = grantOf('write');
      await drawInGrid(tester);
      await typingOn(tester, 0);

      dropOnPane(tester, [
        DropItemFile.fromData(_png, path: '/Users/dana/shot.png'),
      ]);
      await settle(
        tester,
        () =>
            daemon.binary.isNotEmpty &&
            panel(tester).session.uploadProgress == null,
      );
      final begin = daemon.framesOf('terminal_chunked_upload_begin').single;
      expect(begin, containsPair('uploadKind', 'image'));
      expect(daemon.sent.single.kind, TerminalBinaryKind.imagePaste);
      expect(daemon.sent.single.bytes, _png);
      await finish(tester);
    });

    testWidgets('a read guest\'s pane in the grid takes no drop', (
      tester,
    ) async {
      await startDaemon(tester, (_) => true);
      grant = grantOf('read');
      await drawInGrid(tester);
      await liveOn(tester, 0);

      final targets = tester.widgetList<DropTarget>(find.byType(DropTarget));
      expect(targets.where((target) => target.enable), isEmpty);
      // Even a drop the platform delivered anyway goes nowhere.
      for (final target in targets) {
        target.onDragDone!(
          DropDoneDetails(
            files: [DropItemFile.fromData(_png, path: '/Users/dana/shot.png')],
            localPosition: const Offset(20, 20),
            globalPosition: const Offset(20, 20),
          ),
        );
      }
      await quiet(tester);
      expect(daemon.binary, isEmpty);
      expect(daemon.framesOf('terminal_chunked_upload_begin'), isEmpty);
      await finish(tester);
    });

    /// A file on this computer's disk, as Finder drops it.
    String fileOnDisk(String name, List<int> bytes) {
      final folder = Directory.systemTemp.createTempSync('shared-drop');
      addTearDown(() => folder.deleteSync(recursive: true));
      return (File('${folder.path}/$name')..writeAsBytesSync(bytes)).path;
    }

    /// What the platform tells the drop package of a drag from Finder.
    Future<void> dragEvent(WidgetTester tester, String method, Object args) =>
        tester.binding.defaultBinaryMessenger.handlePlatformMessage(
          'desktop_drop',
          const StandardMethodCodec().encodeMethodCall(
            MethodCall(method, args),
          ),
          (_) {},
        );

    /// A drag from Finder comes in over [at].
    Future<void> dragOver(WidgetTester tester, Offset at) async {
      await dragEvent(tester, 'entered', <double>[at.dx, at.dy]);
      await dragEvent(tester, 'updated', <double>[at.dx, at.dy]);
    }

    /// [paths] dragged in from Finder and let go at [at], as the platform
    /// sends them: the drop package hands them to every enabled target whose
    /// box holds that point, drawn or not.
    Future<void> dropAt(
      WidgetTester tester,
      Offset at,
      List<String> paths,
    ) async {
      await dragOver(tester, at);
      await dragEvent(tester, 'performOperation', paths);
    }

    // Narrower than Comments beside the output, Comments take its place and
    // the output is kept offstage: a file let go over them is not one dropped
    // on the owner's terminal (#5035).
    testWidgets('a file dropped over a narrow pane\'s Comments stays here', (
      tester,
    ) async {
      await startDaemon(tester, (_) => false);
      tester.view.physicalSize = const Size(900, 760);
      grant = grantOf('write');
      await drawInGrid(tester);
      await liveOn(tester, 0);
      final notes = fileOnDisk('notes.txt', utf8.encode('the owner reads it'));

      await tester.tap(find.widgetWithText(TextButton, 'Comments'));
      await tester.pump();
      final over = tester.getCenter(find.byType(HarnessComments));
      await dropAt(tester, over, [notes]);
      await quiet(tester);
      expect(daemon.framesOf('terminal_chunked_upload_begin'), isEmpty);
      expect(daemon.binary, isEmpty);

      // Back on the output, the same drop goes up.
      await tester.tap(find.widgetWithText(TextButton, 'Watch'));
      await tester.pump();
      await dropAt(tester, over, [notes]);
      await settle(
        tester,
        () =>
            daemon.binary.isNotEmpty &&
            panel(tester).session.uploadProgress == null,
      );
      final begin = daemon.framesOf('terminal_chunked_upload_begin').single;
      expect(begin, containsPair('filename', 'notes.txt'));
      await finish(tester);
    });

    // The drop follows the terminal it delivers to, not the frame the grid
    // last drew: a first open answered after the pane was drawn Live, the
    // owner taking the terminal and Take control each change whether the
    // guest types here, and none of them redraws the grid (#5035).
    testWidgets('a write guest\'s drop follows whether it types', (
      tester,
    ) async {
      /// Settles once [ready], and the frame after: a pane redraws for its
      /// terminal on the next frame, before any drop can come.
      Future<void> drawn(bool Function() ready) async {
        await settle(tester, ready);
        await tester.pump();
      }

      await startDaemon(tester, (_) => false);
      daemon.holdOpens = true;
      grant = grantOf('write');
      await drawInGrid(tester);
      await liveOn(tester, 0);
      daemon.answerHeld();
      await drawn(() => panel(tester).session.acceptsInput);
      final shot = fileOnDisk('shot.png', _png);
      final at = tester.getCenter(find.byType(TerminalPanel));
      bool uploaded(int count) =>
          daemon.framesOf('terminal_chunked_upload_begin').length == count &&
          panel(tester).session.uploadProgress == null;

      await dropAt(tester, at, [shot]);
      await settle(tester, () => uploaded(1));
      expect(daemon.sent.single.kind, TerminalBinaryKind.imagePaste);

      // The owner's Mac takes it while a file is dragged over the pane: the
      // pane stops offering the drop, and the file let go goes nowhere.
      await dragOver(tester, at);
      await tester.pump();
      expect(find.text('Drop to attach'), findsOneWidget);
      daemon.heldBy = {'kind': 'desktop', 'name': 'MacBook Pro'};
      daemon.send(0, 'terminal_closed', {
        'streamId': _GuestDaemon.streamId,
        'code': 'TERMINAL_TAKEN_OVER',
        'takenBy': daemon.heldBy,
      });
      await drawn(() => panel(tester).session.watching);
      expect(find.text('Drop to attach'), findsNothing);
      await dragEvent(tester, 'performOperation', [shot]);
      await quiet(tester);
      expect(daemon.framesOf('terminal_chunked_upload_begin'), hasLength(1));

      // Take control: the guest types here again, and drops here again.
      await tester.tap(takeControl);
      await drawn(() => panel(tester).session.acceptsInput);
      await dropAt(tester, at, [shot]);
      await settle(tester, () => uploaded(2));
      await finish(tester);
    });

    // A paste over the frame the guest's daemon relays (512 KiB) is refused
    // with `terminal_transport_error`, and the stream is lost over a link
    // still up. The guest is told as the owner is; the owner's panes come back
    // through the app's reattach, and a shared pane comes back by itself,
    // politely: it takes nothing (#5035).
    testWidgets('a write guest is told a paste its daemon refuses was not '
        'sent, and the pane comes back', (tester) async {
      await startDaemon(tester, (_) => false);
      clipboard(tester);
      grant = grantOf('write');
      await draw(tester);
      await liveOn(tester, 0);
      await tester.tapAt(tester.getCenter(find.byType(TerminalPanel)));
      await tester.pump();

      clipboardText = '0123456789abcdef' * (600 * 1024 ~/ 16);
      await paste(tester);
      await settle(tester, () => daemon.binary.isNotEmpty);
      expect(find.text('The paste is too long to send.'), findsNothing);
      daemon.send(0, 'terminal_transport_error', {
        'code': 'TERMINAL_BINARY_REJECTED',
      });
      await settle(
        tester,
        () => daemon.opens(0).length == 2 && panel(tester).session.acceptsInput,
      );
      expect(find.text('The paste is too long to send.'), findsOneWidget);
      expect(daemon.opens(0).last, containsPair('takeover', false));
      expect(daemon.sockets, hasLength(1), reason: 'over the same link');

      // It types again.
      daemon.binary.clear();
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await settle(tester, () => daemon.binary.isNotEmpty);
      expect(daemon.sent.single.kind, TerminalBinaryKind.input);
      expect(utf8.decode(daemon.sent.single.bytes), '\r');
      await finish(tester);
    }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

    // The window's corner makes way for a band's press on screen
    // (`AgentAlertBanners`): one behind Comments or behind the viewer is not
    // (#5035).
    testWidgets('a band behind Comments or the viewer is not on screen', (
      tester,
    ) async {
      await startDaemon(tester, (_) => false);
      // Narrow: Comments and the viewer each take the terminal's place.
      tester.view.physicalSize = const Size(620, 760);
      daemon.heldBy = {'kind': 'desktop', 'name': 'MacBook Pro'};
      grant = grantOf('write');
      await draw(tester);
      await liveOn(tester, 0);
      await settle(tester, () => panel(tester).session.watching);
      Future<int> bands() async {
        await tester.pump();
        return TerminalPanel.bandsOnScreen.value;
      }

      expect(await bands(), 1, reason: 'Take control, on screen');
      await tester.tap(find.widgetWithText(TextButton, 'Comments'));
      expect(await bands(), 0);
      await tester.tap(find.widgetWithText(TextButton, 'Watch'));
      expect(await bands(), 1);

      daemon.send(0, 'observer_viewer', {
        'state': 'live',
        'data': base64Encode(_png),
      });
      await settle(tester, () => find.byType(Image).evaluate().isNotEmpty);
      expect(await bands(), 0, reason: 'the viewer in front');
      await tester.tap(find.text('Terminal'));
      expect(await bands(), 1);
      await finish(tester);
    });

    // A close reason came from the owner's daemon or the backend: the pane
    // shows its own line per code, never the words (#5366).
    final outside =
        ('OUTSIDE-WORDS-5366 <img src=x onerror=alert(1)> "q"\n    at handler (/srv/api/handler.js:42:13)\n' *
                30)
            .substring(0, 2000);
    for (final reason in [outside.substring(0, 120), 'Access removed']) {
      testWidgets(
        'a share closed with words shows Sharing ended, never the words '
        '(${reason.substring(0, 14)}) (#5366)',
        (tester) async {
          await startDaemon(tester, (_) => true);
          grant = grantOf('read');
          await draw(tester);
          await liveOn(tester, 0);
          await tester.runAsync(() => daemon.sockets[0].close(4403, reason));
          await settle(
            tester,
            () => find.text('Sharing ended').evaluate().isNotEmpty,
          );
          expect(find.text('Sharing ended'), findsOneWidget);
          expect(find.textContaining('OUTSIDE-WORDS-5366'), findsNothing);
          expect(find.text('Access removed'), findsNothing);
          expect(
            panel(tester).session.terminal.buffer.getText(),
            isNot(contains('OUTSIDE-WORDS-5366')),
          );
          await finish(tester);
        },
      );
    }
  });
}
