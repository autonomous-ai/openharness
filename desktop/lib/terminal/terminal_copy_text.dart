import 'dart:math' as math;

import 'package:xterm/xterm.dart';

/// The text a copy of [range] gives.
///
/// An agent draws its answer inside a left margin, and a person pasting it
/// wants the answer, not the margin ([dropMargin]): the indent every chosen
/// row shares is left out, and indents relative to each other stay. The first
/// row counts from the column where the choice starts, so a drag begun inside
/// the margin or mid-row measures the same as the rows below it. Rows with
/// nothing but spaces say nothing about the margin. A plain terminal copies
/// exactly as shown.
String terminalCopyText(
  Buffer buffer,
  BufferRange range, {
  required bool dropMargin,
}) {
  final text = buffer.getText(range);
  if (!dropMargin) return text;

  // getText already joins the rows the emulator soft-wrapped, so each line
  // here is one row as the program wrote it.
  final rows = text.split('\n');
  final startColumn = range.normalized.begin.x;
  final leads = List<int>.filled(rows.length, 0);
  int? margin;
  for (var i = 0; i < rows.length; i++) {
    final row = rows[i];
    var lead = 0;
    while (lead < row.length && row.codeUnitAt(lead) == 0x20) {
      lead++;
    }
    leads[i] = lead;
    if (lead == row.length) continue;
    final indent = i == 0 ? startColumn + lead : lead;
    if (margin == null || indent < margin) margin = indent;
  }
  if (margin == null || margin == 0) return text;

  final out = StringBuffer();
  for (var i = 0; i < rows.length; i++) {
    if (i > 0) out.write('\n');
    final drop = i == 0
        ? math.min(leads[0], math.max(0, margin - startColumn))
        : math.min(margin, leads[i]);
    out.write(rows[i].substring(drop));
  }
  return out.toString();
}
