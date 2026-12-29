import 'dart:async';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_transcript.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/state/app_state.dart';

import '../viewer_app_fixture.dart';

/// The chats hear that their line to the computer ended as it ends, whichever way: what is said from then on is never
/// sent, and one that isn't told would miss it for good. One opened since misses nothing, and is read once (#6179).
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  /// How a line ends, and what is said of the next one.
  final ways = <(String, _Way, List<ConnectionStatus>)>[
    (
      'its socket closed',
      (phone) => phone.status(ConnectionStatus.reconnecting),
      [ConnectionStatus.connected],
    ),
    (
      'it was given back, to be linked anew',
      (phone) => phone.status(ConnectionStatus.disconnected),
      [ConnectionStatus.connecting, ConnectionStatus.connected],
    ),
    (
      // The old channel may take seconds to close, and only then is it said that it connects
      // (`WsConn.forceReconnect`).
      'the app dials it anew',
      (phone) => phone.dialsAnew(),
      [ConnectionStatus.connecting, ConnectionStatus.connected],
    ),
    (
      'another was taken in its place, and nobody said that it ended',
      (phone) => phone.status(ConnectionStatus.connecting),
      [ConnectionStatus.connected],
    ),
  ];

  for (final (name, ends, next) in ways) {
    test('$name: a chat hears it then, and one opened since is read once', () {
      _onPhone((phone) {
        final chat = phone.opens('a');
        expect(chat.behind, isFalse);
        ends(phone);
        expect(chat.behind, isTrue);

        final page = phone.holds('session_get');
        final since = phone.opens('b');
        next.forEach(phone.status);
        page.single.complete(_page);
        phone.async.flushMicrotasks();
        expect(since.load, ChatLoad.loaded);
        expect(since.behind, isFalse);
        expect(chat.behind, isTrue, reason: 'nobody read it yet');
      });
    });
  }

  // Not the last: the one given back is heard no more once another is taken (`WsPool.connFor`).
  for (final (name, ends, next) in ways.take(3)) {
    test('$name: a turn it still brings, whose end may never be told, is not '
        'under way on the next', () {
      _onPhone((phone) {
        final chat = phone.opens('a');
        ends(phone);
        phone.says('turn_started');
        next.forEach(phone.status);
        expect(chat.inTurn, isFalse);
      });
    });
  }

  test('a chat whose first read went with a dial that failed goes on loading, '
      'and is owed on the next line', () {
    _onPhone((phone) {
      phone.status(ConnectionStatus.reconnecting);
      final page = phone.holds('session_get');
      final chat = phone.opens('b');
      page.single.completeError(StateError('WS disconnected'));
      phone.status(ConnectionStatus.reconnecting);
      expect(chat.load, ChatLoad.loading);

      phone.status(ConnectionStatus.connected);
      phone.async.elapse(ChatConversation.tryAgainAfter);
      expect(chat.owesRead, isTrue);
    });
  });

  for (final (name, ends) in <(String, _Way)>[
    (
      'its computer went off, on a line that stays',
      (phone) => phone.says('node_status', {'online': false}),
    ),
    (
      'its computer left the account',
      (phone) {
        phone.rig.api.onMachines = () async => const [];
        unawaited(phone.app.refreshMachines());
        phone.async.flushMicrotasks();
      },
    ),
    (
      'a select was refused, which sets its status alone, and then its socket closed',
      (phone) => phone
        ..says('machine_select_error', {'error': 'NOT_FOUND'})
        ..status(ConnectionStatus.reconnecting),
    ),
    (
      'another is up in its place, and nobody said that it ended',
      (phone) => phone.status(ConnectionStatus.connected),
    ),
  ]) {
    test('$name: a chat hears it then', () {
      _onPhone((phone) {
        final chat = phone.opens('a');
        expect(chat.behind, isFalse);
        ends(phone);
        expect(chat.behind, isTrue);
      });
    });
  }
}

typedef _Way = void Function(_Phone phone);

const _page = <String, dynamic>{'events': <Object>[], 'hasMore': false};

/// [body] with a signed-in phone whose computer `m` is connected and runs agents `a` and `b`, which rest.
void _onPhone(void Function(_Phone phone) body) => fakeAsync((async) {
  final rig = viewerApp();
  final line = rig.conns['m'] = _Line();
  line.answers
    ..['terminal_capabilities'] = ((_) => capabilities())
    ..['session_get'] = ((_) => _page)
    ..['agents_list'] = (_) => {
      'agents': [
        for (final id in ['a', 'b'])
          agentJson(
            id,
            sessionId: 'session-$id',
            extra: {
              'activity': {'state': 'idle'},
            },
          ),
      ],
    };
  rig.api.onMachines = () async => [remoteMachine('m')];
  unawaited(rig.app.bootstrap());
  async.flushMicrotasks();
  final phone = _Phone(async, rig)..status(ConnectionStatus.connected);
  body(phone);
  rig.app.dispose();
});

/// A computer's socket that may dial again, which is never done.
class _Line extends ScriptedConn {
  @override
  bool get canForceReconnect => true;
}

class _Phone {
  _Phone(this.async, this.rig);

  final FakeAsync async;
  final ViewerRig rig;

  AppNotifier get app => rig.app;

  void status(ConnectionStatus status) {
    app.connectionStatusForTest('m', status);
    async.flushMicrotasks();
  }

  ChatConversation opens(String agentId) {
    final chat = app.chatConversations.open('m', agentId, 'session-$agentId');
    async.flushMicrotasks();
    return chat;
  }

  /// A terminal that hears nothing any more has its line dialled anew.
  void dialsAnew() {
    unawaited(app.selectAgent('m', 'a'));
    async.flushMicrotasks();
    expect(
      app.paneOfAgent('m', 'a')!.session!.onTransportSilent!(),
      isTrue,
      reason: 'it is dialled',
    );
    async.flushMicrotasks();
    expect(rig.conns['m']!.redials, 1);
  }

  /// Each [type] from now on waits for the test's own answer.
  List<Completer<Map<String, dynamic>>> holds(String type) {
    final asked = <Completer<Map<String, dynamic>>>[];
    rig.conns['m']!.answers[type] = (_) {
      asked.add(Completer());
      return asked.last.future;
    };
    return asked;
  }

  void says(String type, [Map<String, dynamic> payload = const {}]) {
    unawaited(
      push(rig, 'm', type, {
        'agentId': 'a',
        'sessionId': 'session-a',
        ...payload,
      }),
    );
    async.flushMicrotasks();
  }
}
