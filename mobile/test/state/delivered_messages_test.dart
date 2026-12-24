import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/logging/app_log.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import '../viewer_app_fixture.dart';

/// #6168. The chat asks the agent's computer which heads in its rows name messages Harness typed into it
/// (`agent_messages { action: 'delivered' }`). Only the owner's computer can say; one that can't leaves every row the
/// person's, as before.
void main() {
  late _Log log;
  late AppLog before;

  setUp(() {
    before = appLog;
    appLog = log = _Log();
  });
  tearDown(() => appLog = before);

  Future<ViewerRig> rig() async {
    final rig = viewerApp();
    rig.api.onMachines = () async => [remoteMachine('m', name: 'MacBook')];
    rig.conn('m').answers['agents_list'] = (_) => {
      'agents': [agentJson('lead', name: 'Builder08')],
    };
    await rig.app.bootstrap();
    await settle();
    rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
    await settle();
    addTearDown(rig.app.dispose);
    return rig;
  }

  test(
    'asks for the ids once each, at most 50, and reads the answer',
    () async {
      final app = await rig();
      final conn = app.conn('m');
      conn.answers['agent_messages'] = (_) => {
        'messages': [
          {
            'id': 'm0000001',
            'head': '[m0000001 from Lead · Codex · studio]',
            'from': 'Lead',
            'fyi': false,
          },
        ],
        'others': ['m0000002'],
      };
      final ids = [for (var i = 0; i < 60; i++) 'm${'$i'.padLeft(7, '0')}'];

      final answer = (await app.app.deliveredIn('m', 'lead', [
        ...ids,
        ...ids,
      ]))!;

      expect(conn.payloadsOf('agent_messages'), [
        {
          'action': 'delivered',
          'agentId': 'lead',
          'ids': ids.take(50).toList(),
        },
      ]);
      expect(answer.named.keys, ['m0000001']);
      expect(answer.others, {'m0000002'});
      expect(log.lines, isEmpty);
    },
  );

  test('no ids: no ask', () async {
    final app = await rig();
    final answer = await app.app.deliveredIn('m', 'lead', const []);
    expect(answer!.named, isEmpty);
    expect(app.conn('m').payloadsOf('agent_messages'), isEmpty);
  });

  test('a computer that can\'t say gives null; any other failure an answer that knows nothing, logged', () async {
    final app = await rig();
    final conn = app.conn('m');
    for (final code in [
      'UNKNOWN_ACTION',
      'OWNER_REQUIRED',
      'GUEST_NOT_ALLOWED',
    ]) {
      conn.answers['agent_messages'] = (_) => throw refusal(code);
      expect(
        await app.app.deliveredIn('m', 'lead', ['m0000001']),
        isNull,
        reason: code,
      );
    }
    conn.answers['agent_messages'] = (_) =>
        throw const WsRequestTimeout('agent_messages');
    final unknown = (await app.app.deliveredIn('m', 'lead', ['m0000001']))!;
    expect(unknown.named, isEmpty);
    expect(unknown.others, isEmpty);
    conn.answers['agent_messages'] = (_) => {'messages': 'not a list'};
    expect(
      (await app.app.deliveredIn('m', 'lead', ['m0000001']))!.named,
      isEmpty,
    );
    expect(log.lines, [
      'warn messages delivered ask: old',
      'warn messages delivered ask: not owner',
      'warn messages delivered ask: not owner',
      'warn messages delivered ask: timeout',
      'warn messages delivered ask: error',
    ]);
  });
}

/// The `messages` lines only: the app's start logs its own.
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
    if (category == 'messages') lines.add('${level.name} $category $message');
  }
}
