import 'pull_request_badge.dart';
import '../accounts/account_note.dart';
import '../shared/theme/prompt_style.dart';
import 'prompt_context.dart';

import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;

import 'package:harness/shared/theme/app_icons.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';

import 'package:flutter/services.dart';
import 'package:xterm/xterm.dart';

import '../browser/browser_panel.dart' show BrowserButton;
import '../clipboard/clipboard_unread.dart';
import '../clipboard/native_clipboard.dart';
import '../core/models.dart';
import '../core/runtime_model_name.dart';
import '../core/runtime_platform.dart';
import '../logging/app_log.dart';
import '../state/app_state.dart';
import '../state/workspace_chrome.dart';
import '../state/harness_activity.dart';
import '../state/model_start_watch.dart';
import '../state/sent_messages.dart' show SentLine;

import 'agent_drag.dart';
import 'box_chrome.dart';
import 'copied_chip.dart';
import 'rename_agent_dialog.dart';
import 'sent_message_line.dart';
import 'terminal_composer.dart';
import 'terminal_edit_actions.dart';
import '../shortcuts/app_keymap.dart';
import '../shortcuts/keymap.dart';
import 'terminal_find_bar.dart';
import '../terminal/program_copy.dart';
import '../terminal/terminal_search.dart';
import '../terminal/terminal_passage.dart';
import 'terminal_text_action.dart';
import '../terminal/terminal_snapshot.dart';
import '../terminal/terminal_binary.dart';
import '../terminal/terminal_copy_text.dart';
import '../terminal/terminal_text.dart';
import '../terminal/terminal_link_opener.dart';
import '../terminal/remote_media_download.dart';
import '../terminal/terminal_links.dart';
import '../terminal/terminal_session.dart';
import '../terminal/terminal_theme.dart';
import '../terminal/terminal_theme_store.dart';
import '../terminal/terminal_viewport.dart';
import '../shared/theme/app_theme.dart' as grid;
import '../shared/theme/workspace_bar_style.dart';
import '../theme/app_theme.dart';
import 'engine_identity.dart';
import 'finger_target.dart';
import 'harness_agent_control.dart';
import 'harness_agent_picker.dart';
import 'pane_menu.dart';
import 'workspace_bar_control.dart';
import '../agent_messages/pane_message_mark.dart';
import '../agent_messages/pane_shared_chips.dart';
import 'harness_activity_mark.dart';
import 'grid_model_picker.dart';
import 'pane_header_actions.dart';
import 'pane_share_badge.dart';
import 'pane_model_status.dart';
import 'pane_note.dart';

/// The pane header's own horizontal inset.
const double _stripPadding = 14;

/// A terminal pane's header: [compact] in the Swarm grid.
double terminalHeaderHeight({required bool compact}) => compact ? 38 : 46;

/// The rule under the header.
const double _headerRule = 1;

/// The terminal's inset inside its pane.
const kTerminalPadding = EdgeInsets.all(10);

/// What a terminal pane draws around its cells inside its rim: the header and
/// the rule under it above, and the terminal's own padding all round. The
/// grid's floor adds the cells to it, so a tile at the floor shows them all.
Size terminalChrome({required bool compact}) => Size(
  kTerminalPadding.horizontal,
  terminalHeaderHeight(compact: compact) +
      _headerRule +
      kTerminalPadding.vertical,
);

/// What sits in a header row beside a status: the engine mark (17) and its gap (10), the gap
/// before the status (8), and the gap and link badge after the row (8 + 18). The "Starting up…"
/// chip is never given more than the row's room less these.
const double _headerFurniture = 17 + 10 + 8 + 8 + 18;

typedef TerminalNotice = ({
  String label,
  String detail,
  IconData icon,

  /// A way out of what the notice describes, shown as the header's button —
  /// a machine that needs linking offers to ask for its password. Null where
  /// the state is merely reported and nothing here would fix it.
  String? actionLabel,
  VoidCallback? onAction,

  /// A second way out, offered on the band only ([banner]) — a machine asking
  /// for its password while this app's device list waits for a review.
  String? secondaryLabel,
  VoidCallback? onSecondary,

  /// Whether this one also earns a band above the terminal output.
  /// Startup and failure guidance needs to be read, not hovered.
  /// An offline machine is neither confusing nor rare, and a band on every one
  /// of those would cost rows in every tile.
  bool banner,

  /// Whether the output underneath is not live: it is veiled, and this
  /// notice's band lies over it rather than taking rows from it — a computer
  /// on its way back, whose terminal comes back the size it was.
  bool dimsScreen,
});

/// A [TerminalNotice] without spelling out the fields it does not have.
///
/// A record has no default values, so every caller of a five-field one has to
/// name all five — which is how widening this typedef broke eight untouched
/// call sites at once. This is the one place that knows the full shape.
TerminalNotice terminalNotice({
  required String label,
  required String detail,
  required IconData icon,
  String? actionLabel,
  VoidCallback? onAction,
  String? secondaryLabel,
  VoidCallback? onSecondary,
  bool banner = false,
  bool dimsScreen = false,
}) => (
  label: label,
  detail: detail,
  icon: icon,
  actionLabel: actionLabel,
  onAction: onAction,
  secondaryLabel: secondaryLabel,
  onSecondary: onSecondary,
  banner: banner,
  dimsScreen: dimsScreen,
);

/// What a person is told of [what] over the [limit] bytes it goes up in,
/// dropped on a pane (`PaneFileDrop`) or pasted into it alike.
String tooLargeToSend(String what, int limit) =>
    '$what is larger than ${(limit / (1024 * 1024)).toStringAsFixed(0)} MB';

/// What a person is told of a paste no frame carries, or a relay refused: the
/// owner's remote pane and a write guest's alike.
const pasteTooLong = 'The paste is too long to send.';

/// A browser on a phone or tablet, typing through its on-screen keyboard.
/// Those keyboards send no Backspace key, so the terminal detects deletes in
/// its input buffer instead ([TerminalView.deleteDetection]).
bool get isTouchBrowser =>
    kIsWeb &&
    (defaultTargetPlatform == TargetPlatform.android ||
        defaultTargetPlatform == TargetPlatform.iOS);

/// Safari (or any browser) on an iPhone or iPad.
bool get isIOSBrowser => kIsWeb && defaultTargetPlatform == TargetPlatform.iOS;

class TerminalPanel extends StatefulWidget {
  final AppNotifier notifier;
  final TerminalSession session;

  /// Takes this tile off the grid. Null when the terminal is the whole window,
  /// where there is nothing to close it back to.
  final VoidCallback? onClose;

  /// Opens the workspace's shared model picker for this exact pane.
  final VoidCallback? onOpenModels;

  /// Creates a new harness beside this exact pane.
  final VoidCallback? onSplitDown, onSplitRight;

  final VoidCallback? onDelete;

  final VoidCallback? onToggleZoom;
  final bool zoomed;

  /// This native terminal took the keyboard, so its grid tile becomes focused.
  final VoidCallback? onRendererFocus;

  /// Only the focused grid tile may claim keyboard focus on mount/rebuild.
  final bool focused;
  final bool visible;

  /// Hidden, and laid out at the size it is shown at: a row of a List tab
  /// that is not selected (#5144). Such a pane measures itself while hidden
  /// and keeps its pty at that size, so showing it resizes nothing. Any other
  /// hidden pane (a tab behind, a zoom) sits at the size it was last drawn
  /// at, so it measures nothing until it is shown.
  final bool hiddenAtShownSize;

  /// Coalesces streaming output for an unfocused tile without delaying input.
  final Duration? outputRepaintInterval;
  final Size? viewportSize;

  /// A shared terminal can move to another tab without being remounted.
  final (String, int)? paneLocation;
  final (int, int, int?)? layoutRequest;
  final bool compactHeader;

  /// The tile's own header strip — engine, title, status, pin, close — and
  /// whether it is built at all. False on the phone, where [PhoneHeader] already
  /// names the agent above this panel, there is no tile to pin, close or drag,
  /// and the pane takes the full remaining height (`phone/terminal_page.dart`
  /// in the mobile package). Find has no way in there — every
  /// [TerminalFindAction] caller lives in the desktop screens — so the row's
  /// Find overlay goes with it.
  final bool showHeader;
  final int focusRequest;

  /// Whether the navigation that focused or showed this tile was a person's
  /// gesture on this app (`AppNotifier.paneFocusByUser`). A device's — the
  /// dial turning, a question shown there — moves the keyboard here just the
  /// same, but never retakes a terminal another client holds.
  final bool focusByUser;

  /// Whether this tile's composer is showing, for a remote machine or a first-run draft.
  final bool composerVisible;

  /// It was shown for what came back of a message, not by the person ([TerminalPane.composerOpenedItself]).
  final bool composerOpenedItself;
  final String? firstTask;
  final VoidCallback? onFirstTaskSubmitted;
  final bool readOnly;

  /// A guest's pane of a harness shared with write permission (#5035). It is
  /// not one of this app's panes: Take control reopens this session alone,
  /// and nothing takes control by itself. It pastes as the owner's remote
  /// panes do, through its own daemon's relay; an image goes up as an upload,
  /// never as a bare Ctrl-V, which has the owner's agent read the owner's
  /// clipboard.
  final bool sharedGuest;
  final TerminalNotice? notice;

  /// Flips [composerVisible]. Null where there is no composer to toggle.
  final VoidCallback? onToggleComposer;

  /// Opens or closes the agent's Browser tile, from the header's globe. Null
  /// where Browser is not offered ([AppNotifier.offersBrowser]).
  final VoidCallback? onToggleBrowser;

  /// The globe is selected while the tile is open in this tab, and marked
  /// while the browser runs.
  final bool browserOpen, browserRunning;

  /// Lets the header be dragged to trade places with another tile. Null when
  /// this is the only tile — see [_TerminalHeader.paneDrag].
  final PaneDragHandle? paneDrag;

  /// Test seam for OS actions; normal panes use the platform launcher.
  final TerminalLinkOpener? linkOpener;
  final RemoteMediaDownloader? mediaDownloader;

  const TerminalPanel({
    super.key,
    required this.notifier,
    required this.session,
    required this.focused,
    this.visible = true,
    this.hiddenAtShownSize = false,
    this.outputRepaintInterval,
    this.viewportSize,
    this.paneLocation,
    this.layoutRequest,
    this.compactHeader = false,
    this.showHeader = true,
    this.focusRequest = 0,
    this.focusByUser = true,
    this.composerVisible = false,
    this.composerOpenedItself = false,
    this.firstTask,
    this.onFirstTaskSubmitted,
    this.readOnly = false,
    this.sharedGuest = false,
    this.notice,
    this.onToggleComposer,
    this.onToggleBrowser,
    this.browserOpen = false,
    this.browserRunning = false,
    this.onClose,
    this.onOpenModels,
    this.onSplitDown,
    this.onSplitRight,
    this.onDelete,
    this.onToggleZoom,
    this.zoomed = false,
    this.onRendererFocus,
    this.paneDrag,
    this.linkOpener,
    this.mediaDownloader,
  });

  /// How many panes' bands ([_ControlBanner]) that wait on a press are on
  /// screen. The window's corner yields to them (`AgentAlertBanners`): Add
  /// Phone's card stood over a lone pane's band, and a click on its Take
  /// control landed on the card (#5035). A band waits on a press; the card
  /// can wait for the band. One with nothing to press counts nowhere.
  static ValueListenable<int> get bandsOnScreen => _bandsOnScreen;
  static final _bandsOnScreen = ValueNotifier<int>(0);

  @override
  State<TerminalPanel> createState() => _TerminalPanelState();
}

