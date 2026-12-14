import 'package:flutter/foundation.dart';

import 'remote_usage.dart';
import 'usage_accounts.dart';
import 'usage_window.dart';

/// What each agent account has spent, for the status rail and the Models menu.
///
/// Each machine's CLI owns its rate-limit report, this computer's daemon included, and each
/// machine is read on its own: [applyMachine] merges one machine's answer by machine id and leaves
/// the others' rows alone. `ModelsMenuController` decides when a machine is asked; this controller
/// has no clock of its own and reads nothing.
///
/// **The last good reading stays on screen through a failed read** — a strip that blanked
/// whenever a network hiccup landed would be worse than one whose figure ages out.
class UsageController extends ChangeNotifier {
  /// Each machine's last report, by machine id.
  final Map<String, MachineUsage> _machines = {};

  bool _disposed = false;

  /// This computer's readings, from its own daemon.
  List<ProviderUsage> get readings => [
    for (final machine in _machines.values.where((machine) => machine.isLocal))
      ...machine.readings,
  ];

  /// One figure per ACCOUNT, this computer's first — see [groupUsageAccounts].
  ///
  /// [readings] stays this computer's alone; this is the grouped view.
  List<UsageAccount> get accounts => groupUsageAccounts(
    readings,
    _machines.values.where((machine) => !machine.isLocal).toList(),
  );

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

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}
