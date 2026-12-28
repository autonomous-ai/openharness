import 'dart:async';

import 'package:flutter/material.dart';

import '../../devices/device_hosts.dart';
import '../../logging/app_log.dart';
import '../../shared/theme/app_theme.dart';
import '../../shared/widgets/app_dialog.dart';
import '../../shared/widgets/app_select_field.dart';
import '../../shared/widgets/section_heading.dart';
import '../../shared/widgets/section_scaffold.dart';
import '../../shared/widgets/setting_row.dart';
import '../../shared/widgets/skeleton.dart';
import '../../state/app_state.dart';
import '../../state/chief_settings.dart';
import 'chief_ask.dart';

/// Settings ▸ Chief. Only the paired computer has a copy of these settings.
class ChiefSection extends StatefulWidget {
  const ChiefSection({super.key, required this.notifier});

  final AppNotifier notifier;

  @override
  State<ChiefSection> createState() => _ChiefSectionState();
}

class _ChiefSectionState extends State<ChiefSection> {
  late final _app = widget.notifier;
  late final _account = _app.currentUser?.id;
  late final _generation = _app.accountGeneration;
  MachineState? _target;
  String? _computer;
  ChiefSettings? _settings;
  ChiefFailure? _error;
  bool _busy = false;
  int _request = 0;
  Key _askKey = UniqueKey();

  bool get _current =>
      _account != null &&
      _account == _app.currentUser?.id &&
      _generation == _app.accountGeneration;

  List<DeviceHost> get _hosts => [
    if (_current && _app.devicesEnabled)
      for (final host in _app.deviceHosts.hosts)
        if (_app.machineStates[host.id]?.isOwnComputer == true) host,
  ];

  @override
  void initState() {
    super.initState();
    _app.deviceHosts.addListener(_hostsChanged);
    _app.addListener(_checkTarget);
    _app.sessionLocked.addListener(_lockChanged);
    unawaited(_load());
  }

  @override
  void dispose() {
    _app.removeListener(_checkTarget);
    _app.deviceHosts.removeListener(_hostsChanged);
    _app.sessionLocked.removeListener(_lockChanged);
    super.dispose();
  }

  void _lockChanged() {
    // A lock and unlock can both arrive before the next frame.
    setState(() => _askKey = UniqueKey());
    if (!_app.sessionLocked.value && _computer == null) unawaited(_load());
  }

  void _hostsChanged() {
    _checkTarget();
    setState(() {});
  }

  void _checkTarget() {
    final target = _target;
    if (target == null) return;
    final id = target.machine.machineId;
    if (_current &&
        identical(target, _app.machineStates[id]) &&
        target.isOwnComputer &&
        _app.deviceHosts.host(id)?.online == true) {
      return;
    }
    setState(() {
      _request++;
      _target = null;
      _busy = false;
      _settings = null;
      _error = ChiefFailure.offline;
    });
  }

  /// A Pro already seen in Devices is the best first guess. Only the host
  /// can confirm a pairing. Stop looking as soon as one answers.
  Iterable<DeviceHost> _candidates() {
    final online = _hosts.where((h) => h.online);
    bool pro(DeviceHost h) => h.devices.any((d) => d.attached && d.isPro);
    return online.where(pro).followedBy(online.where((h) => !pro(h))).take(12);
  }

  Future<void> _load({
    DeviceHost? host,
    Map<String, Object>? edit,
    bool changed = false,
  }) async {
    if (_busy || !_current || _app.sessionLocked.value) return;
    final request = ++_request;
    bool current() => mounted && request == _request && _current;
    setState(() {
      _error = null;
      _busy = true;
      if (edit == null) {
        _settings = null;
        _askKey = UniqueKey();
      }
    });
    ChiefFailure failure = ChiefFailure.offline;
    final candidates = host == null ? _candidates() : [host];
    for (final candidate in candidates) {
      _computer = candidate.id;
      _target = _app.machineStates[candidate.id];
      try {
        final result = await _app.chiefRequest(
          candidate.id,
          edit ?? const {'op': 'get'},
        );
        if (!current()) return;
        if (edit != null && result.revision <= _settings!.revision) {
          throw ChiefFailure.changed;
        }
        setState(() {
          _settings = result;
          _busy = false;
          if (changed) _error = ChiefFailure.changed;
        });
        return;
      } on ChiefFailure catch (error) {
        if (!current()) return;
        // Another window or the Pro got there first. Read that computer
        // once, without applying the person's choice to a different revision.
        if (edit != null && error == ChiefFailure.changed) {
          _busy = false;
          return _load(host: candidate, changed: true);
        }
        failure = error;
      }
    }
    appLog.debug('chief', 'request failed: ${failure.name}');
    setState(() {
      _busy = false;
      _settings = null;
      _error = failure;
    });
  }

