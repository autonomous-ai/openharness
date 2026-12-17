/// The window tells this computer's devices each lock and unlock (#5553): one
/// `POST /` of `{"type":"lock"}` or `{"type":"unlock"}` to their listener (CLI
/// `services/devicesListener.ts`), over the socket the CLI's path rule names,
/// or on Windows over the pipe `devices.json` names. The socket is real here;
/// a Unix socket stands in for the pipe, as in test/trusted_pipe_test.dart.
library;

import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/posix_file_mode.dart';
import 'package:harness/devices/devices_lock.dart';
import 'package:harness/logging/app_log.dart';
import 'package:harness/ws/windows_pipe.dart';

import 'support/pipe_daemon.dart';

class _RecordedLog implements AppLog {
  final lines = <String>[];

  @override
  void record(
    AppLogLevel level,
    String category,
    String message, {
    Object? error,
    StackTrace? stackTrace,
  }) => lines.add('$category: $message');
}

/// The devices' listener as the CLI serves it, on a real socket: what it was
/// sent, and the status it answers.
class _Listener {
  _Listener._(this._server, this.status) {
    _server.listen((request) async {
      final body = await utf8.decodeStream(request);
      heard.add('${request.method} ${request.uri} $body');
      if (silent) return;
      request.response.statusCode = status;
      await request.response.close();
    });
  }

  static Future<_Listener> at(String path, {int status = 204}) async =>
      _Listener._(
        await HttpServer.bind(
          InternetAddress(path, type: InternetAddressType.unix),
          0,
        ),
        status,
      );

  final HttpServer _server;
  final int status;
  final heard = <String>[];

  /// Never answers, as a listener held up would not.
  bool silent = false;

  Future<void> close() => _server.close(force: true);
}

final _token = Uint8List.fromList(List.generate(32, (i) => 7 * i % 256));

String _hex(List<int> bytes) =>
    [for (final b in bytes) b.toRadixString(16).padLeft(2, '0')].join();

