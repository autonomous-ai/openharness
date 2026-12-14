import 'dart:async';

import 'package:clock/clock.dart';
import 'package:flutter/foundation.dart';

import '../widgets/engine_identity.dart';
import 'remote_usage.dart';
import 'usage_accounts.dart';
import 'usage_controller.dart';
import 'usage_window.dart';

/// Preserve distinct account identities even when their short labels collide.
String subscriptionSearchId(Map<String, Object?> row) =>
    'model:subscription:${row['engine']}:${row['title']}:${row['accountKey'] ?? row['account']}';

/// Subscription readings for the Models panel, the pane pickers and New Harness.
///
/// Each machine's daemon is asked on its own (`usage_read`), and its answer merges by machine. A
/// machine is read when its turn ends, when it connects and when a usage view opens, so a figure is
/// in hand before anyone looks; [safetyNet] catches usage spent outside Harness. A machine is asked
/// at most once per [machineCap]: a trigger inside it arms one trailing read at its end, so a busy
/// day's last turn is still read, and a trigger's read of Codex's cached answer one [codexCached]
/// settle read. A late answer is asked again after [lateFollowUp], and a failed
/// one at [failureRetries]. A figure stays on screen for up to [maxAge]; after that it is too old
/// to trust and the row says "Usage unavailable".
class ModelsMenuController extends ChangeNotifier {
  ModelsMenuController({
    UsageController? usage,
    this._readMachine,
    Iterable<String> Function()? machines,
    DateTime Function()? now,
    ValueListenable<bool>? seen,
  }) : _usage = usage ?? UsageController(),
       _ownsUsage = usage == null,
       _machinesNow = machines,
       _now = now ?? clock.now,
       _seen = seen {
    _usage.addListener(_changed);
    seen?.addListener(_seenChanged);
  }

  /// At most one read of a machine starts within this. A minute keeps a busy hour to 60 reads a
  /// machine while a turn's spend still shows within a minute of its end.
  static const machineCap = Duration(minutes: 1);

  /// How long the daemon answers Codex from its last read (`CODEX_FRESH_MS`,
  /// cli/src/services/usage.ts). A trigger's read that starts within this of the machine's previous
  /// read may get that read's Codex figure, so one settle read goes this long after the previous
  /// one, when the cache has gone: a burst's last turn shows in minutes, not at the [safetyNet].
  static const codexCached = Duration(minutes: 3);

  /// Every machine is read this often once [start] ran: usage spent outside Harness pushes nothing,
  /// and this comes before [maxAge] blanks the figure.
  static const safetyNet = Duration(minutes: 45);

  /// A late or busy answer (Codex still reading) is asked again this long after. The daemon keeps
  /// a late Codex answer for 6 minutes (`CODEX_LATE_MS`), so this one finds it.
  static const lateFollowUp = Duration(minutes: 2);

  /// A failed read is retried after each of these in turn, then waits for [safetyNet].
  static const failureRetries = [
    Duration(minutes: 1),
    Duration(minutes: 2),
    Duration(minutes: 5),
  ];

  /// How long a figure is shown before it is too old to trust.
  static const maxAge = Duration(hours: 1);

  /// Whether the window is in sight (`AppNotifier.inSight`); null is always. Out of sight nothing
  /// is read (task #2953): a read that comes due is owed, and each owed machine is read once on
  /// return.
  final ValueListenable<bool>? _seen;

  /// Each owed machine, and what its owed read stands for.
  final Map<String, _Ask> _owed = {};

  void _seenChanged() {
    if (_seen?.value != true || _owed.isEmpty) return;
    final owed = {..._owed};
    _owed.clear();
    for (final MapEntry(key: id, value: ask) in owed.entries) {
      unawaited(_ask(id, ask));
    }
  }

  final UsageController _usage;
  final bool _ownsUsage;
  final Future<MachineUsageRead> Function(String machineId)? _readMachine;
  final Iterable<String> Function()? _machinesNow;
  final DateTime Function() _now;

  /// Each machine's pacing, by machine id.
  final Map<String, _MachinePace> _machines = {};

  /// The [safetyNet], running from [start] until [reset].
  Timer? _net;

  Future<void>? _pending;
  DateTime? _lastAttempt;
  bool _failed = false;
  bool _disposed = false;

  /// Advanced by [reset], so a read the previous account started is told apart from the next's.
  int _account = 0;

