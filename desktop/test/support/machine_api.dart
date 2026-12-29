import 'dart:async';

import 'package:harness/api/api_client.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';

/// An app with one machine, `m`, on [MachineApi]: its list of the account's devices is there to read, as a
/// removal needs it.
class MachineApiApp extends AppNotifier {
  MachineApiApp(MachineApi edits)
    : super(
        config: AppConfig.dev,
        authSession: AuthSession(),
        configStore: null,
      ) {
    api = edits;
    hasNavigationRail = false;
    const machine = Machine(
      machineId: 'm',
      authMode: MachineAuthMode.remote,
      name: 'Test host',
    );
    machines = [machine];
    machineStates['m'] = MachineState(machine)
      ..agentLoadStatus = AgentLoadStatus.loaded;
  }

  @override
  bool get accountDevicesReadable => true;
}

/// Account edits stay entirely in memory; this client never opens a socket.
class MachineApi extends ApiClient {
  MachineApi() : super(config: AppConfig.dev, session: AuthSession());
  final renames = <(String, String)>[];
  final deletes = <String>[];
  Completer<String?>? renameReply;
  Completer<void>? deleteReply;
  Object? renameFailure, deleteFailure;
  String? canonicalName;

  /// No key on the account's list: a removal is of the record alone.
  @override
  Future<Map<String, dynamic>?> daemonDevices() async => {'members': []};

  @override
  Future<String?> renameMachine({
    required String machineId,
    required String name,
  }) async {
    renames.add((machineId, name));
    if (renameFailure case final error?) throw error;
    return renameReply?.future ?? canonicalName;
  }

  @override
  Future<void> deleteMachine({required String machineId}) async {
    deletes.add(machineId);
    if (deleteFailure case final error?) throw error;
    await deleteReply?.future;
  }
}
