import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:xterm/src/utils/unicode_v11.dart';

class CustomTextEdit extends StatefulWidget {
  const CustomTextEdit({
    super.key,
    required this.child,
    required this.onInsert,
    required this.onDelete,
    required this.onComposing,
    required this.onAction,
    required this.onKeyEvent,
    this.onArrived,
    required this.focusNode,
    this.autofocus = false,
    this.readOnly = false,
    // this.initEditingState = TextEditingValue.empty,
    this.inputType = TextInputType.text,
    this.inputAction = TextInputAction.newline,
    this.keyboardAppearance = Brightness.light,
    this.deleteDetection = false,
    this.semanticLabel,
  });

  final Widget child;

  final void Function(String) onInsert;

  final void Function(int count) onDelete;

  final void Function(String? text, int backtrackCells) onComposing;

  final void Function(TextInputAction) onAction;

  final KeyEventResult Function(FocusNode, KeyEvent) onKeyEvent;

  /// Called once the platform's text for a key it was left ([onKeyEvent] not handling it) has
  /// been applied: a value that changes the text with nothing marked, or a native delete. A
  /// marked value is not a key's text yet: a dead key gives one, and its letter the text. Nor is
  /// one that only removes typed text: an input method that edits around the caret (Telex by
  /// surrounding text) deletes first, then commits, both for one key.
  final VoidCallback? onArrived;

  final FocusNode focusNode;

  final bool autofocus;

  final bool readOnly;

  final TextInputType inputType;

  final TextInputAction inputAction;

  final Brightness keyboardAppearance;

  final bool deleteDetection;
  final String? semanticLabel;

  @override
  CustomTextEditState createState() => CustomTextEditState();
}

class CustomTextEditState extends State<CustomTextEdit> with TextInputClient {
  TextInputConnection? _connection;

  @override
  void initState() {
    widget.focusNode.addListener(_onFocusChange);
    super.initState();
  }

  @override
  void didUpdateWidget(CustomTextEdit oldWidget) {
    super.didUpdateWidget(oldWidget);

    if (widget.focusNode != oldWidget.focusNode) {
      oldWidget.focusNode.removeListener(_onFocusChange);
      widget.focusNode.addListener(_onFocusChange);
    }

    if (!_shouldCreateInputConnection) {
      _closeInputConnectionIfNeeded();
    } else {
      if (oldWidget.readOnly && widget.focusNode.hasFocus) {
        _openInputConnection();
      }
    }
  }

  @override
  void dispose() {
    widget.focusNode.removeListener(_onFocusChange);
    // The view going away sends what its keys hold itself (TerminalView.dispose).
    _whenTyped.clear();
    _closeInputConnectionIfNeeded();
    _semanticEditingState.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Focus(
      focusNode: widget.focusNode,
      // The text-field node owns focus semantics. A second focused ancestor can
      // deactivate the web editor or hide the native accessibility input target.
      includeSemantics: false,
      autofocus: widget.autofocus,
      onKeyEvent: _onKeyEvent,
      // Browser input and native dictation/accessibility both need an editable semantic
      // target: a bare TextInputClient exposes no text field to macOS accessibility.
      child: ListenableBuilder(
        listenable: Listenable.merge([widget.focusNode, _semanticEditingState]),
        builder: (context, _) => Semantics(
          container: true,
          excludeSemantics: true,
          // Read-only observers are output surfaces, not browser editors. The web engine
          // creates a writable DOM textarea even for a semantic readOnly text field.
          textField: !widget.readOnly,
          enabled: true,
          focusable: !widget.readOnly,
          focused: !widget.readOnly && widget.focusNode.hasFocus,
          multiline: true,
          label: widget.semanticLabel ??
              (widget.readOnly ? 'Terminal output' : 'Terminal input'),
          value: _semanticEditingState.value.text,
          onTap: widget.readOnly ? null : requestKeyboard,
          onFocus: widget.readOnly ? null : requestKeyboard,
          onSetText: widget.readOnly
              ? null
              : (text) {
                  if (widget.readOnly) return;
                  final value = TextEditingValue(
                    text: text,
                    selection: TextSelection.collapsed(offset: text.length),
                  );
                  _applyEditingValue(
                    value,
                    hasTextMutation: value.text != _currentEditingState.text,
                  );
                  // A semantic action did not originate in the platform editor. Keep
                  // its buffer current so the next native key cannot replay old text.
                  _setPlatformState(_currentEditingState);
                },
          child: widget.child,
        ),
      ),
    );
  }