  bool get _refreshing =>
      _pending != null || _machines.values.any((pace) => pace.reading != null);

  List<Map<String, Object?>> get rows => [
    for (final account in _usage.accounts)
      _row(account, _now(), failed: _failed, refreshing: _refreshing),
  ];

  /// The subscription the selected agent machine can actually use. An account
  /// seen only on another computer must not be presented as this one's login.
  Map<String, Object?>? subscriptionFor(
    String engine, {
    required bool local,
    required String machineName,
  }) {
    for (final account in _usage.accounts) {
      if (account.provider.engineId == engine &&
          (local ? account.isLocal : account.machines.contains(machineName))) {
        return _row(account, _now(), failed: _failed, refreshing: _refreshing);
      }
    }
    return null;
  }

  /// Reads every machine now, each through its cap, and then every [safetyNet], so the figure is
  /// ready before anyone opens a menu. Triggers ([turnEnded], [machineConnected]) read only after
  /// this. Callers keep this out of tests: the net is a periodic timer.
  void start() {
    if (_disposed || _net != null) return;
    _net = Timer.periodic(safetyNet, (_) => _askEvery(_plain));
    _askEvery(_plain);
  }

  /// A usage view opened: this computer's sources (at most once a minute) and every machine, each
  /// through its cap.
  Future<void> refresh() {
    if (_disposed) return Future.value();
    // Re-evaluate expired windows even if another request is already running.
    _changed();
    final machines = _askEvery(_trigger);
    final local = _refreshLocal();
    // Announce the read itself, so an expired row says "Checking usage…" while it runs rather than
    // "Usage unavailable" for a figure that is on its way.
    _changed();
    return machines.isEmpty ? local : Future.wait([local, ...machines]);
  }

  /// [machineId] connected: its figure may have moved while it was away.
  void machineConnected(String machineId) {
    if (_net != null) unawaited(_ask(machineId, _trigger));
  }

  /// A turn ended on [machineId]: it spent some of its allowance.
  void turnEnded(String machineId) {
    if (_net != null) unawaited(_ask(machineId, _trigger));
  }

  /// [machineId] went offline or was removed: its row goes, its waiting reads with it, and a read
  /// still on its way lands nowhere. Its pacing stays until [reset]: a machine that comes back still
  /// waits out its cap and the read on its way, or a quick reconnect would read twice at once.
  void forgetMachine(String machineId) {
    if (_disposed) return;
    final pace = _machines[machineId];
    if (pace != null) {
      pace.timer?.cancel();
      pace
        ..timer = null
        ..due = null
        ..queued = null
        ..failures = 0
        ..gone += 1;
    }
    _owed.remove(machineId);
    _usage.forgetMachine(machineId);
  }

  List<Future<void>> _askEvery(_Ask ask) => [
    for (final id in [...?_machinesNow?.call()]) _ask(id, ask),
  ];

  /// Reads [id] now, or at the end of its cap, or once the read under way lands. Completes when the
  /// read under way lands.
  Future<void> _ask(String id, _Ask ask) {
    if (_disposed ||
        _readMachine == null ||
        !(_machinesNow?.call().contains(id) ?? false)) {
      return Future.value();
    }
    if (_seen?.value == false) {
      _owed[id] = _merged(_owed[id], ask);
      return Future.value();
    }
    final pace = _machines.putIfAbsent(id, _MachinePace.new);
    if (pace.reading case final reading?) {
      // Asked again when it lands, through the cap: a timer here would only find it still running.
      pace.queued = _merged(pace.queued, ask);
      return reading;
    }
    final opens = pace.lastStart?.add(machineCap);
    if (opens == null || !_now().isBefore(opens)) {
      return _read(id, pace, ask);
    }
    _arm(id, pace, opens, ask);
    return Future.value();
  }

  /// One waiting read per machine: the earliest asked wins, and it stands for every read asked.
  void _arm(String id, _MachinePace pace, DateTime at, _Ask ask) {
    final waiting = pace.due;
    pace.dueAsk = _merged(waiting == null ? null : pace.dueAsk, ask);
    if (waiting != null && !at.isBefore(waiting)) return;
    pace.timer?.cancel();
    pace.due = at;
    pace.timer = Timer(at.difference(_now()), () {
      pace
        ..timer = null
        ..due = null;
      unawaited(_ask(id, pace.dueAsk));
    });
  }

