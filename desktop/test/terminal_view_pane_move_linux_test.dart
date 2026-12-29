import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xterm/xterm.dart';

import 'support/engine_input.dart';

/// A word an input method still marks when the keyboard moves to another pane, on Linux (#6298).
/// Its input method goes on with the word whatever pane the app has, so it lands whole in the pane
/// it was typed for, or nowhere: never cut, never in the other pane. Each test is a round the
/// Linux rig logged.
void main() {
  late List<List<String>> sent;
  late List<FocusNode> focus;
  late EngineInput engine;
  late ValueNotifier<bool> first;

  Future<void> mount(WidgetTester tester) async {
    sent = [<String>[], <String>[]];
    first = ValueNotifier(true);
    addTearDown(first.dispose);
    focus = [FocusNode(), FocusNode()];
    addTearDown(() {
      for (final node in focus) {
        node.dispose();
      }
    });
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Row(
            children: [
              for (var i = 0; i < 2; i++)
                SizedBox(
                  key: ValueKey('pane $i'),
                  width: 250,
                  height: 260,
                  child: ValueListenableBuilder(
                    valueListenable: first,
                    builder: (context, shown, child) =>
                        i == 0 && !shown ? const SizedBox() : child!,
                    child: TerminalView(
                      Terminal(maxLines: 200, reflowEnabled: false)
                        ..resize(40, 12)
                        ..onOutput = sent[i].add,
                      focusNode: focus[i],
                      autofocus: i == 0,
                      // F6 is the app's: it moves the keyboard ([keyMove]).
                      onKeyEvent: (node, event) =>
                          event.logicalKey == LogicalKeyboardKey.f6
                          ? KeyEventResult.handled
                          : KeyEventResult.ignored,
                    ),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
    await tester.pump();
    engine = EngineInput(tester, 'linux')..imTakesKeys = true;
  }

  /// The input method marks each of [steps] in turn: the keys are its own, the app hears none.
  Future<void> marks(List<String> steps) async {
    for (final step in steps) {
      await engine.press(
        LogicalKeyboardKey.keyA,
        character: 'a',
        types: (engine) => engine.compose(step),
      );
    }
    await engine.run();
  }

  /// The input method ends its mark and keeps the text, as when a modifier reaches it.
  Future<void> bareCommit() => engine.typesNow(
    ' ',
    types: (engine) => engine.commit(engine.marked.textInside(engine.text)),
  );

  /// Alt and the app's move key, held as the app moves the keyboard at once.
  Future<void> keyMove(WidgetTester tester) async {
    await tester.sendKeyDownEvent(
      LogicalKeyboardKey.altLeft,
      platform: 'linux',
    );
    await tester.sendKeyDownEvent(LogicalKeyboardKey.f6, platform: 'linux');
    focus[1].requestFocus();
    FocusManager.instance.applyFocusChangesIfNeeded();
    await tester.sendKeyUpEvent(LogicalKeyboardKey.f6, platform: 'linux');
    await tester.sendKeyUpEvent(LogicalKeyboardKey.altLeft, platform: 'linux');
    await tester.pump();
  }

  Future<void> clickMove(WidgetTester tester) async {
    await tester.tap(find.byKey(const ValueKey('pane 1')));
    await tester.pump(const Duration(milliseconds: 400));
  }

  /// The person types [letters]: on a word the input method still marks, they go on with it.
  Future<void> types(String letters) async {
    for (final letter in letters.split('')) {
      await engine.press(
        LogicalKeyboardKey.keyA,
        character: letter,
        types: (engine) => engine.marked.isCollapsed
            ? engine.commit(letter)
            : engine.compose('${engine.marked.textInside(engine.text)}$letter'),
      );
    }
    await engine.run();
  }

  /// Return: the input method commits what it marks, then the key goes on.
  Future<void> enter() async {
    if (!engine.marked.isCollapsed) {
      await engine.typesNow(
        ' ',
        types: (engine) => engine.commit(engine.marked.textInside(engine.text)),
      );
    }
    await engine.press(LogicalKeyboardKey.enter);
    await engine.run();
  }

  const newWord = ['V', 'Vi', 'Vie', 'Viê', 'Việ', 'Việt'];

  testWidgets(
    'a word begun after the move key\'s bare commit lands whole in the new pane, not "Vieẹt"',
    (tester) async {
      await mount(tester);
      await marks(['t', 'ti', 'tie', 'tiê', 'tiế', 'tiến']);
      await tester.sendKeyDownEvent(
        LogicalKeyboardKey.altLeft,
        platform: 'linux',
      );
      await bareCommit();
      await marks(['V']);
      await tester.sendKeyUpEvent(
        LogicalKeyboardKey.altLeft,
        platform: 'linux',
      );
      await keyMove(tester);
      await marks(newWord.skip(1).toList());
      await engine.typesNow(' ', types: (engine) => engine.commit('Việt'));
      await enter();
      expect(sent[0].join(), 'tiến');
      expect(sent[1].join(), 'Việt\r');
    },
    variant: TargetPlatformVariant.only(TargetPlatform.linux),
  );

  testWidgets(
    'a Return that finishes that word acts in the new pane, after it',
    (tester) async {
      await mount(tester);
      await marks(['tiến']);
      await bareCommit();
      await marks(['V']);
      await keyMove(tester);
      await marks(newWord.skip(1).toList());
      await engine.press(
        LogicalKeyboardKey.enter,
        types: (engine) => engine.commit('Việt'),
      );
      await engine.run();
      await types('ls');
      expect(sent[0].join(), 'tiến');
      expect(sent[1].join(), 'Việt\rls');
    },
    variant: TargetPlatformVariant.only(TargetPlatform.linux),
  );

  testWidgets(
    'a Return the input method takes to finish that word leaves the new pane its input',
    (tester) async {
      await mount(tester);
      await marks(['tiến']);
      await bareCommit();
      await marks(['V']);
      await keyMove(tester);
      final clients = engine.clientsSet;
      await marks(newWord.skip(1).toList());
      await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: 'linux');
      await engine.typesNow(' ', types: (engine) => engine.commit('Việt'));
      await engine.run();
      await types('ls');
      expect(engine.clientsSet, clients + 1);
      expect(sent[1].join(), 'Việtls');
    },
    variant: TargetPlatformVariant.only(TargetPlatform.linux),
  );

  testWidgets(
    'that word lands whole in the new pane when the input method finished it before the new input reached it, not "ẹt"',
    (tester) async {
      await mount(tester);
      await marks(['tiến']);
      await bareCommit();
      await marks(['V', 'Vi', 'Vie']);
      await keyMove(tester);
      for (final step in newWord.skip(3)) {
        await engine.typesNow(' ', types: (engine) => engine.compose(step));
      }
      await engine.typesNow(' ', types: (engine) => engine.commit('Việt'));
      await enter();
      expect(sent[0].join(), 'tiến');
      expect(sent[1].join(), 'Việt\r');
    },
    variant: TargetPlatformVariant.only(TargetPlatform.linux),
  );

  // A word that is not the next pane's ends at the move: the keys after it start afresh there.
  for (final (round, before, move, old)
      in <
        (
          String,
          Future<void> Function(WidgetTester),
          Future<void> Function(WidgetTester),
          String,
        )
      >[
        (
          'a commit with a space before the move',
          (tester) async {
            await marks(['tiến']);
            await engine.typesNow(
              ' ',
              types: (engine) => engine.commit('tiến '),
            );
            await marks(['V']);
          },
          keyMove,
          'tiến ',
        ),
        ('no commit', (tester) => marks(['tiến']), keyMove, ''),
        (
          'a key heard after the bare commit',
          (tester) async {
            await marks(['tiến']);
            await bareCommit();
            await tester.sendKeyEvent(
              LogicalKeyboardKey.shiftLeft,
              platform: 'linux',
            );
            await marks(['V']);
          },
          keyMove,
          'tiến',
        ),
        (
          'a bare commit, at a click',
          (tester) async {
            await marks(['tiến']);
            await bareCommit();
            await marks(['V']);
          },
          clickMove,
          'tiến',
        ),
        (
          'a bare commit, at a click with Shift held',
          (tester) async {
            await tester.sendKeyDownEvent(
              LogicalKeyboardKey.shiftLeft,
              platform: 'linux',
            );
            await marks(['tiến']);
            await bareCommit();
            await marks(['V']);
          },
          (tester) async {
            await clickMove(tester);
            await tester.sendKeyUpEvent(
              LogicalKeyboardKey.shiftLeft,
              platform: 'linux',
            );
          },
          'tiến',
        ),
      ]) {
    testWidgets(
      'after $round, the word marked at the move goes nowhere, whole, and the next keys are the new pane\'s',
      (tester) async {
        await mount(tester);
        await before(tester);
        await move(tester);
        await engine.run();
        await types('ls');
        await enter();
        expect(sent[0].join(), old);
        expect(sent[1].join(), 'ls\r');
      },
      variant: TargetPlatformVariant.only(TargetPlatform.linux),
    );
  }

  testWidgets('a pane closed while it keeps the word hands the input on', (
    tester,
  ) async {
    await mount(tester);
    await marks(['tiến']);
    await bareCommit();
    await marks(['V']);
    await keyMove(tester);
    first.value = false;
    await tester.pump();
    await engine.run();
    await engine.typesNow(' ', types: (engine) => engine.commit('Việt '));
    await types('ls');
    expect(sent[1].join(), 'Việt ls');
  }, variant: TargetPlatformVariant.only(TargetPlatform.linux));
}