  bool get hasInputConnection => _connection != null && _connection!.attached;

  void requestKeyboard() {
    if (widget.focusNode.hasFocus) {
      _openInputConnection();
    } else {
      widget.focusNode.requestFocus();
    }
  }

  void closeKeyboard() {
    if (hasInputConnection) {
      _connection?.close();
    }
  }

  void setEditingState(TextEditingValue value) {
    _cancelPendingDeletes();
    _currentEditingState = value;
    _semanticEditingState.value = value;
    _terminalText = value.text;
    _setPlatformState(value);
  }

  /// Types [text] at the cursor without going through the platform's input
  /// method: the native buffer is updated to match and the terminal receives
  /// it, exactly as if the input client had inserted it.
  ///
  /// For a key the terminal must not let the input method see — on macOS the
  /// space bar, whose second press "Add period with double-space" turns into
  /// a REPLACEMENT of the first space with ". " (`TerminalView`). Never call
  /// while composing: marked text belongs to the IME.
  void insertTyped(String text) {
    final value = _currentEditingState;
    final selection = value.selection.isValid
        ? value.selection
        : TextSelection.collapsed(offset: value.text.length);
    final next = value.replaced(selection, text);
    _cancelPendingDeletes();
    _currentEditingState = next;
    _semanticEditingState.value = next;
    _syncTerminalText(next.text);
    _setPlatformState(next);
  }

  /// Clears the native input buffer after the terminal accepts a command.
  /// It intentionally stays intact between ordinary key presses: Vietnamese
  /// Telex needs the preceding `u` available to convert it into `ư`.
  ///
  /// While the platform may still type on its buffer, or a word is marked there, the emptying
  /// waits until it can't: the line just sent is sealed meanwhile ([_sealed]).
  ///
  /// [dropMarked] is for a pane that turns to another agent: a word marked there was the old
  /// agent's and must never reach the new one, so the emptying drops it (a platform drops what
  /// it marked when the app sets a buffer with nothing marked) instead of waiting for it.
  void resetEditingState({bool dropMarked = false}) {
    _cancelPendingDeletes();
    final marked = _currentEditingState.composing;
    if (dropMarked && marked.isValid && !marked.isCollapsed) {
      _currentEditingState = TextEditingValue(
        text: _currentEditingState.text
            .replaceRange(marked.start, marked.end, ''),
        selection: TextSelection.collapsed(offset: marked.start),
      );
      _semanticEditingState.value = _currentEditingState;
      widget.onComposing(null, 0);
    }
    final connection = _connection;
    if (connection == null || !connection.attached || _quiet) {
      _resetWaiting = false;
      _setWaiting = false;
      _sealed = 0;
      _currentEditingState = _initEditingState.copyWith();
      _semanticEditingState.value = _currentEditingState;
      _terminalText = _currentEditingState.text;
      widget.onComposing(null, 0);
      if (connection != null && connection.attached) {
        connection.setEditingState(_currentEditingState);
      }
      return;
    }
    _sealed = _terminalText.length;
    _resetWaiting = true;
    _setWaiting = false;
    if (!_allTyped) _ask();
  }

  /// The app sets the platform's buffer after Return, for its own space on macOS, for a delete it
  /// answered, for another agent's line. A key the platform still has to type when such a set
  /// reaches it is typed on the buffer it had, and its value read on the new one sent the line
  /// again or took letters back with the next key (#6291, #6321). So the app changes the buffer
  /// only when nothing more can be typed on the one the platform has: every key it left to the
  /// platform typed, and no word marked. Then every value is on the one buffer the app knows.
  ///
  /// On macOS and Windows that always holds between keys: their engines hand the app a key only
  /// once the one before it is typed. Linux's hands keys on as they are pressed, so there the app
  /// asks the platform a question after the keys it left to it ([whenTyped]).
  static bool get _keysWaitForTheirText =>
      kIsWeb || defaultTargetPlatform != TargetPlatform.linux;

  /// Asked of the platform, it answers no platform: the answer, a refusal, comes after every key
  /// the app answered before asking, since the platform takes the app's answers, sets and
  /// questions in the order they were sent, and types a key when the answer to it comes up.
  static const _heardMethod = 'TextInput.harnessHeard';

