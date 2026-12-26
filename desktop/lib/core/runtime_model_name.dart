/// Display the model observed by the daemon, without treating it as a local
/// model selection. The runtime-v1 wire ID is shared with CLI model controls.
String? runtimeModelName(
  Object? value, {
  required String agentId,
  String? engine,
}) => runtimeModelDetails(value, agentId: agentId, engine: engine)?.name;

/// Keep the observed effort with its model and validate both against the same
/// agent/engine identity. Missing metadata never implies a default effort.
/// [id] is the model as the engine names it, [name] as people know it.
({String id, String name, String effort})? runtimeModelDetails(
  Object? value, {
  required String agentId,
  String? engine,
}) {
  if (value is! String || value.length > 1024) return null;
  final match = RegExp(
    r'^runtime-v1:([^:]+):([a-z0-9_-]+):([^@]+)@([a-z0-9_-]+)$',
    caseSensitive: false,
  ).firstMatch(value);
  if (match == null || match[2]!.toLowerCase() != engine?.toLowerCase()) {
    return null;
  }
  try {
    if (Uri.decodeComponent(match[1]!) != agentId) return null;
    var model = Uri.decodeComponent(match[3]!).trim();
    // Older daemons included the adjacent path column from OpenCode's footer.
    // Keep provider/model IDs intact; only strip an explicitly padded path.
    if (engine?.toLowerCase() == 'opencode') {
      model = model
          .split(RegExp(r' {3,}(?=/|~/|[A-Za-z]:[\\/])'))
          .first
          .trimRight();
    }
    final id = runtimeModelId(model);
    if (id == null) return null;
    return (
      id: id,
      name: modelDisplayName(id),
      effort: match[4]!.toLowerCase(),
    );
  } on ArgumentError {
    return null;
  } on FormatException {
    return null;
  }
}

/// A model id as an engine names it (`claude-opus-5-6`), from a frame: bounded, and without a character that draws unseen
/// or moves the text around it (controls, bidi marks, zero-width, line separators), else null.
String? runtimeModelId(Object? value) {
  if (value is! String) return null;
  // Looked at whole: an odd character at an end is refused, not trimmed into a clean id.
  final id = value.trim();
  if (id.isEmpty ||
      id == '<synthetic>' ||
      value.length > 256 ||
      RegExp(
        r'[\x00-\x1f\x7f-\x9f\xad\u034f\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff\ufff9-\ufffb\u{E0000}-\u{E007F}]',
        unicode: true,
      ).hasMatch(value)) {
    return null;
  }
  return id;
}

/// An effort level the engine named (`high`), from a frame; never `auto`, which says no level (#6271).
String? runtimeEffort(Object? value) =>
    value is String &&
        value != 'auto' &&
        RegExp(r'^[a-z0-9_-]{1,32}$').hasMatch(value)
    ? value
    : null;

/// What every place calls an agent's model (#6271): a [local] model by its own name alone, else the engine's model as
/// people know it with its [effort] where the engine said one. Null where nothing named a model.
({String name, String? effort})? agentModel({
  String? local,
  String? observed,
  String? effort,
}) => local != null
    ? (name: local, effort: null)
    : observed != null
    ? (name: observed, effort: effort)
    : null;

/// A model as people know it: "Opus 5.5" for `claude-opus-5-5`, its dated and long-context ids too
/// (`claude-opus-5-5-20261101[1m]`), "Opus" for the `opus` alias, "GPT-5.6 Sol" for `gpt-5.6-sol`. Other names stay exact.
String modelDisplayName(String model) {
  // Claude may report only a family alias. Never invent a version for it.
  final claude = RegExp(
    r'^(?:claude-)?(fable|opus|sonnet|haiku)(?:-(\d+(?:[-.]\d{1,2})*))?(?:-\d{8})?(?:\[1m\])?$',
    caseSensitive: false,
  ).firstMatch(model);
  if (claude != null) {
    final family = claude[1]!.toLowerCase();
    final version = claude[2]?.replaceAll('-', '.');
    return '${family[0].toUpperCase()}${family.substring(1)}'
        '${version == null ? '' : ' $version'}';
  }
  final gpt = RegExp(
    r'^gpt-(\d+(?:\.\d+)*)(?:-(astra|sol|terra|luna|codex))?$',
    caseSensitive: false,
  ).firstMatch(model);
  if (gpt != null) {
    final family = gpt[2]?.toLowerCase();
    return 'GPT-${gpt[1]}${family == null ? '' : ' ${family[0].toUpperCase()}${family.substring(1)}'}';
  }
  // Unknown names, dated IDs and local/provider-qualified IDs stay exact.
  return model;
}

/// One compact label for native and Flutter model controls. Unknown effort
/// words stay exact so a newer daemon does not get mislabeled by an older app;
/// `auto` names no level, so it shows none (#6271).
String modelLabelWithEffort(String model, String? effort) {
  if (effort == null || effort.isEmpty || effort == 'auto') return model;
  final label = switch (effort) {
    'none' => 'None',
    'off' => 'Off',
    'minimal' => 'Minimal',
    'low' => 'Low',
    'medium' => 'Medium',
    'high' => 'High',
    'xhigh' => 'XHigh',
    'max' => 'Max',
    'ultra' => 'Ultra',
    'ultracode' => 'Ultracode',
    _ => effort,
  };
  return '$model · $label';
}
