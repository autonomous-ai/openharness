import 'dart:async';
import 'dart:convert';
import 'dart:io';

import '../core/session_lock.dart';
import '../core/sleep_aware.dart';
import '../logging/app_log.dart';
import '../state/dial_status.dart';
import '../ws/daemon_pipe_record.dart';
import '../ws/local_daemon_transport.dart';
import '../ws/trusted_pipe.dart';
import '../ws/windows_pipe.dart';

/// How long one post may take: the bound the CLI's own clients give the
/// devices (`tellDevices`, CLI `devices/listenerClient.ts`), and the listener's
/// own deadline. Over the socket it is counted in awake time, so a lid closed
/// at the lock does not spend it; the Windows pipe keeps [TrustedPipe]'s own
/// bound, a wall-clock [Future.timeout].
const devicesLockBound = Duration(seconds: 2);

/// How long a post that failed waits for its one more try, in awake time.
const devicesLockRetry = Duration(seconds: 2);

/// In the daemon's data folder: the devices' socket, and on Windows their
/// pipe's record and token (CLI `devices/listenerPath.ts`,
/// `devices/listenerPipe.ts`).
const _devicesSocket = 'devices.sock';
const _devicesRecord = 'devices.json';
const _devicesToken = 'devices-token';

/// Any address does: every request goes to the socket or the pipe.
final _listener = Uri.parse('http://devices.invalid/');

/// ENOENT, and ECONNREFUSED as this system numbers it: nothing listens there.
final _nothingListens = {2, Platform.isLinux ? 111 : 61};

/// EACCES: a socket this account may not connect to is another account's.
const _notOurs = 13;

/// Tells this computer's devices that it locked or unlocked (#5553), so a
/// Harness Pro's glass goes dark at the lock and lights at the unlock: one
/// `POST /` of `{"type":"lock"}` or `{"type":"unlock"}` to their own listener
/// (CLI `services/devicesListener.ts` `lockHandler`, `unlockHandler`), which
/// answers 204, its answer read to the end.
///
/// One log line a post, in fixed words with no path or id: `devices lock ·`
/// then `posted`, `no listener`, `unproven` (not this account's devices),
/// `refused <status>` (404: a CLI older than the lock), or `failed ·` then
/// `timeout`, `error <errno>` or `error` (no errno), as the CLI's `askDevices`
/// names its own. The poster never retries; [DevicesLockReporter] decides what
/// is tried again.
class DevicesLockPoster {
  /// Over the socket at [path], found again for each post. Nothing is sent to
  /// a socket that is not what the CLI makes, as its own clients check before
  /// a byte goes (`socketIsPrivate`, CLI `lib/localTransport.ts`).
  DevicesLockPoster.socket(
    String? Function() path, {
    Duration bound = devicesLockBound,
  }) : _send = ((body) => _overSocket(path(), body, bound));

  /// Over the pipe `devices.json` in [dataDir] names, read again for each
  /// post, each request proving `devices-token` and each answer taken only
  /// when it proves it back ([TrustedPipe]). [dial] and [isWindows] are for
  /// tests: a Unix socket stands in for the pipe there.
  ///
  /// Unlike the CLI's clients (`devices/listenerPipe.ts`), it does not first
  /// prove the record's pid alive: the answer's token proof is the check. So
  /// after a core crash leaves `devices.json` behind, another account that
  /// takes the old pipe name could hear `{"type":"lock"}` before the proof
  /// fails, logged `unproven`; a lock or unlock is all it hears.
  DevicesLockPoster.pipe(
    String? Function() dataDir, {
    PipeDialer? dial,
    bool? isWindows,
    Duration bound = devicesLockBound,
  }) : _send = _overPipe(
         TrustedPipe(
           lookup: () {
             final folder = dataDir();
             return folder == null
                 ? null
                 : readPipeRecord(
                     dataDir: folder,
                     record: _devicesRecord,
                     token: _devicesToken,
                     isWindows: isWindows,
                   );
           },
           dial: dial,
           timeout: bound,
         ),
       );

