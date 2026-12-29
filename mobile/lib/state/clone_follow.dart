import 'dart:async';

import 'package:flutter/foundation.dart';

import '../ws/ws_conn.dart' show WsRequestFailure, WsRequestTimeout;
import 'desk_sync.dart' show DeskCloneRef;

/// Asks the clone's machine one request (`WsConn.request`).
typedef CloneRequest = Future<Map<String, dynamic>> Function(
  String type,
  Map<String, dynamic> payload,
  Duration timeout,
);

/// Where a machine's clone of a repository is (#5664), as the workspaces
/// service names it in `project_clone_watch` (`checking_out` on the wire).
/// The desktop's `clone_pane.dart`, which this package cannot import.
enum ClonePhase {
  waiting,
  connecting,
  receiving,
  resolving,
  checkingOut,
  done,
  failed,
  cancelled,
}

const _wirePhases = {
  'waiting': ClonePhase.waiting,
  'connecting': ClonePhase.connecting,
  'receiving': ClonePhase.receiving,
  'resolving': ClonePhase.resolving,
  'checking_out': ClonePhase.checkingOut,
  'done': ClonePhase.done,
  'failed': ClonePhase.failed,
  'cancelled': ClonePhase.cancelled,
};

/// One `project_clone_watch` answer: the clone's phase and numbers.
class CloneProgress {
  const CloneProgress({
    required this.phase,
    this.ahead,
    this.percent,
    this.bytes,
    this.secondsLeft,
  });

  final ClonePhase phase;
  final int? ahead, percent, bytes, secondsLeft;

  static CloneProgress? fromClone(Object? clone) {
    if (clone is! Map) return null;
    int? count(Object? value, [int max = 1 << 53]) =>
        value is int && value >= 0 && value <= max ? value : null;
    return CloneProgress(
      phase: _wirePhases[clone['phase']] ?? ClonePhase.connecting,
      ahead: count(clone['ahead']),
      percent: count(clone['percent'], 100),
      bytes: count(clone['bytes']),
      secondsLeft: count(clone['secondsLeft']),
    );
  }
}

/// The row's line: the desktop tile's, word for word.
String cloneHeadline(
  CloneProgress? progress,
  String repository,
  String engineLabel,
) => switch (progress?.phase) {
  ClonePhase.waiting => 'Waiting to clone $repository',
  ClonePhase.done => 'Starting $engineLabel',
  _ => 'Cloning $repository',
};

/// The numbers under the line, or null when there are none to show.
String? cloneDetail(CloneProgress progress) {
  switch (progress.phase) {
    case ClonePhase.waiting:
      final ahead = progress.ahead;
      return ahead == null ? null : (ahead == 0 ? 'Next' : '$ahead ahead');
    case ClonePhase.receiving:
      final parts = [
        if (progress.percent case final percent?) '$percent%',
        if (progress.bytes case final bytes?) _size(bytes),
        if (progress.secondsLeft case final seconds?) _timeLeft(seconds),
      ];
      return parts.isEmpty ? null : parts.join(' · ');
    case ClonePhase.resolving:
      final percent = progress.percent;
      return percent == null ? 'Resolving' : 'Resolving · $percent%';
    case ClonePhase.checkingOut:
      final bytes = progress.bytes;
      return bytes == null ? 'Checking out' : 'Checking out · ${_size(bytes)}';
    case ClonePhase.connecting:
    case ClonePhase.done:
    case ClonePhase.failed:
    case ClonePhase.cancelled:
      return null;
  }
}

/// Decimal GB and MB, as the desktop's tile says them.
String _size(int bytes) {
  if (bytes >= 1000000000) {
    return '${(bytes / 1000000000).toStringAsFixed(1)} GB';
  }
  return '${(bytes / 1000000).round()} MB';
}

String _timeLeft(int seconds) {
  final minutes = (seconds / 60).round().clamp(1, 1 << 31);
  if (minutes < 60) return '${minutes}m left';
  final rest = minutes % 60;
  return rest == 0
      ? '${minutes ~/ 60}h left'
      : '${minutes ~/ 60}h ${rest}m left';
}

