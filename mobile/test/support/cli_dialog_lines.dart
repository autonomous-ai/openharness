import 'dart:io';

/// The CLI's one table of dialog lines (cli/src/lib/dialogLines.ts), read as
/// text: the daemon sends these lines, so the phone's tests use the same words
/// rather than a copy that could drift. A line holding an apostrophe is
/// double-quoted there.
Map<String, String> cliDialogLines() {
  final table = File('../cli/src/lib/dialogLines.ts').readAsStringSync();
  final body = RegExp(r'export const DIALOG_LINES[^{]*\{([^}]*)\}')
      .firstMatch(table)!
      .group(1)!;
  return {
    for (final m in RegExp(
      r'''(\w+): (?:'([^']*)'|"([^"]*)")''',
    ).allMatches(body))
      m.group(1)!: m.group(2) ?? m.group(3)!,
  };
}
