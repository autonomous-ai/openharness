import 'package:flutter_test/flutter_test.dart';
import 'package:harness/core/models.dart';
import 'package:harness/state/app_state.dart';

void main() {
  test('observed model survives renames and updates the roster independently of local routing', () {
    final raw = {
      'id': 'a',
      'engine': 'codex',
      'selectedModel': 'runtime-v1:a:codex:gpt-6-astra@high',
    };
    final agent = Agent.fromJson(raw);
    expect(agent.modelName, 'GPT-6 Astra');
    expect(agent.modelEffort, 'high');
    expect(agent.gridModel, isNull);
    expect(agent.copyWith(name: 'Renamed').modelName, 'GPT-6 Astra');
    expect(agent.copyWith(name: 'Renamed').modelEffort, 'high');
    expect(Agent.fromJson({'id': 'legacy'}).modelEffort, isNull);
    expect(AppNotifier.agentsEqual([agent], [Agent.fromJson(raw)]), isTrue);
    expect(
      AppNotifier.agentsEqual(
        [agent],
        [
          Agent.fromJson({
            ...raw,
            'selectedModel': 'runtime-v1:a:codex:gpt-6-astra@max',
          }),
        ],
      ),
      isFalse,
      reason: 'effort-only updates must refresh the focused model label',
    );
    expect(
      AppNotifier.agentsEqual(
        [agent],
        [
          Agent.fromJson({
            ...raw,
            'selectedModel': 'runtime-v1:a:codex:gpt-5.6-sol@high',
          }),
        ],
      ),
      isFalse,
    );
    expect(
      AppNotifier.agentsEqual(
        [agent],
        [
          Agent.fromJson({...raw, 'selectedModel': null}),
        ],
      ),
      isFalse,
    );
  });
  test('the frame\'s own model id and effort name it, else selectedModel as before (#6271)', () {
    Agent read(Map<String, Object?> frame) =>
        Agent.fromJson({'id': 'a', 'engine': 'claude', ...frame});
    const opus = 'runtime-v1:a:claude:opus@high';
    final named = read({'selectedModel': opus, 'modelId': 'claude-opus-5-6'});
    expect(
      (named.modelName, named.modelEffort, named.modelId),
      ('Opus 5.6', 'high', 'claude-opus-5-6'),
    );
    // Absent and null alike: selectedModel's alias, as an older CLI and a switch to an alias give it.
    for (final frame in [
      {'selectedModel': opus},
      {'selectedModel': opus, 'modelId': null},
    ]) {
      expect(read(frame).modelName, 'Opus');
    }
    // An id out of shape is not taken: control characters, over 256, empty.
    for (final id in ['claude-opus-5-6\u001b[2J', 'x' * 257, '', '  ', 7]) {
      expect(
        read({'selectedModel': opus, 'modelId': id}).modelName,
        'Opus',
        reason: '$id',
      );
    }
    // Its effort where selectedModel says auto, and only a level's shape; never "auto" itself.
    final codex = Agent.fromJson({
      'id': 'a',
      'engine': 'codex',
      'selectedModel': 'runtime-v1:a:codex:gpt-6.2-sol@auto',
      'modelEffort': 'high',
    });
    expect((codex.modelName, codex.modelEffort), ('GPT-6.2 Sol', 'high'));
    for (final effort in ['auto', 'HIGH!', 'x' * 33, null, 3]) {
      expect(
        read({
          'selectedModel': 'runtime-v1:a:claude:opus@auto',
          'modelEffort': effort,
        }).modelEffort,
        isNull,
        reason: '$effort',
      );
    }
    // What selectedModel says of a level stands; the field only fills its auto.
    expect(
      read({'selectedModel': opus, 'modelEffort': 'low'}).modelEffort,
      'high',
    );
    // Nothing that would draw unseen or move the text: bidi marks, zero-width, line separators, C1 controls.
    for (final id in [
      'claude-opus-5-6\u2028Approved',
      '\u202Eclaude-opus-5-6',
      'claude-opus\u200b-5-6',
      'claude-opus-5-6\u2066',
      'claude-opus-5-6\u0085',
      'claude-opus-5-6\ufeff',
      'claude\u00ad-opus-5-6',
      'claude-opus-5-6\u{E0041}',
      'claude-opus\ufff9-5-6',
    ]) {
      expect(
        read({'selectedModel': opus, 'modelId': id}).modelName,
        'Opus',
        reason: id,
      );
    }
    // selectedModel's own level is bounded as the field's is.
    expect(
      read({'selectedModel': 'runtime-v1:a:claude:opus@${'x' * 33}'})
          .modelEffort,
      isNull,
    );
    // A change of the id alone is a change to the roster.
    expect(
      AppNotifier.agentsEqual(
        [
          read({'selectedModel': opus}),
        ],
        [named],
      ),
      isFalse,
    );
  });

  test(
    'cached output stats survive renames and participate in roster equality',
    () {
      final raw = <String, dynamic>{
        'id': 'a',
        'name': 'Work',
        'outputStats': {
          'linesAdded': 124,
          'linesRemoved': 38,
          'pullRequestsCreated': 2,
          'updatedAt': '2026-09-23T00:00:00Z',
        },
      };
      final agent = Agent.fromJson(raw);
      expect(agent.outputStats?.linesAdded, 124);
      expect(agent.copyWith(name: 'Renamed').outputStats, agent.outputStats);
      expect(agent.hasMonitorStats, isTrue);
      expect(AppNotifier.agentsEqual([agent], [Agent.fromJson(raw)]), isTrue);
      expect(
        AppNotifier.agentsEqual(
          [agent],
          [
            Agent.fromJson({
              ...raw,
              'outputStats': {
                'linesAdded': 125,
                'linesRemoved': 38,
                'pullRequestsCreated': 2,
              },
            }),
          ],
        ),
        isFalse,
      );
      for (final invalid in [-1, 1.5, '12', 9007199254740992]) {
        final parsed = Agent.fromJson({
          'id': 'a',
          'outputStats': {
            'linesAdded': invalid,
            'linesRemoved': 38,
            'pullRequestsCreated': invalid,
          },
        });
        expect(parsed.outputStats, isNull);
        expect(parsed.hasMonitorStats, isFalse);
      }
    },
  );
  test('cached token usage survives rename/pause and participates in roster updates', () {
    final agent = Agent.fromJson({
      'id': 'remote-harness',
      'tokenUsage': {
        'totalTokens': 1234567,
        'updatedAt': '2026-09-22T16:00:00Z',
      },
    });
    expect(agent.tokensUsed, 1234567);
    expect(agent.tokensUpdatedAt, DateTime.utc(2026, 9, 22, 16));
    expect(
      agent.copyWith(name: 'Renamed', status: 'stopped').tokensUsed,
      1234567,
    );
    expect(
      AppNotifier.agentsEqual(
        [agent],
        [
          Agent.fromJson({
            'id': agent.id,
            'tokenUsage': {
              'totalTokens': 2345678,
              'updatedAt': '2026-09-22T16:00:00Z',
            },
          }),
        ],
      ),
      isFalse,
    );
    for (final value in [
      null,
      -1,
      1.5,
      '12',
      double.infinity,
      9007199254740992,
    ]) {
      expect(
        Agent.fromJson({
          'id': 'legacy',
          'tokenUsage': {'totalTokens': value},
        }).tokensUsed,
        isNull,
      );
    }
    expect(Agent.fromJson({'id': 'legacy'}).tokensUsed, isNull);
    expect(
      Agent.fromJson({
        'id': 'new',
        'tokenUsage': {'totalTokens': 0},
      }).tokensUsed,
      0,
    );
  });
  _dshTests();
  _cloneTests();
  _lastUsedTests();
  test('uses explicit terminal availability from a new CLI', () {
    final dormantPane = Agent.fromJson({
      'id': 'agent-1',
      'name': 'Agent',
      'status': 'offline',
      'terminal': {
        'available': true,
        'runtimes': [
          {'backend': 'tmux', 'paneId': '%1'},
        ],
      },
    });
    final stalePane = Agent.fromJson({
      'id': 'agent-2',
      'name': 'Stale',
      'terminal': {
        'available': false,
        'runtimes': [
          {'backend': 'tmux', 'paneId': '%2'},
        ],
      },
    });

    expect(dormantPane.terminalAvailable, isTrue);
    expect(stalePane.terminalAvailable, isFalse);
  });

  test('falls back to tmux runtime presence for an older CLI', () {
    final agent = Agent.fromJson({
      'id': 'agent-1',
      'name': 'Legacy',
      'terminal': {
        'runtimes': [
          {'backend': 'tmux', 'paneId': '%1'},
        ],
      },
    });

    expect(agent.terminalAvailable, isTrue);
    expect(agent.launchState, 'ready');
  });

  test('parses a sanitized asynchronous launch failure', () {
    final agent = Agent.fromJson({
      'id': 'agent-1',
      'name': 'Failed agent',
      'launch': {
        'state': 'failed',
        'error': 'ENGINE_DID_NOT_START',
        'detail': 'Engine exited\nsee terminal',
      },
    });

    expect(agent.launchState, 'failed');
    expect(agent.launchError, 'ENGINE_DID_NOT_START');
    expect(agent.launchDetail, 'Engine exited see terminal');
  });

  group('web search on a Local model', () {
    Agent onGrid(Map<String, Object?> grid) => Agent.fromJson({
      'id': 'agent-1',
      'name': 'Local',
      'engine': 'claude',
      'grid': {'baseUrl': 'https://grid.example/grid-abc/relay', ...grid},
    });

    test('reads the status off the grid block', () {
      expect(
        onGrid({'model': 'qwen', 'webSearch': 'on'}).gridWebSearch,
        GridWebSearch.on,
      );
      expect(
        onGrid({'model': 'qwen', 'webSearch': 'unavailable'}).gridWebSearch,
        GridWebSearch.unavailable,
      );
      expect(
        onGrid({'model': 'qwen', 'webSearch': 'unsupported'}).gridWebSearch,
        GridWebSearch.unsupported,
      );
    });

    test('has nothing to say when the daemon said nothing, or said a word it does not know', () {
      // An older daemon, or a grid agent the daemon merely discovered: no field at all.
      expect(onGrid({'model': 'qwen'}).gridWebSearch, isNull);
      // A newer daemon with a fourth word: not printed verbatim, not guessed at.
      expect(
        onGrid({'model': 'qwen', 'webSearch': 'throttled'}).gridWebSearch,
        isNull,
      );
      expect(onGrid({'model': 'qwen', 'webSearch': 7}).gridWebSearch, isNull);
    });

    test('has nothing to say off a grid', () {
      final own = Agent.fromJson({
        'id': 'agent-2',
        'name': 'Own',
        'grid': null,
      });
      expect(own.gridModel, isNull);
      expect(own.gridWebSearch, isNull);
    });

    test('each degraded status is one sentence; on is none', () {
      expect(GridWebSearch.unavailable.sentence, 'Web search unavailable');
      expect(
        GridWebSearch.unsupported.sentence,
        'Web search not supported by this engine',
      );
      expect(GridWebSearch.on.sentence, isNull);
    });
  });
}

