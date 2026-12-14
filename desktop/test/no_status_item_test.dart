import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

/// The Desktop puts no icon of its own in the menu bar or the tray, on any
/// system: the Harness Device app's is the one (#5341).
void main() {
  test('no platform installs a status item or a tray icon', () {
    final found = <String>[];
    for (final (folder, marks) in [
      ('macos/Runner', RegExp(r'NSStatusBar|NSStatusItem')),
      ('windows/runner', RegExp(r'Shell_NotifyIcon|NOTIFYICONDATA')),
      ('linux', RegExp(r'app_indicator|AppIndicator|GtkStatusIcon')),
      ('lib', RegExp(r'harness/status_menu|statusMenuEntries')),
    ]) {
      for (final file in Directory(folder).listSync(recursive: true)) {
        if (file is! File || file.path.contains('/ephemeral/')) continue;
        // Images and other binaries read as text too: a mark is plain ASCII.
        final text = utf8.decode(file.readAsBytesSync(), allowMalformed: true);
        if (marks.hasMatch(text)) found.add(file.path);
      }
    }
    expect(found, isEmpty);
  });

  // The way into the inbox (the menu bar's View all, before #5341): View →
  // Notifications…, with no shortcut and no bell, as the in-window menu on
  // Windows and Linux has it (Windows' ☰ has no Window menu). The native
  // titlebar checks cannot build today, so this reads the Mac's row from the
  // source that adds it.
  test('the Mac\'s View menu offers Notifications…, with no shortcut', () {
    final titlebar = File('macos/Runner/SwarmTitlebar.swift')
        .readAsStringSync();
    expect('"Notifications…"'.allMatches(titlebar), hasLength(1));
    expect(
      RegExp(
        r'main\.item\(withTitle: "View"\)\?\.submenu[^\n]*\n'
        r'(?:[^\n]*\n){0,6}?[^\n]*add\(view, "Notifications…", "", "notificationInbox"\)',
      ).hasMatch(titlebar),
      isTrue,
    );
  });
}
