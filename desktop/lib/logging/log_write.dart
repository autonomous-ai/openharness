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

  /// [writes] in as few as leave each file the same: those to one file that
  /// follow each other there become one. With each, how many it stands for.
  static List<(LogWrite, int)> joined(List<LogWrite> writes) {
    final joined = <List<LogWrite>>[];
    final last = <String, List<LogWrite>>{};
    for (final write in writes) {
      final before = last[write.file.path];
      if (before != null &&
          write.prune == null &&
          write.append == before.first.append) {
        before.add(write);
      } else {
        joined.add(last[write.file.path] = [write]);
      }
    }
    return [
      for (final each in joined)
        (
          LogWrite(
            each.first.file,
            each.map((write) => write.text).join(),
            each.first.append,
            prune: each.first.prune,
          ),
          each.length,
        ),
    ];
  }

  /// Best-effort: a log must never break what it only observes.
  void run() {
    try {
      file.parent.createSync(recursive: true);
      if (prune case final old?) _prune(old.base, old.before);
      append(file, text);
    } catch (e) {
      debugLogFailure('DailyLogFile.append failed: $e');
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
