import 'dart:async';
import 'dart:ui' show ImageFilter;

import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import 'package:harness_mobile/shared/theme/app_theme.dart';
import 'package:harness_mobile/terminal/terminal_look.dart';
import 'package:harness_mobile/shared/widgets/app_dialog.dart'
    show
        appDialogButtonStyle,
        kDialogControlRadius,
        kDialogVeilBlur,
        kSheetVeilOpacity,
        showAppDialog;

import 'settings_row.dart';
import 'tty.dart';
import 'tty_controls.dart';

/// One action in a phone sheet.
class PhoneSheetAction {
  const PhoneSheetAction({
    this.id,
    required this.icon,
    required this.label,
    required this.onTap,
    this.destructive = false,
    this.value,
    this.valueColor,
    this.enabled = true,
    this.chevron = false,
    this.quiet = false,
  });

  /// What tells this row from its sheet's others while it is open, where [label] is somebody's own words and may stand
  /// there twice; else the label does.
  final Object? id;
  final IconData icon;
  final String label;

  /// Drawn small at the foot — the action least used, kept out of the way (Stop). Faint, or red
  /// when [destructive].
  final bool quiet;

  /// Run AFTER the sheet has closed — see [showPhoneSheet], which pops first and then calls this.
  /// A dialog opened from here would otherwise open behind the closing sheet.
  final VoidCallback onTap;

  final bool destructive;

  /// A quiet word at the end of the row — a machine's state, on a machine row.
  final String? value;

  /// The colour of [value]; the secondary text colour when null — what a [SettingsRow]'s value
  /// is drawn in, since the two rows now sit in the same cards.
  final Color? valueColor;

  /// False draws the row dimmed and leaves the sheet open on a tap: an offline machine is listed
  /// so its absence is not a mystery, not so it can be opened.
  final bool enabled;

  /// Ends the row with a chevron: it opens a page or a picker of its own rather than acting where
  /// it stands — Harnesses, Machines, Settings on an agent's sheet.
  ///
  /// The mark a [SettingsRow] that opens something carries, so a door reads as a door on both.
  /// Without it the doors and the actions were the same row, and nothing told them apart.
  final bool chevron;
}

/// A line of a phone sheet's details: what something is, and its value. Nothing happens at a tap on it.
class PhoneSheetDetail {
  const PhoneSheetDetail({this.id, required this.label, this.value});

  /// What tells it from its sheet's other lines while it is open; else the label does.
  final Object? id;
  final String label;

  /// Empty while it isn't known.
  final String? value;
}

/// A run of rows in a phone sheet, drawn as one card — under a caption, or with none.
class PhoneSheetSection {
  PhoneSheetSection({this.caption, required this.actions, this.maxVisible});

  /// The heading over the card. Null draws the card bare, a gap below the one before it: for a
  /// run the sheet's title already names, or for a row that has to stand apart from its
  /// neighbours — the destructive one that ends an agent's sheet.
  final String? caption;
  final List<PhoneSheetAction> actions;

  /// Rows shown before an "N more" row that reveals the rest. Null shows everything.
  final int? maxVisible;

  bool _expanded = false;

  List<PhoneSheetAction> get visible {
    final max = maxVisible;
    if (_expanded || max == null || actions.length <= max) return actions;
    return actions.take(max).toList();
  }

  int get hiddenCount => actions.length - visible.length;

  void expand() => _expanded = true;
}

/// A sheet's rows: its first card, then the cards after it ([showPhoneSheet]).
typedef PhoneSheetRows = ({
  List<PhoneSheetAction> actions,
  List<PhoneSheetSection> sections,
});

