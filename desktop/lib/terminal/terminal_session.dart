import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart' show PlatformException;
import 'package:archive/archive.dart' show ZLibDecoder;
import 'package:path/path.dart' as p;
import 'package:xterm/xterm.dart';

import '../core/crash_log.dart';
import '../core/sleep_aware.dart';
import '../logging/app_log.dart';
import '../logging/redact.dart';
import '../measurement/terminal_measure.dart';
import '../state/sent_messages.dart' show SentMessages;
import 'terminal_binary.dart';
import 'terminal_input.dart';
import 'terminal_viewport.dart';

typedef TerminalFrameSender = Future<bool> Function(
  String type,
  Map<String, dynamic> payload,
);
typedef TerminalBinarySender = Future<bool> Function(TerminalBinaryFrame frame);

enum TerminalSessionStatus {
  closed,
  opening,
  controlling,
  resyncing,
  takenOver,
  error,
}

/// Who a terminal client is, as it says on `terminal_open` (`client`) and as
/// the daemon repeats to the client it displaces (`terminal_closed.takenBy`) —
/// so the banner can say "Mac mini took control" rather than "another app".
/// Self-declared: every client of a machine is the same account's, and the
/// daemon has no better name for a relayed desktop or a phone. [machineId] is
/// a desktop's own machine in the fleet, so the receiver can show that
/// machine's current name over the one declared.
class TerminalClientDescriptor {
  const TerminalClientDescriptor({
    required this.kind,
    required this.name,
    this.machineId,
  });

  /// `desktop`, `phone`, … — one lower-case word.
  final String kind;
  final String name;
  final String? machineId;

  static const nameMax = 64;

  Map<String, dynamic> toJson() => {
    'kind': kind,
    'name': name,
    if (machineId != null) 'machineId': machineId,
  };

  /// The wire shape, or null for anything else — a daemon that predates the
  /// field sends nothing, and a malformed one is treated the same.
  static TerminalClientDescriptor? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final kind = raw['kind'];
    final name = raw['name'];
    final machineId = raw['machineId'];
    if (kind is! String || !RegExp(r'^[a-z]{1,16}$').hasMatch(kind)) {
      return null;
    }
    if (name is! String) return null;
    final clean = name.replaceAll(RegExp(r'[\u0000-\u001f\u007f]'), ' ').trim();
    if (clean.isEmpty || clean.length > nameMax) return null;
    if (machineId != null &&
        (machineId is! String ||
            !RegExp(r'^[a-f0-9]{16,64}$').hasMatch(machineId))) {
      return null;
    }
    return TerminalClientDescriptor(
      kind: kind,
      name: clean,
      machineId: machineId as String?,
    );
  }

  /// The name to show: the fleet's current name for [machineId] when the
  /// caller knows one, else the name the client declared.
  String label(String? Function(String machineId) resolveMachine) {
    final id = machineId;
    final fleet = id == null ? null : resolveMachine(id)?.trim();
    return fleet == null || fleet.isEmpty ? name : fleet;
  }
}

/// A paste whose clipboard is still being read, or whose picture is on its way to the agent, and what came after it, in
/// its order ([TerminalSession.readPaste]).
class _ReadingPaste {
  /// [ends]: it sends or ends a line. [again]: it is one more paste. [go] is told whether it goes or is dropped.
  final waiting = <({bool ends, bool again, void Function(bool goes) go})>[];

  /// What waited, to be told once.
  List<({bool ends, bool again, void Function(bool goes) go})> takeWaiting() {
    final taken = [...waiting];
    waiting.clear();
    return taken;
  }

  /// Its answer comes too late: a key dropped it, or the stream it was for ended.
  bool dropped = false;

  /// Done once the clipboard was read, for the paste behind it to be read at once.
  final read = Completer<void>();

  /// What was read, while it uploads.
  Object? picture;

  /// Says that a line did not go, as this picture is still on its way.
  void Function()? kept;

  /// Says that a key dropped it: as a picture once it is read, for then nothing else waits on its read.
  void Function(bool picture)? told;

  /// Whether a message sent now takes a paste with it: no line ended since the last one.
  bool get attached {
    for (final one in waiting.reversed) {
      if (one.ends || one.again) return one.again;
    }
    return true;
  }
}

/// Transient progress for an in-flight [TerminalSession.pasteImage]/[TerminalSession.pasteFile]
/// chunked upload. `bytesWritten` reflects the daemon's own per-chunk ACKs, not bytes merely handed
/// to the local socket.
class UploadProgress {
  const UploadProgress({
    required this.label,
    required this.bytesWritten,
    required this.totalBytes,
  });

  /// The image/file name shown in the overlay — a filename for a file upload, a generic word for
  /// an image (which carries no name of its own).
  final String label;
  final int bytesWritten;
  final int totalBytes;

  double get percent =>
      totalBytes <= 0 ? 0 : (bytesWritten / totalBytes).clamp(0, 1);

  UploadProgress copyWith({int? bytesWritten, int? totalBytes}) =>
      UploadProgress(
        label: label,
        bytesWritten: bytesWritten ?? this.bytesWritten,
        totalBytes: totalBytes ?? this.totalBytes,
      );
}

/// Internal bookkeeping for one in-flight upload — see [TerminalSession._uploadBytes]. Two
/// Completers rather than one, since "the daemon accepted the announcement" and "the transfer is
/// over (however it ended)" are resolved at different points and by different frames.
class _ActiveUpload {
  Completer<bool> beginAccepted = Completer<bool>();
  final Completer<bool> finished = Completer<bool>();

  /// Why the daemon refused the last begin, as it said it.
  String? refusal;

  /// Bytes the daemon has confirmed holding (`terminal_chunked_upload_progress`).
  int acked = 0;
  Completer<void>? _ackWaiter;

  void ack(int bytes) {
    if (bytes <= acked) return;
    acked = bytes;
    final waiter = _ackWaiter;
    _ackWaiter = null;
    waiter?.complete();
  }

  /// Completes when the daemon next confirms more of the upload.
  Future<void> nextAck() => (_ackWaiter ??= Completer<void>()).future;
}

/// What a daemon answers a begin while it still holds an upload for the same pane. This pane runs
/// one upload at a time, so that one is an upload it already gave up on.
const _uploadAlreadyInProgress =
    'an upload is already in progress on this pane';

/// One controller stream for one remote Harness agent.
///
/// Sequence corruption is recovered with bounded resync retries and one clean
/// reopen. Transport loss still freezes input until the user opens a session.
class TerminalSession extends ChangeNotifier {
  static const protocolVersion = 3;

  /// [errorCode] after [transportLost]: the link dropped, not the terminal.
  static const disconnectedCode = 'TERMINAL_DISCONNECTED';
  static const minCols = 40;
  static const maxCols = 300;
  static const minRows = 12;
  static const maxRows = 120;

  final String machineId;
  final String agentId;
  String agentName;

  /// The engine the pane runs — what `terminal_ready` said, until the daemon
  /// says otherwise. Not final: a terminal tile becomes a Claude tile the
  /// moment `claude` is typed into it (and a terminal again when it exits),
  /// and the stream underneath is the same tmux pane throughout, so the
  /// session is told rather than reopened — see [setEngineId].
  String? engineId;
  final TerminalFrameSender send;
  final TerminalBinarySender sendBinary;

  /// What became of the messages sent from here; null for a harness somebody shared, whose agent isn't this app's.
  SentMessages? sent;

  /// Whether this session's computer reads the app's marks on what it puts in the agent's box (`marksPuts` in its
  /// `terminal_capabilities_result`, #6217): then the app's own puts go marked ([appPaste], [appInput], an upload with
  /// `app`) and each message says `marksPuts`, so it goes in with them and waits for anyone else's. Read at each put, as
  /// the computer's answer can come or change after the session is made. Elsewhere nothing is marked: an older computer
  /// would drop the new kinds, and gets exactly what it got before.
  bool Function() marksPutsAvailable = _readsNoMarks;

  static bool _readsNoMarks() => false;

  /// A picture, a file or a paste is in the agent's own prompt since the last line went: the next message goes with it.
  bool _attached = false;

  final Duration resyncTimeout;

  /// How long an upload may wait for the daemon to confirm another chunk before it is taken as
  /// lost on the way and given up (see [_uploadBytes]).
  final Duration uploadStallTimeout;

  /// The progress of the last upload given up because it stalled; null once another starts.
  UploadProgress? lastStalledUpload;
  final bool _readOnly;
  bool get readOnly => _readOnly;

  // A controllable clock keeps coalescing tests independent of host scheduling.
  final DateTime Function() _now;

  /// Lets input batching tests hold the clock inside the four-millisecond window under host load.
  @visibleForTesting
  late DateTime Function() inputClockForTest = _now;

  /// Forces a fresh transport dial (see `WsConn.forceReconnect`) — called once when the very first
  /// `terminal_open` never gets a `terminal_ready` back within [resyncTimeout]. Covers the relay
  /// going stale silently (the relayed machine's own Harness process restarted, dropping its E2EE
  /// session without the transport ever closing) so a reconnect looks like a couple of extra seconds
  /// of "attaching" instead of a hang the user has to notice and manually retry.
  final Future<void> Function()? onOpenStalled;

  /// This client's own introduction, sent with every `terminal_open`; null
  /// for a viewer that never takes control and so is never anyone's taker.
  final TerminalClientDescriptor? client;

  /// Whether the next `terminal_open` may TAKE the terminal from whoever holds
  /// it. A terminal has one controller, and an ordinary open wins it — which is
  /// right when a person on THIS window asks for a pane whose holder the band
  /// shows them (Take control, a click in a live watched pane), and wrong for
  /// every other reason a pane attaches: a tab another Mac opened arriving over
  /// the desk, a reconnect, a machine answering its agent list, the dial
  /// turning. Those open with `takeover: false` and are answered as a WATCHER
  /// (the daemon attaches tmux read-only and the person typing keeps the
  /// terminal), or `CONTROL_LEASE_HELD` if the race is lost. A person's open of
  /// a pane whose holder nobody can see is an arrival ([armArrival]): polite
  /// first, and the session raises the claim itself once the answer names a
  /// holder who is not a guest.
  ///
  /// ⚠️ **A claim arms ONE open.** Lowered again the moment an open it armed
  /// is answered, because from then on this session HOLDS the lease and its
  /// later opens rest on holding it. Left standing, it would outlive the
  /// gesture: a window reconnecting hours later would take the terminal off
  /// whoever had it by then, with nobody having touched this Mac at all.
  ///
  /// ⚠️ Only meaningful against a daemon that advertises `noTakeover`; an older
  /// one ignores the key and takes over regardless, so the caller checks first
  /// — `MachineState.terminalNoTakeoverAvailable`.
  bool get takeover => _takeover;

  /// ⚠️ **Setting the claim drops a pending arrival ([armArrival]).** The
  /// latest write decides what the next open claims: an automatic open lowers
  /// it (the pane-retry sweep, a machine's reattach, the rewatch after a
  /// takeover) and a Take control raises it, and an arrival kept under either
  /// would decide the answer to an open no person arrived for.
  set takeover(bool value) {
    _takeover = value;
    _arrival = false;
  }

  bool _takeover;

  /// A person arrived ([armArrival]) and the open that answers it has not been
  /// answered yet.
  bool _arrival = false;

  /// A person opens a pane whose holder is unknown (its stream ended, it has
  /// none yet, or another client took it without saying who): the next open is
  /// polite, and once it is answered as a watcher of a holder who is not a
  /// guest, the session takes the terminal with one forced open. A guest of a
  /// shared harness keeps it: only the owner's own Take control, on a band
  /// that names her, takes from her (#5035, #5348, #5358; the phone's #5329).
  ///
  /// ⚠️ **It rides only the open a person's gesture sent.** Lowered when that
  /// open is answered (`terminal_ready`, or a polite `CONTROL_LEASE_HELD`), by
  /// every write of [takeover], and by the session's own recovery
  /// ([_recoverByReopen]), so an arrival whose open never answered cannot wait
  /// for the next open nobody asked for and take the terminal then.
  ///
  /// ⚠️ **Polite first, then a takeover: one more round trip, only when another
  /// app holds it.** A free terminal is controlled by the polite open itself.
  void armArrival() {
    _takeover = false;
    _arrival = true;
  }

  /// What the open now in flight asked for — [takeover] as it was when that
  /// frame was built. The two differ when the claim is written while that open
  /// is out: only the open's own claim tells a polite refusal from a lost race.
  bool _openAskedTakeover = true;

  /// Whether the stream this session holds is a WATCHER: real output, live, but
  /// another client drives it and the daemon refuses anything typed here. Told
  /// by `readOnly` on `terminal_ready`. A normal state, not a failure — the
  /// pane shows the band and its "Take control" button. Reset by every open
  /// and every end of a stream ([_endStream]), so it never outlives the stream
  /// it describes.
  bool watching = false;

