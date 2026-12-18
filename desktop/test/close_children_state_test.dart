import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/logging/app_log.dart';
import 'package:harness/logging/log_stream.dart';
import 'package:harness/logging/log_stream_sinks.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/close_children.dart';
import 'package:harness/ws/ws_conn.dart';

import 'swarm_state_test.dart' show createApp;

/// The parents' daemon: `agent_messages` answered by [reply], each request
/// and the time it was given kept.
class _MessagesConnection extends WsConn {
  _MessagesConnection()
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: 'm',
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );
  final sent = <Map<String, dynamic>>[];
  final waits = <Duration>[];
  late Future<Map<String, dynamic>> Function(Duration timeout) reply;

  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async {
    if (type != 'agent_messages') return {};
    sent.add(Map.of(payload));
    waits.add(timeout);
    return reply(timeout);
  }
}

Future<Map<String, dynamic>> _refuse(String code) => Future.error(
  WsRequestFailure(responseType: 'agent_messages_result', code: code),
);

/// What the real connection does when the daemon says nothing in [timeout].
Future<Map<String, dynamic>> _silent(Duration timeout) => Future.delayed(
  timeout,
  () => throw const WsRequestTimeout('agent_messages'),
);

LogStream _captureLog() {
  final previous = appLog;
  final stream = LogStream();
  appLog = StreamAppLog(stream);
  addTearDown(() => appLog = previous);
  return stream;
}

List<String> _closeWarnings(LogStream log) => [
  for (final e in log.entries.reversed)
    if (e.category == 'close' && e.level == AppLogLevel.warn) e.message,
];

