import 'dart:async';

import 'package:flutter/foundation.dart' show listEquals;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';
import 'package:xterm/xterm.dart';

import 'package:harness_mobile/clipboard/native_clipboard.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/terminal/key_hints.dart';
import 'package:harness_mobile/terminal/terminal_font_store.dart';
import 'package:harness_mobile/terminal/terminal_look.dart';

import 'phone_sheet.dart';
import 'tty.dart';

/// The keys a phone keyboard does not have, in a strip above the one it does.
///
/// A pane is driven by `esc` and the arrows far more than by anything the
/// alphabet offers — interrupting Claude Code, walking shell history, moving
/// through a menu. None of them exist on a software keyboard, so
/// until this strip a phone could type at an agent but could not DRIVE one.
///
/// It appears with the keyboard and goes away with it: the terminal is short
/// enough on a phone that chrome is worth its height only while someone is
/// actually typing.
///
/// ⚠️ **ONE row, fixed, and nothing scrolls.** It used to be two — `↵`, `⇧tab`,
/// `ctrl` and a row of digits beside what is here now — and the second row cost
/// the terminal a line of output for keys the system keyboard below already
/// types (the digits) or that were rarely reached for. What is left is what a
/// phone keyboard cannot produce, or buries, and a pane is driven by:
///
/// ```
/// esc ^C tab clear paste ⇧ ctrl ← ↑ ↓ → ↵  │  img ▾
/// ```
///
/// Every key stays in the same place every time; this strip is used while
/// looking at the TERMINAL, not at the strip.
///
/// `↵` is a new line in an engine's prompt, without sending the turn: the
/// keyboard's own `return` submits, and nothing else a phone has can break a
/// line. See [TerminalKeyBar.enginePrompt].
///
/// ⚠️ **One exception: `↵` becomes `⏎` while an agent is asking something.**
/// A question dialog is driven by the arrows and Enter, and Enter is the one
/// the strip did not have — the keyboard's own `return` sends it, but nothing
/// on screen says so, and on a dialog that reads "enter to submit answer" a
/// strip of every other key it names reads as "Enter is missing". `↵` is the
/// slot to give up: a dialog has no prompt to add a line to.
///
/// ⚠️ **The other exception: the pane's own keys — [hints] — join the row, and
/// only then does it scroll.** They are what Codex offers on this screen and
/// nowhere else (`shift+← to answer`, `ctrl+] skip`, `⌥+↓ main prompt`), so
/// they LEAD the same row and push the fixed keys along it, and the row
/// scrolls sideways while they are there. At the head, not the tail: past a
/// row the fixed keys already fill, a queued question's `shift+← answer` sat
/// off the edge with nothing on screen to say it was there. Claude Code's
/// `shift+tab to cycle` is the one that follows the arrows instead — see
/// [KeyHint.trails]. Never a line of their own: a second row cost the terminal
/// a line of output, and a strip of buttons floating over the pane covered the
/// very hints it was read off. The fixed keys keep their size either way —
/// only where along the row they sit changes.
class TerminalKeyBar extends StatefulWidget {
  const TerminalKeyBar({
    super.key,
    required this.terminal,
    required this.enabled,
    required this.onDismissKeyboard,
    this.onRefused,
    this.onPromptEdited,
    this.onClearPrompt,
    this.onPaste,
    this.onPickImage,
    this.onTakePhoto,
    this.onPickFile,
    this.questionOpen = false,
    this.enginePrompt = false,
    this.hints = const [],
    this.ctrlArmed,
    this.onArmCtrl,
  });

  final Terminal terminal;

  /// `ctrl` as the SESSION holds it, so an armed `ctrl` is spent by the next letter typed on the
  /// phone's own keyboard too (`TerminalSession.armControl`), not only by this row's keys. Null
  /// keeps the modifier on the row alone.
  final bool? ctrlArmed;
  final ValueChanged<bool>? onArmCtrl;

  /// An agent's question dialog is on the pane: `↵` gives its slot to `⏎` —
  /// see the class docblock.
  final bool questionOpen;

  /// The pane runs an engine, whose prompt takes `↵`: what a hardware ⌥⏎
  /// sends — ESC, then the Return bytes — which Claude Code, Codex and every
  /// other Ink/readline prompt read as "add a line, do not send this turn yet"
  /// (`MetaEnterInputHandler`). Sent through the pane's own input handler,
  /// so the two cannot differ. Not on a plain shell, the `terminal` engine,
  /// where ESC + Return is no newline: false leaves the key out.
  final bool enginePrompt;

