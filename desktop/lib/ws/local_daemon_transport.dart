import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:dio/io.dart';

import '../core/harness_home.dart';
import '../core/runtime_platform.dart';
import '../core/test_run.dart';
import 'daemon_pipe_record.dart';
import 'trusted_pipe.dart';
import 'windows_pipe.dart';

import 'package:cryptography/dart.dart';

/// The daemon's Unix socket, beside its loopback port (CLI `lib/localSocket.ts`).
///
/// The loopback port takes requests from any process on this computer, any
/// user's; the socket file is 0600 in a 0700 directory, so only this user's
/// processes can open it. The app uses it for both REST and the local
/// WebSocket, and never falls back to the port while a socket can exist: any
/// account can bind that port once it is free, after a reboot until this user
/// logs in or during a restart, and would hear the credential and the request
/// (audit H1, docs/security/2026-11-02-team-account-boundary.md). With the
/// socket missing, the daemon is down. The port remains only where neither the
/// data folder nor the home folder is short enough to hold a socket.
///
/// There is one socket per control port, `daemon-<port>.sock`, named for the
/// port the app would otherwise dial: the socket and the fallback always lead
/// to the same daemon, even with a second one on another port.
String daemonSocketName(int port) => 'daemon-$port.sock';

/// The daemon opens no socket path longer than this (`sockaddr_un.sun_path`
/// is 104 bytes on macOS, less the daemon's staging suffix), so neither does
/// the app look for one.
const _maxSocketPathBytes = 96;

/// Where the socket of the daemon on [port] would be —
/// `$ADAPTER_DATA_DIR/daemon-<port>.sock`, by default
/// `cli/data/daemon-<port>.sock` in Harness's data root — or null where there
/// is none ([defaultSocketPath]).
String? defaultDaemonSocketPath(
  int port, {
  Map<String, String>? environment,
  bool? isWindows,
  HomeLook? look,
}) => defaultSocketPath(
  daemonSocketName(port),
  environment: environment,
  isWindows: isWindows,
  look: look,
);

/// Where the socket [name] in the daemon's data folder would be, by the CLI's
/// rule (`lib/localSocket.ts` `socketPathIn`): the daemon's own, or the
/// devices' `devices.sock` (`devices/listenerPath.ts`). Null where there is
/// none (Windows, or a home too long as well). [look] is for tests: both
/// folders' roots, whether it is Linux and `XDG_RUNTIME_DIR` are found by it,
/// this computer's by default.
String? defaultSocketPath(
  String name, {
  Map<String, String>? environment,
  bool? isWindows,
  HomeLook? look,
}) {
  if (isWindows ?? Platform.isWindows) return null;
  // One answer per folder for both folders, so they never come from two
  // layouts while Harness's folder moves.
  final rule = (look ?? platformHomeLook(environment: environment))
      .remembered();
  final dataDir = defaultDaemonDataDir(
    environment: environment,
    isWindows: isWindows,
    look: rule,
  );
  if (dataDir == null) return null;
  final path = '$dataDir/$name';
  if (utf8.encode(path).length <= _maxSocketPathBytes) return path;
  // Too long to hold a socket: its sockets are in a short folder named by the
  // folder's hash (CLI `lib/localSocket.ts` `socketPathIn`): on Linux under
  // XDG_RUNTIME_DIR while that is the account's own, else in the state root.
  // No HOME: the empty path has no socket, so this reads as the daemon being
  // down, never as a place with no socket at all, which would allow the port.
  final home = (environment ?? RuntimePlatform.environment)['HOME'] ?? '';
  final hash = const DartSha256().hashSync(utf8.encode(dataDir)).bytes;
  final hex = hash
      .take(8)
      .map((b) => b.toRadixString(16).padLeft(2, '0'))
      .join();
  // Its trailing slashes go, as the CLI's `join` drops them.
  final runtime = rule.environment['XDG_RUNTIME_DIR']?.replaceFirst(
    RegExp(r'/+$'),
    '',
  );
  final sockets = rule.linux && runtime != null && _ownPrivateFolder(runtime)
      ? '$runtime/harness'
      : HarnessHome.of(
          home,
          join: separatorJoin('/'),
          look: rule,
        ).path(HarnessEntry.s);
  final short = '$sockets/$hex/$name';
  return utf8.encode(short).length <= _maxSocketPathBytes ? short : null;
}

