import 'dart:async';

import 'package:flutter/foundation.dart';

import '../ws/ws_conn.dart' show WsRequestFailure, WsRequestTimeout;
import 'clone_pane.dart';

/// Asks the clone tile's machine one request (`WsConn.request`).
typedef CloneRequest = Future<Map<String, dynamic>> Function(
  String type,
  Map<String, dynamic> payload,
  Duration timeout,
);

/// Why a start from a repository ended without its agent: the create's code,
/// its words, and whether GitHub refused every way in (`access: 'denied'`).
typedef CloneFailure = ({String code, String? detail, bool accessDenied});

/// One clone tile's follow of its start (#5664, the plan's "Desktop's
/// follow"): the create, with the status beside it until the machine says it
/// holds the start ([onHeld]), then `project_clone_watch` with the last revision
/// (the status still beside it when neither was answered), then
/// `agent_create_status` once the clone ends. An answer it cannot use is
/// asked again after [retryAfter], never at once, so a bad answer cannot
/// loop at network speed. Everything it asks and waits for ends at [dispose].
class ClonePaneFollow extends ChangeNotifier {
  ClonePaneFollow({
    required this.clone,
    required this.request,
    required this.onCreated,
    required this.onCancelled,
    this.askAccount,
    this.onHeld,
    this.retryAfter = const Duration(seconds: 10),
  });

  final ClonePane clone;
  final CloneRequest request;

  /// The machine's answer once the agent exists (`agent` and `clonedVia`).
  final void Function(Map<String, dynamic> created) onCreated;

  /// The start ended cancelled, by this tile's Cancel or from anywhere else.
  final VoidCallback onCancelled;

  /// Where the account in use is, or why a start is held for it
  /// (`AccountsController.startOfNewAgent`). Null for a start that has its own.
  final Future<({String? folder, String? held})> Function()? askAccount;

  /// The machine said it holds this start, so its tile may go on the desk
  /// ([CloneOnDesk.ready]). Not called for one its answer ends.
  final VoidCallback? onHeld;
  final Duration retryAfter;

  /// The last watch answer; null before the first.
  CloneProgress? progress;
  CloneFailure? failure;

  /// False once the machine refuses the watch (an older CLI, a guest's
  /// start): the tile then shows no numbers and no Cancel, and only the
  /// status is followed.
  bool supportsCancel = true;

  int? _revision;

  /// The next watch and the next status, while they wait.
  Timer? _watchTimer, _statusTimer;

  /// The epoch whose create has not answered: a status asked meanwhile may
  /// have reached the machine first.
  int? _creatingIn;
  bool _disposed = false;

  /// The clone has ended (or ended over a minute ago and is gone): only the
  /// status can move now. The core starts the agent a moment after the
  /// clone's end, so the status asked then reads `pending`; a watch of a
  /// clone that cannot change was held its full 20 s before the tile filled
  /// (#5664 review I2). The status is asked again instead, after each of
  /// [_statusGaps], then every [retryAfter].
  bool _cloneOver = false;

  /// The machine answered `unconfirmed`: it cannot say how the start went.
  bool _lost = false;
  int _statusAsked = 0;
  static const _statusGaps = [
    Duration(milliseconds: 500),
    Duration(seconds: 1),
    Duration(seconds: 2),
    Duration(seconds: 4),
  ];

  /// The epochs whose watch and status are in flight: one watch at a time, and
  /// no status beside the watch while another is out.
  int? _watchingIn, _askingIn;

  /// Bumped when the follow ends or starts over: an answer to an older
  /// request finds it changed and is dropped.
  int _epoch = 0;

  bool _current(int epoch) => !_disposed && epoch == _epoch;

  void start() {
    _started = true;
    unawaited(_create(_epoch));
    // The create answers only after a few seconds: asked beside it, the tile
    // is on every screen at once.
    unawaited(_status(_epoch));
  }

