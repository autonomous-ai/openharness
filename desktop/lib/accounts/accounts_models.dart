/// A computer's Claude Code and Codex accounts, as its accounts service answers them (cli/src/services/accounts.ts).
///
/// Nothing here throws on an answer: a computer may run an older or a newer Harness, so what can't be read is left out.
/// An email is there to be shown to its owner, and is in no log, key or error.
library;

import 'package:clock/clock.dart';
import 'package:flutter/foundation.dart' show immutable, listEquals;

import '../usage/usage_window.dart';

enum AccountEngine {
  claude('Claude Code', lab: 'Anthropic'),
  codex('Codex', lab: 'OpenAI');

  const AccountEngine(this.label, {required this.lab});

  final String label, lab;
}

/// Who an account's folder is signed in as. [apiKey]: not a subscription. [missing]: the folder is gone.
enum AccountState { signedIn, signedOut, apiKey, missing, unknown }

/// What an agent's row says of its account: a switch is offered, every account is at its limit, one waits for the turn to
/// end, is under way, was made, or was not.
enum AgentAccountShow { choice, none, waiting, moving, moved, refused }

/// Why an agent was not switched, or what to know about its switch (cli/src/accounts/types.ts `SwitchWhy`).
enum SwitchWhy {
  draft('draft'),
  commands('commands'),
  otherCopy('other_copy'),
  twoPanes('two_panes'),
  signedOut('signed_out'),
  busy('busy'),
  asks('asks'),
  waited('waited'),
  disk('disk'),
  wentBack('went_back'),
  labRefused('lab_refused'),
  unsure('unsure'),
  stopped('stopped'),
  noRoom('no_room'),
  historyApart('history_apart'),
  notReady('not_ready'),
  paused('paused'),
  homeUnknown('home_unknown'),

  /// Its first turn there was refused as that login could not be renewed: the account has to be signed in to again on
  /// that computer (#6030).
  loginExpired('login_expired'),

  /// One only a newer Harness has: still a switch that was not made, so its row says that, never nothing (#5993). Its
  /// code is none the daemon sends.
  newer('');

  const SwitchWhy(this.code);

  final String code;
}

/// `accountState` of an agent's frame: ids and codes alone, as someone the agent is shared with gets it too.
@immutable
class AgentAccountState {
  const AgentAccountState({
    required this.show,
    this.stop,
    this.why,
    this.from,
    this.to,
    this.resetsAt,
    this.commands = 0,
    this.survivors = 0,
    this.messageLost = false,
    this.commandNotRun = false,
    this.paused = false,
    this.back = false,
  });

  final AgentAccountShow show;

  /// The limit it is about. Null for a switch at no limit.
  final String? stop;
  final SwitchWhy? why;

  /// The ids of two accounts of the agent's computer. [to] is null while it isn't chosen.
  final String? from, to;
  final DateTime? resetsAt;

  /// The background commands that a switch ends: of one made at once, those it stopped.
  final int commands;

  /// The background commands still running after a switch made at once.
  final int survivors;

  /// Of what waited in the engine's own queue as a Now stopped it: a message could not be sent again, a command of the
  /// engine's own was not run (#6398).
  final bool messageLost, commandNotRun;

  /// Of [AgentAccountShow.none]: an account would have been offered but for the person's Pause.
  final bool paused;

  /// Of [SwitchWhy.labRefused]: it is on [from] again, as Codex refused the conversation on [to] (#5900). Nothing to go back to.
  final bool back;

