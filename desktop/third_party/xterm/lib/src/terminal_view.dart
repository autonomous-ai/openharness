import 'package:flutter/cupertino.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:xterm/src/core/buffer/cell_offset.dart';

import 'package:xterm/src/core/input/keys.dart';
import 'package:xterm/src/terminal.dart';
import 'package:xterm/src/ui/controller.dart';
import 'package:xterm/src/ui/key_order.dart';
import 'package:xterm/src/ui/cursor_type.dart';
import 'package:xterm/src/ui/custom_text_edit.dart';
import 'package:xterm/src/ui/gesture/gesture_handler.dart';
import 'package:xterm/src/ui/ime_echo_hold.dart';
import 'package:xterm/src/ui/input_map.dart';
import 'package:xterm/src/ui/keyboard_listener.dart';
import 'package:xterm/src/ui/keyboard_visibility.dart';
import 'package:xterm/src/ui/render.dart';
import 'package:xterm/src/ui/scroll_handler.dart';
import 'package:xterm/src/ui/shortcut/actions.dart';
import 'package:xterm/src/ui/shortcut/shortcuts.dart';
import 'package:xterm/src/ui/terminal_text_style.dart';
import 'package:xterm/src/ui/terminal_theme.dart';
import 'package:xterm/src/ui/themes.dart';

class TerminalView extends StatefulWidget {
  const TerminalView(
    this.terminal, {
    super.key,
    this.controller,
    this.theme = TerminalThemes.defaultTheme,
    this.textStyle = const TerminalStyle(),
    this.textScaler,
    this.padding,
    this.scrollController,
    this.autoResize = true,
    this.resizeBuffer = true,
    this.renderingEnabled = true,
    this.outputRepaintInterval,
    this.backgroundOpacity = 1,
    this.focusNode,
    this.autofocus = false,
    this.onTapDown,
    this.onTapUp,
    this.onSecondaryTapDown,
    this.onSecondaryTapUp,
    this.mouseCursor = SystemMouseCursors.text,
    this.keyboardType = TextInputType.text,
    this.keyboardAppearance = Brightness.dark,
    this.cursorType = TerminalCursorType.block,
    this.alwaysShowCursor = false,
    this.deleteDetection = false,
    this.shortcuts,
    this.onKeyEvent,
    this.readOnly = false,
    this.inputOwner,
    this.hardwareKeyboardOnly = false,
    this.simulateScroll = true,
    this.onAltBufferScroll,
  });

  /// The underlying terminal that this widget renders.
  final Terminal terminal;

  final TerminalController? controller;

  /// The theme to use for this terminal.
  final TerminalTheme theme;

  /// The style to use for painting characters.
  final TerminalStyle textStyle;

  final TextScaler? textScaler;

  /// Padding around the inner [Scrollable] widget.
  final EdgeInsets? padding;

  /// Scroll controller for the inner [Scrollable] widget.
  final ScrollController? scrollController;

  /// Should this widget automatically notify the underlying terminal when its
  /// size changes. [true] by default.
  final bool autoResize;

  /// Resize the emulator together with the viewport. Set false for a remote
  /// grid: report the requested size through Terminal.onResize and retain the
  /// captured cells until the remote side supplies its resized screen.
  final bool resizeBuffer;

  /// Whether output should schedule renderer layout/paint work. Disable while
  /// retaining a hidden view; the terminal buffer continues receiving output.
  /// Re-enabling reconciles geometry and scroll position on the next layout.
  /// An enclosing disabled [TickerMode] also suspends rendering updates.
  final bool renderingEnabled;

  /// Coalesces terminal-output repaints to at most one per interval. Input and
  /// scrolling remain immediate. Null keeps every output update responsive.
  final Duration? outputRepaintInterval;

  /// Opacity of the terminal background. Set to 0 to make the terminal
  /// background transparent.
  final double backgroundOpacity;

  /// An optional focus node to use as the focus node for this widget.
  final FocusNode? focusNode;

  /// True if this widget will be selected as the initial focus when no other
  /// node in its scope is currently focused.
  final bool autofocus;

  /// Return true to handle this primary click in the host instead of sending
  /// mouse reports to the terminal or clearing its selection. The matching
  /// tap up still calls [onTapUp]; dragging does not complete a click.
  final bool Function(TapDownDetails, CellOffset)? onTapDown;

  /// Callback for a primary click handled locally, including [onTapDown].
  final void Function(TapUpDetails, CellOffset)? onTapUp;

