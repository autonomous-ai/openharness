import 'dart:async';

import 'package:flutter/foundation.dart';

import 'usage_accounts.dart';
import 'usage_source.dart';
import 'usage_window.dart';

/// What each agent account has spent, for the model sheets and for what a Harness from before accounts says on Accounts
/// (`AppNotifier.olderUsage`).
///
/// Each machine is read on its own (`usage_read`), when asked: a screen asks every machine as it
/// opens ([refresh]) and one machine when its turn ends ([turnEnded]). A machine is read at most
/// once per [machineCap]; a trigger inside it arms one trailing read at its end, so a busy hour's
/// last turn still shows. Neither vendor pushes, and a page nobody has open needs no figures, so
/// nothing here runs on a clock of its own: the trailing reads' one-shots are its only timers.
///
/// **The last good reading stays on screen through a failed read** — a page
/// that blanked whenever a network hiccup landed would be worse than one that
/// quietly went [stale].
///
/// ⚠️ **Deliberately different from the desktop's controller in ONE way: this
/// one reads no LOCAL sources.** The desktop constructs its
/// `[ClaudeUsageSource(), CodexUsageSource()]` by default (neither has a copy
/// here), because the machine
/// it runs on is also the machine `claude login` and `codex login` wrote their
/// tokens on — the macOS Keychain item `Claude Code-credentials`,
/// `~/.claude/.credentials.json`, `~/.codex/auth.json`. **A phone has none of
/// those**, and never will: no agent CLI ever signs in here, and the sandbox
/// has no `~` in the sense those paths mean. The desktop's `UsageCredentials` would answer
/// null for every one of them — safely, since it only ever `existsSync`s a file
/// and skips the Keychain off macOS — but the readings it produced would all be
/// [UsageStatus.signedOut], which is the exact wrong sentence: it invites the
/// reader to sign in on a device where signing in is not a thing that exists,
/// and the empty state it drives would hide the real answer, that no machine
/// has been linked yet.
///
/// So on the phone the sources list is EMPTY and every figure comes from
/// `usage_read` over the relay — see `AppNotifier.readMachineUsage`.
/// The seam is kept rather than removed: the parameter still takes sources, so
/// the grouping, the statuses and this file's shape stay identical to the
/// desktop's, and a build that one day has a local account to read needs no new
/// controller.
class UsageController extends ChangeNotifier {
  UsageController({
    List<UsageSource> sources = const [],
    this._readMachine,
    this._machineIds,
    Iterable<String> Function()? machineIdsKept,
    DateTime Function()? now,
  }) : _sources = List.unmodifiable(sources),
       _machineIdsKept = machineIdsKept ?? _machineIds,
       _now = now ?? DateTime.now {
    for (final source in _sources) {
      _readings[source.provider] = ProviderUsage.loading(source.provider);
    }
  }

  /// At most one read of a machine starts within this. A minute keeps a busy hour to 60 reads a
  /// machine, while a turn's spend still shows within a minute of its end.
  static const machineCap = Duration(minutes: 1);

  /// This device's own accounts. Empty on the phone — see the class comment.
  final List<UsageSource> _sources;

  /// Asks one machine what ITS accounts have spent (`AppNotifier.readMachineUsage`): null when it
  /// does not answer or has nothing to say. Null asks nobody, which on the phone means there is
  /// nothing to read at all.
  final Future<MachineUsage?> Function(String machineId)? _readMachine;

  /// The machines a read may ask now (`AppNotifier.usageMachineIds`).
  final Iterable<String> Function()? _machineIds;

  /// The machines whose figures stay (`AppNotifier.usageMachineIdsKept`): those a read may ask,
  /// and those redialling, whose card, waiting read and answer on its way all wait for them.
  final Iterable<String> Function()? _machineIdsKept;

  final DateTime Function() _now;

  /// Each machine's last answer, by machine id, in the order they first answered.
  final Map<String, MachineUsage> _remote = {};

  /// The machines whose entry shows a figure from an earlier read than their last.
  final Set<String> _carried = {};

  /// Each machine's pacing, by machine id.
  final Map<String, _MachinePace> _paces = {};

  final Map<UsageProvider, ProviderUsage> _readings = {};

  bool _disposed = false;
  int _request = 0;

  /// A read has been asked for and none has landed yet.
  ///
  /// Both halves matter. It is false before the first [refresh], because a
  /// controller nobody has asked is not *waiting* for anything — and a page that
  /// drew a skeleton for it would be promising an answer that was never coming.
  /// It is false again after the first read lands, so a later one keeps the
  /// figures already on screen rather than replacing them with skeletons.
  bool get loading => _started && !_landed;

  bool _started = false;
  bool _landed = false;

  /// What is on screen is older than it looks: some machine's figure is from a
  /// read before its last one, which did not renew it — no answer at all, or a
  /// vendor it could not reach. The local half, which the phone never reads, is
  /// stale when every source failed.
  bool get stale => _localStale || _carried.isNotEmpty;

