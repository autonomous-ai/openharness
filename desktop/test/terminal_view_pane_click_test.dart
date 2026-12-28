import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xterm/xterm.dart';

import 'support/engine_input.dart';
import 'support/input_platform.dart' show typedLine;

/// Letters typed around a click on another pane while the app is busy (#6298). Each goes to the
/// pane it was pressed for, by its key's time beside the click's: pressed before the click, the
/// old pane, though the platform types it after the app moved the keyboard; pressed after it, the
/// new one, though the app heard it before the click. Where the times can't tell, nowhere.
void main() {
  late List<List<String>> sent;
  late List<FocusNode> focus;
  late EngineInput engine;

  Future<void> mount(WidgetTester tester, String os) async {
    sent = [<String>[], <String>[]];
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
                  child: TerminalView(
                    Terminal(maxLines: 200, reflowEnabled: false)
                      ..resize(40, 12)
                      ..onOutput = sent[i].add,
                    focusNode: focus[i],
                    autofocus: i == 0,
                  ),
                ),
            ],
          ),
        ),
      ),
    );
    await tester.pump();
    engine = EngineInput(tester, os);
  }

  String typed(int pane) => typedLine(sent[pane]);

  Duration ms(int value) => Duration(milliseconds: value);

  Future<void> letter(String letter, int at) => engine.press(
    LogicalKeyboardKey(
      LogicalKeyboardKey.keyA.keyId + letter.codeUnitAt(0) - 0x61,
    ),
    character: letter,
    at: ms(at),
  );

  /// A click on pane 1 the app hears now, pressed [at] that time: the pane grid moves the
  /// keyboard at the press.
  /// A letter key the platform takes and types nothing for: an input method ate it.
  Future<void> eaten(int at) async {
    await engine.press(
      LogicalKeyboardKey.keyQ,
      character: 'q',
      types: (_) => null,
      at: ms(at),
    );
    await engine.run();
  }

  Future<void> clickAt(WidgetTester tester, int at) async {
    final position = tester.getCenter(find.byKey(const ValueKey('pane 1')));
    tester.binding.handlePointerEvent(
      PointerDownEvent(pointer: 9, position: position, timeStamp: ms(at)),
    );
    focus[1].requestFocus();
    FocusManager.instance.applyFocusChangesIfNeeded();
    tester.binding.handlePointerEvent(
      PointerUpEvent(pointer: 9, position: position, timeStamp: ms(at + 5)),
    );
    await tester.pump();
  }

  /// Past the tap's wait for a second one.
  Future<void> settle(WidgetTester tester) =>
      tester.pump(const Duration(milliseconds: 400));

  /// The keyboard moves to [pane] with no click, as by a key.
  Future<void> moveTo(WidgetTester tester, int pane) async {
    focus[pane].requestFocus();
    FocusManager.instance.applyFocusChangesIfNeeded();
    await tester.pump();
  }

  testWidgets('on Linux, a Return held over a marked word acts at each press', (
    tester,
  ) async {
    await mount(tester, 'linux');
    await engine.press(
      LogicalKeyboardKey.keyV,
      character: 'v',
      types: (engine) => engine.compose('v'),
    );
    await engine.run();
    await engine.whileBusy(
      () => engine.holdReturn(types: (engine) => engine.commit('v')),
    );
    await tester.pump();
    expect(sent[0].join(), 'v\r\r');
  }, variant: TargetPlatformVariant.only(TargetPlatform.linux));

  testWidgets(
    'on Linux, Returns that confirmed words and never acted keep no other pane\'s from acting',
    (tester) async {
      await mount(tester, 'linux');
      await engine.press(
        LogicalKeyboardKey.keyV,
        character: 'v',
        types: (engine) => engine.compose('v'),
      );
      await engine.run();
      // A Japanese input method confirming phrase by phrase: each Return is its own, no action.
      for (var phrase = 0; phrase < 9; phrase++) {
        await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: 'linux');
      }
      await engine.press(
        LogicalKeyboardKey.space,
        character: ' ',
        types: (engine) => engine.commit('v '),
      );
      await engine.run();
      await moveTo(tester, 1);
      await engine.press(
        LogicalKeyboardKey.keyW,
        character: 'w',
        types: (engine) => engine.compose('w'),
      );
      await engine.run();
      await engine.press(
        LogicalKeyboardKey.enter,
        types: (engine) => engine.commit('w'),
      );
      await engine.run();
      expect([sent[0].join(), sent[1].join()], ['v ', 'w\r']);
    },
    variant: TargetPlatformVariant.only(TargetPlatform.linux),
  );

  testWidgets(
    'on Linux, a Return of the old pane and one of the new acted on the new input act once there',
    (tester) async {
      await mount(tester, 'linux');
      await engine.press(
        LogicalKeyboardKey.keyV,
        character: 'v',
        types: (engine) => engine.compose('v'),
      );
      await engine.run();
      // Pane 0's Return, left to the platform; it acts only once the keyboard is on pane 1.
      await tester.sendKeyEvent(LogicalKeyboardKey.enter, platform: 'linux');
      await moveTo(tester, 1);
      await engine.run();
      await engine.press(
        LogicalKeyboardKey.keyW,
        character: 'w',
        types: (engine) => engine.compose('w'),
      );
      await engine.run();
      await engine.press(
        LogicalKeyboardKey.enter,
        types: (engine) => engine.commit('w'),
      );
      await tester.testTextInput.receiveAction(TextInputAction.newline);
      await tester.pump();
      await engine.run();
      expect('\r'.allMatches(sent[1].join()).length, 1);
    },
    variant: TargetPlatformVariant.only(TargetPlatform.linux),
  );

  group('on macOS', () {
    final macOS = TargetPlatformVariant.only(TargetPlatform.macOS);

    testWidgets('an earlier click is no time for a later move by key', (
      tester,
    ) async {
      await mount(tester, 'macos');
      await clickAt(tester, 10);
      await settle(tester);
      await moveTo(tester, 0);
      await engine.whileBusy(() async {
        await letter('l', 30);
        await moveTo(tester, 1);
      });
      await settle(tester);
      expect(typed(0), 'l');
      expect(typed(1), '');
    }, variant: macOS);

    testWidgets('a press that moved no keyboard is no time for a later move', (
      tester,
    ) async {
      await mount(tester, 'macos');
      final position = tester.getCenter(find.byKey(const ValueKey('pane 1')));
      tester.binding.handlePointerEvent(
        PointerDownEvent(pointer: 8, position: position, timeStamp: ms(10)),
      );
      // A drag: a selection, no tap, so no pane takes the keyboard.
      tester.binding.handlePointerEvent(
        PointerMoveEvent(
          pointer: 8,
          position: position + const Offset(0, 60),
          timeStamp: ms(12),
        ),
      );
      tester.binding.handlePointerEvent(
        PointerUpEvent(
          pointer: 8,
          position: position + const Offset(0, 60),
          timeStamp: ms(15),
        ),
      );
      await settle(tester);
      await engine.whileBusy(() async {
        await letter('l', 30);
        await moveTo(tester, 1);
      });
      await settle(tester);
      expect([typed(0), typed(1)], ['l', '']);
    }, variant: macOS);

    testWidgets('back on the old pane while it keeps its input, it keeps it', (
      tester,
    ) async {
      await mount(tester, 'macos');
      await letter('a', 10);
      await engine.whileBusy(() async {
        await letter('b', 20);
        await clickAt(tester, 30);
        await moveTo(tester, 0);
      });
      await tester.pump(const Duration(milliseconds: 1100));
      await letter('x', 50);
      expect(typed(0), 'abx');
    }, variant: macOS);

    testWidgets(
      'a platform that never answers holds the new pane a second at most',
      (tester) async {
        await mount(tester, 'macos');
        await letter('a', 10);
        final clients = engine.clientsSet;
        await engine.whileBusy(() async {
          await letter('b', 20);
          await clickAt(tester, 30);
          expect(engine.clientsSet, clients);
          await tester.pump(const Duration(milliseconds: 1100));
          expect(engine.clientsSet, clients + 1);
        });
      },
      variant: macOS,
    );

    // macOS hands the app a key only once the one before it is typed: a key the new pane hears
    // while the old one keeps its input is typed after the letters kept.
    testWidgets(
      'a letter typed in the new pane while the old one keeps its input lands there',
      (tester) async {
        await mount(tester, 'macos');
        await letter('a', 10);
        await engine.whileBusy(() async {
          await letter('b', 20);
          await clickAt(tester, 30);
          await engine.step();
          await letter('c', 40);
        });
        await letter('d', 50);
        await settle(tester);
        expect([typed(0), typed(1)], ['ab', 'cd']);
      },
      variant: macOS,
    );

    testWidgets(
      'a Backspace in the new pane while the old one keeps its input deletes there',
      (tester) async {
        await mount(tester, 'macos');
        await letter('a', 10);
        await engine.whileBusy(() async {
          await letter('b', 20);
          await clickAt(tester, 30);
          await engine.step();
          await engine.backspace();
        });
        await letter('c', 50);
        await settle(tester);
        expect([sent[0].join(), sent[1].join()], ['ab', '\x7fc']);
      },
      variant: macOS,
    );

    testWidgets(
      'a space in the new pane while the old one keeps its input stays there',
      (tester) async {
        await mount(tester, 'macos');
        await letter('a', 10);
        await engine.whileBusy(() async {
          await letter('b', 20);
          await clickAt(tester, 30);
          await engine.step();
          await engine.press(LogicalKeyboardKey.space, character: ' ');
          await letter('c', 40);
        });
        await settle(tester);
        expect([typed(0), typed(1)], ['ab', ' c']);
      },
      variant: macOS,
    );

    testWidgets(
      'back on the old pane, a letter that came while it kept its input is its own',
      (tester) async {
        await mount(tester, 'macos');
        await letter('a', 10);
        await engine.whileBusy(() async {
          await letter('b', 20);
          await clickAt(tester, 30);
          await engine.step();
          await moveTo(tester, 0);
        });
        await settle(tester);
        await engine.press(LogicalKeyboardKey.enter);
        expect([sent[0].join(), sent[1].join()], ['ab\r', '']);
      },
      variant: macOS,
    );
  });

  // Each system keeps only what helps it; the others move the input at the click or key, as
  // 1.5.1 did.
  group('the input moves at once', () {
    testWidgets('on macOS after a Backspace done', (tester) async {
      await mount(tester, 'macos');
      await engine.backspace();
      final clients = engine.clientsSet;
      await engine.whileBusy(() async {
        await clickAt(tester, 30);
        expect(engine.clientsSet, clients + 1);
      });
      await settle(tester);
    }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

    testWidgets('on macOS with a word marked at a move by key', (tester) async {
      await mount(tester, 'macos');
      await engine.typesNow(' ', types: (engine) => engine.compose('tiến'));
      await engine.typesNow(' ', types: (engine) => engine.commit('tiến'));
      await tester.sendKeyDownEvent(LogicalKeyboardKey.f6, platform: 'macos');
      await engine.typesNow(' ', types: (engine) => engine.compose('V'));
      final clients = engine.clientsSet;
      await moveTo(tester, 1);
      expect(engine.clientsSet, clients + 1);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.f6, platform: 'macos');
    }, variant: TargetPlatformVariant.only(TargetPlatform.macOS));

    for (final (os, platform) in [
      ('windows', TargetPlatform.windows),
      ('linux', TargetPlatform.linux),
    ]) {
      testWidgets('on $os at a click with a letter on its way', (tester) async {
        await mount(tester, os);
        await letter('a', 10);
        final clients = engine.clientsSet;
        await engine.whileBusy(() async {
          await letter('b', 20);
          await clickAt(tester, 30);
          expect(engine.clientsSet, clients + 1);
        });
        await settle(tester);
      }, variant: TargetPlatformVariant.only(platform));
    }
  });

  testWidgets(
    'on Windows a Return action whose key the pane never heard acts, as in 1.5.1',
    (tester) async {
      await mount(tester, 'windows');
      await engine.press(
        LogicalKeyboardKey.keyV,
        character: 'v',
        types: (engine) => engine.compose('v'),
      );
      await engine.press(
        LogicalKeyboardKey.enter,
        types: (engine) => engine.commit('v'),
      );
      await engine.run();
      await tester.testTextInput.receiveAction(TextInputAction.newline);
      await tester.pump();
      expect(sent[0].join(), 'v\r\r');
    },
    variant: TargetPlatformVariant.only(TargetPlatform.windows),
  );

  for (final (os, variant) in [
    ('macos', TargetPlatform.macOS),
    ('linux', TargetPlatform.linux),
  ]) {
    testWidgets(
      'a Return action with no key on its way acts, as an assistive tool\'s does',
      (tester) async {
        await mount(tester, os);
        await tester.testTextInput.receiveAction(TextInputAction.newline);
        await tester.pump();
        expect(sent[0].join(), '\r');
      },
      variant: TargetPlatformVariant.only(variant),
    );
  }

  for (final (os, variant) in [('macos', TargetPlatform.macOS)]) {
    testWidgets(
      'a letter pressed before the click and typed after it stays in the old pane',
      (tester) async {
        await mount(tester, os);
        await letter('a', 10);
        await engine.whileBusy(() async {
          await letter('b', 20);
          await clickAt(tester, 30);
        });
        await letter('c', 40);
        await letter('d', 50);
        await engine.run();
        await settle(tester);
        expect(typed(0), 'ab');
        expect(typed(1), 'cd');
      },
      variant: TargetPlatformVariant.only(variant),
    );

    testWidgets(
      'a letter pressed after the click though heard before it goes to the new pane, before its Return',
      (tester) async {
        await mount(tester, os);
        await letter('a', 10);
        await engine.whileBusy(() async {
          await letter('c', 40);
          await clickAt(tester, 30);
        });
        await engine.press(LogicalKeyboardKey.enter, at: ms(50));
        await engine.run();
        await settle(tester);
        expect(typed(0), 'a');
        expect(sent[1].join(), 'c\r');
      },
      variant: TargetPlatformVariant.only(variant),
    );

    testWidgets(
      'a key whose letter never came does not take the new pane\'s letter heard first',
      (tester) async {
        await mount(tester, os);
        await eaten(5);
        await letter('a', 10);
        await engine.whileBusy(() async {
          await letter('c', 40);
          await clickAt(tester, 30);
        });
        await engine.press(LogicalKeyboardKey.enter, at: ms(50));
        await engine.run();
        await settle(tester);
        expect(typed(0), 'a');
        expect(sent[1].join(), 'c\r');
      },
      variant: TargetPlatformVariant.only(variant),
    );

    testWidgets(
      'a letter seconds from the click is on another clock and goes nowhere',
      (tester) async {
        await mount(tester, os);
        await letter('a', 10);
        await engine.whileBusy(() async {
          await letter('b', 20);
          await clickAt(tester, 6000);
        });
        await letter('c', 6010);
        await engine.run();
        await settle(tester);
        expect(typed(0), 'a');
        expect(typed(1), 'c');
      },
      variant: TargetPlatformVariant.only(variant),
    );

    testWidgets(
      'a letter whose time can\'t be told from the click\'s goes nowhere',
      (tester) async {
        await mount(tester, os);
        await letter('a', 10);
        await engine.whileBusy(() async {
          await letter('b', 30);
          await clickAt(tester, 30);
        });
        await letter('c', 40);
        await engine.run();
        await settle(tester);
        expect(typed(0), 'a');
        expect(typed(1), 'c');
      },
      variant: TargetPlatformVariant.only(variant),
    );
  }
}
