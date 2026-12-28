import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';

import '../phone_edge/edge_fixture.dart' show frames;
import '../voice_fakes.dart' show MemoryKeyValueStore;
import 'chat_phone.dart';
import 'watch_computer.dart';

/// A [WatchComputer] that also hears the keys the phone presses on its terminal, and while [away] holds the opens it
/// is sent, unanswered, until it [comesBack].
class _KeysComputer extends WatchComputer {
  _KeysComputer({super.watchingChat, super.answers, super.respond});

  final List<String> keys = [];
  bool away = false;
  final List<Map<String, dynamic>> _held = [];

  /// Answers the opens it held, as a computer back on the line does.
  Future<void> comesBack() async {
    away = false;
    for (final open in [..._held]) {
      await super.sendTerminalFrame('terminal_open', open);
    }
    _held.clear();
  }

  @override
  Future<bool> sendTerminalFrame(
    String type,
    Map<String, dynamic> payload,
  ) async {
    if (away && type == 'terminal_open') {
      _held.add(payload);
      return true;
    }
    return super.sendTerminalFrame(type, payload);
  }

  @override
  Future<bool> sendTerminalBinary(Uint8List bytes) async {
    if (decodeTerminalLocal(bytes) case final frame?
        when frame.kind == TerminalBinaryKind.input) {
      keys.add(utf8.decode(frame.bytes));
    }
    return true;
  }
}

/// The chat's Stop on a computer that lets it watch (#6210): the computer ends the turn by `cancel`, with each engine's
/// own key, and the phone takes nothing from whoever works there. Elsewhere it is Esc, as it always was.
void main() {
  setUp(() => chatViewStore.storageForTest = MemoryKeyValueStore());
  tearDown(() => chatViewStore.setChatByDefault(false));

  /// Agent `a`'s chat, opened by the app on a [_KeysComputer], in the middle of a turn.
  Future<(ChatPhone, _KeysComputer)> working(
    WidgetTester tester, {
    bool watchingChat = true,
  }) async {
    final phone = ChatPhone(
      tester,
      line: (answers, respond) => _KeysComputer(
        watchingChat: watchingChat,
        answers: answers,
        respond: respond,
      ),
    );
    await phone.openWatched();
    await phone.starts();
    await phone.beats();
    expect(stopButton, findsOneWidget);
    return (phone, phone.conn as _KeysComputer);
  }

  Future<void> stop(WidgetTester tester) async {
    await tester.tap(stopButton);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
  }

  testWidgets('Stop in a watching chat sends cancel and presses no key', (
    tester,
  ) async {
    final (phone, computer) = await working(tester);

    await stop(tester);

    expect(computer.cancels, [
      {'agentId': 'a'},
    ]);
    expect(computer.keys, isEmpty, reason: 'a key pressed on its terminal');
    computer.expectLeftAlone();
    expect(find.textContaining('not sent'), findsNothing);
    await phone.close();
  });

  testWidgets('two Stops within a second send one cancel', (tester) async {
    final (phone, computer) = await working(tester);

    await stop(tester);
    await tester.pump(const Duration(milliseconds: 400));
    await stop(tester);
    expect(computer.cancels, hasLength(1), reason: 'within a second');
    // 1.2 s after the first.
    await tester.pump(const Duration(milliseconds: 600));
    await stop(tester);

    expect(computer.cancels, hasLength(2));
    expect(computer.keys, isEmpty);
    computer.expectLeftAlone();
    await phone.close();
  });

  /// The stream ends, and the computer answers no open after that.
  Future<void> goesAway(ChatPhone phone, _KeysComputer computer) async {
    computer.away = true;
    await phone.hear('terminal_closed', {
      'streamId': computer.streamId,
      'reason': 'shutdown',
    });
    expect(phone.app.paneOfAgent('m', 'a')!.session!.acceptsMessages, isFalse);
    expect(stopButton, findsOneWidget);
  }

  testWidgets(
    'Stop while the stream is not up yet waits for it, then sends one cancel',
    (tester) async {
      final (phone, computer) = await working(tester);
      await goesAway(phone, computer);

      await stop(tester);
      await tester.pump(const Duration(seconds: 1));
      expect(computer.cancels, isEmpty, reason: 'before the stream is up');
      await computer.comesBack();
      await frames(tester);

      expect(computer.cancels, [
        {'agentId': 'a'},
      ]);
      expect(computer.keys, isEmpty);
      computer.expectLeftAlone();
      expect(find.textContaining('not sent'), findsNothing);
      await phone.close();
    },
  );

  testWidgets('Stop on a stream that never comes up is not sent, as a send', (
    tester,
  ) async {
    final (phone, computer) = await working(tester);
    await goesAway(phone, computer);

    await stop(tester);
    // The 6 s a message waits for its terminal.
    await tester.pump(const Duration(seconds: 6));
    await frames(tester);

    expect(computer.cancels, isEmpty);
    expect(computer.keys, isEmpty);
    computer.expectLeftAlone();
    // One's own chat draws no flash over it, for a send as for this: the turn reads as going on, its Stop there.
    expect(stopButton, findsOneWidget);
    await phone.close();
  });

  testWidgets('on a computer without watchingChat Stop presses Esc as today', (
    tester,
  ) async {
    final (phone, computer) = await working(tester, watchingChat: false);

    await stop(tester);

    expect(computer.keys, ['\x1b']);
    expect(computer.cancels, isEmpty);
    await phone.close();
  });
}