/// Whether [path] is absolute and names a folder itself (no link) of mode
/// exactly 0700 that this process can enter. dart:io shows no owner, but only
/// the owner (or root) can enter a 0700 folder, so that stands for the CLI's
/// "owned by this account".
bool _ownPrivateFolder(String path) {
  if (!path.startsWith('/')) return false;
  if (FileSystemEntity.typeSync(path, followLinks: false) !=
      FileSystemEntityType.directory) {
    return false;
  }
  if (FileStat.statSync(path).mode & 0xfff != 0x1c0) return false;
  return FileStat.statSync('$path/.').type != FileSystemEntityType.notFound;
}

/// The header a call to the daemon's loopback PORT carries its local
/// credential in (CLI `lib/localCredential.ts`).
const daemonCredentialHeader = 'X-Harness-Local';

/// The daemon's local credential: its `hook-credential` file, 0600 and this
/// user's, in [defaultDaemonDataDir]. The loopback port takes any OS user's
/// process — another account's harness running as its own user on this
/// computer included — so a call over the port shows it, in the one case with
/// no socket; the socket needs none. Null where it cannot be read.
String? readDaemonCredential({Map<String, String>? environment}) {
  final dataDir = defaultDaemonDataDir(environment: environment);
  if (dataDir == null) return null;
  try {
    final value = File('$dataDir/hook-credential').readAsStringSync().trim();
    return RegExp(r'^[A-Za-z0-9_-]{43}$').hasMatch(value) ? value : null;
  } on FileSystemException {
    return null;
  }
}

/// An [HttpClient] whose every connection goes to the socket at [path],
/// whatever host the URL names. No proxy: one from `http_proxy` would turn the
/// request line into an absolute URL, which the daemon refuses (#5605).
HttpClient unixHttpClient(String path) => HttpClient()
  ..findProxy = ((_) => 'DIRECT')
  ..connectionFactory = (uri, proxyHost, proxyPort) => Socket.startConnect(
    InternetAddress(path, type: InternetAddressType.unix),
    0,
  );

/// An [HttpClient] for the daemon's loopback port. Dart takes `http_proxy`
/// for loopback too, which would send the request and its local credential to
/// the proxy (#5605); any other host keeps the environment's proxy.
HttpClient loopbackHttpClient() => HttpClient()
  ..findProxy = (uri) =>
      uri.host == 'localhost' ||
          (InternetAddress.tryParse(uri.host)?.isLoopback ?? false)
      ? 'DIRECT'
      : HttpClient.findProxyFromEnvironment(uri);

/// Which way the app currently reaches the daemon. One instance is shared by
/// discovery, REST and the local WebSocket so they agree.
class LocalDaemonTransport {
  LocalDaemonTransport({
    this._candidate,
    this.trustedPipe,
    this.recordedPort,
    this.credential,
  });

  /// The transport to the daemon at [daemonBase] (the loopback address the app
  /// would otherwise dial): the socket named for its port, the Windows pipe
  /// for all local routes, and the credential for non-Windows loopback TCP. Under `flutter
  /// test`, no real daemon transport or credential is reached.
  factory LocalDaemonTransport.detect(Uri daemonBase) => LocalDaemonTransport(
    candidate: kUnderTest
        ? null
        : () => defaultDaemonSocketPath(daemonBase.port),
    trustedPipe: kUnderTest || !Platform.isWindows
        ? null
        : TrustedPipe.forPort(daemonBase.port),
    recordedPort: kUnderTest || !Platform.isWindows
        ? null
        : () {
            final dataDir = defaultDaemonDataDir();
            return dataDir == null
                ? null
                : readDaemonTcpPort(dataDir: dataDir, port: daemonBase.port);
          },
    credential: kUnderTest ? null : readDaemonCredential,
  );

  final String? Function()? _candidate;

  /// Where the socket would be, or null when this app never uses one. Found
  /// again at each use: Harness's folder may move while the app runs.
  String? get candidate => _candidate?.call();

  /// Windows: the daemon's authenticated pipe (CLI `listenAuthenticated`),
  /// which carries all local REST and WebSocket traffic. The window connection
  /// also carries `daemon_*` frames there. Null elsewhere.
  final TrustedPipe? trustedPipe;