/// The `⋯` menu on a phone page: a title line, then its actions in inset cards.
///
/// The desktop reaches the same actions through a right-click menu, which a phone has no gesture
/// for. One sheet rather than a menu per page: the actions differ, the shape does not.
///
/// The rows sit in cards — the Settings page's own [SettingsGroup], under its [SettingsCaption] —
/// so a sheet and the pages it opens onto read as one surface. A card is also what says which rows
/// belong together: in one flat column of equal rows, the actions ON the subject and the doors to
/// other pages looked the same, and the one row that cannot be undone sat among them like the rest.
///
/// [actions] is the first card, with no caption. Each of [sections] is a card after it — under its
/// caption, or a gap below the card before when it has none. An empty section is left out.
///
/// [place]: what stands under [title], for one that is somebody's own words and may have a ` · ` of its own; else the part
/// of [title] after its first.
///
/// The page behind stands on the app's sheet veil, dimmed and blurred — see [_PhoneSheetRoute].
///
/// [onShown] is handed the sheet's route as it is pushed, for a page that may have to take the
/// sheet down itself: its rows are read once, as it opens, and something that ends under it — a
/// Change agent — would otherwise leave it saying what is no longer true.
///
/// [rows], in place of [actions] and [sections]: rows that are read again while the sheet is open, each time [rebuildOn]
/// changes and at a tap. ⚠️ **None comes, goes or moves then (#6277):** a tap meant for one landed on the row that had
/// come in over it. Those it opened with stay where they are and take on their value, whether they can be tapped and
/// what a tap does; one that comes later is there the next time. A tap on one that is gone, or can't be done by then and
/// isn't drawn dimmed yet, says so. Null: nothing they act on is left.
///
/// [details]: lines over the actions, in a card of their own, that say and do nothing else (#6278). Read as [rows] are:
/// those it opened with stand where they are, and only their values fill in or change.
Future<void> showPhoneSheet(
  BuildContext context, {
  required String title,
  String? place,
  List<PhoneSheetAction> actions = const [],
  List<PhoneSheetSection> sections = const [],
  String? titleBranch,
  void Function(Route<void> route)? onShown,
  Listenable? rebuildOn,
  PhoneSheetRows? Function()? rows,
  List<PhoneSheetDetail> Function()? details,
}) {
  final opened = rows?.call() ?? (actions: actions, sections: sections);
  final openedDetails = details?.call() ?? const <PhoneSheetDetail>[];
  final messenger = ScaffoldMessenger.maybeOf(context);
  // The page can go from under it, with what the rows are read from.
  Map<Object, PhoneSheetAction> read() =>
      _byId(context.mounted ? rows?.call() : null);
  Widget menu(BuildContext sheetContext) {
    final now = read();
    final said = details != null && context.mounted
        ? {for (final each in details()) each.id ?? each.label: each}
        : null;
    return _TmuxMenu(
      title: title,
      place: place,
      branch: titleBranch,
      details: openedDetails,
      // A line it opened with that is gone by now says nothing.
      detailAsItIs: (detail) =>
          said == null ? detail.value : said[detail.id ?? detail.label]?.value,
      actions: opened.actions,
      sections: opened.sections,
      asItIs: (action) => now[action.id ?? action.label] ?? action,
      onAction: (action) {
        final its = rows == null ? action : read()[action.id ?? action.label];
        Navigator.of(sheetContext).pop();
        if (its != null && its.enabled) return its.onTap();
        final what = action.label.replaceFirst(RegExp(r'…$'), '');
        if (messenger == null || !messenger.mounted) return;
        messenger.showSnackBar(
          SnackBar(content: Text("$what isn't available now.")),
        );
      },
    );
  }

  final route = phoneSheetRoute<void>(
    context,
    builder: (sheetContext) => SafeArea(
      child: rebuildOn == null
          ? menu(sheetContext)
          : ListenableBuilder(
              listenable: rebuildOn,
              builder: (_, _) => menu(sheetContext),
            ),
    ),
  );
  onShown?.call(route);
  return Navigator.of(context, rootNavigator: true).push(route);
}

Map<Object, PhoneSheetAction> _byId(PhoneSheetRows? rows) => {
  if (rows != null)
    for (final action in [
      ...rows.actions,
      for (final section in rows.sections) ...section.actions,
    ])
      action.id ?? action.label: action,
};

/// The route [showPhoneSheet] pushes, around content of the caller's own — for a sheet that is not
/// a menu of actions. Push it on the root navigator; held, it can be taken away again
/// ([NavigatorState.removeRoute]) when the page that opened it goes.
ModalBottomSheetRoute<T> phoneSheetRoute<T>(
  BuildContext opener, {
  required WidgetBuilder builder,
}) {
  // The app's sheet even over a terminal's page, which keeps a look of its own — see
  // [TerminalLook.outside].
  final context = TerminalLook.outside(opener);
  assert(debugCheckHasMediaQuery(context));
  assert(debugCheckHasMaterialLocalizations(context));
  // What `showModalBottomSheet` does, with [_PhoneSheetRoute] pushed in place of its route —
  // that function has no way to take another. Every argument below is one it would pass for the
  // same call; the veil is the only difference.
  final navigator = Navigator.of(context, rootNavigator: true);
  final localizations = MaterialLocalizations.of(context);
  return _PhoneSheetRoute<T>(
    capturedThemes: InheritedTheme.capture(
      from: context,
      to: navigator.context,
    ),
    barrierLabel: localizations.scrimLabel,
    barrierOnTapHint: localizations.scrimOnTapHint(
      localizations.bottomSheetLabel,
    ),
    // The terminal's ground, a rounded top like every sheet New opens, no handle.
    showDragHandle: false,
    backgroundColor: Tty.of(context).ground,
    isScrollControlled: true,
    constraints: BoxConstraints(
      maxHeight: MediaQuery.sizeOf(context).height * 0.85,
    ),
    builder: builder,
  );
}

