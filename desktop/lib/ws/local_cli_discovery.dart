import '../core/home_dir.dart';

import 'dart:async';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:dio/io.dart';
import 'package:flutter/foundation.dart';

import '../core/other_copies.dart';
import '../core/serial_port_lease.dart';
import '../core/uninstall_marker.dart';
import '../core/config.dart';
import '../core/harness_cli_runner.dart';
import '../core/harness_home.dart';
import '../core/models.dart';
import '../core/runtime_platform.dart';
import 'daemon_node.dart';
import 'local_daemon_transport.dart';

const localWsProtocolVersion = 1;
const localTerminalProtocolVersion = 3;

class LocalCliEndpoint {
  final String computerId;
  final Uri wsUri;
  final int protocolVersion;
  final int terminalProtocolVersion;

  /// The machine this daemon serves, as the daemon itself says (`/api/status.machineId`) — the id
  /// its local WS answers `machine_select` for. Null from a daemon too old to report one.
  ///
  /// This is what lets the app stand up "this computer" with no backend: a machine row built from
  /// it attaches over the loopback exactly like one the backend listed.
  final String? machineId;

  /// Whether the daemon currently holds its socket to the backend. NOT part of readiness: a daemon
  /// with no backend still serves every agent on this computer, and that is most of what the app
  /// does. False means remote machines and the profile are unavailable for now, nothing more.
  final bool backendOnline;

  /// Whether this computer is signed in to an account, as the daemon reads its sign-in right now
  /// (`/api/status.signedIn`); null from a daemon too old to say. A sign-in or sign-out made somewhere
  /// else on this computer — hn, a terminal — shows here first (AppNotifier `_followDaemonAccount`).
  final bool? signedIn;

  /// Older daemons report local working folders in status before they support
  /// project metadata in agent frames. This snapshot never describes a peer.
  final Map<String, AgentProject> agentProjects;

  /// The daemon's Unix socket when it answered there, or null when it answered
  /// on the loopback port. [wsUri] names the same endpoint either way.
  final String? socketPath;

  /// The daemon is still on its first scan for agents (`discoveryReady: false`). NOT part of
  /// readiness, for the same reason [backendOnline] is not: its socket already serves every agent it
  /// knows, restored tiles wait as intent and attach as each agent's `agent_synced` arrives, so
  /// holding the app on "Starting local service…" for the scan only made the window late (owner,
  /// 2026-10-01; measured 2–2.5 s of a cold start). The next probe clears it.
  final bool scanning;

  /// The Node the daemon runs on; null from a daemon too old to report it.
  final DaemonNode? node;

  const LocalCliEndpoint({
    required this.computerId,
    required this.wsUri,
    required this.protocolVersion,
    required this.terminalProtocolVersion,
    this.machineId,
    this.backendOnline = true,
    this.signedIn,
    this.agentProjects = const {},
    this.socketPath,
    this.scanning = false,
    this.node,
  });
}

/// Reads the stable identity shared by the Harness CLI and backend machine record.
class LocalMachineIdentity {
  /// The file to read, else the one the rule finds at each read.
  final File? computerIdFile;
  final Map<String, String> environment;

  /// For tests; null is this computer's.
  final HomeLook? look;

  LocalMachineIdentity({
    this.computerIdFile,
    Map<String, String>? environment,
    this.look,
  }) : environment = environment ?? RuntimePlatform.environment;

  static String defaultComputerIdPath({
    Map<String, String>? environment,
    HomeLook? look,
  }) => HarnessHome.of(
    homeDir(environment: environment),
    look: look ?? platformHomeLook(environment: environment),
  ).path(HarnessEntry.computerId);

  Future<String?> computerId() async {
    final pinned = _normalizeComputerId(environment['ADAPTER_COMPUTER_ID']);
    if (pinned != null) return pinned;
    try {
      // Found again at each read: the move takes `~/.harness` to the data
      // root while the app runs, and the old file goes with it.
      final file =
          computerIdFile ??
          File(defaultComputerIdPath(environment: environment, look: look));
      final id = (await file.readAsString()).trim();
      return _normalizeComputerId(id);
    } catch (_) {
      return null;
    }
  }
}