  /// Whether the last Windows pipe request failed its proof or connection.
  bool get trustedRoutesUnavailable => trustedPipe?.unavailable ?? false;

  /// Windows: reads the loopback port the daemon actually bound from its
  /// record ([readDaemonTcpPort]). Null elsewhere, where the socket named for
  /// the configured port leads to this user's daemon whatever port it bound.
  /// Another OS user's daemon may hold the configured port; this user's daemon
  /// then binds another and records it (CLI `hookServer.ts`,
  /// `allowPortFallback`), and the CLI's own clients read it the same way
  /// (`savedDaemonPort`).
  final int? Function()? recordedPort;

  int? _tcpPort;

  /// [daemonBase] on the port discovery last read from the daemon's record
  /// ([refreshTcpBase]), or [daemonBase] itself.
  Uri tcpBase(Uri daemonBase) {
    final port = _tcpPort;
    return port == null || port == daemonBase.port
        ? daemonBase
        : daemonBase.replace(port: port);
  }

  /// Reads the daemon's record again and returns the loopback address to ask,
  /// as [tcpBase] then gives it. Discovery calls it before each loopback
  /// probe, so a daemon that restarted on another port is followed. Null on
  /// Windows while the daemon has recorded no port: the configured port may be
  /// another user's daemon then, so nothing is asked there.
  Uri? refreshTcpBase(Uri daemonBase) {
    final read = recordedPort;
    if (read == null) return daemonBase;
    final port = read();
    if (port == null) return null;
    _tcpPort = port;
    return tcpBase(daemonBase);
  }

  /// Reads the daemon's local credential, or null when this app never shows
  /// one (tests).
  final String? Function()? credential;

  /// Whether this app may ask the daemon's loopback port at all: not where a
  /// socket can exist, since whoever holds the port is not known to be the
  /// daemon.
  bool get portAllowed => candidate == null;

  /// The credential for loopback TCP where no socket can exist. Windows never
  /// sends it to a port, since a stale record can name a port another process
  /// now owns.
  Map<String, String> tcpHeaders() {
    // A stale Windows daemon record can name a port another process now owns.
    // Never show the credential to a TCP listener when a private pipe is used.
    if (Platform.isWindows || trustedPipe != null || !portAllowed) {
      return const {};
    }
    final value = credential?.call();
    return value == null ? const {} : {daemonCredentialHeader: value};
  }

  String? _active;

  /// The socket to use now, or null for the loopback port. Set by discovery
  /// once the daemon answered over it; dropped when a connection to it fails.
  String? get socketPath => _active;

  /// Whether a socket file is there to try.
  bool get socketPresent {
    final path = candidate;
    return path != null &&
        FileSystemEntity.typeSync(path, followLinks: false) ==
            FileSystemEntityType.unixDomainSock;
  }

  void useSocket() => _active = candidate;

  void useTcp() => _active = null;
}

/// Whether [error] means nothing could be reached — as opposed to a daemon
/// that answered badly, which a retry elsewhere would not fix.
bool isConnectionFailure(Object error) {
  if (error is SocketException) return true;
  if (error is DioException) {
    return error.type == DioExceptionType.connectionError ||
        error.type == DioExceptionType.connectionTimeout ||
        error.error is SocketException;
  }
  return false;
}

/// Whether the daemon never got the request that failed with [error]: nothing was reached to give it to.
/// False when it may have it and was cut off, or did not answer in time.
bool neverReachedDaemon(DioException error) =>
    error.type == DioExceptionType.connectionTimeout ||
    error.type == DioExceptionType.connectionError &&
        switch (error.error) {
          null ||
          SocketException() ||
          PipeRecordMissing() ||
          PipeAbsent() ||
          PipeBusy() ||
          PipeOpenFailed() ||
          PipeUnproven() => true,
          _ => false,
        };

/// Sends Windows daemon REST over its authenticated pipe. Elsewhere it uses
/// the Unix socket, and the loopback port only where no socket can exist.
class LocalDaemonHttpAdapter implements HttpClientAdapter {
  LocalDaemonHttpAdapter(this.transport, {required this.daemonBase});

  final LocalDaemonTransport transport;

