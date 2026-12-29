import 'package:flutter/material.dart';

import '../shared/theme/app_theme.dart' as grid;
import '../state/sent_messages.dart' show SentLine;
import '../theme/app_theme.dart';

/// What became of a message sent from the box right under it (#6057). Never cut: what to do comes last.
class SentMessageLine extends StatelessWidget {
  const SentMessageLine(this.line, {super.key});

  final SentLine line;

  @override
  Widget build(BuildContext context) {
    grid.AppTheme.watch(context);
    return Semantics(
      container: true,
      liveRegion: true,
      child: Padding(
        // The message box's own side inset.
        padding: const EdgeInsets.fromLTRB(12, 6, 12, 0),
        child: Text(
          line.text,
          style: grid.AppType.caption(
            color: line.error ? AppColors.danger : AppColors.textSoft,
          ),
        ),
      ),
    );
  }
}