  /// Function called when the user taps on the terminal with a secondary
  /// button.
  final void Function(TapDownDetails, CellOffset)? onSecondaryTapDown;

  /// Function called when the user stops holding down a secondary button.
  final void Function(TapUpDetails, CellOffset)? onSecondaryTapUp;

  /// The mouse cursor for mouse pointers that are hovering over the terminal.
  /// [SystemMouseCursors.text] by default.
  final MouseCursor mouseCursor;

  /// The type of information for which to optimize the text input control.
  /// [TextInputType.text] by default so native IMEs can compose text.
  final TextInputType keyboardType;

  /// The appearance of the keyboard. [Brightness.dark] by default.
  ///
  /// This setting is only honored on iOS devices.
  final Brightness keyboardAppearance;

  /// The type of cursor to use. [TerminalCursorType.block] by default.
  final TerminalCursorType cursorType;

  /// Whether to always show the cursor. This is useful for debugging.
  /// [false] by default.
  final bool alwaysShowCursor;

  /// Workaround to detect delete key for platforms and IMEs that does not
  /// emit hardware delete event. Prefered on mobile platforms. [false] by
  /// default.
  final bool deleteDetection;

  /// Shortcuts for this terminal. This has higher priority than input handler
  /// of the terminal If not provided, [defaultTerminalShortcuts] will be used.
  final Map<ShortcutActivator, Intent>? shortcuts;

  /// Keyboard event handler of the terminal. This has higher priority than
  /// [shortcuts] and input handler of the terminal.
  final FocusOnKeyEventCallback? onKeyEvent;

  /// True if no input should send to the terminal.
  final bool readOnly;

  /// Whose typing the input buffer holds, such as the agent's session. A new [terminal] for the
  /// same owner (its screen sent again whole) keeps the buffer and anything being composed in
  /// it; another owner starts empty. Null: every new terminal is another owner.
  final Object? inputOwner;

  /// True if only hardware keyboard events should be used as input. This will
  /// also prevent any on-screen keyboard to be shown.
  final bool hardwareKeyboardOnly;

  /// If true, when the terminal is in alternate buffer (for example running
  /// vim, man, etc), if the application does not declare that it can handle
  /// scrolling, the terminal will simulate scrolling by sending up/down arrow
  /// keys to the application. This is standard behavior for most terminal
  /// emulators. True by default.
  final bool simulateScroll;

  /// See `TerminalScrollGestureHandler.onAltBufferScroll` for why a caller would ever supply this —
  /// a program that owns terminal mouse-tracking but doesn't correctly handle wheel reports needs a
  /// backend-native way to scroll instead of the emulator's own mouse/key simulation.
  final void Function(bool up)? onAltBufferScroll;

  @override
  State<TerminalView> createState() => TerminalViewState();
}

class TerminalViewState extends State<TerminalView> {
  late FocusNode _focusNode;

  late final ShortcutManager _shortcutManager;

  final _customTextEditKey = GlobalKey<CustomTextEditState>();

  final _scrollableKey = GlobalKey<ScrollableState>();

  final _viewportKey = GlobalKey();

  /// What is painted over the terminal: [_echoHold], then [_composition].
  String? _composingText;

  int _composingBacktrackCells = 0;

  /// The input method's live pre-edit, as its client reports it.
  String? _composition;

  int _compositionBacktrackCells = 0;

  late final _echoHold = ImeEchoHold(onExpired: _showPreview);

  /// Keys the terminal answers wait here for the letters typed before them (#6292).
  late final _keyOrder = KeyOrder(
    whenTyped: (typed) {
      final editor = _customTextEditKey.currentState;
      if (editor == null) return typed();
      editor.whenTyped(typed);
    },
  );

  bool _disposed = false;

  late TerminalController _controller;

  late ScrollController _scrollController;

  RenderTerminal get renderTerminal =>
      _viewportKey.currentContext!.findRenderObject() as RenderTerminal;

  /// The view's own scrolling, through the scrollback.
  ScrollableState? get scrollable => _scrollableKey.currentState;

  @override
  void initState() {
    _focusNode = widget.focusNode ?? FocusNode();
    _controller = widget.controller ?? TerminalController();
    _scrollController = widget.scrollController ?? ScrollController();
    widget.terminal.addListener(_onTerminalChanged);
    _shortcutManager = ShortcutManager(
      shortcuts: widget.shortcuts ?? defaultTerminalShortcuts,
    );
    super.initState();
  }

