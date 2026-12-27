import 'dart:async';
import 'dart:math';
import 'dart:typed_data';

import '../core/models.dart';
import '../logging/app_log.dart';
import '../ws/ws_conn.dart';

/// Opens another account's harness on the computer that carries it (`cli/src/sharing/remoteWindows.ts`):
/// `{machineId, shareId}` up, answered `{readOnly, chat}` or `{error}`.
const sharedWindowOpen = 'shared_window_open';

/// The carrying computer closed the window; its `code` says why.
const sharedWindowClosed = 'shared_window_closed';

enum SharedWindowStatus {
  /// A computer is being dialled, or its connection is coming back.
  connecting,

  /// Open: the owner's terminal is reachable through the carrying computer.
  live,

  /// The carrying computer is up and the owner's machine is not; asked again on a growing wait.
  ownerAway,

  /// None of the account's own computers can carry it now. Asked again only when the machine list
  /// changes, the app comes back or the person retries: no timer of its own (Decision 13).
  noComputer,

  /// The owner ended the share or removed this account: never asked again.
  ended,
}

/// A connection of its own to one of the account's own computers ([WsConn.isolated]), not yet
/// dialled: the window calls `connect`.
typedef SharedWindowDial = WsConn Function(
  String machineId, {
  required FutureOr<void> Function(Map<String, dynamic> event) onEvent,
  required void Function(ConnectionStatus status) onStatus,
  required Future<void> Function(Uint8List localFrame) onBinary,
});

/// The line a shared pane shows when its share ends: the Desktop's (`sharedHarnessEndText`). The code
/// came from the owner's daemon or the backend, so it is read only as a code and never shown.
String sharedEndText(String code) =>
    code == 'ACCESS_REMOVED' ? 'Access removed' : 'Sharing ended';

/// One shared pane's way to another account's harness, the Desktop native's: never the owner's
/// machine and never `/api/observer-ws`, but one of the account's own computers, whose Share relay
/// holds the observer socket and carries watching and typing alike. The phone reaches that computer
/// as it reaches its own agents, on a connection of its own bound to the share by [sharedWindowOpen].
///
/// Which computer: the first of [computers] not yet tried this round. One that cannot carry it (too
/// old, refusing, busy, off, or not linked) is let go and the next tried; none left is
/// [SharedWindowStatus.noComputer]. One from before shared chat opens it and says nothing of Chat:
/// it is let go while another is left to try, which may pass the agent's Chat, and carries it only
/// should none of them (AGENTS.md 14). Any other answer, or none in [openTimeout], is the owner's
/// machine away: the same computer is asked again. The carrying computer's relay, and behind it the
/// backend and the owner, decide what may be typed; [readOnly] only keeps the phone from trying.
class SharedWindow {
  SharedWindow({
    required this.ownerMachineId,
    required this.grant,
    required this.computers,
    required this.dial,
    required this.onChanged,
    required this.onFrame,
    required this.onBinary,
    required this.askTerminal,
    this.onShareChanged,
  });

  /// The owner's machine: another account's, named in the open and never dialled.
  final String ownerMachineId;
  final SharedHarness grant;

  /// The account's own computers that may carry it, in the machine list's order: online, linked,
  /// none shared by another account, none a team computer.
  final List<String> Function() computers;
  final SharedWindowDial dial;

  /// [status], [readOnly] or [endedText] changed.
  final void Function() onChanged;

  /// The owner's terminal frames, while [status] is live.
  final FutureOr<void> Function(String type, Map<String, dynamic> payload)
  onFrame;

  /// The owner's terminal output, while [status] is live.
  final Future<void> Function(Uint8List localFrame) onBinary;

  /// The owner says the share changed; the carrying computer read it and it is Can control now.
  final void Function()? onShareChanged;

  /// Asks for the owner's terminal again, politely, while [terminalStopped].
  final void Function() askTerminal;

