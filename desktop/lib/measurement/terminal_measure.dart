import 'dart:collection';
import 'dart:ui' as ui;

import 'package:flutter/scheduler.dart';
import 'package:flutter/widgets.dart' show AppLifecycleListener;

import '../logging/app_log.dart';

/// Where the terminal's typing and scrolling lag is read (#5138): each key a
/// person types, timed in stages from the key to its echo on screen, and the
/// frames each scroll gesture draws. One `typing` and one `scroll` summary
/// line per window go to the app log (category `terminal`), and the native
/// benchmark reads the same lines
/// (`tool/native_benchmark/interaction_results.py`).
///
/// A key is matched to its echo by the first output frame its session receives
/// after the input frame carrying it was sent; the frame built after that
/// output is written is the one that shows it.
///
/// A scroll gesture opens on a wheel, trackpad or Device dial scroll over a
/// pane, stays open while such input or its pane's scrolling (its offset, or
/// the wheel reports and arrows a program gets) comes within [gestureQuiet],
/// and owns every frame finished from its start to [gestureQuiet] after its
/// last activity.
///
/// A line carries a fixed vocabulary of counts and microseconds — never
/// terminal text, a name, an id or a path — and nothing here can throw into
/// the code it observes.
class TerminalMeasure {
  TerminalMeasure({
    void Function(String line)? sink,
    AppLog Function()? log,
    int Function()? monotonicMicros,
    int Function()? wallMicros,
    void Function(void Function(int frameNumber) built)? afterNextFrame,
    int Function()? frameNumber,
    void Function(TerminalMeasure measure)? attach,
  }) : // A private field cannot be a named parameter.
       // ignore: prefer_initializing_formals
       _sink = sink,
       _log = log ?? _installedLog,
       _monotonic = monotonicMicros,
       _wall = wallMicros ?? _wallNow,
       _afterNextFrame =
           afterNextFrame ??
           ((built) => _afterAppFrame(frameNumber ?? _appFrameNumber, built)),
       _attach = attach ?? _attachToApp;

  /// A window closes at its first sample this long after it opened. No timer
  /// closes it, so an idle app does no measure work.
  static const window = Duration(seconds: 30);

  /// A window closes once it holds this many echoed keys.
  static const windowMostKeys = 1000;

  /// A window closes once it holds this many scroll gestures.
  static const windowMostGestures = 100;

  /// A scroll window closes once it holds this many frames: more than 30
  /// seconds at 120 Hz, so a window of steady scrolling closes on time first.
  static const windowMostFrames = 4096;

  /// How long a scroll gesture outlasts its last input or move.
  static const gestureQuiet = Duration(milliseconds: 250);

  // A frame is over a display's budget when its build or its raster alone
  // takes longer than one refresh (DevTools' rule): 120 Hz and 60 Hz.
  static const _budget120Us = 8333;
  static const _budget60Us = 16667;

  /// A key not written back this long after it was typed is unmatched.
  static const echoGiveUp = Duration(seconds: 1);

  /// Most keys held at each step (per session waiting for their echo, and
  /// for the whole app waiting for a frame); a key past it is unmatched.
  static const pendingMost = 256;

  static AppLog _installedLog() => appLog;

  static int _wallNow() => DateTime.now().microsecondsSinceEpoch;

  static int _appFrameNumber() =>
      SchedulerBinding.instance.platformDispatcher.frameData.frameNumber;

  // The post-frame callback runs after the frame built following the write;
  // its number joins that frame's timing. It never schedules a frame: the
  // write already asks for one. [built] throws nothing; the number's read is
  // guarded too, so nothing reaches the framework's error handler.
  static void _afterAppFrame(
    int Function() frameNumber,
    void Function(int frameNumber) built,
  ) {
    SchedulerBinding.instance.addPostFrameCallback((_) {
      var number = -1;
      try {
        number = frameNumber();
      } catch (_) {
        // A frame with no number joins no timing: its keys are unmatched.
      }
      built(number);
    });
  }

