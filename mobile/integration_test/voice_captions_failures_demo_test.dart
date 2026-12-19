// A command-line walk-through: printing is its interface.
// ignore_for_file: avoid_print

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';

import 'package:harness_mobile/demo/main_sample.dart' as sample;
import 'package:harness_mobile/demo/sample_voice.dart';

/// The captions card's failure states (#5734), walked in the sample at a person's pace for stills:
/// no words yet, the second try's wait, live words paused, offline, couldn't transcribe, and a take
/// called off, brought back with Undo and sent. The faults are the sample's own scripted takes
/// ([SampleTranscriber.faults]); the real client is untouched.
///
///     xcrun simctl io booted recordVideo --codec=h264 --force failures.mp4 &
///     flutter drive -d "iPhone 17e" --driver=test_driver/journey_driver.dart \
///       --target=integration_test/voice_captions_failures_demo_test.dart
///
/// It prints `STATE <name> <ms since epoch>` as each state is up, held for about 2.5 s after.
void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('the failure states', (tester) async {
    final mic = find.byKey(const ValueKey('voice-mic'));
    final card = find.byKey(const ValueKey('voice-captions'));
    Finder button(String label) =>
        find.byKey(ValueKey('voice-captions-$label'));

    /// Real time, a frame at a time: the sample's takes run on its own clock.
    Future<void> wait(int ms) async {
      for (var elapsed = 0; elapsed < ms; elapsed += 50) {
        await tester.pump(const Duration(milliseconds: 50));
      }
    }

    Future<void> until(String what, bool Function() done) async {
      for (var elapsed = 0; !done(); elapsed += 50) {
        if (elapsed > 20000) fail('never saw: $what');
        await tester.pump(const Duration(milliseconds: 50));
      }
    }

    bool shows(String text) => find.textContaining(text).evaluate().isNotEmpty;

    Future<void> state(String name) async {
      print('STATE $name ${DateTime.now().millisecondsSinceEpoch}');
      await wait(2500);
    }

    SampleTranscriber.faults
      ..clear()
      ..addAll([SampleFault.noWords, SampleFault.dropped, SampleFault.failed]);
    try {
      await sample.main();
      final harness = find.text('fix-login', findRichText: true);
      await until('the sample', () => harness.evaluate().isNotEmpty);
      await tester.tap(harness.first);
      await until('the mic', () => mic.evaluate().isNotEmpty);
      await wait(1500);

      // Speaking, and no words come back.
      await tester.tap(mic);
      await until('no words yet', () => shows('hearing you · no words yet'));
      await state('no-words-yet');
      // Stopped: the whole take goes to the second transcriber, which takes its time.
      await tester.tap(mic);
      await until(
        'the second try',
        () => find
            .byKey(const ValueKey('voice-captions-wait'))
            .evaluate()
            .isNotEmpty,
      );
      await state('second-try');
      await until('sent', () => card.evaluate().isEmpty);
      await wait(1500);

      // A few words, then the connection drops while the take runs.
      await tester.tap(mic);
      await until('live words paused', () => shows('live words paused'));
      await state('live-words-paused');
      // Stopped with no network: the whole take is kept.
      await tester.tap(mic);
      await until('offline', () => shows('offline · the whole take is kept'));
      await state('offline');
      await tester.tap(button('Delete'));
      await wait(1500);

      // The stream fails and so does the upload.
      await tester.tap(mic);
      await wait(2000);
      await tester.tap(mic);
      await until(
        "couldn't transcribe",
        () => shows("couldn't transcribe · audio kept"),
      );
      await state('couldnt-transcribe');
      await tester.tap(button('Delete'));
      await wait(1500);

      // A take called off, brought back with Undo, and sent.
      await tester.tap(mic);
      await wait(2500);
      await tester.drag(mic, const Offset(0, 60));
      await until('Undo', () => button('Undo').evaluate().isNotEmpty);
      await state('cancelled-undo');
      await tester.tap(button('Undo'));
      await until('back', () => shows('back · not sent'));
      await state('back-send');
      await tester.tap(button('Send'));
      await until('sent', () => card.evaluate().isEmpty);
      await wait(2000);
      print('STATE end ${DateTime.now().millisecondsSinceEpoch}');
    } finally {
      SampleTranscriber.faults.clear();
    }
  });
}
