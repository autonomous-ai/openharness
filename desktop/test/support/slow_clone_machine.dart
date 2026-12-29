import 'dart:async';

import 'package:harness/ws/ws_conn.dart';

import 'no_accounts.dart';

/// A machine whose clone of a large repository takes as long as the test
/// says: its `agent_create` for a repository is answered only when the test
/// completes it. Every other create or read answers at once.
class SlowCloneMachine extends WsConn {
  SlowCloneMachine()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );

  /// The creates that clone, each held until the clone ends.
  final clones = <(Map<String, dynamic>, Completer<Map<String, dynamic>>)>[];

  /// The watches and status checks of those clones, each held until answered.
  final watches = <(Map<String, dynamic>, Completer<Map<String, dynamic>>)>[];
  final statuses = <(Map<String, dynamic>, Completer<Map<String, dynamic>>)>[];

  /// What it answers a status asked while that start's create is still out:
  /// `pending`, or `missing` while the create has not reached it.
  bool holdsStarts = true;

  /// While true, those statuses are held in [early] instead.
  bool holdsEarly = false;
  final early = <(Map<String, dynamic>, Completer<Map<String, dynamic>>)>[];

  /// What a Cancel is answered with, while set; at once otherwise.
  Completer<Map<String, dynamic>>? cancelAnswer;

  /// Every request, in order.
  final asked = <(String, Map<String, dynamic>)>[];

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) {
    if (type == 'accounts_list') noAccounts();
    asked.add((type, Map.of(payload)));
    if (type == 'agent_create' && payload['projectSource'] == 'remote') {
      final clone = Completer<Map<String, dynamic>>();
      clones.add((Map.of(payload), clone));
      return clone.future;
    }
    // A clone moves only when the test says: each watch is held.
    if (type == 'project_clone_watch') {
      final watch = Completer<Map<String, dynamic>>();
      watches.add((Map.of(payload), watch));
      return watch.future;
    }
    if (type == 'agent_create_status' &&
        clones.any(
          (clone) =>
              !clone.$2.isCompleted &&
              clone.$1['creationId'] == payload['creationId'],
        )) {
      if (holdsEarly) {
        final status = Completer<Map<String, dynamic>>();
        early.add((Map.of(payload), status));
        return status.future;
      }
      return Future.value({
        'creationId': payload['creationId'],
        'state': holdsStarts ? 'pending' : 'missing',
      });
    }
    if (type == 'agent_create_status') {
      final status = Completer<Map<String, dynamic>>();
      statuses.add((Map.of(payload), status));
      return status.future;
    }
    if (type == 'project_clone_cancel' && cancelAnswer != null) {
      return cancelAnswer!.future;
    }
    return switch (type) {
      'engines_probe' => Future.value({'engines': []}),
      'dsh_list' => Future.value({'dsh': []}),
      'codex_profiles_list' => Future.value({'profiles': []}),
      // A clone runs for every start here, so a Cancel finds it.
      'project_clone_cancel' => Future.value({'cancelled': true}),
      'fs_list_dir' => Future.value({'path': '/home/dev', 'entries': []}),
      _ => Future.value(const {}),
    };
  }

  /// Ends every clone still running, as a refused one, so nothing waits on.
  void endClones() {
    for (final (payload, clone) in clones) {
      if (clone.isCompleted) continue;
      clone.complete({
        'creationId': payload['creationId'],
        'state': 'failed',
        'failure': {'code': 'CLONE_FAILED'},
      });
    }
    for (final (_, held) in [...watches, ...statuses, ...early]) {
      if (!held.isCompleted) held.completeError(TimeoutException('ended'));
    }
  }
}