  /// Who drives the terminal this session watches, as `terminal_ready.heldBy`
  /// names them, or while reopening to watch after a takeover ([rewatching])
  /// the taker `terminal_closed.takenBy` named; null while controlling, from
  /// an older daemon, or once the holder left. Cleared by every open and every
  /// end of a stream ([_endStream]).
  TerminalClientDescriptor? heldBy;

  /// The holder of a watched terminal let it go (`terminal_free`), so nobody
  /// controls it until someone takes it. Reset by every open and every end of
  /// a stream ([_endStream]): a taker is somebody, and only the next open says
  /// who holds it now.
  bool holderLeft = false;

  /// Asked when another client takes this terminal (`TERMINAL_TAKEN_OVER`):
  /// true reopens at once as a watcher, so the pane keeps showing what the
  /// taker does instead of freezing on the last screen. The owner keeps
  /// watching a guest who took a write-shared harness (#5035).
  bool Function(TerminalClientDescriptor? takenBy)? keepWatchingAfterTakeover;

  /// The generation of the watcher open a takeover started, until its
  /// `terminal_ready`; see [rewatching].
  int? _rewatchGeneration;

  /// Reopening as a watcher after a takeover ([keepWatchingAfterTakeover]),
  /// until that open is answered.
  bool get rewatching =>
      _rewatchGeneration == _generation &&
      status == TerminalSessionStatus.opening;

  /// A guest of a shared harness drives this terminal: they took it from this
  /// session, or this session watches them. Apps never take such a pane
  /// without a person asking.
  bool get heldByGuest =>
      (status == TerminalSessionStatus.takenOver &&
          takenOverBy?.kind == 'guest') ||
      (watching && heldBy?.kind == 'guest');

  /// Taken, with no taker named: a polite open refused (`CONTROL_LEASE_HELD`
  /// names no holder), an older daemon's takeover, or a taker that did not
  /// introduce itself. Whoever holds the terminal is unknown here, possibly a
  /// guest, so only a gesture aimed at this pane forces it (#5358).
  bool get takenByUnknown =>
      status == TerminalSessionStatus.takenOver && takenOverBy == null;

  TerminalSession({
    required this.machineId,
    required this.agentId,
    required this.agentName,
    required this.engineId,
    required this.send,
    required this.sendBinary,
    this.client,
    this.onOpenStalled,
    this._takeover = true,
    bool readOnly = false,
    this.resyncTimeout = const Duration(seconds: 4),
    this.uploadStallTimeout = const Duration(seconds: 30),
    DateTime Function()? now,
    TerminalMeasure? measure,
  }) : _now = now ?? DateTime.now,
       measure = measure ?? terminalMeasure,
       _typing = (measure ?? terminalMeasure).typing(),
       // ignore: prefer_initializing_formals
       _readOnly = readOnly {
    terminal = _newTerminal();
  }

  late Terminal terminal;

  /// Where this session's typing is timed (#5138). The panel feeds it the
  /// pane's scrolling.
  final TerminalMeasure measure;
  final TypingProbe _typing;

  /// The terminal is drawing output: what it writes back now answers the
  /// program's query and is not a key.
  bool _drawing = false;
  TerminalSessionStatus status = TerminalSessionStatus.closed;
  String? streamId;

  /// How this pane's terminal bytes are currently reaching it — one of:
  ///
  ///   'p2p'   direct WebRTC, ICE nominated a direct candidate pair.
  ///   'turn'  WebRTC too, but ICE could only manage a relay pair, so Cloudflare TURN carries it.
  ///   'relay' no data channel at all; the bytes ride the backend WebSocket.
  ///
  /// Only ever set for a `harness link connect`-linked remote machine (the CLI never sends this frame
  /// for a local machine's own terminal, which has no such distinction), and reset alongside [streamId]
  /// so a stale mode can never survive into the next stream.
  String? linkMode;
  String? errorCode;
  String? errorMessage;

  /// This app ended the stream itself ([close]). A dead stream is reattached automatically
  /// (`AppNotifier` pane retries); one this app closed on purpose is not. Cleared by the next open.
  bool closedHere = false;

  /// Who took this terminal, while [status] is [TerminalSessionStatus.takenOver]
  /// and the daemon said (`terminal_closed.takenBy`); null from an older daemon
  /// or a taker that did not introduce itself — "another app", then.
  TerminalClientDescriptor? takenOverBy;
  int cols = 80;
  int rows = 24;

  /// Set while an image/file upload is in flight ([pasteImage]/[pasteFile]); `null` otherwise. The
  /// terminal panel's overlay shows a progress pill exactly when this is non-null.
  UploadProgress? uploadProgress;
  _ActiveUpload? _activeUpload;

  String? _openRequestId;
  int? _expectedSeq;
  int _lastRenderedSeq = -1;
  int _framesSinceAck = 0;
  int _renderedSinceAckBytes = 0;
  int _inputSeq = 0;

  /// The last `expectedSeq` a TERMINAL_INPUT_INVALID realigned the counter to.
  /// The daemon refuses every in-flight frame it cannot accept, each naming
  /// the SAME expected seq; only the first of those may rewind the counter,
  /// or frames accepted since would be re-sent under numbers already used.
  int? _lastRealignedTo;
  int _resizeSeq = 0;
  bool _resyncRequested = false;
  int _resyncAttempts = 0;
  int _autoReopenAttempts = 0;
  bool _openStallRecovered = false;
  bool _disposed = false;
  int _generation = 0;
  final _remoteCursorVisible = ValueNotifier(true);

  /// The program's cursor visibility, independent of the local blink phase.
  /// Views can stop their cursor clock while the program draws its own caret.
  /// This is separate from session notifications: an escape sequence must not
  /// rebuild the workspace or change input ownership.
  ValueListenable<bool> get remoteCursorVisibility => _remoteCursorVisible;

  /// Counts the pastes too long to send: one over the 6 MiB a paste frame
  /// carries, or one a relay refused over its 512 KiB. A pane says so on each.
  ValueListenable<int> get pastesTooLong => _pastesTooLong;
  final _pastesTooLong = ValueNotifier(0);

  /// The last frame this session sent up was a paste. A relay answers a frame
  /// it refuses in order and names none (`TERMINAL_BINARY_REJECTED`), so a
  /// refusal while this holds is that paste's.
  bool _pasteSentLast = false;

  bool _cursorBlinkPhaseVisible = true;
  List<int> _utf8Tail = const [];
  final List<int> _inputBytes = [];
  Timer? _heartbeat;
  int _heartbeatTick = 0;
  DateTime? _lastStreamActivityAt;

  /// When the oldest input frame still waiting for the stream to answer went out; null when nothing
  /// typed is waiting. See [_inputAnswered].
  DateTime? _inputUnansweredSince;
  Timer? _ackTimer;
  Timer? _inputTimer;
  Timer? _resizeTimer;
  DateTime? _lastInputFlushAt;
  DateTime? _lastResizeFlushAt;
  Timer? _resyncTimer;
  Timer? _scrollTimer;
  bool? _pendingScrollUp;
  int _pendingScrollLines = 0;
  int? _pendingCols;
  int? _pendingRows;
  TerminalViewport? _viewport;
  ({int cols, int rows})? _measuredViewport;
  final Completer<({int cols, int rows})> _viewportSize = Completer();
  Future<void> _renderTail = Future<void>.value();
  Future<void> _inputSendTail = Future<void>.value();
  _ReadingPaste? _readingPaste;

  /// A picture that uploads for longer than [_pictureWait]: keys go meanwhile, but no line does until it is through.
  _ReadingPaste? _slowPicture;

  bool get acceptsInput =>
      !readOnly &&
      !watching &&
      status == TerminalSessionStatus.controlling &&
      streamId != null;

  /// Grok's CLI declares terminal mouse-tracking (so tmux defers wheel bytes to it, same as any
  /// alt-buffer program) but doesn't correctly handle wheel reports itself — confirmed live: it
  /// echoes the raw SGR escape bytes into its own prompt as literal characters instead of
  /// scrolling. Its alt-buffer scroll gestures route through the daemon's tmux copy-mode
  /// (`sendScrollCommand`/`terminal_scroll`) instead of the raw `mouseInput` path every other
  /// engine already uses correctly.
  bool get scrollViaTmuxCopyMode => engineId == 'grok';

  void renameAgent(String name) {
    final cleanName = name.trim();
    if (cleanName.isEmpty || cleanName == agentName) return;
    agentName = cleanName;
    notifyListeners();
  }

  /// The daemon re-labelled this pane's engine (`agent_synced` with a new
  /// `engine`): the header mark, the model picker and the scroll strategy
  /// follow, over the stream already open.
  void setEngineId(String? engine) {
    if (engine == engineId) return;
    engineId = engine;
    notifyListeners();
  }

  Future<void> open({
    int initialCols = 80,
    int initialRows = 24,
    bool waitForViewportSize = false,
  }) => _open(
    initialCols: initialCols,
    initialRows: initialRows,
    waitForViewportSize: waitForViewportSize,
    resetRecovery: true,
    preserveTerminal: false,
  );

  /// Reconnect the same agent without discarding its last usable screen.
  /// Input resumes only after the replacement stream's first keyframe.
  /// [force] is a person asking: it arms one takeover and reopens a stream this
  /// session is merely watching, which is what the band's "Take control" does.
  /// A watcher is taken whatever it is doing: `opening` from its
  /// `terminal_ready` until its first screen, or resyncing, as on the phone.
  /// [redial] false keeps an unanswered open from forcing a fresh dial of the machine's link
  /// ([onOpenStalled]): an automatic retry must not knock the machine's other panes over.
  ///
  /// ⚠️ **The claim rides only the open sent here.** A reopen that sends
  /// nothing (an open already out, a live stream) leaves [takeover] and a
  /// pending arrival ([armArrival]) as they were: the open out is decided by
  /// its own answer, and a claim raised with no open would ride the next one,
  /// which nobody asked for (#5358).
  Future<void> reopen({bool force = false, bool redial = true}) async {
    if (_disposed) return;
    if (!(force && watching) &&
        (status == TerminalSessionStatus.opening ||
            status == TerminalSessionStatus.controlling ||
            status == TerminalSessionStatus.resyncing)) {
      return;
    }
    if (force) takeover = true;
    await _open(
      initialCols: _measuredViewport?.cols ?? cols,
      initialRows: _measuredViewport?.rows ?? rows,
      waitForViewportSize: false,
      resetRecovery: true,
      preserveTerminal: true,
      allowRedial: redial,
    );
  }

  bool _isCurrent(int generation) => !_disposed && generation == _generation;

  Future<void> _open({
    required int initialCols,
    required int initialRows,
    required bool waitForViewportSize,
    required bool resetRecovery,
    required bool preserveTerminal,
    bool allowRedial = true,
  }) async {
    if (_disposed) return;
    closedHere = false;
    final generation = ++_generation;
    _cancelTimers();
    _abortActiveUpload();
    _inputBytes.clear();
    _pendingScrollUp = null;
    _pendingScrollLines = 0;
    _lastInputFlushAt = null;
    _lastResizeFlushAt = null;
    _lastStreamActivityAt = null;
    _inputUnanswered('reopen');
    _renderTail = Future<void>.value();
    _inputSendTail = Future<void>.value();
    _endStream();
    errorCode = null;
    errorMessage = null;
    takenOverBy = null;
    _expectedSeq = null;
    _lastRenderedSeq = -1;
    _framesSinceAck = 0;
    _renderedSinceAckBytes = 0;
    _inputSeq = 0;
    _lastRealignedTo = null;
    _resizeSeq = 0;
    _utf8Tail = const [];
    _cursorBlinkPhaseVisible = true;
    _resyncRequested = false;
    _resyncAttempts = 0;
    if (resetRecovery) {
      _autoReopenAttempts = 0;
      _openStallRecovered = !allowRedial;
    }
    cols = _clampCols(initialCols);
    rows = _clampRows(initialRows);
    if (!preserveTerminal) terminal = _newTerminal()..resize(cols, rows);
    status = TerminalSessionStatus.opening;
    _remoteCursorVisible.value = true;
    _openRequestId =
        'term_${DateTime.now().microsecondsSinceEpoch}_${Random.secure().nextInt(1 << 31)}';
    notifyListeners();

    if (waitForViewportSize) {
      try {
        final measured = await _viewportSize.future.timeout(
          const Duration(seconds: 2),
        );
        if (!_isCurrent(generation) ||
            status != TerminalSessionStatus.opening) {
          return;
        }
        cols = _clampCols(measured.cols);
        rows = _clampRows(measured.rows);
        if (!preserveTerminal) terminal.resize(cols, rows);
        notifyListeners();
      } on TimeoutException {
        // Keep the conservative fallback when the terminal viewport cannot be
        // measured; the normal resize path will reconcile it after attach.
      }
    }

    if (!_isCurrent(generation) || status != TerminalSessionStatus.opening) {
      return;
    }

    final openPayload = {
      'protocolVersion': protocolVersion,
      'requestId': _openRequestId,
      'agentId': agentId,
      'cols': cols,
      'rows': rows,
      'compression': const ['zlib', 'none'],
      if (client != null) 'client': client!.toJson(),
      // `false` asks the daemon to leave whoever holds the terminal alone and
      // hand this one a watcher; `true` takes it. Said on every writable open,
      // because a guest's relay sends only an explicit key to the write path
      // (#5035); a read-only session says nothing and stays on the read path.
      if (!_readOnly) 'takeover': takeover,
    };
    _openAskedTakeover = takeover;
    var sent = await send('terminal_open', openPayload);
    if (!_isCurrent(generation) ||
        status != TerminalSessionStatus.opening ||
        streamId != null) {
      return;
    }
    if (!sent) {
      // Most commonly transient: the local transport is mid-reconnect at this exact instant (e.g.
      // right after the app itself just started, or another machine's relay hiccupped a moment ago).
      sent = await _recoverAndResend(openPayload, generation);
    }
    if (!_isCurrent(generation) ||
        status != TerminalSessionStatus.opening ||
        streamId != null) {
      return;
    }
    if (!sent) {
      transportLost('Could not send terminal_open');
      return;
    }
    // An immediate ready/keyframe can arrive before send() resolves. Its
    // watchdog or live stream must not be replaced by an open timeout.
    if (status != TerminalSessionStatus.opening || streamId != null) return;
    // Armed unconditionally (not just on reopen attempts): a `terminal_open` sent through a silently
    // stale relay session never gets ANY reply — nothing else would ever notice or recover from that.
    _resyncTimer?.cancel();
    _resyncTimer = SleepAwareTimer(
      resyncTimeout,
      () => unawaited(_handleOpenTimeout(openPayload, generation)),
    );
  }