  bool _localStale = false;

  /// Every LOCAL provider's reading, in the order the sources were given. Empty
  /// on the phone, which is what makes [accounts] entirely remote.
  List<ProviderUsage> get readings => [
    for (final source in _sources) _readings[source.provider]!,
  ];

  /// The providers with figures worth printing.
  List<ProviderUsage> get answered => [
    for (final reading in readings)
      if (reading.hasFigures) reading,
  ];

  /// One figure per ACCOUNT, this device's first — see [groupUsageAccounts].
  ///
  /// [readings] stays this device's alone; this is the grouped view. On the
  /// phone every entry comes from a machine across the relay, so every entry
  /// carries the machine label that names it.
  List<UsageAccount> get accounts => groupUsageAccounts(readings, machines);

  /// The machines that have answered, in the order they first answered.
  /// Empty is a real answer here rather than a blank: it is what "no machine
  /// has anything to say" looks like once [hasAnswer] is true.
  List<MachineUsage> get machines => [..._remote.values];

  /// [machineId]'s last answer: null before one came, or once it is no longer kept.
  MachineUsage? answerOf(String machineId) => _remote[machineId];

  /// Whether [machineId] was read and never answered: no answer at all, which an older CLI's silence also is.
  bool unanswered(String machineId) {
    final pace = _paces[machineId];
    return pace != null &&
        pace.lastStart != null &&
        !pace.reading &&
        !_remote.containsKey(machineId);
  }

  /// Whether the page has anything at all to say — figures, or a reason there
  /// are none. False only before the first read lands.
  ///
  /// The remote half is what decides it here, since there are no local
  /// readings to move out of [UsageStatus.loading].
  bool get hasAnswer =>
      _landed || readings.any((r) => r.status != UsageStatus.loading);

  /// The app went into a pocket: nothing is asked until [resume], and a
  /// trailing read waits for it. A read under way still lands.
  ///
  /// Android keeps a backgrounded app running, and a turn may end there: a
  /// relay round trip for a page nobody can see.
  void pause() {
    if (_disposed || _paused) return;
    _paused = true;
    for (final pace in _paces.values) {
      pace.cancelTrailing();
    }
  }

  /// Back in front after [pause]: every machine, each through its cap. Without
  /// a [pause] first — a moment on the app switcher — nothing.
  void resume() {
    if (_disposed || !_paused) return;
    _paused = false;
    unawaited(refresh());
  }

  bool _paused = false;

  /// This device's accounts and every listed machine's, each machine through
  /// its cap — and landing apart. A remote machine is a relay round trip away
  /// and may never answer at all (see `AppNotifier.readMachineUsage`), so it
  /// must not hold up figures this device or another machine already has. Each
  /// read notifies when it lands; the future completes when the reads this
  /// started have. A machine inside its cap is read at the cap's end, which this
  /// does not wait for: a pull's spinner ends at once.
  Future<void> refresh() async {
    await Future.wait([_refreshLocal(), _refreshRemote()]);
  }

  /// [machineId]'s turn ended, so its accounts spent some of their allowance:
  /// that machine, through its cap. Nothing for a machine not listed.
  void turnEnded(String machineId) => unawaited(_ask(machineId));

  /// The machines have changed. Each one no longer kept (removed, offline, disconnected, parked)
  /// loses its figures and its waiting read, as the Desktop forgets a machine's usage row, so its
  /// card cannot pass for a live one; a redialling one keeps both. Its pacing stays: a machine
  /// that comes back still waits out its cap. One back from a redial is asked the read that
  /// waited for it, and one listed for the first time is asked.
  void machinesChanged() {
    if (_disposed) return;
    if (_forgetUnkept()) notifyListeners();
    final listed = {...?_machineIds?.call()};
    for (final id in listed) {
      if (!_paces.containsKey(id)) unawaited(_ask(id));
    }
    for (final id in [..._paces.keys]) {
      final pace = _paces[id]!;
      if (pace.queued && !pace.reading && listed.contains(id)) {
        pace.queued = false;
        unawaited(_ask(id));
      }
    }
  }

  /// Drops every machine not kept, with what waits on it; true when a card went.
  bool _forgetUnkept() {
    final kept = {...?_machineIdsKept?.call()};
    for (final MapEntry(key: id, value: pace) in _paces.entries) {
      if (kept.contains(id)) continue;
      pace
        ..cancelTrailing()
        ..queued = false;
    }
    final gone = [
      for (final id in _remote.keys)
        if (!kept.contains(id)) id,
    ];
    for (final id in gone) {
      _remote.remove(id);
      _carried.remove(id);
    }
    return gone.isNotEmpty;
  }

  Future<void> _refreshRemote() async {
    final ids = [...?_machineIds?.call()];
    if (!_disposed && _forgetUnkept()) notifyListeners();
    if (_readMachine == null || ids.isEmpty) {
      // Nothing to ask, and nothing to wait for: the first refresh has still
      // RESOLVED, so the page shows its empty state rather than a skeleton
      // that would sit there for the life of the screen.
      if (_disposed) return;
      _started = true;
      _landed = true;
      notifyListeners();
      return;
    }
    await Future.wait([for (final id in ids) _ask(id)]);
  }