// ── domain-specific harness fields ────────────────────────────────────────────

void _dshTests() {
  test('parses the harness, viewer and verdict off an agent frame', () {
    final agent = Agent.fromJson({
      'id': 'agent-1',
      'name': 'Board',
      'engine': 'claude',
      'dsh': 'autonomous/autonomous-circuit',
      'dshName': 'Autonomous Circuit',
      'viewerUrl': 'http://127.0.0.1:4179/?workspace=1',
      'verdict': {
        'ready': false,
        'summary': '2 errors, 1 warning',
        'errors': 2,
        'warnings': 1,
        'artifact': 'boards/main.board.json',
        'updatedAt': '2026-09-14T20:00:00Z',
      },
    });
    expect(agent.engine, 'claude');
    expect(agent.dsh, 'autonomous/autonomous-circuit');
    expect(agent.dshName, 'Autonomous Circuit');
    expect(agent.identityEngine, 'autonomous/autonomous-circuit');
    expect(agent.identityDisplayName, 'Autonomous Circuit');
    expect(agent.viewerUrl, 'http://127.0.0.1:4179/?workspace=1');
    final verdict = agent.verdict!;
    expect(verdict.ready, isFalse);
    expect(verdict.summary, '2 errors, 1 warning');
    expect(verdict.errors, 2);
    expect(verdict.warnings, 1);
    expect(verdict.artifact, 'boards/main.board.json');
    expect(verdict.updatedAt, DateTime.utc(2026, 9, 14, 20));
    expect(agent.copyWith(name: 'Renamed').verdict, verdict);
    expect(
      agent.copyWith(name: 'Renamed').dsh,
      'autonomous/autonomous-circuit',
    );
  });

  test('a plain engine agent has none of them and draws as its engine', () {
    final agent = Agent.fromJson({
      'id': 'agent-1',
      'name': 'a',
      'engine': 'codex',
    });
    expect(agent.dsh, isNull);
    expect(agent.viewerUrl, isNull);
    expect(agent.verdict, isNull);
    expect(agent.identityEngine, 'codex');
  });

  test(
    'refuses a harness id, viewer URL or verdict outside the spec shape',
    () {
      Agent parse(Map<String, dynamic> extra) =>
          Agent.fromJson({'id': 'agent-1', 'name': 'a', ...extra});
      // The id is owner/name; a bare word, a deeper path, or an upper-case one is not.
      expect(parse({'dsh': 'circuit'}).dsh, isNull);
      expect(parse({'dsh': 'a/b/c'}).dsh, isNull);
      expect(parse({'dsh': 'Autonomous/Circuit'}).dsh, isNull);
      expect(parse({'dsh': 'autonomous/../etc'}).dsh, isNull);
      // The viewer URL lands in a webview: http(s) with a host, no whitespace, no control bytes.
      expect(parse({'viewerUrl': 'file:///etc/passwd'}).viewerUrl, isNull);
      expect(parse({'viewerUrl': 'javascript:alert(1)'}).viewerUrl, isNull);
      expect(
        parse({'viewerUrl': 'http://127.0.0.1:4179/a b'}).viewerUrl,
        isNull,
      );
      expect(parse({'viewerUrl': 'http://\n127.0.0.1/'}).viewerUrl, isNull);
      expect(
        parse({'viewerUrl': 'https://viewer.local/x'}).viewerUrl,
        'https://viewer.local/x',
      );
      // A verdict without the one required fact is no verdict; counts never go negative or absurd.
      expect(
        parse({
          'verdict': {'summary': 'x'},
        }).verdict,
        isNull,
      );
      expect(parse({'verdict': 'ready'}).verdict, isNull);
      final odd = parse({
        'verdict': {
          'ready': true,
          'errors': -3,
          'warnings': 1e9,
          'summary': 'ok\u0000\u0001',
        },
      }).verdict!;
      expect(odd.errors, 0);
      expect(odd.warnings, 9999);
      expect(odd.summary, 'ok');
      expect(odd.updatedAt, isNull);
    },
  );
}