  /// Null also for a state that only a newer Harness knows: nothing is said then, and nothing is offered. A reason it
  /// knows only is [SwitchWhy.newer].
  static AgentAccountState? read(Object? value) {
    if (value is! Map) return null;
    final show = AgentAccountShow.values.asNameMap()[value['show']];
    final said = value['why'];
    final known = SwitchWhy.values
        .where((each) => each.code == said)
        .firstOrNull;
    // Of a refused row it is still a switch that was not made. Of any other it may have gone through.
    final why = said == null || known != null
        ? known
        : show == AgentAccountShow.refused
        ? SwitchWhy.newer
        : null;
    if (show == null || said != null && why == null) return null;
    final commands = _number(value['commands']) ?? 0;
    final survivors = _number(value['survivors']) ?? 0;
    final state = AgentAccountState(
      show: show,
      stop: _text(value['stop']),
      why: why,
      from: _text(value['from']),
      to: _text(value['to']),
      resetsAt: _time(value['resetsAt']),
      commands: commands > 0 ? commands : 0,
      survivors: survivors > 0 ? survivors : 0,
      messageLost: value['messageLost'] == true,
      commandNotRun: value['commandNotRun'] == true,
      paused: value['paused'] == true,
      back: value['back'] == true,
    );
    // A switch that went through asks nothing, and its line stayed until the agent's next turn ended (#5852). This
    // release's daemon sends none; an older one's is none here too, wherever it runs.
    return state.isDone ? null : state;
  }

  /// Whether a switch went through with nothing to say of it (#5852), a Now's too: only what it left behind is said, a command
  /// that outlived it (#6380) or what waited (#6398; cli/src/services/accounts.ts `isDone`).
  bool get isDone =>
      show == AgentAccountShow.moved &&
      why == null &&
      survivors == 0 &&
      !messageLost &&
      !commandNotRun;

  /// Whether the person is asked what to do at a limit.
  bool get isOffer =>
      show == AgentAccountShow.choice || show == AgentAccountShow.none;

  /// Whether a switch waits or is being made.
  bool get isUnderWay =>
      show == AgentAccountShow.waiting || show == AgentAccountShow.moving;

  /// Which limit an offer is about: whose, and when it ends.
  (String?, DateTime?) get limit => (from, resetsAt);

  /// Whether a limit is told with nothing known to go to, as to a person with one account.
  bool get isAlone =>
      show == AgentAccountShow.choice && why == null && to == null;

  /// Whether a stop has no answer yet: also where a switch was not made after all.
  bool get asks =>
      stop != null &&
      (isOffer || show == AgentAccountShow.refused && why != SwitchWhy.stopped);

  /// How many background commands a tap under the line about it may end: the [commands], where it names them, or its
  /// computer says them of a switch that waits.
  int get mayEnd =>
      why == SwitchWhy.commands ||
          why == null &&
              (show == AgentAccountShow.choice ||
                  show == AgentAccountShow.waiting)
      ? commands
      : 0;

  /// Whether a tap under [other] answers this too: it is the same but for when the limit ends and how many [commands] run.
  bool isAnsweredAs(AgentAccountState other) =>
      (show, stop, why, from, to) ==
      (other.show, other.stop, other.why, other.from, other.to);

  /// The same, about [to] when it names none itself.
  AgentAccountState withTo(String? to) => AgentAccountState(
    show: show,
    stop: stop,
    why: why,
    from: from,
    to: this.to ?? to,
    resetsAt: resetsAt,
    commands: commands,
    survivors: survivors,
    messageLost: messageLost,
    commandNotRun: commandNotRun,
    paused: paused,
    back: back,
  );

  Object get _all => (
    show,
    stop,
    why,
    from,
    to,
    resetsAt,
    commands,
    survivors,
    messageLost,
    commandNotRun,
    paused,
    back,
  );

  @override
  bool operator ==(Object other) =>
      other is AgentAccountState && other._all == _all;

  @override
  int get hashCode => _all.hashCode;
}

/// What an agent's computer says it runs on: the [id] of an account, or null for none of them. [leaves]: on none, it can
/// be switched to any all the same, its conversation with it; an older Harness, which doesn't say, refuses that (#6416).
typedef AgentOn = ({String? id, bool leaves});

/// What a person can answer about an agent's account. [go]: switch it. [wait]: at its limit, in Claude Code's own menu as
/// well. [dismiss]: the line alone goes. [cancel]: not the switch that waits, or the line of one that was not made is read.
/// [now]: the switch that waits is made at once, and stops everything the agent runs. [dismissLeft]: what a Now left is read.
enum SwitchTap { go, wait, dismiss, back, cancel, now, dismissLeft }

