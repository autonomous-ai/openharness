import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:package_info_plus/package_info_plus.dart';

import 'runtime_platform.dart';
import 'web_release.dart';

/// The version of the build currently running.
///
/// `flutter build linux` has no equivalent of Xcode's Info.plist stamping —
/// there is nowhere inside a Linux build for the release version to live, so
/// [PackageInfo.fromPlatform] would just return `pubspec.yaml`'s placeholder
/// (`1.0.0+1`, deliberately never bumped — see RELEASE.md). The Linux release
/// script (`scripts/package-desktop-linux.sh`) instead writes a plain
/// `version.txt` next to the built executable; this reads that back when it
/// exists and falls through to [PackageInfo] everywhere else — macOS,
/// Windows, or a Linux dev build with no packaged `version.txt`.
///
/// A browser reads its host's `release.json` instead, the version a deploy is
/// checked against; `flutter run` serves none and falls through as well.
Future<String> runningAppVersion({
  String? executablePath,
  Future<String> Function()? packageInfoVersion,
}) async {
  if (kIsWeb) {
    final released = await webReleaseVersion();
    if (released != null) return released;
  }
  if (RuntimePlatform.isLinux) {
    final stamped = stampedLinuxVersion(
      executablePath ?? RuntimePlatform.resolvedExecutable,
    );
    if (stamped != null) return stamped;
  }
  return packageInfoVersion != null
      ? packageInfoVersion()
      : (await PackageInfo.fromPlatform()).version;
}

/// The release version packaged beside the Linux [executable], such as
/// `1.5.3`; null in a development build, which has no `version.txt`.
String? stampedLinuxVersion(String executable) {
  try {
    // Read synchronously. It is a dozen bytes sitting next to the executable,
    // and an async read of it never completes inside flutter_test's
    // fake-async zone: every widget test on a Linux host would sit forever on
    // this line and paint the em dash the FutureBuilder falls back to, while
    // the same widget showed a version on macOS (which never reads it).
    final raw = File('${File(executable).parent.path}/version.txt')
        .readAsStringSync()
        .trim();
    return raw.isEmpty ? null : raw;
  } catch (_) {
    return null;
  }
}
