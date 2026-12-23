import 'dart:math' as math;

import 'package:flutter/gestures.dart';
import 'package:flutter/widgets.dart';
import 'package:xterm/src/core/buffer/cell_offset.dart';
import 'package:xterm/src/core/buffer/line.dart';
import 'package:xterm/src/core/mouse/button.dart';
import 'package:xterm/src/core/mouse/button_state.dart';
import 'package:xterm/src/terminal_view.dart';
import 'package:xterm/src/ui/controller.dart';
import 'package:xterm/src/ui/gesture/gesture_detector.dart';
import 'package:xterm/src/ui/pointer_input.dart';
import 'package:xterm/src/ui/render.dart';

class TerminalGestureHandler extends StatefulWidget {
  const TerminalGestureHandler({
    super.key,
    required this.terminalView,
    required this.terminalController,
    this.child,
    this.onTapUp,
    this.onSingleTapUp,
    this.onTapDown,
    this.onSecondaryTapDown,
    this.onSecondaryTapUp,
    this.onTertiaryTapDown,
    this.onTertiaryTapUp,
    this.readOnly = false,
  });

  final TerminalViewState terminalView;

  final TerminalController terminalController;

  final Widget? child;

  final GestureTapUpCallback? onTapUp;

  final GestureTapUpCallback? onSingleTapUp;

  final bool Function(TapDownDetails)? onTapDown;

  final GestureTapDownCallback? onSecondaryTapDown;

  final GestureTapUpCallback? onSecondaryTapUp;

  final GestureTapDownCallback? onTertiaryTapDown;

  final GestureTapUpCallback? onTertiaryTapUp;

  final bool readOnly;

  @override
  State<TerminalGestureHandler> createState() => _TerminalGestureHandlerState();
}

class _TerminalGestureHandlerState extends State<TerminalGestureHandler> {
  TerminalViewState get terminalView => widget.terminalView;

  RenderTerminal get renderTerminal => terminalView.renderTerminal;

  /// Where the drag, or the long press, began: a cell on its text, not a
  /// pixel, so output that scrolls the view or drops rows from a full
  /// scrollback never moves it (#6035).
  CellAnchor? _dragStart;

  /// Where the pointer is in the drag, local to the view.
  Offset? _dragPointer;

  /// A long press has begun and holds the start. A cancel before it began
  /// lets go of nothing: a mouse drag may hold the start then.
  bool _longPressing = false;

  /// Scrolls the view while a drag is held past its top or bottom edge.
  EdgeDraggingAutoScroller? _edgeScroller;

  /// The scrolling a drag follows: when the edge or the wheel moves the text
  /// under a pointer that holds still, the choice goes on to that text.
  ScrollPosition? _dragScroll;

  bool _hostHandlesTap = false;

  @override
  void dispose() {
    _endDragScroll();
    _releaseDragStart();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return TerminalGestureDetector(
      child: widget.child,
      onTapUp: widget.onTapUp,
      onSingleTapUp: onSingleTapUp,
      onTapDown: onTapDown,
      onSecondaryTapDown: onSecondaryTapDown,
      onSecondaryTapUp: onSecondaryTapUp,
      onTertiaryTapDown: onSecondaryTapDown,
      onTertiaryTapUp: onSecondaryTapUp,
      onLongPressStart: onLongPressStart,
      onLongPressMoveUpdate: onLongPressMoveUpdate,
      onLongPressUp: onLongPressUp,
      onLongPressCancel: onLongPressCancel,
      onDragStart: onDragStart,
      onDragUpdate: onDragUpdate,
      onDragEnd: onDragEnd,
      onDragCancel: onDragCancel,
      onDoubleTapDown: onDoubleTapDown,
    );
  }

  bool get _shouldSendTapEvent =>
      !widget.readOnly &&
      widget.terminalController.shouldSendPointerInput(PointerInput.tap);

  void _tapDown(
    GestureTapDownCallback? callback,
    TapDownDetails details,
    TerminalMouseButton button, {
    bool forceCallback = false,
  }) {
    // Check if the terminal should and can handle the tap down event.
    var handled = false;
    if (_shouldSendTapEvent) {
      handled = renderTerminal.mouseEvent(
        button,
        TerminalMouseButtonState.down,
        details.localPosition,
      );
    }
    // If the event was not handled by the terminal, use the supplied callback.
    if (!handled || forceCallback) {
      callback?.call(details);
    }
  }

  void _tapUp(
    GestureTapUpCallback? callback,
    TapUpDetails details,
    TerminalMouseButton button, {
    bool forceCallback = false,
  }) {
    // Check if the terminal should and can handle the tap up event.
    var handled = false;
    if (_shouldSendTapEvent) {
      handled = renderTerminal.mouseEvent(
        button,
        TerminalMouseButtonState.up,
        details.localPosition,
      );
    }
    // If the event was not handled by the terminal, use the supplied callback.
    if (!handled || forceCallback) {
      callback?.call(details);
    }
  }

  void onTapDown(TapDownDetails details) {
    // Give host actions (e.g. Cmd-click a link) first refusal. Neither half
    // of a consumed click may also reach a mouse-tracking TUI.
    _hostHandlesTap = widget.onTapDown?.call(details) ?? false;
    if (_hostHandlesTap) return;
    _tapDown(
      null,
      details,
      TerminalMouseButton.left,
    );
  }

  void onSingleTapUp(TapUpDetails details) {
    void notify(TapUpDetails details) {
      widget.onTapUp?.call(details);
      widget.onSingleTapUp?.call(details);
    }

    if (_hostHandlesTap) {
      notify(details);
      return;
    }
    _tapUp(notify, details, TerminalMouseButton.left);
  }

  void onSecondaryTapDown(TapDownDetails details) {
    _tapDown(widget.onSecondaryTapDown, details, TerminalMouseButton.right);
  }