  static void _attachToApp(TerminalMeasure measure) {
    SchedulerBinding.instance.addTimingsCallback(measure.frameTimings);
    // The binding keeps the listener for the life of the app. A hidden app
    // draws no frames, so its window is written now, not at the next key.
    AppLifecycleListener(onHide: measure.flush);
  }

  final void Function(String line)? _sink;
  final AppLog Function() _log;
  // A test reads its own clock; the app reads [_watch].
  final int Function()? _monotonic;
  final _watch = Stopwatch()..start();
  final int Function() _wall;
  final void Function(void Function(int frameNumber) built) _afterNextFrame;
  final void Function(TerminalMeasure measure) _attach;
  var _attached = false;

  // Probes holding keys not yet written, so a flush can give up on them.
  final _busy = <TypingProbe>{};
  // Keys written, waiting for the number of the frame built after them. One
  // post-frame request serves all of them.
  final _unbuilt = <_Key>[];
  var _frameAsked = false;
  // Keys built into a frame, waiting for its timing, in frame order.
  final _unrastered = ListQueue<_Key>();
  // Scroll gestures whose frames may still come, oldest first. Timings come
  // in batches, so a gesture ends only when a frame past it arrives.
  final _gestures = ListQueue<_Gesture>();

  // The open typing window, in monotonic microseconds.
  int? _typingOpened;
  var _unmatched = 0;
  final _sendUs = <int>[];
  final _echoUs = <int>[];
  final _writeUs = <int>[];
  final _rasterUs = <int>[];
  final _totalUs = <int>[];

  // The open scroll window, in monotonic microseconds.
  int? _scrollOpened;
  var _gestureCount = 0;
  var _over120 = 0;
  var _over60 = 0;
  final _frameUs = <int>[];
  final _buildUs = <int>[];
  final _frameRasterUs = <int>[];

  /// A probe for one terminal session's keys.
  TypingProbe typing() => TypingProbe._(this);

  /// A wheel, trackpad or Device dial scroll reached a terminal pane.
  void scrollInput() {
    try {
      _attachOnce();
      final wall = _wall();
      final open = _gestures.isEmpty ? null : _gestures.last;
      if (open != null && wall - open.last < gestureQuiet.inMicroseconds) {
        open.last = wall;
        return;
      }
      // Without frame timings nothing but a flush ends a gesture.
      if (_gestures.length >= pendingMost) {
        _gestureEnded(_now());
        _gestures.removeFirst();
      }
      _gestures.add(_Gesture(wall));
    } catch (_) {
      // Measurement never breaks what it measures.
    }
  }

  /// A scroll gesture is open: its last input or move came within
  /// [gestureQuiet].
  bool get scrolling {
    if (_gestures.isEmpty) return false;
    try {
      return _wall() - _gestures.last.last < gestureQuiet.inMicroseconds;
    } catch (_) {
      return false;
    }
  }

  /// A terminal pane's scroll offset moved, or a scroll reached the program
  /// (a wheel report, an alternate-screen arrow). It keeps an open gesture open
  /// (a fling goes on after the fingers leave) and opens none: only input does.
  /// Output that keeps a pane at its tail never calls it (xterm corrects the
  /// offset without notifying its listeners).
  void scrollMoved() {
    if (_gestures.isEmpty) return;
    try {
      final wall = _wall();
      final open = _gestures.last;
      if (wall - open.last < gestureQuiet.inMicroseconds) open.last = wall;
    } catch (_) {
      // Measurement never breaks what it measures.
    }
  }

  /// Flutter's frame timings: each key waiting for a frame's raster gets it,
  /// and each scroll gesture the frames it owns.
  void frameTimings(List<ui.FrameTiming> timings) {
    try {
      if (_unrastered.isEmpty && _gestures.isEmpty) return;
      final now = _now();
      for (final timing in timings) {
        _rastered(now, timing);
        _scrolled(now, timing);
      }
    } catch (_) {
      // Measurement never breaks what it measures.
    }
  }