/// A harness's menu, the phone's way: its name and where it runs at the top with Cancel, one 17pt
/// row per action, a rule between groups, the destructive one red, `›` on one that opens more.
/// Drawn in the terminal's face, like every sheet New opens.
class _TmuxMenu extends StatefulWidget {
  const _TmuxMenu({
    required this.title,
    this.place,
    this.branch,
    required this.details,
    required this.detailAsItIs,
    required this.actions,
    required this.sections,
    required this.asItIs,
    required this.onAction,
  });

  final String title;
  final String? place;

  /// Under the name, after where it runs, behind the branch icon — see [ttyBranchMark].
  final String? branch;
  final List<PhoneSheetDetail> details;

  /// A line's value by now, at the place it opened at.
  final String? Function(PhoneSheetDetail detail) detailAsItIs;
  final List<PhoneSheetAction> actions;
  final List<PhoneSheetSection> sections;

  /// A row as it is drawn by now, in the place it opened at.
  final PhoneSheetAction Function(PhoneSheetAction action) asItIs;
  final void Function(PhoneSheetAction action) onAction;

  @override
  State<_TmuxMenu> createState() => _TmuxMenuState();
}

class _TmuxMenuState extends State<_TmuxMenu> {
  @override
  Widget build(BuildContext context) {
    final tty = Tty.of(context);
    final groups = <List<Widget>>[
      if (widget.details.isNotEmpty)
        [for (final detail in widget.details) _detail(tty, detail)],
      if (widget.actions.isNotEmpty)
        [for (final action in widget.actions) _item(tty, action)],
      for (final section in widget.sections)
        if (section.actions.isNotEmpty)
          [
            if (section.caption case final caption?)
              Padding(
                padding: const EdgeInsets.fromLTRB(
                  Tty.origin,
                  10,
                  Tty.origin,
                  2,
                ),
                child: TtyText(
                  caption.toLowerCase(),
                  color: tty.faint,
                  size: TtySize.meta,
                ),
              ),
            for (final action in section.visible) _item(tty, action),
            if (section.hiddenCount > 0)
              _item(
                tty,
                PhoneSheetAction(
                  icon: LucideIcons.ellipsis300,
                  label: '${section.hiddenCount} more',
                  onTap: () {},
                ),
                onTap: () => setState(section.expand),
              ),
          ],
    ];
    // `hn · M2:autonomous-harness (main)`: the name on its own line, where it runs under it.
    final split = widget.place == null ? widget.title.indexOf(' · ') : -1;
    final name = split < 0 ? widget.title : widget.title.substring(0, split);
    final place = split < 0 ? widget.place : widget.title.substring(split + 3);
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(Tty.origin, 10, 4, 6),
          child: Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: tty.style(
                        size: TtySize.title,
                        weight: FontWeight.w600,
                      ),
                    ),
                    if (place != null || widget.branch != null)
                      Text.rich(
                        TextSpan(
                          children: [
                            if (place != null) TextSpan(text: place),
                            if (widget.branch case final branch?) ...[
                              ttyBranchMark(tty, lead: place == null ? 0 : 8),
                              TextSpan(text: branch),
                            ],
                          ],
                        ),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: tty.style(size: TtySize.meta, color: tty.faint),
                      ),
                  ],
                ),
              ),
              // No Cancel: a tap anywhere outside the sheet puts it away.
            ],
          ),
        ),
        Flexible(
          child: ListView(
            shrinkWrap: true,
            padding: const EdgeInsets.only(bottom: 8),
            children: [
              for (var g = 0; g < groups.length; g++) ...[
                if (g > 0)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 4),
                    child: Container(
                      height: 1,
                      color: tty.dim.withValues(alpha: 0.6),
                    ),
                  ),
                ...groups[g],
              ],
            ],
          ),
        ),
      ],
    );
  }

  /// A details line: an action row's label and value, quieter and with nothing to tap. Heard as one.
  Widget _detail(Tty tty, PhoneSheetDetail detail) {
    final value = widget.detailAsItIs(detail);
    final style = tty.style(color: tty.faint, size: TtySize.meta);
    return MergeSemantics(
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 36),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: Tty.origin),
          child: Align(
            alignment: AlignmentDirectional.centerStart,
            // Nothing at its end, not a dash or 0%, while it isn't known: the line keeps its place.
            child: value == null
                ? Text(
                    detail.label,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: style.copyWith(color: tty.text),
                  )
                : _LabelAndValue(
                    label: detail.label,
                    labelStyle: style.copyWith(color: tty.text),
                    value: value,
                    valueStyle: style,
                  ),
          ),
        ),
      ),
    );
  }

  Widget _item(Tty tty, PhoneSheetAction opened, {VoidCallback? onTap}) {
    final action = widget.asItIs(opened);
    if (action.quiet) {
      return TtyTap(
        onTap: action.enabled ? (onTap ?? () => widget.onAction(action)) : null,
        semanticsLabel: action.label,
        minHeight: 44,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: Tty.origin),
          // Small either way; red when it ends something, because faint grey at the foot of a
          // menu is how a disabled row looks, and this one is live.
          child: TtyText(
            action.label,
            color: action.destructive ? tty.red : tty.faint,
            size: TtySize.meta,
          ),
        ),
      );
    }
    final color = !action.enabled
        ? tty.dim
        : action.destructive
        ? tty.red
        : tty.text;
    return TtyTap(
      onTap: action.enabled ? (onTap ?? () => widget.onAction(action)) : null,
      semanticsLabel: action.label,
      minHeight: 52,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: Tty.origin),
        child: Row(
          children: [
            Expanded(
              child: switch (action.value) {
                null => TtyText(
                  action.label,
                  color: color,
                  size: TtySize.row,
                  weight: FontWeight.w500,
                ),
                final value => _LabelAndValue(
                  label: action.label,
                  labelStyle: tty.style(
                    color: color,
                    size: TtySize.row,
                    weight: FontWeight.w500,
                  ),
                  value: value,
                  valueStyle: tty.style(
                    color: action.valueColor ?? tty.faint,
                    size: TtySize.meta,
                  ),
                ),
              },
            ),
            if (action.chevron)
              Padding(
                padding: const EdgeInsets.only(left: 8),
                child: TtyText('›', color: tty.faint, size: TtySize.title),
              ),
          ],
        ),
      ),
    );
  }
}