class _TerminalPanelState extends State<TerminalPanel>
    with WidgetsBindingObserver
    implements
        TerminalViewport,
        TerminalPassageViewport,
        TerminalPassageSearchViewport,
        TerminalReadingViewport,
        TerminalLatestViewport,
        TerminalCopyViewport {
  static const _dialScale = 2.5;
  static const _dialStopVelocity = 40.0;
  static const _dialDecayPerSecond = 0.002;

  final TerminalController _controller = TerminalController();
  final ScrollController _scrollController = ScrollController(
    keepScrollOffset: false,
  );
  final FocusNode _focusNode = FocusNode();
  final FocusNode _composerFocus = FocusNode();
  final _findBarKey = GlobalKey<TerminalFindBarState>();
  TerminalSearch? _find;
  final Set<_ReadingBookmark> _readingBookmarks = {};
  _ReadingBookmark? _readingReturn;
  String _lastFindQuery = '';
  bool _lastFindCaseSensitive = false;
  CellAnchor? _lastFindAnchor;
  Buffer? _lastFindBuffer;
  TerminalHighlight? _findHighlight;
  Buffer? _findPaintedBuffer;
  BufferRangeLine? _findPaintedRange;
  Buffer? _findOriginBuffer;
  CellAnchor? _findOriginLine;
  double _findOriginFraction = 0;
  bool _findOriginAtEnd = false;
  bool _findRevealPending = false;
  late Terminal _viewTerminal;
  late GlobalKey<TerminalViewState> _terminalViewKey;
  Timer? _dialInertiaTimer;
  Timer? _cursorBlinkTimer;
  ValueListenable<TickerModeData>? _tickerMode;
  double _dialVelocity = 0;
  TerminalPassage? _passage;
  TerminalSearch? _passageSearch;
  TerminalHighlight? _passageHighlight;
  String? _passageId;
  int _passageRevision = 0;
  String? _passageStream;
  bool _passageRefreshPending = false;
  bool _cursorBlinkVisible = true;

  /// A view-only terminal, where the host labels pane states (the web): a
  /// lock is drawn where its cursor is, and the cursor is hidden. Audit S4.
  bool _cursorLocked = false;
  final _cursorLockKey = GlobalKey(debugLabel: 'terminal cursor lock');
  double _alternateScrollRemainder = 0;
  int? _lastInertiaMicros;
  late final TerminalLinkOpener _linkOpener;
  Offset? _linkPointerPosition;
  String? _hoveredLink;
  List<TerminalLinkSpan> _hoveredLinkSpans = const [];
  Rect? _hoveredLinkAnchor;
  final _linkUnderlineKey = GlobalKey();
  String? _pressedLink;
  bool _openingLink = false;
  bool _linkRefreshPending = false;
  // A clipboard gesture owns its key until release, even after copy clears
  // selection or modifiers change. A new down always starts a fresh gesture.
  final _clipboardKeys = <PhysicalKeyboardKey>{};

  // Copy on select (#5118). Only a person's mouse copies: a drag, or a second
  // or third click. A selection the app makes itself (Find, a restored
  // selection, select all) comes through no such press, so it never writes
  // the clipboard.
  PointerDownEvent? _selectPress;
  // How far the press has moved: past a mouse's pan slop, xterm drags.
  double _selectTravel = 0;
  bool _selectionChanged = false;
  // A Shift-press with a selection extends it (#6035): the selection it
  // found, to tell at release whether the extension changed it.
  BufferRange? _extending;
  // xterm has no triple-click (its third click clears the word), so the pane
  // counts clicks in a row as xterm counts its double: a press within the
  // slop of the last click, before its timer runs out.
  Offset? _lastClick;
  Timer? _clickTimer;
  int _clicks = 0;
  Offset? _copiedAt;
  Timer? _copiedTimer;

  /// The newest copy a program asked for while one was being written, or in
  /// [_programCopyPause] after it.
  String? _nextProgramCopy;
  bool _copyingForProgram = false;
  Timer? _programCopyPause;

  /// How the last program copy went, until a second passes with none: a
  /// program that copies in a loop is one line in the log.
  bool? _programCopyLogged;
  Timer? _programCopiesEnd;

  bool _followTail = true;
  TerminalStyle _terminalFont = terminalFontStore.value;
  bool _observingLinkModifiers = false;
  late final RemoteMediaDownloader _mediaDownloader;
  MediaDownloadCancellation? _previewCancellation;
  RemoteMediaProgress? _previewProgress;
  Object? _headerPresentation;
  Widget? _header;

  /// Opens this pane's model picker from outside its header — the model note's "Pick another".
  final GridModelPickerController _pickerController =
      GridModelPickerController();

  /// What this pane's "Starting up…" chip said at the last build, so a change for another agent's
  /// pane does not rebuild this one. See [ModelStartWatch].
  ModelStartPhase? _startPhase;

  /// The lines the notes hold under the header — see [_syncNoteLine].
  int _noteLines = 0;

  /// Set while the in-pane control banner is answering a keystroke that went
  /// nowhere (see [_nudgeControlBanner]); cleared by [_controlNudgeTimer].
  bool _controlNudged = false;
  int _controlNudge = 0;
  Timer? _controlNudgeTimer;

  /// Set when THIS pane asked for the stream back, so the banner can stay up
  /// through `opening` saying so. A first open, or a resync, is not that and
  /// shows nothing.
  bool _retakingControl = false;

  /// The status the last frame was built for. The grid normally rebuilds this
  /// panel on every session change, but the banner must not depend on that.
  TerminalSessionStatus? _builtStatus;

  /// Who held the watched terminal when the last frame was built, and whether
  /// they left: the band names them, and both change with no status change.
  (TerminalClientDescriptor?, bool)? _builtHolder;

  /// Whether the header said Not sent when it was built (#6196).
  bool _builtNotSent = false;
  bool _wasBlocked = false;

  @override
  void initState() {
    super.initState();
    _viewTerminal = widget.session.terminal;
    HardwareKeyboard.instance.addHandler(_onAnyKey);
    _viewTerminal.addListener(_scheduleLinkRefresh);
    _viewTerminal.addListener(_onPassageOutput);
    _scrollController.addListener(_onScrollChanged);
    _terminalViewKey = GlobalKey<TerminalViewState>();
    _linkOpener = widget.linkOpener ?? TerminalLinkOpener();
    _mediaDownloader = widget.mediaDownloader ?? RemoteMediaDownloader();
    _focusNode.addListener(_handleFocusChange);
    _composerFocus.addListener(_handleComposerFocusChange);
    _controller.addListener(_noteSelectionChange);
    WidgetsBinding.instance.addObserver(this);
    widget.session.attachViewport(this);
    widget.session.addListener(_onSessionChanged);
    widget.session.sent?.addListener(_onSentChanged);
    widget.session.remoteCursorVisibility.addListener(_syncCursorBlink);
    widget.session.pastesTooLong.addListener(_onPasteTooLong);
    terminalFontStore.addListener(_onFontChanged);
    // Colours repaint the view in place — no relayout, no resize frame — but
    // they still need a rebuild to reach it, and this widget reads the store
    // directly rather than through a builder.
    terminalThemeStore.addListener(_onFontChanged);
    widget.notifier.modelStarts.addListener(_onModelStartsChanged);
    _startPhase = _startPhaseNow();
    _noteLines = _notesNow();
    _afterTerminalMounted();
  }

  ModelStartPhase? _startPhaseNow() => widget.notifier.modelStarts.phaseOf(
    widget.session.machineId,
    widget.session.agentId,
  );

  /// The chip is driven by timers and turn events, neither of which rebuilds the pane grid — so
  /// the pane listens for it itself, and rebuilds only when ITS phase moved.
  void _onModelStartsChanged() {
    if (!mounted) return;
    final phase = _startPhaseNow();
    if (phase == _startPhase) return;
    setState(() => _startPhase = phase);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _updateTickerMode();
  }

  @override
  void activate() {
    super.activate();
    _updateTickerMode();
  }

  @override
  void deactivate() {
    _stopCursorBlink();
    super.deactivate();
  }

  /// Shown and not muted by a [TickerMode] above it. A shown pane that is
  /// muted (a tile culled out of view, #5612; a terminal under its shared
  /// tab's Comments) is laid out at the size it is shown at and draws nothing,
  /// as one hidden at its shown size.
  bool get _onScreen => widget.visible && (_tickerMode?.value.enabled ?? false);

  void _updateTickerMode() {
    final mode = TickerMode.getValuesNotifier(context);
    if (!identical(mode, _tickerMode)) {
      _tickerMode?.removeListener(_syncCursorBlink);
      _tickerMode = mode..addListener(_syncCursorBlink);
    }
    _syncCursorBlink();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    _syncCursorBlink();
    // ⚠️ **The window coming forward is NOT a retake.** It used to be: the tile
    // the person left focused took its stream back on every `inactive →
    // resumed`, on the reading that somebody had returned to the app. But the
    // window comes forward for things nobody did to a pane — ⌘-Tab to read
    // something, a notification, a screen waking, another app handing focus
    // back — and every one of them pulled the terminal off the phone the
    // person was actually typing into. Measured 2026-09-22: a phone holding
    // one agent lost it 13s later to a window that was never touched, over and
    // over.
    //
    // Taking control is a gesture AIMED at a pane now: a click in it, ⏎ on its
    // band, its button, or a focus move (⌘1–9, ⌘]). Coming back to the window
    // and typing costs one ⏎, which is what the band promises anyway.
  }

  @override
  void didUpdateWidget(TerminalPanel oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (!identical(oldWidget.notifier, widget.notifier)) {
      oldWidget.notifier.modelStarts.removeListener(_onModelStartsChanged);
      widget.notifier.modelStarts.addListener(_onModelStartsChanged);
    }
    _startPhase = _startPhaseNow();
    _syncNoteLine();
    if (!identical(oldWidget.session, widget.session)) {
      _closePassage(rebuild: false);
      _closeFind(restore: false, focus: false, rebuild: false);
      _clearLastFind();
      _lastFindQuery = '';
      _previewCancellation?.cancel();
      _previewProgress = null;
      oldWidget.session.setCursorBlinkPhase(true);
      oldWidget.session.removeListener(_onSessionChanged);
      oldWidget.session.sent?.removeListener(_onSentChanged);
      oldWidget.session.remoteCursorVisibility.removeListener(_syncCursorBlink);
      oldWidget.session.pastesTooLong.removeListener(_onPasteTooLong);
      oldWidget.session.detachViewport(this);
      _nextProgramCopy = null;
      widget.session.attachViewport(this);
      widget.session.addListener(_onSessionChanged);
      widget.session.sent?.addListener(_onSentChanged);
      widget.session.remoteCursorVisibility.addListener(_syncCursorBlink);
      widget.session.pastesTooLong.addListener(_onPasteTooLong);
      _composerFocusPending = false;
      _cancelDialInertia();
      _controller.clearSelection();
      _viewTerminal.removeListener(_scheduleLinkRefresh);
      _viewTerminal.removeListener(_onPassageOutput);
      _viewTerminal = widget.session.terminal;
      _viewTerminal.addListener(_scheduleLinkRefresh);
      _viewTerminal.addListener(_onPassageOutput);
      _pressedLink = null;
      _hoveredLink = null;
      _hoveredLinkSpans = const [];
      _observeLinkModifiers(false);
      _terminalViewKey = GlobalKey<TerminalViewState>();
      _followTail = true;
      _cursorBlinkVisible = true;
      widget.session.setCursorBlinkPhase(true);
      _afterTerminalMounted();
    }
    if (oldWidget.visible && !widget.visible) {
      _closePassage(rebuild: false);
      _rememberFollowTail();
      _focusNode.unfocus();
      _composerFocus.unfocus();
      _cancelDialInertia();
      _linkPointerPosition = null;
      _hoveredLink = null;
      _hoveredLinkSpans = const [];
      _pressedLink = null;
      _observeLinkModifiers(false);
    }
    if (widget.visible &&
        (!oldWidget.visible || oldWidget.paneLocation != widget.paneLocation)) {
      // Device navigation is also a reading gesture. A retained pane keeps
      // its place; a pane already following output still shows the latest.
      _afterTerminalMounted(scrollToEnd: widget.focusByUser || _followTail);
    }
    // Shown again (a tab switched to, a zoom undone) while it is the tile the
    // person left focused: they are back on it — unless a device switched the
    // tab, which is nobody being back anywhere.
    if (widget.visible &&
        !oldWidget.visible &&
        widget.focused &&
        widget.focusByUser) {
      _autoTakeControlAfterBuild();
    }
    if (oldWidget.viewportSize != widget.viewportSize ||
        oldWidget.layoutRequest != widget.layoutRequest) {
      // Geometry can change while a resize handle or another control owns
      // the keyboard. Refresh the viewport without claiming input ownership.
      _afterTerminalMounted(claimFocus: false);
    }
    // Hidden at its shown size from now on. One hidden until now (its List
    // tab behind, a zoom) measured nothing and may have missed a font change
    // or a window resize. Where it was reading stays as it was.
    if (widget.hiddenAtShownSize && !oldWidget.hiddenAtShownSize) {
      _afterTerminalMounted(claimFocus: false, scrollToEnd: false);
    }
    if (widget.focused &&
        (!oldWidget.focused || oldWidget.focusRequest != widget.focusRequest)) {
      _claimFocusAfterFrame();
      // ⌘1–9, ⌘], an attention jump, a click: the person chose this tile.
      // The dial choosing it is not that — the keyboard still lands here, the
      // stream stays with whoever has it (see `AppNotifier.paneFocusByUser`).
      if (widget.focusByUser) _autoTakeControlAfterBuild();
    }
    // Showing or hiding the box changes how many rows the terminal has. Re-measure so the remote
    // grid is resized to what is actually on screen.
    if (oldWidget.composerVisible != widget.composerVisible) {
      // One that opens by itself leaves the keyboard and what is being read where the person has them.
      _afterTerminalMounted(
        claimFocus: !widget.composerOpenedItself,
        scrollToEnd: !widget.composerOpenedItself,
      );
    }
    if (oldWidget.focused && !widget.focused) _closePassage(rebuild: false);
    _syncCursorBlink();
  }

  @override
  void dispose() {
    HardwareKeyboard.instance.removeHandler(_onAnyKey);
    for (final bookmark in _readingBookmarks.toList()) {
      bookmark.release();
    }
    _readingReturn?.release();
    _closePassage(rebuild: false);
    _closeFind(restore: false, focus: false, rebuild: false);
    _clearLastFind();
    WidgetsBinding.instance.removeObserver(this);
    _tickerMode?.removeListener(_syncCursorBlink);
    _previewCancellation?.cancel();
    _viewTerminal.removeListener(_scheduleLinkRefresh);
    _viewTerminal.removeListener(_onPassageOutput);
    _scrollController.removeListener(_onScrollChanged);
    _observeLinkModifiers(false);
    widget.session.setCursorBlinkPhase(true);
    widget.session.removeListener(_onSessionChanged);
    widget.session.sent?.removeListener(_onSentChanged);
    widget.session.remoteCursorVisibility.removeListener(_syncCursorBlink);
    widget.session.pastesTooLong.removeListener(_onPasteTooLong);
    widget.session.detachViewport(this);
    terminalFontStore.removeListener(_onFontChanged);
    terminalThemeStore.removeListener(_onFontChanged);
    widget.notifier.modelStarts.removeListener(_onModelStartsChanged);
    _pickerController.dispose();
    _cancelDialInertia();
    _cursorBlinkTimer?.cancel();
    _controlNudgeTimer?.cancel();
    _clickTimer?.cancel();
    _programCopyPause?.cancel();
    _programCopiesEnd?.cancel();
    _copiedTimer?.cancel();
    _focusNode.removeListener(_handleFocusChange);
    _composerFocus.removeListener(_handleComposerFocusChange);
    _controller.dispose();
    _scrollController.dispose();
    _focusNode.dispose();
    _composerFocus.dispose();
    super.dispose();
  }

  /// Whether this pane shows the composer.
  ///
  /// Only a machine reached over the network charges a round trip per keystroke, so only it gets
  /// the box — typing into a local pane already costs well under a millisecond and it would be
  /// dead weight across the bottom. A local pane shows it only for a first task, or for what came
  /// back of one ([_sentNow]).
  ///
  /// The test is `isLocalMachine`, NOT `isRemote`: the app only ever lists machines whose authMode
  /// is `remote` (see the filter in `_loadMachines`), so `isRemote` is true for every pane,
  /// including this very computer. What separates them is whether the machine's computerId is this
  /// one, which is what puts it on the loopback transport.
  bool get _showsComposer {
    return (!_onThisComputer ||
            widget.firstTask != null ||
            _sentNow().needsBox) &&
        widget.composerVisible;
  }

  bool get _onThisComputer =>
      widget.notifier.stateOf(widget.session.machineId)?.isLocalMachine == true;

  /// What became of the messages sent to this agent, as the last frame showed it.
  ({SentLine? line, bool needsBox}) _builtSent = (line: null, needsBox: false);

  /// The line under the terminal, and whether a pane with no box of its own shows one: for text that came back or is
  /// left in the agent's prompt, and for as long as anything is written in it.
  ({SentLine? line, bool needsBox}) _sentNow() {
    final TerminalSession(:sent, :machineId, :agentId) = widget.session;
    return (
      line: sent?.line(machineId, agentId),
      needsBox:
          sent != null &&
          _onThisComputer &&
          (sent.needsBox(machineId, agentId) ||
              sent.box(machineId, agentId).isNotEmpty),
    );
  }

  void _onSentChanged() {
    if (!mounted || _sentNow() == _builtSent) return;
    setState(() {});
    // The line and the box take rows from the terminal. The keyboard stays where the person has it, unless that is a box
    // that goes.
    _afterTerminalMounted(
      claimFocus: _composerFocus.hasFocus && !_showsComposer,
      scrollToEnd: false,
    );
  }

  /// The composer refuses focus while it is disabled, which it is until the stream goes live. When
  /// a selection lands on a still-attaching agent, the claim is parked here and made again from
  /// [_onSessionChanged] the moment it starts accepting input.
  bool _composerFocusPending = false;

  void _onPasteTooLong() {
    if (!mounted) return;
    ScaffoldMessenger.maybeOf(context)
        ?.showSnackBar(const SnackBar(content: Text(pasteTooLong)));
  }

  void _onSessionChanged() {
    if (!mounted) return;
    _syncCursorBlink();
    if (_controlNudged && !_inputBlocked) {
      _controlNudgeTimer?.cancel();
      _controlNudgeTimer = null;
      setState(() => _controlNudged = false);
    }
    if (_retakingControl &&
        widget.session.status != TerminalSessionStatus.opening) {
      setState(() => _retakingControl = false);
    } else if (_builtStatus != widget.session.status ||
        _builtHolder != (widget.session.heldBy, widget.session.holderLeft) ||
        _builtNotSent != widget.session.inputNotSent) {
      setState(() {});
    }
    // The band promises ⏎, so the focused tile puts the keyboard in its
    // terminal the moment the stream is lost: a composer being disabled drops
    // it on the floor, and a pane reached by mouse may never have held it —
    // either way the focused tile would be the one place ⏎ did nothing.
    // Only when the keyboard is this pane's or nobody's, though: a person
    // mid-word in the command dock or a rename field keeps it, and the band's
    // text is there to click when they come back.
    if (_inputBlocked &&
        !_wasBlocked &&
        widget.focused &&
        widget.visible &&
        _keyboardIsOursOrIdle) {
      _claimFocusAfterFrame();
    }
    // Retaken from outside this tile (another tile's gesture, through
    // `retakeTakenOverPanes`): keep the band up through the handshake exactly
    // as this tile's own ⏎ would, rather than dropping it a beat early.
    if (_wasBlocked &&
        !_retakingControl &&
        !widget.session.rewatching &&
        widget.session.status == TerminalSessionStatus.opening) {
      setState(() => _retakingControl = true);
    }
    _wasBlocked = _inputBlocked;
    // A pane can open BEFORE its screen exists: over the relay it mounts empty
    // and the retained scrollback is replayed a moment later, so the jump in
    // `_afterTerminalMounted` lands on nothing and the screen then fills in
    // above the reader. xterm does not close this — its own `_scrollToBottom`
    // answers typing and the keyboard opening, never new output.
    //
    // Gated on [_followTail], which is kept as "the view is showing its end",
    // so a pane the reader has scrolled up in — or one restored to a saved
    // position — is not at the end, and is never followed.
    // On screen only. A parked pane holds the offset it was left at while
    // output arrives behind it — `swarm_screen_test` pins that — and comes
    // back to the end through `_afterTerminalMounted`, which is where
    // returning is handled. A muted one lays out nothing to jump to: its
    // renderer catches up when it is painted again.
    if (_followTail && _onScreen) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted || !_onScreen) return;
        if (!_followTail || !_scrollController.hasClients) return;
        final position = _scrollController.position;
        if (position.pixels != position.maxScrollExtent) {
          position.jumpTo(position.maxScrollExtent);
        }
      });
    }
    if (!_composerFocusPending) return;
    if (!widget.focused || !_showsComposer) {
      _composerFocusPending = false;
      return;
    }
    if (widget.readOnly || !widget.session.acceptsInput) return;
    _composerFocusPending = false;
    // Deferred a frame on purpose. This panel registers its session listener before the composer
    // registers its own (a parent's initState runs first), so at this instant the field is still
    // built as disabled — and a disabled field REFUSES focus. Claiming after the frame the
    // composer rebuilds in is what makes the claim actually land.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!_canClaimInput || !widget.focused || !_showsComposer) return;
      if (widget.readOnly || !widget.session.acceptsInput) return;
      _composerFocus.requestFocus();
    });
  }

  /// The vendored renderer already treats a changed `textStyle` as a full re-layout — see
  /// `RenderTerminal.textStyle`'s setter — which recomputes cols/rows from the new cell size and
  /// resizes the remote session automatically. This just needs to get the new value into `build()`.
  void _onFontChanged() {
    if (!mounted) return;
    if (_terminalFont != terminalFontStore.value) {
      _terminalFont = terminalFontStore.value;
      _afterTerminalMounted(claimFocus: false);
    }
    setState(() {});
  }

  void _syncTerminal(Terminal terminal) {
    if (identical(_viewTerminal, terminal)) return;
    _closePassage(rebuild: false);

    final previous = _viewTerminal.buffer;
    final next = terminal.buffer;
    final render = _laidOutTerminalView()?.renderTerminal;
    final lineHeight = render?.lineHeight;
    final position = _scrollController.hasClients
        ? _scrollController.position
        : null;
    final viewportRow = position != null && lineHeight != null
        ? (position.pixels / lineHeight).floor()
        : null;
    final viewportFraction = position != null && lineHeight != null
        ? position.pixels / lineHeight - viewportRow!
        : 0.0;
    final atEnd = _followTail || position == null;
    final originRow = _findOriginLine?.attached == true
        ? _findOriginLine!.y
        : null;
    final originFraction = _findOriginFraction;
    final originAtEnd = _findOriginAtEnd;
    final match =
        _find?.match?.begin ??
        (_lastFindAnchor?.attached == true ? _lastFindAnchor!.offset : null);
    final selection = _controller.selection;
    final selectedText = selection == null ? null : previous.getText(selection);
    final locations = remapTerminalRows(previous, next, [
      if (!atEnd) ?viewportRow,
      ?originRow,
      ?match?.y,
      ?selection?.begin.y,
      ?selection?.end.y,
    ]);
    int row(int old) => locations[old] ?? old.clamp(0, next.lines.length - 1);
    CellOffset location(CellOffset old) =>
        CellOffset(old.x.clamp(0, terminal.viewWidth - 1), row(old.y));
    final wasFinding = _find != null;
    // A screen refresh replaces the search model in place. Keep its editor's
    // input connection (and any active composition) if it owns the keyboard.
    _closeFind(
      restore: false,
      focus: false,
      rebuild: false,
      releaseFocus: false,
    );
    _clearLastFind();
    // Selection anchors belong to a specific circular buffer. Detach them
    // before the TerminalView starts laying out the replacement terminal.
    _controller.clearSelection();
    _viewTerminal.removeListener(_scheduleLinkRefresh);
    _viewTerminal.removeListener(_onPassageOutput);
    _viewTerminal = terminal;
    _viewTerminal.addListener(_scheduleLinkRefresh);
    _viewTerminal.addListener(_onPassageOutput);
    _pressedLink = null;
    _hoveredLink = null;
    _hoveredLinkSpans = const [];
    _observeLinkModifiers(false);
    _cancelDialInertia();
    _alternateScrollRemainder = 0;
    _cursorBlinkVisible = true;
    widget.session.setCursorBlinkPhase(true);
    if (position != null &&
        lineHeight != null &&
        !atEnd &&
        viewportRow != null) {
      // Correct before the retained renderer lays out the replacement, so its
      // first frame already shows the reader's location without a scroll flash.
      position.correctPixels(
        (row(viewportRow) + viewportFraction) * lineHeight,
      );
    }
    if (match != null) {
      _lastFindBuffer = next;
      _lastFindAnchor = next.createAnchorFromOffset(location(match));
    }
    if (selection != null &&
        locations.containsKey(selection.begin.y) &&
        locations.containsKey(selection.end.y)) {
      final range = selection is BufferRangeBlock
          ? BufferRangeBlock(location(selection.begin), location(selection.end))
          : BufferRangeLine(location(selection.begin), location(selection.end));
      if (next.getText(range) == selectedText) {
        _controller.setSelection(
          next.createAnchorFromOffset(range.begin),
          next.createAnchorFromOffset(range.end),
        );
      }
    }
    if (wasFinding) {
      _findOriginBuffer = next;
      _findOriginAtEnd = originAtEnd;
      _findOriginFraction = originFraction;
      if (originRow != null) {
        _findOriginLine = next.createAnchor(0, row(originRow));
      }
      _findRevealPending = true;
      _find = TerminalSearch(
        terminal,
        origin: match == null ? null : location(match),
      )..addListener(_onFindChanged);
      _find!.setQuery(_lastFindQuery, caseSensitive: _lastFindCaseSensitive);
    }
    _followTail = atEnd;
    // Resizes and resyncs are output updates, not requests to enter this pane.
    // Its retained renderer/editor keeps its current focus; a palette or
    // other control must keep any keyboard ownership it already has.
    _afterTerminalMounted(scrollToEnd: atEnd, claimFocus: false);
  }

  /// Typing in the composer focuses the tile, exactly like clicking into the terminal does.
  void _handleComposerFocusChange() {
    if (_composerFocus.hasFocus) {
      widget.onRendererFocus?.call();
    }
  }

  void _handleFocusChange() {
    _clipboardKeys.removeWhere(
      (key) => !HardwareKeyboard.instance.physicalKeysPressed.contains(key),
    );
    _syncCursorBlink();
    if (_focusNode.hasFocus) {
      widget.onRendererFocus?.call();
    }
  }

  /// Re-establishes the native text-input connection on pane activation.
  ///
  /// Replacing an agent remounts TerminalView but deliberately keeps this
  /// FocusNode. A plain requestFocus is a no-op when that node already owns
  /// focus, leaving macOS without a TextInputConnection until the user clicks
  /// the terminal. TerminalView.requestKeyboard handles both cases: it moves
  /// focus when needed, or opens the connection immediately when focus stayed
  /// on this tile. That is essential for ordinary keys and IMEs alike.
  bool _claimFocus(TerminalViewState view, {bool navigating = false}) {
    if (!_canClaimInput ||
        (!navigating && (!widget.focused || !widget.visible))) {
      return false;
    }
    if (_find != null) {
      final bar = _findBarKey.currentState;
      if (bar == null) return false;
      bar.focusSearch(selectAll: false);
      return true;
    }
    // On a remote pane the box gets the caret, not the terminal. Landing in the terminal would
    // hand the user the per-keystroke path by default — the exact cost the box exists to avoid.
    // Except while the pane has lost control: the box is being disabled (it
    // may still hold focus this frame, and drops it on the next) and the
    // terminal is where ⏎ takes control back (see [_onTerminalKey]), so the
    // keyboard is moved there rather than left to fall to the route.
    if (_composerFocus.hasFocus && !_inputBlocked) return true;
    if (_showsComposer && !widget.readOnly && !_inputBlocked) {
      if (widget.session.acceptsInput && _composerFocus.canRequestFocus) {
        _composerFocus.requestFocus();
        return true;
      }
      _composerFocusPending = true;
      return false;
    }
    view.requestKeyboard();
    return true;
  }

  /// Whether pulling focus into the terminal would take it from nobody: the
  /// keyboard is already in this pane (terminal or composer) or has fallen
  /// back to a scope with no field under it.
  bool get _keyboardIsOursOrIdle {
    final primary = FocusManager.instance.primaryFocus;
    return primary == null ||
        primary is FocusScopeNode ||
        identical(primary, _focusNode) ||
        identical(primary, _composerFocus);
  }

  /// Another client took the stream ([TerminalSessionStatus.takenOver]) and
  /// only a person can take it back. That state alone: `closed`/`error` are
  /// usually a beat long — the app reattaches them itself
  /// (`_paneNeedsAttach`) — and a band that flashes up for those frames is
  /// noise, where a taken-over pane stays taken over until somebody acts.
  /// Unavailable/read-only panes cannot take control. A writable startup
  /// notice must still allow it: setup prompts need a controlling client.
  bool get _inputBlocked =>
      !widget.readOnly &&
      !widget.session.readOnly &&
      // A watcher is the same situation seen from the other side: this window
      // has the output but another client has the terminal, and the band's
      // button is how a person here asks for it. Reopening to watch after a
      // takeover is the same pane between two answers: the band stays up.
      (widget.session.watching ||
          widget.session.rewatching ||
          widget.session.status == TerminalSessionStatus.takenOver);

  /// Retakes the stream, the same path as the header chip: `selectAgent` on a
  /// dead pane is `reopen()`, and a repeat while it is already `opening` only
  /// re-focuses the tile, so a held ⏎ sends one `terminal_open`.
  ///
  /// Every caller is a person acting on this app (⏎, the band's button, the
  /// header chip, [_autoTakeControl]), so every other tile the same client
  /// took comes back with this one — one gesture, the whole app. This tile is
  /// left to its own `selectAgent`, which takes it: the app-wide retake only
  /// asks for a tile nobody named, and its open would go out first (#5358).
  /// A guest's shared pane is not one of the app's tiles: it takes its own
  /// stream only.
  Future<void> _takeControl() async {
    final session = widget.session;
    if (_inputBlocked && !_retakingControl) {
      setState(() => _retakingControl = true);
    }
    if (widget.sharedGuest) {
      await session.reopen(force: true);
    } else {
      unawaited(widget.notifier.retakeTakenOverPanes(except: session));
      // `takeControl`: the one way a pane a guest holds is taken back.
      await widget.notifier.selectAgent(
        session.machineId,
        session.agentId,
        takeControl: true,
      );
    }
    // `selectAgent` declines quietly when the pane cannot be attached (machine
    // gone offline meanwhile, agent withdrawn). No status change means no
    // listener call, so the flag is taken back here rather than left armed
    // for an `opening` this pane never asked for.
    if (mounted &&
        _retakingControl &&
        identical(widget.session, session) &&
        session.status != TerminalSessionStatus.opening) {
      setState(() => _retakingControl = false);
    }
  }

  /// A person came back to this app, at this pane. Every stream another
  /// client took from the app comes back — this tile through its own path
  /// (which keeps its band up as "Taking control…"), the rest through
  /// `retakeTakenOverPanes` — whether or not THIS tile was one of them: a
  /// click into a pane that is working fine is still the person being here.
  /// The band stays for what this cannot cover (an attach the daemon declines).
  ///
  /// ⚠️ Only ever from a USER gesture — a click, a key that focused the tile, a
  /// tab switched to — never from a session or focus-node callback. Those fire
  /// on BOTH ends of a takeover: this app's pane pulls the keyboard into its
  /// terminal the moment it loses the stream (`_onSessionChanged`), and a
  /// retake on that would have two apps trading the one stream forever. Nor
  /// from the window coming to the front (`didChangeAppLifecycleState`).
  ///
  /// A guest's shared pane, and a pane a guest holds or just took
  /// (`rewatching`), are taken only by a [click] in them: it is aimed at that
  /// pane, and share write behaves like taking control across one's own
  /// computers (#5082). Focus that is not a click (⌘1–9, a tab switched to)
  /// takes nothing there. A guest's shared pane is not one of the app's
  /// tiles, so a click while the guest holds it takes nothing else either.
  ///
  /// A pane another client took without saying who may be a guest's too, so
  /// it is likewise forced only by a [click] in it: focus that is not a click
  /// asks for it politely, with the app's other taken panes, and the answer
  /// decides (`retakeTakenOverPanes`, #5358).
  void _autoTakeControl({bool click = false}) {
    if (!mounted || !widget.visible) return;
    final session = widget.session;
    if (!click &&
        (widget.sharedGuest || session.heldByGuest || session.rewatching)) {
      return;
    }
    if (_inputBlocked && (click || !session.takenByUnknown)) {
      unawaited(_takeControl());
    } else if (!widget.sharedGuest) {
      unawaited(widget.notifier.retakeTakenOverPanes());
    }
  }

  /// The band's Take control button. A press on it is the button's own: the
  /// body's Listener leaves it, so one press is one take — a second would arm
  /// a claim the first already spent (a link lost mid-open would carry it
  /// into the redial).
  final _takeControlButton = GlobalKey();

  bool _onTakeControlButton(Offset position) {
    final box = _takeControlButton.currentContext?.findRenderObject();
    return box is RenderBox &&
        box.hasSize &&
        box.size.contains(box.globalToLocal(position));
  }

  /// [_autoTakeControl] from `didUpdateWidget`, which runs inside the build:
  /// a reopen notifies the session's listeners at once, and a `setState` from
  /// there is the "called during build" error the crash log was full of.
  /// Deferred one frame, the retake lands on a built tree.
  void _autoTakeControlAfterBuild() {
    final session = widget.session;
    final request = widget.focusRequest;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted ||
          !widget.focused ||
          !widget.focusByUser ||
          widget.focusRequest != request ||
          !identical(widget.session, session)) {
        return;
      }
      _autoTakeControl();
    });
  }

  /// A keystroke was typed into a pane that cannot take it. Flash the banner
  /// and say so for a moment, rather than letting the key vanish in silence.
  void _nudgeControlBanner() {
    if (!mounted) return;
    _controlNudgeTimer?.cancel();
    _controlNudgeTimer = Timer(const Duration(seconds: 2), () {
      _controlNudgeTimer = null;
      if (mounted) setState(() => _controlNudged = false);
    });
    setState(() {
      _controlNudged = true;
      _controlNudge++;
    });
  }

  bool get _canClaimInput =>
      mounted &&
      _focusNode.canRequestFocus &&
      ModalRoute.of(context)?.isCurrent != false;

  @override
  void sendHeld() => _terminalViewKey.currentState?.sendHeld();

  @override
  bool focusInput() {
    // The model has already selected this retained view, but widget visibility
    // and focus flags will not catch up until the canvas's next frame.
    // While a closed tab has left the keyboard on the tab strip, no restore
    // path — a dialog or picker closing — hands it to a terminal instead.
    if (!_canClaimInput ||
        widget.notifier.tabStripFocused ||
        !identical(widget.notifier.focusedPane?.session, widget.session)) {
      return false;
    }
    final view = _laidOutTerminalView();
    if (view == null) return false;
    return _claimFocus(view, navigating: true);
  }

  void _claimFocusAfterFrame() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final view = _laidOutTerminalView();
      if (view != null) _claimFocus(view);
    });
  }

  /// Retaining a renderer must not retain a polling loop. Only the focused,
  /// interactive terminal in the active window needs a cursor clock. Observe
  /// ticker mode without rebuilding the subtree when a route covers it.
  void _syncCursorBlink() {
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    final findEnabled =
        mounted &&
        widget.visible &&
        (_tickerMode?.value.enabled ?? false) &&
        (lifecycle == null || lifecycle == AppLifecycleState.resumed);
    _find?.setEnabled(findEnabled);
    if (!findEnabled) _clearFindHighlight();
    final enabled =
        mounted &&
        widget.visible &&
        !widget.readOnly &&
        _focusNode.hasFocus &&
        widget.session.acceptsInput &&
        widget.session.remoteCursorVisibility.value &&
        (_tickerMode?.value.enabled ?? false) &&
        (lifecycle == null || lifecycle == AppLifecycleState.resumed);
    if (!enabled) {
      _stopCursorBlink();
      return;
    }
    _cursorBlinkTimer ??= Timer.periodic(
      const Duration(milliseconds: 500),
      (_) => _setCursorBlinkVisible(!_cursorBlinkVisible),
    );
  }

  void _stopCursorBlink() {
    _cursorBlinkTimer?.cancel();
    _cursorBlinkTimer = null;
    _setCursorBlinkVisible(!_cursorLocked);
  }

  /// Follows [_cursorLocked] to what the session is now; read in build, where
  /// the host's chrome can be.
  void _syncCursorLock(bool locked) {
    if (locked) {
      _cursorLocked = true;
      _stopCursorBlink();
      // On every build, not only when the lock comes: a keyframe (a reopen or
      // a resync) brings a new emulator and resets the session's blink phase,
      // which would show the cursor again under the lock.
      if (widget.session.setCursorBlinkPhase(false)) _repaintTerminalCursor();
      return;
    }
    if (!_cursorLocked) return;
    _cursorLocked = false;
    _setCursorBlinkVisible(true);
  }

  void _setCursorBlinkVisible(bool visible) {
    if (visible == _cursorBlinkVisible) return;
    _cursorBlinkVisible = visible;
    if (widget.session.setCursorBlinkPhase(visible)) {
      _repaintTerminalCursor();
    }
  }

  void _repaintTerminalCursor() {
    _laidOutTerminalView()?.renderTerminal.markNeedsPaint();
  }

  /// The terminal view, but only once its render object can be read.
  ///
  /// `currentState?.renderTerminal` reads as null-safe and is not: the `?.`
  /// answers "is the State there", while the getter behind it is
  /// `_viewportKey.currentContext!.findRenderObject()`. Three call sites here
  /// relied on that misreading, one of them a timer that keeps ticking while a
  /// keyframe swaps the emulator underneath it.
  ///
  /// Insurance, NOT a diagnosis. The app has been crashing with exactly the
  /// error this bang produces, and the obvious theory — that the viewport is
  /// built during layout, leaving a window where the State exists and the
  /// context does not — was tested and is FALSE: the library builds it inside
  /// `Scrollable.viewportBuilder`, which runs during build, so the context is
  /// there as soon as the State is. Whatever is actually throwing has not been
  /// found yet; see the trace written by TerminalSession on a renderer fault.
  /// This only makes sure these three sites are not the ones that do it.
  TerminalViewState? _laidOutTerminalView() {
    final state = _terminalViewKey.currentState;
    if (state == null) return null;
    try {
      state.renderTerminal;
      return state;
    } catch (_) {
      return null;
    }
  }

  void _afterTerminalMounted({
    bool clearSelection = false,
    bool scrollToEnd = true,
    bool claimFocus = true,
    int retries = 2,
  }) {
    // A deliberate device return preserves reading through visibility/layout
    // callbacks which ordinarily reveal the newest terminal output.
    scrollToEnd = scrollToEnd && _readingReturn == null;
    // Request alignment before this frame's layout, so even a retained pane's
    // first visible paint uses its new size. Keep Find's explicit location.
    if (scrollToEnd && _find == null) {
      _cancelDialInertia();
      _followTail = true;
      _laidOutTerminalView()?.scrollToBottom();
    }
    WidgetsBinding.instance.addPostFrameCallback((_) {
      // Any other hidden pane is laid out at a stale size: measuring it would
      // resize its pty to that size, and again when it is shown.
      if (!mounted || (!widget.visible && !widget.hiddenAtShownSize)) return;
      if (clearSelection && widget.visible) _controller.clearSelection();
      final view = _laidOutTerminalView();
      if (view == null) {
        if (retries > 0) {
          _afterTerminalMounted(
            clearSelection: clearSelection,
            scrollToEnd: scrollToEnd,
            claimFocus: claimFocus,
            retries: retries - 1,
          );
        }
        return;
      }
      final renderTerminal = view.renderTerminal;
      final cellSize = renderTerminal.cellSize;
      final renderSize = renderTerminal.size;
      if (cellSize.width > 0 && cellSize.height > 0) {
        // As the renderer counts them: its rows leave out the window's
        // padding, which it reads from the same MediaQuery.
        final cols = renderSize.width ~/ cellSize.width;
        final rows =
            (renderSize.height - MediaQuery.paddingOf(context).vertical) ~/
            cellSize.height;
        widget.session.reportViewport(cols, rows);
        // Hidden or muted here means laid out at its shown size, but its
        // renderer reports nothing then: it takes that size here, so showing
        // it resizes no pty (a reconnect's keyframe restores the measured
        // size above, so that keeps it too).
        if (!_onScreen) widget.session.resize(cols, rows);
      }
      if (!widget.visible) return;
      if (scrollToEnd && _followTail && _find == null) {
        view.scrollToBottom();
      }
      final returning = _readingReturn;
      if (returning != null) {
        _readingReturn = null;
        if (returning.valid && _scrollController.hasClients) {
          final position = _scrollController.position;
          _followTail = returning.followTail;
          position.jumpTo(
            (returning.followTail
                    ? position.maxScrollExtent
                    : (returning.anchor.y + returning.fraction) *
                          renderTerminal.lineHeight)
                .clamp(position.minScrollExtent, position.maxScrollExtent),
          );
        }
        returning.release();
      }
      // Never over the composer: a rebuild that re-focuses this tile while someone is typing into
      // the box would pull the caret out from under them mid-sentence.
      if (claimFocus) _claimFocus(view);
      if (_find != null) _onFindChanged();
      if (_linkPointerPosition != null) _hoverLink(_linkPointerPosition);
    });
  }

  @override
  void find(TerminalFindAction action) {
    if (!mounted || !widget.visible || !widget.focused) return;
    _closePassage(rebuild: false);
    final wasClosed = _find == null;
    if (wasClosed) {
      final view = _laidOutTerminalView();
      if (view == null || !_scrollController.hasClients) return;
      final position = _scrollController.position;
      final height = view.renderTerminal.lineHeight;
      final row = (position.pixels / height).floor().clamp(
        0,
        _viewTerminal.buffer.lines.length - 1,
      );
      _findOriginBuffer = _viewTerminal.buffer;
      _findOriginLine = _findOriginBuffer!.createAnchor(0, row);
      _findOriginFraction = position.pixels / height - row;
      _findOriginAtEnd = position.maxScrollExtent - position.pixels < 1;
      var origin = CellOffset(0, row);
      if (action != TerminalFindAction.open &&
          _lastFindAnchor?.attached == true &&
          identical(_lastFindBuffer, _viewTerminal.buffer)) {
        final last = _lastFindAnchor!.offset;
        origin = CellOffset(
          last.x + (action == TerminalFindAction.next ? 1 : 0),
          last.y,
        );
      }
      _find = TerminalSearch(_viewTerminal, origin: origin)
        ..addListener(_onFindChanged);
      _findRevealPending = true;
      _find!.setQuery(_lastFindQuery, caseSensitive: _lastFindCaseSensitive);
      _findBarKey.currentState?.focusSearch(search: _find);
      setState(() {});
    } else if (action == TerminalFindAction.open) {
      _findBarKey.currentState?.focusSearch();
    }
    if (action != TerminalFindAction.open &&
        !(wasClosed && action == TerminalFindAction.next)) {
      _stepFind(action == TerminalFindAction.next ? 1 : -1);
    }
  }

  void _queryFind(String query, bool caseSensitive) {
    _lastFindQuery = query;
    _lastFindCaseSensitive = caseSensitive;
    _findRevealPending = true;
    _find?.setQuery(query, caseSensitive: caseSensitive);
  }

  void _stepFind(int delta) {
    _findRevealPending = true;
    _find?.step(delta);
  }

  void _onFindChanged() {
    final search = _find;
    if (!mounted || search == null || !widget.visible) return;
    final range = search.match;
    if (range != _findPaintedRange ||
        !identical(_findPaintedBuffer, _viewTerminal.buffer)) {
      _clearFindHighlight();
      if (range != null) {
        _findPaintedBuffer = _viewTerminal.buffer;
        _findPaintedRange = range;
        _findHighlight = _controller.highlight(
          p1: _viewTerminal.buffer.createAnchorFromOffset(range.begin),
          p2: _viewTerminal.buffer.createAnchorFromOffset(range.end),
          color: const Color(0x99cf8e25),
        );
      }
    }
    if (_findRevealPending && search.hasSnapshot && range != null) {
      final render = _laidOutTerminalView()?.renderTerminal;
      if (render == null || !_scrollController.hasClients) return;
      _findRevealPending = false;
      final position = _scrollController.position;
      final top = range.begin.y * render.lineHeight + 10;
      final bottom = (range.end.y + 1) * render.lineHeight + 10;
      final safeTop = position.pixels + 10;
      final safeBottom = position.pixels + position.viewportDimension - 10;
      final offset = top < safeTop
          ? top - 10
          : bottom > safeBottom
          ? bottom - position.viewportDimension + 10
          : position.pixels;
      final target = offset.clamp(
        position.minScrollExtent,
        position.maxScrollExtent,
      );
      if (target != position.pixels) position.jumpTo(target);
    }
  }

  void _clearFindHighlight() {
    final highlight = _findHighlight;
    _findHighlight = null;
    _findPaintedBuffer = null;
    _findPaintedRange = null;
    if (highlight == null) return;
    highlight.dispose();
    highlight.p1.dispose();
    highlight.p2.dispose();
  }

  void _clearLastFind() {
    _lastFindAnchor?.dispose();
    _lastFindAnchor = null;
    _lastFindBuffer = null;
  }

  void _closeFind({
    bool restore = true,
    bool focus = true,
    bool rebuild = true,
    bool releaseFocus = true,
  }) {
    final search = _find;
    if (search == null) return;
    final match = search.match;
    if (match != null) {
      _clearLastFind();
      _lastFindAnchor = _viewTerminal.buffer.createAnchorFromOffset(
        match.begin,
      );
      _lastFindBuffer = _viewTerminal.buffer;
    }
    _find = null;
    if (releaseFocus) _findBarKey.currentState?.releaseSearchFocus();
    search.removeListener(_onFindChanged);
    search.dispose();
    _clearFindHighlight();
    if (restore &&
        identical(_findOriginBuffer, _viewTerminal.buffer) &&
        _scrollController.hasClients) {
      final height = _laidOutTerminalView()?.renderTerminal.lineHeight;
      final position = _scrollController.position;
      if (height != null) {
        final offset = _findOriginAtEnd
            ? position.maxScrollExtent
            : _findOriginLine?.attached == true
            ? (_findOriginLine!.y + _findOriginFraction) * height
            : 0.0;
        position.jumpTo(
          offset.clamp(position.minScrollExtent, position.maxScrollExtent),
        );
      }
    }
    _findOriginLine?.dispose();
    _findOriginLine = null;
    _findOriginBuffer = null;
    if (rebuild && mounted) setState(() {});
    if (focus) {
      // The retained terminal is already mounted. Return its input connection
      // now: the next key can arrive before Find's removal is painted.
      final view = _laidOutTerminalView();
      if (view != null) {
        _claimFocus(view);
      } else {
        _claimFocusAfterFrame();
      }
    }
  }

  @override
  void scroll(int phase, int dy, int velocity) {
    if (phase == 0) _cancelDialInertia();
    if (dy != 0) {
      // The dial scrolls the pane as a wheel does; its inertia moves the
      // gesture on.
      widget.session.measure.scrollInput();
      _applyDialDelta(-dy * _dialScale);
    }
    if (phase == 2) _startDialInertia(velocity.toDouble());
  }

  @override
  TerminalReadingBookmark? bookmarkReading() {
    if (!mounted ||
        !widget.visible ||
        !widget.focused ||
        !_canClaimInput ||
        !_keyboardIsOursOrIdle ||
        !(_tickerMode?.value.enabled ?? false) ||
        !_scrollController.hasClients) {
      return null;
    }
    final render = _laidOutTerminalView()?.renderTerminal;
    if (render == null || render.lineHeight <= 0) return null;
    _cancelDialInertia();
    _readingReturn?.release();
    final position = _scrollController.position;
    final row = position.pixels / render.lineHeight;
    final bookmark = _ReadingBookmark(
      this,
      _viewTerminal.buffer,
      _viewTerminal.buffer.createAnchor(
        0,
        row.floor().clamp(0, _viewTerminal.buffer.lines.length - 1),
      ),
      row - row.floor(),
      position.maxScrollExtent - position.pixels <= 2,
      widget.session.streamId,
    );
    // A chained visit may validate the same pane that owns the original
    // bookmark. Its short-lived new anchor must not invalidate that origin.
    _readingBookmarks.add(bookmark);
    return bookmark;
  }

  @override
  bool showLatestReading() {
    if (!mounted ||
        !widget.visible ||
        !widget.focused ||
        !_canClaimInput ||
        !_keyboardIsOursOrIdle ||
        !(_tickerMode?.value.enabled ?? false) ||
        !_scrollController.hasClients ||
        _find != null ||
        _passage != null ||
        widget.session.terminal.isUsingAltBuffer ||
        _viewTerminal.isUsingAltBuffer) {
      return false;
    }
    final view = _laidOutTerminalView();
    if (view == null) return false;
    _cancelDialInertia();
    _readingReturn?.release();
    _followTail = true;
    view.scrollToBottom();
    return true;
  }

  @override
  Map<String, dynamic> selectPassage(Map<String, dynamic> command) {
    Map<String, dynamic> fail(String message) => {
      'ok': false,
      'error': message,
    };
    final id = command['selectionId'];
    final revision = command['revision'];
    final op = command['op'];
    if (id is! String || revision is! int) return fail('Invalid selection.');
    if (op == 'cancel') {
      if (_passageId == id) _closePassage();
      return fail('Selection closed.');
    }
    if (!mounted ||
        !widget.visible ||
        !widget.focused ||
        widget.readOnly ||
        widget.session.status != TerminalSessionStatus.controlling) {
      return fail('Open the live terminal pane first.');
    }
    if (!_canClaimInput ||
        !_keyboardIsOursOrIdle ||
        !(_tickerMode?.value.enabled ?? false)) {
      return fail('Close the picker and return to the terminal.');
    }
    if (op == 'begin') {
      _closePassage(rebuild: false);
      final render = _laidOutTerminalView()?.renderTerminal;
      if (render == null || !_scrollController.hasClients) {
        return fail('Wait for the pane to appear.');
      }
      _closeFind(restore: false, focus: false, rebuild: false);
      _cancelDialInertia();
      final position = _scrollController.position;
      final buffer = _viewTerminal.buffer;
      var row =
          ((position.pixels + position.viewportDimension / 2 - 10) /
                  render.lineHeight)
              .floor()
              .clamp(0, buffer.lines.length - 1);
      // Prefer real text near the eye's resting place over a blank terminal row.
      final first = (position.pixels / render.lineHeight).floor().clamp(
        0,
        buffer.lines.length - 1,
      );
      final last =
          ((position.pixels + position.viewportDimension) / render.lineHeight)
              .floor()
              .clamp(first, buffer.lines.length - 1);
      for (var distance = 0; distance <= last - first; distance++) {
        final candidates = [row - distance, row + distance];
        final found = candidates
            .where(
              (y) =>
                  y >= first &&
                  y <= last &&
                  buffer.lines[y].getText().trim().isNotEmpty,
            )
            .firstOrNull;
        if (found != null) {
          row = found;
          break;
        }
      }
      _passage = TerminalPassage(_viewTerminal, row);
      _passageId = id;
      _passageRevision = revision;
      _passageStream = widget.session.streamId;
    } else {
      if (_passage == null ||
          _passageId != id ||
          revision != _passageRevision + 1 ||
          _passageStream != widget.session.streamId ||
          !identical(_passage!.terminal, _viewTerminal)) {
        return fail('That selection expired. Choose the text again.');
      }
      _passageRevision = revision;
      if (op == 'step') {
        final delta = command['delta'];
        if (delta is! int || delta == 0 || delta.abs() > 8) {
          return fail('Invalid movement.');
        }
        _passage!.step(delta);
      } else if (op == 'extend') {
        final extend = command['extend'];
        if (extend is! bool) return fail('Invalid range.');
        _passage!.setExtending(extend);
      } else if (op == 'pin') {
        _passage!.pin();
        // A quote keeps the captured passage, not a changing search index.
        _passageSearch?.dispose();
        _passageSearch = null;
      } else if (op == 'lines') {
        _passageSearch?.dispose();
        _passageSearch = null;
      } else {
        return fail('Invalid selection action.');
      }
    }
    final passage = _passage!;
    if (!passage.validate()) {
      _paintPassage();
      return fail(passage.error ?? 'Choose the text again.');
    }
    _paintPassage();
    final excerpt = passage.text.replaceAll(RegExp(r'\s+'), ' ').trim();
    return {
      'ok': true,
      'excerpt': String.fromCharCodes(excerpt.runes.take(120)),
      'rows': passage.rows,
      'extending': passage.extending,
      if (op == 'pin') 'text': passage.text,
      if (_passageSearch != null) ...{
        'query': _passageSearch!.query,
        'match': _passageSearch!.selected + 1,
        'matches': _passageSearch!.count,
      },
    };
  }

  @override
  Future<Map<String, dynamic>> searchPassage(
    Map<String, dynamic> command,
  ) async {
    Map<String, dynamic> fail(String message) => {
      'ok': false,
      'error': message,
    };
    final id = command['selectionId'], revision = command['revision'];
    final terminal = _viewTerminal;
    final stream = widget.session.streamId;
    bool visible() =>
        mounted &&
        widget.visible &&
        widget.focused &&
        !widget.readOnly &&
        widget.session.status == TerminalSessionStatus.controlling &&
        _canClaimInput &&
        _keyboardIsOursOrIdle &&
        (_tickerMode?.value.enabled ?? false);
    if (!visible() ||
        id is! String ||
        revision is! int ||
        _passageId != id ||
        revision != _passageRevision + 1 ||
        _passageStream != stream ||
        _passage?.pinned == true) {
      return fail('Choose that terminal passage again.');
    }
    final op = command['op'];
    if (op == 'search') {
      final query = command['query'];
      if (query is! String ||
          query.trim().isEmpty ||
          utf8.encode(query).length > 120 ||
          RegExp(r'[\x00-\x1f\x7f-\x9f]').hasMatch(query)) {
        return fail('Say a short phrase to find.');
      }
      final origin = _passage?.canHighlight == true
          ? _passage!.range.begin
          : null;
      _passageSearch?.dispose();
      _passageSearch = TerminalSearch(terminal, origin: origin)
        ..setQuery(query, caseSensitive: false);
    } else if (op == 'match') {
      final delta = command['delta'];
      if (_passageSearch == null ||
          delta is! int ||
          delta == 0 ||
          delta.abs() > 8) {
        return fail('Say what to find first.');
      }
      _passageSearch!.step(delta);
    } else {
      return fail('Invalid search action.');
    }
    _passageRevision = revision;
    _clearPassageHighlight();
    _passage?.dispose();
    _passage = null;
    _cancelDialInertia();
    final search = _passageSearch!;
    setState(() {});
    try {
      await search.settled.timeout(const Duration(milliseconds: 1500));
    } on TimeoutException {
      // A live log may never fully settle. A completed, still-valid snapshot
      // is sufficient; the selected text is checked again before quoting.
    }
    if (!visible() ||
        _passageId != id ||
        _passageRevision != revision ||
        !identical(search, _passageSearch) ||
        !identical(terminal, _viewTerminal) ||
        _passageStream != stream ||
        widget.session.streamId != stream) {
      return fail('The pane changed. Search again.');
    }
    if (!search.hasSnapshot) {
      return fail('Output is still changing. Search again.');
    }
    final match = search.match;
    if (match == null && search.count > 0) {
      return fail('That text changed. Search again.');
    }
    if (match != null) {
      _passage = TerminalPassage(terminal, match.begin.y, lastRow: match.end.y);
      if (!_passage!.validate()) {
        return fail(_passage!.error ?? 'Choose a shorter phrase.');
      }
    }
    _paintPassage();
    final excerpt = _passage?.text.replaceAll(RegExp(r'\s+'), ' ').trim() ?? '';
    return {
      'ok': true,
      'excerpt': String.fromCharCodes(excerpt.runes.take(120)),
      'rows': _passage?.rows ?? 0,
      'extending': false,
      'query': search.query,
      'match': search.selected + 1,
      'matches': search.count,
    };
  }

  void _clearPassageHighlight() {
    final highlight = _passageHighlight;
    _passageHighlight = null;
    if (highlight == null) return;
    highlight.dispose();
    highlight.p1.dispose();
    highlight.p2.dispose();
  }

  void _paintPassage() {
    _clearPassageHighlight();
    final p = _passage;
    if (p != null && p.validate() && p.canHighlight) {
      final range = p.range;
      // Laid on the screen itself, so the screen's own scheme.
      final theme = terminalScreenThemeFor(
        grid.AppTheme.palette.value,
        terminalThemeStore.value,
      );
      _passageHighlight = _controller.highlight(
        p1: _viewTerminal.buffer.createAnchorFromOffset(range.begin),
        p2: _viewTerminal.buffer.createAnchorFromOffset(range.end),
        color: theme.selection,
      );
      final render = _laidOutTerminalView()?.renderTerminal;
      if (render != null && _scrollController.hasClients) {
        final position = _scrollController.position;
        final top = range.begin.y * render.lineHeight + 10;
        final bottom = (range.end.y + 1) * render.lineHeight + 10;
        final offset = top < position.pixels + render.lineHeight * 2
            ? top - render.lineHeight * 2
            : bottom > position.pixels + position.viewportDimension
            ? bottom - position.viewportDimension
            : position.pixels;
        position.jumpTo(
          offset.clamp(position.minScrollExtent, position.maxScrollExtent),
        );
      }
    }
    if (mounted) setState(() {});
  }

  void _onPassageOutput() {
    final p = _passage;
    if (p == null || _passageRefreshPending) return;
    if (p.pinned
        ? (_passageHighlight == null || p.canHighlight)
        : p.validate()) {
      return;
    }
    _passageRefreshPending = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _passageRefreshPending = false;
      if (mounted && identical(p, _passage)) _paintPassage();
    });
  }

  void _closePassage({bool rebuild = true}) {
    _passageSearch?.dispose();
    _passageSearch = null;
    _clearPassageHighlight();
    _passage?.dispose();
    _passage = null;
    _passageId = null;
    _passageRevision = 0;
    _passageStream = null;
    if (rebuild && mounted) setState(() {});
  }

  Widget _passageHint(BuildContext context) {
    final p = _passage;
    final theme = terminalThemeFor(
      grid.AppTheme.palette.value,
      terminalThemeStore.value,
    );
    final cell = terminalCellSizeOf(context);
    final label =
        p?.error ??
        (p?.pinned == true
            ? '${p!.rows} line${p.rows == 1 ? '' : 's'} attached to voice'
            : _passageSearch != null
            ? 'Find "${_passageSearch!.query}" · ${_passageSearch!.searching ? 'searching' : '${_passageSearch!.selected + 1}/${_passageSearch!.count}'}'
            : 'Device: ${p?.extending == true ? 'extend selection' : 'choose a line'}');
    return ColoredBox(
      color: theme.background,
      child: Padding(
        padding: EdgeInsets.symmetric(horizontal: cell.width),
        child: Row(
          children: [
            Expanded(
              child: Text(
                label,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: terminalContentStyle(color: theme.foreground),
              ),
            ),
            TerminalTextAction(
              label: p?.pinned == true ? 'Hide' : 'Cancel',
              onPressed: _closePassage,
            ),
          ],
        ),
      ),
    );
  }

  void _applyDialDelta(double delta) {
    final terminal = widget.session.terminal;
    if (terminal.isUsingAltBuffer) {
      final lineHeight =
          _laidOutTerminalView()?.renderTerminal.lineHeight ?? 16.0;
      _alternateScrollRemainder += delta;
      while (_alternateScrollRemainder.abs() >= lineHeight) {
        final up = _alternateScrollRemainder < 0;
        if (widget.session.scrollViaTmuxCopyMode) {
          widget.session.sendScrollCommand(up, 1);
        } else {
          final handled = terminal.mouseInput(
            up ? TerminalMouseButton.wheelUp : TerminalMouseButton.wheelDown,
            TerminalMouseButtonState.down,
            CellOffset(terminal.viewWidth ~/ 2, terminal.viewHeight ~/ 2),
          );
          if (!handled) {
            terminal.keyInput(up ? TerminalKey.arrowUp : TerminalKey.arrowDown);
          }
        }
        _alternateScrollRemainder += up ? lineHeight : -lineHeight;
      }
      return;
    }

    if (!_scrollController.hasClients) return;
    final position = _scrollController.position;
    final target = (position.pixels + delta)
        .clamp(position.minScrollExtent, position.maxScrollExtent)
        .toDouble();
    position.jumpTo(target);
  }

  void _startDialInertia(double velocity) {
    _cancelDialInertia();
    if (velocity.abs() < _dialStopVelocity) return;
    _dialVelocity = velocity;
    _lastInertiaMicros = DateTime.now().microsecondsSinceEpoch;
    _dialInertiaTimer = Timer.periodic(const Duration(milliseconds: 16), (_) {
      if (!mounted) {
        _cancelDialInertia();
        return;
      }
      final now = DateTime.now().microsecondsSinceEpoch;
      final previous = _lastInertiaMicros ?? now;
      final elapsedSeconds = math.min((now - previous) / 1000000, 0.05);
      _lastInertiaMicros = now;
      _applyDialDelta(-_dialVelocity * elapsedSeconds * _dialScale);
      _dialVelocity *= math.pow(_dialDecayPerSecond, elapsedSeconds).toDouble();
      if (_dialVelocity.abs() < _dialStopVelocity) _cancelDialInertia();
    });
  }

  void _cancelDialInertia() {
    _dialInertiaTimer?.cancel();
    _dialInertiaTimer = null;
    _dialVelocity = 0;
    _lastInertiaMicros = null;
  }

  Future<void> _copyOrPaste() async {
    if (_controller.selection != null) {
      await _copySelection();
    } else {
      await _paste();
    }
  }

  /// Every copy but copy on select: the copy keys, a right-click and Edit ▸
  /// Copy. A right-click, Windows Ctrl-C and Edit ▸ Copy clear the selection
  /// once the text is on the clipboard; ⌘C and Ctrl-Shift-C leave it
  /// ([keepSelection]). A failed write keeps it, so the person can try again.
  Future<void> _copySelection({bool keepSelection = false}) async {
    final selection = _controller.selection;
    if (selection == null) return;
    // The person may choose again while the write is under way. Told by the
    // selection's revision, not by its cells, which a row leaving a full
    // scrollback moves, nor by the controller's every notice, which Find's
    // highlight gives too.
    final chosen = _controller.selectionRevision;
    try {
      await Clipboard.setData(ClipboardData(text: _selectedText(selection)));
    } catch (error) {
      appLog.warn('terminal', 'copy failed', error: error);
      return;
    }
    if (!keepSelection && mounted && _controller.selectionRevision == chosen) {
      _controller.clearSelection();
    }
  }

  /// What a copy of [selection] gives, the same for every way to copy.
  String _selectedText(BufferRange selection) => terminalCopyText(
    widget.session.terminal.buffer,
    selection,
    dropMargin: _dropsMargin,
  );

  /// An agent draws its answer inside a margin; a plain terminal copies
  /// exactly as shown.
  bool get _dropsMargin {
    final engine = widget.session.engineId;
    return engine != null && engine.isNotEmpty && !isTerminalEngine(engine);
  }

  void _noteSelectionChange() {
    if (_selectPress != null) _selectionChanged = true;
  }

  void _onSelectPress(PointerDownEvent event) {
    if (event.kind != PointerDeviceKind.mouse ||
        event.buttons != kPrimaryMouseButton) {
      return;
    }
    final last = _lastClick;
    final again =
        last != null && (event.position - last).distance <= kDoubleTapSlop;
    _extending = HardwareKeyboard.instance.isShiftPressed
        ? _controller.selection?.normalized
        : null;
    // An extension is no click of the run before it: it starts a run, as
    // xterm's own double-click timer starts from it.
    _clicks = again && _extending == null ? _clicks + 1 : 1;
    _programPressEnd = null;
    _selectPress = event;
    _selectTravel = 0;
    _selectionChanged = false;
  }

  void _onSelectMove(PointerMoveEvent event) {
    if (_selectPress?.pointer == event.pointer) {
      _selectTravel += event.delta.distance;
    }
  }

  void _onSelectRelease(PointerUpEvent event) {
    final press = _selectPress;
    if (press == null || press.pointer != event.pointer) return;
    // xterm's drag starts once a mouse has moved past its pan slop; short of
    // that, the press is a click.
    final click = _selectTravel <= kPrecisePointerPanSlop;
    if (click) {
      _clickTimer?.cancel();
      _lastClick = event.position;
      _clickTimer = Timer(kDoubleTapTimeout, () => _lastClick = null);
    } else {
      // A drag is no click: the press takes back its count. xterm's
      // double-click timer runs on through a drag, so after an odd count
      // (xterm's single) the run goes on; an even count is xterm's double,
      // which ends xterm's run, so the pane's ends too.
      _clicks--;
      if (_clicks.isEven) {
        _clickTimer?.cancel();
        _lastClick = null;
      }
    }
    // A drag that ends on the letter it began on selects just that letter: a
    // click that slipped, not a selection. Told on the text, not by pixels:
    // output may have scrolled the pane under the drag (#6035).
    bool oneLetter(BufferRange? selection) {
      if (selection == null) return true;
      final range = selection.normalized;
      final (begin, end) = (range.begin, range.end);
      if (begin.y != end.y) return false;
      final cells = end.x - begin.x;
      if (cells <= 1) return true;
      return cells == 2 &&
          widget.session.terminal.buffer.lines[begin.y].getWidth(begin.x) == 2;
    }

    final extending = click ? _extending : null;
    // xterm's tap and drag recognizers settle in the gesture arena, after this
    // listener has seen the release: read the selection once they have.
    scheduleMicrotask(() {
      _selectPress = null;
      _extending = null;
      if (!mounted) return;
      // The program in the pane had this press (#6037): the Desktop chooses no
      // line and copies nothing. What the program copies of it is the
      // person's own act here.
      if (_controller.pressIsPrograms) {
        _programPressEnd = event.localPosition;
        return;
      }
      if (extending != null) {
        // The tap-down hook extended it; one that changed nothing copies
        // nothing.
        if (_controller.selection?.normalized == extending) return;
      } else if (click && _clicks == 3) {
        _selectLine(event.position);
      } else if (!_selectionChanged ||
          // One click selects nothing in xterm, so what changed was not the
          // person's.
          (click ? _clicks == 1 : oneLetter(_controller.selection))) {
        return;
      }
      // The listener fills the pane's stack, so its local point is the stack's.
      unawaited(_copyOnSelect(event.localPosition));
    });
  }

  /// The cell xterm's own gestures take for [global]: off the cells, the
  /// nearest one.
  CellOffset? _gestureCell(Offset global) {
    final render = _laidOutTerminalView()?.renderTerminal;
    return render?.getCellOffset(render.globalToLocal(global));
  }

  /// Selects the logical line at [global]: a wrapped row continues the one
  /// above it, so the line is every row it wrapped onto.
  void _selectLine(Offset global) {
    final row = _gestureCell(global)?.y;
    if (row == null) return;
    final buffer = widget.session.terminal.buffer;
    var first = row;
    var last = row;
    while (first > 0 && buffer.lines[first].isWrapped) {
      first--;
    }
    while (last + 1 < buffer.lines.length && buffer.lines[last + 1].isWrapped) {
      last++;
    }
    _controller.setSelection(
      buffer.createAnchor(0, first),
      buffer.createAnchor(buffer.viewWidth, last),
    );
  }

  /// Unlike [_copySelection], keeps the selection: the person is still
  /// looking at what they picked.
  Future<void> _copyOnSelect(Offset at) async {
    final selection = _controller.selection;
    if (selection == null) return;
    final text = _selectedText(selection);
    if (text.isEmpty) return;
    try {
      await Clipboard.setData(ClipboardData(text: text));
    } catch (error) {
      appLog.warn('terminal', 'copy on select failed', error: error);
      return;
    }
    if (mounted) _showCopied(at);
  }

  void _showCopied(Offset at) {
    _copiedTimer?.cancel();
    _copiedTimer = Timer(const Duration(seconds: 1), () {
      if (mounted) setState(() => _copiedAt = null);
    });
    setState(() => _copiedAt = at);
  }

  /// Where the button came up on a press the program in the pane was sent
  /// (#6037), in the pane's stack, until the next press or key: where
  /// `Copied` shows for what the program copies of it.
  Offset? _programPressEnd;

  /// Any key typed, in the pane, its composer or its Find bar, ends that.
  bool _onAnyKey(KeyEvent event) {
    if (event is KeyDownEvent) _programPressEnd = null;
    return false;
  }

  /// Whether a program in this pane may write the clipboard now: the person
  /// types in this pane, in the window in front, and has control of it.
  ///
  /// [TerminalPanel.focused] alone stays true under a dialog, Models or New
  /// Harness, where a program must not swap what the person is about to paste:
  /// the keyboard has to be here too.
  bool get _copiesForProgram {
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    return mounted &&
        widget.focused &&
        (_focusNode.hasFocus || _composerFocus.hasFocus) &&
        _onScreen &&
        !widget.readOnly &&
        widget.session.acceptsInput &&
        (lifecycle == null || lifecycle == AppLifecycleState.resumed);
  }

  @override
  void copyForProgram(String payload, {required bool wrapped}) {
    if (!_copiesForProgram) return;
    // A program on this computer has copied already, Codex with formatting
    // that this plain text would replace.
    if (wrapped &&
        widget.notifier.stateOf(widget.session.machineId)?.isLocalMachine ==
            true) {
      return;
    }
    _nextProgramCopy = payload;
    if (!_copyingForProgram) unawaited(_writeProgramCopy());
  }

  /// One write at a time, a quarter second apart, each of the newest request:
  /// a program that copies in a loop keeps neither the clipboard nor the pane
  /// busy.
  Future<void> _writeProgramCopy() async {
    final payload = _nextProgramCopy;
    _nextProgramCopy = null;
    if (payload == null || !_copiesForProgram) return;
    final text = programCopyText(payload);
    if (text == null) return;
    _copyingForProgram = true;
    Object? failure;
    try {
      await Clipboard.setData(ClipboardData(text: text));
    } catch (error) {
      failure = error;
    }
    final copied = failure == null;
    if (_programCopyLogged != copied) {
      _programCopyLogged = copied;
      final size = '${utf8.encode(text).length} bytes';
      if (copied) {
        appLog.debug('terminal', 'program copy, $size');
      } else {
        appLog.warn('terminal', 'program copy failed, $size', error: failure);
      }
    }
    if (!mounted) return;
    if (copied) _showCopied(_programCopiedAt());
    _programCopiesEnd?.cancel();
    _programCopiesEnd = Timer(
      const Duration(seconds: 1),
      () => _programCopyLogged = null,
    );
    _programCopyPause = Timer(const Duration(milliseconds: 250), () {
      _copyingForProgram = false;
      unawaited(_writeProgramCopy());
    });
  }

  /// Where the person's press in the program ended, as a copy on select is
  /// shown; else the top of the text cursor, in the pane's stack, or the
  /// bottom centre when the cursor is out of view.
  Offset _programCopiedAt() {
    final pressEnd = _programPressEnd;
    if (pressEnd != null) return pressEnd;
    final stack =
        _linkUnderlineKey.currentContext?.findRenderObject() as RenderBox?;
    if (stack == null) return Offset.zero;
    final render = _laidOutTerminalView()?.renderTerminal;
    if (render != null) {
      final cursor = render.cursorOffset;
      if (cursor.dy >= 0 &&
          cursor.dy + render.cellSize.height <= render.size.height) {
        return stack.globalToLocal(
          render.localToGlobal(cursor + Offset(render.cellSize.width / 2, 0)),
        );
      }
    }
    return stack.size.bottomCenter(Offset.zero);
  }

  /// Paste — including the kinds of clipboard this app cannot fully read.
  ///
  /// ⚠️ FLUTTER'S OWN `Clipboard` API ONLY SEES `text/plain`. A screenshot has no
  /// text at all, so a naive body finds `null` and returns, silently: the single
  /// most common thing anyone pastes into a coding agent did nothing, with no
  /// error and nothing in a log. [NativeClipboard] closes that gap with a native
  /// platform-channel read for an actual image (see its doc).
  ///
  /// The engines running in these panes read the system clipboard THEMSELVES —
  /// Claude Code attaches an image on Ctrl+V on macOS/Linux — so on a LOCAL pane that is already
  /// true with zero help from us: a bare Ctrl+V is all that ever ran here, before
  /// native image paste existed, and it still works because the engine and this
  /// app share the exact same OS clipboard. The wire-based `pasteImage` (chunked
  /// upload, daemon writes the far side's OS clipboard, daemon replays Ctrl+V) is
  /// used for a genuinely REMOTE pane, whose engine reads a DIFFERENT
  /// clipboard than this one — see `MachineState.isLocalMachine`. Native Windows
  /// also uses that path: an engine's image shortcut can differ (Claude uses
  /// Alt+V), and its process may not share the desktop's interactive clipboard.
  ///
  /// [app]: pasted in the message line, so the app puts it in the agent's box
  /// for the message to go in with, not the person in the terminal: marked
  /// where the computer reads marks (#6217). The tile's own paste keys and
  /// Edit ▸ Paste stay the person's.
  Future<void> _paste({bool app = false}) async {
    final target = widget.session;
    final streamId = target.streamId;
    bool stillOwnsPaste() =>
        mounted &&
        identical(widget.session, target) &&
        !widget.readOnly &&
        target.acceptsInput &&
        target.streamId == streamId;
    if (!stillOwnsPaste()) return;
    // A paste waits for nothing typed (#6292), and what is typed after it waits for it (#6256):
    // keys held for a letter on its way go before it.
    sendHeld();

    // Whoever pasted looks at this pane yet, also while it catches up.
    bool stillShown() =>
        mounted && identical(widget.session, target) && !widget.readOnly;
    void say(String words) =>
        ScaffoldMessenger.maybeOf(context)
            ?.showSnackBar(SnackBar(content: Text(words)));

    final machine = widget.notifier.stateOf(target.machineId);
    final guest = widget.sharedGuest;
    final windows = !kIsWeb && defaultTargetPlatform == TargetPlatform.windows;
    final acceptsPicture =
        !isTerminalEngine(target.engineId) &&
        (guest ||
            (machine != null &&
                (!machine.isLocalMachine || RuntimePlatform.isWsl || windows) &&
                machine.terminalImagePasteAvailable));
    Future<Object?> capture() async {
      if (acceptsPicture &&
          !kIsWeb &&
          defaultTargetPlatform == TargetPlatform.macOS) {
        // A clipboard that never answers is said as one that is late (#6256): what waited behind it goes as after
        // any read that failed.
        return NativeClipboard.readTerminalPaste().timeout(
          const Duration(seconds: 5),
          onTimeout: () =>
              throw PlatformException(code: NativeClipboard.timedOut),
        );
      }
      final text = (await Clipboard.getData(Clipboard.kTextPlain))?.text;
      if (text != null && text.isNotEmpty) return text;
      if (acceptsPicture && stillOwnsPaste()) {
        return NativeClipboard.readImagePng();
      }
      return null;
    }

    // Whether it went, for a picture once the agent has it: reading crosses a platform boundary, and the pane may have
    // changed agents, become read only, closed, or reconnected in that time. Text goes only to the pane that still owns
    // the paste; a picture to the session it was read for, while that stream lives.
    var stalled = false;
    FutureOr<bool> paste(Object? value) {
      stalled = false;
      if (value is String && value.isNotEmpty) {
        if (!stillOwnsPaste()) return false;
        _controller.clearSelection();
        if (guest || (machine?.terminalPasteRawAvailable ?? false)) {
          unawaited(app ? target.appPaste(value) : target.pasteText(value));
        } else {
          target.terminal.paste(value);
        }
        return true;
      }
      // Empty Ctrl-V in a shell would change its mode to quoted-insert.
      if (isTerminalEngine(target.engineId)) return true;
      if (value is Uint8List && value.isNotEmpty) {
        if (!target.acceptsInput || target.streamId != streamId) return false;
        if (mounted && identical(widget.session, target) && widget.readOnly) {
          return false;
        }
        if (value.length <= terminalLocalImagePasteMaxPayloadBytes) {
          return _uploadPicture(target, value, app: app).then((pasted) {
            stalled = !pasted && target.lastStalledUpload != null;
            return pasted;
          });
        }
        if (guest && stillOwnsPaste()) {
          ScaffoldMessenger.maybeOf(context)?.showSnackBar(
            SnackBar(
              content: Text(
                tooLargeToSend(
                  'The image',
                  terminalLocalImagePasteMaxPayloadBytes,
                ),
              ),
            ),
          );
        }
      }
      if (!stillOwnsPaste()) return false;
      if (guest) return true;
      if (app) {
        // Ctrl+V, as the terminal sends it.
        target.appInput(const [0x16]);
      } else {
        target.terminal.keyInput(TerminalKey.keyV, ctrl: true);
      }
      return true;
    }

    await target.readPaste(
      // A pane's read, the picture's too: it holds what comes after it itself, so a field's Enter does not wait on it.
      read: () => NativeClipboard.forPane(capture),
      deliver: paste,
      refused: () {
        // A stalled upload has said so itself.
        if (stillShown() && !stalled) {
          say('Nothing was pasted. Try Paste again.');
        }
      },
      kept: () {
        if (!stillShown()) return;
        sayOnce(
          ScaffoldMessenger.maybeOf(context),
          'Not sent: the picture is still on its way.',
        );
      },
      unread: (error, lost) {
        if (stillShown() && !sayIfClipboardUnread(error, lost: lost)) {
          say(clipboardUnread(lost: lost));
        }
      },
      // Esc or Ctrl-C took it: not gone without a word. Before the read is through, what it held is not known.
      dropped: (picture) {
        if (stillShown()) {
          say(
            picture
                ? 'Picture not sent. Paste it again.'
                : 'Not pasted. Paste it again.',
          );
        }
      },
    );
  }

  Future<bool> _uploadPicture(
    TerminalSession target,
    Uint8List bytes, {
    required bool app,
  }) async {
    final pasted = await target.pasteImage(bytes, app: app);
    final stalled = target.lastStalledUpload;
    if (!pasted &&
        stalled != null &&
        mounted &&
        identical(widget.session, target)) {
      ScaffoldMessenger.maybeOf(context)?.showSnackBar(
        SnackBar(
          content: Text(
            'The image upload stopped at ${(stalled.percent * 100).round()}%: '
            'part of it never reached the machine. Paste again to retry.',
          ),
        ),
      );
    }
    return pasted;
  }

  /// ⌘⌫ — kill back to the start of the line, the way a macOS text field does it.
  ///
  /// The pty has no Command key. What a prompt understands is readline's ^U (`\x15`), and it means
  /// the same thing: verified against a live Claude Code and Codex, it clears back to the start of
  /// the CURRENT line and leaves the lines composed above it standing — which is exactly what ⌘⌫
  /// does in a Mac field. Asked of the keytab as `^U` rather than written as a byte so a terminal
  /// carrying its own handler still answers with whatever ^U means to it.
  ///
  /// Taken HERE, in the pane's own hook, and not in the input handler with ⌥⌫: a ⌘ chord never
  /// reaches `keyInput` at all. xterm hands every one of them back to the app untouched (patch 3 in
  /// `third_party/xterm/README.autonomous.md`) — and `TerminalKeyboardEvent` has no `meta` field to
  /// answer it with even if it did. Nothing in `app_shortcuts.dart` claims ⌘⌫ either, so the chord
  /// went up the focus chain and off the end of it, doing nothing.
  ///
  /// Apple only. Elsewhere ⌘ is Super, where killing a line is not what it means, and the app's own
  /// Super chords have to keep reaching the app.
  KeyEventResult _onDeleteToLineStart() {
    final keyboard = HardwareKeyboard.instance;
    final apple =
        defaultTargetPlatform == TargetPlatform.macOS ||
        defaultTargetPlatform == TargetPlatform.iOS;
    if (!apple || !keyboard.isMetaPressed) return KeyEventResult.ignored;
    // ⌃ and ⌥ each carry a kill of their own to the pty (^U and Meta+⌫); a chord mixing them with
    // ⌘ is nobody's idea of this one, so it is left for the shell to make sense of.
    if (keyboard.isControlPressed || keyboard.isAltPressed) {
      return KeyEventResult.ignored;
    }
    if (widget.readOnly || !widget.session.acceptsInput) {
      return KeyEventResult.ignored;
    }
    // Behind the letters typed before it, as the pane's own keys are (#6292).
    final session = widget.session;
    void kill() => session.terminal.keyInput(TerminalKey.keyU, ctrl: true);
    final view = _terminalViewKey.currentState;
    view == null ? kill() : view.sendInOrder(kill);
    return KeyEventResult.handled;
  }

  /// ⌘V (Ctrl+V off Apple) — taken from xterm so the fallthrough above applies. ⌘⌫ joins it here,
  /// for the reason spelled out on [_onDeleteToLineStart].
  ///
  /// xterm binds paste itself, but only ever to its text-only action. `onKeyEvent`
  /// is the one hook that runs BEFORE its shortcut map (terminal_view.dart), so
  /// this is where the binding has to be replaced rather than added. The chord taken is the
  /// platform's exact one: Linux pastes with Ctrl-Shift-V; native Windows also accepts Ctrl-V and
  /// copies Ctrl-C only when output is selected.
  KeyEventResult _onTerminalKey(FocusNode node, KeyEvent event) {
    if (event is KeyDownEvent) {
      _clipboardKeys.remove(event.physicalKey);
    } else if (_clipboardKeys.contains(event.physicalKey)) {
      if (event is KeyUpEvent) _clipboardKeys.remove(event.physicalKey);
      return KeyEventResult.handled;
    }
    if (_passageId != null && event.logicalKey == LogicalKeyboardKey.escape) {
      if (event is KeyDownEvent) _closePassage();
      return KeyEventResult.handled;
    }
    final keyboard = HardwareKeyboard.instance;
    // A computer on its way back ([TerminalNotice.dimsScreen]): what is typed
    // now is dropped, as its band says, rather than sent to a link that is
    // down. ⌘ chords are still the app's.
    if (widget.notice?.dimsScreen == true &&
        event is! KeyUpEvent &&
        !keyboard.isMetaPressed &&
        (_isTypingKey(event) ||
            event.logicalKey == LogicalKeyboardKey.enter ||
            event.logicalKey == LogicalKeyboardKey.numpadEnter)) {
      return KeyEventResult.handled;
    }
    // A pane that lost control still gets the keys (xterm's read-only mode
    // keeps the focus node, it only stops opening an input connection), and
    // dropping them silently is how people sit typing into a frozen pane. ⏎
    // takes control back; any other plain key nudges the banner that says so.
    // ⌘/⌃ chords are left alone: they are the app's and the pane's shortcuts.
    if (event is KeyDownEvent &&
        _inputBlocked &&
        !keyboard.isMetaPressed &&
        !keyboard.isControlPressed) {
      if (event.logicalKey == LogicalKeyboardKey.enter ||
          event.logicalKey == LogicalKeyboardKey.numpadEnter) {
        unawaited(_takeControl());
        return KeyEventResult.handled;
      }
      if (_isTypingKey(event)) {
        _nudgeControlBanner();
        return KeyEventResult.ignored;
      }
    }
    // A held ⌘⌫ repeats, the way a held Backspace does — unlike ⌘V, where a second paste is never
    // what the finger that stayed down meant.
    if ((event is KeyDownEvent || event is KeyRepeatEvent) &&
        event.logicalKey == LogicalKeyboardKey.backspace) {
      return _onDeleteToLineStart();
    }
    if (event is! KeyDownEvent) return KeyEventResult.ignored;
    final windows = !kIsWeb && defaultTargetPlatform == TargetPlatform.windows;
    if (windows &&
        event.logicalKey == LogicalKeyboardKey.keyC &&
        keyboard.isControlPressed &&
        !keyboard.isShiftPressed &&
        !keyboard.isAltPressed &&
        !keyboard.isMetaPressed &&
        _controller.selection != null) {
      _clipboardKeys.add(event.physicalKey);
      unawaited(_copySelection());
      return KeyEventResult.handled;
    }
    // The platform's copy chord takes the pane's copy, not xterm's, so it
    // gives the text every other copy gives.
    final apple =
        defaultTargetPlatform == TargetPlatform.macOS ||
        defaultTargetPlatform == TargetPlatform.iOS;
    if (event.logicalKey == LogicalKeyboardKey.keyC &&
        !keyboard.isAltPressed &&
        (apple
            ? keyboard.isMetaPressed &&
                  !keyboard.isControlPressed &&
                  !keyboard.isShiftPressed
            : keyboard.isControlPressed &&
                  keyboard.isShiftPressed &&
                  !keyboard.isMetaPressed) &&
        _controller.selection != null) {
      _clipboardKeys.add(event.physicalKey);
      unawaited(_copySelection(keepSelection: true));
      return KeyEventResult.handled;
    }
    if (event.logicalKey != LogicalKeyboardKey.keyV || keyboard.isAltPressed) {
      return KeyEventResult.ignored;
    }
    final pasting = apple
        ? keyboard.isMetaPressed &&
              !keyboard.isControlPressed &&
              !keyboard.isShiftPressed
        : keyboard.isControlPressed &&
              !keyboard.isMetaPressed &&
              (windows ||
                  keyboard.isShiftPressed ==
                      (defaultTargetPlatform == TargetPlatform.linux));
    if (!pasting) return KeyEventResult.ignored;
    if (windows) _clipboardKeys.add(event.physicalKey);
    unawaited(_paste());
    return KeyEventResult.handled;
  }

  /// A key that would have put something into the terminal: a character, or
  /// one of the editing/navigation keys a prompt answers. Not a bare modifier
  /// or a function key, which nobody expects to echo.
  static bool _isTypingKey(KeyEvent event) {
    final character = event.character;
    if (character != null && character.isNotEmpty) return true;
    return _editingKeys.contains(event.logicalKey);
  }

  // Not const: LogicalKeyboardKey overrides `==`, which a const set refuses.
  static final Set<LogicalKeyboardKey> _editingKeys = {
    LogicalKeyboardKey.backspace,
    LogicalKeyboardKey.delete,
    LogicalKeyboardKey.tab,
    LogicalKeyboardKey.escape,
    LogicalKeyboardKey.space,
    LogicalKeyboardKey.arrowUp,
    LogicalKeyboardKey.arrowDown,
    LogicalKeyboardKey.arrowLeft,
    LogicalKeyboardKey.arrowRight,
  };

  bool get _linkModifierPressed {
    final keyboard = HardwareKeyboard.instance;
    if (keyboard.isAltPressed || keyboard.isShiftPressed) return false;
    return defaultTargetPlatform == TargetPlatform.macOS
        ? keyboard.isMetaPressed && !keyboard.isControlPressed
        : keyboard.isControlPressed && !keyboard.isMetaPressed;
  }

  bool _onLinkModifierChanged(KeyEvent event) {
    const modifiers = [
      LogicalKeyboardKey.metaLeft,
      LogicalKeyboardKey.metaRight,
      LogicalKeyboardKey.controlLeft,
      LogicalKeyboardKey.controlRight,
      LogicalKeyboardKey.altLeft,
      LogicalKeyboardKey.altRight,
      LogicalKeyboardKey.shiftLeft,
      LogicalKeyboardKey.shiftRight,
    ];
    if (_linkPointerPosition != null &&
        mounted &&
        modifiers.contains(event.logicalKey)) {
      setState(() {}); // Refresh the cursor even when the mouse has not moved.
    }
    return false; // Modifier observation never consumes a terminal key.
  }

  /// Modifier keys only change the pointer over a link. Do not fan every key
  /// out to the retained terminal pool when no pointer feedback can change.
  void _observeLinkModifiers(bool enabled) {
    if (_observingLinkModifiers == enabled) return;
    _observingLinkModifiers = enabled;
    final keyboard = HardwareKeyboard.instance;
    if (enabled) {
      keyboard.addHandler(_onLinkModifierChanged);
    } else {
      keyboard.removeHandler(_onLinkModifierChanged);
    }
  }

  void _scheduleLinkRefresh() {
    if (!widget.visible ||
        _linkPointerPosition == null ||
        _linkRefreshPending) {
      return;
    }
    _linkRefreshPending = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _linkRefreshPending = false;
      if (mounted && widget.visible) _hoverLink(_linkPointerPosition);
    });
  }

  void _rememberFollowTail() {
    if (!_scrollController.hasClients) return;
    final position = _scrollController.position;
    // Never laid out (mounted muted, out of view): it is still at its end.
    if (!position.hasContentDimensions) return;
    _followTail = position.maxScrollExtent - position.pixels < 1;
  }

  void _onScrollChanged() {
    widget.session.measure.scrollMoved();
    _rememberFollowTail();
    _scheduleLinkRefresh();
  }

  // A wheel or a trackpad over the pane opens a scroll gesture in the measure
  // (#5138), whose frames it then times.
  void _onScrollSignal(PointerSignalEvent event) {
    if (event is PointerScrollEvent) widget.session.measure.scrollInput();
  }

  void _onScrollPan(PointerEvent _) => widget.session.measure.scrollInput();

  CellOffset? _cellAtPointer(Offset globalPosition) {
    final view = _laidOutTerminalView();
    if (view == null) return null;
    final render = view.renderTerminal;
    final local = render.globalToLocal(globalPosition);
    if (!(Offset.zero & render.size).contains(local)) return null;
    return render.getCellOffset(local);
  }

  /// Puts the link tooltip under the link itself (over it near the bottom
  /// edge). The tooltip wraps the whole pane, so Flutter's default would
  /// centre it on the pane, however far that is from the pointer.
  Offset _linkTooltipPosition(TooltipPositionContext context) {
    final anchor = _hoveredLinkAnchor;
    return positionDependentBox(
      size: context.overlaySize,
      childSize: context.tooltipSize,
      target: anchor?.center ?? context.target,
      verticalOffset: anchor == null
          ? context.verticalOffset
          : anchor.height / 2 + 4,
      preferBelow: context.preferBelow,
    );
  }

  /// The global rect of the hovered link's last row. Measured on hover, as
  /// the tooltip positions itself mid-layout, when nothing may be measured.
  Rect? _linkAnchor(List<TerminalLinkSpan> spans) {
    final render = _laidOutTerminalView()?.renderTerminal;
    if (render == null || !render.attached || spans.isEmpty) return null;
    final last = spans.last;
    final cell = render.cellSize;
    return render.localToGlobal(
          render.getOffset(CellOffset(last.start, last.row)),
        ) &
        Size((last.end - last.start + 1) * cell.width, cell.height);
  }

  String? _linkAtPointer(Offset globalPosition) {
    final cell = _cellAtPointer(globalPosition);
    return cell == null ? null : terminalLinkAt(_viewTerminal, cell);
  }

  void _hoverLink(Offset? globalPosition) {
    _linkPointerPosition = widget.visible ? globalPosition : null;
    final cell = _linkPointerPosition == null
        ? null
        : _cellAtPointer(_linkPointerPosition!);
    final target = cell == null ? null : terminalLinkAt(_viewTerminal, cell);
    _observeLinkModifiers(target != null);
    // Walking the link's extent costs a lookup per cell, so it runs when the
    // pointer reaches a new link, not on every move along the same one.
    final onSpans =
        cell != null &&
        _hoveredLinkSpans.any(
          (s) => s.row == cell.y && s.start <= cell.x && cell.x <= s.end,
        );
    if (target == _hoveredLink && (target == null || onSpans)) {
      _hoveredLinkAnchor = _linkAnchor(_hoveredLinkSpans); // it may scroll
      return;
    }
    setState(() {
      _hoveredLink = target;
      _hoveredLinkSpans = target == null
          ? const []
          : terminalLinkSpans(_viewTerminal, cell!, target);
      _hoveredLinkAnchor = _linkAnchor(_hoveredLinkSpans);
    });
  }

  /// The clicks the pane takes before xterm: a link under its modifier, and
  /// a Shift-click that extends the selection to [cell]. A taken click
  /// neither clears the selection nor reaches a program that tracks the
  /// mouse.
  bool _onTapDown(TapDownDetails details, CellOffset cell) {
    _pressedLink = _linkModifierPressed
        ? _linkAtPointer(details.globalPosition)
        : null;
    if (_pressedLink != null) return true;
    return _extending != null &&
        details.kind == PointerDeviceKind.mouse &&
        (_laidOutTerminalView()?.renderTerminal.extendSelection(cell) ?? false);
  }

  void _onLinkTapUp(TapUpDetails details, CellOffset cell) {
    final target = _pressedLink;
    _pressedLink = null;
    // Read the current buffer again: streamed output may have replaced the
    // text between press and release, or this pane may now show another agent.
    if (target == null ||
        !_linkModifierPressed ||
        target != _linkAtPointer(details.globalPosition)) {
      return;
    }
    unawaited(_openLink(target));
  }

  Future<void> _openLink(String target) async {
    if (_openingLink) return;
    _openingLink = true;
    final session = widget.session;
    final notifier = widget.notifier;
    final cancellation = MediaDownloadCancellation();
    _previewCancellation = cancellation;
    try {
      final machine = notifier.stateOf(session.machineId);
      final message = await _linkOpener.open(
        target,
        isLocalMachine: machine?.isLocalMachine == true,
        // "index.html" as the agent printed it is a file in its project.
        workingDirectory: machine?.agents
            .where((agent) => agent.id == session.agentId)
            .firstOrNull
            ?.project
            ?.cwd,
        isCancelled: () =>
            cancellation.isCancelled ||
            !mounted ||
            !identical(session, widget.session),
        downloadRemote: (path) async {
          setState(
            () => _previewProgress = const RemoteMediaProgress('', 0, null),
          );
          return _mediaDownloader.download(
            readChunk: ({required offset, revision}) =>
                notifier.readRemoteMediaChunk(
                  session.machineId,
                  session.agentId,
                  path,
                  offset: offset,
                  revision: revision,
                ),
            cancellation: cancellation,
            onProgress: (progress) {
              if (mounted &&
                  !cancellation.isCancelled &&
                  identical(session, widget.session)) {
                setState(() => _previewProgress = progress);
              }
            },
          );
        },
      );
      if (!mounted || !identical(session, widget.session) || message == null) {
        return;
      }
      ScaffoldMessenger.maybeOf(context)
          ?.showSnackBar(SnackBar(content: Text(message)));
    } finally {
      _openingLink = false;
      if (identical(_previewCancellation, cancellation)) {
        _previewCancellation = null;
        if (mounted) setState(() => _previewProgress = null);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    final session = widget.session;
    _syncTerminal(session.terminal);
    _builtStatus = session.status;
    _builtHolder = (session.heldBy, session.holderLeft);
    _builtNotSent = session.inputNotSent;
    _syncCursorLock(
      session.readOnly && WorkspaceChrome.of(context).labelsPaneStatus,
    );
    final machineState = widget.notifier.stateOf(session.machineId);
    final remote = machineState != null && !machineState.isLocalMachine;
    _builtSent = _sentNow();
    final sentLine = _builtSent.line;
    final showComposer = _showsComposer;
    final paneHeight = widget.viewportSize?.height ?? double.infinity;
    // Over a Background: each part paints its own fill at this opacity (the
    // header, the screen) or solid (the composer), over nothing — a fill
    // underneath them all would stack with theirs.
    final paneOpacity = PaneOpacity.of(context);
    final chromeFill = PaneOpacity.fill(context, grid.AppPalette.windowBg);
    return KeymapRegion(
      contextKind: KeymapContext.terminal,
      terminalFocusNode: _focusNode,
      composing: () =>
          _focusNode.hasFocus &&
          _terminalViewKey.currentState?.isComposing == true,
      child: ColoredBox(
        color: paneOpacity < 1 ? Colors.transparent : grid.AppPalette.windowBg,
        child: Column(
          children: [
            if (widget.showHeader)
              ColoredBox(
                color: chromeFill,
                child: Stack(
                  children: [
                    Visibility(
                      visible: _find == null,
                      maintainSize: true,
                      maintainAnimation: true,
                      maintainState: true,
                      child: _buildHeader(context),
                    ),
                    // Attach the focused pane's input before Find is requested.
                    // Hidden/unfocused panes need no dormant editor or index.
                    if (_find != null || (widget.visible && widget.focused))
                      Positioned.fill(
                        child: Offstage(
                          offstage: _find == null,
                          child: LayoutBuilder(
                            builder: (context, constraints) => Row(
                              children: [
                                if (constraints.maxWidth > 520)
                                  Expanded(
                                    child: Padding(
                                      padding: const EdgeInsets.symmetric(
                                        horizontal: _stripPadding,
                                      ),
                                      child: Text(
                                        session.agentName,
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        // The header's own ink, which this
                                        // line stands in for while Find is open.
                                        style: grid.AppType.monoLabel(
                                          color: terminalThemeFor(
                                            grid.AppTheme.palette.value,
                                            terminalThemeStore.value,
                                          ).foreground.withValues(alpha: .70),
                                          fontWeight: FontWeight.w400,
                                        ),
                                      ),
                                    ),
                                  )
                                else
                                  const Spacer(),
                                SizedBox(
                                  width: math.min(constraints.maxWidth, 380),

                                  child: Padding(
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 6,
                                      vertical: 4,
                                    ),
                                    child: TerminalFindBar(
                                      key: _findBarKey,
                                      search: _find,
                                      initialQuery: _lastFindQuery,
                                      initialCaseSensitive:
                                          _lastFindCaseSensitive,
                                      readOnly:
                                          widget.readOnly ||
                                          !session.acceptsInput,
                                      onQuery: _queryFind,
                                      onStep: _stepFind,
                                      onClose: _closeFind,
                                      onFocus: () =>
                                          widget.onRendererFocus?.call(),
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                  ],
                ),
              ),

            // Goes with the row above it: the phone draws its own rule under
            // [PhoneHeader], and keeping this one would stack two.
            if (widget.showHeader)
              Divider(height: _headerRule, color: AppColors.border),
            ?_modelNote(),
            ?_namedStateNote(),
            ?_accountNote(),
            // Reserve space for launch guidance so it cannot cover the shell
            // prompt on the first line. Stream-ownership notices below remain
            // overlays over frozen output until control is restored.
            if (widget.notice case final notice?
                when notice.banner && !_inputBlocked && !_retakingControl)
              _ControlBanner.notice(notice),
            Expanded(
              // Any press into the pane's body — the terminal, the band, its
              // scrollbar; not the header, which is chrome — is the person
              // coming back to it, and takes the stream back when it was
              // taken. Translucent: the press still reaches what it landed on.
              child: Listener(
                behavior: HitTestBehavior.translucent,
                onPointerDown: (event) {
                  if (!_onTakeControlButton(event.position)) {
                    _autoTakeControl(click: true);
                  }
                },
                child: Stack(
                  children: [
                    Positioned.fill(
                      child: MouseRegion(
                        onEnter: (event) => _hoverLink(event.position),
                        onHover: (event) => _hoverLink(event.position),
                        onExit: (_) => _hoverLink(null),
                        child: Tooltip(
                          // With the address: an OSC 8 label such as `!125`
                          // does not say where it leads.
                          message: _hoveredLink == null
                              ? ''
                              : '${defaultTargetPlatform == TargetPlatform.macOS ? '⌘' : 'Ctrl'}-click to open\n$_hoveredLink',
                          positionDelegate: _linkTooltipPosition,
                          child: CustomPaint(
                            key: _linkUnderlineKey,
                            foregroundPainter: _LinkUnderlinePainter(
                              spans: _hoveredLinkSpans,
                              source: session.terminal,
                              terminal: _laidOutTerminalView,
                              host: () =>
                                  _linkUnderlineKey.currentContext
                                          ?.findRenderObject()
                                      as RenderBox?,
                              repaint: _scrollController,
                            ),
                            child: TerminalEditActions(
                              focusNode: _focusNode,
                              copy: _copySelection,
                              paste: _paste,
                              child: Listener(
                                onPointerDown: _onSelectPress,
                                onPointerMove: _onSelectMove,
                                onPointerUp: _onSelectRelease,
                                // Only watches: the view scrolls as before.
                                onPointerSignal: _onScrollSignal,
                                onPointerPanZoomStart: _onScrollPan,
                                onPointerPanZoomUpdate: _onScrollPan,
                                child: TerminalView(
                                  session.terminal,
                                  key: _terminalViewKey,
                                  inputOwner: session,
                                  controller: _controller,
                                  autoResize:
                                      widget.visible && !session.readOnly,
                                  resizeBuffer: false,
                                  renderingEnabled: widget.visible,
                                  outputRepaintInterval:
                                      widget.outputRepaintInterval,
                                  scrollController: _scrollController,
                                  focusNode: _focusNode,
                                  autofocus: widget.focused && !showComposer,
                                  readOnly:
                                      widget.readOnly || !session.acceptsInput,
                                  theme: terminalScreenThemeFor(
                                    grid.AppTheme.palette.value,
                                    terminalThemeStore.value,
                                  ),
                                  padding: kTerminalPadding,
                                  backgroundOpacity: paneOpacity,
                                  textStyle: terminalFontStore.value,
                                  // The chosen point size already sizes each terminal cell.
                                  // Applying the OS text scale again would change rows/cols
                                  // and resize the remote terminal unexpectedly.
                                  textScaler: TextScaler.noScaling,
                                  onKeyEvent: _onTerminalKey,
                                  onTapDown: _onTapDown,
                                  onTapUp: _onLinkTapUp,
                                  mouseCursor:
                                      _hoveredLink != null &&
                                          _linkModifierPressed
                                      ? SystemMouseCursors.click
                                      // An I-beam invites typing; a blocked pane does not.
                                      : _inputBlocked
                                      ? SystemMouseCursors.basic
                                      : SystemMouseCursors.text,
                                  onSecondaryTapDown: (_, _) => _copyOrPaste(),
                                  deleteDetection: isTouchBrowser,
                                  // A <textarea>, not an <input>: iOS Safari hangs
                                  // its AutoFill bar (passwords, cards, places)
                                  // over the keyboard for every <input>. Return
                                  // still submits: see CustomTextEdit's action echo.
                                  keyboardType: isIOSBrowser
                                      ? TextInputType.multiline
                                      : TextInputType.text,

                                  onAltBufferScroll:
                                      session.scrollViaTmuxCopyMode
                                      ? (up) => session.sendScrollCommand(up, 1)
                                      : null,
                                ),
                              ),
                            ),
                          ),
                        ),
                      ),
                    ),
                    // Keep the control notice beside the work. This band covers the
                    // frozen output itself, where the eyes already are, and
                    // stays through `opening` so the pane does not jump when
                    // it is answered.
                    if (_passageId != null && !_inputBlocked)
                      Positioned(
                        top: 0,
                        left: 0,
                        right: 0,
                        child: _passageHint(context),
                      ),
                    if (_inputBlocked ||
                        (_retakingControl &&
                            session.status == TerminalSessionStatus.opening))
                      Positioned(
                        top: 0,
                        left: 0,
                        right: 0,
                        child: _ControlBanner(
                          busy: !_inputBlocked,
                          nudged: _controlNudged,
                          nudge: _controlNudge,
                          free: session.holderLeft,
                          takerName: (session.takenOverBy ?? session.heldBy)
                              ?.label(
                                (id) => widget.notifier
                                    .stateOf(id)
                                    ?.machine
                                    .displayName,
                              ),
                          onTakeControl: _inputBlocked
                              ? () => unawaited(_takeControl())
                              : null,
                          buttonKey: _takeControlButton,
                          keyHints: WorkspaceChrome.of(context).showsKeyHints,
                        ),
                      ),
                    if (session.uploadProgress != null ||
                        _previewProgress != null)
                      Positioned(
                        left: 14,
                        right: 14,
                        bottom: 12,
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            if (session.uploadProgress != null)
                              _TransferProgressBadge(
                                label:
                                    'Uploading ${session.uploadProgress!.label}',
                                fraction: session.uploadProgress!.percent,
                                onCancel: () =>
                                    unawaited(session.cancelUpload()),
                              ),
                            if (session.uploadProgress != null &&
                                _previewProgress != null)
                              const SizedBox(height: 8),
                            if (_previewProgress != null)
                              _TransferProgressBadge(
                                label: _previewProgress!.totalBytes == null
                                    ? 'Preparing preview…'
                                    : 'Downloading ${_previewProgress!.filename}',
                                fraction: _previewProgress!.fraction,
                                onCancel: () => _previewCancellation?.cancel(),
                              ),
                          ],
                        ),
                      ),
                    // Last, so nothing above moves when they come and go.
                    if (_cursorLocked)
                      ValueListenableBuilder<bool>(
                        // A cursor the program hid (ESC[?25l) gets no lock
                        // either, rather than one in a stray cell.
                        valueListenable: session.remoteCursorVisibility,
                        builder: (context, shown, lock) => Positioned.fill(
                          child: shown ? lock! : const SizedBox.shrink(),
                        ),
                        child: IgnorePointer(
                          child: KeyedSubtree(
                            key: const ValueKey('terminal-cursor-lock'),
                            child: CustomPaint(
                              key: _cursorLockKey,
                              painter: _CursorLockPainter(
                                source: session.terminal,
                                terminal: _laidOutTerminalView,
                                host: () =>
                                    _cursorLockKey.currentContext
                                            ?.findRenderObject()
                                        as RenderBox?,
                                color: terminalThemeFor(
                                  grid.AppTheme.palette.value,
                                  terminalThemeStore.value,
                                ).foreground.withValues(alpha: .70),
                                repaint: Listenable.merge([
                                  _scrollController,
                                  _TerminalChanges(session.terminal),
                                ]),
                              ),
                            ),
                          ),
                        ),
                      ),
                    if (widget.notice case final notice?
                        when notice.dimsScreen) ...[
                      Positioned.fill(
                        child: IgnorePointer(
                          child: ColoredBox(
                            color: grid.AppPalette.windowBg.withValues(
                              alpha: .55,
                            ),
                          ),
                        ),
                      ),
                      Positioned(
                        top: 0,
                        left: 0,
                        right: 0,
                        child: _ControlBanner.notice(notice),
                      ),
                    ],
                    if (_copiedAt case final at?)
                      Positioned.fill(child: CopiedChip.above(at)),
                  ],
                ),
              ),
            ),
            // The grip is shown whether or not the box is: collapsed, it is the only way back.
            if (!widget.compactHeader &&
                (remote || widget.firstTask != null || _builtSent.needsBox) &&
                widget.onToggleComposer != null)
              ColoredBox(
                color: chromeFill,
                child: ComposerGrip(
                  expanded: widget.composerVisible,
                  onPressed: widget.onToggleComposer!,
                ),
              ),
            // Not only over the box: with it hidden, or none here, a message that waits would look sent.
            if (sentLine != null)
              Container(
                width: double.infinity,
                color: grid.AppPalette.windowBg,
                padding: EdgeInsets.only(bottom: showComposer ? 0 : 6),
                constraints: BoxConstraints(maxHeight: paneHeight / 3),
                // Its end is what to do.
                child: SingleChildScrollView(
                  primary: false,
                  reverse: true,
                  child: SentMessageLine(sentLine),
                ),
              ),
            // Solid whatever the pane opacity: this is where you type.
            if (showComposer)
              ColoredBox(
                color: grid.AppPalette.windowBg,
                child: TerminalComposer(
                  session: session,
                  focusNode: _composerFocus,
                  initialText: widget.firstTask ?? '',
                  onSubmitted: widget.onFirstTaskSubmitted,
                  inputEnabled: !widget.readOnly && !session.readOnly,
                  onPasteNonText: () => _paste(app: true),
                  // The words over it need the room on a small pane.
                  maxLines: sentLine != null && paneHeight < 400 ? 2 : 6,
                ),
              ),
          ],
        ),
      ),
    );
  }

  /// This agent's model note (`grid.note`), or null when nothing is wrong. Read from the app's
  /// agents, which the pane grid rebuilds this panel on.
  GridNote? _gridNote() => _agent()?.gridNote;

  Agent? _agent() => widget.notifier
      .stateOf(widget.session.machineId)
      ?.agents
      .where((agent) => agent.id == widget.session.agentId)
      .firstOrNull;

  int _notesNow() =>
      (_gridNote() == null ? 0 : 1) +
      (_agent()?.namedState == null ? 0 : 1) +
      (_agent()?.accountState == null ? 0 : 1);

  /// A note taking or giving back its line resizes the terminal, so the pane re-measures then,
  /// as it does when the composer comes or goes.
  void _syncNoteLine() {
    final lines = _notesNow();
    if (lines == _noteLines) return;
    _noteLines = lines;
    _noteResized();
  }

  void _noteResized() =>
      _afterTerminalMounted(claimFocus: false, scrollToEnd: false);

  /// What its computer says of the agent's account, or null.
  Widget? _accountNote() {
    final machine = widget.notifier.stateOf(widget.session.machineId);
    final agent = _agent();
    return machine == null || agent?.accountState == null
        ? null
        : AccountNote(
            notifier: widget.notifier,
            machine: machine,
            agent: agent!,
            onResized: _noteResized,
          );
  }

  /// What stops the agent that only the person can fix, in the daemon's words, or null.
  Widget? _namedStateNote() {
    final state = _agent()?.namedState;
    return state == null
        ? null
        : PaneNote(icon: AppIcons.triangleAlert, text: state);
  }

  /// The note under the header while the daemon says this agent's model will not answer, or null.
  ///
  /// In flow rather than over the output, like the composer: a note can stand for hours, and a
  /// band that long over the top rows would hide what the agent last said. "Pick another" is
  /// offered only where the header has a picker to open.
  Widget? _modelNote() {
    final note = _gridNote();
    if (note == null) return null;
    final hasPicker =
        widget.showHeader &&
        !widget.readOnly &&
        modelPickerSupports(widget.session.engineId);
    return PaneModelNote(
      note: note,
      onPickAnother: hasPicker ? _pickerController.open : null,
    );
  }

  /// Visibility and focus affect the renderer, not its title and controls.
  /// Retain that subtree until its presentation changes. Callback wrappers
  /// resolve the current widget so cached controls never retain an old action.
  Widget _buildHeader(BuildContext context) {
    final session = widget.session;
    final machine = widget.notifier.stateOf(session.machineId);
    final agent = machine?.agents
        .where((a) => a.id == session.agentId)
        .firstOrNull;
    final presentation = (
      theme: Theme.of(context),
      brightness: grid.AppTheme.brightness.value,
      fontFamily: AppFonts.sans,
      terminalFont: terminalFontStore.value,
      notifier: widget.notifier,
      session: session,
      name: session.agentName,
      status: session.status,
      notSent: session.inputNotSent,
      notice: widget.notice,
      readOnly: widget.readOnly || session.readOnly,
      error: session.errorMessage ?? session.errorCode,
      link: session.linkMode,
      machine: machine?.machine,
      local: machine?.isLocalMachine,
      agent: agent,
      // Named on its own even though `agent` is already here: an Agent has no
      // equality, so a frame that changed nothing but the verdict must still
      // be seen as a change by the one field that can say so.
      verdict: agent?.verdict,
      // The header says who started it by that harness's name now. Renaming
      // the starter changes nothing in this agent's own frame, so its name is
      // a field of its own here, or the header kept the old one.
      startedBy: agent?.parentAgentId == null
          ? null
          : machine?.agents
                .where((a) => a.id == agent!.parentAgentId)
                .firstOrNull
                ?.displayName,
      project: agent == null ? null : machine?.projectOf(agent),
      compact: widget.compactHeader,
      close: widget.onClose != null,
      openModels: widget.onOpenModels != null,
      splitDown: widget.onSplitDown != null,
      splitRight: widget.onSplitRight != null,
      delete: widget.onDelete != null,
      composer: widget.composerVisible,
      toggleComposer: widget.onToggleComposer != null,
      browser: widget.onToggleBrowser != null,
      browserOpen: widget.browserOpen,
      browserRunning: widget.browserRunning,
      zoomed: widget.zoomed,
      zoom: widget.onToggleZoom != null,
      dragId: widget.paneDrag?.ref.paneId,
      dragSize: widget.paneDrag?.size,
      starting: _startPhase,
    );
    if (_headerPresentation != presentation) {
      _headerPresentation = presentation;
      _header = _TerminalHeader(
        notifier: widget.notifier,
        session: session,
        notice: widget.notice,
        readOnly: widget.readOnly || session.readOnly,
        compact: widget.compactHeader,
        zoomed: widget.zoomed,
        onToggleZoom: widget.onToggleZoom == null
            ? null
            : () => widget.onToggleZoom?.call(),
        onToggleBrowser: widget.onToggleBrowser == null
            ? null
            : () => widget.onToggleBrowser?.call(),
        browserOpen: widget.browserOpen,
        browserRunning: widget.browserRunning,
        onClose: widget.onClose == null ? null : () => widget.onClose?.call(),
        onOpenModels: widget.onOpenModels == null
            ? null
            : () => widget.onOpenModels?.call(),
        onSplitDown: widget.onSplitDown == null
            ? null
            : () => widget.onSplitDown?.call(),
        onSplitRight: widget.onSplitRight == null
            ? null
            : () => widget.onSplitRight?.call(),
        onDelete: widget.onDelete == null
            ? null
            : () => widget.onDelete?.call(),
        onReconnect: () => unawaited(_takeControl()),
        paneDrag: widget.paneDrag,
        starting: _startPhase,
        pickerController: _pickerController,
      );
    }
    return TickerMode(enabled: widget.visible, child: _header!);
  }
}

/// A buffer anchor follows scrollback eviction/reflow while the pane is parked.
/// If its text or stream is replaced, Return can still focus the pane but must
/// not pretend that the old reading position survives.
class _ReadingBookmark implements TerminalReadingBookmark {
  _ReadingBookmark(
    this.owner,
    this.buffer,
    this.anchor,
    this.fraction,
    this.followTail,
    this.streamId,
  ) : text = buffer.lines[anchor.y].getText();
  final _TerminalPanelState owner;
  final Buffer buffer;
  final CellAnchor anchor;
  final double fraction;
  final bool followTail;
  final String? streamId;
  final String text;
  bool _released = false;
  bool _consumed = false;

  bool get valid =>
      !_released &&
      owner.mounted &&
      identical(owner._viewTerminal.buffer, buffer) &&
      owner.widget.session.streamId == streamId &&
      (followTail ||
          (anchor.attached && buffer.lines[anchor.y].getText() == text));

  @override
  bool restore() {
    if (_consumed || !valid) {
      dispose();
      return false;
    }
    _consumed = true;
    owner._cancelDialInertia();
    owner._readingReturn = this;
    owner._afterTerminalMounted(scrollToEnd: false);
    return true;
  }

  @override
  void dispose() {
    if (!_consumed) release();
  }

  void release() {
    if (_released) return;
    _released = true;
    if (anchor.attached) anchor.dispose();
    owner._readingBookmarks.remove(this);
    if (identical(owner._readingReturn, this)) owner._readingReturn = null;
  }
}

class _TerminalHeader extends StatelessWidget {
  final AppNotifier notifier;
  final TerminalSession session;
  final TerminalNotice? notice;
  final bool readOnly;
  final VoidCallback? onClose;
  final VoidCallback? onOpenModels;
  final VoidCallback? onSplitDown, onSplitRight;

  /// Ends the agent (with a confirmation), as the rail's row menu does. Null
  /// where the pane cannot name a live agent to end.
  final VoidCallback? onDelete;

  /// Retakes a dead or taken-over stream — the panel's `_takeControl`, so the
  /// chip and the in-pane band drive one path.
  final VoidCallback onReconnect;
  final bool compact;
  final VoidCallback? onToggleZoom;
  final bool zoomed;

  /// The agent's Browser globe, before ×; null where Browser is not offered.
  final VoidCallback? onToggleBrowser;
  final bool browserOpen, browserRunning;

  /// This strip's drag gesture, or null when there is nothing to drag.
  ///
  /// Null with a SINGLE pane, and then the strip is inert on purpose: there is
  /// no other tile to trade places with, so a drag would have no meaning to
  /// give it. It used to move the WINDOW here (window_manager's
  /// DragToMoveArea, left over from hiding the title bar) — but once AppKit's
  /// `startDragging` takes a gesture it keeps it, so the two meanings cannot
  /// share one drag. The window is moved from HarnessTopBar now.
  final PaneDragHandle? paneDrag;

  /// What the "Starting up…" chip says, or null when this pane is not waiting on a resting model.
  /// Drawn where the status chip goes, and only when there is no status: "Connecting" or
  /// "Reconnect" is the more urgent thing to know.
  final ModelStartPhase? starting;

  /// Opens this pane's model picker from the model note — see [GridModelPicker.controller].
  final GridModelPickerController? pickerController;

  const _TerminalHeader({
    required this.notifier,
    required this.session,
    this.notice,
    this.readOnly = false,
    this.onClose,
    this.onOpenModels,
    this.onSplitDown,
    this.onSplitRight,
    this.onDelete,
    required this.onReconnect,
    this.compact = false,
    this.onToggleZoom,
    this.zoomed = false,
    this.onToggleBrowser,
    this.browserOpen = false,
    this.browserRunning = false,
    this.paneDrag,
    this.starting,
    this.pickerController,
  });

  @override
  Widget build(BuildContext context) =>
      MediaQuery.withNoTextScaling(child: Builder(builder: _buildHeader));

  /// The header on a phone ([WorkspaceChrome.compactPaneHeaderAt]): the name
  /// first, the pane's state in words, agent and model behind one menu, and
  /// controls a finger can hit. Audit findings S2 and S1.
  Widget _phoneHeader(
    BuildContext context, {
    required String title,
    required TextStyle titleStyle,
    required String identityDetail,
    required TerminalNotice? status,
    required Color statusColor,
    required VoidCallback? statusAction,
    required ModelStartPhase? starting,
    required Agent? agent,
    required bool canChangeModel,
  }) {
    final machine = notifier.stateOf(session.machineId);
    final openAgentPicker = notifier.openAgentPicker;
    final changeAgent =
        agent != null &&
            openAgentPicker != null &&
            machine?.machine.isShared == false &&
            machine?.nodeOnline != false
        ? () => openAgentPicker(session.machineId, agent.id)
        : null;
    final changeModel =
        canChangeModel && onOpenModels != null && !readOnly && !session.readOnly
        ? pickerController?.open
        : null;
    return SizedBox(
      height: kFingerTarget,
      child: Padding(
        padding: const EdgeInsets.only(
          left: _stripPadding,
          right: grid.AppDesktop.paneCloseInset,
        ),
        child: LayoutBuilder(
          builder: (context, constraints) => Row(
            children: [
              Expanded(
                child: Tooltip(
                  message: identityDetail,
                  waitDuration: const Duration(milliseconds: 500),
                  child: GestureDetector(
                    behavior: HitTestBehavior.opaque,
                    onDoubleTap: () => unawaited(
                      showAgentRenameDialog(
                        context,
                        notifier,
                        session.machineId,
                        session.agentId,
                        session.agentName,
                      ),
                    ),
                    child: Text(
                      title,
                      key: const ValueKey('terminal-pane-title'),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: titleStyle,
                    ),
                  ),
                ),
              ),
              // A state in words says what the activity mark's ⊘ would.
              if (status == null)
                HarnessActivityMark(
                  app: notifier,
                  machineId: session.machineId,
                  agentId: session.agentId,
                ),
              if (status != null || starting != null) const SizedBox(width: 8),
              if (status != null)
                ConstrainedBox(
                  key: const ValueKey('pane-header-status'),
                  constraints: BoxConstraints(
                    maxWidth: constraints.maxWidth * .45,
                  ),
                  // Pressable (Take control, Reconnect): a finger's height.
                  child: fingerTarget(
                    enabled: statusAction != null,
                    _PaneStatusChip(
                      status: status,
                      color: statusColor,
                      onPressed: statusAction,
                      showsIcon: false,
                      labelWhenInert: true,
                      inertColor: session.inputNotSent ? statusColor : null,
                    ),
                  ),
                )
              else if (starting != null)
                PaneStartingChip(phase: starting, narrow: true),
              if (canChangeModel) _modelPicker(context, agent, menuOnly: true),
              fingerTarget(
                enabled: true,
                _PaneIdentityMenuButton(
                  engine: session.engineId,
                  agentLabel: agent == null
                      ? null
                      : HarnessAgentPicker.label(agent.engine ?? ''),
                  model: _modelLabel(agent),
                  onChangeAgent: changeAgent,
                  onChangeModel: changeModel,
                ),
              ),
              if (onClose != null)
                fingerTarget(
                  enabled: true,
                  PaneCloseButton(onPressed: onClose!),
                ),
            ],
          ),
        ),
      ),
    );
  }

  /// The agent's model as its header names it (#6271), for the identity menu; null where nothing named one.
  static String? _modelLabel(Agent? agent) {
    final shown = agentModel(
      local: agent?.gridModel,
      observed: agent?.modelName,
      effort: agent?.modelEffort,
    );
    return shown == null
        ? null
        : modelLabelWithEffort(shown.name, shown.effort);
  }

  /// This pane's model control: the header's label, or with [menuOnly] none,
  /// opened from elsewhere through [pickerController].
  GridModelPicker _modelPicker(
    BuildContext context,
    Agent? agent, {
    bool compact = false,
    bool menuOnly = false,
  }) => GridModelPicker(
    key: ValueKey(('pane-model', session.machineId, session.agentId)),
    paneHeader: true,
    menuOnly: menuOnly,
    onOpen: onOpenModels,
    enabled: !readOnly && !session.readOnly,
    compact: compact,
    notifier: notifier,
    machineId: session.machineId,
    currentModel: agent?.gridModel,
    subscriptionModel: agent?.modelName,
    subscriptionEffort: agent?.modelEffort,
    webSearch: agent?.gridWebSearch,
    engineLabel: session.engineId,
    controller: pickerController,
    onSelected: (model) => unawaited(
      notifier.retargetAgentToGridModel(
        session.machineId,
        session.agentId,
        model.id,
        gridName: model.grid,
      ),
    ),
    onUseOwnLogin: () =>
        unawaited(notifier.clearAgentGrid(session.machineId, session.agentId)),
    // Discovery opens the local Models popover. Selection above
    // continues to target this pane's existing session.
    onRunLocalModel: () => unawaited(
      notifier.runLocalModel(context, machineId: session.machineId),
    ),
  );

  Widget _buildHeader(BuildContext context) {
    TerminalFontScope.watch(context);
    final titleStyle = workspaceBarTextStyle(
      color: terminalThemeFor(
        grid.AppTheme.palette.value,
        terminalThemeStore.value,
      ).foreground,
    );
    // Not sent says what was lost, whichever way the terminal is coming back.
    final color = session.inputNotSent
        ? AppColors.danger
        : switch (session.status) {
            TerminalSessionStatus.controlling => AppColors.success,
            TerminalSessionStatus.opening ||
            TerminalSessionStatus.resyncing => AppColors.warning,
            TerminalSessionStatus.takenOver => AppColors.warning,
            TerminalSessionStatus.error => AppColors.danger,
            TerminalSessionStatus.closed => AppColors.mutedStrong,
          };
    final taker = session.takenOverBy?.label(
      (id) => notifier.stateOf(id)?.machine.displayName,
    );
    final canReconnect =
        notice == null &&
        !readOnly &&
        (session.status == TerminalSessionStatus.error ||
            session.status == TerminalSessionStatus.closed ||
            session.status == TerminalSessionStatus.takenOver);
    final state = switch (session.status) {
      TerminalSessionStatus.controlling => null,
      TerminalSessionStatus.opening => terminalNotice(
        label: 'Connecting',
        icon: AppIcons.refreshCw,
        detail: 'Connecting to this terminal. Retained output is read only.',
      ),
      TerminalSessionStatus.resyncing => terminalNotice(
        label: 'Restoring',
        icon: AppIcons.refreshCw,
        detail: 'Restoring this terminal. Retained output is read only.',
      ),
      TerminalSessionStatus.takenOver => terminalNotice(
        label: 'Take control',
        icon: AppIcons.lock,
        detail:
            'Read only: ${taker ?? 'another app'} controls this terminal. Take control moves input ownership to this app.',
      ),
      TerminalSessionStatus.error ||
      TerminalSessionStatus.closed => terminalNotice(
        label: 'Reconnect',
        icon: AppIcons.refreshCw,
        detail:
            session.errorMessage ??
            session.errorCode ??
            'This stream is closed. Retained output is read only.',
      ),
    };
    // While it is away the pill keeps that state beside Not sent, so away and back never look the same and the next key
    // isn't lost too; back, it is Not sent alone.
    const notSentWords = "What you typed while the link was down wasn't sent.";
    final status =
        notice ??
        (session.inputNotSent
            ? terminalNotice(
                label: state == null
                    ? 'Not sent'
                    : 'Not sent · ${state.label.toLowerCase()}',
                icon: AppIcons.circleAlert,
                detail: state == null
                    ? notSentWords
                    : '$notSentWords ${state.detail}',
                // Pressed, it does what the state's own pill did.
                actionLabel: canReconnect ? state?.label : null,
              )
            : state) ??
        // Watched, not controlled: said in words where the host labels pane
        // states (the web), where it was only a greyed model name.
        (session.readOnly && WorkspaceChrome.of(context).labelsPaneStatus
            ? terminalNotice(
                label: 'View only',
                icon: AppIcons.lock,
                detail: 'You can watch this terminal. Typing is off.',
              )
            : null);
    // A notice that carries its own way out owns the button — a machine that
    // needs linking asks for its password there. Otherwise the button is the
    // session's own reconnect, which a notice has always suppressed.
    final noticeAction = notice?.onAction;
    final statusAction = noticeAction ?? (canReconnect ? onReconnect : null);
    final starting = status == null ? this.starting : null;
    final machine = notifier.stateOf(session.machineId);
    final agent = machine?.agents
        .where((a) => a.id == session.agentId)
        .firstOrNull;
    final project = agent == null ? null : machine?.projectOf(agent);
    final machineName = machine?.machine.displayName ?? session.machineId;
    final title = session.agentName;
    // Started by another harness's agent: that harness by the name it shows
    // now, which the person may have changed since. Nothing when it is not
    // listed here any more: an id would mean nothing to them.
    final startedBy = agent?.parentAgentId == null
        ? null
        : machine?.agents
              .where((a) => a.id == agent!.parentAgentId)
              .firstOrNull
              ?.displayName;
    final identityDetail = [
      title,
      if (startedBy != null) 'Started by $startedBy',
      machineName,
      if (project != null) project.cwd,
      ?project?.branchDetail,
      'Double-click to rename',
    ].join('\n');
    // Reserve space for the pane-local model selector.
    // Engines without a picker keep their existing header width.
    // A guest's harness runs on its owner's plans: no model to move it to.
    final showModelPicker =
        modelPickerSupports(session.engineId) &&
        notifier.stateOf(session.machineId)?.machine.isSharedMachine != true;
    // Both text selectors keep their natural width until the title has yielded.
    final pickerWidth =
        (showModelPicker ? 232.0 : 0.0) + (agent != null ? 140.0 : 0.0);
    // A domain harness has a different identity from its coding agent. The
    // latter is already named by the selector on the right.
    final showIdentityMark = agent == null || agent.dsh != null;
    // A fork says so first: "forked from X" is the one fact about this pane
    // that the folder and the branch — shared with its source — cannot tell.
    final forkedFrom = agent?.forkedFrom;
    if (WorkspaceChrome.of(context)
        .compactPaneHeaderAt(MediaQuery.sizeOf(context).width)) {
      return _carried(
        _phoneHeader(
          context,
          title: title,
          titleStyle: titleStyle,
          identityDetail: identityDetail,
          status: status,
          statusColor: color,
          statusAction: statusAction,
          starting: starting,
          agent: agent,
          canChangeModel: showModelPicker,
        ),
      );
    }
    final header = SizedBox(
      height: terminalHeaderHeight(compact: compact),
      child: Padding(
        padding: const EdgeInsets.only(
          left: _stripPadding,
          right: grid.AppDesktop.paneCloseInset,
        ),
        child: LayoutBuilder(
          builder: (context, constraints) {
            final scale = grid.appTextScaleOf(context);
            final browserWidth = onToggleBrowser != null
                ? BrowserButton.width
                : 0.0;
            // The Browser globe takes room the rest of the header had, so the
            // header goes narrow that much sooner: a status chip squeezed past
            // its icon overflowed in a 600-point window.
            final narrow =
                constraints.maxWidth - browserWidth < 560 * math.max(1, scale);
            final controlsWidth =
                browserWidth + (onClose != null ? PaneHeaderButton.width : 0.0);
            final actionsWidth = pickerWidth + controlsWidth;
            // At the smallest widths, connection state takes the leading
            // mark's place so the pane name survives beside the fixed tools.
            final leadingStatus =
                compact && constraints.maxWidth < 280 && status != null;
            Widget statusButton() => Tooltip(
              message: '${status!.label}: ${status.detail}',
              child: IconButton(
                tooltip: status.actionLabel ?? status.label,
                onPressed: statusAction,
                icon: Icon(status.icon, size: 14),
                style: IconButton.styleFrom(
                  foregroundColor: color,
                  disabledForegroundColor: color,
                  fixedSize: const Size(28, 28),
                  minimumSize: const Size(28, 28),
                  padding: EdgeInsets.zero,
                  tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                ),
              ),
            );
            // Workspace panes show PR state once in the main status bar.
            // Standalone terminals retain their own PR badge.
            final showPr =
                !compact &&
                agent != null &&
                project?.shownBranch != null &&
                constraints.maxWidth >= 360 * math.max(1, scale);
            final badgeWidth = showPr ? (narrow ? 150.0 : 180.0) : 0.0;
            // The room the left side needs: the mark, the whole name as it will be drawn, and
            // the status beside it — capped at 45% so a very long name still leaves the right
            // side most of the header.
            double titleRoom() {
              final name = TextPainter(
                text: TextSpan(text: title, style: titleStyle),
                textDirection: TextDirection.ltr,
                textScaler: MediaQuery.textScalerOf(context),
                maxLines: 1,
              )..layout();
              final width = name.width;
              name.dispose();
              final statusRoom = status != null
                  ? 120.0
                  : starting != null
                  ? paneStartingChipWidth(
                      starting,
                      MediaQuery.textScalerOf(context),
                    )
                  : 16.0;
              return math.min(
                (showIdentityMark ? 27 : 0) + width + 8 + statusRoom + 8,
                constraints.maxWidth * .45,
              );
            }

            final desiredRightWidth = narrow
                ? math.max(
                    controlsWidth +
                        (showModelPicker ? 96.0 : 0.0) +
                        (agent != null ? 90.0 : 0.0) +
                        badgeWidth,
                    constraints.maxWidth * .36,
                  )
                : math.max(
                    actionsWidth + badgeWidth,
                    // Everything the name does not use. A fixed 55% left the folder and branch
                    // shortened to "…" beside a short name with half the header empty.
                    constraints.maxWidth - titleRoom(),
                  );
            // Budget the title's fixed neighbours too. An activity mark and
            // connection status must not consume the name's entire flex width
            // when the model/agent controls share a narrow split pane.
            final hasActivity =
                harnessActivity(notifier, session.machineId, session.agentId) !=
                null;
            final activityWidth = hasActivity
                ? workspaceBarCellSizeOf(context).width * 2
                : 0.0;
            final leadingWidth = leadingStatus
                ? 34.0
                : showIdentityMark
                ? 27.0
                : 0.0;
            final statusWidth = status != null && !leadingStatus
                ? 36.0
                : starting != null
                ? 8 +
                      paneStartingChipWidth(
                        starting,
                        MediaQuery.textScalerOf(context),
                        narrow: narrow,
                      )
                : 0.0;
            final minimumLeftWidth = compact
                ? 56 + leadingWidth + activityWidth + statusWidth + 8
                : 99.0;
            final rightWidth = math.min(
              compact ? actionsWidth : desiredRightWidth,
              math.max(0.0, constraints.maxWidth - minimumLeftWidth),
            );
            return Row(
              children: [
                if (leadingStatus)
                  statusButton()
                else if (agent != null && showIdentityMark)
                  EngineMark.forAgent(agent, size: 17)
                else if (showIdentityMark)
                  EngineMark(engine: session.engineId, size: 17),
                if (leadingStatus || showIdentityMark)
                  SizedBox(width: leadingStatus ? 6 : 10),
                Expanded(
                  child: LayoutBuilder(
                    builder: (context, inner) {
                      // Who started it, after the name, where the details row
                      // that says it in a wide header is not drawn: a pane in
                      // a tab has a compact header, and there it said so only
                      // in the name's tooltip (a clean VM, #1217). Never more
                      // than its share of the row, and never so much that the
                      // name, the marks and the status beside it go short;
                      // left out only where a few words would not fit at all.
                      final gap = workspaceBarCellSizeOf(context).width;
                      final chipRoom = status != null && !leadingStatus
                          ? (narrow ? 36.0 : constraints.maxWidth * .22) + 8
                          : starting != null
                          ? statusWidth + 8
                          : 0.0;
                      final startedRoom =
                          math.min(
                            inner.maxWidth * .45,
                            inner.maxWidth -
                                activityWidth -
                                chipRoom -
                                64 * math.max(1, scale),
                          ) -
                          gap;
                      final showStartedBy =
                          startedBy != null &&
                          (compact || narrow) &&
                          startedRoom >= 72 * math.max(1, scale);
                      return Row(
                        children: [
                          // Four parts to an Agent Messages mark's one while it
                          // shows; alone, the title has all the room.
                          Flexible(
                            flex: 4,
                            child: Tooltip(
                              message: identityDetail,
                              waitDuration: const Duration(milliseconds: 500),
                              child: GestureDetector(
                                behavior: HitTestBehavior.opaque,
                                onDoubleTap: () => unawaited(
                                  showAgentRenameDialog(
                                    context,
                                    notifier,
                                    session.machineId,
                                    session.agentId,
                                    session.agentName,
                                  ),
                                ),
                                child: Text(
                                  title,
                                  key: const ValueKey('terminal-pane-title'),
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: titleStyle,
                                ),
                              ),
                            ),
                          ),
                          HarnessActivityMark(
                            app: notifier,
                            machineId: session.machineId,
                            agentId: session.agentId,
                          ),
                          if (showStartedBy)
                            Padding(
                              padding: EdgeInsets.only(left: gap),
                              child: ConstrainedBox(
                                constraints: BoxConstraints(
                                  maxWidth: startedRoom,
                                ),
                                child: Text(
                                  'started by $startedBy',
                                  key: const ValueKey('pane-started-by'),
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: titleStyle.copyWith(
                                    color:
                                        (titleStyle.color ??
                                                grid.AppPalette.textPrimary)
                                            .withValues(alpha: .55),
                                  ),
                                ),
                              ),
                            ),
                          PaneSharedChips(
                            app: notifier,
                            machineId: session.machineId,
                            agentId: session.agentId,
                            style: titleStyle,
                          ),
                          PaneMessageMarkView(
                            controller: notifier.agentMessages,
                            machineId: session.machineId,
                            agentId: session.agentId,
                            style: titleStyle,
                          ),
                          if ((status != null && !leadingStatus) ||
                              starting != null ||
                              !compact)
                            const SizedBox(width: 8),
                          if (status != null && narrow && !leadingStatus)
                            statusButton()
                          else if (status != null && !leadingStatus)
                            ConstrainedBox(
                              constraints: BoxConstraints(
                                maxWidth: math.max(
                                  0,
                                  math.min(
                                    constraints.maxWidth * .22,
                                    constraints.maxWidth - actionsWidth - 110,
                                  ),
                                ),
                              ),
                              child: Align(
                                alignment: Alignment.centerLeft,
                                child: _PaneStatusChip(
                                  status: status,
                                  color: color,
                                  onPressed: statusAction,
                                  inertColor: session.inputNotSent
                                      ? color
                                      : null,
                                ),
                              ),
                            )
                          else if (status == null && starting != null && narrow)
                            PaneStartingChip(phase: starting, narrow: true)
                          else if (status == null && starting != null)
                            // Never wider than the room this row is sure to have: the name's
                            // share (at most 45%) or what the actions and the PR badge leave —
                            // less [_headerFurniture]. Its words shorten rather than push the
                            // row past the header's edge.
                            ConstrainedBox(
                              constraints: BoxConstraints(
                                maxWidth: math.max(
                                  0,
                                  math.min(
                                    constraints.maxWidth * .45 -
                                        _headerFurniture,
                                    constraints.maxWidth -
                                        actionsWidth -
                                        badgeWidth -
                                        _headerFurniture,
                                  ),
                                ),
                              ),
                              child: PaneStartingChip(phase: starting),
                            )
                          else if (!compact)
                            Padding(
                              padding: const EdgeInsets.all(4),
                              child: Tooltip(
                                message: 'Terminal connected',
                                child: Container(
                                  width: 8,
                                  height: 8,
                                  decoration: BoxDecoration(
                                    shape: BoxShape.circle,
                                    color: color,
                                  ),
                                ),
                              ),
                            ),
                        ],
                      );
                    },
                  ),
                ),
                const SizedBox(width: 8),
                // Keep sharing status outside the model/action width budget.
                // It follows the title and precedes the model and pane controls.
                if (agent != null && PaneShareStatus.visibleOf(context))
                  PaneShareBadge(
                    notifier: notifier,
                    machineId: session.machineId,
                    agentId: agent.id,
                    name: agent.displayName,
                    compact: narrow,
                  ),
                // Which of the three paths carries this pane's bytes. Absent for a local machine's own
                // terminal, which has no such distinction and so gets no badge.
                //
                // The wire word and the word a person reads differ for the middle state, deliberately:
                // the CLI sends 'turn' (it is a TURN allocation) but both middle and last are relays to
                // a reader, so they read as "relay" and "ws". 'relay' on the wire kept its original
                // meaning — the backend WebSocket — so an older CLI is never mislabelled.
                if (!compact && !narrow && session.linkMode != null)
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 2),
                    child: _LinkModeMark(mode: session.linkMode!),
                  ),
                ConstrainedBox(
                  constraints: BoxConstraints(
                    maxWidth: math.max(0, rightWidth - controlsWidth),
                  ),
                  child: PaneHeaderActions(
                    agentPicker: agent == null
                        ? null
                        : HarnessAgentControl(
                            app: notifier,
                            machineId: session.machineId,
                            agent: agent,
                            enabled:
                                machine?.machine.isShared == false &&
                                machine?.nodeOnline != false,
                          ),
                    trailing: showPr
                        ? ConstrainedBox(
                            constraints: BoxConstraints(maxWidth: badgeWidth),
                            child: PullRequestBadge(
                              compact: narrow,
                              foreground: notifier.foreground,
                              identity: (
                                session.machineId,
                                agent.id,
                                project?.cwd,
                                project?.shownBranch,
                              ),
                              read: () => notifier.readAgentPullRequest(
                                session.machineId,
                                agent.id,
                              ),
                            ),
                          )
                        : null,
                    modelPicker: showModelPicker
                        ? _modelPicker(context, agent, compact: narrow)
                        : null,
                    details: compact || narrow
                        ? null
                        : Tooltip(
                            message: [
                              if (forkedFrom != null)
                                'Forked from ${forkedFrom.name}',
                              if (startedBy != null) 'Started by $startedBy',
                              if (project != null) project.cwd,
                              ?project?.branchDetail,
                              machineName,
                            ].join('\n'),
                            child: PromptContextView(
                              contextData: PromptContext(
                                // This computer goes without saying.
                                machine: machine?.isLocalMachine == true
                                    ? null
                                    : machineName,
                                // The folder as it was chosen and its repository's branch;
                                // the full working folder is in the tooltip.
                                project: narrow ? null : project?.label,
                                // Not a branch Harness made up that waits for the
                                // session's name, nor a commit an agent checked out.
                                branch: narrow ? null : project?.shownBranch,
                                // Then who started it: the one fact a
                                // harness an agent opened beside it has
                                // that its folder cannot tell.
                                leading: narrow
                                    ? null
                                    : forkedFrom != null
                                    ? 'forked from ${forkedFrom.name}'
                                    : startedBy != null
                                    ? 'started by $startedBy'
                                    : null,
                              ),
                            ),
                          ),
                  ),
                ),
                if (onToggleBrowser != null)
                  BrowserButton(
                    open: browserOpen,
                    running: browserRunning,
                    onPressed: onToggleBrowser!,
                  ),
                if (onClose != null) PaneCloseButton(onPressed: onClose!),
              ],
            );
          },
        ),
      ),
    );
    return _carried(header);
  }

  /// [strip], carried by this pane's drag when it has one.
  Widget _carried(Widget strip) =>
      PaneCarry(handle: paneDrag, label: session.agentName, child: strip);
}

/// A pane's state as a chip: its icon and its word, the detail in the tooltip,
/// pressed for the way out it offers when it offers one.
class _PaneStatusChip extends StatelessWidget {
  const _PaneStatusChip({
    required this.status,
    required this.color,
    required this.onPressed,
    this.showsIcon = true,
    this.labelWhenInert = false,
    this.inertColor,
  });

  final TerminalNotice status;
  final Color color;
  final VoidCallback? onPressed;

  /// The color with nothing to press, where the state is a warning still (Not sent): otherwise the soft text color.
  final Color? inertColor;

  /// False on a phone, where the word is what the room is for.
  final bool showsIcon;

  /// True on a phone: a state with nothing to press is drawn as words, not
  /// as a disabled button a finger would try.
  final bool labelWhenInert;

  static const _padding = EdgeInsets.symmetric(horizontal: 6, vertical: 4);

  @override
  Widget build(BuildContext context) {
    final content = Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        if (showsIcon) ...[
          Icon(status.icon, size: 14),
          const SizedBox(width: 6),
        ],
        Flexible(
          child: Text(
            // The chip names the STATE; what pressing it does is in the
            // tooltip and in `actionLabel`. "Link required" that can be
            // pressed reads better than a bare verb where every neighbour is
            // a status.
            status.label,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: grid.AppType.monoLabel(fontWeight: FontWeight.w400),
          ),
        ),
      ],
    );
    return Tooltip(
      message: status.detail,
      child: labelWhenInert && onPressed == null
          ? Padding(
              padding: _padding,
              child: IconTheme.merge(
                data: IconThemeData(color: inertColor ?? AppColors.textSoft),
                child: DefaultTextStyle.merge(
                  style: TextStyle(color: inertColor ?? AppColors.textSoft),
                  child: content,
                ),
              ),
            )
          : TextButton(
              onPressed: onPressed,
              style: TextButton.styleFrom(
                foregroundColor: color,
                disabledForegroundColor: inertColor ?? AppColors.textSoft,
                minimumSize: Size.zero,
                tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                padding: _padding,
              ),
              child: content,
            ),
    );
  }
}

/// Agent and model behind one control, for a phone's header: the engine's
/// mark, and a menu with a row for each picker the header would show.
class _PaneIdentityMenuButton extends StatelessWidget {
  const _PaneIdentityMenuButton({
    required this.engine,
    required this.agentLabel,
    required this.model,
    required this.onChangeAgent,
    required this.onChangeModel,
  });

  final String? engine;
  final String? agentLabel;
  final String? model;
  final VoidCallback? onChangeAgent, onChangeModel;

  Future<void> _open(BuildContext context) async {
    final box = context.findRenderObject() as RenderBox?;
    final overlay =
        Overlay.of(context).context.findRenderObject() as RenderBox?;
    if (box == null || overlay == null) return;
    final origin = box.localToGlobal(Offset.zero, ancestor: overlay);
    final choice = await showPaneMenu<VoidCallback>(
      context: context,
      // Opened by a press: no row is lit until the pointer picks one.
      focusFirst: false,
      position: RelativeRect.fromLTRB(
        origin.dx,
        origin.dy + box.size.height,
        overlay.size.width - origin.dx - box.size.width,
        0,
      ),
      minWidth: 220,
      maxWidth: 320,
      children: (close) => [
        for (final (title, detail, action) in [
          ('Agent', agentLabel, onChangeAgent),
          ('Model', model, onChangeModel),
        ])
          if (action != null)
            paneMenuItem(
              onTap: () => close(action),
              child: fingerTarget(
                enabled: true,
                PaneMenuRow(selected: false, title: title, status: detail),
              ),
            ),
      ],
    );
    // Run once the menu has closed and handed focus back.
    choice?.call();
  }

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    final foreground = terminalThemeFor(
      grid.AppTheme.palette.value,
      terminalThemeStore.value,
    ).foreground;
    final enabled = onChangeAgent != null || onChangeModel != null;
    return WorkspaceBarControl(
      label: 'Agent and model',
      tooltip: [?agentLabel, ?model].join(' · '),
      foreground: foreground,
      onPressed: enabled ? () => unawaited(_open(context)) : null,
      builder: (context, emphasized) => SizedBox(
        height: workspaceBarControlHeight(context),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            EngineMark(engine: engine, size: 14, enabled: enabled),
            Icon(
              AppIcons.chevronDown,
              size: 12,
              color: foreground.withValues(alpha: emphasized ? 1 : .75),
            ),
          ],
        ),
      ),
    );
  }
}

