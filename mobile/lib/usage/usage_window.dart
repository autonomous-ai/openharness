/// What an agent account has spent of its rate limits, and when that resets.
///
/// The vendors answer in different shapes — Claude names its windows, Codex
/// numbers them — so both are mapped onto this one model before anything draws
/// them. A rail that had to know which provider it was printing would grow a
/// branch per provider in every widget.
library;

/// What both vendors call their seven-day window.
///
/// Claude names it outright; Codex's label is derived from
/// `limit_window_seconds` and lands on the same word at seven days. Written
/// down once so the two sources cannot spell it differently.
const String kWeeklyWindowLabel = 'Weekly';

/// Which account a reading belongs to.
///
/// Only the two whose usage endpoints are known. The other engines (copilot,
/// grok, hermes, opencode, pi) publish nothing comparable, so
/// they are absent rather than listed as perpetually unavailable — a row that
/// can only ever say "unsupported" is a row that costs a glance and returns
/// nothing.
enum UsageProvider {
  claude('Claude'),
  codex('Codex');

  const UsageProvider(this.label);

  /// How the provider is named on screen.
  final String label;

  /// The engine id this account's agents run under, which is also how
  /// `EngineMark` finds the logo the machine rail already draws beside every
  /// agent. The enum's own name is that id — spelled the same on purpose, so
  /// there is no second mapping to keep in step.
  String get engineId => name;
}

/// Why a provider's figures are, or are not, on screen.
///
/// [signedOut] is deliberately kept apart from [failed]: signing in fixes the
/// first and retrying fixes the second, and offering a Retry for a missing
/// session fails identically forever.
enum UsageStatus { loading, ok, signedOut, failed }

/// One rate-limit window: how much of it is spent, and when it starts over.
class UsageWindow {
  const UsageWindow({
    required this.label,
    required this.usedPercent,
    this.resetsAt,
    this.oneModel = false,
  });

  /// What the window is called on screen — `Session`, `Weekly`, `Fable`.
  final String label;

  /// How much of the window is spent, 0–100.
  final double usedPercent;

  /// When it starts over, or null when the vendor did not say.
  ///
  /// **Null is not zero here.** A window with no reset time prints no
  /// countdown; printing "resets in 0m" for an answer we never got would be a
  /// measurement invented out of a silence.
  final DateTime? resetsAt;

  /// Whether it limits one model alone (Claude's Fable week) rather than the whole account. Set where the lab's answer
  /// or a computer's reading of it is read, as only there is it known: a label could say either. A spent one stops that
  /// model, never the account, so it never makes the account Limited ([spentUntil]).
  final bool oneModel;

  /// The countdown as the rail prints it — `4h 34m`, `5d 11h`, `43m` — or null
  /// when there is no reset time or it has already passed.
  ///
  /// Minute granularity on purpose: the Usage page redraws once a minute while
  /// it is open, so a seconds figure would be wrong for most of its life.
  String? resetsInLabel({DateTime? now}) =>
      countdownLabel(resetsAt, now ?? DateTime.now());

  /// `20% used`, as the desktop words it.
  String get usedLabel => '${percentUsed(usedPercent)} used';
}

/// The time to [at] as [UsageWindow.resetsInLabel] prints it.
String? countdownLabel(DateTime? at, DateTime now) {
  if (at == null) return null;
  final left = at.difference(now);
  if (left.isNegative || left.inMinutes < 1) return null;
  if (left.inHours < 1) return '${left.inMinutes}m';
  if (left.inDays < 1) {
    return '${left.inHours}h ${left.inMinutes % 60}m';
  }
  return '${left.inDays}d ${left.inHours % 24}h';
}

/// What is used of a limit. Neither 0% nor 100% for what is only close to it.
String percentUsed(double used) {
  if (used > 0 && used < 1) return '<1%';
  return '${used > 99 && used < 100 ? 99 : used.clamp(0, 100).round()}%';
}

/// What is used of an account's one figure ([ProviderUsage.figure], [AccountUsage.shown]): `8% used` for its week; any
/// other window is `Session 9% used`, whatever the lab calls it (Codex's is labelled from its length, `5h`), so one
/// reading reads the same on every screen (#6267). The lists that name each window keep the lab's name.
String figureUsed(UsageWindow window) => [
  if (window.label != kWeeklyWindowLabel) 'Session',
  '${percentUsed(window.usedPercent)} used',
].join(' ');

/// How long a figure that names no reset stands: after that its window may have started over.
const kUsageMaxAge = Duration(hours: 1);

/// [line], with when it starts over while that is ahead.
String withReset(String line, DateTime? resetsAt, DateTime now) {
  final left = countdownLabel(resetsAt, now);
  return left == null ? line : '$line · resets in $left';
}