  /// Keys left to the platform so far ([handedOn]), and how many of them it has surely typed.
  int _handedOn = 0;
  int _typed = 0;

  /// Whether a [whenTyped] question has not been answered yet, and who waits for its answer.
  bool _asking = false;
  final _whenTyped = <({int upTo, VoidCallback typed})>[];

  /// A set of the buffer waiting until nothing more can be typed on the platform's: an emptying
  /// after Return, or the app's own buffer.
  bool _resetWaiting = false;
  bool _setWaiting = false;

  /// Where an emptying after Return waits: the length of [_terminalText] the terminal has already
  /// taken as a sent line. No change before it reaches the terminal (#6321): an input method that
  /// still sees the sent word may reshape it (Telex `viet`, Return, `j`).
  int _sealed = 0;

  /// The characters of keys left to the platform whose text has not come yet, oldest first, and
  /// the one a value that just came answers: a value that only changes sealed text gives the
  /// terminal its key's own character, so nothing typed is eaten.
  final _keysOut = <String>[];
  static const _maxKeysOut = 16;
  String? _valueKey;

  /// A key was left to the platform: its text is on its way, typed on the buffer it has now.
  void handedOn(String? character) {
    _handedOn++;
    if (_keysOut.length >= _maxKeysOut) _keysOut.removeAt(0);
    _keysOut.add(character ?? '');
  }

  /// Calls [typed] once the platform has typed every key left to it so far. Answers come in
  /// order, so a later one also ends what an earlier one would have; closing the input drops
  /// the question with the input, and whoever waits ends there (KeyOrder.flush).
  void whenTyped(VoidCallback typed) {
    _whenTyped.add((upTo: _handedOn, typed: typed));
    _ask();
  }

  bool get _allTyped => _keysWaitForTheirText || _typed == _handedOn;

  bool get _quiet =>
      _allTyped &&
      _currentEditingState.composing.isCollapsed &&
      _pendingDeleteSelectors == 0;

  void _ask() {
    if (_asking) return;
    final connection = _connection;
    if (connection == null || !connection.attached) {
      _typed = _handedOn;
      _answered();
      return;
    }
    _asking = true;
    final upTo = _handedOn;
    void heard() {
      if (!identical(connection, _connection)) return;
      _asking = false;
      if (upTo > _typed) _typed = upTo;
      // Every key is typed: none is still owed a value, whatever an input method sent for each.
      if (_typed == _handedOn) _keysOut.clear();
      _answered();
    }

    SystemChannels.textInput
        .invokeMethod<void>(_heardMethod)
        .then((_) => heard(), onError: (Object _) => heard());
  }

  void _answered() {
    // Only who waits for keys the answer covers: a key left after the question was asked waits
    // for the next one.
    final done = [
      for (final waiter in _whenTyped)
        if (waiter.upTo <= _typed || _keysWaitForTheirText) waiter,
    ];
    _whenTyped.removeWhere(done.contains);
    for (final waiter in done) {
      waiter.typed();
    }
    _setWhenQuiet();
    if (_whenTyped.isNotEmpty ||
        (!_allTyped && (_resetWaiting || _setWaiting))) {
      _ask();
    }
  }

  /// Sets the platform's buffer to [value], now or once nothing more can be typed on its own.
  void _setPlatformState(TextEditingValue value) {
    final connection = _connection;
    if (connection == null || !connection.attached) return;
    if (_quiet && !_resetWaiting) {
      connection.setEditingState(value);
      return;
    }
    _setWaiting = true;
    _setWhenQuiet();
    if (!_allTyped) _ask();
  }

  /// Sends what waits for the platform's buffer, once nothing more can be typed on it.
  void _setWhenQuiet() {
    if (!(_resetWaiting || _setWaiting) || !_quiet) return;
    final connection = _connection;
    final reset = _resetWaiting;
    _resetWaiting = false;
    _setWaiting = false;
    if (reset) {
      // What was typed after the seal stays, so an input method still reads the word it is in.
      final text = _currentEditingState.text;
      final live = _sealed < text.length ? text.substring(_sealed) : '';
      _sealed = 0;
      final init = _initEditingState.text;
      _currentEditingState = TextEditingValue(
        text: '$init$live',
        selection: TextSelection.collapsed(offset: init.length + live.length),
      );
      _semanticEditingState.value = _currentEditingState;
      _terminalText = _currentEditingState.text;
    }
    if (connection != null && connection.attached) {
      connection.setEditingState(_currentEditingState);
    }
  }