/// A lock in the cursor's cell, for a terminal that cannot be typed into.
class _CursorLockPainter extends CustomPainter {
  _CursorLockPainter({
    required this.source,
    required this.terminal,
    required this.host,
    required this.color,
    super.repaint,
  });

  final Terminal source;
  final TerminalViewState? Function() terminal;
  final RenderBox? Function() host;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final render = terminal()?.renderTerminal;
    final box = host();
    if (render == null || box == null || !render.attached) return;
    final buffer = source.buffer;
    final at = box.globalToLocal(
      render.localToGlobal(
        render.getOffset(CellOffset(buffer.cursorX, buffer.absoluteCursorY)),
      ),
    );
    final cell = render.cellSize;
    final icon = AppIcons.lock;
    final glyph = TextPainter(
      text: TextSpan(
        text: String.fromCharCode(icon.codePoint),
        style: TextStyle(
          fontFamily: icon.fontFamily,
          package: icon.fontPackage,
          fontSize: cell.height * .8,
          color: color,
        ),
      ),
      textDirection: TextDirection.ltr,
    )..layout();
    glyph.paint(
      canvas,
      at +
          Offset(
            (cell.width - glyph.width) / 2,
            (cell.height - glyph.height) / 2,
          ),
    );
    glyph.dispose();
  }

  @override
  bool shouldRepaint(_CursorLockPainter old) =>
      !identical(old.source, source) || old.color != color;
}