  /// How long a computer has to answer the open before the owner counts as away: twice the 15 s its
  /// relay waits for the owner's machine after reading the list of shares (cli/src/sharing/relay.ts),
  /// so the computer's own answer comes first; one later than that is asked again on a fresh
  /// connection ([_unanswered]).
  static const openTimeout = Duration(seconds: 30);

  /// The first wait before asking again while the owner is away, doubled each time up to
  /// [_awayCeiling].
  static const _awayFirst = Duration(seconds: 1);
  static const _awayCeiling = Duration(seconds: 30);

  /// How often a terminal that is not running is asked for again (Desktop
  /// `SharedTerminalWatch.retryEvery`).
  static const terminalRetryEvery = Duration(seconds: 10);

  SharedWindowStatus get status => _status;
  SharedWindowStatus _status = SharedWindowStatus.connecting;

  /// True for a read grant; for a write grant until the carrying computer says it may type, and for
  /// good once the owner took write back (`WRITE_REMOVED`).
  bool get readOnly => !_mayType;
  bool _mayType = false;
  bool _writeRemoved = false;

  /// [sharedEndText] once [status] is ended.
  String? get endedText => _endedText;
  String? _endedText;

  /// The opens this window has had, counted: each is a new observer on the owner's machine, which follows a shared
  /// agent's chat only from a read of its own (#5676).
  int get opens => _opens;
  int _opens = 0;

  /// Whether the computer carrying the last open passes a shared agent's chat: its open's answer says `chat`, and one
  /// from before shared chat says nothing.
  bool get chat => _chat;
  bool _chat = false;

  /// The account's own computer carrying the last open when it is one from before shared chat, and so the one to
  /// update for Chat; null when it speaks for the owner's computer ([chat]).
  String? get olderCarrier => _olderCarrier;
  String? _olderCarrier;

  /// When the carrying connection last heard from its computer: a terminal's open watchdog reads it.
  DateTime? get lastHeardAt => _conn?.lastHeardFromMachineAt;

  WsConn? _conn;
  String? _carrier;
  final _tried = <String>{};

  /// An open on [_conn] was kept: the computer carries it, and keeps it through a lost connection.
  bool _carried = false;

  /// The first computer this round that opened it saying nothing of Chat, let go for another: dialled again should
  /// none of the rest open it, as its terminal works.
  String? _older;

  /// Bumped when a connection is let go: what its callbacks say afterwards is no longer this one's.
  int _dialed = 0;

  /// Bumped for every open asked, and when its connection drops or goes: a late answer is dropped.
  int _asked = 0;
  bool _opening = false;

  /// The last open on [_conn] went unanswered: its computer may still be opening it (a slow list of
  /// shares, then its relay's wait for the owner), and refuses a second on that connection as BUSY
  /// (`remoteWindows.ts`). The next ask goes on a fresh connection to it, which lets the first go.
  bool _unanswered = false;
  bool _paused = false;
  bool _closed = false;
  Timer? _reopen;
  int _awayWaits = 0;
  Timer? _terminalRetry;

  /// Whether the owner's machine answered that the terminal is not running, as the app tells it
  /// (Desktop `SharedTerminalWatch`): an owner who restarts the harness keeps its agent id, so the
  /// same open succeeds once there is a pane to stream, and it is asked for every
  /// [terminalRetryEvery] while this window is live and in front. Sticky: each ask passes through
  /// `opening`, and the bar must not flash Live between them. Only a running terminal clears it.
  bool get terminalStopped => _terminalStopped;
  bool _terminalStopped = false;
  set terminalStopped(bool stopped) {
    if (_over) return;
    _terminalStopped = stopped;
    if (stopped) {
      _armTerminalRetry();
    } else {
      _stopTerminalRetry();
    }
  }

  bool get _over => _closed || _status == SharedWindowStatus.ended;

  /// A round over the account's computers: at first, and as the person's retry once none could carry
  /// it. Nothing while a computer is tried or carries it.
  Future<void> open() async {
    if (_over || _conn != null) return;
    _tried.clear();
    _older = null;
    _next();
  }

