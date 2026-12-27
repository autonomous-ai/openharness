import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xterm/xterm.dart';

import 'support/engine_input.dart';
import 'support/input_platform.dart' show typedLine;

/// A value belongs to the one buffer the pane knows: the pane changes the computer's buffer only
/// once nothing more can be typed on the one it has (#6321). The platform here keeps the engine's
/// order: the app's answers to keys, its sets and its questions in one queue; values straight in.
void main() {
  late List<String> sent;
  late EngineInput platform;

  Future<void> mount(WidgetTester tester, String os) async {
    sent = [];
    final terminal = Terminal(maxLines: 200, reflowEnabled: false)
      ..resize(80, 12)
      ..onOutput = sent.add;
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SizedBox(
            width: 900,
            height: 260,
            child: TerminalView(terminal, autofocus: true),
          ),
        ),
      ),
    );
    await tester.pump();
    platform = EngineInput(tester, os);
  }

  /// The app stands still longer than any wait a key could have.
  Future<void> standStill(WidgetTester tester) =>
      tester.pump(const Duration(milliseconds: 400));

  Future<void> enter() => platform.press(LogicalKeyboardKey.enter);

  for (final (os, variant) in [
    ('linux', TargetPlatform.linux),
    ('macos', TargetPlatform.macOS),
    ('windows', TargetPlatform.windows),
  ]) {
    testWidgets(
      'two words, each with its Return, pressed while the app stands still: both whole',
      (tester) async {
        await mount(tester, os);
        for (var round = 0; round < 2; round++) {
          await platform.letters('fix');
          await enter();
          await standStill(tester);
          await platform.run();
        }
        expect(sent.join(), 'fix\rfix\r');
      },
      variant: TargetPlatformVariant.only(variant),
    );
  }

  group('Return seals the line before it', () {
    for (final (key, letter, word) in [
      (LogicalKeyboardKey.keyJ, 'j', 'việt'),
      (LogicalKeyboardKey.keyS, 's', 'viết'),
      (LogicalKeyboardKey.keyF, 'f', 'viềt'),
    ]) {
      testWidgets(
        "a Telex '$letter' typed on the sent word is its own letter, not a change to it",
        (tester) async {
          await mount(tester, 'linux');
          await platform.letters('viet');
          await enter();
          await platform.press(
            key,
            character: letter,
            types: (platform) => platform.text.endsWith('viet')
                ? platform.reshape(4, word)
                : platform.commit(letter),
          );
          await platform.letters('q');
          await platform.run();
          expect(sent.join(), 'viet\r${letter}q');
        },
        variant: TargetPlatformVariant.only(TargetPlatform.linux),
      );
    }

    testWidgets('an input method that deletes the sent word around the caret, then commits it, '
        'gives the letter alone', (tester) async {
      await mount(tester, 'linux');
      await platform.letters('viet');
      await enter();
      // Telex by surrounding text: the platform deletes 'et', then commits 'ệt'.
      await platform.press(
        LogicalKeyboardKey.keyJ,
        character: 'j',
        typesEach: (platform) => platform.text.endsWith('viet')
            ? [platform.reshape(2, ''), platform.reshape(2, 'ệt')]
            : [platform.commit('j')],
      );
      await platform.letters('q');
      await platform.run();
      expect(sent.join(), 'viet\rjq');
    }, variant: TargetPlatformVariant.only(TargetPlatform.linux));
  });

  testWidgets(
    "a word the input method marks before Return reaches the app is not cut by Return's emptying",
    (tester) async {
      await mount(tester, 'linux');
      await platform.letters('ls');
      await platform.run();
      // The next word's first letter is marked before the app sees the Return typed before it.
      await platform.press(
        LogicalKeyboardKey.keyT,
        character: 't',
        types: (platform) => platform.compose('t'),
      );
      await platform.run();
      await enter();
      await platform.run();
      for (final (key, letter, word) in [
        (LogicalKeyboardKey.keyI, 'i', 'ti'),
        (LogicalKeyboardKey.keyE, 'e', 'tie'),
        (LogicalKeyboardKey.keyE, 'e', 'tiê'),
        (LogicalKeyboardKey.keyS, 's', 'tiế'),
        (LogicalKeyboardKey.keyN, 'n', 'tiến'),
        (LogicalKeyboardKey.keyG, 'g', 'tiếng'),
      ]) {
        await platform.press(
          key,
          character: letter,
          types: (platform) => platform.compose(word),
        );
        await platform.run();
      }
      await platform.press(
        LogicalKeyboardKey.space,
        character: ' ',
        types: (platform) => platform.commit('tiếng '),
      );
      await platform.run();
      expect(platform.setsWhileMarked, 0, reason: 'a set never cuts a word');
      expect(typedLine(sent), 'ls\rtiếng ');
      // Once the word is in, the line before Return leaves the buffer; the word stays for Telex.
      expect(platform.text, 'tiếng ');
    },
    variant: TargetPlatformVariant.only(TargetPlatform.linux),
  );

  testWidgets(
    'a Return held for a letter waits with it while nothing is answered, and goes at the close',
    (tester) async {
      await mount(tester, 'linux');
      await platform.letters('x');
      await enter();
      await tester.pump(const Duration(seconds: 2));
      expect(sent, isEmpty, reason: 'no wait lets Return pass the letter');
      await tester.pumpWidget(const SizedBox());
      expect(sent.join(), '\r');
    },
    variant: TargetPlatformVariant.only(TargetPlatform.linux),
  );
}