/// The emulator's change notices as a [Listenable], to repaint by.
class _TerminalChanges implements Listenable {
  const _TerminalChanges(this.terminal);

  final Terminal terminal;

  @override
  void addListener(VoidCallback listener) => terminal.addListener(listener);

  @override
  void removeListener(VoidCallback listener) =>
      terminal.removeListener(listener);
}

/// A domain harness's verdict on the agent's workspace, in one word or one count.
///
/// Green "Ready" is the harness's one machine fact — fab-ready, every gate passed. Red carries the
/// error count, amber the warning count when nothing blocks, grey "Checked" a clean run that the
/// harness still would not call ready. The summary rides in the tooltip; the findings themselves
/// live in the harness's own viewer, which is the pane beside this one.
/// The pane header's transport badge: a compact topology for the path carrying terminal bytes.
///
/// The three shapes describe one hop, an intermediate hop, and a central server respectively. That
/// makes the modes distinguishable without colour while keeping the badge small enough for a four-pane
/// layout. The wire name `relay` still means the backend WebSocket; only its human-facing label is WS.
/// Underlines the link under the pointer, in each span's own text colour —
/// the terminal's cells carry no underline for it, so this paints on top.
class _LinkUnderlinePainter extends CustomPainter {
  _LinkUnderlinePainter({
    required this.spans,
    required this.source,
    required this.terminal,
    required this.host,
    super.repaint,
  });