/// What an agent's pane shows its owner of the account, as `AccountsController.choice` has it now.
class AccountChoice {
  const AccountChoice({
    required this.machineId,
    required this.agentId,
    required this.engine,
    required this.state,
    this.from,
    this.to,
    this.isNaming = false,
    this.codex = false,
    this.signsIn = false,
    this.busy = false,
    this.error,
    this.switches = true,
  });

  final String machineId, agentId;
  final AccountEngine engine;
  final AgentAccountState state;

  /// What the two accounts are called, or null for one that can't be named without an email.
  final String? from, to;

  /// What [to] is called is still to be read.
  final bool isNaming;

  /// Codex is signed in there with room, where no account of the agent's own engine is left.
  final bool codex;

  /// Somebody has to sign in to [to] before anything can switch to it.
  final bool signsIn;

  /// An answer is on its way, or the agent has not said yet what came of it.
  final bool busy;

  /// Why the last answer was not taken.
  final String? error;

  /// Its computer switches it ([EngineAccounts.switchesAgents]): where it doesn't, no switch is offered, and what that
  /// computer says of one asked for elsewhere is shown all the same, with `Go back` where the lab refused it: that is the
  /// way out of one, not an offer.
  final bool switches;
}

/// The account's two limits, and one model's own weekly one.
enum AccountLimit { fiveHour, weekly, model }

/// One window of an account's usage, as it was read [at].
class AccountWindow extends UsageWindow {
  const AccountWindow({
    required this.limit,
    required super.label,
    required super.usedPercent,
    required this.at,
    super.resetsAt,
    this.model,
  }) : super(oneModel: limit == AccountLimit.model);

  final AccountLimit limit;
  final String? model;
  final DateTime at;

  /// Whether it has started over since it was read, or, with no reset named, may have.
  bool isOver(DateTime now) => !now.isBefore(resetsAt ?? at.add(kUsageMaxAge));

  static AccountWindow? _from(Object? value) {
    if (value is! Map) return null;
    final used = value['usedPercent'], at = _time(value['at']);
    final model = _text(value['model']);
    final limit = switch (value['window']) {
      'five_hour' => AccountLimit.fiveHour,
      'seven_day' => AccountLimit.weekly,
      'model' when model != null => AccountLimit.model,
      _ => null,
    };
    if (limit == null || at == null || used is! num || !used.isFinite) {
      return null;
    }
    final now = clock.now();
    return AccountWindow(
      limit: limit,
      label: switch (limit) {
        AccountLimit.fiveHour => 'Session',
        AccountLimit.weekly => kWeeklyWindowLabel,
        AccountLimit.model => model!,
      },
      usedPercent: used.clamp(0, 100).toDouble(),
      resetsAt: _time(value['resetsAt']),
      // A computer whose clock is ahead has read nothing later than now.
      at: at.isAfter(now) ? now : at,
      model: limit == AccountLimit.model ? model : null,
    );
  }
}

/// An account's last reading of each window. Never of none: an account nobody has read has no usage, not 0%.
class AccountUsage {
  const AccountUsage(this.windows);

  /// The readings in [value] that can be read, or null for none.
  static AccountUsage? listFrom(Object? value) => newest([
    AccountUsage([for (final each in _list(value)) ?AccountWindow._from(each)]),
  ]);

  /// The 5-hour one, the weekly one, then the models'.
  final List<AccountWindow> windows;

  /// Those that still say what is used [now], however long ago they were read.
  Iterable<AccountWindow> current(DateTime now) =>
      windows.where((each) => !each.isOver(now));

  /// The account's one figure (#6267): its week while that still says what is used [now]. With a week read that is
  /// over, null: the 5-hour figure never stands in for it. Only a plan with no week at all shows its 5-hour window. One
  /// model's week is never the figure: it leaves the account its other models.
  AccountWindow? shown(DateTime now) {
    final window =
        windows
            .where((each) => each.limit == AccountLimit.weekly)
            .firstOrNull ??
        windows
            .where((each) => each.limit == AccountLimit.fiveHour)
            .firstOrNull;
    return window == null || window.isOver(now) ? null : window;
  }

