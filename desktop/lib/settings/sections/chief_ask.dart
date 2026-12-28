import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../shared/widgets/labeled_field.dart';
import '../../state/chief_settings.dart';

/// One read-only turn. Changing computer or locking replaces the entire form.
class ChiefAsk extends StatefulWidget {
  const ChiefAsk({super.key, required this.onAsk});

  final Future<String> Function(String) onAsk;

  @override
  State<ChiefAsk> createState() => _ChiefAskState();
}

class _ChiefAskState extends State<ChiefAsk> {
  final _question = TextEditingController();
  bool _asking = false;
  bool _tooLong = false;
  String? _answer;
  String? _error;

  @override
  void dispose() {
    _question.dispose();
    super.dispose();
  }

  bool get _canAsk =>
      !_asking &&
      !_tooLong &&
      _question.value.composing.isCollapsed &&
      _question.text.trim().isNotEmpty;

  // Reject a long paste as a whole. Flutter's maxLength counts graphemes
  // and would silently submit a different question to the host.
  TextEditingValue _limit(TextEditingValue old, TextEditingValue next) {
    if (next.text.length <= chiefQuestionLimit) return next;
    setState(() => _tooLong = true);
    return old;
  }

  Future<void> _ask() async {
    if (!_canAsk) return;
    setState(() {
      _asking = true;
      _answer = _error = null;
    });
    String? answer;
    String? error;
    try {
      answer = await widget.onAsk(_question.text);
    } on ChiefFailure catch (failure) {
      if (!mounted) return;
      if (failure == ChiefFailure.offline) _question.clear();
      error = switch (failure) {
        ChiefFailure.unavailable => 'Chief is unavailable. Try again.',
        ChiefFailure.unsupported => 'Update Harness on the selected computer.',
        ChiefFailure.offline => 'Reconnect the computer and try again.',
        _ => 'Chief couldn’t answer. Try again.',
      };
    }
    if (!mounted) return;
    setState(() {
      _asking = false;
      _answer = answer;
      _error = error;
    });
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final error = _tooLong ? 'Question too long. Try a shorter one.' : _error;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Expanded(
              child: Semantics(
                label: 'Question for Chief',
                child: TextField(
                  controller: _question,
                  decoration: labeledFieldDecoration('Ask about a project'),
                  autocorrect: false,
                  enableSuggestions: false,
                  enableIMEPersonalizedLearning: false,
                  enabled: !_asking,
                  inputFormatters: [TextInputFormatter.withFunction(_limit)],
                  onChanged: (_) {
                    if (_tooLong || _answer != null || _error != null) {
                      setState(() {
                        _tooLong = false;
                        _answer = _error = null;
                      });
                    }
                  },
                  onSubmitted: (_) => _ask(),
                ),
              ),
            ),
            const SizedBox(width: 8),
            ValueListenableBuilder(
              valueListenable: _question,
              builder: (_, _, _) => FilledButton(
                onPressed: _canAsk ? _ask : null,
                child: Text(_asking ? 'Asking…' : 'Ask Chief'),
              ),
            ),
          ],
        ),
        const SizedBox(height: 8),
        Semantics(
          liveRegion: true,
          child: Text(
            error ?? _answer ?? 'Read-only. Chief won’t message agents here.',
            style: error != null
                ? theme.textTheme.bodySmall?.copyWith(
                    color: theme.colorScheme.error,
                  )
                : _answer != null
                ? theme.textTheme.bodyMedium
                : theme.textTheme.bodySmall,
          ),
        ),
      ],
    );
  }
}
