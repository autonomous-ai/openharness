import 'dart:async';

import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import 'package:harness_mobile/accounts/account_lines.dart';
import 'package:harness_mobile/accounts/accounts_controller.dart';
import 'package:harness_mobile/accounts/accounts_models.dart';
import 'package:harness_mobile/accounts/automatic_setting.dart';
import 'package:harness_mobile/accounts/now_line.dart';
import 'package:harness_mobile/accounts/sign_in_sheet.dart';
import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/shared/theme/app_type.dart';
import 'package:harness_mobile/shared/widgets/app_dialog.dart';
import 'package:harness_mobile/shared/widgets/skeleton.dart';
import 'package:harness_mobile/state/app_state.dart';
import 'package:harness_mobile/usage/usage_controller.dart';
import 'package:harness_mobile/usage/usage_window.dart';

import 'phone_header.dart';
import 'phone_navigation.dart';
import 'phone_sheet.dart';
import 'phone_status.dart';
import 'settings_row.dart';
import 'tty.dart';

/// The Settings ▸ Accounts row, in Usage's place (#6278): its value is the account closest to its end, as the page's rows
/// say it. While Settings is in front it holds each of the person's own computers' lists open, so they are read as it
/// opens, and not again within a minute, and what a Harness from before accounts says ([AppNotifier.olderUsage]); a
/// computer shared with them is never among them.
class AccountsSettingsRow extends StatefulWidget {
  const AccountsSettingsRow({super.key, required this.notifier});

  final AppNotifier notifier;

  @override
  State<AccountsSettingsRow> createState() => _AccountsSettingsRowState();
}

class _AccountsSettingsRowState extends State<AccountsSettingsRow>
    with WidgetsBindingObserver {
  AppNotifier get _notifier => widget.notifier;

  /// The computers whose lists it holds open, each by a form of its own: a form names one computer.
  final _forms = <String, Object>{};

  /// Settings is in front: not in a pocket.
  bool _inFront = true;

  /// What it said last while Settings is open, worded anew as of each drawing: a read that fails or is slow leaves it,
  /// rather than a value that comes and goes, and a reset that has passed since is not said as still to come (#6267).
  /// Nothing of it outlives the page, or the account.
  String? Function(DateTime now)? _said;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _notifier.addListener(_openEach);
    _comeInFront();
  }

  void _comeInFront() {
    _inFront = true;
    _notifier.openOlderUsage(this);
    _openEach();
  }

  void _goAway() {
    _inFront = false;
    _notifier.closeOlderUsage(this);
    for (final form in _forms.values) {
      _notifier.accounts.closeFor(form);
    }
    _forms.clear();
  }

  /// Holds open each own computer not held yet: one may be linked, or listed, while Settings is open.
  void _openEach() {
    if (!_inFront) return;
    for (final machine in _notifier.accountsMachines) {
      final id = machine.machine.machineId;
      if (_forms.containsKey(id)) continue;
      _notifier.accounts.openForNames(_forms[id] = Object(), id);
    }
  }

  /// In a pocket nothing is asked for it; back in front, each list older than a minute is read.
  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    switch (state) {
      case AppLifecycleState.hidden || AppLifecycleState.paused:
        if (_inFront) _goAway();
      case AppLifecycleState.resumed:
        if (!_inFront) _comeInFront();
      case AppLifecycleState.inactive || AppLifecycleState.detached:
        break;
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _notifier.removeListener(_openEach);
    _goAway();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final now = _notifier.syncClock();
    // Signed out, or none of the person's own: nothing said before stands.
    if (_notifier.accountsMachines.isEmpty) _said = null;
    _said = _closestToEnd(now) ?? _said;
    return SettingsRow(
      title: 'Accounts',
      value: _said?.call(now),
      onTap: () =>
          Navigator.of(context)
              .push(phoneRoute((_) => AccountsPage(notifier: _notifier))),
    );
  }

  /// Of the accounts signed in on the person's own computers, the one closest to its end as of [now], as its row says it:
  /// Limited before any that runs, else the fullest week. One account on two computers is one figure, its newest
  /// ([AccountsController.usageOf]); an older Harness's figure counts as its line says it. Null while nothing is read: no
  /// figure is never 0%. What it gives words that reading as of the time it is asked.
  String? Function(DateTime now)? _closestToEnd(DateTime now) {
    ({bool limited, double used, String? Function(DateTime) line})? closest;
    void consider(bool limited, double used, String? Function(DateTime) line) {
      final other = closest;
      if (other == null ||
          limited && !other.limited ||
          limited == other.limited && used > other.used) {
        closest = (limited: limited, used: used, line: line);
      }
    }

    final accounts = _notifier.accounts;
    for (final machine in _notifier.accountsMachines) {
      for (final engine in accounts.of(machine.machine.machineId)) {
        for (final account in engine.accounts) {
          if (account.state != AccountState.signedIn) continue;
          final usage = accounts.usageOf(account);
          String? line(DateTime at) =>
              limitLine(account, usage, at) ??
              switch (usage?.shown(at)) {
                final shown? => figureUsed(shown),
                null => null,
              };
          if (limitLine(account, usage, now) != null) {
            consider(true, 100, line);
          } else if (usage?.shown(now) case final shown?) {
            consider(false, shown.usedPercent, line);
          }
        }
      }
    }
    for (final account in _notifier.olderUsage.accounts) {
      final reading = account.reading, figure = reading.figureAt(now);
      if (!reading.hasFigures || figure == null) continue;
      consider(
        reading.limitedUntil(now) != null,
        figure.usedPercent,
        (at) => reading.figureAt(at) == null ? null : reading.figureLine(at),
      );
    }
    return closest?.line;
  }
}