  /// Until when its 5-hour window or week stops the account as of [now] ([spentUntil]); null while neither does.
  DateTime? limitedUntil(DateTime now) => spentUntil(windows, now);

  /// Whether one of the account's two limits has been read.
  bool get isOfAccount =>
      windows.any((each) => each.limit != AccountLimit.model);

  /// Of several computers' readings of one account, each window's newest, as the service has it (cli/src/accounts/rules.ts).
  static AccountUsage? newest(Iterable<AccountUsage> readings) {
    final byWindow = <(AccountLimit, String?), AccountWindow>{};
    for (final each in readings.expand((usage) => usage.windows)) {
      byWindow.update(
        (each.limit, each.model),
        (other) => _isLater(each, other) ? each : other,
        ifAbsent: () => each,
      );
    }
    if (byWindow.isEmpty) return null;
    return AccountUsage(
      byWindow.values.toList()
        ..sort((a, b) => a.limit.index.compareTo(b.limit.index)),
    );
  }

  static bool _isLater(AccountWindow a, AccountWindow b) {
    final byTime = a.at.compareTo(b.at);
    return byTime > 0 || byTime == 0 && a.usedPercent > b.usedPercent;
  }
}

/// One account folder of a computer.
class EngineAccount {
  const EngineAccount({
    required this.id,
    required this.engine,
    required this.isDefault,
    this.key,
    this.number,
    this.name,
    this.email,
    this.organization,
    this.plan,
    this.state = AccountState.unknown,
    this.inUse = false,
    this.limitedUntil,
    this.usage,
    this.usageUnavailable = false,
    this.unknownLine,
    this.sameAs,
    this.made = true,
    this.agents,
    this.paused = false,
  });

  final String id;
  final AccountEngine engine;

  /// Harness made its folder, which Remove deletes; a folder the person linked stays. An older CLI never says it: Remove
  /// says what it said before.
  final bool made;

  /// System default: the engine's own login on that computer. It has no number, no place and no name of its own; [name]
  /// is the one its account has where it was added.
  final bool isDefault;

  /// Whose it is or last was: the same on every computer. Null before anybody signed in.
  final String? key;

  /// The number in `Account 2`.
  final int? number;

  /// The person's own name for it.
  final String? name;
  final String? email, organization, plan;
  final AccountState state;

  /// New agents on that computer start on it.
  final bool inUse;

  /// Whether somebody may be signed in to it there.
  bool get hasLogin =>
      state != AccountState.signedOut && state != AccountState.missing;

  /// Whether a person can pick it there: not while nobody is signed in, or its folder is gone. System default can be also
  /// signed out: with no other, it is the only way back from an account whose folder is gone.
  bool get canUse => hasLogin || isDefault && state == AccountState.signedOut;

  /// When it has room again, while it is at its limit.
  final DateTime? limitedUntil;

  /// That computer's newest reading, or null. `AccountsController.usageOf` is the newest of all computers'.
  final AccountUsage? usage;

  /// That computer asked for its usage and was told nothing of its limits: not the same as not asked yet (#5819). An older
  /// CLI never says it.
  final bool usageUnavailable;

  /// Why its computer couldn't check the sign-in, in that computer's words, while [state] is unknown (#6006). Null: it has
  /// no reason to give, or a CLI too old to say one.
  final String? unknownLine;

  /// The first account in the list that is the same one.
  final String? sameAs;

  /// The person's own agents on that computer that run on it and could move to another, by id (#5820). Null: a Harness too
  /// old to say. A key two rows share has them on its first row.
  final List<String>? agents;

  /// The person keeps it out of every "next account": the same on each of their computers.
  final bool paused;

  EngineAccount named(String? name) => _with(name: name, inUse: inUse);
  EngineAccount used(bool inUse) => _with(name: name, inUse: inUse);
  EngineAccount gone() =>
      _with(name: name, inUse: inUse, state: AccountState.missing);
  EngineAccount pausedAs(bool paused) =>
      _with(name: name, inUse: inUse, paused: paused);