  /// The armed-on-every-open watchdog fired: no `terminal_ready` arrived in time even though the send
  /// itself succeeded — the relay session was silently stale (ciphertext for a dead E2EE session gets
  /// dropped, not rejected). Force a fresh dial and resend the SAME open request (same `requestId`, so
  /// a late reply for the original still matches) before giving up.
  Future<void> _handleOpenTimeout(
    Map<String, dynamic> openPayload,
    int generation,
  ) async {
    if (!_isCurrent(generation) ||
        status != TerminalSessionStatus.opening ||
        streamId != null) {
      return;
    }
    final sent = await _recoverAndResend(openPayload, generation);
    if (!_isCurrent(generation) ||
        status != TerminalSessionStatus.opening ||
        streamId != null) {
      return;
    }
    if (sent) {
      _resyncTimer?.cancel();
      _resyncTimer = SleepAwareTimer(
        resyncTimeout,
        () => unawaited(_handleOpenTimeout(openPayload, generation)),
      );
      return;
    }
    _fail(
      'TERMINAL_RESYNC_TIMEOUT',
      _autoReopenAttempts > 0
          ? 'Terminal did not reopen after resync failed.'
          : 'Harness did not respond — check your connection.',
    );
  }

  /// Shared recovery for both open-failure paths (`send()` itself failing, and `terminal_ready` never
  /// arriving): force a fresh transport dial (see `WsConn.forceReconnect`), then poll-resend — a forced
  /// relay redial is a REAL network round trip (fresh E2EE handshake for a relayed machine), and
  /// `forceReconnect()` resolving only means the redial STARTED, not that the transport is ready again.
  /// Bounded by [_openStallRecovered] (one forced reconnect per open) and a fixed poll budget, so a
  /// persistently broken connection still fails closed instead of retrying forever.
  Future<bool> _recoverAndResend(
    Map<String, dynamic> openPayload,
    int generation,
  ) async {
    final recover = onOpenStalled;
    if (_openStallRecovered || recover == null) return false;
    _openStallRecovered = true;
    try {
      await recover();
    } catch (_) {
      // Still worth polling for readiness even if the forced reconnect itself errored.
    }
    for (var attempt = 0; attempt < 10; attempt++) {
      if (!_isCurrent(generation) ||
          status != TerminalSessionStatus.opening ||
          streamId != null) {
        return false;
      }
      if (await send('terminal_open', openPayload)) return true;
      await Future.delayed(const Duration(milliseconds: 300));
    }
    return false;
  }

  /// Returns true when [type] belongs to this session's protocol.
  Future<bool> handleFrame(String type, Map<String, dynamic> payload) async {
    if (_disposed) return false;
    switch (type) {
      case 'terminal_ready':
        if (status != TerminalSessionStatus.opening ||
            payload['requestId'] != _openRequestId ||
            payload['agentId'] != agentId ||
            payload['protocolVersion'] != protocolVersion) {
          return true;
        }
        streamId = payload['streamId'] as String?;
        if (streamId == null || streamId!.isEmpty) {
          _fail('TERMINAL_READY_INVALID', 'Harness returned no stream id');
          return true;
        }
        // Which kind of stream came back. A watcher renders the terminal and
        // may not type into it; the band says who has it and offers to ask.
        watching = payload['readOnly'] == true;
        heldBy = watching
            ? TerminalClientDescriptor.fromJson(payload['heldBy'])
            : null;
        _rewatchGeneration = null;
        // The claim is spent here, whatever the answer: a controller holds the
        // lease, and every later open of its own rests on holding it rather
        // than on a gesture nobody has made since; a watcher took nothing, and
        // a Take control pressed while this open was out is not carried into
        // the next one. See [takeover]. An arrival is spent with it, and is
        // decided below on the flag as it came in.
        final arrival = _arrival;
        takeover = false;
        _resyncTimer?.cancel();
        _resyncTimer = null;
        // The open-timeout path resends the same requestId, so two answers
        // can match before the first screen: the second replaces the first
        // beat, which would otherwise run on unreferenced, past dispose.
        _heartbeat?.cancel();
        _heartbeatTick = 0;
        _heartbeat = Timer.periodic(const Duration(seconds: 5), (timer) {
          final slept = sleptSinceTick(timer, _heartbeatTick);
          _heartbeatTick = timer.tick;
          unawaited(_sendHeartbeat(afterSleep: slept));
        });
        _armInitialKeyframeWatchdog();
        // A person arrived and another app holds the terminal: take it with
        // one forced open, unless a guest holds it (see [armArrival]). A
        // read-only answer that names nobody takes too, as on the phone.
        if (arrival && watching && heldBy?.kind != 'guest') {
          appLog.info(
            'terminal',
            'arrival takes machine=$machineId agent=$agentId '
                'holder=${heldBy?.kind ?? 'unknown'}',
          );
          unawaited(reopen(force: true));
        }
        return true;
      case 'terminal_keyframe':
      case 'terminal_output':
        _fail(
          'TERMINAL_BINARY_REQUIRED',
          'Harness sent terminal bulk data as JSON',
        );
        return true;
      case 'terminal_chunked_upload_begin_result':
        if (!_matchesStream(payload)) return true;
        final accepted = payload['accepted'] == true;
        if (_activeUpload?.beginAccepted.isCompleted == false) {
          _activeUpload!.refusal = accepted
              ? null
              : payload['reason']?.toString();
          _activeUpload!.beginAccepted.complete(accepted);
        }
        // Older daemons only sent this text. A vanished stream cannot accept input or upload
        // chunks; retain its screen and reopen once, without replaying the failed paste.
        if (!accepted &&
            (payload['code'] == 'TERMINAL_STREAM_NOT_FOUND' ||
                payload['reason'] ==
                    'no live terminal stream for this pane (reopen it and try again)')) {
          await _recoverByReopen(reason: 'TERMINAL_STREAM_NOT_FOUND');
        }
        return true;
      case 'terminal_chunked_upload_progress':
        if (!_matchesStream(payload)) return true;
        final bytesWritten = (payload['bytesWritten'] as num?)?.toInt();
        final totalBytes = (payload['totalBytes'] as num?)?.toInt();
        // Until its begin is answered, what comes is about an upload cancelled before it.
        if (_activeUpload?.beginAccepted.isCompleted == false) return true;
        if (bytesWritten != null) _activeUpload?.ack(bytesWritten);
        if (bytesWritten != null &&
            totalBytes != null &&
            uploadProgress != null) {
          uploadProgress = uploadProgress!.copyWith(
            bytesWritten: bytesWritten,
            totalBytes: totalBytes,
          );
          notifyListeners();
        }
        return true;
      case 'terminal_paste_image_result':
      case 'terminal_paste_file_result':
        if (!_matchesStream(payload)) return true;
        final upload = _activeUpload;
        if (upload != null &&
            upload.beginAccepted.isCompleted &&
            !upload.finished.isCompleted) {
          upload.finished.complete(true);
        }
        return true;
      case 'terminal_link_mode':
        if (!_matchesStream(payload)) return true;
        final mode = payload['mode']?.toString();
        // Allow-list, not a blind assign: an older CLI knows only 'p2p'/'relay', a newer one may learn
        // values this build cannot draw, and either way linkMode must stay something the header has an
        // icon for. An unknown value leaves the previous state alone rather than blanking it.
        if (mode == 'p2p' || mode == 'turn' || mode == 'relay') {
          linkMode = mode;
          notifyListeners();
        }
        return true;
      case 'terminal_free':
        if (!_matchesStream(payload) || !watching) return true;
        heldBy = null;
        holderLeft = true;
        notifyListeners();
        return true;
      case 'terminal_closed':
        if (!_matchesStream(payload)) return true;
        _generation++;
        _cancelTimers();
        _endStream();
        final code = payload['code']?.toString();
        final takenOver = code == 'TERMINAL_TAKEN_OVER';
        final takenBy = takenOver
            ? TerminalClientDescriptor.fromJson(payload['takenBy'])
            : null;
        if (takenOver && keepWatchingAfterTakeover?.call(takenBy) == true) {
          _abortActiveUpload();
          // A watcher's open: the taker keeps the terminal, this pane shows it.
          takeover = false;
          // The generation `_open` takes first thing, so its own notice
          // already reads as [rewatching].
          _rewatchGeneration = _generation + 1;
          unawaited(
            _open(
              initialCols: _measuredViewport?.cols ?? cols,
              initialRows: _measuredViewport?.rows ?? rows,
              waitForViewportSize: false,
              resetRecovery: true,
              preserveTerminal: true,
            ),
          );
          // The band names the taker until the watcher's `terminal_ready`
          // names whoever holds it by then.
          heldBy = takenBy;
          notifyListeners();
          return true;
        }
        status = takenOver
            ? TerminalSessionStatus.takenOver
            : TerminalSessionStatus.closed;
        errorCode = takenOver ? code : null;
        takenOverBy = takenBy;
        errorMessage = takenOver
            ? (takenOverBy == null
                  ? 'Another client connected to this terminal.'
                  : '${takenOverBy!.name} connected to this terminal.')
            : payload['reason']?.toString();
        _abortActiveUpload();
        notifyListeners();
        return true;
      case 'terminal_error':
        final errorStream = payload['streamId'];
        final errorRequest = payload['requestId'];
        if (errorStream != null && errorStream != streamId) return true;
        if (errorRequest != null && errorRequest != _openRequestId) return true;
        final errorCode = payload['code']?.toString() ?? 'TERMINAL_ERROR';
        // A rejected paste (empty, or over the daemon's sanity ceiling) never touched tmux — the
        // stream itself is completely fine, so this must not freeze it the way a real transport/
        // protocol failure does. `debugPrint` only: there is no dedicated per-action failure surface
        // to show the user something better than silence, and silence beats losing the terminal.
        // A malformed upload chunk (bad seq/size) is the same shape of non-event for the same
        // reason — nothing it describes ever reached tmux either.
        if (errorCode == 'TERMINAL_PASTE_INVALID' ||
            errorCode == 'TERMINAL_CHUNKED_UPLOAD_INVALID') {
          _abortActiveUpload();
          notifyListeners();
          debugPrint(
            'TerminalSession: paste rejected: ${payload['message'] ?? errorCode}',
          );
          return true;
        }
        // A refused INPUT frame never reached tmux either: the stream is fine, only our counter
        // disagrees with the daemon's (a frame dropped on this side while resyncing, say). A daemon
        // that says what it expects gets realigned in place — the refused keystroke is gone either
        // way, and the person retypes it — and an older one that does not gets a fresh stream. What
        // it must NOT get is the frozen pane this used to be: every later keystroke was refused too,
        // and a working terminal read as a dead one.
        if (errorCode == 'TERMINAL_INPUT_INVALID') {
          final expected = payload['expectedSeq'];
          if (expected is int && expected >= 0) {
            // A stale duplicate: the daemon refused several in-flight frames
            // at once, each naming this same seq, and the counter has since
            // moved on from it and been accepted. Rewinding again would put the
            // next keystroke under a number the daemon has already taken.
            // Safe because its expectation only ever grows and its errors
            // arrive in order — a NEW gap always names a larger seq.
            if (expected == _lastRealignedTo) return true;
            _lastRealignedTo = expected;
            _inputSeq = expected;
            // Bytes still waiting in the coalescer are kept: they are numbered
            // on the way out, after this, so they go under the right seq.
            debugPrint(
              'TerminalSession: input seq realigned to $expected '
              '(${payload['reason'] ?? payload['message'] ?? 'no reason given'})',
            );
            notifyListeners();
          } else {
            _inputBytes.clear();
            unawaited(_recoverByReopen(reason: 'TERMINAL_INPUT_INVALID'));
          }
          return true;
        }
        // The daemon no longer holds this stream (it closed it while its link to the backend was
        // down, say) and said so because this session asked (`reportMissing`). Reopen in place now
        // rather than waiting out 15 s of silence and three resyncs (2026-10-16).
        if (errorCode == 'TERMINAL_STREAM_NOT_FOUND') {
          unawaited(_recoverByReopen(reason: 'TERMINAL_STREAM_NOT_FOUND'));
          return true;
        }
        // A polite open, refused: another client is driving this terminal and
        // this open asked not to take it from them. Not a failure, and it must
        // not read as one — `error` is what the notifier's reattach sweep
        // retries, which would ask again for as long as the other client stayed.
        // `takenOver` already means "someone else has it, and only a person
        // gets it back", which is exactly this.
        //
        // Only for an open that ASKED to be polite: the daemon answers the same
        // code to an ordinary open that lost a race, and that one keeps the
        // retry it has always had, below.
        if (errorCode == 'CONTROL_LEASE_HELD' && !_openAskedTakeover) {
          // The open an arrival rode is answered: a later open is nobody's
          // arrival. See [armArrival].
          _arrival = false;
          _cancelTimers();
          _endStream();
          status = TerminalSessionStatus.takenOver;
          this.errorCode = 'TERMINAL_TAKEN_OVER';
          errorMessage = 'Another client is using this terminal.';
          notifyListeners();
          return true;
        }
        // A genuine mid-transfer failure (the daemon couldn't write the clipboard/disk, or the
        // pty write itself failed) IS treated like a real transport/protocol failure — same as
        // TERMINAL_PASTE_FAILED already is, since it may mean the pty is in an unknown state.
        // `_fail` itself resolves any in-flight upload (see `_abortActiveUpload`), so there is
        // nothing extra to do here for TERMINAL_PASTE_IMAGE_FAILED/TERMINAL_PASTE_FILE_FAILED.
        _fail(errorCode, payload['message']?.toString());
        return true;
      case 'terminal_transport_error':
        final code = payload['code']?.toString();
        if (code == 'TERMINAL_BINARY_REJECTED' && _pasteSentLast) {
          _pastesTooLong.value++;
        }
        _pasteSentLast = false;
        transportLost(code ?? 'Terminal relay rejected the frame');
        return true;
      default:
        return false;
    }
  }