/// What Clone (⌘⇧N) reads off the frame to open another of the same agent.
void _cloneTests() {
  test('parses the launch choices off an agent frame', () {
    final agent = Agent.fromJson({
      'id': 'agent-1',
      'name': 'a',
      'engine': 'claude',
      'permissionMode': 'readOnly',
      'bypassPermission': false,
      'namedAgent': 'reviewer',
    });
    expect(agent.permissionMode, 'readOnly');
    expect(agent.bypassPermission, isFalse);
    expect(agent.namedAgent, 'reviewer');
    expect(agent.canClone, isTrue);
  });

  test('an older daemon leaves them null, which is not the same as false', () {
    final agent = Agent.fromJson({
      'id': 'agent-1',
      'name': 'a',
      'engine': 'claude',
    });
    expect(agent.permissionMode, isNull);
    expect(agent.bypassPermission, isNull);
    expect(agent.namedAgent, isNull);
    expect(agent.canClone, isTrue);
  });

  test('refuses a mode or named agent outside the flag-value shape', () {
    Agent parse(Map<String, dynamic> extra) => Agent.fromJson({
      'id': 'agent-1',
      'name': 'a',
      'engine': 'claude',
      ...extra,
    });
    expect(parse({'permissionMode': 'read only'}).permissionMode, isNull);
    expect(parse({'permissionMode': '--dangerous'}).permissionMode, isNull);
    expect(parse({'namedAgent': '../etc/passwd'}).namedAgent, isNull);
    expect(parse({'namedAgent': 'a b'}).namedAgent, isNull);
    expect(parse({'bypassPermission': 'true'}).bypassPermission, isNull);
  });

  test('a grid agent, or one with no engine, cannot be cloned', () {
    expect(
      Agent.fromJson({
        'id': 'agent-1',
        'name': 'a',
        'engine': 'claude',
        'grid': {'model': 'DeepSeek-V4'},
      }).canClone,
      isFalse,
    );
    expect(Agent.fromJson({'id': 'agent-1', 'name': 'a'}).canClone, isFalse);
  });

  group('what a pause can promise', () {
    Agent parse(Map<String, dynamic> extra) => Agent.fromJson({
      'id': 'a0',
      'name': 'Row',
      'engine': 'opencode',
      ...extra,
    });

    test('reads the daemon\'s mode, and only a word it knows', () {
      expect(parse({'resumeMode': 'conversation'}).resumeMode, 'conversation');
      expect(parse({'resumeMode': 'fresh'}).resumeMode, 'fresh');
      expect(parse({'resumeMode': 'shell'}).resumeMode, 'shell');
      // A fourth word this build has no wording for, or an older daemon.
      expect(parse({'resumeMode': 'someday'}).resumeMode, isNull);
      expect(parse({}).resumeMode, isNull);
    });

    test('offers pause for any engine the daemon reports on', () {
      expect(parse({'resumeMode': 'conversation'}).canPauseAndResume, isTrue);
      expect(parse({'resumeMode': 'fresh'}).canPauseAndResume, isTrue);
      // No word: the old rule, so an older CLI is never offered a pause it refuses.
      expect(parse({}).canPauseAndResume, isFalse);
      expect(parse({'engine': 'terminal'}).canPauseAndResume, isTrue);
      expect(
        parse({'engine': 'claude', 'sessionId': 'abc'}).canPauseAndResume,
        isTrue,
      );
    });

    test('says when coming back means a new conversation', () {
      expect(
        parse({'resumeMode': 'fresh', 'sessionId': 'abc'})
            .resumesFreshConversation,
        isTrue,
      );
      expect(
        parse({'resumeMode': 'conversation'}).resumesFreshConversation,
        isTrue,
        reason: 'nothing recorded to reopen',
      );
      expect(
        parse({'resumeMode': 'conversation', 'sessionId': 'abc'})
            .resumesFreshConversation,
        isFalse,
      );
    });
  });
}