  /// This computer's devices: their pipe on Windows, else their socket in the
  /// daemon's data folder by the CLI's path rule ([defaultSocketPath]).
  /// [environment] is for tests.
  factory DevicesLockPoster.forThisComputer({
    Map<String, String>? environment,
  }) => Platform.isWindows
      ? DevicesLockPoster.pipe(
          () => defaultDaemonDataDir(environment: environment),
        )
      : DevicesLockPoster.socket(
          () => defaultSocketPath(_devicesSocket, environment: environment),
        );

  final Future<String> Function(List<int> body) _send;

  /// Posts [locked] and says what became of it, in its log line's words.
  /// Never throws.
  Future<String> post(bool locked) async {
    final word = locked ? 'lock' : 'unlock';
    String outcome;
    try {
      outcome = await _send(utf8.encode('{"type":"$word"}'));
    } catch (error) {
      outcome = _failed(error);
    }
    appLog.info('devices', 'devices $word · $outcome');
    return outcome;
  }
}

Future<String> _overSocket(String? path, List<int> body, Duration bound) async {
  // No path: the data folder and the home are both too long for a socket, so
  // the devices have none to listen on either.
  if (path == null) return 'no listener';
  final type = FileSystemEntity.typeSync(path, followLinks: false);
  if (type == FileSystemEntityType.notFound) return 'no listener';
  if (type != FileSystemEntityType.unixDomainSock || !_private(path)) {
    return 'unproven';
  }
  final client = unixHttpClient(path);
  try {
    return await awakeTimeout(
      _exchange(client, body),
      bound,
      onTimeout: () => 'failed · timeout',
    );
  } on SocketException catch (error) {
    final code = error.osError?.errorCode;
    if (_nothingListens.contains(code)) return 'no listener';
    if (code == _notOurs) return 'unproven';
    rethrow;
  } finally {
    // Also ends an exchange the bound gave up on.
    client.close(force: true);
  }
}

Future<String> _exchange(HttpClient client, List<int> body) async {
  final request = await client.postUrl(_listener);
  request.contentLength = body.length;
  request.add(body);
  final answer = await request.close();
  // Read to its end: an answer left unread holds its connection, and the
  // listener takes only 16.
  await answer.drain<void>();
  return _outcome(answer.statusCode);
}

String _outcome(int status) =>
    status >= 200 && status < 300 ? 'posted' : 'refused $status';

/// Whether the socket at [path] is what the devices make, as the CLI's
/// clients check (`socketIsPrivate`): in a real folder that no group or other
/// may write to, where no other account can put a socket in its place, and
/// with no group or other permission itself. dart:io shows no owner, but with
/// none of those only its owner (or root) may connect to it, and the kernel
/// checks that at the connect itself, before a byte goes: another account's
/// is EACCES. Nor does it show a macOS ACL that lets another account write to
/// the folder. What it cannot see is left to the kernel: the most that could
/// leak is the lock state, and only if the data path resolves into a folder
/// another account controls.
bool _private(String path) {
  final folder = File(path).parent.path;
  if (FileSystemEntity.typeSync(folder, followLinks: false) !=
      FileSystemEntityType.directory) {
    return false;
  }
  // 0o022 and 0o077.
  return FileStat.statSync(folder).mode & 0x12 == 0 &&
      FileStat.statSync(path).mode & 0x3f == 0;
}

Future<String> Function(List<int> body) _overPipe(TrustedPipe pipe) =>
    (body) async {
      try {
        // No status probe first: the listener answers only `POST /`, and a
        // lock or unlock is nothing a squatter may not hear. Its answer must
        // still prove the token.
        final answer = await pipe.request(
          'POST',
          '/',
          body: body,
          proveFirst: false,
        );
        return _outcome(answer.status);
      } on PipeRecordMissing {
        return 'no listener';
      } on PipeAbsent {
        return 'no listener';
      } on PipeUnproven {
        return 'unproven';
      }
    };