  Future<void> handleBinary(TerminalBinaryFrame frame) async {
    if (_disposed || frame.streamId != streamId) return;
    final generation = _generation;
    _renderTail = _renderTail
        .then((_) async {
          if (!_isCurrent(generation) || frame.streamId != streamId) return;
          final bytes = _decodeBinaryBytes(frame);
          if (bytes == null) {
            await _requestResync('TERMINAL_BINARY_DECODE_FAILED');
            return;
          }
          if (frame.kind == TerminalBinaryKind.keyframe) {
            final nextCols = frame.cols;
            final nextRows = frame.rows;
            if (nextCols == null || nextRows == null) {
              await _requestResync('TERMINAL_KEYFRAME_INVALID');
              return;
            }
            // Publish a complete screen atomically. A damaged snapshot must
            // leave the retained screen available while resync recovers.
            final decoded = _decodeUtf8(_prepareKeyframeBytes(bytes));
            final replacement = _newTerminal(bindCallbacks: false)
              ..resize(_clampCols(nextCols), _clampRows(nextRows))
              ..write(decoded.text);
            _bindTerminal(replacement);
            terminal = replacement;
            cols = _clampCols(nextCols);
            rows = _clampRows(nextRows);
            _utf8Tail = decoded.tail;
            _cursorBlinkPhaseVisible = true;
            _remoteCursorVisible.value = terminal.cursorVisibleMode;
            _expectedSeq = frame.seq + 1;
            _lastRenderedSeq = frame.seq;
            _resyncRequested = false;
            _resyncAttempts = 0;
            _autoReopenAttempts = 0;
            errorCode = null;
            errorMessage = null;
            takenOverBy = null;
            _resyncTimer?.cancel();
            _resyncTimer = null;
            status = TerminalSessionStatus.controlling;
            _noteGapEnded();
            _lastStreamActivityAt = _now();
            _inputAnswered('keyframe');
            // A fresh screen is no key's echo: the keys in flight are lost.
            _typing.reset();
            _markForAck(bytes.length);
            notifyListeners();
            final measured = _measuredViewport;
            if (measured != null) {
              _pendingCols = measured.cols;
              _pendingRows = measured.rows;
            }
            if (_pendingCols != null && _pendingRows != null) {
              unawaited(_flushResize());
            }
            return;
          }
          if (frame.kind == TerminalBinaryKind.sync) {
            if (status == TerminalSessionStatus.resyncing) return;
            if (_expectedSeq == null || frame.seq != _expectedSeq) {
              await _requestResync('TERMINAL_SEQUENCE_GAP');
              return;
            }
            _expectedSeq = frame.seq + 1;
            _lastRenderedSeq = frame.seq;
            _lastStreamActivityAt = _now();
            _inputAnswered('sync');
            _markForAck(0);
            return;
          }
          if (frame.kind != TerminalBinaryKind.output ||
              status == TerminalSessionStatus.resyncing) {
            return;
          }
          if (_expectedSeq == null || frame.seq != _expectedSeq) {
            await _requestResync('TERMINAL_SEQUENCE_GAP');
            return;
          }
          _typing.received();
          if (!_writeBytes(bytes)) {
            await _requestResync('TERMINAL_OUTPUT_DECODE_FAILED');
            return;
          }
          _typing.written();
          _expectedSeq = frame.seq + 1;
          _lastRenderedSeq = frame.seq;
          _lastStreamActivityAt = _now();
          _inputAnswered('output');
          _markForAck(bytes.length);
        })
        .catchError((Object error, StackTrace stackTrace) async {
          if (!_isCurrent(generation)) return;
          debugPrint(
            '[terminal-session] renderer failed for '
            '$machineId/$agentId: $error\n$stackTrace',
          );
          CrashLog.record(error, stackTrace, context: 'renderer');
          await onRendererFailure();
        });
    await _renderTail;
  }

  /// Recover from an exception thrown while drawing a frame.
  ///
  /// A renderer fault is LOCAL, and calling it a lost transport was the wrong
  /// diagnosis: the bytes arrived intact and something in drawing them threw.
  /// That froze the tile behind a manual "attach new stream" for a fault the
  /// ordinary resync ladder already clears — it is what the decode failures in
  /// [handleBinary] do — and the ladder is bounded (resync x3, reopen x1, then
  /// a real failure), so a renderer that throws every time still ends up
  /// reporting itself rather than retrying for ever.
  ///
  /// A parser exception can leave the current buffer partially mutated, so the
  /// emulator is not reused: the resync's keyframe is authoritative and
  /// [handleBinary] builds a fresh Terminal for it. Nothing more is written to
  /// the damaged one in the meantime, because the output branch drops frames
  /// while the status is `resyncing`.
  @visibleForTesting
  Future<void> onRendererFailure() =>
      _requestResync('TERMINAL_RENDERER_FAILED');

  Uint8List? _decodeBinaryBytes(TerminalBinaryFrame frame) {
    try {
      return frame.compressed
          ? const ZLibDecoder().decodeBytes(frame.bytes, verify: true)
          : frame.bytes;
    } catch (_) {
      return null;
    }
  }

  void attachViewport(TerminalViewport viewport) {
    _viewport = viewport;
  }

  /// Reports the first grid measured from the actual Flutter terminal render
  /// object. This is deliberately separate from [Terminal.onResize]: creating
  /// a terminal at the conservative 80x24 fallback also fires onResize and
  /// must not be mistaken for a measured viewport.
  void reportViewport(int width, int height) {
    final measured = (cols: _clampCols(width), rows: _clampRows(height));
    _measuredViewport = measured;
    if (_viewportSize.isCompleted) return;
    _viewportSize.complete(measured);
  }

  void detachViewport(TerminalViewport viewport) {
    if (identical(_viewport, viewport)) _viewport = null;
  }

  /// See [TerminalViewport.sendHeld].
  void sendHeld() => _viewport?.sendHeld();

  /// Changes only the local paint phase of the cursor. Incoming terminal data
  /// is always parsed against [_remoteCursorVisible], so blinking cannot turn
  /// a remote DECTCEM hide/show command into terminal input or corrupt its
  /// authoritative cursor state.
  /// Returns whether the effective cursor visibility changed and needs paint.
  bool setCursorBlinkPhase(bool visible) {
    if (_cursorBlinkPhaseVisible == visible) return false;
    final wasVisible = terminal.cursorVisibleMode;
    _cursorBlinkPhaseVisible = visible;
    _applyCursorVisibility();
    return wasVisible != terminal.cursorVisibleMode;
  }

  void _writeTerminalText(String text) {
    terminal.setCursorVisibleMode(_remoteCursorVisible.value);
    terminal.write(text);
    final remoteVisible = terminal.cursorVisibleMode;
    terminal.setCursorVisibleMode(remoteVisible && _cursorBlinkPhaseVisible);
    _remoteCursorVisible.value = remoteVisible;
  }

  void _applyCursorVisibility() {
    terminal.setCursorVisibleMode(
      _remoteCursorVisible.value && _cursorBlinkPhaseVisible,
    );
  }

  bool _writeBytes(List<int> bytes) {
    // Most packets end on a scalar boundary. Decode their existing byte view
    // directly; only a split UTF-8 scalar needs a joined buffer.
    final combined = _utf8Tail.isEmpty ? bytes : <int>[..._utf8Tail, ...bytes];
    final decoded = _decodeUtf8(combined);
    if (decoded.text.isNotEmpty) {
      _drawing = true;
      try {
        _writeTerminalText(decoded.text);
      } finally {
        _drawing = false;
      }
    }
    _utf8Tail = decoded.tail;
    return true;
  }

  ({String text, List<int> tail}) _decodeUtf8(List<int> combined) {
    for (
      var tailLength = 0;
      tailLength <= min(3, combined.length);
      tailLength++
    ) {
      try {
        final text = utf8.decoder.convert(
          combined,
          0,
          combined.length - tailLength,
        );
        return (
          text: text,
          tail: tailLength == 0
              ? const []
              : combined.sublist(combined.length - tailLength),
        );
      } on FormatException {
        // A UTF-8 scalar can span at most four bytes; retain only a trailing
        // partial scalar before falling back to replacement rendering below.
      }
    }
    // PTY output is byte-oriented. A snapshot cut can rarely land between the
    // leading and continuation bytes of a scalar, leaving a continuation byte
    // at the start of the post-cut frame. Real terminals render malformed UTF-8
    // as U+FFFD; resyncing the entire screen creates a second keyframe race and
    // cannot recover the missing pre-cut byte anyway.
    return (text: utf8.decode(combined, allowMalformed: true), tail: const []);
  }

  List<int> _prepareKeyframeBytes(Uint8List bytes) {
    if (engineId != 'grok') return bytes;

    // Grok renders a full-screen TUI in tmux's normal buffer. Its tmux
    // scrollback therefore contains old full-screen repaint frames rather than
    // semantic history. Render Grok in the receiver's alternate buffer so the
    // stale frames cannot become local scrollback; wheel input is then routed
    // back to Grok, which owns and redraws its real transcript with ANSI style.
    const alternateBuffer = <int>[
      0x1b,
      0x5b,
      0x3f,
      0x31,
      0x30,
      0x34,
      0x39,
      0x68,
    ];
    if (bytes.length >= 2 && bytes[0] == 0x1b && bytes[1] == 0x63) {
      return <int>[bytes[0], bytes[1], ...alternateBuffer, ...bytes.sublist(2)];
    }
    return <int>[...alternateBuffer, ...bytes];
  }

  Terminal _newTerminal({bool bindCallbacks = true}) {
    final result = Terminal(
      maxLines: 10000,
      platform: switch (defaultTargetPlatform) {
        TargetPlatform.linux => TerminalTargetPlatform.linux,
        // The native app only: a browser on Windows keeps the keys it had.
        TargetPlatform.windows when !kIsWeb => TerminalTargetPlatform.windows,
        _ => TerminalTargetPlatform.macos,
      },
      // ⌥⏎ and ⌥⌫ have to become Meta-prefixed before they reach the pty, or the engine's prompt
      // reads the first as the submit it is byte-identical to and never hears the second at all.
      // See [AltAsMetaInputHandler].
      inputHandler: harnessInputHandler,
      // The remote pane owns its grid and redraws after resize. Reflowing TUI
      // rows locally both changes their geometry and exercises an xterm.dart
      // circular-buffer bug when a remote/local switch changes viewport size.
      reflowEnabled: false,
    );
    if (bindCallbacks) _bindTerminal(result);
    return result;
  }