/// A computer, by its id, and one of its accounts where that is known.
typedef AccountsPlace = ({String machineId, String? accountId});

/// Settings ▸ Accounts: the Claude Code and Codex accounts on each of the person's computers, what is used of them, and
/// the one new agents start on. An account is added and signed in to as on the Desktop's page: its computer runs the
/// login, and its page opens on the phone.
class AccountsPage extends StatefulWidget {
  const AccountsPage({
    super.key,
    required this.notifier,
    this.opensOn,
    this.signInTo,
  });

  final AppNotifier notifier;

  /// What is brought into view as it opens: the account, where it is known and its computer's list has it, else that
  /// computer's accounts.
  final AccountsPlace? opensOn;

  /// The account it begins to sign in to, as that row's `Sign in` does: as it opens, or once a list has it.
  final SignInFinder? signInTo;

  @override
  State<AccountsPage> createState() => _AccountsPageState();
}

class _AccountsPageState extends State<AccountsPage>
    with WidgetsBindingObserver {
  /// Keeps the ages and countdowns right while the page is in front. It asks nobody.
  Timer? _redraw;

  AccountsController get _accounts => widget.notifier.accounts;
  AutomaticSwitch get _automatic => widget.notifier.automaticSwitch;

  /// From a press until what it started is over, its sheet too: a second press starts nothing.
  bool _busy = false;

  /// Where an account is being added. Nothing else can be pressed meanwhile, so that its sheet opens over nothing else.
  _Place? _adding;

  /// Why the last one was not added, under its button.
  (_Place, String)? _addError;

  /// The sign-in the page was opened for, until it or anything else is started here, or the person touches the page.
  late SignInFinder? _asked = widget.signInTo;

  /// Until every list that can be read is, what is over [AccountsPage.opensOn]'s section grows, and it is brought into
  /// view again.
  late bool _follows = widget.notifier.accountsMachines.any(
    (each) => each.machine.machineId == widget.opensOn?.machineId,
  );
  final _opensOn = GlobalKey();

  /// Where it was last scrolled to: anywhere else, the person has scrolled since.
  double? _at;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _accounts.addListener(_beginAsked);
    _comeInFront();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _beginAsked();
    });
  }

  /// Begins it once its account is found, unless the page is on its way out.
  void _beginAsked() {
    final asked = _asked?.call();
    if (asked == null || ModalRoute.of(context)?.isCurrent == false) return;
    final (:machineId, :engine, :account) = asked;
    final machine = widget.notifier.accountsMachines
        .where((each) => each.machine.machineId == machineId)
        .firstOrNull;
    if (machine == null) return;
    unawaited(
      _once(
        () => _signIn(machine, engine, AccountNotHere(account)),
        place: (machineId, engine),
      ),
    );
  }

  /// Brings that section into view after this frame, until the lists are read or the person has scrolled.
  void _follow() => WidgetsBinding.instance.addPostFrameCallback((_) {
    final section = _opensOn.currentContext;
    if (!mounted || !_follows || section == null) return;
    final position = Scrollable.of(section).position;
    if (_at != null && position.pixels != _at) {
      _follows = false;
      return;
    }
    unawaited(position.ensureVisible(section.findRenderObject()!));
    _at = position.pixels;
    // An offline computer is never asked: its section says so, and stays as it is until it is back.
    _follows = widget.notifier.accountsMachines.any(
      (each) =>
          !phoneMachineAway(each) &&
          _accounts.statusOf(each.machine.machineId) == AccountsStatus.reading,
    );
  });

  void _comeInFront() {
    _accounts.open();
    _automatic.open();
    widget.notifier.openOlderUsage(this);
    _redraw ??= Timer.periodic(
      const Duration(minutes: 1),
      (_) => setState(() {}),
    );
  }

  void _goAway() {
    _accounts.close();
    _automatic.close();
    widget.notifier.closeOlderUsage(this);
    _redraw?.cancel();
    _redraw = null;
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    switch (state) {
      case AppLifecycleState.hidden || AppLifecycleState.paused:
        _goAway();
      case AppLifecycleState.resumed:
        if (_redraw == null) _comeInFront();
      case AppLifecycleState.inactive || AppLifecycleState.detached:
        break;
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _accounts.removeListener(_beginAsked);
    _goAway();
    super.dispose();
  }

  /// Runs one press's [start], none while another's runs. What it answers is said under [place]'s `Add account`.
  Future<void> _once(Future<String?> Function() start, {_Place? place}) async {
    if (_busy) return;
    _busy = true;
    _asked = null;
    setState(() => _addError = null);
    try {
      final error = await start();
      if (error != null && place != null && mounted) {
        setState(() => _addError = (place, error));
      }
    } finally {
      _busy = false;
    }
  }

  /// Signs in to [asked] on [machine], or with none to a new one. One that has no folder there is added there first.
  /// Answers why it was not added.
  Future<String?> _signIn(
    MachineState machine,
    AccountEngine engine, [
    AccountToSignIn? asked,
  ]) async {
    final machineId = machine.machine.machineId;
    final machineName = machine.machine.displayName;
    final String id;
    final String? name;
    if (asked case AccountHere(:final account)) {
      // Codex signs the folder out before its page opens.
      if (engine == AccountEngine.codex &&
          account.state != AccountState.signedOut &&
          !await confirmPhoneAction(
            context,
            title: kSignInAgain,
            detail: machineName,
            message: signsOutLine(accountName(account)),
            confirmLabel: kSignIn,
            icon: LucideIcons.logIn300,
            danger: false,
          )) {
        return null;
      }
      id = account.id;
      // Nobody has signed in there yet: it is still being added.
      name = account.key == null ? null : accountName(account);
    } else {
      setState(() => _adding = (machineId, engine));
      final added = await _accounts.add(machineId, engine);
      if (mounted) setState(() => _adding = null);
      if (added.id == null) return added.error;
      id = added.id!;
      name = asked is AccountNotHere ? elsewhereName(asked.account) : null;
    }
    if (!mounted) return null;
    await showSignInSheet(
      context,
      signIn: _accounts.signIn(machineId, engine, id),
      machineName: machineName,
      accountName: name,
    );
    return null;
  }

  Widget _computer(MachineState machine, {String? opensAt}) {
    final id = machine.machine.machineId;
    return _ComputerAccounts(
      key: ValueKey('accounts-$id'),
      accounts: _accounts,
      olderUsage: widget.notifier.olderUsage,
      opensAt: opensAt,
      opensOn: _opensOn,
      machine: machine,
      adding: _adding,
      addError: _addError,
      add: (engine) =>
          unawaited(_once(() => _signIn(machine, engine), place: (id, engine))),
      signIn: (engine, account) => unawaited(
        _once(
          () => _signIn(machine, engine, account),
          // An account that is added first says why it was not under its engine's `Add account`.
          place: (id, engine),
        ),
      ),
    );
  }

  /// [machine]'s accounts, with what [AccountsPage.opensOn] brings into view: its account's row once the list has it,
  /// else the computer.
  Widget _placed(MachineState machine) {
    final place = widget.opensOn;
    if (place == null || place.machineId != machine.machine.machineId) {
      return _computer(machine);
    }
    final account = place.accountId;
    final listed =
        account != null &&
        _accounts
            .of(place.machineId)
            .any((engine) => engine.accounts.any((each) => each.id == account));
    return listed
        ? _computer(machine, opensAt: account)
        : KeyedSubtree(key: _opensOn, child: _computer(machine));
  }

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    return Scaffold(
      backgroundColor: AppPalette.windowBg,
      body: SafeArea(
        bottom: false,
        child: Column(
          children: [
            const PhoneHeader(title: 'Accounts'),
            Expanded(
              child: RefreshIndicator(
                onRefresh: () => Future.wait([
                  _accounts.refresh(),
                  _automatic.refresh(),
                  // A Harness from before accounts: through its minute, which the spinner doesn't wait for.
                  widget.notifier.olderUsage.refresh(),
                ]),
                child: Listener(
                  onPointerDown: (_) => _asked = null,
                  child: ListenableBuilder(
                    listenable: widget.notifier,
                    builder: (context, _) {
                      if (_follows) _follow();
                      // Every computer is laid out, so that the one it opens on can be brought into view: a person has
                      // a few.
                      return SingleChildScrollView(
                        physics: const AlwaysScrollableScrollPhysics(),
                        padding: EdgeInsets.fromLTRB(
                          Tty.origin,
                          0,
                          Tty.origin,
                          MediaQuery.paddingOf(context).bottom + 24,
                        ),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            _AutomaticChoice(_automatic),
                            if (widget.notifier.accountsMachines.isEmpty)
                              const _Line(kLinkComputer, top: 22),
                            for (final machine
                                in widget.notifier.accountsMachines)
                              _placed(machine),
                          ],
                        ),
                      );
                    },
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// A computer's engine, by the computer's id.
typedef _Place = (String, AccountEngine);

/// One computer: its name, and its accounts or why there are none.
class _ComputerAccounts extends StatelessWidget {
  const _ComputerAccounts({
    super.key,
    required this.accounts,
    required this.olderUsage,
    required this.opensAt,
    required this.opensOn,
    required this.machine,
    required this.adding,
    required this.addError,
    required this.add,
    required this.signIn,
  });

  final AccountsController accounts;

  /// What a Harness from before accounts says of its accounts' usage, in place of its accounts.
  final UsageController olderUsage;

  /// The account whose row is brought into view as the page opens, by [opensOn].
  final String? opensAt;
  final GlobalKey opensOn;
  final MachineState machine;

  /// Where an account is being added, on any computer: nothing here can be pressed meanwhile.
  final _Place? adding;
  final (_Place, String)? addError;

  /// Adds an account of the engine here, and signs in to it.
  final void Function(AccountEngine engine) add;
  final void Function(AccountEngine engine, AccountToSignIn account) signIn;

  String get _id => machine.machine.machineId;
  String get _name => machine.machine.displayName;

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    final engines = accounts.of(_id), status = accounts.statusOf(_id);
    final isAway = phoneMachineAway(machine);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(4, 22, 4, 0),
          child: Semantics(
            container: true,
            header: true,
            child: Text(
              _name,
              style: TextStyle(
                color: AppPalette.textPrimary,
                fontSize: 17,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
        ),
        if (accounts.changeFailed(_id))
          Semantics(
            container: true,
            liveRegion: true,
            child: _Line(
              accounts.changeNeedsUpdate(_id)
                  ? updateLine(_name)
                  : changeError(_name),
              isError: true,
            ),
          ),
        if (isAway)
          const _Line('Offline')
        else ...[
          if (status == AccountsStatus.unsupported) ...[
            for (final line in _olderLines(DateTime.now())) _Line(line),
            _Line(updateLine(_name)),
          ] else if (status == AccountsStatus.failed)
            _Line(unreadLine(_name))
          else if (status == AccountsStatus.reading && engines.isEmpty)
            const Padding(
              padding: EdgeInsets.only(top: 8),
              child: Skeleton(
                height: kSettingsRowHeight,
                radius: AppCard.radius,
              ),
            ),
          for (final engine in engines)
            if (engine.accounts.isNotEmpty)
              Column(
                key: ValueKey('accounts-$_id-${engine.engine.name}'),
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  _heading(engine),
                  const SizedBox(height: 8),
                  SettingsGroup(
                    children: [
                      for (final account in engine.accounts) ...[
                        KeyedSubtree(
                          key: account.id == opensAt ? opensOn : null,
                          child: _row(context, engine, account),
                        ),
                        if (engine.moving case final moving?
                            when moving.to == account.id)
                          _MoveLine(
                            moving: moving,
                            to: accountName(account),
                            engine: engine,
                            nameOf: (agentId) =>
                                accounts.agentNameOf(_id, agentId),
                            onStop: () => unawaited(
                              accounts.stopMoving(_id, engine.engine),
                            ),
                          ),
                      ],
                      for (final account in engine.notHere)
                        MergeSemantics(child: _elsewhere(engine, account)),
                    ],
                  ),
                  // What a removal left in the account's folder (#5895).
                  if (accounts.staysNote(_id, engine.engine) case final note?)
                    _Line(note),
                ],
              ),
        ],
      ],
    );
  }

  /// What [machine], from before accounts, said each of its accounts used, or that it gave no answer (#6278). Lines, not
  /// rows: nothing can be done with them from here.
  List<String> _olderLines(DateTime now) {
    final answer = olderUsage.answerOf(_id);
    if (answer == null) return [if (olderUsage.unanswered(_id)) kNoAnswer];
    return [
      for (final reading in answer.readings) ?olderUsageLine(reading, now),
    ];
  }

  /// An engine's name, with how many of its agents are still moving to another account when any are and `Add account`
  /// at its end, and why the last one was not added.
  Widget _heading(EngineAccounts accounts) {
    final engine = accounts.engine;
    final place = (_id, engine);
    final error = addError?.$1 == place ? addError!.$2 : null;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        // At a large text size what is at the end goes under the name.
        Wrap(
          alignment: WrapAlignment.spaceBetween,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            _Line(engine.label, top: 0),
            // Inset as the name is, so wrapped under it they start where it does.
            Padding(
              padding: const EdgeInsetsDirectional.only(start: 4),
              child: Wrap(
                spacing: 8,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  if (accounts.left > 0)
                    Semantics(
                      container: true,
                      liveRegion: true,
                      child: Text(
                        movingAgents(accounts.left),
                        style: TextStyle(
                          color: AppPalette.textSecondary,
                          fontSize: 13,
                          fontFeatures: AppFont.tabularFigures,
                        ),
                      ),
                    ),
                  OutlinedButton.icon(
                    onPressed: adding == null ? () => add(engine) : null,
                    icon: const Icon(LucideIcons.plus300, size: 20),
                    label: Text(adding == place ? kAdding : kAddAccount),
                  ),
                ],
              ),
            ),
          ],
        ),
        if (error != null)
          Semantics(
            liveRegion: true,
            child: _Line(error, top: 0, isError: true),
          ),
      ],
    );
  }

  Widget _row(
    BuildContext context,
    EngineAccounts engine,
    EngineAccount account,
  ) {
    final actions = _actions(context, engine, account);
    final details = _details(account);
    final detail = [
      if (account.paused) kPaused,
      ?usageLine(account, accounts.usageOf(account), DateTime.now()),
    ].join(' · ');
    final idle = adding == null;
    // The computer signs in to an added account alone.
    final signsIn =
        !account.isDefault && account.state == AccountState.signedOut;
    final row = SettingsRow(
      title: accountTitle(account),
      detail: detail.isEmpty ? null : detail,
      value: account.id == engine.newAgents ? kActive : null,
      // Under the words, as an account on another computer has it: at the row's right it cuts the name on a small
      // phone at a large text size.
      below: signsIn
          ? OutlinedButton(
              onPressed: idle
                  ? () => signIn(account.engine, AccountHere(account))
                  : null,
              child: const Text(kSignIn),
            )
          : null,
      onTap: actions.isEmpty && details.isEmpty || !idle
          ? null
          : () => unawaited(
              showPhoneSheet(
                context,
                title: accountName(account),
                place: '${account.engine.label} · $_name',
                // What a later read says fills the lines it opened with.
                rebuildOn: accounts,
                details: () => _details(
                  accounts
                          .of(_id)
                          .expand((each) => each.accounts)
                          .where((each) => each.id == account.id)
                          .firstOrNull ??
                      account,
                ),
                actions: actions,
                sections: [
                  // A card of its own, apart from what can be undone.
                  if (!account.isDefault)
                    PhoneSheetSection(
                      actions: [
                        PhoneSheetAction(
                          icon: LucideIcons.trash2300,
                          label: '$kRemove…',
                          destructive: true,
                          onTap: () => _remove(context, account),
                        ),
                      ],
                    ),
                ],
              ),
            ),
    );
    // Heard as one, also where nothing can be done with it; but merged, a tap on Sign in would be the row's.
    return signsIn ? row : MergeSemantics(child: row);
  }

  /// What is used of [account]'s limits, for the lines over its sheet's actions (#6278): its 5-hour limit and its week,
  /// and each model's own week. None for an account nobody is signed in to. The 5-hour line is left out only where a
  /// reading says the account has no such limit; before any reading it stands, empty.
  List<PhoneSheetDetail> _details(EngineAccount account) {
    if (account.state != AccountState.signedIn) return const [];
    final now = DateTime.now();
    final usage = accounts.usageOf(account);
    final windows = usage?.windows ?? const <AccountWindow>[];
    AccountWindow? of(String window) =>
        windows.where((each) => each.window == window).firstOrNull;
    final fiveHour = of('five_hour');
    return [
      if (fiveHour != null || !(usage?.isOfAccount ?? false))
        PhoneSheetDetail(
          id: 'five_hour',
          label: k5HourLimit,
          value: fiveHour == null ? null : windowLine(fiveHour, now),
        ),
      PhoneSheetDetail(
        id: 'seven_day',
        label: kWeek,
        value: switch (of('seven_day')) {
          final week? => windowLine(week, now),
          null => null,
        },
      ),
      for (final window in windows)
        if (window.model case final model?)
          PhoneSheetDetail(
            id: 'model:$model',
            label: modelWeekLabel(model),
            value: windowLine(window, now),
          ),
    ];
  }

  /// An account signed in on another computer only: what to do for it to be here too. Titled as a row of the phone
  /// names an account, never by an email.
  Widget _elsewhere(EngineAccounts engine, AccountElsewhere account) =>
      SettingsRow(
        title: elsewhereName(account),
        detail: signInOnLine(account, _name),
        // What its button does is read to the end, whatever the names.
        detailLines: null,
        // Under the words, not at their right: there it leaves the name too little room on a small phone at a large
        // text size.
        below: OutlinedButton(
          onPressed: adding == null
              ? () => signIn(engine.engine, AccountNotHere(account))
              : null,
          child: const Text(kSignIn),
        ),
      );

  /// Asks before [account] is taken out of Harness here, and stays open while its computer does it.
  void _remove(BuildContext context, EngineAccount account) {
    // Its computer may have left the account under the sheet.
    if (!context.mounted) return;
    unawaited(
      confirmPhoneAction(
        context,
        title: removeTitle(account),
        detail: _name,
        message: removeLine(account),
        confirmLabel: kRemove,
        icon: LucideIcons.trash2300,
        run: () => accounts.remove(_id, account),
        working: kRemoving,
        refused: _Held(accounts: accounts, machineId: _id, account: account),
      ),
    );
  }

  /// Use, asking first whether the agents running on other accounts go too (#5820). With none, or a Harness too old to
  /// name them, it asks nothing.
  Future<void> _use(
    BuildContext context,
    EngineAccounts engine,
    EngineAccount account,
  ) async {
    final count = engine.toMove(account).length;
    final move = count == 0
        ? false
        : await _ask(
            context,
            title: useOnTitle(account, _name),
            line: runningElsewhereLine(count, account),
            choices: const [(kNewOnly, false), (kMoveAll, true)],
          );
    if (move == null) return;
    await accounts.use(_id, account);
    if (move) await accounts.moveAllHere(_id, account);
  }

  Future<void> _moveAll(
    BuildContext context,
    EngineAccounts engine,
    EngineAccount account,
  ) async {
    final ids = engine.toMove(account);
    final working = accounts.workingOf(_id, ids);
    final now = await _ask(
      context,
      title: moveAllTitle(ids.length, account),
      line: workingLine(working),
      choices: working == 0
          ? const [(kMove, false)]
          : const [(kWhenIdle, false), (kNow, true)],
      nowMoves: working == 0 ? null : ids.length,
    );
    if (now == null) return;
    await accounts.moveAllHere(_id, account, now: now);
  }

  /// Null: Cancel. [nowMoves]: how many agents Now moves, where it is the last of [choices].
  Future<bool?> _ask(
    BuildContext context, {
    required String title,
    required String line,
    required List<(String, bool)> choices,
    int? nowMoves,
  }) async {
    // Its computer may have left the account under the sheet.
    if (!context.mounted) return null;
    return showAppDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        // The question scrolls where it doesn't fit, and never pushes Now's line out of sight (#6398).
        scrollable: true,
        title: Text(title),
        content: Text(line),
        actions: [
          Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              OverflowBar(
                alignment: MainAxisAlignment.end,
                spacing: 8,
                overflowAlignment: OverflowBarAlignment.end,
                children: [
                  TextButton(
                    onPressed: () => Navigator.of(context).pop(),
                    child: const Text(kCancel),
                  ),
                  for (final (i, (label, value)) in choices.indexed)
                    i == choices.length - 1
                        ? FilledButton(
                            onPressed: () => Navigator.of(context).pop(value),
                            child: Text(label),
                          )
                        : TextButton(
                            onPressed: () => Navigator.of(context).pop(value),
                            child: Text(label),
                          ),
                ],
              ),
              if (nowMoves != null)
                Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: NowLine(
                    agents: nowMoves,
                    alignment: WrapAlignment.end,
                    style: AppType.caption(color: AppPalette.textSecondary),
                  ),
                ),
            ],
          ),
        ],
      ),
    );
  }

  /// What can be done with [account] from here.
  List<PhoneSheetAction> _actions(
    BuildContext context,
    EngineAccounts engine,
    EngineAccount account,
  ) {
    final place = engine.accounts.indexOf(account);
    final limit = limitLine(account, accounts.usageOf(account), DateTime.now());
    return [
      if (account.canUse && account.id != engine.newAgents)
        PhoneSheetAction(
          icon: LucideIcons.check300,
          label: useOnLabel(_name),
          onTap: () => unawaited(_use(context, engine, account)),
        ),
      if (account.canUse && engine.toMove(account).isNotEmpty)
        PhoneSheetAction(
          icon: LucideIcons.arrowRightLeft300,
          label: kMoveAllHere,
          // At its limit it says its reset; only a recorded stop dims it.
          enabled: !stoppedThere(account, DateTime.now()),
          value: limit,
          onTap: () => unawaited(_moveAll(context, engine, account)),
        ),
      if (!account.isDefault)
        PhoneSheetAction(
          icon: LucideIcons.pencil300,
          label: kRename,
          onTap: () {
            // Its computer may have left the account under the sheet.
            if (!context.mounted) return;
            unawaited(
              showAppDialog<void>(
                context: context,
                builder: (_) => _AccountNameDialog(
                  account: account,
                  rename: (name) =>
                      unawaited(accounts.rename(_id, account, name)),
                ),
              ),
            );
          },
        ),
      // Whose it is: System default's too. One with none is nobody's account to keep out.
      if (account.key != null)
        PhoneSheetAction(
          icon: account.paused ? LucideIcons.play300 : LucideIcons.pause300,
          label: account.paused ? kResume : kPause,
          onTap: () => unawaited(accounts.pause(_id, account, !account.paused)),
        ),
      if (!account.isDefault) ...[
        // One whose folder is gone has nowhere to sign in.
        if (account.state != AccountState.missing)
          PhoneSheetAction(
            icon: LucideIcons.logIn300,
            label: kSignInAgain,
            onTap: () => signIn(account.engine, AccountHere(account)),
          ),
        // System default keeps the first place.
        if (place > 1)
          PhoneSheetAction(
            icon: LucideIcons.arrowUp300,
            label: kMoveUp,
            onTap: () => unawaited(accounts.move(_id, account, -1)),
          ),
        if (place < engine.accounts.length - 1)
          PhoneSheetAction(
            icon: LucideIcons.arrowDown300,
            label: kMoveDown,
            onTap: () => unawaited(accounts.move(_id, account, 1)),
          ),
      ],
    ];
  }
}