/// Discovers only the CLI bound to the fixed loopback address. The response
/// advertises capabilities but never contains the machine API key.
/// Starts the owned CLI directly. Finder does not need a shell/PATH in order
/// to locate the managed Node runtime and CLI bundle.
///
/// A non-zero exit is a FAILED spawn and must read as one: the CLI exits 1
/// when it could not start (a port clash, a spawn lock it gave up waiting on)
/// and 0 for every "fine, nothing to do" (already running, still connecting,
/// busy elsewhere) — which is exactly the signal the supervisor's backoff
/// wants. It used to swallow the code, so a `harness start` that failed
/// outright looked like one that worked.
Future<void> runHarnessStart(HarnessCliRunner runner) async {
  final result = await runner.run(['start']);
  if (result.exitCode != 0) {
    throw ProcessException(
      'harness',
      const ['start'],
      '${result.stderr}'.trim().isEmpty
          ? '${result.stdout}'.trim()
          : '${result.stderr}'.trim(),
      result.exitCode,
    );
  }
}

Future<void> _defaultSpawnCommand() => runHarnessStart(HarnessCliRunner());

Future<void> _defaultStopCommand() async {
  await HarnessCliRunner().run(['stop']);
}

/// The wall-clock window in which the supervisor may spawn `harness start`: seconds :10–:20 of
/// every minute. The CLI's own updater ticks at :45 (`ADAPTER_UPDATE_SLOT_SEC` in the harness CLI's
/// `config/env.ts`), so a spawn and an update handoff — both of which take the daemon's spawn lock —
/// never land in the same second, and neither burns its lock wait on the other. The window is wide
/// enough that a 5s probe cadence always gets a tick inside it, and ends 25s before the update slot.
bool inSpawnSlot(DateTime now, {int second = 15, int window = 10}) =>
    now.second >= second - window ~/ 2 && now.second < second + window ~/ 2;

/// What one look at the daemon's control port found.
///
/// THREE answers, not two, and the middle one is the point. A port that
/// nobody answers on means the daemon is down and spawning it is the fix. A
/// port that answers but is not yet ready — a daemon that just came up after
/// a self-update and has not finished its backend handshake, or one still
/// scanning for agents — means a daemon is RUNNING, and spawning another can
/// only fail on the port it already holds. Collapsing the two into "not
/// ready" had the supervisor re-running `harness start` every few seconds
/// for the whole length of every update, and the boot path calling a daemon
/// that was busy connecting "did not start".
enum LocalCliProbeState { down, notReady, ready }

class LocalCliProbe {
  final LocalCliProbeState state;

  /// Non-null exactly when [state] is [LocalCliProbeState.ready].
  final LocalCliEndpoint? endpoint;

  /// Why it is not ready, for a log line or an error strip. Null when ready.
  final String? reason;

  /// What the daemon said about itself, when it answered at all.
  final int? pid;
  final String? version;

  const LocalCliProbe._({
    required this.state,
    this.endpoint,
    this.reason,
    this.pid,
    this.version,
  });

  const LocalCliProbe.down(String reason)
    : this._(state: LocalCliProbeState.down, reason: reason);

  const LocalCliProbe.notReady(String reason, {int? pid, String? version})
    : this._(
        state: LocalCliProbeState.notReady,
        reason: reason,
        pid: pid,
        version: version,
      );

  const LocalCliProbe.ready(
    LocalCliEndpoint endpoint, {
    int? pid,
    String? version,
  }) : this._(
         state: LocalCliProbeState.ready,
         endpoint: endpoint,
         pid: pid,
         version: version,
       );

  /// Something owns the port and answers on it — whether or not it is ready.
  bool get alive => state != LocalCliProbeState.down;
  bool get ready => state == LocalCliProbeState.ready;

  @override
  String toString() =>
      'LocalCliProbe(${state.name}${reason == null ? '' : ': $reason'})';
}

class LocalCliDiscovery {
  final AppConfig config;
  final Dio _dio;
  final LocalMachineIdentity identity;
  final Future<void> Function() _spawnCommand;
  final Future<void> Function() _stopCommand;

  /// A dial being flashed holds the daemon down: [SerialPortLease.heldByAnotherProcess] by default,
  /// and a test's own answer otherwise.
  final bool Function() _flashing;

