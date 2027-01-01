import 'dart:async';
import 'dart:ffi';
import 'dart:io';
import 'dart:isolate';

import 'package:ffi/ffi.dart';

import 'log_write.dart';

/// Writes the app's log files on a thread of its own, in the order given.
///
/// The app's Dart runs on the platform's main thread, so a write there holds
/// the window for as long as the disk takes: up to 4.2 s on a Mac short of
/// memory, with nothing computed (#6256).
///
/// A line written at once is still in the kernel's hands when the call returns
/// ([settle]), as a crash of this process may come with the next one; only a
/// disk slower than [patience] is not waited for, and a crash then loses the
/// lines behind its write. Quitting waits longer ([finish]).
class LogWriter {
  LogWriter({
    this.mostBehind = 256,
    this.patience = const Duration(milliseconds: 4),
    this.patienceAtQuit = const Duration(seconds: 3),
  });

  /// So many writes handed over and not done, and the app waits for the disk
  /// after all, so that fewer lines take up memory and are lost with it.
  final int mostBehind;

  /// How long a line written at once may hold the app: a part of a frame. On
  /// Windows a wait ends on a clock tick, up to 16 ms.
  final Duration patience;

  /// How long quitting waits for what is not written yet, and a line for room
  /// ([mostBehind]), at most.
  final Duration patienceAtQuit;

  SendPort? _thread;
  late final _Done _done;
  int _given = 0;

  /// [settle] gave up on a write, and the thread has not caught up since: no
  /// line waits, so a slow spell of the disk costs one wait and not one a line.
  bool _behind = false;

  /// The same of a line that waited for room.
  bool _full = false;

  /// Starts the thread, and completes once it writes: false if it cannot be
  /// started. Until then, and without it, [add] writes in place.
  Future<bool> start() async {
    final up = RawReceivePort();
    final ready = Completer<Object?>();
    up.handler = ready.complete;
    try {
      final done = _Done();
      await Isolate.spawn(
        _write,
        (up.sendPort, done.handles),
        onExit: up.sendPort,
        debugName: 'harness log',
      );
      // Its port, or null if it ended first.
      final thread = await ready.future as SendPort;
      _done = done;
      _thread = thread;
      return true;
    } catch (e) {
      debugLogFailure('LogWriter.start failed: $e');
      return false;
    } finally {
      up.close();
    }
  }

  void add(LogWrite write) {
    final thread = _thread;
    if (thread == null) {
      write.run();
      return;
    }
    if (_done.count == _given) _behind = _full = false;
    thread.send(write);
    _given++;
  }

  /// Returns once what was handed over is written, or after [patience]; with
  /// more than [mostBehind] waiting, once there is room again or after
  /// [patienceAtQuit].
  void settle() {
    if (_thread == null) return;
    if (!_full && _given - _done.count > mostBehind) {
      _full = !_done.wait(_given - mostBehind, patienceAtQuit);
    }
    if (_behind) return;
    _behind = !_done.wait(_given, patience);
  }

  /// Returns once what was handed over is written, or after [patienceAtQuit]:
  /// for quitting, after which there is nothing left to write it. A write the
  /// disk still holds then holds the end too: the engine waits for the thread.
  void finish() {
    if (_thread != null) _done.wait(_given, patienceAtQuit);
  }

  /// Completes once what was handed over is written, holding nothing.
  Future<void> written() async {
    final thread = _thread;
    if (thread == null) return;
    final reached = ReceivePort();
    thread.send(reached.sendPort);
    await reached.first;
  }

  static void _write((SendPort, List<int>) start) {
    final (up, handles) = start;
    final done = _Done.of(handles);
    final waiting = <LogWrite>[];
    void writeAll() {
      final groups = LogWrite.grouped(waiting);
      waiting.clear();
      for (final group in groups) {
        try {
          LogWrite.runTogether(group);
        } catch (e) {
          // An error here would end the thread, and the app would wait for it.
          debugLogFailure('LogWriter failed: $e');
        }
        // One by one: the app may wait for the next, not for all of them.
        done.add(group.length);
      }
    }

    final work = RawReceivePort();
    work.handler = (Object message) {
      if (message is LogWrite) {
        // The timer comes after every message already here, so what gathered
        // behind a slow write goes to the disk in one.
        if (waiting.isEmpty) Timer.run(writeAll);
        waiting.add(message);
      } else if (message is SendPort) {
        Timer.run(() => message.send(null));
      }
    };
    up.send(work.sendPort);
  }
}

/// How many writes are done, in memory both threads see, and a way to wait for
/// the next: Dart itself has none that holds a thread. Never freed: there is
/// one for as long as the app runs.
final class _Done {
  _Done() : _count = calloc<Int64>(), _wake = _Wake.create();

