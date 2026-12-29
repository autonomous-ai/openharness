import 'dart:async';

import 'package:fake_async/fake_async.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_transcript.dart';
import 'package:harness_mobile/chat/chat_view.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/sharing/shared_window.dart';
import 'package:harness_mobile/state/terminal_pane.dart';
import 'package:harness_mobile/ws/ws_conn.dart';

import 'sharing/fake_shared_dial.dart' as shared;
import 'sharing/shared_tab_fixture.dart' show SharedTabPhone, frames;
import 'viewer_app_fixture.dart';
import 'voice_fakes.dart' show MemoryKeyValueStore;

/// A shared agent's Chat on the phone (#5676), as the app holds it: read and sent through the pane's
/// window, never the owner's machine; its live events into the chat and never the terminal; and its
/// rows let go of at once when the window goes (revoke, the share gone, a fifth window, sign-out),
/// written nowhere.
void main() {
  // Pat signs in on this phone, with his own computer `m`. Ann shares harnesses on her computer
  // `om` with him.
  Map<String, Object?> grant(
    String agentId, {
    String permission = 'write',
    String engine = 'claude',
  }) => {
    'id': 'grant-$agentId',
    'agentId': agentId,
    'name': 'Fix $agentId',
    'engine': engine,
    'expiresAt': '2027-01-15T00:00:00.000Z',
    'permission': permission,
  };

  Machine annMac(List<Map<String, Object?>> grants) => Machine.fromJson({
    'machineId': 'om',
    'name': 'Ann Mac',
    'authMode': 'remote',
    'status': 'running',
    'shared': true,
    'ownerName': 'Ann',
    'shares': grants,
  });

  /// Every connection a window dialled, in order.
  late List<shared.ScriptedConn> windows;

  ViewerRig phone(
    FakeAsync async, {
    required List<Map<String, Object?>> grants,
    MemoryKeyValueStore? storage,
  }) {
    final dial = shared.FakeSharedDial();
    windows = [];
    final rig = viewerApp(
      storage: storage,
      sharedWindowDial:
          (
            machineId, {
            required onEvent,
            required onStatus,
            required onBinary,
          }) {
            final conn = dial(
              machineId,
              onEvent: onEvent,
              onStatus: onStatus,
              onBinary: onBinary,
            );
            windows.add(conn as shared.ScriptedConn);
            return conn;
          },
    );
    rig.app
      ..deafMachineListInterval = const Duration(days: 1)
      ..asleepMachineListInterval = const Duration(days: 1)
      ..asleepMachinesListInterval = const Duration(days: 1)
      ..noMachineListInterval = const Duration(days: 1);
    rig.api.onMachines = () async => [remoteMachine('m')];
    rig.api.onShares = () async => [annMac(grants)];
    rig.conn('m').answers['agents_list'] = (_) => {
      'agents': [agentJson('a')],
    };
    rig.conn('m').answers['terminal_capabilities'] = (_) => capabilities();
    unawaited(rig.app.bootstrap());
    async.flushMicrotasks();
    rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
    async.flushMicrotasks();
    return rig;
  }

  /// A person opens [agentId]: its window's computer comes up and opens the share, [chat] whether
  /// it passes the agent's chat, null for a computer from before shared chat.
  TerminalPane openShared(
    ViewerRig rig,
    FakeAsync async, {
    String agentId = 'x',
    bool readOnly = false,
    bool? chat = true,
  }) {
    unawaited(rig.app.selectAgent('om', agentId));
    async.flushMicrotasks();
    windows.last.up();
    async.flushMicrotasks();
    windows.last.answer(readOnly: readOnly, chat: chat);
    async.flushMicrotasks();
    return rig.app.paneOfAgent('om', agentId)!;
  }

  Map<String, dynamic> event(String type, [Map<String, dynamic>? payload]) => {
    'type': type,
    'payload': payload ?? <String, dynamic>{},
  };

  final page = [
    event('user_message', {'content': 'fix the build'}),
    event('text_delta', {'content': 'Done.'}),
  ];

  List<shared.ScriptedRequest> asked(shared.ScriptedConn conn, String type) => [
    for (final request in conn.requests)
      if (request.type == type) request,
  ];

  /// [conn]'s last chat read, answered with [events].
  void answerRead(
    FakeAsync async,
    shared.ScriptedConn conn,
    List<Map<String, dynamic>> events, {
    bool more = false,
    String? before,
  }) {
    asked(conn, 'observer_chat_read').last.answer.complete({
      'requestId': 'r1',
      'events': events,
      'more': more,
      'before': ?before,
    });
    async.flushMicrotasks();
  }

  /// [conn]'s last request of [type] refused with [code].
  void refuse(
    FakeAsync async,
    shared.ScriptedConn conn,
    String type,
    String code,
  ) {
    asked(conn, type).last.answer.completeError(
      WsRequestFailure(responseType: '${type}_result', code: code),
    );
    async.flushMicrotasks();
  }

  List<String> rows(ChatConversation chat) => [
    for (final item in chat.items) item.text,
  ];

  test('a read: asked on the window for the agent alone, a page lands as rows, written nowhere', () {
    fakeAsync((async) {
      final storage = MemoryKeyValueStore();
      final rig = phone(async, grants: [grant('x')], storage: storage);
      final pane = openShared(rig, async);
      final window = windows.single;

      final chat = rig.app.sharedChat(pane)!;
      async.flushMicrotasks();
      // WsConn adds the requestId; nothing else rides with the agent's id on the first read.
      expect(asked(window, 'observer_chat_read').single.payload, {
        'agentId': 'x',
      });
      // The owner's machine is never dialled for it.
      expect(rig.conns.keys, isNot(contains('om')));

      answerRead(async, window, page, more: true, before: 'c1');
      expect(chat.load, ChatLoad.loaded);
      expect(rows(chat), ['fix the build', 'Done.']);
      expect(chat.hasMore, isTrue);
      expect(chat.streamsText, isFalse);

      // Asked again on the next build: the same conversation, and no second read.
      expect(rig.app.sharedChat(pane), same(chat));
      async.flushMicrotasks();
      expect(asked(window, 'observer_chat_read'), hasLength(1));

      // Scrolled to the top: the page before the cursor the owner handed back.
      unawaited(chat.loadOlder());
      async.flushMicrotasks();
      expect(asked(window, 'observer_chat_read').last.payload, {
        'agentId': 'x',
        'before': 'c1',
      });
      answerRead(async, window, [
        event('user_message', {'content': 'run the tests'}),
      ]);
      expect(rows(chat), ['run the tests', 'fix the build', 'Done.']);
      expect(chat.hasMore, isFalse);

      unawaited(rig.app.flushPaneLayout());
      async.flushMicrotasks();
      final written = storage.values.values.join('\n');
      for (final words in ['fix the build', 'Done.', 'run the tests']) {
        expect(written, isNot(contains(words)));
      }
      rig.app.dispose();
    });
  });

  test('live events: into the agent\'s chat, never its terminal, never another agent\'s', () {
    fakeAsync((async) {
      final rig = phone(async, grants: [grant('x'), grant('y')]);
      final pane = openShared(rig, async);
      final window = windows.single;
      final session = pane.session!;
      var terminalHeard = 0;
      session.addListener(() => terminalHeard++);

      final chat = rig.app.sharedChat(pane)!;
      async.flushMicrotasks();
      answerRead(async, window, page);

      unawaited(
        window.event('observer_chat_events', {
          'agentId': 'x',
          'events': [
            event('turn_started'),
            event('tool_start', {
              'id': 't1',
              'tool': 'Bash',
              'input': 'npm test',
            }),
            event('tool_end', {'id': 't1', 'tool': 'Bash', 'isError': false}),
            event('text_delta', {'content': 'All green.'}),
          ],
        }),
      );
      async.flushMicrotasks();
      expect(rows(chat), ['fix the build', 'Done.', 'npm test', 'All green.']);
      expect(chat.working, isTrue);

      // Another agent's events on this window reach nothing.
      unawaited(
        window.event('observer_chat_events', {
          'agentId': 'y',
          'events': [
            event('text_delta', {'content': 'not yours'}),
          ],
        }),
      );
      async.flushMicrotasks();
      expect(rows(chat), ['fix the build', 'Done.', 'npm test', 'All green.']);

      unawaited(
        window.event('observer_chat_events', {
          'agentId': 'x',
          'events': [event('turn_ended')],
        }),
      );
      async.flushMicrotasks();
      expect(chat.working, isFalse);
      expect(terminalHeard, 0);
      expect(pane.session, same(session));
      rig.app.dispose();
    });
  });

  group('gone: the rows are let go of at once', () {
    /// [pane]'s chat, read with [page].
    ChatConversation readChat(
      ViewerRig rig,
      FakeAsync async,
      TerminalPane pane,
      shared.ScriptedConn window,
    ) {
      final chat = rig.app.sharedChat(pane)!;
      async.flushMicrotasks();
      answerRead(async, window, page);
      expect(rows(chat), ['fix the build', 'Done.']);
      return chat;
    }

    void expectGone(ViewerRig rig, TerminalPane pane, ChatConversation chat) {
      expect(chat.items, isEmpty);
      expect(chat.load, ChatLoad.idle);
      expect(rig.app.chatConversations.sharedOf('om', pane.agentId!), isNull);
      expect(rig.app.sharedChat(pane), isNull);
    }

    test('Access removed', () {
      fakeAsync((async) {
        final rig = phone(async, grants: [grant('x')]);
        final pane = openShared(rig, async);
        final window = windows.single;
        final chat = readChat(rig, async, pane, window);

        unawaited(window.event(sharedWindowClosed, {'code': 'ACCESS_REMOVED'}));
        async.flushMicrotasks();
        expect(rig.app.sharedWindowStatus(pane), SharedWindowStatus.ended);
        expectGone(rig, pane, chat);

        // An event that was already on its way lands nowhere.
        rig.app.chatConversations.ingestShared('om', 'x', [
          event('text_delta', {'content': 'late'}),
        ]);
        expect(chat.items, isEmpty);
        rig.app.dispose();
      });
    });

    test('the share gone from the shares', () {
      fakeAsync((async) {
        final rig = phone(async, grants: [grant('x'), grant('y')]);
        final pane = openShared(rig, async);
        final chat = readChat(rig, async, pane, windows.single);

        rig.api.onShares = () async => [
          annMac([grant('y')]),
        ];
        unawaited(rig.app.refreshMachines());
        async.flushMicrotasks();
        expect(rig.app.sharedWindowStatus(pane), SharedWindowStatus.ended);
        expectGone(rig, pane, chat);
        rig.app.dispose();
      });
    });

    test('a fifth window evicts the first', () {
      fakeAsync((async) {
        final ids = ['x1', 'x2', 'x3', 'x4', 'x5'];
        final rig = phone(async, grants: [for (final id in ids) grant(id)]);
        final first = openShared(rig, async, agentId: 'x1');
        final chat = readChat(rig, async, first, windows.single);
        for (final id in ids.skip(1)) {
          openShared(rig, async, agentId: id);
        }
        expect(windows.first.closed, isTrue);
        expectGone(rig, first, chat);
        rig.app.dispose();
      });
    });

    test('the pane closed', () {
      fakeAsync((async) {
        final rig = phone(async, grants: [grant('x')]);
        final pane = openShared(rig, async);
        final chat = readChat(rig, async, pane, windows.single);

        unawaited(rig.app.closePane(pane.id));
        async.flushMicrotasks();
        expectGone(rig, pane, chat);
        rig.app.dispose();
      });
    });

    test('sign-out', () {
      fakeAsync((async) {
        final rig = phone(async, grants: [grant('x')]);
        final pane = openShared(rig, async);
        final chat = readChat(rig, async, pane, windows.single);

        unawaited(rig.app.logout());
        async.elapse(const Duration(seconds: 10));
        expectGone(rig, pane, chat);
        rig.app.dispose();
      });
    });
  });

  // UNSUPPORTED: the carrying computer's word for an owner's computer from before shared chat.
  test(
    'a read refused UNSUPPORTED is unavailable; any other refusal failed',
    () {
      fakeAsync((async) {
        final rig = phone(async, grants: [grant('x'), grant('y'), grant('z')]);
        final codes = {
          'x': 'UNSUPPORTED',
          'y': 'VIEW_ONLY',
          'z': 'NOT_ALLOWED',
        };
        final chats = <String, ChatConversation>{};
        for (final MapEntry(key: agentId, value: code) in codes.entries) {
          final pane = openShared(rig, async, agentId: agentId);
          chats[agentId] = rig.app.sharedChat(pane)!;
          async.flushMicrotasks();
          refuse(async, windows.last, 'observer_chat_read', code);
        }
        expect(chats['x']!.load, ChatLoad.unavailable);
        expect(chats['y']!.load, ChatLoad.failed);
        expect(chats['z']!.load, ChatLoad.failed);
        rig.app.dispose();
      });
    },
  );

  test('a carrying computer that does not say it passes chat is not asked: '
      'unavailable at once, nothing sent, until one that does carries it', () {
    fakeAsync((async) {
      final rig = phone(async, grants: [grant('x')]);
      final pane = openShared(rig, async, chat: null);
      final window = windows.single;
      final chat = rig.app.sharedChat(pane)!;
      async.flushMicrotasks();
      expect(chat.load, ChatLoad.unavailable);
      expect(asked(window, 'observer_chat_read'), isEmpty);
      String? sent = 'unanswered';
      unawaited(
        rig.app.sendSharedChat(pane, 'ship it').then((words) => sent = words),
      );
      async.flushMicrotasks();
      expect(sent, '✗ not sent');
      expect(asked(window, 'observer_chat_send'), isEmpty);

      // Updated, it carries the window again.
      window.lose();
      async.flushMicrotasks();
      window.up();
      async.flushMicrotasks();
      window.answer(readOnly: false);
      async.flushMicrotasks();
      expect(asked(window, 'observer_chat_read').single.payload, {
        'agentId': 'x',
      });
      answerRead(async, window, page);
      expect(rows(chat), ['fix the build', 'Done.']);
      rig.app.dispose();
    });
  });

  test('a send: the trimmed words on the window; ok is sent, each refusal its flash', () {
    fakeAsync((async) {
      final rig = phone(async, grants: [grant('x')]);
      final pane = openShared(rig, async);
      final window = windows.single;

      String? said(void Function() answer, {String text = 'ship it'}) {
        String? result = 'unanswered';
        unawaited(
          rig.app.sendSharedChat(pane, text).then((words) => result = words),
        );
        async.flushMicrotasks();
        answer();
        async.flushMicrotasks();
        return result;
      }

      expect(
        said(() {
          expect(asked(window, 'observer_chat_send').last.payload, {
            'agentId': 'x',
            'content': '  ship it',
          });
          asked(
            window,
            'observer_chat_send',
          ).last.answer.complete({'requestId': 'r', 'ok': true});
        }, text: '  ship it \n'),
        isNull,
      );
      expect(rig.conns.keys, isNot(contains('om')));

      for (final (code, words) in [
        ('VIEW_ONLY', '✗ View only'),
        ('NOT_HELD', '✗ Typing is paused'),
        ('TOO_LARGE', '✗ not sent'),
        ('NOT_ALLOWED', '✗ not sent'),
      ]) {
        expect(
          said(() => refuse(async, window, 'observer_chat_send', code)),
          words,
          reason: code,
        );
      }

      expect(
        said(() => async.elapse(const Duration(seconds: 31))),
        '✗ not sent',
      );

      // The window away: nothing leaves the phone.
      window.lose();
      async.flushMicrotasks();
      final sends = asked(window, 'observer_chat_send').length;
      expect(said(() {}), '✗ not sent');
      expect(asked(window, 'observer_chat_send'), hasLength(sends));
      rig.app.dispose();
    });
  });

  test('no chat and nothing read until its window is live; a read that '
      'failed reads again once it is live again', () {
    fakeAsync((async) {
      final rig = phone(async, grants: [grant('x')]);
      // Asked while the window is still connecting: there is nothing to ask it on yet.
      unawaited(rig.app.selectAgent('om', 'x'));
      async.flushMicrotasks();
      final pane = rig.app.paneOfAgent('om', 'x')!;
      final window = windows.single;
      expect(rig.app.sharedChat(pane), isNull);
      async.flushMicrotasks();
      expect(rig.app.chatConversations.sharedOf('om', 'x'), isNull);
      expect(
        window.requests.where((r) => r.type == 'observer_chat_read'),
        isEmpty,
      );

      window.up();
      async.flushMicrotasks();
      window.answer(readOnly: false);
      async.flushMicrotasks();
      final chat = rig.app.sharedChat(pane)!;
      async.flushMicrotasks();
      expect(asked(window, 'observer_chat_read'), hasLength(1));

      // The window drops with that read out: failed, none shown, and read again once it is live.
      window.lose();
      async.flushMicrotasks();
      expect(chat.load, ChatLoad.failed);
      expect(rig.app.sharedChat(pane), isNull);
      window.up();
      async.flushMicrotasks();
      window.answer(readOnly: false);
      async.flushMicrotasks();
      expect(asked(window, 'observer_chat_read'), hasLength(2));
      answerRead(async, window, page);
      expect(rows(chat), ['fix the build', 'Done.']);
      rig.app.dispose();
    });
  });

  // The guest's computer dropped a page or a push of this window's chat to its budget, and says so
  // at most once a minute: the rows may miss what was dropped, so the newest page is read again.
  test('a gap: the newest page read again, its rows kept until it lands; '
      'another agent\'s gap, or one for a chat not open, reads nothing', () {
    fakeAsync((async) {
      final rig = phone(async, grants: [grant('x'), grant('y')]);
      final pane = openShared(rig, async);
      final window = windows.single;
      final chat = rig.app.sharedChat(pane)!;
      async.flushMicrotasks();
      answerRead(async, window, page, more: true, before: 'c1');

      unawaited(window.event('observer_chat_gap', {'agentId': 'y'}));
      async.flushMicrotasks();
      expect(asked(window, 'observer_chat_read'), hasLength(1));

      // Agent y's pane, its chat never opened.
      openShared(rig, async, agentId: 'y');
      final other = windows.last;
      unawaited(other.event('observer_chat_gap', {'agentId': 'y'}));
      async.flushMicrotasks();
      expect(asked(other, 'observer_chat_read'), isEmpty);
      expect(rig.app.chatConversations.sharedOf('om', 'y'), isNull);

      unawaited(window.event('observer_chat_gap', {'agentId': 'x'}));
      async.flushMicrotasks();
      expect(asked(window, 'observer_chat_read'), hasLength(2));
      expect(asked(window, 'observer_chat_read').last.payload, {
        'agentId': 'x',
      });
      expect(chat.load, ChatLoad.loaded);
      expect(rows(chat), ['fix the build', 'Done.']);

      answerRead(async, window, [
        ...page,
        event('text_delta', {'content': 'Shipped.'}),
      ]);
      expect(rows(chat), ['fix the build', 'Done.', 'Shipped.']);
      expect(chat.hasMore, isFalse);
      rig.app.dispose();
    });
  });

  // Each open of the window is a new observer on the owner's machine: it follows the chat only from
  // a read of its own, and knows only the cursors it handed out itself.
  group('the window open again: the newest page read again', () {
    /// [window] dropped and carried again.
    void reopen(FakeAsync async, shared.ScriptedConn window) {
      window.lose();
      async.flushMicrotasks();
      window.up();
      async.flushMicrotasks();
      window.answer(readOnly: false);
      async.flushMicrotasks();
    }

    test('a loaded chat: asked with no cursor, its rows kept until the page '
        'lands, and the top asked with the new open\'s cursor', () {
      fakeAsync((async) {
        final rig = phone(async, grants: [grant('x')]);
        final pane = openShared(rig, async);
        final window = windows.single;
        final chat = rig.app.sharedChat(pane)!;
        async.flushMicrotasks();
        answerRead(async, window, page, more: true, before: 'c1');

        reopen(async, window);
        expect(asked(window, 'observer_chat_read'), hasLength(2));
        expect(asked(window, 'observer_chat_read').last.payload, {
          'agentId': 'x',
        });
        expect(chat.load, ChatLoad.loaded);
        expect(rows(chat), ['fix the build', 'Done.']);

        answerRead(
          async,
          window,
          [
            ...page,
            event('text_delta', {'content': 'Shipped.'}),
          ],
          more: true,
          before: 'c2',
        );
        expect(rows(chat), ['fix the build', 'Done.', 'Shipped.']);

        unawaited(chat.loadOlder());
        async.flushMicrotasks();
        expect(asked(window, 'observer_chat_read').last.payload, {
          'agentId': 'x',
          'before': 'c2',
        });
        rig.app.dispose();
      });
    });

    test('an unavailable chat: asked again, its owner may have updated', () {
      fakeAsync((async) {
        final rig = phone(async, grants: [grant('x')]);
        final pane = openShared(rig, async);
        final window = windows.single;
        final chat = rig.app.sharedChat(pane)!;
        async.flushMicrotasks();
        refuse(async, window, 'observer_chat_read', 'UNSUPPORTED');
        expect(chat.load, ChatLoad.unavailable);

        reopen(async, window);
        expect(asked(window, 'observer_chat_read'), hasLength(2));
        expect(asked(window, 'observer_chat_read').last.payload, {
          'agentId': 'x',
        });
        answerRead(async, window, page);
        expect(chat.load, ChatLoad.loaded);
        expect(rows(chat), ['fix the build', 'Done.']);
        rig.app.dispose();
      });
    });

    test('write taken back is no new open: nothing read again', () {
      fakeAsync((async) {
        final rig = phone(async, grants: [grant('x')]);
        final pane = openShared(rig, async);
        final window = windows.single;
        final chat = rig.app.sharedChat(pane)!;
        async.flushMicrotasks();
        answerRead(async, window, page);

        unawaited(window.event('terminal_closed', {'code': 'WRITE_REMOVED'}));
        async.flushMicrotasks();
        expect(rig.app.sharedPaneReadOnly(pane), isTrue);
        expect(asked(window, 'observer_chat_read'), hasLength(1));
        expect(rows(chat), ['fix the build', 'Done.']);
        rig.app.dispose();
      });
    });
  });

  // One's own chat reads its newest page again for a tool whose end it was not told (#6163). A guest's copy has each
  // end there is.
  testWidgets("a guest's chat never reads by itself", (tester) async {
    chatViewStore.storageForTest = MemoryKeyValueStore();
    await chatViewStore.setShowsChat('om', 'x', true);
    addTearDown(() => chatViewStore.setShowsChat('om', 'x', false));
    final phone = SharedTabPhone();
    await phone.launch(tester);
    await phone.openShared(tester, 'Fix login');
    await phone.ownerAnswers(tester);
    await tester.pump();
    final window = phone.windows.single;
    asked(window, 'observer_chat_read').single.answer.complete({
      'requestId': 'r1',
      'events': page,
      'more': false,
    });
    await tester.pump();

    unawaited(
      window.event('observer_chat_events', {
        'agentId': 'x',
        'events': [
          event('turn_started'),
          event('tool_start', {'id': 't', 'tool': 'Bash', 'input': 'npm test'}),
          event('turn_ended'),
        ],
      }),
    );
    await frames(tester);
    expect(find.byType(ChatTranscriptView), findsOneWidget);
    expect(find.text('npm test'), findsOneWidget);
    expect(asked(window, 'observer_chat_read'), hasLength(1));
    await phone.shutDown(tester);
  });
}
