import 'dart:async';
import 'dart:typed_data';

import 'package:harness_mobile/core/models.dart' show ConnectionStatus;
import 'package:harness_mobile/sharing/shared_window.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

/// A [SharedWindowDial] whose connections the test plays: the relay and the carrying computer both.
/// Nothing is dialled for real.
class FakeSharedDial {
  /// Every machine dialled, in order, once a dial.
  final dialled = <String>[];

  /// The latest connection to each machine.
  final conns = <String, ScriptedConn>{};

  ScriptedConn operator [](String machineId) => conns[machineId]!;

  WsConn call(
    String machineId, {
    required FutureOr<void> Function(Map<String, dynamic> event) onEvent,
    required void Function(ConnectionStatus status) onStatus,
    required Future<void> Function(Uint8List localFrame) onBinary,
  }) {
    dialled.add(machineId);
    return conns[machineId] = ScriptedConn(
      machineId,
      onEvent: onEvent,
      onStatus: onStatus,
      onBinary: onBinary,
    );
  }
}

/// One request a [ScriptedConn] was asked, and its answer still to give.
typedef ScriptedRequest = ({
  String type,
  Map<String, dynamic> payload,
  Completer<Map<String, dynamic>> answer,
});

/// One connection to one of the account's own computers, as the window sees it: up, lost, refused,
/// and the frames and answers that come down it.
class ScriptedConn extends WsConn {
  ScriptedConn(
    String machineId, {
    required super.onEvent,
    required super.onStatus,
    required this.onBinary,
  }) : super(
         wsBaseUrl: 'ws://fixture.invalid',
         autonomousEnv: 'test',
         machineId: machineId,
         accessTokenProvider: (_, _) async => 'token',
         onAuthFailure: (_) {},
       );

  final Future<void> Function(Uint8List localFrame) onBinary;

  int dials = 0, forcedRedials = 0, redialsNow = 0;
  bool closed = false, ready = false;
  DateTime? heard;

  final requests = <ScriptedRequest>[];

  /// What the window sent once it was open.
  final frames = <(String, Map<String, dynamic>)>[];
  final bytes = <Uint8List>[];

  @override
  bool get isReady => ready && !closed;

  @override
  bool get isClosed => closed;

  @override
  DateTime? get lastHeardFromMachineAt => heard;

  @override
  Future<void> connect() async {
    if (closed) return;
    dials++;
    onStatus(ConnectionStatus.connecting);
  }

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) {
    if (closed) return Future.error(StateError('WS closed'));
    final answer = Completer<Map<String, dynamic>>();
    requests.add((type: type, payload: payload, answer: answer));
    Timer(timeout, () {
      if (!answer.isCompleted) answer.completeError(WsRequestTimeout(type));
    });
    return answer.future;
  }

  @override
  Future<bool> sendTerminalFrame(
    String type,
    Map<String, dynamic> payload,
  ) async {
    if (!isReady) return false;
    frames.add((type, payload));
    return true;
  }

  @override
  Future<bool> sendTerminalBinary(Uint8List frame) async {
    if (!isReady) return false;
    bytes.add(frame);
    return true;
  }

  @override
  void reconnectNow() => redialsNow++;

  @override
  Future<void> forceReconnect() async {
    forcedRedials++;
    ready = false;
    _failPending('forcing relay reconnect');
    onStatus(ConnectionStatus.connecting);
  }

  @override
  Future<void> close() async {
    closed = true;
    ready = false;
    _failPending('WS closed');
    onStatus(ConnectionStatus.disconnected);
  }

  /// The machine's E2EE session is up: the connection is ready.
  void up() {
    ready = true;
    onStatus(ConnectionStatus.connected);
  }

  /// The socket dropped; WsConn redials it on its own.
  void lose() {
    ready = false;
    _failPending('WS disconnected');
    onStatus(ConnectionStatus.reconnecting);
  }

  /// The connection stopped for good on its own: this phone holds no link to that computer, say.
  void refuseLink() {
    closed = true;
    ready = false;
    _failPending('refused');
    onStatus(ConnectionStatus.disconnected);
  }

  /// A frame down this connection, as WsConn hands it on.
  Future<void> event(String type, [Map<String, dynamic> payload = const {}]) =>
      Future.sync(() => onEvent({'type': type, 'payload': payload}));

  /// Every payload of [type] asked of this connection.
  List<Map<String, dynamic>> payloadsOf(String type) => [
    for (final request in requests)
      if (request.type == type) request.payload,
  ];

  /// The open still waiting for its answer.
  ScriptedRequest get _waiting => requests.lastWhere(
    (request) =>
        request.type == sharedWindowOpen && !request.answer.isCompleted,
  );

  /// The carrying computer opened the share; [readOnly] is its relay's word, and [chat] whether it
  /// passes a shared agent's chat (false: the owner's computer does not), null for a carrying
  /// computer from before shared chat, which says nothing of it.
  void answer({required bool readOnly, bool? chat = true}) => _waiting.answer
      .complete({'requestId': 'r', 'readOnly': readOnly, 'chat': ?chat});

  /// The carrying computer refused the open with [code].
  void refuse(String code) => _waiting.answer.completeError(
    WsRequestFailure(responseType: '${sharedWindowOpen}_result', code: code),
  );

  void _failPending(String reason) {
    for (final request in requests) {
      if (!request.answer.isCompleted) {
        request.answer.completeError(Exception(reason));
      }
    }
  }
}