/// Move all's progress to one account, under its row, with Stop; once it ended, what it came to, with each agent that
/// stayed and why (#5820).
class _MoveLine extends StatelessWidget {
  const _MoveLine({
    required this.moving,
    required this.to,
    required this.engine,
    required this.nameOf,
    required this.onStop,
  });

  final MoveAll moving;
  final String to;

  /// The accounts of the engine it moves, which name the one an agent is back on.
  final EngineAccounts engine;

  String? _named(String? id) =>
      switch (engine.accounts.where((each) => each.id == id).firstOrNull) {
        final account? => accountName(account),
        null => null,
      };
  final String? Function(String agentId) nameOf;
  final VoidCallback onStop;

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    final style = TextStyle(color: AppPalette.textSecondary, fontSize: 13);
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 6, 12, 6),
      child: moving.ended
          ? Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  movedLine(moving.moved.length, moving.stayed.length),
                  style: style,
                ),
                for (final (:agentId, :why, :from) in moving.stayed)
                  Text(
                    '${nameOf(agentId) ?? kAnAgent}: ${stayedWhy(why, to, engine: engine.engine, back: _named(from))}',
                    style: style,
                  ),
              ],
            )
          : Row(
              children: [
                Expanded(
                  child: Semantics(
                    liveRegion: true,
                    child: Text(movingLeft(moving.left), style: style),
                  ),
                ),
                TextButton(onPressed: onStop, child: const Text(kStop)),
              ],
            ),
    );
  }
}