  void _bindTerminal(Terminal result) {
    result.onOutput = _onTerminalOutput;
    // tmux/the PTY host owns cursor-position replies. Sending the renderer's
    // duplicate cursor reply to ConPTY makes PSReadLine eat the first key.
    result.onCursorPositionReport = (_) {};
    result.onResize = (width, height, _, _) => resize(width, height);
    // A keyframe is written before this, so what it holds copies nothing.
    result.onPrivateOSC = _onPrivateOsc;
  }

  /// The length and hash of the last plain copy request, until another comes:
  /// Claude Code sends each copy plain and then wrapped, which is one copy.
  (int, int)? _plainCopy;

  /// A program asks to copy text (OSC 52), as Claude Code's and Codex's
  /// `/copy`, tmux and an editor set up for it do. A request to read the
  /// clipboard (`?`) is never answered, nor one to clear it (empty).
  void _onPrivateOsc(String code, List<String> args, {bool wrapped = false}) {
    if (code != '52' || args.length != 2) return;
    final [target, payload] = args;
    // No target is the clipboard too: tmux's own copy names none.
    if (target.isNotEmpty && !target.contains('c')) return;
    if (payload.isEmpty || payload == '?') return;
    final copy = (payload.length, payload.hashCode);
    final paired = wrapped && copy == _plainCopy;
    _plainCopy = wrapped ? null : copy;
    if (paired) return;
    if (_viewport case final TerminalCopyViewport viewport) {
      viewport.copyForProgram(payload, wrapped: wrapped);
    }
  }

  /// Sends a composed message as one turn.
  ///
  /// This does NOT write bytes into the pane. It sends the same `message` frame the web client
  /// uses to drive a turn (`sendMessage` in web's `lib/ws.ts`), and the machine's own handler owns
  /// the injection from there: it adapts slash commands to the pane's engine and retries the
  /// submit Enter. A client typing bytes can do neither — which is exactly how Codex ended up
  /// holding a composed line unsent, its Enter arriving in the same read as the text.
  ///
  /// [engine]: what [text] was meant for, from a caller that waited before this: the pane's may have ended meanwhile, and
  /// a terminal runs what it is sent. Empty where that isn't known; a terminal refuses a message that names none.
  Future<bool> sendComposerText(String text, {String? engine}) async {
    if (!acceptsInput) return false;
    final named = engine ?? engineId;
    final content = text.trimRight();
    if (content.trim().isEmpty) return false;
    if (_keptBack()) return false;
    // Taken now: what lands while this is on its way out goes with the next one. The box gives the text up now too.
    final reading = _readingPaste;
    final attached = reading == null ? _attached : reading.attached;
    var took = reading == null;
    if (took) _attached = false;
    final messageId = sent?.begin(
      machineId,
      agentId,
      content,
      attached: attached,
    );
    var left = false;
    try {
      if (reading != null) {
        if (!await behindPaste(ends: true)) return false;
        took = true;
        _attached = false;
      }
      left = await _inOrder(
        () => send('message', {
          'content': content,
          'agentId': agentId,
          if (named != null && named.isNotEmpty) 'engine': named,
          'mode': 'auto',
          if (sent?.answers(machineId) ?? false) 'messageId': messageId,
          if (!kIsWeb && client?.kind == 'desktop')
            'usageIntent': 'interactive',
          // This app's own puts are marked: the message may go in with them, and waits for anyone else's.
          if (marksPutsAvailable()) 'marksPuts': true,
        }),
      );
    } finally {
      if (!left) {
        if (took) _attached |= attached;
        if (messageId != null) sent?.notSent(messageId);
      }
    }
    if (left) _endNotSent();
    return left;
  }

  /// Waits its turn behind a paste that is being read. False when it is dropped with it, as what [ends] a line is when
  /// no paste comes.
  Future<bool> behindPaste({bool ends = false}) async {
    for (var reading = _readingPaste; reading != null;) {
      // Sync: what waited behind it goes behind it.
      final turn = Completer<bool>.sync();
      reading.waiting.add((ends: ends, again: false, go: turn.complete));
      if (!await turn.future) return false;
      reading = _readingPaste;
    }
    return true;
  }

  /// Keys, pastes and messages leave one after another, in the order they were made: runs [leave] behind all that came
  /// before it, and holds what comes after until it has left. False when the stream ended first.
  Future<bool> _inOrder(Future<bool> Function() leave) {
    unawaited(_flushInput());
    final generation = _generation;
    final left = _inputSendTail.then(
      (_) async => _isCurrent(generation) && acceptsInput && await leave(),
    );
    _inputSendTail = left.then((_) {}, onError: (_) {});
    return left;
  }

  /// How long what comes after a picture waits for its upload: a slow link is not to look like a dead keyboard.
  static const _pictureWait = Duration(seconds: 5);

  /// Reads a paste, its text or its picture, and hands it to [deliver], which answers whether its pane still takes it,
  /// for a picture once the agent has it. If not, [refused] is told. [kept] is told of each line that did not go, as the
  /// picture is slower than [_pictureWait].
  ///
  /// A Mac reads it off the main thread, for up to 2 s when the app that owns the clipboard is late (#6256), and takes
  /// keys meanwhile. They wait and go after the paste. When none comes ([unread] says why, and whether anything that
  /// waited was lost), or its picture does not
  /// reach the agent, what was typed goes up to the first key that ends a line: an agent would get half a prompt, a
  /// shell would run half a command. Other systems have no such limit on the read, so nothing waits for it there.
  ///
  /// [uploading]: the picture on its way when this was asked for. The same one again is a held ⌘V, and goes once.
  /// [dropped] is told once when Esc or Ctrl-C drops it, whether it was known to be a picture by then; not for a held ⌘V
  /// of [uploading].
  Future<void> readPaste({
    required Future<Object?> Function() read,
    required FutureOr<bool> Function(Object? value) deliver,
    required void Function() refused,
    required void Function() kept,
    required void Function(PlatformException error, bool lost) unread,
    void Function(bool picture)? dropped,
    Object? uploading,
  }) async {
    if (!acceptsInput) return;
    if (_readingPaste case final before?) {
      // A held ⌘V is one paste; one after something else is its own, and so is what was copied during an upload.
      final waiting = before.waiting;
      if (waiting.isEmpty ? before.picture != null : !waiting.last.again) {
        final same = waiting.isEmpty ? before.picture : null;
        // The clipboard as it is now, not as it is once an upload is through. While its owner is late it is asked once.
        final copied = before.read.future.then((_) => read())..ignore();
        waiting.add((
          ends: false,
          again: true,
          go: (goes) {
            if (!goes) return;
            unawaited(
              readPaste(
                read: () => copied,
                deliver: deliver,
                refused: refused,
                kept: kept,
                unread: unread,
                dropped: dropped,
                uploading: same,
              ),
            );
          },
        ));
      }
      return;
    }
    // A held ⌘V of a picture that went is not told: its picture is through, and the same one again would not go.
    final reading = _ReadingPaste()..told = uploading == null ? dropped : null;
    final holds = !kIsWeb && defaultTargetPlatform == TargetPlatform.macOS;
    if (holds) _readingPaste = reading;
    try {
      final value = await read();
      reading.read.complete();
      // An upload takes no place among the keys: those before it are to have left.
      if (holds && value is Uint8List) await _inOrder(() async => true);
      if (reading.dropped) return;
      // A paste typed as keys does not wait for itself.
      _readingPaste = null;
      final again =
          uploading is Uint8List &&
          value is Uint8List &&
          listEquals(uploading, value);
      final FutureOr<bool> delivered = again ? true : deliver(value);
      final bool pasted;
      if (delivered is Future<bool>) {
        if (holds) {
          reading.picture = value;
          _readingPaste = reading;
        }
        // An upload that breaks is one that failed.
        final upload = delivered.onError((error, _) {
          appLog.warn('terminal', 'a paste broke: ${error.runtimeType}');
          return false;
        });
        final through = await upload
            .then<bool?>((through) => through)
            .timeout(_pictureWait, onTimeout: () => null);
        if (reading.dropped || !holds) return;
        if (through == null) {
          _slowPicture = reading..kept = kept;
          if (_letGo(reading, pasted: false, again: true)) kept();
          pasted = await upload;
          if (!identical(_slowPicture, reading)) return;
          _slowPicture = null;
        } else {
          pasted = through;
          _letGo(reading, pasted: pasted, again: true);
        }
      } else {
        pasted = delivered;
        pasted ? _letGo(reading, pasted: true) : _drop(reading);
      }
      if (!pasted) refused();
    } on PlatformException catch (error) {
      if (reading.dropped) return;
      unread(error, _letGo(reading, pasted: false));
    } finally {
      // Whatever broke: nothing may wait, or be kept back, for ever.
      _drop(reading);
      if (identical(_slowPicture, reading)) _slowPicture = null;
    }
  }

  /// Whether a line is kept back for a picture still on its way, which is said.
  bool _keptBack() {
    _slowPicture?.kept?.call();
    return _slowPicture != null;
  }

  /// Lets go what waited for [reading], in its order; one more paste goes when [again], which it does when [pasted].
  /// Answers whether something did not go.
  bool _letGo(_ReadingPaste reading, {required bool pasted, bool? again}) {
    _readingPaste = null;
    var goes = true, lost = false;
    for (final waited in reading.takeWaiting()) {
      goes = goes && (pasted || !waited.ends);
      final went = goes && ((again ?? pasted) || !waited.again);
      lost |= !went;
      waited.go(went);
    }
    return lost;
  }

  /// What waited for [reading] goes nowhere, nor does its paste.
  void _drop(_ReadingPaste? reading) {
    if (reading == null) return;
    if (identical(_readingPaste, reading)) _readingPaste = null;
    reading.dropped = true;
    for (final waited in reading.takeWaiting()) {
      waited.go(false);
    }
  }

  /// Enter, and the control keys that send or end a line as it does: Ctrl-J, Ctrl-D, readline's Ctrl-O, and Tab, which
  /// sends a message in Codex.
  static final _endsLine = RegExp('[\r\n\t\x04\x0f]');

  /// Esc or Ctrl-C dropped [pastes]: said once, as a picture when one of them was known to be one.
  static void _tellDropped(List<_ReadingPaste> pastes) {
    void Function(bool picture)? tell;
    var picture = false;
    for (final paste in pastes) {
      tell ??= paste.told;
      paste.told = null;
      picture |= paste.read.isCompleted;
    }
    tell?.call(picture);
  }

  /// Ctrl-C and Esc, which never wait.
  static const _interrupts = {'\x03', '\x1b'};

  /// A clipboard paste made directly into this pane, delivered as one atomic unit instead of going
  /// through the same chunked pipeline as ordinary typing ([_onTerminalOutput]/[_flushInput]).
  ///
  /// A big paste run through that pipeline gets sliced into ≤8 KiB binary frames client-side and then
  /// into 2 KiB `send-keys -H` bursts on the daemon — each burst arrives far enough apart that the
  /// engine's own paste-detector (readline/Ink) can register it as a SEPARATE paste, which is why a
  /// large paste read as dozens of `[Pasted text #N]` markers instead of one. A [TerminalBinaryKind.paste]
  /// frame routes through the daemon's `tmux paste-buffer` instead, the same single-shot mechanism
  /// composer messages already use — see `pasteRawIntoTmux` in the harness CLI.
  ///
  /// Binary, not JSON: unlike a JSON frame type, a new binary `kind` needs no entry in the E2EE
  /// allowlist (`ENCRYPTED_DOWN_TYPES`) three OTHER codebases also pin a hash of — the AEAD wrapping
  /// that already covers `input`/`output` covers this too, with nothing extra to keep in sync. That is
  /// what lets this work over a relayed machine, not just a local one.
  ///
  /// The caller must check [MachineState.terminalPasteRawAvailable] first: an older CLI does not know
  /// this binary kind at all, so sending it there would silently go nowhere.
  Future<bool> pasteText(String text) =>
      _pasteAs(text, TerminalBinaryKind.paste);

  /// What the app pastes into the prompt itself (a dropped file's path, the space after a file it attached), not a
  /// person. On a computer that reads marks ([marksPutsAvailable]) it is one [TerminalBinaryKind.appPaste] frame, so the
  /// computer records it as this app's put (#6217). Elsewhere it is [pasteText], as before.
  Future<bool> appPaste(String text) => marksPutsAvailable()
      ? _pasteAs(text, TerminalBinaryKind.appPaste)
      : pasteText(text);

