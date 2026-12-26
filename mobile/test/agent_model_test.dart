import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/state/app_state.dart';

// The Desktop's cases (desktop/test/agent_model_test.dart), one table for both apps (#6271).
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
}