/// What a failed start's row says, by the create's code: the desktop tile's
/// lines. The phone offers no Retry (the spec says why), so none says
/// "Choose it as a folder" differently: the words are the same everywhere.
String cloneFailureLine({
  required String code,
  String? detail,
  bool accessDenied = false,
  required String machine,
  required String repository,
}) {
  if (accessDenied) return 'No access to $repository on $machine.';
  final name = repository.split('/').last;
  return switch (code) {
    'CLONE_FAILED'
        when RegExp(
          'ssh host key',
          caseSensitive: false,
        ).hasMatch(detail ?? '') =>
      "$machine doesn't trust GitHub's SSH key. "
          'Run ssh -T git@github.com there, then retry.',
    'CLONE_UNREACHABLE' =>
      'Could not reach GitHub from $machine. Check the connection, then retry.',
    'CLONE_TIMEOUT' =>
      'Cloning stopped making progress. Check the connection, then retry.',
    'GIT_UNAVAILABLE' =>
      "Git isn't installed on $machine. Install it, then retry.",
    'PROJECT_EXISTS' =>
      '$name already exists in your projects. Choose it as a folder.',
    'CLONE_DISK_FULL' =>
      "$machine's disk is full. Free some space, then retry.",
    'CLONE_BUSY' => '$machine is cloning 19 repositories. Retry when one ends.',
    'SERVICE_UNAVAILABLE' => 'Harness restarted while cloning. Retry.',
    'missing' => 'This start is no longer on $machine.',
    'unconfirmed' =>
      'Lost track of this start on $machine. It may be running there.',
    _ =>
      detail != null && detail.trim().isNotEmpty
          ? detail
          : 'Could not clone $repository on $machine.',
  };
}

/// Why a start ended without its agent.
typedef CloneFailure = ({String code, String? detail, bool accessDenied});

/// The phone's follow of one clone tile on the desk (#5664): how the start
/// went (`agent_create_status`), then `project_clone_watch` with the last
/// revision while the clone runs, the status again once it ends. The
/// desktop's `ClonePaneFollow` for a start made elsewhere; the phone never
/// starts one. An answer it cannot use is asked again after [retryAfter],
/// never at once. Everything it asks ends at [dispose].
class PhoneCloneFollow extends ChangeNotifier {
  PhoneCloneFollow({
    required this.clone,
    required this.request,
    required this.onCreated,
    required this.onCancelled,
    this.retryAfter = const Duration(seconds: 10),
  });

  final DeskCloneRef clone;
  final CloneRequest request;

  /// The agent exists: the machine's answer (`agent`).
  final void Function(Map<String, dynamic> created) onCreated;

  /// The start ended cancelled, from here or anywhere else.
  final VoidCallback onCancelled;
  final Duration retryAfter;

  CloneProgress? progress;
  CloneFailure? failure;

  /// False once the machine refuses the watch (an older CLI): no numbers
  /// and no Cancel, the status alone followed.
  bool supportsCancel = true;

  /// A Cancel was sent and the start has not ended yet.
  bool get cancelling => _cancelling;
  bool _cancelling = false;

  /// The machine never answered the last Cancel, nor anything since: the row
  /// offers Close instead.
  bool get silent => _silent;
  bool _silent = false;

  int? _revision;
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
  Timer? _timer;
  int _epoch = 0;
  bool _ended = false;
  bool _disposed = false;

  bool _current(int epoch) => !_disposed && !_ended && epoch == _epoch;

  void start() {
    _started = true;
    unawaited(_status(_epoch));
  }

  bool _started = false;

  /// Whether it asks the machine anything now or later: what the phone's
  /// bound on its follows counts. A start that ended asks nothing more.
  bool get following => _started && !_ended;

  /// Not asked about yet: past the phone's bound, until a follow ends.
  bool get waiting => !_started && !_ended;

  /// Stops the clone on its machine, followed or still [waiting]; either way
  /// it then asks how the start ended.
  Future<void> cancel() async {
    if (_cancelling || _disposed || _ended) return;
    _cancelling = true;
    _started = true;
    notifyListeners();
    final epoch = _epoch;
    final Map<String, dynamic> answer;
    try {
      // The machine answers once git is killed and closed, and its run ended.
      answer = await request('project_clone_cancel', {
        'repositoryUrl': clone.repository,
      }, const Duration(seconds: 30));
    } catch (error) {
      if (_current(epoch)) {
        _cancelling = false;
        // A connection that dropped is no silence: Cancel can be pressed again.
        _silent = error is WsRequestTimeout;
        notifyListeners();
      }
      return;
    }
    if (!_current(epoch)) return;
    if (answer['cancelled'] != true) {
      _cancelling = false;
      notifyListeners();
    }
    unawaited(_status(epoch));
  }

