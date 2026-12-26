import 'dart:async';

import 'package:harness/shared/theme/app_icons.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../clipboard/native_clipboard.dart';
import '../shared/theme/app_theme.dart' as grid;
import '../shortcuts/app_keymap.dart';
import '../shortcuts/app_shortcuts.dart' show ctrlWorkspacePrefix;
import '../state/sent_messages.dart' show SentBox;
import '../theme/app_theme.dart';
import '../terminal/terminal_font_store.dart';
import '../terminal/terminal_session.dart';

/// A textbox under a terminal that sends its whole contents at once.
///
/// It exists for remote machines, where typing straight into the pane charges a network round trip
/// per keystroke. Here the typing is local and free; only the finished message crosses the wire —
/// as one batch, followed by Enter.
///
/// Focusing the terminal itself is untouched: that path stays per-keystroke, which is what anyone
/// driving a full-screen TUI needs.
class TerminalComposer extends StatefulWidget {
  const TerminalComposer({
    super.key,
    required this.session,
    required this.focusNode,
    this.inputEnabled = true,
    this.initialText = '',
    this.onSubmitted,
    this.onPasteNonText,
    this.maxLines = 6,
  });

  final TerminalSession session;
  final FocusNode focusNode;
  final bool inputEnabled;
  final String initialText;
  final VoidCallback? onSubmitted;
  final Future<void> Function()? onPasteNonText;

  /// How many lines of the text show; the rest scrolls.
  final int maxLines;

  @override
  State<TerminalComposer> createState() => _TerminalComposerState();
}

class _TerminalComposerState extends State<TerminalComposer> {
  late final TextEditingController _controller = TextEditingController(
    text: widget.initialText,
  );

  /// What came back to this agent is in the field; null where the session keeps no messages.
  SentBox? _box;

  void _followAgent() {
    final TerminalSession(:sent, :machineId, :agentId) = widget.session;
    if (sent == null) return;
    (_box ??= SentBox(sent, _controller)).follow(machineId, agentId);
  }

  @override
  void initState() {
    super.initState();
    _followAgent();
    widget.session.addListener(_onSessionChanged);
    widget.focusNode.addListener(_onFocusChanged);
    terminalFontStore.addListener(_onFontChanged);
  }