  Future<bool> _pasteAs(String text, TerminalBinaryKind kind) async {
    if (!acceptsInput) {
      _noteNotSent(text);
      return false;
    }
    // Forwarded verbatim, including a stray 0x03 — same as _onTerminalOutput/sendComposerText.
    if (text.isEmpty) return false;
    final currentStreamId = streamId;
    if (currentStreamId == null) return false;
    final bytes = utf8.encode(text);
    // No frame carries it: said here, and the stream, which never saw it, stays.
    if (bytes.length > terminalLocalPasteMaxPayloadBytes) {
      _pastesTooLong.value++;
      return false;
    }
    final generation = _generation;
    final frame = TerminalBinaryFrame(
      kind: kind,
      streamId: currentStreamId,
      // Unused server-side (a paste is one self-contained unit, not part of the ordered keystroke
      // stream `input`'s seq guards) — kept at 0 rather than threading a second counter for a field
      // nothing reads.
      seq: 0,
      bytes: bytes,
      compressed: false,
    );
    // Now, as Enter clears it now: the paste itself may leave later.
    _attached = true;
    return _inOrder(() async {
      _pasteSentLast = true;
      final sent = await sendBinary(frame);
      if (sent) {
        _noteSent(text);
      } else if (_isCurrent(generation)) {
        transportLost('Terminal paste was not sent');
        _noteNotSent(text);
      }
      return sent;
    });
  }

  /// A clipboard IMAGE paste (raw PNG bytes) made directly into this pane, sent as a chunked
  /// upload (see [_uploadBytes]) over [TerminalBinaryKind.imagePaste] frames — the daemon's
  /// text-paste handler requires valid UTF-8 and would reject PNG bytes outright, hence its own
  /// kind, same reason [pasteText] doesn't carry it.
  ///
  /// The caller must check [MachineState.terminalImagePasteAvailable] first, same reason
  /// [pasteText] checks `terminalPasteRawAvailable`: an older CLI does not know this binary kind
  /// at all, so sending it there would silently go nowhere.
  ///
  /// [app]: the app puts it itself (a picture dropped on the pane, or pasted in the message line), not a person's paste
  /// in the terminal: marked where the computer reads marks ([marksPutsAvailable]).
  Future<bool> pasteImage(Uint8List pngBytes, {bool app = false}) async {
    if (pngBytes.isEmpty) return false;
    final pasted = await _uploadBytes(
      uploadKind: 'image',
      filename: null,
      bytes: pngBytes,
      binaryKind: TerminalBinaryKind.imagePaste,
      app: app,
    );
    if (pasted) _attached = true;
    if (pasted) _endNotSent();
    return pasted;
  }

  /// A dropped (non-image) FILE — sent as a chunked upload (see [_uploadBytes]) so the daemon can
  /// write it to disk on its own (REMOTE) machine and paste that path as text. Only meaningful for
  /// a genuinely remote pane: a LOCAL file already has a valid path on this same machine, so
  /// callers should paste that path directly via [pasteText] instead and never reach this method
  /// at all — see [MachineState.isLocalMachine].
  ///
  /// The caller must check [MachineState.terminalPasteFileAvailable] first, same reason
  /// [pasteImage] checks `terminalImagePasteAvailable`: an older CLI does not know this binary kind
  /// at all, so sending it there would silently go nowhere.
  ///
  /// Only the name after the last `/` or `\` goes: where the file was on this
  /// computer is the person's own, and a dropped file's name (`XFile.name`)
  /// is split on this host's separator alone, so a path written the other
  /// way would arrive whole.
  ///
  /// [app]: as for [pasteImage], a file the app puts itself (one dropped, or attached to a new agent).
  Future<bool> pasteFile(
    String filename,
    Uint8List content, {
    bool app = false,
  }) async {
    final name = p.windows.basename(filename);
    if (name.isEmpty || content.isEmpty) return false;
    final pasted = await _uploadBytes(
      uploadKind: 'file',
      filename: name,
      bytes: content,
      binaryKind: TerminalBinaryKind.pasteFile,
      app: app,
    );
    if (pasted) _attached = true;
    if (pasted) _endNotSent();
    return pasted;
  }

  /// Cancels whatever image/file upload is currently in flight on this pane, if any — the user's
  /// own Cancel affordance on the upload-progress overlay. A no-op if nothing is uploading.
  Future<void> cancelUpload() async {
    _slowPicture = null;
    if (_readingPaste case final paste? when paste.picture != null) {
      paste.dropped = true;
      _letGo(paste, pasted: false, again: true);
    }
    final upload = _activeUpload;
    final currentStreamId = streamId;
    if (upload == null) return;
    if (!upload.beginAccepted.isCompleted) upload.beginAccepted.complete(false);
    if (!upload.finished.isCompleted) upload.finished.complete(false);
    _clearUpload();
    if (currentStreamId != null) {
      await send('terminal_chunked_upload_cancel', {
        'streamId': currentStreamId,
      });
    }
  }

  /// Shared orchestration for [pasteImage]/[pasteFile]: announce the upload
  /// (`terminal_chunked_upload_begin`), wait to be accepted, send the bytes as a series of
  /// `binaryKind` frames — [TerminalBinaryFrame.seq] is the chunk index — each at most
  /// [terminalUploadChunkBytes], then wait for the daemon's completion/error frame. Chunked rather
  /// than sent whole because a single frame over 512 KiB never reaches a relayed or P2P-connected
  /// remote machine at all (both cap a binary message there); see the plan this shipped from.
  ///
  /// [uploadProgress] reflects the daemon's own per-chunk ACKs
  /// (`terminal_chunked_upload_progress`), not "chunks handed to the local socket" — that is what
  /// keeps the percentage honest on a slow link, mirroring the firmware pusher's `fw.progress`
  /// philosophy (`autonomous-harness/cli/src/cable/fwPush.ts`). Only one upload runs at a time per
  /// pane — a second call while one is active is refused immediately, matching the daemon's own
  /// "an upload is already in progress" rejection.
  ///
  /// The same ACKs pace the chunks: at most [terminalUploadWindowBytes] go out ahead of them. A
  /// chunk lost on the way (a P2P link dropped with chunks in its buffer, say) is never asked for
  /// again, and the daemon waits for it for as long as the stream lives; without an ACK for
  /// [uploadStallTimeout], the upload is given up rather than left showing its last percentage.
  /// Every upload given up is cancelled on the daemon too: one it still held refused every later
  /// upload on the pane.
  Future<bool> _uploadBytes({
    required String uploadKind,
    required String? filename,
    required Uint8List bytes,
    required TerminalBinaryKind binaryKind,
    required bool app,
  }) async {
    if (!acceptsInput) return false;
    if (_activeUpload != null) return false;
    final currentStreamId = streamId;
    if (currentStreamId == null) return false;

    final upload = _ActiveUpload();
    final generation = _generation;
    bool current() =>
        _isCurrent(generation) && identical(_activeUpload, upload);
    _activeUpload = upload;
    lastStalledUpload = null;
    uploadProgress = UploadProgress(
      label: filename ?? 'image',
      bytesWritten: 0,
      totalBytes: bytes.length,
    );
    notifyListeners();

    var accepted = false;
    // A daemon may still hold an upload an older build gave up on without cancelling it. Cancel
    // that one and ask once more.
    for (var attempt = 0; attempt < 2 && !accepted; attempt++) {
      if (attempt > 0) {
        upload.beginAccepted = Completer<bool>();
        await send('terminal_chunked_upload_cancel', {
          'streamId': currentStreamId,
        });
        if (!current()) return false;
      }
      final sentBegin = await send('terminal_chunked_upload_begin', {
        'streamId': currentStreamId,
        'uploadKind': uploadKind,
        'totalBytes': bytes.length,
        'filename': ?filename,
        // The app's own put, once pasted (#6217).
        if (app && marksPutsAvailable()) 'put': 'app',
      });
      if (!current()) return false;
      if (!sentBegin) {
        transportLost('Terminal upload request was not sent');
        _clearUpload();
        return false;
      }
      accepted = await upload.beginAccepted.future.timeout(
        const Duration(seconds: 10),
        onTimeout: () => false,
      );
      if (!current()) return false;
      // An unanswered begin may still have been accepted.
      if (!accepted && !upload.beginAccepted.isCompleted) {
        return _abandonUpload(currentStreamId);
      }
      if (upload.refusal != _uploadAlreadyInProgress) break;
    }
    if (!accepted) {
      _clearUpload();
      return false;
    }

    var offset = 0;
    var seq = 0;
    while (offset < bytes.length && !upload.finished.isCompleted) {
      while (offset - upload.acked >= terminalUploadWindowBytes &&
          !upload.finished.isCompleted) {
        final moved = await _awaitUploadAck(upload);
        if (!current()) return false;
        if (!moved) return _abandonUpload(currentStreamId, stalled: true);
      }
      if (upload.finished.isCompleted) break;
      final end = min(offset + terminalUploadChunkBytes, bytes.length);
      final frame = TerminalBinaryFrame(
        kind: binaryKind,
        streamId: currentStreamId,
        seq: seq,
        bytes: Uint8List.sublistView(bytes, offset, end),
        compressed: false,
      );
      _pasteSentLast = false;
      final sentChunk = await sendBinary(frame);
      if (!current()) return false;
      if (!sentChunk) {
        transportLost('Terminal upload chunk was not sent');
        _clearUpload();
        return false;
      }
      offset = end;
      seq++;
    }

    while (upload.acked < bytes.length && !upload.finished.isCompleted) {
      final moved = await _awaitUploadAck(upload);
      if (!current()) return false;
      if (!moved) return _abandonUpload(currentStreamId, stalled: true);
    }
    // Every byte is there: what remains is the daemon's own paste (a clipboard write, a file).
    final finished = await upload.finished.future.timeout(
      const Duration(minutes: 2),
      onTimeout: () => false,
    );
    if (!current()) return false;
    if (!finished) return _abandonUpload(currentStreamId);
    _clearUpload();
    return true;
  }

  /// True once the daemon confirms more of [upload] or it ends; false after [uploadStallTimeout]
  /// with neither.
  Future<bool> _awaitUploadAck(_ActiveUpload upload) async {
    try {
      await Future.any([upload.nextAck(), upload.finished.future])
          .timeout(uploadStallTimeout);
      return true;
    } on TimeoutException {
      return false;
    }
  }

  /// Gives up the active upload here and on the daemon. The cancel is queued before the upload is
  /// cleared, so it reaches the daemon ahead of any upload this pane starts next.
  Future<bool> _abandonUpload(
    String uploadStreamId, {
    bool stalled = false,
  }) async {
    final progress = uploadProgress;
    if (stalled) {
      lastStalledUpload = progress;
      appLog.warn(
        'terminal',
        'upload stalled machine=$machineId agent=$agentId '
            'confirmed=${progress?.bytesWritten}/${progress?.totalBytes}',
      );
    }
    final cancelled = send('terminal_chunked_upload_cancel', {
      'streamId': uploadStreamId,
    });
    _clearUpload();
    await cancelled;
    return false;
  }

  void _clearUpload() {
    _activeUpload = null;
    uploadProgress = null;
    notifyListeners();
  }

  // Up and down in normal and application cursor key mode.
  static const _scrollArrows = {'\x1b[A', '\x1b[B', '\x1bOA', '\x1bOB'};

  // SGR and X10 reports, and urxvt's (`\x1b[32;5;5M`), which only a terminal
  // reporting the mouse sends.
  bool _isMouseReport(String data) =>
      data.startsWith('\x1b[<') ||
      data.startsWith('\x1b[M') ||
      (terminal.mouseMode != MouseMode.none &&
          data.startsWith('\x1b[') &&
          data.endsWith('M'));

  /// How many input frames are on their way to the daemon, on the connection
  /// [_inputSendsOf]: one that was made again starts from none.
  int _inputSendsUnderWay = 0;
  int _inputSendsOf = -1;

  /// The motion report of a drag that waits for them (#6037): the newest
  /// only, so a slow connection holds one at most between any two other
  /// inputs.
  String? _waitingMotion;

  /// A key or a paste the person made while this terminal could not send it: its link was down, or it was reopening.
  /// Nothing typed then is kept or sent later, since a question may have opened meanwhile and a held Enter would answer
  /// it (#6196); the pane says Not sent, once, until the next key that is sent.
  bool get inputNotSent => _inputNotSent;
  bool _inputNotSent = false;

  /// When the first key of this gap was not sent; the gap's measure line is written when the terminal is back.
  DateTime? _notSentSince;

  /// A click or a focus change is the terminal's own report, not something the person typed.
  bool _isKey(String data) =>
      data.isNotEmpty &&
      !_isMouseReport(data) &&
      data != '\x1b[I' &&
      data != '\x1b[O';

  void _noteNotSent(String data) {
    if (_inputNotSent || readOnly || watching || _drawing || !_isKey(data)) {
      return;
    }
    final gap = switch (status) {
      TerminalSessionStatus.opening ||
      TerminalSessionStatus.resyncing ||
      TerminalSessionStatus.error => true,
      _ => false,
    };
    if (!gap) return;
    _inputNotSent = true;
    _notSentSince ??= _now();
    notifyListeners();
  }

  static String _typed(List<int> bytes) =>
      utf8.decode(bytes, allowMalformed: true);

  void _noteSent(String data) {
    if (_isKey(data)) _endNotSent();
  }

  /// Something of the person's went: a key, a paste, a message, a file. Not sent is over.
  void _endNotSent() {
    if (!_inputNotSent) return;
    _inputNotSent = false;
    notifyListeners();
  }

