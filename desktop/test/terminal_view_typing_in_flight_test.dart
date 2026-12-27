import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xterm/src/ui/custom_text_edit.dart';
import 'package:xterm/xterm.dart';

import 'support/engine_input.dart';
import 'support/input_platform.dart';

/// The app sets the platform's input buffer now and then: empty after Return, its own space on
/// macOS, a deleted letter, another agent's empty line. That value is a message on its way, and
/// under load the platform takes a key or two on the buffer it had first. Every letter must
/// still reach the agent once, in order.
void main() {
  late List<String> sent;
  late Terminal terminal;
  late StateSetter rebuild;
  late Object owner;
  late InputPlatform platform;
  var readOnly = false;

  Terminal newTerminal() => Terminal(maxLines: 200, reflowEnabled: false)
    ..resize(80, 12)
    ..onOutput = sent.add;

  Future<void> mount(
    WidgetTester tester, {
    bool deleteDetection = false,
  }) async {
    sent = [];
    readOnly = false;
    terminal = newTerminal();
    owner = Object();
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: SizedBox(
            width: 900,
            height: 260,
            child: StatefulBuilder(
              builder: (context, setState) {
                rebuild = setState;
                return TerminalView(
                  terminal,
                  autofocus: true,
                  inputOwner: owner,
                  deleteDetection: deleteDetection,
                  readOnly: readOnly,
                );
              },
            ),
          ),
        ),
      ),
    );
    await tester.pump();
    platform = InputPlatform(tester);
  }

  testWidgets('a keyframe of the same agent leaves the buffer alone', (
    tester,
  ) async {
    await mount(tester);
    await platform.type('fix draftr2s');
    final sets = platform.sets;
    rebuild(() => terminal = newTerminal());
    await tester.pump();
    await platform.key('w', hearFirst: false);
    await platform.type('i3');
    expect(typedLine(sent), 'fix draftr2swi3');
    expect(platform.sets, sets, reason: 'nothing to set for the same agent');
  });

  testWidgets('a keyframe keeps the word Telex is still changing', (
    tester,
  ) async {
    await mount(tester);
    await platform.type('tu');
    rebuild(() => terminal = newTerminal());
    await tester.pump();
    // Telex: `w` after `u` gives `ư`, replacing the `u` it reads in the buffer.
    await platform.replace('tư');
    expect(typedLine(sent), 'tư');
  });

  testWidgets('a Pinyin word begun as Return is handled comes after the line', (
    tester,
  ) async {
    await mount(tester);
    await platform.type('ls');
    await tester.testTextInput.receiveAction(TextInputAction.newline);
    await tester.pump();
    await platform.compose('n', hearFirst: false);
    await platform.compose('ni');
    await platform.commit('你');
    expect(typedLine(sent), 'ls\r你');
  });

  testWidgets(
    'a dead key pressed as Return is handled makes its letter after the line',
    (tester) async {
      await mount(tester);
      await platform.type('ls');
      await tester.testTextInput.receiveAction(TextInputAction.newline);
      await tester.pump();
      await platform.compose('´', hearFirst: false);
      await platform.compose('´');
      await platform.commit('é');
      expect(typedLine(sent), 'ls\ré');
    },
  );

  testWidgets('a keyframe keeps the Pinyin word being composed', (
    tester,
  ) async {
    await mount(tester);
    await platform.type('a ');
    await platform.compose('ni');
    rebuild(() => terminal = newTerminal());
    await tester.pump();
    await platform.commit('你');
    expect(typedLine(sent), 'a 你');
  });

  Future<void> nativeDelete(WidgetTester tester) async {
    tester
        .state<CustomTextEditState>(find.byType(CustomTextEdit))
        .performSelector('deleteBackward:');
    // The selector is answered once the input transaction is over.
    await tester.pump(const Duration(milliseconds: 1));
  }

  group(
    'once the platform has taken what the app set, a value is read on it',
    () {
      testWidgets('a whole word after deletes', (tester) async {
        await mount(tester);
        await platform.type('nguyen');
        for (var i = 0; i < 6; i++) {
          await nativeDelete(tester);
          await platform.hear();
        }
        await platform.replace('nguyễn');
        expect(typedLine(sent), 'nguyễn');
      }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

      testWidgets('a few letters after two deletes', (tester) async {
        await mount(tester);
        await platform.type('cat');
        await nativeDelete(tester);
        await platform.hear();
        await nativeDelete(tester);
        await platform.hear();
        await platform.replace('cart');
        expect(typedLine(sent), 'cart');
      }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

      testWidgets('dictation after Return that starts like the line', (
        tester,
      ) async {
        await mount(tester);
        await platform.type('yes');
        await tester.sendKeyEvent(LogicalKeyboardKey.enter);
        await tester.pump();
        await platform.replace('yes ');
        expect(typedLine(sent), 'yes\ryes ');
        await platform.compose('ni');
        expect(
          tester
              .state<TerminalViewState>(find.byType(TerminalView))
              .debugComposingText,
          isNotNull,
          reason: 'its preview shows',
        );
        await platform.commit('你');
        expect(typedLine(sent), 'yes\ryes 你');
      });

      testWidgets('Telex in place after a delete', (tester) async {
        await mount(tester);
        await platform.type('tiêng');
        await nativeDelete(tester);
        await platform.replace('tiến');
        expect(typedLine(sent), 'tiến');
      }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

      testWidgets('Telex in place after the space', (tester) async {
        await mount(tester);
        await platform.type('toi');
        await tester.sendKeyEvent(
          LogicalKeyboardKey.space,
          character: ' ',
          platform: 'macos',
        );
        await platform.type('o');
        await platform.replace('toi ô');
        await platform.type('i');
        await platform.replace('toi ối');
        expect(typedLine(sent), 'toi ối');
      }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

      testWidgets('an emoji after deleting one', (tester) async {
        await mount(tester);
        await platform.replace('a😀');
        await nativeDelete(tester);
        await platform.replace('a😃');
        expect(typedLine(sent), 'a😃');
      }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));
    },
  );

  testWidgets(
    'a space typed while the pane takes no keys deletes nothing once it does',
    (tester) async {
      await mount(tester);
      await platform.type('quick');
      // The link is cut: the pane takes no keys, and the platform's buffer goes with it.
      rebuild(() => readOnly = true);
      await tester.pump();
      await tester.sendKeyEvent(
        LogicalKeyboardKey.space,
        character: ' ',
        platform: 'macos',
      );
      // It takes keys again, and the agent's screen comes again whole.
      rebuild(() {
        readOnly = false;
        terminal = newTerminal();
      });
      await tester.pump();
      await tester.pump();
      await platform.key('x');
      expect(sent.join(), isNot(contains('\x7f')));
    },
    variant: TargetPlatformVariant.only(TargetPlatform.macOS),
  );

  testWidgets('a resize between letters leaves the buffer alone', (
    tester,
  ) async {
    await mount(tester);
    await platform.type('ab');
    final sets = platform.sets;
    await tester.binding.setSurfaceSize(const Size(700, 400));
    await tester.pump();
    await platform.key('c', hearFirst: false);
    expect(typedLine(sent), 'abc');
    expect(platform.sets, sets);
    await tester.binding.setSurfaceSize(null);
  });

  group('in the engine\'s order', () {
    late EngineInput engine;

    Future<void> mountEngine(WidgetTester tester, String os) async {
      await mount(tester);
      engine = EngineInput(tester, os);
    }

    testWidgets(
      'a letter on its way as the input method answers Return comes after the line',
      (tester) async {
        await mountEngine(tester, 'linux');
        await engine.letters('ls');
        await engine.run();
        await engine.letters('a');
        await tester.testTextInput.receiveAction(TextInputAction.newline);
        await engine.letters('b');
        await engine.run();
        expect(typedLine(sent), 'ls\rab');
      },
      variant: TargetPlatformVariant.only(TargetPlatform.linux),
    );

    for (final (os, variant) in [
      ('linux', TargetPlatform.linux),
      ('macos', TargetPlatform.macOS),
      ('windows', TargetPlatform.windows),
    ]) {
      testWidgets('letters typed behind the Enter key come after the line', (
        tester,
      ) async {
        await mountEngine(tester, os);
        await engine.letters('ls');
        await engine.press(LogicalKeyboardKey.enter);
        await engine.letters('ab');
        await engine.run();
        expect(typedLine(sent), 'ls\rab');
        expect(engine.text, 'ab', reason: 'the buffer was emptied first');
      }, variant: TargetPlatformVariant.only(variant));
    }

    testWidgets(
      'a letter on its way as the pane turns to another agent goes there alone',
      (tester) async {
        await mountEngine(tester, 'linux');
        await engine.letters('fix draftr2s');
        await engine.run();
        final first = sent;
        sent = [];
        await engine.letters('w');
        rebuild(() {
          terminal = newTerminal();
          owner = Object();
        });
        await tester.pump();
        await engine.letters('i3');
        await engine.run();
        expect(typedLine(first), 'fix draftr2s');
        expect(typedLine(sent), 'wi3');
      },
      variant: TargetPlatformVariant.only(TargetPlatform.linux),
    );

    // macOS drops what it marked when the app sets a buffer with nothing marked
    // (FlutterTextInputPlugin setEditingState); GTK and Windows keep their input method's word.
    for (final (os, variant) in [('macos', TargetPlatform.macOS)]) {
      testWidgets(
        'a word marked as the pane turns to another agent is dropped there',
        (tester) async {
          await mountEngine(tester, os);
          await engine.letters('ls ');
          await engine.press(
            LogicalKeyboardKey.keyN,
            character: 'n',
            types: (engine) => engine.compose('n'),
          );
          await engine.run();
          final first = sent;
          sent = [];
          rebuild(() {
            terminal = newTerminal();
            owner = Object();
          });
          await tester.pump();
          await tester.pump();
          await engine.run();
          expect(typedLine(first), 'ls ');
          expect(engine.setsWhileMarked, 1, reason: 'its emptying drops it');
          expect(engine.text, '');
          expect(sent, isEmpty);
        },
        variant: TargetPlatformVariant.only(variant),
      );
    }

    testWidgets(
      'a dead key and its letter hold Return for the letter typed after them',
      (tester) async {
        await mountEngine(tester, 'linux');
        await engine.press(
          LogicalKeyboardKey.quote,
          types: (engine) => engine.compose('´'),
        );
        // Its letter ends the marked sign, then the platform commits the letter.
        await engine.press(
          LogicalKeyboardKey.keyE,
          character: 'e',
          typesEach: (engine) => [
            engine.compose(''),
            engine.commit(''),
            const TextEditingValue(
              text: 'é',
              selection: TextSelection.collapsed(offset: 1),
            ),
          ],
        );
        await engine.letters('s');
        await engine.press(LogicalKeyboardKey.enter);
        await engine.run();
        expect(typedLine(sent), 'és\r');
      },
      variant: TargetPlatformVariant.only(TargetPlatform.linux),
    );

    testWidgets('an input method that deletes around the caret, then commits, holds Return for the '
        'letter after', (tester) async {
      await mountEngine(tester, 'linux');
      await engine.letters('viet');
      await engine.run();
      // Telex by surrounding text: 'j' deletes 'et', then commits 'ệt'.
      await engine.press(
        LogicalKeyboardKey.keyJ,
        character: 'j',
        typesEach: (engine) => [engine.reshape(2, ''), engine.reshape(2, 'ệt')],
      );
      await engine.letters('x');
      await engine.press(LogicalKeyboardKey.enter);
      await engine.run();
      expect(typedLine(sent), 'việtx\r');
    }, variant: TargetPlatformVariant.only(TargetPlatform.linux));

    testWidgets(
      'a Return pressed after the platform took an earlier question waits for its own answer',
      (tester) async {
        await mountEngine(tester, 'linux');
        await engine.press(LogicalKeyboardKey.quote, types: (engine) => null);
        // The pane turns to another agent: its emptying asks what is still to be typed.
        sent = [];
        rebuild(() {
          terminal = newTerminal();
          owner = Object();
        });
        await tester.pump();
        await tester.pump();
        // The platform types nothing for that key, and takes the question.
        await engine.step();
        await engine.step();
        // Before its answer comes up, a letter and Return.
        await engine.letters('x');
        await engine.press(LogicalKeyboardKey.enter);
        await engine.run();
        expect(typedLine(sent), 'x\r');
      },
      variant: TargetPlatformVariant.only(TargetPlatform.linux),
    );

    testWidgets(
      'a letter on its way at a paste still holds a Return typed after it',
      (tester) async {
        await mountEngine(tester, 'linux');
        await engine.letters('a');
        tester.state<TerminalViewState>(find.byType(TerminalView)).sendHeld();
        await engine.letters('b');
        await engine.press(LogicalKeyboardKey.enter);
        await engine.run();
        expect(typedLine(sent), 'ab\r');
      },
      variant: TargetPlatformVariant.only(TargetPlatform.linux),
    );

    testWidgets('on macOS, letters typed behind the space come after it', (
      tester,
    ) async {
      await mountEngine(tester, 'macos');
      await engine.letters('a bc');
      expect(typedLine(sent), 'a bc');
    }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

    testWidgets('on macOS, letters typed behind a delete stay after it', (
      tester,
    ) async {
      await mountEngine(tester, 'macos');
      await engine.letters('abc');
      await engine.press(LogicalKeyboardKey.backspace);
      await engine.letters('de');
      expect(typedLine(sent), 'abde');
    }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

    testWidgets(
      'a Pinyin word marked and committed behind Return comes after the line',
      (tester) async {
        await mountEngine(tester, 'linux');
        await engine.letters('ls');
        await engine.run();
        await engine.press(LogicalKeyboardKey.enter);
        for (final (key, letter, word) in [
          (LogicalKeyboardKey.keyN, 'n', 'n'),
          (LogicalKeyboardKey.keyI, 'i', 'ni'),
        ]) {
          await engine.press(
            key,
            character: letter,
            types: (engine) => engine.compose(word),
          );
        }
        await engine.press(
          LogicalKeyboardKey.space,
          character: ' ',
          types: (engine) => engine.commit('你'),
        );
        await engine.letters('a');
        await engine.run();
        expect(typedLine(sent), 'ls\r你a');
        expect(engine.setsWhileMarked, 0);
      },
      variant: TargetPlatformVariant.only(TargetPlatform.linux),
    );
  });
}
