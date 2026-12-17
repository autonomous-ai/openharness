import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/api/access_token_source.dart';
import 'package:harness_mobile/api/api_client.dart';
import 'package:harness_mobile/auth/auth_session.dart';
import 'package:harness_mobile/core/config.dart';
import 'package:harness_mobile/core/models.dart' show ConnectionStatus;
import 'package:harness_mobile/phone/agent_index.dart';
import 'package:harness_mobile/phone/desk_groups.dart';

import 'viewer_app_fixture.dart';
import 'voice_fakes.dart' show MemoryKeyValueStore;

/// A tab another account shared with this one (shared tabs, 1c), on the phone.
///
/// The phone is fed what the desktop is fed for it, each from where the desktop reads it: the
/// account's desk holding the member's tab (placed there by a desktop of the account,
/// `planSharedPlacement`), the backend's `/api/harness-shares` naming the owner's computer and the
/// owner's grant, and the roster an own computer's daemon answers `agent_messages` `shares` with.
void main() {
  // Ann (u2) shares her tab "Launch" with Pat (u1), who signs in on this phone. The tab holds one
  // harness of Ann's, `x` on her computer `om`, and Ann lets Pat control it: a tab alone lets its
  // members only watch, so control is Ann's own invitation for `x`, which stands in place of the
  // tab's (`writable` and `derive`, cli/src/sharing/grants.ts).
  const sharedTabId = '5f1c0a9e2b7d4c3a1e0f9b8d';
  // memberDeskTabId(sharedTabId): sha256('harness-member-tab' + id), its first 32 hex.
  const memberTabId = '184d7473a93163bdad62494806ed222b';

  test(
    'a tab another account shared shows on the phone, its agent in it',
    () async {
      final backend = _Backend({
        '/api/auth/me': {
          'user': {'id': 'u1', 'email': 'pat@example.com', 'name': 'Pat'},
        },
        '/api/machines': {
          'machines': [
            {
              'machineId': 'm',
              'authMode': 'remote',
              'name': 'Pat Mac',
              'status': 'online',
            },
          ],
        },
        '/api/harness-shares': {
          'machines': [
            {
              'machineId': 'om',
              'name': 'Ann Mac',
              'authMode': 'remote',
              'status': 'running',
              'shared': true,
              'ownerName': 'Ann',
              'shares': [
                {
                  'id': '0b6c1f8e-2d3a-4e5f-9a7b-1c2d3e4f5a6b',
                  'agentId': 'x',
                  'name': 'Fix login',
                  'engine': 'claude',
                  'ownerPublicKey': '${'A' * 43}=',
                  'expiresAt': '2027-01-15T00:00:00.000Z',
                  'permission': 'write',
                },
              ],
            },
          ],
        },
        '/api/desk': {
          'revision': 3,
          'tabs': [
            {
              'id': memberTabId,
              'name': 'Launch',
              'nameIsCustom': true,
              'panes': [
                {'machineId': 'om', 'agentId': 'x'},
              ],
            },
          ],
        },
        '/api/experimental-settings': {
          'accountId': 'u1',
          'revision': 1,
          'features': {'agent_messages': true},
          'available': {'agent_messages': true},
        },
      });
      final rig = viewerApp();
      rig.app.api = ApiClient(
        config: const AppConfig(apiBaseUrl: 'https://api.invalid'),
        session: AuthSession(storage: MemoryKeyValueStore()),
        auth: _Tokens(),
        httpClientAdapter: backend,
      );
      addTearDown(rig.app.dispose);
      final own = rig.conn('m').answers;
      own['agents_list'] = (_) => {
        'agents': [agentJson('a')],
      };
      own['terminal_capabilities'] = (_) => capabilities();
      own['agent_messages'] = (payload) => payload['action'] != 'shares'
          ? <String, dynamic>{}
          : {
              'me': {
                'accountId': 'u1',
                'email': 'pat@example.com',
                'machineId': 'm',
              },
              'rosters': [
                {
                  'sharedTabId': sharedTabId,
                  'name': 'Launch',
                  'version': 2,
                  'owner': {
                    'accountId': 'u2',
                    'email': 'ann@example.com',
                    'machineId': 'om',
                  },
                  'members': [
                    {
                      'accountId': 'u1',
                      'email': 'pat@example.com',
                      'name': 'Pat',
                    },
                  ],
                  'harnesses': [
                    {
                      'accountId': 'u2',
                      'machineId': 'om',
                      'agentId': 'x',
                      'name': 'Fix login',
                      'engine': 'claude',
                    },
                  ],
                },
              ],
            };

      await rig.app.bootstrap();
      await settle();
      rig.app.connectionStatusForTest('m', ConnectionStatus.connected);
      await settle();
      await rig.app.deskSyncForTest();
      // Reading the desk arms the foreground poll; a test is not a phone in a hand.
      rig.app.handleAppPaused();
      await settle();

      String agent(AgentEntry entry) => '${entry.machineId}/${entry.agent.id}';

      // Home: the tab's group, holding Ann's harness, which a swipe lands on.
      final groups = deskGroups(rig.app, visibleAgents(agentIndex(rig.app)));
      expect(
        [
          for (final group in groups)
            '${group.name}: ${group.entries.map(agent).join(', ')}',
        ],
        ['Launch: om/x'],
      );

      // Find: the tab's chip, narrowing the list to Ann's harness.
      final chip = deskTabFilters(rig.app).single;
      expect(chip.name, 'Launch');
      expect(
        [
          for (final entry in agentIndex(rig.app))
            if (chip.holds(entry)) agent(entry),
        ],
        ['om/x'],
      );
    },
  );
}

class _Tokens implements AccessTokenSource {
  @override
  Future<String> accessToken({bool force = false, String? failedToken}) async =>
      'synthetic-token';
}

/// The backend's routes answered in-process, after the real API client's serialization and
/// authentication: a path it has no answer for answers empty, as a route with nothing to say.
class _Backend implements HttpClientAdapter {
  _Backend(this.routes);

  final Map<String, Object> routes;

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    await requestStream?.drain<void>();
    final data = routes[options.uri.path] ?? <String, Object?>{};
    return ResponseBody.fromString(
      jsonEncode({'success': true, 'data': data}),
      200,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}
