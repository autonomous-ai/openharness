import 'dart:math' as math;

import 'package:harness/shared/theme/app_icons.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../theme/app_theme.dart';
import 'app_menu.dart';
import '../../widgets/transient_menus.dart';

/// One choice in an [AppSelectField].
@immutable
class SelectOption<T> {
  const SelectOption({
    required this.value,
    required this.label,
    this.note,
    this.detail,
    this.leading,
    this.trailing,
    this.enabled = true,
  });

  final T value;
  final String label;

  /// False shows the row but it can't be chosen, as with an offline machine.
  final bool enabled;

  /// A sentence UNDER the label, for a list whose labels alone do not say what
  /// picking one does.
  ///
  /// Distinct from [note], which sits beside the label and qualifies the same
  /// noun. A sentence cannot go there: the closed field is only as wide as the
  /// control, so it would arrive clipped mid-clause. Shown in the OPEN menu
  /// only, which is where it is needed — while choosing, not after.
  final String? detail;

  /// A mark shown before the label, in the row AND in the closed control — an
  /// engine's logo, a colour swatch. Built fresh per use rather than shared, so
  /// the same option can appear in both places.
  final Widget Function()? leading;

  /// A short qualifier shown after the label in quieter ink — "SF Pro" beside
  /// "System", or a warning that a saved choice is no longer installed.
  final String? note;

  /// A mark at the row's far end. Built fresh per use, like [leading].
  ///
  /// For a state that recurs down the list, where the same words on several
  /// rows read as noise. Only in the open list: the closed control shows the
  /// chosen option's [note], and a glyph there would have to explain itself
  /// with no room to.
  final Widget Function()? trailing;
}

/// A control that picks one of a list, replacing [DropdownButtonFormField].
///
/// Material's dropdown is unusable here: it renders its own popup, anchors it
/// *over* the field rather than under it, forces the panel to the field's width,
/// and comes out square-cornered and edge-to-edge no matter what `borderRadius`,
/// `elevation` or `dropdownColor` you hand it — while ignoring BOTH `menuTheme`
/// and `popupMenuTheme`, so it cannot be made to match any other menu in the
/// app. Built on [MenuAnchor] instead, it takes [AppMenu]'s panel like every
/// other menu here and its rows are the app's own [AppMenuItem].
///
/// ⚠️ There is no disabled row, deliberately. A choice that is visible but
/// silently does nothing is worse than a choice that is absent — so a caller
/// with an unavailable option should drop it from [options] rather than hope
/// for a greyed-out row. The exception worth making is the option that is
/// currently SELECTED but no longer available: that one stays, with a [note]
/// saying why, because a picker that silently forgets the user's setting is the
/// same failure wearing a different hat.
class AppSelectField<T> extends StatefulWidget {
  const AppSelectField({
    super.key,
    required this.value,
    required this.options,
    required this.onChanged,
    this.width,
    this.menuWidth,
    this.menuAlignedToEnd = false,
    this.height = AppControl.height,
    this.padding = const EdgeInsets.only(left: 10, right: 8),
    this.trigger,
    this.focusNode,
    this.fillColor,
    this.selected,
    this.emptyLabel,
    this.filterable = true,
    this.filterThreshold = AppDropdown.defaultSearchAfter,
    this.textStyle,
    this.radius,
    this.semanticLabel,
  });

  /// The gap between the label and the chevron in the closed control.
  static const double chevronGap = 6;

  /// The width at which the closed control shows its widest of [labels] whole:
  /// the labels as [textStyle] sets them at the current text scale, then the
  /// control's own padding, chevron gap, chevron and border. For a field
  /// that is as wide as its choices (pass it as [width]) rather than its row.
  static double fitWidth(
    BuildContext context, {
    required Iterable<String> labels,
    TextStyle? textStyle,
    EdgeInsetsGeometry padding = const EdgeInsets.only(left: 10, right: 8),
  }) {
    final style =
        textStyle ??
        AppType.label(
          fontWeight: AppControl.fontWeight,
          color: AppPalette.textPrimary,
        );
    var widest = 0.0;
    for (final label in labels) {
      final painter = TextPainter(
        text: TextSpan(text: label, style: style),
        textDirection: Directionality.of(context),
        textScaler: MediaQuery.textScalerOf(context),
        maxLines: 1,
      )..layout();
      widest = math.max(widest, painter.width);
      painter.dispose();
    }
    final border = MediaQuery.highContrastOf(context) ? 2.0 : 1.5;
    return widest.ceilToDouble() +
        padding.horizontal +
        chevronGap +
        AppControl.iconSize +
        2 * border;
  }