  @override
  void didUpdateWidget(TerminalView oldWidget) {
    if (!identical(oldWidget.terminal, widget.terminal)) {
      oldWidget.terminal.removeListener(_onTerminalChanged);
      widget.terminal.addListener(_onTerminalChanged);
      _echoHold.reset();
      // The same owner's screen sent again whole: what is typed or composed stays its own.
      final sameOwner = widget.inputOwner != null &&
          identical(widget.inputOwner, oldWidget.inputOwner);
      if (!sameOwner) {
        // What was held was typed at the old terminal: it goes there now.
        _keyOrder.flush();
        // A marked string is owned by the old native input session. TerminalView
        // states are reused while switching agents, so never carry that overlay
        // or editing buffer into the newly selected terminal.
        _composingText = null;
        _composingBacktrackCells = 0;
        _composition = null;
        _compositionBacktrackCells = 0;
        final currentTerminal = widget.terminal;
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (!mounted || !identical(widget.terminal, currentTerminal)) return;
          _customTextEditKey.currentState?.resetEditingState(dropMarked: true);
        });
      }
    }
    if (oldWidget.focusNode != widget.focusNode) {
      if (oldWidget.focusNode == null) {
        _focusNode.dispose();
      }
      _focusNode = widget.focusNode ?? FocusNode();
    }
    if (oldWidget.controller != widget.controller) {
      if (oldWidget.controller == null) {
        _controller.dispose();
      }
      _controller = widget.controller ?? TerminalController();
    }
    if (oldWidget.scrollController != widget.scrollController) {
      if (oldWidget.scrollController == null) {
        _scrollController.dispose();
      }
      _scrollController = widget.scrollController ?? ScrollController();
    }
    _shortcutManager.shortcuts = widget.shortcuts ?? defaultTerminalShortcuts;
    super.didUpdateWidget(oldWidget);
  }

  @override
  void dispose() {
    widget.terminal.removeListener(_onTerminalChanged);
    // What is held goes to its terminal; nothing of this view is touched any more.
    _disposed = true;
    _keyOrder.flush();
    _echoHold.dispose();
    if (widget.focusNode == null) {
      _focusNode.dispose();
    }
    if (widget.controller == null) {
      _controller.dispose();
    }
    if (widget.scrollController == null) {
      _scrollController.dispose();
    }
    _shortcutManager.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    Widget child = Scrollable(
      key: _scrollableKey,
      controller: _scrollController,
      viewportBuilder: (context, offset) {
        return _TerminalView(
          key: _viewportKey,
          terminal: widget.terminal,
          controller: _controller,
          offset: offset,
          padding: MediaQuery.of(context).padding,
          autoResize: widget.autoResize,
          resizeBuffer: widget.resizeBuffer,
          renderingEnabled: widget.renderingEnabled,
          outputRepaintInterval: widget.outputRepaintInterval,
          textStyle: widget.textStyle,
          textScaler: widget.textScaler ?? MediaQuery.textScalerOf(context),
          theme: widget.theme,
          fillsBackground: widget.backgroundOpacity >= 1,
          focusNode: _focusNode,
          cursorType: widget.cursorType,
          alwaysShowCursor: widget.alwaysShowCursor,
          onEditableRect: _onEditableRect,
          composingText: _composingText,
          composingBacktrackCells: _composingBacktrackCells,
        );
      },
    );

    child = TerminalScrollGestureHandler(
      terminal: widget.terminal,
      simulateScroll: widget.simulateScroll,
      onAltBufferScroll: widget.onAltBufferScroll,
      // Pointer events carry window coordinates; each pane owns a local grid.
      getCellOffset: (offset) =>
          renderTerminal.getCellOffset(renderTerminal.globalToLocal(offset)),
      getLineHeight: () => renderTerminal.lineHeight,
      child: child,
    );

    if (!widget.hardwareKeyboardOnly) {
      child = CustomTextEdit(
        key: _customTextEditKey,
        focusNode: _focusNode,
        autofocus: widget.autofocus,
        inputType: widget.keyboardType,
        keyboardAppearance: widget.keyboardAppearance,
        deleteDetection: widget.deleteDetection,
        onInsert: _onInsert,
        onDelete: (count) {
          _scrollToBottom();
          for (var index = 0; index < count; index++) {
            widget.terminal.keyInput(TerminalKey.backspace);
          }
          if (_echoHold.delete(count)) _showPreview();
        },
        onComposing: _onComposing,
        onAction: (action) {
          _scrollToBottom();
          if (action == TextInputAction.done ||
              action == TextInputAction.newline) {
            _dropEchoHold();
            widget.terminal.keyInput(TerminalKey.enter);
            _customTextEditKey.currentState?.resetEditingState();
          }
        },
        onKeyEvent: _handleKeyEvent,
        onArrived: _keyOrder.arrived,
        readOnly: widget.readOnly,
        child: child,
      );
    } else if (!widget.readOnly) {
      // Only listen for key input from a hardware keyboard.
      child = CustomKeyboardListener(
        child: child,
        focusNode: _focusNode,
        autofocus: widget.autofocus,
        onInsert: _onInsert,
        onComposing: (text) => _onComposing(text, 0),
        onKeyEvent: _handleKeyEvent,
      );
    }

    child = TerminalActions(
      terminal: widget.terminal,
      controller: _controller,
      child: child,
    );

    child = KeyboardVisibilty(
      onKeyboardShow: _onKeyboardShow,
      child: child,
    );

    child = TerminalGestureHandler(
      terminalView: this,
      terminalController: _controller,
      onTapUp: _onTapUp,
      onTapDown: _onTapDown,
      onSecondaryTapDown:
          widget.onSecondaryTapDown != null ? _onSecondaryTapDown : null,
      onSecondaryTapUp:
          widget.onSecondaryTapUp != null ? _onSecondaryTapUp : null,
      readOnly: widget.readOnly,
      child: child,
    );

    child = MouseRegion(
      cursor: widget.mouseCursor,
      child: child,
    );

    child = Container(
      color: widget.theme.background.withOpacity(widget.backgroundOpacity),
      padding: widget.padding,
      child: child,
    );

    return child;
  }

  void requestKeyboard() {
    _customTextEditKey.currentState?.requestKeyboard();
  }

  void closeKeyboard() {
    _customTextEditKey.currentState?.closeKeyboard();
  }

  Rect get cursorRect {
    return renderTerminal.cursorOffset & renderTerminal.cellSize;
  }

  Rect get globalCursorRect {
    return renderTerminal.localToGlobal(renderTerminal.cursorOffset) &
        renderTerminal.cellSize;
  }

  void _onTapUp(TapUpDetails details) {
    final offset = renderTerminal.getCellOffset(
      renderTerminal.globalToLocal(details.globalPosition),
    );
    widget.onTapUp?.call(details, offset);
  }

  /// A press that goes to the program in the view (#6037) still brings the
  /// keyboard here, as a click does.
  void focusForProgramPress() {
    if (!widget.hardwareKeyboardOnly) {
      _customTextEditKey.currentState?.requestKeyboard();
    } else {
      _focusNode.requestFocus();
    }
  }

  bool _onTapDown(TapDownDetails details) {
    final offset = renderTerminal.getCellOffset(
      renderTerminal.globalToLocal(details.globalPosition),
    );
    if (widget.onTapDown?.call(details, offset) ?? false) return true;
    if (_controller.selection != null) {
      _controller.clearSelection();
    } else {
      if (!widget.hardwareKeyboardOnly) {
        _customTextEditKey.currentState?.requestKeyboard();
      } else {
        _focusNode.requestFocus();
      }
    }
    return false;
  }

  void _onSecondaryTapDown(TapDownDetails details) {
    final offset = renderTerminal.getCellOffset(details.localPosition);
    widget.onSecondaryTapDown?.call(details, offset);
  }

  void _onSecondaryTapUp(TapUpDetails details) {
    final offset = renderTerminal.getCellOffset(details.localPosition);
    widget.onSecondaryTapUp?.call(details, offset);
  }

  bool get hasInputConnection {
    return _customTextEditKey.currentState?.hasInputConnection == true;
  }

  void _onInsert(String text) {
    if (text.isEmpty) return;

    final key = charToTerminalKey(text.trim());

    // On mobile platforms there is no guarantee that virtual keyboard will
    // generate hardware key events. So we need first try to send the key
    // as a hardware key event. If it fails, then we send it as a text input.
    final consumed = key == null ? false : widget.terminal.keyInput(key);

    if (!consumed) {
      widget.terminal.textInput(text);
    }
    if (_echoHold.insert(text)) _showPreview();

    _scrollToBottom();
  }

  void _onComposing(String? text, int backtrackCells) {
    final committed = _composition;
    // Clearing a live composition is how its commit begins: the delete and
    // insert that carry it to the terminal follow in the same input event.
    if (text == null &&
        committed != null &&
        !_terminalAlreadyEchoes(committed)) {
      _echoHold.beginCommit();
    }
    _composition = text;
    _compositionBacktrackCells = backtrackCells;
    _showPreview();
  }

  /// Paints the commit still awaiting its echo, then the live composition.
  void _showPreview() {
    if (!mounted) return;
    var composing = _composition;
    if (composing != null &&
        _echoHold.isEmpty &&
        _terminalAlreadyEchoes(composing)) {
      composing = null;
    }
    final preview = _echoHold.preview(composing, _compositionBacktrackCells);
    final text = preview?.text;
    final backtrackCells = preview?.backtrackCells ?? 0;
    if (_composingText == text && _composingBacktrackCells == backtrackCells) {
      return;
    }
    setState(() {
      _composingText = text;
      _composingBacktrackCells = backtrackCells;
    });
  }

  /// A key the terminal answers itself — Return, an arrow, a control chord —
  /// moves on from the text being held, which the echo may never show.
  void _dropEchoHold() {
    if (_echoHold.isEmpty) return;
    _echoHold.clear();
    _showPreview();
  }

  /// The native macOS input client keeps a marked range while a remote TUI
  /// has already echoed the exact same characters. Keeping our own preview in
  /// that case duplicates the cells and makes them look underlined/stale until
  /// the next keyframe. A real CJK pre-edit has not reached the PTY yet, so it
  /// does not match the cells before the cursor and remains visible.
  bool _terminalAlreadyEchoes(String text) =>
      text.isNotEmpty && _textBeforeCursor().endsWith(text);

  String _textBeforeCursor() {
    final buffer = widget.terminal.buffer;
    if (buffer.cursorX <= 0) return '';
    return buffer.currentLine.getText(0, buffer.cursorX);
  }

  void _onTerminalChanged() {
    if (_composingText == null) return;
    _echoHold.echoed(_textBeforeCursor());
    _showPreview();
  }

  @visibleForTesting
  String? get debugComposingText => _composingText;

  /// Live input-client composition, independent of its visual preview (which
  /// may already match echoed terminal cells). Workspace shortcuts must let
  /// the IME finish its marked text before claiming a key.
  bool get isComposing {
    final range =
        _customTextEditKey.currentState?.currentTextEditingValue?.composing;
    return range != null && range.isValid && !range.isCollapsed;
  }

  KeyEventResult _handleKeyEvent(FocusNode focusNode, KeyEvent event) {
    final resultOverride = widget.onKeyEvent?.call(focusNode, event);
    if (resultOverride != null && resultOverride != KeyEventResult.ignored) {
      return resultOverride;
    }

    // ignore: invalid_use_of_protected_member
    final shortcutResult = _shortcutManager.handleKeypress(
      focusNode.context!,
      event,
    );

    if (shortcutResult != KeyEventResult.ignored) {
      return shortcutResult;
    }

    if (event is KeyUpEvent) {
      return KeyEventResult.ignored;
    }

    final key = keyToTerminalKey(event.logicalKey);
    final reservesTerminalKey = HardwareKeyboard.instance.isControlPressed ||
        HardwareKeyboard.instance.isMetaPressed;

    // Let the native text input client process Backspace while editable. Some
    // IMEs emit it internally to replace an earlier committed letter (Telex
    // does this for transformations such as `u` to `ư`).
    //
    // ONLY WHERE THE EMBEDDER HOLDS UP ITS END. This hands the key to the
    // platform and sends nothing, which is a bargain only Apple's embedder
    // keeps: AppKit turns Backspace into `deleteBackward:` and ships the
    // selector to Dart over `TextInputClient.performSelectors`, which
    // CustomTextEdit answers (see its performSelector). The GTK embedder has
    // no performSelectors channel method at all, and its key handler names
    // GDK_KEY_BackSpace explicitly to do NOTHING with it — "already handled
    // inside the framework in RenderEditable", which is true of an
    // EditableText and false of the bare TextInputClient below. So on Linux
    // the key was dropped here, dropped again by the engine, and no byte ever
    // reached the pty: everything typed except Backspace.
    //
    // Everywhere else the key falls through to keyInput() at the bottom, where
    // the keytab turns it into ^? (\x7f). Composition is not at risk either
    // way — while an IME is composing, CustomTextEdit._onKeyEvent never calls
    // this method.
    //
    // ⌥⌫ IS NOT THAT KEY. AppKit turns it into `deleteWordBackward:`, which
    // CustomTextEdit does not answer — it takes `deleteBackward*` and nothing
    // else — so handing it over dropped it on the floor and no byte reached
    // the pty: the chord did nothing whatsoever. No IME needs it either; the
    // internal deletes they make are plain Backspaces. It belongs to keyInput
    // below, where ⌥ becomes the Meta prefix a prompt reads as "kill the word
    // behind me" (see AltAsMetaInputHandler in lib/terminal/terminal_input.dart).
    //
    // A BROWSER IS NOT APPLE'S EMBEDDER, whatever `defaultTargetPlatform` says
    // (it reads macOS in Chrome on a Mac, iOS on an iPhone). Flutter web sends
    // no performSelectors; the browser just deletes from the hidden input, so
    // a Backspace with nothing typed there — a pasted `[Image #1]` at an agent
    // prompt — changed nothing and never reached the pty.
    final nativeClientOwnsBackspace = !kIsWeb &&
        (defaultTargetPlatform == TargetPlatform.macOS ||
            defaultTargetPlatform == TargetPlatform.iOS);
    if (key == TerminalKey.backspace &&
        nativeClientOwnsBackspace &&
        !widget.hardwareKeyboardOnly &&
        !reservesTerminalKey &&
        !HardwareKeyboard.instance.isAltPressed) {
      _leftToPlatform(event);
      return KeyEventResult.skipRemainingHandlers;
    }

    // On macOS a physical key arrives before the platform text-input client
    // reports its composing value. Forwarding printable keys here therefore
    // leaks IME pre-edit input (for example `ni`) to the PTY before the final
    // committed text (`に`) arrives. Let TextInputClient own all text without
    // Control/Command; it will call _onInsert exactly once on commit.
    final isTextInput = _isPrintableText(event.character);
    // Linux's left Alt is Meta for readline/Vim: preserve the actual case
    // and punctuation produced by the keyboard layout. Right Alt (AltGr)
    // and macOS Option stay with the native text input client.
    final keyboard = HardwareKeyboard.instance;
    final linuxMeta = defaultTargetPlatform == TargetPlatform.linux &&
        keyboard.logicalKeysPressed.contains(LogicalKeyboardKey.altLeft) &&
        !keyboard.logicalKeysPressed.contains(LogicalKeyboardKey.altRight) &&
        !keyboard.isControlPressed &&
        !keyboard.isMetaPressed;
    if (isTextInput && linuxMeta) {
      final text = '\x1b${event.character}';
      final own = _ownTerminal();
      _keyOrder.send(() {
        own.terminal().textInput(text);
        if (!own.here()) return;
        _dropEchoHold();
        _scrollToBottom();
      });
      return KeyEventResult.handled;
    }
    // macOS's "Add period with double-space" (Keyboard › Text Input, on by
    // default) acts on the input method's side: the second press does not
    // insert a space, it asks the client to REPLACE the first one with ". ".
    // A prompt is not prose, and neither the input configuration nor the app's
    // own defaults turn it off (both measured). So the space bar never reaches
    // the input method here: it is typed straight into the buffer and the pty.
    // Unless something is being composed — a Telex word, a CJK candidate, a
    // dead key — where the space belongs to the IME, which commits with it.
    final editor = _customTextEditKey.currentState;
    if (defaultTargetPlatform == TargetPlatform.macOS &&
        event.character == ' ' &&
        !reservesTerminalKey &&
        !HardwareKeyboard.instance.isAltPressed &&
        !isComposing &&
        editor != null) {
      // Always the app's own, so macOS never makes ". " of two; behind what is on its way, so it
      // does not overtake it. macOS hands the app a key's value before its next key, so a word
      // the input method marks is seen here first, and the space then is the input method's.
      // Held behind a Backspace or a key whose value never came, its turn may come as a word
      // is marked: it goes straight to the terminal then, before the word, which stays whole.
      final own = _ownTerminal();
      _keyOrder.send(() {
        final editor = _customTextEditKey.currentState;
        if (own.here() && editor != null && !isComposing) {
          editor.insertTyped(' ');
        } else {
          own.terminal().textInput(' ');
        }
      });
      return KeyEventResult.handled;
    }

    if (isTextInput && !reservesTerminalKey) {
      // Do not let another Flutter shortcut consume this before macOS gets a
      // chance to update the native text-input client.
      _leftToPlatform(event);
      return KeyEventResult.skipRemainingHandlers;
    }

    if (key == null) {
      return KeyEventResult.ignored;
    }

    // ⌘ IS THE APP'S MODIFIER, NEVER THE TERMINAL'S. No terminal emulator sends
    // a Command chord to the pty — Terminal.app and iTerm both reserve it for
    // themselves — but this fell through to keyInput() below, which is not even
    // given `meta`, so ⌘] arrived as a bare bracketRight: it typed "]" into the
    // shell AND returned handled, which stopped the chord from ever reaching
    // the app's own Shortcuts above. That is one bug wearing two faces, and it
    // ate every app shortcut whose base key has a terminal mapping — moving
    // between panes, closing one, opening an agent, reloading.
    //
    // Returning `ignored` (not skipRemainingHandlers) is the point: the event
    // keeps travelling UP the focus chain to those Shortcuts. xterm's own
    // ⌘C/⌘V/⌘A are matched earlier, by the shortcut map, so they still work.
    //
    // Not gated on Apple: ⌘ is this app's modifier on every desktop it runs on
    // (app_shortcuts.dart declares every one of them `meta: true`, which is
    // the Super key on Linux). Gating it there meant a focused terminal on
    // Linux swallowed Super+key — typing the bare letter into the shell — and
    // the app's own Shortcuts never saw a single chord.
    if (HardwareKeyboard.instance.isMetaPressed) {
      return KeyEventResult.ignored;
    }

    // ⌃⇥ IS THE APP'S, EVERYWHERE. Ctrl generally belongs to the terminal — it
    // is how a shell gets ^C, ^D, ^Z — so this is a single named exception
    // rather than a rule about Ctrl: no shell or tmux binding uses Ctrl+Tab,
    // and it is the chord every tabbed app moves between views with, so the
    // hand reaches for it here too. Without this the terminal answered it and
    // the app's Shortcuts never saw the key.
    if (key == TerminalKey.tab && HardwareKeyboard.instance.isControlPressed) {
      return KeyEventResult.ignored;
    }

    final ctrl = HardwareKeyboard.instance.isControlPressed;
    // Read in the terminal's state at the press, sent when its turn comes.
    final output = widget.terminal.keyOutput(
      key,
      ctrl: ctrl,
      alt: HardwareKeyboard.instance.isAltPressed,
      shift: HardwareKeyboard.instance.isShiftPressed,
    );
    if (output == null) return KeyEventResult.ignored;

    final own = _ownTerminal();
    void send() {
      own.terminal().onOutput?.call(output);
      if (!own.here()) return;
      _scrollToBottom();
      _dropEchoHold();
      // A word the input method began marking while Return waited stays its own.
      if (key == TerminalKey.enter && !isComposing) {
        _customTextEditKey.currentState?.resetEditingState();
      }
    }

    // Esc and Ctrl-C stop an agent or a program: a stop never waits. What is held goes first, and
    // a letter still on its way lands after the stop, as if typed a moment later.
    if (key == TerminalKey.escape || (ctrl && key == TerminalKey.keyC)) {
      _keyOrder.flush();
      send();
    } else {
      _keyOrder.send(send);
    }
    return KeyEventResult.handled;
  }

  /// Sends [send] now, or once what was typed before it has arrived (#6292): for the app's own
  /// keys that write to the terminal.
  void sendInOrder(void Function() send) => _keyOrder.send(send);

  /// Sends what waits for typed input now: before a paste, which waits for nothing typed.
  void sendHeld() => _keyOrder.flush();

  /// A key whose input the platform delivers later: a letter, a dead key, a native Backspace.
  void _leftToPlatform(KeyEvent event) {
    // Without a connection nothing comes back; a held letter on macOS opens the accent menu
    // instead of repeating.
    if (widget.hardwareKeyboardOnly || !hasInputConnection) return;
    if (event is KeyRepeatEvent &&
        defaultTargetPlatform == TargetPlatform.macOS &&
        event.logicalKey != LogicalKeyboardKey.backspace) {
      return;
    }
    _keyOrder.leftToPlatform();
    _customTextEditKey.currentState?.handedOn(event.character);
  }

  /// The terminal a key pressed now goes to when its turn comes: this view's, while it shows the
  /// same owner's screen, else the one it was pressed at; and whether the view is still that one's.
  ({Terminal Function() terminal, bool Function() here}) _ownTerminal() {
    final pressedAt = widget.terminal;
    final owner = widget.inputOwner;
    bool here() =>
        !_disposed &&
        (identical(widget.terminal, pressedAt) ||
            (owner != null && identical(widget.inputOwner, owner)));
    return (terminal: () => here() ? widget.terminal : pressedAt, here: here);
  }

  bool _isPrintableText(String? text) {
    if (text == null || text.isEmpty) return false;

    // Backspace, Enter, Tab, Escape, Delete and macOS function/navigation
    // keys can all carry a `character` value. They remain terminal controls;
    // only actual printable text is deferred to the native IME.
    return text.runes.every(
      (rune) =>
          rune >= 0x20 && rune != 0x7f && (rune < 0xf700 || rune > 0xf8ff),
    );
  }

  void _onKeyboardShow() {
    if (_focusNode.hasFocus) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        _scrollToBottom();
      });
    }
  }

  void _onEditableRect(Rect rect, Rect caretRect) {
    _customTextEditKey.currentState?.setEditableRect(rect, caretRect);
  }

  /// Show the latest output when the current buffer and viewport are laid out.
  void scrollToBottom() {
    // A resize can land between ticks of a fling or driven scroll. Cancelling
    // that activity is part of returning to live output; otherwise its next
    // tick overwrites the freshly aligned offset with an old history position.
    final position = _scrollableKey.currentState?.position;
    if (position is ScrollPositionWithSingleContext) position.goIdle();
    renderTerminal.scrollToBottom();
  }

  void _scrollToBottom() => scrollToBottom();
}

