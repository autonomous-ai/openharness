import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart' show kIsWeb;

import '../../shared/widgets/section_scaffold.dart';
import '../../shared/widgets/setting_row.dart';
import '../../shared/widgets/product_feedback.dart';
import '../../state/app_state.dart';
import '../../measurement/setup_usage_choice.dart';
import '../../measurement/task_feedback.dart';
import '../../measurement/product_measurement.dart';

typedef UsagePreferenceRequest = Future<Map<String, dynamic>> Function({
  bool? enabled,
});

class PrivacySection extends StatelessWidget {
  const PrivacySection({super.key, required this.notifier});
  final AppNotifier notifier;

  @override
  Widget build(BuildContext context) => SectionScaffold(
    title: 'Privacy',
    subtitle: 'Choose what you share to help improve Harness.',
    child: ProductUsageSetting(notifier: notifier),
  );
}

/// The same saved preference before and after sign-in. Desktop presents one row;
/// the browser keeps its existing Privacy page.
class ProductUsageSetting extends StatelessWidget {
  const ProductUsageSetting({
    super.key,
    required this.notifier,
    this.compact = false,
  });
  final AppNotifier notifier;
  final bool compact;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: notifier,
    builder: (context, _) =>
        notifier.isGuest ||
            (!kIsWeb && notifier.status != AppStatus.authenticated)
        ? notifier.productMeasurement.surface == 'web'
              ? const Text('Product usage sharing is available after sign-in.')
              : SetupUsageChoice(measurement: notifier.productMeasurement)
        : ProductUsagePreference(
            key: ObjectKey(notifier.api),
            compact: compact,
            request: ({bool? enabled}) async {
              final value = await notifier.productUsageSettings(
                enabled: enabled,
              );
              notifier.productMeasurement.savedChoice(
                value,
                explicit: enabled != null,
              );
              await notifier.productMeasurement.setupChoiceSaved;
              return value;
            },
            feedback: notifier.api.productUsageFeedback,
            measurement: notifier.productMeasurement,
          ),
  );
}

/// This switch shows the server's saved answer, never an optimistic default.
class ProductUsagePreference extends StatefulWidget {
  const ProductUsagePreference({
    super.key,
    required this.request,
    this.feedback,
    this.measurement,
    this.compact = false,
  });
  final UsagePreferenceRequest request;
  final ProductFeedbackRequest? feedback;
  final ProductMeasurement? measurement;
  final bool compact;

  @override
  State<ProductUsagePreference> createState() => _ProductUsagePreferenceState();
}