/// A post that failed, in fixed words that carry nothing of the error's
/// message: no answer in time, a pipe that stayed busy or was closed, or the
/// system's error number where there is one.
String _failed(Object error) => switch (error) {
  PipeTimedOut() => 'failed · timeout',
  PipeBusy() => 'failed · busy',
  PipeBroken() => 'failed · broken',
  PipeOpenFailed(:final code) ||
  PipeIoFailed(:final code) => 'failed · error $code',
  SocketException(:final osError?) => 'failed · error ${osError.errorCode}',
  _ => 'failed · error',
};

/// Keeps this computer's devices told whether it is locked (#5553): each lock
/// and unlock as it comes, the state at start, and the state again whenever a
/// devices process newly listens ([DialStatus.listening] turning on), since
/// one that started after the last post has heard nothing. That is also why a
/// post that found no listener is never retried.
///
/// A post that failed, or that the listener refused as busy (429) or broken
/// (5xx), is tried once more [devicesLockRetry] later: the devices may be
/// listening and would otherwise keep the older word until the next change.
/// A newer state goes instead, at once.
///
/// One post at a time: two on their own connections could cross and leave the
/// devices with the older word. A change meanwhile waits for its end, and only
/// the latest state is posted then.
class DevicesLockReporter {
  DevicesLockReporter({
    required this._source,
    required this._poster,
    required this._dial,
    required this._onChanged,
  });

  final SessionLock _source;
  final DevicesLockPoster _poster;
  final DialState _dial;
  final void Function(bool) _onChanged;
  StreamSubscription<bool>? _changes;

  /// The state as last heard; null until the runner has said.
  bool? _locked;
  bool _listening = false;
  bool _posting = false;
  bool _again = false;
  bool _stopped = false;

  /// The one more try of a post that failed, while it waits.
  Timer? _retry;

  void start() {
    _listening = _dial.status.listening;
    _dial.addListener(_dialChanged);
    _changes = _source.changes.listen(_changed);
    unawaited(
      _source.locked().then((locked) {
        // A change heard meanwhile is newer than this answer.
        if (locked != null && _locked == null) _changed(locked);
      }),
    );
  }

  void dispose() {
    _stopped = true;
    _retry?.cancel();
    _dial.removeListener(_dialChanged);
    unawaited(_changes?.cancel());
  }

  void _changed(bool locked) {
    if (_stopped) return;
    _locked = locked;
    _onChanged(locked);
    _post();
  }

  void _dialChanged() {
    final listening = _dial.status.listening;
    final opened = listening && !_listening;
    _listening = listening;
    if (opened && _locked != null) _post();
  }

  void _post({bool retry = false}) {
    // What is posted now is the state a waiting retry would post, or newer.
    _retry?.cancel();
    _retry = null;
    if (_posting) {
      _again = true;
      return;
    }
    _posting = true;
    unawaited(
      _poster.post(_locked!).then((outcome) {
        _posting = false;
        if (_stopped) return;
        if (_again) {
          _again = false;
          _post();
        } else if (!retry && _worthRetry(outcome)) {
          _retry = SleepAwareTimer(devicesLockRetry, () => _post(retry: true));
        }
      }),
    );
  }
}

/// Whether a post may go through on a second try: it failed (no answer in
/// time, a broken connection) or the listener was busy (429) or broken (5xx).
/// Not no listener or unproven, nor a refusal the same post would get again.
bool _worthRetry(String outcome) {
  if (outcome.startsWith('failed')) return true;
  if (!outcome.startsWith('refused ')) return false;
  final status = int.tryParse(outcome.substring('refused '.length));
  return status != null && (status == 429 || status >= 500 && status < 600);
}