  EngineAccount _with({
    required String? name,
    required bool inUse,
    AccountState? state,
    bool? paused,
  }) => EngineAccount(
    id: id,
    engine: engine,
    isDefault: isDefault,
    key: key,
    number: number,
    name: name,
    email: email,
    organization: organization,
    plan: plan,
    state: state ?? this.state,
    inUse: inUse,
    limitedUntil: limitedUntil,
    usage: usage,
    usageUnavailable: usageUnavailable,
    unknownLine: unknownLine,
    sameAs: sameAs,
    made: made,
    agents: agents,
    paused: paused ?? this.paused,
  );

  static EngineAccount? _from(
    Object? value,
    AccountEngine engine, {
    required bool isDefault,
  }) {
    if (value is! Map) return null;
    final id = _text(value['id']);
    if (id == null) return null;
    return EngineAccount(
      id: id,
      engine: engine,
      isDefault: isDefault,
      key: _text(value['key']),
      number: _number(value['number']),
      name: _text(value['name']),
      email: _text(value['email']),
      organization: _text(value['organization']),
      plan: _text(value['plan']),
      state: switch (value['state']) {
        'in' => AccountState.signedIn,
        'out' => AccountState.signedOut,
        'apiKey' => AccountState.apiKey,
        'missing' => AccountState.missing,
        _ => AccountState.unknown,
      },
      inUse: value['inUse'] == true,
      limitedUntil: _time(value['limitedUntil']),
      usage: AccountUsage.listFrom(value['usage']),
      usageUnavailable: value['usageUnavailable'] == true,
      unknownLine: _text(value['unknownLine']),
      sameAs: _text(value['sameAs']),
      made: value['made'] != false,
      agents: value['agents'] is List
          ? [for (final id in _list(value['agents'], _agentsMost)) ?_text(id)]
          : null,
      paused: value['paused'] == true,
    );
  }
}

/// An account signed in on other computers only, which this one could be signed in to.
class AccountElsewhere {
  const AccountElsewhere({
    required this.key,
    this.number,
    this.name,
    this.computers = const [],
    this.paused = false,
  });

  final String key;
  final int? number;
  final String? name;

  /// The ids of the computers that have it.
  final List<String> computers;

  /// The person keeps it out of every "next account", as on the computers that have it.
  final bool paused;

  AccountElsewhere named(String? name) => _with(name: name, paused: paused);

  AccountElsewhere pausedAs(bool paused) => _with(name: name, paused: paused);

  AccountElsewhere _with({required String? name, required bool paused}) =>
      AccountElsewhere(
        key: key,
        number: number,
        name: name,
        computers: computers,
        paused: paused,
      );

  static AccountElsewhere? _from(Object? value) {
    if (value is! Map) return null;
    final key = _text(value['key']);
    if (key == null) return null;
    return AccountElsewhere(
      key: key,
      number: _number(value['number']),
      name: _text(value['name']),
      computers: [for (final id in _list(value['computers'])) ?_text(id)],
      paused: value['paused'] == true,
    );
  }
}

/// The account a person asked to sign in to, on one computer.
sealed class AccountToSignIn {
  const AccountToSignIn();
}

/// It has a folder there, which is signed out.
class AccountHere extends AccountToSignIn {
  const AccountHere(this.account);

  final EngineAccount account;
}

/// It is signed in on other computers only, and has no folder there yet.
class AccountNotHere extends AccountToSignIn {
  const AccountNotHere(this.account);

  final AccountElsewhere account;
}

/// One engine's accounts on one computer: System default first, then the added ones in the person's order.
class EngineAccounts {
  const EngineAccounts({
    required this.engine,
    this.accounts = const [],
    this.newAgents,
    this.sameAsDefault,
    this.notHere = const [],
    this.left = 0,
    this.moving,
    bool? switchesAgents,
  }) : _switches = switchesAgents;

  final AccountEngine engine;
  final List<EngineAccount> accounts;

  /// What its computer said of [switchesAgents], or null where it said nothing.
  final bool? _switches;