  Future<void> _read(String id, _MachinePace pace, _Ask ask) {
    pace.timer?.cancel();
    final previous = pace.lastStart, started = _now();
    pace
      ..timer = null
      ..due = null
      ..lastStart = started;
    final account = _account, gone = pace.gone;
    final reading = pace.reading = () async {
      MachineUsageRead read;
      try {
        read = await _readMachine!(id);
      } catch (_) {
        // Never include a raw exception: it could contain authentication data.
        read = const MachineUsageRead.failed();
      }
      // An account signed out while this read was on its way.
      if (_disposed || account != _account) return;
      pace.reading = null;
      // A machine forgotten while it was on its way: its answer is dropped, a read asked since goes.
      if (gone == pace.gone) {
        _usage.applyMachine(id, read);
        _landed(id, pace, read.outcome, ask);
        // Codex's figure may be the daemon's cached one from the previous read.
        if (ask.trigger &&
            read.outcome == MachineUsageOutcome.answered &&
            _hasCodexFigure(read) &&
            previous != null &&
            started.difference(previous) < codexCached) {
          final cacheGone = previous.add(codexCached);
          final opens = started.add(machineCap);
          _arm(id, pace, cacheGone.isAfter(opens) ? cacheGone : opens, _plain);
        }
      }
      if (pace.queued case final queued?) {
        pace.queued = null;
        unawaited(_ask(id, queued));
      }
      _changed();
    }();
    _changed();
    return reading;
  }

  void _landed(
    String id,
    _MachinePace pace,
    MachineUsageOutcome outcome,
    _Ask ask,
  ) {
    switch (outcome) {
      case MachineUsageOutcome.answered:
      case MachineUsageOutcome.empty:
        pace.failures = 0;
      case MachineUsageOutcome.late:
        // The daemon answered: a slow Codex is not a failure, and must not use up the retries.
        pace.failures = 0;
        // A follow-up that is late again waits for a trigger or the net: a machine whose Codex
        // never answers must not be asked every two minutes.
        if (!ask.followUp) {
          _arm(id, pace, _now().add(lateFollowUp), _followUp);
        }
      case MachineUsageOutcome.failed:
        final tried = pace.failures++;
        if (tried < failureRetries.length) {
          _arm(id, pace, _now().add(failureRetries[tried]), _plain);
        }
    }
  }

  Future<void> _refreshLocal() {
    if (_pending case final pending?) return pending;
    final last = _lastAttempt;
    if (last != null && _now().difference(last) < machineCap) {
      return Future.value();
    }
    _lastAttempt = _now();
    _failed = false;
    return _pending = _readLocal();
  }

  Future<void> _readLocal() async {
    final account = _account;
    try {
      await _usage.refresh();
    } catch (_) {
      // A credential/source failure must never escape into a menu callback.
      // Never include a raw exception: it could contain authentication data.
      if (account == _account) _failed = true;
    } finally {
      // A signed-out account's read neither ends nor fails the next one's.
      if (account == _account) _pending = null;
      _changed();
    }
  }

  /// Forgets the signed-out account: its other computers' rows go, the net and every waiting read
  /// stop, and the next account reads at once instead of waiting out the old one's minute, or
  /// joining its read still on the way. [start] arms again.
  void reset() {
    if (_disposed) return;
    _account++;
    _net?.cancel();
    _net = null;
    for (final pace in _machines.values) {
      pace.timer?.cancel();
    }
    _machines.clear();
    _owed.clear();
    _pending = null;
    _lastAttempt = null;
    _usage.forgetRemote();
  }

  void _changed() {
    if (!_disposed) notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    _net?.cancel();
    for (final pace in _machines.values) {
      pace.timer?.cancel();
    }
    _seen?.removeListener(_seenChanged);
    _usage.removeListener(_changed);
    if (_ownsUsage) _usage.dispose();
    super.dispose();
  }