/// The agents that held [account] as its removal was refused (#5895), as the Desktop's Remove has them: each with what
/// stands in the way and a Switch to System default, the agent's own: it ends no background command, and waits for a turn
/// that runs. Remove is pressed again once they are off it.
class _Held extends StatefulWidget {
  const _Held({
    required this.accounts,
    required this.machineId,
    required this.account,
  });

  final AccountsController accounts;
  final String machineId;
  final EngineAccount account;

  @override
  State<_Held> createState() => _HeldState();
}

class _HeldState extends State<_Held> {
  /// What came of each Switch pressed: null while it is asked.
  final _pressed = <String, HeldSwitch?>{};

  Future<void> _switch(String agentId) async {
    setState(() => _pressed[agentId] = null);
    final came = await widget.accounts.switchHeld(
      widget.machineId,
      widget.account,
      agentId,
    );
    if (mounted) setState(() => _pressed[agentId] = came);
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: widget.accounts,
    builder: (context, _) {
      final held = widget.accounts.held(widget.machineId, widget.account.id);
      // A new refusal is a new list: what was pressed before says nothing of it.
      _pressed.removeWhere((id, _) => !held.any((each) => each.agentId == id));
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [for (final agent in held) _row(context, agent)],
      );
    },
  );

  Widget _row(BuildContext context, HeldAgent agent) {
    AppTheme.watch(context);
    final style = TextStyle(
      color: AppPalette.textSecondary,
      fontSize: 13,
      height: 1.4,
    );
    final pressed = _pressed.containsKey(agent.agentId);
    final came = _pressed[agent.agentId];
    // Asked, or on its way: its row says the rest.
    final switching = pressed && came?.error == null && came?.said == null;
    final line =
        came?.error ??
        heldLine(
          came?.said ?? agent.said,
          widget.account,
          (id) => widget.accounts.agentNameOf(widget.machineId, id),
          now: DateTime.now(),
          h24: MediaQuery.alwaysUse24HourFormatOf(context),
        );
    return Padding(
      padding: const EdgeInsets.only(top: 8),
      child: Row(
        children: [
          Expanded(child: Text(line, style: style)),
          if (agent.switches)
            switching
                ? Text(kSwitching, style: style)
                : TextButton(
                    onPressed: () => unawaited(_switch(agent.agentId)),
                    child: const Text(kSwitch),
                  ),
        ],
      ),
    );
  }
}

