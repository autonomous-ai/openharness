import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

/// What the socket writes to the app's log file — every line a synchronous,
/// flushed write on the UI thread.
void main() {
  test('an agent\'s live chat never reaches the log', () {
    // `SessionEvent`/`LiveEvent` in cli/src/lib/normalize.ts: the words typed
    // and answered, streamed several frames a second.
    for (final type in const [
      'user_message',
      'thinking_delta',
      'thinking_title',
      'text_delta',
      'tool_start',
      'tool_end',
      'context_compact',
      'done',
      'turn_started',
      'turn_heartbeat',
      'subagent_finished',
    ]) {
      expect(WsConn.worthLogging(type), isFalse, reason: type);
    }
  });

  test('the frames a log is read for still are', () {
    for (final type in const ['node_status', 'agent_created', 'turn_ended']) {
      expect(WsConn.worthLogging(type), isTrue, reason: type);
    }
  });

  test("an account's id is in no line (#5661)", () {
    const state = {
      'show': 'choice',
      'stop': 's',
      'from': 'id-from',
      'to': 'id-to',
    };
    for (final (type, payload) in <(String, Map<String, dynamic>)>[
      (
        'accounts_switch',
        {'agentId': 'a', 'stop': 's', 'action': 'switch', 'to': 'id-to'},
      ),
      ('accounts_switch', {'agentId': 'a', 'to': 'id-to'}),
      (
        'accounts_update',
        {
          'engine': 'claude',
          'action': 'rename',
          'id': 'id-from',
          'name': 'id-name',
        },
      ),
      ('accounts_remove', {'id': 'id-acc'}),
      // Read after each sign-in for the account just added.
      ('accounts_list', {'agentId': 'a', 'refresh': 'id-acc'}),
      (
        'agent_created',
        {
          'agent': {'id': 'a', 'accountState': state},
        },
      ),
      // Its folder says as much: a person names it.
      for (final home in ['claudeHome', 'codexHome']) ...[
        ('agent_create', {'cwd': 'a', home: '/made/up/id-home'}),
        (
          'agent_created',
          {
            'agent': {'id': 'a', home: '/made/up/id-home'},
          },
        ),
      ],
    ]) {
      final line = WsConn.summaryOf(type, payload);
      expect(line, contains('a'), reason: type);
      expect(line, isNot(contains('id-')), reason: type);
    }
  });
}
