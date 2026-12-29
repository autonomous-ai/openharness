import 'package:flutter_test/flutter_test.dart';
import 'package:harness_mobile/core/models.dart';
import 'package:harness_mobile/core/runtime_model_name.dart';

// The Desktop's cases (desktop/test/runtime_model_name_test.dart), one table for both apps (#6271).
void main() {
  test('observed model names preserve identity and never infer a version', () {
    for (final (engine, model, label) in [
      ('codex', 'gpt-6-astra', 'GPT-6 Astra'),
      ('codex', 'gpt-5.6-sol', 'GPT-5.6 Sol'),
      ('codex', 'gpt-5.6', 'GPT-5.6'),
      ('claude', 'fable', 'Fable'),
      ('claude', 'opus', 'Opus'),
      ('claude', 'claude-opus-5', 'Opus 5'),
      // A long-context or dated id reads as family and version (#6271); a name nobody knows stays exact.
      ('claude', 'claude-sonnet-4-6[1m]', 'Sonnet 4.6'),
      ('claude', 'claude-haiku-4-5-20251001', 'Haiku 4.5'),
      ('claude', 'claude-opus-5-6-20261101[1m]', 'Opus 5.6'),
      ('claude', 'opus[1m]', 'Opus'),
      ('claude', 'claude-3-5-sonnet-20241022', 'claude-3-5-sonnet-20241022'),
      ('opencode', 'provider/Model-Next', 'provider/Model-Next'),
    ]) {
      expect(
        runtimeModelName(
          'runtime-v1:a%3A1:$engine:${Uri.encodeComponent(model)}@high',
          agentId: 'a:1',
          engine: engine,
        ),
        label,
      );
    }
  });

  test('an agent keeps the whole model its machine names, however long', () {
    // An OpenCode agent's id names its provider, and is longer than a label: the chip read just "OpenCode" once it
    // was cut at 80 (iPhone 14, 2026-11-18).
    const id = '774b61bd-dd52-4d12-9e76-275325cabc65';
    final agent = Agent.fromJson({
      'id': id,
      'engine': 'opencode',
      'selectedModel':
          'runtime-v1:$id:opencode:${Uri.encodeComponent('opencode/deepseek-v4.1-flash-free')}@auto',
    });
    expect(
      runtimeModelName(agent.selectedModel, agentId: id, engine: 'opencode'),
      'opencode/deepseek-v4.1-flash-free',
    );
  });

  test('OpenCode labels exclude an adjacent padded project path', () {
    for (final path in ['/private/tmp/work', '~/code/work', r'C:\work']) {
      final model = 'Muse Spark 1.3 Free OpenCode Zen                 $path';
      expect(
        runtimeModelName(
          'runtime-v1:a:opencode:${Uri.encodeComponent(model)}@auto',
          agentId: 'a',
          engine: 'opencode',
        ),
        'Muse Spark 1.3 Free OpenCode Zen',
      );
    }
  });

  test('observed effort stays with the validated model', () {
    for (final (effort, label) in [
      ('low', 'Low'),
      ('high', 'High'),
      ('xhigh', 'XHigh'),
      ('max', 'Max'),
      ('none', 'None'),
      ('future-effort', 'future-effort'),
    ]) {
      final details = runtimeModelDetails(
        'runtime-v1:a:codex:gpt-6-astra@$effort',
        agentId: 'a',
        engine: 'codex',
      )!;
      expect(details.effort, effort);
      expect(
        modelLabelWithEffort(details.name, details.effort),
        'GPT-6 Astra · $label',
      );
    }
    expect(modelLabelWithEffort('GPT-6 Astra', null), 'GPT-6 Astra');
    // "Auto" is no effort a person can read: the level the engine chose is said where it is known, else nothing (#6271).
    expect(modelLabelWithEffort('GPT-6 Astra', 'auto'), 'GPT-6 Astra');
  });

  test('a name that draws nothing, piles up marks or reads as the label is refused whole (#6271)', () {
    String marks(int n) => List.filled(n, 'o\u0301').join();
    for (final id in [
      // Any format character, not only the bidi and zero-width ones.
      'claude-opus-5-6\u0600',
      'claude-opus\u{110BD}-5-6',
      'claude-opus\u{1BCA0}-5-6',
      'claude-opus-5-6\u{1D173}',
      // Variation selectors, the deprecated formats, the Hangul fillers, Mongolian's and Khmer's unseen ones.
      'claude-opus-5-6\ufe0f',
      'claude-opus-5-6\u{E0100}',
      'claude-opus-5-6\u206a',
      'claude\u115fopus',
      'claude\u1160opus',
      'claude\u3164opus',
      'claude\uffa0opus',
      'claude-opus\u180b-5-6',
      'claude-opus\u180f-5-6',
      'claude-opus\u17b4-5-6',
      'claude-opus\u17b5-5-6',
      // A piece of a character, as a cut in the middle of a pair leaves it.
      'claude-opus-5-6\ud83d',
      // More than 2 marks in a row, or more than 8 in all.
      'opus\u0301\u0301\u0301',
      'opus\u20dd\u20dd\u20dd',
      marks(9),
      // The label's own separator.
      'claude-opus-5-6 · High',
      'claude-opus·5-6',
    ]) {
      expect(
        runtimeModelId(id),
        isNull,
        reason: id.runes.map((r) => r.toRadixString(16)).join(' '),
      );
    }
    for (final id in [
      'opus\u0301\u0301',
      marks(8),
      'qwen3-coder-30b',
      'provider/Model-Next',
      'claude-opus-5-6-\u{1F600}',
    ]) {
      expect(runtimeModelId(id), id);
    }
  });

  test('missing, stale and malformed runtime metadata has no model label', () {
    for (final value in <Object?>[
      null,
      42,
      '',
      'gpt-6-astra',
      'x' * 1025,
      'runtime-v2:a:codex:gpt-6-astra@high',
      'runtime-v1:a:claude:opus@high',
      'runtime-v1:other:codex:gpt-6-astra@high',
      'runtime-v1:%ZZ:codex:gpt-6-astra@high',
      'runtime-v1:a:codex:%ZZ@high',
      'runtime-v1:a:codex:%FF@high',
      'runtime-v1:a:codex:%C0%80@high',
      'runtime-v1:a:codex:%20@high',
      'runtime-v1:a:codex:%3Csynthetic%3E@high',
      'runtime-v1:a:codex:model%0Aname@high',
      'runtime-v1:a:codex:${'x' * 257}@high',
    ]) {
      expect(
        runtimeModelName(value, agentId: 'a', engine: 'codex'),
        isNull,
        reason: '$value',
      );
      expect(runtimeModelDetails(value, agentId: 'a', engine: 'codex'), isNull);
    }
    expect(
      runtimeModelName('runtime-v1:a:codex:gpt-6-astra@high', agentId: 'a'),
      isNull,
    );
  });
}