  /// `harness uninstall` at work holds supervision: [UninstallMarker.held] by default, and a test's
  /// own answer otherwise.
  final bool Function() _uninstalling;

  /// A copy of the app from before Tim is open and supervises the daemon itself: [OtherCopies.current]
  /// by default, and a test's own answer otherwise.
  final bool Function() _otherCopyOpen;

  /// What the waits and the spawn backoff are timed on: a stopwatch by default, and a test's own
  /// clock otherwise. Monotonic, so a wall clock that jumps (NTP, a person changing the time) can
  /// neither hold a respawn off nor stretch a wait or cut it short.
  final Duration Function() _clock;

  /// The daemon's local transport: a Windows pipe, Unix socket, or loopback
  /// port. Shared with REST and the local WebSocket.
  final LocalDaemonTransport transport;

  LocalCliDiscovery({
    required this.config,
    Dio? dio,
    LocalMachineIdentity? identity,
    Future<void> Function()? spawnCommand,
    Future<void> Function()? stopCommand,
    LocalDaemonTransport? transport,
    bool Function()? flashing,
    bool Function()? uninstalling,
    bool Function()? otherCopyOpen,
    Duration Function()? monotonicClock,
  }) : identity = identity ?? LocalMachineIdentity(),
       transport =
           transport ??
           LocalDaemonTransport.detect(Uri.parse(config.localCliBaseUrl)),
       _spawnCommand = spawnCommand ?? _defaultSpawnCommand,
       _stopCommand = stopCommand ?? _defaultStopCommand,
       _flashing = flashing ?? SerialPortLease.heldByAnotherProcess,
       _uninstalling = uninstalling ?? UninstallMarker.held,
       _otherCopyOpen =
           otherCopyOpen ?? (() => OtherCopies.current?.legacyOpen ?? false),
       _clock = monotonicClock ?? _stopwatchClock(),
       _dio =
           dio ??
           (Dio(
               BaseOptions(
                 connectTimeout: const Duration(milliseconds: 400),
                 receiveTimeout: const Duration(milliseconds: 400),
                 sendTimeout: const Duration(milliseconds: 400),
               ),
             )
             ..httpClientAdapter = IOHttpClientAdapter(
               createHttpClient: loopbackHttpClient,
             ));

  Future<String?> computerId() => identity.computerId();

  /// The daemon is DELIBERATELY down, and nothing here may start it. While a dial is being flashed
  /// it was stopped so the port could be handed to esptool: a start takes the port back mid-write
  /// and kills the flash, which is what made a firmware update fail at a few tens of kilobytes.
  /// While `harness uninstall` holds its marker it is removing the daemon's files: a daemon started
  /// now holds them (on Windows the removal then fails) and undoes the uninstall (UninstallMarker).
  /// While a copy of the app from before Tim is open, the daemon is ITS to supervise: two apps each
  /// restarting a daemon the other owned went on 39 times in 3.5 minutes (#5407).
  bool spawnHeld() => _flashing() || _uninstalling() || _otherCopyOpen();

  /// `harness uninstall` holds its marker: the CLI itself is being removed, so nothing may run it either. A flash
  /// holds only the daemon down; the CLI stays.
  bool uninstallHeld() => _uninstalling();

  static Duration Function() _stopwatchClock() {
    final watch = Stopwatch()..start();
    return () => watch.elapsed;
  }

  /// How long a daemon that ANSWERS is given to become ready before
  /// [ensureRunning] gives up waiting on it. Long, because the common reason
  /// is a backend handshake after a self-update restart, and the daemon keeps
  /// retrying that on its own — there is nothing to do here but wait.
  static const Duration defaultReadyTimeout = Duration(seconds: 45);

