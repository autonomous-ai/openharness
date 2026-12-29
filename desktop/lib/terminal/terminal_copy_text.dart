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
  // here is one row as the program wrote it. The rows are read in place, not
  // split: a copy is on the hot path, and most copies hold a row that starts
  // in column 0, which ends the search with nothing to drop.
  //
  // A choice that starts on a row the terminal wrapped starts past its
  // line's first row: a drag begun mid-row, wherever on that row it began.
  final begin = range.normalized.begin;
  final wrapped =
      begin.y >= 0 &&
      begin.y < buffer.lines.length &&
      buffer.lines[begin.y].isWrapped;
  final startColumn = begin.x + (wrapped ? buffer.viewWidth : 0);
  int? margin;
  for (var start = 0; start <= text.length;) {
    final end = _rowEnd(text, start);
    final lead = _lead(text, start, end);
    if (start + lead < end) {
      final indent = start == 0 ? startColumn + lead : lead;
      if (margin == null || indent < margin) margin = indent;
      if (margin == 0) return text;
    }
    start = end + 1;
  }
  if (margin == null) return text;

  final out = StringBuffer();
  for (var start = 0; start <= text.length;) {
    final end = _rowEnd(text, start);
    if (start > 0) out.write('\n');
    final lead = _lead(text, start, end);
    final drop = start == 0
        ? math.min(lead, math.max(0, margin - startColumn))
        : math.min(margin, lead);
    out.write(text.substring(start + drop, end));
    start = end + 1;
  }
  return out.toString();
}

/// Where the row starting at [start] ends: its newline, or the text's end.
int _rowEnd(String text, int start) {
  final end = text.indexOf('\n', start);
  return end < 0 ? text.length : end;
}

/// The spaces the row from [start] to [end] begins with.
int _lead(String text, int start, int end) {
  var i = start;
  while (i < end && text.codeUnitAt(i) == 0x20) {
    i++;
  }
  return i - start;
}