  /// The other thread's view of the [handles] of one: a pointer itself cannot
  /// be sent.
  _Done.of(List<int> handles)
    : _count = Pointer.fromAddress(handles.first),
      _wake = _Wake.of(handles.sublist(1));

  final Pointer<Int64> _count;
  final _Wake _wake;

  List<int> get handles => [_count.address, ..._wake.handles];

  int get count => _count.value;

  void add(int writes) {
    _count.value += writes;
    _wake.signal();
  }

  /// Whether [count] reached [goal] before [limit] ran out.
  bool wait(int goal, Duration limit) {
    final since = Stopwatch()..start();
    while (count < goal) {
      final left = limit.inMilliseconds - since.elapsedMilliseconds;
      if (left <= 0) return false;
      _wake.wait(left);
    }
    return true;
  }
}

/// Wakes a waiting thread. A signal nobody waits for yet is kept, so none is
/// missed between looking at the count and waiting.
sealed class _Wake {
  static _Wake create() =>
      Platform.isWindows ? _EventWake.create() : _PipeWake.create();

  static _Wake of(List<int> handles) => Platform.isWindows
      ? _EventWake(handles.single)
      : _PipeWake(handles.first, handles.last);

  List<int> get handles;

  void signal();

  /// Until a signal, for [milliseconds] at most. May return early.
  void wait(int milliseconds);
}

/// macOS and Linux: a pipe, with `poll(2)` for the wait.
final class _PipeWake implements _Wake {
  _PipeWake(this._read, this._write);

  static _PipeWake create() => using((arena) {
    final ends = arena<Int>(2);
    if (_pipe(ends) != 0) throw const OSError('pipe failed');
    for (final end in [ends[0], ends[1]]) {
      // F_SETFD FD_CLOEXEC: no agent or command started later inherits it.
      _fcntl(end, 2, 1);
      // F_SETFL O_NONBLOCK: a full pipe wakes the waiter as well as one more
      // byte would, and must not hold the log's thread.
      _fcntl(end, 4, Platform.isMacOS ? 0x4 : 0x800);
    }
    return _PipeWake(ends[0], ends[1]);
  });

  static final _library = DynamicLibrary.process();
  static final _pipe = _library
      .lookupFunction<Int Function(Pointer<Int>), int Function(Pointer<Int>)>(
        'pipe',
      );
  static final _fcntl = _library
      .lookupFunction<
        Int Function(Int, Int, VarArgs<(Int,)>),
        int Function(int, int, int)
      >('fcntl');
  static final _poll = _library
      .lookupFunction<
        Int Function(Pointer<_PollFd>, UnsignedLong, Int),
        int Function(Pointer<_PollFd>, int, int)
      >('poll');
  static final _readBytes = _library
      .lookupFunction<
        IntPtr Function(Int, Pointer<Uint8>, UintPtr),
        int Function(int, Pointer<Uint8>, int)
      >('read');
  static final _writeBytes = _library
      .lookupFunction<
        IntPtr Function(Int, Pointer<Uint8>, UintPtr),
        int Function(int, Pointer<Uint8>, int)
      >('write');

  final int _read, _write;

  @override
  List<int> get handles => [_read, _write];

  @override
  void signal() => using((arena) => _writeBytes(_write, arena<Uint8>(), 1));

  @override
  void wait(int milliseconds) => using((arena) {
    final watched = arena<_PollFd>()
      ..ref.descriptor = _read
      ..ref.events = 1; // POLLIN
    _poll(watched, 1, milliseconds);
    _readBytes(_read, arena<Uint8>(256), 256);
  });
}

final class _PollFd extends Struct {
  @Int()
  external int descriptor;
  @Short()
  external int events;
  @Short()
  external int happened;
}

/// Windows: an event that resets itself once a wait has seen it.
final class _EventWake implements _Wake {
  _EventWake(this._event);

  static _EventWake create() {
    final event = _create(nullptr, 0, 0, nullptr);
    if (event == 0) throw const OSError('CreateEventW failed');
    return _EventWake(event);
  }

  static final _library = DynamicLibrary.open('kernel32.dll');
  static final _create = _library
      .lookupFunction<
        IntPtr Function(Pointer<Void>, Int32, Int32, Pointer<Utf16>),
        int Function(Pointer<Void>, int, int, Pointer<Utf16>)
      >('CreateEventW');
  static final _set = _library
      .lookupFunction<Int32 Function(IntPtr), int Function(int)>('SetEvent');
  static final _waitFor = _library
      .lookupFunction<Uint32 Function(IntPtr, Uint32), int Function(int, int)>(
        'WaitForSingleObject',
      );

  final int _event;

  @override
  List<int> get handles => [_event];

  @override
  void signal() => _set(_event);

  @override
  void wait(int milliseconds) => _waitFor(_event, milliseconds);
}
