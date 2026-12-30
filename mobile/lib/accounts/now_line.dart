import 'package:flutter/material.dart';

import 'account_lines.dart';

/// What a Now costs ([nowLine]), under its button. Where it doesn't fit one line it breaks between its sentences first, so
/// that no word is left alone on the last.
class NowLine extends StatelessWidget {
  const NowLine({
    super.key,
    this.agents = 1,
    required this.alignment,
    required this.style,
  });

  /// How many agents the Now moves.
  final int agents;
  final WrapAlignment alignment;
  final TextStyle style;

  @override
  Widget build(BuildContext context) => MergeSemantics(
    child: Wrap(
      alignment: alignment,
      // A space's width, near enough.
      spacing: MediaQuery.textScalerOf(context).scale(style.fontSize! / 2),
      children: [
        for (final sentence in nowLine(agents).split(RegExp(r'(?<=\.) ')))
          Text(
            sentence,
            textAlign: alignment == WrapAlignment.end
                ? TextAlign.end
                : TextAlign.center,
            style: style,
          ),
      ],
    ),
  );
}
