import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xterm/xterm.dart';

import 'support/engine_input.dart';
import 'support/input_platform.dart';

/// A letter goes to the app as a key first, which the app leaves to the input method, and comes
/// back as a value a moment later. Return and Backspace on Linux are sent from their key at once.
/// While the app is busy the letter is still on its way when they are pressed: they must still
/// reach the agent after it.
void main() {
  late List<String> sent;
  late InputPlatform platform;

  Future<void> mount(WidgetTester tester) async {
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
    platform = InputPlatform(tester);
  }

  /// [letter]'s key, which the app leaves to the input method: its value has not come yet.
  Future<void> letterKey(
    WidgetTester tester,
    LogicalKeyboardKey key,
    String letter,
    String os,
  ) async {
    expect(
      await tester.sendKeyEvent(key, character: letter, platform: os),
      isFalse,
      reason: 'the input method types it',
    );
  }

  group('a stop never waits', () {
    testWidgets('Esc goes at once while a letter is on its way', (
      tester,
    ) async {
      await mount(tester);
      await platform.type('fi');
      await letterKey(tester, LogicalKeyboardKey.keyX, 'x', 'linux');
      await tester.sendKeyEvent(LogicalKeyboardKey.escape, platform: 'linux');
      expect(sent.join(), 'fi\x1b');
      await platform.key('x');
      expect(sent.join(), 'fi\x1bx');
    }, variant: TargetPlatformVariant.only(TargetPlatform.linux));

    testWidgets('Ctrl-C goes at once, after a Return held before it', (
      tester,
    ) async {
      await mount(tester);
      await platform.type('fi');
      await letterKey(tester, LogicalKeyboardKey.keyX, 'x', 'linux');
      await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: 'linux');
      await tester.sendKeyDownEvent(
        LogicalKeyboardKey.controlLeft,
        platform: 'linux',
      );
      await tester.sendKeyEvent(
        LogicalKeyboardKey.keyC,
        character: 'c',
        platform: 'linux',
      );
      await tester.sendKeyUpEvent(
        LogicalKeyboardKey.controlLeft,
        platform: 'linux',
      );
      expect(sent.join(), 'fi\r\x03');
      await platform.key('x');
      expect(sent.join(), 'fi\r\x03x');
    }, variant: TargetPlatformVariant.only(TargetPlatform.linux));
  });

  group('order and count', () {
    testWidgets('Return behind a Backspace macOS deletes itself', (
      tester,
    ) async {
      await mount(tester);
      await platform.type('fi');
      expect(
        await tester.sendKeyEvent(
          LogicalKeyboardKey.backspace,
          platform: 'macos',
        ),
        isFalse,
        reason: 'AppKit sends it back as deleteBackward:, applied a turn later',
      );
      await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: 'macos');
      await tester.pump(const Duration(milliseconds: 1));
      expect(sent.join(), 'fi\x7f\r');
    }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));
  });

  testWidgets(
    'a letter held down on macOS opens the accent menu: its repeats are not waited for',
    (tester) async {
      await mount(tester);
      await tester.sendKeyDownEvent(
        LogicalKeyboardKey.keyE,
        character: 'e',
        platform: 'macos',
      );
      await tester.sendKeyRepeatEvent(
        LogicalKeyboardKey.keyE,
        character: 'e',
        platform: 'macos',
      );
      await tester.sendKeyUpEvent(LogicalKeyboardKey.keyE, platform: 'macos');
      await platform.key('e');
      await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: 'macos');
      expect(sent.join(), 'e\r');
    },
    variant: TargetPlatformVariant.only(TargetPlatform.macOS),
  );

  group('the input method on macOS', () {
    testWidgets('two spaces behind a Backspace are the app\'s own, after it', (
      tester,
    ) async {
      await mount(tester);
      await platform.type('fi');
      expect(
        await tester.sendKeyEvent(
          LogicalKeyboardKey.backspace,
          platform: 'macos',
        ),
        isFalse,
      );
      for (var press = 0; press < 2; press++) {
        expect(
          await tester.sendKeyEvent(
            LogicalKeyboardKey.space,
            character: ' ',
            platform: 'macos',
          ),
          isTrue,
          reason: 'macOS would make ". " of two spaces it is given',
        );
      }
      await tester.pump(const Duration(milliseconds: 1));
      expect(sent.join(), 'fi\x7f  ');
    }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

    testWidgets(
      'a held space whose turn comes as a word is marked stays out of the word',
      (tester) async {
        await mount(tester);
        // A key whose value never comes, then the space behind it.
        await letterKey(tester, LogicalKeyboardKey.keyA, 'a', 'macos');
        await tester.sendKeyEvent(
          LogicalKeyboardKey.space,
          character: ' ',
          platform: 'macos',
        );
        await platform.compose('k');
        await platform.commit('か');
        expect(sent.join(), ' か');
      },
      variant: TargetPlatformVariant.only(TargetPlatform.macOS),
    );

    testWidgets('a space while a word is marked is the input method\'s', (
      tester,
    ) async {
      await mount(tester);
      await letterKey(tester, LogicalKeyboardKey.keyN, 'n', 'macos');
      // macOS gives a key's value before it hands the app the next key.
      await platform.compose('n');
      expect(
        await tester.sendKeyEvent(
          LogicalKeyboardKey.space,
          character: ' ',
          platform: 'macos',
        ),
        isFalse,
      );
      await platform.commit('ん');
      expect(sent.join(), 'ん');
    }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

    testWidgets('a word marked while Return waited stays marked', (
      tester,
    ) async {
      await mount(tester);
      await letterKey(tester, LogicalKeyboardKey.keyN, 'n', 'macos');
      await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: 'macos');
      final sets = platform.sets;
      await platform.compose('n');
      expect(sent.join(), '\r');
      expect(platform.sets, sets, reason: 'the marked letter is not wiped');
      await platform.commit('ん');
      expect(sent.join(), '\rん');
    }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));
  });

  group('in the engine\'s order', () {
    late EngineInput engine;

    Future<void> mountEngine(WidgetTester tester, String os) async {
      await mount(tester);
      engine = EngineInput(tester, os);
    }

    Future<void> press(LogicalKeyboardKey key) => engine.press(key);

    for (final (os, variant) in [
      ('linux', TargetPlatform.linux),
      ('macos', TargetPlatform.macOS),
      ('windows', TargetPlatform.windows),
    ]) {
      testWidgets('Return pressed while a letter is on its way goes after it', (
        tester,
      ) async {
        await mountEngine(tester, os);
        await engine.letters('fi');
        await engine.run();
        await engine.letters('x');
        await press(LogicalKeyboardKey.enter);
        await engine.run();
        expect(sent.join(), 'fix\r');
      }, variant: TargetPlatformVariant.only(variant));
    }

    testWidgets(
      'Backspace pressed while a letter is on its way takes that letter',
      (tester) async {
        await mountEngine(tester, 'linux');
        await engine.letters('fi');
        await engine.run();
        await engine.letters('x');
        await press(LogicalKeyboardKey.backspace);
        await engine.run();
        expect(typedLine(sent), 'fi');
      },
      variant: TargetPlatformVariant.only(TargetPlatform.linux),
    );

    testWidgets(
      'a key that types nothing holds Return only until the platform has typed it',
      (tester) async {
        await mountEngine(tester, 'linux');
        await engine.letters('fi');
        await engine.run();
        await engine.press(
          LogicalKeyboardKey.keyX,
          character: 'x',
          types: (_) => null,
        );
        await press(LogicalKeyboardKey.enter);
        await tester.pump(const Duration(seconds: 1));
        expect(sent.join(), 'fi', reason: 'no clock lets Return go');
        await engine.run();
        expect(sent.join(), 'fi\r');
      },
      variant: TargetPlatformVariant.only(TargetPlatform.linux),
    );

    testWidgets('a held-down Backspace behind letters on their way', (
      tester,
    ) async {
      await mountEngine(tester, 'linux');
      await engine.letters('ls');
      await engine.run();
      await engine.letters('ab');
      await tester.sendKeyDownEvent(
        LogicalKeyboardKey.backspace,
        platform: 'linux',
      );
      for (var repeat = 0; repeat < 2; repeat++) {
        await tester.sendKeyRepeatEvent(
          LogicalKeyboardKey.backspace,
          platform: 'linux',
        );
      }
      await tester.sendKeyUpEvent(
        LogicalKeyboardKey.backspace,
        platform: 'linux',
      );
      await press(LogicalKeyboardKey.enter);
      await engine.letters('c');
      await engine.run();
      expect(sent.join(), 'lsab\x7f\x7f\x7f\rc');
    }, variant: TargetPlatformVariant.only(TargetPlatform.linux));

    testWidgets('a fast run of Return and letters', (tester) async {
      await mountEngine(tester, 'linux');
      await engine.letters('a');
      await press(LogicalKeyboardKey.enter);
      await press(LogicalKeyboardKey.enter);
      await engine.letters('b');
      await press(LogicalKeyboardKey.enter);
      await engine.run();
      expect(sent.join(), 'a\r\rb\r');
    }, variant: TargetPlatformVariant.only(TargetPlatform.linux));

    testWidgets('Telex on macOS: Return behind w goes once ư is in', (
      tester,
    ) async {
      await mountEngine(tester, 'macos');
      await engine.letters('tu');
      // Telex takes the `u` back itself and puts `ư` in its place.
      await engine.press(
        LogicalKeyboardKey.keyW,
        character: 'w',
        types: (engine) => engine.reshape(1, 'ư'),
      );
      await press(LogicalKeyboardKey.enter);
      expect(typedLine(sent), 'tư\r');
    }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

    testWidgets('a busy Mac: the line is not typed again after Return', (
      tester,
    ) async {
      await mountEngine(tester, 'macos');
      await engine.letters('fi');
      await press(LogicalKeyboardKey.backspace);
      await press(LogicalKeyboardKey.enter);
      await engine.letters('x');
      await tester.pump(const Duration(milliseconds: 200));
      expect(sent.join(), 'fi\x7f\rx');
    }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));
  });

  group('the view changing', () {
    Future<(Terminal, List<String>)> another(
      WidgetTester tester, {
      Object? owner,
    }) async {
      final out = <String>[];
      final terminal = Terminal(maxLines: 200, reflowEnabled: false)
        ..resize(80, 12)
        ..onOutput = out.add;
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SizedBox(
              width: 900,
              height: 260,
              child: TerminalView(terminal, autofocus: true, inputOwner: owner),
            ),
          ),
        ),
      );
      return (terminal, out);
    }

    testWidgets('closing it sends what is held, each once', (tester) async {
      await mount(tester);
      await platform.type('fi');
      await letterKey(tester, LogicalKeyboardKey.keyX, 'x', 'linux');
      await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: 'linux');
      await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: 'linux');
      await tester.pumpWidget(const SizedBox());
      expect(tester.takeException(), isNull);
      expect(sent.join(), 'fi\r\r');
      await tester.pump(const Duration(milliseconds: 200));
      expect(sent.join(), 'fi\r\r');
    }, variant: TargetPlatformVariant.only(TargetPlatform.linux));

    testWidgets('another agent: what is held goes to the one it was typed at', (
      tester,
    ) async {
      await mount(tester);
      await letterKey(tester, LogicalKeyboardKey.keyX, 'x', 'linux');
      await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: 'linux');
      final (_, other) = await another(tester);
      expect(sent.join(), '\r');
      expect(other, isEmpty);
    }, variant: TargetPlatformVariant.only(TargetPlatform.linux));
  });

  testWidgets('with nothing on its way Return goes at once', (tester) async {
    await mount(tester);
    await platform.type('fix');
    await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: 'linux');
    expect(sent.join(), 'fix\r');
  }, variant: TargetPlatformVariant.only(TargetPlatform.linux));

  group('as today', () {
    testWidgets('a dead key\'s letter, then Return', (tester) async {
      await mount(tester);
      await platform.type('caf');
      await platform.compose('´');
      await platform.commit('é');
      await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: 'linux');
      await tester.pump();
      expect(typedLine(sent), 'café\r');
    }, variant: TargetPlatformVariant.only(TargetPlatform.linux));

    testWidgets('Telex changing a letter, then Return', (tester) async {
      await mount(tester);
      await platform.type('tu');
      // Telex: `w` after `u` gives `ư`, replacing the `u` it reads in the buffer.
      await platform.replace('tư');
      await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: 'macos');
      await tester.pump();
      expect(typedLine(sent), 'tư\r');
    }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

    testWidgets('Return while a word is marked is the input method\'s', (
      tester,
    ) async {
      await mount(tester);
      await platform.compose('ni');
      expect(
        await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: 'macos'),
        isFalse,
      );
      await platform.commit('ni');
      expect(typedLine(sent), 'ni');
    }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));
  });
}