  final List<TerminalLinkSpan> spans;
  final Terminal source;
  final TerminalViewState? Function() terminal;
  final RenderBox? Function() host;

  @override
  void paint(Canvas canvas, Size size) {
    if (spans.isEmpty) return;
    final render = terminal()?.renderTerminal;
    final box = host();
    if (render == null || box == null || !render.attached) return;
    final lines = source.buffer.lines;
    final cell = render.cellSize;
    final thickness = math.max(1.0, cell.height / 16).roundToDouble();
    final paint = Paint()..strokeWidth = thickness;
    for (final span in spans) {
      if (span.row >= lines.length) continue;
      final from = box.globalToLocal(
        render.localToGlobal(
          render.getOffset(CellOffset(span.start, span.row)),
        ),
      );
      final y = from.dy + cell.height - thickness;
      if (y < 0 || y > size.height) continue;
      paint.color = render.resolveForegroundColor(
        lines[span.row].getForeground(span.start),
      );
      canvas.drawLine(
        Offset(from.dx, y),
        Offset(from.dx + (span.end - span.start + 1) * cell.width, y),
        paint,
      );
    }
  }

  @override
  bool shouldRepaint(_LinkUnderlinePainter old) => !identical(old.spans, spans);
}

class _LinkModeMark extends StatelessWidget {
  final String mode;