class _TerminalView extends LeafRenderObjectWidget {
  const _TerminalView({
    super.key,
    required this.terminal,
    required this.controller,
    required this.offset,
    required this.padding,
    required this.autoResize,
    required this.resizeBuffer,
    required this.renderingEnabled,
    this.outputRepaintInterval,
    required this.textStyle,
    required this.textScaler,
    required this.theme,
    this.fillsBackground = true,
    required this.focusNode,
    required this.cursorType,
    required this.alwaysShowCursor,
    this.onEditableRect,
    this.composingText,
    this.composingBacktrackCells = 0,
  });

  final Terminal terminal;

  final TerminalController controller;

  final ViewportOffset offset;

  final EdgeInsets padding;

  final bool autoResize;

  final bool resizeBuffer;

  final bool renderingEnabled;

  final Duration? outputRepaintInterval;

  final TerminalStyle textStyle;

  final TextScaler textScaler;

  final TerminalTheme theme;

  /// See [RenderTerminal.fillsBackground].
  final bool fillsBackground;

  final FocusNode focusNode;

  final TerminalCursorType cursorType;

  final bool alwaysShowCursor;

  final EditableRectCallback? onEditableRect;

  final String? composingText;

  final int composingBacktrackCells;

  @override
  RenderTerminal createRenderObject(BuildContext context) {
    return RenderTerminal(
      terminal: terminal,
      controller: controller,
      offset: offset,
      padding: padding,
      autoResize: autoResize,
      resizeBuffer: resizeBuffer,
      renderingEnabled:
          renderingEnabled && TickerMode.valuesOf(context).enabled,
      outputRepaintInterval: outputRepaintInterval,
      textStyle: textStyle,
      textScaler: textScaler,
      theme: theme,
      fillsBackground: fillsBackground,
      focusNode: focusNode,
      cursorType: cursorType,
      alwaysShowCursor: alwaysShowCursor,
      onEditableRect: onEditableRect,
      composingText: composingText,
      composingBacktrackCells: composingBacktrackCells,
    )..devicePixelRatio = MediaQuery.devicePixelRatioOf(context);
  }

  @override
  void updateRenderObject(BuildContext context, RenderTerminal renderObject) {
    renderObject
      ..renderingEnabled =
          renderingEnabled && TickerMode.valuesOf(context).enabled
      ..outputRepaintInterval = outputRepaintInterval
      ..terminal = terminal
      ..controller = controller
      ..offset = offset
      ..padding = padding
      ..autoResize = autoResize
      ..resizeBuffer = resizeBuffer
      ..textStyle = textStyle
      ..textScaler = textScaler
      ..theme = theme
      ..fillsBackground = fillsBackground
      ..focusNode = focusNode
      ..cursorType = cursorType
      ..alwaysShowCursor = alwaysShowCursor
      ..onEditableRect = onEditableRect
      ..composingText = composingText
      ..composingBacktrackCells = composingBacktrackCells
      ..devicePixelRatio = MediaQuery.devicePixelRatioOf(context);
  }
}
