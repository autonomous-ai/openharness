import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/logging/app_log.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/widgets/terminal_composer.dart';
import 'package:harness/ws/ws_conn.dart';

import 'swarm_screen_test.dart' show mount;
import 'swarm_state_test.dart' show createApp;

/// #6196: what a person types while another computer's link is down for a moment. Nothing typed then is kept or sent
/// later (a question may have opened meanwhile, and a held Enter would answer it); the pane says Not sent, once, and a
/// composer message that could not go stays in the composer, marked Not sent.
class _Connection extends WsConn {
  _Connection()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );
  final sent = <({String type, Map<String, dynamic> payload})>[];
  final input = <Uint8List>[];
  bool up = true;
  @override
  Future<bool> sendTerminalFrame(
    String type,
    Map<String, dynamic> payload,
  ) async {
    if (!up) return false;
    sent.add((type: type, payload: Map.of(payload)));
    return true;
  }

  @override
  Future<bool> sendTerminalBinary(Uint8List bytes) async {
    if (!up) return false;
    input.add(bytes);
    return true;
  }

  @override
  Future<void> forceReconnect() async {}
  Map<String, dynamic> get latestOpen =>
      sent.lastWhere((f) => f.type == 'terminal_open').payload;
}

const _first = '00000000-0000-0000-0000-000000000001';
const _next = '00000000-0000-0000-0000-000000000002';

Future<void> _ready(AppNotifier app, _Connection connection, String stream) =>
    app.handleMachineEventForTest('m', {
      'type': 'terminal_ready',
      'payload': {
        'requestId': connection.latestOpen['requestId'],
        'agentId': 'a0',
        'streamId': stream,
        'protocolVersion': 3,
      },
    });

Future<void> _screen(
  AppNotifier app,
  _Connection connection,
  String stream, {
  String text = '\$ ',
}) => app.handleTerminalBinaryForTest(
  'm',
  encodeTerminalLocal(
    TerminalBinaryFrame(
      kind: TerminalBinaryKind.keyframe,
      streamId: stream,
      seq: 0,
      compressed: false,
      cols: connection.latestOpen['cols'] as int,
      rows: connection.latestOpen['rows'] as int,
      bytes: utf8.encode(text),
    ),
  )!,
);

/// A remote machine's agent in a tile, its terminal up.
Future<(AppNotifier, _Connection, TerminalSession)> _tile(
  WidgetTester tester,
) async {
  final connection = _Connection();
  final app = createApp(connectionForTest: (_) => connection);
  app.machineStates['m']!
    ..nodeOnline = true
    ..terminalCapabilityAvailable = true;
  final attaching = app.addAgentToSwarm('m', 'a0');
  await mount(tester, app);
  await attaching;
  final session = app.panes.single.session!;
  await _ready(app, connection, _first);
  await _screen(app, connection, _first);
  await tester.pump();
  expect(session.status, TerminalSessionStatus.controlling);
  return (app, connection, session);
}

Future<void> _done(
  WidgetTester tester,
  AppNotifier app,
  _Connection connection,
) async {
  await tester.pumpWidget(const SizedBox());
  app.dispose();
  await connection.close();
}

class _Log implements AppLog {
  final lines = <String>[];
  @override
  void record(
    AppLogLevel level,
    String category,
    String message, {
    Object? error,
    StackTrace? stackTrace,
  }) {
    if (category == 'terminal') lines.add(message);
  }
}

