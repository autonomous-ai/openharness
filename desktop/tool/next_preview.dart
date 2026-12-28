// Throwaway review of the next Desktop: the app's own screens over a stand-in for its daemon. Made-up people and
// computers, nothing read from or written to this computer's Harness.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:harness/usage/usage_account_key.dart';
import 'package:harness/api/api_client.dart';
import 'package:harness/auth/auth_session.dart';
import 'package:harness/core/config.dart';
import 'package:harness/core/local_key_value_store.dart';
import 'package:harness/core/models.dart';
import 'package:harness/core/test_run.dart';
import 'package:harness/screens/swarm_screen.dart';
import 'package:harness/settings/experimental_features.dart';
import 'package:harness/shared/theme/app_theme.dart' as grid;
import 'package:harness/shared/theme/color_palette.dart';
import 'package:harness/state/app_state.dart';
import 'package:harness/state/pane_layout_store.dart';
import 'package:harness/state/swarm_catalog.dart';
import 'package:harness/widgets/sign_in_step.dart';
import 'package:harness/ws/ws_conn.dart';
import 'package:window_manager/window_manager.dart';

const _here = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    _book = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

Future<void> main() async {
  if (!kUnderTest) throw StateError('Build with HARNESS_TEST=true.');
  WidgetsFlutterBinding.ensureInitialized();
  grid.AppTheme.palette.value = HarnessPalette.paper;
  grid.AppTheme.brightness.value = Brightness.light;
  await windowManager.ensureInitialized();
  if (Platform.isMacOS) {
    await const MethodChannel(
      'harness/swarm_tabs',
    ).invokeMethod('configure', {'palette': HarnessPalette.paper.nativeColors});
  }
  // A hosted Windows runner's screen is 1024 wide.
  await windowManager.setSize(
    Platform.isWindows ? const Size(1000, 700) : const Size(1280, 860),
  );
  if (Platform.isWindows) await windowManager.setPosition(Offset.zero);
  await windowManager.setTitle('Harness review, made-up accounts');
  final daemon = StandInDaemon();
  final app = await previewApp(daemon);
  runApp(NextPreview(app: app, daemon: daemon));
  await windowManager.show();
  await windowManager.focus();
}

/// This computer's daemon as far as the device list goes, on a port of its own.
class StandInDaemon {
  late final HttpServer server;
  int seq = 4;
  bool hold = true;
  final asked = ValueNotifier<String>('');
  final _asked = <String>{};
  final members = <Map<String, Object?>>[
    _member('me', 'Mac Studio', 'machine', _here, self: true),
    _member('book', 'MacBook Pro', 'machine', _book),
    _member('phone', 'Test iPhone', 'viewer', ''),
    _member('old', 'Old iPad', 'viewer', ''),
  ];

  static Map<String, Object?> _member(
    String pub,
    String label,
    String kind,
    String machineId, {
    bool self = false,
  }) => {
    'pub': pub,
    'label': label,
    'kind': kind,
    'machineId': machineId,
    'addedAt': DateTime.now()
        .subtract(const Duration(days: 9))
        .millisecondsSinceEpoch,
    'fingerprint':
        '${pub.hashCode.toRadixString(16).padLeft(8, '0').substring(0, 4).toUpperCase()}·0DF5·5FD8·E6C7',
    'self': self,
    'suspended': false,
    'pending': false,
  };

  Future<void> start() async {
    server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    server.listen((request) async {
      final body = await utf8.decodeStream(request);
      final (status, answer) = switch ((request.method, request.uri.path)) {
        ('GET', '/api/devices') => (200, list()),
        ('GET', '/api/devices/history') => (
          200,
          {'complete': true, 'rows': <Object?>[]},
        ),
        ('POST', '/api/devices/remove') => await remove(
          (jsonDecode(body) as Map)['pub'] as String,
        ),
        _ => (404, {'error': 'NOT_FOUND'}),
      };
      request.response
        ..statusCode = status
        ..headers.contentType = ContentType.json
        ..write(jsonEncode(answer));
      await request.response.close();
    });
  }

  Map<String, Object?> list() => {
    'members': members,
    'pending': <String>[],
    'head': {'seq': seq, 'hash': 'h$seq'},
    'departed': <Object?>[],
    'frozen': null,
    'baselineSeen': true,
    'joinedSeq': 0,
  };

