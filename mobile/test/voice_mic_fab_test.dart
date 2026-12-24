import 'dart:async';

import 'package:flutter/material.dart';
import 'package:harness_mobile/phone/voice_mic_face.dart';
import 'package:harness_mobile/phone/voice_mic_button.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/phone/voice_mic_fab.dart';
import 'package:harness_mobile/phone/voice_notice.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

import 'voice_fakes.dart';

/// The mic over the terminal: tap to talk, tap to send — the words go as a
/// composer turn.
void main() {
  late FakeVoiceRecorder recorder;
  late FakeTranscriber backend;
  late ValueNotifier<String> language;
  late VoiceInputController voice;
  late TerminalSession session;
  late List<(String, Map<String, dynamic>)> frames;

  /// What reached the prompt, keystroke by keystroke.
  late List<String> typed;

  final mic = find.byKey(const ValueKey('voice-mic'));

  setUp(() {
    recorder = FakeVoiceRecorder();
    backend = FakeTranscriber();
    language = ValueNotifier('en');
    voice = VoiceInputController(
      transcriber: backend.call,
      recorder: recorder,
      language: language,
    );
    frames = [];
    session = TerminalSession(
      machineId: 'm',
      agentId: 'a',
      agentName: 'Agent',
      engineId: 'claude',
      send: (type, payload) async {
        frames.add((type, payload));
        return true;
      },
      sendBinary: (_) async => true,
    );
    session.status = TerminalSessionStatus.controlling;
    session.streamId = 's';
    typed = [];
    session.terminal.onOutput = typed.add;
  });

  tearDown(() {
    voice.dispose();
    language.dispose();
    session.dispose();
  });

  Widget fab() => VoiceMicFab(voice: voice, session: session);

  Future<void> pumpFab(WidgetTester tester, {Widget? around}) =>
      tester.pumpWidget(
        MaterialApp(
          home: Scaffold(body: around ?? Center(child: fab())),
        ),
      );

  List<Object?> sentTurns() => [
    for (final (type, payload) in frames)
      if (type == 'message') payload['content'],
  ];

  // Never typed into the pane with a Return behind them: arriving together, a
  // TUI reads the pair as a paste and the Return becomes a newline — Codex left
  // the words in its prompt, unsent. See `_tapAction`.
  testWidgets('tap, talk, tap Send: the words go as a composer turn', (
    tester,
  ) async {
    await pumpFab(tester);
    backend.replies.add('ship it');

    await tester.tap(mic);
    await tester.pump();
    expect(voice.status, VoiceInputStatus.listening);

    await tester.tap(mic);
    await tester.pumpAndSettle();

    expect(sentTurns(), ['ship it']);
    expect(typed, isEmpty);
    expect(voice.isIdle, isTrue);
  });

  // Its pane is a terminal then, which would run the words (#6067).
  testWidgets('a take whose agent ends as it is heard is still meant for it', (
    tester,
  ) async {
    await pumpFab(tester);
    final heard = backend.pending = Completer<String>();
    await tester.tap(mic);
    await tester.pump();
    await tester.tap(mic);
    await tester.pump();
    session.setEngineId('terminal');
    heard.complete('ship it');
    await tester.pumpAndSettle();

    expect(sentTurns(), ['ship it']);
    expect(frames.last.$2['engine'], 'claude');
  });

  // What is said waits from when it is said, and the mic never shows it: a terminal must not run it (#6067).
  for (final (what, words, lost) in [
    ('as it is spoken', true, false),
    ('while its words are held from a send that failed', true, true),
    ('while its sound is kept from a failed transcription', false, true),
  ]) {
    testWidgets('a take whose agent ends $what is still meant for it', (
      tester,
    ) async {
      await pumpFab(tester);
      await tester.tap(mic);
      await tester.pump();
      if (lost) {
        backend.fails = !words;
        if (words) backend.replies.add('ship it');
        session.status = TerminalSessionStatus.takenOver;
        await tester.tap(mic);
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 400));
        expect(voice.transcript, words ? 'ship it' : isEmpty);
        expect(voice.kept, words ? isNull : isNotNull);
        backend.fails = false;
        session.status = TerminalSessionStatus.controlling;
      }
      session.setEngineId('terminal');
      if (!lost || !words) backend.replies.add('ship it');
      await tester.pump();
      await tester.tap(mic);
      await tester.pumpAndSettle();
      expect(sentTurns(), ['ship it']);
      expect(frames.last.$2['engine'], 'claude');

      // The next is begun over the terminal.
      backend.replies.add('ls');
      await tester.tap(mic);
      await tester.pump();
      await tester.tap(mic);
      await tester.pumpAndSettle();
      expect(sentTurns(), ['ship it', 'ls']);
      expect(frames.last.$2['engine'], 'terminal');
    });
  }

  // Its Send there was for the agent then on screen.
  testWidgets('a take held at another agent is still meant for that one', (
    tester,
  ) async {
    await pumpFab(tester);
    await tester.tap(mic);
    await tester.pump();
    final other = TerminalSession(
      machineId: 'm',
      agentId: 'b',
      agentName: 'Another',
      engineId: 'codex',
      send: (type, payload) async {
        frames.add((type, payload));
        return true;
      },
      sendBinary: (_) async => true,
    )..status = TerminalSessionStatus.takenOver;
    addTearDown(other.dispose);
    await pumpFab(
      tester,
      around: Center(
        child: VoiceMicFab(voice: voice, session: other),
      ),
    );
    backend.replies.add('ship it');
    await tester.tap(mic);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    expect(voice.transcript, 'ship it');

    other
      ..status = TerminalSessionStatus.controlling
      ..streamId = 's'
      ..setEngineId('terminal');
    await tester.pump();
    await tester.tap(mic);
    await tester.pumpAndSettle();
    expect(sentTurns(), ['ship it']);
    expect(frames.last.$2['agentId'], 'b');
    expect(frames.last.$2['engine'], 'codex');
  });

  testWidgets('a take the first transcriber hears as nothing still reaches the '
      'terminal, through the second', (tester) async {
    await pumpFab(tester);
    backend.offersFallback = true;
    backend.replies.addAll(['', 'ship it']);

    await tester.tap(mic);
    await tester.pump();
    await tester.tap(mic);
    await tester.pumpAndSettle();

    expect(backend.calls.map((call) => call.fallback), [false, true]);
    expect(sentTurns(), ['ship it']);
    expect(voice.notice, isNull);
    expect(voice.isIdle, isTrue);
  });

  testWidgets('a swipe down while it is heard again sends nothing', (
    tester,
  ) async {
    await pumpFab(tester);
    backend.offersFallback = true;
    final first = backend.pending = Completer<String>();

    await tester.tap(mic);
    await tester.pump();
    await tester.tap(mic);
    await tester.pump();
    final again = backend.pending = Completer<String>();
    first.complete('');
    await tester.pump();
    expect(voice.notice, VoiceNotice.tryingAgain);

    await tester.drag(mic, const Offset(0, 60));
    await tester.pump();
    expect(backend.calls.last.cancel.isCancelled, isTrue);
    again.complete('never mind');
    await tester.pumpAndSettle();

    expect(sentTurns(), isEmpty);
    expect(voice.isIdle, isTrue);
    // Called off, the take is dropped: nothing kept, no line (#5803).
    expect(voice.kept, isNull);
    expect(voice.notice, isNull);
  });

  testWidgets('VoiceOver can cancel a take while it is heard again', (
    tester,
  ) async {
    final handle = tester.ensureSemantics();
    await pumpFab(tester);
    backend.offersFallback = true;
    final first = backend.pending = Completer<String>();
    await tester.tap(mic);
    await tester.pump();
    await tester.tap(mic);
    await tester.pump();
    backend.pending = Completer<String>();
    first.complete('');
    await tester.pump();
    expect(voice.tryingAgain, isTrue);

    final node = tester.getSemantics(find.byType(VoiceMicButton));
    expect(
      node.getSemanticsData().customSemanticsActionIds,
      contains(
        CustomSemanticsAction.getIdentifier(
          const CustomSemanticsAction(label: 'Cancel'),
        ),
      ),
    );
    expect(node.getSemanticsData().hasAction(SemanticsAction.dismiss), isTrue);
    node.owner!.performAction(
      node.id,
      SemanticsAction.customAction,
      CustomSemanticsAction.getIdentifier(
        const CustomSemanticsAction(label: 'Cancel'),
      ),
    );
    await tester.pumpAndSettle();

    expect(backend.calls.last.cancel.isCancelled, isTrue);
    expect(sentTurns(), isEmpty);
    expect(voice.isIdle, isTrue);
    expect(voice.kept, isNull);
    handle.dispose();
  });

  testWidgets('a send that cannot land keeps the words for the next tap', (
    tester,
  ) async {
    await pumpFab(tester);
    backend.replies.add('ship it');

    await tester.tap(mic);
    await tester.pump();
    session.status = TerminalSessionStatus.takenOver;
    session.notifyListeners();
    await tester.pump();
    await tester.tap(mic);
    // Timed pumps, not `pumpAndSettle`: the capsule animates for as long as
    // the notice is up, so settling would run the clock past
    // [VoiceInputController.noticeLinger] and read the row after it cleared.
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));

    expect(sentTurns(), isEmpty);
    expect(voice.transcript, 'ship it');
    expect(voice.notice, VoiceNotice.notSent);

    // The notice goes by itself; the words it was about stay for the retry.
    await tester.pump(VoiceInputController.noticeLinger);
    expect(voice.notice, isNull);
    expect(voice.transcript, 'ship it');

    session.status = TerminalSessionStatus.controlling;
    session.notifyListeners();
    await tester.pump();
    await tester.tap(mic);
    await tester.pumpAndSettle();

    expect(sentTurns(), ['ship it']);
    expect(voice.isIdle, isTrue);
  });

  testWidgets('no talking while the terminal takes no input', (tester) async {
    session.status = TerminalSessionStatus.takenOver;
    await pumpFab(tester);

    await tester.tap(mic);
    await tester.pumpAndSettle();

    expect(recorder.starts, 0);
    expect(frames, isEmpty);
  });

  testWidgets(
    'VoiceOver can cancel a take — the swipe down is VoiceOver\'s own',
    (tester) async {
      final handle = tester.ensureSemantics();
      var cancelled = 0;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Center(
              child: VoiceMicButton(
                face: VoiceMicFace.listening,
                onPressed: () {},
                onSwipeDown: () => cancelled++,
              ),
            ),
          ),
        ),
      );
      final node = tester.getSemantics(find.byType(VoiceMicButton));
      // One word while the mic is open: a read-out sentence would land in the take.
      expect(node.label, 'Send');
      node.owner!.performAction(
        node.id,
        SemanticsAction.customAction,
        CustomSemanticsAction.getIdentifier(
          const CustomSemanticsAction(label: 'Cancel'),
        ),
      );
      node.owner!.performAction(node.id, SemanticsAction.dismiss);
      expect(cancelled, 2);
      handle.dispose();
    },
  );
}
