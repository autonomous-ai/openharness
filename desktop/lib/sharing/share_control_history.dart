import 'package:flutter/material.dart';

import '../agent_messages/shared_tab_placement.dart' show shortSharedText;
import '../shared/theme/app_theme.dart' as grid;
import '../widgets/desktop_chrome.dart';

/// One span a guest held control, as Share's list answers it
/// (cli/src/sharing/controlHistory.ts `ControlSpan`): `at` and `until` in
/// epoch milliseconds, `until` null while the guest still holds control.
String shareSpanLabel(Map<String, dynamic> span, DateTime now) {
  DateTime? time(Object? ms) =>
      ms is num ? DateTime.fromMillisecondsSinceEpoch(ms.toInt()) : null;
  String clock(DateTime t) =>
      '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';
  final at = time(span['at']) ?? now;
  final until = time(span['until']);
  final today =
      at.year == now.year && at.month == now.month && at.day == now.day;
  // A guest's device name may run to 64 characters; it sits in a sentence.
  final by = span['by'] is String ? shortSharedText(span['by'] as String) : '';
  final end = switch (span['end']) {
    'taken' when by.isNotEmpty => ' · Taken by $by',
    'taken' => ' · Taken',
    'released' => ' · Released',
    'disconnected' => ' · Disconnected',
    'removed' => ' · Removed',
    'expired' => ' · Expired',
    'owner offline' => ' · Owner offline',
    _ => '',
  };
  return '${today ? '' : '${at.month}/${at.day} '}Took control '
      '${clock(at)} – ${until == null ? 'now' : clock(until)}$end';
}

/// A guest's control history, newest first. An empty list shows nothing.
class ShareControlHistoryList extends StatelessWidget {
  const ShareControlHistoryList({
    super.key,
    required this.spans,
    required this.now,
  });

  final List<Map<String, dynamic>> spans;
  final DateTime now;

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    if (spans.isEmpty) return const SizedBox.shrink();
    // Tabular figures keep the times of one list in a column.
    final style = DesktopChrome.metadata().copyWith(
      fontFeatures: const [FontFeature.tabularFigures()],
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final span in spans)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 2),
            child: Text(shareSpanLabel(span, now), style: style),
          ),
      ],
    );
  }
}
