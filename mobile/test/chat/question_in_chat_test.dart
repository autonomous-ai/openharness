import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_composer.dart';
import 'package:harness_mobile/chat/chat_mic_button.dart';
import 'package:harness_mobile/chat/chat_view.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/voice_mic_face.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_binary.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

import '../account_fixture.dart' show choiceState, limitMenuRows;
import '../agent_pager_fixture.dart' show goLive;
import '../phone_edge/edge_fixture.dart';
import '../voice_fakes.dart';
import '../viewer_app_fixture.dart' show agentJson;
import 'chat_fixture.dart';

/// Codex asking to run a command it left rows of out of its screen: its own capture's words.
const _cutCommand =
    '\x1b[H\x1b[2J  Would you like to run the following command?\r\n\r\n'
    '  Reason: Make three files\r\n\r\n'
    '  \$ set -e\r\n'
    '  [… 12 lines] ^a view all\r\n'
    '› 1. Yes, proceed (y)\r\n'
    '  2. No, and tell Codex what to do differently (esc)\r\n'
    '  Press enter to confirm or esc to cancel';

/// A question of its queue under [over], which tells whether it is whole.
String _queued(String over) =>
    '\x1b[H\x1b[2J$over\r\n\r\n  Go on?\r\n\r\n'
    '  › 1. Yes\r\n    2. No\r\n\r\n'
    '  enter submit   ⌃] skip   ⇧→ main prompt';
const _wholeQueue = '• Queued follow-up inputs';

/// Claude Code with an MCP server's form, which says [words].
String _form(String words) =>
    '\x1b[H\x1b[2J${'─' * 40}\r\n  MCP server “db” requests your input\r\n'
    '  $words\r\n\r\n  ❯ Accept    Decline\r\n\r\n'
    '  Esc to cancel · ↑/↓ to navigate';

/// The phone's page over the agent `a` of the computer `m`, as chat unless told.
class _Phone {
  _Phone(this.tester, this.engine);

  final WidgetTester tester;
  final String engine;
  late final conn = EdgeConn(
    {
      'agents_list': {
        'agents': [agentJson('a', engine: engine, sessionId: 'session-a')],
      },
    },
    (type, _) => type == 'session_get'
        ? {'events': chatRows(4), 'hasMore': false}
        : null,
  )..handshaken = true;
  late final AppNotifier app = edgeApp(
    agents: [edgeAgent('a', engine: engine)],
    conn: conn,
  );
  final mic = edgeVoice();
  final keys = StringBuffer();

  late final session = TerminalSession(
    machineId: 'm',
    agentId: 'a',
    agentName: 'a',
    engineId: engine,
    send: (type, payload) async {
      conn.frames.add((type, payload));
      return true;
    },
    sendBinary: (frame) async {
      if (frame.kind == TerminalBinaryKind.input) {
        keys.write(utf8.decode(frame.bytes));
      }
      return true;
    },
  );

  Iterable<Object?> get sent => [
    for (final (type, payload) in conn.frames)
      if (type == 'message') payload['content'],
  ];

  Future<void> show({bool live = true}) async {
    app.adoptSessionForTest(session);
    if (live) await comesLive();
    await tester.pumpWidget(
      phoneApp(
        TerminalPage(
          notifier: app,
          machineId: 'm',
          agentId: 'a',
          voice: mic.voice,
        ),
      ),
    );
    await frames(tester);
  }

  /// Its terminal's first screen.
  Future<void> comesLive() async {
    await goLive(session);
    session.status = TerminalSessionStatus.controlling;
  }

  Future<void> _event(String type, Map<String, dynamic> payload) async {
    await app.handleMachineEventForTest('m', {
      'type': type,
      'agentId': 'a',
      'dbSessionId': 'session-a',
      'payload': payload,
    });
    await tester.pump();
  }

  /// The computer says the agent asks [id], with [answers].
  Future<void> asks(
    String id,
    List<String> answers, {
    String words = 'Do you want to proceed?',
  }) => _event('commander_question', {
    'requestId': id,
    'questions': [
      {'q': words, 'options': answers},
    ],
  });

  /// The computer says [id] is gone.
  Future<void> gone(String id) =>
      _event('commander_question_close', {'requestId': id});