  const _LinkModeMark({required this.mode});

  @override
  Widget build(BuildContext context) {
    final (icon, color, label) = switch (mode) {
      'p2p' => (
        AppIcons.link2,
        AppColors.success,
        'P2P · Direct peer connection',
      ),
      'turn' => (
        AppIcons.waypoints,
        AppColors.warning,
        'TURN · Via Cloudflare relay',
      ),
      _ => (
        AppIcons.server,
        AppColors.mutedStrong,
        'WS · Via Harness WebSocket relay',
      ),
    };
    return Tooltip(
      message: label,
      child: Icon(icon, size: 14, color: color, semanticLabel: label),
    );
  }
}

/// The band over a pane another client took the stream of. It says what
/// happened, that keys go nowhere, and how to get it back — the header's chip
/// carries the same fact, but at 11pt in a corner it was being read by nobody,
/// and people sat typing. Taken-over only, not closed/error: see
/// [_TerminalPanelState._inputBlocked] for why those keep the chip alone.
///
/// ⏎ is named on the button itself and in the line under the title, always:
/// the first cut showed it only once the terminal held focus and hid the line
/// on a compact header, which is every pane in swarm mode — so the one thing
/// a person needed to know was the one thing the band left out.
///
/// While the pane is retaking the stream [busy] is set and the band keeps its
/// place with the button swapped for a spinner, so answering it does not jump
/// the layout.
class _ControlBanner extends StatelessWidget {
  final bool busy;

