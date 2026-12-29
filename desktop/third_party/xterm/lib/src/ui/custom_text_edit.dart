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
    this.onOwed,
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

  /// Called once the platform's input for a key it was left ([onKeyEvent] not handling it) has
  /// been applied: an editing value, or a native delete.
  final VoidCallback? onArrived;

  /// Called when another pane's kept input hands this one a letter still on its way: its input
  /// counts as this pane's ([onArrived] once it comes) (#6298).
  final VoidCallback? onOwed;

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

  /// The pane that kept the input when the keyboard moved away with a word marked, until the word
  /// ends. The platform has one input method and it goes on with the word whatever pane the app
  /// has: a new input took the rest of the word as the new pane's typing, a hidden one committed it
  /// half typed ("Vieẹt") (#6298).
  static CustomTextEditState? _keeping;

  /// Where the word kept starts, and the pane that took the keyboard. Any action on the
  /// platform's Return while kept is this pane's own ([_leftReturn]).
  int _keptFrom = 0;
  CustomTextEditState? _keptFor;

  static final _modifiers = {
    LogicalKeyboardKey.shiftLeft,
    LogicalKeyboardKey.shiftRight,
    LogicalKeyboardKey.controlLeft,
    LogicalKeyboardKey.controlRight,
    LogicalKeyboardKey.altLeft,
    LogicalKeyboardKey.altRight,
    LogicalKeyboardKey.metaLeft,
    LogicalKeyboardKey.metaRight,
    LogicalKeyboardKey.capsLock,
  };

  /// The text as the input method's last bare commit left it: the mark ended and nothing else
  /// changed. An input method does that when the move's modifier reaches it, so a word it marks
  /// right after was typed for the next pane. [_heardSince] are the keys heard after it.
  String? _bareCommit;
  final _heardSince = <LogicalKeyboardKey>{};

  /// The press times of the letters this pane left to the platform that have not come back. At a
  /// click the platform may type them after the app moved the keyboard, for an input 1.5.1 had
  /// closed: they were lost. The pane keeps its input until they come ([_keepOwedLetters]).
  final _owed = <Duration>[];

  /// Whose each letter on its way to the kept input is, in typing order ([_keepOwedLetters]),
  /// and that of the last one: this pane's, the next one's, or nobody's.
  final _owners = <_Owner>[];
  _Owner _lastOwner = _Owner.kept;

  /// The values typed for the kept input, held until the keep ends ([_endKeep]), and how many
  /// letters were on their way at its start. A key whose value never came (a dead key, one an
  /// input method ate) stays counted; at the end everything has come, so the values are the last
  /// letters' and the first ones counted are stale.
  final _early = <TextEditingValue>[];
  int _keptAtStart = 0;

  /// Whether the input is kept for a marked word ([_keepMarkedWord]) rather than letters.
  bool _keptWord = false;

  /// The questions asked of the platform while letters are kept, and the end if it never answers.
  int _asked = 0;
  Timer? _keptUntil;

  /// The press on a pane without the keyboard, and its time: the click that moves it there.
  static CustomTextEditState? _pressedFor;
  static Duration _pressedAt = Duration.zero;

  static const _maxKeptLetters = 8;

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
    _closeInputConnectionIfNeeded();
    _returnsLeft.removeWhere((pane) => identical(pane, this));
    _semanticEditingState.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Listener(
      onPointerDown: (event) {
        if (widget.focusNode.hasFocus) return;
        _pressedFor = this;
        _pressedAt = event.timeStamp;
        // The press moves the keyboard as it is handled, or not at all.
        scheduleMicrotask(() {
          if (identical(_pressedFor, this)) _pressedFor = null;
        });
      },
      child: _focus(context),
    );
  }

  Widget _focus(BuildContext context) {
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
    _setPlatformState(next);
    _syncTerminalText(next.text);
  }

  /// Clears the native input buffer after the terminal accepts a command.
  /// It intentionally stays intact between ordinary key presses: Vietnamese
  /// Telex needs the preceding `u` available to convert it into `ư`.
  void resetEditingState() {
    _cancelPendingDeletes();
    _currentEditingState = _initEditingState.copyWith();
    _semanticEditingState.value = _currentEditingState;
    _terminalText = _currentEditingState.text;
    widget.onComposing(null, 0);
    _setPlatformState(_currentEditingState);
  }

  /// Texts the platform's buffer may still hold, oldest first, while a value the app set is on
  /// its way to it; the last is the newest the app set. Each carries the number of the app's set
  /// that gave it (typing keeps the number of the buffer it was typed on). Empty when nothing is
  /// on its way.
  ///
  /// The app sets the buffer after Return, for its own space on macOS, for a delete it answered,
  /// for another agent's line. The platform takes that value as a message, and a key it takes
  /// first comes on the buffer it had: under load the line just sent arrived again, then went
  /// with the next key, that letter with it ([_typedOn]).
  final _platformTexts = <({String text, int set})>[];

  /// Bounds [_platformTexts]: a platform that never answers cannot grow it.
  static const _maxPlatformTexts = 8;

  /// Asked of the platform after a set, it answers no platform: the answer, a refusal, still
  /// comes after everything the platform sent before it took that set ([_heardAfter]).
  static const _heardMethod = 'TextInput.harnessHeard';

  /// The app's sets so far, numbering [_platformTexts].
  int _sets = 0;

  /// The platform's buffer as last reported, when nothing the app set is on its way.
  late String _platformText = _initEditingState.text;

  /// Sets the platform's buffer to [value], remembering what it held until it has taken it.
  void _setPlatformState(TextEditingValue value) {
    final connection = _connection;
    if (connection == null || !connection.attached) return;
    final before =
        _platformTexts.isEmpty ? _platformText : _platformTexts.last.text;
    connection.setEditingState(value);
    if (value.text == before) return;
    if (_platformTexts.isEmpty) _platformTexts.add((text: before, set: _sets));
    final set = ++_sets;
    _platformTexts.add((text: value.text, set: set));
    if (_platformTexts.length > _maxPlatformTexts) _platformTexts.removeAt(0);
    _heardAfter(connection, set);
  }

  /// Once the platform answers a question asked after [set], it has taken that set: messages to
  /// it arrive in order, and its answer after everything it sent first. From then on it types on
  /// that buffer or a later one.
  void _heardAfter(TextInputConnection connection, int set) {
    void heard() {
      if (!identical(connection, _connection)) return;
      _platformTexts.removeWhere((buffer) => buffer.set < set);
      if (_platformTexts.length < 2) _platformTexts.clear();
    }

    SystemChannels.textInput
        .invokeMethod<void>(_heardMethod)
        .then((_) => heard(), onError: (Object _) => heard());
  }

  /// The buffer the platform typed [value] on, when that is an older one than the app set last
  /// and the platform may not have taken the newer one yet: the one it changes least, the newest
  /// on a tie. Null when it is the newest one, and then nothing older is on its way any more.
  ///
  /// A platform reports a change, so a buffer [value] equals is not the one it typed on.
  String? _typedOn(TextEditingValue value) {
    final text = value.text;
    _platformText = text;
    if (_platformTexts.isEmpty) return null;
    final newest = _platformTexts.length - 1;
    var best = newest;
    var bestCost = _TextEdit.between(_platformTexts[newest].text, text).size;
    for (var index = newest - 1; index >= 0; index--) {
      final base = _platformTexts[index].text;
      if (base == text) continue;
      final cost = _TextEdit.between(base, text).size;
      if (cost < bestCost) {
        best = index;
        bestCost = cost;
      }
    }
    if (best == newest) {
      _platformTexts.clear();
      return null;
    }
    final base = _platformTexts[best];
    // The platform holds [value] now, and still takes what the app set after [base]. Marked text
    // reaches the terminal only once committed, so until then [base] stands for it.
    final held = value.composing.isCollapsed ? text : base.text;
    _platformTexts.replaceRange(0, best + 1, [(text: held, set: base.set)]);
    return base.text;
  }

  /// A value the platform typed on [base], a buffer the app has since set over. What it changed
  /// there is new typing and goes to the terminal; the platform takes the app's buffer next, so
  /// the mirror stays on that one.
  ///
  /// Marked text there goes nowhere: what the input method commits of it comes on [base] too,
  /// or on the app's buffer once the platform has taken it.
  void _applyTypedOn(String base, TextEditingValue value) {
    _cancelPendingDeletes();
    if (!value.composing.isCollapsed) return;
    final edit = _TextEdit.between(base, value.text);
    if (edit.removed.isNotEmpty) widget.onDelete(edit.removed.runes.length);
    if (edit.inserted.isNotEmpty) widget.onInsert(edit.inserted);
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
    if (event is KeyDownEvent) _heardSince.add(event.logicalKey);
    final result = _currentEditingState.composing.isCollapsed
        ? widget.onKeyEvent(focusNode, event)
        : KeyEventResult.skipRemainingHandlers;
    // Each press counts, a held key's repeats too: the platform acts on every one left to it.
    if (_actionsFollowTheirKey &&
        event is! KeyUpEvent &&
        (event.logicalKey == LogicalKeyboardKey.enter ||
            event.logicalKey == LogicalKeyboardKey.numpadEnter)) {
      if (result == KeyEventResult.handled) {
        // One the app answered comes after every action this pane left before it.
        _returnsLeft.removeWhere((pane) => identical(pane, this));
      } else {
        // Full, the oldest goes: likely one an input method took to confirm a word.
        if (_returnsLeft.length >= _maxKeptLetters) _returnsLeft.removeAt(0);
        _returnsLeft.add(this);
      }
    }
    return result;
  }

  /// The panes that left the platform a Return to act on, in order. Linux's engine acts on Return
  /// only for a key the app heard first, so an action on a Return this pane never heard while
  /// another pane's is on its way is that one's, and acts nowhere (#6298). An action with no
  /// Return on its way had no key (an assistive tool's): it acts, as it always has.
  static final _returnsLeft = <CustomTextEditState>[];
  bool get _leftReturn => _returnsLeft.any((pane) => identical(pane, this));

  /// The furthest a letter on its way and the click after it can be apart.
  static const _oneClock = Duration(seconds: 5);

  /// Linux hands the app a key as it is pressed and its input method types it later, for the
  /// input the app has then. macOS answers a key before the app's next event, so its Return acts
  /// on the input that heard it.
  static bool get _actionsFollowTheirKey => _onLinux;

  /// Where the keyboard's move to another pane keeps typing whole (#6298): on Linux a word marked
  /// at the move, on macOS letters on their way at a click. Windows types it whole as it is: its
  /// engine hands the app a key only once the one before is typed, and stamps a key and a click
  /// as it handles them, so no time there says more than the order heard.
  static bool get _onLinux =>
      !kIsWeb && defaultTargetPlatform == TargetPlatform.linux;
  static bool get _onMacOS =>
      !kIsWeb && defaultTargetPlatform == TargetPlatform.macOS;

  void _openOrCloseInputConnectionIfNeeded() {
    if (widget.focusNode.hasFocus && widget.focusNode.consumeKeyboardToken()) {
      _openInputConnection();
    } else if (!widget.focusNode.hasFocus) {
      if (!_keepMarkedWord() && !_keepOwedLetters()) {
        _closeInputConnectionIfNeeded();
      }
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
    // Another pane keeps the input for a word marked: this one takes it once the word ends. Back
    // on that pane, or with the input taken by another field, nothing is kept any more.
    final keeping = _keeping;
    if (keeping != null &&
        keeping.hasInputConnection &&
        !identical(keeping, this)) {
      keeping._handOver(this);
      return;
    }
    _keeping = null;
    if (identical(keeping, this)) _takeBack();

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
      _platformTexts.clear();
      _platformText = _initEditingState.text;
      _cancelPendingDeletes();
      _currentEditingState = _initEditingState.copyWith();
      _semanticEditingState.value = _currentEditingState;
      _terminalText = _currentEditingState.text;
      _connection!.setEditingState(_initEditingState);
    }
  }

  void _closeInputConnectionIfNeeded() {
    // A pane that kept the input hands it on as it closes, the word ended or not.
    final to = identical(_keeping, this) ? _keptFor : null;
    if (identical(_keeping, this)) _keeping = null;
    _keptFor = null;
    _keptUntil?.cancel();
    _owners.clear();
    _owed.clear();
    if (_connection != null && _connection!.attached) {
      _connection!.close();
      _connection = null;
    }
    _platformTexts.clear();

    // An IME can still have a pre-edit string while focus moves to another
    // terminal. That text belongs to the old native input connection and must
    // never remain painted (or be committed) in the newly focused terminal.
    resetEditingState();
    if (to != null && to.mounted && to.widget.focusNode.hasFocus) {
      to._openInputConnection();
    }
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
    if (identical(_keeping, this)) return _passOn(value);
    _noteBareCommit(value);
    _updateEditingValue(value);
    _arrived();
  }

  void _noteBareCommit(TextEditingValue value) {
    final before = _currentEditingState;
    if (!before.composing.isCollapsed &&
        value.composing.isCollapsed &&
        value.text == before.text) {
      _bareCommit = value.text;
      _heardSince.clear();
    }
  }

  /// Keeps the input with a word marked as the keyboard moves away, when the word is the next
  /// pane's: it began right after a bare commit, a key other than a modifier is held (the move's,
  /// so never at a click) and every key heard since is still held. Any other word ends here,
  /// hidden while this pane still has the input, so what the input method commits of it comes
  /// for this pane's input once gone and goes nowhere; the keys after the move start afresh.
  bool _keepMarkedWord() {
    final composing = _currentEditingState.composing;
    if (!_onLinux || composing.isCollapsed || !hasInputConnection) {
      return false;
    }
    final commit = _bareCommit;
    final held = HardwareKeyboard.instance.logicalKeysPressed;
    final forNext = commit != null &&
        commit.length == composing.start &&
        _currentEditingState.text.startsWith(commit) &&
        held.any((key) => !_modifiers.contains(key)) &&
        _heardSince.every(held.contains);
    if (!forNext) {
      SystemChannels.textInput.invokeMethod<void>('TextInput.hide');
      return false;
    }
    _keptFrom = composing.start;
    _keptFor = null;
    _keptWord = true;
    _keeping = this;
    widget.onComposing(null, 0);
    return true;
  }

  /// Keeps the input while letters this pane left to the platform are on their way. Each comes
  /// to the pane it was pressed for: pressed before the click that moved the keyboard, this
  /// one; after it, the next one, though the app heard it first; where the times can't tell,
  /// none. The input goes on once the platform answers a question asked after the last of them,
  /// as it answers only after typing what it got first, or at the next pane's first key it types.
  bool _keepOwedLetters() {
    if (_owed.isEmpty || !hasInputConnection) return false;
    _owners
      ..clear()
      ..addAll(_owed.map((_) => _Owner.kept));
    _lastOwner = _Owner.kept;
    _keptAtStart = _owners.length;
    _early.clear();
    _keptFrom = _currentEditingState.text.length;
    _keptFor = null;
    _keptWord = false;
    _keeping = this;
    _keptUntil?.cancel();
    _keptUntil = Timer(const Duration(seconds: 1), () {
      if (identical(_keeping, this)) _endKeep();
    });
    _askPlatform();
    return true;
  }

  /// The view left a key pressed [at] that time to the platform, which types it later: for this
  /// pane's input, or for the one another pane keeps for it. Returns whether an input will take it.
  bool leftToPlatform(Duration at) {
    final keeping = _keeping;
    if (keeping != null && identical(keeping._keptFor, this)) {
      // The input method types it into the word kept, which passes it on.
      if (keeping._keptWord) return true;
      // macOS hands the app a key only once the one before it is typed: the letters kept have
      // come. This one, a letter or a Backspace, is typed for this pane's own input, open before
      // the platform has the app's answer to its key.
      keeping._endKeep();
    }
    if (!hasInputConnection) return false;
    if (_onMacOS && _owed.length < _maxKeptLetters) _owed.add(at);
    return true;
  }

  /// The platform's input for the oldest key left to it has come.
  void _arrived() {
    if (_owed.isNotEmpty) _owed.removeAt(0);
    widget.onArrived?.call();
  }

  /// Everything the platform typed for the input kept has come: each letter goes to its pane,
  /// and the input goes on.
  void _endKeep() {
    _settleEarly();
    _closeInputConnectionIfNeeded();
  }

  /// Back on this pane while it keeps its input: what the platform typed on it is this pane's,
  /// as its input's buffer holds it.
  void _takeBack() {
    _keptFor = null;
    _owners.clear();
    final early = [..._early];
    _early.clear();
    early.forEach(updateEditingValue);
  }

  /// The pane that took the keyboard waits for the input kept here.
  void _handOver(CustomTextEditState to) {
    _keptFor = to;
    if (_keptWord) return;
    final press = identical(_pressedFor, to) ? _pressedAt : null;
    if (press == null) return;
    for (var index = 0;
        index < _owed.length && index < _owners.length;
        index++) {
      final at = _owed[index];
      // macOS stamps both from one clock, the time since it started; a pair seconds apart is
      // not on it.
      final owner = at == Duration.zero ||
              press == Duration.zero ||
              at == press ||
              (at - press).abs() > _oneClock
          ? _Owner.nobody
          : at < press
              ? _Owner.kept
              : _Owner.next;
      _owners[index] = owner;
      if (owner == _Owner.next) to.widget.onOwed?.call();
    }
  }

  void _askPlatform() {
    final asked = ++_asked;
    void answered() {
      if (identical(_keeping, this) && !_keptWord && asked == _asked) {
        _endKeep();
      }
    }

    SystemChannels.textInput
        .invokeMethod<void>(_heardMethod)
        .then((_) => answered(), onError: (Object _) => answered());
  }

  /// A value for the word kept: the next pane's typing from where the word starts; once the word
  /// ends, the input is that pane's.
  void _passOn(TextEditingValue value) {
    if (!_keptWord) {
      // Letters: each to the pane it was pressed for, once the platform's answer says which
      // values are the letters'.
      if (_early.length < _maxKeptLetters) _early.add(value);
      return;
    }
    _passOnValue(value);
    if (!value.composing.isCollapsed) return;
    final to = _keptFor;
    if (to != null && to._leftReturn) {
      // The Return that finished the word: the platform acts on it right behind the commit, for
      // this input. Its answer to a question asked now comes after that action, if any.
      void end() {
        if (identical(_keeping, this)) _closeInputConnectionIfNeeded();
      }

      SystemChannels.textInput
          .invokeMethod<void>(_heardMethod)
          .then((_) => end(), onError: (Object _) => end());
      return;
    }
    _closeInputConnectionIfNeeded();
  }

  /// The next pane's typing in [value], from where its part starts.
  void _passOnValue(TextEditingValue value) {
    final to = _keptFor;
    if (to == null || !to.mounted) return;
    final text = value.text;
    final from = _keptFrom.clamp(0, text.length);
    int at(int offset) =>
        offset < 0 ? offset : (offset - from).clamp(0, text.length - from);
    final composing = value.composing;
    to._updateEditingValue(
      TextEditingValue(
        text: text.substring(from),
        selection: TextSelection(
          baseOffset: at(value.selection.baseOffset),
          extentOffset: at(value.selection.extentOffset),
        ),
        composing: composing.isValid
            ? TextRange(start: at(composing.start), end: at(composing.end))
            : TextRange.empty,
      ),
    );
    to.widget.onArrived?.call();
  }

  /// At the keep's end everything asked about has been typed: the values held are the last letters
  /// counted, and the first ones still counted are keys whose value never came.
  void _settleEarly() {
    final stale = (_keptAtStart - _early.length).clamp(0, _owners.length);
    _owners.removeRange(0, stale);
    _owed.removeRange(0, stale.clamp(0, _owed.length));
    for (final value in _early) {
      _takeLetter(value);
    }
    _early.clear();
  }

  /// A letter's value for the kept input, to the pane it was pressed for.
  void _takeLetter(TextEditingValue value) {
    final owner =
        _lastOwner = _owners.isEmpty ? _lastOwner : _owners.removeAt(0);
    if (_owed.isNotEmpty) _owed.removeAt(0);
    if (owner == _Owner.next) return _passOnValue(value);
    if (owner == _Owner.kept) {
      _updateEditingValue(value);
      widget.onArrived?.call();
    }
    _keptFrom = value.text.length;
  }

  void _updateEditingValue(TextEditingValue value) {
    final typedOn = _typedOn(value);
    if (_consumeActionEcho(value)) return;
    if (typedOn != null) return _applyTypedOn(typedOn, value);
    _applyEditingValue(
      value,
      hasTextMutation: value.text != _currentEditingState.text,
    );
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
    final edit = _TextEdit.between(_terminalText, value);
    if (edit.removed.isNotEmpty) {
      widget.onDelete(edit.removed.runes.length);
    }
    if (edit.inserted.isNotEmpty) {
      widget.onInsert(edit.inserted);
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
    // On the input kept for a word, a Return the next pane left goes there, after the word.
    if (identical(_keeping, this)) {
      final to = _keptFor;
      if (_keptWord) _closeInputConnectionIfNeeded();
      if (to != null && to.mounted && to._leftReturn) {
        return to.performAction(action);
      }
    }
    if (!_returnsLeft.remove(this) && _returnsLeft.isNotEmpty) {
      // Another pane's Return, acted on for this input after the keyboard moved.
      _returnsLeft.removeAt(0);
      return;
    }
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
      _arrived();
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
      _setPlatformState(next);
      _syncTerminalText(next.text);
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

/// Whose a letter on its way to a kept input is: the pane that kept it, the next one, or none.
enum _Owner { kept, next, nobody }
