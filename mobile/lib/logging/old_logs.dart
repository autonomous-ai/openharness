import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:flutter/foundation.dart';

import 'app_log.dart';
import 'redact.dart';

/// Passes the log files this app wrote before every line was masked through
/// [maskLogText], once (#5910): until then a line could keep a sign-in's code.
///
/// The files are [errors] and each `<base>-YYYYMMDD.log` in [logs], newest
/// first. A file with nothing to mask is left as it is; one with something is
/// masked into a temp beside it, on a background isolate, and renamed over it.
/// Past [mostFiles] files, [mostBytes] in all, or larger than [largestFile], a
/// file is removed rather than left unmasked, as one that cannot be rewritten
/// is. [marker] is written when nothing unmasked is left, and the pass never
/// runs again; a failure leaves it unwritten, for the next start to try again.
/// Never throws. The Desktop's `lib/logging/old_logs.dart` is the same pass.
Future<void> maskOldLogs({
  required Directory logs,
  required List<String> bases,
  required File errors,
  required File marker,
  int mostFiles = 64,
  int largestFile = 64 << 20,
  int mostBytes = 256 << 20,
}) async {
  try {
    if (marker.existsSync()) return;
    final dated = RegExp('^(?:${bases.join('|')})-(\\d{8})\\.log\$');
    String day(File file) => dated.firstMatch(_name(file))![1]!;
    final files = [
      if (logs.existsSync())
        for (final entry in logs.listSync())
          if (entry is File && dated.hasMatch(_name(entry))) entry,
    ]..sort((a, b) => day(b).compareTo(day(a)));
    if (errors.existsSync()) files.insert(0, errors);
    var passed = 0, bytes = 0, rewritten = 0, removed = 0, left = 0;
    for (final file in files) {
      try {
        final size = file.lengthSync();
        if (passed < mostFiles &&
            size <= largestFile &&
            bytes + size <= mostBytes) {
          passed++;
          bytes += size;
          final (read, temp) = await compute(_maskFile, file.path);
          if (temp != null) {
            _commit(file, read, File(temp));
            rewritten++;
          }
          continue;
        }
      } catch (_) {
        _delete(File('${file.path}$_tempSuffix'));
      }
      // Past a cap, or not rewritten: removed rather than left unmasked.
      if (_delete(file)) {
        removed++;
      } else {
        left++;
      }
    }
    if (left == 0) {
      marker.parent.createSync(recursive: true);
      marker.writeAsStringSync('');
    }
    appLog.info(
      'logs',
      'old logs · $rewritten masked · $removed removed · $left left',
    );
  } catch (error) {
    appLog.warn('logs', 'old logs · failed', error: error);
  }
}

const String _tempSuffix = '.masking';

/// Read a chunk at a time, so a large file never sits in memory whole.
const int _chunkBytes = 1 << 20;

String _name(File file) => file.uri.pathSegments.last;

bool _delete(File file) {
  try {
    if (file.existsSync()) file.deleteSync();
    return true;
  } catch (_) {
    return false;
  }
}

/// Masks the file at [path] into a temp beside it, whole lines at a time (a
/// cut inside one could split a value from its key): the bytes it read, and
/// the temp's path, or none when nothing needed masking. The temp starts as a
/// copy, which keeps the file's permissions and the part before the first
/// change.
(int, String?) _maskFile(String path) {
  final source = File(path).openSync();
  RandomAccessFile? out;
  try {
    final length = source.lengthSync();
    var at = 0;
    while (at < length) {
      final chunk = BytesBuilder(copy: false);
      var newline = -1;
      while (newline < 0 && at + chunk.length < length) {
        final part = source.readSync(
          min(_chunkBytes, length - at - chunk.length),
        );
        // Cut since it was opened: what was read is the file.
        if (part.isEmpty) break;
        final inPart = part.lastIndexOf(0x0a);
        if (inPart >= 0) newline = chunk.length + inPart;
        chunk.add(part);
      }
      final bytes = chunk.takeBytes();
      if (bytes.isEmpty) break;
      final end = newline < 0 ? bytes.length : newline + 1;
      source.setPositionSync(at + end);
      final text = utf8.decode(
        Uint8List.sublistView(bytes, 0, end),
        allowMalformed: true,
      );
      final masked = maskLogText(text);
      if (out == null && masked != text) {
        File(path).copySync('$path$_tempSuffix');
        out = File('$path$_tempSuffix').openSync(mode: FileMode.append)
          ..truncateSync(at)
          ..setPositionSync(at);
      }
      out?.writeFromSync(utf8.encode(masked));
      at += end;
    }
    out?.flushSync();
    return (length, out == null ? null : '$path$_tempSuffix');
  } finally {
    source.closeSync();
    out?.closeSync();
  }
}

/// Puts [temp] in [file]'s place, with what was written to [file] after the
/// first [read] bytes masked onto it. Synchronous, so no line this isolate logs
/// can land between the read and the rename.
void _commit(File file, int read, File temp) {
  final now = file.lengthSync();
  if (now < read) {
    // Cut since (errors.log is emptied past its cap): what it held is gone.
    temp.deleteSync();
    return;
  }
  if (now > read) {
    final source = file.openSync();
    try {
      source.setPositionSync(read);
      final tail = utf8.decode(
        source.readSync(now - read),
        allowMalformed: true,
      );
      temp.writeAsStringSync(
        maskLogText(tail),
        mode: FileMode.append,
        flush: true,
      );
    } finally {
      source.closeSync();
    }
  }
  temp.renameSync(file.path);
}