  /// A key was just typed into the pane; see [_TerminalPanelState._nudgeControlBanner].
  final bool nudged;
  final int nudge;
  final VoidCallback? onTakeControl;

  /// On the Take control button, for the panel to tell a press on it.
  final Key? buttonKey;

  /// Who has the terminal now, when the daemon said (`terminal_closed.takenBy`,
  /// or `terminal_ready.heldBy` for a watcher — the fleet's current name for
  /// that machine when this app knows it); null from an older daemon or a
  /// taker that did not introduce itself.
  final String? takerName;

  /// The holder of the watched terminal let it go (`terminal_free`): nobody
  /// has it, and the button still takes it.
  final bool free;

  /// The pane-level notice this band is speaking for instead, when it is one a
  /// person can act on. Null for the takeover band above.
  final TerminalNotice? notice;

  /// False where the host hides key hints ([WorkspaceChrome.showsKeyHints]):
  /// the band names the click alone, and its button draws no ⏎. Audit S8.
  final bool keyHints;

  const _ControlBanner({
    required this.busy,
    required this.nudged,
    required this.nudge,
    required this.onTakeControl,
    this.buttonKey,
    this.takerName,
    this.free = false,
    this.keyHints = true,
  }) : notice = null;

  /// The band for a notice that offers a way out — the same strip, the same
  /// wording rules, so a pane never grows a second one. The header's chip says
  /// the same thing in a corner; this is where it can be read.
  const _ControlBanner.notice(TerminalNotice this.notice)
    : busy = false,
      nudged = false,
      nudge = 0,
      onTakeControl = null,
      buttonKey = null,
      takerName = null,
      free = false,
      keyHints = true;

