import 'dart:convert';

import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/terminal/terminal_session.dart';
import 'package:harness/ws/ws_conn.dart';
import 'package:xterm/xterm.dart' show TerminalView;

import 'support/input_platform.dart';
import 'swarm_screen_test.dart' show mount;
import 'swarm_state_test.dart' show createApp;

/// Letters typed in a pane while its agent's screen comes again whole (a keyframe: the agent
/// restarted on an account switch, or its stream was read again). The pane keeps one input
/// buffer for the agent, so a letter the computer's input method took meanwhile goes once.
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
  @override
  Future<bool> sendTerminalFrame(
    String type,
    Map<String, dynamic> payload,
  ) async {
    sent.add((type: type, payload: Map.of(payload)));
    return true;
  }

  @override
  Future<bool> sendTerminalBinary(Uint8List bytes) async {
    input.add(bytes);
    return true;
  }

  @override
  Future<void> forceReconnect() async {}
  Map<String, dynamic> get latestOpen =>
      sent.lastWhere((f) => f.type == 'terminal_open').payload;

  /// What the agent was typed, deletes applied.
  String get line => typedLine([
    for (final bytes in input)
      if (decodeTerminalLocal(bytes) case final frame?
          when frame.kind == TerminalBinaryKind.input)
        utf8.decode(frame.bytes),
  ]);
}

const _stream = '00000000-0000-0000-0000-000000000001';

Future<void> _screen(AppNotifier app, _Connection connection, int seq) =>
    app.handleTerminalBinaryForTest(
      'm',
      encodeTerminalLocal(
        TerminalBinaryFrame(
          kind: TerminalBinaryKind.keyframe,
          streamId: _stream,
          seq: seq,
          compressed: false,
          cols: connection.latestOpen['cols'] as int,
          rows: connection.latestOpen['rows'] as int,
          bytes: utf8.encode('\$ '),
        ),
      )!,
    );

void main() {
  testWidgets('a keyframe while typing in the pane keeps every letter once', (
    tester,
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
    await app.handleMachineEventForTest('m', {
      'type': 'terminal_ready',
      'payload': {
        'requestId': connection.latestOpen['requestId'],
        'agentId': 'a0',
        'streamId': _stream,
        'protocolVersion': 3,
      },
    });
    await _screen(app, connection, 0);
    await tester.pump();
    expect(session.status, TerminalSessionStatus.controlling);
    await tester.tap(find.byType(TerminalView));
    await tester.pump();
    expect(tester.testTextInput.hasAnyClients, isTrue);

    final platform = InputPlatform(tester);
    await platform.type('fix draftr2s');
    final before = session.terminal;
    final sets = platform.sets;
    await _screen(app, connection, 1);
    await tester.pump();
    await tester.pump();
    expect(session.terminal, isNot(same(before)), reason: 'a keyframe');
    expect(platform.sets, sets, reason: 'the same agent keeps its buffer');
    await platform.key('w', hearFirst: false);
    await platform.type('i3');
    await tester.pump(const Duration(milliseconds: 50));

    expect(connection.line, 'fix draftr2swi3');
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 1));
    app.dispose();
    await connection.close();
  });
}