  void _edit(DeviceHost host, ChiefSettings shown, Map<String, Object> change) {
    // A Forget confirmation can outlive both the computer and its snapshot.
    if (!mounted ||
        !identical(shown, _settings) ||
        !identical(_app.machineStates[host.id], _target)) {
      return;
    }
    unawaited(_load(host: host, edit: {...change, 'revision': shown.revision}));
  }

  Future<String> _ask(DeviceHost host, Key key, String question) {
    if (!mounted ||
        key != _askKey ||
        !_current ||
        _target == null ||
        !identical(_target, _app.machineStates[host.id])) {
      throw ChiefFailure.offline;
    }
    return _app.askChief(host.id, question);
  }

  Widget _computerRow(List<DeviceHost> hosts, DeviceHost? host) {
    final first = host ?? hosts.firstOrNull;
    return Row(
      children: [
        Expanded(
          child: hosts.length > 1 && !_busy
              ? Align(
                  alignment: Alignment.centerLeft,
                  child: AppSelectField<String>(
                    semanticLabel: 'Computer',
                    width: 264,
                    value: first!.id,
                    options: [
                      for (final item in hosts)
                        SelectOption(
                          value: item.id,
                          label: item.name,
                          note: item.online ? null : 'Offline',
                          enabled: item.online,
                        ),
                    ],
                    onChanged: (id) => unawaited(
                      _load(host: hosts.firstWhere((h) => h.id == id)),
                    ),
                  ),
                )
              : Text(first?.name ?? '', style: AppType.label()),
        ),
        const SizedBox(width: 8),
        TextButton(
          onPressed: _busy ? null : () => unawaited(_load(host: host)),
          child: Text(_busy && _settings != null ? 'Saving…' : 'Refresh'),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    final hosts = _hosts;
    final host = hosts.where((h) => h.id == _computer).firstOrNull;
    final data = _settings;
    final askKey = _askKey;
    final message = switch (_error) {
      ChiefFailure.unavailable =>
        'Chief is unavailable. Check the paired computer and refresh.',
      ChiefFailure.offline => 'Reconnect the paired computer, then refresh.',
      ChiefFailure.unsupported =>
        'Update Harness on the paired computer, then refresh.',
      ChiefFailure.changed =>
        'Chief changed elsewhere. Review your settings and try again.',
      ChiefFailure.invalid =>
        'Couldn’t read these settings. Update Harness and refresh.',
      ChiefFailure.failed => 'Couldn’t confirm the settings. Refresh to check.',
      null => null,
    };
    return SectionScaffold(
      title: 'Chief',
      child: SingleChildScrollView(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (!_current)
              const Text('Sign in to manage Chief.')
            else if (_app.sessionLocked.value)
              const Text('Unlock this computer to use Chief.')
            else ...[
              _computerRow(hosts, host),
              const SizedBox(height: 16),
              if (data != null && host != null) ...[
                ChiefAsk(
                  key: askKey,
                  onAsk: (question) => _ask(host, askKey, question),
                ),
                const SizedBox(height: 16),
              ],
              if (message != null) ...[
                Semantics(liveRegion: true, child: Text(message)),
                const SizedBox(height: 16),
              ],
              if (data != null && host != null)
                ChiefControls(
                  settings: data,
                  onChange: _busy
                      ? null
                      : (change) => _edit(host, data, change),
                )
              else if (_busy)
                SkeletonList(
                  rows: 3,
                  semanticsLabel: 'Loading Chief',
                  itemBuilder: (_, _) => const SkeletonListTile(leading: 0),
                ),
            ],
          ],
        ),
      ),
    );
  }
}

class ChiefControls extends StatelessWidget {
  const ChiefControls({
    super.key,
    required this.settings,
    required this.onChange,
  });