  /// Makes sure the local `harness` daemon is up and answering `/api/status`, spawning `harness
  /// start` ONLY if a probe finds nobody on the port — every local REST/WS call needs this daemon
  /// running, and unlike `harness login` it does not start on its own. A daemon that answers but is
  /// not ready yet is waited on (up to [readyTimeout]) rather than spawned over: it is already
  /// running, and a second one can only fail on the port. Returns the last probe, so a caller can
  /// tell "never came up" from "up, still connecting" — the two call for different words.
  Future<LocalCliProbe> ensureRunning({
    Duration timeout = const Duration(seconds: 15),
    Duration readyTimeout = defaultReadyTimeout,
  }) async {
    var last = await probe();
    if (last.ready) return last;
    if (!last.alive) {
      // Down is the honest answer here: it really is not running.
      if (spawnHeld()) return last;
      try {
        await _spawnCommand();
      } catch (_) {
        return last;
      }
      final deadline = _clock() + timeout;
      while (!last.alive && _clock() < deadline) {
        await Future.delayed(const Duration(milliseconds: 500));
        last = await probe();
      }
      if (last.ready || !last.alive) return last;
    }
    // Alive, not ready. Wait for it — and if it goes DOWN meanwhile (it was a daemon on its way
    // out, say), fall back to one spawn rather than sitting on a port that just went quiet.
    final deadline = _clock() + readyTimeout;
    var spawned = false;
    while (_clock() < deadline) {
      await Future.delayed(const Duration(milliseconds: 500));
      last = await probe();
      if (last.ready) return last;
      if (!last.alive) {
        if (spawned || spawnHeld()) return last;
        spawned = true;
        try {
          await _spawnCommand();
        } catch (_) {
          return last;
        }
      }
    }
    return last;
  }

  /// Stops the running daemon and starts one from this process, so the new daemon descends from
  /// the app (see `core/process_responsibility.dart` on why that matters). Returns the probe
  /// [ensureRunning] ends on.
  Future<LocalCliProbe> restart({
    Duration stopTimeout = const Duration(seconds: 10),
  }) async {
    try {
      await _stopCommand();
    } catch (_) {
      // Judged by the port below, not by the exit code.
    }
    final deadline = _clock() + stopTimeout;
    var seen = await probe();
    while (seen.alive && _clock() < deadline) {
      await Future.delayed(const Duration(milliseconds: 250));
      seen = await probe();
    }
    return ensureRunning();
  }

