import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import '../phone_edge/edge_fixture.dart';

/// A computer whose CLI lets a chat watch its terminal (`watchingChat`, #6210), and records what the phone sends it.
///
/// It answers every `terminal_open` as `cli/src/lib/terminalStreamManager.ts` does: a stream, read only for an open
/// that asks to watch (`watch: true`), then its first screen at [cols] × [rows]. Nobody else holds the terminal, so an
/// open that does not ask to watch is handed it.
class WatchComputer extends EdgeConn {
  WatchComputer({
    bool watchingChat = true,
    this.cols = 120,
    this.rows = 40,
    this.screen = 'prompt> ',
    Map<String, Map<String, dynamic>> answers = const {},
    Map<String, dynamic>? Function(String, Map<String, dynamic>)? respond,
  }) : super(answers, respond) {
    handshaken = true;
    capabilities['features'] = {
      if (watchingChat) 'watchingChat': true,
      'watchOnly': true,
      'noTakeover': true,
      'messageOutcome': true,
      'pasteRaw': true,
      'imagePaste': true,
      'pasteFile': true,
      'projectFolder': true,
    };
  }

  /// The computer's terminal, as its first screen gives it.
  final int cols;
  final int rows;
  final String screen;

  /// The app its frames go to: set before anything opens.
  late AppNotifier app;

  /// Set, `terminal_capabilities` goes unanswered, as on a line that stopped carrying answers.
  bool capabilitiesUnanswered = false;

  int _streams = 0;

  List<Map<String, dynamic>> _sent(String type) => [
    for (final (sent, payload) in this.frames)
      if (sent == type) payload,
  ];

  /// Every `terminal_open`, in order ([EdgeConn.opens] counts them).
  List<Map<String, dynamic>> get opened => _sent('terminal_open');

  /// The opens that would take the terminal: those that do not ask to watch.
  List<Map<String, dynamic>> get takeovers => [
    for (final open in opened)
      if (open['watch'] != true) open,
  ];

  List<Map<String, dynamic>> get resizes => _sent('terminal_resize');
  List<Map<String, dynamic>> get messages => _sent('message');
  List<Map<String, dynamic>> get cancels => [
    ..._sent('cancel'),
    ...?payloads['cancel'],
  ];

  /// The `question_response` payloads ([EdgeConn.answers] is what the computer answers).
  List<Map<String, dynamic>> get answered =>
      payloads['question_response'] ?? const [];

  /// The phone took nothing from whoever works at the computer: no open that takes, no size.
  void expectLeftAlone() {
    expect(takeovers, isEmpty, reason: 'an open that takes the terminal');
    expect(resizes, isEmpty, reason: 'a resize of the terminal');
  }

  /// The stream the computer last opened, as it names one: a UUID.
  String get streamId =>
      '00000000-0000-4000-8000-${_streams.toString().padLeft(12, '0')}';

  /// The computer closes the stream it last opened, its lease run out (`expireLeases`).
  Future<void> lapses() => app.handleMachineEventForTest('m', {
    'type': 'terminal_closed',
    'payload': {
      'streamId': streamId,
      'reason': TerminalSession.leaseLapsedReason,
    },
  });

  @override
  Future<bool> sendTerminalFrame(
    String type,
    Map<String, dynamic> payload,
  ) async {
    await super.sendTerminalFrame(type, payload);
    if (type == 'terminal_open') unawaited(_answer(payload));
    return true;
  }

  Future<void> _answer(Map<String, dynamic> open) async {
    // After the open has left the phone, as an answer over a line comes.
    await Future<void>.delayed(Duration.zero);
    _streams++;
    final stream = streamId;
    await app.handleMachineEventForTest('m', {
      'type': 'terminal_ready',
      'payload': {
        'requestId': open['requestId'],
        'agentId': open['agentId'],
        'protocolVersion': TerminalSession.protocolVersion,
        'streamId': stream,
        'readOnly': open['watch'] == true,
      },
    });
    await app.handleTerminalBinaryForTest(
      'm',
      encodeTerminalLocal(
        TerminalBinaryFrame(
          kind: TerminalBinaryKind.keyframe,
          streamId: stream,
          seq: 0,
          bytes: Uint8List.fromList(utf8.encode(screen)),
          compressed: false,
          cols: cols,
          rows: rows,
        ),
      )!,
    );
  }

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    if (type == 'terminal_capabilities' && capabilitiesUnanswered) {
      requests.add(type);
      throw const WsRequestTimeout('terminal_capabilities');
    }
    return super.request(type, payload: payload, timeout: timeout);
  }
}