  /// The keys the pane's chrome offers and a phone cannot press — see
  /// [parseKeyHints]. Each is drawn as the key and Codex's own word for what
  /// it does, as the pane printed them, in the terminal's face — so it reads
  /// as the hint it was read off. Drawn before the row's own keys, but for the
  /// [KeyHint.trails] ones, after them. Empty leaves the row as it always was.
  final List<KeyHint> hints;

  /// Called after `tab` or `/` changed the prompt without the software
  /// keyboard knowing — so its buffer can be emptied before it edits words the
  /// prompt no longer holds.
  final VoidCallback? onPromptEdited;

  /// `clear`: empties the prompt being typed into. Null leaves the key out.
  final VoidCallback? onClearPrompt;

  /// `paste`: the phone's clipboard into the prompt, its image as well as its
  /// text. Null leaves the key out; so does a clipboard with nothing on it —
  /// the one key on the strip that comes and goes.
  final VoidCallback? onPaste;

  /// False while the stream is not accepting input — the strip stays visible
  /// (it moves with the keyboard, and a row that vanished would take the
  /// keyboard's place with it) but dims and stops answering.
  final bool enabled;

  /// A key pressed while not [enabled]: the page says why, rather than the key going nowhere in
  /// silence.
  final VoidCallback? onRefused;

  final VoidCallback onDismissKeyboard;

  /// Sending a picture. Null on a pane that cannot take one — an older CLI that
  /// never advertised `terminalImagePasteAvailable` — and the key is then not
  /// drawn at all rather than drawn dead: a key that does nothing is worse than
  /// one that was never offered.
  final VoidCallback? onPickImage;
  final VoidCallback? onTakePhoto;

  /// Sending any other file, from the same key. Null on a pane whose machine never advertised
  /// `terminalPasteFileAvailable`, for the same reason.
  final VoidCallback? onPickFile;

  @override
  State<TerminalKeyBar> createState() => _TerminalKeyBarState();
}