  /// Follows a start made elsewhere (another computer, or before the app
  /// restarted): asks how it went rather than starting it again.
  void resume() {
    _started = true;
    unawaited(_status(_epoch));
  }

  /// Whether it asks the machine anything now or later: started, and its
  /// start not ended. What a screen's bound on its follows counts.
  bool get following => _started && !_disposed && !_settled && failure == null;
  bool _started = false;

  /// Not asked about yet: past its window's bound, until a follow ends.
  bool get waiting => !_started && !_disposed;

  /// Starts again after a failure, in the same tile: a new start
  /// ([creationId]) with the same choices, on the account in use by now.
  void retry(String creationId) {
    _end();
    clone.retry(creationId);
    failure = null;
    progress = null;
    supportsCancel = true;
    _revision = null;
    _settled = false;
    _cloneOver = false;
    _lost = false;
    _statusAsked = 0;
    _cancelling = false;
    final ask = askAccount;
    _askingAccount = ask != null;
    notifyListeners();
    if (ask == null) return start();
    unawaited(_startOnAccount(ask(), _epoch));
  }

  Future<void> _startOnAccount(
    Future<({String? folder, String? held})> asked,
    int epoch,
  ) async {
    final account = await asked;
    if (!_current(epoch)) return;
    _askingAccount = false;
    if (account.held case final held?) {
      return _fail('ACCOUNT_HELD', held);
    }
    clone.startIn(account.folder);
    start();
  }

  /// A Retry waits to be told its account: nothing is started yet.
  bool _askingAccount = false;

  /// Whether a Cancel was sent and the start has not ended yet.
  bool get cancelling => _cancelling;
  bool _cancelling = false;

  /// Whether the start can still be stopped from here: it has not ended (its
  /// agent made, cancelled, or failed), on a machine that can cancel it.
  bool get stoppable =>
      !_disposed &&
      !_settled &&
      !_askingAccount &&
      supportsCancel &&
      failure == null;
  bool _settled = false;

  /// Stops the clone on its machine. The tile goes once the start ends
  /// cancelled ([onCancelled]); a second press sends nothing more. False when
  /// the machine never answered in all that time, or is [offline] by the time
  /// the Cancel fails: the tile can only be closed.
  Future<bool> cancel({bool Function()? offline}) async {
    if (_cancelling || _disposed) return true;
    _cancelling = true;
    notifyListeners();
    final epoch = _epoch;
    final Map<String, dynamic> answer;
    try {
      // The machine answers once git is killed and closed (up to 10 s), and
      // its run has ended (up to 10 s more).
      answer = await request('project_clone_cancel', {
        'repositoryUrl': clone.repositoryUrl,
      }, const Duration(seconds: 30));
    } catch (error) {
      if (!_current(epoch)) return true;
      // Refused, not sent, or not known to be (its connection dropped): Cancel
      // can be pressed again.
      _cancelling = false;
      notifyListeners();
      return error is! WsRequestTimeout && !(offline?.call() ?? false);
    }
    if (!_current(epoch)) return true;
    // Nothing was cloning there: the create may still be held before its
    // clone is admitted (startup cleanup, workspaces starting), or it ended.
    // Cancel and × work again rather than stay dead while the clone then
    // runs (#5664 review I4).
    if (answer['cancelled'] != true) {
      _cancelling = false;
      notifyListeners();
    }
    // The create waiting on the clone ends now: asked at once, not at the
    // watch's next answer.
    unawaited(_status(epoch));
    return true;
  }

