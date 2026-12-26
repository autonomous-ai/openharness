import 'package:flutter/material.dart';

import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/usage/usage_accounts.dart';
import 'package:harness_mobile/usage/usage_summary.dart';

import 'phone_navigation.dart';
import 'settings_row.dart';
import 'usage_page.dart';

/// The Settings ▸ Usage row, built here rather than in `settings_page.dart` so
/// the page that owns the feature owns its entry point too.
///
/// What comes back is a [SettingsRow] — the same shape as every other row in a
/// [SettingsGroup] — with a [ValueListenableBuilder] around it, so the figure
/// refreshes when someone comes back from the page without Settings having to
/// know that it can. Settings decides WHERE the row goes; this decides what it
/// says.
///
/// The value is what the account closest to running out has used of its
/// week, or "Limited · resets in …" while a spent limit stops it (#6267),
/// worded as the Usage page heads its card — the one worth a
/// glance from a list of rows, since that account is the one that will stop
/// the work. Nothing when nothing has been read yet, never a zero — `0% used`
/// is a measurement, and this has none.
///
/// [now] is the clock the row words the accounts by, the system's unless a test
/// sets it.
Widget buildUsageSettingsRow(
  BuildContext context,
  AppNotifier notifier, {
  DateTime Function()? now,
}) => ValueListenableBuilder<List<UsageAccount>?>(
  valueListenable: lastUsageRead,
  builder: (context, accounts, _) => SettingsRow(
    title: 'Usage',
    // Nothing until something has been read: a dash was a dead word on the row.
    // Worded as it is drawn: a Limited said when the page read it ends with its
    // reset (#6267).
    value: usageSummaryLabel(accounts ?? const [], (now ?? DateTime.now)()),
    onTap: () =>
        Navigator.of(context)
            .push(phoneRoute((_) => UsagePage(notifier: notifier))),
  ),
);