void main() {
  testWidgets('keys typed while the link is down are never sent, and the pane '
      'says Not sent once', (tester) async {
    final log = _Log();
    final previous = appLog;
    appLog = log;
    addTearDown(() => appLog = previous);
    final (app, connection, session) = await _tile(tester);
    final notSent = find.text('Not sent');
    expect(notSent, findsNothing);

    // The link falls; the person goes on typing, Enter among it.
    session.transportLost();
    await tester.pump();
    expect(notSent, findsNothing, reason: 'nothing was typed yet');
    session.terminal.textInput('yes');
    session.terminal.textInput('\r');
    await tester.pump();
    expect(notSent, findsOneWidget);
    session.terminal.textInput('more');
    await tester.pump();
    expect(notSent, findsOneWidget, reason: 'said once, not per key');

    // Pressed, Not sent reconnects, as the chip it stands in for did. Once back, nothing typed in the
    // gap goes after it.
    int opens() =>
        connection.sent.where((f) => f.type == 'terminal_open').length;
    final before = opens();
    await tester.tap(notSent);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(opens(), before + 1);
    // Meanwhile the agent opened a question: the yes and Enter typed in the gap do not answer it.
    await _ready(app, connection, _next);
    await _screen(
      app,
      connection,
      _next,
      text: 'Allow edit to main.rs? (y/n) ',
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(session.status, TerminalSessionStatus.controlling);
    expect(connection.input, isEmpty);
    expect(
      notSent,
      findsOneWidget,
      reason: 'it goes at the next key that is sent',
    );
    // One measure line for the gap: its length, no content.
    expect(log.lines.where((l) => l.startsWith('keys not sent')), [
      matches(RegExp(r'^keys not sent in a gap: back \d+ ms after the first$')),
    ]);

    // What is typed once it is back goes, and Not sent goes with it.
    session.terminal.textInput('n');
    await tester.pump(const Duration(milliseconds: 50));
    expect(connection.input, isNotEmpty);
    expect(notSent, findsNothing);
    await _done(tester, app, connection);
  });

  testWidgets('a click into the pane in the gap is no key: nothing is said', (
    tester,
  ) async {
    final (app, connection, session) = await _tile(tester);
    session.transportLost();
    await tester.pump();
    // Focus in and out, as the terminal reports a click elsewhere and back.
    session.terminal.textInput('\x1b[I');
    session.terminal.textInput('\x1b[O');
    await tester.pump();
    expect(find.text('Not sent'), findsNothing);
    await _done(tester, app, connection);
  });

  testWidgets('a paste in the gap is not sent either', (tester) async {
    final (app, connection, session) = await _tile(tester);
    session.transportLost();
    await tester.pump();
    expect(await session.pasteText('make test\r'), isFalse);
    await tester.pump();
    expect(find.text('Not sent'), findsOneWidget);
    expect(connection.input, isEmpty);
    await _done(tester, app, connection);
  });

  testWidgets('a composer message the link took stays, marked Not sent', (
    tester,
  ) async {
    final (app, connection, session) = await _tile(tester);
    final pane = app.panes.single;
    app.toggleComposer(pane.id);
    await tester.pump();
    final field = find.descendant(
      of: find.byType(TerminalComposer),
      matching: find.byType(TextField),
    );
    await tester.enterText(field, 'Run the tests');
    // The link falls as Enter is pressed: the message cannot go.
    connection.up = false;
    await tester.tap(field);
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(tester.widget<TextField>(field).controller!.text, 'Run the tests');
    expect(
      find.byKey(const ValueKey('terminal-composer-not-sent')),
      findsOneWidget,
    );
    expect(connection.sent.where((f) => f.type == 'message'), isEmpty);
    // Back: the message is still there and still marked, and nothing sent it by itself.
    connection.up = true;
    final retry = app.selectAgent('m', 'a0');
    await tester.pump();
    await retry;
    await _ready(app, connection, _next);
    await _screen(app, connection, _next);
    await tester.pump();
    expect(tester.widget<TextField>(field).enabled, isTrue);
    expect(
      find.byKey(const ValueKey('terminal-composer-not-sent')),
      findsOneWidget,
    );
    expect(connection.sent.where((f) => f.type == 'message'), isEmpty);
    // An edit takes the mark away: it is a new message.
    await tester.enterText(field, 'Run the tests again');
    await tester.pump();
    expect(
      find.byKey(const ValueKey('terminal-composer-not-sent')),
      findsNothing,
    );
    await _done(tester, app, connection);
  });
}