class _TerminalKeyBarState extends State<TerminalKeyBar>
    with WidgetsBindingObserver {
  bool get _canSendImage =>
      widget.onPickImage != null || widget.onTakePhoto != null;

  /// Whether the send key is drawn at all: a picture, or a file, can go.
  bool get _canSend => _canSendImage || widget.onPickFile != null;

  /// Whether the phone's clipboard holds anything `paste` would send: text,
  /// or an image where this pane takes one. The key is drawn only then — a
  /// `paste` that answers "nothing on the clipboard" is a key that did
  /// nothing.
  bool _clipboardFull = false;
  bool _clipboardChecking = false;

  /// Asks again every [_clipboardEvery] while the strip is up. Neither phone
  /// says when its clipboard changes, and it does change under the strip: a
  /// reply copied off the pane, text copied in another app over this one.
  Timer? _clipboardPoll;
  static const _clipboardEvery = Duration(seconds: 1);

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _watchClipboard();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // Back from another app — where the copy usually happened — it asks at once and polls again;
    // out of sight, the poll stops ([_watchClipboard]).
    if (state != AppLifecycleState.inactive) _watchClipboard();
  }

  /// Starts asking about the clipboard while there is a `paste` to show, and
  /// stops when there is not.
  ///
  /// Nor while the app is out of sight: Android keeps an app in a pocket
  /// running, and the poll woke it every second there to ask nothing
  /// ([_checkClipboard] asks only in front).
  void _watchClipboard() {
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    if (widget.onPaste == null ||
        lifecycle == AppLifecycleState.paused ||
        lifecycle == AppLifecycleState.hidden ||
        lifecycle == AppLifecycleState.detached) {
      _clipboardPoll?.cancel();
      _clipboardPoll = null;
      return;
    }
    _clipboardPoll ??= Timer.periodic(
      _clipboardEvery,
      (_) => unawaited(_checkClipboard()),
    );
    unawaited(_checkClipboard());
  }

  /// ⚠️ **Asked, never read.** [Clipboard.hasStrings] and
  /// [NativeClipboard.hasImage] answer without iOS's "Allow Paste" prompt or
  /// Android's "pasted from your clipboard" toast; reading the clipboard every
  /// second would bring up one or the other each time.
  Future<void> _checkClipboard() async {
    if (_clipboardChecking || widget.onPaste == null) return;
    // Only while the app is in front: Android hands an app in the background
    // no clipboard at all, and the key would go away for nothing.
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    if (lifecycle != null && lifecycle != AppLifecycleState.resumed) return;
    _clipboardChecking = true;
    try {
      var full = await Clipboard.hasStrings();
      if (!full && _canSendImage) full = await NativeClipboard.hasImage();
      if (mounted && full != _clipboardFull) {
        setState(() => _clipboardFull = full);
      }
    } on PlatformException {
      // No answer: the key stays as it was rather than flickering.
    } finally {
      _clipboardChecking = false;
    }
  }

  void _send(void Function() action) {
    if (!widget.enabled) {
      widget.onRefused?.call();
      return;
    }
    HapticFeedback.selectionClick();
    action();
  }

  /// The send key: asks WHICH picture — or a file — then hands off.
  ///
  /// The sheet only appears where there is a choice to make. A build with just
  /// one of them wired goes straight there instead — a sheet with a single
  /// row is a tap spent on nothing.
  void _sendImage(BuildContext context) {
    final pick = widget.onPickImage;
    final photo = widget.onTakePhoto;
    final file = widget.onPickFile;
    final actions = [
      if (pick != null)
        PhoneSheetAction(
          icon: LucideIcons.image300,
          label: 'Choose from library',
          onTap: pick,
        ),
      if (photo != null)
        PhoneSheetAction(
          icon: LucideIcons.camera300,
          label: 'Take a photo',
          onTap: photo,
        ),
      if (file != null)
        PhoneSheetAction(
          icon: LucideIcons.paperclip300,
          label: 'Choose a file',
          onTap: file,
        ),
    ];
    if (actions.length == 1) {
      actions.single.onTap();
      return;
    }
    if (actions.isEmpty) return;
    showPhoneSheet(
      context,
      title: file == null
          ? 'Send a picture to this harness'
          : 'Send to this harness',
      actions: actions,
    );
  }

  /// Armed modifiers, spent by the next key this bar sends.
  ///
  /// ⚠️ **They are the app's own, and they have to be: a software keyboard's
  /// Shift never reaches an app.** Gboard is a separate program that hands over
  /// the RESULT — a character — and keeps its own shift state to itself; there
  /// is no way to ask whether it is held. A hardware keyboard does report
  /// modifiers, which is why this is a phone problem and not a widget.terminal one.
  /// Every widget.terminal app on a phone solves it the same way, with a modifier row
  /// of its own.
  ///
  /// ⚠️ **Sticky, not held.** A thumb cannot hold one key and press another on
  /// a row this size, so `ctrl` is tapped, stays lit, and is spent by the next
  /// keystroke — or tapped again to put it down.
  bool _ctrl = false;
  bool _shift = false;

  /// `alt`, armed like `⇧`: for the bar's own keys — `alt+←` is a word back in a shell's line.
  bool _alt = false;

  bool get _ctrlLit => widget.ctrlArmed ?? _ctrl;

  void _toggleCtrl() {
    if (widget.onArmCtrl case final arm?) {
      arm(!_ctrlLit);
      return;
    }
    setState(() => _ctrl = !_ctrl);
  }

  /// Puts both modifiers down — the session's `ctrl` too.
  void _disarm() {
    if (_ctrlLit) widget.onArmCtrl?.call(false);
    if (_ctrl || _shift || _alt) {
      setState(() => _ctrl = _shift = _alt = false);
    }
  }

  void _toggleShift() => setState(() => _shift = !_shift);

  void _toggleAlt() => setState(() => _alt = !_alt);

  /// A control chord the strip names in full (`^D`, `^R`, …): sent as it is, with whatever was
  /// armed put down rather than added — as `^C` is.
  void _sendCtrl(TerminalKey key) {
    _disarm();
    widget.terminal.keyInput(key, ctrl: true);
  }

  /// Sends [key] with whatever is armed, and puts the modifiers down.
  ///
  /// ⚠️ Cleared even when nothing was armed: this is the one path every key of
  /// the bar takes, so an armed modifier can never survive a keystroke and land
  /// on the one after it.
  void _sendKey(TerminalKey key, {bool edits = false}) {
    final ctrl = _ctrlLit, shift = _shift, alt = _alt;
    _disarm();
    widget.terminal.keyInput(key, ctrl: ctrl, shift: shift, alt: alt);
    if (edits) widget.onPromptEdited?.call();
  }

  /// Presses the chord a hint named, as the pane printed it — nothing else:
  /// what the key does is the CLI's, and it redraws the screen to say so.
  ///
  /// ⚠️ **Armed modifiers are put down, never added.** A hint is already the
  /// whole chord, and a `ctrl` left lit would turn `shift+←` into a key the CLI
  /// never offered — so, like [_sendKey], nothing armed outlives the tap.
  ///
  /// The keyboard's buffer is emptied after it, as after `tab`: these keys move
  /// between a question and the prompt, and the buffer still holds words typed
  /// into the one just left.
  void _sendHint(KeyHint hint) {
    _disarm();
    hint.chord.send(widget.terminal);
    widget.onPromptEdited?.call();
  }

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    // What drives an engine and a phone keyboard lacks: leave a mode, walk
    // history, move through a menu.
    final keys = <Widget>[
      _key(label: 'esc', onTap: () => _sendKey(TerminalKey.escape)),
      // The other key a terminal person reaches for without looking: stop, now.
      _key(
        label: '^C',
        semanticLabel: 'Control C',
        onTap: () {
          _disarm();
          widget.terminal.keyInput(TerminalKey.keyC, ctrl: true);
        },
      ),
      // ⚠️ **The arrows next, right after the two keys that stop things.** They are what a phone
      // presses most — history, a menu, a dialog's answers — and with the strip scrolling, keys
      // further along are a swipe away. Drawn as icons, at a size a thumb finds.
      _key(
        icon: LucideIcons.arrowLeft400,
        semanticLabel: 'Left',
        onTap: () => _sendKey(TerminalKey.arrowLeft),
      ),
      _key(
        icon: LucideIcons.arrowUp400,
        semanticLabel: 'Up',
        onTap: () => _sendKey(TerminalKey.arrowUp),
      ),
      _key(
        icon: LucideIcons.arrowDown400,
        semanticLabel: 'Down',
        onTap: () => _sendKey(TerminalKey.arrowDown),
      ),
      _key(
        icon: LucideIcons.arrowRight400,
        semanticLabel: 'Right',
        onTap: () => _sendKey(TerminalKey.arrowRight),
      ),
      // Completes a path or a command, and moves through Claude Code's menus.
      _key(label: 'tab', onTap: () => _sendKey(TerminalKey.tab, edits: true)),
      // Empties what is typed: Ctrl+K, then Ctrl+U — not Ctrl+C, which on an
      // empty Claude Code prompt is the first half of quitting. See
      // `TerminalSession.clearPrompt`.
      if (widget.onClearPrompt case final clear?)
        _key(
          label: 'clear',
          semanticLabel: 'Clear prompt',
          onTap: () {
            _disarm();
            clear();
          },
        ),
      // The phone's clipboard, text or image — iOS's keyboard has no paste
      // key. Beside `clear`: the two edit what is typed as a whole. Only while
      // the clipboard holds something to paste — see [_clipboardFull].
      if (widget.onPaste case final paste? when _clipboardFull)
        _key(
          label: 'paste',
          semanticLabel: 'Paste',
          onTap: () {
            _disarm();
            paste();
            widget.onPromptEdited?.call();
          },
        ),
      // ⚠️ **The two modifiers stand together, before the keys they modify.**
      // Apart — one here, one at the far end of the row — they read as two
      // unrelated keys that happen to light up, and the pair a thumb reaches
      // for in sequence (`ctrl` then an arrow) crossed the whole strip. Side by
      // side and to the LEFT of the arrows, the row reads in the order it is
      // pressed.
      // The keyboard's own mark, so it fits a key at the size of the others.
      _key(
        label: '⇧',
        semanticLabel: 'shift',
        armed: _shift,
        onTap: _toggleShift,
      ),
      // `ctrl` in words: `⌃` reads as an up arrow beside the arrows.
      _key(label: 'ctrl', armed: _ctrlLit, onTap: _toggleCtrl),
      // Last before the rule, and only while an agent's question is open —
      // after the arrows, which is the order a dialog is answered in.
      if (widget.questionOpen)
        _key(
          label: '⏎',
          semanticLabel: 'Enter',
          // Sent as the key, not as text: the keyboard's buffer holds nothing
          // a dialog cares about, and Return is `\r` to every TUI here.
          onTap: () => _sendKey(TerminalKey.enter),
        )
      // The same slot at a prompt: a new line, not a submit — see
      // [TerminalKeyBar.enginePrompt]. In the slot `⏎` takes rather than one
      // of its own, so the row is never more keys than a question already
      // makes it.
      else if (widget.enginePrompt)
        _key(
          label: '↵',
          semanticLabel: 'Newline',
          onTap: () {
            // ⌥⏎ is the whole chord: an armed `ctrl` would make it ⌃⌥⏎, which
            // the prompt does not read as a line, so like `^C` this puts the
            // modifiers down rather than adding them.
            _disarm();
            widget.terminal.keyInput(TerminalKey.enter, alt: true);
            // The keyboard's buffer still holds the line just broken — as
            // after a hardware Return, which empties it too.
            widget.onPromptEdited?.call();
          },
        ),
    ];
    // The rest of a terminal's keys, past the edge of the row: a swipe along it brings them in, and
    // the row as it opens is the one above, unchanged.
    final more = <Widget>[
      _key(label: 'alt', armed: _alt, onTap: _toggleAlt),
      // Return as a key — a submit, or a dialog's answer — wherever the slot above is not one.
      if (!widget.questionOpen)
        _key(
          label: '⏎',
          semanticLabel: 'Enter',
          onTap: () => _sendKey(TerminalKey.enter),
        ),
      _key(
        label: '⇧tab',
        semanticLabel: 'Shift Tab',
        onTap: () {
          _disarm();
          widget.terminal.keyInput(TerminalKey.tab, shift: true);
          widget.onPromptEdited?.call();
        },
      ),
      _key(
        label: 'space',
        semanticLabel: 'Space',
        // As text: the emulator's space KEY sends nothing unmodified.
        onTap: () {
          _disarm();
          widget.terminal.textInput(' ');
          widget.onPromptEdited?.call();
        },
      ),
      _key(
        label: '⌫',
        semanticLabel: 'Backspace',
        onTap: () => _sendKey(TerminalKey.backspace, edits: true),
      ),
      _key(
        label: 'del',
        semanticLabel: 'Delete',
        onTap: () => _sendKey(TerminalKey.delete, edits: true),
      ),
      for (final (label, key, name) in const [
        ('^D', TerminalKey.keyD, 'Control D'),
        ('^L', TerminalKey.keyL, 'Control L'),
        ('^Z', TerminalKey.keyZ, 'Control Z'),
        ('^R', TerminalKey.keyR, 'Control R'),
        ('^A', TerminalKey.keyA, 'Control A'),
        ('^E', TerminalKey.keyE, 'Control E'),
        ('^W', TerminalKey.keyW, 'Control W'),
        ('^U', TerminalKey.keyU, 'Control U'),
      ])
        _key(label: label, semanticLabel: name, onTap: () => _sendCtrl(key)),
    ];
    // ⚠️ **Neither of these sends a byte anywhere**, and that is why they sit
    // apart from the grid rather than in it. Every key to the left of the rule
    // is a keystroke the pty receives; these two act on the PHONE — one opens an
    // OS picker, the other drops the keyboard. Sharing a row taught the eye they
    // were the same kind of thing, and an image button that looks like `esc`
    // reads as something that will be typed at the agent.
    final apart = <Widget>[
      // Named for a picture wherever one can go — the file is one more row behind it — and
      // for a file only where nothing else can.
      if (_canSend)
        _key(
          label: _canSendImage ? 'img' : 'file',
          semanticLabel: !_canSendImage
              ? 'Send file'
              : widget.onPickFile != null
              ? 'Send image or file'
              : 'Send image',
          onTap: () => _sendImage(context),
        ),
      // The way back to a full screen of output, which on a phone is the only
      // way to read one.
      _key(
        label: '▾',
        semanticLabel: 'Hide keyboard',
        // ⚠️ `▾` is a SMALL triangle: at the row's size it read as a speck in
        // the corner, on the key reached for most after typing — which is
        // also why its cap is wider than the rest. See [_hideParts].
        scale: 1.8,
        alwaysEnabled: true,
        onTap: widget.onDismissKeyboard,
      ),
    ];

    return ExcludeFocus(
      // ⚠️ Load-bearing. Every key here is a tap target inside a focus scope the
      // TERMINAL owns: a focusable one would take the focus on tap, the input
      // connection would close, and the keyboard this strip is attached to
      // would leave with it on the first `esc`.
      child: DecoratedBox(
        decoration: BoxDecoration(
          color: Tty.of(context).ground,
          border: Border(top: BorderSide(color: Tty.of(context).dim)),
        ),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: _gap, vertical: 2),
          // Held out of the app-wide text scale like the composer's own type:
          // at a large scale the keys stop fitting the row.
          child: MediaQuery.withNoTextScaling(child: _strip(keys, more, apart)),
        ),
      ),
    );
  }

  /// Between two caps, and from the end caps to the strip's left and right
  /// edges. Top and bottom are the cap's own inset — see `_KeyCap`.
  static const _gap = 8.0;

  /// The rule between the keys the pty receives and the two that act on the
  /// phone.
  ///
  /// It earns its place only when there are two kinds of thing to separate.
  /// Against an older CLI the image key is absent and `⌄` is all that is left,
  /// so a rule drawn for it alone would be marking a distinction that is no
  /// longer made.
  List<Widget> _rule() => _canSendImage
      ? [
          const SizedBox(width: 6),
          Container(width: 1, height: 22, color: _hair),
          const SizedBox(width: 6),
        ]
      : [const SizedBox(width: _gap)];

  /// The rules' hairline, on the terminal's palette ([TerminalLook]): this bar sits on a
  /// terminal's page, which stays dark in a light app.
  Color get _hair => TerminalLook.read(context, () => AppGlass.hair);

  /// The strip: [TerminalKeyBar.hints] at its head, the fixed keys, the rest of a terminal's keys
  /// ([more]), then the [KeyHint.trails] ones, scrolling sideways together; the two apart keys stay
  /// pinned past the rule. [_revealHints] scrolls to whichever hints arrive.
  ///
  /// ⚠️ **Every key as wide as its word, at a thumb's size** — a 32pt cap, 13pt type, the row
  /// scrolling. Squeezed to fit one phone's width, `ctrl` and `clear` shrank to a size nobody could
  /// read, and every key past ten would have shrunk them further.
  Widget _strip(List<Widget> keys, List<Widget> more, List<Widget> apart) {
    final (:lead, :trail) = _split(widget.hints);
    return Row(
      children: [
        Expanded(
          child: SingleChildScrollView(
            controller: _scroll,
            scrollDirection: Axis.horizontal,
            child: Row(
              children: [
                if (lead.isNotEmpty) ...[..._hintRun(lead), ..._hintRule()],
                ..._cells(keys),
                // Before the pane's trailing keys, not after: those are scrolled to as they
                // arrive ([_revealHints] goes to the end), and must be what the end shows.
                if (more.isNotEmpty) ...[
                  const SizedBox(width: _gap),
                  ..._cells(more),
                ],
                if (trail.isNotEmpty) ...[..._hintRule(), ..._hintRun(trail)],
              ],
            ),
          ),
        ),
        ..._rule(),
        ..._cells(apart),
      ],
    );
  }

  /// [hints] by where the row draws them: before its own keys, and after —
  /// see [KeyHint.trails]. Each side keeps the order the pane printed them in.
  static ({List<KeyHint> lead, List<KeyHint> trail}) _split(
    List<KeyHint> hints,
  ) => (
    lead: [
      for (final hint in hints)
        if (!hint.trails) hint,
    ],
    trail: [
      for (final hint in hints)
        if (hint.trails) hint,
    ],
  );

  /// A run of the pane's keys, each as wide as its words.
  List<Widget> _hintRun(List<KeyHint> hints) => [
    for (var i = 0; i < hints.length; i++) ...[
      if (i > 0) const SizedBox(width: _gap),
      _hint(hints[i]),
    ],
  ];

  /// The pane's keys are not the strip's: a hairline between them says so,
  /// the way [_rule] sets the phone's own two apart.
  List<Widget> _hintRule() => [
    const SizedBox(width: 6),
    Container(width: 1, height: 22, color: _hair),
    const SizedBox(width: 6),
  ];

  /// A run of keys, [_gap] apart.
  List<Widget> _cells(List<Widget> keys) => [
    for (var index = 0; index < keys.length; index++) ...[
      if (index > 0) const SizedBox(width: _gap),
      keys[index],
    ],
  ];

  /// Keeps the fixed keys and the hints on one row.
  final ScrollController _scroll = ScrollController();

  // ⚠️ **Not scrolled as the strip opens.** It was — to the end, where every
  // hint then sat — and Claude Code offers `shift+tab to cycle` on every prompt,
  // so every open slid esc and tab off the left edge while the pane's own line
  // said "esc to interrupt". It opens at its head, which is where a question's
  // keys are drawn ([KeyHint.trails]); `cycle` is a sideways swipe away. Hints
  // that ARRIVE while it is open are scrolled to, wherever they are drawn.

  @override
  void didUpdateWidget(TerminalKeyBar oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.hints.isNotEmpty && !listEquals(widget.hints, oldWidget.hints)) {
      final now = _split(widget.hints), before = _split(oldWidget.hints);
      if (now.lead.isNotEmpty && !listEquals(now.lead, before.lead)) {
        _revealHints(atHead: true);
      } else if (now.lead.isEmpty &&
          now.trail.isNotEmpty &&
          !listEquals(now.trail, before.trail)) {
        // ⚠️ Never away from a question's keys: with one at the head, a
        // `cycle` arriving at the tail stays a swipe away.
        _revealHints(atHead: false);
      }
    }
    // `paste` came or went, or an image stopped (or started) counting.
    final couldSendImage =
        oldWidget.onPickImage != null || oldWidget.onTakePhoto != null;
    if ((widget.onPaste == null) != (oldWidget.onPaste == null) ||
        _canSendImage != couldSendImage) {
      _watchClipboard();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _clipboardPoll?.cancel();
    _scroll.dispose();
    super.dispose();
  }

  /// Scrolls the row to the hints that just arrived, once they are laid out:
  /// back to its head for the ones that lead it, on to its end for the ones
  /// that trail it.
  ///
  /// ⚠️ **Brought into view, not left past the edge.** The fixed keys fill the
  /// visible row by design, so hints at its end would start just out of sight
  /// and read as no hints at all — and a row already swiped along would leave
  /// a new one at its head out of sight the same way. Only a new set of hints
  /// moves the row; the same ones redrawn leave it wherever it was swiped to.
  void _revealHints({required bool atHead}) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_scroll.hasClients) return;
      final position = _scroll.position;
      final target = atHead
          ? position.minScrollExtent
          : position.maxScrollExtent;
      if (position.pixels == target) return;
      _scroll.animateTo(
        target,
        duration: const Duration(milliseconds: 250),
        curve: Curves.easeOut,
      );
    });
  }

  Widget _hint(KeyHint hint) => Semantics(
    button: true,
    label: '${hint.action}, ${hint.keyText}',
    child: _KeyCap(
      hint: hint,
      live: widget.enabled,
      armed: false,
      onTap: () => _send(() => _sendHint(hint)),
    ),
  );

  Widget _key({
    String? label,
    IconData? icon,
    String? semanticLabel,
    bool alwaysEnabled = false,
    bool armed = false,
    double scale = 1,
    required VoidCallback onTap,
  }) {
    assert((label == null) != (icon == null), 'a key carries one of the two');
    final live = widget.enabled || alwaysEnabled;
    return Semantics(
      button: true,
      label: semanticLabel ?? label,
      // Named so a test can reach the icon keys, which carry no text.
      key: ValueKey('terminal-key-${semanticLabel ?? label}'),
      child: _KeyCap(
        label: label,
        icon: icon,
        scale: scale,
        live: live,
        armed: armed,
        onTap: alwaysEnabled ? onTap : () => _send(onTap),
      ),
    );
  }
}