/// A row's label and its value. Where both fit, the label is at the start and the value at the end. Where they don't, the
/// label keeps its width, down to half the row, and the value takes what is left and ends in an ellipsis: an account's
/// long name at a large text size pushed `Account` off a narrow phone (#5852).
class _LabelAndValue extends StatelessWidget {
  const _LabelAndValue({
    required this.label,
    required this.labelStyle,
    required this.value,
    required this.valueStyle,
  });

  final String label, value;
  final TextStyle labelStyle, valueStyle;

  /// Between the label and the value.
  static const _gap = 8.0;

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, box) {
      double width(String text, TextStyle style) {
        final painter = TextPainter(
          text: TextSpan(text: text, style: style),
          maxLines: 1,
          textDirection: Directionality.of(context),
          textScaler: MediaQuery.textScalerOf(context),
        )..layout();
        final width = painter.width.ceilToDouble();
        painter.dispose();
        return width;
      }

      final room = box.maxWidth;
      final labelWidth = width(label, labelStyle).clamp(
        0.0,
        (room - _gap - width(value, valueStyle)).clamp(room / 2, room),
      );
      return Row(
        children: [
          SizedBox(
            width: labelWidth,
            child: Text(
              label,
              maxLines: 1,
              softWrap: false,
              overflow: TextOverflow.clip,
              style: labelStyle,
            ),
          ),
          Expanded(
            child: Padding(
              padding: const EdgeInsets.only(left: _gap),
              child: Text(
                value,
                maxLines: 1,
                softWrap: false,
                overflow: TextOverflow.ellipsis,
                textAlign: TextAlign.end,
                style: valueStyle,
              ),
            ),
          ),
        ],
      );
    },
  );
}