  /// The machine list changed: a computer may be on now. Only a window no computer could carry asks
  /// again; one being carried or tried keeps its computer.
  void computersChanged() {
    if (_paused || _status != SharedWindowStatus.noComputer) return;
    unawaited(open());
  }

  /// [machineId] carries this window no more, if it did.
  void computerGone(String machineId) {
    if (!_over && machineId == _carrier) _passOver('taken out');
  }

  /// A terminal's open went unanswered: the carrying connection is dialled again, a fresh session to
  /// the same computer (Desktop `shared_harness_panel.dart`). False, and nothing done, unless live.
  Future<bool> forceReconnect() async {
    final conn = _conn;
    if (_over || conn == null || _status != SharedWindowStatus.live) {
      return false;
    }
    _lost();
    await conn.forceReconnect();
    return true;
  }

  /// The app went into a pocket: nothing is asked or dialled until [resume].
  void pause() {
    _paused = true;
    _reopen?.cancel();
    _reopen = null;
    _stopTerminalRetry();
  }

  /// Back in front: whatever waited is asked at once, and a window no computer carries looks again.
  void resume() {
    _paused = false;
    if (_over) return;
    final conn = _conn;
    if (conn == null) {
      unawaited(open());
      return;
    }
    conn.reconnectNow();
    if (conn.isReady && _status != SharedWindowStatus.live) _ask();
    // The app asks for the terminal at once on the way back; then every [terminalRetryEvery].
    _armTerminalRetry();
  }

  /// False, and nothing sent, unless live.
  Future<bool> sendFrame(String type, Map<String, dynamic> payload) async {
    final conn = _conn;
    if (_over || _status != SharedWindowStatus.live || conn == null) {
      return false;
    }
    return conn.sendTerminalFrame(type, payload);
  }

  /// Asks the owner through the carrying computer, as a shared agent's chat is read and sent
  /// (`observer_chat_read`, `observer_chat_send`), answered as [WsConn.request] is. A [StateError],
  /// and nothing sent, unless live on a ready connection: one not ready would hold the request for
  /// its next session, which carries no window. [timeout]: the owner's computer reads a chat page
  /// for up to 10 s, behind the carrying computer and the relay.
  Future<Map<String, dynamic>> request(
    String type,
    Map<String, dynamic> payload, {
    Duration timeout = const Duration(seconds: 30),
  }) async {
    final conn = _conn;
    if (_over ||
        _status != SharedWindowStatus.live ||
        conn == null ||
        !conn.isReady) {
      throw StateError('shared window not live');
    }
    return conn.request(type, payload: payload, timeout: timeout);
  }

  /// False, and nothing leaves the phone, while [readOnly] or not live.
  Future<bool> sendBinary(Uint8List localFrame) async {
    final conn = _conn;
    if (readOnly ||
        _over ||
        _status != SharedWindowStatus.live ||
        conn == null) {
      return false;
    }
    return conn.sendTerminalBinary(localFrame);
  }

  Future<void> close() async {
    if (_closed) return;
    _closed = true;
    await _letGo();
  }

  /// Dials the next computer of this round, or says none can carry it.
  void _next() {
    if (_over) return;
    // In a pocket: the next is dialled on the way back ([resume]).
    if (_paused) {
      _set(SharedWindowStatus.connecting);
      return;
    }
    var next = _untried();
    // None of the rest opened it: back, once, to the older one that did, whose terminal works.
    if (next == null && computers().contains(_older)) {
      next = _older;
      _older = null;
    }
    if (next == null) {
      appLog.info('share', 'window: no computer of the account can carry it');
      _set(SharedWindowStatus.noComputer);
      return;
    }
    _tried.add(next);
    _carrier = next;
    final dialed = ++_dialed;
    final conn = _conn = dial(
      next,
      onEvent: (event) async {
        if (dialed == _dialed) await _onEvent(event);
      },
      onStatus: (status) {
        if (dialed == _dialed) _onStatus(status);
      },
      onBinary: (frame) async {
        if (dialed == _dialed && _status == SharedWindowStatus.live) {
          await onBinary(frame);
        }
      },
    );
    _set(SharedWindowStatus.connecting);
    unawaited(conn.connect());
  }

