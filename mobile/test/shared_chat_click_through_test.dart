import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_composer.dart';
import 'package:harness_mobile/chat/chat_view.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/phone/terminal_action_column.dart';
import 'package:harness_mobile/phone/terminal_input_dock.dart';
import 'package:harness_mobile/sharing/shared_window.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';
import 'package:harness_mobile/ws/ws_conn.dart' show WsRequestFailure;
import 'package:xterm/xterm.dart' show TerminalView;

import 'sharing/fake_shared_dial.dart' as shared;
import 'sharing/shared_tab_fixture.dart';
import 'voice_fakes.dart' show MemoryKeyValueStore;

/// Another account's agent shown as chat on the phone, clicked through as a person does, for both
/// grants (#5676): the phone shell over the real API client and an in-process backend, the
/// account's own computer `m` carrying the window to the owner's agent (Task 7's fake dial), the
/// owner's terminal and chat answering behind it.
///
/// Pat signs in on this phone, his own computer `m` running `Notes`. Ann shares her tab "Launch"
/// with him: on her computer `om`, `Fix login` (Can control) and `Plan launch` (Can view).
void main() {
  // Show chat is remembered per agent: in memory here, and back to the terminal after each test.
  setUp(() => chatViewStore.storageForTest = MemoryKeyValueStore());
  tearDown(() async {
    await chatViewStore.setShowsChat('om', 'x', false);
    await chatViewStore.setShowsChat('om', 'y', false);
  });

  final phone = SharedTabPhone();

  List<shared.ScriptedRequest> asked(shared.ScriptedConn conn, String type) => [
    for (final request in conn.requests)
      if (request.type == type) request,
  ];

  TerminalSession session(String agentId) =>
      phone.rig.app.paneOfAgent('om', agentId)!.session!;

  Map<String, dynamic> chatEvent(
    String type, [
    Map<String, dynamic> payload = const {},
  ]) => {'type': type, 'payload': payload};

  /// `Show chat` tapped in the sheet: the chat asks its read on the window.
  Future<shared.ScriptedRequest> tapShowChat(WidgetTester tester) async {
    await openSheet(tester);
    await tester.tap(find.text('Show chat'));
    // Not settled: the chat's spinner turns until its read is answered.
    await tester.pump(const Duration(milliseconds: 500));
    return asked(phone.windows.last, 'observer_chat_read').single;
  }

  /// `Show chat`, and the owner's answer to its read: the turn since the grant began.
  Future<void> showChat(WidgetTester tester) async {
    final read = await tapShowChat(tester);
    read.answer.complete({
      'requestId': 'r1',
      'events': [
        chatEvent('user_message', {'content': 'fix the build'}),
        chatEvent('text_delta', {'content': 'Done.'}),
      ],
      'more': false,
    });
    await tester.pump();
  }

  Finder composerField() => find.descendant(
    of: find.byType(ChatComposer),
    matching: find.byType(TextField),
  );

  String composerText(WidgetTester tester) =>
      tester.widget<TextField>(composerField()).controller!.text;

  testWidgets('Can control: read the chat, follow it live, send once in '
      'control; a refusal keeps the words; write taken back takes the '
      'composer', (tester) async {
    await phone.launch(tester);
    await phone.openShared(tester, 'Fix login');
    final window = phone.windows.single;
    // Ann's Mac holds the terminal: this phone watches until it sends.
    await phone.ownerAnswers(
      tester,
      watching: true,
      heldBy: {'kind': 'desktop', 'name': 'Ann Mac'},
    );

    await showChat(tester);
    expect(asked(window, 'observer_chat_read').single.payload, {
      'agentId': 'x',
    });
    expect(find.byType(ChatTranscriptView), findsOneWidget);
    expect(find.text('fix the build'), findsOneWidget);
    expect(find.text('Done.'), findsOneWidget);

    // The owner's agent runs a tool and answers: both land live.
    unawaited(
      window.event('observer_chat_events', {
        'agentId': 'x',
        'events': [
          chatEvent('tool_start', {
            'id': 't1',
            'tool': 'Bash',
            'input': 'npm test',
          }),
          chatEvent('tool_end', {'id': 't1', 'tool': 'Bash', 'isError': false}),
          chatEvent('text_delta', {'content': 'All green.'}),
        ],
      }),
    );
    await tester.pump();
    expect(find.text('Bash'), findsOneWidget);
    expect(find.text('npm test'), findsOneWidget);
    expect(find.text('All green.'), findsOneWidget);

    // A message: the phone takes the terminal first, as a typed key needs.
    final opens = opensOf(window).length;
    await tester.enterText(composerField(), 'ship it');
    await tester.pump();
    await tester.tap(find.byTooltip('Send'));
    await tester.pump();
    expect(opensOf(window), hasLength(opens + 1));
    expect(opensOf(window).last['takeover'], isTrue);
    expect(asked(window, 'observer_chat_send'), isEmpty);
    await phone.ownerAnswers(tester);
    expect(session('x').acceptsInput, isTrue);
    await tester.pump(const Duration(milliseconds: 200));

    expect(asked(window, 'observer_chat_send').single.payload, {
      'agentId': 'x',
      'content': 'ship it',
    });
    asked(
      window,
      'observer_chat_send',
    ).single.answer.complete({'requestId': 'r2', 'ok': true});
    await tester.pump();
    expect(composerText(tester), isEmpty);
    // The chat's send, never keys typed into the terminal.
    expect(window.bytes, isEmpty);

    // Refused by the owner: its words flash, and the message stays to send again.
    await tester.enterText(composerField(), 'again');
    await tester.pump();
    await tester.tap(find.byTooltip('Send'));
    await tester.pump();
    asked(window, 'observer_chat_send').last.answer.completeError(
      WsRequestFailure(
        responseType: 'observer_chat_send_result',
        code: 'VIEW_ONLY',
      ),
    );
    await tester.pump();
    expect(find.text('✗ View only'), findsOneWidget);
    expect(composerText(tester), 'again');

    // Ann takes Can control back: nothing to type with, and the chat stays.
    unawaited(window.event('terminal_closed', {'code': 'WRITE_REMOVED'}));
    await tester.pump();
    await phone.ownerAnswers(tester, readOnly: true);
    await tester.pump(const Duration(seconds: 2));
    expect(find.byType(ChatComposer), findsNothing);
    expect(find.byType(ChatTranscriptView), findsOneWidget);
    for (final row in ['fix the build', 'Done.', 'npm test', 'All green.']) {
      expect(find.text(row), findsOneWidget, reason: row);
    }
    await phone.shutDown(tester);
  });

  testWidgets('Can view: the chat to read, nothing to type or speak with; a '
      'question read only, answered in the terminal', (tester) async {
    await phone.launch(tester);
    await phone.openShared(tester, 'Plan launch', relayRead: true);
    final window = phone.windows.single;
    await phone.ownerAnswers(tester, readOnly: true, screen: question);

    await showChat(tester);
    expect(asked(window, 'observer_chat_read').single.payload, {
      'agentId': 'y',
    });
    expect(find.text('fix the build'), findsOneWidget);
    expect(find.text('Done.'), findsOneWidget);
    expect(find.byType(ChatComposer), findsNothing);
    expect(find.byTooltip('Send'), findsNothing);
    expect(find.byTooltip('Stop'), findsNothing);
    expect(find.byType(TerminalInputDock), findsNothing);
    expect(find.byType(TerminalActionColumn), findsNothing);

    // The watcher reads the question off the screen once its output settles.
    await tester.pump(const Duration(milliseconds: 300));
    expect(find.text('Do you want to proceed?'), findsOneWidget);
    expect(find.text('1. Yes'), findsNothing);
    await tester.tap(find.text('Answer in terminal'));
    await tester.pump(const Duration(milliseconds: 500));
    expect(find.byType(ChatTranscriptView), findsNothing);
    expect(find.byType(TerminalView), findsWidgets);
    expect(tester.testTextInput.hasAnyClients, isFalse);
    expect(window.bytes, isEmpty);
    await phone.shutDown(tester);
  });

  testWidgets('access removed: its words take the chat\'s place, and the '
      'conversation is let go of', (tester) async {
    await phone.launch(tester);
    await phone.openShared(tester, 'Fix login');
    final window = phone.windows.single;
    await phone.ownerAnswers(tester);
    await showChat(tester);
    final chat = phone.rig.app.chatConversations.sharedOf('om', 'x')!;
    expect(chat.items, isNotEmpty);

    unawaited(window.event(sharedWindowClosed, {'code': 'ACCESS_REMOVED'}));
    await tester.pump();

    expect(
      find.descendant(
        of: find.byType(ChatNotice),
        matching: find.text('Access removed'),
      ),
      findsOneWidget,
    );
    expect(find.byType(ChatTranscriptView), findsNothing);
    expect(find.text('fix the build'), findsNothing);
    expect(find.byType(ChatComposer), findsNothing);
    expect(phone.rig.app.chatConversations.sharedOf('om', 'x'), isNull);
    expect(chat.items, isEmpty);
    await phone.shutDown(tester);
  });

  testWidgets(
    'an owner on an older Harness: the chat says to update it, offers '
    'nothing to type, and the terminal is still offered',
    (tester) async {
      await phone.launch(tester);
      await phone.openShared(tester, 'Fix login');
      await phone.ownerAnswers(tester);

      final read = await tapShowChat(tester);
      read.answer.completeError(
        WsRequestFailure(
          responseType: 'observer_chat_read_result',
          code: 'UNSUPPORTED',
        ),
      );
      await tester.pump();
      expect(
        find.text("Update Harness on the owner's computer"),
        findsOneWidget,
      );
      expect(find.text('Retry'), findsNothing);
      // Can control, yet a message could not go either: no composer under the notice.
      expect(find.byType(ChatComposer), findsNothing);

      await openSheet(tester);
      expect(find.text('Show terminal'), findsOneWidget);
      await phone.shutDown(tester);
    },
  );

  // One Harness, every computer (AGENTS.md 14): Pat reaches Ann's agent through whichever of his own
  // computers is on, and its Chat through one that can pass it. Pat Mac is listed first.
  const twoComputers = {'m': 'Pat Mac', 'm2': 'Pat Studio'};

  /// `Show chat` tapped where nothing is asked: the notice, once the sheet is gone.
  Future<void> showUnavailableChat(WidgetTester tester) async {
    await openSheet(tester);
    await tester.tap(find.text('Show chat'));
    await frames(tester);
  }

  for (final older in ['m', 'm2']) {
    testWidgets('two of the person\'s computers, $older from before shared '
        'chat: Chat goes through the other, whichever comes first', (
      tester,
    ) async {
      await phone.launch(tester, computers: twoComputers);
      await phone.openShared(
        tester,
        'Fix login',
        chat: older == 'm' ? null : true,
      );
      if (older == 'm') {
        // Let go before it carries anything, for the other, which may pass Chat.
        expect(phone.dial.dialled, ['m', 'm2']);
        expect(phone.windows.first.closed, isTrue);
        await phone.carried(tester);
      }
      // One that passes Chat is kept at once: no other is opened.
      expect(phone.dial.dialled, older == 'm' ? ['m', 'm2'] : ['m']);
      await phone.ownerAnswers(tester);

      await showChat(tester);
      expect(find.text('fix the build'), findsOneWidget);
      expect(find.text('Done.'), findsOneWidget);
      expect(find.byType(ChatComposer), findsOneWidget);
      await phone.shutDown(tester);
    });
  }

  testWidgets('every one of the person\'s computers from before shared chat: '
      'the last to open carries the terminal, and Chat names it', (
    tester,
  ) async {
    await phone.launch(tester, computers: twoComputers);
    await phone.openShared(tester, 'Fix login', chat: null);
    expect(phone.dial.dialled, ['m', 'm2']);
    await phone.carried(tester, chat: null);
    expect(phone.dial.dialled, ['m', 'm2']);
    await phone.ownerAnswers(tester);
    expect(find.byType(TerminalView), findsWidgets);

    await showUnavailableChat(tester);
    expect(find.text('Update Harness on Pat Studio'), findsOneWidget);
    expect(asked(phone.windows.last, 'observer_chat_read'), isEmpty);
    expect(find.text('Retry'), findsNothing);
    expect(find.byType(ChatComposer), findsNothing);

    // Gone from the machine list while it carries the window, which opens again there: no name to
    // give it.
    phone.backend.routes['/api/machines'] = () async => {
      'machines': [
        {
          'machineId': 'm',
          'authMode': 'remote',
          'name': 'Pat Mac',
          'status': 'online',
        },
      ],
    };
    unawaited(phone.rig.app.refreshMachines());
    await flush(tester);
    phone.windows.last.lose();
    await tester.pump();
    await phone.carried(tester, chat: null);
    await frames(tester);
    expect(phone.dial.dialled, ['m', 'm2']);
    expect(find.text('Update Harness on your computer'), findsOneWidget);

    // The terminal is still there to show.
    await phone.ownerAnswers(tester);
    await openSheet(tester);
    expect(find.text('Show terminal'), findsOneWidget);
    await phone.shutDown(tester);
  });

  testWidgets('a computer that passes Chat for an owner\'s computer that '
      'cannot: Chat says to update the owner\'s', (tester) async {
    await phone.launch(tester, computers: twoComputers);
    await phone.openShared(tester, 'Fix login', chat: false);
    // It speaks for the owner: no other is opened.
    expect(phone.dial.dialled, ['m']);
    await phone.ownerAnswers(tester);

    await showUnavailableChat(tester);
    expect(find.text("Update Harness on the owner's computer"), findsOneWidget);
    expect(asked(phone.windows.last, 'observer_chat_read'), isEmpty);
    expect(find.byType(ChatComposer), findsNothing);
    await phone.shutDown(tester);
  });
}