/// The route [showPhoneSheet] and [phoneSheetRoute] push: Material's own bottom sheet, standing on
/// the app's sheet veil rather than a flat `black54` — the page dimmed to [kSheetVeilOpacity] and
/// blurred at [kDialogVeilBlur], as it is under the search sheet.
///
/// ⚠️ **Blurred, because what is behind these sheets is usually a live terminal.** Dimmed text is
/// still text: under the flat tint its lines stayed legible — and moving — and the eye went on
/// reading them instead of the rows it opened the sheet for.
///
/// The blur rides the route's own animation on the tint's curve, so the two deepen together as the
/// sheet rises and thin together as a drag pulls it down. The route's `filter` would not: that is
/// applied at full strength from the first frame to the last, so the page would go soft before the
/// tint had begun and snap sharp only once the sheet had gone.
///
/// Everything else is [ModalBottomSheetRoute]'s own — the barrier this wraps included, with its tap
/// to dismiss and its semantics.
class _PhoneSheetRoute<T> extends ModalBottomSheetRoute<T> {
  _PhoneSheetRoute({
    required super.builder,
    required super.capturedThemes,
    required super.barrierLabel,
    required super.barrierOnTapHint,
    required super.backgroundColor,
    required super.constraints,
    required super.showDragHandle,
    required super.isScrollControlled,
  }) : super(
         shape: AppControl.sheetShape,
         modalBarrierColor: Colors.black.withValues(alpha: kSheetVeilOpacity),
       );

  @override
  Widget buildModalBarrier() {
    final animation = this.animation!;
    return AnimatedBuilder(
      animation: animation,
      builder: (context, barrier) {
        final blur = kDialogVeilBlur * barrierCurve.transform(animation.value);
        return BackdropFilter(
          // Off while there is nothing to blur: the first frame of the way up, the last of the way
          // down.
          enabled: blur > 0,
          filter: ImageFilter.blur(sigmaX: blur, sigmaY: blur),
          child: barrier,
        );
      },
      child: super.buildModalBarrier(),
    );
  }
}

/// A yes/no question before an action: most often one that cannot be undone (stopping a harness,
/// unlinking a machine), else one that asks first all the same (Sign in again). Returns true only
/// if the action was pressed and, with [run], done; Cancel, a tap on the veil and Escape answer no.
///
/// Laid out as the rename dialog is (`widgets/rename_agent_dialog.dart`) and on the same veil —
/// [showAppDialog]'s blur under its tint — so the app's dialogs read as one set: a heading row with
/// a mark, the sentence, then Cancel and the act side by side at a thumb's size.
///
/// [icon] is the mark, on a red tile (the accent's, without [danger]): pass the icon of the row
/// that asked, so the question visibly continues the tap that opened it. [detail], when given, goes
/// under the title — where the thing lives, so two of the same name on two machines cannot be
/// confused at the one step that ends one.
///
/// [run], when given, is the action, and the question stays open while it works, as the Desktop's
/// account questions do: [working] in its place, the action gone and Cancel reading Close. A null
/// from [run] closes it, answering true; a line from it stays under the message in the error colour,
/// with the action back to press again, and [refused] under it (the agents that hold an account's
/// Remove). Close while it works answers false, and the work goes on: a request already sent to a
/// computer is not called back.
///
/// [danger] false draws the mark and the action in the accent, for a question whose action ends
/// nothing (Sign in again).
Future<bool> confirmPhoneAction(
  BuildContext context, {
  required String title,
  required String message,
  required String confirmLabel,
  IconData icon = LucideIcons.triangleAlert300,
  String? detail,
  Future<String?> Function()? run,
  String? working,
  Widget? refused,
  bool danger = true,
}) async {
  final confirmed = await showAppDialog<bool>(
    context: context,
    builder: (_) => _ConfirmDialog(
      title: title,
      message: message,
      confirmLabel: confirmLabel,
      icon: icon,
      detail: detail,
      run: run,
      working: working,
      refused: refused,
      danger: danger,
    ),
  );
  return confirmed ?? false;
}

/// [confirmPhoneAction]'s card.
class _ConfirmDialog extends StatefulWidget {
  const _ConfirmDialog({
    required this.title,
    required this.message,
    required this.confirmLabel,
    required this.icon,
    required this.detail,
    required this.run,
    required this.working,
    required this.refused,
    required this.danger,
  });

