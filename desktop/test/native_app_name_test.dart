/// The native runners name the app Tim where a person reads it, while the
/// files they build keep the Harness name until the install moves (#5407).
/// Read as source, as windows_boot_test.dart reads Runner.rc: no runner is
/// built here.
library;

import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

String _read(String path) => File(path).readAsStringSync();

void main() {
  test('macOS shows Tim in the Dock, Finder, the menu bar and About', () {
    final strings = _read('macos/Runner/en.lproj/InfoPlist.strings');
    expect(strings, contains('"CFBundleDisplayName" = "Tim";'));
    expect(strings, contains('"CFBundleName" = "Tim";'));
  });

  test('the macOS bundle is still Harness.app', () {
    // The whole line, whatever its ending: a Windows checkout reads CRLF.
    expect(
      _read('macos/Runner/Configs/AppInfo.xcconfig'),
      matches(RegExp(r'^PRODUCT_NAME = Harness\r?$', multiLine: true)),
    );
  });

  test('every window title is Tim', () {
    expect(
      _read('macos/Runner/SwarmTitlebar.swift'),
      contains('window.title = "Tim"'),
    );
    expect(
      _read('windows/runner/main.cpp'),
      contains('window.Create(L"Tim", origin, size)'),
    );
    expect(
      _read('linux/runner/my_application.cc'),
      contains('gtk_window_set_title(window, "Tim");'),
    );
  });

  test('Move to Applications names Tim in its dialogs', () {
    final move = _read('macos/Runner/MoveToApplications.swift');
    for (final title in [
      'alert.messageText = "Move Tim to Applications?"',
      'alert.messageText = "Replace the Tim in Applications?"',
      'failed.messageText = "Tim could not be moved to Applications"',
    ]) {
      expect(move, contains(title));
    }
    expect(move, isNot(contains('messageText = "Move Harness')));
  });
}
