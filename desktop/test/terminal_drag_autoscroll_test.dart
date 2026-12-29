import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xterm/xterm.dart';

import 'support/terminal_pane_gestures.dart';

/// A drag past the top or bottom edge, or the wheel during a drag, scrolls
/// the pane and goes on choosing (#6035, point 6).
void main() {
  /// [count] numbered rows from [first], each named [name]; no newline after
  /// the last, so the cursor stays on it.
  String rows(String name, int count, {int first = 0}) =>
      [for (var i = first; i < first + count; i++) '$name $i'].join('\r\n');

  const frame = Duration(milliseconds: 16);

  Future<void> frames(WidgetTester tester, int count) async {
    for (var i = 0; i < count; i++) {
      await tester.pump(frame);
    }
  }

  /// How many of the next [count] frame times draw a frame: a frame only
  /// runs when something asked for one.
  Future<int> framesDrawn(WidgetTester tester, int count) async {
    var drawn = 0;
    for (var i = 0; i < count; i++) {
      var drew = false;
      tester.binding.addPostFrameCallback((_) => drew = true);
      await tester.pump(frame);
      if (drew) drawn++;
    }
    return drawn;
  }

  group('a bare terminal view', () {
    late Terminal terminal;
    late TerminalController controller;
    late ScrollController scroll;
    late GlobalKey<TerminalViewState> view;

    render() => view.currentState!.renderTerminal;

    /// A 300-pixel-high view in the middle of the window, so a pointer can
    /// go past either edge.
    Future<void> open(
      WidgetTester tester,
      String output, {
      Terminal? shown,
      bool resizeBuffer = true,
    }) async {
      terminal = shown ?? Terminal(maxLines: 1000);
      controller = TerminalController();
      addTearDown(controller.dispose);
      scroll = ScrollController();
      addTearDown(scroll.dispose);
      view = GlobalKey<TerminalViewState>();
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: Center(
              child: SizedBox(
                width: 600,
                height: 300,
                child: TerminalView(
                  terminal,
                  key: view,
                  controller: controller,
                  scrollController: scroll,
                  resizeBuffer: resizeBuffer,
                ),
              ),
            ),
          ),
        ),
      );
      // Written at the view's size, so no row wraps.
      terminal.write(output);
      await tester.pump();
    }

    Offset cell(int x, int y) {
      return render().localToGlobal(
        render().getOffset(CellOffset(x, y)) +
            Offset(render().cellSize.width / 2, render().cellSize.height / 2),
      );
    }

    int firstVisibleRow() => render().getCellOffset(Offset.zero).y;

    int lastVisibleRow() =>
        render().getCellOffset(Offset(0, render().size.height - 1)).y;

    /// 30 pixels above the view, over the column of [x].
    Offset aboveTop(int x) =>
        Offset(cell(x, 0).dx, render().localToGlobal(Offset.zero).dy - 30);

    /// 30 pixels below the view, over the column of [x].
    Offset belowBottom(int x) => Offset(
      cell(x, 0).dx,
      render().localToGlobal(Offset(0, render().size.height)).dy + 30,
    );

    BufferRange selected() => controller.selection!.normalized;

    /// A mouse press on [from], moved past the drag slop within its cell.
    Future<TestGesture> startDrag(WidgetTester tester, Offset from) async {
      final gesture = await tester.startGesture(
        from,
        kind: PointerDeviceKind.mouse,
      );
      await gesture.moveTo(from + const Offset(3, 0));
      return gesture;
    }

    testWidgets('a drag past the top edge scrolls up and goes on choosing', (
      tester,
    ) async {
      await open(tester, rows('row', 200));
      final before = scroll.offset;
      final top = firstVisibleRow();
      final gesture = await startDrag(tester, cell(3, top + 10));
      await gesture.moveTo(aboveTop(3));
      await frames(tester, 30);
      expect(scroll.offset, lessThan(before));
      // Held still, it goes on: well past the 2 rows the pointer is beyond
      // the edge.
      expect(firstVisibleRow(), lessThan(top - 5));
      expect(selected().begin, CellOffset(3, firstVisibleRow()));
      expect(selected().end, CellOffset(4, top + 10));
      await gesture.up();
      await tester.pump(kDoubleTapTimeout);
    });

    testWidgets('a drag past the bottom edge scrolls down and goes on '
        'choosing', (tester) async {
      await open(tester, rows('row', 200));
      scroll.jumpTo(0);
      await tester.pump();
      final bottom = lastVisibleRow();
      final gesture = await startDrag(tester, cell(3, 10));
      await gesture.moveTo(belowBottom(3));
      await frames(tester, 30);
      expect(scroll.offset, greaterThan(0));
      expect(lastVisibleRow(), greaterThan(bottom + 5));
      expect(selected().begin, const CellOffset(3, 10));
      expect(selected().end, CellOffset(4, lastVisibleRow()));
      await gesture.up();
      await tester.pump(kDoubleTapTimeout);
    });

    testWidgets('past the edge the end is the edge row, not rows out of '
        'sight', (tester) async {
      await open(tester, rows('row', 200));
      final top = firstVisibleRow();
      final gesture = await startDrag(tester, cell(3, top + 10));
      await gesture.moveTo(aboveTop(6));
      // Before any frame: nothing has scrolled yet.
      expect(selected().begin, CellOffset(6, top));
      await gesture.up();
      await tester.pump(kDoubleTapTimeout);
    });

    testWidgets('the wheel during a drag scrolls and the selection follows '
        'the pointer', (tester) async {
      await open(tester, rows('row', 200));
      final top = firstVisibleRow();
      final gesture = await startDrag(tester, cell(3, top + 15));
      final pointer = cell(6, top + 12);
      await gesture.moveTo(pointer);
      expect(selected().begin, CellOffset(6, top + 12));
      await tester.sendEventToBinding(
        PointerScrollEvent(
          position: pointer,
          scrollDelta: Offset(0, -5 * render().lineHeight),
          kind: PointerDeviceKind.mouse,
        ),
      );
      // No move and no frame since the wheel: the pointer is now over the
      // row five above.
      expect(selected().begin, CellOffset(6, top + 7));
      expect(selected().end, CellOffset(4, top + 15));
      await gesture.up();
      await tester.pump(kDoubleTapTimeout);
    });

    testWidgets('scrolling stops when the drag ends', (tester) async {
      await open(tester, rows('row', 200));
      final before = scroll.offset;
      final gesture = await startDrag(tester, cell(3, firstVisibleRow() + 10));
      await gesture.moveTo(aboveTop(3));
      await frames(tester, 10);
      await gesture.up();
      final released = scroll.offset;
      expect(released, lessThan(before));
      await frames(tester, 30);
      expect(scroll.offset, released);
      await tester.pump(kDoubleTapTimeout);
    });

    testWidgets('a drag whose start left the scrollback scrolls no more', (
      tester,
    ) async {
      await open(tester, rows('row', 60), shown: Terminal(maxLines: 60));
      final before = scroll.offset;
      final gesture = await startDrag(tester, cell(3, lastVisibleRow() - 1));
      await gesture.moveTo(aboveTop(3));
      await frames(tester, 5);
      expect(scroll.offset, lessThan(before));
      // Its row leaves the buffer; the step under way ends.
      terminal.write('\r\n${rows('new', 60)}');
      await frames(tester, 5);
      final stopped = scroll.offset;
      expect(stopped, greaterThan(0));
      await frames(tester, 30);
      expect(scroll.offset, stopped);
      await gesture.up();
      await tester.pump(kDoubleTapTimeout);
    });

    testWidgets('a drag held past the top scrolls to the top of the '
        'scrollback, then asks for no frames', (tester) async {
      // A little history above the view.
      await open(tester, rows('row', 40));
      final start = CellOffset(3, firstVisibleRow() + 5);
      final gesture = await startDrag(tester, cell(start.x, start.y));
      await gesture.moveTo(aboveTop(3));
      // A bounded step a frame: well under 200 frames to the top.
      for (var i = 0; i < 200 && scroll.offset > 0; i++) {
        await tester.pump(frame);
      }
      expect(scroll.offset, 0);
      expect(selected().begin, const CellOffset(3, 0));
      await tester.pump(frame);
      var changes = 0;
      controller.addListener(() => changes++);
      expect(await framesDrawn(tester, 30), 0);
      expect(tester.binding.transientCallbackCount, 0);
      expect(changes, 0);
      expect(scroll.offset, 0);
      await gesture.up();
      await tester.pump(kDoubleTapTimeout);
    });

    testWidgets('a drag held past an edge with nothing to scroll asks for no '
        'frames', (tester) async {
      // Fewer rows than the view: no history at all.
      await open(tester, rows('row', 5));
      final gesture = await startDrag(tester, cell(3, 2));
      for (final past in [aboveTop(3), belowBottom(3)]) {
        await gesture.moveTo(past);
        // The frame that shows the move.
        await tester.pump(frame);
        var changes = 0;
        void count() => changes++;
        controller.addListener(count);
        expect(await framesDrawn(tester, 30), 0);
        expect(tester.binding.transientCallbackCount, 0);
        expect(changes, 0);
        controller.removeListener(count);
      }
      expect(scroll.offset, 0);
      await gesture.up();
      await tester.pump(kDoubleTapTimeout);
    });

    testWidgets('the alternate screen does not scroll', (tester) async {
      // A full-screen program whose grid is taller than the view, as a
      // remote one can be (`resizeBuffer: false`): the view has some extent,
      // but the alternate screen has no history to scroll to.
      await open(
        tester,
        '\x1b[?1049h${rows('tui', 24)}',
        shown: Terminal(maxLines: 1000)..resize(60, 24),
        resizeBuffer: false,
      );
      expect(scroll.position.maxScrollExtent, greaterThan(0));
      final before = scroll.offset;
      final gesture = await startDrag(tester, cell(3, firstVisibleRow() + 5));
      await gesture.moveTo(aboveTop(3));
      await frames(tester, 30);
      expect(scroll.offset, before);
      expect(controller.selection, isNotNull);
      await gesture.up();
      await tester.pump(kDoubleTapTimeout);
    });
  });

  group('a Desktop pane', () {
    final clipboard = useFakeClipboard();

    testWidgets('a drag past the top copies rows that were out of sight', (
      tester,
    ) async {
      await openPane(tester, rows('row', 100));
      final render = tester
          .state<TerminalViewState>(find.byType(TerminalView))
          .renderTerminal;
      final top = render.getCellOffset(Offset.zero).y;
      final press = cellCenter(tester, 0, top + 3);
      final gesture = await tester.startGesture(
        press,
        kind: PointerDeviceKind.mouse,
      );
      await gesture.moveTo(press + const Offset(3, 0));
      await gesture.moveTo(
        Offset(press.dx, render.localToGlobal(Offset.zero).dy - 30),
      );
      await frames(tester, 30);
      final first = render.getCellOffset(Offset.zero).y;
      expect(first, lessThan(top - 5));
      await gesture.up();
      await tester.pump();
      expect(clipboard.text, startsWith('row $first\n'));
      expect(clipboard.text, endsWith('\nrow ${top + 2}\nr'));
      expect(find.text('Copied'), findsOneWidget);
      await tester.pump(const Duration(seconds: 1));
    }, variant: desktops);

    testWidgets('the wheel during a drag copies the rows it brought in', (
      tester,
    ) async {
      await openPane(tester, rows('row', 100));
      final render = tester
          .state<TerminalViewState>(find.byType(TerminalView))
          .renderTerminal;
      final top = render.getCellOffset(Offset.zero).y;
      final press = cellCenter(tester, 0, top + 12);
      final pointer = cellCenter(tester, 0, top + 10);
      final gesture = await tester.startGesture(
        press,
        kind: PointerDeviceKind.mouse,
      );
      await gesture.moveTo(press + const Offset(3, 0));
      await gesture.moveTo(pointer);
      await tester.sendEventToBinding(
        PointerScrollEvent(
          position: pointer,
          scrollDelta: Offset(0, -8 * render.lineHeight),
          kind: PointerDeviceKind.mouse,
        ),
      );
      await tester.pump();
      // Released where the wheel left it, with no move since.
      await gesture.up();
      await tester.pump();
      expect(clipboard.text, startsWith('row ${top + 2}\n'));
      expect(clipboard.text, endsWith('\nrow ${top + 11}\nr'));
      expect(find.text('Copied'), findsOneWidget);
      await tester.pump(const Duration(seconds: 1));
    }, variant: desktops);
  });
}
