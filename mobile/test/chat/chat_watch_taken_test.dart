import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

import '../phone_edge/edge_fixture.dart';
import '../voice_fakes.dart';
import 'chat_phone.dart';
import 'watch_computer.dart';

/// A chat that only watches the computer's terminal (#6210) is closed by the computer like any other stream when
/// another app opens one (`incumbentsFor`, `cli/src/lib/terminalStreamManager.ts`). It watches again by itself: one
/// reopen at a time, waiting as a reconnect waits, so two apps that keep taking the terminal don't make it ask in a loop.
void main() {
  setUp(() => chatViewStore.storageForTest = MemoryKeyValueStore());

  ChatPhone phoneOn(WidgetTester tester) => ChatPhone(
    tester,
    line: (answers, respond) =>
        WatchComputer(answers: answers, respond: respond),
  );

  WatchComputer computerOf(ChatPhone phone) => phone.conn as WatchComputer;

  /// The Desktop opens the terminal: the computer closes the stream it last opened as taken.
  Future<void> desktopTakes(ChatPhone phone) =>
      phone.app.handleMachineEventForTest('m', {
        'type': 'terminal_closed',
        'payload': {
          'streamId': computerOf(phone).streamId,
          'code': 'TERMINAL_TAKEN_OVER',
          'takenBy': {'kind': 'desktop', 'name': 'Studio'},
        },
      });

  /// The Desktop takes the stream, and the phone's next open comes [wait] later, not a moment sooner, and is answered.
  Future<void> takenThenWatched(
    WidgetTester tester,
    ChatPhone phone,
    Duration wait,
  ) async {
    final computer = computerOf(phone);
    final before = computer.opened.length;
    expect(
      phone.session.acceptsMessages,
      isTrue,
      reason: 'the computer answered the open before',
    );
    await desktopTakes(phone);
    await tester.pump(wait - const Duration(milliseconds: 1));
    expect(
      computer.opened,
      hasLength(before),
      reason: 'no open sooner than $wait',
    );
    await tester.pump(const Duration(milliseconds: 1));
    expect(computer.opened, hasLength(before + 1), reason: 'one after $wait');
    expect(computer.opened.last['watch'], isTrue);
    await frames(tester);
  }

  testWidgets('a chat whose stream another app takes watches again', (
    tester,
  ) async {
    final phone = phoneOn(tester);
    await phone.openWatched();
    final computer = computerOf(phone);
    expect(computer.opened, hasLength(1));

    await desktopTakes(phone);
    // Said twice, as a close can come: still one reopen.
    await desktopTakes(phone);
    await tester.pump();
    expect(phone.session.status, TerminalSessionStatus.takenOver);
    await tester.pump(const Duration(seconds: 1));
    await frames(tester);

    expect(computer.opened, hasLength(2));
    expect(computer.opened.last['watch'], isTrue);
    computer.expectLeftAlone();
    expect(phone.session.acceptsMessages, isTrue);

    await tester.pump(const Duration(seconds: 10));
    expect(computer.opened, hasLength(2), reason: 'nothing more to watch');
    await phone.close();
  });

  testWidgets(
    "two apps that keep taking the terminal don't make the phone ask in a loop",
    (tester) async {
      final phone = phoneOn(tester);
      await phone.openWatched();
      final computer = computerOf(phone);

      for (final seconds in const [1, 2, 4, 8, 16, 30, 30, 30]) {
        await takenThenWatched(tester, phone, Duration(seconds: seconds));
      }
      computer.expectLeftAlone();

      // A watch that stands for the wait's ceiling starts it over.
      await tester.pump(const Duration(seconds: 30));
      await takenThenWatched(tester, phone, const Duration(seconds: 1));
      computer.expectLeftAlone();
      await phone.close();
    },
  );

  testWidgets("a person's open resets the wait", (tester) async {
    final phone = phoneOn(tester);
    await phone.openWatched();
    final computer = computerOf(phone);
    for (final seconds in const [1, 2, 4, 8]) {
      await takenThenWatched(tester, phone, Duration(seconds: seconds));
    }

    // The next reopen would come 16 s on. Five seconds in, a person takes the terminal, and it goes at once.
    await desktopTakes(phone);
    await tester.pump(const Duration(seconds: 5));
    final before = computer.opened.length;
    unawaited(
      phone.app.selectAgent('m', 'a', intent: AttachIntent.takeControl),
    );
    await frames(tester);
    expect(computer.opened, hasLength(before + 1));
    expect(computer.takeovers, hasLength(1));
    expect(phone.session.acceptsInput, isTrue);
    await tester.pump(const Duration(seconds: 12));
    expect(
      computer.opened,
      hasLength(before + 1),
      reason: "the watcher's reopen never goes",
    );

    // Let go again, then taken: the wait starts over.
    await phone.app.watchChat('m', 'a');
    await frames(tester);
    expect(computer.opened.last['watch'], isTrue);
    await takenThenWatched(tester, phone, const Duration(seconds: 1));
    await phone.close();
  });
}