/// Recorded visits remain independent of conversation activity.
void _lastUsedTests() {
  group('last used', () {
    final active = DateTime.utc(2026, 9, 26, 10);
    final opened = DateTime.utc(2026, 9, 26, 12);

    test('reads lastOpenedAt, and a daemon that sends null or nothing', () {
      final parsed = Agent.fromJson({
        'id': 'a',
        'updatedAt': active.toIso8601String(),
        'lastOpenedAt': opened.toIso8601String(),
      });
      expect(parsed.lastActivityAt, active);
      expect(parsed.lastOpenedAt, opened);
      expect(parsed.copyWith(name: 'Renamed').lastOpenedAt, opened);
      expect(
        Agent.fromJson({'id': 'a', 'lastOpenedAt': null}).lastOpenedAt,
        isNull,
      );
      // An older daemon: the field is absent altogether.
      expect(Agent.fromJson({'id': 'a'}).lastOpenedAt, isNull);
      expect(
        Agent.fromJson({'id': 'a', 'lastOpenedAt': 'not a time'}).lastOpenedAt,
        isNull,
      );
      expect(
        Agent.fromJson({'id': 'a', 'lastOpenedAt': 42}).lastOpenedAt,
        isNull,
      );
    });

    test('opening a session does not replace its conversation activity', () {
      Agent agent({DateTime? activity, DateTime? open}) => Agent(
        id: 'a',
        name: 'a',
        lastActivityAt: activity,
        lastOpenedAt: open,
      );
      expect(agent().lastActivityAt, isNull);
      expect(agent(activity: active).lastActivityAt, active);
      expect(agent(open: opened).lastActivityAt, isNull);
      expect(agent(activity: active, open: opened).lastActivityAt, active);
      expect(agent(activity: opened, open: active).lastActivityAt, opened);
      expect(
        agent(activity: active).copyWith(lastOpenedAt: opened).lastActivityAt,
        active,
      );
    });

    test('a push that only moves lastOpenedAt is a change to the roster', () {
      final raw = {
        'id': 'a',
        'name': 'Work',
        'updatedAt': active.toIso8601String(),
      };
      final agent = Agent.fromJson(raw);
      expect(AppNotifier.agentsEqual([agent], [Agent.fromJson(raw)]), isTrue);
      final touched = Agent.fromJson({
        ...raw,
        'lastOpenedAt': opened.toIso8601String(),
      });
      expect(AppNotifier.agentsEqual([agent], [touched]), isFalse);
      expect(
        AppNotifier.agentsEqual(
          [touched],
          [
            Agent.fromJson({
              ...raw,
              'lastOpenedAt': opened
                  .add(const Duration(seconds: 1))
                  .toIso8601String(),
            }),
          ],
        ),
        isFalse,
      );
    });
  });
}
