import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart' show kIsWeb;

import '../../shared/widgets/section_scaffold.dart';
import '../../shared/widgets/setting_row.dart';
import '../../shared/widgets/product_feedback.dart';
import '../../state/app_state.dart';
import '../../measurement/setup_usage_choice.dart';
import '../../measurement/task_feedback.dart';
import '../../measurement/product_measurement.dart';
import '../../measurement/usage_shared_fields.dart';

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

/// The same saved preference before and after sign-in. Desktop presents one row, with what is shared a click away
/// in it; the browser keeps its existing Privacy page.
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
  bool _busy = true;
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
          footer: const UsageSharedFields(),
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
              // Keyed: the error above and the feedback below come and go together, and the open text must stay open.
              const UsageSharedFields(key: ValueKey('usage-shared-fields')),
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