  final T value;
  final List<SelectOption<T>> options;
  final ValueChanged<T> onChanged;

  /// Fixed width, so a column of these lines up on one right edge. Null lets it
  /// take whatever its parent gives.
  final double? width;

  /// A floor for the menu's width, when the rows carry more than the field
  /// does — a name, a second line and a mark want room to be read at a
  /// glance. Never narrower than the field itself.
  final double? menuWidth;

  /// A menu wider than its field lines up with the field's END edge and
  /// grows toward the start — for a field at the right of a row, whose menu
  /// would otherwise run past the dialog it sits in.
  final bool menuAlignedToEnd;
  final double height;
  final EdgeInsetsGeometry padding;

  /// An alternate compact trigger, such as the agent picker's More button.
  /// Selection, keyboard navigation and menu rows remain shared.
  final Widget? trigger;
  final FocusNode? focusNode;
  final Color? fillColor;

  /// A choice-tile selection. Null retains the ordinary field focus border.
  final bool? selected;
  final TextStyle? textStyle;
  final double? radius;
  final String? emptyLabel;

  /// The control's purpose, separate from its current option's label and note.
  /// For example, "Terminal font" with a value of "SF Mono". Omit this for
  /// existing custom triggers that already provide their own accessible name.
  final String? semanticLabel;

  /// Whether a long list may put a search field at the head of its menu.
  ///
  /// Only past [filterThreshold], because the field is furniture: a list short
  /// enough to READ is faster read than typed at, and a box over eight rows
  /// says "there is more here" when there is not. Past it — the agent picker's
  /// twenty-odd harnesses and engines — the list stops being something you
  /// scan and becomes something you hunt through, and typing-to-jump only
  /// helps someone who already knows the first letter of the name.
  ///
  /// The query is matched against the [SelectOption.detail] and
  /// [SelectOption.note] as well as the label, so "slides" finds Marp and
  /// "anthropic" finds Claude Code: on a list like this one the second line is
  /// half of what people know a row by.
  final bool filterable;

  /// How many options the menu must hold before [filterable] draws the field.
  final int filterThreshold;

  @override
  State<AppSelectField<T>> createState() => _AppSelectFieldState<T>();
}

class _AppSelectFieldState<T> extends State<AppSelectField<T>> {
  final _controller = MenuController();
  VoidCallback? _releaseNativeMenu;
  final _ownedFocus = FocusNode(debugLabel: 'Select field');
  FocusNode get _fieldFocus => widget.focusNode ?? _ownedFocus;
  final _optionFocus = <T, FocusNode>{};
  final _filterFocus = FocusNode(debugLabel: 'Select filter');
  final _filterController = TextEditingController();
  ({T value})? _pendingFocus;
  String _prefix = '';
  String _filter = '';
  Duration? _lastTyped;
  bool _focusScheduled = false;
  bool _hovered = false;
  bool _focused = false;

  FocusNode _focusFor(T value) => _optionFocus.putIfAbsent(
    value,
    () => FocusNode(debugLabel: 'Select option'),
  );

  SelectOption<T>? get _currentOption =>
      widget.options
          .where((option) => option.value == widget.value)
          .firstOrNull ??
      widget.options.firstOrNull;

  /// Whether this menu carries a search field — see [AppSelectField.filterable].
  bool get _filtering =>
      widget.filterable && widget.options.length > widget.filterThreshold;

  /// The rows the open menu is showing: every option, or the ones the typed
  /// query names. Case-insensitive and anywhere in the string, not a prefix:
  /// somebody hunting "cad" should find `text-to-cad` and Autonomous Workshop both.
  List<SelectOption<T>> get _shownOptions {
    if (!_filtering || _filter.isEmpty) return widget.options;
    final needle = _filter.toLowerCase();
    return [
      for (final option in widget.options)
        if (option.label.toLowerCase().contains(needle) ||
            (option.detail?.toLowerCase().contains(needle) ?? false) ||
            (option.note?.toLowerCase().contains(needle) ?? false))
          option,
    ];
  }

  /// A query that matches nothing still gets a row, so a typo reads as "no
  /// matches" rather than as a menu that mysteriously emptied.
  bool get _noMatches =>
      _filtering && _filter.isNotEmpty && _shownOptions.isEmpty;

