import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/logging/app_log.dart';
import 'package:harness_mobile/state/close_children.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import '../viewer_app_fixture.dart';

/// Before a close stops an agent, the phone asks its computer what the agent started
/// (`agent_messages { action: 'children' }`), and on Only asks it to keep them (`keep_children`).
/// Children never close without a warning: only a computer too old for the ask closes as before.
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

  Map<String, dynamic> computer(String id, String name, [Object? count]) => {
    'machineId': id,
    'name': name,
    'count': count,
  };

  test('reads the counts, and names every computer; the ask names the '
      'harness it closes', () async {
    final app = await rig();
    final conn = app.conn('m');
    conn.answers['agent_messages'] = (_) => {
      'here': 2,
      'away': [computer('m2', 'Mac Studio', 1)],
      'notAsked': <Object>[],
    };

    final answer = (await app.app.childrenOf('m', ['lead'], away: true))!;

    expect(conn.payloadsOf('agent_messages'), [
      {
        'action': 'children',
        'agentIds': ['lead'],
        'closing': ['lead'],
        'away': true,
      },
    ]);
    expect(conn.timeouts['agent_messages'], const Duration(seconds: 15));
    expect(answer.unchecked, isFalse);
    expect(answer.any, isTrue);
    expect(answer.away.single.name, 'Mac Studio');
    expect(
      childrenLine(answer, parents: 'MacBook'),
      'It started 3 harnesses: 2 on MacBook, 1 on Mac Studio.',
    );
    expect(log.lines, isEmpty);
  });

  test('the line: one computer, counting, 64+, all closed, not answered', () {
    ChildrenAnswer read(Map<String, dynamic> json) =>
        ChildrenAnswer.fromJson(json)!;
    String line(Map<String, dynamic> json) =>
        childrenLine(read(json), parents: 'MacBook');

    expect(
      line({'here': 2, 'away': <Object>[], 'notAsked': <Object>[]}),
      'It started 2 harnesses on MacBook.',
    );
    expect(
      line({'here': 1, 'away': <Object>[], 'notAsked': <Object>[]}),
      'It started 1 harness on MacBook.',
    );
    expect(
      line({
        'here': 2,
        'away': [computer('m2', 'Mac Studio')],
        'notAsked': <Object>[],
      }),
      'It started 2 harnesses on MacBook. Counting on Mac Studio…',
    );
    expect(
      line({
        'here': 0,
        'away': [computer('m2', 'Mac Studio')],
        'notAsked': <Object>[],
      }),
      'Counting on Mac Studio…',
    );
    expect(
      line({
        'here': 0,
        'away': [computer('m2', 'Mac Studio'), computer('m3', 'Linux box')],
        'notAsked': <Object>[],
      }),
      'Counting on Mac Studio, Linux box…',
    );
    expect(
      line({
        'here': 2,
        'away': [
          {...computer('m2', 'Mac Studio', 64), 'more': true},
        ],
        'notAsked': <Object>[],
      }),
      'It started 66+ harnesses: 2 on MacBook, 64+ on Mac Studio.',
    );
    expect(
      line({
        'here': 0,
        'away': [computer('m2', 'Mac Studio', 0)],
        'notAsked': <Object>[],
      }),
      'Its harnesses have closed.',
    );
    final notAsked = read({
      'here': 0,
      'away': <Object>[],
      'notAsked': [
        {'machineId': 'm3', 'name': 'Linux box'},
      ],
    });
    expect(notAsked.any, isTrue);
    expect(notAsked.notAsked.single.name, 'Linux box');
    expect(
      notAnsweredLine('Linux box'),
      'Linux box did not answer: its harnesses close when it is back, '
      'unless you keep them there.',
    );
    expect(
      ChildrenAnswer.fromJson({
        'here': 0,
        'away': <Object>[],
        'notAsked': <Object>[],
      })!.any,
      isFalse,
    );
    expect(ChildrenAnswer.fromJson({'here': '2'}), isNull);
    // `more` is absent or a boolean; anything else is no answer.
    expect(
      ChildrenAnswer.fromJson({
        'here': 0,
        'away': [
          {...computer('m2', 'Mac Studio', 64), 'more': 'yes'},
        ],
        'notAsked': <Object>[],
      }),
      isNull,
    );
  });

  test('an older computer (UNKNOWN_ACTION) gives null, logged as children ask: '
      'old', () async {
    final app = await rig();
    app.conn('m').answers['agent_messages'] = (_) =>
        throw refusal('UNKNOWN_ACTION');

    expect(await app.app.childrenOf('m', ['lead']), isNull);
    expect(log.lines, ['warn close children ask: old']);
  });

  test('a guest on a shared computer (GUEST_NOT_ALLOWED) gives null, logged '
      'as children ask: guest', () async {
    final app = await rig();
    app.conn('m').answers['agent_messages'] = (_) =>
        throw refusal('GUEST_NOT_ALLOWED');

    expect(await app.app.childrenOf('m', ['lead']), isNull);
    expect(log.lines, ['warn close children ask: guest']);
  });

  test('MESSAGES_UNAVAILABLE, no answer in 15 s or another error gives an '
      'unchecked answer, logged by kind', () async {
    final app = await rig();
    final conn = app.conn('m');
    final failures = <String, Map<String, dynamic> Function(Object?)>{
      'unavailable': (_) => throw refusal('MESSAGES_UNAVAILABLE'),
      'timeout': (_) => throw const WsRequestTimeout('agent_messages'),
      'error': (_) => throw refusal('OWNER_REQUIRED'),
    };
    for (final MapEntry(key: kind, value: fail) in failures.entries) {
      log.lines.clear();
      conn.answers['agent_messages'] = fail;

      final answer = (await app.app.childrenOf('m', ['lead']))!;

      expect(answer.unchecked, isTrue, reason: kind);
      expect(answer.any, isTrue, reason: kind);
      expect(
        childrenLine(answer, parents: 'MacBook'),
        'Could not check what it started.',
      );
      expect(log.lines, ['warn close children ask: $kind']);
    }

    log.lines.clear();
    conn.answers['agent_messages'] = (_) => {'here': 'two'};
    expect((await app.app.childrenOf('m', ['lead']))!.unchecked, isTrue);
    expect(log.lines, ['warn close children ask: error']);
  });

  test('keepChildren names the computers that did not keep them', () async {
    final app = await rig();
    final conn = app.conn('m');
    conn.answers['agent_messages'] = (_) => {
      'notKept': [
        {'machineId': 'm2', 'name': 'Mac Studio'},
      ],
    };

    final kept = await app.app.keepChildren('m', ['lead']);
    expect(kept.error, isNull);
    expect(kept.notKept, ['Mac Studio']);

    final all = await app.app.keepChildren('m', ['lead'], keep: false);
    expect(all.error, isNull);
    expect(conn.payloadsOf('agent_messages'), [
      {
        'action': 'keep_children',
        'agentIds': ['lead'],
      },
      {
        'action': 'keep_children',
        'agentIds': ['lead'],
        'keep': false,
      },
    ]);
    expect(conn.timeouts['agent_messages'], const Duration(seconds: 15));

    conn.answers['agent_messages'] = (_) =>
        throw refusal('MESSAGES_UNAVAILABLE');
    final failed = await app.app.keepChildren('m', ['lead']);
    expect(failed.error, 'Could not keep its harnesses. Nothing was closed.');
    expect(failed.notKept, isEmpty);
    expect(log.lines, ['warn close children ask: unavailable']);

    // A computer it names is read as the children answer's are: one with no machineId is no
    // answer.
    log.lines.clear();
    conn.answers['agent_messages'] = (_) => {
      'notKept': [
        {'name': 'Mac Studio'},
      ],
    };
    final unread = await app.app.keepChildren('m', ['lead']);
    expect(unread.error, 'Could not keep its harnesses. Nothing was closed.');
    expect(log.lines, ['warn close children ask: error']);
  });
}

/// The `close` lines only: the app's start logs its own.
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
    if (category == 'close') lines.add('${level.name} $category $message');
  }
}