  final String title;
  final String message;
  final String confirmLabel;
  final IconData icon;
  final String? detail;
  final Future<String?> Function()? run;
  final String? working;

  /// Drawn under a refusal of [run].
  final Widget? refused;
  final bool danger;

  @override
  State<_ConfirmDialog> createState() => _ConfirmDialogState();
}

class _ConfirmDialogState extends State<_ConfirmDialog> {
  bool _running = false;
  String? _error;

  Future<void> _act() async {
    if (_running) return;
    final run = widget.run;
    if (run == null) return Navigator.of(context).pop(true);
    setState(() {
      _running = true;
      _error = null;
    });
    final error = await run();
    // Closed meanwhile: it has answered false already.
    if (!mounted) return;
    if (error == null) return Navigator.of(context).pop(true);
    setState(() {
      _running = false;
      _error = error;
    });
  }

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    final title = widget.title;
    final icon = widget.icon;
    final error = Theme.of(context).colorScheme.error;
    // The red tuned as ink on a dark surface, for the mark. [AppPalette.dangerFill] is darkened to
    // carry white lettering, so it stays on the button — the one place that has any.
    final mark = widget.danger ? error : AppPalette.accentOnSurface;
    final detail = widget.detail;
    final said = _error ?? (_running ? widget.working : null);
    return Dialog(
      // 16 from a phone's edges, as the rename dialog: the sentence gets the width, up to the 360
      // the card stops at on anything wider.
      insetPadding: const EdgeInsets.symmetric(
        horizontal: Tty.origin,
        vertical: 24,
      ),
      child: Semantics(
        scopesRoute: true,
        namesRoute: true,
        explicitChildNodes: true,
        label: title,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 360),
          // Scrolls: a long name at the largest text overflowed every question on a small phone.
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(20),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  children: [
                    Container(
                      width: 40,
                      height: 40,
                      decoration: BoxDecoration(
                        color: mark.withValues(alpha: 0.14),
                        borderRadius: BorderRadius.circular(
                          kDialogControlRadius,
                        ),
                        border: Border.all(color: mark.withValues(alpha: 0.24)),
                      ),
                      child: Icon(icon, size: 20, color: mark),
                    ),
                    const SizedBox(width: 14),
                    Expanded(
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          // Never cut short: the name in it is what the question is about.
                          Text(
                            title,
                            style: TextStyle(
                              color: AppPalette.textPrimary,
                              fontSize: 17,
                              fontWeight: AppFont.semibold,
                              height: 1.3,
                            ),
                          ),
                          if (detail != null && detail.isNotEmpty) ...[
                            const SizedBox(height: 2),
                            Text(
                              detail,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                color: AppPalette.textSecondary,
                                fontSize: 13,
                              ),
                            ),
                          ],
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 16),
                Text(
                  widget.message,
                  style: TextStyle(
                    color: AppPalette.textSecondary,
                    fontSize: 15,
                    height: 1.45,
                  ),
                ),
                if (said != null) ...[
                  const SizedBox(height: 10),
                  Semantics(
                    liveRegion: true,
                    child: Text(
                      said,
                      style: TextStyle(
                        color: _error == null
                            ? AppPalette.textSecondary
                            : error,
                        fontSize: 13,
                        height: 1.4,
                      ),
                    ),
                  ),
                  if (_error != null) ?widget.refused,
                ],
                const SizedBox(height: 22),
                Row(
                  children: [
                    // A neutral well, not accent text, for the reason the rename dialog's Cancel
                    // is one: blue lettering on this card is 3.0:1, and a way out does not need
                    // the accent to be found.
                    Expanded(
                      child: FilledButton(
                        style: appDialogButtonStyle(
                          background: AppSurface.recess,
                          foreground: AppPalette.textPrimary,
                        ),
                        onPressed: () => Navigator.of(context).pop(false),
                        child: Text(_running ? 'Close' : 'Cancel'),
                      ),
                    ),
                    if (!_running) ...[
                      const SizedBox(width: 10),
                      Expanded(
                        child: FilledButton(
                          style: appDialogButtonStyle(
                            background: widget.danger
                                ? AppPalette.dangerFill
                                : AppPalette.accent,
                            foreground: Colors.white,
                          ),
                          onPressed: () => unawaited(_act()),
                          child: Text(widget.confirmLabel),
                        ),
                      ),
                    ],
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