  /// Whether its agents switch to another of these accounts in their conversation, as its computer's list says
  /// (`switchesAgents`, cli/src/services/accounts.ts `engineShown`). Claude Code's do on every Harness; Codex's only where
  /// it says so: Harness 0.7.85 takes a tap on a Codex agent and copies its conversation, with no writer's lock looked at
  /// and no way back (#5982). Where they don't, no switch of them is offered, nor Move all.
  bool get switchesAgents => _switches ?? engine == AccountEngine.claude;

  /// Agents still to move to another account by themselves, at a usage limit; 0 when none are.
  final int left;

  /// Move all's progress, or what it came to: a day long, or until the next.
  final MoveAll? moving;

  /// The account new agents start on.
  final String? newAgents;

  /// The added account that is System default's too, until the person dismisses the line that says so.
  final String? sameAsDefault;
  final List<AccountElsewhere> notHere;

  EngineAccounts copyWith({
    List<EngineAccount>? accounts,
    List<AccountElsewhere>? notHere,
    String? newAgents,
  }) => EngineAccounts(
    engine: engine,
    accounts: accounts ?? this.accounts,
    newAgents: newAgents ?? this.newAgents,
    sameAsDefault: sameAsDefault,
    notHere: notHere ?? this.notHere,
    left: left,
    moving: moving,
    switchesAgents: _switches,
  );

  /// With [left] agents still to move, and Move all's [moving].
  EngineAccounts withLeft(EngineLeft left) =>
      left.left == this.left && left.moving == moving
      ? this
      : EngineAccounts(
          engine: engine,
          accounts: accounts,
          newAgents: newAgents,
          sameAsDefault: sameAsDefault,
          notHere: notHere,
          left: left.left,
          moving: left.moving,
          switchesAgents: _switches,
        );

  /// The engines' counts of an `accounts_list {left: true}` answer, or null when it holds no list of them.
  static Map<AccountEngine, EngineLeft>? leftFrom(Map<String, dynamic> answer) {
    final engines = answer['engines'];
    if (engines is! List) return null;
    return {
      for (final each in _list(engines).whereType<Map<Object?, Object?>>())
        ?AccountEngine.values.asNameMap()[each['engine']]: (
          left: _left(each['left']),
          moving: MoveAll.from(each['moving']),
        ),
    };
  }

  /// The agents on other accounts that Move all would move to [account], by id: none on a Harness too old to say, nor
  /// where they don't switch.
  List<String> toMove(EngineAccount account) => [
    if (switchesAgents)
      for (final each in accounts)
        if (each.id != account.id &&
            (each.key == null || each.key != account.key))
          ...?each.agents,
  ];

  /// With new agents starting on the account [id], when it is here.
  EngineAccounts startingOn(String id) => accounts.any((each) => each.id == id)
      ? copyWith(
          newAgents: id,
          accounts: [for (final each in accounts) each.used(each.id == id)],
        )
      : this;

  /// The same, with its folder gone.
  EngineAccounts startingOnGone(String id) {
    final now = startingOn(id);
    return now.copyWith(
      accounts: [
        for (final each in now.accounts) each.id == id ? each.gone() : each,
      ],
    );
  }

  /// Without the account [id]. New agents start on System default when it was theirs, as that computer has it.
  EngineAccounts without(String id) {
    final left = [
      for (final each in accounts)
        if (each.id != id) each,
    ];
    final wasInUse = accounts.any((each) => each.id == id && each.inUse);
    return wasInUse
        ? copyWith(
            accounts: [for (final each in left) each.used(each.isDefault)],
            newAgents: left.where((each) => each.isDefault).firstOrNull?.id,
          )
        : copyWith(accounts: left);
  }

  /// The engines of an `accounts_list` or `accounts_update` answer, or null when it holds no list of them.
  static List<EngineAccounts>? listFrom(Map<String, dynamic> answer) {
    final engines = answer['engines'];
    if (engines is! List) return null;
    return _once([
      for (final each in _list(engines)) ?_from(each),
    ], (each) => each.engine);
  }

