import 'dart:convert';

import 'package:harness_mobile/e2ee/bytes.dart';
import 'package:harness_mobile/e2ee/keys.dart';
import 'package:harness_mobile/viewer/group_sync.dart';

import '../e2ee/machine_session.dart' as ms;
import 'fake_relay_socket.dart';

/// A machine answering one roster swap: it acks the select, answers the hello with a real
/// welcome, opens the sealed `group_sync` and replies with [reply] sealed back.
FakeRelaySocket rosterSwapSocket(
  E2eeIdentity machine,
  Map<String, Object?> Function(Map<String, dynamic> request) reply, {
  void Function(Map<String, dynamic> request)? onRequest,
  String machineId = ms.machineId,
}) {
  late FakeRelaySocket socket;
  ms.MachineSession? session;
  socket = FakeRelaySocket(
    onFrame: (frame) async {
      switch (frame['type']) {
        case 'machine_select':
          socket.emit('connected', {'machineId': machineId});
        case 'e2e_hello':
          session = await ms.MachineSession.answer(
            frame,
            identity: machine,
            id: machineId,
          );
          socket.emit('e2e_welcome', await session!.welcome());
        case 'group_sync':
          final request = session!.openDown(frame)!;
          onRequest?.call(request);
          final sealed = session!.target('group_sync_result', {
            'requestId': request['requestId'],
            ...reply(request),
          });
          socket.emitRaw(jsonEncode(sealed));
      }
    },
  );
  return socket;
}

/// An account's list with all the devices it holds.
GroupRoster fullRoster() => GroupRoster([
  for (var i = 0; i < 256; i++)
    GroupMember(
      pub: b64e([200, i, ...List.filled(30, 7)]),
      kind: 'viewer',
      label: 'device $i',
      at: 100 + i,
    ),
], const []);
