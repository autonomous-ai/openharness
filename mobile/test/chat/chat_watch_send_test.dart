import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_composer.dart';
import 'package:harness_mobile/chat/chat_mic_button.dart';
import 'package:harness_mobile/chat/chat_view.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

import '../phone_edge/edge_fixture.dart';
import '../voice_fakes.dart';
import 'chat_phone.dart';
import 'watch_computer.dart';

const _note = "the phone's made-up note";

/// The computer's words for a message held behind a half-typed prompt, and for one it gave up on: made up here.
const _held =
    'Your message waits for the words typed in Claude Code to be sent or cleared.';
const _refused =
    'The words typed in Claude Code stayed. Send your message again once they are gone.';

final _uuid = matches(
  RegExp(
    r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
  ),
);

final _box = find.descendant(
  of: find.byType(ChatComposer),
  matching: find.byType(TextField),
);
final _mic = find.byType(ChatMicButton);

Finder _bubble(String text) => find.descendant(
  of: find.byType(ChatTranscriptView),
  matching: find.text(text),
);

/// A [WatchComputer] that, while [away], hears the phone's opens and answers none.
class _Computer extends WatchComputer {
  _Computer(
    Map<String, Map<String, dynamic>> answers,
    Map<String, dynamic>? Function(String, Map<String, dynamic>) respond,
  ) : super(answers: answers, respond: respond);

  bool away = false;

  @override
  Future<bool> sendTerminalFrame(
    String type,
    Map<String, dynamic> payload,
  ) async {
    if (away && type == 'terminal_open') {
      this.frames.add((type, payload));
      return true;
    }
    return super.sendTerminalFrame(type, payload);
  }
}

/// Agent `a`'s chat, opened by the app itself on a computer that lets a chat only watch, with a microphone the test
/// talks into.
class _Phone {
  _Phone(this.tester)
    : chat = ChatPhone(
        tester,
        line: (answers, respond) => _Computer(answers, respond),
      );

  final WidgetTester tester;
  final ChatPhone chat;
  final ({
    VoiceInputController voice,
    FakeVoiceRecorder recorder,
    FakeTranscriber stt,
  })
  rig = edgeVoice();

  _Computer get computer => chat.conn as _Computer;
  TerminalSession get session => chat.app.paneOfAgent('m', 'a')!.session!;

  List<Map<String, dynamic>> get messages => computer.messages;
  String get boxText => tester.widget<TextField>(_box).controller!.text;

  Future<void> open() async {
    await chat.readsComputer();
    await tester.pumpWidget(
      phoneApp(
        TerminalPage(
          key: const ValueKey('a'),
          notifier: chat.app,
          machineId: 'm',
          agentId: 'a',
          voice: rig.voice,
        ),
      ),
    );
    await frames(tester);
    unawaited(chat.app.selectAgent('m', 'a'));
    await tester.pump();
    chat.session = session;
    // The open waits for the panel's measure, and falls back when the chat shows none.
    await tester.pump(const Duration(seconds: 2));
    await frames(tester);
    expect(session.acceptsMessages, isTrue, reason: 'the chat watches');
    expect(session.acceptsInput, isFalse, reason: 'and holds no keys');
  }

  Future<void> send(String text) async {
    await tester.enterText(_box, text);
    await tester.pump();
    await tester.tap(find.byTooltip('Send'));
    await frames(tester);
  }

  Future<void> speak(String words) async {
    rig.stt.replies.add(words);
    await tester.tap(_mic);
    await tester.pump();
    expect(rig.voice.status, VoiceInputStatus.listening);
    await tester.tap(_mic);
    await frames(tester);
  }

  Future<void> outcome(String state, [String? words]) =>
      chat.hear('message_outcome', {
        'messageId': messages.last['messageId'],
        'state': state,
        'message': ?words,
      });

  void sentOnce(String text) {
    computer.expectLeftAlone();
    final message = messages.single;
    expect(message['content'], text);
    expect(message['agentId'], 'a');
    expect(message['messageId'], _uuid);
  }