class _ProductUsagePreferenceState extends State<ProductUsagePreference> {
  bool? _enabled;
  bool _busy = true, _details = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _read();
  }

  Future<void> _read({bool? enabled}) async {
    if (!mounted) return;
    if (widget.compact && (enabled != null || _error != null)) {
      ScaffoldMessenger.of(context).hideCurrentSnackBar();
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final result = await widget.request(enabled: enabled);
      if (!mounted) return;
      if (result['enabled'] is! bool) throw const FormatException();
      setState(() {
        _enabled = result['enabled'] as bool;
      });
    } catch (_) {
      if (mounted) {
        setState(() {
          _error = enabled == null
              ? 'Couldn’t load this setting. Update Harness or try again.'
              : 'Couldn’t confirm the change. Reload to check your saved setting.';
          // An ambiguous write must not leave a switch claiming the old value is still saved.
          if (enabled != null) _enabled = null;
        });
        if (widget.compact) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text(_error!),
              action: SnackBarAction(label: 'Reload', onPressed: () => _read()),
            ),
          );
        }
      }
    } finally {
      if (mounted) {
        setState(() {
          _busy = false;
        });
      }
    }
  }

  Widget get _control => _enabled == null
      ? _busy
            ? const SizedBox.square(
                dimension: 20,
                child: CircularProgressIndicator(strokeWidth: 2),
              )
            : const Text('Unavailable')
      : Switch(
          key: const ValueKey('product-usage-sharing'),
          value: _enabled!,
          onChanged: _busy ? null : (value) => _read(enabled: value),
        );

  @override
  Widget build(BuildContext context) => widget.compact
      // One row of Settings ▸ Experimental, drawn like the experiments around it: a title over one line of what it
      // does. A bare title with its switch beside it, above the page, read as something apart (owner, 2026-10-17).
      ? SettingRow(
          title: 'Share product usage data',
          detail: productUsageDetail,
          controlSemanticLabel: 'Share product usage data',
          control: _control,
        )
      : SingleChildScrollView(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              SettingRow(
                title: 'Share product usage data',
                detail: productUsageDetail,
                controlSemanticLabel: 'Share product usage data',
                control: _control,
                footer: const Text(
                  'Applies to every computer and app signed in to this account. '
                  'Turning this off stops new product usage reports. Essential service and security records are separate.',
                ),
              ),
              if (_error != null) ...[
                const SizedBox(height: 12),
                Text(_error!),
                Align(
                  alignment: Alignment.centerLeft,
                  child: TextButton(
                    onPressed: _busy ? null : () => _read(),
                    child: const Text('Reload'),
                  ),
                ),
              ],
              const SizedBox(height: 8),
              Align(
                alignment: Alignment.centerLeft,
                child: TextButton(
                  onPressed: () => setState(() {
                    _details = !_details;
                  }),
                  child: Text(
                    _details ? 'Hide shared fields' : 'See what’s shared',
                  ),
                ),
              ),
              if (_details) ...[
                const SizedBox(height: 8),
                const SelectableText(
                  'Shared fields\n'
                  '• UTC day and a random report receipt to prevent duplicate counts\n'
                  '• Active and working computer counts; first and repeat work\n'
                  '• Desktop and terminal app opens\n'
                  '• The days you used Harness, which apps you used, whether an agent worked and your sign-up day, under a coded ID instead of your account; kept 10 days, then only as combined totals\n'
                  '• Daily counts, by account. For each computer that has had a dial: its system and Harness version; how many of each agent ran in each app, such as Claude Code in Terminal; and how many turns your agents took, as a range. For each dial: its model and firmware; whether it was connected and used, and how often it disconnected; how often you spoke to it, whether each message arrived or why not, how long it was, as short, middle or long, and the language set on the dial; how often it rang, whether you answered on it or elsewhere, and how soon; how often you pressed Reply, Clarify, Dismiss, allow or deny; and how often a tap opened an agent or failed to. Kept 10 weeks; the first and last day of each dial, 13 months after its last. A few people at Autonomous can read them, and each reading is logged. Deleted when you turn sharing off.\n'
                  '• Agent turns started, ended, or interrupted (including automated work)\n'
                  '• Turn durations: under 10 seconds, 10–60 seconds, 1–5 minutes, or over 5 minutes\n'
                  '• Launch, resume, restart, model change and history request outcomes, fixed failure categories and wait buckets\n'
                  '• Dial use: days connected, used and returned to; time to first agent; agents shown by engine, host and app (from a fixed list); voice and tap results; how long agents wait for you; agents\' notices to the dial and whether the dial skill is installed; seconds of voice turned into text\n'
                  '• First response waits, missing responses and error-event counts; first-launch 24-hour response counts and D1/D7/D28 working-day returns\n'
                  '• A fixed feedback answer only when you choose to send one\n'
                  '• Protocol version and the revision of your sharing preference\n\n'
                  'Desktop and CLI also share separate release and operating-system totals; '
                  'fixed startup, viewer-load, update-apply, reconnect and resume-to-work outcomes; '
                  'coarse memory, CPU and frame-time buckets; and counts of errors and interrupted app runs. '
                  'The Mac app also shares counts of long stalls, by a fixed list of places. '
                  'These totals carry no error text, stack trace, device specification or browsing address. '
                  'Local day flags measure explicit composer work and weekly use; they are never uploaded. '
                  'The last app run keeps only local restart/update control flags, removed when sharing is off. '
                  'Feedback views, answers and dismissals are counted without linking them to a task.\n\n'
                  'Older apps contribute connection, remote-session, and turn-start totals. '
                  'These event counts are separate from active computer counts.\n\n'
                  'Sign-in checks your preference. Account, computer, and agent identifiers are not stored '
                  'with the combined totals. The 10-day daily records use a coded ID instead of your account '
                  'and are deleted when you turn sharing off. Queued local counters older than 35 days are discarded when Tim next runs. '
                  'Server retry receipts are scheduled to expire 4 to 5 days after the report day; combined totals after 13 months. Background cleanup may lag. '
                  'Combined totals cannot be removed for one person. Reports keep a history for one person only in those 10-day records and in the daily counts by account. '
                  'Previously collected activity records expire after 35 days. '
                  'Fixed setup, sign-in, connection, viewer and update-stage outcomes; first and repeat feature use; weekly and monthly returns. '
                  'Optional task feedback sends only your selected outcome or reason. '
                  'A turn ending does not tell us whether your task succeeded.',
                ),
              ],
              if (_enabled == true && widget.feedback != null) ...[
                if (!kIsWeb)
                  TextButton(
                    onPressed: () => showTaskFeedback(
                      context,
                      choice: widget.request,
                      send: widget.feedback!,
                      measurement: widget.measurement,
                    ),
                    child: const Text('Rate task outcome'),
                  ),
                ProductFeedback(
                  send: widget.feedback!,
                  onShown: widget.measurement?.observer(
                    ProductHealthMeasure.feedbackReasonShown,
                  ),
                  onAnswered: widget.measurement?.observer(
                    ProductHealthMeasure.feedbackReasonAnswered,
                  ),
                  onDismissed: widget.measurement?.observer(
                    ProductHealthMeasure.feedbackReasonDismissed,
                  ),
                ),
              ],
            ],
          ),
        );
}