/// A line of the page that is no row: an engine's name over its accounts, or what is to say of a computer.
class _Line extends StatelessWidget {
  const _Line(this.text, {this.top = 8, this.isError = false});

  final String text;
  final double top;
  final bool isError;

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    return Padding(
      padding: EdgeInsets.fromLTRB(4, top, 4, 0),
      child: Semantics(
        container: true,
        child: Text(
          text,
          style: TextStyle(
            color: isError
                ? AppPalette.usageCritical
                : AppPalette.textSecondary,
            fontSize: 13,
          ),
        ),
      ),
    );
  }
}

/// The name of one account, as `Phone name` asks for its own.
class _AccountNameDialog extends StatefulWidget {
  const _AccountNameDialog({required this.account, required this.rename});

  final EngineAccount account;

  /// Null takes the person's name off.
  final void Function(String? name) rename;

  @override
  State<_AccountNameDialog> createState() => _AccountNameDialogState();
}

class _AccountNameDialogState extends State<_AccountNameDialog> {
  late final _controller = TextEditingController(text: widget.account.name);
  String? _error;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _submit() {
    // The computer takes no control character, and a tab can be pasted.
    final name = _controller.text
        .replaceAll(RegExp(r'\p{Cc}+', unicode: true), ' ')
        .trim();
    if (name.runes.length > kNameMax) {
      setState(() => _error = kNameTooLong);
      return;
    }
    Navigator.of(context).pop();
    if (name != (widget.account.name ?? '')) {
      widget.rename(name.isEmpty ? null : name);
    }
  }

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    return AlertDialog(
      title: const Text(kAccountName),
      content: SizedBox(
        width: 360,
        child: TextField(
          controller: _controller,
          autofocus: true,
          decoration: InputDecoration(
            hintText: unnamedAccount(widget.account),
            helperText: 'Leave empty to use the name above.',
            errorText: _error,
          ),
          onChanged: (_) {
            if (_error != null) setState(() => _error = null);
          },
          onSubmitted: (_) => _submit(),
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Cancel'),
        ),
        FilledButton(onPressed: _submit, child: const Text('Save')),
      ],
    );
  }
}

