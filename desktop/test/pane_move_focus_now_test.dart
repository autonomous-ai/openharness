// ignore_for_file: deprecated_member_use
import 'dart:convert';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/terminal_pane.dart';
import 'package:harness/terminal/terminal_binary.dart';
import 'package:harness/widgets/terminal_panel.dart';

import 'support/engine_input.dart';
import 'swarm_screen_test.dart' show mount, terminal;
import 'swarm_state_test.dart' show createApp;

const _physical = {
  'Alt Left': PhysicalKeyboardKey.altLeft,
  'Control Left': PhysicalKeyboardKey.controlLeft,
  'Arrow Right': PhysicalKeyboardKey.arrowRight,
  'Tab': PhysicalKeyboardKey.tab,
  'Key A': PhysicalKeyboardKey.keyA,
  'Enter': PhysicalKeyboardKey.enter,
};

/// One key as the engine delivers it: its KeyData, then its raw message.
///
/// Nothing is awaited, so no microtask runs before the next key (#6298). Linux's
/// embedder sends each key on at once and runs microtasks only in a task
/// posted a millisecond later, so keys typed right behind the move key reach
/// the app exactly like this.
void _key(LogicalKeyboardKey key, {required bool down, String? character}) {
  final keys = ServicesBinding.instance.keyEventManager;
  final physical = _physical[key.debugName]!;
  keys.handleKeyData(
    ui.KeyData(
      type: down ? ui.KeyEventType.down : ui.KeyEventType.up,
      physical: physical.usbHidUsage,
      logical: key.keyId,
      timeStamp: Duration.zero,
      character: down ? character : null,
      synthesized: false,
    ),
  );
  keys.handleRawKeyMessage(
    KeyEventSimulator.getKeyData(
      key,
      platform: 'linux',
      isDown: down,
      physicalKey: physical,
      character: character,
    ),
  );
}

void _press(LogicalKeyboardKey key, {LogicalKeyboardKey? modifier}) {
  if (modifier != null) _key(modifier, down: true);
  _key(key, down: true);
  _key(key, down: false);
  if (modifier != null) _key(modifier, down: false);
}

/// A letter and Return. The letter's text comes through the text-input client
/// the engine last attached, as on a real keyboard; Return is a key event.
void _typeLetterAndReturn(WidgetTester tester) {
  _key(LogicalKeyboardKey.keyA, down: true, character: 'a');
  tester.testTextInput.updateEditingValue(
    const TextEditingValue(
      text: '  a',
      selection: TextSelection.collapsed(offset: 3),
    ),
  );
  _key(LogicalKeyboardKey.keyA, down: false);
  _press(LogicalKeyboardKey.enter);
}

String _typed(List<TerminalBinaryFrame> frames) =>
    frames.map((frame) => utf8.decode(frame.bytes)).join();

Finder _panel(TerminalPane pane) => find.descendant(
  of: find.byKey(ValueKey('pane-frame:${pane.id}')),
  matching: find.byType(TerminalPanel),
);

Future<void> _settleAndDispose(WidgetTester tester, AppNotifier app) async {
  expect(tester.takeException(), isNull);
  // Let xterm's click-count window and resize debounce finish.
  await tester.pump(const Duration(milliseconds: 350));
  await tester.pumpWidget(const SizedBox());
  app.dispose();
}

