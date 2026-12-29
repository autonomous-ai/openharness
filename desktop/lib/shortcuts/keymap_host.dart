import 'package:flutter/foundation.dart' show defaultTargetPlatform;
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';

import 'app_keymap.dart';
import 'keymap.dart';
import 'keymap_commands.dart';
import 'keymap_dispatch.dart';
import 'keymap_keyboard.dart';
import 'text_editing_keys.dart';

const composerOwnedStrokes = [
  KeyStroke('w', control: true),
  KeyStroke('u', control: true),
];

/// Runs before a focused terminal/editor. Unmatched events are returned intact
/// to that original owner; there is no disk access or deferred key replay.
class KeymapHost extends StatefulWidget {
  const KeymapHost({
    super.key,
    required this.keymap,
    required this.actions,
    required this.enabled,
    required this.child,
    this.canExecute,
    this.onPending,
  });
  final AppKeymap keymap;
  final Map<String, VoidCallback> actions;
  final bool Function() enabled;
  final bool Function(String)? canExecute;
  final ValueChanged<String>? onPending;
  final Widget child;

  /// Runs [stroke], which a web page holding the computer's keyboard handed
  /// over (#6414), through the dispatch of the host above the focused node, as
  /// a key down there: a sequence it starts goes on with the next key events.
  /// The native side eats the key's release, so none is waited for. A
  /// [repeat] runs only a repeatable command, as a held key's does.
  /// [afterSequence] runs once no sequence is pending: at once, or when one it
  /// started is over, by its last key, Esc, another key or a focus move. A
  /// repeat never calls it.
  static void feed(
    KeyStroke stroke, {
    bool repeat = false,
    required VoidCallback afterSequence,
  }) {
    final focus = FocusManager.instance.primaryFocus;
    final host = focus?.context?.findAncestorStateOfType<_KeymapHostState>();
    if (host == null) {
      if (!repeat) afterSequence();
      return;
    }
    host._feed(stroke, focus!, repeat, afterSequence);
  }

  /// Ends the sequence pending in the host above [context]: the keyboard went
  /// into a page by a press.
  static void cancelSequence(BuildContext context) {
    final host = context.findAncestorStateOfType<_KeymapHostState>();
    if (host == null) return;
    host._dispatch.cancel();
    host._notifyPending();
  }

  @override
  State<KeymapHost> createState() => _KeymapHostState();
}

