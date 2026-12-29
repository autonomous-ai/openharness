import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/chat/chat_view_store.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/phone/terminal_page.dart';

void main() {
  test('an OpenCode chip names the model as its footer does, the id the machine reports when no footer is on screen', () {
    const id = '774b61bd-dd52-4d12-9e76-275325cabc65';
    final agent = Agent.fromJson({
      'id': id,
      'engine': 'opencode',
      'selectedModel':
          'runtime-v1:$id:opencode:${Uri.encodeComponent('opencode/deepseek-v4.1-flash-free')}@auto',
    });

    expect(
      chatModelChip(
        agent,
        () => (name: 'DeepSeek V4.1 Flash Free', effort: null),
      ),
      (name: 'OpenCode DeepSeek V4.1 Flash Free', effort: null),
    );
    // `auto` names no level, so the chip says none (#6271).
    expect(chatModelChip(agent, () => null), (
      name: 'OpenCode opencode/deepseek-v4.1-flash-free',
      effort: null,
    ));
  });

  test('the frame\'s model id and effort name it: alone on its engine\'s own family, after the engine\'s word on a local model; nothing named, the engine as before (#6271)', () {
    Agent read(Map<String, Object?> frame) =>
        Agent.fromJson({'id': 'a', 'engine': 'claude', ...frame});
    for (final (frame, chip) in <(Map<String, Object?>, Object?)>[
      (
        {'modelId': 'claude-opus-5-6', 'modelEffort': 'high'},
        (name: 'Opus 5.6', effort: 'high'),
      ),
      (
        {'modelId': 'claude-opus-5-6', 'modelEffort': 'auto'},
        (name: 'Opus 5.6', effort: null),
      ),
      (
        {
          'selectedModel': 'runtime-v1:a:claude:opus@auto',
          'modelId': 'claude-opus-5-6',
        },
        (name: 'Opus 5.6', effort: null),
      ),
      // An older CLI: selectedModel alone, as before.
      (
        {'selectedModel': 'runtime-v1:a:claude:opus@high'},
        (name: 'Opus', effort: 'high'),
      ),
      (
        {
          'modelId': 'claude-opus-5-6',
          'modelEffort': 'high',
          'grid': {'model': 'Qwen-35B'},
        },
        (name: 'Claude Qwen-35B', effort: null),
      ),
      (<String, Object?>{}, (name: 'Claude', effort: null)),
    ]) {
      expect(chatModelChip(read(frame), () => null), chip, reason: '$frame');
    }
  });

  test('the engine\'s word is left out only where the model is its own family, by its id (#6271)', () {
    ({String name, String? effort})? chip(String engine, String id) =>
        chatModelChip(
          Agent.fromJson({'id': 'a', 'engine': engine, 'modelId': id}),
          () => null,
        );
    expect(chip('codex', 'gpt-6.2-sol'), (name: 'GPT-6.2 Sol', effort: null));
    expect(chip('claude', 'claude-fable-5-1'), (
      name: 'Fable 5.1',
      effort: null,
    ));
    expect(chip('claude', 'opus'), (name: 'Opus', effort: null));
    // Another maker's model on Claude Code or Codex, or a name nobody knows: the engine's word first.
    expect(chip('claude', 'deepseek-chat'), (
      name: 'Claude deepseek-chat',
      effort: null,
    ));
    expect(chip('claude', 'gpt-6.2-sol'), (
      name: 'Claude GPT-6.2 Sol',
      effort: null,
    ));
    expect(chip('codex', 'gpt-oss:20b'), (
      name: 'Codex gpt-oss:20b',
      effort: null,
    ));
    expect(chip('codex', 'claude-opus-5-6'), (
      name: 'Codex Opus 5.6',
      effort: null,
    ));
  });

  test('a local model\'s name and OpenCode\'s footer are bounded as an id is, else shown as with no name (#6271)', () {
    const id = 'a';
    final opencode = Agent.fromJson({
      'id': id,
      'engine': 'opencode',
      'selectedModel': 'runtime-v1:a:opencode:big-pickle@auto',
    });
    // A footer that would draw unseen or read as the label: the machine's model, as with no footer.
    for (final name in [
      'Big\u200bPickle',
      'Big Pickle · Max',
      'Big\u3164Pickle',
    ]) {
      expect(chatModelChip(opencode, () => (name: name, effort: null)), (
        name: 'OpenCode big-pickle',
        effort: null,
      ), reason: name.runes.map((r) => r.toRadixString(16)).join(' '));
    }
    // The footer's effort is a level's shape, or none.
    expect(
      chatModelChip(opencode, () => (name: 'Big Pickle', effort: 'high\u202e')),
      (name: 'OpenCode Big Pickle', effort: null),
    );
    // A local model with such a name: the engine, as with no name.
    Agent local(String model) => Agent.fromJson({
      'id': id,
      'engine': 'claude',
      'grid': {'model': model},
    });
    expect(chatModelChip(local('Qwen\u2066-35B'), () => null), (
      name: 'Claude',
      effort: null,
    ));
    // Cut at 80 by characters: a pair is never split.
    final long = '${'x' * 79}\u{1F600}tail';
    expect(local(long).gridModel, '${'x' * 79}\u{1F600}');
    expect(chatModelChip(local(long), () => null), (
      name: 'Claude ${'x' * 79}\u{1F600}',
      effort: null,
    ));
  });

  test('a Terminal harness never shows as chat', () {
    expect(
      showsAsChat(Agent.fromJson({'id': 't', 'engine': 'terminal'})),
      isFalse,
    );
    expect(showsAsChat(Agent.fromJson({'id': 'n'})), isFalse);
    expect(showsAsChat(null), isFalse);
    expect(
      showsAsChat(Agent.fromJson({'id': 'c', 'engine': 'claude'})),
      isTrue,
    );
  });

  test('only OpenCode reads its footer', () {
    final agent = Agent.fromJson({
      'id': 'a',
      'engine': 'claude',
      'selectedModel': 'runtime-v1:a:claude:claude-opus-5-5@high',
    });
    expect(chatModelChip(agent, () => (name: 'Something else', effort: null)), (
      name: 'Opus 5.5',
      effort: 'high',
    ));
  });
}