/// The account's automatic switch, first on the page: one choice for all the person's computers. Nothing until it is
/// read, and nothing from a backend without it unless it is on there.
class _AutomaticChoice extends StatelessWidget {
  const _AutomaticChoice(this.choice);

  final AutomaticSwitch choice;

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    if (!choice.shown) return const SizedBox.shrink();
    final error = choice.error;
    final small = TextStyle(fontSize: 12.5, height: 1.4);
    return Padding(
      padding: const EdgeInsets.only(top: 8),
      child: SettingsGroup(
        children: [
          Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // Heard as one with its warning. The reason and Refresh stay apart, so that Refresh is a button a screen
              // reader reaches.
              MergeSemantics(
                child: SettingsRow(
                  title: kSwitchAccounts,
                  detail: kSwitchAccountsLine,
                  detailLines: null,
                  trailing: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const _Beta(),
                      const SizedBox(width: 8),
                      Switch.adaptive(
                        key: const ValueKey('switch-accounts'),
                        // What was asked shows at once; a refused write turns it back.
                        value: choice.on,
                        activeTrackColor: Tty.of(context).green,
                        onChanged: choice.saving
                            ? null
                            : (on) => unawaited(choice.set(on)),
                      ),
                    ],
                  ),
                  onTap: choice.saving
                      ? null
                      : () => unawaited(choice.set(!choice.on)),
                  below: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      // A second line of the row's detail, in its style.
                      Padding(
                        padding: const EdgeInsets.only(bottom: 6),
                        child: Text(
                          kSwitchRestarts,
                          style: small.copyWith(
                            color: AppPalette.textSecondary,
                          ),
                        ),
                      ),
                      Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Padding(
                            padding: const EdgeInsets.only(top: 2, right: 6),
                            child: Icon(
                              LucideIcons.triangleAlert300,
                              size: 14,
                              color: AppPalette.warn,
                            ),
                          ),
                          Expanded(
                            child: Text(
                              kSwitchWarning,
                              style: small.copyWith(color: AppPalette.warn),
                            ),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
              if (error != null)
                Padding(
                  // Under the row's text, at its own 13-point inset (settings_row.dart).
                  padding: const EdgeInsets.fromLTRB(13, 0, 13, 8),
                  child: Wrap(
                    spacing: 8,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      Semantics(
                        liveRegion: true,
                        child: Text(
                          error,
                          style: small.copyWith(
                            color: AppPalette.usageCritical,
                          ),
                        ),
                      ),
                      TextButton(
                        onPressed: () => unawaited(choice.refresh()),
                        child: const Text(kRefresh),
                      ),
                    ],
                  ),
                ),
            ],
          ),
        ],
      ),
    );
  }
}

/// The amber tag of a choice that is still being tried.
class _Beta extends StatelessWidget {
  const _Beta();

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    return DecoratedBox(
      decoration: BoxDecoration(
        color: AppPalette.warn.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(4),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
        child: Text(
          kBeta,
          style: TextStyle(
            color: AppPalette.warn,
            fontSize: 11,
            fontWeight: FontWeight.w600,
          ),
        ),
      ),
    );
  }
}
