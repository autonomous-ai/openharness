import 'dart:async';

import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_view.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/state/app_state.dart';

import '../app_lifecycle_fixture.dart';
import '../phone_edge/edge_fixture.dart';
import '../voice_fakes.dart';
import 'chat_phone.dart';
import 'watch_computer.dart';

/// A chat opened on the phone only watches the computer's terminal (#6210): the open asks to watch, so whoever works
/// at the computer keeps its keys and its size. A computer that can't say so is opened as it always was.
void main() {
  setUp(() => chatViewStore.storageForTest = MemoryKeyValueStore());

  /// The phone of agent `a` on a [WatchComputer].
  ChatPhone phoneOn(
    WidgetTester tester, {
    bool watchingChat = true,
    MemoryKeyValueStore? storage,
  }) => ChatPhone(
    tester,
    line: (answers, respond) => WatchComputer(
      watchingChat: watchingChat,
      answers: answers,
      respond: respond,
    ),
    storage: storage,
  );

  WatchComputer computerOf(ChatPhone phone) => phone.conn as WatchComputer;

  void expectWatched(WatchComputer computer) {
    expect(computer.opened, isNotEmpty);
    for (final open in computer.opened) {
      expect(open['watch'], isTrue, reason: 'an open that does not watch');
    }
    computer.expectLeftAlone();
  }

  testWidgets('a chat opened on the phone watches: no takeover, no resize', (
    tester,
  ) async {
    final phone = phoneOn(tester);
    await phone.openWatched();
    final computer = computerOf(phone);

    expect(find.text('Fix the header'), findsOneWidget);
    await tester.drag(find.byType(ChatTranscriptView), const Offset(0, 300));
    await tester.pump();
    await tester.pump(const Duration(seconds: 10));

    expect(computer.opened.single['watch'], isTrue);
    computer.expectLeftAlone();
    expect(phone.session.watching, isTrue);
    expect(find.text('Take control'), findsNothing);
    expect(find.textContaining('took control of this terminal'), findsNothing);
    await phone.close();
  });

  testWidgets(
    'a swipe onto a chat, a relaunch, and the way back from a pocket watch too',
    (tester) async {
      final storage = MemoryKeyValueStore();
      final first = phoneOn(tester, storage: storage);
      final before = await first.readsComputer();
      // The pager opens the tile a swipe away, then the thumb lands on it.
      unawaited(first.app.warmAgentPane('m', 'a'));
      await tester.pump(const Duration(seconds: 2));
      await frames(tester);
      await first.show();
      unawaited(first.app.selectAgent('m', 'a'));
      await frames(tester);
      expectWatched(before);
      expect(before.opened, hasLength(1), reason: 'the swipe left it alone');
      await first.app.flushPaneLayout();
      await first.close();

      // The relaunch: the tile comes back from the layout, and opens once its computer answers.
      final next = phoneOn(tester, storage: storage);
      await next.app.restorePaneLayoutForTest();
      final computer = await next.readsComputer();
      await tester.pump(const Duration(seconds: 2));
      await frames(tester);
      await next.show();
      unawaited(next.app.selectAgent('m', 'a'));
      await frames(tester);
      expect(computer.opened, hasLength(1));
      expectWatched(computer);

      // A pocket, the lease run out there, and the way back.
      next.app.status = AppStatus.authenticated;
      final shell = ShellLifecycle(next.app);
      addTearDown(shell.dispose);
      lifecycleTo(AppLifecycleState.paused);
      await tester.pump();
      await computer.lapses();
      await tester.pump(const Duration(minutes: 1));
      lifecycleTo(AppLifecycleState.resumed);
      await tester.pump();
      await frames(tester);

      expect(computer.opened, hasLength(2), reason: 'the way back opens it');
      expectWatched(computer);
      expect(next.app.paneOfAgent('m', 'a')!.session!.watching, isTrue);
      await next.close();
    },
  );

  testWidgets(
    'on a computer without watchingChat the chat takes the terminal as today',
    (tester) async {
      final phone = phoneOn(tester, watchingChat: false);
      await phone.openWatched();
      final computer = computerOf(phone);

      expect(computer.opened.first.containsKey('watch'), isFalse);
      expect(phone.app.stateOf('m')!.watchingChatAvailable, isFalse);
      expect(phone.session.acceptsInput, isTrue, reason: 'it holds it');
      await phone.close();
    },
  );

  testWidgets('the next phone watches on a computer that says watchingChat', (
    tester,
  ) async {
    final phone = phoneOn(tester);
    await phone.openWatched();
    final computer = computerOf(phone);

    expect(
      computer.capabilities['features'],
      containsPair('watchingChat', true),
    );
    expect(phone.app.stateOf('m')!.watchingChatAvailable, isTrue);
    expect(phone.app.watchingChat('m', 'a'), isTrue);
    expect(computer.opened.single['watch'], isTrue);
    computer.expectLeftAlone();
    await phone.close();
  });

  // Phone 106 reads only `chatWatches`, which L's computer no longer says, so 106 takes the terminal there as it always
  // did. 106's code is not in this tree: its reading is modelled as its one line, and the next phone is shown to read
  // the old key as nothing.
  testWidgets(
    "phone 106's list of features against L's computer: it takes the terminal",
    (tester) async {
      final lComputer = WatchComputer();
      final lFeatures = lComputer.capabilities['features'] as Map;
      expect(lFeatures.containsKey('chatWatches'), isFalse);
      // 106's reading (app_state.dart on build 106): `features['chatWatches'] == true`.
      expect(lFeatures['chatWatches'] == true, isFalse);

      // The old key alone: the next phone takes the terminal.
      final phone = phoneOn(tester, watchingChat: false);
      (phone.conn as WatchComputer).capabilities['features']['chatWatches'] =
          true;
      await phone.openWatched();
      final computer = computerOf(phone);

      expect(phone.app.stateOf('m')!.watchingChatAvailable, isFalse);
      expect(phone.app.watchingChat('m', 'a'), isFalse);
      expect(computer.opened.first.containsKey('watch'), isFalse);
      expect(phone.session.acceptsInput, isTrue, reason: 'it holds it');
      await phone.close();
    },
  );

  testWidgets(
    'with no capabilities answer the chat takes the terminal as today',
    (tester) async {
      final phone = phoneOn(tester);
      final computer = await phone.readsComputer();
      final machine = phone.app.stateOf('m')!;
      expect(machine.watchingChatAvailable, isTrue);

      computer.capabilitiesUnanswered = true;
      await phone.readsComputer();
      expect(machine.watchingChatAvailable, isFalse);
      expect(phone.app.watchingChat('m', 'a'), isFalse);

      // The terminal as `edgeApp` knows it before any answer.
      machine.terminalCapabilityAvailable = true;
      await phone.show();
      unawaited(phone.app.selectAgent('m', 'a'));
      await tester.pump(const Duration(seconds: 2));
      await frames(tester);

      final open = computer.opened.single;
      expect(open.containsKey('watch'), isFalse);
      expect(open.containsKey('takeover'), isFalse, reason: 'a claim');
      await phone.close();
    },
  );

  // A chat that watched, then no more: the computer stops saying it may, or the agent shows as its terminal. Its next
  // open, an automatic one, is as before #6210, and a message waits for a stream that takes keys.
  for (final (why, stops) in <(String, Future<void> Function(ChatPhone))>[
    (
      'its computer stops saying watchingChat',
      (phone) async {
        // An older CLI put back on the computer.
        (computerOf(phone).capabilities['features'] as Map).remove(
          'watchingChat',
        );
        await phone.readsComputer();
      },
    ),
    (
      'its agent shows as its terminal from another page',
      (phone) => chatViewStore.setShowsChat('m', 'a', false),
    ),
  ]) {
    testWidgets('a chat that watched opens as before once $why', (
      tester,
    ) async {
      final phone = phoneOn(tester);
      await phone.openWatched();
      final computer = computerOf(phone);
      expect(computer.opened.single['watch'], isTrue);
      // Off the page in front, so nothing on it takes the terminal for the switch.
      await phone.show(isActive: false);

      await stops(phone);
      expect(phone.app.watchingChat('m', 'a'), isFalse);
      await computer.lapses();
      await tester.pump(const Duration(seconds: 2));
      await frames(tester);

      expect(computer.opened, hasLength(2), reason: 'the lapse reopens it');
      expect(computer.opened.last.containsKey('watch'), isFalse);
      expect(phone.session.watchOnly, isFalse);
      expect(phone.session.acceptsMessages, phone.session.acceptsInput);
      await phone.close();
    });
  }
}
