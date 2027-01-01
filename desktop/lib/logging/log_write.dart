import 'dart:developer' as developer;
import 'dart:io';

/// One write to a day's log file, with everything the disk may make it wait
/// for: the folder, the bytes, the fsync and the removal of old days. It holds
/// plain values only, so it can be handed to the log's own thread
/// (`LogWriter`).
class LogWrite {
  const LogWrite(this.file, this.text, this.append, {this.prune});

  final File file;
  final String text;

  /// How the bytes get there, with an fsync or without. A top-level or static
  /// function: it goes to the log's thread as well.
  final void Function(File file, String contents) append;

  /// Set on the first write of a day: this base's files older than the day are
  /// deleted.
  final ({String base, String before})? prune;

  /// [writes] in as few groups as leave each file the same: those to one file
  /// that follow each other there go together ([runTogether]).
  static List<List<LogWrite>> grouped(List<LogWrite> writes) {
    final groups = <List<LogWrite>>[];
    final last = <String, List<LogWrite>>{};
    for (final write in writes) {
      final before = last[write.file.path];
      if (before != null &&
          write.prune == null &&
          write.append == before.first.append) {
        before.add(write);
      } else {
        groups.add(last[write.file.path] = [write]);
      }
    }
    return groups;
  }

  /// Runs a group of [grouped] as one write. If it fails with nothing in the
  /// file, each is written by itself: one failure loses one line, not all.
  static void runTogether(List<LogWrite> group) {
    final first = group.first;
    if (group.length == 1) {
      first.run();
      return;
    }
    final before = first._length;
    final text = group.map((write) => write.text).join();
    final one = LogWrite(first.file, text, first.append, prune: first.prune);
    if (one.run() || before == null || first._length != before) return;
    for (final write in group) {
      write.run();
    }
  }

  /// Null if it cannot be told.
  int? get _length {
    try {
      return file.existsSync() ? file.lengthSync() : 0;
    } catch (_) {
      return null;
    }
  }

  /// Best-effort: a log must never break what it only observes. False if it
  /// failed.
  bool run() {
    try {
      file.parent.createSync(recursive: true);
      if (prune case final old?) _prune(old.base, old.before);
      append(file, text);
      return true;
    } catch (e) {
      debugLogFailure('DailyLogFile.append failed: $e');
      return false;
    }
  }

  void _prune(String base, String before) {
    try {
      final prefix = '$base-';
      for (final entry in file.parent.listSync()) {
        if (entry is! File) continue;
        final name = entry.uri.pathSegments.last;
        if (!name.startsWith(prefix) || !name.endsWith('.log')) continue;
        final day = name.substring(prefix.length, name.length - 4);
        if (day.length == 8 &&
            int.tryParse(day) != null &&
            day.compareTo(before) < 0) {
          entry.deleteSync();
        }
      }
    } catch (e) {
      // On failure the old files simply stay put.
      debugLogFailure('DailyLogFile prune failed: $e');
    }
  }
}

/// Debug-only diagnostic for a swallowed log-sink IO failure. A log sink cannot
/// route its own failure through the app's log stack without recursing, so this
/// uses `dart:developer` directly — the one deliberate exception. `assert`
/// strips it from release builds, so it never adds noise to a shipped app.
void debugLogFailure(String message) {
  assert(() {
    developer.log(message);
    return true;
  }());
}