/// One key of the bar, lit while a thumb is on it.
///
/// ⚠️ **The lift is not decoration: this row had no press state at all.** Every
/// other control on the phone answers a touch — a card sinks, a row fills — and
/// these keys did nothing, so the only proof a tap had landed was whatever the
/// agent did about it a moment later. On `esc` in a menu, or an arrow walking
/// history, that moment is long enough to tap again and overshoot.
///
/// ⚠️ Held from the DOWN, released on up or cancel. A key that lit on the way
/// up would light after the work was already done, which is the one moment the
/// feedback is worth nothing.
class _KeyCap extends StatefulWidget {
  const _KeyCap({
    this.label,
    this.icon,
    this.hint,
    this.scale = 1,
    required this.live,
    required this.armed,
    required this.onTap,
  }) : assert(
         (label != null ? 1 : 0) +
                 (icon != null ? 1 : 0) +
                 (hint != null ? 1 : 0) ==
             1,
         'a key carries one of the three',
       );

  final String? label;
  final IconData? icon;

  /// The [label]'s size against the terminal's — for a glyph drawn small by
  /// its font. Still shrinks to fit the key, like every label.
  final double scale;

  /// One of the pane's own keys — see [TerminalKeyBar.hints]. As wide as its
  /// words, rather than one of the row's equal cells.
  final KeyHint? hint;