  void setEditableRect(Rect rect, Rect caretRect) {
    if (!hasInputConnection) {
      return;
    }

    _connection?.setEditableSizeAndTransform(
      rect.size,
      Matrix4.translationValues(0, 0, 0),
    );

    _connection?.setCaretRect(caretRect);
  }

  void _onFocusChange() {
    _openOrCloseInputConnectionIfNeeded();
  }

  KeyEventResult _onKeyEvent(FocusNode focusNode, KeyEvent event) {
    // A delete the platform asked for before this key goes to it before the app answers the key,
    // so the key is typed on the buffer that delete left.
    if (_deleteSelectorTimer case final timer?) {
      timer.cancel();
      _flushPendingDeleteSelectors();
    }
    if (_currentEditingState.composing.isCollapsed) {
      return widget.onKeyEvent(focusNode, event);
    }

    return KeyEventResult.skipRemainingHandlers;
  }

  void _openOrCloseInputConnectionIfNeeded() {
    if (widget.focusNode.hasFocus && widget.focusNode.consumeKeyboardToken()) {
      _openInputConnection();
    } else if (!widget.focusNode.hasFocus) {
      _closeInputConnectionIfNeeded();
    }
  }

  bool get _shouldCreateInputConnection => kIsWeb || !widget.readOnly;

  /// Whether the platform's on-screen keyboard is the input method itself,
  /// rather than a layer a hardware keyboard composes through. See the IME
  /// note in [_openInputConnection].
  static bool get _composesThroughSoftwareKeyboard =>
      defaultTargetPlatform == TargetPlatform.iOS ||
      defaultTargetPlatform == TargetPlatform.android;

  void _openInputConnection() {
    if (!_shouldCreateInputConnection) {
      return;
    }

    if (hasInputConnection) {
      _connection!.show();
    } else {
      final config = TextInputConfiguration(
        viewId: View.of(context).viewId,
        inputType: widget.inputType,
        inputAction: widget.inputAction,
        keyboardAppearance: widget.keyboardAppearance,
        // ⚠️ On a phone the software keyboard IS the input method, and these two
        // switches are what turn its pre-edit buffer off: iOS maps
        // `autocorrect: false` onto `UITextAutocorrectionTypeNo`, Android maps
        // `enableSuggestions: false` onto `TYPE_TEXT_FLAG_NO_SUGGESTIONS`. With
        // either one set the keyboard has nowhere to compose, so Vietnamese
        // Telex converted nothing and `hoom` reached the pty as four raw
        // letters instead of `hôm`; a CJK candidate window dies the same way.
        // A desktop IME composes through marked text, which neither flag
        // touches, so those platforms keep the strict config — a terminal has
        // no business autocorrecting a command. ⚠️ Flutter's macOS input plugin
        // reads none of these flags, so on macOS they protect nothing; see
        // [insertTyped] for the one substitution that is kept away instead.
        //
        // iOS has no finer knob: that one `autocorrect` gates its autocorrection
        // AND its Telex conversion. Android's composing hangs off
        // `enableSuggestions` alone, so its autocorrect flag
        // (`TYPE_TEXT_FLAG_AUTO_CORRECT`) stays off there and Gboard rewrites
        // nothing that was typed.
        autocorrect: defaultTargetPlatform == TargetPlatform.iOS,
        enableSuggestions: _composesThroughSoftwareKeyboard,
        // Straight quotes and hyphens, always: `"` and `--flag` are syntax at a
        // prompt, not typography. Both default to ENABLED, and turning
        // autocorrect on above is what would finally let iOS act on them.
        smartDashesType: SmartDashesType.disabled,
        smartQuotesType: SmartQuotesType.disabled,
        enableIMEPersonalizedLearning: false,
      );

      _connection = TextInput.attach(this, config);

      _connection!.show();

      // setEditableRect(Rect.zero, Rect.zero);

      // A new client: Flutter drops whatever the platform still sends for the old one. Both sides
      // start on the same empty buffer: what changed this side while no connection was open (a
      // space typed as the pane took no keys) never reached the platform, and its next value
      // read against it deleted a letter nobody deleted.
      _typed = _handedOn;
      _asking = false;
      _resetWaiting = false;
      _setWaiting = false;
      _sealed = 0;
      _cancelPendingDeletes();
      _currentEditingState = _initEditingState.copyWith();
      _semanticEditingState.value = _currentEditingState;
      _terminalText = _currentEditingState.text;
      _connection!.setEditingState(_initEditingState);
      // The old client's answer is dropped: whoever waited on it ends here.
      _answered();
    }
  }