  /// Keeps the local daemon alive for as long as the returned [Timer] runs: polls [probe] every
  /// [checkInterval] and, when the port has gone quiet, spawns `harness start` and gives it a short
  /// grace window to bind its port before concluding the attempt failed. Failed spawn attempts back
  /// off exponentially (capped) so a persistently broken environment doesn't spin — the poll itself
  /// keeps going at [checkInterval] regardless, since backoff only gates the next SPAWN, not the next
  /// probe.
  ///
  /// A daemon that ANSWERS but is not ready is left alone, however long that lasts: it is running,
  /// it is the one that has to finish, and a `harness start` beside it can only fail. That is the
  /// state a daemon sits in for the length of every self-update's backend handshake, and it is what
  /// this loop used to spawn into every few seconds.
  ///
  /// A dial being flashed or `harness uninstall` at work holds the whole tick (the constructor's
  /// `flashing` and `uninstalling`).
  ///
  /// [spawnAllowedAt] gates the spawn — not the probe — to a moment: production passes [inSpawnSlot]
  /// so the spawn keeps clear of the CLI's update slot. Outside the window a down daemon stays down
  /// for a few more ticks and is spawned on the first tick inside it.
  ///
  /// Spawning waits for [spawnAfter] consecutive quiet ticks rather than one: a self-update leaves
  /// the port unowned for a second or two between the old daemon closing it and the new one binding,
  /// and a spawn into that gap is a wasted process (the CLI's own lock refuses it), not a fix.
  ///
  /// Never surfaces ORDINARY failures to the caller (no exceptions, no
  /// [AppNotifier]-visible error); [onSignedOut] is the single exception, and it is a NOTICE rather
  /// than a failure — the account is gone, the daemon comes back signed out and goes on serving this
  /// computer, and the window should say so —
  /// this runs unattended in the background for the app's whole lifetime; callers that need a
  /// one-shot "start now and tell me if it worked" should use [ensureRunning] instead. Cancel the
  /// timer to stop supervising — this never touches the daemon process itself (it self-daemonizes and
  /// must keep running after the app quits, see `harness_daemon_keep_alive` plan).
  ///
  /// [onReady] fires on every transition INTO ready — the daemon coming back after an update, or
  /// after a spawn — so the app can pick up where it left off without a click.
  /// [onSnapshot] receives each ready probe, including changing local working folders.
  Timer startSupervising({
    Duration checkInterval = const Duration(seconds: 5),
    Duration graceStep = const Duration(milliseconds: 500),
    Duration graceWindow = const Duration(seconds: 5),
    Duration initialBackoff = const Duration(seconds: 2),
    Duration maxBackoff = const Duration(seconds: 30),
    int spawnAfter = 2,
    bool Function(DateTime now)? spawnAllowedAt,
    Future<bool> Function()? stillSignedIn,
    void Function()? onSignedOut,
    void Function(LocalCliEndpoint endpoint)? onReady,
    void Function(LocalCliEndpoint endpoint)? onSnapshot,
    void Function(bool online)? onBackendOnline,
    Future<void> Function(int pid)? checkOwner,
  }) {
    var backoff = initialBackoff;
    // The daemon pid [checkOwner] last saw: it is asked once per daemon, not once per tick.
    int? ownerCheckedPid;
    var nextSpawnAllowedAt = _clock();
    var quietTicks = 0;
    var wasReady = false;
    // The daemon's backend link as last observed. Reported on every CHANGE, including the first
    // ready probe, so the app learns "offline" at boot and "back" the moment the daemon reconnects —
    // this tick is the poll of `/api/status`, and it is the right cadence for it. [readBackendLink]
    // reads it once more between ticks, and keeps this up to date.
    _reportedBackendOnline = null;
    // A spawn+grace-window cycle can outlast `checkInterval` — without this, an overlapping tick
    // would race a second `harness start` before the first cycle's backoff state even lands (the same
    // "port already in use" failure mode a second concurrent spawn hits today).
    var cycleInFlight = false;

    void failedSpawn() {
      nextSpawnAllowedAt = _clock() + backoff;
      backoff = (backoff * 2) > maxBackoff ? maxBackoff : backoff * 2;
    }

    void observe(LocalCliProbe seen) {
      if (seen.ready) {
        backoff = initialBackoff;
        quietTicks = 0;
        onSnapshot?.call(seen.endpoint!);
        if (!wasReady) onReady?.call(seen.endpoint!);
        wasReady = true;
        final online = seen.endpoint!.backendOnline;
        if (online != _reportedBackendOnline) {
          _reportedBackendOnline = online;
          onBackendOnline?.call(online);
        }
        return;
      }
      wasReady = false;
      if (seen.alive) quietTicks = 0;
    }

    late final Timer timer;
    timer = Timer.periodic(checkInterval, (_) {
      if (cycleInFlight) return;
      cycleInFlight = true;
      unawaited(() async {
        try {
          if (spawnHeld()) return;
          final seen = await probe();
          observe(seen);
          // A new daemon — replaced from a terminal while the app is open, say. Awaited inside the
          // tick so the spawn path below cannot race a restart [checkOwner] makes.
          final seenPid = seen.pid;
          if (checkOwner != null &&
              seen.ready &&
              seenPid != null &&
              seenPid != ownerCheckedPid) {
            ownerCheckedPid = seenPid;
            await checkOwner(seenPid);
            return;
          }
          // Running — ready or on its way. Nothing to spawn, nothing to back off from.
          if (seen.alive) return;
          quietTicks += 1;
          if (quietTicks < spawnAfter) return;
          if (_clock() < nextSpawnAllowedAt) return;
          if (!(spawnAllowedAt?.call(DateTime.now()) ?? true)) return;
          // Asked again: an uninstall or a flash can begin while the probe above is answered.
          if (spawnHeld()) return;
          // A daemon that signed itself OUT — its machine was deleted from another machine, or its
          // session expired — deletes its session file. It used to exit and refuse to start again
          // without one, which made respawning it the one failure this loop could not fix; a daemon
          // now STARTS signed out and serves this computer, so the respawn goes ahead below. The
          // caller is still told: the window it is holding has become a guest, and should say so.
          //
          // Asked here and not on every tick because it costs a `harness auth status` process, and
          // the respawn point is already rate-limited by the backoff above — so this runs once per
          // spawn attempt rather than once every [checkInterval].
          //
          // Asked BESIDE the spawn, never before it: the spawn goes ahead whatever the answer, so
          // waiting for it only delays the one thing that brings the terminals back. It used to be
          // awaited first, and a check that threw — `auth status` sitting out the refresh lock a
          // dying daemon left behind, 30s, the app's own timeout for it — skipped the spawn and left
          // the terminals dark until something else happened to start the daemon (measured
          // 2026-09-28 18:47: a minute and eight seconds). A slow answer still arrives and is still
          // told; a failed one is not a sign-out.
          final signedInCheck = stillSignedIn?.call();
          if (signedInCheck != null) {
            unawaited(
              signedInCheck.then(
                (signedIn) {
                  if (!signedIn) onSignedOut?.call();
                },
                onError: (Object error) => debugPrint(
                  'LocalCliDiscovery.startSupervising: auth check failed: $error',
                ),
              ),
            );
          }
          try {
            await _spawnCommand();
          } catch (error) {
            debugPrint(
              'LocalCliDiscovery.startSupervising: spawn failed: $error',
            );
            failedSpawn();
            return;
          }
          // The grace window ends the moment SOMETHING answers on the port — bound is what the
          // spawn was for; ready is the daemon's own business from there.
          final deadline = _clock() + graceWindow;
          while (_clock() < deadline) {
            await Future.delayed(graceStep);
            final after = await probe();
            observe(after);
            if (after.alive) return;
          }
          failedSpawn();
        } finally {
          cycleInFlight = false;
        }
      }());
    });
    return timer;
  }