  Future<void> close() => chat.close();
}

/// A chat that only watches the computer's terminal sends what is typed and said as the computer's own `message`
/// (#6210): it takes nothing from whoever works there.
void main() {
  setUp(() => chatViewStore.storageForTest = MemoryKeyValueStore());

  testWidgets(
    'a message typed in a watching chat goes as one message, and nothing takes the terminal',
    (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      // At work: what is sent shows at once, as the next of its conversation.
      await phone.chat.starts();

      await phone.send(_note);
      phone.sentOnce(_note);
      await phone.outcome('sent');
      await frames(tester);

      expect(_bubble(_note), findsOneWidget);
      expect(phone.boxText, isEmpty);
      phone.sentOnce(_note);
      await phone.close();
    },
  );

  testWidgets('a message said to the mic goes the same way', (tester) async {
    final phone = _Phone(tester);
    await phone.open();
    await phone.chat.starts();

    await phone.speak(_note);
    phone.sentOnce(_note);
    await phone.outcome('sent');
    await frames(tester);

    expect(_bubble(_note), findsOneWidget);
    phone.sentOnce(_note);
    await phone.close();
  });

  testWidgets(
    'a stream the computer closed is watched again at a send, and the message goes on it',
    (tester) async {
      final phone = _Phone(tester);
      await phone.open();
      final computer = phone.computer;
      await phone.chat.hear('terminal_closed', {
        'streamId': computer.streamId,
        'reason': 'shutdown',
      });
      expect(phone.session.acceptsMessages, isFalse);
      final before = computer.frames.length;

      await phone.send(_note);

      final after = [
        for (final (type, payload) in computer.frames.skip(before))
          if (type == 'terminal_open' || type == 'message') (type, payload),
      ];
      expect(after.map((frame) => frame.$1), ['terminal_open', 'message']);
      expect(after.first.$2['watch'], isTrue);
      phone.sentOnce(_note);
      expect(phone.boxText, isEmpty);
      await phone.close();
    },
  );

  testWidgets('a message whose answer is lost is not sent again', (
    tester,
  ) async {
    final phone = _Phone(tester);
    await phone.open();

    await phone.send(_note);
    final id = phone.messages.single['messageId'];
    await phone.chat.drops();
    await phone.chat.returns();
    await tester.pump(const Duration(seconds: 10));
    await frames(tester);

    expect(phone.messages.single['messageId'], id);
    phone.sentOnce(_note);
    await phone.close();
  });

  testWidgets('a message held for a half-typed prompt waits, then comes back', (
    tester,
  ) async {
    final phone = _Phone(tester);
    await phone.open();
    await phone.chat.starts();

    await phone.send(_note);
    await phone.outcome('waiting', _held);
    expect(find.text(_held), findsOneWidget);

    await phone.outcome('refused', _refused);
    await frames(tester);
    expect(find.text(_held), findsNothing);
    expect(find.text(_refused), findsOneWidget);
    expect(phone.boxText, _note);
    expect(_bubble(_note), findsNothing);
    phone.sentOnce(_note);
    await phone.close();
  });

  testWidgets('while the computer is away the message is not sent', (
    tester,
  ) async {
    final phone = _Phone(tester);
    await phone.open();
    final computer = phone.computer..away = true;
    // Its stream ends, and it answers no open after that.
    await phone.chat.hear('terminal_closed', {
      'streamId': computer.streamId,
      'reason': 'shutdown',
    });
    expect(phone.session.acceptsMessages, isFalse);

    await phone.send(_note);
    // The 6 s a message waits for its terminal.
    await tester.pump(const Duration(seconds: 6));
    await frames(tester);

    // One's own chat flashes nothing over its words: they stay in the box.
    expect(phone.boxText, _note);
    expect(phone.messages, isEmpty);
    computer.expectLeftAlone();
    await phone.close();
  });
}
