import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'package:xterm/src/core/buffer/cell_offset.dart';
import 'package:xterm/src/core/buffer/line.dart';
import 'package:xterm/src/core/mouse/button.dart';
import 'package:xterm/src/core/mouse/button_state.dart';
import 'package:xterm/src/core/mouse/mode.dart';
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

  bool _hostHandlesTap = false;

  /// The pointer whose press the program was sent, until it comes up, and the
  /// cell it was last told of (#6037).
  int? _programPointer;
  CellOffset? _programCell;

  /// The Desktop's key was held as the button went down in a pane whose
  /// program tracks the mouse: that whole gesture is the Desktop's.
  bool _keptByKey = false;

  @override
  void dispose() {
    _dragStart?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    // Before the gestures below hear of a press: who gets it is decided once,
    // as the button goes down.
    return Listener(
      onPointerDown: _pointerDown,
      onPointerMove: _pointerMove,
      onPointerUp: (event) => _pointerLeft(event, event.position),
      onPointerCancel: (event) => _pointerLeft(event, null),
      child: _gestures(),
    );
  }

  Widget _gestures() {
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
      // onLongPressUp: onLongPressUp,
      onDragStart: onDragStart,
      onDragUpdate: onDragUpdate,
      onDoubleTapDown: onDoubleTapDown,
    );
  }

  bool get _shouldSendTapEvent =>
      !widget.readOnly &&
      !_keptByKey &&
      widget.terminalController.shouldSendPointerInput(PointerInput.tap);

  /// A press of the mouse. A program that asked for drags (1002, 1003) gets
  /// it, with each cell the pointer then enters and its release, unless the
  /// pane takes no input or the Desktop's key is held: Option on a Mac, Shift
  /// on Windows and Linux. With the key for a link held it stays the
  /// Desktop's too, as a click on a link is.
  void _pointerDown(PointerDownEvent event) {
    final terminal = terminalView.widget.terminal;
    final keyboard = HardwareKeyboard.instance;
    final mac = defaultTargetPlatform == TargetPlatform.macOS;
    _keptByKey = terminal.mouseMode != MouseMode.none &&
        (mac ? keyboard.isAltPressed : keyboard.isShiftPressed);
    final forLink = mac ? keyboard.isMetaPressed : keyboard.isControlPressed;
    final takes = event.kind == PointerDeviceKind.mouse &&
        event.buttons == kPrimaryMouseButton &&
        terminal.mouseMode.reportsDrags &&
        _shouldSendTapEvent &&
        !forLink;
    widget.terminalController.pressIsPrograms = takes;
    _programPointer = takes ? event.pointer : null;
    if (!takes) return;
    // A choice the Desktop still showed is over.
    if (widget.terminalController.selection != null) {
      widget.terminalController.clearSelection();
    }
    _programCell = _cellAt(event.position);
    _tellProgram(TerminalMouseButtonState.down, event.position);
  }

  /// One report for each cell the pointer enters, never for each pixel.
  void _pointerMove(PointerMoveEvent event) {
    if (event.pointer != _programPointer) return;
    final cell = _cellAt(event.position);
    if (cell == _programCell) return;
    _programCell = cell;
    _tellProgram(TerminalMouseButtonState.down, event.position, motion: true);
  }

  /// The button came up at [at], or the pointer was lost: the program is told
  /// of the release either way, where it last was.
  void _pointerLeft(PointerEvent event, Offset? at) {
    if (event.pointer != _programPointer) return;
    _programPointer = null;
    final last = renderTerminal.localToGlobal(
      renderTerminal.getOffset(_programCell!),
    );
    _tellProgram(TerminalMouseButtonState.up, at ?? last);
  }

  CellOffset _cellAt(Offset global) =>
      renderTerminal.getCellOffset(renderTerminal.globalToLocal(global));

  /// Past the pane's edge the report stays at the edge cell. The keys held go
  /// with it, but for the Desktop's own on a Mac.
  void _tellProgram(
    TerminalMouseButtonState state,
    Offset global, {
    bool motion = false,
  }) {
    final keyboard = HardwareKeyboard.instance;
    renderTerminal.mouseEvent(
      TerminalMouseButton.left,
      state,
      renderTerminal.globalToLocal(global),
      motion: motion,
      shift: keyboard.isShiftPressed,
      alt: keyboard.isAltPressed &&
          defaultTargetPlatform != TargetPlatform.macOS,
      ctrl: keyboard.isControlPressed,
    );
  }

  /// The program has this gesture: the Desktop sends it nothing more for it,
  /// and chooses nothing.
  bool get _isPrograms => widget.terminalController.pressIsPrograms;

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
    if (_hostHandlesTap || _isPrograms) return;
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
    if (_isPrograms) return;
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
    if (_hostHandlesTap || _isPrograms) return;
    renderTerminal.selectWord(details.localPosition);
  }

  void onLongPressStart(LongPressStartDetails details) {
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

  // void onLongPressUp() {}

  void onDragStart(DragStartDetails details) {
    if (_isPrograms) return;
    _keepDragStart(details.localPosition);
    details.kind == PointerDeviceKind.mouse
        ? renderTerminal.selectCharacters(details.localPosition)
        : renderTerminal.selectWord(details.localPosition);
  }

  void onDragUpdate(DragUpdateDetails details) {
    if (_isPrograms) return;
    _dragPointer = details.localPosition;
    _selectToPointer();
  }

  /// Selects from the drag's start to the cell under the pointer.
  void _selectToPointer() {
    final start = _dragStartOnBuffer;
    final pointer = _dragPointer;
    if (start == null || pointer == null) return;
    renderTerminal.selectCells(start, renderTerminal.getCellOffset(pointer));
  }

  /// Keeps the cell at [local] as the start of a drag or long press.
  void _keepDragStart(Offset local) {
    _dragStart?.dispose();
    _dragStart = terminalView.widget.terminal.buffer.createAnchorFromOffset(
      renderTerminal.getCellOffset(local),
    );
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