  /// Reads [id] now, or at the end of its cap, or once the read under way
  /// lands, or once it is back from a redial ([machinesChanged]). Completes when a read this
  /// started lands.
  Future<void> _ask(String id) {
    if (_disposed || _paused || _readMachine == null) return Future.value();
    if (!(_machineIds?.call().contains(id) ?? false)) {
      // Redialling: a machine already paced waits to be asked. One never read is not asked.
      if (_machineIdsKept?.call().contains(id) ?? false) {
        _paces[id]?.queued = true;
      }
      return Future.value();
    }
    final pace = _paces.putIfAbsent(id, _MachinePace.new);
    if (pace.reading) {
      // One read of a machine at a time, so an older answer can never land
      // over a newer one: asked again when it lands, through the cap.
      pace.queued = true;
      return Future.value();
    }
    final now = _now();
    final last = pace.lastStart;
    // A clock set back puts now before the last start: the cap counts as open, or the wait would
    // be the hour it lost and swallow every trigger inside it.
    if (last == null ||
        now.isBefore(last) ||
        !now.isBefore(last.add(machineCap))) {
      return _read(id, pace, now);
    }
    final opens = last.add(machineCap);
    // One trailing read stands for every trigger inside the minute.
    pace.trailing ??= Timer(opens.difference(now), () {
      pace.trailing = null;
      unawaited(_ask(id));
    });
    return Future.value();
  }

  Future<void> _read(String id, _MachinePace pace, DateTime now) async {
    pace
      ..cancelTrailing()
      ..lastStart = now
      ..reading = true;
    _started = true;
    MachineUsage? answer;
    try {
      answer = await _readMachine!(id);
    } catch (_) {
      // The same silence as no answer. Never include a raw exception: it
      // could contain authentication data.
    }
    if (_disposed) return;
    pace.reading = false;
    _landed = true;
    // A machine forgotten while this was on its way: its answer lands nowhere. One redialling
    // keeps it.
    if (_machineIdsKept?.call().contains(id) ?? false) _merge(id, answer);
    if (pace.queued) {
      pace.queued = false;
      unawaited(_ask(id));
    }
    notifyListeners();
  }

  /// [answer] in place of [id]'s entry, with the figures it failed to renew
  /// kept from the last one, one account at a time.
  ///
  /// Two silences are carried over: a machine that did not answer at all
  /// (null: a timeout, an older CLI), whose entry stays as it was, and a
  /// machine that answered but could not reach a vendor this time
  /// ([UsageStatus.failed] — Claude's endpoint answers 429 as a matter of
  /// course). Neither has said anything new about the account, and replacing
  /// its figure with nothing blanked that card until the next read brought it
  /// back. A figure carried over keeps its own `fetchedAt`, so the page still
  /// says how old it is, and the page is [stale].
  ///
  /// Signed out is NOT a silence: the session really ended, and the figure
  /// goes.
  void _merge(String id, MachineUsage? answer) {
    final before = _remote[id];
    if (answer == null) {
      if (before != null && before.readings.any((r) => r.hasFigures)) {
        _carried.add(id);
      }
      return;
    }
    var carried = false;
    final readings = <ProviderUsage>[];
    for (final reading in answer.readings) {
      final last = reading.status == UsageStatus.failed
          ? before?.readings
                .where((r) => r.provider == reading.provider && r.hasFigures)
                .firstOrNull
          : null;
      if (last != null) carried = true;
      readings.add(last ?? reading);
    }
    _remote[id] = MachineUsage(
      machineName: answer.machineName,
      readings: readings,
    );
    if (carried) {
      _carried.add(id);
    } else {
      _carried.remove(id);
    }
  }

  Future<void> _refreshLocal() async {
    if (_sources.isEmpty) return;
    _started = true;
    final request = ++_request;
    final results = await Future.wait(_sources.map((s) => s.read()));
    // A refresh that finished after a newer one started is thrown away: its
    // figures are the older truth, and writing them would make the page count
    // backwards.
    if (_disposed || request != _request) return;
    for (final result in results) {
      _readings[result.provider] = result;
    }
    _landed = true;
    _localStale = results.every((r) => r.status == UsageStatus.failed);
    notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    for (final pace in _paces.values) {
      pace.cancelTrailing();
    }
    super.dispose();
  }
}

/// When one machine was last read, and what waits on it.
class _MachinePace {
  /// When its last read started.
  DateTime? lastStart;

  /// A read of it is under way.
  bool reading = false;

  /// Asked while [reading], or while its machine redials: asked again when that lands, or when it
  /// is back.
  bool queued = false;

  /// The one read waiting for the end of its cap.
  Timer? trailing;

  void cancelTrailing() {
    trailing?.cancel();
    trailing = null;
  }
}