  /// The backend link [startSupervising] last reported, or [readBackendLink] read since.
  bool? _reportedBackendOnline;

  /// The daemon's backend link now, read once from `/api/status` (a local probe: nothing reaches
  /// the backend); null when no ready daemon answers. The supervisor counts it as seen, so its next
  /// tick reports only a change from this.
  Future<bool?> readBackendLink() async {
    final online = (await discover())?.backendOnline;
    if (online != null) _reportedBackendOnline = online;
    return online;
  }

  /// The ready endpoint, or null. Kept for the callers that only ever wanted
  /// "can I dial it now" — see [probe] for the three-way answer.
  Future<LocalCliEndpoint?> discover({String? expectedComputerId}) async =>
      (await probe(expectedComputerId: expectedComputerId)).endpoint;

  Future<LocalCliProbe> probe({String? expectedComputerId}) async {
    final localComputerId = await computerId();
    if (localComputerId == null) {
      return const LocalCliProbe.down(
        'this computer has no Harness identity yet',
      );
    }
    if (expectedComputerId != null && expectedComputerId != localComputerId) {
      return const LocalCliProbe.down('computer id mismatch');
    }
    final base = Uri.parse(config.localCliBaseUrl);
    // The socket: only this user can have opened it. A daemon that answers
    // there — ready or not — is the daemon. One that does not is down: the port
    // is another matter, as any account may hold it (audit H1).
    final socket = transport.candidate;
    if (socket != null && transport.socketPresent) {
      final viaSocket = await _probeStatus(
        _socketDio(socket),
        Uri.parse('http://localhost/api/status'),
        base,
        localComputerId,
        socketPath: socket,
      );
      if (viaSocket.state != LocalCliProbeState.down) {
        transport.useSocket();
        return viaSocket;
      }
    }
    transport.useTcp();
    if (!transport.portAllowed) {
      return const LocalCliProbe.down('the daemon socket did not answer');
    }
    if (base.host != '127.0.0.1' && base.host != 'localhost') {
      return const LocalCliProbe.down('the local CLI address is not loopback');
    }
    if (transport.trustedPipe != null) {
      return _probeStatus(
        _trustedPipeDio(base),
        base.resolve('/api/status'),
        base,
        localComputerId,
        socketPath: null,
      );
    }
    // On systems without a private pipe, follow a recorded port when present.
    final tcpBase = transport.refreshTcpBase(base);
    if (tcpBase == null) {
      return const LocalCliProbe.down(
        'the daemon has not recorded its port yet',
      );
    }
    return _probeStatus(
      _dio,
      tcpBase.resolve('/api/status'),
      tcpBase,
      localComputerId,
      socketPath: null,
    );
  }

  Dio? _socketProbe;
  String? _socketProbePath;
  Dio? _trustedPipeProbe;