  Future<void> _create(int epoch) async {
    _creatingIn = epoch;
    final Map<String, dynamic> answer;
    try {
      answer =
          await request('agent_create', {
            ...clone.choices,
            'creationId': clone.creationId,
          }, const Duration(seconds: 20)).whenComplete(() {
            if (_creatingIn != epoch) return;
            _creatingIn = null;
            _statusAsked = 0;
          });
    } on WsRequestFailure catch (refused) {
      if (!_current(epoch)) return;
      // Only an internal error leaves the start's outcome unknown; any other
      // refusal is the machine checking the request before it kept it.
      if (refused.code == 'INTERNAL') {
        _status(epoch);
      } else {
        _fail(refused.code, refused.detail);
      }
      return;
    } catch (_) {
      // A timeout or a lost connection is no proof nothing started.
      if (_current(epoch)) _follow(epoch);
      return;
    }
    if (_current(epoch)) _settle(epoch, answer);
  }

  /// The machine holds this start.
  void _held() {
    if (clone.onDesk != CloneOnDesk.notYet) return;
    _statusTimer?.cancel();
    _statusTimer = null;
    _statusAsked = 0;
    clone
      ..onDesk = CloneOnDesk.ready
      ..replaces = null;
    onHeld?.call();
  }

  /// What a create or a status says: done one way or the other, or still
  /// going.
  void _settle(int epoch, Map<String, dynamic> answer) {
    switch (answer['state']) {
      case 'created':
      case null when answer['agent'] is Map:
        _end();
        _settled = true;
        onCreated(answer);
      case 'failed':
        final failed = answer['failure'];
        // Failed with no failure said: still a failure, shown with its Retry,
        // never asked again every 10 s forever (#5664 review M7).
        if (failed is! Map || failed['code'] is! String) {
          _held();
          _fail('CLONE_FAILED', null);
          return;
        }
        if (failed['code'] == 'CLONE_CANCELLED') {
          _end();
          _settled = true;
          onCancelled();
          return;
        }
        _held();
        _fail(
          failed['code'] as String,
          failed['detail'] is String ? failed['detail'] as String : null,
          accessDenied: failed['access'] == 'denied',
        );
      case 'cancelled':
        _end();
        _settled = true;
        onCancelled();
      case 'missing':
        _fail('missing', null);
      case 'unavailable':
        _held();
        _fail('unavailable', _unavailable);
      case 'unconfirmed':
        // The machine's Harness restarted during the start, and never learns
        // how it went (cli agentCreationReceipt.ts: for good). Its clone may
        // run on, and is shown until it is over; a cancelled one started
        // nothing.
        _lost = true;
        _held();
        if (_cloneOver && progress?.phase == ClonePhase.cancelled) {
          _end();
          _settled = true;
          onCancelled();
        } else if (_cloneOver || !supportsCancel) {
          _fail('unconfirmed', null);
        } else {
          _follow(epoch);
        }
      default:
        // `pending`: still going.
        if (answer['state'] == 'pending') _held();
        _follow(epoch);
    }
  }

  /// Goes on following: the watch, or the status alone for a machine that
  /// cannot be watched or a clone that has ended. A watch never says that the
  /// machine holds the start, so until it has, the status is asked beside it.
  void _follow(int epoch, {bool later = false}) {
    if (!supportsCancel) {
      _statusLater(epoch, after: retryAfter);
      return;
    }
    if (_cloneOver) {
      _statusLater(epoch);
      return;
    }
    if (clone.onDesk == CloneOnDesk.notYet &&
        _askingIn != epoch &&
        _statusTimer == null) {
      _statusLater(epoch);
    }
    if (!later) {
      _watch(epoch);
    } else if (_watchingIn != epoch) {
      _watchTimer?.cancel();
      _watchTimer = Timer(retryAfter, () => _watch(epoch));
    }
  }

