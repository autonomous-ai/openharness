import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

// Reads the macOS sources, as test/macos_device_app_channel_test.dart does: pull request CI builds no macOS app.
// Substrings only: a Windows checkout has CRLF line ends.
void main() {
  final project = File('macos/Runner.xcodeproj/project.pbxproj')
      .readAsStringSync();
  final window = File('macos/Runner/MainFlutterWindow.swift')
      .readAsStringSync();
  int count(String text, String part) => part.allMatches(text).length;

  test('the session lock is compiled into the macOS app and registered', () {
    expect(
      count(project, 'SessionLock.swift'),
      count(project, 'MoveToApplications.swift'),
    );
    expect(window, contains('SessionLock.install(messenger:'));
    final source = File('macos/Runner/SessionLock.swift').readAsStringSync();
    for (final part in [
      '"harness/session_lock"',
      '"state"',
      '"locked"',
      '"unlocked"',
      'DistributedNotificationCenter.default()',
      '"com.apple.screenIsLocked"',
      '"com.apple.screenIsUnlocked"',
      'CGSessionCopyCurrentDictionary()',
      '"CGSSessionScreenIsLocked"',
    ]) {
      expect(source, contains(part), reason: part);
    }
  });

  test('the lock is heard while another app is in front', () {
    // AppKit holds a distributed notification for an app that is not active
    // until it is, the default for an observer: at a lock Harness is mostly
    // hidden or behind another app, and Dart would hear the lock at the next
    // activation, after the unlock.
    final source = File('macos/Runner/SessionLock.swift').readAsStringSync();
    expect(source, contains('suspensionBehavior: .deliverImmediately'));
    expect(source, isNot(contains('addObserver(forName:')));
    expect(source, contains('removeObserver('));
  });
}
