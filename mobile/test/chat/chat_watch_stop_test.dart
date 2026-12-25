import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';

import '../voice_fakes.dart' show MemoryKeyValueStore;
import 'chat_phone.dart';
import 'watch_computer.dart';

/// A [WatchComputer] that also hears the keys the phone presses on its terminal.
class _KeysComputer extends WatchComputer {
  _KeysComputer({super.chatWatches, super.answers, super.respond});

  final List<String> keys = [];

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
    bool chatWatches = true,
  }) async {
    final phone = ChatPhone(
      tester,
      line: (answers, respond) => _KeysComputer(
        chatWatches: chatWatches,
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

  testWidgets('on a computer without chatWatches Stop presses Esc as today', (
    tester,
  ) async {
    final (phone, computer) = await working(tester, chatWatches: false);

    await stop(tester);

    expect(computer.keys, ['\x1b']);
    expect(computer.cancels, isEmpty);
    await phone.close();
  });
}