  /// "Needs you" at no moment of the next [length].
  Future<void> neverNeedsYou(Duration length) async {
    const step = Duration(milliseconds: 100);
    for (var at = Duration.zero; at <= length; at += step) {
      expect(_needsYou, findsNothing, reason: 'after $at');
      await tester.pump(step);
    }
  }

  Future<void> draws(String screen) async {
    session.terminal.write(screen);
    await frames(tester);
  }

  Future<void> speak(String words, Finder button) async {
    mic.stt.replies.add(words);
    await tester.tap(button);
    await tester.pump();
    await tester.tap(button);
    await frames(tester, count: 3, duration: const Duration(milliseconds: 20));
  }

  Future<void> close() async {
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 3));
    app.dispose();
    await tester.pump(const Duration(seconds: 30));
  }
}

/// The card of a question the phone can't read, told as it comes: the computer's words of it (#6254), or `Needs you`
/// without them.
final _needsYou = find.descendant(
  of: find.descendant(
    of: find.byType(ChatTranscriptView),
    matching: find.byWidgetPredicate(
      (widget) =>
          widget is Semantics && (widget.properties.liveRegion ?? false),
    ),
  ),
  matching: find.byType(Text),
);
final _inTerminal = find.text('Answer in terminal');

void main() {
  setUp(() async {
    chatViewStore.storageForTest = MemoryKeyValueStore();
    await chatViewStore.setChatByDefault(true);
  });
  tearDown(() => chatViewStore.setChatByDefault(false));

  Future<_Phone> open(WidgetTester tester, {String engine = 'codex'}) async {
    setPhone(tester, largePhone);
    final phone = _Phone(tester, engine);
    await phone.show();
    return phone;
  }

  group('a command that is not whole', () {
    testWidgets('is answered from its chat by no tap, voice or screen reader', (
      tester,
    ) async {
      final phone = await open(tester);
      final semantics = tester.ensureSemantics();
      await phone.draws(_cutCommand);
      expect(find.text('Not the whole command'), findsOneWidget);
      expect(find.textContaining(r'$ set -e'), findsOneWidget);
      expect(find.textContaining('Yes, proceed'), findsNothing);
      // The terminal under the chat offers a screen reader none of its answers either.
      expect(
        find.semantics.byLabel(RegExp('Yes, proceed')).evaluate(),
        isEmpty,
      );

      for (final words in ['yes', 'no, use dist instead', 'one']) {
        await phone.speak(words, find.byType(ChatMicButton).hitTestable());
        // The words are kept, as for any question that is answered on screen.
        expect(phone.mic.voice.transcript, words);
        phone.mic.voice.clear();
        await tester.pump(const Duration(seconds: 2));
      }
      expect(phone.keys.toString(), isEmpty);
      expect(phone.sent, isEmpty);

      await tester.tap(_inTerminal);
      await frames(tester);
      expect(find.byType(ChatTranscriptView), findsNothing);
      expect(phone.keys.toString(), isEmpty);
      semantics.dispose();
      await phone.close();
    });

    testWidgets('leaves the words typed as it is answered in the terminal', (
      tester,
    ) async {
      addTearDown(() => chatViewStore.setShowsChat('m', 'a', true));
      final phone = await open(tester);
      final box = find.descendant(
        of: find.byType(ChatComposer),
        matching: find.byType(TextField),
      );
      await tester.enterText(box, 'half a thought');
      tester.testTextInput.updateEditingValue(
        const TextEditingValue(
          text: 'half a thought',
          selection: TextSelection.collapsed(offset: 6),
        ),
      );
      await phone.draws(_cutCommand);
      await tester.tap(_inTerminal);
      await frames(tester);
      expect(box, findsNothing);

      await tester.tap(find.byKey(const ValueKey('terminal-title')));
      await frames(tester);
      await tester.tap(find.text('Show chat'));
      await frames(tester);
      final field = tester.widget<TextField>(box).controller!;
      expect(field.text, 'half a thought');
      expect(field.selection.extentOffset, 6);
      await phone.close();
    });

    testWidgets('takes no answer pressed while it was', (tester) async {
      final phone = await open(tester);
      await phone.draws(_queued(_wholeQueue));
      final finger = await tester.startGesture(
        tester.getCenter(find.text('1. Yes')),
      );
      await tester.pump(const Duration(seconds: 1));
      await phone.draws(_queued('• Working'));
      expect(find.text('Not the whole question'), findsOneWidget);
      await finger.up();
      await tester.pump();
      expect(phone.keys.toString(), isEmpty);

      // One pressed as another computer had the terminal, which comes back with less of it, then with all.
      for (final (over, pressed) in [('• Working', ''), (_wholeQueue, '1')]) {
        await phone.draws(_queued(_wholeQueue));
        phone.session.status = TerminalSessionStatus.takenOver;
        await tester.tap(find.text('1. Yes'));
        await tester.pump();
        expect(phone.app.paneOfAgent('m', 'a')!.session, same(phone.session));
        await goLive(phone.session);
        phone.session.terminal.write(_queued(over));
        phone.session.status = TerminalSessionStatus.controlling;
        await tester.pump(const Duration(milliseconds: 100));
        expect(phone.keys.toString(), pressed);
        // Past the moment it is looked for again.
        await frames(tester);
        expect(phone.keys.toString(), pressed);
      }
      await phone.close();
    });

    testWidgets('is told to a screen reader as it stands on its card', (
      tester,
    ) async {
      final phone = await open(tester);
      tester.takeAnnouncements();
      await phone.draws(_cutCommand);
      expect(
        tester.takeAnnouncements().single.message,
        startsWith('Needs you: Not the whole command. Would you like to run'),
      );
      await phone.close();
    });

    testWidgets('is answered in the terminal as before, by a tap or by voice', (
      tester,
    ) async {
      await chatViewStore.setChatByDefault(false);
      final phone = await open(tester);
      await phone.draws(_cutCommand);
      expect(find.text('tap an answer · or say it'), findsOneWidget);
      final semantics = tester.ensureSemantics();
      await tester.pump();
      tester.semantics.tap(find.semantics.byLabel(RegExp('^Answer 1 Yes')));
      await tester.pump();
      expect(phone.keys.toString(), '1');
      semantics.dispose();
      // It never landed.
      await tester.pump(const Duration(seconds: 2));
      await phone.speak('no', find.byType(VoiceMicCore));
      expect(phone.keys.toString(), '12');
      await phone.close();
    });
  });

  group('a Codex form of questions', () {
    // As the real one is drawn at this phone's width, on Codex 0.180.0.
    String form(String name) =>
        '\x1b[H\x1b[2J${File('../cli/src/engines/codex/__fixtures__/form-$name-0.180.0-46x30.txt').readAsStringSync().trimRight().replaceAll('\n', '\r\n')}';

    for (final chat in [true, false]) {
      testWidgets(
        'is answered by the number alone, once, ${chat ? 'in the chat' : 'over the terminal'}',
        (tester) async {
          await chatViewStore.setChatByDefault(chat);
          final phone = await open(tester);
          final semantics = tester.ensureSemantics();
          Future<void> tap(String answer) async {
            if (chat) {
              await tester.tap(find.text(answer));
            } else {
              final at = answer.replaceFirst('.', '');
              tester.semantics.tap(
                find.semantics.byLabel(RegExp('^Answer $at')),
              );
            }
            await tester.pump();
          }

          await phone.draws(form('1-of-2'));
          await tap('2. South wall');
          // The finger once more, before the next question is drawn.
          await tap('2. South wall');
          await frames(tester);
          expect(phone.keys.toString(), '2');

          await phone.draws(form('2-of-2'));
          // The chat holds the next answer until the agent's output comes, or 1.5 s: this test draws with none.
          await tester.pump(const Duration(milliseconds: 1500));
          await tap('1. Daily');
          // The last one too, whose footer reads otherwise.
          await tap('1. Daily');
          // Keys pressed close together leave in one frame, a moment later.
          await frames(tester);
          expect(phone.keys.toString(), '21');
          semantics.dispose();
          await phone.close();
        },
      );

      testWidgets(
        'takes no answer while a note is open under it, ${chat ? 'in the chat' : 'over the terminal'}',
        (tester) async {
          await chatViewStore.setChatByDefault(chat);
          final phone = await open(tester);
          await phone.draws(form('note-open'));
          await phone.speak(
            'South wall',
            chat
                ? find.byType(ChatMicButton).hitTestable()
                : find.byType(VoiceMicCore),
          );
          expect(find.text('2. South wall'), findsNothing);
          expect(phone.keys.toString(), isNot(startsWith('2')));
          expect(phone.keys.toString(), isNot(contains('\r')));
          await phone.close();
        },
      );
    }
  });

  group('a question no longer on the screen', () {
    final others = [
      _queued('• Working'),
      _queued(_wholeQueue).replaceFirst('Go on?', 'Delete it all?'),
    ];

    testWidgets('takes no tap, though its card still stands', (tester) async {
      final phone = await open(tester);
      for (final other in others) {
        await phone.draws(_queued(_wholeQueue));
        phone.session.terminal.write(other);
        await tester.tap(find.text('1. Yes'));
        await tester.pump();
        expect(phone.keys.toString(), isEmpty);
        await frames(tester);
        expect(phone.keys.toString(), isEmpty);
      }
      await phone.close();
    });

    testWidgets('but only being drawn again, takes the tap as it is back', (
      tester,
    ) async {
      final phone = await open(tester);
      await phone.draws(_queued(_wholeQueue));
      phone.session.terminal.write('\x1b[H\x1b[2J');
      await tester.tap(find.text('1. Yes'));
      await tester.pump(const Duration(milliseconds: 50));
      expect(phone.keys.toString(), isEmpty);
      phone.session.terminal.write(_queued(_wholeQueue));
      await frames(tester);
      expect(phone.keys.toString(), '1');
      await phone.close();
    });

    testWidgets('takes one tap while the screen still shows it', (
      tester,
    ) async {
      final phone = await open(tester);
      await phone.draws(_queued(_wholeQueue));
      for (var tap = 0; tap < 2; tap++) {
        await tester.tap(find.text('1. Yes'));
        await tester.pump(const Duration(milliseconds: 300));
      }
      expect(phone.keys.toString(), '1');
      // The next one, in the same words.
      await phone.draws(_queued('• Working').replaceFirst('Go on?', 'Wait'));
      await phone.draws(_queued(_wholeQueue));
      await tester.tap(find.text('1. Yes'));
      // A key within 4 ms of the last, by the real clock, waits that long.
      await tester.pump(const Duration(milliseconds: 10));
      expect(phone.keys.toString(), '11');
      // A press that never landed is made again.
      await tester.pump(const Duration(seconds: 3));
      await tester.tap(find.text('1. Yes'));
      await tester.pump(const Duration(milliseconds: 10));
      expect(phone.keys.toString(), '111');
      await phone.close();
    });

    testWidgets('takes no spoken answer either, whose words are kept', (
      tester,
    ) async {
      final phone = await open(tester);
      final button = find.byType(ChatMicButton).hitTestable();
      for (final other in others) {
        await phone.draws(_queued(_wholeQueue));
        phone.mic.stt.replies.add('yes');
        await tester.tap(button);
        await tester.pump();
        phone.session.terminal.write(other);
        await tester.tap(button);
        await frames(
          tester,
          count: 3,
          duration: const Duration(milliseconds: 20),
        );
        expect(phone.keys.toString(), isEmpty);
        expect(phone.mic.voice.transcript, 'yes');
        phone.mic.voice.clear();
        await tester.pump(const Duration(seconds: 2));
      }
      await phone.close();
    });

    testWidgets(
      'takes no spoken answer for the one that came as it was heard',
      (tester) async {
        final phone = await open(tester);
        final button = find.byType(ChatMicButton).hitTestable();
        await phone.draws(_queued(_wholeQueue));
        final heard = phone.mic.stt.pending = Completer<String>();
        await tester.tap(button);
        await tester.pump();
        await tester.tap(button);
        await tester.pump();
        await phone.draws(others.last);
        expect(find.text('Delete it all?'), findsOneWidget);
        heard.complete('yes');
        await frames(tester);
        expect(phone.keys.toString(), isEmpty);
        expect(phone.mic.voice.transcript, 'yes');
        phone.mic.voice.clear();
        await phone.close();
      },
    );
  });

  testWidgets('an MCP server\'s words stand over its Accept, and each of its '
      'forms is a question of its own', (tester) async {
    final phone = await open(tester, engine: 'claude');
    tester.takeAnnouncements();
    await phone.draws(_form('Drop the table users?'));
    expect(find.textContaining('Drop the table users?'), findsOneWidget);
    expect(
      tester.takeAnnouncements().single.message,
      contains('Drop the table users?'),
    );

    final finger = await tester.startGesture(
      tester.getCenter(find.text('1. Accept')),
    );
    await tester.pump(const Duration(seconds: 1));
    await phone.draws(_form('Drop every table?'));
    expect(find.textContaining('Drop every table?'), findsOneWidget);
    expect(
      tester.takeAnnouncements().single.message,
      contains('Drop every table?'),
    );
    await finger.up();
    await tester.pump();
    expect(phone.keys.toString(), isEmpty);

    await tester.tap(find.text('1. Accept'));
    await tester.pump();
    expect(phone.keys.toString(), '\r');
    await phone.close();
  });

  group('"Needs you"', () {
    /// Claude Code's permission prompt of today, which the phone doesn't read.
    final permission =
        '\x1b[H\x1b[2J${'─' * 40}\r\n Bash command\r\n\r\n   make deploy\r\n\r\n'
        ' Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No\r\n\r\n'
        ' Esc to cancel · Tab to amend';
    const answers = ['Yes', 'No'];

    /// A question of its own, which the phone reads.
    final cache =
        '\x1b[H\x1b[2J${'─' * 40}\r\n ☐ Cache\r\n\r\n Use the cache?\r\n\r\n'
        ' ❯ 1. Yes\r\n   2. No\r\n\r\n Enter to select · Esc to cancel';
    const working = '\x1b[H\x1b[2J✻ Working… (esc to interrupt)';

    testWidgets('stands where the phone has no card for what is asked, until '
        'the computer says it is gone', (tester) async {
      final phone = await open(tester, engine: 'claude');
      await phone.draws(working);
      await phone.neverNeedsYou(const Duration(seconds: 2));

      await phone.draws(permission);
      await phone.asks('q1', answers);
      await tester.pump(const Duration(seconds: 2));
      expect(_needsYou, findsOneWidget);
      expect(_inTerminal, findsOneWidget);
      expect(find.text('1. Yes'), findsNothing);

      await phone.gone('q1');
      expect(_needsYou, findsNothing);

      await phone.asks('q2', answers);
      await tester.pump(const Duration(seconds: 2));
      await tester.tap(_inTerminal);
      await frames(tester);
      expect(find.byType(ChatTranscriptView), findsNothing);
      expect(phone.keys.toString(), isEmpty);
      await phone.close();
    });

    // A cancel says idle at once, and the dialog closes later, or not at all (cli/src/core/turns/cancel.ts).
    testWidgets('stands after its turn was cancelled, until the computer says '
        'it is gone', (tester) async {
      final phone = await open(tester, engine: 'claude');
      void working(Matcher shown) {
        expect(find.textContaining('Working…'), shown);
        expect(find.byType(TypingDots), shown);
        expect(find.byTooltip('Stop'), shown);
      }

      await phone._event('turn_started', {'userMessage': 'Deploy it'});
      await phone.draws(permission);
      // The second is a helper's, which works on after the cancel.
      for (final id in ['q1', 'q2']) {
        await phone._event('turn_heartbeat', {});
        await phone.asks(id, answers);
        await tester.pump(const Duration(seconds: 2));
        working(findsOneWidget);
        expect(_needsYou, findsOneWidget);

        await phone._event('agent_activity', {
          'activity': {'state': 'idle'},
        });
        working(findsNothing);
        expect(_needsYou, findsOneWidget);
        await tester.pump(const Duration(seconds: 13));
        expect(_needsYou, findsOneWidget);
        expect(phone.app.questionFor('m', 'a')?.requestId, id);

        await phone.gone(id);
        working(findsNothing);
        expect(_needsYou, findsNothing);
      }
      await phone.close();
    });

    testWidgets('comes at once for an engine the phone reads no dialog of', (
      tester,
    ) async {
      final phone = await open(tester, engine: 'opencode');
      await phone.asks('q1', answers);
      expect(_needsYou, findsOneWidget);
      await phone.gone('q1');
      expect(_needsYou, findsNothing);
      await phone.close();
    });

    testWidgets('never comes before the card of a question it reads', (
      tester,
    ) async {
      final phone = await open(tester, engine: 'claude');
      await phone.asks('q1', answers, words: 'Use the cache?');
      await phone.neverNeedsYou(const Duration(milliseconds: 500));
      phone.session.terminal.write(cache);
      await phone.neverNeedsYou(const Duration(seconds: 2));
      expect(find.text('1. Yes'), findsOneWidget);
      await phone.close();
    });

    testWidgets('nor on a page opened onto one, its screen still on its way', (
      tester,
    ) async {
      setPhone(tester, largePhone);
      final phone = _Phone(tester, 'claude');
      await phone.show(live: false);
      await phone.asks('q1', answers, words: 'Use the cache?');
      await phone.neverNeedsYou(const Duration(seconds: 3));
      await phone.comesLive();
      phone.session.terminal.write(cache);
      await phone.neverNeedsYou(const Duration(seconds: 2));
      expect(find.text('1. Yes'), findsOneWidget);
      await phone.close();
    });

    testWidgets('comes where no screen does, and stays as one lands', (
      tester,
    ) async {
      setPhone(tester, largePhone);
      final phone = _Phone(tester, 'claude');
      await phone.show(live: false);
      await phone.asks('q1', answers);
      await tester.pump(const Duration(seconds: 11));
      expect(_needsYou, findsOneWidget);
      await phone.comesLive();
      phone.session.terminal.write(permission);
      for (var i = 0; i < 20; i++) {
        await tester.pump(const Duration(milliseconds: 100));
        expect(_needsYou, findsOneWidget);
      }
      await phone.close();
    });

    testWidgets('comes when the card of what is still asked went for good', (
      tester,
    ) async {
      final phone = await open(tester, engine: 'claude');
      await phone.draws(cache);
      await phone.asks('q1', answers, words: 'Use the cache?');
      await tester.pump(const Duration(seconds: 2));
      expect(find.text('1. Yes'), findsOneWidget);
      phone.session.terminal.write(permission);
      await phone.neverNeedsYou(const Duration(seconds: 7));
      await tester.pump(const Duration(seconds: 5));
      expect(_needsYou, findsOneWidget);
      await phone.close();
    });

    testWidgets(
      'comes for the same question asked again, after the same wait',
      (tester) async {
        final phone = await open(tester, engine: 'claude');
        await phone.draws(cache);
        await phone.asks('q1', answers, words: 'Use the cache?');
        await tester.pump(const Duration(seconds: 2));
        await phone.draws(working);
        await phone.gone('q1');
        await tester.pump(const Duration(seconds: 11));

        for (var again = 0; again < 2; again++) {
          await phone.draws(permission);
          await phone.asks('q1', answers, words: 'Use the cache?');
          await phone.neverNeedsYou(const Duration(milliseconds: 500));
          await tester.pump(const Duration(seconds: 2));
          expect(_needsYou, findsOneWidget);
          await phone.gone('q1');
        }
        await phone.close();
      },
    );

    testWidgets('is told to a screen reader as it comes', (tester) async {
      final semantics = tester.ensureSemantics();
      final phone = await open(tester, engine: 'opencode');
      await phone.asks('q1', answers);
      expect(
        tester.getSemantics(_needsYou),
        isSemantics(label: 'Do you want to proceed?', isLiveRegion: true),
      );
      semantics.dispose();
      await phone.close();
    });

    for (final (told, before, after) in [
      ('told before it', true, false),
      ('told after it', false, true),
    ]) {
      testWidgets('nor after an answer, the question $told and gone late', (
        tester,
      ) async {
        final phone = await open(tester, engine: 'claude');
        await phone.draws(cache);
        if (before) await phone.asks('q1', answers, words: 'Use the cache?');
        await tester.tap(find.text('1. Yes'));
        phone.session.terminal.write(working);
        await phone.neverNeedsYou(const Duration(milliseconds: 1500));
        expect(find.text('1. Yes'), findsNothing);
        if (after) await phone.asks('q1', answers, words: 'Use the cache?');
        await phone.neverNeedsYou(const Duration(seconds: 6));
        await phone.gone('q1');

        // The next one, right after, is one of its own.
        phone.session.terminal.write(permission);
        await phone.asks('q2', answers);
        await tester.pump(const Duration(seconds: 2));
        expect(_needsYou, findsOneWidget);
        await phone.close();
      });
    }

    testWidgets('not for a limit, which has a card of its own', (tester) async {
      final phone = await open(tester, engine: 'claude');
      await phone.draws(permission);
      await phone.asks('q1', limitMenuRows, words: 'What do you want to do?');
      await phone.neverNeedsYou(const Duration(seconds: 2));

      phone.app.stateOf('m')!.agents = [
        Agent.fromJson(
          agentJson(
            'a',
            sessionId: 'session-a',
            extra: {'accountState': choiceState},
          ),
        ),
      ];
      await phone.asks('q2', answers);
      await phone.neverNeedsYou(const Duration(seconds: 2));
      await phone.close();
    });
  });
}