  /// Writes the open windows. Every key still waiting for its echo or its
  /// frame is unmatched; a hidden app draws no frames. A key already drawn
  /// waits on: its timing comes in a later batch (up to a second apart).
  /// Gestures still waiting for frames end.
  void flush() {
    try {
      final now = _now();
      for (final probe in _busy.toList()) {
        probe._giveUp(now);
      }
      _missed(now, _unbuilt.length);
      _unbuilt.clear();
      _closeTyping();
      for (; _gestures.isNotEmpty; _gestures.removeFirst()) {
        _gestureEnded(now);
      }
      _closeScroll();
    } catch (_) {
      // Measurement never breaks what it measures.
    }
  }

  int _now() => _monotonic?.call() ?? _watch.elapsedMicroseconds;

  void _attachOnce() {
    if (_attached) return;
    _attached = true;
    try {
      _attach(this);
    } catch (_) {
      // Without frame timings every key is unmatched; typing goes on.
    }
  }

  void _rastered(int now, ui.FrameTiming timing) {
    if (_unrastered.isEmpty) return;
    final number = timing.frameNumber;
    final rastered = timing.timestampInMicroseconds(
      ui.FramePhase.rasterFinishWallTime,
    );
    while (_unrastered.isNotEmpty && _unrastered.first.frame <= number) {
      final key = _unrastered.removeFirst();
      // A timing that skipped the key's frame, or a raster that finished
      // before the write, cannot be its echo.
      if (key.frame == number && rastered >= key.writtenWall) {
        _sample(now, key, rastered - key.writtenWall);
      } else {
        _missed(now);
      }
    }
  }

  void _scrolled(int now, ui.FrameTiming timing) {
    if (_gestures.isEmpty) return;
    final finished = timing.timestampInMicroseconds(
      ui.FramePhase.rasterFinishWallTime,
    );
    // Frames come in order: one finished past a gesture's quiet time ends it.
    final quiet = gestureQuiet.inMicroseconds;
    while (_gestures.isNotEmpty && finished > _gestures.first.last + quiet) {
      _gestureEnded(now);
      _gestures.removeFirst();
    }
    if (_gestures.isEmpty || finished < _gestures.first.start) return;
    _rollScroll(now);
    _scrollOpened ??= now;
    final build = timing.buildDuration.inMicroseconds;
    final raster = timing.rasterDuration.inMicroseconds;
    _frameUs.add(timing.totalSpan.inMicroseconds);
    _buildUs.add(build);
    _frameRasterUs.add(raster);
    if (build > _budget120Us || raster > _budget120Us) _over120++;
    if (build > _budget60Us || raster > _budget60Us) _over60++;
    if (_frameUs.length >= windowMostFrames) _closeScroll();
  }

  void _gestureEnded(int now) {
    _rollScroll(now);
    _scrollOpened ??= now;
    _gestureCount++;
    if (_gestureCount >= windowMostGestures) _closeScroll();
  }

  void _wrote(List<_Key> keys, int now) {
    for (final key in keys) {
      if (_unbuilt.length < pendingMost) {
        _unbuilt.add(key);
      } else {
        _missed(now);
      }
    }
    if (_frameAsked) return;
    _frameAsked = true;
    try {
      _afterNextFrame(_built);
    } catch (_) {
      _frameAsked = false;
      _missed(now, _unbuilt.length);
      _unbuilt.clear();
    }
  }

  void _built(int frameNumber) {
    try {
      _frameAsked = false;
      final now = _now();
      for (final key in _unbuilt) {
        if (frameNumber < 0 || _unrastered.length >= pendingMost) {
          _missed(now);
        } else {
          key.frame = frameNumber;
          _unrastered.add(key);
        }
      }
      _unbuilt.clear();
    } catch (_) {
      // Measurement never breaks what it measures.
    }
  }