  Dio _trustedPipeDio(Uri base) => _trustedPipeProbe ??= Dio(
    BaseOptions(
      connectTimeout: const Duration(milliseconds: 400),
      receiveTimeout: const Duration(milliseconds: 400),
      sendTimeout: const Duration(milliseconds: 400),
    ),
  )..httpClientAdapter = LocalDaemonHttpAdapter(transport, daemonBase: base);

  Dio _socketDio(String path) {
    if (_socketProbe == null || _socketProbePath != path) {
      _socketProbe?.close(force: true);
      _socketProbePath = path;
      _socketProbe =
          Dio(
              BaseOptions(
                connectTimeout: const Duration(milliseconds: 400),
                receiveTimeout: const Duration(milliseconds: 400),
                sendTimeout: const Duration(milliseconds: 400),
              ),
            )
            ..httpClientAdapter = IOHttpClientAdapter(
              createHttpClient: () => unixHttpClient(path),
            );
    }
    return _socketProbe!;
  }

  /// Reads and validates `/api/status` from [statusUri] with [dio]. [base] is
  /// the loopback address the WebSocket URI is named from, whichever way the
  /// status was read.
  Future<LocalCliProbe> _probeStatus(
    Dio dio,
    Uri statusUri,
    Uri base,
    String localComputerId, {
    required String? socketPath,
  }) async {
    final Map<String, dynamic>? body;
    try {
      final response = await dio.getUri<Map<String, dynamic>>(
        statusUri,
        // Over the port, the whole status wants the daemon's local credential.
        options: socketPath == null
            ? Options(headers: transport.tcpHeaders())
            : null,
      );
      body = response.data;
    } on DioException catch (error) {
      switch (error.type) {
        // Nobody on the port. The one case where spawning helps — and still
        // not on the first sighting: an update handoff leaves the port unowned
        // for a second or two between the old daemon closing it and the new
        // one binding, so the supervisor waits for a SECOND quiet tick (see
        // [startSupervising]'s `spawnAfter`). A single `down` is not proof.
        case DioExceptionType.connectionError:
        case DioExceptionType.connectionTimeout:
          return const LocalCliProbe.down('connection refused');
        // Something owns the port — a daemon mid-boot, a foreign process, a
        // daemon too busy to answer in time. Spawning over it can only fail.
        case DioExceptionType.badResponse:
          return LocalCliProbe.notReady(
            'http ${error.response?.statusCode ?? '?'} from the control port',
          );
        case DioExceptionType.receiveTimeout:
        case DioExceptionType.sendTimeout:
          return const LocalCliProbe.notReady('timed out answering');
        case DioExceptionType.badCertificate:
        case DioExceptionType.cancel:
        case DioExceptionType.transformTimeout:
        case DioExceptionType.unknown:
          // A refused socket surfaces as `unknown` wrapping the SocketException
          // on older adapters — still nobody on the port. A socket that was
          // ACCEPTED and then dropped (an HttpException, "connection closed
          // while receiving") is not: something answered, then went away —
          // the old daemon mid-close, say — and that reads as alive.
          if (error.error is SocketException) {
            return const LocalCliProbe.down('connection refused');
          }
          return LocalCliProbe.notReady(error.message ?? 'unexpected answer');
      }
    } catch (error) {
      return LocalCliProbe.notReady('unexpected answer: $error');
    }
    final pid = body?['pid'] is int ? body!['pid'] as int : null;
    final version = body?['version'] is String
        ? body!['version'] as String
        : null;
    if (body == null) {
      return const LocalCliProbe.notReady('not a harness status');
    }
    // New CLIs expose the initial terminal scan explicitly; false means the daemon is alive but its
    // agent list is not complete yet. Reported, not gated on — see [LocalCliEndpoint.scanning].
    final scanning = body['discoveryReady'] == false;
    // `connected` is the daemon's own backend-socket state. It used to gate readiness — so a
    // computer that could not reach the backend never got past "Starting local service…", with a
    // daemon, tmux and every agent sitting right there on the loopback. It is reported instead
    // (`backendOnline`), and the app decides what it cannot do without it. Missing field ⇒ older
    // CLI ⇒ online, same idiom as `discoveryReady`. The daemon bounds its own backend proxies
    // (PROXY_BACKEND_TIMEOUT_MS) and serves its cached machine list meanwhile.
    final backendOnline = body['connected'] != false;
    final machineId = body['machineId'];
    final advertisedComputerId = _normalizeComputerId(body['computerId']);
    final advertised = body['localWs'];
    if (advertisedComputerId != localComputerId) {
      return LocalCliProbe.notReady(
        'a daemon for a different computer',
        pid: pid,
        version: version,
      );
    }
    if (advertised is! Map) {
      return LocalCliProbe.notReady(
        'not a harness status',
        pid: pid,
        version: version,
      );
    }
    final localWs = Map<String, dynamic>.from(advertised);
    final path = localWs['path'];
    final protocolVersion = localWs['protocolVersion'];
    final terminalProtocolVersion = localWs['terminalProtocolVersion'];
    if (path is! String ||
        !path.startsWith('/') ||
        protocolVersion != localWsProtocolVersion ||
        terminalProtocolVersion != localTerminalProtocolVersion ||
        localWs['e2ee'] != false) {
      return LocalCliProbe.notReady(
        'protocol mismatch',
        pid: pid,
        version: version,
      );
    }
    return LocalCliProbe.ready(
      LocalCliEndpoint(
        computerId: localComputerId,
        wsUri: base
            .resolve(path)
            .replace(scheme: base.scheme == 'https' ? 'wss' : 'ws'),
        protocolVersion: protocolVersion as int,
        terminalProtocolVersion: terminalProtocolVersion as int,
        machineId: machineId is String && machineId.isNotEmpty
            ? machineId
            : null,
        backendOnline: backendOnline,
        signedIn: body['signedIn'] is bool ? body['signedIn'] as bool : null,
        agentProjects: _localAgentProjects(
          body['sessions'],
          identity.environment,
        ),
        socketPath: socketPath,
        scanning: scanning,
        node: DaemonNode.fromStatus(body['node']),
      ),
      pid: pid,
      version: version,
    );
  }
}