  /// The first of the account's computers not yet tried this round; never the owner's machine.
  String? _untried() {
    for (final machineId in computers()) {
      if (machineId != ownerMachineId && !_tried.contains(machineId)) {
        return machineId;
      }
    }
    return null;
  }

  void _onStatus(ConnectionStatus status) {
    switch (status) {
      case ConnectionStatus.connected:
        _ask();
      // WsConn says disconnected only once it stopped for good: no link to that computer, a
      // refusal no redial changes, or this window closing it (whose callbacks are gone by then).
      case ConnectionStatus.disconnected:
        _passOver('stopped');
      case ConnectionStatus.connecting:
      case ConnectionStatus.reconnecting:
        _lost();
    }
  }

  /// The carrying connection is dialling again: what was open there went with it, and its next
  /// connected asks again.
  void _lost() {
    _asked++;
    _opening = false;
    _reopen?.cancel();
    _reopen = null;
    _set(SharedWindowStatus.connecting);
  }

  void _ask() {
    final conn = _conn;
    if (_over || _paused || _opening || conn == null || !conn.isReady) return;
    _reopen?.cancel();
    _reopen = null;
    if (_unanswered) {
      _unanswered = false;
      // Its connected asks.
      _lost();
      unawaited(conn.forceReconnect());
      return;
    }
    _opening = true;
    final asked = ++_asked;
    conn
        .request(
          sharedWindowOpen,
          payload: {'machineId': ownerMachineId, 'shareId': grant.id},
          timeout: openTimeout,
        )
        .then(
          (answer) => _opened(asked, answer),
          onError: (Object error) => _refused(asked, error),
        );
  }

  void _opened(int asked, Map<String, dynamic> answer) {
    final carrier = _carrier;
    if (asked != _asked || _over || carrier == null) return;
    _opening = false;
    _awayWaits = 0;
    // A computer from before shared chat says nothing of Chat; one that says it, true or false, speaks for the
    // owner's. The first is let go before it carries anything while another is left to try; one carrying it keeps it.
    final chat = answer['chat'];
    if (chat is! bool && !_carried && _untried() != null) {
      _older ??= carrier;
      _passOver('no chat');
      return;
    }
    _carried = true;
    _older = null;
    // Anything but the computer's plain word that it may type reads.
    _mayType = grant.canWrite && !_writeRemoved && answer['readOnly'] == false;
    _chat = chat == true;
    _olderCarrier = chat is bool ? null : carrier;
    _opens++;
    // A round ends once a computer carries it: should this one go, the others are worth asking again.
    _tried
      ..clear()
      ..add(carrier);
    appLog.info(
      'share',
      'window: open through ${_short(carrier)}${readOnly ? ' · view only' : ''}'
          '${chat is bool ? '' : ' · no chat'}',
    );
    _set(SharedWindowStatus.live);
  }

  void _refused(int asked, Object error) {
    if (asked != _asked || _over) return;
    _opening = false;
    _unanswered = error is WsRequestTimeout;
    final code = error is WsRequestFailure ? error.code : null;
    if (code == 'SHARING_ENDED' || code == 'ACCESS_REMOVED') {
      _end(code!);
    } else if (code == 'UNSUPPORTED' ||
        code == 'NOT_ALLOWED' ||
        code == 'BUSY') {
      // An older computer, one that may not carry it for this phone, or a full one: which says
      // nothing of the share.
      _passOver(code!);
    } else {
      // OWNER_OFFLINE, SHARE_UNAVAILABLE, no answer from a computer that is still there, or an
      // open that could not leave: the owner's machine away, as far as this computer can tell.
      _ownerAway(
        code != null
            ? _codeForLog(code)
            : error is WsRequestTimeout
            ? 'no answer'
            : 'not sent',
      );
    }
  }