  /// One line per gap in which something typed was not sent: how long until the terminal was back. No content, no id.
  void _noteGapEnded() {
    final since = _notSentSince;
    if (since == null) return;
    _notSentSince = null;
    appLog.info(
      'terminal',
      'keys not sent in a gap: back ${_now().difference(since).inMilliseconds} ms after the first',
    );
  }

  void _onTerminalOutput(String data) {
    if (!acceptsInput || data.isEmpty) {
      _noteNotSent(data);
      return;
    }
    final reading = _readingPaste;
    // Esc and Ctrl-C drop whatever waits, a slow picture and a paste behind it alike, and that is said once.
    final dropping = !_drawing && _interrupts.contains(data)
        ? [?reading, ?_slowPicture]
        : const <_ReadingPaste>[];
    // What the terminal itself answers a program while it draws is no key.
    if (reading != null && !_drawing) {
      if (!_interrupts.contains(data)) {
        reading.waiting.add((
          ends: _endsLine.hasMatch(data),
          again: false,
          go: (goes) {
            if (goes) {
              _onTerminalOutput(data);
            } else {
              // After the stream's end is known, if that is why.
              scheduleMicrotask(() {
                if (!_disposed) _noteNotSent(data);
              });
            }
          },
        ));
        return;
      }
      // The person drops the paste they made: what came before the first Enter goes without it.
      reading.dropped = true;
      _letGo(reading, pasted: false);
      if (reading.picture != null) unawaited(cancelUpload());
    }
    if (_slowPicture != null && !_drawing) {
      if (_interrupts.contains(data)) {
        unawaited(cancelUpload());
      } else if (_endsLine.hasMatch(data) && _keptBack()) {
        return;
      }
    }
    _tellDropped(dropping);
    _noteSent(data);
    _onThisConnection();
    // A press, a release and a key are never dropped and never overtaken: the
    // motion that waited goes first.
    if (MouseReporter.isMotion(data) && _inputSendsUnderWay > 0) {
      _waitingMotion = data;
      return;
    }
    _sendWaitingMotion();
    _takeInput(data);
  }

  /// What waited for another connection's sends waits no more: its frames
  /// never say that they arrived.
  void _onThisConnection() {
    if (_inputSendsOf == _generation) return;
    _inputSendsOf = _generation;
    _inputSendsUnderWay = 0;
    _waitingMotion = null;
  }

  void _sendWaitingMotion() {
    final waited = _waitingMotion;
    if (waited == null) return;
    _waitingMotion = null;
    _takeInput(waited);
  }

  void _takeInput(String data) {
    if (data == '\r') {
      _attached = false;
      sent?.entered(machineId, agentId);
    }
    final bytes = utf8.encode(data);
    final pasted = data.contains('\x1b[200~');
    final isBoundary =
        data.contains('\r') || pasted || data.contains('\x1b[201~');
    if (isBoundary) unawaited(_flushInput());
    // Timed as a key once the bytes before it are framed, so it rides the
    // frame that carries it. A paste or the terminal's own reply while it
    // draws is not a key. A mouse report, or an arrow while the pane scrolls
    // (a program in the alternate screen without mouse mode gets each wheel
    // line as one; the main screen scrolls its own history), moves an open
    // scroll gesture on: a fling's wheel reports outlast the fingers.
    if (_isMouseReport(data) ||
        (_scrollArrows.contains(data) &&
            terminal.isUsingAltBuffer &&
            measure.scrolling)) {
      measure.scrollMoved();
    } else if (!_drawing && !pasted) {
      _typing.key();
    }
    var offset = 0;
    while (offset < bytes.length) {
      final available = kInputFrameMaxBytes - _inputBytes.length;
      final take = min(available, bytes.length - offset);
      _inputBytes.addAll(bytes.sublist(offset, offset + take));
      offset += take;
      if (_inputBytes.length == kInputFrameMaxBytes) {
        unawaited(_flushInput());
      }
    }
    if (isBoundary) {
      unawaited(_flushInput());
    } else if (_inputBytes.isNotEmpty) {
      // Leading edge: the first keystroke after a pause goes out at once. The window exists to
      // batch key-repeat, and a lone keypress has nothing to batch with — making it wait was
      // 4ms of pure latency on every character typed at human speed. Anything arriving inside
      // the window still rides the trailing timer, so the frame rate stays bounded.
      final last = _lastInputFlushAt;
      final idle =
          last == null ||
          inputClockForTest().difference(last) >= _inputCoalesceWindow;
      if (_inputTimer == null && idle) {
        unawaited(_flushInput());
      } else {
        _inputTimer ??= Timer(
          _inputCoalesceWindow,
          () => unawaited(_flushInput()),
        );
      }
    }
  }

  Future<void> _flushInput() async {
    _inputTimer?.cancel();
    _inputTimer = null;
    if (!acceptsInput || _inputBytes.isEmpty) {
      // Typed while it could, framed once it couldn't: not sent either.
      if (_inputBytes.isNotEmpty) _noteNotSent(_typed(_inputBytes));
      _inputBytes.clear();
      return;
    }
    final bytes = List<int>.from(_inputBytes);
    _inputBytes.clear();
    await _sendKeys(bytes, TerminalBinaryKind.input, _typing.framed());
  }

  /// What the app types into the prompt itself (a dropped picture's Ctrl+V), not a person. On a computer that reads
  /// marks ([marksPutsAvailable]) these are [TerminalBinaryKind.appInput] frames, so the computer records them as this
  /// app's put (#6217); elsewhere typing's own. Either way in the same line of seqs as typing, behind whatever was typed
  /// before them.
  void appInput(List<int> bytes) {
    if (!acceptsInput || bytes.isEmpty) return;
    // Behind a paste that is being read, as a key typed waits ([_onTerminalOutput], #6256).
    if (_readingPaste case final reading?) {
      final typed = _typed(bytes);
      reading.waiting.add((
        ends: _endsLine.hasMatch(typed),
        again: false,
        go: (goes) {
          if (goes) {
            appInput(bytes);
          } else {
            scheduleMicrotask(() {
              if (!_disposed) _noteNotSent(typed);
            });
          }
        },
      ));
      return;
    }
    // As for a key typed ([_onTerminalOutput]): what was not sent is over, and a motion that waited goes first.
    _noteSent(_typed(bytes));
    _onThisConnection();
    _sendWaitingMotion();
    unawaited(_flushInput());
    final kind = marksPutsAvailable()
        ? TerminalBinaryKind.appInput
        : TerminalBinaryKind.input;
    for (var at = 0; at < bytes.length; at += kInputFrameMaxBytes) {
      final end = min(at + kInputFrameMaxBytes, bytes.length);
      unawaited(_sendKeys(bytes.sublist(at, end), kind, null));
    }
  }

  /// [bytes], at most one frame's, sent as [kind] on the tail every key goes out on, numbered there. [batch]: the typed
  /// keys they carry, timed as they go.
  Future<void> _sendKeys(
    List<int> bytes,
    TerminalBinaryKind kind,
    TypingBatch? batch,
  ) async {
    _lastInputFlushAt = inputClockForTest();
    final currentStreamId = streamId;
    if (currentStreamId == null) return;
    final generation = _generation;
    final queued = _inputSendTail.then((_) async {
      if (!_isCurrent(generation) ||
          !acceptsInput ||
          streamId != currentStreamId) {
        if (_isCurrent(generation)) _noteNotSent(_typed(bytes));
        return;
      }
      // Numbered HERE, on the tail, not when the flush was asked for. A frame
      // the guard above drops — the session went `resyncing` while an earlier
      // send was still in flight — must not consume a seq: the daemon wants
      // them contiguous and never re-syncs its counter, so one skipped number
      // had the very next keystroke refused and the whole pane frozen. The
      // tail runs one closure at a time, which is what keeps the numbers in
      // order.
      final frame = TerminalBinaryFrame(
        kind: kind,
        streamId: currentStreamId,
        seq: _inputSeq++,
        bytes: Uint8List.fromList(bytes),
        compressed: false,
      );
      final sendStartedAt = _now();
      batch?.sent();
      _pasteSentLast = false;
      final sent = await sendBinary(frame);
      final sendTook = _now().difference(sendStartedAt);
      if (sendTook >= _slowInputThreshold) {
        appLog.warn(
          'terminal',
          'input send slow machine=$machineId agent=$agentId stream=$currentStreamId '
              'link=$linkMode tookMs=${sendTook.inMilliseconds} bytes=${frame.bytes.length}',
        );
      }
      if (!_isCurrent(generation)) return;
      if (!sent) {
        transportLost('Terminal input was not sent');
        _noteNotSent(_typed(bytes));
        return;
      }
      _inputUnansweredSince ??= sendStartedAt;
    });
    _onThisConnection();
    _inputSendsUnderWay++;
    _inputSendTail = queued
        .catchError((_) {
          if (_isCurrent(generation)) {
            transportLost('Terminal input was not sent');
          }
        })
        .whenComplete(() {
          if (!_isCurrent(generation) || _inputSendsOf != generation) return;
          // The connection has caught up: the motion that waited goes now.
          if (--_inputSendsUnderWay == 0 && acceptsInput) _sendWaitingMotion();
        });
    await _inputSendTail;
  }

  /// A finger on the dial moved — scroll whatever this session is showing.
  ///
  /// Goes STRAIGHT to the renderer rather than through the machine: the scrollback being moved is the copy
  /// in this window, and the agent on the other end has no idea the view scrolled. Nothing is sent over
  /// the wire and nothing is echoed back.
  void scroll(int phase, int dy, int velocity) {
    _viewport?.scroll(phase, dy, velocity);
  }

  void find(TerminalFindAction action) => _viewport?.find(action);

  Map<String, dynamic> selectPassage(Map<String, dynamic> command) {
    final viewport = _viewport;
    return viewport is TerminalPassageViewport
        ? (viewport as TerminalPassageViewport).selectPassage(command)
        : {'ok': false, 'error': 'Open the terminal pane first.'};
  }

  Future<Map<String, dynamic>> searchPassage(
    Map<String, dynamic> command,
  ) async {
    final viewport = _viewport;
    return viewport is TerminalPassageSearchViewport
        ? (viewport as TerminalPassageSearchViewport).searchPassage(command)
        : {'ok': false, 'error': 'Open the terminal pane first.'};
  }

  bool focusInput() => _viewport?.focusInput() ?? false;

  TerminalReadingBookmark? bookmarkReading() {
    final viewport = _viewport;
    return viewport is TerminalReadingViewport
        ? (viewport as TerminalReadingViewport).bookmarkReading()
        : null;
  }

  bool showLatestReading() {
    final viewport = _viewport;
    return viewport is TerminalLatestViewport &&
        (viewport as TerminalLatestViewport).showLatestReading();
  }

  /// Coalescing windows for the two things the user drives directly.
  ///
  /// Both are leading + trailing: act on the first event, batch the rest. A flat trailing debounce
  /// charged its full window to every single keystroke and to the start of every drag, which is
  /// latency paid for a batch that mostly never materializes.
  static const _inputCoalesceWindow = Duration(milliseconds: 4);

  /// Typing that takes this long to be sent, or to be answered, is logged: the person feels it,
  /// and a stall shorter than the 15s stream timeout leaves no other trace (2026-10-19).
  static const _slowInputThreshold = Duration(seconds: 3);

  /// A sync frame answers only after the daemon's idle cadence (5s interval, swept every 5s), so
  /// a keystroke the program never echoes waits up to ~10s for one on a healthy link.
  static const _slowInputSyncThreshold = Duration(seconds: 11);

  /// The stream spoke after input went out. Typing that waited long for it is logged with the
  /// time it waited and what answered, so a lag a person reports can be matched against both
  /// machines' logs. An echo normally answers within a round trip; a burst of output after a
  /// long wait is a link that stalled without closing.
  void _inputAnswered(String by) {
    final since = _inputUnansweredSince;
    if (since == null) return;
    _inputUnansweredSince = null;
    final waited = _now().difference(since);
    final threshold = by == 'sync'
        ? _slowInputSyncThreshold
        : _slowInputThreshold;
    if (waited < threshold) return;
    appLog.warn(
      'terminal',
      'input answered late machine=$machineId agent=$agentId stream=$streamId '
          'link=$linkMode waitedMs=${waited.inMilliseconds} by=$by',
    );
  }

  /// The stream is being given up on while typing still waits for it: say how long it waited.
  void _inputUnanswered(String until) {
    final since = _inputUnansweredSince;
    if (since == null) return;
    _inputUnansweredSince = null;
    final waited = _now().difference(since);
    if (waited < _slowInputThreshold) return;
    appLog.warn(
      'terminal',
      'input unanswered machine=$machineId agent=$agentId stream=$streamId '
          'link=$linkMode waitedMs=${waited.inMilliseconds} until=$until',
    );
  }

  /// The most one input frame carries: typing buffers up to this and flushes at it, so a frame
  /// stays below the daemon's 64 KiB ceiling (`INPUT_MAX_BYTES` in
  /// `cli/src/lib/terminalStreamManager.ts`), which refuses a larger frame rather than splitting it.
  static const kInputFrameMaxBytes = 8 * 1024;
  static const _resizeCoalesceWindow = Duration(milliseconds: 50);