  Future<void> _watch(int epoch) async {
    if (_watchingIn == epoch) return;
    _watchingIn = epoch;
    _watchTimer?.cancel();
    final Map<String, dynamic> answer;
    try {
      answer = await request('project_clone_watch', {
        'repositoryUrl': clone.repositoryUrl,
        'after': ?_revision,
      }, const Duration(seconds: 30));
    } on WsRequestFailure catch (refused) {
      if (_watchingIn == epoch) _watchingIn = null;
      if (!_current(epoch)) return;
      if (refused.code == 'UNSUPPORTED' || refused.code == 'OWNER_REQUIRED') {
        supportsCancel = false;
        notifyListeners();
      }
      _follow(epoch, later: true);
      return;
    } catch (_) {
      if (_watchingIn == epoch) _watchingIn = null;
      if (_current(epoch)) _follow(epoch, later: true);
      return;
    }
    if (_watchingIn == epoch) _watchingIn = null;
    if (!_current(epoch)) return;
    final revision = answer['revision'];
    if (revision is! int || revision < 0) {
      _follow(epoch, later: true);
      return;
    }
    final moved = revision != _revision;
    final seen = (_revision ?? 0) > 0;
    _revision = revision;
    if (answer['clone'] == null) {
      // Gone after it was seen: it ended over a minute ago. Never seen: it
      // may not have been admitted yet, and the next watch shows it, unless
      // the machine lost the start.
      if (seen || _lost) _cloneOver = true;
      _status(epoch);
      return;
    }
    final read = CloneProgress.fromWatch(answer);
    if (read == null) {
      _follow(epoch, later: true);
      return;
    }
    if (moved) {
      progress = read;
      notifyListeners();
    }
    switch (read.phase) {
      case ClonePhase.done || ClonePhase.failed || ClonePhase.cancelled:
        _cloneOver = true;
        _status(epoch);
      default:
        _watch(epoch);
    }
  }

  Future<void> _status(int epoch) async {
    final creating = _creatingIn == epoch;
    _askingIn = epoch;
    _statusTimer?.cancel();
    _statusTimer = null;
    final Map<String, dynamic> answer;
    try {
      answer =
          await request('agent_create_status', {
            'creationId': clone.creationId,
          }, const Duration(seconds: 10)).whenComplete(() {
            if (_askingIn == epoch) _askingIn = null;
          });
    } catch (_) {
      if (_current(epoch)) _follow(epoch, later: true);
      return;
    }
    if (!_current(epoch)) return;
    final id = answer['creationId'];
    if (id != null && id != clone.creationId) {
      _follow(epoch, later: true);
      return;
    }
    // Asked before the create was there, so not the machine's last word: asked
    // again until the create is answered. It goes on from that answer.
    if (creating && answer['state'] == 'missing') {
      if (_creatingIn == epoch || clone.onDesk == CloneOnDesk.notYet) {
        _statusLater(epoch);
      }
      return;
    }
    _settle(epoch, answer);
  }

  /// Asks the status again [after] a while: the next of [_statusGaps], then
  /// every [retryAfter].
  void _statusLater(int epoch, {Duration? after}) {
    after ??= _statusAsked < _statusGaps.length
        ? _statusGaps[_statusAsked]
        : retryAfter;
    _statusAsked++;
    _statusTimer?.cancel();
    _statusTimer = Timer(after, () => _status(epoch));
  }

  /// The machine says the agent was made, but its answer holds none this app
  /// can place (or the machine has left): read as `unavailable`, with its
  /// line and Retry, never a tile left saying Cloning (#5664 review M6).
  void unusable() {
    _held();
    _fail('unavailable', _unavailable);
  }

  static const _unavailable =
      'This harness started but is no longer available.';

  void _fail(String code, String? detail, {bool accessDenied = false}) {
    _end();
    failure = (code: code, detail: detail, accessDenied: accessDenied);
    notifyListeners();
  }

  /// Stops every timer and drops every answer still to come.
  void _end() {
    _epoch++;
    _watchTimer?.cancel();
    _statusTimer?.cancel();
    _statusTimer = null;
  }

  @override
  void notifyListeners() {
    if (!_disposed) super.notifyListeners();
  }

  @override
  void dispose() {
    _end();
    _disposed = true;
    super.dispose();
  }
}