  Future<void> _onEvent(Map<String, dynamic> event) async {
    final type = event['type'];
    final payload =
        (event['payload'] as Map<String, dynamic>?) ??
        const <String, dynamic>{};
    switch (type) {
      // The relay refused this computer: off (`offline: 'refuse'`) or gone from the account. WsConn
      // would dial it again and again.
      case 'machine_select_error':
        if (payload['machineId'] == _carrier) _passOver('select refused');
        return;
      // The relay's own word that this computer went away, the socket still up.
      case 'node_status':
        if (payload['online'] != true) _passOver('offline');
        return;
      case sharedWindowClosed:
        if (_status != SharedWindowStatus.live) return;
        final code = '${payload['code']}';
        if (code == 'SHARING_ENDED' || code == 'ACCESS_REMOVED') {
          _end(code);
        } else {
          _ownerAway(_codeForLog(code));
        }
        return;
      case 'observer_share_changed':
        onShareChanged?.call();
        return;
      // The owner took Can control back: the relay types nothing more, and nor does this window.
      case 'terminal_closed' when payload['code'] == 'WRITE_REMOVED':
        _writeRemoved = true;
        _mayType = false;
        onChanged();
        return;
    }
    if (_status != SharedWindowStatus.live || type is! String) return;
    await onFrame(type, payload);
  }

  /// One clock per window, and only while live and in front: [askTerminal] goes out on the
  /// carrying connection, which only a live window has.
  void _armTerminalRetry() {
    if (!_terminalStopped ||
        _paused ||
        _over ||
        _status != SharedWindowStatus.live) {
      return;
    }
    _terminalRetry ??= Timer.periodic(terminalRetryEvery, (_) => askTerminal());
  }

  void _stopTerminalRetry() {
    _terminalRetry?.cancel();
    _terminalRetry = null;
  }

  /// [why]: a code as [_codeForLog] keeps it, or the phone's own word.
  void _ownerAway(String why) {
    _set(SharedWindowStatus.ownerAway);
    _reopen?.cancel();
    _reopen = null;
    // Asked at once on the way back ([resume]).
    if (_paused) return;
    final doubled = _awayFirst * (1 << min(_awayWaits, 5));
    final wait = doubled > _awayCeiling ? _awayCeiling : doubled;
    _awayWaits++;
    appLog.info(
      'share',
      'window: owner away ($why); asking again in ${wait.inSeconds}s',
    );
    _reopen = Timer(wait, () {
      _reopen = null;
      _ask();
    });
  }

  void _end(String code) {
    _endedText = sharedEndText(code);
    appLog.info('share', 'window: ended ($code)');
    unawaited(_letGo());
    _set(SharedWindowStatus.ended);
  }

  void _passOver(String why) {
    final carrier = _carrier;
    appLog.info(
      'share',
      'window: ${carrier == null ? '-' : _short(carrier)} passed over ($why)',
    );
    unawaited(_letGo());
    _next();
  }

  Future<void> _letGo() async {
    _dialed++;
    _asked++;
    _opening = false;
    _unanswered = false;
    _carried = false;
    _reopen?.cancel();
    _reopen = null;
    _stopTerminalRetry();
    final conn = _conn;
    _conn = null;
    _carrier = null;
    await conn?.close();
  }

  void _set(SharedWindowStatus status) {
    if (status != SharedWindowStatus.live) _stopTerminalRetry();
    if (_status == status) return;
    _status = status;
    onChanged();
  }

  /// A code as the log may keep it: a code's shape, or nothing of what was said.
  static String _codeForLog(String code) =>
      RegExp(r'^[A-Z][A-Z0-9_]{0,39}$').hasMatch(code) ? code : 'other';

  static String _short(String machineId) =>
      machineId.length <= 8 ? machineId : machineId.substring(0, 8);
}
