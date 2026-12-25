import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/logging/app_log.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/pane_preset.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/widgets/terminal_composer.dart';
import 'package:harness/ws/ws_conn.dart';
import 'package:xterm/xterm.dart' show TerminalView;

import 'swarm_screen_test.dart' show mount, terminal;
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
    final away = find.text('Not sent · reconnect');
    expect(notSent, findsNothing);

    // The link falls; the person goes on typing, Enter among it.
    session.transportLost();
    await tester.pump();
    expect(away, findsNothing, reason: 'nothing was typed yet');
    session.terminal.textInput('yes');
    session.terminal.textInput('\r');
    await tester.pump();
    // While it is away the pill keeps its state, so away and back never look the same.
    expect(away, findsOneWidget);
    expect(notSent, findsNothing);
    session.terminal.textInput('more');
    await tester.pump();
    expect(away, findsOneWidget, reason: 'said once, not per key');
    expect(
      find.byWidgetPredicate(
        (w) =>
            w is Tooltip &&
            (w.message ?? '').startsWith(
              "What you typed while the link was down wasn't sent.",
            ),
      ),
      findsOneWidget,
    );

    // Pressed, Not sent reconnects, as the chip it stands in for did. Once back, nothing typed in the
    // gap goes after it.
    int opens() =>
        connection.sent.where((f) => f.type == 'terminal_open').length;
    final before = opens();
    await tester.tap(away);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
    expect(opens(), before + 1);
    expect(find.text('Not sent · connecting'), findsOneWidget);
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
    expect(find.text('Not sent · reconnect'), findsOneWidget);
    expect(connection.input, isEmpty);
    await _done(tester, app, connection);
  });

  testWidgets(
    'a composer message that goes through, once it is back, ends Not sent',
    (tester) async {
      final (app, connection, session) = await _tile(tester);
      final pane = app.panes.single;
      app.toggleComposer(pane.id);
      await tester.pump();
      session.transportLost();
      await tester.pump();
      session.terminal.textInput('y');
      await tester.pump();
      final retry = app.selectAgent('m', 'a0');
      await tester.pump();
      await retry;
      await _ready(app, connection, _next);
      await _screen(app, connection, _next);
      await tester.pump();
      expect(find.text('Not sent'), findsOneWidget);
      final field = find.descendant(
        of: find.byType(TerminalComposer),
        matching: find.byType(TextField),
      );
      await tester.enterText(field, 'Run the tests');
      await tester.tap(field);
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));
      expect(connection.sent.where((f) => f.type == 'message'), hasLength(1));
      expect(find.text('Not sent'), findsNothing);
      await _done(tester, app, connection);
    },
  );

  testWidgets(
    'in a narrow pane the pill is its icon: the agent\'s name stays',
    (tester) async {
      final (app, connection, session) = await _tile(tester);
      // Three terminals across the window: each is under the header's narrow width.
      app.adoptSessionForTest(terminal('a1', []));
      app.adoptSessionForTest(terminal('a2', []));
      app.setPreset(3, PanePreset.cols3);
      await tester.pump();
      expect(
        tester.getSize(find.byType(TerminalView).first).width,
        lessThan(560),
      );
      double nameWidth() => tester.getSize(find.text(session.agentName)).width;
      final live = nameWidth();
      session.transportLost();
      await tester.pump();
      final lost = nameWidth();
      session.terminal.textInput('y');
      await tester.pump();
      expect(find.text('Not sent · reconnect'), findsNothing);
      expect(
        find.byWidgetPredicate(
          (w) =>
              w is Tooltip &&
              (w.message ?? '').startsWith('Not sent · reconnect: '),
        ),
        findsOneWidget,
      );
      // The name keeps the room it had beside the state's own icon.
      expect(nameWidth(), lost);
      expect(live - lost, lessThan(8));
      await _done(tester, app, connection);
    },
  );

  testWidgets(
    'away, the pill keeps its state\'s own words and button: an error, then taken over',
    (tester) async {
      final (app, connection, session) = await _tile(tester);
      Finder tip(String part) => find.byWidgetPredicate(
        (w) => w is Tooltip && (w.message ?? '').contains(part),
      );
      session.transportLost('Terminal input was not sent');
      await tester.pump();
      session.terminal.textInput('y');
      await tester.pump();
      expect(find.text('Not sent · reconnect'), findsOneWidget);
      expect(tip('Terminal input was not sent'), findsOneWidget);

      // A polite open, refused because another app holds the terminal: taken over.
      session.takeover = false;
      await session.reopen();
      await tester.pump();
      expect(find.text('Not sent · connecting'), findsOneWidget);
      await app.handleMachineEventForTest('m', {
        'type': 'terminal_error',
        'payload': {
          'requestId': connection.latestOpen['requestId'],
          'code': 'CONTROL_LEASE_HELD',
        },
      });
      await tester.pump();
      expect(session.status, TerminalSessionStatus.takenOver);
      expect(find.text('Not sent · take control'), findsOneWidget);
      expect(tip('controls this terminal. Take control'), findsOneWidget);
      // Pressed, it takes control, as Take control does.
      int opens() =>
          connection.sent.where((f) => f.type == 'terminal_open').length;
      final before = opens();
      await tester.tap(find.text('Not sent · take control'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));
      expect(opens(), before + 1);
      expect(connection.latestOpen['takeover'], isTrue);
      await _done(tester, app, connection);
    },
  );

  testWidgets(
    'a closed terminal forgets its gap: no Not sent, and the next gap is measured from its own start',
    (tester) async {
      final log = _Log();
      final previous = appLog;
      appLog = log;
      addTearDown(() => appLog = previous);
      final (app, connection, session) = await _tile(tester);
      session.transportLost();
      await tester.pump();
      session.terminal.textInput('y');
      await session.close();
      expect(session.inputNotSent, isFalse);
      expect(log.lines.where((l) => l.startsWith('keys not sent')), isEmpty);
      await _done(tester, app, connection);
    },
  );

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