  @override
  void didUpdateWidget(AppSelectField<T> oldWidget) {
    super.didUpdateWidget(oldWidget);
    final values = widget.options.map((option) => option.value).toSet();
    var lostFocus = false;
    for (final value in _optionFocus.keys.toList()) {
      if (values.contains(value)) continue;
      final node = _optionFocus.remove(value)!;
      lostFocus |= node.hasFocus || _pendingFocus?.value == value;
      node.dispose();
    }
    if (!_controller.isOpen || !lostFocus) return;
    _prefix = '';
    _lastTyped = null;
    final next = _currentOption;
    if (next == null) {
      _controller.close();
    } else {
      _focusOption(next);
    }
  }

  @override
  void dispose() {
    _releaseNativeMenu?.call();
    _ownedFocus.dispose();
    _filterFocus.dispose();
    _filterController.dispose();
    for (final node in _optionFocus.values) {
      node.dispose();
    }
    super.dispose();
  }

  void _open() {
    if ((widget.options.isEmpty && widget.emptyLabel == null) ||
        _controller.isOpen) {
      return;
    }
    _prefix = '';
    _lastTyped = null;
    _filter = '';
    _filterController.clear();
    _controller.open();
    // Unopened controls need no per-option focus nodes. Mount them with the
    // menu, including any match typed before its first frame.
    setState(() {});
    // A searchable menu opens ON the search field: it is autofocused, so the
    // first keystroke narrows the list instead of jumping to a letter.
    if (_filtering) {
      _focusFilter();
      return;
    }
    if (_currentOption != null) {
      _focusOption(_currentOption!, afterLayout: true);
    }
  }