  void _closeInputConnectionIfNeeded() {
    if (_connection != null && _connection!.attached) {
      _connection!.close();
      _connection = null;
    }
    // Nothing more comes from the closed input: whoever waits for its keys to be typed ends.
    _asking = false;
    _typed = _handedOn;
    _answered();

    // An IME can still have a pre-edit string while focus moves to another
    // terminal. That text belongs to the old native input connection and must
    // never remain painted (or be committed) in the newly focused terminal.
    resetEditingState();
  }

  TextEditingValue get _initEditingState => widget.deleteDetection
      ? const TextEditingValue(
          text: '  ',
          selection: TextSelection.collapsed(offset: 2),
        )
      : const TextEditingValue(
          text: '',
          selection: TextSelection.collapsed(offset: 0),
        );

  late var _currentEditingState = _initEditingState.copyWith();
  late final _semanticEditingState = ValueNotifier(_currentEditingState);

  /// Text that has already been mirrored to the PTY. This deliberately stays
  /// separate from [_currentEditingState], whose composing range can contain
  /// marked text that must not reach the terminal before the IME commits it.
  late String _terminalText = _initEditingState.text;

  int _pendingDeleteSelectors = 0;
  Timer? _deleteSelectorTimer;

  @override
  TextEditingValue? get currentTextEditingValue {
    return _currentEditingState;
  }

  @override
  AutofillScope? get currentAutofillScope {
    return null;
  }

  /// The native buffer's text at the moment the terminal accepted an action.
  ///
  /// iOS answers Return by calling [performAction] and then inserting the
  /// newline into its own buffer anyway: `shouldChangeTextInRange:` returns YES
  /// for the default return key (Flutter's `FlutterTextInputPlugin.mm`). So a
  /// value the terminal has ALREADY acted on arrives right after the action —
  /// and by then [resetEditingState] has emptied the mirror, so diffing it
  /// retypes the whole line into the pty and follows it with a literal LF,
  /// which a TUI reads as Ctrl+J: a soft newline, not a submit. The line the
  /// user just sent is left sitting in the prompt underneath its own answer.
  ///
  /// Android performs the editor action without that second insert, and nothing
  /// it does send matches the shape [_consumeActionEcho] checks for.
  String? _pendingActionEcho;

  @override
  void updateEditingValue(TextEditingValue value) {
    final before = _currentEditingState;
    _updateEditingValue(value);
    if (_isKeyText(before, value)) widget.onArrived?.call();
  }

  /// Whether [value], coming on [before], is a key's text: it changes the text, with nothing
  /// marked, and does not only remove typed text ([onArrived]).
  static bool _isKeyText(TextEditingValue before, TextEditingValue value) {
    if (!value.composing.isCollapsed || value.text == before.text) return false;
    if (!before.composing.isCollapsed) return true;
    return _TextEdit.between(before.text, value.text).inserted.isNotEmpty;
  }

  void _updateEditingValue(TextEditingValue value) {
    if (_consumeActionEcho(value)) return;
    _valueKey = _isKeyText(_currentEditingState, value) && _keysOut.isNotEmpty
        ? _keysOut.removeAt(0)
        : null;
    _applyEditingValue(
      value,
      hasTextMutation: value.text != _currentEditingState.text,
    );
    _setWhenQuiet();
  }

  /// Drops the newline described by [_pendingActionEcho] and puts the native
  /// buffer back on the state the action left, so the line the terminal was
  /// already sent cannot be typed a second time.
  ///
  /// One shot: whatever arrives first after an action disarms this, so real
  /// typing that follows a submit is never swallowed.
  bool _consumeActionEcho(TextEditingValue value) {
    final submitted = _pendingActionEcho;
    _pendingActionEcho = null;
    if (submitted == null) return false;
    // The newline either lands on the buffer the action was performed on, or
    // after this side's reset has already emptied it (back to the delete pad,
    // when there is one) — whichever wins the race. A browser's <textarea>
    // does the same as iOS: Return reports the action, then types its newline.
    if (value.text != '$submitted\n' &&
        value.text != '${_initEditingState.text}\n') {
      return false;
    }
    _setPlatformState(_currentEditingState);
    return true;
  }

