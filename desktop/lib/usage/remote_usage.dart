import 'claude_usage_report.dart';
import 'codex_usage_report.dart';
import 'usage_accounts.dart';
import 'usage_failure.dart';
import 'usage_window.dart';

/// One remote machine's `usage_read_result`, as readings the rail can draw.
///
/// Only the CLI supplies readings. Desktop maps reported windows and never
/// opens a vendor session or reads a credential.
///
/// Never throws: an entry this build cannot read is dropped rather than failing
/// the machine's whole answer, and an answer with no readable entry is empty —
/// which the caller treats as a machine with nothing to add.
List<ProviderUsage> parseUsageReadResult(Map<String, dynamic> reply) {
  final providers = reply['providers'];
  if (providers is! List) return const [];
  return [
    for (final entry in providers)
      if (entry is Map) ?_readingFrom(entry),
  ];
}

/// What one machine's `usage_read` came to, for ModelsMenuController's pacing:
/// a late answer is asked again soon, a failed one retried, an empty one kept.
enum MachineUsageOutcome { answered, late, empty, failed }

class MachineUsageRead {
  const MachineUsageRead(this.outcome, [this.usage]);
  const MachineUsageRead.failed()
    : outcome = MachineUsageOutcome.failed,
      usage = null;

  final MachineUsageOutcome outcome;

  /// Null for failed and empty.
  final MachineUsage? usage;
}

/// The daemon's own sentences for a Codex read still under way
/// (cli/src/services/usage.ts `CODEX_UNREACHABLE.late` and `.busy`, and
/// `busyLong`). `usage_read` carries no reason field, and the daemon does not
/// change for this, so its words are the signal; the test quotes them.
const _codexLate =
    'Codex has not answered yet on this machine. Its allowance shows when it does.';
const _codexBusy =
    'Codex is still running an earlier read on this machine. Try again in a minute.';
const _codexBusyLongPrefix = 'Codex has been busy for ';

/// One machine's `usage_read` reply, classified for ModelsMenuController's
/// pacing. Never throws.
MachineUsageRead machineUsageReadFrom(
  Map<String, dynamic> reply, {
  required String machineName,
  required bool isLocal,
}) {
  if (reply['error'] != null) return const MachineUsageRead.failed();
  final readings = parseUsageReadResult(reply);
  if (readings.isEmpty) {
    return const MachineUsageRead(MachineUsageOutcome.empty);
  }
  final usage = MachineUsage(
    machineName: machineName,
    isLocal: isLocal,
    readings: readings,
  );
  return MachineUsageRead(
    _codexStillReading(reply)
        ? MachineUsageOutcome.late
        : MachineUsageOutcome.answered,
    usage,
  );
}

bool _codexStillReading(Map<String, dynamic> reply) {
  final providers = reply['providers'];
  if (providers is! List) return false;
  for (final entry in providers) {
    if (entry is! Map || entry['provider'] != 'codex') continue;
    final message = entry['message'];
    if (message is! String) continue;
    if (message == _codexLate ||
        message == _codexBusy ||
        message.startsWith(_codexBusyLongPrefix)) {
      return true;
    }
  }
  return false;
}

ProviderUsage? _readingFrom(Map<Object?, Object?> entry) {
  final provider = switch (entry['provider']) {
    'claude' => UsageProvider.claude,
    'codex' => UsageProvider.codex,
    // A provider a newer CLI reports and this build has never heard of.
    _ => null,
  };
  if (provider == null) return null;
  final account = entry['account'];
  final accountKey = account is String && account.isNotEmpty ? account : null;
  final rawEmail = entry['email'];
  final email = rawEmail is String && rawEmail.trim().isNotEmpty
      ? rawEmail.trim()
      : null;
  switch (entry['outcome']) {
    case 'answered':
      final status = entry['httpStatus'];
      final statusCode = status is int ? status : null;
      final body = entry['body'];
      return switch (provider) {
        UsageProvider.claude => claudeUsageFromAnswer(
          statusCode: statusCode,
          body: body,
          account: accountKey,
          email: email,
        ),
        UsageProvider.codex => codexUsageFromAnswer(
          statusCode: statusCode,
          body: body,
          account: accountKey,
          email: email,
        ),
      };
    case 'signedOut':
      // The machine's own sentence when it has one — it is the side that knows
      // whether the session expired or was never there.
      final message = entry['message'];
      return message is String && message.isNotEmpty
          ? ProviderUsage(
              provider: provider,
              status: UsageStatus.signedOut,
              message: message,
            )
          : signedOut(provider);
    default:
      // `unreachable`, or an outcome a newer CLI invented: the vendor was not
      // heard from, which reads exactly like this computer failing to reach it.
      return usageFailureFor(provider, null);
  }
}
