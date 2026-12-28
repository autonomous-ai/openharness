enum ChiefCategory { alerts, followups, replies, testHelp }

enum ChiefMode { ask, recommend, act }

typedef ChiefEntry = ({String id, String text});

// The host measures both limits in UTF-16 code units.
const chiefQuestionLimit = 1600;

String chiefAnswerFromReply(Map<String, dynamic> reply) {
  if (reply['error'] case final code?) throw ChiefFailure.fromCode(code);
  if (reply case {'ok': true, 'answer': String answer}
      when answer.length <= 210 && answer.trim().isNotEmpty) {
    return answer.trim();
  }
  throw ChiefFailure.invalid;
}

enum ChiefFailure implements Exception {
  unavailable,
  offline,
  unsupported,
  changed,
  invalid,
  failed;

  static ChiefFailure fromCode(Object? code) => switch (code) {
    'CHIEF_UNAVAILABLE' => unavailable,
    'UNSUPPORTED' || 'BAD_DEVICE_SETTINGS' => unsupported,
    'CHIEF_CHANGED' => changed,
    _ => failed,
  };
}

/// One complete answer from the paired computer. A missing or unknown mode must
/// never look like an edit the person can safely make.
class ChiefSettings {
  const ChiefSettings({
    required this.revision,
    required this.modes,
    required this.preferences,
    required this.history,
  });

  final int revision;
  final Map<ChiefCategory, ChiefMode> modes;
  final List<ChiefEntry> preferences, history;

  factory ChiefSettings.fromReply(Map<String, dynamic> reply) {
    if (reply['error'] case final code?) throw ChiefFailure.fromCode(code);
    if (reply
        case {
          'ok': true,
          'chief': {
            'revision': int revision,
            'modes': Map modes,
            'preferences': List preferences,
            'history': List history,
          },
        }
        when revision >= 0 && revision <= 9007199254740991) {
      // Forget uses one id namespace across both lists (ChiefPolicy.edit).
      final ids = <String>{};
      return ChiefSettings(
        revision: revision,
        modes: {
          for (final category in ChiefCategory.values)
            if (category != ChiefCategory.testHelp ||
                modes.containsKey(category.name))
              category:
                  ChiefMode.values.asNameMap()[modes[category.name]] ??
                  (throw ChiefFailure.invalid),
        },
        preferences: _entries(preferences, 32, ids),
        history: _entries(history, 20, ids),
      );
    }
    throw ChiefFailure.invalid;
  }

  static List<ChiefEntry> _entries(
    List<dynamic> entries,
    int limit,
    Set<String> ids,
  ) {
    if (entries.length > limit) throw ChiefFailure.invalid;
    return [
      for (final entry in entries)
        if (entry case {'id': String id, 'text': String text}
            when id.isNotEmpty &&
                id.length <= 36 &&
                ids.add(id) &&
                text.length <= 240 &&
                text.trim().isNotEmpty)
          (id: id, text: text)
        else
          throw ChiefFailure.invalid,
    ];
  }
}