  final ChiefSettings settings;
  final ValueChanged<Map<String, Object>>? onChange;

  static List<SelectOption<ChiefMode>> _options(ChiefCategory category) => [
    SelectOption(
      value: ChiefMode.ask,
      label: 'Ask',
      detail: switch (category) {
        ChiefCategory.alerts => 'Keep the usual local order.',
        ChiefCategory.testHelp => 'Show repeated test failures in Decisions.',
        ChiefCategory.followups ||
        ChiefCategory.replies => 'You choose the wording.',
      },
    ),
    SelectOption(
      value: ChiefMode.recommend,
      label: 'Recommend',
      detail: switch (category) {
        ChiefCategory.alerts => 'Rank waiting decisions.',
        ChiefCategory.testHelp => 'Suggest a next step for review.',
        ChiefCategory.followups => 'Draft a status check. You press Send.',
        ChiefCategory.replies => 'Offer a draft when you open a question.',
      },
    ),
    SelectOption(
      value: ChiefMode.act,
      label: 'Act',
      detail: switch (category) {
        ChiefCategory.alerts => 'Rank decisions and quietly group routine results. Questions stay visible.',
        ChiefCategory.testHelp =>
          'After two matching failures, send one status check or ask the worker to compare settings with a matching pass and rerun.',
        ChiefCategory.followups =>
          'Send one session a fixed status check only on your exact request.',
        ChiefCategory.replies =>
          'Say “Reply, …” to send your exact words to the selected question.',
      },
    ),
  ];

  Future<void> _forget(
    BuildContext context,
    ChiefEntry entry,
    String kind,
  ) async {
    final confirmed = await showAppDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text('Forget $kind?'),
        content: Text('Chief will stop using this $kind.'),
        actions: [
          TextButton(
            autofocus: true,
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            style: dangerButtonStyle(),
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Forget'),
          ),
        ],
      ),
    );
    if (confirmed == true && context.mounted) {
      onChange?.call({'op': 'forget', 'id': entry.id});
    }
  }

  Widget _mode(ChiefCategory category) {
    final label = switch (category) {
      ChiefCategory.alerts => 'Alerts',
      ChiefCategory.followups => 'Follow-ups',
      ChiefCategory.replies => 'Replies',
      ChiefCategory.testHelp => 'Test help',
    };
    final options = _options(category);
    final current = options.firstWhere(
      (option) => option.value == settings.modes[category],
    );
    return SettingRow(
      title: label,
      detail: current.detail,
      control: SizedBox(
        width: SettingRow.controlWidth,
        child: onChange == null
            ? Text(current.label)
            : AppSelectField<ChiefMode>(
                semanticLabel: label,
                menuWidth: 300,
                menuAlignedToEnd: true,
                wrapDetails: true,
                options: options,
                value: current.value,
                onChanged: (mode) => onChange!({
                  'op': 'mode',
                  'category': category.name,
                  'mode': mode.name,
                }),
              ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final category in settings.modes.keys) ...[
          _mode(category),
          const SizedBox(height: 8),
        ],
        Text(
          'Only you can grant agent permissions.',
          style: Theme.of(context).textTheme.bodySmall,
        ),
        for (final (title, kind, entries) in [
          ('Personal preferences', 'preference', settings.preferences),
          ('Recent decisions', 'decision', settings.history),
        ])
          if (entries.isNotEmpty) ...[
            const SizedBox(height: 24),
            SectionHeading(title),
            for (final entry in entries)
              SettingRow(
                title: entry.text,
                controlSpace: 88,
                controlSemanticLabel: 'Forget $kind, ${entry.text}',
                control: TextButton(
                  onPressed: onChange == null
                      ? null
                      : () => _forget(context, entry, kind),
                  child: const Text('Forget'),
                ),
              ),
          ],
      ],
    );
  }
}
