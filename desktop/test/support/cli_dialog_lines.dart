import 'dart:io';

/// The daemon's dialog lines, read from the one table the CLI writes them in
/// (cli/src/lib/dialogLines.ts), so a test sends each kind with the line its
/// daemon sends (#5694). A line holding an apostrophe is double-quoted there.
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