Map<String, AgentProject> _localAgentProjects(
  Object? sessions,
  Map<String, String> environment,
) {
  if (sessions is! List) return const {};
  final projects = <String, AgentProject>{};
  final home = maybeHomeDir(environment: environment);
  for (final session in sessions) {
    if (session is! Map || session['id'] is! String) continue;
    final id = session['id'] as String;
    final rawCwd = session['cwd'];
    if (id.isEmpty ||
        rawCwd is! String ||
        rawCwd.isEmpty ||
        rawCwd.length > 4096 ||
        RegExp(r'[\x00-\x1f\x7f]').hasMatch(rawCwd)) {
      continue;
    }
    String cwd = rawCwd;
    if (cwd == '~' ||
        cwd.startsWith('~/') ||
        (Platform.isWindows && cwd.startsWith('~\\'))) {
      if (home == null || home.isEmpty) continue;
      cwd = '$home${cwd.substring(1)}';
    }
    final absolute = Platform.isWindows
        ? RegExp(r'^[A-Za-z]:[\\/]|^\\\\').hasMatch(cwd)
        : cwd.startsWith('/');
    if (!absolute) continue;
    try {
      cwd = File(cwd).uri.normalizePath().toFilePath();
      // Directory paths in the status may carry a trailing separator.
      final separator = Platform.pathSeparator;
      while (cwd.length > 1 &&
          cwd.endsWith(separator) &&
          !(Platform.isWindows && RegExp(r'^[A-Za-z]:\\$').hasMatch(cwd))) {
        cwd = cwd.substring(0, cwd.length - 1);
      }
      final parts = cwd.split(separator).where((part) => part.isNotEmpty);
      final project = AgentProject.fromJson({
        'name': parts.isEmpty ? cwd : parts.last,
        'cwd': cwd,
      });
      if (project != null) projects[id] = project;
    } on FormatException {
      // A malformed status row must not prevent discovery of the daemon.
    }
  }
  return Map.unmodifiable(projects);
}

String? _normalizeComputerId(Object? raw) {
  if (raw is! String) return null;
  final value = raw.trim().toLowerCase().replaceAll('-', '');
  return RegExp(r'^[a-f0-9]{16,64}$').hasMatch(value) ? value : null;
}
