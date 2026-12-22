import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:harness/shared/theme/app_icons.dart';
import 'package:harness/terminal/terminal_text.dart';

import '../accounts/account_lines.dart';
import '../accounts/accounts_models.dart';
import '../core/codex_profiles.dart';
import '../state/app_state.dart';
import '../shared/theme/app_theme.dart' as grid;
import '../shared/widgets/app_select_field.dart';

/// The Codex account a new agent starts on, by its name: that computer's accounts, System default first. Accounts come
/// by sign-in alone (Settings ▸ Accounts); each one's folder comes from the harness CLI on [machineId]
/// (`AppNotifier.listCodexProfiles`), which is where the agent starts.
class CodexAccountField extends StatefulWidget {
  const CodexAccountField({
    super.key,
    required this.notifier,
    required this.machineId,
    required this.value,
    required this.onChanged,
    this.onBusyChanged,
    this.observedPaths = const {},
    this.textStyle,
    this.valueChosen = false,
  });

  final AppNotifier notifier;
  final String machineId;
  final LocalCodexProfile? value;
  final ValueChanged<LocalCodexProfile?> onChanged;
  final ValueChanged<bool>? onBusyChanged;
  final Set<String> observedPaths;
  final TextStyle? textStyle;
  final bool valueChosen;

  @override
  State<CodexAccountField> createState() => _CodexAccountFieldState();
}

class _CodexAccountFieldState extends State<CodexAccountField> {
  List<LocalCodexProfile> _folders = const [];

  /// The accounts there were as [_folders] were asked for.
  Set<String> _foldersFor = const {};
  bool _loading = true;
  late bool _hasChosen = widget.valueChosen;
  bool _failed = false;
  int _loadGeneration = 0;

  @override
  void initState() {
    super.initState();
    widget.notifier.accounts.addListener(_accountsChanged);
    _load();
  }

  @override
  void didUpdateWidget(CodexAccountField oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.notifier != widget.notifier) {
      oldWidget.notifier.accounts.removeListener(_accountsChanged);
      widget.notifier.accounts.addListener(_accountsChanged);
    }
    if (oldWidget.machineId != widget.machineId ||
        oldWidget.notifier != widget.notifier) {
      _folders = [];
      _hasChosen = widget.valueChosen;
      _load();
    } else if (!setEquals(oldWidget.observedPaths, widget.observedPaths)) {
      _load();
    }
  }

  @override
  void dispose() {
    widget.notifier.accounts.removeListener(_accountsChanged);
    super.dispose();
  }

  /// An account added since the folders were read, here or from another computer, has no folder here yet: they are
  /// read again, once for each account the last read was not asked for.
  void _accountsChanged() {
    if (!_loading && !_failed && !_foldersFor.containsAll(_accountIds)) {
      unawaited(_readFolders());
    }
  }

  Set<String> get _accountIds =>
      codexAccountIds(widget.notifier.accounts.of(widget.machineId));

  List<LocalCodexProfile> get _accounts => accountFolders(
    widget.notifier.accounts.of(widget.machineId),
    AccountEngine.codex,
    _folders,
  );

  /// The account the agent starts on while nobody picks one, Settings ▸ Accounts' for new agents, as the computer's
  /// accounts say: named also when its folder did not load or is not listed. Null for System default.
  EngineAccount? get _inUse {
    if (_hasChosen || widget.value != null) return null;
    final account = widget.notifier.accounts.forNewAgents(
      widget.machineId,
      'codex',
    );
    return account == null || account.isDefault ? null : account;
  }

  Future<void> _load() {
    unawaited(widget.notifier.accounts.refresh(widget.machineId));
    return _readFolders();
  }

  Future<void> _readFolders() async {
    final generation = ++_loadGeneration;
    final accounts = _accountIds;
    setState(() {
      _loading = true;
      _failed = false;
    });
    // initState/didUpdateWidget can run during the parent's build. Report busy
    // after that build, before any user input can submit the default account.
    await Future<void>.value();
    if (!mounted || generation != _loadGeneration) return;
    _reportBusy();
    final result = await widget.notifier.listCodexProfiles(
      widget.machineId,
      observedPaths: widget.observedPaths,
    );
    if (!mounted || generation != _loadGeneration) return;
    final failed = result['error'] is String;
    setState(() {
      _folders = failed
          ? const []
          : [
              for (final raw
                  in result['profiles'] as List<dynamic>? ?? const [])
                LocalCodexProfile.fromJson(
                  Map<String, dynamic>.from(raw as Map),
                ),
            ];
      if (!failed) _foldersFor = accounts;
      _failed = failed;
      _loading = false;
    });
    _reportBusy();
  }

  void _reportBusy() => widget.onBusyChanged?.call(_loading);

  void _select(LocalCodexProfile? account) {
    setState(() => _hasChosen = true);
    widget.onChanged(account);
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: widget.notifier.accounts,
    builder: (context, _) => _field(context),
  );

  Widget _field(BuildContext context) {
    TerminalFontScope.watch(context);
    // The accounts as they are now, never the copy picked: one signed out or removed since is said below.
    final choices = {for (final account in _accounts) account.path: account};
    final problem = codexPickProblem(
      widget.notifier.accounts,
      widget.machineId,
      widget.value,
    );
    final inUse = _inUse;
    final inUseRow = _accounts
        .where((each) => each.id == inUse?.id)
        .firstOrNull;
    final textStyle =
        widget.textStyle ??
        grid.AppType.body(color: grid.AppPalette.textPrimary);
    final height = math.max(
      34.0,
      MediaQuery.textScalerOf(context)
                  .scale(textStyle.fontSize ?? grid.AppType.monoSize) *
              1.35 +
          14,
    );
    return Wrap(
      spacing: 8,
      runSpacing: 6,
      crossAxisAlignment: WrapCrossAlignment.center,
      children: [
        SizedBox(
          width: 252 * math.min(1.4, grid.appTextScaleOf(context)),
          height: height,
          child: AppSelectField<String>(
            key: const Key('new-agent-codex-account-field'),
            height: height,
            textStyle: widget.textStyle,
            radius: widget.textStyle == null ? null : 2,
            // An account in use with no row here is none of the rows, System default neither.
            value: widget.value?.path ?? inUseRow?.path ?? inUse?.id ?? '',
            options: [
              const SelectOption(value: '', label: kSystemDefault),
              for (final account in choices.values)
                SelectOption(
                  value: account.path,
                  label: account.label,
                  note: account.note,
                  enabled: account.why == null,
                ),
            ],
            onChanged: (value) => _select(choices[value]),
            trigger: Row(
              children: [
                Expanded(
                  child: Text(
                    'Account: ${widget.value?.label ?? (_loading
                            ? 'Loading…'
                            : inUse == null
                            ? kSystemDefault
                            : accountName(inUse))}',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: textStyle,
                  ),
                ),
                const SizedBox(width: 8),
                Icon(
                  AppIcons.chevronDown,
                  size: 16,
                  color: grid.AppPalette.textSecondary,
                ),
              ],
            ),
          ),
        ),
        if (problem != null)
          Text(
            problem,
            style: grid.AppType.body(
              color: Theme.of(context).colorScheme.error,
            ),
          ),
        if (_failed) ...[
          Text(
            'Could not load accounts.',
            style: grid.AppType.body(
              color: Theme.of(context).colorScheme.error,
            ),
          ),
          TextButton(onPressed: _load, child: const Text(kTryAgain)),
        ],
      ],
    );
  }
}
