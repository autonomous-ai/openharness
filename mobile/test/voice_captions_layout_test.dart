import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show RenderParagraph;
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/demo/sample_mode.dart';
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/voice_input_controller.dart';
import 'package:harness_mobile/phone/voice_mic_face.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart' as grid;
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/terminal/terminal_session.dart';

import 'voice_fakes.dart';

/// The captions card, the line above the mic and the mic, together on the smallest phones: nothing
/// cut, nothing over anything else (#5723). The iPhone 17e's 390 × 844, and the 375 × 667 of the
/// smallest iPhone the app lays out for; at the default text size and a larger one.
void main() {
  const sizes = {'iPhone 17e': Size(390, 844), 'smallest': Size(375, 667)};
  const scales = [1.0, 1.3];

  final card = find.byKey(const ValueKey('voice-captions'));
  final mic = find.byType(VoiceMicCore);

  /// Three rects stacked bottom to top — the mic, the line, the card — with none over another and
  /// all on the screen.
  void expectStacked(WidgetTester tester, Finder line, Size size) {
    final cardBox = tester.getRect(card);
    final lineBox = tester.getRect(line);
    final micBox = tester.getRect(mic);
    expect(
      cardBox.overlaps(lineBox),
      isFalse,
      reason: 'card $cardBox, line $lineBox',
    );
    expect(
      lineBox.overlaps(micBox),
      isFalse,
      reason: 'line $lineBox, mic $micBox',
    );
    expect(cardBox.bottom, lessThanOrEqualTo(lineBox.top));
    expect(lineBox.bottom, lessThanOrEqualTo(micBox.top));
    for (final box in [cardBox, lineBox, micBox]) {
      expect(box.left, greaterThanOrEqualTo(0));
      expect(box.right, lessThanOrEqualTo(size.width));
      expect(box.top, greaterThanOrEqualTo(0));
    }
    // The line says all of itself: no ellipsis, nothing cut.
    final text = tester.renderObject<RenderParagraph>(
      find.descendant(of: line, matching: find.byType(RichText)).first,
    );
    expect(text.didExceedMaxLines, isFalse);
    expect(tester.takeException(), isNull);
  }

  for (final MapEntry(key: phone, value: size) in sizes.entries) {
    for (final scale in scales) {
      testWidgets('$phone, text ×$scale: the card above a voice line above '
          'the mic', (tester) async {
        final app = AppNotifier(
          config: AppConfig.dev,
          authSession: AuthSession(),
          configStore: null,
        );
        final session =
            TerminalSession(
                machineId: 'm',
                agentId: 'a',
                agentName: 'Agent',
                engineId: 'claude',
                send: (_, _) async => true,
                sendBinary: (_) async => true,
              )
              ..status = TerminalSessionStatus.controlling
              ..streamId = 'stream';
        app.adoptSessionForTest(session);
        final language = ValueNotifier('vi');
        final recorder = FakeVoiceRecorder();
        final backend = FakeVoiceStreamBackend();
        final voice = VoiceInputController(
          transcriber: FakeTranscriber().call,
          recorder: recorder,
          language: language,
          stream: backend.dial,
        );
        addTearDown(() {
          voice.dispose();
          language.dispose();
          app.dispose();
        });
        await tester.binding.setSurfaceSize(size);
        addTearDown(() => tester.binding.setSurfaceSize(null));
        await tester.pumpWidget(
          MaterialApp(
            builder: (context, child) => MediaQuery(
              data: MediaQuery.of(context)
                  .copyWith(textScaler: TextScaler.linear(scale)),
              child: child!,
            ),
            home: TerminalPage(
              notifier: app,
              machineId: 'm',
              agentId: 'a',
              voice: voice,
            ),
          ),
        );
        await tester.pump(const Duration(milliseconds: 100));

        await tester.tap(find.byKey(const ValueKey('voice-mic')));
        await tester.pump();
        recorder.speak(400);
        backend.socket.partial(
          'Được rồi, mình muốn đổi cách trang đăng nhập xử lý khi token hết '
          'hạn. Hiện tại người dùng bị đẩy ra ngoài giữa chừng và mất hết.',
          isFinal: true,
          end: 0.4,
        );
        await tester.pump();
        // The socket goes mid-take: the line says so at once, under the card.
        backend.socket.drop();
        await tester.pump();

        expectStacked(
          tester,
          find.text('live words paused · still recording'),
          size,
        );
        voice.clear();
        await tester.pump();
      });
    }

    testWidgets('$phone: the card above the sample\'s needs-you line', (
      tester,
    ) async {
      tester.view.physicalSize = size * 3;
      tester.view.devicePixelRatio = 3;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        MaterialApp(
          theme: grid.buildAppTheme(brightness: Brightness.dark),
          home: Builder(
            builder: (context) => Scaffold(
              body: Center(
                child: TextButton(
                  onPressed: () => openSampleMode(context),
                  child: const Text('Try a sample'),
                ),
              ),
            ),
          ),
        ),
      );
      Future<void> settle(Duration total) async {
        for (
          var spent = Duration.zero;
          spent < total;
          spent += const Duration(milliseconds: 100)
        ) {
          await tester.pump(const Duration(milliseconds: 100));
        }
      }

      await tester.tap(find.text('Try a sample'));
      await settle(const Duration(seconds: 2));
      await tester.tap(find.text('fix-login', findRichText: true).first);
      await settle(const Duration(seconds: 2));
      final needsYou = find.textContaining('needs you');
      expect(needsYou, findsOneWidget);

      await tester.tap(mic);
      await settle(const Duration(seconds: 4));
      expect(card, findsOneWidget);

      expectStacked(tester, needsYou, size);

      // Leaving the sample takes its timers with it.
      final page = tester.widget<TerminalPage>(find.byType(TerminalPage));
      page.voice.clear();
      await tester.pumpWidget(const SizedBox());
      await settle(const Duration(seconds: 1));
    });
  }
}