  String get title => notice != null
      ? notice!.label
      : busy
      ? 'Taking control…'
      : free
      ? 'Nobody controls this terminal'
      : takerName == null
      ? 'Another app took control of this terminal'
      : '$takerName took control of this terminal';

  /// What the band says under its title. Without key hints (the web) it
  /// names the gesture: a tap on a phone's or tablet's browser, a click on a
  /// computer's. Audit S8.
  String? detailFor(TargetPlatform platform) {
    if (notice != null) return notice!.detail;
    if (busy) return null;
    final touch =
        platform == TargetPlatform.iOS || platform == TargetPlatform.android;
    final press = touch ? 'tap' : 'click';
    if (nudged) {
      return keyHints
          ? 'Keys are ignored — press ⏎ to take control.'
          : 'Keys are ignored — $press here to take control.';
    }
    return keyHints
        ? 'Typing is paused. Click here or press ⏎ to take control.'
        : touch
        ? 'Typing is paused. Tap here to take control.'
        : 'Typing is paused. Click here to take control.';
  }

  /// Whether there is something to press on this band: Take control, or a
  /// notice's button. "Taking control…" and a notice that only reports
  /// (Starting, Connecting…) have none.
  bool get _press => switch (notice) {
    final notice? =>
      (notice.actionLabel != null && notice.onAction != null) ||
          (notice.secondaryLabel != null && notice.onSecondary != null),
    null => onTakeControl != null,
  };

  @override
  Widget build(BuildContext context) =>
      _BandOnScreen(press: _press, child: _band(context));

  Widget _band(BuildContext context) {
    grid.AppTheme.watch(context);
    // A notice that failed is red; everything else on this strip is the amber
    // of "paused, and you can do something about it".
    final ink = notice != null && notice!.icon == AppIcons.circleAlert
        ? AppColors.danger
        : AppColors.warning;
    final detail = detailFor(defaultTargetPlatform);
    // A phone's band is pressed with a finger: its buttons are that tall.
    final finger = workspaceIsCompact(context);
    final reduceMotion = MediaQuery.disableAnimationsOf(context);
    // Composited over the pane's own ground, as [UpdateNotice] is over the
    // window's: the terminal theme behind this band may be any colour, and a
    // bare 12% wash would read differently on each of them.
    return Semantics(
      container: true,
      liveRegion: true,
      child: Stack(
        children: [
          // The flash is the ground only. Re-keyed per nudge so each ignored
          // key restarts it from full, and kept OUT of the content's ancestry
          // so the button is not remounted (and does not lose focus or hover)
          // on every keystroke.
          Positioned.fill(
            child: TweenAnimationBuilder<double>(
              key: ValueKey(nudge),
              tween: Tween(begin: 1, end: 0),
              duration: reduceMotion
                  ? Duration.zero
                  : const Duration(milliseconds: 450),
              curve: Curves.easeOut,
              builder: (context, flash, _) {
                final wash = ink.withValues(alpha: 0.12 + 0.18 * flash);
                return DecoratedBox(
                  decoration: BoxDecoration(
                    color: Color.alphaBlend(wash, grid.AppPalette.panelBg),
                    border: Border(
                      bottom: BorderSide(color: ink.withValues(alpha: 0.55)),
                    ),
                  ),
                );
              },
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(14, 10, 12, 10),
            child: LayoutBuilder(
              builder: (context, constraints) {
                // A quarter-width tile at large text cannot seat the sentence
                // and the button on one line; there the button takes a line of
                // its own under the title rather than running off the edge.
                final narrow =
                    constraints.maxWidth < 340 * grid.appTextScaleOf(context);
                final lead = notice != null
                    ? Icon(notice!.icon, size: 16, color: ink)
                    : !busy
                    ? Icon(AppIcons.lock, size: 16, color: ink)
                    : SizedBox(
                        width: 16,
                        height: 16,
                        child: CircularProgressIndicator(
                          strokeWidth: 2,
                          color: ink,
                        ),
                      );
                final text = Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: grid.AppType.mono(
                        color: AppColors.text,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    if (detail != null) ...[
                      const SizedBox(height: 2),
                      Text(
                        detail,
                        maxLines: narrow ? 1 : 2,
                        overflow: TextOverflow.ellipsis,
                        style: grid.AppType.body(
                          color: nudged ? ink : AppColors.textSoft,
                          height: 1.3,
                        ),
                      ),
                    ],
                  ],
                );
                // A press anywhere on the band takes the stream back (the
                // panel's Listener over the whole body); the text needs no
                // gesture of its own.
                final prose = MouseRegion(
                  cursor: SystemMouseCursors.basic,
                  child: Row(
                    children: [
                      lead,
                      const SizedBox(width: 10),
                      Expanded(child: text),
                    ],
                  ),
                );
                final primary = notice != null
                    ? (notice!.actionLabel == null
                          ? null
                          : _ControlBannerButton(
                              label: notice!.actionLabel!,
                              onPressed: notice!.onAction,
                              showReturnKey: false,
                              finger: finger,
                            ))
                    : busy
                    ? null
                    : _ControlBannerButton(
                        key: buttonKey,
                        onPressed: onTakeControl,
                        showReturnKey: keyHints,
                        finger: finger,
                      );
                final secondary = notice?.secondaryLabel;
                final button = secondary == null
                    ? primary
                    : Wrap(
                        spacing: 8,
                        runSpacing: 8,
                        alignment: WrapAlignment.end,
                        children: [
                          TextButton(
                            onPressed: notice!.onSecondary,
                            style: TextButton.styleFrom(
                              minimumSize: Size(0, finger ? kFingerTarget : 28),
                              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                              visualDensity: finger
                                  ? VisualDensity.standard
                                  : VisualDensity.compact,
                            ),
                            child: Text(
                              secondary,
                              style: grid.AppType.mono(
                                fontWeight: FontWeight.w500,
                              ),
                            ),
                          ),
                          ?primary,
                        ],
                      );
                if (narrow) {
                  return Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      prose,
                      if (button != null) ...[
                        const SizedBox(height: 8),
                        Align(alignment: Alignment.centerRight, child: button),
                      ],
                    ],
                  );
                }
                return Row(
                  children: [
                    Expanded(child: prose),
                    if (button != null) ...[const SizedBox(width: 12), button],
                  ],
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}

/// Counts its band in [TerminalPanel.bandsOnScreen] while it has a press and
/// is on screen: a tab behind, a pane zoomed past and a shared pane's output
/// behind its Comments or viewer are kept mounted offstage with their tickers
/// off, and a band there covers nothing. One scrolled out of the pane area
/// still counts: telling would take a look at every band after every frame,
/// and counting it only keeps the card waiting.
class _BandOnScreen extends StatefulWidget {
  const _BandOnScreen({required this.press, required this.child});

  /// The band has something to press. One with nothing is never counted:
  /// the card may stand over it.
  final bool press;
  final Widget child;

  @override
  State<_BandOnScreen> createState() => _BandOnScreenState();
}

class _BandOnScreenState extends State<_BandOnScreen> {
  bool _counted = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _recount();
  }

  @override
  void didUpdateWidget(_BandOnScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    _recount();
  }

  void _recount() =>
      _count(widget.press && TickerMode.valuesOf(context).enabled);

  @override
  void dispose() {
    _count(false);
    super.dispose();
  }

  /// After the frame, so the corner yields on the next one: the count's
  /// listeners rebuild, which a build or an unmount may not cause.
  void _count(bool onScreen) {
    if (onScreen == _counted) return;
    _counted = onScreen;
    final change = onScreen ? 1 : -1;
    WidgetsBinding.instance.addPostFrameCallback(
      (_) => TerminalPanel._bandsOnScreen.value += change,
    );
  }

  @override
  Widget build(BuildContext context) => widget.child;
}

/// `Take control ⏎` — the action with its key drawn on it, in the button's own
/// ink rather than [KeyCap]'s well fill, which would sit as a grey square on
/// the accent.
class _ControlBannerButton extends StatelessWidget {
  final VoidCallback? onPressed;
  final String label;

  /// ⏎ is drawn only where the key really does this — taking the stream back
  /// (`_onTerminalKey`). A notice's action has no chord behind it.
  final bool showReturnKey;

  /// A finger's height ([kFingerTarget]) on a phone; a mouse's elsewhere.
  final bool finger;
  const _ControlBannerButton({
    super.key,
    required this.onPressed,
    this.label = 'Take control',
    this.showReturnKey = true,
    this.finger = false,
  });

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final onAccent = scheme.onSurface;
    return FilledButton(
      onPressed: onPressed,
      style: FilledButton.styleFrom(
        backgroundColor: Color.alphaBlend(
          scheme.onSurface.withValues(alpha: .10),
          scheme.surface,
        ),
        foregroundColor: scheme.onSurface,
        side: BorderSide(color: scheme.onSurface.withValues(alpha: .14)),
        minimumSize: Size(0, finger ? kFingerTarget : 28),
        padding: const EdgeInsets.fromLTRB(12, 0, 8, 0),
        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
        visualDensity: finger ? VisualDensity.standard : VisualDensity.compact,
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Flexible(
            child: Text(
              label,
              style: grid.AppType.mono(fontWeight: FontWeight.w500),
            ),
          ),
          if (showReturnKey) ...[
            const SizedBox(width: 8),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
              decoration: BoxDecoration(
                border: Border.all(color: onAccent.withValues(alpha: 0.6)),
                borderRadius: BorderRadius.circular(4),
              ),
              child: Semantics(
                label: 'Return',
                child: Icon(AppIcons.cornerDownLeft, size: 12, color: onAccent),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// Image/file transfer progress with a cancel action, kept in the pane's corner.
class _TransferProgressBadge extends StatelessWidget {
  final String label;
  final double? fraction;
  final VoidCallback onCancel;
  const _TransferProgressBadge({
    required this.label,
    required this.fraction,
    required this.onCancel,
  });

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    final percentLabel = fraction == null
        ? ''
        : ' · ${(fraction! * 100).round()}%';
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
      decoration: BoxDecoration(
        color: grid.AppPalette.panelBg.withValues(alpha: 0.93),
        border: Border.all(color: AppColors.borderStrong),
        borderRadius: BorderRadius.circular(4),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  '$label$percentLabel',
                  overflow: TextOverflow.ellipsis,
                  style: grid.AppType.mono(
                    color: AppColors.textSoft,
                    fontWeight: FontWeight.w500,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              InkWell(
                onTap: onCancel,
                child: Text(
                  'CANCEL',
                  style: grid.AppType.mono(
                    color: AppColors.textSoft,
                    fontWeight: FontWeight.w500,
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),
          ClipRRect(
            borderRadius: BorderRadius.circular(3),
            child: LinearProgressIndicator(
              minHeight: 4,
              value: fraction,
              backgroundColor: AppColors.border,
              color: AppColors.accent,
            ),
          ),
        ],
      ),
    );
  }
}