  @override
  void didUpdateWidget(TerminalComposer oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!identical(oldWidget.session, widget.session)) {
      oldWidget.session.removeListener(_onSessionChanged);
      widget.session.addListener(_onSessionChanged);
      // The tile was pointed at another agent. Whatever was half-typed was meant for the previous
      // one, and silently sending it to its replacement would be worse than losing it.
      _box == null ? _controller.clear() : _followAgent();
    }
    if (!identical(oldWidget.focusNode, widget.focusNode)) {
      oldWidget.focusNode.removeListener(_onFocusChanged);
      widget.focusNode.addListener(_onFocusChanged);
    }
  }

  @override
  void dispose() {
    widget.session.removeListener(_onSessionChanged);
    widget.focusNode.removeListener(_onFocusChanged);
    terminalFontStore.removeListener(_onFontChanged);
    _box?.dispose();
    _controller.dispose();
    super.dispose();
  }

  /// Enabled-ness follows the stream's status, so a rebuild is needed when it moves.
  void _onSessionChanged() {
    if (mounted) setState(() {});
  }

  /// Keeps this box's face in step with the terminal above it — see the `style:` comment below.
  void _onFontChanged() {
    if (mounted) setState(() {});
  }

  /// The composer is the primary input on a remote terminal. Its surface stays
  /// visible at rest, then the rim and prompt glyph take the accent when the
  /// keyboard lands here so the destination of typing is unmistakable.
  void _onFocusChanged() {
    if (mounted) setState(() {});
  }

  /// Guards the settle window inside [TerminalSession.sendComposerText]: the body is already in
  /// the pane while we wait to submit it, so a second Enter arriving in that window would type
  /// the next message into the middle of the one being sent.
  bool _sending = false;

  /// The message the link took as it was sent (#6196): it stays in the field, marked Not sent, until it is edited.
  /// Never sent again by itself: a message is a whole instruction, and one sent later could land on another question.
  String? _notSent;

  Future<void> _submit() async {
    if (_sending || !widget.inputEnabled || !widget.session.acceptsInput) {
      return;
    }
    final text = _controller.text;
    if (text.isEmpty) return;
    final TerminalComposer(:session, :onSubmitted) = widget;
    // A paste into the pane is the session's to wait for.
    if (NativeClipboard.reading && !session.readingPaste) return;
    if (session.sent?.justBack(session.machineId, session.agentId) ?? false) {
      return;
    }
    _sending = true;
    try {
      if (!await session.sendComposerText(text)) {
        if (mounted) setState(() => _notSent = text);
        return;
      }
      if (mounted && _notSent != null) setState(() => _notSent = null);
      // A box that keeps its messages gave the text up as it went. The pane may have turned to another agent meanwhile,
      // whose text this is not.
      if (mounted &&
          _box == null &&
          widget.session.machineId == session.machineId &&
          widget.session.agentId == session.agentId) {
        _controller.clear();
      }
      onSubmitted?.call();
    } finally {
      _sending = false;
    }
  }

  /// Breaks the line at the caret, for ⌥⏎.
  ///
  /// Written into the controller rather than left to the field, which is what Shift+Enter does:
  /// AppKit turns ⌥⏎ into `insertNewlineIgnoringFieldEditor:`, a selector Flutter's text input
  /// client does not answer, so passing the key through would drop it on the floor. Doing it here
  /// also makes the behaviour the same on every platform the app builds for.
  void _insertNewline() {
    final value = _controller.value;
    final selection = value.selection;
    if (!selection.isValid) {
      // No caret to speak of (the field has never been placed in). Append.
      _controller.value = TextEditingValue(
        text: '${value.text}\n',
        selection: TextSelection.collapsed(offset: value.text.length + 1),
      );
      return;
    }
    _controller.value = TextEditingValue(
      text:
          '${selection.textBefore(value.text)}\n'
          '${selection.textAfter(value.text)}',
      selection: TextSelection.collapsed(offset: selection.start + 1),
    );
  }

  Future<void> _pasteClipboard() async {
    final target = widget.session;
    final streamId = target.streamId;
    final focusNode = widget.focusNode;
    final onPasteNonText = widget.onPasteNonText;
    bool stillOwnsPaste() =>
        mounted &&
        identical(widget.session, target) &&
        target.streamId == streamId &&
        widget.inputEnabled &&
        target.acceptsInput &&
        identical(widget.focusNode, focusNode) &&
        focusNode.hasFocus;
    if (!stillOwnsPaste()) return;

    final bool hasText;
    try {
      hasText = await Clipboard.hasStrings();
    } on PlatformException {
      if (mounted && stillOwnsPaste()) {
        ScaffoldMessenger.maybeOf(context)?.showSnackBar(
          const SnackBar(
            content: Text('Could not read the clipboard. Try Paste again.'),
          ),
        );
      }
      return;
    }
    // The platform check may finish after focus, control, or the pane's agent changed.
    if (!mounted || !stillOwnsPaste()) return;
    if (hasText) {
      final fieldContext = focusNode.context;
      if (fieldContext != null && fieldContext.mounted) {
        Actions.maybeInvoke(
          fieldContext,
          const PasteTextIntent(SelectionChangedCause.keyboard),
        );
      }
    } else {
      await onPasteNonText?.call();
    }
  }

  /// Enter sends; ⌥⏎ and Shift+Enter compose another line.
  ///
  /// ⌥⏎ is the one the muscle memory comes with — it is how Claude Code and Codex take a second
  /// line at their own prompts, and it is what the shortcuts sheet promises for a pane
  /// (`kTerminalOwnedKeys`). The composer is the same prompt wearing a Flutter field, so it has to
  /// answer the same key. Shift+Enter is left to the field, which inserts for it natively.
  ///
  /// `TextField.onSubmitted` cannot do this — it never fires for a multi-line field.
  KeyEventResult _onKeyEvent(FocusNode node, KeyEvent event) {
    if (event is! KeyDownEvent && event is! KeyRepeatEvent) {
      return KeyEventResult.ignored;
    }
    if (ctrlWorkspacePrefix &&
        event.logicalKey == LogicalKeyboardKey.keyV &&
        HardwareKeyboard.instance.isControlPressed &&
        !HardwareKeyboard.instance.isAltPressed &&
        !HardwareKeyboard.instance.isMetaPressed &&
        !HardwareKeyboard.instance.isShiftPressed) {
      if (event is KeyDownEvent) unawaited(_pasteClipboard());
      return KeyEventResult.handled;
    }
    final isEnter =
        event.logicalKey == LogicalKeyboardKey.enter ||
        event.logicalKey == LogicalKeyboardKey.numpadEnter;
    if (!isEnter) return KeyEventResult.ignored;
    if (HardwareKeyboard.instance.isAltPressed) {
      _insertNewline();
      return KeyEventResult.handled;
    }
    if (HardwareKeyboard.instance.isShiftPressed) return KeyEventResult.ignored;
    // Held down, it would send what came back meanwhile.
    if (event is KeyDownEvent) unawaited(_submit());
    return KeyEventResult.handled;
  }

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    final enabled = widget.inputEnabled && widget.session.acceptsInput;
    final focused = widget.focusNode.hasFocus;
    final terminalStyle = terminalFontStore.value;
    // No top border of its own: [ComposerGrip] is the line between this and the terminal.
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 6, 12, 12),
      // ⚠️ The composer belongs to the TERMINAL, not to the app's chrome, so it is held out of
      // the app-wide UI text scale twice over — once for its TYPE here, and once for its BOX
      // below. Both are needed, and for different reasons.
      //
      // This half keeps everything inside the surface at the terminal's own size: the typed text,
      // the hint, and the `›`. What is typed here lands over there, so it has to look like it.
      child: MediaQuery.withNoTextScaling(
        child: AnimatedContainer(
          key: const ValueKey('terminal-composer-surface'),
          duration: Duration.zero,
          curve: Curves.easeOut,
          constraints: const BoxConstraints(minHeight: 48),
          decoration: BoxDecoration(
            color: enabled
                ? grid.AppGlass.surfaceFill
                : grid.AppGlass.surfaceFill.withValues(alpha: 0.66),
            borderRadius: BorderRadius.circular(10),
            border: Border.all(
              color: focused
                  ? grid.AppPalette.accentOnSurface
                  : grid.AppGlass.lift,
              width: focused ? 1.5 : 1,
            ),
            boxShadow: focused
                ? grid.AppSurface.composerShadow
                : grid.AppGlass.shadow,
          ),
          child: Focus(
            onKeyEvent: _onKeyEvent,
            child: Row(
              children: [
                Padding(
                  padding: const EdgeInsets.only(left: 14, right: 10),
                  child: AnimatedDefaultTextStyle(
                    key: const ValueKey('terminal-composer-prompt-style'),
                    duration: Duration.zero,
                    curve: Curves.easeOut,
                    style: terminalStyle
                        .toTextStyle(
                          color: focused
                              ? grid.AppPalette.accentOnSurface
                              : grid.AppPalette.textSecondary,
                          bold: true,
                        )
                        .copyWith(letterSpacing: 0),
                    child: const Text(
                      '›',
                      key: ValueKey('terminal-composer-prompt'),
                    ),
                  ),
                ),
                Expanded(
                  child: KeymapComposer(
                    focusNode: widget.focusNode,
                    paste: _pasteClipboard,
                    child: Shortcuts(
                      // Terminal-style line editing: readline's Ctrl+W/Ctrl+U are missing from
                      // Flutter's own default text-editing shortcuts on every platform, unlike
                      // Option/Cmd+Backspace and Ctrl+A/E, which the field already gets for free.
                      shortcuts: const <ShortcutActivator, Intent>{
                        SingleActivator(LogicalKeyboardKey.keyW, control: true):
                            DeleteToNextWordBoundaryIntent(forward: false),
                        SingleActivator(LogicalKeyboardKey.keyU, control: true):
                            DeleteToLineBreakIntent(forward: false),
                      },
                      child: TextField(
                        controller: _controller,
                        focusNode: widget.focusNode,
                        enabled: enabled,
                        minLines: 1,
                        maxLines: widget.maxLines,
                        // The message is going to a terminal, so it is shown in the terminal's own face:
                        // what is typed here should look like what will land over there.
                        style: terminalStyle
                            .toTextStyle(color: grid.AppPalette.textPrimary)
                            .copyWith(letterSpacing: 0),
                        textInputAction: TextInputAction.newline,
                        keyboardType: TextInputType.multiline,
                        decoration: InputDecoration(
                          isDense: true,
                          filled: false,
                          // ⚠️ THE BOX, unpinned from the theme — and `withNoTextScaling` above does
                          // NOT reach it. `inputDecorationTheme` gives every field a minimum of
                          // `AppControl.heightFieldScaled` and a padding multiplied by
                          // `AppFont.uiScale` — a plain static, not a MediaQuery, so no scaling scope
                          // can hold it back. Left inherited, raising the UI size grows this field
                          // (36 → 48.9 at the top of the range) past the surface's own 48, which
                          // shrinks the Expanded holding the terminal, which drops a row, which sends a
                          // `terminal_resize` to the remote agent. The composer only appears for REMOTE
                          // machines, so that is the only case where it would ever have bitten.
                          //
                          // The surface above owns this box's height now, so the field asks for no
                          // minimum of its own — and `contentPadding` below is stated rather than
                          // inherited for the same reason. Measured by
                          // `terminal_ui_scale_isolation_test.dart`.
                          constraints: const BoxConstraints(minHeight: 0),
                          hintText: enabled
                              ? 'Message harness…  ·  ↵ send'
                              : 'Connecting to terminal…',
                          // InputDecorator merges this with the app-wide field hint
                          // style. Set tracking explicitly so the UI-control font's
                          // letter spacing cannot leak into terminal typography.
                          hintStyle: terminalStyle
                              .toTextStyle(
                                color: enabled
                                    ? grid.AppPalette.textSecondary
                                    : grid.AppPalette.textFaint,
                              )
                              .copyWith(letterSpacing: 0),
                          contentPadding: const EdgeInsets.fromLTRB(
                            0,
                            12,
                            14,
                            12,
                          ),
                          border: InputBorder.none,
                          enabledBorder: InputBorder.none,
                          focusedBorder: InputBorder.none,
                          disabledBorder: InputBorder.none,
                        ),
                      ),
                    ),
                  ),
                ),
                ListenableBuilder(
                  listenable: _controller,
                  builder: (context, _) =>
                      _notSent == null || _controller.text != _notSent
                      ? const SizedBox.shrink()
                      : Padding(
                          padding: const EdgeInsets.only(right: 14),
                          child: Text(
                            'Not sent',
                            key: const ValueKey('terminal-composer-not-sent'),
                            style: grid.AppType.caption(
                              color: AppColors.danger,
                            ),
                          ),
                        ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// The handle that opens and closes the composer, sitting on the line between the terminal and the
/// box it controls.
///
/// It deliberately lives OUTSIDE [TerminalComposer]: a control kept inside would vanish along with
/// the thing it hides, leaving no way back. On the divider it also keeps ONE fixed position in both
/// states — the target never moves, so closing and reopening is the same click twice.
class ComposerGrip extends StatelessWidget {
  const ComposerGrip({
    super.key,
    required this.expanded,
    required this.onPressed,
  });

  final bool expanded;
  final VoidCallback onPressed;

  /// Tall enough to take a click, short enough that a collapsed pane gives the terminal back
  /// essentially every row the box was using.
  static const double height = 16;

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    return SizedBox(
      height: height,
      child: Stack(
        alignment: Alignment.center,
        children: [
          Container(height: 1, color: AppColors.border),
          Tooltip(
            message: expanded ? 'Hide the send box' : 'Show the send box',
            child: Material(
              color: grid.AppPalette.windowBg,
              // `borderStrong`, not `border`: the faint one is a SEPARATOR token, sized to be
              // findable at a seam the eye is already on. This rim has to hold a shape against
              // terminal output, which is what the stronger hairline exists for.
              shape: StadiumBorder(
                side: BorderSide(color: AppColors.borderStrong),
              ),
              clipBehavior: Clip.antiAlias,
              child: InkWell(
                onTap: onPressed,
                child: SizedBox(
                  width: 40,
                  height: height,
                  child: Icon(
                    expanded ? AppIcons.chevronDown : AppIcons.chevronUp,
                    size: 12,
                    // One step up from the faint ink this started on, in both directions at once:
                    // the token resolves lighter on dark and darker on light, so the glyph gains
                    // contrast against the pane either way instead of only one of them.
                    color: AppColors.mutedStrong,
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
