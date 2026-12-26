import 'dart:math' as math;

import 'package:xterm/xterm.dart';

/// The model OpenCode's composer footer says it runs, as people know it, and its effort: `Big Pickle` from
/// `Build · Big Pickle OpenCode`, or null when no footer is on screen.
///
/// The machine names an OpenCode agent's model only once it has a session, which OpenCode makes at the first message;
/// until then the footer is the one place that says it (MSI, 2026-11-17: the chip read just "OpenCode"). The footer
/// is `<mode> · <model> <provider>`, an effort after another `·` on builds that have one, the project's path in a
/// padded column on a wide pane — the daemon's `parseOpencodeFooter` (cli/src/engines/opencode/runtimeProfile.ts).
/// OpenCode's own providers' names come off the end; any other provider stays, as it may be part of the name.
///
/// The variant after it (`· high`) is OpenCode's effort; none is its Default, and comes back null.
///
/// Each row is read to [cols], the computer's own width where the screen here is wider: a row that runs to that edge is
/// cut there, and what it held from its last `·` or padded column on is no name or effort (#6210: a 28-column pane named
/// `Big Pickle Open`).
({String name, String? effort})? opencodeFooter(
  Terminal terminal, {
  int? cols,
}) {
  final edge = math.max(
    1,
    math.min(cols ?? terminal.viewWidth, terminal.viewWidth),
  );
  final lines = terminal.buffer.lines;
  final bottom = lines.length;
  final top = bottom - terminal.viewHeight < 0
      ? 0
      : bottom - terminal.viewHeight;
  for (var index = bottom - 1; index >= top; index--) {
    final text = _toEdge(lines[index], edge).replaceAll('┃', '').trim();
    if (!text.contains('·') || !RegExp(r'^(Build|Plan)\b').hasMatch(text)) {
      continue;
    }
    final parts = [
      for (final part in text.split('·'))
        if (part.trim().isNotEmpty) part.trim(),
    ];
    if (parts.length < 2) return null;
    final target = parts[1]
        .split(RegExp(r'\s{3,}'))
        .first
        .replaceFirst(RegExp(r'\s+OpenCode(\s+Zen)?$'), '')
        .trim();
    if (target.isEmpty) return null;
    // Only a single bare word is a level, as the daemon reads it: anything longer is part of a name.
    final level = parts.length > 2 ? parts[2].toLowerCase() : null;
    final effort = level != null && RegExp(r'^[a-z][a-z-]*$').hasMatch(level)
        ? level
        : null;
    return (name: target, effort: effort);
  }
  return null;
}

/// [line] to the column [edge], less the part a cut there leaves unfinished.
String _toEdge(BufferLine line, int edge) {
  final text = line.getText(0, edge);
  final last = line.getCodePoint(edge - 1);
  final cut =
      (last != 0 && last != 0x20) || (edge > 1 && line.getWidth(edge - 2) == 2);
  if (!cut) return text;
  final finished = RegExp(r'·|\s{3,}').allMatches(text).lastOrNull?.end;
  return finished == null ? '' : text.substring(0, finished);
}