/// Until when [windows] stop their account as of [now] (#6267): its 5-hour window or its week is spent and starts over
/// after [now]. With both spent, the later reset, as the account runs again only once both have. Null while it runs. One
/// model's own window ([UsageWindow.oneModel]) never counts. The lab's answer ([ProviderUsage.limitedUntil]) and the
/// computers' readings of an account (`AccountUsage.limitedUntil`) both go by it.
DateTime? spentUntil(Iterable<UsageWindow> windows, DateTime now) {
  DateTime? until;
  for (final window in windows) {
    final resets = window.resetsAt;
    if (window.oneModel ||
        window.usedPercent < 100 ||
        resets == null ||
        !resets.isAfter(now)) {
      continue;
    }
    if (until == null || resets.isAfter(until)) until = resets;
  }
  return until;
}

/// One account's reading: every window it reports, or why there is none.
class ProviderUsage {
  const ProviderUsage({
    required this.provider,
    required this.status,
    this.windows = const [],
    this.message,
    this.fetchedAt,
    this.account,
  });

  /// The state a provider is in before it has ever answered.
  const ProviderUsage.loading(this.provider)
    : status = UsageStatus.loading,
      windows = const [],
      message = null,
      fetchedAt = null,
      account = null;

  final UsageProvider provider;
  final UsageStatus status;

  /// Every window this account reports, in the order it should be read:
  /// shortest window first, because that is the one about to bite.
  final List<UsageWindow> windows;

  /// Why there are no figures. Set for [UsageStatus.signedOut] and
  /// [UsageStatus.failed], null otherwise.
  final String? message;

  /// When these figures were read. Null until the first answer lands.
  final DateTime? fetchedAt;

  /// Which account these figures belong to — a key the machine that read them derives from the
  /// id, never the id itself — or null when that machine could not say.
  ///
  /// It is what lets the strip show one figure per ACCOUNT rather than one per
  /// machine: a remote machine signed in to this same subscription is this
  /// figure again, and one signed in to another is a figure of its own. **Null
  /// never matches anything**, itself included — two readings nobody can name
  /// are not provably one account, and merging them could hide a subscription.
  final String? account;

  bool get hasFigures => status == UsageStatus.ok && windows.isNotEmpty;

  /// The account's one figure (#6267): its week, on the Usage page, its Settings row and the model sheet alike, as on
  /// the desktop; else the one window there is. Null with none. The detail behind the figure still shows every window.
  UsageWindow? get figure =>
      windows.where((each) => each.label == kWeeklyWindowLabel).firstOrNull ??
      windows.firstOrNull;

  /// [figure] while it still says what is used [now]: none once its window has started over (#6267).
  UsageWindow? figureAt(DateTime now) {
    final figure = this.figure, resetsAt = figure?.resetsAt;
    return resetsAt != null && !resetsAt.isAfter(now) ? null : figure;
  }

  /// Until when the account is stopped as of [now] ([spentUntil]). Null while it runs.
  DateTime? limitedUntil(DateTime now) => spentUntil(windows, now);

  /// The words of [figure] as of [now]: `Limited · resets in 21m` while the account is stopped ([limitedUntil]), else
  /// what is used of it ([figureUsed]). Null with no figure. Every screen that prints the lab's answer says it with this,
  /// so none can say `8% used` of an account that cannot run.
  String? figureLine(DateTime now) {
    final figure = this.figure;
    if (figure == null) return null;
    final until = limitedUntil(now);
    return until == null
        ? figureUsed(figure)
        : withReset('Limited', until, now);
  }
}

/// Reads a vendor's reset timestamp, which arrives as an ISO string, epoch
/// seconds, or epoch milliseconds depending on the vendor and the field.
///
/// 1e10 is the discriminator: it sits above any plausible seconds epoch (year
/// 2286) and below any plausible milliseconds one (year 2001), so the unit can
/// be told from the magnitude without the vendor having to label it.
///
/// ⚠️ A count past what a [DateTime] can hold (±8.64e15 ms — a vendor that
/// switched to nanoseconds, say) is no reset time, not a throw:
/// `fromMillisecondsSinceEpoch` raises a RangeError there, and this runs inside
/// `parseUsageReadResult`, whose caller drops the machine's whole answer — every
/// provider on it — when anything escapes.
DateTime? parseResetTimestamp(Object? value) {
  if (value is num) {
    if (!value.isFinite) return null;
    final ms = value > 10000000000 ? value : value * 1000;
    if (ms.abs() > _maxEpochMilliseconds) return null;
    return DateTime.fromMillisecondsSinceEpoch(ms.round());
  }
  if (value is! String || value.trim().isEmpty) return null;
  final numeric = num.tryParse(value.trim());
  if (numeric != null) return parseResetTimestamp(numeric);
  return DateTime.tryParse(value);
}

/// The furthest a [DateTime] reaches either side of the epoch.
const int _maxEpochMilliseconds = 8640000000000000;

/// Reads a vendor's utilization figure, clamped to the 0–100 the UI draws.
///
/// The vendors disagree on the field name, so the caller passes each candidate
/// in turn; the first that is actually a number wins.
double? parseUsedPercent(List<Object?> candidates) {
  for (final candidate in candidates) {
    final value = candidate is num
        ? candidate.toDouble()
        : double.tryParse('$candidate');
    if (value != null && value.isFinite) return value.clamp(0, 100).toDouble();
  }
  return null;
}
