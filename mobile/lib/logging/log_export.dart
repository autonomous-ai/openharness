import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';

import 'app_log.dart';
import 'install.dart' show kAppLogBase;
import 'log_export_filter.dart';
import 'log_file.dart';
import 'zip_writer.dart';

/// Makes the zip Settings ▸ About ▸ Export logs shares (#6301), and takes it away again.
class PhoneLogExport {
  const PhoneLogExport({
    this.logs,
    this.temporary = getTemporaryDirectory,
    this.clock = DateTime.now,
    this.share = platformShare,
    this.mostBytes = 10 << 20,
  });

  /// Where the day files are. Null: [DailyLogFile.defaultDirectory].
  final Directory? logs;
  final Future<Directory> Function() temporary;
  final DateTime Function() clock;
  final Future<void> Function(ShareParams params) share;

  /// The most log text read, the newest first: a bad week must not fill the phone's memory.
  final int mostBytes;

  /// The zip of the last seven days, today with them, as [LogExportFilter] lets them leave the phone. Null when they
  /// hold no text; throws when it can't be made. [clear] takes it away.
  Future<File?> write() async {
    await clear();
    flushAppLog();
    final app = await PackageInfo.fromPlatform();
    final zip = await compute(_write, (
      logs: (logs ?? DailyLogFile.defaultDirectory).path,
      folder: '${(await temporary()).path}/$_folder',
      now: clock(),
      mostBytes: mostBytes,
      app:
          '${app.version} (${app.buildNumber}), '
          '${defaultTargetPlatform == TargetPlatform.iOS ? 'iOS' : 'Android'}',
    ));
    return zip == null ? null : File(zip);
  }

  /// Deletes the zip and any left before it; with [pluginCopy] the share plugin's own copy too, which on Android the
  /// app that took it may still be reading right after a share. Never throws.
  Future<void> clear({bool pluginCopy = false}) async {
    while (_clearing != null) {
      await _clearing;
    }
    final clearing = _clearing = _clear(pluginCopy);
    try {
      await clearing;
    } finally {
      _clearing = null;
    }
  }

  /// The clear under way: the start's may still run when an export begins, and would take its zip with the leftover.
  static Future<void>? _clearing;

  Future<void> _clear(bool pluginCopy) async {
    for (final name in [_folder, if (pluginCopy) 'share_plus']) {
      try {
        // Recursive, it takes a link itself and never what the link points at.
        await Directory('${(await temporary()).path}/$name')
            .delete(recursive: true);
      } on PathNotFoundException {
        // Nothing was left.
      } catch (error) {
        // The type alone: a file system error names its path.
        appLog.warn('logs', 'export not cleared · ${error.runtimeType}');
      }
    }
  }
}

const _folder = 'harness-phone-logs';

Future<void> platformShare(ShareParams params) async {
  await SharePlus.instance.share(params);
}

typedef _Export = ({
  String logs,
  String folder,
  DateTime now,
  int mostBytes,
  String app,
});

/// Reads, filters and zips off the UI isolate: the zip's path, or null.
String? _write(_Export export) {
  final now = export.now;
  final entries = <ZipEntry>[];
  final shortened = <String>[];
  var room = export.mostBytes, unknown = 0, errorText = 0;
  for (var back = 0; back < 7; back++) {
    // By the calendar, not by 24 hours: a day the clocks change is longer or shorter.
    final name = dailyLogName(
      kAppLogBase,
      DateTime(now.year, now.month, now.day - back),
    );
    final path = '${export.logs}/$name';
    // Never a link: what it points at is not this app's log.
    if (FileSystemEntity.typeSync(path, followLinks: false) !=
        FileSystemEntityType.file) {
      continue;
    }
    final (bytes, whole) = _newest(File(path), room);
    if (whole) {
      room -= bytes.length;
    } else {
      // The days before are older still: none of them goes in.
      room = 0;
      shortened.add('$name: ${bytes.isEmpty ? 'left out' : 'cut'} for size');
    }
    if (bytes.isEmpty) continue;
    final filter = LogExportFilter();
    final lines = utf8.decode(bytes, allowMalformed: true).split('\n');
    // After the last line break there is no line.
    if (lines.last.isEmpty) lines.removeLast();
    final kept = StringBuffer();
    for (final line in lines) {
      final said = filter.line(line);
      if (said != null) kept.writeln(said);
    }
    entries.add((name: name, data: utf8.encode('$kept')));
    unknown += filter.unknownLines;
    errorText += filter.errorTextLines;
  }
  if (entries.isEmpty && shortened.isEmpty) return null;
  final stamp = logStamp(now);
  final readme = [
    'Harness phone logs',
    stamp,
    export.app,
    '',
    'Taken out: names, folders, file names, messages and addresses.',
    'Each is shown as $blanked, or left out with its field or line.',
    '$unknown lines of an unknown kind left out',
    '$errorText lines of error text left out',
    ...shortened,
    '',
  ].join('\n');
  entries.add((name: 'README.txt', data: utf8.encode(readme)));
  // `2026-12-27 10:00:05` → `20261227-1000`.
  final minute = stamp
      .replaceAll(RegExp('[-:]'), '')
      .replaceFirst(' ', '-')
      .substring(0, 13);
  Directory(export.folder).createSync(recursive: true);
  return (File(
    '${export.folder}/$_folder-$minute.zip',
  )..writeAsBytesSync(writeZip(entries, now))).path;
}

/// The last whole lines of [file] that fit in [room] bytes, and whether that is all of it.
(Uint8List, bool) _newest(File file, int room) {
  final source = file.openSync();
  try {
    final length = source.lengthSync();
    if (length <= room) return (source.readSync(length), true);
    // From one byte before the cut: a line break there means a line starts at the cut.
    source.setPositionSync(length - room - 1);
    final bytes = source.readSync(room + 1);
    final lineBreak = bytes.indexOf(0x0a);
    return (
      Uint8List.sublistView(
        bytes,
        lineBreak < 0 ? bytes.length : lineBreak + 1,
      ),
      false,
    );
  } finally {
    source.closeSync();
  }
}