  void _applyEditingValue(
    TextEditingValue value, {
    required bool hasTextMutation,
  }) {
    final wasComposing = !_currentEditingState.composing.isCollapsed;
    _currentEditingState = value;
    _semanticEditingState.value = value;
    final isComposing = !_currentEditingState.composing.isCollapsed;

    if (hasTextMutation || wasComposing || isComposing) {
      // A text delta is authoritative. Any delete selector queued during the
      // same native input transaction is part of that replacement/composition
      // and must not be forwarded to the PTY a second time.
      _cancelPendingDeletes();
    }

    if (isComposing) {
      final text = _currentEditingState.text;
      final composingText = _currentEditingState.composing.textInside(text);

      // macOS can keep the whole editable buffer marked even after that exact
      // value has already been mirrored to the PTY. Painting it again leaves
      // a stale IME overlay (previously visible as an underline) until the
      // terminal is rebuilt. Only preview text that is genuinely ahead of the
      // terminal state; CJK/Japanese pre-edit text still takes this path.
      if (text == _terminalText) {
        widget.onComposing(null, 0);
        return;
      }

      widget.onComposing(
        composingText,
        _composingBacktrackCells(_currentEditingState.composing.start),
      );
      return;
    }

    widget.onComposing(null, 0);

    if (hasTextMutation || wasComposing || value.text != _terminalText) {
      _syncTerminalText(value.text);
    }
    _restoreDeletePadding();
  }

  /// Under [CustomTextEdit.deleteDetection] the buffer keeps a pad in front of
  /// what was typed, so a Backspace always has something to delete and is
  /// seen. Once deletes eat into the pad it goes back: a phone's keyboard sends
  /// no Backspace key, so a Backspace on an empty buffer changes nothing and
  /// never reaches the terminal (a pasted `[Image #1]` could not be removed).
  void _restoreDeletePadding() {
    if (!widget.deleteDetection) return;
    if (_currentEditingState.text.startsWith(_initEditingState.text)) return;
    setEditingState(_initEditingState.copyWith());
  }

  void _syncTerminalText(String value) {
    if (_sealed > 0) return _syncAfterSeal(value);
    final edit = _TextEdit.between(_terminalText, value);
    if (edit.removed.isNotEmpty) {
      widget.onDelete(edit.removed.runes.length);
    }
    if (edit.inserted.isNotEmpty) {
      widget.onInsert(edit.inserted);
    }
    _terminalText = value;
  }

  /// What the terminal is sent of [value] while the line before [_sealed] is sealed: changes
  /// after it go as typed; a change to the sealed line goes nowhere, but the key that made it was
  /// typed after Return, so its own character goes (Telex `viet`, Return, `j` gives `j`).
  void _syncAfterSeal(String value) {
    final key = _valueKey;
    final sealed = _terminalText.substring(0, _sealed);
    if (value.startsWith(sealed)) {
      final edit = _TextEdit.between(
        _terminalText.substring(_sealed),
        value.substring(_sealed),
      );
      if (edit.removed.isNotEmpty) widget.onDelete(edit.removed.runes.length);
      if (edit.inserted.isNotEmpty) widget.onInsert(edit.inserted);
    } else {
      final edit = _TextEdit.between(_terminalText, value);
      // A part of the sent line deleted around the caret: the input method commits next, in the
      // same key, and that value gives the key's letter.
      if (edit.inserted.isEmpty) return;
      if (key != null && key.isNotEmpty) widget.onInsert(key);
      _sealed = value.length;
    }
    _terminalText = value;
  }

  int _composingBacktrackCells(int composingStart) {
    if (composingStart < 0 || composingStart >= _terminalText.length) return 0;

    var width = 0;
    for (final rune in _terminalText.substring(composingStart).runes) {
      final runeWidth = unicodeV11.wcwidth(rune);
      if (runeWidth > 0) width += runeWidth;
    }
    return width;
  }

  @override
  void performAction(TextInputAction action) {
    // Captured before the handler runs: it is what the pty has been sent, and
    // what iOS is about to append its newline to. See [_pendingActionEcho].
    _pendingActionEcho = _currentEditingState.text;
    widget.onAction(action);
  }

