import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xterm/xterm.dart';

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

  for (final (os, variant) in [
    ('linux', TargetPlatform.linux),
    ('macos', TargetPlatform.macOS),
    ('windows', TargetPlatform.windows),
  ]) {
    testWidgets('Return pressed while a letter is on its way goes after it', (
      tester,
    ) async {
      await mount(tester);
      await platform.type('fi');
      await letterKey(tester, LogicalKeyboardKey.keyX, 'x', os);
      await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: os);
      await tester.pump();
      await platform.key('x');
      await tester.pump();
      expect(typedLine(sent), 'fix\r');
    }, variant: TargetPlatformVariant.only(variant));
  }

  testWidgets(
    'Backspace pressed while a letter is on its way takes that letter',
    (tester) async {
      await mount(tester);
      await platform.type('fi');
      await letterKey(tester, LogicalKeyboardKey.keyX, 'x', 'linux');
      await tester.sendKeyEvent(
        LogicalKeyboardKey.backspace,
        platform: 'linux',
      );
      await tester.pump();
      await platform.key('x');
      await tester.pump();
      expect(typedLine(sent), 'fi');
    },
    variant: TargetPlatformVariant.only(TargetPlatform.linux),
  );

  testWidgets(
    'a letter whose value never comes holds Return 100 ms at most, and still goes after it',
    (tester) async {
      await mount(tester);
      await platform.type('fi');
      await letterKey(tester, LogicalKeyboardKey.keyX, 'x', 'linux');
      await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: 'linux');
      await tester.pump(const Duration(milliseconds: 99));
      expect(typedLine(sent), 'fi', reason: 'held for the letter');
      await tester.pump(const Duration(milliseconds: 2));
      expect(typedLine(sent), 'fi\r', reason: 'the longest wait ran out');
      await platform.key('x');
      expect(sent.join(), 'fi\rx', reason: 'nothing is dropped');
    },
    variant: TargetPlatformVariant.only(TargetPlatform.linux),
  );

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
    testWidgets('a held-down Backspace behind letters on their way', (
      tester,
    ) async {
      await mount(tester);
      await platform.type('ls');
      await letterKey(tester, LogicalKeyboardKey.keyA, 'a', 'linux');
      await letterKey(tester, LogicalKeyboardKey.keyB, 'b', 'linux');
      await tester.sendKeyDownEvent(
        LogicalKeyboardKey.backspace,
        platform: 'linux',
      );
      await tester.sendKeyRepeatEvent(
        LogicalKeyboardKey.backspace,
        platform: 'linux',
      );
      await tester.sendKeyRepeatEvent(
        LogicalKeyboardKey.backspace,
        platform: 'linux',
      );
      await tester.sendKeyUpEvent(
        LogicalKeyboardKey.backspace,
        platform: 'linux',
      );
      await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: 'linux');
      await letterKey(tester, LogicalKeyboardKey.keyC, 'c', 'linux');
      await platform.type('abc');
      expect(sent.join(), 'lsab\x7f\x7f\x7f\rc');
    }, variant: TargetPlatformVariant.only(TargetPlatform.linux));

    testWidgets('a fast run of Return and letters', (tester) async {
      await mount(tester);
      await letterKey(tester, LogicalKeyboardKey.keyA, 'a', 'windows');
      await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: 'windows');
      await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: 'windows');
      await letterKey(tester, LogicalKeyboardKey.keyB, 'b', 'windows');
      await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: 'windows');
      await platform.key('a');
      await platform.key('b');
      expect(sent.join(), 'a\r\rb\r');
    }, variant: TargetPlatformVariant.only(TargetPlatform.windows));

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

  testWidgets('a letter typed after a held Return has its own 100 ms', (
    tester,
  ) async {
    await mount(tester);
    await letterKey(tester, LogicalKeyboardKey.keyA, 'a', 'windows');
    await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: 'windows');
    await tester.pump(const Duration(milliseconds: 50));
    await letterKey(tester, LogicalKeyboardKey.keyB, 'b', 'windows');
    await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: 'windows');
    await tester.pump(const Duration(milliseconds: 30));
    await platform.key('a');
    await tester.pump(const Duration(milliseconds: 25));
    await platform.key('b');
    expect(sent.join(), 'a\rb\r');
  }, variant: TargetPlatformVariant.only(TargetPlatform.windows));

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

  group('a value that cancels a delete still on its way', () {
    Future<void> selectors(WidgetTester tester, List<String> names) {
      final client =
          tester.testTextInput.log
                  .lastWhere((call) => call.method == 'TextInput.setClient')
                  .arguments[0]
              as int;
      return tester.binding.defaultBinaryMessenger.handlePlatformMessage(
        SystemChannels.textInput.name,
        SystemChannels.textInput.codec.encodeMethodCall(
          MethodCall('TextInputClient.performSelectors', [client, names]),
        ),
        (_) {},
      );
    }

    testWidgets('Telex: Return held behind w goes once ư is in', (
      tester,
    ) async {
      await mount(tester);
      await platform.type('tu');
      await letterKey(tester, LogicalKeyboardKey.keyW, 'w', 'macos');
      await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: 'macos');
      // Telex takes the `u` back itself and puts `ư` in its place.
      await selectors(tester, ['deleteBackward:']);
      await platform.replace('tư');
      expect(typedLine(sent), 'tư\r');
      await tester.pump(const Duration(milliseconds: 200));
      expect(typedLine(sent), 'tư\r');
    }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

    testWidgets('a busy Mac: the line is not typed again after Return', (
      tester,
    ) async {
      await mount(tester);
      await platform.type('fi');
      await tester.sendKeyEvent(
        LogicalKeyboardKey.backspace,
        platform: 'macos',
      );
      await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: 'macos');
      await letterKey(tester, LogicalKeyboardKey.keyX, 'x', 'macos');
      await platform.key('x', hearFirst: false);
      await tester.pump(const Duration(milliseconds: 200));
      expect(
        '\r'.allMatches(sent.join()).length,
        1,
        reason: sent.join().replaceAll('\r', r'\r'),
      );
      expect(sent.join(), isNot(contains('\rfi')));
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
