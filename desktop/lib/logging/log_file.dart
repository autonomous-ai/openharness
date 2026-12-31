import 'dart:async';
import 'dart:io';

import '../core/harness_file_store.dart';
import '../core/harness_home.dart';
import 'log_append.dart';
import 'log_write.dart';
import 'log_writer.dart';
import 'redact.dart';

/// Best-effort append-only diagnostic log split into one file per calendar day
/// (`<base>-YYYYMMDD.log`) inside a directory.
///
/// Ported from Grid (`autonomous-grid-app/lib/infrastructure/logging/`) rather
/// than reinvented — same rotation rules, same swallow-everything discipline,
/// so a log line means the same thing in both products. Keep the two in step.
///
/// Why per-day: a single ever-growing file eventually becomes too big to open or
/// send us, and a size-based `.old` rotation keeps only the last slice. Dated
/// files let anything past [retentionDays] be pruned automatically. This caps
/// retained age, not a busy day's byte count.
///
/// The writes happen on [LogWriter]'s thread, in order, never on the app's.
/// The kernel still has an immediate write when [append] returns, unless the
/// disk is slow. Only a [durable] write or flush also fsyncs (see [appendLog]
/// for why routine records do not). Routine diagnostics may opt into bounded
/// batches; an immediate write also commits the pending context.
/// Every IO error is swallowed — diagnostics must never break the flow they
/// only observe.
class DailyLogFile {
  DailyLogFile(
    this.directory,
    this.base, {
    this.retentionDays = 14,
    this.bufferInterval = const Duration(seconds: 1),
    this.maxBufferedCharacters = 64 * 1024,
    this.maxBufferedEntries = 256,
    this.appendFile = appendDurableLog,
    this.appendFileUnsynced = appendLog,
    LogWriter? writer,
    DateTime Function() clock = DateTime.now,
    // The field is private, so an initialising formal would name the
    // PARAMETER `_clock` — which no caller outside this library could pass.
    // The clock is injected by tests.
  }) : assert(bufferInterval > Duration.zero),
       assert(maxBufferedCharacters > 0),
       assert(maxBufferedEntries > 0),
       _writer = writer ?? logWriter,
       // ignore: prefer_initializing_formals
       _clock = clock;

  /// The app's own log directory, `logs` in Harness's state root
  /// (`~/.harness/logs` off Linux).
  ///
  /// Through [HarnessFileStore.defaultDirectoryPath] rather than a second path
  /// helper: one place already knows how to find Harness's roots on every
  /// platform this ships to, including the Windows fallbacks. A getter, so a
  /// log opened after the move is in the moved root.
  static Directory get defaultDirectory => Directory(
    HarnessFileStore.defaultDirectoryPath(entry: HarnessEntry.logs),
  );

  /// Directory holding the dated files. Created on demand.
  final Directory directory;

  /// Filename stem shared by every day's file — `app` → `app-YYYYMMDD.log`.
  final String base;

  /// Keep at most this many days of this base's files; older ones are deleted
  /// the first time a new day is written. A value `<= 0` disables pruning.
  final int retentionDays;

  /// A one-shot deadline from the first pending entry, never an idle poll.
  final Duration bufferInterval;

  /// Bound both text and entry overhead during bursts. Oversized entries are
  /// written directly; they cannot remain in the pending buffer.
  final int maxBufferedCharacters;
  final int maxBufferedEntries;

  /// Durable append implementation (write and fsync), injectable for
  /// measurements using real IO. Called with empty contents to commit what
  /// earlier unsynced writes left in the kernel.
  final void Function(File file, String contents) appendFile;

  /// The append for everything not durable: the same write, no fsync.
  final void Function(File file, String contents) appendFileUnsynced;

  /// The last file written without an fsync since a durable write to it.
  File? _unsynced;

  final List<String> _pending = [];
  int _pendingCharacters = 0;
  DateTime? _pendingAt;
  Timer? _bufferTimer;

  final LogWriter _writer;

  final DateTime Function() _clock;

  /// `YYYYMMDD` of the file we last wrote, so pruning only runs when the day
  /// actually rolls over — not on every append.
  String? _activeDay;

  /// The file the next [append] would write to, for the current wall-clock day.
  /// Exposed so callers (and tests) can read back what was just written.
  File get currentFile => _fileFor(_clock());

  File _fileFor(DateTime day) =>
      File('${directory.path}/${dailyLogName(base, day)}');