  @override
  void performSelector(String selectorName) {
    if (!selectorName.startsWith('deleteBackward')) return;

    // A marked string belongs entirely to the IME. It will send a fresh
    // editing value after changing the pre-edit text, so nothing reaches the
    // terminal yet.
    if (!_currentEditingState.composing.isCollapsed) return;

    _pendingDeleteSelectors++;
    _deleteSelectorTimer ??= Timer(
      Duration.zero,
      _flushPendingDeleteSelectors,
    );
  }

  void _flushPendingDeleteSelectors() {
    _deleteSelectorTimer = null;
    final count = _pendingDeleteSelectors;
    _pendingDeleteSelectors = 0;

    if (count > 0 && _currentEditingState.composing.isCollapsed) {
      for (var index = 0; index < count; index++) {
        _applyNativeBackspace();
      }
    }
    for (var index = 0; index < count; index++) {
      // A native delete is its key's input: it owes no value any more.
      if (_keysOut.isNotEmpty) _keysOut.removeAt(0);
      widget.onArrived?.call();
    }
  }

  void _applyNativeBackspace() {
    final value = _currentEditingState;
    final selection = value.selection.isValid
        ? value.selection
        : TextSelection.collapsed(offset: value.text.length);
    final end = selection.end;
    final start = selection.isCollapsed
        ? _previousCodePointBoundary(value.text, end)
        : selection.start;

    if (start < end) {
      final next = value.copyWith(
        text: value.text.replaceRange(start, end, ''),
        selection: TextSelection.collapsed(offset: start),
        composing: TextRange.empty,
      );
      _currentEditingState = next;
      _semanticEditingState.value = next;
      _syncTerminalText(next.text);
      _setPlatformState(next);
      return;
    }

    // The native buffer can be empty at a shell prompt, but Backspace still
    // has meaning to the remote terminal.
    widget.onDelete(1);
  }

  void _cancelPendingDeletes() {
    // Not an arrival: it runs in the middle of an edit, and an input method's own deletes are
    // cancelled here too. The value that cancels them is the arrival.
    _pendingDeleteSelectors = 0;
    _deleteSelectorTimer?.cancel();
    _deleteSelectorTimer = null;
  }

  int _previousCodePointBoundary(String text, int offset) {
    if (offset <= 0) return 0;
    final previous = text.codeUnitAt(offset - 1);
    if (previous >= 0xdc00 &&
        previous <= 0xdfff &&
        offset >= 2 &&
        text.codeUnitAt(offset - 2) >= 0xd800 &&
        text.codeUnitAt(offset - 2) <= 0xdbff) {
      return offset - 2;
    }
    return offset - 1;
  }

  @override
  void updateFloatingCursor(RawFloatingCursorPoint point) {
    // print('updateFloatingCursor $point');
  }

  @override
  void didChangeInputControl(
    TextInputControl? oldControl,
    TextInputControl? newControl,
  ) {}

  @override
  void insertContent(KeyboardInsertedContent content) {}

  @override
  bool onFocusReceived() => false;

  @override
  void showAutocorrectionPromptRect(int start, int end) {
    // print('showAutocorrectionPromptRect');
  }

  @override
  void connectionClosed() {
    // print('connectionClosed');
  }

  @override
  void performPrivateCommand(String action, Map<String, dynamic> data) {
    // print('performPrivateCommand $action');
  }

  @override
  void insertTextPlaceholder(Size size) {
    // print('insertTextPlaceholder');
  }

  @override
  void removeTextPlaceholder() {
    // print('removeTextPlaceholder');
  }

  @override
  void showToolbar() {
    // print('showToolbar');
  }
}

class _TextEdit {
  const _TextEdit({required this.removed, required this.inserted});

  factory _TextEdit.between(String before, String after) {
    var prefix = 0;
    final sharedLength =
        before.length < after.length ? before.length : after.length;
    while (prefix < sharedLength &&
        before.codeUnitAt(prefix) == after.codeUnitAt(prefix)) {
      prefix++;
    }

    return _TextEdit(
      // A PTY terminal edits at the current cursor; it cannot preserve a
      // common suffix while replacing an earlier character. Rewind the whole
      // suffix from the first difference, then replay the desired suffix.
      removed: before.substring(prefix),
      inserted: after.substring(prefix),
    );
  }

  final String removed;
  final String inserted;

  /// How much it changes: what it takes away and what it puts in.
  int get size => removed.length + inserted.length;
}