  void _sample(int now, _Key key, int raster) {
    _rollTyping(now);
    _typingOpened ??= now;
    _sendUs.add(key.sent - key.typed);
    _echoUs.add(key.received - key.sent);
    _writeUs.add(key.written - key.received);
    _rasterUs.add(raster);
    _totalUs.add(key.written - key.typed + raster);
    if (_sendUs.length >= windowMostKeys) _closeTyping();
  }

  void _missed(int now, [int count = 1]) {
    if (count <= 0) return;
    _rollTyping(now);
    _typingOpened ??= now;
    _unmatched += count;
  }

  void _rollTyping(int now) {
    final opened = _typingOpened;
    if (opened != null && now - opened >= window.inMicroseconds) {
      _closeTyping();
    }
  }

  void _rollScroll(int now) {
    final opened = _scrollOpened;
    if (opened != null && now - opened >= window.inMicroseconds) {
      _closeScroll();
    }
  }

  void _closeTyping() {
    _typingOpened = null;
    if (_sendUs.isEmpty && _unmatched == 0) return;
    final line = StringBuffer(
      'typing keys=${_sendUs.length} unmatched=$_unmatched',
    );
    if (_sendUs.isNotEmpty) {
      for (final (name, values) in [
        ('send', _sendUs),
        ('echo', _echoUs),
        ('write', _writeUs),
        ('raster', _rasterUs),
        ('total', _totalUs),
      ]) {
        values.sort();
        line.write(
          ' ${name}_p50_us=${_rank(values, 50)}'
          ' ${name}_p95_us=${_rank(values, 95)}'
          ' ${name}_max_us=${values.last}',
        );
      }
    }
    for (final values in [_sendUs, _echoUs, _writeUs, _rasterUs, _totalUs]) {
      values.clear();
    }
    _unmatched = 0;
    _write(line.toString());
  }

  void _closeScroll() {
    _scrollOpened = null;
    if (_gestureCount == 0 && _frameUs.isEmpty) return;
    final line = StringBuffer(
      'scroll gestures=$_gestureCount frames=${_frameUs.length}'
      ' over_8ms=$_over120 over_16ms=$_over60',
    );
    if (_frameUs.isNotEmpty) {
      _frameUs.sort();
      _buildUs.sort();
      _frameRasterUs.sort();
      line.write(
        ' frame_p50_us=${_rank(_frameUs, 50)}'
        ' frame_p95_us=${_rank(_frameUs, 95)}'
        ' frame_p99_us=${_rank(_frameUs, 99)}'
        ' frame_max_us=${_frameUs.last}'
        ' build_p95_us=${_rank(_buildUs, 95)}'
        ' raster_p95_us=${_rank(_frameRasterUs, 95)}',
      );
    }
    for (final values in [_frameUs, _buildUs, _frameRasterUs]) {
      values.clear();
    }
    _gestureCount = 0;
    _over120 = 0;
    _over60 = 0;
    _write(line.toString());
  }

  /// The nearest-rank percentile of an ascending list, in integers, as
  /// `tool/native_benchmark/summarize_results.py` computes it.
  static int _rank(List<int> sorted, int percent) =>
      sorted[(percent * sorted.length + 99) ~/ 100 - 1];

  void _write(String line) {
    try {
      final sink = _sink;
      if (sink != null) {
        sink(line);
        return;
      }
      // DEBUG goes through the log's batched path, so a line on the UI
      // isolate is a buffer append, not a file write.
      _log().debug('terminal', line);
    } catch (_) {
      // Measurement never breaks what it measures.
    }
  }
}

/// One terminal session's keys, from the key to the write of its echo.
class TypingProbe {
  TypingProbe._(this._measure);