  /// The daemon's loopback address. Only requests to it take the socket; one
  /// the same client sends anywhere else (a loopback override for another
  /// local service) goes where its URL says.
  final Uri daemonBase;
  final IOHttpClientAdapter _tcp = IOHttpClientAdapter(
    createHttpClient: loopbackHttpClient,
  );
  IOHttpClientAdapter? _unix;
  String? _unixPath;

  IOHttpClientAdapter _unixFor(String path) {
    if (_unix == null || _unixPath != path) {
      _unix?.close(force: true);
      _unixPath = path;
      _unix = IOHttpClientAdapter(createHttpClient: () => unixHttpClient(path));
    }
    return _unix!;
  }

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    final path = transport.socketPath;
    final uri = options.uri;
    final toDaemon =
        uri.scheme == daemonBase.scheme &&
        uri.host == daemonBase.host &&
        uri.port == daemonBase.port;
    final pipe = transport.trustedPipe;
    if (pipe != null && toDaemon) {
      return _overPipe(pipe, options, requestStream);
    }
    // Over the port, the daemon wants its local credential.
    Future<ResponseBody> overPort([Object? cause]) {
      if (toDaemon && !transport.portAllowed) {
        throw DioException.connectionError(
          requestOptions: options,
          reason: 'The local daemon socket is not available',
          error: cause,
        );
      }
      if (toDaemon) options.headers.addAll(transport.tcpHeaders());
      return _tcp.fetch(
        toDaemon ? _onTcpPort(options) : options,
        requestStream,
        cancelFuture,
      );
    }

    if (path == null || !toDaemon) return overPort();
    try {
      return await _unixFor(path).fetch(options, requestStream, cancelFuture);
    } catch (error) {
      // The socket could not be opened, or its file is gone: the daemon
      // stopped, and a kept-alive connection to it may break as anything (a
      // reset is an HttpException, not a SocketException). Any other failure
      // is the daemon's answer. Discovery will find the socket again later;
      // this request fails as a daemon that is down.
      if (!isConnectionFailure(error) && transport.socketPresent) rethrow;
      transport.useTcp();
      final cause = switch (error) {
        // Not wrapped, so not from connecting: cut off while the request was written. Its own words
        // name the socket's path.
        SocketException() => const HttpException(
          'Connection closed while the request was sent',
        ),
        DioException(:final error?) => error,
        _ => error,
      };
      // One that never reached the daemon has no more to say, and would name the socket's path.
      return overPort(isConnectionFailure(cause) ? null : cause);
    }
  }

  /// [options] aimed at the loopback port the daemon recorded, when that is
  /// not [daemonBase]'s ([LocalDaemonTransport.tcpBase]; Windows only).
  RequestOptions _onTcpPort(RequestOptions options) {
    final port = transport.tcpBase(daemonBase).port;
    final uri = options.uri;
    if (port == uri.port) return options;
    // The whole address goes in the path: Dio then ignores baseUrl, and the
    // query is already part of it.
    return options.copyWith(
      path: uri.replace(port: port).toString(),
      queryParameters: <String, dynamic>{},
    );
  }

  /// A local Windows request over the daemon's proven pipe. No proven pipe is
  /// a connection error, so the caller can retry when the daemon returns.
  Future<ResponseBody> _overPipe(
    TrustedPipe pipe,
    RequestOptions options,
    Stream<Uint8List>? requestStream,
  ) async {
    final body = BytesBuilder(copy: false);
    if (requestStream != null) {
      await for (final chunk in requestStream) {
        body.add(chunk);
      }
    }
    final headers = <String, String>{
      for (final MapEntry(:key, :value) in options.headers.entries)
        if (value != null && key.toLowerCase() != 'content-length')
          key.toLowerCase(): '$value',
    };
    final uri = options.uri;
    try {
      final answer = await pipe.request(
        options.method,
        uri.hasQuery ? '${uri.path}?${uri.query}' : uri.path,
        headers: headers,
        body: body.takeBytes(),
        timeout: options.receiveTimeout,
      );
      return ResponseBody.fromBytes(
        answer.body,
        answer.status,
        headers: answer.headers,
      );
    } on PipeFailure catch (failure) {
      throw DioException.connectionError(
        requestOptions: options,
        reason: failure.message,
        error: failure,
      );
    }
  }

  @override
  void close({bool force = false}) {
    _tcp.close(force: force);
    _unix?.close(force: force);
  }
}