  static EngineAccounts? _from(Object? value) {
    if (value is! Map) return null;
    final engine = AccountEngine.values
        .where((each) => each.name == value['engine'])
        .firstOrNull;
    if (engine == null) return null;
    return EngineAccounts(
      engine: engine,
      accounts: _once([
        // System default is the first by its place alone: a list whose first row can't be read has none.
        for (final (i, account) in _list(value['accounts']).indexed)
          ?EngineAccount._from(account, engine, isDefault: i == 0),
      ], (account) => account.id),
      newAgents: _text(value['newAgents']),
      sameAsDefault: _text(value['sameAsDefault']),
      notHere: _once([
        for (final account in _list(value['notHere']))
          ?AccountElsewhere._from(account),
      ], (account) => account.key),
      left: _left(value['left']),
      moving: MoveAll.from(value['moving']),
      switchesAgents: value['switchesAgents'] == true ? true : null,
    );
  }
}

/// One engine's count in an `accounts_list {left: true}` answer.
typedef EngineLeft = ({int left, MoveAll? moving});

/// Move all on one engine of one computer (#5820): its progress, and once it ended what it came to.
class MoveAll {
  const MoveAll({
    required this.moveId,
    required this.to,
    this.left = 0,
    this.moved = const [],
    this.stayed = const [],
  });

  final String moveId;

  /// The account's id.
  final String to;

  /// The agents not moved yet, with the one moving now.
  final int left;
  final List<String> moved;

  /// Each agent that stayed, by its id, and why: null for a reason only a newer Harness knows. [from]: the account it is
  /// back on, as Codex refused it on [to] (#5900).
  final List<({String agentId, SwitchWhy? why, String? from})> stayed;

  bool get ended => left == 0;

  static MoveAll? from(Object? value) {
    if (value is! Map) return null;
    final moveId = _text(value['moveId']), to = _text(value['to']);
    if (moveId == null || to == null) return null;
    return MoveAll(
      moveId: moveId,
      to: to,
      left: _left(value['left']),
      moved: [
        for (final each in _list(value['moved'], _agentsMost)) ?_text(each),
      ],
      stayed: [
        for (final each in _list(
          value['stayed'],
          _agentsMost,
        ).whereType<Map<Object?, Object?>>())
          if (_text(each['agentId']) case final agentId?)
            (
              agentId: agentId,
              why: SwitchWhy.values
                  .where((why) => why.code == each['why'])
                  .firstOrNull,
              from: _text(each['from']),
            ),
      ],
    );
  }

  @override
  bool operator ==(Object other) =>
      other is MoveAll &&
      other.moveId == moveId &&
      other.to == to &&
      other.left == left &&
      listEquals(other.moved, moved) &&
      listEquals(other.stayed, stayed);

  @override
  int get hashCode => Object.hash(
    moveId,
    to,
    left,
    Object.hashAll(moved),
    Object.hashAll(stayed),
  );
}

/// [items] without a second one of the same [id]: each is a row, and a row's id is its alone.
List<T> _once<T>(List<T> items, Object Function(T) id) {
  final seen = <Object>{};
  return [
    for (final item in items)
      if (seen.add(id(item))) item,
  ];
}

/// The most of anything that is read of one list, a little more than a computer keeps (cli/src/accounts/shared.ts
/// `SHARED_MAX`, folders.ts `ACCOUNTS_MAX`): each is a row here, and another computer sent it.
const _most = 64;

Iterable<Object?> _list(Object? value, [int most = _most]) =>
    value is List ? value.take(most) : const [];

/// The most agents one Move all takes (cli/src/accounts/store.ts `AGENTS_MAX`).
const _agentsMost = 256;
String? _text(Object? value) =>
    value is String && value.isNotEmpty ? value : null;
int? _number(Object? value) => value is int ? value : null;

/// Agents still to move. A computer whose Harness predates the count names none.
int _left(Object? value) => switch (_number(value)) {
  final left? when left > 0 => left,
  _ => 0,
};

/// Epoch milliseconds. What `DateTime` can't hold is none.
DateTime? _time(Object? value) =>
    value is num && value.isFinite && value > 0 && value < 8.64e15
    ? DateTime.fromMillisecondsSinceEpoch(value.round())
    : null;