  Future<(int, Map<String, Object?>)> remove(String pub) async {
    if (!hold) {
      _take(pub);
      return (200, {'ok': true});
    }
    _asked.add(pub);
    asked.value = 'Asked, answer held back…';
    await Future<void>.delayed(const Duration(seconds: 8));
    asked.value = 'Answered: nobody said it is done';
    return (504, {'error': 'UNCONFIRMED'});
  }

  void _take(String pub) {
    members.removeWhere((m) => m['pub'] == pub);
    seq++;
  }

  /// What was asked for is done after all.
  void goThrough() {
    _asked.toList().forEach(_take);
    _asked.clear();
    asked.value = 'Done: off the list';
  }
}

Future<AppNotifier> previewApp(StandInDaemon daemon) async {
  await daemon.start();
  final config = AppConfig(
    apiBaseUrl: 'http://127.0.0.1:1',
    localCliBaseUrl: 'http://127.0.0.1:${daemon.server.port}',
  );
  final app = _App(
    config: config,
    authSession: AuthSession(),
    configStore: null,
    paneLayoutStore: PaneLayoutStore(storage: _Memory()),
    connectionForTest: _AccountsDaemon.new,
    experimentalSettingsTransport: const _Settings(),
  )..api = ApiClient(config: config, session: AuthSession());
  app
    ..status = AppStatus.authenticated
    ..hasNavigationRail = false
    ..currentUser = const CurrentUserProfile(
      id: 'u1',
      email: 'ada@example.invalid',
    );
  for (final (id, name) in [(_here, 'Mac Studio'), (_book, 'MacBook Pro')]) {
    final machine = Machine(
      machineId: id,
      name: name,
      authMode: MachineAuthMode.remote,
      status: 'online',
    );
    app.machines.add(machine);
    app.machineStates[id] = MachineState(machine)
      ..nodeOnline = true
      ..localOnly = id == _here
      ..agentLoadStatus = AgentLoadStatus.loaded
      ..connectionStatus = ConnectionStatus.connected;
  }
  await app.experimentalFeatures.refresh();
  await app.accounts.refreshAll();
  return app;
}

class _App extends AppNotifier {
  _App({
    required super.config,
    required super.authSession,
    super.configStore,
    super.paneLayoutStore,
    super.connectionForTest,
    super.experimentalSettingsTransport,
  });
  @override
  bool get accountDevicesReadable => true;
}

class _Memory implements LocalKeyValueStore {
  final values = <String, String>{};
  @override
  Future<String?> read(String key) async => values[key];
  @override
  Future<void> write(String key, String value) async => values[key] = value;
  @override
  Future<void> delete(String key) async => values.remove(key);
}

class _Settings implements ExperimentalSettingsTransport {
  const _Settings();
  @override
  Future<Map<String, dynamic>> read() async => {
    'accountId': 'u1',
    'revision': 1,
    'features': {'switch_accounts': true},
  };
  @override
  Future<Map<String, dynamic>> write(
    String accountId,
    ExperimentalFeature feature,
    bool enabled,
  ) => read();
}

/// The accounts of the two computers.
class _AccountsDaemon extends WsConn {
  _AccountsDaemon(String id)
    : super(
        wsBaseUrl: 'ws://fixture.invalid',
        autonomousEnv: 'test',
        machineId: id,
        accessTokenProvider: (_, _) async => '',
        onAuthFailure: (_) {},
        onEvent: (_) {},
        onStatus: (_) {},
      );
  @override
  bool get isReady => true;
  @override
  Future<void> waitUntilReady({required Duration timeout}) async {}
  @override
  Future<Map<String, dynamic>> request(
    String type, {
    Map<String, dynamic> payload = const {},
    Duration timeout = const Duration(seconds: 20),
  }) async => {
    'engines': [
      if (type.startsWith('accounts_') && machineId == _here) ...[
        {
          'engine': 'claude',
          'newAgents': _own,
          'accounts': [
            _account(
              _own,
              key: 'home',
              name: 'Personal',
              email: 'ada',
              used: 4,
            ),
            _account(
              'work',
              key: 'work',
              number: 1,
              name: 'Work',
              email: 'grace',
              used: 61,
            ),
            _account('lab', key: 'lab', number: 2, name: 'Lab', state: 'out'),
          ],
        },
        {
          'engine': 'codex',
          'newAgents': 'default',
          'accounts': [
            _account('default', key: 'codex', email: 'ada', used: 84),
          ],
        },
      ],
      if (type.startsWith('accounts_') && machineId == _book)
        {
          'engine': 'claude',
          'newAgents': 'w2',
          'accounts': [
            _account(
              'w2',
              key: 'work',
              email: 'grace',
              used: 58,
              read: const Duration(hours: 1),
            ),
            _account(
              'lab2',
              key: 'lab',
              number: 2,
              name: 'Lab',
              email: 'lin',
              used: 23,
            ),
            _account(
              'studio',
              key: 'studio',
              number: 5,
              name: 'Studio',
              email: 'joan',
              used: 37,
            ),
          ],
        },
    ],
  };