  static Map<String, Object?> _row(
    UsageAccount account,
    DateTime now, {
    required bool failed,
    bool refreshing = false,
  }) {
    final reading = account.reading;
    final provider = switch (reading.provider) {
      UsageProvider.claude => 'Anthropic',
      UsageProvider.codex => 'OpenAI',
    };
    final windows = reading.windows;
    final expired =
        (reading.fetchedAt != null &&
            now.difference(reading.fetchedAt!) > maxAge) ||
        windows.any((w) => w.resetsAt != null && !w.resetsAt!.isAfter(now));
    final valid =
        !failed &&
        !expired &&
        reading.hasFigures &&
        windows.every((w) => w.usedPercent.isFinite);
    final String status;
    final details = <String>[];
    // The figure behind the sentence, for a meter the words alone cannot draw. Null whenever the
    // sentence is not a figure ("Usage unavailable", "Checking usage…"), so a caller cannot mistake
    // "we could not read it" for "nothing left".
    double? remainingPercent;
    if (valid) {
      // Show the limit that will stop work first. Weekly-only summaries can
      // look healthy while a shorter window is already exhausted.
      final limiting = reading.tightest!;
      status = '${_remaining(limiting)} remaining';
      remainingPercent = (100 - limiting.usedPercent).clamp(0, 100).toDouble();
      details.add('Limiting window: ${limiting.label}');
      // A cached figure says how old it is, so an hour-old reading never passes for a live one.
      final age = reading.fetchedAt == null
          ? null
          : now.difference(reading.fetchedAt!).inMinutes;
      if (age != null && age >= 2) details.add('Read $age min ago');
      for (final window in windows) {
        final reset = window.resetsInLabel(now: now);
        details.add(
          '${window.label} — ${_remaining(window)} remaining'
          '${reset == null ? '' : ' · resets in $reset'}',
        );
      }
    } else {
      // An expired reading with a read already under way is not "unavailable": the new figure is
      // seconds out, and saying otherwise flashed "Usage unavailable" on every open after a pause.
      status = failed
          ? 'Usage unavailable'
          : expired
          ? (refreshing ? 'Checking usage…' : 'Usage unavailable')
          : switch (reading.status) {
              UsageStatus.loading => 'Checking usage…',
              UsageStatus.signedOut => 'Not signed in',
              _ => 'Usage unavailable',
            };
      details.add(
        expired && refreshing && !failed
            ? 'Reading the latest usage…'
            : expired
            ? 'The last reading has expired. Reopen Models to refresh.'
            : reading.message ?? status,
      );
    }
    return {
      'title': provider,
      'account': reading.email?.trim() ?? '',
      'accountKey': reading.account,
      'local': account.isLocal,
      'machines': account.machines,
      'status': status,
      'remainingPercent': remainingPercent,
      'details': details,
      'engine': reading.provider.engineId,
      'iconAsset': engineIdentity(reading.provider.engineId).asset,
    };
  }

  static String _remaining(UsageWindow window) {
    final left = (100 - window.usedPercent).clamp(0, 100);
    // Never round a positive remainder to zero (or a partial balance to 100).
    if (left > 0 && left < 1) return '<1%';
    return '${left.floor()}%';
  }
}

/// One machine's read pacing.
class _MachinePace {
  /// When its last read started; the next waits for [ModelsMenuController.machineCap] after.
  DateTime? lastStart;

  /// The read under way, if any.
  Future<void>? reading;

  /// The one waiting read (trailing, follow-up, retry or settle), when it goes, and what it stands
  /// for.
  Timer? timer;
  DateTime? due;
  _Ask dueAsk = _plain;

  /// What was asked while a read was under way, asked again when it lands; null for nothing.
  _Ask? queued;

  /// Failed reads in a row.
  int failures = 0;

  /// How often the machine went ([ModelsMenuController.forgetMachine]): a read started before it
  /// last went lands nowhere.
  int gone = 0;
}

/// What a read stands for: a follow-up when every ask it stands for was one, whose own late answer
/// arms none; a trigger when any was (a turn, a connect, a usage view), whose quick answer may need
/// a [ModelsMenuController.codexCached] settle read.
typedef _Ask = ({bool followUp, bool trigger});

const _Ask _plain = (followUp: false, trigger: false);
const _Ask _followUp = (followUp: true, trigger: false);
const _Ask _trigger = (followUp: false, trigger: true);

_Ask _merged(_Ask? held, _Ask ask) => held == null
    ? ask
    : (
        followUp: held.followUp && ask.followUp,
        trigger: held.trigger || ask.trigger,
      );

bool _hasCodexFigure(MachineUsageRead read) =>
    read.usage?.readings.any(
      (reading) =>
          reading.provider == UsageProvider.codex && reading.hasFigures,
    ) ??
    false;