class _KeymapHostState extends State<KeymapHost> with WidgetsBindingObserver {
  late final _dispatch = KeymapDispatch(widget.keymap.current);
  FocusNode? _owner;
  String _pending = '';
  VoidCallback? _afterSequence;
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
    LogicalKeyboardKey.fn,
  };

  @override
  void initState() {
    super.initState();
    FocusManager.instance.addEarlyKeyEventHandler(_handle);
    FocusManager.instance.addListener(_focusChanged);
    widget.keymap.addListener(_keymapChanged);
    WidgetsBinding.instance.addObserver(this);
  }

  void _keymapChanged() {
    _dispatch.update(widget.keymap.current);
    _notifyPending();
  }

  void _focusChanged() {
    final next = FocusManager.instance.primaryFocus;
    if (identical(next, _owner)) return;
    _owner = next;
    _dispatch.cancel();
    _notifyPending();
  }

  void _notifyPending() {
    if (!_dispatch.hasPending && _afterSequence != null) {
      final after = _afterSequence!;
      _afterSequence = null;
      after();
    }
    final next = _dispatch.pending.map(describeKeyStroke).join(' ');
    if (next == _pending) return;
    _pending = next;
    widget.onPending?.call(next);
  }

  @override
  void didUpdateWidget(KeymapHost oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.keymap != widget.keymap) {
      oldWidget.keymap.removeListener(_keymapChanged);
      widget.keymap.addListener(_keymapChanged);
      _keymapChanged();
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed) {
      _dispatch.suspend();
      _notifyPending();
    }
  }

  KeyEventResult _handle(KeyEvent event) {
    if (event is KeyUpEvent) {
      return _dispatch.release(event.physicalKey)
          ? KeyEventResult.handled
          : KeyEventResult.ignored;
    }
    final focus = FocusManager.instance.primaryFocus;
    final context = focus?.context;
    // A self-contained surface (such as shortcut practice) owns its dispatch.
    // Flutter calls every early handler even after one handles the event.
    final owner = context?.findAncestorStateOfType<_KeymapHostState>();
    if (owner != null && !identical(owner, this)) {
      _dispatch.cancel();
      _notifyPending();
      return KeyEventResult.ignored;
    }
    if (context == null ||
        KeymapTheme.of(context, listen: false) != widget.keymap) {
      _dispatch.cancel();
      _notifyPending();
      return KeyEventResult.ignored;
    }
    final region = KeymapRegion.of(context);
    if (region?.keeps case final keeps?
        when keeps.contains(keyStrokeForEvent(event))) {
      _dispatch.cancel();
      _notifyPending();
      return KeyEventResult.ignored;
    }
    final localActions = region?.actions;
    if (localActions == null && !widget.enabled()) {
      _dispatch.cancel();
      _notifyPending();
      return KeyEventResult.ignored;
    }
    final editable = context.findAncestorStateOfType<EditableTextState>();
    final value = editable?.widget.controller.value;
    final composing =
        region?.composing?.call() == true ||
        (value != null &&
            value.composing.isValid &&
            !value.composing.isCollapsed);
    // A caret in a text field owns the standard editing keys: ⌘← is the line
    // start there, not "focus the pane to the left". Not so for text that only
    // reads (selectable text is a read-only field: no caret to move), for text
    // being composed (the IME owns the keys; Ctrl+K would cut into it), for the
    // menus built on a field (the picker, the project menu, which keep their
    // own keys), nor mid-chord (a chord already under way finishes first).
    final contextKind = region?.contextKind ?? KeymapContext.workspace;
    if (editable != null &&
        value != null &&
        !editable.widget.readOnly &&
        !composing &&
        !_dispatch.hasPending &&
        contextKind != KeymapContext.picker &&
        contextKind != KeymapContext.project) {
      final typed = keyStrokeForEvent(event);
      final platform = defaultTargetPlatform;
      if (textFieldKillsLine(typed, platform: platform)) {
        Actions.maybeInvoke(context, killLineIntent);
        return KeyEventResult.handled;
      }
      if (textFieldKeepsStroke(
        typed,
        platform: platform,
        hasText: value.text.isNotEmpty,
      )) {
        return KeyEventResult.ignored;
      }
    }
    final stroke = keyStrokeForEvent(event);
    final aliasesBlocked =
        region?.contextKind == KeymapContext.terminal &&
        (identical(region?.terminalFocusNode, focus) ||
            (KeymapComposer.contains(context) &&
                composerOwnedStrokes.contains(stroke)));
    final result = _dispatch.dispatch(
      stroke: stroke,
      physicalKey: event.physicalKey,
      phase: event is KeyUpEvent
          ? KeymapKeyPhase.up
          : event is KeyRepeatEvent
          ? KeymapKeyPhase.repeat
          : KeymapKeyPhase.down,
      context: region?.contextKind ?? KeymapContext.workspace,
      owner: focus!,
      composing: composing,
      aliasesBlocked: aliasesBlocked,
      modifier: _modifiers.contains(event.logicalKey),
      canExecute: _canExecute(localActions),
      canRepeat: (id) => harnessCommandById[id]?.repeatable == true,
    );
    _notifyPending();
    _run(result.command, localActions);
    return result.handled ? KeyEventResult.handled : KeyEventResult.ignored;
  }

  bool Function(String) _canExecute(Map<String, VoidCallback>? localActions) =>
      (id) =>
          (localActions?.containsKey(id) == true ||
              widget.actions.containsKey(id)) &&
          (localActions?.containsKey(id) == true ||
              (widget.enabled() && widget.canExecute?.call(id) != false));

  void _run(String? command, Map<String, VoidCallback>? localActions) {
    if (command == null) return;
    (localActions?[command] ?? widget.actions[command])?.call();
  }

  void _feed(
    KeyStroke stroke,
    FocusNode focus,
    bool repeat,
    VoidCallback afterSequence,
  ) {
    if (!repeat) _afterSequence = afterSequence;
    final context = focus.context!;
    final region = KeymapRegion.of(context);
    final localActions = region?.actions;
    if (KeymapTheme.of(context, listen: false) != widget.keymap ||
        (localActions == null && !widget.enabled())) {
      _notifyPending();
      return;
    }
    // A stroke of its own: the native side ate its release, so nothing here
    // waits to consume one.
    final key = Object();
    final result = _dispatch.dispatch(
      stroke: stroke,
      physicalKey: key,
      phase: repeat ? KeymapKeyPhase.repeat : KeymapKeyPhase.down,
      context: region?.contextKind ?? KeymapContext.workspace,
      owner: focus,
      canExecute: _canExecute(localActions),
      canRepeat: (id) => harnessCommandById[id]?.repeatable == true,
    );
    _dispatch.release(key);
    _notifyPending();
    _run(result.command, localActions);
  }

  @override
  void dispose() {
    FocusManager.instance.removeEarlyKeyEventHandler(_handle);
    FocusManager.instance.removeListener(_focusChanged);
    widget.keymap.removeListener(_keymapChanged);
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