void main() {
  late Directory dir;
  late _RecordedLog log;
  final listeners = <_Listener>[];

  setUp(() async {
    // Socket paths are capped near 104 bytes; the default temp dir is longer.
    // mkdtemp makes it 0700, as the CLI keeps its data folder.
    dir = await Directory('/tmp').createTemp('hlock-');
    final previous = appLog;
    appLog = log = _RecordedLog();
    addTearDown(() => appLog = previous);
  });

  tearDown(() async {
    for (final listener in listeners) {
      await listener.close();
    }
    listeners.clear();
    await dir.delete(recursive: true);
  });

  group(
    'over the socket',
    () {
      String socket() => '${dir.path}/devices.sock';

      Future<_Listener> listen({int status = 204, int mode = 0x180}) async {
        final listener = await _Listener.at(socket(), status: status);
        listeners.add(listener);
        PosixFileMode.chmod(socket(), mode);
        return listener;
      }

      DevicesLockPoster poster({Duration bound = devicesLockBound}) =>
          DevicesLockPoster.socket(socket, bound: bound);

      test(
        'a lock and an unlock are each one POST / of the bare message',
        () async {
          final listener = await listen();
          expect(await poster().post(true), 'posted');
          expect(await poster().post(false), 'posted');
          expect(listener.heard, [
            'POST / {"type":"lock"}',
            'POST / {"type":"unlock"}',
          ]);
          expect(log.lines, [
            'devices: devices lock · posted',
            'devices: devices unlock · posted',
          ]);
        },
      );

      test(
        'an older CLI that knows no lock answers 404: logged, never thrown',
        () async {
          await listen(status: 404);
          expect(await poster().post(true), 'refused 404');
          expect(log.lines, ['devices: devices lock · refused 404']);
        },
      );

      test('no listener is no failure, only its line', () async {
        expect(await poster().post(true), 'no listener');
        // A socket left by a devices process that is gone: nobody accepts.
        // Moved aside while it closes, since dart:io removes its own on close.
        final gone = await RawServerSocket.bind(
          InternetAddress(socket(), type: InternetAddressType.unix),
          0,
        );
        PosixFileMode.chmod(socket(), 0x180);
        File(socket()).renameSync('${dir.path}/left');
        await gone.close();
        File('${dir.path}/left').renameSync(socket());
        expect(
          FileSystemEntity.typeSync(socket(), followLinks: false),
          FileSystemEntityType.unixDomainSock,
          reason: 'the stale socket this case is about',
        );
        expect(await poster().post(false), 'no listener');
        expect(log.lines, [
          'devices: devices lock · no listener',
          'devices: devices unlock · no listener',
        ]);
      });

      test('a socket others may reach is sent nothing', () async {
        final listener = await listen(mode: 0x1a4); // 0644
        expect(await poster().post(true), 'unproven');
        PosixFileMode.chmod(socket(), 0x190); // 0620: group may write
        expect(await poster().post(true), 'unproven');
        expect(listener.heard, isEmpty);
        expect(log.lines, [
          'devices: devices lock · unproven',
          'devices: devices lock · unproven',
        ]);
      });

      test('a folder others may write to is sent nothing', () async {
        final listener = await listen();
        // Another account could put a socket of its own in this one's place.
        PosixFileMode.chmod(dir.path, 0x1d0); // 0720
        expect(await poster().post(true), 'unproven');
        PosixFileMode.chmod(dir.path, 0x1c2); // 0702
        expect(await poster().post(true), 'unproven');
        expect(listener.heard, isEmpty);
      });

      test(
        'a socket this account may not connect to is not its devices\'',
        () async {
          // Another account's socket, owner only, which the kernel refuses at
          // the connect: this account's own with no permission at all stands in
          // for it, as no test can be another account.
          final listener = await listen(mode: 0);
          expect(await poster().post(true), 'unproven');
          expect(listener.heard, isEmpty);
          expect(log.lines, ['devices: devices lock · unproven']);
        },
      );

      test('a link to a private socket is not the socket', () async {
        final elsewhere = await Directory('/tmp').createTemp('hlock-');
        addTearDown(() => elsewhere.delete(recursive: true));
        final real = '${elsewhere.path}/devices.sock';
        final listener = await _Listener.at(real);
        listeners.add(listener);
        PosixFileMode.chmod(real, 0x180);
        Link(socket()).createSync(real);
        expect(await poster().post(true), 'unproven');
        expect(listener.heard, isEmpty);
      });

      test('an answer that never comes is given up within the bound', () async {
        final listener = await listen();
        listener.silent = true;
        final watch = Stopwatch()..start();
        final outcome = await poster(bound: const Duration(milliseconds: 200))
            .post(true);
        expect(outcome, 'failed · timeout');
        expect(watch.elapsed, lessThan(const Duration(seconds: 2)));
        expect(listener.heard, ['POST / {"type":"lock"}']);
        expect(log.lines, ['devices: devices lock · failed · timeout']);
      });

      test(
        'a connection closed with no answer fails with no errno to name',
        () async {
          final server = await ServerSocket.bind(
            InternetAddress(socket(), type: InternetAddressType.unix),
            0,
          );
          addTearDown(server.close);
          PosixFileMode.chmod(socket(), 0x180);
          server.listen((connection) {
            // Read the whole request, so the close is a clean end of it.
            final heard = <int>[];
            connection.listen((bytes) {
              heard.addAll(bytes);
              if (utf8.decode(heard).endsWith('{"type":"lock"}')) {
                connection.destroy();
              }
            });
          });
          expect(await poster().post(true), 'failed · error');
          expect(log.lines, ['devices: devices lock · failed · error']);
        },
      );

      test('this computer\'s poster finds devices.sock in the data folder, as the CLI names it', () async {
        final listener = await listen();
        final poster = DevicesLockPoster.forThisComputer(
          environment: {'ADAPTER_DATA_DIR': dir.path, 'HOME': dir.path},
        );
        expect(await poster.post(true), 'posted');
        expect(listener.heard, ['POST / {"type":"lock"}']);
      });
    },
    skip: Platform.isWindows
        ? 'Windows has no devices socket: it posts over the pipe'
        : false,
  );

  group(
    'over the pipe',
    () {
      final daemons = <PipeDaemon>[];
      tearDown(() async {
        for (final daemon in daemons) {
          await daemon.close();
        }
        daemons.clear();
      });

      /// The devices' record and token, as the CLI writes them
      /// (`devices/listenerPipe.ts`).
      Future<PipeDaemon> devices({bool lies = false}) async {
        final daemon = await PipeDaemon.pipe(dir, _token, lies: lies);
        daemons.add(daemon);
        File('${dir.path}/devices.json')
            .writeAsStringSync(jsonEncode({'pipe': daemon.path, 'pid': pid}));
        File('${dir.path}/devices-token')
            .writeAsStringSync('${_hex(_token)}\n');
        return daemon;
      }

      DevicesLockPoster poster({
        PipeDialer dial = dialStandIn,
        Duration bound = devicesLockBound,
      }) => DevicesLockPoster.pipe(
        () => dir.path,
        dial: dial,
        isWindows: false,
        bound: bound,
      );

      test(
        'proves the devices token and takes the answer that proves it back',
        () async {
          final daemon = await devices();
          expect(await poster().post(true), 'posted');
          expect(await poster().post(false), 'posted');
          // No status probe first: the listener answers only `POST /`.
          expect(daemon.hits, ['POST /', 'POST /']);
          expect(daemon.bodies, ['{"type":"lock"}', '{"type":"unlock"}']);
          expect(daemon.refused, isEmpty);
          expect(log.lines, [
            'devices: devices lock · posted',
            'devices: devices unlock · posted',
          ]);
        },
      );

      test('an answer without the proof counts for nothing', () async {
        await devices(lies: true);
        expect(await poster().post(true), 'unproven');
        expect(log.lines, ['devices: devices lock · unproven']);
      });

      test('no record, or a pipe that is gone, is no listener', () async {
        expect(await poster().post(true), 'no listener');
        final daemon = await devices();
        await daemon.close();
        expect(await poster().post(true), 'no listener');
      });

      test('an answer that never comes is given up within the bound', () async {
        final daemon = await devices();
        // The record's pipe, held by a listener that never answers.
        final path = daemon.path;
        await daemon.close();
        final listener = await _Listener.at(path);
        listeners.add(listener);
        listener.silent = true;
        final outcome = await poster(bound: const Duration(milliseconds: 200))
            .post(true);
        expect(outcome, 'failed · timeout');
        expect(listener.heard, ['POST / {"type":"lock"}']);
        expect(log.lines, ['devices: devices lock · failed · timeout']);
      });

      test('a failure names the Windows error, or what it was', () async {
        await devices();
        expect(
          await poster(dial: (path) async => throw PipeOpenFailed(path, 5))
              .post(true),
          'failed · error 5',
        );
        expect(
          await poster(dial: (path) async => throw PipeBusy(path)).post(false),
          'failed · busy',
        );
        expect(
          await poster(dial: (_) async => throw const PipeBroken()).post(true),
          'failed · broken',
        );
        expect(log.lines, [
          'devices: devices lock · failed · error 5',
          'devices: devices unlock · failed · busy',
          'devices: devices lock · failed · broken',
        ]);
      });
    },
    skip: Platform.isWindows
        ? 'Unix sockets stand in for the pipe off Windows; Windows runs the real one'
        : false,
  );
}
