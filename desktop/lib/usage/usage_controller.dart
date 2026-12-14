import 'package:flutter/foundation.dart';

import 'remote_usage.dart';
import 'usage_accounts.dart';
import 'usage_source.dart';
import 'usage_window.dart';

/// What each agent account has spent, for the status rail and the Models menu.
///
/// Each machine's CLI owns its rate-limit report, and each machine is read on its own:
/// [applyMachine] merges one machine's answer by machine id and leaves the others' rows alone.
/// `ModelsMenuController` decides when a machine is asked; this controller has no clock of its
/// own and reads only when asked.
///
/// **The last good reading stays on screen through a failed read** — a
/// strip that blanked whenever a network hiccup landed would be worse than one
/// that quietly went [stale]. The sources are
/// read in parallel because one being slow says nothing about the other.
class UsageController extends ChangeNotifier {
  UsageController({List<UsageSource>? sources})
    : _sources = sources ?? const [] {
    for (final source in _sources) {
      _readings[source.provider] = ProviderUsage.loading(source.provider);
    }
  }

  final List<UsageSource> _sources;

  /// Each machine's last report, by machine id.
  final Map<String, MachineUsage> _machines = {};

  final Map<UsageProvider, ProviderUsage> _readings = {};

  bool _disposed = false;
  int _request = 0;

  /// A cycle has been asked for and none has landed yet.
  ///
  /// Both halves matter. It is false before the first [refresh], because a
  /// controller nobody has asked is not *waiting* for anything — and a rail that
  /// drew a skeleton for it would be promising an answer that was never coming.
  /// It is false again after the first cycle lands, so a later refresh keeps the
  /// figures already on screen rather than replacing them with skeletons.
  bool get loading => _started && !_landed;

  bool _started = false;
  bool _landed = false;

  /// The last cycle failed for every provider and what is on screen is older
  /// than it looks.
  bool stale = false;

  /// Every provider's reading, in the order the sources were given.
  List<ProviderUsage> get readings => [
    for (final source in _sources) _readings[source.provider]!,
    for (final machine in _machines.values.where((machine) => machine.isLocal))
      ...machine.readings,
  ];

  /// The providers with figures worth printing on the rail.
  List<ProviderUsage> get answered => [
    for (final reading in readings)
      if (reading.hasFigures) reading,
  ];

  /// One figure per ACCOUNT, this computer's first — see [groupUsageAccounts].
  ///
  /// [readings] stays this computer's alone; this is the grouped view.
  List<UsageAccount> get accounts => groupUsageAccounts(
    readings,
    _machines.values.where((machine) => !machine.isLocal).toList(),
  );

  /// This computer's own sources. Machines, this one's daemon included, come
  /// in through [applyMachine].
  Future<void> refresh() => _refreshLocal();

  /// One machine's answer, merged by [machineId]. An answer, late or not,
  /// replaces that machine's readings provider by provider. Only a late answer
  /// keeps a figure: Codex's last one, while Codex is still reading beside a
  /// live Claude. Any other provider the daemon could not read is replaced,
  /// since the daemon is saying it no longer knows (a Claude report over an
  /// hour old, reset since, or never written). A failed or empty read changes
  /// nothing: the last figure stays until the menu's age limit retires it.
  void applyMachine(String machineId, MachineUsageRead read) {
    final usage = read.usage;
    if (_disposed || usage == null) return;
    if (read.outcome != MachineUsageOutcome.answered &&
        read.outcome != MachineUsageOutcome.late) {
      return;
    }
    final previous = _machines[machineId];
    _machines[machineId] = previous == null
        ? usage
        : MachineUsage(
            machineName: usage.machineName,
            isLocal: usage.isLocal,
            readings: [
              for (final reading in usage.readings)
                (read.outcome == MachineUsageOutcome.late
                        ? _keptCodex(previous, reading)
                        : null) ??
                    reading,
            ],
          );
    notifyListeners();
  }

  /// [previous]'s Codex figure, when [reading] is the Codex that has not
  /// answered yet and there is one to keep.
  static ProviderUsage? _keptCodex(
    MachineUsage previous,
    ProviderUsage reading,
  ) {
    if (reading.provider != UsageProvider.codex ||
        reading.status != UsageStatus.failed) {
      return null;
    }
    for (final last in previous.readings) {
      if (last.provider == reading.provider && last.hasFigures) return last;
    }
    return null;
  }

  /// Drops one machine's figures: it went offline or was removed.
  void forgetMachine(String machineId) {
    if (_disposed || _machines.remove(machineId) == null) return;
    notifyListeners();
  }

  /// Drops every machine's figures: they belonged to the account that just
  /// signed out, and its emails must not show under the next one.
  void forgetRemote() {
    if (_disposed) return;
    _machines.clear();
    notifyListeners();
  }

  Future<void> _refreshLocal() async {
    _started = true;
    if (_sources.isEmpty) {
      _landed = true;
      return;
    }
    final request = ++_request;
    final results = await Future.wait(_sources.map((s) => s.read()));
    // A refresh that finished after a newer one started is thrown away: its
    // figures are the older truth, and writing them would make the rail count
    // backwards.
    if (_disposed || request != _request) return;
    for (final result in results) {
      // A failed read keeps the last good figures, as the class promises: a network hiccup or a
      // rate-limited request used to replace a live reading with "Usage unavailable".
      final previous = _readings[result.provider];
      if (result.status == UsageStatus.failed && previous?.hasFigures == true) {
        continue;
      }
      _readings[result.provider] = result;
    }
    _landed = true;
    stale = results.every((r) => r.status == UsageStatus.failed);
    notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}
