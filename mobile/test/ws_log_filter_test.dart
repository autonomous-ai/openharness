import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/logging/app_log.dart';
import 'package:harness_mobile/logging/redact.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import 'ws/memory_web_socket.dart';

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

  // Harness's words for a message name what the agent was doing, and the end of
  // a conversation is what the person asked and what was answered.
  test('what became of a message, and the read that looks for it, never reach '
      'the log', () async {
    expect(WsConn.worthLogging('message_outcome'), isFalse);
    const asked = 'also update the changelog';
    final lines = <String>[];
    final conn = await _connected(lines, (type, payload, send) {
      final answer = {
        'requestId': payload['requestId'],
        'rows': <Object>[],
        'lastAsk': {'ask': asked},
      };
      send('${type}_result', answer);
      // Late: nobody waits for it any more.
      send('${type}_result', answer);
    });
    await conn.request('session_tail', payload: {'sessionId': 's'});
    await conn.request('agents_list');
    expect(lines.where((line) => line.contains('agents_list')), isNotEmpty);
    expect(lines.where((line) => line.contains('session_tail')), isEmpty);
    expect(
      lines.where(
        (line) => line.contains(asked) && !line.contains('agents_list'),
      ),
      isEmpty,
    );
  });

  // The first session asks what its folder holds (#6137): the answer carries the
  // folder's path, its README and its last commit.
  test('what a folder holds never reaches the log', () async {
    const private = 'someone.example.invalid';
    final lines = <String>[];
    final conn = await _connected(lines, (type, payload, send) {
      final answer = {
        'requestId': payload['requestId'],
        'path': '/home/$private/harnesses/work',
        'readme': 'Notes of $private',
        'files': ['README.md'],
        'commit': {'subject': 's', 'author': private, 'date': 'd'},
      };
      send('${type}_result', answer);
      // Late: nobody waits for it any more.
      send('${type}_result', answer);
    });
    await conn.request('project_preview', payload: {'path': '/home/$private'});
    await conn.request('agents_list');
    expect(lines.where((line) => line.contains('agents_list')), isNotEmpty);
    expect(lines.where((line) => line.contains('project_preview')), isEmpty);
    expect(
      lines.where(
        (line) => line.contains(private) && !line.contains('agents_list'),
      ),
      isEmpty,
    );
  });

  // A sign-in's frames carry its page, its redirect and its code (#5910), as
  // the Desktop's do (#5722): no request, answer, refusal or late answer of
  // one is written.
  test("a sign-in's frames never reach the log", () async {
    const code = 'K7QX9M2P';
    final lines = <String>[];
    final heard = StreamController<Map<String, dynamic>>();
    addTearDown(heard.close);
    final conn = await _connected(lines, onEvent: heard.add, (
      type,
      payload,
      send,
    ) {
      final requestId = payload['requestId'];
      send(
        '${type}_result',
        payload['callback'] == null
            ? {'requestId': requestId, 'userCode': code}
            : {'requestId': requestId, 'error': 'REFUSED', 'detail': code},
      );
      if (type == 'engine_sign_in') {
        send('engine_sign_in_result', {'requestId': 'gone', 'code': code});
      }
    });
    final late = StreamIterator(heard.stream);
    addTearDown(late.cancel);

    await conn.request('engine_sign_in', payload: {'code': code});
    await expectLater(
      conn.request(
        'engine_sign_in',
        payload: {'callback': 'http://localhost:54545/callback?code=$code'},
      ),
      throwsA(isA<WsRequestFailure>()),
    );
    await conn.request('agents_list');
    for (var i = 0; i < 2; i++) {
      expect(await late.moveNext().timeout(const Duration(seconds: 5)), isTrue);
    }

    expect(lines.where((line) => line.contains('agents_list')), isNotEmpty);
    expect(lines.where((line) => line.contains('engine_sign_in')), isEmpty);
    expect(lines.where((line) => line.contains(code)), isEmpty);
  });

  // The phone's own sign-in (#5897) writes no line for any frame of it: what
  // the frames carry (a page, its state, a code, an account) is never formatted
  // for a log. The test above drives both ways through a WsConn; this one pins
  // every type of it, from `engine_sign_in` in cli/src/services/engineProbe.ts.
  test("a sign-in's frames are never written, and a line's code and state are masked (#5897, by #5910)", () {
    for (final type in const ['engine_sign_in', 'engine_sign_in_result']) {
      expect(WsConn.worthLogging(type), isFalse, reason: type);
    }
    // Were a line written anyway, however a caller formatted it, #5910's
    // mask in the log file's writer hides the code and the state.
    const frames = <Map<String, dynamic>>[
      {
        'operationId': 'phone-1',
        'account': 'acct-1',
        'callback': 'http://localhost:1455/auth/callback?code=c0de&state=st4te',
      },
      {'operationId': 'phone-1', 'account': 'acct-1', 'code': 'c0de#st4te'},
    ];
    for (final payload in frames) {
      final line = maskLogText('→ engine_sign_in $payload');
      expect(line, isNot(contains('c0de')), reason: line);
      expect(line, isNot(contains('st4te')), reason: line);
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

  // An account's answers name it (`accounts_add`/`accounts_list` in
  // cli/src/services/accounts.ts): an added one whole, its id and its folder,
  // whose path holds the computer's user's name; the one an agent is on; where
  // new agents start. Each request the phone sends of them, answered so.
  test(
    "nor is it, or an account's folder, in any answer's line (#5897)",
    () async {
      const home = '/home/someone.example.invalid/x';
      final account = {
        'id': 'id-acc-9',
        'engine': 'claude',
        'home': home,
        'name': 'id-name',
        'number': 2,
      };
      final engines = [
        {
          'engine': 'claude',
          'accounts': [account],
          'newAgents': 'id-acc-9',
          'newAgentsHome': home,
        },
      ];
      final answers = <(String, Map<String, dynamic>, Map<String, dynamic>)>[
        (
          'accounts_add',
          {'engine': 'claude', 'creationId': 'c'},
          {'account': account},
        ),
        (
          'accounts_list',
          {'agentId': 'a'},
          {'agentId': 'a', 'account': 'id-acc-9'},
        ),
        ('accounts_list', {'agentId': 'b'}, {'agentId': 'b', 'account': null}),
        ('accounts_list', {'newAgents': true}, {'engines': engines}),
        ('accounts_list', {'refresh': 'id-acc-9'}, {'engines': engines}),
        (
          'accounts_update',
          {'engine': 'claude', 'action': 'use', 'id': 'id-acc-9'},
          {'engines': engines},
        ),
        ('accounts_remove', {'id': 'id-acc-9'}, {'ok': true}),
        (
          'accounts_switch',
          {'agentId': 'a', 'to': 'id-acc-9'},
          {'state': 'asked'},
        ),
        (
          'accounts_choices',
          {},
          {
            'choices': [account],
            'refused': [],
          },
        ),
      ];
      final lines = <String>[];
      var next = 0;
      final conn = await _connected(lines, (type, payload, send) {
        send('${type}_result', {
          ...answers[next++].$3,
          'requestId': payload['requestId'],
        });
      });

      for (final (type, payload, _) in answers) {
        await conn.request(type, payload: payload);
      }

      final told = lines.where((line) => line.contains('← accounts_')).toList();
      expect(told, hasLength(answers.length));
      for (final line in told) {
        expect(line, isNot(contains('id-')), reason: line);
        expect(line, isNot(contains('someone')), reason: line);
      }
      // What someone reading it acts on stays: how it ended, and how many.
      expect(told, contains(contains('ok: true')));
      expect(told, contains(contains('state: asked')));
      expect(told, contains(contains('engines: [1 item]')));
      // On no account: a null can name nothing.
      expect(told, contains(contains('account: null')));
    },
  );
}

/// A connection to a computer that answers each request as [answer] does,
/// every line it writes in [lines].
Future<WsConn> _connected(
  List<String> lines,
  void Function(
    String type,
    Map<String, dynamic> payload,
    void Function(String type, Map<String, dynamic> payload) send,
  )
  answer, {
  void Function(Map<String, dynamic>)? onEvent,
}) async {
  final before = appLog;
  appLog = _Log(lines);
  addTearDown(() => appLog = before);
  final conn = WsConn(
    wsBaseUrl: 'ws://fixture.invalid',
    connectChannel: (_, {protocols}) {
      final (client, server) = MemoryWebSocket.pair();
      void send(String type, Map<String, dynamic> payload) =>
          server.sink.add(jsonEncode({'type': type, 'payload': payload}));
      server.stream.listen((raw) {
        final frame = jsonDecode(raw as String) as Map<String, dynamic>;
        final type = frame['type'] as String;
        final payload = frame['payload'] as Map<String, dynamic>;
        if (type == 'machine_select') {
          send('connected', {'machineId': 'm'});
          return;
        }
        answer(type, payload, send);
      });
      client.accept();
      return client;
    },
    autonomousEnv: 'test',
    machineId: 'm',
    accessTokenProvider: (_, _) async => 'token',
    onAuthFailure: (_) {},
    onEvent: onEvent ?? (_) {},
    onStatus: (_) {},
  );
  addTearDown(conn.close);
  unawaited(conn.connect());
  await conn.waitUntilReady(timeout: const Duration(seconds: 5));
  return conn;
}

class _Log implements AppLog {
  _Log(this.lines);
  final List<String> lines;

  @override
  void record(
    AppLogLevel level,
    String category,
    String message, {
    Object? error,
    StackTrace? stackTrace,
  }) => lines.add('$category $message ${error ?? ''}');
}