  void _settle(int epoch, Map<String, dynamic> answer) {
    switch (answer['state']) {
      case 'created':
        _end();
        onCreated(answer);
      case 'failed':
        final failed = answer['failure'];
        if (failed is Map && failed['code'] == 'CLONE_CANCELLED') {
          _end();
          onCancelled();
          return;
        }
        _fail(
          failed is Map && failed['code'] is String
              ? failed['code'] as String
              : 'CLONE_FAILED',
          failed is Map && failed['detail'] is String
              ? failed['detail'] as String
              : null,
          accessDenied: failed is Map && failed['access'] == 'denied',
        );
      case 'cancelled':
        _end();
        onCancelled();
      case 'missing':
        _fail('missing', null);
      case 'unavailable':
        _fail('unavailable', _unavailable);
      case 'unconfirmed':
        // The machine's Harness restarted during the start, and never learns
        // how it went (cli agentCreationReceipt.ts: for good). Its clone may
        // run on, and is shown until it is over; a cancelled one started
        // nothing.
        _lost = true;
        if (_cloneOver && progress?.phase == ClonePhase.cancelled) {
          _end();
          onCancelled();
        } else if (_cloneOver || !supportsCancel) {
          _fail('unconfirmed', null);
        } else {
          _follow(epoch);
        }
      default:
        // `pending`: still going.
        _follow(epoch);
    }
  }

  void _follow(int epoch, {bool later = false}) {
    if (!supportsCancel) {
      _later(epoch, _status);
    } else if (_cloneOver) {
      final gap = _statusAsked < _statusGaps.length
          ? _statusGaps[_statusAsked]
          : retryAfter;
      _statusAsked++;
      _later(epoch, _status, after: gap);
    } else if (later) {
      _later(epoch, _watch);
    } else {
      unawaited(_watch(epoch));
    }
  }

  Future<void> _watch(int epoch) async {
    final Map<String, dynamic> answer;
    try {
      answer = await request('project_clone_watch', {
        'repositoryUrl': clone.repository,
        'after': ?_revision,
      }, const Duration(seconds: 30));
    } on WsRequestFailure catch (refused) {
      if (!_current(epoch)) return;
      if (refused.code == 'UNSUPPORTED' || refused.code == 'OWNER_REQUIRED') {
        supportsCancel = false;
        notifyListeners();
      }
      _follow(epoch, later: true);
      return;
    } catch (_) {
      if (_current(epoch)) _follow(epoch, later: true);
      return;
    }
    if (!_current(epoch)) return;
    _heard();
    final revision = answer['revision'];
    if (revision is! int || revision < 0) {
      _follow(epoch, later: true);
      return;
    }
    final seen = (_revision ?? 0) > 0;
    final moved = revision != _revision;
    _revision = revision;
    final read = CloneProgress.fromClone(answer['clone']);
    if (read == null) {
      if (seen || _lost) _cloneOver = true;
      unawaited(_status(epoch));
      return;
    }
    if (moved) {
      progress = read;
      notifyListeners();
    }
    switch (read.phase) {
      case ClonePhase.done || ClonePhase.failed || ClonePhase.cancelled:
        _cloneOver = true;
        unawaited(_status(epoch));
      default:
        unawaited(_watch(epoch));
    }
  }

  Future<void> _status(int epoch) async {
    final Map<String, dynamic> answer;
    try {
      answer = await request('agent_create_status', {
        'creationId': clone.creationId,
      }, const Duration(seconds: 10));
    } catch (_) {
      if (_current(epoch)) _follow(epoch, later: true);
      return;
    }
    if (!_current(epoch)) return;
    _heard();
    _settle(epoch, answer);
  }

  void _heard() {
    if (!_silent) return;
    _silent = false;
    notifyListeners();
  }

  void _later(
    int epoch,
    Future<void> Function(int epoch) ask, {
    Duration? after,
  }) {
    _timer?.cancel();
    _timer = Timer(after ?? retryAfter, () {
      _timer = null;
      if (_current(epoch)) unawaited(ask(epoch));
    });
  }

  /// The machine says the agent was made, but none this phone can place.
  void unusable() => _fail('unavailable', _unavailable);

  static const _unavailable =
      'This harness started but is no longer available.';

  void _fail(String code, String? detail, {bool accessDenied = false}) {
    _end();
    failure = (code: code, detail: detail, accessDenied: accessDenied);
    notifyListeners();
  }

  void _end() {
    _ended = true;
    _epoch++;
    _timer?.cancel();
    _timer = null;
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