  void resize(int width, int height) {
    if (readOnly) return;
    _pendingCols = _clampCols(width);
    _pendingRows = _clampRows(height);
    final last = _lastResizeFlushAt;
    final idle =
        last == null || _now().difference(last) >= _resizeCoalesceWindow;
    if (_resizeTimer == null && idle) {
      unawaited(_flushResize());
      return;
    }
    // Mid-drag: keep resetting so tmux is asked once, for the size the drag settles on.
    _resizeTimer?.cancel();
    _resizeTimer = Timer(
      _resizeCoalesceWindow,
      () => unawaited(_flushResize()),
    );
  }

  Future<void> _flushResize() async {
    // A keyframe can flush the measured viewport before the debounce fires.
    // Cancel that callback before releasing its handle.
    _resizeTimer?.cancel();
    _resizeTimer = null;
    if (!acceptsInput || _pendingCols == null || _pendingRows == null) return;
    final nextCols = _pendingCols!;
    final nextRows = _pendingRows!;
    _pendingCols = null;
    _pendingRows = null;
    if (nextCols == cols && nextRows == rows) return;
    cols = nextCols;
    rows = nextRows;
    _lastResizeFlushAt = _now();
    final generation = _generation;
    final sent = await send('terminal_resize', {
      'streamId': streamId,
      'resizeSeq': _resizeSeq++,
      'cols': cols,
      'rows': rows,
    });
    if (!_isCurrent(generation)) return;
    if (!sent) transportLost('Terminal resize was not sent');
    notifyListeners();
  }

  static const _scrollCoalesceWindow = Duration(milliseconds: 16);

  /// Alt-buffer scroll gesture for a [scrollViaTmuxCopyMode] session — see that getter's doc.
  /// Coalesces rapid deltas (a fast trackpad swipe can emit dozens a second) into one
  /// `terminal_scroll` frame per short burst, mirroring `resize()`'s own debounce. Fire-and-forget
  /// like resize, but a dropped frame here is just a missed scroll, not a transport-health signal —
  /// unlike resize, it never calls `transportLost`.
  void sendScrollCommand(bool up, int lines) {
    if (!scrollViaTmuxCopyMode || lines <= 0) return;
    // A fling goes on as scroll commands after the fingers lift.
    measure.scrollMoved();
    if (_pendingScrollUp != null && _pendingScrollUp != up) {
      // Direction reversed mid-burst — flush what's accumulated before starting the new direction,
      // rather than let it cancel out into a smaller net scroll the user never asked for.
      unawaited(_flushScrollCommand());
    }
    _pendingScrollUp = up;
    _pendingScrollLines += lines;
    _scrollTimer?.cancel();
    _scrollTimer = Timer(
      _scrollCoalesceWindow,
      () => unawaited(_flushScrollCommand()),
    );
  }

  Future<void> _flushScrollCommand() async {
    _scrollTimer?.cancel();
    _scrollTimer = null;
    final up = _pendingScrollUp;
    final lines = _pendingScrollLines;
    _pendingScrollUp = null;
    _pendingScrollLines = 0;
    if (!acceptsInput || up == null || lines <= 0) return;
    await send('terminal_scroll', {
      'streamId': streamId,
      'direction': up ? 'up' : 'down',
      'lines': lines,
    });
  }

  void _markForAck(int renderedBytes) {
    _framesSinceAck++;
    _renderedSinceAckBytes += renderedBytes;
    if (_renderedSinceAckBytes >= 64 * 1024) {
      unawaited(_flushAck());
      return;
    }
    _ackTimer ??= Timer(
      const Duration(milliseconds: 16),
      () => unawaited(_flushAck()),
    );
  }

  Future<void> _flushAck() async {
    _ackTimer?.cancel();
    _ackTimer = null;
    if (streamId == null || _lastRenderedSeq < 0 || _framesSinceAck == 0) {
      return;
    }
    _framesSinceAck = 0;
    _renderedSinceAckBytes = 0;
    final generation = _generation;
    final sent = await send('terminal_ack', {
      'streamId': streamId,
      'lastSeq': _lastRenderedSeq,
    });
    if (!sent && _isCurrent(generation)) {
      transportLost('Terminal ACK was not sent');
    }
  }

  Future<void> _sendHeartbeat({bool afterSleep = false}) async {
    if (status != TerminalSessionStatus.controlling || streamId == null) return;
    // The first beat after the computer slept: the stream was quiet because nobody here was running,
    // not because it died. Its silence is measured afresh from now — the daemon carries the lease over
    // the same gap — instead of declaring TERMINAL_STREAM_TIMEOUT and throwing away typed input.
    if (afterSleep) _lastStreamActivityAt = _now();
    final generation = _generation;
    final sent = await send('terminal_alive', {
      'streamId': streamId,
      // Ask the daemon to say so if it no longer holds this stream (CLI `reportMissing`).
      'reportMissing': true,
    });
    if (!sent && _isCurrent(generation)) {
      transportLost('Terminal heartbeat was not sent');
      return;
    }
    // The daemon sends sync frames every five seconds even when the terminal is idle. Sending
    // successfully only proves the shared socket is open, not that THIS stream still exists.
    final lastActivity = _lastStreamActivityAt;
    if (_isCurrent(generation) &&
        status == TerminalSessionStatus.controlling &&
        lastActivity != null &&
        _now().difference(lastActivity) >= const Duration(seconds: 15)) {
      await _requestResync('TERMINAL_STREAM_TIMEOUT');
    }
  }

  Future<void> _requestResync(String reason) async {
    if (streamId == null) {
      _fail(reason, null);
      return;
    }
    if (!_resyncRequested) {
      _resyncRequested = true;
      _resyncAttempts = 0;
      status = TerminalSessionStatus.resyncing;
      errorCode = reason;
      _inputUnanswered(reason);
      _inputBytes.clear();
      notifyListeners();
    }
    if (_resyncAttempts > 0) return;
    await _sendResyncAttempt();
  }

  void _armInitialKeyframeWatchdog() {
    _resyncTimer?.cancel();
    _resyncTimer = SleepAwareTimer(resyncTimeout, () {
      if (streamId != null && _expectedSeq == null) {
        unawaited(_requestResync('TERMINAL_KEYFRAME_TIMEOUT'));
      }
    });
  }

  Future<void> _sendResyncAttempt() async {
    final currentStream = streamId;
    final generation = _generation;
    if (!_resyncRequested || currentStream == null) return;
    if (_resyncAttempts >= 3) {
      await _recoverByReopen();
      return;
    }
    _resyncAttempts++;
    debugPrint(
      '[terminal-session] resync_request agent=$agentId stream=$currentStream '
      'attempt=$_resyncAttempts code=$errorCode',
    );
    final sent = await send('terminal_resync', {
      'streamId': currentStream,
      'attempt': _resyncAttempts,
      'reason': errorCode,
      'reportMissing': true,
    });
    if (!_isCurrent(generation) ||
        streamId != currentStream ||
        !_resyncRequested) {
      return;
    }
    if (!sent) {
      transportLost('Could not request terminal resync');
      return;
    }
    _resyncTimer?.cancel();
    _resyncTimer = SleepAwareTimer(resyncTimeout, () {
      if (_resyncRequested && streamId == currentStream) {
        unawaited(_sendResyncAttempt());
      }
    });
  }

  Future<void> _recoverByReopen({
    String reason = 'TERMINAL_RESYNC_TIMEOUT',
  }) async {
    final previousStream = streamId;
    if (_autoReopenAttempts >= 1) {
      debugPrint(
        '[terminal-session] recovery_failed agent=$agentId '
        'stream=$previousStream reason=$reason attempts=$_resyncAttempts',
      );
      _fail(
        reason,
        reason == 'TERMINAL_RESYNC_TIMEOUT'
            ? 'Terminal did not recover after resync and reopen.'
            : 'Terminal did not recover after reopening the stream.',
      );
      return;
    }
    _autoReopenAttempts++;
    appLog.info(
      'terminal',
      'reopen machine=$machineId agent=$agentId stream=$previousStream reason=$reason',
    );
    if (previousStream != null) {
      unawaited(send('terminal_close', {'streamId': previousStream}));
    }
    // No person asked for this open, so it is nobody's arrival. See
    // [armArrival].
    _arrival = false;
    await _open(
      initialCols: cols,
      initialRows: rows,
      waitForViewportSize: false,
      resetRecovery: false,
      preserveTerminal: true,
    );
  }

  Future<void> close() async {
    closedHere = true;
    _generation++;
    final closingStream = streamId;
    _cancelTimers();
    _inputBytes.clear();
    _inputUnansweredSince = null;
    _typing.reset();
    _endStream();
    status = TerminalSessionStatus.closed;
    // Closed by the person: its gap is over with nothing to say, and is no part of a later one.
    _inputNotSent = false;
    _notSentSince = null;
    _abortActiveUpload();
    notifyListeners();
    if (closingStream != null) {
      await send('terminal_close', {'streamId': closingStream});
    }
  }

  void transportLost([
    String message = 'Connection lost. Select the harness to reconnect.',
  ]) {
    // `takenOver` is a deliberate dead end (see `_paneNeedsAttach`): only the user's own retry
    // may reopen a stream someone else claimed. A WS hiccup must not quietly overwrite that into
    // `error`, which auto-reattach WOULD pick back up — that is exactly the two-machine tug-of-war
    // this status exists to prevent.
    if (_disposed ||
        status == TerminalSessionStatus.closed ||
        status == TerminalSessionStatus.takenOver) {
      return;
    }
    appLog.warn(
      'terminal',
      'transport lost machine=$machineId agent=$agentId message=$message',
    );
    _inputUnanswered('transport_lost');
    _typing.reset();
    _generation++;
    _cancelTimers();
    _inputBytes.clear();
    _endStream();
    status = TerminalSessionStatus.error;
    errorCode = disconnectedCode;
    errorMessage = message;
    _abortActiveUpload();
    notifyListeners();
  }

  void _fail(String code, String? message) {
    if (_disposed) return;
    // Why a pane shows Reconnect was only ever in debugPrint, invisible on a person's machine (2026-10-16).
    // The message is a token or its length: a paste-file failure quotes the dropped file's path.
    appLog.warn(
      'terminal',
      'failed machine=$machineId agent=$agentId stream=$streamId code=$code'
          '${message == null ? '' : ' message=${logToken(message)}'}',
    );
    _inputUnanswered(code);
    _typing.reset();
    _generation++;
    _cancelTimers();
    _inputBytes.clear();
    _endStream();
    status = TerminalSessionStatus.error;
    errorCode = code;
    errorMessage = message;
    _abortActiveUpload();
    notifyListeners();
  }

  /// Forgets what described the stream that just ended, on every way one ends:
  /// nobody watches a stream that is gone. Left standing, [watching] outlived
  /// it, and a closed pane a guest held read as a watcher held by nobody's
  /// guest: a pick, a click in another pane or a tab switched to took the
  /// terminal from her (#5348). Only the next open can say who holds it now.
  void _endStream() {
    _drop(_readingPaste);
    _slowPicture = null;
    streamId = null;
    linkMode = null;
    watching = false;
    heldBy = null;
    holderLeft = false;
  }

  /// A safety net for any path that resets the stream (transport loss, a real failure) while an
  /// image/file upload happens to be in flight — resolves its awaiting Future rather than leaving
  /// it to hang until [_uploadBytes]'s own 2-minute timeout. The specific error codes that mean
  /// "the upload itself failed" already call this via [transportLost]/[_fail]; this also covers
  /// every OTHER way the stream can go away mid-upload.
  void _abortActiveUpload() {
    if (_activeUpload?.beginAccepted.isCompleted == false) {
      _activeUpload!.beginAccepted.complete(false);
    }
    if (_activeUpload?.finished.isCompleted == false) {
      _activeUpload!.finished.complete(false);
    }
    _activeUpload = null;
    uploadProgress = null;
  }

  bool _matchesStream(Map<String, dynamic> payload) =>
      streamId != null && payload['streamId'] == streamId;

  int _clampCols(int value) => value.clamp(minCols, maxCols);
  int _clampRows(int value) => value.clamp(minRows, maxRows);

  void _cancelTimers() {
    _heartbeat?.cancel();
    _heartbeat = null;
    _ackTimer?.cancel();
    _ackTimer = null;
    _inputTimer?.cancel();
    _inputTimer = null;
    _resizeTimer?.cancel();
    _resizeTimer = null;
    _resyncTimer?.cancel();
    _resyncTimer = null;
    _scrollTimer?.cancel();
    _scrollTimer = null;
  }

  @override
  void dispose() {
    _disposed = true;
    _generation++;
    _drop(_readingPaste);
    _slowPicture = null;
    _cancelTimers();
    _typing.reset();
    _remoteCursorVisible.dispose();
    _pastesTooLong.dispose();
    super.dispose();
  }
}
