import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xterm/src/ui/custom_text_edit.dart';
import 'package:xterm/xterm.dart';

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

  testWidgets('a letter typed as Return is handled comes after the line', (
    tester,
  ) async {
    await mount(tester);
    await platform.type('ls');
    await tester.testTextInput.receiveAction(TextInputAction.newline);
    await tester.pump();
    await platform.key('a', hearFirst: false);
    await platform.type('b');
    expect(typedLine(sent), 'ls\rab');
  });

  testWidgets(
    'a letter typed as the Enter key is handled comes after the line',
    (tester) async {
      await mount(tester);
      await platform.type('ls');
      await tester.sendKeyEvent(LogicalKeyboardKey.enter);
      await tester.pump();
      await platform.key('a', hearFirst: false);
      await platform.type('b');
      expect(typedLine(sent), 'ls\rab');
    },
  );

  testWidgets(
    'on a phone keyboard, a letter typed as Return is handled comes after it',
    (tester) async {
      await mount(tester, deleteDetection: true);
      await platform.type('ls');
      await tester.testTextInput.receiveAction(TextInputAction.newline);
      await tester.pump();
      await platform.key('a', hearFirst: false);
      await platform.type('b');
      expect(typedLine(sent), 'ls\rab');
    },
  );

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

  testWidgets(
    'a letter in flight as the pane turns to another agent goes there alone',
    (tester) async {
      await mount(tester);
      await platform.type('fix draftr2s');
      final first = sent;
      sent = [];
      rebuild(() {
        terminal = newTerminal();
        owner = Object();
      });
      await tester.pump();
      await platform.key('w', hearFirst: false);
      await platform.type('i3');
      expect(typedLine(first), 'fix draftr2s');
      expect(typedLine(sent), 'wi3');
    },
  );

  testWidgets(
    'on macOS, a letter typed before the platform takes the space comes after it',
    (tester) async {
      await mount(tester);
      await platform.type('a');
      await tester.sendKeyEvent(
        LogicalKeyboardKey.space,
        character: ' ',
        platform: 'macos',
      );
      await platform.key('b', hearFirst: false);
      await platform.type('c');
      expect(typedLine(sent), 'a bc');
    },
    variant: TargetPlatformVariant.only(TargetPlatform.macOS),
  );

  testWidgets(
    'on macOS, a letter typed before the platform takes a delete stays after it',
    (tester) async {
      await mount(tester);
      await platform.type('abc');
      tester
          .state<CustomTextEditState>(find.byType(CustomTextEdit))
          .performSelector('deleteBackward:');
      // The selector is answered once the input transaction is over.
      await tester.pump(const Duration(milliseconds: 1));
      await platform.key('d', hearFirst: false);
      await platform.type('e');
      expect(typedLine(sent), 'abde');
    },
    variant: TargetPlatformVariant.only(TargetPlatform.macOS),
  );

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

  testWidgets(
    'a Pinyin word marked and committed as Return is handled comes after the line',
    (tester) async {
      await mount(tester);
      await platform.type('ls');
      await tester.testTextInput.receiveAction(TextInputAction.newline);
      await tester.pump();
      await platform.compose('n', hearFirst: false);
      await platform.compose('ni', hearFirst: false);
      await platform.commit('你', hearFirst: false);
      await platform.key('a');
      expect(typedLine(sent), 'ls\r你a');
    },
  );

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
}