  static final _own = accountId('claude', 'default');

  static Map<String, dynamic> _account(
    String id, {
    required String key,
    int? number,
    String? name,
    String? email,
    String state = 'in',
    double? used,
    Duration read = Duration.zero,
  }) {
    final now = DateTime.now();
    return {
      'id': id,
      'key': key,
      'number': number,
      'name': name,
      'email': email == null ? null : '$email@example.invalid',
      'organization': email == null ? null : 'Example Org',
      'plan': email == null ? null : 'max',
      'state': state,
      'inUse': id == 'default' || id == _own || id == 'w2',
      'limitedUntil': null,
      'sameAs': null,
      'usage': [
        if (used != null)
          {
            'window': 'seven_day',
            'usedPercent': used,
            'resetsAt': now
                .add(const Duration(hours: 3, minutes: 11))
                .millisecondsSinceEpoch,
            'at': now.subtract(read).millisecondsSinceEpoch,
          },
      ],
    };
  }
}

class NextPreview extends StatefulWidget {
  const NextPreview({
    super.key,
    required this.app,
    required this.daemon,
    this.nativeTabs,
  });
  final AppNotifier app;
  final StandInDaemon daemon;
  final bool? nativeTabs;
  @override
  State<NextPreview> createState() => _NextPreviewState();
}

class _NextPreviewState extends State<NextPreview> {
  bool dark = false, signIn = false;
  String? failed;
  final _projects = SwarmProjectStore(storage: _Memory());

  @override
  Widget build(BuildContext context) => MaterialApp(
    debugShowCheckedModeBanner: false,
    theme: grid.buildAppTheme(
      brightness: dark ? Brightness.dark : Brightness.light,
    ),
    builder: (context, child) => grid.BrightnessScope(child: child!),
    home: Column(
      children: [
        Material(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(90, 4, 16, 4),
            child: Wrap(
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                const Text('Review, made-up accounts'),
                TextButton(
                  onPressed: () => setState(() {
                    dark = !dark;
                    grid.AppTheme.palette.value = dark
                        ? HarnessPalette.graphite
                        : HarnessPalette.paper;
                    grid.AppTheme.brightness.value = dark
                        ? Brightness.dark
                        : Brightness.light;
                  }),
                  child: Text(dark ? 'Light' : 'Dark'),
                ),
                TextButton(
                  onPressed: () =>
                      setState(() => widget.daemon.hold = !widget.daemon.hold),
                  child: Text(
                    widget.daemon.hold
                        ? 'Removals: answer held back'
                        : 'Removals: done at once',
                  ),
                ),
                TextButton(
                  onPressed: () => setState(() {
                    signIn = !signIn;
                    failed = null;
                    // The smallest window the app takes, and this strip.
                    if (signIn) {
                      unawaited(windowManager.setSize(const Size(880, 600)));
                    }
                  }),
                  child: Text(signIn ? 'Back to the app' : 'Sign-in page'),
                ),
                TextButton(
                  onPressed: widget.daemon.goThrough,
                  child: const Text('What was asked is done now'),
                ),
                ValueListenableBuilder(
                  valueListenable: widget.daemon.asked,
                  builder: (_, said, _) => Text(said),
                ),
              ],
            ),
          ),
        ),
        Expanded(
          child: signIn
              // Signs in nowhere: any way in fails at once, as when no browser opens.
              ? SignInStep(
                  onSignIn: (_) => setState(
                    () => failed =
                        "Couldn't open your browser. Copy the sign-in link.",
                  ),
                  error: failed,
                  recovery: failed == null
                      ? null
                      : const Text('Copy sign-in link'),
                )
              : SwarmScreen(
                  notifier: widget.app,
                  nativeTabs: widget.nativeTabs ?? Platform.isMacOS,
                  projectStore: _projects,
                ),
        ),
      ],
    ),
  );
}
