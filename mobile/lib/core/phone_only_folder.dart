import 'dart:io';

import 'package:flutter/services.dart';

import '../logging/app_log.dart';
import 'harness_file_store.dart';

/// The app's own folder, `<home>/.harness`: every file the app keeps for itself is in it.
///
/// It stays on the phone it is on (#6160): it is left out of the phone's backups, and on Android
/// of a transfer to another phone too. A new phone signs in and is linked as any new device.
String get phoneOnlyFolder =>
    File(HarnessFileStore.defaultDirectoryPath()).parent.path;

/// `harness/phone_only` (iPhone: `ios/Runner/AppDelegate.swift`). Android has no call: its
/// manifest does it (`android:allowBackup`, and `res/xml/data_extraction_rules.xml`).
const phoneOnlyChannel = MethodChannel('harness/phone_only');

/// Marks the folder, then [installLogs], then says in them why the mark was refused, if it was: iOS's
/// error, or `other_folder` when the folder iOS marked is not the one the app writes in.
///
/// The order is the point: on iPhone the folder is marked at each start before anything is
/// written there, since a file written anew does not keep a mark of its own, and the folder's
/// covers what is in it. A refusal never stops the app; it is said once, with no path.
Future<void> keepFolderThenInstallLogs({
  required void Function() installLogs,
  bool? iPhone,
  String? folder,
  MethodChannel channel = phoneOnlyChannel,
}) async {
  String? refused;
  if (iPhone ?? Platform.isIOS) {
    try {
      final marked = await channel.invokeMethod<String>('keep');
      if (!_same(marked, folder ?? phoneOnlyFolder)) refused = 'other_folder';
    } on PlatformException catch (error) {
      refused = error.code;
    } on MissingPluginException {
      refused = 'no_channel';
    }
  }
  installLogs();
  if (refused != null) {
    appLog.warn('app', 'the app folder is not left out of backups · $refused');
  }
}

/// Whether [marked] is [folder], both as the disk names them: iOS answers `/var/…` where Dart's own
/// paths may start `/private/var/…`, one place by two names. The folder is there by now: iOS made it.
bool _same(String? marked, String folder) {
  if (marked == null) return false;
  try {
    return Directory(marked).resolveSymbolicLinksSync() ==
        Directory(folder).resolveSymbolicLinksSync();
  } on FileSystemException {
    return false;
  }
}