  final TerminalMeasure _measure;
  // Keys typed and not yet written, in the order typed. Those framed come
  // first.
  final _keys = <_Key>[];

  /// A person typed a key into the session.
  void key() {
    try {
      final now = _measure._now();
      _measure._attachOnce();
      _expire(now);
      if (_keys.length >= TerminalMeasure.pendingMost) {
        _measure._missed(now);
        return;
      }
      _keys.add(_Key(now));
      _measure._busy.add(this);
    } catch (_) {
      // Measurement never breaks what it measures.
    }
  }

  /// The session framed its input: the keys typed since the last frame ride
  /// this one. Null when it carries none.
  TypingBatch? framed() {
    if (_keys.isEmpty) return null;
    try {
      var first = _keys.length;
      while (first > 0 && !_keys[first - 1].framed) {
        first--;
      }
      if (first == _keys.length) return null;
      final keys = _keys.sublist(first);
      for (final key in keys) {
        key.framed = true;
      }
      return TypingBatch._(_measure, keys);
    } catch (_) {
      return null;
    }
  }

  /// An output frame arrived: it answers every input frame sent before it.
  void received() {
    if (_keys.isEmpty) return;
    try {
      final now = _measure._now();
      _expire(now);
      for (final key in _keys) {
        if (key.sent >= 0 && key.received < 0) key.received = now;
      }
    } catch (_) {
      // Measurement never breaks what it measures.
    }
  }

  /// The answering output is written to the terminal.
  void written() {
    if (_keys.isEmpty) return;
    try {
      final now = _measure._now();
      final wall = _measure._wall();
      final done = <_Key>[];
      final waiting = <_Key>[];
      for (final key in _keys) {
        if (key.received < 0) {
          waiting.add(key);
        } else {
          key.written = now;
          key.writtenWall = wall;
          done.add(key);
        }
      }
      if (done.isEmpty) return;
      _keys
        ..clear()
        ..addAll(waiting);
      if (_keys.isEmpty) _measure._busy.remove(this);
      _measure._wrote(done, now);
    } catch (_) {
      // Measurement never breaks what it measures.
    }
  }

  /// The session's stream starts over (a keyframe, a lost connection, the
  /// session closed): its keys in flight will never be echoed.
  void reset() {
    if (_keys.isEmpty) return;
    try {
      _giveUp(_measure._now());
    } catch (_) {
      // Measurement never breaks what it measures.
    }
  }

  void _giveUp(int now) {
    final count = _keys.length;
    _keys.clear();
    _measure._busy.remove(this);
    _measure._missed(now, count);
  }

  void _expire(int now) {
    final giveUp = TerminalMeasure.echoGiveUp.inMicroseconds;
    var gone = 0;
    while (gone < _keys.length && now - _keys[gone].typed >= giveUp) {
      gone++;
    }
    if (gone == 0) return;
    _keys.removeRange(0, gone);
    if (_keys.isEmpty) _measure._busy.remove(this);
    _measure._missed(now, gone);
  }
}

/// The keys one input frame carries.
class TypingBatch {
  TypingBatch._(this._measure, this._keys);

  final TerminalMeasure _measure;
  final List<_Key> _keys;

  /// The frame is handed to the transport.
  void sent() {
    try {
      final now = _measure._now();
      for (final key in _keys) {
        if (key.sent < 0) key.sent = now;
      }
    } catch (_) {
      // Measurement never breaks what it measures.
    }
  }
}

/// One key's times in microseconds; -1 until reached.
class _Key {
  _Key(this.typed);

  final int typed;
  var framed = false;
  var sent = -1;
  var received = -1;
  var written = -1;
  var writtenWall = -1;
  var frame = -1;
}

/// One scroll gesture's times in wall microseconds, as frame timings are.
class _Gesture {
  _Gesture(this.start) : last = start;

  final int start;
  int last;
}

/// The app's one terminal measure.
final TerminalMeasure terminalMeasure = TerminalMeasure();