void main() {
  late AppNotifier app;
  late _MessagesConnection connection;
  setUp(() {
    connection = _MessagesConnection();
    app = createApp(connected: true, connectionForTest: (_) => connection);
  });
  tearDown(() => app.dispose());

  test('reads the counts and each computer\'s name', () async {
    connection.reply = (_) async => {
      'here': 2,
      'away': [
        {'machineId': 'm2', 'name': 'Mac Studio', 'count': 1},
        {'machineId': 'm3', 'name': 'Linux box', 'count': 64, 'more': true},
      ],
      'notAsked': [
        {'machineId': 'm4', 'name': 'Old laptop'},
      ],
    };
    final answer = (await app.childrenOf(
      'm',
      ['lead'],
      closing: ['lead'],
      away: true,
    ))!;
    expect(connection.sent, [
      {
        'action': 'children',
        'agentIds': ['lead'],
        'closing': ['lead'],
        'away': true,
      },
    ]);
    expect(connection.waits, [const Duration(seconds: 15)]);
    expect(answer.unchecked, isFalse);
    expect(answer.any, isTrue);
    expect(answer.here, 2);
    expect(
      [for (final c in answer.away) (c.machineId, c.name, c.count, c.more)],
      [('m2', 'Mac Studio', 1, false), ('m3', 'Linux box', 64, true)],
    );
    expect(
      [for (final c in answer.notAsked) (c.machineId, c.name)],
      [('m4', 'Old laptop')],
    );

    connection.reply = (_) async => {
      'here': 0,
      'away': [
        {'machineId': 'm2', 'name': 'Mac Studio', 'count': null},
      ],
      'notAsked': <Object>[],
    };
    final first = (await app.childrenOf('m', ['lead'], closing: ['lead']))!;
    expect(connection.sent.last, {
      'action': 'children',
      'agentIds': ['lead'],
      'closing': ['lead'],
    });
    expect(first.away.single.count, isNull);
    expect(first.any, isTrue);

    connection.reply = (_) async => {
      'here': 0,
      'away': <Object>[],
      'notAsked': <Object>[],
    };
    expect(
      (await app.childrenOf('m', ['lead'], closing: ['lead']))!.any,
      isFalse,
    );
  });

  test('closing carries at most 128 ids, the first ones', () async {
    connection.reply = (_) async => {
      'here': 0,
      'away': <Object>[],
      'notAsked': <Object>[],
    };
    final ids = [for (var i = 0; i < 130; i++) 'h$i'];
    await app.childrenOf('m', ['lead'], closing: ids);
    expect(connection.sent.single['closing'], ids.take(128).toList());
  });

  test('an older computer (UNKNOWN_ACTION) gives null, logged as children ask: old', () async {
    final log = _captureLog();
    connection.reply = (_) => _refuse('UNKNOWN_ACTION');
    expect(await app.childrenOf('m', ['lead'], closing: ['lead']), isNull);
    expect(_closeWarnings(log), ['children ask: old']);
  });

  test('a guest on a shared computer (GUEST_NOT_ALLOWED) gives null, logged as children ask: guest', () async {
    final log = _captureLog();
    connection.reply = (_) => _refuse('GUEST_NOT_ALLOWED');
    expect(await app.childrenOf('m', ['lead'], closing: ['lead']), isNull);
    expect(_closeWarnings(log), ['children ask: guest']);
  });

  test('MESSAGES_UNAVAILABLE, no answer in 15 s or another error gives an unchecked answer, logged by kind', () async {
    final log = _captureLog();

    connection.reply = (_) => _refuse('MESSAGES_UNAVAILABLE');
    final unavailable = (await app.childrenOf(
      'm',
      ['lead'],
      closing: ['lead'],
    ))!;
    expect(unavailable.unchecked, isTrue);
    expect(unavailable.any, isTrue);

    connection.reply = (_) => _refuse('OWNER_REQUIRED');
    final refused = (await app.childrenOf('m', ['lead'], closing: ['lead']))!;
    expect(refused.unchecked, isTrue);
    expect(refused.any, isTrue);

    connection.reply = (_) async => {'here': 'two'};
    final unreadable = (await app.childrenOf(
      'm',
      ['lead'],
      closing: ['lead'],
    ))!;
    expect(unreadable.unchecked, isTrue);

    fakeAsync((async) {
      connection.reply = _silent;
      ChildrenAnswer? timedOut;
      app
          .childrenOf('m', ['lead'], closing: ['lead'])
          .then((answer) => timedOut = answer);
      async.elapse(const Duration(seconds: 14));
      expect(timedOut, isNull);
      async.elapse(const Duration(seconds: 1));
      expect(timedOut!.unchecked, isTrue);
      expect(timedOut!.any, isTrue);
    });

    expect(_closeWarnings(log), [
      'children ask: unavailable',
      'children ask: error',
      'children ask: error',
      'children ask: timeout',
    ]);
  });

  test('keepChildren names the computers that did not keep them, and a failure is its error, logged by kind', () async {
    final log = _captureLog();
    connection.reply = (_) async => {
      'notKept': [
        {'machineId': 'm3', 'name': 'Linux box'},
      ],
    };
    final kept = await app.keepChildren('m', ['lead', 'scout']);
    expect(connection.sent.single, {
      'action': 'keep_children',
      'agentIds': ['lead', 'scout'],
    });
    expect(connection.waits.single, const Duration(seconds: 15));
    expect(kept.error, isNull);
    expect(kept.notKept, ['Linux box']);

    connection.reply = (_) async => {'notKept': <Object>[]};
    final dropped = await app.keepChildren('m', ['lead'], keep: false);
    expect(connection.sent.last, {
      'action': 'keep_children',
      'agentIds': ['lead'],
      'keep': false,
    });
    expect(dropped.error, isNull);
    expect(dropped.notKept, isEmpty);

    connection.reply = (_) => _refuse('MESSAGES_UNAVAILABLE');
    final failed = await app.keepChildren('m', ['lead']);
    expect(failed.error, 'unavailable');
    expect(failed.notKept, isEmpty);

    connection.reply = (_) async => {'kept': 'yes'};
    expect((await app.keepChildren('m', ['lead'])).error, 'error');

    fakeAsync((async) {
      connection.reply = _silent;
      KeepOutcome? timedOut;
      app.keepChildren('m', ['lead']).then((o) => timedOut = o);
      async.elapse(const Duration(seconds: 15));
      expect(timedOut!.error, 'timeout');
    });

    // Only's keep and Close all's drop alike, as the phone logs them.
    connection.reply = (_) => _refuse('MESSAGES_UNAVAILABLE');
    await app.keepChildren('m', ['lead'], keep: false);
    expect(_closeWarnings(log), [
      'children ask: unavailable',
      'children ask: error',
      'children ask: timeout',
      'children ask: unavailable',
    ]);
  });

  test(
    'the line: here, on a computer, counting, 64+, all closed, could not check',
    () {
      bool nowhere(String _) => false;
      // m1 is the computer the person is at.
      ChildrenComputer macBook(int? count) =>
          ChildrenComputer(machineId: 'm1', name: 'MacBook', count: count);
      ChildrenComputer studio(int? count, {bool more = false}) =>
          ChildrenComputer(
            machineId: 'm2',
            name: 'Mac Studio',
            count: count,
            more: more,
          );
      String line(
        List<ChildrenComputer> away, {
        List<ChildrenComputer> notAsked = const [],
        bool Function(String machineId)? isHere,
      }) => childrenLine(
        ChildrenAnswer(here: 0, away: away, notAsked: notAsked),
        isHere: isHere ?? (machineId) => machineId == 'm1',
      );

      expect(
        line([macBook(2), studio(1)]),
        'It started 3 harnesses: 2 here, 1 on Mac Studio.',
      );
      expect(
        line([macBook(2), studio(1)], isHere: nowhere),
        'It started 3 harnesses: 2 on MacBook, 1 on Mac Studio.',
      );
      expect(
        line([studio(1), macBook(2)]),
        'It started 3 harnesses: 1 on Mac Studio, 2 here.',
      );
      expect(line([macBook(2)]), 'It started 2 harnesses here.');
      expect(line([macBook(1)]), 'It started 1 harness here.');
      expect(
        line([macBook(0), studio(2)]),
        'It started 2 harnesses on Mac Studio.',
      );
      expect(
        line([macBook(2), studio(null)]),
        'It started 2 harnesses here. Counting on Mac Studio…',
      );
      expect(line([macBook(0), studio(null)]), 'Counting on Mac Studio…');
      // This computer, still counting, is "here"; the others share one "on".
      const linux = ChildrenComputer(machineId: 'm3', name: 'Linux box');
      expect(
        line([macBook(null), studio(null), linux]),
        'Counting here and on Mac Studio, Linux box…',
      );
      expect(line([macBook(null)]), 'Counting here…');
      expect(
        line([macBook(2), studio(64, more: true)]),
        'It started 66+ harnesses: 2 here, 64+ on Mac Studio.',
      );
      expect(line([macBook(0), studio(0)]), 'Its harnesses have closed.');
      // A computer that did not answer has its own line (notAnsweredLine).
      const notAnswered = [
        ChildrenComputer(machineId: 'm2', name: 'Mac Studio'),
      ];
      expect(
        line([macBook(2)], notAsked: notAnswered),
        'It started 2 harnesses here.',
      );
      expect(line([macBook(0)], notAsked: notAnswered), '');
      expect(
        childrenLine(
          const ChildrenAnswer.unchecked(),
          isHere: (machineId) => machineId == 'm1',
        ),
        'Could not check what it started.',
      );
      expect(
        notAnsweredLine('Mac Studio'),
        'Mac Studio did not answer: its harnesses close when it is back, '
        'unless you keep them there.',
      );
    },
  );
}
