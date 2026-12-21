import 'usage_window.dart';

/// How close a rate-limit window is to being spent.
///
/// Two thresholds, one step each: [warn] turns a figure amber and [critical]
/// turns it red. A third shade between them would be one nobody could name.
enum UsagePressure {
  calm,

  /// Muted amber. The window is worth noticing on the way past.
  warn,

  /// Red. The window is nearly spent.
  critical,
}

/// Where a window starts reading amber: this much used, or more.
///
/// The desktop's own numbers (`workspace_subscription_usage.dart`), so one
/// subscription is the same colour on the laptop and the phone. The figure
/// beside it is already exact, so this number is not carrying the quantity — it
/// is carrying the moment the quantity starts to matter.
const int kUsageLowUsed = 80;

/// Where a window starts reading red: this much used, or more.
const int kUsageCriticalUsed = 95;

/// Judged on the whole percent, as the desktop judges it: a window printed as
/// `80%` is amber whatever its fraction was.
UsagePressure usagePressureOf(double usedPercent) {
  if (!usedPercent.isFinite) return UsagePressure.calm;
  final whole = usedPercent.round();
  if (whole >= kUsageCriticalUsed) return UsagePressure.critical;
  if (whole >= kUsageLowUsed) return UsagePressure.warn;
  return UsagePressure.calm;
}

extension UsageWindowPressure on UsageWindow {
  UsagePressure get pressure => usagePressureOf(usedPercent);

  /// `20% used`, as the desktop words it.
  String get usedLabel => '${percentUsed(usedPercent)} used';
}