  void onSecondaryTapUp(TapUpDetails details) {
    _tapUp(widget.onSecondaryTapUp, details, TerminalMouseButton.right);
  }

  void onTertiaryTapDown(TapDownDetails details) {
    _tapDown(widget.onTertiaryTapDown, details, TerminalMouseButton.middle);
  }

  void onTertiaryTapUp(TapUpDetails details) {
    _tapUp(widget.onTertiaryTapUp, details, TerminalMouseButton.right);
  }

  void onDoubleTapDown(TapDownDetails details) {
    if (_hostHandlesTap) return;
    renderTerminal.selectWord(details.localPosition);
  }

  void onLongPressStart(LongPressStartDetails details) {
    _longPressing = true;
    _keepDragStart(details.localPosition);
    renderTerminal.selectWord(details.localPosition);
  }

  void onLongPressMoveUpdate(LongPressMoveUpdateDetails details) {
    final start = _dragStartOnBuffer;
    if (start == null) return;
    renderTerminal.selectWordCells(
      start,
      renderTerminal.getCellOffset(details.localPosition),
    );
  }

  void onLongPressUp() => _endLongPress();

  /// The touch never became a long press, or the system took it away.
  void onLongPressCancel() {
    if (_longPressing) _endLongPress();
  }

  void _endLongPress() {
    _longPressing = false;
    _releaseDragStart();
  }

  void onDragStart(DragStartDetails details) {
    _keepDragStart(details.localPosition);
    details.kind == PointerDeviceKind.mouse
        ? renderTerminal.selectCharacters(details.localPosition)
        : renderTerminal.selectWord(details.localPosition);
    _beginDragScroll();
  }

  void onDragUpdate(DragUpdateDetails details) {
    _dragPointer = details.localPosition;
    _selectToPointer();
    _scrollPastEdge();
  }

  void onDragEnd(DragEndDetails details) => _endDrag();

  void onDragCancel() => _endDrag();

  void _endDrag() {
    _endDragScroll();
    _releaseDragStart();
  }

  /// Selects from the drag's start to the cell under the pointer. Past the
  /// top or bottom edge that is the edge row: the rows out of sight join the
  /// choice as the view scrolls them in, never before (#6035).
  void _selectToPointer() {
    final start = _dragStartOnBuffer;
    final pointer = _dragPointer;
    if (start == null || pointer == null) return;
    final bottom = math.max(0.0, renderTerminal.size.height - 1);
    final inside = Offset(pointer.dx, pointer.dy.clamp(0.0, bottom));
    renderTerminal.selectCells(start, renderTerminal.getCellOffset(inside));
  }

  void _beginDragScroll() {
    _endDragScroll();
    final scrollable = terminalView.scrollable;
    if (scrollable == null) return;
    // SelectableRegion's rate: a step of at most 20 pixels each 33 ms, and
    // no step, so no frame, once the view is at the end of its scrollback or
    // takes no scrolling (the alternate screen's physics).
    _edgeScroller = EdgeDraggingAutoScroller(
      scrollable,
      velocityScalar: 30,
      // It measures the pointer against the text, which its step moved.
      onScrollViewScrolled: _scrollPastEdge,
    );
    _dragScroll = scrollable.position..addListener(_selectToPointer);
  }

  /// Scrolls on while the pointer is past the top or bottom edge.
  void _scrollPastEdge() {
    final scroller = _edgeScroller;
    final pointer = _dragPointer;
    if (scroller == null || pointer == null) return;
    final past = pointer.dy < 0 || pointer.dy > renderTerminal.size.height;
    // Inside the view with no step under way there is nothing to start or
    // stop: a move skips the scroller's measuring, a walk up the whole tree.
    if (!past && !scroller.scrolling) return;
    // A drag whose start left the buffer chooses nothing more: it would
    // scroll text it cannot take.
    if (_dragStartOnBuffer == null) {
      scroller.stopAutoScroll();
      return;
    }
    scroller.startAutoScrollIfNecessary(
      Rect.fromCenter(
        center: renderTerminal.localToGlobal(pointer),
        width: 0,
        height: 0,
      ),
    );
  }

  void _endDragScroll() {
    _dragScroll?.removeListener(_selectToPointer);
    _dragScroll = null;
    final scroller = _edgeScroller;
    _edgeScroller = null;
    if (scroller == null || !scroller.scrolling) return;
    scroller.stopAutoScroll();
    // The step under way stops where it is, not up to 20 pixels on. Gone
    // with the view, its scrolling stopped with it.
    final position = terminalView.scrollable?.position;
    position?.jumpTo(position.pixels);
  }

  /// Keeps the cell at [local] as the start of a drag or long press.
  void _keepDragStart(Offset local) {
    _dragStart?.dispose();
    _dragStart = terminalView.widget.terminal.buffer.createAnchorFromOffset(
      renderTerminal.getCellOffset(local),
    );
    _dragPointer = null;
  }

  /// Lets go of the start once its gesture is over: the anchor holds its row,
  /// and the row its whole buffer, a terminal a keyframe replaced included.
  void _releaseDragStart() {
    _dragStart?.dispose();
    _dragStart = null;
    _dragPointer = null;
  }

  /// The drag's start, or null once it is no longer on the terminal's
  /// buffer: its row left a full scrollback, or a keyframe replaced the
  /// terminal, or the alternate screen took over. Its old cell would select
  /// someone else's text there.
  CellOffset? get _dragStartOnBuffer {
    final start = _dragStart;
    if (start == null || !start.attached) return null;
    final lines = terminalView.widget.terminal.buffer.lines;
    final y = start.y;
    if (y >= lines.length || !identical(lines[y], start.line)) return null;
    return start.offset;
  }
}