void main() {
  Future<(AppNotifier, List<TerminalPane>, List<List<TerminalBinaryFrame>>)>
  twoPanes(WidgetTester tester) async {
    final app = createApp(connected: true);
    final input = List.generate(2, (_) => <TerminalBinaryFrame>[]);
    final panes = [
      for (var i = 0; i < 2; i++)
        app.adoptSessionForTest(terminal('a$i', input[i])),
    ];
    app.focusPane(panes[0].id, reveal: true);
    await mount(tester, app);
    tester.view.physicalSize = const Size(1500, 900);
    await tester.pump();
    await tester.tap(_panel(panes[0]));
    await tester.pump(const Duration(milliseconds: 350));
    return (app, panes, input);
  }

  testWidgets(
    'keys typed right behind the move-pane key go to the pane it moved to',
    (tester) async {
      final (app, panes, input) = await twoPanes(tester);

      _press(
        LogicalKeyboardKey.arrowRight,
        modifier: LogicalKeyboardKey.altLeft,
      );
      _typeLetterAndReturn(tester);
      await tester.pump();

      expect(app.focusedPaneId, panes[1].id);
      expect(_typed(input[1]), allOf(contains('a'), endsWith('\r')));
      // A Return left in the old pane would send its line to that agent.
      expect(input[0], isEmpty);
      await _settleAndDispose(tester, app);
    },
    // Alt and an arrow: Linux's chord.
    variant: TargetPlatformVariant.only(TargetPlatform.linux),
  );

  testWidgets(
    'keys typed right behind a click on another pane go to that pane',
    (tester) async {
      final (app, panes, input) = await twoPanes(tester);
      final at = tester.getCenter(_panel(panes[1]));

      // The press and release land as the engine sends them: no frame, no
      // microtask before the keys that follow.
      tester.binding.handlePointerEvent(
        PointerDownEvent(pointer: 7, position: at),
      );
      tester.binding.handlePointerEvent(
        PointerUpEvent(pointer: 7, position: at),
      );
      _typeLetterAndReturn(tester);
      await tester.pump();

      expect(app.focusedPaneId, panes[1].id);
      expect(_typed(input[1]), allOf(contains('a'), endsWith('\r')));
      expect(input[0], isEmpty);
      await _settleAndDispose(tester, app);
    },
  );

  // Linux types as Desktop 1.5.2 did: the keyboard moves at Flutter's microtask, so a letter
  // typed right behind the move is the old pane's, typed before the new pane's input opens.
  group('on Linux a letter typed right behind', () {
    final linux = TargetPlatformVariant.only(TargetPlatform.linux);

    testWidgets('a move by key stays in the old pane', (tester) async {
      final (app, panes, input) = await twoPanes(tester);
      final engine = EngineInput(tester, 'linux');

      _press(
        LogicalKeyboardKey.arrowRight,
        modifier: LogicalKeyboardKey.altLeft,
      );
      engine.letterRightBehind('a');
      await engine.run();

      expect(app.focusedPaneId, panes[1].id);
      expect([_typed(input[0]), _typed(input[1])], ['a', '']);
      await _settleAndDispose(tester, app);
    }, variant: linux);

    testWidgets('a click on another pane stays in the old pane', (
      tester,
    ) async {
      final (app, panes, input) = await twoPanes(tester);
      final engine = EngineInput(tester, 'linux');
      final at = tester.getCenter(_panel(panes[1]));

      tester.binding.handlePointerEvent(
        PointerDownEvent(pointer: 7, position: at),
      );
      tester.binding.handlePointerEvent(
        PointerUpEvent(pointer: 7, position: at),
      );
      engine.letterRightBehind('a');
      await engine.run();

      expect(app.focusedPaneId, panes[1].id);
      expect([_typed(input[0]), _typed(input[1])], ['a', '']);
      await _settleAndDispose(tester, app);
    }, variant: linux);
  });

  // macOS's engine hands the app a key only once the one before it is typed, so a letter
  // pressed before the move is typed in the old pane's input before the move's key comes.
  testWidgets(
    'on macOS a letter pressed before a move by key stays in the old pane',
    (tester) async {
      final (app, panes, input) = await twoPanes(tester);
      final engine = EngineInput(tester, 'macos');

      await engine.letters('a');
      await tester.sendKeyDownEvent(
        LogicalKeyboardKey.metaLeft,
        platform: 'macos',
      );
      await engine.press(LogicalKeyboardKey.arrowRight);
      await tester.sendKeyUpEvent(
        LogicalKeyboardKey.metaLeft,
        platform: 'macos',
      );
      await engine.run();

      expect(app.focusedPaneId, panes[1].id);
      expect([_typed(input[0]), _typed(input[1])], ['a', '']);
      await _settleAndDispose(tester, app);
    },
    variant: TargetPlatformVariant.only(TargetPlatform.macOS),
  );

  testWidgets('keys typed right behind a tab switch never reach the old tab', (
    tester,
  ) async {
    final app = createApp(connected: true);
    final input = List.generate(2, (_) => <TerminalBinaryFrame>[]);
    final first = app.adoptSessionForTest(terminal('a0', input[0]));
    final firstTab = app.activeSwarmId;
    app.newSwarm(name: 'Second');
    final second = app.adoptSessionForTest(terminal('a1', input[1]));
    app.focusPane(second.id, reveal: true);
    app.selectSwarm(firstTab);
    app.focusPane(first.id, reveal: true);
    await mount(tester, app);
    tester.view.physicalSize = const Size(1500, 900);
    await tester.pump();
    await tester.tap(_panel(first));
    await tester.pump(const Duration(milliseconds: 350));

    _press(LogicalKeyboardKey.tab, modifier: LogicalKeyboardKey.controlLeft);
    _typeLetterAndReturn(tester);
    await tester.pump();

    expect(app.activeSwarmId, isNot(firstTab));
    // The new tab's terminal mounts with this frame, so these keys reach no
    // terminal; what matters is that the hidden tab's agent got nothing.
    expect(input[0], isEmpty);

    // Once the new tab is shown, its pane has the keys.
    await tester.sendKeyEvent(LogicalKeyboardKey.enter);
    await tester.pump();
    expect(_typed(input[1]), endsWith('\r'));
    expect(input[0], isEmpty);
    await _settleAndDispose(tester, app);
  });
}