  final bool live;

  /// A modifier that is DOWN, waiting for the key it belongs to.
  ///
  /// ⚠️ Drawn like a press that has not been let go, because that is what it
  /// is — the same lift a thumb makes, held. A modifier with its own look would
  /// be a third state to learn for a row of eight keys.
  final bool armed;
  final VoidCallback onTap;

  @override
  State<_KeyCap> createState() => _KeyCapState();
}

class _KeyCapState extends State<_KeyCap> {
  bool _down = false;

  void _set(bool down) {
    if (_down == down || !mounted) return;
    setState(() => _down = down);
  }

  /// The key's touch target: the strip's 46pt, less its 2pt above and below.
  static const _cellHeight = 42.0;

  /// How far the cap sits inside its cell, top and bottom: a 32pt cap. The whole cell
  /// takes the tap, not only the cap drawn in it.
  static const _capInset = 5.0;

  static const _capRadius = 9.0;

  /// The narrowest cap — an arrow's — and the room either side of a word.
  static const _capMinWidth = 34.0;
  static const _capPadding = 9.0;

  /// The keys' type: 13pt, in the terminal's face. Fixed, not the terminal's own size —
  /// Settings ▸ Terminal sizes the pane, not the strip.
  static const _labelSize = 13.0;

  /// The cap's fill: a step up from the ground, as a system keyboard's keys
  /// stand off its own — less of one while the key takes no input.
  static Color _capFill(Tty tty, {required bool live, required bool pressed}) {
    final (dead, rest, down) = tty.isLight
        ? (0.04, 0.08, 0.18)
        : (0.08, 0.16, 0.30);
    final alpha = !live ? dead : (pressed ? down : rest);
    return Color.alphaBlend(tty.text.withValues(alpha: alpha), tty.ground);
  }

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    final tty = Tty.of(context);
    // ⚠️ **Caps, the one place the chrome draws them.** The strip sits on the
    // system keyboard and is pressed like it, so its keys are drawn as that
    // keyboard draws its own: a rounded cap a step up from the ground, with a
    // 1pt edge under it. Bare words over the ground read as a line of text,
    // not as keys. Armed (ctrl, shift) is still reverse video, as a terminal
    // marks a mode; pressed lightens the cap on the way down — no fade. Both
    // drop the edge: the key is down.
    final armed = widget.armed && widget.live;
    final pressed = _down && widget.live;
    final foreground = armed
        ? tty.ground
        : widget.live
        ? tty.text
        : tty.dim;
    // ⚠️ **The cap goes down with the finger, from a [Listener], not a tap's `onTapDown`.** The
    // row scrolls sideways, and a tap inside a scrollable hears its down only once the drag has
    // lost (`kPressTimeout`, 100ms): every key lit a beat late. The tap still fires from `onTap`,
    // so a finger that slides off — a swipe along the row — lights the key and sends nothing.
    return Listener(
      behavior: HitTestBehavior.opaque,
      onPointerDown: (_) => _set(true),
      onPointerUp: (_) => _set(false),
      onPointerCancel: (_) => _set(false),
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: widget.onTap,
        child: _cap(
          tty,
          armed: armed,
          pressed: pressed,
          foreground: foreground,
        ),
      ),
    );
  }

  Widget _cap(
    Tty tty, {
    required bool armed,
    required bool pressed,
    required Color foreground,
  }) {
    return Container(
      height: _cellHeight,
      constraints: const BoxConstraints(minWidth: _capMinWidth),
      padding: const EdgeInsets.symmetric(vertical: _capInset),
      child: DecoratedBox(
        decoration: BoxDecoration(
          color: armed
              ? tty.text
              : _capFill(tty, live: widget.live, pressed: pressed),
          borderRadius: BorderRadius.circular(_capRadius),
          boxShadow: widget.live && !armed && !pressed
              ? [
                  BoxShadow(
                    color: Colors.black.withValues(
                      alpha: tty.isLight ? 0.22 : 0.45,
                    ),
                    offset: const Offset(0, 1),
                  ),
                ]
              : null,
        ),
        child: Align(
          child: _face(tty, widget.hint, foreground, armed, pressed),
        ),
      ),
    );
  }

  Widget _face(
    Tty tty,
    KeyHint? hint,
    Color foreground,
    bool armed,
    bool pressed,
  ) => hint != null
      ? _hintFace(hint, foreground: foreground, lit: armed || pressed)
      // An arrow is drawn, not typed: the font's `←` sat small and thin in a cap this size.
      : widget.icon != null
      ? Padding(
          padding: const EdgeInsets.symmetric(horizontal: _capPadding),
          child: Icon(widget.icon, size: 18, color: foreground),
        )
      // As wide as its word: the strip scrolls, so nothing is shrunk to fit.
      : Padding(
          padding: const EdgeInsets.symmetric(horizontal: _capPadding),
          child: Text(
            widget.label ?? '',
            maxLines: 1,
            style: tty
                .style(color: foreground, size: _labelSize * widget.scale)
                // A scaled glyph drops the line's leading: at 1.2 it was
                // the empty line around it, not the glyph, that met the
                // cap's height and shrank it to fit.
                .copyWith(height: widget.scale == 1 ? null : 1),
          ),
        );

  /// A [_KeyCap.hint]'s face: the key as the pane printed it, then the CLI's
  /// word for what it does, quieter — both in the terminal's own face,
  /// followed live, since Settings ▸ Terminal can change it while the row is
  /// up.
  Widget _hintFace(
    KeyHint hint, {
    required Color foreground,
    required bool lit,
  }) => Padding(
    padding: const EdgeInsets.symmetric(horizontal: 10),
    child: ValueListenableBuilder<TerminalStyle>(
      valueListenable: terminalFontStore,
      builder: (context, face, _) {
        TextStyle style(Color color, FontWeight weight) => TextStyle(
          fontFamily: face.fontFamily,
          fontFamilyFallback: face.fontFamilyFallback,
          fontSize: 12,
          height: 1,
          color: color,
          fontWeight: weight,
        );
        return Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(hint.keyText, style: style(foreground, FontWeight.w600)),
            const SizedBox(width: 6),
            Text(
              hint.action,
              maxLines: 1,
              style: style(
                lit
                    ? foreground
                    // On the terminal's palette, as the bar is ([TerminalLook]).
                    : TerminalLook.read(
                        context,
                        () => widget.live
                            ? AppPalette.textSecondary
                            : AppPalette.textFaint,
                      ),
                FontWeight.w400,
              ),
            ),
          ],
        );
      },
    ),
  );
}
