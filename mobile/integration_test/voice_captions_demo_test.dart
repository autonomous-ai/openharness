import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';

import 'package:harness_mobile/demo/main_sample.dart' as sample;
import 'package:harness_mobile/phone/terminal_page.dart';
import 'package:harness_mobile/phone/voice_language_store.dart';

/// "Words while you speak" (#5723), walked at a person's pace in the sample, for a screen
/// recording: fix-login, the voice language set to Tiếng Việt in the mic's language menu, a short
/// take that plays out and is sent, then a long take whose card is opened whole and closed.
/// Not a test of anything the unit and widget tests do not already check.
///
///     xcrun simctl io booted recordVideo --codec=h264 --force captions.mp4 &
///     flutter drive -d "iPhone 17e" --driver=test_driver/journey_driver.dart \
///       --target=integration_test/voice_captions_demo_test.dart
///
/// It prints `DEMO_START` and `DEMO_END <ms since epoch>`, to trim the recording by. The voice
/// language it found is put back at the end.
void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('words while you speak', (tester) async {
    final mic = find.byKey(const ValueKey('voice-mic'));
    final card = find.byKey(const ValueKey('voice-captions'));

    String state() {
      final pages = find.byType(TerminalPage);
      if (pages.evaluate().isEmpty) return 'no page';
      final voice = tester.widget<TerminalPage>(pages.first).voice;
      return '${voice.status} ${voice.notice} ${voice.words}';
    }

    /// Real time, a frame at a time: the sample's words arrive on its own clock.
    Future<void> wait(int ms) async {
      for (var elapsed = 0; elapsed < ms; elapsed += 50) {
        await tester.pump(const Duration(milliseconds: 50));
      }
    }

    /// Frames until [done], for at most [limitMs].
    Future<void> until(
      String what,
      bool Function() done, {
      int limitMs = 15000,
    }) async {
      for (var elapsed = 0; !done(); elapsed += 50) {
        if (elapsed > limitMs) {
          fail(
            'never saw: $what (mics ${mic.evaluate().length}, '
            'cards ${card.evaluate().length}, ${state()})',
          );
        }
        await tester.pump(const Duration(milliseconds: 50));
      }
    }

    String words() {
      final text = find.descendant(
        of: find.byKey(const ValueKey('voice-captions-words')),
        matching: find.byType(RichText),
      );
      if (text.evaluate().isEmpty) return '';
      return tester.widget<RichText>(text.first).text.toPlainText();
    }

    // ⚠️ **The device's pointer events go to the app**, or a long press kills the mic for the rest of
    // the run: the menu's route push cancels the finger still down (`NavigatorState`'s
    // `_cancelActivePointers`), and this binding takes that cancel for a device event: it is routed
    // to the test's dispatcher, which ignores it, and its hit test dropped, so the gesture
    // recognizers never hear the cancel nor the later up, and wait for that finger forever. On a
    // phone the cancel reaches them. Put back in `finally`: the binding checks it at the test's end.
    final live = tester.binding as LiveTestWidgetsFlutterBinding;
    live.shouldPropagateDevicePointerEvents = true;
    final before = voiceLanguageStore.value;
    try {
      await sample.main();
      final harness = find.text('fix-login', findRichText: true);
      await until('the sample', () => harness.evaluate().isNotEmpty);
      await wait(1500);
      // ignore: avoid_print
      print('DEMO_START ${DateTime.now().millisecondsSinceEpoch}');

      await tester.tap(harness.first);
      await until('the mic', () => mic.evaluate().isNotEmpty);
      await wait(2000);

      // The language, from the mic's long press.
      await tester.longPress(mic);
      final vietnamese = find.text('Tiếng Việt');
      await until('the language menu', () => vietnamese.evaluate().isNotEmpty);
      await wait(1500);
      await tester.tap(vietnamese.last);
      await until(
        'the menu closed',
        () => vietnamese.evaluate().isEmpty && voiceLanguageStore.value == 'vi',
      );
      await wait(1500);

      // A short take, at its own pace: listening, the words arriving, then all of them.
      await tester.tap(mic);
      await until('the card', () => card.evaluate().isNotEmpty);
      await until('the first words', () => words().startsWith('Sửa'));
      await until('the whole sentence', () => words().endsWith('nhé.'));
      await wait(2000);

      // Stop: the final words, sent, and the card lifts away.
      await tester.tap(mic);
      await until('the card gone', () => card.evaluate().isEmpty);
      await wait(2000);

      // The long take: older lines scroll away, the card says how many words.
      await tester.tap(mic);
      final speaking = Stopwatch()..start();
      await until('the card', () => card.evaluate().isNotEmpty);
      await until(
        'a long take',
        () => find.textContaining('words · tap for all').evaluate().isNotEmpty,
        limitMs: 20000,
      );
      // About 15 s of speaking, from the take's start.
      await until(
        '15 s of speaking',
        () => speaking.elapsed >= const Duration(seconds: 15),
      );

      // The whole take, tapped open, then closed.
      await tester.tap(card);
      await wait(2500);
      await tester.tap(card);
      await wait(1500);

      await tester.tap(mic);
      await until('the card gone', () => card.evaluate().isEmpty);
      await wait(2000);
      // ignore: avoid_print
      print('DEMO_END ${DateTime.now().millisecondsSinceEpoch}');
    } finally {
      await voiceLanguageStore.select(before);
      live.shouldPropagateDevicePointerEvents = false;
    }
  });
}