  void _focusFilter() {
    _pendingFocus = null;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !_controller.isOpen) return;
      _filterFocus.requestFocus();
    });
  }

  void _focusOption(SelectOption<T> option, {bool afterLayout = false}) {
    _pendingFocus = (value: option.value);
    final node = _focusFor(option.value);
    if (!afterLayout &&
        !_focusScheduled &&
        node.parent != null &&
        node.context?.mounted == true) {
      node.requestFocus();
      Scrollable.ensureVisible(node.context!);
      return;
    }
    // Opening and typing can happen before the menu's first frame. Keep the
    // newest match, rather than restoring the old selection after it mounts.
    if (_focusScheduled) return;
    _focusScheduled = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _focusScheduled = false;
      if (!mounted || !_controller.isOpen) return;
      final pending = _pendingFocus;
      if (pending == null) return;
      final node = _optionFocus[pending.value];
      if (node?.context == null) return;
      node!.requestFocus();
      Scrollable.ensureVisible(node.context!);
    });
  }

  int get _highlightedIndex {
    final rows = _shownOptions;
    final focused = rows.indexWhere(
      (option) => _optionFocus[option.value]?.hasPrimaryFocus == true,
    );
    if (focused >= 0) return focused;
    final pending = _pendingFocus;
    return pending == null
        ? -1
        : rows.indexWhere((option) => option.value == pending.value);
  }

  void _choose(SelectOption<T> option) {
    _controller.close();
    _fieldFocus.requestFocus();
    if (option.value != widget.value) widget.onChanged(option.value);
  }

  KeyEventResult _typeAhead(FocusNode _, KeyEvent event) {
    if (!_controller.isOpen || event is KeyUpEvent) {
      return KeyEventResult.ignored;
    }
    final keyboard = HardwareKeyboard.instance;
    if (keyboard.isMetaPressed ||
        keyboard.isControlPressed ||
        keyboard.isAltPressed) {
      return KeyEventResult.ignored;
    }
    if (!keyboard.isShiftPressed) {
      if (event.logicalKey == LogicalKeyboardKey.escape) {
        _controller.close();
        _fieldFocus.requestFocus();
        return KeyEventResult.handled;
      }
      if (event.logicalKey == LogicalKeyboardKey.enter ||
          event.logicalKey == LogicalKeyboardKey.numpadEnter) {
        final index = _highlightedIndex;
        if (index >= 0) _choose(_shownOptions[index]);
        return KeyEventResult.handled;
      }
    }
    final text = event.character?.toLowerCase();
    if (text == null ||
        text.isEmpty ||
        text.runes.any((r) => r < 32 || r == 127)) {
      _prefix = '';
      return KeyEventResult.ignored;
    }
    if (_lastTyped == null ||
        event.timeStamp < _lastTyped! ||
        event.timeStamp - _lastTyped! > const Duration(seconds: 1)) {
      _prefix = '';
    }
    if (text == ' ' && _prefix.isEmpty) return KeyEventResult.ignored;
    _lastTyped = event.timeStamp;
    final continuing = _prefix.isNotEmpty && _prefix != text;
    _prefix = continuing ? _prefix + text : text;
    final rows = _shownOptions;
    if (rows.isEmpty) return KeyEventResult.handled;
    final current = _highlightedIndex;
    final start = current < 0 ? 0 : current + (continuing ? 0 : 1);
    for (var offset = 0; offset < rows.length; offset++) {
      final option = rows[(start + offset) % rows.length];
      if (option.label.trimLeft().toLowerCase().startsWith(_prefix)) {
        _focusOption(option);
        break;
      }
    }
    return KeyEventResult.handled;
  }

  Widget _typingRegion(Widget child, {Key? key}) => Focus(
    key: key,
    canRequestFocus: false,
    skipTraversal: true,
    onKeyEvent: _typeAhead,
    child: child,
  );

  /// Escape, Enter and the arrows while the search field holds the caret.
  ///
  /// Every other key is left alone — it is text, and typing IS the navigation
  /// here, which is where the typing-to-jump of a short menu goes on a long
  /// one.
  KeyEventResult _filterKeys(FocusNode _, KeyEvent event) {
    if (event is KeyUpEvent || !_controller.isOpen) {
      return KeyEventResult.ignored;
    }
    final key = event.logicalKey;
    if (key == LogicalKeyboardKey.escape) {
      _controller.close();
      _fieldFocus.requestFocus();
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.enter ||
        key == LogicalKeyboardKey.numpadEnter) {
      final rows = _shownOptions;
      // Typed: the one match, or the first of several — the row a person is
      // looking at the top of. Untouched: the choice already made, so an
      // Enter that opened the menu and an Enter that closes it agree.
      final target = _filter.isEmpty
          ? (rows.where((o) => o.value == widget.value).firstOrNull ??
                rows.firstOrNull)
          : rows.firstOrNull;
      if (target != null) _choose(target);
      return KeyEventResult.handled;
    }
    if (key == LogicalKeyboardKey.arrowDown ||
        key == LogicalKeyboardKey.arrowUp) {
      final rows = _shownOptions;
      if (rows.isNotEmpty) {
        _focusOption(
          key == LogicalKeyboardKey.arrowDown ? rows.first : rows.last,
        );
      }
      return KeyEventResult.handled;
    }
    return KeyEventResult.ignored;
  }

  /// Let MenuAnchor measure the rows, including scaled text, detail lines,
  /// custom marks and the search field. An estimate from unscaled row metrics
  /// can hide a final option even when all choices fit in the window.
  /// This is only a ceiling: shorter lists keep their natural height; longer
  /// lists scroll, and MenuAnchor also constrains them to the available window.
  static const double _maxPanelHeight = 380;

  /// The panel when its rows' width can't be known ([AppMenuItem.fitWidth]).
  static const double _unknownPanelWidth = 240;

  /// The widest a long name widens the panel past its field.
  static const double _maxFitWidth = 360;

  /// As wide as the field or the widest name, whichever is more.
  ///
  /// A field can be narrow — the font picker's is 188 — while its list holds
  /// names that are not. The panel is where the choosing happens, so it is
  /// allowed to be wider than the box it drops out of; the reverse, a panel
  /// narrower than its control, is what reads as an unrelated box. Neither gets
  /// a fixed floor: a list of short names would keep an empty side.
  double _rowWidth(double? panelWidth) => math.max(
    math.max(panelWidth ?? 0, widget.menuWidth ?? 0),
    math.min(_fitWidth ?? _unknownPanelWidth, _maxFitWidth),
  );

  int? _fitKey;
  double? _fit;

  /// The widest row, measured only when what it says changes: a field rebuilds
  /// often, closed too, and a list of models can run to hundreds of names. Null
  /// when a row has a trailing mark, whose width only its own layout decides.
  double? get _fitWidth {
    final options = widget.options;
    if (options.any((option) => option.trailing != null)) return null;
    final key = Object.hash(
      Object.hashAll([
        for (final option in options)
          Object.hash(option.label, option.note, option.detail),
      ]),
      _hasMarks,
      widget.textStyle,
      MediaQuery.textScalerOf(context),
    );
    if (key == _fitKey) return _fit;
    _fitKey = key;
    return _fit = AppMenuItem.fitWidth(context, [
      for (final option in options)
        AppMenuItem(
          label: option.label,
          note: option.note,
          detail: option.detail,
          textStyle: widget.textStyle,
          leadingSlot: _hasMarks ? true : null,
          // Its tick: any row in a picker can become the chosen one.
          selected: true,
          onPressed: null,
        ),
    ]);
  }

  bool get _hasMarks => widget.options.any((option) => option.leading != null);

  /// The search box at the head of a long menu.
  ///
  /// Inside the panel rather than over the closed control: the control is the
  /// answer, this is the question, and a field that replaced the chosen row
  /// would leave the menu saying nothing while it was open.
  Widget _filterField(double width) => SizedBox(
    width: width,
    child: AppMenuSearchField(
      fieldKey: const Key('app-select-filter'),
      controller: _filterController,
      focusNode: _filterFocus,
      textStyle: widget.textStyle,
      onKeyEvent: _filterKeys,
      onChanged: (value) => setState(() => _filter = value.trim()),
    ),
  );

  @override
  Widget build(BuildContext context) {
    AppTheme.watch(context);
    final selected = widget.options.where((o) => o.value == widget.value);
    final current = selected.isEmpty ? null : selected.first;

    // The panel is measured against the FIELD, not against its own contents: a
    // menu narrower than the control it drops out of reads as an unrelated box
    // that happened to open nearby. `widget.width` covers a fixed-size field;
    // the incoming constraint covers one that fills its parent — the case in a
    // dialog, and the one that was missed.
    return LayoutBuilder(
      builder: (context, constraints) => _anchor(
        current,
        widget.width ??
            (constraints.maxWidth.isFinite ? constraints.maxWidth : null),
      ),
    );
  }

  Widget _anchor(SelectOption<T>? current, double? panelWidth) {
    final rowWidth = _rowWidth(panelWidth);
    return MenuAnchor(
      controller: _controller,
      childFocusNode: _fieldFocus,
      onOpen: () =>
          _releaseNativeMenu ??= registerTransientMenu(_controller.close),
      onClose: () {
        _releaseNativeMenu?.call();
        _releaseNativeMenu = null;
        _prefix = '';
        _lastTyped = null;
        _pendingFocus = null;
        _filter = '';
        _filterController.clear();
      },
      // Below the control, by the app's one menu gap — and the panel takes its
      // fill, rim and radius from [AppMenu], the app's single panel recipe.
      alignmentOffset: Offset(
        widget.menuAlignedToEnd ? math.min(0, (panelWidth ?? 0) - rowWidth) : 0,
        AppControl.menuGap,
      ),
      // ⚠️ The width is set on the ROWS, not with `MenuStyle.minimumSize`.
      //
      // `minimumSize` does widen the panel, but `MenuAnchor` lays its children
      // out loose, so the rows keep their intrinsic width and sit in a wider box
      // — measured at 173 inside a panel asked for 240, which reads as a menu
      // with a mysterious margin down one side. Sizing the row makes the panel
      // follow it, and the hover pill then spans the width a person is aiming
      // at.
      style: AppMenu.style(maxHeight: _maxPanelHeight),
      menuChildren: [
        if (_filtering) _filterField(rowWidth),
        if (widget.options.isEmpty && widget.emptyLabel != null)
          SizedBox(
            width: rowWidth,
            height: kMenuRowExtent,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: Align(
                alignment: Alignment.centerLeft,
                child: Text(
                  widget.emptyLabel!,
                  style: TextStyle(color: AppPalette.textSecondary),
                ),
              ),
            ),
          ),
        if (_noMatches)
          SizedBox(
            width: rowWidth,
            height: kMenuRowExtent,
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: Align(
                alignment: Alignment.centerLeft,
                child: Text(
                  'No matches',
                  style: TextStyle(color: AppPalette.textSecondary),
                ),
              ),
            ),
          ),
        for (final option in _shownOptions)
          _typingRegion(
            SizedBox(
              width: rowWidth,
              child: AppMenuItem(
                textStyle: widget.textStyle,
                // The leading column only when some option has a mark to put
                // there: empty, it just pushes every label to the right.
                // `selected` also carries the wash and the heavier label, so the
                // choice is marked three ways rather than by a tick alone.
                leadingSlot: _hasMarks,
                focusNode: _controller.isOpen ? _focusFor(option.value) : null,
                selected: option.value == widget.value,
                label: option.label,
                note: option.note,
                detail: option.detail,
                leading: option.leading?.call(),
                trailing: option.trailing?.call(),
                onPressed: option.enabled ? () => _choose(option) : null,
              ),
            ),
            key: ValueKey(option.value),
          ),
      ],
      builder: (context, controller, _) => _typingRegion(
        MouseRegion(
          cursor: SystemMouseCursors.click,
          onEnter: (_) => setState(() => _hovered = true),
          onExit: (_) => setState(() => _hovered = false),
          child: CallbackShortcuts(
            bindings: {
              const SingleActivator(LogicalKeyboardKey.arrowDown): _open,
              const SingleActivator(LogicalKeyboardKey.arrowUp): _open,
            },
            child: Semantics(
              container: widget.semanticLabel != null,
              button: true,
              expanded: controller.isOpen,
              selected: widget.selected,
              label: widget.semanticLabel,
              value: widget.semanticLabel == null
                  ? null
                  : [
                      current?.label ?? widget.emptyLabel ?? 'No selection',
                      ?current?.note,
                    ].join(', '),
              child: InkWell(
                focusNode: _fieldFocus,
                onFocusChange: (value) => setState(() => _focused = value),
                onTap: () => controller.isOpen ? controller.close() : _open(),
                splashFactory: NoSplash.splashFactory,
                hoverColor: Colors.transparent,
                focusColor: Colors.transparent,
                borderRadius: BorderRadius.circular(
                  widget.radius ?? AppControl.radius,
                ),
                child: ExcludeSemantics(
                  // The purpose and full value above replace only the visual
                  // trigger's text. The surrounding InkWell retains its actions.
                  excluding: widget.semanticLabel != null,
                  child: SizedBox(
                    width: widget.width,
                    height: widget.trigger == null
                        ? math.max(
                            widget.height,
                            MediaQuery.textScalerOf(context).scale(
                                      widget.textStyle?.fontSize ??
                                          AppType.bodySize,
                                    ) *
                                    1.4 +
                                12,
                          )
                        : widget.height,
                    child: AnimatedContainer(
                      duration: MediaQuery.disableAnimationsOf(context)
                          ? Duration.zero
                          : AppMotion.hover,
                      curve: AppMotion.curve,
                      padding: widget.padding,
                      decoration: BoxDecoration(
                        color: _hovered || _focused || controller.isOpen
                            ? widget.fillColor == null
                                  ? AppSurface.recessHover
                                  : Color.alphaBlend(
                                      AppPalette.textPrimary.withValues(
                                        alpha: .05,
                                      ),
                                      widget.fillColor!,
                                    )
                            : widget.fillColor ?? AppSurface.recess,
                        borderRadius: BorderRadius.circular(
                          widget.radius ?? AppControl.radius,
                        ),
                        border: Border.all(
                          width: MediaQuery.highContrastOf(context) ? 2 : 1.5,
                          // No focus line: focus shows in the fill above.
                          color: widget.selected == true
                              ? AppPalette.accentOnSurface
                              : MediaQuery.highContrastOf(context)
                              ? AppPalette.textSecondary
                              : Colors.transparent,
                        ),
                      ),
                      child:
                          widget.trigger ??
                          Row(
                            children: [
                              Expanded(
                                child: Row(
                                  children: [
                                    if (current?.leading != null) ...[
                                      current!.leading!(),
                                      const SizedBox(width: 8),
                                    ],
                                    Flexible(
                                      child: Text(
                                        current?.label ?? '—',
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        style:
                                            widget.textStyle ??
                                            AppType.label(
                                              fontWeight: AppControl.fontWeight,
                                              color: AppPalette.textPrimary,
                                            ),
                                      ),
                                    ),
                                    if (current?.note != null) ...[
                                      const SizedBox(width: 8),
                                      Flexible(
                                        child: Text(
                                          current!.note!,
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                          style: AppType.body(
                                            color: AppPalette.textFaint,
                                          ),
                                        ),
                                      ),
                                    ],
                                  ],
                                ),
                              ),
                              const SizedBox(width: AppSelectField.chevronGap),
                              Icon(
                                AppIcons.chevronDown,
                                size: AppControl.iconSize,
                                color: _hovered || controller.isOpen
                                    ? AppPalette.textPrimary
                                    : AppPalette.textSecondary,
                              ),
                            ],
                          ),
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