  /// Append [text] followed by a newline to today's file. Creates the directory
  /// on demand and prunes stale days on the first write after midnight; any
  /// failure is swallowed. [durable] also fsyncs, with any pending batch and
  /// whatever unsynced writes this file holds.
  void append(String text, {bool buffered = false, bool durable = false}) {
    try {
      // Every line the app and CLI logs keep comes through here, so here is
      // where a sign-in's code is masked (#5910): before it waits in a batch,
      // whichever caller formatted it.
      final block = maskLogText(text);
      final now = _clock();
      if (_pendingAt case final at? when _ymd(at) != _ymd(now)) {
        // A timer firing after midnight must not move yesterday's records into
        // today's file. The same rule handles a wall-clock correction.
        flush();
      }
      if (durable || !buffered || block.length + 1 >= maxBufferedCharacters) {
        if (_pending.isEmpty) {
          _appendNow(block, now, durable: durable);
        } else {
          // The diagnostic and the lines leading to it share one write.
          _pending.add(block);
          _handOver(durable: durable);
        }
        _writer.settle();
        return;
      }
      if (_pendingCharacters + block.length + 1 > maxBufferedCharacters) {
        flush();
      }
      _pendingAt ??= now;
      _pending.add(block);
      _pendingCharacters += block.length + 1;
      if (_pending.length >= maxBufferedEntries ||
          _pendingCharacters >= maxBufferedCharacters) {
        flush();
      } else {
        _bufferTimer ??= Timer(bufferInterval, flush);
      }
    } catch (e) {
      debugLogFailure('DailyLogFile.append failed: $e');
    }
  }

  /// Commit any pending batch and cancel its timer. Called on errors, export,
  /// backgrounding, normal quit and updater handoff; [durable] (errors, quit,
  /// handoff) also fsyncs, even with nothing pending when earlier writes were
  /// not. Otherwise an empty flush does no IO. A [durable] flush returns once
  /// all is written, as the process may go right after it.
  void flush({bool durable = false}) {
    _handOver(durable: durable);
    durable ? _writer.finish() : _writer.settle();
  }

  void _handOver({bool durable = false}) {
    _bufferTimer?.cancel();
    _bufferTimer = null;
    if (_pending.isEmpty) {
      final unsynced = _unsynced;
      if (durable && unsynced != null) {
        _unsynced = null;
        _writer.add(LogWrite(unsynced, '', appendFile));
      }
      return;
    }
    final block = _pending.join('\n');
    final at = _pendingAt!;
    // Release the batch even on disk failure, matching append's best-effort
    // behavior without retaining an unbounded retry queue.
    _pending.clear();
    _pendingCharacters = 0;
    _pendingAt = null;
    _appendNow(block, at, durable: durable);
  }

  void _appendNow(String block, DateTime now, {bool durable = false}) {
    final day = _ymd(now);
    final file = _fileFor(now);
    final isNewDay = day != _activeDay;
    _activeDay = day;
    _writer.add(
      LogWrite(
        file,
        '$block\n',
        durable ? appendFile : appendFileUnsynced,
        prune: isNewDay && retentionDays > 0
            ? (
                base: base,
                before: _ymd(now.subtract(Duration(days: retentionDays))),
              )
            : null,
      ),
    );
    if (!durable) {
      _unsynced = file;
    } else if (_unsynced?.path == file.path) {
      _unsynced = null;
    }
  }
}

/// The dated filename for [base] on [day]: `app` → `app-20260907.log`.
String dailyLogName(String base, DateTime day) => '$base-${_ymd(day)}.log';

/// `YYYY-MM-DD HH:MM:SS` — a full wall-clock stamp for section headers.
String logStamp(DateTime t) =>
    '${t.year}-${_pad2(t.month)}-${_pad2(t.day)} ${logClock(t)}';

/// `HH:MM:SS` — a compact clock stamp for per-line entries.
String logClock(DateTime t) =>
    '${_pad2(t.hour)}:${_pad2(t.minute)}:${_pad2(t.second)}';

/// A short human duration: `${m}m${s}s` past a minute, else `${s}s`.
String logDuration(Duration d) {
  final s = d.inSeconds;
  return s >= 60 ? '${s ~/ 60}m${s % 60}s' : '${s}s';
}

/// `YYYYMMDD` — the compact calendar-day stamp used in daily log filenames.
String _ymd(DateTime t) =>
    '${t.year.toString().padLeft(4, '0')}${_pad2(t.month)}${_pad2(t.day)}';

String _pad2(int n) => n.toString().padLeft(2, '0');
